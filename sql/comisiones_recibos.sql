-- Pago de comisiones · historial de recibos y correlativo
-- Cada recibo impreso (y confirmado) queda aquí con su número COM-AAAA-NNN.
-- El siguiente número sale de esta tabla: el mayor correlativo del año + 1,
-- así no se repite aunque se imprima desde otra PC o navegador.
-- Un recibo no se borra: se anula (el número queda usado).

create table if not exists comisiones_recibos (
  id                uuid primary key default gen_random_uuid(),
  numero            text not null unique,              -- COM-2026-026
  anio              int  not null,
  correlativo       int  not null,
  lote              uuid,                              -- los que se imprimieron juntos
  empleado_id       uuid references empleados(id) on delete set null,
  empleado_nombre   text not null,
  identidad         text,
  seccion           text,
  periodo           text,
  desde             date,
  hasta             date,
  fecha_pago        date,
  forma_pago        text,
  monto             numeric(12,2) not null,
  detalle           text,
  anulado           boolean not null default false,
  creado_por        uuid,
  creado_por_nombre text,
  created_at        timestamptz default now(),
  unique (anio, correlativo)
);

create index if not exists idx_comisiones_recibos_empleado on comisiones_recibos (empleado_id);
create index if not exists idx_comisiones_recibos_lote on comisiones_recibos (lote);

alter table comisiones_recibos enable row level security;
drop policy if exists "comisiones_recibos autenticados" on comisiones_recibos;
create policy "comisiones_recibos autenticados" on comisiones_recibos
  for all to authenticated using (true) with check (true);
grant all on comisiones_recibos to authenticated;

-- Opcional: si ya imprimiste recibos antes del historial (por ejemplo hasta el
-- COM-2026-025), registra un marcador para que el siguiente sea el 026:
-- insert into comisiones_recibos (numero, anio, correlativo, empleado_nombre, monto, anulado, detalle)
-- values ('COM-2026-025', 2026, 25, '(recibos impresos antes del historial)', 0, true, 'marcador');
