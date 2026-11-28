-- ═══════════════════════════════════════════════════════════════
--  Cuentas por pagar de dos tarjetas de crédito que no tenían cuenta:
--    · TARJETA DE CREDITO SANDRA VASQUEZ  (titular SANDRA AZUCENA, VASQUEZ MELGAR)
--    · TARJETA DE CREDITO TECNIMAX        (titular TECNIMAX S DE R L)
--  Correr en Supabase de CONTAMAX → SQL Editor.
--
--  Van en el grupo 210701 junto a las demás (TARJETA DE CREDITO ADONY, etc.),
--  con el siguiente código libre y copiando tipo, naturaleza, nivel y padre de
--  la 210701-002. Si ya existe una cuenta con ese nombre no se crea otra.
--  Al final, las tarjetas de esos dos titulares quedan apuntando a su cuenta,
--  así el botón "+ Crear línea" ya no pregunta.
-- ═══════════════════════════════════════════════════════════════
begin;

do $$
declare
  ref     catalogo_cuentas%rowtype;
  nombres text[] := array['TARJETA DE CREDITO SANDRA VASQUEZ', 'TARJETA DE CREDITO TECNIMAX'];
  n       text;
  sig     int;
  cod     text;
begin
  select * into ref from catalogo_cuentas where codigo = '210701-002';
  if not found then
    raise exception 'No existe la 210701-002 (TARJETA DE CREDITO ADONY) para copiar sus datos: revisar el catalogo.';
  end if;

  foreach n in array nombres loop
    if exists (select 1 from catalogo_cuentas where upper(trim(nombre)) = n) then
      raise notice 'Ya existe %, no se crea.', n;
      continue;
    end if;
    select coalesce(max(split_part(codigo, '-', 2)::int), 0) + 1 into sig
      from catalogo_cuentas where codigo ~ '^210701-\d+$';
    cod := '210701-' || lpad(sig::text, 3, '0');
    insert into catalogo_cuentas (codigo, nombre, tipo, naturaleza, nivel, cuenta_padre, es_detalle, es_cuenta_puente, activa)
    values (cod, n, ref.tipo, ref.naturaleza, ref.nivel, ref.cuenta_padre, true, false, true);
    raise notice 'Creada % %', cod, n;
  end loop;
end $$;

-- Las tarjetas de esos titulares, a su cuenta (solo las que no tienen una ya)
update public.tarjetas_credito t set cuenta_codigo = c.codigo
  from catalogo_cuentas c
 where t.cuenta_codigo is null
   and ((t.titular = 'SANDRA AZUCENA, VASQUEZ MELGAR' and upper(trim(c.nombre)) = 'TARJETA DE CREDITO SANDRA VASQUEZ')
     or (t.titular = 'TECNIMAX S DE R L'              and upper(trim(c.nombre)) = 'TARJETA DE CREDITO TECNIMAX'));

commit;

notify pgrst, 'reload schema';

-- Verificación
select codigo, nombre, tipo, naturaleza, nivel, es_detalle, activa
  from catalogo_cuentas where codigo like '210701-%' order by codigo;

select titular, cuenta_codigo, count(*) as tarjetas
  from public.tarjetas_credito group by 1, 2 order by 1;
