-- ════════════════════════════════════════════════════════════════════════════
-- CONTABILIDAD POR EMPRESA · Etapa 4: saldos para los reportes
--
-- Una sola función alimenta el Mayor, el Balance de comprobación, el Estado de
-- resultados y el Balance general de la vista por empresa. Usa
-- contab_empresa_libro por dentro, así que respeta exactamente lo mismo:
-- consulta = solo su empresa, líneas de otras empresas resumidas, solo
-- partidas aprobadas.
--
-- Devuelve una fila por cuenta (las resumidas salen como "Cuenta Yonker",
-- etc., con tipo_cuenta = 'otras_empresas'):
--   ant_debe / ant_haber → movimientos ANTES de p_desde (saldo inicial)
--   debe / haber         → movimientos entre p_desde y p_hasta
--
-- Correr una vez en Supabase → SQL Editor.
-- ════════════════════════════════════════════════════════════════════════════

create or replace function public.contab_empresa_saldos(p_empresa uuid, p_desde date, p_hasta date)
returns table (
  cuenta_codigo text, cuenta_nombre text, tipo_cuenta text, naturaleza text,
  ant_debe numeric, ant_haber numeric, debe numeric, haber numeric
)
language sql
stable
security definer
set search_path to 'public'
as $$
  select l.cuenta_codigo,
         coalesce(max(c.nombre), max(l.cuenta_nombre)),
         case when bool_or(l.es_resumen) then 'otras_empresas' else coalesce(max(c.tipo), 'sin_tipo') end,
         coalesce(max(c.naturaleza), 'deudora'),
         round(sum(case when l.fecha_partida <  p_desde and l.tipo = 'debito'  then l.monto else 0 end), 2),
         round(sum(case when l.fecha_partida <  p_desde and l.tipo = 'credito' then l.monto else 0 end), 2),
         round(sum(case when l.fecha_partida >= p_desde and l.tipo = 'debito'  then l.monto else 0 end), 2),
         round(sum(case when l.fecha_partida >= p_desde and l.tipo = 'credito' then l.monto else 0 end), 2)
    from public.contab_empresa_libro(p_empresa, '1900-01-01', p_hasta) l
    left join catalogo_cuentas c on c.codigo = l.cuenta_codigo
   group by l.cuenta_codigo, (case when l.cuenta_codigo is null then l.cuenta_nombre end)
   order by 3, 1 nulls last, 2
$$;

revoke all on function public.contab_empresa_saldos(uuid, date, date) from public, anon;
grant execute on function public.contab_empresa_saldos(uuid, date, date) to authenticated;


-- ── Que el rechazo al usuario de consulta salga como "sin permiso" (403) ──
-- Antes la base sí lo bloqueaba, pero respondía "error 500": al mensaje le
-- faltaban campos que la API espera. El bloqueo no cambia, solo el código.
create or replace function public.contab_check_request()
returns void
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
declare
  v_sub uuid; v_path text; v_es boolean;
begin
  begin
    v_sub := (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid;
  exception when others then
    return;   -- token raro: la capa 2 (candado en cada tabla) sigue protegiendo
  end;
  if v_sub is null then return; end if;

  select exists (select 1 from usuarios where auth_user_id = v_sub and rol = 'consulta') into v_es;
  if not v_es then return; end if;

  v_path := ltrim(coalesce(current_setting('request.path', true), ''), '/');
  if v_path like 'rpc/contab\_%' then return; end if;

  raise sqlstate 'PGRST' using
    message = json_build_object(
                'code', 'CONSULTA',
                'message', 'Este usuario es de solo consulta: solo puede ver la contabilidad de su empresa.',
                'details', null,
                'hint', null)::text,
    detail  = json_build_object(
                'status', 403,
                'status_text', 'Forbidden',
                'headers', json_build_object())::text;
end
$function$;


-- Prueba: el balance de comprobación de Tecnicentro tiene que CUADRAR
-- (total debe = total haber, diferencia 0.00).
select count(*) as cuentas,
       sum(ant_debe + debe)  as total_debe,
       sum(ant_haber + haber) as total_haber,
       sum(ant_debe + debe) - sum(ant_haber + haber) as diferencia
from contab_empresa_saldos(null, '2026-01-01', '2026-12-31');
