-- Vacaciones: acreditar los días al cumplir cada año de trabajo, en automático.
--
-- Hasta ahora el saldo solo subía con "± Ajustar días" (a mano). Esto:
--   1. Marca con su periodo (ANIV-AAAA) los aniversarios que ya se cargaron a mano,
--      para que no se vuelvan a acreditar.
--   2. Crea la función vac_acreditar_aniversarios(desde, hasta): a cada empleado
--      activo, que no sea socio y con fecha de ingreso, cuyo aniversario caiga en el
--      rango y que no tenga ya ese periodo, le acredita 10/12/15/20 días
--      (1/2/3/4+ años, art. 346 del Código de Trabajo), con movimiento tipo
--      'aniversario' y saldo actualizado.
--   3. Carga los aniversarios pendientes de jun-dic 2026 (11 empleados, 152 días).
--   4. Programa la función todos los días a las 06:00 UTC (00:00 Honduras).
--
-- Correr completo en el SQL Editor de Supabase.

begin;

-- 1) Aniversarios ya cargados a mano ------------------------------------------
update vacaciones_movimientos set periodo = 'ANIV-2026'
where id in (
  '60e07ac4-5590-41c6-8a28-c3b156b9c9be',  -- Alex Estrada
  'ff5ff164-3387-4ba4-a14a-06fc95fa0211',  -- Bairon Juanez
  '8d66adf2-2451-405f-8200-94f5658f13b3',  -- Carlos Antúnez
  '33d626b6-322f-4704-80a1-be460fd7999c',  -- Carlos Valle
  '42d9c610-03ec-4851-912b-8cce27b151de',  -- Cristhian Hernández
  '2ab974d6-526d-499d-96ec-514ef1b070ec',  -- Dagoberto Salgado
  '1dc84625-2237-43d8-9bdf-45ea70910a1d',  -- Edwhards Trochez
  'cedf0126-518b-4caa-bc79-f8a99dc3e9fa',  -- Fredy Sánchez
  'f5e63a6a-23c7-402d-98f5-2e1f54be09fd',  -- Luis Ferrera
  'cb5ead82-8399-4333-8c5c-e54c1948d3ed',  -- Miguel Hernández
  'f253cd4d-5038-448d-9e94-59d1f9fbfdf2',  -- Omar Martínez
  '4c9b4e5b-4e1f-448e-bd3e-bd4ecf11eb55',  -- Redyn Bulnes
  '03cd6cf6-2aba-487b-909d-44379e13413d',  -- Samy Andino
  '1c03d2c3-62a0-4a82-bd66-f78289afcedc',  -- Santos Orellana
  'f31f6a37-9743-4a17-a02c-59f0142f19b8'   -- Santos Orellana (el duplicado, ya compensado con −15)
);
-- Edder Fortin: se le cargó por adelantado el año que cumple el 02/01/2027.
update vacaciones_movimientos set periodo = 'ANIV-2027'
where id = 'a1f55e2c-7517-4677-97f1-feffa3e4dea3';

-- Un solo aniversario automático por empleado y año.
create unique index if not exists ux_vacmov_aniversario
  on vacaciones_movimientos (empleado_id, periodo) where tipo = 'aniversario';

-- 2) Función ------------------------------------------------------------------
create or replace function public.vac_acreditar_aniversarios(p_desde date, p_hasta date)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  r record;
  v_saldo numeric;
  v_n integer := 0;
begin
  for r in
    with c as (
      select e.id, e.nombre, y.y,
             (e.fecha_ingreso + make_interval(years => y.y - extract(year from e.fecha_ingreso)::int))::date as aniv,
             y.y - extract(year from e.fecha_ingreso)::int as anios
      from empleados e
      cross join generate_series(extract(year from p_desde)::int, extract(year from p_hasta)::int) as y(y)
      where e.activo and not coalesce(e.es_socio, false) and e.fecha_ingreso is not null
    )
    select c.*, case when anios >= 4 then 20 when anios = 3 then 15 when anios = 2 then 12 else 10 end as dias
    from c
    where c.anios >= 1 and c.aniv between p_desde and p_hasta
      and not exists (select 1 from vacaciones_movimientos m
                      where m.empleado_id = c.id and m.periodo = 'ANIV-' || c.y)
    order by c.aniv, c.nombre
  loop
    select coalesce(vacaciones_saldo_dias, 0) into v_saldo from empleados where id = r.id for update;
    insert into vacaciones_movimientos
      (empleado_id, empleado_nombre, fecha, tipo, dias, monto, saldo_resultante, motivo, periodo, created_by)
    values
      (r.id, r.nombre, r.aniv, 'aniversario', r.dias, 0, v_saldo + r.dias,
       'Aniversario ' || r.anios || ' año(s) · periodo ' || r.y || '-' || (r.y + 1) || ' (' || r.dias || ' días)',
       'ANIV-' || r.y, 'Automático');
    update empleados set vacaciones_saldo_dias = v_saldo + r.dias where id = r.id;
    v_n := v_n + 1;
  end loop;
  return v_n;
end;
$$;

revoke all on function public.vac_acreditar_aniversarios(date, date) from public, anon, authenticated;

-- 3) Pendientes de 2026 (debe devolver 11) ------------------------------------
select public.vac_acreditar_aniversarios('2026-06-01', '2026-12-31') as acreditados_2026;

-- 4) Todos los días. Revisa la última semana por si algún día no corrió.
select cron.unschedule('vacaciones-aniversarios')
where exists (select 1 from cron.job where jobname = 'vacaciones-aniversarios');
select cron.schedule('vacaciones-aniversarios', '0 6 * * *',
  $$ select public.vac_acreditar_aniversarios(greatest(current_date - 7, date '2027-01-01'), current_date); $$);

commit;

-- Prueba: debe dar 11 empleados y 152 días.
select count(*) as empleados, sum(dias) as dias
from vacaciones_movimientos where tipo = 'aniversario' and periodo = 'ANIV-2026';
