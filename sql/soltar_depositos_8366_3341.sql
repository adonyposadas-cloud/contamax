-- ═══════════════════════════════════════════════════════════════
--  Soltar dos depósitos conciliados el 28/11/2026 en el día equivocado
--  Correr en Supabase de CONTAMAX → SQL Editor.
--
--    · TEF DE:KELVIN JOEL OYUELA     L. 500.00  ref 412881249  (unidad 8366)
--    · DEP_ATM_0801197810423         L. 600.00  ref 656002840  (unidad 3341)
--
--  La pantalla los omite porque están en tx_refs_conciliadas con fecha de
--  entregas 2026-11-28. Al quitar esas dos filas vuelven al cruce y se pueden
--  emparejar en el día que corresponde.
--
--  OJO: esto no toca las entregas del 28. Si en ese día se cruzaron contra
--  alguna entrega, esa entrega sigue marcada como conciliada: revisar el paso 1.
-- ═══════════════════════════════════════════════════════════════

-- 1) Ver qué hay antes de borrar (fecha, banco, a qué unidad se aplicó)
select * from tx_refs_conciliadas
 where (referencia = '412881249' and monto = 500.00)
    or (referencia = '656002840' and monto = 600.00)
 order by referencia;

-- 2) Soltar. La guardia aborta si no son exactamente 2 filas del 28/11.
begin;

do $$
declare n int;
begin
  select count(*) into n from tx_refs_conciliadas
   where fecha_entregas = '2026-11-28'
     and ((referencia = '412881249' and monto = 500.00)
       or (referencia = '656002840' and monto = 600.00));
  if n <> 2 then
    raise exception 'Se esperaban 2 filas del 2026-11-28 y hay %: no se borra nada. Pegale a Claude el resultado del paso 1.', n;
  end if;
end $$;

delete from tx_refs_conciliadas
 where fecha_entregas = '2026-11-28'
   and ((referencia = '412881249' and monto = 500.00)
     or (referencia = '656002840' and monto = 600.00));

commit;

-- 3) Verificación: no debe salir nada
select * from tx_refs_conciliadas
 where referencia in ('412881249', '656002840');
