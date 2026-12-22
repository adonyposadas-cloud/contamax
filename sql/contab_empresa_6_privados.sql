-- ════════════════════════════════════════════════════════════════════════════
-- CONTABILIDAD POR EMPRESA · Las contabilidades personales solo para Super Admin
--
-- Los centros privados (Adony Posadas, Alyn, Maximino Hijo, Adonis Francisco)
-- son contabilidad personal. En "Contabilidad por empresa" solo el Super Admin
-- puede elegirlos; un Contador recibe un error aunque llame la función a mano.
-- (Un usuario de Consulta solo ve la empresa que el Super Admin le asignó.)
--
-- Es la misma función de contab_empresa_2_base.sql con UNA condición nueva,
-- marcada con ►. Las funciones de partidas y saldos la usan por dentro, así
-- que quedan cubiertas.
--
-- Correr una vez en Supabase → SQL Editor.
-- ════════════════════════════════════════════════════════════════════════════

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

  -- ► Contabilidad personal (centro privado): solo Super Admin.
  if v_rol = 'contador' and exists (select 1 from centros_costo c where c.id = v_emp and c.privado) then
    raise exception 'La contabilidad de este centro es privada: solo la puede ver el Super Admin';
  end if;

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

-- Comprobación: tiene que decir true
select pg_get_functiondef('public.contab_empresa_libro'::regproc) ilike '%es privada%' as actualizada;
