-- ═══════════════════════════════════════════════════════════════
--  Compras de contado CORPORACION JAAR 000-002-01-00035900 y 00035912
--  El importador las da como "ya están" porque existen en
--  facturas_compras, pero no aparece su partida. Solo lee.
-- ═══════════════════════════════════════════════════════════════

-- 1) La factura importada: estado y a qué partida quedó ligada
select f.numero_factura, f.fecha_factura, f.total, f.estado, f.forma_pago,
       f.partida_id, p.numero_partida, p.estado as estado_partida,
       f.created_at, left(f.observaciones, 80) as observaciones
  from facturas_compras f
  left join partidas_contables p on p.id = f.partida_id
 where f.numero_factura in ('000-002-01-00035900', '000-002-01-00035912')
 order by f.numero_factura, f.created_at;

-- 2) Partidas que mencionan esos números (encabezado, líneas o descripción)
select p.numero_partida, p.fecha_partida, p.numero_documento, p.total, p.estado,
       left(p.descripcion, 90) as descripcion
  from partidas_contables p
 where p.numero_documento ~ '35900|35912'
    or p.descripcion ~ '35900|35912'
    or exists (select 1 from lineas_partida l
                where l.partida_id = p.id
                  and (l.numero_documento ~ '35900|35912' or l.descripcion ~ '35900|35912'))
 order by p.numero_partida;
