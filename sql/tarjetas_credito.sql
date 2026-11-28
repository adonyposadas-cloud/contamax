-- ═══════════════════════════════════════════════════════════════
--  Control de tarjetas de crédito · CONTAMAX
--  Correr en Supabase de CONTAMAX → SQL Editor.
--
--  El cuadro "CONTROL DE TARJETAS DE CREDITO" (Excel) pasa a una tabla para
--  consultarlo desde la partida: con la terminación de la tarjeta se ve de
--  quién es (titular) y quién compró con ella (el adicional, si lo tiene).
--
--  · Leen todos los usuarios con sesión.
--  · Agregan, corrigen o quitan: super_admin, admin, contador y aux_contable.
--  · La terminación es texto: hay tarjetas que terminan en 0951, 0696, 0453.
--  · Se puede correr más de una vez: la carga inicial no duplica.
-- ═══════════════════════════════════════════════════════════════
begin;

create table if not exists public.tarjetas_credito (
  id              uuid primary key default gen_random_uuid(),
  terminacion     text not null check (terminacion ~ '^\d{4}$'),
  titular         text not null,
  adicional       text,                        -- quien la usa, si no es el titular
  producto        text,
  banco           text,
  dia_corte       smallint check (dia_corte between 1 and 31),
  dia_pago        smallint check (dia_pago between 1 and 31),
  notas           text,
  activa          boolean not null default true,
  creado_por      text,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create unique index if not exists tarjetas_credito_banco_term
  on public.tarjetas_credito (coalesce(banco, ''), terminacion);

alter table public.tarjetas_credito enable row level security;

create or replace function public._tarjetas_puede_editar() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from usuarios
                  where auth_user_id = auth.uid()
                    and rol in ('super_admin', 'admin', 'contador', 'aux_contable'));
$$;

drop policy if exists tarjetas_select on public.tarjetas_credito;
create policy tarjetas_select on public.tarjetas_credito
  for select to authenticated using (true);

drop policy if exists tarjetas_insert on public.tarjetas_credito;
create policy tarjetas_insert on public.tarjetas_credito
  for insert to authenticated with check (public._tarjetas_puede_editar());

drop policy if exists tarjetas_update on public.tarjetas_credito;
create policy tarjetas_update on public.tarjetas_credito
  for update to authenticated using (public._tarjetas_puede_editar()) with check (public._tarjetas_puede_editar());

drop policy if exists tarjetas_delete on public.tarjetas_credito;
create policy tarjetas_delete on public.tarjetas_credito
  for delete to authenticated using (public._tarjetas_puede_editar());

grant select, insert, update, delete on public.tarjetas_credito to authenticated;

