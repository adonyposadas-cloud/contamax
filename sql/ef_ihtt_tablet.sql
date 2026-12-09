-- ═══════════════════════════════════════════════════════════════
--  ESTADO FÍSICO IHTT DESDE LA TABLET · Correr en Supabase de CONTAMAX.
--  Va junto con js/ef_ihtt.js y js/ef_ihtt_formularios.js.
--
--  El mecánico llena la revisión en la tablet (mismo formulario que el portal
--  del IHTT) y la envía aquí. El bot de la PC (C:\RPA_IHTT) la toma, la llena
--  en el portal y se detiene antes de "Guardar": una persona revisa y guarda.
--
--  Estados:  enviada → en_portal → emitida   (o error / anulada)
--  El bucket de fotos es PRIVADO: llevan placas y datos del propietario.
-- ═══════════════════════════════════════════════════════════════
begin;

-- 1) Quién puede usar el módulo: mecánicos, jefe de pista, administración y a quien
--    se le haya marcado "Estado físico IHTT" en Usuarios.
create or replace function public.ef_puede() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from usuarios
                  where auth_user_id = auth.uid()
                    and coalesce(activo, true)
                    and (rol in ('super_admin', 'admin', 'mecanico', 'jefe_pista')
                         -- o a quien se le marcó el módulo en Usuarios (ej. Aux. Contable)
                         or (jsonb_typeof(permisos_modulos) = 'array'
                             and permisos_modulos ? 'nav-ef-ihtt')));
$$;
revoke all on function public.ef_puede() from public, anon;
grant execute on function public.ef_puede() to authenticated;

-- 2) La revisión tal como la llenó el mecánico
create table if not exists public.ef_revisiones (
  -- Lo genera la tablet. Si la tablet reenvía después de perder la señal,
  -- choca con la misma llave y no se duplica.
  id                  uuid primary key,
  placa               text not null check (length(trim(placa)) >= 6),
  placa_norm          text generated always as (regexp_replace(upper(placa), '[^A-Z0-9]', '', 'g')) stored,
  servicio_id         text not null check (servicio_id in ('TDS-01', 'TDS-02')),
  formulario_id       text not null check (formulario_id ~ '^FRV-[0-9]{2}$'),
  formulario          text,
  -- marca/color/año/combustible/modelo/tipo/motor/vin/chasis/cilindraje/capacidad/
  -- asientos/alto/ancho/largo/ejes/distancias: lo mismo que pide el portal
  unidad              jsonb not null default '{}'::jsonb,
  propietario_rtn     text,
  propietario_nombre  text,
  mecanico_identidad  text,          -- el mecánico registrado ante el IHTT
  mecanico_nombre     text,
  resultado           text not null check (resultado in ('APROBADA', 'RECHAZADA')),
  observacion         text,
  constancia          boolean not null default false,
  checklist           jsonb not null default '[]'::jsonb,   -- [{id, valor}]
  fotos               jsonb not null default '{}'::jsonb,   -- {"FOT-01": "ruta en el bucket"}
  estado              text not null default 'enviada'
                        check (estado in ('enviada', 'en_portal', 'emitida', 'anulada', 'error')),
  revision_ihtt       text unique,   -- FTT03-xxxxx-2026 cuando ya se emitió
  codigo_ihtt         text,          -- código cifrado que devuelve el portal al guardar (abre el PDF)
  error_msg           text,
  realizado_por       uuid references public.usuarios(id),   -- quién la hizo en la tablet
  realizado_por_nombre text,
  creada_en_tablet    timestamptz,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  emitida_at          timestamptz
);
create index if not exists ef_revisiones_placa_idx  on public.ef_revisiones (placa_norm, created_at desc);
create index if not exists ef_revisiones_estado_idx on public.ef_revisiones (estado, created_at);

create or replace function public.ef_revisiones_touch() returns trigger
language plpgsql as $$ begin new.updated_at := now(); return new; end $$;
drop trigger if exists ef_revisiones_touch on public.ef_revisiones;
create trigger ef_revisiones_touch before update on public.ef_revisiones
  for each row execute function public.ef_revisiones_touch();

alter table public.ef_revisiones enable row level security;
revoke all on public.ef_revisiones from anon;
grant select, insert, update on public.ef_revisiones to authenticated;

-- Ver: todos los del módulo (el mecánico necesita el historial de la placa).
drop policy if exists ef_rev_select on public.ef_revisiones;
create policy ef_rev_select on public.ef_revisiones for select to authenticated
  using (ef_puede());

-- Enviar: solo entra como 'enviada', sin número del IHTT, y a nombre de quien la envía.
drop policy if exists ef_rev_insert on public.ef_revisiones;
create policy ef_rev_insert on public.ef_revisiones for insert to authenticated
  with check (ef_puede() and estado = 'enviada' and revision_ihtt is null
              and realizado_por = (select id from usuarios where auth_user_id = auth.uid()));

-- Corregir o anular: solo administración. El bot usa la service_role y no pasa por aquí.
drop policy if exists ef_rev_update on public.ef_revisiones;
create policy ef_rev_update on public.ef_revisiones for update to authenticated
  using (_km_es_admin()) with check (_km_es_admin());

