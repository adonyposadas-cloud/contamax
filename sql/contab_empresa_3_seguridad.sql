-- ════════════════════════════════════════════════════════════════════════════
-- CONTABILIDAD POR EMPRESA · Etapa 2 · Usuario de consulta y seguridad
--
-- El usuario de consulta inicia sesión como cualquier otro, así que la base lo
-- ve como "authenticated", igual que al equipo. Y hoy casi todo está abierto a
-- authenticated (182 tablas con lectura libre, 39 vistas y 234 funciones que
-- pasan por encima de los permisos). Por eso se protege en DOS capas:
--
--   CAPA 1 · Control de cada petición (pre-request de la API):
--            si quien pregunta tiene rol 'consulta', solo puede llamar a las
--            funciones rpc/contab_…  Todo lo demás —tablas, vistas, otras
--            funciones, GraphQL— se rechaza con 403 antes de tocar la base.
--   CAPA 2 · Candado en cada tabla (política RESTRICTIVA) y en los archivos
--            (storage): aunque algo se saltara la capa 1, no devuelven nada a
--            un usuario de consulta.
--
-- Para el resto de los usuarios no cambia NADA: las dos capas solo actúan
-- cuando el rol es 'consulta', y hoy no existe ninguno.
--
-- Correr en Supabase → SQL Editor, POR PARTES y en orden (A, B, C).
-- ════════════════════════════════════════════════════════════════════════════


-- ════════════════════════ PARTE A · sin riesgo ════════════════════════════
-- Crea funciones y candados. No activa el control de peticiones todavía.

-- A1) El rol 'consulta' pasa a ser válido en usuarios
alter table usuarios drop constraint if exists usuarios_rol_check;
alter table usuarios add constraint usuarios_rol_check check (rol = any (array[
  'super_admin','admin','contador','aux_contable','compras','contador_fiscal','caja',
  'cotizador','jefe_pista','mecanico','cafeteria','cafeteria_punto','vendedor_ruta',
  'consulta'
]));

-- A2) ¿El usuario actual es de consulta?
create or replace function public.contab_es_consulta()
returns boolean
language sql
stable
security definer
set search_path to 'public'
as $$
  select exists (select 1 from usuarios where auth_user_id = auth.uid() and rol = 'consulta')
$$;
revoke all on function public.contab_es_consulta() from public, anon;
grant execute on function public.contab_es_consulta() to authenticated;

-- A3) Perfil propio. El usuario de consulta no puede leer la tabla usuarios,
--     así que la app pide su perfil por aquí al iniciar sesión.
create or replace function public.contab_mi_perfil()
returns jsonb
language sql
stable
security definer
set search_path to 'public'
as $$
  select jsonb_build_object(
    'id', u.id, 'nombre', u.nombre, 'email', u.email, 'rol', u.rol, 'activo', u.activo,
    'centro_costo_id', u.centro_costo_id, 'empresa', c.nombre)
  from usuarios u left join centros_costo c on c.id = u.centro_costo_id
  where u.auth_user_id = auth.uid()
$$;
revoke all on function public.contab_mi_perfil() from public, anon;
grant execute on function public.contab_mi_perfil() to authenticated;

-- A4) CAPA 2 · candado restrictivo en TODAS las tablas de public.
--     Una política restrictiva se suma (AND) a las que ya existen: para el
--     equipo da siempre verdadero y no cambia nada; para consulta, falso.
--     Se puede volver a correr: salta las tablas que ya lo tienen.
do $$
declare t record; n int := 0;
begin
  for t in
    select c.relname from pg_class c join pg_namespace ns on ns.oid = c.relnamespace
     where ns.nspname = 'public' and c.relkind in ('r', 'p')
  loop
    execute format('alter table public.%I enable row level security', t.relname);
    if not exists (select 1 from pg_policies where schemaname = 'public'
                    and tablename = t.relname and policyname = 'contab_bloquea_consulta') then
      execute format(
        'create policy contab_bloquea_consulta on public.%I as restrictive for all to authenticated '
        'using (not (select public.contab_es_consulta())) with check (not (select public.contab_es_consulta()))',
        t.relname);
      n := n + 1;
    end if;
  end loop;
  raise notice 'Candado agregado a % tabla(s)', n;
end $$;

-- A5) CAPA 2 · candado en los archivos (facturas, fotos, PDFs)
drop policy if exists contab_bloquea_consulta on storage.objects;
create policy contab_bloquea_consulta on storage.objects as restrictive for all to authenticated
  using (not (select public.contab_es_consulta()))
  with check (not (select public.contab_es_consulta()));

-- A6) CAPA 1 · la función de control (todavía NO activada)
create or replace function public.contab_check_request()
returns void
language plpgsql
stable
security definer
set search_path to 'public'
as $$
declare
  v_sub uuid; v_path text; v_es boolean;
begin
  -- Rápido para todos los demás: sin usuario (anon) no hay nada que revisar.
  begin
    v_sub := (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid;
  exception when others then
    return;   -- token raro: no se bloquea aquí; la capa 2 sigue protegiendo las tablas
  end;
  if v_sub is null then return; end if;

  select exists (select 1 from usuarios where auth_user_id = v_sub and rol = 'consulta') into v_es;
  if not v_es then return; end if;

  v_path := ltrim(coalesce(current_setting('request.path', true), ''), '/');
  if v_path like 'rpc/contab\_%' then return; end if;

  raise sqlstate 'PGRST' using
    message = json_build_object('code', 'CONSULTA', 'message',
              'Este usuario es de solo consulta: solo puede ver la contabilidad de su empresa.')::text,
    detail  = json_build_object('status', 403)::text;
end
$$;
revoke all on function public.contab_check_request() from public;
grant execute on function public.contab_check_request() to anon, authenticated;

-- A7) Prueba de la función de control SIN activarla, simulando peticiones.
--     Las dos tienen que responder "ok" (son de un usuario que no es de consulta).
select set_config('request.jwt.claims',
         json_build_object('sub', (select auth_user_id from usuarios where rol = 'super_admin' and auth_user_id is not null limit 1))::text, false),
       set_config('request.path', '/partidas_contables', false);
select public.contab_check_request(), 'ok: super admin pasa' as resultado;
select set_config('request.jwt.claims', '', false);
select public.contab_check_request(), 'ok: anónimo pasa' as resultado;
select set_config('request.path', '', false);


-- ════════════════════ PARTE B · activar el control ═════════════════════════
-- Correr SOLO si la Parte A salió bien. Después de correrla, abrir CONTAMAX y
-- revisar que todo cargue normal (partidas, caja, lo de siempre).

alter role authenticator set pgrst.db_pre_request to 'public.contab_check_request';
notify pgrst, 'reload config';


-- ═════════ PARTE C · SOLO SI ALGO FALLA después de la Parte B ══════════════
-- Apaga el control de peticiones al instante (la capa 2 queda puesta):
--
-- alter role authenticator reset pgrst.db_pre_request;
-- notify pgrst, 'reload config';
