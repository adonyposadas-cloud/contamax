-- ════════════════════════════════════════════════════════════════════════════
-- tx_marcas_taxis_sync: la cuenta → banco sale de destinos_deposito
--
-- PROBLEMA: la función tenía el mapa escrito a mano:
--     110104-013 → 'Ficohsa'
--     110104-021 → 'BAC'
-- La cuenta de Alyn (110104-023, destino 'BAC 2') no estaba, así que devolvía
-- "cuenta sin banco de taxis mapeado" y nunca creaba sus marcas. Conciliación
-- Taxis sí guarda sus referencias en tx_refs_conciliadas con banco = 'BAC 2',
-- pero nadie las convertía en marcas para la Conciliación bancaria.
--
-- AHORA: el banco es el CÓDIGO del destino tipo 'banco' que usa esa cuenta
-- contable en destinos_deposito (el mismo texto que Conciliación Taxis manda
-- como p_banco al guardar). Dos bancos no pueden compartir cuenta (lo valida
-- destinos.js), así que hay uno solo. Si no hay destino, se cae al mapa viejo.
--
-- Todo lo demás queda IGUAL que la versión anterior.
-- Correr una vez en Supabase → SQL Editor.
-- ════════════════════════════════════════════════════════════════════════════

-- 0) Antes (opcional): ver qué código tiene cada cuenta y si hay referencias de BAC 2
select codigo, cuenta_codigo, tipo, activa from destinos_deposito where tipo = 'banco' order by cuenta_codigo;
select banco, count(*) as refs, min(fecha_banco) as desde, max(fecha_banco) as hasta
from tx_refs_conciliadas group by banco order by banco;

-- 1) La función
CREATE OR REPLACE FUNCTION public.tx_marcas_taxis_sync(p_cuenta text, p_desde date, p_hasta date)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_banco text;
  v_ins   integer := 0;
  v_rc    integer;
  v_fe    date;
  v_pid   uuid;
  v_pnum  integer;
  v_total numeric;
  v_manual integer;
  v_saltadas integer := 0;
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'No autenticado');
  END IF;

  -- cuenta → banco: el código del destino bancario que usa esa cuenta contable.
  SELECT d.codigo INTO v_banco
    FROM destinos_deposito d
   WHERE d.tipo = 'banco'
     AND d.cuenta_codigo = p_cuenta
   ORDER BY d.activa DESC NULLS LAST, d.orden
   LIMIT 1;

  -- Respaldo: el mapa de antes, por si un destino todavía no tiene la cuenta cargada.
  IF v_banco IS NULL THEN
    v_banco := CASE p_cuenta
      WHEN '110104-013' THEN 'Ficohsa'
      WHEN '110104-021' THEN 'BAC'
      ELSE NULL END;
  END IF;

  IF v_banco IS NULL THEN
    RETURN jsonb_build_object('ok', true, 'creadas', 0, 'nota', 'cuenta sin banco de taxis mapeado');
  END IF;

  -- Por cada día de entregas con referencias conciliadas cuyo depósito cae en el rango
  FOR v_fe IN
    SELECT DISTINCT fecha_entregas
    FROM tx_refs_conciliadas
    WHERE banco = v_banco
      AND fecha_banco BETWEEN p_desde AND p_hasta
  LOOP
    v_pid := NULL; v_pnum := NULL; v_total := NULL;

    -- Partida de taxis [IMP-TAXI] APROBADA de ese día que debita la cuenta
    SELECT p.id, p.numero_partida, l.monto
      INTO v_pid, v_pnum, v_total
      FROM lineas_partida l
      JOIN partidas_contables p ON p.id = l.partida_id
     WHERE l.cuenta_codigo = p_cuenta
       AND l.tipo = 'debito'
       AND p.estado = 'aprobada'
       AND p.fecha_partida = v_fe
       AND p.descripcion ILIKE '%[IMP-TAXI]%'
     ORDER BY p.numero_partida DESC
     LIMIT 1;

    IF v_pid IS NULL THEN
      CONTINUE;   -- la partida de taxis de ese día aún no está generada/aprobada
    END IF;

    -- Respetar el trabajo manual mientras siga siendo válido (grupo_total = monto actual).
    SELECT count(*) INTO v_manual
      FROM conciliacion_marcas
     WHERE partida_id = v_pid
       AND cuenta_codigo = p_cuenta
       AND coalesce(origen, '') <> 'taxis'
       AND abs(coalesce(grupo_total, 0) - v_total) <= 0.02;

    IF v_manual > 0 THEN
      v_saltadas := v_saltadas + 1;
      CONTINUE;
    END IF;

    -- Marcas manuales obsoletas o de 'taxis' anteriores: se barren y se rearman.
    DELETE FROM conciliacion_marcas
     WHERE partida_id = v_pid AND cuenta_codigo = p_cuenta;

    INSERT INTO conciliacion_marcas
      (cuenta_codigo, banco, mov_fecha, mov_monto, mov_tipo, mov_descripcion,
       partida_id, partida_numero, origen, grupo_id, grupo_total)
    SELECT
      p_cuenta, v_banco, rc.fecha_banco, rc.monto, 'ingreso',
      left('Taxis · ref ' || coalesce(nullif(btrim(rc.referencia), ''), '(s/ref)') ||
           ' · part #' || v_pnum::text, 160),
      v_pid, v_pnum, 'taxis', v_pid::text, v_total
    FROM tx_refs_conciliadas rc
    WHERE rc.banco = v_banco
      AND rc.fecha_entregas = v_fe;

    GET DIAGNOSTICS v_rc = ROW_COUNT;
    v_ins := v_ins + v_rc;
  END LOOP;

  RETURN jsonb_build_object('ok', true, 'banco', v_banco, 'creadas', v_ins,
                            'respetadas_manuales', v_saltadas);
END
$function$;
