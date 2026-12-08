-- ═══════════════════════════════════════════════════════════════
--  Usuario desactivado = no puede iniciar sesión (también en Supabase Auth)
--  Correr en Supabase de CONTAMAX → SQL Editor (todo de una vez).
--
--  Gestión de usuarios solo marcaba usuarios.activo = false, pero la cuenta
--  de Supabase Auth seguía viva: la persona entraba igual. La app ya lo
--  revisa al entrar; esto lo cierra también del lado del servidor:
--  al desactivar se bloquea la cuenta en Auth (no puede sacar sesión nueva)
--  y al reactivar se desbloquea.
-- ═══════════════════════════════════════════════════════════════
begin;

create or replace function public.usuarios_sync_ban_auth() returns trigger
language plpgsql security definer set search_path = public, auth as $$
begin
  if new.auth_user_id is not null and new.activo is distinct from old.activo then
    update auth.users
       set banned_until = case when coalesce(new.activo, true) then null else 'infinity'::timestamptz end
     where id = new.auth_user_id;
  end if;
  return new;
end $$;
revoke all on function public.usuarios_sync_ban_auth() from public, anon, authenticated;

drop trigger if exists usuarios_sync_ban_auth on public.usuarios;
create trigger usuarios_sync_ban_auth
  after update of activo on public.usuarios
  for each row execute function public.usuarios_sync_ban_auth();

-- Los que ya están desactivados hoy
update auth.users a
   set banned_until = 'infinity'
  from public.usuarios u
 where u.auth_user_id = a.id
   and u.activo = false;

commit;

-- Revisar: todos los inactivos deben salir bloqueado = true
select u.nombre, u.activo, a.banned_until is not null as bloqueado, a.last_sign_in_at
  from public.usuarios u
  left join auth.users a on a.id = u.auth_user_id
 where u.activo = false
 order by u.nombre;
