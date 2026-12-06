-- ═══════════════════════════════════════════════════════════════
--  Estados físicos emitidos en la TABLET → entran solos a la conciliación
--  Correr en Supabase de CONTAMAX → SQL Editor (todo de una vez).
--
--  Hasta ahora estados_fisicos (la tabla que concilia contra las facturas)
--  solo se llenaba subiendo el Excel del portal. Desde ahora, cuando una
--  revisión de la tablet queda 'emitida' con su FTT, entra sola.
--
--  · Si después se sube el Excel del portal, esa revisión ya existe: no se
--    duplica (choca por el número de revisión) y el Excel le corrige el N°.
--  · El N° que se le pone aquí es provisional (el siguiente al último).
--  · Si algo falla al copiarla, la emisión en la tablet NO se cae: solo
--    queda un aviso y se puede volver a correr el paso 3.
-- ═══════════════════════════════════════════════════════════════
begin;

-- 1) Copia una revisión emitida a estados_fisicos (si no está)
create or replace function public.ef_tablet_a_estados_fisicos(p_id uuid) returns boolean
language plpgsql security definer set search_path = public as $$
declare
  r      ef_revisiones%rowtype;
  v_form text;
  v_n    int;
begin
  select * into r from ef_revisiones where id = p_id;
  if not found or r.estado <> 'emitida' or r.revision_ihtt is null then return false; end if;
  if exists (select 1 from estados_fisicos where revision = r.revision_ihtt) then return false; end if;

  -- "TRANSPORTE PÚBLICO - MOTOTAXI" → servicio / tipo
  v_form := coalesce(r.formulario, '');
  select coalesce(max(numero), 0) + 1 into v_n from estados_fisicos where categoria = 'estado_fisico';

  insert into estados_fisicos (numero, revision, placa, placa_norm, servicio, tipo, propietario,
                               resultado, categoria, fecha_subida, origen)
  values (v_n, r.revision_ihtt, upper(trim(r.placa)), r.placa_norm,
          nullif(trim(split_part(v_form, ' - ', 1)), ''),
          nullif(trim(substr(v_form, length(split_part(v_form, ' - ', 1)) + 4)), ''),
          coalesce(r.propietario_nombre, ''), r.resultado, 'estado_fisico',
          (coalesce(r.emitida_at, r.updated_at) at time zone 'America/Tegucigalpa')::date,
          'tablet_ihtt')
  on conflict (revision) do nothing;
  return found;
end $$;
revoke all on function public.ef_tablet_a_estados_fisicos(uuid) from public, anon, authenticated;

-- 2) Trigger: al quedar emitida (con su FTT), se copia sola
create or replace function public.ef_revisiones_a_conciliacion() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.estado = 'emitida' and new.revision_ihtt is not null then
    begin
      perform ef_tablet_a_estados_fisicos(new.id);
    exception when others then
      raise warning 'ef_revisiones_a_conciliacion %: %', new.revision_ihtt, sqlerrm;
    end;
  end if;
  return null;
end $$;

drop trigger if exists ef_revisiones_a_conciliacion on public.ef_revisiones;
create trigger ef_revisiones_a_conciliacion
  after insert or update of estado, revision_ihtt on public.ef_revisiones
  for each row execute function public.ef_revisiones_a_conciliacion();

-- 3) Las que ya están emitidas y faltan (del 3 al 5 de diciembre: 43),
--    en orden de emisión para que el N° provisional quede en ese orden
do $$
declare x record; n int := 0;
begin
  for x in select id from ef_revisiones r
            where r.estado = 'emitida' and r.revision_ihtt is not null
              and not exists (select 1 from estados_fisicos e where e.revision = r.revision_ihtt)
            order by coalesce(r.emitida_at, r.updated_at)
  loop
    if ef_tablet_a_estados_fisicos(x.id) then n := n + 1; end if;
  end loop;
  raise notice 'Agregadas a estados_fisicos: %', n;
end $$;

commit;

-- 4) Revisar: deben salir 0 faltantes
select count(*) filter (where e.id is null) as faltan,
       count(*) filter (where e.origen = 'tablet_ihtt') as agregadas_desde_tablet
  from ef_revisiones r
  left join estados_fisicos e on e.revision = r.revision_ihtt
 where r.estado = 'emitida' and r.revision_ihtt is not null;
