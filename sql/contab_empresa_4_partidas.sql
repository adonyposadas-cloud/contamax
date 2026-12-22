-- ════════════════════════════════════════════════════════════════════════════
-- CONTABILIDAD POR EMPRESA · Libro diario por partida (para la pantalla)
--
-- contab_empresa_libro devuelve una fila por LÍNEA, y la API entrega como
-- máximo 1,000 filas por consulta: un mes de Tecnicentro tiene más de 3,000
-- líneas. Pedirlas por páginas es frágil, porque dos líneas iguales no tienen
-- un orden único y una página podría repetir o saltarse una (y la partida se
-- vería descuadrada).
--
-- Esta función devuelve UNA FILA POR PARTIDA, con sus líneas en un arreglo, y
-- ordena por (fecha, número de partida), que sí es único: las páginas cortan
-- siempre en el mismo lugar. Usa contab_empresa_libro por dentro, así que los
-- permisos son exactamente los mismos (consulta = solo su empresa).
--
-- Correr una vez en Supabase → SQL Editor.
-- ════════════════════════════════════════════════════════════════════════════

create or replace function public.contab_empresa_partidas(p_empresa uuid, p_desde date, p_hasta date)
returns table (
  partida_id uuid, numero_partida integer, fecha_partida date, numero_documento text,
  descripcion text, total numeric, lineas jsonb
)
language sql
stable
security definer
set search_path to 'public'
as $$
  select l.partida_id, l.numero_partida, l.fecha_partida, l.numero_documento, l.descripcion,
         round(sum(case when l.tipo = 'debito' then l.monto else 0 end), 2) as total,
         jsonb_agg(jsonb_build_object(
           'cuenta_codigo', l.cuenta_codigo, 'cuenta_nombre', l.cuenta_nombre,
           'tipo', l.tipo, 'monto', l.monto,
           'descripcion', l.linea_descripcion, 'resumen', l.es_resumen)
           order by l.es_resumen, (l.tipo = 'credito'), l.monto desc, l.cuenta_nombre) as lineas
    from public.contab_empresa_libro(p_empresa, p_desde, p_hasta) l
   group by l.partida_id, l.numero_partida, l.fecha_partida, l.numero_documento, l.descripcion
   order by l.fecha_partida, l.numero_partida
$$;

revoke all on function public.contab_empresa_partidas(uuid, date, date) from public, anon;
grant execute on function public.contab_empresa_partidas(uuid, date, date) to authenticated;

-- Prueba: la #9301 tiene que salir con 3 líneas y total 5,000
select numero_partida, total, jsonb_array_length(lineas) as lineas
from contab_empresa_partidas(null, '2026-12-01', '2026-12-31')
where numero_partida = 9301;
