// CONTAMAX · app.js
try { window.__appBuild = '20260922-exportfiscal' } catch (e) {}
// ⚠️ CDN: se pasó de esm.sh a jsDelivr el 14/07/2026.
// esm.sh empezó a devolver 502 y la app NO ARRANCABA: sin supabase-js no hay cliente, y
// sin cliente no hay sistema. Todo Tecnimax colgado de un CDN gratuito sin SLA.
// PENDIENTE DE FONDO: servir estos dos archivos desde js/, como jspdf. Un CDN caído no
// puede tumbar la operación.
import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm'
import * as XLSX from 'https://cdn.jsdelivr.net/npm/xlsx@0.18.5/+esm'
window.XLSX = XLSX

const sb = createClient(
  'https://icghaqhtvutwlkhtotyv.supabase.co',
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImljZ2hhcWh0dnV0d2xraHRvdHl2Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzkzOTE3MzksImV4cCI6MjA5NDk2NzczOX0.2_sioWiJuNVwDaSggnczbzCVu8IorzBsrgbwNXXz39E'
)
window._sb = sb

// ── HELPERS ──
// Supabase filtra con .in(...) dentro de la URL, y la URL tiene un largo máximo (~8 KB).
// Con UUIDs (39 caracteres cada uno ya codificados), pasadas las ~200 ids el servidor
// responde 404 con "No API key found in request" — un mensaje que despista, porque la
// llave sí iba. Medido: 200 ids (~8 KB) y hasta 19 KB pasan sin problema; el riesgo
// real son las listas sin tope (Rentabilidad por unidad podía mandar 5000 ids, ~190 KB).
// enLotes parte la lista y propaga el error en vez de tragárselo.
window.enLotes = async (lista, consulta, tam = 200) => {
  const ids = [...new Set((lista || []).filter(v => v != null && v !== ''))]
  const out = []
  for (let i = 0; i < ids.length; i += tam) {
    const { data, error } = await consulta(ids.slice(i, i + tam))
    if (error) throw error
    if (data && data.length) out.push(...data)
  }
  return out
}
// Returns YYYY-MM-DD in local timezone (not UTC)
function localDateStr(d) {
  const dt = d || new Date()
  return dt.toLocaleDateString('en-CA') // en-CA returns YYYY-MM-DD format
}

// Correlativo de partida ATÓMICO: lo genera la BD (función siguiente_numero_partida).
// Evita los duplicados que producía el viejo "último + 1" en el cliente.
// Fallback: si la función no existe aún (BD sin migrar), usa el método viejo.
window.siguienteNumeroPartida = async () => {
  try {
    const { data, error } = await sb.rpc('siguiente_numero_partida')
    if (!error && Number.isInteger(data)) return data
  } catch (e) { /* cae al fallback */ }
  const { data: lastPN } = await sb.from('partidas_contables')
    .select('numero_partida').order('numero_partida', { ascending: false }).limit(1)
  return (lastPN?.[0]?.numero_partida || 0) + 1
}

// ── STATE ──
let currentUser = null
let currentProfile = null
let empresas = []
let tiposOrigen = []

// ── Exposición global para módulos externos (reportes.js, etc.) ──
window._empresas = () => empresas
window._currentProfile = () => currentProfile
window._allCentros = () => allCentros

// ── LOG DE ACTIVIDAD ──
window.logActividad = async (accion, modulo, detalle, referencia_id) => {
  try {
    const p = currentProfile
    await sb.from('actividad_log').insert({
      usuario_id: p?.id || null,
      usuario_nombre: p?.nombre || 'desconocido',
      // El rol REAL, no el aliasado. app.js pone rol='super_admin' a los 'admin' para
      // que los chequeos de permisos los acepten, pero en una bitácora eso sería
      // registrar a alguien con un cargo que no tiene.
      usuario_rol: p?._rolReal || p?.rol || '',
      accion,
      modulo: modulo || null,
      detalle: detalle || null,
      referencia_id: referencia_id ? String(referencia_id) : null
    })
  } catch(e) { /* silent */ }
}

// ── BITÁCORA DE LECTURA ──
// logActividad guardaba solo lo que la gente CAMBIABA. Quién miró un reporte o
// se llevó el Excel no quedaba en ningún lado, así que no se podía contestar
// "¿qué consultó y qué se bajó Carolina?". Estas dos lo anotan, y como son
// acciones nuevas la pantalla de Actividad las muestra sola: lee select('*') y
// arma los filtros con lo que encuentra.
window.logConsulta = (reporte, detalle) =>
  window.logActividad?.('reporte_consulta', 'reportes', `Consultó ${reporte}${detalle ? ' · ' + detalle : ''}`)
window.logDescarga = (reporte, detalle) =>
  window.logActividad?.('reporte_descarga', 'reportes', `Descargó ${reporte}${detalle ? ' · ' + detalle : ''}`)

// ── INIT ──
window.addEventListener('DOMContentLoaded', async () => {
  setupCargaImagenes()
  const { data: { session } } = await sb.auth.getSession()
  if (session) {
    await initSession(session.user)
  } else {
    hideOverlay()
    showScreen('login-screen')
  }
})

async function initSession(user) {
  currentUser = user
  const { data: profile } = await sb.from('usuarios')
    .select('*, centros_costo(nombre,codigo)')
    .eq('auth_user_id', user.id)
    .single()
  currentProfile = profile
  if (!profile) {
    // El usuario de CONSULTA no puede leer la tabla usuarios (la base se lo
    // niega a propósito): su perfil llega por una función propia.
    const { data: perfilC } = await sb.rpc('contab_mi_perfil')
    if (perfilC && perfilC.rol === 'consulta') { await initSesionConsulta(perfilC); return }
    await sb.auth.signOut()
    hideOverlay()
    showScreen('login-screen')
    toast('No se encontró perfil de usuario. Contacta al administrador.', 'error')
    return
  }
  // Usuario desactivado en Gestión de usuarios: no entra. Antes solo se marcaba
  // "Inactivo" y la sesión abría igual (también con la sesión guardada al recargar).
  if (profile.activo === false) {
    await logActividad('login_bloqueado', 'auth', 'Intento de inicio de sesión con usuario desactivado')
    currentProfile = null
    await sb.auth.signOut()
    hideOverlay()
    showScreen('login-screen')
    const b = document.getElementById('btn-login'); if (b) b.disabled = false
    const l = document.getElementById('login-label'); if (l) l.textContent = 'Ingresar al sistema'
    const err = document.getElementById('login-error')
    if (err) showError(err, 'Tu usuario está desactivado. Contacta al administrador.')
    else toast('Tu usuario está desactivado. Contacta al administrador.', 'error')
    return
  }
  // Rol "admin": MISMO poder que super_admin en toda la app (data + botones), pero su
  // navegación se restringe a sus casillas (se resuelve en setupUI con _adminRestringido).
  // Aliasando rol a 'super_admin' acá, todos los chequeos '=== super_admin' lo aceptan
  // sin tocar cada módulo. El rol real queda en _rolReal.
  currentProfile._rolReal = profile.rol
  if (profile.rol === 'admin') {
    currentProfile._adminRestringido = true
    currentProfile.rol = 'super_admin'
  }
  // ultimo_acceso vía RPC: la política UPDATE de 'usuarios' exige super_admin,
  // así que este toque (solo la columna ultimo_acceso) se hace por una función
  // SECURITY DEFINER que actualiza únicamente la fila del usuario logueado.
  await sb.rpc('registrar_acceso')
  logActividad('login', 'auth', `Inicio de sesión · ${currentProfile._rolReal || profile.rol}`)
  hideOverlay()
  setupUI()
  showScreen('main-screen')
  await loadEmpresas()
  await loadTiposOrigen()
  // Cargar catálogo de cuentas para reportes y búsquedas
  const { data: catData } = await sb.from('catalogo_cuentas').select('*').order('codigo')
  allCuentas = catData || []
  window.catalogoCuentas = allCuentas
  // Vista inicial según rol
  const defaultViews = {
    super_admin: ['usuarios', 'Gestión de usuarios'],
    contador: ['partidas', 'Partidas contables'],
    aux_contable: ['pendientes', 'Facturas pendientes'],
    compras: ['compras', 'Registrar compras'],
    contador_fiscal: ['declaracion-isv', 'Declaración de ISV']
  }
  let [dv, dl] = defaultViews[profile.rol] || ['compras', 'Registrar compras']
  // Si la vista por defecto NO está entre las permitidas (por permisos personalizados,
  // incluso para un super_admin restringido), aterrizar en la primera vista visible.
  const _vis = window._navVisibles || []
  if (!_vis.includes('nav-' + dv)) {
    const orden = window._todosNav || []
    const found = orden.find(navId => _vis.includes(navId) && document.getElementById('view-' + navId.replace(/^nav-/, '')))
    if (found) {
      dv = found.replace(/^nav-/, '')
      const el = document.getElementById(found)
      dl = el ? (el.textContent || '').replace(/\s+\d+\s*$/, '').trim() : dv
    }
  }
  // Al actualizar la página se vuelve a la pantalla donde estaba (misma pestaña). Solo si el
  // usuario todavía tiene permiso para verla; se abre con su clic del menú para que corra su carga.
  let navPrevio = null
  try {
    const u = sessionStorage.getItem('contamax-vista')
    if (u && _vis.includes(u)) navPrevio = document.getElementById(u)
  } catch (e) { /* sin storage: vista inicial */ }
  if (navPrevio) navPrevio.click()
  else showView(dv, dl)
  // Load caja badge for super_admin
  if (profile.rol === 'super_admin') initCajaBadge()
  initAprobacionesBadge()
  window.initSolicitudesBadge?.()
}

// ── SESIÓN DE CONSULTA (externo: contabilidad de UNA empresa) ──
// No pasa por setupUI ni carga empresas, catálogo, badges ni bitácora: la base
// le niega todo eso. Ve un solo ítem de menú, el libro diario de su empresa,
// y los datos le llegan ya resumidos desde contab_empresa_partidas.
async function initSesionConsulta(perfil) {
  if (perfil.activo === false || !perfil.centro_costo_id) {
    await sb.auth.signOut()
    currentProfile = null
    hideOverlay()
    showScreen('login-screen')
    const b = document.getElementById('btn-login'); if (b) b.disabled = false
    const l = document.getElementById('login-label'); if (l) l.textContent = 'Ingresar al sistema'
    const msg = perfil.activo === false ? 'Tu usuario está desactivado. Contacta al administrador.'
                                        : 'Tu usuario no tiene empresa asignada. Contacta al administrador.'
    const err = document.getElementById('login-error')
    if (err) showError(err, msg); else toast(msg, 'error')
    return
  }
  currentProfile = { ...perfil, _rolReal: 'consulta' }
  const initials = String(perfil.nombre || '?').split(' ').map(w => w[0]).slice(0, 2).join('').toUpperCase()
  document.getElementById('top-avatar').textContent = initials
  document.getElementById('top-name').textContent = String(perfil.nombre || '').split(' ').slice(0, 2).join(' ')
  document.getElementById('top-role').textContent = 'Consulta · ' + (perfil.empresa || '')
  // Menú: solo "Libro por empresa", dentro de Contabilidad.
  document.querySelectorAll('.nav-item').forEach(el => el.classList.toggle('hidden', el.id !== 'nav-contab-empresa'))
  document.querySelectorAll('.sidebar-section').forEach(el => el.classList.toggle('hidden', el.id !== 'section-contab'))
  document.getElementById('contab-items')?.classList.remove('collapsed')
  document.getElementById('arrow-contab-items')?.classList.remove('collapsed')
  window._navVisibles = ['nav-contab-empresa']
  hideOverlay()
  showScreen('main-screen')
  showView('contab-empresa', 'Contabilidad · ' + (perfil.empresa || ''))
}

function setupUI() {
  const p = currentProfile
  const initials = p.nombre.split(' ').map(w => w[0]).slice(0,2).join('').toUpperCase()
  document.getElementById('top-avatar').textContent = initials
  document.getElementById('top-name').textContent = p.nombre.split(' ').slice(0,2).join(' ')
  const roleLabels = { super_admin:'Super Admin', admin:'Admin', contador:'Contador', aux_contable:'Aux. Contable', compras:'Compras', contador_fiscal:'Contador Fiscal', mecanico:'Mecánico', cafeteria:'Cafetería', cafeteria_punto:'Punto de venta', vendedor_ruta:'Vendedor de ruta', consulta:'Consulta' }
  document.getElementById('top-role').textContent = roleLabels[p._rolReal || p.rol] || p._rolReal || p.rol

  // ── PERMISOS POR ROL ──
  // Definir qué nav-items ve cada rol
  const permisos = {
    super_admin: ['nav-usuarios', 'nav-compras', 'nav-pendientes', 'nav-caja', 'nav-caja-chica', 'nav-cxp', 'nav-cuentas-cobrar', 'nav-aprobaciones', 'nav-vehiculos', 'nav-catalogo', 'nav-tipos-origen', 'nav-partidas', 'nav-contab-empresa', 'nav-importar', 'nav-importar-compras', 'nav-importar-costos', 'nav-importar-trucha', 'nav-importar-fact-taxis', 'nav-importar-taxis', 'nav-partidas-taxis', 'nav-unidades-taxis', 'nav-financiamiento', 'nav-cierre-recibos', 'nav-revision-taxis', 'nav-timers-taxis', 'nav-concilia-taxis', 'nav-conciliacion', 'nav-auxiliar', 'nav-balance-comp', 'nav-saldos-cuentas', 'nav-balance-general', 'nav-estado-resultados', 'nav-cierre-diario', 'nav-rentabilidad-taxis', 'nav-empleados', 'nav-planilla', 'nav-prestamos-emp', 'nav-asistencia', 'nav-config-planilla', 'nav-actividad', 'nav-declaracion-isv', 'nav-export-fiscal', 'nav-conciliacion-puente', 'nav-proveedores', 'nav-verif-compras', 'nav-gastos-huerfanos', 'nav-rangos-ventas', 'nav-yonker', 'nav-vacaciones', 'nav-comisiones-pago', 'nav-jefe-pista', 'nav-cotizador', 'nav-estados-fisicos', 'nav-mecanico', 'nav-ef-ihtt', 'nav-precios', 'nav-checklist-config', 'nav-comisiones-dash', 'nav-cafeteria', 'nav-prospectos'],
    contador:    ['nav-compras', 'nav-pendientes', 'nav-aprobaciones', 'nav-vehiculos', 'nav-catalogo', 'nav-partidas', 'nav-contab-empresa', 'nav-importar', 'nav-importar-compras', 'nav-importar-costos', 'nav-importar-trucha', 'nav-importar-fact-taxis', 'nav-importar-taxis', 'nav-partidas-taxis', 'nav-unidades-taxis', 'nav-caja-chica', 'nav-cierre-recibos', 'nav-revision-taxis', 'nav-timers-taxis', 'rtx-tab-dash', 'rtx-tab-mot', 'rtx-tab-km', 'rtx-tab-hist', 'nav-concilia-taxis', 'nav-conciliacion', 'nav-auxiliar', 'nav-balance-comp', 'nav-saldos-cuentas', 'nav-balance-general', 'nav-estado-resultados', 'nav-cierre-diario', 'nav-rentabilidad-taxis', 'nav-empleados', 'nav-planilla', 'nav-prestamos-emp', 'nav-asistencia', 'nav-conciliacion-puente', 'nav-proveedores', 'nav-verif-compras', 'nav-gastos-huerfanos', 'nav-rangos-ventas', 'nav-vacaciones', 'nav-comisiones-pago', 'nav-declaracion-isv'],
    aux_contable:['nav-compras', 'nav-pendientes', 'nav-vehiculos', 'nav-catalogo', 'nav-partidas', 'nav-importar', 'nav-importar-compras', 'nav-importar-costos', 'nav-importar-trucha', 'nav-caja-chica', 'nav-cxp', 'nav-auxiliar', 'nav-balance-comp', 'nav-saldos-cuentas', 'nav-balance-general', 'nav-conciliacion-puente', 'nav-proveedores', 'nav-verif-compras', 'nav-revision-taxis', 'rtx-tab-dash', 'rtx-tab-mot', 'rtx-tab-km', 'rtx-tab-hist'],
    compras:     ['nav-compras', 'nav-pendientes', 'nav-vehiculos', 'nav-jefe-pista'],
    contador_fiscal: ['nav-declaracion-isv'],
    // El mecánico ve SOLO su checklist. Nada de contabilidad, nada de precios,
    // nada de otras órdenes. La RLS lo respalda del lado del servidor.
    // El mecánico SOLO ve su checklist. NO ve Precios a propósito: si viera el catálogo,
    // vería cuánta comisión paga cada hallazgo ANTES de inspeccionar, y la inspección se
    // convertiría en una lista de compras. Su pantalla le muestra el estimado DESPUÉS de
    // marcar el hallazgo — ese es el orden correcto.
    // También llena el estado físico del IHTT desde la tablet (js/ef_ihtt.js).
    mecanico:    ['nav-mecanico', 'nav-ef-ihtt'],

    // El jefe de pista abre la orden, envía los hallazgos y registra el "no se vendió".
    // Ve Precios en SOLO LECTURA (puedeEditar() de precios.js solo deja a gerencia):
    // necesita responderle al cliente, no cambiar la base de la comisión.
    jefe_pista:  ['nav-jefe-pista', 'nav-cotizador', 'nav-precios', 'nav-ef-ihtt'],

    // El cotizador busca las piezas y pone los precios. Ve Jefe de Pista para entender
    // en qué fase está cada orden y a quién le corre el reloj.
    cotizador:   ['nav-cotizador', 'nav-jefe-pista', 'nav-precios'],

    // Gerencia ve el dashboard de comisiones y Precios (edita la base de la comisión).
    gerencia:    ['nav-comisiones-dash', 'nav-precios'],

    // La cafetería es otro negocio: solo ve su inventario. Nada de la parte
    // automotriz, nada de contabilidad. La RLS (caf_puede) lo respalda del lado
    // del servidor, así que aunque alguien fuerce el nav, la base no le responde.
    cafeteria:   ['nav-cafeteria'],

    // El encargado de punto ve SOLO su punto de venta: su inventario, sus
    // ventas y su merma. Nada de Central, nada de los otros puntos, nada de
    // envíos ni compras. La RLS (caf_puede_ubicacion) lo respalda en el
    // servidor: aunque fuerce el nav, la base no le responde por otro punto.
    cafeteria_punto: ['nav-cafeteria'],

    // Vendedor que sale a ruta: solo levanta talleres y registra visitas.
    vendedor_ruta: ['nav-prospectos'],

    // Externo de solo consulta: el libro diario de SU empresa y nada más. La base
    // lo respalda (contab_check_request + candado en cada tabla).
    consulta: ['nav-contab-empresa']
  }
  // Rol "admin": plantilla = TODO (navs + pestañas), para que al elegirlo se premarque
  // todo y puedas destildar lo que no querés que vea.
  permisos.admin = [...permisos.super_admin, 'rtx-tab-dash', 'rtx-tab-mot', 'rtx-tab-km', 'rtx-tab-hist', 'rtx-mot-admin', 'yk-tab-imp', 'yk-tab-rep', 'yk-tab-dev', 'yk-tab-exp', 'yk-tab-cot', 'yk-cot-gestionar']
  window._permisosPorRol = permisos
  // super_admin SIEMPRE ve todo (no se puede limitar). El rol "admin" tiene su mismo poder
  // pero su navegación se restringe a sus casillas (_adminRestringido).
  let visibles
  // Un super_admin REAL ve TODO. Antes usaba la plantilla fija permisos.super_admin,
  // pensando que eso evitaba la desactualización — pero la plantilla misma se
  // desactualiza: cada módulo nuevo hay que acordarse de agregarlo ahí, y si se
  // olvida, el nav existe en el menú pero el sistema lo esconde. Le pasó a
  // Vencimientos, Flujo de efectivo y Solicitudes: estaban en el menú, con su
  // script y su vista, invisibles para el dueño del sistema.
  //
  // Ahora los navs se DESCUBREN del DOM y se unen con la plantilla (que además
  // trae permisos de pestañas internas, como las de Yonker). El menú es la
  // fuente de verdad: si un módulo está en el sidebar, el super_admin lo ve.
  if ((p._rolReal || p.rol) === 'super_admin') {
    const navsDelMenu = Array.from(document.querySelectorAll('.nav-item[id^="nav-"]')).map(el => el.id)
    visibles = [...new Set([...permisos.super_admin, ...navsDelMenu])]
    const olvidados = navsDelMenu.filter(id => !permisos.super_admin.includes(id))
    if (olvidados.length) console.warn('[permisos] navs que faltaban en la plantilla super_admin:', olvidados)
  } else if (p._adminRestringido) {
    visibles = (Array.isArray(p.permisos_modulos) && p.permisos_modulos.length) ? p.permisos_modulos : permisos.admin
  } else if (p.rol === 'super_admin') {
    visibles = permisos.super_admin
  } else if (Array.isArray(p.permisos_modulos) && p.permisos_modulos.length) {
    visibles = p.permisos_modulos
  } else {
    visibles = permisos[p.rol] || []
  }
  // El Cotizador y Estados Físicos los ven TODOS los admin y super_admin, sin importar las casillas guardadas
  if (p.rol === 'admin' || p.rol === 'super_admin') {
    if (!visibles.includes('nav-cotizador')) visibles = [...visibles, 'nav-cotizador']
    if (!visibles.includes('nav-estados-fisicos')) visibles = [...visibles, 'nav-estados-fisicos']
    if (!visibles.includes('nav-ef-ihtt')) visibles = [...visibles, 'nav-ef-ihtt']
  }
  // Si tiene alguna pestaña de Yonker marcada, mostrar el menú Yonker aunque no marcaran 'Yonker (Ventas)'
  const YK_TAB_IDS = ['yk-tab-imp', 'yk-tab-rep', 'yk-tab-dev', 'yk-tab-exp', 'yk-tab-cot']
  if (YK_TAB_IDS.some(t => visibles.includes(t)) && !visibles.includes('nav-yonker')) {
    visibles = [...visibles, 'nav-yonker']
  }
  // ── MÓDULOS RETIRADOS ──
  // Ya no se usan. Se ocultan para TODOS (incluido super_admin) aunque estén marcados
  // en permisos_modulos. El código del módulo sigue existiendo, solo no hay cómo llegar.
  //   nav-importar-taxis → Importar entregas · Taxis (retirado 2026-07-12)
  const NAV_RETIRADOS = ['nav-importar-taxis']
  visibles = visibles.filter(id => !NAV_RETIRADOS.includes(id))

  window._navVisibles = visibles
  window._soloSusPartidas = !!p.solo_sus_partidas && p.rol !== 'super_admin'

  // Ocultar todo primero. La lista de navs se DESCUBRE del DOM (todos los .nav-item con
  // id que empieza en 'nav-'), no se mantiene a mano: antes era una lista fija que había
  // que actualizar por cada módulo nuevo, y si se olvidaba, el nav quedaba en _navVisibles
  // pero nunca se le quitaba el 'hidden' (le pasó a checklist-config y comisiones-dash).
  const todosNav = Array.from(document.querySelectorAll('.nav-item[id^="nav-"]')).map(el => el.id)
  window._todosNav = todosNav
  todosNav.forEach(id => {
    const el = document.getElementById(id)
    if (el) el.classList.toggle('hidden', !visibles.includes(id))
  })

  // Ocultar sección Contabilidad completa si no tiene ningún módulo contable
  const contabItems = ['nav-catalogo', 'nav-partidas', 'nav-tipos-origen', 'nav-proveedores', 'nav-verif-compras']
  const tieneContab = contabItems.some(id => visibles.includes(id))
  document.getElementById('section-contab').classList.toggle('hidden', !tieneContab)

  // Ocultar sección Importaciones si no tiene ningún módulo
  const importItems = ['nav-importar', 'nav-importar-compras', 'nav-importar-costos', 'nav-importar-trucha', 'nav-importar-fact-taxis', 'nav-importar-taxis', 'nav-partidas-taxis', 'nav-yonker']
  const tieneImport = importItems.some(id => visibles.includes(id))
  const sectionImport = document.getElementById('section-importar')
  if (sectionImport) sectionImport.classList.toggle('hidden', !tieneImport)

  // Ocultar sección Reportes si no tiene ningún módulo de reportes
  const reporteItems = ['nav-auxiliar', 'nav-balance-comp', 'nav-saldos-cuentas', 'nav-balance-general', 'nav-estado-resultados', 'nav-cierre-diario', 'nav-rentabilidad-taxis', 'nav-gastos-huerfanos', 'nav-actividad']
  const tieneReportes = reporteItems.some(id => visibles.includes(id))
  const sectionReportes = document.getElementById('section-reportes')
  if (sectionReportes) sectionReportes.classList.toggle('hidden', !tieneReportes)

  // Ocultar sección Fiscal si no tiene el módulo
  const sectionFiscal = document.getElementById('section-fiscal')
  if (sectionFiscal) sectionFiscal.classList.toggle('hidden', !visibles.includes('nav-declaracion-isv') && !visibles.includes('nav-rangos-ventas') && !visibles.includes('nav-export-fiscal'))

  // Ocultar sección Cotizador si no tiene el módulo
  const sectionCotizador = document.getElementById('section-cotizador')
  if (sectionCotizador) sectionCotizador.classList.toggle('hidden', !visibles.includes('nav-cotizador') && !visibles.includes('nav-jefe-pista') && !visibles.includes('nav-mecanico') && !visibles.includes('nav-ef-ihtt'))

  // Sección Gestión de flota
  const flotaItems = ['nav-vehiculos', 'nav-unidades-taxis', 'nav-financiamiento', 'nav-cierre-recibos', 'nav-revision-taxis', 'nav-timers-taxis']
  const sectionFlota = document.getElementById('section-flota')
  if (sectionFlota) sectionFlota.classList.toggle('hidden', !flotaItems.some(id => visibles.includes(id)))

  // Sección Conciliaciones (incluye Estados Físicos)
  const conciliaItems = ['nav-concilia-taxis', 'nav-conciliacion', 'nav-conciliacion-puente', 'nav-estados-fisicos']
  const sectionConcilia = document.getElementById('section-concilia')
  if (sectionConcilia) sectionConcilia.classList.toggle('hidden', !conciliaItems.some(id => visibles.includes(id)))

  // Sección Cafetería (negocio aparte: su propia agrupación)
  const sectionCafeteria = document.getElementById('section-cafeteria')
  if (sectionCafeteria) sectionCafeteria.classList.toggle('hidden', !visibles.includes('nav-cafeteria'))

  // Sección Prospección (base de talleres del vendedor de ruta)
  const sectionProsp = document.getElementById('section-prospectos')
  if (sectionProsp) sectionProsp.classList.toggle('hidden', !visibles.includes('nav-prospectos'))

  // Ocultar sección RRHH si no tiene ningún módulo
  const rrhhItems = ['nav-empleados', 'nav-planilla', 'nav-prestamos-emp', 'nav-asistencia', 'nav-config-planilla', 'nav-vacaciones', 'nav-comisiones-pago']
  const tieneRRHH = rrhhItems.some(id => visibles.includes(id))
  const sectionRRHH = document.getElementById('section-rrhh')
  if (sectionRRHH) sectionRRHH.classList.toggle('hidden', !tieneRRHH)
}

// ── AUTH ──
window.doLogin = async () => {
  const email = document.getElementById('login-email').value.trim()
  const pass = document.getElementById('login-pass').value
  const btn = document.getElementById('btn-login')
  const lbl = document.getElementById('login-label')
  const err = document.getElementById('login-error')
  if (!email || !pass) { showError(err, 'Completa todos los campos'); return }
  btn.disabled = true
  lbl.innerHTML = '<span class="spinner"></span>'
  err.classList.add('hidden')
  const { data, error } = await sb.auth.signInWithPassword({ email, password: pass })
  if (error) {
    btn.disabled = false
    lbl.textContent = 'Ingresar al sistema'
    showError(err, 'Correo o contraseña incorrectos')
    return
  }
  await initSession(data.user)
}

window.doLogout = async () => {
  try { sessionStorage.removeItem('contamax-vista') } catch (e) {}
  await sb.auth.signOut()
  currentUser = null; currentProfile = null
  showScreen('login-screen')
  toast('Sesión cerrada', 'info')
}

// ── NAVIGATION ──
// ── Sidebar toggle (mobile) ──
window.toggleSidebar = () => {
  document.getElementById('sidebar').classList.toggle('open')
  document.getElementById('sidebar-overlay').classList.toggle('active')
}

window.showView = (id, label) => {
  // Salir del editor olvida la compra de contado que lo abrió. Si no, la próxima partida
  // que se guardara (Ventas Alpha, arqueo, editar otra) la marcaba "procesada" sin
  // contabilizarla: le pasó a YONKER FITO 000-002-01-00016377 (22/10/2026).
  if (id !== 'partida-nueva') window._facturaContadoId = null
  // Ir a otra pantalla por el menú olvida de dónde se abrió el editor de partidas: si no,
  // el "Volver" de una partida abierta después regresaba a una pantalla vieja.
  if (id !== 'partida-nueva') window._origenPartida = null
  // Close sidebar on mobile when navigating
  document.getElementById('sidebar').classList.remove('open')
  document.getElementById('sidebar-overlay').classList.remove('active')
  document.querySelectorAll('.view').forEach(v => v.classList.remove('active'))
  document.querySelectorAll('.nav-item').forEach(n => n.classList.remove('active'))
  const view = document.getElementById('view-' + id)
  if (view) view.classList.add('active')
  const nav = document.getElementById('nav-' + id)
  if (nav) nav.classList.add('active')
  // Recordar la pantalla del menú para volver a ella al actualizar (ver initSession).
  // Formularios como 'partida-nueva' no tienen ítem de menú: al recargar se vuelve al listado.
  if (nav) { try { sessionStorage.setItem('contamax-vista', nav.id) } catch (e) { /* sin storage: no pasa nada */ } }
  if (id === 'partida-nueva') { const np = document.getElementById('nav-partidas'); if(np) np.classList.add('active') }
  if (id === 'importar-compras') { const ni = document.getElementById('nav-importar-compras'); if(ni) ni.classList.add('active') }
  if (id === 'importar-costos') { const ni = document.getElementById('nav-importar-costos'); if(ni) ni.classList.add('active') }
  if (id === 'importar-trucha') { const ni = document.getElementById('nav-importar-trucha'); if(ni) ni.classList.add('active') }
  document.getElementById('topbar-module').textContent = label
  if (id === 'usuarios') { loadUsuarios(); loadCentrosCosto() }
  if (id === 'pendientes') loadPendientes()
  if (id === 'compras') initForm()
  if (id === 'catalogo') loadCatalogo()
  if (id === 'tipos-origen') loadTiposOrigenAdmin()
  if (id === 'partidas') loadPartidas()
  if (id === 'partida-nueva' && !editingPartidaId) initPartidaNueva()
  if (id === 'caja') loadCaja()
  if (id === 'caja-chica') window.loadCajaChica?.()
  if (id === 'cxp') window.loadCxP?.()
  if (id === 'importar') initImport()
  if (id === 'yonker' && window.initYonker) window.initYonker()
  if (id === 'importar-compras') initImportCompras()
  if (id === 'importar-costos') initImportCostos()
  if (id === 'importar-trucha') initImportTrucha()
  if (id === 'importar-taxis') resetImportTaxis()
  if (id === 'partidas-taxis') initPartidasTaxis()
  if (id === 'aprobaciones') loadAprobaciones()
  if (id === 'vehiculos') loadVehiculos()
  if (id === 'unidades-taxis') loadUnidadesTaxis()
  if (id === 'financiamiento') loadFinanciamiento()
  if (id === 'cierre-recibos') initCierreMensual()
  if (id === 'vencimientos' && window.initVencimientos) window.initVencimientos()
  if (id === 'boletas-compra') window.initBoletasCompra?.()
  if (id === 'timers-taxis') window.initTimersTaxis?.()
  if (id === 'conciliacion' && window.initConciliacion) window.initConciliacion()
  if (id === 'contab-empresa') window.initContabEmpresa?.()
  if (id === 'concilia-taxis' && window.initConciliaTaxis) window.initConciliaTaxis()
  if (id === 'conciliacion-puente' && window.initConciliaPuente) window.initConciliaPuente()
  if (id === 'gastos-huerfanos' && window.initGastosHuerfanos) window.initGastosHuerfanos()
  if (id === 'proveedores' && window.initProveedores) window.initProveedores()
  if (id === 'verif-compras' && window.initVerifCompras) window.initVerifCompras()
  if (id === 'rangos-ventas' && window.initRangosVentas) window.initRangosVentas()
  if (id === 'auxiliar' && window.initAuxiliar) window.initAuxiliar()
  if (id === 'balance-comp' && window.initBalance) window.initBalance()
  if (id === 'estado-resultados' && window.initEstadoResultados) window.initEstadoResultados()
  if (id === 'cierre-diario') window.initCierreDiario?.()
  if (id === 'rentabilidad-taxis' && window.initRentabilidadTaxis) window.initRentabilidadTaxis()
  if (id === 'empleados' && window.loadEmpleados) window.loadEmpleados()
  if (id === 'actividad') loadActividad()
  if (id === 'declaracion-isv' && window.loadDeclaracionISV) window.loadDeclaracionISV()
  if (id === 'export-fiscal' && window.initExportFiscal) window.initExportFiscal()
  if (id === 'planilla' && window.initPlanilla) window.initPlanilla()
  if (id === 'prestamos-emp' && window.loadPrestamosEmp) window.loadPrestamosEmp()
  if (id === 'cotizador' && window.initCotizador) window.initCotizador()
  if (id === 'estados-fisicos' && window.initEstadosFisicos) window.initEstadosFisicos()
  if (id === 'destinos' && window.initDestinos) window.initDestinos()
  if (id === 'config-planilla' && window.cargarFeriadosAdmin) window.cargarFeriadosAdmin()
  // Ajustar botones según rol
  applyRoleRestrictions(id)
}

function applyRoleRestrictions(viewId) {
  const rol = currentProfile?.rol
  if (!rol) return
  const puedeCrearCuentas = ['super_admin', 'contador'].includes(rol)
  const puedeCrearPartidas = ['super_admin', 'contador', 'aux_contable'].includes(rol)
  const puedeCrearUsuarios = rol === 'super_admin'

  // Botón "+ Nueva cuenta" en catálogo
  const btnNuevaCuenta = document.querySelector('#view-catalogo .btn-gold')
  if (btnNuevaCuenta) btnNuevaCuenta.classList.toggle('hidden', !puedeCrearCuentas)

  // Botón "+ Nueva partida" en partidas
  const btnNuevaPartida = document.querySelector('#view-partidas .btn-gold')
  if (btnNuevaPartida) btnNuevaPartida.classList.toggle('hidden', !puedeCrearPartidas)

  // Botón "+ Nuevo usuario"
  const btnNuevoUsuario = document.querySelector('#view-usuarios .btn-gold')
  if (btnNuevoUsuario) btnNuevoUsuario.classList.toggle('hidden', !puedeCrearUsuarios)

  // Botón "+ Nuevo vehículo" — solo super_admin
  const btnNuevoVin = document.getElementById('btn-nuevo-vin')
  if (btnNuevoVin) btnNuevoVin.classList.toggle('hidden', !puedeCrearUsuarios)

  // Botón "+ Nuevo centro" — solo super_admin
  const btnNuevoCentro = document.getElementById('btn-nuevo-centro')
  if (btnNuevoCentro) btnNuevoCentro.classList.toggle('hidden', !puedeCrearUsuarios)

  // Botón "+ Nueva unidad" taxis — solo super_admin
  const btnNuevaUnidad = document.getElementById('btn-nueva-unidad')
  if (btnNuevaUnidad) btnNuevaUnidad.classList.toggle('hidden', !puedeCrearUsuarios)

  // Botón "+ Nueva factura" en pendientes — solo compras y super_admin
  const btnNuevaFactPend = document.getElementById('btn-nueva-factura-pend')
  if (btnNuevaFactPend) btnNuevaFactPend.classList.toggle('hidden', !['super_admin', 'compras'].includes(rol))
}

// ── EMPRESAS ──
let todosLosCentros = []
window._todosLosCentros = () => todosLosCentros

async function loadEmpresas() {
  // Cargar TODOS los centros (para saber cuáles son privados en reportes)
  const { data: allCC } = await sb.from('centros_costo').select('*').order('nombre')
  todosLosCentros = allCC || []

  // Empresas operativas activas (para selects)
  empresas = todosLosCentros.filter(c => c.activa && !c.es_corporativo)
  // Poblar selects
  const selects = ['fc-empresa', 'nu-empresa']
  selects.forEach(sid => {
    const sel = document.getElementById(sid)
    if (!sel) return
    const isEmpresa = sid === 'fc-empresa'
    if (!isEmpresa) sel.innerHTML = '<option value="">Todos los centros de costo</option>'
    else sel.innerHTML = '<option value="">Seleccionar centro de costo...</option>'
    empresas.forEach(e => {
      const opt = document.createElement('option')
      opt.value = e.id
      opt.textContent = e.nombre
      sel.appendChild(opt)
    })
  })
  // El centro de costo de Registrar compra NO se preselecciona: quien registra lo elige cada vez
}

// ── TIPOS DE ORIGEN ──
async function loadTiposOrigen() {
  const { data } = await sb.from('tipos_origen').select('*').eq('activo', true).order('orden')
  tiposOrigen = data || []
  // Poblar select del formulario de partida
  const pnOrigen = document.getElementById('pn-origen')
  if (pnOrigen) {
    pnOrigen.innerHTML = tiposOrigen.map(t => `<option value="${t.id}">${t.nombre}</option>`).join('')
  }
  // Poblar select del filtro de partidas
  const fpOrigen = document.getElementById('fp-origen')
  if (fpOrigen) {
    fpOrigen.innerHTML = '<option value="">Todo origen</option>' + tiposOrigen.map(t => `<option value="${t.id}">${t.nombre}</option>`).join('')
  }
}

// ── ADMIN TIPOS DE ORIGEN ──
async function loadTiposOrigenAdmin() {
  const container = document.getElementById('tabla-tipos-origen')
  if (!container) return
  const { data, error } = await sb.from('tipos_origen').select('*').order('orden')
  if (error) { container.innerHTML = `<div style="color:var(--red);padding:20px">${error.message}</div>`; return }

  const fmt = (d) => d ? new Date(d).toLocaleDateString('es-HN') : '—'
  container.innerHTML = `
    <table>
      <thead><tr>
        <th style="width:50px">Orden</th>
        <th>Nombre</th>
        <th>Valor (ID)</th>
        <th style="width:80px">Estado</th>
        <th style="width:120px">Acciones</th>
      </tr></thead>
      <tbody>${(data || []).map(t => `
        <tr>
          <td style="text-align:center;font-family:var(--mono)">${t.orden || '—'}</td>
          <td style="font-weight:500">${t.nombre}</td>
          <td style="font-family:var(--mono);font-size:12px;color:var(--text3)">${t.id}</td>
          <td style="text-align:center"><span class="badge ${t.activo ? 'badge-green' : 'badge-red'}">${t.activo ? 'Activo' : 'Inactivo'}</span></td>
          <td style="text-align:center">
            <button class="btn btn-ghost" style="padding:4px 8px;font-size:11px" onclick="editarTipoOrigen('${t.id}','${t.nombre.replace(/'/g,"\\'")}',${t.orden || 0},${t.activo})"><svg class=ico aria-hidden=true><use href=#i-edit></use></svg></button>
            <button class="btn btn-ghost" style="padding:4px 8px;font-size:11px;color:var(--red)" onclick="eliminarTipoOrigen('${t.id}','${t.nombre.replace(/'/g,"\\'")}')"><svg class=ico aria-hidden=true><use href=#i-trash></use></svg></button>
          </td>
        </tr>`).join('')}</tbody>
    </table>`
}
window.loadTiposOrigenAdmin = loadTiposOrigenAdmin

window.nuevoTipoOrigen = async () => {
  const nombre = prompt('Nombre del nuevo tipo de origen:')
  if (!nombre) return
  const id = nombre.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/[^a-z0-9]+/g,'_').replace(/(^_|_$)/g,'')
  const { data: maxOrden } = await sb.from('tipos_origen').select('orden').order('orden', { ascending: false }).limit(1)
  const orden = (maxOrden?.[0]?.orden || 0) + 1
  const { error } = await sb.from('tipos_origen').insert({ id, nombre: nombre.trim(), orden, activo: true })
  if (error) { toast('Error: ' + error.message, 'error'); return }
  toast(`Tipo "${nombre}" creado ✓`, 'success')
  loadTiposOrigenAdmin()
  loadTiposOrigen()
}

window.editarTipoOrigen = async (id, nombreActual, ordenActual, activoActual) => {
  const nombre = prompt('Nombre:', nombreActual)
  if (nombre === null) return
  const ordenStr = prompt('Orden (número):', ordenActual)
  if (ordenStr === null) return
  const activo = confirm('¿Está activo?')
  const { error } = await sb.from('tipos_origen').update({
    nombre: nombre.trim(),
    orden: parseInt(ordenStr) || 0,
    activo
  }).eq('id', id)
  if (error) { toast('Error: ' + error.message, 'error'); return }
  toast(`Tipo "${nombre}" actualizado ✓`, 'success')
  loadTiposOrigenAdmin()
  loadTiposOrigen()
}

window.eliminarTipoOrigen = async (id, nombre) => {
  if (!confirm(`¿Eliminar el tipo de origen "${nombre}"?\n\nLas partidas existentes con este tipo no se verán afectadas.`)) return
  const { error } = await sb.from('tipos_origen').delete().eq('id', id)
  if (error) { toast('Error: ' + error.message, 'error'); return }
  toast(`Tipo "${nombre}" eliminado`, 'success')
  loadTiposOrigenAdmin()
  loadTiposOrigen()
}

// ── USUARIOS ──
const USR_ROLE_BADGE = { super_admin:'badge-gold', admin:'badge-gold', contador:'badge-blue', aux_contable:'badge-green', compras:'badge-amber', contador_fiscal:'badge-blue', caja:'badge-amber', mecanico:'badge-green' }
const USR_ROLE_LABEL = { super_admin:'Super Admin', admin:'Admin', contador:'Contador', aux_contable:'Aux. Contable', compras:'Compras', contador_fiscal:'Contador Fiscal', caja:'Caja', mecanico:'Mecánico', consulta:'Consulta' }

async function loadUsuarios() {
  const tbody = document.getElementById('tbody-usuarios')
  tbody.innerHTML = '<tr><td colspan="6" style="text-align:center;padding:30px"><div class="spinner"></div></td></tr>'
  const { data, error } = await sb.from('usuarios').select('*, centro_costo:centros_costo(nombre)').order('created_at', { ascending: false })
  if (error) { tbody.innerHTML = `<tr><td colspan="6" style="text-align:center;color:var(--red);padding:30px">${error.message}</td></tr>`; return }
  if (!data?.length) { tbody.innerHTML = '<tr><td colspan="6" style="text-align:center;padding:40px;color:var(--text3)">No hay usuarios registrados</td></tr>'; return }
  window._allUsuarios = data
  document.getElementById('stat-total').textContent = data.length
  document.getElementById('stat-activos').textContent = data.filter(u => u.activo).length
  ensureFiltroUsuarios()
  aplicarFiltroUsuarios()
}
window.loadUsuarios = loadUsuarios

// Inyecta la barra de filtros encima de la tabla (una sola vez)
function ensureFiltroUsuarios() {
  if (document.getElementById('filtro-usuarios')) { llenarRolesFiltro(); return }
  const tbody = document.getElementById('tbody-usuarios')
  const table = tbody && tbody.closest('table')
  if (!table) return
  const bar = document.createElement('div')
  bar.id = 'filtro-usuarios'
  bar.style.cssText = 'display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-bottom:12px'
  const inp = 'background:var(--bg3,#1a1d24);border:1px solid var(--border,#2a2e37);color:var(--text,#e6e6e6);border-radius:8px;padding:8px 10px;font-size:13px'
  bar.innerHTML = `
    <input id="fu-buscar" placeholder="Buscar por nombre o correo…" autocomplete="off" oninput="aplicarFiltroUsuarios()" style="${inp};flex:1;min-width:200px">
    <select id="fu-rol" onchange="aplicarFiltroUsuarios()" style="${inp}"><option value="">Rol: todos</option></select>
    <select id="fu-estado" onchange="aplicarFiltroUsuarios()" style="${inp}">
      <option value="">Estado: todos</option>
      <option value="activo">Activos</option>
      <option value="inactivo">Inactivos</option>
    </select>
    <button class="btn btn-ghost" style="padding:8px 12px;font-size:13px" onclick="limpiarFiltroUsuarios()">Limpiar</button>
    <span id="fu-count" style="color:var(--text3);font-size:12px"></span>`
  table.parentNode.insertBefore(bar, table)
  llenarRolesFiltro()
}
function llenarRolesFiltro() {
  const sel = document.getElementById('fu-rol'); if (!sel) return
  const actual = sel.value
  const roles = [...new Set((window._allUsuarios || []).map(u => u.rol).filter(Boolean))].sort()
  sel.innerHTML = '<option value="">Rol: todos</option>' +
    roles.map(r => `<option value="${r}">${USR_ROLE_LABEL[r] || r}</option>`).join('')
  sel.value = actual
}
window.aplicarFiltroUsuarios = () => {
  const all = window._allUsuarios || []
  const q = (document.getElementById('fu-buscar')?.value || '').trim().toLowerCase()
  const rol = document.getElementById('fu-rol')?.value || ''
  const est = document.getElementById('fu-estado')?.value || ''
  let list = all
  if (q) list = list.filter(u => (u.nombre || '').toLowerCase().includes(q) || (u.email || '').toLowerCase().includes(q))
  if (rol) list = list.filter(u => u.rol === rol)
  if (est) list = list.filter(u => est === 'activo' ? u.activo : !u.activo)
  const c = document.getElementById('fu-count'); if (c) c.textContent = `${list.length} de ${all.length}`
  renderUsuarios(list)
}
window.limpiarFiltroUsuarios = () => {
  const b = document.getElementById('fu-buscar'); if (b) b.value = ''
  const r = document.getElementById('fu-rol'); if (r) r.value = ''
  const e = document.getElementById('fu-estado'); if (e) e.value = ''
  aplicarFiltroUsuarios()
}

function renderUsuarios(list) {
  const tbody = document.getElementById('tbody-usuarios')
  if (!tbody) return
  if (!list.length) {
    tbody.innerHTML = '<tr><td colspan="6" style="text-align:center;padding:30px;color:var(--text3)">Ningún usuario cumple el filtro</td></tr>'
    return
  }
  tbody.innerHTML = list.map(u => `
    <tr style="${!u.activo ? 'opacity:0.5' : ''}">
      <td><div class="cell-name">
        <div class="avatar" style="width:30px;height:30px;font-size:10px">${u.nombre.split(' ').map(w=>w[0]).slice(0,2).join('').toUpperCase()}</div>
        <div>
          <div style="font-weight:500">${u.nombre}</div>
          <div class="mono" style="color:var(--text3)">${u.email}</div>
        </div>
      </div></td>
      <td><span class="badge ${USR_ROLE_BADGE[u.rol]||'badge-amber'}">${USR_ROLE_LABEL[u.rol]||u.rol}</span></td>
      <td>${u.centro_costo?.nombre || '<span style="color:var(--text3)">Todas</span>'}</td>
      <td><span class="badge ${u.activo?'badge-on':'badge-off'}">${u.activo?'Activo':'Inactivo'}</span></td>
      <td class="mono" style="color:var(--text3)">${new Date(u.created_at).toLocaleDateString('es-HN')}</td>
      <td>
        <button class="btn btn-ghost" style="padding:4px 8px;font-size:12px" onclick="editarUsuario('${u.id}')" title="Editar"><svg class=ico aria-hidden=true><use href=#i-edit></use></svg></button>
        <button class="btn btn-ghost" style="padding:4px 8px;font-size:12px" onclick="toggleUsuarioActivo('${u.id}', ${u.activo})" title="${u.activo ? 'Desactivar' : 'Activar'}">${u.activo ? '🚫' : '✅'}</button>
      </td>
    </tr>`).join('')
}

// ── CATÁLOGO DE MÓDULOS (para el panel de permisos por usuario) ──
const MODULOS_CATALOGO = [
  { grupo: 'Principal', items: [
    ['nav-usuarios', 'Usuarios'], ['nav-compras', 'Registrar compra'], ['nav-pendientes', 'Facturas pendientes'],
    ['nav-caja', 'Caja General'], ['nav-caja-chica', 'Caja Chica'], ['nav-cxp', 'Cuentas x Pagar'],
    ['nav-cuentas-cobrar', 'Cuentas x Cobrar'], ['nav-aprobaciones', 'Aprobaciones'], ['nav-vehiculos', 'Vehículos VIN'],
    ['nav-unidades-taxis', 'Unidades Taxis'], ['nav-financiamiento', 'Financiamiento'], ['nav-cierre-recibos', 'Cierre Recibos'],
    ['nav-conciliacion', 'Conciliación Bancaria'], ['nav-conciliacion-puente', 'Conciliación Puente']
  ]},
  { grupo: 'Contabilidad', items: [
    ['nav-catalogo', 'Catálogo de cuentas'], ['nav-partidas', 'Partidas'], ['nav-tipos-origen', 'Tipos de origen'],
    ['nav-proveedores', 'Proveedores'], ['nav-verif-compras', 'Verificar compras'],
    ['nav-contab-empresa', 'Contabilidad por empresa'],
    ['perm-aprobar-partidas', '— Partidas: puede aprobar (Aux. Contable: sus ediciones no vuelven a borrador)'],
    ['perm-borrador-caja', '— Partidas: guardar egresos de Caja General como borrador (sin aprobar)']
  ]},
  { grupo: 'Importaciones', items: [
    ['nav-importar', 'Ventas Alpha'], ['nav-importar-compras', 'Compras Alpha'], ['nav-importar-costos', 'Costos Alpha'], ['nav-importar-trucha', 'Créditos Trucha'],
    ['nav-importar-fact-taxis', 'Facturas Taxis'], ['nav-partidas-taxis', 'Partidas Taxis']
  ]},
  { grupo: 'RRHH', items: [
    ['nav-empleados', 'Empleados'], ['nav-planilla', 'Planilla'], ['nav-prestamos-emp', 'Préstamos'],
    ['nav-asistencia', 'Asistencia'], ['nav-config-planilla', 'Config. planilla'], ['nav-vacaciones', 'Vacaciones'], ['nav-comisiones-pago', 'Pago de comisiones']
  ]},
  { grupo: 'Reportes', items: [
    ['nav-auxiliar', 'Auxiliar de cuentas'], ['nav-balance-comp', 'Balance comprobación'], ['nav-saldos-cuentas', 'Saldos de cuentas'], ['nav-balance-general', 'Balance general'],
    ['nav-estado-resultados', 'Estado de resultados'], ['nav-cierre-diario', 'Cierre diario'], ['nav-rentabilidad-taxis', 'Rentabilidad Taxis'], ['nav-gastos-huerfanos', 'Gastos huérfanos'], ['nav-actividad', 'Actividad']
  ]},
  { grupo: 'Fiscal', items: [
    ['nav-declaracion-isv', 'Declaración ISV'], ['nav-rangos-ventas', 'Rango de ventas']
  ]},
  { grupo: 'Taxis', items: [
    ['nav-revision-taxis', 'Revisión Taxis (Solicitudes)'],
    ['nav-timers-taxis', 'Timers Taxis (eWeLink)'],
    ['rtx-tab-dash', '— Taxis: Dashboard'],
    ['rtx-tab-mot', '— Taxis: Motoristas'],
    ['rtx-tab-km', '— Taxis: KM recorridos'],
    ['rtx-tab-hist', '— Taxis: Historial'],
    ['rtx-mot-admin', '— Taxis: Administrar motoristas (agregar/editar/PINs)'],
    ['nav-concilia-taxis', 'Conciliación Taxis']
  ]},
  { grupo: 'Yonker', items: [
    ['nav-yonker', 'Yonker (Ventas)'],
    ['yk-tab-imp', '— Yonker: Importar ventas'],
    ['yk-tab-rep', '— Yonker: Reportes'],
    ['yk-tab-dev', '— Yonker: Devoluciones'],
    ['yk-tab-exp', '— Yonker: Explorar'],
    ['yk-tab-cot', '— Yonker: Cotización'],
    ['yk-cot-gestionar', '— Yonker: Cargar/ver cotizaciones']
  ]},
  { grupo: 'Cotizador', items: [
    ['nav-jefe-pista', '🧰 Jefe de Pista'],
    ['nav-cotizador', 'Cotizador (Proformas)'],
    ['nav-mecanico', '🔧 Checklist de inspección (mecánico)'],
    ['nav-ef-ihtt', '🚚 Estado físico IHTT (tablet)'],
    ['nav-precios', '💰 Precios y códigos de comisión'],
    ['nav-checklist-config', '⚙️ Configurar Checklist'],
    ['nav-estados-fisicos', 'Conciliación de Estados Físicos']
  ]},
  { grupo: 'Cafetería', items: [
    ['nav-cafeteria', '☕ Cafetería (inventario y ventas)']
  ]},
  { grupo: 'Prospección', items: [
    ['nav-prospectos', '🏪 Talleres (base de prospectos)']
  ]},
  { grupo: 'Otros', items: [
    ['nav-flujo-efectivo', 'Flujo de efectivo'],
    ['nav-vencimientos', 'Vencimiento de documentos'],
    ['nav-boletas-compra', 'Boletas de compra'],
    ['nav-solicitudes', 'Solicitudes de mejora'],
    ['nav-importar-taxis', 'Importar entregas Taxis']
  ]}
]

// ── RED DE SEGURIDAD CONTRA LA DESINCRONIZACIÓN ──
// La lista de arriba es fija; el sidebar crece. Cada vez que se agrega un nav
// nuevo y se olvida ponerlo acá, ese módulo NO se le puede dar a nadie desde la
// pantalla de usuarios: existe, se ve, pero es imposible de asignar. Ya pasó
// con seis módulos (cafetería, configurar checklist, flujo de efectivo,
// vencimientos, solicitudes e importar taxis).
//
// En vez de confiar en que nadie se olvide, se DESCUBREN del DOM los que
// falten y se agregan solos a "Otros". El sidebar es la fuente de verdad.
function modulosCompletar () {
  const yaListados = new Set()
  for (const g of MODULOS_CATALOGO) for (const [id] of g.items) yaListados.add(id)

  const huerfanos = []
  document.querySelectorAll('.nav-item[id^="nav-"]').forEach(el => {
    if (yaListados.has(el.id)) return
    const txt = (el.textContent || '').trim().replace(/\s+/g, ' ')
    huerfanos.push([el.id, txt || el.id.replace('nav-', '')])
  })
  if (!huerfanos.length) return

  let otros = MODULOS_CATALOGO.find(g => g.grupo === 'Otros')
  if (!otros) { otros = { grupo: 'Otros', items: [] }; MODULOS_CATALOGO.push(otros) }
  for (const h of huerfanos) otros.items.push(h)
  console.warn('[permisos] módulos descubiertos del DOM y agregados a "Otros":', huerfanos.map(h => h[0]))
}

// ── TÉCNICOS ──
// Un usuario con rol 'mecanico' DEBE tener tecnico_id: sin él, el checklist funciona,
// los hallazgos se guardan, y la COMISIÓN NO SE ACREDITA A NADIE. Falla en silencio y
// solo se descubre el día de pago. La base ya lo impide (usuarios_mecanico_necesita_tecnico),
// pero un error de constraint no le explica nada a quien crea el usuario: por eso el
// campo existe acá, visible, y solo cuando hace falta.
let _TECNICOS = []

async function cargarTecnicos () {
  if (_TECNICOS.length) return _TECNICOS
  const { data } = await sb.from('tecnicos_cat').select('id,nombre').order('nombre')
  _TECNICOS = data || []
  return _TECNICOS
}

// Muestra u oculta el campo "Técnico asignado" según el rol elegido.
window.toggleCampoTecnico = async function (rolSelId, wrapId, selId, valorActual) {
  const rol = document.getElementById(rolSelId)?.value
  const wrap = document.getElementById(wrapId)
  const sel = document.getElementById(selId)
  if (!wrap || !sel) return
  const esMec = (rol === 'mecanico')
  wrap.style.display = esMec ? '' : 'none'
  if (!esMec) { sel.value = ''; return }

  const tec = await cargarTecnicos()
  sel.innerHTML = '<option value="">— Elegí el técnico —</option>' +
    tec.map(t => `<option value="${t.id}" ${t.id === valorActual ? 'selected' : ''}>${t.nombre}</option>`).join('')
  if (valorActual) sel.value = valorActual

  // Botón "+ Nuevo" al lado del select: crear un técnico que no existe todavía, sin
  // salir del modal. Va por tecnico_crear() (controlado), no por el viejo alta al vuelo.
  if (!document.getElementById(selId + '-nuevo')) {
    const btn = document.createElement('button')
    btn.id = selId + '-nuevo'
    btn.type = 'button'
    btn.textContent = '+ Nuevo'
    btn.style.cssText = 'margin-left:6px;padding:6px 10px;font-size:12px;background:none;border:1px solid var(--gold,#c8a24a);color:var(--gold,#c8a24a);border-radius:6px;cursor:pointer;white-space:nowrap'
    btn.onclick = () => crearTecnicoNuevo(selId)
    sel.parentNode.insertBefore(btn, sel.nextSibling)
    // que el select y el botón queden en línea
    if (sel.parentNode.style) sel.parentNode.style.display = 'flex', sel.parentNode.style.alignItems = 'center'
    sel.style.flex = '1'
  }
}

// Crear un técnico nuevo desde el modal de usuarios y dejarlo seleccionado.
window.crearTecnicoNuevo = async function (selId) {
  const nombre = prompt('Nombre completo del técnico nuevo:\n(nombre y apellido — ej. "MARIO RODRIGUEZ")')
  if (!nombre || !nombre.trim()) return
  const { data, error } = await sb.rpc('tecnico_crear', { p_nombre: nombre })
  if (error) { window.toast?.(error.message, 'error'); return }
  // Refrescar la lista y seleccionar el nuevo
  _TECNICOS = []                      // invalidar cache
  await cargarTecnicos()
  const sel = document.getElementById(selId)
  if (sel) {
    sel.innerHTML = '<option value="">— Elegí el técnico —</option>' +
      _TECNICOS.map(t => `<option value="${t.id}" ${t.id === data.id ? 'selected' : ''}>${t.nombre}</option>`).join('')
    sel.value = data.id
  }
  window.toast?.(`Técnico «${data.nombre}» creado`, 'success')
}

// Renderiza el panel de checkboxes en el contenedor dado, con los ids marcados
function renderPanelPermisos(containerId, marcados) {
  const cont = document.getElementById(containerId)
  if (!cont) return
  modulosCompletar()   // agrega los navs que falten en el catálogo fijo
  const set = new Set(marcados || [])
  cont.innerHTML = MODULOS_CATALOGO.map(g => `
    <div style="margin-bottom:10px">
      <div style="font-size:11px;font-weight:600;color:var(--gold);text-transform:uppercase;letter-spacing:0.5px;margin-bottom:4px">${g.grupo}</div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:4px 12px">
        ${g.items.map(([id, label]) => `
          <label style="display:flex;align-items:center;gap:6px;cursor:pointer;text-transform:none;font-size:12px;margin:0">
            <input type="checkbox" class="${containerId}-chk" value="${id}" ${set.has(id) ? 'checked' : ''} style="width:auto;margin:0"> ${label}
          </label>`).join('')}
      </div>
    </div>`).join('')
}

// Lee los ids marcados de un panel
function leerPanelPermisos(containerId) {
  return [...document.querySelectorAll('.' + containerId + '-chk:checked')].map(c => c.value)
}

// Premarca el panel según la plantilla del rol elegido
window.aplicarPlantillaRol = (containerId, rol) => {
  const plantilla = (window._permisosPorRol || {})[rol] || []
  renderPanelPermisos(containerId, plantilla)
}

window.openModalUsuario = () => {
  document.getElementById('modal-error').classList.add('hidden')
  ;['nu-nombre','nu-email','nu-pass'].forEach(id => document.getElementById(id).value = '')
  document.getElementById('nu-rol').value = 'compras'
  renderPanelPermisos('nu-permisos', (window._permisosPorRol || {}).compras || [])
  const sp = document.getElementById('nu-solo-partidas'); if (sp) sp.checked = false
  document.getElementById('modal-usuario').classList.add('open')
}

// ── Editar usuario ──
let editingUserId = null
window.editarUsuario = (id) => {
  const u = (window._allUsuarios || []).find(x => x.id === id)
  if (!u) return
  editingUserId = id
  document.getElementById('modal-edit-user-title').textContent = 'Editar: ' + u.nombre
  document.getElementById('eu-nombre').value = u.nombre
  document.getElementById('eu-rol').value = u.rol
  document.getElementById('eu-pass').value = ''
  // El técnico asignado. Si el usuario no es mecánico, el campo queda oculto.
  toggleCampoTecnico('eu-rol', 'eu-tecnico-wrap', 'eu-tecnico', u.tecnico_id)
  document.getElementById('modal-edit-error').classList.add('hidden')
  // Populate centro costo select
  const sel = document.getElementById('eu-empresa')
  const nuSel = document.getElementById('nu-empresa')
  sel.innerHTML = nuSel.innerHTML // copy options from create modal
  sel.value = u.centro_costo_id || ''
  // Panel de permisos: usa los guardados del usuario, o la plantilla del rol si no tiene
  const marcados = (Array.isArray(u.permisos_modulos) && u.permisos_modulos.length)
    ? u.permisos_modulos
    : ((window._permisosPorRol || {})[u.rol] || [])
  renderPanelPermisos('eu-permisos', marcados)
  const sp = document.getElementById('eu-solo-partidas'); if (sp) sp.checked = !!u.solo_sus_partidas
  document.getElementById('modal-editar-usuario').classList.add('open')
}

window.guardarEdicionUsuario = async () => {
  if (!editingUserId) return
  const nombre = document.getElementById('eu-nombre').value.trim()
  const rol = document.getElementById('eu-rol').value
  const centro_costo_id = document.getElementById('eu-empresa').value || null
  const newPass = document.getElementById('eu-pass').value
  const err = document.getElementById('modal-edit-error')
  const permisos_modulos = leerPanelPermisos('eu-permisos')
  const solo_sus_partidas = !!document.getElementById('eu-solo-partidas')?.checked

  if (!nombre) { showError(err, 'El nombre es obligatorio'); return }
  if (rol === 'consulta' && !centro_costo_id) { showError(err, 'Un usuario de Consulta necesita su empresa: es la única contabilidad que va a poder ver.'); return }
  if (newPass && newPass.length < 8) { showError(err, 'La contraseña debe tener al menos 8 caracteres'); return }

  const btn = document.getElementById('btn-guardar-usuario')
  btn.disabled = true; btn.innerHTML = '<span class="spinner"></span>'

  // Update profile in usuarios table
  const tecnico_id_ed = (rol === 'mecanico')
    ? (document.getElementById('eu-tecnico')?.value || null)
    : null
  if (rol === 'mecanico' && !tecnico_id_ed) {
    btn.disabled = false; btn.textContent = 'Guardar cambios'
    showError(err, 'Un mecánico necesita un técnico asignado. Sin eso su comisión no se acredita a nadie.')
    return
  }

  const { error: updErr } = await sb.from('usuarios').update({ nombre, rol, centro_costo_id, permisos_modulos, solo_sus_partidas, tecnico_id: tecnico_id_ed }).eq('id', editingUserId)
  if (updErr) {
    btn.disabled = false; btn.textContent = 'Guardar cambios'
    showError(err, updErr.message); return
  }

  // Update password if provided (requires admin API or auth.admin)
  if (newPass) {
    const user = (window._allUsuarios || []).find(x => x.id === editingUserId)
    if (user?.auth_user_id) {
      // Use Supabase auth admin updateUserById via RPC if available
      const { error: passErr } = await sb.rpc('admin_update_password', {
        target_user_id: user.auth_user_id,
        new_password: newPass
      })
      if (passErr) {
        // Fallback: try direct auth update (only works if current user is the target)
        toast('Perfil actualizado. Para cambiar contraseña, el usuario debe hacerlo desde su sesión.', 'info')
      } else {
        toast('Contraseña actualizada', 'success')
      }
    }
  }

  btn.disabled = false; btn.textContent = 'Guardar cambios'
  closeModal('modal-editar-usuario')
  toast('Usuario actualizado', 'success')
  loadUsuarios()
}

// ── Activar/Desactivar usuario ──
window.toggleUsuarioActivo = async (id, activo) => {
  if (!confirm(activo ? '¿Desactivar este usuario? No podrá iniciar sesión.' : '¿Reactivar este usuario?')) return
  const { error } = await sb.from('usuarios').update({ activo: !activo }).eq('id', id)
  if (error) { toast('Error: ' + error.message, 'error'); return }
  toast(activo ? 'Usuario desactivado' : 'Usuario reactivado', 'success')
  const u = (window._allUsuarios || []).find(x => x.id === id)
  logActividad(activo ? 'usuario_desactivado' : 'usuario_reactivado', 'usuarios',
    `${activo ? 'Desactivó' : 'Reactivó'} a ${u?.nombre || id}`, id)
  loadUsuarios()
}

window.crearUsuario = async () => {
  const nombre = document.getElementById('nu-nombre').value.trim()
  const email = document.getElementById('nu-email').value.trim()
  const pass = document.getElementById('nu-pass').value
  const rol = document.getElementById('nu-rol').value
  const centro_costo_id = document.getElementById('nu-empresa').value || null
  const permisos_modulos = leerPanelPermisos('nu-permisos')
  const solo_sus_partidas = !!document.getElementById('nu-solo-partidas')?.checked
  const err = document.getElementById('modal-error')
  if (!nombre || !email || !pass) { showError(err, 'Completa todos los campos'); return }
  if (rol === 'consulta' && !centro_costo_id) { showError(err, 'Un usuario de Consulta necesita su empresa: es la única contabilidad que va a poder ver.'); return }
  if (pass.length < 8) { showError(err, 'La contraseña debe tener al menos 8 caracteres'); return }
  const btn = document.getElementById('btn-crear-usuario')
  btn.disabled = true; btn.innerHTML = '<span class="spinner"></span>'
  // 1. Guardar sesión actual del admin
  const { data: { session: adminSession } } = await sb.auth.getSession()
  // 2. Crear nuevo usuario en Auth
  const { data: signData, error: signErr } = await sb.auth.signUp({ email, password: pass, options: { data: { nombre } } })
  if (signErr) {
    btn.disabled = false; btn.textContent = 'Crear usuario'
    showError(err, signErr.message); return
  }
  // 3. Restaurar sesión del admin ANTES de insertar el perfil.
  //    signUp puede haber cambiado la sesión al usuario nuevo; si insertáramos
  //    ahora, el INSERT correría como ese usuario y la política RLS (que exige
  //    super_admin) lo rechazaría. Restaurando primero, el INSERT corre como admin.
  if (adminSession) {
    await sb.auth.setSession({
      access_token: adminSession.access_token,
      refresh_token: adminSession.refresh_token
    })
  }
  // 4. Insertar perfil en tabla usuarios (ya como super_admin)
  const tecnico_id = (rol === 'mecanico')
    ? (document.getElementById('nu-tecnico')?.value || null)
    : null
  // Se valida ACÁ además de en la base: la constraint tira un error críptico
  // ("violates check constraint"), y quien crea el usuario merece saber qué falta.
  if (rol === 'mecanico' && !tecnico_id) {
    btn.disabled = false; btn.textContent = 'Crear usuario'
    showError(err, 'Un mecánico necesita un técnico asignado. Sin eso su comisión no se acredita a nadie.')
    return
  }

  const { error: profileErr } = await sb.from('usuarios').insert({
    auth_user_id: signData.user.id, nombre, email, rol, centro_costo_id, activo: true,
    permisos_modulos, solo_sus_partidas, tecnico_id
  })
  if (profileErr) {
    // ⚠️ El auth user YA EXISTE (signUp corrió antes). Si el perfil falla y no lo
    // borramos, queda huérfano: el email queda tomado y el segundo intento tira
    // "User already registered" — un usuario que no puede crearse ni existir.
    // Nos pasó con Alex Estrada el 14/07/2026.
    // No hay borrado de auth desde el cliente (requiere service_role), así que al
    // menos se avisa con la instrucción exacta en vez de dejar el misterio.
    btn.disabled = false; btn.textContent = 'Crear usuario'
    showError(err, profileErr.message +
      ' — ⚠️ El usuario quedó a medias en Auth. Antes de reintentar, borralo desde Supabase → Authentication → Users, o el email va a figurar como ya registrado.')
    return
  }
  btn.disabled = false; btn.textContent = 'Crear usuario'
  closeModal('modal-usuario')
  toast(`Usuario ${nombre} creado correctamente`, 'success')
  loadUsuarios()
  ['nu-nombre','nu-email','nu-pass'].forEach(id => document.getElementById(id).value = '')
}

// ── CENTROS DE COSTO (CRUD) ──
let allCentros = []
let editingCentroId = null

async function loadCentrosCosto() {
  const tbody = document.getElementById('tbody-centros')
  if (!tbody) return
  tbody.innerHTML = '<tr><td colspan="6" style="text-align:center;padding:30px"><div class="spinner"></div></td></tr>'

  const { data, error } = await sb.from('centros_costo').select('*').order('nombre')
  if (error) {
    tbody.innerHTML = `<tr><td colspan="6" style="text-align:center;color:var(--red);padding:30px">${error.message}</td></tr>`
    return
  }

  allCentros = data || []

  // Actualizar stat dinámico
  const elCentros = document.getElementById('stat-centros')
  if (elCentros) elCentros.textContent = allCentros.filter(c => c.activa).length

  if (!allCentros.length) {
    tbody.innerHTML = '<tr><td colspan="6" style="text-align:center;padding:40px;color:var(--text3)">No hay centros registrados</td></tr>'
    return
  }

  const actBadge = (t) => {
    const m = { gravada: ['Gravada', 'var(--green)'], exenta: ['Exenta', 'var(--amber)'], personal: ['Personal', 'var(--red)'], comun: ['Común', 'var(--text2)'] }
    const [lbl, col] = m[t] || m.comun
    return `<span title="Actividad fiscal (ISV)" style="display:inline-block;border:1px solid ${tcol(col,'bd')};color:${tcol(col,'fg')};border-radius:5px;padding:1px 6px;font-size:10px;font-weight:600;margin-left:6px">${lbl}</span>`
  }

  tbody.innerHTML = allCentros.map(c => `
    <tr style="${!c.activa ? 'opacity:0.5' : ''}">
      <td style="font-family:var(--mono);color:var(--gold);font-weight:500">${c.codigo || '—'}</td>
      <td style="font-weight:500">${c.nombre}${c.privado ? ' <span style="color:var(--red);font-size:11px" title="Centro privado — reportes solo Super Admin">🔒</span>' : ''}${actBadge(c.tipo_actividad)}</td>
      <td>${c.es_corporativo ? '<span class="badge badge-amber">Corporativo</span>' : '<span class="badge badge-blue">Operativo</span>'}</td>
      <td><span class="badge ${c.activa ? 'badge-on' : 'badge-off'}">${c.activa ? 'Activo' : 'Inactivo'}</span></td>
      <td class="mono" style="color:var(--text3);font-size:12px">${c.created_at ? new Date(c.created_at).toLocaleDateString('es-HN') : '—'}</td>
      <td style="text-align:center">
        <button onclick="editarCentro('${c.id}')" style="background:none;border:none;cursor:pointer;font-size:13px;padding:4px" title="Editar"><svg class=ico aria-hidden=true><use href=#i-edit></use></svg></button>
        <button onclick="toggleCentro('${c.id}',${c.activa},'${c.nombre.replace(/'/g, "\\'")}')" style="background:none;border:none;cursor:pointer;font-size:13px;padding:4px" title="${c.activa ? 'Desactivar' : 'Activar'}">${c.activa ? '🚫' : '✅'}</button>
      </td>
    </tr>`).join('')
}
window.loadCentrosCosto = loadCentrosCosto

window.openModalCentro = () => {
  editingCentroId = null
  document.getElementById('modal-centro-title').textContent = '🏢 Nuevo centro de costo'
  document.getElementById('btn-guardar-centro').textContent = 'Crear centro'
  document.getElementById('ncc-codigo').value = ''
  document.getElementById('ncc-nombre').value = ''
  document.getElementById('ncc-tipo-actividad').value = 'comun'
  document.getElementById('ncc-corporativo').checked = false
  document.getElementById('ncc-privado').checked = false
  document.getElementById('ncc-codigo').disabled = false
  document.getElementById('modal-centro-error').classList.add('hidden')
  document.getElementById('modal-centro').classList.add('open')
}

window.editarCentro = (id) => {
  const c = allCentros.find(x => x.id === id)
  if (!c) return
  editingCentroId = id
  document.getElementById('modal-centro-title').textContent = '✏️ Editar centro de costo'
  document.getElementById('btn-guardar-centro').textContent = 'Actualizar centro'
  document.getElementById('ncc-codigo').value = c.codigo || ''
  document.getElementById('ncc-nombre').value = c.nombre
  document.getElementById('ncc-tipo-actividad').value = ['gravada','exenta','comun','personal'].includes(c.tipo_actividad) ? c.tipo_actividad : 'comun'
  document.getElementById('ncc-corporativo').checked = c.es_corporativo || false
  document.getElementById('ncc-privado').checked = c.privado || false
  document.getElementById('ncc-codigo').disabled = false
  document.getElementById('modal-centro-error').classList.add('hidden')
  document.getElementById('modal-centro').classList.add('open')
}

window.guardarCentro = async () => {
  const codigo = document.getElementById('ncc-codigo').value.trim().toUpperCase()
  const nombre = document.getElementById('ncc-nombre').value.trim()
  const esCorporativo = document.getElementById('ncc-corporativo').checked
  const esPrivado = document.getElementById('ncc-privado').checked
  const tipoActividad = document.getElementById('ncc-tipo-actividad').value
  const err = document.getElementById('modal-centro-error')

  if (!nombre) { showError(err, 'El nombre es obligatorio'); return }

  const btn = document.getElementById('btn-guardar-centro')
  btn.disabled = true; btn.innerHTML = '<span class="spinner"></span>'

  const payload = {
    codigo: codigo || null,
    nombre,
    es_corporativo: esCorporativo,
    privado: esPrivado,
    tipo_actividad: tipoActividad,
    activa: true
  }

  let error
  if (editingCentroId) {
    const { error: e } = await sb.from('centros_costo').update(payload).eq('id', editingCentroId)
    error = e
  } else {
    const { error: e } = await sb.from('centros_costo').insert(payload)
    error = e
  }

  btn.disabled = false
  btn.textContent = editingCentroId ? 'Actualizar centro' : 'Crear centro'

  if (error) {
    showError(err, error.message)
    return
  }

  closeModal('modal-centro')
  toast(editingCentroId ? 'Centro actualizado ✓' : 'Centro de costo creado ✓', 'success')
  editingCentroId = null
  loadCentrosCosto()
  // Recargar empresas para que los selects se actualicen en toda la app
  await loadEmpresas()
}

window.toggleCentro = async (id, activa, nombre) => {
  const accion = activa ? 'desactivar' : 'activar'
  if (!confirm(`¿${activa ? 'Desactivar' : 'Activar'} el centro "${nombre}"?\n\n${activa ? 'Ya no aparecerá en los selects de operación.' : 'Volverá a aparecer en los selects.'}`)) return

  const { error } = await sb.from('centros_costo').update({ activa: !activa }).eq('id', id)
  if (error) { toast('Error: ' + error.message, 'error'); return }

  toast(`Centro ${accion}do ✓`, 'success')
  loadCentrosCosto()
  await loadEmpresas()
}

// ── COMPRAS FORM ──

// Cache de autocompletado por tipo
let acCache = {}

// Permite a otros módulos (ej. pantalla de Proveedores) invalidar el cache
// para que un valor recién creado aparezca en el autocompletado sin recargar.
window.invalidarAcCache = (tipo) => { if (tipo) delete acCache[tipo]; else acCache = {} }

async function loadAcCache(tipo) {
  if (acCache[tipo]) return acCache[tipo]
  const { data } = await sb.from('autocomplete_valores').select('valor').eq('tipo', tipo).order('valor')
  let valores = (data || []).map(d => d.valor)
  // Para 'proveedor': combinar también con la tabla oficial de proveedores
  // (la pantalla de Proveedores es la fuente nueva). Sin duplicar nombres.
  if (tipo === 'proveedor') {
    const { data: provs } = await sb.from('proveedores').select('nombre').order('nombre').limit(5000)
    const set = new Set(valores.map(v => (v || '').toUpperCase().trim()))
    for (const p of (provs || [])) {
      const n = (p.nombre || '').toUpperCase().trim()
      if (n && !set.has(n)) { valores.push(p.nombre); set.add(n) }
    }
    valores.sort()
  }
  acCache[tipo] = valores
  return acCache[tipo]
}

async function acGuardar(tipo, valor) {
  if (!valor) return
  const v = valor.toUpperCase().trim()
  if (!v) return
  // Agregar al cache local
  if (!acCache[tipo]) acCache[tipo] = []
  if (!acCache[tipo].includes(v)) {
    acCache[tipo].push(v)
    acCache[tipo].sort()
    // Guardar en DB (ignorar error si ya existe)
    await sb.from('autocomplete_valores').insert({ tipo, valor: v }).single()
  }
}

window.acBuscar = async (input, tipo) => {
  const lista = input.parentElement.querySelector('.ac-list')
  const q = (input.value || '').toUpperCase().trim()
  const valores = await loadAcCache(tipo)
  const filtrados = q ? valores.filter(v => v.includes(q)) : valores

  if (!filtrados.length && !q) { lista.classList.add('hidden'); return }

  let html = filtrados.slice(0, 15).map(v =>
    `<div class="ac-item" onmousedown="acSelect(this,'${v.replace(/'/g, "\\'")}')"><b>${v.substring(0, q.length)}</b>${v.substring(q.length)}</div>`
  ).join('')

  if (q && !valores.includes(q)) {
    html += `<div class="ac-item ac-new" onmousedown="acSelect(this,'${q.replace(/'/g, "\\'")}')">+ Agregar "${q}"</div>`
  }

  if (html) { lista.innerHTML = html; lista.classList.remove('hidden') }
  else lista.classList.add('hidden')
}

// Autocompleta el número de factura: si compras escribió solo el correlativo
// (puros dígitos) y el proveedor tiene UN solo prefijo activo, antepone el
// prefijo y rellena el correlativo a 8 dígitos (formato SAR). Si el proveedor
// tiene varios prefijos o ninguno, deja el número como lo escribió (la auxiliar
// lo completará al verificar).
window.completarNumeroFactura = async () => {
  const numInput = document.getElementById('fc-numero')
  const provInput = document.getElementById('fc-proveedor-nombre')
  if (!numInput || !provInput) return
  const raw = (numInput.value || '').trim()
  if (!raw) return
  // Solo actuar si parece un correlativo suelto: únicamente dígitos (sin guiones
  // ni formato). Si ya tiene guiones o letras (S/F), no se toca.
  if (!/^\d+$/.test(raw)) return
  const nombre = (provInput.value || '').toUpperCase().trim()
  if (!nombre) return
  // Buscar el proveedor y sus CAI activos
  const { data: prov } = await sb.from('proveedores').select('id').eq('nombre', nombre).limit(1).maybeSingle()
  if (!prov) return
  const { data: cais } = await sb.from('proveedor_cai')
    .select('prefijo, activo').eq('proveedor_id', prov.id).eq('activo', true)
  const conPrefijo = (cais || []).filter(c => c.prefijo && c.prefijo.trim())
  // Solo autocompletar si hay EXACTAMENTE un prefijo activo (opción A)
  if (conPrefijo.length !== 1) return
  const prefijo = conPrefijo[0].prefijo.trim()
  const correlativo = raw.padStart(8, '0')   // rellenar a 8 dígitos
  numInput.value = `${prefijo}-${correlativo}`
  toast(`Número completado con el prefijo del proveedor`, 'success')
}

window.acSelect = (el, valor) => {
  const wrap = el.closest('.ac-wrap')
  const input = wrap.querySelector('input')
  input.value = valor
  el.closest('.ac-list').classList.add('hidden')
  // If it's a new value (from "+ Agregar"), save it
  if (el.classList.contains('ac-new')) {
    // Detect tipo from input id
    const id = input.id
    let tipo = null
    if (id.includes('proveedor')) tipo = 'proveedor'
    else if (id.includes('quien-pidio')) tipo = 'quien_pidio'
    else if (id.includes('tipo-gasto')) tipo = 'tipo_gasto'
    else if (id.includes('entregado')) tipo = 'entregado_a'
    if (tipo) {
      acGuardar(tipo, valor)
      toast(`"${valor}" agregado ✓`, 'success')
    }
  }
  // Si es el campo proveedor de compras, autollenar y proteger el RTN del proveedor
  if (input.id === 'fc-proveedor-nombre') aplicarRtnProveedor(valor, !el.classList.contains('ac-new'))
}

// Autollena el RTN del proveedor seleccionado (si existe en la tabla). Si el
// proveedor ya tiene RTN, el campo se bloquea para no sobrescribirlo por error.
// Si no tiene RTN (o es nuevo), el campo queda editable para capturarlo.
async function aplicarRtnProveedor(nombre, existente) {
  const rtnInput = document.getElementById('fc-rtn')
  if (!rtnInput) return
  const n = (nombre || '').toUpperCase().trim()
  if (!n) { rtnInput.value = ''; rtnInput.readOnly = false; rtnInput.title = ''; rtnInput.style.opacity = '1'; return }
  const { data } = await sb.from('proveedores').select('rtn').eq('nombre', n).limit(1).maybeSingle()
  if (data && data.rtn) {
    rtnInput.value = data.rtn
    rtnInput.readOnly = true                 // protegido: no se puede sobrescribir
    rtnInput.style.opacity = '0.7'
    rtnInput.title = 'RTN registrado del proveedor (protegido). Para cambiarlo, editá el proveedor en la pantalla Proveedores.'
  } else {
    // Proveedor sin RTN o nuevo: dejar editable para capturarlo
    rtnInput.readOnly = false
    rtnInput.style.opacity = '1'
    rtnInput.title = ''
    if (data && !data.rtn) rtnInput.value = ''   // existe pero sin RTN → vacío para que lo capturen
  }
  fcCargarSucursales(n)   // cargar sucursales/rangos del proveedor (si tiene)
}

// ── Sucursal del proveedor en Registrar compra ──
let _fcCais = []
async function fcCargarSucursales(nombre) {
  const fld = document.getElementById('fc-sucursal-fld')
  const sel = document.getElementById('fc-sucursal')
  const hint = document.getElementById('fc-rango-hint')
  _fcCais = []
  if (hint) hint.innerHTML = ''
  if (sel) sel.innerHTML = '<option value="">— Elegí la sucursal —</option>'
  if (fld) fld.style.display = 'none'
  const n = (nombre || '').toUpperCase().trim()
  if (!n || !sel || !fld) return
  const { data: prov } = await sb.from('proveedores').select('id').eq('nombre', n).limit(1).maybeSingle()
  if (!prov) return
  const { data: cais } = await sb.from('proveedor_cai').select('*').eq('proveedor_id', prov.id).eq('activo', true)
  _fcCais = (cais || []).filter(c => c.rango_desde && c.rango_hasta)
  if (_fcCais.length >= 2) {
    // varias sucursales: pedir elegir
    fld.style.display = ''
    sel.innerHTML = '<option value="">— Elegí la sucursal —</option>' + _fcCais.map(c =>
      `<option value="${c.id}">${(c.sucursal || 'Sucursal')} · ${c.rango_desde}→${c.rango_hasta}</option>`).join('')
  } else {
    fld.style.display = 'none'   // 0 o 1 sucursal: no hace falta elegir
  }
  fcValidarRango()
}
// Devuelve el CAI que aplica ahora (el elegido si hay varias, o el único)
function fcCaiActual() {
  if (_fcCais.length >= 2) {
    const id = document.getElementById('fc-sucursal')?.value
    return _fcCais.find(c => String(c.id) === String(id)) || null
  }
  return _fcCais.length === 1 ? _fcCais[0] : null
}
function fcValidarCai(numero, c) {
  const corr = fiscCorrelativo(numero)
  if (corr == null) return { estado: 'sin', txt: '' }
  const desde = fiscCorrelativo(c.rango_desde), hasta = fiscCorrelativo(c.rango_hasta)
  const enRango = desde != null && hasta != null && corr >= desde && corr <= hasta
  const prefijoOk = !c.prefijo || String(numero).startsWith(c.prefijo)
  const hoy = new Date(new Date().toDateString())
  const vencido = c.fecha_limite && (new Date(c.fecha_limite + 'T00:00:00') < hoy)
  if (!enRango || !prefijoOk) return { estado: 'fuera', txt: `⚠ La factura no cae en el rango de ${c.sucursal || 'esta sucursal'} (${c.rango_desde}→${c.rango_hasta}).` }
  if (vencido) return { estado: 'vencido', txt: `⚠ Cae en el rango pero el CAI venció el ${c.fecha_limite}.` }
  return { estado: 'ok', txt: `✓ En rango de ${c.sucursal || 'la sucursal'} (CAI vigente).` }
}
window.fcValidarRango = () => {
  const hint = document.getElementById('fc-rango-hint')
  if (!hint) return
  const numero = (document.getElementById('fc-numero')?.value || '').trim()
  if (_fcCais.length >= 2 && !document.getElementById('fc-sucursal')?.value) {
    hint.innerHTML = '<span style="color:var(--amber);font-size:12px">Elegí la sucursal para validar el rango.</span>'
    return
  }
  const c = fcCaiActual()
  if (!c || !numero || !/\d/.test(numero)) { hint.innerHTML = ''; return }
  const r = fcValidarCai(numero, c)
  const color = r.estado === 'ok' ? 'var(--green)' : 'var(--amber)'
  hint.innerHTML = r.txt ? `<span style="color:${tcol(color,'fg')};font-size:12px">${r.txt}</span>` : ''
}

window.acCerrar = (input) => {
  const lista = input.parentElement.querySelector('.ac-list')
  if (lista) lista.classList.add('hidden')
  // Forzar mayúsculas al salir
  if (input.value) input.value = input.value.toUpperCase().trim()
  // Si es el proveedor, intentar autollenar/proteger su RTN al salir del campo
  if (input.id === 'fc-proveedor-nombre') aplicarRtnProveedor(input.value, true)
}

function initForm() {
  const today = localDateStr()
  document.getElementById('fc-fecha').value = today
  // Pre-cargar caches de autocompletado
  ;['proveedor', 'quien_pidio', 'entregado_a', 'tipo_gasto'].forEach(t => loadAcCache(t))
  // Imagen: obligatoria para compras, opcional para los demás roles
  const reqLbl = document.getElementById('fc-img-req')
  if (reqLbl) reqLbl.textContent = (currentProfile?.rol === 'compras') ? '· obligatoria' : '· opcional'
  // RTN editable al iniciar
  const rtnInput = document.getElementById('fc-rtn')
  if (rtnInput) { rtnInput.readOnly = false; rtnInput.style.opacity = '1'; rtnInput.title = '' }
}

window.calcISV = () => {
  const sub = parseFloat(document.getElementById('fc-subtotal')?.value) || 0
  const isv = sub * 0.15
  const isvEl = document.getElementById('fc-isv')
  const totalEl = document.getElementById('fc-total')
  if (isvEl) isvEl.value = isv.toFixed(2)
  if (totalEl) totalEl.value = (sub + isv).toFixed(2)
}

window.togglePagoFields = () => {
  const pago = document.getElementById('fc-pago')?.value
  const banco = document.getElementById('field-banco')
  const cheque = document.getElementById('field-cheque')
  if (banco) banco.classList.toggle('hidden', pago === 'contado')
  if (cheque) cheque.classList.toggle('hidden', pago !== 'credito')
}

window.resetForm = () => {
  ;['fc-numero','fc-proveedor-nombre','fc-rtn','fc-quien-pidio','fc-descripcion','fc-monto','fc-tipo-gasto','fc-entregado-a','fc-obs'].forEach(id => {
    const el = document.getElementById(id); if (el) el.value = ''
  })
  const ce = document.getElementById('fc-empresa'); if (ce) ce.value = ''
  document.getElementById('fc-file').value = ''
  document.getElementById('upload-preview').classList.add('hidden')
  document.getElementById('upload-zone').classList.remove('has-file')
  _fcCais = []
  const sf = document.getElementById('fc-sucursal-fld'); if (sf) sf.style.display = 'none'
  const sh = document.getElementById('fc-rango-hint'); if (sh) sh.innerHTML = ''
  const ss = document.getElementById('fc-sucursal'); if (ss) ss.innerHTML = '<option value="">— Elegí la sucursal —</option>'
  initForm()
}

window.previewFoto = (input) => {
  if (!input.files?.[0]) return
  const f = input.files[0]
  document.getElementById('preview-name').textContent = f.name
  document.getElementById('preview-size').textContent = (f.size / 1024).toFixed(0) + ' KB'
  document.getElementById('upload-preview').classList.remove('hidden')
  document.getElementById('upload-zone').classList.add('has-file')
}

// ── ARRASTRAR/SOLTAR Y PEGAR (Ctrl+V) IMÁGENES (factura y partida) ──
function setupCargaImagenes() {
  const esValido = (f) => f && (f.type.startsWith('image/') || f.type === 'application/pdf')
  // Asigna archivos a un <input type=file> (DataTransfer). append=true para no perder los previos.
  const setInputFiles = (input, files, append) => {
    const dt = new DataTransfer()
    if (append && input.files) for (const f of input.files) dt.items.add(f)
    for (const f of files) dt.items.add(f)
    input.files = dt.files
  }
  // Las capturas pegadas vienen sin nombre o como "image.png" → le ponemos uno con extensión
  const nombrarPegado = (file) => {
    if (file.name && file.name !== 'image.png' && file.name.includes('.')) return file
    const ext = (file.type.split('/')[1] || 'png').replace('jpeg', 'jpg')
    return new File([file], `captura_${Date.now()}.${ext}`, { type: file.type })
  }
  const marcar = (el, on) => {
    if (!el) return
    el.style.outline = on ? '2px dashed var(--gold, #f5a623)' : ''
    el.style.outlineOffset = on ? '3px' : ''
  }
  const habilitarDrop = (zone, onFiles) => {
    if (!zone) return
    ;['dragenter', 'dragover'].forEach(ev => zone.addEventListener(ev, e => { e.preventDefault(); e.stopPropagation(); marcar(zone, true) }))
    ;['dragleave', 'dragend'].forEach(ev => zone.addEventListener(ev, e => { e.preventDefault(); e.stopPropagation(); marcar(zone, false) }))
    zone.addEventListener('drop', e => {
      e.preventDefault(); e.stopPropagation(); marcar(zone, false)
      const files = [...(e.dataTransfer?.files || [])].filter(esValido)
      if (files.length) onFiles(files)
    })
  }

  // Factura (compras): una sola imagen + preview
  const inputFc = document.getElementById('fc-file')
  habilitarDrop(document.getElementById('upload-zone'), (files) => {
    setInputFiles(inputFc, [files[0]], false)
    window.previewFoto(inputFc)
  })

  // Partida: adjunto múltiple; zona = toda la tarjeta del encabezado
  const inputPn = document.getElementById('pn-adjunto')
  const statusPn = document.getElementById('pn-adjunto-status')
  const refrescarPn = () => { if (statusPn && inputPn) statusPn.textContent = inputPn.files?.length ? `✓ ${inputPn.files.length} archivo(s) adjunto(s)` : '' }
  habilitarDrop(inputPn ? inputPn.closest('.form-card') : null, (files) => {
    setInputFiles(inputPn, files, true)
    refrescarPn()
    window.toast?.('Adjunto agregado', 'success')
  })
  inputPn?.addEventListener('change', refrescarPn)

  // Pegar (Ctrl+V): enruta al formulario que esté visible
  const visible = (el) => el && el.offsetParent !== null
  document.addEventListener('paste', e => {
    const imgItem = [...(e.clipboardData?.items || [])].find(it => it.type.startsWith('image/'))
    if (!imgItem) return
    // Si el usuario está escribiendo en un campo de texto y hay texto para pegar,
    // dejamos el pegado normal (no secuestramos como imagen).
    const ae = document.activeElement
    const enCampoTexto = ae && (
      ae.tagName === 'TEXTAREA' ||
      (ae.tagName === 'INPUT' && !['file', 'checkbox', 'radio', 'button', 'submit'].includes((ae.type || 'text').toLowerCase())) ||
      ae.isContentEditable
    )
    const hayTexto = !!(e.clipboardData?.getData?.('text/plain') || '').trim()
    if (enCampoTexto && hayTexto) return
    let target = null
    if (visible(document.getElementById('view-compras')) && inputFc) {
      target = { input: inputFc, after: () => window.previewFoto(inputFc), append: false }
    } else if (visible(document.getElementById('view-partida-nueva')) && inputPn) {
      target = { input: inputPn, after: refrescarPn, append: true }
    }
    if (!target) return
    const blob = imgItem.getAsFile()
    if (!blob) return
    e.preventDefault()
    setInputFiles(target.input, [nombrarPegado(blob)], target.append)
    target.after?.()
    window.toast?.('Imagen pegada ✓', 'success')
  })
}

window.guardarCompra = async () => {
  const fecha = document.getElementById('fc-fecha').value
  const numero = document.getElementById('fc-numero').value.trim()
  const proveedorNombre = (document.getElementById('fc-proveedor-nombre').value || '').toUpperCase().trim()
  const quienPidio = (document.getElementById('fc-quien-pidio').value || '').toUpperCase().trim()
  const descripcion = (document.getElementById('fc-descripcion').value || '').toUpperCase().trim()
  const monto = parseFloat(document.getElementById('fc-monto').value) || 0
  const tipoGasto = (document.getElementById('fc-tipo-gasto').value || '').toUpperCase().trim()
  const entregadoA = (document.getElementById('fc-entregado-a').value || '').toUpperCase().trim()
  const formaPago = document.getElementById('fc-pago').value
  const rtn = (document.getElementById('fc-rtn')?.value || '').trim()
  const centroId = document.getElementById('fc-empresa')?.value || ''

  const btn = document.getElementById('btn-guardar-compra')
  if (!fecha) { toast('Ingresa la fecha de la factura', 'error'); return }
  if (!numero) { toast('Ingresa el número de factura', 'error'); return }
  if (!proveedorNombre) { toast('Ingresa el nombre del proveedor', 'error'); return }
  if (!quienPidio) { toast('Ingresa quién pidió la compra', 'error'); return }
  if (!centroId) { toast('Elegí el centro de costo para el cual es el gasto', 'error'); document.getElementById('fc-empresa')?.focus(); return }
  if (!descripcion) { toast('Ingresa la descripción de la compra', 'error'); return }
  if (monto <= 0) { toast('El monto debe ser mayor a 0', 'error'); return }
  if (!tipoGasto) { toast('Ingresa el tipo de gasto', 'error'); return }
  if (!entregadoA) { toast('Ingresa a quién se le entregó', 'error'); return }
  // Si el proveedor tiene varias sucursales (rangos), exigir elegir cuál
  let sucursalElegida = null
  if (_fcCais.length >= 2) {
    const cai = fcCaiActual()
    if (!cai) { toast('Este proveedor tiene varias sucursales. Elegí cuál corresponde a la factura.', 'error'); return }
    sucursalElegida = cai.sucursal || null
  } else if (_fcCais.length === 1) {
    sucursalElegida = _fcCais[0].sucursal || null
  }
  // La imagen es obligatoria solo para el rol 'compras'; los demás roles pueden
  // registrar sin imagen (la auxiliar la adjunta al verificar si hace falta).
  const esRolCompras = currentProfile?.rol === 'compras'
  if (esRolCompras && !document.getElementById('fc-file').files?.[0]) {
    toast('La imagen de la factura es obligatoria para compras', 'error'); return
  }

  // ¿Esta factura ya está en el sistema? La importación de compras Alpha deja cada
  // factura de crédito registrada y contabilizada. El 24/11/2026 la 626441 se
  // importó a las 11:00 y se volvió a registrar a mano a las 11:01: terminó con dos
  // partidas (#8158 y #8162) por la misma compra.
  if (await _avisoFacturaRepetida(numero, null)) return

  btn.disabled = true; btn.innerHTML = '<span class="spinner"></span> Guardando...'

  // Guardar valores nuevos en autocompletado
  await Promise.all([
    acGuardar('proveedor', proveedorNombre),
    acGuardar('quien_pidio', quienPidio),
    acGuardar('entregado_a', entregadoA),
    acGuardar('tipo_gasto', tipoGasto),
  ])

  // Subir foto si existe
  let foto_url = null
  const fileInput = document.getElementById('fc-file')
  if (fileInput.files?.[0]) {
    const file = fileInput.files[0]
    const ext = file.name.split('.').pop()
    const path = `facturas/${Date.now()}.${ext}`
    const { error: uploadErr } = await sb.storage.from('facturas-compras').upload(path, file)
    if (!uploadErr) foto_url = path
  }

  const payload = {
    registrado_por: currentProfile.id,
    numero_factura: numero,
    fecha_factura: fecha,
    tipo_gasto: tipoGasto,
    forma_pago: formaPago,
    subtotal: monto,
    isv: 0,
    total: monto,
    tiene_isv: false,
    foto_url,
    observaciones: document.getElementById('fc-obs').value.trim() || null,
    quien_pidio: quienPidio,
    descripcion_compra: descripcion,
    entregado_a: entregadoA,
    rtn_proveedor: rtn || null,
    sucursal: sucursalElegida,
    centro_costo_id: centroId,
    proveedor_verificado: false,
    estado: 'pendiente'
  }

  // Buscar o crear proveedor. Identificar por RTN si viene; si no, por nombre.
  let provExist = null
  if (rtn) {
    const { data } = await sb.from('proveedores').select('id, rtn').eq('rtn', rtn).limit(1).maybeSingle()
    provExist = data
  }
  if (!provExist) {
    const { data } = await sb.from('proveedores').select('id, rtn').eq('nombre', proveedorNombre).limit(1).maybeSingle()
    provExist = data
  }
  if (provExist) {
    payload.proveedor_id = provExist.id
    // Si el proveedor no tenía RTN y ahora lo capturamos, completarlo
    if (rtn && !provExist.rtn) await sb.from('proveedores').update({ rtn }).eq('id', provExist.id)
  } else {
    const { data: newProv } = await sb.from('proveedores').insert({ nombre: proveedorNombre, rtn: rtn || null }).select('id').single()
    if (newProv) payload.proveedor_id = newProv.id
  }

  const { error } = await sb.from('facturas_compras').insert(payload)
  btn.disabled = false; btn.textContent = 'Enviar solicitud →'
  if (error) { toast('Error al guardar: ' + error.message, 'error'); return }
  toast('Solicitud enviada a contabilidad ✓', 'success')
  logActividad('compra_registrada', 'compras', `${descripcion} · L. ${monto}`, null)
  resetForm()
  setTimeout(() => showView('pendientes', 'Facturas pendientes'), 1000)
}

// ── PENDIENTES ──
let pendientesData = []
let pendientesPartidaMap = {}   // factura.id -> { nums:[numero_partida,...], anulada:bool }

async function loadPendientes() {
  const container = document.getElementById('lista-pendientes')
  container.innerHTML = '<div style="text-align:center;padding:40px;color:var(--text3)"><div class="spinner"></div></div>'
  // Antes era un solo select de las 500 más recientes: una factura pendiente más
  // vieja que eso desaparecía de la lista aunque nadie le hubiera hecho partida
  // (JAAR 35900 y 35912, de noviembre, el 9/12/2026). Ahora: TODAS las que esperan
  // algo (sin procesar, o procesadas sin documento recibido) + las 500 más recientes.
  const SEL_PEND = '*, centro_costo:centros_costo(nombre), proveedor:proveedores(nombre), registrado:usuarios!registrado_por(nombre)'
  const soloMias = q => currentProfile.rol === 'compras' ? q.eq('registrado_por', currentProfile.id) : q
  let data
  try {
    const [abiertas, recientes] = await Promise.all([
      _fetchAllPag(() => soloMias(sb.from('facturas_compras').select(SEL_PEND)
        .or('estado.neq.procesada,recibida.eq.false')
        .order('created_at', { ascending: false }).order('id', { ascending: false }))),
      (async () => {
        const { data: d, error: e } = await soloMias(sb.from('facturas_compras').select(SEL_PEND)
          .order('created_at', { ascending: false }).limit(500))
        if (e) throw e
        return d || []
      })()
    ])
    const vistos = new Set()
    data = [...abiertas, ...recientes]
      .filter(f => !vistos.has(f.id) && vistos.add(f.id))
      .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')))
  } catch (error) {
    container.innerHTML = `<div class="empty-state"><div class="empty-icon">⚠️</div><div class="empty-text">${error.message}</div></div>`; return
  }
  pendientesData = data || []
  _pendBuscadoEnBase = new Set()
  // Rango por defecto: el último mes (mismo día del mes pasado → hoy).
  // Solo la primera vez: si ya eligieron fechas o las quitaron con ✕, se respeta.
  const elDesde = document.getElementById('pend-desde'), elHasta = document.getElementById('pend-hasta')
  if (elDesde && elHasta && !elDesde.dataset.ini) {
    elDesde.dataset.ini = '1'
    const loc = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    const hoy = new Date(), atras = new Date(hoy.getFullYear(), hoy.getMonth() - 1, hoy.getDate())
    if (atras.getDate() !== hoy.getDate()) atras.setDate(0)   // 31/03 → 28/02, no 03/03
    if (!elDesde.value && !elHasta.value) { elDesde.value = loc(atras); elHasta.value = loc(hoy) }
  }
  llenarUsuariosPendientes()
  // Quién recibió el documento: se busca aparte (por id) para no depender de una relación en la consulta
  try {
    const rids = [...new Set(pendientesData.map(f => f.recibida_por).filter(Boolean))]
    if (rids.length) {
      const { data: us } = await sb.from('usuarios').select('id, nombre').in('id', rids)
      const nom = Object.fromEntries((us || []).map(u => [u.id, u.nombre]))
      pendientesData.forEach(f => { if (f.recibida_por) f._recibidaNombre = nom[f.recibida_por] || '' })
    }
  } catch (e) { /* sin nombres: la lista sale igual */ }
  // Factura -> partida. Lo correcto es el vínculo guardado (partida_id), que se
  // escribe al crear la partida. Para las facturas viejas que no lo traen se
  // cruza por el texto del documento, y ahí hay que medir: una sola partida es
  // una respuesta; dos o tres se muestran pero marcadas "sin confirmar", porque
  // a veces son el duplicado que uno anda buscando; de cuatro para arriba no se
  // muestra nada. Hay cientos de partidas guardadas con frases genéricas
  // ("COMPROBANTE DE EGRESO" y parecidas) en numero_documento: listar 128 no
  // informa, estorba.
  try {
    pendientesPartidaMap = {}
    const procesadas = pendientesData.filter(f => f.estado === 'procesada')

    const ids = [...new Set(procesadas.map(f => f.partida_id).filter(Boolean))]
    const porId = {}
    for (let i = 0; i < ids.length; i += 200) {
      const { data: ps } = await sb.from('partidas_contables').select('id, numero_partida, estado, total, numero_documento').in('id', ids.slice(i, i + 200))
      ;(ps || []).forEach(p => { porId[p.id] = p })
    }

    const docs = [...new Set(procesadas.filter(f => !f.partida_id && f.numero_factura).map(f => String(f.numero_factura).trim().toUpperCase()))]
    const porDoc = {}
    for (let i = 0; i < docs.length; i += 200) {
      const { data: parts } = await sb.from('partidas_contables').select('id, numero_partida, numero_documento, total, estado').in('numero_documento', docs.slice(i, i + 200))
      ;(parts || []).forEach(p => { const k = String(p.numero_documento || '').trim().toUpperCase(); if (k && p.numero_partida) (porDoc[k] = porDoc[k] || []).push(p) })
    }

    const ligadasAOtra = new Set(pendientesData.map(f => f.partida_id).filter(Boolean))
    procesadas.forEach(f => {
      const p = f.partida_id ? porId[f.partida_id] : null
      if (p?.numero_partida) { pendientesPartidaMap[f.id] = { nums: [p.numero_partida], ids: [p.id], total: p.total, anulada: p.estado === 'anulada', dudoso: false, doc: p.numero_documento }; return }
      // Una partida que ya está ligada (partida_id) a otra factura es de esa otra, no de esta:
      // si no, el duplicado anulado de una factura importada se tapa con la partida viva de la otra
      // y la fila sigue pidiendo documento.
      const hitTodas = (porDoc[String(f.numero_factura || '').trim().toUpperCase()] || []).filter(x => !ligadasAOtra.has(x.id))
      // Las anuladas no cuentan como la partida de la factura; si solo hay anuladas, se muestra así
      const vivas = hitTodas.filter(x => x.estado !== 'anulada')
      const hit = vivas.length ? vivas : hitTodas
      const soloAnuladas = !vivas.length && hitTodas.length > 0
      // Si hay vivas y también anuladas con el mismo documento, se dice cuál se anuló:
      // así queda a la vista que el duplicado ya se corrigió.
      const anuladasNums = vivas.length ? hitTodas.filter(x => x.estado === 'anulada').map(x => x.numero_partida) : []
      if (hit.length && hit.length <= 3) pendientesPartidaMap[f.id] = { nums: hit.map(x => x.numero_partida), ids: hit.map(x => x.id), total: hit.length === 1 ? hit[0].total : null, anulada: soloAnuladas, dudoso: hit.length > 1 && !soloAnuladas, anuladasNums: anuladasNums.slice(0, 3) }
    })
  } catch (e) { pendientesPartidaMap = {} }
  filtrarPendientes()
}

// Pendiente de documento: solo las compras a crédito que entraron por la importación del
// libro de compras ([IMP-COMPRA]): se contabilizaron sin tener el papel en mano. Las que
// registra Compras en la pantalla ya traen el documento, aunque la columna recibida quede en false.
// Con la partida anulada ya no espera documento: la compra quedó sin contabilizar.
const esPendDocumento = f => f.estado === 'procesada' && f.recibida === false && (f.observaciones || '').includes('[IMP-COMPRA]') && !pendientesPartidaMap[f.id]?.anulada

// Filtro por quién subió la factura. Las opciones salen de lo que hay en la lista,
// con cuántas tiene cada uno; la elegida se conserva al recargar. Compras solo ve
// las suyas, así que a ese rol no se le muestra.
function llenarUsuariosPendientes() {
  const sel = document.getElementById('pend-usuario')
  if (!sel) return
  if (currentProfile?.rol === 'compras') { sel.style.display = 'none'; sel.value = ''; return }
  sel.style.display = ''
  const previo = sel.value
  const usuarios = new Map()
  for (const f of pendientesData) {
    const id = f.registrado_por || ''
    const u = usuarios.get(id) || { nombre: f.registrado?.nombre || (id ? 'Usuario sin nombre' : 'Sin usuario (importadas)'), n: 0 }
    u.n++
    usuarios.set(id, u)
  }
  const ops = [...usuarios].sort((a, b) => a[1].nombre.localeCompare(b[1].nombre, 'es'))
  sel.innerHTML = '<option value="">Todos los usuarios</option>' +
    ops.map(([id, u]) => `<option value="${id || '__sin__'}">${escAttr(u.nombre)} (${u.n})</option>`).join('')
  if ([...sel.options].some(o => o.value === previo)) sel.value = previo
}

// La lista trae todo lo abierto + las 500 más recientes. Una factura procesada más
// vieja (ALLAS 0013198, de agosto) no estaba cargada y el buscador no la hallaba.
// Al escribir 3+ caracteres se pregunta también a la base y lo que llegue se suma.
let _pendBuscadoEnBase = new Set()
let _pendBuscarTimer = null
const _PEND_SEL = '*, centro_costo:centros_costo(nombre), proveedor:proveedores(nombre), registrado:usuarios!registrado_por(nombre)'

// Trae de la base lo que pida build() y lo suma a la lista (una vez por clave).
function _pendTraerDeBase (clave, build) {
  if (_pendBuscadoEnBase.has(clave)) return
  clearTimeout(_pendBuscarTimer)
  _pendBuscarTimer = setTimeout(async () => {
    _pendBuscadoEnBase.add(clave)
    try {
      const mio = q => currentProfile.rol === 'compras' ? q.eq('registrado_por', currentProfile.id) : q
      const data = await _fetchAllPag(() => mio(build(sb.from('facturas_compras').select(_PEND_SEL))).order('created_at', { ascending: false }).order('id', { ascending: false }))
      const ya = new Set(pendientesData.map(f => f.id))
      const nuevas = (data || []).filter(f => !ya.has(f.id))
      if (!nuevas.length) return
      // Partida ligada de las que llegan (las viejas sin vínculo quedan sin número)
      const ids = [...new Set(nuevas.map(f => f.partida_id).filter(Boolean))]
      for (let i = 0; i < ids.length; i += 200) {
        const { data: ps } = await sb.from('partidas_contables').select('id, numero_partida, estado, total, numero_documento').in('id', ids.slice(i, i + 200))
        const porId = Object.fromEntries((ps || []).map(p => [p.id, p]))
        nuevas.forEach(f => {
          const p = f.partida_id ? porId[f.partida_id] : null
          if (p?.numero_partida) pendientesPartidaMap[f.id] = { nums: [p.numero_partida], ids: [p.id], total: p.total, anulada: p.estado === 'anulada', dudoso: false, doc: p.numero_documento }
        })
      }
      const rids = [...new Set(nuevas.map(f => f.recibida_por).filter(Boolean))]
      if (rids.length) {
        const { data: us } = await sb.from('usuarios').select('id, nombre').in('id', rids)
        const nom = Object.fromEntries((us || []).map(u => [u.id, u.nombre]))
        nuevas.forEach(f => { if (f.recibida_por) f._recibidaNombre = nom[f.recibida_por] || '' })
      }
      pendientesData = pendientesData.concat(nuevas)
        .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')))
      filtrarPendientes()
    } catch (e) { _pendBuscadoEnBase.delete(clave); console.error('[pendientes base]', e) }
  }, 400)
}

// La lista trae todo lo abierto + las 500 más recientes. Una factura procesada más
// vieja (ALLAS 0013198, de agosto) no estaba cargada y el buscador no la hallaba.
// Al escribir 3+ caracteres se pregunta también a la base.
function _pendBuscarEnBase (texto) {
  const t = String(texto || '').trim()
  if (t.length < 3) return
  const pat = '%' + t.replace(/[%_,()]/g, ' ').trim() + '%'
  _pendTraerDeBase('txt:' + t, q => q.or(`numero_factura.ilike.${pat},observaciones.ilike.${pat},descripcion_compra.ilike.${pat}`).limit(300))
}

// Fecha de la factura (si no tiene, la del registro)
const _pendFecha = f => String(f.fecha_factura || f.created_at || '').slice(0, 10)

window.filtrarPendientes = () => {
  const buscar = (document.getElementById('pend-buscar')?.value || '').toLowerCase().trim()
  const estadoFiltro = document.getElementById('pend-estado')?.value || 'todos'
  const usuarioFiltro = document.getElementById('pend-usuario')?.value || ''
  const fDesde = document.getElementById('pend-desde')?.value || ''
  const fHasta = document.getElementById('pend-hasta')?.value || ''
  const container = document.getElementById('lista-pendientes')

  let filtered = pendientesData
  if (usuarioFiltro) {
    filtered = filtered.filter(f => usuarioFiltro === '__sin__' ? !f.registrado_por : f.registrado_por === usuarioFiltro)
  }
  if (estadoFiltro === 'pend_documento') {
    filtered = filtered.filter(esPendDocumento)
  } else if (estadoFiltro !== 'todos') {
    filtered = filtered.filter(f => f.estado === estadoFiltro)
  }
  if (buscar) {
    filtered = filtered.filter(f =>
      (f.numero_factura || '').toLowerCase().includes(buscar) ||
      (f.proveedor?.nombre || '').toLowerCase().includes(buscar) ||
      (f.observaciones || '').toLowerCase().includes(buscar) ||
      (f.centro_costo?.nombre || '').toLowerCase().includes(buscar) ||
      (pendientesPartidaMap[f.id]?.doc || '').toLowerCase().includes(buscar)
    )
    _pendBuscarEnBase(buscar)
  }
  if (fDesde || fHasta) {
    filtered = filtered.filter(f => { const d = _pendFecha(f); return (!fDesde || d >= fDesde) && (!fHasta || d <= fHasta) })
    // Las procesadas viejas de ese rango no vienen cargadas: se piden a la base
    _pendTraerDeBase('fecha:' + fDesde + '|' + fHasta, q => {
      if (fDesde) q = q.gte('fecha_factura', fDesde)
      if (fHasta) q = q.lte('fecha_factura', fHasta)
      return q
    })
  }

  const pendPartida =pendientesData.filter(f => f.estado === 'pendiente').length
  const pendDocumento = pendientesData.filter(esPendDocumento).length
  const totalPend = pendPartida + pendDocumento
  const badge = document.getElementById('badge-pendientes')
  if (totalPend > 0) { badge.classList.remove('hidden'); badge.textContent = totalPend }
  else badge.classList.add('hidden')

  if (!filtered.length) {
    container.innerHTML = '<div class="empty-state"><div class="empty-icon">📭</div><div class="empty-text">No hay facturas que coincidan</div><div class="empty-sub">Intenta con otro término de búsqueda</div></div>'
    return
  }

  const tipoLabel = { repuestos:'Repuestos/Mat.', servicios:'Servicios', combustible:'Combustible', mantenimiento:'Mant. Vehículo', admin:'Administrativo', otro:'Otro' }
  container.innerHTML = '<div class="pending-list">' + filtered.map(f => {
    const esImportada = (f.observaciones || '').includes('[IMP-COMPRA]')
    const esContable = ['super_admin', 'contador', 'aux_contable'].includes(currentProfile?.rol)
    const clickablePartida = (esImportada && f.estado === 'pendiente') || (esContable && f.estado === 'pendiente')
    const clickAction = esContable && f.estado === 'pendiente' && !esImportada
      ? `abrirRevisarFactura('${f.id}')`
      : esImportada && f.estado === 'pendiente'
        ? `crearPartidaDesdeFactura('${f.id}')`
        : `abrirRevisarFactura('${f.id}')`
    const pendienteDoc = esPendDocumento(f)

    // Determinar estado visual
    let statusLabel, statusClass
    if (f.estado === 'pendiente') { statusLabel = 'Pendiente partida'; statusClass = 'pendiente' }
    else if (f.estado === 'procesada' && pendientesPartidaMap[f.id]?.anulada) { statusLabel = 'Partida anulada'; statusClass = 'rechazada' }
    else if (pendienteDoc) { statusLabel = 'Pend. documento'; statusClass = 'pendiente' }
    else if (f.estado === 'procesada' && f.recibida) { statusLabel = 'Recibida ✓'; statusClass = 'procesada' }
    else if (f.estado === 'procesada') { statusLabel = 'Procesada'; statusClass = 'procesada' }
    else { statusLabel = f.estado; statusClass = f.estado }

    // Extraer proveedor de observaciones para las importadas sin proveedor
    let provNombre = f.proveedor?.nombre || ''
    if (!provNombre && esImportada) {
      const obs = f.observaciones || ''
      const m = obs.match(/\[IMP-COMPRA\]\s*(.+?)\s*·/)
      if (m) provNombre = m[1]
    }

    const pm = pendientesPartidaMap[f.id]
    const pmColor = pm?.anulada ? 'red' : pm?.dudoso ? 'amber' : 'gold'
    const pmNota = (pm?.anulada ? ' (anulada)' : pm?.dudoso ? ' (sin confirmar · mismo documento)' : '')
      + (pm?.anuladasNums?.length ? `</b> · <b style="color:var(--red)">#${pm.anuladasNums.join(', #')} anulada${pm.anuladasNums.length > 1 ? 's' : ''} (duplicado)` : '')
    // La partida quedó con un número de documento distinto al que registró compras.
    // Pasa de dos maneras: el proveedor repuso la factura (anulada y reemitida con otro
    // número), o compras tecleó un número corto o equivocado y contabilidad lo corrigió.
    // En ambos casos manda el de la partida: es el que está en el libro de compras y en
    // la declaración. Sin decirlo, la fila se lee como si el gasto no estuviera
    // registrado y alguien termina registrándolo otra vez.
    const pmDocNuevo = pm?.doc && String(pm.doc).trim().toUpperCase() !== String(f.numero_factura || '').trim().toUpperCase()
      ? String(pm.doc).trim() : ''
    const partidaTxt = pm
      ? ` · <b style="color:var(--${pmColor})">Partida #${pm.nums.join(', #')}${pmNota}</b>${pmDocNuevo ? ` · <span style="color:var(--amber)" title="El número de la izquierda es el que registró compras. Este es el que quedó en la contabilidad y en el libro de compras, y es el que manda. Suele ser porque el proveedor repuso la factura, o porque compras la registró con el número incompleto.">contabilizada con doc. ${escAttr(pmDocNuevo)}</span>` : ''}`
      : ''

    return `
    <div class="pending-item ${statusClass}" ${clickablePartida ? `onclick="${clickAction}" style="cursor:pointer"` : ''}>
      <div class="pi-left">
        <div class="pi-dot ${statusClass}"></div>
        <div>
          <div class="pi-info">${provNombre || 'Sin proveedor'} · Fact. ${f.numero_factura}${f.descripcion_compra ? ' · ' + f.descripcion_compra : ''}${f.centro_costo?.nombre ? ' · ' + f.centro_costo.nombre : ''}</div>
          <div class="pi-meta">${new Date(f.created_at).toLocaleDateString('es-HN')} ${new Date(f.created_at).toLocaleTimeString('es-HN',{hour:'2-digit',minute:'2-digit'})} · ${f.registrado?.nombre || ''}${f.quien_pidio ? ' · Pidió: ' + f.quien_pidio : ''} · ${tipoLabel[f.tipo_gasto]||f.tipo_gasto} · ${f.forma_pago}${f.entregado_a ? ' · Entregado a: ' + f.entregado_a : ''}${partidaTxt}${f.recibida && (f._recibidaNombre || f.recibida_at) ? ` · <span style="color:var(--green)">Recibida${f._recibidaNombre ? ' por ' + escAttr(f._recibidaNombre) : ''}${f.recibida_at ? ' el ' + new Date(f.recibida_at).toLocaleDateString('es-HN') + ' ' + new Date(f.recibida_at).toLocaleTimeString('es-HN', { hour: '2-digit', minute: '2-digit' }) : ''}</span>` : ''}</div>
        </div>
      </div>
      <div class="pi-right" style="display:flex;align-items:center;gap:12px">
        <button class="btn btn-ghost" onclick="event.stopPropagation();verFormularioFactura('${f.id}')" style="padding:5px 10px;font-size:11px" title="Ver el formulario tal como se llenó al registrar la compra, con la imagen">👁 Ver</button>
        ${esContable && pm && !pm.anulada && !pm.dudoso && pm.ids?.[0] ? `<button class="btn btn-ghost" onclick="event.stopPropagation();editarPartida('${pm.ids[0]}')" style="padding:5px 12px;font-size:11px" title="Corregir la partida #${pm.nums[0]} de esta factura (montos, ISV, número, cuentas). El libro de compras se actualiza al guardar.">✎ Editar</button>` : ''}
        ${pendienteDoc ? `<button class="btn btn-ghost" onclick="event.stopPropagation();marcarRecibida('${f.id}')" style="padding:5px 12px;font-size:11px;color:var(--green);border-color:var(--green)">✓ Recibida</button>` : ''}
        ${(currentProfile?.rol === 'super_admin' && f.estado === 'pendiente') ? `<button class="btn btn-ghost" onclick="event.stopPropagation();eliminarFactura('${f.id}')" style="padding:5px 10px;font-size:11px;color:var(--red);border-color:var(--red)" title="Eliminar factura (re-ingresar por compras)"><svg class=ico aria-hidden=true><use href=#i-trash></use></svg> Eliminar</button>` : ''}
        <div>
          ${(() => {
            // Con partida: manda lo contabilizado (se corrige ahí al recibir el documento); lo registrado en compras queda de referencia
            const fmtM = v => parseFloat(v).toLocaleString('es-HN', { minimumFractionDigits: 2 })
            const usaPartida = pm && !pm.anulada && !pm.dudoso && pm.total != null
            const monto = usaPartida ? pm.total : f.total
            const distinto = usaPartida && Math.abs(parseFloat(pm.total) - parseFloat(f.total)) >= 0.005
            return `<div class="pi-amount">L. ${fmtM(monto)}</div>${distinto ? `<div style="font-size:10px;color:var(--text3)" title="Monto con que se registró la factura en compras">registrada L. ${fmtM(f.total)}</div>` : ''}`
          })()}
          <div class="pi-status ${statusClass}">${statusLabel}</div>
        </div>
      </div>
    </div>`
  }).join('') + '</div>'
}

// Formulario de "Registrar compra" tal como se llenó (solo lectura), con la imagen adjunta
window.verFormularioFactura = async (facturaId) => {
  const f = pendientesData.find(x => x.id === facturaId)
  if (!f) return
  const e = (v) => escAttr(v == null || v === '' ? '—' : String(v))
  const fmtM = (v) => (parseFloat(v) || 0).toLocaleString('es-HN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  const fh = (v) => v ? new Date(v).toLocaleString('es-HN', { dateStyle: 'short', timeStyle: 'short' }) : '—'
  const tipoLabel = { repuestos: 'Repuestos/Mat.', servicios: 'Servicios', combustible: 'Combustible', mantenimiento: 'Mant. Vehículo', admin: 'Administrativo', otro: 'Otro' }
  const pagoLabel = { contado: 'Contado (efectivo)', credito: 'Crédito', tarjeta: 'Tarjeta' }
  let prov = f.proveedor?.nombre || ''
  if (!prov) { const m = (f.observaciones || '').match(/\[IMP-COMPRA\]\s*(.+?)\s*·/); if (m) prov = m[1] }
  const pm = pendientesPartidaMap[f.id]
  const campo = (lbl, val, ancho) => `<div style="${ancho ? 'grid-column:1/-1;' : ''}"><div style="font-size:10.5px;color:var(--text3);text-transform:uppercase;letter-spacing:.04em">${lbl}</div><div style="font-size:13.5px;padding:3px 0 2px;border-bottom:1px solid var(--border);white-space:pre-wrap">${val}</div></div>`
  const ov = document.createElement('div')
  ov.className = 'modal-overlay open'
  ov.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.6);z-index:9999;display:flex;align-items:center;justify-content:center;padding:16px'
  ov.onclick = (ev) => { if (ev.target === ov) ov.remove() }
  ov.innerHTML = `<div style="background:var(--bg2);border:1px solid var(--border);border-radius:var(--radius);max-width:760px;width:100%;max-height:92vh;overflow:auto;padding:20px">
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px">
      <div style="font-size:16px;font-weight:700">🧾 Formulario de la compra</div>
      <button class="btn btn-ghost" style="padding:4px 10px" onclick="this.closest('.modal-overlay').remove()">✕</button>
    </div>
    <div style="font-weight:600;font-size:12px;color:var(--gold);margin-bottom:6px">DATOS DEL ENTREGADOR</div>
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px 16px;margin-bottom:16px">
      ${campo('Proveedor / razón social', e(prov))}
      ${campo('RTN del proveedor', e(f.rtn_proveedor))}
      ${campo('¿Quién pidió la compra?', e(f.quien_pidio))}
      ${campo('Sucursal / centro', e(f.centro_costo?.nombre || f.sucursal))}
      ${campo('Descripción de la compra', e(f.descripcion_compra), true)}
    </div>
    <div style="font-weight:600;font-size:12px;color:var(--gold);margin-bottom:6px">FACTURA</div>
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px 16px;margin-bottom:16px">
      ${campo('Fecha factura', e(f.fecha_factura))}
      ${campo('N° de factura', e(f.numero_factura))}
      ${campo('Monto (L.)', 'L. ' + fmtM(f.total) + (parseFloat(f.isv) ? ` <span style="color:var(--text3);font-size:12px">(subtotal ${fmtM(f.subtotal)} · ISV ${fmtM(f.isv)})</span>` : ''))}
      ${campo('Tipo de gasto', e(tipoLabel[f.tipo_gasto] || f.tipo_gasto))}
      ${campo('Forma de pago', e(pagoLabel[f.forma_pago] || f.forma_pago))}
      ${campo('¿A quién se le entregó?', e(f.entregado_a))}
      ${campo('Observaciones', e(f.observaciones), true)}
    </div>
    <div style="font-weight:600;font-size:12px;color:var(--gold);margin-bottom:6px">REGISTRO</div>
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px 16px;margin-bottom:16px">
      ${campo('Registrado por', e(f.registrado?.nombre))}
      ${campo('Fecha de registro', fh(f.created_at))}
      ${campo('Estado', e(f.estado) + (f.recibida ? ' · documento recibido' + (f._recibidaNombre ? ' por ' + escAttr(f._recibidaNombre) : '') : ''))}
      ${campo('Partida', pm ? '#' + pm.nums.join(', #') + (pm.anulada ? ' (anulada)' : '') : '—')}
    </div>
    <div style="font-weight:600;font-size:12px;color:var(--gold);margin-bottom:6px">IMAGEN DE FACTURA</div>
    <div id="vf-img" style="text-align:center;padding:16px;color:var(--text3);background:var(--bg3);border-radius:var(--radius)">${f.foto_url ? 'Cargando imagen…' : 'Sin imagen adjunta'}</div>
  </div>`
  document.body.appendChild(ov)
  if (f.foto_url) {
    const box = ov.querySelector('#vf-img')
    const paths = String(f.foto_url).split(',').map(p => p.trim()).filter(Boolean)
    const htmls = []
    for (const p of paths) {
      const { data } = await sb.storage.from('facturas-compras').createSignedUrl(p, 3600)
      const u = data?.signedUrl
      if (!u) continue
      htmls.push(/\.pdf(\?|$)/i.test(p)
        ? `<a href="${u}" target="_blank" class="btn btn-ghost">📄 Abrir PDF</a>`
        : `<img src="${u}" style="max-width:100%;max-height:520px;border-radius:var(--radius);cursor:pointer" onclick="window.open('${u}','_blank')" title="Clic para abrir en otra pestaña">`)
    }
    box.innerHTML = htmls.length ? htmls.join('<br>') : 'No se pudo abrir la imagen'
  }
}

window.marcarRecibida = async (facturaId) => {
  const { error } = await sb.from('facturas_compras').update({
    recibida: true,
    recibida_por: currentProfile.id,
    recibida_at: new Date().toISOString(),
  }).eq('id', facturaId)
  if (error) { toast('Error: ' + error.message, 'error'); return }
  toast('Documento marcado como recibido ✓', 'success')
  // Actualizar datos locales y refiltrar
  const f = pendientesData.find(x => x.id === facturaId)
  if (f) { f.recibida = true; f.recibida_por = currentProfile.id; f.recibida_at = new Date().toISOString(); f._recibidaNombre = currentProfile.nombre }
  window.logActividad?.('factura_recibida', 'compras', `Documento recibido: ${f?.proveedor?.nombre || ''} · Fact. ${f?.numero_factura || ''}`, facturaId)
  filtrarPendientes()
}

window.eliminarFactura = async (facturaId) => {
  const f = pendientesData.find(x => x.id === facturaId)
  let prov = f?.proveedor?.nombre || ''
  if (!prov && f) {
    const m = (f.observaciones || '').match(/\[IMP-COMPRA\]\s*(.+?)\s*·/)
    if (m) prov = m[1]
  }
  const desc = f ? `${prov || 'Sin proveedor'} · Fact. ${f.numero_factura || '(sin número)'} · L. ${parseFloat(f.total).toLocaleString('es-HN', {minimumFractionDigits:2})}` : facturaId
  if (!confirm(`¿Eliminar esta factura pendiente?\n\n${desc}\n\nNo genera ni afecta partidas (aún no tiene). Esta acción no se puede deshacer.`)) return

  // Si tiene foto, eliminar del storage
  if (f?.foto_url) {
    await sb.storage.from('facturas-compras').remove([f.foto_url])
  }

  const { error } = await sb.from('facturas_compras').delete().eq('id', facturaId)
  if (error) { toast('Error: ' + error.message, 'error'); return }
  toast('Factura eliminada ✓', 'success')
  pendientesData = pendientesData.filter(x => x.id !== facturaId)
  filtrarPendientes()
}

// ── REVISAR FACTURA (MODAL AUXILIAR CONTABLE) ──
let facturaEnRevision = null
let fiscResultado = null

// Catálogo de proveedores para el buscador del modal de revisión
let revProvCache = []
const revNormProv = t => String(t || '').toUpperCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Z0-9]+/g, ' ').trim()
// Proveedor que quedó escrito en el campo, si existe en el catálogo (nombre sin puntuación)
function revProveedorElegido() {
  const n = revNormProv(document.getElementById('rev-proveedor')?.value)
  if (!n) return null
  return revProvCache.find(p => revNormProv(p.nombre) === n) || null
}
window.revProvCambio = () => {
  const el = document.getElementById('rev-prov-rtn'); if (!el) return
  const p = revProveedorElegido()
  const orig = facturaEnRevision?.proveedor?.nombre || ''
  el.innerHTML = p ? `RTN ${escAttr(p.rtn || 'sin RTN en el catálogo')}${p.id !== facturaEnRevision?.proveedor_id ? ' · <span style="color:var(--gold)">proveedor cambiado</span>' : ''}`
    : (document.getElementById('rev-proveedor')?.value || '').trim() && revNormProv(document.getElementById('rev-proveedor').value) !== revNormProv(orig)
      ? '<span style="color:var(--amber)">No está en el catálogo: elegilo de la lista o crealo en Proveedores con su RTN y CAI</span>' : ''
  // Al cambiar de proveedor, la verificación anterior ya no vale
  fiscResultado = null
  const b = document.getElementById('fisc-estado-badge'); if (b) b.innerHTML = ''
}

window.abrirRevisarFactura = async (facturaId) => {
  const f = pendientesData.find(x => x.id === facturaId)
  if (!f) return
  facturaEnRevision = f
  fiscResultado = null
  if (!revProvCache.length) {
    const { data } = await sb.from('proveedores').select('id, nombre, rtn').order('nombre').limit(5000)
    revProvCache = data || []
  }

  const fmt = v => (v || 0).toLocaleString('es-HN', { minimumFractionDigits: 2 })

  // Obtener URL de la imagen si existe
  let imgHtml = '<div style="text-align:center;padding:30px;color:var(--text3)">Sin imagen adjunta</div>'
  if (f.foto_url) {
    const { data: urlData } = await sb.storage.from('facturas-compras').createSignedUrl(f.foto_url, 3600)
    if (urlData?.signedUrl) {
      imgHtml = `<img src="${urlData.signedUrl}" style="max-width:100%;max-height:400px;border-radius:var(--radius);cursor:pointer" onclick="window.open('${urlData.signedUrl}','_blank')" title="Clic para abrir en nueva pestaña">`
    }
  }

  // Construir select de centros de costo
  const centrosOpts = (empresas || []).map(e =>
    `<option value="${e.id}" ${f.centro_costo_id === e.id ? 'selected' : ''}>${e.nombre}</option>`
  ).join('')

  const html = `
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:16px;margin-bottom:16px">
      <!-- IZQUIERDA: Datos de la factura (editables) -->
      <div style="background:var(--bg3);border-radius:var(--radius);padding:16px">
        <div style="font-size:11px;text-transform:uppercase;letter-spacing:1px;color:var(--text3);margin-bottom:12px;font-weight:500">Datos de la solicitud <span style="color:var(--amber);font-size:10px;text-transform:none">(editables si hay error)</span></div>
        <div style="display:grid;gap:8px">
          <div class="fld"><label style="font-size:11px;color:var(--text3)">Proveedor <span style="text-transform:none">(elegí del catálogo: cambia también el RTN)</span></label>
            <input type="text" id="rev-proveedor" list="rev-dl-prov" value="${escAttr(f.proveedor?.nombre || '')}" oninput="revProvCambio()" onchange="revProvCambio()" style="text-transform:uppercase;font-size:13px;padding:6px 8px">
            <datalist id="rev-dl-prov">${revProvCache.map(p => `<option value="${escAttr(p.nombre)}">RTN ${escAttr(p.rtn || '—')}</option>`).join('')}</datalist>
            <div id="rev-prov-rtn" style="font-size:11px;color:var(--text3);margin-top:3px;font-family:var(--mono)"></div></div>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">
            <div class="fld"><label style="font-size:11px;color:var(--text3)">N° Factura</label><input type="text" id="rev-numero" value="${f.numero_factura || ''}" style="font-family:var(--mono);font-size:13px;padding:6px 8px"></div>
            <div class="fld"><label style="font-size:11px;color:var(--text3)">Fecha factura</label><input type="date" id="rev-fecha" value="${f.fecha_factura || ''}" style="font-size:13px;padding:6px 8px"></div>
          </div>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">
            <div class="fld"><label style="font-size:11px;color:var(--text3)">Monto (L.)</label><input type="number" id="rev-monto" value="${f.total || 0}" step="0.01" onchange="calcISVRevision()" style="font-family:var(--mono);font-size:15px;padding:6px 8px;font-weight:600;color:var(--gold)"></div>
            <div class="fld"><label style="font-size:11px;color:var(--text3)">Tipo de gasto</label><input type="text" id="rev-tipo-gasto" value="${f.tipo_gasto || ''}" style="text-transform:uppercase;font-size:13px;padding:6px 8px"></div>
          </div>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">
            <div class="fld"><label style="font-size:11px;color:var(--text3)">Forma de pago</label>
              <select id="rev-forma-pago" style="font-size:13px;padding:6px 8px">
                <option value="contado" ${f.forma_pago === 'contado' ? 'selected' : ''}>Contado</option>
                <option value="credito" ${f.forma_pago === 'credito' ? 'selected' : ''}>Crédito</option>
                <option value="tarjeta" ${f.forma_pago === 'tarjeta' ? 'selected' : ''}>Tarjeta</option>
              </select>
            </div>
            <div class="fld"><label style="font-size:11px;color:var(--text3)">Quién pidió</label><input type="text" id="rev-quien-pidio" value="${f.quien_pidio || ''}" style="text-transform:uppercase;font-size:13px;padding:6px 8px"></div>
          </div>
          <div class="fld"><label style="font-size:11px;color:var(--text3)">Descripción</label><input type="text" id="rev-descripcion" value="${escAttr(f.descripcion_compra || '')}" style="text-transform:uppercase;font-size:13px;padding:6px 8px"></div>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">
            <div class="fld"><label style="font-size:11px;color:var(--text3)">Entregado a</label><input type="text" id="rev-entregado-a" value="${f.entregado_a || ''}" style="text-transform:uppercase;font-size:13px;padding:6px 8px"></div>
            <div class="fld"><label style="font-size:11px;color:var(--text3)">Registrado por</label><input type="text" value="${escAttr(f.registrado?.nombre || '—')}" disabled style="font-size:13px;padding:6px 8px;opacity:0.5"></div>
          </div>
        </div>
      </div>

      <!-- DERECHA: Imagen -->
      <div style="background:var(--bg3);border-radius:var(--radius);padding:16px;display:flex;align-items:center;justify-content:center">
        ${imgHtml}
      </div>
    </div>

    <!-- CAMPOS DEL AUXILIAR -->
    <div style="background:var(--bg3);border-radius:var(--radius);padding:16px;margin-bottom:16px">
      <div style="font-size:11px;text-transform:uppercase;letter-spacing:1px;color:var(--text3);margin-bottom:12px;font-weight:500">Completar datos contables</div>
      <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:12px">
        <div class="fld">
          <label>Centro de costo *</label>
          <select id="rev-centro">
            <option value="">— Seleccionar —</option>
            ${centrosOpts}
          </select>
        </div>
        <div class="fld">
          <label style="display:flex;align-items:center;gap:8px">
            <input type="checkbox" id="rev-tiene-isv" onchange="calcISVRevision()" style="width:16px;height:16px">
            ¿Tiene ISV?
          </label>
          <div style="margin-top:6px;font-family:var(--mono);font-size:14px;color:var(--text2)">
            ISV: <span id="rev-isv-monto">L. 0.00</span>
          </div>
        </div>
        <div class="fld">
          <label>Total con ISV</label>
          <div style="font-family:var(--mono);font-size:18px;font-weight:600;color:var(--gold);padding:8px 0" id="rev-total-final">L. ${fmt(f.total)}</div>
        </div>
      </div>
      ${f.observaciones ? `<div style="margin-top:12px;font-size:12px;color:var(--text3)">Obs: ${f.observaciones}</div>` : ''}
    </div>

    <!-- VERIFICACIÓN FISCAL (SAR) -->
    <div style="background:var(--bg3);border-radius:var(--radius);padding:16px;margin-bottom:16px;border-left:3px solid var(--gold)">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px">
        <div style="font-size:11px;text-transform:uppercase;letter-spacing:1px;color:var(--gold);font-weight:500">🛡️ Verificación fiscal (SAR)</div>
        <span id="fisc-estado-badge"></span>
      </div>
      <div id="fisc-contenido" style="font-size:13px;color:var(--text3)">Revisá el proveedor y el número, luego tocá "Verificar rango".</div>
      <div style="display:flex;gap:8px;margin-top:12px;flex-wrap:wrap">
        <button class="btn btn-ghost" onclick="fiscVerificar()" style="font-size:12px;padding:6px 14px;border-color:var(--gold);color:var(--gold)">Verificar rango y CAI</button>
        <button class="btn btn-ghost" id="fisc-btn-imagen" onclick="document.getElementById('fisc-file').click()" style="font-size:12px;padding:6px 12px"><svg class=ico aria-hidden=true><use href=#i-paperclip></use></svg> Adjuntar imagen</button>
        <input type="file" id="fisc-file" accept="image/*,.pdf" class="hidden" onchange="fiscSubirImagen(this)">
      </div>
    </div>`

  document.getElementById('modal-revisar-factura-title').textContent = `🧾 Revisar · ${f.proveedor?.nombre || 'Factura'} · ${f.numero_factura}`
  document.getElementById('revisar-factura-contenido').innerHTML = html
  revProvCambio()
  const btnAnular = document.getElementById('btn-anular-factura')
  if (btnAnular) btnAnular.classList.toggle('hidden', currentProfile?.rol !== 'super_admin')
  document.getElementById('modal-revisar-factura').classList.add('open')
}

// ── VERIFICACIÓN FISCAL (SAR) ──
// Valida el número de factura contra los rangos/CAI del proveedor.
function fiscCorrelativo(num) {
  if (!num) return null
  const m = String(num).match(/(\d+)\s*$/)
  return m ? parseInt(m[1], 10) : null
}

window.fiscVerificar = async () => {
  const cont = document.getElementById('fisc-contenido')
  const badge = document.getElementById('fisc-estado-badge')
  if (!facturaEnRevision || !cont) return
  const nombre = (document.getElementById('rev-proveedor')?.value || '').toUpperCase().trim()
  const numero = (document.getElementById('rev-numero')?.value || '').trim()
  if (!nombre) { cont.innerHTML = '<span style="color:var(--red)">Falta el nombre del proveedor.</span>'; return }
  if (!numero) { cont.innerHTML = '<span style="color:var(--red)">Falta el número de factura.</span>'; return }

  // Proveedor: el elegido en el campo (catálogo). El RTN que traía la factura solo se usa
  // si no se cambió el nombre (antes mandaba el RTN viejo aunque se eligiera otro proveedor).
  let prov = revProveedorElegido()
  const sinCambio = revNormProv(nombre) === revNormProv(facturaEnRevision.proveedor?.nombre)
  const rtn = facturaEnRevision.rtn_proveedor
  if (!prov && sinCambio && rtn) { const { data } = await sb.from('proveedores').select('id, nombre, rtn').eq('rtn', rtn).maybeSingle(); prov = data }
  if (!prov) {
    cont.innerHTML = `<span style="color:var(--amber)">⚠ El proveedor "${nombre}" no existe en el catálogo. Crealo en la pantalla Proveedores con su CAI y rangos, luego verificá.</span>`
    badge.innerHTML = '<span style="font-size:11px;color:var(--amber);border:1px solid var(--amber);border-radius:4px;padding:2px 8px">Sin proveedor</span>'
    fiscResultado = { ok: false, motivo: 'sin_proveedor', provId: null, caiId: null }
    return
  }

  // Traer sus CAI activos
  const { data: cais } = await sb.from('proveedor_cai').select('*').eq('proveedor_id', prov.id).eq('activo', true)
  if (!cais?.length) {
    cont.innerHTML = `<span style="color:var(--amber)">⚠ "${prov.nombre}" no tiene rangos CAI cargados. Agregalos en Proveedores para validar el crédito fiscal.</span>`
    badge.innerHTML = '<span style="font-size:11px;color:var(--amber);border:1px solid var(--amber);border-radius:4px;padding:2px 8px">Sin rangos</span>'
    fiscResultado = { ok: false, motivo: 'sin_cai', provId: prov.id, provRtn: prov.rtn || null, caiId: null }
    return
  }

  // Validar el número contra cada CAI
  const correlativo = fiscCorrelativo(numero)
  const hoy = new Date(); hoy.setHours(0, 0, 0, 0)
  let match = null, motivoFalla = null
  for (const c of cais) {
    const desde = fiscCorrelativo(c.rango_desde), hasta = fiscCorrelativo(c.rango_hasta)
    const enRango = correlativo != null && desde != null && hasta != null && correlativo >= desde && correlativo <= hasta
    // Si tiene prefijo, validar también que el número lo contenga
    const prefijoOk = !c.prefijo || String(numero).startsWith(c.prefijo)
    const vencido = c.fecha_limite && (new Date(c.fecha_limite + 'T00:00:00') < hoy)
    if (enRango && prefijoOk && !vencido) { match = c; break }
    if (enRango && prefijoOk && vencido) { motivoFalla = 'vencido'; match = c }   // cae en rango pero CAI vencido
  }

  if (match && motivoFalla !== 'vencido') {
    const fl = match.fecha_limite ? new Date(match.fecha_limite + 'T00:00:00') : null
    const dias = fl ? Math.round((fl - hoy) / 864e5) : null
    const aviso = dias != null && dias <= 30 ? ` <span style="color:${dias <= 7 ? 'var(--red)' : 'var(--amber)'}">(vence en ${dias}d)</span>` : ''
    cont.innerHTML = `<span style="color:var(--green)">✓ Factura válida.</span> Cae en el rango <span style="font-family:var(--mono)">${match.rango_desde}→${match.rango_hasta}</span>${match.sucursal ? ' · ' + match.sucursal : ''}. CAI vigente${aviso}.<div style="margin-top:10px"><button class="btn btn-gold" onclick="fiscGuardarValida()" style="font-size:12px;padding:6px 14px">Guardar verificación ✓</button></div>`
    badge.innerHTML = '<span style="font-size:11px;color:var(--green);border:1px solid var(--green);border-radius:4px;padding:2px 8px">✓ Con crédito fiscal</span>'
    fiscResultado = { ok: true, motivo: 'valido', provId: prov.id, provRtn: prov.rtn || null, caiId: match.id, credito: true }
  } else if (motivoFalla === 'vencido') {
    cont.innerHTML = `<span style="color:var(--red)">✗ El número cae en el rango, pero el CAI venció el ${match.fecha_limite}.</span> Esta factura no da crédito fiscal salvo que el proveedor la reemplace. Elegí cómo marcarla:` + fiscBotonesDecision()
    badge.innerHTML = '<span style="font-size:11px;color:var(--red);border:1px solid var(--red);border-radius:4px;padding:2px 8px">⚠ CAI vencido</span>'
    fiscResultado = { ok: false, motivo: 'vencido', provId: prov.id, provRtn: prov.rtn || null, caiId: match.id, credito: false }
  } else {
    cont.innerHTML = `<span style="color:var(--red)">✗ El número ${numero} no cae en ningún rango autorizado vigente de ${prov.nombre}.</span> Verificá el número, o si el rango es nuevo cargalo en Proveedores. Elegí cómo marcarla:` + fiscBotonesDecision()
    badge.innerHTML = '<span style="font-size:11px;color:var(--red);border:1px solid var(--red);border-radius:4px;padding:2px 8px">⚠ Fuera de rango</span>'
    fiscResultado = { ok: false, motivo: 'fuera_rango', provId: prov.id, provRtn: prov.rtn || null, caiId: null, credito: false }
  }
}

// Cuando la validación falla, la auxiliar decide explícitamente (fricción)
function fiscBotonesDecision() {
  return `<div style="display:flex;gap:8px;margin-top:10px">
    <button class="btn btn-ghost" onclick="fiscMarcar('sin_credito')" style="font-size:11px;padding:5px 10px;border-color:var(--red);color:var(--red)">Verificar SIN crédito fiscal</button>
    <button class="btn btn-ghost" onclick="fiscMarcar('pendiente')" style="font-size:11px;padding:5px 10px">Dejar pendiente</button>
  </div>`
}


// Guarda el resultado de verificación en la factura
window.fiscMarcar = async (decision) => {
  if (!facturaEnRevision) return
  const prof = currentProfile
  let payload = { verificado_por: prof?.id || null, verificado_fecha: new Date().toISOString() }
  if (decision === 'sin_credito') {
    payload.proveedor_verificado = true
    payload.credito_fiscal_valido = false
    payload.nota_verificacion = 'Verificada sin crédito fiscal (' + (fiscResultado?.motivo || '') + ')'
    if (fiscResultado?.provId) payload.proveedor_id = fiscResultado.provId
    if (fiscResultado?.provRtn) payload.rtn_proveedor = fiscResultado.provRtn
  } else if (decision === 'pendiente') {
    payload.proveedor_verificado = false
    payload.credito_fiscal_valido = null
    payload.nota_verificacion = 'Pendiente: ' + (fiscResultado?.motivo || '')
  }
  const { error } = await sb.from('facturas_compras').update(payload).eq('id', facturaEnRevision.id)
  if (error) { toast('Error: ' + error.message, 'error'); return }
  toast(decision === 'sin_credito' ? 'Marcada sin crédito fiscal' : 'Dejada pendiente', 'success')
  logActividad('factura_verificada', 'compras', `${facturaEnRevision.numero_factura} · ${decision}`)
}

// Verificación exitosa al pulsar Verificar: si fue válida, guarda con crédito fiscal
window.fiscGuardarValida = async () => {
  if (!facturaEnRevision || !fiscResultado?.ok) return
  const prof = currentProfile
  const payload = {
    proveedor_verificado: true, credito_fiscal_valido: true,
    cai_usado_id: fiscResultado.caiId || null,
    proveedor_id: fiscResultado.provId || facturaEnRevision.proveedor_id,
    verificado_por: prof?.id || null, verificado_fecha: new Date().toISOString(),
    nota_verificacion: 'Verificada con crédito fiscal'
  }
  if (fiscResultado.provRtn) payload.rtn_proveedor = fiscResultado.provRtn
  const { error } = await sb.from('facturas_compras').update(payload).eq('id', facturaEnRevision.id)
  if (error) { toast('Error: ' + error.message, 'error'); return }
  // Actualizar ultimo_usado del CAI (para la alerta de rango agotado)
  if (fiscResultado.caiId) {
    const numero = (document.getElementById('rev-numero')?.value || '').trim()
    await sb.from('proveedor_cai').update({ ultimo_usado: numero }).eq('id', fiscResultado.caiId)
  }
  toast('Factura verificada con crédito fiscal ✓', 'success')
  logActividad('factura_verificada', 'compras', `${facturaEnRevision.numero_factura} · con crédito`)
}

// Subir imagen desde la verificación (la auxiliar la adjunta si compras no la puso)
window.fiscSubirImagen = async (input) => {
  if (!input.files?.[0] || !facturaEnRevision) return
  const file = input.files[0]
  const ext = file.name.split('.').pop()
  const path = `facturas/${Date.now()}.${ext}`
  const { error: upErr } = await sb.storage.from('facturas-compras').upload(path, file)
  if (upErr) { toast('Error subiendo imagen: ' + upErr.message, 'error'); return }
  const { error } = await sb.from('facturas_compras').update({ foto_url: path }).eq('id', facturaEnRevision.id)
  if (error) { toast('Error: ' + error.message, 'error'); return }
  toast('Imagen adjuntada ✓', 'success')
}

window.eliminarFacturaDesdeModal = async () => {
  if (!facturaEnRevision) return
  if (currentProfile?.rol !== 'super_admin') { toast('Solo Super Admin puede anular facturas', 'error'); return }
  const id = facturaEnRevision.id
  closeModal('modal-revisar-factura')
  facturaEnRevision = null
  await eliminarFactura(id)
}

window.calcISVRevision = () => {
  const tieneISV = document.getElementById('rev-tiene-isv').checked
  const monto = parseFloat(document.getElementById('rev-monto').value) || 0
  const fmt = v => (v || 0).toLocaleString('es-HN', { minimumFractionDigits: 2 })

  if (tieneISV) {
    const subtotal = Math.round((monto / 1.15) * 100) / 100
    const isv = Math.round((monto - subtotal) * 100) / 100
    document.getElementById('rev-isv-monto').textContent = `L. ${fmt(isv)}`
    document.getElementById('rev-total-final').textContent = `L. ${fmt(monto)} (Sub: ${fmt(subtotal)} + ISV: ${fmt(isv)})`
  } else {
    document.getElementById('rev-isv-monto').textContent = 'L. 0.00'
    document.getElementById('rev-total-final').textContent = `L. ${fmt(monto)}`
  }
}

window.procesarFacturaAux = async () => {
  const f = facturaEnRevision
  if (!f) return

  const centroCostoId = document.getElementById('rev-centro').value
  if (!centroCostoId) { toast('Selecciona el centro de costo', 'error'); return }

  const tieneISV = document.getElementById('rev-tiene-isv').checked
  const monto = parseFloat(document.getElementById('rev-monto').value) || 0
  let subtotal = monto, isv = 0
  if (tieneISV) {
    subtotal = Math.round((monto / 1.15) * 100) / 100
    isv = Math.round((monto - subtotal) * 100) / 100
  }

  // Leer todos los campos editables
  const proveedorNombre = (document.getElementById('rev-proveedor').value || '').toUpperCase().trim()
  const numeroFactura = document.getElementById('rev-numero').value.trim()
  const fechaFactura = document.getElementById('rev-fecha').value
  const tipoGasto = (document.getElementById('rev-tipo-gasto').value || '').toUpperCase().trim()
  const formaPago = document.getElementById('rev-forma-pago').value
  const quienPidio = (document.getElementById('rev-quien-pidio').value || '').toUpperCase().trim()
  const descripcion = (document.getElementById('rev-descripcion').value || '').toUpperCase().trim()
  const entregadoA = (document.getElementById('rev-entregado-a').value || '').toUpperCase().trim()

  const btn = document.getElementById('btn-procesar-factura')
  btn.disabled = true; btn.innerHTML = '<span class="spinner"></span> Procesando...'

  // Actualizar proveedor si cambió
  let proveedorId = f.proveedor_id
  const provCat = revProveedorElegido()
  let provRtn = null
  if (provCat && provCat.id !== f.proveedor_id) {
    proveedorId = provCat.id; provRtn = provCat.rtn || null
  } else if (!provCat && proveedorNombre && proveedorNombre !== (f.proveedor?.nombre || '').toUpperCase()) {
    const { data: provExist } = await sb.from('proveedores').select('id').eq('nombre', proveedorNombre).limit(1).single()
    if (provExist) {
      proveedorId = provExist.id
    } else {
      const { data: newProv } = await sb.from('proveedores').insert({ nombre: proveedorNombre }).select('id').single()
      if (newProv) proveedorId = newProv.id
    }
  }

  // Actualizar la factura con todos los datos
  const { error } = await sb.from('facturas_compras').update({
    centro_costo_id: centroCostoId,
    proveedor_id: proveedorId,
    ...(provRtn ? { rtn_proveedor: provRtn } : {}),
    numero_factura: numeroFactura,
    fecha_factura: fechaFactura,
    tipo_gasto: tipoGasto,
    forma_pago: formaPago,
    quien_pidio: quienPidio,
    descripcion_compra: descripcion,
    entregado_a: entregadoA,
    tiene_isv: tieneISV,
    subtotal,
    isv,
    total: monto,
    estado: 'pendiente'
  }).eq('id', f.id)

  btn.disabled = false; btn.textContent = 'Aprobar y crear partida →'

  if (error) { toast('Error: ' + error.message, 'error'); return }

  // Actualizar datos locales
  f.centro_costo_id = centroCostoId
  f.numero_factura = numeroFactura
  f.fecha_factura = fechaFactura
  f.tipo_gasto = tipoGasto
  f.forma_pago = formaPago
  f.quien_pidio = quienPidio
  f.descripcion_compra = descripcion
  f.entregado_a = entregadoA
  f.tiene_isv = tieneISV
  f.subtotal = subtotal
  f.isv = isv
  f.total = monto

  closeModal('modal-revisar-factura')
  facturaEnRevision = null

  // Ahora abrir el flujo de crear partida existente
  crearPartidaDesdeFactura(f.id)
}

// ── CREAR PARTIDA DESDE FACTURA PENDIENTE (CONTADO IMPORTADAS) ──
window.crearPartidaDesdeFactura = async (facturaId) => {
  // Cargar factura
  const { data: factura, error } = await sb.from('facturas_compras')
    .select('*, proveedor_rel:proveedores(nombre)')
    .eq('id', facturaId)
    .single()
  if (error || !factura) { toast('Error al cargar factura', 'error'); return }
  // Set proveedor name from relation or direct field
  if (!factura.proveedor && factura.proveedor_rel?.nombre) factura.proveedor = factura.proveedor_rel.nombre

  // Cargar cuentas detalle
  if (!cuentasDetalle.length) {
    const { data } = await sb.from('catalogo_cuentas').select('id,codigo,nombre,tipo').eq('es_detalle', true).order('codigo')
    cuentasDetalle = data || []
  }
  const getCuenta = (codigo) => cuentasDetalle.find(c => c.codigo === codigo)

  // Extraer descripción de productos desde observaciones
  const obs = factura.observaciones || ''
  const productosDesc = obs.replace('[IMP-COMPRA]', '').replace(factura.proveedor || '', '').replace(/^[\s·]+/, '').trim()

  // Navegar al formulario de nueva partida
  editingPartidaId = null
  showView('partida-nueva', 'Nueva partida · Compra contado')

  await new Promise(r => setTimeout(r, 300))

  // Llenar encabezado con proveedor + descripción
  document.getElementById('pn-fecha').value = factura.fecha_factura
  const prov = (factura.proveedor || '').toUpperCase()
  const desc = (factura.descripcion_compra || productosDesc || obs).toUpperCase()
  document.getElementById('pn-descripcion').value = prov && desc ? `${prov} · ${desc}` : prov || desc || obs
  document.getElementById('pn-origen').value = 'compra'
  document.getElementById('pn-documento').value = factura.numero_factura || ''

  const esFiscal = factura.numero_factura && !factura.numero_factura.startsWith('SF-')

  // Limpiar líneas y crear las de débito pre-llenadas
  partidaLineas = []
  lineaCounter = 0

  const ctaInventario = getCuenta('110501-001')
  const ctaIva = getCuenta('110402-001')

  // Débito: Inventario
  if (factura.subtotal > 0) {
    lineaCounter++
    partidaLineas.push({
      id: lineaCounter,
      cuenta_id: ctaInventario?.id || '',
      cuenta_codigo: '110501-001',
      cuenta_nombre: 'INVENTARIO PARA LA VENTA BODEGA PRINCIPAL',
      tipo: 'debito',
      monto: Math.round(factura.subtotal * 100) / 100,
      centro_costo_id: factura.centro_costo_id || '',
      descripcion: productosDesc,
      aplica_fiscal: esFiscal,
    })
  }

  // Débito: IVA
  if (factura.isv > 0) {
    lineaCounter++
    partidaLineas.push({
      id: lineaCounter,
      cuenta_id: ctaIva?.id || '',
      cuenta_codigo: '110402-001',
      cuenta_nombre: 'IVA S/COMPRAS NACIONALES',
      tipo: 'debito',
      monto: Math.round(factura.isv * 100) / 100,
      centro_costo_id: factura.centro_costo_id || '',
      descripcion: '',
      aplica_fiscal: esFiscal,
    })
  }

  // Línea vacía para crédito (forma de pago — el usuario la llena)
  lineaCounter++
  partidaLineas.push({
    id: lineaCounter,
    cuenta_id: '',
    cuenta_codigo: '',
    cuenta_nombre: '',
    tipo: 'credito',
    monto: 0,
    centro_costo_id: '',
    descripcion: '',
    aplica_fiscal: esFiscal,
  })

  renderLineas()
  calcTotales()

  // Guardar referencia para actualizar estado al guardar
  window._facturaContadoId = facturaId

  // ── PASAR IMAGEN DE FACTURA AL ADJUNTO DE LA PARTIDA ──
  window._facturaFotoUrl = factura.foto_url || null
  const adjuntoLink = document.getElementById('pn-adjunto-link')
  const adjuntoStatus = document.getElementById('pn-adjunto-status')
  if (document.getElementById('pn-adjunto')) document.getElementById('pn-adjunto').value = ''
  if (factura.foto_url) {
    const { data: urlData } = await sb.storage.from('facturas-compras').createSignedUrl(factura.foto_url, 3600)
    if (urlData?.signedUrl && adjuntoLink) {
      adjuntoLink.href = urlData.signedUrl
      adjuntoLink.style.display = 'inline'
      adjuntoLink.textContent = '📷 Ver foto de factura (se adjuntará automáticamente)'
      if (adjuntoStatus) adjuntoStatus.textContent = '✓ Imagen de factura vinculada'
    }
  } else {
    if (adjuntoLink) adjuntoLink.style.display = 'none'
    if (adjuntoStatus) adjuntoStatus.textContent = ''
  }

  toast('Débitos cargados. Completá el crédito con la forma de pago (caja, banco, etc.)', 'info')
}

// ── HELPERS ──
function showScreen(id) {
  document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'))
  document.getElementById(id).classList.add('active')
}
function hideOverlay() {
  document.getElementById('loading-overlay').style.display = 'none'
}
function showError(el, msg) {
  el.textContent = msg; el.classList.remove('hidden')
}
window.closeModal = (id) => {
  document.getElementById(id).classList.remove('open')
}

// ESC key closes the topmost open modal
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    const openModals = document.querySelectorAll('.modal-backdrop.open')
    if (openModals.length) {
      openModals[openModals.length - 1].classList.remove('open')
    }
  }
})
window.toast = (msg, type = 'info') => {
  const icons = { success: '✓', error: '✕', info: '·' }
  const wrap = document.getElementById('toasts')
  const el = document.createElement('div')
  el.className = `toast ${type}`
  el.innerHTML = `<span>${icons[type]}</span> ${msg}`
  wrap.appendChild(el)
  setTimeout(() => el.remove(), 3500)
}

// Allow Enter key on login
document.getElementById('login-pass').addEventListener('keydown', e => {
  if (e.key === 'Enter') window.doLogin()
})

// ── PARTIDAS CONTABLES ──
let partidaLineas = []
let lineaCounter = 0
let cuentasDetalle = []
let editingPartidaId = null

let allPartidas = []

// PostgREST corta cada respuesta a ~1000 filas y .limit() no sube ese tope. Para traer
// el listado completo hay que paginar. buildQuery() debe devolver una consulta NUEVA con
// un .order estable (incluyendo un desempate único como id) en cada llamada.
async function _fetchAllPag(buildQuery, pageSize = 1000) {
  const all = []
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await buildQuery().range(from, from + pageSize - 1)
    if (error) throw error
    if (!data || !data.length) break
    all.push(...data)
    if (data.length < pageSize) break
  }
  return all
}

async function loadPartidas() {
  const tbody = document.getElementById('tbody-partidas')
  tbody.innerHTML = '<tr><td colspan="7" style="text-align:center;padding:30px"><div class="spinner"></div></td></tr>'
  let data
  try {
    data = await _fetchAllPag(() => {
      let q = sb.from('partidas_contables')
        .select('*, centro_costo:centros_costo(nombre), generador:usuarios!generada_por(nombre)')
        .order('numero_partida', { ascending: false })
        .order('created_at', { ascending: false })
        .order('id', { ascending: false })   // desempate único para paginar sin perder filas
      // Si el usuario tiene "solo sus partidas", filtrar por las que él generó
      if (window._soloSusPartidas && currentProfile?.id) {
        // "Ver solo sus propios asientos" ademas deja ver las compras importadas
        // de Taller Alpha: no tienen autor humano real (las firma quien corrio la
        // importacion) y el auxiliar contable las necesita para trabajar.
        // Las sensibles quedan fuera aunque vengan de Alpha.
        q = q.or(`generada_por.eq.${currentProfile.id},and(tipo_origen.eq.compra_alpha,es_sensible.is.false)`)
      }
      return q
    })
  } catch (error) {
    tbody.innerHTML = `<tr><td colspan="7" style="text-align:center;padding:30px;color:var(--red)">${error.message}</td></tr>`; return
  }
  allPartidas = data || []
  if (!allPartidas.length) {
    tbody.innerHTML = '<tr><td colspan="7" style="text-align:center;padding:40px;color:var(--text3)">No hay partidas registradas. Crea la primera.</td></tr>'
    document.getElementById('sp-total').textContent = '0'
    document.getElementById('sp-borrador').textContent = '0'
    document.getElementById('sp-aprobadas').textContent = '0'
    document.getElementById('sp-anuladas').textContent = '0'
    document.getElementById('sp-otros').textContent = '0'
    return
  }
  // Las 5 tarjetas suman el total: "Pendientes" se lleva todo lo que no es
  // borrador/aprobada/anulada (pend. caja, pend. anulación, rechazada...).
  const porEstado = {}
  allPartidas.forEach(p => { porEstado[p.estado] = (porEstado[p.estado] || 0) + 1 })
  const otros = Object.entries(porEstado).filter(([e]) => !['borrador', 'aprobada', 'anulada'].includes(e))
  document.getElementById('sp-total').textContent = allPartidas.length
  document.getElementById('sp-borrador').textContent = porEstado.borrador || 0
  document.getElementById('sp-aprobadas').textContent = porEstado.aprobada || 0
  document.getElementById('sp-anuladas').textContent = porEstado.anulada || 0
  document.getElementById('sp-otros').textContent = otros.reduce((s, [, n]) => s + n, 0)
  document.getElementById('sp-otros-card').title = otros.length
    ? otros.map(([e, n]) => `${e.replace(/_/g, ' ')}: ${n}`).join('\n')
    : 'Sin partidas pendientes'
  filtrarPartidas()
}
window.loadPartidas = loadPartidas

// Marca/desmarca una partida como SENSIBLE (visible solo para super_admin).
// El bloqueo real lo hace la RLS; esto es la UI para prenderlo/apagarlo.
window.toggleSensible = async (id, valor) => {
  const v = (valor === true || valor === 'true')
  if (currentProfile?.rol !== 'super_admin') { toast('Solo super admin puede marcar partidas sensibles', 'error'); return }
  const msg = v
    ? '¿Marcar esta partida como SENSIBLE? Solo los super admin podrán verla; desaparece para el resto (listados, detalle y reportes).'
    : '¿Quitar la marca de sensible? Volverá a ser visible para todos los roles con acceso a partidas.'
  if (!confirm(msg)) return
  const { error } = await sb.from('partidas_contables').update({ es_sensible: v }).eq('id', id)
  if (error) { toast('Error: ' + error.message, 'error'); return }
  const p = allPartidas.find(x => x.id === id); if (p) p.es_sensible = v
  toast(v ? '🔒 Partida marcada como sensible' : '🔓 Partida visible para todos', 'success')
  logActividad(v ? 'marcar_sensible' : 'quitar_sensible', 'partidas', `Partida ${p?.numero_partida || id} ${v ? 'marcada sensible' : 'desmarcada'}`, id)
  filtrarPartidas()
}

window.filtrarPartidas = () => {
  const buscarRaw = (document.getElementById('fp-buscar')?.value || '').trim()
  const buscar = buscarRaw.toLowerCase()
  const desde = document.getElementById('fp-desde')?.value || ''
  const hasta = document.getElementById('fp-hasta')?.value || ''
  const estado = document.getElementById('fp-estado')?.value || ''
  const origen = document.getElementById('fp-origen')?.value || ''

  let filtered = allPartidas
  if (buscar) {
    // Búsqueda por número de partida:
    //   "23"  → la partida 23 primero, luego las coincidencias parciales
    //   "#23" → SOLO la partida 23 (exacta)
    // Antes se hacía includes() sobre el número, así que buscar "23"
    // devolvía la 123, la 230, la 4239… y había que correr 8 páginas.
    const crudo = buscarRaw.replace(/^#/, '').trim()
    const esNumero = /^\d+$/.test(crudo)
    const soloExacta = buscarRaw.startsWith('#') && esNumero
    const num = esNumero ? String(parseInt(crudo, 10)) : null
    const coincideTexto = p =>
      (p.descripcion || '').toLowerCase().includes(buscar) ||
      (p.numero_documento || '').toLowerCase().includes(buscar) ||
      String(p.numero_partida).includes(crudo)

    if (soloExacta) {
      filtered = filtered.filter(p => String(p.numero_partida) === num)
    } else if (esNumero) {
      const exactas = filtered.filter(p => String(p.numero_partida) === num)
      const resto = filtered.filter(p => String(p.numero_partida) !== num && coincideTexto(p))
      filtered = exactas.concat(resto)
    } else {
      filtered = filtered.filter(coincideTexto)
    }
  }
  if (desde) filtered = filtered.filter(p => p.fecha_partida >= desde)
  if (hasta) filtered = filtered.filter(p => p.fecha_partida <= hasta)
  if (estado) filtered = filtered.filter(p => p.estado === estado)
  if (origen) filtered = filtered.filter(p => p.tipo_origen === origen)

  _partidasPagina = 1
  renderPartidasTable(filtered)
}

window.limpiarFiltrosPartidas = () => {
  ['fp-buscar','fp-desde','fp-hasta'].forEach(id => { const el = document.getElementById(id); if(el) el.value = '' })
  ;['fp-estado','fp-origen'].forEach(id => { const el = document.getElementById(id); if(el) el.value = '' })
  filtrarPartidas()
}

let _partidasFiltradas = []
let _partidasPagina = 1
const PARTIDAS_POR_PAGINA = 50

// Orden del libro diario. Por defecto, número de partida de mayor a menor (como
// viene de la base). Un clic en Fecha, N° o Total ordena por esa columna; otro clic
// invierte. Fecha y total empiezan de mayor a menor; en un empate manda el número.
let _partidasOrden = { campo: 'numero', asc: false }
let _partidasSinOrden = []

window.ordenarPartidas = (campo) => {
  if (_partidasOrden.campo === campo) _partidasOrden.asc = !_partidasOrden.asc
  else _partidasOrden = { campo, asc: false }
  _partidasPagina = 1
  renderPartidasTable(_partidasSinOrden)
  document.getElementById('partidas-scroll')?.scrollTo({ top: 0 })
}

function _ordenarPartidas(data) {
  const { campo, asc } = _partidasOrden
  // N° descendente es el orden en que llegan: no se toca, así la búsqueda por número
  // sigue mostrando primero la partida exacta.
  if (campo === 'numero' && !asc) return data
  const dir = asc ? 1 : -1
  const num = p => parseInt(p.numero_partida, 10) || 0
  const val = p => campo === 'fecha' ? (p.fecha_partida || '') : campo === 'total' ? (parseFloat(p.total) || 0) : num(p)
  return [...data].sort((a, b) => {
    const A = val(a), B = val(b)
    if (A < B) return -dir
    if (A > B) return dir
    return (num(a) - num(b)) * dir
  })
}

function renderPartidasTable(data) {
  _partidasSinOrden = data || []
  _partidasFiltradas = _ordenarPartidas(_partidasSinOrden)
  document.querySelectorAll('[data-part-sort]').forEach(th => {
    const span = th.querySelector('.part-arrow')
    if (!span) return
    span.textContent = th.getAttribute('data-part-sort') === _partidasOrden.campo ? (_partidasOrden.asc ? ' ▲' : ' ▼') : ''
    span.style.color = 'var(--gold)'
  })
  _renderPaginaPartidas()
}

window.partidasIrPagina = (delta) => {
  const totalPag = Math.max(1, Math.ceil(_partidasFiltradas.length / PARTIDAS_POR_PAGINA))
  _partidasPagina = Math.min(totalPag, Math.max(1, _partidasPagina + delta))
  _renderPaginaPartidas()
  document.getElementById('partidas-scroll')?.scrollTo({ top: 0 })
}

function _renderPaginaPartidas() {
  const tbody = document.getElementById('tbody-partidas')
  const countEl = document.getElementById('fp-count')
  const pagEl = document.getElementById('partidas-paginacion')
  const data = _partidasFiltradas
  const esSuper = currentProfile?.rol === 'super_admin'
  if (!data?.length) {
    tbody.innerHTML = '<tr><td colspan="7" style="text-align:center;padding:40px;color:var(--text3)">No hay partidas con estos filtros</td></tr>'
    if (countEl) countEl.textContent = '0 resultados'
    if (pagEl) pagEl.innerHTML = ''
    return
  }
  if (countEl) countEl.textContent = data.length === allPartidas.length ? '' : `${data.length} de ${allPartidas.length}`

  const totalPag = Math.max(1, Math.ceil(data.length / PARTIDAS_POR_PAGINA))
  if (_partidasPagina > totalPag) _partidasPagina = totalPag
  const ini = (_partidasPagina - 1) * PARTIDAS_POR_PAGINA
  const pageData = data.slice(ini, ini + PARTIDAS_POR_PAGINA)

  const getOrigenLabel = (id) => { const t = tiposOrigen.find(x => x.id === id); return t ? t.nombre : id }
  const estadoBadge = { borrador:'badge-amber', aprobada:'badge-green', rechazada:'badge-red', pendiente_caja:'badge-amber', pendiente_anulacion:'badge-red', anulada:'badge-red' }
  const estadoLabel = { pendiente_caja:'⏳ Pend. caja', pendiente_anulacion:'⚠ Pend. anulación', anulada:'✕ Anulada' }
  tbody.innerHTML = pageData.map(p => `
    <tr style="cursor:pointer" onclick="verPartida('${p.id}')">
      <td class="mono" style="color:var(--gold)">${p.numero_partida || '—'}</td>
      <td class="mono" style="color:var(--text3)">${new Date(p.fecha_partida + 'T12:00:00').toLocaleDateString('es-HN')}</td>
      <td class="mono" style="color:var(--text2);white-space:nowrap" title="${escAttr(p.numero_documento || '')}">${p.numero_documento ? escAttr(p.numero_documento) : '<span style="color:var(--text3)">—</span>'}</td>
      <td style="color:var(--text);max-width:260px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${p.es_sensible ? '<span title="Partida sensible — solo super admin" style="margin-right:5px">🔒</span>' : ''}${p.descripcion}</td>
      <td><span class="badge badge-blue" style="font-size:10px">${getOrigenLabel(p.tipo_origen)}</span></td>
      <td class="mono" style="font-weight:500">L. ${parseFloat(p.total).toLocaleString('es-HN',{minimumFractionDigits:2})}</td>
      <td style="display:flex;align-items:center;gap:8px"><span class="badge ${estadoBadge[p.estado]||'badge-amber'}">${estadoLabel[p.estado] || p.estado}</span><button onclick="event.stopPropagation();editarPartida('${p.id}')" style="background:none;border:none;cursor:pointer;font-size:13px;padding:2px 4px" title="Editar"><svg class=ico aria-hidden=true><use href=#i-edit></use></svg></button>${esSuper ? `<button onclick="event.stopPropagation();window.toggleSensible('${p.id}', ${p.es_sensible ? 'false' : 'true'})" style="background:none;border:none;cursor:pointer;font-size:13px;padding:2px 4px" title="${p.es_sensible ? 'Quitar sensible (la verán todos)' : 'Marcar sensible (solo super admin)'}">${p.es_sensible ? '🔒' : '🔓'}</button>` : ''}</td>
    </tr>`).join('')

  if (pagEl) {
    if (totalPag <= 1) {
      pagEl.innerHTML = `<span>${data.length} partida${data.length === 1 ? '' : 's'}</span>`
    } else {
      const desde = ini + 1, hastaN = Math.min(ini + PARTIDAS_POR_PAGINA, data.length)
      pagEl.innerHTML = `
        <span>Mostrando ${desde}–${hastaN} de ${data.length}</span>
        <span style="display:flex;align-items:center;gap:8px">
          <button class="btn btn-ghost" style="padding:4px 10px" ${_partidasPagina <= 1 ? 'disabled' : ''} onclick="window.partidasIrPagina(-1)">← Anterior</button>
          <span>Página ${_partidasPagina} de ${totalPag}</span>
          <button class="btn btn-ghost" style="padding:4px 10px" ${_partidasPagina >= totalPag ? 'disabled' : ''} onclick="window.partidasIrPagina(1)">Siguiente →</button>
        </span>`
    }
  }
}

async function initPartidaNueva() {
  editingPartidaId = null
  window._facturaFotoUrl = null
  document.getElementById('pn-title').textContent = 'Nueva partida contable'
  const btnElim = document.getElementById('btn-eliminar-partida')
  if (btnElim) btnElim.classList.add('hidden')
  document.getElementById('pn-fecha').value = new Date().toLocaleDateString('en-CA')
  document.getElementById('pn-descripcion').value = ''
  document.getElementById('pn-documento').value = ''
  document.getElementById('pn-origen').value = 'compra'
  // Limpiar adjuntos
  const adjInput = document.getElementById('pn-adjunto')
  if (adjInput) adjInput.value = ''
  const adjLink = document.getElementById('pn-adjunto-link')
  if (adjLink) adjLink.style.display = 'none'
  const adjStatus = document.getElementById('pn-adjunto-status')
  if (adjStatus) adjStatus.innerHTML = ''
  const descIndCheck = document.getElementById('pn-desc-individual')
  if (descIndCheck) descIndCheck.checked = false
  partidaLineas = []
  lineaCounter = 0
  // Load cuentas detalle for selector
  if (!cuentasDetalle.length) {
    const { data } = await sb.from('catalogo_cuentas').select('id,codigo,nombre,tipo').eq('es_detalle', true).order('codigo')
    cuentasDetalle = data || []
  }
  // Start with 2 empty lines
  addLinea(); addLinea()
  // TC: arrancar con el último usado (persistido en localStorage)
  if (typeof fetchTCBac === 'function') fetchTCBac()
  calcTotales()
  // Prellenado externo (ej. partida de ajuste de arqueo): reemplaza las líneas
  if (window._prefillPartida) {
    const pf = window._prefillPartida; window._prefillPartida = null
    // Renumerar: el editor pone l.id sin comillas en los onclick/oninput
    // (updLinea(${l.id},…)). Un id tipo UUID rompía esos handlers y las
    // líneas del ajuste de arqueo no se podían editar.
    if (Array.isArray(pf.lineas) && pf.lineas.length) { partidaLineas = pf.lineas.map(l => ({ ...l, id: ++lineaCounter })); renderLineas() }
    if (pf.descripcion) { const d = document.getElementById('pn-descripcion'); if (d) d.value = pf.descripcion }
    if (pf.fecha) { const fe = document.getElementById('pn-fecha'); if (fe) fe.value = pf.fecha }
    calcTotales()
  }
}
window.initPartidaNueva = initPartidaNueva

window.nuevaPartida = () => {
  editingPartidaId = null
  window._facturaContadoId = null
  showView('partida-nueva', 'Nueva partida')
}

// Retorno genérico desde el editor de partidas. Si otra pantalla fijó
// window._origenPartida = {view, label, init}, se regresa ahí (y se limpia).
// Si nadie fijó el origen, se toma la pantalla desde la que se abrió la partida (ej.
// Facturas pendientes → ✎ Editar): "Volver" regresa ahí y no al listado de partidas.
function _recordarOrigenPartida() {
  if (window._origenPartida) return
  const v = document.querySelector('.view.active')?.id?.replace(/^view-/, '')
  if (!v || v === 'partidas' || v === 'partida-nueva') return
  window._origenPartida = { view: v, label: document.getElementById('topbar-module')?.textContent || '' }
}

function _retornoPartida(fallback) {
  const o = window._origenPartida
  if (o && o.view) {
    window._origenPartida = null
    showView(o.view, o.label || '')
    if (o.init && typeof window[o.init] === 'function') window[o.init]()
    return true
  }
  return false
}

window.volverDesdePartida = () => {
  if (_retornoPartida()) return
  if (window._facturaContadoId) {
    window._facturaContadoId = null
    showView('pendientes', 'Facturas pendientes')
  } else {
    showView('partidas', 'Partidas contables')
  }
}

// ── EDITAR PARTIDA EXISTENTE ──
window.verPartida = async (id) => {
  _recordarOrigenPartida()
  const sb = getSb()
  const { data: p } = await sb.from('partidas_contables').select('*').eq('id', id).single()
  if (!p) { toast('Partida no encontrada', 'error'); return }
  // Orden contable: débitos primero, luego créditos; dentro de cada grupo por
  // código de cuenta. Antes era .order('id') sobre un UUID, o sea orden
  // arbitrario: las líneas de la misma cuenta salían dispersas y no se podía
  // verificar el cuadre de un vistazo. 'debito' > 'credito' alfabéticamente,
  // por eso el descendente. El id al final solo desempata para que dos visitas
  // a la misma partida se vean idénticas.
  const { data: lineas } = await sb.from('lineas_partida').select('*').eq('partida_id', id)
    .order('tipo', { ascending: false })
    .order('cuenta_codigo', { ascending: true })
    .order('id', { ascending: true })
  const { data: ccData } = await sb.from('centros_costo').select('id, nombre')
  const ccMap = Object.fromEntries((ccData || []).map(c => [c.id, c.nombre]))
  const fmtM = v => (v || 0).toLocaleString('es-HN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  const fecha = p.fecha_partida ? new Date(p.fecha_partida + 'T12:00:00').toLocaleDateString('es-HN') : '—'
  const estadoBadge = { aprobada: 'badge-on', borrador: 'badge-amber', pendiente_caja: 'badge-blue', anulada: 'badge-off' }

  // Adjuntos
  let adjuntosHtml = ''
  if (p.adjunto_url) {
    const paths = p.adjunto_url.split(',').filter(Boolean)
    const links = []
    for (let i = 0; i < paths.length; i++) {
      const { data: su } = await sb.storage.from('facturas-compras').createSignedUrl(paths[i].trim(), 3600)
      if (su?.signedUrl) links.push(`<a href="${su.signedUrl}" target="_blank" style="color:var(--blue);font-size:12px">📷 Adjunto ${i + 1}</a>`)
    }
    if (links.length) adjuntosHtml = `<div style="margin-top:10px">${links.join(' &nbsp;|&nbsp; ')}</div>`
  }

  document.getElementById('mvp-title').textContent = `Partida #${p.numero_partida || '—'}`
  document.getElementById('mvp-contenido').innerHTML = `
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:16px;padding:14px;background:var(--bg3);border-radius:var(--radius)">
      <div><span style="color:var(--text3);font-size:11px">Fecha</span><div>${fecha}</div></div>
      <div><span style="color:var(--text3);font-size:11px">Tipo de origen</span><div>${p.tipo_origen || '—'}</div></div>
      <div><span style="color:var(--text3);font-size:11px">Nro. Documento</span><div style="font-family:var(--mono);font-size:12px">${p.numero_documento || '—'}</div></div>
      <div><span style="color:var(--text3);font-size:11px">Estado</span><div><span class="badge ${estadoBadge[p.estado] || ''}">${p.estado}</span></div></div>
      <div class="col-full"><span style="color:var(--text3);font-size:11px">Descripción</span><div>${p.descripcion || '—'}</div></div>
    </div>
    ${adjuntosHtml}
    <table style="width:100%;margin-top:10px">
      <thead><tr>
        <th style="text-align:left">Cuenta</th>
        <th>Centro costo</th>
        <th style="text-align:right">Debe</th>
        <th style="text-align:right">Haber</th>
      </tr></thead>
      <tbody>${(lineas || []).map(l => {
        const debe = l.tipo === 'debito' ? parseFloat(l.monto) || 0 : 0
        const haber = l.tipo === 'credito' ? parseFloat(l.monto) || 0 : 0
        return `<tr>
          <td style="font-size:12px"><span style="font-family:var(--mono);color:var(--gold)">${l.cuenta_codigo}</span> ${l.cuenta_nombre}</td>
          <td style="text-align:center;font-size:11px;color:var(--text3)">${l.centro_costo_id ? ccMap[l.centro_costo_id] || '—' : '—'}</td>
          <td style="text-align:right;font-family:var(--mono);font-size:12px${debe ? ';color:var(--green)' : ''}">${debe ? 'L. ' + fmtM(debe) : ''}</td>
          <td style="text-align:right;font-family:var(--mono);font-size:12px${haber ? ';color:var(--red)' : ''}">${haber ? 'L. ' + fmtM(haber) : ''}</td>
        </tr>
        ${l.descripcion && l.descripcion !== p.descripcion ? `<tr><td colspan="4" style="padding:2px 8px 8px;font-size:11px;color:var(--text3);font-style:italic">${l.descripcion}</td></tr>` : ''}`
      }).join('')}</tbody>
      <tfoot><tr style="background:var(--bg3);font-weight:600">
        <td colspan="2" style="text-align:right">TOTALES</td>
        <td style="text-align:right;font-family:var(--mono);color:var(--green)">L. ${fmtM((lineas || []).filter(l => l.tipo === 'debito').reduce((s, l) => s + (parseFloat(l.monto) || 0), 0))}</td>
        <td style="text-align:right;font-family:var(--mono);color:var(--red)">L. ${fmtM((lineas || []).filter(l => l.tipo === 'credito').reduce((s, l) => s + (parseFloat(l.monto) || 0), 0))}</td>
      </tr></tfoot>
    </table>`
  document.getElementById('modal-ver-partida').classList.add('open')
}

let _editPartidaEnCurso = false
window.editarPartida = async (id) => {
  if (_editPartidaEnCurso) return // evita doble clic que duplica las líneas
  _recordarOrigenPartida()
  _editPartidaEnCurso = true
  setTimeout(() => { _editPartidaEnCurso = false }, 8000) // seguro: liberar aunque algo falle
  // Cargar cuentas si no están
  if (!cuentasDetalle.length) {
    const { data } = await sb.from('catalogo_cuentas').select('id,codigo,nombre,tipo').eq('es_detalle', true).order('codigo')
    cuentasDetalle = data || []
  }

  // Cargar partida
  const { data: partida, error: pErr } = await sb.from('partidas_contables')
    .select('*')
    .eq('id', id)
    .single()
  if (pErr || !partida) { toast('Error al cargar partida', 'error'); _editPartidaEnCurso = false; return }

  // Cargar líneas
  // Mismo orden que en verPartida, para que editar muestre lo mismo que
  // consultar. Reordenar es seguro: cada fila guarda su UUID en _dbId y el
  // guardado hace match por ahí, no por posición.
  const { data: lineas, error: lErr } = await sb.from('lineas_partida')
    .select('*')
    .eq('partida_id', id)
    .order('tipo', { ascending: false })
    .order('cuenta_codigo', { ascending: true })
    .order('id', { ascending: true })
  if (lErr) { toast('Error al cargar líneas', 'error'); _editPartidaEnCurso = false; return }

  // Navegar al formulario
  editingPartidaId = id
  showView('partida-nueva', `Editar partida #${partida.numero_partida || '—'}`)

  // Esperar que cargue
  await new Promise(r => setTimeout(r, 200))

  // Llenar encabezado
  document.getElementById('pn-title').textContent = `Editar partida #${partida.numero_partida || '—'}`
  document.getElementById('pn-fecha').value = partida.fecha_partida
  document.getElementById('pn-descripcion').value = partida.descripcion || ''
  document.getElementById('pn-documento').value = partida.numero_documento || ''
  document.getElementById('pn-origen').value = partida.tipo_origen || 'compra'

  // Mostrar adjuntos existentes (pueden ser múltiples separados por coma)
  const adjuntoLink = document.getElementById('pn-adjunto-link')
  const adjuntoStatus = document.getElementById('pn-adjunto-status')
  document.getElementById('pn-adjunto').value = ''
  if (partida.adjunto_url) {
    const paths = partida.adjunto_url.split(',').filter(Boolean)
    const links = []
    // El adjunto es el respaldo del asiento: quitarlo lo deja sin comprobante.
    // Solo super admin, y nunca en una partida ya aprobada o anulada.
    const puedeBorrarAdj = puedeQuitarAdjunto(partida)
    for (let i = 0; i < paths.length; i++) {
      const p = paths[i].trim()
      const { data: signedUrl } = await sb.storage.from('facturas-compras').createSignedUrl(p, 3600)
      if (signedUrl?.signedUrl) {
        const equis = puedeBorrarAdj
          ? `<button onclick="eliminarAdjuntoPartida('${p.replace(/'/g, "\\'")}')" style="background:none;border:none;cursor:pointer;color:var(--red);font-size:11px;padding:2px 4px" title="Eliminar adjunto">✕</button>`
          : ''
        links.push(`<span style="display:inline-flex;align-items:center;gap:4px"><a href="${signedUrl.signedUrl}" target="_blank" style="font-size:11px;color:var(--blue)">📷 Adjunto ${i + 1}</a>${equis}</span>`)
      }
    }
    if (links.length) {
      adjuntoLink.style.display = 'none'
      adjuntoStatus.innerHTML = links.join(' &nbsp;|&nbsp; ')
    }
  } else {
    adjuntoLink.style.display = 'none'
    adjuntoStatus.textContent = ''
  }

  // Cargar líneas en el formulario
  partidaLineas = []
  lineaCounter = 0

  // Cargar conteos de billetes existentes para esta partida
  const { data: conteosExist } = await sb.from('conteo_billetes')
    .select('*')
    .eq('partida_id', id)

  // conteo_billetes no guarda linea_id. Si una partida tiene VARIAS líneas de caja,
  // hay que emparejar cada conteo con SU línea por tipo + cuenta + monto, y consumir
  // el match para no reutilizarlo. Antes se hacía .find(c => c.tipo === tipoEsperado),
  // que devolvía siempre el PRIMERO del mismo tipo: las 4 líneas quedaban con las
  // denominaciones de la primera y, al guardar, se sobreescribían las reales.
  const conteosPool = [...(conteosExist || [])]
  // El emparejamiento se hace por RONDAS sobre todas las líneas: primero las que
  // cuadran exacto (tipo + cuenta + monto) y solo después las aproximadas. Antes se
  // hacía línea por línea y una línea sin conteo (L. 600) le robaba por "misma
  // cuenta" el conteo de la línea siguiente (L. 852), que quedaba sin billetes; al
  // guardar, el conteo se grababa en la línea equivocada (partida #8078).
  // Conteos legados: los guardados desde Caja General al aprobar nunca escribieron
  // cuenta_codigo (NULL); se emparejan por tipo + monto, y al final por tipo.
  const conteoPorLinea = new Map()
  {
    const _tipoEsp = l => l.tipo === 'debito' ? 'ingreso' : 'egreso'
    const _mismoMonto = (c, l) => Math.abs((parseFloat(c.total_monto) || 0) - (parseFloat(l.monto) || 0)) < 0.01
    const rondas = [
      (c, l) => c.cuenta_codigo === l.cuenta_codigo && _mismoMonto(c, l),
      (c, l) => !c.cuenta_codigo && _mismoMonto(c, l),
      (c, l) => c.cuenta_codigo === l.cuenta_codigo,
      (c, l) => !c.cuenta_codigo,
    ]
    const lineasCajaDB = (lineas || []).filter(l => esCuentaCaja(l.cuenta_codigo))
    for (const regla of rondas) {
      for (const l of lineasCajaDB) {
        if (conteoPorLinea.has(l)) continue
        const i = conteosPool.findIndex(c => c.tipo === _tipoEsp(l) && regla(c, l))
        if (i >= 0) conteoPorLinea.set(l, conteosPool.splice(i, 1)[0])
      }
    }
  }
  const tomarConteo = (l) => conteoPorLinea.get(l) || null

  for (const l of lineas) {
    lineaCounter++
    const lineaObj = {
      id: lineaCounter,
      // UUID real de la línea en la base. Es lo que permite ACTUALIZARLA al
      // guardar en vez de borrarla y reinsertarla: si el id cambia, se pierden
      // pagado, pagado_partida_num, centralizado, grupo_conciliacion y las
      // selecciones guardadas de CxP que apuntaban a esa línea.
      _dbId: l.id,
      cuenta_id: l.cuenta_id || '',
      cuenta_codigo: l.cuenta_codigo || '',
      cuenta_nombre: l.cuenta_nombre || '',
      tipo: l.tipo,
      monto: parseFloat(l.monto) || 0,
      centro_costo_id: l.centro_costo_id || '',
      descripcion: l.descripcion || '',
      aplica_fiscal: l.aplica_fiscal !== false,
      _fromDB: true // Marca que esta línea ya existía en la BD
    }
    // Fallback: si la línea trae código pero no cuenta_id (p.ej. partidas de
    // pago generadas por la conciliación de CxP), resolver el id desde el
    // catálogo (con trim, por si el código trae espacios). Evita que el
    // guardado la descarte por "cuenta inválida".
    if (!lineaObj.cuenta_id && lineaObj.cuenta_codigo) {
      const _cod = String(lineaObj.cuenta_codigo).trim()
      const _cta = (window.catalogoCuentas || []).find(c => String(c.codigo).trim() === _cod)
      if (_cta) {
        lineaObj.cuenta_id = _cta.id
        lineaObj.cuenta_codigo = _cta.codigo
        if (!lineaObj.cuenta_nombre) lineaObj.cuenta_nombre = _cta.nombre
      }
    }
    // Si es cuenta de caja y hay conteo guardado, restaurar billetes
    if (esCuentaCaja(l.cuenta_codigo)) {
      const conteo = tomarConteo(l)
      if (conteo) {
        lineaObj.billetes = {
          500: conteo.den_500 || 0,
          200: conteo.den_200 || 0,
          100: conteo.den_100 || 0,
          50: conteo.den_50 || 0,
          20: conteo.den_20 || 0,
          10: conteo.den_10 || 0,
          5: conteo.den_5 || 0,
          2: conteo.den_2 || 0,
          1: conteo.den_1 || 0,
          _cheques: parseFloat(conteo.den_cheques) || 0
        }
      }
    }
    partidaLineas.push(lineaObj)
  }

  // Detectar si las líneas tienen descripciones individuales distintas
  const descCheck = document.getElementById('pn-desc-individual')
  if (descCheck) {
    const descs = partidaLineas.map(l => (l.descripcion || '').trim()).filter(Boolean)
    const tieneIndividuales = descs.length > 0 && new Set(descs).size > 1
    descCheck.checked = tieneIndividuales
  }

  renderLineas()
  calcTotales()

  // Mostrar botón eliminar/anular cuando editamos
  const btnElim = document.getElementById('btn-eliminar-partida')
  if (btnElim) {
    btnElim.classList.remove('hidden')
    const tocaCaja = partidaLineas.some(l => esCuentaCaja(l.cuenta_codigo) && l.monto > 0)
    if (currentProfile?.rol === 'aux_contable' || (tocaCaja && currentProfile?.rol !== 'super_admin')) {
      btnElim.textContent = 'Solicitar anulación'
    } else {
      btnElim.textContent = 'Anular partida'
    }
  }

  // Botón aprobar partida
  const btnAprobar = document.getElementById('btn-aprobar-partida')
  if (btnAprobar) {
    btnAprobar.textContent = 'Aprobar partida ✓'
  }
  _editPartidaEnCurso = false
}

window.eliminarPartida = async () => {
  if (!editingPartidaId) return
  const rol = currentProfile?.rol
  const esSuperAdmin = rol === 'super_admin'

  // Verificar si la partida tiene líneas de caja
  const tocaCaja = partidaLineas.some(l => esCuentaCaja(l.cuenta_codigo) && l.monto > 0)

  if (tocaCaja) {
    // ── Partidas con Caja General: NUNCA eliminar, solo anular ──
    if (esSuperAdmin) {
      if (!confirm('Esta partida afecta Caja General.\n\n¿Anular esta partida?\nEl correlativo se mantendrá con estado "anulada".')) return
      const { error } = await sb.from('partidas_contables').update({
        estado: 'anulada',
        modificada_por: currentProfile.id,
        modificada_at: new Date().toISOString(),
      }).eq('id', editingPartidaId)
      if (error) { toast('Error: ' + error.message, 'error'); return }
      await limpiarDatosImportacion(editingPartidaId)
      toast('Partida anulada ✓ (correlativo preservado)', 'success')
    logActividad('partida_anulada', 'partidas', `Partida #${partida.numero_partida} anulada`, partida.id)
    } else {
      // Otros roles: solicitar anulación al super_admin
      if (!confirm('Esta partida afecta Caja General.\n\n¿Solicitar anulación?\nUn Super Admin deberá aprobar la anulación.')) return
      const { error } = await sb.from('partidas_contables').update({
        estado: 'pendiente_anulacion',
        modificada_por: currentProfile.id,
        modificada_at: new Date().toISOString(),
      }).eq('id', editingPartidaId)
      if (error) { toast('Error: ' + error.message, 'error'); return }
      toast('Anulación solicitada · Pendiente de aprobación por Super Admin', 'info')
    }
  } else if (rol === 'aux_contable') {
    // Auxiliar no puede eliminar — solo solicitar anulación
    if (!confirm('¿Solicitar anulación de esta partida?\n\nUn superior deberá aprobar la anulación.')) return
    const { error } = await sb.from('partidas_contables').update({
      estado: 'pendiente_anulacion',
      modificada_por: currentProfile.id,
      modificada_at: new Date().toISOString(),
    }).eq('id', editingPartidaId)
    if (error) { toast('Error: ' + error.message, 'error'); return }
    toast('Anulación solicitada · Pendiente de aprobación', 'info')
  } else {
    // Super admin / contador: partidas SIN caja pueden anular o eliminar
    const accion = confirm('¿Qué deseas hacer con esta partida?\n\n• Aceptar = ANULAR (preserva correlativo)\n• Cancelar para volver')
    if (!accion) return
    const { error } = await sb.from('partidas_contables').update({
      estado: 'anulada',
      modificada_por: currentProfile.id,
      modificada_at: new Date().toISOString(),
    }).eq('id', editingPartidaId)
    if (error) { toast('Error: ' + error.message, 'error'); return }
    await limpiarDatosImportacion(editingPartidaId)
    toast('Partida anulada ✓', 'success')
  }
  // Opción A: si la partida quedó ANULADA y era un pago CxP, liberar los cargos
  // (pagado=false) y reabrir la selección programada. No-op si no es pago CxP.
  try {
    const { data: _pf } = await sb.from('partidas_contables').select('numero_partida, estado').eq('id', editingPartidaId).single()
    if (_pf?.estado === 'anulada') await _sincronizarPagoCxP(_pf.numero_partida, false)
  } catch (e) { console.error('[hook pago CxP anular]', e) }
  editingPartidaId = null
  if (_retornoPartida()) return
  showView('partidas', 'Partidas contables')
}

// ── LIMPIEZA DE DATOS DE IMPORTACIÓN AL ANULAR ──
// Cuando se anula una partida generada por importación, se borran los datos
// vinculados en las tablas de detalle para evitar duplicados en reportes.
async function limpiarDatosImportacion(partidaId) {
  if (!partidaId) return
  // Facturas taxis (detalle por unidad)
  await sb.from('facturas_taxis').delete().eq('partida_id', partidaId)
  // Facturas taxis resumen (MANO DE OBRA, FACTURAS DE TAXIS, etc.)
  await sb.from('facturas_taxis_resumen').delete().eq('partida_id', partidaId)
  // Acá iba un update de entregas_taxis poniéndole partida_id en null. Esa columna
  // NO existe en entregas_taxis —la tabla no se vincula a partidas por ningún lado—,
  // así que la llamada fallaba cada vez que se anulaba una partida. En silencio,
  // porque el error no se revisaba. No limpiaba nada porque no había nada que
  // limpiar. Si algún día entregas_taxis se vincula a partidas, esto se vuelve a
  // poner junto con la columna, no antes.
  // Conteo billetes (si aplica)
  await sb.from('conteo_billetes').delete().eq('partida_id', partidaId)
  // Libro de compras. Esto faltaba: una partida anulada dejaba su renglón vivo
  // en el libro, o sea ISV declarado sobre una compra que ya no existe. Se
  // encontró con la bujía de SUPER REPUESTOS (partida 4055, anulada, L.221.50
  // de ISV todavía en el libro) y con la gasolina de la 6609.
  const { error: lcErr } = await sb.from('libro_compras').delete().eq('partida_id', partidaId)
  if (lcErr) {
    // No se traga: si el renglón se queda, la declaración sale mal y nadie se
    // entera hasta que alguien cruza el libro contra las partidas.
    console.error('[LIMPIEZA][libro_compras]', lcErr.message)
    toast('Ojo: no se pudo quitar la compra del libro de compras — ' + lcErr.message, 'error')
  }
  console.log(`[LIMPIEZA] Datos de importación limpiados para partida ${partidaId}`)
}

window.toggleAllFiscal = (checked) => {
  document.querySelectorAll('.fiscal-check').forEach(cb => {
    cb.checked = checked
    cb.dispatchEvent(new Event('change'))
  })
}

window.toggleDescIndividual = (checked) => {
  if (checked) {
    // Al activar, copiar descripción general a todas las líneas que no tengan una propia
    const descGeneral = document.getElementById('pn-descripcion').value.trim().toUpperCase()
    if (descGeneral) {
      partidaLineas.forEach(l => { if (!l.descripcion) l.descripcion = descGeneral })
    }
  }
  renderLineas()
}

window.addLinea = () => {
  lineaCounter++
  const id = lineaCounter
  // Agregar al inicio (arriba) para que el dropdown no quede cortado
  partidaLineas.unshift({ id, cuenta_id:'', cuenta_codigo:'', cuenta_nombre:'', tipo:'debito', monto:0, centro_costo_id:'', descripcion:'', aplica_fiscal:true })
  renderLineas()
}

// ── TASA DE SEGURIDAD ──
// Al contador se le olvidaba siempre. Lo que sale del banco paga L. 2 por millar o
// fracción (L. 39,914.77 → 40 millares → L. 80): un débito a la cuenta de tasa de
// seguridad contra un crédito al mismo banco. Son dos líneas que siempre son iguales,
// así que se arman con un botón. Si la partida saca de más de un banco, pregunta cuál.
const BANCOS_PREFIJOS = ['110103', '110104'] // chequeras / ahorros y bancos
function esCuentaBanco(codigo) {
  return !!codigo && BANCOS_PREFIJOS.some(p => codigo === p || codigo.startsWith(p + '-'))
}
const TASA_SEG_POR_MILLAR = 2
const _esCtaTasaSeg = (c) => /TASA\s+(DE\s+)?SEGURIDAD|SEGURIDAD\s+POBLACIONAL/i.test(c?.nombre || '')

function _cuentaTasaSeguridad() {
  const guardado = localStorage.getItem('cta_tasa_seguridad')
  if (guardado) { const c = cuentasDetalle.find(x => x.codigo === guardado); if (c) return c }
  // Se prefiere la de gasto: puede existir también una de pasivo con el mismo nombre.
  const halladas = cuentasDetalle.filter(_esCtaTasaSeg)
  const gasto = halladas.filter(c => c.tipo === 'gasto')
  const hallada = gasto.length === 1 ? gasto[0] : (halladas.length === 1 ? halladas[0] : null)
  if (hallada) return hallada
  const lista = halladas.map(c => `${c.codigo} ${c.nombre}`).join('\n')
  const cod = prompt((lista ? `Hay varias cuentas de tasa de seguridad:\n${lista}\n\n` : 'No encontré la cuenta de TASA DE SEGURIDAD en el catálogo.\n\n') +
    'Escribí el código de la cuenta de gasto (se recuerda para la próxima):')
  if (!cod) return null
  const c = _impCuenta(_impCodigo(cod) || cod.trim())
  if (!c) { toast('No existe la cuenta ' + cod, 'error'); return null }
  localStorage.setItem('cta_tasa_seguridad', c.codigo)
  return c
}

window.agregarTasaSeguridad = () => {
  // Lo que sale de cada banco (Haber). Sin salidas no hay tasa que cobrar.
  const porBanco = new Map()
  for (const l of partidaLineas) {
    if (!esCuentaBanco(l.cuenta_codigo) || l.tipo !== 'credito' || !l.monto || l._tasaSeg) continue
    const b = porBanco.get(l.cuenta_codigo) || { linea: l, monto: 0 }
    b.monto = Math.round((b.monto + l.monto) * 100) / 100
    porBanco.set(l.cuenta_codigo, b)
  }
  if (!porBanco.size) { toast('La tasa de seguridad se cobra sobre lo que SALE del banco: no hay ningún banco en el Haber', 'error'); return }
  const cta = _cuentaTasaSeguridad()
  if (!cta) return
  let bancos = [...porBanco.values()]
  if (bancos.length > 1) {
    const txt = bancos.map((b, i) => `${i + 1}. ${b.linea.cuenta_codigo} ${b.linea.cuenta_nombre} · L. ${pnMiles(b.monto)}`).join('\n')
    const r = prompt(`La partida saca de ${bancos.length} bancos. ¿De cuál se cobra la tasa de seguridad?\n\n${txt}\n\nNúmero:`, '1')
    if (r == null) return
    const b = bancos[parseInt(r, 10) - 1]
    if (!b) { toast('Número inválido', 'error'); return }
    bancos = [b]
  }
  const banco = bancos[0]
  if (partidaLineas.some(l => l.cuenta_codigo === cta.codigo)) {
    if (!confirm(`Esta partida ya tiene una línea de ${cta.nombre}.\n\n¿Agregar otra?`)) return
  }
  const millares = Math.ceil(Math.round(banco.monto * 100) / 100000)
  const monto = millares * TASA_SEG_POR_MILLAR
  // El gasto lleva centro de costo: se toma el que más se repite en la partida.
  const veces = {}
  partidaLineas.forEach(l => { if (l.centro_costo_id) veces[l.centro_costo_id] = (veces[l.centro_costo_id] || 0) + 1 })
  const centro = Object.keys(veces).sort((a, b) => veces[b] - veces[a])[0] || ''
  const desc = document.getElementById('pn-desc-individual')?.checked ? 'TASA DE SEGURIDAD' : ''
  const fiscal = banco.linea.aplica_fiscal !== false
  partidaLineas.push(
    { id: ++lineaCounter, cuenta_id: cta.id, cuenta_codigo: cta.codigo, cuenta_nombre: cta.nombre, tipo: 'debito', monto,
      centro_costo_id: CUENTAS_CON_CENTRO.includes(cta.tipo) ? centro : '', descripcion: desc, aplica_fiscal: fiscal, _tasaSeg: true },
    { id: ++lineaCounter, cuenta_id: banco.linea.cuenta_id, cuenta_codigo: banco.linea.cuenta_codigo, cuenta_nombre: banco.linea.cuenta_nombre,
      tipo: 'credito', monto, centro_costo_id: banco.linea.centro_costo_id || '', descripcion: desc, aplica_fiscal: fiscal, _tasaSeg: true })
  renderLineas()
  calcTotales()
  toast(`Tasa de seguridad: L. ${pnMiles(monto)} (${millares} millares de L. ${pnMiles(banco.monto)})`, 'success')
}

// ── LÍNEA DE TARJETA DE CRÉDITO (desde el control de tarjetas) ──
// Las cuentas por pagar de cada tarjeta: "TARJETA DE CREDITO ADONY", etc.
window.cuentasTarjetaCredito = () => cuentasDetalle
  .filter(c => /TARJETA\s+DE\s+CREDITO/i.test(c.nombre || '') && /^2/.test(c.codigo || ''))
  .map(c => ({ codigo: c.codigo, nombre: c.nombre }))

// ¿Está abierto el editor de partidas? El botón de crear línea solo sirve ahí.
window.editorPartidaAbierto = () => !!document.getElementById('tbody-lineas')?.offsetParent

// Pone el cargo de la tarjeta en el Haber de la cuenta de la tarjeta, sin monto, y
// deja escrita la descripción ("CARGO TARJETA 6233 COMPRO JIMENA POSADAS") para que
// el auxiliar la complete. Usa la primera línea vacía si la hay.
// La frase va SOLO en esa línea: se enciende "descripción individual" sin copiar la
// general a las demás (toggleDescIndividual sí la copiaría y ensuciaba las otras).
window.agregarLineaTarjeta = (codigo, descripcion) => {
  const cta = cuentasDetalle.find(c => c.codigo === codigo)
  if (!cta) { toast('No existe la cuenta ' + codigo + ' en el catálogo', 'error'); return false }
  // Si la partida ya tiene descripción general, se le pega al final: CARGO TARJETA 6233
  // COMPRO JIMENA POSADAS · COMPRA DE GASOLINA
  const general = (document.getElementById('pn-descripcion')?.value || '').trim()
  const desc = [String(descripcion || '').trim(), general].filter(Boolean).join(' · ').toUpperCase() + ' '
  const datos = { cuenta_id: cta.id, cuenta_codigo: cta.codigo, cuenta_nombre: cta.nombre, tipo: 'credito', centro_costo_id: '', descripcion: desc }
  let l = partidaLineas.find(x => !x.cuenta_codigo && !x.monto)
  if (l) Object.assign(l, datos)
  else { l = { id: ++lineaCounter, monto: 0, aplica_fiscal: true, ...datos }; partidaLineas.unshift(l) }
  const chk = document.getElementById('pn-desc-individual')
  if (chk) chk.checked = true
  renderLineas()
  calcTotales()
  // El cursor queda al final de la descripción de la línea, para seguir escribiendo
  setTimeout(() => {
    const inp = document.querySelector(`[data-lid="${l.id}"]`)?.closest('tr')?.nextElementSibling?.querySelector('input')
    if (inp) { inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length) }
  }, 60)
  return true
}

window.removeLinea = (id) => {
  const l = partidaLineas.find(x => x.id === id)
  // No permitir eliminar línea de caja a usuarios no super_admin
  if (l && esCuentaCaja(l.cuenta_codigo) && currentProfile?.rol !== 'super_admin' && !(l.cuenta_codigo !== CUENTA_CAJA_CHICA && puedeBorradorCaja())) {
    toast('Solo Super Admin puede eliminar líneas de Caja General', 'error')
    return
  }
  partidaLineas = partidaLineas.filter(l => l.id !== id)
  renderLineas()
  calcTotales()
}

// ══════════════════════════════════════════════
// ═══  IMPORTAR LAS LÍNEAS DE LA PARTIDA DESDE EXCEL  ═══
// ══════════════════════════════════════════════
// Una partida larga —las 31 líneas de Tigo del mes, el combustible de la quincena—
// se tecleaba una por una. Esto lee la hoja y las deja puestas de un solo golpe.
//
// NO guarda nada: solo llena las líneas del formulario de Nueva Partida. El
// correlativo, el cuadre, los adjuntos y la aprobación siguen siendo los de siempre,
// y todavía se puede revisar y corregir todo antes de guardar.
//
// La cuenta se pone de tres formas y se combinan: una columna CUENTA en el Excel
// (línea por línea), una cuenta para todo el Debe y otra para todo el Haber. Manda la
// de la columna; las filas que la traigan vacía toman la del lado.
//
// Las columnas se adivinan al abrir pero quedan a la vista y se pueden cambiar. El
// importador de compras lee por posición fija y se descuadra calladito cada vez que
// alguien le mete una columna al reporte; acá al menos se ve qué se está leyendo.

let _impLin = null

const _impTxt = (v) => String(v == null ? '' : v).trim()
// Un monto puede venir como número de Excel o como texto con separador de miles.
// Lo que no parezca número da 0, no NaN: un NaN suelto descuadra la partida sin avisar.
const _impNum = (v) => {
  if (v == null || v === '') return 0
  if (typeof v === 'number') return isFinite(v) ? v : 0
  const n = parseFloat(String(v).replace(/[^\d.\-]/g, ''))
  return isFinite(n) ? n : 0
}
const _impEsNum = (v) => v != null && v !== '' &&
  (typeof v === 'number' || /^-?\s*[\d,]+(\.\d+)?\s*$/.test(String(v)))
// Qué cuentas llevan centro de costo. El centro dice en qué parte del negocio
// se gastó o se ganó, así que solo tiene sentido en las cuentas de resultado.
// Un saldo de banco o de tarjeta no se gasta en ningún lado: activo, pasivo y
// patrimonio van sin centro. Guardar la partida exige lo mismo (ver más abajo).
const CUENTAS_CON_CENTRO = ['gasto', 'ingreso', 'costo']

// El sufijo del catálogo tiene 2 o 3 dígitos según la familia: 610101-044 pero
// 620401-08. Antes esto rellenaba siempre a 3, así que las familias de 2 no
// casaban NUNCA: se escribía 620401-08 y se iba a buscar 620401-008, que no
// existe. Ahora se guarda lo que se escribió y es _impCuenta la que prueba las
// dos formas contra el catálogo. Con o sin guion, para no ser quisquilloso.
const _impCodigo = (v) => {
  const m = String(v == null ? '' : v).match(/\b(\d{6})\s*-\s*(\d{1,3})\b/)
  return m ? m[1] + '-' + m[2] : ''
}
// Resuelve un código contra el catálogo sin importar con cuántos ceros se haya
// escrito el sufijo: -8, -08 y -008 llegan todos a la misma cuenta. Devuelve la
// fila del catálogo, que es de donde sale el id que después se guarda.
const _impCuenta = (codigo) => {
  if (!codigo) return null
  const exacta = cuentasDetalle.find(c => c.codigo === codigo)
  if (exacta) return exacta
  const m = String(codigo).match(/^(\d{6})-(\d{1,3})$/)
  if (!m) return null
  const n = String(parseInt(m[2], 10))
  for (const suf of [n, n.padStart(2, '0'), n.padStart(3, '0')]) {
    const c = cuentasDetalle.find(x => x.codigo === m[1] + '-' + suf)
    if (c) return c
  }
  return null
}
// El centro de costo en el Excel se escribe a mano, así que se compara sin tildes
// ni mayúsculas, y vale tanto el código como el nombre.
const _impLlano = (s) => String(s == null ? '' : s).trim().toUpperCase()
  .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
const _impCentro = (v) => {
  const t = _impLlano(v)
  if (!t) return null
  const exacto = empresas.find(e => _impLlano(e.codigo) === t || _impLlano(e.nombre) === t)
  if (exacto) return exacto
  // Parcial solo si no hay duda: dos centros que se parezcan no se adivinan.
  const parciales = empresas.filter(e => _impLlano(e.nombre).includes(t))
  return parciales.length === 1 ? parciales[0] : null
}

// ── Adivinar qué es cada columna ──
// Primero por el encabezado, si la hoja trae uno. Si no, por lo que contienen: la
// primera columna de texto es la descripción y las dos primeras de números son Debe y
// Haber, en ese orden, que es como se escribe un asiento.
function _impLinAdivinar (filas) {
  const ancho = Math.max(...filas.map(f => (f || []).length), 0)
  const col = (i) => filas.map(f => (f || [])[i])
  const rol = new Array(ancho).fill('ignorar')

  const cab = filas[0] || []
  const pareceCab = cab.filter(c => _impTxt(c)).length >= 2 && !cab.some(c => _impEsNum(c))
  let desde = 0
  if (pareceCab) {
    desde = 1
    cab.forEach((c, i) => {
      const t = _impTxt(c).toUpperCase().replace(/[^A-ZÁÉÍÓÚÑ]/g, '')
      if (/DEBE|DEBITO|DÉBITO|CARGO/.test(t)) rol[i] = 'debe'
      else if (/HABER|CREDITO|CRÉDITO|ABONO/.test(t)) rol[i] = 'haber'
      else if (/CUENTA|CODIGO|CÓDIGO/.test(t)) rol[i] = 'cuenta'
      else if (/CENTRO|EMPRESA|SUCURSAL/.test(t)) rol[i] = 'centro'
      else if (/DESCRIPCION|DESCRIPCIÓN|CONCEPTO|DETALLE/.test(t)) rol[i] = 'descripcion'
    })
  }

  const libres = () => [...Array(ancho).keys()].filter(i => rol[i] === 'ignorar')
  if (!rol.includes('cuenta')) {
    const i = libres().find(i => {
      const llenas = col(i).slice(desde).filter(v => _impTxt(v))
      return llenas.length >= 2 && llenas.every(v => _impCodigo(v))
    })
    if (i != null) rol[i] = 'cuenta'
  }
  if (!rol.includes('centro')) {
    const i = libres().find(i => {
      const llenas = col(i).slice(desde).filter(v => _impTxt(v))
      return llenas.length >= 2 && llenas.every(v => _impCentro(v))
    })
    if (i != null) rol[i] = 'centro'
  }
  if (!rol.includes('descripcion')) {
    const i = libres().find(i => col(i).slice(desde).filter(v => _impTxt(v) && !_impEsNum(v)).length >= 2)
    if (i != null) rol[i] = 'descripcion'
  }
  // ── Debe y Haber ──
  // Se turnan: una fila trae uno o el otro, casi nunca los dos. Así que se elige el PAR
  // de columnas numéricas que más filas cubre con exactamente una de las dos, y la de
  // más a la izquierda es el Debe. Tomar las primeras dos numéricas no sirve: en la hoja
  // de Tigo la columna A trae el número de documento y se la llevaba como Debe solo por
  // venir primero, con lo que el Debe daba 185,400 en vez de 13,041.69.
  const esNum = (i, n) => _impEsNum((filas[n] || [])[i])
  const complementa = (ia, ib) => {
    let sola = 0, ambas = 0
    for (let n = desde; n < filas.length; n++) {
      const a = esNum(ia, n), b = esNum(ib, n)
      if (a && b) ambas++
      else if (a || b) sola++
    }
    return sola - ambas * 2
  }
  const candidatas = () => libres().filter(i => col(i).slice(desde).some(v => _impEsNum(v)))
  const mejorContra = (fijo, ladoIzq) => {
    let mejor = null
    for (const i of candidatas()) {
      const pts = ladoIzq ? complementa(i, fijo) : complementa(fijo, i)
      if (!mejor || pts > mejor.pts) mejor = { i, pts }
    }
    return mejor
  }
  if (!rol.includes('debe') && !rol.includes('haber')) {
    const cs = candidatas()
    let mejor = null
    for (let a = 0; a < cs.length; a++) {
      for (let b = a + 1; b < cs.length; b++) {
        const pts = complementa(cs[a], cs[b])
        if (!mejor || pts > mejor.pts) mejor = { a: cs[a], b: cs[b], pts }
      }
    }
    if (mejor) { rol[mejor.a] = 'debe'; rol[mejor.b] = 'haber' }
    else if (cs.length === 1) rol[cs[0]] = 'debe'
  } else if (!rol.includes('haber')) {
    const m = mejorContra(rol.indexOf('debe'), false)
    if (m) rol[m.i] = 'haber'
  } else if (!rol.includes('debe')) {
    const m = mejorContra(rol.indexOf('haber'), true)
    if (m) rol[m.i] = 'debe'
  }

  return { rol, desde }
}

window.abrirImportarLineas = () => {
  if (!cuentasDetalle.length) { toast('Todavía no cargó el catálogo de cuentas, probá en un momento', 'error'); return }
  _impLin = null
  document.getElementById('modal-imp-lineas')?.remove()
  const ov = document.createElement('div')
  ov.className = 'modal-backdrop open'
  ov.id = 'modal-imp-lineas'
  ov.innerHTML = `
    <div class="modal" style="width:min(1040px,96vw);max-height:92vh;display:flex;flex-direction:column">
      <div class="modal-title">Importar líneas desde Excel</div>
      <div style="font-size:12px;color:var(--text2);margin-bottom:14px;line-height:1.6">
        Una fila por línea del asiento, con <b>descripción</b>, <b>Debe</b> y <b>Haber</b> en columnas aparte.
        Si le ponés una columna de <b>cuenta</b>, manda esa; las filas que la dejés vacía toman la cuenta del lado
        que elijas acá abajo. Las líneas se agregan al formulario: <b>todavía no se guarda nada</b>.
      </div>
      <div style="margin-bottom:14px">
        <input type="file" id="implin-file" accept=".xlsx,.xls,.csv" onchange="_impLinArchivo(this)"
          style="font-size:12px;color:var(--text2)">
      </div>
      <div id="implin-cuerpo" style="flex:1;min-height:0;overflow:auto"></div>
      <div class="modal-actions">
        <button class="btn btn-ghost" onclick="document.getElementById('modal-imp-lineas').remove()">Cerrar</button>
        <button class="btn btn-gold" id="implin-btn" onclick="_impLinAgregar()" disabled>Agregar a la partida</button>
      </div>
    </div>`
  document.body.appendChild(ov)
}

window._impLinArchivo = async (input) => {
  const file = input.files && input.files[0]
  if (!file) return
  try {
    const buf = await file.arrayBuffer()
    const wb = XLSX.read(buf, { type: 'array' })
    const hoja = wb.SheetNames[0]
    const crudo = XLSX.utils.sheet_to_json(wb.Sheets[hoja], { header: 1, defval: null })
    const filas = crudo.filter(f => (f || []).some(c => _impTxt(c) !== ''))
    if (!filas.length) { toast('La hoja está vacía', 'error'); return }
    const { rol, desde } = _impLinAdivinar(filas)
    _impLin = { archivo: file.name, hoja, filas, rol, desde, ctaDebe: '', ctaHaber: '', centroTodas: '' }
  } catch (e) {
    toast('No se pudo leer el archivo: ' + (e.message || e), 'error')
    return
  }
  _impLinRender()
}

window._impLinSetRol = (i, valor) => {
  // Debe, Haber, cuenta y descripción son de a una: si se repite, la que lo tenía
  // antes se suelta. Si no, dos columnas pelearían por el mismo campo.
  if (valor !== 'ignorar') _impLin.rol = _impLin.rol.map(r => r === valor ? 'ignorar' : r)
  _impLin.rol[i] = valor
  _impLinRender()
}
window._impLinSetDesde = (v) => { _impLin.desde = Math.max(0, (parseInt(v, 10) || 1) - 1); _impLinRender() }
window._impLinSetCuenta = (lado, v) => {
  _impLin[lado === 'debe' ? 'ctaDebe' : 'ctaHaber'] = _impCodigo(v)
  _impLinRender()
}
window._impLinSetCentro = (v) => { _impLin.centroTodas = v || ''; _impLinRender() }

// Arma las líneas que se van a agregar, con la cuenta ya resuelta y de dónde salió,
// para poder mostrarlo en la tabla antes de meterlas al formulario.
function _impLinArmar () {
  const { filas, rol, desde, ctaDebe, ctaHaber, centroTodas } = _impLin
  const iDesc = rol.indexOf('descripcion'), iDebe = rol.indexOf('debe')
  const iHaber = rol.indexOf('haber'), iCta = rol.indexOf('cuenta')
  const iCentro = rol.indexOf('centro')
  const centroGeneral = centroTodas ? empresas.find(e => e.id === centroTodas) : null
  const out = []
  for (let n = desde; n < filas.length; n++) {
    const f = filas[n] || []
    const debe = iDebe >= 0 ? _impNum(f[iDebe]) : 0
    const haber = iHaber >= 0 ? _impNum(f[iHaber]) : 0
    const descripcion = iDesc >= 0 ? _impTxt(f[iDesc]).toUpperCase() : ''
    const delExcel = iCta >= 0 ? _impCodigo(f[iCta]) : ''
    const lado = debe > 0 ? 'debito' : haber > 0 ? 'credito' : ''
    const delLado = lado === 'debito' ? ctaDebe : lado === 'credito' ? ctaHaber : ''
    const codigo = delExcel || delLado
    const cuenta = codigo ? _impCuenta(codigo) : null
    // Si la cuenta no lleva centro, no se le pone ni el general ni el de la fila:
    // antes el centro general caía sobre las 12 líneas de la tarjeta y había que
    // sacarlo a mano una por una. Mientras la cuenta no se resuelva se deja pasar,
    // para no tapar el aviso de "centro que no existe".
    const llevaCentro = !cuenta || CUENTAS_CON_CENTRO.includes(cuenta.tipo)
    // Igual que la cuenta: manda lo que diga la fila; si viene vacía, el general.
    const centroTexto = iCentro >= 0 ? _impTxt(f[iCentro]) : ''
    const delTexto = centroTexto ? _impCentro(centroTexto) : null
    const centro = !llevaCentro ? null : (centroTexto ? delTexto : centroGeneral)
    out.push({
      fila: n + 1, descripcion, debe, haber, lado,
      monto: Math.round((debe > 0 ? debe : haber) * 100) / 100,
      codigo, origen: delExcel ? 'excel' : (codigo ? 'lado' : ''),
      cuenta,
      centro, centroTexto, centroMalo: !!centroTexto && !delTexto,
      sinCentroPorTipo: !!cuenta && !llevaCentro,
      ambos: debe > 0 && haber > 0,
      vacia: debe === 0 && haber === 0
    })
  }
  return out
}

function _impLinRender () {
  const cont = document.getElementById('implin-cuerpo')
  if (!cont || !_impLin) return
  const { filas, rol, desde } = _impLin
  const fmt = v => (v || 0).toLocaleString('es-HN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  const letra = (i) => String.fromCharCode(65 + i)
  const ROLES = [['ignorar', '—'], ['descripcion', 'Descripción'], ['debe', 'Debe'], ['haber', 'Haber'], ['cuenta', 'Cuenta']]

  const armadas = _impLinArmar()
  const usables = armadas.filter(l => !l.vacia && !l.ambos)
  const sumaDebe = Math.round(usables.filter(l => l.lado === 'debito').reduce((s, l) => s + l.monto, 0) * 100) / 100
  const sumaHaber = Math.round(usables.filter(l => l.lado === 'credito').reduce((s, l) => s + l.monto, 0) * 100) / 100
  const sinCuenta = usables.filter(l => !l.cuenta)
  const inexistentes = usables.filter(l => l.codigo && !l.cuenta)
  const ambos = armadas.filter(l => l.ambos)
  const vacias = armadas.filter(l => l.vacia)
  const sinDesc = usables.filter(l => !l.descripcion)
  const centroMalo = usables.filter(l => l.centroMalo)
  const conCentro = usables.filter(l => l.centro).length
  const sinPorTipo = usables.filter(l => l.sinCentroPorTipo).length
  const hayMontos = rol.includes('debe') || rol.includes('haber')

  const ck = (ok, bloquea, txt) => ({ ok, bloquea, txt })
  const checks = [
    ck(hayMontos, true, hayMontos ? 'Hay columna de montos' : 'Ninguna columna está marcada como Debe ni como Haber'),
    ck(usables.length > 0, true, usables.length ? `${usables.length} línea(s) para agregar` : 'No hay ninguna fila con monto'),
    ck(!ambos.length, true, ambos.length
      ? `${ambos.length} fila(s) traen monto en Debe Y en Haber a la vez (fila ${ambos.slice(0, 5).map(l => l.fila).join(', ')})`
      : 'Ninguna fila trae los dos lados'),
    ck(!sinCuenta.length, true, sinCuenta.length
      ? `${sinCuenta.length} línea(s) sin cuenta` + (inexistentes.length ? ` · ${inexistentes.length} con un código que no está en el catálogo` : '')
      : 'Todas las líneas tienen cuenta del catálogo'),
    ck(sumaDebe === sumaHaber, false, sumaDebe === sumaHaber
      ? `Cuadra: Debe L ${fmt(sumaDebe)} = Haber L ${fmt(sumaHaber)}`
      : `Debe L ${fmt(sumaDebe)} contra Haber L ${fmt(sumaHaber)} · diferencia L ${fmt(Math.abs(sumaDebe - sumaHaber))}. Se agregan igual, pero el formulario no deja guardar descuadrado.`),
    ck(!vacias.length, false, vacias.length ? `${vacias.length} fila(s) sin monto — se saltan` : 'Ninguna fila sin monto'),
    ck(!sinDesc.length, false, sinDesc.length ? `${sinDesc.length} línea(s) sin descripción — van a tomar la general de la partida` : 'Todas traen descripción'),
    // Bloquea: un centro escrito que no se reconoce se perdería calladito y la
    // línea entraría sin centro, que es justo lo que se quiso evitar al escribirlo.
    ck(!centroMalo.length, true, centroMalo.length
      ? `${centroMalo.length} línea(s) con un centro de costo que no existe: ${[...new Set(centroMalo.map(l => l.centroTexto))].slice(0, 3).join(', ')}`
      : conCentro ? `${conCentro} línea(s) con centro de costo`
        + (sinPorTipo ? ` · ${sinPorTipo} de activo/pasivo van sin centro, como corresponde` : '')
      : 'Sin centro de costo — se le puede poner después en el formulario')
  ]
  const bloqueado = checks.some(c => !c.ok && c.bloquea)

  const opciones = cuentasDetalle.map(c => `<option value="${escAttr(c.codigo + ' · ' + c.nombre)}"></option>`).join('')
  // Se muestra el código tal cual lo tiene el catálogo: si se tecleó 620401-008
  // y la cuenta es 620401-08, lo que queda a la vista es la del catálogo.
  const valorCta = (cod) => {
    if (!cod) return ''
    const c = _impCuenta(cod)
    return escAttr(c ? c.codigo + ' · ' + c.nombre : cod + ' · ')
  }

  cont.innerHTML = `
    <datalist id="implin-cuentas">${opciones}</datalist>
    <div style="font-size:11px;color:var(--text3);margin-bottom:10px">
      ${escAttr(_impLin.archivo)} · hoja "${escAttr(_impLin.hoja)}" · ${filas.length} fila(s) con datos
    </div>

    <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:flex-end;margin-bottom:14px">
      <div class="fld" style="flex:1 1 280px">
        <label>Cuenta para todo el Debe</label>
        <input type="text" list="implin-cuentas" value="${valorCta(_impLin.ctaDebe)}"
          onchange="_impLinSetCuenta('debe',this.value)" placeholder="Código o nombre" style="font-size:12px">
      </div>
      <div class="fld" style="flex:1 1 280px">
        <label>Cuenta para todo el Haber</label>
        <input type="text" list="implin-cuentas" value="${valorCta(_impLin.ctaHaber)}"
          onchange="_impLinSetCuenta('haber',this.value)" placeholder="Código o nombre" style="font-size:12px">
      </div>
      <div class="fld" style="flex:1 1 220px">
        <label>Centro de costo para todas</label>
        <select onchange="_impLinSetCentro(this.value)" style="font-size:12px">
          <option value="">— ninguno —</option>
          ${empresas.map(e => `<option value="${e.id}"${_impLin.centroTodas === e.id ? ' selected' : ''}>${escAttr(e.nombre)}</option>`).join('')}
        </select>
      </div>
      <div class="fld" style="flex:0 0 140px">
        <label>Empezar en la fila</label>
        <input type="number" min="1" value="${desde + 1}" onchange="_impLinSetDesde(this.value)" style="font-size:12px">
      </div>
    </div>

    <div style="font-size:12px;font-weight:500;margin-bottom:6px">Qué es cada columna</div>
    <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:14px">
      ${rol.map((r, i) => `<div style="display:flex;align-items:center;gap:5px;background:var(--bg3);border:0.5px solid var(--border);border-radius:var(--radius);padding:5px 8px">
          <span style="font-family:var(--mono);font-size:11px;color:var(--text3)">${letra(i)}</span>
          <select onchange="_impLinSetRol(${i},this.value)" style="font-size:11px;padding:3px 6px">
            ${ROLES.map(([v, t]) => `<option value="${v}"${r === v ? ' selected' : ''}>${t}</option>`).join('')}
          </select>
        </div>`).join('')}
    </div>

    <ul style="margin:0 0 14px;padding:0;list-style:none;font-size:12px;line-height:1.9">
      ${checks.map(c => `<li style="color:var(--${c.ok ? 'green' : c.bloquea ? 'red' : 'amber'})">${c.ok ? '✓' : c.bloquea ? '✗' : '⚠'} ${c.txt}</li>`).join('')}
    </ul>

    <div class="table-wrap">
      <table style="font-size:12px">
        <thead><tr>
          <th style="width:45px">Fila</th><th>Descripción</th>
          <th style="width:105px;text-align:right">Debe</th><th style="width:105px;text-align:right">Haber</th>
          <th style="width:250px">Cuenta</th><th style="width:130px">Centro</th>
        </tr></thead>
        <tbody>${armadas.map(l => {
          const fondo = l.ambos ? 'background:var(--red-soft)' : l.vacia ? 'opacity:.45' : (!l.cuenta ? 'background:var(--amber-soft)' : '')
          return `<tr style="${fondo}">
            <td style="font-family:var(--mono);color:var(--text3)">${l.fila}</td>
            <td>${escAttr(l.descripcion) || '<span style="color:var(--text3)">—</span>'}</td>
            <td style="text-align:right;font-family:var(--mono)">${l.debe ? fmt(l.debe) : ''}</td>
            <td style="text-align:right;font-family:var(--mono)">${l.haber ? fmt(l.haber) : ''}</td>
            <td style="font-size:11px">${l.vacia ? '<span style="color:var(--text3)">se salta</span>'
              : l.cuenta ? `<span style="font-family:var(--mono)">${l.cuenta.codigo}</span> ${escAttr(l.cuenta.nombre)}<span style="color:var(--text3)"> · ${l.origen === 'excel' ? 'del Excel' : 'del lado'}</span>`
              : l.codigo ? `<span style="color:var(--red)">${escAttr(l.codigo)} no está en el catálogo</span>`
              : '<span style="color:var(--amber)">falta la cuenta</span>'}</td>
            <td style="font-size:11px">${l.vacia ? ''
              : l.centro ? escAttr(l.centro.nombre)
              : l.centroMalo ? `<span style="color:var(--red)">${escAttr(l.centroTexto)} no existe</span>`
              : l.sinCentroPorTipo ? '<span style="color:var(--text3)">no lleva</span>'
              : '<span style="color:var(--text3)">—</span>'}</td>
          </tr>`
        }).join('')}</tbody>
      </table>
    </div>`

  const btn = document.getElementById('implin-btn')
  btn.disabled = bloqueado
  btn.textContent = bloqueado ? 'Corregí lo marcado en rojo' : `Agregar ${usables.length} línea(s) a la partida`
}

window._impLinAgregar = () => {
  const usables = _impLinArmar().filter(l => !l.vacia && !l.ambos && l.cuenta)
  if (!usables.length) return
  const archivo = _impLin.archivo
  // Se tira la línea en blanco que trae el formulario recién abierto: si no, queda
  // una fila sin cuenta ni monto estorbando arriba de las importadas.
  partidaLineas = partidaLineas.filter(l => l.cuenta_id || l.monto > 0)
  for (const l of usables) {
    lineaCounter++
    partidaLineas.push({
      id: lineaCounter,
      cuenta_id: l.cuenta.id,
      cuenta_codigo: l.cuenta.codigo,
      cuenta_nombre: l.cuenta.nombre,
      tipo: l.lado,
      monto: l.monto,
      centro_costo_id: l.centro ? l.centro.id : '',
      descripcion: l.descripcion,
      aplica_fiscal: true
    })
  }
  document.getElementById('modal-imp-lineas')?.remove()
  _impLin = null
  renderLineas()
  calcTotales()
  window.logActividad?.('partida_import', 'partidas', `${usables.length} línea(s) importadas de ${archivo}`)
  toast(`${usables.length} línea(s) agregadas · revisá el cuadre antes de guardar`, 'success')
}

// Filtro visual de líneas del asiento (no toca partidaLineas ni el cuadre)
window.aplicarFiltroLineas = () => {
  const q = (document.getElementById('pn-filtro-lineas')?.value || '').trim().toLowerCase()
  const tbody = document.getElementById('tbody-lineas')
  if (!tbody) return
  let visibles = 0, total = 0
  tbody.querySelectorAll('tr.linea-row').forEach(tr => {
    total++
    const txt = tr.getAttribute('data-busqueda') || ''
    const show = !q || txt.includes(q)
    tr.style.display = show ? '' : 'none'
    if (show) visibles++
    // ocultar también su fila de descripción individual (la siguiente hermana)
    const sig = tr.nextElementSibling
    if (sig && sig.classList.contains('linea-desc-row')) sig.style.display = show ? '' : 'none'
  })
  const info = document.getElementById('pn-filtro-info')
  if (info) info.textContent = q ? `${visibles} de ${total}` : ''
}

function renderLineas() {
  const tbody = document.getElementById('tbody-lineas')
  const esSuperAdmin = currentProfile?.rol === 'super_admin'
  const esAuxContable = currentProfile?.rol === 'aux_contable'
  const esDuenoCajaChica = ['aux_contable', 'contador'].includes(currentProfile?.rol)   // ambos manejan caja chica
  tbody.innerHTML = partidaLineas.map(l => {
    // Se pintan con separador de miles. Con montos de seis cifras, 103309.38 y
    // 103309.38 se ven casi iguales y es donde se cuelan los errores de carga.
    const debeVal = l.tipo === 'debito' && l.monto ? pnMiles(l.monto) : ''
    const haberVal = l.tipo === 'credito' && l.monto ? pnMiles(l.monto) : ''
    const esCaja = esCuentaCaja(l.cuenta_codigo)
    const esCajaChica = l.cuenta_codigo === CUENTA_CAJA_CHICA

    // ── Política de Caja General ──
    // Super Admin: control total (botones 💵 en debe y haber, puede editar todo)
    // Otros roles: pueden AGREGAR nuevas líneas de caja (solo ingreso/débito con conteo)
    //              NO pueden modificar líneas de caja que ya existían en la BD (_fromDB)
    // ── Política de Caja Chica ──
    // Aux. Contable y Contador: control total de caja chica (debe y haber)
    // Otros roles: solo débito en caja chica, haber bloqueado
    const borradorCaja = esCaja && !esCajaChica && puedeBorradorCaja()
    const cajaReadonly = esCaja && !esSuperAdmin && !(esCajaChica && esDuenoCajaChica) && l._fromDB && !borradorCaja

    let debeInput, haberInput

    if (esCajaChica && esDuenoCajaChica) {
      // Dueño de caja chica (aux_contable/contador): control total con botón 💵
      debeInput = `<div style="display:flex;gap:4px;align-items:center">
          <input type="text" inputmode="decimal" value="${debeVal}" placeholder="0.00"
            oninput="setDebe(${l.id},this.value)" onfocus="pnCrudo(this)" onblur="pnFormatear(this)" style="text-align:right;font-family:var(--mono);flex:1">
          <button onclick="openCajaDebe(${l.id})" title="Contar billetes" style="width:28px;height:28px;border-radius:6px;border:0.5px solid var(--green);background:transparent;color:var(--green);cursor:pointer;font-size:13px;flex-shrink:0"><svg class=ico aria-hidden=true><use href=#i-cash></use></svg></button>
        </div>`
      haberInput = `<div style="display:flex;gap:4px;align-items:center">
          <input type="text" inputmode="decimal" value="${haberVal}" placeholder="0.00"
            oninput="setHaber(${l.id},this.value)" onfocus="pnCrudo(this)" onblur="pnFormatear(this)" style="text-align:right;font-family:var(--mono);flex:1">
          <button onclick="openCajaHaber(${l.id})" title="Contar billetes" style="width:28px;height:28px;border-radius:6px;border:0.5px solid var(--red);background:transparent;color:var(--red);cursor:pointer;font-size:13px;flex-shrink:0"><svg class=ico aria-hidden=true><use href=#i-cash></use></svg></button>
        </div>`
    } else if (esCaja && esSuperAdmin && !esCajaChica) {
      // Super Admin: botones 💵 en ambos lados (solo caja general; la caja chica la cuenta su responsable)
      debeInput = `<div style="display:flex;gap:4px;align-items:center">
          <input type="text" inputmode="decimal" value="${debeVal}" placeholder="0.00"
            oninput="setDebe(${l.id},this.value)" onfocus="pnCrudo(this)" onblur="pnFormatear(this)" style="text-align:right;font-family:var(--mono);flex:1">
          <button onclick="openCajaDebe(${l.id})" title="Contar billetes" style="width:28px;height:28px;border-radius:6px;border:0.5px solid var(--green);background:transparent;color:var(--green);cursor:pointer;font-size:13px;flex-shrink:0"><svg class=ico aria-hidden=true><use href=#i-cash></use></svg></button>
        </div>`
      haberInput = `<div style="display:flex;gap:4px;align-items:center">
          <input type="text" inputmode="decimal" value="${haberVal}" placeholder="0.00"
            oninput="setHaber(${l.id},this.value)" onfocus="pnCrudo(this)" onblur="pnFormatear(this)" style="text-align:right;font-family:var(--mono);flex:1">
          <button onclick="openCajaHaber(${l.id})" title="Contar billetes" style="width:28px;height:28px;border-radius:6px;border:0.5px solid var(--red);background:transparent;color:var(--red);cursor:pointer;font-size:13px;flex-shrink:0"><svg class=ico aria-hidden=true><use href=#i-cash></use></svg></button>
        </div>`
    } else if (borradorCaja) {
      // Con permiso de borrador de caja: puede escribir ingreso y egreso, sin conteo de
      // billetes. La partida solo se puede guardar como borrador; la aprueba el Super Admin.
      debeInput = `<input type="text" inputmode="decimal" value="${debeVal}" placeholder="0.00"
          oninput="setDebe(${l.id},this.value)" onfocus="pnCrudo(this)" onblur="pnFormatear(this)" style="text-align:right;font-family:var(--mono)">`
      haberInput = `<input type="text" inputmode="decimal" value="${haberVal}" placeholder="0.00"
          oninput="setHaber(${l.id},this.value)" onfocus="pnCrudo(this)" onblur="pnFormatear(this)" style="text-align:right;font-family:var(--mono)"
          title="Egreso de caja: se guarda como borrador y lo aprueba el Super Admin">`
    } else if (esCaja && cajaReadonly) {
      // Otros roles editando partida existente con caja: solo lectura
      debeInput = `<input type="text" value="${debeVal}" placeholder="0.00" disabled
          style="text-align:right;font-family:var(--mono);opacity:0.6;cursor:not-allowed">`
      haberInput = `<input type="text" value="${haberVal}" placeholder="0.00" disabled
          style="text-align:right;font-family:var(--mono);opacity:0.6;cursor:not-allowed">`
    } else if (esCaja && !esSuperAdmin) {
      // Otros roles en partida nueva con caja: solo ingreso (débito) con botón 💵, haber bloqueado
      debeInput = `<div style="display:flex;gap:4px;align-items:center">
          <input type="text" inputmode="decimal" value="${debeVal}" placeholder="0.00"
            oninput="setDebe(${l.id},this.value)" onfocus="pnCrudo(this)" onblur="pnFormatear(this)" style="text-align:right;font-family:var(--mono);flex:1">
          <button onclick="openCajaDebe(${l.id})" title="Contar billetes" style="width:28px;height:28px;border-radius:6px;border:0.5px solid var(--green);background:transparent;color:var(--green);cursor:pointer;font-size:13px;flex-shrink:0"><svg class=ico aria-hidden=true><use href=#i-cash></use></svg></button>
        </div>`
      haberInput = `<input type="text" value="" placeholder="—" disabled
          style="text-align:right;font-family:var(--mono);opacity:0.4;cursor:not-allowed"
          title="Solo Super Admin puede registrar egresos de caja">`
    } else {
      // Cuentas normales (no caja)
      debeInput = `<input type="text" inputmode="decimal" value="${debeVal}" placeholder="0.00"
          oninput="setDebe(${l.id},this.value)" onfocus="pnCrudo(this)" onblur="pnFormatear(this)" style="text-align:right;font-family:var(--mono)">`
      haberInput = `<input type="text" inputmode="decimal" value="${haberVal}" placeholder="0.00"
          oninput="setHaber(${l.id},this.value)" onfocus="pnCrudo(this)" onblur="pnFormatear(this)" style="text-align:right;font-family:var(--mono)">`
    }

    // No permitir eliminar línea de caja a usuarios no super_admin en edición
    const deleteBtn = (cajaReadonly)
      ? `<span style="opacity:0.3;font-size:13px" title="No se puede eliminar línea de caja">🔒</span>`
      : `<button class="linea-del" onclick="removeLinea(${l.id})">✕</button>`

    // USD conversion row
    const showDescInd = document.getElementById('pn-desc-individual')?.checked
    const _busqDesc = `${l.cuenta_codigo || ''} ${l.cuenta_nombre || ''} ${l.descripcion || ''}`.toLowerCase()
    const descRow = showDescInd ? `
    <tr class="linea-desc-row" data-busqueda="${_busqDesc.replace(/"/g, '')}" style="border-top:none">
      <td colspan="6" style="padding:0 8px 8px 8px">
        <input type="text" value="${escAttr(l.descripcion || '')}" placeholder="Descripción de esta línea..."
          oninput="updLinea(${l.id},'descripcion',this.value)"
          style="text-transform:uppercase;font-size:11px;padding:4px 8px;width:100%;border:1px dashed var(--border);background:var(--bg2);color:var(--text2);border-radius:4px">
      </td>
    </tr>` : ''

    const _busq = `${l.cuenta_codigo || ''} ${l.cuenta_nombre || ''} ${l.descripcion || ''}`.toLowerCase()
    return `
    <tr class="linea-row" data-busqueda="${_busq.replace(/"/g, '')}"${cajaReadonly ? ' style="background:rgba(255,193,7,0.05)"' : ''}>
      <td>
        <div class="cuenta-wrap">
          <input type="text" value="${escAttr(l.cuenta_codigo ? l.cuenta_codigo + ' ' + l.cuenta_nombre : '')}" placeholder="Buscar cuenta..."
            onfocus="openCuentaDD(${l.id},this)" oninput="filterCuentas(${l.id},this.value)" data-lid="${l.id}" autocomplete="off"
            ${cajaReadonly ? 'disabled style="opacity:0.6;cursor:not-allowed"' : ''}>
          <div class="cuenta-dropdown" id="dd-${l.id}"></div>
        </div>
      </td>
      <td>
        <select onchange="updLinea(${l.id},'centro_costo_id',this.value)" ${cajaReadonly ? 'disabled style="opacity:0.6"' : ''}>
          <option value="">—</option>
          ${empresas.map(e => `<option value="${e.id}" ${l.centro_costo_id===e.id?'selected':''}>${e.nombre}</option>`).join('')}
        </select>
      </td>
      <td>${debeInput}</td>
      <td>${haberInput}</td>
      <td style="text-align:center">
        <input type="checkbox" class="fiscal-check" ${l.aplica_fiscal?'checked':''} onchange="updLinea(${l.id},'aplica_fiscal',this.checked)" ${cajaReadonly ? 'disabled' : ''}>
      </td>
      <td style="text-align:center">
        ${deleteBtn}
      </td>
    </tr>${descRow}`
  }).join('')
  if (typeof aplicarFiltroLineas === 'function') aplicarFiltroLineas()
}

// TC manual: se guarda en localStorage y persiste hasta que el usuario lo cambie
function fetchTCBac() {
  const stored = localStorage.getItem('contamax_tc_manual')
  window._lastTC = stored ? parseFloat(stored) : 26.7859
  const tcInput = document.getElementById('calc-usd-tc')
  if (tcInput) tcInput.value = window._lastTC
}
fetchTCBac()

// Guardar TC en localStorage mientras el usuario lo escribe (así persiste aunque
// refresque sin quitar el foco del campo)
document.addEventListener('input', (e) => {
  if (e.target.id === 'calc-usd-tc') {
    const val = parseFloat(e.target.value)
    if (val > 0) {
      localStorage.setItem('contamax_tc_manual', val.toString())
      window._lastTC = val
    }
  }
})

// ── Calculadora USD en partida ──
window.calcUSD = () => {
  const num = (id) => parseFloat(String(document.getElementById(id)?.value || '').replace(/[^\d.]/g, '')) || 0
  const monto = num('calc-usd-monto')
  const tc = num('calc-usd-tc')
  const resultado = Math.round(monto * tc * 100) / 100
  document.getElementById('calc-usd-result').textContent = 'L. ' + resultado.toLocaleString('es-HN', { minimumFractionDigits: 2, maximumFractionDigits: 4 })
}

window.copyCalcUSD = () => {
  const text = document.getElementById('calc-usd-result').textContent.replace('L. ', '').replace(/,/g, '')
  navigator.clipboard.writeText(text).then(() => toast('Copiado: ' + text, 'success')).catch(() => {
    // Fallback
    const el = document.createElement('textarea')
    el.value = text; document.body.appendChild(el); el.select(); document.execCommand('copy'); document.body.removeChild(el)
    toast('Copiado: ' + text, 'success')
  })
}

window.setDebe = (id, val) => {
  const l = partidaLineas.find(x => x.id === id)
  if (!l) return
  const v = pnNum(val)
  l.tipo = 'debito'
  l.monto = v
  // Si es cuenta de caja y se editó directo (sin botón 💵), limpiar billetes
  if (esCuentaCaja(l.cuenta_codigo)) { delete l.billetes }
  // Limpiar haber de esta línea
  const row = document.querySelector(`input[data-lid="${id}"]`)?.closest('tr')
  if (row) { const haberInput = row.querySelectorAll('input[inputmode="decimal"]')[1]; if (haberInput) haberInput.value = '' }
  calcTotales()
}

window.setHaber = (id, val) => {
  const l = partidaLineas.find(x => x.id === id)
  if (!l) return
  // Bloquear egreso de caja para no super_admin
  if (esCuentaCaja(l.cuenta_codigo) && currentProfile?.rol !== 'super_admin' && !(l.cuenta_codigo !== CUENTA_CAJA_CHICA && puedeBorradorCaja())) {
    toast('Solo Super Admin puede registrar egresos de Caja General', 'error')
    renderLineas()
    return
  }
  const v = pnNum(val)
  l.tipo = 'credito'
  l.monto = v
  // Si es cuenta de caja y se editó directo (sin botón 💵), limpiar billetes
  if (esCuentaCaja(l.cuenta_codigo)) { delete l.billetes }
  // Limpiar debe de esta línea
  const row = document.querySelector(`input[data-lid="${id}"]`)?.closest('tr')
  if (row) { const debeInput = row.querySelectorAll('input[inputmode="decimal"]')[0]; if (debeInput) debeInput.value = '' }
  calcTotales()
}

// ── Separador de miles en los montos de la partida ──
// Se muestra formateado y se edita crudo: formatear mientras se teclea mueve el
// cursor y es peor que no formatear. Al entrar al campo se limpia, al salir se
// vuelve a formatear.
function pnMiles(v) {
  const n = pnNum(v)
  if (!n) return ''
  return n.toLocaleString('es-HN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}
// Quita separadores antes de parsear. Sin esto, parseFloat('103,309.38') da 103.
function pnNum(v) {
  if (typeof v === 'number') return v
  const n = parseFloat(String(v == null ? '' : v).replace(/,/g, '').trim())
  return isNaN(n) ? 0 : n
}
window.pnCrudo = (inp) => {
  const n = pnNum(inp.value)
  inp.value = n ? String(n) : ''
  inp.select()
}
window.pnFormatear = (inp) => { inp.value = pnMiles(inp.value) }

window.updLinea = (id, field, val) => {
  const l = partidaLineas.find(x => x.id === id)
  if (!l) return
  if (field === 'monto') l[field] = Math.round(pnNum(val) * 100) / 100
  else if (field === 'aplica_fiscal') l[field] = val
  else l[field] = val
  calcTotales()
}

function calcTotales() {
  // El botón de tasa de seguridad solo aparece si la partida mueve un banco.
  const btnTasa = document.getElementById('pn-btn-tasa')
  if (btnTasa) btnTasa.style.display = partidaLineas.some(l => esCuentaBanco(l.cuenta_codigo) && l.monto) ? '' : 'none'
  const debitos = Math.round(partidaLineas.filter(l => l.tipo === 'debito').reduce((s, l) => s + (l.monto || 0), 0) * 100) / 100
  const creditos = Math.round(partidaLineas.filter(l => l.tipo === 'credito').reduce((s, l) => s + (l.monto || 0), 0) * 100) / 100
  const diff = Math.round(Math.abs(debitos - creditos) * 100) / 100
  document.getElementById('pn-tot-d').textContent = pnMiles(debitos) || '0.00'
  document.getElementById('pn-tot-c').textContent = pnMiles(creditos) || '0.00'
  const diffEl = document.getElementById('pn-diff')
  const balEl = document.getElementById('pn-balance')
  if (diff === 0 && debitos > 0) {
    diffEl.textContent = 'Cuadrada ✓'
    diffEl.style.color = 'var(--green)'
    balEl.textContent = `Cuadrada: L. ${pnMiles(debitos) || '0.00'}`
    balEl.style.color = 'var(--green)'
  } else {
    diffEl.textContent = `Diferencia: L. ${pnMiles(diff) || '0.00'}`
    diffEl.style.color = 'var(--red)'
    balEl.textContent = `Descuadre: L. ${pnMiles(diff) || '0.00'}`
    balEl.style.color = 'var(--red)'
  }
}

// Cuenta dropdown search
window.openCuentaDD = (lid, input) => {
  // Close any other open dropdowns first
  document.querySelectorAll('.cuenta-dropdown.open').forEach(d => d.classList.remove('open'))
  // Seleccionar todo el texto al enfocar (con timeout para que el clic del mouse no
  // deshaga la selección al soltar). Así, al hacer clic, se puede reemplazar la cuenta directo.
  setTimeout(() => { try { input.select() } catch (e) {} }, 0)
  filterCuentas(lid, input.value)
  positionDropdown(lid, input)
  document.getElementById('dd-' + lid).classList.add('open')
  // Close on outside click
  setTimeout(() => {
    const handler = (e) => {
      if (!e.target.closest('.cuenta-wrap')) {
        document.querySelectorAll('.cuenta-dropdown').forEach(d => d.classList.remove('open'))
        document.removeEventListener('click', handler)
      }
    }
    document.addEventListener('click', handler)
  }, 100)
}

function positionDropdown(lid, input) {
  const dd = document.getElementById('dd-' + lid)
  const rect = input.getBoundingClientRect()
  const ddHeight = 320
  const spaceBelow = window.innerHeight - rect.bottom
  const spaceAbove = rect.top

  if (spaceBelow < ddHeight && spaceAbove > spaceBelow) {
    // Abrir hacia arriba
    dd.style.bottom = (window.innerHeight - rect.top + 2) + 'px'
    dd.style.top = 'auto'
  } else {
    // Abrir hacia abajo (normal)
    dd.style.top = (rect.bottom + 2) + 'px'
    dd.style.bottom = 'auto'
  }
  dd.style.left = rect.left + 'px'
  dd.style.width = Math.max(rect.width, 340) + 'px'
}

window.filterCuentas = (lid, query) => {
  const dd = document.getElementById('dd-' + lid)
  const q = (query || '').toLowerCase()
  const filtered = cuentasDetalle.filter(c =>
    c.codigo.toLowerCase().includes(q) || c.nombre.toLowerCase().includes(q)
  ).slice(0, 30)
  dd.innerHTML = filtered.length ? filtered.map(c => `
    <div class="cuenta-opt" onclick="selectCuenta(${lid},'${c.id}','${c.codigo}','${c.nombre.replace(/'/g,'')}')">
      <span><span class="cc-code">${c.codigo}</span>${c.nombre}</span>
      <span class="cc-tipo">${c.tipo}</span>
    </div>`).join('') : '<div style="padding:12px;color:var(--text3);font-size:12px">No se encontraron cuentas</div>'
  dd.classList.add('open')
  // Reposition in case content scrolled
  const input = document.querySelector(`input[data-lid="${lid}"]`)
  if (input) positionDropdown(lid, input)
}

window.selectCuenta = (lid, cid, codigo, nombre) => {
  const l = partidaLineas.find(x => x.id === lid)
  if (l) {
    l.cuenta_id = cid; l.cuenta_codigo = codigo; l.cuenta_nombre = nombre
  }
  document.getElementById('dd-' + lid).classList.remove('open')
  renderLineas()
  calcTotales()
}

// ¿Se le puede quitar el adjunto a esta partida? El adjunto es el respaldo
// del asiento: sin él la partida queda sin comprobante. Solo super admin, y
// nunca en una partida ya aprobada o anulada: esas ya cerraron.
// Se mira _rolReal, no rol: app.js aliasa 'admin' a 'super_admin' para que
// los chequeos de la app lo acepten, pero en la base el candado es
// puede_ver_sensibles(), que pide super_admin de verdad. Con el alias, un
// admin vería el ✕ y la base se lo rechazaría.
function puedeQuitarAdjunto (partida) {
  if ((currentProfile?._rolReal || currentProfile?.rol) !== 'super_admin') return false
  return !['aprobada', 'anulada'].includes(partida?.estado)
}

window.eliminarAdjuntoPartida = async (path) => {
  if (!editingPartidaId) return
  const sb = getSb()
  // Se vuelve a preguntar aquí y no solo al dibujar el botón: el estado pudo
  // haber cambiado mientras la partida estaba abierta.
  const { data: partida, error: eLeer } = await sb.from('partidas_contables')
    .select('adjunto_url, estado, numero_partida').eq('id', editingPartidaId).single()
  if (eLeer || !partida) { toast('No se pudo leer la partida: ' + (eLeer?.message || ''), 'error'); return }
  if (!puedeQuitarAdjunto(partida)) {
    toast(currentProfile?.rol !== 'super_admin'
      ? 'Solo un super admin puede quitar el respaldo de una partida'
      : `La partida está ${partida.estado}: su respaldo ya no se puede quitar`, 'error')
    return
  }
  if (!confirm('¿Eliminar este adjunto?\n\nEs el respaldo del asiento y no se puede recuperar.')) return

  // Primero el archivo. Si falla, NO se toca la partida: dejarla sin el
  // enlace mientras el archivo sigue ahí la deja sin respaldo a la vista.
  const { error: eBorrar } = await sb.storage.from('facturas-compras').remove([path])
  if (eBorrar) { toast('No se pudo borrar el archivo: ' + eBorrar.message, 'error'); return }

  const paths = (partida.adjunto_url || '').split(',').filter(Boolean).map(p => p.trim())
  const updated = paths.filter(p => p !== path).join(',')
  const { error: eUpd } = await sb.from('partidas_contables')
    .update({ adjunto_url: updated || null }).eq('id', editingPartidaId)
  if (eUpd) {
    // El archivo ya no está: hay que decirlo, no dejarlo pasar en silencio.
    toast('El archivo se borró pero la partida quedó con el enlace viejo: ' + eUpd.message, 'error')
    return
  }
  logActividad('partida_adjunto_eliminado', 'partidas',
    `Partida #${partida.numero_partida || editingPartidaId}: se quitó un adjunto (${path})`, editingPartidaId)
  toast('Adjunto eliminado ✓', 'success')
  // Reload the partida to refresh adjuntos display
  editarPartida(editingPartidaId)
}

let _guardandoPartida = false
// Cuando el VIN escrito termina igual en más de un vehículo, hay que preguntar de
// cuál es. Devuelve un Map(choque → vehículo elegido, o null si se deja sin
// atribuir), o null si el usuario canceló para volver a corregir la descripción.
function vinElegirAmbiguos (pendientes, txtRes) {
  return new Promise(resolve => {
    const nom = v => `${v.marca || ''} ${v.modelo || ''} ${v.anio || ''} (${v.propietario})`.replace(/\s+/g, ' ').trim()
    const ov = document.createElement('div')
    ov.className = 'modal-backdrop open'
    ov.innerHTML = `
      <div class="modal" style="width:min(620px,95vw);max-height:88vh;display:flex;flex-direction:column">
        <div class="modal-header"><h3>VIN repetido · ¿de qué vehículo es?</h3></div>
        <div class="modal-body" style="flex:1;min-height:0;overflow:auto">
          <div style="font-size:13px;color:var(--text2);margin-bottom:12px">
            Más de un vehículo termina con esos dígitos. Elegí cuál y la descripción se corrige sola con el VIN que no se repite.
          </div>
          ${pendientes.map((c, i) => `
            <div style="border:1px solid var(--border);border-radius:8px;padding:10px;margin-bottom:10px">
              <div style="font-weight:600;margin-bottom:6px">En la partida dice "VIN ${c.num}"</div>
              ${c.cand.map((v, j) => `
                <label style="display:flex;gap:8px;align-items:center;padding:5px 0;cursor:pointer">
                  <input type="radio" name="vinamb-${i}" value="${j}" style="width:auto">
                  <span style="font-family:var(--mono);color:var(--gold)">VIN ${vinSufijoUnico(v.vin, vinCache)}</span>
                  <span style="font-size:13px">${nom(v)}</span>
                </label>`).join('')}
              <label style="display:flex;gap:8px;align-items:center;padding:5px 0;cursor:pointer;border-top:1px solid var(--border);margin-top:6px">
                <input type="radio" name="vinamb-${i}" value="" checked style="width:auto">
                <span style="font-size:13px;color:var(--text3)">Dejar sin atribuir — la partida queda en borrador</span>
              </label>
            </div>`).join('')}
          ${txtRes ? `<div style="font-size:12px;color:var(--text3);margin-top:4px">Estos se corrigen solos:<pre style="white-space:pre-wrap;margin:4px 0;font-family:var(--mono)">${txtRes}</pre></div>` : ''}
        </div>
        <div class="modal-actions">
          <button class="btn btn-ghost" data-cancelar>Cancelar y corregir</button>
          <button class="btn btn-gold" data-ok>Continuar</button>
        </div>
      </div>`
    ov.querySelector('[data-cancelar]').onclick = () => { ov.remove(); resolve(null) }
    ov.querySelector('[data-ok]').onclick = () => {
      const elec = new Map()
      pendientes.forEach((c, i) => {
        const sel = ov.querySelector(`input[name="vinamb-${i}"]:checked`)
        const j = (sel && sel.value !== '') ? Number(sel.value) : null
        elec.set(c, j == null ? null : c.cand[j])
      })
      ov.remove(); resolve(elec)
    }
    document.body.appendChild(ov)
  })
}

window.guardarPartida = async (estado) => {
  if (_guardandoPartida) return
  _guardandoPartida = true
  let lineasExistentesIds = new Set()   // ids de las líneas que ya estaban (solo al editar)
  // Deshabilitar botones para evitar doble click
  document.querySelectorAll('#view-partida-nueva .btn-gold, #view-partida-nueva .btn-green').forEach(b => b.disabled = true)
  try {
  const fecha = document.getElementById('pn-fecha').value
  let descripcion = document.getElementById('pn-descripcion').value.trim().toUpperCase()   // let: el candado de VIN puede corregirla
  const documento = document.getElementById('pn-documento').value.trim().toUpperCase()
  const tipo_origen = document.getElementById('pn-origen').value
  if (!fecha) { toast('Selecciona la fecha', 'error'); return }
  if (!descripcion) { toast('Ingresa una descripción', 'error'); return }
  // Antes una línea con monto pero sin cuenta se descartaba acá sin aviso y la
  // partida se grababa descuadrada (caso #5486: se perdieron dos CxC).
  const sinCuenta = partidaLineas.filter(l => !l.cuenta_id && l.monto > 0)
  if (sinCuenta.length) {
    toast(`Hay ${sinCuenta.length} línea(s) con monto pero sin cuenta: ` +
      sinCuenta.map(l => `${l.descripcion || 'sin descripción'} (L.${Number(l.monto).toFixed(2)})`).join(' · '), 'error')
    return
  }
  const lineasValidas = partidaLineas.filter(l => l.cuenta_id && l.monto > 0)
  if (lineasValidas.length < 2) { toast('Necesitas al menos 2 líneas con cuenta y monto', 'error'); return }
  // Validar centro de costo obligatorio para gastos, ingresos y costos
  for (const l of lineasValidas) {
    const cuenta = cuentasDetalle.find(c => c.id === l.cuenta_id)
    if (cuenta && CUENTAS_CON_CENTRO.includes(cuenta.tipo) && !l.centro_costo_id) {
      toast(`La cuenta ${l.cuenta_codigo} ${l.cuenta_nombre} es de tipo ${cuenta.tipo} y requiere centro de costo`, 'error')
      return
    }
  }
  const debitos = Math.round(lineasValidas.filter(l => l.tipo === 'debito').reduce((s, l) => s + l.monto, 0) * 100) / 100
  const creditos = Math.round(lineasValidas.filter(l => l.tipo === 'credito').reduce((s, l) => s + l.monto, 0) * 100) / 100
  if (estado === 'aprobada' && debitos !== creditos) {
    toast(`La partida no cuadra: Débitos L.${debitos.toFixed(2)} ≠ Créditos L.${creditos.toFixed(2)}`, 'error'); return
  }

  // ── CANDADO DE VIN AMBIGUO ──
  // Si una descripción dice "VIN 1983" pero hay dos vehículos cuyo VIN termina en 1983,
  // el gasto no se puede atribuir: los reportes se lo cargarían a ambos. El buscador ya
  // inserta un sufijo largo, pero la descripción también se escribe a mano, así que se
  // valida acá, que es por donde pasa todo.
  // Antes solo avisaba y "Aceptar" guardaba SIN corregir (la descripción quedaba con el
  // VIN ambiguo). Ahora, si se puede deducir el vehículo (propietario, modelo o fecha en
  // el texto), ofrece corregir la descripción sola; si no, pide corregirla a mano.
  await ensureVinCache()
  if (vinCache && vinCache.length) {
    const reVin = /\bVIN\s*[:#-]?\s*(\d{4,17})\b/gi
    const choques = []   // { donde: 'enc' | línea, num, cand, deduc }
    const revisar = (donde, txt, contexto) => {
      for (const m of String(txt || '').matchAll(reVin)) {
        const num = m[1]
        const cand = vinCache.filter(v => String(v.vin || '').endsWith(num))
        if (cand.length > 1 && !choques.some(c => c.donde === donde && c.num === num)) {
          choques.push({ donde, num, cand, deduc: vinDeducir(`${txt} ${contexto}`, cand, fecha) })
        }
      }
    }
    revisar('enc', descripcion, '')
    for (const l of lineasValidas) if (l.descripcion) revisar(l, l.descripcion, descripcion)
    if (choques.length) {
      const resueltos = choques.filter(c => c.deduc)
      const pendientes = choques.filter(c => !c.deduc)
      const nombre = v => `${v.marca || ''} ${v.modelo || ''} ${v.anio || ''} (${v.propietario})`.replace(/\s+/g, ' ').trim()
      const txtRes = resueltos.map(c => {
        const nuevo = vinSufijoUnico(c.deduc.v.vin, vinCache)
        return `• "VIN ${c.num}" → "VIN ${nuevo}"  ${nombre(c.deduc.v)}  [por ${c.deduc.por}]`
      }).join('\n')
      const txtPend = pendientes.map(c =>
        `• "VIN ${c.num}" → ${c.cand.length} vehículos:\n` +
        c.cand.map(v => `     VIN ${vinSufijoUnico(v.vin, vinCache)}  ${nombre(v)}`).join('\n')
      ).join('\n')
      let aplicar = false
      let sinAtribuir = 0
      if (!pendientes.length) {
        aplicar = confirm(`VIN repetido en la partida: otro vehículo termina con los mismos dígitos.\n\n` +
          `Se va a corregir así:\n${txtRes}\n\nAceptar = corregir y guardar\nCancelar = volver a la partida sin guardar`)
        if (!aplicar) return
      } else {
        // Antes esto era un confirm de dos opciones: volver a corregir a mano, o
        // guardar "así". Y "así" guardaba con el estado que se había pulsado: si era
        // Aprobar, la partida quedaba APROBADA con el gasto sin atribuir a ningún
        // vehículo, que es justo lo que el aviso quería evitar.
        // Ahora se elige el vehículo de la lista; lo que quede sin elegir manda la
        // partida a borrador en vez de aprobarse incompleta.
        const elec = await vinElegirAmbiguos(pendientes, txtRes)
        if (!elec) return
        for (const c of pendientes) {
          const v = elec.get(c)
          if (v) resueltos.push({ donde: c.donde, num: c.num, deduc: { v, por: 'elegido a mano' } })
          else sinAtribuir++
        }
        aplicar = resueltos.length > 0
      }
      if (sinAtribuir && estado === 'aprobada') {
        estado = 'borrador'
        toast(`La partida queda en BORRADOR: ${sinAtribuir} VIN sin atribuir a un vehículo. Corregí la descripción y aprobala.`, 'error')
      }
      if (aplicar) {
        for (const c of resueltos) {
          const nuevo = vinSufijoUnico(c.deduc.v.vin, vinCache)
          if (c.donde === 'enc') {
            descripcion = vinReemplazar(descripcion, c.num, nuevo)
            const inp = document.getElementById('pn-descripcion'); if (inp) inp.value = descripcion
          } else {
            c.donde.descripcion = vinReemplazar(c.donde.descripcion, c.num, nuevo)
          }
        }
        renderLineas()
      }
    }
  }

  // ── CANDADO DEL CONTEO DE BILLETES ──
  // Los billetes de una línea de caja TIENEN que sumar el monto de esa línea.
  // Si no, el arqueo miente en silencio y aparece un faltante o sobrante fantasma
  // (fue exactamente lo que pasó con las partidas #940 y #2048). Se frena el guardado
  // ANTES de escribir nada en la base.
  const _descuadres = lineasValidas
    .filter(l => l.billetes && esCuentaCaja(l.cuenta_codigo))
    .map(l => {
      const suma = DENOMINACIONES.reduce((s, d) => s + (l.billetes[d] || 0) * d, 0) + (parseFloat(l.billetes._cheques) || 0)
      return { l, suma, dif: Math.round(((parseFloat(l.monto) || 0) - suma) * 100) / 100 }
    })
    .filter(x => Math.abs(x.dif) > 0.01)

  // Se usa aquí y más abajo (aviso de líneas de caja sin contar): fuera del if
  const fmtL = v => 'L. ' + (v || 0).toLocaleString('es-HN', { minimumFractionDigits: 2 })
  if (_descuadres.length) {
    const det = _descuadres.map(x =>
      `· ${x.l.cuenta_codigo} · ${x.l.descripcion || 'sin descripción'}\n  monto ${fmtL(parseFloat(x.l.monto))} — los billetes suman ${fmtL(x.suma)}`
    ).join('\n')
    alert(`El conteo de billetes no cuadra con el monto de la línea:\n\n${det}\n\nVolvé a contar los billetes con el botón 💵 antes de guardar.\nSi se guarda así, el arqueo te va a marcar un faltante o sobrante que no existe.`)
    return
  }

  // ── VALIDACIÓN DE UNIDADES (VIN, TAXI, VIP) EN DESCRIPCIÓN ──
  if (estado === 'aprobada') {
    const textosBuscar = [descripcion, ...lineasValidas.map(l => l.descripcion || '')]
    const refsEncontradas = []

    // Prefijos soportados:
    //   VIN 1234, VIN_1234              → vehiculos_vin
    //   T_1234, T_ARNOL                 → unidades_taxis (solo con guion bajo, evita TARJETA, TRASLADO)
    //   TAXI 1234, TAXI_ARNOL           → unidades_taxis
    //   VIP 1234, VIP_ARNOL             → unidades_taxis
    //   TAXI VIP 1234                   → unidades_taxis
    // Códigos pueden ser numéricos (01005) o alfanuméricos (ARNOL, J1791)
    const prefixPattern = /(?:(?:^|[\s,;(])TAXI[\s_]VIP[\s_]([A-Z0-9]+))|(?:(?:^|[\s,;(])TAXI[\s_]([A-Z0-9]+))|(?:(?:^|[\s,;(])VIP[\s_]([A-Z0-9]+))|(?:(?:^|[\s,;(])VIN[\s_]([A-Z0-9]+))|(?:(?:^|[\s,;(])T[_]([A-Z0-9]+))|(?:(?:^|[\s,;(])T\s([A-Z0-9]+))/gi
    for (const txt of textosBuscar) {
      if (!txt) continue
      const matches = txt.matchAll(prefixPattern)
      for (const m of matches) {
        const raw = (m[1] || m[2] || m[3] || m[4] || m[5] || m[6] || '').trim()
        if (!raw) continue
        const tipo = m[4] ? 'VIN' : 'TAXI'
        if (!refsEncontradas.some(r => r.raw === raw && r.tipo === tipo)) {
          refsEncontradas.push({ tipo, raw })
        }
      }
    }

    if (refsEncontradas.length > 0) {
      const errores = []
      for (const ref of refsEncontradas) {
        if (ref.tipo === 'VIN') {
          // Buscar por últimos dígitos en vehiculos_vin
          const { data: vinData } = await sb.from('vehiculos_vin')
            .select('vin, propietario')
            .eq('activo', true)
            .ilike('vin', `%${ref.raw}`)
            .limit(1)
          if (!vinData?.length) errores.push(`VIN ${ref.raw} no existe en la tabla de vehículos`)
        } else {
          // TAXI/VIP: buscar primero en unidades_taxis (registro numérico), luego en prestamos_taxis (codigo alfanumérico)
          let encontrado = false
          const regNum = parseInt(ref.raw)
          if (!isNaN(regNum) && String(regNum) === ref.raw.replace(/^0+/, '')) {
            const { data } = await sb.from('unidades_taxis')
              .select('registro')
              .eq('registro', regNum)
              .eq('activo', true)
              .limit(1)
            if (data?.length) encontrado = true
          }
          if (!encontrado) {
            // Buscar por codigo en prestamos_taxis (ARNOL, J1791, 01005, etc.)
            const { data } = await sb.from('prestamos_taxis')
              .select('codigo')
              .eq('activo', true)
              .ilike('codigo', ref.raw)
              .limit(1)
            if (data?.length) encontrado = true
          }
          if (!encontrado) errores.push(`TAXI ${ref.raw} no existe en unidades ni en financiamiento`)
        }
      }

      if (errores.length > 0) {
        toast(`⚠️ ${errores.join(' · ')} — Partida guardada como borrador`, 'error')
        estado = 'borrador'
      }
    }
  }

  // ── CONTROL DE CAJA GENERAL ──
  const tocaCaja = partidaAfectaCajaGeneral(lineasValidas)
  const hayEgresoCaja = tieneEgresoCaja(lineasValidas)
  const esSuperAdmin = currentProfile.rol === 'super_admin'
  const esAuxContable = currentProfile.rol === 'aux_contable'
  const esDuenoCajaChica = ['aux_contable', 'contador'].includes(currentProfile.rol)   // ambos manejan caja chica

  // Egreso de Caja General: solo super_admin
  const hayEgresoCajaGeneral = lineasValidas.some(l => lineaAfectaCaja(l) && l.tipo === 'credito' && l.monto > 0 && l.cuenta_codigo !== CUENTA_CAJA_CHICA)
  if (hayEgresoCajaGeneral && !esSuperAdmin) {
    if (!puedeBorradorCaja()) {
      toast('Solo el Super Admin puede registrar egresos de Caja General (créditos a caja)', 'error')
      return
    }
    // Con la casilla "guardar egresos de caja como borrador": se guarda, pero nunca aprobada.
    if (estado === 'aprobada') toast('Tiene egresos de Caja General: se guarda como BORRADOR. La aprueba el Super Admin.', 'info')
    estado = 'borrador'
  }

  // Egreso de Caja Chica: aux_contable, contador o super_admin
  const hayEgresoCajaChica = lineasValidas.some(l => l.cuenta_codigo === CUENTA_CAJA_CHICA && l.tipo === 'credito' && l.monto > 0)
  if (hayEgresoCajaChica && !esDuenoCajaChica && !esSuperAdmin) {
    toast('Solo Aux. Contable, Contador o Super Admin pueden registrar egresos de Caja Chica', 'error')
    return
  }

  let estadoFinal = estado
  if (tocaCaja && estado === 'aprobada') {
    // TODAS las líneas de caja necesitan su conteo, no una cualquiera.
    //
    // Antes esto medía `lineasCajaConBilletes.length > 0`: alcanzaba con contar UNA
    // línea para que la partida entera quedara aprobada, y el resto del efectivo
    // entraba sin que nadie lo verificara. Así se aprobó la #5726 (CARGOS TRUCHA):
    // 4 líneas de caja y solo la de cafetería contada, las otras tres —L.655,
    // L.422 y L.120— pasaron sin respaldo. El arqueo de ese día cuadra contra
    // dinero que nadie contó, que es justo lo que el conteo existe para evitar.
    //
    // Super Admin con TODAS contadas → aprobada
    // Dueño de caja chica con TODAS contadas y sin tocar caja general → aprobada
    // Cualquier otro caso → pendiente_caja
    const lineasCaja = lineasValidas.filter(l => esCuentaCaja(l.cuenta_codigo) && (parseFloat(l.monto) || 0) > 0)
    const sinConteo = lineasCaja.filter(l => !l.billetes)
    const todasContadas = lineasCaja.length > 0 && sinConteo.length === 0
    const soloCajaChica = !lineasCaja.some(l => l.cuenta_codigo !== CUENTA_CAJA_CHICA)
    if (esSuperAdmin && todasContadas) {
      estadoFinal = 'aprobada'
    } else if (esDuenoCajaChica && todasContadas && soloCajaChica) {
      estadoFinal = 'aprobada'
    } else {
      estadoFinal = 'pendiente_caja'
      // Que no se entere de casualidad: si quiso aprobar y no se pudo, se le dice
      // exactamente cuáles líneas le faltan por contar.
      if (sinConteo.length) {
        const cuales = sinConteo.map(l => `${l.cuenta_codigo} ${fmtL(parseFloat(l.monto) || 0)}`).join(' · ')
        toast(`Queda PENDIENTE DE CAJA: falta contar ${sinConteo.length} línea(s) de caja — ${cuales}. Contalas con el botón de billetes y volvé a guardar.`, 'error')
      }
    }
  }

  // ── CONTROL CAJA CHICA: partidas de otros usuarios quedan pendientes para el auxiliar ──
  const tocaCajaChica = lineasValidas.some(l => l.cuenta_codigo === CUENTA_CAJA_CHICA && l.monto > 0)
  if (tocaCajaChica && !esDuenoCajaChica && !esSuperAdmin && estado === 'aprobada') {
    estadoFinal = 'pendiente_caja'
  }

  // Partida NUEVA desde una factura pendiente: si ese documento ya tiene partida
  // viva, se está contabilizando dos veces la misma compra (#8158 / #8162).
  if (!editingPartidaId && window._facturaContadoId && documento) {
    if (await _avisoFacturaRepetida(documento, window._facturaContadoId, true)) return
  }

  let partidaId = editingPartidaId

  if (editingPartidaId) {
    // ── ACTUALIZAR partida existente ──
    // Preserve original tipo_origen if it was set by an import and form field is empty
    const originalPartida = allPartidas.find(p => p.id === editingPartidaId)
    const tipoOrigenFinal = tipo_origen || originalPartida?.tipo_origen || ''
    const updateData = {
      tipo_origen: tipoOrigenFinal, descripcion, numero_documento: documento || null,
      fecha_partida: fecha, estado: estadoFinal, total: debitos,
      aprobada_at: estadoFinal === 'aprobada' ? new Date().toISOString() : null,
      aprobada_por: estadoFinal === 'aprobada' ? currentProfile.id : null
    }
    // Si auxiliar modifica, registrar quién y cuándo
    if (esAuxContable) {
      updateData.modificada_por = currentProfile.id
      updateData.modificada_at = new Date().toISOString()
      // Si la partida ya estaba aprobada, pasa a borrador para re-aprobación
      if (originalPartida?.estado === 'aprobada' && estadoFinal === 'aprobada' && !tienePermEspecial('perm-aprobar-partidas')) {
        updateData.estado = 'borrador'
        updateData.aprobada_at = null
        updateData.aprobada_por = null
        estadoFinal = 'borrador'
      }
    }
    const { error: pErr } = await sb.from('partidas_contables').update(updateData).eq('id', editingPartidaId)
    if (pErr) { toast('Error: ' + pErr.message, 'error'); return }

    // ── BITÁCORA: detectar cambios antes de borrar líneas viejas ──
    try {
      const { data: lineasAntes } = await sb.from('lineas_partida').select('cuenta_codigo, cuenta_nombre, monto, tipo, descripcion').eq('partida_id', editingPartidaId)
      if (lineasAntes?.length) {
        // ── DIFF POR CONTENIDO, NO POR POSICIÓN NI POR CUENTA ──
        // Una partida tiene muchas líneas con la misma cuenta+tipo
        // (ej: 8 líneas de 110103-001 D). Comparar por cuenta+tipo
        // hacía que todas se midieran contra la primera línea nueva
        // y salieran como "modificadas" sin haber cambiado.
        // Ahora: se cancelan las idénticas y solo se reporta el resto.
        const cambios = []
        const norm = s => String(s || '').trim().replace(/\s+/g, ' ').toUpperCase()
        const lado = l => ({
          codigo: l.cuenta_codigo, nombre: l.cuenta_nombre,
          monto: parseFloat(l.monto) || 0, tipo: l.tipo,
          desc: l.descripcion || ''
        })
        const antes = (lineasAntes || []).map(lado)
        const despues = lineasValidas.map(lado)
        const sig = l => l.tipo === 'debito' ? 'D' : 'H'
        // huella completa: dos líneas con la misma huella son la misma
        const huella = l => `${l.codigo}|${l.tipo}|${l.monto.toFixed(2)}|${norm(l.desc)}`

        // 1) cancelar las que aparecen igual de los dos lados
        const bolsa = new Map()
        despues.forEach(d => {
          const k = huella(d)
          if (!bolsa.has(k)) bolsa.set(k, [])
          bolsa.get(k).push(d)
        })
        const restoAntes = []
        antes.forEach(a => {
          const arr = bolsa.get(huella(a))
          if (arr && arr.length) arr.shift()   // idéntica: no es un cambio
          else restoAntes.push(a)
        })
        const restoDespues = []
        bolsa.forEach(arr => arr.forEach(d => restoDespues.push(d)))

        // 2) de lo que sobra, emparejar lo que es la misma línea editada
        const usado = new Array(restoDespues.length).fill(false)
        const sobraAntes = []
        restoAntes.forEach(a => {
          // mismo concepto y cuenta, cambió el monto
          let i = restoDespues.findIndex((d, k) => !usado[k] &&
            d.codigo === a.codigo && d.tipo === a.tipo && norm(d.desc) === norm(a.desc))
          // misma cuenta y monto, cambió el concepto
          if (i < 0) i = restoDespues.findIndex((d, k) => !usado[k] &&
            d.codigo === a.codigo && d.tipo === a.tipo && Math.abs(d.monto - a.monto) <= 0.01)
          if (i < 0) { sobraAntes.push(a); return }
          usado[i] = true
          const d = restoDespues[i]
          if (Math.abs(a.monto - d.monto) > 0.01) {
            cambios.push(`(~) ${a.codigo} ${sig(a)} L.${a.monto.toFixed(2)} → L.${d.monto.toFixed(2)}`)
          } else {
            cambios.push(`(~) ${a.codigo} ${sig(a)} L.${a.monto.toFixed(2)} concepto: "${a.desc}" → "${d.desc}"`)
          }
        })

        // 3) lo que quedó sin pareja son altas y bajas reales
        sobraAntes.forEach(a => {
          cambios.push(`(-) ${a.codigo} ${sig(a)} L.${a.monto.toFixed(2)}`)
        })
        restoDespues.forEach((d, k) => {
          if (!usado[k]) cambios.push(`(+) ${d.codigo} ${sig(d)} L.${d.monto.toFixed(2)}`)
        })
        // Cambio de encabezado
        if (originalPartida && originalPartida.descripcion !== descripcion) {
          cambios.push(`Desc: "${originalPartida.descripcion}" → "${descripcion}"`)
        }
        // Si no quedó ningún cambio real, no se registra el evento:
        // guardar sin tocar nada no debería dejar rastro de modificación.
        if (cambios.length) {
          const MAX = 8
          const txt = cambios.length > MAX
            ? cambios.slice(0, MAX).join(' | ') + ` | …y ${cambios.length - MAX} cambio(s) más`
            : cambios.join(' | ')
          logActividad('partida_modificada', 'partidas', `Partida #${originalPartida?.numero_partida || '?'}: ${txt}`, editingPartidaId)
        }
      }
    } catch(e) { /* silent */ }

    // ── NO se borran las líneas ──
    // Antes acá había un DELETE de todas las líneas de la partida, seguido de un
    // INSERT completo más abajo. Eso le daba UUID nuevo a cada línea, aunque su
    // contenido no hubiera cambiado, y con el id viejo se iban los flags:
    // `pagado` y `pagado_partida_num` (movimientos ya pagados volvían a
    // Pendiente y podían pagarse dos veces), `centralizado`, `grupo_conciliacion`,
    // y las selecciones guardadas de CxP quedaban apuntando al vacío.
    // Ahora se reconcilia más abajo: UPDATE a las que siguen, INSERT a las
    // nuevas, DELETE solo a las que el usuario quitó.
    const { data: _lexist, error: _lexErr } = await sb.from('lineas_partida')
      .select('id').eq('partida_id', editingPartidaId)
    if (_lexErr) { toast('Error al leer líneas: ' + _lexErr.message, 'error'); return }
    lineasExistentesIds = new Set((_lexist || []).map(x => x.id))
  } else {
    // ── CREAR partida nueva ──
    // Correlativo atómico (evita duplicados por concurrencia)
    const nuevoNumero = await window.siguienteNumeroPartida()

    const { data: partida, error: pErr } = await sb.from('partidas_contables').insert({
      centro_costo_id: null,
      numero_partida: nuevoNumero,
      generada_por: currentProfile.id,
      tipo_origen, descripcion, numero_documento: documento || null,
      fecha_partida: fecha, estado: estadoFinal, total: debitos,
      aprobada_at: estadoFinal === 'aprobada' ? new Date().toISOString() : null,
      aprobada_por: estadoFinal === 'aprobada' ? currentProfile.id : null
    }).select('id').single()
    if (pErr) { toast('Error: ' + pErr.message, 'error'); return }
    partidaId = partida.id
  }

  // ── SUBIR ADJUNTOS (múltiples archivos) ──
  const adjuntoFiles = document.getElementById('pn-adjunto')?.files
  if (adjuntoFiles?.length && partidaId) {
    const paths = []
    for (let i = 0; i < adjuntoFiles.length; i++) {
      const file = adjuntoFiles[i]
      const ext = file.name.split('.').pop().toLowerCase()
      // El nombre lleva la hora: antes era partidaId_1, partidaId_2… y el
      // contador arrancaba de nuevo en cada guardado. Al agregarle un segundo
      // adjunto a una partida que ya tenía uno, se escribía otra vez
      // partidaId_1 y (con upsert) PISABA el primero: la partida mostraba dos
      // adjuntos y los dos eran el mismo archivo, el viejo perdido.
      const path = `partidas/${partidaId}_${Date.now()}_${i + 1}.${ext}`
      const { error: upErr } = await sb.storage.from('facturas-compras').upload(path, file, { upsert: true })
      if (upErr) {
        toast(`Error subiendo ${file.name}: ${upErr.message}`, 'error')
      } else {
        paths.push(path)
      }
    }
    if (paths.length) {
      // Concatenar con adjuntos existentes si hay
      const { data: existing } = await sb.from('partidas_contables').select('adjunto_url').eq('id', partidaId).single()
      const existingPaths = existing?.adjunto_url ? existing.adjunto_url.split(',').filter(Boolean) : []
      const allPaths = [...existingPaths, ...paths].join(',')
      await sb.from('partidas_contables').update({ adjunto_url: allPaths }).eq('id', partidaId)
      toast(`${paths.length} adjunto(s) guardado(s) ✓`, 'success')
    }
  } else if (!adjuntoFiles?.length && window._facturaFotoUrl && partidaId && !editingPartidaId) {
    // ── COPIAR IMAGEN DE FACTURA como adjunto de la partida ──
    await sb.from('partidas_contables').update({ adjunto_url: window._facturaFotoUrl }).eq('id', partidaId)
  }
  window._facturaFotoUrl = null

  // ── Guardar las líneas ──
  const filaDe = l => ({
    partida_id: partidaId,
    cuenta_id: l.cuenta_id,
    cuenta_codigo: l.cuenta_codigo,
    cuenta_nombre: l.cuenta_nombre,
    tipo: l.tipo,
    monto: Math.round((l.monto || 0) * 100) / 100,
    centro_costo_id: l.centro_costo_id || null,
    descripcion: (l.descripcion || descripcion).toUpperCase(),
    numero_documento: documento || null,
    aplica_fiscal: l.aplica_fiscal
  })

  if (editingPartidaId) {
    // Reconciliación por IDENTIDAD, no por borrado masivo.
    // Una línea que ya existía conserva su UUID y por lo tanto sus flags:
    // el UPDATE solo toca las columnas del formulario, nunca pagado,
    // pagado_partida_num, centralizado ni grupo_conciliacion.
    const conservados = new Set()
    const paraActualizar = []
    const paraInsertar = []
    for (const l of lineasValidas) {
      if (l._dbId && lineasExistentesIds.has(l._dbId) && !conservados.has(l._dbId)) {
        conservados.add(l._dbId)
        paraActualizar.push({ id: l._dbId, ...filaDe(l) })
      } else {
        paraInsertar.push(filaDe(l))
      }
    }
    const paraBorrar = [...lineasExistentesIds].filter(id => !conservados.has(id))

    if (paraActualizar.length) {
      const { error } = await sb.from('lineas_partida').upsert(paraActualizar, { onConflict: 'id' })
      if (error) { toast('Error actualizando líneas: ' + error.message, 'error'); return }
    }
    if (paraInsertar.length) {
      const { error } = await sb.from('lineas_partida').insert(paraInsertar)
      if (error) { toast('Error en líneas nuevas: ' + error.message, 'error'); return }
    }
    if (paraBorrar.length) {
      const { error } = await sb.from('lineas_partida').delete().in('id', paraBorrar)
      if (error) { toast('Error al quitar líneas: ' + error.message, 'error'); return }
    }
    console.log(`[PARTIDA] líneas: ${paraActualizar.length} conservadas · ${paraInsertar.length} nuevas · ${paraBorrar.length} eliminadas`)
  } else {
    const { error: lErr } = await sb.from('lineas_partida').insert(lineasValidas.map(filaDe))
    if (lErr) {
      // El encabezado ya se grabó: sin líneas quedaría una partida vacía (pasó con la #7049).
      // Se borra para que al volver a guardar no salga duplicada, y el error queda en la bitácora.
      const { error: dErr } = await sb.from('partidas_contables').delete().eq('id', partidaId)
      window.logActividad?.('partida_error', 'partidas', `No se grabaron las líneas de "${descripcion}" (${lErr.message})${dErr ? ' · quedó el encabezado sin líneas: ' + dErr.message : ' · se quitó el encabezado'}`, partidaId)
      toast('Error en líneas: ' + lErr.message + (dErr ? ' · quedó una partida vacía en borrador, bórrala' : ' · no se grabó nada, vuelve a guardar'), 'error')
      return
    }
  }

  // Guardar conteo de billetes si existe
  const lineasConBilletes = lineasValidas.filter(l => l.billetes && esCuentaCaja(l.cuenta_codigo))

  // ── BORRADO SELECTIVO DE CONTEOS ANTERIORES ──
  // Antes esto era un DELETE a ciegas por partida_id, seguido de un INSERT que
  // solo corría si alguna línea traía billetes en memoria. Cualquier motivo que
  // dejara la línea de caja sin `billetes` —por ejemplo un conteo viejo sin
  // cuenta_codigo que el emparejador no encontraba— destruía el conteo real de
  // la partida al guardar un cambio en OTRA línea, sin un solo aviso.
  //
  // Ahora: se borra lo que ya no corresponde y se conserva lo que sigue siendo
  // válido. Un conteo previo se conserva si queda una línea de caja del mismo
  // tipo y por el mismo monto que no trae conteo nuevo: el dinero contado no
  // cambió, así que el conteo sigue siendo cierto. Si la cuenta de caja se
  // cambió por otra (caso #2388), no hay línea que lo sostenga y se borra.
  let conteosPrevios = []
  if (editingPartidaId) {
    const { data: cp, error: cpErr } = await sb.from('conteo_billetes').select('*').eq('partida_id', partidaId)
    if (cpErr) console.warn('[CONTEO] Error leyendo conteos anteriores:', cpErr)
    conteosPrevios = cp || []
  }

  const lineasCaja = lineasValidas.filter(l => esCuentaCaja(l.cuenta_codigo))
  const idsPreservar = []
  if (conteosPrevios.length) {
    for (const l of lineasCaja.filter(l => !l.billetes)) {
      const tipoEsp = l.tipo === 'debito' ? 'ingreso' : 'egreso'
      const c = conteosPrevios.find(x => x.tipo === tipoEsp
        && !idsPreservar.includes(x.id)
        && Math.abs((parseFloat(x.total_monto) || 0) - (l.monto || 0)) < 0.01)
      if (c) {
        idsPreservar.push(c.id)
        console.warn('[CONTEO] Conservado conteo previo no cargado en el formulario:', c.id, l.cuenta_codigo, l.monto)
      }
    }
  }

  const idsBorrar = conteosPrevios.filter(c => !idsPreservar.includes(c.id)).map(c => c.id)
  if (idsBorrar.length) {
    const { error: delErr } = await sb.from('conteo_billetes').delete().in('id', idsBorrar)
    if (delErr) console.warn('[CONTEO] Error borrando conteos anteriores:', delErr)
  }

  if (lineasConBilletes.length > 0) {
    const conteos = lineasConBilletes.map(l => ({
      partida_id: partidaId,
      tipo: l.tipo === 'debito' ? 'ingreso' : 'egreso',
      cuenta_codigo: l.cuenta_codigo,
      den_500: l.billetes[500] || 0,
      den_200: l.billetes[200] || 0,
      den_100: l.billetes[100] || 0,
      den_50: l.billetes[50] || 0,
      den_20: l.billetes[20] || 0,
      den_10: l.billetes[10] || 0,
      den_5: l.billetes[5] || 0,
      den_2: l.billetes[2] || 0,
      den_1: l.billetes[1] || 0,
      den_cheques: l.billetes._cheques || 0,
      total_billetes: DENOMINACIONES.reduce((s, d) => s + (l.billetes[d] || 0), 0),
      total_monto: l.monto,
      registrado_por: currentProfile.id
    }))
    console.log('[CONTEO] Insertando conteos desde partida:', JSON.stringify(conteos))
    const { data: conteoData, error: conteoErr } = await sb.from('conteo_billetes').insert(conteos).select()
    if (conteoErr) {
      console.error('[CONTEO] Error al guardar conteo:', conteoErr)
      toast('⚠️ Error guardando conteo de billetes: ' + conteoErr.message, 'error')
    } else {
      console.log('[CONTEO] Conteos guardados OK:', conteoData)
    }
  }

  // ── UNA PARTIDA DE CAJA NO QUEDA APROBADA SIN SU CONTEO GRABADO ──
  // Si el insert de arriba fallaba, solo salía un aviso y la partida quedaba
  // aprobada igual: el dinero salía de libros pero no del conteo, y Caja General
  // mostraba una diferencia que nadie sabía de dónde venía (#9013, VALE ALYN,
  // L 10,000, 14/12/2026). Caja General ya hacía esto bien: sin conteo no aprueba.
  // Acá se relee lo grabado y, si falta el conteo de alguna línea de caja, la
  // partida vuelve a pendiente de caja para contarla desde ahí.
  if (estadoFinal === 'aprobada' && tocaCaja) {
    const { data: grabados, error: grErr } = await sb.from('conteo_billetes')
      .select('id, tipo, total_monto').eq('partida_id', partidaId)
    const usados = []
    const faltan = grErr ? lineasCaja : lineasCaja.filter(l => {
      if (!((parseFloat(l.monto) || 0) > 0)) return false
      const tipoEsp = l.tipo === 'debito' ? 'ingreso' : 'egreso'
      const c = (grabados || []).find(x => x.tipo === tipoEsp && !usados.includes(x.id)
        && Math.abs((parseFloat(x.total_monto) || 0) - (parseFloat(l.monto) || 0)) < 0.01)
      if (c) { usados.push(c.id); return false }
      return true
    })
    if (faltan.length) {
      const { error: revErr } = await sb.from('partidas_contables')
        .update({ estado: 'pendiente_caja', aprobada_at: null, aprobada_por: null })
        .eq('id', partidaId)
      if (!revErr) estadoFinal = 'pendiente_caja'
      const cuales = faltan.map(l => `${l.cuenta_codigo} ${fmtL(parseFloat(l.monto) || 0)}`).join(' · ')
      alert(`⚠️ No se pudo grabar el conteo de billetes de: ${cuales}.\n\n` +
        (revErr
          ? 'Y tampoco se pudo dejar la partida pendiente: quedó APROBADA SIN CONTEO. Avisá para corregirla.'
          : 'La partida quedó PENDIENTE DE CAJA. Aprobala desde Caja General contando los billetes.'))
    }
  }

  // ── SINCRONIZAR LIBRO DE COMPRAS ──
  // Aplica a compras cargadas a mano Y a las importadas de Taller Alpha.
  // Al separar 'compra_alpha' como tipo propio, esta condicion dejaba fuera del
  // libro de compras (registro fiscal) todo lo que entra por la importacion.
  if ((tipo_origen === 'compra' || tipo_origen === 'compra_alpha') && documento) {
    await syncLibroCompras(partidaId, fecha, documento, lineasValidas, descripcion)
  }

  // Mensajes según resultado
  const accion = editingPartidaId ? 'actualizada' : 'guardada'
  if (estadoFinal === 'pendiente_caja') {
    const msgExtra = esSuperAdmin ? ' (falta conteo de billetes)' : ''
    toast(`Partida ${accion} · Pendiente de aprobación por Caja General${msgExtra}`, 'info')
  } else if (estadoFinal === 'aprobada' && tocaCaja) {
    toast(`Partida ${accion} y aprobada con conteo de billetes ✓`, 'success')
  } else if (estadoFinal === 'aprobada') {
    toast(`Partida ${accion} y contabilizada ✓`, 'success')
  } else if (esAuxContable && editingPartidaId && estadoFinal === 'borrador' && estado === 'aprobada') {
    toast(`Partida ${accion} · Pendiente de re-aprobación por Contador o Super Admin`, 'info')
  } else if (esAuxContable && estado === 'aprobada') {
    toast(`Partida ${accion} · Enviada a revisión por un superior`, 'info')
  } else {
    toast(`Borrador ${accion}`, 'success')
  }
  editingPartidaId = null
  logActividad(estadoFinal === 'aprobada' ? 'partida_aprobada' : 'partida_borrador', 'partidas', `${descripcion} · L. ${Math.round(debitos*100)/100}`, partidaId)

  // Opción A: si esta partida es un pago CxP y quedó APROBADA, marcar los cargos como pagados
  // y pasar la selección programada a "pagada". No-op si no es una partida de pago CxP.
  if (estadoFinal === 'aprobada') {
    try {
      const { data: _pp } = await sb.from('partidas_contables').select('numero_partida').eq('id', partidaId).single()
      if (_pp?.numero_partida) await _sincronizarPagoCxP(_pp.numero_partida, true)
    } catch (e) { console.error('[hook pago CxP aprobar]', e) }
  }

  // ── Insertar en LIBRO DE VENTAS (solo ventas fiscales) ──
  if (window._importVentasData) {
    const vd = window._importVentasData
    const registros = []
    const isvW = vd.isvWarnings || {}

    // Helper: arma un registro de libro_ventas (contado o crédito)
    const regVenta = (f, ccId, isCredito) => ({
      centro_costo_id: ccId,
      fecha: vd.fecha,
      factura_interna: String(f.factura_interna || ''),
      factura_electronica: f.factura_electronica || '',
      cliente: f.cliente || '',
      rtn_cliente: f.rtn || '',
      subtotal: Math.round((f.subtotal || 0) * 100) / 100,
      total_gravado: Math.round((f.total_gravado || 0) * 100) / 100,
      total_exento: Math.round((f.total_exento || 0) * 100) / 100,
      isv: Math.round((f.impuestos || 0) * 100) / 100,
      total: Math.round((f.total || 0) * 100) / 100,
      monto_efectivo: isCredito ? 0 : Math.round((f.monto_efectivo || 0) * 100) / 100,
      monto_tarjeta: isCredito ? 0 : Math.round((f.monto_tarjeta || 0) * 100) / 100,
      monto_transferencia: isCredito ? 0 : Math.round((f.monto_transferencia || 0) * 100) / 100,
      descuento: Math.round((f.descuento || 0) * 100) / 100,
      incluir_fiscal: true,
      numero_documento: documento || null,
      origen: 'import_alpha',
      partida_id: partidaId,
      observaciones: isvW[f.factura_electronica] || null,
    })

    if (vd.tecnimax_fiscal?.facturas?.length) for (const f of vd.tecnimax_fiscal.facturas) registros.push(regVenta(f, vd.ccTecniId, false))
    if (vd.tecnimax_fiscal?.facturasCredito?.length) for (const f of vd.tecnimax_fiscal.facturasCredito) registros.push(regVenta(f, vd.ccTecniId, true))
    if (vd.yonker_fiscal?.facturas?.length) for (const f of vd.yonker_fiscal.facturas) registros.push(regVenta(f, vd.ccYonkerId, false))
    if (vd.yonker_fiscal?.facturasCredito?.length) for (const f of vd.yonker_fiscal.facturasCredito) registros.push(regVenta(f, vd.ccYonkerId, true))

    // Notas de crédito de los reportes fiscales: van al libro en negativo, igual que en la
    // partida (Yonker vende exento; la de Tecnicentro fiscal baja también el ISV).
    const r2n = (v) => Math.round((+v || 0) * 100) / 100
    const regNota = (x, ccId, yonker) => {
      const isvN = yonker ? 0 : r2n(x.isv)
      const neto = r2n((+x.total || 0) - isvN)
      return {
        centro_costo_id: ccId, fecha: vd.fecha,
        factura_interna: '', factura_electronica: x.nota || '',
        cliente: x.cliente || '', rtn_cliente: '',
        subtotal: -neto, total_gravado: yonker ? 0 : -neto, total_exento: yonker ? -neto : 0,
        isv: -isvN, total: -r2n(x.total),
        monto_efectivo: 0, monto_tarjeta: 0, monto_transferencia: 0,
        incluir_fiscal: true, numero_documento: documento || null,
        origen: 'import_alpha', partida_id: partidaId,
        observaciones: `Nota de crédito de la factura ${x.factura || '—'}`,
      }
    }
    for (const x of vd.yonker_fiscal?.notas || []) if (+x.total) registros.push(regNota(x, vd.ccYonkerId, true))
    for (const x of vd.tecnimax_fiscal?.notas || []) if (+x.total) registros.push(regNota(x, vd.ccTecniId, false))

    if (registros.length) {
      // Dedupe por factura_electronica: no reinsertar las que ya estén en el libro
      const facts = registros.map(r => r.factura_electronica).filter(Boolean)
      let existentes = new Set()
      if (facts.length) {
        const { data: ya } = await sb.from('libro_ventas').select('factura_electronica').in('factura_electronica', facts)
        existentes = new Set((ya || []).map(x => x.factura_electronica))
      }
      const nuevos = registros.filter(r => !r.factura_electronica || !existentes.has(r.factura_electronica))
      if (nuevos.length) {
        let { error: lvErr } = await sb.from('libro_ventas').insert(nuevos)
        // Sin la columna descuento (sql/libro_ventas_descuento.sql sin correr) se graba igual, sin él
        if (lvErr && /descuento/i.test(lvErr.message)) ({ error: lvErr } = await sb.from('libro_ventas').insert(nuevos.map(({ descuento, ...r }) => r)))
        if (lvErr) { console.error('Error libro_ventas:', lvErr.message); toast('Ojo: no se grabó el libro de ventas — ' + lvErr.message, 'error') }
        else console.log(`📗 ${nuevos.length} insertados en libro_ventas (${registros.length - nuevos.length} ya existían)`)
      }
    }
    window._importVentasData = null
  }

  // Si vino de una factura de contado importada, marcarla como procesada
  let volverAPendientes = false
  if (window._facturaContadoId) {
    // Se guarda CUÁL partida fue. Antes solo se marcaba 'procesada' y el vínculo
    // había que adivinarlo después cruzando el texto del documento, que falla
    // cuando el "número de factura" es una frase como "Comprobante de egreso".
    const upd = { estado: 'procesada' }
    if (partidaId) upd.partida_id = partidaId
    const { error: fcErr } = await sb.from('facturas_compras').update(upd).eq('id', window._facturaContadoId)
    // Si la columna partida_id todavía no existe en la base, al menos que la
    // factura no se quede como pendiente para siempre.
    if (fcErr) {
      console.error('[factura->partida]', fcErr.message)
      await sb.from('facturas_compras').update({ estado: 'procesada' }).eq('id', window._facturaContadoId)
    }
    window._facturaContadoId = null
    volverAPendientes = true
  }

  if (volverAPendientes) {
    window._origenPartida = null
    showView('pendientes', 'Facturas pendientes')
  } else if (!_retornoPartida()) {
    showView('partidas', 'Partidas contables')
  }
  } finally {
    _guardandoPartida = false
    document.querySelectorAll('#view-partida-nueva .btn-gold, #view-partida-nueva .btn-green').forEach(b => b.disabled = false)
  }
}

// ── CATÁLOGO DE CUENTAS ──
let allCuentas = []
let filtroTipo = 'todos'
let collapsedGroups = new Set()
let editingCuentaId = null

async function loadCatalogo() {
  const body = document.getElementById('tree-body')
  body.innerHTML = '<div style="text-align:center;padding:30px"><div class="spinner"></div></div>'
  const { data, error } = await sb.from('catalogo_cuentas').select('*').order('codigo')
  if (error) { body.innerHTML = `<div style="text-align:center;padding:30px;color:var(--red)">${error.message}</div>`; return }
  allCuentas = data || []
  window.catalogoCuentas = allCuentas
  document.getElementById('cs-total').textContent = allCuentas.length
  document.getElementById('cs-detalle').textContent = allCuentas.filter(c => c.es_detalle).length
  document.getElementById('cs-grupo').textContent = allCuentas.filter(c => !c.es_detalle).length
  populatePadreSelect()
  renderTree()
}
window.loadCatalogo = loadCatalogo

function populatePadreSelect() {
  const sel = document.getElementById('nc-padre')
  sel.innerHTML = '<option value="">Sin cuenta padre (raíz)</option>'
  allCuentas.filter(c => !c.es_detalle).sort((a,b) => a.codigo.localeCompare(b.codigo)).forEach(c => {
    const opt = document.createElement('option')
    opt.value = c.id
    opt.textContent = `${c.codigo} · ${c.nombre}`
    sel.appendChild(opt)
  })
}

function renderTree() {
  const body = document.getElementById('tree-body')
  const buscar = (document.getElementById('cat-buscar')?.value || '').toLowerCase()
  let filtered = allCuentas
  if (filtroTipo !== 'todos') filtered = filtered.filter(c => c.tipo === filtroTipo)
  if (buscar) filtered = filtered.filter(c => c.codigo.toLowerCase().includes(buscar) || c.nombre.toLowerCase().includes(buscar))
  if (!filtered.length) {
    body.innerHTML = '<div style="text-align:center;padding:40px;color:var(--text3)">No se encontraron cuentas</div>'
    return
  }
  // Check which parent codes are collapsed
  const hiddenIds = new Set()
  if (!buscar) {
    allCuentas.forEach(c => {
      if (collapsedGroups.has(c.id)) {
        allCuentas.filter(ch => ch.cuenta_padre === c.id).forEach(ch => {
          hiddenIds.add(ch.id)
          // Also hide grandchildren
          allCuentas.filter(gc => gc.cuenta_padre === ch.id).forEach(gc => hiddenIds.add(gc.id))
        })
      }
    })
  }
  const nivelLabels = { 1: 'Grupo', 2: 'Subgrupo', 3: 'Cuenta', 4: 'Subcuenta' }
  const tipoColors = { activo:'badge-activo', pasivo:'badge-pasivo', capital:'badge-capital', ingreso:'badge-ingreso', gasto:'badge-gasto', costo:'badge-costo' }
  const hasChildren = (id) => allCuentas.some(c => c.cuenta_padre === id)
  body.innerHTML = filtered.filter(c => !hiddenIds.has(c.id)).map(c => {
    const isGroup = hasChildren(c.id)
    const isCollapsed = collapsedGroups.has(c.id)
    const toggleBtn = isGroup ? `<span class="tree-toggle" onclick="toggleGroup('${c.id}')">${isCollapsed ? '▸' : '▾'}</span>` : '<span style="width:22px;display:inline-block"></span>'
    return `<div class="tree-row nivel-${c.nivel}">
      <div class="tree-name" style="cursor:pointer" onclick="verDescCuenta('${c.id}')">${toggleBtn}<span class="tree-code">${c.codigo}</span>${c.nombre}${c.es_detalle ? '' : ' <span style="font-size:10px;color:var(--text3);margin-left:4px">(grupo)</span>'}${c.descripcion_uso ? ' <span style="font-size:10px;color:var(--blue)">💬</span>' : ''}</div>
      <span><span class="badge-tipo ${tipoColors[c.tipo]||''}">${c.tipo}</span></span>
      <span style="font-size:12px;color:var(--text3);text-transform:capitalize">${c.naturaleza}</span>
      <span style="font-size:12px;color:var(--text3)">${nivelLabels[c.nivel]||c.nivel}</span>
      <div class="tree-actions">
        <button class="tree-btn" onclick="editarCuenta('${c.id}')" title="Editar">✎</button>
        <button class="tree-btn" onclick="eliminarCuenta('${c.id}','${c.codigo}','${c.nombre.replace(/'/g,'')}')" title="Eliminar" style="color:var(--red)">✕</button>
      </div>
    </div>`
  }).join('')
}

window.toggleGroup = (id) => {
  if (collapsedGroups.has(id)) collapsedGroups.delete(id)
  else collapsedGroups.add(id)
  renderTree()
}

window.filtrarCatalogo = () => renderTree()

// Catálogo a Excel: las cuentas que pasan el filtro de tipo y la búsqueda (sin filtro: todo el catálogo)
window.exportarCatalogo = () => {
  if (!window.XLSX) { toast('No cargó la librería de Excel; recargá la página', 'error'); return }
  const buscar = (document.getElementById('cat-buscar')?.value || '').toLowerCase()
  let lista = allCuentas
  if (filtroTipo !== 'todos') lista = lista.filter(c => c.tipo === filtroTipo)
  if (buscar) lista = lista.filter(c => c.codigo.toLowerCase().includes(buscar) || c.nombre.toLowerCase().includes(buscar))
  if (!lista.length) { toast('No hay cuentas para exportar', 'error'); return }
  const porId = Object.fromEntries(allCuentas.map(c => [c.id, c]))
  const nivelLabels = { 1: 'Grupo', 2: 'Subgrupo', 3: 'Cuenta', 4: 'Subcuenta' }
  const rows = lista.map(c => ({
    'Código': c.codigo,
    'Nombre': c.nombre,
    'Tipo': c.tipo || '',
    'Naturaleza': c.naturaleza || '',
    'Nivel': nivelLabels[c.nivel] || c.nivel || '',
    'Clase': c.es_detalle ? 'Detalle' : 'Grupo',
    'Cuenta padre': porId[c.cuenta_padre]?.codigo || '',
    'Nombre cuenta padre': porId[c.cuenta_padre]?.nombre || '',
    'Uso de la cuenta': c.descripcion_uso || ''
  }))
  const ws = window.XLSX.utils.json_to_sheet(rows)
  ws['!cols'] = [{ wch: 14 }, { wch: 50 }, { wch: 10 }, { wch: 11 }, { wch: 11 }, { wch: 9 }, { wch: 13 }, { wch: 40 }, { wch: 60 }]
  ws['!autofilter'] = { ref: ws['!ref'] }
  const wb = window.XLSX.utils.book_new()
  window.XLSX.utils.book_append_sheet(wb, ws, 'Catálogo')
  const fecha = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Tegucigalpa' })
  window.XLSX.writeFile(wb, `Catalogo_cuentas_${fecha}.xlsx`)
  window.logDescarga?.('Catálogo de cuentas (Excel)', `al ${fecha}`)
  toast(`Catálogo descargado (${rows.length} cuentas)`, 'success')
}

window.filtrarTipo = (btn, tipo) => {
  filtroTipo = tipo
  document.querySelectorAll('.cat-filter').forEach(b => b.classList.remove('active'))
  btn.classList.add('active')
  renderTree()
}

// ── Descripción de uso de cuenta ──
let descCuentaId = null
window.verDescCuenta = (id) => {
  const c = allCuentas.find(x => x.id === id)
  if (!c) return
  descCuentaId = id
  document.getElementById('desc-cuenta-title').textContent = `${c.codigo} · ${c.nombre}`
  document.getElementById('desc-cuenta-texto').value = c.descripcion_uso || ''
  const rol = currentProfile?.rol
  const puedeEditar = rol === 'super_admin' || rol === 'contador'
  document.getElementById('desc-cuenta-texto').readOnly = !puedeEditar
  document.getElementById('btn-guardar-desc').style.display = puedeEditar ? 'inline-flex' : 'none'
  document.getElementById('desc-cuenta-hint').textContent = puedeEditar ? 'Escribí qué se carga en esta cuenta y cuándo se usa' : 'Solo el contador o Super Admin pueden editar esta descripción'
  document.getElementById('modal-desc-cuenta').classList.add('open')
}

window.guardarDescCuenta = async () => {
  if (!descCuentaId) return
  const texto = document.getElementById('desc-cuenta-texto').value.trim()
  const { error } = await sb.from('catalogo_cuentas').update({ descripcion_uso: texto }).eq('id', descCuentaId)
  if (error) { toast('Error: ' + error.message, 'error'); return }
  const c = allCuentas.find(x => x.id === descCuentaId)
  if (c) c.descripcion_uso = texto
  closeModal('modal-desc-cuenta')
  toast('Descripción guardada ✓', 'success')
  renderTree()
}

window.openModalCuenta = (editing = null) => {
  editingCuentaId = editing
  const err = document.getElementById('modal-cuenta-error')
  err.classList.add('hidden')
  document.getElementById('modal-cuenta-title').textContent = editing ? 'Editar cuenta contable' : 'Nueva cuenta contable'
  document.getElementById('btn-guardar-cuenta').textContent = editing ? 'Guardar cambios' : 'Guardar cuenta'
  if (editing) {
    const c = allCuentas.find(x => x.id === editing)
    if (c) {
      document.getElementById('nc-codigo').value = c.codigo
      document.getElementById('nc-nombre').value = c.nombre
      document.getElementById('nc-tipo').value = c.tipo
      document.getElementById('nc-naturaleza').value = c.naturaleza
      document.getElementById('nc-nivel').value = c.nivel
      document.getElementById('nc-padre').value = c.cuenta_padre || ''
      document.getElementById('nc-detalle').checked = c.es_detalle
      const _ncp = document.getElementById('nc-puente'); if (_ncp) _ncp.checked = !!c.es_cuenta_puente
    }
  } else {
    ['nc-codigo','nc-nombre'].forEach(id => document.getElementById(id).value = '')
    document.getElementById('nc-tipo').value = 'activo'
    document.getElementById('nc-naturaleza').value = 'deudora'
    document.getElementById('nc-nivel').value = '3'
    document.getElementById('nc-padre').value = ''
    document.getElementById('nc-detalle').checked = true
    const _ncp = document.getElementById('nc-puente'); if (_ncp) _ncp.checked = false
  }
  document.getElementById('modal-cuenta').classList.add('open')
}

window.editarCuenta = (id) => openModalCuenta(id)

window.eliminarCuenta = async (id, codigo, nombre) => {
  // Check if account has children
  const hasKids = allCuentas.some(c => c.cuenta_padre === id)
  if (hasKids) {
    toast(`No se puede eliminar ${codigo} porque tiene subcuentas. Elimina las subcuentas primero.`, 'error')
    return
  }
  if (!confirm(`¿Eliminar la cuenta ${codigo} · ${nombre}?\n\nEsta acción no se puede deshacer.`)) return
  const { error } = await sb.from('catalogo_cuentas').delete().eq('id', id)
  if (error) { toast('Error: ' + error.message, 'error'); return }
  toast(`Cuenta ${codigo} eliminada`, 'success')
  loadCatalogo()
}

window.onNivelChange = () => {
  const nivel = parseInt(document.getElementById('nc-nivel').value)
  document.getElementById('nc-detalle').checked = nivel >= 3
}

window.guardarCuenta = async () => {
  const codigo = document.getElementById('nc-codigo').value.trim()
  const nombre = document.getElementById('nc-nombre').value.trim()
  const tipo = document.getElementById('nc-tipo').value
  const naturaleza = document.getElementById('nc-naturaleza').value
  const nivel = parseInt(document.getElementById('nc-nivel').value)
  const cuenta_padre = document.getElementById('nc-padre').value || null
  const es_detalle = document.getElementById('nc-detalle').checked
  const es_cuenta_puente = document.getElementById('nc-puente')?.checked || false
  const err = document.getElementById('modal-cuenta-error')
  if (!codigo || !nombre) { showError(err, 'Código y nombre son obligatorios'); return }
  // Check duplicate code
  const dup = allCuentas.find(c => c.codigo === codigo && c.id !== editingCuentaId)
  if (dup) { showError(err, `El código ${codigo} ya existe: ${dup.nombre}`); return }
  const btn = document.getElementById('btn-guardar-cuenta')
  btn.disabled = true; btn.innerHTML = '<span class="spinner"></span>'
  const payload = { codigo, nombre, tipo, naturaleza, nivel, cuenta_padre, es_detalle, es_cuenta_puente, activa: true }
  let error
  if (editingCuentaId) {
    ({ error } = await sb.from('catalogo_cuentas').update(payload).eq('id', editingCuentaId))
  } else {
    ({ error } = await sb.from('catalogo_cuentas').insert(payload))
  }
  btn.disabled = false; btn.textContent = editingCuentaId ? 'Guardar cambios' : 'Guardar cuenta'
  if (error) { showError(err, error.message); return }
  closeModal('modal-cuenta')
  toast(editingCuentaId ? 'Cuenta actualizada' : `Cuenta ${codigo} creada correctamente`, 'success')
  editingCuentaId = null
  loadCatalogo()
}

// ══════════════════════════════════════
// ── CAJA GENERAL — Control de efectivo
// ══════════════════════════════════════

// Cuentas de caja general: detectamos por código (1101 = Caja, o cuentas que empiecen con 1101)
// El super_admin define qué cuentas son "Caja General"
const CAJA_CODIGOS = ['110101-001', '110102', '110102-001'] // Caja Chica MN + Caja General (NO 110101 genérico)

// ── CUENTAS SENSIBLES (solo Super Admin puede ver saldos) ──
const CUENTAS_SENSIBLES_PREFIJOS = ['110102', '110103', '110104'] // Caja General, Chequeras, Bancos
const GRUPOS_SENSIBLES_PREFIJOS = ['6204'] // GASTOS CASA (gastos personales): solo super_admin
function esCuentaSensible(codigo) {
  if (!codigo) return false
  if (CUENTAS_SENSIBLES_PREFIJOS.some(p => codigo === p || codigo.startsWith(p + '-'))) return true
  return GRUPOS_SENSIBLES_PREFIJOS.some(p => String(codigo).startsWith(p)) // todo el grupo 6204 (6204, 620401, 620401-XX…)
}
function puedeVerSensibles() {
  return currentProfile?.rol === 'super_admin'
}
window.esCuentaSensible = esCuentaSensible
window.puedeVerSensibles = puedeVerSensibles

// ── Permisos especiales por usuario (casillas en Usuarios → Permisos) ──
// perm-borrador-caja    → puede GUARDAR COMO BORRADOR partidas con egresos de Caja
//                         General (no aprobarlas: eso sigue siendo del Super Admin).
// perm-aprobar-partidas → un Aux. Contable puede aprobar: al editar una partida
//                         aprobada ya no la devuelve a borrador.
function tienePermEspecial(k) {
  const p = currentProfile
  return Array.isArray(p?.permisos_modulos) && p.permisos_modulos.includes(k)
}
function partidaEnEdicionAprobada() {
  if (!editingPartidaId) return false
  const e = allPartidas.find(p => p.id === editingPartidaId)?.estado
  return e === 'aprobada' || e === 'pendiente_caja' || e === 'pendiente_anulacion'
}
// Borrador de egresos de caja: con la casilla, y nunca sobre una partida ya aprobada
// (si no, editarla la sacaría de caja al devolverla a borrador).
function puedeBorradorCaja() {
  return currentProfile?.rol !== 'super_admin' && tienePermEspecial('perm-borrador-caja') && !partidaEnEdicionAprobada()
}

function esCuentaCaja(codigo) {
  if (!codigo) return false
  // Match exacto o subcuentas directas, pero NO 110103 (chequeras) ni 110104 (bancos)
  return CAJA_CODIGOS.some(c => codigo === c || codigo.startsWith(c + '-'))
}

function lineaAfectaCaja(linea) {
  return esCuentaCaja(linea.cuenta_codigo)
}

function partidaAfectaCajaGeneral(lineas) {
  return lineas.some(l => lineaAfectaCaja(l))
}

function tieneEgresoCaja(lineas) {
  // Egreso = crédito a caja (dinero sale)
  return lineas.some(l => lineaAfectaCaja(l) && l.tipo === 'credito' && l.monto > 0)
}

function tieneIngresoCaja(lineas) {
  // Ingreso = débito a caja (dinero entra)
  return lineas.some(l => lineaAfectaCaja(l) && l.tipo === 'debito' && l.monto > 0)
}

let filtroCajaActual = 'pendiente_caja'

window.filtroCaja = (btn, filtro) => {
  filtroCajaActual = filtro
  document.querySelectorAll('.caja-tab').forEach(b => b.classList.remove('active'))
  btn.classList.add('active')
  const fechaSel = document.getElementById('cj-fecha')?.value || ''
  renderCajaList(fechaSel)
}

let cajaPartidas = []
let cajaCambios = []

// ── RANGO DE CARGA DE LAS CAJAS ────────────────────────────────────────────
// Antes las dos cajas traían TODO el histórico de lineas_partida en cada carga,
// solo para poder sumar el saldo. Eso es lento y, si algún día pasa las 1,000
// filas, PostgREST TRUNCA EN SILENCIO y el saldo queda mal sin avisar. Ahora:
//   · el saldo lo calcula Postgres (RPC caja_saldos) → exacto, una sola fila
//   · la lista solo trae el rango Desde/Hasta (por defecto los últimos 7 días)
//     + TODAS las pendientes sin importar la fecha (si no, una pendiente vieja
//     se vuelve invisible y nadie la aprueba)
const CAJA_ESTADOS_PEND = ['pendiente_caja', 'borrador']
const CAJA_GENERAL_CODIGOS = ['110102', '110102-001']

function _hoyISO() { return localDateStr() }
function _haceDiasISO(d) { const f = new Date(); f.setDate(f.getDate() - d); return f.toISOString().slice(0, 10) }

// Rango por defecto: últimos 7 días
let _cjDesde = _haceDiasISO(7), _cjHasta = _hoyISO()
let _ccDesde = _haceDiasISO(7), _ccHasta = _hoyISO()

// Trae las líneas de una caja: las del rango + todas las pendientes (fuera de rango
// incluidas), deduplicadas por id de línea.
async function _lineasCajaRango(qBase, campoFecha, campoEstado, desde, hasta) {
  const r1 = await qBase().gte(campoFecha, desde).lte(campoFecha, hasta)
  if (r1.error) return r1
  const r2 = await qBase().in(campoEstado, CAJA_ESTADOS_PEND)
  if (r2.error) return r2
  const vistos = new Set((r1.data || []).map(l => l.id))
  return { data: [...(r1.data || []), ...(r2.data || []).filter(l => !vistos.has(l.id))], error: null }
}

// Saldos acumulados desde Postgres. Devuelve null si falla (NO inventamos un saldo:
// un saldo de caja equivocado es peor que un guion).
async function _cajaSaldos(prefijos) {
  const { data, error } = await sb.rpc('caja_saldos', { p_prefijos: prefijos })
  if (error) {
    toast('No se pudo calcular el saldo: ' + error.message, 'error')
    return null
  }
  return (Array.isArray(data) ? data[0] : data) || null
}

// Inserta el filtro Desde / Hasta / Consultar al lado del filtro de fecha existente.
// No requiere tocar index.html.
function _montarRangoCaja(inputId, pref, desde, hasta, onConsultar) {
  const inp = document.getElementById(inputId)
  if (!inp) return
  const cont = document.getElementById(pref + '-rango')
  if (cont) { // ya montado: solo refrescar los valores
    cont.querySelector(`#${pref}-desde`).value = desde
    cont.querySelector(`#${pref}-hasta`).value = hasta
    return
  }
  const box = document.createElement('span')
  box.id = pref + '-rango'
  box.style.cssText = 'display:inline-flex;align-items:flex-end;gap:10px'
  box.innerHTML = `
    <label style="display:flex;flex-direction:column;gap:4px">
      <span style="font-size:10px;letter-spacing:.08em;color:var(--text3)">DESDE</span>
      <input type="date" id="${pref}-desde" class="${inp.className}" value="${desde}">
    </label>
    <label style="display:flex;flex-direction:column;gap:4px">
      <span style="font-size:10px;letter-spacing:.08em;color:var(--text3)">HASTA</span>
      <input type="date" id="${pref}-hasta" class="${inp.className}" value="${hasta}">
    </label>
    <button class="btn btn-gold" id="${pref}-consultar">Consultar →</button>`
  const fila = inp.parentElement
  fila.appendChild(box)

  // El viejo "Filtrar por fecha" + "Todas las fechas" quedaron redundantes con el rango.
  // Se ocultan (no se borran: filtrarCajaFecha() sigue leyendo el input, que ahora está
  // vacío = sin filtro). Guarda: solo si esa fila NO contiene las tarjetas de stats,
  // para no tumbar media pantalla si el contenedor fuera más grande de lo esperado.
  if (!fila.querySelector(`#${pref}-pendientes`)) {
    ;[...fila.childNodes].forEach(n => {
      if (n === box) return
      if (n.nodeType === 3) n.textContent = ''            // "Filtrar por fecha:"
      else if (n.nodeType === 1) n.style.display = 'none' // input, botón "Todas", resumen
    })
  }
  inp.value = ''
  box.querySelector(`#${pref}-consultar`).onclick = () => {
    const d = document.getElementById(`${pref}-desde`).value
    const h = document.getElementById(`${pref}-hasta`).value
    if (!d || !h) { toast('Indicá desde y hasta', 'error'); return }
    if (d > h) { toast('"Desde" no puede ser posterior a "Hasta"', 'error'); return }
    onConsultar(d, h)
  }
}

window.consultarRangoCaja = (d, h) => { _cjDesde = d; _cjHasta = h; loadCaja() }
window.consultarRangoCajaChica = (d, h) => { _ccDesde = d; _ccHasta = h; loadCajaChica() }

async function loadCaja() {
  const container = document.getElementById('lista-caja')
  container.innerHTML = '<div style="text-align:center;padding:40px;color:var(--text3)"><div class="spinner"></div></div>'
  _montarRangoCaja('cj-fecha', 'cj', _cjDesde, _cjHasta, window.consultarRangoCaja)

  // Cargar partidas que afectan SOLO caja general (110102), NO caja chica (110101)
  // Primero obtener las líneas que tocan caja general
  const qCaja = () => sb.from('lineas_partida')
    .select('id, partida_id, tipo, monto, cuenta_codigo, cuenta_nombre, descripcion, partidas_contables!inner(fecha_partida, estado)')
    .or(CAJA_GENERAL_CODIGOS.map(c => `cuenta_codigo.eq.${c},cuenta_codigo.like.${c}-%`).join(','))

  const { data: lineasCaja, error: lcErr } = await _lineasCajaRango(
    qCaja, 'partidas_contables.fecha_partida', 'partidas_contables.estado', _cjDesde, _cjHasta)

  if (lcErr) {
    container.innerHTML = `<div class="empty-state"><div class="empty-icon">⚠️</div><div class="empty-text">${lcErr.message}</div></div>`
    return
  }

  if (!lineasCaja?.length) {
    cajaPartidas = []
    await loadCajaCambios()
    await updateCajaStats()
    renderCajaList()
    loadCajaExtras()
    return
  }

  // Obtener IDs únicos de partidas
  const partidaIds = [...new Set(lineasCaja.map(l => l.partida_id))]

  // Cargar esas partidas con detalles
  let partidas = [], pErr = null
  try {
    partidas = await enLotes(partidaIds, lote => sb.from('partidas_contables')
      .select('*, generador:usuarios!generada_por(nombre), aprobador:usuarios!aprobada_por(nombre)')
      .in('id', lote)
      .order('created_at', { ascending: false }))
    // El orden se pierde al partir en lotes: se reordena sobre el total
    partidas.sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')))
  } catch (e) { pErr = e }

  if (pErr) {
    container.innerHTML = `<div class="empty-state"><div class="empty-icon">⚠️</div><div class="empty-text">${pErr.message}</div></div>`
    return
  }

  // Enriquecer cada partida con info de caja
  cajaPartidas = (partidas || []).map(p => {
    const lineas = lineasCaja.filter(l => l.partida_id === p.id)
    const debitos = lineas.filter(l => l.tipo === 'debito').reduce((s, l) => s + (parseFloat(l.monto) || 0), 0)
    const creditos = lineas.filter(l => l.tipo === 'credito').reduce((s, l) => s + (parseFloat(l.monto) || 0), 0)
    return {
      ...p,
      caja_debitos: debitos,
      caja_creditos: creditos,
      caja_tipo: debitos > creditos ? 'ingreso' : 'egreso',
      caja_monto: Math.abs(debitos - creditos), // neto: una partida puede mover caja por ambos lados
      caja_lineas: lineas
    }
  })

  // Cargar conteos de billetes
  const conteos = await enLotes(partidaIds, lote => sb.from('conteo_billetes')
    .select('*')
    .in('partida_id', lote)).catch(() => [])
  if (conteos?.length) {
    for (const p of cajaPartidas) {
      p.billetes = conteos.filter(c => c.partida_id === p.id)
      // conteo_billetes NO guarda linea_id, así que emparejamos cada conteo con su
      // línea por tipo + monto + cuenta, consumiendo el match para no reutilizarlo.
      // Sin esto, una partida con varias líneas de caja imprime todos los conteos
      // en fila sin decir cuál es de cuál.
      const pool = [...p.billetes]
      for (const l of (p.caja_lineas || [])) {
        const tipo = l.tipo === 'debito' ? 'ingreso' : 'egreso'
        const i = pool.findIndex(c => c.tipo === tipo
          && c.cuenta_codigo === l.cuenta_codigo
          && Math.abs((parseFloat(c.total_monto) || 0) - (parseFloat(l.monto) || 0)) < 0.01)
        if (i >= 0) { l.billetes = pool[i]; pool.splice(i, 1) }
      }
    }
  }

  await loadCajaCambios()
  await updateCajaStats()
  renderCajaList()
  updateCajaBadge()
  loadCajaExtras()
}
window.loadCaja = loadCaja

// ── Cargar los cambios (billetes L. y USD) como movimientos para la lista ──
// Cambio de billetes L.: dos filas en conteo_billetes (ingreso+egreso) con el
// mismo cambio_grupo. Cambio USD: fila en caja_usd + su lado L. en conteo_billetes,
// también con el mismo cambio_grupo. Los cambios no afectan el saldo/estadísticas
// (el de billetes es neto cero); solo se muestran como tarjeta.
async function loadCajaCambios() {
  cajaCambios = []
  try {
    // Sin partida y con cambio_grupo: son los cambios de denominación. No tiene
    // tope natural, así que se pagina. El .order('id') es el desempate estable;
    // created_at solo no alcanza porque puede repetirse entre filas del mismo cambio.
    let conteosRaw = []
    try {
      conteosRaw = await _fetchAllPag(() => sb.from('conteo_billetes')
        .select('*').is('partida_id', null).not('cambio_grupo', 'is', null)
        .order('created_at', { ascending: false }).order('id'))
    } catch (e) { console.error('[cambios billetes]', e) }
    const { data: usdRaw } = await sb.from('caja_usd')
      .select('*').not('cambio_grupo', 'is', null)
      .order('created_at', { ascending: false })

    const conteos = conteosRaw || []
    const usds = usdRaw || []

    // Nombres de quién registró
    const ids = new Set()
    conteos.forEach(c => c.registrado_por && ids.add(c.registrado_por))
    usds.forEach(u => u.registrado_por && ids.add(u.registrado_por))
    const nombres = {}
    if (ids.size) {
      const { data: us } = await sb.from('usuarios').select('id,nombre').in('id', [...ids])
      ;(us || []).forEach(u => { nombres[u.id] = u.nombre })
    }

    // Agrupar conteos por cambio_grupo
    const grupos = {}
    conteos.forEach(c => { (grupos[c.cambio_grupo] = grupos[c.cambio_grupo] || []).push(c) })

    const out = []
    // Cambios USD (consumen su cambio_grupo del lado L. si existe)
    usds.forEach(u => {
      const cs = grupos[u.cambio_grupo] || []
      out.push({
        _cambio: true, tipo: 'usd', id: 'usd-' + u.id, cambio_grupo: u.cambio_grupo,
        created_at: u.created_at, fecha_partida: String(u.created_at || '').slice(0, 10),
        por: nombres[u.registrado_por] || 'Sistema', usd: u, lpsConteos: cs
      })
      delete grupos[u.cambio_grupo]
    })
    // Cambios de billetes L. (grupos restantes)
    Object.keys(grupos).forEach(g => {
      const cs = grupos[g]
      const entra = cs.find(c => c.tipo === 'ingreso')
      const sale = cs.find(c => c.tipo === 'egreso')
      const created = (cs[0] && cs[0].created_at) || null
      out.push({
        _cambio: true, tipo: 'denoms', id: 'den-' + g, cambio_grupo: g,
        created_at: created, fecha_partida: String(created || '').slice(0, 10),
        por: cs[0] ? (nombres[cs[0].registrado_por] || 'Sistema') : 'Sistema',
        cuenta_codigo: (cs[0] && cs[0].cuenta_codigo) || '110102-001',
        entra, sale, monto: (entra?.total_monto || sale?.total_monto || 0)
      })
    })
    cajaCambios = out
  } catch (e) { console.error('[caja cambios]', e); cajaCambios = [] }
}

async function updateCajaStats() {
  const fmt = (v) => 'L. ' + v.toLocaleString('es-HN', { minimumFractionDigits: 2 })

  // Saldo acumulado real: lo calcula Postgres sobre TODAS las aprobadas del histórico.
  // No se puede sumar desde cajaPartidas porque ahora esa lista solo trae el rango visible.
  const s = await _cajaSaldos(CAJA_GENERAL_CODIGOS)
  const el = document.getElementById('cj-saldo')
  if (!s) {
    el.textContent = '—'
    el.style.color = 'var(--text3)'
    _cajaComp.libros = null
    _pintarCajaComp()
    filtrarCajaFecha()
    return
  }
  const saldo = parseFloat(s.saldo) || 0

  // El recuadro grande ya no muestra este saldo: muestra solo los lempiras, que
  // es lo que se cuenta en billetes. El saldo completo va a "Total en caja".
  _cajaComp.libros = saldo
  _pintarCajaComp()
  const vEl = document.getElementById('cj-vienen'); if (vEl) vEl.textContent = fmt(parseFloat(s.vienen) || 0)
  document.getElementById('cj-total-ingresos').textContent = fmt(parseFloat(s.ingresos_hoy) || 0)
  document.getElementById('cj-total-egresos').textContent = fmt(parseFloat(s.egresos_hoy) || 0)

  // Stats filtrados por fecha seleccionada
  filtrarCajaFecha()
}

window.filtrarCajaFecha = () => {
  const fechaSel = document.getElementById('cj-fecha')?.value || ''
  const fmt = (v) => 'L. ' + v.toLocaleString('es-HN', { minimumFractionDigits: 2 })

  let filtradas = cajaPartidas
  if (fechaSel) {
    filtradas = filtradas.filter(p => p.fecha_partida === fechaSel)
  }

  const pendientes = filtradas.filter(p => p.estado === 'pendiente_caja')
  const aprobadasFiltro = filtradas.filter(p => p.estado === 'aprobada')
  const ingresos = aprobadasFiltro.filter(p => p.caja_tipo === 'ingreso')
  const egresos = aprobadasFiltro.filter(p => p.caja_tipo === 'egreso')

  document.getElementById('cj-pendientes').textContent = pendientes.length
  document.getElementById('cj-aprobadas').textContent = aprobadasFiltro.length
  const totalIng = ingresos.reduce((s, p) => s + p.caja_monto, 0)
  const totalEgr = egresos.reduce((s, p) => s + p.caja_monto, 0)
  document.getElementById('cj-ingresos').textContent = fmt(totalIng)
  document.getElementById('cj-egresos').textContent = fmt(totalEgr)

  // Resumen de fecha
  const resumenEl = document.getElementById('cj-fecha-resumen')
  if (resumenEl) {
    if (fechaSel) {
      resumenEl.textContent = `${filtradas.length} movimiento${filtradas.length !== 1 ? 's' : ''} el ${new Date(fechaSel + 'T12:00:00').toLocaleDateString('es-HN')}`
    } else {
      resumenEl.textContent = `${cajaPartidas.length} movimientos en total`
    }
  }

  // También filtrar la lista visible
  renderCajaList(fechaSel)
}

// ── Buscador de texto de las cajas (General y Chica) ──
// Busca en todo lo que muestra la tarjeta: descripción, número de partida, documento,
// quién la registró/aprobó, descripción de cada línea y montos ("920", "920.00", "920,00").
// Varias palabras = todas tienen que aparecer. Sin acentos ni mayúsculas.
const _normBusq = (t) => String(t ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
function _textoBusqueda(obj, prof = 0, acc = []) {
  if (obj == null || prof > 3) return acc
  if (typeof obj === 'number') {
    acc.push(String(obj), obj.toFixed(2), obj.toLocaleString('es-HN', { minimumFractionDigits: 2 }))
  } else if (typeof obj === 'string') {
    acc.push(obj)
    if (/^-?\d+(\.\d+)?$/.test(obj.trim())) { const n = parseFloat(obj); acc.push(n.toFixed(2), n.toLocaleString('es-HN', { minimumFractionDigits: 2 })) }
  } else if (Array.isArray(obj)) {
    obj.forEach(x => _textoBusqueda(x, prof + 1, acc))
  } else if (typeof obj === 'object') {
    for (const [k, v] of Object.entries(obj)) {
      if (/(^id$|_id$|_at$|^den_|url)/.test(k)) continue   // ids, fechas técnicas, billetes, enlaces
      _textoBusqueda(v, prof + 1, acc)
    }
  }
  return acc
}
function _filtrarBusqueda(lista, q) {
  const palabras = _normBusq(q).split(/\s+/).filter(Boolean)
  if (!palabras.length) return lista
  return lista.filter(x => { const t = _normBusq(_textoBusqueda(x).join(' ')); return palabras.every(p => t.includes(p)) })
}
function _montarBuscadorCaja(listaId, pref, onBuscar) {
  if (document.getElementById(pref + '-buscar')) return
  const lista = document.getElementById(listaId)
  if (!lista) return
  const wrap = document.createElement('div')
  wrap.style.cssText = 'display:flex;gap:8px;align-items:center;margin:0 0 12px'
  wrap.innerHTML = `<input type="search" id="${pref}-buscar" placeholder="🔎 Buscar: descripción, # partida, documento, monto, quién la registró…"
      style="flex:1;background:var(--bg3);border:0.5px solid var(--border);border-radius:var(--radius);padding:9px 12px;color:var(--text);font-family:var(--font);font-size:13px;outline:none">
    <span id="${pref}-buscar-n" style="font-size:12px;color:var(--text3);white-space:nowrap"></span>`
  lista.parentNode.insertBefore(wrap, lista)
  let t = null
  wrap.querySelector('input').addEventListener('input', () => { clearTimeout(t); t = setTimeout(onBuscar, 200) })
}
function _contadorBusqueda(pref, n) {
  const el = document.getElementById(pref + '-buscar-n')
  const q = document.getElementById(pref + '-buscar')?.value.trim()
  if (el) el.textContent = q ? `${n} resultado${n === 1 ? '' : 's'}` : ''
}

function renderCajaList(fechaFiltro) {
  _montarBuscadorCaja('lista-caja', 'cj', () => renderCajaList(document.getElementById('cj-fecha')?.value || null))
  const qCj = document.getElementById('cj-buscar')?.value || ''
  const container = document.getElementById('lista-caja')
  let filtered = cajaPartidas
  if (filtroCajaActual !== 'todos') {
    filtered = filtered.filter(p => p.estado === filtroCajaActual)
  }
  if (fechaFiltro) {
    filtered = filtered.filter(p => p.fecha_partida === fechaFiltro)
  }
  filtered = _filtrarBusqueda(filtered, qCj)

  if (!filtered.length) {
    const msgs = {
      pendiente_caja: 'No hay entregas pendientes de aprobación',
      aprobada: 'No hay movimientos aprobados',
      rechazada: 'No hay movimientos rechazados',
      todos: 'No hay movimientos de caja registrados'
    }
    container.innerHTML = `<div class="empty-state"><div class="empty-icon">📭</div><div class="empty-text">${msgs[filtroCajaActual]}</div><div class="empty-sub">Los movimientos que afecten Caja General aparecerán aquí</div></div>`
    return
  }

  // Los cambios son movimientos ya realizados → visibles en "Aprobadas" y "Todos"
  // Los cambios son movimientos ya realizados → visibles en "Aprobadas" y "Todos".
  // Excluir los de Caja Chica (110101*): esos van en la vista de su dueño.
  let cambios = (filtroCajaActual === 'aprobada' || filtroCajaActual === 'todos')
    ? cajaCambios.filter(c => !String(c.cuenta_codigo || '').startsWith('110101'))
    : []
  if (fechaFiltro) cambios = cambios.filter(c => c.fecha_partida === fechaFiltro)
  cambios = _filtrarBusqueda(cambios, qCj)
  _contadorBusqueda('cj', filtered.length + cambios.length)

  if (!filtered.length && !cambios.length) {
    const msgs = {
      pendiente_caja: 'No hay entregas pendientes de aprobación',
      aprobada: 'No hay movimientos aprobados',
      rechazada: 'No hay movimientos rechazados',
      todos: 'No hay movimientos de caja registrados'
    }
    container.innerHTML = `<div class="empty-state"><div class="empty-icon">📭</div><div class="empty-text">${msgs[filtroCajaActual]}</div><div class="empty-sub">Los movimientos que afecten Caja General aparecerán aquí</div></div>`
    return
  }

  const unificado = [
    ...filtered.map(p => ({ _t: 'p', created_at: p.created_at, obj: p })),
    ...cambios.map(c => ({ _t: 'c', created_at: c.created_at, obj: c }))
  ].sort((a, b) => new Date(b.created_at || 0) - new Date(a.created_at || 0))

  container.innerHTML = unificado.map(row =>
    row._t === 'c' ? cambioCardHTML(row.obj) : partidaCardHTML(row.obj)
  ).join('')
}

// Escapa texto para meterlo DENTRO de un atributo HTML (value, title, alt…).
//
// No es solo seguridad. Las descripciones de repuestos llevan comillas de
// pulgadas —"HC32210JR BALINERA 9\"A1"— y sin escapar la comilla cierra el
// atributo: el resto del texto se vuelve basura y el campo muestra la
// descripción cortada. Como ese campo guarda al escribir, editar esa línea
// guardaba la versión truncada. Era pérdida de datos real, no hipotética.
function escAttr (s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/"/g, '&quot;')
    .replace(/</g, '&lt;').replace(/>/g, '&gt;')
}
window.escAttr = escAttr

function cajaEsc(s) {
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

// "23×L.500 + 12×L.200 ..." a partir de una fila de conteo_billetes
function denomStrFromRow(row) {
  if (!row) return ''
  const denoms = [500, 200, 100, 50, 20, 10, 5, 2, 1]
  return denoms.map(d => ({ d, q: row[`den_${d}`] || 0 })).filter(x => x.q > 0)
    .map(x => `${x.q}×L.${x.d}`).join(' + ')
}

function partidaCardHTML(p) {
  const esIngreso = p.caja_tipo === 'ingreso'
  const iconClass = esIngreso ? 'ingreso' : 'egreso'
  const icon = esIngreso ? '↓' : '↑'
  const montoClass = esIngreso ? 'ingreso' : 'egreso'
  const signo = esIngreso ? '+' : '-'
  const estadoBadge = p.estado === 'pendiente_caja' ? 'badge-amber'
    : p.estado === 'aprobada' ? 'badge-green' : 'badge-red'
  const estadoLabel = p.estado === 'pendiente_caja' ? 'Pendiente aprobación'
    : p.estado === 'aprobada' ? 'Aprobada' : 'Rechazada'
  const fecha = new Date(p.created_at).toLocaleDateString('es-HN')
  const hora = new Date(p.created_at).toLocaleTimeString('es-HN', { hour: '2-digit', minute: '2-digit' })

  const actions = p.estado === 'pendiente_caja' ? `
      <div class="caja-actions">
        <button class="caja-btn aprobar" onclick="aprobarCaja('${p.id}')">✓ Aprobar</button>
        <button class="caja-btn rechazar" onclick="rechazarCaja('${p.id}')">✕ Rechazar</button>
      </div>` : ''

  const aprobadoInfo = p.estado === 'aprobada' && p.aprobador?.nombre
    ? `<span style="font-size:11px;color:var(--text3)">Aprobada por ${p.aprobador.nombre}</span>` : ''

  // Detalle de billetes si existe
  let billetesInfo = ''
  const lns = p.caja_lineas || []

  if (lns.length > 1) {
    // Varias líneas de caja en una misma partida: la tarjeta mostraba solo el NETO
    // y no se podía auditar. Ahora se desglosa movimiento por movimiento, cada uno
    // con su descripción y su propio conteo de billetes.
    const filas = lns.map(l => {
      const ing = l.tipo === 'debito'
      const m = parseFloat(l.monto) || 0
      const bs = denomStrFromRow(l.billetes)
      const txt = cajaEsc(l.descripcion || l.cuenta_nombre || '—')
      return `<div style="display:flex;justify-content:space-between;gap:12px;padding:2px 0">
          <span style="color:var(--text2)">${txt}${bs ? ` <span style="color:var(--text3)">· 💵 ${bs}</span>` : ''}</span>
          <span style="color:${ing ? 'var(--green)' : 'var(--red)'};white-space:nowrap">${ing ? '+' : '-'} L. ${m.toLocaleString('es-HN', { minimumFractionDigits: 2 })}</span>
        </div>`
    }).join('')
    billetesInfo = `<div style="margin-top:6px;font-size:11px;border-left:2px solid var(--border);padding-left:8px">${filas}</div>`
  } else if (p.billetes?.length) {
    const detalles = p.billetes.map(b => {
      const partes = denomStrFromRow(b)
      return partes ? `<span style="color:${b.tipo === 'ingreso' ? 'var(--green)' : 'var(--red)'}">${partes}</span>` : ''
    }).filter(Boolean)
    if (detalles.length) {
      billetesInfo = `<p style="margin-top:4px;font-size:11px">💵 ${detalles.join(' | ')}</p>`
    }
  }

  // Aviso de que el monto grande es un NETO, no un solo movimiento
  const netoInfo = lns.length > 1
    ? `<div style="text-align:right;font-size:10px;color:var(--text3);margin-top:2px">neto de ${lns.length} movimientos</div>` : ''

  return `
    <div class="caja-card ${p.estado}">
      <div class="caja-left">
        <div class="caja-icon ${iconClass}">${icon}</div>
        <div class="caja-info">
          <h4>Partida #${p.numero_partida || '—'} · ${p.descripcion}</h4>
          <p>${fecha} ${hora} · ${p.generador?.nombre || 'Sistema'} · Doc: ${p.numero_documento || '—'}</p>
          ${billetesInfo}
          ${aprobadoInfo}
        </div>
      </div>
      <div class="caja-right">
        <div>
          <div class="caja-monto ${montoClass}">${signo} L. ${p.caja_monto.toLocaleString('es-HN', { minimumFractionDigits: 2 })}</div>
          ${netoInfo}
          <div style="text-align:right;margin-top:4px"><span class="badge ${estadoBadge}">${estadoLabel}</span></div>
        </div>
        ${actions}
        <button class="btn btn-ghost" style="padding:6px 10px;font-size:13px;margin-top:6px" onclick="verPartida('${p.id}')" title="Ver partida"><svg class=ico aria-hidden=true><use href=#i-eye></use></svg></button>
      </div>
    </div>`
}

// Tarjeta de un cambio (mismo estilo que las de partida)
function cambioCardHTML(c) {
  const fmt = (v) => 'L. ' + (Number(v) || 0).toLocaleString('es-HN', { minimumFractionDigits: 2 })
  const fecha = c.created_at ? new Date(c.created_at).toLocaleDateString('es-HN') : '—'
  const hora = c.created_at ? new Date(c.created_at).toLocaleTimeString('es-HN', { hour: '2-digit', minute: '2-digit' }) : ''
  const iconStyle = 'background:rgba(200,162,74,0.15);color:var(--gold)'
  const badgeStyle = 'background:rgba(200,162,74,0.15);color:var(--gold)'

  if (c.tipo === 'usd') {
    const u = c.usd || {}
    const usdEntra = u.tipo === 'ingreso'                 // entran dólares → salen L.
    const dirLabel = usdEntra ? 'Entran USD · Salen L.' : 'Salen USD · Entran L.'
    const lpsSigno = usdEntra ? '-' : '+'
    const lpsClass = usdEntra ? 'egreso' : 'ingreso'
    const lps = Number(u.monto_lps) || 0
    const usd = Number(u.monto_usd) || 0
    const tc = Number(u.tipo_cambio) || 0
    const detBilletes = denomStrFromRow((c.lpsConteos || [])[0])
    const detalle =
      `<p style="margin-top:4px;font-size:11px">💱 $ ${usd.toLocaleString('es-HN', { minimumFractionDigits: 2 })} ↔ ${fmt(lps)} · TC ${tc.toFixed(4)} · ${dirLabel}</p>` +
      (detBilletes ? `<p style="margin-top:2px;font-size:11px">💵 <span style="color:${usdEntra ? 'var(--red)' : 'var(--green)'}">${detBilletes}</span></p>` : '')
    return `
    <div class="caja-card aprobada">
      <div class="caja-left">
        <div class="caja-icon" style="${iconStyle}">⇄</div>
        <div class="caja-info">
          <h4>💱 Cambio de dólares</h4>
          <p>${fecha} ${hora} · ${cajaEsc(c.por)}${u.descripcion ? ' · ' + cajaEsc(u.descripcion) : ''}</p>
          ${detalle}
        </div>
      </div>
      <div class="caja-right">
        <div>
          <div class="caja-monto ${lpsClass}">${lpsSigno} ${fmt(lps)}</div>
          <div style="text-align:right;margin-top:4px"><span class="badge" style="${badgeStyle}">Cambio USD</span></div>
        </div>
      </div>
    </div>`
  }

  // Cambio de billetes L. (neto cero: mismo total, cambian denominaciones)
  const cuentaLbl = String(c.cuenta_codigo || '').startsWith('110101') ? 'Caja Chica' : 'Caja General'
  const sale = denomStrFromRow(c.sale)
  const entra = denomStrFromRow(c.entra)
  const det = []
  if (sale) det.push(`<span style="color:var(--red)">Sale: ${sale}</span>`)
  if (entra) det.push(`<span style="color:var(--green)">Entra: ${entra}</span>`)
  const detalle = det.length ? `<p style="margin-top:4px;font-size:11px">💵 ${det.join(' &nbsp;·&nbsp; ')}</p>` : ''
  return `
    <div class="caja-card aprobada">
      <div class="caja-left">
        <div class="caja-icon" style="${iconStyle}">⇄</div>
        <div class="caja-info">
          <h4>🔄 Cambio de billetes · ${cuentaLbl}</h4>
          <p>${fecha} ${hora} · ${cajaEsc(c.por)} · mismo total, cambian denominaciones</p>
          ${detalle}
        </div>
      </div>
      <div class="caja-right">
        <div>
          <div class="caja-monto" style="color:var(--gold)">${fmt(c.monto)}</div>
          <div style="text-align:right;margin-top:4px"><span class="badge" style="${badgeStyle}">Cambio</span></div>
        </div>
      </div>
    </div>`
}

async function updateCajaBadge() {
  // Contar pendientes de caja para el badge del sidebar
  const { count, error } = await sb.from('partidas_contables')
    .select('*', { count: 'exact', head: true })
    .eq('estado', 'pendiente_caja')
  if (!error && count > 0) {
    const badge = document.getElementById('badge-caja')
    badge.classList.remove('hidden')
    badge.textContent = count
  } else {
    document.getElementById('badge-caja').classList.add('hidden')
  }
}

window.aprobarCaja = async (id) => {
  // Abrir conteo de billetes antes de aprobar
  const partida = cajaPartidas.find(p => p.id === id)
  // Varias líneas de caja: cada una tiene SU conteo. Antes se pedía un solo conteo por
  // el neto y se borraban todos: la #6741 perdió el de L 2,000 de cargos trucha (21/10/2026).
  if ((partida?.caja_lineas || []).length > 1) return aprobarCajaVariasLineas(partida)
  const desc = partida ? partida.descripcion : ''
  const monto = partida ? partida.caja_monto : 0
  const tipo = partida?.caja_tipo === 'ingreso' ? 'recibís' : 'entregás'

  // Cargar conteo existente si lo hay
  let existingBilletes = null
  const { data: conteoExist } = await sb.from('conteo_billetes')
    .select('*')
    .eq('partida_id', id)
    .limit(1)
  if (conteoExist?.length) {
    const c = conteoExist[0]
    existingBilletes = {
      500: c.den_500 || 0, 200: c.den_200 || 0, 100: c.den_100 || 0,
      50: c.den_50 || 0, 20: c.den_20 || 0, 10: c.den_10 || 0,
      5: c.den_5 || 0, 2: c.den_2 || 0, 1: c.den_1 || 0,
      _cheques: parseFloat(c.den_cheques) || 0
    }
  }

  openBilletes(
    `💵 Conteo de billetes · ${partida?.caja_tipo === 'ingreso' ? 'Ingreso' : 'Egreso'}`,
    `${desc} — Contá los billetes que ${tipo} (esperado: L. ${monto.toLocaleString('es-HN', {minimumFractionDigits:2})})`,
    async (montoContado, detalle) => {
      // Verificar si coincide
      if (Math.abs(montoContado - monto) > 0.01) {
        const diff = montoContado - monto
        const ok = confirm(`⚠️ El conteo (L. ${montoContado.toLocaleString('es-HN',{minimumFractionDigits:2})}) no coincide con el monto esperado (L. ${monto.toLocaleString('es-HN',{minimumFractionDigits:2})}).\n\nDiferencia: L. ${diff.toLocaleString('es-HN',{minimumFractionDigits:2})}\n\n¿Aprobar de todas formas?`)
        if (!ok) return
      }

      // Guardar conteo de billetes (borrar anterior si existe)
      const tipoConteo = partida?.caja_tipo === 'ingreso' ? 'ingreso' : 'egreso'
      // La cuenta de caja TIENE que quedar grabada. Sin ella el conteo no se puede
      // volver a emparejar con su línea al editar la partida, y se pierde.
      const _lineaCaja = (partida?.caja_lineas || [])
        .find(l => (l.tipo === 'debito' ? 'ingreso' : 'egreso') === tipoConteo)
      // Solo se reemplaza el conteo de ESTA caja: una partida que también mueve Caja Chica
      // (un traslado) conserva el conteo de la otra caja. Antes se borraban todos.
      let _delQ = sb.from('conteo_billetes').delete().eq('partida_id', id).eq('tipo', tipoConteo)
      if (_lineaCaja?.cuenta_codigo) _delQ = _delQ.or(`cuenta_codigo.eq.${_lineaCaja.cuenta_codigo},cuenta_codigo.is.null`)
      await _delQ
      const conteoBilletes = {
        partida_id: id,
        tipo: tipoConteo,
        cuenta_codigo: _lineaCaja?.cuenta_codigo || null,
        den_500: detalle[500] || 0,
        den_200: detalle[200] || 0,
        den_100: detalle[100] || 0,
        den_50: detalle[50] || 0,
        den_20: detalle[20] || 0,
        den_10: detalle[10] || 0,
        den_5: detalle[5] || 0,
        den_2: detalle[2] || 0,
        den_1: detalle[1] || 0,
        den_cheques: detalle._cheques || 0,
        total_billetes: DENOMINACIONES.reduce((s, d) => s + (detalle[d] || 0), 0),
        total_monto: montoContado,
        registrado_por: currentProfile.id,
      }
      console.log('[CONTEO] Insertando conteo de billetes:', JSON.stringify(conteoBilletes))
      const { data: conteoData, error: conteoErr } = await sb.from('conteo_billetes').insert(conteoBilletes).select()
      if (conteoErr) {
        console.error('[CONTEO] Error al guardar conteo:', conteoErr)
        toast('⚠️ Error guardando conteo de billetes: ' + conteoErr.message, 'error')
        return // No aprobar si el conteo no se pudo guardar
      }
      console.log('[CONTEO] Conteo guardado OK:', conteoData)

      // Aprobar la partida
      const { error } = await sb.from('partidas_contables').update({
        estado: 'aprobada',
        aprobada_at: new Date().toISOString(),
        aprobada_por: currentProfile.id
      }).eq('id', id)
      if (error) { toast('Error: ' + error.message, 'error'); return }
      toast('Entrega aprobada y contabilizada ✓', 'success')
      loadCaja()
    },
    existingBilletes
  )
}

// Aprobación de una partida con VARIAS líneas de caja: se conserva el conteo de cada
// línea (emparejado por tipo + monto + cuenta, como en la tarjeta) y solo se pide contar
// las líneas que no lo tienen, una por una y por su propio monto. Nunca se borra nada.
async function aprobarCajaVariasLineas(partida) {
  const id = partida.id
  const fmtL = (v) => (parseFloat(v) || 0).toLocaleString('es-HN', { minimumFractionDigits: 2 })
  const { data: conteos, error: cErr } = await sb.from('conteo_billetes').select('*').eq('partida_id', id)
  if (cErr) { toast('No se pudieron leer los conteos: ' + cErr.message, 'error'); return }
  const pool = [...(conteos || [])]
  const faltan = []
  for (const l of partida.caja_lineas) {
    const tipo = l.tipo === 'debito' ? 'ingreso' : 'egreso'
    const i = pool.findIndex(c => c.tipo === tipo
      && (!c.cuenta_codigo || c.cuenta_codigo === l.cuenta_codigo)
      && Math.abs((parseFloat(c.total_monto) || 0) - (parseFloat(l.monto) || 0)) < 0.01)
    if (i >= 0) pool.splice(i, 1)
    else faltan.push({ ...l, tipoConteo: tipo })
  }

  const nuevos = []
  for (const l of faltan) {
    const monto = parseFloat(l.monto) || 0
    const desc = l.descripcion || l.cuenta_nombre || partida.descripcion || ''
    const det = await new Promise(resolve => {
      openBilletes(
        `💵 Conteo · ${l.tipoConteo === 'ingreso' ? 'Ingreso' : 'Egreso'} (${faltan.indexOf(l) + 1} de ${faltan.length})`,
        `${desc} — Contá los billetes de ESTA línea (esperado: L. ${fmtL(monto)})`,
        (montoContado, detalle) => resolve({ montoContado, detalle }),
        null, null, l.cuenta_codigo
      )
      // Si se cierra el conteo sin confirmar, la aprobación se cancela
      const obs = setInterval(() => {
        const m = document.getElementById('modal-billetes')
        if (m && !m.classList.contains('open')) { clearInterval(obs); resolve(null) }
      }, 400)
    })
    if (!det) { toast('Aprobación cancelada: faltó contar una línea', 'info'); return }
    if (Math.abs(det.montoContado - monto) > 0.01 &&
        !confirm(`⚠️ El conteo (L. ${fmtL(det.montoContado)}) no coincide con la línea (L. ${fmtL(monto)}).\n\n¿Aprobar de todas formas?`)) return
    const d = det.detalle
    nuevos.push({
      partida_id: id, tipo: l.tipoConteo, cuenta_codigo: l.cuenta_codigo || null,
      den_500: d[500] || 0, den_200: d[200] || 0, den_100: d[100] || 0, den_50: d[50] || 0, den_20: d[20] || 0,
      den_10: d[10] || 0, den_5: d[5] || 0, den_2: d[2] || 0, den_1: d[1] || 0, den_cheques: d._cheques || 0,
      total_billetes: DENOMINACIONES.reduce((s, x) => s + (d[x] || 0), 0),
      total_monto: det.montoContado, registrado_por: currentProfile.id,
    })
  }

  if (!nuevos.length) {
    const resumen = partida.caja_lineas.map(l => `• ${l.descripcion || l.cuenta_nombre || '—'}: ${l.tipo === 'debito' ? '+' : '-'} L. ${fmtL(l.monto)}`).join('\n')
    if (!confirm(`Todas las líneas de caja ya tienen su conteo:\n\n${resumen}\n\n¿Aprobar la partida?`)) return
  } else {
    const { error: insErr } = await sb.from('conteo_billetes').insert(nuevos)
    if (insErr) { toast('⚠️ Error guardando conteo de billetes: ' + insErr.message, 'error'); return }
  }

  const { error } = await sb.from('partidas_contables').update({
    estado: 'aprobada', aprobada_at: new Date().toISOString(), aprobada_por: currentProfile.id
  }).eq('id', id)
  if (error) { toast('Error: ' + error.message, 'error'); return }
  toast('Entrega aprobada y contabilizada ✓', 'success')
  loadCaja()
}

window.rechazarCaja = async (id) => {
  const motivo = prompt('Motivo del rechazo (opcional):')
  if (motivo === null) return // canceló el prompt
  const { error } = await sb.from('partidas_contables').update({
    estado: 'rechazada'
  }).eq('id', id)
  if (error) { toast('Error: ' + error.message, 'error'); return }
  toast('Entrega rechazada', 'info')
  loadCaja()
}

// Cargar badge de caja al iniciar (solo super_admin)
async function initCajaBadge() {
  if (currentProfile?.rol === 'super_admin') {
    await updateCajaBadge()
  }
}

// ══════════════════════════════════════════════
// ── PENDIENTES DE APROBACIÓN
// ══════════════════════════════════════════════

async function loadAprobaciones() {
  const container = document.getElementById('lista-aprobaciones')
  container.innerHTML = '<div style="text-align:center;padding:40px;color:var(--text3)"><div class="spinner"></div></div>'

  // Buscar partidas en borrador (modificadas por auxiliar) y pendientes de anulación
  const { data, error } = await sb.from('partidas_contables')
    .select('*, modificador:usuarios!modificada_por(nombre), generador:usuarios!generada_por(nombre)')
    .in('estado', ['borrador', 'pendiente_anulacion'])
    .order('modificada_at', { ascending: false, nullsFirst: false })

  if (error) {
    container.innerHTML = `<div class="empty-state"><div class="empty-icon">⚠️</div><div class="empty-text">${error.message}</div></div>`
    return
  }

  // Actualizar badge
  const badge = document.getElementById('badge-aprobaciones')
  if (data?.length > 0) { badge.classList.remove('hidden'); badge.textContent = data.length }
  else badge.classList.add('hidden')

  if (!data?.length) {
    container.innerHTML = '<div class="empty-state"><div class="empty-icon">✅</div><div class="empty-text">No hay partidas pendientes de aprobación</div><div class="empty-sub">Todo está al día</div></div>'
    return
  }

  const fmt = (v) => parseFloat(v || 0).toLocaleString('es-HN', { minimumFractionDigits: 2 })

  container.innerHTML = `
    <div style="margin-bottom:12px;display:flex;gap:10px">
      <div class="stat-card" style="flex:1"><div class="stat-num" style="color:var(--amber)">${data.filter(p => p.estado === 'borrador').length}</div><div class="stat-label"><span class="stat-dot" style="background:var(--amber)"></span>Modificadas</div></div>
      <div class="stat-card" style="flex:1"><div class="stat-num" style="color:var(--red)">${data.filter(p => p.estado === 'pendiente_anulacion').length}</div><div class="stat-label"><span class="stat-dot" style="background:var(--red)"></span>Pend. anulación</div></div>
    </div>
    <div class="table-wrap">
      <table>
        <thead><tr>
          <th>N°</th><th>Fecha</th><th>Descripción</th><th>Total</th>
          <th>Modificado por</th><th>Fecha modif.</th><th>Estado</th><th style="width:180px">Acciones</th>
        </tr></thead>
        <tbody>${data.map(p => {
          const esAnulacion = p.estado === 'pendiente_anulacion'
          const modificador = p.modificador?.nombre || p.generador?.nombre || '—'
          const fechaMod = p.modificada_at ? new Date(p.modificada_at).toLocaleDateString('es-HN') + ' ' + new Date(p.modificada_at).toLocaleTimeString('es-HN', {hour:'2-digit',minute:'2-digit'}) : '—'
          return `<tr style="cursor:pointer" onclick="verPartidaAprobacion('${p.id}')" title="Ver la partida">
            <td class="mono" style="color:var(--gold)">${p.numero_partida || '—'}</td>
            <td class="mono" style="font-size:12px">${new Date(p.fecha_partida + 'T12:00:00').toLocaleDateString('es-HN')}</td>
            <td style="max-width:200px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px">${p.descripcion}</td>
            <td class="mono" style="font-weight:500">L. ${fmt(p.total)}</td>
            <td style="font-size:12px;color:var(--amber)">${modificador}</td>
            <td style="font-size:11px;color:var(--text3)">${fechaMod}</td>
            <td><span class="badge ${esAnulacion ? 'badge-red' : 'badge-amber'}">${esAnulacion ? '⚠ Anulación' : 'Modificada'}</span></td>
            <td style="display:flex;gap:6px" onclick="event.stopPropagation()">
              <button class="btn btn-ghost" onclick="aprobarPartidaPendiente('${p.id}')" style="padding:4px 10px;font-size:11px;color:var(--green);border-color:var(--green)">${esAnulacion ? '✓ Anular' : '✓ Aprobar'}</button>
              <button class="btn btn-ghost" onclick="rechazarPartidaPendiente('${p.id}')" style="padding:4px 10px;font-size:11px;color:var(--red);border-color:var(--red)">✕ Rechazar</button>
            </td>
          </tr>`
        }).join('')}
        </tbody>
      </table>
    </div>`
}

// Detalle de una partida pendiente: cuentas, centros, montos y adjuntos, con las
// mismas acciones de la lista (aprobar/anular, rechazar) más abrirla en el editor.
window.verPartidaAprobacion = async (id) => {
  document.getElementById('modal-ver-aprob')?.remove()
  const ov = document.createElement('div')
  ov.id = 'modal-ver-aprob'
  ov.className = 'modal-backdrop open'
  ov.innerHTML = '<div class="modal" style="width:min(1000px,96vw);max-width:96vw"><div style="text-align:center;padding:30px"><div class="spinner"></div></div></div>'
  ov.addEventListener('click', e => { if (e.target === ov) ov.remove() })
  document.body.appendChild(ov)

  const [{ data: p, error }, { data: lineas }, { data: centros }] = await Promise.all([
    sb.from('partidas_contables')
      .select('*, modificador:usuarios!modificada_por(nombre), generador:usuarios!generada_por(nombre)').eq('id', id).single(),
    sb.from('lineas_partida').select('*').eq('partida_id', id).order('id'),
    sb.from('centros_costo').select('id, nombre')
  ])
  if (error || !p) { ov.remove(); toast('No se pudo cargar la partida', 'error'); return }
  const fmt = (v) => parseFloat(v || 0).toLocaleString('es-HN', { minimumFractionDigits: 2 })
  const esc = (t) => String(t ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))
  const cc = Object.fromEntries((centros || []).map(c => [c.id, c.nombre]))
  const ls = (lineas || []).slice().sort((a, b) => (a.tipo === b.tipo ? 0 : a.tipo === 'debito' ? -1 : 1))
  const totD = ls.filter(l => l.tipo === 'debito').reduce((a, l) => a + (+l.monto || 0), 0)
  const totC = ls.filter(l => l.tipo === 'credito').reduce((a, l) => a + (+l.monto || 0), 0)
  const cuadra = Math.abs(totD - totC) < 0.01
  const esAnulacion = p.estado === 'pendiente_anulacion'

  // Adjuntos (rutas en el bucket de facturas, separadas por coma)
  let adjuntos = ''
  const paths = String(p.adjunto_url || '').split(',').map(x => x.trim()).filter(Boolean)
  if (paths.length) {
    const links = []
    for (let i = 0; i < paths.length; i++) {
      const { data: su } = await sb.storage.from('facturas-compras').createSignedUrl(paths[i], 3600)
      if (su?.signedUrl) links.push(`<a href="${su.signedUrl}" target="_blank" style="color:var(--blue);font-size:12px">📷 Adjunto ${i + 1}</a>`)
    }
    adjuntos = links.join(' · ')
  }

  const modif = p.modificador?.nombre || p.generador?.nombre || '—'
  const fechaMod = p.modificada_at ? new Date(p.modificada_at).toLocaleString('es-HN') : '—'
  ov.querySelector('.modal').innerHTML = `
    <div class="modal-title">Partida #${p.numero_partida || '—'} · ${esAnulacion ? '<span class="badge badge-red">⚠ Pend. anulación</span>' : '<span class="badge badge-amber">Modificada</span>'}</div>
    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:8px 16px;font-size:13px;margin-bottom:12px">
      <div><span style="color:var(--text3)">Fecha:</span> ${new Date(p.fecha_partida + 'T12:00:00').toLocaleDateString('es-HN')}</div>
      <div><span style="color:var(--text3)">Origen:</span> ${esc(p.tipo_origen || '—')}</div>
      <div><span style="color:var(--text3)">Documento:</span> <span class="mono">${esc(p.numero_documento || '—')}</span></div>
      <div><span style="color:var(--text3)">Modificada por:</span> <span style="color:var(--amber)">${esc(modif)}</span> · ${fechaMod}</div>
    </div>
    <div style="font-size:13px;margin-bottom:10px">${esc(p.descripcion || '')}</div>
    ${adjuntos ? `<div style="margin-bottom:10px">${adjuntos}</div>` : ''}
    <div class="table-wrap" style="max-height:52vh;overflow:auto">
      <table>
        <thead><tr><th>Cuenta</th><th>Centro</th><th>Descripción</th><th style="text-align:right">Debe</th><th style="text-align:right">Haber</th><th>Fiscal</th></tr></thead>
        <tbody>${ls.map(l => `<tr>
          <td><span class="mono" style="color:var(--gold)">${esc(l.cuenta_codigo || '—')}</span> <span style="font-size:12px">${esc(l.cuenta_nombre || '')}</span></td>
          <td style="font-size:12px">${esc(cc[l.centro_costo_id] || '—')}</td>
          <td style="font-size:12px;max-width:260px">${esc(l.descripcion || '')}</td>
          <td class="mono" style="text-align:right">${l.tipo === 'debito' ? fmt(l.monto) : ''}</td>
          <td class="mono" style="text-align:right">${l.tipo === 'credito' ? fmt(l.monto) : ''}</td>
          <td style="text-align:center">${l.aplica_fiscal ? '✓' : ''}</td>
        </tr>`).join('')}</tbody>
        <tfoot><tr style="font-weight:600">
          <td colspan="3" style="text-align:right">${cuadra ? '<span style="color:var(--green)">Cuadrada ✓</span>' : `<span style="color:var(--red)">DESCUADRADA por L. ${fmt(Math.abs(totD - totC))}</span>`} · TOTALES</td>
          <td class="mono" style="text-align:right">${fmt(totD)}</td><td class="mono" style="text-align:right">${fmt(totC)}</td><td></td>
        </tr></tfoot>
      </table>
    </div>
    <div class="modal-actions" style="margin-top:14px;display:flex;gap:8px;flex-wrap:wrap">
      <button class="btn btn-ghost" onclick="document.getElementById('modal-ver-aprob').remove()">Cerrar</button>
      <button class="btn btn-ghost" onclick="document.getElementById('modal-ver-aprob').remove();editarPartida('${p.id}')">✎ Abrir en el editor</button>
      <span style="flex:1"></span>
      <button class="btn btn-ghost" style="color:var(--red);border-color:var(--red)" onclick="document.getElementById('modal-ver-aprob').remove();rechazarPartidaPendiente('${p.id}')">✕ Rechazar</button>
      <button class="btn btn-gold" ${!cuadra && !esAnulacion ? 'disabled title="La partida no cuadra"' : ''} onclick="document.getElementById('modal-ver-aprob').remove();aprobarPartidaPendiente('${p.id}')">${esAnulacion ? '✓ Anular' : '✓ Aprobar'}</button>
    </div>`
}

window.aprobarPartidaPendiente = async (id) => {
  // Cargar partida para saber si es anulación o modificación
  const { data: partida } = await sb.from('partidas_contables').select('estado, numero_partida').eq('id', id).single()
  if (!partida) { toast('Partida no encontrada', 'error'); return }

  if (partida.estado === 'pendiente_anulacion') {
    if (!confirm('¿Aprobar la anulación de esta partida?\n\nLa partida quedará como anulada.')) return
    const { error } = await sb.from('partidas_contables').update({
      estado: 'anulada',
      aprobada_por: currentProfile.id,
      aprobada_at: new Date().toISOString(),
    }).eq('id', id)
    if (error) { toast('Error: ' + error.message, 'error'); return }
    if (!error) await limpiarDatosImportacion(id)
    await _sincronizarPagoCxP(partida.numero_partida, false)  // pago CxP anulado → liberar cargos
    toast('Partida anulada ✓', 'success')
  } else {
    if (!confirm('¿Aprobar esta partida modificada?')) return
    const { error } = await sb.from('partidas_contables').update({
      estado: 'aprobada',
      aprobada_por: currentProfile.id,
      aprobada_at: new Date().toISOString(),
    }).eq('id', id)
    if (error) { toast('Error: ' + error.message, 'error'); return }
    await _sincronizarPagoCxP(partida.numero_partida, true)   // pago CxP aprobado → marcar cargos
    toast('Partida aprobada ✓', 'success')
  }
  loadAprobaciones()
}

window.rechazarPartidaPendiente = async (id) => {
  const motivo = prompt('Motivo del rechazo (opcional):')
  if (motivo === null) return

  const { data: partida } = await sb.from('partidas_contables').select('estado').eq('id', id).single()

  if (partida?.estado === 'pendiente_anulacion') {
    // Rechazar anulación = volver a aprobada
    const { error } = await sb.from('partidas_contables').update({
      estado: 'aprobada',
      modificada_por: null,
      modificada_at: null,
    }).eq('id', id)
    if (error) { toast('Error: ' + error.message, 'error'); return }
    toast('Anulación rechazada · Partida restaurada como aprobada', 'info')
  } else {
    // Rechazar modificación = marcar como rechazada
    const { error } = await sb.from('partidas_contables').update({
      estado: 'rechazada',
    }).eq('id', id)
    if (error) { toast('Error: ' + error.message, 'error'); return }
    toast('Modificación rechazada', 'info')
  }
  loadAprobaciones()
}

// Cargar badge de aprobaciones al iniciar
async function initAprobacionesBadge() {
  if (['super_admin', 'contador'].includes(currentProfile?.rol)) {
    const { count } = await sb.from('partidas_contables')
      .select('id', { count: 'exact', head: true })
      .in('estado', ['borrador', 'pendiente_anulacion'])
    const badge = document.getElementById('badge-aprobaciones')
    if (count > 0) { badge.classList.remove('hidden'); badge.textContent = count }
    else badge.classList.add('hidden')
  }
}

// ══════════════════════════════════════════════
// ── SINCRONIZACIÓN LIBRO DE COMPRAS / VENTAS
// ══════════════════════════════════════════════

async function syncLibroCompras(partidaId, fecha, numDocumento, lineasValidas, descripcion) {
  const r2 = (v) => Math.round((+v || 0) * 100) / 100
  const algunaFiscal = lineasValidas.some(l => l.aplica_fiscal)

  // Si la partida ya no es fiscal, limpiar cualquier fila previa de esta partida y salir
  if (!algunaFiscal) {
    if (partidaId) await sb.from('libro_compras').delete().eq('partida_id', partidaId)
    return
  }

  const lineaProveedor = lineasValidas.find(l => l.cuenta_codigo?.startsWith('210101'))
  const lineaCaja = lineasValidas.find(l => l.cuenta_codigo?.startsWith('1101'))
  const lineaInventario = lineasValidas.find(l => l.cuenta_codigo?.startsWith('110501'))
  // TODAS las líneas de ISV con monto > 0 (puede haber varias facturas en una partida)
  const isvLines = lineasValidas.filter(l => l.cuenta_codigo?.startsWith('110402') && (+l.monto || 0) > 0)

  // Clasificación costo/gasto: costo si la partida tiene un débito en 510101 (costo de
  // adquisición) o en 110501 (inventario). Si no, se considera gasto.
  const tipoCompra = lineasValidas.some(l => l.tipo === 'debito'
    && (l.cuenta_codigo?.startsWith('510101') || l.cuenta_codigo?.startsWith('110501')))
    ? 'costo' : 'gasto'

  const cuentaProv = lineaProveedor?.cuenta_codigo || ''
  const formaPago = lineaProveedor ? 'credito' : (lineaCaja ? 'contado' : 'otro')
  const centroCostoId = lineaInventario?.centro_costo_id
    || lineasValidas.find(l => l.tipo === 'debito' && !l.cuenta_codigo?.startsWith('110402'))?.centro_costo_id
    || lineasValidas[0]?.centro_costo_id || null

  // Proveedor "general" de la partida (cuando la línea de ISV no lo trae en su descripción)
  let provGeneral = lineaProveedor?.cuenta_nombre || lineaProveedor?.descripcion || ''
  if (!provGeneral && numDocumento) {
    const { data: fc } = await sb.from('facturas_compras')
      .select('proveedor_rel:proveedores(nombre)')
      .eq('numero_factura', numDocumento)
      .order('created_at', { ascending: false })
      .limit(1).maybeSingle()
    provGeneral = fc?.proveedor_rel?.nombre || ''
  }
  if (!provGeneral && descripcion && descripcion.includes('·')) provGeneral = descripcion.split('·')[0].trim()

  // Extrae { proveedor, n° factura } de la descripción de una línea (ej. "AGUA LA TIGRA FACT# 6729")
  const parseLinea = (desc) => {
    const d = (desc || '').trim()
    const m = d.match(/(?:fact\.?\s*#?\s*|#\s*)([\w\-\/.]+)/i)
    const numfac = m ? m[1] : ''
    let prov = m ? d.slice(0, m.index).trim() : ''
    prov = prov.replace(/\bfact\.?\b/i, '').replace(/[#·\-\s]+$/, '').trim()
    return { numfac, prov }
  }

  // Una fila por línea de ISV; si no hay ISV pero es fiscal, una sola fila (exento)
  const baseRows = []
  if (isvLines.length) {
    // Base REAL de la partida = débitos que no son ISV (costo/inventario/gasto).
    // Si hay una sola factura, la usamos tal cual para que los centavos del libro
    // cuadren exactos con el asiento (no reconstruir la base dividiendo el ISV).
    // No son base: débitos a caja/bancos (1101*, ej. el vuelto que regresa a caja
    // chica para cuadrar) ni el diferencial cambiario por monedas de vuelto.
    const noEsBase = (l) => {
      const cod = l.cuenta_codigo || ''
      return cod.startsWith('110402') || cod.startsWith('1101') || cod.startsWith('620101-006')
        || /DIFERENCIAL\s+CAMBIARIO/i.test(l.cuenta_nombre || '')
    }
    // Pero un débito a 1101 que no es vuelto (ej. 110101-004 valores por liquidar: artículos
    // de un socio que vinieron en la MISMA factura) sí es base: el ISV de la factura los
    // cubre. Se nota porque sin ellos el ISV pasaría del 15% de la base.
    const debBase = (excluirCaja) => r2(lineasValidas
      .filter(l => l.tipo === 'debito' && (excluirCaja ? !noEsBase(l)
        : !(l.cuenta_codigo || '').startsWith('110402') && !(l.cuenta_codigo || '').startsWith('620101-006')
          && !/DIFERENCIALs+CAMBIARIO/i.test(l.cuenta_nombre || '')))
      .reduce((s, l) => s + (+l.monto || 0), 0))
    const isvTot = r2(isvLines.reduce((s, l) => s + (+l.monto || 0), 0))
    const baseSinCaja = debBase(true)
    const baseRealTot = isvTot > r2(baseSinCaja * 0.15) + 0.05 ? debBase(false) : baseSinCaja
    for (const li of isvLines) {
      const isv = r2(li.monto)
      const { numfac, prov } = parseLinea(li.descripcion)
      // El "Número de documento" de la partida manda como N° de factura cuando
      // hay UNA sola factura (caso normal). Con varias facturas en una misma
      // partida, cada línea usa el N° que trae en su descripción (#...).
      const nfac = (isvLines.length === 1 && numDocumento) ? numDocumento : (numfac || numDocumento || '')
      // Base: real del asiento si hay una sola factura; si hay varias, se
      // reparte por línea (no se puede asociar cada costo a su factura sin ambigüedad).
      const subtotal = (isvLines.length === 1 && baseRealTot > 0) ? baseRealTot : r2(isv / 0.15)
      baseRows.push({
        numero_factura: nfac,
        proveedor: prov || provGeneral || '',
        isv,
        subtotal,
        total: r2(subtotal + isv),
        productos: li.descripcion || descripcion,
        centro_costo_id: li.centro_costo_id || centroCostoId,
      })
    }
  } else {
    const subBase = lineaInventario ? r2(lineaInventario.monto)
      : r2(lineasValidas.filter(l => l.tipo === 'credito').reduce((s, l) => s + l.monto, 0))
    baseRows.push({
      numero_factura: numDocumento || '', proveedor: provGeneral || '',
      isv: 0, subtotal: subBase, total: subBase,
      productos: descripcion, centro_costo_id: centroCostoId,
    })
  }

  // Preservar la selección del contador (incluir_fiscal / periodo_fiscal / rtn) por n° de factura
  const { data: previas } = await sb.from('libro_compras')
    .select('numero_factura, incluir_fiscal, periodo_fiscal, rtn_proveedor')
    .eq('partida_id', partidaId)
  const previasArr = previas || []
  const prevMap = {}
  previasArr.forEach(p => { prevMap[p.numero_factura] = p })

  // Reemplazar las filas de esta partida (borra y reinserta)
  if (partidaId) await sb.from('libro_compras').delete().eq('partida_id', partidaId)

  // RTN: el que ya tenía la fila (lo pudo corregir el contador); si es nueva, el del proveedor en el catálogo
  const provRtnMap = {}
  const nombresProv = [...new Set(baseRows.map(b => b.proveedor).filter(Boolean))]
  if (nombresProv.length) {
    const { data: pr } = await sb.from('proveedores').select('nombre, rtn').in('nombre', nombresProv)
    ;(pr || []).forEach(p => { if (p.rtn) provRtnMap[p.nombre] = p.rtn })
  }

  const registros = baseRows.map(b => {
    // Match por N° de factura; si no calza y hay 1↔1 (una sola factura en la
    // partida), preservar igual por posición para no perder check/período/RTN
    // cuando cambia el N° de factura (ej. al corregirlo en la partida).
    let prev = prevMap[b.numero_factura]
    if (!prev && baseRows.length === 1 && previasArr.length === 1) prev = previasArr[0]
    const reg = {
      centro_costo_id: b.centro_costo_id,
      fecha,
      numero_factura: b.numero_factura,
      numero_documento: b.numero_factura,
      proveedor: b.proveedor,
      rtn_proveedor: prev?.rtn_proveedor || provRtnMap[b.proveedor] || '',
      cuenta_proveedor: cuentaProv,
      subtotal: b.subtotal,
      isv: b.isv,
      total: b.total,
      forma_pago: formaPago,
      productos: b.productos,
      incluir_fiscal: prev ? prev.incluir_fiscal : true,
      tipo_compra: tipoCompra,
      origen: 'manual',
      partida_id: partidaId,
    }
    if (prev?.periodo_fiscal) reg.periodo_fiscal = prev.periodo_fiscal
    return reg
  })

  if (registros.length) {
    const { error: insErr } = await sb.from('libro_compras').insert(registros)
    if (insErr) console.error('syncLibroCompras insert:', insErr.message || insErr)
  }
}

// ══════════════════════════════════════════════
// ── IMPORTAR VENTAS TALLER ALPHA
// ══════════════════════════════════════════════

// Mapeo de cuentas
const IMPORT_CUENTAS = {
  caja_general:      { codigo: '110102',      nombre: 'CAJA GENERAL' },
  venta_tecnimax:    { codigo: '410101-001',  nombre: 'VENTA DE BODEGA TECNIMAX' },
  isv_ventas:        { codigo: '210201-001',  nombre: 'IMPUESTO SOBRE VENTAS' },
  venta_yonker:      { codigo: '410101-002',  nombre: 'VENTA YONKER TECNIMAX' },
  venta_tecnimax_int:{ codigo: '410301-001',  nombre: 'VENTA TECNIMAX 2' },
  venta_yonker_int:  { codigo: '410301-002',  nombre: 'VENTA YONKER TECNIMAX 2' },
  bono_tecnimax:     { codigo: '410301-003',  nombre: 'BONO POR VENTA TECNIMAX' },
  // Yonker cambió de sistema de cobro. Su detalle de clientes y de depósitos
  // vive en el sistema Yonker, así que acá entra consolidado por día: una sola
  // línea de CxC y una sola de cuenta puente. El auxiliar solo necesita que
  // caja y bancos cuadren.
  cxc_yonker:        { codigo: '110201-031',  nombre: 'CUENTA PUENTE RECIBOS YONKER (CxC)' },
  puente_yonker:     { codigo: '210101-031',  nombre: 'CUENTA PUENTE RECIBOS YONKER' },
  // Notas de crédito (hojas "Notas de crédito" y "Saldo a favor usado" del reporte)
  saldo_favor_yonker:{ codigo: '210101-032',  nombre: 'SALDO A FAVOR CLIENTES YONKER (NOTAS DE CREDITO)' },
  devol_yonker:      { codigo: '410201-002',  nombre: 'DEVOLUCIONES S/VENTAS YONKER' },
  devol_tecnimax:    { codigo: '410201-001',  nombre: 'DEVOLUCIONES S/VENTAS TECNIMAX' },
  otros_ingresos:    { codigo: '410305-009',  nombre: 'OTROS INGRESOS' },
}

let importFiles = []
let importData = null
let importFiscalTab = 'tecnimax'

// Inserta SOLO las ventas a crédito del archivo ya procesado en libro_ventas (sin crear partida).
// Idempotente: no duplica las que ya estén (dedupe por factura_electronica).
window.sincronizarCreditoLibro = async () => {
  if (!importData) { toast('Primero procesá el archivo (Paso 1).', 'error'); return }
  const fecha = document.getElementById('imp-fecha')?.value
  if (!fecha) { toast('Indicá la fecha del reporte.', 'error'); return }
  const empresas = window._empresas?.() || []
  const ccTecni = empresas.find(e => e.nombre.toLowerCase().includes('tecni') && !e.nombre.toLowerCase().includes('yonker'))
  const ccYonker = empresas.find(e => e.nombre.toLowerCase().includes('yonker'))
  const isvW = window._isvWarnings || {}

  const reg = (f, ccId) => ({
    centro_costo_id: ccId, fecha,
    factura_interna: String(f.factura_interna || ''),
    factura_electronica: f.factura_electronica || '',
    cliente: f.cliente || '', rtn_cliente: f.rtn || '',
    subtotal: Math.round((f.subtotal || 0) * 100) / 100,
    total_gravado: Math.round((f.total_gravado || 0) * 100) / 100,
    total_exento: Math.round((f.total_exento || 0) * 100) / 100,
    isv: Math.round((f.impuestos || 0) * 100) / 100,
    total: Math.round((f.total || 0) * 100) / 100,
    monto_efectivo: 0, monto_tarjeta: 0, monto_transferencia: 0,
    incluir_fiscal: true, origen: 'import_alpha', partida_id: null,
    observaciones: isvW[f.factura_electronica] || null,
  })

  const registros = []
  if (importData.tecnimax_fiscal?.facturasCredito?.length) for (const f of importData.tecnimax_fiscal.facturasCredito) registros.push(reg(f, ccTecni?.id || null))
  if (importData.yonker_fiscal?.facturasCredito?.length) for (const f of importData.yonker_fiscal.facturasCredito) registros.push(reg(f, ccYonker?.id || null))

  if (!registros.length) { toast('Este archivo no tiene ventas a crédito.', 'info'); return }

  const facts = registros.map(r => r.factura_electronica).filter(Boolean)
  let existentes = new Set()
  if (facts.length) {
    const { data: ya } = await sb.from('libro_ventas').select('factura_electronica').in('factura_electronica', facts)
    existentes = new Set((ya || []).map(x => x.factura_electronica))
  }
  const nuevos = registros.filter(r => !r.factura_electronica || !existentes.has(r.factura_electronica))
  if (!nuevos.length) { toast('Las ventas a crédito de este archivo ya estaban en el libro.', 'info'); return }

  const { error } = await sb.from('libro_ventas').insert(nuevos)
  if (error) { toast('Error: ' + error.message, 'error'); return }
  toast(`✅ ${nuevos.length} venta(s) a crédito agregada(s) al libro de ventas`, 'success')
  if (window.logActividad) window.logActividad('sync_credito_libro', 'importar', `Sincronizó ${nuevos.length} ventas a crédito al libro (${fecha})`)
}

function initImport() {
  // Default: fecha de ayer (los reportes siempre son del día anterior)
  const ayer = new Date()
  ayer.setDate(ayer.getDate() - 1)
  document.getElementById('imp-fecha').value = localDateStr(ayer)
  const fecha = document.getElementById('imp-fecha').value
  document.getElementById('imp-desc').value = `Ventas Alpha ${fecha}`
  resetImport()
  document.getElementById('import-step1').classList.remove('hidden')
}

window.onImportFiles = (input) => {
  importFiles = Array.from(input.files || [])
  const list = document.getElementById('import-file-list')
  if (!importFiles.length) { list.innerHTML = ''; return }
  list.innerHTML = importFiles.map(f => `
    <div class="imp-file-item">
      <span class="imp-file-icon">📊</span>
      <span class="imp-file-name">${f.name}</span>
      <span style="font-size:11px;color:var(--text3)">${(f.size/1024).toFixed(0)} KB</span>
    </div>`).join('')
  document.getElementById('import-zone').classList.add('has-file')
  document.getElementById('btn-procesar-import').disabled = false
}

function parseAlphaExcel(arrayBuffer) {
  const wb = XLSX.read(arrayBuffer, { type: 'array' })
  
  // ── Parsear una hoja individual ──
  function parseSheet(ws) {
    const data = XLSX.utils.sheet_to_json(ws, { header: 1, defval: null })
    let headerRow = -1, colMap = {}
    for (let r = 0; r < Math.min(20, data.length); r++) {
      const row = data[r]
      if (!row) continue
      for (let c = 0; c < row.length; c++) {
        const val = String(row[c] || '').trim().toLowerCase()
        if (val === 'no. factura interna' || val.includes('factura interna')) {
          headerRow = r
          for (let cc = 0; cc < row.length; cc++) {
            const h = String(row[cc] || '').trim().toLowerCase()
            if (h.includes('factura electr')) colMap.factura_electronica = cc
            else if (h.includes('factura interna')) colMap.factura_interna = cc
            else if (h === 'cliente') colMap.cliente = cc
            else if (h === 'rtn') colMap.rtn = cc
            else if (h === 'subtotal') colMap.subtotal = cc
            else if (h === 'impuestos' && !h.includes('devuelto') && !h.includes('servicio')) colMap.impuestos = cc
            else if (h === 'total') colMap.total = cc
            else if (h.includes('total exento')) colMap.total_exento = cc
            else if (h.includes('total gravado') && !h.includes('15')) colMap.total_gravado = cc
            else if (h === 'fecha') colMap.fecha = cc
            else if (h.includes('monto en tarjeta')) colMap.monto_tarjeta = cc
            else if (h.includes('monto en efectivo')) colMap.monto_efectivo = cc
            else if (h.includes('monto transacción') || h.includes('monto transaccion')) colMap.monto_transferencia = cc
            else if (h.includes('tipo de venta')) colMap.tipo_venta = cc
            else if (h.includes('código cliente') || h.includes('codigo cliente')) colMap.codigo_cliente = cc
            else if (h === 'facturado por') colMap.facturado_por = cc
            else if (h === 'descuento') colMap.descuento = cc
          }
          break
        }
      }
      if (headerRow >= 0) break
    }
    if (headerRow < 0) headerRow = 8
    if (!colMap.factura_interna && colMap.factura_interna !== 0) colMap = { factura_interna:0, factura_electronica:4, cliente:10, rtn:11, subtotal:18, impuestos:19, total:24, total_exento:25, total_gravado:26, fecha:17, monto_tarjeta:30, monto_efectivo:31, monto_transferencia:33, tipo_venta:13, codigo_cliente:9, facturado_por:7 }
    
    const facturas = []
    for (let i = headerRow + 1; i < data.length; i++) {
      const row = data[i]
      if (!row) break
      const firstCell = row[colMap.factura_interna]
      if (firstCell == null || String(firstCell).trim() === '') break
      if (isNaN(Number(firstCell))) break
      const r2 = v => Math.round((parseFloat(v) || 0) * 100) / 100
      facturas.push({
        factura_interna: firstCell,
        factura_electronica: String(row[colMap.factura_electronica] || ''),
        cliente: String(row[colMap.cliente] || ''),
        rtn: String(row[colMap.rtn] || ''),
        subtotal: r2(row[colMap.subtotal]),
        impuestos: r2(row[colMap.impuestos]),
        total: r2(row[colMap.total]),
        total_exento: r2(row[colMap.total_exento]),
        total_gravado: r2(row[colMap.total_gravado]),
        fecha: String(row[colMap.fecha] || ''),
        monto_tarjeta: r2(row[colMap.monto_tarjeta]),
        monto_efectivo: r2(row[colMap.monto_efectivo]),
        monto_transferencia: r2(row[colMap.monto_transferencia]),
        descuento: colMap.descuento != null ? r2(row[colMap.descuento]) : 0,
        tipo_venta: String(row[colMap.tipo_venta] || 'Contado'),
        codigo_cliente: String(row[colMap.codigo_cliente] || ''),
        facturado_por: colMap.facturado_por != null ? String(row[colMap.facturado_por] || '').trim() : '',
      })
    }
    return facturas
  }

  // ── Leer hoja principal (Contado o primera hoja) ──
  const ws = wb.Sheets[wb.SheetNames[0]]
  const data = XLSX.utils.sheet_to_json(ws, { header: 1, defval: null })

  // Identificar empresa
  let empresaRaw = ''
  for (let r = 0; r < Math.min(10, data.length); r++) {
    const row = data[r]
    if (!row) continue
    for (let c = 0; c < Math.min(10, row.length); c++) {
      const val = String(row[c] || '').trim()
      if (val.toLowerCase() === 'empresa:' || val.toLowerCase() === 'empresa') {
        empresaRaw = String(row[c + 1] || '').trim()
        if (!empresaRaw) empresaRaw = String((data[r + 1] || [])[c] || '').trim()
        break
      }
    }
    if (empresaRaw) break
  }
  if (!empresaRaw) {
    for (let c = 0; c < 6; c++) {
      const v = String((data[3] || [])[c] || '').trim()
      if (v && v !== 'Empresa:' && v.length > 2 && !v.includes('Fecha')) { empresaRaw = v; break }
    }
  }

  // Detectar tipo
  let tipo, centro
  const esUpper = empresaRaw === empresaRaw.toUpperCase() && empresaRaw.length > 0
  const tieneYonker = empresaRaw.toLowerCase().includes('yonker')
  if (tieneYonker && esUpper) { tipo = 'yonker_interno'; centro = 'Yonker' }
  else if (tieneYonker && !esUpper) { tipo = 'yonker_fiscal'; centro = 'Yonker' }
  else if (!tieneYonker && esUpper) { tipo = 'tecnimax_interno'; centro = 'Tecnicentro' }
  else if (!tieneYonker && !esUpper && empresaRaw) { tipo = 'tecnimax_fiscal'; centro = 'Tecnicentro' }
  else { tipo = 'desconocido'; centro = empresaRaw || '?' }

  // Parsear hoja Contado (primera hoja)
  let facturasContado = parseSheet(ws)

  // ── Leer hoja Crédito si existe ──
  let facturasCredito = []
  const creditoSheetName = wb.SheetNames.find(s => /cr[eé]d/i.test(s) && !/nota/i.test(s))
  if (creditoSheetName) {
    facturasCredito = parseSheet(wb.Sheets[creditoSheetName])
    facturasCredito.forEach(f => f.tipo_venta = 'Crédito')
  } else {
    // Formato nuevo de Alpha (desde 22/10/2026): una sola hoja "Reporte de ventas" con contado
    // y crédito juntos. Se separan por la columna "Tipo de Venta". Sin esto, la venta a crédito
    // (ej. Inversiones Beta 000-002-01-00094596) entraba como contado: sin CxC y sumada a caja.
    const esCredito = (f) => /cr[eé]d/i.test(String(f.tipo_venta || ''))
    facturasCredito = facturasContado.filter(esCredito)
    facturasCredito.forEach(f => f.tipo_venta = 'Crédito')
    facturasContado = facturasContado.filter(f => !esCredito(f))
  }

  // ── Hoja Depósitos (cuenta puente) · solo la trae el reporte nuevo de Yonker ──
  // Se lee por NOMBRE de encabezado, no por posición: el sistema Yonker ya
  // insertó una columna ("Código") en medio y puede volver a hacerlo.
  // Y se clasifica por la columna `Código` (RECIBIDO/APLICADO/DEVUELTO), que es
  // estable, en vez del texto visible, que ya cambió una vez.
  const depositos = parseDepositos(wb)
  const notas = parseNotasCredito(wb)
  const saldoUsado = parseSaldoFavorUsado(wb)
  const netoPuente = depositos.reduce((a, d) => a + d.monto, 0)

  // Todas las facturas (contado + crédito) para validación de correlativos
  const todasFacturas = [...facturasContado, ...facturasCredito]

  const totales = {
    subtotal: facturasContado.reduce((s, f) => s + f.subtotal, 0),
    impuestos: facturasContado.reduce((s, f) => s + f.impuestos, 0),
    total: facturasContado.reduce((s, f) => s + f.total, 0),
    exento: facturasContado.reduce((s, f) => s + f.total_exento, 0),
  }

  const totalesCredito = {
    subtotal: facturasCredito.reduce((s, f) => s + f.subtotal, 0),
    impuestos: facturasCredito.reduce((s, f) => s + f.impuestos, 0),
    total: facturasCredito.reduce((s, f) => s + f.total, 0),
    exento: facturasCredito.reduce((s, f) => s + f.total_exento, 0),
  }

  return { empresaRaw, tipo, centro, facturas: facturasContado, facturasCredito, todasFacturas, totales, totalesCredito, depositos, netoPuente,
    notas, saldoUsado, notasRes: resumenNotas(notas, saldoUsado) }
}

// ── Notas de crédito ──
// Hoja "Notas de crédito": cada nota RESTA de las ventas. Según su destino:
//   Saldo a favor → el dinero no sale, queda a cuenta del cliente (pasivo 210101-032)
//   Reembolso     → sale de caja (o banco si fue transferencia); el recargo retenido es otro ingreso
//   Rebajado del crédito → baja lo que el cliente debía (CxC)
// Hoja "Saldo a favor usado": facturas cobradas con ese saldo. NO entró dinero: baja el pasivo
// en vez de sumar a caja (esas facturas ya vienen en Contado con la forma de pago vacía).
// Se lee por nombre de encabezado, como Depósitos. Si la hoja no existe, devuelve [].
function _hojaPorEncabezado(wb, filtroNombre, encabezado) {
  const nombre = wb.SheetNames.find(filtroNombre)
  if (!nombre) return null
  const rows = window.XLSX.utils.sheet_to_json(wb.Sheets[nombre], { header: 1, defval: null })
  const iHdr = rows.findIndex(r => (r || []).some(c => String(c || '').trim() === encabezado))
  if (iHdr < 0) return null
  const hdr = (rows[iHdr] || []).map(c => String(c || '').trim())
  return { rows, iHdr, col: (n) => hdr.indexOf(n) }
}
function parseNotasCredito(wb) {
  const h = _hojaPorEncabezado(wb, n => /nota/i.test(n) && /cr[eé]d/i.test(n), 'No. Nota')
  if (!h) return []
  const c = { fecha: h.col('Fecha'), nota: h.col('No. Nota'), factura: h.col('Factura'), cliente: h.col('Cliente'),
    destino: h.col('Destino'), isv: h.col('ISV'), total: h.col('Total'), forma: h.col('Forma de reembolso'),
    reemb: h.col('Reembolsado'), recargo: h.col('Recargo retenido') }
  if (c.total < 0 || c.nota < 0) return []
  const num = (r, i) => i >= 0 ? (parseFloat(r[i]) || 0) : 0
  const out = []
  for (let i = h.iHdr + 1; i < h.rows.length; i++) {
    const r = h.rows[i] || []
    const nota = String(r[c.nota] || '').trim()
    if (String(r[0] || '').toUpperCase().includes('TOTAL')) break
    if (!nota) continue
    const dest = String(r[c.destino] || '').toUpperCase()
    const destino = dest.includes('SALDO') ? 'saldo' : dest.includes('REEMB') ? 'reembolso'
      : (dest.includes('CRÉD') || dest.includes('CRED') || dest.includes('REBAJ')) ? 'credito' : 'otro'
    out.push({ fecha: String(r[c.fecha] || ''), nota, factura: String(r[c.factura] || ''), cliente: String(r[c.cliente] || ''),
      destino, isv: num(r, c.isv), total: num(r, c.total), forma: String(r[c.forma] || '').toUpperCase(),
      reembolsado: num(r, c.reemb), recargo: num(r, c.recargo) })
  }
  return out
}
function parseSaldoFavorUsado(wb) {
  const h = _hojaPorEncabezado(wb, n => /saldo a favor/i.test(n), 'Monto usado')
  if (!h) return []
  const c = { factura: h.col('Factura'), cliente: h.col('Cliente'), monto: h.col('Monto usado'), nota: h.col('No. Nota') }
  if (c.monto < 0) return []
  const out = []
  for (let i = h.iHdr + 1; i < h.rows.length; i++) {
    const r = h.rows[i] || []
    if (String(r[0] || '').toUpperCase().includes('TOTAL')) break
    const monto = parseFloat(r[c.monto]) || 0
    if (!monto) continue
    out.push({ factura: String(r[c.factura] || ''), cliente: String(r[c.cliente] || ''), monto, nota: String(r[c.nota] || '') })
  }
  return out
}
function resumenNotas(notas, saldoUsado) {
  const r2 = (v) => Math.round(v * 100) / 100
  const sum = (arr, k) => r2(arr.reduce((a, x) => a + (x[k] || 0), 0))
  const reemb = notas.filter(n => n.destino === 'reembolso')
  const esTransf = (n) => /TRANSF/.test(n.forma)
  return {
    total: sum(notas, 'total'),                                   // lo que resta de ventas
    isv: sum(notas, 'isv'),
    aSaldo: sum(notas.filter(n => n.destino === 'saldo'), 'total'),
    aCredito: sum(notas.filter(n => n.destino === 'credito'), 'total'),
    otro: sum(notas.filter(n => n.destino === 'otro'), 'total'),
    reembEfectivo: sum(reemb.filter(n => !esTransf(n)), 'reembolsado'),
    reembTransf: sum(reemb.filter(esTransf), 'reembolsado'),
    recargo: sum(reemb, 'recargo'),
    saldoUsado: sum(saldoUsado, 'monto'),
    transfDet: reemb.filter(esTransf).map(n => ({ nota: n.nota, cliente: n.cliente, factura: n.factura, monto: n.reembolsado })),
  }
}

// Lee la hoja "Depósitos" del reporte de Yonker. Devuelve [] si no existe,
// que es el caso de los reportes de Tecnicentro y de los archivos viejos.
function parseDepositos(wb) {
  const nombre = wb.SheetNames.find(n => n.toLowerCase().includes('depósito') || n.toLowerCase().includes('deposito'))
  if (!nombre) return []
  const rows = window.XLSX.utils.sheet_to_json(wb.Sheets[nombre], { header: 1, defval: null })

  // El encabezado no está en una fila fija: se busca la que tenga 'Movimiento'.
  const iHdr = rows.findIndex(r => (r || []).some(c => String(c || '').trim() === 'Movimiento'))
  if (iHdr < 0) return []
  const hdr = (rows[iHdr] || []).map(c => String(c || '').trim())
  const col = (n) => hdr.indexOf(n)
  const cCod = col('Código'), cMov = col('Movimiento'), cMonto = col('Monto')
  const cDep = col('No. Depósito'), cDoc = col('Documento'), cForma = col('Forma')
  const cRec = col('Recargo'), cFecha = col('Fecha'), cRecPor = col('Recibido Por')
  if (cMonto < 0) return []

  const out = []
  for (let i = iHdr + 1; i < rows.length; i++) {
    const r = rows[i] || []
    const crudo = String(r[cCod] != null ? r[cCod] : (cMov >= 0 ? r[cMov] : '')).toUpperCase()
    if (!crudo) continue
    if (String(r[0] || '').toUpperCase().includes('SALDO DEL')) break   // fin de los datos

    // Tolerante a la redacción: el texto visible ya cambió una vez
    // ("Pago adelantado recibido" → "Recibido") y el cambio fue silencioso.
    let mov = null
    if (crudo.includes('RECIBID')) mov = 'recibido'
    else if (crudo.includes('APLICAD')) mov = 'aplicado'
    else if (crudo.includes('DEVUELT')) mov = 'devuelto'
    if (!mov) continue

    const monto = parseFloat(r[cMonto]) || 0
    out.push({
      mov, monto,
      recargo: cRec >= 0 ? (parseFloat(r[cRec]) || 0) : 0,
      deposito: cDep >= 0 ? String(r[cDep] || '') : '',
      documento: cDoc >= 0 ? String(r[cDoc] || '') : '',
      forma: cForma >= 0 ? String(r[cForma] || '') : '',
      fecha: cFecha >= 0 ? String(r[cFecha] || '') : '',
      recibido_por: cRecPor >= 0 ? String(r[cRecPor] || '').trim() : ''
    })
  }
  return out
}

function validarCorrelativos(facturas) {
  const nums = []
  let prefix = ''
  for (const f of facturas) {
    const parts = f.factura_electronica.split('-')
    if (parts.length >= 4) {
      nums.push(parseInt(parts[parts.length - 1]))
      if (!prefix) prefix = parts.slice(0, -1).join('-')
    }
  }
  if (!nums.length) return { ok: true, faltantes: [] }
  const sorted = [...nums].sort((a, b) => a - b)
  const expected = []
  for (let i = sorted[0]; i <= sorted[sorted.length - 1]; i++) expected.push(i)
  const faltantes = expected.filter(n => !nums.includes(n))
  return {
    ok: faltantes.length === 0,
    faltantes: faltantes.map(n => `${prefix}-${String(n).padStart(8, '0')}`),
    rango: `${prefix}-${String(sorted[0]).padStart(8, '0')} → ${prefix}-${String(sorted[sorted.length - 1]).padStart(8, '0')}`
  }
}

function validarISV(facturas) {
  const errores = []
  for (const f of facturas) {
    if (f.subtotal > 0) {
      const esperado = Math.round(f.subtotal * 0.15 * 100) / 100
      const diff = Math.abs(f.impuestos - esperado)
      if (diff > 0.05) {
        errores.push({ factura: f.factura_electronica, subtotal: f.subtotal, isv: f.impuestos, esperado, diff })
      }
    }
  }
  return errores
}

window.procesarImport = async () => {
  if (importFiles.length === 0) { toast('Selecciona los archivos Excel', 'error'); return }

  const btn = document.getElementById('btn-procesar-import')
  btn.disabled = true; btn.innerHTML = '<span class="spinner"></span> Procesando...'

  try {
    const reportes = []
    for (const file of importFiles) {
      const buf = await file.arrayBuffer()
      const parsed = parseAlphaExcel(buf)
      reportes.push(parsed)
    }

    // Clasificar
    const tecnimax_fiscal = reportes.find(r => r.tipo === 'tecnimax_fiscal')
    const tecnimax_interno = reportes.find(r => r.tipo === 'tecnimax_interno')
    const yonker_fiscal = reportes.find(r => r.tipo === 'yonker_fiscal')
    const yonker_interno = reportes.find(r => r.tipo === 'yonker_interno')

    // Validaciones
    const alertas = []

    // Debug: mostrar qué se detectó
    for (const r of reportes) {
      const creditCount = r.facturasCredito?.length || 0
      const creditInfo = creditCount ? ` + ${creditCount} crédito` : ''
      alertas.push({ tipo: 'info', msg: `📄 "${r.empresaRaw}" → ${r.tipo} (${r.facturas.length} facturas${creditInfo}, centro: ${r.centro})` })
    }

    // Verificar que se subieron los 4 tipos
    if (!tecnimax_fiscal) alertas.push({ tipo: 'error', msg: 'Falta reporte: Tecnimax fiscal (Tecnimax en minúscula)' })
    if (!tecnimax_interno) alertas.push({ tipo: 'error', msg: 'Falta reporte: TECNIMAX interno (TECNIMAX en mayúscula)' })
    if (!yonker_fiscal) alertas.push({ tipo: 'error', msg: 'Falta reporte: Yonker Tecnimax fiscal (Yonker Tecnimax en minúscula)' })
    if (!yonker_interno) alertas.push({ tipo: 'error', msg: 'Falta reporte: YONKER TECNIMAX interno (YONKER TECNIMAX en mayúscula)' })

    // Lo que falta de forma de pago en las facturas contra lo aplicado de depósitos
    // (+ saldo a favor usado). Se junta por reporte y se evalúa después del ciclo.
    const f2d = (v) => v.toLocaleString('es-HN', { minimumFractionDigits: 2 })
    const cuadreDepDe = (r) => {
      const totalFact = r.facturas.reduce((a, f) => a + (f.total || 0), 0)
      // Nombres reales del parser: efectivo, tarjeta y transferencia.
      // El cheque no se captura hoy; si apareciera, saldría como diferencia.
      const totalFormas = r.facturas.reduce((a, f) =>
        a + (f.monto_efectivo || 0) + (f.monto_tarjeta || 0) + (f.monto_transferencia || 0), 0)
      const falta = Math.round((totalFact - totalFormas) * 100) / 100
      const usado = r.notasRes?.saldoUsado || 0
      const apl = (r.depositos || []).filter(x => x.mov === 'aplicado')
      const aplicado = Math.round((apl.reduce((a, x) => a + Math.abs(x.monto), 0) + usado) * 100) / 100
      return { falta, aplicado, usado }
    }
    const cuadreDep = new Map()

    // Correlativos — usar todasFacturas (contado + crédito) para no marcar créditos como faltantes
    for (const r of reportes) {
      if (!r) continue
      const corr = validarCorrelativos(r.todasFacturas || r.facturas)
      if (!corr.ok) {
        alertas.push({ tipo: 'warning', msg: `⚠️ ${r.empresaRaw}: Correlativos faltantes: ${corr.faltantes.join(', ')}` })
      } else {
        alertas.push({ tipo: 'success', msg: `✅ ${r.empresaRaw}: Correlativos completos (${corr.rango})` })
      }
      // Mostrar info de facturas de crédito encontradas
      if (r.facturasCredito?.length) {
        const clientesCredito = r.facturasCredito.map(f => `${f.cliente} (L.${f.total.toLocaleString('es-HN',{minimumFractionDigits:2})})`).join(', ')
        alertas.push({ tipo: 'info', msg: `💳 ${r.empresaRaw}: ${r.facturasCredito.length} factura(s) a crédito: ${clientesCredito}` })
      }

      // ── Depósitos: lo que llegó y si cuadra contra las facturas ──
      if (r.depositos?.length) {
        const f2 = (v) => v.toLocaleString('es-HN', { minimumFractionDigits: 2 })
        const rec = r.depositos.filter(x => x.mov === 'recibido')
        const apl = r.depositos.filter(x => x.mov === 'aplicado')
        const dev = r.depositos.filter(x => x.mov === 'devuelto')
        alertas.push({ tipo: 'info', msg: `🏦 ${r.empresaRaw}: ${rec.length} recibido(s), ${apl.length} aplicado(s), ${dev.length} devuelto(s) · neto L. ${f2(r.netoPuente)}` })

        // El cuadre aplicado vs. forma de pago faltante se evalúa abajo, por empresa
        cuadreDep.set(r, cuadreDepDe(r))

        const recargos = r.depositos.reduce((a, x) => a + (x.recargo || 0), 0)
        if (recargos > 0) {
          alertas.push({ tipo: 'warning', msg: `⚠️ ${r.empresaRaw}: hay L. ${f2(recargos)} de recargos por devolución que NO se están contabilizando. Registralos aparte como otros ingresos.` })
        }
      }
    }

    // ── Depósitos aplicados vs. lo que falta de forma de pago ──
    // El monto aplicado tiene que ser exactamente lo que falta en las formas de
    // pago. Se revisa por EMPRESA (interna + fiscal juntas): el cajero puede
    // registrar el depósito en la interna y aplicarlo a una factura de la fiscal
    // (o al revés). La partida junta los 4 reportes en la misma cuenta puente,
    // así que si entre las dos cuadra no hay nada que corregir.
    const cuadradoEnPar = new Set()
    for (const par of [[yonker_interno, yonker_fiscal], [tecnimax_interno, tecnimax_fiscal]]) {
      const rs = par.filter(Boolean)
      const conDep = rs.filter(r => cuadreDep.has(r))
      if (!conDep.length) continue
      const malo = (c) => Math.abs(c.falta - c.aplicado) > 0.01
      if (rs.length === 2 && conDep.some(r => malo(cuadreDep.get(r)))) {
        const cs = rs.map(r => cuadreDep.get(r) || cuadreDepDe(r))
        const F = cs.reduce((a, c) => a + c.falta, 0), A = cs.reduce((a, c) => a + c.aplicado, 0)
        if (Math.abs(F - A) <= 0.01) {
          rs.forEach(r => cuadradoEnPar.add(r))
          const det = rs.map((r, i) => `${r.empresaRaw}: falta ${f2d(cs[i].falta)} / aplicado ${f2d(cs[i].aplicado)}`).join(' · ')
          alertas.push({ tipo: 'success', msg: `✅ ${rs[0].empresaRaw} + ${rs[1].empresaRaw}: el depósito está en un reporte y la factura en el otro (interna/fiscal), pero entre los dos cuadran L. ${f2d(Math.round(A * 100) / 100)} (${det}). La partida los junta en la cuenta puente.` })
          continue
        }
      }
      for (const r of conDep) {
        const { falta, aplicado, usado } = cuadreDep.get(r)
        if (malo({ falta, aplicado })) {
          alertas.push({ tipo: 'warning', msg: `⚠️ ${r.empresaRaw}: a las facturas les faltan L. ${f2d(falta)} de forma de pago, pero los depósitos aplicados${usado ? ' + saldo a favor usado' : ''} suman L. ${f2d(aplicado)}. Diferencia L. ${f2d(Math.round((falta - aplicado) * 100) / 100)} — revisar el reporte antes de aprobar.` })
        } else if (aplicado > 0) {
          alertas.push({ tipo: 'success', msg: `✅ ${r.empresaRaw}: los L. ${f2d(aplicado)} aplicados${usado ? ' (incluye saldo a favor usado)' : ''} cuadran con lo que falta en las formas de pago` })
        }
      }
    }

    // ── Notas de crédito y saldo a favor usado ──
    for (const r of [yonker_fiscal, yonker_interno, tecnimax_fiscal, tecnimax_interno]) {
      const n = r?.notasRes
      if (!n || (!n.total && !n.saldoUsado)) continue
      const f2 = (v) => v.toLocaleString('es-HN', { minimumFractionDigits: 2 })
      alertas.push({ tipo: 'info', msg: `🧾 ${r.empresaRaw}: ${r.notas.length} nota(s) de crédito por L. ${f2(n.total)} (a saldo a favor ${f2(n.aSaldo)} · reembolsado ${f2(n.reembEfectivo + n.reembTransf)}${n.reembTransf ? ' (' + f2(n.reembTransf) + ' por transferencia)' : ''} · recargo retenido ${f2(n.recargo)}${n.aCredito ? ' · rebajado del crédito ' + f2(n.aCredito) : ''}) · cobrado con saldo a favor L. ${f2(n.saldoUsado)}. Ya van en la partida.` })
      if (n.otro) alertas.push({ tipo: 'warning', msg: `⚠️ ${r.empresaRaw}: L. ${f2(n.otro)} en notas con destino desconocido — la partida trae una línea sin cuenta para elegirla.` })
      // Sin hoja de depósitos, la revisión de formas de pago se hace acá
      // (salvo que ya cuadró junto con el otro reporte de la misma empresa)
      if (!r.depositos?.length && !cuadradoEnPar.has(r)) {
        const totalFact = r.facturas.reduce((a, f) => a + (f.total || 0), 0)
        const totalFormas = r.facturas.reduce((a, f) => a + (f.monto_efectivo || 0) + (f.monto_tarjeta || 0) + (f.monto_transferencia || 0), 0)
        const falta = Math.round((totalFact - totalFormas) * 100) / 100
        if (Math.abs(falta - n.saldoUsado) > 0.01) {
          alertas.push({ tipo: 'warning', msg: `⚠️ ${r.empresaRaw}: a las facturas les faltan L. ${f2(falta)} de forma de pago, pero el saldo a favor usado suma L. ${f2(n.saldoUsado)} — revisar el reporte antes de aprobar.` })
        } else if (falta > 0) {
          alertas.push({ tipo: 'success', msg: `✅ ${r.empresaRaw}: los L. ${f2(falta)} sin forma de pago son exactamente lo cobrado con saldo a favor` })
        }
      }
    }

    // ISV en Tecnimax (fiscal e interno)
    const isvWarnings = {} // factura_electronica → warning text
    window._isvWarnings = isvWarnings
    for (const r of [tecnimax_fiscal, tecnimax_interno]) {
      if (!r) continue
      const errISV = validarISV(r.facturas)
      if (errISV.length) {
        for (const e of errISV) {
          alertas.push({ tipo: 'warning', msg: `⚠️ ${r.empresaRaw} Fact. ${e.factura}: ISV ${e.isv.toFixed(2)} ≠ esperado ${e.esperado.toFixed(2)} (diff: ${e.diff.toFixed(2)})` })
          isvWarnings[e.factura] = `ISV ${e.isv.toFixed(2)} ≠ esperado ${e.esperado.toFixed(2)} (diff: ${e.diff.toFixed(2)})`
        }
      } else if (r.facturas.length) {
        alertas.push({ tipo: 'success', msg: `✅ ${r.empresaRaw}: ISV cuadra al 15% en todas las facturas` })
      }
    }

    // Yonker exentas
    for (const r of [yonker_fiscal, yonker_interno]) {
      if (!r) continue
      if (r.totales.impuestos !== 0) {
        alertas.push({ tipo: 'error', msg: `⚠️ ${r.empresaRaw}: Tiene impuestos (L. ${r.totales.impuestos.toFixed(2)}) pero debería ser exenta` })
      } else {
        alertas.push({ tipo: 'success', msg: `✅ ${r.empresaRaw}: Ventas exentas confirmado` })
      }
    }

    // ── Aviso de control de rango SAR propio (fecha límite y fin de rango) ──
    try {
      const { data: rangosP } = await sb.from('rangos_propios').select('*').eq('activo', true)
      if (rangosP?.length) {
        const corrDe = (num) => { const m = String(num || '').match(/(\d+)\s*$/); return m ? parseInt(m[1], 10) : null }
        const hoy = new Date(); hoy.setHours(0, 0, 0, 0)
        // Mapa centro nombre → reportes (para saber el último correlativo facturado)
        for (const r of reportes) {
          if (!r) continue
          // Buscar el rango propio cuyo centro coincida con el del reporte (por nombre de centro)
          const facturasR = r.todasFacturas || r.facturas || []
          let maxN = null, prefijoFact = ''
          for (const f of facturasR) {
            const n = corrDe(f.factura_electronica)
            if (n != null && (maxN == null || n > maxN)) maxN = n
            if (!prefijoFact && f.factura_electronica) { const p = String(f.factura_electronica).split('-'); if (p.length >= 4) prefijoFact = p.slice(0, -1).join('-') }
          }
          // Casar por prefijo del rango con el de las facturas
          const rango = rangosP.find(rp => rp.prefijo && prefijoFact && prefijoFact.startsWith(rp.prefijo))
          if (!rango) continue
          // Fecha límite
          if (rango.fecha_limite) {
            const dias = Math.round((new Date(rango.fecha_limite + 'T00:00:00') - hoy) / 864e5)
            if (dias < 0) alertas.push({ tipo: 'error', msg: `🛑 ${r.empresaRaw}: tu CAI venció hace ${-dias} día(s) (${rango.fecha_limite}). Renová antes de seguir facturando.` })
            else if (dias <= 7) alertas.push({ tipo: 'error', msg: `⏰ ${r.empresaRaw}: tu CAI vence en ${dias} día(s) (${rango.fecha_limite}). Gestioná la renovación YA.` })
            else if (dias <= 30) alertas.push({ tipo: 'warning', msg: `📅 ${r.empresaRaw}: tu CAI vence en ${dias} día(s) (${rango.fecha_limite}).` })
          }
          // Fin de rango (5%)
          const desde = corrDe(rango.rango_desde), hasta = corrDe(rango.rango_hasta)
          if (desde != null && hasta != null && maxN != null && hasta >= desde) {
            const total = hasta - desde + 1
            const restantes = hasta - maxN
            const pct = (restantes / total) * 100
            if (restantes < 0) alertas.push({ tipo: 'error', msg: `🛑 ${r.empresaRaw}: estás facturando FUERA de tu rango autorizado (último: ${maxN}, tope: ${hasta}).` })
            else if (pct <= 5) alertas.push({ tipo: 'warning', msg: `📉 ${r.empresaRaw}: te quedan ${restantes} factura(s) de tu rango autorizado (tope ${hasta}). Gestioná un nuevo rango.` })
          }
        }
      }
    } catch (e) { console.log('Aviso rango propio no disponible:', e) }

    importData = { tecnimax_fiscal, tecnimax_interno, yonker_fiscal, yonker_interno, alertas }

    // Cargar cuentas detalle para búsqueda de CxC clientes
    if (!cuentasDetalle.length) {
      const { data } = await sb.from('catalogo_cuentas').select('id,codigo,nombre,tipo').eq('es_detalle', true).order('codigo')
      cuentasDetalle = data || []
    }

    // Mostrar resultados
    renderImportResults()

  } catch (err) {
    toast('Error al procesar: ' + err.message, 'error')
  }
  btn.disabled = false; btn.textContent = 'Procesar reportes →'
}

function renderImportResults() {
  const d = importData
  document.getElementById('import-step1').classList.add('hidden')
  document.getElementById('import-step2').classList.remove('hidden')
  document.getElementById('import-step3').classList.remove('hidden')
  document.getElementById('import-step4').classList.remove('hidden')

  // Alertas
  const alertasHtml = d.alertas.map(a => `<div class="imp-alert ${a.tipo}"><span>${a.msg}</span></div>`).join('')
  document.getElementById('import-alertas').innerHTML = alertasHtml

  // Resumen de totales
  const fmt = (v) => 'L. ' + v.toLocaleString('es-HN', { minimumFractionDigits: 2 })
  const tf = d.tecnimax_fiscal?.totales || { subtotal: 0, impuestos: 0, total: 0 }
  const ti = d.tecnimax_interno?.totales || { subtotal: 0, impuestos: 0, total: 0 }
  const yf = d.yonker_fiscal?.totales || { subtotal: 0, impuestos: 0, total: 0 }
  const yi = d.yonker_interno?.totales || { subtotal: 0, impuestos: 0, total: 0 }
  const tfc = d.tecnimax_fiscal?.totalesCredito || { total: 0 }
  const tic = d.tecnimax_interno?.totalesCredito || { total: 0 }
  const yfc = d.yonker_fiscal?.totalesCredito || { total: 0 }
  const yic = d.yonker_interno?.totalesCredito || { total: 0 }
  const totContado = tf.total + ti.total + yf.total + yi.total
  const totCredito = tfc.total + tic.total + yfc.total + yic.total
  const granTotal = totContado + totCredito

  // Fila de crédito (solo si hay) para cada tarjeta
  const rowCred = (c) => (c && c.total > 0)
    ? `<div class="imp-sum-row"><span class="label" style="color:var(--blue)">+ Crédito</span><span class="value" style="color:var(--blue)">${fmt(c.total)}</span></div>`
    : ''

  document.getElementById('import-resumen').innerHTML = `
    <div class="imp-summary">
      <div class="imp-sum-card">
        <div class="imp-sum-title">Tecnimax Fiscal (${d.tecnimax_fiscal?.facturas.length || 0} contado${tfc.total > 0 ? ' + ' + (d.tecnimax_fiscal?.facturasCredito.length || 0) + ' créd.' : ''})</div>
        <div class="imp-sum-row"><span class="label">Subtotal</span><span class="value">${fmt(tf.subtotal)}</span></div>
        <div class="imp-sum-row"><span class="label">ISV 15%</span><span class="value">${fmt(tf.impuestos)}</span></div>
        <div class="imp-sum-row"><span class="label">Contado</span><span class="value">${fmt(tf.total)}</span></div>
        ${rowCred(tfc)}
        <div class="imp-sum-row imp-sum-total"><span class="label">Total</span><span class="value">${fmt(tf.total + tfc.total)}</span></div>
      </div>
      <div class="imp-sum-card">
        <div class="imp-sum-title">TECNIMAX Interno (${d.tecnimax_interno?.facturas.length || 0} contado${tic.total > 0 ? ' + ' + (d.tecnimax_interno?.facturasCredito.length || 0) + ' créd.' : ''})</div>
        <div class="imp-sum-row"><span class="label">Subtotal</span><span class="value">${fmt(ti.subtotal)}</span></div>
        <div class="imp-sum-row"><span class="label">ISV (Bono)</span><span class="value">${fmt(ti.impuestos)}</span></div>
        <div class="imp-sum-row"><span class="label">Contado</span><span class="value">${fmt(ti.total)}</span></div>
        ${rowCred(tic)}
        <div class="imp-sum-row imp-sum-total"><span class="label">Total</span><span class="value">${fmt(ti.total + tic.total)}</span></div>
      </div>
      <div class="imp-sum-card">
        <div class="imp-sum-title">Yonker Fiscal (${d.yonker_fiscal?.facturas.length || 0} contado${yfc.total > 0 ? ' + ' + (d.yonker_fiscal?.facturasCredito.length || 0) + ' créd.' : ''})</div>
        <div class="imp-sum-row"><span class="label">Contado exento</span><span class="value">${fmt(yf.total)}</span></div>
        ${rowCred(yfc)}
        <div class="imp-sum-row imp-sum-total"><span class="label">Total</span><span class="value">${fmt(yf.total + yfc.total)}</span></div>
      </div>
      <div class="imp-sum-card">
        <div class="imp-sum-title">YONKER Interno (${d.yonker_interno?.facturas.length || 0} contado${yic.total > 0 ? ' + ' + (d.yonker_interno?.facturasCredito.length || 0) + ' créd.' : ''})</div>
        <div class="imp-sum-row"><span class="label">Contado exento</span><span class="value">${fmt(yi.total)}</span></div>
        ${rowCred(yic)}
        <div class="imp-sum-row imp-sum-total"><span class="label">Total</span><span class="value">${fmt(yi.total + yic.total)}</span></div>
      </div>
    </div>
    <div style="text-align:center;padding:12px;background:var(--bg3);border-radius:var(--radius);border:0.5px solid var(--gold)">
      <span style="font-size:12px;color:var(--text3);text-transform:uppercase;letter-spacing:1px">Gran Total del día</span>
      <div style="font-size:24px;font-family:var(--mono);color:var(--gold);font-weight:500;margin-top:4px">${fmt(granTotal)}</div>
      ${totCredito > 0 ? `<div style="font-size:12px;color:var(--text3);margin-top:4px">Contado: ${fmt(totContado)} · Crédito: <span style="color:var(--blue)">${fmt(totCredito)}</span></div>` : ''}
    </div>`

  // Detalle fiscal
  renderFiscalDetail()

  // Partida generada
  renderImportPartida()
}

window.showFiscalTab = (tab) => {
  importFiscalTab = tab
  document.getElementById('tab-fiscal-tecnimax').style.borderColor = tab === 'tecnimax' ? 'var(--gold)' : 'var(--border)'
  document.getElementById('tab-fiscal-tecnimax').style.color = tab === 'tecnimax' ? 'var(--gold)' : 'var(--text2)'
  document.getElementById('tab-fiscal-yonker').style.borderColor = tab === 'yonker' ? 'var(--gold)' : 'var(--border)'
  document.getElementById('tab-fiscal-yonker').style.color = tab === 'yonker' ? 'var(--gold)' : 'var(--text2)'
  renderFiscalDetail()
}

function renderFiscalDetail() {
  const d = importData
  const facturas = importFiscalTab === 'tecnimax'
    ? (d.tecnimax_fiscal?.facturas || [])
    : (d.yonker_fiscal?.facturas || [])
  const fmt = (v) => v.toLocaleString('es-HN', { minimumFractionDigits: 2 })
  const tbody = document.getElementById('tbody-fiscal')

  // Obtener números y detectar faltantes — verificar en hoja Crédito antes de marcar como anulada
  const facturasConAnuladas = []
  const nums = []
  let prefix = ''
  for (const f of facturas) {
    const parts = f.factura_electronica.split('-')
    if (parts.length >= 4) {
      nums.push(parseInt(parts[parts.length - 1]))
      if (!prefix) prefix = parts.slice(0, -1).join('-')
    }
  }

  // Obtener facturas de crédito del mismo reporte para cruzar
  const reporteActual = importFiscalTab === 'tecnimax' ? d.tecnimax_fiscal : d.yonker_fiscal
  const factsCredito = reporteActual?.facturasCredito || []

  if (nums.length > 0) {
    const sorted = [...nums].sort((a, b) => a - b)
    // Incluir también nums de crédito para ampliar el rango
    const numsCredito = []
    for (const fc of factsCredito) {
      const parts = fc.factura_electronica.split('-')
      if (parts.length >= 4) numsCredito.push(parseInt(parts[parts.length - 1]))
    }
    const allNums = [...sorted, ...numsCredito].sort((a, b) => a - b)
    const minN = allNums[0], maxN = allNums[allNums.length - 1]

    for (let n = minN; n <= maxN; n++) {
      const facNum = `${prefix}-${String(n).padStart(8, '0')}`
      const facReal = facturas.find(f => f.factura_electronica === facNum)
      const facCredito = factsCredito.find(f => f.factura_electronica === facNum)
      if (facReal) {
        facturasConAnuladas.push({ ...facReal, anulada: false, esCredito: false })
      } else if (facCredito) {
        facturasConAnuladas.push({ ...facCredito, anulada: false, esCredito: true })
      } else {
        facturasConAnuladas.push({
          factura_electronica: facNum,
          cliente: 'ANULADA',
          rtn: '',
          subtotal: 0,
          impuestos: 0,
          total: 0,
          anulada: true,
          esCredito: false
        })
      }
    }
  }

  // Ordenar de mayor a menor (más reciente primero)
  facturasConAnuladas.sort((a, b) => {
    const na = parseInt(a.factura_electronica.split('-').pop())
    const nb = parseInt(b.factura_electronica.split('-').pop())
    return nb - na
  })

  tbody.innerHTML = facturasConAnuladas.map(f => {
    if (f.anulada) {
      return `<tr style="background:#ef444408">
        <td class="mono" style="color:var(--red)">${f.factura_electronica}</td>
        <td style="color:var(--red);font-weight:500">⊘ ANULADA</td>
        <td>—</td><td class="mono" style="text-align:right;color:var(--text3)">0.00</td>
        <td class="mono" style="text-align:right;color:var(--text3)">0.00</td>
        <td class="mono" style="text-align:right;color:var(--text3)">0.00</td>
      </tr>`
    }
    if (f.esCredito) {
      return `<tr style="background:#3b82f608">
        <td class="mono" style="color:var(--blue)">${f.factura_electronica}</td>
        <td style="color:var(--blue);font-weight:500">💳 ${f.cliente} <span style="font-size:10px;opacity:0.7">(CRÉDITO)</span></td>
        <td class="mono" style="color:var(--text3)">${f.rtn && f.rtn !== 'null' && f.rtn !== 'NaN' ? f.rtn : '—'}</td>
        <td class="mono" style="text-align:right">${fmt(f.subtotal)}</td>
        <td class="mono" style="text-align:right">${fmt(f.impuestos)}</td>
        <td class="mono" style="text-align:right;font-weight:500;color:var(--blue)">${fmt(f.total)}</td>
      </tr>`
    }
    return `<tr>
      <td class="mono" style="color:var(--gold)">${f.factura_electronica}</td>
      <td>${f.cliente}</td>
      <td class="mono" style="color:var(--text3)">${f.rtn && f.rtn !== 'null' && f.rtn !== 'NaN' ? f.rtn : '—'}</td>
      <td class="mono" style="text-align:right">${fmt(f.subtotal)}</td>
      <td class="mono" style="text-align:right">${fmt(f.impuestos)}</td>
      <td class="mono" style="text-align:right;font-weight:500">${fmt(f.total)}</td>
    </tr>`
  }).join('')

  // Add totals row (solo facturas reales, no anuladas)
  const reales = facturasConAnuladas.filter(f => !f.anulada)
  const totSub = reales.reduce((s, f) => s + f.subtotal, 0)
  const totISV = reales.reduce((s, f) => s + f.impuestos, 0)
  const totTotal = reales.reduce((s, f) => s + f.total, 0)
  const anuladas = facturasConAnuladas.filter(f => f.anulada).length
  tbody.innerHTML += `
    <tr style="background:var(--bg3);font-weight:500">
      <td colspan="3" style="text-align:right;padding:12px 18px;font-size:12px;color:var(--text3)">TOTALES (${reales.length} facturas${anuladas ? ', ' + anuladas + ' anulada' + (anuladas > 1 ? 's' : '') : ''})</td>
      <td class="mono" style="text-align:right;color:var(--gold)">${fmt(totSub)}</td>
      <td class="mono" style="text-align:right;color:var(--gold)">${fmt(totISV)}</td>
      <td class="mono" style="text-align:right;color:var(--gold)">${fmt(totTotal)}</td>
    </tr>`
}

// Líneas de las notas de crédito de todos los reportes del día, y cuánto baja la caja.
// Cada nota resta de ventas (DEBE devoluciones; el ISV de Tecnicentro fiscal, al ISV por pagar).
// Contrapartida según destino: saldo a favor (pasivo), CxC (rebajado del crédito), caja (reembolso).
// Lo cobrado con saldo a favor tampoco entró a caja: DEBE al pasivo en vez de caja.
// Cuadre: total notas = a saldo + a crédito + reembolsado + recargo retenido.
function lineasNotasCredito(d) {
  const C = IMPORT_CUENTAS
  const r2 = (v) => Math.round(v * 100) / 100
  const out = []
  let bajaCaja = 0, resumen = []
  for (const [tipo, r] of Object.entries({ yonker_fiscal: d.yonker_fiscal, yonker_interno: d.yonker_interno,
    tecnimax_fiscal: d.tecnimax_fiscal, tecnimax_interno: d.tecnimax_interno })) {
    const n = r?.notasRes
    if (!n || (!n.total && !n.saldoUsado)) continue
    const yonker = tipo.startsWith('yonker')
    const centro = yonker ? 'Yonker' : 'Tecnicentro'
    const fiscal = tipo.endsWith('fiscal')
    const L = (cuenta, tipoL, monto, desc) => { if (r2(monto) > 0) out.push({ cuenta, centro, tipo: tipoL, monto: r2(monto), desc, fiscal }) }
    // Una línea por nota: el auxiliar muestra cada nota con su cliente y factura
    for (const x of r.notas || []) {
      const ref = `${x.nota} ${String(x.cliente || '').toUpperCase()} FACT ${x.factura}`
      const isvNota = tipo === 'tecnimax_fiscal' ? x.isv : 0   // Yonker vende exento; el interno no lleva ISV real
      L(yonker ? C.devol_yonker : C.devol_tecnimax, 'debito', x.total - isvNota, `DEVOLUCION NC ${ref}`)
      L(C.isv_ventas, 'debito', isvNota, `ISV NC ${ref}`)
      if (x.destino === 'saldo') L(yonker ? C.saldo_favor_yonker : null, 'credito', x.total, `NC ${ref} A SALDO A FAVOR${yonker ? '' : ' - ELEGIR CUENTA'}`)
      else if (x.destino === 'credito') L(yonker ? C.cxc_yonker : null, 'credito', x.total, `NC ${ref} REBAJADA DEL CREDITO${yonker ? '' : ' - ELEGIR CXC'}`)
      else if (x.destino === 'reembolso') L(C.otros_ingresos, 'credito', x.recargo, `RECARGO RETENIDO NC ${ref}`)
      else L(null, 'credito', x.total, `NC ${ref} CON DESTINO DESCONOCIDO - ELEGIR CUENTA`)
    }
    for (const u of r.saldoUsado || []) {
      L(yonker ? C.saldo_favor_yonker : null, 'debito', u.monto,
        `FACTURA ${u.factura} ${String(u.cliente || '').toUpperCase()} COBRADA CON SALDO A FAVOR NC ${u.nota}${yonker ? '' : ' - ELEGIR CUENTA'}`)
    }
    bajaCaja += n.reembEfectivo + n.reembTransf + n.saldoUsado
    resumen.push({ centro, ...n })
  }
  return { lineas: out, bajaCaja: r2(bajaCaja), resumen }
}

// Cuenta por cobrar (110201-*) del cliente de una venta a crédito. El nombre del reporte
// ("INVERSIONES BETA, S DE R.L") casi nunca es igual al de la cuenta: se comparan sin
// puntuación, acentos ni la forma societaria, y en las dos direcciones.
function _normCliente(t) {
  return String(t || '').toUpperCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[.,;:()\-\/]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/\b(S DE R ?L|S A DE C ?V|S ?A|CXC|CUENTAS? POR COBRAR|CLIENTE)\b/g, ' ')
    .replace(/\s+/g, ' ').trim()
}
function buscarCuentaCxC(clienteNombre) {
  const cli = _normCliente(clienteNombre)
  if (!cli) return null
  const cands = cuentasDetalle.filter(c => String(c.codigo).startsWith('110201-'))
  return cands.find(c => String(c.nombre).toUpperCase().includes(String(clienteNombre).toUpperCase().trim()))
    || cands.find(c => { const n = _normCliente(c.nombre); return n && ((cli.length >= 5 && n.includes(cli)) || (n.length >= 6 && cli.includes(n))) })
    || null
}

// Venta de un reporte repartida por cajero (columna "Facturado Por"), contado + crédito.
// campo: 'subtotal' (Tecnimax, el ISV o bono va aparte) o 'total' (Yonker, exento).
// Las líneas suman exactamente `total`: el redondeo queda en la línea más grande.
// Sin la columna, o sin facturas, sale una sola línea como antes.
function ventasPorCajero(reporte, campo, total) {
  const r2 = (v) => Math.round(v * 100) / 100
  const grupos = new Map()
  for (const f of [...(reporte?.facturas || []), ...(reporte?.facturasCredito || [])]) {
    const nombre = String(f.facturado_por || '').trim().replace(/\s+/g, ' ').toUpperCase() || 'SIN CAJERO'
    grupos.set(nombre, (grupos.get(nombre) || 0) + (f[campo] || 0))
  }
  const out = [...grupos].map(([n, v]) => ({ desc: `VENTA ${n}`, monto: r2(v) })).filter(x => x.monto !== 0)
    .sort((a, b) => b.monto - a.monto)
  if (out.length <= 1) return [{ desc: out[0] && out[0].desc !== 'VENTA SIN CAJERO' ? out[0].desc : '', monto: r2(total) }]
  out[0].monto = r2(out[0].monto + r2(total) - r2(out.reduce((a, x) => a + x.monto, 0)))
  return out
}

function renderImportPartida() {
  const d = importData
  const tf = d.tecnimax_fiscal?.totales || { subtotal: 0, impuestos: 0, total: 0 }
  const ti = d.tecnimax_interno?.totales || { subtotal: 0, impuestos: 0, total: 0 }
  const yf = d.yonker_fiscal?.totales || { subtotal: 0, impuestos: 0, total: 0 }
  const yi = d.yonker_interno?.totales || { subtotal: 0, impuestos: 0, total: 0 }
  const granTotal = tf.total + ti.total + yf.total + yi.total

  // Calcular total de facturas a crédito de todos los reportes, separado por origen
  let totalCredito = 0
  let creditoTecnimaxFiscalSub = 0, creditoTecnimaxFiscalISV = 0
  let creditoTecnimaxIntSub = 0, creditoTecnimaxIntISV = 0
  let creditoYonkerFiscalTotal = 0
  let creditoYonkerIntTotal = 0
  const facturasCredito = []

  const addCreditos = (r, tipo) => {
    if (!r?.facturasCredito?.length) return
    for (const fc of r.facturasCredito) {
      totalCredito += fc.total
      facturasCredito.push({ ...fc, centro: r.centro })
      if (tipo === 'tecnimax_fiscal') { creditoTecnimaxFiscalSub += fc.subtotal; creditoTecnimaxFiscalISV += fc.impuestos }
      else if (tipo === 'tecnimax_interno') { creditoTecnimaxIntSub += fc.subtotal; creditoTecnimaxIntISV += fc.impuestos }
      else if (tipo === 'yonker_fiscal') { creditoYonkerFiscalTotal += fc.total }
      else if (tipo === 'yonker_interno') { creditoYonkerIntTotal += fc.total }
    }
  }
  addCreditos(d.tecnimax_fiscal, 'tecnimax_fiscal')
  addCreditos(d.tecnimax_interno, 'tecnimax_interno')
  addCreditos(d.yonker_fiscal, 'yonker_fiscal')
  addCreditos(d.yonker_interno, 'yonker_interno')

  const r2 = (v) => Math.round(v * 100) / 100

  // ── Yonker: crédito consolidado ──
  // Tecnicentro sigue con una línea por cliente contra su propia subcuenta.
  // Yonker va a una sola cuenta porque el detalle por cliente ya vive en el
  // sistema Yonker y duplicarlo acá solo agrega líneas que nadie concilia.
  const esYonker = (c) => String(c || '').toLowerCase().includes('yonker')
  const creditoYonkerTotal = r2(facturasCredito.filter(f => esYonker(f.centro))
    .reduce((a, f) => a + f.total, 0))
  const creditosNoYonker = facturasCredito.filter(f => !esYonker(f.centro))

  // ── Cuenta puente: el NETO del día ──
  // recibido (+) − aplicado (−) − devuelto (−). El signo ya viene del reporte.
  // Positivo = entró más de lo que se aplicó → sube el pasivo y sube la caja.
  // Negativo = se aplicó o devolvió más de lo que entró → baja el pasivo.
  const depsTodos = [d.yonker_fiscal, d.yonker_interno, d.tecnimax_fiscal, d.tecnimax_interno]
    .flatMap(r => r?.depositos || [])
  const netoPuente = r2(depsTodos.reduce((a, x) => a + x.monto, 0))
  // Una línea por movimiento (recibido al haber, aplicado o devuelto al debe); juntas dan el neto
  const accionRecibo = { recibido: 'RECIBIDO', aplicado: 'APLICADO A', devuelto: 'DEVUELTO' }
  const lineasPuente = depsTodos.filter(x => r2(x.monto) !== 0).map(x => ({
    tipo: x.monto < 0 ? 'debito' : 'credito', monto: r2(Math.abs(x.monto)),
    desc: `RECIBO ${x.deposito} ${accionRecibo[x.mov] || ''} ${x.documento}${x.mov === 'recibido' && x.forma ? ' (' + x.forma + ')' : ''}`.replace(/\s+/g, ' ').trim(),
  }))

  // Calcular total haber primero para que caja cuadre por diferencia
  const totalHaber = r2(
    (tf.subtotal + creditoTecnimaxFiscalSub) +
    (tf.impuestos + creditoTecnimaxFiscalISV) +
    (yf.total + creditoYonkerFiscalTotal) +
    (ti.subtotal + creditoTecnimaxIntSub) +
    (ti.impuestos + creditoTecnimaxIntISV) +
    (yi.total + creditoYonkerIntTotal)
  )
  const totalCxC = r2(totalCredito)
  // La caja cuadra por diferencia. El neto del puente entra acá porque ES
  // dinero que se movió: si entraron depósitos, la caja subió por ellos aunque
  // todavía no haya venta; si se aplicaron a facturas de hoy, ese dinero ya
  // había entrado antes y no debe volver a sumarse.
  const notasNC = lineasNotasCredito(d)
  const totalCaja = r2(totalHaber - totalCxC + netoPuente - notasNC.bajaCaja)

  const fmt = (v) => v.toLocaleString('es-HN', { minimumFractionDigits: 2 })
  const C = IMPORT_CUENTAS

  const lineas = [
    // DÉBITO — Caja General (total haber menos CxC para cuadrar exacto)
    { codigo: C.caja_general.codigo, nombre: C.caja_general.nombre, centro: '—', debe: totalCaja, haber: 0, fiscal: '—' },
  ]

  // DÉBITO — Yonker: una sola línea de CxC con el total del día
  if (creditoYonkerTotal > 0) {
    lineas.push({
      codigo: C.cxc_yonker.codigo, nombre: C.cxc_yonker.nombre,
      centro: 'Yonker', debe: creditoYonkerTotal, haber: 0, fiscal: '💳',
      _esCxC: true, _encontrada: true, _consolidado: true
    })
  }

  // HABER/DÉBITO — Cuenta puente de recibos Yonker (neto del día)
  for (const l of lineasPuente) {
    lineas.push({
      codigo: C.puente_yonker.codigo, nombre: `${C.puente_yonker.nombre} · ${l.desc}`,
      centro: 'Yonker',
      debe: l.tipo === 'debito' ? l.monto : 0,
      haber: l.tipo === 'credito' ? l.monto : 0,
      fiscal: '—',
    })
  }

  // DÉBITO — Cuentas por cobrar (facturas a crédito de Tecnicentro, por cliente)
  for (const fc of creditosNoYonker) {
    const clienteNombre = fc.cliente.trim().toUpperCase()
    const cxcCuenta = buscarCuentaCxC(clienteNombre)
    lineas.push({
      codigo: cxcCuenta ? cxcCuenta.codigo : '110201-???',
      nombre: cxcCuenta ? cxcCuenta.nombre : `CxC ${clienteNombre} (cuenta no encontrada)`,
      centro: fc.centro === 'Yonker' ? 'Yonker' : 'Tecnicentro',
      debe: fc.total, haber: 0,
      fiscal: fc.tipo_venta === 'Crédito' ? '💳' : '—',
      _esCxC: true, _cliente: clienteNombre, _encontrada: !!cxcCuenta
    })
  }

  // CRÉDITOS — incluyen contado + crédito (la venta se registra igual, solo cambia el débito)
  // Las ventas van una línea por cajero ("Facturado Por"); ISV y bono quedan en una sola línea.
  const ventaCajeros = (cuenta, reporte, campo, total, centro, fiscal) =>
    ventasPorCajero(reporte, campo, total).map(x => ({ codigo: cuenta.codigo, nombre: x.desc ? `${cuenta.nombre} · ${x.desc}` : cuenta.nombre, centro, debe: 0, haber: x.monto, fiscal }))
  lineas.push(
    ...ventaCajeros(C.venta_tecnimax, d.tecnimax_fiscal, 'subtotal', r2(tf.subtotal + creditoTecnimaxFiscalSub), 'Tecnicentro', '✓'),
    { codigo: C.isv_ventas.codigo, nombre: C.isv_ventas.nombre, centro: '—', debe: 0, haber: r2(tf.impuestos + creditoTecnimaxFiscalISV), fiscal: '✓' },
    ...ventaCajeros(C.venta_yonker, d.yonker_fiscal, 'total', r2(yf.total + creditoYonkerFiscalTotal), 'Yonker', '✓'),
    ...ventaCajeros(C.venta_tecnimax_int, d.tecnimax_interno, 'subtotal', r2(ti.subtotal + creditoTecnimaxIntSub), 'Tecnicentro', '—'),
    { codigo: C.bono_tecnimax.codigo, nombre: C.bono_tecnimax.nombre, centro: 'Tecnicentro', debe: 0, haber: r2(ti.impuestos + creditoTecnimaxIntISV), fiscal: '—' },
    ...ventaCajeros(C.venta_yonker_int, d.yonker_interno, 'total', r2(yi.total + creditoYonkerIntTotal), 'Yonker', '—'),
  )

  for (const l of notasNC.lineas) {
    lineas.push({ codigo: l.cuenta?.codigo || '—', nombre: l.cuenta?.nombre ? `${l.cuenta.nombre} · ${l.desc}` : l.desc, centro: l.centro,
      debe: l.tipo === 'debito' ? l.monto : 0, haber: l.tipo === 'credito' ? l.monto : 0, fiscal: l.fiscal ? '✓' : '—' })
  }

  const filtered = lineas.filter(l => l.debe > 0 || l.haber > 0)
  // guardarImportPartida arma el formulario con ESTOS montos. Antes los recalculaba
  // por su cuenta y dejaba afuera la CxC consolidada de Yonker y la cuenta puente:
  // la vista previa cuadraba y la partida guardada no (caso #5486).
  window._importPreview = { totalCaja, creditoYonkerTotal, netoPuente, lineasPuente, notasNC }
  // Cuadre por cajero (js/cuadre_cajeros.js): lo facturado contra lo que entregó cada uno
  // El efectivo va a la cuenta de detalle (110102 es el grupo), la misma del arqueo de billetes.
  // notasNC.resumen: reembolsos en efectivo / por transferencia de las notas de crédito, para no duplicarlos
  window.cuadreCajerosRender?.(d, totalCaja, { codigo: '110102-001', nombre: 'CAJA GENERAL MN' }, notasNC.resumen)

  const tbody = document.getElementById('tbody-import-partida')
  tbody.innerHTML = filtered.map(l => {
    const cxcStyle = l._esCxC ? (l._encontrada ? 'color:var(--blue)' : 'color:var(--red)') : ''
    return `<tr>
      <td><span class="mono" style="color:var(--gold);margin-right:8px">${l.codigo}</span><span style="${cxcStyle}">${l.nombre}</span></td>
      <td>${l.centro}</td>
      <td class="mono" style="text-align:right;color:${l.debe > 0 ? 'var(--text)' : 'var(--text3)'}">${l.debe > 0 ? fmt(l.debe) : ''}</td>
      <td class="mono" style="text-align:right;color:${l.haber > 0 ? 'var(--text)' : 'var(--text3)'}">${l.haber > 0 ? fmt(l.haber) : ''}</td>
      <td style="text-align:center;color:${l.fiscal === '✓' ? 'var(--green)' : l.fiscal === '💳' ? 'var(--blue)' : 'var(--text3)'}">${l.fiscal}</td>
    </tr>`
  }).join('')

  const totD = Math.round(filtered.reduce((s, l) => s + l.debe, 0) * 100) / 100
  const totC = Math.round(filtered.reduce((s, l) => s + l.haber, 0) * 100) / 100
  document.getElementById('imp-tot-d').textContent = fmt(totD)
  document.getElementById('imp-tot-c').textContent = fmt(totC)
}

window.resetImport = () => {
  importData = null
  importFiles = []
  document.getElementById('imp-files').value = ''
  document.getElementById('import-file-list').innerHTML = ''
  document.getElementById('import-zone').classList.remove('has-file')
  document.getElementById('btn-procesar-import').disabled = true
  document.getElementById('import-step1').classList.remove('hidden')
  document.getElementById('import-step2').classList.add('hidden')
  document.getElementById('import-step3').classList.add('hidden')
  document.getElementById('import-step4').classList.add('hidden')
  window.cuadreCajerosReset?.()
}

window.guardarImportPartida = async () => {
  if (!importData) { toast('No hay datos procesados', 'error'); return }
  const fecha = document.getElementById('imp-fecha').value
  const descripcion = document.getElementById('imp-desc').value.trim() || `Ventas Alpha ${fecha}`
  if (!fecha) { toast('Selecciona la fecha de ventas', 'error'); return }

  const d = importData
  const tf = d.tecnimax_fiscal?.totales || { subtotal: 0, impuestos: 0, total: 0 }
  const ti = d.tecnimax_interno?.totales || { subtotal: 0, impuestos: 0, total: 0 }
  const yf = d.yonker_fiscal?.totales || { subtotal: 0, impuestos: 0, total: 0 }
  const yi = d.yonker_interno?.totales || { subtotal: 0, impuestos: 0, total: 0 }
  const C = IMPORT_CUENTAS

  // Buscar IDs de centro de costo
  const ccTecni = empresas.find(e => e.nombre.toLowerCase().includes('tecni') && !e.nombre.toLowerCase().includes('yonker'))
  const ccYonker = empresas.find(e => e.nombre.toLowerCase().includes('yonker'))

  // Cargar cuentas detalle si no están
  if (!cuentasDetalle.length) {
    const { data } = await sb.from('catalogo_cuentas').select('id,codigo,nombre,tipo').order('codigo')
    cuentasDetalle = data || []
  }

  const getCuenta = (codigo) => cuentasDetalle.find(c => c.codigo === codigo)

  // ── Recopilar facturas de crédito de todos los reportes ──
  let totalCredito = 0
  let crTFSub = 0, crTFISV = 0, crTISub = 0, crTIISV = 0, crYFTot = 0, crYITot = 0
  const facturasCredito = []
  const addCr = (r, tipo) => {
    if (!r?.facturasCredito?.length) return
    for (const fc of r.facturasCredito) {
      totalCredito += fc.total
      const centro = r.centro
      const ccId = centro === 'Yonker' ? (ccYonker?.id || '') : (ccTecni?.id || '')
      facturasCredito.push({ ...fc, ccId, centro })
      if (tipo === 'tf') { crTFSub += fc.subtotal; crTFISV += fc.impuestos }
      else if (tipo === 'ti') { crTISub += fc.subtotal; crTIISV += fc.impuestos }
      else if (tipo === 'yf') { crYFTot += fc.total }
      else if (tipo === 'yi') { crYITot += fc.total }
    }
  }
  addCr(d.tecnimax_fiscal, 'tf')
  addCr(d.tecnimax_interno, 'ti')
  addCr(d.yonker_fiscal, 'yf')
  addCr(d.yonker_interno, 'yi')

  const r2 = (v) => Math.round(v * 100) / 100

  // Preparar líneas de CRÉDITO — incluyen contado + crédito
  // Ventas: una línea por cajero ("Facturado Por"), igual que la vista previa
  const porCajero = (cuenta, reporte, campo, total, cc, fiscal) =>
    ventasPorCajero(reporte, campo, total).map(x => ({ cuenta, monto: x.monto, cc, fiscal, desc: x.desc }))
  const creditosRaw = [
    ...porCajero(C.venta_tecnimax, d.tecnimax_fiscal, 'subtotal', r2(tf.subtotal + crTFSub), ccTecni?.id || '', true),
    { cuenta: C.isv_ventas, monto: r2(tf.impuestos + crTFISV), cc: '', fiscal: true },
    ...porCajero(C.venta_yonker, d.yonker_fiscal, 'total', r2(yf.total + crYFTot), ccYonker?.id || '', true),
    ...porCajero(C.venta_tecnimax_int, d.tecnimax_interno, 'subtotal', r2(ti.subtotal + crTISub), ccTecni?.id || '', false),
    { cuenta: C.bono_tecnimax, monto: r2(ti.impuestos + crTIISV), cc: ccTecni?.id || '', fiscal: false },
    ...porCajero(C.venta_yonker_int, d.yonker_interno, 'total', r2(yi.total + crYITot), ccYonker?.id || '', false),
  ].filter(l => l.monto > 0)

  // Navegar al formulario de nueva partida
  editingPartidaId = null
  showView('partida-nueva', 'Nueva partida · Ventas Alpha')

  // Esperar a que el formulario cargue
  await new Promise(r => setTimeout(r, 300))

  // Llenar encabezado
  document.getElementById('pn-fecha').value = fecha
  document.getElementById('pn-descripcion').value = descripcion
  document.getElementById('pn-origen').value = 'venta_alpha'
  document.getElementById('pn-documento').value = ''

  // Limpiar líneas actuales y crear las de crédito + líneas vacías para débitos
  partidaLineas = []
  lineaCounter = 0

  // ── DÉBITO: Líneas de CxC para facturas a crédito ──
  const pv = window._importPreview || {}
  const esYonkerCC = (c) => String(c || '').toLowerCase().includes('yonker')

  // Yonker: una sola línea contra la CxC puente, como en la vista previa.
  if (pv.creditoYonkerTotal > 0) {
    lineaCounter++
    partidaLineas.push({ id: lineaCounter, cuenta_id: getCuenta(C.cxc_yonker.codigo)?.id || '',
      cuenta_codigo: C.cxc_yonker.codigo, cuenta_nombre: C.cxc_yonker.nombre, tipo: 'debito',
      monto: r2(pv.creditoYonkerTotal), centro_costo_id: ccYonker?.id || '',
      descripcion: 'CXC YONKER CREDITOS DEL DIA', aplica_fiscal: true })
  }

  // Cuenta puente: una línea por recibo (recibido al haber; aplicado o devuelto al debe).
  for (const l of pv.lineasPuente || []) {
    lineaCounter++
    partidaLineas.push({ id: lineaCounter, cuenta_id: getCuenta(C.puente_yonker.codigo)?.id || '',
      cuenta_codigo: C.puente_yonker.codigo, cuenta_nombre: C.puente_yonker.nombre,
      tipo: l.tipo, monto: l.monto,
      centro_costo_id: ccYonker?.id || '', descripcion: l.desc, aplica_fiscal: false })
  }

  // Tecnicentro: una línea por cliente contra su subcuenta.
  for (const fc of facturasCredito.filter(f => !esYonkerCC(f.centro))) {
    const clienteNombre = fc.cliente.trim().toUpperCase()
    const cxcCuenta = buscarCuentaCxC(clienteNombre)
    if (cxcCuenta) {
      lineaCounter++
      partidaLineas.push({
        id: lineaCounter,
        cuenta_id: cxcCuenta.id,
        cuenta_codigo: cxcCuenta.codigo,
        cuenta_nombre: cxcCuenta.nombre,
        tipo: 'debito',
        monto: Math.round(fc.total * 100) / 100,
        centro_costo_id: fc.ccId,
        descripcion: `CXC ${clienteNombre} FACT ${fc.factura_electronica}`,
        aplica_fiscal: true
      })
    } else {
      // Cuenta no encontrada — agregar línea vacía con nota
      lineaCounter++
      partidaLineas.push({
        id: lineaCounter,
        cuenta_id: '',
        cuenta_codigo: '',
        cuenta_nombre: '',
        tipo: 'debito',
        monto: Math.round(fc.total * 100) / 100,
        centro_costo_id: fc.ccId,
        descripcion: `⚠ CXC ${clienteNombre} - BUSCAR CUENTA`,
        aplica_fiscal: true
      })
    }
  }

  // Formas de pago: el monto de caja viene prellenado y SIN cuenta a propósito.
  // El usuario elige la cuenta (o lo reparte en varias líneas); guardarPartida no
  // deja grabar una línea con monto y sin cuenta, así que no se puede olvidar.
  // Con el cuadre de cajeros esa línea se reparte en bancos (lotes POS y transferencias),
  // caja (efectivo), salidas, faltantes a la CxC del cajero y sobrantes; suman lo mismo.
  const lineasCuadre = window.cuadreCajerosLineas?.()
  if (lineasCuadre?.length) {
    for (const l of lineasCuadre) {
      lineaCounter++
      partidaLineas.push({ id: lineaCounter, cuenta_id: getCuenta(l.cuenta_codigo)?.id || '', cuenta_codigo: l.cuenta_codigo,
        cuenta_nombre: l.cuenta_nombre, tipo: l.tipo, monto: l.monto,
        // centro_id: el que se eligió en la línea del cuadre (transferencias y salidas)
        centro_costo_id: l.centro_id !== undefined ? (l.centro_id || '') : l.centro === 'Yonker' ? (ccYonker?.id || '') : l.centro ? (ccTecni?.id || '') : '',
        descripcion: l.descripcion, aplica_fiscal: true })
    }
  } else {
    lineaCounter++
    partidaLineas.push({ id: lineaCounter, cuenta_id:'', cuenta_codigo:'', cuenta_nombre:'', tipo:'debito',
      monto: r2(pv.totalCaja || 0), centro_costo_id:'', descripcion:'FORMAS DE PAGO - ELEGIR CUENTA', aplica_fiscal:true })
  }
  // Notas de crédito (mismas líneas que la vista previa)
  for (const l of (pv.notasNC?.lineas || [])) {
    lineaCounter++
    const cta = l.cuenta ? getCuenta(l.cuenta.codigo) : null
    partidaLineas.push({ id: lineaCounter, cuenta_id: cta?.id || '', cuenta_codigo: l.cuenta?.codigo || '',
      cuenta_nombre: l.cuenta?.nombre || '', tipo: l.tipo, monto: l.monto,
      centro_costo_id: l.centro === 'Yonker' ? (ccYonker?.id || '') : (ccTecni?.id || ''),
      descripcion: l.desc, aplica_fiscal: l.fiscal })
  }

  // Agregar líneas de crédito pre-llenadas
  for (const cr of creditosRaw) {
    lineaCounter++
    const cta = getCuenta(cr.cuenta.codigo)
    partidaLineas.push({
      id: lineaCounter,
      cuenta_id: cta?.id || '',
      cuenta_codigo: cr.cuenta.codigo,
      cuenta_nombre: cr.cuenta.nombre,
      tipo: 'credito',
      monto: Math.round(cr.monto * 100) / 100,
      centro_costo_id: cr.cc,
      descripcion: cr.desc || '',
      aplica_fiscal: cr.fiscal
    })
  }

  // Fallback: rellenar cuenta_id de líneas que tengan código pero no id (el flag
  // es_detalle pudo dejarlas fuera de cuentasDetalle). Sin esto, el cuadre no
  // cuenta esas líneas y la partida aparece descuadrada hasta reescribir la cuenta.
  const sinId = partidaLineas.filter(l => l.cuenta_codigo && !l.cuenta_id)
  if (sinId.length) {
    const codigos = [...new Set(sinId.map(l => l.cuenta_codigo))]
    const { data: ctasBD } = await sb.from('catalogo_cuentas').select('id,codigo,nombre,tipo').in('codigo', codigos)
    for (const l of sinId) {
      const cta = (ctasBD || []).find(c => c.codigo === l.cuenta_codigo)
      if (cta) { l.cuenta_id = cta.id; if (!l.cuenta_nombre) l.cuenta_nombre = cta.nombre }
    }
  }

  renderLineas()
  calcTotales()

  // Guardar datos fiscales para insertar en libro_ventas al guardar la partida
  window._importVentasData = {
    tecnimax_fiscal: d.tecnimax_fiscal,
    yonker_fiscal: d.yonker_fiscal,
    fecha,
    ccTecniId: ccTecni?.id || null,
    ccYonkerId: ccYonker?.id || null,
    isvWarnings: window._isvWarnings || {},
  }

  toast('Créditos cargados. Completá los débitos con las formas de pago.', 'info')
}
// ══════════════════════════════════════════════
// ── CONTEO DE BILLETES (DENOMINACIONES)
// ══════════════════════════════════════════════

const DENOMINACIONES = [1, 2, 5, 10, 20, 50, 100, 200, 500]
let billetesCallback = null
let billetesConteo = {}
let billetesChequeMonto = 0  // Valor total de cheques
let billetesObjetivo = 0     // Monto que se quiere alcanzar (para la resta en vivo)
let billetesStock = null     // Stock disponible por denominación (solo egresos): {den: cantidad} o null

// Stock disponible por denominación de una caja (ingresos − egresos de conteos aprobados).
// Agrupa igual que el Arqueo: caja general = todo lo que NO es caja chica; caja chica = su propia cuenta.
async function cajaStockDenom(cuentaCodigo, excludePartidaId) {
  const stock = {}
  DENOMINACIONES.forEach(d => stock[d] = 0)
  if (!cuentaCodigo) return stock
  const esChica = String(cuentaCodigo).startsWith('110101')

  // Esta consulta traía la tabla ENTERA sin paginar. PostgREST corta en 1000 filas
  // y no devuelve error: el día que conteo_billetes pasó las mil, el modal empezó a
  // mostrar menos billetes de los que hay en la caja, sin que nada fallara. Se cae
  // siempre lo último insertado, o sea el conteo más reciente.
  //
  // El .order('id') no es adorno: sin un orden estable, paginar con .range() puede
  // saltarse filas o repetirlas entre páginas.
  //
  // Y ahora se filtra por cuenta en el SERVIDOR. Es exactamente el mismo criterio
  // que se aplicaba acá abajo (caja general incluía las filas sin cuenta, porque
  // null !== '110101-001'), pero sin arrastrar toda la tabla en cada apertura.
  let data = []
  try {
    data = await _fetchAllPag(() => {
      const q = sb.from('conteo_billetes')
        .select('tipo, partida_id, cuenta_codigo, den_500,den_200,den_100,den_50,den_20,den_10,den_5,den_2,den_1, partida:partidas_contables(estado)')
        .order('id')
      return esChica
        ? q.eq('cuenta_codigo', cuentaCodigo)                        // cada caja chica = su propia cuenta
        : q.or('cuenta_codigo.is.null,cuenta_codigo.neq.110101-001') // general = todo lo que no es caja chica
    })
  } catch (e) {
    // Si falla, mejor no limitar nada que limitar con un número inventado.
    console.error('[cajaStockDenom]', e)
    return stock
  }

  for (const c of data) {
    if (excludePartidaId && c.partida_id === excludePartidaId) continue
    if (!(c.partida?.estado === 'aprobada' || c.partida_id === null)) continue
    const signo = c.tipo === 'ingreso' ? 1 : (c.tipo === 'egreso' ? -1 : 0)
    DENOMINACIONES.forEach(d => { stock[d] += signo * (c[`den_${d}`] || 0) })
  }
  return stock
}

async function openBilletes(titulo, subtitulo, callback, initialValues, objetivo, cuentaCodigo, chequearStock) {
  billetesCallback = callback
  billetesConteo = {}
  DENOMINACIONES.forEach(d => billetesConteo[d] = (initialValues && initialValues[d]) || 0)
  billetesChequeMonto = (initialValues && initialValues._cheques) || 0
  billetesObjetivo = objetivo || 0
  billetesStock = (chequearStock && cuentaCodigo) ? await cajaStockDenom(cuentaCodigo, editingPartidaId) : null
  document.getElementById('billetes-title').textContent = titulo || '💵 Conteo de billetes'
  document.getElementById('billetes-sub').textContent = subtitulo || 'Ingresa la cantidad de cada denominación'
  _ensureBilletesObjetivo()
  const objInput = document.getElementById('billetes-objetivo')
  if (objInput) objInput.value = billetesObjetivo ? billetesObjetivo : ''
  renderBilletes()
  document.getElementById('modal-billetes').classList.add('open')
  setTimeout(() => {
    const first = document.querySelector('#tbody-billetes input')
    if (first) first.focus()
  }, 200)
}

// Inyecta (una sola vez) el campo "Monto objetivo" + indicador de resta en el modal de billetes
function _ensureBilletesObjetivo() {
  if (document.getElementById('billetes-objetivo-wrap')) return
  const sub = document.getElementById('billetes-sub')
  if (!sub || !sub.parentNode) return
  const w = document.createElement('div')
  w.id = 'billetes-objetivo-wrap'
  w.style.cssText = 'display:flex;flex-direction:column;gap:6px;margin:10px 0;padding:10px 12px;background:var(--bg3);border-radius:8px;border:0.5px solid var(--border)'
  w.innerHTML = `
    <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap">
      <label style="font-size:13px;color:var(--text2)">Monto objetivo:</label>
      <input type="text" inputmode="decimal" id="billetes-objetivo" placeholder="0.00" oninput="window.updBilletesObjetivo(this.value)" onfocus="this.select()"
        style="width:120px;text-align:right;font-family:var(--mono);font-size:15px;padding:6px 8px;background:var(--bg2);border:0.5px solid var(--gold);border-radius:6px;color:var(--text);outline:none">
      <span id="billetes-falta" style="font-family:var(--mono);font-size:14px;font-weight:600;margin-left:auto"></span>
    </div>
    <div id="billetes-stock-warn" style="font-size:12px;color:var(--red);font-weight:600"></div>`
  sub.parentNode.insertBefore(w, sub.nextSibling)
}

function renderBilletes() {
  const tbody = document.getElementById('tbody-billetes')
  let rows = DENOMINACIONES.slice().map(d => {
    const qty = billetesConteo[d] || 0
    const sub = qty * d
    const disp = billetesStock ? (billetesStock[d] || 0) : null
    const over = disp !== null && qty > disp
    return `<tr>
      <td style="padding:8px 12px">
        <span style="font-family:var(--mono);font-size:15px;color:var(--text);font-weight:500">L. ${d.toLocaleString('es-HN')}</span>
        ${disp !== null ? `<div id="bill-disp-${d}" style="font-size:11px;color:${over ? 'var(--red)' : 'var(--text3)'}">disp: ${disp}</div>` : ''}
      </td>
      <td style="padding:8px 12px;text-align:center">
        <input type="text" inputmode="numeric" pattern="[0-9]*" value="${qty || ''}" placeholder="0" data-denom="${d}"
          class="bill-input" oninput="updBillete(${d},this.value)" onblur="window.resolveBillete(${d},this)" onfocus="this.select()" onkeydown="window.billeteKey(event,this)"
          style="width:70px;text-align:center;background:var(--bg3);border:0.5px solid ${over ? 'var(--red)' : 'var(--border)'};border-radius:6px;padding:8px;color:var(--text);font-family:var(--mono);font-size:15px;outline:none">
      </td>
      <td style="padding:8px 12px;text-align:right;font-family:var(--mono);font-size:14px;min-width:120px" id="bill-sub-${d}">
        ${sub > 0 ? '<span style="color:var(--green)">L. ' + sub.toLocaleString('es-HN', {minimumFractionDigits:2}) + '</span>' : '<span style="color:var(--text3)">—</span>'}
      </td>
    </tr>`
  }).join('')

  // Fila de cheques
  const cheqVal = billetesChequeMonto || 0
  rows += `<tr style="border-top:2px solid var(--border)">
    <td style="padding:8px 12px">
      <span style="font-size:14px;color:var(--amber);font-weight:500">📄 Cheques</span>
    </td>
    <td style="padding:8px 12px;text-align:center" colspan="1">
      <input type="text" inputmode="decimal" value="${cheqVal || ''}" placeholder="0.00"
        class="bill-input" oninput="updBilletesCheque(this.value)" onblur="window.resolveCheque(this)" onfocus="this.select()" onkeydown="window.billeteKey(event,this)"
        style="width:100px;text-align:center;background:rgba(245,158,11,0.05);border:0.5px solid var(--amber);border-radius:6px;padding:8px;color:var(--amber);font-family:var(--mono);font-size:15px;outline:none">
    </td>
    <td style="padding:8px 12px;text-align:right;font-family:var(--mono);font-size:14px" id="bill-sub-cheques">
      ${cheqVal > 0 ? '<span style="color:var(--amber)">L. ' + cheqVal.toLocaleString('es-HN', {minimumFractionDigits:2}) + '</span>' : '<span style="color:var(--text3)">—</span>'}
    </td>
  </tr>`

  tbody.innerHTML = rows
  updateBilletesTotal()
}

// Evalúa una expresión aritmética estilo Excel (+, -, *, /, paréntesis). Devuelve número o NaN.
// Sin eval/Function: tokeniza y resuelve con shunting-yard; solo acepta caracteres aritméticos.
function evalExprSeguro(expr) {
  const s = String(expr).trim()
  if (!s) return 0
  if (!/^[\d\s+\-*/.()]+$/.test(s)) return NaN
  const tokens = s.match(/\d+\.?\d*|[+\-*/()]/g)
  if (!tokens) return NaN
  const out = [], ops = [], prec = { '+': 1, '-': 1, '*': 2, '/': 2 }
  let prev = null
  for (const t of tokens) {
    if (/^[\d.]/.test(t)) { out.push(parseFloat(t)); prev = 'num' }
    else if (t === '(') { ops.push(t); prev = '(' }
    else if (t === ')') {
      while (ops.length && ops[ops.length - 1] !== '(') out.push(ops.pop())
      if (!ops.length) return NaN
      ops.pop(); prev = 'num'
    } else {
      if ((t === '+' || t === '-') && (prev === null || prev === 'op' || prev === '(')) out.push(0) // unario (+1, -3...)
      while (ops.length && prec[ops[ops.length - 1]] >= prec[t]) out.push(ops.pop())
      ops.push(t); prev = 'op'
    }
  }
  while (ops.length) { const o = ops.pop(); if (o === '(') return NaN; out.push(o) }
  const st = []
  for (const x of out) {
    if (typeof x === 'number') st.push(x)
    else {
      const b = st.pop(), a = st.pop()
      if (a === undefined || b === undefined) return NaN
      st.push(x === '+' ? a + b : x === '-' ? a - b : x === '*' ? a * b : a / b)
    }
  }
  return st.length === 1 ? st[0] : NaN
}

// Al salir de la celda, muestra el resultado entero ya calculado (como Excel)
window.resolveBillete = (denom, el) => { el.value = billetesConteo[denom] ? billetesConteo[denom] : '' }
window.resolveCheque = (el) => { el.value = billetesChequeMonto ? billetesChequeMonto : '' }

window.updBillete = (denom, val) => {
  const n = evalExprSeguro(val)
  if (!isNaN(n) && n >= 0) billetesConteo[denom] = Math.round(n) // billetes = entero
  const sub = billetesConteo[denom] * denom
  const subEl = document.getElementById('bill-sub-' + denom)
  if (subEl) {
    subEl.innerHTML = sub > 0 ? '<span style="color:var(--green)">L. ' + sub.toLocaleString('es-HN', {minimumFractionDigits:2}) + '</span>' : '<span style="color:var(--text3)">—</span>'
  }
  if (billetesStock) {
    const over = (billetesConteo[denom] || 0) > (billetesStock[denom] || 0)
    const inp = document.querySelector(`#tbody-billetes input[data-denom="${denom}"]`)
    if (inp) inp.style.borderColor = over ? 'var(--red)' : 'var(--border)'
    const dispEl = document.getElementById('bill-disp-' + denom)
    if (dispEl) dispEl.style.color = over ? 'var(--red)' : 'var(--text3)'
  }
  updateBilletesTotal()
}

window.updBilletesCheque = (val) => {
  const n = evalExprSeguro(val)
  if (!isNaN(n) && n >= 0) billetesChequeMonto = Math.round(n * 100) / 100
  const subEl = document.getElementById('bill-sub-cheques')
  if (subEl) {
    subEl.innerHTML = billetesChequeMonto > 0
      ? '<span style="color:var(--amber)">L. ' + billetesChequeMonto.toLocaleString('es-HN', {minimumFractionDigits:2}) + '</span>'
      : '<span style="color:var(--text3)">—</span>'
  }
  updateBilletesTotal()
}

function updateBilletesTotal() {
  let totalQty = 0, totalMonto = 0
  DENOMINACIONES.forEach(d => {
    totalQty += billetesConteo[d] || 0
    totalMonto += (billetesConteo[d] || 0) * d
  })
  totalMonto += billetesChequeMonto || 0
  if (billetesChequeMonto > 0) totalQty += 1 // Count cheques as 1 item
  document.getElementById('bill-total-qty').textContent = totalQty
  document.getElementById('bill-total-monto').textContent = 'L. ' + totalMonto.toLocaleString('es-HN', { minimumFractionDigits: 2 })
  const faltaEl = document.getElementById('billetes-falta')
  if (faltaEl) {
    if (!billetesObjetivo || billetesObjetivo <= 0) {
      faltaEl.textContent = ''
    } else {
      const dif = Math.round((billetesObjetivo - totalMonto) * 100) / 100
      if (Math.abs(dif) < 0.005) faltaEl.innerHTML = '<span style="color:var(--green)">✓ Exacto</span>'
      else if (dif > 0) faltaEl.innerHTML = '<span style="color:var(--amber)">Falta L. ' + dif.toLocaleString('es-HN', { minimumFractionDigits: 2 }) + '</span>'
      else faltaEl.innerHTML = '<span style="color:var(--red)">Sobra L. ' + Math.abs(dif).toLocaleString('es-HN', { minimumFractionDigits: 2 }) + '</span>'
    }
  }
  const warnEl = document.getElementById('billetes-stock-warn')
  if (warnEl) {
    const exceso = billetesStock && DENOMINACIONES.some(d => (billetesConteo[d] || 0) > (billetesStock[d] || 0))
    warnEl.textContent = exceso ? '⚠️ Estás sacando más billetes de los que hay disponibles en la caja' : ''
  }
}

window.updBilletesObjetivo = (val) => {
  const n = evalExprSeguro(String(val).replace(/,/g, ''))
  if (!isNaN(n) && n >= 0) billetesObjetivo = n
  updateBilletesTotal()
}

// Navegación con teclado entre casillas del contador (Enter/↓ baja, ↑ sube)
window.billeteKey = (e, el) => {
  if (e.key !== 'Enter' && e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
  e.preventDefault()
  const inputs = Array.from(document.querySelectorAll('#tbody-billetes .bill-input'))
  const i = inputs.indexOf(el)
  if (i === -1) return
  const next = (e.key === 'ArrowUp') ? inputs[i - 1] : inputs[i + 1]
  if (next) { next.focus(); if (next.select) next.select() }
}

window.cancelBilletes = () => {
  billetesCallback = null
  document.getElementById('modal-billetes').classList.remove('open')
}

window.aplicarBilletes = () => {
  if (billetesStock) {
    const over = DENOMINACIONES.filter(d => (billetesConteo[d] || 0) > (billetesStock[d] || 0))
    if (over.length) {
      window.toast?.('No hay suficientes billetes en caja para: ' + over.map(d => 'L.' + d).join(', '), 'error')
      return
    }
  }
  let totalMonto = 0
  DENOMINACIONES.forEach(d => totalMonto += (billetesConteo[d] || 0) * d)
  totalMonto += billetesChequeMonto || 0
  if (billetesCallback) {
    const detalle = { ...billetesConteo, _cheques: billetesChequeMonto || 0 }
    billetesCallback(totalMonto, detalle)
  }
  document.getElementById('modal-billetes').classList.remove('open')
  billetesCallback = null
}

// ── Conectar con celdas Debe/Haber de Caja General ──
window.openCajaDebe = (lineaId) => {
  const l = partidaLineas.find(x => x.id === lineaId)
  const existing = l?.billetes || null
  openBilletes(`💵 Ingreso a ${nombreCaja(l?.cuenta_codigo)}`, 'Contá los billetes que entran a caja', (monto, detalle) => {
    if (l) {
      const montoAnterior = l.monto || 0
      if (montoAnterior > 0 && Math.abs(montoAnterior - monto) > 0.01) {
        if (!confirm(`El monto actual es L. ${montoAnterior.toLocaleString('es-HN',{minimumFractionDigits:2})} pero el conteo suma L. ${monto.toLocaleString('es-HN',{minimumFractionDigits:2})}.\n\n¿Reemplazar el monto con el conteo de billetes?`)) return
      }
      l.tipo = 'debito'; l.monto = monto; l.billetes = detalle
    }
    renderLineas()
    calcTotales()
  }, existing, l?.monto || 0)
}

// El título del modal decía "Caja General" fijo, estuviera donde estuviera. Nancy
// contaba billetes de caja chica bajo un cartel que decía otra cosa — y como el
// modal SÍ trabaja con la cuenta correcta, el cartel era lo único mentiroso.
// Se toma el nombre del catálogo de cuentas cuando está cargado; si no, se deduce
// del código, que es estable: 110101-xxx es caja chica y 110102-xxx la general.
function nombreCaja(cuentaCodigo) {
  const c = String(cuentaCodigo || '').trim()
  if (!c) return 'Caja'
  const cta = (cuentasDetalle || []).find(x => x.codigo === c)
  if (cta?.nombre) return String(cta.nombre).replace(/\s+MN$/i, '').trim()
  if (c.startsWith('110101')) return 'Caja Chica'
  if (c.startsWith('110102')) return 'Caja General'
  return 'Caja ' + c
}

window.openCajaHaber = (lineaId) => {
  const l = partidaLineas.find(x => x.id === lineaId)
  const existing = l?.billetes || null
  openBilletes(`💵 Egreso de ${nombreCaja(l?.cuenta_codigo)}`, 'Contá los billetes que salen de caja', (monto, detalle) => {
    if (l) {
      const montoAnterior = l.monto || 0
      if (montoAnterior > 0 && Math.abs(montoAnterior - monto) > 0.01) {
        if (!confirm(`El monto actual es L. ${montoAnterior.toLocaleString('es-HN',{minimumFractionDigits:2})} pero el conteo suma L. ${monto.toLocaleString('es-HN',{minimumFractionDigits:2})}.\n\n¿Reemplazar el monto con el conteo de billetes?`)) return
      }
      l.tipo = 'credito'; l.monto = monto; l.billetes = detalle
    }
    renderLineas()
    calcTotales()
  }, existing, l?.monto || 0, l?.cuenta_codigo, true)
}

// ── ARQUEO DE CAJA ──
window.verArqueo = async () => {
  // Cargar conteos de billetes — solo caja general (excluir caja chica 110101-001)
  // Se pagina y se excluye caja chica en el SERVIDOR. Antes pedía la tabla entera
  // y recién después filtraba: al pasar conteo_billetes las 1000 filas, PostgREST
  // devolvía solo las primeras mil —sin error— y el arqueo quedaba corto.
  let allConteos = []
  try {
    allConteos = await _fetchAllPag(() => sb.from('conteo_billetes')
      .select('*, partida:partidas_contables(estado)')
      .or('cuenta_codigo.is.null,cuenta_codigo.neq.110101-001')
      .order('id'))
  } catch (e) { toast('Error al cargar arqueo: ' + (e.message || e), 'error'); return }

  // Conteos de partidas aprobadas + cambios de denominaciones (sin partida)
  const conteos = allConteos.filter(c => c.partida?.estado === 'aprobada' || c.partida_id === null)

  const denoms = [1, 2, 5, 10, 20, 50, 100, 200, 500]
  const tbody = document.getElementById('tbody-arqueo')

  let totIng = 0, totEgr = 0, totCaja = 0, totValor = 0
  const enCajaMap = {}   // teórico por denominación, para el conteo físico

  tbody.innerHTML = denoms.map(d => {
    const ingresos = (conteos || []).filter(c => c.tipo === 'ingreso').reduce((s, c) => s + (c[`den_${d}`] || 0), 0)
    const egresos = (conteos || []).filter(c => c.tipo === 'egreso').reduce((s, c) => s + (c[`den_${d}`] || 0), 0)
    const enCaja = ingresos - egresos
    const valor = enCaja * d
    enCajaMap[d] = enCaja

    totIng += ingresos
    totEgr += egresos
    totCaja += enCaja
    totValor += valor

    return `<tr>
      <td style="padding:8px 12px;font-family:var(--mono);font-size:14px;font-weight:500">L. ${d.toLocaleString('es-HN')}</td>
      <td style="padding:8px 12px;text-align:center;font-family:var(--mono);color:var(--green)">${ingresos || '—'}</td>
      <td style="padding:8px 12px;text-align:center;font-family:var(--mono);color:var(--red)">${egresos || '—'}</td>
      <td style="padding:8px 12px;text-align:center;font-family:var(--mono);font-weight:500;color:${enCaja >= 0 ? 'var(--text)' : 'var(--red)'}">${enCaja}</td>
      <td style="padding:8px 12px;text-align:right;font-family:var(--mono);font-size:13px;color:${valor >= 0 ? 'var(--green)' : 'var(--red)'}">L. ${valor.toLocaleString('es-HN', {minimumFractionDigits:2})}</td>
    </tr>`
  }).join('')

  // Subtotal del efectivo en billetes (antes de cheques y dólares)
  const fmtA = v => v.toLocaleString('es-HN', { minimumFractionDigits: 2 })
  // Las columnas de ingresos y egresos van vacías en esta fila y en la de cheques.
  // Ahí irían los acumulados de toda la historia —nueve millones contra ocho— y al
  // lado del saldo del día no dicen nada: solo tapan el número que sí importa.
  // En las filas de billetes sí tienen sentido, porque son cantidades de billetes.
  const efCaja = totValor
  tbody.innerHTML += `<tr style="border-top:2px solid var(--border);background:var(--bg3)">
    <td style="padding:8px 12px;font-size:14px;font-weight:600;color:var(--green)">💵 Efectivo L.</td>
    <td></td>
    <td></td>
    <td style="padding:8px 12px;text-align:center;font-family:var(--mono);font-weight:600">${totCaja}</td>
    <td style="padding:8px 12px;text-align:right;font-family:var(--mono);font-size:14px;font-weight:700;color:${efCaja >= 0 ? 'var(--green)' : 'var(--red)'}">L. ${fmtA(efCaja)}</td>
  </tr>`

  // Fila de cheques en el arqueo
  const cheqIng = (conteos || []).filter(c => c.tipo === 'ingreso').reduce((s, c) => s + (parseFloat(c.den_cheques) || 0), 0)
  const cheqEgr = (conteos || []).filter(c => c.tipo === 'egreso').reduce((s, c) => s + (parseFloat(c.den_cheques) || 0), 0)
  const cheqEnCaja = cheqIng - cheqEgr
  totValor += cheqEnCaja

  tbody.innerHTML += `<tr style="border-top:2px solid var(--border)">
    <td style="padding:8px 12px;font-size:14px;font-weight:500;color:var(--amber)">📄 Cheques</td>
    <td></td>
    <td></td>
    <td style="padding:8px 12px;text-align:center;font-family:var(--mono);font-weight:500;color:${cheqEnCaja >= 0 ? 'var(--amber)' : 'var(--red)'}">L. ${cheqEnCaja.toLocaleString('es-HN',{minimumFractionDigits:2})}</td>
    <td style="padding:8px 12px;text-align:right;font-family:var(--mono);font-size:13px;color:var(--amber)">L. ${cheqEnCaja.toLocaleString('es-HN',{minimumFractionDigits:2})}</td>
  </tr>`

  // Fila de dólares en el arqueo
  const usdSaldo = tcPromedio.saldo_usd || 0
  const usdTc = tcPromedio.tc_promedio || 25
  const usdValorLps = _usdEnLempiras()
  totValor += usdValorLps

  tbody.innerHTML += `<tr>
    <td style="padding:8px 12px;font-size:14px;font-weight:500;color:var(--blue)">💲 Dólares</td>
    <td style="padding:8px 12px;text-align:center;font-family:var(--mono);color:var(--blue);font-weight:500" colspan="2">$ ${usdSaldo.toLocaleString('en-US',{minimumFractionDigits:2})} × TC ${usdTc.toFixed(4)}</td>
    <td style="padding:8px 12px;text-align:center;font-family:var(--mono);font-weight:500;color:var(--blue)">$ ${usdSaldo.toLocaleString('en-US',{minimumFractionDigits:2})}</td>
    <td style="padding:8px 12px;text-align:right;font-family:var(--mono);font-size:13px;color:var(--blue)">L. ${usdValorLps.toLocaleString('es-HN',{minimumFractionDigits:2})}</td>
  </tr>`

  document.getElementById('arq-tot-ing').textContent = totIng
  document.getElementById('arq-tot-egr').textContent = totEgr
  document.getElementById('arq-tot-caja').textContent = totCaja
  document.getElementById('arq-tot-valor').textContent = 'L. ' + totValor.toLocaleString('es-HN', { minimumFractionDigits: 2 })

  document.getElementById('modal-arqueo').classList.add('open')
  renderArqueoFisico(enCajaMap)
}

// ── CONTEO FÍSICO DEL ARQUEO (billetes L.) ──
// Panel que se inserta bajo la tabla del arqueo: por denominación muestra el
// teórico (sistema), un input de conteo físico y la diferencia. Total en L.
// y botón para generar la partida de ajuste (solo si hay diferencia).
function renderArqueoFisico(enCajaMap, ctx) {
  ctx = ctx || { tbodyId: 'tbody-arqueo', cajaCodigo: '110102-001', cajaNombre: 'Caja General', modalId: 'modal-arqueo' }
  window._arqCtx = ctx
  const denoms = [500, 200, 100, 50, 20, 10, 5, 2, 1]  // de mayor a menor para contar
  const tabla = document.getElementById(ctx.tbodyId).closest('table')
  let panel = document.getElementById('arqueo-fisico-panel')
  if (!panel) {
    panel = document.createElement('div')
    panel.id = 'arqueo-fisico-panel'
    panel.style.marginTop = '18px'
  }
  tabla.insertAdjacentElement('afterend', panel)  // (re)posicionar bajo la caja actual
  // input de texto (sin spinners); navegación con ↑/↓/Enter entre denominaciones
  const filas = denoms.map((d, i) => `
    <tr>
      <td style="padding:6px 10px;font-family:var(--mono);font-size:13px">L. ${d}</td>
      <td style="padding:6px 10px;text-align:center;font-family:var(--mono);color:var(--text3)">${enCajaMap[d] || 0}</td>
      <td style="padding:6px 10px;text-align:center">
        <input id="fis-${d}" data-idx="${i}" data-denom="${d}" type="text" autocomplete="off" placeholder="0"
          oninput="window._fisInput(this)" onblur="window._fisBlur(this)" onkeydown="window._navFis(event,this)"
          style="width:90px;text-align:center;padding:5px 6px;border-radius:6px;border:1px solid var(--border);background:var(--bg2,#1a1a1a);color:var(--text);font-family:var(--mono)">
      </td>
      <td id="dif-${d}" style="padding:6px 10px;text-align:center;font-family:var(--mono)"><span style="color:var(--text3)">—</span></td>
    </tr>`).join('')
  panel.innerHTML = `
    <button type="button" id="arq-fis-toggle" onclick="window._toggleArqueoFisico()"
      style="width:100%;display:flex;justify-content:space-between;align-items:center;gap:10px;padding:12px 14px;border-radius:8px;border:1px solid var(--border);background:var(--bg2,#1a1a1a);color:var(--gold,#B4892F);font-weight:600;font-size:14px;cursor:pointer">
      <span>🔢 Hacer arqueo físico · billetes L.</span>
      <span id="arq-fis-caret" style="font-size:12px">▸</span>
    </button>
    <div id="arq-fis-body" style="display:none;margin-top:12px">
      <table style="width:100%;border-collapse:collapse;font-size:13px">
        <thead><tr style="color:var(--text3);text-align:left">
          <th style="padding:6px 10px;font-weight:500">Billete</th>
          <th style="padding:6px 10px;text-align:center;font-weight:500">Sistema</th>
          <th style="padding:6px 10px;text-align:center;font-weight:500">Conteo físico</th>
          <th style="padding:6px 10px;text-align:center;font-weight:500">Diferencia</th>
        </tr></thead>
        <tbody>${filas}</tbody>
      </table>
      <div style="display:flex;justify-content:space-between;align-items:center;margin-top:12px;padding:10px 12px;background:var(--bg2,#1a1a1a);border-radius:8px">
        <div>
          <div style="font-size:12px;color:var(--text3)">Diferencia total</div>
          <div id="arq-fis-diftot" style="font-family:var(--mono);font-size:18px;font-weight:600">L. 0.00</div>
        </div>
        <button id="arq-fis-btn" onclick="window.generarAjusteArqueo()" disabled
          style="padding:10px 16px;border-radius:8px;border:none;background:var(--gold-bg,#B4892F);color:#000;font-weight:600;opacity:.5">
          Generar partida de ajuste
        </button>
      </div>
      <div id="arq-fis-hint" style="margin-top:6px;font-size:12px;color:var(--text3)">Contá cada denominación. Podés sumar en la casilla (ej. 20+30+50). Movete con ↑ ↓ o Enter.</div>
    </div>`
  window._arqueoTeorico = enCajaMap
  window._fisicoConteo = {}
  window._recalcArqueoFisico()
}

// Mostrar/ocultar el conteo físico (desplegable)
window._toggleArqueoFisico = () => {
  const body = document.getElementById('arq-fis-body')
  const caret = document.getElementById('arq-fis-caret')
  if (!body) return
  const abrir = body.style.display === 'none'
  body.style.display = abrir ? '' : 'none'
  if (caret) caret.textContent = abrir ? '▾' : '▸'
  if (abrir) { const f = document.getElementById('fis-500'); if (f) { f.focus(); f.select?.() } }
}

// Calculadora por casilla (igual que los montos de la partida): permite 20+30+50
window._fisInput = (inp) => {
  const permitido = String(inp.value).replace(/[^0-9+\-*/(). ]/g, '')
  if (permitido !== inp.value) inp.value = permitido
  const d = inp.dataset.denom
  if (!window._fisicoConteo) window._fisicoConteo = {}
  const raw = permitido.trim()
  if (raw === '') { delete window._fisicoConteo[d] }
  else {
    const n = (typeof evalExprSeguro === 'function') ? evalExprSeguro(raw) : parseFloat(raw)
    if (!isNaN(n) && n >= 0) window._fisicoConteo[d] = Math.round(n)  // billetes = entero
  }
  window._recalcArqueoFisico()
}

// Al salir de la casilla, muestra el resultado ya calculado (como Excel)
window._fisBlur = (inp) => {
  const d = inp.dataset.denom
  if (!window._fisicoConteo) window._fisicoConteo = {}
  if (String(inp.value).trim() === '') { delete window._fisicoConteo[d]; window._recalcArqueoFisico(); return }
  inp.value = String(window._fisicoConteo[d] || 0)
  window._recalcArqueoFisico()
}

// Navegación con ↑ ↓ (y Enter = bajar) entre denominaciones
window._navFis = (e, inp) => {
  const idx = parseInt(inp.dataset.idx, 10)
  let destino = null
  if (e.key === 'ArrowDown' || e.key === 'Enter') destino = idx + 1
  else if (e.key === 'ArrowUp') destino = idx - 1
  else return
  e.preventDefault()
  window._fisBlur(inp)  // resuelve la suma de la casilla actual antes de moverse
  const nxt = document.querySelector(`#arqueo-fisico-panel input[data-idx="${destino}"]`)
  if (nxt) { nxt.focus(); nxt.select?.() }
}

window._recalcArqueoFisico = () => {
  const denoms = [500, 200, 100, 50, 20, 10, 5, 2, 1]
  const teo = window._arqueoTeorico || {}
  const cont = window._fisicoConteo || {}
  let difTotalL = 0, algoContado = false
  const difDenom = {}
  denoms.forEach(d => {
    const cell = document.getElementById('dif-' + d)
    if (!Object.prototype.hasOwnProperty.call(cont, d)) { difDenom[d] = null; if (cell) cell.innerHTML = '<span style="color:var(--text3)">—</span>'; return }
    algoContado = true
    const fis = cont[d] || 0
    const dif = fis - (teo[d] || 0)
    difDenom[d] = dif
    difTotalL += dif * d
    const color = dif === 0 ? 'var(--text3)' : (dif > 0 ? 'var(--green)' : 'var(--red)')
    if (cell) cell.innerHTML = `<span style="color:${tcol(color,'fg')}">${dif > 0 ? '+' : ''}${dif}</span>`
  })
  const difEl = document.getElementById('arq-fis-diftot')
  if (difEl) {
    difEl.style.color = difTotalL === 0 ? 'var(--text)' : (difTotalL > 0 ? 'var(--green)' : 'var(--red)')
    difEl.textContent = (difTotalL > 0 ? '+' : '') + 'L. ' + difTotalL.toLocaleString('es-HN', { minimumFractionDigits: 2 })
  }
  const activo = algoContado && Math.abs(difTotalL) > 0.001
  const btn = document.getElementById('arq-fis-btn')
  if (btn) { btn.disabled = !activo; btn.style.opacity = activo ? '1' : '.5'; btn.style.cursor = activo ? 'pointer' : 'default' }
  const hint = document.getElementById('arq-fis-hint')
  if (hint) {
    hint.textContent = !algoContado ? 'Ingresá el conteo físico de cada denominación.'
      : (Math.abs(difTotalL) < 0.001 ? '✅ Cuadra: el físico coincide con el sistema.'
      : (difTotalL > 0 ? 'Sobrante: hay más efectivo físico que en el sistema.' : 'Faltante: hay menos efectivo físico que en el sistema.'))
  }
  window._arqueoDifTotalL = difTotalL
  window._arqueoDifDenom = difDenom
}

// Etapa B: arma la partida de ajuste con la contracuenta editable y corrige
// el stock por denominación (débito 110102 por las que sobran + billetes
// ingreso; crédito 110102 por las que faltan + billetes egreso; el neto va
// contra la cuenta que el usuario elija).
window.generarAjusteArqueo = () => {
  const dif = window._arqueoDifDenom || {}
  const difTotal = window._arqueoDifTotalL || 0
  if (Math.abs(difTotal) < 0.001) { window.toast?.('No hay diferencia que ajustar', 'info'); return }

  const ctx = window._arqCtx || { cajaCodigo: '110102-001', cajaNombre: 'Caja General', modalId: 'modal-arqueo' }
  const CAJA = ctx.cajaCodigo
  const denoms = [500, 200, 100, 50, 20, 10, 5, 2, 1]
  const inc = { _cheques: 0 }, dec = { _cheques: 0 }
  let incVal = 0, decVal = 0
  denoms.forEach(d => {
    const x = dif[d]
    if (x == null || x === 0) return
    if (x > 0) { inc[d] = x; incVal += x * d }
    else { dec[d] = -x; decVal += (-x) * d }
  })

  // El editor renumera las líneas al prellenar (ids numéricos); estos son provisionales.
  let n = 0
  const uid = () => ++n
  const cta = (window.catalogoCuentas || []).find(c => String(c.codigo).trim() === CAJA)
  const cajaId = cta ? cta.id : ''
  const cajaNom = cta ? cta.nombre : ctx.cajaNombre

  const lineas = []
  // Denominaciones que SOBRAN → entra efectivo a caja (débito + billetes ingreso)
  if (incVal > 0) lineas.push({
    id: uid(), cuenta_id: cajaId, cuenta_codigo: CAJA, cuenta_nombre: cajaNom,
    tipo: 'debito', monto: incVal, centro_costo_id: '',
    descripcion: 'Ajuste de arqueo · sobrante de billetes', aplica_fiscal: false, billetes: { ...inc }
  })
  // Denominaciones que FALTAN → sale efectivo de caja (crédito + billetes egreso)
  if (decVal > 0) lineas.push({
    id: uid(), cuenta_id: cajaId, cuenta_codigo: CAJA, cuenta_nombre: cajaNom,
    tipo: 'credito', monto: decVal, centro_costo_id: '',
    descripcion: 'Ajuste de arqueo · faltante de billetes', aplica_fiscal: false, billetes: { ...dec }
  })
  // Contracuenta: los sobrantes y faltantes de caja tienen cuenta propia.
  //
  // Antes esta línea salía VACÍA para que el usuario eligiera, y terminaban
  // acreditados a Venta Cafetería y Venta Trucha: entre julio y septiembre 2026
  // eso metió L. 9,410 netos de "ventas" que no fueron ventas, y de paso borró el
  // rastro de las diferencias de arqueo. Un sobrante de caja es dinero sin origen
  // conocido, no una venta; un faltante no es un menor ingreso.
  //
  // Viene cargada pero editable: hay casos con origen conocido y ahí corresponde
  // otra cuenta (el faltante del 10/8/2026 era una comisión pagada en efectivo y
  // se cargó a bonificaciones, que estuvo bien).
  const CTA_SOBRANTE = '410306'      // SOBRANTE DE EFECTIVO EN CAJA (otros ingresos)
  const CTA_FALTANTE = '620201-002'  // OG - FALTANTE DE EFECTIVO EN CAJA
  const codigoContra = difTotal > 0 ? CTA_SOBRANTE : CTA_FALTANTE
  const ctaContra = (window.catalogoCuentas || []).find(c => String(c.codigo).trim() === codigoContra)
  const detalleContra = difTotal > 0 ? 'Sobrante de caja' : 'Faltante de caja'
  const contraTipo = difTotal > 0 ? 'credito' : 'debito'
  lineas.push({
    id: uid(),
    cuenta_id: ctaContra ? ctaContra.id : '',
    cuenta_codigo: ctaContra ? codigoContra : '',
    cuenta_nombre: ctaContra ? ctaContra.nombre : '',
    tipo: contraTipo, monto: Math.abs(difTotal), centro_costo_id: '',
    // Si la cuenta no está en el catálogo (falta correr sql/sobrante_faltante_caja.sql)
    // se cae al comportamiento viejo en vez de dejar una línea muda.
    descripcion: ctaContra ? detalleContra : `${detalleContra} — elegí la cuenta`,
    aplica_fiscal: false
  })

  // La descripción NO repite fecha ni monto. Se armaba al prellenar y quedaba
  // congelada: si después se editaban las líneas —que es lo que se espera— el texto
  // mentía. Pasó en la #4842 ("SOBRANTE L. 2,412.00" con líneas de L. 2,417.00) y en
  // la #5459 ("FALTANTE L. 12,250.00" cargando en realidad L. 3,000.00). La fecha y
  // los montos ya están en la partida y en sus líneas, que es donde no pueden mentir.
  window._prefillPartida = {
    lineas,
    descripcion: `AJUSTE DE ARQUEO ${String(ctx.cajaNombre).toUpperCase()} · ${difTotal > 0 ? 'SOBRANTE' : 'FALTANTE'} DE CAJA`
  }

  document.getElementById(ctx.modalId)?.classList.remove('open')
  if (typeof window.nuevaPartida === 'function') window.nuevaPartida()
  else showView('partida-nueva', 'Partida de ajuste de arqueo')
  window.toast?.('Revisá el ajuste antes de guardar. La contracuenta ya viene puesta; cambiala solo si el origen del sobrante o faltante es conocido.', 'info')
}

// ══════════════════════════════════════════════
// ── CAJA GENERAL — USD Y CHEQUES
// ══════════════════════════════════════════════

let cajaUsdMoves = []
let cajaChequesMoves = []
let tcPromedio = { saldo_usd: 0, saldo_lps: 0, tc_promedio: 25.00 }

// Cuánto valen en lempiras los dólares que hay en caja.
//
// NO se multiplica por el TC promedio: ese promedio está redondeado a cuatro
// decimales y la multiplicación arrastra centavos que no existen ($7,867 ×
// 27.0234 = 212,593.0878, nueve centavos de más). saldo_lps es lo que realmente
// se pagó por esos dólares, que es lo que está en los libros.
// El promedio queda solo para mostrarlo; se usa como respaldo si no hay saldo.
function _usdEnLempiras () {
  const lps = parseFloat(tcPromedio.saldo_lps)
  if (!isNaN(lps) && lps !== 0) return Math.round(lps * 100) / 100
  return Math.round((tcPromedio.saldo_usd || 0) * (tcPromedio.tc_promedio || 25) * 100) / 100
}

async function loadCajaExtras() {
  // Cargar movimientos USD
  const { data: usd } = await sb.from('caja_usd').select('*').order('created_at', { ascending: false })
  cajaUsdMoves = usd || []

  // Cargar TC promedio
  const { data: tcData } = await sb.from('caja_tc_promedio').select('*').limit(1).single()
  if (tcData) tcPromedio = tcData

  // Cheques: calcular desde conteo_billetes (den_cheques).
  // Paginado: acá se suman TODAS las filas de la tabla, así que era el primer
  // cálculo en romperse al cruzar las 1000 — y en silencio, dando un saldo de
  // cheques menor al real.
  // Mismo criterio que el arqueo (ver verArqueo): solo caja general —se excluye
  // caja chica— y solo conteos de partidas aprobadas o cambios de denominación,
  // que no tienen partida. Si acá se contara distinto, el encabezado y el arqueo
  // darían números distintos y no habría forma de saber a cuál creerle.
  const _DEN = [1, 2, 5, 10, 20, 50, 100, 200, 500]
  let allConteos = []
  try {
    allConteos = await _fetchAllPag(() => sb.from('conteo_billetes')
      .select('tipo, den_cheques, den_1, den_2, den_5, den_10, den_20, den_50, den_100, den_200, den_500, partida_id, partida:partidas_contables(estado)')
      .or('cuenta_codigo.is.null,cuenta_codigo.neq.' + CUENTA_CAJA_CHICA)
      .order('id'))
  } catch (e) { console.error('[saldo caja]', e) }
  let saldoCheques = 0, billetes = 0
  ;(allConteos || []).forEach(c => {
    if (!(c.partida?.estado === 'aprobada' || c.partida_id === null)) return
    const signo = c.tipo === 'ingreso' ? 1 : -1
    saldoCheques += signo * (parseFloat(c.den_cheques) || 0)
    for (const d of _DEN) billetes += signo * (parseInt(c['den_' + d]) || 0) * d
  })

  updateCajaExtrasUI(saldoCheques, billetes)
}

// Composición de la caja. El saldo contable de caja general incluye TODO lo que
// está físicamente en la caja: billetes, dólares y cheques. Por eso el recuadro
// grande no se puede sumar con los otros dos —serían parte del mismo número— y
// decía "efectivo lempiras" cuando en realidad era el total.
// Acá se guardan las tres partes y se pintan juntas, venga primero la que venga:
// el saldo y los extras se cargan en consultas distintas.
const _cajaComp = { libros: null, billetes: 0, usdLps: 0, cheques: 0 }

function _pintarCajaComp () {
  const fmt = (v) => 'L. ' + (v || 0).toLocaleString('es-HN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  const r2 = (v) => Math.round((v || 0) * 100) / 100
  const el = document.getElementById('cj-saldo')
  const elTot = document.getElementById('cj-total-caja')
  const elDif = document.getElementById('cj-dif-libros')

  // El efectivo en lempiras se CUENTA, no se resta. Antes se obtenía restándole
  // al saldo contable los dólares y los cheques, y daba 262,541.91: imposible,
  // porque en billetes no hay centavos. Esos centavos venían del equivalente en
  // dólares (7,867 × 27.0234 = 212,593.0878), que sí los tiene.
  const billetes = r2(_cajaComp.billetes)
  const usd = r2(_cajaComp.usdLps)
  const chq = r2(_cajaComp.cheques)
  const total = r2(billetes + usd + chq)

  if (el) {
    el.textContent = fmt(billetes)
    el.style.color = billetes >= 0 ? 'var(--green)' : 'var(--red)'
  }
  if (elTot) elTot.textContent = fmt(total)

  // La diferencia contra los libros queda a la vista. Debería ser cero; si no lo
  // es, es lo que el arqueo va a encontrar, y mejor saberlo antes de contar.
  if (elDif) {
    if (_cajaComp.libros == null) {
      elDif.innerHTML = 'Lempiras + dólares + cheques'
      return
    }
    const dif = r2(r2(_cajaComp.libros) - total)
    elDif.innerHTML = 'Lempiras + dólares + cheques' +
      '<br>Libros: <span style="font-family:var(--mono)">' + fmt(r2(_cajaComp.libros)) + '</span>' +
      (Math.abs(dif) < 0.005
        ? ' · <span style="color:var(--green)">cuadra</span>'
        : ' · <span style="color:var(--red)">diferencia ' + fmt(dif) + '</span>')
  }
}

function updateCajaExtrasUI(saldoCheques, billetes) {
  const fmtD = (v) => (v || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  const fmtL2 = (v) => (v || 0).toLocaleString('es-HN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

  // USD
  const saldoUsd = tcPromedio.saldo_usd || 0
  const equivLps = _usdEnLempiras()
  const elUsdSaldo = document.getElementById('cj-usd-saldo')
  const elUsdEquiv = document.getElementById('cj-usd-equiv-lps')
  const elTcProm = document.getElementById('cj-tc-promedio')
  if (elUsdSaldo) elUsdSaldo.textContent = `$ ${fmtD(saldoUsd)}`
  if (elUsdEquiv) elUsdEquiv.textContent = `L. ${fmtL2(equivLps)}`
  if (elTcProm) elTcProm.textContent = (tcPromedio.tc_promedio || 25).toFixed(4)

  // Cheques
  const elChqSaldo = document.getElementById('cj-cheques-saldo')
  if (elChqSaldo) elChqSaldo.textContent = `L. ${fmtL2(saldoCheques || 0)}`

  _cajaComp.usdLps = equivLps
  _cajaComp.cheques = saldoCheques || 0
  _cajaComp.billetes = billetes || 0
  _pintarCajaComp()
}

// ── USD: Cambio bidireccional ──

let cambioUsdConteo = {}

window.onCambioDirChange = () => {
  const dir = document.getElementById('cxusd-dir').value
  const labelUsd = document.getElementById('cxusd-label-usd')
  const labelLps = document.getElementById('cxusd-label-lps')
  if (dir === 'usd_entra') {
    labelUsd.textContent = 'Dólares que entran'
    labelLps.textContent = 'Billetes Lps que salen de caja'
  } else {
    labelUsd.textContent = 'Dólares que salen'
    labelLps.textContent = 'Billetes Lps que entran a caja'
  }
}

window.openModalCambioUSD = () => {
  cambioUsdConteo = {}
  DENOMINACIONES.forEach(d => cambioUsdConteo[d] = 0)
  document.getElementById('cxusd-dir').value = 'usd_entra'
  document.getElementById('cxusd-monto').value = ''
  document.getElementById('cxusd-disp').textContent = `$ ${(tcPromedio.saldo_usd || 0).toFixed(2)}`
  document.getElementById('cxusd-desc').value = ''
  document.getElementById('modal-cxusd-error').classList.add('hidden')
  onCambioDirChange()
  renderCambioUsdTable()
  calcCambioUsdTC()
  document.getElementById('modal-cambio-usd').classList.add('open')
}

function renderCambioUsdTable() {
  const tbody = document.getElementById('tbody-cambio-usd')
  tbody.innerHTML = DENOMINACIONES.slice().reverse().map(d => {
    const qty = cambioUsdConteo[d] || 0
    const sub = qty * d
    return `<tr>
      <td style="padding:6px 10px;font-family:var(--mono);font-size:14px;font-weight:500">L. ${d.toLocaleString('es-HN')}</td>
      <td style="padding:6px 10px;text-align:center">
        <input type="text" inputmode="numeric" value="${qty || ''}" placeholder="0"
          oninput="updCambioUsd(${d},this.value)" onfocus="this.select()"
          style="width:70px;text-align:center;background:var(--bg3);border:0.5px solid var(--border);border-radius:6px;padding:6px;color:var(--text);font-family:var(--mono);font-size:14px;outline:none">
      </td>
      <td style="padding:6px 10px;text-align:right;font-family:var(--mono);font-size:13px;color:${sub > 0 ? 'var(--gold)' : 'var(--text3)'}">
        ${sub > 0 ? 'L. ' + sub.toLocaleString('es-HN', {minimumFractionDigits:2}) : '—'}
      </td>
    </tr>`
  }).join('')
}

window.updCambioUsd = (denom, val) => {
  cambioUsdConteo[denom] = parseInt(val) || 0
  const rows = document.querySelectorAll('#tbl-cambio-usd tbody tr')
  const denoms = DENOMINACIONES.slice().reverse()
  rows.forEach((row, i) => {
    const d = denoms[i]
    const qty = cambioUsdConteo[d] || 0
    const sub = qty * d
    const tdSub = row.querySelector('td:last-child')
    if (tdSub) tdSub.innerHTML = sub > 0
      ? `<span style="color:var(--gold)">L. ${sub.toLocaleString('es-HN', {minimumFractionDigits:2})}</span>`
      : '<span style="color:var(--text3)">—</span>'
  })
  calcCambioUsdTC()
}

window.calcCambioUsdTC = () => {
  let totalLps = 0, totalQty = 0
  DENOMINACIONES.forEach(d => {
    totalLps += (cambioUsdConteo[d] || 0) * d
    totalQty += cambioUsdConteo[d] || 0
  })
  const montoUsd = parseFloat(document.getElementById('cxusd-monto')?.value) || 0
  const tc = montoUsd > 0 ? totalLps / montoUsd : 0

  document.getElementById('cxusd-tot-qty').textContent = totalQty
  document.getElementById('cxusd-tot-lps').textContent = 'L. ' + totalLps.toLocaleString('es-HN', { minimumFractionDigits: 2 })
  document.getElementById('cxusd-tc').textContent = tc > 0 ? tc.toFixed(4) : '—'
  document.getElementById('cxusd-equiv').textContent = 'L. ' + totalLps.toLocaleString('es-HN', { minimumFractionDigits: 2 })
}

window.ejecutarCambioUSD = async () => {
  const dir = document.getElementById('cxusd-dir').value
  const montoUsd = parseFloat(document.getElementById('cxusd-monto').value) || 0
  const desc = document.getElementById('cxusd-desc').value.trim()
  const err = document.getElementById('modal-cxusd-error')

  if (montoUsd <= 0) { showError(err, 'Ingresa el monto USD'); return }

  // Validar: si salen dólares, debe haber suficiente
  if (dir === 'usd_sale' && montoUsd > (tcPromedio.saldo_usd || 0)) {
    showError(err, `Solo hay $ ${(tcPromedio.saldo_usd || 0).toFixed(2)} en caja`)
    return
  }

  let totalLps = 0
  DENOMINACIONES.forEach(d => totalLps += (cambioUsdConteo[d] || 0) * d)
  if (totalLps <= 0) { showError(err, 'Contá los billetes del cambio'); return }

  const tc = totalLps / montoUsd
  const dirLabel = dir === 'usd_entra' ? 'Entran USD / Salen LPS' : 'Salen USD / Entran LPS'

  if (!confirm(`¿Confirmar cambio?\n\n${dirLabel}\n$ ${montoUsd.toFixed(2)} USD ↔ L. ${totalLps.toLocaleString('es-HN',{minimumFractionDigits:2})}\nTC resultante: ${tc.toFixed(4)}`)) return

  // Determinar tipos para USD y billetes
  const tipoUsd = dir === 'usd_entra' ? 'ingreso' : 'egreso'
  const tipoBilletes = dir === 'usd_entra' ? 'egreso' : 'ingreso'  // opuesto: si entran USD, salen LPS

  const grupoCambio = nuevoCambioGrupo()   // vincula la fila USD con su lado L.

  // 1. Registrar movimiento USD
  await sb.from('caja_usd').insert({
    tipo: tipoUsd,
    monto_usd: montoUsd,
    tipo_cambio: Math.round(tc * 10000) / 10000,
    monto_lps: totalLps,
    descripcion: desc || `Cambio $ ${montoUsd.toFixed(2)}`,
    cambio_grupo: grupoCambio,
    registrado_por: currentProfile.id
  })

  // 2. Registrar movimiento de billetes
  await sb.from('conteo_billetes').insert({
    partida_id: null,
    cambio_grupo: grupoCambio,
    tipo: tipoBilletes,
    den_500: cambioUsdConteo[500] || 0, den_200: cambioUsdConteo[200] || 0, den_100: cambioUsdConteo[100] || 0,
    den_50: cambioUsdConteo[50] || 0, den_20: cambioUsdConteo[20] || 0, den_10: cambioUsdConteo[10] || 0,
    den_5: cambioUsdConteo[5] || 0, den_2: cambioUsdConteo[2] || 0, den_1: cambioUsdConteo[1] || 0,
    den_cheques: 0,
    total_billetes: DENOMINACIONES.reduce((s, d) => s + (cambioUsdConteo[d] || 0), 0),
    total_monto: totalLps,
    registrado_por: currentProfile.id
  })

  // 3. Actualizar TC promedio ponderado
  let newSaldoUsd, newSaldoLps, newTc
  if (dir === 'usd_entra') {
    // Entran USD: sumar y recalcular promedio
    newSaldoUsd = (tcPromedio.saldo_usd || 0) + montoUsd
    newSaldoLps = (tcPromedio.saldo_lps || 0) + totalLps
    newTc = newSaldoUsd > 0 ? Math.round((newSaldoLps / newSaldoUsd) * 10000) / 10000 : tc
  } else {
    // Salen USD: restar al TC promedio actual
    const tcActual = tcPromedio.tc_promedio || 25
    const lpsQueRebaja = montoUsd * tcActual
    newSaldoUsd = (tcPromedio.saldo_usd || 0) - montoUsd
    newSaldoLps = (tcPromedio.saldo_lps || 0) - lpsQueRebaja
    if (newSaldoUsd < 0.01) { newSaldoUsd = 0; newSaldoLps = 0 }
    newTc = newSaldoUsd > 0.01 ? Math.round((newSaldoLps / newSaldoUsd) * 10000) / 10000 : tcActual
  }

  await sb.from('caja_tc_promedio').update({
    saldo_usd: Math.round(newSaldoUsd * 100) / 100,
    saldo_lps: Math.round(newSaldoLps * 100) / 100,
    tc_promedio: newTc,
    updated_at: new Date().toISOString()
  }).eq('id', tcPromedio.id)

  closeModal('modal-cambio-usd')
  toast(`Cambio: $ ${montoUsd.toFixed(2)} ↔ L. ${totalLps.toLocaleString('es-HN',{minimumFractionDigits:2})} · TC: ${tc.toFixed(4)}`, 'success')
  loadCajaExtras()
  loadCaja()
}

// ── CHEQUES: Saldo desde partidas contables ──
// Los cheques se manejan por partidas contra cuentas de chequeras (110103)
// El saldo se calcula automáticamente en loadCajaExtras

// ── CAMBIO DE DENOMINACIONES LPS ──

// UUID para agrupar las filas de un mismo cambio (ver caja_cambios_01.sql)
function nuevoCambioGrupo() {
  try { if (window.crypto && crypto.randomUUID) return crypto.randomUUID() } catch (e) {}
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
    const r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16)
  })
}

let cambioDenomIn = {}
let cambioDenomOut = {}
let cambioDenomCuenta = '110102-001'   // caja a la que pertenece el cambio (general por defecto)

window.openModalCambioDenoms = (cajaCodigo = '110102-001') => {
  cambioDenomCuenta = cajaCodigo || '110102-001'
  cambioDenomIn = {}
  cambioDenomOut = {}
  DENOMINACIONES.forEach(d => { cambioDenomIn[d] = 0; cambioDenomOut[d] = 0 })
  document.getElementById('modal-cxd-error').classList.add('hidden')
  renderCambioDenoms()
  document.getElementById('modal-cambio-denoms').classList.add('open')
}

function renderCambioDenoms() {
  const tbody = document.getElementById('tbody-cambio-denoms')
  tbody.innerHTML = DENOMINACIONES.slice().map(d => {
    const inQty = cambioDenomIn[d] || 0
    const outQty = cambioDenomOut[d] || 0
    const neto = (inQty - outQty) * d
    return `<tr data-denom="${d}">
      <td style="padding:6px 10px;font-family:var(--mono);font-size:14px;font-weight:500">L. ${d.toLocaleString('es-HN')}</td>
      <td style="padding:6px 10px;text-align:center">
        <input type="text" inputmode="numeric" value="${inQty || ''}" placeholder="0"
          class="cxd-input" data-side="in" data-denom="${d}"
          oninput="updCambioDenom('in',${d},this.value)" onblur="window.resolveCambio('in',${d},this)" onfocus="this.select()" onkeydown="window.cambioDenomKey(event,this)"
          style="width:70px;text-align:center;background:rgba(16,185,129,0.05);border:0.5px solid var(--green);border-radius:6px;padding:6px;color:var(--green);font-family:var(--mono);font-size:14px;outline:none">
      </td>
      <td style="padding:6px 10px;text-align:center">
        <input type="text" inputmode="numeric" value="${outQty || ''}" placeholder="0"
          class="cxd-input" data-side="out" data-denom="${d}"
          oninput="updCambioDenom('out',${d},this.value)" onblur="window.resolveCambio('out',${d},this)" onfocus="this.select()" onkeydown="window.cambioDenomKey(event,this)"
          style="width:70px;text-align:center;background:rgba(239,68,68,0.05);border:0.5px solid var(--red);border-radius:6px;padding:6px;color:var(--red);font-family:var(--mono);font-size:14px;outline:none">
      </td>
      <td class="neto-cell" style="padding:6px 10px;text-align:right;font-family:var(--mono);font-size:13px;color:${neto > 0 ? 'var(--green)' : neto < 0 ? 'var(--red)' : 'var(--text3)'}">
        ${neto !== 0 ? (neto > 0 ? '+' : '') + 'L. ' + neto.toLocaleString('es-HN',{minimumFractionDigits:2}) : '—'}
      </td>
    </tr>`
  }).join('')
  calcCambioDenomTotals()
}

// Navegación con teclado en el modal de Cambio de denominaciones (2 columnas: ENTRADA/SALIDA)
window.cambioDenomKey = (e, el) => {
  const order = DENOMINACIONES.slice()       // ascendente 1→500 (mismo orden que la tabla)
  const side = el.dataset.side
  const i = order.indexOf(parseInt(el.dataset.denom))
  const atStart = el.selectionStart === 0 && el.selectionEnd === 0
  const atEnd = el.selectionStart === el.value.length && el.selectionEnd === el.value.length
  let tSide = side, tDenom = null
  if (e.key === 'Enter' || e.key === 'ArrowDown') {
    if (i + 1 < order.length) tDenom = order[i + 1]                       // baja en la misma columna
    else if (side === 'in') { tSide = 'out'; tDenom = order[0] }          // fin de ENTRADA → inicio de SALIDA
  } else if (e.key === 'ArrowUp') {
    if (i - 1 >= 0) tDenom = order[i - 1]                                 // sube en la misma columna
    else if (side === 'out') { tSide = 'in'; tDenom = order[order.length - 1] }
  } else if (e.key === 'ArrowRight' && side === 'in' && atEnd) {
    tSide = 'out'; tDenom = order[i]                                      // pasa a SALIDA (misma fila)
  } else if (e.key === 'ArrowLeft' && side === 'out' && atStart) {
    tSide = 'in'; tDenom = order[i]                                       // vuelve a ENTRADA (misma fila)
  } else return
  e.preventDefault()
  if (tDenom == null) return
  const next = document.querySelector(`#tbody-cambio-denoms input[data-side="${tSide}"][data-denom="${tDenom}"]`)
  if (next) { next.focus(); next.select() }
}

// Resuelve la celda de cambio al salir (muestra el resultado ya calculado, como Excel)
window.resolveCambio = (side, denom, el) => {
  const v = side === 'in' ? cambioDenomIn[denom] : cambioDenomOut[denom]
  el.value = v ? v : ''
}

window.updCambioDenom = (side, denom, val) => {
  const n = evalExprSeguro(val)
  if (!isNaN(n) && n >= 0) {
    if (side === 'in') cambioDenomIn[denom] = Math.round(n)
    else cambioDenomOut[denom] = Math.round(n)
  }
  // Only update the neto cell for this row, NOT re-render the whole table
  const row = document.querySelector(`#tbody-cambio-denoms tr[data-denom="${denom}"]`)
  if (row) {
    const neto = ((cambioDenomIn[denom] || 0) - (cambioDenomOut[denom] || 0)) * denom
    const netoCell = row.querySelector('.neto-cell')
    if (netoCell) {
      netoCell.style.color = neto > 0 ? 'var(--green)' : neto < 0 ? 'var(--red)' : 'var(--text3)'
      netoCell.textContent = neto !== 0 ? (neto > 0 ? '+' : '') + 'L. ' + neto.toLocaleString('es-HN',{minimumFractionDigits:2}) : '—'
    }
  }
  calcCambioDenomTotals()
}

function calcCambioDenomTotals() {
  let totIn = 0, totOut = 0
  DENOMINACIONES.forEach(d => {
    totIn += (cambioDenomIn[d] || 0) * d
    totOut += (cambioDenomOut[d] || 0) * d
  })
  const diff = totIn - totOut
  document.getElementById('cxd-tot-in').textContent = 'L. ' + totIn.toLocaleString('es-HN', { minimumFractionDigits: 2 })
  document.getElementById('cxd-tot-out').textContent = 'L. ' + totOut.toLocaleString('es-HN', { minimumFractionDigits: 2 })
  const diffEl = document.getElementById('cxd-diff')
  if (Math.abs(diff) < 0.01) {
    diffEl.textContent = 'Cuadrado ✓'
    diffEl.style.color = 'var(--green)'
  } else {
    diffEl.textContent = `Diferencia: L. ${diff.toLocaleString('es-HN', { minimumFractionDigits: 2 })}`
    diffEl.style.color = 'var(--red)'
  }
}

window.ejecutarCambioDenoms = async () => {
  const err = document.getElementById('modal-cxd-error')
  let totIn = 0, totOut = 0
  DENOMINACIONES.forEach(d => {
    totIn += (cambioDenomIn[d] || 0) * d
    totOut += (cambioDenomOut[d] || 0) * d
  })

  if (totIn <= 0 && totOut <= 0) { showError(err, 'Ingresa cantidades de entrada y salida'); return }
  if (Math.abs(totIn - totOut) > 0.01) { showError(err, `Entrada (L. ${totIn.toFixed(2)}) y salida (L. ${totOut.toFixed(2)}) deben ser iguales`); return }

  // Registrar ingreso de denominaciones
  const hasIn = DENOMINACIONES.some(d => cambioDenomIn[d] > 0)
  const hasOut = DENOMINACIONES.some(d => cambioDenomOut[d] > 0)
  let errIns = null
  const grupoCambio = nuevoCambioGrupo()   // vincula ingreso + egreso del mismo cambio

  if (hasIn) {
    const { error: e } = await sb.from('conteo_billetes').insert({
      partida_id: null,
      cambio_grupo: grupoCambio,
      cuenta_codigo: cambioDenomCuenta,
      tipo: 'ingreso',
      den_500: cambioDenomIn[500] || 0, den_200: cambioDenomIn[200] || 0, den_100: cambioDenomIn[100] || 0,
      den_50: cambioDenomIn[50] || 0, den_20: cambioDenomIn[20] || 0, den_10: cambioDenomIn[10] || 0,
      den_5: cambioDenomIn[5] || 0, den_2: cambioDenomIn[2] || 0, den_1: cambioDenomIn[1] || 0,
      den_cheques: 0,
      total_billetes: DENOMINACIONES.reduce((s, d) => s + (cambioDenomIn[d] || 0), 0),
      total_monto: totIn,
      registrado_por: currentProfile.id
    })
    if (e) errIns = e
  }

  if (!errIns && hasOut) {
    const { error: e } = await sb.from('conteo_billetes').insert({
      partida_id: null,
      cambio_grupo: grupoCambio,
      cuenta_codigo: cambioDenomCuenta,
      tipo: 'egreso',
      den_500: cambioDenomOut[500] || 0, den_200: cambioDenomOut[200] || 0, den_100: cambioDenomOut[100] || 0,
      den_50: cambioDenomOut[50] || 0, den_20: cambioDenomOut[20] || 0, den_10: cambioDenomOut[10] || 0,
      den_5: cambioDenomOut[5] || 0, den_2: cambioDenomOut[2] || 0, den_1: cambioDenomOut[1] || 0,
      den_cheques: 0,
      total_billetes: DENOMINACIONES.reduce((s, d) => s + (cambioDenomOut[d] || 0), 0),
      total_monto: totOut,
      registrado_por: currentProfile.id
    })
    if (e) errIns = e
  }

  if (errIns) { showError(err, 'No se pudo registrar el cambio: ' + errIns.message); return }

  closeModal('modal-cambio-denoms')
  toast(`Cambio de denominaciones aplicado · L. ${totIn.toLocaleString('es-HN',{minimumFractionDigits:2})} ✓`, 'success')
  loadCaja()
}

// ── CHEQUES: Saldo desde partidas contables ──
// Los cheques se manejan por partidas contra cuentas de chequeras (110103)
// El saldo se calcula automáticamente en loadCajaExtras

// ══════════════════════════════════════════════
// ── IMPORTAR COMPRAS ALPHA (XLS MENSUAL)
// ══════════════════════════════════════════════

const COMPRAS_CUENTAS = {
  inventario: { codigo: '110501-001', nombre: 'INVENTARIO PARA LA VENTA BODEGA PRINCIPAL' },
  iva_compras: { codigo: '110402-001', nombre: 'IVA S/COMPRAS NACIONALES' },
}

// Mapeo de proveedores del Excel → subcuenta 210101-XXX
// Usa matching fuzzy: normaliza el nombre, quita puntuación, y busca coincidencia
const PROVEEDORES_MAP = {
  'AUTOMUNDO':                  { codigo: '210101-001', nombre: 'AUTOMUNDO' },
  'REPUESTOS SAN MIGUEL':       { codigo: '210101-002', nombre: 'REPUESTOS SAN MIGUEL' },
  'JC REPUESTOS':               { codigo: '210101-003', nombre: 'JC REPUESTOS' },
  'CEMCOL COMERCIAL':           { codigo: '210101-004', nombre: 'CEMCOL COMERCIAL' },
  'CIA AFILIADAS':              { codigo: '210101-005', nombre: 'Cia. Afiliadas y Relacionadas.' },
  'REASA':                      { codigo: '210101-006', nombre: 'REASA' },
  'AUTOEXCEL':                  { codigo: '210101-007', nombre: 'AUTOEXCEL' },
  'REPACAR':                    { codigo: '210101-008', nombre: 'REPACAR' },
  'EL ESFUERZO COMERCIAL':      { codigo: '210101-009', nombre: 'EL ESFUERZO COMERCIAL' },
  'REYSA':                      { codigo: '210101-010', nombre: 'REYSA, S.A DE C.V' },
  'CORPORACION FLORES':         { codigo: '210101-011', nombre: 'CORPORACION FLORES' },
  'ALFHA REPUESTOS':            { codigo: '210101-012', nombre: 'ALFHA REPUESTOS' },
  'GRUPO Q HONDURAS':           { codigo: '210101-013', nombre: 'GRUPO Q HONDURAS' },
  'ACAVISA':                    { codigo: '210101-014', nombre: 'ACAVISA HONDURAS S.A' },
  'COMERCIAL PECAS':            { codigo: '210101-016', nombre: 'COMERCIAL PECAS' },
  'ALLAS':                      { codigo: '210101-017', nombre: 'ALLAS' },
  'SUPER REPUESTOS':            { codigo: '210101-018', nombre: 'SUPER REPUESTOS' },
  'CIREMA':                     { codigo: '210101-019', nombre: 'CIREMA' },
  'MAGNESEL':                   { codigo: '210101-020', nombre: 'MAGNESEL, S DE R. L.' },
  'PREMIUM AUTO PARTS':         { codigo: '210101-021', nombre: 'PREMIUM AUTO PARTS' },
  'INVERSIONES J Y R':          { codigo: '210101-022', nombre: 'INVERSIONES J Y R' },
  'IMPRESA REPUESTOS':          { codigo: '210101-023', nombre: 'IMPRESA REPUESTOS' },
  'IMPRESSA REPUESTOS':         { codigo: '210101-023', nombre: 'IMPRESA REPUESTOS' },
  'SOL Y CAR':                  { codigo: '210101-024', nombre: 'SOL Y CAR KASHIMA' },
  'SOL CAR':                    { codigo: '210101-024', nombre: 'SOL Y CAR KASHIMA' },
  'LLANTICENTRO FENIX':         { codigo: '210101-025', nombre: 'LLANTICENTRO FENIX' },
  'SUPERCAR':                   { codigo: '210101-026', nombre: 'SUPERCAR, S.A DE C.V' },
  'EMPRESA DE SEGURIDAD':       { codigo: '210101-027', nombre: 'EMPRESA DE SEGURIDAD PRIVADA (DAR)' },
  'OTROS PROVEEDORES':          { codigo: '210101-028', nombre: 'OTROS PROVEEDORES X PAGAR' },
  'BARJUM':                     { codigo: '210101-029', nombre: 'Barjum' },
  'BARJUN':                     { codigo: '210101-029', nombre: 'Barjum' },
}

let icFile = null
let icData = null // { credito: [...], contado: [...] }
let icProviderFilter = 'todos'
let icOrdenesFile = null // reporte de órdenes (.xlsx) para alimentar el cotizador

function normalizeProvName(name) {
  return (name || '').toUpperCase()
    .replace(/[.,\-_&]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\.{2,}/g, '')
}

function matchProveedor(excelName) {
  const norm = normalizeProvName(excelName)
  // Exact match first
  for (const [key, val] of Object.entries(PROVEEDORES_MAP)) {
    if (norm === key || norm.startsWith(key) || key.startsWith(norm)) return val
  }
  // Fuzzy: check if any key is contained in the name or vice versa
  for (const [key, val] of Object.entries(PROVEEDORES_MAP)) {
    const normKey = normalizeProvName(key)
    if (norm.includes(normKey) || normKey.includes(norm)) return val
  }
  // Partial word match (at least first 4 chars of first word)
  const firstWord = norm.split(' ')[0]
  if (firstWord.length >= 4) {
    for (const [key, val] of Object.entries(PROVEEDORES_MAP)) {
      const keyFirst = normalizeProvName(key).split(' ')[0]
      if (firstWord === keyFirst) return val
      if (firstWord.length >= 5 && keyFirst.startsWith(firstWord.substring(0, 5))) return val
    }
  }
  return null
}

function parseComprasSheet(wb, sheetName) {
  const ws = wb.Sheets[sheetName]
  if (!ws) return []
  const data = XLSX.utils.sheet_to_json(ws, { header: 1, defval: null })

  const facturas = []
  let i = 0
  while (i < data.length) {
    const row = data[i]
    if (!row) { i++; continue }

    const fecha = String(row[0] || '').trim()
    // Una fila de factura empieza con fecha dd-mm-yyyy
    if (!/^\d{2}-\d{2}-\d{4}$/.test(fecha)) { i++; continue }

    const noConsecutivo = String(row[1] || '').trim()
    const noFactura = String(row[2] || '').trim()
    const cedJuridica = String(row[4] || '').trim()
    const proveedor = String(row[5] || '').trim()
    const items = parseInt(row[6]) || 1
    // Días plazo (col 8): el formato nuevo de Alpha trae contado y crédito en UNA sola hoja
    // "Compras" y se separan por esto (0 = contado, > 0 = crédito).
    const diasPlazo = parseInt(row[8]) || 0
    const subtotal = parseFloat(row[11]) || 0
    const descuento = parseFloat(row[12]) || 0
    const isv = parseFloat(row[13]) || 0
    const total = parseFloat(row[14]) || 0
    // Desde dic-2026 el reporte trae también las compras ANULADAS, con el texto
    // "ANULADA dd-mm-aaaa: motivo" en Observaciones/Motivo (columnas después del Total).
    const txtAnul = row.slice(15).map(c => String(c ?? '').trim()).find(t => /\bANULADA\b/i.test(t)) || ''
    const fAnul = txtAnul.match(/ANULADA\s+(\d{2})-(\d{2})-(\d{4})/i)

    // Saltar fila de totales al final
    if (proveedor === '' && noFactura === '' && noConsecutivo === '') { i++; continue }

    // Leer filas de detalle de productos
    const productos = []
    let j = i + 1
    // Saltar fila "Cabys" header
    if (j < data.length && String(data[j]?.[0] || '').trim().toLowerCase() === 'cabys') {
      j++
    }
    // Leer filas de producto (empiezan con NaN/vacío en col 0)
    while (j < data.length) {
      const pRow = data[j]
      if (!pRow) { j++; continue }
      const pFecha = String(pRow[0] || '').trim()
      // Si es otra fecha o "Total HNL" => ya no es detalle
      if (/^\d{2}-\d{2}-\d{4}$/.test(pFecha)) break
      if (pFecha.toLowerCase().includes('total')) break
      if (pFecha.toLowerCase() === 'cabys') break
      // Si la primera col es vacía o NaN, es detalle
      if (pFecha === '' || pFecha === 'NaN' || pFecha === 'null' || !pFecha) {
        const codigo = String(pRow[1] || '').trim()
        const nombre = String(pRow[4] || '').trim()
        const cantidad = parseFloat(pRow[7]) || 0
        const costo = parseFloat(pRow[11]) || 0
        // costo_unit: columna "Costo" real (índice 10), costo unitario crudo.
        // Se agrega SOLO para el cotizador; el campo 'costo' de arriba no se toca
        // para no alterar el comportamiento contable existente.
        const costo_unit = parseFloat(pRow[10]) || 0
        if (nombre || codigo) {
          productos.push({ codigo, nombre, cantidad, costo, costo_unit })
        }
      }
      j++
    }

    facturas.push({
      fecha,
      no_consecutivo: noConsecutivo,
      no_factura: noFactura,
      ced_juridica: cedJuridica,
      proveedor,
      items,
      dias_plazo: diasPlazo,
      subtotal: Math.round(subtotal * 100) / 100,
      descuento: Math.round(descuento * 100) / 100,
      isv: Math.round(isv * 100) / 100,
      total: Math.round(total * 100) / 100,
      productos,
      // Matching de proveedor
      cuenta_proveedor: matchProveedor(proveedor),
      duplicada: false,
      anulada: !!txtAnul,
      motivo_anulacion: txtAnul ? txtAnul.replace(/^ANULADA\s+\d{2}-\d{2}-\d{4}\s*:?\s*/i, '').trim() || txtAnul : '',
      fecha_anulacion: fAnul ? `${fAnul[3]}-${fAnul[2]}-${fAnul[1]}` : null,
    })

    i = j
  }

  return facturas
}

function initImportCompras() {
  // Default: mes actual
  const now = new Date()
  const yyyy = now.getFullYear()
  const mm = String(now.getMonth() + 1).padStart(2, '0')
  document.getElementById('ic-periodo').value = `${yyyy}-${mm}`

  // Poblar centros de costo
  const sel = document.getElementById('ic-centro')
  sel.innerHTML = '<option value="">— Seleccionar —</option>'
  empresas.forEach(e => {
    sel.innerHTML += `<option value="${e.id}">${e.nombre}</option>`
  })
  // Default: Tecnicentro si existe
  const tecni = empresas.find(e => e.nombre.toLowerCase().includes('tecni') && !e.nombre.toLowerCase().includes('yonker'))
  if (tecni) sel.value = tecni.id

  resetImportCompras()
  document.getElementById('ic-step1').classList.remove('hidden')
}

window.onImportComprasFile = (input) => {
  icFile = input.files?.[0] || null
  const info = document.getElementById('ic-file-info')
  if (!icFile) { info.innerHTML = ''; return }
  info.innerHTML = `
    <div class="imp-file-item">
      <span class="imp-file-icon">📦</span>
      <span class="imp-file-name">${icFile.name}</span>
      <span style="font-size:11px;color:var(--text3)">${(icFile.size/1024).toFixed(0)} KB</span>
    </div>`
  document.getElementById('ic-zone').classList.add('has-file')
  document.getElementById('btn-procesar-compras').disabled = false
}

// Reporte de órdenes (opcional) — alimenta el cotizador junto con las compras
window.onImportOrdenesFile = (input) => {
  icOrdenesFile = input.files?.[0] || null
  const info = document.getElementById('ic-ord-file-info')
  const zone = document.getElementById('ic-ord-zone')
  if (!icOrdenesFile) { if (info) info.innerHTML = ''; if (zone) zone.classList.remove('has-file'); return }
  if (info) info.innerHTML = `
    <div class="imp-file-item">
      <span class="imp-file-icon">🧾</span>
      <span class="imp-file-name">${icOrdenesFile.name}</span>
      <span style="font-size:11px;color:var(--text3)">${(icOrdenesFile.size/1024).toFixed(0)} KB</span>
    </div>`
  if (zone) zone.classList.add('has-file')
}

window.resetImportCompras = () => {
  icData = null
  icFile = null
  icProviderFilter = 'todos'
  const fileInput = document.getElementById('ic-file')
  if (fileInput) fileInput.value = ''
  document.getElementById('ic-file-info').innerHTML = ''
  const zone = document.getElementById('ic-zone')
  if (zone) zone.classList.remove('has-file')
  // Limpiar también el reporte de órdenes del cotizador
  icOrdenesFile = null
  const ordInput = document.getElementById('ic-ord-file')
  if (ordInput) ordInput.value = ''
  const ordInfo = document.getElementById('ic-ord-file-info')
  if (ordInfo) ordInfo.innerHTML = ''
  const ordZone = document.getElementById('ic-ord-zone')
  if (ordZone) ordZone.classList.remove('has-file')
  const btn = document.getElementById('btn-procesar-compras')
  if (btn) btn.disabled = true
  ;['ic-step1','ic-step2','ic-step3','ic-step4','ic-step5','ic-step6'].forEach(id => {
    document.getElementById(id)?.classList.add('hidden')
  })
  document.getElementById('ic-step1')?.classList.remove('hidden')
}

// Llave única de una compra del reporte de Alpha. Es la MISMA al guardar y al
// buscar si ya entró; si las dos no coinciden, la compra se reimporta todos
// los días y nadie se entera. Las que vienen sin factura se identifican por su
// consecutivo, que el reporte sí trae.
// Antes de registrar una factura de compra o de contabilizarla desde Facturas
// pendientes: si ese número ya tiene partida viva (o ya está registrado), se avisa
// con los números y se pide confirmar. Devuelve true si el usuario CANCELA.
async function _avisoFacturaRepetida(numero, facturaIdExcluir, soloPartidas) {
  const n = String(numero || '').trim().toUpperCase()
  if (!n || n === 'S/F') return false
  try {
    const [{ data: ps }, { data: fs }] = await Promise.all([
      sb.from('partidas_contables').select('numero_partida, estado').eq('numero_documento', n).neq('estado', 'anulada'),
      soloPartidas ? Promise.resolve({ data: [] })
        : sb.from('facturas_compras').select('id, created_at, forma_pago').eq('numero_factura', n),
    ])
    const partidas = (ps || []).map(p => '#' + p.numero_partida)
    const facturas = (fs || []).filter(f => f.id !== facturaIdExcluir)
    if (!partidas.length && !facturas.length) return false
    const det = []
    if (partidas.length) det.push(`• Ya está contabilizada en la partida ${partidas.join(', ')}.`)
    if (facturas.length) det.push(`• Ya está registrada ${facturas.length > 1 ? facturas.length + ' veces' : ''} (${facturas.map(f => new Date(f.created_at).toLocaleDateString('es-HN') + ' · ' + (f.forma_pago || '')).join('; ')}).`)
    const pregunta = soloPartidas ? '¿Generar OTRA partida por la misma factura?' : '¿Registrarla otra vez de todas formas?'
    return !confirm(`⚠️ La factura ${n} ya está en el sistema:\n\n${det.join('\n')}\n\nSi es la misma compra, se contabilizaría dos veces.\n${pregunta}`)
  } catch (e) {
    console.warn('[factura repetida] no se pudo verificar:', e)
    return false
  }
}

function claveFacturaImport(f) {
  if (f?.no_factura && f.no_factura !== 'S/F') return f.no_factura
  return f?.no_consecutivo ? `SF-${f.no_consecutivo}` : null
}

// ── Compras ANULADAS del reporte ──
// Crédito: tienen que quedar en el auxiliar del proveedor. Se hace la partida de
// la compra (si no entró antes) y la partida de DEVOLUCIÓN que la revierte, con
// fecha de la anulación. Así el proveedor muestra el cargo y el abono, y suma cero.
// Contado: no llevan partida al importar; si ya están como pendientes, se avisa.
//
// Se buscan por número + MONTO, no solo por número: Alpha puede anular una compra y
// volverla a ingresar con el MISMO número de factura (ALLAS 009-002-01-00013321:
// la 7967 de L 2,035.04 anulada "eran 2" y la 7968 de L 4,070.08). Con solo el
// número, la devolución caería sobre la partida de la compra buena.
//   f.anul_original = partida viva de la compra (si ya entró)
//   f.anul_devuelta = ya tiene partida de devolución -> no se hace nada (duplicada)
const _icR2 = v => Math.round((+v || 0) * 100) / 100
async function _icRevisarAnuladas(credito, contado) {
  const anCred = credito.filter(f => f.anulada)
  const anCont = contado.filter(f => f.anulada)
  if (anCred.length) {
    // Todas las compras del archivo (vivas y anuladas) que comparten número con una
    // anulada se reparten contra lo que ya hay en el sistema con ese número.
    const claves = [...new Set(anCred.map(claveFacturaImport).filter(Boolean))]
    const docs = claves.flatMap(k => [k, `ANUL-${k}`, `DEV-${k}`])
    const partidas = []
    for (let i = 0; i < docs.length; i += 150) {
      const { data, error } = await sb.from('partidas_contables')
        .select('id, numero_partida, numero_documento, descripcion, total, estado, fecha_partida')
        .in('numero_documento', docs.slice(i, i + 150)).neq('estado', 'anulada')
      if (error) throw new Error(`No se pudo revisar las compras anuladas: ${error.message}`)
      partidas.push(...(data || []))
    }
    const { data: fcs, error: eFc } = await sb.from('facturas_compras').select('id, numero_factura, total, observaciones').in('numero_factura', claves)
    if (eFc) throw new Error(`No se pudo revisar las compras anuladas: ${eFc.message}`)

    const prods = f => f.productos.map(p => p.nombre).filter(Boolean).join(', ')
    const descPartida = f => `${f.proveedor} · ${prods(f) || 'Sin detalle'} [IMP-COMPRA]`
    const obsFactura = f => `[IMP-COMPRA] ${f.proveedor} · ${prods(f).substring(0, 200)}`
    const igual = (x, f) => Math.abs(_icR2(x.total) - _icR2(f.total)) < 0.01

    for (const k of claves) {
      const delArchivo = credito.filter(f => claveFacturaImport(f) === k)
      const libres = partidas.filter(p => p.numero_documento === k || p.numero_documento === `ANUL-${k}`)
      const devs = partidas.filter(p => p.numero_documento === `DEV-${k}`)
      const fcLibres = (fcs || []).filter(x => x.numero_factura === k)
      const tomar = (lista, x) => lista.splice(lista.indexOf(x), 1)
      const pend = new Set(delArchivo)
      const resolver = (f, p) => {
        pend.delete(f)
        if (f.anulada) {
          f.anul_original = p
          // su registro en Facturas pendientes tampoco puede tapar a la viva
          const fc = fcLibres.find(x => igual(x, f) && x.observaciones === obsFactura(f))
          if (fc) tomar(fcLibres, fc)
        } else f.duplicada = true
      }
      // 0) anuladas que ya tienen su devolución: nada que hacer
      for (const f of delArchivo.filter(f => f.anulada)) {
        const d = devs.find(p => igual(p, f))
        if (d) { tomar(devs, d); pend.delete(f); f.duplicada = true; f.anul_devuelta = d }
      }
      // 1) misma descripción (proveedor + productos) y mismo monto: es esa compra
      for (const f of [...pend]) {
        const p = libres.find(p => igual(p, f) && p.descripcion === descPartida(f))
        if (p) { tomar(libres, p); resolver(f, p) }
      }
      // 2) compras vivas: por monto. Ante la duda, la partida se le queda a la viva:
      //    así nunca se contabiliza dos veces; a la anulada le toca compra + devolución,
      //    que suman cero.
      for (const f of [...pend].filter(f => !f.anulada)) {
        const p = libres.find(p => igual(p, f) && p.numero_documento === k)
        if (p) { tomar(libres, p); resolver(f, p); continue }
        const fc = fcLibres.find(x => igual(x, f) && x.observaciones === obsFactura(f)) || fcLibres.find(x => igual(x, f))
        if (fc) { tomar(fcLibres, fc); resolver(f, null) }
      }
      // 3) anuladas: por monto con lo que sobró
      for (const f of [...pend].filter(f => f.anulada)) {
        const p = libres.find(p => igual(p, f))
        if (p) { tomar(libres, p); resolver(f, p) }
      }
      // Lo que quedó en pend no está en el sistema: la viva entra normal y la
      // anulada entra con su compra y su devolución.
      for (const f of pend) if (!f.anulada) f.duplicada = false
    }
  }
  if (anCont.length) {
    const claves = [...new Set(anCont.map(claveFacturaImport).filter(Boolean))]
    const { data, error } = await sb.from('facturas_compras').select('id, numero_factura, total, estado').in('numero_factura', claves)
    if (error) throw new Error(`No se pudo revisar las compras anuladas de contado: ${error.message}`)
    for (const f of anCont) {
      const k = claveFacturaImport(f)
      const fc = (data || []).find(x => x.numero_factura === k && Math.abs(_icR2(x.total) - _icR2(f.total)) < 0.01)
      f.duplicada = true          // de contado nunca se registra una anulada
      f.anul_contado = fc || null // si ya estaba registrada, se avisa
    }
  }
}

// Partida de devolución: el espejo exacto de las líneas de la compra (mismas
// cuentas, centros, documento y fiscal), con debe y haber invertidos.
async function _icPartidaDevolucion(f, orig, lineasOrig, centroCostoId) {
  const k = claveFacturaImport(f)
  const partes = f.fecha.split('-')
  const fechaCompra = `${partes[2]}-${partes[1]}-${partes[0]}`
  const fecha = f.fecha_anulacion && f.fecha_anulacion >= fechaCompra ? f.fecha_anulacion : fechaCompra
  const num = await window.siguienteNumeroPartida()
  const { data: p, error } = await sb.from('partidas_contables').insert({
    centro_costo_id: centroCostoId,
    generada_por: currentProfile.id,
    tipo_origen: 'compra_alpha',
    descripcion: `DEVOLUCIÓN compra anulada ${f.no_factura || k} · ${f.proveedor} (partida #${orig.numero_partida}) · ${f.motivo_anulacion || 'anulada en Alpha'} [IMP-COMPRA]`.slice(0, 500),
    fecha_partida: fecha,
    numero_partida: num,
    numero_documento: `DEV-${k}`,
    estado: 'aprobada',
    total: _icR2(f.total),
  }).select().single()
  if (error) throw new Error(error.message)
  const lineas = lineasOrig.map(l => ({
    partida_id: p.id,
    cuenta_id: l.cuenta_id, cuenta_codigo: l.cuenta_codigo, cuenta_nombre: l.cuenta_nombre,
    tipo: l.tipo === 'debito' ? 'credito' : 'debito',
    monto: _icR2(l.monto),
    centro_costo_id: l.centro_costo_id,
    descripcion: `DEVOLUCIÓN ${f.motivo_anulacion || ''} · ${l.descripcion || ''}`.slice(0, 250),
    numero_documento: l.numero_documento,
    aplica_fiscal: l.aplica_fiscal,
  }))
  const { error: errL } = await sb.from('lineas_partida').insert(lineas)
  if (errL) { await sb.from('partidas_contables').delete().eq('id', p.id); throw new Error(errL.message) }
  return p
}

window.procesarImportCompras = async () => {
  if (!icFile) { toast('Selecciona un archivo XLS', 'error'); return }
  const btn = document.getElementById('btn-procesar-compras')
  btn.disabled = true
  btn.textContent = 'Procesando...'

  try {
    const arrayBuffer = await icFile.arrayBuffer()
    const wb = XLSX.read(arrayBuffer, { type: 'array' })

    const sheetNames = wb.SheetNames.map(s => s.trim())
    const creditoSheet = sheetNames.find(s => s.toLowerCase().includes('cr') && s.toLowerCase().includes('dito'))
      || sheetNames.find(s => s.toLowerCase().includes('credito'))
      || sheetNames.find(s => s.toLowerCase().includes('crédito'))
    const contadoSheet = sheetNames.find(s => s.toLowerCase().includes('contado'))

    // Formato nuevo (desde 23/10/2026): una sola hoja "Compras" con contado y crédito juntos.
    // Se separan por Días plazo: 0 = contado, más de 0 = crédito.
    const unicaSheet = (!creditoSheet && !contadoSheet)
      ? (sheetNames.find(s => s.toLowerCase().includes('compra')) || sheetNames[0]) : null

    if (!creditoSheet && !contadoSheet && !unicaSheet) {
      toast('No se encontró la hoja de compras en el archivo', 'error')
      btn.disabled = false; btn.textContent = 'Procesar reporte →'
      return
    }

    // Archivos intercambiados: el de órdenes en el recuadro de compras (o al revés).
    // Se avisa claro en vez de "no trae facturas reconocibles".
    if (unicaSheet && /rden/i.test(unicaSheet)) {
      toast('Ese archivo es el REPORTE DE ÓRDENES: va en el segundo recuadro. En el primero va el de compras (compras-detalle…).', 'error')
      btn.disabled = false; btn.textContent = 'Procesar reporte →'
      return
    }
    if (icOrdenesFile) {
      try {
        const wbO = XLSX.read(await icOrdenesFile.arrayBuffer(), { type: 'array' })
        if (!wbO.SheetNames.some(s => /rden/i.test(s)) && wbO.SheetNames.some(s => /compra/i.test(s))) {
          toast('El archivo del segundo recuadro es de COMPRAS, no de órdenes. Revisá que no estén intercambiados.', 'error')
          btn.disabled = false; btn.textContent = 'Procesar reporte →'
          return
        }
      } catch (_) { /* si no se puede leer, lo valida el importador de órdenes */ }
    }

    let credito, contado
    if (unicaSheet) {
      const todas = parseComprasSheet(wb, unicaSheet)
      credito = todas.filter(f => f.dias_plazo > 0)
      contado = todas.filter(f => !(f.dias_plazo > 0))
      if (!todas.length) {
        toast(`La hoja "${unicaSheet}" no trae facturas reconocibles`, 'error')
        btn.disabled = false; btn.textContent = 'Procesar reporte →'
        return
      }
      toast(`Formato nuevo: ${credito.length} a crédito y ${contado.length} de contado (separadas por Días plazo)`, 'info')
    } else {
      credito = creditoSheet ? parseComprasSheet(wb, creditoSheet) : []
      contado = contadoSheet ? parseComprasSheet(wb, contadoSheet) : []
    }

    // Busca en tandas: todos los números en una sola URL se pasa de largo con
    // reportes grandes, y el error venía sin revisarse. Si la verificación no
    // se puede hacer, esto tira — importar sin saber qué está repetido es lo
    // que metió 50 facturas de sobra sin que nadie se enterara.
    // Ni facturas_compras ni la partida guardan el proveedor aparte, y dos proveedores distintos pueden
    // tener el mismo número (Lubricentro Fénix 000-001-01-00000824 quedaba tachada
    // porque D-CAR Service ya tenía su 000-001-01-00000824). Por eso se compara
    // número + total (±1 lempira).
    const yaExisteConTotal = async (tabla, columna, facturas) => {
      const porNum = new Map()
      const unicas = [...new Set(facturas.map(claveFacturaImport).filter(Boolean))]
      for (let i = 0; i < unicas.length; i += 200) {
        const { data, error } = await sb.from(tabla).select(columna + ',total').in(columna, unicas.slice(i, i + 200))
        if (error) throw new Error(`No se pudo verificar duplicados en ${tabla}: ${error.message}`)
        ;(data || []).forEach(r => {
          const k = String(r[columna] || '')
          if (!k) return
          if (!porNum.has(k)) porNum.set(k, [])
          porNum.get(k).push(+r.total || 0)
        })
      }
      return f => {
        const tots = porNum.get(claveFacturaImport(f))
        return !!tots && tots.some(t => Math.abs(t - (+f.total || 0)) <= 1)
      }
    }

    // Crédito: la compra se vuelve partida, así que el rastro queda en el
    // documento de la partida.
    // Pero el documento de la partida puede cambiar: cuando el proveedor repone la
    // factura (sale con otro número) y se recibe, la partida queda con el número
    // NUEVO. Buscando solo en partidas, la factura original volvía a entrar como
    // nueva y se contabilizaba dos veces (24/11/2026: 7 facturas, #8152–#8159).
    // Por eso también se busca en facturas_compras, donde cada importación deja la
    // factura con su número ORIGINAL y ese número no se toca al recibirla.
    const credVivas = credito.filter(f => !f.anulada)
    const yaEnPartidas = await yaExisteConTotal('partidas_contables', 'numero_documento', credVivas)
    const yaEnFactCred = await yaExisteConTotal('facturas_compras', 'numero_factura', credVivas)
    credVivas.forEach(f => { const k = claveFacturaImport(f); if (k && (yaEnPartidas(f) || yaEnFactCred(f))) f.duplicada = true })

    // Contado: la compra queda como factura pendiente, el rastro está ahí.
    const contVivas = contado.filter(f => !f.anulada)
    const yaEnFacturas = await yaExisteConTotal('facturas_compras', 'numero_factura', contVivas)
    contVivas.forEach(f => { if (claveFacturaImport(f) && yaEnFacturas(f)) f.duplicada = true })

    // Anuladas: se buscan aparte y por número + monto (ver _icRevisarAnuladas).
    await _icRevisarAnuladas(credito, contado)

    icData = { credito, contado }
    renderImportComprasResults()

  } catch (err) {
    toast('Error al procesar: ' + err.message, 'error')
    console.error(err)
    // Que no quede nada de una lectura anterior listo para guardarse: si el
    // reporte no se pudo leer o no se pudo verificar qué está repetido, no hay
    // nada que importar.
    icData = { credito: [], contado: [] }
    ;['ic-step2','ic-step3','ic-step4','ic-step5','ic-step6'].forEach(id => {
      document.getElementById(id)?.classList.add('hidden')
    })
  }

  btn.disabled = false
  btn.textContent = 'Procesar reporte →'
}

function renderImportComprasResults() {
  const d = icData
  if (!d) return

  const fmt = (v) => (v || 0).toLocaleString('es-HN', { minimumFractionDigits: 2 })

  // Alertas
  const alertas = []
  const sinMatch = d.credito.filter(f => !f.cuenta_proveedor && !f.duplicada)
  if (sinMatch.length) {
    alertas.push({ tipo: 'warn', msg: `${sinMatch.length} factura(s) de crédito sin proveedor mapeado: ${[...new Set(sinMatch.map(f => f.proveedor))].join(', ')}. Se asignarán a OTROS PROVEEDORES X PAGAR (210101-028).` })
  }
  const dupsCredito = d.credito.filter(f => f.duplicada)
  const dupsContado = d.contado.filter(f => f.duplicada)
  if (dupsCredito.length || dupsContado.length) {
    alertas.push({ tipo: 'info', msg: `${dupsCredito.length + dupsContado.length} factura(s) ya registrada(s) en el sistema — se omitirán.` })
  }
  const anCredNuevas = d.credito.filter(f => f.anulada && !f.duplicada)
  if (anCredNuevas.length) {
    alertas.push({ tipo: 'warn', msg: `${anCredNuevas.length} compra(s) de crédito ANULADA(S) en Alpha: se hace la partida de devolución para que el auxiliar del proveedor quede en cero${anCredNuevas.some(f => !f.anul_original) ? ' (las que no habían entrado, entran con su compra y su devolución)' : ''}: ${anCredNuevas.map(f => `${f.no_consecutivo} ${f.proveedor} L ${f.total.toLocaleString('es-HN', { minimumFractionDigits: 2 })}`).join(' · ')}.` })
  }
  const anContReg = d.contado.filter(f => f.anulada && f.anul_contado)
  if (anContReg.length) {
    alertas.push({ tipo: 'warn', msg: `${anContReg.length} compra(s) de CONTADO anulada(s) en Alpha que ya estaban registradas en Facturas pendientes (${anContReg.map(f => `${claveFacturaImport(f)} · ${f.anul_contado.estado}`).join(', ')}). Si siguen pendientes, eliminarlas ahí; si ya se pagaron, el proveedor debe devolver el dinero.` })
  }
  const sinFactura = [...d.credito, ...d.contado].filter(f => !f.anulada && (f.no_factura === 'S/F' || !f.no_factura))
  if (sinFactura.length) {
    alertas.push({ tipo: 'warn', msg: `${sinFactura.length} factura(s) sin número de factura (S/F).` })
  }

  document.getElementById('ic-alertas').innerHTML = alertas.map(a => `
    <div style="padding:10px 14px;border-radius:var(--radius);margin-bottom:8px;font-size:13px;line-height:1.5;
      background:${a.tipo === 'warn' ? 'rgba(245,158,11,0.1)' : 'rgba(59,130,246,0.1)'};
      border-left:3px solid ${a.tipo === 'warn' ? 'var(--amber)' : 'var(--blue)'};
      color:${a.tipo === 'warn' ? 'var(--amber)' : 'var(--blue)'}">
      ${a.tipo === 'warn' ? '⚠️' : 'ℹ️'} ${a.msg}
    </div>`).join('')

  // Resumen
  const credValid = d.credito.filter(f => !f.duplicada)
  const contValid = d.contado.filter(f => !f.duplicada)
  const credTot = credValid.reduce((s, f) => s + f.total, 0)
  const contTot = contValid.reduce((s, f) => s + f.total, 0)

  document.getElementById('ic-resumen').innerHTML = `
    <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:10px">
      <div class="stat-card"><div class="stat-num" style="color:var(--green)">${credValid.length}</div><div class="stat-label"><span class="stat-dot" style="background:var(--green)"></span>Crédito</div></div>
      <div class="stat-card"><div class="stat-num" style="color:var(--amber)">${contValid.length}</div><div class="stat-label"><span class="stat-dot" style="background:var(--amber)"></span>Contado</div></div>
      <div class="stat-card"><div class="stat-num">L. ${fmt(credTot)}</div><div class="stat-label"><span class="stat-dot" style="background:var(--green)"></span>Total crédito</div></div>
      <div class="stat-card"><div class="stat-num">L. ${fmt(contTot)}</div><div class="stat-label"><span class="stat-dot" style="background:var(--amber)"></span>Total contado</div></div>
    </div>`

  // Show steps 2-5
  document.getElementById('ic-step1').classList.add('hidden')
  document.getElementById('ic-step2').classList.remove('hidden')
  document.getElementById('ic-step3').classList.remove('hidden')
  document.getElementById('ic-step4').classList.remove('hidden')
  document.getElementById('ic-step5').classList.remove('hidden')

  // Render tables
  renderCreditoTable()
  renderContadoTable()
  renderComprasPreview()
}

function renderCreditoTable() {
  const d = icData
  if (!d) return
  const facturas = icProviderFilter === 'todos'
    ? d.credito
    : d.credito.filter(f => normalizeProvName(f.proveedor).includes(normalizeProvName(icProviderFilter)))

  const fmt = (v) => (v || 0).toLocaleString('es-HN', { minimumFractionDigits: 2 })
  const fallback = { codigo: '210101-028', nombre: 'OTROS PROVEEDORES X PAGAR' }

  // Provider tabs
  const proveedores = [...new Set(d.credito.map(f => f.proveedor))].sort()
  document.getElementById('ic-provider-tabs').innerHTML = `
    <button class="btn btn-ghost" style="padding:5px 10px;font-size:11px;${icProviderFilter === 'todos' ? 'border-color:var(--gold);color:var(--gold)' : ''}" onclick="icFilterProvider('todos')">Todos (${d.credito.length})</button>
    ${proveedores.map(p => {
      const count = d.credito.filter(f => f.proveedor === p).length
      const active = icProviderFilter === p
      return `<button class="btn btn-ghost" style="padding:5px 10px;font-size:11px;${active ? 'border-color:var(--gold);color:var(--gold)' : ''}" onclick="icFilterProvider('${p.replace(/'/g, "\\'")}')">${p} (${count})</button>`
    }).join('')}`

  document.getElementById('ic-credito-count').textContent = `${facturas.length} facturas`

  const tbody = document.getElementById('tbody-ic-credito')
  tbody.innerHTML = facturas.map(f => {
    const match = f.cuenta_proveedor || fallback
    const isDup = f.duplicada
    return `<tr style="${isDup ? 'opacity:0.4;text-decoration:line-through' : ''}">
      <td style="font-size:12px">${f.fecha}</td>
      <td style="font-family:var(--mono);font-size:12px">${f.no_factura}</td>
      <td style="font-size:12px">${f.proveedor}${f.anulada ? ` <span class="badge badge-red" style="font-size:10px" title="${escAttr(f.motivo_anulacion)}">ANULADA${f.anul_devuelta ? ' · devolución #' + f.anul_devuelta.numero_partida : f.anul_original ? ' · devolución de #' + f.anul_original.numero_partida : ' · compra + devolución'}</span>` : ''}</td>
      <td style="text-align:right;font-family:var(--mono);font-size:12px">${fmt(f.subtotal)}</td>
      <td style="text-align:right;font-family:var(--mono);font-size:12px">${fmt(f.isv)}</td>
      <td style="text-align:right;font-family:var(--mono);font-size:12px;font-weight:500">${fmt(f.total)}</td>
      <td style="font-size:11px"><span style="color:var(--gold);margin-right:4px">${match.codigo}</span>${!f.cuenta_proveedor ? '<span style="color:var(--amber)">⚠</span>' : ''}</td>
      <td style="text-align:center">${isDup ? '<span style="color:var(--red)">✕</span>' : '<span style="color:var(--green)">✓</span>'}</td>
    </tr>`
  }).join('')

  const valid = facturas.filter(f => !f.duplicada)
  document.getElementById('ic-cred-subtotal').textContent = fmt(valid.reduce((s, f) => s + f.subtotal, 0))
  document.getElementById('ic-cred-isv').textContent = fmt(valid.reduce((s, f) => s + f.isv, 0))
  document.getElementById('ic-cred-total').textContent = fmt(valid.reduce((s, f) => s + f.total, 0))
}

window.icFilterProvider = (p) => {
  icProviderFilter = p
  renderCreditoTable()
}

function renderContadoTable() {
  const d = icData
  if (!d) return
  const fmt = (v) => (v || 0).toLocaleString('es-HN', { minimumFractionDigits: 2 })

  document.getElementById('ic-contado-count').textContent = `${d.contado.length} facturas`

  const tbody = document.getElementById('tbody-ic-contado')
  tbody.innerHTML = d.contado.map(f => {
    const isDup = f.duplicada
    return `<tr style="${isDup ? 'opacity:0.4;text-decoration:line-through' : ''}">
      <td style="font-size:12px">${f.fecha}</td>
      <td style="font-family:var(--mono);font-size:12px">${f.no_factura}</td>
      <td style="font-size:12px">${f.proveedor}${f.anulada ? ` <span class="badge badge-red" style="font-size:10px" title="${escAttr(f.motivo_anulacion)}">ANULADA · no se registra</span>` : ''}</td>
      <td style="text-align:right;font-family:var(--mono);font-size:12px">${fmt(f.subtotal)}</td>
      <td style="text-align:right;font-family:var(--mono);font-size:12px">${fmt(f.isv)}</td>
      <td style="text-align:right;font-family:var(--mono);font-size:12px;font-weight:500">${fmt(f.total)}</td>
    </tr>`
  }).join('')

  const valid = d.contado.filter(f => !f.duplicada)
  document.getElementById('ic-con-subtotal').textContent = fmt(valid.reduce((s, f) => s + f.subtotal, 0))
  document.getElementById('ic-con-isv').textContent = fmt(valid.reduce((s, f) => s + f.isv, 0))
  document.getElementById('ic-con-total').textContent = fmt(valid.reduce((s, f) => s + f.total, 0))
}

function renderComprasPreview() {
  const d = icData
  if (!d) return
  const fmt = (v) => (v || 0).toLocaleString('es-HN', { minimumFractionDigits: 2 })
  const fallback = { codigo: '210101-028', nombre: 'OTROS PROVEEDORES X PAGAR' }

  const credValid = d.credito.filter(f => !f.duplicada)
  const contValid = d.contado.filter(f => !f.duplicada)
  const dupsTotal = d.credito.filter(f => f.duplicada).length + d.contado.filter(f => f.duplicada).length

  document.getElementById('ic-total-credito-partidas').textContent = credValid.length
  document.getElementById('ic-total-contado-partidas').textContent = contValid.length
  document.getElementById('ic-total-duplicados').textContent = dupsTotal

  // Preview: agrupar créditos por proveedor para mostrar resumen de partidas
  const porProveedor = {}
  credValid.forEach(f => {
    const match = f.cuenta_proveedor || fallback
    const key = match.codigo
    if (!porProveedor[key]) porProveedor[key] = { cuenta: match, facturas: 0, subtotal: 0, isv: 0, total: 0 }
    porProveedor[key].facturas++
    porProveedor[key].subtotal += f.subtotal
    porProveedor[key].isv += f.isv
    porProveedor[key].total += f.total
  })

  const resumen = Object.values(porProveedor).sort((a, b) => b.total - a.total)
  document.getElementById('ic-preview-partidas').innerHTML = `
    <div style="font-size:12px;color:var(--text3);margin-bottom:10px;text-transform:uppercase;letter-spacing:1px;font-weight:500">Resumen de partidas a generar (crédito)</div>
    <div style="font-size:12px;color:var(--text3);margin-bottom:12px">Cada factura de crédito genera una partida: Deb Inventario + Deb IVA / Cred Proveedor</div>
    ${(() => {
      const an = credValid.filter(f => f.anulada)
      if (!an.length) return ''
      const fila = f => `<div>· <b>${f.no_consecutivo}</b> ${f.proveedor} · L ${fmt(f.total)} → ${f.anul_original
        ? `solo la <b>devolución</b> de la partida #${f.anul_original.numero_partida}`
        : 'la <b>compra</b> y su <b>devolución</b> (no había entrado)'} <span style="color:var(--text3)">· ${f.motivo_anulacion}</span></div>`
      return `<div style="padding:10px 14px;border-radius:var(--radius);margin-bottom:12px;font-size:12px;line-height:1.7;background:rgba(239,68,68,0.08);border-left:3px solid var(--red)">
        <div style="font-weight:600;color:var(--red);margin-bottom:4px">Incluye ${an.length} ANULADA(S) en Alpha: en el auxiliar del proveedor quedan en cero</div>${an.map(fila).join('')}</div>`
    })()}
    <div class="table-wrap" style="max-height:300px;overflow-y:auto">
      <table>
        <thead><tr>
          <th>Cuenta proveedor</th><th style="text-align:center">Facturas</th>
          <th style="text-align:right">Subtotal</th><th style="text-align:right">ISV</th><th style="text-align:right">Total</th>
        </tr></thead>
        <tbody>${resumen.map(r => `
          <tr>
            <td><span class="mono" style="color:var(--gold);margin-right:6px">${r.cuenta.codigo}</span>${r.cuenta.nombre}</td>
            <td style="text-align:center;font-family:var(--mono)">${r.facturas}</td>
            <td style="text-align:right;font-family:var(--mono);font-size:12px">${fmt(r.subtotal)}</td>
            <td style="text-align:right;font-family:var(--mono);font-size:12px">${fmt(r.isv)}</td>
            <td style="text-align:right;font-family:var(--mono);font-size:12px;font-weight:500">${fmt(r.total)}</td>
          </tr>`).join('')}
        </tbody>
        <tfoot>
          <tr style="background:var(--bg3)">
            <td style="text-align:right;padding:12px 18px;font-size:12px;font-weight:500;color:var(--text3)">TOTAL</td>
            <td style="text-align:center;font-family:var(--mono);font-weight:500">${credValid.length}</td>
            <td style="text-align:right;font-family:var(--mono);font-weight:500;color:var(--gold)">${fmt(resumen.reduce((s, r) => s + r.subtotal, 0))}</td>
            <td style="text-align:right;font-family:var(--mono);font-weight:500;color:var(--gold)">${fmt(resumen.reduce((s, r) => s + r.isv, 0))}</td>
            <td style="text-align:right;font-family:var(--mono);font-weight:500;color:var(--gold)">${fmt(resumen.reduce((s, r) => s + r.total, 0))}</td>
          </tr>
        </tfoot>
      </table>
    </div>`
}

// ══════════════════════════════════════════════════════════════════
//  COTIZADOR — ingesta aditiva (se dispara desde guardarImportCompras)
//  · Alimenta cotizador_compras (historial de costo por producto)
//  · Alimenta cotizador_ordenes / cotizador_orden_items
//  Todo va en try/catch aguas arriba: un fallo aquí NUNCA bloquea la
//  contabilidad, que ya se guardó antes de llamar a estas funciones.
// ══════════════════════════════════════════════════════════════════

// Alimenta cotizador_compras desde los productos ya parseados (crédito + contado).
// Usa costo_unit = columna "Costo" real (índice 10), unitario y crudo (sin ISV).
window.importCotizadorDesdeCompras = async (data, centroCostoId) => {
  if (!data) return ''
  const origen = 'import_' + new Date().toISOString().slice(0, 10).replace(/-/g, '')
  // OJO: usamos TODAS las facturas (incluidas las 'duplicada' de contabilidad).
  // 'duplicada' marca que la factura ya está CONTABILIZADA, no que ya esté en el
  // historial del cotizador. cotizador_compras tiene su propio dedup por
  // (codigo_norm,nombre_norm,proveedor,fecha_compra,costo_unitario), así que
  // reprocesar facturas ya contabilizadas no duplica nada y sí completa el histórico.
  // Las ANULADAS no: esa compra no se quedó (costo que no existe).
  const facturas = [...(data.credito || []), ...(data.contado || [])].filter(f => !f.anulada)
  const rows = []
  for (const f of facturas) {
    // fecha dd-mm-yyyy -> yyyy-mm-dd
    let fechaISO = null
    const partes = String(f.fecha || '').split('-')
    if (partes.length === 3) fechaISO = `${partes[2]}-${partes[1]}-${partes[0]}`
    const prov = String(f.proveedor || '').toUpperCase().trim().slice(0, 40)
    const noFact = (f.no_factura && f.no_factura !== 'S/F') ? f.no_factura : null
    for (const p of (f.productos || [])) {
      const costo = Math.round((p.costo_unit || 0) * 100) / 100
      if (costo <= 0) continue
      const codigo = String(p.codigo || '').trim()
      const nombre = String(p.nombre || '').trim()
      if (!codigo && !nombre) continue
      rows.push({
        codigo, codigo_norm: codigo.toUpperCase(),
        nombre, nombre_norm: nombre.toUpperCase(),
        proveedor: prov, costo_unitario: costo,
        fecha_compra: fechaISO, no_factura: noFact,
        centro_costo_id: centroCostoId || null, origen,
      })
    }
  }
  if (!rows.length) return `<div style="color:var(--text3)">🛒 Cotizador · compras: sin líneas de costo válidas.</div>`
  let ok = 0, err = 0, firstErr = null
  const CH = 400
  for (let i = 0; i < rows.length; i += CH) {
    const slice = rows.slice(i, i + CH)
    const { error } = await sb.from('cotizador_compras')
      .upsert(slice, { onConflict: 'codigo_norm,nombre_norm,proveedor,fecha_compra,costo_unitario', ignoreDuplicates: true })
    if (error) { err += slice.length; if (!firstErr) firstErr = error; console.error('[cotizador_compras]', error) }
    else ok += slice.length
  }
  const eTxt = firstErr ? ` · <span style="color:var(--red)">${err} con error → [${firstErr.code || 's/c'}] ${(firstErr.message || '').slice(0, 180)}${firstErr.hint ? ' · hint: ' + firstErr.hint : ''}</span>` : ''
  return `<div style="color:var(--green)">🛒 Cotizador · compras: ${ok} línea(s) de costo enviada(s)${eTxt}.</div>`
}

// Alimenta cotizador_ordenes / cotizador_orden_items desde el reporte de órdenes (.xlsx).
// precio_unitario = (Monto / 1.15) / cantidad  ← el Monto del reporte YA trae ISV.
window.importCotizadorOrdenes = async (file) => {
  const buf = await file.arrayBuffer()
  const wb = XLSX.read(buf, { type: 'array' })
  const posibles = ['reporte de órdenes', 'reporte de ordenes', 'ordenes', 'órdenes']
  const sheetName = wb.SheetNames.find(s => posibles.includes(s.trim().toLowerCase()))
    || wb.SheetNames.find(s => s.toLowerCase().includes('rden'))
    || wb.SheetNames[0]
  const ws = wb.Sheets[sheetName]
  const rowsRaw = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '' })
  if (!rowsRaw.length) return `<div style="color:var(--amber)">⚠ Cotizador · órdenes: hoja vacía.</div>`

  const H = rowsRaw[0].map(h => String(h).trim())
  const idx = {}; H.forEach((h, i) => { idx[h] = i })
  const C = {
    orden: idx['#Orden'], factura: idx['#Factura'], fcrea: idx['Fecha de creación'],
    ma: idx['Marca'], mo: idx['Modelo'], anio: idx['Año'], placa: idx['Placa del vehículo'],
    cl: idx['Cliente'], idcl: idx['Identificación del Cliente'], estado: idx['Estado'],
    mecanico: idx['Mecánico asignado'], moneda: idx['Tipo Moneda'],
    subtotal: idx['Sub Total'], total: idx['Total'],
    serv: idx['Servicios asignados'], cserv: idx['Cantidad del servicio'], mserv: idx['Monto de servicio'],
    prod: idx['Productos asignados'], cprod: idx['Cantidad del producto'], mprod: idx['Monto de producto'],
  }
  if (C.orden == null || C.prod == null) return `<div style="color:var(--amber)">⚠ Cotizador · órdenes: faltan columnas esperadas (#Orden / Productos asignados).</div>`

  const num = (v) => { const n = parseFloat(String(v).replace(/[^0-9.\-]/g, '')); return isNaN(n) ? 0 : n }
  const ordenNum = (v) => { const d = String(v).replace(/[^0-9]/g, '').replace(/^0+/, ''); return d || String(v).trim() }
  const fechaStr = (v) => {
    const s = String(v || '').trim()
    let m = s.match(/(\d{4})-(\d{2})-(\d{2})/); if (m) return `${m[1]}-${m[2]}-${m[3]}`
    m = s.match(/(\d{2})-(\d{2})-(\d{4})/); if (m) return `${m[3]}-${m[2]}-${m[1]}`
    return null
  }
  const g = (row, k) => (C[k] != null ? String(row[C[k]] || '').trim() : '')

  const ordenes = []; let cur = null
  const _vistas = new Set()  // órdenes ya vistas: el reporte a veces repite el bloque
  for (let r = 1; r < rowsRaw.length; r++) {
    const row = rowsRaw[r]
    if (!row || row.every(c => c === '' || c == null)) continue
    const on = String(row[C.orden] || '').trim()
    if (on) {
      const numero = ordenNum(on)
      if (_vistas.has(numero)) { cur = null; continue }  // bloque duplicado: ignorarlo
      _vistas.add(numero)
      cur = {
        numero_orden: numero,
        numero_factura: g(row, 'factura') || null,
        fecha_creacion: C.fcrea != null ? fechaStr(row[C.fcrea]) : null,
        marca: g(row, 'ma'), modelo: g(row, 'mo'), anio: g(row, 'anio'), placa: g(row, 'placa'),
        cliente: g(row, 'cl'), cliente_id: g(row, 'idcl'), estado: g(row, 'estado'),
        mecanico: g(row, 'mecanico'), moneda: g(row, 'moneda'),
        subtotal: C.subtotal != null ? num(row[C.subtotal]) : 0,
        total: C.total != null ? num(row[C.total]) : 0,
        _items: [],
      }
      ordenes.push(cur)
    }
    if (!cur) continue
    const pushItem = (nombre, cantR, montoR, tipo) => {
      if (!nombre) return
      const cant = num(cantR) || 1
      const monto = num(montoR)
      cur._items.push({
        tipo, descripcion: nombre,
        cantidad: Math.round(cant * 100) / 100,
        precio_unitario: Math.round(((monto / 1.15) / (cant || 1)) * 10000) / 10000,  // SIN ISV
        monto_total: Math.round(monto * 100) / 100,                                   // crudo (con ISV)
      })
    }
    const serv = C.serv != null ? String(row[C.serv] || '').trim() : ''
    if (serv) pushItem(serv, row[C.cserv], row[C.mserv], 's')
    const prod = C.prod != null ? String(row[C.prod] || '').trim() : ''
    if (prod) pushItem(prod, row[C.cprod], row[C.mprod], 'p')
  }
  if (!ordenes.length) return `<div style="color:var(--text3)">🧾 Cotizador · órdenes: sin órdenes en el archivo.</div>`

  // 1) Upsert cabeceras en lotes, recuperando id por numero_orden (evita tope de 1000 filas)
  const idByOrden = {}
  let cabErr = 0, firstErr = null
  const CH = 300
  for (let i = 0; i < ordenes.length; i += CH) {
    const slice = ordenes.slice(i, i + CH).map(({ _items, ...h }) => h)
    const { data: up, error } = await sb.from('cotizador_ordenes')
      .upsert(slice, { onConflict: 'numero_orden' }).select('id,numero_orden')
    if (error) { cabErr += slice.length; if (!firstErr) firstErr = error; console.error('[cotizador_ordenes]', error); continue }
    ;(up || []).forEach(o => { idByOrden[o.numero_orden] = o.id })
  }

  // 2) Reemplazar ítems: borrar los existentes de esas órdenes (chunk pequeño por el tope de .in())
  const ids = Object.values(idByOrden)
  const DCH = 150
  for (let i = 0; i < ids.length; i += DCH) {
    const { error } = await sb.from('cotizador_orden_items').delete().in('orden_id', ids.slice(i, i + DCH))
    if (error) console.error('[cotizador_orden_items delete]', error)
  }

  // 3) Insertar ítems frescos en lotes
  const itemRows = []
  ordenes.forEach(o => {
    const oid = idByOrden[o.numero_orden]
    if (!oid) return
    o._items.forEach(it => itemRows.push({ orden_id: oid, ...it }))
  })
  let itemsOk = 0, itemsErr = 0
  for (let i = 0; i < itemRows.length; i += 500) {
    const slice = itemRows.slice(i, i + 500)
    const { error } = await sb.from('cotizador_orden_items').insert(slice)
    if (error) { itemsErr += slice.length; if (!firstErr) firstErr = error; console.error('[cotizador_orden_items insert]', error) }
    else itemsOk += slice.length
  }

  const eTxt = firstErr ? ` · <span style="color:var(--red)">error → [${firstErr.code || 's/c'}] ${(firstErr.message || '').slice(0, 180)}${firstErr.hint ? ' · hint: ' + firstErr.hint : ''}</span>` : ''
  return `<div style="color:var(--green)">🧾 Cotizador · órdenes: ${ordenes.length - cabErr} orden(es) y ${itemsOk} ítem(s) procesados${cabErr ? ` · ${cabErr} cabecera(s) con error` : ''}${itemsErr ? ` · ${itemsErr} ítem(s) con error` : ''}${eTxt}.</div>`
}

window.guardarImportCompras = async () => {
  if (!icData) { toast('No hay datos procesados', 'error'); return }

  const periodo = document.getElementById('ic-periodo').value
  const centroCostoId = document.getElementById('ic-centro').value
  if (!periodo) { toast('Selecciona el período', 'error'); return }
  if (!centroCostoId) { toast('Selecciona el centro de costo', 'error'); return }

  const btn = document.getElementById('btn-guardar-compras')
  btn.disabled = true
  btn.textContent = 'Guardando...'

  const fallback = { codigo: '210101-028', nombre: 'OTROS PROVEEDORES X PAGAR' }

  // Cargar cuentas detalle si no están
  if (!cuentasDetalle.length) {
    const { data } = await sb.from('catalogo_cuentas').select('id,codigo,nombre,tipo').eq('es_detalle', true).order('codigo')
    cuentasDetalle = data || []
  }
  const getCuenta = (codigo) => cuentasDetalle.find(c => c.codigo === codigo)

  const credValid = icData.credito.filter(f => !f.duplicada)
  let creadas = 0
  let errores = 0
  let devoluciones = 0
  const log = []

  // Anuladas cuya compra ya estaba contabilizada: solo falta la devolución.
  for (const factura of credValid.filter(f => f.anulada && f.anul_original)) {
    try {
      const { data: lins, error } = await sb.from('lineas_partida').select('*').eq('partida_id', factura.anul_original.id).order('id')
      if (error) throw new Error(error.message)
      if (!lins?.length) throw new Error(`la partida #${factura.anul_original.numero_partida} no tiene líneas`)
      const dev = await _icPartidaDevolucion(factura, factura.anul_original, lins, centroCostoId)
      devoluciones++
      log.push(`<span style="color:var(--amber)">↩</span> DEVOLUCIÓN #${dev.numero_partida} · <span class="mono" style="color:var(--gold)">${factura.no_factura}</span> · ${factura.proveedor} · L. ${factura.total.toLocaleString('es-HN', {minimumFractionDigits:2})} (revierte #${factura.anul_original.numero_partida})`)
    } catch (e) {
      errores++
      log.push(`<span style="color:var(--red)">✕</span> Devolución ${factura.no_factura} · ${factura.proveedor}: ${e.message}`)
    }
  }

  for (const factura of credValid.filter(f => !(f.anulada && f.anul_original))) {
    const match = factura.cuenta_proveedor || fallback
    const ctaInventario = getCuenta(COMPRAS_CUENTAS.inventario.codigo)
    const ctaIva = getCuenta(COMPRAS_CUENTAS.iva_compras.codigo)
    const ctaProveedor = getCuenta(match.codigo)

    // Convertir fecha dd-mm-yyyy a yyyy-mm-dd
    const partes = factura.fecha.split('-')
    const fechaISO = `${partes[2]}-${partes[1]}-${partes[0]}`

    const productosDesc = factura.productos.map(p => p.nombre).filter(Boolean).join(', ')
    const descripcion = `${factura.proveedor} · ${productosDesc || 'Sin detalle'} [IMP-COMPRA]`

    // Crear partida
    const numPartidaImp = await window.siguienteNumeroPartida()
    const { data: partida, error: errP } = await sb.from('partidas_contables').insert({
      centro_costo_id: centroCostoId,
      generada_por: currentProfile.id,
      // Marca propia para las compras que entran por la importacion de Taller
      // Alpha. Antes iban como 'compra' y no habia forma de distinguirlas de las
      // que un contador carga a mano: la unica senal era el sufijo [IMP-COMPRA]
      // dentro de la descripcion, que es texto y se rompe si alguien lo edita.
      tipo_origen: 'compra_alpha',
      descripcion: descripcion,
      fecha_partida: fechaISO,
      numero_partida: numPartidaImp,
      // Guardar la misma llave con la que después se busca si ya entró. Antes
      // iba null cuando la compra venía sin factura, y una partida sin
      // documento no la encuentra nadie: esa compra se reimportaba siempre.
      // Una compra anulada va con ANUL- para no tapar a la que Alpha vuelva a
      // ingresar con el mismo número de factura.
      numero_documento: factura.anulada ? `ANUL-${claveFacturaImport(factura)}` : claveFacturaImport(factura),
      estado: 'aprobada',
      total: Math.round(factura.total * 100) / 100,
    }).select().single()

    if (errP) {
      errores++
      log.push(`<span style="color:var(--red)">✕</span> ${factura.no_factura} · ${factura.proveedor}: ${errP.message}`)
      continue
    }

    // Crear líneas: Deb Inventario + Deb IVA + Cred Proveedor
    const lineas = []
    const numDoc = factura.no_factura !== 'S/F' ? factura.no_factura : null
    const esFiscal = numDoc !== null  // S/F no aplica fiscal

    // Débito: Inventario
    if (factura.subtotal > 0) {
      lineas.push({
        partida_id: partida.id,
        cuenta_id: ctaInventario?.id || null,
        cuenta_codigo: COMPRAS_CUENTAS.inventario.codigo,
        cuenta_nombre: COMPRAS_CUENTAS.inventario.nombre,
        tipo: 'debito',
        monto: Math.round(factura.subtotal * 100) / 100,
        centro_costo_id: centroCostoId,
        descripcion: productosDesc.substring(0, 250),
        numero_documento: numDoc,
        aplica_fiscal: esFiscal,
      })
    }

    // Débito: IVA
    if (factura.isv > 0) {
      lineas.push({
        partida_id: partida.id,
        cuenta_id: ctaIva?.id || null,
        cuenta_codigo: COMPRAS_CUENTAS.iva_compras.codigo,
        cuenta_nombre: COMPRAS_CUENTAS.iva_compras.nombre,
        tipo: 'debito',
        monto: Math.round(factura.isv * 100) / 100,
        centro_costo_id: centroCostoId,
        descripcion: productosDesc.substring(0, 250),
        numero_documento: numDoc,
        aplica_fiscal: esFiscal,
      })
    }

    // Crédito: Proveedor — SIN centro de costo (pasivo corporativo)
    lineas.push({
      partida_id: partida.id,
      cuenta_id: ctaProveedor?.id || null,
      cuenta_codigo: match.codigo,
      cuenta_nombre: match.nombre,
      tipo: 'credito',
      monto: Math.round(factura.total * 100) / 100,
      centro_costo_id: null,
      descripcion: productosDesc.substring(0, 250),
      numero_documento: numDoc,
      aplica_fiscal: esFiscal,
    })

    const { error: errL } = await sb.from('lineas_partida').insert(lineas)
    if (errL) {
      errores++
      log.push(`<span style="color:var(--red)">✕</span> ${factura.no_factura} líneas: ${errL.message}`)
      // Eliminar partida huérfana
      await sb.from('partidas_contables').delete().eq('id', partida.id)
      continue
    }

    creadas++
    log.push(`<span style="color:var(--green)">✓</span> <span class="mono" style="color:var(--gold)">${factura.no_factura}</span> · ${factura.proveedor} · L. ${factura.total.toLocaleString('es-HN', {minimumFractionDigits:2})} → <span class="mono">${match.codigo}</span>`)

    // Anulada que no había entrado: la compra (arriba) y su devolución. No va al
    // libro de compras ni a Facturas pendientes: no hay documento que esperar.
    if (factura.anulada) {
      try {
        const dev = await _icPartidaDevolucion(factura, partida, lineas, centroCostoId)
        devoluciones++
        log.push(`<span style="color:var(--amber)">↩</span> DEVOLUCIÓN #${dev.numero_partida} · ${factura.no_factura} · ${factura.motivo_anulacion || 'anulada'}`)
      } catch (e) {
        errores++
        log.push(`<span style="color:var(--red)">✕</span> Devolución ${factura.no_factura}: ${e.message} — la compra #${partida.numero_partida} quedó sin revertir`)
      }
      continue
    }

    // Insertar en libro_compras (solo facturas con número = fiscales)
    if (esFiscal) {
      await sb.from('libro_compras').insert({
        centro_costo_id: centroCostoId,
        fecha: fechaISO,
        numero_factura: factura.no_factura,
        numero_documento: factura.no_factura,
        proveedor: factura.proveedor,
        rtn_proveedor: factura.ced_juridica || '',
        cuenta_proveedor: match.codigo,
        subtotal: Math.round(factura.subtotal * 100) / 100,
        isv: Math.round(factura.isv * 100) / 100,
        total: Math.round(factura.total * 100) / 100,
        forma_pago: 'credito',
        productos: productosDesc.substring(0, 250),
        incluir_fiscal: true,
        // La partida debita inventario (110501): es compra de mercaderia, no gasto
        tipo_compra: 'costo',
        origen: 'import_alpha',
        partida_id: partida.id,
      })
    }

    // Registrar en facturas_compras como contabilizada (pendiente de recibir documento)
    await sb.from('facturas_compras').insert({
      centro_costo_id: centroCostoId,
      registrado_por: currentProfile.id,
      numero_factura: claveFacturaImport(factura),
      fecha_factura: fechaISO,
      tipo_gasto: 'repuestos',
      forma_pago: 'credito',
      subtotal: Math.round(factura.subtotal * 100) / 100,
      isv: Math.round(factura.isv * 100) / 100,
      total: Math.round(factura.total * 100) / 100,
      observaciones: `[IMP-COMPRA] ${factura.proveedor} · ${productosDesc.substring(0, 200)}`,
      estado: 'procesada',
      recibida: false,
      // Queda ligada a su partida por id: si después se corrige el número o el monto
      // de la partida, la factura no se suelta. numero_factura se queda con el número
      // ORIGINAL de Alpha, que es con el que la próxima importación la reconoce.
      partida_id: partida.id,
    })
  }

  // ── CONTADO: registrar en facturas_compras como pendientes ──
  const contValid = icData.contado.filter(f => !f.duplicada)
  let contCreadas = 0
  let contErrores = 0

  for (const factura of contValid) {
    const partes = factura.fecha.split('-')
    const fechaISO = `${partes[2]}-${partes[1]}-${partes[0]}`

    const payload = {
      centro_costo_id: centroCostoId,
      registrado_por: currentProfile.id,
      numero_factura: claveFacturaImport(factura),
      fecha_factura: fechaISO,
      tipo_gasto: 'repuestos',
      forma_pago: 'contado',
      subtotal: Math.round(factura.subtotal * 100) / 100,
      isv: Math.round(factura.isv * 100) / 100,
      total: Math.round(factura.total * 100) / 100,
      observaciones: `[IMP-COMPRA] ${factura.proveedor} · ${factura.productos.map(p => p.nombre).filter(Boolean).join(', ').substring(0, 200)}`,
      estado: 'pendiente',
    }

    const { error: errFC } = await sb.from('facturas_compras').insert(payload)
    if (errFC) {
      contErrores++
      log.push(`<span style="color:var(--red)">✕</span> [CONTADO] ${factura.no_factura} · ${factura.proveedor}: ${errFC.message}`)
    } else {
      contCreadas++
      log.push(`<span style="color:var(--amber)">◉</span> [CONTADO] <span class="mono" style="color:var(--gold)">${factura.no_factura}</span> · ${factura.proveedor} · L. ${factura.total.toLocaleString('es-HN', {minimumFractionDigits:2})} → Pendiente`)
    }
  }

  // ═══ COTIZADOR (aditivo · la contabilidad ya se guardó; esto nunca la bloquea) ═══
  let cotizLog = ''
  try {
    cotizLog += await window.importCotizadorDesdeCompras(icData, centroCostoId)
  } catch (e) {
    console.error('[cotizador][compras]', e)
    cotizLog += `<div style="color:var(--amber)">⚠ Cotizador · compras: ${e.message}</div>`
  }
  if (icOrdenesFile) {
    try {
      cotizLog += await window.importCotizadorOrdenes(icOrdenesFile)
    } catch (e) {
      console.error('[cotizador][ordenes]', e)
      cotizLog += `<div style="color:var(--amber)">⚠ Cotizador · órdenes: ${e.message}</div>`
    }
  } else {
    cotizLog += `<div style="color:var(--text3)">🧾 Cotizador · órdenes: no se adjuntó reporte de órdenes en esta subida.</div>`
  }

  // Mostrar resultado
  document.getElementById('ic-step2').classList.add('hidden')
  document.getElementById('ic-step3').classList.add('hidden')
  document.getElementById('ic-step4').classList.add('hidden')
  document.getElementById('ic-step5').classList.add('hidden')
  document.getElementById('ic-step6').classList.remove('hidden')

  document.getElementById('ic-log').innerHTML = `
    <div style="margin-bottom:16px;padding:14px;border-radius:var(--radius);background:var(--bg3)">
      <div style="font-size:16px;font-weight:500;margin-bottom:8px">${creadas} partida(s) de crédito creadas correctamente</div>
      ${devoluciones ? `<div style="color:var(--amber)">${devoluciones} partida(s) de devolución por compras anuladas en Alpha</div>` : ''}
      ${errores ? `<div style="color:var(--red)">${errores} error(es) en partidas</div>` : ''}
      <div style="color:var(--amber);margin-top:6px">${contCreadas} factura(s) de contado registradas como pendientes</div>
      ${contErrores ? `<div style="color:var(--red)">${contErrores} error(es) en contado</div>` : ''}
      ${cotizLog ? `<div style="margin-top:10px;padding-top:10px;border-top:1px solid var(--border);font-size:13px;line-height:1.9">${cotizLog}</div>` : ''}
    </div>
    <div style="font-size:11px;color:var(--text3);text-transform:uppercase;letter-spacing:1px;margin-bottom:8px;font-weight:500">Detalle</div>
    <div style="max-height:300px;overflow-y:auto;font-size:12px;line-height:2;font-family:var(--mono)">${log.join('<br>')}</div>`

  btn.disabled = false
  btn.textContent = 'Guardar partidas de crédito →'
  toast(`${creadas} partidas crédito${devoluciones ? ` + ${devoluciones} devoluciones` : ''} + ${contCreadas} facturas contado registradas`, 'ok')
  logActividad('import_ventas_alpha', 'importaciones', `${creadas} partidas crédito + ${contCreadas} contado`, null)
}

// ══════════════════════════════════════════════
// ── IMPORTAR COSTOS DE VENTA (UTILIDAD ALPHA)
// ══════════════════════════════════════════════

const COSTOS_CUENTAS = {
  costo_venta: { codigo: '510101-001', nombre: 'COSTO DE ADQUISICION DE MERCADERIA TECNIMAX' },
  inventario:  { codigo: '110501-001', nombre: 'INVENTARIO PARA LA VENTA BODEGA PRINCIPAL' },
}

let icuFiles = []
let icuData = null // array of parsed reports

function parseEuroNumber(val) {
  if (val == null || val === '' || val === 'NaN' || val === 'nan') return 0
  if (typeof val === 'number') return val
  // Format: "44.555,34" → 44555.34
  let s = String(val).trim()
  s = s.replace(/\./g, '')   // remove thousand separators
  s = s.replace(',', '.')    // decimal comma → point
  s = s.replace(/[^0-9.\-]/g, '') // remove any other chars
  return parseFloat(s) || 0
}

// Reporte de la app nueva: hojas "Por producto" y "Por factura", titulos arriba y fila TOTAL.
// Los montos ya vienen como numero y el resumen sale de esa fila TOTAL.
function parseUtilidadNuevo(wb, tipo, label, fileName) {
  const ws = wb.Sheets['Por factura']
  const data = XLSX.utils.sheet_to_json(ws, { header: 1, defval: null, raw: true })
  const hdr = data.findIndex(r => r && r[0] === 'Fecha' && r[1] === 'Factura')
  if (hdr < 0) throw new Error(`${fileName}: no se encontró el encabezado de "Por factura"`)
  const col = (nombre) => {
    const i = data[hdr].indexOf(nombre)
    if (i < 0) throw new Error(`${fileName}: falta la columna "${nombre}"`)
    return i
  }
  const cCosto = col('Costo sin ISV'), cImpuesto = col('Impuesto'), cVenta = col('Venta con ISV')
  const cUtilidad = col('Utilidad'), cCliente = col('Cliente')

  const filas = data.slice(hdr + 1)
  const total = filas.find(r => r && r[1] === 'TOTAL')
  if (!total) throw new Error(`${fileName}: falta la fila TOTAL de "Por factura"`)

  const facturas = filas.filter(r => r && r[0] && r[1] && r[1] !== 'TOTAL').map(r => ({
    numero: String(r[1]),
    fecha: String(r[0]),
    cliente: String(r[cCliente] || '').trim(),
    productos: [],
    costo_total: parseEuroNumber(r[cCosto]),
    venta_total: parseEuroNumber(r[cVenta]),
  }))

  return {
    tipo,
    label,
    fileName,
    facturas,
    totales: {
      ventas: parseEuroNumber(total[cVenta]) - parseEuroNumber(total[cImpuesto]),
      costo: parseEuroNumber(total[cCosto]),
      margen: parseEuroNumber(total[cUtilidad]),
      numFacturas: facturas.length,
    }
  }
}

function parseUtilidadExcel(arrayBuffer, fileName) {
  const wb = XLSX.read(arrayBuffer, { type: 'array', raw: true })
  const ws = wb.Sheets[wb.SheetNames[0]]
  const data = XLSX.utils.sheet_to_json(ws, { header: 1, defval: null, raw: true })

  // Detect report type from filename
  // XPlantel/Taxis = taxis, todo lo demás = tecnimax
  let tipo = 'tecnimax'
  let label = 'Tecnimax'
  const fnLower = fileName.toLowerCase()
  if (fnLower.includes('xplantel') || fnLower.includes('taxis')) {
    tipo = 'xplantel_taxis'; label = 'XPlantel Taxis'
  }

  if (wb.SheetNames.includes('Por factura')) return parseUtilidadNuevo(wb, tipo, label, fileName)
  if (String(data[0]?.[0] || '').startsWith('Reporte de utilidad ·')) {
    throw new Error(`${fileName}: este archivo no trae la hoja "Por factura". Baja el reporte completo`)
  }

  // Also try detecting by case of data rows (MAYUSCULAS = interno concept from ventas)
  // But for costos, the filename convention is more reliable

  // Parse facturas
  const facturas = []
  let i = 1 // skip header row
  while (i < data.length) {
    const row = data[i]
    if (!row) { i++; continue }

    const firstCell = String(row[0] || '').trim()

    // Summary rows at the end
    if (firstCell === 'Ventas:' || firstCell === 'Costo Total:' || firstCell === 'Margen:' || firstCell === '% Margen:') break

    // Skip empty/subtotal rows
    if (!firstCell || firstCell === 'NaN' || firstCell === 'nan' || firstCell === 'Número') { i++; continue }

    // Must be a factura number
    const numFactura = firstCell.replace('.0', '')
    if (!/^\d+$/.test(numFactura)) { i++; continue }

    const fecha = String(row[1] || '').trim()
    const cliente = String(row[2] || '').trim()

    // Collect all product lines for this factura
    const productos = []
    let j = i
    const currentNum = numFactura
    while (j < data.length) {
      const r = data[j]
      if (!r) { j++; continue }
      const rNum = String(r[0] || '').trim().replace('.0', '')

      // If it's the same factura number or empty (continuation)
      if (rNum === currentNum) {
        productos.push({
          nombre: String(r[3] || '').trim(),
          marca: String(r[4] || '').trim(),
          categoria: String(r[5] || '').trim(),
          cantidad: parseEuroNumber(r[6]),
          costo_unitario: parseEuroNumber(r[7]),
          costo_total: parseEuroNumber(r[8]),
          venta_total: parseEuroNumber(r[9]),
          descuento: parseEuroNumber(r[10]),
        })
        j++
      } else if (rNum === '' || rNum === 'NaN' || rNum === 'nan') {
        // Subtotal row or empty — check if it has totals in col 8
        const costoSub = parseEuroNumber(r[8])
        const ventaSub = parseEuroNumber(r[9])
        if (costoSub > 0 || ventaSub > 0) {
          // This is the subtotal row — skip it
        }
        j++
        // If next row is also empty/NaN, we've reached the end of this factura
        const next = data[j]
        if (!next || String(next[0] || '').trim() === '' || String(next[0] || '').trim() === 'NaN') {
          j++
          break
        }
        if (/^\d+$/.test(String(next[0] || '').trim().replace('.0', ''))) {
          break // next factura
        }
      } else {
        break // different factura
      }
    }

    const costoTotal = productos.reduce((s, p) => s + p.costo_total, 0)
    const ventaTotal = productos.reduce((s, p) => s + p.venta_total, 0)

    facturas.push({
      numero: numFactura,
      fecha,
      cliente,
      productos,
      costo_total: Math.round(costoTotal * 100) / 100,
      venta_total: Math.round(ventaTotal * 100) / 100,
    })

    i = j
  }

  // Get summary from last rows
  let resumenVentas = 0, resumenCosto = 0, resumenMargen = 0
  for (let r = data.length - 10; r < data.length; r++) {
    if (!data[r]) continue
    const label = String(data[r][0] || '').trim()
    const val = parseEuroNumber(data[r][1])
    if (label === 'Ventas:') resumenVentas = val
    if (label === 'Costo Total:') resumenCosto = val
    if (label === 'Margen:') resumenMargen = val
  }

  return {
    tipo,
    label,
    fileName,
    facturas,
    totales: {
      ventas: resumenVentas || facturas.reduce((s, f) => s + f.venta_total, 0),
      costo: resumenCosto || facturas.reduce((s, f) => s + f.costo_total, 0),
      margen: resumenMargen,
      numFacturas: facturas.length,
    }
  }
}

// ══════════════════════════════════════════════
// ── IMPORTAR CRÉDITOS TRUCHA
// Reporte "creditos-todos" de la cafetería: hoja Resumen con lo que cada empleado
// consumió al crédito. Se carga como partida CARGOS TRUCHA: DEBE la cuenta por cobrar
// de cada uno (110301-* empleados, 110202-* socios) y HABER Venta Cafetería en
// Tecnicentro. La planilla descuenta lo que diga TRUCHA en las 110301.
// Un nombre que no se reconoce queda sin cuenta, "pendiente de asignar".
// ══════════════════════════════════════════════

const TRUCHA_HABER = '410305-008'   // Venta Cafeteria
const TRUCHA_MAPA = 'trucha_cuentas' // nombre del reporte → cuenta que eligió el usuario
let truchaData = null

const truchaNorm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '')
  .toUpperCase().replace(/[^A-Z ]/g, ' ').replace(/\s+/g, ' ').trim()
const truchaCandidatas = () => cuentasDetalle.filter(c => /^110(301|202)-/.test(c.codigo))
const truchaLeerMapa = () => { try { return JSON.parse(localStorage.getItem(TRUCHA_MAPA) || '{}') } catch (e) { return {} } }
// Lo recordado: { c: código, cc: centro } (antes era solo el código)
const truchaRecordada = (nombre) => { const v = truchaLeerMapa()[truchaNorm(nombre)]; return typeof v === 'string' ? { c: v, cc: '' } : (v || null) }
// Las cuentas de resultados (4, 5, 6) llevan centro de costo; las de balance no
const truchaLlevaCentro = (codigo) => /^[456]/.test(String(codigo || ''))
const truchaCentroDefault = () => (empresas.find(e => e.nombre.toLowerCase() === 'tecnicentro')
  || empresas.find(e => e.nombre.toLowerCase().includes('tecni') && !e.nombre.toLowerCase().includes('yonker')))?.id || ''

// Por nombre: igual completo, o la cuenta con más palabras en común. Hacen falta tantas
// palabras como la más corta de las dos, hasta 3: "Omar alexander" (2) casa con "Omar
// Alexander Martinez Acosta", pero "Adonis fabricio posadas aguilar" no casa con "Adonis
// Francisco Posadas Trochez" (solo 2 de 3). Una letra de diferencia en una palabra larga
// cuenta igual (Kenneth / Keneth). Si dos cuentas empatan no se adivina: queda pendiente.
function truchaPalabraIgual(a, b) {
  if (a === b) return true
  if (a.length < 5 || b.length < 5 || Math.abs(a.length - b.length) > 1) return false
  let i = 0, j = 0, dif = 0
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i++; j++; continue }
    if (++dif > 1) return false
    if (a.length > b.length) i++; else if (b.length > a.length) j++; else { i++; j++ }
  }
  return dif + (a.length - i) + (b.length - j) <= 1
}

function truchaBuscarCuenta(nombre, cands) {
  const n = truchaNorm(nombre)
  const elegida = truchaRecordada(nombre)?.c
  if (elegida && cuentasDetalle.some(c => c.codigo === elegida)) return elegida
  const iguales = cands.filter(c => truchaNorm(c.nombre) === n)
  if (iguales.length === 1) return iguales[0].codigo
  const palabras = [...new Set(n.split(' ').filter(t => t.length > 1))]
  let mejor = 0, quienes = []
  for (const c of cands) {
    const suyas = [...new Set(truchaNorm(c.nombre).split(' ').filter(t => t.length > 1))]
    const p = palabras.filter(t => suyas.some(s => truchaPalabraIgual(t, s))).length
    if (p < Math.min(3, palabras.length, suyas.length)) continue
    if (p > mejor) { mejor = p; quienes = [c] } else if (p === mejor) quienes.push(c)
  }
  return mejor > 0 && quienes.length === 1 ? quienes[0].codigo : ''
}

window.initImportTrucha = async () => {
  truchaData = null
  document.getElementById('itr-step1').classList.remove('hidden')
  document.getElementById('itr-step2').classList.add('hidden')
  document.getElementById('itr-file').value = ''
  document.getElementById('itr-file-text').textContent = 'Selecciona el reporte creditos-todos (.xlsx)'
  if (!document.getElementById('itr-fecha').value) document.getElementById('itr-fecha').value = localDateStr(new Date())
  if (!cuentasDetalle.length) {
    const { data } = await sb.from('catalogo_cuentas').select('id,codigo,nombre,tipo').eq('es_detalle', true).order('codigo')
    cuentasDetalle = data || []
  }
}

// Dos reportes de la cafetería sirven:
//  · "créditos" (creditos-todos-…): hoja Resumen, Empleado + "Consumido al crédito".
//  · "ventas" (ventas-…): una fila por venta; se suman por "Cliente / empleado" las de
//    forma de pago Crédito. Efectivo y transferencia ya entraron a caja, y el "Consumo
//    de personal" no se le cobra al empleado: esos no van.
// Devuelve [{ nombre, monto }] o un texto de error.
function truchaLeerReporte(wb) {
  const hojas = wb.SheetNames.map(n => ({ n, rows: XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1, defval: null }) }))
  const encabezado = (rows, pred) => rows.findIndex(r => (r || []).some(c => pred(String(c || '').trim())))
  // Reporte de créditos
  for (const h of hojas.filter(h => /resumen/i.test(h.n)).concat(hojas)) {
    const i = encabezado(h.rows, c => c === 'Empleado')
    if (i < 0) continue
    const hdr = h.rows[i].map(c => String(c || '').trim())
    const cNom = hdr.indexOf('Empleado'), cMonto = hdr.findIndex(c => /consumido/i.test(c))
    if (cMonto < 0) continue
    const out = []
    for (const r of h.rows.slice(i + 1)) {
      const nombre = String(r?.[cNom] || '').trim()
      if (!nombre) continue
      if (/^total$/i.test(nombre)) break
      out.push({ nombre, monto: parseFloat(r[cMonto]) || 0 })
    }
    return { filas: out, tipo: 'créditos' }
  }
  // Reporte de ventas
  for (const h of hojas) {
    const i = encabezado(h.rows, c => /^cliente\s*\/\s*empleado$/i.test(c))
    if (i < 0) continue
    const hdr = h.rows[i].map(c => String(c || '').trim())
    const cNom = hdr.findIndex(c => /^cliente\s*\/\s*empleado$/i.test(c))
    const cPago = hdr.findIndex(c => /forma de pago/i.test(c))
    const cTotal = hdr.findIndex(c => /^total$/i.test(c))
    const cEstado = hdr.findIndex(c => /^estado$/i.test(c))
    const cFecha = hdr.findIndex(c => /^fecha$/i.test(c))
    const cAtendio = hdr.findIndex(c => /^atendi/i.test(c))
    const cLugar = hdr.findIndex(c => /^lugar$/i.test(c))
    const cVenta = hdr.findIndex(c => /^venta$/i.test(c))
    const cHora = hdr.findIndex(c => /^hora$/i.test(c))
    if (cPago < 0 || cTotal < 0) return 'El reporte de ventas no trae las columnas "Forma de pago" y "Total"'
    const por = new Map(); let fecha = ''; let sinNombre = 0; let personal = 0
    // Lo cobrado de contado: el efectivo que entrega cada quien atendió, y cada transferencia
    const efectivo = new Map(); const transferencias = []
    const celda = (r, c) => c >= 0 ? String(r[c] ?? '').trim() : ''
    for (const r of h.rows.slice(i + 1)) {
      if (!r || !String(r[cPago] || '').trim()) continue
      if (cEstado >= 0 && /anul/i.test(String(r[cEstado] || ''))) continue
      const pago = String(r[cPago]).trim()
      if (/consumo de personal/i.test(pago)) { personal += parseFloat(r[cTotal]) || 0; continue }
      if (/efectivo/i.test(pago)) {
        const k = celda(r, cAtendio) + '|' + celda(r, cLugar)
        const x = efectivo.get(k) || { atendio: celda(r, cAtendio) || '—', lugar: celda(r, cLugar), monto: 0 }
        x.monto += parseFloat(r[cTotal]) || 0; efectivo.set(k, x)
        continue
      }
      if (/transfer/i.test(pago)) {
        transferencias.push({ venta: celda(r, cVenta), hora: celda(r, cHora), atendio: celda(r, cAtendio), lugar: celda(r, cLugar),
          cliente: celda(r, cNom), monto: parseFloat(r[cTotal]) || 0 })
        continue
      }
      if (!/cr[eé]dito/i.test(pago)) continue
      const nombre = String(r[cNom] || '').trim()
      const monto = parseFloat(r[cTotal]) || 0
      if (!nombre) { sinNombre += monto; continue }
      const k = truchaNorm(nombre)
      const x = por.get(k) || { nombre, monto: 0 }
      x.monto += monto; por.set(k, x)
      if (cFecha >= 0 && String(r[cFecha] || '') > fecha) fecha = String(r[cFecha]).slice(0, 10)
    }
    return { filas: [...por.values()], tipo: 'ventas', fecha, sinNombre, personal,
      cobros: { efectivo: [...efectivo.values()].filter(x => x.monto > 0), transferencias: transferencias.filter(t => t.monto > 0) } }
  }
  return 'No se reconoce el reporte: debe ser el de créditos (hoja Resumen) o el de ventas (columna "Cliente / empleado")'
}

window.procesarImportTrucha = async (input) => {
  const file = input.files?.[0]
  if (!file) return
  try {
    const wb = XLSX.read(await file.arrayBuffer(), { type: 'array' })
    const rep = truchaLeerReporte(wb)
    if (typeof rep === 'string') { toast(rep, 'error'); return }
    // El nombre del archivo trae el rango: creditos-todos-2026-11-09-a-2026-11-09 → fecha final
    const mf = file.name.match(/(\d{4}-\d{2}-\d{2})(?:\D+(\d{4}-\d{2}-\d{2}))?/)
    if (mf) document.getElementById('itr-fecha').value = mf[2] || mf[1]
    else if (rep.fecha) document.getElementById('itr-fecha').value = rep.fecha
    if (!cuentasDetalle.length) await window.initImportTrucha()
    const cands = truchaCandidatas()
    const filas = []
    for (const r of rep.filas) {
      const monto = Math.round(r.monto * 100) / 100
      if (monto <= 0) continue
      const cuenta = truchaBuscarCuenta(r.nombre, cands)
      const centro = truchaLlevaCentro(cuenta) ? (truchaRecordada(r.nombre)?.cc || truchaCentroDefault()) : ''
      filas.push({ nombre: r.nombre, monto, cuenta, centro })
    }
    if (rep.sinNombre > 0) toast(`Hay L. ${rep.sinNombre.toFixed(2)} vendidos al crédito sin nombre de empleado: no se cargan`, 'error')
    if (!filas.length) { toast('El reporte no trae consumos al crédito', 'info'); return }
    truchaData = { filas, archivo: file.name, filtro: '', tipo: rep.tipo, personal: rep.personal || 0, cobros: rep.cobros || null }
    document.getElementById('itr-file-text').textContent = file.name
    renderImportTrucha()
  } catch (e) { console.error('[trucha]', e); toast('No se pudo leer el archivo: ' + e.message, 'error') }
}

const truchaEsc = (t) => String(t ?? '').replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]))
const truchaEtiqueta = (codigo) => { const c = cuentasDetalle.find(x => x.codigo === codigo); return c ? `${c.codigo} · ${c.nombre}` : '' }

// La cuenta se escribe y se filtra (código o nombre) contra todo el catálogo de
// detalle: además de las CxC de empleados y socios, sirve p. ej. para cargar a
// GA - Alimentación y transporte (610103-015) a quien no se le cobra.
function renderImportTrucha() {
  const fmt = (v) => (v || 0).toLocaleString('es-HN', { minimumFractionDigits: 2 })
  const f = truchaData.filas
  const total = f.reduce((a, x) => a + x.monto, 0)
  const pend = f.filter(x => !x.cuenta).length
  const centros = (sel) => empresas.map(e => `<option value="${e.id}" ${e.id === sel ? 'selected' : ''}>${truchaEsc(e.nombre)}</option>`).join('')
  document.getElementById('itr-tabla').innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:10px">
      <div style="font-size:13px">${f.length} empleado(s) · total <b>L. ${fmt(total)}</b>${pend ? ` · <span style="color:var(--amber)">${pend} sin cuenta: quedan pendientes de asignar en la partida</span>` : ''}</div>
      <input id="itr-filtro" placeholder="🔍 Filtrar empleado o cuenta…" value="${truchaEsc(truchaData.filtro)}" oninput="truchaFiltrar(this.value)" style="width:240px">
    </div>
    <datalist id="itr-ctas">${cuentasDetalle.map(c => `<option value="${truchaEsc(c.codigo + ' · ' + c.nombre)}"></option>`).join('')}</datalist>
    <div class="table-wrap"><table>
      <thead><tr><th>Empleado (reporte)</th><th style="text-align:right">Consumido</th><th>Cuenta</th><th>Centro</th></tr></thead>
      <tbody id="itr-filas">${f.map((x, i) => `<tr data-buscar="${truchaEsc(truchaNorm(x.nombre + ' ' + truchaEtiqueta(x.cuenta)))}">
        <td>${truchaEsc(x.nombre)}</td>
        <td style="text-align:right;font-family:var(--mono)">${fmt(x.monto)}</td>
        <td><input list="itr-ctas" value="${truchaEsc(truchaEtiqueta(x.cuenta))}" placeholder="⚠ Pendiente · escribí código o nombre"
          onfocus="this.select()" onchange="truchaElegirCuenta(${i}, this.value)" style="width:100%;${x.cuenta ? '' : 'border-color:var(--amber)'}"></td>
        <td>${truchaLlevaCentro(x.cuenta) ? `<select onchange="truchaElegirCentro(${i}, this.value)">${centros(x.centro)}</select>` : '<span style="color:var(--text3)">—</span>'}</td>
      </tr>`).join('')}</tbody>
    </table></div>
    ${truchaCobrosHTML(fmt)}
    ${truchaData.personal ? `<div style="font-size:12px;color:var(--text3);margin-top:8px">No se incluye el consumo de personal (L. ${fmt(truchaData.personal)}): no se le cobra al empleado.</div>` : ''}
    <div style="font-size:12px;color:var(--text3);margin-top:8px">HABER: ${TRUCHA_HABER} Venta Cafetería · Tecnicentro. En Cuenta escribí parte del código o del nombre y elegí de la lista (todo el catálogo); borrala para dejarla pendiente. Lo que elijas para un nombre se recuerda en esta computadora.</div>`
  window.truchaFiltrar(truchaData.filtro)
  document.getElementById('itr-step1').classList.add('hidden')
  document.getElementById('itr-step2').classList.remove('hidden')
}

window.truchaFiltrar = (q) => {
  if (truchaData) truchaData.filtro = q
  const t = truchaNorm(q)
  document.querySelectorAll('#itr-filas tr').forEach(tr => { tr.style.display = !t || tr.dataset.buscar.includes(t) ? '' : 'none' })
}

function truchaRecordar(x) {
  try {
    const mapa = truchaLeerMapa()
    if (x.cuenta) mapa[truchaNorm(x.nombre)] = { c: x.cuenta, cc: x.centro || '' }; else delete mapa[truchaNorm(x.nombre)]
    localStorage.setItem(TRUCHA_MAPA, JSON.stringify(mapa))
  } catch (e) { /* sin almacenamiento: vale solo para esta carga */ }
}

window.truchaElegirCuenta = (i, valor) => {
  const x = truchaData?.filas[i]
  if (!x) return
  const txt = String(valor || '').trim()
  const codigo = txt.split('·')[0].trim()
  const cta = codigo && cuentasDetalle.find(c => c.codigo === codigo)
  if (txt && !cta) { toast('Elegí una cuenta de la lista (código · nombre)', 'error'); renderImportTrucha(); return }
  x.cuenta = cta ? cta.codigo : ''
  x.centro = truchaLlevaCentro(x.cuenta) ? (x.centro || truchaCentroDefault()) : ''
  truchaRecordar(x)
  renderImportTrucha()
}

window.truchaElegirCentro = (i, cc) => {
  const x = truchaData?.filas[i]
  if (!x) return
  x.centro = cc
  truchaRecordar(x)
}

// Contado del reporte de ventas: va en la misma partida (DEBE Caja General por lo que
// entrega cada quien atendió; DEBE banco por cada transferencia, cuenta a elegir).
const TRUCHA_CAJA = '110102-001'
function truchaCobrosHTML(fmt) {
  const c = truchaData?.cobros
  if (!c || (!c.efectivo.length && !c.transferencias.length)) return ''
  const totE = c.efectivo.reduce((a, x) => a + x.monto, 0), totT = c.transferencias.reduce((a, x) => a + x.monto, 0)
  return `<div style="margin-top:14px;padding:10px 12px;border:1px solid var(--border);border-radius:var(--radius)">
      <div style="font-weight:600;font-size:13px;margin-bottom:6px">Contado del día · también va en la partida</div>
      <table style="font-size:12.5px"><thead><tr><th>Entrega</th><th>Lugar</th><th style="text-align:right">Efectivo</th></tr></thead><tbody>
        ${c.efectivo.map(x => `<tr><td>${truchaEsc(x.atendio)}</td><td>${truchaEsc(x.lugar)}</td><td style="text-align:right;font-family:var(--mono)">${fmt(x.monto)}</td></tr>`).join('')}
        <tr style="font-weight:600"><td colspan="2">Total efectivo → Caja General (${TRUCHA_CAJA})</td><td style="text-align:right;font-family:var(--mono)">${fmt(totE)}</td></tr>
      </tbody></table>
      ${c.transferencias.length ? `<div style="font-size:12.5px;margin-top:8px"><b>Transferencias (${fmt(totT)})</b> · en la partida quedan sin cuenta para elegir el banco:
        ${c.transferencias.map(t => `<div style="font-family:var(--mono);font-size:12px">venta #${truchaEsc(t.venta)} · ${truchaEsc(t.hora)} · ${truchaEsc(t.atendio)}${t.cliente ? ' · ' + truchaEsc(t.cliente) : ''} · L. ${fmt(t.monto)}</div>`).join('')}</div>` : ''}
    </div>`
}

window.cargarTruchaPartida = async () => {
  if (!truchaData?.filas?.length) { toast('Primero subí el reporte', 'error'); return }
  const fecha = document.getElementById('itr-fecha').value
  if (!fecha) { toast('Indicá la fecha', 'error'); return }
  const r2 = (v) => Math.round(v * 100) / 100
  const cob = truchaData.cobros || { efectivo: [], transferencias: [] }
  const total = r2(truchaData.filas.reduce((a, x) => a + x.monto, 0)
    + cob.efectivo.reduce((a, x) => a + x.monto, 0) + cob.transferencias.reduce((a, x) => a + x.monto, 0))
  // Avisar si ese día ya se cargó una partida igual (mismo total)
  const { data: previas } = await sb.from('partidas_contables').select('numero_partida,total')
    .eq('fecha_partida', fecha).ilike('descripcion', 'CARGOS TRUCHA%').neq('estado', 'anulada')
  const igual = (previas || []).find(p => Math.abs((+p.total || 0) - total) < 0.01)
  if (igual && !confirm(`Ya existe la partida #${igual.numero_partida} CARGOS TRUCHA del ${fecha} por L. ${total.toFixed(2)}.\n\n¿Cargarla de nuevo?`)) return

  const ccTecni = empresas.find(e => e.nombre.toLowerCase() === 'tecnicentro')
    || empresas.find(e => e.nombre.toLowerCase().includes('tecni') && !e.nombre.toLowerCase().includes('yonker'))
  const haber = cuentasDetalle.find(c => c.codigo === TRUCHA_HABER)

  editingPartidaId = null
  showView('partida-nueva', 'Nueva partida · Créditos Trucha')
  await new Promise(r => setTimeout(r, 300))
  document.getElementById('pn-fecha').value = fecha
  document.getElementById('pn-descripcion').value = 'CARGOS TRUCHA'
  document.getElementById('pn-origen').value = 'ingreso'
  document.getElementById('pn-documento').value = ''

  partidaLineas = []
  lineaCounter = 0
  for (const x of truchaData.filas) {
    const cta = x.cuenta ? cuentasDetalle.find(c => c.codigo === x.cuenta) : null
    lineaCounter++
    partidaLineas.push({ id: lineaCounter, cuenta_id: cta?.id || '', cuenta_codigo: cta?.codigo || '', cuenta_nombre: cta?.nombre || '',
      tipo: 'debito', monto: x.monto, centro_costo_id: cta && truchaLlevaCentro(cta.codigo) ? (x.centro || '') : '',
      descripcion: cta ? 'CARGOS TRUCHA' : `CARGOS TRUCHA · ${x.nombre.toUpperCase()} · PENDIENTE DE ASIGNAR CUENTA`,
      aplica_fiscal: false })
  }
  const caja = cuentasDetalle.find(c => c.codigo === TRUCHA_CAJA)
  for (const x of cob.efectivo) {
    lineaCounter++
    partidaLineas.push({ id: lineaCounter, cuenta_id: caja?.id || '', cuenta_codigo: TRUCHA_CAJA, cuenta_nombre: caja?.nombre || 'CAJA GENERAL MN',
      tipo: 'debito', monto: r2(x.monto), centro_costo_id: '',
      descripcion: `VENTAS CONTADO TRUCHA · EFECTIVO ${String(x.atendio).toUpperCase()}${x.lugar ? ' (' + x.lugar.toUpperCase() + ')' : ''}`, aplica_fiscal: false })
  }
  for (const t of cob.transferencias) {
    lineaCounter++
    partidaLineas.push({ id: lineaCounter, cuenta_id: '', cuenta_codigo: '', cuenta_nombre: '', tipo: 'debito', monto: r2(t.monto), centro_costo_id: '',
      descripcion: `VENTAS TRUCHA · TRANSFERENCIA VENTA #${t.venta} ${t.hora} · ${String(t.atendio).toUpperCase()} · ELEGIR BANCO`, aplica_fiscal: false })
  }
  lineaCounter++
  partidaLineas.push({ id: lineaCounter, cuenta_id: haber?.id || '', cuenta_codigo: TRUCHA_HABER, cuenta_nombre: haber?.nombre || 'Venta Cafeteria',
    tipo: 'credito', monto: total, centro_costo_id: ccTecni?.id || '', descripcion: 'CARGOS TRUCHA', aplica_fiscal: false })
  renderLineas()
  calcTotales()
  const pend = truchaData.filas.filter(x => !x.cuenta).length + cob.transferencias.length
  toast(pend ? `Partida cargada · ${pend} línea(s) pendientes de asignar cuenta` : 'Partida CARGOS TRUCHA cargada · revisá y guardá', pend ? 'info' : 'success')
}

function initImportCostos() {
  const ayer = new Date()
  ayer.setDate(ayer.getDate() - 1)
  document.getElementById('icu-fecha').value = localDateStr(ayer)

  const sel = document.getElementById('icu-centro')
  sel.innerHTML = '<option value="">— Seleccionar —</option>'
  empresas.forEach(e => {
    sel.innerHTML += `<option value="${e.id}">${e.nombre}</option>`
  })
  const tecni = empresas.find(e => e.nombre.toLowerCase().includes('tecni') && !e.nombre.toLowerCase().includes('yonker'))
  if (tecni) sel.value = tecni.id

  resetImportCostos()
  document.getElementById('icu-step1').classList.remove('hidden')
}

window.onImportCostosFiles = (input) => {
  icuFiles = Array.from(input.files || [])
  const list = document.getElementById('icu-file-list')
  if (!icuFiles.length) { list.innerHTML = ''; return }
  list.innerHTML = icuFiles.map(f => `
    <div class="imp-file-item">
      <span class="imp-file-icon">📊</span>
      <span class="imp-file-name">${f.name}</span>
      <span style="font-size:11px;color:var(--text3)">${(f.size/1024).toFixed(0)} KB</span>
    </div>`).join('')
  document.getElementById('icu-zone').classList.add('has-file')
  document.getElementById('btn-procesar-costos').disabled = false
}

window.resetImportCostos = () => {
  icuData = null
  icuFiles = []
  const fileInput = document.getElementById('icu-files')
  if (fileInput) fileInput.value = ''
  document.getElementById('icu-file-list').innerHTML = ''
  const zone = document.getElementById('icu-zone')
  if (zone) zone.classList.remove('has-file')
  const btn = document.getElementById('btn-procesar-costos')
  if (btn) btn.disabled = true
  ;['icu-step1','icu-step2','icu-step3'].forEach(id => {
    document.getElementById(id)?.classList.add('hidden')
  })
  document.getElementById('icu-step1')?.classList.remove('hidden')
}

window.procesarImportCostos = async () => {
  if (!icuFiles.length) { toast('Selecciona los reportes', 'error'); return }

  const btn = document.getElementById('btn-procesar-costos')
  btn.disabled = true
  btn.textContent = 'Procesando...'

  try {
    const reportes = []
    for (const file of icuFiles) {
      const arrayBuffer = await file.arrayBuffer()
      const parsed = parseUtilidadExcel(arrayBuffer, file.name)
      reportes.push(parsed)
    }

    icuData = reportes
    renderImportCostosResults()

  } catch (err) {
    toast('Error al procesar: ' + err.message, 'error')
    console.error(err)
  }

  btn.disabled = false
  btn.textContent = 'Procesar reportes →'
}

function renderImportCostosResults() {
  if (!icuData) return
  const fmt = (v) => (v || 0).toLocaleString('es-HN', { minimumFractionDigits: 2 })

  // Agrupar: Tecnimax (fiscal+interno sumados) y XPlantel Taxis
  const grupos = {}
  icuData.forEach(r => {
    const key = r.tipo === 'xplantel_taxis' ? 'XPlantel Taxis' : 'Tecnimax'
    if (!grupos[key]) grupos[key] = { label: key, ventas: 0, costo: 0, margen: 0, facturas: 0, archivos: [] }
    grupos[key].ventas += r.totales.ventas
    grupos[key].costo += r.totales.costo
    grupos[key].margen += r.totales.margen
    grupos[key].facturas += r.totales.numFacturas
    grupos[key].archivos.push(r.fileName)
  })
  const gruposArr = Object.values(grupos)

  const totalCosto = gruposArr.reduce((s, g) => s + g.costo, 0)
  const totalVentas = gruposArr.reduce((s, g) => s + g.ventas, 0)
  const totalFacturas = gruposArr.reduce((s, g) => s + g.facturas, 0)

  document.getElementById('icu-resumen').innerHTML = `
    <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:10px">
      <div class="stat-card"><div class="stat-num">${icuData.length}</div><div class="stat-label"><span class="stat-dot" style="background:var(--blue)"></span>Archivos</div></div>
      <div class="stat-card"><div class="stat-num">${totalFacturas}</div><div class="stat-label"><span class="stat-dot" style="background:var(--green)"></span>Facturas</div></div>
      <div class="stat-card"><div class="stat-num">L. ${fmt(totalVentas)}</div><div class="stat-label"><span class="stat-dot" style="background:var(--gold-bg)"></span>Ventas total</div></div>
      <div class="stat-card"><div class="stat-num">L. ${fmt(totalCosto)}</div><div class="stat-label"><span class="stat-dot" style="background:var(--red)"></span>Costo total</div></div>
    </div>`

  document.getElementById('icu-detalle').innerHTML = `
    <div style="font-size:12px;color:var(--text3);margin-bottom:8px;text-transform:uppercase;letter-spacing:1px;font-weight:500">Detalle por archivo</div>
    <div class="table-wrap" style="margin-bottom:16px">
      <table>
        <thead><tr>
          <th>Archivo</th><th>Grupo</th><th style="text-align:center">Facturas</th>
          <th style="text-align:right">Ventas</th><th style="text-align:right">Costo</th>
        </tr></thead>
        <tbody>${icuData.map(r => `
          <tr>
            <td style="font-size:11px">${r.fileName}</td>
            <td><span class="badge badge-blue" style="font-size:10px">${r.tipo === 'xplantel_taxis' ? 'Taxis' : 'Tecnimax'}</span></td>
            <td style="text-align:center;font-family:var(--mono)">${r.totales.numFacturas}</td>
            <td style="text-align:right;font-family:var(--mono);font-size:12px">${fmt(r.totales.ventas)}</td>
            <td style="text-align:right;font-family:var(--mono);font-size:12px">${fmt(r.totales.costo)}</td>
          </tr>`).join('')}
        </tbody>
      </table>
    </div>
    <div style="font-size:12px;color:var(--text3);margin-bottom:8px;text-transform:uppercase;letter-spacing:1px;font-weight:500">Partidas a generar (${gruposArr.length})</div>
    <div class="table-wrap">
      <table>
        <thead><tr>
          <th>Partida</th><th style="text-align:center">Facturas</th>
          <th style="text-align:right">Ventas</th><th style="text-align:right">Costo</th>
          <th style="text-align:right">Margen</th>
        </tr></thead>
        <tbody>${gruposArr.map(g => `
          <tr>
            <td style="font-weight:500">${g.label}</td>
            <td style="text-align:center;font-family:var(--mono)">${g.facturas}</td>
            <td style="text-align:right;font-family:var(--mono);font-size:12px">${fmt(g.ventas)}</td>
            <td style="text-align:right;font-family:var(--mono);font-size:12px;font-weight:500;color:var(--red)">${fmt(g.costo)}</td>
            <td style="text-align:right;font-family:var(--mono);font-size:12px;color:var(--green)">${fmt(g.ventas - g.costo)}</td>
          </tr>`).join('')}
        </tbody>
      </table>
    </div>
    <div style="margin-top:12px;padding:12px;border-radius:var(--radius);background:rgba(59,130,246,0.08);border-left:3px solid var(--blue);font-size:13px;color:var(--blue);line-height:1.5">
      ℹ️ Tecnimax fiscal + interno se suman en una sola partida.<br>
      Débito: <span class="mono">510101-001</span> COSTO DE ADQUISICION · Crédito: <span class="mono">110501-001</span> INVENTARIO
    </div>`

  document.getElementById('icu-step1').classList.add('hidden')
  document.getElementById('icu-step2').classList.remove('hidden')
}

window.guardarImportCostos = async () => {
  if (!icuData?.length) { toast('No hay datos procesados', 'error'); return }

  const fecha = document.getElementById('icu-fecha').value
  const centroCostoId = document.getElementById('icu-centro').value
  if (!fecha) { toast('Selecciona la fecha', 'error'); return }
  if (!centroCostoId) { toast('Selecciona el centro de costo', 'error'); return }

  const btn = document.getElementById('btn-guardar-costos')
  btn.disabled = true
  btn.textContent = 'Guardando...'

  if (!cuentasDetalle.length) {
    const { data } = await sb.from('catalogo_cuentas').select('id,codigo,nombre,tipo').eq('es_detalle', true).order('codigo')
    cuentasDetalle = data || []
  }
  const getCuenta = (codigo) => cuentasDetalle.find(c => c.codigo === codigo)
  const ctaCosto = getCuenta(COSTOS_CUENTAS.costo_venta.codigo)
  const ctaInventario = getCuenta(COSTOS_CUENTAS.inventario.codigo)

  // Calcular rango del mes como [inicio, inicioMesSiguiente) — robusto para meses de 28/30/31 días
  const [anio, mes] = fecha.split('-')
  const mesInicio = `${anio}-${mes}-01`
  const yNum = parseInt(anio, 10), mNum = parseInt(mes, 10)
  const mesSiguiente = mNum === 12 ? `${yNum + 1}-01-01` : `${yNum}-${String(mNum + 1).padStart(2, '0')}-01`

  // Agrupar reportes: Tecnimax (fiscal+interno) y XPlantel Taxis
  const grupos = {}
  icuData.forEach(r => {
    const key = r.tipo === 'xplantel_taxis' ? 'XPlantel Taxis' : 'Tecnimax'
    if (!grupos[key]) grupos[key] = { label: key, costo: 0, ventas: 0, facturas: 0 }
    grupos[key].costo += r.totales.costo
    grupos[key].ventas += r.totales.ventas
    grupos[key].facturas += r.totales.numFacturas
  })

  let creadas = 0
  let actualizadas = 0
  let errores = 0
  const log = []

  for (const [key, grupo] of Object.entries(grupos)) {
    if (grupo.costo <= 0) {
      log.push(`<span style="color:var(--text3)">⊘</span> ${grupo.label}: Costo = 0, omitido`)
      continue
    }

    const costoTotal = Math.round(grupo.costo * 100) / 100
    const descLinea = `${grupo.label} · ${grupo.facturas} facturas`

    // Buscar partida existente del mes (activa, no anulada). Toma la más reciente si hubiera varias.
    const searchPattern = `Costo de venta · ${grupo.label} %[IMP-COSTO]`
    const { data: existentes, error: errBusca } = await sb.from('partidas_contables')
      .select('id')
      .like('descripcion', searchPattern)
      .gte('fecha_partida', mesInicio)
      .lt('fecha_partida', mesSiguiente)
      .neq('estado', 'anulada')
      .order('fecha_partida', { ascending: false })
      .order('numero_partida', { ascending: false })
      .limit(1)
    if (errBusca) {
      errores++
      log.push(`<span style="color:var(--red)">✕</span> ${grupo.label}: no se pudo verificar si ya existe partida (${errBusca.message}). Omitido para no duplicar.`)
      continue
    }

    const partidaExistente = existentes?.[0]
    const descripcion = `Costo de venta · ${grupo.label} · ${fecha} [IMP-COSTO]`

    const lineas = [
      {
        cuenta_id: ctaCosto?.id || null,
        cuenta_codigo: COSTOS_CUENTAS.costo_venta.codigo,
        cuenta_nombre: COSTOS_CUENTAS.costo_venta.nombre,
        tipo: 'debito',
        monto: costoTotal,
        centro_costo_id: centroCostoId,
        descripcion: descLinea,
        numero_documento: null,
        aplica_fiscal: false,
      },
      {
        cuenta_id: ctaInventario?.id || null,
        cuenta_codigo: COSTOS_CUENTAS.inventario.codigo,
        cuenta_nombre: COSTOS_CUENTAS.inventario.nombre,
        tipo: 'credito',
        monto: costoTotal,
        centro_costo_id: centroCostoId,
        descripcion: descLinea,
        numero_documento: null,
        aplica_fiscal: false,
      }
    ]

    if (partidaExistente) {
      // ── ACTUALIZAR ──
      const partidaId = partidaExistente.id
      const { error: errU } = await sb.from('partidas_contables').update({
        total: costoTotal, descripcion, fecha_partida: fecha,
      }).eq('id', partidaId)

      if (errU) { errores++; log.push(`<span style="color:var(--red)">✕</span> ${grupo.label}: ${errU.message}`); continue }

      await sb.from('lineas_partida').delete().eq('partida_id', partidaId)
      const { error: errL } = await sb.from('lineas_partida').insert(lineas.map(l => ({ ...l, partida_id: partidaId })))
      if (errL) { errores++; log.push(`<span style="color:var(--red)">✕</span> ${grupo.label} líneas: ${errL.message}`); continue }

      actualizadas++
      log.push(`<span style="color:var(--blue)">↻</span> ${grupo.label} · ACTUALIZADA · L. ${costoTotal.toLocaleString('es-HN', {minimumFractionDigits:2})} · ${grupo.facturas} facturas`)

    } else {
      // ── CREAR ──
      const numPartidaImp = await window.siguienteNumeroPartida()
      const { data: partida, error: errP } = await sb.from('partidas_contables').insert({
        centro_costo_id: centroCostoId, generada_por: currentProfile.id,
        tipo_origen: 'compra', descripcion, fecha_partida: fecha,
        numero_partida: numPartidaImp,
        numero_documento: null, estado: 'aprobada', total: costoTotal,
      }).select().single()

      if (errP) { errores++; log.push(`<span style="color:var(--red)">✕</span> ${grupo.label}: ${errP.message}`); continue }

      const { error: errL } = await sb.from('lineas_partida').insert(lineas.map(l => ({ ...l, partida_id: partida.id })))
      if (errL) {
        errores++; log.push(`<span style="color:var(--red)">✕</span> ${grupo.label} líneas: ${errL.message}`)
        await sb.from('partidas_contables').delete().eq('id', partida.id)
        continue
      }

      creadas++
      log.push(`<span style="color:var(--green)">✓</span> ${grupo.label} · NUEVA · L. ${costoTotal.toLocaleString('es-HN', {minimumFractionDigits:2})} · ${grupo.facturas} facturas`)
    }
  }

  // Mostrar resultado
  document.getElementById('icu-step2').classList.add('hidden')
  document.getElementById('icu-step3').classList.remove('hidden')

  document.getElementById('icu-log').innerHTML = `
    <div style="margin-bottom:16px;padding:14px;border-radius:var(--radius);background:var(--bg3)">
      <div style="font-size:16px;font-weight:500;margin-bottom:8px">${creadas} creada(s) · ${actualizadas} actualizada(s)</div>
      ${errores ? `<div style="color:var(--red)">${errores} error(es)</div>` : ''}
    </div>
    <div style="font-size:11px;color:var(--text3);text-transform:uppercase;letter-spacing:1px;margin-bottom:8px;font-weight:500">Detalle</div>
    <div style="max-height:300px;overflow-y:auto;font-size:12px;line-height:2;font-family:var(--mono)">${log.join('<br>')}</div>`

  btn.disabled = false
  btn.textContent = 'Generar partidas de costo →'
  toast(`${creadas} creadas · ${actualizadas} actualizadas`, 'ok')
}

// ══════════════════════════════════════════════
// ── IMPORTAR ENTREGAS TAXIS
// ══════════════════════════════════════════════

let itxEntregasFile = null
let itxKmFile = null
let itxData = null // { entregas: [], km: [] }

// Tokeniza UN registro CSV respetando comillas y "" como comilla escapada.
function _csvTokenize(str) {
  const out = []; let cur = ''; let inQ = false
  for (let i = 0; i < str.length; i++) {
    const c = str[i]
    if (inQ) {
      if (c === '"') { if (str[i + 1] === '"') { cur += '"'; i++ } else inQ = false }
      else cur += c
    } else {
      if (c === '"') inQ = true
      else if (c === ',') { out.push(cur); cur = '' }
      else cur += c
    }
  }
  out.push(cur)
  return out
}

// Separa el texto en registros respetando saltos de línea dentro de comillas.
function _splitRecords(text) {
  const recs = []; let cur = ''; let inQ = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (c === '"') {
      if (inQ && text[i + 1] === '"') { cur += '""'; i++; continue }
      inQ = !inQ; cur += c
    } else if ((c === '\n' || c === '\r') && !inQ) {
      if (c === '\r' && text[i + 1] === '\n') i++
      if (cur.length) recs.push(cur); cur = ''
    } else cur += c
  }
  if (cur.length) recs.push(cur)
  return recs
}

// Devuelve array de objetos { 'Header': valor, ... }.
// Maneja el doble-encoding de Timar: si una fila colapsa a 1 campo que a su vez
// es un CSV completo (caso de las filas con Desglose JSON), lo vuelve a parsear.
function parseTaxiCSV(text) {
  if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1) // quitar BOM
  const recs = _splitRecords(text)
  if (!recs.length) return []
  const header = _csvTokenize(recs[0]).map(h => h.trim())
  const ncol = header.length
  const rows = []
  for (let i = 1; i < recs.length; i++) {
    let fields = _csvTokenize(recs[i])
    if (fields.length < ncol && fields[0] && fields[0].indexOf(',') > -1) {
      const reparsed = _csvTokenize(fields[0])
      if (reparsed.length >= ncol - 1) fields = reparsed
    }
    if (fields.length === 1 && !fields[0].trim()) continue // línea vacía
    const obj = {}
    header.forEach((h, idx) => { obj[h] = (fields[idx] !== undefined ? fields[idx] : '').trim() })
    rows.push(obj)
  }
  return rows
}

function parseCSVorXLSX(arrayBuffer, fileName) {
  const ext = fileName.toLowerCase().split('.').pop()
  if (ext === 'csv') {
    const text = new TextDecoder('utf-8').decode(new Uint8Array(arrayBuffer))
    return parseTaxiCSV(text)
  } else {
    const wb = XLSX.read(arrayBuffer, { type: 'array', raw: true, cellDates: false })
    return XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { raw: true, defval: '' })
  }
}

function parseMontoTaxi(val) {
  if (val == null || val === '') return 0
  if (typeof val === 'number') return val
  let s = String(val).trim().replace(/\s/g, '')
  if (s.includes(',') && !s.includes('.')) {
    s = s.replace(',', '.')
  }
  return parseFloat(s) || 0
}

function parseFechaTaxi(val) {
  if (!val) return null
  const s = String(val).trim()
  // If it's already yyyy-mm-dd, return directly
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.substring(0, 10)
  // DD/MM/YYYY or D/M/YYYY format
  const dmyMatch = s.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})/)
  if (dmyMatch) {
    const dd = dmyMatch[1].padStart(2, '0')
    const mm = dmyMatch[2].padStart(2, '0')
    const yyyy = dmyMatch[3]
    return `${yyyy}-${mm}-${dd}`
  }
  // If it's a number (Excel serial date)
  if (/^\d{4,5}(\.\d+)?$/.test(s)) {
    const serial = Math.floor(parseFloat(s))
    if (serial > 40000 && serial < 60000) {
      const base = new Date(1899, 11, 30)
      base.setDate(base.getDate() + serial)
      const yyyy = base.getFullYear()
      const mm = String(base.getMonth() + 1).padStart(2, '0')
      const dd = String(base.getDate()).padStart(2, '0')
      return `${yyyy}-${mm}-${dd}`
    }
  }
  return s.substring(0, 10) || null
}

function extractDesglose(json) {
  if (!json) return {}
  try {
    const d = typeof json === 'string' ? JSON.parse(json) : json
    return {
      tarifa_dia: d.tarifaDia || 0,
      saldo_deudor: d.saldoDeudor || 0,
    }
  } catch { return {} }
}

window.onTaxiFile = (input, tipo) => {
  const file = input.files?.[0]
  if (tipo === 'entregas') {
    itxEntregasFile = file
    document.getElementById('itx-entregas-info').innerHTML = file
      ? `<div class="imp-file-item"><span class="imp-file-icon">🚕</span><span class="imp-file-name">${file.name}</span><span style="font-size:11px;color:var(--text3)">${(file.size/1024).toFixed(0)} KB</span></div>` : ''
  } else {
    itxKmFile = file
    document.getElementById('itx-km-info').innerHTML = file
      ? `<div class="imp-file-item"><span class="imp-file-icon">📏</span><span class="imp-file-name">${file.name}</span><span style="font-size:11px;color:var(--text3)">${(file.size/1024).toFixed(0)} KB</span></div>` : ''
  }
  document.getElementById('btn-procesar-taxis').disabled = !(itxEntregasFile || itxKmFile)
}

window.resetImportTaxis = () => {
  itxEntregasFile = null
  itxKmFile = null
  itxData = null
  ;['itx-entregas','itx-km'].forEach(id => { const el = document.getElementById(id); if(el) el.value = '' })
  ;['itx-entregas-info','itx-km-info'].forEach(id => { const el = document.getElementById(id); if(el) el.innerHTML = '' })
  const btn = document.getElementById('btn-procesar-taxis')
  if (btn) btn.disabled = true
  ;['itx-step1','itx-step2','itx-step3'].forEach(id => document.getElementById(id)?.classList.add('hidden'))
  document.getElementById('itx-step1')?.classList.remove('hidden')
}

window.procesarImportTaxis = async () => {
  if (!itxEntregasFile && !itxKmFile) { toast('Seleccioná al menos un archivo (entregas o km)', 'error'); return }
  const btn = document.getElementById('btn-procesar-taxis')
  btn.disabled = true; btn.textContent = 'Procesando...'

  try {
    // Parse entregas (solo si se subió el archivo; puede importarse solo km)
    let entregas = []
    if (itxEntregasFile) {
    const entregasAB = await itxEntregasFile.arrayBuffer()
    const entregasRaw = parseCSVorXLSX(entregasAB, itxEntregasFile.name)

    entregas = entregasRaw.map(r => {
      const desg = extractDesglose(r['Desglose'] || r['desglose'])
      return {
        id: String(r['ID'] || '').trim().replace(/^"+|"+$/g, ''),
        unidad: String(r['Unidad'] || '').trim(),
        nombre_conductor: String(r['Nombre'] || '').trim(),
        identidad: String(r['Identidad'] || '').trim(),
        telefono: String(r['Telefono'] || r['Teléfono'] || '').trim(),
        monto: parseMontoTaxi(r['Monto']),
        banco: String(r['Banco'] || '').trim(),
        fecha_deposito: parseFechaTaxi(r['Fecha Depósito'] || r['Fecha Deposito']),
        fecha_envio: parseFechaTaxi(r['Fecha Envío'] || r['Fecha Envio']),
        hora_envio: String(r['Hora Envío'] || r['Hora Envio'] || '').trim(),
        estado: String(r['Estado'] || 'Programado').trim(),
        imagen_url: String(r['Imagen'] || '').trim() || null,
        tarifa_dia: desg.tarifa_dia || parseMontoTaxi(r['Tarifa']),
        monto_esperado: parseMontoTaxi(r['Monto Esperado']),
        saldo_deudor: desg.saldo_deudor || 0,
        motivo: String(r['Motivo'] || '').trim() || null,
        programado_por: String(r['Programado Por'] || '').trim() || null,
        adelanto: parseMontoTaxi(r['ADELANTO'] || r['Adelanto']),
        desglose: (() => {
          let d = r['Desglose'] || r['desglose'] || null
          if (d && typeof d === 'string') d = d.replace(/§/g, ',').replace(/""/g, '"')
          return d
        })(),
      }
    }).filter(e => e.id && e.unidad)

    // ── Guard de fecha: descartar filas sin fecha de depósito válida ──
    // (filas dañadas en la hoja origen: comilla suelta, fecha mal escrita, etc.)
    {
      const _fechaOK = e => /^\d{4}-\d{2}-\d{2}$/.test(e.fecha_deposito || '')
      const _omitidas = entregas.filter(e => !_fechaOK(e))
      if (_omitidas.length) {
        console.warn('[IMPORT TAXIS] Omitidas por fecha de depósito inválida:',
          _omitidas.map(e => ({ id: e.id, unidad: e.unidad, fecha: e.fecha_deposito, motivo: e.motivo })))
        toast(`${_omitidas.length} fila(s) omitida(s) por fecha de depósito inválida — revisa la hoja origen`, 'error')
      }
      const _validas = entregas.filter(_fechaOK)
      entregas.length = 0
      entregas.push(..._validas)
    }
    }  // fin del bloque "if (itxEntregasFile)"

    // Parse km if provided
    let km = []
    if (itxKmFile) {
      const kmAB = await itxKmFile.arrayBuffer()
      const kmRaw = parseCSVorXLSX(kmAB, itxKmFile.name)
      km = kmRaw.map(r => ({
        fecha: parseFechaTaxi(r['Fecha_procesado'] || r['Fecha'] || r['fecha']),
        unidad: String(r['Vehiculo'] || r['Unidad'] || r['unidad'] || '').trim(),
        km_recorridos: parseFloat(r['kilometraje'] || r['KmRecorridos'] || r['Km'] || 0) || 0,
      })).filter(k => k.fecha && k.unidad)
    }

    // Check for existing IDs in batches
    const ids = entregas.map(e => e.id).filter(Boolean)
    const existSet = new Set()
    for (let i = 0; i < ids.length; i += 500) {
      const batch = ids.slice(i, i + 500)
      const { data: existentes } = await sb.from('entregas_taxis')
        .select('id')
        .in('id', batch)
      ;(existentes || []).forEach(e => existSet.add(e.id))
    }
    const nuevas = entregas.filter(e => !existSet.has(e.id))
    const duplicadas = entregas.filter(e => existSet.has(e.id))

    itxData = { entregas, km, nuevas, duplicadas }
    renderImportTaxisResults()
  } catch (err) {
    toast('Error: ' + err.message, 'error')
    console.error(err)
  }
  btn.disabled = false; btn.textContent = 'Procesar →'
}

function renderImportTaxisResults() {
  if (!itxData) return
  const fmt = (v) => (v || 0).toLocaleString('es-HN', { minimumFractionDigits: 2 })
  const d = itxData

  // Resumen por banco (todas las entregas)
  const porBanco = {}
  d.entregas.forEach(e => {
    if (!porBanco[e.banco]) porBanco[e.banco] = { count: 0, total: 0 }
    porBanco[e.banco].count++
    porBanco[e.banco].total += e.monto
  })

  const totalMonto = d.entregas.reduce((s, e) => s + e.monto, 0)
  const unidades = new Set(d.entregas.map(e => e.unidad))

  document.getElementById('itx-resumen').innerHTML = `
    <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin-bottom:16px">
      <div class="stat-card"><div class="stat-num">${d.entregas.length}</div><div class="stat-label"><span class="stat-dot" style="background:var(--blue)"></span>Total entregas</div></div>
      <div class="stat-card"><div class="stat-num" style="color:var(--green)">${d.nuevas.length}</div><div class="stat-label"><span class="stat-dot" style="background:var(--green)"></span>Nuevas</div></div>
      <div class="stat-card"><div class="stat-num" style="color:var(--amber)">${d.duplicadas.length}</div><div class="stat-label"><span class="stat-dot" style="background:var(--amber)"></span>A actualizar</div></div>
      <div class="stat-card"><div class="stat-num">L. ${fmt(totalMonto)}</div><div class="stat-label"><span class="stat-dot" style="background:var(--gold-bg)"></span>Total</div></div>
    </div>
    ${d.km.length ? `<div style="padding:10px 14px;border-radius:var(--radius);margin-bottom:16px;background:rgba(59,130,246,0.08);border-left:3px solid var(--blue);font-size:13px;color:var(--blue)">📏 ${d.km.length} registros de Km diarios a importar</div>` : ''}
    <div class="table-wrap" style="max-height:300px;overflow-y:auto">
      <table>
        <thead><tr><th>Banco</th><th style="text-align:center">Entregas</th><th style="text-align:right">Total</th></tr></thead>
        <tbody>${Object.entries(porBanco).sort((a,b) => b[1].total - a[1].total).map(([banco, v]) => `
          <tr>
            <td>${banco}</td>
            <td style="text-align:center;font-family:var(--mono)">${v.count}</td>
            <td style="text-align:right;font-family:var(--mono);font-weight:500">L. ${fmt(v.total)}</td>
          </tr>`).join('')}
        </tbody>
        <tfoot><tr style="background:var(--bg3)">
          <td style="text-align:right;font-weight:500;color:var(--text3)">TOTAL</td>
          <td style="text-align:center;font-family:var(--mono);font-weight:500">${d.entregas.length}</td>
          <td style="text-align:right;font-family:var(--mono);font-weight:500;color:var(--gold)">L. ${fmt(totalMonto)}</td>
        </tr></tfoot>
      </table>
    </div>`

  document.getElementById('itx-step1').classList.add('hidden')
  document.getElementById('itx-step2').classList.remove('hidden')
}

window.guardarImportTaxis = async () => {
  if (!itxData?.entregas?.length && !itxData?.km?.length) { toast('No hay datos', 'error'); return }
  const btn = document.getElementById('btn-guardar-taxis')
  btn.disabled = true; btn.textContent = 'Verificando...'

  let entregasOk = 0, entregasErr = 0, kmOk = 0, kmErr = 0
  const log = []

  // ── 1. Detectar fechas únicas del CSV ──
  const fechasEntregas = new Set()
  itxData.entregas.forEach(e => {
    if (e.fecha_deposito) fechasEntregas.add(e.fecha_deposito)
  })
  const fechasArr = [...fechasEntregas].sort()

  // ── 2. Verificar si hay partidas generadas para esas fechas ──
  let partidasAfectadas = []
  if (fechasArr.length) {
    const { data: partidas } = await sb.from('partidas_contables')
      .select('id, fecha_partida, descripcion, estado')
      .like('descripcion', '%[IMP-TAXI]%')
      .in('fecha_partida', fechasArr)
    partidasAfectadas = partidas || []
  }

  // ── 3. Si hay partidas, advertir al usuario ──
  if (partidasAfectadas.length > 0) {
    const fechasConPartida = [...new Set(partidasAfectadas.map(p => p.fecha_partida))].sort()
    const detallePartidas = partidasAfectadas.map(p => `  #${p.id} · ${p.fecha_partida} · ${p.estado}`).join('\n')
    const confirmar = confirm(
      `⚠️ Se encontraron ${partidasAfectadas.length} partida(s) de taxis ya generadas para las fechas que estás cargando:\n\n${detallePartidas}\n\n` +
      `Al continuar:\n` +
      `• Se borrarán las entregas de estas fechas y se recargarán del CSV\n` +
      `• Las partidas afectadas pasarán a "borrador" para revisión\n\n` +
      `¿Continuar?`
    )
    if (!confirmar) {
      btn.disabled = false; btn.textContent = 'Guardar entregas →'
      return
    }
  }

  btn.textContent = 'Procesando entregas...'

  // ── 4. Borrar entregas existentes de las fechas del CSV ──
  if (fechasArr.length) {
    for (const fecha of fechasArr) {
      const { error: delErr } = await sb.from('entregas_taxis')
        .delete()
        .eq('fecha_deposito', fecha)
      if (delErr) {
        log.push(`<span style="color:var(--red)">✕</span> Error borrando entregas de ${fecha}: ${delErr.message}`)
      } else {
        log.push(`<span style="color:var(--blue)">↻</span> ${fecha}: entregas anteriores eliminadas`)
      }
    }
  }

  // ── 5. Insertar todas las entregas del CSV (insert, ya no upsert) ──
  // DEDUPE por id, quedándonos con la ÚLTIMA aparición: la hoja de Timar a veces
  // exporta la misma entrega dos veces (p. ej. cambió de estado y quedó la fila
  // vieja). Dos filas con el mismo id en un mismo upsert hacen fallar TODO el
  // lote en Postgres: "ON CONFLICT DO UPDATE command cannot affect row a second time".
  const _conteoIds = {}
  itxData.entregas.forEach(e => { _conteoIds[e.id] = (_conteoIds[e.id] || 0) + 1 })
  const _porId = new Map()
  itxData.entregas.forEach(e => _porId.set(e.id, e))  // la última pisa a la anterior
  const todas = [..._porId.values()]
  const _idsDup = Object.keys(_conteoIds).filter(k => _conteoIds[k] > 1)
  if (_idsDup.length > 0) {
    log.push(`<span style="color:var(--amber)">⚠</span> ${_idsDup.length} entrega(s) venían repetidas en el CSV (se usó la última versión): ${_idsDup.join(', ')}`)
  }
  for (let i = 0; i < todas.length; i += 50) {
    const batch = todas.slice(i, i + 50).map(e => ({
      id: e.id,
      unidad: e.unidad,
      nombre_conductor: e.nombre_conductor,
      identidad: e.identidad,
      telefono: e.telefono,
      monto: e.monto,
      banco: e.banco,
      fecha_deposito: e.fecha_deposito || null,
      fecha_envio: e.fecha_envio || null,
      hora_envio: e.hora_envio,
      estado: e.estado,
      imagen_url: e.imagen_url,
      tarifa_dia: e.tarifa_dia,
      monto_esperado: e.monto_esperado,
      saldo_deudor: e.saldo_deudor,
      motivo: e.motivo,
      programado_por: e.programado_por,
      adelanto: e.adelanto || null,
      desglose: e.desglose ? (typeof e.desglose === 'string' ? e.desglose : JSON.stringify(e.desglose)) : null,
    }))

    const { error } = await sb.from('entregas_taxis').upsert(batch, { onConflict: 'id' })
    if (error) {
      entregasErr += batch.length
      log.push(`<span style="color:var(--red)">✕</span> Lote ${Math.floor(i/50)+1}: ${error.message}`)
    } else {
      entregasOk += batch.length
    }
  }

  // ── 6. Marcar partidas afectadas como borrador para revisión ──
  if (partidasAfectadas.length > 0) {
    for (const p of partidasAfectadas) {
      const { error: updErr } = await sb.from('partidas_contables').update({
        estado: 'borrador',
        modificada_por: currentProfile.id,
        modificada_at: new Date().toISOString(),
        motivo_modificacion: 'Entregas recargadas desde CSV — revisar y regenerar partida',
      }).eq('id', p.id)
      if (updErr) {
        log.push(`<span style="color:var(--red)">✕</span> Error actualizando partida #${p.id}: ${updErr.message}`)
      } else {
        log.push(`<span style="color:var(--amber)">⚠</span> Partida #${p.id} (${p.fecha_partida}) → borrador (requiere revisión)`)
      }
    }
  }

  // ── 7. Km diarios: borrar por fechas del CSV y recargar ──
  if (itxData.km.length) {
    const fechasKm = new Set(itxData.km.map(k => k.fecha).filter(Boolean))
    for (const fecha of fechasKm) {
      await sb.from('km_diarios_taxis').delete().eq('fecha', fecha)
    }

    // DEDUPE por fecha+unidad (última aparición gana) — mismo motivo que las
    // entregas: claves repetidas en un mismo upsert tumban el lote completo.
    const _porClaveKm = new Map()
    itxData.km.forEach(k => _porClaveKm.set(`${k.fecha}|${k.unidad}`, k))
    const kmUnicos = [..._porClaveKm.values()]
    if (kmUnicos.length < itxData.km.length) {
      log.push(`<span style="color:var(--amber)">⚠</span> ${itxData.km.length - kmUnicos.length} registro(s) de km repetidos en el CSV (se usó la última versión)`)
    }

    for (let i = 0; i < kmUnicos.length; i += 100) {
      const batch = kmUnicos.slice(i, i + 100).map(k => ({
        fecha: k.fecha,
        unidad: k.unidad,
        km_recorridos: k.km_recorridos,
      }))

      const { error } = await sb.from('km_diarios_taxis').upsert(batch, { onConflict: 'fecha,unidad' })
      if (error) {
        kmErr += batch.length
        log.push(`<span style="color:var(--red)">✕</span> Km lote ${Math.floor(i/100)+1}: ${error.message}`)
      } else {
        kmOk += batch.length
      }
    }
  }

  // ── 8. Recalcular nuevas vs actualizadas para el resumen ──
  const nuevasCount = itxData.nuevas.length
  const actualizadasCount = itxData.duplicadas.length
  const borradasExtra = itxData.duplicadas.length > 0 ? ' (entregas anteriores reemplazadas)' : ''

  // Show results
  document.getElementById('itx-step2').classList.add('hidden')
  document.getElementById('itx-step3').classList.remove('hidden')

  document.getElementById('itx-log').innerHTML = `
    <div style="margin-bottom:16px;padding:14px;border-radius:var(--radius);background:var(--bg3)">
      <div style="font-size:16px;font-weight:500;margin-bottom:8px">${entregasOk} entregas cargadas${borradasExtra}</div>
      <div style="font-size:13px;color:var(--text3)">Fechas procesadas: ${fechasArr.join(', ')}</div>
      ${entregasErr ? `<div style="color:var(--red)">${entregasErr} errores en entregas</div>` : ''}
      ${kmOk ? `<div style="color:var(--blue);margin-top:4px">${kmOk} registros de Km importados</div>` : ''}
      ${kmErr ? `<div style="color:var(--red)">${kmErr} errores en Km</div>` : ''}
      ${partidasAfectadas.length ? `<div style="color:var(--amber);margin-top:4px">⚠ ${partidasAfectadas.length} partida(s) enviadas a revisión</div>` : ''}
    </div>
    ${log.length ? `<div style="font-size:12px;line-height:2;font-family:var(--mono);max-height:300px;overflow-y:auto">${log.join('<br>')}</div>` : ''}`

  btn.disabled = false; btn.textContent = 'Guardar entregas →'
  toast(`${entregasOk} entregas + ${kmOk} km importados`, 'ok')
}

// ══════════════════════════════════════════════
// ── PARTIDAS DE TAXIS (desde entregas importadas)
// ══════════════════════════════════════════════

const TAXI_CUENTAS = {
  ingreso:   { codigo: '410101-003', nombre: 'Ingresos por renta Taxis' },
}

// La cuenta contable de cada destino sale de `destinos_deposito`, no de un mapa
// fijo acá. Antes esta función terminaba en `return TAXI_CUENTAS.caja` como
// valor por defecto, así que un destino no reconocido se contabilizaba
// silenciosamente como Caja General. Ahora devuelve null y el llamador corta:
// es preferible que la partida del día no se genere a que se genere mal.
// Requiere window.cargarDestinos() previo (destinos.js).
function bancoToCuenta(banco) {
  const b = String(banco || '').trim()
  if (!b) return null
  const d = (window.DESTINOS || []).find(x => String(x.codigo).trim() === b)
  return d ? { codigo: d.cuenta_codigo, nombre: d.etiqueta } : null
}

// Cuenta contable de UNA entrega. Manda `destino_id`, que lo escribe la
// conciliación con la cuenta donde el banco dice que entró la plata. El campo
// `banco` es solo lo que el motorista creyó, y con varias cuentas del mismo
// banco no alcanza: todos eligen "BAC" sin saber en cuál cayó el depósito.
function entregaToCuenta(e) {
  const dest = window.DESTINOS || []
  if (e && e.destino_id) {
    const d = dest.find(x => x.id === e.destino_id)
    if (d) return { codigo: d.cuenta_codigo, nombre: d.etiqueta }
  }
  return bancoToCuenta(e && e.banco)
}

// ¿La entrega va a un banco? Las de caja no se concilian contra extracto, así
// que nunca van a tener destino_id y no deben bloquear nada.
function entregaEsBanco(e) {
  const d = (window.DESTINOS || []).find(x => String(x.codigo).trim() === String((e && e.banco) || '').trim())
  return !!d && d.tipo === 'banco'
}

let ptxData = null

function initPartidasTaxis() {
  const now = new Date()
  const primerDia = new Date(now.getFullYear(), now.getMonth(), 1)
  document.getElementById('ptx-desde').value = localDateStr(primerDia)
  document.getElementById('ptx-hasta').value = localDateStr(now)

  const sel = document.getElementById('ptx-centro')
  sel.innerHTML = '<option value="">— Seleccionar —</option>'
  empresas.forEach(e => {
    sel.innerHTML += `<option value="${e.id}">${e.nombre}</option>`
  })
  const taxis = empresas.find(e => e.nombre.toLowerCase().includes('taxi'))
  if (taxis) sel.value = taxis.id

  document.getElementById('ptx-resultado')?.classList.add('hidden')
  document.getElementById('ptx-log-card')?.classList.add('hidden')
}

window.consultarEntregasTaxis = async () => {
  const desde = document.getElementById('ptx-desde').value
  const hasta = document.getElementById('ptx-hasta').value
  if (!desde || !hasta) { toast('Selecciona el rango de fechas', 'error'); return }

  // El catálogo de destinos hace falta para saber qué entrega es bancaria y cuál
  // de caja. Sin él, la vista no podría marcar los días sin conciliar.
  try { await window.cargarDestinos(true) }
  catch (e) { toast('No se pudo leer el catálogo de destinos: ' + (e.message || e), 'error'); return }

  let data
  try {
    data = await _fetchAllPag(() => sb.from('entregas_taxis')
      .select('*')
      .gte('fecha_deposito', desde)
      .lte('fecha_deposito', hasta)
      .order('fecha_deposito')
      .order('id'))   // desempate único para paginar sin perder ni duplicar filas
  } catch (e) { toast('Error: ' + e.message, 'error'); return }
  if (!data?.length) { toast('No hay entregas en ese rango', 'info'); return }

  // ── Solo entra a la partida el ingreso confirmado ──
  // 'Rechazada': se revirtió el saldo del motorista, la plata NO entró.
  // 'Pendiente': aún no revisada en Revisión Taxis, no se contabiliza hasta aprobar.
  // Se conservan 'Aprobada' y cualquier estado legado de importaciones antiguas (ej. 'Programado').
  const _ESTADOS_EXCLUIR = new Set(['rechazada', 'pendiente'])
  data = data.filter(e => !_ESTADOS_EXCLUIR.has(String(e.estado || '').trim().toLowerCase()))
  if (!data.length) { toast('No hay entregas aprobadas en ese rango', 'info'); return }

  // Agrupar por fecha
  const porFecha = {}
  data.forEach(e => {
    const f = e.fecha_deposito
    if (!porFecha[f]) porFecha[f] = { fecha: f, entregas: [], porBanco: {} }
    porFecha[f].entregas.push(e)
    const banco = e.banco || 'Sin banco'
    if (!porFecha[f].porBanco[banco]) porFecha[f].porBanco[banco] = { count: 0, total: 0 }
    porFecha[f].porBanco[banco].count++
    porFecha[f].porBanco[banco].total += parseFloat(e.monto) || 0
  })

  // Verificar cuáles ya tienen partida (buscar por descripción)
  // Se excluyen las ANULADAS: una partida anulada no contabiliza nada, así que
  // su fecha debe quedar disponible para volver a generar. Antes no se filtraba
  // el estado, y una partida de taxis anulada (p.ej. generada con pocas entregas
  // y luego anulada para rehacerla completa) dejaba la fecha marcada como
  // "✓ Creada" y el generador la omitía: no se podía regenerar.
  const fechas = Object.keys(porFecha)
  const { data: existentes } = await sb.from('partidas_contables')
    .select('fecha_partida, descripcion, estado')
    .like('descripcion', '%[IMP-TAXI]%')
    .neq('estado', 'anulada')
    .in('fecha_partida', fechas)

  const fechasConPartida = new Set((existentes || []).map(e => e.fecha_partida))
  Object.values(porFecha).forEach(d => {
    d.tienePartida = fechasConPartida.has(d.fecha)
  })

  ptxData = Object.values(porFecha).sort((a, b) => a.fecha.localeCompare(b.fecha))

  renderPartidasTaxis()
}

function renderPartidasTaxis() {
  if (!ptxData) return
  // Sin el catálogo cargado, entregaEsBanco() no puede distinguir banco de caja
  // y marcaría todo como conciliable. Se carga al consultar (initPartidasTaxis).
  const fmt = (v) => (v || 0).toLocaleString('es-HN', { minimumFractionDigits: 2 })

  const totalEntregas = ptxData.reduce((s, d) => s + d.entregas.length, 0)
  const totalMonto = ptxData.reduce((s, d) => s + d.entregas.reduce((ss, e) => ss + (parseFloat(e.monto) || 0), 0), 0)
  const _esBanco = e => entregaEsBanco(e)
  const _sinConc = d => d.entregas.filter(e => (parseFloat(e.monto) || 0) > 0 && _esBanco(e) && !e.destino_id).length
  const diasNuevos = ptxData.filter(d => !d.tienePartida).length
  const diasExistentes = ptxData.filter(d => d.tienePartida).length
  const diasBloqueados = ptxData.filter(d => !d.tienePartida && _sinConc(d) > 0).length

  document.getElementById('ptx-resumen').innerHTML = `
    <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:10px">
      <div class="stat-card"><div class="stat-num">${ptxData.length}</div><div class="stat-label"><span class="stat-dot" style="background:var(--blue)"></span>Días</div></div>
      <div class="stat-card"><div class="stat-num">${totalEntregas}</div><div class="stat-label"><span class="stat-dot" style="background:var(--green)"></span>Entregas</div></div>
      <div class="stat-card"><div class="stat-num">L. ${fmt(totalMonto)}</div><div class="stat-label"><span class="stat-dot" style="background:var(--gold-bg)"></span>Total</div></div>
      <div class="stat-card"><div class="stat-num" style="color:var(--green)">${diasNuevos}</div><div class="stat-label"><span class="stat-dot" style="background:var(--green)"></span>Partidas nuevas</div></div>
    </div>`

  document.getElementById('ptx-detalle').innerHTML = `
    <div class="table-wrap" style="max-height:400px;overflow-y:auto">
      <table>
        <thead><tr>
          <th>Fecha</th><th style="text-align:center">Entregas</th>
          <th style="text-align:right">BAC</th><th style="text-align:right">Ficohsa</th>
          <th style="text-align:right">Cajas</th><th style="text-align:right">Total</th>
          <th>Estado</th>
        </tr></thead>
        <tbody>${ptxData.map(d => {
          const bac = (d.porBanco['BAC']?.total || 0) + (d.porBanco['BAC 2']?.total || 0)
          const ficohsa = d.porBanco['Ficohsa']?.total || 0
          const cajas = (d.porBanco['Caja Tecnimax']?.total || 0) + (d.porBanco['Caja Yonker']?.total || 0) + (d.porBanco['Caja Taxis']?.total || 0)
          const total = d.entregas.reduce((s, e) => s + (parseFloat(e.monto) || 0), 0)
          // Entregas bancarias sin destino_id = el día no se concilió. La
          // generación las bloquea, así que conviene verlo antes de intentarlo.
          const sinConc = d.entregas.filter(e => (parseFloat(e.monto) || 0) > 0 && entregaEsBanco(e) && !e.destino_id).length
          d._sinConciliar = sinConc
          return `<tr style="${d.tienePartida ? 'opacity:0.5' : ''}">
            <td class="mono" style="font-size:12px">${d.fecha}</td>
            <td style="text-align:center;font-family:var(--mono)">${d.entregas.length}</td>
            <td style="text-align:right;font-family:var(--mono);font-size:12px">${fmt(bac)}</td>
            <td style="text-align:right;font-family:var(--mono);font-size:12px">${fmt(ficohsa)}</td>
            <td style="text-align:right;font-family:var(--mono);font-size:12px">${fmt(cajas)}</td>
            <td style="text-align:right;font-family:var(--mono);font-size:12px;font-weight:500">${fmt(total)}</td>
            <td>${d.tienePartida
              ? '<span class="badge badge-green">✓ Creada</span>'
              : (sinConc ? `<span class="badge badge-red" title="${sinConc} entrega(s) bancaria(s) sin conciliar">⛔ Sin conciliar</span>`
                         : '<span class="badge badge-amber">Pendiente</span>')}</td>
          </tr>`
        }).join('')}
        </tbody>
      </table>
    </div>
    ${diasExistentes ? `<div style="margin-top:10px;font-size:12px;color:var(--text3)">Las fechas ya contabilizadas se omitirán.</div>` : ''}
    ${diasBloqueados ? `<div style="margin-top:10px;font-size:12px;color:var(--amber-fg,#f5c451)">⛔ ${diasBloqueados} día(s) no se pueden contabilizar todavía: tienen entregas bancarias sin conciliar. Sin la conciliación no se sabe en cuál cuenta del banco entró el depósito, y la partida quedaría en la cuenta equivocada. Conciliá esos días en <b>Conciliación Taxis</b>.</div>` : ''}`

  document.getElementById('ptx-resultado').classList.remove('hidden')
  document.getElementById('ptx-log-card').classList.add('hidden')
}

window.generarPartidasTaxis = async () => {
  const centroCostoId = document.getElementById('ptx-centro').value
  if (!centroCostoId) { toast('Selecciona el centro de costo', 'error'); return }
  if (!ptxData) return

  const diasNuevos = ptxData.filter(d => !d.tienePartida)
  if (!diasNuevos.length) { toast('No hay días nuevos para contabilizar', 'info'); return }

  const btn = document.getElementById('btn-generar-ptx')
  btn.disabled = true; btn.textContent = 'Generando...'

  if (!cuentasDetalle.length) {
    const { data } = await sb.from('catalogo_cuentas').select('id,codigo,nombre,tipo').eq('es_detalle', true).order('codigo')
    cuentasDetalle = data || []
  }
  const getCuenta = (codigo) => cuentasDetalle.find(c => c.codigo === codigo)

  // El catálogo de destinos se relee de la base, no se confía en el cache: si
  // alguien dio de alta una cuenta en otra pestaña, esta partida tiene que
  // verla. Sin esto bancoToCuenta() no resuelve nada.
  try {
    await window.cargarDestinos(true)
  } catch (e) {
    btn.disabled = false; btn.textContent = 'Generar partidas'
    toast('No se pudo leer el catálogo de destinos: ' + (e.message || e), 'error')
    return
  }

  let creadas = 0, errores = 0
  const log = []
  const fmt = (v) => (v || 0).toLocaleString('es-HN', { minimumFractionDigits: 2 })

  for (const dia of diasNuevos) {
    const total = dia.entregas.reduce((s, e) => s + (parseFloat(e.monto) || 0), 0)
    if (total <= 0) continue

    // ── Bloqueo: el día tiene que estar conciliado ──
    // Una entrega bancaria sin `destino_id` es una entrega que nunca se cruzó
    // contra el extracto, así que no se sabe en cuál de las cuentas del banco
    // entró. Contabilizarla por el `banco` que declaró el motorista la mandaría
    // a la cuenta principal aunque haya caído en otra, y el error es invisible:
    // el total del día cuadra igual. Mejor no generar la partida.
    const sinConciliar = dia.entregas.filter(e =>
      (parseFloat(e.monto) || 0) > 0 && entregaEsBanco(e) && !e.destino_id)
    if (sinConciliar.length) {
      errores++
      const montoSC = sinConciliar.reduce((s, e) => s + (parseFloat(e.monto) || 0), 0)
      log.push(`<span style="color:var(--red)">✕</span> ${dia.fecha}: ${sinConciliar.length} entrega(s) bancaria(s) por L. ${fmt(montoSC)} sin conciliar. Conciliá el día en Conciliación Taxis y volvé a generar.`)
      continue
    }

    // Agrupar por cuenta contable
    const porCuenta = {}
    let destinoDesconocido = null
    dia.entregas.forEach(e => {
      const monto = parseFloat(e.monto) || 0
      if (monto <= 0) return                   // entregas programadas en 0: no aportan nada
      const cuenta = entregaToCuenta(e)
      if (!cuenta) { destinoDesconocido = destinoDesconocido || (e.banco || '(vacío)'); return }
      const key = cuenta.codigo
      if (!porCuenta[key]) porCuenta[key] = { cuenta, total: 0, count: 0 }
      porCuenta[key].total += monto
      porCuenta[key].count++
    })

    // Un destino sin cuenta contable NO se manda a Caja General como antes. El
    // día se salta con el error a la vista: contabilizarlo mal es peor que no
    // contabilizarlo, porque el total general igual cuadra y nadie lo nota.
    if (destinoDesconocido) {
      errores++
      log.push(`<span style="color:var(--red)">✕</span> ${dia.fecha}: el destino "${destinoDesconocido}" no está en el catálogo. Agregalo en Destinos de depósito y volvé a generar.`)
      continue
    }

    const descripcion = `Entregas taxis · ${dia.fecha} · ${dia.entregas.length} unidades · L. ${fmt(total)} [IMP-TAXI]`

    // Si alguna entrega va a caja, la partida queda pendiente_caja para conteo de billetes
    const tocaCajaGeneral = Object.keys(porCuenta).some(c => c.startsWith('1101') && !c.startsWith('11010'))
      || Object.keys(porCuenta).some(c => c === '110102-001')
    const estadoPartida = tocaCajaGeneral ? 'pendiente_caja' : 'aprobada'

    // Crear partida
    const numPartidaImp = await window.siguienteNumeroPartida()
    const { data: partida, error: errP } = await sb.from('partidas_contables').insert({
      centro_costo_id: centroCostoId,
      generada_por: currentProfile.id,
      tipo_origen: 'entrega_taxi',
      descripcion,
      fecha_partida: dia.fecha,
      numero_partida: numPartidaImp,
      numero_documento: null,
      estado: estadoPartida,
      total: Math.round(total * 100) / 100,
    }).select().single()

    if (errP) {
      errores++
      log.push(`<span style="color:var(--red)">✕</span> ${dia.fecha}: ${errP.message}`)
      continue
    }

    // Crear líneas de débito por cada banco/cuenta
    const lineas = []
    for (const [codigo, data] of Object.entries(porCuenta)) {
      const ctaDB = getCuenta(codigo)
      // Cuentas de caja y bancos (activos) no llevan centro de costo
      lineas.push({
        partida_id: partida.id,
        cuenta_id: ctaDB?.id || null,
        cuenta_codigo: codigo,
        cuenta_nombre: data.cuenta.nombre,
        tipo: 'debito',
        monto: Math.round(data.total * 100) / 100,
        centro_costo_id: null,
        descripcion: `${data.count} entregas`,
        numero_documento: null,
        aplica_fiscal: false,
      })
    }

    // Línea de crédito: Ingresos por renta (esta sí lleva centro de costo)
    const ctaIngreso = getCuenta(TAXI_CUENTAS.ingreso.codigo)
    lineas.push({
      partida_id: partida.id,
      cuenta_id: ctaIngreso?.id || null,
      cuenta_codigo: TAXI_CUENTAS.ingreso.codigo,
      cuenta_nombre: TAXI_CUENTAS.ingreso.nombre,
      tipo: 'credito',
      monto: Math.round(total * 100) / 100,
      centro_costo_id: centroCostoId,
      descripcion: `${dia.entregas.length} unidades`,
      numero_documento: null,
      aplica_fiscal: false,
    })

    const { error: errL } = await sb.from('lineas_partida').insert(lineas)
    if (errL) {
      errores++
      log.push(`<span style="color:var(--red)">✕</span> ${dia.fecha} líneas: ${errL.message}`)
      await sb.from('partidas_contables').delete().eq('id', partida.id)
      continue
    }

    creadas++
    // Si hay una conciliación de taxis guardada para este día, cuadrarla ahora que existe la partida
    try { await sb.rpc('tx_recuadrar_dia', { p_fecha: dia.fecha }) } catch (e) { /* no crítico */ }
    const detalleBancos = Object.entries(porCuenta).map(([c, d]) => `${d.cuenta.nombre}: L.${fmt(d.total)}`).join(' · ')
    log.push(`<span style="color:var(--green)">✓</span> ${dia.fecha} · L. ${fmt(total)} · ${dia.entregas.length} entregas · ${detalleBancos}`)
  }

  document.getElementById('ptx-resultado').classList.add('hidden')
  document.getElementById('ptx-log-card').classList.remove('hidden')
  document.getElementById('ptx-log').innerHTML = `
    <div style="margin-bottom:16px;padding:14px;border-radius:var(--radius);background:var(--bg3)">
      <div style="font-size:16px;font-weight:500;margin-bottom:8px">${creadas} partida(s) creadas</div>
      ${errores ? `<div style="color:var(--red)">${errores} error(es)</div>` : ''}
    </div>
    <div style="max-height:400px;overflow-y:auto;font-size:12px;line-height:2;font-family:var(--mono)">${log.join('<br>')}</div>
    <div class="form-actions" style="margin-top:18px">
      <button class="btn btn-gold" onclick="initPartidasTaxis();document.getElementById('ptx-log-card').classList.add('hidden')">Consultar de nuevo</button>
      <button class="btn btn-ghost" onclick="showView('partidas','Partidas contables')">Ver partidas →</button>
    </div>`

  btn.disabled = false; btn.textContent = 'Generar partidas →'
  toast(`${creadas} partidas de taxis creadas`, 'ok')
}


// ══════════════════════════════════════════════
// ── MÓDULO VEHÍCULOS VIN
// ══════════════════════════════════════════════

let allVehiculos = []
let filteredVehiculos = []
let editingVinId = null
// ── Selección múltiple + asignación de ubicación/contenedor ──
let vinSel = new Set()
const VIN_UBIC_STD = ['Bodega USA', 'En tránsito marítimo', 'Trámites aduaneros', 'Grúa a TGU', 'Grúa a SPS', 'Llegado a plantel', 'Tránsito a puerto', 'Vendido']
function vinUbicList() {
  const s = new Set(VIN_UBIC_STD)
  allVehiculos.forEach(v => { if (v.ubicacion) s.add(v.ubicacion) })
  return [...s].sort()
}
// Si nv-ubicacion es un <select>, le agrega (sin borrar) las ubicaciones/contenedores que existan
function vinFillUbicSelect() {
  const el = document.getElementById('nv-ubicacion')
  if (!el || el.tagName !== 'SELECT') return
  const have = new Set(Array.from(el.options).map(o => o.value))
  vinUbicList().forEach(u => { if (u && !have.has(u)) el.add(new Option(u, u)) })
}

// ── Sufijo de VIN que NO se repite ──
// Por defecto los últimos 4 dígitos. Si otro vehículo activo termina igual, se alarga
// a 6 y luego a 8 hasta que sea único; si aun así choca, se usa el VIN completo.
// Evita que un gasto cargado como "VIN 1983" pueda pertenecer a dos vehículos.
function vinSufijoUnico(vin, lista, min = 4) {
  const v = String(vin || '')
  if (!v) return ''
  const arr = lista || []
  for (const n of [min, 6, 8]) {
    if (v.length <= n) break
    const suf = v.slice(-n)
    let coincidencias = 0
    for (const x of arr) if (String(x.vin || '').endsWith(suf)) coincidencias++
    if (coincidencias <= 1) return suf
  }
  return v
}

// ── Gastos adicionales de TODOS los VIN, de una sola vez ──────────────────
// verDetalleVin calcula esto vehículo por vehículo con 3 consultas cada uno.
// Para la columna de la lista serían ~500 consultas, así que acá se traen de un
// tirón las líneas que mencionan un VIN (son ~1,300 en toda la base) y el cruce
// se hace en memoria.
//
// Las reglas son LAS MISMAS que las del detalle, a propósito: si la columna y el
// detalle dijeran cosas distintas, la columna no serviría de nada.
//   · solo partidas aprobadas y solo líneas de débito
//   · una línea cuenta si SU descripción menciona el VIN, o si lo menciona la
//     descripción de su partida (ahí cuentan todas las líneas de esa partida)
//   · se deduplica por fecha + monto, igual que el detalle
//   · los sufijos compartidos entre dos vehículos se atribuyen con vinDeducir, y
//     los que quedan ambiguos no se le suman a ninguno
let vinGastosCache = null

async function vinCargarGastos(forzar = false) {
  if (vinGastosCache && !forzar) return vinGastosCache

  const [porLinea, partidasVin] = await Promise.all([
    _fetchAllPag(() => sb.from('lineas_partida')
      .select('id, partida_id, monto, descripcion, tipo, partida:partidas_contables!inner(id, fecha_partida, estado, descripcion)')
      .eq('tipo', 'debito').eq('partida.estado', 'aprobada').ilike('descripcion', '%VIN%').order('id')),
    _fetchAllPag(() => sb.from('partidas_contables')
      .select('id, fecha_partida, estado, descripcion')
      .eq('estado', 'aprobada').ilike('descripcion', '%VIN%').order('id')),
  ])

  // Las líneas de las partidas que mencionan el VIN en SU propia descripción:
  // ahí cuentan todas, diga lo que diga cada línea.
  let porPartida = []
  const pMap = {}
  for (const p of (partidasVin || [])) pMap[p.id] = p
  const ids = Object.keys(pMap)
  for (let i = 0; i < ids.length; i += 200) {
    const tanda = ids.slice(i, i + 200)
    const d = await _fetchAllPag(() => sb.from('lineas_partida')
      .select('id, partida_id, monto, descripcion, tipo')
      .eq('tipo', 'debito').in('partida_id', tanda).order('id'))
    for (const l of (d || [])) porPartida.push({ ...l, partida: pMap[l.partida_id] })
  }

  const todas = [...(porLinea || []), ...porPartida]
  for (const l of todas) l._texto = `${l.descripcion || ''} ${l.partida?.descripcion || ''}`

  const mapa = new Map()
  const ambiguas = []

  for (const v of (allVehiculos || [])) {
    const minSuf = vinSufijoUnico(v.vin, allVehiculos)
    const trailing = String(v.vin || '').match(/(\d+)$/)?.[1] || String(v.vin || '').slice(-4)
    const variantes = [...new Set([trailing, v.vin.slice(-6), v.vin.slice(-5), v.vin.slice(-4)]
      .filter(x => x && x.length >= minSuf.length))]
    // Mismo criterio que el ilike del detalle: "VIN 1234", "VIN_1234", "VIN  1234".
    const re = variantes.length ? new RegExp(`VIN[ _]{1,2}(?:${variantes.join('|')})`, 'i') : null

    const vistos = new Set()
    let total = 0, mo = 0, n = 0
    for (const l of todas) {
      const texto = l._texto
      if (!(re && re.test(texto)) && !texto.toUpperCase().includes(String(v.vin).toUpperCase())) continue
      const clave = `${l.partida?.fecha_partida}-${l.monto}`
      if (vistos.has(clave)) continue
      vistos.add(clave)
      const monto = parseFloat(l.monto) || 0
      total += monto; n++
      if (/mano\s*de\s*obra|mano\s*obra/i.test(texto)) mo += monto
    }
    mapa.set(v.id, { total: Math.round(total * 100) / 100, mo: Math.round(mo * 100) / 100, n, vistos })
  }

  // Sufijos cortos compartidos: se atribuyen con vinDeducir, igual que el detalle.
  for (const v of (allVehiculos || [])) {
    const minSuf = vinSufijoUnico(v.vin, allVehiculos)
    const cortos = [...new Set([v.vin.slice(-4), v.vin.slice(-5)])].filter(s => s.length < minSuf.length)
    if (!cortos.length) continue
    const reCorto = new RegExp(`\\bVIN[\\s_]*(${cortos.join('|')})\\b`, 'i')
    const g = mapa.get(v.id)
    for (const l of todas) {
      const m = l._texto.match(reCorto)
      if (!m) continue
      const clave = `${l.partida?.fecha_partida}-${l.monto}`
      if (g.vistos.has(clave)) continue
      const cand = (allVehiculos || []).filter(x => x.activo !== false && String(x.vin || '').endsWith(m[1]))
      const d = vinDeducir(l._texto, cand, l.partida?.fecha_partida)
      if (!d) { ambiguas.push(clave); continue }
      if (d.v.id !== v.id) continue
      g.vistos.add(clave)
      const monto = parseFloat(l.monto) || 0
      g.total = Math.round((g.total + monto) * 100) / 100
      g.n++
      if (/mano\s*de\s*obra|mano\s*obra/i.test(l._texto)) g.mo = Math.round((g.mo + monto) * 100) / 100
    }
  }

  for (const g of mapa.values()) delete g.vistos   // no hace falta guardarlo
  vinGastosCache = { mapa, ambiguas: ambiguas.length, cuando: Date.now() }
  return vinGastosCache
}

window.vinRecargarGastos = async () => {
  toast('Recalculando gastos…', 'info')
  await vinCargarGastos(true)
  filtrarVehiculos()
  toast('Gastos actualizados ✓', 'success')
}

// ── Deducir a qué vehículo se refiere un "VIN 1234" que comparten varios ──
// Cuando dos VIN terminan igual (ej. 3437), una descripción vieja o escrita a mano
// no dice de cuál es. Se decide, en este orden, y solo si queda UNO:
//   1) el propietario escrito en el texto ("... VIN 3437 (AUTOLOTE)")
//   2) el modelo (o la marca, si solo uno de los candidatos la tiene) en el texto
//   3) la fecha: un gasto anterior a la fecha de compra no puede ser de ese vehículo
// Devuelve { v, por } o null si sigue siendo ambiguo.
function vinDeducir(texto, cand, fecha) {
  const norm = s => ' ' + String(s || '').toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim() + ' '
  const T = norm(texto)
  const esta = w => { const n = norm(w); return n.trim().length >= 3 && T.includes(n) }
  let c = (cand || []).slice()
  const pasos = [
    ['propietario', v => esta(v.propietario)],
    ['modelo', v => esta(v.modelo) || (esta(v.marca) && c.filter(o => norm(o.marca) === norm(v.marca)).length === 1)],
    ['fecha de compra', v => !fecha || !v.fecha_compra || String(v.fecha_compra).slice(0, 10) <= String(fecha).slice(0, 10)],
  ]
  for (const [por, ok] of pasos) {
    const f = c.filter(ok)
    if (f.length === 1) return { v: f[0], por }
    if (f.length > 1) c = f
  }
  return null
}

// Reemplaza "VIN <num>" (con o sin ':' '#' '-') por "VIN <nuevo>" en un texto
function vinReemplazar(texto, num, nuevo) {
  return String(texto || '').replace(new RegExp(`\\bVIN(\\s*[:#-]?\\s*)${num}\\b`, 'gi'), (m, sep) => `VIN${sep}${nuevo}`)
}

// ── Enlace del vehículo: solo http/https, escapado para insertar en HTML ──
// Devuelve '' si la URL es inválida o usa un esquema peligroso (javascript:, data:, ...)
function vinUrlSegura(u) {
  const s = (u || '').trim()
  if (!s) return ''
  let p
  try { p = new URL(s) } catch (_) { return '' }
  if (p.protocol !== 'http:' && p.protocol !== 'https:') return ''
  return p.href.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

// Recuadro de totales y columna de costo: se aplica al cargar y al repintar, para
// que no alcancen a verse mientras llegan los datos.
function vinAplicarVisibilidadCostos () {
  const ver = window.vinVeCostos()
  const stats = document.getElementById('vin-stats')
  if (stats) stats.classList.toggle('hidden', !ver)
  for (const id of ['vin-th-costo', 'vin-th-gastos']) {
    const th = document.getElementById(id)
    if (th) th.style.display = ver ? '' : 'none'
  }
  return ver
}

async function loadVehiculos() {
  vinAplicarVisibilidadCostos()
  const tbody = document.getElementById('tbody-vehiculos')
  const _cols = window.vinVeCostos() ? 11 : 9
  if (tbody) tbody.innerHTML = `<tr><td colspan="${_cols}" style="text-align:center;padding:30px"><div class="spinner"></div></td></tr>`

  const { data, error } = await sb.from('vehiculos_vin')
    .select('*')
    .eq('activo', true)
    .order('fecha_compra', { ascending: false, nullsFirst: false })
    .order('vin')

  if (error) {
    if (tbody) tbody.innerHTML = `<tr><td colspan="${_cols}" style="text-align:center;color:var(--red);padding:30px">${error.message}</td></tr>`
    return
  }

  allVehiculos = data || []

  const propSelect = document.getElementById('vin-filtro-prop')
  if (propSelect) {
    // Conservar el propietario elegido al recargar (mismo criterio que el select de
    // ubicación). Sin esto, eliminar un vehículo reseteaba el filtro y había que
    // volver a buscar dónde se iba. Si el propietario ya no existe, cae a "Todos".
    const cur = propSelect.value
    const props = [...new Set(allVehiculos.map(v => v.propietario))].sort()
    propSelect.innerHTML = '<option value="">Todos los propietarios</option>' +
      props.map(p => `<option value="${p}">${p}</option>`).join('')
    propSelect.value = cur
  }

  // Filtro de ubicación: se llena con las ubicaciones/contenedores que existan en los datos
  const ubSelect = document.getElementById('vin-filtro-ubicacion')
  if (ubSelect && ubSelect.tagName === 'SELECT') {
    const cur = ubSelect.value
    const ubs = [...new Set(allVehiculos.map(v => v.ubicacion).filter(Boolean))].sort()
    ubSelect.innerHTML = '<option value="">Todas las ubicaciones</option>' +
      (allVehiculos.some(v => !v.ubicacion) ? '<option value="__NA__">Sin asignar</option>' : '') +
      ubs.map(u => `<option value="${u}">${u}</option>`).join('')
    ubSelect.value = cur
  }

  const fmtD = (v) => (v || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  const props = new Set(allVehiculos.map(v => v.propietario))
  const totalCosto = allVehiculos.reduce((s, v) => s + (parseFloat(v.costo_copart) || 0), 0)

  const elTotal = document.getElementById('vin-stat-total')
  const elProps = document.getElementById('vin-stat-props')
  const elCosto = document.getElementById('vin-stat-costo')
  if (elTotal) elTotal.textContent = allVehiculos.length
  if (elProps) elProps.textContent = props.size
  if (elCosto) elCosto.textContent = `$${fmtD(totalCosto)}`

  // Ubicacion chips
  const ubicacionCounts = {}
  allVehiculos.forEach(v => {
    const ub = v.ubicacion || 'Sin asignar'
    ubicacionCounts[ub] = (ubicacionCounts[ub] || 0) + 1
  })
  const chipColors = {
    'Tránsito a puerto': '#f59e0b',
    'Bodega USA': '#3b82f6',
    'En tránsito marítimo': '#06b6d4',
    'Trámites aduaneros': '#f97316',
    'Grúa a TGU': '#8b5cf6',
    'Grúa a SPS': '#a855f7',
    'Llegado a plantel': '#22c55e',
    'Vendido': '#6b7280',
    'Sin asignar': '#4b5563'
  }
  const chipsEl = document.getElementById('vin-ubicacion-chips')
  if (chipsEl) {
    chipsEl.innerHTML = Object.entries(ubicacionCounts)
      .sort((a, b) => b[1] - a[1])
      .map(([ub, count]) => {
        const color = chipColors[ub] || '#6b7280'
        return `<span onclick="document.getElementById('vin-filtro-ubicacion').value='${ub === 'Sin asignar' ? '__NA__' : ub}';filtrarVehiculos()" style="cursor:pointer;display:inline-flex;align-items:center;gap:6px;background:${color}22;border:1px solid ${color}44;color:${tcol(color,'fg')};border-radius:20px;padding:4px 12px;font-size:12px;font-weight:500">
          <span style="width:8px;height:8px;border-radius:50%;background:${tcol(color,'bg')}"></span>
          ${ub} <strong>${count}</strong>
        </span>`
      }).join('')
  }

  filtrarVehiculos()

  // Los gastos adicionales se calculan aparte y la tabla se vuelve a pintar
  // cuando están listos. Son ~1,300 líneas que cruzar contra 161 vehículos: no
  // vale la pena hacer esperar toda la lista por una sola columna.
  vinCargarGastos().then(() => filtrarVehiculos()).catch(e => {
    console.warn('gastos VIN:', e)
    toast('No se pudieron calcular los gastos adicionales: ' + e.message, 'error')
  })
}
window.loadVehiculos = loadVehiculos

window.filtrarVehiculos = () => {
  const term = (document.getElementById('vin-buscar')?.value || '').toLowerCase().trim()
  const propFilter = document.getElementById('vin-filtro-prop')?.value || ''
  const ubicacionFilter = document.getElementById('vin-filtro-ubicacion')?.value || ''

  filteredVehiculos = allVehiculos.filter(v => {
    if (propFilter && v.propietario !== propFilter) return false
    if (ubicacionFilter === '__NA__') { if (v.ubicacion) return false }
    else if (ubicacionFilter && (v.ubicacion || '') !== ubicacionFilter) return false
    if (term) {
      const searchable = `${v.vin} ${v.propietario} ${v.marca} ${v.modelo} ${v.anio} ${v.ubicacion || ''} ${v.notas || ''}`.toLowerCase()
      return searchable.includes(term)
    }
    return true
  })

  const elFiltrados = document.getElementById('vin-stat-filtrados')
  if (elFiltrados) elFiltrados.textContent = filteredVehiculos.length

  // El costo total sigue al filtro: suma solo lo que se está mostrando.
  // Sin filtros activos vuelve a ser el total de la flota.
  const hayFiltro = !!(term || propFilter || ubicacionFilter)
  const costoVisible = filteredVehiculos.reduce((s, v) => s + (parseFloat(v.costo_copart) || 0), 0)
  const elCostoV = document.getElementById('vin-stat-costo')
  const elCostoL = document.getElementById('vin-stat-costo-lbl')
  if (elCostoV) elCostoV.textContent = '$' + costoVisible.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  if (elCostoL) elCostoL.textContent = hayFiltro ? 'Costo mostrado' : 'Costo total'

  renderVehiculosTable()
}

function renderVehiculosTable() {
  const tbody = document.getElementById('tbody-vehiculos')
  if (!tbody) return

  // Totales y costo por vehículo: solo para quien puede verlos. Va antes del caso
  // "sin resultados" para que el recuadro tampoco asome con la tabla vacía.
  const _verCostos = vinAplicarVisibilidadCostos()

  if (!filteredVehiculos.length) {
    tbody.innerHTML = `<tr><td colspan="${_verCostos ? 10 : 9}" style="text-align:center;padding:40px;color:var(--text3)">No se encontraron vehículos</td></tr>`
    return
  }

  const fmtD = (v) => (v || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  const esSuperAdmin = currentProfile?.rol === 'super_admin'

  const ubicBadge = (ub) => {
    const colors = {
      'Tránsito a puerto': 'badge-amber',
      'Bodega USA': 'badge-blue',
      'En tránsito marítimo': 'badge-blue',
      'Trámites aduaneros': 'badge-amber',
      'Grúa a TGU': 'badge-purple',
      'Grúa a SPS': 'badge-purple',
      'Llegado a plantel': 'badge-on',
      'Vendido': 'badge-off'
    }
    if (!ub) return '<span style="color:var(--text3);font-size:11px">—</span>'
    const cls = colors[ub] || 'badge-off'
    return `<span class="badge ${cls}" style="font-size:10px;white-space:nowrap">${ub}</span>`
  }

  // Gastos adicionales ya calculados (vinCargarGastos). Si todavía no están,
  // la columna sale con un guion en vez de romper el render.
  const _g = (v) => vinGastosCache?.mapa?.get(v.id)?.total || 0

  tbody.innerHTML = filteredVehiculos.map(v => {
    const last4 = vinSufijoUnico(v.vin, allVehiculos)
    const fecha = v.fecha_compra ? new Date(v.fecha_compra + 'T12:00:00').toLocaleDateString('es-HN') : '—'
    const chk = esSuperAdmin ? `<input type="checkbox" ${vinSel.has(v.id) ? 'checked' : ''} onclick="event.stopPropagation();vinToggleSel('${v.id}',this.checked)" title="Seleccionar" style="margin-right:8px;vertical-align:middle;cursor:pointer;width:15px;height:15px">` : ''
    const _url = vinUrlSegura(v.enlace)
    const lnk = _url ? ` <a href="${_url}" target="_blank" rel="noopener noreferrer" onclick="event.stopPropagation()" title="Ver vehículo" style="text-decoration:none;font-size:13px">🔗</a>` : ''
    return `
    <tr style="cursor:pointer" onclick="verDetalleVin('${v.id}')">
      <td style="font-family:var(--mono);font-size:16px;font-weight:600;color:var(--gold);letter-spacing:1px">${chk}${last4}${lnk}</td>
      <td style="font-family:var(--mono);font-size:11px;color:var(--text3)">${v.vin}</td>
      <td><span class="badge badge-blue">${v.propietario}</span></td>
      <td>${v.marca}</td>
      <td>${v.modelo}</td>
      <td style="font-family:var(--mono)">${v.anio || '—'}</td>
      ${_verCostos ? `<td style="text-align:right;font-family:var(--mono);font-weight:500">$${fmtD(v.costo_copart)}</td>` : ''}
      ${_verCostos ? `<td style="text-align:right;font-family:var(--mono);font-weight:500;color:${_g(v) > 0 ? 'var(--red)' : 'var(--text3)'}">${_g(v) > 0 ? 'L. ' + fmtD(_g(v)) : '—'}</td>` : ''}
      <td style="font-size:12px;color:var(--text3)">${fecha}</td>
      <td>${ubicBadge(v.ubicacion)}</td>
      <td style="text-align:center" onclick="event.stopPropagation()">
        ${esSuperAdmin ? `
          <button onclick="editarVehiculo('${v.id}')" style="background:none;border:none;cursor:pointer;font-size:13px;padding:4px" title="Editar"><svg class=ico aria-hidden=true><use href=#i-edit></use></svg></button>
          <button onclick="eliminarVehiculo('${v.id}','${v.vin}')" style="background:none;border:none;cursor:pointer;font-size:13px;padding:4px" title="Eliminar"><svg class=ico aria-hidden=true><use href=#i-trash></use></svg></button>
        ` : '<span style="color:var(--text3);font-size:11px">—</span>'}
      </td>
    </tr>`
  }).join('')
  vinUpdateToolbar()
}

// ── Barra de asignación de ubicación/contenedor a varios vehículos a la vez ──
function vinEnsureToolbar() {
  const tbody = document.getElementById('tbody-vehiculos'); if (!tbody) return
  const table = tbody.closest('table'); if (!table || !table.parentNode) return
  if (document.getElementById('vin-bulk-bar')) return
  const bar = document.createElement('div')
  bar.id = 'vin-bulk-bar'
  bar.style.cssText = 'display:none;align-items:center;gap:10px;flex-wrap:wrap;margin:0 0 12px;padding:10px 14px;background:var(--bg2,#161b22);border:1px solid var(--gold,#c8a24a);border-radius:10px'
  bar.innerHTML = `
    <span style="font-weight:700;color:var(--gold,#c8a24a);white-space:nowrap">📦 <span id="vin-bulk-count">0</span> seleccionados</span>
    <input id="vin-bulk-ubic" list="vin-bulk-dl" placeholder="Ubicación / contenedor (ej: Contenedor 24)" autocomplete="off"
      style="flex:1;min-width:210px;padding:6px 10px;background:var(--bg,#0d1117);border:1px solid var(--border,#30363d);border-radius:6px;color:inherit;font-size:13px">
    <datalist id="vin-bulk-dl"></datalist>
    <button onclick="vinBulkAsignar()" style="background:var(--gold-bg,#c8a24a);color:#1a1a1a;font-weight:700;border:none;border-radius:6px;padding:6px 14px;cursor:pointer;white-space:nowrap"><svg class=ico aria-hidden=true><use href=#i-map-pin></use></svg> Asignar a seleccionados</button>
    <button onclick="vinBulkVendido()" style="background:none;border:1px solid var(--red,#f85149);color:var(--red,#f85149);border-radius:6px;padding:6px 12px;cursor:pointer;font-size:12px;font-weight:600;white-space:nowrap"><svg class=ico aria-hidden=true><use href=#i-tag></use></svg> Marcar Vendido</button>
    <button onclick="vinSelAllFiltered()" style="background:none;border:1px solid var(--border,#30363d);color:var(--text2,#adbac7);border-radius:6px;padding:6px 12px;cursor:pointer;font-size:12px;white-space:nowrap">Seleccionar todos (filtrados)</button>
    <button onclick="vinClearSel()" style="background:none;border:1px solid var(--border,#30363d);color:var(--text3,#768390);border-radius:6px;padding:6px 12px;cursor:pointer;font-size:12px">Limpiar</button>`
  table.parentNode.insertBefore(bar, table)
}
function vinUpdateToolbar() {
  vinEnsureToolbar()
  const bar = document.getElementById('vin-bulk-bar'); if (!bar) return
  const esSuper = currentProfile?.rol === 'super_admin'
  bar.style.display = (esSuper && filteredVehiculos.length) ? 'flex' : 'none'
  const cnt = document.getElementById('vin-bulk-count'); if (cnt) cnt.textContent = vinSel.size
  const dl = document.getElementById('vin-bulk-dl'); if (dl) dl.innerHTML = vinUbicList().map(u => `<option value="${u}">`).join('')
}
window.vinToggleSel = (id, checked) => { if (checked) vinSel.add(id); else vinSel.delete(id); const c = document.getElementById('vin-bulk-count'); if (c) c.textContent = vinSel.size }
window.vinSelAllFiltered = () => { filteredVehiculos.forEach(v => vinSel.add(v.id)); renderVehiculosTable() }
window.vinBulkVendido = () => { const inp = document.getElementById('vin-bulk-ubic'); if (inp) inp.value = 'Vendido'; vinBulkAsignar() }
window.vinClearSel = () => { vinSel.clear(); renderVehiculosTable() }
window.vinBulkAsignar = async () => {
  const inp = document.getElementById('vin-bulk-ubic')
  const ubic = (inp?.value || '').trim()
  if (!vinSel.size) { toast('No hay vehículos seleccionados', 'error'); return }
  if (!ubic) { toast('Escribí la ubicación / contenedor a asignar', 'error'); if (inp) inp.focus(); return }
  const ids = [...vinSel]
  if (!confirm(`¿Asignar "${ubic}" a ${ids.length} vehículo(s)?`)) return
  const { error } = await sb.from('vehiculos_vin').update({ ubicacion: ubic }).in('id', ids)
  if (error) { toast('Error: ' + error.message, 'error'); return }
  toast(`📍 ${ids.length} vehículo(s) → ${ubic}`, 'success')
  vinSel.clear()
  if (inp) inp.value = ''
  loadVehiculos()
}

window.openModalVin = () => {
  editingVinId = null
  document.getElementById('modal-vin-title').textContent = '🚗 Nuevo vehículo'
  document.getElementById('btn-guardar-vin').textContent = 'Guardar vehículo'
  ;['nv-vin','nv-propietario','nv-marca','nv-modelo','nv-anio','nv-costo','nv-fecha','nv-notas','nv-ubicacion','nv-enlace'].forEach(id => {
    const el = document.getElementById(id); if (el) el.value = ''
  })
  document.getElementById('nv-vin').disabled = false
  vinFillUbicSelect()
  document.getElementById('modal-vin-error').classList.add('hidden')
  document.getElementById('modal-vin').classList.add('open')
}

window.editarVehiculo = (id) => {
  const v = allVehiculos.find(x => x.id === id)
  if (!v) return
  editingVinId = id
  document.getElementById('modal-vin-title').textContent = '✏️ Editar vehículo'
  document.getElementById('btn-guardar-vin').textContent = 'Actualizar vehículo'
  document.getElementById('nv-vin').value = v.vin
  document.getElementById('nv-vin').disabled = true
  document.getElementById('nv-propietario').value = v.propietario
  document.getElementById('nv-marca').value = v.marca
  document.getElementById('nv-modelo').value = v.modelo
  document.getElementById('nv-anio').value = v.anio || ''
  document.getElementById('nv-costo').value = v.costo_copart || ''
  document.getElementById('nv-fecha').value = v.fecha_compra || ''
  document.getElementById('nv-notas').value = v.notas || ''
  document.getElementById('nv-enlace').value = v.enlace || ''
  vinFillUbicSelect()
  const _ubEl = document.getElementById('nv-ubicacion')
  if (_ubEl && _ubEl.tagName === 'SELECT' && v.ubicacion && !Array.from(_ubEl.options).some(o => o.value === v.ubicacion)) _ubEl.add(new Option(v.ubicacion, v.ubicacion))
  document.getElementById('nv-ubicacion').value = v.ubicacion || ''
  document.getElementById('modal-vin-error').classList.add('hidden')
  document.getElementById('modal-vin').classList.add('open')
}

window.guardarVehiculo = async () => {
  const vin = document.getElementById('nv-vin').value.trim().toUpperCase()
  const propietario = document.getElementById('nv-propietario').value.trim().toUpperCase()
  const marca = document.getElementById('nv-marca').value.trim().toUpperCase()
  const modelo = document.getElementById('nv-modelo').value.trim().toUpperCase()
  const anio = parseInt(document.getElementById('nv-anio').value) || null
  const costo = parseFloat(document.getElementById('nv-costo').value) || 0
  const fecha = document.getElementById('nv-fecha').value || null
  const notas = document.getElementById('nv-notas').value.trim()
  const ubicacion = document.getElementById('nv-ubicacion').value || null
  const enlace = document.getElementById('nv-enlace').value.trim()
  const err = document.getElementById('modal-vin-error')

  if (!vin) { showError(err, 'El VIN es obligatorio'); return }
  if (vin.length < 4) { showError(err, 'El VIN debe tener al menos 4 caracteres'); return }
  if (!propietario) { showError(err, 'El propietario es obligatorio'); return }
  if (enlace && !vinUrlSegura(enlace)) { showError(err, 'El enlace debe empezar con http:// o https://'); return }

  // Aviso de últimos 4 repetidos: las partidas identifican el vehículo con "VIN 1234".
  // Si otro vehículo ya termina igual, desde ahora hay que usar más dígitos y los
  // movimientos viejos "VIN 1234" dejan de ser de uno solo.
  if (!editingVinId) {
    const otros = (allVehiculos || []).filter(x => x.activo !== false && x.vin !== vin && String(x.vin || '').endsWith(vin.slice(-4)))
    if (otros.length) {
      const lista = [...otros, { vin, propietario, marca, modelo, anio }]
      const ok = confirm(`⚠ Otro vehículo ya termina en ${vin.slice(-4)}:\n\n` +
        otros.map(x => `• ${x.vin}  ${x.marca || ''} ${x.modelo || ''} ${x.anio || ''} (${x.propietario})`).join('\n') +
        `\n\nDesde ahora, en las partidas:\n` +
        lista.map(x => `• ${x.marca || ''} ${x.modelo || ''} (${x.propietario}) → VIN ${vinSufijoUnico(x.vin, lista)}`).join('\n') +
        `\n\nLos movimientos que ya dicen "VIN ${vin.slice(-4)}" se asignan solos si el texto dice el modelo o el propietario; ` +
        `los demás aparecen en el detalle del vehículo para asignarlos.\n\n¿Guardar el vehículo?`)
      if (!ok) return
    }
  }

  const btn = document.getElementById('btn-guardar-vin')
  btn.disabled = true; btn.innerHTML = '<span class="spinner"></span>'

  const payload = { vin, propietario, marca, modelo, anio, costo_copart: costo, fecha_compra: fecha, notas, ubicacion, enlace: enlace || null, activo: true }

  let error
  if (editingVinId) {
    const { error: e } = await sb.from('vehiculos_vin').update(payload).eq('id', editingVinId)
    error = e
  } else {
    const { error: e } = await sb.from('vehiculos_vin').insert(payload)
    error = e
  }

  btn.disabled = false
  btn.textContent = editingVinId ? 'Actualizar vehículo' : 'Guardar vehículo'

  if (error) {
    if (error.message.includes('duplicate') || error.message.includes('unique')) {
      showError(err, 'Ya existe un vehículo con este VIN')
    } else {
      showError(err, error.message)
    }
    return
  }

  closeModal('modal-vin')
  toast(editingVinId ? 'Vehículo actualizado ✓' : 'Vehículo registrado ✓', 'success')
  editingVinId = null
  vinCache = null
  loadVehiculos()
}

// Quién ve los costos de los vehículos: admin y super admin ('admin' viene aliasado
// como super_admin desde initSession). El resto ve la pantalla sin montos.
window.vinVeCostos = () => currentProfile?.rol === 'super_admin'

window.exportarVehiculosExcel = () => {
  if (!filteredVehiculos.length) { toast('No hay vehículos para exportar', 'error'); return }
  const rows = filteredVehiculos.map(v => ({
    'VIN': v.vin,
    'Propietario': v.propietario,
    'Marca': v.marca,
    'Modelo': v.modelo,
    'Año': v.anio || '',
    ...(window.vinVeCostos() ? {
      'Costo Copart (USD)': v.costo_copart || 0,
      'Gastos adicionales (L)': vinGastosCache?.mapa?.get(v.id)?.total || 0,
      'Mano de obra (L)': vinGastosCache?.mapa?.get(v.id)?.mo || 0,
      'Movimientos': vinGastosCache?.mapa?.get(v.id)?.n || 0,
    } : {}),
    'Fecha Compra': v.fecha_compra || '',
    'Ubicación': v.ubicacion || 'Sin asignar',
    'Notas': v.notas || ''
  }))
  const ws = window.XLSX.utils.json_to_sheet(rows)
  // Column widths
  ws['!cols'] = [
    { wch: 20 }, { wch: 18 }, { wch: 14 }, { wch: 14 }, { wch: 6 },
    { wch: 16 }, { wch: 20 }, { wch: 16 }, { wch: 12 }, { wch: 12 }, { wch: 22 }, { wch: 30 }
  ]
  const wb = window.XLSX.utils.book_new()
  window.XLSX.utils.book_append_sheet(wb, ws, 'Vehículos')
  const fecha = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Tegucigalpa' })
  window.XLSX.writeFile(wb, `Vehiculos_${fecha}.xlsx`)
  window.logDescarga?.('Vehículos (Excel)', `al ${fecha}`)
  toast(`${filteredVehiculos.length} vehículos exportados ✓`, 'success')
}

window.eliminarVehiculo = async (id, vin) => {
  if (!confirm(`¿Eliminar el vehículo VIN ${vin}?\n\nSe marcará como inactivo.`)) return
  const { error } = await sb.from('vehiculos_vin').update({ activo: false }).eq('id', id)
  if (error) { toast('Error: ' + error.message, 'error'); return }
  toast('Vehículo eliminado ✓', 'success')
  vinCache = null
  loadVehiculos()
}

// ── BUSCADOR DE VIN (Modal desde Partidas) ──
let vinCache = null

async function ensureVinCache() {
  if (vinCache) return
  const { data } = await sb.from('vehiculos_vin')
    .select('vin, propietario, marca, modelo, anio, costo_copart, fecha_compra')
    .eq('activo', true)
    .order('propietario')
  vinCache = data || []
}

window.abrirBuscarVin = async () => {
  document.getElementById('vin-search-input').value = ''
  document.getElementById('vin-search-results').innerHTML =
    '<div style="text-align:center;padding:30px;color:var(--text3);font-size:13px">Escribe al menos 2 caracteres para buscar</div>'
  document.getElementById('modal-buscar-vin').classList.add('open')
  await ensureVinCache()
  setTimeout(() => document.getElementById('vin-search-input').focus(), 200)
}

window.buscarVinLive = () => {
  const term = (document.getElementById('vin-search-input')?.value || '').trim().toUpperCase()
  const container = document.getElementById('vin-search-results')

  if (term.length < 2) {
    container.innerHTML = '<div style="text-align:center;padding:30px;color:var(--text3);font-size:13px">Escribe al menos 2 caracteres para buscar</div>'
    return
  }

  if (!vinCache) {
    container.innerHTML = '<div style="text-align:center;padding:20px;color:var(--text3)"><div class="spinner"></div></div>'
    ensureVinCache().then(() => buscarVinLive())
    return
  }

  const results = vinCache.filter(v => v.vin.includes(term) || v.propietario.includes(term))
  const fmtD = (v) => (v || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

  if (!results.length) {
    container.innerHTML = `<div style="text-align:center;padding:30px;color:var(--text3);font-size:13px">No se encontraron vehículos con "${term}"</div>`
    return
  }

  container.innerHTML = `
    <div style="font-size:11px;color:var(--text3);margin-bottom:8px;text-transform:uppercase;letter-spacing:1px">${results.length} resultado(s)</div>
    <table style="width:100%">
      <thead><tr>
        <th style="width:110px">Identificador</th>
        <th>VIN completo</th>
        <th>Propietario</th>
        <th>Vehículo</th>
        <th style="text-align:right">Costo</th>
      </tr></thead>
      <tbody>${results.map(v => {
        const last4 = vinSufijoUnico(v.vin, vinCache)
        // Aviso: si los últimos 4 los comparte otro vehículo, se usa un sufijo más largo
        const rep4 = (vinCache || []).filter(x => String(x.vin || '').endsWith(v.vin.slice(-4))).length > 1
        const avisoRep = rep4
          ? `<div style="font-size:9px;color:var(--amber);font-weight:400;letter-spacing:0;margin-top:2px;line-height:1.2">últimos 4 repetidos<br>se usan ${last4.length} dígitos</div>`
          : ''
        const vinHL = v.vin.replace(new RegExp(`(${term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'gi'),
          '<span style="background:rgba(250,204,21,0.3);border-radius:2px;padding:0 2px">$1</span>')
        return `<tr style="cursor:pointer" onclick="seleccionarVinResult('${v.propietario}','${v.vin}')">
          <td style="font-family:var(--mono);font-size:18px;font-weight:700;color:var(--gold);letter-spacing:1px;text-align:center">${last4}${avisoRep}</td>
          <td style="font-family:var(--mono);font-size:11px;color:var(--text2)">${vinHL}</td>
          <td><span class="badge badge-blue" style="font-size:12px">${v.propietario}</span></td>
          <td style="font-size:12px">${v.marca} ${v.modelo} ${v.anio || ''}</td>
          <td style="text-align:right;font-family:var(--mono);font-size:12px">$${fmtD(v.costo_copart)}</td>
        </tr>`
      }).join('')}</tbody>
    </table>`
}

window.seleccionarVinResult = (propietario, vin) => {
  const last4 = vinSufijoUnico(vin, vinCache)
  const descInput = document.getElementById('pn-descripcion')
  if (descInput) {
    const current = descInput.value
    if (current && !current.includes(last4)) {
      descInput.value = `${current} · VIN ${last4} (${propietario})`
    } else if (!current) {
      descInput.value = `Gasto VIN ${last4} (${propietario})`
    }
  }
  toast(`VIN ${last4} → ${propietario}`, 'success')
  closeModal('modal-buscar-vin')
}

// ── BUSCAR TAXI DESDE PARTIDA ──
let taxiCache = null

async function ensureTaxiCache() {
  if (taxiCache) return
  const { data } = await sb.from('unidades_taxis').select('*').eq('activo', true).order('registro')
  taxiCache = data || []
}

window.abrirBuscarTaxi = async () => {
  document.getElementById('taxi-search-input').value = ''
  document.getElementById('taxi-search-results').innerHTML =
    '<div style="text-align:center;padding:30px;color:var(--text3);font-size:13px">Escribe al menos 1 carácter para buscar</div>'
  document.getElementById('modal-buscar-taxi').classList.add('open')
  await ensureTaxiCache()
  setTimeout(() => document.getElementById('taxi-search-input').focus(), 200)
}

window.buscarTaxiLive = () => {
  const term = (document.getElementById('taxi-search-input')?.value || '').trim().toUpperCase()
  const container = document.getElementById('taxi-search-results')

  if (term.length < 1) {
    container.innerHTML = '<div style="text-align:center;padding:30px;color:var(--text3);font-size:13px">Escribe al menos 1 carácter para buscar</div>'
    return
  }

  if (!taxiCache) {
    container.innerHTML = '<div style="text-align:center;padding:20px;color:var(--text3)"><div class="spinner"></div></div>'
    ensureTaxiCache().then(() => buscarTaxiLive())
    return
  }

  const results = taxiCache.filter(u => {
    const searchable = `${u.registro} ${u.propietario || ''} ${u.motorista || ''} ${u.placa || ''} ${u.marca || ''} ${u.modalidad || ''}`.toUpperCase()
    return searchable.includes(term)
  })
  const fmtD = (v) => (v || 0).toLocaleString('es-HN', { minimumFractionDigits: 2 })

  if (!results.length) {
    container.innerHTML = `<div style="text-align:center;padding:30px;color:var(--text3);font-size:13px">No se encontraron unidades con "${term}"</div>`
    return
  }

  container.innerHTML = `
    <div style="font-size:11px;color:var(--text3);margin-bottom:8px;text-transform:uppercase;letter-spacing:1px">${results.length} resultado(s)</div>
    <table style="width:100%">
      <thead><tr>
        <th style="width:70px">Registro</th>
        <th>Modalidad</th>
        <th>Propietario</th>
        <th>Motorista</th>
        <th>Placa</th>
        <th>Vehículo</th>
        <th style="text-align:right">Saldo</th>
      </tr></thead>
      <tbody>${results.map(u => `
        <tr style="cursor:pointer" onclick="seleccionarTaxiResult(${u.registro},'${(u.propietario||'').replace(/'/g,"\\'")}','${(u.motorista||'').replace(/'/g,"\\'")}')">
          <td style="font-family:var(--mono);font-size:18px;font-weight:700;color:var(--gold);letter-spacing:1px;text-align:center">${u.registro}</td>
          <td><span class="badge ${u.modalidad === 'VIP' ? 'badge-blue' : u.modalidad === 'BUS' ? 'badge-green' : 'badge-amber'}">${u.modalidad}</span></td>
          <td>${u.propietario !== 'TAXIS' ? `<span class="badge badge-green">${u.propietario}</span>` : '<span style="color:var(--text3)">TAXIS</span>'}</td>
          <td style="font-size:12px">${u.motorista || '<span style="color:var(--text3)">—</span>'}</td>
          <td style="font-family:var(--mono);font-size:12px">${u.placa || '—'}</td>
          <td style="font-size:12px">${u.marca || ''} ${u.modelo || ''} ${u.anio || ''}</td>
          <td style="text-align:right;font-family:var(--mono);font-size:12px">${u.financiado && u.saldo_prestamo ? 'L. ' + fmtD(u.saldo_prestamo) : '<span style="color:var(--text3)">—</span>'}</td>
        </tr>`).join('')}</tbody>
    </table>`
}

window.seleccionarTaxiResult = (registro, propietario, motorista) => {
  const descInput = document.getElementById('pn-descripcion')
  if (descInput) {
    const current = descInput.value
    const info = `TAXI #${registro}${motorista ? ' (' + motorista + ')' : ''}`
    if (current && !current.includes(`#${registro}`)) {
      descInput.value = `${current} · ${info}`
    } else if (!current) {
      descInput.value = info
    }
  }
  toast(`Taxi #${registro} → ${motorista || propietario}`, 'success')
  closeModal('modal-buscar-taxi')
}

// ── DETALLE DE VEHÍCULO VIN (inversión total) ──

window.verDetalleVin = async (vinId) => {
  const v = allVehiculos.find(x => x.id === vinId)
  if (!v) return
  // Extract all trailing digits from VIN for search - try multiple lengths
  const trailingDigits = v.vin.match(/(\d+)$/)?.[1] || v.vin.slice(-4)
  // Sufijo mínimo que NO se comparte con otro vehículo. Si los últimos 4 están
  // repetidos, buscar por 4 dígitos traería los gastos del otro vehículo también,
  // así que las variantes cortas se descartan.
  const minSuf = vinSufijoUnico(v.vin, allVehiculos)
  const last4 = minSuf
  const largos = [trailingDigits, v.vin.slice(-6), v.vin.slice(-5), v.vin.slice(-4)]
  const searchVariants = [...new Set(largos.filter(x => x.length >= minSuf.length))]

  document.getElementById('modal-dv-title').textContent = `🚗 Detalle VIN ${last4} · ${v.marca} ${v.modelo} ${v.anio || ''}`
  document.getElementById('dv-info').innerHTML = `
    <div style="background:var(--bg3);border-radius:var(--radius);padding:14px;display:flex;gap:20px;flex-wrap:wrap">
      <div><span style="color:var(--text3);font-size:11px">VIN completo</span><div style="font-family:var(--mono);font-size:12px;letter-spacing:1px">${v.vin}</div></div>
      <div><span style="color:var(--text3);font-size:11px">Propietario</span><div><span class="badge badge-blue">${v.propietario}</span></div></div>
      <div><span style="color:var(--text3);font-size:11px">Vehículo</span><div>${v.marca} ${v.modelo} ${v.anio || ''}</div></div>
      ${window.vinVeCostos() ? `<div><span style="color:var(--text3);font-size:11px">Costo Copart</span><div style="font-family:var(--mono);font-weight:600;color:var(--gold)">$ ${(v.costo_copart || 0).toLocaleString('en-US',{minimumFractionDigits:2})}</div></div>
` : ''}
      <div><span style="color:var(--text3);font-size:11px">Ubicación</span><div>${v.ubicacion ? `<span class="badge ${({'Tránsito a puerto':'badge-amber','Bodega USA':'badge-blue','En tránsito marítimo':'badge-blue','Trámites aduaneros':'badge-amber','Grúa a TGU':'badge-purple','Grúa a SPS':'badge-purple','Llegado a plantel':'badge-on','Vendido':'badge-off'})[v.ubicacion] || 'badge-off'}">${v.ubicacion}</span>` : '<span style="color:var(--text3)">Sin asignar</span>'}</div></div>
      ${vinUrlSegura(v.enlace) ? `<div><span style="color:var(--text3);font-size:11px">Enlace</span><div><a href="${vinUrlSegura(v.enlace)}" target="_blank" rel="noopener noreferrer" style="color:var(--gold)">🔗 Ver vehículo</a></div></div>` : ''}
    </div>`
  document.getElementById('dv-resumen').innerHTML = ''
  document.getElementById('dv-contenido').innerHTML = '<div style="text-align:center;padding:20px"><div class="spinner"></div></div>'
  document.getElementById('modal-detalle-vin').classList.add('open')

  const fmtL = (val) => (val || 0).toLocaleString('es-HN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

  // Gastos del VIN: se toman de las líneas de partida (no de importaciones).
  // 1. Líneas de partida cuya descripción menciona el VIN con prefijo
  // Only search with proper VIN prefix to avoid false positives (e.g. 1180 matching 11800)
  const lineaFilters = searchVariants.flatMap(s => [
    `descripcion.ilike.%VIN ${s}%`,
    `descripcion.ilike.%VIN_${s}%`,
    `descripcion.ilike.%VIN  ${s}%`
  ])
  lineaFilters.push(`descripcion.ilike.%${v.vin}%`) // full VIN always safe
  const orFilter = [...new Set(lineaFilters)].join(',')

  const { data: lineasVin } = await sb.from('lineas_partida')
    .select('id, partida_id, monto, descripcion, tipo, partida:partidas_contables(id, fecha_partida, estado, descripcion)')
    .or(orFilter)

  // Also search partidas whose description mentions this VIN
  const { data: partidasVin } = await sb.from('partidas_contables')
    .select('id, fecha_partida, estado, descripcion')
    .or(orFilter)
    .eq('estado', 'aprobada')

  let lineasVinPadre = []
  if (partidasVin?.length) {
    const ids = partidasVin.map(p => p.id)
    const { data: lp } = await sb.from('lineas_partida')
      .select('id, monto, descripcion, tipo, partida_id')
      .in('partida_id', ids)
      .eq('tipo', 'debito')
    lineasVinPadre = (lp || []).map(l => {
      const p = partidasVin.find(pp => pp.id === l.partida_id)
      return { ...l, partida: p }
    })
  }

  // Filtrar solo partidas aprobadas y débitos (gastos) — merge both searches
  const allLineasVin = [...(lineasVin || []), ...(lineasVinPadre || [])]
  // Deduplicate by partida id + monto
  const seenIds = new Set()
  const gastosPartidas = allLineasVin.filter(l => {
    if (!l.partida?.estado || l.partida.estado !== 'aprobada') return false
    if (l.tipo !== 'debito') return false
    const key = `${l.partida.fecha_partida}-${l.monto}`
    if (seenIds.has(key)) return false
    seenIds.add(key)
    return true
  }).map(l => ({
    fecha: l.partida.fecha_partida,
    descripcion: l.descripcion || l.partida.descripcion,
    monto: parseFloat(l.monto) || 0,
    es_mano_obra: /mano\s*de\s*obra|mano\s*obra/i.test(l.descripcion || l.partida.descripcion || ''),
    fuente: 'partida'
  }))

  // 2b. Movimientos con un sufijo CORTO que comparte con otro vehículo (ej. "VIN 3437"
  // cuando dos VIN terminan en 3437). Antes se descartaban y los gastos viejos
  // desaparecían del detalle. Ahora se atribuyen con vinDeducir (propietario, modelo o
  // fecha en el texto); los que siguen siendo ambiguos se listan para asignarlos a mano.
  const cortos = [...new Set([v.vin.slice(-4), v.vin.slice(-5)])].filter(s => s.length < minSuf.length)
  const sinAsignar = []
  if (cortos.length) {
    const orCorto = cortos.flatMap(s => [`descripcion.ilike.%VIN ${s}%`, `descripcion.ilike.%VIN_${s}%`]).join(',')
    const [{ data: lc }, { data: pc }] = await Promise.all([
      sb.from('lineas_partida').select('id, partida_id, monto, descripcion, tipo, partida:partidas_contables(id, numero_partida, fecha_partida, estado, descripcion)').or(orCorto),
      sb.from('partidas_contables').select('id, numero_partida, fecha_partida, estado, descripcion').or(orCorto).eq('estado', 'aprobada'),
    ])
    let lpc = []
    if (pc?.length) {
      const { data } = await sb.from('lineas_partida').select('id, partida_id, monto, descripcion, tipo').in('partida_id', pc.map(p => p.id)).eq('tipo', 'debito')
      lpc = (data || []).map(l => ({ ...l, partida: pc.find(p => p.id === l.partida_id) }))
    }
    const reCorto = new RegExp(`\\bVIN[\\s_]*(${cortos.join('|')})\\b`, 'i')
    const vistos = new Set()
    for (const l of [...(lc || []), ...lpc]) {
      if (!l.partida || l.partida.estado !== 'aprobada' || l.tipo !== 'debito') continue
      const texto = `${l.descripcion || ''} ${l.partida.descripcion || ''}`
      const m = texto.match(reCorto)
      if (!m) continue   // el ilike trajo "VIN 34370…": no es este sufijo exacto
      const clave = `${l.partida.fecha_partida}-${l.monto}`
      if (seenIds.has(clave) || vistos.has(clave)) continue
      vistos.add(clave)
      const num = m[1]
      const cand = allVehiculos.filter(x => x.activo !== false && String(x.vin || '').endsWith(num))
      const d = vinDeducir(texto, cand, l.partida.fecha_partida)
      const mov = {
        fecha: l.partida.fecha_partida, descripcion: l.descripcion || l.partida.descripcion,
        monto: parseFloat(l.monto) || 0, fuente: 'partida',
        es_mano_obra: /mano\s*de\s*obra|mano\s*obra/i.test(texto),
      }
      if (d && d.v.id === v.id) { seenIds.add(clave); gastosPartidas.push({ ...mov, nota: `VIN ${num} compartido · asignado por ${d.por}` }) }
      else if (!d) sinAsignar.push({ ...mov, num, lineaId: l.id, partidaId: l.partida.id, partidaNum: l.partida.numero_partida })
    }
  }
  window._vinSinAsignar = { vinId: v.id, nuevo: minSuf, items: sinAsignar }

  // 3. Solo líneas de partida. Las importaciones (facturas_taxis) ya quedan
  // registradas como partida con la misma info; contar ambas duplicaba el total
  // (la grúa y el corte aparecían en Importación y otra vez en Partida, con la
  // partida en fecha distinta, por eso el dedup por fecha+monto no las cazaba).
  // Igual que en Unidades Taxis: la fuente de verdad es la partida.
  const todosGastos = [...gastosPartidas]

  // Ordenar por fecha
  todosGastos.sort((a, b) => (a.fecha || '').localeCompare(b.fecha || ''))

  const totalGastos = todosGastos.reduce((s, g) => s + g.monto, 0)
  const totalMO = todosGastos.filter(g => g.es_mano_obra).reduce((s, g) => s + g.monto, 0)
  const totalRepuestos = totalGastos - totalMO
  const costoCopartLps = (v.costo_copart || 0) * 25  // Aproximación, ajustar TC si necesario
  const inversionTotal = totalGastos + costoCopartLps

  // Resumen
  document.getElementById('dv-resumen').innerHTML = `
    <div style="display:grid;grid-template-columns:repeat(${window.vinVeCostos() ? 4 : 3},1fr);gap:12px">
      ${!window.vinVeCostos() ? '' : `<div class="stat-card"><div class="stat-num" style="color:var(--gold);font-size:16px">$ ${(v.costo_copart || 0).toLocaleString('en-US',{minimumFractionDigits:2})}</div><div class="stat-label">Costo Copart</div></div>`}
      <div class="stat-card"><div class="stat-num" style="color:var(--red);font-size:16px">L. ${fmtL(totalGastos)}</div><div class="stat-label">Gastos adicionales</div></div>
      <div class="stat-card"><div class="stat-num" style="color:var(--amber);font-size:16px">L. ${fmtL(totalMO)}</div><div class="stat-label">Mano de obra</div></div>
      <div class="stat-card"><div class="stat-num" style="color:var(--blue);font-size:16px">${todosGastos.length}</div><div class="stat-label">Movimientos</div></div>
    </div>`

  // Tabla de gastos
  document.getElementById('dv-contenido').innerHTML = (todosGastos.length ? `
    <div class="table-wrap">
      <div class="table-header"><span class="table-title">Historial de gastos</span></div>
      <table>
        <thead><tr><th>Fecha</th><th>Descripción</th><th>Tipo</th><th>Fuente</th><th style="text-align:right">Monto</th></tr></thead>
        <tbody>${todosGastos.map(g => `
          <tr>
            <td style="font-family:var(--mono);font-size:12px">${g.fecha || '—'}</td>
            <td style="font-size:12px;max-width:280px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${g.descripcion}">${g.descripcion}${g.nota ? `<div style="font-size:10px;color:var(--amber)">${g.nota}</div>` : ''}</td>
            <td>${g.es_mano_obra ? '<span class="badge badge-blue" style="font-size:10px">M.O.</span>' : '<span class="badge badge-amber" style="font-size:10px">Repuesto</span>'}</td>
            <td style="font-size:11px;color:var(--text3)">${g.fuente === 'factura' ? '📋 Importación' : '📝 Partida'}</td>
            <td style="text-align:right;font-family:var(--mono);color:var(--red)">L. ${fmtL(g.monto)}</td>
          </tr>`).join('')}
        </tbody>
        <tfoot>
          <tr style="background:var(--bg3)"><td colspan="4" style="text-align:right">Repuestos/materiales</td><td style="text-align:right;font-family:var(--mono)">L. ${fmtL(totalRepuestos)}</td></tr>
          <tr style="background:var(--bg3)"><td colspan="4" style="text-align:right">Mano de obra</td><td style="text-align:right;font-family:var(--mono)">L. ${fmtL(totalMO)}</td></tr>
          <tr style="background:var(--bg3);font-weight:600"><td colspan="4" style="text-align:right;color:var(--red)">Total gastos adicionales</td><td style="text-align:right;font-family:var(--mono);color:var(--red)">L. ${fmtL(totalGastos)}</td></tr>
        </tfoot>
      </table>
    </div>` : '<div style="text-align:center;padding:30px;color:var(--text3)">No se encontraron gastos registrados para este VIN</div>') + vinSinAsignarHTML()
}

// Movimientos con un "VIN 1234" compartido que no se pudieron atribuir: se listan en el
// detalle de cada vehículo candidato con un botón para asignarlos a este. Asignar
// reescribe la descripción con el sufijo único ("VIN 3437" → "VIN 343437"), así queda
// resuelto para siempre (reportes, auxiliar y este detalle).
function vinSinAsignarHTML() {
  const S = window._vinSinAsignar
  if (!S || !S.items.length) return ''
  const fmtL = (val) => (val || 0).toLocaleString('es-HN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  return `
    <div class="table-wrap" style="margin-top:14px;border-color:var(--amber)">
      <div class="table-header"><span class="table-title" style="color:var(--amber)">⚠ Movimientos con VIN compartido sin asignar (${S.items.length})</span></div>
      <div style="font-size:12px;color:var(--text2);padding:0 14px 8px">Dicen "VIN ${S.items[0].num}", pero otro vehículo termina igual y el texto no dice de cuál es. Si es de este vehículo, asignalo: la descripción pasa a "VIN ${S.nuevo}".</div>
      <table>
        <thead><tr><th>Fecha</th><th>Partida</th><th>Descripción</th><th style="text-align:right">Monto</th><th></th></tr></thead>
        <tbody>${S.items.map((g, i) => `<tr>
          <td style="font-family:var(--mono);font-size:12px">${g.fecha || '—'}</td>
          <td style="font-family:var(--mono);font-size:12px">${g.partidaNum ?? ''}</td>
          <td style="font-size:12px">${g.descripcion || ''}</td>
          <td style="text-align:right;font-family:var(--mono)">L. ${fmtL(g.monto)}</td>
          <td><button class="btn btn-gold" style="padding:4px 10px;font-size:11px" onclick="asignarVinMovimiento(${i})">Es de este vehículo</button></td>
        </tr>`).join('')}</tbody>
      </table>
    </div>`
}

window.asignarVinMovimiento = async (i) => {
  const S = window._vinSinAsignar
  const g = S?.items?.[i]
  if (!g) return
  if (!confirm(`¿Asignar este movimiento a este vehículo?\n\n${g.fecha} · L. ${g.monto}\n${g.descripcion}\n\nLa descripción cambia "VIN ${g.num}" → "VIN ${S.nuevo}".`)) return
  const re = new RegExp(`\\bVIN[\\s_]*${g.num}\\b`, 'i')
  const [{ data: lin }, { data: par }] = await Promise.all([
    sb.from('lineas_partida').select('id, descripcion').eq('id', g.lineaId).maybeSingle(),
    sb.from('partidas_contables').select('id, descripcion').eq('id', g.partidaId).maybeSingle(),
  ])
  let cambios = 0
  if (lin && re.test(lin.descripcion || '')) {
    const { error } = await sb.from('lineas_partida').update({ descripcion: vinReemplazar(lin.descripcion, g.num, S.nuevo) }).eq('id', lin.id)
    if (error) { toast('Error: ' + error.message, 'error'); return }
    cambios++
  }
  if (par && re.test(par.descripcion || '')) {
    const { error } = await sb.from('partidas_contables').update({ descripcion: vinReemplazar(par.descripcion, g.num, S.nuevo) }).eq('id', par.id)
    if (error) { toast('Error: ' + error.message, 'error'); return }
    cambios++
  }
  toast(cambios ? 'Movimiento asignado al vehículo' : 'No se encontró el texto a cambiar', cambios ? 'success' : 'error')
  window.logActividad?.('vin_asignar', 'vehiculos', `${g.fecha} L.${g.monto}: VIN ${g.num} → VIN ${S.nuevo}`)
  window.verDetalleVin(S.vinId)
}

// ══════════════════════════════════════════════
// ── MÓDULO UNIDADES TAXIS
// ══════════════════════════════════════════════

let allUnidades = []
let filteredUnidades = []
let ocultasPorEstado = 0
let editingUnidadId = null

async function loadUnidadesTaxis() {
  const tbody = document.getElementById('tbody-unidades-taxis')
  if (tbody) tbody.innerHTML = '<tr><td colspan="9" style="text-align:center;padding:30px"><div class="spinner"></div></td></tr>'

  // Se bajan TAMBIÉN las dadas de baja. Sin esto quedan invisibles y su número
  // no se puede volver a dar de alta: el alta choca con el único de registro y
  // el mensaje "ya existe" no se entiende porque la unidad no aparece en ningún
  // lado. El filtro de estado arranca en "Activas", así que la pantalla se ve
  // igual que siempre mientras nadie lo cambie.
  const { data, error } = await sb.from('unidades_taxis').select('*').order('registro')
  if (error) {
    if (tbody) tbody.innerHTML = `<tr><td colspan="9" style="text-align:center;color:var(--red);padding:30px">${error.message}</td></tr>`
    return
  }
  allUnidades = data || []

  // Poblar filtro propietarios
  const propSelect = document.getElementById('ut-filtro-prop')
  if (propSelect) {
    const props = [...new Set(allUnidades.map(u => u.propietario))].sort()
    propSelect.innerHTML = '<option value="">Todos los propietarios</option>' + props.map(p => `<option value="${p}">${p}</option>`).join('')
  }
  _poblarAseguradoras()

  // Stats: solo las ACTIVAS. Las tarjetas son el inventario en operación, no el
  // histórico, y los números tienen que seguir dando lo mismo que antes.
  const activas = allUnidades.filter(u => u.activo)
  const taxis = activas.filter(u => u.modalidad === 'TAXI').length
  const vips = activas.filter(u => u.modalidad === 'VIP').length
  const fins = activas.filter(u => u.financiado).length
  const socios = activas.filter(u => u.propietario !== 'TAXIS').length
  const el = (id, v) => { const e = document.getElementById(id); if (e) e.textContent = v }
  el('ut-stat-total', activas.length)
  el('ut-stat-taxi', taxis)
  el('ut-stat-vip', vips)
  el('ut-stat-fin', fins)
  el('ut-stat-socios', socios)

  filtrarUnidades()
}
window.loadUnidadesTaxis = loadUnidadesTaxis

// Aseguradoras: el filtro va en el título de la columna y la lista del modal
// sugiere los nombres ya usados, para no escribir la misma con otra ortografía.
function _poblarAseguradoras() {
  const nombres = [...new Set(allUnidades.map(u => (u.aseguradora || '').trim()).filter(Boolean))].sort()
  const sel = document.getElementById('ut-filtro-aseg')
  if (sel) {
    const prev = sel.value
    const esc = (t) => String(t).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')
    sel.innerHTML = '<option value="">Aseguradora ▾</option><option value="__sin__">— Sin aseguradora</option>' +
      nombres.map(n => `<option value="${esc(n)}">${esc(n)}</option>`).join('')
    if ([...sel.options].some(o => o.value === prev)) sel.value = prev
  }
  const dl = document.getElementById('nut-aseguradoras-list')
  if (dl) dl.innerHTML = nombres.map(n => `<option value="${n.replace(/"/g, '&quot;')}">`).join('')
}

// Clic en la celda de aseguradora (solo Super Admin): cambiarla sin abrir el modal.
window.editarAseguradoraUnidad = async (id) => {
  const u = allUnidades.find(x => x.id === id)
  if (!u) return
  const nuevo = prompt(`Aseguradora de la unidad #${u.registro}\n(dejar vacío para quitarla)`, u.aseguradora || '')
  if (nuevo === null) return
  const valor = nuevo.trim().toUpperCase() || null
  const { error } = await sb.from('unidades_taxis').update({ aseguradora: valor }).eq('id', id)
  if (error) { toast('Error: ' + error.message, 'error'); return }
  u.aseguradora = valor
  _poblarAseguradoras()
  filtrarUnidades()
  toast(`Unidad #${u.registro}: ${valor || 'sin aseguradora'} ✓`, 'success')
}

window.filtrarUnidades = () => {
  const term = (document.getElementById('ut-buscar')?.value || '').toLowerCase().trim()
  const propFilter = document.getElementById('ut-filtro-prop')?.value || ''
  const modFilter = document.getElementById('ut-filtro-mod')?.value || ''
  const finFilter = document.getElementById('ut-filtro-fin')?.value || ''
  const estFilter = document.getElementById('ut-filtro-estado')?.value || 'activas'
  const asegFilter = document.getElementById('ut-filtro-aseg')?.value || ''

  const coincide = (u) => {
    if (propFilter && u.propietario !== propFilter) return false
    if (modFilter && u.modalidad !== modFilter) return false
    if (finFilter === 'true' && !u.financiado) return false
    if (finFilter === 'false' && u.financiado) return false
    if (asegFilter === '__sin__' && (u.aseguradora || '').trim()) return false
    if (asegFilter && asegFilter !== '__sin__' && (u.aseguradora || '').trim() !== asegFilter) return false
    if (term) {
      const searchable = `${u.registro} ${u.propietario} ${u.motorista || ''} ${u.placa || ''} ${u.marca || ''} ${u.modalidad} ${u.aseguradora || ''}`.toLowerCase()
      return searchable.includes(term)
    }
    return true
  }
  const esDelEstado = (u) => estFilter === 'todas' || (estFilter === 'inactivas' ? !u.activo : u.activo)

  const coinciden = allUnidades.filter(coincide)
  filteredUnidades = coinciden.filter(esDelEstado)
  // Las que cuadran con la búsqueda pero esconde el filtro de estado. La tabla
  // vacía lo avisa: ese es justo el caso que hace creer que la unidad no existe.
  ocultasPorEstado = coinciden.length - filteredUnidades.length
  renderUnidadesTable()
}

function renderUnidadesTable() {
  const tbody = document.getElementById('tbody-unidades-taxis')
  if (!tbody) return
  if (!filteredUnidades.length) {
    const n = ocultasPorEstado
    const aviso = n
      ? `<div style="margin-top:10px;font-size:12px;color:var(--gold,#d9a441)">Hay ${n} que ${n === 1 ? 'coincide pero está dada' : 'coinciden pero están dadas'} de baja. Poné el filtro de estado en «De baja» o «Todas» para ${n === 1 ? 'verla' : 'verlas'}.</div>`
      : ''
    tbody.innerHTML = `<tr><td colspan="9" style="text-align:center;padding:40px;color:var(--text3)">No se encontraron unidades${aviso}</td></tr>`
    return
  }
  const fmtD = (v) => (v || 0).toLocaleString('es-HN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  const esSA = currentProfile?.rol === 'super_admin'

  tbody.innerHTML = filteredUnidades.map(u => `
    <tr style="cursor:pointer${u.activo ? '' : ';opacity:.55'}" onclick="verDetalleUnidad(${u.registro})">
      <td style="font-family:var(--mono);font-size:18px;font-weight:700;color:var(--gold);letter-spacing:1px">${u.registro}${u.activo ? '' : ' <span class="badge badge-red" style="font-size:9px;letter-spacing:0;vertical-align:middle">DE BAJA</span>'}</td>
      <td><span class="badge ${u.modalidad === 'VIP' ? 'badge-blue' : u.modalidad === 'BUS' ? 'badge-green' : u.modalidad === 'PARTICULAR' ? 'badge-red' : 'badge-amber'}">${u.modalidad}</span></td>
      <td>${u.propietario !== 'TAXIS' ? `<span class="badge badge-green">${u.propietario}</span>` : '<span style="color:var(--text3)">TAXIS</span>'}</td>
      <td style="font-size:13px">${u.motorista || '<span style="color:var(--text3)">—</span>'}</td>
      <td>${u.financiado ? '<span class="badge badge-red" style="font-size:10px">FINANCIADO</span>' : '<span style="color:var(--text3);font-size:11px">—</span>'}</td>
      <td style="text-align:right;font-family:var(--mono);font-size:13px">${u.financiado && u.saldo_prestamo ? 'L. ' + fmtD(u.saldo_prestamo) : '<span style="color:var(--text3)">—</span>'}</td>
      <td style="font-family:var(--mono);font-size:12px;color:var(--text3)">${u.placa || '—'}</td>
      <td style="font-size:12px${esSA ? ';cursor:text' : ''}" ${esSA ? `onclick="event.stopPropagation();editarAseguradoraUnidad('${u.id}')" title="Clic para cambiar la aseguradora"` : ''}>${u.aseguradora ? `<span class="badge badge-blue" style="font-size:10px">${String(u.aseguradora).replace(/</g, '&lt;')}</span>` : '<span style="color:var(--text3)">—</span>'}</td>
      <td style="text-align:center" onclick="event.stopPropagation()">
        ${esSA ? `
          <button onclick="editarUnidad('${u.id}')" style="background:none;border:none;cursor:pointer;font-size:13px;padding:4px" title="Editar"><svg class=ico aria-hidden=true><use href=#i-edit></use></svg></button>
          ${u.activo
            ? `<button onclick="desactivarUnidad('${u.id}',${u.registro})" style="background:none;border:none;cursor:pointer;font-size:13px;padding:4px" title="Dar de baja"><svg class=ico aria-hidden=true><use href=#i-ban></use></svg></button>`
            : `<button onclick="reactivarUnidad('${u.id}',${u.registro})" style="background:none;border:none;cursor:pointer;font-size:13px;padding:4px" title="Reactivar"><svg class=ico aria-hidden=true><use href=#i-arrow-back-up></use></svg></button>`}
        ` : '—'}
      </td>
    </tr>`).join('')
}

// Toggle financiado fields visibility
document.addEventListener('change', (e) => {
  if (e.target.id === 'nut-financiado') {
    document.getElementById('nut-campos-fin').style.display = e.target.checked ? 'block' : 'none'
  }
})

window.openModalUnidad = () => {
  editingUnidadId = null
  document.getElementById('modal-unidad-title').textContent = '🚕 Nueva unidad'
  document.getElementById('btn-guardar-unidad').textContent = 'Guardar unidad'
  ;['nut-registro','nut-motorista','nut-placa','nut-marca','nut-anio','nut-color','nut-aseguradora','nut-saldo','nut-tasa','nut-gps','nut-seguro','nut-admin','nut-notas'].forEach(id => {
    const el = document.getElementById(id); if (el) el.value = ''
  })
  document.getElementById('nut-registro').disabled = false
  document.getElementById('nut-propietario').value = 'TAXIS'
  document.getElementById('nut-modalidad').value = 'TAXI'
  document.getElementById('nut-financiado').checked = false
  document.getElementById('nut-campos-fin').style.display = 'none'
  document.getElementById('modal-unidad-error').classList.add('hidden')
  document.getElementById('modal-unidad-taxi').classList.add('open')
}

window.editarUnidad = (id) => {
  const u = allUnidades.find(x => x.id === id)
  if (!u) return
  editingUnidadId = id
  document.getElementById('modal-unidad-title').textContent = `✏️ Editar unidad #${u.registro}`
  document.getElementById('btn-guardar-unidad').textContent = 'Actualizar unidad'
  document.getElementById('nut-registro').value = u.registro
  document.getElementById('nut-registro').disabled = true
  document.getElementById('nut-modalidad').value = u.modalidad
  document.getElementById('nut-propietario').value = u.propietario
  document.getElementById('nut-motorista').value = u.motorista || ''
  document.getElementById('nut-placa').value = u.placa || ''
  document.getElementById('nut-marca').value = u.marca || ''
  document.getElementById('nut-anio').value = u.anio || ''
  document.getElementById('nut-color').value = u.color || ''
  document.getElementById('nut-aseguradora').value = u.aseguradora || ''
  document.getElementById('nut-financiado').checked = u.financiado
  document.getElementById('nut-campos-fin').style.display = u.financiado ? 'block' : 'none'
  document.getElementById('nut-saldo').value = u.saldo_prestamo || ''
  document.getElementById('nut-tasa').value = u.tasa_interes || ''
  document.getElementById('nut-gps').value = u.cuota_gps || ''
  document.getElementById('nut-seguro').value = u.cuota_seguro || ''
  document.getElementById('nut-admin').value = u.cuota_administracion || ''
  document.getElementById('nut-notas').value = u.notas || ''
  document.getElementById('modal-unidad-error').classList.add('hidden')
  document.getElementById('modal-unidad-taxi').classList.add('open')
}

window.guardarUnidad = async () => {
  const registro = parseInt(document.getElementById('nut-registro').value) || 0
  const modalidad = document.getElementById('nut-modalidad').value
  const propietario = document.getElementById('nut-propietario').value.trim().toUpperCase() || 'TAXIS'
  const motorista = document.getElementById('nut-motorista').value.trim()
  const placa = document.getElementById('nut-placa').value.trim().toUpperCase()
  const marca = document.getElementById('nut-marca').value.trim().toUpperCase()
  const anio = parseInt(document.getElementById('nut-anio').value) || 0
  const color = document.getElementById('nut-color').value.trim().toUpperCase()
  const aseguradora = document.getElementById('nut-aseguradora').value.trim().toUpperCase() || null
  const financiado = document.getElementById('nut-financiado').checked
  const saldo = parseFloat(document.getElementById('nut-saldo').value) || 0
  const tasa = parseFloat(document.getElementById('nut-tasa').value) || 0
  const gps = parseFloat(document.getElementById('nut-gps').value) || 0
  const seguro = parseFloat(document.getElementById('nut-seguro').value) || 0
  const admin = parseFloat(document.getElementById('nut-admin').value) || 0
  const notas = document.getElementById('nut-notas').value.trim()
  const err = document.getElementById('modal-unidad-error')

  if (!registro) { showError(err, 'El número de registro es obligatorio'); return }

  const btn = document.getElementById('btn-guardar-unidad')
  btn.disabled = true; btn.innerHTML = '<span class="spinner"></span>'

  const payload = {
    registro, modalidad, propietario, motorista, placa, marca, anio, color, aseguradora,
    financiado, saldo_prestamo: saldo, tasa_interes: tasa,
    cuota_gps: gps, cuota_seguro: seguro, cuota_administracion: admin,
    centro_costo: 'TAXIS', notas, activo: true
  }

  let error
  if (editingUnidadId) {
    const { error: e } = await sb.from('unidades_taxis').update(payload).eq('id', editingUnidadId)
    error = e
  } else {
    const { error: e } = await sb.from('unidades_taxis').insert(payload)
    error = e
  }

  btn.disabled = false
  btn.textContent = editingUnidadId ? 'Actualizar unidad' : 'Guardar unidad'

  if (error) {
    if (error.message.includes('duplicate') || error.message.includes('unique')) {
      showError(err, `Ya existe una unidad con registro #${registro}`)
    } else { showError(err, error.message) }
    return
  }

  closeModal('modal-unidad-taxi')
  toast(editingUnidadId ? `Unidad #${registro} actualizada ✓` : `Unidad #${registro} registrada ✓`, 'success')
  editingUnidadId = null
  loadUnidadesTaxis()
}

window.desactivarUnidad = async (id, registro) => {
  if (!confirm(`¿Dar de baja la unidad #${registro}?\n\nSale del inventario en operación pero NO se borra: el número ${registro} sigue ocupado y no vas a poder darlo de alta otra vez.\n\nSi después entra otro vehículo con ese número, buscalo con el filtro «De baja», reactivalo y cambiale los datos.`)) return
  const { error } = await sb.from('unidades_taxis').update({ activo: false }).eq('id', id)
  if (error) { toast('Error: ' + error.message, 'error'); return }
  toast(`Unidad #${registro} dada de baja ✓`, 'success')
  loadUnidadesTaxis()
}

window.reactivarUnidad = async (id, registro) => {
  if (!confirm(`¿Reactivar la unidad #${registro}?\n\nVuelve al inventario en operación con los datos que tenía cuando se dio de baja. Revisalos y corregilos antes de usarla.`)) return
  const { error } = await sb.from('unidades_taxis').update({ activo: true }).eq('id', id)
  if (error) { toast('Error: ' + error.message, 'error'); return }
  toast(`Unidad #${registro} reactivada ✓ — revisá sus datos`, 'success')
  loadUnidadesTaxis()
}

// ── DETALLE DE UNIDAD (entregas vs facturas) ──

let detalleRegistro = null

// Calcula ingresos/egresos de una unidad en un rango. Reutilizable por el modal y por reportes.
// Estados de entrega que cuentan como ingreso real de la unidad.
// 'Programado' es legacy (anterior al cambio de flujo del 2026-06-25) y sí vale.
// 'Rechazada' y 'Pendiente' NO: el depósito fue invalidado o no se ha revisado.
// Mismo criterio que FIN_ESTADOS_ENTREGA_VALIDA en financiamiento.js.
const APP_ESTADOS_ENTREGA_VALIDA = ['Aprobada', 'Programado']

window.calcularRentabilidadUnidad = async (registro, desde, hasta) => {
  const { data: entregasRaw } = await sb.from('entregas_taxis')
    .select('fecha_deposito, monto, banco, estado')
    .eq('unidad', registro).gte('fecha_deposito', desde).lte('fecha_deposito', hasta)
    .order('fecha_deposito')
  const entregas = (entregasRaw || []).filter(e => APP_ESTADOS_ENTREGA_VALIDA.includes(e.estado))

  const { data: facturas } = await sb.from('facturas_taxis')
    .select('fecha, descripcion, monto, es_mano_obra, tipo_unidad')
    .eq('registro', registro).gte('fecha', desde).lte('fecha', hasta).order('fecha')

  const reg = String(registro)
  const patterns = [
    `%TAXI ${reg}%`, `%TAXI_${reg}%`, `%T_${reg}%`,
    `%VIP ${reg}%`, `%VIP_${reg}%`,
    `%TAXI  ${reg}%`, `%VIP  ${reg}%`,
    `%TAXI VIP ${reg}%`, `%TAXI VIP  ${reg}%`
  ]
  const { data: partidasRango } = await sb.from('partidas_contables')
    .select('id, fecha_partida, descripcion').eq('estado', 'aprobada')
    .gte('fecha_partida', desde).lte('fecha_partida', hasta).limit(20000)
  // Buscar líneas directamente por patrón (sin pasar cientos de IDs a .in())
  let lineasCrudas = []
  for (const pat of patterns) {
    const { data } = await sb.from('lineas_partida')
      .select('descripcion, monto, tipo, cuenta_codigo, centro_costo_id, partida_id, partida:partidas_contables(id, fecha_partida, descripcion, estado)')
      .ilike('descripcion', pat).limit(20000)
    if (data?.length) lineasCrudas.push(...data)
  }
  let partidasGastos = lineasCrudas.filter(g => {
    const p = g.partida
    if (!p || p.estado !== 'aprobada') return false
    return p.fecha_partida >= desde && p.fecha_partida <= hasta
  })
  const seenKeys = new Set()
  partidasGastos = partidasGastos.filter(g => {
    const key = `${g.partida_id}_${g.cuenta_codigo}_${g.monto}`
    if (seenKeys.has(key)) return false
    seenKeys.add(key); return true
  }).filter(g => g.centro_costo_id)   // excluye bancos/caja (sin centro de costo)

  const partidaMap = Object.fromEntries((partidasRango || []).map(p => [p.id, p]))
  const gastosPartidas = partidasGastos.map(g => ({
    fecha: partidaMap[g.partida_id]?.fecha_partida || '',
    descripcion: g.descripcion || partidaMap[g.partida_id]?.descripcion || '',
    monto: parseFloat(g.monto) || 0, es_mano_obra: false,
    _fromPartida: true, _tipo: g.tipo, _cuenta: g.cuenta_codigo
  }))
  const todasFacturas = [...(facturas || []), ...gastosPartidas].sort((a, b) => (a.fecha || '').localeCompare(b.fecha || ''))
  const esIngresoLinea = (f) => f._fromPartida && f._tipo === 'credito' && String(f._cuenta || '').startsWith('4')

  const totalEntregas = (entregas || []).reduce((s, e) => s + (parseFloat(e.monto) || 0), 0)
  const ingresosPartidas = todasFacturas.filter(esIngresoLinea).reduce((s, f) => s + (parseFloat(f.monto) || 0), 0)
  const totalIngresos = totalEntregas + ingresosPartidas
  const totalEgresos = todasFacturas.filter(f => !esIngresoLinea(f)).reduce((s, f) => s + (parseFloat(f.monto) || 0), 0)
  return { totalIngresos, totalEgresos, neto: totalIngresos - totalEgresos, entregasCount: (entregas || []).length, facturasCount: todasFacturas.length }
}

window.verDetalleUnidad = async (registro, desde = null, hasta = null) => {
  detalleRegistro = registro
  let u = allUnidades.find(x => x.registro === registro)
  if (!u) {
    const { data } = await sb.from('unidades_taxis').select('*').eq('registro', registro).maybeSingle()
    u = data || null
  }
  document.getElementById('modal-du-title').textContent = `🚕 Detalle unidad #${registro}${u ? ' · ' + u.modalidad + (u.propietario !== 'TAXIS' ? ' · ' + u.propietario : '') : ''}`
  // Rango: usa el recibido (desde el reporte) o, si no, el mes actual
  const hoy = new Date()
  document.getElementById('du-desde').value = desde || new Date(hoy.getFullYear(), hoy.getMonth(), 1).toISOString().split('T')[0]
  document.getElementById('du-hasta').value = hasta || localDateStr(hoy)
  document.getElementById('du-resumen').innerHTML = ''
  document.getElementById('du-contenido').innerHTML = '<div style="text-align:center;padding:30px;color:var(--text3);font-size:13px">Selecciona un rango de fechas y consulta</div>'
  document.getElementById('modal-detalle-unidad').classList.add('open')
  // Auto-consultar
  cargarDetalleUnidad()
}

window.cargarDetalleUnidad = async () => {
  if (!detalleRegistro) return
  const desde = document.getElementById('du-desde').value
  const hasta = document.getElementById('du-hasta').value
  if (!desde || !hasta) return

  const contenido = document.getElementById('du-contenido')
  contenido.innerHTML = '<div style="text-align:center;padding:20px"><div class="spinner"></div></div>'

  const fmtL = (v) => (v || 0).toLocaleString('es-HN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

  // 1. Cargar entregas
  const { data: entregasRaw } = await sb.from('entregas_taxis')
    .select('fecha_deposito, monto, banco, estado')
    .eq('unidad', detalleRegistro)
    .gte('fecha_deposito', desde)
    .lte('fecha_deposito', hasta)
    .order('fecha_deposito')
  const entregas = (entregasRaw || []).filter(e => APP_ESTADOS_ENTREGA_VALIDA.includes(e.estado))

  // 2. Cargar facturas (gastos) desde importación
  const { data: facturas } = await sb.from('facturas_taxis')
    .select('fecha, descripcion, monto, es_mano_obra, tipo_unidad, partida_id')
    .eq('registro', detalleRegistro)
    .gte('fecha', desde)
    .lte('fecha', hasta)
    .order('fecha')

  // 3. Cargar gastos/ingresos de partidas manuales que referencian esta unidad
  const reg = String(detalleRegistro)
  // Patterns with single and double spaces to handle inconsistent spacing
  const patterns = [
    `%TAXI ${reg}%`, `%TAXI_${reg}%`, `%T_${reg}%`,
    `%VIP ${reg}%`, `%VIP_${reg}%`,
    `%TAXI  ${reg}%`, `%VIP  ${reg}%`,
    `%TAXI VIP ${reg}%`, `%TAXI VIP  ${reg}%`
  ]
  // Buscar las LÍNEAS directamente por patrón (sin pasar cientos de IDs a .in(),
  // que satura la consulta y trunca resultados). Luego se filtran por fecha/estado.
  let lineasCrudas = []
  for (const pat of patterns) {
    const { data } = await sb.from('lineas_partida')
      .select('descripcion, monto, tipo, cuenta_codigo, centro_costo_id, partida_id, partida:partidas_contables(id, fecha_partida, descripcion, estado)')
      .ilike('descripcion', pat).limit(20000)
    if (data?.length) lineasCrudas.push(...data)
  }
  // También: líneas de partidas cuyo ENCABEZADO referencia la unidad (aunque la
  // línea no tenga el patrón). Se buscan los encabezados que casen y se traen sus líneas.
  for (const pat of patterns) {
    const { data: heads } = await sb.from('partidas_contables')
      .select('id').eq('estado', 'aprobada').ilike('descripcion', pat)
      .gte('fecha_partida', desde).lte('fecha_partida', hasta).limit(5000)
    if (heads?.length) {
      const data = await enLotes(heads.map(h => h.id), lote => sb.from('lineas_partida')
        .select('descripcion, monto, tipo, cuenta_codigo, centro_costo_id, partida_id, partida:partidas_contables(id, fecha_partida, descripcion, estado)')
        .in('partida_id', lote)).catch(() => [])
      if (data?.length) lineasCrudas.push(...data)
    }
  }
  // Filtrar por estado aprobada y rango de fechas (de la partida embebida)
  let partidasGastos = lineasCrudas.filter(g => {
    const p = g.partida
    if (!p || p.estado !== 'aprobada') return false
    return p.fecha_partida >= desde && p.fecha_partida <= hasta
  })
  // Mapa de partidas para fecha/descripción posterior
  const partidasRango = []
  { const vistos = new Set()
    for (const g of partidasGastos) {
      if (g.partida && !vistos.has(g.partida.id)) { vistos.add(g.partida.id); partidasRango.push(g.partida) }
    }
  }
  // Deduplicar
  const seenKeys = new Set()
  partidasGastos = partidasGastos.filter(g => {
    const key = `${g.partida_id}_${g.cuenta_codigo}_${g.monto}`
    if (seenKeys.has(key)) return false
    seenKeys.add(key)
    return true
  })
  // Solo cuentan las líneas CON centro de costo. Las de bancos/caja (contrapartida)
  // van sin centro de costo, así que quedan excluidas automáticamente.
  // Tampoco las de Tecnicentro: no tiene carros, así que una compra suya que mencione
  // "TAXI 1234" (repuesto para inventario) no es gasto de la unidad.
  const { data: ccTech } = await sb.from('centros_costo').select('id').eq('codigo', 'TECH')
  const idsTech = new Set((ccTech || []).map(c => c.id))
  partidasGastos = partidasGastos.filter(g => g.centro_costo_id && !idsTech.has(g.centro_costo_id))
  // Quitar duplicados entre fuentes: si una partida YA vino por importación (tiene filas
  // en facturas_taxis), sus líneas de GASTO ya están contadas ahí. Mantenemos solo los
  // ingresos (ventas, cuenta 4xxx) de esa partida; los gastos se omiten para no duplicar.
  const partidasConFactura = new Set((facturas || []).map(f => f.partida_id).filter(Boolean))
  partidasGastos = partidasGastos.filter(g => {
    const esIngreso = g.tipo === 'credito' && String(g.cuenta_codigo || '').startsWith('4')
    return esIngreso || !partidasConFactura.has(g.partida_id)
  })
  const partidaMap = Object.fromEntries((partidasRango || []).map(p => [p.id, p]))
  const gastosPartidas = partidasGastos.map(g => ({
    fecha: partidaMap[g.partida_id]?.fecha_partida || '',
    descripcion: g.descripcion || partidaMap[g.partida_id]?.descripcion || '',
    monto: parseFloat(g.monto) || 0,
    es_mano_obra: false,
    _fromPartida: true,
    _tipo: g.tipo,
    _cuenta: g.cuenta_codigo
  }))

  // Combinar facturas importadas + gastos de partidas manuales
  const todasFacturas = [...(facturas || []), ...gastosPartidas].sort((a, b) => a.fecha?.localeCompare(b.fecha))

  // Una línea de partida es INGRESO si es crédito a una cuenta de ingreso (código que inicia en 4)
  const esIngresoLinea = (f) => f._fromPartida && f._tipo === 'credito' && String(f._cuenta || '').startsWith('4')

  const totalEntregas = (entregas || []).reduce((s, e) => s + (parseFloat(e.monto) || 0), 0)
  const ingresosPartidas = todasFacturas.filter(esIngresoLinea).reduce((s, f) => s + (parseFloat(f.monto) || 0), 0)
  const totalIngresos = totalEntregas + ingresosPartidas
  // Gastos = facturas importadas + líneas de partida que NO son ingreso
  const totalFacturas = todasFacturas.filter(f => !esIngresoLinea(f)).reduce((s, f) => s + (parseFloat(f.monto) || 0), 0)
  const totalMO = todasFacturas.filter(f => !esIngresoLinea(f) && f.es_mano_obra).reduce((s, f) => s + (parseFloat(f.monto) || 0), 0)
  const totalRepuestos = totalFacturas - totalMO
  const neto = totalIngresos - totalFacturas

  // Resumen
  document.getElementById('du-resumen').innerHTML = `
    <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:12px">
      <div class="stat-card"><div class="stat-num" style="color:var(--green);font-size:16px">L. ${fmtL(totalIngresos)}</div><div class="stat-label">Ingresos</div></div>
      <div class="stat-card"><div class="stat-num" style="color:var(--red);font-size:16px">L. ${fmtL(totalFacturas)}</div><div class="stat-label">Facturas (gasto)</div></div>
      <div class="stat-card"><div class="stat-num" style="color:var(--amber);font-size:16px">L. ${fmtL(totalMO)}</div><div class="stat-label">Mano de obra</div></div>
      <div class="stat-card"><div class="stat-num" style="color:${neto >= 0 ? 'var(--green)' : 'var(--red)'};font-size:16px">L. ${fmtL(neto)}</div><div class="stat-label">${neto >= 0 ? 'Utilidad' : 'Pérdida'}</div></div>
    </div>`

  // Tabs de entregas y facturas
  let html = `
    <div style="display:flex;gap:8px;margin-bottom:12px">
      <button class="btn btn-ghost" onclick="toggleDetalleTab('entregas')" id="du-tab-entregas" style="border-color:var(--green);color:var(--green);font-size:12px;padding:6px 14px"><svg class=ico aria-hidden=true><use href=#i-download></use></svg> Entregas (${(entregas || []).length})</button>
      <button class="btn btn-ghost" onclick="toggleDetalleTab('facturas')" id="du-tab-facturas" style="font-size:12px;padding:6px 14px"><svg class=ico aria-hidden=true><use href=#i-tool></use></svg> Facturas (${todasFacturas.length})</button>
    </div>
    <div id="du-panel-entregas">
      <table style="width:100%">
        <thead><tr><th>Fecha</th><th>Banco</th><th style="text-align:right">Monto</th></tr></thead>
        <tbody>${(entregas || []).length ? (entregas || []).map(e => `
          <tr>
            <td style="font-family:var(--mono);font-size:12px">${e.fecha_deposito}</td>
            <td style="font-size:12px;color:var(--text3)">${e.banco || '—'}</td>
            <td style="text-align:right;font-family:var(--mono);color:var(--green)">L. ${fmtL(e.monto)}</td>
          </tr>`).join('') : '<tr><td colspan="3" style="text-align:center;padding:20px;color:var(--text3)">No hay entregas en este período</td></tr>'}
        </tbody>
        <tfoot><tr style="background:var(--bg3);font-weight:600"><td colspan="2" style="text-align:right">Total entregas</td><td style="text-align:right;font-family:var(--mono);color:var(--green)">L. ${fmtL(totalEntregas)}</td></tr></tfoot>
      </table>
    </div>
    <div id="du-panel-facturas" style="display:none">
      <table style="width:100%">
        <thead><tr><th>Fecha</th><th>Descripción</th><th>Tipo</th><th style="text-align:right">Monto</th></tr></thead>
        <tbody>${todasFacturas.length ? todasFacturas.map(f => `
          <tr>
            <td style="font-family:var(--mono);font-size:12px">${f.fecha}</td>
            <td style="font-size:12px;max-width:300px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${f.descripcion}">${f.descripcion}</td>
            <td>${f._fromPartida ? (f._tipo === 'credito' && f._cuenta?.startsWith('4') ? '<span class="badge badge-on" style="font-size:10px">Ingreso</span>' : '<span class="badge badge-purple" style="font-size:10px">Gasto</span>') : f.es_mano_obra ? '<span class="badge badge-blue" style="font-size:10px">M.O.</span>' : '<span class="badge badge-amber" style="font-size:10px">Repuesto</span>'}</td>
            <td style="text-align:right;font-family:var(--mono);color:${f._fromPartida && f._tipo === 'credito' && f._cuenta?.startsWith('4') ? 'var(--green)' : 'var(--red)'}">L. ${fmtL(f.monto)}</td>
          </tr>`).join('') : '<tr><td colspan="4" style="text-align:center;padding:20px;color:var(--text3)">No hay facturas en este período</td></tr>'}
        </tbody>
        <tfoot>
          ${ingresosPartidas > 0 ? `<tr style="background:var(--bg3)"><td colspan="3" style="text-align:right;color:var(--green)">Ingresos (partidas)</td><td style="text-align:right;font-family:var(--mono);color:var(--green)">L. ${fmtL(ingresosPartidas)}</td></tr>` : ''}
          <tr style="background:var(--bg3)"><td colspan="3" style="text-align:right">Repuestos</td><td style="text-align:right;font-family:var(--mono)">L. ${fmtL(totalRepuestos)}</td></tr>
          <tr style="background:var(--bg3)"><td colspan="3" style="text-align:right">Mano de obra</td><td style="text-align:right;font-family:var(--mono)">L. ${fmtL(totalMO)}</td></tr>
          <tr style="background:var(--bg3);font-weight:600"><td colspan="3" style="text-align:right">Total facturas</td><td style="text-align:right;font-family:var(--mono);color:var(--red)">L. ${fmtL(totalFacturas)}</td></tr>
        </tfoot>
      </table>
    </div>`

  contenido.innerHTML = html
}

window.toggleDetalleTab = (tab) => {
  const panelE = document.getElementById('du-panel-entregas')
  const panelF = document.getElementById('du-panel-facturas')
  const tabE = document.getElementById('du-tab-entregas')
  const tabF = document.getElementById('du-tab-facturas')
  if (tab === 'entregas') {
    panelE.style.display = ''; panelF.style.display = 'none'
    tabE.style.borderColor = 'var(--green)'; tabE.style.color = 'var(--green)'
    tabF.style.borderColor = ''; tabF.style.color = ''
  } else {
    panelE.style.display = 'none'; panelF.style.display = ''
    tabF.style.borderColor = 'var(--red)'; tabF.style.color = 'var(--red)'
    tabE.style.borderColor = ''; tabE.style.color = ''
  }
}


// ══════════════════════════════════════════════
// ── IMPORTAR FACTURAS TAXIS (XLSX plantel)
// ══════════════════════════════════════════════

const FACT_TAXIS_CUENTAS = {
  costo_mercaderia: { codigo: '510101-001', nombre: 'COSTO DE ADQUISICION DE MERCADERIA TECNIMAX' },
  inventario:       { codigo: '110501-001', nombre: 'INVENTARIO PARA LA VENTA BODEGA PRINCIPAL' },
  mano_obra:        { codigo: '410101-004', nombre: 'MANO DE OBRA TAXIS' },
  factura_taxis:    { codigo: '410301-004', nombre: 'VENTAS PLANTEL TAXIS' },
  factura_yonker:   { codigo: '410301-002', nombre: 'VENTA YONKER TECNIMAX 2' },
}

let factTaxisParsed = null  // { dias: [...], alertas: [...] }

// Parsear el prefijo: T_0089, VIP_4361, VIN_8789, TAXI 4361, VIP 8544, VIN 2109
function parseFactTaxisPrefix(desc) {
  if (!desc) return null
  const d = desc.trim()

  // Buscar prefijo en cualquier posición (no solo al inicio)
  // Orden: TAXI VIP primero, luego TAXI, VIP, VIN, T_ (para evitar matchs parciales)
  let m

  // TAXI VIP XXXX
  m = d.match(/(?:^|[\s,;(])TAXI[\s_]VIP[\s_](\d+)/i)
  if (m) return { tipo: 'VIP', registro: parseInt(m[1]), rest: d.replace(m[0], '').replace(/^[\s,]+/, '').trim() }

  // TAXI_XXXX, TAXI XXXX
  m = d.match(/(?:^|[\s,;(])TAXI[\s_](\d+)/i)
  if (m) return { tipo: 'TAXI', registro: parseInt(m[1]), rest: d.replace(m[0], '').replace(/^[\s,]+/, '').trim() }

  // TAXIS VIP XXXX (plural)
  m = d.match(/(?:^|[\s,;(])TAXIS[\s_]VIP[\s_](\d+)/i)
  if (m) return { tipo: 'VIP', registro: parseInt(m[1]), rest: d.replace(m[0], '').replace(/^[\s,]+/, '').trim() }

  // TAXIS XXXX (plural)
  m = d.match(/(?:^|[\s,;(])TAXIS[\s_](\d+)/i)
  if (m) return { tipo: 'TAXI', registro: parseInt(m[1]), rest: d.replace(m[0], '').replace(/^[\s,]+/, '').trim() }

  // VIP_XXXX, VIP XXXX, VIP_ XXXX (con word boundary)
  m = d.match(/(?:^|[\s,;(])VIP[\s_]+(\d+)/i)
  if (m) return { tipo: 'VIP', registro: parseInt(m[1]), rest: d.replace(m[0], '').replace(/^[\s,]+/, '').trim() }

  // VIN_XXXX, VIN XXXX (con word boundary)
  m = d.match(/(?:^|[\s,;(])VIN[\s_](\d+)/i)
  if (m) return { tipo: 'VIN', registro: parseInt(m[1]), rest: d.replace(m[0], '').replace(/^[\s,]+/, '').trim() }

  // VIN_XXXX con alfanumérico (VIN_3476)
  m = d.match(/(?:^|[\s,;(])VIN[\s_]([A-Z0-9]+)/i)
  if (m) { const num = parseInt(m[1]); if (!isNaN(num)) return { tipo: 'VIN', registro: num, rest: d.replace(m[0], '').replace(/^[\s,]+/, '').trim() } }

  // T_XXXX (solo con guion bajo, al inicio o tras espacio)
  m = d.match(/(?:^|[\s,;(])T[_](\d+)/i)
  if (m) return { tipo: 'TAXI', registro: parseInt(m[1]), rest: d.replace(m[0], '').replace(/^[\s,]+/, '').trim() }

  // CXP XXXX (Cuenta por pagar de un propietario - extraer VIN si existe después)
  m = d.match(/(?:^|[\s,;(])CXP[\s_](\w+)/i)
  if (m) {
    // Buscar VIN dentro del resto
    const vinMatch = d.match(/(?:^|[\s,;(])VIN[\s_](\d+)/i)
    if (vinMatch) return { tipo: 'VIN', registro: parseInt(vinMatch[1]), rest: d.replace(vinMatch[0], '').replace(/^[\s,]+/, '').trim() }
  }

  return null
}

window.parsearFacturasTaxis = async () => {
  const fileInput = document.getElementById('ift-file')
  if (!fileInput.files.length) return

  const file = fileInput.files[0]
  // El nombre del archivo decide a quién van las ventas: "yonker" en el nombre → Yonker.
  const esArchivoYonker = /yonker/i.test(file.name)
  const data = await file.arrayBuffer()
  const wb = XLSX.read(data, { type: 'array', cellDates: true, dateNF: 'yyyy-mm-dd' })
  const ws = wb.Sheets[wb.SheetNames[0]]
  const rows = XLSX.utils.sheet_to_json(ws, { header: 1, defval: null, raw: false })
  console.log('[FACT-TAXIS] Total rows:', rows.length)
  console.log('[FACT-TAXIS] Row 0:', JSON.stringify(rows[0]))
  console.log('[FACT-TAXIS] Row 1:', JSON.stringify(rows[1]))
  if (rows.length > 14) console.log('[FACT-TAXIS] Row 14 (resumen):', JSON.stringify(rows[14]))

  // Auto-detect columns by scanning first 20 rows
  let colFecha = -1, colDesc = -1, colDebito = -1, colCredito = -1

  for (let i = 0; i < Math.min(rows.length, 20); i++) {
    const row = rows[i]
    if (!row || colDesc >= 0) break
    for (let j = 0; j < row.length; j++) {
      const val = row[j]
      if (val == null || val === '') continue
      const str = val.toString().trim()
      // Find the description column (has T_ or VIP_ or TAXI or VIN prefix)
      if (colDesc < 0 && /(^|[\s,;(])(T[_]\d|VIP[\s_]\d|TAXI[\s_]\d|TAXIS[\s_]\d|VIN[\s_]\d)/i.test(str)) {
        colDesc = j
        // Fecha is the column before desc (if it exists and had a date)
        if (j > 0) colFecha = j - 1
        // Debito is column after desc
        colDebito = j + 1
        // Credito is 2 columns after desc
        colCredito = j + 2
        break
      }
    }
  }

  // Fallback if nothing detected
  if (colDesc < 0) {
    colFecha = 0; colDesc = 1; colDebito = 2; colCredito = 3
  }

  console.log(`[FACT-TAXIS] Detected columns: fecha=${colFecha}, desc=${colDesc}, debito=${colDebito}, credito=${colCredito}`)

  // Cargar tablas de referencia
  const { data: unidades } = await sb.from('unidades_taxis').select('registro, modalidad, propietario').eq('activo', true)
  const { data: vins } = await sb.from('vehiculos_vin').select('vin, propietario').eq('activo', true)
  const unidadesMap = new Map((unidades || []).map(u => [u.registro, u]))
  // Map por últimos 4 del VIN. Con `new Map(...)` un VIN repetido sobrescribía al otro
  // en silencio y el importador podía asignar el propietario equivocado. Ahora los
  // repetidos se marcan como ambiguos: no se asigna propietario y se avisa.
  const vinsMap = new Map()
  const vinsAmbiguos = new Set()
  for (const v of (vins || [])) {
    const k = String(v.vin || '').slice(-4)
    if (!k) continue
    if (vinsMap.has(k)) { vinsAmbiguos.add(k); vinsMap.delete(k) }
    else if (!vinsAmbiguos.has(k)) vinsMap.set(k, v)
  }

  const dias = []     // { fecha, lineas: [...], resumen: [...] }
  const alertas = []
  let currentFecha = null
  let currentLineas = []
  let currentResumen = []

  function flushDia() {
    if (currentFecha && (currentLineas.length || currentResumen.length)) {
      dias.push({ fecha: currentFecha, lineas: [...currentLineas], resumen: [...currentResumen] })
    }
    currentLineas = []
    currentResumen = []
  }

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]
    if (!row) continue
    const colB = row[colFecha]                        // fecha
    const colC = (row[colDesc] || '').toString().trim()  // descripción
    const colD = parseFloat(String(row[colDebito] || '').replace(/,/g, '')) || 0       // monto débito
    const colE = parseFloat(String(row[colCredito] || '').replace(/,/g, '')) || 0      // monto crédito (resumen)

    if (!colC) continue

    // ¿Hay nueva fecha en colB?
    if (colB != null && colB !== '') {
      flushDia()
      if (colB instanceof Date) {
        currentFecha = colB.toISOString().split('T')[0]
      } else if (typeof colB === 'number') {
        // Excel serial date → JS Date (SheetJS sin cellDates)
        const d = new Date(Math.round((colB - 25569) * 86400 * 1000))
        currentFecha = d.toISOString().split('T')[0]
      } else if (typeof colB === 'string') {
        const bs = colB.trim()
        // yyyy-mm-dd or yyyy-mm-ddT...
        if (/^\d{4}-\d{2}-\d{2}/.test(bs)) {
          currentFecha = bs.substring(0, 10)
        }
        // DD/MM/YYYY
        else if (/^\d{1,2}\/\d{1,2}\/\d{4}/.test(bs)) {
          const parts = bs.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/)
          if (parts) currentFecha = `${parts[3]}-${parts[2].padStart(2,'0')}-${parts[1].padStart(2,'0')}`
        }
        // D-MMM, DD-MMM, D-MMM-YYYY (e.g. "12-May", "4-Jun", "12-May-2026")
        else {
          const meses = { jan:'01',feb:'02',mar:'03',apr:'04',may:'05',jun:'06',jul:'07',aug:'08',sep:'09',oct:'10',nov:'11',dec:'12',
                          ene:'01',feb:'02',mar:'03',abr:'04',may:'05',jun:'06',jul:'07',ago:'08',sep:'09',oct:'10',nov:'11',dic:'12' }
          const mMatch = bs.match(/^(\d{1,2})[- ]([A-Za-z]{3})(?:[- ](\d{4}))?/)
          if (mMatch) {
            const dd = mMatch[1].padStart(2, '0')
            const mm = meses[mMatch[2].toLowerCase()] || '01'
            const yyyy = mMatch[3] || new Date().getFullYear().toString()
            currentFecha = `${yyyy}-${mm}-${dd}`
          } else {
            const d = new Date(bs)
            if (!isNaN(d.getTime())) currentFecha = d.toISOString().split('T')[0]
          }
        }
      }
    }

    // Líneas de resumen (tienen monto en colE)
    if (colE > 0 && (colC === 'MANO DE OBRA' || colC.startsWith('FACTURAS DE'))) {
      currentResumen.push({ concepto: colC, monto: colE })
      continue
    }

    // Monto en la columna de resumen que no coincide con ninguna regla.
    //
    // Antes esto se ignoraba EN SILENCIO: el día quedaba descuadrado y nada decía
    // por qué. Pasó con el archivo del 21-sep-2026, donde la línea decía "VENTAS DE
    // FACTURAS TAXIS" en vez de empezar con "FACTURAS DE": L. 84,517.09 de ventas
    // se quedaron fuera de la importación sin un solo aviso.
    // Se exige colD === 0 para no tocar ninguna fila que hoy sí se importa: si trae
    // monto en las dos columnas sigue su camino normal como línea de detalle.
    if (colE > 0 && colD === 0) {
      alertas.push({
        fecha: currentFecha,
        desc: colC,
        msg: `Línea de resumen no reconocida — tiene que decir "MANO DE OBRA" o empezar con "FACTURAS DE". Sus L. ${colE.toLocaleString('es-HN', { minimumFractionDigits: 2 })} NO se importaron`
      })
      continue
    }

    // Líneas de detalle (tienen monto en colD)
    if (colD > 0 && currentFecha) {
      const parsed = parseFactTaxisPrefix(colC)
      if (!parsed) {
        alertas.push({ fecha: currentFecha, desc: colC, msg: 'Sin prefijo — importada como gasto sin unidad' })
        // Importar como gasto genérico sin unidad asignada
        currentLineas.push({
          fecha: currentFecha,
          tipo_unidad: 'OTRO',
          registro: 0,
          propietario: '',
          centro_costo: 'TAXIS',
          descripcion: colC,
          es_mano_obra: /MANO DE OBRA/i.test(colC),
          monto: colD,
          estado: 'alerta'
        })
        continue
      }

      const esManoObra = /MANO DE OBRA/i.test(colC)
      let propietario = ''
      let centroCosto = 'TAXIS'
      let estado = 'ok'

      if (parsed.tipo === 'TAXI' || parsed.tipo === 'VIP') {
        const unidad = unidadesMap.get(parsed.registro)
        if (unidad) {
          propietario = unidad.propietario
        } else {
          estado = 'alerta'
          alertas.push({ fecha: currentFecha, desc: colC, msg: `Registro #${parsed.registro} no encontrado en unidades_taxis` })
        }
      } else if (parsed.tipo === 'VIN') {
        // Buscar en vehiculos_vin por últimos 4 dígitos
        const regStr = parsed.registro.toString()
        const k4 = regStr.padStart(4, '0')
        const vinMatch = vinsMap.get(k4) || vinsMap.get(regStr)
        if (!vinMatch && (vinsAmbiguos.has(k4) || vinsAmbiguos.has(regStr))) {
          alertas.push({ tipo: 'warning', msg: `⚠️ VIN ${regStr}: hay más de un vehículo con esos últimos 4 dígitos. Asigná el propietario a mano.` })
        }
        if (vinMatch) {
          propietario = vinMatch.propietario
        } else {
          // Intentar extraer nombre del texto (VIN 2109 AUTOLOTE SENSOR...)
          const restWords = parsed.rest.split(/\s+/)
          // El primer word podría ser el nombre del dueño si no es un repuesto común
          const posibleNombre = restWords[0] || ''
          if (posibleNombre && !/^(ACEITE|SENSOR|BOBINA|FILTRO|BOMBA|SOPORTE|BALINERA|BUJE|FRICCI)/i.test(posibleNombre)) {
            propietario = posibleNombre.toUpperCase()
          }
          estado = 'alerta'
          alertas.push({ fecha: currentFecha, desc: colC, msg: `VIN ${parsed.registro} no encontrado en vehiculos_vin (propietario inferido: ${propietario || '?'})` })
        }
      }

      currentLineas.push({
        fecha: currentFecha,
        tipo_unidad: parsed.tipo,
        registro: parsed.registro,
        propietario,
        centro_costo: centroCosto,
        descripcion: colC,
        es_mano_obra: esManoObra,
        monto: colD,
        estado
      })
    }
  }
  flushDia()

  // ── DUPLICADOS: el mismo texto ya importado ──
  // Compara fecha + descripción + monto contra facturas_taxis. Cuenta ocurrencias:
  // dos líneas idénticas el mismo día son válidas si el Excel trae dos; solo se marcan
  // las que exceden lo que ya existe. Se ignoran las de partidas anuladas o borradas.
  const normTxt = (t) => String(t || '').trim().replace(/\s+/g, ' ').toUpperCase()
  const claveFT = (fecha, desc, monto) => `${fecha}|${normTxt(desc)}|${(Math.round((parseFloat(monto) || 0) * 100) / 100).toFixed(2)}`
  const fechasArchivo = [...new Set(dias.map(d => d.fecha))]
  const yaImportadas = new Map()
  if (fechasArchivo.length) {
    try {
      const previas = await _fetchAllPag(() => sb.from('facturas_taxis')
        .select('id, fecha, descripcion, monto, partida_id').in('fecha', fechasArchivo).order('id'))
      const idsPart = [...new Set(previas.map(f => f.partida_id).filter(Boolean))]
      const vivas = new Set()
      if (idsPart.length) {
        const { data: parts, error: pe } = await sb.from('partidas_contables').select('id, estado').in('id', idsPart)
        if (pe) throw pe
        for (const x of (parts || [])) if (x.estado !== 'anulada') vivas.add(x.id)
      }
      for (const f of previas) {
        if (!vivas.has(f.partida_id)) continue
        const k = claveFT(f.fecha, f.descripcion, f.monto)
        yaImportadas.set(k, (yaImportadas.get(k) || 0) + 1)
      }
    } catch (e) {
      console.error('[FACT-TAXIS] No se pudo revisar duplicados:', e)
      toast('No se pudo revisar si este archivo ya se importó. Reintentá antes de importar.', 'error')
      factTaxisParsed = null
      return
    }
  }
  for (const dia of dias) {
    const usados = new Map()
    dia.duplicadas = 0
    for (const l of dia.lineas) {
      const k = claveFT(dia.fecha, l.descripcion, l.monto)
      const u = usados.get(k) || 0
      if (u < (yaImportadas.get(k) || 0)) { l.duplicada = true; dia.duplicadas++ }
      usados.set(k, u + 1)
    }
    // Cuadre: débitos (detalle) contra créditos (filas de resumen del Excel)
    const deb = dia.lineas.reduce((a, l) => a + l.monto, 0)
    const cre = dia.resumen.reduce((a, r) => a + r.monto, 0)
    dia.descuadre = Math.round((deb - cre) * 100) / 100
  }

  factTaxisParsed = { dias, alertas, esArchivoYonker, nombreArchivo: file.name }

  // Stats
  const totalLineas = dias.reduce((s, d) => s + d.lineas.length, 0)
  const totalMO = dias.reduce((s, d) => s + d.resumen.filter(r => r.concepto === 'MANO DE OBRA').reduce((s2, r) => s2 + r.monto, 0), 0)
  const totalFact = dias.reduce((s, d) => s + d.resumen.filter(r => r.concepto.startsWith('FACTURAS')).reduce((s2, r) => s2 + r.monto, 0), 0)

  document.getElementById('ift-stat-dias').textContent = dias.length
  document.getElementById('ift-stat-lineas').textContent = totalLineas
  document.getElementById('ift-stat-mo').textContent = 'L. ' + totalMO.toLocaleString('es-HN', { minimumFractionDigits: 2 })
  document.getElementById('ift-stat-fact').textContent = 'L. ' + totalFact.toLocaleString('es-HN', { minimumFractionDigits: 2 })
  document.getElementById('ift-stat-alerts').textContent = alertas.length

  // Alertas
  const alertsEl = document.getElementById('ift-alerts')
  if (alertas.length) {
    alertsEl.innerHTML = `<div style="background:rgba(239,68,68,0.08);border:1px solid var(--red);border-radius:var(--radius);padding:12px;margin-bottom:12px">
      <div style="font-weight:600;color:var(--red);margin-bottom:8px">⚠️ ${alertas.length} alerta(s) encontradas</div>
      ${alertas.map(a => `<div style="font-size:12px;color:var(--text2);margin-bottom:4px">
        <span style="color:var(--text3)">${a.fecha}</span> · <b>${a.desc}</b> → ${a.msg}
      </div>`).join('')}
    </div>`
  } else {
    alertsEl.innerHTML = '<div style="background:rgba(16,185,129,0.08);border:1px solid var(--green);border-radius:var(--radius);padding:12px;color:var(--green);font-size:13px">✅ Todas las unidades fueron validadas correctamente</div>'
  }

  // Regla de centros aplicada según el nombre del archivo
  const regla = document.createElement('div')
  regla.style.cssText = 'background:var(--bg3);border:1px solid var(--border);border-radius:var(--radius);padding:10px 12px;margin-bottom:12px;font-size:13px'
  regla.textContent = esArchivoYonker
    ? `📄 "${file.name}" contiene "yonker" → las ventas van a 410301-002 · centro Yonker. Mano de obra → Taxis.`
    : `📄 "${file.name}" → las ventas van a 410301-004 · centro Tecnicentro (filas "FACTURAS DE YONKER" → Yonker). Mano de obra → Taxis.`
  alertsEl.prepend(regla)

  // Cuentas a elegir: vacío = automático (lo de siempre). Sirve para cargar el Excel a cualquier cuenta.
  if (!cuentasDetalle.length) {
    const { data } = await sb.from('catalogo_cuentas').select('id,codigo,nombre,tipo').eq('es_detalle', true).order('codigo')
    cuentasDetalle = data || []
  }
  const optCC = (sel) => empresas.map(e => `<option value="${e.id}"${sel(e) ? ' selected' : ''}>${escAttr(e.nombre)}</option>`).join('')
  const elegir = document.createElement('div')
  elegir.style.cssText = 'background:var(--bg3);border:1px solid var(--border);border-radius:var(--radius);padding:12px;margin-bottom:12px;font-size:13px'
  elegir.innerHTML = `
    <div style="font-weight:600;margin-bottom:8px">Cuentas de la partida <span style="font-weight:400;color:var(--text3);font-size:12px">· en blanco = automático</span></div>
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
      <div>
        <label style="font-size:11px;color:var(--text3)">LÍNEAS DEL DETALLE (DÉBITO)</label>
        <input type="text" id="ift-cta-deb" list="ift-dl-ctas" placeholder="Automática: VIN → 110501-001 · Taxi/VIP → 510101-001" style="width:100%">
        <div style="font-size:11px;color:var(--text3);margin-top:3px">El centro de costo de cada línea se mantiene (propietario del VIN o Taxis).</div>
      </div>
      <div>
        <label style="font-size:11px;color:var(--text3)">CONTRAPARTIDA (CRÉDITO)</label>
        <input type="text" id="ift-cta-cre" list="ift-dl-ctas" placeholder="Automática: resumen del Excel (mano de obra / facturas)" style="width:100%"
          oninput="document.getElementById('ift-cc-cre-wrap').style.display=this.value.trim()?'':'none'">
        <div id="ift-cc-cre-wrap" style="display:none;margin-top:6px">
          <select id="ift-cc-cre" style="width:100%">${optCC(e => esArchivoYonker ? /yonker/i.test(e.nombre) : /taxi/i.test(e.nombre))}</select>
          <div style="font-size:11px;color:var(--text3);margin-top:3px">Una sola línea por día por el total del detalle: la partida queda cuadrada y no se usa el resumen del Excel.</div>
        </div>
      </div>
    </div>
    <datalist id="ift-dl-ctas">${cuentasDetalle.map(c => `<option value="${escAttr(c.codigo + ' · ' + c.nombre)}"></option>`).join('')}</datalist>`
  regla.after(elegir)

  // Preview table
  const fmtL = (v) => (v || 0).toLocaleString('es-HN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  const tbody = document.getElementById('tbody-ift-preview')
  let html = ''
  dias.forEach(dia => {
    // Header del día
    const avisoDup = dia.duplicadas ? ` · <span style="color:var(--red)">YA IMPORTADO (${dia.duplicadas} de ${dia.lineas.length} líneas) — se omitirá</span>` : ''
    const avisoCuadre = dia.descuadre ? ` · <span style="color:var(--red)">descuadre L. ${fmtL(dia.descuadre)}</span>` : ''
    html += `<tr style="background:var(--bg3)"><td colspan="7" style="padding:10px 14px;font-weight:600;color:var(--gold)">${dia.fecha} · ${dia.lineas.length} líneas${avisoDup}${avisoCuadre}</td></tr>`
    dia.lineas.forEach(l => {
      const color = l.estado === 'alerta' ? 'rgba(239,68,68,0.06)' : ''
      html += `<tr style="${color ? 'background:'+color : ''}">
        <td style="font-family:var(--mono);font-size:12px;color:var(--text3)">${l.fecha}</td>
        <td><span class="badge ${l.tipo_unidad === 'VIP' ? 'badge-blue' : l.tipo_unidad === 'VIN' ? 'badge-green' : l.tipo_unidad === 'OTRO' ? 'badge-off' : 'badge-amber'}">${l.tipo_unidad === 'OTRO' ? 'S/A' : l.tipo_unidad}</span></td>
        <td style="font-family:var(--mono);font-weight:600;color:var(--gold)">${l.registro}</td>
        <td style="font-size:12px">${l.propietario || '—'}</td>
        <td style="font-size:12px;max-width:250px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${l.descripcion}">${l.es_mano_obra ? '🔧 ' : ''}${l.descripcion}</td>
        <td style="text-align:right;font-family:var(--mono);font-size:13px">L. ${fmtL(l.monto)}</td>
        <td>${l.duplicada ? '<span class="badge badge-red">ya importada</span>' : l.estado === 'alerta' ? '<span class="badge badge-red">⚠️</span>' : '<span style="color:var(--green)">✓</span>'}</td>
      </tr>`
    })
    // Resumen del día
    dia.resumen.forEach(r => {
      html += `<tr style="background:var(--bg2);border-top:1px solid var(--border)">
        <td></td><td colspan="4" style="text-align:right;font-weight:500;font-size:13px">${r.concepto}</td>
        <td style="text-align:right;font-family:var(--mono);font-weight:600;color:var(--green)">L. ${fmtL(r.monto)}</td>
        <td></td>
      </tr>`
    })
  })
  tbody.innerHTML = html
  document.getElementById('ift-preview').classList.remove('hidden')
}

window.importarFacturasTaxis = async () => {
  if (!factTaxisParsed || !factTaxisParsed.dias.length) { toast('No hay datos para importar', 'error'); return }

  const btn = document.getElementById('btn-importar-ft')
  btn.disabled = true; btn.innerHTML = '<span class="spinner"></span> Importando...'

  const lote = new Date().toISOString().split('T')[0] + '_' + Date.now()
  const { dias, esArchivoYonker } = factTaxisParsed
  let partidasCreadas = 0
  const omitidos = [], fallos = []

  // Obtener cuentas del catálogo
  const getCuenta = (codigo) => (window.catalogoCuentas || []).find(c => c.codigo === codigo)
  const ctaCosto = getCuenta(FACT_TAXIS_CUENTAS.costo_mercaderia.codigo)
  const ctaMO = getCuenta(FACT_TAXIS_CUENTAS.mano_obra.codigo)
  const ctaFactTaxis = getCuenta(FACT_TAXIS_CUENTAS.factura_taxis.codigo)
  const ctaFactYonker = getCuenta(FACT_TAXIS_CUENTAS.factura_yonker.codigo)

  console.log('[FACT-TAXIS] Cuentas:', { ctaCosto: ctaCosto?.codigo, ctaMO: ctaMO?.codigo, ctaFactTaxis: ctaFactTaxis?.codigo, ctaFactYonker: ctaFactYonker?.codigo })
  console.log('[FACT-TAXIS] catalogoCuentas length:', (window.catalogoCuentas || []).length)

  if (!ctaCosto) { toast('Cuenta 510101-001 no encontrada en el catálogo', 'error'); btn.disabled = false; btn.textContent = 'Importar y generar partidas →'; return }

  // Cuentas elegidas en la pantalla (vacío = automático). Se acepta "código · nombre" o solo el código.
  const leerCta = (id) => {
    const t = (document.getElementById(id)?.value || '').trim()
    if (!t) return { vacio: true }
    const cod = t.split('·')[0].trim()
    const c = cuentasDetalle.find(x => x.codigo === cod) || cuentasDetalle.find(x => (x.codigo + ' · ' + x.nombre) === t)
    return c ? { cta: c } : { error: t }
  }
  const elegDeb = leerCta('ift-cta-deb'), elegCre = leerCta('ift-cta-cre')
  const malas = [elegDeb.error && 'débito: ' + elegDeb.error, elegCre.error && 'contrapartida: ' + elegCre.error].filter(Boolean)
  if (malas.length) { toast('Cuenta no encontrada (' + malas.join(' · ') + '). Elegila de la lista.', 'error'); btn.disabled = false; btn.textContent = 'Importar y generar partidas →'; return }
  const ctaDebElegida = elegDeb.cta || null, ctaCreElegida = elegCre.cta || null
  const ccCreElegido = ctaCreElegida ? (empresas.find(e => e.id === document.getElementById('ift-cc-cre')?.value) || null) : null

  // Centros: mano de obra → Taxis; ventas → Tecnicentro, o Yonker si el archivo/fila es de Yonker
  const centroTaxis = empresas.find(e => e.nombre.toUpperCase().includes('TAXI'))
  const ccTecni = empresas.find(e => /tecni/i.test(e.nombre) && !/yonker|taxi/i.test(e.nombre))
  const ccYonker = empresas.find(e => /yonker/i.test(e.nombre))
  const faltan = [!centroTaxis && 'centro Taxis', !ccTecni && 'centro Tecnicentro', !ccYonker && 'centro Yonker',
    !ctaMO && FACT_TAXIS_CUENTAS.mano_obra.codigo, !ctaFactTaxis && FACT_TAXIS_CUENTAS.factura_taxis.codigo,
    !ctaFactYonker && FACT_TAXIS_CUENTAS.factura_yonker.codigo].filter(Boolean)
  if (faltan.length) {
    toast('No se encontró: ' + faltan.join(', '), 'error')
    btn.disabled = false; btn.textContent = 'Importar y generar partidas →'; return
  }

  // Días descuadrados (detalle ≠ resumen del Excel): se importan solo si confirmás
  const descuadrados = ctaCreElegida ? [] : dias.filter(d => d.lineas.length && !d.duplicadas && d.descuadre)
  if (descuadrados.length && !confirm('Estos días no cuadran (detalle vs. resumen del Excel):\n\n' +
      descuadrados.map(d => `${d.fecha}: diferencia L. ${d.descuadre.toFixed(2)}`).join('\n') +
      '\n\nSe crearán como borrador descuadrado. ¿Continuar?')) {
    btn.disabled = false; btn.textContent = 'Importar y generar partidas →'; return
  }
  console.log('[FACT-TAXIS] Centro taxis:', centroTaxis?.id, centroTaxis?.nombre)
  console.log('[FACT-TAXIS] Días a procesar:', dias.length)

  for (const dia of dias) {
    console.log(`[FACT-TAXIS] Procesando día ${dia.fecha}: ${dia.lineas.length} líneas, ${dia.resumen.length} resumen`)
    if (!dia.lineas.length) { console.log('[FACT-TAXIS] Día sin líneas, saltando'); continue }
    if (dia.duplicadas) { omitidos.push(`${dia.fecha} (${dia.duplicadas} de ${dia.lineas.length} líneas ya importadas)`); continue }

    // Obtener siguiente número de partida (atómico)
    const numPartida = await window.siguienteNumeroPartida()

    const totalDebitos = dia.lineas.reduce((s, l) => s + l.monto, 0)

    // Crear partida
    const { data: partida, error: pErr } = await sb.from('partidas_contables').insert({
      numero_partida: numPartida,
      fecha_partida: dia.fecha,
      descripcion: `Facturas taxis ${dia.fecha} · ${dia.lineas.length} líneas · L. ${totalDebitos.toFixed(2)} [IMP-FACT-TAXIS]`,
      estado: 'borrador',
      tipo_origen: 'imp_fact_taxis',
      generada_por: currentProfile.id,
      centro_costo_id: centroTaxis?.id || null,
      total: Math.round(totalDebitos * 100) / 100
    }).select().single()

    if (pErr) { console.error('[FACT-TAXIS] Error creando partida:', pErr.message); fallos.push(`${dia.fecha}: ${pErr.message}`); continue }
    console.log(`[FACT-TAXIS] Partida #${numPartida} creada: ${partida.id}`)

    // Líneas de débito: VIN → Inventario (110501-001) con centro del propietario
    //                   TAXI/VIP → Costo mercadería (510101-001) con centro TAXIS
    const ctaInventario = getCuenta(FACT_TAXIS_CUENTAS.inventario.codigo)

    const lineasPartida = dia.lineas.map(l => {
      const esVIN = l.tipo_unidad === 'VIN'
      // Para VIN: buscar el centro de costo del propietario en todos los centros
      let ccId = centroTaxis?.id || null
      if (esVIN && l.propietario) {
        const allCC = window._todosLosCentros ? window._todosLosCentros() : empresas
        const ccProp = allCC.find(e => e.nombre.toUpperCase().includes(l.propietario.toUpperCase()))
          || allCC.find(e => l.propietario.toUpperCase().includes(e.nombre.toUpperCase()))
        if (ccProp) ccId = ccProp.id
      }
      return {
        partida_id: partida.id,
        tipo: 'debito',
        cuenta_id: ctaDebElegida ? ctaDebElegida.id : esVIN ? (ctaInventario?.id || null) : (ctaCosto?.id || null),
        cuenta_codigo: ctaDebElegida ? ctaDebElegida.codigo : esVIN ? FACT_TAXIS_CUENTAS.inventario.codigo : FACT_TAXIS_CUENTAS.costo_mercaderia.codigo,
        cuenta_nombre: ctaDebElegida ? ctaDebElegida.nombre : esVIN ? FACT_TAXIS_CUENTAS.inventario.nombre : FACT_TAXIS_CUENTAS.costo_mercaderia.nombre,
        monto: l.monto,
        descripcion: l.descripcion,
        centro_costo_id: ccId,
        aplica_fiscal: true
      }
    })

    // Líneas de crédito (resumen), agrupadas por cuenta + centro:
    //   MANO DE OBRA → 410101-004 · Taxis
    //   archivo "yonker" o fila "FACTURAS DE YONKER" → 410301-002 · Yonker
    //   resto de "FACTURAS DE …" → 410301-004 · Tecnicentro
    const creditos = new Map()
    if (ctaCreElegida) {
      // Contrapartida elegida: una línea por el total del detalle (el resumen del Excel no se usa)
      creditos.set('elegida', { cta: ctaCreElegida, cc: ccCreElegido || { id: null }, desc: `Facturas taxis ${dia.fecha} · ${ctaCreElegida.nombre}`, monto: totalDebitos })
    }
    for (const r of (ctaCreElegida ? [] : dia.resumen)) {
      let cta, cc, desc
      if (r.concepto === 'MANO DE OBRA') { cta = FACT_TAXIS_CUENTAS.mano_obra; cc = centroTaxis; desc = `Mano de obra taxis ${dia.fecha}` }
      else if (esArchivoYonker || /YONKER/i.test(r.concepto)) { cta = FACT_TAXIS_CUENTAS.factura_yonker; cc = ccYonker; desc = `Facturas de yonker ${dia.fecha}` }
      else { cta = FACT_TAXIS_CUENTAS.factura_taxis; cc = ccTecni; desc = `Facturas de taxis ${dia.fecha}` }
      const k = cta.codigo + '|' + cc.id
      if (!creditos.has(k)) creditos.set(k, { cta, cc, desc, monto: 0 })
      creditos.get(k).monto += r.monto
    }
    for (const c of creditos.values()) {
      lineasPartida.push({
        partida_id: partida.id,
        tipo: 'credito',
        cuenta_id: c.cta.id || getCuenta(c.cta.codigo)?.id || null,
        cuenta_codigo: c.cta.codigo,
        cuenta_nombre: c.cta.nombre,
        monto: Math.round(c.monto * 100) / 100,
        descripcion: c.desc,
        centro_costo_id: c.cc.id,
        aplica_fiscal: true
      })
    }

    // Si algo falla, se deshace la partida del día: antes quedaba el encabezado sin
    // líneas y el mensaje final igual decía "creadas ✓".
    const deshacer = async (motivo) => {
      await sb.from('facturas_taxis').delete().eq('partida_id', partida.id)
      await sb.from('lineas_partida').delete().eq('partida_id', partida.id)
      const { error: delErr } = await sb.from('partidas_contables').delete().eq('id', partida.id)
      fallos.push(`${dia.fecha}: ${motivo}${delErr ? ` — la partida #${numPartida} quedó creada, revisala` : ''}`)
    }
    const { error: linErr } = await sb.from('lineas_partida').insert(lineasPartida)
    if (linErr) { console.error('[FACT-TAXIS] Error insertando líneas:', linErr.message); await deshacer(linErr.message); continue }
    console.log(`[FACT-TAXIS] ${lineasPartida.length} líneas insertadas`)

    // Guardar detalle en facturas_taxis
    const detalleRows = dia.lineas.map(l => ({
      fecha: l.fecha,
      tipo_unidad: l.tipo_unidad,
      registro: l.registro,
      propietario: l.propietario,
      centro_costo: l.centro_costo,
      descripcion: l.descripcion,
      es_mano_obra: l.es_mano_obra,
      monto: l.monto,
      lote_importacion: lote,
      partida_id: partida.id
    }))
    // facturas_taxis es lo que usa el control de duplicados: si no se graba, se deshace
    const { error: ftErr } = await sb.from('facturas_taxis').insert(detalleRows)
    if (ftErr) { console.error('[FACT-TAXIS] Error en facturas_taxis:', ftErr.message); await deshacer(ftErr.message); continue }

    // Guardar resumen
    const resumenRows = dia.resumen.map(r => ({
      fecha: dia.fecha,
      concepto: r.concepto,
      monto: r.monto,
      lote_importacion: lote,
      partida_id: partida.id
    }))
    if (resumenRows.length) await sb.from('facturas_taxis_resumen').insert(resumenRows)

    partidasCreadas++
  }

  btn.disabled = false; btn.textContent = 'Importar y generar partidas →'
  toast(`${partidasCreadas} partida(s) creadas desde facturas taxis ✓`, partidasCreadas ? 'success' : 'info')
  if (omitidos.length || fallos.length) {
    alert((omitidos.length ? 'Días omitidos porque ya estaban importados:\n' + omitidos.join('\n') + '\n\n' : '') +
          (fallos.length ? 'Días que fallaron (no se creó partida):\n' + fallos.join('\n') : ''))
  }
  factTaxisParsed = null
  document.getElementById('ift-file').value = ''
  document.getElementById('ift-preview').classList.add('hidden')
}

// ══════════════════════════════════════════════
// ═══  CAJA CHICA  ═══
// ══════════════════════════════════════════════

const CUENTA_CAJA_CHICA = '110101-001'
let filtroCCActual = 'pendiente_caja'
let allCCPartidas = []

window.loadCajaChica = async () => {
  const fechaFiltro = document.getElementById('cc-fecha')?.value || null
  _montarRangoCaja('cc-fecha', 'cc', _ccDesde, _ccHasta, window.consultarRangoCajaChica)
  const cont = document.getElementById('lista-caja-chica')

  // Líneas del rango + todas las pendientes (aunque sean viejas)
  const qCC = () => sb.from('lineas_partida')
    .select('*, partida:partidas_contables!inner(id, numero_partida, descripcion, fecha_partida, estado, numero_documento, created_at, generador:usuarios!generada_por(nombre), aprobador:usuarios!aprobada_por(nombre))')
    .eq('cuenta_codigo', CUENTA_CAJA_CHICA)

  const { data: lineas, error } = await _lineasCajaRango(
    qCC, 'partida.fecha_partida', 'partida.estado', _ccDesde, _ccHasta)

  // El error se PINTA en pantalla; antes se iba en un toast y quedaba el spinner girando
  if (error) {
    if (cont) cont.innerHTML = `<div class="empty-state"><div class="empty-icon">⚠️</div><div class="empty-text">${error.message}</div></div>`
    toast('Error: ' + error.message, 'error')
    return
  }

  const movs = (lineas || []).filter(l => l.partida)

  // Cargar conteos de billetes de caja chica (para mostrar el detalle en la tarjeta)
  const ccPartidaIds = [...new Set(movs.map(l => l.partida.id))]
  if (ccPartidaIds.length) {
    const ccConteos = await enLotes(ccPartidaIds, lote => sb.from('conteo_billetes')
      .select('*').in('partida_id', lote).eq('cuenta_codigo', CUENTA_CAJA_CHICA)).catch(() => [])
    if (ccConteos?.length) {
      for (const l of movs) l.billetes = ccConteos.filter(c => c.partida_id === l.partida.id)
    }
  }

  // Saldo / vienen / hoy: los calcula Postgres sobre TODO el histórico aprobado.
  // No se pueden sumar desde movs, que ahora solo trae el rango visible.
  const fmt = v => (v || 0).toLocaleString('es-HN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  const s = await _cajaSaldos([CUENTA_CAJA_CHICA])
  const setTxt = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val }
  if (s) {
    setTxt('cc-saldo', 'L. ' + fmt(parseFloat(s.saldo)))
    setTxt('cc-vienen', 'L. ' + fmt(parseFloat(s.vienen)))
    setTxt('cc-total-ingresos', 'L. ' + fmt(parseFloat(s.ingresos_hoy)))
    setTxt('cc-total-egresos', 'L. ' + fmt(parseFloat(s.egresos_hoy)))
  } else {
    ;['cc-saldo', 'cc-vienen', 'cc-total-ingresos', 'cc-total-egresos'].forEach(id => setTxt(id, '—'))
  }

  // Filter by date if set
  let filtered = movs
  if (fechaFiltro) {
    filtered = movs.filter(l => l.partida.fecha_partida === fechaFiltro)
    const ingF = filtered.filter(l => l.partida.estado === 'aprobada' && l.tipo === 'debito').reduce((s, l) => s + (parseFloat(l.monto) || 0), 0)
    const egrF = filtered.filter(l => l.partida.estado === 'aprobada' && l.tipo === 'credito').reduce((s, l) => s + (parseFloat(l.monto) || 0), 0)
    document.getElementById('cc-fecha-resumen').textContent = `Ingresos: L.${fmt(ingF)} | Egresos: L.${fmt(egrF)}`
  } else {
    document.getElementById('cc-fecha-resumen').textContent = ''
  }

  // Stats
  const pendientes = filtered.filter(l => l.partida.estado === 'pendiente_caja' || l.partida.estado === 'borrador').length
  const aprobadas = filtered.filter(l => l.partida.estado === 'aprobada').length
  const ingrF = filtered.filter(l => l.partida.estado === 'aprobada' && l.tipo === 'debito').reduce((s, l) => s + (parseFloat(l.monto) || 0), 0)
  const egrF = filtered.filter(l => l.partida.estado === 'aprobada' && l.tipo === 'credito').reduce((s, l) => s + (parseFloat(l.monto) || 0), 0)

  document.getElementById('cc-stat-pendientes').textContent = pendientes
  document.getElementById('cc-stat-aprobadas').textContent = aprobadas
  document.getElementById('cc-stat-ingresos').textContent = 'L. ' + fmt(ingrF)
  document.getElementById('cc-stat-egresos').textContent = 'L. ' + fmt(egrF)

  await loadCajaCambios()   // cambios de billetes (incluye los de caja chica; el render filtra 110101)
  allCCPartidas = filtered
  renderCajaChicaList()
}

window.filtrarCajaChicaFecha = () => loadCajaChica()

window.filtroCajaChica = (btn, filtro) => {
  document.querySelectorAll('#view-caja-chica .caja-tab').forEach(t => t.classList.remove('active'))
  btn.classList.add('active')
  filtroCCActual = filtro
  renderCajaChicaList()
}

function renderCajaChicaList() {
  _montarBuscadorCaja('lista-caja-chica', 'cc', () => renderCajaChicaList())
  const qCc = document.getElementById('cc-buscar')?.value || ''
  const container = document.getElementById('lista-caja-chica')
  let data = allCCPartidas
  if (filtroCCActual !== 'todos') {
    if (filtroCCActual === 'pendiente_caja') {
      data = data.filter(l => l.partida.estado === 'pendiente_caja' || l.partida.estado === 'borrador')
    } else {
      data = data.filter(l => l.partida.estado === filtroCCActual)
    }
  }

  // Cambios de billetes de Caja Chica (110101*): son movimientos ya hechos → visibles en "Aprobadas" y "Todos"
  let cambios = (filtroCCActual === 'aprobada' || filtroCCActual === 'todos')
    ? (cajaCambios || []).filter(c => String(c.cuenta_codigo || '').startsWith('110101'))
    : []
  const fechaFiltroCC = document.getElementById('cc-fecha')?.value || null
  if (fechaFiltroCC) cambios = cambios.filter(c => c.fecha_partida === fechaFiltroCC)
  data = _filtrarBusqueda(data, qCc)
  cambios = _filtrarBusqueda(cambios, qCc)
  _contadorBusqueda('cc', data.length + cambios.length)

  if (!data.length && !cambios.length) {
    container.innerHTML = '<div class="empty-state"><div class="empty-icon">📭</div><div class="empty-text">No hay movimientos</div></div>'
    return
  }

  const esAuxContable = currentProfile?.rol === 'aux_contable'
  const esSuperAdmin = currentProfile?.rol === 'super_admin'
  const puedeAprobar = esAuxContable || esSuperAdmin

  // Intercalar partidas y cambios, más reciente primero (igual que Caja General)
  const items = [
    ...data.map(l => ({ ca: l.partida.created_at, t: 'p', obj: l })),
    ...cambios.map(c => ({ ca: c.created_at, t: 'c', obj: c }))
  ].sort((a, b) => new Date(b.ca || 0) - new Date(a.ca || 0))

  container.innerHTML = items.map(it => it.t === 'c' ? cambioCardHTML(it.obj) : ccPartidaCardHTML(it.obj, puedeAprobar)).join('')
}

// Tarjeta de un movimiento de partida en caja chica
function ccPartidaCardHTML(l, puedeAprobar) {
  const p = l.partida
  const monto = parseFloat(l.monto) || 0
  const esIngreso = l.tipo === 'debito'
  const iconClass = esIngreso ? 'ingreso' : 'egreso'
  const icon = esIngreso ? '↓' : '↑'
  const signo = esIngreso ? '+' : '-'
  const estadoBadge = p.estado === 'aprobada' ? 'badge-green'
    : p.estado === 'anulada' ? 'badge-red' : 'badge-amber'
  const estadoLabel = p.estado === 'aprobada' ? 'Aprobada'
    : p.estado === 'borrador' ? 'Borrador'
    : p.estado === 'pendiente_caja' ? 'Pendiente'
    : p.estado === 'anulada' ? 'Anulada' : p.estado
  const fecha = p.created_at ? new Date(p.created_at).toLocaleDateString('es-HN') : (p.fecha_partida || '')
  const hora = p.created_at ? new Date(p.created_at).toLocaleTimeString('es-HN', { hour: '2-digit', minute: '2-digit' }) : ''

  const aprobadoInfo = p.estado === 'aprobada' && p.aprobador?.nombre
    ? `<span style="font-size:11px;color:var(--text3)">Aprobada por ${p.aprobador.nombre}</span>` : ''

  // Detalle de billetes si existe
  let billetesInfo = ''
  if (l.billetes?.length) {
    const denoms = [500,200,100,50,20,10,5,2,1]
    const detalles = l.billetes.map(b => {
      const partes = denoms.map(d => ({ d, q: b[`den_${d}`] || 0 })).filter(x => x.q > 0).map(x => `${x.q}×L.${x.d}`)
      return partes.length ? `<span style="color:${b.tipo === 'ingreso' ? 'var(--green)' : 'var(--red)'}">${partes.join(' + ')}</span>` : ''
    }).filter(Boolean)
    if (detalles.length) billetesInfo = `<p style="margin-top:4px;font-size:11px">💵 ${detalles.join(' | ')}</p>`
  }

  const actions = (p.estado === 'pendiente_caja' || p.estado === 'borrador') && puedeAprobar ? `
    <div class="caja-actions">
      <button class="caja-btn aprobar" onclick="aprobarMovCajaChica('${p.id}')">✓ Aprobar</button>
    </div>` : ''

  return `
    <div class="caja-card ${p.estado}">
      <div class="caja-left">
        <div class="caja-icon ${iconClass}">${icon}</div>
        <div class="caja-info">
          <h4>Partida #${p.numero_partida || '—'} · ${p.descripcion || 'Sin descripción'}</h4>
          <p>${fecha}${hora ? ' ' + hora : ''} · ${p.generador?.nombre || 'Sistema'} · Doc: ${p.numero_documento || '—'}</p>
          ${billetesInfo}
          ${aprobadoInfo}
        </div>
      </div>
      <div class="caja-right">
        <div>
          <div class="caja-monto ${iconClass}">${signo} L. ${monto.toLocaleString('es-HN', { minimumFractionDigits: 2 })}</div>
          <div style="text-align:right;margin-top:4px"><span class="badge ${estadoBadge}">${estadoLabel}</span></div>
        </div>
        ${actions}
        <button class="btn btn-ghost" style="padding:6px 10px;font-size:13px;margin-top:6px" onclick="verPartida('${p.id}')" title="Ver partida"><svg class=ico aria-hidden=true><use href=#i-eye></use></svg></button>
      </div>
    </div>`
}

// Aprobar movimiento de caja chica
window.aprobarMovCajaChica = async (partidaId) => {
  const rol = currentProfile?.rol
  if (rol !== 'aux_contable' && rol !== 'super_admin' && rol !== 'contador') {
    toast('Solo Aux. Contable o Super Admin pueden aprobar movimientos de caja chica', 'error')
    return
  }

  // Buscar la línea de caja chica para saber el monto y tipo
  const item = allCCPartidas.find(l => l.partida?.id === partidaId)
  if (!item) { toast('No se encontró el movimiento', 'error'); return }

  const monto = parseFloat(item.monto) || 0
  const esIngreso = item.tipo === 'debito'
  const desc = item.partida.descripcion || 'Sin descripción'
  const tipo = esIngreso ? 'recibís' : 'entregás'

  // Cargar conteo existente si lo hay
  let existingBilletes = null
  const { data: conteoExist } = await sb.from('conteo_billetes')
    .select('*')
    .eq('partida_id', partidaId)
    .limit(1)
  if (conteoExist?.length) {
    const c = conteoExist[0]
    existingBilletes = {
      500: c.den_500 || 0, 200: c.den_200 || 0, 100: c.den_100 || 0,
      50: c.den_50 || 0, 20: c.den_20 || 0, 10: c.den_10 || 0,
      5: c.den_5 || 0, 2: c.den_2 || 0, 1: c.den_1 || 0,
      _cheques: parseFloat(c.den_cheques) || 0
    }
  }

  openBilletes(
    `💵 Conteo · Caja Chica · ${esIngreso ? 'Ingreso' : 'Egreso'}`,
    `${desc} — Contá los billetes que ${tipo} (esperado: L. ${monto.toLocaleString('es-HN', {minimumFractionDigits:2})})`,
    async (montoContado, detalle) => {
      if (Math.abs(montoContado - monto) > 0.01) {
        const diff = montoContado - monto
        const ok = confirm(`⚠️ El conteo (L. ${montoContado.toLocaleString('es-HN',{minimumFractionDigits:2})}) no coincide con el esperado (L. ${monto.toLocaleString('es-HN',{minimumFractionDigits:2})}).\n\nDiferencia: L. ${diff.toLocaleString('es-HN',{minimumFractionDigits:2})}\n\n¿Aprobar de todas formas?`)
        if (!ok) return
      }

      // Guardar conteo de billetes
      const tipoConteo = esIngreso ? 'ingreso' : 'egreso'
      // Solo el conteo de Caja Chica: si la partida también mueve Caja General (traslado),
      // el conteo de esa caja se conserva. Antes se borraban todos los de la partida.
      await sb.from('conteo_billetes').delete().eq('partida_id', partidaId).eq('tipo', tipoConteo)
        .or(`cuenta_codigo.eq.${CUENTA_CAJA_CHICA},cuenta_codigo.is.null`)
      const conteoBilletes = {
        partida_id: partidaId,
        tipo: tipoConteo,
        cuenta_codigo: CUENTA_CAJA_CHICA,
        den_500: detalle[500] || 0, den_200: detalle[200] || 0, den_100: detalle[100] || 0,
        den_50: detalle[50] || 0, den_20: detalle[20] || 0, den_10: detalle[10] || 0,
        den_5: detalle[5] || 0, den_2: detalle[2] || 0, den_1: detalle[1] || 0,
        den_cheques: detalle._cheques || 0,
        total_billetes: DENOMINACIONES.reduce((s, d) => s + (detalle[d] || 0), 0),
        total_monto: montoContado,
        registrado_por: currentProfile.id,
      }
      const { error: conteoErr } = await sb.from('conteo_billetes').insert(conteoBilletes)
      if (conteoErr) {
        toast('⚠️ Error guardando conteo: ' + conteoErr.message, 'error')
        return
      }

      // Aprobar la partida
      const { error } = await sb.from('partidas_contables').update({
        estado: 'aprobada',
        aprobada_at: new Date().toISOString(),
        aprobada_por: currentProfile?.id
      }).eq('id', partidaId)
      if (error) { toast('Error: ' + error.message, 'error'); return }
      toast('Movimiento de Caja Chica aprobado ✓', 'success')
      logActividad('caja_chica_aprobada', 'caja_chica', `Partida aprobada`, partidaId)
      loadCajaChica()
    },
    existingBilletes
  )
}

// Arqueo de caja chica — solo billetes, sin USD ni cheques
window.verArqueoCajaChica = async () => {
  const denoms = [1, 2, 5, 10, 20, 50, 100, 200, 500]
  
  // Get all conteos for caja chica account (by cuenta_codigo or by partida that touches caja chica)
  // Hoy son ~550 filas y crecen todos los días: es la próxima en cruzar las 1000 y
  // romperse igual que se rompió el modal de egresos. Se pagina desde ya.
  let conteosDirect = []
  try {
    conteosDirect = await _fetchAllPag(() => sb.from('conteo_billetes')
      .select('*, partida:partidas_contables(estado)')
      .eq('cuenta_codigo', CUENTA_CAJA_CHICA)
      .order('id'))
  } catch (e) { toast('Error al cargar arqueo: ' + (e.message || e), 'error'); return }

  // Also get conteos without cuenta_codigo — check if their partida has a caja chica line
  const { data: conteosNull } = await sb.from('conteo_billetes')
    .select('*, partida:partidas_contables(estado)')
    .is('cuenta_codigo', null)

  let conteosFromPartidas = []
  if (conteosNull?.length) {
    const partidaIds = [...new Set(conteosNull.map(c => c.partida_id).filter(Boolean))]
    if (partidaIds.length) {
      const lineasCC = await enLotes(partidaIds, lote => sb.from('lineas_partida')
        .select('partida_id')
        .eq('cuenta_codigo', CUENTA_CAJA_CHICA)
        .in('partida_id', lote)).catch(() => [])
      const ccPartidaIds = new Set((lineasCC || []).map(l => l.partida_id))
      conteosFromPartidas = conteosNull.filter(c => ccPartidaIds.has(c.partida_id))
    }
  }

  const conteos = [...(conteosDirect || []), ...conteosFromPartidas]

  // Válido si: la partida está aprobada, O es un cambio de billetes sin partida
  // (partida_id null = cambio de denominaciones, que es un movimiento válido por sí mismo).
  const validConteos = (conteos || []).filter(c => c.partida?.estado === 'aprobada' || !c.partida_id)
  
  let totalIng = 0, totalEgr = 0, totalCaja = 0, totalValor = 0
  const tbody = document.getElementById('tbody-arqueo-cc')
  
  // Mapeo denominación → campo en conteo_billetes
  const denField = { 500:'den_500', 200:'den_200', 100:'den_100', 50:'den_50', 20:'den_20', 10:'den_10', 5:'den_5', 2:'den_2', 1:'den_1' }
  const enCajaMap = {}   // teórico por denominación, para el conteo físico

  tbody.innerHTML = denoms.map(d => {
    const field = denField[d]
    const ingresos = validConteos.filter(c => c.tipo === 'ingreso').reduce((s, c) => s + (c[field] || 0), 0)
    const egresos = validConteos.filter(c => c.tipo === 'egreso').reduce((s, c) => s + (c[field] || 0), 0)
    const enCaja = ingresos - egresos
    const valor = enCaja * d
    enCajaMap[d] = enCaja
    totalIng += ingresos; totalEgr += egresos; totalCaja += enCaja; totalValor += valor
    const fmt = v => v.toLocaleString('es-HN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
    return `<tr>
      <td style="padding:8px 12px;font-weight:500">L. ${d}</td>
      <td style="padding:8px 12px;text-align:center;font-family:var(--mono);font-size:12px;color:var(--green)">${ingresos || '—'}</td>
      <td style="padding:8px 12px;text-align:center;font-family:var(--mono);font-size:12px;color:var(--red)">${egresos || '—'}</td>
      <td style="padding:8px 12px;text-align:center;font-family:var(--mono);font-size:13px;font-weight:500">${enCaja}</td>
      <td style="padding:8px 12px;text-align:right;font-family:var(--mono);font-size:12px;color:var(--gold)">L. ${fmt(valor)}</td>
    </tr>`
  }).join('')

  const fmt = v => v.toLocaleString('es-HN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  document.getElementById('arqcc-tot-ing').textContent = totalIng
  document.getElementById('arqcc-tot-egr').textContent = totalEgr
  document.getElementById('arqcc-tot-caja').textContent = totalCaja
  document.getElementById('arqcc-tot-valor').textContent = 'L. ' + fmt(totalValor)
  
  document.getElementById('modal-arqueo-cc').classList.add('open')
  renderArqueoFisico(enCajaMap, { tbodyId: 'tbody-arqueo-cc', cajaCodigo: '110101-001', cajaNombre: 'Caja Chica', modalId: 'modal-arqueo-cc' })
}

// Cambio de denominaciones caja chica — reutiliza el modal de caja general
window.cambioDenomsCajaChica = () => {
  openModalCambioDenoms('110101-001')
}

window.esCuentaCajaChica = (codigo) => codigo === CUENTA_CAJA_CHICA

// ══════════════════════════════════════════════
// ═══  CUENTAS POR PAGAR (CxP)  ═══
// ══════════════════════════════════════════════

let cxpMovimientos = []
let cxpFiltrados = []
let cxpSeleccionados = new Set() // persists across filter changes
// "Ver solo las seleccionadas" no es otro filtro: se combina con el de texto.
// Las marcas sobreviven al filtro y a la consulta, asi que terminan desperdigadas
// entre cientos de movimientos y el total de arriba dice cuanto es pero no cuales.
let cxpSoloSel = false
let cxpMontos = {} // id → monto for persistent sum calculation
let cxpSeleccionActiva = null // {id, nombre, fecha_pago, notas} when editing a saved selection

// Restore selections from localStorage
function restaurarCxPSeleccion() {
  try {
    const saved = localStorage.getItem('cxp_seleccionados')
    if (saved) cxpSeleccionados = new Set(JSON.parse(saved))
    const montos = localStorage.getItem('cxp_montos')
    if (montos) cxpMontos = JSON.parse(montos)
    // La selección guardada de la que salió la marca también sobrevive a una
    // recarga: sin esto el pago generado después no quedaba enlazado a ella.
    const activa = localStorage.getItem('cxp_sel_activa')
    cxpSeleccionActiva = activa ? JSON.parse(activa) : null
  } catch(e) {}
}
function guardarCxPSeleccion() {
  try {
    localStorage.setItem('cxp_seleccionados', JSON.stringify([...cxpSeleccionados]))
    localStorage.setItem('cxp_montos', JSON.stringify(cxpMontos))
    if (cxpSeleccionActiva?.id) localStorage.setItem('cxp_sel_activa', JSON.stringify(cxpSeleccionActiva))
    else localStorage.removeItem('cxp_sel_activa')
  } catch(e) {}
}

window.loadCxP = () => {
  cxpMovimientos = []
  restaurarCxPSeleccion()
  const now = new Date()
  document.getElementById('cxp-desde').value = localDateStr(new Date(now.getFullYear(), now.getMonth(), 1))
  document.getElementById('cxp-hasta').value = localDateStr()
}

let cxpDDIndex = -1

window.buscarCuentasCxP = (val) => {
  cxpDDIndex = -1
  const list = document.getElementById('cxp-cuenta-list')
  list.classList.remove('hidden')
  const term = (val || '').toLowerCase().trim()
  const catalogo = window.catalogoCuentas || []
  const tieneHijas = (codigo) => catalogo.some(c => c.activa !== false && c.codigo.startsWith(codigo + '-'))
  const esGrupo = (c) => c.codigo.length === 6 && !c.codigo.includes('-') && tieneHijas(c.codigo)

  const matches = catalogo.filter(c => {
    if (!term || c.codigo.toLowerCase().includes(term) || c.nombre.toLowerCase().includes(term)) {
      if (c.codigo.includes('-')) return true
      if (esGrupo(c)) return true
    }
    return false
  }).slice(0, 30)

  if (!matches.length) { list.innerHTML = '<div style="padding:10px;color:var(--text3);font-size:12px">No se encontraron cuentas</div>'; return }
  list.innerHTML = matches.map(c => {
    const isGrp = esGrupo(c)
    const hijasCount = isGrp ? catalogo.filter(h => h.codigo.startsWith(c.codigo + '-')).length : 0
    return `<div class="ac-item cxp-dd-opt" onmousedown="selCuentaCxP('${c.id}','${c.codigo}','${c.nombre.replace(/'/g,"&#39;")}',${isGrp})" style="${isGrp ? 'background:var(--bg3);font-weight:600' : ''}">
      <span style="font-family:var(--mono);font-size:11px;color:var(--gold);min-width:90px">${c.codigo}</span>
      <span style="font-size:12px">${c.nombre} ${isGrp ? `<span style="color:var(--text3);font-size:10px">(${hijasCount} subcuentas)</span>` : ''}</span>
    </div>`
  }).join('')

  // Auto-detect group from typed value
  const codigoTyped = term.split(' ')[0]
  const rangoDiv = document.getElementById('cxp-rango-sub')
  if (codigoTyped.length === 6 && !codigoTyped.includes('-')) {
    const grupo = matches.find(c => c.codigo.toLowerCase() === codigoTyped && esGrupo(c))
    if (grupo) {
      cxpSoltarSiCambiaCuenta(grupo.id)
      document.getElementById('cxp-cuenta-id').value = grupo.id
      document.getElementById('cxp-cuenta-es-grupo').value = grupo.codigo
      const hijas = catalogo.filter(c => c.codigo.startsWith(grupo.codigo + '-'))
      const sufijos = hijas.map(c => c.codigo.split('-').pop()).sort()
      document.getElementById('cxp-sub-desde').value = sufijos[0] || '001'
      document.getElementById('cxp-sub-hasta').value = sufijos[sufijos.length - 1] || '999'
      document.getElementById('cxp-rango-info').textContent = `${hijas.length} subcuentas (${sufijos[0] || '?'} a ${sufijos[sufijos.length - 1] || '?'})`
      rangoDiv.style.display = 'grid'
      return
    }
  }
  if (codigoTyped.includes('-') || codigoTyped.length < 6 || codigoTyped.length > 6) {
    rangoDiv.style.display = 'none'
    document.getElementById('cxp-cuenta-es-grupo').value = ''
  }
}

// Al cambiar de proveedor se suelta lo seleccionado. Antes se arrastraba: si alguien
// elegía facturas de un proveedor, cambiaba de cuenta y pagaba el segundo, el pago
// enlazaba también las del primero (caso partida #5648: 3 líneas de BARJUM por
// L.9,250 pero 33 movimientos marcados, la mayoría de ALLAS).
function cxpSoltarSiCambiaCuenta (nuevoId) {
  const prev = document.getElementById('cxp-cuenta-id')?.value
  if (!prev || prev === nuevoId || !cxpSeleccionados.size) return
  const n = cxpSeleccionados.size
  cxpSeleccionados = new Set()
  cxpMontos = {}
  cxpSeleccionActiva = null
  guardarCxPSeleccion()
  document.querySelectorAll('.cxp-check').forEach(cb => { cb.checked = false })
  try { updateSumaCxP() } catch (e) {}
  toast(`Se soltaron ${n} factura(s) del proveedor anterior: la selección no se mezcla entre cuentas`, 'info')
}

window.selCuentaCxP = (id, codigo, nombre, isGroup) => {
  cxpSoltarSiCambiaCuenta(id)
  document.getElementById('cxp-cuenta-buscar').value = `${codigo} ${nombre}`
  document.getElementById('cxp-cuenta-id').value = id
  document.getElementById('cxp-cuenta-list').classList.add('hidden')
  document.getElementById('cxp-cuenta-es-grupo').value = isGroup ? codigo : ''
  cxpDDIndex = -1

  const rangoDiv = document.getElementById('cxp-rango-sub')
  if (isGroup) {
    rangoDiv.style.display = 'grid'
    const catalogo = window.catalogoCuentas || []
    const hijas = catalogo.filter(c => c.codigo.startsWith(codigo + '-'))
    const sufijos = hijas.map(c => c.codigo.split('-').pop()).sort()
    document.getElementById('cxp-sub-desde').value = sufijos[0] || '001'
    document.getElementById('cxp-sub-hasta').value = sufijos[sufijos.length - 1] || '999'
    document.getElementById('cxp-rango-info').textContent = `${hijas.length} subcuentas (${sufijos[0] || '?'} a ${sufijos[sufijos.length - 1] || '?'})`
  } else {
    rangoDiv.style.display = 'none'
  }
}

window.navCxPCuentaDD = (e) => {
  const list = document.getElementById('cxp-cuenta-list')
  if (list.classList.contains('hidden')) return
  const opts = list.querySelectorAll('.cxp-dd-opt')
  if (!opts.length) return
  if (e.key === 'ArrowDown') { e.preventDefault(); cxpDDIndex = Math.min(cxpDDIndex + 1, opts.length - 1); opts.forEach((o, i) => o.style.background = i === cxpDDIndex ? 'var(--bg3)' : ''); opts[cxpDDIndex].scrollIntoView({ block: 'nearest' }) }
  else if (e.key === 'ArrowUp') { e.preventDefault(); cxpDDIndex = Math.max(cxpDDIndex - 1, 0); opts.forEach((o, i) => o.style.background = i === cxpDDIndex ? 'var(--bg3)' : ''); opts[cxpDDIndex].scrollIntoView({ block: 'nearest' }) }
  else if (e.key === 'Enter') { e.preventDefault(); if (cxpDDIndex >= 0 && opts[cxpDDIndex]) opts[cxpDDIndex].dispatchEvent(new Event('mousedown')) }
  else if (e.key === 'Escape') { list.classList.add('hidden'); cxpDDIndex = -1 }
  else { cxpDDIndex = -1 }
}

// Close dropdown on outside click
document.addEventListener('click', (e) => {
  if (!e.target.closest('#cxp-cuenta-buscar') && !e.target.closest('#cxp-cuenta-list')) {
    document.getElementById('cxp-cuenta-list')?.classList.add('hidden')
  }
})

window.consultarCxP = async () => {
  const cuentaId = document.getElementById('cxp-cuenta-id').value
  const grupoCodigo = document.getElementById('cxp-cuenta-es-grupo').value
  const cuentaInput = document.getElementById('cxp-cuenta-buscar').value.trim()
  const codigoCuenta = cuentaInput.split(' ')[0]

  if (!cuentaId && !grupoCodigo) { toast('Seleccioná una cuenta contable', 'error'); return }

  // Determine which account codes to query
  let codigos = []
  if (grupoCodigo) {
    const subDesde = document.getElementById('cxp-sub-desde').value.trim()
    const subHasta = document.getElementById('cxp-sub-hasta').value.trim()
    const catalogo = window.catalogoCuentas || []
    codigos = catalogo
      .filter(c => c.codigo.startsWith(grupoCodigo + '-'))
      .filter(c => {
        const sufijo = c.codigo.split('-').pop()
        return (!subDesde || sufijo >= subDesde) && (!subHasta || sufijo <= subHasta)
      })
      .map(c => c.codigo)
    if (!codigos.length) { toast('No hay subcuentas en ese rango', 'error'); return }
  } else {
    codigos = [codigoCuenta]
  }

  const desde = document.getElementById('cxp-desde').value
  const hasta = document.getElementById('cxp-hasta').value
  const estadoFiltro = document.getElementById('cxp-estado-filtro').value

  const tbody = document.getElementById('tbody-cxp')
  tbody.innerHTML = '<tr><td colspan="8" style="text-align:center;padding:30px"><div class="spinner"></div></td></tr>'

  // Se lee por páginas de 1000. Sin esto, PostgREST corta en 1000 filas en
  // silencio: como ordena por id y el filtro de fecha se aplica DESPUÉS en el
  // navegador, los créditos con id alto (los más recientes) nunca llegaban,
  // aunque estuvieran dentro del rango de fechas. Fue por qué la partida #201
  // no aparecía pese a estar aprobada y ser un crédito. Mismo bug que se
  // arregló en Conciliación Puente.
  let data = [], error = null
  try {
    const PAGE = 1000
    for (let desde0 = 0; ; desde0 += PAGE) {
      const { data: chunk, error: e } = await sb.from('lineas_partida')
        .select('id, monto, tipo, cuenta_codigo, cuenta_nombre, descripcion, pagado, pagado_partida_num, partida:partidas_contables(id, numero_partida, fecha_partida, estado, descripcion, numero_documento)')
        .in('cuenta_codigo', codigos)
        .eq('tipo', 'credito')
        .order('id', { ascending: true })
        .range(desde0, desde0 + PAGE - 1)
      if (e) throw e
      data = data.concat(chunk || [])
      if (!chunk || chunk.length < PAGE) break
    }
  } catch (e) { error = e }
  if (error) { toast('Error: ' + error.message, 'error'); return }

  // Filter by date and estado
  cxpMovimientos = (data || []).filter(l => {
    if (!l.partida || l.partida.estado !== 'aprobada') return false
    if (desde && l.partida.fecha_partida < desde) return false
    if (hasta && l.partida.fecha_partida > hasta) return false
    if (estadoFiltro === 'pendiente' && l.pagado) return false
    if (estadoFiltro === 'pagado' && !l.pagado) return false
    return true
  })

  // Compras anuladas en Alpha: la importación hace su partida de DEVOLUCIÓN
  // (numero_documento DEV-<factura>), que debita la misma cuenta del proveedor por
  // el mismo monto. Esta pantalla solo lee créditos, así que el cargo seguía
  // saliendo "Pendiente" y sumando aunque en libros ya estaba en cero. Se saca el
  // cargo cuando su devolución aprobada lo compensa (misma cuenta y mismo monto).
  const ocultasAnul = await _cxpQuitarAnuladasConDevolucion(codigos)
  if (ocultasAnul) toast(`${ocultasAnul} cargo(s) de compras anuladas no se muestran: su devolución ya los dejó en cero`, 'info')

  await cxpPonerFacturas(cxpMovimientos)

  document.getElementById('cxp-filtro-rapido').classList.remove('hidden')
  restaurarCxPSeleccion()
  cxpSoloSel = false
  cxpFiltrados = [...cxpMovimientos]
  renderCxPTabla()
}

async function _cxpQuitarAnuladasConDevolucion(codigos) {
  const claveDe = (doc) => String(doc || '').trim().replace(/^ANUL-/, '')
  const claves = [...new Set(cxpMovimientos.map(l => claveDe(l.partida?.numero_documento)).filter(Boolean))]
  if (!claves.length) return 0
  // Devoluciones aprobadas de esas facturas
  const devs = []
  try {
    for (let i = 0; i < claves.length; i += 150) {
      const { data, error } = await sb.from('partidas_contables').select('id, numero_partida, numero_documento')
        .in('numero_documento', claves.slice(i, i + 150).map(k => 'DEV-' + k)).eq('estado', 'aprobada')
      if (error) throw error
      devs.push(...(data || []))
    }
    if (!devs.length) return 0
    // Sus débitos en las cuentas consultadas: "clave|cuenta|monto" → cuántos
    const docDe = {}; devs.forEach(d => { docDe[d.id] = String(d.numero_documento).slice(4) })
    const disponibles = {}
    const ids = devs.map(d => d.id)
    for (let i = 0; i < ids.length; i += 150) {
      const { data, error } = await sb.from('lineas_partida').select('partida_id, cuenta_codigo, monto')
        .in('partida_id', ids.slice(i, i + 150)).eq('tipo', 'debito').in('cuenta_codigo', codigos)
      if (error) throw error
      for (const l of data || []) {
        const k = `${docDe[l.partida_id]}|${l.cuenta_codigo}|${Math.round(Number(l.monto) * 100)}`
        disponibles[k] = (disponibles[k] || 0) + 1
      }
    }
    // Cada débito de devolución compensa UN cargo igual
    const antes = cxpMovimientos.length
    cxpMovimientos = cxpMovimientos.filter(l => {
      const k = `${claveDe(l.partida?.numero_documento)}|${l.cuenta_codigo}|${Math.round(Number(l.monto) * 100)}`
      if (disponibles[k] > 0) { disponibles[k]--; return false }
      return true
    })
    return antes - cxpMovimientos.length
  } catch (e) {
    console.error('[CxP devoluciones]', e)
    return 0
  }
}

// El filtro rápido combina DOS cosas en la misma caja:
//   "#3661"            → solo lo de esa partida (la del gasto o la que lo pagó)
//   "gasolina"         → lo de siempre: descripción / monto / cuenta
//   "#3661 gasolina"   → las dos a la vez, en cualquier orden
// El token "#N" se reconoce donde esté y se saca del texto libre; lo que sobra busca normal.
// El "#" es obligatorio para buscar por partida porque sin él un "500" traía las gasolineras
// de L.500 revueltas con la partida 500.
// N° de factura de cada cargo. Manda la factura registrada en compras que quedó
// enlazada a la partida (partida_id); si no hay, el número de documento de la
// partida, pero solo si trae dígitos: hay cientos guardadas con frases como
// "COMPROBANTE DE EGRESO", que no son un número de factura.
async function cxpPonerFacturas(lineas) {
  const pids = [...new Set((lineas || []).map(l => l.partida?.id).filter(Boolean))]
  const porPartida = {}
  try {
    for (let i = 0; i < pids.length; i += 200) {
      const { data } = await getSb().from('facturas_compras').select('partida_id, numero_factura').in('partida_id', pids.slice(i, i + 200))
      for (const f of data || []) {
        const n = String(f.numero_factura || '').trim()
        if (!n) continue
        const lista = porPartida[f.partida_id] = porPartida[f.partida_id] || []
        if (!lista.includes(n)) lista.push(n)
      }
    }
  } catch (e) { /* sin facturas de compras: queda el documento de la partida */ }
  for (const l of lineas || []) {
    const p = l.partida || {}
    const doc = String(p.numero_documento || '').trim()
    l._factura = (porPartida[p.id] || []).join(', ') || (/\d/.test(doc) ? doc : '')
  }
  return lineas
}

window.filtrarCxPTexto = () => {
  const raw = (document.getElementById('cxp-filtro-texto')?.value || '')
  const mPago = raw.match(/(?:^|\s)#\s*(\d+)(?=\s|$)/)
  const numPago = mPago ? mPago[1] : ''
  const texto = raw.replace(/(?:^|\s)#\s*\d+(?=\s|$)/, ' ').replace(/\s+/g, ' ').trim().toLowerCase()
  const numTexto = texto.replace(/[^\d]/g, '')
  const esPartida = (l, n) => n && (String((l.partida || {}).numero_partida || '') === n || String(l.pagado_partida_num || '') === n)
  let base = cxpMovimientos || []
  if (numPago) base = base.filter(l => esPartida(l, numPago))
  cxpFiltrados = !texto ? [...base] : base.filter(l => {
    const desc = ((l.descripcion || '') + ' ' + (l.partida?.descripcion || '')).toLowerCase()
    return desc.includes(texto) || String(l.monto).includes(texto) || (l.cuenta_codigo || '').includes(texto) || (l._factura || '').toLowerCase().includes(texto) || esPartida(l, numTexto)
  })
  // Al final, para que lo escrito en la caja busque DENTRO de las seleccionadas.
  if (cxpSoloSel) cxpFiltrados = cxpFiltrados.filter(l => cxpSeleccionados.has(l.id))
  renderCxPTabla()
}

// Click en el badge "Pagado · #3661": fija el filtro y deja el cursor listo para seguir
// escribiendo, para poder buscar dentro de ese pago sin perderlo.
window.cxpFiltrarPago = (num) => {
  const inp = document.getElementById('cxp-filtro-texto')
  if (!inp) return
  inp.value = '#' + num + ' '
  filtrarCxPTexto()
  inp.focus()
  inp.setSelectionRange(inp.value.length, inp.value.length)
  inp.scrollIntoView({ behavior: 'smooth', block: 'center' })
}

// Saca solo el "#N" y conserva lo que el usuario haya escrito además.
window.cxpQuitarFiltroPago = () => {
  const inp = document.getElementById('cxp-filtro-texto')
  if (!inp) return
  inp.value = inp.value.replace(/(?:^|\s)#\s*\d+(?=\s|$)/, ' ').replace(/\s+/g, ' ').trim()
  filtrarCxPTexto()
}

window.cxpSoloSeleccionadas = () => {
  cxpSoloSel = !cxpSoloSel
  filtrarCxPTexto()
}

// Si se vacio la seleccion con el modo puesto, la tabla quedaria vacia y el boton
// para salir escondido (updateSumaCxP esconde todo cuando no hay nada marcado).
function cxpSoloSelAuto () {
  if (cxpSoloSel && !cxpSeleccionados.size) { cxpSoloSel = false; filtrarCxPTexto() }
}

// El boton se pinta desde dos lados: el repintado normal y el atajo de tabla vacia de
// renderCxPTabla, que se salta updateSumaCxP. Con el modo puesto se queda a la vista
// aunque no haya nada que mostrar, porque es la unica salida.
function cxpPintarBotonSolo (hayMarcadas) {
  const b = document.getElementById('btn-solo-sel-cxp')
  if (!b) return
  b.style.display = (hayMarcadas || cxpSoloSel) ? 'inline-flex' : 'none'
  b.innerHTML = '<svg class=ico aria-hidden=true><use href=#i-eye></use></svg> ' +
    (cxpSoloSel ? 'Ver todas' : 'Ver solo las seleccionadas')
  b.style.color = cxpSoloSel ? 'var(--gold)' : ''
}

// Lista de los pagos que aparecen en lo consultado, con su total y cuántas líneas cubrió.
// Sale de las líneas ya cargadas: no consulta nada, así que refleja el rango de fechas y
// el estado que estén filtrados arriba. Si un pago cubrió líneas fuera de ese rango,
// aquí va a verse incompleto — por eso el aviso al pie del modal.
window.cxpVerPagos = () => {
  const fmt = v => (v || 0).toLocaleString('es-HN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  const mapa = new Map()
  ;(cxpMovimientos || []).forEach(l => {
    if (!l.pagado || !l.pagado_partida_num) return
    const k = String(l.pagado_partida_num)
    const it = mapa.get(k) || { num: k, n: 0, total: 0, fecha: '' }
    it.n++
    it.total += parseFloat(l.monto) || 0
    const f = (l.partida || {}).fecha_partida || ''
    if (f && (!it.fecha || f > it.fecha)) it.fecha = f
    mapa.set(k, it)
  })
  const pagos = [...mapa.values()].sort((a, b) => (parseInt(b.num, 10) || 0) - (parseInt(a.num, 10) || 0))
  const sinNum = (cxpMovimientos || []).filter(l => l.pagado && !l.pagado_partida_num).length
  if (!pagos.length && !sinNum) { toast('En lo consultado no hay líneas pagadas', 'info'); return }
  const filas = pagos.map(p => `<tr style="cursor:pointer" onclick="this.closest('.cxp-modal-ov').remove();cxpFiltrarPago('${p.num}')">
      <td style="padding:6px 8px;color:var(--gold);font-family:var(--mono)">#${p.num}</td>
      <td style="padding:6px 8px;text-align:right">${p.n}</td>
      <td style="padding:6px 8px;text-align:right;font-family:var(--mono)">L. ${fmt(p.total)}</td>
      <td style="padding:6px 8px;color:var(--text3);font-size:11px">último gasto ${p.fecha || '—'}</td>
    </tr>`).join('')
  const totGeneral = pagos.reduce((s, p) => s + p.total, 0)
  cxpModal('💵 Pagos en lo consultado', `
    <div style="font-size:12px;color:var(--text2);margin-bottom:8px">Tocá un pago para ver únicamente las líneas que cubrió.</div>
    <div style="max-height:340px;overflow:auto;border:0.5px solid var(--border);border-radius:8px">
      <table style="width:100%;font-size:12px;border-collapse:collapse">
        <thead><tr style="color:var(--text3)">
          <th style="padding:4px 8px;text-align:left">Partida de pago</th>
          <th style="padding:4px 8px;text-align:right">Líneas</th>
          <th style="padding:4px 8px;text-align:right">Total</th>
          <th style="padding:4px 8px;text-align:left"></th></tr></thead>
        <tbody>${filas}</tbody></table></div>
    <div style="display:flex;justify-content:space-between;margin-top:10px;font-size:12px">
      <span>${pagos.length} pago(s)</span><b style="font-family:var(--mono)">L. ${fmt(totGeneral)}</b></div>
    ${sinNum ? `<div style="font-size:11px;color:var(--amber-fg,#f5c451);margin-top:8px">⚠️ Hay ${sinNum} línea(s) marcadas como pagadas sin número de partida de pago: son anteriores a que se guardara ese dato y no se pueden agrupar acá.</div>` : ''}
    <div style="font-size:11px;color:var(--text3);margin-top:8px">Solo cuenta las líneas del rango de fechas y el estado que consultaste arriba. Si un pago cubrió gastos fuera de ese rango, el total de acá va a salir incompleto.</div>`)
}

// ── ORDEN DE LA TABLA ──
// Se ordena SOLO al pintar, sobre una copia. cxpFiltrados no se toca porque es el mismo
// array del que salen la antigüedad y la suma de seleccionados, y reordenarlo en sitio
// haría que esos cálculos dependan del último click en un encabezado.
// Arranca en fecha descendente: el listado viene ordenado por id de línea, que no tiene
// nada que ver con la fecha del gasto.
let cxpOrden = { campo: 'fecha', asc: false }

window.ordenarCxP = (campo) => {
  if (cxpOrden.campo === campo) cxpOrden.asc = !cxpOrden.asc
  else cxpOrden = { campo, asc: (campo !== 'fecha' && campo !== 'monto') }  // texto: A→Z; fecha y monto: mayor primero
  renderCxPTabla()
}

function cxpValorOrden(l, campo) {
  const p = l.partida || {}
  switch (campo) {
    case 'fecha':   return p.fecha_partida || ''          // ISO yyyy-mm-dd: ordena bien como texto
    case 'partida': return parseInt(p.numero_partida, 10) || 0
    case 'cuenta':  return l.cuenta_codigo || ''
    case 'factura': return String(l._factura || '')
    case 'desc':    return String(l.descripcion || p.descripcion || '').toLowerCase()
    case 'monto':   return parseFloat(l.monto) || 0
    case 'estado':  return l.pagado ? 1 : 0
    default:        return ''
  }
}

function cxpAplicarOrden(arr) {
  if (!cxpOrden.campo) return arr
  const dir = cxpOrden.asc ? 1 : -1
  return [...arr].sort((a, b) => {
    const A = cxpValorOrden(a, cxpOrden.campo), B = cxpValorOrden(b, cxpOrden.campo)
    if (A < B) return -1 * dir
    if (A > B) return 1 * dir
    // Empate (mismo día, mismo monto): la partida desempata para que el orden sea estable
    // entre repintados y no baile al marcar un check.
    const pa = parseInt((a.partida || {}).numero_partida, 10) || 0
    const pb = parseInt((b.partida || {}).numero_partida, 10) || 0
    return pa - pb
  })
}

function cxpPintarFlechas() {
  document.querySelectorAll('[data-cxp-sort]').forEach(th => {
    const span = th.querySelector('.cxp-arrow')
    if (!span) return
    span.textContent = (th.getAttribute('data-cxp-sort') === cxpOrden.campo) ? (cxpOrden.asc ? ' ▲' : ' ▼') : ''
    span.style.color = 'var(--gold)'
  })
}

function renderCxPTabla() {
  const tbody = document.getElementById('tbody-cxp')
  const fmt = v => (v || 0).toLocaleString('es-HN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

  cxpPintarFlechas()

  if (!cxpFiltrados.length) {
    tbody.innerHTML = '<tr><td colspan="8" style="text-align:center;padding:40px;color:var(--text3)">No hay movimientos</td></tr>'
    document.getElementById('btn-generar-pago').style.display = 'none'
    // Este retorno se salta updateSumaCxP, así que los botones de acción hay que
    // esconderlos acá también: sin filas a la vista no hay nada que marcar.
    const btnYa = document.getElementById('btn-marcar-ya-pagado')
    if (btnYa) btnYa.style.display = 'none'
    cxpPintarBotonSolo(cxpSeleccionados.size > 0)
    return
  }

  tbody.innerHTML = cxpAplicarOrden(cxpFiltrados).map(l => {
    const p = l.partida
    const isChecked = cxpSeleccionados.has(l.id)
    return `<tr style="${l.pagado ? 'opacity:0.5' : ''}">
      <td><input type="checkbox" class="cxp-check" data-id="${l.id}" data-monto="${l.monto}" onchange="toggleCxPCheck(this)" ${isChecked ? 'checked' : ''} ${l.pagado ? 'disabled' : ''}></td>
      <td>${p.fecha_partida}</td>
      <td style="color:var(--gold)">${p.numero_partida || '—'}</td>
      <td style="font-family:var(--mono);font-size:11px;white-space:nowrap">${l._factura ? escAttr(l._factura) : '<span style="color:var(--text3)">—</span>'}</td>
      <td style="font-family:var(--mono);font-size:11px">${l.cuenta_codigo}</td>
      <td style="max-width:300px">${l.descripcion || p.descripcion || '—'}</td>
      <td style="text-align:right;font-family:var(--mono);font-weight:500">L. ${fmt(l.monto)}</td>
      <td>${l.pagado
        ? (l.pagado_partida_num
            ? `<span class="badge badge-on" style="cursor:pointer" title="Ver todas las líneas pagadas con la partida #${l.pagado_partida_num}" onclick="cxpFiltrarPago('${l.pagado_partida_num}')">Pagado · #${l.pagado_partida_num}</span>`
            : '<span class="badge badge-on" title="Pagado (sin número de partida registrado)">Pagado</span>')
        : '<span class="badge badge-amber">Pendiente</span>'}</td>
    </tr>`
  }).join('')

  renderCxPAntiguedad()
  cxpResumenFiltroPago()
  updateSumaCxP()
}

// Barra de resumen del pago filtrado. Si además hay texto escrito, muestra el total REAL
// del pago y cuánto de eso se está viendo: si solo mostrara lo visible, el total cambiaría
// al escribir y ya no serviría para cuadrar contra el pago.
function cxpResumenFiltroPago() {
  const cont = document.getElementById('cxp-resumen-pago')
  if (!cont) return
  const raw = document.getElementById('cxp-filtro-texto')?.value || ''
  const mPago = raw.match(/(?:^|\s)#\s*(\d+)(?=\s|$)/)
  if (!mPago) { cont.innerHTML = ''; cont.style.display = 'none'; return }
  const num = mPago[1]
  const fmt = v => (v || 0).toLocaleString('es-HN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  const suma = arr => arr.reduce((s, l) => s + (parseFloat(l.monto) || 0), 0)
  const todas = (cxpMovimientos || []).filter(l => String(l.pagado_partida_num || '') === num)
  const delGasto = (cxpMovimientos || []).filter(l => String((l.partida || {}).numero_partida || '') === num)
  const hayTexto = raw.replace(/(?:^|\s)#\s*\d+(?=\s|$)/, ' ').trim() !== ''
  const partes = []
  if (todas.length) partes.push(`<span>Pagado con la partida <b style="color:var(--gold)">#${num}</b>: <b>${todas.length}</b> línea(s) · <b style="font-family:var(--mono)">L. ${fmt(suma(todas))}</b></span>`)
  if (delGasto.length) partes.push(`<span style="color:var(--text2)">Registrado en la partida <b style="color:var(--gold)">#${num}</b>: <b>${delGasto.length}</b> línea(s) · <b style="font-family:var(--mono)">L. ${fmt(suma(delGasto))}</b></span>`)
  if (!partes.length) partes.push(`<span style="color:var(--text3)">Ninguna línea de lo consultado corresponde a la partida #${num}.</span>`)
  if (hayTexto) partes.push(`<span style="color:var(--blue,#60a5fa)">Mostrando <b>${cxpFiltrados.length}</b> · <b style="font-family:var(--mono)">L. ${fmt(suma(cxpFiltrados))}</b> (filtrado por texto)</span>`)
  cont.style.display = 'flex'
  cont.innerHTML = partes.join('') + `<button class="btn btn-ghost" onclick="cxpQuitarFiltroPago()" style="font-size:11px;padding:4px 10px;margin-left:auto">✕ Quitar filtro de pago</button>`
}

// ── ANTIGÜEDAD DE LO PENDIENTE ──
// Aproximado para saber cuánto de la deuda es reciente y cuánto lleva tiempo.
// Se cuenta desde la fecha de la PARTIDA (cuándo se registró el gasto), no
// desde un vencimiento: estas líneas no lo guardan. Para una tarjeta eso es una
// referencia de antigüedad del consumo, no mora real contra el estado de cuenta.
// Solo suma lo PENDIENTE; lo ya pagado no es deuda.
function renderCxPAntiguedad() {
  const cont = document.getElementById('cxp-antiguedad')
  if (!cont) return
  const fmt = v => (v || 0).toLocaleString('es-HN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  const pend = (cxpFiltrados || []).filter(l => !l.pagado)
  if (!pend.length) { cont.innerHTML = ''; return }

  const hoy = new Date(); hoy.setHours(0, 0, 0, 0)
  const dias = (f) => {
    const d = new Date(String(f) + 'T00:00:00')
    return isNaN(d) ? 0 : Math.floor((hoy - d) / 86400000)
  }
  const tramos = [
    { lbl: 'Hasta 30 días', test: d => d <= 30,            color: 'var(--green,#16a34a)', n: 0, t: 0 },
    { lbl: '31 a 60 días',  test: d => d > 30 && d <= 60,  color: 'var(--gold,#d4a017)',  n: 0, t: 0 },
    { lbl: '61 a 90 días',  test: d => d > 60 && d <= 90,  color: '#f59e0b',              n: 0, t: 0 },
    { lbl: 'Más de 90 días',test: d => d > 90,             color: 'var(--red,#c62828)',   n: 0, t: 0 },
  ]
  let total = 0
  pend.forEach(l => {
    const d = dias(l.partida?.fecha_partida)
    const m = parseFloat(l.monto) || 0
    total += m
    const t = tramos.find(x => x.test(d))
    if (t) { t.n++; t.t += m }
  })
  const r2 = n => Math.round(n * 100) / 100
  const hasta30 = tramos[0].t
  const masDe30 = r2(total - hasta30)

  cont.innerHTML = `
    <div style="background:var(--bg3);border-radius:8px;padding:12px;margin-bottom:12px">
      <div style="display:flex;justify-content:space-between;align-items:baseline;flex-wrap:wrap;gap:8px;margin-bottom:10px">
        <div style="font-weight:600;font-size:13px">Pendiente por antigüedad <span style="font-weight:400;color:var(--text3);font-size:11px">· ${pend.length} movimiento(s) · desde la fecha de la partida</span></div>
        <div style="font-family:var(--mono);font-size:15px;font-weight:700;color:var(--gold,#d4a017)">L. ${fmt(r2(total))}</div>
      </div>
      <div style="display:flex;gap:16px;flex-wrap:wrap;margin-bottom:10px">
        <div><span style="font-size:11px;color:var(--text3)">Hasta 30 días</span><br>
          <span style="font-family:var(--mono);font-size:14px;font-weight:600;color:var(--green,#16a34a)">L. ${fmt(r2(hasta30))}</span></div>
        <div><span style="font-size:11px;color:var(--text3)">Más de 30 días</span><br>
          <span style="font-family:var(--mono);font-size:14px;font-weight:600;color:var(--red,#c62828)">L. ${fmt(masDe30)}</span></div>
      </div>
      <table style="width:100%;font-size:12px">
        <tbody>${tramos.map(t => `
          <tr>
            <td style="padding:3px 0"><span style="display:inline-block;width:8px;height:8px;border-radius:2px;background:${tcol(t.color,'bg')};margin-right:6px"></span>${t.lbl}</td>
            <td style="text-align:center;color:var(--text3);width:60px">${t.n}</td>
            <td style="text-align:right;font-family:var(--mono);width:130px">L. ${fmt(r2(t.t))}</td>
            <td style="text-align:right;color:var(--text3);width:52px">${total ? Math.round(t.t / total * 100) : 0}%</td>
          </tr>`).join('')}</tbody>
      </table>
      <div style="font-size:10px;color:var(--text3);margin-top:8px">Aproximado: cuenta días desde que se registró el gasto, no desde el corte de la tarjeta.</div>
    </div>`
}

window.toggleCxPCheck = (cb) => {
  const id = cb.dataset.id
  const monto = parseFloat(cb.dataset.monto) || 0
  if (cb.checked) {
    cxpSeleccionados.add(id)
    cxpMontos[id] = monto
  } else {
    cxpSeleccionados.delete(id)
    delete cxpMontos[id]
  }
  guardarCxPSeleccion()
  updateSumaCxP()
  cxpSoloSelAuto()
}

window.toggleAllCxP = (checked) => {
  document.querySelectorAll('.cxp-check:not(:disabled)').forEach(cb => {
    cb.checked = checked
    const id = cb.dataset.id
    const monto = parseFloat(cb.dataset.monto) || 0
    if (checked) {
      cxpSeleccionados.add(id)
      cxpMontos[id] = monto
    } else {
      cxpSeleccionados.delete(id)
      delete cxpMontos[id]
    }
  })
  guardarCxPSeleccion()
  updateSumaCxP()
  cxpSoloSelAuto()
}

window.limpiarSelCxP = () => {
  if (!confirm('¿Limpiar toda la selección?')) return
  cxpSeleccionados = new Set()
  cxpMontos = {}
  cxpSeleccionActiva = null
  guardarCxPSeleccion()
  document.querySelectorAll('.cxp-check').forEach(cb => cb.checked = false)
  updateSumaCxP()
  cxpSoloSelAuto()
}

window.updateSumaCxP = () => {
  let suma = 0
  let count = cxpSeleccionados.size
  let noHallados = 0
  // Try from loaded movimientos first, fallback to stored montos
  if (cxpMovimientos.length) {
    const vivos = new Set()
    cxpMovimientos.forEach(l => {
      if (cxpSeleccionados.has(l.id)) {
        suma += parseFloat(l.monto) || 0
        cxpMontos[l.id] = parseFloat(l.monto) || 0
        vivos.add(l.id)
      }
    })
    // Los IDs seleccionados que no están en la consulta actual no suman nada.
    // Antes se ignoraban en silencio y el pago salía corto sin que nadie lo viera.
    noHallados = count - vivos.size
  } else {
    // Use stored montos when movimientos not loaded
    cxpSeleccionados.forEach(id => {
      suma += cxpMontos[id] || 0
    })
  }
  suma = Math.round(suma * 100) / 100
  const fmt = v => v.toLocaleString('es-HN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  const faltan = noHallados
    ? ` <span style="color:var(--red);font-size:11px">⚠️ ${noHallados} sin encontrar (no se van a pagar)</span>`
    : ''
  document.getElementById('cxp-suma-sel').innerHTML = `Seleccionados: L. ${fmt(suma)} (${count - noHallados}${noHallados ? ` de ${count}` : ''})${faltan}${cxpSeleccionActiva ? ` · <span style="color:var(--blue);font-size:11px">📂 ${cxpSeleccionActiva.nombre}</span>` : ''}`
  document.getElementById('btn-generar-pago').style.display = count > 0 ? 'inline-flex' : 'none'
  const btnYaPagado = document.getElementById('btn-marcar-ya-pagado')
  if (btnYaPagado) btnYaPagado.style.display = count > 0 ? 'inline-flex' : 'none'
  const btnLimpiar = document.getElementById('btn-limpiar-sel-cxp')
  if (btnLimpiar) btnLimpiar.style.display = count > 0 ? 'inline-flex' : 'none'
  const btnGuardar = document.getElementById('btn-guardar-sel-cxp')
  if (btnGuardar) btnGuardar.style.display = count > 0 ? 'inline-flex' : 'none'
  cxpPintarBotonSolo(count > 0)
}

// ═══════════════ Conciliación CxP contra estado de cuenta (Ficohsa CSV / BAC txt) ═══════════════
window.cxpArchivoEstado = (input) => {
  const file = input.files && input.files[0]
  input.value = ''
  if (!file) return
  if (!cxpMovimientos || !cxpMovimientos.length) { toast('Primero consultá las cuentas por pagar', 'error'); return }
  const esPDF = /\.pdf$/i.test(file.name) || file.type === 'application/pdf'
  const reader = new FileReader()
  reader.onload = async (e) => {
    let parsed
    try { parsed = esPDF ? await cxpParsePDF(e.target.result) : cxpParseEstado(String(e.target.result || '')) }
    catch (err) { toast('No se pudo leer el archivo: ' + (err.message || err), 'error'); return }
    cxpAplicarConciliacion(parsed)
  }
  if (esPDF) reader.readAsArrayBuffer(file)
  else reader.readAsText(file, 'ISO-8859-1')   // latin1 sirve para Ficohsa (ISO-8859) y BAC (ASCII)
}

function cxpAplicarConciliacion(parsed) {
  const items = parsed.items || []
  if (!items.length) { toast('No se encontraron movimientos en el archivo (¿formato correcto?)', 'error'); return }
  const cargos = items.filter(x => x.tipo === 'cargo')
  const res = cxpConciliarEstado(cargos)
  res.abonos = items.filter(x => x.tipo === 'abono')
  res.pagos = items.filter(x => x.tipo === 'pago')
  res.saldoAnterior = parsed.saldoAnterior
  res.cargos = cargos
  res.control = parsed.control || {}
  // Selección FRESCA: partimos de cero para no arrastrar marcas viejas/persistidas.
  cxpSeleccionados = new Set()
  cxpMontos = {}
  cxpSeleccionActiva = null
  res.matched.forEach(m => { cxpSeleccionados.add(m.lineId); cxpMontos[m.lineId] = m.monto })
  const ft = document.getElementById('cxp-filtro-texto'); if (ft) ft.value = ''
  cxpSoloSel = false
  cxpFiltrados = [...cxpMovimientos]
  renderCxPTabla()
  guardarCxPSeleccion()
  updateSumaCxP()
  cxpResumenConciliacion(res)
}

// Parser de PDF de tarjeta (usa pdf.js). Reconstruye filas por posición (x,y) y clasifica
// Lempiras vs Dólares por el borde derecho del monto (el más cercano al header).
//
// Lee los formatos de BAC (A y B) y el de Ficohsa (C) con el mismo recorrido:
//   C) Ficohsa → Fecha | Comprobante | Detalle | CAT | Lempiras | Dólares, montos con la
//      moneda pegada (L31,791.00, -L12,642.60, $13.99) y el resumen a dos columnas.
//   A) "Transacciones del periodo"  → Fecha | Concepto | Local | Dólares
//      Fecha completa dd/mm/yyyy en la primera columna. Es el que se usaba hasta ahora.
//   B) "Estado de cuenta" (QEM)     → No. de referencia | Fecha | Concepto | Lempiras | Dólares
//      La primera columna es la REFERENCIA y la fecha viene abreviada y SIN AÑO ("AGO/01").
//      Algunas sucursales solo pueden descargar este.
// Diferencias del formato B que obligaron a generalizar el parser:
//   · la fecha no está en line[0] y no trae año → se deduce de "Fecha de Corte"
//   · los montos en dólares traen "$" adelante  → isAmt tiene que aceptarlo
//   · los pagos traen el signo AL FINAL ("102,536.51-") → isAmt tiene que aceptarlo
//   · los acentos vienen partidos en items sueltos (D + ó + lares) → el header no se
//     puede ubicar buscando la palabra "Dólares" como un solo item
//   · la tabla de financiamientos de la última página no tiene fecha → se descarta sola
// Las tarjetas adicionales (****-****-****-7550, etc.) NO se separan: son extensiones de
// la misma tarjeta y la cuenta por pagar es una sola. Sus filas de encabezado no traen
// fecha, así que se descartan solas.
async function cxpParsePDF(arrayBuffer) {
  const lib = window.pdfjsLib
  if (!lib) throw new Error('el lector de PDF no cargó; recargá la página e intentá de nuevo')
  try { lib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js' } catch (e) {}
  const pdf = await lib.getDocument({ data: arrayBuffer }).promise
  // Montos válidos: 1,583.10 · -66136.42 · $864.29 · 102,536.51- (signo al final = BAC QEM)
  // Ficohsa pega la moneda al monto: L31,791.00 / -L12,642.60
  const isAmt = s => /^-?[$L]?[\d,]+\.\d{2}-?$/.test(String(s).trim())
  const items = []
  let saldoAntHNL = null, saldoAntUSD = null, xLempR = null, xDolR = null
  let corteMes = null, corteAnio = null, ctrlHNL = null, ctrlUSD = null
  let ficoCompras = null, ficoCargos = null, ficoFinanc = null   // totales del bloque de movimientos de Ficohsa (control de lectura)
  // Ficohsa trae una tabla "FINANCIAMIENTOS" (compras a plazos) CON fecha de desembolso: no son
  // cargos del período (la cuota del mes ya viene en los movimientos). Se ignora hasta el
  // siguiente "MOVIMIENTO DE CUENTA".
  let enFinanciamientos = false
  for (let p = 1; p <= pdf.numPages; p++) {
    const page = await pdf.getPage(p)
    const tc = await page.getTextContent()
    const rows = new Map()
    tc.items.forEach(it => {
      const s = (it.str || '').trim(); if (!s) return
      const x = it.transform[4], y = Math.round(it.transform[5]), w = it.width || 0
      if (!rows.has(y)) rows.set(y, [])
      rows.get(y).push({ x, x1: x + w, s })
    })
    const ys = [...rows.keys()].sort((a, b) => b - a)   // arriba → abajo
    for (const y of ys) {
      const line = rows.get(y).sort((a, b) => a.x - b.x)
      if (!line.length) continue
      const txt = line.map(i => i.s).join(' ')
      // Encabezado de columnas (sirve para los dos formatos). En el QEM "Dólares" viene
      // partido en varios items, así que el borde derecho se toma del último item.
      if (/\bFecha\b/i.test(txt) && /(Lempiras|Local)/i.test(txt) && /lares/i.test(txt)) {
        const L = line.find(i => /^(Lempiras|Local)$/i.test(i.s)); if (L) xLempR = L.x1
        const D = line.find(i => /^D[oó]lares$/i.test(i.s))
        xDolR = D ? D.x1 : line[line.length - 1].x1
        continue
      }
      // Fecha de corte: es la que le da el AÑO a las fechas abreviadas del formato QEM.
      // Acepta "24-AGO-2026" (QEM) y "Fecha de corte: 03/09/2026" (Transacciones).
      if (corteMes == null && /fecha de corte/i.test(txt)) {
        let m = txt.match(/(\d{1,2})-([A-Za-z]{3})-(\d{4})/)
        if (m && CXP_MES3[m[2].toUpperCase()]) { corteMes = CXP_MES3[m[2].toUpperCase()]; corteAnio = +m[3] }
        else if ((m = txt.match(/(\d{1,2})\/(\d{2})\/(\d{4})/))) { corteMes = +m[2]; corteAnio = +m[3] }
        continue
      }
      // Total declarado por el banco. Se usa solo para AVISAR si la lectura quedó corta;
      // nunca para corregir nada en silencio.
      if (ctrlHNL == null && /compras\s*\+\s*otros cargos/i.test(txt)) {
        const a = line.filter(i => isAmt(i.s)).map(i => Math.abs(cxpNum(i.s))).filter(v => v > 0)
        if (a.length) { ctrlHNL = a[0]; if (a.length > 1) ctrlUSD = a[1] }
        continue
      }
      if (/saldo anterior|previous balance/i.test(txt)) {
        // Solo los montos a la DERECHA de la etiqueta: Ficohsa pone en la misma fila, a la
        // izquierda, "Pago de contado: L162,895.08" (otra columna) y se tomaba ese.
        const iLbl = line.findIndex(i => /saldo anterior|previous balance/i.test(i.s))
        const amts = line.slice(iLbl >= 0 ? iLbl + 1 : 0).filter(i => isAmt(i.s)).map(i => Math.abs(cxpNum(i.s))).filter(v => v > 0)
        if (saldoAntHNL == null && amts.length) { saldoAntHNL = amts[0]; if (amts.length > 1) saldoAntUSD = amts[1] }
        continue
      }
      // ── Ubicar la fecha de la fila ──
      // Formato A: dd/mm/yyyy en la primera columna.
      // Formato B: "AGO/01" dentro de las primeras 3 columnas (después de la referencia).
      // Ficohsa: el total declarado viene como "+ TOTAL DE COMPRAS Y RETIROS" y "+ TOTAL DE CARGOS,
      // COMISIONES E INTERESES" (los "TOTAL DE TARJETA ... + TOTAL DE COMPRAS" son subtotales por tarjeta).
      if (/^FINANCIAMIENTOS$/i.test(txt.trim())) { enFinanciamientos = true; continue }
      if (/MOVIMIENTO DE CUENTA/i.test(txt)) { enFinanciamientos = false; continue }
      if (enFinanciamientos) continue
      if (/^\+\s*TOTAL DE (COMPRAS Y RETIROS|CARGOS|FINANCIAMIENTOS)/i.test(txt)) {
        const hnl = line.filter(i => /^-?L/.test(i.s) && isAmt(i.s)).map(i => Math.abs(cxpNum(i.s)))[0] || 0
        const usd = line.filter(i => /^-?\$/.test(i.s) && isAmt(i.s)).map(i => Math.abs(cxpNum(i.s)))[0] || 0
        if (/COMPRAS/i.test(txt)) ficoCompras = { hnl, usd }
        else if (/FINANCIAMIENTOS/i.test(txt)) ficoFinanc = { hnl, usd }
        else ficoCargos = { hnl, usd }
        continue
      }
      let iF = -1, fechaISO = ''
      if (/^\d{2}\/\d{2}\/\d{4}$/.test(line[0].s)) { iF = 0; fechaISO = cxpFechaISO(line[0].s) }
      else {
        const k = line.findIndex(i => CXP_RE_MESDIA.test(i.s))
        if (k >= 0 && k <= 2) { iF = k; fechaISO = cxpFechaMesDia(line[k].s, corteMes, corteAnio) }
      }
      if (iF < 0 || !fechaISO) continue
      const amtItems = line.filter(i => isAmt(i.s))
      if (!amtItems.length) continue   // p. ej. "SOCIO LIFEMILES: 2021..." trae fecha pero no monto
      // Puede haber 2 montos por fila (Local + Dólares). Tomamos el de la columna correcta:
      // Local si es > 0, si no el de Dólares. El "$" manda; si no hay, decide el header.
      let localV = 0, dolarV = 0
      amtItems.forEach(a => {
        const v = Math.abs(cxpNum(a.s))
        const esUSD = /^\s*-?\$/.test(a.s) ? true
          : /^\s*-?L/.test(a.s) ? false
          : (xLempR != null && xDolR != null) ? Math.abs(a.x1 - xDolR) < Math.abs(a.x1 - xLempR)
          : a.x1 > 505
        if (esUSD) dolarV = Math.max(dolarV, v); else localV = Math.max(localV, v)
      })
      let monto, moneda
      if (localV > 0) { monto = localV; moneda = 'HNL' }
      else if (dolarV > 0) { monto = dolarV; moneda = 'USD' }
      else continue
      const firstAmtIdx = line.findIndex(i => isAmt(i.s))
      const mid = line.slice(iF + 1, firstAmtIdx).map(i => i.s).join(' ').replace(/\s+/g, ' ').trim()
      const desc = (iF === 0 ? mid.replace(/^\d{4,}\s+/, '').trim() : mid) || mid
      // La referencia del QEM es el único identificador único por transacción: hay cargos
      // idénticos (mismo día, comercio y monto) que solo se distinguen por ella.
      const ref = iF > 0 ? line.slice(0, iF).map(i => i.s).join(' ').replace(/\s+/g, ' ').trim() : ''
      items.push({ fecha: fechaISO, desc, ref, monto, moneda, tipo: cxpTipoMov(desc) })
    }
  }
  if (ctrlHNL == null && (ficoCompras || ficoCargos || ficoFinanc)) {
    const r2 = v => Math.round(v * 100) / 100
    ctrlHNL = r2((ficoCompras?.hnl || 0) + (ficoCargos?.hnl || 0) + (ficoFinanc?.hnl || 0))
    ctrlUSD = r2((ficoCompras?.usd || 0) + (ficoCargos?.usd || 0) + (ficoFinanc?.usd || 0))
  }
  return { items, saldoAnterior: { hnl: saldoAntHNL, usd: saldoAntUSD }, control: { hnl: ctrlHNL, usd: ctrlUSD } }
}

// pago = lo que la empresa abonó (se ignora en el match); abono = devoluciones/bonos de la tarjeta (crédito); resto = cargo
const CXP_PAT_PAGO = /gracias por su pago|pago con cheque|su pago recibido|pago recibido/i
const CXP_PAT_ABONO = /\bbono\b|devoluc|reverso|nota de cr[eé]dito|reintegro/i
function cxpTipoMov(desc) { return CXP_PAT_PAGO.test(desc) ? 'pago' : CXP_PAT_ABONO.test(desc) ? 'abono' : 'cargo' }
function cxpSaldoAnterior(t) {
  for (const line of t.split(/\r?\n/)) {
    if (/previous balance|saldo anterior/i.test(line)) {
      const amts = line.split('|').map(s => Math.abs(cxpNum(s))).filter(v => v > 0)
      return { hnl: amts.length ? Math.round(amts[0] * 100) / 100 : null, usd: amts.length > 1 ? Math.round(amts[1] * 100) / 100 : null }
    }
  }
  return { hnl: null, usd: null }
}
function cxpParseEstado(t) {
  const ficohsa = /moneda local/i.test(t) || /número de tarjeta de cr/i.test(t)
  const pipey = t.split(/\r?\n/).some(l => (l.match(/\|/g) || []).length >= 3)
  let items = ficohsa ? cxpParseFicohsa(t) : (pipey ? cxpParseBAC(t) : cxpParseFicohsa(t))
  if (!items.length && !ficohsa) items = cxpParseBAC(t)
  return { items, saldoAnterior: cxpSaldoAnterior(t) }
}
function cxpNum(s) { const n = parseFloat(String(s == null ? '' : s).replace(/[^0-9.\-]/g, '')); return isNaN(n) ? 0 : n }
function cxpFechaISO(d) { const m = String(d).trim().match(/^(\d{2})\/(\d{2})\/(\d{4})$/); return m ? `${m[3]}-${m[2]}-${m[1]}` : '' }

// El "Estado de cuenta" de BAC trae la fecha abreviada y SIN AÑO: JUL/25, AGO/01.
const CXP_MES3 = { ENE: 1, FEB: 2, MAR: 3, ABR: 4, MAY: 5, JUN: 6, JUL: 7, AGO: 8, SEP: 9, SET: 9, OCT: 10, NOV: 11, DIC: 12 }
const CXP_RE_MESDIA = /^(ENE|FEB|MAR|ABR|MAY|JUN|JUL|AGO|SEP|SET|OCT|NOV|DIC)\/(\d{1,2})$/i
// El año se deduce de la fecha de corte: el ciclo TERMINA en el corte, así que un mes
// posterior al del corte solo puede ser del año anterior (corte de enero → cargos de diciembre).
// Sin fecha de corte se usa el mes actual, que es lo más cercano a la realidad al subir el archivo.
function cxpFechaMesDia(s, corteMes, corteAnio) {
  const m = String(s).trim().match(CXP_RE_MESDIA)
  if (!m) return ''
  const mes = CXP_MES3[m[1].toUpperCase()], dia = parseInt(m[2], 10)
  if (!mes || !(dia >= 1 && dia <= 31)) return ''
  let anio = corteAnio, mc = corteMes
  if (!anio || !mc) { const h = new Date(); anio = h.getFullYear(); mc = h.getMonth() + 1 }
  if (mes > mc) anio -= 1
  return `${anio}-${String(mes).padStart(2, '0')}-${String(dia).padStart(2, '0')}`
}
function cxpCSVLine(line) {
  const out = []; let cur = '', q = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (ch === '"') { if (q && line[i + 1] === '"') { cur += '"'; i++ } else q = !q }
    else if (ch === ',' && !q) { out.push(cur); cur = '' }
    else cur += ch
  }
  out.push(cur); return out
}
function cxpParseFicohsa(t) {
  const lines = t.split(/\r?\n/)
  const start = lines.findIndex(l => /^Fecha\s*,.*moneda local/i.test(l))
  const out = []
  for (let i = (start >= 0 ? start + 1 : 0); i < lines.length; i++) {
    const line = lines[i]; if (!line || !line.trim()) continue
    const f = cxpCSVLine(line)
    if (f.length < 5) continue
    const fecha = (f[0] || '').trim()
    if (!/^\d{2}\/\d{2}\/\d{4}$/.test(fecha)) continue
    const desc = (f[2] || '').trim()
    const tipo = cxpTipoMov(desc)
    const local = Math.abs(cxpNum(f[3])), dolar = Math.abs(cxpNum(f[4]))
    if (local > 0) out.push({ fecha: cxpFechaISO(fecha), desc, monto: local, moneda: 'HNL', tipo })
    else if (dolar > 0) out.push({ fecha: cxpFechaISO(fecha), desc, monto: dolar, moneda: 'USD', tipo })
  }
  return out
}
function cxpParseBAC(t) {
  const out = []
  t.split(/\r?\n/).forEach(line => {
    const f = line.split('|')
    if (f.length < 4) return
    const fecha = (f[0] || '').trim()
    if (!/^\d{2}\/\d{2}\/\d{4}$/.test(fecha)) return
    const desc = (f[1] || '').trim()
    const tipo = cxpTipoMov(desc)
    const local = Math.abs(cxpNum(f[2])), dolar = Math.abs(cxpNum(f[3]))
    if (local > 0) out.push({ fecha: cxpFechaISO(fecha), desc, monto: local, moneda: 'HNL', tipo })
    else if (dolar > 0) out.push({ fecha: cxpFechaISO(fecha), desc, monto: dolar, moneda: 'USD', tipo })
  })
  return out
}
function cxpTokens(s) { return [...new Set(String(s || '').toLowerCase().split(/[^a-z0-9áéíóúñ]+/i).filter(w => w.length >= 3))] }
function cxpOverlap(a, b) { const B = new Set(b); return a.reduce((n, w) => n + (B.has(w) ? 1 : 0), 0) }
function cxpDias(a, b) { if (!a || !b) return 999; return Math.abs((new Date(a) - new Date(b)) / 86400000) }

// Palabras que aparecen en casi todos los cargos y no identifican nada. Sin esta lista,
// "francisco" (de FRANCISCO MOR) o "para" bastaban para dar por buena una coincidencia.
const CXP_RUIDO = new Set(['francisco','tegucigal','tegucigalpa','comayague','comayaguela','distrito',
  'para','con','los','las','del','por','sus','una','uno_','sde','inc','cia','honduras','sucursal'])
// Palabras con peso real: descarta el ruido y los números sueltos (horas, correlativos).
function cxpTokensUtiles(toks) { return (toks || []).filter(w => !CXP_RUIDO.has(w) && !/^\d+$/.test(w)) }
function cxpOverlapReal(a, b) { return cxpOverlap(cxpTokensUtiles(a), cxpTokensUtiles(b)) }

// Umbrales del emparejamiento automático. Un candidato que no los cumple NO se empareja:
// el cargo queda pendiente para revisión manual. Es preferible más trabajo a mano que
// una atribución equivocada (se detectaron cargos tomados de otra tarjeta y con 42 días
// de diferencia porque antes se elegía "el mejor candidato" aunque fuera malo).
const CXP_MAX_DIAS = 3      // la fecha de la partida debe caer dentro de ±3 días del cargo
const CXP_MIN_PALABRAS = 1  // y compartir al menos una palabra significativa

// Igualdad de montos en CENTAVOS ENTEROS. Con `Math.abs(a - b) < 0.01` el punto flotante
// daba por iguales 199.99 y 200.00: Math.abs(200 - 199.99) = 0.009999999999990905, que es
// menor que 0.01. Así un cargo de 199.99 llegó a emparejarse con una línea de 200.00.
const cxpCent = v => Math.round((parseFloat(v) || 0) * 100)
function cxpMismoMonto(a, b) { return cxpCent(a) === cxpCent(b) }
// Extrae los montos en dólares que aparecen tras "$" en la descripción (con o sin coma de miles)
function cxpDolares(desc) {
  const out = []; const re = /\$\s*([\d.,]+)/g; let m
  while ((m = re.exec(String(desc || '')))) {
    const v = parseFloat(m[1].replace(/,/g, ''))
    if (!isNaN(v) && v > 0) out.push(Math.round(v * 100) / 100)
  }
  return out
}

// Match 1:1. HNL: por monto exacto. USD: por el valor en $ hallado en la descripción.
function cxpConciliarEstado(cargos) {
  const pool = (cxpMovimientos || []).filter(l => !l.pagado).map(l => {
    const descRaw = (l.descripcion || (l.partida && l.partida.descripcion) || '')
    return {
      id: l.id,
      monto: Math.round((parseFloat(l.monto) || 0) * 100) / 100,
      descTok: cxpTokens(descRaw),
      dolares: cxpDolares(descRaw),
      fecha: (l.partida && l.partida.fecha_partida) || '',
      // Para poder señalar en el reporte cuál fue la línea que estuvo cerca y no
      // pasó el filtro: sin la partida hay que buscarla a mano por monto.
      part: (l.partida && l.partida.numero_partida) || '',
      desc: String(descRaw).replace(/\s+/g, ' ').trim(),
      cuenta: l.cuenta_codigo || ''
    }
  })
  const usados = new Set(), matched = [], cargosSinMatch = []
  cargos.forEach(c => {
    const cm = Math.round(c.monto * 100) / 100
    const cand = (c.moneda === 'USD')
      ? pool.filter(p => !usados.has(p.id) && p.dolares.some(d => cxpMismoMonto(d, cm)))
      : pool.filter(p => !usados.has(p.id) && cxpMismoMonto(p.monto, cm))
    if (!cand.length) { cargosSinMatch.push(c); return }
    const cTok = cxpTokens(c.desc)

    // Filtro DURO: además del monto, la fecha tiene que estar dentro de ±3 días y
    // tiene que haber al menos una palabra significativa en común. Antes esto solo
    // puntuaba, y como se elegía siempre al mejor candidato, un cargo sin ninguna
    // relación se emparejaba igual con tal de que el monto coincidiera.
    const validos = cand.filter(p =>
      cxpDias(c.fecha, p.fecha) <= CXP_MAX_DIAS &&
      cxpOverlapReal(cTok, p.descTok) >= CXP_MIN_PALABRAS)

    if (!validos.length) {
      // El candidato más cercano en fecha: se reporta para que la búsqueda manual
      // arranque de algún lado en vez de rastrear el monto por toda la contabilidad.
      const cerca = cand.map(p => ({ d: cxpDias(c.fecha, p.fecha), o: cxpOverlapReal(cTok, p.descTok), p }))
        .sort((x, y) => x.d - y.d)[0]
      cargosSinMatch.push({ ...c,
        _motivo: cerca
          ? `monto igual pero ${cerca.d > CXP_MAX_DIAS ? `${Math.round(cerca.d)} días de diferencia` : 'sin palabras en común'}`
          : 'sin monto igual',
        _candPart:   cerca ? cerca.p.part : '',
        _candFecha:  cerca ? cerca.p.fecha : '',
        _candCuenta: cerca ? cerca.p.cuenta : '',
        _candDesc:   cerca ? cerca.p.desc : '',
        _candDias:   cerca ? Math.round(cerca.d) : '' })
      return
    }

    // Entre los válidos, el de fecha más cercana; a igualdad, el de más palabras en común.
    let best = null, bestScore = -Infinity
    validos.forEach(p => {
      const ov = cxpOverlapReal(cTok, p.descTok)
      const dd = cxpDias(c.fecha, p.fecha)
      const score = ov * 3 + (CXP_MAX_DIAS - dd)
      if (score > bestScore) { bestScore = score; best = p }
    })
    usados.add(best.id)
    matched.push({ lineId: best.id, monto: best.monto, cargo: c })
  })
  const lineasSinMatch = pool.filter(p => !usados.has(p.id))
  return { matched, cargosSinMatch, lineasSinMatch }
}

function cxpResumenConciliacion(res) {
  window.__cxpSinMatch = res.cargosSinMatch || []
  window.__cxpConciliadas = (res.matched || []).map(m => {
    const l = (cxpMovimientos || []).find(x => x.id === m.lineId) || {}
    return {
      partida: (l.partida && l.partida.numero_partida) || '',
      cuenta: l.cuenta_codigo || '',
      fecha: (l.partida && l.partida.fecha_partida) || '',
      descripcion: l.descripcion || (l.partida && l.partida.descripcion) || '',
      monto: Math.round((parseFloat(l.monto) || m.monto || 0) * 100) / 100
    }
  })
  const fmt = v => (v || 0).toLocaleString('es-HN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  const totMatch = res.matched.reduce((s, m) => s + m.monto, 0)
  const sumC = (arr, cur) => (arr || []).filter(x => x.moneda === cur).reduce((s, x) => s + x.monto, 0)
  const pagoHNL = sumC(res.pagos, 'HNL'), pagoUSD = sumC(res.pagos, 'USD')
  const abonoHNL = sumC(res.abonos, 'HNL'), abonoUSD = sumC(res.abonos, 'USD')
  const saldo = res.saldoAnterior || { hnl: null, usd: null }
  window.__cxpCuadre = { saldoHNL: saldo.hnl, saldoUSD: saldo.usd, pagoHNL, pagoUSD, abonoHNL, abonoUSD }
  window.__cxpAbonos = res.abonos || []
  const bloque = (titulo, sim, cur, saldoV, pagoV, abonoV, editable) => `
      <div style="font-weight:600;font-size:10px;letter-spacing:.5px;color:var(--text3);margin:8px 0 2px">${titulo}</div>
      <div style="display:flex;justify-content:space-between;align-items:center;padding:2px 0"><span>Saldo anterior</span>
        ${saldoV != null ? `<b style="font-family:var(--mono)">${sim} ${fmt(saldoV)}</b>` : (editable ? `<input id="cxp-saldo-ant" type="text" placeholder="escribilo (no viene en el CSV)" oninput="cxpCuadreCalc(this.value)" style="width:170px;text-align:right;padding:3px 6px;background:var(--bg2);border:0.5px solid var(--border);border-radius:5px;color:var(--text);font-family:var(--mono)">` : '<b style="font-family:var(--mono);color:var(--text3)">—</b>')}</div>
      <div style="display:flex;justify-content:space-between;padding:2px 0"><span>Pagos (gracias por su pago)</span><b style="font-family:var(--mono)">${sim} ${fmt(pagoV)}</b></div>
      <div style="display:flex;justify-content:space-between;padding:2px 0;color:var(--text3)"><span>Devoluciones / bonos (abonos)</span><b style="font-family:var(--mono)">${sim} ${fmt(abonoV)}</b></div>
      <div id="cxp-verdict-${cur}" style="margin-top:6px">${cxpCuadreVerdict(saldoV, pagoV, sim)}</div>`
  const hayUSD = pagoUSD > 0 || abonoUSD > 0 || saldo.usd != null
  // Verificación de LECTURA (no de contabilidad): los cargos que se leyeron del PDF tienen
  // que sumar lo que el propio estado declara en "Compras + Otros cargos". Si no cuadra, el
  // parser se saltó filas y el resultado no sirve: hay que avisarlo antes de que se use.
  const ctrl = res.control || {}
  const leidoHNL = sumC(res.cargos, 'HNL') - abonoHNL
  const leidoUSD = sumC(res.cargos, 'USD') - abonoUSD
  const ctrlLinea = (decl, leido, sim) => {
    if (decl == null) return ''
    const d = Math.round((decl - leido) * 100) / 100
    return Math.abs(d) < 0.01
      ? `<div style="color:var(--green-fg,#86efac);padding:2px 0">✓ Lectura completa (${sim}): los cargos leídos suman ${sim} ${fmt(leido)}, igual que el estado.</div>`
      : `<div style="color:var(--amber-fg,#f5c451);padding:2px 0">⚠️ La lectura del PDF no cuadra (${sim}): leído ${sim} ${fmt(leido)} vs ${sim} ${fmt(decl)} declarado · diferencia ${sim} ${fmt(d)}. Faltan cargos por leer — no uses este resultado.</div>`
  }
  const ctrlHtml = (ctrl.hnl != null || ctrl.usd != null) ? `
      <div style="font-weight:600;font-size:10px;letter-spacing:.5px;color:var(--text3);margin:10px 0 2px">LECTURA DEL ARCHIVO</div>
      ${ctrlLinea(ctrl.hnl, leidoHNL, 'L.')}${ctrlLinea(ctrl.usd, leidoUSD, '$')}` : ''
  const cuadreHtml = `
    <div style="background:var(--bg3,#151515);border:0.5px solid var(--border);border-radius:8px;padding:12px 14px;margin-bottom:14px;font-size:12px">
      <div style="font-weight:600;margin-bottom:2px">🧮 Cuadre del estado</div>
      ${bloque('LEMPIRAS', 'L.', 'hnl', saldo.hnl, pagoHNL, abonoHNL, true)}
      ${hayUSD ? bloque('DÓLARES', '$', 'usd', saldo.usd, pagoUSD, abonoUSD, false) : ''}
      ${ctrlHtml}
    </div>`
  const filasSin = res.cargosSinMatch.map(c => `<tr><td style="padding:4px 8px">${c.fecha || '—'}</td><td style="padding:4px 8px">${(c.desc || '').slice(0, 44)}</td><td style="padding:4px 8px;text-align:right;font-family:var(--mono)">${c.moneda === 'USD' ? '$' : 'L.'} ${fmt(c.monto)}</td></tr>`).join('')
  const html = `
    <div style="display:flex;gap:12px;flex-wrap:wrap;margin-bottom:14px">
      <div style="flex:1;min-width:130px;background:rgba(34,197,94,.12);border:1px solid rgba(34,197,94,.4);border-radius:8px;padding:10px 14px">
        <div style="font-size:22px;font-weight:700;color:var(--green-fg,#86efac)">${res.matched.length}</div>
        <div style="font-size:11px;color:var(--text3)">líneas conciliadas · L. ${fmt(totMatch)}</div></div>
      <div style="flex:1;min-width:130px;background:rgba(240,165,0,.12);border:1px solid rgba(240,165,0,.4);border-radius:8px;padding:10px 14px">
        <div style="font-size:22px;font-weight:700;color:var(--amber-fg,#f5c451)">${res.cargosSinMatch.length}</div>
        <div style="font-size:11px;color:var(--text3)">cargos del estado sin registrar en CxP</div></div>
      <div style="flex:1;min-width:130px;background:rgba(120,113,108,.12);border:1px solid rgba(120,113,108,.4);border-radius:8px;padding:10px 14px">
        <div style="font-size:22px;font-weight:700;color:var(--text,#d6d3d1)">${res.lineasSinMatch.length}</div>
        <div style="font-size:11px;color:var(--text3)">líneas CxP no están en el estado</div></div>
    </div>
    ${cuadreHtml}
    <div style="margin-bottom:12px"><button onclick="cxpExportSinMatch()" class="btn btn-ghost" style="font-size:12px;padding:7px 12px;color:var(--green)">📥 Bajar a Excel (conciliadas · sin registrar · bonos)</button></div>
    ${res.cargosSinMatch.length ? `<div style="font-size:12px;color:var(--text2);margin-bottom:6px">⚠️ Cargos del estado que <b>no</b> tienen línea en CxP (revisá si falta registrarlos):</div>
      <div style="max-height:260px;overflow:auto;border:0.5px solid var(--border);border-radius:8px">
        <table style="width:100%;font-size:12px;border-collapse:collapse"><thead><tr style="color:var(--text3)"><th style="padding:4px 8px;text-align:left">Fecha</th><th style="padding:4px 8px;text-align:left">Descripción</th><th style="padding:4px 8px;text-align:right">Monto</th></tr></thead><tbody>${filasSin}</tbody></table></div>` : '<div style="font-size:12px;color:var(--green-fg,#86efac)">✓ Todos los cargos del estado tienen su línea en CxP.</div>'}
    <div style="font-size:11px;color:var(--text3);margin-top:12px">Las líneas conciliadas quedaron marcadas. Revisá, ajustá si hace falta, y usá "Guardar selección" o "Generar pago".</div>`
  cxpModal('🔗 Resultado de la conciliación', html)
}
window.cxpExportSinMatch = () => {
  const sin = window.__cxpSinMatch || []
  const con = window.__cxpConciliadas || []
  if (!sin.length && !con.length && !(window.__cxpAbonos || []).length) { toast('Nada para exportar', 'info'); return }
  const r2 = v => Math.round((v || 0) * 100) / 100
  const wb = window.XLSX.utils.book_new()

  // Hoja 1: Conciliadas (para cuadrar el pago contra la contabilidad)
  const rCon = con.map(x => ({
    'N° Partida': x.partida || '',
    'Cuenta': x.cuenta || '',
    'Fecha': x.fecha || '',
    'Descripción': String(x.descripcion || '').replace(/\s+/g, ' ').trim(),
    'Monto (L.)': r2(x.monto)
  }))
  const totCon = r2(rCon.reduce((s, r) => s + (r['Monto (L.)'] || 0), 0))
  rCon.push({ 'N° Partida': '', 'Cuenta': '', 'Fecha': '', 'Descripción': 'TOTAL', 'Monto (L.)': totCon })
  const wsCon = window.XLSX.utils.json_to_sheet(rCon.length ? rCon : [{ 'N° Partida': '', 'Cuenta': '', 'Fecha': '', 'Descripción': '(ninguna)', 'Monto (L.)': 0 }])
  wsCon['!cols'] = [{ wch: 12 }, { wch: 14 }, { wch: 12 }, { wch: 46 }, { wch: 15 }]
  window.XLSX.utils.book_append_sheet(wb, wsCon, 'Conciliadas')

  // Hoja 2: Cargos del estado sin línea en CxP (para que el auxiliar busque las facturas)
  const rSin = sin.map(c => ({
    'Fecha': c.fecha || '',
    'Descripción': String(c.desc || '').replace(/\s+/g, ' ').trim(),
    'Moneda': c.moneda || 'HNL',
    'Monto': r2(c.monto),
    'Por qué no se emparejó': c._motivo || 'sin línea con ese monto en CxP',
    'Partida candidata': c._candPart || '',
    'Fecha candidata': c._candFecha || '',
    'Días dif.': c._candDias === 0 ? 0 : (c._candDias || ''),
    'Cuenta candidata': c._candCuenta || '',
    'Descripción candidata': c._candDesc || ''
  }))
  const totHNL = r2(sin.filter(c => c.moneda !== 'USD').reduce((s, c) => s + (c.monto || 0), 0))
  const totUSD = r2(sin.filter(c => c.moneda === 'USD').reduce((s, c) => s + (c.monto || 0), 0))
  rSin.push({ 'Fecha': '', 'Descripción': 'TOTAL HNL', 'Moneda': 'HNL', 'Monto': totHNL })
  if (sin.some(c => c.moneda === 'USD')) rSin.push({ 'Fecha': '', 'Descripción': 'TOTAL USD', 'Moneda': 'USD', 'Monto': totUSD })
  const wsSin = window.XLSX.utils.json_to_sheet(rSin.length ? rSin : [{ 'Fecha': '', 'Descripción': '(ninguno)', 'Moneda': '', 'Monto': 0 }])
  wsSin['!cols'] = [{ wch: 12 }, { wch: 50 }, { wch: 8 }, { wch: 14 }, { wch: 38 }, { wch: 11 }, { wch: 13 }, { wch: 9 }, { wch: 13 }, { wch: 48 }]
  window.XLSX.utils.book_append_sheet(wb, wsSin, 'Cargos sin registrar')

  // Hoja 3: Bonos/devoluciones + pago adelantado (valores a registrar para cuadrar la partida)
  const cu = window.__cxpCuadre || {}
  const abonos = window.__cxpAbonos || []
  const rAj = abonos.map(c => ({ 'Tipo': 'Bono / Devolución', 'Fecha': c.fecha || '', 'Descripción': String(c.desc || '').replace(/\s+/g, ' ').trim(), 'Moneda': c.moneda || 'HNL', 'Monto': r2(c.monto) }))
  const addAdel = (saldo, pago, mon) => { if (saldo == null || isNaN(saldo)) return; const d = r2((pago || 0) - saldo); if (d > 0.01) rAj.push({ 'Tipo': 'Pago adelantado', 'Fecha': '', 'Descripción': 'Excedente de pagos sobre saldo anterior', 'Moneda': mon, 'Monto': d }) }
  addAdel(cu.saldoHNL, cu.pagoHNL, 'HNL')
  addAdel(cu.saldoUSD, cu.pagoUSD, 'USD')
  if (rAj.length) {
    const wsAj = window.XLSX.utils.json_to_sheet(rAj)
    wsAj['!cols'] = [{ wch: 18 }, { wch: 12 }, { wch: 44 }, { wch: 8 }, { wch: 14 }]
    window.XLSX.utils.book_append_sheet(wb, wsAj, 'Bonos y ajustes')
  }

  window.XLSX.writeFile(wb, `CxP_conciliacion_${new Date().toISOString().slice(0, 10)}.xlsx`)
  window.logDescarga?.('Conciliación de Cuentas por Pagar (Excel)', ``)
}

function cxpCuadreVerdict(saldoAnt, totPago, simbolo) {
  const fmt = v => (v || 0).toLocaleString('es-HN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  const sim = simbolo || 'L.'
  if (saldoAnt == null || isNaN(saldoAnt)) return '<span style="color:var(--text3)">Escribí el saldo anterior para verificar el cuadre.</span>'
  const diff = Math.round((totPago - saldoAnt) * 100) / 100
  if (Math.abs(diff) < 0.01) return '<span style="color:var(--green-fg,#86efac)">✓ Los pagos cubren exactamente el saldo anterior.</span>'
  if (diff > 0) return `<span style="color:#93c5fd">Los pagos superan el saldo anterior → <b>Pago adelantado: ${sim} ${fmt(diff)}</b> (va en el Excel)</span>`
  return `<span style="color:var(--amber-fg,#f5c451)">⚠️ Los pagos no cubren el saldo anterior → falta <b>${sim} ${fmt(-diff)}</b></span>`
}
window.cxpCuadreCalc = (val) => {
  const el = document.getElementById('cxp-verdict-hnl'); if (!el) return
  const has = val && String(val).trim() !== ''
  const s = has ? cxpNum(val) : null
  if (window.__cxpCuadre) window.__cxpCuadre.saldoHNL = s
  el.innerHTML = cxpCuadreVerdict(s, (window.__cxpCuadre || {}).pagoHNL || 0, 'L.')
}

function cxpModal(titulo, html) {
  const ov = document.createElement('div')
  ov.className = 'cxp-modal-ov'
  ov.style.cssText = 'position:fixed;inset:0;z-index:2000;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.6)'
  ov.addEventListener('click', e => { if (e.target === ov) ov.remove() })
  ov.innerHTML = `<div style="background:var(--bg2,#1c1c1c);border:0.5px solid var(--border,#3a3a3a);border-radius:12px;max-width:640px;width:92vw;max-height:88vh;overflow:auto;padding:18px 20px">
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px">
      <div style="font-weight:600">${titulo}</div>
      <button onclick="this.closest('.cxp-modal-ov').remove()" style="background:none;border:0;color:var(--text2);font-size:18px;cursor:pointer">✕</button></div>
    ${html}</div>`
  document.body.appendChild(ov)
}

// ── Marcar cargos como YA pagados, sin crear asiento ──
// Antes la única forma de sacar un cargo de la lista era "Generar pago", que
// siempre crea una partida con su débito. Cuando alguien la usaba para
// regularizar un cargo viejo que YA estaba dentro del monto de un pago
// anterior, la plata se descontaba dos veces: así apareció la partida 4712,
// de un solo movimiento, con el mismo monto y la misma fecha que un cargo que
// la 1736 ya había pagado. Esto solo mueve las marcas; no toca la
// contabilidad. Queda en la bitácora, porque es una corrección a mano.
window.cxpMarcarYaPagado = () => {
  if (!cxpSeleccionados.size) return
  const fmt = v => (v || 0).toLocaleString('es-HN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  const visibles = new Set(cxpMovimientos.map(m => m.id))
  const ids = Array.from(cxpSeleccionados).filter(id => visibles.has(id))
  const fuera = cxpSeleccionados.size - ids.length
  if (!ids.length) { toast('Ninguno de los cargos seleccionados está a la vista', 'error'); return }
  const lineas = cxpMovimientos.filter(l => ids.includes(l.id))
  const yaPagados = lineas.filter(l => l.pagado).length
  const suma = lineas.reduce((s, l) => s + (parseFloat(l.monto) || 0), 0)

  cxpModal('✓ Marcar como ya pagado', `
    <div style="font-size:12px;color:var(--text2);line-height:1.7">
      Esto enlaza <b>${ids.length}</b> cargo(s) por <b style="font-family:var(--mono);color:var(--gold)">L. ${fmt(suma)}</b>
      a una partida de pago <b>que ya existe</b>, y los saca de la lista de pendientes.
      <div style="margin-top:8px;color:var(--green)">No crea ninguna partida ni ningún asiento. La contabilidad no se toca.</div>
      ${fuera ? `<div style="margin-top:8px;color:var(--amber)">⚠️ ${fuera} seleccionado(s) no están a la vista y se omiten.</div>` : ''}
      ${yaPagados ? `<div style="margin-top:8px;color:var(--amber)">⚠️ ${yaPagados} ya figuran como pagados; se les cambiará el enlace.</div>` : ''}
    </div>
    <div style="margin-top:14px">
      <label style="font-size:11px;color:var(--text3);text-transform:uppercase;letter-spacing:1px">N° de la partida de pago</label>
      <input id="cxp-ya-num" type="text" inputmode="numeric" placeholder="ej. 1736"
        style="width:100%;margin-top:6px;padding:9px 12px;background:var(--bg3);border:0.5px solid var(--border);border-radius:var(--radius);color:var(--text);font-family:var(--mono);outline:none">
      <div id="cxp-ya-aviso" style="font-size:11px;margin-top:8px;color:var(--text3)">Tiene que ser la partida donde esa plata ya salió.</div>
    </div>
    <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:16px">
      <button class="btn btn-ghost" onclick="this.closest('.cxp-modal-ov').remove()" style="font-size:12px;padding:7px 14px">Cancelar</button>
      <button class="btn btn-gold" id="cxp-ya-ok" onclick="cxpConfirmarYaPagado()" style="font-size:12px;padding:7px 14px">Marcar</button>
    </div>`)
  setTimeout(() => document.getElementById('cxp-ya-num')?.focus(), 50)
  window._cxpYaIds = ids
}

window.cxpConfirmarYaPagado = async () => {
  const num = (document.getElementById('cxp-ya-num')?.value || '').trim()
  const aviso = document.getElementById('cxp-ya-aviso')
  const btn = document.getElementById('cxp-ya-ok')
  const ids = window._cxpYaIds || []
  const di = (txt, color) => { if (aviso) { aviso.textContent = txt; aviso.style.color = `var(--${color})` } }
  if (!/^\d+$/.test(num)) { di('Escribí el número de la partida de pago.', 'red'); return }
  if (!ids.length) { di('No hay cargos que marcar.', 'red'); return }

  btn.disabled = true; btn.textContent = 'Verificando...'
  // La partida tiene que existir y estar aprobada: enlazar a un borrador o a
  // una anulada deja el cargo colgando de algo que no pagó nada.
  const { data: p, error: pErr } = await sb.from('partidas_contables')
    .select('id, numero_partida, estado, fecha_partida, descripcion')
    .eq('numero_partida', num).maybeSingle()
  if (pErr) { di('Error al buscar la partida: ' + pErr.message, 'red'); btn.disabled = false; btn.textContent = 'Marcar'; return }
  if (!p) { di(`No existe la partida #${num}.`, 'red'); btn.disabled = false; btn.textContent = 'Marcar'; return }
  if (p.estado !== 'aprobada') { di(`La partida #${num} está en "${p.estado}". Solo se puede enlazar a una aprobada.`, 'red'); btn.disabled = false; btn.textContent = 'Marcar'; return }

  btn.textContent = 'Marcando...'
  const { error } = await sb.from('lineas_partida')
    .update({ pagado: true, pagado_at: new Date().toISOString(), pagado_partida_num: num })
    .in('id', ids)
  if (error) { di('Error al marcar: ' + error.message, 'red'); btn.disabled = false; btn.textContent = 'Marcar'; return }

  logActividad('cxp_marcado_pagado', 'cuentas_pagar',
    `${ids.length} cargo(s) marcados como pagados con la partida #${num} (sin asiento) · ${String(p.descripcion || '').substring(0, 80)}`, p.id)
  document.querySelector('.cxp-modal-ov')?.remove()
  window._cxpYaIds = null
  cxpSeleccionados = new Set()
  cxpMontos = {}
  guardarCxPSeleccion()
  toast(`${ids.length} cargo(s) enlazados a la partida #${num} ✓`, 'success')
  consultarCxP()
}

window.generarPagoCxP = async () => {
  if (!cxpSeleccionados.size) return
  // Solo se paga lo que está a la vista. Una línea seleccionada que ya no aparece en
  // la consulta actual (otro proveedor, otro filtro) no puede entrar al pago: así fue
  // como la partida #5648 terminó enlazando facturas de un proveedor distinto.
  const _visibles = new Set(cxpMovimientos.map(m => m.id))
  const ids = Array.from(cxpSeleccionados).filter(id => _visibles.has(id))
  const _fuera = cxpSeleccionados.size - ids.length
  if (_fuera) {
    if (!confirm(`${_fuera} factura(s) seleccionada(s) no están en la consulta actual (otro proveedor u otro filtro).\n\nSe van a EXCLUIR del pago. Solo se pagarán las ${ids.length} que ves en pantalla.\n\n¿Continuar?`)) return
  }
  if (!ids.length) { toast('Ninguna de las facturas seleccionadas está en la consulta actual', 'error'); return }
  let suma = 0
  cxpMovimientos.filter(l => cxpSeleccionados.has(l.id)).forEach(l => { suma += parseFloat(l.monto) || 0 })
  suma = Math.round(suma * 100) / 100

  // Group selected amounts by cuenta_codigo
  const porCuenta = {}
  cxpMovimientos.filter(l => cxpSeleccionados.has(l.id)).forEach(l => {
    const k = (l.cuenta_codigo || '').trim()
    if (!porCuenta[k]) porCuenta[k] = { codigo: k, nombre: l.cuenta_nombre, total: 0, items: [] }
    porCuenta[k].total = Math.round((porCuenta[k].total + (parseFloat(l.monto) || 0)) * 100) / 100
    porCuenta[k].items.push(l)
  })

  const fmt = v => v.toLocaleString('es-HN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  const cuentasDetalle = Object.values(porCuenta).map(c => `${c.codigo} ${c.nombre}: L.${fmt(c.total)}`).join('\n')

  if (!confirm(`¿Generar partida de pago en borrador?\n\nCuentas:\n${cuentasDetalle}\n\nTotal: L. ${fmt(suma)}\n\nSe creará una partida borrador con los débitos. Vos cargás la forma de pago (crédito).`)) return

  // Si no viene de una selección cargada, se busca una guardada y sin pagar que
  // tenga exactamente estas mismas facturas: guardar y generar el pago enseguida
  // (o después de recargar) igual la enlaza, sin tener que ir a "Selecciones guardadas".
  if (!cxpSeleccionActiva?.id) {
    const { data: pend } = await getSb().from('cxp_selecciones')
      .select('id, nombre, fecha_pago, notas, linea_ids').is('pagado_partida_num', null)
    const mismo = (lista) => { const s = new Set(lista || []); return s.size === cxpSeleccionados.size && [...cxpSeleccionados].every(id => s.has(id)) }
    const hallada = (pend || []).find(p => mismo(p.linea_ids))
    if (hallada) cxpSeleccionActiva = { id: hallada.id, nombre: hallada.nombre, fecha_pago: hallada.fecha_pago, notas: hallada.notas || '' }
  }

  // Get next partida number (atómico)
  const nuevoNumero = await window.siguienteNumeroPartida()

  // Descripción: si el pago salió de una selección guardada, solo su nombre
  // ("SELECCIÓN SOL Y CAR · 4 MOVIMIENTOS"); si no, a quién se le paga
  // (el auxiliar del proveedor, con su código).
  const nombreCta = (c) => ((window.catalogoCuentas || []).find(x => String(x.codigo).trim() === c.codigo)?.nombre || c.nombre || '').trim()
  const cuentasStr = Object.values(porCuenta).map(c => `${nombreCta(c)} (${c.codigo})`.trim()).join(', ')
  const descripcion = (cxpSeleccionActiva?.nombre
    ? `SELECCIÓN ${cxpSeleccionActiva.nombre.trim()} · ${ids.length} MOVIMIENTOS`
    : `PAGO CXP ${cuentasStr} · ${ids.length} MOVIMIENTOS`).toUpperCase()

  // Create partida as borrador
  const { data: partida, error: pErr } = await sb.from('partidas_contables').insert({
    centro_costo_id: null,
    numero_partida: nuevoNumero,
    generada_por: currentProfile.id,
    fecha_partida: localDateStr(),
    estado: 'borrador',
    total: suma,
    descripcion,
    tipo_origen: 'otro'
  }).select('id').single()

  if (pErr) { toast('Error creando partida: ' + pErr.message, 'error'); return }

  // Insert debit lines (one per cuenta)
  const lineas = Object.values(porCuenta).map(c => {
    const cta = (window.catalogoCuentas || []).find(x => String(x.codigo).trim() === c.codigo)
    return {
      partida_id: partida.id,
      cuenta_id: cta?.id || null,
      cuenta_codigo: c.codigo,
      cuenta_nombre: cta?.nombre || c.nombre,
      tipo: 'debito',
      monto: c.total,
      descripcion: `PAGO ${nombreCta(c)} · ${c.items.length} CARGOS`.toUpperCase(),
      aplica_fiscal: true
    }
  })

  // Add empty credit line placeholder
  lineas.push({
    partida_id: partida.id,
    cuenta_codigo: '',
    cuenta_nombre: '',
    tipo: 'credito',
    monto: suma,
    descripcion: 'FORMA DE PAGO (editar)',
    aplica_fiscal: true
  })

  const { error: lErr } = await sb.from('lineas_partida').insert(lineas)
  if (lErr) { toast('Error en líneas: ' + lErr.message, 'error'); return }

  // Opción A: NO marcar pagado todavía. Solo enlazar los cargos con la partida de pago.
  // El pagado=true se pone cuando la partida de pago se APRUEBA (ver _sincronizarPagoCxP).
  await sb.from('lineas_partida').update({ pagado_partida_num: nuevoNumero }).in('id', ids)

  // Enlazar la selección programada (si se generó desde una guardada) para que, al
  // aprobar la partida, quede marcada "pagada" y salga de "programados (pendientes)".
  if (cxpSeleccionActiva?.id) {
    await getSb().from('cxp_selecciones').update({ pagado_partida_num: nuevoNumero }).eq('id', cxpSeleccionActiva.id)
  }

  toast(`Partida #${nuevoNumero} creada como borrador · L. ${fmt(suma)}. Editala, cargá la forma de pago y aprobala: ahí los cargos quedan pagados.`, 'success')
  cxpSeleccionActiva = null
  cxpSeleccionados = new Set()
  cxpMontos = {}
  guardarCxPSeleccion()
  consultarCxP()
}

// ── Opción A: confirmar/revertir un pago CxP según el estado de su partida ──
// Marca (o desmarca) los cargos saldados por la partida de pago #numero, y
// sincroniza el estado de la selección programada enlazada. No-op si esa
// partida no es de pago CxP (nadie la enlaza), así que es seguro llamarla
// en cualquier aprobación/anulación.
async function _sincronizarPagoCxP(numero, pagar) {
  if (!numero) return
  try {
    if (pagar) {
      await getSb().from('lineas_partida')
        .update({ pagado: true, pagado_at: new Date().toISOString() })
        .eq('pagado_partida_num', numero).eq('pagado', false)
      await getSb().from('cxp_selecciones')
        .update({ estado: 'pagado' })
        .eq('pagado_partida_num', numero).eq('estado', 'pendiente')
    } else {
      await getSb().from('lineas_partida')
        .update({ pagado: false, pagado_at: null })
        .eq('pagado_partida_num', numero).eq('pagado', true)
      await getSb().from('cxp_selecciones')
        .update({ estado: 'pendiente' })
        .eq('pagado_partida_num', numero).eq('estado', 'pagado')
    }
  } catch (e) { console.error('[_sincronizarPagoCxP]', e) }
}

window.openGuardarSelCxP = () => {
  if (!cxpSeleccionados.size) return
  const fmt = v => v.toLocaleString('es-HN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  // El resumen cuenta SOLO las líneas que existen en la consulta actual.
  // Antes sumaba todo cxpMontos, así que las líneas muertas (partida editada,
  // ID cambiado) inflaban el total: si además el usuario ya las había vuelto a
  // marcar a mano, el mismo movimiento se contaba dos veces.
  const vivos = cxpMovimientos.length ? new Set(cxpMovimientos.map(m => m.id)) : null
  let suma = 0, n = 0, muertos = 0, montoMuerto = 0
  cxpSeleccionados.forEach(id => {
    const monto = cxpMontos[id] || 0
    if (vivos && !vivos.has(id)) { muertos++; montoMuerto += monto; return }
    suma += monto; n++
  })
  // Pre-fill with active selection if editing
  document.getElementById('gs-nombre').value = cxpSeleccionActiva?.nombre || ''
  document.getElementById('gs-fecha-pago').value = cxpSeleccionActiva?.fecha_pago || ''
  document.getElementById('gs-notas').value = cxpSeleccionActiva?.notas || ''
  document.getElementById('gs-resumen').innerHTML = `<strong>${n}</strong> movimientos · <strong style="color:var(--gold)">L. ${fmt(suma)}</strong>${cxpSeleccionActiva ? ' · <span style="color:var(--blue)">Editando selección existente</span>' : ''}` +
    (muertos ? `<div style="color:var(--red);font-size:11px;margin-top:6px">⚠️ ${muertos} línea(s) ya no existen (L. ${fmt(montoMuerto)}) y se quitarán al guardar.</div>` : '')
  document.getElementById('modal-guardar-sel-cxp').classList.add('open')
}

window.guardarSelCxP = async () => {
  const nombre = document.getElementById('gs-nombre').value.trim()
  const fechaPago = document.getElementById('gs-fecha-pago').value
  const notas = document.getElementById('gs-notas').value.trim()
  if (!nombre) { toast('Ingresá un nombre', 'error'); return }
  if (!fechaPago) { toast('Ingresá la fecha de pago', 'error'); return }

  // Antes de guardar, sacar los IDs que ya no existen en la consulta actual.
  // Si el usuario volvió a marcar esas líneas a mano (ahora con su ID nuevo),
  // dejar los muertos adentro las contaría DOS VECES: el total se inflaba con
  // el monto viejo más el nuevo, y la selección quedaba con más items que
  // movimientos reales.
  const huellas = { ...(cxpSeleccionActiva?.huellas || {}) }
  if (cxpMovimientos.length) {
    const vivos = new Set(cxpMovimientos.map(m => m.id))
    const muertos = [...cxpSeleccionados].filter(id => !vivos.has(id))
    if (muertos.length) {
      const montoMuerto = muertos.reduce((a, id) => a + (cxpMontos[id] || 0), 0)
      const f = v => v.toLocaleString('es-HN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
      if (!confirm(`${muertos.length} línea(s) de esta selección ya no existen ` +
        `(su partida se editó y cambiaron de ID), por L. ${f(montoMuerto)}.\n\n` +
        `Se van a quitar al guardar. Si ya las volviste a marcar a mano, esto es lo correcto: ` +
        `de lo contrario quedarían contadas dos veces.\n\n` +
        `Quedarían ${cxpSeleccionados.size - muertos.length} movimientos.\n\n¿Guardar así?`)) return
      muertos.forEach(id => { cxpSeleccionados.delete(id); delete cxpMontos[id]; delete huellas[id] })
      document.querySelectorAll('.cxp-check').forEach(cb => { cb.checked = cxpSeleccionados.has(cb.dataset.id) })
    }
  }

  let suma = 0
  cxpSeleccionados.forEach(id => { suma += cxpMontos[id] || 0 })

  // Huella de cada línea: partida, cuenta, descripción y monto.
  // El UUID cambia cada vez que se edita la partida (guardarPartida borra y
  // reinserta las líneas), así que guardar solo el id deja la selección
  // apuntando al vacío. Con la huella se puede volver a encontrar la línea
  // aunque el id sea otro, y sin depender de que el monto sea único.
  cxpMovimientos.forEach(l => {
    if (!cxpSeleccionados.has(l.id)) return
    huellas[l.id] = {
      p: l.partida?.numero_partida ?? null,
      c: l.cuenta_codigo || null,
      d: l.descripcion || null,
      m: parseFloat(l.monto) || 0
    }
  })

  const payload = {
    nombre,
    fecha_pago: fechaPago,
    notas,
    linea_ids: [...cxpSeleccionados],
    montos: cxpMontos,
    huellas,
    total: Math.round(suma * 100) / 100,
    cantidad: cxpSeleccionados.size,
    creado_por: window._currentProfile()?.nombre || '',
    estado: 'pendiente'
  }

  let error
  const accion = cxpSeleccionActiva?.id ? 'actualizada' : 'guardada'
  let selId = cxpSeleccionActiva?.id
  if (selId) {
    // Update existing
    const res = await getSb().from('cxp_selecciones').update(payload).eq('id', selId)
    error = res.error
  } else {
    // Create new. Se pide el id: sin él, al generar el pago enseguida la selección
    // no quedaba enlazada a la partida y seguía en "programados (pendientes)".
    const res = await getSb().from('cxp_selecciones').insert(payload).select('id').single()
    error = res.error
    selId = res.data?.id
  }

  if (error) { toast('Error: ' + error.message, 'error'); return }
  // Update active selection reference
  cxpSeleccionActiva = { ...(cxpSeleccionActiva || {}), id: selId, nombre, fecha_pago: fechaPago, notas }
  guardarCxPSeleccion()
  try { updateSumaCxP() } catch (e) {}
  closeModal('modal-guardar-sel-cxp')
  toast(`Selección "${nombre}" ${accion} · Pago: ${fechaPago}`, 'success')
  logActividad(`cxp_seleccion_${accion}`, 'cxp', `${nombre} · L. ${Math.round(suma*100)/100} · Pago: ${fechaPago}`)
}

let _progCxP = []   // programados pendientes, para el export a Excel
let _progCxPById = {}   // selección por id, para descargar una sola
window.verSeleccionesCxP = async () => {
  const { data, error } = await getSb().from('cxp_selecciones')
    .select('*')
    .order('fecha_pago', { ascending: true })
  if (error) { toast(error.message, 'error'); return }
  const list = document.getElementById('selecciones-cxp-list')
  const fmt = v => (v || 0).toLocaleString('es-HN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

  // Solo las realmente pendientes: las pagadas aparecen en "Pagos realizados"
  const pend = (data || []).filter(s => s.estado === 'pendiente')
  _progCxP = pend
  _progCxPById = {}
  pend.forEach(s => { _progCxPById[String(s.id)] = s })
  if (!pend.length) {
    list.innerHTML = '<div style="text-align:center;padding:30px;color:var(--text3)">No hay pagos programados pendientes</div>'
  } else {
    const estadoBadge = { pendiente: 'badge-amber', pagado: 'badge-on', cancelado: 'badge-off' }
    list.innerHTML = pend.map(s => {
      const fechaPago = new Date(s.fecha_pago + 'T12:00:00').toLocaleDateString('es-HN')
      const diasFaltan = Math.ceil((new Date(s.fecha_pago + 'T12:00:00') - new Date()) / (1000 * 60 * 60 * 24))
      const diasLabel = diasFaltan < 0 ? `<span style="color:var(--red)">${Math.abs(diasFaltan)}d vencido</span>` : diasFaltan === 0 ? '<span style="color:var(--red)">Hoy</span>' : `${diasFaltan}d`
      return `
      <div style="padding:14px;background:var(--bg3);border-radius:var(--radius);margin-bottom:10px;border-left:3px solid ${s.estado === 'pagado' ? 'var(--green)' : diasFaltan < 3 ? 'var(--red)' : 'var(--gold)'}">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px">
          <div>
            <div style="font-weight:600">${s.nombre}</div>
            <div style="font-size:11px;color:var(--text3)">${s.creado_por} · ${new Date(s.created_at).toLocaleDateString('es-HN')}</div>
          </div>
          <div style="text-align:right">
            <div style="font-family:var(--mono);font-weight:600;color:var(--gold)">L. ${fmt(s.total)}</div>
            <div style="font-size:11px">${s.cantidad} items</div>
          </div>
        </div>
        <div style="display:flex;justify-content:space-between;align-items:center">
          <div style="font-size:12px">
            📅 Pago: <strong>${fechaPago}</strong> · ${diasLabel}
            <span class="badge ${estadoBadge[s.estado] || 'badge-amber'}" style="font-size:10px;margin-left:6px">${s.estado}</span>
            ${s.notas ? `<span style="color:var(--text3);margin-left:8px">${s.notas}</span>` : ''}
          </div>
          <div style="display:flex;gap:6px">
            <button class="btn btn-ghost" onclick="descargarSelCxP('${s.id}')" style="font-size:11px;padding:4px 10px;color:var(--green)"><svg class=ico aria-hidden=true><use href=#i-chart-bar></use></svg> Excel</button>
            ${s.estado === 'pendiente' ? `
              <button class="btn btn-ghost" onclick="cargarSelCxP('${s.id}')" style="font-size:11px;padding:4px 10px;color:var(--blue)"><svg class=ico aria-hidden=true><use href=#i-download></use></svg> Cargar</button>
              <button class="btn btn-ghost" onclick="eliminarSelCxP('${s.id}','${s.nombre.replace(/'/g, "\\'")}')" style="font-size:11px;padding:4px 10px;color:var(--red)"><svg class=ico aria-hidden=true><use href=#i-trash></use></svg></button>
            ` : ''}
          </div>
        </div>
      </div>`
    }).join('')
  }
  // Encabezado de la sección de programados + historial de pagos realizados
  list.innerHTML = `<div style="font-weight:600;font-size:13px;margin:0 0 10px;color:var(--text2)">📋 Pagos programados (pendientes)</div>` + list.innerHTML
  await renderHistorialPagosCxP(list)
  document.getElementById('modal-selecciones-cxp').classList.add('open')
}

// ── Historial de pagos realizados (reconstruido agrupando líneas pagadas por pagado_at) ──
// Cada grupo de pagado_at = un pago. Muestra fecha, total y el desglose de facturas.
let _histPagosCxP = []
let _histFiltro = { desde: '', hasta: '', montoMin: '', montoMax: '', texto: '' }
let _histListEl = null   // contenedor para repintar sin re-consultar
async function renderHistorialPagosCxP(list) {
  const fmt = v => (v || 0).toLocaleString('es-HN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  // Se lee por páginas: sin esto PostgREST corta en 1000 líneas en silencio y
  // los pagos más viejos no aparecían ni en pantalla ni en el Excel. Se ordena
  // por id como desempate estable para que la paginación no repita ni salte filas.
  let data = [], error = null
  try {
    const PAGE = 1000
    for (let off = 0; ; off += PAGE) {
      const { data: chunk, error: e } = await getSb().from('lineas_partida')
        .select('id, monto, cuenta_codigo, cuenta_nombre, descripcion, pagado_at, pagado_partida_num, partida:partidas_contables(id, numero_partida, fecha_partida, descripcion, estado, numero_documento)')
        .eq('pagado', true)
        .order('pagado_at', { ascending: false })
        .order('id', { ascending: false })
        .range(off, off + PAGE - 1)
      if (e) throw e
      data = data.concat(chunk || [])
      if (!chunk || chunk.length < PAGE) break
    }
  } catch (e) { error = e }

  let html = `<div style="font-weight:600;font-size:13px;margin:22px 0 10px;color:var(--text2);border-top:1px solid var(--bg3);padding-top:16px">💸 Pagos realizados</div>`

  if (error || !data || !data.length) {
    list.innerHTML += html + `<div style="text-align:center;padding:20px;color:var(--text3);font-size:12px">${error ? 'Error: ' + error.message : 'Aún no hay pagos registrados'}</div>`
    return
  }

  // Nombre de la selección que originó cada pago. La selección, la partida de
  // pago y las líneas están enlazadas por pagado_partida_num, así que el nombre
  // se recupera por ese número — sirve también para los pagos ya hechos, sin
  // migrar nada. (Antes el historial solo mostraba fecha/hora.)
  const nums = [...new Set(data.map(l => l.pagado_partida_num).filter(Boolean))]
  const nombrePorNum = {}
  if (nums.length) {
    try {
      const { data: sels } = await getSb().from('cxp_selecciones')
        .select('nombre, pagado_partida_num').in('pagado_partida_num', nums)
      ;(sels || []).forEach(x => { if (x.pagado_partida_num) nombrePorNum[x.pagado_partida_num] = x.nombre })
    } catch (e) { /* sin nombres: se sigue mostrando por fecha */ }
  }

  // Se agrupa por partida de pago (pagado_partida_num) cuando existe; si no, por
  // pagado_at, para no perder pagos antiguos sin ese enlace.
  const grupos = {}
  data.forEach(l => {
    if (!l.pagado_at) return
    const k = l.pagado_partida_num ? ('P' + l.pagado_partida_num) : ('T' + l.pagado_at)
    if (!grupos[k]) grupos[k] = {
      pagado_at: l.pagado_at, total: 0, lineas: [],
      partida_num: l.pagado_partida_num || null,
      nombre: l.pagado_partida_num ? (nombrePorNum[l.pagado_partida_num] || null) : null
    }
    grupos[k].total = Math.round((grupos[k].total + (parseFloat(l.monto) || 0)) * 100) / 100
    grupos[k].lineas.push(l)
  })
  _histPagosCxP = Object.values(grupos).sort((a, b) => (b.pagado_at || '').localeCompare(a.pagado_at || ''))

  // Barra de filtros (fecha / monto / nombre). No re-consulta: filtra en memoria.
  html += `
    <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:end;margin-bottom:10px;background:var(--bg3);padding:10px;border-radius:var(--radius)">
      <div><div style="font-size:10px;color:var(--text3);margin-bottom:2px">DESDE</div>
        <input type="date" id="hist-desde" onchange="_histSetFiltro('desde',this.value)" style="background:var(--bg2);border:1px solid var(--bg3);border-radius:6px;color:var(--text);padding:5px 7px;font-size:12px"></div>
      <div><div style="font-size:10px;color:var(--text3);margin-bottom:2px">HASTA</div>
        <input type="date" id="hist-hasta" onchange="_histSetFiltro('hasta',this.value)" style="background:var(--bg2);border:1px solid var(--bg3);border-radius:6px;color:var(--text);padding:5px 7px;font-size:12px"></div>
      <div><div style="font-size:10px;color:var(--text3);margin-bottom:2px">MONTO MIN</div>
        <input type="number" id="hist-monto-min" placeholder="0" oninput="_histSetFiltro('montoMin',this.value)" style="width:90px;background:var(--bg2);border:1px solid var(--bg3);border-radius:6px;color:var(--text);padding:5px 7px;font-size:12px"></div>
      <div><div style="font-size:10px;color:var(--text3);margin-bottom:2px">MONTO MAX</div>
        <input type="number" id="hist-monto-max" placeholder="∞" oninput="_histSetFiltro('montoMax',this.value)" style="width:90px;background:var(--bg2);border:1px solid var(--bg3);border-radius:6px;color:var(--text);padding:5px 7px;font-size:12px"></div>
      <div style="flex:1;min-width:140px"><div style="font-size:10px;color:var(--text3);margin-bottom:2px">NOMBRE / DESCRIPCIÓN</div>
        <input type="text" id="hist-texto" placeholder="Buscar…" oninput="_histSetFiltro('texto',this.value)" style="width:100%;background:var(--bg2);border:1px solid var(--bg3);border-radius:6px;color:var(--text);padding:5px 7px;font-size:12px"></div>
      <button class="btn btn-ghost" onclick="_histLimpiarFiltro()" style="font-size:11px;padding:6px 10px">Limpiar</button>
    </div>
    <div id="hist-pagos-lista"></div>`

  list.innerHTML += html
  _histListEl = document.getElementById('hist-pagos-lista')
  _pintarHistPagos()
}

// Devuelve true si el grupo pasa los filtros activos.
function _histPasa(g) {
  const f = _histFiltro
  const dISO = g.pagado_at ? g.pagado_at.slice(0, 10) : ''
  if (f.desde && dISO && dISO < f.desde) return false
  if (f.hasta && dISO && dISO > f.hasta) return false
  const min = parseFloat(f.montoMin), max = parseFloat(f.montoMax)
  if (!isNaN(min) && g.total < min) return false
  if (!isNaN(max) && g.total > max) return false
  if (f.texto) {
    const q = f.texto.toLowerCase()
    const enNombre = (g.nombre || '').toLowerCase().includes(q)
    const enFacturas = (g.lineas || []).some(l =>
      (l.descripcion || l.partida?.descripcion || l.cuenta_nombre || '').toLowerCase().includes(q))
    if (!enNombre && !enFacturas) return false
  }
  return true
}

window._histSetFiltro = (campo, valor) => { _histFiltro[campo] = valor; _pintarHistPagos() }
window._histLimpiarFiltro = () => {
  _histFiltro = { desde: '', hasta: '', montoMin: '', montoMax: '', texto: '' }
  ;['hist-desde','hist-hasta','hist-monto-min','hist-monto-max','hist-texto'].forEach(id => {
    const el = document.getElementById(id); if (el) el.value = ''
  })
  _pintarHistPagos()
}

function _pintarHistPagos() {
  if (!_histListEl) return
  const fmt = v => (v || 0).toLocaleString('es-HN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  const visibles = _histPagosCxP.filter(_histPasa)
  const sumaVis = visibles.reduce((a, g) => a + (g.total || 0), 0)

  if (!visibles.length) {
    _histListEl.innerHTML = '<div style="text-align:center;padding:20px;color:var(--text3);font-size:12px">Ningún pago coincide con los filtros</div>'
    return
  }

  const hayFiltro = _histFiltro.desde || _histFiltro.hasta || _histFiltro.montoMin || _histFiltro.montoMax || _histFiltro.texto
  const resumen = hayFiltro
    ? `<div style="font-size:11px;color:var(--text3);margin-bottom:8px"><b style="color:var(--text2)">${visibles.length}</b> de ${_histPagosCxP.length} pagos · Total filtrado: <b style="color:var(--green)">L. ${fmt(sumaVis)}</b></div>`
    : ''

  _histListEl.innerHTML = resumen + visibles.map((g) => {
    const i = _histPagosCxP.indexOf(g)
    const f = new Date(g.pagado_at)
    const fecha = f.toLocaleDateString('es-HN')
    const hora = f.toLocaleString('es-HN', { hour: '2-digit', minute: '2-digit', hour12: true })
    const detalle = g.lineas.map(l => `
      <tr>
        <td style="font-size:11px;color:var(--gold)">${l.partida?.numero_partida || '—'}</td>
        <td style="font-family:var(--mono);font-size:11px">${l.cuenta_codigo}</td>
        <td style="font-size:12px;max-width:280px">${l.descripcion || l.partida?.descripcion || l.cuenta_nombre || '—'}</td>
        <td style="text-align:right;font-family:var(--mono);font-size:12px">L. ${fmt(l.monto)}</td>
      </tr>`).join('')
    return `
      <div style="background:var(--bg3);border-radius:var(--radius);margin-bottom:8px;border-left:3px solid var(--green)">
        <div style="display:flex;justify-content:space-between;align-items:center;padding:12px 14px;cursor:pointer" onclick="window._togglePagoCxP(${i})">
          <div>
            <div style="font-weight:600">${g.nombre ? String(g.nombre).replace(/</g,'&lt;').replace(/>/g,'&gt;') : '📅 ' + fecha}</div>
            <div style="font-size:11px;color:var(--text3)">${g.nombre ? '📅 ' + fecha + ' · ' + hora + ' · ' : ''}${g.lineas.length} factura(s)${g.partida_num ? ' · partida #' + g.partida_num : ''} · clic para ver detalle</div>
          </div>
          <div style="display:flex;align-items:center;gap:8px">
            <div style="font-family:var(--mono);font-weight:600;color:var(--green)">L. ${fmt(g.total)}</div>
            <button class="btn btn-ghost" onclick="event.stopPropagation();descargarPagoRealizadoCxP(${i})" style="font-size:11px;padding:4px 8px;color:var(--green)"><svg class=ico aria-hidden=true><use href=#i-chart-bar></use></svg></button>
          </div>
        </div>
        <div id="pago-cxp-det-${i}" style="display:none;padding:0 14px 12px">
          <table style="width:100%"><thead><tr>
            <th style="font-size:10px;text-align:left">PARTIDA</th><th style="font-size:10px;text-align:left">CUENTA</th><th style="font-size:10px;text-align:left">FACTURA / DESCRIPCIÓN</th><th style="font-size:10px;text-align:right">MONTO</th>
          </tr></thead><tbody>${detalle}</tbody></table>
        </div>
      </div>`
  }).join('')
}

// Descarga UNA selección programada, con el detalle de sus facturas.
window.descargarSelCxP = async (selId) => {
  if (!window.XLSX) { toast('No se pudo cargar el exportador', 'error'); return }
  const sel = _progCxPById[String(selId)]
  if (!sel) { toast('No se encontró la selección', 'error'); return }
  const r2 = n => Math.round((parseFloat(n) || 0) * 100) / 100
  const ids = sel.linea_ids || []
  if (!ids.length) { toast('Esta selección no tiene facturas', 'error'); return }

  // Traer las líneas de la selección (paginado por si son muchas)
  let lineas = []
  try {
    const PAGE = 1000
    for (let i = 0; i < ids.length; i += PAGE) {
      const trozo = ids.slice(i, i + PAGE)
      const { data, error } = await getSb().from('lineas_partida')
        .select('id, monto, cuenta_codigo, cuenta_nombre, descripcion, partida:partidas_contables(id, numero_partida, fecha_partida, descripcion, numero_documento)')
        .in('id', trozo)
      if (error) throw error
      lineas = lineas.concat(data || [])
    }
  } catch (e) { toast('Error: ' + (e.message || e), 'error'); return }
  await cxpPonerFacturas(lineas)

  const filas = lineas.map(l => ({
    'Partida': l.partida?.numero_partida || '',
    'Fecha partida': l.partida?.fecha_partida || '',
    'Factura': l._factura || '',
    'Cuenta': l.cuenta_codigo || '',
    'Factura / Descripción': l.descripcion || l.partida?.descripcion || l.cuenta_nombre || '',
    'Monto (L.)': r2(l.monto)
  }))
  // fila de total al final
  filas.push({ 'Partida': '', 'Fecha partida': '', 'Factura': '', 'Cuenta': '', 'Factura / Descripción': 'TOTAL', 'Monto (L.)': r2(sel.total) })

  const wb = XLSX.utils.book_new()
  const ws = XLSX.utils.json_to_sheet(filas)
  ws['!cols'] = [{wch:9},{wch:14},{wch:22},{wch:13},{wch:46},{wch:14}]
  const hoja = (sel.nombre || 'Selección').slice(0, 28).replace(/[\\/?*\[\]:]/g, ' ')
  XLSX.utils.book_append_sheet(wb, ws, hoja)
  const safe = (sel.nombre || 'seleccion').replace(/[^a-zA-Z0-9]+/g, '_').slice(0, 40)
  XLSX.writeFile(wb, `Pago_${safe}.xlsx`)
  window.logDescarga?.('Pago CxP — selección (Excel)', `${sel.nombre || 'sin nombre'} · ${filas.length} línea(s)`)
  toast('Excel generado', 'success')
}

// Descarga UN pago realizado, con el detalle de sus facturas.
window.descargarPagoRealizadoCxP = async (i) => {
  if (!window.XLSX) { toast('No se pudo cargar el exportador', 'error'); return }
  const g = (_histPagosCxP || [])[i]
  if (!g) { toast('No se encontró el pago', 'error'); return }
  const r2 = n => Math.round((parseFloat(n) || 0) * 100) / 100
  const f = g.pagado_at ? new Date(g.pagado_at) : null
  const fecha = f ? f.toLocaleDateString('es-HN') : ''
  await cxpPonerFacturas(g.lineas || [])
  const filas = (g.lineas || []).map(l => ({
    'Partida': l.partida?.numero_partida || '',
    'Factura': l._factura || '',
    'Cuenta': l.cuenta_codigo || '',
    'Factura / Descripción': l.descripcion || l.partida?.descripcion || l.cuenta_nombre || '',
    'Monto (L.)': r2(l.monto)
  }))
  filas.push({ 'Partida': '', 'Factura': '', 'Cuenta': '', 'Factura / Descripción': 'TOTAL', 'Monto (L.)': r2(g.total) })
  const wb = XLSX.utils.book_new()
  const ws = XLSX.utils.json_to_sheet(filas)
  ws['!cols'] = [{wch:9},{wch:22},{wch:13},{wch:46},{wch:14}]
  const etiqueta = (g.nombre || 'Pago ' + fecha).slice(0, 28).replace(/[\\/?*\[\]:]/g, ' ')
  XLSX.utils.book_append_sheet(wb, ws, etiqueta)
  const safe = (g.nombre || ('realizado_' + fecha)).replace(/[^a-zA-Z0-9]+/g, '_').slice(0, 40)
  XLSX.writeFile(wb, `Pago_${safe}.xlsx`)
  window.logDescarga?.('Pago CxP realizado (Excel)', `${g.nombre || 'sin nombre'} · pagado ${fecha} · L.${r2(g.total)}`)
  toast('Excel generado', 'success')
}


window._togglePagoCxP = (i) => {
  const d = document.getElementById(`pago-cxp-det-${i}`)
  if (d) d.style.display = d.style.display === 'none' ? 'block' : 'none'
}

window.cargarSelCxP = async (selId) => {
  const { data: sel } = await getSb().from('cxp_selecciones').select('*').eq('id', selId).single()
  if (!sel) { toast('Selección no encontrada', 'error'); return }
  cxpSeleccionados = new Set(sel.linea_ids || [])
  cxpMontos = sel.montos || {}
  cxpSeleccionActiva = { id: sel.id, nombre: sel.nombre, fecha_pago: sel.fecha_pago, notas: sel.notas || '', huellas: sel.huellas || {} }
  guardarCxPSeleccion()

  // ── Recuperar los IDs que ya no existen ──
  // Al editar una partida se borran y reinsertan sus líneas con UUID nuevo, así
  // que una selección guardada queda apuntando al vacío: el contador sigue
  // diciendo 57 pero la suma baja y el pago sale incompleto sin aviso.
  // Se busca primero por HUELLA (partida + cuenta + descripción + monto), que
  // identifica el movimiento aunque haya varios del mismo importe. Si no hay
  // huella guardada (selecciones viejas), se cae al monto exacto único.
  let recuperados = 0, ambiguos = 0, perdidos = 0
  const huellas = sel.huellas || {}
  const _norm = s => String(s || '').trim().replace(/\s+/g, ' ').toUpperCase()
  if (cxpMovimientos.length) {
    const vivos = new Set(cxpMovimientos.map(m => m.id))
    const muertos = [...cxpSeleccionados].filter(id => !vivos.has(id))
    for (const idMuerto of muertos) {
      const h = huellas[idMuerto]
      const monto = parseFloat(h?.m ?? cxpMontos[idMuerto])
      if (!monto) { perdidos++; continue }
      const libres = cxpMovimientos.filter(m =>
        !cxpSeleccionados.has(m.id) && Math.abs((parseFloat(m.monto) || 0) - monto) < 0.005)
      // 1) por huella completa
      let cands = h ? libres.filter(m =>
        (h.p == null || m.partida?.numero_partida == h.p) &&
        (!h.c || m.cuenta_codigo === h.c) &&
        (!h.d || _norm(m.descripcion) === _norm(h.d))) : []
      // 2) sin descripción, por partida + cuenta
      if (!cands.length && h) cands = libres.filter(m =>
        (h.p == null || m.partida?.numero_partida == h.p) && (!h.c || m.cuenta_codigo === h.c))
      // 3) selecciones viejas sin huella: solo monto
      if (!cands.length && !h) cands = libres
      if (cands.length === 1) {
        cxpSeleccionados.delete(idMuerto)
        delete cxpMontos[idMuerto]
        cxpSeleccionados.add(cands[0].id)
        cxpMontos[cands[0].id] = parseFloat(cands[0].monto) || 0
        recuperados++
      } else if (cands.length > 1) { ambiguos++ } else { perdidos++ }
    }
    // Si se recuperó algo, se deja arreglada la selección para la próxima vez.
    if (recuperados) {
      const idsNuevos = [...cxpSeleccionados]
      const huellasNuevas = { ...huellas }
      cxpMovimientos.forEach(l => {
        if (!cxpSeleccionados.has(l.id)) return
        huellasNuevas[l.id] = { p: l.partida?.numero_partida ?? null, c: l.cuenta_codigo || null,
                                d: l.descripcion || null, m: parseFloat(l.monto) || 0 }
      })
      await getSb().from('cxp_selecciones').update({
        linea_ids: idsNuevos,
        montos: cxpMontos,
        huellas: huellasNuevas,
        cantidad: idsNuevos.length,
        total: Math.round(idsNuevos.reduce((a, id) => a + (cxpMontos[id] || 0), 0) * 100) / 100
      }).eq('id', sel.id)
      window.logActividad?.('cxp_seleccion_reparada', 'cuentas_por_pagar',
        `"${sel.nombre}": ${recuperados} línea(s) re-enlazadas por monto tras cambiar de ID`, sel.id)
    }
  }

  guardarCxPSeleccion()
  closeModal('modal-selecciones-cxp')
  const extra = [
    recuperados ? `${recuperados} recuperada(s)` : '',
    ambiguos ? `${ambiguos} ambigua(s)` : '',
    perdidos ? `${perdidos} sin encontrar` : ''
  ].filter(Boolean).join(' · ')
  toast(`Selección "${sel.nombre}" cargada · ${cxpSeleccionados.size} items${extra ? ' · ' + extra : ''}`,
    (ambiguos || perdidos) ? 'error' : 'success')
  if (ambiguos || perdidos) {
    alert(`Atención: la selección "${sel.nombre}" tenía líneas cuyo ID ya no existe ` +
      `(pasa cuando se edita la partida que las contiene).\n\n` +
      (recuperados ? `· ${recuperados} se re-enlazaron por monto exacto.\n` : '') +
      (ambiguos ? `· ${ambiguos} NO se pudieron re-enlazar: hay varios movimientos del mismo monto.\n` : '') +
      (perdidos ? `· ${perdidos} NO aparecen en la consulta actual.\n` : '') +
      `\nRevisá y marcá esas líneas a mano antes de generar el pago.`)
  }

  // Update checkboxes if table is visible
  document.querySelectorAll('.cxp-check').forEach(cb => {
    cb.checked = cxpSeleccionados.has(cb.dataset.id)
  })
  updateSumaCxP()
}

window.eliminarSelCxP = async (selId, nombre) => {
  if (!confirm(`¿Eliminar la selección "${nombre}"?`)) return
  await getSb().from('cxp_selecciones').delete().eq('id', selId)
  toast('Selección eliminada', 'success')
  verSeleccionesCxP()
}

// ══════════════════════════════════════════════
// ── ACTIVIDAD DE USUARIOS ──
// ══════════════════════════════════════════════

window.loadActividad = async () => {
  const hoy = new Date().toLocaleDateString('en-CA')  // YYYY-MM-DD en hora local
  const iniEl = document.getElementById('act-fecha-ini')
  const finEl = document.getElementById('act-fecha-fin')
  if (iniEl && !iniEl.value) iniEl.value = hoy
  if (finEl && !finEl.value) finEl.value = hoy

  // ── Inyectar el buscador por # de partida (una sola vez) ──
  let partidaEl = document.getElementById('act-partida')
  if (!partidaEl) {
    const userSel = document.getElementById('act-usuario')
    partidaEl = document.createElement('input')
    partidaEl.id = 'act-partida'
    partidaEl.type = 'text'
    partidaEl.placeholder = '# de partida'
    partidaEl.title = 'Buscar el historial completo de una partida específica'
    partidaEl.style.cssText = 'width:130px;margin-left:8px'
    if (userSel) partidaEl.className = userSel.className
    partidaEl.addEventListener('keydown', e => { if (e.key === 'Enter') loadActividad() })
    if (userSel && userSel.parentNode) userSel.parentNode.insertBefore(partidaEl, userSel.nextSibling)
  }
  const partidaNum = (partidaEl.value || '').trim().replace(/^#/, '')

  // ── Inyectar el filtro por módulo (una sola vez) ──
  let moduloEl = document.getElementById('act-modulo')
  if (!moduloEl) {
    const userSel = document.getElementById('act-usuario')
    moduloEl = document.createElement('select')
    moduloEl.id = 'act-modulo'
    moduloEl.title = 'Filtrar por módulo'
    moduloEl.style.cssText = 'margin-left:8px'
    if (userSel) moduloEl.className = userSel.className
    moduloEl.innerHTML = '<option value="">Todos los módulos</option>'
      + ['rrhh', 'partidas', 'compras', 'importar', 'auth', 'caja', 'taxis', 'yonker'].map(m => `<option value="${m}">${m.toUpperCase()}</option>`).join('')
    moduloEl.addEventListener('change', () => loadActividad())
    if (userSel && userSel.parentNode) userSel.parentNode.insertBefore(moduloEl, userSel.nextSibling)
  }
  const moduloFilter = moduloEl.value

  // ════════════════════════════════════════════════════════════════
  //  MODO 1 · Historial de UNA partida específica (por número)
  // ════════════════════════════════════════════════════════════════
  if (partidaNum) {
    // numero_partida puede repetirse (sin UNIQUE), así que traemos todas las que coincidan
    const { data: parts, error: ep } = await getSb().from('partidas_contables')
      .select('*')
      .eq('numero_partida', partidaNum)
    if (ep) { toast(ep.message, 'error'); return }
    if (!parts || !parts.length) {
      document.getElementById('act-stats').innerHTML = ''
      document.getElementById('act-tabla').innerHTML =
        `<div style="text-align:center;padding:40px;color:var(--text3)">No se encontró ninguna partida #${partidaNum}</div>`
      return
    }
    const ids = parts.map(p => String(p.id))
    const { data: logsP, error: el } = await getSb().from('actividad_log')
      .select('*')
      .in('referencia_id', ids)
      .order('created_at', { ascending: true })
      .limit(500)
    if (el) { toast(el.message, 'error'); return }
    await renderHistorialPartida(partidaNum, parts, logsP || [])
    return
  }

  // ════════════════════════════════════════════════════════════════
  //  MODO 2 · Actividad general por rango de fechas / usuario
  // ════════════════════════════════════════════════════════════════
  const desde = new Date(iniEl.value + 'T00:00:00').toISOString()
  const hasta = new Date(finEl.value + 'T23:59:59.999').toISOString()
  const userFilter = document.getElementById('act-usuario').value

  let logs
  try {
    logs = await _fetchAllPag(() => {
      let q = getSb().from('actividad_log')
        .select('*')
        .gte('created_at', desde)
        .lte('created_at', hasta)
        .order('created_at', { ascending: false })
        .order('id', { ascending: false })   // desempate para paginar sin perder ni duplicar filas
      if (userFilter) q = q.eq('usuario_nombre', userFilter)
      if (moduloFilter) q = q.eq('modulo', moduloFilter)
      return q
    })
  } catch (error) { toast(error.message, 'error'); return }

  // Populate user filter (solo sin filtro de usuario, para no colapsar la lista a uno solo)
  const userSelect = document.getElementById('act-usuario')
  if (!userFilter) {
    const usuarios = [...new Set(logs.map(l => l.usuario_nombre).filter(Boolean))].sort()
    userSelect.innerHTML = '<option value="">Todos</option>' + usuarios.map(u => `<option value="${u}">${u}</option>`).join('')
  }

  // Stats by user
  const byUser = {}
  logs.forEach(l => {
    const u = l.usuario_nombre || 'desconocido'
    if (!byUser[u]) byUser[u] = { nombre: u, rol: l.usuario_rol, total: 0, logins: 0, acciones: {} }
    if (l.accion === 'login') { byUser[u].logins++; return }   // los login NO suman a la actividad
    byUser[u].total++
    byUser[u].acciones[l.accion] = (byUser[u].acciones[l.accion] || 0) + 1
  })

  // Stats cards
  const statsHtml = `
    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:12px">
      ${Object.values(byUser).map(u => `
        <div class="stat-card" style="padding:14px">
          <div style="font-weight:600;margin-bottom:6px">${u.nombre} <span class="badge badge-blue" style="font-size:10px">${u.rol}</span></div>
          <div style="font-size:24px;font-weight:700;color:var(--gold)">${u.total}</div>
          <div style="font-size:11px;color:var(--text3);margin-top:4px">${Object.entries(u.acciones).map(([a, n]) => `${_accionLabels[a] || a}: ${n}`).join(' · ') || 'Sin actividad registrada'}${u.logins ? ` · <span style="opacity:.55">🔑 ${u.logins} login${u.logins > 1 ? 's' : ''} (no cuentan)</span>` : ''}</div>
        </div>
      `).join('')}
    </div>`
  document.getElementById('act-stats').innerHTML = statsHtml

  // Activity table (las tarjetas cuentan el TOTAL; la tabla muestra hasta 500 filas)
  const MAX_TABLA = 500
  const logsTabla = logs.slice(0, MAX_TABLA)
  const notaTabla = logs.length > MAX_TABLA
    ? `<div style="padding:8px 4px;font-size:12px;color:var(--text3)">Mostrando las ${MAX_TABLA} más recientes de <b>${logs.length}</b> en el período (los totales de arriba sí cuentan todo).</div>`
    : ''
  const tablaHtml = `${notaTabla}
    <table>
      <thead><tr>
        <th>Hora</th><th>Usuario</th><th>Rol</th><th>Acción</th><th>Módulo</th><th>Detalle</th>
      </tr></thead>
      <tbody>${logsTabla.map(l => {
        const hora = new Date(l.created_at).toLocaleString('es-HN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true })
        const fecha = new Date(l.created_at).toLocaleDateString('es-HN')
        return `<tr>
          <td style="font-family:var(--mono);font-size:11px;white-space:nowrap">${fecha} ${hora}</td>
          <td style="font-weight:500">${l.usuario_nombre || '—'}</td>
          <td><span class="badge badge-blue" style="font-size:10px">${l.usuario_rol || ''}</span></td>
          <td><span class="badge badge-amber" style="font-size:10px">${_accionLabels[l.accion] || l.accion}</span></td>
          <td style="font-size:12px;color:var(--text3)">${l.modulo || '—'}</td>
          <td style="font-size:12px;max-width:350px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${l.detalle || ''}">${l.detalle || '—'}</td>
        </tr>`
      }).join('')}</tbody>
    </table>`
  document.getElementById('act-tabla').innerHTML = logs.length ? tablaHtml : '<div style="text-align:center;padding:40px;color:var(--text3)">No hay actividad en este período</div>'
}

// Etiquetas de acciones (compartidas por ambos modos)
const _accionLabels = {
  login: '🔑 Login',
  partida_aprobada: '✅ Partida aprobada',
  partida_borrador: '📝 Borrador guardado',
  partida_anulada: '🚫 Partida anulada',
  partida_modificada: '🔄 Partida modificada',
  compra_registrada: '🛒 Compra registrada',
  factura_verificada: '🧾 Factura verificada',
  import_ventas_alpha: '📥 Import ventas',
  sync_credito_libro: '🔗 Sync crédito libro',
  recibo_generado: '🧾 Recibo generado',
  prestamo_creado: '🆕 Préstamo creado',
  prestamo_editado: '✏️ Préstamo editado',
  prestamo_baja: '⏹ Préstamo baja',
  caja_chica_aprobada: '💰 Caja chica aprobada',
  // ── RRHH ──
  permiso_creado: '🟢 Permiso creado',
  permiso_eliminado: '🔴 Permiso eliminado',
  empleado_creado: '🆕 Empleado creado',
  empleado_editado: '✏️ Empleado editado',
  empleado_activado: '🔵 Empleado reactivado',
  empleado_desactivado: '⚫ Empleado desactivado',
  planilla_aprobada: '✅ Planilla aprobada',
  planilla_reabierta: '↩️ Planilla reabierta',
  planilla_bono_generada: '🎁 Bono generado',
  bono_educativo_generado: '🎓 Bono educativo',
  prestamo_emp_creado: '🆕 Préstamo empleado',
  prestamo_liquidado: '✅ Préstamo liquidado',
  vacaciones_pago: '🏖️ Vacaciones pagadas',
  vacaciones_ajuste: '🔧 Ajuste vacaciones',
  asistencia_importada: '📥 Asistencia importada'
}

// ── Historial completo de una partida específica ──
async function renderHistorialPartida(num, parts, logs) {
  const fmtFechaHora = ts => {
    const f = new Date(ts).toLocaleDateString('es-HN')
    const h = new Date(ts).toLocaleString('es-HN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true })
    return `${f} ${h}`
  }

  // Resolver nombres de registrado_por (fallback para partidas sin log, p. ej. importadas)
  const userIds = [...new Set(parts.map(p => p.registrado_por).filter(Boolean))]
  const nombres = {}
  if (userIds.length) {
    const { data: us } = await getSb().from('usuarios').select('id, nombre').in('id', userIds)
    ;(us || []).forEach(u => { nombres[u.id] = u.nombre })
  }

  // Eventos clave a partir del log
  const creLog = logs.find(l => l.accion === 'partida_aprobada' || l.accion === 'partida_borrador')
  const mods = logs.filter(l => l.accion === 'partida_modificada')
  const anulLog = logs.find(l => l.accion === 'partida_anulada')

  // Tarjetas resumen por cada partida que coincida con el número
  const tarjetas = parts.map(p => {
    const creadorNombre = creLog?.usuario_nombre || nombres[p.registrado_por] || '—'
    const creadoFecha = creLog ? fmtFechaHora(creLog.created_at) : (p.created_at ? fmtFechaHora(p.created_at) : '—')
    const estadoBadge = p.estado === 'aprobada' ? 'badge-green' : (p.estado === 'anulada' ? 'badge-red' : 'badge-amber')
    return `
      <div class="stat-card" style="padding:16px">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px">
          <div style="font-weight:700;font-size:16px">Partida #${p.numero_partida}</div>
          <span class="badge ${estadoBadge}" style="font-size:10px">${p.estado || '—'}</span>
        </div>
        <div style="font-size:12px;color:var(--text3);margin-bottom:10px">${p.descripcion || ''} · ${p.fecha_partida || ''}</div>
        <div style="display:grid;gap:6px;font-size:13px">
          <div>👤 <b>Creada por:</b> ${creadorNombre}</div>
          <div>🕐 <b>Fecha de creación:</b> ${creadoFecha}</div>
          <div>🔄 <b>Modificaciones:</b> ${mods.length}${mods.length ? ` · última por ${mods[mods.length-1].usuario_nombre} (${fmtFechaHora(mods[mods.length-1].created_at)})` : ''}</div>
          ${anulLog ? `<div style="color:var(--red)">🚫 <b>Anulada por:</b> ${anulLog.usuario_nombre} (${fmtFechaHora(anulLog.created_at)})</div>` : ''}
        </div>
        ${!creLog ? `<div style="font-size:11px;color:var(--text3);margin-top:8px;font-style:italic">Sin registro de creación en el log (partida importada o anterior al registro de actividad). Se muestra el dato de "registrado_por".</div>` : ''}
      </div>`
  }).join('')

  document.getElementById('act-stats').innerHTML =
    `<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:12px">${tarjetas}</div>`

  // Línea de tiempo (cronológica)
  const filas = logs.map(l => `
    <tr>
      <td style="font-family:var(--mono);font-size:11px;white-space:nowrap">${fmtFechaHora(l.created_at)}</td>
      <td style="font-weight:500">${l.usuario_nombre || '—'}</td>
      <td><span class="badge badge-blue" style="font-size:10px">${l.usuario_rol || ''}</span></td>
      <td><span class="badge badge-amber" style="font-size:10px">${_accionLabels[l.accion] || l.accion}</span></td>
      <td style="font-size:12px;max-width:480px;white-space:normal">${l.detalle || '—'}</td>
    </tr>`).join('')

  document.getElementById('act-tabla').innerHTML = logs.length ? `
    <div style="font-weight:600;margin:10px 0 6px">Línea de tiempo de la Partida #${num}</div>
    <table>
      <thead><tr><th>Fecha / Hora</th><th>Usuario</th><th>Rol</th><th>Acción</th><th>Detalle del cambio</th></tr></thead>
      <tbody>${filas}</tbody>
    </table>`
    : `<div style="text-align:center;padding:40px;color:var(--text3)">La partida #${num} existe pero no tiene eventos registrados en el log de actividad.</div>`
}