-- 3) Prellenado: la última revisión de esa placa hecha en la tablet, y lo que
--    sabemos de ella por el portal (estados_fisicos), aunque el mecánico no
--    tenga permiso de ver esa tabla.
create or replace function public.ef_ultimo_por_placa(p_placa text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_norm text := regexp_replace(upper(coalesce(p_placa, '')), '[^A-Z0-9]', '', 'g');
  v_tab  jsonb;
  v_ihtt jsonb;
begin
  if not ef_puede() then raise exception 'Sin permiso para estados físicos'; end if;
  if length(v_norm) < 6 then return jsonb_build_object('tablet', null, 'ihtt', null); end if;

  select to_jsonb(r) - 'fotos' - 'error_msg' into v_tab
    from ef_revisiones r
   where r.placa_norm = v_norm and r.estado <> 'anulada'
   order by r.created_at desc limit 1;

  select jsonb_build_object('revision', e.revision, 'tipo', e.tipo, 'servicio', e.servicio,
                            'propietario', e.propietario, 'resultado', e.resultado,
                            'fecha', e.fecha_subida, 'veces', count(*) over ())
    into v_ihtt
    from estados_fisicos e
   where e.placa_norm = v_norm and e.categoria = 'estado_fisico' and not coalesce(e.descartado, false)
   order by e.created_at desc limit 1;

  return jsonb_build_object('tablet', v_tab, 'ihtt', v_ihtt);
end $$;
revoke all on function public.ef_ultimo_por_placa(text) from public, anon;
grant execute on function public.ef_ultimo_por_placa(text) to authenticated;

-- 4) Fotos: bucket privado, máximo 5 MB y solo JPG/PNG (lo mismo que acepta el portal).
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('estado-fisico-fotos', 'estado-fisico-fotos', false, 5242880, array['image/jpeg', 'image/png'])
on conflict (id) do update
  set public = false, file_size_limit = 5242880, allowed_mime_types = array['image/jpeg', 'image/png'];

drop policy if exists eff_select on storage.objects;
create policy eff_select on storage.objects for select to authenticated
  using (bucket_id = 'estado-fisico-fotos' and ef_puede());

-- La foto es evidencia: se sube, no se reemplaza ni se borra desde la tablet.
drop policy if exists eff_insert on storage.objects;
create policy eff_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'estado-fisico-fotos' and ef_puede());

-- 5) El bot de la PC (C:\RPA_IHTT) entra con la service_role. En este proyecto la
--    service_role NO tiene permisos por defecto en las tablas, así que se dan aquí:
--    lee las pendientes y les cambia el estado (en_portal / emitida / error).
grant select, update on public.ef_revisiones to service_role;

-- 6) Editar desde la tablet una revisión que sigue en cola ('enviada') o con error.
--    La que el bot ya está llenando (en_portal) o ya emitida no se puede tocar.
--    Al guardar vuelve a 'enviada' y queda quién la editó y cuándo.
alter table public.ef_revisiones add column if not exists editado_por_nombre text;
alter table public.ef_revisiones add column if not exists editado_at timestamptz;

drop policy if exists ef_rev_update_cola on public.ef_revisiones;
create policy ef_rev_update_cola on public.ef_revisiones for update to authenticated
  using (ef_puede() and estado in ('enviada', 'error'))
  with check (ef_puede() and estado = 'enviada' and revision_ihtt is null and codigo_ihtt is null);

-- Al editar desde la tablet no se cambia quién la hizo ni cuándo.
create or replace function public.ef_revisiones_proteger() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.role() = 'authenticated' and not _km_es_admin() then
    new.realizado_por        := old.realizado_por;
    new.realizado_por_nombre := old.realizado_por_nombre;
    new.creada_en_tablet     := old.creada_en_tablet;
    new.created_at           := old.created_at;
  end if;
  return new;
end $$;
drop trigger if exists ef_revisiones_proteger on public.ef_revisiones;
create trigger ef_revisiones_proteger before update on public.ef_revisiones
  for each row execute function public.ef_revisiones_proteger();

-- 7) Corregir una revisión YA EMITIDA: se envía una revisión nueva que la
--    reemplaza (solo administración). Cuando el bot emite la nueva, marca la
--    anterior como 'anulada' con el número que la reemplazó.
alter table public.ef_revisiones add column if not exists reemplaza_id uuid references public.ef_revisiones(id);
alter table public.ef_revisiones add column if not exists reemplaza_ihtt text;
alter table public.ef_revisiones add column if not exists reemplazada_por_ihtt text;
-- Una sola corrección viva por revisión.
create unique index if not exists ef_revisiones_reemplaza_uq on public.ef_revisiones (reemplaza_id)
  where reemplaza_id is not null and estado <> 'anulada';

drop policy if exists ef_rev_insert on public.ef_revisiones;
create policy ef_rev_insert on public.ef_revisiones for insert to authenticated
  with check (ef_puede() and estado = 'enviada' and revision_ihtt is null
              and realizado_por = (select id from usuarios where auth_user_id = auth.uid())
              and (reemplaza_id is null or _km_es_admin()));

-- Al editar desde la tablet tampoco se cambia a cuál revisión corrige.
-- security definer: el bot (service_role) no puede ejecutar _km_es_admin() y sin
-- esto cualquier cambio del bot fallaba con "permission denied for function _km_es_admin".
create or replace function public.ef_revisiones_proteger() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.role() = 'authenticated' and not _km_es_admin() then
    new.realizado_por        := old.realizado_por;
    new.realizado_por_nombre := old.realizado_por_nombre;
    new.creada_en_tablet     := old.creada_en_tablet;
    new.created_at           := old.created_at;
    new.reemplaza_id         := old.reemplaza_id;
    new.reemplaza_ihtt       := old.reemplaza_ihtt;
  end if;
  return new;
end $$;

-- 8) BORRADORES: la revisión se guarda a medias en CONTAMAX (estado 'borrador').
--    El bot solo toma 'enviada', así que no la ve hasta que alguien la complete y la envíe.
alter table public.ef_revisiones drop constraint if exists ef_revisiones_estado_check;
alter table public.ef_revisiones add constraint ef_revisiones_estado_check
  check (estado in ('borrador', 'enviada', 'en_portal', 'emitida', 'anulada', 'error'));
