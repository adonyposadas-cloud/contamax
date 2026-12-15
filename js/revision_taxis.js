// ── CONTAMAX · Revisión de entregas de Taxis (Fase 2 · alcance A: solo revisión) ──
// Lista las entregas que entran por el formulario público (origen motorista/caja),
// muestra su comprobante y permite Aprobar / Rechazar. Rechazar revierte el saldo.
// Eliminar (duplicados) usa el PIN de 'super' del módulo taxis.
// Depende de: window._sb, window.toast
// NO toca la contabilidad — las partidas se siguen generando en "Partidas Taxis".

const rtxSb = () => window._sb
const rtxEsSuper = () => { try { return window._currentProfile?.()?.rol === 'super_admin' } catch (e) { return false } }
// Puede administrar motoristas (agregar/editar/desactivar/cajas) = super_admin o
// usuario con el permiso 'rtx-mot-admin' (p.ej. el encargado de Taxis con rol compras).
const rtxMotAdmin = () => { try { const p = window._currentProfile?.(); return p?.rol === 'super_admin' || (Array.isArray(p?.permisos_modulos) && p.permisos_modulos.includes('rtx-mot-admin')) } catch (e) { return false } }
const rtxFmt = n => (parseFloat(n) || 0).toLocaleString('es-HN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
// Fecha + hora de subida en zona horaria de Honduras (created_at viene en UTC)
const rtxFechaHora = ts => {
  if (!ts) return '—'
  const d = new Date(ts)
  if (isNaN(d.getTime())) return '—'
  return d.toLocaleString('es-HN', { timeZone: 'America/Tegucigalpa', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })
}
let rtxEntregas = []
// Fecha "hoy" en Honduras (no UTC). Evita que de noche salte al día siguiente.
const rtxHoy = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Tegucigalpa' })
let rtxTelIdent = {}   // identidad → teléfono (tx_motoristas)
let rtxTelUni = {}     // unidad → teléfono (tx_directorio)
let rtxUltUnidad = {}  // identidad → última unidad aprobada anterior (para detectar cambio)

// GPS sin reportar: el RPA graba 1.001 km cuando no obtiene lectura. Si ese día
// el motorista entregó dinero, la unidad SÍ se movió: nadie paga sin trabajar.
// Esa contradicción es la señal de que hay que ir a revisar el GPS.
const RTX_KM_CENTINELA = 1.001
// El centinela se compara con tolerancia: según de dónde venga el dato puede
// llegar como 1.001 o redondeado a 1.00, y una comparación exacta lo perdería.
function rtxEsCentinela(km) {
  const v = Number(km)
  return Number.isFinite(v) && Math.abs(v - RTX_KM_CENTINELA) < 0.01
}
let rtxGpsDia = {}    // "unidad|fecha" → true si ese día el GPS no reportó
let rtxGpsRacha = {}  // unidad → días con GPS caído en los últimos 30, habiendo entregado
let rtxFBusqueda = ''  // texto de búsqueda (unidad/nombre/identidad)

// Marcador de build — verificar en consola con window.__rtxBuild
window.__rtxBuild = '20260910b-responsive'

// Estados que representan dinero realmente recibido. Debe coincidir con
// FIN_ESTADOS_ENTREGA_VALIDA en financiamiento.js.
// 'Programado' = entregas legacy anteriores al 2026-06-25 (flujo viejo, origen NULL).
const RTX_ESTADOS_VALIDOS = ['Aprobada', 'Programado']

// Teclado numérico en el buscador de Solicitudes (aquí casi siempre se busca por
// unidad o identidad; los nombres se buscan en la pestaña Motoristas).
// Poner en false si se necesita buscar por nombre desde esta pestaña en móvil.
const RTX_SEARCH_NUMERICO = true
let rtxFEstado = 'todas'
let rtxFMedio = 'todas'
let rtxFGps = false     // solo unidades que entregaron sin movimiento de GPS
let rtxFechaSol = ''   // día seleccionado en Solicitudes (yyyy-mm-dd)

// Resuelve el teléfono de una entrega con prioridad: entrega → motorista → directorio
function rtxTelefono(e) {
  const t = (e.telefono || '').toString().trim()
  if (t) return t
  return rtxTelIdent[e.identidad] || rtxTelUni[e.unidad] || ''
}

window.initRevisionTaxis = async () => {
  rtx7dEnsure()   // inyecta estilos (botones WhatsApp + modal 7 días)
  rtxKmEnsureTab()      // crea la pestaña "KM recorridos" si no existe
  rtxEnsureMobileCss()  // reglas de celular (se inyectan una sola vez)
  rtxHistEnsureTab()    // crea la pestaña "Historial" si no existe
  rtxGpsEnsureTab()     // crea la pestaña "GPS flota" si no existe
  window.rtxAltasEnsureTab?.()  // pestaña "Altas y bajas" (js/rtx_altas.js)
  rtxAplicarPermisos()  // oculta pestañas según permisos del usuario
  if (!rtxFechaSol) rtxFechaSol = rtxHoy()
  const inp = document.getElementById('rtx-fecha'); if (inp) inp.value = rtxFechaSol
  if (rtxEntregas.length) rtxRender(); else rtxConsultar()
  rtxStartAuto()
}

// Controla qué pestañas ve el usuario. Super_admin ve todas.
// Para otros: Dashboard requiere 'rtx-tab-dash', Motoristas requiere 'rtx-tab-mot'
// en sus permisos_modulos. Si no los tiene, solo ve Solicitudes (para programar).
function rtxAplicarPermisos() {
  let permisos = []
  let esSuper = false
  try {
    const p = window._currentProfile?.()
    esSuper = p?.rol === 'super_admin'
    permisos = Array.isArray(p?.permisos_modulos) ? p.permisos_modulos : []
  } catch (e) { /* sin perfil */ }

  const verDash = esSuper || permisos.includes('rtx-tab-dash')
  const verMot = esSuper || permisos.includes('rtx-tab-mot')
  const verKm = esSuper || permisos.includes('rtx-tab-km')
  const verHist = esSuper || permisos.includes('rtx-tab-hist')

  const tbDash = document.getElementById('rtx-tab-dash')
  const tbMot = document.getElementById('rtx-tab-mot')
  const tbKm = document.getElementById('rtx-tab-km')
  const tbHist = document.getElementById('rtx-tab-hist')
  if (tbDash) tbDash.classList.toggle('hidden', !verDash)
  if (tbMot) tbMot.classList.toggle('hidden', !verMot)
  if (tbKm) tbKm.classList.toggle('hidden', !verKm)
  if (tbHist) tbHist.classList.toggle('hidden', !verHist)

  // Si la pestaña activa quedó oculta, volver a Solicitudes
  if ((!verDash && tbDash?.classList.contains('on')) ||
      (!verMot && tbMot?.classList.contains('on')) ||
      (!verKm && tbKm?.classList.contains('on')) ||
      (!verHist && tbHist?.classList.contains('on'))) {
    rtxTab('sol')
  }
}

window.rtxConsultar = async (silent = false) => {
  if (!rtxFechaSol) rtxFechaSol = rtxHoy()
  const inp = document.getElementById('rtx-fecha'); if (inp && !inp.value) inp.value = rtxFechaSol
  const fecha = rtxFechaSol

  try {
    let q = rtxSb().from('entregas_taxis').select('*')
      .eq('fecha_deposito', fecha)
      .in('origen', ['motorista', 'caja'])
      .order('created_at', { ascending: false })
    const { data, error } = await q
    if (error) throw error
    rtxEntregas = data || []
    await rtxCargarTelefonos()
    await rtxCargarUltimaUnidad()
    await rtxCargarGpsCaido()
    rtxRender()
  } catch (e) {
    if (!silent) window.toast?.('Error: ' + (e.message || e), 'error')
  }
}

window.rtxSolCambiarFecha = (dir) => {
  if (!rtxFechaSol) rtxFechaSol = rtxHoy()
  const d = new Date(rtxFechaSol + 'T12:00:00'); d.setDate(d.getDate() + dir)
  rtxFechaSol = d.toISOString().slice(0, 10)
  const inp = document.getElementById('rtx-fecha'); if (inp) inp.value = rtxFechaSol
  rtxConsultar()
}
window.rtxSolHoy = () => {
  rtxFechaSol = rtxHoy()
  const inp = document.getElementById('rtx-fecha'); if (inp) inp.value = rtxFechaSol
  rtxConsultar()
}
window.rtxSolSetFecha = (v) => { if (v) { rtxFechaSol = v; rtxConsultar() } }

// ── Auto-refresco cada 15s mientras el panel está visible ──
let rtxTimer = null
function rtxStopAuto() { if (rtxTimer) { clearInterval(rtxTimer); rtxTimer = null } }
function rtxStartAuto() {
  rtxStopAuto()
  rtxTimer = setInterval(() => {
    const vista = document.getElementById('view-revision-taxis')
    if (!vista || vista.offsetParent === null) { rtxStopAuto(); return }   // salió del panel
    if (document.hidden) return                                            // pestaña en segundo plano
    if (document.querySelector('.rtx-7d-ov.show, #rtx-overlay.show')) return  // modal abierto (cualquier overlay rtx-7d-ov, incl. Estado de cuenta)
    const pd = document.getElementById('rtx-pane-dash')
    if (pd && !pd.classList.contains('hidden')) rtxRenderDashboard(true)  // pestaña Dashboard
    else rtxConsultar(true)                                               // pestaña Solicitudes
  }, 15000)
}

// Carga los teléfonos faltantes desde tx_motoristas (por identidad) y tx_directorio (por unidad)
async function rtxCargarTelefonos() {
  const idents = [...new Set(rtxEntregas.map(e => e.identidad).filter(Boolean))]
  const unis = [...new Set(rtxEntregas.map(e => e.unidad).filter(Boolean))]
  rtxTelIdent = {}; rtxTelUni = {}
  try {
    if (idents.length) {
      const { data } = await rtxSb().from('tx_motoristas').select('identidad, telefono').in('identidad', idents)
      ;(data || []).forEach(m => { if (m.telefono) rtxTelIdent[m.identidad] = m.telefono })
    }
    if (unis.length) {
      const { data } = await rtxSb().from('tx_directorio').select('unidad, telefono').in('unidad', unis)
      ;(data || []).forEach(d => { if (d.telefono) rtxTelUni[d.unidad] = d.telefono })
    }
  } catch (e) { /* si falla, los botones de WhatsApp simplemente no aparecen */ }
}

// Carga la última unidad ANTERIOR (aprobada) de cada motorista del día, para
// marcar en la tarjeta si esta entrega viene en una unidad distinta (cambio).
async function rtxCargarUltimaUnidad() {
  rtxUltUnidad = {}
  try {
    const idents = [...new Set(rtxEntregas.map(e => e.identidad).filter(Boolean))]
    if (!idents.length) return
    const { data } = await rtxSb().from('entregas_taxis')
      .select('identidad, unidad, fecha_deposito')
      .in('identidad', idents)
      .eq('estado', 'Aprobada')
      .lt('fecha_deposito', rtxFechaSol)
      .order('fecha_deposito', { ascending: false })
    ;(data || []).forEach(r => {
      if (r.identidad && r.unidad != null && !rtxUltUnidad[r.identidad]) rtxUltUnidad[r.identidad] = String(r.unidad)
    })
  } catch (e) { /* silencioso: si falla, no se muestra el aviso de cambio */ }
}

// Marca los días en que el GPS no reportó (km = 1.001) para las unidades del día,
// y cuenta cuántos días lleva así cada unidad en el último mes. Un solo día puede
// ser un fallo puntual del RPA; tres o más ya es un GPS que hay que revisar.
async function rtxCargarGpsCaido() {
  rtxGpsDia = {}; rtxGpsRacha = {}
  try {
    const unis = [...new Set(rtxEntregas.map(e => e.unidad).filter(u => u != null).map(String))]
    if (!unis.length) return
    // variantes del número de unidad, igual que hace tx_km_dia en la base
    const variantes = [...new Set(unis.flatMap(u => [u, u.replace(/^0+/, ''), u.padStart(4, '0')]))]
    const desde = new Date(rtxFechaSol + 'T00:00:00')
    desde.setDate(desde.getDate() - 30)
    const desdeStr = desde.toISOString().slice(0, 10)

    // Paginado: mismo motivo que en la pestaña GPS flota — 30 días por muchas
    // unidades supera las 1000 filas y PostgREST corta sin avisar.
    const traer = async (build) => window._fetchAllPag
      ? (await window._fetchAllPag(build)) || []
      : ((await build()).data || [])
    const kms = await traer(() => rtxSb().from('km_diarios_taxis')
      .select('unidad, fecha, km_recorridos')
      .in('unidad', variantes).gte('fecha', desdeStr).lte('fecha', rtxFechaSol)
      .order('fecha').order('unidad'))
    const caido = new Set()
    ;(kms || []).forEach(k => {
      if (rtxEsCentinela(k.km_recorridos)) {
        caido.add(String(k.unidad).replace(/^0+/, '') + '|' + k.fecha)
      }
    })

    // Solo cuenta como GPS caído si ADEMÁS hubo entrega con monto ese día
    const ents = await traer(() => rtxSb().from('entregas_taxis')
      .select('unidad, fecha_deposito, monto, estado')
      .in('unidad', unis).gte('fecha_deposito', desdeStr).lte('fecha_deposito', rtxFechaSol)
      .order('fecha_deposito').order('id'))
    ;(ents || []).forEach(e => {
      if ((e.estado || '') === 'Rechazada' || !(Number(e.monto) > 0)) return
      const u = String(e.unidad).replace(/^0+/, '')
      if (!caido.has(u + '|' + e.fecha_deposito)) return
      rtxGpsDia[String(e.unidad) + '|' + e.fecha_deposito] = true
      rtxGpsRacha[String(e.unidad)] = (rtxGpsRacha[String(e.unidad)] || new Set())
      rtxGpsRacha[String(e.unidad)].add(e.fecha_deposito)
    })
    Object.keys(rtxGpsRacha).forEach(u => { rtxGpsRacha[u] = rtxGpsRacha[u].size })
  } catch (e) { /* silencioso: si falla, simplemente no se muestra la alerta */ }
}

function rtxRender() {
  const cont = document.getElementById('rtx-resultado')
  if (!cont) return
  cont.classList.remove('hidden')
  if (!rtxEntregas.length) { cont.innerHTML = '<div class="rtx-empty">No hay entregas con esos filtros.</div>'; return }

  // Resumen por estado
  const por = { Pendiente: { n: 0, t: 0 }, Aprobada: { n: 0, t: 0 }, Rechazada: { n: 0, t: 0 } }
  rtxEntregas.forEach(e => { const k = e.estado || 'Pendiente'; (por[k] = por[k] || { n: 0, t: 0 }); por[k].n++; por[k].t += parseFloat(e.monto) || 0 })
  const resumen = `
    <div class="rtx-stats">
      <div class="rtx-stat pend"><div class="rtx-stat-n">${por.Pendiente.n}</div><div class="rtx-stat-l">Pendientes</div></div>
      <div class="rtx-stat apr"><div class="rtx-stat-n">${por.Aprobada.n}</div><div class="rtx-stat-l">Aprobadas</div></div>
      <div class="rtx-stat rec"><div class="rtx-stat-n">${por.Rechazada.n}</div><div class="rtx-stat-l">Rechazadas</div></div>
      ${(() => {
        // Unidades del día que entregaron sin que el GPS reportara movimiento.
        const u = new Set(rtxEntregas
          .filter(x => rtxGpsDia[String(x.unidad) + '|' + x.fecha_deposito])
          .map(x => String(x.unidad)))
        if (!u.size) return ''
        const graves = [...u].filter(x => (rtxGpsRacha[x] || 0) >= 3).length
        return `<div class="rtx-stat" style="border-color:rgba(239,68,68,.45);background:rgba(239,68,68,.08)">
          <div class="rtx-stat-n" style="color:var(--red-fg,#f87171)">${u.size}</div>
          <div class="rtx-stat-l">GPS a revisar${graves ? ` · ${graves} con 3+ días` : ''}</div>
        </div>`
      })()}
    </div>`

  // Conteos para los chips (sobre todo lo cargado)
  const totalAll = rtxEntregas.length
  const ce = { Pendiente: 0, Aprobada: 0, Rechazada: 0 }
  const medios = {}
  rtxEntregas.forEach(e => {
    const s = e.estado || 'Pendiente'; if (ce[s] != null) ce[s]++
    const m = e.banco || '—'; medios[m] = (medios[m] || 0) + 1
  })
  const chipE = (val, label, n) => `<button class="rtx-chip ${rtxFEstado === val ? 'on' : ''}" onclick="rtxChipEstado('${val}')">${label} <b>${n}</b></button>`
  const chipsEstado = `<div class="rtx-chips">
    ${chipE('todas', 'Todas', totalAll)}${chipE('Pendiente', 'Pend', ce.Pendiente)}${chipE('Aprobada', 'Aprob', ce.Aprobada)}${chipE('Rechazada', 'Rech', ce.Rechazada)}
  </div>`
  const chipM = (val, label, n) => `<button class="rtx-chip ${rtxFMedio === val ? 'on' : ''}" onclick="rtxChipMedio('${String(val).replace(/'/g, '')}')">${label} <b>${n}</b></button>`
  // Chip de GPS. Misma condición que el recuadro rojo de arriba: la unidad
  // entregó ese día pero el GPS no reportó movimiento. Se cuenta sobre las
  // entregas, no sobre unidades, para que el número calce con las tarjetas
  // que se van a ver al filtrar.
  const nGps = rtxEntregas.filter(e => rtxGpsDia[String(e.unidad) + '|' + e.fecha_deposito]).length
  const chipGps = nGps
    ? `<button class="rtx-chip rtx-chip-gps ${rtxFGps ? 'on' : ''}" onclick="rtxChipGps()" title="Entregaron sin que el GPS reportara movimiento">📡 GPS a revisar <b>${nGps}</b></button>`
    : ''
  const chipsMedio = `<div class="rtx-chips">
    ${chipM('todas', 'Todas', totalAll)}${Object.keys(medios).sort().map(m => chipM(m, m, medios[m])).join('')}${chipGps}
  </div>`
  const search = `<input id="rtx-search" class="rtx-search" type="text"${RTX_SEARCH_NUMERICO ? ' inputmode="numeric"' : ''} placeholder="${RTX_SEARCH_NUMERICO ? 'Buscar por unidad o identidad…' : 'Buscar por unidad, nombre o identidad…'}" value="${rtxFBusqueda.replace(/"/g, '&quot;')}" oninput="rtxBuscar(this.value)" autocomplete="off">`

  // Aplicar filtros client-side
  const q = rtxFBusqueda.trim().toLowerCase()
  const filtradas = rtxEntregas.filter(e => {
    if (rtxFEstado !== 'todas' && (e.estado || 'Pendiente') !== rtxFEstado) return false
    if (rtxFMedio !== 'todas' && (e.banco || '—') !== rtxFMedio) return false
    if (rtxFGps && !rtxGpsDia[String(e.unidad) + '|' + e.fecha_deposito]) return false
    if (q) {
      const hay = [e.unidad, e.nombre_conductor, e.identidad].some(x => String(x || '').toLowerCase().includes(q))
      if (!hay) return false
    }
    return true
  })

  // Pendientes siempre primero (para que se vean los que faltan procesar),
  // luego el resto. Dentro de cada grupo se mantiene el orden por fecha (created_at desc).
  const prioridad = e => ((e.estado || 'Pendiente') === 'Pendiente' ? 0 : 1)
  filtradas.sort((a, b) => prioridad(a) - prioridad(b))

  const badge = est => {
    const c = est === 'Aprobada' ? 'apr' : est === 'Rechazada' ? 'rec' : 'pend'
    return `<span class="rtx-badge ${c}">${est || 'Pendiente'}</span>`
  }
  const cards = filtradas.map(e => {
    const est = e.estado || 'Pendiente'
    const foto = e.imagen_url
      ? `<img class="rtx-thumb" src="${e.imagen_url}" onclick="rtxVerComprobante('${e.imagen_url}')" alt="comprobante">`
      : `<div class="rtx-thumb rtx-nofoto">sin foto</div>`
    const tel = rtxTelefono(e)
    const nombre = e.nombre_conductor || 'motorista'
    const uni = e.unidad || ''
    const prevU = rtxUltUnidad[e.identidad]
    const cambioUni = prevU && e.unidad != null && String(e.unidad) !== prevU
    const cambioBadge = cambioUni
      ? `<div style="margin:6px 0;padding:6px 10px;border-radius:8px;background:rgba(240,165,0,.14);border:1px solid rgba(240,165,0,.45);color:var(--gold,#f0a500);font-size:12px;font-weight:600">🔁 Cambio de unidad: venía en #${prevU}, entregó en #${e.unidad}</div>`
      : ''
    // GPS caído: la unidad entregó pero el GPS no reportó movimiento ese día.
    const gpsCaido = !!rtxGpsDia[String(e.unidad) + '|' + e.fecha_deposito]
    const gpsDias = rtxGpsRacha[String(e.unidad)] || 0
    const gpsBadge = gpsCaido
      ? `<div style="margin:6px 0;padding:6px 10px;border-radius:8px;background:rgba(239,68,68,${gpsDias >= 3 ? '.16' : '.10'});border:1px solid rgba(239,68,68,${gpsDias >= 3 ? '.55' : '.35'});color:var(--red-fg,#f87171);font-size:12px;font-weight:600">
           📡 Revisar GPS de la unidad · entregó pero el GPS no reportó movimiento${gpsDias >= 3
             ? `<div style="font-weight:400;font-size:11px;margin-top:3px;opacity:.9">Van ${gpsDias} días así en el último mes — no parece un fallo puntual</div>` : ''}
         </div>`
      : ''
    const msgGps = `Hola ${nombre}, el GPS de la Unidad #${uni} no está reportando movimiento aunque la unidad sí está trabajando.\n\nPor favor pasá al taller para que lo revisen.`
    const msgConex = `Hola ${nombre}, el dispositivo de Unidad #${uni} *NO ESTÁ EN LÍNEA*.\n\nRevisá:\n1. Internet del celular\n2. Compartir datos al dispositivo\n3. Dispositivo encendido\n\nUna vez corregido se programará.`
    const msgAprob = `Hola ${nombre}, tu pago de Unidad #${uni} fue *APROBADO*. Ya podés trabajar.`
    const msgRech  = `Hola ${nombre}, tu solicitud de Unidad #${uni} fue *RECHAZADA*. Por favor comunicate con el encargado.`
    const waBtn = (msg, label, cls) => tel
      ? `<button class="rtx-b ${cls}" onclick="rtxWa('${tel.replace(/'/g, '')}','${encodeURIComponent(msg)}')">${label}</button>`
      : ''
    const acciones = est === 'Pendiente'
      ? `<button class="rtx-b apr" onclick="rtxAprobar('${e.id}')">✓ Aprobar</button>
         <button class="rtx-b rec" onclick="rtxRechazar('${e.id}')">✕ Rechazar</button>
         ${waBtn(msgConex, '📲 Conexión', 'conex')}`
      : est === 'Rechazada'
      ? `<button class="rtx-b ghost" onclick="rtxRechazar('${e.id}')" disabled>Rechazar</button>
         ${waBtn(msgRech, '💬 WhatsApp', 'wa')}`
      : `<button class="rtx-b ghost" onclick="rtxRechazar('${e.id}')">Rechazar</button>
         ${waBtn(msgAprob, '💬 WhatsApp', 'wa')}`
    return `
      <div class="rtx-card">
        ${foto}
        <div class="rtx-info">
          <div class="rtx-top">
            <div><span class="rtx-uni">Unidad ${e.unidad || '—'}</span> · ${e.nombre_conductor || ''}</div>
            ${badge(est)}
          </div>
          ${cambioBadge}
          ${gpsBadge}
          <div class="rtx-grid">
            <div><span>Monto</span><b>L. ${rtxFmt(e.monto)}</b></div>
            <div><span>Medio</span><b>${e.banco || '—'}</b></div>
            <div><span>Esperado</span><b>L. ${rtxFmt(e.monto_esperado)}</b></div>
            <div><span>Saldo</span><b>L. ${rtxFmt(e.saldo_deudor)}</b></div>
            <div><span>Fecha dep.</span><b>${e.fecha_deposito || '—'}</b></div>
            <div><span>Origen</span><b>${e.origen === 'caja' ? ('Caja' + (e.caja_nombre ? ' · ' + e.caja_nombre : '')) : 'Motorista'}</b></div>
            <div><span>Subido</span><b>${rtxFechaHora(e.created_at)}</b></div>
          </div>
          <div class="rtx-acts">
            <button class="rtx-b ghost" onclick="rtxVer7dias('${e.identidad}','${e.unidad}','${e.fecha_deposito}')"><svg class=ico aria-hidden=true><use href=#i-calendar></use></svg> 7 días</button>
            ${gpsCaido ? waBtn(msgGps, '📡 Avisar GPS', 'conex') : ''}
            ${acciones}
            ${rtxEsSuper() ? `<button class="rtx-b edit" onclick="rtxEditar('${e.id}')"><svg class=ico aria-hidden=true><use href=#i-edit></use></svg> Editar</button>` : ''}
            <button class="rtx-b del" onclick="rtxEliminar('${e.id}')"><svg class=ico aria-hidden=true><use href=#i-trash></use></svg> Eliminar</button>
          </div>
        </div>
      </div>`
  }).join('')

  const lista = filtradas.length
    ? `<div class="rtx-list">${cards}</div>`
    : '<div class="rtx-empty">Sin resultados para este filtro.</div>'

  // El <input> de búsqueda NO se vuelve a crear en cada tecla. Si se recrea, el
  // navegador móvil reabre el teclado en su capa por defecto (letras) y obliga a
  // volver a elegir la capa numérica en cada dígito. Se monta una sola vez y a
  // partir de ahí solo se repintan las zonas dinámicas.
  const yaMontado = document.getElementById('rtx-search')
  if (!yaMontado) {
    cont.innerHTML = `<div id="rtx-resumen"></div>${search}<div id="rtx-dyn"></div>`
  }
  const elResumen = document.getElementById('rtx-resumen')
  const elDyn = document.getElementById('rtx-dyn')
  if (elResumen) elResumen.innerHTML = resumen
  if (elDyn) elDyn.innerHTML = chipsEstado + chipsMedio + lista

  // El valor del input solo se fuerza cuando el usuario NO está escribiendo
  // (ej. limpieza programática); si se sobrescribe mientras teclea, se pierde el cursor.
  const elS = document.getElementById('rtx-search')
  if (elS && document.activeElement !== elS && elS.value !== rtxFBusqueda) elS.value = rtxFBusqueda
}

// Registra la acción en "Actividad de usuarios" (módulo 'taxis')
function rtxLog(accion, detalle, id) {
  try { window.logActividad?.(accion, 'taxis', detalle, id) } catch (_) { /* silent */ }
}
function rtxEntDesc(id) {
  const e = (rtxEntregas || []).find(x => x.id === id)
  if (!e) return `entrega ${id}`
  return `Unidad ${e.unidad || '—'}${e.nombre_conductor ? ' · ' + e.nombre_conductor : ''} · L. ${rtxFmt(e.monto)}`
}
window.rtxAprobar = async (id) => {
  try {
    const { data, error } = await rtxSb().rpc('tx_revisar_entrega', { p_entrega_id: id, p_aprobar: true })
    if (error) throw error
    if (!data?.ok) { window.toast?.(data?.error || 'No se pudo aprobar', 'error'); return }
    window.toast?.('Entrega aprobada', 'success')
    rtxLog('aprobar', 'Aprobó ' + rtxEntDesc(id), id)
    rtxActualizarLocal(id, 'Aprobada')
    try {
      const { data: cu } = await rtxSb().rpc('tx_cambios_unidad_registrar', { p_entrega_id: id })
      if (cu?.cambio) {
        window.toast?.(`🔁 Cambio de unidad registrado: #${cu.anterior} → #${cu.nueva}`, 'info')
        rtxLog('cambio_unidad', `Cambio de unidad #${cu.anterior} → #${cu.nueva}`, id)
      }
    } catch (e) { /* el registro del cambio es informativo; no bloquea la aprobación */ }
  } catch (e) { window.toast?.('Error: ' + (e.message || e), 'error') }
}

window.rtxRechazar = async (id) => {
  if (!confirm('¿Rechazar esta entrega? Se revertirá su efecto en el saldo del motorista.')) return
  try {
    const { data, error } = await rtxSb().rpc('tx_revisar_entrega', { p_entrega_id: id, p_aprobar: false })
    if (error) throw error
    if (!data?.ok) { window.toast?.(data?.error || 'No se pudo rechazar', 'error'); return }
    window.toast?.('Entrega rechazada · saldo revertido', 'success')
    rtxLog('rechazar', 'Rechazó ' + rtxEntDesc(id), id)
    rtxActualizarLocal(id, 'Rechazada')
  } catch (e) { window.toast?.('Error: ' + (e.message || e), 'error') }
}

window.rtxEliminar = async (id) => {
  const pin = prompt('Eliminar definitivamente esta entrega (revierte el saldo).\nIngresá el PIN de super:')
  if (!pin) return
  const desc = rtxEntDesc(id)
  try {
    const { data, error } = await rtxSb().rpc('tx_eliminar_entrega', { p_pin: pin, p_entrega_id: id })
    if (error) throw error
    if (!data?.ok) { window.toast?.(data?.error || 'No se pudo eliminar', 'error'); return }
    window.toast?.('Entrega eliminada', 'success')
    rtxLog('eliminar', 'Eliminó ' + desc, id)
    rtxEntregas = rtxEntregas.filter(e => e.id !== id)
    rtxRender()
  } catch (e) { window.toast?.('Error: ' + (e.message || e), 'error') }
}

// ── Editar entrega (solo super_admin): corrige monto / banco ──
let rtxEditOv = null
window.rtxEditar = (id) => {
  if (!rtxEsSuper()) { window.toast?.('Solo super_admin puede editar', 'error'); return }
  const e = rtxEntregas.find(x => x.id === id)
  if (!e) return
  const bancos = ['BAC', 'Ficohsa', 'Caja Tecnimax', 'Caja Yonker', 'Caja Taxis']
  if (e.banco && !bancos.includes(e.banco)) bancos.unshift(e.banco)
  const opts = bancos.map(b => `<option value="${b}" ${e.banco === b ? 'selected' : ''}>${b}</option>`).join('')
  const ov = document.createElement('div')
  ov.className = 'rtx-edit-ov show'
  ov.innerHTML = `
    <div class="rtx-edit-modal">
      <h3>Editar entrega · Unidad ${e.unidad}</h3>
      <div class="rtx-edit-sub">${e.nombre_conductor || ''} · ${e.estado}</div>
      <label>Monto depositado (L.)</label>
      <input type="number" id="rtx-edit-monto" value="${e.monto}" step="0.01" min="0" inputmode="decimal">
      <label>Banco / medio</label>
      <select id="rtx-edit-banco">${opts}</select>
      ${e.estado === 'Aprobada' ? '<div class="rtx-edit-warn">⚠ Esta entrega ya está aprobada. Cambiar el monto recalculará el saldo del motorista automáticamente.</div>' : ''}
      <div class="rtx-edit-acts">
        <button class="rtx-b ghost" onclick="rtxEditarCerrar()">Cancelar</button>
        <button class="rtx-b ok" onclick="rtxEditarGuardar('${id}')">Guardar cambios</button>
      </div>
    </div>`
  ov.onclick = (ev) => { if (ev.target === ov) rtxEditarCerrar() }
  document.body.appendChild(ov)
  rtxEditOv = ov
}
window.rtxEditarCerrar = () => { if (rtxEditOv) { rtxEditOv.remove(); rtxEditOv = null } }
window.rtxEditarGuardar = async (id) => {
  const monto = parseFloat(document.getElementById('rtx-edit-monto').value)
  const banco = document.getElementById('rtx-edit-banco').value
  if (!monto || monto <= 0) { window.toast?.('El monto debe ser mayor a cero', 'error'); return }
  const btn = document.querySelector('.rtx-edit-acts .rtx-b.ok'); if (btn) { btn.disabled = true; btn.textContent = 'Guardando…' }
  try {
    const { data, error } = await rtxSb().rpc('tx_editar_entrega', { p_entrega_id: id, p_monto: monto, p_banco: banco })
    if (error) throw error
    if (!data?.ok) { window.toast?.(data?.error || 'No se pudo editar', 'error'); if (btn) { btn.disabled = false; btn.textContent = 'Guardar cambios' } return }
    window.toast?.('Entrega actualizada' + (data.reajustado ? ' · saldo recalculado' : ''), 'success')
    rtxLog('editar', `Editó ${rtxEntDesc(id)} → L. ${rtxFmt(monto)} · ${banco}`, id)
    rtxEditarCerrar()
    rtxConsultar(true)  // refresca para traer el saldo recalculado
  } catch (e) {
    window.toast?.('Error: ' + (e.message || e), 'error')
    if (btn) { btn.disabled = false; btn.textContent = 'Guardar cambios' }
  }
}

function rtxActualizarLocal(id, estado) {
  const e = rtxEntregas.find(x => x.id === id); if (e) e.estado = estado
  rtxRender()
}

window.rtxVerComprobante = (url) => {
  const ov = document.getElementById('rtx-overlay')
  document.getElementById('rtx-img').src = url
  ov.classList.add('show')
}
window.rtxCerrarComprobante = () => document.getElementById('rtx-overlay').classList.remove('show')

