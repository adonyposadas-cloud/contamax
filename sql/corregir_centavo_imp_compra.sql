-- ════════════════════════════════════════════════════════════════════════════
-- Corrige el centavo de descuadre en 13 compras importadas [IMP-COMPRA]
--
-- El importador de compras (mayo–octubre 2026) redondeaba por separado el
-- inventario y el ISV. En 13 partidas el debe quedó 1 centavo distinto del
-- haber. El haber (proveedor) es el total de la factura y coincide con el
-- "total" guardado en la partida, así que ese no se toca: el centavo se ajusta
-- en la línea de INVENTARIO (110501-001), que es el residuo del reparto.
--
-- Ninguna de estas partidas está en una declaración fiscal presentada
-- (revisado), así que el candado fiscal no las bloquea.
--
-- Solo toca partidas aprobadas [IMP-COMPRA] cuyo descuadre es exactamente
-- 1 centavo y que tienen UNA sola línea de inventario. Correr completo en
-- Supabase → SQL Editor. Es seguro correrlo dos veces: la segunda no encuentra nada.
-- ════════════════════════════════════════════════════════════════════════════

begin;

with dif as (
  select p.id as partida_id, p.numero_partida,
         sum(case when l.tipo = 'credito' then l.monto else -l.monto end) as falta_debe
    from partidas_contables p
    join lineas_partida l on l.partida_id = p.id
   where p.estado = 'aprobada'
     and p.descripcion ilike '%[IMP-COMPRA]%'
   group by p.id
  having abs(sum(case when l.tipo = 'credito' then l.monto else -l.monto end)) = 0.01
     and count(*) filter (where l.cuenta_codigo = '110501-001' and l.tipo = 'debito') = 1
)
update lineas_partida l
   set monto = l.monto + d.falta_debe
  from dif d
 where l.partida_id = d.partida_id
   and l.cuenta_codigo = '110501-001'
   and l.tipo = 'debito'
returning d.numero_partida, l.monto - d.falta_debe as monto_antes, l.monto as monto_nuevo;

commit;


-- Verificación: no debe quedar NINGUNA partida aprobada descuadrada (0 filas).
select p.numero_partida, p.fecha_partida,
       sum(case when l.tipo = 'debito' then l.monto else -l.monto end) as diferencia
  from partidas_contables p
  join lineas_partida l on l.partida_id = p.id
 where p.estado = 'aprobada'
 group by p.id
having sum(case when l.tipo = 'debito' then l.monto else -l.monto end) <> 0
 order by 1;
