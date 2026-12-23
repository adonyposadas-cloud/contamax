-- Contabilidad por empresa · arreglo: los robots (RPA) quedaron bloqueados
--
-- La revisión que se hace antes de cada pedido a la API (contab_check_request)
-- solo tenía permiso para usuarios de la página (anon, authenticated).
-- Los RPA de GitHub entran con la llave service_role, y para ellos la base
-- respondía "permission denied for function contab_check_request" (error 403)
-- en TODO lo que intentaban grabar o leer (Km Diario, Reportes, Ventas Alpha...).
--
-- Darle permiso a service_role no abre nada: la función solo bloquea a
-- usuarios con rol 'consulta'; a service_role lo deja pasar igual que antes.

grant execute on function public.contab_check_request() to service_role;

-- Prueba: las tres filas deben decir puede = true
select r.rolname,
       has_function_privilege(r.rolname, 'public.contab_check_request()', 'execute') as puede
from pg_roles r
where r.rolname in ('anon', 'authenticated', 'service_role');