// ── Panel "Últimos 7 días" ──────────────────────────────────────────
const RTX_EST = {
  ok:      { ic: '✓', cl: 'e-ok',    t: 'Entregó ≥ sugerida' },
  menos:   { ic: '⚠', cl: 'e-menos', t: 'Entregó menos' },
  trabajo: { ic: '✗', cl: 'e-trab',  t: 'Trabajó sin entregar' },
  sin:     { ic: '■', cl: 'e-sin',   t: 'Sin actividad' },
}
const rtx7dFmt = n => 'L. ' + Number(n || 0).toLocaleString('en', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

// ── Estilos de celular ────────────────────────────────────────────────
// Van inyectados desde el JS a proposito: este archivo agrega sus <style>
// en tiempo de ejecucion, o sea DESPUES del bloque de index.html. Si las
// reglas moviles vivieran solo alla, .rtx-tab, .rtx-inp, .rtx-chip y
// .rtx-b quedarian pisadas por las que el JS define despues.
// Solo aplica bajo 640px: el escritorio no cambia en nada.
function rtxEnsureMobileCss() {
  if (document.getElementById('rtx-mobile-css')) return
  const st = document.createElement('style')
  st.id = 'rtx-mobile-css'
  st.textContent = `
    @media(max-width:640px){
      .rtx-tabs{overflow-x:auto;flex-wrap:nowrap;-webkit-overflow-scrolling:touch;
        scrollbar-width:none;padding-bottom:2px}
      .rtx-tabs::-webkit-scrollbar{display:none}
      .rtx-tab{white-space:nowrap;flex-shrink:0;font-size:12.5px;padding:8px 12px}
      .rtx-inp{font-size:13px;padding:9px 10px}
      .rtx-chip{font-size:11.5px;padding:4px 9px}
      .rtx-b{padding:10px 12px;font-size:12.5px}
      .rtx-7d-modal{max-height:92vh}
      .rtx-hist-form .rtx-inp{min-width:0;width:100%}
    }`
  document.head.appendChild(st)
}

function rtx7dEnsure() {
  if (document.getElementById('rtx-7d-overlay')) return
  const st = document.createElement('style')
  st.textContent = `
    .rtx-7d-ov{position:fixed;inset:0;background:rgba(0,0,0,.7);display:none;align-items:center;justify-content:center;z-index:9999;padding:16px}
    .rtx-7d-ov.show{display:flex}
    .rtx-7d-modal{background:var(--bg2,#15171c);border:1px solid var(--border,#2a2e37);border-radius:14px;max-width:560px;width:100%;max-height:88vh;overflow:auto;box-shadow:0 12px 40px rgba(0,0,0,.5)}
    .rtx-lbl{display:block;font-size:12px;color:var(--text2,#9aa0aa);text-transform:uppercase;letter-spacing:.04em;margin:10px 0 4px}
    .rtx-inp{width:100%;padding:9px 11px;background:var(--bg3,#1a1d24);border:1px solid var(--border,#2a2e37);border-radius:9px;color:var(--text,#e8eaed);font-size:14px;box-sizing:border-box}
    .rtx-inp:focus{outline:none;border-color:var(--blue,#4a90e2)}
    .rtx-caja-row{display:flex;justify-content:space-between;align-items:center;gap:10px;padding:9px 11px;background:var(--bg3,#1a1d24);border:1px solid var(--border,#2a2e37);border-radius:9px;margin-bottom:7px}
    .rtx-caja-row.off{opacity:.55}
    .rtx-caja-acc{display:flex;gap:6px}
    .rtx-7d-head{display:flex;justify-content:space-between;align-items:center;padding:14px 18px;border-bottom:1px solid var(--border,#2a2e37);position:sticky;top:0;background:var(--bg2,#15171c)}
    .rtx-7d-head h3{margin:0;font-size:14px;color:var(--gold,#f0a500);font-weight:700}
    .rtx-7d-head button{background:none;border:none;color:var(--text2,#9aa0aa);font-size:18px;cursor:pointer;line-height:1}
    .rtx-7d-load{padding:30px;text-align:center;color:var(--text2,#9aa0aa)}
    .rtx-7d-cards{display:grid;grid-template-columns:repeat(3,1fr);gap:10px;padding:16px 18px}
    .rtx-7d-cards>div{background:var(--bg3,#1c1f26);border:1px solid var(--border,#2a2e37);border-radius:10px;padding:10px 12px}
    .rtx-7d-cards span{display:block;font-size:10px;letter-spacing:.5px;color:#8b919b;text-transform:uppercase;margin-bottom:4px}
    .rtx-7d-cards b{font-size:14px;color:var(--text,#e8eaed)}
    .rtx-7d-tbl{width:100%;border-collapse:collapse}
    .rtx-7d-tbl th,.rtx-7d-tbl td{padding:9px 18px;font-size:13px;border-bottom:1px solid #23262e;text-align:left}
    .rtx-7d-tbl th{color:#8b919b;font-weight:600;font-size:11px;text-transform:uppercase;letter-spacing:.4px}
    .rtx-7d-tbl td.r,.rtx-7d-tbl th.r{text-align:right}
    .rtx-7d-tbl td.c,.rtx-7d-tbl th.c{text-align:center}
    .rtx-7d-tbl td{color:var(--text,#d4d7dc)}
    .rtx-est{display:inline-flex;width:22px;height:22px;align-items:center;justify-content:center;border-radius:6px;font-size:12px;font-weight:700}
    .rtx-est.e-ok{background:rgba(46,160,67,.18);color:var(--green-fg,#3fb950)}
    .rtx-est.e-menos{background:rgba(210,153,34,.18);color:#d29922}
    .rtx-est.e-trab{background:rgba(218,54,51,.18);color:var(--red-fg,#f85149)}
    .rtx-est.e-sin{background:rgba(56,139,253,.18);color:#58a6ff}
    .rtx-7d-leg{display:flex;flex-wrap:wrap;gap:12px;padding:12px 18px 18px;font-size:11px;color:#8b919b}
    .rtx-7d-leg i{font-style:normal;font-weight:700;margin-right:3px}
    .rtx-7d-leg .e-ok{color:var(--green-fg,#3fb950)}.rtx-7d-leg .e-menos{color:#d29922}
    .rtx-7d-leg .e-trab{color:var(--red-fg,#f85149)}.rtx-7d-leg .e-sin{color:#58a6ff}
    .rtx-b.wa{background:rgba(22,163,74,.16)!important;color:var(--green-fg,#3fb950)!important;border:1px solid rgba(22,163,74,.45)!important}
    .rtx-b.conex{background:rgba(210,153,34,.16)!important;color:#d29922!important;border:1px solid rgba(210,153,34,.45)!important}
    .rtx-search{width:100%;padding:10px 14px;margin:12px 0 10px;background:var(--bg2,#15171c);border:1px solid var(--border,#2a2e37);border-radius:10px;color:var(--text,#e8eaed);font-size:14px;box-sizing:border-box}
    .rtx-search::placeholder{color:#6b7280}
    .rtx-chips{display:flex;flex-wrap:wrap;gap:7px;margin-bottom:10px}
    .rtx-chip{background:var(--bg2,#15171c);border:1px solid var(--border,#2a2e37);border-radius:20px;padding:5px 13px;font-size:12px;color:var(--text2,#9aa0aa);cursor:pointer}
    .rtx-chip b{color:var(--text,#e8eaed);font-weight:700;margin-left:2px}
    .rtx-chip.on{background:rgba(240,165,0,.16);border-color:rgba(240,165,0,.5);color:var(--gold,#f0a500)}
    .rtx-chip.on b{color:var(--gold,#f0a500)}
    .rtx-hist-sug{position:absolute;z-index:40;left:0;right:0;top:100%;margin-top:4px;background:var(--bg2,#15171c);
      border:1px solid var(--border,#2a2e37);border-radius:10px;overflow:hidden;max-height:280px;overflow-y:auto;
      box-shadow:0 8px 24px rgba(0,0,0,.5)}
    .rtx-hist-sug.hidden{display:none}
    .rtx-hist-sug-i{display:block;width:100%;text-align:left;background:none;border:none;
      border-bottom:1px solid #22252c;padding:8px 11px;cursor:pointer}
    .rtx-hist-sug-i:last-child{border-bottom:none}
    .rtx-hist-sug-i:hover{background:var(--bg3,#1c1f26)}
    .rtx-hist-sug-nm{display:block;color:var(--text,#e8eaed);font-size:13px}
    .rtx-hist-sug-md{display:block;color:var(--text2,#8b93a3);font-size:11px;margin-top:1px}
    .rtx-hist-sug-n{padding:9px 11px;color:var(--text2,#8b93a3);font-size:12px}
    .mot-lpk{margin-top:5px;font-size:12px;padding:4px 9px;border-radius:7px;display:inline-block}
    .mot-lpk b{font-weight:700}
    .mot-lpk span{color:var(--text2,#8b93a3);margin-left:6px;font-size:11px}
    .mot-lpk.ok{background:rgba(63,185,80,.10);border:1px solid rgba(63,185,80,.35);color:var(--green-fg,#3fb950)}
    .mot-lpk.bad{background:rgba(248,81,73,.12);border:1px solid rgba(248,81,73,.5);color:var(--red-fg,#f85149)}
    .mot-lpk.none{background:var(--bg2,#15171c);border:1px solid var(--border,#2a2e37);color:var(--text2,#8b93a3)}
    .mot-bajos{border-color:rgba(248,81,73,.45)!important;color:var(--red-fg,#f85149)!important}
    .mot-bajos b{color:var(--red-fg,#f85149);font-weight:700;margin-left:3px}
    .mot-bajos.on{background:rgba(248,81,73,.16)!important;border-color:rgba(248,81,73,.7)!important}
    .mot-bajos-res{font-size:12px;color:var(--red-fg,#f85149);margin:2px 0 8px}
    .rtx-chip-gps{border-color:rgba(239,68,68,.45);color:var(--red-fg,#f87171)}
    .rtx-chip-gps b{color:var(--red-fg,#f87171)}
    .rtx-chip-gps.on{background:rgba(239,68,68,.16);border-color:rgba(239,68,68,.7);color:var(--red-fg,#f87171)}
    .rtx-chip-gps.on b{color:var(--red-fg,#f87171)}
    /* Pestañas */
    .rtx-tabs{display:flex;flex-wrap:wrap;gap:8px;margin:14px 0 16px}
    .rtx-tab{background:var(--bg2,#15171c);border:1px solid var(--border,#2a2e37);border-radius:10px;padding:9px 18px;font-size:14px;font-weight:600;color:var(--text2,#9aa0aa);cursor:pointer}
    .rtx-tab.on{background:#2563eb;border-color:#2563eb;color:#fff}
    /* Dashboard */
    .dash-fecha{display:flex;align-items:center;gap:8px;background:var(--bg2,#15171c);border:1px solid var(--border,#2a2e37);border-radius:10px;padding:8px 10px;margin-bottom:14px}
    .dash-nav{background:var(--bg3,#1f232b);border:1px solid var(--border,#2a2e37);border-radius:8px;color:var(--text,#e8eaed);width:34px;height:34px;font-size:18px;cursor:pointer}
    .dash-date{flex:1;background:transparent;border:none;color:var(--text,#e8eaed);font-size:14px;text-align:center}
    .dash-hoy{background:rgba(22,163,74,.18);border:1px solid rgba(22,163,74,.5);border-radius:8px;color:var(--green-fg,#3fb950);padding:7px 14px;font-size:13px;font-weight:700;cursor:pointer}
    .dash-stats{display:grid;grid-template-columns:repeat(3,1fr);gap:10px;margin-bottom:14px}
    .dash-stat{background:var(--bg2,#15171c);border:1px solid var(--border,#2a2e37);border-radius:12px;padding:16px;text-align:center}
    .dash-n{font-size:22px;font-weight:800}
    .dash-n.green{color:var(--green-fg,#3fb950)}.dash-n.blue{color:var(--blue-fg,#4a90e2)}.dash-n.amber{color:var(--gold,#f0a500)}
    .dash-l{font-size:12px;color:var(--text2,#9aa0aa);margin-top:4px}
    .dash-card{background:var(--bg2,#15171c);border:1px solid var(--border,#2a2e37);border-radius:12px;padding:16px;margin-bottom:14px}
    .dash-card-t{font-size:14px;font-weight:700;color:var(--text,#e8eaed);margin-bottom:12px}
    .dash-row{display:flex;justify-content:space-between;align-items:center;padding:9px 0;border-bottom:1px solid #21242b;font-size:14px;color:var(--text,#cfd3da)}
    .dash-row:last-child{border-bottom:none}
    .dash-row b{color:var(--text,#e8eaed)}.dash-row small{color:var(--text2,#8b8f98);font-weight:400}
    .dash-pend{background:var(--bg3,#1a1d24);border:1px solid var(--border,#2a2e37);border-radius:10px;padding:12px;margin-bottom:10px}
    .dash-pend-top{display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap}
    .dash-pend-id{font-size:14px;color:var(--text,#e8eaed)}.dash-pend-id b{color:var(--gold,#f0a500)}
    .dash-pend-dias{font-size:11px;font-weight:700;padding:3px 9px;border-radius:12px}
    .dash-pend-dias.rojo{background:#7f1d1d;color:var(--red-fg,#fca5a5)}
    .dash-pend-dias.amber{background:#78350f;color:var(--amber-fg,#fcd34d)}
    .dash-pend-dias.gris{background:rgba(120,128,140,.18);color:var(--text2,#9aa0aa)}
    .dash-pend-sub{font-size:12px;color:var(--text2,#9aa0aa);margin:7px 0 10px}
    .dash-pend-acc{display:flex;flex-wrap:wrap;gap:7px}
    .dash-audit-bar{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-bottom:14px}
    .dash-audit-btn{background:var(--bg2,#15171c);border:1px solid var(--border,#2a2e37);border-radius:10px;padding:9px 14px;font-size:13px;font-weight:600;color:var(--text,#cfd3da);cursor:pointer}
    .dash-audit-btn:hover{border-color:var(--blue,#4a90e2)}
    .dash-audit-btn.on{background:#b45309;border-color:#b45309;color:#fff}
    .dash-audit-hint{font-size:11px;color:var(--text2,#8b8f98)}
    .dash-audit-sub{font-size:12px;color:var(--text2,#9aa0aa);margin-bottom:12px}
    .dash-audit-km{font-size:13px;font-weight:700;color:var(--gold,#f0a500);background:rgba(240,165,0,.14);border-radius:8px;padding:3px 10px;white-space:nowrap}
    .dash-audit-falta{color:var(--red-fg,#fca5a5)}
    .dash-audit-volver{margin-bottom:12px}
    .dash-audit-actions{display:flex;flex-wrap:wrap;gap:8px;margin-bottom:12px}
    .dash-audit-actions .dash-audit-volver{margin-bottom:0}
    .dash-audit-export{border-color:rgba(63,185,80,.4);color:var(--green-fg,#3fb950)}
    .rtx-b.call{background:rgba(74,144,226,.16)!important;color:var(--blue-fg,#4a90e2)!important;border:1px solid rgba(74,144,226,.45)!important;text-decoration:none;display:inline-flex;align-items:center}
    .rtx-b.edit{background:rgba(168,85,247,.16)!important;color:#c084fc!important;border:1px solid rgba(168,85,247,.45)!important}
    .rtx-b.ok{background:rgba(22,163,74,.2)!important;color:var(--green-fg,#3fb950)!important;border:1px solid rgba(22,163,74,.5)!important}
    .rtx-edit-ov{position:fixed;inset:0;background:rgba(0,0,0,.6);display:flex;align-items:center;justify-content:center;z-index:9999;padding:16px}
    .rtx-edit-modal{background:var(--bg3,#1a1d24);border:1px solid var(--border,#2a2e37);border-radius:14px;padding:22px;width:100%;max-width:380px}
    .rtx-edit-modal h3{margin:0 0 4px;font-size:17px;color:var(--text,#e8eaed)}
    .rtx-edit-sub{font-size:13px;color:var(--text2,#9aa0aa);margin-bottom:16px}
    .rtx-edit-modal label{display:block;font-size:12px;color:var(--text2,#9aa0aa);margin:12px 0 5px;text-transform:uppercase;letter-spacing:.04em}
    .rtx-edit-modal input,.rtx-edit-modal select{width:100%;padding:11px 12px;background:var(--bg2,#15171c);border:1px solid var(--border,#2a2e37);border-radius:9px;color:var(--text,#e8eaed);font-size:15px;box-sizing:border-box}
    .rtx-edit-warn{background:rgba(240,165,0,.12);border:1px solid rgba(240,165,0,.35);color:var(--gold,#f0a500);font-size:12px;padding:10px;border-radius:9px;margin-top:14px;line-height:1.4}
    .rtx-edit-acts{display:flex;gap:9px;margin-top:18px}
    .rtx-edit-acts .rtx-b{flex:1;justify-content:center;padding:11px}
    .dash-subtotal{text-align:right;color:var(--green-fg,#3fb950);font-weight:700;font-size:14px;margin:4px 0 12px}
    .dash-subtotal small{color:var(--text2,#8b8f98);font-weight:400}
    .dash-orden{background:var(--bg3,#1f232b);border:1px solid var(--border,#2a2e37);border-radius:8px;color:var(--text2,#9aa0aa);padding:5px 11px;font-size:12px;font-weight:600;cursor:pointer}
    .dash-orden.on{background:rgba(74,144,226,.16);border-color:rgba(74,144,226,.5);color:var(--blue-fg,#4a90e2)}
    .dash-dep{padding:9px 0;border-bottom:1px solid #21242b}
    .dash-dep:last-child{border-bottom:none}
    .dash-dep-top{display:flex;justify-content:space-between;align-items:center;gap:8px;font-size:14px;color:var(--text,#e8eaed)}
    .dash-dep-top b{color:var(--gold,#f0a500)}
    .dash-dep-amt{color:var(--green-fg,#3fb950);font-weight:700;white-space:nowrap}
    .dash-dep-sub{font-size:12px;color:var(--text2,#8b8f98);margin-top:3px}
    .rtx-b.notas{background:rgba(120,113,108,.18)!important;color:var(--text,#d6d3d1)!important;border:1px solid rgba(120,113,108,.45)!important}
    .rtx-b.notas.mia{background:rgba(59,130,246,.18)!important;color:#93c5fd!important;border:1px solid rgba(59,130,246,.5)!important}
    .rtx-b.notas.resp{background:rgba(34,197,94,.20)!important;color:var(--green-fg,#86efac)!important;border:1px solid rgba(34,197,94,.55)!important}
    .rtx-b.notas.otro{background:rgba(240,165,0,.18)!important;color:var(--amber-fg,#f5c451)!important;border:1px solid rgba(240,165,0,.5)!important}
    .rtx-b.notas.super{background:rgba(239,68,68,.18)!important;color:var(--red-fg,#fca5a5)!important;border:1px solid rgba(239,68,68,.55)!important}
    .rtx-notas-modal{max-width:440px}
    .rtx-notas-lista{max-height:300px;overflow-y:auto;margin:14px 0}
    .rtx-nota{background:var(--bg-inset,#12131a);border-radius:7px;padding:9px 11px;margin-bottom:8px}
    .rtx-nota-top{display:flex;align-items:center;gap:8px;margin-bottom:5px}
    .rtx-nota-autor{font-size:11px;font-weight:700;padding:2px 8px;border-radius:5px}
    .rtx-nota-fecha{font-size:11px;color:var(--text2,#8b8f98);flex:1}
    .rtx-nota-arch{background:none;border:none;color:var(--text2,#8b8f98);cursor:pointer;font-size:14px;padding:0 2px}
    .rtx-nota-txt{font-size:14px;color:var(--text,#e5e7eb);line-height:1.45}
    .rtx-notas-input{width:100%;padding:11px;background:var(--bg2,#15171c);border:1px solid var(--border,#2a2e37);border-radius:9px;color:var(--text,#e8eaed);font-size:14px;box-sizing:border-box;resize:vertical;font-family:inherit}
    .mot-lista{margin-top:4px}
    .mot-barra{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-bottom:12px}
    .mot-row{background:var(--bg2,#15171c);border:1px solid var(--border,#2a2e37);border-radius:10px;padding:13px;margin-bottom:9px}
    .mot-row.off{opacity:.6}
    .mot-top{display:flex;justify-content:space-between;align-items:center;gap:8px}
    .mot-id{font-size:14px;color:var(--text,#e8eaed)}.mot-id b{color:var(--gold,#f0a500)}
    .mot-estado{font-size:11px;font-weight:700;padding:3px 9px;border-radius:12px}
    .mot-estado.on{background:rgba(22,163,74,.18);color:var(--green-fg,#3fb950)}
    .mot-estado.off{background:rgba(120,128,140,.18);color:var(--text2,#9aa0aa)}
    .mot-sub{font-size:12px;color:var(--text2,#9aa0aa);margin:7px 0}
    .mot-sub b{color:var(--text,#cfd3da)}.mot-sub b.mot-debe{color:var(--gold,#f0a500)}
    .mot-acts{display:flex;flex-wrap:wrap;gap:7px;margin-top:6px}   /* en celular los 3 botones no caben en una línea */
    /* ── Fotos del motorista ── */
    .mot-cab{display:flex;gap:11px;align-items:flex-start}
    .mot-cab-txt{flex:1;min-width:0}
    .mot-av{width:46px;height:46px;border-radius:50%;flex:0 0 auto;overflow:hidden;display:flex;align-items:center;justify-content:center;font-weight:700;font-size:15px;color:#fff;border:1px solid var(--border,#2a2e37);background:var(--bg3,#1b1e25);position:relative}
    .mot-av.clic{cursor:pointer}
    .mot-av img{width:100%;height:100%;object-fit:cover;display:block}
    .mot-av[data-n]::after{content:attr(data-n);position:absolute;right:-2px;bottom:-2px;background:var(--bg,#0d1117);color:var(--text2,#9aa0aa);font-size:9px;line-height:1;padding:2px 4px;border-radius:7px;border:1px solid var(--border,#2a2e37)}
    .mot-visor{position:fixed;inset:0;background:rgba(0,0,0,.92);z-index:10001;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;padding:16px}
    .mot-visor img{max-width:100%;max-height:76vh;border-radius:10px;object-fit:contain}
    .mot-visor-bar{display:flex;gap:10px;align-items:center;color:#fff;font-size:13px;flex-wrap:wrap;justify-content:center}
    .mot-fotos{display:grid;grid-template-columns:repeat(auto-fill,minmax(104px,1fr));gap:10px;margin-top:6px}
    .mot-slot{min-width:0}
    .mot-slot-prev{width:100%;height:84px;border-radius:10px;border:1px dashed var(--border,#2a2e37);background:var(--bg2,#15171c);display:flex;align-items:center;justify-content:center;overflow:hidden;color:var(--text2,#8b8f98);font-size:11px}
    .mot-slot-prev img{width:100%;height:100%;object-fit:cover}
    .mot-slot-btns{display:flex;gap:4px;margin-top:5px}
    .mot-slot-btns button{flex:1;padding:6px 0;font-size:11px;border-radius:7px;border:1px solid var(--border,#2a2e37);background:var(--bg2,#15171c);color:var(--text,#e8eaed);cursor:pointer}
    .mot-slot-btns button:active{background:var(--bg3,#1a1d24)}
  `
  document.head.appendChild(st)
  const ov = document.createElement('div')
  ov.id = 'rtx-7d-overlay'; ov.className = 'rtx-7d-ov'
  ov.innerHTML = `<div class="rtx-7d-modal">
    <div class="rtx-7d-head"><h3 id="rtx-7d-title">Últimos 7 días</h3><button onclick="rtxCerrar7dias()">✕</button></div>
    <div id="rtx-7d-body"></div>
  </div>`
  ov.addEventListener('click', e => { if (e.target === ov) window.rtxCerrar7dias() })
  document.body.appendChild(ov)
}

function rtx7dRender(d) {
  document.getElementById('rtx-7d-title').textContent =
    `Últimos 7 días · Unidad ${d.unidad} · ${d.nombre || ''}`
  const filas = (d.dias || []).map(x => {
    const e = RTX_EST[x.estado] || RTX_EST.sin
    return `<tr>
      <td>${x.fecha}</td>
      <td class="r">${Number(x.entrega) > 0 ? rtx7dFmt(x.entrega) : '—'}</td>
      <td class="r">${x.suger == null ? '—' : rtx7dFmt(x.suger)}</td>
      <td class="r">${x.tiene_km ? Number(x.km).toFixed(1) : '—'}</td>
      <td class="c"><span class="rtx-est ${e.cl}" title="${e.t}">${e.ic}</span></td>
    </tr>`
  }).join('')
  document.getElementById('rtx-7d-body').innerHTML = `
    <div class="rtx-7d-cards">
      <div><span>Tarifa base</span><b>${rtx7dFmt(d.tarifa_base)}</b></div>
      <div><span>Saldo deudor</span><b>${rtx7dFmt(d.saldo)}</b></div>
      <div><span>Prom. entrega</span><b>${rtx7dFmt(d.prom_entrega)}</b></div>
    </div>
    <table class="rtx-7d-tbl">
      <thead><tr><th>Fecha</th><th class="r">Entrega</th><th class="r">T. suger</th><th class="r">KM</th><th class="c">Estado</th></tr></thead>
      <tbody>${filas}</tbody>
    </table>
    <div class="rtx-7d-leg">
      <span><i class="e-ok">✓</i>Entregó ≥ sugerida</span>
      <span><i class="e-menos">⚠</i>Entregó menos</span>
      <span><i class="e-trab">✗</i>Trabajó sin entregar</span>
      <span><i class="e-sin">■</i>Sin actividad</span>
    </div>`
}

window.rtxVer7dias = async (identidad, unidad, fecha) => {
  rtx7dEnsure()
  const ov = document.getElementById('rtx-7d-overlay')
  document.getElementById('rtx-7d-body').innerHTML = '<div class="rtx-7d-load">Cargando…</div>'
  document.getElementById('rtx-7d-title').textContent = 'Últimos 7 días'
  ov.classList.add('show')
  try {
    const { data, error } = await rtxSb().rpc('tx_ultimos_7dias', {
      p_identidad: identidad, p_unidad: unidad, p_fecha: fecha
    })
    if (error) throw error
    if (!data?.ok) { document.getElementById('rtx-7d-body').innerHTML = `<div class="rtx-7d-load">${data?.error || 'Sin datos'}</div>`; return }
    rtx7dRender(data)
  } catch (e) {
    document.getElementById('rtx-7d-body').innerHTML = `<div class="rtx-7d-load">Error: ${e.message || e}</div>`
  }
}
window.rtxCerrar7dias = () => document.getElementById('rtx-7d-overlay')?.classList.remove('show')

// ── Filtros client-side (búsqueda + chips) ──
window.rtxBuscar = (v) => { rtxFBusqueda = v || ''; rtxRender() }
window.rtxChipEstado = (v) => { rtxFEstado = v; rtxRender() }
window.rtxChipMedio = (v) => { rtxFMedio = v; rtxRender() }
// Alterna el filtro de GPS: volver a tocarlo lo apaga, que es lo que uno
// espera de un chip que no tiene par "Todas" al lado.
window.rtxChipGps = () => { rtxFGps = !rtxFGps; rtxRender() }

// ── Pestañas (Solicitudes / Dashboard) ──
let rtxDashFecha = ''  // yyyy-mm-dd
let rtxDashData = null // último resultado del dashboard (para filtrar pendientes sin re-consultar)
let rtxDashBusqueda = ''
let rtxDashCaja = 'todas'
let rtxDepBanco = 'todas'   // filtro de banco en Depósitos del día
let rtxDepOrden = 'hora'    // 'hora' | 'unidad'
// ── Auditoría KM vs entregas ──
let rtxDashAudit = ''         // '' | 'no_entrego' | 'no_cubrio'
let rtxDashAuditData = null   // { diaKM, lista }
let rtxDashAuditLoading = false
const RTX_KM_TRABAJO = 50     // km mínimos para considerar que la unidad "trabajó"

window.rtxTab = (tab) => {
  const tabs = ['sol', 'dash', 'mot', 'km', 'hist', 'gps', 'altas']
  tabs.forEach(t => {
    const tb = document.getElementById('rtx-tab-' + t)
    const pn = document.getElementById('rtx-pane-' + t)
    if (tb) tb.classList.toggle('on', t === tab)
    if (pn) pn.classList.toggle('hidden', t !== tab)
  })
  if (tab === 'dash') {
    if (!rtxDashFecha) rtxDashFecha = rtxHoy()
    rtxRenderDashboard()
  } else if (tab === 'mot') {
    rtxMotCargar()
  } else if (tab === 'km') {
    rtxKmAbrir()
  } else if (tab === 'hist') {
    rtxHistAbrir()
  } else if (tab === 'gps') {
    rtxGpsAbrir()
  } else if (tab === 'altas') {
    window.rtxAltasAbrir?.()
  }
}

window.rtxDashCambiarFecha = (dir) => {
  const d = new Date(rtxDashFecha + 'T12:00:00'); d.setDate(d.getDate() + dir)
  rtxDashFecha = d.toISOString().slice(0, 10); rtxDashAudit = ''; rtxDashAuditData = null; rtxRenderDashboard()
}
window.rtxDashHoy = () => { rtxDashFecha = rtxHoy(); rtxDashAudit = ''; rtxDashAuditData = null; rtxRenderDashboard() }
window.rtxDashSetFecha = (v) => { if (v) { rtxDashFecha = v; rtxDashAudit = ''; rtxDashAuditData = null; rtxRenderDashboard() } }

function rtxDashPendiente(p) {
  const tel = p.telefono || ''
  const sinHist = (p.dias_sin === null || p.dias_sin === undefined)
  const msg = encodeURIComponent(`Hola ${p.nombre || ''}, te escribimos de Tecnimax. ${sinHist ? 'No tenemos entregas recientes registradas' : `Tenés ${p.dias_sin} día(s) sin entregar (última: ${p.ultima_entrega})`}. Por favor comunicate para coordinar tu pago. Gracias.`)
  const waBtn = tel
    ? `<button class="rtx-b wa" onclick="rtxWa('${tel}','${msg}')"><svg class=ico aria-hidden=true><use href=#i-message></use></svg> WhatsApp</button>`
    : `<button class="rtx-b ghost" disabled>Sin teléfono</button>`
  const llamarBtn = tel ? `<a class="rtx-b call" href="tel:${tel}">📞 Llamar</a>` : ''
  const nc = p.notas_count || 0
  const identNorm = String(p.identidad || '').replace(/\D/g, '')
  const notasBtn = `<button class="rtx-b notas" data-ident="${identNorm}" onclick="rtxNotasAbrir('${p.identidad}','${p.unidad}','${(p.nombre || '').replace(/'/g, '')}')"><svg class=ico aria-hidden=true><use href=#i-notes></use></svg> Notas${nc ? ' (' + nc + ')' : ''}</button>`
  // Texto y color del badge según días sin entregar (idéntico al Sheets)
  let diasCls, diasLabel
  if (sinHist) { diasCls = 'gris'; diasLabel = 'Sin entregas registradas' }
  else if (p.dias_sin >= 4) { diasCls = 'rojo'; diasLabel = `${p.dias_sin} días sin entregar` }
  else if (p.dias_sin === 3) { diasCls = 'rojo'; diasLabel = 'Pendiente tres' }
  else if (p.dias_sin === 2) { diasCls = 'rojo'; diasLabel = 'Pendiente dos' }
  else { diasCls = 'amber'; diasLabel = 'Pendiente hoy' }
  return `
    <div class="dash-pend">
      <div class="dash-pend-top">
        <div class="dash-pend-id"><b>#${p.unidad}</b> · ${p.nombre || '—'}</div>
        <div class="dash-pend-dias ${diasCls}">${diasLabel}</div>
      </div>
      <div class="dash-pend-sub">
        Última: ${p.ultima_entrega} · Saldo: L. ${rtxFmt(p.saldo)}${p.caja ? ' · Caja: ' + p.caja : ''}${p.grupo ? ' · Grupo ' + p.grupo : ''}
      </div>
      <div class="dash-pend-acc">
        <button class="rtx-b ghost" onclick="rtxVer7dias('${p.identidad}','${p.unidad}','${rtxDashFecha}')"><svg class=ico aria-hidden=true><use href=#i-calendar></use></svg> 7 días</button>
        ${notasBtn}${waBtn}${llamarBtn}
      </div>
    </div>`
}

window.rtxRenderDashboard = async (silent = false) => {
  const pane = document.getElementById('rtx-pane-dash')
  if (!pane) return
  if (!rtxDashFecha) rtxDashFecha = rtxHoy()
  if (!silent && !pane.innerHTML) pane.innerHTML = '<div class="rtx-empty">Cargando…</div>'
  let r
  try {
    const { data, error } = await rtxSb().rpc('tx_dashboard', { p_fecha: rtxDashFecha })
    if (error) throw error
    r = data
  } catch (e) {
    if (!silent) pane.innerHTML = '<div class="rtx-empty">Error: ' + (e.message || e) + '</div>'
    return
  }
  if (!r || !r.ok) { if (!silent) pane.innerHTML = '<div class="rtx-empty">Sin datos para esa fecha.</div>'; return }
  rtxDashData = r
  rtxDashPintar()
  rtxCargarNotasResumen(r.pendientes)      // colorea los botones de Notas según el autor de la última
  rtxAutoSnapshot(rtxDashFecha, !silent)   // apertura real: inmediato · refresco por timer: throttled a 3 min
}

// Pinta el dashboard completo (lo fijo + los pendientes filtrados)
function rtxDashPintar() {
  const pane = document.getElementById('rtx-pane-dash')
  const r = rtxDashData
  if (!pane || !r) return

  // preservar foco del buscador de pendientes
  const oldS = document.getElementById('dash-search')
  const hadFocus = oldS && document.activeElement === oldS
  const caret = oldS ? oldS.selectionStart : null

  const barra = `
    <div class="dash-fecha">
      <button class="dash-nav" onclick="rtxDashCambiarFecha(-1)">‹</button>
      <input type="date" class="dash-date" value="${rtxDashFecha}" onchange="rtxDashSetFecha(this.value)">
      <button class="dash-nav" onclick="rtxDashCambiarFecha(1)">›</button>
      <button class="dash-hoy" onclick="rtxDashHoy()">Hoy</button>
    </div>`
  const resumen = `
    <div class="dash-stats">
      <div class="dash-stat"><div class="dash-n green">L. ${rtxFmt(r.recaudado)}</div><div class="dash-l">Recaudado</div></div>
      <div class="dash-stat"><div class="dash-n blue">${r.depositos}</div><div class="dash-l">Depósitos</div></div>
      <div class="dash-stat"><div class="dash-n amber">${r.faltan}</div><div class="dash-l">Faltan</div></div>
    </div>`
  const desg = (r.desglose || []).map(d =>
    `<div class="dash-row"><span>${d.banco}</span><b>L. ${rtxFmt(d.monto)} <small>(${d.cantidad})</small></b></div>`).join('')
  const desglose = `<div class="dash-card"><div class="dash-card-t">Desglose por forma de pago</div>${desg || '<div class="rtx-empty">Sin depósitos aprobados.</div>'}</div>`

  // ── Pendientes con buscador + chips por caja ──
  const todos = r.pendientes || []
  // conteos por caja
  const cajas = {}
  let sinCaja = 0
  todos.forEach(p => { const c = p.caja; if (c) cajas[c] = (cajas[c] || 0) + 1; else sinCaja++ })
  const chipC = (val, label, n) => `<button class="rtx-chip ${rtxDashCaja === val ? 'on' : ''}" onclick="rtxDashChipCaja('${String(val).replace(/'/g, '')}')">${label} <b>${n}</b></button>`
  let chips = chipC('todas', 'Todas', todos.length)
  Object.keys(cajas).sort().forEach(c => { chips += chipC(c, c, cajas[c]) })
  if (sinCaja) chips += chipC('__sin__', 'Sin caja', sinCaja)
  const chipsHtml = `<div class="rtx-chips">${chips}</div>`
  const search = `<input id="dash-search" class="rtx-search" type="text" placeholder="Buscar por unidad o nombre…" value="${rtxDashBusqueda.replace(/"/g, '&quot;')}" oninput="rtxDashBuscar(this.value)" autocomplete="off">`

  // filtrar
  const q = rtxDashBusqueda.trim().toLowerCase()
  const filtrados = todos.filter(p => {
    if (rtxDashCaja === '__sin__') { if (p.caja) return false }
    else if (rtxDashCaja !== 'todas' && p.caja !== rtxDashCaja) return false
    if (q) {
      const hay = [p.unidad, p.nombre].some(x => String(x || '').toLowerCase().includes(q))
      if (!hay) return false
    }
    return true
  })
  // ── Motoristas pendientes: SOLO cuando la fecha seleccionada es hoy ──
  // (para días pasados no aplica; el indicador "días sin entregar" ya acumula eso)
  const esHoy = (rtxDashFecha === rtxHoy())
  let pendientes = ''
  if (esHoy) {
    const pend = filtrados.map(rtxDashPendiente).join('')
    pendientes = `<div class="dash-card">
      <div class="dash-card-t">Motoristas pendientes (${r.faltan})</div>
      ${search}${chipsHtml}
      ${pend || '<div class="rtx-empty">Sin resultados para este filtro.</div>'}
    </div>`
  }

  // ── Depósitos del día (entregas aprobadas, con chips por banco y orden por unidad) ──
  const deps = r.depositos_lista || []
  const dcajas = {}
  deps.forEach(d => { const b = d.banco || '—'; dcajas[b] = (dcajas[b] || 0) + 1 })
  const dChip = (val, label, n) => `<button class="rtx-chip ${rtxDepBanco === val ? 'on' : ''}" onclick="rtxDepChip('${String(val).replace(/'/g, '')}')">${label} <b>${n}</b></button>`
  let dchips = dChip('todas', 'Todas', deps.length)
  Object.keys(dcajas).sort().forEach(b => { dchips += dChip(b, b, dcajas[b]) })
  // filtrar por banco
  let dfilt = rtxDepBanco === 'todas' ? deps.slice() : deps.filter(d => (d.banco || '—') === rtxDepBanco)
  // ordenar
  if (rtxDepOrden === 'unidad') dfilt.sort((a, b) => (parseInt(a.unidad, 10) || 0) - (parseInt(b.unidad, 10) || 0))
  // subtotal del filtro
  const subTot = dfilt.reduce((s, d) => s + (parseFloat(d.monto) || 0), 0)
  const depRows = dfilt.map(d =>
    `<div class="dash-dep">
       <div class="dash-dep-top"><span><b>#${d.unidad}</b> · ${d.nombre || '—'}</span><span class="dash-dep-amt">L. ${rtxFmt(d.monto)}</span></div>
       <div class="dash-dep-sub">${d.banco} · ${d.hora || ''}</div>
     </div>`).join('')
  const ordenBtn = `<button class="dash-orden ${rtxDepOrden === 'unidad' ? 'on' : ''}" onclick="rtxDepToggleOrden()">${rtxDepOrden === 'unidad' ? '↕ Por unidad' : '↕ Ordenar por unidad'}</button>`
  const depositos = `<div class="dash-card">
    <div class="dash-card-t" style="display:flex;justify-content:space-between;align-items:center">
      <span>Depósitos del día</span>${ordenBtn}
    </div>
    <div class="rtx-chips">${dchips}</div>
    <div class="dash-subtotal">Subtotal: L. ${rtxFmt(subTot)} <small>(${dfilt.length})</small></div>
    ${depRows || '<div class="rtx-empty">Sin depósitos aprobados para esta fecha.</div>'}
  </div>`

  // ── Barra de auditoría (solo cuando la fecha es hoy) ──
  const auditBar = esHoy ? `
    <div class="dash-audit-bar">
      <button class="dash-audit-btn ${rtxDashAudit === 'no_entrego' ? 'on' : ''}" onclick="rtxDashAuditar('no_entrego')"><svg class=ico aria-hidden=true><use href=#i-search></use></svg> Trabajó y no entregó</button>
      <button class="dash-audit-btn ${rtxDashAudit === 'no_cubrio' ? 'on' : ''}" onclick="rtxDashAuditar('no_cubrio')"><svg class=ico aria-hidden=true><use href=#i-moneybag></use></svg> Entregó pero no cubrió</button>
      <span class="dash-audit-hint">Trabajó = recorrió más de ${RTX_KM_TRABAJO} km</span>
    </div>` : ''

  if (esHoy && rtxDashAudit) {
    window.pintarSinPerderFoco(pane, barra + resumen + auditBar + rtxDashAuditCard())
  } else {
    window.pintarSinPerderFoco(pane, barra + resumen + auditBar + desglose + pendientes + depositos)
  }

  rtxColorearNotasBtns()   // pinta el botón Notas según el autor de la última nota

  // El buscador no se reemplaza mientras se escribe (ver js/foco.js); esto solo cubre el caso raro de que sí.
  if (hadFocus && document.activeElement?.id !== 'dash-search') {
    const ne = document.getElementById('dash-search')
    if (ne) { ne.focus(); if (caret != null) { try { ne.setSelectionRange(caret, caret) } catch (e) {} } }
  }
}

window.rtxDashBuscar = (v) => { rtxDashBusqueda = v || ''; rtxDashPintar() }
window.rtxDashChipCaja = (v) => { rtxDashCaja = v; rtxDashPintar() }
window.rtxDepChip = (v) => { rtxDepBanco = v; rtxDashPintar() }
window.rtxDepToggleOrden = () => { rtxDepOrden = (rtxDepOrden === 'unidad') ? 'hora' : 'unidad'; rtxDashPintar() }

// ── Auditoría: cruza KM del día anterior con entregas ──
// "Trabajó" = recorrió > RTX_KM_TRABAJO km. "Ayer" = día de KM más reciente
// anterior a la fecha del dashboard (resuelve fines de semana automáticamente).
async function rtxDashDiaKM(antesDe) {
  try {
    const { data } = await rtxSb().rpc('tx_km_fechas')
    const fechas = (Array.isArray(data) ? data : []).filter(f => f < antesDe)
    fechas.sort()
    return fechas.length ? fechas[fechas.length - 1] : null
  } catch (e) { return null }
}
async function rtxDashKmMap(dia) {
  if (!dia) return {}
  try {
    const { data } = await rtxSb().rpc('tx_km_listar', { p_fecha: dia })
    const m = {}; (Array.isArray(data) ? data : []).forEach(k => { m[String(k.unidad)] = parseFloat(k.km) || 0 })
    return m
  } catch (e) { return {} }
}
// Computa la lista de auditoría para un modo/fecha SIN tocar la UI. Reutilizable por el
// auditor visual (rtxDashAuditar) y por el auto-snapshot.
function rtxAddDays(f, n) { const d = new Date(f + 'T12:00:00'); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10) }

