-- Taxi 0564 (Jorge Salgado): ¿por qué los recibos #48 y #49 no tomaron las entregas?
-- Solo lectura.
with rec as (
  select r.id, r.numero_recibo, r.fecha, r.created_at, r.total_del_mes, r.saldo_anterior, r.saldo_del_mes, r.prestamo_id
  from recibos_prestamos r
  where ltrim(r.registro::text, '0') = '564'
)
select 'RECIBO' as que, numero_recibo::text as dato1, fecha::text as dato2,
       to_char(created_at at time zone 'America/Tegucigalpa', 'YYYY-MM-DD HH24:MI') as creado,
       total_del_mes::text as monto, concat('ant=', saldo_anterior, ' nuevo=', saldo_del_mes, ' prestamo=', prestamo_id) as detalle
from rec
where fecha >= '2026-08-01'

union all
select 'ENTREGA', e.unidad::text, e.fecha_deposito::text,
       to_char(e.created_at at time zone 'America/Tegucigalpa', 'YYYY-MM-DD HH24:MI'),
       e.monto::text,
       concat(e.estado, ' · usado=', coalesce(e.usado_en_recibo::text, 'null'),
              ' · recibo=', coalesce((select '#' || numero_recibo from rec where rec.id = e.recibo_prestamo_id),
                                     case when e.recibo_prestamo_id is null then '-' else 'OTRO ' || e.recibo_prestamo_id end))
from entregas_taxis e
where ltrim(e.unidad::text, '0') = '564'
  and e.fecha_deposito >= '2026-09-01'

union all
select 'PRESTAMO', p.codigo::text, p.fecha_inicio::text, null, p.saldo_actual::text,
       concat('id=', p.id, ' activo=', p.activo, ' recibos=', p.num_recibos)
from prestamos_taxis p
where ltrim(p.codigo::text, '0') = '564'

order by 1 desc, 3, 4;
