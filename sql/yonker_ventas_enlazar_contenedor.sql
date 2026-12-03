-- ═══════════════════════════════════════════════════════════════
--  Yonker: ventas sin contenedor (contenedores 34 y 35 en 0)
--  Correr en Supabase de CONTAMAX → SQL Editor.
--
--  Qué pasa: al importar ventas, cada línea toma contenedor, marca, modelo y
--  año de yonker_unidades por el código del vehículo. Si la unidad todavía no
--  estaba dada de alta, la línea entra con todo eso en blanco, y al dar de
--  alta el contenedor después nadie volvía a completarla. vw_yonker_rotacion
--  solo suma ventas con contenedor, por eso 34 y 35 salen con venta 0.
--
--  Este script:
--    1) muestra cuántas líneas huérfanas hay y a qué contenedor van;
--    2) las completa;
--    3) deja un trigger: cada vez que se crea o corrige una unidad, sus
--       ventas sin contenedor se completan solas.
-- ═══════════════════════════════════════════════════════════════

-- 1) Diagnóstico: líneas sin contenedor cuyo código ya existe como unidad
select u.contenedor, count(*) as lineas, round(sum(v.venta_hnl), 2) as venta
  from yonker_ventas v
  join yonker_unidades u on trim(u.vehiculo_codigo::text) = trim(v.vehiculo_codigo::text)
 where v.contenedor is null
   and u.contenedor is not null
 group by u.contenedor
 order by u.contenedor;

-- 2) Completar las líneas huérfanas
begin;

update yonker_ventas v
   set contenedor     = u.contenedor,
       marca          = coalesce(v.marca, u.marca),
       modelo         = coalesce(v.modelo, u.modelo),
       anio_vehiculo  = coalesce(v.anio_vehiculo, u.anio_vehiculo)
  from yonker_unidades u
 where trim(u.vehiculo_codigo::text) = trim(v.vehiculo_codigo::text)
   and v.contenedor is null
   and u.contenedor is not null;

-- 3) Para que no vuelva a pasar
create or replace function public.yonker_ventas_completar_de_unidad()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.contenedor is not null then
    update yonker_ventas v
       set contenedor     = new.contenedor,
           marca          = coalesce(v.marca, new.marca),
           modelo         = coalesce(v.modelo, new.modelo),
           anio_vehiculo  = coalesce(v.anio_vehiculo, new.anio_vehiculo)
     where trim(v.vehiculo_codigo::text) = trim(new.vehiculo_codigo::text)
       and v.contenedor is null;
  end if;
  return new;
end $$;

drop trigger if exists trg_yonker_unidad_completa_ventas on public.yonker_unidades;
create trigger trg_yonker_unidad_completa_ventas
  after insert or update of contenedor, vehiculo_codigo on public.yonker_unidades
  for each row execute function public.yonker_ventas_completar_de_unidad();

commit;

-- 4) Verificación: 34 y 35 ya deben traer venta
select contenedor, fecha_entrada, costo_total, venta_total, lineas, pct_recuperado
  from vw_yonker_rotacion
 where contenedor::text in ('34', '35');

-- 5) Lo que sigue sin contenedor: códigos vendidos que no existen como unidad
--    (unidad sin dar de alta o código escrito distinto en el Excel)
select v.vehiculo_codigo, count(*) as lineas, round(sum(v.venta_hnl), 2) as venta,
       min(v.fecha) as primera, max(v.fecha) as ultima
  from yonker_ventas v
 where v.contenedor is null
 group by v.vehiculo_codigo
 order by max(v.fecha) desc
 limit 50;