// KM acumulado por unidad desde su última entrega ANTERIOR (exclusive) hasta 'hasta' (inclusive).
async function rtxKmAcumuladoDesdeUltima(unidades, hasta) {
  const acum = {}
  if (!unidades || !unidades.length) return acum
  try {
    const { data: prev } = await rtxSb().from('entregas_taxis')
      .select('unidad, fecha_deposito').lt('fecha_deposito', hasta).eq('estado', 'Aprobada')
      .in('unidad', unidades).order('fecha_deposito', { ascending: false })
    const ultima = {} // unidad -> última entrega previa
    ;(prev || []).forEach(d => { const u = String(d.unidad); if (!ultima[u]) ultima[u] = d.fecha_deposito })
    const desdeMin = Object.keys(ultima).length ? Object.values(ultima).sort()[0] : rtxAddDays(hasta, -60)
    const tope = desdeMin < rtxAddDays(hasta, -60) ? rtxAddDays(hasta, -60) : desdeMin  // acota a 60 días
    const { data: fdata } = await rtxSb().rpc('tx_km_fechas')
    const fechas = (Array.isArray(fdata) ? fdata : []).filter(f => f <= hasta && f > tope).sort()
    for (const f of fechas) {
      const m = await rtxDashKmMap(f)
      unidades.forEach(u => {
        const us = String(u); const desde = ultima[us]
        if (!desde || f > desde) acum[us] = (acum[us] || 0) + (m[us] || 0)  // solo km posteriores a su última entrega
      })
    }
  } catch (e) { /* si falla, queda en 0 */ }
  return acum
}

async function rtxComputeAudit(modo, fecha) {
  // "Trabajó y no entregó": audita la entrega de AYER (día ya cerrado). El KM es el de ESE MISMO día
  //   (trabajaron ese día y ese mismo día debían entregar) — para llamarlos hoy.
  // "Entregó pero no cubrió": audita la entrega de HOY (la fecha del dashboard) vs KM acumulado desde su última entrega.
  const entregaDia = modo === 'no_entrego' ? rtxAddDays(fecha, -1) : fecha
  const diaKM = modo === 'no_entrego' ? entregaDia : await rtxDashDiaKM(entregaDia)
  const kmMap = await rtxDashKmMap(diaKM)
  let lista = []
  if (modo === 'no_entrego') {
    let pend = []
    try { const { data } = await rtxSb().rpc('tx_dashboard', { p_fecha: entregaDia }); pend = (data && data.pendientes) || [] } catch (e) { pend = [] }
    lista = pend
      .map(p => ({ ...p, km: kmMap[String(p.unidad)] || 0 }))
      .filter(p => p.km > RTX_KM_TRABAJO)
      .sort((a, b) => b.km - a.km)
  } else if (modo === 'no_cubrio') {
    const { data } = await rtxSb().from('entregas_taxis')
      .select('unidad,identidad,nombre_conductor,monto,monto_esperado,saldo_deudor')
      .eq('fecha_deposito', entregaDia).eq('estado', 'Aprobada')
    const byU = {}
    ;(data || []).forEach(e => {
      const u = String(e.unidad)
      if (!byU[u]) byU[u] = { unidad: e.unidad, identidad: e.identidad || '', nombre: e.nombre_conductor, monto: 0, esperado: 0, saldo: 0 }
      byU[u].monto += parseFloat(e.monto) || 0
      byU[u].esperado = Math.max(byU[u].esperado, parseFloat(e.monto_esperado) || 0)
      byU[u].saldo = parseFloat(e.saldo_deudor) || 0
    })
    const kmAcum = await rtxKmAcumuladoDesdeUltima(Object.keys(byU), entregaDia)  // km acumulado desde su última entrega
    lista = Object.values(byU)
      .map(x => {
        const periodo = Math.max((x.esperado || 0) - (x.saldo || 0), 0)  // cuota del período (sin saldo histórico)
        const faltante = periodo - x.monto                               // lo que sube su saldo este período
        return { ...x, km: kmAcum[String(x.unidad)] || 0, periodo, faltante, saldoNuevo: (x.saldo || 0) + Math.max(faltante, 0) }
      })
      .filter(x => x.km > RTX_KM_TRABAJO && x.periodo > 0 && x.faltante > 0)
      .sort((a, b) => b.faltante - a.faltante)
    try {
      const unis = [...new Set(lista.map(x => x.unidad).filter(Boolean))]
      const idents = [...new Set(lista.map(x => x.identidad).filter(Boolean))]
      const telUni = {}, telId = {}
      if (unis.length) {
        const { data: du } = await rtxSb().from('tx_directorio').select('unidad, telefono').in('unidad', unis)
        ;(du || []).forEach(d => { if (d.telefono) telUni[String(d.unidad)] = d.telefono })
      }
      if (idents.length) {
        const { data: dm } = await rtxSb().from('tx_motoristas').select('identidad, telefono').in('identidad', idents)
        ;(dm || []).forEach(m => { if (m.telefono) telId[String(m.identidad)] = m.telefono })
      }
      lista.forEach(x => { x.telefono = telUni[String(x.unidad)] || telId[String(x.identidad)] || '' })
    } catch (e) { /* sin teléfono, los botones de WhatsApp/Llamar no aparecen */ }
  }
  return { diaKM, entregaDia, lista }
}

// Serializa la lista al detalle que se guarda en el snapshot
function rtxAuditDetalle(modo, lista) {
  return lista.map(x => modo === 'no_cubrio'
    ? { unidad: x.unidad, nombre: x.nombre, km: Number(x.km) || 0, periodo: Number(x.periodo) || 0, monto: Number(x.monto) || 0, faltante: Number(x.faltante) || 0, saldo: Number(x.saldo) || 0, saldoNuevo: Number(x.saldoNuevo) || 0, telefono: x.telefono || '' }
    : { unidad: x.unidad, nombre: x.nombre, km: Number(x.km) || 0, saldo: Number(x.saldo) || 0, ultima_entrega: x.ultima_entrega || '', dias_sin: (x.dias_sin != null ? x.dias_sin : ''), caja: x.caja || '', grupo: x.grupo || '', telefono: x.telefono || '' })
}

// Guarda un snapshot ya computado. silent=true → sin toasts (uso automático).
async function rtxAuditGuardarData(modo, fecha, d, silent) {
  if (!d || !Array.isArray(d.lista) || !d.lista.length) { if (!silent) window.toast?.('No hay datos para guardar', 'error'); return { ok: false } }
  try {
    const { data, error } = await rtxSb().rpc('tx_auditoria_guardar', {
      p_tipo: modo, p_fecha: fecha, p_dia_km: d.diaKM || null, p_total: d.lista.length, p_detalle: rtxAuditDetalle(modo, d.lista)
    })
    if (error) throw error
    if (!data?.ok) { if (!silent) window.toast?.(data?.error || 'No se pudo guardar', 'error'); return { ok: false } }
    return { ok: true, generado_nombre: data.generado_nombre }
  } catch (e) { if (!silent) window.toast?.('Error al guardar: ' + (e.message || e), 'error'); return { ok: false } }
}

window.rtxDashAuditar = async (modo) => {
  if (rtxDashAudit === modo) { rtxDashAudit = ''; rtxDashAuditData = null; rtxDashPintar(); return }
  rtxDashAudit = modo; rtxDashAuditLoading = true; rtxDashAuditData = null; rtxDashPintar()
  try {
    rtxDashAuditData = await rtxComputeAudit(modo, rtxDashFecha)
  } catch (e) {
    rtxDashAuditData = { diaKM: null, lista: [], error: e.message || String(e) }
  }
  rtxDashAuditLoading = false
  rtxDashPintar()
}

// ── Auto-snapshot: guarda ambos modos del día y REFRESCA al último estado (upsert en la base).
//    Se dispara en cada apertura real del Dashboard (inmediato) y, si queda abierto, el refresco
//    por timer lo actualiza como máximo cada 3 min. Requiere el upsert en tx_auditoria_guardar. ──
let rtxAutoSnapLast = 0
window.rtxAutoSnapshot = async (fecha, immediate) => {
  if (!fecha) return
  const now = Date.now()
  if (!immediate && now - rtxAutoSnapLast < 180000) return   // refresco por timer: máx 1 cada 3 min
  rtxAutoSnapLast = now
  try {
    for (const modo of ['no_entrego', 'no_cubrio']) {
      const d = await rtxComputeAudit(modo, fecha)
      if (d && Array.isArray(d.lista) && d.lista.length) await rtxAuditGuardarData(modo, fecha, d, true)
    }
  } catch (e) { /* silencioso: no molestar al usuario si algo falla */ }
}
window.rtxDashAuditCerrar = () => { rtxDashAudit = ''; rtxDashAuditData = null; rtxDashPintar() }

// Exporta la lista de auditoría actual a Excel (registro fijo para llamados de atención)
window.rtxDashAuditExportar = () => {
  if (typeof XLSX === 'undefined') { window.toast?.('No se pudo exportar (XLSX no disponible)', 'error'); return }
  const d = rtxDashAuditData
  if (!d || !Array.isArray(d.lista) || !d.lista.length) { window.toast?.('No hay datos para exportar', 'error'); return }
  const modo = rtxDashAudit
  const titulo = modo === 'no_cubrio' ? 'Entregó pero no cubrió' : 'Trabajó y no entregó'
  const gen = new Date().toLocaleString('es-HN', { timeZone: 'America/Tegucigalpa' })
  const aoa = [
    ['CONTAMAX · Auditoría Taxis · ' + titulo],
    ['Entrega auditada (día):', d.entregaDia || rtxDashFecha],
    ['KM tomado del día:', d.diaKM || '—'],
    ['Revisado el:', rtxDashFecha],
    ['Generado:', gen],
    ['Total unidades:', d.lista.length],
    []
  ]
  if (modo === 'no_cubrio') {
    aoa.push(['Unidad', 'Motorista', 'KM recorridos', 'Cuota período', 'Pagó', 'Faltó (sube saldo)', 'Saldo antes', 'Saldo nuevo', 'Teléfono'])
    d.lista.forEach(x => aoa.push([
      x.unidad || '', x.nombre || '', Number(x.km) || 0,
      Number(x.periodo) || 0, Number(x.monto) || 0, Number(x.faltante) || 0,
      Number(x.saldo) || 0, Number(x.saldoNuevo) || 0, x.telefono || ''
    ]))
  } else {
    aoa.push(['Unidad', 'Motorista', 'KM recorridos', 'Saldo', 'Última entrega', 'Días sin entregar', 'Caja', 'Grupo', 'Teléfono'])
    d.lista.forEach(x => aoa.push([
      x.unidad || '', x.nombre || '', Number(x.km) || 0,
      Number(x.saldo) || 0, x.ultima_entrega || '', (x.dias_sin != null ? x.dias_sin : ''),
      x.caja || '', x.grupo || '', x.telefono || ''
    ]))
  }
  try {
    const ws = XLSX.utils.aoa_to_sheet(aoa)
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, ws, 'Auditoría')
    XLSX.writeFile(wb, `Auditoria_${modo}_${rtxDashFecha}.xlsx`)
    window.logDescarga?.('Auditoría de taxis (Excel)', `${modo} · ${rtxDashFecha}`)
    window.toast?.('Exportado ✓', 'success')
  } catch (e) { window.toast?.('Error al exportar: ' + (e.message || e), 'error') }
}

// Guarda el snapshot en la base (consultable luego, con responsable y hora)
window.rtxDashAuditGuardar = async () => {
  const d = rtxDashAuditData
  if (!d || !Array.isArray(d.lista) || !d.lista.length) { window.toast?.('No hay datos para guardar', 'error'); return }
  const res = await rtxAuditGuardarData(rtxDashAudit, rtxDashFecha, d, false)
  if (res.ok) window.toast?.('Auditoría guardada ✓ · ' + (res.generado_nombre || ''), 'success')
}

// ── Visor de auditorías guardadas ──
function rtxAudEnsure() {
  if (document.getElementById('rtx-aud-overlay')) return
  const st = document.createElement('style')
  st.textContent = `
    .rtx-aud-ov{position:fixed;inset:0;background:rgba(0,0,0,.7);display:none;align-items:center;justify-content:center;z-index:9999;padding:16px}
    .rtx-aud-ov.show{display:flex}
    .rtx-aud-modal{background:var(--bg2,#15171c);border:1px solid #262a32;border-radius:14px;max-width:820px;width:100%;max-height:88vh;overflow:auto}
    .rtx-aud-head{display:flex;justify-content:space-between;align-items:center;padding:14px 16px;border-bottom:1px solid #262a32;position:sticky;top:0;background:var(--bg2,#15171c)}
    .rtx-aud-head h3{margin:0;font-size:15px}
    .rtx-aud-head button{background:none;border:none;color:var(--text2,#9aa0aa);font-size:18px;cursor:pointer}
    .rtx-aud-body{padding:14px 16px}
    .rtx-aud-row{display:flex;justify-content:space-between;align-items:center;gap:10px;background:var(--bg-inset,#0f1115);border:1px solid #262a32;border-radius:9px;padding:10px 12px;margin-bottom:8px}
    .rtx-aud-row .t{font-size:13px}
    .rtx-aud-row .m{font-size:11px;color:#8a8f98;margin-top:2px}
    .rtx-aud-tbl{width:100%;border-collapse:collapse;font-size:12px}
    .rtx-aud-tbl th,.rtx-aud-tbl td{border-bottom:1px solid #23262d;padding:6px 8px;text-align:left}
    .rtx-aud-tbl td.r,.rtx-aud-tbl th.r{text-align:right}
    .rtx-aud-load{padding:24px;text-align:center;color:#8a8f98}
    .rtx-aud-back{background:none;border:1px solid var(--border,#2a2e37);color:var(--text2,#9aa0aa);border-radius:7px;padding:4px 10px;font-size:12px;cursor:pointer;margin-bottom:10px}`
  document.head.appendChild(st)
  const ov = document.createElement('div')
  ov.id = 'rtx-aud-overlay'; ov.className = 'rtx-aud-ov'
  ov.innerHTML = `<div class="rtx-aud-modal">
    <div class="rtx-aud-head"><h3 id="rtx-aud-title">Auditorías guardadas</h3><button onclick="rtxAudCerrar()">✕</button></div>
    <div id="rtx-aud-body" class="rtx-aud-body"></div>
  </div>`
  ov.addEventListener('click', e => { if (e.target === ov) window.rtxAudCerrar() })
  document.body.appendChild(ov)
}
window.rtxAudCerrar = () => document.getElementById('rtx-aud-overlay')?.classList.remove('show')

let rtxAudSoloFecha = false   // visor: por defecto muestra TODAS las fechas (histórico)
let rtxAudDetalle = null      // último detalle cargado (para exportar a Excel)
window.rtxAudGuardadas = async (solo) => {
  if (solo !== undefined) rtxAudSoloFecha = solo
  rtxAudEnsure()
  const ov = document.getElementById('rtx-aud-overlay')
  const body = document.getElementById('rtx-aud-body')
  const pFecha = rtxAudSoloFecha ? rtxDashFecha : null
  document.getElementById('rtx-aud-title').textContent = rtxAudSoloFecha
    ? `Auditorías guardadas · ${rtxDashFecha}`
    : 'Auditorías guardadas · histórico'
  body.innerHTML = '<div class="rtx-aud-load">Cargando…</div>'
  ov.classList.add('show')
  try {
    const { data, error } = await rtxSb().rpc('tx_auditoria_listar', { p_fecha: pFecha, p_tipo: null })
    if (error) throw error
    // La RPC devuelve por fecha de guardado, no por la fecha auditada. Como el
    // snapshot de varios días se guarda de una sentada, todas caen en el mismo
    // minuto y el orden dentro de ese minuto es arbitrario: la lista salta
    // 09-04, 09-03, 09-13, 09-04… Se reordena por la fecha que importa, que es
    // la auditada, y el guardado queda solo como desempate.
    // Los dos tipos no se separan: las auditorías de un mismo día van juntas.
    const lista = (Array.isArray(data) ? [...data] : []).sort((x, y) => {
      const fx = x.fecha_auditada || '', fy = y.fecha_auditada || ''
      if (fx !== fy) return fy.localeCompare(fx)                 // más reciente primero
      const cx = x.created_at || '', cy = y.created_at || ''
      if (cx !== cy) return cy.localeCompare(cx)
      return String(x.tipo || '').localeCompare(String(y.tipo || ''))  // orden estable
    })
    const sel = on => on ? 'border-color:var(--gold,#d4af37);color:var(--gold,#d4af37)' : ''
    const toggle = `<div style="display:flex;gap:6px;margin-bottom:12px">
      <button class="rtx-aud-back" style="${sel(!rtxAudSoloFecha)}" onclick="rtxAudGuardadas(false)"><svg class=ico aria-hidden=true><use href=#i-calendar></use></svg> Todas las fechas</button>
      <button class="rtx-aud-back" style="${sel(rtxAudSoloFecha)}" onclick="rtxAudGuardadas(true)">Solo ${rtxDashFecha}</button>
    </div>`
    if (!lista.length) {
      body.innerHTML = toggle + `<div class="rtx-aud-load">No hay auditorías guardadas ${rtxAudSoloFecha ? 'para esta fecha' : 'todavía'}.<br>Generá una y tocá «💾 Guardar snapshot».</div>`
      return
    }
    body.innerHTML = toggle + lista.map(a => {
      const tipoTxt = a.tipo === 'no_cubrio' ? '💰 Entregó pero no cubrió' : '🔎 Trabajó y no entregó'
      const hora = rtxFechaHora(a.created_at)
      return `<div class="rtx-aud-row">
        <div><div class="t"><b>${tipoTxt}</b> · ${a.total} unidades <span style="color:#8a8f98;font-weight:400">· auditado ${a.fecha_auditada || '—'}</span></div>
        <div class="m">Guardado: ${hora} · por ${a.generado_nombre || '—'}</div></div>
        <button class="rtx-b" onclick="rtxAudVer('${a.id}')">Ver</button>
      </div>`
    }).join('')
  } catch (e) { body.innerHTML = `<div class="rtx-aud-load">Error: ${e.message || e}</div>` }
}

window.rtxAudVer = async (id) => {
  const body = document.getElementById('rtx-aud-body')
  body.innerHTML = '<div class="rtx-aud-load">Cargando…</div>'
  try {
    const { data, error } = await rtxSb().rpc('tx_auditoria_detalle', { p_id: id })
    if (error) throw error
    if (!data?.ok) { body.innerHTML = `<div class="rtx-aud-load">${data?.error || 'Sin datos'}</div>`; return }
    rtxAudDetalle = data
    const det = Array.isArray(data.detalle) ? data.detalle : []
    let head, filas
    if (data.tipo === 'no_cubrio') {
      head = '<tr><th>Unidad</th><th>Motorista</th><th class="r">KM</th><th class="r">Cuota período</th><th class="r">Pagó</th><th class="r">Faltó</th><th class="r">Saldo nuevo</th></tr>'
      filas = det.map(x => `<tr><td>#${x.unidad || ''}</td><td>${x.nombre || ''}</td><td class="r">${rtxFmt(x.km)}</td><td class="r">${rtxFmt(x.periodo)}</td><td class="r">${rtxFmt(x.monto)}</td><td class="r">${rtxFmt(x.faltante)}</td><td class="r">${rtxFmt(x.saldoNuevo)}</td></tr>`).join('')
    } else {
      head = '<tr><th>Unidad</th><th>Motorista</th><th class="r">KM</th><th class="r">Saldo</th><th>Última</th><th class="r">Días</th></tr>'
      filas = det.map(x => `<tr><td>#${x.unidad || ''}</td><td>${x.nombre || ''}</td><td class="r">${rtxFmt(x.km)}</td><td class="r">${rtxFmt(x.saldo)}</td><td>${x.ultima_entrega || '—'}</td><td class="r">${x.dias_sin != null && x.dias_sin !== '' ? x.dias_sin : '—'}</td></tr>`).join('')
    }
    const tipoTxt = data.tipo === 'no_cubrio' ? 'Entregó pero no cubrió' : 'Trabajó y no entregó'
    body.innerHTML = `
      <div style="display:flex;gap:6px;margin-bottom:10px">
        <button class="rtx-aud-back" onclick="rtxAudGuardadas()">← Volver a la lista</button>
        <button class="rtx-aud-back" onclick="rtxAudExportGuardada()"><svg class=ico aria-hidden=true><use href=#i-download></use></svg> Exportar a Excel</button>
      </div>
      <div class="m" style="font-size:12px;color:#8a8f98;margin-bottom:10px">${tipoTxt} · auditado ${data.fecha_auditada} · KM del ${data.dia_km || '—'} · guardado ${rtxFechaHora(data.created_at)} por ${data.generado_nombre || '—'}</div>
      <table class="rtx-aud-tbl"><thead>${head}</thead><tbody>${filas || ''}</tbody></table>`
  } catch (e) { body.innerHTML = `<div class="rtx-aud-load">Error: ${e.message || e}</div>` }
}

