-- ═══════════════════════════════════════════════════════════════
--  Timers Taxis · las órdenes cumplidas cuentan como programación
--
--  Cuando el bot cumple una orden de la pantalla ("activar con corte…"),
--  el timer queda programado, pero solo se anotaba en tx_timer_ordenes.
--  La ventana "Programaciones" y la columna "Última programación del bot"
--  leían solo tx_bot_timer_log (los pagos), así que una unidad con una
--  orden cumplida ayer seguía diciendo "hace 7 días" y "7 días sin
--  programar".
--
--  Ahora las dos suman las órdenes de activar en estado 'hecha'. El
--  contador "N en 30 días" sigue contando solo pagos.
--
--  Correr en Supabase de CONTAMAX → SQL Editor. Es seguro correrlo
--  dos veces. (Mismo contenido que tx_timers_historial.sql y la parte de
--  tx_timers_ultima_prog de tx_timers_panel.sql.)
-- ═══════════════════════════════════════════════════════════════
begin;

create index if not exists tx_timer_ordenes_dev_hecha
  on public.tx_timer_ordenes (device_id, hecha_at desc) where estado = 'hecha';

create or replace function public.tx_timers_historial(
  p_device_id text,
  p_desde     int default 0,
  p_limite    int default 10
)
returns table (updated_at timestamptz, at_nuevo text, resultado text, total bigint)
language sql security definer set search_path = public as $$
  select x.updated_at, x.at_nuevo, x.resultado, count(*) over()::bigint
    from (
      select l.updated_at, l.at_nuevo, l.resultado
        from tx_bot_timer_log l
       where l.device_id = p_device_id
         and l.resultado in ('programado', 'aprobado')
         and l.at_nuevo is not null
      union all
      select o.hecha_at, to_char(o.at_nuevo at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
             'orden' || coalesce(' de ' || o.creada_nombre, '')
        from tx_timer_ordenes o
       where o.device_id = p_device_id and o.estado = 'hecha' and o.accion = 'activar'
         and o.at_nuevo is not null and o.hecha_at is not null
    ) x
   order by x.updated_at desc
  offset greatest(coalesce(p_desde, 0), 0)
   limit least(greatest(coalesce(p_limite, 10), 1), 100)
$$;
revoke all on function public.tx_timers_historial(text, int, int) from public, anon;
grant execute on function public.tx_timers_historial(text, int, int) to authenticated;

create or replace function public.tx_timers_ultima_prog()
returns table (device_id text, unidad text, ultima_at timestamptz, at_nuevo text, entregas_30d int)
language sql security definer set search_path = public as $$
  select x.device_id, max(x.unidad), max(x.updated_at),
         (array_agg(x.at_nuevo order by x.updated_at desc))[1],
         count(*) filter (where x.pago and x.updated_at > now() - interval '30 days')::int
    from (
      select l.device_id, l.unidad, l.updated_at, l.at_nuevo, true as pago
        from tx_bot_timer_log l
       where l.resultado in ('programado', 'aprobado') and l.device_id is not null and l.at_nuevo is not null
      union all
      select o.device_id, o.unidad, o.hecha_at, to_char(o.at_nuevo at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), false
        from tx_timer_ordenes o
       where o.estado = 'hecha' and o.accion = 'activar' and o.at_nuevo is not null and o.hecha_at is not null
    ) x
   group by x.device_id
$$;
revoke all on function public.tx_timers_ultima_prog() from public, anon;
grant execute on function public.tx_timers_ultima_prog() to authenticated;

commit;

-- Comprobación (la 2816 debe mostrar arriba la orden #75 del 15/12):
-- select * from public.tx_timers_historial((select device_id from tx_timers_estado where unidad = '2816' limit 1), 0, 5);
