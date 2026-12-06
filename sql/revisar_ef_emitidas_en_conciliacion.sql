-- ═══════════════════════════════════════════════════════════════
--  ¿Las revisiones del historial IHTT (emitidas en la tablet y
--  recuperadas del portal) ya están en estados_fisicos, la tabla que
--  usa la conciliación de estados físicos?
--  Correr en Supabase de CONTAMAX → SQL Editor. Solo lee.
--
--  estados_fisicos solo se llena al subir el Excel del portal (EFTM).
--  Se busca por número de revisión (FTT03-xxxxx-2026) y, si no está,
--  se indica si la placa sí aparece con otra revisión.
-- ═══════════════════════════════════════════════════════════════

with historial as (
  select r.revision_ihtt as revision, r.placa_norm, r.placa,
         'emitida' as origen, r.resultado,
         coalesce(r.emitida_at, r.updated_at)::date as fecha
    from ef_revisiones r
   where r.estado = 'emitida' and r.revision_ihtt is not null
  union
  select x.revision_ihtt, x.placa_norm, x.placa,
         'recuperada', null, coalesce(x.fecha_inspeccion, x.created_at::date)
    from ef_recuperaciones x
)
select h.fecha, h.origen, h.placa, h.revision, h.resultado,
       case when e.id is not null then 'SÍ'
            when exists (select 1 from estados_fisicos p where p.placa_norm = h.placa_norm)
              then 'NO (la placa está con otra revisión)'
            else 'NO' end                      as en_estados_fisicos,
       e.categoria, e.fecha_subida,
       e.facturado, e.factura_ref, e.cerrado, e.descartado
  from historial h
  left join estados_fisicos e on e.revision = h.revision
 order by (e.id is null) desc, h.fecha desc, h.revision;

-- Resumen
with historial as (
  select r.revision_ihtt as revision from ef_revisiones r
   where r.estado = 'emitida' and r.revision_ihtt is not null
  union
  select x.revision_ihtt from ef_recuperaciones x
)
select count(*)                                              as en_historial,
       count(*) filter (where e.id is not null)              as en_estados_fisicos,
       count(*) filter (where e.id is null)                  as faltan,
       count(*) filter (where e.facturado)                   as ya_facturados
  from historial h
  left join estados_fisicos e on e.revision = h.revision;
