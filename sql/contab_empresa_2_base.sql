-- ════════════════════════════════════════════════════════════════════════════
-- CONTABILIDAD POR EMPRESA · Etapa 1 · Base
--
-- Una sola contabilidad real; cada empresa la puede ver "a su medida":
--   · sus líneas completas,
--   · las de cada otra empresa resumidas en UNA línea neta "Cuenta <empresa>",
--   · y solo las partidas aprobadas donde tiene al menos una línea propia.
-- No modifica ningún asiento: la vista se arma al vuelo.
--
-- A quién pertenece una línea:
--   1. su centro de costo;
--   2. si no tiene, la "empresa dueña" de la cuenta en el catálogo;
--   3. si tampoco, la empresa por defecto (Tecnicentro).
-- Un centro puede "reportar en" otro (centros_costo.empresa_id) para juntar
-- varios centros en una empresa. Hoy ninguno lo hace.
--
-- Correr una vez completo en Supabase → SQL Editor.
-- ════════════════════════════════════════════════════════════════════════════

-- 1) Columnas nuevas (todas opcionales; no cambian nada de lo que ya existe)
alter table centros_costo     add column if not exists es_empresa_defecto boolean not null default false;
alter table centros_costo     add column if not exists empresa_id uuid references centros_costo(id);
alter table catalogo_cuentas  add column if not exists empresa_id uuid references centros_costo(id);
alter table partidas_contables add column if not exists descripcion_privada boolean not null default false;

comment on column centros_costo.es_empresa_defecto  is 'Empresa a la que pertenece lo que no tiene centro de costo ni cuenta amarrada. Solo una.';
comment on column centros_costo.empresa_id          is 'Si este centro reporta dentro de otra empresa (agrupar centros). Null = es su propia empresa.';
comment on column catalogo_cuentas.empresa_id       is 'Empresa dueña de la cuenta, para líneas sin centro de costo. Null = empresa por defecto.';
comment on column partidas_contables.descripcion_privada is 'En la vista de otra empresa, la descripción se reemplaza por "Movimiento con <empresa>".';

-- Solo puede haber una empresa por defecto
create unique index if not exists centros_costo_un_defecto on centros_costo ((true)) where es_empresa_defecto;

update centros_costo set es_empresa_defecto = true where codigo = 'TECH';

-- 2) La función: libro diario de una empresa
create or replace function public.contab_empresa_libro(p_empresa uuid, p_desde date, p_hasta date)
returns table (
  partida_id uuid, numero_partida integer, fecha_partida date, numero_documento text,
  descripcion text, cuenta_codigo text, cuenta_nombre text, tipo text, monto numeric,
  linea_descripcion text, es_resumen boolean
)
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
#variable_conflict use_column
declare
  v_rol text; v_cc uuid; v_def uuid; v_emp uuid;
begin
  -- ── Quién pregunta ──
  -- super_admin / contador: cualquier empresa. 'consulta' (etapa 2): SOLO la
  -- suya, diga lo que diga p_empresa. Cualquier otro rol: nada.
  -- Desde el SQL Editor (sin usuario de la app) se permite para poder probar.
  select u.rol, u.centro_costo_id into v_rol, v_cc
    from usuarios u where u.auth_user_id = auth.uid() and u.activo is not false;

  select id into v_def from centros_costo where es_empresa_defecto limit 1;

  if auth.uid() is null and current_user in ('postgres', 'supabase_admin') then
    v_emp := coalesce(p_empresa, v_def);
  elsif v_rol in ('super_admin', 'contador') then
    v_emp := coalesce(p_empresa, v_def);
  elsif v_rol = 'consulta' then
    if v_cc is null then raise exception 'El usuario de consulta no tiene empresa asignada'; end if;
    v_emp := v_cc;
  else
    raise exception 'Sin permiso para ver la contabilidad por empresa';
  end if;

  if v_emp is null then raise exception 'No hay empresa por defecto configurada'; end if;
  -- Si se pidió un centro que reporta dentro de otro, se usa la empresa madre.
  select coalesce(c.empresa_id, c.id) into v_emp from centros_costo c where c.id = v_emp;

  return query
  with lin as (
    select l.id, l.partida_id, l.cuenta_codigo, l.cuenta_nombre, l.tipo, l.monto, l.descripcion,
           coalesce(ccl.empresa_id, ccl.id, cca.empresa_id, cca.id, v_def) as dueno
      from lineas_partida l
      join partidas_contables p on p.id = l.partida_id
      left join centros_costo ccl on ccl.id = l.centro_costo_id
      left join catalogo_cuentas cat on cat.codigo = l.cuenta_codigo
      left join centros_costo cca on cca.id = cat.empresa_id
     where p.estado = 'aprobada'
       and p.fecha_partida between p_desde and p_hasta
  ),
  parts as (select distinct lin.partida_id from lin where lin.dueno = v_emp),
  otras_emp as (   -- nombres de las otras empresas en cada partida (para la descripción privada)
    select lin.partida_id, string_agg(distinct c.nombre, ', ') as nombres
      from lin join centros_costo c on c.id = lin.dueno
     where lin.dueno <> v_emp and lin.partida_id in (select partida_id from parts)
     group by lin.partida_id
  ),
  propias as (
    select lin.partida_id, lin.cuenta_codigo, lin.cuenta_nombre, lin.tipo, lin.monto,
           lin.descripcion as linea_descripcion, false as es_resumen
      from lin where lin.dueno = v_emp
  ),
  resumidas as (
    select lin.partida_id, null::text as cuenta_codigo, ('Cuenta ' || c.nombre) as cuenta_nombre,
           case when sum(case when lin.tipo = 'debito' then lin.monto else -lin.monto end) > 0
                then 'debito' else 'credito' end as tipo,
           abs(sum(case when lin.tipo = 'debito' then lin.monto else -lin.monto end)) as monto,
           null::text as linea_descripcion, true as es_resumen
      from lin join centros_costo c on c.id = lin.dueno
     where lin.dueno <> v_emp and lin.partida_id in (select partida_id from parts)
     group by lin.partida_id, c.nombre
    having abs(sum(case when lin.tipo = 'debito' then lin.monto else -lin.monto end)) > 0.004
  ),
  todo as (select * from propias union all select * from resumidas)
  select t.partida_id, p.numero_partida, p.fecha_partida, p.numero_documento,
         case when p.descripcion_privada
              then 'Movimiento con ' || coalesce(o.nombres, 'otra empresa')
              else p.descripcion end,
         t.cuenta_codigo, t.cuenta_nombre, t.tipo, round(t.monto, 2), t.linea_descripcion, t.es_resumen
    from todo t
    join partidas_contables p on p.id = t.partida_id
    left join otras_emp o on o.partida_id = t.partida_id
   order by p.fecha_partida, p.numero_partida, t.es_resumen, (t.tipo = 'credito'), t.monto desc;
end
$function$;

revoke all on function public.contab_empresa_libro(uuid, date, date) from public, anon;
grant execute on function public.contab_empresa_libro(uuid, date, date) to authenticated;

-- 3) Prueba rápida: la #9301 vista como Tecnicentro (default)
select numero_partida, cuenta_nombre, tipo, monto, es_resumen
from contab_empresa_libro(null, '2026-12-01', '2026-12-31')
where numero_partida = 9301;
