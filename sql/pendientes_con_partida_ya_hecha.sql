-- ═══════════════════════════════════════════════════════════════
--  Facturas PENDIENTES que en realidad ya tienen partida
--  Correr en Supabase de CONTAMAX → SQL Editor.
--
--  Caso: ALLAS 009-002-01-0013198 (registrada por Compras el 29/8, a la que
--  le falta un cero) ya está contabilizada en la partida #4570, que entró
--  por la importación de compras con el número 009-002-01-00013198.
--  Como el número no es idéntico, la factura quedó "pendiente" para siempre.
--
--  Se compara por número de factura SIN importar los ceros del correlativo
--  (009-002-01-0013198 = 009-002-01-00013198) y por el mismo total (±1).
-- ═══════════════════════════════════════════════════════════════

-- 1) VER: cuáles son (no cambia nada)
with pend as (
  select f.id, f.numero_factura, f.total, f.fecha_factura, f.forma_pago, f.created_at,
         split_part(f.numero_factura, '-', 1) || '-' || split_part(f.numero_factura, '-', 2) || '-' ||
         split_part(f.numero_factura, '-', 3) as pref,
         nullif(regexp_replace(split_part(f.numero_factura, '-', 4), '\D', '', 'g'), '')::numeric as corr
    from facturas_compras f
   where f.estado = 'pendiente'
     and f.numero_factura ~ '^\d{3}-\d{3}-\d{2}-\d+$'
),
part as (
  select p.id, p.numero_partida, p.numero_documento, p.total, p.fecha_partida, p.descripcion,
         split_part(p.numero_documento, '-', 1) || '-' || split_part(p.numero_documento, '-', 2) || '-' ||
         split_part(p.numero_documento, '-', 3) as pref,
         nullif(regexp_replace(split_part(p.numero_documento, '-', 4), '\D', '', 'g'), '')::numeric as corr
    from partidas_contables p
   where p.estado <> 'anulada'
     and p.numero_documento ~ '^\d{3}-\d{3}-\d{2}-\d+$'
     and not exists (select 1 from facturas_compras x where x.partida_id = p.id)
)
select pe.numero_factura, pe.total, pe.fecha_factura, pe.forma_pago,
       pa.numero_partida, pa.numero_documento, pa.total as total_partida, pa.fecha_partida,
       left(pa.descripcion, 70) as descripcion,
       count(*) over (partition by pe.id) as partidas_que_calzan
  from pend pe
  join part pa on pa.pref = pe.pref and pa.corr = pe.corr and abs(pa.total - pe.total) <= 1
 order by pe.fecha_factura, pe.numero_factura;

-- 2) LIGAR: cada pendiente con su partida (solo cuando calza con UNA sola).
--    Queda 'procesada' con partida_id: sale de pendientes y no se contabiliza dos veces.
--    Correr después de revisar el paso 1.
/*
with pend as (
  select f.id, f.total,
         split_part(f.numero_factura, '-', 1) || '-' || split_part(f.numero_factura, '-', 2) || '-' ||
         split_part(f.numero_factura, '-', 3) as pref,
         nullif(regexp_replace(split_part(f.numero_factura, '-', 4), '\D', '', 'g'), '')::numeric as corr
    from facturas_compras f
   where f.estado = 'pendiente' and f.numero_factura ~ '^\d{3}-\d{3}-\d{2}-\d+$'
),
part as (
  select p.id, p.total,
         split_part(p.numero_documento, '-', 1) || '-' || split_part(p.numero_documento, '-', 2) || '-' ||
         split_part(p.numero_documento, '-', 3) as pref,
         nullif(regexp_replace(split_part(p.numero_documento, '-', 4), '\D', '', 'g'), '')::numeric as corr
    from partidas_contables p
   where p.estado <> 'anulada' and p.numero_documento ~ '^\d{3}-\d{3}-\d{2}-\d+$'
     and not exists (select 1 from facturas_compras x where x.partida_id = p.id)
),
pares as (
  select pe.id as factura_id, min(pa.id::text)::uuid as partida_id, count(*) as n
    from pend pe
    join part pa on pa.pref = pe.pref and pa.corr = pe.corr and abs(pa.total - pe.total) <= 1
   group by pe.id
),
unicos as (   -- una partida tampoco puede quedar ligada a dos facturas
  select * from pares
   where n = 1 and partida_id in (select partida_id from pares group by partida_id having count(*) = 1)
)
update facturas_compras f
   set estado = 'procesada', partida_id = u.partida_id
  from unicos u
 where f.id = u.factura_id
returning f.numero_factura, f.total;
*/