-- En borrador todavía puede no tener resultado.
alter table public.ef_revisiones alter column resultado drop not null;
alter table public.ef_revisiones drop constraint if exists ef_revisiones_resultado_check;
alter table public.ef_revisiones add constraint ef_revisiones_resultado_check
  check (resultado in ('APROBADA', 'RECHAZADA') or (resultado is null and estado = 'borrador'));

drop policy if exists ef_rev_insert on public.ef_revisiones;
create policy ef_rev_insert on public.ef_revisiones for insert to authenticated
  with check (ef_puede() and estado in ('borrador', 'enviada') and revision_ihtt is null
              and realizado_por = (select id from usuarios where auth_user_id = auth.uid())
              and (reemplaza_id is null or _km_es_admin()));

drop policy if exists ef_rev_update_cola on public.ef_revisiones;
create policy ef_rev_update_cola on public.ef_revisiones for update to authenticated
  using (ef_puede() and estado in ('borrador', 'enviada', 'error'))
  with check (ef_puede() and estado in ('borrador', 'enviada') and revision_ihtt is null and codigo_ihtt is null);

-- Un borrador se puede eliminar; lo demás no.
grant delete on public.ef_revisiones to authenticated;
drop policy if exists ef_rev_delete_borrador on public.ef_revisiones;
create policy ef_rev_delete_borrador on public.ef_revisiones for delete to authenticated
  using (ef_puede() and estado = 'borrador');

-- El prellenado por placa no usa borradores (pueden estar a medias).
create or replace function public.ef_ultimo_por_placa(p_placa text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_norm text := regexp_replace(upper(coalesce(p_placa, '')), '[^A-Z0-9]', '', 'g');
  v_tab  jsonb;
  v_ihtt jsonb;
begin
  if not ef_puede() then raise exception 'Sin permiso para estados físicos'; end if;
  if length(v_norm) < 6 then return jsonb_build_object('tablet', null, 'ihtt', null); end if;

  select to_jsonb(r) - 'fotos' - 'error_msg' into v_tab
    from ef_revisiones r
   where r.placa_norm = v_norm and r.estado not in ('anulada', 'borrador')
   order by r.created_at desc limit 1;

  select jsonb_build_object('revision', e.revision, 'tipo', e.tipo, 'servicio', e.servicio,
                            'propietario', e.propietario, 'resultado', e.resultado,
                            'fecha', e.fecha_subida, 'veces', count(*) over ())
    into v_ihtt
    from estados_fisicos e
   where e.placa_norm = v_norm and e.categoria = 'estado_fisico' and not coalesce(e.descartado, false)
   order by e.created_at desc limit 1;

  return jsonb_build_object('tablet', v_tab, 'ihtt', v_ihtt);
end $$;

-- 9) PDF del IHTT (comprobante y constancia) en la ficha de cada revisión.
--    Los sube el bot de la PC; en CONTAMAX solo se ven/descargan.
alter table public.ef_revisiones add column if not exists pdf_comprobante text;
alter table public.ef_revisiones add column if not exists pdf_constancia text;
alter table public.ef_revisiones add column if not exists constancia_num text;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('estado-fisico-pdf', 'estado-fisico-pdf', false, 10485760, array['application/pdf'])
on conflict (id) do update
  set public = false, file_size_limit = 10485760, allowed_mime_types = array['application/pdf'];

drop policy if exists efp_select on storage.objects;
create policy efp_select on storage.objects for select to authenticated
  using (bucket_id = 'estado-fisico-pdf' and ef_puede());

-- 10) RECUPERAR PDF de revisiones pasadas. En CONTAMAX se marca "Recuperar PDF"
--     en las revisiones del IHTT de una placa; el bot de la PC entra al portal,
--     baja el comprobante y la constancia (con el código de la revisión) y los
--     deja en la ficha de recuperación.
alter table public.estados_fisicos add column if not exists codigo text;   -- código del portal (el reporte lo guarda)

create table if not exists public.ef_recuperaciones (
  id                uuid primary key default gen_random_uuid(),
  revision_ihtt     text not null,
  placa             text not null,
  placa_norm        text generated always as (regexp_replace(upper(placa), '[^A-Z0-9]', '', 'g')) stored,
  tipo              text,
  estado            text not null default 'pendiente' check (estado in ('pendiente', 'en_proceso', 'lista', 'error')),
  error_msg         text,
  aviso             text,
  fecha_inspeccion  date,
  pdf_comprobante   text,
  pdf_constancia    text,
  constancia_num    text,
  pedido_por        uuid references public.usuarios(id),
  pedido_por_nombre text,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  lista_at          timestamptz
);
create unique index if not exists ef_recup_revision_uq on public.ef_recuperaciones (revision_ihtt);
create index if not exists ef_recup_estado_idx on public.ef_recuperaciones (estado, created_at);

alter table public.ef_recuperaciones enable row level security;
revoke all on public.ef_recuperaciones from anon, authenticated;
grant select on public.ef_recuperaciones to authenticated;          -- pedir/reintentar solo por la función de abajo
grant select, update on public.ef_recuperaciones to service_role;   -- el bot
drop policy if exists ef_recup_select on public.ef_recuperaciones;
create policy ef_recup_select on public.ef_recuperaciones for select to authenticated using (ef_puede());

