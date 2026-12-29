-- Compras ANULADAS en Alpha (numero_documento ANUL-...) y si tienen su partida de
-- DEVOLUCIÓN (DEV-...) aprobada. Las que salen "SIN DEVOLUCION" siguen debiéndose en
-- libros y por eso siguen saliendo en Conciliación CxP. SOLO LEE.
select a.numero_partida, a.fecha_partida, a.numero_documento, a.total,
       d.numero_partida as devolucion, d.estado as estado_devolucion,
       case when d.id is null then 'SIN DEVOLUCION' else 'ok' end as revision
  from partidas_contables a
  left join partidas_contables d
         on d.numero_documento = 'DEV-' || substr(a.numero_documento, 6)
        and d.estado = 'aprobada'
 where a.numero_documento like 'ANUL-%'
   and a.estado = 'aprobada'
 order by (d.id is null) desc, a.fecha_partida desc;
