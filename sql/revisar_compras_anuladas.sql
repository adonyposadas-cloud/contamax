-- ═══════════════════════════════════════════════════════════════
--  Revisar las partidas de compras ANULADAS (importación Compras Alpha)
--  Correr en Supabase de CONTAMAX → SQL Editor y revisar el resultado.
--
--  Por cada número de factura que tiene una anulada muestra la compra
--  (número normal o ANUL-) y su devolución (DEV-), con el debe y el haber
--  de sus líneas. Lo que debe salir:
--    · cada partida cuadra (debe = haber)
--    · la DEV- tiene el mismo total que su compra y las cuentas al revés
--    · el saldo del proveedor por documento es 0 para las anuladas
--      (JC 000-002-01-00107797 queda en L 1,459.03: es la 7970, la buena)
-- ═══════════════════════════════════════════════════════════════

with docs as (
  select distinct regexp_replace(numero_documento, '^(ANUL|DEV)-', '') as doc
    from partidas_contables
   where numero_documento ~ '^(ANUL|DEV)-'
     and estado <> 'anulada'
)
select p.numero_partida,
       p.fecha_partida,
       p.numero_documento,
       p.total,
       round(sum(l.monto) filter (where l.tipo = 'debito'), 2)  as debe,
       round(sum(l.monto) filter (where l.tipo = 'credito'), 2) as haber,
       round(sum(case when l.cuenta_codigo like '210101-%'
                      then case l.tipo when 'credito' then l.monto else -l.monto end end), 2) as efecto_proveedor,
       string_agg(distinct l.cuenta_codigo, ', ') as cuentas,
       left(p.descripcion, 90) as descripcion
  from partidas_contables p
  join docs d on regexp_replace(p.numero_documento, '^(ANUL|DEV)-', '') = d.doc
  join lineas_partida l on l.partida_id = p.id
 where p.estado <> 'anulada'
 group by p.id
 order by regexp_replace(p.numero_documento, '^(ANUL|DEV)-', ''), p.numero_partida;

-- Saldo con el proveedor por número de factura (debe ser 0 en las que solo
-- tienen compra anulada + devolución)
select regexp_replace(p.numero_documento, '^(ANUL|DEV)-', '') as factura,
       round(sum(case l.tipo when 'credito' then l.monto else -l.monto end), 2) as saldo_proveedor,
       count(distinct p.id) as partidas
  from partidas_contables p
  join lineas_partida l on l.partida_id = p.id and l.cuenta_codigo like '210101-%'
 where p.estado <> 'anulada'
   and regexp_replace(p.numero_documento, '^(ANUL|DEV)-', '') in (
         select regexp_replace(numero_documento, '^(ANUL|DEV)-', '')
           from partidas_contables where numero_documento ~ '^DEV-' and estado <> 'anulada')
 group by 1
 order by 1;