// Exporta a Excel un snapshot guardado (mismo formato que el export en vivo)
window.rtxAudExportGuardada = () => {
  if (typeof XLSX === 'undefined') { window.toast?.('No se pudo exportar (XLSX no disponible)', 'error'); return }
  const data = rtxAudDetalle
  if (!data || !Array.isArray(data.detalle) || !data.detalle.length) { window.toast?.('No hay datos para exportar', 'error'); return }
  const modo = data.tipo
  const titulo = modo === 'no_cubrio' ? 'Entregó pero no cubrió' : 'Trabajó y no entregó'
  const aoa = [
    ['CONTAMAX · Auditoría Taxis · ' + titulo],
    ['Fecha auditada:', data.fecha_auditada || '—'],
    ['KM tomado del día:', data.dia_km || '—'],
    ['Guardado:', rtxFechaHora(data.created_at) + ' · por ' + (data.generado_nombre || '—')],
    ['Total unidades:', data.detalle.length],
    []
  ]
  if (modo === 'no_cubrio') {
    aoa.push(['Unidad', 'Motorista', 'KM recorridos', 'Cuota período', 'Pagó', 'Faltó (sube saldo)', 'Saldo antes', 'Saldo nuevo', 'Teléfono'])
    data.detalle.forEach(x => aoa.push([
      x.unidad || '', x.nombre || '', Number(x.km) || 0,
      Number(x.periodo) || 0, Number(x.monto) || 0, Number(x.faltante) || 0,
      Number(x.saldo) || 0, Number(x.saldoNuevo) || 0, x.telefono || ''
    ]))
  } else {
    aoa.push(['Unidad', 'Motorista', 'KM recorridos', 'Saldo', 'Última entrega', 'Días sin entregar', 'Caja', 'Grupo', 'Teléfono'])
    data.detalle.forEach(x => aoa.push([
      x.unidad || '', x.nombre || '', Number(x.km) || 0,
      Number(x.saldo) || 0, x.ultima_entrega || '', (x.dias_sin != null ? x.dias_sin : ''),
      x.caja || '', x.grupo || '', x.telefono || ''
    ]))
  }
  try {
    const ws = XLSX.utils.aoa_to_sheet(aoa)
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, ws, 'Auditoría')
    XLSX.writeFile(wb, `Auditoria_${modo}_${data.fecha_auditada || 'guardada'}.xlsx`)
    window.logDescarga?.('Auditoría de taxis (Excel)', `${modo} · ${data.fecha_auditada || "guardada"}`)
    window.toast?.('Exportado ✓', 'success')
  } catch (e) { window.toast?.('Error al exportar: ' + (e.message || e), 'error') }
}
function rtxDashAuditCard() {
  if (rtxDashAuditLoading) return `<div class="dash-card"><div class="rtx-empty">Cargando auditoría…</div></div>`
  const d = rtxDashAuditData
  if (!d) return ''
  if (d.error) return `<div class="dash-card"><div class="rtx-empty">Error: ${d.error}</div></div>`
  const diaTxt = d.diaKM || 'sin KM previo'
  const volver = '<button class="rtx-b ghost dash-audit-volver" onclick="rtxDashAuditCerrar()">← Volver al dashboard</button>'
  const exportar = '<button class="rtx-b dash-audit-export" onclick="rtxDashAuditExportar()"><svg class=ico aria-hidden=true><use href=#i-download></use></svg> Exportar a Excel</button>'
  const guardar = '<button class="rtx-b dash-audit-save" onclick="rtxDashAuditGuardar()"><svg class=ico aria-hidden=true><use href=#i-device-floppy></use></svg> Guardar snapshot</button>'
  const guardadas = '<button class="rtx-b" onclick="rtxAudGuardadas()"><svg class=ico aria-hidden=true><use href=#i-folders></use></svg> Guardadas</button>'
  const barraAcc = `<div class="dash-audit-actions">${volver}${guardar}${exportar}${guardadas}</div>`
  const accPend = (p) => {
    const wa = p.telefono
      ? `<button class="rtx-b wa" onclick="rtxWa('${p.telefono}','${encodeURIComponent('Hola ' + (p.nombre || '') + ', te escribimos de Tecnimax para coordinar tu entrega. Gracias.')}')"><svg class=ico aria-hidden=true><use href=#i-message></use></svg> WhatsApp</button><a class="rtx-b call" href="tel:${p.telefono}">📞 Llamar</a>`
      : ''
    return `<button class="rtx-b ghost" onclick="rtxVer7dias('${p.identidad}','${p.unidad}','${rtxDashFecha}')"><svg class=ico aria-hidden=true><use href=#i-calendar></use></svg> 7 días</button>${wa}`
  }
  if (rtxDashAudit === 'no_entrego') {
    const rows = d.lista.map(p => `
      <div class="dash-pend">
        <div class="dash-pend-top">
          <div class="dash-pend-id"><b>#${p.unidad}</b> · ${p.nombre || '—'}</div>
          <div class="dash-audit-km">${rtxFmt(p.km)} km</div>
        </div>
        <div class="dash-pend-sub">Última: ${p.ultima_entrega || '—'} · Saldo: L. ${rtxFmt(p.saldo)}${p.caja ? ' · Caja: ' + p.caja : ''}${p.grupo ? ' · Grupo ' + p.grupo : ''}</div>
        <div class="dash-pend-acc">${accPend(p)}</div>
      </div>`).join('')
    return `<div class="dash-card">
      ${barraAcc}
      <div class="dash-card-t">🔎 Trabajó y no entregó (${d.lista.length})</div>
      <div class="dash-audit-sub">Unidades que recorrieron más de ${RTX_KM_TRABAJO} km el ${diaTxt} y no entregaron el ${d.entregaDia || rtxDashFecha} (revisado hoy ${rtxDashFecha}).</div>
      ${rows || `<div class="rtx-empty">Nadie cumple: o ya entregaron, o no superaron los ${RTX_KM_TRABAJO} km.</div>`}
    </div>`
  }
  if (rtxDashAudit === 'no_cubrio') {
    const rows = d.lista.map(x => `
      <div class="dash-pend">
        <div class="dash-pend-top">
          <div class="dash-pend-id"><b>#${x.unidad}</b> · ${x.nombre || '—'}</div>
          <div class="dash-audit-km">${rtxFmt(x.km)} km</div>
        </div>
        <div class="dash-pend-sub">Cuota del período: L. ${rtxFmt(x.periodo)} · Pagó: L. ${rtxFmt(x.monto)} · <b class="dash-audit-falta">Faltó: L. ${rtxFmt(x.faltante)}</b></div>
        <div class="dash-pend-sub" style="margin-top:2px">Su saldo sube de L. ${rtxFmt(x.saldo)} a <b class="dash-audit-falta">L. ${rtxFmt(x.saldoNuevo)}</b> — cobrar L. ${rtxFmt(x.faltante)} para que no caiga a CxC</div>
        <div class="dash-pend-acc">${accPend(x)}</div>
      </div>`).join('')
    return `<div class="dash-card">
      ${barraAcc}
      <div class="dash-card-t">💰 Entregó pero no cubrió (${d.lista.length})</div>
      <div class="dash-audit-sub">Unidades que acumularon más de ${RTX_KM_TRABAJO} km desde su última entrega y entregaron el ${d.entregaDia || rtxDashFecha}, pero pagaron menos que la cuota del período (reconciliación por km desde su última entrega, sin contar el saldo histórico). La columna km es el acumulado desde su última entrega.</div>
      ${rows || '<div class="rtx-empty">Nadie cumple el criterio.</div>'}
    </div>`
  }
  return ''
}

// ── Resumen de notas para colorear los botones del dashboard ──
// Mapa: identidad normalizada → { count, ultimo_autor, ultimo_mia, respondida }
let rtxNotasResumen = {}
async function rtxCargarNotasResumen(pendientes) {
  const idents = [...new Set((pendientes || []).map(p => String(p.identidad || '')).filter(Boolean))]
  if (!idents.length) { rtxNotasResumen = {}; rtxColorearNotasBtns(); return }
  try {
    const { data } = await rtxSb().rpc('tx_notas_resumen', { p_identidades: idents })
    const map = {}
    ;(Array.isArray(data) ? data : []).forEach(x => { map[String(x.identidad)] = x })
    rtxNotasResumen = map
  } catch (e) { /* si falla, los botones quedan en gris */ }
  rtxColorearNotasBtns()
}
function rtxColorearNotasBtns() {
  document.querySelectorAll('.rtx-b.notas[data-ident]').forEach(btn => {
    btn.classList.remove('mia', 'resp', 'otro', 'super')
    const info = rtxNotasResumen[btn.dataset.ident]
    if (!info || !info.count) return   // sin notas → gris (default)
    if (info.ultimo_es_super) { btn.classList.add('super'); btn.title = 'Nota del admin: ' + (info.ultimo_autor || '') }
    else if (info.respondida) { btn.classList.add('resp'); btn.title = 'Te respondió: ' + (info.ultimo_autor || '') }
    else if (info.ultimo_mia) { btn.classList.add('mia'); btn.title = 'Tu nota · esperando respuesta' }
    else { btn.classList.add('otro'); btn.title = 'Nota de ' + (info.ultimo_autor || 'otro') }
  })
}

// ── Notas por motorista (con color por autor) ──
let rtxNotasOv = null
let rtxNotasCtx = { identidad: '', unidad: '', nombre: '' }
// Paleta de colores; el color se asigna de forma determinística por nombre de autor
const RTX_NOTA_COLORES = ['#ef4444', '#6366f1', '#22c55e', '#f0a500', '#a855f7', '#06b6d4', '#ec4899', '#84cc16']
function rtxColorAutor(nombre) {
  let h = 0; const s = String(nombre || '?')
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0
  return RTX_NOTA_COLORES[h % RTX_NOTA_COLORES.length]
}

window.rtxNotasAbrir = (identidad, unidad, nombre) => {
  rtxNotasCtx = { identidad, unidad, nombre }
  const ov = document.createElement('div')
  ov.className = 'rtx-edit-ov show'
  ov.innerHTML = `
    <div class="rtx-edit-modal rtx-notas-modal">
      <h3>Notas · Unidad ${unidad}</h3>
      <div class="rtx-edit-sub">${nombre || ''}</div>
      <div id="rtx-notas-lista" class="rtx-notas-lista"><div class="rtx-empty">Cargando…</div></div>
      <textarea id="rtx-notas-input" class="rtx-notas-input" rows="2" placeholder="Escribí una nota (llamada, acuerdo, aviso…)"></textarea>
      <div class="rtx-edit-acts">
        <button class="rtx-b ghost" onclick="rtxNotasCerrar()">Cerrar</button>
        <button class="rtx-b ok" onclick="rtxNotasGuardar()">Agregar nota</button>
      </div>
    </div>`
  ov.onclick = (ev) => { if (ev.target === ov) rtxNotasCerrar() }
  document.body.appendChild(ov)
  rtxNotasOv = ov
  rtxNotasCargar()
}
window.rtxNotasCerrar = () => {
  if (rtxNotasOv) { rtxNotasOv.remove(); rtxNotasOv = null }
  // refrescar el dashboard para actualizar el conteo del botón
  if (document.getElementById('rtx-pane-dash') && !document.getElementById('rtx-pane-dash').classList.contains('hidden')) rtxRenderDashboard(true)
}
async function rtxNotasCargar() {
  const cont = document.getElementById('rtx-notas-lista')
  if (!cont) return
  try {
    const { data, error } = await rtxSb().rpc('tx_notas_listar', { p_identidad: rtxNotasCtx.identidad })
    if (error) throw error
    const notas = data || []
    if (!notas.length) { cont.innerHTML = '<div class="rtx-empty">Sin notas — será la primera gestión.</div>'; return }
    const esSuper = rtxEsSuper()
    cont.innerHTML = notas.map(n => {
      const color = rtxColorAutor(n.autor)
      const arch = esSuper ? `<button class="rtx-nota-arch" title="Archivar nota" onclick="rtxNotaArchivar('${n.id}')"><svg class=ico aria-hidden=true><use href=#i-package></use></svg></button>` : ''
      return `<div class="rtx-nota" style="border-left:3px solid ${tcol(color,'bd')}">
        <div class="rtx-nota-top">
          <span class="rtx-nota-autor" style="background:${color}22;color:${tcol(color,'fg')}">${n.autor}</span>
          <span class="rtx-nota-fecha">${n.fecha} ${n.hora}</span>${arch}
        </div>
        <div class="rtx-nota-txt">${(n.nota || '').replace(/</g, '&lt;')}</div>
      </div>`
    }).join('')
  } catch (e) { cont.innerHTML = '<div class="rtx-empty">Error: ' + (e.message || e) + '</div>' }
}
window.rtxNotasGuardar = async () => {
  const inp = document.getElementById('rtx-notas-input')
  const txt = (inp?.value || '').trim()
  if (!txt) { window.toast?.('Escribí la nota', 'error'); return }
  const btn = document.querySelector('.rtx-notas-modal .rtx-b.ok'); if (btn) { btn.disabled = true; btn.textContent = 'Guardando…' }
  try {
    const { data, error } = await rtxSb().rpc('tx_nota_agregar', { p_identidad: rtxNotasCtx.identidad, p_unidad: rtxNotasCtx.unidad, p_nota: txt })
    if (error) throw error
    if (!data?.ok) { window.toast?.(data?.error || 'No se pudo guardar', 'error'); if (btn) { btn.disabled = false; btn.textContent = 'Agregar nota' } return }
    if (inp) inp.value = ''
    await rtxNotasCargar()
    if (rtxDashData) rtxCargarNotasResumen(rtxDashData.pendientes)   // refresca el color del botón
  } catch (e) { window.toast?.('Error: ' + (e.message || e), 'error') }
  finally { if (btn) { btn.disabled = false; btn.textContent = 'Agregar nota' } }
}
window.rtxNotaArchivar = async (id) => {
  if (!confirm('¿Archivar esta nota? Quedará en el historial para consulta.')) return
  try {
    const { data, error } = await rtxSb().rpc('tx_nota_archivar', { p_nota_id: id })
    if (error) throw error
    if (!data?.ok) { window.toast?.(data?.error || 'No se pudo archivar', 'error'); return }
    await rtxNotasCargar()
  } catch (e) { window.toast?.('Error: ' + (e.message || e), 'error') }
}

// ── Pestaña Motoristas (maestro) ──
let rtxMotData = []
let rtxMotBusqueda = ''
let rtxMotFiltro = 'activos'  // 'activos' | 'inactivos' | 'todos'
let rtxMotOrden = 'nombre'    // 'nombre' | 'saldo'
// Rendimiento L./km por motorista. Se calcula sobre un período fijo porque
// comparar un mes contra una semana no dice nada.
let rtxMotLpk = null          // { identidad: {lpk, monto, km, unidades, entregas, diasKm} }
let rtxMotLpkDias = 30
let rtxMotLpkCargando = false
const RTX_LPK_MIN = 2.30      // por debajo de esto la unidad no se está pagando
let rtxMotSoloBajos = false   // ver únicamente los que no llegan al mínimo

async function rtxMotCargar() {
  const pane = document.getElementById('rtx-pane-mot')
  if (!pane) return
  if (!rtxMotData.length) pane.innerHTML = '<div class="rtx-empty">Cargando…</div>'
  try {
    const { data, error } = await rtxSb().rpc('tx_motoristas_listar')
    if (error) throw error
    rtxMotData = data || []
    rtxMotPintar()
    rtxMotCargarFotos()   // firma las URLs y repinta; la lista no espera por esto
  } catch (e) { pane.innerHTML = '<div class="rtx-empty">Error: ' + (e.message || e) + '</div>' }
}

// Lempiras recaudados por kilómetro, de todos los motoristas, en una sola
// pasada. Dos consultas, no una por motorista: 199 consultas serían inusables.
async function rtxMotCargarLpk() {
  if (rtxMotLpkCargando) return
  rtxMotLpkCargando = true
  rtxMotPintar()
  try {
    const hasta = rtxKmLocalDate()
    const d = new Date(); d.setDate(d.getDate() - (rtxMotLpkDias - 1))
    const desde = rtxKmLocalDate(d)

    const qEnt = () => rtxSb().from('entregas_taxis')
      .select('identidad, unidad, monto, fecha_deposito, estado')
      .gte('fecha_deposito', desde).lte('fecha_deposito', hasta)
    const entregas = window._fetchAllPag ? await window._fetchAllPag(qEnt) : ((await qEnt()).data || [])

    const qKm = () => rtxSb().from('km_diarios_taxis')
      .select('unidad, fecha, km_recorridos')
      .gte('fecha', desde).lte('fecha', hasta)
    const kms = window._fetchAllPag ? await window._fetchAllPag(qKm) : ((await qKm()).data || [])

    const norm = u => String(u || '').trim().replace(/^0+/, '')
    // km por unidad+día, quedándose con el mayor: la misma unidad aparece con y
    // sin ceros a la izquierda y sería el mismo recorrido contado dos veces.
    const kmDia = {}
    ;(kms || []).forEach(r => {
      const k = parseFloat(r.km_recorridos) || 0
      const key = norm(r.unidad) + '|' + r.fecha
      if (!(key in kmDia) || k > kmDia[key]) kmDia[key] = k
    })

    // ── Reparto de kilómetros ──
    // Cada km-día de una unidad es de QUIEN LA TENÍA ese día: el motorista cuya
    // última entrega con esa unidad es la más reciente hasta esa fecha. Así cada
    // kilómetro se asigna a una sola persona.
    //
    // Los dos criterios anteriores estaban mal, cada uno para un lado. Contar
    // solo los días con entrega dejaba fuera los días que manejó sin depositar,
    // que es justo lo que hay que ver. Contar todos los km de la unidad en el
    // período le cargaba 30 días a alguien que empezó hace tres.
    //
    // Los días posteriores a su última entrega siguen siendo suyos hasta que
    // otro entregue con esa unidad. Es intencional: si el carro anduvo y nadie
    // depositó, el rendimiento tiene que bajar.
    const porUnidad = {}
    ;(entregas || []).forEach(e => {
      if (!RTX_ESTADOS_VALIDOS.includes(e.estado)) return
      const u = norm(e.unidad); if (!u || !e.identidad || !e.fecha_deposito) return
      ;(porUnidad[u] = porUnidad[u] || []).push({ f: e.fecha_deposito, id: e.identidad })
    })
    Object.values(porUnidad).forEach(arr => arr.sort((a, b) => a.f < b.f ? -1 : a.f > b.f ? 1 : 0))

    const kmDe = {}       // identidad → km que le tocan
    const diasDe = {}     // identidad → días de GPS que le tocan
    let kmSinDueno = 0    // km anteriores a la primera entrega del período
    Object.keys(kmDia).forEach(key => {
      const i = key.indexOf('|')
      const u = key.slice(0, i), f = key.slice(i + 1)
      const arr = porUnidad[u]
      if (!arr || !arr.length) { kmSinDueno += kmDia[key]; return }
      let dueno = null
      for (const r of arr) { if (r.f <= f) dueno = r.id; else break }
      if (!dueno) { kmSinDueno += kmDia[key]; return }   // antes de que alguien la tomara
      kmDe[dueno] = (kmDe[dueno] || 0) + kmDia[key]
      diasDe[dueno] = (diasDe[dueno] || 0) + 1
    })

    const acc = {}
    ;(entregas || []).forEach(e => {
      if (!RTX_ESTADOS_VALIDOS.includes(e.estado)) return
      const id = e.identidad; if (!id) return
      const a = acc[id] || (acc[id] = { monto: 0, entregas: 0, unidades: new Set() })
      a.monto += parseFloat(e.monto) || 0
      a.entregas++
      const u = norm(e.unidad)
      if (u) a.unidades.add(u)
    })

    const out = {}
    Object.keys(acc).forEach(id => {
      const a = acc[id]
      const km = kmDe[id] || 0
      out[id] = {
        monto: a.monto, km, unidades: a.unidades.size,
        entregas: a.entregas, diasKm: diasDe[id] || 0,
        lpk: km > 0 ? a.monto / km : null
      }
    })
    rtxMotLpk = out
  } catch (e) {
    rtxMotLpk = null
    window.toast?.('No se pudo calcular L./km: ' + (e.message || e), 'error')
  } finally {
    rtxMotLpkCargando = false
    rtxMotPintar()
  }
}

window.rtxMotLpkToggle = () => {
  if (rtxMotLpk) { rtxMotLpk = null; rtxMotSoloBajos = false; rtxMotPintar(); return }
  rtxMotCargarLpk()
}
window.rtxMotBajos = () => { rtxMotSoloBajos = !rtxMotSoloBajos; rtxMotPintar() }
window.rtxMotLpkDiasSet = (v) => {
  rtxMotLpkDias = parseInt(v, 10) || 30
  if (rtxMotLpk || rtxMotLpkCargando) rtxMotCargarLpk()
}

// Línea de rendimiento en la tarjeta. Solo aparece con el cálculo activo.
function rtxMotLpkLinea(m) {
  if (!rtxMotLpk) return ''
  const r = rtxMotLpk[m.identidad]
  if (!r) return `<div class="mot-lpk none">Sin entregas en los últimos ${rtxMotLpkDias} días</div>`
  if (r.lpk == null) return `<div class="mot-lpk none">L. ${rtxFmt(r.monto)} · sin datos de GPS para calcular L./km</div>`
  const bajo = r.lpk < RTX_LPK_MIN
  const uds = r.unidades > 1 ? ` · ${r.unidades} unidades` : ''
  // Pocos días de GPS = poca muestra. Con 3 días, un solo día flojo mueve el
  // número entero, así que conviene no tratarlo como un veredicto.
  const pocos = r.diasKm > 0 && r.diasKm < 5 ? ` · ⚠️ solo ${r.diasKm} día(s)` : ''
  const tip = `L. ${rtxFmt(r.monto)} en ${r.entregas} entrega(s) · ${rtxFmt(r.km)} km en ${r.diasKm} día(s) con GPS`
    + ` · solo los días en que tuvo la unidad, dentro de los últimos ${rtxMotLpkDias}`
    + (r.diasKm < 5 ? '. Muestra corta: el valor puede moverse mucho con un día más.' : '')
  return `<div class="mot-lpk ${bajo ? 'bad' : 'ok'}" title="${tip}">
    <b>L. ${rtxFmt(r.lpk)}</b> por km${bajo ? ' · bajo el mínimo de L. ' + RTX_LPK_MIN.toFixed(2) : ''} <span>${rtxFmt(r.km)} km · ${r.diasKm} días · ${r.entregas} entregas${uds}${pocos}</span>
  </div>`
}

function rtxMotPintar() {
  const pane = document.getElementById('rtx-pane-mot')
  if (!pane) return
  const oldS = document.getElementById('rtx-mot-search')
  const hadFocus = oldS && document.activeElement === oldS
  const caret = oldS ? oldS.selectionStart : null

  const total = rtxMotData.length
  const nAct = rtxMotData.filter(m => m.activo).length
  const nInact = total - nAct
  const puedeAdmin = rtxMotAdmin()
  const chip = (val, label, n) => `<button class="rtx-chip ${rtxMotFiltro === val ? 'on' : ''}" onclick="rtxMotChip('${val}')">${label} <b>${n}</b></button>`
  const chips = `<div class="rtx-chips">${chip('activos', 'Activos', nAct)}${chip('inactivos', 'Inactivos', nInact)}${chip('todos', 'Todos', total)}</div>`
  const search = `<input id="rtx-mot-search" class="rtx-search" type="text" placeholder="Buscar por unidad, nombre o identidad…" value="${rtxMotBusqueda.replace(/"/g, '&quot;')}" oninput="rtxMotBuscar(this.value)" autocomplete="off">`
  const ordenBtn = `<button class="dash-orden ${rtxMotOrden === 'saldo' ? 'on' : ''}" onclick="rtxMotToggleOrden()">${rtxMotOrden === 'saldo' ? '↓ Por saldo adeudado' : '↕ Ordenar por saldo'}</button>`
  const addBtn = puedeAdmin ? `<button class="rtx-b ok" onclick="rtxMotAgregar()">+ Agregar motorista</button>` : ''
  const salidasBtn = `<button class="rtx-b" onclick="rtxSalidasGlobal()"><svg class=ico aria-hidden=true><use href=#i-door-exit></use></svg> Historial de salidas</button>`
  const cambiosBtn = `<button class="rtx-b" onclick="rtxCambiosUnidad()"><svg class=ico aria-hidden=true><use href=#i-repeat></use></svg> Cambios de unidad</button>`
  const cajasBtn = puedeAdmin ? `<button class="rtx-b" onclick="rtxCajasAdmin()"><svg class=ico aria-hidden=true><use href=#i-lock></use></svg> Cajas y PINs</button>` : ''
  const lpkBtn = `<button class="dash-orden ${rtxMotLpk ? 'on' : ''}" onclick="rtxMotLpkToggle()">${
    rtxMotLpkCargando ? '⏳ Calculando…' : (rtxMotLpk ? '✓ L. por km' : '📊 Ver L. por km')}</button>`
  // El conteo respeta el chip de activos/inactivos: si estás viendo activos, el
  // número tiene que ser el de activos en rojo, no el de toda la base.
  const enFiltroEstado = m => rtxMotFiltro === 'todos' || (rtxMotFiltro === 'activos' ? m.activo : !m.activo)
  const nBajos = rtxMotLpk
    ? rtxMotData.filter(m => enFiltroEstado(m) && (rtxMotLpk[m.identidad]?.lpk ?? null) !== null
                          && rtxMotLpk[m.identidad].lpk < RTX_LPK_MIN).length
    : 0
  const bajosBtn = rtxMotLpk
    ? `<button class="dash-orden mot-bajos ${rtxMotSoloBajos ? 'on' : ''}" onclick="rtxMotBajos()" title="Solo los que no llegan a L. ${RTX_LPK_MIN.toFixed(2)} por km">🔴 Bajo el mínimo <b>${nBajos}</b></button>`
    : ''
  const lpkDias = (rtxMotLpk || rtxMotLpkCargando)
    ? `<select class="dash-orden" onchange="rtxMotLpkDiasSet(this.value)" title="Período de cálculo">
         ${[7, 15, 30, 60, 90].map(d => `<option value="${d}" ${d === rtxMotLpkDias ? 'selected' : ''}>${d} días</option>`).join('')}
       </select>` : ''
  const barra = `<div class="mot-barra">${ordenBtn}${lpkBtn}${lpkDias}${bajosBtn}${salidasBtn}${cambiosBtn}${cajasBtn}${addBtn}</div>`

  const q = rtxMotBusqueda.trim().toLowerCase()
  const lista = rtxMotData.filter(m => {
    if (rtxMotFiltro === 'activos' && !m.activo) return false
    if (rtxMotFiltro === 'inactivos' && m.activo) return false
    if (q) { const hay = [m.unidad, m.nombre, m.identidad].some(x => String(x || '').toLowerCase().includes(q)); if (!hay) return false }
    // Los sin dato de km NO entran: no se sabe si andan mal, y meterlos acá
    // haría parecer que hay más problemas de los que hay.
    if (rtxMotSoloBajos && rtxMotLpk) {
      const l = rtxMotLpk[m.identidad]?.lpk
      if (l == null || l >= RTX_LPK_MIN) return false
    }
    return true
  })
  if (rtxMotOrden === 'saldo') lista.sort((a, b) => (parseFloat(b.saldo) || 0) - (parseFloat(a.saldo) || 0))
  // Con el L./km activo, los peores primero: son los que hay que mirar.
  // Sin dato de km quedan al final, no arriba: un null no es un mal resultado.
  else if (rtxMotLpk) lista.sort((a, b) => {
    const x = rtxMotLpk[a.identidad]?.lpk, y = rtxMotLpk[b.identidad]?.lpk
    if (x == null && y == null) return 0
    if (x == null) return 1
    if (y == null) return -1
    return x - y
  })

  const rows = lista.map(m => {
    const nEsc = (m.nombre || '').replace(/'/g, '\\\'')
    const acciones = puedeAdmin ? `
      <div class="mot-acts">
        <button class="rtx-b edit" onclick="rtxMotEditar('${m.identidad}')"><svg class=ico aria-hidden=true><use href=#i-edit></use></svg> Editar</button>
        <button class="rtx-b" onclick="rtxHistorial('${m.identidad}')"><svg class=ico aria-hidden=true><use href=#i-clipboard-list></use></svg> Estado de cuenta</button>
        <button class="rtx-b ${m.activo ? 'rec' : 'ok'}" onclick="rtxMotToggle('${m.identidad}', ${!m.activo})">${m.activo ? '⏸ Desactivar' : '▶ Activar'}</button>
      </div>` : ''
    return `<div class="mot-row ${m.activo ? '' : 'off'}">
      <div class="mot-cab">
        ${rtxMotAvatar(m, puedeAdmin)}
        <div class="mot-cab-txt">
      <div class="mot-top">
        <div class="mot-id"><b>#${m.unidad}</b> · ${m.nombre}</div>
        <span class="mot-estado ${m.activo ? 'on' : 'off'}">${m.activo ? 'Activo' : 'Inactivo'}</span>
      </div>
      <div class="mot-sub">Cédula: ${m.identidad} · Tarifa: L. ${rtxFmt(m.tarifa)} · Grupo ${m.grupo}${m.telefono ? ' · 📱 ' + m.telefono : ' · <span style="color:#d29922">sin teléfono</span>'} · Saldo: <b class="${m.saldo > 0 ? 'mot-debe' : ''}">L. ${rtxFmt(m.saldo)}</b></div>
      ${rtxMotLpkLinea(m)}
        </div>
      </div>
      ${acciones}
    </div>`
  }).join('')

  const vacio = rtxMotSoloBajos
    ? `<div class="rtx-empty">Ninguno por debajo de L. ${RTX_LPK_MIN.toFixed(2)} por km en los últimos ${rtxMotLpkDias} días. 👌</div>`
    : '<div class="rtx-empty">Sin resultados.</div>'
  const resumen = (rtxMotLpk && rtxMotSoloBajos && lista.length)
    ? `<div class="mot-bajos-res">${lista.length} motorista(s) bajo el mínimo · ordenados del peor al menos malo</div>` : ''
  window.pintarSinPerderFoco(pane, `${search}${chips}${barra}${resumen}<div class="mot-lista">${rows || vacio}</div>`)

  if (hadFocus && document.activeElement?.id !== 'rtx-mot-search') { const ne = document.getElementById('rtx-mot-search'); if (ne) { ne.focus(); if (caret != null) { try { ne.setSelectionRange(caret, caret) } catch (e) {} } } }
}

window.rtxMotBuscar = (v) => { rtxMotBusqueda = v || ''; rtxMotPintar() }
window.rtxMotChip = (v) => { rtxMotFiltro = v; rtxMotPintar() }
window.rtxMotToggleOrden = () => { rtxMotOrden = (rtxMotOrden === 'saldo') ? 'nombre' : 'saldo'; rtxMotPintar() }

window.rtxMotToggle = async (identidad, nuevoEstado) => {
  const m = rtxMotData.find(x => x.identidad === identidad)
  if (!m) return
  // Activar: simple. Desactivar: pedir motivo de salida y registrarlo en el historial.
  if (nuevoEstado) {
    if (!confirm(`¿Activar a ${m.nombre}?`)) return
    try {
      const { data, error } = await rtxSb().rpc('tx_motorista_toggle', { p_identidad: identidad, p_activo: true })
      if (error) throw error
      if (!data?.ok) { window.toast?.(data?.error || 'No se pudo', 'error'); return }
      m.activo = true; window.toast?.('Motorista activado', 'success'); rtxMotPintar()
    } catch (e) { window.toast?.('Error: ' + (e.message || e), 'error') }
    return
  }
  rtxSalidaModal(m)
}

// Modal de salida (motivo) al desactivar un motorista
let rtxSalidaOv = null
const RTX_MOTIVOS = ['Cambio de unidad', 'Voluntario', 'Accidente', 'Problemas personales', 'Deuda pendiente', 'Otro']
function rtxSalidaModal(m) {
  if (rtxSalidaOv) { rtxSalidaOv.remove(); rtxSalidaOv = null }
  const hoy = new Date().toLocaleDateString('en-CA')
  const ov = document.createElement('div')
  ov.className = 'rtx-7d-ov show'
  ov.innerHTML = `<div class="rtx-7d-modal" style="max-width:440px">
    <div class="rtx-7d-head"><h3 style="margin:0;font-size:15px">⏸ Desactivar motorista</h3>
      <button onclick="rtxSalidaCerrar()">✕</button></div>
    <div style="padding:16px 18px">
      <div style="font-weight:700">${m.nombre}</div>
      <div style="color:var(--text2,#8b8f98);font-size:12px;margin-bottom:14px">Cédula: ${m.identidad} · Saldo: L. ${rtxFmt(m.saldo)}</div>
      <label class="rtx-lbl">Fecha de salida</label>
      <input type="date" id="rtx-sal-fecha" value="${hoy}" class="rtx-inp">
      <label class="rtx-lbl">Motivo</label>
      <select id="rtx-sal-cat" class="rtx-inp">${RTX_MOTIVOS.map(c => `<option>${c}</option>`).join('')}</select>
      <label class="rtx-lbl">Detalle (opcional)</label>
      <textarea id="rtx-sal-detalle" class="rtx-inp" rows="2" placeholder="Ej: pasó al 6248 / chocó el carro / no debe tarifas"></textarea>
      <label class="rtx-lbl">Monto pendiente (se sugiere el saldo actual)</label>
      <input type="number" id="rtx-sal-monto" value="${(m.saldo || 0)}" step="0.01" class="rtx-inp">
      <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:14px">
        <button class="rtx-b ghost" onclick="rtxSalidaCerrar()">Cancelar</button>
        <button class="rtx-b rec" onclick="rtxSalidaGuardar('${m.identidad}')">Desactivar y registrar</button>
      </div>
    </div></div>`
  ov.onclick = (e) => { if (e.target === ov) rtxSalidaCerrar() }
  document.body.appendChild(ov); rtxSalidaOv = ov
}
window.rtxSalidaCerrar = () => { if (rtxSalidaOv) { rtxSalidaOv.remove(); rtxSalidaOv = null } }

// ── Historial global de salidas (todas) ──
let rtxSalGlobOv = null
let rtxSalGlobBusq = ''
let rtxSalGlobTimer = null
window.rtxSalidasGlobal = async () => {
  if (rtxSalGlobOv) { rtxSalGlobOv.remove(); rtxSalGlobOv = null }
  rtxSalGlobBusq = ''
  const ov = document.createElement('div')
  ov.className = 'rtx-7d-ov show'
  ov.innerHTML = `<div class="rtx-7d-modal" style="max-width:760px">
    <div class="rtx-7d-head"><h3 style="margin:0;font-size:15px">🚪 Historial de salidas</h3>
      <button onclick="rtxSalGlobCerrar()">✕</button></div>
    <div style="padding:14px 18px">
      <input id="rtx-salglob-search" class="rtx-inp" type="text" placeholder="Buscar por nombre, cédula o unidad…" oninput="rtxSalGlobBuscar(this.value)" autocomplete="off" style="margin-bottom:12px">
      <div id="rtx-salglob-body"><div style="color:var(--text2,#9aa0aa)">Cargando…</div></div>
    </div></div>`
  ov.onclick = (e) => { if (e.target === ov) rtxSalGlobCerrar() }
  document.body.appendChild(ov); rtxSalGlobOv = ov
  rtxSalGlobCargar()
}
window.rtxSalGlobCerrar = () => { if (rtxSalGlobOv) { rtxSalGlobOv.remove(); rtxSalGlobOv = null } }
window.rtxSalGlobBuscar = (v) => {
  rtxSalGlobBusq = v
  clearTimeout(rtxSalGlobTimer)
  rtxSalGlobTimer = setTimeout(rtxSalGlobCargar, 300)
}
async function rtxSalGlobCargar() {
  const body = document.getElementById('rtx-salglob-body')
  if (!body) return
  try {
    const { data, error } = await rtxSb().rpc('tx_salidas_listar', { p_busqueda: rtxSalGlobBusq || null })
    if (error) throw error
    const arr = Array.isArray(data) ? data : []
    if (!arr.length) { body.innerHTML = '<div style="color:var(--text2,#8b8f98);padding:8px">Sin salidas registradas.</div>'; return }
    const rows = arr.map(s => `<tr>
      <td style="white-space:nowrap">${s.fecha_salida}</td>
      <td>${s.nombre || '—'}<div style="color:var(--text2,#8b8f98);font-size:11px">${s.identidad}</div></td>
      <td>${s.unidad ? '#' + s.unidad : '—'}</td>
      <td>${s.motivo || '—'}</td>
      <td style="text-align:right;white-space:nowrap">${s.monto_pendiente > 0 ? 'L. ' + rtxFmt(s.monto_pendiente) : '—'}</td>
    </tr>`).join('')
    body.innerHTML = `
      <table class="rtx-7d-tbl" style="width:100%">
        <thead><tr><th>Fecha</th><th>Motorista</th><th>Unidad</th><th>Motivo</th><th style="text-align:right">Pendiente</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
      <div style="color:var(--text2,#8b8f98);font-size:11px;margin-top:8px">${arr.length} salida(s).</div>`
  } catch (e) {
    body.innerHTML = `<div style="color:var(--gold,#f0a500)">Error: ${e.message || e}</div>`
  }
}

