-- Control de tarjetas · cuenta por pagar de cada tarjeta (210701-… TARJETA DE CREDITO …).
-- Correr en Supabase de CONTAMAX → SQL Editor. Se puede correr más de una vez.
-- Las que quedan sin cuenta se eligen en la pantalla la primera vez que se crea
-- una línea con esa tarjeta.
alter table public.tarjetas_credito add column if not exists cuenta_codigo text;

-- Las que ya se sabe a qué cuenta van
update public.tarjetas_credito set cuenta_codigo = '210701-004'   -- DON MAXIMINO POSADAS
 where titular in ('SANTOS MAXIMINO, POSADAS EUCEDA', 'SANTOS/POSADAS EUCEDA') and cuenta_codigo is null;
update public.tarjetas_credito set cuenta_codigo = '210701-002'   -- ADONY
 where titular = 'ADONY FABRICIO, POSADAS AGUILAR' and cuenta_codigo is null;
update public.tarjetas_credito set cuenta_codigo = '210701-008'   -- ADONIS FRANCISCO
 where titular = 'ADONIS FRANCISCO, POSADAS TROCHEZ' and cuenta_codigo is null;

select titular, cuenta_codigo, count(*) as tarjetas
  from public.tarjetas_credito group by 1, 2 order by 1;