-- Todas las revisiones del IHTT de una placa, con su PDF si ya lo tenemos
-- (de la tablet o recuperado) y si hay un pedido al bot.
create or replace function public.ef_ihtt_por_placa(p_placa text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_norm text := regexp_replace(upper(coalesce(p_placa, '')), '[^A-Z0-9]', '', 'g');
begin
  if not ef_puede() then raise exception 'Sin permiso para estados físicos'; end if;
  if length(v_norm) < 5 then return '[]'::jsonb; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'revision', e.revision, 'tipo', e.tipo, 'resultado', e.resultado,
             'propietario', e.propietario, 'fecha', e.fecha_subida,
             'pdf_comprobante', coalesce(t.pdf_comprobante, r.pdf_comprobante),
             'pdf_constancia',  coalesce(t.pdf_constancia, r.pdf_constancia),
             'constancia_num',  coalesce(t.constancia_num, r.constancia_num),
             'recup_estado', r.estado, 'recup_error', r.error_msg, 'recup_aviso', r.aviso)
           order by e.fecha_subida desc nulls last, e.created_at desc)
      from estados_fisicos e
      left join lateral (select x.pdf_comprobante, x.pdf_constancia, x.constancia_num
                           from ef_revisiones x
                          where x.revision_ihtt = e.revision and x.pdf_comprobante is not null
                          limit 1) t on true
      left join ef_recuperaciones r on r.revision_ihtt = e.revision
     where e.placa_norm = v_norm and e.categoria = 'estado_fisico' and not coalesce(e.descartado, false)
  ), '[]'::jsonb);
end $$;
revoke all on function public.ef_ihtt_por_placa(text) from public, anon;
grant execute on function public.ef_ihtt_por_placa(text) to authenticated;

-- Pedir al bot (o reintentar si dio error). Devuelve cuántas quedaron pedidas.
create or replace function public.ef_pedir_recuperacion(p_revisiones text[]) returns integer
language plpgsql security definer set search_path = public as $$
declare
  v_id     uuid;
  v_nombre text;
  v_rev    text;
  e        record;
  n        integer := 0;
  k        integer;
begin
  if not ef_puede() then raise exception 'Sin permiso para estados físicos'; end if;
  select id, nombre into v_id, v_nombre from usuarios where auth_user_id = auth.uid();
  foreach v_rev in array coalesce(p_revisiones, '{}') loop
    select revision, placa, tipo into e
      from estados_fisicos
     where revision = v_rev and categoria = 'estado_fisico'
     limit 1;
    continue when not found;
    -- Si ya tiene PDF (emitida desde la tablet) no hace falta pedirla.
    continue when exists (select 1 from ef_revisiones
                           where revision_ihtt = v_rev and pdf_comprobante is not null);
    insert into ef_recuperaciones (revision_ihtt, placa, tipo, pedido_por, pedido_por_nombre)
    values (e.revision, coalesce(e.placa, ''), e.tipo, v_id, v_nombre)
    on conflict (revision_ihtt) do update
       set estado = 'pendiente', error_msg = null, aviso = null,
           pedido_por = excluded.pedido_por, pedido_por_nombre = excluded.pedido_por_nombre,
           updated_at = now()
     where ef_recuperaciones.estado = 'error';
    get diagnostics k = row_count;
    n := n + k;
  end loop;
  return n;
end $$;
revoke all on function public.ef_pedir_recuperacion(text[]) from public, anon;
grant execute on function public.ef_pedir_recuperacion(text[]) to authenticated;

-- 11) BUSCAR UNA PLACA EN EL PORTAL. Para revisiones que no están en el Excel ni
--     en CONTAMAX: se pide la placa, el bot la busca en Revisiones → Consulta,
--     anota cada revisión que encuentre como recuperación (con su código) y baja
--     sus PDF en la misma corrida. No toca estados_fisicos (facturación).
alter table public.ef_recuperaciones add column if not exists codigo      text;
alter table public.ef_recuperaciones add column if not exists resultado   text;
alter table public.ef_recuperaciones add column if not exists propietario text;
alter table public.ef_recuperaciones add column if not exists origen      text;   -- 'busqueda' = la encontró el bot por placa
grant insert on public.ef_recuperaciones to service_role;

create table if not exists public.ef_busquedas (
  id                uuid primary key default gen_random_uuid(),
  placa             text not null,
  placa_norm        text generated always as (regexp_replace(upper(placa), '[^A-Z0-9]', '', 'g')) stored,
  estado            text not null default 'pendiente' check (estado in ('pendiente', 'en_proceso', 'lista', 'error')),
  encontradas       integer,
  nuevas            integer,
  error_msg         text,
  pedido_por        uuid references public.usuarios(id),
  pedido_por_nombre text,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  lista_at          timestamptz
);
create unique index if not exists ef_busq_abierta_uq on public.ef_busquedas (placa_norm)
  where estado in ('pendiente', 'en_proceso');
create index if not exists ef_busq_estado_idx on public.ef_busquedas (estado, created_at);

alter table public.ef_busquedas enable row level security;
revoke all on public.ef_busquedas from anon, authenticated;
grant select on public.ef_busquedas to authenticated;
grant select, update on public.ef_busquedas to service_role;
drop policy if exists ef_busq_select on public.ef_busquedas;
create policy ef_busq_select on public.ef_busquedas for select to authenticated using (ef_puede());

create or replace function public.ef_pedir_busqueda(p_placa text) returns boolean
language plpgsql security definer set search_path = public as $$
declare
  v_norm   text := regexp_replace(upper(coalesce(p_placa, '')), '[^A-Z0-9]', '', 'g');
  v_id     uuid;
  v_nombre text;
