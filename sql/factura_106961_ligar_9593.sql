-- Factura Impressa 000-002-01-00106961 (L 703.66), importada el 29-dic.
-- Su partida es la #9593, que quedo con el numero corregido 000-002-01-00106061 y L 703.69,
-- por eso Facturas pendientes no las unia. Se liga por id (partida_id).
-- El numero de factura NO se cambia: la importacion reconoce la compra por el numero
-- original de Alpha (106961 + total), y si se cambiara volveria a entrar duplicada.

update facturas_compras
   set partida_id = (select id from partidas_contables where numero_partida = 9593)
 where id = '7ff04308-6f19-4fd4-b199-f46b96648745'
   and partida_id is null;

-- Prueba: debe salir 9593 · 000-002-01-00106061
select f.numero_factura, p.numero_partida, p.numero_documento, p.total
  from facturas_compras f join partidas_contables p on p.id = f.partida_id
 where f.id = '7ff04308-6f19-4fd4-b199-f46b96648745';
