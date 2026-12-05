-- Pago de comisiones · Cargar Excel
-- Recuerda a qué empleado va cada nombre del reporte de comisiones
-- ("PINKI", "DAGO"…), para que el siguiente Excel se llene solo en cualquier PC.
-- clave = nombre del Excel en mayúsculas y sin acentos.
-- empleado_id null = "no cargar" elegido a propósito.

create table if not exists comisiones_alias (
  clave       text primary key,
  empleado_id uuid references empleados(id) on delete cascade,
  updated_at  timestamptz default now()
);

alter table comisiones_alias enable row level security;
drop policy if exists "comisiones_alias autenticados" on comisiones_alias;
create policy "comisiones_alias autenticados" on comisiones_alias
  for all to authenticated using (true) with check (true);
grant all on comisiones_alias to authenticated;