begin
  if not ef_puede() then raise exception 'Sin permiso para estados físicos'; end if;
  if length(v_norm) < 5 then raise exception 'Placa inválida'; end if;
  if exists (select 1 from ef_busquedas where placa_norm = v_norm and estado in ('pendiente', 'en_proceso')) then
    return false;   -- ya está pedida
  end if;
  select id, nombre into v_id, v_nombre from usuarios where auth_user_id = auth.uid();
  insert into ef_busquedas (placa, pedido_por, pedido_por_nombre) values (v_norm, v_id, v_nombre);
  return true;
end $$;
revoke all on function public.ef_pedir_busqueda(text) from public, anon;
grant execute on function public.ef_pedir_busqueda(text) to authenticated;

-- La consulta por placa ahora suma lo que encontró el bot en el portal.
create or replace function public.ef_ihtt_por_placa(p_placa text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_norm text := regexp_replace(upper(coalesce(p_placa, '')), '[^A-Z0-9]', '', 'g');
begin
  if not ef_puede() then raise exception 'Sin permiso para estados físicos'; end if;
  if length(v_norm) < 5 then return '[]'::jsonb; end if;
  return coalesce((
    select jsonb_agg(s.x order by s.x->>'fecha' desc nulls last)
      from (
        select jsonb_build_object(
                 'revision', e.revision, 'tipo', e.tipo, 'resultado', e.resultado,
                 'propietario', e.propietario, 'fecha', e.fecha_subida,
                 'pdf_comprobante', coalesce(t.pdf_comprobante, r.pdf_comprobante),
                 'pdf_constancia',  coalesce(t.pdf_constancia, r.pdf_constancia),
                 'constancia_num',  coalesce(t.constancia_num, r.constancia_num),
                 'recup_estado', r.estado, 'recup_error', r.error_msg, 'recup_aviso', r.aviso) as x
          from estados_fisicos e
          left join lateral (select x.pdf_comprobante, x.pdf_constancia, x.constancia_num
                               from ef_revisiones x
                              where x.revision_ihtt = e.revision and x.pdf_comprobante is not null
                              limit 1) t on true
          left join ef_recuperaciones r on r.revision_ihtt = e.revision
         where e.placa_norm = v_norm and e.categoria = 'estado_fisico' and not coalesce(e.descartado, false)
        union all
        select jsonb_build_object(
                 'revision', r.revision_ihtt, 'tipo', r.tipo, 'resultado', r.resultado,
                 'propietario', r.propietario, 'fecha', r.fecha_inspeccion,
                 'pdf_comprobante', r.pdf_comprobante, 'pdf_constancia', r.pdf_constancia,
                 'constancia_num', r.constancia_num,
                 'recup_estado', r.estado, 'recup_error', r.error_msg, 'recup_aviso', r.aviso,
                 'del_portal', true)
          from ef_recuperaciones r
         where r.placa_norm = v_norm
           and not exists (select 1 from estados_fisicos e
                            where e.revision = r.revision_ihtt and e.categoria = 'estado_fisico')
      ) s
  ), '[]'::jsonb);
end $$;

-- Reintentar también las que encontró el bot (no están en estados_fisicos).
create or replace function public.ef_pedir_recuperacion(p_revisiones text[]) returns integer
language plpgsql security definer set search_path = public as $$
declare
  v_id     uuid;
  v_nombre text;
  v_rev    text;
  e        record;
  n        integer := 0;
  k        integer;
begin
  if not ef_puede() then raise exception 'Sin permiso para estados físicos'; end if;
  select id, nombre into v_id, v_nombre from usuarios where auth_user_id = auth.uid();
  foreach v_rev in array coalesce(p_revisiones, '{}') loop
    select revision, placa, tipo into e
      from estados_fisicos
     where revision = v_rev and categoria = 'estado_fisico'
     limit 1;
    if not found then
      update ef_recuperaciones
         set estado = 'pendiente', error_msg = null, aviso = null,
             pedido_por = v_id, pedido_por_nombre = v_nombre, updated_at = now()
       where revision_ihtt = v_rev and estado = 'error';
      get diagnostics k = row_count;
      n := n + k;
      continue;
    end if;
    continue when exists (select 1 from ef_revisiones
                           where revision_ihtt = v_rev and pdf_comprobante is not null);
    insert into ef_recuperaciones (revision_ihtt, placa, tipo, pedido_por, pedido_por_nombre)
    values (e.revision, coalesce(e.placa, ''), e.tipo, v_id, v_nombre)
    on conflict (revision_ihtt) do update
       set estado = 'pendiente', error_msg = null, aviso = null,
           pedido_por = excluded.pedido_por, pedido_por_nombre = excluded.pedido_por_nombre,
           updated_at = now()
     where ef_recuperaciones.estado = 'error';
    get diagnostics k = row_count;
    n := n + k;
  end loop;
  return n;
end $$;

commit;

-- 12) VARIOS BOTS A LA VEZ (una PC por bot). Cada bot anota el nombre de su PC
--     al tomar una revisión, recuperación o búsqueda. Tomar ya es atómico (solo
--     si sigue libre); esto sirve para que, al arrancar, cada bot destrabe solo
--     lo suyo y no lo que otro bot está llenando en ese momento.
begin;
alter table public.ef_revisiones     add column if not exists bot_pc text;
alter table public.ef_recuperaciones add column if not exists bot_pc text;
alter table public.ef_busquedas      add column if not exists bot_pc text;
commit;