-- ── Carga inicial: el cuadro tal como está en el Excel ──
insert into public.tarjetas_credito (titular, adicional, producto, terminacion, banco, dia_corte, dia_pago, creado_por)
values
  ('SANTOS MAXIMINO, POSADAS EUCEDA',   null,               'LIFEMILES+ PR VISA PLATINUM', '5831', 'FICOHSA', 15,  4, 'CARGA INICIAL'),
  ('SANTOS MAXIMINO, POSADAS EUCEDA',   null,               'LIFEMILES+ PR VISA PLATINUM', '8779', 'FICOHSA', 15,  4, 'CARGA INICIAL'),
  ('SANTOS MAXIMINO, POSADAS EUCEDA',   'ADONY POSADAS',    'LIFEMILES+ PR VISA PLATINUM', '7389', 'FICOHSA', 15,  4, 'CARGA INICIAL'),
  ('SANTOS MAXIMINO, POSADAS EUCEDA',   'FREDY SANCHEZ',    'LIFEMILES+ PR VISA PLATINUM', '4435', 'FICOHSA', 15,  4, 'CARGA INICIAL'),
  ('ADONIS FRANCISCO, POSADAS TROCHEZ', null,               'LIFEMILES VISA ORO',          '9164', 'FICOHSA', 15,  4, 'CARGA INICIAL'),
  ('ADONY FABRICIO, POSADAS AGUILAR',   null,               'LIFEMILES+ PR VISA PLATINUM', '7629', 'FICOHSA', 23, 14, 'CARGA INICIAL'),
  ('ADONY FABRICIO, POSADAS AGUILAR',   null,               'LIFEMILES+ PR VISA PLATINUM', '8589', 'FICOHSA', 23, 14, 'CARGA INICIAL'),
  ('ADONY FABRICIO, POSADAS AGUILAR',   'DANIEL POSADAS',   'LIFEMILES+ PR VISA PLATINUM', '4596', 'FICOHSA', 23, 14, 'CARGA INICIAL'),
  ('ADONY FABRICIO, POSADAS AGUILAR',   'FREDY SANCHEZ',    'LIFEMILES+ PR VISA PLATINUM', '4579', 'FICOHSA', 23, 14, 'CARGA INICIAL'),
  ('ADONY FABRICIO, POSADAS AGUILAR',   null,               'LIFEMILES+ PR VISA PLATINUM', '2565', 'FICOHSA', 21, 12, 'CARGA INICIAL'),
  ('ADONY FABRICIO, POSADAS AGUILAR',   'FREDY SANCHEZ',    'LIFEMILES+ PR VISA PLATINUM', '0951', 'FICOHSA', 21, 12, 'CARGA INICIAL'),
  ('ADONY FABRICIO, POSADAS AGUILAR',   null,               'FICOHSA MAS VISA SIGNATURE',  '3002', 'FICOHSA', 26, 15, 'CARGA INICIAL'),
  ('ADONY FABRICIO, POSADAS AGUILAR',   null,               'FICOHSA MAS VISA SIGNATURE',  '6429', 'FICOHSA', 26, 15, 'CARGA INICIAL'),
  ('ADONY FABRICIO, POSADAS AGUILAR',   'SANDRA VASQUEZ',   'FICOHSA MAS VISA SIGNATURE',  '5771', 'FICOHSA', 26, 15, 'CARGA INICIAL'),
  ('ADONY FABRICIO, POSADAS AGUILAR',   'FREDY SANCHEZ',    'FICOHSA MAS VISA SIGNATURE',  '7587', 'FICOHSA', 26, 15, 'CARGA INICIAL'),
  ('ADONY FABRICIO, POSADAS AGUILAR',   'DANIEL POSADAS',   'FICOHSA MAS VISA SIGNATURE',  '9446', 'FICOHSA', 26, 15, 'CARGA INICIAL'),
  ('ADONY FABRICIO, POSADAS AGUILAR',   null,               'AMEX BLUEBOX DORUNIT',        '6183', 'BAC',      3, 24, 'CARGA INICIAL'),
  ('ADONY FABRICIO, POSADAS AGUILAR',   null,               'AMEX BLUEBOX DORUNIT',        '7618', 'BAC',      3, 24, 'CARGA INICIAL'),
  ('ADONY FABRICIO, POSADAS AGUILAR',   'JIMENA POSADAS',   'AMEX BLUEBOX DORUNIT',        '6233', 'BAC',      3, 24, 'CARGA INICIAL'),
  ('ADONY FABRICIO, POSADAS AGUILAR',   null,               'ELITE LIFEMILES AMEX',        '6969', 'BAC',      3, 24, 'CARGA INICIAL'),
  ('ADONY FABRICIO, POSADAS AGUILAR',   null,               'ELITE LIFEMILES AMEX',        '0696', 'BAC',      3, 24, 'CARGA INICIAL'),
  ('ADONY FABRICIO, POSADAS AGUILAR',   'FREDY SANCHEZ',    'ELITE LIFEMILES AMEX',        '6977', 'BAC',      3, 24, 'CARGA INICIAL'),
  ('ADONY FABRICIO, POSADAS AGUILAR',   null,               'ECO PLAT SUPER Y EDU',        '1328', 'BAC',      3, 24, 'CARGA INICIAL'),
  ('ADONY FABRICIO, POSADAS AGUILAR',   null,               'ECO PLAT SUPER Y EDU',        '7132', 'BAC',      3, 24, 'CARGA INICIAL'),
  ('ADONY FABRICIO, POSADAS AGUILAR',   'SANDRA VASQUEZ',   'ECO PLAT SUPER Y EDU',        '1641', 'BAC',      3, 24, 'CARGA INICIAL'),
  ('TECNIMAX S DE R L',                 null,               'GRUPO FLORES BUSINES',        '6170', 'BAC',     30, 22, 'CARGA INICIAL'),
  ('TECNIMAX S DE R L',                 'ADONY POSADAS',    'GRUPO FLORES BUSINES',        '6188', 'BAC',     30, 22, 'CARGA INICIAL'),
  ('TECNIMAX S DE R L',                 'MAXIMINO POSADAS', 'GRUPO FLORES BUSINES',        '6212', 'BAC',     30, 22, 'CARGA INICIAL'),
  ('SANTOS MAXIMINO/POSADAS AGUILAR',   null,               'LIFEMILES VISA INFIN',        '7543', 'BAC',     30, 22, 'CARGA INICIAL'),
  ('SANTOS MAXIMINO/POSADAS AGUILAR',   'FREDY SANCHEZ',    'LIFEMILES VISA INFIN',        '7550', 'BAC',     30, 22, 'CARGA INICIAL'),
  ('SANTOS MAXIMINO/POSADAS AGUILAR',   'ALYN POSADAS',     'LIFEMILES VISA INFIN',        '7576', 'BAC',     30, 22, 'CARGA INICIAL'),
  ('SANDRA AZUCENA, VASQUEZ MELGAR',    null,               'LIFEMILES VISA INFINITE',     '0453', 'FICOHSA', 23, 14, 'CARGA INICIAL'),
  ('SANDRA AZUCENA, VASQUEZ MELGAR',    null,               'ELITE LIFEMILES AMEX',        '8177', 'BAC',      6, 27, 'CARGA INICIAL'),
  ('SANDRA AZUCENA, VASQUEZ MELGAR',    null,               'ELITE LIFEMILES AMEX',        '8780', 'BAC',      6, 27, 'CARGA INICIAL'),
  ('SANDRA AZUCENA, VASQUEZ MELGAR',    'ADONY POSADAS',    'ELITE LIFEMILES AMEX',        '7708', 'BAC',      6, 27, 'CARGA INICIAL'),
  ('SANDRA AZUCENA, VASQUEZ MELGAR',    null,               'MC WALMART PLATINUM',         '6303', 'BAC',     18,  9, 'CARGA INICIAL'),
  ('SANDRA AZUCENA, VASQUEZ MELGAR',    null,               'MC WALMART PLATINUM',         '1050', 'BAC',     18,  9, 'CARGA INICIAL'),
  ('SANDRA AZUCENA, VASQUEZ MELGAR',    null,               'VISA PSMT GOLD',              '7595', 'BAC',      6, 27, 'CARGA INICIAL'),
  ('SANTOS/POSADAS EUCEDA',             null,               'ELITE LIFEMILES AMEX',        '8978', 'BAC',     27, 17, 'CARGA INICIAL'),
  ('SANTOS/POSADAS EUCEDA',             'ADONY POSADAS',    'ELITE LIFEMILES AMEX',        '5400', 'BAC',     27, 17, 'CARGA INICIAL'),
  ('SANTOS/POSADAS EUCEDA',             null,               'ELITE LIFEMILES AMEX',        '3731', 'BAC',     27, 17, 'CARGA INICIAL')
on conflict do nothing;

commit;

-- ── Cuenta por pagar de cada tarjeta (210701-… TARJETA DE CREDITO …) ──
-- La llena la pantalla la primera vez que se crea una línea con esa tarjeta.
alter table public.tarjetas_credito add column if not exists cuenta_codigo text;

-- Comprobación: deben salir 41 (o más, si ya se agregaron otras desde la pantalla)
select count(*) as tarjetas from public.tarjetas_credito;
