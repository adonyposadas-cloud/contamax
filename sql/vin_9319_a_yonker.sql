-- VIN 9319 (Civic 2012, 19XFB2F59CE379319): pasar al centro Yonker los 6 cargos
-- que quedaron en el centro Alyn (cuenta 110502-001). Total L 16,196.21.
-- Partidas #7331, #7719 (2 lineas), #7721, #7731, #7769. Solo cambia el centro de costo;
-- montos, cuentas y partidas quedan igual. Ninguna esta en un periodo fiscal declarado.

update lineas_partida
   set centro_costo_id = (select id from centros_costo where codigo = 'YONK')
 where id in (
   '3962b7de-ecde-47bb-964b-6c822f93f452',  -- #7331 grua                 5,408.48
   '37089984-ab3d-4f9f-8911-3b15a619b2bf',  -- #7719 derechos importacion   563.26
   'a3413104-e43a-40a0-9199-1815090a55df',  -- #7719 impuesto sobre ventas 5,300.89
   '3e011ac7-3566-490b-8844-6adfcbc7c8c8',  -- #7721 transporte contenedor 3,903.57
   '3cfb31a3-fb71-4137-a549-e37939d80dbb',  -- #7731 stop off               112.47
   '3faa1d40-4b55-4349-b0a5-995ffda07100'   -- #7769 agencia aduanera       907.54
 )
   and centro_costo_id = (select id from centros_costo where codigo = 'ALYN');

-- Opcional: si el carro es de Yonker, corregir tambien su propietario en Vehiculos VIN
-- (hoy dice ALYN). Quita los dos guiones de la linea de abajo para correrlo.
-- update vehiculos_vin set propietario = 'YONKER' where vin = '19XFB2F59CE379319';

-- Prueba: debe salir una sola fila, YONK, 9 lineas, 57,381.67
select c.codigo, count(*) lineas, sum(lp.monto) total
  from lineas_partida lp join centros_costo c on c.id = lp.centro_costo_id
 where lp.descripcion ilike '%VIN 9319%'
 group by c.codigo;
