-- ═══════════════════════════════════════════════════════════════
--  Yonker: las ventas del 661 (1FM5K8F82GGB27776) pasan al #126
--  Correr en Supabase de CONTAMAX → SQL Editor.
--
--  El 661 no va a llegar al yonker, así que sus ventas se cargan al #126
--  (YONKER VIRGINIA), igual que el resto de lo que no tiene unidad propia.
--  Se cambia el código a 126 (no solo el contenedor) porque el costo del #126
--  es el 70% de todo lo vendido con código 126, y así entra en ese cálculo.
--  El importador detecta repetidos por fecha + producto, no por código: si se
--  vuelve a subir el día 21/11 esta venta no se duplica.
-- ═══════════════════════════════════════════════════════════════

-- Antes
select id, fecha, vehiculo_codigo, contenedor, producto, venta_hnl
  from yonker_ventas where trim(vehiculo_codigo::text) = '661';

begin;

update yonker_ventas v
   set vehiculo_codigo = u.vehiculo_codigo,
       contenedor      = u.contenedor,
       marca           = u.marca,
       modelo          = u.modelo,
       anio_vehiculo   = u.anio_vehiculo
  from yonker_unidades u
 where trim(u.vehiculo_codigo::text) = '126'
   and trim(v.vehiculo_codigo::text) = '661';

-- Costo del #126 = 70% de su venta (lo mismo que hace el importador)
update yonker_unidades
   set costo_hnl = (select round(sum(venta_hnl) * 0.7, 2) from yonker_ventas
                     where trim(vehiculo_codigo::text) = '126')
 where trim(vehiculo_codigo::text) = '126';

commit;

-- Después: el 661 ya no debe salir y el 126 trae la venta nueva
select contenedor, costo_total, venta_total, lineas, pct_recuperado
  from vw_yonker_rotacion where contenedor::text like '126%';
