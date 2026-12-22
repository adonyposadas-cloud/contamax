-- ════════════════════════════════════════════════════════════════════════════
-- CONTABILIDAD POR EMPRESA · Etapa 1 · Diagnóstico (solo lectura, no cambia nada)
--
-- Antes de armar la vista por empresa hay que saber:
--   A) qué centros de costo existen y cuánto movimiento tiene cada uno,
--      para definir qué centros forman cada "empresa" (Tecnimax, Yonker, Taxis…);
--   B) qué líneas de cuentas de RESULTADOS (ingreso, costo, gasto) no tienen
--      centro de costo. En la vista por empresa, una línea sin centro se trata
--      como de Tecnimax: si en realidad era de Yonker, Tecnimax la vería completa.
--
-- Solo partidas APROBADAS. Correr cada bloque por separado en el SQL Editor.
-- ════════════════════════════════════════════════════════════════════════════

-- A) Centros de costo y su movimiento
select cc.id, cc.codigo, cc.nombre, cc.activa, cc.es_corporativo, cc.privado, cc.tipo_actividad,
       count(l.id)                         as lineas,
       min(p.fecha_partida)                as primera,
       max(p.fecha_partida)                as ultima
from centros_costo cc
left join lineas_partida l on l.centro_costo_id = cc.id
left join partidas_contables p on p.id = l.partida_id and p.estado = 'aprobada'
group by cc.id, cc.codigo, cc.nombre, cc.activa, cc.es_corporativo, cc.privado, cc.tipo_actividad
order by lineas desc;

-- B1) Líneas SIN centro de costo, por tipo de cuenta (para dimensionar)
select coalesce(c.tipo, '(cuenta no está en catálogo)') as tipo_cuenta,
       count(*)                                         as lineas_sin_centro,
       round(sum(l.monto), 2)                           as monto
from lineas_partida l
join partidas_contables p on p.id = l.partida_id and p.estado = 'aprobada'
left join catalogo_cuentas c on c.codigo = l.cuenta_codigo
where l.centro_costo_id is null
group by 1
order by 2 desc;

-- B2) Cuentas de RESULTADOS con líneas sin centro: cuál cuenta, cuántas y desde cuándo
select l.cuenta_codigo, c.nombre, c.tipo,
       count(*)                 as lineas_sin_centro,
       round(sum(l.monto), 2)   as monto,
       min(p.fecha_partida)     as primera,
       max(p.fecha_partida)     as ultima
from lineas_partida l
join partidas_contables p on p.id = l.partida_id and p.estado = 'aprobada'
join catalogo_cuentas c on c.codigo = l.cuenta_codigo
where l.centro_costo_id is null
  and c.tipo in ('ingreso', 'costo', 'gasto')
group by l.cuenta_codigo, c.nombre, c.tipo
order by lineas_sin_centro desc;

-- B3) Detalle de esas líneas (las 300 más recientes), para corregirlas
select p.numero_partida, p.fecha_partida, left(p.descripcion, 70) as partida,
       l.cuenta_codigo, c.nombre as cuenta, l.tipo, l.monto, left(l.descripcion, 60) as linea
from lineas_partida l
join partidas_contables p on p.id = l.partida_id and p.estado = 'aprobada'
join catalogo_cuentas c on c.codigo = l.cuenta_codigo
where l.centro_costo_id is null
  and c.tipo in ('ingreso', 'costo', 'gasto')
order by p.fecha_partida desc, p.numero_partida desc
limit 300;