-- 13) COMPROBANTE SIN VER. Una revisión recién emitida sale en dorado en
--     CONTAMAX hasta que alguien abre su comprobante: así se sabe que nadie la
--     ha entregado. Se anota quién lo vio primero y cuándo.
--     Las emitidas que ya existían quedan como vistas (ya se entregaron).
begin;
alter table public.ef_revisiones add column if not exists pdf_visto_at timestamptz;
alter table public.ef_revisiones add column if not exists pdf_visto_por_nombre text;
update public.ef_revisiones set pdf_visto_at = coalesce(emitida_at, now()), pdf_visto_por_nombre = '(antes del aviso)'
 where estado in ('emitida', 'anulada') and pdf_visto_at is null;

create or replace function public.ef_marcar_pdf_visto(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v_nombre text;
begin
  if not ef_puede() then raise exception 'Sin permiso para estados físicos'; end if;
  select nombre into v_nombre from usuarios where auth_user_id = auth.uid();
  update ef_revisiones set pdf_visto_at = now(), pdf_visto_por_nombre = v_nombre
   where id = p_id and pdf_visto_at is null and pdf_comprobante is not null;
end $$;
revoke all on function public.ef_marcar_pdf_visto(uuid) from public, anon;
grant execute on function public.ef_marcar_pdf_visto(uuid) to authenticated;
commit;

-- 14) ORDEN DE LA COLA. "⬆ Primero" en CONTAMAX adelanta una revisión: el bot
--     toma primero las de prioridad (la última que tocaron va de primera) y
--     después por orden de llegada. El bot vuelve a leer el orden entre una y otra.
begin;
alter table public.ef_revisiones add column if not exists prioridad timestamptz;

create or replace function public.ef_poner_primero(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not ef_puede() then raise exception 'Sin permiso para estados físicos'; end if;
  update ef_revisiones set prioridad = now() where id = p_id and estado = 'enviada';
  if not found then raise exception 'Ya no está en la cola (la tomó el bot o cambió de estado)'; end if;
end $$;
revoke all on function public.ef_poner_primero(uuid) from public, anon;
grant execute on function public.ef_poner_primero(uuid) to authenticated;
commit;

-- 15) CONSTANCIA APARTE. A una revisión ya emitida que salió sin constancia de
--     repotenciación se le pide desde CONTAMAX ("📄 Pedir constancia"). El bot
--     llena Constancias → Nueva Constancia con los datos de la revisión, se
--     detiene antes de Guardar y, al guardarse, sube la constancia a la misma ficha.
--     constancia_pedida: 'pedida' → 'en_portal' (el bot la llena) → null (lista)
--     o 'error' (con constancia_error). Ya no hace falta corregir la revisión.
begin;
alter table public.ef_revisiones add column if not exists constancia_pedida text
  check (constancia_pedida in ('pedida', 'en_portal', 'error'));
alter table public.ef_revisiones add column if not exists constancia_pedida_at timestamptz;
alter table public.ef_revisiones add column if not exists constancia_pedida_por_nombre text;
alter table public.ef_revisiones add column if not exists constancia_error text;
create index if not exists ef_rev_const_pedida_idx on public.ef_revisiones (constancia_pedida_at)
  where constancia_pedida is not null;

