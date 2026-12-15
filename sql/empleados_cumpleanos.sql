-- Empleados: fecha de nacimiento, nombre de pila, celular y cómo felicitarlo.
-- La pantalla de RRHH calcula la edad desde la fecha de nacimiento (la columna
-- edad se sigue llenando sola al guardar, para los reportes que la leen).
-- Correr una vez en Supabase antes de usar el formulario nuevo.

alter table empleados add column if not exists fecha_nacimiento date;
alter table empleados add column if not exists nombre_pila text;
alter table empleados add column if not exists celular text;
alter table empleados add column if not exists felicitar_cumple text not null default 'grupo';

do $$ begin
  alter table empleados add constraint empleados_felicitar_cumple_chk
    check (felicitar_cumple in ('grupo', 'privado', 'no'));
exception when duplicate_object then null; end $$;

-- Para el RPA de felicitaciones: quién cumple años hoy (hora de Honduras).
-- Los nacidos un 29 de febrero se felicitan el 28 en años que no son bisiestos.
create or replace view v_cumpleanos_hoy as
with hoy as (select (now() at time zone 'America/Tegucigalpa')::date as d)
select e.id, e.codigo, e.nombre,
       coalesce(e.nombre_pila, split_part(e.nombre, ' ', 1)) as nombre_pila,
       e.celular, e.felicitar_cumple, e.seccion, e.puesto, e.fecha_nacimiento,
       extract(year from age(hoy.d, e.fecha_nacimiento))::int as edad_cumple
from empleados e, hoy
where e.activo is not false
  and e.fecha_nacimiento is not null
  and e.felicitar_cumple <> 'no'
  and (
    (extract(month from e.fecha_nacimiento) = extract(month from hoy.d)
     and extract(day from e.fecha_nacimiento) = extract(day from hoy.d))
    or (extract(month from e.fecha_nacimiento) = 2 and extract(day from e.fecha_nacimiento) = 29
        and extract(month from hoy.d) = 2 and extract(day from hoy.d) = 28
        and extract(day from (date_trunc('year', hoy.d) + interval '2 months' - interval '1 day')) = 28)
  );
