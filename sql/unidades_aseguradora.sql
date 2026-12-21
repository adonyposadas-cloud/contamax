-- Unidades de Taxis: columna ASEGURADORA (nombre de la compañía de seguros de la unidad).
-- Se puede correr más de una vez sin problema.
alter table public.unidades_taxis add column if not exists aseguradora text;

-- Verificación: debe salir una fila con la columna nueva.
select column_name, data_type
from information_schema.columns
where table_schema = 'public' and table_name = 'unidades_taxis' and column_name = 'aseguradora';