create or replace function public.ef_pedir_constancia(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v_nombre text;
begin
  if not ef_puede() then raise exception 'Sin permiso para estados físicos'; end if;
  select nombre into v_nombre from usuarios where auth_user_id = auth.uid();
  update ef_revisiones
     set constancia_pedida = 'pedida', constancia_pedida_at = now(),
         constancia_pedida_por_nombre = v_nombre, constancia_error = null
   where id = p_id and estado = 'emitida' and pdf_constancia is null
     and coalesce(constancia, false) = false
     and (constancia_pedida is null or constancia_pedida = 'error');
  if not found then raise exception 'Esta revisión ya tiene constancia o ya está pedida'; end if;
end $$;
revoke all on function public.ef_pedir_constancia(uuid) from public, anon;
grant execute on function public.ef_pedir_constancia(uuid) to authenticated;

create or replace function public.ef_cancelar_constancia(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not ef_puede() then raise exception 'Sin permiso para estados físicos'; end if;
  update ef_revisiones set constancia_pedida = null, constancia_error = null
   where id = p_id and constancia_pedida in ('pedida', 'error');
  if not found then raise exception 'El bot ya la está llenando en el portal'; end if;
end $$;
revoke all on function public.ef_cancelar_constancia(uuid) from public, anon;
grant execute on function public.ef_cancelar_constancia(uuid) to authenticated;
commit;

-- 16) HISTORIAL DE CADA REVISIÓN. Un disparador anota lo que le pasa a la ficha
--     (enviada, editada, el bot la llenó, error, emitida, vista, constancia,
--     corregida/anulada) con fecha y quién. Botón "🕘 Historial" en CONTAMAX.
--     Lo de antes de este paso se arma con las fechas que ya tiene la fila.
begin;
create table if not exists public.ef_eventos (
  id          bigserial primary key,
  revision_id uuid not null references public.ef_revisiones(id) on delete cascade,
  at          timestamptz not null default now(),
  tipo        text not null,
  texto       text not null,
  por         text
);
create index if not exists ef_eventos_rev on public.ef_eventos (revision_id, at);
alter table public.ef_eventos enable row level security;
grant select on public.ef_eventos to authenticated;
drop policy if exists ef_ev_select on public.ef_eventos;
create policy ef_ev_select on public.ef_eventos for select to authenticated using (ef_puede());

create or replace function public.ef_revisiones_bitacora() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_por text;
  v_bot text := 'Bot' || coalesce(' (' || new.bot_pc || ')', '');
begin
  select nombre into v_por from usuarios where auth_user_id = auth.uid();
  if v_por is null and coalesce(auth.jwt() ->> 'role', '') = 'service_role' then v_por := v_bot; end if;

  if tg_op = 'INSERT' then
    insert into ef_eventos (revision_id, tipo, texto, por) values (new.id, 'creada',
      case when new.estado = 'borrador' then 'Guardada como borrador' else 'Llenada y enviada al bot' end
      || coalesce(' · corrige a ' || new.reemplaza_ihtt, ''), coalesce(new.realizado_por_nombre, v_por));
    return new;
  end if;

  if new.estado is distinct from old.estado then
    insert into ef_eventos (revision_id, tipo, texto, por) values (new.id, 'estado:' || new.estado,
      case new.estado
        when 'enviada'   then case old.estado when 'borrador' then 'Borrador completado y enviado al bot'
                                              when 'error' then 'Reintentada: vuelve a la cola del bot'
                                              else 'Vuelve a la cola del bot' end
        when 'en_portal' then 'El bot la está llenando en el portal'
        when 'error'     then 'Error: ' || coalesce(new.error_msg, 'sin detalle')
        when 'emitida'   then 'Emitida en el IHTT' || coalesce(' · ' || new.revision_ihtt, '') || coalesce(' · constancia ' || new.constancia_num, '')
        when 'anulada'   then 'Anulada' || coalesce(' · la reemplaza ' || new.reemplazada_por_ihtt, '')
        else 'Estado: ' || new.estado end,
      case when new.estado in ('en_portal', 'emitida') and v_por is null then v_bot else v_por end);
  end if;

  if new.editado_at is distinct from old.editado_at and new.editado_at is not null then
    insert into ef_eventos (revision_id, tipo, texto, por) values (new.id, 'editada', 'Editada', coalesce(new.editado_por_nombre, v_por));
  end if;
  if old.pdf_visto_at is null and new.pdf_visto_at is not null then
    insert into ef_eventos (revision_id, tipo, texto, por) values (new.id, 'visto', 'Abrió el comprobante', coalesce(new.pdf_visto_por_nombre, v_por));
  end if;
  if new.prioridad is distinct from old.prioridad and new.prioridad is not null then
    insert into ef_eventos (revision_id, tipo, texto, por) values (new.id, 'primero', 'Pasada de primera en la cola del bot', v_por);
  end if;
  if new.constancia_pedida is distinct from old.constancia_pedida then
    insert into ef_eventos (revision_id, tipo, texto, por) values (new.id, 'constancia',
      case
        when new.constancia_pedida = 'pedida'    then 'Constancia pedida al bot'
        when new.constancia_pedida = 'en_portal' then 'El bot está llenando la constancia en el portal'
        when new.constancia_pedida = 'error'     then 'Constancia con error: ' || coalesce(new.constancia_error, 'sin detalle')
        when new.pdf_constancia is not null      then 'Constancia emitida' || coalesce(' · ' || new.constancia_num, '')
        else 'Pedido de constancia quitado' end,
      case when new.constancia_pedida = 'pedida' then coalesce(new.constancia_pedida_por_nombre, v_por) else coalesce(v_por, v_bot) end);
  end if;
  return new;
end $$;

drop trigger if exists ef_revisiones_bitacora on public.ef_revisiones;
create trigger ef_revisiones_bitacora after insert or update on public.ef_revisiones
  for each row execute function public.ef_revisiones_bitacora();
commit;

-- 17) ANULAR (solo super admin). Para una revisión emitida que se canceló en el portal
--     (Revisiones → Cancelar Revisión) sin hacer otra en su lugar: queda anulada
--     con su motivo y sale de la conciliación (descartada) si no se facturó.
begin;
alter table public.ef_revisiones add column if not exists anulada_motivo text;
alter table public.ef_revisiones add column if not exists anulada_por_nombre text;
alter table public.ef_revisiones add column if not exists anulada_at timestamptz;

create or replace function public.ef_anular(p_id uuid, p_motivo text) returns text
language plpgsql security definer set search_path = public as $$
declare
  v_nombre text; v_ftt text; v_n int; v_fact int;
begin
  if not exists (select 1 from usuarios where auth_user_id = auth.uid() and rol = 'super_admin' and coalesce(activo, true))
    then raise exception 'Solo el super admin puede anular'; end if;
  if length(trim(coalesce(p_motivo, ''))) < 5 then raise exception 'Escribí el motivo'; end if;
  select nombre into v_nombre from usuarios where auth_user_id = auth.uid();
  update ef_revisiones
     set estado = 'anulada', anulada_motivo = trim(p_motivo), anulada_por_nombre = v_nombre,
         anulada_at = now(), constancia_pedida = null, constancia_error = null
   where id = p_id and estado = 'emitida'
  returning revision_ihtt into v_ftt;
  if not found then raise exception 'Solo se anula una revisión emitida'; end if;
  if v_ftt is null then return 'Anulada.'; end if;
  select count(*) filter (where facturado) into v_fact from estados_fisicos where revision = v_ftt and not coalesce(descartado, false);
  update estados_fisicos
     set descartado = true, motivo_descarte = 'Anulada: ' || trim(p_motivo), descartado_por = v_nombre,
         fecha_descarte = now(), monto = 0
   where revision = v_ftt and not coalesce(facturado, false) and not coalesce(descartado, false);
  get diagnostics v_n = row_count;
  return case
    when v_fact > 0 then 'Anulada. OJO: ' || v_ftt || ' ya estaba FACTURADA en la conciliación: revisala ahí.'
    when v_n > 0 then 'Anulada y descartada de la conciliación.'
    else 'Anulada (no estaba pendiente en la conciliación).' end;
end $$;
revoke all on function public.ef_anular(uuid, text) from public, anon;
grant execute on function public.ef_anular(uuid, text) to authenticated;