// ── Historial de cambios de unidad ──
let rtxCambiosOv = null, rtxCambiosBusq = '', rtxCambiosTimer = null
window.rtxCambiosUnidad = async () => {
  if (rtxCambiosOv) { rtxCambiosOv.remove(); rtxCambiosOv = null }
  rtxCambiosBusq = ''
  const ov = document.createElement('div')
  ov.className = 'rtx-7d-ov show'
  ov.innerHTML = `<div class="rtx-7d-modal" style="max-width:760px">
    <div class="rtx-7d-head"><h3 style="margin:0;font-size:15px">🔁 Historial de cambios de unidad</h3>
      <button onclick="rtxCambiosCerrar()">✕</button></div>
    <div style="padding:14px 18px">
      <input id="rtx-cambios-search" class="rtx-inp" type="text" placeholder="Buscar por nombre, cédula o unidad…" oninput="rtxCambiosBuscar(this.value)" autocomplete="off" style="margin-bottom:12px">
      <div id="rtx-cambios-body"><div style="color:var(--text2,#9aa0aa)">Cargando…</div></div>
    </div></div>`
  ov.onclick = (e) => { if (e.target === ov) rtxCambiosCerrar() }
  document.body.appendChild(ov); rtxCambiosOv = ov
  rtxCambiosCargar()
}
window.rtxCambiosCerrar = () => { if (rtxCambiosOv) { rtxCambiosOv.remove(); rtxCambiosOv = null } }
window.rtxCambiosBuscar = (v) => {
  rtxCambiosBusq = v
  clearTimeout(rtxCambiosTimer)
  rtxCambiosTimer = setTimeout(rtxCambiosCargar, 300)
}
async function rtxCambiosCargar() {
  const body = document.getElementById('rtx-cambios-body')
  if (!body) return
  try {
    const { data, error } = await rtxSb().rpc('tx_cambios_unidad_listar', { p_busqueda: rtxCambiosBusq || null })
    if (error) throw error
    const arr = Array.isArray(data) ? data : []
    if (!arr.length) { body.innerHTML = '<div style="color:var(--text2,#8b8f98);padding:8px">Sin cambios de unidad registrados.</div>'; return }
    // El origen se muestra tal como quedo guardado. Antes cualquier valor que no
    // fuera 'caja' se pintaba como "Motorista", asi que los cambios administrativos
    // (la consolidacion del directorio) aparecian como si los hubiera hecho un
    // motorista y no habia forma de distinguirlos.
    const ORIGEN = {
      caja:                'Caja',
      motorista:           'Motorista',
      consolidacion:       'Consolidación',
      tx_asignar_unidad:   'Asignación'
    }
    const pintaOrigen = (o) => {
      const k = String(o || '').trim()
      if (!k) return '<span style="color:var(--text2,#8b8f98)">—</span>'
      const txt = ORIGEN[k] || k
      const admin = (k === 'consolidacion')
      return `<span style="${admin ? 'color:var(--text2,#8b8f98);font-style:italic' : ''}">${txt}</span>`
    }
    const rows = arr.map(c => `<tr>
      <td style="white-space:nowrap">${c.fecha || '—'}</td>
      <td>${c.nombre || '—'}<div style="color:var(--text2,#8b8f98);font-size:11px">${c.identidad}</div></td>
      <td style="white-space:nowrap">#${c.unidad_anterior || '—'} → <b style="color:var(--gold,#f0a500)">#${c.unidad_nueva || '—'}</b></td>
      <td>${pintaOrigen(c.origen)}</td>
    </tr>`).join('')
    body.innerHTML = `
      <table class="rtx-7d-tbl" style="width:100%">
        <thead><tr><th>Fecha</th><th>Motorista</th><th>Unidad</th><th>Origen</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
      <div style="color:var(--text2,#8b8f98);font-size:11px;margin-top:8px">${arr.length} cambio(s) de unidad.</div>`
  } catch (e) {
    body.innerHTML = `<div style="color:var(--gold,#f0a500)">Error: ${e.message || e}</div>`
  }
}

// ── Administración de cajas y PINs ──
let rtxCajasOv = null
window.rtxCajasAdmin = async () => {
  if (rtxCajasOv) { rtxCajasOv.remove(); rtxCajasOv = null }
  const ov = document.createElement('div')
  ov.className = 'rtx-7d-ov show'
  ov.innerHTML = `<div class="rtx-7d-modal" style="max-width:560px">
    <div class="rtx-7d-head"><h3 style="margin:0;font-size:15px">🔐 Cajas y PINs</h3>
      <button onclick="rtxCajasCerrar()">✕</button></div>
    <div style="padding:14px 18px" id="rtx-cajas-body"><div style="color:var(--text2,#9aa0aa)">Cargando…</div></div></div>`
  ov.onclick = (e) => { if (e.target === ov) rtxCajasCerrar() }
  document.body.appendChild(ov); rtxCajasOv = ov
  rtxCajasCargar()
}
window.rtxCajasCerrar = () => { if (rtxCajasOv) { rtxCajasOv.remove(); rtxCajasOv = null } }