create or replace function public.ef_revisiones_bitacora() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_por text;
  v_bot text := 'Bot' || coalesce(' (' || new.bot_pc || ')', '');
begin
  select nombre into v_por from usuarios where auth_user_id = auth.uid();
  if v_por is null and coalesce(auth.jwt() ->> 'role', '') = 'service_role' then v_por := v_bot; end if;

  if tg_op = 'INSERT' then
    insert into ef_eventos (revision_id, tipo, texto, por) values (new.id, 'creada',
      case when new.estado = 'borrador' then 'Guardada como borrador' else 'Llenada y enviada al bot' end
      || coalesce(' · corrige a ' || new.reemplaza_ihtt, ''), coalesce(new.realizado_por_nombre, v_por));
    return new;
  end if;

  if new.estado is distinct from old.estado then
    insert into ef_eventos (revision_id, tipo, texto, por) values (new.id, 'estado:' || new.estado,
      case new.estado
        when 'enviada'   then case old.estado when 'borrador' then 'Borrador completado y enviado al bot'
                                              when 'error' then 'Reintentada: vuelve a la cola del bot'
                                              else 'Vuelve a la cola del bot' end
        when 'en_portal' then 'El bot la está llenando en el portal'
        when 'error'     then 'Error: ' || coalesce(new.error_msg, 'sin detalle')
        when 'emitida'   then 'Emitida en el IHTT' || coalesce(' · ' || new.revision_ihtt, '') || coalesce(' · constancia ' || new.constancia_num, '')
        when 'anulada'   then 'Anulada' || coalesce(' · la reemplaza ' || new.reemplazada_por_ihtt, '') || coalesce(' · motivo: ' || new.anulada_motivo, '')
        else 'Estado: ' || new.estado end,
      case when new.estado in ('en_portal', 'emitida') and v_por is null then v_bot else v_por end);
  end if;

  if new.editado_at is distinct from old.editado_at and new.editado_at is not null then
    insert into ef_eventos (revision_id, tipo, texto, por) values (new.id, 'editada', 'Editada', coalesce(new.editado_por_nombre, v_por));
  end if;
  if old.pdf_visto_at is null and new.pdf_visto_at is not null then
    insert into ef_eventos (revision_id, tipo, texto, por) values (new.id, 'visto', 'Abrió el comprobante', coalesce(new.pdf_visto_por_nombre, v_por));
  end if;
  if new.prioridad is distinct from old.prioridad and new.prioridad is not null then
    insert into ef_eventos (revision_id, tipo, texto, por) values (new.id, 'primero', 'Pasada de primera en la cola del bot', v_por);
  end if;
  if new.constancia_pedida is distinct from old.constancia_pedida then
    insert into ef_eventos (revision_id, tipo, texto, por) values (new.id, 'constancia',
      case
        when new.constancia_pedida = 'pedida'    then 'Constancia pedida al bot'
        when new.constancia_pedida = 'en_portal' then 'El bot está llenando la constancia en el portal'
        when new.constancia_pedida = 'error'     then 'Constancia con error: ' || coalesce(new.constancia_error, 'sin detalle')
        when new.pdf_constancia is not null      then 'Constancia emitida' || coalesce(' · ' || new.constancia_num, '')
        else 'Pedido de constancia quitado' end,
      case when new.constancia_pedida = 'pedida' then coalesce(new.constancia_pedida_por_nombre, v_por) else coalesce(v_por, v_bot) end);
  end if;
  return new;
end $$;
commit;

-- 18) IMPRESIONES. El comprobante y la constancia se abren desde CONTAMAX
--     pidiendo para qué cliente son: queda anotado quién, cuándo y para quién
--     (historial y ficha). El bot ya no deja el PDF abierto ni copia en la PC.
begin;
alter table public.ef_revisiones add column if not exists impresiones int not null default 0;
alter table public.ef_revisiones add column if not exists impreso_at timestamptz;
alter table public.ef_revisiones add column if not exists impreso_por_nombre text;
alter table public.ef_revisiones add column if not exists impreso_cliente text;

create or replace function public.ef_registrar_impresion(p_id uuid, p_doc text, p_cliente text) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_nombre text;
  v_cli text := left(trim(coalesce(p_cliente, '')), 120);
  v_comp boolean := coalesce(p_doc, '') <> 'constancia';
begin
  if not ef_puede() then raise exception 'Sin permiso para estados físicos'; end if;
  if length(v_cli) < 3 then raise exception 'Escribí el nombre del cliente'; end if;
  select nombre into v_nombre from usuarios where auth_user_id = auth.uid();
  update ef_revisiones
     set impresiones = impresiones + 1, impreso_at = now(), impreso_por_nombre = v_nombre, impreso_cliente = v_cli,
         pdf_visto_por_nombre = case when v_comp and pdf_visto_at is null then v_nombre else pdf_visto_por_nombre end,
         pdf_visto_at = case when v_comp and pdf_visto_at is null then now() else pdf_visto_at end
   where id = p_id;
  if not found then raise exception 'No existe esa revisión'; end if;
  -- El disparador anota "Abrió el comprobante"; esta línea ya lo dice con el cliente.
  delete from ef_eventos where revision_id = p_id and tipo = 'visto' and at = now();
  insert into ef_eventos (revision_id, tipo, texto, por) values (p_id, 'impreso',
    'Abrió ' || case when v_comp then 'el comprobante' else 'la constancia' end || ' para imprimir · cliente: ' || v_cli, v_nombre);
end $$;
revoke all on function public.ef_registrar_impresion(uuid, text, text) from public, anon;
grant execute on function public.ef_registrar_impresion(uuid, text, text) to authenticated;
commit;