async function rtxCajasCargar() {
  const body = document.getElementById('rtx-cajas-body')
  if (!body) return
  try {
    const { data, error } = await rtxSb().rpc('tx_cajas_listar')
    if (error) throw error
    const arr = Array.isArray(data) ? data : []
    const esc = s => String(s || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'")
    const rows = arr.map(c => `
      <div class="rtx-caja-row ${c.activo ? '' : 'off'}">
        <div><b>${c.nombre}</b>${c.activo ? '' : ' <span style="color:var(--text2,#8b8f98);font-size:11px">(inactiva)</span>'}</div>
        <div class="rtx-caja-acc">
          <button class="rtx-b" onclick="rtxCajaEditar('${c.id}','${esc(c.nombre)}')"><svg class=ico aria-hidden=true><use href=#i-edit></use></svg></button>
          <button class="rtx-b" onclick="rtxCajaPin('${c.id}','${esc(c.nombre)}')"><svg class=ico aria-hidden=true><use href=#i-key></use></svg> PIN</button>
          <button class="rtx-b ${c.activo ? 'rec' : 'ok'}" onclick="rtxCajaToggle('${c.id}', ${!c.activo})">${c.activo ? '⏸' : '▶'}</button>
        </div>
      </div>`).join('')
    body.innerHTML = `
      <div style="margin-bottom:12px">${rows || '<div style="color:var(--text2,#8b8f98)">Sin cajas. Agregá la primera abajo.</div>'}</div>
      <div style="border-top:1px solid var(--border,#2a2e37);padding-top:12px">
        <div style="font-weight:600;font-size:13px;margin-bottom:8px">Agregar caja nueva</div>
        <label class="rtx-lbl">Nombre</label>
        <input id="rtx-caja-nombre" class="rtx-inp" placeholder="Ej: Caja Tecnimax" autocomplete="off">
        <label class="rtx-lbl">PIN (mínimo 4 dígitos)</label>
        <input id="rtx-caja-pin" class="rtx-inp" type="text" inputmode="numeric" placeholder="••••" autocomplete="off">
        <button class="rtx-b ok" style="margin-top:10px;width:100%" onclick="rtxCajaAgregar()">+ Agregar caja</button>
      </div>
      <div id="rtx-puntos-sec" style="border-top:2px solid var(--border,#2a2e37);margin-top:16px;padding-top:14px">
        <div style="font-weight:700;font-size:14px;margin-bottom:4px">📍 Puntos de recolección</div>
        <div style="color:var(--text2,#8b8f98);font-size:11px;margin-bottom:10px">Banco = aparece a los motoristas para subir comprobante. Efectivo = solo a las cajas-PIN.</div>
        <div id="rtx-puntos-body"><div style="color:var(--text2,#9aa0aa)">Cargando…</div></div>
      </div>`
    rtxPuntosCargar()
  } catch (e) { body.innerHTML = `<div style="color:var(--gold,#f0a500)">Error: ${e.message || e}</div>` }
}

window.rtxCajaAgregar = async () => {
  const nombre = (document.getElementById('rtx-caja-nombre')?.value || '').trim()
  const pin = (document.getElementById('rtx-caja-pin')?.value || '').trim()
  if (!nombre) { window.toast?.('El nombre es obligatorio', 'error'); return }
  if (pin.length < 4) { window.toast?.('El PIN debe tener al menos 4 dígitos', 'error'); return }
  try {
    const { data, error } = await rtxSb().rpc('tx_caja_agregar', { p_nombre: nombre, p_pin: pin })
    if (error) throw error
    if (!data?.ok) { window.toast?.(data?.error || 'No se pudo', 'error'); return }
    window.toast?.('Caja agregada', 'success'); rtxCajasCargar()
  } catch (e) { window.toast?.('Error: ' + (e.message || e), 'error') }
}
window.rtxCajaEditar = async (id, nombreActual) => {
  const nombre = prompt('Nuevo nombre de la caja:', nombreActual)
  if (nombre == null || !nombre.trim()) return
  try {
    const { data, error } = await rtxSb().rpc('tx_caja_editar', { p_id: id, p_nombre: nombre.trim() })
    if (error) throw error
    if (!data?.ok) { window.toast?.(data?.error || 'No se pudo', 'error'); return }
    window.toast?.('Caja actualizada', 'success'); rtxCajasCargar()
  } catch (e) { window.toast?.('Error: ' + (e.message || e), 'error') }
}
window.rtxCajaPin = async (id, nombre) => {
  const pin = prompt(`Nuevo PIN para "${nombre}" (mínimo 4 dígitos):`, '')
  if (pin == null) return
  if (pin.trim().length < 4) { window.toast?.('El PIN debe tener al menos 4 dígitos', 'error'); return }
  try {
    const { data, error } = await rtxSb().rpc('tx_caja_cambiar_pin', { p_id: id, p_pin: pin.trim() })
    if (error) throw error
    if (!data?.ok) { window.toast?.(data?.error || 'No se pudo', 'error'); return }
    window.toast?.('PIN actualizado', 'success')
  } catch (e) { window.toast?.('Error: ' + (e.message || e), 'error') }
}
window.rtxCajaToggle = async (id, activo) => {
  try {
    const { data, error } = await rtxSb().rpc('tx_caja_toggle', { p_id: id, p_activo: activo })
    if (error) throw error
    if (!data?.ok) { window.toast?.(data?.error || 'No se pudo', 'error'); return }
    window.toast?.(activo ? 'Caja activada' : 'Caja desactivada', 'success'); rtxCajasCargar()
  } catch (e) { window.toast?.('Error: ' + (e.message || e), 'error') }
}

// ── Puntos de recolección (banco / efectivo) dentro del modal de cajas ──
// Cuentas de DETALLE de Caja y Bancos (1101xx) para los selectores. Se cachea.
let rtxCuentasCache = null
async function rtxCuentasCargar() {
  if (rtxCuentasCache) return rtxCuentasCache
  const { data, error } = await rtxSb().from('catalogo_cuentas')
    .select('codigo,nombre').eq('es_detalle', true).like('codigo', '1101%').order('codigo')
  if (error) throw error
  rtxCuentasCache = data || []
  return rtxCuentasCache
}
// Formatos de banco que el parser de conciliación soporta HOY (taxis).
const RTX_FORMATOS = ['BAC', 'Ficohsa']

async function rtxPuntosCargar() {
  const body = document.getElementById('rtx-puntos-body')
  if (!body) return
  try {
    const [res, cuentas] = await Promise.all([
      rtxSb().rpc('tx_puntos_listar'),
      rtxCuentasCargar()
    ])
    if (res.error) throw res.error
    const arr = Array.isArray(res.data) ? res.data : []
    const esc = s => String(s || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'")
    const optCuentas = (sel) => ['<option value="">— sin cuenta —</option>']
      .concat(cuentas.map(c => `<option value="${c.codigo}" ${c.codigo === sel ? 'selected' : ''}>${c.codigo} · ${esc(c.nombre)}</option>`))
      .join('')
    const optFormatos = (sel) => ['<option value="">— sin formato —</option>']
      .concat(RTX_FORMATOS.map(f => `<option value="${f}" ${f === sel ? 'selected' : ''}>${f}</option>`))
      .join('')

    const rows = arr.map(p => {
      const esBanco = p.tipo === 'banco'
      const badge = esBanco
        ? '<span style="background:rgba(37,99,235,.18);color:#6ea8ff;border-radius:5px;padding:1px 7px;font-size:11px">🏦 Banco</span>'
        : '<span style="background:rgba(22,163,74,.18);color:var(--green-fg,#7ee2a0);border-radius:5px;padding:1px 7px;font-size:11px">💵 Efectivo</span>'
      const avisos = []
      if (esBanco && !p.formato) avisos.push('falta formato')
      if (!p.cuenta_contable) avisos.push('falta cuenta')
      const aviso = avisos.length ? `<span style="color:var(--gold,#f0a500);font-size:11px"> ⚠ ${avisos.join(' · ')}</span>` : ''
      const formatoRow = esBanco ? `
        <div class="rtx-punto-fld">
          <label class="rtx-punto-lbl">Formato (lector)</label>
          <select class="rtx-inp rtx-punto-sel" onchange="rtxPuntoSetFormato('${p.id}', this.value)">${optFormatos(p.formato)}</select>
        </div>` : ''
      return `<div class="rtx-caja-row rtx-punto ${p.activo ? '' : 'off'}">
        <div class="rtx-punto-head">
          <div><b>${p.nombre}</b> ${badge}${p.activo ? '' : ' <span style="color:var(--text2,#8b8f98);font-size:11px">(inactivo)</span>'}${aviso}</div>
          <div class="rtx-caja-acc">
            <button class="rtx-b" onclick="rtxPuntoEditar('${p.id}','${esc(p.nombre)}','${p.tipo}')"><svg class=ico aria-hidden=true><use href=#i-edit></use></svg></button>
            <button class="rtx-b ${p.activo ? 'rec' : 'ok'}" onclick="rtxPuntoToggle('${p.id}', ${!p.activo})">${p.activo ? '⏸' : '▶'}</button>
          </div>
        </div>
        <div class="rtx-punto-grid">
          ${formatoRow}
          <div class="rtx-punto-fld">
            <label class="rtx-punto-lbl">Cuenta contable</label>
            <select class="rtx-inp rtx-punto-sel" onchange="rtxPuntoSetCuenta('${p.id}', this.value)">${optCuentas(p.cuenta_contable)}</select>
          </div>
        </div>
      </div>`
    }).join('')

    body.innerHTML = `
      <div style="margin-bottom:12px">${rows || '<div style="color:var(--text2,#8b8f98)">Sin puntos.</div>'}</div>
      <div style="border-top:1px solid var(--border,#2a2e37);padding-top:12px">
        <div style="font-weight:600;font-size:13px;margin-bottom:8px">Agregar punto nuevo</div>
        <label class="rtx-lbl">Nombre</label>
        <input id="rtx-punto-nombre" class="rtx-inp" placeholder="Ej: BAC 72XXXXX / Caja Centro" autocomplete="off">
        <label class="rtx-lbl">Tipo</label>
        <select id="rtx-punto-tipo" class="rtx-inp">
          <option value="banco">🏦 Banco (aparece a los motoristas)</option>
          <option value="efectivo">💵 Efectivo (solo cajas-PIN)</option>
        </select>
        <button class="rtx-b ok" style="margin-top:10px;width:100%" onclick="rtxPuntoAgregar()">+ Agregar punto</button>
        <div style="color:var(--text2,#8b8f98);font-size:11px;margin-top:8px">Tras agregar un banco, asignale su <b>formato</b> y <b>cuenta</b> en la fila.</div>
      </div>`
    rtxPuntosEnsureStyles()
  } catch (e) { body.innerHTML = `<div style="color:var(--gold,#f0a500)">Error: ${e.message || e}</div>` }
}

function rtxPuntosEnsureStyles() {
  if (document.getElementById('rtx-puntos-styles')) return
  const s = document.createElement('style'); s.id = 'rtx-puntos-styles'
  s.textContent = `
    .rtx-caja-row.rtx-punto{flex-direction:column;align-items:stretch}
    .rtx-punto-head{display:flex;justify-content:space-between;align-items:center;gap:10px}
    .rtx-punto-grid{display:flex;gap:10px;margin-top:9px;flex-wrap:wrap}
    .rtx-punto-fld{flex:1;min-width:150px;display:flex;flex-direction:column;gap:4px}
    .rtx-punto-lbl{font-size:11px;color:var(--text2,#9aa0aa);text-transform:uppercase;letter-spacing:.04em}
    .rtx-punto-sel{padding:7px 9px;font-size:13px}`
  document.head.appendChild(s)
}

window.rtxPuntoAgregar = async () => {
  const nombre = (document.getElementById('rtx-punto-nombre')?.value || '').trim()
  const tipo = document.getElementById('rtx-punto-tipo')?.value || 'banco'
  if (!nombre) { window.toast?.('El nombre es obligatorio', 'error'); return }
  try {
    const { data, error } = await rtxSb().rpc('tx_punto_agregar', { p_nombre: nombre, p_tipo: tipo })
    if (error) throw error
    if (!data?.ok) { window.toast?.(data?.error || 'No se pudo', 'error'); return }
    window.toast?.(tipo === 'banco' ? 'Banco agregado · asigná formato y cuenta abajo' : 'Punto agregado', 'success')
    rtxPuntosCargar()
  } catch (e) { window.toast?.('Error: ' + (e.message || e), 'error') }
}
window.rtxPuntoEditar = async (id, nombreActual, tipoActual) => {
  const nombre = prompt('Nombre del punto:', nombreActual)
  if (nombre == null || !nombre.trim()) return
  const tipo = confirm('¿Es de tipo BANCO? (Aceptar = Banco, Cancelar = Efectivo)') ? 'banco' : 'efectivo'
  try {
    const { data, error } = await rtxSb().rpc('tx_punto_editar', { p_id: id, p_nombre: nombre.trim(), p_tipo: tipo })
    if (error) throw error
    if (!data?.ok) { window.toast?.(data?.error || 'No se pudo', 'error'); return }
    window.toast?.('Punto actualizado', 'success'); rtxPuntosCargar()
  } catch (e) { window.toast?.('Error: ' + (e.message || e), 'error') }
}
window.rtxPuntoToggle = async (id, activo) => {
  try {
    const { data, error } = await rtxSb().rpc('tx_punto_toggle', { p_id: id, p_activo: activo })
    if (error) throw error
    if (!data?.ok) { window.toast?.(data?.error || 'No se pudo', 'error'); return }
    window.toast?.(activo ? 'Punto activado' : 'Punto desactivado', 'success'); rtxPuntosCargar()
  } catch (e) { window.toast?.('Error: ' + (e.message || e), 'error') }
}
window.rtxPuntoSetCuenta = async (id, cuenta) => {
  try {
    const { data, error } = await rtxSb().rpc('tx_punto_cuenta', { p_id: id, p_cuenta: cuenta || '' })
    if (error) throw error
    if (!data?.ok) { window.toast?.(data?.error || 'No se pudo', 'error'); rtxPuntosCargar(); return }
    window.toast?.(cuenta ? 'Cuenta asignada' : 'Cuenta quitada', 'success'); rtxPuntosCargar()
  } catch (e) { window.toast?.('Error: ' + (e.message || e), 'error'); rtxPuntosCargar() }
}
window.rtxPuntoSetFormato = async (id, formato) => {
  try {
    const { data, error } = await rtxSb().rpc('tx_punto_formato', { p_id: id, p_formato: formato || '' })
    if (error) throw error
    if (!data?.ok) { window.toast?.(data?.error || 'No se pudo', 'error'); rtxPuntosCargar(); return }
    window.toast?.(formato ? 'Formato asignado' : 'Formato quitado', 'success'); rtxPuntosCargar()
  } catch (e) { window.toast?.('Error: ' + (e.message || e), 'error'); rtxPuntosCargar() }
}
window.rtxSalidaGuardar = async (identidad) => {
  const m = rtxMotData.find(x => x.identidad === identidad)
  const fecha = document.getElementById('rtx-sal-fecha')?.value
  const cat = document.getElementById('rtx-sal-cat')?.value || 'Otro'
  const det = (document.getElementById('rtx-sal-detalle')?.value || '').trim()
  const monto = parseFloat(document.getElementById('rtx-sal-monto')?.value) || 0
  const motivo = det ? `${cat} — ${det}` : cat
  try {
    // 1) registrar la salida en el historial
    const r1 = await rtxSb().rpc('tx_salida_registrar', {
      p_identidad: identidad, p_unidad: null, p_fecha: fecha, p_motivo: motivo,
      p_dias_pendientes: null, p_monto_pendiente: monto
    })
    if (r1.error) throw r1.error
    if (!r1.data?.ok) { window.toast?.(r1.data?.error || 'No se pudo registrar la salida', 'error'); return }
    // 2) desactivar al motorista
    const r2 = await rtxSb().rpc('tx_motorista_toggle', { p_identidad: identidad, p_activo: false })
    if (r2.error) throw r2.error
    if (m) m.activo = false
    window.toast?.('Motorista desactivado y salida registrada', 'success')
    rtxSalidaCerrar(); rtxMotPintar()
  } catch (e) { window.toast?.('Error: ' + (e.message || e), 'error') }
}

// ── Historial / estado de cuenta del motorista ──
let rtxHistOv = null
window.rtxHistorial = async (identidad) => {
  if (rtxHistOv) { rtxHistOv.remove(); rtxHistOv = null }
  const ov = document.createElement('div')
  ov.className = 'rtx-7d-ov show'
  ov.id = 'rtx-hist-overlay'
  ov.innerHTML = `<div class="rtx-7d-modal"><div class="rtx-7d-head">
      <h3 style="margin:0;font-size:15px">📋 Estado de cuenta</h3>
      <button onclick="rtxHistCerrar()">✕</button></div>
      <div id="rtx-hist-body" style="padding:14px 18px"><div style="color:var(--text2,#9aa0aa)">Cargando…</div></div></div>`
  ov.onclick = (e) => { if (e.target === ov) rtxHistCerrar() }
  document.body.appendChild(ov)
  rtxHistOv = ov
  const body = ov.querySelector('#rtx-hist-body')   // referencia directa a ESTE modal (evita pintar uno viejo/duplicado)
  try {
    const { data, error } = await rtxSb().rpc('tx_historial_saldo', { p_identidad: identidad })
    if (error) throw error
    if (!data?.ok) { body.innerHTML = `<div style="color:var(--gold,#f0a500)">${data?.error || 'No se pudo cargar'}</div>`; return }
    rtxHistPintar(data, body)
  } catch (e) {
    if (body) body.innerHTML = `<div style="color:var(--gold,#f0a500)">Error: ${e.message || e}</div>`
  }
}
window.rtxHistCerrar = () => { if (rtxHistOv) { rtxHistOv.remove(); rtxHistOv = null } }

// ── Condonación de saldo (solo super_admin) ──
let rtxCondOv = null
let rtxPrestOv = null

// Datos contables para la partida del préstamo (reutiliza globales de app.js)
let rtxCuentasDet = null, rtxTiposOrigen = null, rtxCentroTaxis = null
async function rtxCargarContab() {
  if (!rtxCuentasDet) {
    let cu = window.catalogoCuentas
    if (!cu || !cu.length) {
      const { data } = await rtxSb().from('catalogo_cuentas').select('id,codigo,nombre,tipo,es_detalle').order('codigo')
      cu = data || []
    }
    rtxCuentasDet = (cu || []).filter(c => c.es_detalle)
  }
  if (!rtxTiposOrigen) {
    const { data } = await rtxSb().from('tipos_origen').select('id,nombre').eq('activo', true).order('orden')
    rtxTiposOrigen = data || []
  }
  if (rtxCentroTaxis === null) {
    let ce = (typeof window._allCentros === 'function' ? window._allCentros() : []) || []
    if (!ce.length) { const { data } = await rtxSb().from('centros_costo').select('id,nombre').order('nombre'); ce = data || [] }
    rtxCentroTaxis = ce.find(c => /taxi/i.test(c.nombre || '')) || null
  }
}
window.rtxPrestTogglePartida = () => {
  const on = document.getElementById('rtx-prest-partida')?.checked
  const box = document.getElementById('rtx-prest-part-box')
  if (box) box.style.display = on ? 'block' : 'none'
}
window.rtxCondCerrar = () => { if (rtxCondOv) { rtxCondOv.remove(); rtxCondOv = null } }
window.rtxPrestamo = async (identidad, nombre, saldo) => {
  if (!rtxEsSuper()) { window.toast?.('Solo super_admin puede registrar préstamos', 'error'); return }
  saldo = Number(saldo) || 0
  rtxPrestCerrar()
  try { await rtxCargarContab() } catch (e) { rtxCuentasDet = rtxCuentasDet || []; rtxTiposOrigen = rtxTiposOrigen || [] }
  const optCuentas = (rtxCuentasDet || []).map(c => `<option value="${c.codigo}">${c.codigo} · ${c.nombre}</option>`).join('')
  const optOrigen = (rtxTiposOrigen || []).map(t => `<option value="${t.id}">${t.nombre}</option>`).join('')
  const ccTxt = rtxCentroTaxis ? rtxCentroTaxis.nombre : 'Taxis'
  const ov = document.createElement('div')
  ov.className = 'rtx-7d-ov show'; ov.id = 'rtx-prest-overlay'
  ov.innerHTML = `<div class="rtx-7d-modal" style="max-width:460px"><div class="rtx-7d-head">
      <h3 style="margin:0;font-size:15px">➕ Préstamo (subir saldo)</h3>
      <button onclick="rtxPrestCerrar()">✕</button></div>
      <div style="padding:16px 18px">
        <div style="font-weight:700;margin-bottom:2px">${nombre}</div>
        <div style="color:var(--text2,#8b8f98);font-size:12px;margin-bottom:14px">Saldo actual: <b style="color:var(--gold,#f0a500)">L. ${rtxFmt(saldo)}</b> → el préstamo lo aumenta (queda debiendo más).</div>
        <label style="display:block;font-size:11px;color:var(--text2,#8b8f98);text-transform:uppercase;letter-spacing:1px;margin-bottom:6px">Monto del préstamo</label>
        <input id="rtx-prest-monto" type="number" step="0.01" min="0" placeholder="0.00" style="width:100%;margin-bottom:14px">
        <label style="display:block;font-size:11px;color:var(--text2,#8b8f98);text-transform:uppercase;letter-spacing:1px;margin-bottom:6px">Motivo (obligatorio)</label>
        <textarea id="rtx-prest-motivo" rows="2" placeholder="Ej: Adelanto para reparación de la unidad; se descuenta de sus entregas." style="width:100%;resize:vertical"></textarea>

        <div style="margin-top:14px;padding-top:12px;border-top:1px solid var(--border,#2a2e37)">
          <label style="display:flex;align-items:center;gap:8px;cursor:pointer;font-size:13px">
            <input type="checkbox" id="rtx-prest-partida" onchange="rtxPrestTogglePartida()"> Generar partida contable (borrador)</label>
          <div id="rtx-prest-part-box" style="display:none;margin-top:12px">
            <label style="display:block;font-size:11px;color:var(--text2,#8b8f98);text-transform:uppercase;letter-spacing:1px;margin-bottom:6px">Débito — lo que el motorista debe (préstamo / CxC)</label>
            <select id="rtx-prest-deb" style="width:100%;margin-bottom:10px"><option value="">— elegí cuenta —</option>${optCuentas}</select>
            <label style="display:block;font-size:11px;color:var(--text2,#8b8f98);text-transform:uppercase;letter-spacing:1px;margin-bottom:6px">Crédito — de dónde sale el efectivo (caja / banco)</label>
            <select id="rtx-prest-cred" style="width:100%;margin-bottom:10px"><option value="">— elegí cuenta —</option>${optCuentas}</select>
            <label style="display:block;font-size:11px;color:var(--text2,#8b8f98);text-transform:uppercase;letter-spacing:1px;margin-bottom:6px">Tipo de origen</label>
            <select id="rtx-prest-origen" style="width:100%;margin-bottom:6px"><option value="">— elegí —</option>${optOrigen}</select>
            <div style="color:var(--text2,#8b8f98);font-size:11px">Centro de costo: <b>${ccTxt}</b> · Fecha: hoy · Queda en borrador para aprobar.</div>
          </div>
        </div>

        <div id="rtx-prest-msg" style="color:var(--gold,#f0a500);font-size:12px;margin-top:8px;min-height:16px"></div>
        <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:10px">
          <button class="rtx-b" onclick="rtxPrestCerrar()">Cancelar</button>
          <button class="rtx-b ok" id="rtx-prest-ok" onclick="rtxPrestConfirmar('${identidad}','${String(nombre).replace(/'/g, "\\'")}')">Confirmar préstamo</button>
        </div>
      </div></div>`
  ov.onclick = (e) => { if (e.target === ov) rtxPrestCerrar() }
  document.body.appendChild(ov)
  rtxPrestOv = ov
  setTimeout(() => { const m = document.getElementById('rtx-prest-monto'); if (m) m.focus() }, 50)
}
window.rtxPrestCerrar = () => { if (rtxPrestOv) { rtxPrestOv.remove(); rtxPrestOv = null } }
window.rtxPrestConfirmar = async (identidad, nombre) => {
  const msg = document.getElementById('rtx-prest-msg')
  const btn = document.getElementById('rtx-prest-ok')
  const setMsg = t => { if (msg) msg.textContent = t }
  const monto = parseFloat(document.getElementById('rtx-prest-monto')?.value)
  const motivo = (document.getElementById('rtx-prest-motivo')?.value || '').trim()
  if (!monto || monto <= 0) { setMsg('Ingresá un monto mayor que cero.'); return }
  if (motivo.length < 5) { setMsg('El motivo es obligatorio (mínimo 5 caracteres).'); return }
  // Datos de partida (si el checkbox está activo)
  const conPartida = document.getElementById('rtx-prest-partida')?.checked
  let deb = '', cred = '', origen = ''
  if (conPartida) {
    deb = document.getElementById('rtx-prest-deb')?.value || ''
    cred = document.getElementById('rtx-prest-cred')?.value || ''
    origen = document.getElementById('rtx-prest-origen')?.value || ''
    if (!deb || !cred) { setMsg('Elegí las cuentas de débito y crédito de la partida.'); return }
    if (deb === cred) { setMsg('El débito y el crédito no pueden ser la misma cuenta.'); return }
    if (!origen) { setMsg('Elegí el tipo de origen de la partida.'); return }
  }
  if (btn) { btn.disabled = true; btn.textContent = 'Procesando…' }
  try {
    const { data, error } = await rtxSb().rpc('tx_prestamo_saldo', { p_identidad: identidad, p_monto: monto, p_motivo: motivo })
    if (error) throw error
    if (!data?.ok) { setMsg(data?.error || 'No se pudo registrar el préstamo.'); if (btn) { btn.disabled = false; btn.textContent = 'Confirmar préstamo' } return }
    rtxLog('prestamo', `Préstamo L. ${rtxFmt(data.prestado)} a ${identidad} · ${motivo}`, identidad)
    let extra = ''
    if (conPartida) {
      const desc = `PRESTAMO A MOTORISTA ${nombre || ''} (${identidad}) · ${motivo}`.trim()
      const { data: pd, error: pe } = await rtxSb().rpc('tx_prestamo_partida', {
        p_cuenta_debito: deb, p_cuenta_credito: cred, p_monto: monto,
        p_fecha: rtxHoy(), p_descripcion: desc, p_tipo_origen: origen,
        p_centro_costo_id: rtxCentroTaxis ? rtxCentroTaxis.id : null
      })
      if (pe || !pd?.ok) {
        extra = ' · ⚠ saldo subió, pero la partida NO se generó: ' + (pd?.error || pe?.message || 'error')
      } else {
        extra = ` · partida #${pd.partida_numero} (borrador)`
        rtxLog('prestamo_partida', `Partida #${pd.partida_numero} borrador por préstamo a ${identidad}`, identidad)
      }
    }
    window.toast?.(`Préstamo L. ${rtxFmt(data.prestado)} · nuevo saldo L. ${rtxFmt(data.saldo_nuevo)}${extra}`, extra.includes('NO se generó') ? 'error' : 'success')
    rtxPrestCerrar()
    rtxHistorial(identidad)
    if (typeof rtxMotCargar === 'function') rtxMotCargar()
  } catch (e) {
    setMsg('Error: ' + (e.message || e))
    if (btn) { btn.disabled = false; btn.textContent = 'Confirmar préstamo' }
  }
}

window.rtxCondonar = (identidad, nombre, saldo) => {
  if (!rtxEsSuper()) { window.toast?.('Solo super_admin puede condonar saldos', 'error'); return }
  saldo = Number(saldo) || 0
  if (saldo <= 0) { window.toast?.('El motorista no tiene saldo pendiente', 'error'); return }
  rtxCondCerrar()
  const ov = document.createElement('div')
  ov.className = 'rtx-7d-ov show'; ov.id = 'rtx-cond-overlay'
  ov.innerHTML = `<div class="rtx-7d-modal" style="max-width:430px"><div class="rtx-7d-head">
      <h3 style="margin:0;font-size:15px">➖ Condonar saldo</h3>
      <button onclick="rtxCondCerrar()">✕</button></div>
      <div style="padding:16px 18px">
        <div style="font-weight:700;margin-bottom:2px">${nombre}</div>
        <div style="color:var(--text2,#8b8f98);font-size:12px;margin-bottom:14px">Saldo actual: <b style="color:var(--gold,#f0a500)">L. ${rtxFmt(saldo)}</b></div>
        <label style="display:block;font-size:11px;color:var(--text2,#8b8f98);text-transform:uppercase;letter-spacing:1px;margin-bottom:6px">Monto a condonar</label>
        <div style="display:flex;gap:8px;margin-bottom:14px">
          <input id="rtx-cond-monto" type="number" step="0.01" min="0" max="${saldo}" placeholder="0.00" style="flex:1">
          <button class="rtx-b" onclick="document.getElementById('rtx-cond-monto').value='${saldo}'">Saldo completo</button>
        </div>
        <label style="display:block;font-size:11px;color:var(--text2,#8b8f98);text-transform:uppercase;letter-spacing:1px;margin-bottom:6px">Motivo (obligatorio)</label>
        <textarea id="rtx-cond-motivo" rows="3" placeholder="Ej: Hijo hospitalizado; no se cobró tarifa del 12 al 15 de junio." style="width:100%;resize:vertical"></textarea>
        <div id="rtx-cond-msg" style="color:var(--gold,#f0a500);font-size:12px;margin-top:8px;min-height:16px"></div>
        <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:10px">
          <button class="rtx-b" onclick="rtxCondCerrar()">Cancelar</button>
          <button class="rtx-b ok" id="rtx-cond-ok" onclick="rtxCondConfirmar('${identidad}')">Confirmar condonación</button>
        </div>
      </div></div>`
  ov.onclick = (e) => { if (e.target === ov) rtxCondCerrar() }
  document.body.appendChild(ov)
  rtxCondOv = ov
  setTimeout(() => { const m = document.getElementById('rtx-cond-monto'); if (m) m.focus() }, 50)
}
window.rtxCondConfirmar = async (identidad) => {
  const msg = document.getElementById('rtx-cond-msg')
  const btn = document.getElementById('rtx-cond-ok')
  const setMsg = t => { if (msg) msg.textContent = t }
  const monto = parseFloat(document.getElementById('rtx-cond-monto')?.value)
  const motivo = (document.getElementById('rtx-cond-motivo')?.value || '').trim()
  if (!monto || monto <= 0) { setMsg('Ingresá un monto mayor que cero.'); return }
  if (motivo.length < 5) { setMsg('El motivo es obligatorio (mínimo 5 caracteres).'); return }
  if (btn) { btn.disabled = true; btn.textContent = 'Procesando…' }
  try {
    const { data, error } = await rtxSb().rpc('tx_condonar_saldo', { p_identidad: identidad, p_monto: monto, p_motivo: motivo })
    if (error) throw error
    if (!data?.ok) { setMsg(data?.error || 'No se pudo condonar.'); if (btn) { btn.disabled = false; btn.textContent = 'Confirmar condonación' } return }
    window.toast?.(`Condonado L. ${rtxFmt(data.condonado)} · nuevo saldo L. ${rtxFmt(data.saldo_nuevo)}`, 'success')
    rtxLog('condonar', `Condonó L. ${rtxFmt(data.condonado)} a ${identidad} · ${motivo}`, identidad)
    rtxCondCerrar()
    rtxHistorial(identidad)                                  // refresca el estado de cuenta
    if (typeof rtxMotCargar === 'function') rtxMotCargar()   // refresca la lista de motoristas
  } catch (e) {
    setMsg('Error: ' + (e.message || e))
    if (btn) { btn.disabled = false; btn.textContent = 'Confirmar condonación' }
  }
}

function rtxHistPintar(data, body) {
  body = body || document.getElementById('rtx-hist-body')
  if (!body) return
  const movs = data.movimientos || []
  const saldoCls = data.saldo_actual > 0.01 ? 'color:var(--gold,#f0a500)' : 'color:var(--green-fg,#3fb950)'
  const head = `
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px">
      <div><div style="font-weight:700;font-size:15px">${data.nombre}</div>
        <div style="color:var(--text2,#8b8f98);font-size:12px">Cédula: ${data.identidad}</div></div>
      <div style="text-align:right"><div style="color:var(--text2,#8b8f98);font-size:11px;text-transform:uppercase">Saldo actual</div>
        <div style="font-weight:800;font-size:20px;${saldoCls}">L. ${rtxFmt(data.saldo_actual)}</div></div>
    </div>
    <div style="font-size:12px;color:var(--text2,#8b8f98);margin-bottom:10px">Cómo se movió el saldo: <span style="color:var(--red-fg,#fca5a5)">cargo</span> = día que no pagó lo esperado (subió) · <span style="color:var(--green-fg,#7ee2a0)">abono</span> = día que pagó de más o reconcilió (bajó).</div>`

  const _esSuper = rtxEsSuper()
  const _nEsc = String(data.nombre || '').replace(/'/g, "\\'")
  const _sAct = Number(data.saldo_actual) || 0
  const _prestBtn = _esSuper
    ? `<button class="rtx-b" style="border-color:var(--gold,#f0a500);color:var(--gold,#f0a500)" onclick="rtxPrestamo('${data.identidad}','${_nEsc}',${_sAct})"><svg class=ico aria-hidden=true><use href=#i-plus></use></svg> Préstamo (subir saldo)</button>`
    : ''
  const _condBtnEl = (_esSuper && _sAct > 0.01)
    ? `<button class="rtx-b" style="border-color:#7ee2a0;color:var(--green-fg,#7ee2a0)" onclick="rtxCondonar('${data.identidad}','${_nEsc}',${_sAct})"><svg class=ico aria-hidden=true><use href=#i-minus></use></svg> Condonar saldo</button>`
    : ''
  const _condBtn = (_prestBtn || _condBtnEl)
    ? `<div style="margin:2px 0 12px;display:flex;gap:8px;flex-wrap:wrap">${_prestBtn}${_condBtnEl}</div>`
    : ''
  if (!movs.length) {
    body.innerHTML = head + _condBtn + '<div style="color:var(--text2,#8b8f98);padding:8px">Sin movimientos de saldo registrados.</div>'
    return
  }
  const rows = movs.map(m => {
    const esCargo = m.tipo === 'cargo'
    const signo = esCargo ? '+' : (m.tipo === 'abono' ? '−' : '')
    const col = esCargo ? '#fca5a5' : (m.tipo === 'abono' ? '#7ee2a0' : '#9aa0aa')
    const etq = esCargo ? 'Cargo' : (m.tipo === 'abono' ? 'Abono' : 'Ajuste')
    const nota = rtxHistNota(m.nota)
    return `<tr>
      <td style="white-space:nowrap">${m.fecha}</td>
      <td><span style="color:${tcol(col,'fg')};font-weight:600">${etq}</span><div style="color:var(--text2,#8b8f98);font-size:11px">${nota}</div></td>
      <td style="text-align:right;color:${tcol(col,'fg')};font-weight:600;white-space:nowrap">${signo} L. ${rtxFmt(m.monto)}</td>
      <td style="text-align:right;white-space:nowrap;font-family:ui-monospace,monospace">L. ${rtxFmt(m.saldo)}</td>
    </tr>`
  }).join('')
  body.innerHTML = head + _condBtn + `
    <table class="rtx-7d-tbl" style="width:100%">
      <thead><tr>
        <th>Fecha</th><th>Movimiento</th>
        <th style="text-align:right">Monto</th><th style="text-align:right">Saldo</th>
      </tr></thead>
      <tbody>${rows}</tbody>
    </table>
    <div style="color:var(--text2,#8b8f98);font-size:11px;margin-top:8px">Mostrando ${movs.length} movimiento(s), del más reciente al más antiguo.</div>
    <div id="rtx-hist-salidas" style="margin-top:16px"></div>`
  rtxCargarSalidas(data.identidad)
}

// Carga el historial de salidas del motorista y lo pinta debajo del saldo
async function rtxCargarSalidas(identidad) {
  const cont = document.getElementById('rtx-hist-salidas')
  if (!cont) return
  try {
    const { data, error } = await rtxSb().rpc('tx_salidas_motorista', { p_identidad: identidad })
    if (error || !Array.isArray(data) || !data.length) return
    const rows = data.map(s => `<tr>
      <td style="white-space:nowrap">${s.fecha_salida}</td>
      <td>${s.unidad ? '#' + s.unidad : '—'}</td>
      <td>${s.motivo || '—'}</td>
      <td style="text-align:right;white-space:nowrap">${s.monto_pendiente > 0 ? 'L. ' + rtxFmt(s.monto_pendiente) : '—'}</td>
    </tr>`).join('')
    cont.innerHTML = `
      <div style="font-weight:700;font-size:14px;margin-bottom:8px;color:var(--red-fg,#fca5a5)">🚪 Historial de salidas (${data.length})</div>
      <table class="rtx-7d-tbl" style="width:100%">
        <thead><tr><th>Fecha</th><th>Unidad</th><th>Motivo</th><th style="text-align:right">Pendiente</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>`
  } catch { /* sin salidas */ }
}

// Traduce la nota técnica a algo legible
function rtxHistNota(nota) {
  const n = String(nota || '')
  if (n.startsWith('DiaEntrega excedente')) return 'Excedente del día (pagó de más)'
  if (n.startsWith('DiaEntrega')) return 'Esperado por km del día'
  if (n.startsWith('Reconciliacion')) return 'Reconciliación por km'
  if (/2da|segunda/i.test(n)) return 'Segunda entrega del día'
  return n || '—'
}

// ══════════════════════════════════════════════════════════════
// ── FOTOS DEL MOTORISTA ───────────────────────────────────────
// Con 203 motoristas, acordarse de quién es quién por el nombre es imposible.
// Cada ficha lleva hasta 5 fotos (todas opcionales): la primera es la miniatura de la lista.
// El bucket es PRIVADO (son fotos de personas junto a su número de cédula), así
// que la lista se pinta con URLs firmadas por 8 h: alcanza para una jornada sin
// que a nadie se le rompan las miniaturas a media mañana.
// ══════════════════════════════════════════════════════════════
const MOT_BUCKET = 'motoristas-fotos'
const MOT_MAX_FOTOS = 5    // columnas foto1_path..foto5_path (sql/motoristas_fotos_5.sql)
const MOT_RANURAS = Array.from({ length: MOT_MAX_FOTOS }, (_, i) => i + 1)   // [1..5]
const rtxMotPaths = (m) => MOT_RANURAS.map(n => m['foto' + n] || null)
let rtxMotFotoUrl = {}     // identidad -> [urlFirmada1, …, urlFirmada5]
let rtxMotFotoBuf = null   // ranuras del modal abierto: { 1:{...}, …, 5:{...} }

function rtxMotIniciales (nombre) {
  const p = String(nombre || '').trim().split(/\s+/).filter(Boolean)
  return ((p[0]?.[0] || '') + (p[1]?.[0] || '')).toUpperCase() || '?'
}

// Color estable derivado de la cédula: el mismo motorista sale siempre del mismo
// color, así la lista se vuelve reconocible aunque todavía no tenga foto.
function rtxMotColor (ident) {
  let h = 0
  for (const c of String(ident || '')) h = (h * 31 + c.charCodeAt(0)) % 360
  return 'hsl(' + h + ' 42% 36%)'
}

function rtxMotAvatar (m, puedeAdmin) {
  const urls = (rtxMotFotoUrl[m.identidad] || []).filter(Boolean)
  const cuantas = urls.length > 1 ? ' data-n="' + urls.length + '"' : ''   // insignia con la cantidad
  if (urls.length) {
    return '<div class="mot-av clic"' + cuantas + ' onclick="rtxMotVisor(&quot;' + m.identidad + '&quot;)" title="Ver fotos">' +
           '<img src="' + urls[0] + '" alt="" loading="lazy"></div>'
  }
  const extra = puedeAdmin
    ? ' clic" onclick="rtxMotEditar(&quot;' + m.identidad + '&quot;)" title="Agregar foto'
    : '" title="Sin foto'
  return '<div class="mot-av' + extra + '" style="background:' + rtxMotColor(m.identidad) + '">' +
         rtxMotIniciales(m.nombre) + '</div>'
}

// Se firman todas las fotos de un saque, no una consulta por motorista.
async function rtxMotCargarFotos () {
  const paths = [], ref = []
  for (const m of rtxMotData) {
    const suyas = rtxMotPaths(m)
    suyas.forEach((p, i) => { if (p) { paths.push(p); ref.push([m.identidad, i]) } })
  }
  rtxMotFotoUrl = {}
  if (!paths.length) return
  try {
    const { data, error } = await rtxSb().storage.from(MOT_BUCKET).createSignedUrls(paths, 8 * 3600)
    if (error) throw error
    ;(data || []).forEach((d, k) => {
      if (!d || !d.signedUrl) return
      const par = ref[k]
      if (!rtxMotFotoUrl[par[0]]) rtxMotFotoUrl[par[0]] = []
      rtxMotFotoUrl[par[0]][par[1]] = d.signedUrl
    })
    rtxMotPintar()
  } catch (e) {
    // Sin fotos la pantalla sigue sirviendo: se cae a las iniciales y ya.
    console.warn('[rtx] no se pudieron firmar las fotos:', e.message || e)
  }
}

window.rtxMotVisor = (ident) => {
  const urls = (rtxMotFotoUrl[ident] || []).filter(Boolean)
  if (!urls.length) { window.toast?.('Este motorista todavía no tiene fotos', 'info'); return }
  const m = rtxMotData.find(x => x.identidad === ident)
  let k = 0
  document.getElementById('mot-visor')?.remove()
  const ov = document.createElement('div')
  ov.id = 'mot-visor'
  ov.className = 'mot-visor'
  const quien = m ? ('#' + m.unidad + ' · ' + m.nombre) : ''
  const pintar = () => {
    const nav = urls.length > 1
    ov.innerHTML =
      '<img src="' + urls[k] + '" alt="Foto del motorista">' +
      '<div class="mot-visor-bar">' +
        (nav ? '<button class="rtx-b" data-nav="-1">&lsaquo;</button>' : '') +
        '<span>' + quien + (nav ? ' · ' + (k + 1) + '/' + urls.length : '') + '</span>' +
        (nav ? '<button class="rtx-b" data-nav="1">&rsaquo;</button>' : '') +
        '<button class="rtx-b" data-cerrar="1">Cerrar</button>' +
      '</div>'
  }
  const tecla = (ev) => {
    if (ev.key === 'Escape') cerrar()
    else if (ev.key === 'ArrowRight' && urls.length > 1) { k = (k + 1) % urls.length; pintar() }
    else if (ev.key === 'ArrowLeft' && urls.length > 1) { k = (k - 1 + urls.length) % urls.length; pintar() }
  }
  const cerrar = () => { ov.remove(); document.removeEventListener('keydown', tecla) }
  ov.onclick = (ev) => {
    const nav = ev.target.closest('[data-nav]')
    if (nav) { k = (k + Number(nav.dataset.nav) + urls.length) % urls.length; pintar(); return }
    if (ev.target === ov || ev.target.closest('[data-cerrar]')) cerrar()
  }
  pintar()
  document.addEventListener('keydown', tecla)
  document.body.appendChild(ov)
}

// Una foto de celular pesa 3-5 MB. Con datos móviles en el plantel eso no sube.
// A 1280 px y calidad 0.72 quedan ~200 KB y se ven bien en la ficha.
async function rtxMotComprimir (file, max = 1280, calidad = 0.72) {
  try {
    const img = await createImageBitmap(file)
    const escala = Math.min(1, max / Math.max(img.width, img.height))
    const w = Math.round(img.width * escala), h = Math.round(img.height * escala)
    const c = document.createElement('canvas'); c.width = w; c.height = h
    c.getContext('2d').drawImage(img, 0, 0, w, h)
    const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', calidad))
    return (blob && blob.size < file.size) ? blob : file
  } catch (e) { return file }   // si el navegador no puede, se sube tal cual
}

// Cámara y galería van en botones separados a propósito: en iPhone el atributo
// capture fuerza la cámara y no deja llegar al carrete.
window.rtxMotFotoPedir = (n, camara) => {
  if (!rtxMotFotoBuf) return
  const inp = document.createElement('input')
  inp.type = 'file'
  inp.accept = 'image/*'
  if (camara) inp.capture = 'environment'
  inp.onchange = async () => {
    const f = inp.files && inp.files[0]
    if (!f) return
    if (!/^image\//.test(f.type)) { window.toast?.('Ese archivo no es una imagen', 'error'); return }
    const s = rtxMotFotoBuf[n]
    if (s.local) URL.revokeObjectURL(s.local)
    s.blob = await rtxMotComprimir(f)
    s.quitar = false
    s.local = URL.createObjectURL(s.blob)
    rtxMotFotoPintarSlot(n)
  }
  inp.click()
}

window.rtxMotFotoQuitar = (n) => {
  const s = rtxMotFotoBuf && rtxMotFotoBuf[n]
  if (!s) return
  if (!s.blob && !s.path) { window.toast?.('Esa ranura ya está vacía', 'info'); return }
  if (s.local) { URL.revokeObjectURL(s.local); s.local = null }
  s.blob = null
  s.quitar = true
  rtxMotFotoPintarSlot(n)
}

function rtxMotFotoPintarSlot (n) {
  const el = document.getElementById('mot-prev-' + n)
  if (!el) return
  const s = rtxMotFotoBuf[n]
  const url = s.local || (s.quitar ? null : s.url)
  el.innerHTML = url ? '<img src="' + url + '" alt="">' : (s.quitar ? 'Se quitará' : 'Sin foto')
}

// Se guarda DESPUÉS de los datos del motorista y solo si algo cambió.
async function rtxMotFotosGuardar (identidad) {
  if (!rtxMotFotoBuf) return
  const hayCambios = MOT_RANURAS.some(n => rtxMotFotoBuf[n].blob || rtxMotFotoBuf[n].quitar)
  if (!hayCambios) return
  const finales = {}, borrar = []
  for (const n of MOT_RANURAS) {
    const s = rtxMotFotoBuf[n]
    if (s.blob) {
      // Nombre único: siempre es INSERT, nunca UPDATE (upsert pediría otra policy).
      const path = identidad + '/' + n + '_' + Date.now() + '.jpg'
      const { error } = await rtxSb().storage.from(MOT_BUCKET)
        .upload(path, s.blob, { contentType: 'image/jpeg', cacheControl: '3600' })
      if (error) throw new Error('No se pudo subir la foto ' + n + ': ' + error.message)
      if (s.path) borrar.push(s.path)
      finales[n] = path
    } else if (s.quitar) {
      if (s.path) borrar.push(s.path)
      finales[n] = null
    } else {
      finales[n] = s.path || null
    }
  }
  let { data, error } = await rtxSb().rpc('tx_motorista_fotos', {
    p_identidad: identidad, p_foto1: finales[1], p_foto2: finales[2],
    p_foto3: finales[3], p_foto4: finales[4], p_foto5: finales[5] })
  // Si todavía no se corrió sql/motoristas_fotos_5.sql la función de 6 parámetros no
  // existe: con solo las fotos 1 y 2 se usa la de antes; con más, hay que avisar.
  if (error && /could not find the function|PGRST202/i.test((error.message || '') + (error.code || ''))) {
    if ([3, 4, 5].some(n => finales[n])) throw new Error('Para guardar más de 2 fotos falta correr sql/motoristas_fotos_5.sql en Supabase.')
    ;({ data, error } = await rtxSb().rpc('tx_motorista_fotos', { p_identidad: identidad, p_foto1: finales[1], p_foto2: finales[2] }))
  }
  if (error) throw error
  if (!data || !data.ok) throw new Error((data && data.error) || 'No se pudieron guardar las fotos')
  // El archivo viejo se borra recién cuando la ficha ya apunta al nuevo: si el
  // borrado falla queda un huérfano en el bucket, que es mejor que una ficha
  // apuntando a un archivo que ya no existe.
  if (borrar.length) { try { await rtxSb().storage.from(MOT_BUCKET).remove(borrar) } catch (e) {} }
}

window.rtxMotEditar = (identidad) => {
  const m = rtxMotData.find(x => x.identidad === identidad)
  if (!m) return
  const urls = rtxMotFotoUrl[identidad] || []
  const paths = rtxMotPaths(m)
  rtxMotFotoBuf = {}
  MOT_RANURAS.forEach((n, i) => {
    rtxMotFotoBuf[n] = { path: paths[i], url: urls[i] || null, blob: null, local: null, quitar: false }
  })
  rtxMotModal({
    titulo: 'Editar motorista', sub: `Cédula: ${m.identidad}`,
    nombre: m.nombre, tarifa: m.tarifa, grupo: m.grupo, telefono: m.telefono || '', identReadonly: true, ident: m.identidad,
    fotos: true,
    onGuardar: 'rtxMotGuardarEdicion'
  })
}
window.rtxMotAgregar = () => {
  rtxMotModal({
    titulo: 'Agregar motorista', sub: 'La unidad se asigna con su primera entrega.',
    nombre: '', tarifa: 500, grupo: '1', telefono: '', identReadonly: false, ident: '',
    onGuardar: 'rtxMotGuardarNuevo'
  })
}

let rtxMotOv = null
function rtxMotModal(o) {
  const ov = document.createElement('div')
  ov.className = 'rtx-edit-ov show'
  // Las fotos solo al editar: la ruta en el bucket cuelga de la cédula, y en el
  // alta todavía no hay ficha a la cual colgarlas. Se agregan entrando a Editar.
  const fotosBloque = o.fotos ? `
      <label>Fotos (hasta ${MOT_MAX_FOTOS}, opcionales)</label>
      <div class="mot-fotos">
        ${MOT_RANURAS.map(n => `
          <div class="mot-slot">
            <div class="mot-slot-prev" id="mot-prev-${n}"></div>
            <div class="mot-slot-btns">
              <button type="button" onclick="rtxMotFotoPedir(${n},true)" title="Tomar la foto con la cámara">Cámara</button>
              <button type="button" onclick="rtxMotFotoPedir(${n},false)" title="Elegir de la galería o de un archivo">Galería</button>
              <button type="button" onclick="rtxMotFotoQuitar(${n})" title="Quitar esta foto">✕</button>
            </div>
          </div>`).join('')}
      </div>` : ''
  const identFld = o.identReadonly
    ? `<input type="text" id="rtx-mot-ident" value="${o.ident}" disabled>`
    : `<input type="text" id="rtx-mot-ident" placeholder="Cédula (13 dígitos)" inputmode="numeric">`
  ov.innerHTML = `
    <div class="rtx-edit-modal">
      <h3>${o.titulo}</h3>
      <div class="rtx-edit-sub">${o.sub}</div>
      ${!o.identReadonly ? '<label>Cédula</label>' + identFld : ''}
      <label>Nombre</label>
      <input type="text" id="rtx-mot-nombre" value="${(o.nombre || '').replace(/"/g, '&quot;')}">
      <label>Tarifa base (L.)</label>
      <input type="number" id="rtx-mot-tarifa" value="${o.tarifa}" step="0.01" min="0" inputmode="decimal">
      <label>Grupo de WhatsApp (1-10)</label>
      <input type="number" id="rtx-mot-grupo" value="${o.grupo}" min="1" max="10" inputmode="numeric">
      <label>Teléfono (WhatsApp)</label>
      <input type="tel" id="rtx-mot-telefono" value="${(o.telefono || '').replace(/"/g, '&quot;')}" placeholder="Ej: 9988-7766" inputmode="tel">
      ${fotosBloque}
      <div class="rtx-edit-acts">
        <button class="rtx-b ghost" onclick="rtxMotCerrar()">Cancelar</button>
        <button class="rtx-b ok" onclick="${o.onGuardar}('${o.ident}')">Guardar</button>
      </div>
    </div>`
  ov.onclick = (ev) => { if (ev.target === ov) rtxMotCerrar() }
  document.body.appendChild(ov)
  rtxMotOv = ov
  if (o.fotos) MOT_RANURAS.forEach(rtxMotFotoPintarSlot)
}
window.rtxMotCerrar = () => {
  if (rtxMotFotoBuf) {
    for (const n of MOT_RANURAS) if (rtxMotFotoBuf[n].local) URL.revokeObjectURL(rtxMotFotoBuf[n].local)
    rtxMotFotoBuf = null
  }
  if (rtxMotOv) { rtxMotOv.remove(); rtxMotOv = null }
}

function rtxMotLeerModal() {
  return {
    ident: (document.getElementById('rtx-mot-ident')?.value || '').trim(),
    nombre: (document.getElementById('rtx-mot-nombre')?.value || '').trim(),
    tarifa: parseFloat(document.getElementById('rtx-mot-tarifa')?.value),
    grupo: (document.getElementById('rtx-mot-grupo')?.value || '1').trim(),
    telefono: (document.getElementById('rtx-mot-telefono')?.value || '').trim()
  }
}
window.rtxMotGuardarEdicion = async (identidad) => {
  const f = rtxMotLeerModal()
  if (!f.nombre) { window.toast?.('El nombre es obligatorio', 'error'); return }
  if (!f.tarifa || f.tarifa <= 0) { window.toast?.('Tarifa inválida', 'error'); return }
  try {
    const { data, error } = await rtxSb().rpc('tx_motorista_editar', { p_identidad: identidad, p_nombre: f.nombre, p_tarifa: f.tarifa, p_grupo: f.grupo, p_telefono: f.telefono })
    if (error) throw error
    if (!data?.ok) { window.toast?.(data?.error || 'No se pudo editar', 'error'); return }
    try {
      await rtxMotFotosGuardar(identidad)
    } catch (e) {
      // Los datos ya quedaron guardados; lo que falló fue la foto. El modal se
      // deja abierto para reintentar sin tener que volver a elegirla.
      window.toast?.(e.message || 'No se pudieron guardar las fotos', 'error')
      rtxMotCargar()
      return
    }
    window.toast?.('Motorista actualizado', 'success')
    rtxMotCerrar(); rtxMotCargar()
  } catch (e) { window.toast?.('Error: ' + (e.message || e), 'error') }
}
window.rtxMotGuardarNuevo = async () => {
  const f = rtxMotLeerModal()
  if (!f.ident) { window.toast?.('La cédula es obligatoria', 'error'); return }
  if (!f.nombre) { window.toast?.('El nombre es obligatorio', 'error'); return }
  try {
    const { data, error } = await rtxSb().rpc('tx_motorista_agregar', { p_identidad: f.ident, p_nombre: f.nombre, p_tarifa: f.tarifa || 500, p_grupo: f.grupo, p_telefono: f.telefono })
    if (error) throw error
    if (!data?.ok) { window.toast?.(data?.error || 'No se pudo agregar', 'error'); return }
    window.toast?.('Motorista agregado', 'success')
    rtxMotCerrar(); rtxMotCargar()
  } catch (e) { window.toast?.('Error: ' + (e.message || e), 'error') }
}

// ── WhatsApp: abre chat con el motorista y mensaje prellenado ──
function rtxWaUrl(tel, msg) {
  let n = String(tel || '').replace(/\D/g, '')
  if (n.length <= 8) n = '504' + n   // Honduras
  return 'https://wa.me/' + n + '?text=' + encodeURIComponent(msg)
}
window.rtxWa = (tel, msgEnc) => {
  if (!tel) { window.toast?.('Sin teléfono registrado', 'error'); return }
  let msg = msgEnc
  try { msg = decodeURIComponent(msgEnc) } catch (e) {}
  window.open(rtxWaUrl(tel, msg), '_blank')
}

// ════════════════════════════════════════════════════════════
// ── KM RECORRIDOS (GPS) · tabla km_diarios_taxis ─────────────
// Pestaña dentro de Revisión Taxis. Importa el Excel del GPS
// (Fecha_procesado · Vehiculo · kilometraje · Usuario) hacia km_diarios_taxis,
// muestra el HISTORIAL de esa tabla, permite ordenar (km/unidad/usuario),
// filtrar por unidad, por usuario, por km mayor/menor que, y validar cada
// unidad con una nota (por qué corrió / por qué no marcó).
// ════════════════════════════════════════════════════════════
let rtxKmFecha = ''
let rtxKmData = []              // filas del día (tx_km_listar)
let rtxKmCorr = {}              // correcciones manuales del día: unidad (sin ceros) → { km, km_gps, motivo, corregido_nombre }
let rtxKmCorrUnidad = null      // unidad con el editor de corrección abierto
let rtxKmSortCampo = 'unidad'   // 'unidad' | 'km' | 'usuario'
let rtxKmSortDir = 'asc'        // 'asc' | 'desc'
let rtxKmFUnidad = ''           // filtro de texto por unidad
let rtxKmFUsuario = ''          // filtro por usuario de GPS (chip)
let rtxKmOp = ''                // '' | 'gt' | 'lt'
let rtxKmUmbral = ''            // número para el filtro mayor/menor que
let rtxKmEditUnidad = null      // unidad cuya validación se está editando
let rtxKmEsRango = false        // true = vista por rango de fechas (agregado por unidad)
let rtxKmDesde = ''             // yyyy-mm-dd
let rtxKmHasta = ''             // yyyy-mm-dd
const RTX_KM_NOMARCO = 5        // km por debajo de esto = "posible no marcó"

const rtxKmLocalDate = (d) => (d || new Date()).toLocaleDateString('en-CA', { timeZone: 'America/Tegucigalpa' })

// Crea la pestaña "KM recorridos" y su panel si no existen (sin tocar index.html)
function rtxKmEnsureTab() {
  if (document.getElementById('rtx-tab-km')) return
  const barra = document.querySelector('.rtx-tabs')
  const paneRef = document.getElementById('rtx-pane-sol')
    || document.getElementById('rtx-pane-dash')
    || document.getElementById('rtx-pane-mot')
  if (!barra || !paneRef) return  // estructura no encontrada → no romper nada
  const btn = document.createElement('button')
  btn.id = 'rtx-tab-km'; btn.className = 'rtx-tab'
  btn.textContent = '🛣️ KM recorridos'
  btn.onclick = () => rtxTab('km')
  barra.appendChild(btn)
  const pane = document.createElement('div')
  pane.id = 'rtx-pane-km'; pane.className = 'hidden'
  pane.innerHTML = '<div id="rtx-km-root"></div>'
  paneRef.parentNode.appendChild(pane)
}

// ════════════════════════════════════════════════════════════
// PESTAÑA HISTORIAL — buscar entregas por unidad y rango de fechas
// (equivalente al "Historial" del sistema viejo, leyendo entregas_taxis)
// ════════════════════════════════════════════════════════════
let rtxHistUnidad = ''
let rtxHistDesde = ''
let rtxHistHasta = ''
let rtxHistData = null
let rtxHistKm = null    // { km, dias, unidades } del período, o null
let rtxHistIdent = ''   // cédula del motorista elegido (excluyente con la unidad)
let rtxHistIdentNom = ''
let rtxHistSug = []     // sugerencias visibles del desplegable

function rtxHistEnsureTab() {
  if (document.getElementById('rtx-tab-hist')) return
  const barra = document.querySelector('.rtx-tabs')
  const paneRef = document.getElementById('rtx-pane-sol') || document.getElementById('rtx-pane-dash') || document.getElementById('rtx-pane-mot')
  if (!barra || !paneRef) return
  const btn = document.createElement('button')
  btn.id = 'rtx-tab-hist'; btn.className = 'rtx-tab'
  btn.textContent = '📜 Historial'
  btn.onclick = () => rtxTab('hist')
  barra.appendChild(btn)
  const pane = document.createElement('div')
  pane.id = 'rtx-pane-hist'; pane.className = 'hidden'
  pane.innerHTML = '<div id="rtx-hist-root"></div>'
  paneRef.parentNode.appendChild(pane)
}

window.rtxHistAbrir = () => {
  rtxHistEnsureStyles()
  if (!rtxHistDesde) { const d = new Date(); d.setDate(d.getDate() - 30); rtxHistDesde = rtxKmLocalDate(d) }
  if (!rtxHistHasta) rtxHistHasta = rtxKmLocalDate()
  rtxHistRenderShell()
  if (rtxHistData) rtxHistResultPintar()
}

window.rtxHistSet = (campo, val) => {
  if (campo === 'unidad') rtxHistUnidad = val
  else if (campo === 'desde') rtxHistDesde = val
  else if (campo === 'hasta') rtxHistHasta = val
}

// ◀ / ▶ : corre el rango un mes completo, respetando el día (5/10–5/11 → 5/9–5/10).
// Si el día no existe en el otro mes (31 → noviembre) queda en el último día.
function rtxHistMoverFecha (iso, meses) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || '')
  if (!m) return iso
  const y = +m[1], mo = +m[2] - 1 + meses, d = +m[3]
  const ult = new Date(Date.UTC(y, mo + 1, 0)).getUTCDate()
  const r = new Date(Date.UTC(y, mo, Math.min(d, ult)))
  return r.toISOString().slice(0, 10)
}
window.rtxHistMoverMes = (meses) => {
  const de = document.getElementById('rtx-hist-desde'), ha = document.getElementById('rtx-hist-hasta')
  const desde = (de && de.value) || rtxHistDesde, hasta = (ha && ha.value) || rtxHistHasta
  if (!desde || !hasta) { if (typeof toast === 'function') toast('Elegí primero las dos fechas', 'error'); return }
  rtxHistDesde = rtxHistMoverFecha(desde, meses)
  rtxHistHasta = rtxHistMoverFecha(hasta, meses)
  if (de) de.value = rtxHistDesde
  if (ha) ha.value = rtxHistHasta
  rtxHistBuscar()
}

window.rtxHistBuscar = async () => {
  const cont = document.getElementById('rtx-hist-result')
  if (cont) cont.innerHTML = '<div class="rtx-hist-info">Buscando…</div>'
  try {
    const build = () => {
      let q = rtxSb().from('entregas_taxis').select('*')
      if (rtxHistDesde) q = q.gte('fecha_deposito', rtxHistDesde)
      if (rtxHistHasta) q = q.lte('fecha_deposito', rtxHistHasta)
      const uni = (rtxHistUnidad || '').trim()
      if (rtxHistIdent) q = q.eq('identidad', rtxHistIdent)
      else if (uni) q = q.eq('unidad', uni)
      return q.order('fecha_deposito', { ascending: false }).order('id')
    }
    const data = window._fetchAllPag ? await window._fetchAllPag(build) : ((await build()).data || [])
    rtxHistData = Array.isArray(data) ? data : []
    await rtxHistCargarKm()
    rtxHistResultPintar()
  } catch (e) {
    if (cont) cont.innerHTML = `<div class="rtx-hist-info" style="color:var(--gold,#f0a500)">Error: ${e.message || e}</div>`
  }
}

// El campo acepta tres cosas y decide sola cuál es:
//   · solo dígitos, hasta 10  → número de unidad (no despliega nada)
//   · solo dígitos, 11 o más  → cédula del motorista
//   · algo con letras         → busca en los motoristas y ofrece la lista
// Unidad y motorista son excluyentes: elegir uno limpia el otro, porque
// filtrar por ambos a la vez daría vacío en cuanto el motorista cambie de carro.
window.rtxHistEscribir = (v) => {
  const txt = String(v || '')
  const soloDigitos = /^[0-9\s]*$/.test(txt)
  if (soloDigitos) {
    const d = txt.replace(/\D/g, '')
    if (d.length >= 11) { rtxHistIdent = d; rtxHistIdentNom = d; rtxHistUnidad = '' }
    else { rtxHistUnidad = d; rtxHistIdent = ''; rtxHistIdentNom = '' }
    rtxHistCerrarSug()
    return
  }
  // Con letras: el texto todavía no es un filtro, es una búsqueda.
  rtxHistUnidad = ''; rtxHistIdent = ''; rtxHistIdentNom = ''
  rtxHistSugerir(txt)
}

async function rtxHistSugerir(txt) {
  const q = txt.trim().toLowerCase()
  const cont = document.getElementById('rtx-hist-sug')
  if (!cont) return
  if (q.length < 2) { rtxHistCerrarSug(); return }
  if (!rtxMotData.length) {
    try {
      const { data } = await rtxSb().rpc('tx_motoristas_listar')
      rtxMotData = data || []
    } catch (e) { rtxHistCerrarSug(); return }
  }
  // Se buscan también los inactivos: el historial sirve justo para revisar a
  // quien ya no está.
  rtxHistSug = rtxMotData
    .filter(m => String(m.nombre || '').toLowerCase().includes(q))
    .slice(0, 8)
  if (!rtxHistSug.length) {
    cont.innerHTML = '<div class="rtx-hist-sug-n">Ningún motorista con ese nombre</div>'
    cont.classList.remove('hidden'); return
  }
  cont.innerHTML = rtxHistSug.map((m, i) => `<button class="rtx-hist-sug-i" onclick="rtxHistElegir(${i})">
      <span class="rtx-hist-sug-nm">${String(m.nombre || '—')}</span>
      <span class="rtx-hist-sug-md">${m.unidad ? '#' + m.unidad + ' · ' : ''}${m.identidad || ''}${m.activo === false ? ' · inactivo' : ''}</span>
    </button>`).join('')
  cont.classList.remove('hidden')
}

window.rtxHistElegir = (i) => {
  const m = rtxHistSug[i]; if (!m) return
  rtxHistIdent = m.identidad || ''
  rtxHistIdentNom = m.nombre || m.identidad || ''
  rtxHistUnidad = ''
  const inp = document.getElementById('rtx-hist-uni')
  if (inp) inp.value = rtxHistIdentNom
  rtxHistCerrarSug()
  rtxHistBuscar()
}

window.rtxHistCerrarSug = () => {
  const c = document.getElementById('rtx-hist-sug')
  if (c) { c.classList.add('hidden'); c.innerHTML = '' }
}

// Km recorridos en el rango. Solo tiene sentido con UNA unidad
// filtrada: sumar los km de toda la flota y dividirlos entre lo recaudado no
// significa nada, porque cada unidad tiene su tarifa y sus días trabajados.
// El número de unidad se guarda con o sin ceros a la izquierda según quién lo
// cargó, así que se consultan las tres variantes — igual que hace tx_km_dia.
async function rtxHistCargarKm() {
  rtxHistKm = null
  const uni = (rtxHistUnidad || '').trim()
  // Con un motorista filtrado, los km salen de las unidades que él manejó en el
  // período, no de una sola: puede haber cambiado de carro a mitad del rango.
  const base = rtxHistIdent
    ? [...new Set((rtxHistData || []).map(e => String(e.unidad || '').trim()).filter(Boolean))]
    : (uni ? [uni] : [])
  if (!base.length) return
  const variantes = [...new Set(base.flatMap(u => [u, u.replace(/^0+/, ''), u.padStart(4, '0')]))].filter(Boolean)
  try {
    let q = rtxSb().from('km_diarios_taxis').select('fecha, unidad, km_recorridos').in('unidad', variantes)
    if (rtxHistDesde) q = q.gte('fecha', rtxHistDesde)
    if (rtxHistHasta) q = q.lte('fecha', rtxHistHasta)
    const { data, error } = await q
    if (error) throw error
    const filas = Array.isArray(data) ? data : []

    // Con un motorista filtrado hay que saber quién tenía cada unidad cada día:
    // sus propias entregas no alcanzan, porque no dicen cuándo otro tomó el
    // carro. Se consultan las entregas de esas unidades, de todos.
    let tenencia = null
    if (rtxHistIdent) {
      const qT = () => {
        let t = rtxSb().from('entregas_taxis').select('identidad, unidad, fecha_deposito, estado').in('unidad', variantes)
        if (rtxHistDesde) t = t.gte('fecha_deposito', rtxHistDesde)
        if (rtxHistHasta) t = t.lte('fecha_deposito', rtxHistHasta)
        return t
      }
      const todas = window._fetchAllPag ? await window._fetchAllPag(qT) : ((await qT()).data || [])
      tenencia = {}
      ;(todas || []).forEach(e => {
        if (!RTX_ESTADOS_VALIDOS.includes(e.estado)) return
        const u = String(e.unidad || '').replace(/^0+/, '')
        if (!u || !e.identidad || !e.fecha_deposito) return
        ;(tenencia[u] = tenencia[u] || []).push({ f: e.fecha_deposito, id: e.identidad })
      })
      Object.values(tenencia).forEach(a => a.sort((x, y) => x.f < y.f ? -1 : x.f > y.f ? 1 : 0))
    }
    // Un mismo día puede venir por más de una variante del número: se toma el
    // mayor por fecha, no la suma, para no duplicar el recorrido.
    // Se agrupa por fecha+unidad normalizada: el mismo día puede venir por dos
    // variantes del número y sería el mismo recorrido contado dos veces.
    const norm = u => String(u || '').replace(/^0+/, '')
    const porDia = {}
    filas.forEach(r => {
      const k = parseFloat(r.km_recorridos) || 0
      const key = r.fecha + '|' + norm(r.unidad)
      if (!(key in porDia) || k > porDia[key]) porDia[key] = k
    })
    // Si se filtró por motorista, cada km-día se queda solo si él tenía la
    // unidad ese día. Mismo criterio que la pestaña Motoristas.
    if (tenencia) {
      Object.keys(porDia).forEach(key => {
        const i = key.indexOf('|')
        const f = key.slice(0, i), u = key.slice(i + 1)
        const arr = tenencia[u]
        let dueno = null
        if (arr) for (const r of arr) { if (r.f <= f) dueno = r.id; else break }
        if (dueno !== rtxHistIdent) delete porDia[key]
      })
    }
    const fechasConKm = new Set(Object.keys(porDia).map(k => k.split('|')[0]))
    const dias = fechasConKm.size
    rtxHistKm = {
      km: Object.values(porDia).reduce((a, b) => a + b, 0),
      dias,
      unidades: base.length,
      // Días con entrega pero sin dato de GPS: el ratio sale inflado porque
      // hay ingreso sin los km que lo produjeron.
    }
  } catch (e) {
    rtxHistKm = null   // sin km la tarjeta no se muestra; el resto funciona igual
  }
}

function rtxHistRenderShell() {
  const root = document.getElementById('rtx-hist-root')
  if (!root) return
  const escA = s => String(s == null ? '' : s).replace(/"/g, '&quot;')
  root.innerHTML = `
    <div class="rtx-hist-form">
      <div class="rtx-hist-field" style="flex:1;min-width:160px;position:relative">
        <label>Unidad o motorista</label>
        <input id="rtx-hist-uni" class="rtx-inp" placeholder="5400, una cédula, o el nombre del motorista" value="${escA(rtxHistIdent ? rtxHistIdentNom : rtxHistUnidad)}" autocomplete="off"
               oninput="rtxHistEscribir(this.value)" onkeydown="if(event.key==='Enter'){rtxHistCerrarSug();rtxHistBuscar()}">
        <div id="rtx-hist-sug" class="rtx-hist-sug hidden"></div>
      </div>
      <div class="rtx-hist-field">
        <label>Fecha desde</label>
        <input id="rtx-hist-desde" type="date" class="rtx-inp" value="${escA(rtxHistDesde)}" onchange="rtxHistSet('desde', this.value)">
      </div>
      <div class="rtx-hist-field">
        <label>Fecha hasta</label>
        <input id="rtx-hist-hasta" type="date" class="rtx-inp" value="${escA(rtxHistHasta)}" onchange="rtxHistSet('hasta', this.value)">
      </div>
      <div class="rtx-hist-field rtx-hist-mes">
        <label>Mes</label>
        <div style="display:flex;gap:6px">
          <button class="rtx-b" onclick="rtxHistMoverMes(-1)" title="Retroceder un mes completo (mismas fechas, mes anterior)">◀ Anterior</button>
          <button class="rtx-b" onclick="rtxHistMoverMes(1)" title="Adelantar un mes completo (mismas fechas, mes siguiente)">Siguiente ▶</button>
        </div>
      </div>
      <button class="rtx-b ok rtx-hist-go" onclick="rtxHistBuscar()"><svg class=ico aria-hidden=true><use href=#i-search></use></svg> Filtrar</button>
    </div>
    <div id="rtx-hist-result"><div class="rtx-hist-info">Elegí unidad y fechas, luego tocá Filtrar.</div></div>`
}

function rtxHistResultPintar() {
  const cont = document.getElementById('rtx-hist-result')
  if (!cont) return
  const data = rtxHistData || []
  if (!data.length) { cont.innerHTML = '<div class="rtx-hist-info">No hay entregas para esa unidad y rango de fechas.</div>'; return }
  // El Historial es vista de auditoría: se muestran TODAS las tarjetas (incluidas
  // las rechazadas/pendientes), pero los totales solo cuentan el dinero válido.
  const validas = data.filter(e => RTX_ESTADOS_VALIDOS.includes(e.estado))
  const excluidas = data.filter(e => !RTX_ESTADOS_VALIDOS.includes(e.estado))
  const total = validas.reduce((s, e) => s + (parseFloat(e.monto) || 0), 0)
  const totalExcl = excluidas.reduce((s, e) => s + (parseFloat(e.monto) || 0), 0)
  const uni = (rtxHistUnidad || '').trim()
  const estClass = e => e.estado === 'Aprobada' ? 'ok' : (e.estado === 'Rechazada' ? 'bad' : 'pend')
  const cards = data.map(e => {
    const id = String(e.id)
    const origen = e.origen === 'caja' ? ('Caja' + (e.caja_nombre ? ' · ' + e.caja_nombre : '')) : 'Motorista'
    const esperado = parseFloat(e.monto_esperado) || 0
    const saldo = parseFloat(e.saldo_deudor) || 0
    const periodo = Math.max(esperado - saldo, 0)
    return `<div class="rtx-hist-card">
      <div class="rtx-hist-ctop">
        <div class="rtx-hist-name">${e.nombre_conductor || 'Motorista'} <span class="rtx-hist-uni2">#${e.unidad || '—'}</span></div>
        <div class="rtx-hist-monto">L. ${rtxFmt(e.monto)}</div>
      </div>
      <div class="rtx-hist-meta">${e.banco || '—'} · ${origen} · ${e.fecha_deposito || '—'}${e.hora_envio ? ' ' + e.hora_envio : ''} · <span class="rtx-hist-est ${estClass(e)}">${e.estado || '—'}</span></div>
      <div class="rtx-hist-meta">Esperado: L. ${rtxFmt(esperado)}${saldo ? ' · Saldo al registrar: L. ' + rtxFmt(saldo) : ''}</div>
      <button class="rtx-hist-toggle" onclick="rtxHistToggle('${id}')"><svg class=ico aria-hidden=true><use href=#i-clipboard-list></use></svg> Ver desglose de saldo</button>
      <div id="rtx-hist-desg-${id}" class="rtx-hist-desg hidden">
        <div><span>Tarifa del día</span><b>L. ${rtxFmt(e.tarifa_dia)}</b></div>
        <div><span>Monto esperado</span><b>L. ${rtxFmt(esperado)}</b></div>
        <div><span>Saldo al registrar</span><b>L. ${rtxFmt(saldo)}</b></div>
        <div><span>Cuota del período (esperado − saldo)</span><b>L. ${rtxFmt(periodo)}</b></div>
        <div><span>Pagó</span><b>L. ${rtxFmt(e.monto)}</b></div>
        <div><span>Medio</span><b>${e.banco || '—'}</b></div>
        <div><span>Origen</span><b>${origen}</b></div>
        <div><span>Registrado</span><b>${rtxFechaHora(e.created_at)}</b></div>
      </div>
    </div>`
  }).join('')
  cont.innerHTML = `
    <div class="rtx-hist-stats"${excluidas.length ? ' style="grid-template-columns:repeat(4,1fr)"' : ''}>
      <div><b style="color:var(--green-fg,#3fb950)">L. ${rtxFmt(total)}</b><span>Total válido</span></div>
      <div><b>${validas.length}</b><span>Entregas</span></div>
      ${excluidas.length ? `<div><b style="color:var(--red-fg,#f85149)">L. ${rtxFmt(totalExcl)}</b><span>${excluidas.length} no aprobada${excluidas.length === 1 ? '' : 's'}</span></div>` : ''}
      ${(() => {
        // La tarjeta de "Unidad" repetía el filtro que ya está a la vista.
        // En su lugar va el rendimiento: cuántos lempiras por kilómetro.
        if (!uni && !rtxHistIdent) return `<div><b>Todas</b><span>Unidad</span></div>`
        if (!rtxHistKm || !rtxHistKm.km) return `<div><b style="color:var(--text2,#8b93a3)">sin GPS</b><span>L. por km</span></div>`
        const lpk = total / rtxHistKm.km
        const aviso = ` title="L. ${rtxFmt(total)} en ${rtxHistKm.dias} día(s) con GPS${rtxHistIdent ? ', solo los días en que tuvo la unidad' : ''}${rtxHistKm.dias < 5 ? '. Muestra corta: el valor puede moverse mucho con un día más.' : ''}"`
        const uds = rtxHistKm.unidades > 1 ? ` · ${rtxHistKm.unidades} unidades` : ''
        return `<div${aviso}><b style="color:#58a6ff">L. ${rtxFmt(lpk)}</b><span>por km · ${rtxFmt(rtxHistKm.km)} km · ${rtxHistKm.dias} días${uds}${rtxHistKm.dias < 5 ? ' ⚠️' : ''}</span></div>`
      })()}
    </div>
    ${cards}`
}

window.rtxHistToggle = (id) => {
  const el = document.getElementById('rtx-hist-desg-' + id)
  if (el) el.classList.toggle('hidden')
}

function rtxHistEnsureStyles() {
  if (document.getElementById('rtx-hist-styles')) return
  const st = document.createElement('style')
  st.id = 'rtx-hist-styles'
  st.textContent = `
    #rtx-hist-root{padding:4px 0}
    .rtx-hist-form{display:flex;flex-wrap:wrap;gap:12px;align-items:flex-end;background:var(--bg2,#15171c);border:1px solid #262a32;border-radius:12px;padding:14px;margin-bottom:14px}
    .rtx-hist-field{display:flex;flex-direction:column;gap:5px}
    .rtx-hist-field label{font-size:11px;text-transform:uppercase;letter-spacing:.5px;color:#8a8f98}
    .rtx-hist-form .rtx-inp{background:var(--bg-inset,#0f1115);border:1px solid var(--border,#2a2e37);color:var(--text,#e6e6e6);border-radius:8px;padding:9px 11px;font-size:14px;min-width:150px}
    .rtx-hist-go{align-self:flex-end}
    .rtx-hist-info{padding:26px;text-align:center;color:#8a8f98}
    .rtx-hist-stats{display:grid;grid-template-columns:repeat(3,1fr);gap:12px;margin-bottom:14px}
    .rtx-hist-stats>div{background:var(--bg2,#15171c);border:1px solid #262a32;border-radius:12px;padding:14px;text-align:center}
    .rtx-hist-stats b{display:block;font-size:20px}
    .rtx-hist-stats span{font-size:11px;color:#8a8f98;text-transform:uppercase;letter-spacing:.5px}
    .rtx-hist-card{background:var(--bg2,#15171c);border:1px solid #262a32;border-radius:12px;padding:13px 15px;margin-bottom:10px}
    .rtx-hist-ctop{display:flex;justify-content:space-between;align-items:baseline;gap:10px}
    .rtx-hist-name{font-weight:600;font-size:14px}
    .rtx-hist-uni2{color:var(--gold,#f0a500);font-weight:600;font-size:12px}
    .rtx-hist-monto{font-weight:700;color:var(--green-fg,#3fb950);font-size:15px;white-space:nowrap}
    .rtx-hist-meta{font-size:12px;color:var(--text2,#9aa0aa);margin-top:4px}
    .rtx-hist-est{padding:1px 7px;border-radius:5px;font-size:11px}
    .rtx-hist-est.ok{background:rgba(63,185,80,.15);color:var(--green-fg,#3fb950)}
    .rtx-hist-est.pend{background:rgba(240,165,0,.15);color:var(--gold,#f0a500)}
    .rtx-hist-est.bad{background:rgba(248,113,113,.15);color:var(--red-fg,#f87171)}
    .rtx-hist-toggle{margin-top:9px;background:rgba(99,102,241,.12);color:#a5b4fc;border:1px solid rgba(99,102,241,.3);border-radius:7px;padding:5px 10px;font-size:12px;cursor:pointer}
    .rtx-hist-desg{margin-top:9px;border-top:1px solid #262a32;padding-top:9px;display:grid;grid-template-columns:1fr 1fr;gap:6px 16px}
    .rtx-hist-desg.hidden{display:none}
    .rtx-hist-desg>div{display:flex;justify-content:space-between;gap:10px;font-size:12px}
    .rtx-hist-desg span{color:#8a8f98}
    @media(max-width:560px){.rtx-hist-desg{grid-template-columns:1fr}}`
  document.head.appendChild(st)
}

window.rtxKmAbrir = async () => {
  rtxKmEnsureStyles()
  if (!rtxKmHasta) rtxKmHasta = rtxKmLocalDate()
  if (!rtxKmDesde) { const d = new Date(); d.setDate(d.getDate() - 30); rtxKmDesde = rtxKmLocalDate(d) }
  // arrancar en la fecha más reciente con datos (evita ver un día vacío)
  if (!rtxKmFecha) {
    try {
      const { data } = await rtxSb().rpc('tx_km_fechas')
      const fechas = Array.isArray(data) ? data : []
      rtxKmFecha = fechas[0] || rtxKmLocalDate()
    } catch (e) { rtxKmFecha = rtxKmLocalDate() }
  }
  await rtxKmCargar()
}

async function rtxKmCargar() {
  const root = document.getElementById('rtx-km-root')
  if (!root) return
  rtxKmEsRango = false
  rtxKmRenderShell(true)
  try {
    const { data, error } = await rtxSb().rpc('tx_km_listar', { p_fecha: rtxKmFecha })
    if (error) throw error
    rtxKmData = Array.isArray(data) ? data : []
    rtxKmEditUnidad = null
    rtxKmCorrUnidad = null
    // Correcciones manuales del día (saltos del GPS). Si la función aún no existe, se sigue sin ellas.
    rtxKmCorr = {}
    try {
      const { data: cs } = await rtxSb().rpc('tx_km_correcciones', { p_fecha: rtxKmFecha })
      ;(cs || []).forEach(c => { rtxKmCorr[String(c.unidad).replace(/^0+/, '')] = c })
    } catch (_) {}
    rtxKmRenderShell(false)
  } catch (e) {
    root.innerHTML = `<div style="color:var(--gold,#f0a500);padding:20px">Error: ${e.message || e}</div>`
  }
}

// Carga agregada por unidad sobre un rango de fechas (reusa tx_km_listar por día con datos)
async function rtxKmCargarRango() {
  const root = document.getElementById('rtx-km-root'); if (!root) return
  if (!rtxKmDesde || !rtxKmHasta) { alert('Elegí las fechas Desde y Hasta.'); return }
  if (rtxKmDesde > rtxKmHasta) { const t = rtxKmDesde; rtxKmDesde = rtxKmHasta; rtxKmHasta = t }
  rtxKmEsRango = true
  rtxKmRenderShell(true)
  try {
    const { data: fechasData } = await rtxSb().rpc('tx_km_fechas')
    const todas = (Array.isArray(fechasData) ? fechasData : []).map(f => (typeof f === 'string' ? f : (f && f.fecha ? f.fecha : String(f))))
    const dias = todas.filter(f => f >= rtxKmDesde && f <= rtxKmHasta).sort()
    if (!dias.length) { rtxKmData = []; rtxKmRenderShell(false); return }
    if (dias.length > 120) { alert('El rango tiene demasiados días con datos (' + dias.length + '). Acotá el rango.'); rtxKmRenderShell(false); return }
    const results = await Promise.all(dias.map(d =>
      rtxSb().rpc('tx_km_listar', { p_fecha: d }).then(r => ({ d, rows: Array.isArray(r.data) ? r.data : [] })).catch(() => ({ d, rows: [] }))
    ))
    const byU = {}
    results.forEach(({ d, rows }) => rows.forEach(r => {
      const u = String(r.unidad)
      if (!byU[u]) byU[u] = { unidad: r.unidad, km: 0, dias: 0, usuario_gps: '', detalle: [] }
      const km = parseFloat(r.km) || 0
      byU[u].km += km
      byU[u].dias += 1
      if (r.usuario_gps) byU[u].usuario_gps = r.usuario_gps   // el más reciente (días ordenados asc)
      byU[u].detalle.push({ fecha: d, km, usuario_gps: r.usuario_gps || '' })
    }))
    rtxKmData = Object.values(byU)
    rtxKmEditUnidad = null
    rtxKmRenderShell(false)
  } catch (e) { root.innerHTML = `<div style="color:var(--gold,#f0a500);padding:20px">Error: ${e.message || e}</div>` }
}
window.rtxKmVerRango = () => {
  const d = document.getElementById('rtx-km-desde'); const h = document.getElementById('rtx-km-hasta')
  if (d && d.value) rtxKmDesde = d.value
  if (h && h.value) rtxKmHasta = h.value
  rtxKmCargarRango()
}
window.rtxKmVerDia = () => { rtxKmEsRango = false; rtxKmCargar() }

// Render de la tabla en modo rango (KM total por unidad en el intervalo)
function rtxKmRenderTablaRango() {
  const body = document.getElementById('rtx-km-body')
  const res = document.getElementById('rtx-km-resumen')
  if (!body) return
  const escTxt = s => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  const totUnidades = rtxKmData.length
  const totKm = rtxKmData.reduce((s, r) => s + (parseFloat(r.km) || 0), 0)
  const prom = totUnidades ? totKm / totUnidades : 0
  if (res) {
    res.innerHTML = totUnidades ? `
      <div class="rtx-km-tot">
        <span>Rango <b>${rtxKmDesde}</b> a <b>${rtxKmHasta}</b></span>
        <span><b>${totUnidades}</b> unidades</span>
        <span><b>${rtxFmt(totKm)}</b> km totales</span>
        <span><b>${rtxFmt(prom)}</b> km/unidad prom.</span>
      </div>` : ''
  }
  if (!rtxKmData.length) {
    body.innerHTML = `<div class="rtx-km-empty">No hay KM cargados entre ${rtxKmDesde} y ${rtxKmHasta}. Elegí otro rango o importá el Excel del GPS.</div>`
    return
  }
  const rows = rtxKmFiltradas()
  // Si quedó UNA sola unidad (p.ej. filtraste por ella), mostramos el KM día por día
  if (rows.length === 1 && Array.isArray(rows[0].detalle) && rows[0].detalle.length) {
    const u = rows[0]
    const det = u.detalle.slice().sort((a, b) => b.fecha.localeCompare(a.fecha))   // más reciente arriba
    const cuerpoD = det.map(x => {
      const km = parseFloat(x.km) || 0
      const noMarco = km < RTX_KM_NOMARCO
      return `<tr class="${noMarco ? 'rtx-km-low' : ''}">
        <td><b>${escTxt(x.fecha)}</b></td>
        <td class="rtx-km-kmcell">${rtxFmt(km)}</td>
        <td>${x.usuario_gps ? escTxt(x.usuario_gps) : '<span style="color:var(--text2,#8b8f98)">—</span>'}</td>
      </tr>`
    }).join('')
    body.innerHTML = `
      <div class="rtx-km-count">Unidad <b>${escTxt(u.unidad)}</b> · ${u.detalle.length} día(s) con dato · total <b>${rtxFmt(parseFloat(u.km) || 0)}</b> km (${rtxKmDesde} a ${rtxKmHasta})</div>
      <table class="rtx-km-tbl">
        <thead><tr><th>Fecha</th><th>KM del día</th><th>Usuario GPS</th></tr></thead>
        <tbody>${cuerpoD}</tbody>
      </table>`
    return
  }
  const arrow = (c) => rtxKmSortCampo === c ? (rtxKmSortDir === 'asc' ? ' ▲' : ' ▼') : ''
  const cuerpo = rows.map(r => `<tr>
      <td><b>${escTxt(r.unidad)}</b></td>
      <td class="rtx-km-kmcell">${rtxFmt(parseFloat(r.km) || 0)}</td>
      <td>${r.dias || 0}</td>
      <td>${r.usuario_gps ? escTxt(r.usuario_gps) : '<span style="color:var(--text2,#8b8f98)">—</span>'}</td>
    </tr>`).join('')
  body.innerHTML = `
    <div class="rtx-km-count">${rows.length} de ${rtxKmData.length} unidades${(rtxKmFUnidad || rtxKmFUsuario || rtxKmOp) ? ' (filtrado)' : ''}</div>
    <table class="rtx-km-tbl">
      <thead><tr>
        <th class="sortable" onclick="rtxKmOrdenar('unidad')">Unidad${arrow('unidad')}</th>
        <th class="sortable" onclick="rtxKmOrdenar('km')">KM total${arrow('km')}</th>
        <th>Días c/dato</th>
        <th class="sortable" onclick="rtxKmOrdenar('usuario')">Usuario GPS${arrow('usuario')}</th>
      </tr></thead>
      <tbody>${cuerpo || '<tr><td colspan="4" class="rtx-km-empty">Ninguna unidad cumple el filtro.</td></tr>'}</tbody>
    </table>`
}

function rtxKmRenderShell(cargando) {
  const root = document.getElementById('rtx-km-root')
  if (!root) return
  const escA = s => String(s == null ? '' : s).replace(/"/g, '&quot;')

  root.innerHTML = `
    <div class="rtx-km-bar">
      <div class="rtx-km-fecha">
        <button class="rtx-b" onclick="rtxKmFechaNav(-1)"><svg class=ico aria-hidden=true><use href=#i-chevron-left></use></svg></button>
        <input type="date" id="rtx-km-fecha" class="rtx-inp" value="${rtxKmFecha}" onchange="rtxKmSetFecha(this.value)">
        <button class="rtx-b" onclick="rtxKmFechaNav(1)"><svg class=ico aria-hidden=true><use href=#i-chevron-right></use></svg></button>
        <button class="rtx-b" onclick="rtxKmHoy()">Hoy</button>
      </div>
      <label class="rtx-b ok rtx-km-import">
        ⬆️ Importar Excel GPS
        <input type="file" accept=".xls,.xlsx,.csv" style="display:none" onchange="rtxKmImportar(this.files[0]); this.value=''">
      </label>
    </div>
    <div class="rtx-km-bar rtx-km-rangobar">
      <div class="rtx-km-fecha">
        <span style="color:var(--text2,#8b8f98);font-size:12px;font-weight:600">📅 Rango:</span>
        <input type="date" id="rtx-km-desde" class="rtx-inp" value="${rtxKmDesde}">
        <span style="color:var(--text2,#8b8f98)">a</span>
        <input type="date" id="rtx-km-hasta" class="rtx-inp" value="${rtxKmHasta}">
        <button class="rtx-b ok" onclick="rtxKmVerRango()">Ver rango</button>
        ${rtxKmEsRango ? '<button class="rtx-b ghost" onclick="rtxKmVerDia()">✕ Volver al día</button>' : ''}
      </div>
    </div>
    <div class="rtx-km-filtros">
      <input id="rtx-km-funidad" class="rtx-inp rtx-km-fmini" placeholder="Filtrar por unidad…" value="${escA(rtxKmFUnidad)}" oninput="rtxKmSetFUnidad(this.value)" autocomplete="off">
      <select id="rtx-km-op" class="rtx-inp rtx-km-fmini" onchange="rtxKmSetOp(this.value)">
        <option value="" ${rtxKmOp === '' ? 'selected' : ''}>KM: sin filtro</option>
        <option value="gt" ${rtxKmOp === 'gt' ? 'selected' : ''}>KM mayor que</option>
        <option value="lt" ${rtxKmOp === 'lt' ? 'selected' : ''}>KM menor que</option>
      </select>
      <input id="rtx-km-umbral" type="number" step="0.001" class="rtx-inp rtx-km-fmini" placeholder="km" value="${escA(rtxKmUmbral)}" oninput="rtxKmSetUmbral(this.value)" ${rtxKmOp ? '' : 'disabled'}>
      <button class="rtx-b ghost" onclick="rtxKmLimpiar()">Limpiar filtros</button>
    </div>
    <div id="rtx-km-resumen"></div>
    <div id="rtx-km-body">${cargando ? '<div style="color:var(--text2,#9aa0aa);padding:20px">Cargando…</div>' : ''}</div>`
  if (!cargando) rtxKmRenderTabla()
}

function rtxKmFiltradas() {
  let rows = rtxKmData.slice()
  // Filtro por unidad: la coincidencia EXACTA manda. Antes usaba .includes(), asi que
  // escribir "532" tambien traia "3532" (mismo problema que "398" dentro de "3989").
  // Si no hay ninguna exacta se cae a parcial, para que sirva mientras se teclea.
  const fu = rtxKmFUnidad.trim()
  if (fu) {
    const norm = (v) => String(v ?? '').replace(/\D/g, '').replace(/^0+/, '')
    const objetivo = norm(fu)
    const exactas = objetivo ? rows.filter(r => norm(r.unidad) === objetivo) : []
    rows = exactas.length ? exactas : rows.filter(r => String(r.unidad).includes(fu))
  }
  if (rtxKmFUsuario) rows = rows.filter(r => (r.usuario_gps || '(sin usuario)') === rtxKmFUsuario)
  const um = parseFloat(rtxKmUmbral)
  if (rtxKmOp && !isNaN(um)) {
    rows = rows.filter(r => rtxKmOp === 'gt' ? (parseFloat(r.km) > um) : (parseFloat(r.km) < um))
  }
  const dir = rtxKmSortDir === 'asc' ? 1 : -1
  rows.sort((a, b) => {
    let va, vb
    if (rtxKmSortCampo === 'km') { va = parseFloat(a.km) || 0; vb = parseFloat(b.km) || 0 }
    else if (rtxKmSortCampo === 'usuario') { va = (a.usuario_gps || '').toLowerCase(); vb = (b.usuario_gps || '').toLowerCase() }
    else { va = Number(a.unidad); vb = Number(b.unidad); if (isNaN(va) || isNaN(vb)) { va = String(a.unidad); vb = String(b.unidad) } }
    if (va < vb) return -1 * dir
    if (va > vb) return 1 * dir
    return 0
  })
  return rows
}

function rtxKmRenderTabla() {
  if (rtxKmEsRango) return rtxKmRenderTablaRango()
  const body = document.getElementById('rtx-km-body')
  const res = document.getElementById('rtx-km-resumen')
  if (!body) return
  const escTxt = s => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  const escJ = s => String(s == null ? '' : s).replace(/\\/g, '\\\\').replace(/'/g, "\\'")

  // ── Resumen del día ──
  const totUnidades = rtxKmData.length
  const totKm = rtxKmData.reduce((s, r) => s + (parseFloat(r.km) || 0), 0)
  const noMarcaron = rtxKmData.filter(r => (parseFloat(r.km) || 0) < RTX_KM_NOMARCO).length
  const validados = rtxKmData.filter(r => r.validado).length
  const porUsuario = {}
  rtxKmData.forEach(r => {
    const u = r.usuario_gps || '(sin usuario)'
    if (!porUsuario[u]) porUsuario[u] = { unidades: 0, km: 0 }
    porUsuario[u].unidades++; porUsuario[u].km += parseFloat(r.km) || 0
  })
  const chips = Object.entries(porUsuario).sort((a, b) => b[1].km - a[1].km).map(([u, v]) => {
    const on = rtxKmFUsuario === u ? ' on' : ''
    return `<span class="rtx-km-chip${on}" onclick="rtxKmFiltrarUsuario('${escJ(u)}')">${escTxt(u)} · ${v.unidades}u · ${rtxFmt(v.km)} km</span>`
  }).join('')
  if (res) {
    res.innerHTML = totUnidades ? `
      <div class="rtx-km-tot">
        <span><b>${totUnidades}</b> unidades</span>
        <span><b>${rtxFmt(totKm)}</b> km totales</span>
        <span class="warn"><b>${noMarcaron}</b> posible no marcó (&lt;${RTX_KM_NOMARCO} km)</span>
        <span class="ok"><b>${validados}</b> validados</span>
      </div>
      <div class="rtx-km-chips">${chips}</div>` : ''
  }

  // ── Tabla ──
  if (!rtxKmData.length) {
    body.innerHTML = `<div class="rtx-km-empty">No hay KM cargados para el ${rtxKmFecha}. Importá el Excel del GPS con el botón de arriba, o elegí una fecha del historial.</div>`
    return
  }
  const rows = rtxKmFiltradas()
  const arrow = (c) => rtxKmSortCampo === c ? (rtxKmSortDir === 'asc' ? ' ▲' : ' ▼') : ''
  const cuerpo = rows.map(r => {
    const km = parseFloat(r.km) || 0
    const noMarco = km < RTX_KM_NOMARCO
    const corr = rtxKmCorr[String(r.unidad).replace(/^0+/, '')]
    if (String(rtxKmCorrUnidad) === String(r.unidad)) {
      return `<tr class="rtx-km-editrow"><td colspan="5">
        <div class="rtx-km-edit">
          <div class="rtx-km-edit-h"><b>Corregir km · Unidad ${escTxt(r.unidad)}</b> · el GPS reportó <b>${rtxFmt(corr ? corr.km_gps : km)} km</b>${corr ? ` · hoy corregido a ${rtxFmt(corr.km)} km` : ''}</div>
          <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:6px 0">
            <label style="font-size:12px">Km correcto del día</label>
            <input type="number" id="rtx-km-corr-km" class="rtx-inp" step="0.01" min="0" style="width:140px" value="${corr ? corr.km : ''}" placeholder="0.00">
          </div>
          <textarea id="rtx-km-corr-motivo" class="rtx-inp" rows="2" placeholder="Motivo (obligatorio). Ej: salto del GPS a 918 km/h; recorrido real según los viajes de Ruhavik">${escTxt(corr ? corr.motivo : '')}</textarea>
          <div class="rtx-km-edit-btns">
            <button class="rtx-b ok" onclick="rtxKmCorregirGuardar('${escJ(r.unidad)}')">Guardar corrección</button>
            ${corr ? `<button class="rtx-b ghost" onclick="rtxKmCorregirQuitar('${escJ(r.unidad)}')">Quitar corrección (volver al GPS)</button>` : ''}
            <button class="rtx-b ghost" onclick="rtxKmCorregirCerrar()">Cancelar</button>
          </div>
        </div></td></tr>`
    }
    if (String(rtxKmEditUnidad) === String(r.unidad)) {
      return `<tr class="rtx-km-editrow"><td colspan="5">
        <div class="rtx-km-edit">
          <div class="rtx-km-edit-h"><b>Unidad ${escTxt(r.unidad)}</b> · ${rtxFmt(km)} km · ${escTxt(r.usuario_gps || '(sin usuario)')}</div>
          <textarea id="rtx-km-nota" class="rtx-inp" rows="2" placeholder="Por qué corrió / por qué no marcó (ej: GPS sin señal, taxi en taller, día libre…)">${escTxt(r.nota || '')}</textarea>
          <label class="rtx-km-chk"><input type="checkbox" id="rtx-km-val" ${r.validado ? 'checked' : ''}> Marcar como revisado / validado</label>
          <div class="rtx-km-edit-btns">
            <button class="rtx-b ok" onclick="rtxKmValidarGuardar('${escJ(r.unidad)}')">Guardar</button>
            <button class="rtx-b ghost" onclick="rtxKmValidarCerrar()">Cancelar</button>
          </div>
        </div></td></tr>`
    }
    const estado = r.validado
      ? '<span class="rtx-km-bdg ok">✓ Validado</span>'
      : (noMarco ? '<span class="rtx-km-bdg warn">⚠ posible no marcó</span>' : '<span class="rtx-km-bdg">pendiente</span>')
    const notaTxt = r.nota ? `<span class="rtx-km-nota">${escTxt(r.nota)}</span> ` : ''
    return `<tr class="${noMarco ? 'rtx-km-low' : ''}">
      <td><b>${escTxt(r.unidad)}</b></td>
      <td class="rtx-km-kmcell">${rtxFmt(km)}${corr ? `<div style="font-size:11px;color:var(--gold,#f0a500)" title="${escTxt(corr.motivo)} · ${escTxt(corr.corregido_nombre || '')}">✎ corregido · GPS ${rtxFmt(corr.km_gps)}</div>` : ''}</td>
      <td>${r.usuario_gps ? escTxt(r.usuario_gps) : '<span style="color:var(--text2,#8b8f98)">—</span>'}</td>
      <td>${estado}</td>
      <td>${notaTxt}<button class="rtx-b" onclick="rtxKmValidarAbrir('${escJ(r.unidad)}')">✏️ ${(r.validado || r.nota) ? 'Editar' : 'Validar'}</button>${(rtxEsSuper() && !rtxKmEsRango) ? ` <button class="rtx-b" onclick="rtxKmCorregirAbrir('${escJ(r.unidad)}')">🔧 ${corr ? 'Corrección' : 'Corregir km'}</button>` : ''}</td>
    </tr>`
  }).join('')
  body.innerHTML = `
    <div class="rtx-km-count">${rows.length} de ${rtxKmData.length} unidades${(rtxKmFUnidad || rtxKmFUsuario || rtxKmOp) ? ' (filtrado)' : ''}</div>
    <table class="rtx-km-tbl">
      <thead><tr>
        <th class="sortable" onclick="rtxKmOrdenar('unidad')">Unidad${arrow('unidad')}</th>
        <th class="sortable" onclick="rtxKmOrdenar('km')">KM${arrow('km')}</th>
        <th class="sortable" onclick="rtxKmOrdenar('usuario')">Usuario GPS${arrow('usuario')}</th>
        <th>Estado</th>
        <th>Nota / validación</th>
      </tr></thead>
      <tbody>${cuerpo || '<tr><td colspan="5" class="rtx-km-empty">Ninguna unidad cumple el filtro.</td></tr>'}</tbody>
    </table>`
}

// ── Navegación de fecha ──
window.rtxKmSetFecha = (v) => { if (v) { rtxKmFecha = v; rtxKmCargar() } }
window.rtxKmFechaNav = (dir) => {
  const d = new Date(rtxKmFecha + 'T12:00:00'); d.setDate(d.getDate() + dir)
  rtxKmFecha = rtxKmLocalDate(d); rtxKmCargar()
}
window.rtxKmHoy = () => { rtxKmFecha = rtxKmLocalDate(); rtxKmCargar() }

// ── Filtros / orden ──
window.rtxKmSetFUnidad = (v) => { rtxKmFUnidad = v || ''; rtxKmRenderTabla() }
window.rtxKmSetOp = (v) => {
  rtxKmOp = v || ''
  const um = document.getElementById('rtx-km-umbral'); if (um) um.disabled = !rtxKmOp
  rtxKmRenderTabla()
}
window.rtxKmSetUmbral = (v) => { rtxKmUmbral = v || ''; rtxKmRenderTabla() }
window.rtxKmFiltrarUsuario = (u) => { rtxKmFUsuario = (rtxKmFUsuario === u) ? '' : u; rtxKmRenderTabla() }
window.rtxKmOrdenar = (campo) => {
  if (rtxKmSortCampo === campo) rtxKmSortDir = (rtxKmSortDir === 'asc' ? 'desc' : 'asc')
  else { rtxKmSortCampo = campo; rtxKmSortDir = (campo === 'km' ? 'desc' : 'asc') }
  rtxKmRenderTabla()
}
window.rtxKmLimpiar = () => {
  rtxKmFUnidad = ''; rtxKmFUsuario = ''; rtxKmOp = ''; rtxKmUmbral = ''
  rtxKmRenderShell(false)
}

// ── Corrección manual del km (solo Administración) ──
// Para saltos del GPS (ej. 918 km/h). Se guarda aparte con el km original, el motivo y quién;
// un disparador en la base la mantiene aunque se vuelva a importar el Excel de ese día.
window.rtxKmCorregirAbrir = (unidad) => {
  if (!rtxEsSuper()) { window.toast?.('Solo Administración puede corregir el km', 'error'); return }
  rtxKmEditUnidad = null; rtxKmCorrUnidad = unidad; rtxKmRenderTabla()
}
window.rtxKmCorregirCerrar = () => { rtxKmCorrUnidad = null; rtxKmRenderTabla() }
window.rtxKmCorregirGuardar = async (unidad) => {
  const km = parseFloat(document.getElementById('rtx-km-corr-km')?.value)
  const motivo = (document.getElementById('rtx-km-corr-motivo')?.value || '').trim()
  if (!(km >= 0)) { window.toast?.('Escribí el km correcto', 'error'); return }
  if (motivo.length < 5) { window.toast?.('Escribí el motivo de la corrección', 'error'); return }
  try {
    const { data, error } = await rtxSb().rpc('tx_km_corregir', { p_fecha: rtxKmFecha, p_unidad: String(unidad), p_km: km, p_motivo: motivo })
    if (error) throw error
    if (!data?.ok) { window.toast?.(data?.error || 'No se pudo corregir', 'error'); return }
    rtxLog('km_corregido', `Unidad ${unidad} · ${rtxKmFecha}: ${data.km_gps} → ${km} km · ${motivo}`, null)
    window.toast?.(`Km corregido: ${rtxFmt(data.km_gps)} → ${rtxFmt(km)}`, 'success')
    rtxKmCargar()
  } catch (e) {
    const m = String(e.message || e)
    window.toast?.(/tx_km_corregir/.test(m) ? 'Falta correr sql/km_correcciones.sql en Supabase' : 'Error: ' + m, 'error')
  }
}
window.rtxKmCorregirQuitar = async (unidad) => {
  if (!confirm(`¿Quitar la corrección de la unidad ${unidad} y volver al km del GPS?`)) return
  try {
    const { data, error } = await rtxSb().rpc('tx_km_quitar_correccion', { p_fecha: rtxKmFecha, p_unidad: String(unidad) })
    if (error) throw error
    if (!data?.ok) { window.toast?.(data?.error || 'No se pudo', 'error'); return }
    rtxLog('km_correccion_quitada', `Unidad ${unidad} · ${rtxKmFecha}: vuelve a ${data.km_gps} km del GPS`, null)
    window.toast?.('Corrección quitada', 'success')
    rtxKmCargar()
  } catch (e) { window.toast?.('Error: ' + (e.message || e), 'error') }
}

// ── Validación inline (clave: fecha actual + unidad) ──
window.rtxKmValidarAbrir = (unidad) => { rtxKmEditUnidad = unidad; rtxKmRenderTabla() }
window.rtxKmValidarCerrar = () => { rtxKmEditUnidad = null; rtxKmRenderTabla() }
window.rtxKmValidarGuardar = async (unidad) => {
  const nota = document.getElementById('rtx-km-nota')?.value || ''
  const validado = !!document.getElementById('rtx-km-val')?.checked
  try {
    const { data, error } = await rtxSb().rpc('tx_km_validar', {
      p_fecha: rtxKmFecha, p_unidad: String(unidad), p_nota: nota, p_validado: validado
    })
    if (error) throw error
    if (!data?.ok) { window.toast?.(data?.error || 'No se pudo', 'error'); return }
    const row = rtxKmData.find(r => String(r.unidad) === String(unidad))
    if (row) { row.nota = nota.trim() || null; row.validado = validado }
    rtxKmEditUnidad = null
    window.toast?.('Validación guardada', 'success')
    rtxKmRenderTabla()
  } catch (e) { window.toast?.('Error: ' + (e.message || e), 'error') }
}

// ── Importar Excel del GPS → km_diarios_taxis ──
function rtxKmNormFecha(v) {
  if (v == null || v === '') return null
  if (v instanceof Date) {  // celda de fecha: getters UTC (Excel guarda medianoche naïve)
    const y = v.getUTCFullYear(), m = String(v.getUTCMonth() + 1).padStart(2, '0'), d = String(v.getUTCDate()).padStart(2, '0')
    return `${y}-${m}-${d}`
  }
  const s = String(v).trim()
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/)
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`
  m = s.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})/)
  if (m) {  // ambiguo dd/mm vs mm/dd: asumir dd/mm (Honduras), salvo que el primero > 12
    let a = +m[1], b = +m[2], y = m[3], dd, mm
    if (a > 12) { dd = a; mm = b } else if (b > 12) { mm = a; dd = b } else { dd = a; mm = b }
    return `${y}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`
  }
  return null
}
window.rtxKmImportar = async (file) => {
  if (!file) return
  if (typeof XLSX === 'undefined') { window.toast?.('No se pudo leer el Excel (XLSX no disponible)', 'error'); return }
  try {
    const ab = await file.arrayBuffer()
    const wb = XLSX.read(ab, { type: 'array', cellDates: true })
    const sh = wb.Sheets[wb.SheetNames[0]]
    const rows = XLSX.utils.sheet_to_json(sh, { raw: false, defval: '' })
    if (!rows.length) { window.toast?.('El archivo no tiene filas', 'error'); return }
    const pick = (obj, names) => {
      for (const k of Object.keys(obj)) {
        const kn = k.toString().trim().toLowerCase()
        if (names.includes(kn)) return obj[k]
      }
      return ''
    }
    const filas = []
    for (const r of rows) {
      const fecha = rtxKmNormFecha(pick(r, ['fecha_procesado', 'fecha']))
      const unidad = String(pick(r, ['vehiculo', 'vehículo', 'unidad'])).trim()
      const kmRaw = String(pick(r, ['kilometraje', 'km'])).replace(/,/g, '.').replace(/[^\d.\-]/g, '')
      const km = parseFloat(kmRaw) || 0
      const usuario = String(pick(r, ['usuario', 'usuario_gps'])).trim()
      if (!fecha || !unidad) continue
      filas.push({ fecha, unidad, km, usuario })
    }
    if (!filas.length) { window.toast?.('No se reconocieron filas válidas (revisá las columnas Fecha_procesado, Vehiculo, kilometraje, Usuario)', 'error'); return }
    const { data, error } = await rtxSb().rpc('tx_km_importar', { p_filas: filas })
    if (error) throw error
    if (!data?.ok) { window.toast?.(data?.error || 'No se pudo importar', 'error'); return }
    window.toast?.(`Importadas ${data.insertadas} · actualizadas ${data.actualizadas}`, 'success')
    const fechaArchivo = filas[0].fecha
    if (fechaArchivo) rtxKmFecha = fechaArchivo
    rtxKmCargar()
  } catch (e) { window.toast?.('Error al importar: ' + (e.message || e), 'error') }
}

function rtxKmEnsureStyles() {
  if (document.getElementById('rtx-km-styles')) return
  const s = document.createElement('style'); s.id = 'rtx-km-styles'
  s.textContent = `
    .rtx-km-bar{display:flex;flex-wrap:wrap;gap:12px;align-items:center;justify-content:space-between;margin-bottom:10px}
    .rtx-km-fecha{display:flex;gap:6px;align-items:center}
    .rtx-km-fecha .rtx-inp{width:auto}
    .rtx-km-import{cursor:pointer;display:inline-flex;align-items:center}
    .rtx-km-filtros{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-bottom:12px}
    .rtx-km-fmini{width:auto;min-width:120px}
    .rtx-km-tot{display:flex;flex-wrap:wrap;gap:16px;font-size:13px;color:var(--text,#cfd3da);margin-bottom:8px}
    .rtx-km-tot .warn{color:var(--gold,#f0a500)}.rtx-km-tot .ok{color:var(--green-fg,#7ee2a0)}
    .rtx-km-chips{display:flex;flex-wrap:wrap;gap:6px;margin-bottom:12px}
    .rtx-km-chip{background:var(--bg3,#1a1d24);border:1px solid var(--border,#2a2e37);border-radius:20px;padding:3px 11px;font-size:12px;color:var(--text,#cfd3da);cursor:pointer}
    .rtx-km-chip:hover{border-color:var(--blue,#4a90e2)}
    .rtx-km-chip.on{background:#2563eb;border-color:#2563eb;color:#fff}
    .rtx-km-count{font-size:12px;color:var(--text2,#8b8f98);margin-bottom:6px}
    .rtx-km-tbl{width:100%;border-collapse:collapse;font-size:14px}
    .rtx-km-tbl th,.rtx-km-tbl td{padding:8px 10px;border-bottom:1px solid #23262e;text-align:left}
    .rtx-km-tbl th{color:var(--text2,#9aa0aa);font-size:12px;text-transform:uppercase;letter-spacing:.03em;font-weight:600}
    .rtx-km-tbl th.sortable{cursor:pointer;user-select:none}
    .rtx-km-tbl th.sortable:hover{color:var(--text,#cfd3da)}
    .rtx-km-tbl tr.rtx-km-low td{background:rgba(240,165,0,.06)}
    .rtx-km-kmcell{font-variant-numeric:tabular-nums}
    .rtx-km-bdg{font-size:11px;padding:2px 8px;border-radius:6px;background:var(--bg3,#23262e);color:var(--text2,#9aa0aa)}
    .rtx-km-bdg.ok{background:rgba(22,163,74,.18);color:var(--green-fg,#7ee2a0)}
    .rtx-km-bdg.warn{background:rgba(240,165,0,.16);color:var(--gold,#f0a500)}
    .rtx-km-nota{font-size:12px;color:var(--text2,#9aa0aa);font-style:italic}
    .rtx-km-empty{color:var(--text2,#8b8f98);padding:24px;text-align:center}
    .rtx-km-edit{background:var(--bg2,#15171c);border:1px solid var(--border,#2a2e37);border-radius:9px;padding:12px}
    .rtx-km-edit-h{margin-bottom:8px;font-size:13px}
    .rtx-km-chk{display:flex;gap:7px;align-items:center;font-size:13px;margin-top:8px;color:var(--text,#cfd3da)}
    .rtx-km-edit-btns{display:flex;gap:8px;margin-top:10px}`
  document.head.appendChild(s)
}

// ══════════════════════════════════════════════════════════════════════
// GPS FLOTA — panorama de toda la flota en una sola vista
//
// Detecta el conflicto: la unidad entregó dinero pero el GPS no reportó
// movimiento (el RPA graba 1.001 km cuando no obtiene lectura). Nadie paga
// sin trabajar, así que esa contradicción señala un GPS a revisar.
//
// Distingue eso de una unidad simplemente parada: sin lecturas Y sin
// entregas es "Sin actividad" (taller, unidad fuera de servicio), no alerta.
// ══════════════════════════════════════════════════════════════════════
let rtxGpsData = null
let rtxGpsFiltro = 'problema'   // problema | todas
let rtxGpsVentana = 30

function rtxGpsEnsureTab() {
  if (document.getElementById('rtx-tab-gps')) return
  const barra = document.querySelector('.rtx-tabs')
  const paneRef = document.getElementById('rtx-pane-sol') || document.getElementById('rtx-pane-dash')
  if (!barra || !paneRef) return
  const btn = document.createElement('button')
  btn.id = 'rtx-tab-gps'; btn.className = 'rtx-tab'
  btn.textContent = '📡 GPS flota'
  btn.onclick = () => rtxTab('gps')
  barra.appendChild(btn)
  const pane = document.createElement('div')
  pane.id = 'rtx-pane-gps'; pane.className = 'hidden'
  pane.innerHTML = '<div id="rtx-gps-root"></div>'
  paneRef.parentNode.appendChild(pane)
}

window.rtxGpsAbrir = () => { rtxGpsShell(); if (!rtxGpsData) rtxGpsCargar(); else rtxGpsPintar() }
window.rtxGpsSetFiltro = (v) => { rtxGpsFiltro = v; rtxGpsPintar() }
window.rtxGpsSetVentana = (v) => { rtxGpsVentana = parseInt(v, 10) || 30; rtxGpsCargar() }
window.rtxGpsRecargar = () => rtxGpsCargar()

function rtxGpsShell() {
  const r = document.getElementById('rtx-gps-root')
  if (!r) return
  r.innerHTML = `
    <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-bottom:12px">
      <select class="rtx-inp" onchange="rtxGpsSetVentana(this.value)" style="max-width:170px">
        <option value="30"${rtxGpsVentana === 30 ? ' selected' : ''}>Últimos 30 días</option>
        <option value="15"${rtxGpsVentana === 15 ? ' selected' : ''}>Últimos 15 días</option>
        <option value="60"${rtxGpsVentana === 60 ? ' selected' : ''}>Últimos 60 días</option>
      </select>
      <button class="rtx-b" onclick="rtxGpsRecargar()">↻ Actualizar</button>
      <div id="rtx-gps-chips" style="display:flex;gap:6px;flex-wrap:wrap"></div>
    </div>
    <div id="rtx-gps-body"><div class="rtx-empty">Cargando flota…</div></div>`
}

async function rtxGpsCargar() {
  const body = document.getElementById('rtx-gps-body')
  if (body) body.innerHTML = '<div class="rtx-empty">Cargando flota…</div>'
  try {
    const hasta = rtxKmLocalDate()
    const d = new Date(); d.setDate(d.getDate() - rtxGpsVentana)
    const desde = rtxKmLocalDate(d)

    // Paginado obligatorio: 138 unidades x 30 días pasan de 4.000 filas y PostgREST
    // corta en 1000 SIN AVISAR. Sin esto, las unidades cuyas lecturas caían fuera de
    // las primeras 1000 aparecían como "Sin GPS · nunca" teniendo km normales
    // (pasó con las unidades 8603 y 7657).
    const traer = async (build) => window._fetchAllPag
      ? (await window._fetchAllPag(build)) || []
      : ((await build()).data || [])

    const dir  = await traer(() => rtxSb().from('tx_directorio').select('unidad, identidad').order('unidad'))
    const mots = await traer(() => rtxSb().from('tx_motoristas').select('identidad, nombre, activo').order('identidad'))
    const kms  = await traer(() => rtxSb().from('km_diarios_taxis')
      .select('unidad, fecha, km_recorridos').gte('fecha', desde).lte('fecha', hasta)
      .order('fecha').order('unidad'))
    const ents = await traer(() => rtxSb().from('entregas_taxis')
      .select('unidad, fecha_deposito, monto, estado').gte('fecha_deposito', desde).lte('fecha_deposito', hasta)
      .order('fecha_deposito').order('id'))

    const nombre = {}; (mots || []).forEach(m => { nombre[m.identidad] = m })
    const norm = u => String(u == null ? '' : u).replace(/^0+/, '')

    // km por unidad: última lectura REAL (≠ centinela) y set de días caídos
    const ultReal = {}, caido = {}
    ;(kms || []).forEach(k => {
      const u = norm(k.unidad)
      if (rtxEsCentinela(k.km_recorridos)) { (caido[u] = caido[u] || new Set()).add(k.fecha) }
      else if (!ultReal[u] || k.fecha > ultReal[u]) ultReal[u] = k.fecha
    })

    // entregas por unidad
    const entDias = {}, entTot = {}
    ;(ents || []).forEach(e => {
      if ((e.estado || '') === 'Rechazada' || !(Number(e.monto) > 0)) return
      const u = norm(e.unidad)
      ;(entDias[u] = entDias[u] || new Set()).add(e.fecha_deposito)
      entTot[u] = (entTot[u] || 0) + 1
    })

    const hoyD = new Date(hasta + 'T12:00:00')
    rtxGpsData = (dir || []).map(x => {
      const u = norm(x.unidad)
      const mot = nombre[x.identidad] || {}
      const dias = [...(caido[u] || [])].filter(f => (entDias[u] || new Set()).has(f))
      const ul = ultReal[u] || null
      const sinLectura = ul ? Math.round((hoyD - new Date(ul + 'T12:00:00')) / 86400000) : null
      const entregas = entTot[u] || 0
      // Clasificación. "Sin lecturas pero CON entregas" es lo más grave: el GPS
      // nunca reportó nada mientras la unidad trabaja (caso de la unidad 5413,
      // que la primera versión de esta consulta daba por buena).
      // Si la última lectura REAL es posterior al último día caído, el GPS ya se
      // recuperó y la unidad no debe seguir en la lista de revisar: los días viejos
      // son historia, no un problema abierto (caso 5940, caído del 23 al 30 de
      // agosto y reportando normal desde el 31).
      const ultCaido = dias.length ? dias.slice().sort().pop() : null
      const recuperado = !!(ul && ultCaido && ul > ultCaido)
      let estado
      if (!ul && entregas > 0) estado = 'sin-gps'
      else if (recuperado) estado = 'ok'
      else if (dias.length >= 3) estado = 'critico'
      else if (dias.length >= 1) estado = 'revisar'
      else if (entregas === 0) estado = 'parada'
      else estado = 'ok'
      return { unidad: String(x.unidad), nombre: mot.nombre || '—', activo: mot.activo !== false,
               ult_real: ul, dias_sin_lectura: sinLectura, dias_caido: dias.length,
               ult_caido: ultCaido, recuperado, entregas, estado }
    })
    rtxGpsPintar()
  } catch (e) {
    if (body) body.innerHTML = `<div class="rtx-empty">No se pudo cargar: ${e.message || e}</div>`
  }
}

function rtxGpsPintar() {
  const body = document.getElementById('rtx-gps-body')
  const chips = document.getElementById('rtx-gps-chips')
  if (!body || !rtxGpsData) return

  const ORDEN = { 'sin-gps': 0, critico: 1, revisar: 2, parada: 3, ok: 4 }
  const META = {
    'sin-gps': { t: 'Sin GPS', c: '#f87171', bg: 'rgba(239,68,68,.14)', d: 'entrega pero el GPS nunca reportó' },
    critico:   { t: 'Crítico',  c: '#f87171', bg: 'rgba(239,68,68,.10)', d: '3 o más días entregando sin señal' },
    revisar:   { t: 'Revisar',  c: '#fbbf24', bg: 'rgba(245,158,11,.10)', d: '1 o 2 días entregando sin señal' },
    parada:    { t: 'Sin actividad', c: '#8b949e', bg: 'rgba(139,148,158,.08)', d: 'sin entregas en el período' },
    ok:        { t: 'OK', c: '#4ade80', bg: 'rgba(34,197,94,.08)', d: 'GPS reportando normal' }
  }
  const ETIQ = {
    ok: (x) => x.recuperado ? 'Recuperado' : 'OK'
  }
  const cuenta = {}
  rtxGpsData.forEach(x => { cuenta[x.estado] = (cuenta[x.estado] || 0) + 1 })
  const conProblema = (cuenta['sin-gps'] || 0) + (cuenta.critico || 0) + (cuenta.revisar || 0)

  if (chips) chips.innerHTML =
    `<button class="rtx-chip${rtxGpsFiltro === 'problema' ? ' on' : ''}" onclick="rtxGpsSetFiltro('problema')">A revisar ${conProblema}</button>
     <button class="rtx-chip${rtxGpsFiltro === 'todas' ? ' on' : ''}" onclick="rtxGpsSetFiltro('todas')">Toda la flota ${rtxGpsData.length}</button>`

  const lista = rtxGpsData
    .filter(x => rtxGpsFiltro === 'todas' || ['sin-gps', 'critico', 'revisar'].includes(x.estado))
    .sort((a, b) => (ORDEN[a.estado] - ORDEN[b.estado]) || (b.dias_caido - a.dias_caido)
                 || ((b.dias_sin_lectura || 0) - (a.dias_sin_lectura || 0)))

  const resumen = Object.keys(META).filter(k => cuenta[k]).map(k =>
    `<div class="rtx-stat" style="border-color:${META[k].c}44;background:${META[k].bg}">
       <div class="rtx-stat-n" style="color:${META[k].c}">${cuenta[k]}</div>
       <div class="rtx-stat-l">${META[k].t}</div></div>`).join('')

  const filas = lista.map(x => {
    const m = META[x.estado]
    const ult = x.ult_real
      ? `${x.ult_real} <span style="color:var(--text3,#6e7681)">(hace ${x.dias_sin_lectura} d)</span>`
      : '<span style="color:var(--red-fg,#f87171)">nunca</span>'
    return `<tr style="border-bottom:1px solid var(--border)">
      <td style="padding:9px 8px;font-family:var(--mono);font-weight:600;color:var(--gold)">${x.unidad}</td>
      <td style="padding:9px 8px;font-size:12.5px">${x.nombre}${x.activo ? '' : ' <span style="color:var(--text3,#6e7681);font-size:11px">(inactivo)</span>'}</td>
      <td style="padding:9px 8px;font-size:12px">${ult}</td>
      <td style="padding:9px 8px;text-align:center;font-family:var(--mono)">${
        x.recuperado
          ? `<span title="ya se recuperó" style="color:var(--green-fg,#4ade80)">${x.dias_caido} ✓</span>`
          : (x.dias_caido || '—')}</td>
      <td style="padding:9px 8px;text-align:center;font-family:var(--mono)">${x.entregas}</td>
      <td style="padding:9px 8px"><span style="display:inline-block;padding:2px 9px;border-radius:20px;font-size:11px;font-weight:600;color:${tcol(m.c,'fg')};background:${tcol(m.bg,'bg')};border:1px solid ${m.c}55">${
        (ETIQ[x.estado] ? ETIQ[x.estado](x) : m.t)}</span></td>
    </tr>`
  }).join('')

  body.innerHTML = `
    <div class="rtx-stats" style="margin-bottom:12px">${resumen}</div>
    ${lista.length ? `<div style="overflow-x:auto"><table style="width:100%;border-collapse:collapse;min-width:640px">
      <thead><tr style="border-bottom:1px solid var(--border2,#3a4452)">
        <th style="text-align:left;padding:8px;font-size:11px;color:var(--text2);text-transform:uppercase;letter-spacing:.5px">Unidad</th>
        <th style="text-align:left;padding:8px;font-size:11px;color:var(--text2);text-transform:uppercase;letter-spacing:.5px">Motorista</th>
        <th style="text-align:left;padding:8px;font-size:11px;color:var(--text2);text-transform:uppercase;letter-spacing:.5px">Última lectura real</th>
        <th style="padding:8px;font-size:11px;color:var(--text2);text-transform:uppercase;letter-spacing:.5px">Días caído</th>
        <th style="padding:8px;font-size:11px;color:var(--text2);text-transform:uppercase;letter-spacing:.5px">Entregas</th>
        <th style="text-align:left;padding:8px;font-size:11px;color:var(--text2);text-transform:uppercase;letter-spacing:.5px">Estado</th>
      </tr></thead><tbody>${filas}</tbody></table></div>`
      : '<div class="rtx-empty">Ninguna unidad con problemas de GPS en este período.</div>'}
    <div style="margin-top:12px;font-size:11.5px;color:var(--text2);line-height:1.6">
      <b>Sin GPS</b>: ${META['sin-gps'].d} · <b>Crítico</b>: ${META.critico.d} · <b>Revisar</b>: ${META.revisar.d}<br>
      <b>Sin actividad</b>: ${META.parada.d} — normalmente unidades en taller, no requieren revisar el GPS.<br>
      <b>Recuperado</b>: tuvo días caídos pero ya volvió a reportar; sale de la lista de revisar.
    </div>`
}