// ══════════════════════════════════════════════
// ── MÓDULO RRHH · js/rrhh.js
// ── Expediente de empleados, planilla quincenal, préstamos
// ══════════════════════════════════════════════
;(function(){
"use strict";

const getSb = () => window._sb
const fmt = (v) => (v || 0).toLocaleString('es-HN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

// ── STATE ──
let allEmpleados = []
let filteredEmpleados = []
let editingEmpleadoId = null
let currentPlanilla = null       // planilla header
let currentDetalle = []          // detalle rows
let currentSeccionFilter = ''    // filtro de sección activo (pestaña)
let currentNombreFilter = ''     // filtro de búsqueda por nombre (mayúsculas)
let editingDetalleIdx = null     // index in currentDetalle being edited
let editingDetalleSnapshot = null // valores mostrados al abrir el modal (para detectar qué cambió)
let allPrestamosEmp = []
let editandoPrestamoId = null   // id del préstamo en edición (null = creando uno nuevo)

// ── Configuración de cuentas contables por sección ──
const CUENTAS_SECCION = {
  'GO Taller': {
    sueldos: '610101-001', he: '610101-002', vacaciones: '610101-005',
    bonificaciones: '610101-007', incapacidades: '610101-036',
    otros: '610101-037', ihss_laboral: '210303-001', ihss_patronal_gasto: '610101-009',
    ihss_patronal_cxp: '210303-002', imp_vecinal: '210301-001', trucha: '210404-001',
    chequera: '110103-001'
  },
  'GV Taller': {
    sueldos: '610102-001', he: '610102-002', vacaciones: '610102-005',
    bonificaciones: '610102-007', incapacidades: '610102-039',
    otros: '610102-040', ihss_laboral: '210303-001', ihss_patronal_gasto: '610102-009',
    ihss_patronal_cxp: '210303-002', imp_vecinal: '210301-001', trucha: '210404-001',
    chequera: '110103-001'
  },
  'GA Taller': {
    sueldos: '610103-001', he: '610103-002', vacaciones: '610103-005',
    bonificaciones: '610103-031', incapacidades: '610103-029',
    otros: '610103-030', ihss_laboral: '210303-001', ihss_patronal_gasto: '610103-009',
    ihss_patronal_cxp: '210303-002', imp_vecinal: '210301-001', trucha: '210404-001',
    chequera: '110103-001'
  },
  'GO Yonker': {
    sueldos: '610101-001', he: '610101-002', vacaciones: '610101-005',
    bonificaciones: '610101-007', incapacidades: '610101-036',
    otros: '610101-037', ihss_laboral: '210303-001', ihss_patronal_gasto: '610101-009',
    ihss_patronal_cxp: '210303-002', imp_vecinal: '210301-002', trucha: '410305-002',
    chequera: '110103-001'
  },
  'GV Yonker': {
    sueldos: '610102-001', he: '610102-002', vacaciones: '610102-005',
    bonificaciones: '610102-007', incapacidades: '610102-039',
    otros: '610102-040', ihss_laboral: '210303-001', ihss_patronal_gasto: '610102-009',
    ihss_patronal_cxp: '210303-002', imp_vecinal: '210301-002', trucha: '410305-002',
    chequera: '110103-001'
  },
  'GA Yonker': {
    sueldos: '610103-001', he: '610103-002', vacaciones: '610103-005',
    bonificaciones: '610103-031', incapacidades: '610103-029',
    otros: '610103-030', ihss_laboral: '210303-001', ihss_patronal_gasto: '610103-009',
    ihss_patronal_cxp: '210303-002', imp_vecinal: '210301-002', trucha: '410305-002',
    chequera: '110103-001'
  }
}

// ── PROVISIONES LABORALES (partida quincenal junto a la planilla) ──
// Porcentajes estándar Honduras: 13vo y 14vo = 1 mes/año (8.3333%);
// cesantía = 1 mes/año (8.3333%); vacaciones según antigüedad (días/360).
// Los socios (es_socio) NO acumulan provisiones.
// ⚠ CUENTAS PROPUESTAS: confírmalas o ajústalas aquí; si alguna no existe
// en el catálogo, la aprobación lo dirá con el código exacto faltante.
const PROVISIONES_CFG = {
  activo: true,
  pct_aguinaldo: 8.3333,
  pct_catorceavo: 8.3333,
  pct_cesantia: 8.3333,
  vacaciones_modo: 'antiguedad',   // 'antiguedad' (por fecha_ingreso) | 'fijo'
  pct_vacaciones_fijo: 5.5556,     // 20 días/360 — usado solo si modo='fijo' o falta fecha_ingreso
  // Gasto por CONCEPTO (cuentas existentes; mismas que la partida manual):
  cuentas_gasto: {
    aguinaldo: '610102-003',    // DECIMO TERCER MES
    catorceavo: '610102-004',   // DECIMO CUARTO MES
    vacaciones: '610102-005',   // VACACIONES
    cesantia: '610102-006'      // PRESTACIONES LABORALES
  },
  // Pasivo (grupo existente 210601 PROVISIONES LABORALES):
  cuentas_pasivo: {
    aguinaldo: '210601-002',    // DECIMO TERCER MES TECNIMAX
    catorceavo: '210601-001',   // DECIMO CUARTO MES TECNIMAX
    vacaciones: '210601-004',   // VACACIONES TECNIMAX
    cesantia: '210601-005'      // PRESTACIONES LABORES (PREAVISO, CESANTIA Y AUXILIO)
  }
}

// ── PLANILLA CONFIDENCIAL ──
// Empleados con planilla_confidencial=true salen de la planilla general e IHSS.
// Solo super_admin y contador ven la pestaña, los empleados y sus datos (RLS).
const CONF_CFG = {
  gasto_sueldos: '610103-001',   // SUELDOS GA (cargo, con centro por empleado)
  chequera: '110103-001',
  imp_vecinal: { TECNIMAX: '210301-001', YONKER: '210301-002' },
  trucha: { TECNIMAX: '210404-001', YONKER: '410305-002' }
}
let planillaModoConf = false

function _puedeVerConfidencial() {
  return ['super_admin', 'contador'].includes(window._currentProfile?.()?.rol)
}

// Candado: ¿esta quincena ya tiene su partida de planilla? Si existe (y no está
// anulada), la quincena YA SE PAGÓ: generar o regenerar crearía un detalle que no es
// lo que se pagó y, al aprobarlo, repetiría vacaciones y abonos a préstamos.
// Pasó el 17/08 con 2026-08-Q1. Devuelve el número de partida o null.
async function _partidaPlanillaExistente(periodo, esConf) {
  const desc = esConf ? `PLANILLA CONFIDENCIAL ${periodo}` : `PLANILLA ${periodo}`
  const { data, error } = await getSb().from('partidas_contables')
    .select('numero_partida, estado').ilike('descripcion', `${desc}%`).neq('estado', 'anulada').limit(1)
  if (error) { console.warn('candado partida planilla:', error.message); return null }
  return data?.[0]?.numero_partida ?? null
}
function _avisoQuincenaPagada(periodo, numero, accion) {
  alert(`No se puede ${accion}: la quincena ${periodo} ya tiene su partida de planilla (#${numero}), o sea que ya se pagó.\n\n` +
    'Hacerlo crearía un detalle distinto de lo que se pagó y, al aprobarlo, se repetirían vacaciones y abonos a préstamos.\n\n' +
    'Si de verdad hay que corregir esa quincena, primero hay que anular o revertir la partida.')
}

// Nota: _partidosOcultos() se eliminó al resolver el problema de raíz. Contaba los
// empleados de salario partido ocultos para BLOQUEAR la generación de la planilla
// general. Ahora el roster llega completo desde planilla_roster_general(), con el
// sueldo confidencial recortado, así que no hay a quién bloquear. La función
// planilla_partidos_ocultos() de la base quedó sin uso.

function ensurePlanillaTabs() {
  if (!_puedeVerConfidencial()) return
  if (document.getElementById('pl-tabs-conf')) return
  const ref = document.getElementById('pl-anio')
  const host = ref?.parentElement?.parentElement || ref?.parentElement
  if (!host || !host.parentNode) return
  const bar = document.createElement('div')
  bar.id = 'pl-tabs-conf'
  bar.style.cssText = 'display:flex;gap:8px;align-items:center;margin:0 0 12px'
  bar.innerHTML = `
    <button id="pl-tab-gen" class="btn" onclick="setModoPlanillaConf(false)">Planilla general</button>
    <button id="pl-tab-conf" class="btn btn-ghost" onclick="setModoPlanillaConf(true)"><svg class=ico aria-hidden=true><use href=#i-lock></use></svg> Confidencial</button>
    <span id="pl-conf-aviso" style="display:none;font-size:12px;color:var(--gold)">Modo confidencial — visible solo para super_admin y contador</span>`
  host.parentNode.insertBefore(bar, host)
}

window.setModoPlanillaConf = (conf) => {
  if (conf && !_puedeVerConfidencial()) return
  planillaModoConf = !!conf
  const bGen = document.getElementById('pl-tab-gen'), bConf = document.getElementById('pl-tab-conf')
  if (bGen && bConf) {
    bGen.className = conf ? 'btn btn-ghost' : 'btn'
    bConf.className = conf ? 'btn' : 'btn btn-ghost'
  }
  const aviso = document.getElementById('pl-conf-aviso')
  if (aviso) aviso.style.display = conf ? '' : 'none'
  document.getElementById('pl-existing')?.classList.add('hidden')
  window.toast?.(conf ? 'Modo CONFIDENCIAL: presioná Generar para cargar esa planilla' : 'Modo planilla general', 'info')
}

// Días de vacaciones por años de antigüedad (Código de Trabajo, Art. 346)
function _diasVacPorAntiguedad(fechaIngreso, fechaRef) {
  if (!fechaIngreso) return 20  // sin fecha: provisión conservadora (tope)
  const anios = Math.floor((new Date(fechaRef) - new Date(fechaIngreso + 'T12:00:00')) / (365.25 * 24 * 3600 * 1000))
  if (anios >= 4) return 20
  if (anios === 3) return 15
  if (anios === 2) return 12
  return 10
}

// IHSS constants (Honduras 2026)
const IHSS_TECHO_MENSUAL = 11903.16  // default, overridden by config_planilla
const IHSS_PCT_LABORAL = 0.025       // default 2.5%
const IHSS_PCT_PATRONAL = 0.05       // default ~5%

function getIHSSConfig() {
  // Try to get from config_planilla (loaded by asistencia module)
  const cfg = window._configPlanilla || {}
  return {
    techo: cfg.ihss_techo_mensual || IHSS_TECHO_MENSUAL,
    pctLaboral: cfg.ihss_pct_laboral || IHSS_PCT_LABORAL,
    pctPatronal: cfg.ihss_pct_patronal || IHSS_PCT_PATRONAL
  }
}

// ── RAP y FOVIIF (comunicado RAP 12/05/2026, Decreto 47-2024) ──
//  · Fondo de Reserva Laboral: 4 % PATRONAL del salario, con techo de 3 salarios
//    mínimos (L 57,896.16 en 2026).
//  · FOVIIF (vivienda): 1.5 % patronal + 1.5 % del trabajador sobre lo que el
//    salario ordinario pase del piso IHSS-IVM (L 11,903.13).
//  Base: sueldo MENSUAL completo (como el IHSS); cada quincena lleva la mitad.
//  Solo planilla general, no socios ni confidencial. Se aplica a planillas que
//  empiezan desde RAP_VIGENTE_DESDE: las anteriores no cambian al regenerarlas.
//  Los valores se pueden cambiar en config_planilla (claves rap_*/foviif_*).
const RAP_VIGENTE_DESDE = '2026-10-01'
function getRAPConfig() {
  const cfg = window._configPlanilla || {}
  const pct = (v, def) => (v > 0 ? (v > 1 ? v / 100 : v) : def)   // acepta 4 o 0.04; 0/vacío = valor por defecto
  return {
    rapPct: pct(cfg.rap_pct_patronal, 0.04),
    rapTecho: cfg.rap_techo_mensual || 57896.16,
    foviifPiso: cfg.foviif_piso_mensual || 11903.13,
    foviifPctPatronal: pct(cfg.foviif_pct_patronal, 0.015),
    foviifPctLaboral: pct(cfg.foviif_pct_laboral, 0.015),
  }
}
const _rapVigente = () => String(currentPlanilla?.fecha_inicio || '').slice(0, 10) >= RAP_VIGENTE_DESDE

// Cuentas del RAP/FOVIIF: gasto por sección (mismo prefijo que sus sueldos: GO 610101,
// GV 610102, GA 610103) y por pagar junto al IHSS. Crearlas con sql/rap_foviif.sql.
// OJO con los sufijos: 041 y 042 NO se pueden usar, ya están ocupados por cuentas de
// otro uso (610101-041 remodelación Yonker, 610101-042 canon IHTT, 610102-041
// mantenimiento de vehículos, esta última con movimientos). Se usan 044 y 045, que
// estaban libres en las tres secciones. Si cambiás estos códigos, cambialos también
// en sql/rap_foviif.sql.
for (const C of Object.values(CUENTAS_SECCION)) {
  const pre = String(C.sueldos).slice(0, 6)
  C.rap_gasto = `${pre}-044`
  C.foviif_gasto = `${pre}-045`
  C.rap_cxp = '210303-003'
  C.foviif_cxp = '210303-004'
}

// ══════════════════════════════════════════════
// ═══  ARCHIVO MENSUAL DEL RAP  ═══
// ══════════════════════════════════════════════
// Lo que se sube a empresas.rap.hn, una línea por afiliado:
//   identidad,apellidos,nombres,patronal,local,0,0,0,0,sueldo,mm/aaaa
//
// La identidad va sin guiones y SIN el cero inicial (0705-1991-00015 queda
// 705199100015): así la emite el portal y así la acepta de vuelta.
//
// Quién entra: activos, que no sean socios, con cotiza_rap. El sueldo es el
// sueldo_rap de la ficha si está definido, y si no el sueldo_mensual.
//
// El padrón sale de planilla_roster_general(), igual que la planilla: el RLS
// oculta a los de salario partido de quien no es super_admin ni contador, y si
// se leyera la tabla directo esas personas quedarían fuera del archivo sin que
// nadie se entere. La función los devuelve con el sueldo visible, que es
// justamente el que se le reporta al RAP.
const RAP_PATRONAL = '10120121010'
const RAP_LOCAL = '1'
const RAP_EMPRESA = '3455304'
const RAP_NOMBRE_EMPRESA = 'TECNIMAX'

// 0705-1991-00015 → 705199100015
const _rapIdent = (s) => String(s || '').replace(/[^0-9]/g, '').replace(/^0+/, '')

window.generarArchivoRAP = async () => {
  const anio = document.getElementById('pl-anio')?.value
  const mes = String(document.getElementById('pl-mes')?.value || '').padStart(2, '0')
  if (!anio || mes === '00') { window.toast?.('Elegí el mes y el año', 'error'); return }

  const { data: roster, error } = await getSb().rpc('planilla_roster_general')
  if (error) { window.toast?.('No se pudo cargar el personal: ' + error.message, 'error'); return }

  const candidatos = (roster || []).filter(e => e.activo && !e.es_socio && e.cotiza_rap !== false)
  if (!candidatos.length) { window.toast?.('Nadie quedó para reportar al RAP', 'error'); return }

  // Nadie entra a medias: si le falta la identidad o el nombre partido, se avisa
  // y no se genera. Un archivo con una línea mal armada lo rechaza el portal
  // entero, y peor es que lo acepte con el dato equivocado.
  const incompletos = candidatos.filter(e => !_rapIdent(e.identidad) || !e.apellidos || !e.nombres)
  const listos = candidatos.filter(e => !incompletos.includes(e))
  const sueldoDe = e => (e.sueldo_rap != null ? parseFloat(e.sueldo_rap) : parseFloat(e.sueldo_mensual)) || 0
  const total = listos.reduce((a, e) => a + sueldoDe(e), 0)

  const filas = listos
    .slice().sort((a, b) => String(a.nombre).localeCompare(String(b.nombre), 'es'))
    .map(e => [_rapIdent(e.identidad), String(e.apellidos).toUpperCase(), String(e.nombres).toUpperCase(),
      RAP_PATRONAL, RAP_LOCAL, 0, 0, 0, 0, sueldoDe(e).toFixed(2), mes + '/' + anio].join(','))

  const archivo = `${RAP_EMPRESA}-${RAP_LOCAL}-${mes}-${anio}${RAP_NOMBRE_EMPRESA}.txt`
  const fmt = n => n.toLocaleString('es-HN', { minimumFractionDigits: 2 })

  const aviso = incompletos.length
    ? `<div style="background:var(--red-soft,#3a1d1d);border-left:4px solid var(--red,#b4472f);border-radius:0 8px 8px 0;padding:10px 14px;margin:10px 0;font-size:13px">
         <b>${incompletos.length} persona(s) no se pueden incluir</b> — les falta identidad, apellidos o nombres en la ficha:
         <div style="margin-top:6px;color:var(--text2)">${incompletos.map(e => e.nombre).join(' · ')}</div>
       </div>`
    : ''

  const cuerpo = `
    ${aviso}
    <div style="font-size:13px;color:var(--text2);margin-bottom:10px">
      Archivo <b style="font-family:var(--mono)">${archivo}</b> · <b>${listos.length}</b> afiliados · masa salarial <b>L. ${fmt(total)}</b>
    </div>
    <div style="max-height:46vh;overflow:auto;border:1px solid var(--border);border-radius:8px">
      <table style="width:100%;font-size:12px">
        <thead><tr><th>Identidad</th><th>Apellidos</th><th>Nombres</th><th style="text-align:right">Sueldo</th></tr></thead>
        <tbody>${listos.map(e => `<tr>
          <td style="font-family:var(--mono)">${_rapIdent(e.identidad)}</td>
          <td>${String(e.apellidos).toUpperCase()}</td>
          <td>${String(e.nombres).toUpperCase()}</td>
          <td style="text-align:right;font-family:var(--mono)">${fmt(sueldoDe(e))}${e.sueldo_rap != null ? ' <span title="sueldo propio del RAP" style="color:var(--amber)">*</span>' : ''}</td>
        </tr>`).join('')}</tbody>
      </table>
    </div>`

  _rapMostrarPrevia(cuerpo, filas.join('\r\n') + '\r\n', archivo, listos.length)
}

// ═══  APORTES RAP POR EMPLEADO  ═══
// Lo que la empresa calculó en planilla para cada empleado: RAP Reserva Laboral (4%),
// FOVIIF patronal y FOVIIF laboral, por quincena y acumulado. Sale de detalle_planilla;
// lo acreditado de verdad lo muestra el estado de cuenta del RAP.
let _rapAportes = null   // { filas, desde, hasta, borradores, filtro, abiertos:Set }

window.consultarAportesRAP = async () => {
  const hoy = new Date().toISOString().slice(0, 7)
  _rapAportes = { filas: [], desde: '2026-09', hasta: hoy, borradores: false, filtro: '', abiertos: new Set() }
  document.getElementById('modal-rap-aportes')?.remove()
  const ov = document.createElement('div')
  ov.id = 'modal-rap-aportes'
  ov.className = 'modal-backdrop open'
  ov.innerHTML = `
    <div class="modal" style="width:min(900px,96vw);max-height:90vh;display:flex;flex-direction:column">
      <div class="modal-header"><h3>Aportes RAP por empleado</h3><button class="modal-close" onclick="document.getElementById('modal-rap-aportes').remove()">✕</button></div>
      <div style="display:flex;gap:10px;align-items:end;flex-wrap:wrap;padding:0 4px 10px">
        <div class="fld" style="margin:0"><label>Desde</label><input type="month" id="rapa-desde" value="${_rapAportes.desde}"></div>
        <div class="fld" style="margin:0"><label>Hasta</label><input type="month" id="rapa-hasta" value="${_rapAportes.hasta}"></div>
        <label style="display:flex;gap:6px;align-items:center;font-size:12px;margin-bottom:8px"><input type="checkbox" id="rapa-borr" style="width:auto"> Incluir planillas en borrador</label>
        <button class="btn btn-gold" onclick="_rapAportesCargar()">Consultar</button>
        <input id="rapa-filtro" placeholder="🔍 Filtrar empleado…" oninput="_rapAportesFiltrar(this.value)" style="margin-left:auto;width:220px">
      </div>
      <div class="modal-body" id="rapa-cuerpo" style="flex:1;min-height:0;overflow:auto"></div>
      <div class="modal-actions">
        <div style="margin-right:auto;font-size:12px;color:var(--text3)">Estados de cuenta del RAP: <a href="mailto:${RAP_CORREO_EMPRESAS}" style="color:var(--blue);font-weight:600">${RAP_CORREO_EMPRESAS}</a>
          <button class="btn btn-ghost" style="padding:1px 7px;font-size:11px;margin-left:4px" title="Copiar el correo" onclick="navigator.clipboard?.writeText('${RAP_CORREO_EMPRESAS}').then(() => window.toast?.('Correo copiado', 'success'))">Copiar</button></div>
        <button class="btn btn-ghost" onclick="document.getElementById('modal-rap-aportes').remove()">Cerrar</button>
        <button class="btn btn-ghost" onclick="notaRapEstadoCuenta()">✉ Pedir estado de cuenta</button>
        <button class="btn btn-ghost" onclick="_rapAportesExcel()"><svg class=ico aria-hidden=true><use href=#i-download></use></svg> Excel</button>
      </div>
    </div>`
  document.body.appendChild(ov)
  await window._rapAportesCargar()
}

window._rapAportesCargar = async () => {
  const st = _rapAportes
  st.desde = document.getElementById('rapa-desde').value || st.desde
  st.hasta = document.getElementById('rapa-hasta').value || st.hasta
  st.borradores = document.getElementById('rapa-borr').checked
  const cuerpo = document.getElementById('rapa-cuerpo')
  cuerpo.innerHTML = '<div style="padding:24px;text-align:center;color:var(--text3)">Cargando…</div>'
  const [ay, am] = st.hasta.split('-').map(Number)
  const finMes = new Date(ay, am, 0).getDate()
  const filas = []
  for (let desde = 0; ; desde += 1000) {
    let q = getSb().from('detalle_planilla')
      .select('empleado_id, rap_patronal, foviif_patronal, foviif_laboral, planilla:planillas!inner(periodo, fecha_inicio, estado, es_confidencial)')
      .gte('planilla.fecha_inicio', st.desde + '-01').lte('planilla.fecha_inicio', `${st.hasta}-${String(finMes).padStart(2, '0')}`)
      .order('id').range(desde, desde + 999)
    if (!st.borradores) q = q.eq('planilla.estado', 'aprobada')
    if (!_puedeVerConfidencial()) q = q.eq('planilla.es_confidencial', false)
    const { data, error } = await q
    if (error) { cuerpo.innerHTML = `<div style="padding:20px;color:var(--red)">${error.message}</div>`; return }
    filas.push(...(data || []))
    if (!data || data.length < 1000) break
  }
  const { data: emps } = await getSb().from('empleados').select('id, nombre, identidad, activo')
  const nom = Object.fromEntries((emps || []).map(e => [e.id, e]))
  const por = {}
  for (const d of filas) {
    const rap = +d.rap_patronal || 0, fp = +d.foviif_patronal || 0, fl = +d.foviif_laboral || 0
    if (!rap && !fp && !fl) continue
    const e = nom[d.empleado_id] || { nombre: '(empleado borrado)', identidad: '' }
    const p = por[d.empleado_id] || (por[d.empleado_id] = { id: d.empleado_id, nombre: e.nombre, identidad: e.identidad || '', activo: e.activo !== false, rap: 0, fp: 0, fl: 0, quincenas: [] })
    p.rap += rap; p.fp += fp; p.fl += fl
    p.quincenas.push({ periodo: d.planilla.periodo + (d.planilla.es_confidencial ? ' (conf.)' : ''), estado: d.planilla.estado, rap, fp, fl })
  }
  // Lo que el RAP tiene registrado: planillas mensuales presentadas (rap_planillas,
  // que se cargan con el botón "Cargar planilla del RAP"; antes de noviembre 2026 se
  // llenaban con un SQL por mes). Si la tabla no existe o el rol no la ve, no hay nada.
  const { data: pres } = await getSb().from('rap_planilla_detalle')
    .select('empleado_id, identidad, nombre, rl, feo, fio, planilla:rap_planillas!inner(periodo, estado)')
    .gte('planilla.periodo', st.desde).lte('planilla.periodo', st.hasta)
  for (const d of (pres || [])) {
    const k = d.empleado_id || 'rap:' + d.identidad
    const e = nom[d.empleado_id] || { nombre: d.nombre, identidad: d.identidad }
    const p = por[k] || (por[k] = { id: k, nombre: e.nombre, identidad: e.identidad || d.identidad, activo: e.activo !== false, rap: 0, fp: 0, fl: 0, quincenas: [] })
    p.presentado = (p.presentado || 0) + (+d.rl || 0) + (+d.feo || 0) + (+d.fio || 0)
    ;(p.meses = p.meses || []).push({ periodo: d.planilla.periodo, rl: +d.rl || 0, feo: +d.feo || 0, fio: +d.fio || 0 })
  }
  st.filas = Object.values(por).sort((a, b) => String(a.nombre).localeCompare(String(b.nombre)))
  st.filas.forEach(p => { p.quincenas.sort((a, b) => a.periodo.localeCompare(b.periodo)); (p.meses || []).sort((a, b) => a.periodo.localeCompare(b.periodo)) })
  _rapAportesRender()
}

// El módulo va dentro de una función: el oninput no ve _rapAportes, solo lo que cuelga de window
window._rapAportesFiltrar = (q) => {
  _rapAportes.filtro = q
  window._rapAportesRender()
}

window._rapAportesToggle = (id) => {
  const ab = _rapAportes.abiertos
  ab.has(id) ? ab.delete(id) : ab.add(id)
  _rapAportesRender()
}

function _rapAportesVisibles () {
  const t = String(_rapAportes.filtro || '').trim().toUpperCase()
  return _rapAportes.filas.filter(p => !t || `${p.nombre} ${p.identidad}`.toUpperCase().includes(t))
}

// Acumulado por empleado: el mes que ya tiene planilla presentada al RAP cuenta con lo
// presentado; los demás meses, con lo calculado en las quincenas de Contamax. Así se
// suman septiembre (presentado, sin cálculo) y octubre (calculado) sin contar dos veces.
function _rapAcumulado (p) {
  const presentados = new Set((p.meses || []).map(m => m.periodo))
  const a = { rap: 0, fp: 0, fl: 0 }
  for (const q of p.quincenas) if (!presentados.has(q.periodo.slice(0, 7))) { a.rap += q.rap; a.fp += q.fp; a.fl += q.fl }
  for (const m of (p.meses || [])) { a.rap += m.rl; a.fp += m.feo; a.fl += m.fio }
  return a
}

window._rapAportesRender = () => {
  const st = _rapAportes
  const vis = _rapAportesVisibles()
  const tot = vis.reduce((a, p) => { const x = _rapAcumulado(p); return { rap: a.rap + x.rap, fp: a.fp + x.fp, fl: a.fl + x.fl, pres: a.pres + (p.presentado || 0) } }, { rap: 0, fp: 0, fl: 0, pres: 0 })
  const num = (v) => `<td style="text-align:right;font-family:var(--mono)">${fmt(v)}</td>`
  const filas = vis.map(p => {
    const abierto = st.abiertos.has(p.id)
    const ac = _rapAcumulado(p)
    const presentados = new Set((p.meses || []).map(m => m.periodo))
    const det = abierto ? p.quincenas.map(q => `<tr style="font-size:12px;color:var(--text2)${presentados.has(q.periodo.slice(0, 7)) ? ';opacity:.5' : ''}">
        <td style="padding-left:26px">${q.periodo}${q.estado !== 'aprobada' ? ' <span style="color:var(--amber)">· ' + q.estado + '</span>' : ''}${presentados.has(q.periodo.slice(0, 7)) ? ' · <span title="Ese mes cuenta con lo presentado al RAP">no suma</span>' : ''}</td><td></td>
        ${num(q.rap)}${num(q.fp)}${num(q.fl)}${num(q.rap + q.fp + q.fl)}<td></td><td></td></tr>`).join('') +
      (p.meses || []).map(m => `<tr style="font-size:12px;color:var(--blue)">
        <td style="padding-left:26px">RAP ${m.periodo} · presentada</td><td></td>
        ${num(m.rl)}${num(m.feo)}${num(m.fio)}${num(m.rl + m.feo + m.fio)}${num(m.rl + m.feo + m.fio)}<td></td></tr>`).join('') : ''
    return `<tr style="cursor:pointer" onclick="_rapAportesToggle('${p.id}')">
        <td>${abierto ? '▾' : '▸'} ${p.nombre}${p.activo ? '' : ' <span style="color:var(--text3);font-size:11px">(inactivo)</span>'}</td>
        <td style="text-align:center">${p.quincenas.length}</td>
        ${num(ac.rap)}${num(ac.fp)}${num(ac.fl)}<td style="text-align:right;font-family:var(--mono);font-weight:600">${fmt(ac.rap + ac.fp + ac.fl)}</td>
        <td style="text-align:right;font-family:var(--mono);color:var(--blue)">${p.presentado ? fmt(p.presentado) : '—'}</td>
        <td><button class="btn btn-ghost" style="padding:2px 8px;font-size:11px" title="Pedir su estado de cuenta al RAP" onclick="event.stopPropagation();notaRapEstadoCuenta('${p.id}')">✉</button></td></tr>${det}`
  }).join('')
  document.getElementById('rapa-cuerpo').innerHTML = !st.filas.length
    ? `<div style="padding:24px;text-align:center;color:var(--text3)">No hay aportes en ese rango${st.borradores ? '' : ' (solo planillas aprobadas)'}. El RAP se calcula en planilla desde ${RAP_VIGENTE_DESDE}.</div>`
    : `<table>
        <thead><tr><th>Empleado</th><th style="text-align:center">Quincenas</th><th style="text-align:right">RAP 4%</th><th style="text-align:right">FOVIIF patronal</th><th style="text-align:right">FOVIIF laboral</th><th style="text-align:right">Total</th><th style="text-align:right" title="Total de las planillas mensuales presentadas y aprobadas en empresas.rap.hn (RL + FOVIIF empresarial + individual)">Presentado al RAP</th><th></th></tr></thead>
        <tbody>${filas}</tbody>
        <tfoot><tr style="font-weight:700;border-top:2px solid var(--border)"><td>${vis.length} empleado(s)</td><td></td>${num(tot.rap)}${num(tot.fp)}${num(tot.fl)}${num(tot.rap + tot.fp + tot.fl)}${num(tot.pres)}<td></td></tr></tfoot>
      </table>
      <div style="font-size:11px;color:var(--text3);margin-top:8px">Los totales suman cada mes una sola vez: si el mes tiene planilla presentada al RAP cuenta lo presentado; si no, lo calculado en las quincenas de Contamax (${st.borradores ? 'aprobadas y en borrador' : 'solo aprobadas'}), que calculan el RAP desde ${RAP_VIGENTE_DESDE}. Presentado al RAP: las planillas mensuales aprobadas en empresas.rap.hn (en azul al abrir un nombre: RL, FOVIIF empresarial e individual). El FOVIIF laboral se le descuenta al empleado.</div>`
}

window._rapAportesExcel = () => {
  const vis = _rapAportesVisibles()
  if (!vis.length) { window.toast?.('No hay datos para exportar', 'info'); return }
  const r2 = (v) => Math.round(v * 100) / 100
  const resumen = vis.map(p => { const a = _rapAcumulado(p); return { Empleado: p.nombre, Identidad: p.identidad, Quincenas: p.quincenas.length, 'RAP 4%': r2(a.rap), 'FOVIIF patronal': r2(a.fp), 'FOVIIF laboral': r2(a.fl), Total: r2(a.rap + a.fp + a.fl), 'Presentado al RAP': r2(p.presentado || 0) } })
  const detalle = vis.flatMap(p => p.quincenas.map(q => ({ Empleado: p.nombre, Identidad: p.identidad, Quincena: q.periodo, Estado: q.estado, 'RAP 4%': r2(q.rap), 'FOVIIF patronal': r2(q.fp), 'FOVIIF laboral': r2(q.fl), Total: r2(q.rap + q.fp + q.fl) })))
  const rap = vis.flatMap(p => (p.meses || []).map(m => ({ Empleado: p.nombre, Identidad: p.identidad, Mes: m.periodo, RL: r2(m.rl), 'FOVIIF empresarial': r2(m.feo), 'FOVIIF individual': r2(m.fio), Total: r2(m.rl + m.feo + m.fio) })))
  const wb = window.XLSX.utils.book_new()
  window.XLSX.utils.book_append_sheet(wb, window.XLSX.utils.json_to_sheet(resumen), 'Por empleado')
  window.XLSX.utils.book_append_sheet(wb, window.XLSX.utils.json_to_sheet(detalle), 'Por quincena')
  if (rap.length) window.XLSX.utils.book_append_sheet(wb, window.XLSX.utils.json_to_sheet(rap), 'Presentado al RAP')
  window.XLSX.writeFile(wb, `Aportes_RAP_${_rapAportes.desde}_a_${_rapAportes.hasta}.xlsx`)
  window.logDescarga?.('Aportes RAP (Excel)', `${_rapAportes.desde} a ${_rapAportes.hasta}`)
}

// ═══  NOTA AL RAP: ESTADO DE CUENTA DE UN AFILIADO  ═══
// El RAP entrega el estado de cuenta de un empleado si la empresa lo pide por nota a
// rapempresas@rap.hn con su nombre e identidad. Se arma acá, editable; el correo lo
// manda el usuario desde su programa de correo (o copia el texto).
const RAP_CORREO_EMPRESAS = 'rapempresas@rap.hn'
// Número patronal tal como sale en el perfil de empresas.rap.hn (12 dígitos)
const RAP_PATRONAL_PERFIL = '101201210101'
const RAP_FIRMA = { nombre: 'Adony Fabricio Posadas Aguilar', telefono: '9609-9805', correo: 'adonyposadas@yahoo.es' }
let _rapNotaEmps = []

function _rapNotaTexto (nombre, identidad) {
  const f = new Date()
  const meses = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre']
  return `Tegucigalpa, M.D.C., ${f.getDate()} de ${meses[f.getMonth()]} de ${f.getFullYear()}

Señores
Régimen de Aportaciones Privadas (RAP)
Servicio a Empresas
Presente

Asunto: Solicitud de estado de cuenta de afiliado

Estimados señores:

Por medio de la presente, TECNIMAX S. DE R.L., número patronal ${RAP_PATRONAL_PERFIL} (empresa ${RAP_EMPRESA}, sucursal ${RAP_LOCAL}), solicita respetuosamente el estado de cuenta de aportaciones del siguiente afiliado, quien labora en nuestra empresa:

    Nombre:     ${String(nombre || '').toUpperCase()}
    Identidad:  ${identidad || ''}

Agradeceremos nos remitan a este correo el detalle de los aportes acreditados a su nombre (Reserva Laboral y Previsión / FOVIIF).

Sin otro particular, nos suscribimos.

Atentamente,


${RAP_FIRMA.nombre}
TECNIMAX S. DE R.L.
Tel. ${RAP_FIRMA.telefono} · ${RAP_FIRMA.correo}`
}

window.notaRapEstadoCuenta = async (empleadoId) => {
  if (!_rapNotaEmps.length) {
    const { data } = await getSb().from('empleados').select('id, nombre, identidad, activo, planilla_confidencial').order('nombre')
    _rapNotaEmps = (data || []).filter(e => _puedeVerConfidencial() || !e.planilla_confidencial)
  }
  const sel = _rapNotaEmps.find(e => e.id === empleadoId) || null
  document.getElementById('modal-rap-nota')?.remove()
  const ov = document.createElement('div')
  ov.id = 'modal-rap-nota'
  ov.className = 'modal-backdrop open'
  ov.style.zIndex = 1100
  const opc = _rapNotaEmps.map(e => `<option value="${e.id}" ${sel && e.id === sel.id ? 'selected' : ''}>${String(e.nombre).replace(/</g, '&lt;')}${e.activo === false ? ' (inactivo)' : ''}</option>`).join('')
  ov.innerHTML = `
    <div class="modal" style="width:min(720px,96vw);max-height:92vh;display:flex;flex-direction:column">
      <div class="modal-header"><h3>Nota al RAP · estado de cuenta</h3><button class="modal-close" onclick="document.getElementById('modal-rap-nota').remove()">✕</button></div>
      <div class="modal-body" style="flex:1;min-height:0;overflow:auto">
        <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:end;margin-bottom:10px">
          <div class="fld" style="margin:0;flex:1;min-width:240px"><label>Empleado</label>
            <select id="rapn-emp" onchange="_rapNotaCargar()"><option value="">— Elegí el empleado —</option>${opc}</select></div>
          <div class="fld" style="margin:0"><label>Identidad</label><input id="rapn-id" style="width:170px" oninput="_rapNotaCargar(true)"></div>
        </div>
        <div style="font-size:12px;color:var(--text3);margin-bottom:6px">Para: <b>${RAP_CORREO_EMPRESAS}</b> · podés editar el texto antes de enviarlo</div>
        <textarea id="rapn-texto" style="width:100%;min-height:380px;font-family:var(--mono);font-size:12px;line-height:1.45"></textarea>
      </div>
      <div class="modal-actions">
        <button class="btn btn-ghost" onclick="document.getElementById('modal-rap-nota').remove()">Cerrar</button>
        <button class="btn btn-ghost" onclick="_rapNotaCopiar()">Copiar texto</button>
        <button class="btn btn-ghost" onclick="_rapNotaImprimir()"><svg class=ico aria-hidden=true><use href=#i-printer></use></svg> Imprimir / PDF</button>
        <button class="btn btn-gold" onclick="_rapNotaCorreo()">✉ Abrir en el correo</button>
      </div>
    </div>`
  document.body.appendChild(ov)
  _rapNotaCargar()
}

// Al cambiar el empleado trae su identidad; si se corrige la identidad a mano, se respeta
window._rapNotaCargar = (soloTexto) => {
  const e = _rapNotaEmps.find(x => x.id === document.getElementById('rapn-emp').value)
  const idIn = document.getElementById('rapn-id')
  if (!soloTexto) idIn.value = e?.identidad || ''
  document.getElementById('rapn-texto').value = e ? _rapNotaTexto(e.nombre, idIn.value.trim()) : ''
  if (e && !idIn.value.trim()) window.toast?.('Este empleado no tiene identidad en su ficha: escribila antes de enviar', 'error')
}

function _rapNotaDatos () {
  const e = _rapNotaEmps.find(x => x.id === document.getElementById('rapn-emp').value)
  const texto = document.getElementById('rapn-texto').value.trim()
  if (!e || !texto) { window.toast?.('Elegí el empleado', 'error'); return null }
  if (!document.getElementById('rapn-id').value.trim()) { window.toast?.('Falta la identidad del empleado', 'error'); return null }
  return { e, texto, asunto: `Solicitud de estado de cuenta - ${String(e.nombre).toUpperCase()} - TECNIMAX S. DE R.L.` }
}

window._rapNotaCopiar = async () => {
  const d = _rapNotaDatos(); if (!d) return
  try { await navigator.clipboard.writeText(d.texto); window.toast?.('Texto copiado', 'success') }
  catch (err) { document.getElementById('rapn-texto').select(); window.toast?.('Seleccioné el texto: copialo con Ctrl+C', 'info') }
}

window._rapNotaCorreo = () => {
  const d = _rapNotaDatos(); if (!d) return
  window.location.href = `mailto:${RAP_CORREO_EMPRESAS}?subject=${encodeURIComponent(d.asunto)}&body=${encodeURIComponent(d.texto)}`
  window.logActividad?.('rap_nota_estado_cuenta', 'rrhh', `Nota al RAP: estado de cuenta de ${d.e.nombre}`, d.e.id)
}

window._rapNotaImprimir = () => {
  const d = _rapNotaDatos(); if (!d) return
  const w = window.open('', '_blank')
  if (!w) { window.toast?.('El navegador bloqueó la ventana: permití ventanas emergentes', 'error'); return }
  const esc = (t) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;')
  w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${esc(d.asunto)}</title>
    <style>body{font-family:Arial,sans-serif;font-size:12pt;line-height:1.5;margin:2.5cm;white-space:pre-wrap}</style></head>
    <body>${esc(d.texto)}</body></html>`)
  w.document.close()
  w.focus()
  w.print()
}

function _rapMostrarPrevia (html, contenido, archivo, n) {
  document.getElementById('modal-rap')?.remove()
  const ov = document.createElement('div')
  ov.id = 'modal-rap'
  ov.className = 'modal-backdrop open'
  ov.innerHTML = `
    <div class="modal" style="width:min(760px,95vw);max-height:88vh;display:flex;flex-direction:column">
      <div class="modal-header"><h3>Archivo mensual del RAP</h3><button class="modal-close" onclick="document.getElementById('modal-rap').remove()">✕</button></div>
      <div class="modal-body" style="flex:1;min-height:0;overflow:auto">${html}</div>
      <div class="modal-actions">
        <button class="btn btn-ghost" onclick="document.getElementById('modal-rap').remove()">Cerrar</button>
        <button class="btn btn-gold" id="rap-bajar" ${n ? '' : 'disabled'}>Descargar ${archivo}</button>
      </div>
    </div>`
  document.body.appendChild(ov)
  ov.querySelector('#rap-bajar').onclick = () => {
    const blob = new Blob([contenido], { type: 'text/plain;charset=utf-8' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = archivo
    window.logDescarga?.('Archivo RAP para el portal', `${archivo} · ${n} empleado(s)`)
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 2000)
    window.logActividad?.('rap_archivo', 'rrhh', `Archivo RAP ${archivo} · ${n} afiliados`)
    window.toast?.('Archivo generado · subilo a empresas.rap.hn', 'success')
  }
}

// ══════════════════════════════════════════════
// ═══  CARGAR LA PLANILLA MENSUAL DEL RAP  ═══
// ══════════════════════════════════════════════
// rap_planillas / rap_planilla_detalle guardan lo que el RAP dice que se presentó.
// Hasta octubre 2026 se llenaban con un SQL por mes, transcribiendo a mano las ~45
// filas del PDF del portal. Esto lee ese mismo PDF pegado y las guarda.
//
// No es cosmético: "Aportes RAP por empleado" usa el mes presentado EN LUGAR del
// calculado en las quincenas (ver _rapAcumulado). El mes que no se carga se cuenta
// con el cálculo propio de Contamax, que difiere del presentado aunque sea por
// centavos de redondeo (el RAP redondea el mensual; la quincena redondea la mitad
// y la suma dos veces), así que el acumulado del año queda mal y nadie lo nota.
//
// De dónde sale el texto: empresas.rap.hn → Consulta de planilla → "Detalle de
// Planilla" → seleccionar todo y copiar, o abrir el PDF y copiar. El lector no
// depende de los saltos de línea: busca identidades y toma los montos que siguen,
// así que sirve igual si el PDF se copia una celda por línea o una fila por línea.
//
// Solo super_admin y contador: el enlace con el empleado se hace contra la tabla
// empleados, y a los demás roles el RLS les esconde a los de planilla confidencial.
// Si alguno estuviera en la planilla del RAP se guardaría sin empleado_id, y el
// módulo de aportes lo mostraría como un afiliado aparte sin que se note.

// Oracle escribe los meses con tres letras; el portal mezcla español e inglés según
// la pantalla, así que se aceptan los dos.
const _RAP_MES3 = {
  ENE: 1, FEB: 2, MAR: 3, ABR: 4, MAY: 5, JUN: 6, JUL: 7, AGO: 8, SEP: 9, SET: 9, OCT: 10, NOV: 11, DIC: 12,
  JAN: 1, APR: 4, AUG: 8, DEC: 12
}
// 01-OCT-26 → 2026-10-01
function _rapFechaPortal (s) {
  const m = String(s || '').match(/^(\d{1,2})-([A-Za-z]{3})-(\d{2,4})$/)
  if (!m) return null
  const mes = _RAP_MES3[m[2].toUpperCase()]
  if (!mes) return null
  const anio = +m[3] < 100 ? 2000 + +m[3] : +m[3]
  return `${anio}-${String(mes).padStart(2, '0')}-${String(+m[1]).padStart(2, '0')}`
}
// "L. 26,231.40" → 26231.40. Solo cuenta lo que trae dos decimales: así el 44 de
// "CANTIDAD: 44" y los números de página no se confunden con montos.
const _rapMontos = (s) => [...String(s).matchAll(/\d[\d,]*\.\d{2}/g)].map(m => +m[0].replace(/,/g, ''))

// Lee el pegado y devuelve { cab, filas, pie, avisos }. No toca la base.
function _rapLeerPegado (txt) {
  const avisos = []
  const bruto = String(txt || '').replace(/ /g, ' ')

  // Las OBSERVACIONES traen identidades y montos (altas, bajas, cambios de salario).
  // Si no se cortan acá, esas personas entran como afiliados de la planilla.
  const iObs = bruto.search(/OBSERVACIONES\s+DEL\s+ARCHIVO/i)
  const cuerpo = iObs > 0 ? bruto.slice(0, iObs) : bruto
  if (iObs < 0) avisos.push('No se encontró "OBSERVACIONES DEL ARCHIVO". Si el pegado quedó incompleto, revisá que estén las 44 o 45 filas.')

  // ── Cabecera ──
  const tras = (etiqueta, grupo) => {
    const m = cuerpo.match(new RegExp(etiqueta + '\\s*:?\\s*' + grupo, 'i'))
    return m ? m[1].trim() : ''
  }
  const cab = {
    numero_planilla: tras('N[úu]mero\\s+Planilla', '(\\d{4,})'),
    numero_archivo: tras('N[úu]mero\\s+Archivo', '(\\d{4,})'),
    archivo: tras('Archivo', '(\\S+\\.txt)'),
    estado: tras('Estado', '([A-ZÁÉÍÓÚÑ]{4,})').toUpperCase(),
    fecha_emision: _rapFechaPortal(tras('Fecha\\s+Emisi[óo]n', '(\\d{1,2}-[A-Za-z]{3}-\\d{2,4})')),
    fecha_limite: _rapFechaPortal(tras('Fecha\\s+L[íi]mite', '(\\d{1,2}-[A-Za-z]{3}-\\d{2,4})'))
  }
  cab.periodo = cab.fecha_emision ? cab.fecha_emision.slice(0, 7) : ''

  // ── Zona de filas: del encabezado del detalle hasta la línea CANTIDAD ──
  const iDet = cuerpo.search(/DETALLE\s+DE\s+LOS\s+COLABORADORES/i)
  const resto = iDet >= 0 ? cuerpo.slice(iDet) : cuerpo
  const iCant = resto.search(/CANTIDAD\s*:/i)
  const zona = iCant > 0 ? resto.slice(0, iCant) : resto
  const colaPie = iCant > 0 ? resto.slice(iCant) : ''

  // El pie del detalle: CANTIDAD: 44  L. 26,231.40  L. 1,980.70  L. 1,980.70  L. 30,192.80
  const mp = _rapMontos(colaPie)
  const pie = {
    n: (colaPie.match(/CANTIDAD\s*:?\s*(\d+)/i) || [])[1] ? +colaPie.match(/CANTIDAD\s*:?\s*(\d+)/i)[1] : null,
    rl: mp[0] ?? null, feo: mp[1] ?? null, fio: mp[2] ?? null, total: mp[3] ?? null
  }
  if (pie.rl == null) avisos.push('No se encontró la línea "CANTIDAD" con los totales del detalle; se comparará contra el resumen de aportaciones.')

  // Si no hay pie, se usa el RESUMEN DE APORTACIONES de la primera página
  if (pie.rl == null) {
    const mr = _rapMontos((cuerpo.match(/RESUMEN\s+DE\s+APORTACIONES[\s\S]{0,600}/i) || [''])[0])
    if (mr.length >= 3) { pie.rl = mr[0]; pie.feo = mr[1]; pie.fio = mr[2]; pie.total = mr[0] + mr[1] + mr[2] }
  }

  // ── Filas: se corta en cada identidad y se leen los montos que siguen ──
  // Las identidades vienen de dos formas según cómo las tenga el censo del RAP:
  // 0801-1978-15670 o 0801200407312 (13 dígitos, sin guiones).
  const marcas = [...zona.matchAll(/\d{4}-\d{4}-\d{5}|\d{13}/g)]
  const filas = marcas.map((m, i) => {
    const hasta = i + 1 < marcas.length ? marcas[i + 1].index : zona.length
    const trozo = zona.slice(m.index + m[0].length, hasta)
    const nums = _rapMontos(trozo)
    const nombre = trozo
      .replace(/\d[\d,]*\.\d{2}/g, ' ')
      .replace(/\bL\./g, ' ')
      .replace(/IDENTIFICACI[ÓO]N|AFILIADO|FEO3|FIO3|TOTAL|\bRL\b|P[áa]gina|Pagina/gi, ' ')
      .replace(/[^A-Za-zÁÉÍÓÚÜÑáéíóúüñ' ]/g, ' ')
      .replace(/\s+/g, ' ').trim().toUpperCase()
    return {
      identidad: m[0],
      norm: _rapIdent(m[0]),
      nombre,
      rl: nums[0] ?? null,
      feo: nums[1] ?? null,
      fio: nums[2] ?? null,
      total_pdf: nums[3] ?? null
    }
  })

  const incompletas = filas.filter(f => f.rl == null || f.feo == null || f.fio == null)
  if (incompletas.length) avisos.push(`${incompletas.length} fila(s) sin los tres montos. El pegado quedó cortado o la tabla vino en otro orden.`)
  const repetidas = filas.map(f => f.norm).filter((v, i, a) => a.indexOf(v) !== i)
  if (repetidas.length) avisos.push(`Identidad repetida en el pegado: ${[...new Set(repetidas)].join(', ')}. Revisá que no se haya copiado dos veces una página.`)

  return { cab, filas, pie, avisos }
}

let _rapCarga = null   // { cab, filas, pie, avisos, yaCargada, emps }

window.cargarPlanillaRAP = () => {
  if (!_puedeVerConfidencial()) {
    window.toast?.('Cargar la planilla del RAP es solo para super_admin o contador', 'error')
    return
  }
  document.getElementById('modal-rap-carga')?.remove()
  const ov = document.createElement('div')
  ov.id = 'modal-rap-carga'
  ov.className = 'modal-backdrop open'
  ov.innerHTML = `
    <div class="modal" style="width:min(1060px,96vw);max-height:92vh;display:flex;flex-direction:column">
      <div class="modal-header"><h3>Cargar planilla mensual del RAP</h3><button class="modal-close" onclick="document.getElementById('modal-rap-carga').remove()">✕</button></div>
      <div class="modal-body" style="flex:1;min-height:0;overflow:auto">
        <div id="rapc-paso1">
          <div style="font-size:12px;color:var(--text2);margin-bottom:8px">
            En <b>empresas.rap.hn</b> → Consulta de planilla → <b>Detalle de Planilla</b>, seleccioná todo y copiá (o abrí el PDF y copiá).
            Pegalo acá completo, con la información general y el detalle de los colaboradores. No importa cómo queden los saltos de línea.
          </div>
          <textarea id="rapc-texto" rows="12" placeholder="Pegá acá el Detalle de Planilla…" style="width:100%;font-family:var(--mono);font-size:11px"></textarea>
        </div>
        <div id="rapc-paso2"></div>
      </div>
      <div class="modal-actions">
        <div id="rapc-estado" style="margin-right:auto;font-size:12px;color:var(--text3)"></div>
        <button class="btn btn-ghost" onclick="document.getElementById('modal-rap-carga').remove()">Cerrar</button>
        <button class="btn btn-ghost" id="rapc-btn-leer" onclick="_rapCargaLeer()">Leer el pegado</button>
        <button class="btn btn-gold" id="rapc-btn-guardar" onclick="_rapCargaGuardar()" disabled>Guardar</button>
      </div>
    </div>`
  document.body.appendChild(ov)
  setTimeout(() => document.getElementById('rapc-texto')?.focus(), 50)
}

window._rapCargaLeer = async () => {
  const txt = document.getElementById('rapc-texto')?.value || ''
  const est = document.getElementById('rapc-estado')
  const btnG = document.getElementById('rapc-btn-guardar')
  btnG.disabled = true
  if (txt.trim().length < 50) { window.toast?.('Pegá primero el detalle de la planilla', 'error'); return }

  est.textContent = 'Leyendo…'
  const leido = _rapLeerPegado(txt)
  if (!leido.filas.length) {
    est.textContent = ''
    document.getElementById('rapc-paso2').innerHTML = `<div style="padding:18px;color:var(--red)">No se encontró ninguna identidad en el pegado. Copiá el detalle completo, con la columna IDENTIFICACIÓN.</div>`
    return
  }

  // ¿Ya está cargado ese mes o ese número de planilla?
  const sb = getSb()
  const { data: previas, error: pvErr } = await sb.from('rap_planillas')
    .select('id, numero_planilla, periodo, n_afiliados, total_rl, estado')
    .or(`numero_planilla.eq.${leido.cab.numero_planilla || '0'},periodo.eq.${leido.cab.periodo || '0000-00'}`)
  if (pvErr) { est.textContent = ''; window.toast?.('No se pudo revisar lo ya cargado: ' + pvErr.message, 'error'); return }

  // Empleados, para enlazar y para revisar los montos. Se trae inactivos también:
  // quien causó baja a mitad de mes sigue apareciendo en la planilla del RAP.
  const { data: emps, error: eErr } = await sb.from('empleados')
    .select('id, codigo, nombre, identidad, activo, fecha_ingreso, sueldo_mensual, sueldo_rap, cotiza_rap, es_socio')
  if (eErr) { est.textContent = ''; window.toast?.('No se pudieron leer los empleados: ' + eErr.message, 'error'); return }

  // Un empleado por identidad: primero el activo y entre iguales el que entró
  // después. Hay identidades duplicadas en empleados (pasó con José Oscar Gil
  // Salazar: EMP-091 inactivo y EMP-1188 activo), y el detalle tiene índice único
  // por (planilla_id, identidad_norm), así que hay que desempatar acá.
  const porNorm = new Map()
  const dobles = []
  for (const e of (emps || [])) {
    const k = _rapIdent(e.identidad)
    if (!k) continue
    const ya = porNorm.get(k)
    if (!ya) { porNorm.set(k, e); continue }
    dobles.push(k)
    const mejor = (a, b) => {
      if (!!a.activo !== !!b.activo) return a.activo ? a : b
      return String(a.fecha_ingreso || '') >= String(b.fecha_ingreso || '') ? a : b
    }
    porNorm.set(k, mejor(ya, e))
  }

  const cfg = getRAPConfig()
  const r2 = (v) => Math.round(v * 100) / 100
  for (const f of leido.filas) {
    const e = porNorm.get(f.norm) || null
    f.emp = e
    f.total = r2((f.rl || 0) + (f.feo || 0) + (f.fio || 0))
    f.revision = null
    if (e) {
      const sueldo = (e.sueldo_rap != null ? +e.sueldo_rap : +e.sueldo_mensual) || 0
      const espRl = r2(Math.min(sueldo, cfg.rapTecho) * cfg.rapPct)
      const espFeo = r2(Math.max(0, sueldo - cfg.foviifPiso) * cfg.foviifPctPatronal)
      const espFio = r2(Math.max(0, sueldo - cfg.foviifPiso) * cfg.foviifPctLaboral)
      const malRl = Math.abs(espRl - (f.rl || 0)) > 0.005
      const malFeo = Math.abs(espFeo - (f.feo || 0)) > 0.005
      const malFio = Math.abs(espFio - (f.fio || 0)) > 0.005
      if (malRl || malFeo || malFio) f.revision = { sueldo, espRl, espFeo, espFio, malRl, malFeo, malFio }
    }
  }

  if (dobles.length) leido.avisos.push(`En empleados hay identidad(es) repetida(s): ${[...new Set(dobles)].join(', ')}. Se enlaza con el registro activo y más reciente, pero conviene limpiar el duplicado.`)

  _rapCarga = { ...leido, previas: previas || [], emps: emps || [] }
  est.textContent = ''
  _rapCargaRender()
}

function _rapCargaRender () {
  const st = _rapCarga
  const { cab, filas, pie } = st
  const r2 = (v) => Math.round(v * 100) / 100
  const sum = (k) => r2(filas.reduce((a, f) => a + (f[k] || 0), 0))
  const sRl = sum('rl'), sFeo = sum('feo'), sFio = sum('fio')
  const rc = getRAPConfig()

  const yaNum = st.previas.find(p => p.numero_planilla === cab.numero_planilla)
  const yaMes = st.previas.find(p => p.periodo === cab.periodo)
  const sinEmp = filas.filter(f => !f.emp)
  const conRev = filas.filter(f => f.revision)

  // Los frenos: cada uno dice qué pasa y por qué, no solo si pasó
  const checks = []
  const ck = (ok, bloquea, txt) => checks.push({ ok, bloquea, txt })
  ck(!!cab.numero_planilla, true, cab.numero_planilla ? `Planilla N° ${cab.numero_planilla}` : 'No se leyó el número de planilla')
  ck(!!cab.periodo, true, cab.periodo ? `Período ${cab.periodo} (emisión ${cab.fecha_emision})` : 'No se leyó la fecha de emisión, así que no hay período')
  ck(!yaNum && !yaMes, true, yaNum
    ? `La planilla ${yaNum.numero_planilla} ya está cargada (${yaNum.periodo}, ${yaNum.n_afiliados} afiliados). Borrala antes de volver a cargarla.`
    : yaMes
      ? `El mes ${yaMes.periodo} ya tiene cargada la planilla ${yaMes.numero_planilla} (${yaMes.n_afiliados} afiliados). Dos planillas del mismo mes se sumarían dos veces.`
      : 'Ese mes no está cargado todavía')
  ck(pie.n == null || pie.n === filas.length, true, pie.n == null
    ? `Se leyeron ${filas.length} afiliados (el PDF no trajo la línea CANTIDAD para comparar)`
    : `Se leyeron ${filas.length} afiliados y el PDF dice ${pie.n}`)
  const cuadra = pie.rl == null || (Math.abs(sRl - pie.rl) < 0.005 && Math.abs(sFeo - pie.feo) < 0.005 && Math.abs(sFio - pie.fio) < 0.005)
  ck(cuadra, true, pie.rl == null
    ? 'Sin totales en el PDF para comparar la suma'
    : cuadra
      ? `Los totales cuadran: RL ${fmt(sRl)} · FEO3 ${fmt(sFeo)} · FIO3 ${fmt(sFio)}`
      : `La suma de las filas no cuadra con el PDF — RL ${fmt(sRl)} vs ${fmt(pie.rl)} · FEO3 ${fmt(sFeo)} vs ${fmt(pie.feo)} · FIO3 ${fmt(sFio)} vs ${fmt(pie.fio)}`)
  ck(!sinEmp.length, false, sinEmp.length
    ? `${sinEmp.length} afiliado(s) sin empleado en Contamax: ${sinEmp.map(f => f.nombre).join(', ')}. Se guardan igual, pero quedan colgados del nombre.`
    : 'Los afiliados cazan todos con un empleado')
  ck(!conRev.length, false, conRev.length
    ? `${conRev.length} afiliado(s) con montos distintos a lo que da su sueldo en Contamax. Mirá la columna "Revisión".`
    : `Los montos cuadran con los sueldos de Contamax (RL ${rc.rapPct * 100}% y FOVIIF ${rc.foviifPctPatronal * 100}% sobre el exceso de L ${fmt(rc.foviifPiso)})`)

  // ── El aviso al revés ──
  // Arriba se avisa de los afiliados del RAP que no tienen empleado. Acá, lo contrario:
  // quién cotiza RAP en Contamax y NO vino en la planilla del mes. Esa gente acumula
  // aporte en 210303-003 y 210303-004 todas las quincenas contra un pasivo que el RAP
  // nunca va a cobrar. Así se juntaron L 2,085.84 por mes de dos empleados que no
  // estaban afiliados, y no se vio hasta que no cuadró el pago de octubre 2026.
  const enPlanilla = new Set(filas.map(f => f.norm))
  const vistos = new Set()
  const faltantes = (st.emps || []).filter(e => {
    const k = _rapIdent(e.identidad)
    if (!k || enPlanilla.has(k) || vistos.has(k)) return false
    if (!e.activo || e.es_socio || e.cotiza_rap === false) return false
    // Quien entró después del mes de la planilla no tenía por qué venir en ella.
    if (cab.periodo && String(e.fecha_ingreso || '') > cab.periodo + '-31') return false
    vistos.add(k)
    return true
  })
  ck(!faltantes.length, false, faltantes.length
    ? `${faltantes.length} empleado(s) cotizan RAP en Contamax pero NO vienen en esta planilla: ${faltantes.map(e => `${e.nombre} (${e.codigo})`).join(', ')}. Cada quincena les acumula aporte contra un pasivo que el RAP no cobra: o se afilian, o hay que quitarles "cotiza RAP" en su expediente.`
    : 'Todos los que cotizan RAP en Contamax vienen en la planilla')

  const bloqueado = checks.some(c => c.bloquea && !c.ok)

  const num = (v) => `<td style="text-align:right;font-family:var(--mono)">${v == null ? '—' : fmt(v)}</td>`
  const cuerpoFilas = filas.map(f => {
    const rev = f.revision
    return `<tr${rev ? ' style="background:var(--amber-soft)"' : ''}>
      <td style="font-family:var(--mono);font-size:11px;white-space:nowrap">${f.identidad}</td>
      <td>${f.nombre || '<span style="color:var(--red)">(sin nombre)</span>'}</td>
      ${num(f.rl)}${num(f.feo)}${num(f.fio)}${num(f.total)}
      <td style="font-size:11px">${f.emp
        ? `${f.emp.nombre}${f.emp.activo ? '' : ' <span style="color:var(--text3)">(inactivo)</span>'}`
        : '<span style="color:var(--red)">sin empleado</span>'}</td>
      <td style="font-size:11px">${rev
        ? `<span style="color:var(--amber)">sueldo L ${fmt(rev.sueldo)} → RL ${fmt(rev.espRl)}${rev.malRl ? ' ✗' : ''} · FOVIIF ${fmt(rev.espFeo)}${rev.malFeo || rev.malFio ? ' ✗' : ''}</span>`
        : f.emp ? '<span style="color:var(--green)">✓</span>' : '—'}</td>
    </tr>`
  }).join('')

  document.getElementById('rapc-paso2').innerHTML = `
    <div style="border-top:1px solid var(--border);margin-top:14px;padding-top:12px">
      <div style="display:flex;flex-wrap:wrap;gap:18px;font-size:12px;margin-bottom:10px">
        <div><div style="color:var(--text3)">Planilla</div><b style="font-family:var(--mono)">${cab.numero_planilla || '—'}</b></div>
        <div><div style="color:var(--text3)">Período</div><b>${cab.periodo || '—'}</b></div>
        <div><div style="color:var(--text3)">Emisión</div><b>${cab.fecha_emision || '—'}</b></div>
        <div><div style="color:var(--text3)">Límite</div><b>${cab.fecha_limite || '—'}</b></div>
        <div><div style="color:var(--text3)">Estado</div><b>${cab.estado || '—'}</b></div>
        <div><div style="color:var(--text3)">N° archivo</div><b style="font-family:var(--mono)">${cab.numero_archivo || '—'}</b></div>
        <div style="flex:1 1 100%;color:var(--text3);word-break:break-all">Archivo: <span style="font-family:var(--mono);color:var(--text2)">${cab.archivo || '—'}</span></div>
      </div>
      <ul style="list-style:none;padding:0;margin:0 0 12px;font-size:12px;display:grid;gap:4px">
        ${checks.map(c => `<li style="color:${c.ok ? 'var(--text2)' : (c.bloquea ? 'var(--red)' : 'var(--amber)')}">${c.ok ? '✓' : (c.bloquea ? '✗' : '⚠')} ${c.txt}</li>`).join('')}
        ${st.avisos.map(a => `<li style="color:var(--amber)">⚠ ${a}</li>`).join('')}
      </ul>
      <table>
        <thead><tr><th>Identidad</th><th>Afiliado</th><th style="text-align:right">RL</th><th style="text-align:right">FEO3</th><th style="text-align:right">FIO3</th><th style="text-align:right">Total</th><th>Empleado en Contamax</th><th title="Lo que daría el sueldo que tiene Contamax">Revisión</th></tr></thead>
        <tbody>${cuerpoFilas}</tbody>
        <tfoot><tr style="font-weight:700;border-top:2px solid var(--border)">
          <td colspan="2">${filas.length} afiliado(s)</td>${num(sRl)}${num(sFeo)}${num(sFio)}${num(r2(sRl + sFeo + sFio))}<td colspan="2"></td>
        </tr></tfoot>
      </table>
    </div>`

  const btnG = document.getElementById('rapc-btn-guardar')
  btnG.disabled = bloqueado
  btnG.textContent = bloqueado ? 'No se puede guardar' : `Guardar ${filas.length} afiliados`
  document.getElementById('rapc-estado').textContent = bloqueado
    ? 'Corregí lo marcado en rojo y volvé a leer el pegado.'
    : 'Revisá la tabla antes de guardar.'
}

window._rapCargaGuardar = async () => {
  const st = _rapCarga
  if (!st) return
  const { cab, filas } = st
  const r2 = (v) => Math.round(v * 100) / 100
  const sum = (k) => r2(filas.reduce((a, f) => a + (f[k] || 0), 0))
  const btnG = document.getElementById('rapc-btn-guardar')
  const est = document.getElementById('rapc-estado')

  if (!confirm(`Guardar la planilla ${cab.numero_planilla} del período ${cab.periodo}?\n\n` +
    `${filas.length} afiliados · RL L ${fmt(sum('rl'))} · FOVIIF L ${fmt(sum('feo'))} + L ${fmt(sum('fio'))}\n\n` +
    'Queda registrada como lo presentado al RAP y el módulo de aportes empieza a usarla en lugar del cálculo de las quincenas de ese mes.')) return

  btnG.disabled = true
  est.textContent = 'Guardando…'
  const sb = getSb()

  const { data: cabecera, error: cErr } = await sb.from('rap_planillas').insert({
    numero_planilla: cab.numero_planilla,
    numero_archivo: cab.numero_archivo || null,
    archivo: cab.archivo || null,
    periodo: cab.periodo,
    fecha_emision: cab.fecha_emision,
    fecha_limite: cab.fecha_limite,
    estado: cab.estado || null,
    n_afiliados: filas.length,
    total_rl: sum('rl'),
    total_feo: sum('feo'),
    total_fio: sum('fio')
  }).select().single()
  if (cErr || !cabecera) {
    est.textContent = ''
    btnG.disabled = false
    window.toast?.('No se pudo guardar la cabecera: ' + (cErr?.message || ''), 'error')
    return
  }

  const detalle = filas.map(f => ({
    planilla_id: cabecera.id,
    identidad: f.identidad,
    identidad_norm: f.norm,
    nombre: f.nombre,
    empleado_id: f.emp?.id || null,
    rl: f.rl || 0,
    feo: f.feo || 0,
    fio: f.fio || 0,
    total: r2((f.rl || 0) + (f.feo || 0) + (f.fio || 0))
  }))
  const { error: dErr } = await sb.from('rap_planilla_detalle').insert(detalle)
  if (dErr) {
    // Sin el detalle la cabecera miente: diría que hay 44 afiliados presentados y el
    // módulo de aportes dejaría de contar ese mes con las quincenas. Se deshace.
    await sb.from('rap_planillas').delete().eq('id', cabecera.id)
    est.textContent = ''
    btnG.disabled = false
    window.toast?.('No se pudo guardar el detalle, no quedó nada a medias: ' + dErr.message, 'error')
    return
  }

  window.logActividad?.('rap_planilla_cargada', 'rrhh',
    `Planilla RAP ${cab.numero_planilla} · ${cab.periodo} · ${filas.length} afiliados · L ${fmt(sum('rl') + sum('feo') + sum('fio'))}`)
  window.toast?.(`Planilla ${cab.numero_planilla} cargada · ${filas.length} afiliados`, 'success')
  document.getElementById('modal-rap-carga')?.remove()
  _rapCarga = null
}

// ══════════════════════════════════════════════
// ═══  1. EXPEDIENTE DE EMPLEADOS  ═══
// ══════════════════════════════════════════════

window.loadEmpleados = async () => {
  const { data, error } = await getSb().from('empleados').select('*').order('seccion').order('nombre')
  if (error) { window.toast?.('Error cargando empleados: ' + error.message, 'error'); return }
  allEmpleados = (data || []).filter(e => _puedeVerConfidencial() || !e.planilla_confidencial)
  filtrarEmpleados()
  // Stats
  const activos = allEmpleados.filter(e => e.activo)
  const socios = allEmpleados.filter(e => e.es_socio)
  const totalPlanilla = activos.reduce((s, e) => s + (e.sueldo_mensual || 0), 0)
  document.getElementById('stat-emp-total').textContent = allEmpleados.length
  document.getElementById('stat-emp-activos').textContent = activos.length
  document.getElementById('stat-emp-socios').textContent = socios.length
  document.getElementById('stat-emp-planilla').textContent = 'L. ' + fmt(totalPlanilla)
}

// Campos de planilla confidencial en el modal de empleado (solo roles autorizados)
// Bloque del RAP en la ficha. Dos excepciones, las dos explícitas:
//   cotiza_rap  → si la persona entra en el archivo mensual del RAP
//   sueldo_rap  → un sueldo distinto al de la planilla, cuando se declara otro
// Sin esto, excluir a alguien o declararle otro monto dependía de que quien arma
// el archivo se acordara todos los meses, y nadie podía revisar por qué.
function _syncRapUI(e) {
  const chk = document.getElementById('emp-cotiza-rap')
  const sr = document.getElementById('emp-sueldo-rap')
  const extra = document.getElementById('emp-rap-extra')
  // Por defecto cotiza: lo normal es que todo empleado vaya al RAP.
  const cotiza = e ? (e.cotiza_rap !== false) : true
  if (chk) chk.checked = cotiza
  if (sr) sr.value = (e && e.sueldo_rap != null) ? e.sueldo_rap : ''
  const ap = document.getElementById('emp-apellidos'), no = document.getElementById('emp-nombres')
  if (ap) ap.value = (e && e.apellidos) || ''
  if (no) no.value = (e && e.nombres) || ''
  if (extra) extra.style.display = cotiza ? 'block' : 'none'
}

function _syncConfUI(e) {
  const wrap = document.getElementById('emp-conf-wrap')
  if (!wrap) return
  wrap.style.display = _puedeVerConfidencial() ? '' : 'none'
  const chk = document.getElementById('emp-confidencial')
  const extra = document.getElementById('emp-conf-extra')
  const selC = document.getElementById('emp-conf-centro')
  const prov = document.getElementById('emp-conf-provisiona')
  if (chk) chk.checked = !!e?.planilla_confidencial
  if (selC) selC.value = e?.conf_centro || 'TECNIMAX'
  if (prov) prov.checked = !!e?.conf_provisiona
  const sc = document.getElementById('emp-sueldo-confidencial')
  if (sc) sc.value = e?.sueldo_confidencial || ''
  if (extra) extra.style.display = chk?.checked ? 'flex' : 'none'
}

window.filtrarEmpleados = () => {
  const q = (document.getElementById('emp-buscar')?.value || '').toLowerCase()
  const sec = document.getElementById('emp-filtro-seccion')?.value || ''
  const est = document.getElementById('emp-filtro-estado')?.value || ''

  filteredEmpleados = allEmpleados.filter(e => {
    if (q && !e.nombre.toLowerCase().includes(q) && !(e.identidad || '').toLowerCase().includes(q)) return false
    if (sec && e.seccion !== sec) return false
    if (est === 'activo' && !e.activo) return false
    if (est === 'inactivo' && e.activo) return false
    return true
  })

  const tbody = document.getElementById('tbody-empleados')
  if (!tbody) return
  tbody.innerHTML = filteredEmpleados.map((e, i) => `
    <tr style="${!e.activo ? 'opacity:0.5' : ''}">
      <td>${i + 1}</td>
      <td><strong>${e.nombre}</strong>${e.es_socio ? ' <span style="color:var(--gold);font-size:11px">★ SOCIO</span>' : ''}${e.planilla_confidencial ? ' <span style="color:var(--purple-fg,#a78bfa);font-size:11px">🔒 CONF</span>' : ''}</td>
      <td>${e.puesto || '—'}</td>
      <td><span style="font-size:11px;padding:2px 8px;background:var(--bg1);border-radius:4px">${e.seccion}</span></td>
      <td style="text-align:right">L. ${fmt(e.sueldo_mensual)}</td>
      <td>${e.fecha_ingreso || '—'}</td>
      <td>${e.banco || '—'}</td>
      <td>${e.activo ? '<span style="color:var(--green)">●</span> Activo' : '<span style="color:var(--red)">●</span> Inactivo'}</td>
      <td>
        <button class="btn btn-ghost" style="padding:4px 8px;font-size:12px" onclick="editarEmpleado('${e.id}')"><svg class=ico aria-hidden=true><use href=#i-edit></use></svg></button>
        <button class="btn btn-ghost" style="padding:4px 8px;font-size:12px" onclick="toggleEmpleadoActivo('${e.id}', ${e.activo})">${e.activo ? '🚫' : '✅'}</button>
      </td>
    </tr>
  `).join('')
}

// Edad cumplida a hoy a partir de la fecha de nacimiento (YYYY-MM-DD). null si no hay fecha.
function empEdadDe (iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || '')
  if (!m) return null
  const hoy = new Date()
  let edad = hoy.getFullYear() - +m[1]
  const mes = hoy.getMonth() + 1, dia = hoy.getDate()
  if (mes < +m[2] || (mes === +m[2] && dia < +m[3])) edad--
  return edad >= 0 && edad < 120 ? edad : null
}
window.empEdadDe = empEdadDe
window.empMostrarEdad = () => {
  const el = document.getElementById('emp-edad-calc')
  if (!el) return
  const edad = empEdadDe(document.getElementById('emp-fecha-nac')?.value)
  el.textContent = edad == null ? '' : '· ' + edad + ' años'
}

window.openModalEmpleado = () => {
  editingEmpleadoId = null
  document.getElementById('modal-emp-title').textContent = 'Nuevo empleado'
  ;['emp-nombre','emp-identidad','emp-puesto','emp-centro','emp-sueldo','emp-fecha-ingreso','emp-fecha-nac','emp-nombre-pila','emp-celular','emp-cta-banco','emp-cxc'].forEach(id => {
    const el = document.getElementById(id); if (el) el.value = ''
  })
  document.getElementById('emp-seccion').value = 'GO Taller'
  document.getElementById('emp-banco').value = 'Bac Credomatic'
  document.getElementById('emp-forma-pago').value = 'BAC'
  document.getElementById('emp-es-socio').checked = false
  document.getElementById('emp-felicitar').value = 'grupo'
  window.empMostrarEdad()
  _syncConfUI(null)
  _syncRapUI(null)
  openModal('modal-empleado')
}

window.editarEmpleado = (id) => {
  const e = allEmpleados.find(x => x.id === id)
  if (!e) return
  editingEmpleadoId = id
  document.getElementById('modal-emp-title').textContent = 'Editar empleado'
  document.getElementById('emp-nombre').value = e.nombre || ''
  document.getElementById('emp-identidad').value = e.identidad || ''
  document.getElementById('emp-puesto').value = e.puesto || ''
  document.getElementById('emp-seccion').value = e.seccion || 'GO Taller'
  document.getElementById('emp-centro').value = e.centro_costo || ''
  document.getElementById('emp-sueldo').value = e.sueldo_mensual || ''
  document.getElementById('emp-fecha-ingreso').value = e.fecha_ingreso || ''
  document.getElementById('emp-fecha-nac').value = e.fecha_nacimiento || ''
  document.getElementById('emp-nombre-pila').value = e.nombre_pila || ''
  document.getElementById('emp-celular').value = e.celular || ''
  document.getElementById('emp-felicitar').value = e.felicitar_cumple || 'grupo'
  window.empMostrarEdad()
  document.getElementById('emp-cta-banco').value = e.cuenta_bancaria || ''
  document.getElementById('emp-banco').value = e.banco || 'Bac Credomatic'
  document.getElementById('emp-cxc').value = e.cuenta_cxc || ''
  document.getElementById('emp-forma-pago').value = e.forma_pago || 'BAC'
  document.getElementById('emp-es-socio').checked = !!e.es_socio
  _syncConfUI(e)
  _syncRapUI(e)
  openModal('modal-empleado')
}

window.guardarEmpleado = async () => {
  const nombre = document.getElementById('emp-nombre').value.trim()
  if (!nombre) { window.toast?.('El nombre es obligatorio', 'error'); return }
  const payload = {
    nombre,
    identidad: document.getElementById('emp-identidad').value.trim() || null,
    puesto: document.getElementById('emp-puesto').value.trim() || null,
    seccion: document.getElementById('emp-seccion').value,
    centro_costo: document.getElementById('emp-centro').value.trim() || null,
    sueldo_mensual: parseFloat(document.getElementById('emp-sueldo').value) || 0,
    fecha_ingreso: document.getElementById('emp-fecha-ingreso').value || null,
    fecha_nacimiento: document.getElementById('emp-fecha-nac').value || null,
    // la edad sale de la fecha; se sigue guardando para los reportes que la leen
    edad: empEdadDe(document.getElementById('emp-fecha-nac').value),
    nombre_pila: document.getElementById('emp-nombre-pila').value.trim() || null,
    celular: document.getElementById('emp-celular').value.trim() || null,
    felicitar_cumple: document.getElementById('emp-felicitar').value || 'grupo',
    cuenta_bancaria: document.getElementById('emp-cta-banco').value.trim() || null,
    banco: document.getElementById('emp-banco').value,
    cuenta_cxc: document.getElementById('emp-cxc').value.trim() || null,
    forma_pago: document.getElementById('emp-forma-pago').value,
    es_socio: document.getElementById('emp-es-socio').checked,
    cotiza_rap: document.getElementById('emp-cotiza-rap')?.checked !== false,
    apellidos: (document.getElementById('emp-apellidos')?.value || '').trim().toUpperCase() || null,
    nombres: (document.getElementById('emp-nombres')?.value || '').trim().toUpperCase() || null,
    // vacío = se reporta el sueldo mensual; solo se guarda si de verdad escribieron algo
    sueldo_rap: (document.getElementById('emp-sueldo-rap')?.value || '').trim() === ''
      ? null : (parseFloat(document.getElementById('emp-sueldo-rap').value) || null),
    planilla_confidencial: document.getElementById('emp-confidencial')?.checked || false,
    sueldo_confidencial: parseFloat(document.getElementById('emp-sueldo-confidencial')?.value) || 0,
    conf_centro: document.getElementById('emp-conf-centro')?.value || 'TECNIMAX',
    conf_provisiona: document.getElementById('emp-conf-provisiona')?.checked || false,
    updated_at: new Date().toISOString()
  }

  let error
  if (editingEmpleadoId) {
    ;({ error } = await getSb().from('empleados').update(payload).eq('id', editingEmpleadoId))
  } else {
    // Generate codigo
    const maxCode = allEmpleados.reduce((m, e) => {
      const n = parseInt((e.codigo || '').replace('EMP-', ''))
      return isNaN(n) ? m : Math.max(m, n)
    }, 0)
    payload.codigo = 'EMP-' + String(maxCode + 1).padStart(3, '0')
    ;({ error } = await getSb().from('empleados').insert(payload))
  }

  if (error) { window.toast?.('Error: ' + error.message, 'error'); return }
  closeModal('modal-empleado')
  window.toast?.(editingEmpleadoId ? 'Empleado actualizado' : 'Empleado creado', 'ok')
  // Auditoría
  if (editingEmpleadoId) {
    const _orig = allEmpleados.find(e => e.id === editingEmpleadoId) || {}
    const _campos = { nombre: 'nombre', seccion: 'sección', sueldo_mensual: 'sueldo', forma_pago: 'forma pago', banco: 'banco', cuenta_bancaria: 'cuenta', es_socio: 'es_socio', centro_costo: 'centro', identidad: 'identidad', puesto: 'puesto', cuenta_cxc: 'cuenta CxC', fecha_nacimiento: 'fecha nacimiento', nombre_pila: 'nombre de pila', celular: 'celular', felicitar_cumple: 'felicitar' }
    const _cambios = Object.keys(_campos).filter(k => String(_orig[k] ?? '') !== String(payload[k] ?? '')).map(k => _campos[k])
    window.logActividad?.('empleado_editado', 'rrhh', `${nombre}${_cambios.length ? ' · cambió: ' + _cambios.join(', ') : ''}`)
  } else {
    window.logActividad?.('empleado_creado', 'rrhh', `${nombre}${payload.seccion ? ' · ' + payload.seccion : ''} · ${payload.codigo}`)
  }
  await loadEmpleados()
}

window.toggleEmpleadoActivo = async (id, activo) => {
  if (!confirm(activo ? '¿Desactivar este empleado?' : '¿Reactivar este empleado?')) return
  const { error } = await getSb().from('empleados').update({ activo: !activo, updated_at: new Date().toISOString() }).eq('id', id)
  if (error) { window.toast?.('Error: ' + error.message, 'error'); return }
  window.toast?.(activo ? 'Empleado desactivado' : 'Empleado reactivado', 'ok')
  const _empT = allEmpleados.find(e => e.id === id)
  window.logActividad?.(activo ? 'empleado_desactivado' : 'empleado_activado', 'rrhh', _empT?.nombre || String(id))
  await loadEmpleados()
}

// ── Descargar el expediente completo a Excel ──
// Todos los empleados (activos e inactivos), sin importar el filtro de la pantalla.
window.descargarEmpleadosExcel = () => {
  const XLSX = window.XLSX
  if (!XLSX) { window.toast?.('No cargó la librería de Excel, recargá la página', 'error'); return }
  if (!allEmpleados.length) { window.toast?.('No hay empleados para descargar', 'error'); return }
  const sn = v => v ? 'Sí' : 'No'
  const felic = { grupo: 'En el grupo', privado: 'En privado', no: 'No felicitar' }
  const filas = allEmpleados.map(e => ({
    'Código': e.codigo || '',
    'Nombre completo': e.nombre || '',
    'Nombres (RAP)': e.nombres || '',
    'Apellidos (RAP)': e.apellidos || '',
    'Nombre de pila': e.nombre_pila || '',
    'Identidad': e.identidad || '',
    'Fecha de nacimiento': e.fecha_nacimiento || '',
    'Edad': e.fecha_nacimiento ? empEdadDe(e.fecha_nacimiento) : (e.edad ?? ''),
    'Celular': e.celular || '',
    'Felicitar cumpleaños': felic[e.felicitar_cumple] || '',
    'Puesto': e.puesto || '',
    'Sección': e.seccion || '',
    'Centro de costo': e.centro_costo || '',
    'Sueldo mensual': +e.sueldo_mensual || 0,
    'Fecha de ingreso': e.fecha_ingreso || '',
    'Banco': e.banco || '',
    'Cuenta bancaria': e.cuenta_bancaria || '',
    'Forma de pago': e.forma_pago || '',
    'Cuenta CxC': e.cuenta_cxc || '',
    'Socio': sn(e.es_socio),
    'Cotiza RAP': sn(e.cotiza_rap !== false),
    'Sueldo RAP': e.sueldo_rap ?? '',
    'Planilla confidencial': sn(e.planilla_confidencial),
    'Sueldo real total (conf.)': e.planilla_confidencial ? (+e.sueldo_confidencial || 0) : '',
    'Centro del gasto (conf.)': e.planilla_confidencial ? (e.conf_centro || '') : '',
    'Acumula provisiones (conf.)': e.planilla_confidencial ? sn(e.conf_provisiona) : '',
    'Estado': e.activo ? 'Activo' : 'Inactivo',
  }))
  const ws = XLSX.utils.json_to_sheet(filas)
  ws['!cols'] = Object.keys(filas[0]).map(k => ({ wch: Math.min(40, Math.max(k.length, ...filas.map(f => String(f[k] ?? '').length)) + 2) }))
  ws['!autofilter'] = { ref: ws['!ref'] }
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, ws, 'Empleados')
  const hoy = new Date()
  const f = `${hoy.getFullYear()}-${String(hoy.getMonth() + 1).padStart(2, '0')}-${String(hoy.getDate()).padStart(2, '0')}`
  XLSX.writeFile(wb, `Expediente_empleados_${f}.xlsx`)
  window.logActividad?.('empleados_descargados', 'rrhh', `${filas.length} empleados a Excel`)
}

// ── Importar empleados desde Excel (carga inicial del formato viejo de planilla) ──
// Ya no tiene botón: los empleados se crean y editan desde el expediente.
window.importarEmpleadosExcel = async () => {
  const input = document.createElement('input')
  input.type = 'file'
  input.accept = '.xlsx,.xls'
  input.onchange = async (ev) => {
    const file = ev.target.files[0]
    if (!file) return
    const XLSX = window.XLSX
    const data = await file.arrayBuffer()
    const wb = XLSX.read(data, { type: 'array', cellDates: true })
    const ws = wb.Sheets[wb.SheetNames[0]]
    const rows = XLSX.utils.sheet_to_json(ws, { header: 1, defval: null })

    // Parse the Tecnimax format: find employee rows by looking for numeric values in col 0 (index)
    const empleadosToImport = []
    let currentSeccion = 'GO Taller'
    let currentCentro = '610101-001'

    const seccionMap = {
      'GASTOS OPERATIVOS TALLER': { seccion: 'GO Taller', centro: '610101-001' },
      'GASTOS VENTAS TALLER': { seccion: 'GV Taller', centro: '610102-001' },
      'GASTO DE ADMINISTRACION TALLER': { seccion: 'GA Taller', centro: '610103-001' },
      'GASTO OPERATIVOS YONKER': { seccion: 'GO Yonker', centro: 'GO Yonker' },
      'GASTO VENTAS YONKER': { seccion: 'GV Yonker', centro: 'GV Yonker' },
      'GASTO ADMINISTRATIVOS  YONKER': { seccion: 'GA Yonker', centro: 'GA Yonker' },
    }

    for (const row of rows) {
      // Detect section headers
      const c2 = String(row[2] || '').trim()
      for (const [key, val] of Object.entries(seccionMap)) {
        if (c2.toUpperCase().includes(key.toUpperCase())) {
          currentSeccion = val.seccion
          currentCentro = val.centro
          break
        }
      }
      // Detect employee rows (col 0 is numeric index)
      const idx = row[0]
      if (typeof idx === 'number' && idx > 0 && row[2]) {
        const nombre = String(row[2]).trim()
        if (nombre.toUpperCase().includes('TOTAL')) continue
        empleadosToImport.push({
          nombre,
          puesto: String(row[3] || '').trim() || null,
          centro_costo: String(row[4] || currentCentro).trim(),
          seccion: currentSeccion,
          identidad: String(row[5] || '').trim() || null,
          edad: row[6] || null,
          cuenta_bancaria: String(row[7] || '').trim() || null,
          banco: String(row[8] || 'Bac Credomatic').trim(),
          fecha_ingreso: row[9] ? (row[9] instanceof Date ? row[9].toISOString().slice(0, 10) : String(row[9]).slice(0, 10)) : null,
          sueldo_mensual: row[10] || 0,
          cuenta_cxc: String(row[27] || '').trim() || null,
          forma_pago: String(row[36] || '').toUpperCase() === 'EFECTIVO' ? 'EFECTIVO' : 'BAC',
          activo: true,
          es_socio: false,
        })
      }
    }

    if (empleadosToImport.length === 0) {
      window.toast?.('No se encontraron empleados en el archivo', 'error')
      return
    }

    if (!confirm(`Se encontraron ${empleadosToImport.length} empleados.\n¿Importar al sistema? (se omitirán duplicados por identidad)`)) return

    let imported = 0, skipped = 0
    for (const emp of empleadosToImport) {
      // Check if already exists by identidad
      if (emp.identidad) {
        const existing = allEmpleados.find(e => e.identidad === emp.identidad)
        if (existing) { skipped++; continue }
      }
      // Generate code
      const maxCode = allEmpleados.reduce((m, e) => {
        const n = parseInt((e.codigo || '').replace('EMP-', ''))
        return isNaN(n) ? m : Math.max(m, n)
      }, imported)
      emp.codigo = 'EMP-' + String(maxCode + imported + 1).padStart(3, '0')

      const { error } = await getSb().from('empleados').insert(emp)
      if (!error) {
        imported++
        allEmpleados.push({ ...emp, id: 'temp' })
      }
    }

    window.toast?.(`Importados: ${imported} | Omitidos (duplicados): ${skipped}`, 'ok')
    await loadEmpleados()
  }
  input.click()
}


// ══════════════════════════════════════════════
// ═══  2. PLANILLA QUINCENAL  ═══
// ══════════════════════════════════════════════

window.initPlanilla = async () => {
  // Load IHSS config from DB
  try {
    const { data } = await getSb().from('config_planilla').select('*')
    if (data) {
      const cfg = {}
      for (const c of data) cfg[c.clave] = parseFloat(c.valor)
      window._configPlanilla = cfg
    }
  } catch(e) {}
  
  ensurePlanillaTabs()

  // Set default year/month
  const now = new Date()
  const selAnio = document.getElementById('pl-anio')
  selAnio.innerHTML = ''
  for (let y = now.getFullYear() - 1; y <= now.getFullYear() + 1; y++) {
    selAnio.innerHTML += `<option value="${y}" ${y === now.getFullYear() ? 'selected' : ''}>${y}</option>`
  }
  document.getElementById('pl-mes').value = now.getMonth() + 1
  document.getElementById('pl-quincena').value = now.getDate() <= 15 ? 'Q1' : 'Q2'

  // Load employees if not loaded
  if (allEmpleados.length === 0) loadEmpleados()
  ensureBonoLauncher()
  ensureBonoEduLauncher()
}

window.regenerarPlanilla = async () => {
  if (!currentPlanilla) return
  // Segunda barrera: ocultar el botón no alcanza si la función queda expuesta.
  if (currentPlanilla.estado === 'aprobada' || currentPlanilla.estado === 'pagada') {
    alert(`Esta planilla está ${currentPlanilla.estado} y no se puede regenerar.\n\n` +
      'Regenerar borraría el detalle de lo que realmente se pagó y lo recalcularía con los datos de hoy.\n\n' +
      'Si de verdad hay que modificarla, usá "Reabrir planilla": revierte la partida con un contra-asiento y repone los saldos.')
    return
  }
  // Se revisa ANTES de borrar: si no, se borraba el borrador y después no se podía generar.
  const _pagada = await _partidaPlanillaExistente(currentPlanilla.periodo, !!currentPlanilla.es_confidencial)
  if (_pagada) { _avisoQuincenaPagada(currentPlanilla.periodo, _pagada, 'regenerar esta planilla'); return }
  if (!confirm('¿Regenerar la planilla? Se borrarán los datos actuales y se recalculará todo.')) return
  
  // Delete existing details and header
  await getSb().from('detalle_planilla').delete().eq('planilla_id', currentPlanilla.id)
  await getSb().from('planillas').delete().eq('id', currentPlanilla.id)
  currentPlanilla = null
  currentDetalle = []
  document.getElementById('pl-existing').classList.add('hidden')
  document.getElementById('planilla-resultado').classList.add('hidden')
  
  // Re-generate
  await generarPlanilla()
}

window.generarPlanilla = async () => {
  const anio = parseInt(document.getElementById('pl-anio').value)
  const mes = parseInt(document.getElementById('pl-mes').value)
  const quincena = document.getElementById('pl-quincena').value
  const periodo = `${anio}-${String(mes).padStart(2, '0')}-${quincena}`

  const fechaInicio = new Date(anio, mes - 1, quincena === 'Q1' ? 1 : 16)
  const fechaFin = quincena === 'Q1'
    ? new Date(anio, mes - 1, 15)
    : new Date(anio, mes, 0) // last day of month

  // Check if planilla already exists
  const { data: existing } = await getSb().from('planillas').select('*').eq('periodo', periodo).eq('es_confidencial', planillaModoConf).maybeSingle()
  if (existing) {
    document.getElementById('pl-existing').classList.remove('hidden')
    document.getElementById('pl-existing-msg').textContent =
      `Ya existe una planilla para este período (estado: ${existing.estado}). Se cargará para edición.`

    // Regenerar BORRA el detalle guardado y recalcula con los datos de HOY:
    // fichas editadas, permisos nuevos, correcciones de cálculo. En una planilla
    // ya aprobada o pagada eso destruye el registro de lo que realmente se pagó,
    // sin forma de recuperarlo. Para deshacer una aprobada está "Reabrir", que
    // hace el contra-asiento y repone saldos.
    const _btnRegen = document.getElementById('btn-regenerar-planilla')
    if (_btnRegen) {
      const _cerrada = existing.estado === 'aprobada' || existing.estado === 'pagada'
      _btnRegen.style.display = _cerrada ? 'none' : ''
      if (_cerrada) {
        document.getElementById('pl-existing-msg').textContent =
          `Planilla ${existing.estado} — se muestra tal como se pagó. Para modificarla hay que Reabrirla primero.`
      }
    }
    currentPlanilla = existing
    // Load existing details
    const { data: det } = await getSb().from('detalle_planilla')
      .select('*').eq('planilla_id', existing.id).order('seccion').order('nombre')
    currentDetalle = det || []

    // ── Salvaguarda: un borrador NO se recalcula al cargar. Si desde que se generó cambió el
    // roster (ej. un empleado pasó a salario partido y ahora debe salir en esta planilla),
    // avisamos qué personas faltan para que el usuario regenere en vez de aprobar algo incompleto.
    // Solo en BORRADORES: una aprobada/pagada muestra lo que se pagó; compararla con
    // la gente de hoy tapaba el mensaje "se muestra tal como se pagó" con un aviso falso.
    if (existing.estado === 'borrador') try {
      if (allEmpleados.length === 0) {
        const { data: _emps } = await getSb().from('empleados').select('*').eq('activo', true).order('seccion').order('nombre')
        allEmpleados = _emps || []
      }
      const _split = e => ('es_split' in e) ? !!e.es_split : ((parseFloat(e.sueldo_confidencial) || 0) > (e.sueldo_mensual || 0))
      const _fullConf = e => !!e.planilla_confidencial && !_split(e)
      // Quien entró DESPUÉS de terminar la quincena no tenía por qué estar: en borradores
      // viejos el aviso salía con toda la gente contratada después (puro ruido).
      const _finISO = fechaFin.toLocaleDateString('en-CA')
      // Mismo roster que usa la generación: para la general viene de la base, porque
      // allEmpleados no trae a los de salario partido si el usuario no puede verlos
      // y el aviso de "faltantes" saldría equivocado.
      let _roster = allEmpleados
      if (!planillaModoConf) {
        const { data: _r } = await getSb().rpc('planilla_roster_general')
        if (_r) _roster = _r
      }
      const _esperados = _roster.filter(e => e.activo &&
        (!e.fecha_ingreso || String(e.fecha_ingreso).slice(0, 10) <= _finISO) &&
        (planillaModoConf ? (_fullConf(e) || _split(e)) : !_fullConf(e)))
      // La misma persona puede tener un registro nuevo (ficha recreada): se reconoce
      // por id, por identidad o por nombre, no solo por id.
      const _norm = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim().toLowerCase()
      const _idsBorrador = new Set(currentDetalle.map(d => d.empleado_id))
      const _nombresBorrador = new Set(currentDetalle.map(d => _norm(d.nombre)))
      const _identBorrador = new Set(_roster.filter(e => _idsBorrador.has(e.id) && e.identidad).map(e => String(e.identidad)))
      const _faltantes = _esperados.filter(e => !_idsBorrador.has(e.id) &&
        !(e.identidad && _identBorrador.has(String(e.identidad))) && !_nombresBorrador.has(_norm(e.nombre)))
      const _avisos = []
      if (_faltantes.length) _avisos.push(`no incluye a ${_faltantes.length} empleado(s) que hoy deberían estar: ${_faltantes.map(e => e.nombre).join(', ')}`)
      if (_avisos.length) {
        document.getElementById('pl-existing-msg').textContent = `⚠ Este borrador ${_avisos.join('; y ')}.${_faltantes.length ? ' Regenerá para actualizarlo.' : ''}`
        window.toast?.(`Borrador incompleto: ${_avisos.join('; ')}`, 'error')
      }
    } catch (e) { console.warn('chequeo roster borrador:', e) }

    renderPlanilla()
    return
  }

  document.getElementById('pl-existing').classList.add('hidden')

  // Quincena ya pagada (tiene partida) pero sin registro de planilla: no generar.
  const _pagada = await _partidaPlanillaExistente(periodo, planillaModoConf)
  if (_pagada) { _avisoQuincenaPagada(periodo, _pagada, 'generar esta planilla'); return }

  // ── Personal de la planilla ──
  // La general NO se arma con allEmpleados: el RLS oculta a los de salario partido
  // a quien no es super_admin/contador, y salían sin pagarse. Antes eso se resolvía
  // prohibiéndole generar; ahora el dato llega recortado desde la base.
  // planilla_roster_general() devuelve a todos los que van en la general y, a quien
  // no puede verlo, le quita el campo sueldo_confidencial: procesa a esa persona
  // como un empleado normal con su sueldo visible, que es lo que le corresponde acá.
  // El complemento se sigue pagando en la confidencial.
  let roster
  if (planillaModoConf) {
    if (allEmpleados.length === 0) {
      const { data } = await getSb().from('empleados').select('*').eq('activo', true).order('seccion').order('nombre')
      allEmpleados = data || []
    }
    roster = allEmpleados
  } else {
    const { data: rst, error: rErr } = await getSb().rpc('planilla_roster_general')
    if (rErr) {
      window.toast?.('No se pudo cargar el personal de la planilla: ' + rErr.message, 'error')
      return
    }
    roster = rst || []
    if (!roster.length) { window.toast?.('No hay empleados activos para la planilla', 'error'); return }
  }

  // Salario partido / confidencial. El campo sueldo_confidencial = sueldo REAL total.
  // Si supera al visible (sueldo_mensual), hay "complemento" = real − visible, que se paga en
  // la confidencial; el empleado sale en AMBAS planillas (visible en general, complemento en conf).
  // planilla_confidencial marcado SIN complemento = 100% confidencial (solo en la confidencial).
  // Quien no puede ver los montos confidenciales recibe el roster SIN
  // sueldo_confidencial, así que la comparación daría falso y esa persona quedaría
  // clasificada como 100% confidencial: se caería de la general, justo lo que hay
  // que evitar. Por eso la base manda la clasificación aparte, en es_split.
  const _esSplit = e => ('es_split' in e) ? !!e.es_split : ((parseFloat(e.sueldo_confidencial) || 0) > (e.sueldo_mensual || 0))
  const _esFullConf = e => !!e.planilla_confidencial && !_esSplit(e)
  const _complemento = e => Math.round(((parseFloat(e.sueldo_confidencial) || 0) - (e.sueldo_mensual || 0)) * 100) / 100

  // General: todos los que NO son 100% confidenciales (normales + partidos, con su sueldo visible).
  // Confidencial: los 100% confidenciales + los partidos (estos como complemento).
  const activos = planillaModoConf
    ? roster.filter(e => e.activo && (_esFullConf(e) || _esSplit(e)))
    : roster.filter(e => e.activo && !_esFullConf(e))
  if (planillaModoConf && !activos.length) { window.toast?.('No hay empleados confidenciales ni partidos', 'error'); return }

  // Ajustes MANUALES del período (ediciones que el usuario hizo al cuadrar). Se reaplican
  // sobre el cálculo automático para que NO se pierdan al regenerar. Solo contienen los
  // campos que el usuario realmente cambió (el resto se recalcula normal).
  const manualOverrides = {}
  try {
    const { data: ovs } = await getSb().from('planilla_overrides')
      .select('empleado_id, overrides').eq('periodo', periodo).eq('es_confidencial', planillaModoConf)
    for (const o of (ovs || [])) manualOverrides[o.empleado_id] = o.overrides || {}
  } catch (e) { console.warn('overrides manuales:', e) }

  // Create planilla header
  const { data: planilla, error: pErr } = await getSb().from('planillas').insert({
    periodo,
    fecha_inicio: fechaInicio.toISOString().slice(0, 10),
    fecha_fin: fechaFin.toISOString().slice(0, 10),
    estado: 'borrador',
    es_confidencial: planillaModoConf,
    created_by: window._currentProfile?.()?.auth_user_id || null
  }).select().single()

  if (pErr) { window.toast?.('Error creando planilla: ' + pErr.message, 'error'); return }
  currentPlanilla = planilla

  // Generate detail for each employee
  // Check for attendance data
  // Asistencia: preferir la base de datos (independiente de pestaña/refresh),
  // con respaldo a la variable en memoria si no hay datos guardados para el período.
  let asistencia = []
  try {
    if (window.resumenAsistenciaDesdeDB) {
      asistencia = await window.resumenAsistenciaDesdeDB(anio, mes, quincena) || []
    }
  } catch (e) { console.error('resumenAsistenciaDesdeDB:', e) }
  if (!asistencia.length) asistencia = window._asistenciaResumen || []
  // Sin asistencia, cada empleado cae al default de 15 días (quincena completa).
  // Eso convierte un olvido de importar en un sobrepago silencioso, así que se avisa.
  window._plSinAsistencia = !asistencia.length
  if (!asistencia.length) {
    window.toast?.(`⚠️ No hay asistencia guardada para ${periodo}: se pagarán 15 días a TODOS`, 'error')
  }

  // ── Cargar anticipos y trucha de cuentas 110301-XXX (NETEANDO cargos vs abonos) ──
  // Es un auxiliar: traemos débitos (cargos) Y créditos (abonos) del período y los neteamos
  // por rubro, para no cobrar dos veces algo que ya se saldó dentro de la misma quincena
  // (ej. un cargo de tarifas que luego se abona con un crédito).
  const ini = fechaInicio.toISOString().slice(0, 10)
  const fin = fechaFin.toISOString().slice(0, 10)

  // El filtro va EN LA CONSULTA, no en memoria.
  //
  // Antes se pedían TODAS las líneas históricas de las 64 subcuentas de 110301
  // y recién después se filtraba por fecha en JavaScript. PostgREST corta en
  // 1000 filas por defecto, y esa cuenta ya pasó las 1000: todo lo que caía
  // después del corte desaparecía del cálculo. El resultado era que a unos
  // empleados se les cobraban sus anticipos y a otros no, sin patrón aparente,
  // y peor cada quincena porque el histórico sigue creciendo.
  // En 2026-09-Q1 quedaron L. 31,118.76 sin cobrar por esto.
  //
  // `!inner` es obligatorio para poder filtrar por columnas de la tabla
  // relacionada: sin él, .eq('partida.estado', …) no filtra nada.
  const { data: lineasCxC, error: cxcErr } = await getSb().from('lineas_partida')
    .select('monto, tipo, cuenta_codigo, descripcion, partida:partidas_contables!inner(fecha_partida, estado)')
    .like('cuenta_codigo', '110301-%')
    .eq('partida.estado', 'aprobada')
    .gte('partida.fecha_partida', ini)
    .lte('partida.fecha_partida', fin)
    .limit(5000)
  if (cxcErr) {
    window.toast?.('No se pudieron leer los cargos CXC: ' + cxcErr.message, 'error')
    alert('⚠️ No se pudieron leer los cargos de las cuentas 110301 (anticipos, cafetería, trucha).\n\n' +
      cxcErr.message + '\n\nLa planilla se va a generar SIN esas deducciones. Revisá antes de aprobarla.')
  }
  // Si se llega al tope, algo quedó afuera otra vez. Avisar en vez de callar:
  // este bug estuvo cobrando de menos durante meses sin dar ninguna señal.
  if ((lineasCxC || []).length >= 5000) {
    alert('⚠️ La consulta de cargos CXC llegó al límite de 5000 líneas.\n' +
      'Puede que algunos anticipos no se estén descontando. Avisá para revisarlo.')
  }

  const cxcFiltradas = lineasCxC || []

  const cxcPorCuenta = {}
  for (const l of cxcFiltradas) {
    const cc = l.cuenta_codigo
    const desc = (l.descripcion || '').toUpperCase()
    // Saltar SOLO los abonos (créditos) que genera la propia planilla (desc "PLANILLA {periodo}"),
    // para no restar su propia recuperación. Un CARGO (débito) de adelanto que mencione "planilla"
    // en su glosa (ej. "ADELANTO PENDIENTE DE PLANILLA DE MAYO") SÍ se recupera.
    if (l.tipo === 'credito' && desc.includes('PLANILLA')) continue
    if (!cxcPorCuenta[cc]) cxcPorCuenta[cc] = { anticipos: 0, trucha: 0 }
    const monto = parseFloat(l.monto) || 0
    const signo = l.tipo === 'credito' ? -1 : 1   // crédito (abono) resta; débito (cargo) suma
    if (desc.includes('PRESTAMO') || desc.includes('PRÉSTAMO')) {
      // Préstamos se deducen por cuota, no como anticipo
    } else if (desc.includes('TRUCHA')) {
      cxcPorCuenta[cc].trucha += signo * monto
    } else {
      cxcPorCuenta[cc].anticipos += signo * monto
    }
  }
  // No permitir netos negativos: si los abonos del período superan los cargos, no se deduce
  // nada de ese rubro (el saldo a favor no se suma al sueldo).
  for (const cc in cxcPorCuenta) {
    cxcPorCuenta[cc].anticipos = Math.max(0, Math.round(cxcPorCuenta[cc].anticipos * 100) / 100)
    cxcPorCuenta[cc].trucha = Math.max(0, Math.round(cxcPorCuenta[cc].trucha * 100) / 100)
  }

  // ── ARRASTRE: lo que quedó sin cobrar en quincenas anteriores ──
  // El cálculo de arriba solo mira los cargos FECHADOS en esta quincena. Lo que el piso de
  // L.1 difirió (ej. David en 2026-09: L 1,191.61) o cargos que se colaron (trucha que no
  // se le descontó a nadie) nunca se volvían a cobrar. Ahora, por empleado:
  //   pendiente previo = cargos de su CXC desde ARRASTRE_DESDE hasta el día anterior a esta
  //                      quincena − lo que ya se le dedujo (anticipos + trucha) en planillas
  //                      APROBADAS de ese tramo (general y confidencial).
  // Solo cuenta a favor del cobro: si se le dedujo de más, no se le devuelve aquí (eso es
  // un ajuste a revisar). Préstamos no entran: van por cuota.
  const arrastrePorCuenta = ARRASTRE_OMITIR.has(periodo) ? { desde: '', pendiente: {}, error: null } : await _arrastreCxC(ini)

  // ── Validación: cuentas CXC con cargos que NINGÚN empleado tiene asignada en su ficha ──
  // Caza desajustes como el de Jonathan (cargos en 110301-040 pero la ficha apuntaba a otra
  // cuenta): esos anticipos/trucha no se descontarían a nadie. Avisa antes de continuar.
  try {
    const cuentasEmpleados = new Set((allEmpleados || []).filter(e => e.cuenta_cxc).map(e => String(e.cuenta_cxc)))
    const huerfanas = Object.entries(cxcPorCuenta)
      .filter(([cc, v]) => (v.anticipos + v.trucha) > 0.005 && !cuentasEmpleados.has(String(cc)))
      .map(([cc, v]) => ({ cc, monto: Math.round((v.anticipos + v.trucha) * 100) / 100 }))
    if (huerfanas.length) {
      const nombres = {}
      try {
        const { data: cat } = await getSb().from('catalogo_cuentas').select('codigo, nombre').in('codigo', huerfanas.map(h => h.cc))
        ;(cat || []).forEach(c => { nombres[c.codigo] = c.nombre })
      } catch (_) { /* sin nombres, se muestra solo el código */ }
      const detalle = huerfanas.map(h => `• ${h.cc}${nombres[h.cc] ? ' — ' + nombres[h.cc] : ''}: L. ${fmt(h.monto)}`).join('\n')
      console.warn('CXC con cargos sin empleado asignado (no se descontarán):', huerfanas)
      alert('⚠️ ATENCIÓN — Cuentas CXC con cargos que NINGÚN empleado tiene asignada en su ficha.\n' +
        'Esos anticipos/trucha NO se descontarán hasta corregir la cuenta CXC del empleado:\n\n' +
        detalle +
        '\n\nRevisá la cuenta CXC en la ficha de esos empleados y regenerá la planilla.')
    }
  } catch (e) { console.warn('validación CXC:', e) }

  // Cargar préstamos activos
  const _prestSinCuota = []   // préstamos con saldo que no se van a descontar
  const { data: prestamosActivos, error: prestErr } = await getSb().from('prestamos_empleados')
    .select('empleado_id, cuota_quincenal, saldo, activo, fecha_primera_deduccion, tipo, descripcion')
    .eq('activo', true).eq('tipo', 'prestamo')
  if (prestErr) { console.warn('Error leyendo préstamos:', prestErr.message); window.toast?.('Aviso: no se pudieron leer préstamos → ' + prestErr.message, 'error') }

  // Overrides SALARIALES (sin deducciones) derivados de la asistencia, a una base de sueldo dada.
  // Se usa en la general (base = sueldo visible) y en el complemento confidencial (base =
  // complemento), para que el complemento refleje días, vacaciones, incapacidad y HE a su tasa.
  const overridesSalariales = (e, ast, base) => {
    const ov = {}
    if (!ast) { ov.dias_trabajados = 15; return ov }
    // La quincena son 15 días (sueldo / 30): en una incapacidad de quincena completa de un
    // mes de 31 días, el día 16 no se paga aparte (reparte el pago de la empresa entre 15).
    const incapCal = ast.diasIncapacidad || 0
    const factorIncap = incapCal > 15 ? 15 / incapCal : 1
    ov.horas_extra = Math.round((ast.heNeto || 0) / 60 * 100) / 100
    const rate = (base || 0) / 30
    const diasPagados = ast.diasPagados ?? ast.diasTrabajados ?? 15
    if (e.es_socio) { ov.dias_trabajados = diasPagados; return ov }
    const vacTotal = ast.diasPermisoVac || 0
    const sinGoce = ast.diasPermisoSinGoce || 0
    const noTrabajados = (ast.minNoTrabajados || 0) / 60 / 8
    const incapDias = Math.min(incapCal, 15)
    const incapEmpresa = (ast.diasIncapEmpresa || 0) * factorIncap
    // Día con entrada pero SIN salida y SIN permiso que lo justifique → penalidad fija de ½ día.
    const PENAL_SIN_SALIDA_DIAS = 0.5
    const penalSinSalida = (ast.diasSinSalidaPenal || 0) * PENAL_SIN_SALIDA_DIAS
    // "A cuenta de vacaciones" SIEMPRE paga el día y lo descuenta del saldo, aunque éste
    // quede negativo (adelanto contra vacaciones futuras: ej. empleado con pocos meses).
    // El saldo se compensa solo cuando se le acreditan los días ganados (Sumar días) y se
    // muestra en rojo en el módulo de vacaciones. La rebaja real ocurre al aprobar.
    const diasCubiertos = vacTotal
    ov.dias_trabajados = Math.max(0, Math.round((diasPagados - vacTotal - sinGoce - noTrabajados - incapDias - penalSinSalida) * 100) / 100)
    if (diasCubiertos > 0) ov.vacaciones = Math.round(diasCubiertos * rate * 100) / 100
    if (incapEmpresa > 0) ov.incapacidad = Math.round(incapEmpresa * rate * 100) / 100
    return ov
  }

  // Asistencia del empleado. Sin marcas en el reloj cae a 15 días, salvo que esté incapacitado:
  // las incapacidades vienen de los permisos, no del reloj (el incapacitado justamente no marca).
  let incapacidadesPeriodo = []
  try {
    const { data, error } = await getSb().from('permisos_empleados').select('*').eq('eliminado', false).eq('tipo', 'incapacidad')
    if (error) throw error
    incapacidadesPeriodo = data || []
  } catch (err) { window.toast?.('Aviso: no se pudieron leer las incapacidades → ' + err.message + '. Revisá a quien no tenga marcas.', 'error') }
  // Quien no aparece por ningún lado cae al valor por omisión de 15 días
  // pagados como trabajados. Con permisos o incapacidad ya está cubierto; sin
  // nada, es un empleado del que no se sabe NADA en toda la quincena y hay que
  // mirarlo a mano, porque el sobrepago es silencioso (el neto no lo delata).
  window._plSinRastro = []
  const asistenciaDe = (e) => {
    const a = asistencia.find(x => x.empleado_id === e.id)
    if (a) return a
    const inc = window._incapacidadEnPeriodo?.(e.id, e.nombre, incapacidadesPeriodo, ini, fin)
    if (inc?.dias) return { diasPagados: 15, diasIncapacidad: inc.dias, diasIncapEmpresa: inc.empresa }
    window._plSinRastro.push(e.nombre)
    return null
  }

  // Salario partido: el faltante de ANTICIPOS que la general no alcanzó a cobrar (por el piso
  // de L.1) se corre al complemento confidencial para cobrarlo contra el sueldo oculto. Solo
  // anticipos — la trucha y los préstamos se cobran completos en la general. Requiere que la
  // planilla GENERAL del período ya exista (se genera antes que la confidencial).
  const anticipoRecuperadoGeneral = {}
  let puedeCorrerFaltante = false   // solo true si confirmamos qué recuperó la general (evita cobro doble)
  if (planillaModoConf) {
    const { data: plGen } = await getSb().from('planillas')
      .select('id').eq('periodo', periodo).eq('es_confidencial', false).maybeSingle()
    if (!plGen) {
      window.toast?.('Aviso: no hay planilla GENERAL de este período. El faltante de anticipos NO se correrá al complemento confidencial (genera primero la general).', 'error')
    } else {
      const { data: detGen, error: dgErr } = await getSb().from('detalle_planilla')
        .select('empleado_id, anticipos').eq('planilla_id', plGen.id)
      if (dgErr) {
        window.toast?.('Aviso: no se pudo leer el detalle de la planilla general → ' + dgErr.message + '. El faltante de anticipos NO se correrá.', 'error')
      } else {
        for (const dg of (detGen || [])) anticipoRecuperadoGeneral[dg.empleado_id] = parseFloat(dg.anticipos) || 0
        puedeCorrerFaltante = true
      }
    }
  }

  const _arrastreAplicado = []   // [{ nombre, anticipos, trucha }] para el aviso al terminar
  const detalles = activos.map(e => {
    const overrides = {}
    // Complemento confidencial: empleado partido en la planilla confidencial. Paga solo la
    // porción oculta (real − visible), ESPEJANDO el cálculo salarial de la general (días,
    // vacaciones, incapacidad y HE) pero a la tasa del complemento. Sin IHSS, vecinal ni
    // deducciones (todo eso va en la general sobre el sueldo visible).
    if (planillaModoConf && _esSplit(e)) {
      const astC = asistenciaDe(e)
      const empComp = { ...e, sueldo_mensual: _complemento(e), planilla_confidencial: true }
      // Faltante de anticipos no cobrado en la general = adelanto original (del auxiliar CXC)
      // − lo que la general efectivamente recuperó. Se carga aquí como anticipo y se cobra
      // contra el sueldo oculto; si ni el oculto alcanza, el piso de L.1 difiere el resto.
      const adelOriginal = (e.cuenta_cxc && cxcPorCuenta[e.cuenta_cxc]) ? (cxcPorCuenta[e.cuenta_cxc].anticipos || 0) : 0
      const recupGeneral = anticipoRecuperadoGeneral[e.id] || 0
      const faltanteAnt = puedeCorrerFaltante ? Math.max(0, Math.round((adelOriginal - recupGeneral) * 100) / 100) : 0
      const ovComp = { ...overridesSalariales(e, astC, _complemento(e)) }
      if (faltanteAnt > 0) ovComp.anticipos = faltanteAnt
      return calcularDetalleEmpleado(empComp, planilla.id, { ...ovComp, ...(manualOverrides[e.id] || {}) })
    }
    // Asistencia (general): salario sobre el sueldo visible + deducción por tardanza.
    const ast = asistenciaDe(e)
    if (ast) {
      Object.assign(overrides, overridesSalariales(e, ast, e.sueldo_mensual))
      if (ast.tardeDeducir > 0) {
        const valorMinuto = (e.sueldo_mensual || 0) / 30 / 8 / 60
        overrides.otras_deducciones = Math.round(ast.tardeDeducir * valorMinuto * 100) / 100
      }
    }
    // Anticipos y trucha desde CXC
    if (e.cuenta_cxc && cxcPorCuenta[e.cuenta_cxc]) {
      const cxc = cxcPorCuenta[e.cuenta_cxc]
      overrides.anticipos = Math.round(cxc.anticipos * 100) / 100
      overrides.trucha = Math.round(cxc.trucha * 100) / 100
    }
    // + lo que quedó pendiente de quincenas anteriores (ver _arrastreCxC)
    const arr = e.cuenta_cxc && arrastrePorCuenta.pendiente[e.cuenta_cxc]
    if (arr && (arr.anticipos > 0 || arr.trucha > 0)) {
      overrides.anticipos = Math.round(((overrides.anticipos || 0) + arr.anticipos) * 100) / 100
      overrides.trucha = Math.round(((overrides.trucha || 0) + arr.trucha) * 100) / 100
      _arrastreAplicado.push({ nombre: e.nombre, anticipos: arr.anticipos, trucha: arr.trucha })
    }
    // Préstamos: sumar la cuota de TODOS los préstamos activos del empleado cuya 1ª
    // deducción ya cae dentro de este período (≤ fin). Un empleado puede tener varios.
    const prestamosEmp = (prestamosActivos || []).filter(p => p.empleado_id === e.id)
    let totalCuotaPrest = 0
    for (const prestamo of prestamosEmp) {
      const fpd = (prestamo.fecha_primera_deduccion || '').slice(0, 10)  // normaliza por si trae hora
      if (fpd && fpd > fin) continue
      const cuota = parseFloat(prestamo.cuota_quincenal) || 0
      const saldoPrest = parseFloat(prestamo.saldo) || 0
      totalCuotaPrest += Math.min(cuota, saldoPrest)
    }
    if (totalCuotaPrest > 0) overrides.cxc = Math.round(totalCuotaPrest * 100) / 100
    // Aviso: préstamos con saldo que NO se van a descontar por tener cuota en
    // cero. Quedan activos para siempre sin que nadie lo note. Los tipos que se
    // liquidan en la planilla de bono no cuentan: van sin cuota por diseño.
    for (const pr of prestamosEmp) {
      const t = pr.tipo || 'prestamo'
      if (t === 'prestaciones' || t === 'adelanto_aguinaldo' || t === 'adelanto_catorceavo') continue
      const fpd2 = (pr.fecha_primera_deduccion || '').slice(0, 10)
      if (fpd2 && fpd2 > fin) continue
      if ((parseFloat(pr.cuota_quincenal) || 0) <= 0 && (parseFloat(pr.saldo) || 0) > 0) {
        _prestSinCuota.push(`${e.nombre} · ${pr.descripcion || 'préstamo'} · saldo L.${fmt(pr.saldo)}`)
      }
    }
    // En la planilla GENERAL, un empleado partido se trata como normal (IHSS/vecinal sobre el
    // sueldo visible), aunque tenga marcada la casilla confidencial (esa solo aplica a la conf).
    const eCalc = (!planillaModoConf && e.planilla_confidencial) ? { ...e, planilla_confidencial: false } : e
    // Reaplicar los ajustes manuales del usuario (solo los campos editados) sobre lo automático.
    Object.assign(overrides, manualOverrides[e.id] || {})
    return calcularDetalleEmpleado(eCalc, planilla.id, overrides)
  })

  // Insert all details (recuperando el id generado por la BD para poder editarlos luego)
  const { data: detInsertados, error: dErr } = await getSb().from('detalle_planilla').insert(detalles).select()
  if (dErr) { window.toast?.('Error generando detalle: ' + dErr.message, 'error'); return }

  if (_prestSinCuota.length) {
    window._plPrestSinCuota = _prestSinCuota
    window.toast?.(`⚠️ ${_prestSinCuota.length} préstamo(s) con saldo NO se descontaron: les falta la cuota quincenal`, 'error')
    console.warn('Préstamos activos sin cuota (no se descuentan):\n · ' + _prestSinCuota.join('\n · '))
  } else {
    window._plPrestSinCuota = null
  }

  currentDetalle = detInsertados || detalles
  // Update planilla totals
  await actualizarTotalesPlanilla()
  renderPlanilla()
  window.toast?.(`Planilla ${periodo} generada con ${detalles.length} empleados`, 'ok')

  // Aviso del arrastre: qué se está cobrando de quincenas anteriores y a quién, para
  // revisarlo ANTES de aprobar (se puede ajustar con ✏️ en la fila del empleado).
  if (arrastrePorCuenta.error) {
    alert('⚠️ No se pudo calcular lo pendiente de quincenas anteriores:\n' + arrastrePorCuenta.error +
      '\n\nLa planilla quedó SOLO con los cargos de esta quincena.')
  } else if (_arrastreAplicado.length) {
    const tot = _arrastreAplicado.reduce((s, a) => s + a.anticipos + a.trucha, 0)
    const lista = _arrastreAplicado
      .sort((a, b) => (b.anticipos + b.trucha) - (a.anticipos + a.trucha))
      .map(a => `• ${a.nombre}: L. ${fmt(a.anticipos + a.trucha)}` +
        (a.anticipos > 0 && a.trucha > 0 ? ` (anticipos ${fmt(a.anticipos)} · trucha ${fmt(a.trucha)})` : a.trucha > 0 ? ' (trucha)' : ''))
      .join('\n')
    console.info('Arrastre de quincenas anteriores:', _arrastreAplicado)
    alert(`Se agregó lo pendiente de quincenas anteriores (desde ${arrastrePorCuenta.desde}):\n\n${lista}\n\n` +
      `Total: L. ${fmt(tot)} en ${_arrastreAplicado.length} empleado(s).\n` +
      'Ya va sumado en Anticipos / Trucha. Revisalo antes de aprobar; si algo no corresponde, ajustalo con ✏️.')
  }
}

// ── EMPAREJAR PENDIENTES DE CXC (saldos que vienen del sistema contable anterior) ──
// Al estrenar el arrastre salieron pendientes grandes que no son de Contamax sino del
// sistema anterior. Esto arma una partida que los cancela: HABER a la CXC de cada
// empleado por su pendiente, DEBE a una cuenta que elige el usuario (la línea va sin
// cuenta). Se abre en el editor de partidas sin guardar nada: ahí se revisa, se quita
// lo que sí haya que cobrar y se elige la cuenta.
// La fecha es el día ANTERIOR a la quincena: así el arrastre ve el abono y no lo cobra.
// Las glosas no dicen PLANILLA (el arrastre las ignoraría) ni PRESTAMO.
window.emparejarPendientesCxC = async () => {
  if (window._currentProfile?.()?.rol !== 'super_admin') { window.toast?.('Solo super_admin', 'error'); return }
  const anio = parseInt(document.getElementById('pl-anio').value)
  const mes = parseInt(document.getElementById('pl-mes').value)
  const quincena = document.getElementById('pl-quincena').value
  const iniDef = `${anio}-${String(mes).padStart(2, '0')}-${quincena === 'Q1' ? '01' : '16'}`
  const hasta = (prompt('Emparejar lo pendiente de CxC cargado ANTES de esta fecha (AAAA-MM-DD).\n' +
    'Por defecto, el inicio de la quincena seleccionada:', iniDef) || '').trim()
  if (!hasta) return
  if (!/^\d{4}-\d{2}-\d{2}$/.test(hasta)) { window.toast?.('Fecha inválida (AAAA-MM-DD)', 'error'); return }

  if (!allEmpleados.length) {
    const { data } = await getSb().from('empleados').select('*').eq('activo', true).order('seccion').order('nombre')
    allEmpleados = data || []
  }
  window.toast?.('Calculando pendientes…', 'info')
  const res = await _arrastreCxC(hasta)
  if (res.error) { alert('No se pudo calcular: ' + res.error); return }
  // Solo cuentas asignadas a un empleado: en el rango 110301 también hay cuentas que no
  // son de nadie (ej. 110301-062 IMPUESTO VECINAL PAGADO Y DEDUCIDO), que no se cobran
  // por planilla y no deben emparejarse.
  const ctasEmpleados = new Set(allEmpleados.filter(e => e.cuenta_cxc).map(e => String(e.cuenta_cxc)))
  const cuentas = Object.entries(res.pendiente).filter(([cc, p]) => p.anticipos + p.trucha > 0.005 && ctasEmpleados.has(String(cc)))
  if (!cuentas.length) { alert(`No hay pendientes de CxC de empleados antes del ${hasta} (desde ${res.desde}).`); return }

  // Catálogo: id y nombre de cada CXC
  let cat = (window.catalogoCuentas || []).filter(c => cuentas.some(([cc]) => cc === c.codigo))
  if (cat.length < cuentas.length) {
    const { data } = await getSb().from('catalogo_cuentas').select('id, codigo, nombre').in('codigo', cuentas.map(([cc]) => cc))
    cat = data || []
  }
  const porCod = Object.fromEntries(cat.map(c => [c.codigo, c]))
  const nombreEmp = (cc) => (allEmpleados.find(e => String(e.cuenta_cxc) === String(cc))?.nombre || '').toUpperCase()

  const fechaP = new Date(hasta + 'T12:00:00'); fechaP.setDate(fechaP.getDate() - 1)
  const fecha = fechaP.toLocaleDateString('en-CA')
  let n = 0
  const lineas = []
  let total = 0
  const faltanCuenta = []
  for (const [cc, p] of cuentas.sort((a, b) => (b[1].anticipos + b[1].trucha) - (a[1].anticipos + a[1].trucha))) {
    const c = porCod[cc]
    if (!c) { faltanCuenta.push(cc); continue }
    const quien = nombreEmp(cc) || c.nombre
    const base = { cuenta_id: c.id, cuenta_codigo: c.codigo, cuenta_nombre: c.nombre, tipo: 'credito', centro_costo_id: '', aplica_fiscal: false }
    if (p.anticipos > 0.005) lineas.push({ ...base, id: ++n, monto: p.anticipos, descripcion: `AJUSTE SALDO SISTEMA ANTERIOR · ${quien}` })
    if (p.trucha > 0.005) lineas.push({ ...base, id: ++n, monto: p.trucha, descripcion: `AJUSTE SALDO SISTEMA ANTERIOR TRUCHA · ${quien}` })
    total += p.anticipos + p.trucha
  }
  total = Math.round(total * 100) / 100
  lineas.unshift({ id: ++n, cuenta_id: '', cuenta_codigo: '', cuenta_nombre: '', tipo: 'debito', monto: total, centro_costo_id: '',
    descripcion: 'SALDOS CXC EMPLEADOS DEL SISTEMA ANTERIOR — ELEGÍ LA CUENTA', aplica_fiscal: false })

  const ok = confirm(`Se va a armar una partida (sin guardar todavía) con fecha ${fecha}:\n\n` +
    `• DEBE L. ${fmt(total)} a la cuenta que elijas\n` +
    `• HABER a ${lineas.length - 1} línea(s) de CxC de ${cuentas.length - faltanCuenta.length} empleado(s)\n` +
    (faltanCuenta.length ? `\n⚠ Sin cuenta en el catálogo (no van): ${faltanCuenta.join(', ')}\n` : '') +
    `\nEn el editor: elegí la cuenta del DEBE, quitá las líneas que SÍ haya que cobrar ` +
    `(y bajá el DEBE en lo mismo), guardá y aprobá. Después regenerá la planilla.\n\n¿Abrir la partida?`)
  if (!ok) return
  window._prefillPartida = { lineas, fecha, descripcion: `EMPAREJAR SALDOS CXC EMPLEADOS (SISTEMA ANTERIOR) AL ${fecha}` }
  window._origenPartida = { view: 'planilla', label: 'Planilla quincenal' }
  if (typeof window.nuevaPartida === 'function') window.nuevaPartida()
  else window.showView?.('partida-nueva', 'Nueva partida')
}

// ── Utilidades comunes de las herramientas de CxC ──
function _plQuincenaSel() {
  const anio = parseInt(document.getElementById('pl-anio').value)
  const mes = parseInt(document.getElementById('pl-mes').value)
  const q = document.getElementById('pl-quincena').value
  const ini = `${anio}-${String(mes).padStart(2, '0')}-${q === 'Q1' ? '01' : '16'}`
  const d = new Date(ini + 'T12:00:00'); d.setDate(d.getDate() - 1)
  return { ini, diaAntes: d.toLocaleDateString('en-CA') }
}
async function _plAsegurarEmpleados() {
  if (!allEmpleados.length) {
    const { data } = await getSb().from('empleados').select('*').eq('activo', true).order('seccion').order('nombre')
    allEmpleados = data || []
  }
}
async function _plCuentasCat(codigos) {
  const { data } = await getSb().from('catalogo_cuentas').select('id, codigo, nombre').in('codigo', [...new Set(codigos)])
  return Object.fromEntries((data || []).map(c => [c.codigo, c]))
}

// ── 1) PRÉSTAMOS SIN PARTIDA ──
// Préstamos (tipo 'prestamo') que se registraron "sin asiento": la planilla les descuenta la
// cuota y ABONA la CXC del empleado, pero el desembolso nunca se CARGÓ ahí, así que el
// auxiliar queda a favor del empleado (ej. David: L 6,110.87 de junio). Esto arma la
// partida que carga cada préstamo a su CXC; el HABER lo elige el usuario (de dónde salió
// la plata, o el impuesto vecinal por pagar si el "préstamo" era el vecinal). Se abre en
// el editor sin guardar. Las glosas dicen PRESTAMO: el arrastre las ignora (van por cuota).
window.prestamosSinPartida = async () => {
  if (window._currentProfile?.()?.rol !== 'super_admin') { window.toast?.('Solo super_admin', 'error'); return }
  await _plAsegurarEmpleados()
  window.toast?.('Buscando préstamos sin partida…', 'info')
  const sb = getSb()
  const { data: prest, error } = await sb.from('prestamos_empleados')
    .select('id, empleado_id, descripcion, monto_original, fecha_prestamo, tipo, activo, saldo')
    .eq('tipo', 'prestamo').order('fecha_prestamo')
  if (error) { alert('No se pudieron leer los préstamos: ' + error.message); return }
  const empPorId = Object.fromEntries(allEmpleados.map(e => [e.id, e]))
  const conCta = (prest || []).filter(p => empPorId[p.empleado_id]?.cuenta_cxc)
  const cuentas = [...new Set(conCta.map(p => empPorId[p.empleado_id].cuenta_cxc))]
  if (!cuentas.length) { alert('No hay préstamos de empleados con cuenta CXC.'); return }
  // Cargos de préstamo en esas CXC (aprobados y en borrador)
  const lineas = []
  for (let i = 0; i < cuentas.length; i += 50) {
    for (let d = 0; ; d += 1000) {
      const { data, error: e2 } = await sb.from('lineas_partida')
        .select('id, cuenta_codigo, monto, tipo, descripcion, partida:partidas_contables!inner(numero_partida, fecha_partida, estado)')
        .in('cuenta_codigo', cuentas.slice(i, i + 50)).eq('tipo', 'debito').ilike('descripcion', '%PRESTAMO%')
        .order('id').range(d, d + 999)
      if (e2) { alert('Error leyendo partidas: ' + e2.message); return }
      lineas.push(...(data || []))
      if (!data || data.length < 1000) break
    }
  }
  const usada = new Set()
  const dias = (a, b) => Math.abs((new Date(a) - new Date(b)) / 86400000)
  const sinPartida = [], enBorrador = []
  for (const p of conCta) {
    const cc = empPorId[p.empleado_id].cuenta_cxc
    const cand = lineas.filter(l => !usada.has(l.id) && l.cuenta_codigo === cc &&
      Math.abs((+l.monto) - (+p.monto_original)) < 0.01 && dias(l.partida.fecha_partida, p.fecha_prestamo) <= 45)
    const apr = cand.find(l => l.partida.estado === 'aprobada')
    const bor = cand.find(l => l.partida.estado !== 'aprobada' && l.partida.estado !== 'anulada')
    if (apr) { usada.add(apr.id); continue }
    if (bor) { usada.add(bor.id); enBorrador.push({ p, n: bor.partida.numero_partida }); continue }
    sinPartida.push(p)
  }
  const nom = p => empPorId[p.empleado_id]?.nombre || '?'
  const aviso = enBorrador.length
    ? `\n\nEstos SÍ tienen partida pero en BORRADOR (aprobalas, no van acá):\n` +
      enBorrador.map(x => `• #${x.n} ${nom(x.p)} · L. ${fmt(x.p.monto_original)} · ${x.p.descripcion || ''}`).join('\n')
    : ''
  if (!sinPartida.length) { alert('Todos los préstamos tienen su partida.' + aviso); return }
  const cat = await _plCuentasCat(sinPartida.map(p => empPorId[p.empleado_id].cuenta_cxc))
  let n = 0, total = 0
  const lin = []
  for (const p of sinPartida) {
    const c = cat[empPorId[p.empleado_id].cuenta_cxc]
    if (!c) continue
    const m = Math.round((+p.monto_original) * 100) / 100
    total += m
    lin.push({ id: ++n, cuenta_id: c.id, cuenta_codigo: c.codigo, cuenta_nombre: c.nombre, tipo: 'debito', monto: m, centro_costo_id: '',
      descripcion: `PRESTAMO ${nom(p).toUpperCase()} - ${(p.descripcion || '').toUpperCase()} · DEL ${String(p.fecha_prestamo || '').slice(0, 10)} (REGISTRADO SIN PARTIDA)`, aplica_fiscal: false })
  }
  total = Math.round(total * 100) / 100
  lin.push({ id: ++n, cuenta_id: '', cuenta_codigo: '', cuenta_nombre: '', tipo: 'credito', monto: total, centro_costo_id: '',
    descripcion: 'CONTRAPARTIDA PRESTAMOS SIN PARTIDA — ELEGÍ LA CUENTA (de dónde salió el dinero)', aplica_fiscal: false })
  const ok = confirm(`Préstamos sin partida: ${sinPartida.length}, total L. ${fmt(total)}\n\n` +
    sinPartida.map(p => `• ${nom(p)} · L. ${fmt(p.monto_original)} · ${p.descripcion || ''} (${String(p.fecha_prestamo || '').slice(0, 10)})`).join('\n') +
    aviso +
    `\n\nSe abre la partida (sin guardar): DEBE a la CXC de cada empleado y HABER en una línea sin cuenta. ` +
    `Elegí la cuenta de donde salió el dinero. Si algún "préstamo" es el impuesto vecinal, separá su HABER a la cuenta del vecinal por pagar.\n\n¿Abrir la partida?`)
  if (!ok) return
  window._prefillPartida = { lineas: lin, fecha: new Date().toLocaleDateString('en-CA'), descripcion: 'PRESTAMOS A EMPLEADOS REGISTRADOS SIN PARTIDA' }
  window._origenPartida = { view: 'planilla', label: 'Planilla quincenal' }
  if (typeof window.nuevaPartida === 'function') window.nuevaPartida()
}

// ── 2) PENDIENTES → PRÉSTAMO ──
// Lo que quedó sin cobrar (arrastre) se pasa a un préstamo con cuota, para no dejar al
// empleado en neto L.1 varias quincenas. Por cada empleado elegido:
//   · partida APROBADA de reclasificación dentro de su misma CXC (neto cero en el saldo):
//       DEBE  "PRESTAMO … PENDIENTES PASADOS A PRESTAMO" (el arrastre ignora PRESTAMO)
//       HABER "AJUSTE PENDIENTES CONVERTIDOS EN CUOTAS"  (sin la palabra PRESTAMO: el arrastre lo toma como abono)
//     con fecha el día anterior a la quincena, así el arrastre deja de cobrarlo;
//   · préstamo sin asiento por ese monto, con la cuota elegida, desde la quincena elegida.
// Las cuotas que descuente la planilla abonan la CXC y el auxiliar queda neto.
window.pendientesAPrestamo = async () => {
  if (window._currentProfile?.()?.rol !== 'super_admin') { window.toast?.('Solo super_admin', 'error'); return }
  await _plAsegurarEmpleados()
  const { ini, diaAntes } = _plQuincenaSel()
  window.toast?.('Calculando pendientes…', 'info')
  const res = await _arrastreCxC(ini)
  if (res.error) { alert('No se pudo calcular: ' + res.error); return }
  const filas = allEmpleados
    .filter(e => e.cuenta_cxc && res.pendiente[e.cuenta_cxc])
    .map(e => { const p = res.pendiente[e.cuenta_cxc], r = v => Math.round(v * 100) / 100, a = r(p.anticipos), t = r(p.trucha); return { e, anticipos: a, trucha: t, total: r(a + t) } })
    .filter(f => f.total > 0.005)
    .sort((a, b) => b.total - a.total)
  if (!filas.length) { alert(`No hay pendientes de CxC antes del ${ini}.`); return }

  document.getElementById('pl-pend-prest')?.remove()
  const ov = document.createElement('div')
  ov.id = 'pl-pend-prest'
  ov.className = 'modal-backdrop open'
  ov.innerHTML = `
    <div class="modal" style="width:760px">
      <div class="modal-title">Pasar pendientes a préstamo</div>
      <div style="font-size:12px;color:var(--text3);margin-bottom:10px">Lo cargado desde ${res.desde} hasta el ${diaAntes} que no se descontó.
        Marcá a quién pasarlo a préstamo y la cuota. La 1ª cuota cae en la quincena que empieza el ${ini}. Los que no marques se cobran completos por arrastre.</div>
      <div style="max-height:55vh;overflow:auto"><table style="width:100%;font-size:13px">
        <thead><tr><th></th><th>Empleado</th><th style="text-align:right">Pendiente</th><th style="text-align:right">Cuota quincenal</th><th style="text-align:right">Cuotas</th></tr></thead>
        <tbody>${filas.map((f, i) => `<tr>
          <td><input type="checkbox" data-i="${i}" ${f.total >= 1000 ? 'checked' : ''}></td>
          <td>${f.e.nombre}</td>
          <td style="text-align:right;font-family:var(--mono)">${fmt(f.total)}</td>
          <td style="text-align:right"><input type="number" data-c="${i}" value="${Math.min(f.total, 1000).toFixed(2)}" min="1" step="50" style="width:110px;text-align:right"></td>
          <td style="text-align:right" data-n="${i}"></td></tr>`).join('')}</tbody>
      </table></div>
      <div class="modal-actions" style="margin-top:14px">
        <button class="btn btn-ghost" id="pl-pp-cancel">Cancelar</button>
        <button class="btn btn-gold" id="pl-pp-ok">Pasar a préstamo</button>
      </div>
    </div>`
  document.body.appendChild(ov)
  const pintarN = () => filas.forEach((f, i) => {
    const c = parseFloat(ov.querySelector(`[data-c="${i}"]`).value) || 0
    ov.querySelector(`[data-n="${i}"]`).textContent = c > 0 ? Math.ceil(f.total / c) : '—'
  })
  ov.addEventListener('input', pintarN); pintarN()
  ov.querySelector('#pl-pp-cancel').onclick = () => ov.remove()
  ov.querySelector('#pl-pp-ok').onclick = async () => {
    const elegidos = filas.map((f, i) => ({ ...f, cuota: Math.round((parseFloat(ov.querySelector(`[data-c="${i}"]`).value) || 0) * 100) / 100,
      sel: ov.querySelector(`[data-i="${i}"]`).checked })).filter(f => f.sel)
    if (!elegidos.length) { window.toast?.('No marcaste a nadie', 'info'); return }
    if (elegidos.some(f => !(f.cuota > 0))) { window.toast?.('Cada préstamo necesita una cuota mayor que cero', 'error'); return }
    if (!confirm(`Se va a:\n• crear ${elegidos.length} préstamo(s) por L. ${fmt(elegidos.reduce((s, f) => s + f.total, 0))}\n` +
      `• registrar la partida de reclasificación (aprobada, fecha ${diaAntes}, no cambia el saldo de nadie)\n\n` +
      elegidos.map(f => `• ${f.e.nombre}: L. ${fmt(f.total)} en cuotas de L. ${fmt(f.cuota)}`).join('\n') + '\n\n¿Continuar?')) return
    const btn = ov.querySelector('#pl-pp-ok'); btn.disabled = true
    try {
      const sb = getSb()
      const cat = await _plCuentasCat(elegidos.map(f => f.e.cuenta_cxc))
      const faltan = elegidos.filter(f => !cat[f.e.cuenta_cxc])
      if (faltan.length) throw new Error('Cuentas que no están en el catálogo: ' + faltan.map(f => f.e.cuenta_cxc).join(', '))
      const total = Math.round(elegidos.reduce((s, f) => s + f.total, 0) * 100) / 100
      const totalDebe = Math.round(elegidos.reduce((s, f) => s + f.total + Math.max(0, -f.anticipos) + Math.max(0, -f.trucha), 0) * 100) / 100
      const yo = window._currentProfile?.()?.id || null
      const numPartida = await window.siguienteNumeroPartida()
      const { data: partida, error: pErr } = await sb.from('partidas_contables').insert({
        centro_costo_id: null, fecha_partida: diaAntes, numero_partida: numPartida,
        descripcion: `PENDIENTES CXC EMPLEADOS PASADOS A PRESTAMO (AL ${diaAntes})`,
        tipo_origen: 'otro', estado: 'aprobada', total: totalDebe, generada_por: yo,
        aprobada_at: new Date().toISOString(), aprobada_por: yo
      }).select().single()
      if (pErr || !partida) throw new Error(pErr?.message || 'No se creó la partida')
      const lineas = []
      for (const f of elegidos) {
        const c = cat[f.e.cuenta_cxc], nomb = f.e.nombre.toUpperCase()
        const base = { partida_id: partida.id, cuenta_id: c.id, cuenta_codigo: c.codigo, cuenta_nombre: c.nombre, centro_costo_id: null, aplica_fiscal: false }
        lineas.push({ ...base, tipo: 'debito', monto: f.total, descripcion: `PRESTAMO ${nomb} - PENDIENTES PASADOS A PRESTAMO` })
        // Cada bucket se cancela por separado (si uno viene negativo, va al DEBE) para que el arrastre quede en cero
        const r2 = v => Math.round(v * 100) / 100
        for (const [v, d] of [[r2(f.anticipos), `AJUSTE PENDIENTES CONVERTIDOS EN CUOTAS · ${nomb}`], [r2(f.trucha), `AJUSTE PENDIENTES TRUCHA CONVERTIDOS EN CUOTAS · ${nomb}`]])
          if (Math.abs(v) > 0.005) lineas.push({ ...base, tipo: v > 0 ? 'credito' : 'debito', monto: Math.abs(v), descripcion: d })
      }
      const { error: lErr } = await sb.from('lineas_partida').insert(lineas)
      if (lErr) {
        await sb.from('partidas_contables').delete().eq('id', partida.id)   // sin líneas no sirve: no dejarla colgada
        throw new Error(lErr.message)
      }
      const { error: prErr } = await sb.from('prestamos_empleados').insert(elegidos.map(f => ({
        empleado_id: f.e.id, descripcion: `PENDIENTES CXC PASADOS A PRESTAMO (partida #${numPartida})`, tipo: 'prestamo',
        monto_original: f.total, saldo: f.total, cuota_quincenal: f.cuota,
        fecha_prestamo: diaAntes, fecha_primera_deduccion: ini, activo: true
      })))
      if (prErr) throw new Error(`La partida #${numPartida} se creó, pero los préstamos NO: ${prErr.message}. Anulá la partida #${numPartida} antes de regenerar.`)
      window.logActividad?.('pendientes_a_prestamo', 'rrhh', `Partida #${numPartida}: ${elegidos.length} préstamo(s), L. ${fmt(total)}`)
      ov.remove()
      alert(`Listo: partida #${numPartida} y ${elegidos.length} préstamo(s) creados.\n\nAhora regenerá la planilla de la quincena del ${ini}: ` +
        'a esos empleados ya no se les cobra el pendiente completo, sino la cuota.')
    } catch (e) {
      console.error('[pendientes a prestamo]', e)
      alert('No se pudo completar: ' + (e.message || e))
      btn.disabled = false
    }
  }
}

// Quincenas en que no se cobra el arrastre: lo pendiente no se pierde, sale en la siguiente
// porque se recalcula desde ARRASTRE_DESDE contra lo deducido en planillas aprobadas.
const ARRASTRE_OMITIR = new Set(['2026-10-Q2'])

// Pendiente previo por cuenta CXC (ver el bloque ARRASTRE en generarPlanilla).
// Devuelve { desde, pendiente: { cuenta: { anticipos, trucha } }, error }.
// ARRASTRE_DESDE: 2026-06-01. Las planillas de mayo se pagaron pero NO están aprobadas en el
// sistema, así que contar desde mayo daba como 'pendiente' lo que ya se cobró. Se mueve con la clave de
// config_planilla 'cxc_arrastre_desde' (número AAAAMMDD, ej. 20260601).
async function _arrastreCxC(ini) {
  const cfgDesde = String(Math.trunc(window._configPlanilla?.cxc_arrastre_desde || 0))
  const desde = /^\d{8}$/.test(cfgDesde) ? `${cfgDesde.slice(0, 4)}-${cfgDesde.slice(4, 6)}-${cfgDesde.slice(6, 8)}` : '2026-06-01'
  const out = { desde, pendiente: {}, error: null }
  if (!(desde < ini)) return out
  try {
    const sb = getSb()
    const r2 = v => Math.round(v * 100) / 100
    // 1) Cargos (y abonos que no son de planilla) de las CXC 110301 en el tramo, paginado
    const cargos = {}   // cuenta -> { anticipos, trucha }
    for (let desdeFila = 0; ; desdeFila += 1000) {
      const { data, error } = await sb.from('lineas_partida')
        .select('id, monto, tipo, cuenta_codigo, descripcion, partida:partidas_contables!inner(fecha_partida, estado)')
        .like('cuenta_codigo', '110301-%')
        .eq('partida.estado', 'aprobada')
        .gte('partida.fecha_partida', desde)
        .lt('partida.fecha_partida', ini)
        .order('id')
        .range(desdeFila, desdeFila + 999)
      if (error) throw error
      for (const l of (data || [])) {
        const desc = (l.descripcion || '').toUpperCase()
        if (l.tipo === 'credito' && desc.includes('PLANILLA')) continue          // la recuperación se mide por el detalle
        if (desc.includes('PRESTAMO') || desc.includes('PRÉSTAMO')) continue     // préstamos van por cuota
        const c = cargos[l.cuenta_codigo] || (cargos[l.cuenta_codigo] = { anticipos: 0, trucha: 0 })
        const v = (parseFloat(l.monto) || 0) * (l.tipo === 'credito' ? -1 : 1)
        if (desc.includes('TRUCHA')) c.trucha += v; else c.anticipos += v
      }
      if (!data || data.length < 1000) break
    }
    // 2) Lo ya deducido en planillas aprobadas/pagadas del mismo tramo (general y confidencial)
    const { data: pls, error: pErr } = await sb.from('planillas').select('id')
      .in('estado', ['aprobada', 'pagada']).gte('fecha_inicio', desde).lt('fecha_fin', ini)
    if (pErr) throw pErr
    const ids = (pls || []).map(p => p.id)
    const deducidoEmp = {}   // empleado_id -> { anticipos, trucha }
    for (let i = 0; i < ids.length; i += 50) {
      for (let desdeFila = 0; ; desdeFila += 1000) {
        const { data, error } = await sb.from('detalle_planilla').select('id, empleado_id, anticipos, trucha')
          .in('planilla_id', ids.slice(i, i + 50)).order('id').range(desdeFila, desdeFila + 999)
        if (error) throw error
        for (const d of (data || [])) {
          const x = deducidoEmp[d.empleado_id] || (deducidoEmp[d.empleado_id] = { anticipos: 0, trucha: 0 })
          x.anticipos += parseFloat(d.anticipos) || 0
          x.trucha += parseFloat(d.trucha) || 0
        }
        if (!data || data.length < 1000) break
      }
    }
    // 3) Por cuenta: deducido de los empleados que tienen esa CXC en su ficha
    const deducidoCta = {}
    for (const e of (allEmpleados || [])) {
      if (!e.cuenta_cxc || !deducidoEmp[e.id]) continue
      const x = deducidoCta[e.cuenta_cxc] || (deducidoCta[e.cuenta_cxc] = { anticipos: 0, trucha: 0 })
      x.anticipos += deducidoEmp[e.id].anticipos
      x.trucha += deducidoEmp[e.id].trucha
    }
    // 4) Pendiente: el total no puede ser negativo; la trucha pendiente se reconoce primero
    //    (es lo que se reportó sin cobrar) y el resto queda como anticipo.
    for (const [cta, c] of Object.entries(cargos)) {
      const d = deducidoCta[cta] || { anticipos: 0, trucha: 0 }
      const total = r2(c.anticipos + c.trucha - d.anticipos - d.trucha)
      if (total <= 0.005) continue
      const trucha = Math.min(total, Math.max(0, r2(c.trucha - d.trucha)))
      out.pendiente[cta] = { trucha: r2(trucha), anticipos: r2(total - trucha) }
    }
  } catch (e) {
    console.error('[arrastre CXC]', e)
    out.error = e.message || String(e)
    out.pendiente = {}
  }
  return out
}

function calcularDetalleEmpleado(emp, planillaId, overrides = {}) {
  const dias = overrides.dias_trabajados ?? 15
  const sueldoMensual = emp.sueldo_mensual || 0
  const sueldoQuincenal = emp.es_socio ? (sueldoMensual / 2) : (sueldoMensual / 30 * dias)

  // Horas extra
  const valorHoraNormal = sueldoMensual / 240  // 30 días * 8 horas
  const valorHE25 = valorHoraNormal * 1.25
  const horasExtra = overrides.horas_extra ?? 0
  const montoHE = valorHE25 * horasExtra

  // Otros ingresos
  const ajuste = overrides.ajuste_sueldo ?? 0
  const vacaciones = overrides.vacaciones ?? 0
  const incapacidad = overrides.incapacidad ?? 0
  const bonificaciones = overrides.bonificaciones ?? 0
  const otrosIngresos = overrides.otros_ingresos ?? 0
  const comisionesVenta = overrides.comisiones_venta ?? 0

  // Total devengado
  const totalDevengado = sueldoQuincenal + montoHE + ajuste + vacaciones + incapacidad + bonificaciones + otrosIngresos + comisionesVenta

  // Deducciones (socios no tienen)
  let ihssLaboral = 0
  let ihssPatronal = 0
  let impVecinal = 0

  // IHSS: no aplica a socios ni a planilla confidencial (fuera del seguro social)
  if (!emp.es_socio && !emp.planilla_confidencial) {
    const ihssCfg = getIHSSConfig()
    ihssLaboral = Math.round(ihssCfg.techo * ihssCfg.pctLaboral * 100) / 100
    ihssPatronal = Math.round(ihssCfg.techo * ihssCfg.pctPatronal * 100) / 100
  }
  // RAP (patronal) y FOVIIF (patronal + laboral): mismo alcance que el IHSS, desde la vigencia
  let rapPatronal = 0, foviifPatronal = 0, foviifLaboral = 0
  const rapAplica = _rapVigente()
  if (rapAplica && !emp.es_socio && !emp.planilla_confidencial) {
    const rc = getRAPConfig()
    const r2q = x => Math.round(x / 2 * 100) / 100   // mitad del mensual por quincena
    rapPatronal = r2q(Math.min(sueldoMensual, rc.rapTecho) * rc.rapPct)
    const exceso = Math.max(0, sueldoMensual - rc.foviifPiso)
    foviifPatronal = r2q(exceso * rc.foviifPctPatronal)
    foviifLaboral = r2q(exceso * rc.foviifPctLaboral)
  }
  // Impuesto vecinal: SÍ aplica a confidenciales (obligación municipal); socios no
  if (!emp.es_socio) {
    impVecinal = overrides.imp_vecinal ?? 0
  }

  let anticipos = overrides.anticipos ?? 0
  let cxc = overrides.cxc ?? 0
  let trucha = overrides.trucha ?? 0
  let otrasDeducciones = overrides.otras_deducciones ?? 0

  // Piso de neto: el neto NUNCA queda negativo. Si las deducciones superan lo que el devengado
  // puede cubrir, se DIFIEREN (no se deducen este período) en orden de prioridad:
  //   anticipos → préstamo (cxc) → trucha → otras → IHSS → impuesto vecinal.
  // Lo diferido queda como saldo pendiente del empleado, para cobrarse cuando tenga sueldo.
  // Objetivo: dejar el neto en L.1; si el devengado no alcanza ni para L.1 (ej. 0 días
  // trabajados, devengado 0), el neto queda en el devengado (0) — nunca negativo.
  const PISO_NETO = 1
  if (!emp.es_socio) {
    const objetivo = Math.min(PISO_NETO, Math.max(0, totalDevengado))
    const totalDed = ihssLaboral + foviifLaboral + impVecinal + trucha + otrasDeducciones + anticipos + cxc
    let exceso = Math.round((totalDed - (totalDevengado - objetivo)) * 100) / 100   // monto que NO se puede deducir
    if (exceso > 0.005) {
      const recortar = (m) => { const r = Math.min(m, exceso); exceso = Math.round((exceso - r) * 100) / 100; return Math.round((m - r) * 100) / 100 }
      anticipos = recortar(anticipos)
      cxc = recortar(cxc)
      trucha = recortar(trucha)
      otrasDeducciones = recortar(otrasDeducciones)
      ihssLaboral = recortar(ihssLaboral)
      foviifLaboral = recortar(foviifLaboral)
      impVecinal = recortar(impVecinal)
    }
  }

  const totalDeducciones = Math.round((ihssLaboral + foviifLaboral + impVecinal + trucha + otrasDeducciones + anticipos + cxc) * 100) / 100
  const sueldoNeto = Math.round((totalDevengado - totalDeducciones) * 100) / 100

  return {
    planilla_id: planillaId,
    empleado_id: emp.id,
    nombre: emp.nombre,
    puesto: emp.puesto,
    centro_costo: emp.centro_costo,
    seccion: emp.seccion,
    sueldo_mensual: sueldoMensual,
    cuenta_bancaria: emp.cuenta_bancaria,
    banco: emp.banco,
    forma_pago: emp.forma_pago || 'BAC',
    cuenta_cxc: emp.cuenta_cxc,
    dias_trabajados: dias,
    sueldo_quincenal: Math.round(sueldoQuincenal * 100) / 100,
    valor_hora_normal: Math.round(valorHoraNormal * 10000) / 10000,
    valor_he_25: Math.round(valorHE25 * 10000) / 10000,
    horas_extra: horasExtra,
    monto_he: Math.round(montoHE * 100) / 100,
    ajuste_sueldo: ajuste,
    vacaciones,
    incapacidad,
    bonificaciones,
    otros_ingresos: otrosIngresos,
    comisiones_venta: comisionesVenta,
    total_devengado: Math.round(totalDevengado * 100) / 100,
    imp_vecinal: impVecinal,
    anticipos,
    cxc,
    trucha,
    otras_deducciones: otrasDeducciones,
    ihss_laboral: ihssLaboral,
    total_deducciones: Math.round(totalDeducciones * 100) / 100,
    sueldo_neto: Math.round(sueldoNeto * 100) / 100,
    ihss_patronal: ihssPatronal,
    // Solo desde la vigencia: así las planillas anteriores no dependen de las
    // columnas nuevas de detalle_planilla (sql/rap_foviif.sql).
    ...(rapAplica ? { rap_patronal: rapPatronal, foviif_patronal: foviifPatronal, foviif_laboral: foviifLaboral } : {}),
  }
}

function renderPlanilla() {
  document.getElementById('planilla-resultado').classList.remove('hidden')

  // Reset de filtros al cargar/regenerar una planilla
  currentSeccionFilter = ''
  currentNombreFilter = ''
  const plBuscar = document.getElementById('pl-buscar')
  if (plBuscar) plBuscar.value = ''

  // Stats
  const totalBruto = currentDetalle.reduce((s, d) => s + (d.total_devengado || 0), 0)
  const totalDeduc = currentDetalle.reduce((s, d) => s + (d.total_deducciones || 0), 0)
  const totalNeto = currentDetalle.reduce((s, d) => s + (d.sueldo_neto || 0), 0)
  const totalPatronal = currentDetalle.reduce((s, d) => s + (d.ihss_patronal || 0), 0)

  document.getElementById('pl-stat-emp').textContent = currentDetalle.length
  document.getElementById('pl-stat-bruto').textContent = 'L. ' + fmt(totalBruto)
  document.getElementById('pl-stat-deduc').textContent = 'L. ' + fmt(totalDeduc)
  document.getElementById('pl-stat-neto').textContent = 'L. ' + fmt(totalNeto)
  document.getElementById('pl-stat-patronal').textContent = 'L. ' + fmt(totalPatronal)
  const totalRap = currentDetalle.reduce((s, d) => s + (d.rap_patronal || 0) + (d.foviif_patronal || 0), 0)
  const elRap = document.getElementById('pl-stat-rap')
  if (elRap) {
    elRap.textContent = 'L. ' + fmt(totalRap)
    elRap.closest('.stat-card').style.display = totalRap > 0 ? '' : 'none'   // antes de la vigencia no aplica
  }

  // Tabs by section
  const secciones = [...new Set(currentDetalle.map(d => d.seccion))]
  const tabsDiv = document.getElementById('pl-tabs')
  tabsDiv.innerHTML = `<button class="btn btn-ghost pl-tab active" onclick="filterPlanillaTab('')" style="font-size:12px;padding:4px 12px">Todas</button>` +
    secciones.map(s => `<button class="btn btn-ghost pl-tab" onclick="filterPlanillaTab('${s}')" style="font-size:12px;padding:4px 12px">${s}</button>`).join('')

  renderPlanillaTable()

  // Disable approve button if already approved
  const btnAprobar = document.getElementById('btn-aprobar-planilla')
  const esAprobada = currentPlanilla?.estado === 'aprobada' || currentPlanilla?.estado === 'pagada'
  if (esAprobada) {
    btnAprobar.disabled = true
    btnAprobar.textContent = '✅ Planilla ya aprobada'
  } else {
    btnAprobar.disabled = false
    btnAprobar.textContent = '✅ Aprobar y generar partida'
  }
  // Botón Reabrir: solo super_admin y solo si está aprobada
  const btnReabrir = document.getElementById('btn-reabrir-planilla')
  if (btnReabrir) {
    const esSuper = window._currentProfile?.()?.rol === 'super_admin'
    btnReabrir.style.display = (esAprobada && esSuper) ? '' : 'none'
  }
}

window.filterPlanillaTab = (seccion) => {
  document.querySelectorAll('.pl-tab').forEach(t => t.classList.remove('active'))
  event.target.classList.add('active')
  currentSeccionFilter = seccion
  renderPlanillaTable()
}

window.filtrarPlanillaNombre = (q) => {
  currentNombreFilter = (q || '').trim().toUpperCase()
  renderPlanillaTable()
}

function renderPlanillaTable() {
  let data = currentSeccionFilter ? currentDetalle.filter(d => d.seccion === currentSeccionFilter) : currentDetalle
  if (currentNombreFilter) data = data.filter(d => (d.nombre || '').toUpperCase().includes(currentNombreFilter))
  const tbody = document.getElementById('tbody-planilla')
  const isEditable = currentPlanilla?.estado === 'borrador'

  tbody.innerHTML = data.map((d, i) => {
    const globalIdx = currentDetalle.indexOf(d)
    const otrosIng = (d.ajuste_sueldo || 0) + (d.vacaciones || 0) + (d.incapacidad || 0) +
                     (d.bonificaciones || 0) + (d.otros_ingresos || 0) + (d.comisiones_venta || 0)
    const topado = (d.sueldo_neto || 0) <= 1   // neto topado al piso de L.1 → resaltar en rojo
    return `
    <tr style="${topado ? 'background:#ff000012' : ''}">
      <td>${i + 1}</td>
      <td style="white-space:nowrap;font-size:12px">${d.nombre}</td>
      <td style="text-align:right">${fmt(d.sueldo_mensual)}</td>
      <td style="text-align:center">${d.dias_trabajados}</td>
      <td style="text-align:right">${fmt(d.sueldo_quincenal)}</td>
      <td style="text-align:right">${d.monto_he > 0 ? fmt(d.monto_he) : '—'}</td>
      <td style="text-align:right">${otrosIng > 0 ? fmt(otrosIng) : '—'}</td>
      <td style="text-align:right;font-weight:500">${fmt(d.total_devengado)}</td>
      <td style="text-align:right">${fmt(d.ihss_laboral)}</td>
      <td style="text-align:right">${(d.foviif_laboral || 0) > 0 ? fmt(d.foviif_laboral) : '—'}</td>
      <td style="text-align:right">${d.imp_vecinal > 0 ? fmt(d.imp_vecinal) : '—'}</td>
      <td style="text-align:right">${d.anticipos > 0 ? fmt(d.anticipos) : '—'}</td>
      <td style="text-align:right">${(d.cxc || 0) > 0 ? fmt(d.cxc) : '—'}</td>
      <td style="text-align:right">${d.trucha > 0 ? fmt(d.trucha) : '—'}</td>
      <td style="text-align:right">${d.otras_deducciones > 0 ? fmt(d.otras_deducciones) : '—'}</td>
      <td style="text-align:right;color:var(--red)">${fmt(d.total_deducciones)}</td>
      <td style="text-align:right;font-weight:600;color:${topado ? 'var(--red)' : 'var(--green)'}">${fmt(d.sueldo_neto)}</td>
      <td style="text-align:center">${isEditable ? `<button class="btn btn-ghost" style="padding:2px 6px;font-size:11px" onclick="editarDetallePlanilla(${globalIdx})"><svg class=ico aria-hidden=true><use href=#i-edit></use></svg></button>` : ''}</td>
    </tr>`
  }).join('')

  // Footer totals
  const tfoot = document.getElementById('tfoot-planilla')
  const totals = data.reduce((acc, d) => {
    acc.quincenal += d.sueldo_quincenal || 0
    acc.he += d.monto_he || 0
    acc.otros_ing += (d.ajuste_sueldo || 0) + (d.vacaciones || 0) + (d.incapacidad || 0) +
                     (d.bonificaciones || 0) + (d.otros_ingresos || 0) + (d.comisiones_venta || 0)
    acc.devengado += d.total_devengado || 0
    acc.ihss += d.ihss_laboral || 0
    acc.foviif += d.foviif_laboral || 0
    acc.vecinal += d.imp_vecinal || 0
    acc.anticipos += (d.anticipos || 0)
    acc.prestamo += (d.cxc || 0)
    acc.trucha += d.trucha || 0
    acc.otras_ded += d.otras_deducciones || 0
    acc.deducciones += d.total_deducciones || 0
    acc.neto += d.sueldo_neto || 0
    return acc
  }, { quincenal: 0, he: 0, otros_ing: 0, devengado: 0, ihss: 0, foviif: 0, vecinal: 0, anticipos: 0, prestamo: 0, trucha: 0, otras_ded: 0, deducciones: 0, neto: 0 })

  tfoot.innerHTML = `
    <tr style="font-weight:600;border-top:2px solid var(--border)">
      <td colspan="4">TOTAL (${data.length} empleados)</td>
      <td style="text-align:right">${fmt(totals.quincenal)}</td>
      <td style="text-align:right">${fmt(totals.he)}</td>
      <td style="text-align:right">${totals.otros_ing > 0 ? fmt(totals.otros_ing) : '—'}</td>
      <td style="text-align:right">${fmt(totals.devengado)}</td>
      <td style="text-align:right">${fmt(totals.ihss)}</td>
      <td style="text-align:right">${totals.foviif > 0 ? fmt(totals.foviif) : '—'}</td>
      <td style="text-align:right">${fmt(totals.vecinal)}</td>
      <td style="text-align:right">${fmt(totals.anticipos)}</td>
      <td style="text-align:right">${fmt(totals.prestamo)}</td>
      <td style="text-align:right">${fmt(totals.trucha)}</td>
      <td style="text-align:right">${fmt(totals.otras_ded)}</td>
      <td style="text-align:right;color:var(--red)">${fmt(totals.deducciones)}</td>
      <td style="text-align:right;color:var(--green)">${fmt(totals.neto)}</td>
      <td></td>
    </tr>`
}

// ── Editar detalle de un empleado en la planilla ──
window.editarDetallePlanilla = (idx) => {
  editingDetalleIdx = idx
  const d = currentDetalle[idx]
  if (!d) return
  document.getElementById('modal-dpl-nombre').textContent = d.nombre + ' — ' + d.seccion
  document.getElementById('dpl-dias').value = d.dias_trabajados
  document.getElementById('dpl-horas').value = d.horas_extra || 0
  document.getElementById('dpl-ajuste').value = d.ajuste_sueldo || 0
  document.getElementById('dpl-vacaciones').value = d.vacaciones || 0
  document.getElementById('dpl-incapacidad').value = d.incapacidad || 0
  document.getElementById('dpl-bonificaciones').value = d.bonificaciones || 0
  document.getElementById('dpl-otros').value = d.otros_ingresos || 0
  document.getElementById('dpl-comisiones').value = d.comisiones_venta || 0
  document.getElementById('dpl-anticipos').value = d.anticipos || 0
  document.getElementById('dpl-cxc').value = d.cxc || 0
  document.getElementById('dpl-trucha').value = d.trucha || 0
  document.getElementById('dpl-otras-ded').value = d.otras_deducciones || 0
  // Snapshot de lo mostrado, para detectar al guardar QUÉ campos cambió el usuario.
  editingDetalleSnapshot = {
    dias_trabajados: +(d.dias_trabajados || 0), horas_extra: +(d.horas_extra || 0), ajuste_sueldo: +(d.ajuste_sueldo || 0),
    vacaciones: +(d.vacaciones || 0), incapacidad: +(d.incapacidad || 0), bonificaciones: +(d.bonificaciones || 0),
    otros_ingresos: +(d.otros_ingresos || 0), comisiones_venta: +(d.comisiones_venta || 0), anticipos: +(d.anticipos || 0),
    cxc: +(d.cxc || 0), trucha: +(d.trucha || 0), otras_deducciones: +(d.otras_deducciones || 0)
  }
  openModal('modal-detalle-pl')
}

window.guardarDetallePlanilla = async () => {
  const idx = editingDetalleIdx
  if (idx === null) return
  const d = currentDetalle[idx]

  // Get employee data
  const fichaEmp = allEmpleados.find(e => e.id === d.empleado_id) || {
    es_socio: false,
    id: d.empleado_id,
    nombre: d.nombre,
    puesto: d.puesto,
    centro_costo: d.centro_costo,
    seccion: d.seccion,
    cuenta_bancaria: d.cuenta_bancaria,
    banco: d.banco,
    forma_pago: d.forma_pago,
    cuenta_cxc: d.cuenta_cxc
  }
  // La base es la de esta fila, no la de la ficha: en salario partido la ficha trae el sueldo
  // visible y en la confidencial se paga el complemento. Lo mismo la casilla: en la general
  // el partido sí lleva IHSS y RAP.
  const emp = { ...fichaEmp, sueldo_mensual: d.sueldo_mensual, planilla_confidencial: !!currentPlanilla.es_confidencial }

  const overrides = {
    dias_trabajados: parseFloat(document.getElementById('dpl-dias').value) || 0,
    horas_extra: parseFloat(document.getElementById('dpl-horas').value) || 0,
    ajuste_sueldo: parseFloat(document.getElementById('dpl-ajuste').value) || 0,
    vacaciones: parseFloat(document.getElementById('dpl-vacaciones').value) || 0,
    incapacidad: parseFloat(document.getElementById('dpl-incapacidad').value) || 0,
    bonificaciones: parseFloat(document.getElementById('dpl-bonificaciones').value) || 0,
    otros_ingresos: parseFloat(document.getElementById('dpl-otros').value) || 0,
    comisiones_venta: parseFloat(document.getElementById('dpl-comisiones').value) || 0,
    anticipos: parseFloat(document.getElementById('dpl-anticipos').value) || 0,
    cxc: parseFloat(document.getElementById('dpl-cxc').value) || 0,
    trucha: parseFloat(document.getElementById('dpl-trucha').value) || 0,
    otras_deducciones: parseFloat(document.getElementById('dpl-otras-ded').value) || 0,
    imp_vecinal: d.imp_vecinal || 0
  }

  const recalc = calcularDetalleEmpleado(emp, currentPlanilla.id, overrides)
  recalc.id = d.id  // preserve the existing ID

  // Update in DB
  const { error } = await getSb().from('detalle_planilla').update(recalc).eq('id', d.id)
  if (error) { window.toast?.('Error: ' + error.message, 'error'); return }

  // Guardar como AJUSTE MANUAL del período solo los campos que el usuario cambió (vs lo
  // mostrado), merged con los ajustes previos. Así sobreviven a "Regenerar planilla".
  try {
    const campos = ['dias_trabajados', 'horas_extra', 'ajuste_sueldo', 'vacaciones', 'incapacidad', 'bonificaciones', 'otros_ingresos', 'comisiones_venta', 'anticipos', 'cxc', 'trucha', 'otras_deducciones']
    const snap = editingDetalleSnapshot || {}
    const cambios = {}
    for (const c of campos) {
      const nuevo = Math.round((overrides[c] || 0) * 100) / 100
      const viejo = Math.round((snap[c] || 0) * 100) / 100
      if (nuevo !== viejo) cambios[c] = nuevo
    }
    if (Object.keys(cambios).length && currentPlanilla?.periodo && d.empleado_id) {
      const { data: prev } = await getSb().from('planilla_overrides')
        .select('overrides').eq('periodo', currentPlanilla.periodo)
        .eq('es_confidencial', !!currentPlanilla.es_confidencial).eq('empleado_id', d.empleado_id).maybeSingle()
      const merged = { ...(prev?.overrides || {}), ...cambios }
      await getSb().from('planilla_overrides').upsert({
        periodo: currentPlanilla.periodo,
        es_confidencial: !!currentPlanilla.es_confidencial,
        empleado_id: d.empleado_id,
        overrides: merged,
        updated_at: new Date().toISOString()
      }, { onConflict: 'periodo,es_confidencial,empleado_id' })
    }
  } catch (e) { console.warn('guardar ajuste manual:', e) }

  currentDetalle[idx] = { ...d, ...recalc }
  closeModal('modal-detalle-pl')
  await actualizarTotalesPlanilla()
  renderPlanilla()
  window.toast?.('Detalle actualizado y recalculado', 'ok')
}

// Quitar los ajustes manuales guardados de un empleado (escape si te equivocaste). Al
// regenerar la planilla, ese empleado vuelve a calcularse 100% automático.
window.quitarAjusteManualDetalle = async () => {
  const idx = editingDetalleIdx
  if (idx === null) return
  const d = currentDetalle[idx]
  if (!currentPlanilla?.periodo || !d?.empleado_id) { window.toast?.('No hay ajustes que quitar', 'error'); return }
  if (!confirm('¿Quitar los ajustes manuales de ' + d.nombre + '? Volverá a calcularse automático cuando regenerés la planilla.')) return
  const { error } = await getSb().from('planilla_overrides').delete()
    .eq('periodo', currentPlanilla.periodo)
    .eq('es_confidencial', !!currentPlanilla.es_confidencial)
    .eq('empleado_id', d.empleado_id)
  if (error) { window.toast?.('Error: ' + error.message, 'error'); return }
  closeModal('modal-detalle-pl')
  window.toast?.('Ajustes manuales quitados. Regenerá la planilla para recalcular este empleado.', 'ok')
}

async function actualizarTotalesPlanilla() {
  if (!currentPlanilla) return
  const totalBruto = currentDetalle.reduce((s, d) => s + (d.total_devengado || 0), 0)
  const totalDeduc = currentDetalle.reduce((s, d) => s + (d.total_deducciones || 0), 0)
  const totalNeto = currentDetalle.reduce((s, d) => s + (d.sueldo_neto || 0), 0)
  const totalPatronal = currentDetalle.reduce((s, d) => s + (d.ihss_patronal || 0), 0)

  await getSb().from('planillas').update({
    total_bruto: Math.round(totalBruto * 100) / 100,
    total_deducciones: Math.round(totalDeduc * 100) / 100,
    total_neto: Math.round(totalNeto * 100) / 100,
    total_ihss_patronal: Math.round(totalPatronal * 100) / 100
  }).eq('id', currentPlanilla.id)
}

// ── Genera la partida contable de la planilla (agrega por código de cuenta) ──
// Devuelve { ok, skipped, numero, error }. Valida TODO antes de escribir nada.
async function generarPartidaPlanilla(periodo, fechaPartida) {
  const sb = getSb()

  // Candado anti-duplicado: ¿ya hay partida de esta planilla?
  const { data: existe, error: exErr } = await sb.from('partidas_contables')
    .select('numero_partida').ilike('descripcion', `PLANILLA ${periodo}%`).limit(1)
  if (exErr) return { ok: false, error: 'No se pudo verificar partidas: ' + exErr.message }
  if ((existe || []).length) return { ok: true, skipped: true, numero: existe[0].numero_partida }

  // Acumular montos. Los gastos (débitos) se acumulan por código + zona (Taller/Yonker)
  // para asignarles el centro de costo correcto; los créditos solo por código.
  const deb = {}, cre = {}
  const addD = (cod, zona, m) => { if (cod && m) { const k = `${cod}|${zona || ''}`; deb[k] = (deb[k] || 0) + m } }
  const addC = (cod, m) => { if (cod && m) cre[cod] = (cre[cod] || 0) + m }
  const faltantes = new Set(), sinCxc = []

  for (const d of currentDetalle) {
    const C = CUENTAS_SECCION[d.seccion]
    if (!C) { faltantes.add(d.seccion || `(sin sección: ${d.nombre})`); continue }
    const zona = (d.seccion || '').includes('Yonker') ? 'Yonker' : ((d.seccion || '').includes('Taller') ? 'Taller' : '')
    // Débitos (gastos). "Otras deducciones" (tardanza) reduce el gasto de sueldo.
    addD(C.sueldos, zona, (d.sueldo_quincenal || 0) - (d.otras_deducciones || 0))
    addD(C.he, zona, d.monto_he || 0)
    addD(C.vacaciones, zona, d.vacaciones || 0)
    addD(C.incapacidades, zona, d.incapacidad || 0)
    // Comisiones van a "BONIFICACIONES Y/O COMISIONES" (-007 / GA -031), no a "otros gastos por planilla"
    addD(C.bonificaciones, zona, (d.bonificaciones || 0) + (d.comisiones_venta || 0))
    addD(C.otros, zona, (d.otros_ingresos || 0) + (d.ajuste_sueldo || 0))
    addD(C.ihss_patronal_gasto, zona, d.ihss_patronal || 0)
    addD(C.rap_gasto, zona, d.rap_patronal || 0)
    addD(C.foviif_gasto, zona, d.foviif_patronal || 0)
    // Créditos (por pagar / banco)
    addC(C.ihss_laboral, d.ihss_laboral || 0)
    addC(C.ihss_patronal_cxp, d.ihss_patronal || 0)
    addC(C.rap_cxp, d.rap_patronal || 0)
    addC(C.foviif_cxp, (d.foviif_patronal || 0) + (d.foviif_laboral || 0))   // aporte + retención
    addC(C.imp_vecinal, d.imp_vecinal || 0)
    // La trucha es cuenta por cobrar del empleado (se carga a su CXC al consumir, contra el
    // ingreso 410305-002). En planilla se RECUPERA abonando a su CXC 110301-XXX — NO se abona
    // a 210404-001 (ese doble registro descuadraba). Por eso la trucha entra en antCxc.
    const antCxc = (d.anticipos || 0) + (d.cxc || 0) + (d.trucha || 0)
    if (antCxc > 0) {
      if (!d.cuenta_cxc) sinCxc.push(d.nombre)
      else addC(d.cuenta_cxc, antCxc)
    }
    addC(C.chequera, d.sueldo_neto || 0)
  }

  if (faltantes.size) return { ok: false, error: `Secciones sin cuentas mapeadas: ${[...faltantes].join(', ')}` }
  if (sinCxc.length) return { ok: false, error: `Empleados con anticipo/CXC sin cuenta_cxc: ${sinCxc.join(', ')}` }

  // Resolver centros de costo reales para los gastos (Taller → Tecnicentro)
  const { data: centrosCC } = await sb.from('centros_costo').select('id, nombre')
  const centroZona = {
    Taller: (centrosCC || []).find(c => /tecnicentro/i.test(c.nombre))?.id || null,
    Yonker: (centrosCC || []).find(c => /yonker/i.test(c.nombre))?.id || null
  }

  // Traer cuentas del catálogo (las claves de débito son `codigo|zona`)
  const codigos = [...new Set([...Object.keys(deb).map(k => k.split('|')[0]), ...Object.keys(cre)])]
  const { data: cuentas, error: cErr } = await sb.from('catalogo_cuentas')
    .select('id, codigo, nombre').in('codigo', codigos)
  if (cErr) return { ok: false, error: 'Error leyendo catálogo: ' + cErr.message }
  const mapC = {}; for (const c of (cuentas || [])) mapC[c.codigo] = c
  const noEnCatalogo = codigos.filter(c => !mapC[c])
  if (noEnCatalogo.length) return { ok: false, error: `Cuentas inexistentes en el catálogo: ${noEnCatalogo.join(', ')}` }

  // Construir líneas (redondeo a 2 decimales)
  const r2 = x => Math.round(x * 100) / 100
  const lineas = []
  let totalDeb = 0, totalCre = 0
  for (const [key, m] of Object.entries(deb)) {
    const monto = r2(m); if (monto <= 0) continue
    const [cod, zona] = key.split('|')
    const c = mapC[cod]
    lineas.push({ cuenta_id: c.id, cuenta_codigo: c.codigo, cuenta_nombre: c.nombre, centro_costo_id: centroZona[zona] || null, tipo: 'debito', monto, descripcion: `PLANILLA ${periodo}${zona ? ' · ' + zona.toUpperCase() : ''}`, aplica_fiscal: false })
    totalDeb = r2(totalDeb + monto)
  }
  for (const [cod, m] of Object.entries(cre)) {
    const monto = r2(m); if (monto <= 0) continue
    const c = mapC[cod]
    lineas.push({ cuenta_id: c.id, cuenta_codigo: c.codigo, cuenta_nombre: c.nombre, centro_costo_id: null, tipo: 'credito', monto, descripcion: `PLANILLA ${periodo}`, aplica_fiscal: false })
    totalCre = r2(totalCre + monto)
  }

  // Ajuste de centavos por redondeo: cuadrar contra la línea de banco (neto)
  const dif = r2(totalDeb - totalCre)
  if (dif !== 0) {
    const banco = lineas.find(l => l.tipo === 'credito' && l.cuenta_codigo === '110103-001')
    if (banco) { banco.monto = r2(banco.monto + dif); totalCre = r2(totalCre + dif) }
  }
  if (r2(totalDeb - totalCre) !== 0) {
    return { ok: false, error: `La partida no cuadra (D ${totalDeb} ≠ C ${totalCre}). No se generó.` }
  }

  // Insertar partida + líneas
  const numPartida = await window.siguienteNumeroPartida()
  const desc = `PLANILLA ${periodo} (NÓMINA ${currentDetalle.length} EMPLEADOS)`

  const { data: partida, error: pErr } = await sb.from('partidas_contables').insert({
    centro_costo_id: null, fecha_partida: fechaPartida, numero_partida: numPartida,
    descripcion: desc, tipo_origen: 'otro', estado: 'borrador', total: totalDeb,
    generada_por: window._currentProfile?.()?.id || null
  }).select().single()
  if (pErr || !partida) return { ok: false, error: 'Error creando partida: ' + (pErr?.message || '') }

  const filas = lineas.map(l => ({ partida_id: partida.id, ...l }))
  const { error: lErr } = await sb.from('lineas_partida').insert(filas)
  if (lErr) return { ok: false, error: 'Error en líneas: ' + lErr.message }

  return { ok: true, numero: numPartida, total: totalDeb }
}

// ── Genera la partida de PROVISIONES (13vo, 14vo, vacaciones, cesantía) ──
// Misma filosofía que la partida de planilla: valida todo antes de escribir,
// idempotente por período, cuadrada al centavo. Excluye socios.
async function generarPartidaProvisiones(periodo, fechaPartida, esConf = false) {
  const sb = getSb()
  const descBase = esConf ? `PROVISION PLANILLA CONFIDENCIAL ${periodo}` : `PROVISION PLANILLA ${periodo}`

  // Candado anti-duplicado propio
  const { data: existe, error: exErr } = await sb.from('partidas_contables')
    .select('numero_partida').ilike('descripcion', `${descBase}%`).limit(1)
  if (exErr) return { ok: false, error: 'No se pudo verificar partidas: ' + exErr.message }
  if ((existe || []).length) return { ok: true, skipped: true, numero: existe[0].numero_partida }

  // es_socio + fecha_ingreso por empleado
  const ids = [...new Set(currentDetalle.map(d => d.empleado_id).filter(Boolean))]
  const empMap = {}
  if (ids.length) {
    const { data: emps, error: eErr } = await sb.from('empleados').select('id, es_socio, fecha_ingreso, planilla_confidencial, conf_provisiona, conf_centro').in('id', ids)
    if (eErr) return { ok: false, error: 'Error leyendo empleados: ' + eErr.message }
    for (const e of (emps || [])) empMap[e.id] = e
  }

  const r2 = x => Math.round(x * 100) / 100
  const CONCEPTOS = ['aguinaldo', 'catorceavo', 'vacaciones', 'cesantia']
  const debGasto = {}   // `concepto|zona` (zona: Taller/Yonker) → monto

  for (const d of currentDetalle) {
    const emp = empMap[d.empleado_id]
    if (emp?.es_socio) continue  // socios no acumulan prestaciones
    if (esConf && !emp?.conf_provisiona) continue  // confidencial: provisiona solo si está marcado
    const zona = esConf
      ? (emp?.conf_centro === 'YONKER' ? 'Yonker' : 'Tecnimax')
      : (/yonker/i.test(d.seccion || '') ? 'Yonker' : 'Taller')
    // Base: salario ordinario devengado (excluye incapacidad, que no es salario)
    const base = (d.sueldo_quincenal || 0) - (d.otras_deducciones || 0) + (d.monto_he || 0)
      + (d.vacaciones || 0) + (d.bonificaciones || 0) + (d.otros_ingresos || 0)
      + (d.ajuste_sueldo || 0) + (d.comisiones_venta || 0)
    if (base <= 0) continue

    const pctVac = PROVISIONES_CFG.vacaciones_modo === 'antiguedad'
      ? _diasVacPorAntiguedad(emp?.fecha_ingreso, fechaPartida) * 100 / 360
      : PROVISIONES_CFG.pct_vacaciones_fijo
    const montos = {
      aguinaldo: base * PROVISIONES_CFG.pct_aguinaldo / 100,
      catorceavo: base * PROVISIONES_CFG.pct_catorceavo / 100,
      vacaciones: base * pctVac / 100,
      cesantia: base * PROVISIONES_CFG.pct_cesantia / 100
    }
    for (const c of CONCEPTOS) debGasto[`${c}|${zona}`] = (debGasto[`${c}|${zona}`] || 0) + montos[c]
  }

  // Redondear los buckets de gasto; el pasivo de cada concepto = suma de sus
  // gastos ya redondeados → la partida cuadra al centavo por construcción
  for (const k of Object.keys(debGasto)) debGasto[k] = r2(debGasto[k])
  const crePasivo = {}
  for (const c of CONCEPTOS) {
    crePasivo[c] = r2(['Taller', 'Yonker', 'Tecnimax'].reduce((s, z) => s + (debGasto[`${c}|${z}`] || 0), 0))
  }
  const totalDeb = r2(Object.values(debGasto).reduce((s, x) => s + x, 0))
  const totalCre = r2(Object.values(crePasivo).reduce((s, x) => s + x, 0))
  if (totalCre <= 0) return { ok: true, skipped: true, numero: null, vacia: true }

  // Centros de costo para las líneas de gasto (Taller → Tecnicentro)
  const { data: centrosCC } = await sb.from('centros_costo').select('id, nombre')
  const centroZona = {
    Taller: (centrosCC || []).find(c => /tecnicentro/i.test(c.nombre))?.id || null,
    Yonker: (centrosCC || []).find(c => /yonker/i.test(c.nombre))?.id || null,
    Tecnimax: (centrosCC || []).find(c => /tecnimax/i.test(c.nombre))?.id || null
  }

  // Validar cuentas en el catálogo
  const codGasto = Object.keys(debGasto).filter(k => debGasto[k] > 0).map(k => PROVISIONES_CFG.cuentas_gasto[k.split('|')[0]])
  const codPasivo = Object.entries(crePasivo).filter(([, m]) => m > 0).map(([k]) => PROVISIONES_CFG.cuentas_pasivo[k])
  const codigos = [...new Set([...codGasto, ...codPasivo])]
  const { data: cuentas, error: cErr } = await sb.from('catalogo_cuentas')
    .select('id, codigo, nombre').in('codigo', codigos)
  if (cErr) return { ok: false, error: 'Error leyendo catálogo: ' + cErr.message }
  const mapC = {}; for (const c of (cuentas || [])) mapC[c.codigo] = c
  const noCat = codigos.filter(c => !mapC[c])
  if (noCat.length) return { ok: false, error: `Cuentas de provisión inexistentes en el catálogo: ${noCat.join(', ')} — créalas en Catálogo de cuentas o ajusta PROVISIONES_CFG` }

  // Construir e insertar la partida
  const desc = `${descBase} (13vo, 14vo, vacaciones, cesantia)`
  const lineas = []
  for (const [key, m] of Object.entries(debGasto)) {
    if (m <= 0) continue
    const [concepto, zona] = key.split('|')
    const c = mapC[PROVISIONES_CFG.cuentas_gasto[concepto]]
    lineas.push({ cuenta_id: c.id, cuenta_codigo: c.codigo, cuenta_nombre: c.nombre, tipo: 'debito', monto: m,
      centro_costo_id: centroZona[zona] || null, descripcion: `${desc} · ${zona.toUpperCase()}`, aplica_fiscal: false })
  }
  const etiqueta = { aguinaldo: 'AGUINALDO', catorceavo: 'CATORCEAVO', vacaciones: 'VACACIONES', cesantia: 'CESANTIA' }
  for (const [k, m] of Object.entries(crePasivo)) {
    if (m <= 0) continue
    const c = mapC[PROVISIONES_CFG.cuentas_pasivo[k]]
    lineas.push({ cuenta_id: c.id, cuenta_codigo: c.codigo, cuenta_nombre: c.nombre, tipo: 'credito', monto: m,
      centro_costo_id: null, descripcion: `${desc} · ${etiqueta[k]}`, aplica_fiscal: false })
  }

  const quienId = window._currentProfile?.()?.id || null
  let numero
  try { numero = await window.siguienteNumeroPartida() } catch (e) { return { ok: false, error: 'No se pudo obtener número de partida: ' + e.message } }
  const { data: partida, error: pErr } = await sb.from('partidas_contables').insert({
    centro_costo_id: null, fecha_partida: fechaPartida, numero_partida: numero,
    descripcion: desc, tipo_origen: 'otro', estado: 'borrador', total: totalDeb, generada_por: quienId
  }).select().single()
  if (pErr) return { ok: false, error: 'Error creando partida de provisiones: ' + pErr.message }
  const { error: lErr } = await sb.from('lineas_partida').insert(lineas.map(l => ({ ...l, partida_id: partida.id })))
  if (lErr) {
    await sb.from('partidas_contables').delete().eq('id', partida.id)  // no dejar partida sin líneas
    return { ok: false, error: 'Error creando líneas de provisiones: ' + lErr.message }
  }
  return { ok: true, skipped: false, numero }
}

// ── Genera la partida de la PLANILLA CONFIDENCIAL ──
// Cargo: sueldos a gasto administrativo (CONF_CFG.gasto_sueldos) con el centro
// de costo de cada empleado (Tecnimax/Yonker). Sin IHSS. Vecinal y trucha sí.
async function generarPartidaConfidencial(periodo, fechaPartida) {
  const sb = getSb()
  const { data: existe, error: exErr } = await sb.from('partidas_contables')
    .select('numero_partida').ilike('descripcion', `PLANILLA CONFIDENCIAL ${periodo}%`).limit(1)
  if (exErr) return { ok: false, error: 'No se pudo verificar partidas: ' + exErr.message }
  if ((existe || []).length) return { ok: true, skipped: true, numero: existe[0].numero_partida }

  const ids = [...new Set(currentDetalle.map(d => d.empleado_id).filter(Boolean))]
  const empMap = {}
  if (ids.length) {
    const { data: emps, error: eErr } = await sb.from('empleados').select('id, conf_centro').in('id', ids)
    if (eErr) return { ok: false, error: 'Error leyendo empleados: ' + eErr.message }
    for (const e of (emps || [])) empMap[e.id] = e
  }
  const { data: centrosCC } = await sb.from('centros_costo').select('id, nombre')
  const centroIdConf = {
    TECNIMAX: (centrosCC || []).find(c => /tecnimax/i.test(c.nombre))?.id || null,
    YONKER: (centrosCC || []).find(c => /yonker/i.test(c.nombre))?.id || null
  }

  const r2 = x => Math.round(x * 100) / 100
  const debGasto = {}, cre = {}
  const addC = (cod, m) => { if (cod && m) cre[cod] = (cre[cod] || 0) + m }
  const sinCxc = []
  for (const d of currentDetalle) {
    const ck = (empMap[d.empleado_id]?.conf_centro === 'YONKER') ? 'YONKER' : 'TECNIMAX'
    const gasto = (d.total_devengado || 0) - (d.otras_deducciones || 0)
    if (gasto > 0) debGasto[ck] = (debGasto[ck] || 0) + gasto
    addC(CONF_CFG.imp_vecinal[ck], d.imp_vecinal || 0)
    // Trucha → se recupera por la CXC del empleado (no a la cuenta de trucha). Ver nota en
    // generarPartidaPlanilla: el ingreso ya se reconoció al consumir; aquí solo se cobra.
    const antCxc = (d.anticipos || 0) + (d.cxc || 0) + (d.trucha || 0)
    if (antCxc > 0) {
      if (!d.cuenta_cxc) sinCxc.push(d.nombre)
      else addC(d.cuenta_cxc, antCxc)
    }
    addC(CONF_CFG.chequera, d.sueldo_neto || 0)
  }
  if (sinCxc.length) return { ok: false, error: `Empleados con anticipo/CXC sin cuenta_cxc: ${sinCxc.join(', ')}` }

  for (const k of Object.keys(debGasto)) debGasto[k] = r2(debGasto[k])
  for (const k of Object.keys(cre)) cre[k] = r2(cre[k])
  const totalDeb = r2(Object.values(debGasto).reduce((s, x) => s + x, 0))
  const totalCre = r2(Object.values(cre).reduce((s, x) => s + x, 0))
  if (totalDeb <= 0) return { ok: true, skipped: true, numero: null, vacia: true }
  if (Math.abs(totalDeb - totalCre) > 0.02) return { ok: false, error: `Partida confidencial descuadrada: debe ${totalDeb} vs haber ${totalCre}` }

  const codigos = [...new Set([CONF_CFG.gasto_sueldos, ...Object.keys(cre)])]
  const { data: cuentas, error: cErr } = await sb.from('catalogo_cuentas')
    .select('id, codigo, nombre').in('codigo', codigos)
  if (cErr) return { ok: false, error: 'Error leyendo catálogo: ' + cErr.message }
  const mapC = {}; for (const c of (cuentas || [])) mapC[c.codigo] = c
  const noCat = codigos.filter(c => !mapC[c])
  if (noCat.length) return { ok: false, error: `Cuentas inexistentes en el catálogo: ${noCat.join(', ')} — ajusta CONF_CFG en rrhh.js` }

  const desc = `PLANILLA CONFIDENCIAL ${periodo}`
  const lineas = []
  const gc = mapC[CONF_CFG.gasto_sueldos]
  for (const [ck, m] of Object.entries(debGasto)) {
    if (m <= 0) continue
    lineas.push({ cuenta_id: gc.id, cuenta_codigo: gc.codigo, cuenta_nombre: gc.nombre, tipo: 'debito', monto: m,
      centro_costo_id: centroIdConf[ck] || null, descripcion: `${desc} · ${ck}`, aplica_fiscal: false })
  }
  for (const [cod, m] of Object.entries(cre)) {
    if (m <= 0) continue
    const c = mapC[cod]
    lineas.push({ cuenta_id: c.id, cuenta_codigo: c.codigo, cuenta_nombre: c.nombre, tipo: 'credito', monto: m,
      centro_costo_id: null, descripcion: desc, aplica_fiscal: false })
  }

  const quienId = window._currentProfile?.()?.id || null
  let numero
  try { numero = await window.siguienteNumeroPartida() } catch (e) { return { ok: false, error: 'No se pudo obtener número de partida: ' + e.message } }
  const { data: partida, error: pErr } = await sb.from('partidas_contables').insert({
    centro_costo_id: null, fecha_partida: fechaPartida, numero_partida: numero,
    descripcion: desc, tipo_origen: 'otro', estado: 'borrador', total: totalDeb, generada_por: quienId
  }).select().single()
  if (pErr) return { ok: false, error: 'Error creando partida confidencial: ' + pErr.message }
  const { error: lErr } = await sb.from('lineas_partida').insert(lineas.map(l => ({ ...l, partida_id: partida.id })))
  if (lErr) {
    await sb.from('partidas_contables').delete().eq('id', partida.id)
    return { ok: false, error: 'Error creando líneas: ' + lErr.message }
  }
  return { ok: true, skipped: false, numero }
}

// ── Aprobar planilla: rebaja saldo de vacaciones usado + genera partida ──
window.aprobarPlanilla = async () => {
  if (!currentPlanilla || currentPlanilla.estado !== 'borrador') return
  // Préstamos con saldo que no se descontaron por no tener cuota definida.
  if (window._plPrestSinCuota?.length) {
    if (!confirm(`⚠️ ${window._plPrestSinCuota.length} préstamo(s) con saldo NO se descontaron en esta planilla ` +
      `porque no tienen cuota quincenal definida:\n\n · ` +
      window._plPrestSinCuota.slice(0, 8).join('\n · ') +
      (window._plPrestSinCuota.length > 8 ? `\n · …y ${window._plPrestSinCuota.length - 8} más` : '') +
      `\n\n¿Aprobar de todos modos?`)) return
  }
  // Bloqueo extra: aprobar sin asistencia significa pagar 15 días a todos.
  if (window._plSinAsistencia) {
    if (!confirm('⚠️ ATENCIÓN: no hay asistencia guardada para este período.\n\n' +
      'Todos los empleados se van a pagar con 15 días (quincena completa), sin faltas ni descuentos.\n\n' +
      '¿Continuar de todos modos?')) return
  }
  // Y el caso de a uno: sin marcas, sin permisos y sin incapacidad no hay NADA
  // que diga qué hizo esa persona en la quincena, así que se le pagan 15 días
  // como trabajados. El neto no lo delata; hay que mirarlo a mano.
  const _sinRastro = window._plSinRastro || []
  if (_sinRastro.length) {
    if (!confirm(`⚠️ ${_sinRastro.length} empleado(s) sin NINGÚN dato en el período:\n\n · ` +
      _sinRastro.slice(0, 10).join('\n · ') +
      (_sinRastro.length > 10 ? `\n · …y ${_sinRastro.length - 10} más` : '') +
      '\n\nNo tienen marcas, ni permisos, ni incapacidad. Se les pagan 15 días como ' +
      'trabajados.\n\nSi alguno estuvo de vacaciones o ausente, cancelá y registrale el ' +
      'permiso primero.\n\n¿Aprobar de todos modos?')) return
  }
  if (!confirm('¿Aprobar esta planilla? Se rebajará del saldo de vacaciones los días cubiertos en esta quincena.')) return

  const sb = getSb()
  const periodo = currentPlanilla.periodo
  const fechaMov = currentPlanilla.fecha_fin || new Date().toISOString().slice(0, 10)
  const quienId = window._currentProfile?.()?.nombre || null

  // Candado anti doble-rebaja: ¿ya hay movimientos 'permiso' de esta planilla?
  const { data: yaAplicado, error: gErr } = await sb.from('vacaciones_movimientos')
    .select('id').eq('tipo', 'permiso').eq('periodo', periodo).limit(1)
  if (gErr) { window.toast?.('No se pudo verificar movimientos de vacaciones: ' + gErr.message, 'error'); return }
  const yaSeAplico = (yaAplicado || []).length > 0

  // Rebajar saldo de vacaciones por los días cubiertos (una sola vez por período).
  // IMPORTANTE: primero se inserta el movimiento (y se valida); SOLO si grabó, se rebaja
  // el saldo. Así nunca se rebaja sin dejar rastro ni se duplica al regenerar/reaprobar.
  let rebajados = 0
  const errores = []
  if (!yaSeAplico) {
    const conVac = currentDetalle.filter(d => (d.vacaciones || 0) > 0 && d.empleado_id)
    for (const d of conVac) {
      const rate = (d.sueldo_mensual || 0) / 30
      if (rate <= 0) continue
      const diasCubiertos = Math.round((d.vacaciones / rate) * 1000) / 1000  // se recupera del monto guardado
      if (diasCubiertos <= 0) continue
      const { data: emp } = await sb.from('empleados')
        .select('vacaciones_saldo_dias').eq('id', d.empleado_id).maybeSingle()
      const saldoActual = parseFloat(emp?.vacaciones_saldo_dias) || 0
      const saldoNuevo = Math.round((saldoActual - diasCubiertos) * 1000) / 1000

      // 1) Movimiento primero (con verificación de error)
      const { error: mErr } = await sb.from('vacaciones_movimientos').insert({
        empleado_id: d.empleado_id,
        empleado_nombre: d.nombre,
        fecha: fechaMov,
        tipo: 'permiso',
        dias: -diasCubiertos,
        monto: d.vacaciones,
        saldo_resultante: saldoNuevo,
        referencia: `PLANILLA ${periodo}`,
        motivo: 'Permiso a cuenta de vacaciones (planilla)',
        periodo,
        partida_numero: null,
        created_by: quienId
      })
      if (mErr) { errores.push(`${d.nombre}: ${mErr.message}`); continue }  // NO rebaja si no grabó

      // 2) Solo si el movimiento grabó, se rebaja el saldo
      await sb.from('empleados').update({ vacaciones_saldo_dias: saldoNuevo }).eq('id', d.empleado_id)
      rebajados++
    }
  }

  // Si hubo errores grabando movimientos, NO se aprueba (evita rebajas sin rastro).
  if (errores.length) {
    window.toast?.('No se aprobó: error grabando vacaciones → ' + errores[0], 'error')
    return
  }

  // Generar la partida contable (cuadrada; idempotente por período). Si falla, no aprueba.
  const esConf = !!currentPlanilla.es_confidencial
  const part = esConf
    ? await generarPartidaConfidencial(periodo, fechaMov)
    : await generarPartidaPlanilla(periodo, fechaMov)
  if (!part.ok) {
    window.toast?.('No se aprobó: ' + part.error, 'error')
    return
  }

  // Partida de PROVISIONES (13vo, 14vo, vacaciones, cesantía) — junto a la planilla
  let prov = { ok: true, skipped: true, numero: null }
  if (PROVISIONES_CFG.activo) {
    prov = await generarPartidaProvisiones(periodo, fechaMov, esConf)
    if (!prov.ok) {
      window.toast?.('No se aprobó: provisiones → ' + prov.error, 'error')
      return
    }
  }

  // Rebajar el saldo de los préstamos por la cuota deducida (abono primero, luego saldo).
  // Candado por préstamo+período (no rebaja dos veces); inactiva el préstamo al llegar a 0.
  let prestAbonados = 0
  const { data: prestActivos } = await sb.from('prestamos_empleados')
    .select('id, empleado_id, saldo, cuota_quincenal, fecha_primera_deduccion').eq('activo', true).eq('tipo', 'prestamo')
  const { data: abonosPrev, error: abErr } = await sb.from('abonos_prestamo_emp')
    .select('prestamo_id').eq('periodo', periodo)
  if (abErr) { window.toast?.('No se aprobó: no se pudo verificar abonos de préstamo → ' + abErr.message, 'error'); return }
  const yaAbonado = new Set((abonosPrev || []).map(a => a.prestamo_id))
  const errP = []
  for (const d of currentDetalle) {
    let restante = Math.round((d.cxc || 0) * 100) / 100   // total de préstamo deducido en planilla
    if (restante <= 0 || !d.empleado_id) continue
    // Préstamos del empleado, vigentes (1ª deducción ya llegó) y no abonados este período.
    // Se reparte 'restante' entre ellos (cada uno topado por su cuota y su saldo).
    const prestamosEmp = (prestActivos || [])
      .filter(p => p.empleado_id === d.empleado_id && !yaAbonado.has(p.id))
      .filter(p => { const fpd = (p.fecha_primera_deduccion || '').slice(0, 10); return !fpd || fpd <= fechaMov })
      .sort((a, b) => String(a.id).localeCompare(String(b.id)))   // orden estable
    for (const prest of prestamosEmp) {
      if (restante <= 0) break
      const saldoActual = parseFloat(prest.saldo) || 0
      const cuota = parseFloat(prest.cuota_quincenal) || 0
      const abono = Math.round(Math.min(cuota, saldoActual, restante) * 100) / 100
      if (abono <= 0) continue
      const saldoNuevo = Math.round((saldoActual - abono) * 100) / 100
      // 1) Abono primero (traza). 2) Solo si grabó, se rebaja el saldo.
      const { error: aErr } = await sb.from('abonos_prestamo_emp').insert({
        prestamo_id: prest.id, empleado_id: d.empleado_id, empleado_nombre: d.nombre,
        fecha: fechaMov, monto: abono, saldo_resultante: saldoNuevo,
        periodo, origen: 'planilla', created_by: quienId
      })
      if (aErr) { errP.push(`${d.nombre}: ${aErr.message}`); break }
      await sb.from('prestamos_empleados').update({ saldo: saldoNuevo, activo: saldoNuevo > 0 }).eq('id', prest.id)
      restante = Math.round((restante - abono) * 100) / 100
      prestAbonados++
    }
  }
  if (errP.length) { window.toast?.('No se aprobó: error abonando préstamos → ' + errP[0], 'error'); return }

  // Aprobar la planilla
  const { error } = await sb.from('planillas').update({
    estado: 'aprobada',
    aprobada_at: new Date().toISOString()
  }).eq('id', currentPlanilla.id)
  if (error) { window.toast?.('Error aprobando: ' + error.message, 'error'); return }

  currentPlanilla.estado = 'aprobada'
  renderPlanilla()
  let msg = '✅ Planilla aprobada.'
  if (part.skipped) msg += ` Partida #${part.numero} ya existía.`
  else msg += ` Partida #${part.numero} generada (borrador).`
  if (prov.numero) msg += prov.skipped ? ` Provisiones #${prov.numero} ya existía.` : ` Provisiones #${prov.numero} generada (borrador).`
  else if (prov.vacia) msg += ' Sin provisiones (solo socios o base 0).'
  if (yaSeAplico) msg += ' Vacaciones ya estaban aplicadas.'
  else if (rebajados > 0) msg += ` Vacaciones rebajadas a ${rebajados} empleado(s).`
  if (prestAbonados > 0) msg += ` Préstamos abonados: ${prestAbonados}.`
  window.toast?.(msg, 'ok')
  window.logActividad?.('planilla_aprobada', 'rrhh', `${periodo} · partida #${part.numero} · provisiones #${prov.numero || '—'} · vac: ${rebajados} · prest: ${prestAbonados}`)
}

// ── Reabrir planilla: revierte TODO lo de aprobar (super_admin) ──
window.reabrirPlanilla = async () => {
  if (!currentPlanilla) return
  if (window._currentProfile?.()?.rol !== 'super_admin') {
    window.toast?.('Solo un Super Admin puede reabrir una planilla', 'error'); return
  }
  if (currentPlanilla.estado !== 'aprobada' && currentPlanilla.estado !== 'pagada') {
    window.toast?.('La planilla no está aprobada', 'error'); return
  }
  const resp = prompt('Esto REVERTIRÁ la partida, repondrá el saldo de vacaciones y de préstamos, y dejará la planilla en borrador.\n\nEscribí REABRIR para confirmar:')
  if ((resp || '').trim().toUpperCase() !== 'REABRIR') { window.toast?.('Cancelado', 'info'); return }

  const sb = getSb()
  const periodo = currentPlanilla.periodo
  const hoy = new Date().toLocaleDateString('en-CA')
  const quienId = window._currentProfile?.()?.id || null

  try {
    // 1) PARTIDA: borrar si está en borrador; contra-asiento si ya estaba aprobada
    const esConfR = !!currentPlanilla.es_confidencial
    const basePat = esConfR ? `PLANILLA CONFIDENCIAL ${periodo}` : `PLANILLA ${periodo}`
    const provPat = esConfR ? `PROVISION PLANILLA CONFIDENCIAL ${periodo}` : `PROVISION PLANILLA ${periodo}`
    const { data: partidas } = await sb.from('partidas_contables')
      .select('id, numero_partida, estado, total')
      .or(`descripcion.ilike.${basePat}%,descripcion.ilike.${provPat}%`)
    for (const p of (partidas || [])) {
      if (p.estado === 'borrador') {
        await sb.from('lineas_partida').delete().eq('partida_id', p.id)
        await sb.from('partidas_contables').delete().eq('id', p.id)
      } else {
        // Contra-asiento: mismas líneas con débito/crédito invertidos
        const { data: lineas } = await sb.from('lineas_partida').select('*').eq('partida_id', p.id)
        const numRev = await window.siguienteNumeroPartida()
        const descRev = `REVERSION PLANILLA ${periodo} (ANULA PARTIDA #${p.numero_partida})`
        const { data: partidaRev } = await sb.from('partidas_contables').insert({
          centro_costo_id: null, fecha_partida: hoy, numero_partida: numRev, descripcion: descRev,
          tipo_origen: 'otro', estado: 'borrador', total: p.total, generada_por: quienId
        }).select().single()
        if (partidaRev && lineas?.length) {
          await sb.from('lineas_partida').insert(lineas.map(l => ({
            partida_id: partidaRev.id, cuenta_id: l.cuenta_id, cuenta_codigo: l.cuenta_codigo,
            cuenta_nombre: l.cuenta_nombre, tipo: l.tipo === 'debito' ? 'credito' : 'debito',
            monto: l.monto, descripcion: descRev, aplica_fiscal: l.aplica_fiscal
          })))
        }
      }
    }

    // 2) VACACIONES: reponer saldo y borrar movimientos del período
    const { data: movVac } = await sb.from('vacaciones_movimientos')
      .select('id, empleado_id, dias').eq('tipo', 'permiso').eq('periodo', periodo)
    for (const m of (movVac || [])) {
      const { data: emp } = await sb.from('empleados')
        .select('vacaciones_saldo_dias').eq('id', m.empleado_id).maybeSingle()
      const saldo = parseFloat(emp?.vacaciones_saldo_dias) || 0
      const repuesto = Math.round((saldo + Math.abs(parseFloat(m.dias) || 0)) * 1000) / 1000  // dias venían negativos
      await sb.from('empleados').update({ vacaciones_saldo_dias: repuesto }).eq('id', m.empleado_id)
      await sb.from('vacaciones_movimientos').delete().eq('id', m.id)
    }

    // 3) PRÉSTAMOS: reponer saldo, reactivar y borrar abonos del período
    const { data: abonos } = await sb.from('abonos_prestamo_emp')
      .select('id, prestamo_id, monto').eq('periodo', periodo).eq('origen', 'planilla')
    for (const a of (abonos || [])) {
      const { data: prest } = await sb.from('prestamos_empleados')
        .select('saldo').eq('id', a.prestamo_id).maybeSingle()
      const saldo = parseFloat(prest?.saldo) || 0
      const repuesto = Math.round((saldo + (parseFloat(a.monto) || 0)) * 100) / 100
      await sb.from('prestamos_empleados').update({ saldo: repuesto, activo: true }).eq('id', a.prestamo_id)
      await sb.from('abonos_prestamo_emp').delete().eq('id', a.id)
    }

    // 4) PLANILLA: de vuelta a borrador
    await sb.from('planillas').update({ estado: 'borrador', aprobada_at: null }).eq('id', currentPlanilla.id)
    currentPlanilla.estado = 'borrador'
    renderPlanilla()
    window.toast?.('↩️ Planilla reabierta: partida revertida, vacaciones y préstamos repuestos.', 'ok')
    window.logActividad?.('planilla_reabierta', 'rrhh', `${periodo} · vac repuestas: ${(movVac||[]).length} · prest repuestos: ${(abonos||[]).length}`)
  } catch (e) {
    console.error('Error reabriendo planilla:', e)
    window.toast?.('Error al reabrir: ' + e.message, 'error')
  }
}

// ── Exportar a Excel ──
// ── Vouchers de pago: 6 por página (A4) para recortar y entregar ──
window.imprimirVouchersPlanilla = async () => {
  if (!currentDetalle.length) { window.toast?.('No hay planilla para imprimir', 'error'); return }
  // Respeta el filtro visible (sección + nombre): permite imprimir por sección o un empleado.
  let data = currentSeccionFilter ? currentDetalle.filter(d => d.seccion === currentSeccionFilter) : currentDetalle
  if (currentNombreFilter) data = data.filter(d => (d.nombre || '').toUpperCase().includes(currentNombreFilter))
  if (!data.length) { window.toast?.('No hay empleados en el filtro actual', 'error'); return }

  const fechaTxt = s => { if (!s) return ''; const [y, m, dd] = String(s).slice(0, 10).split('-'); return `${dd}/${m}/${y}` }
  const ini = fechaTxt(currentPlanilla?.fecha_inicio)
  const finP = fechaTxt(currentPlanilla?.fecha_fin)
  const periodoTxt = (ini && finP) ? `${ini} al ${finP}` : (currentPlanilla?.periodo || '')

  // ── Desglose de préstamos por empleado (descripción + monto) ───────────────
  // Para que el voucher liste cada préstamo con su descripción. Tras aprobar se usan
  // los abonos reales del período (suman exacto a d.cxc); en borrador se proyecta
  // repartiendo d.cxc entre los préstamos activos vigentes (mismo reparto que la
  // aprobación, sorteado por id), así la suma siempre cuadra con el total deducido.
  const periodo = currentPlanilla?.periodo || ''
  const finP10 = String(currentPlanilla?.fecha_fin || '').slice(0, 10)
  const empIds = [...new Set(data.map(d => d.empleado_id).filter(Boolean))]
  const prestBreakdown = {}   // empleado_id → [{desc, monto}]
  if (empIds.length) {
    const sb = getSb()
    const [{ data: loans }, { data: abonos }] = await Promise.all([
      sb.from('prestamos_empleados')
        .select('id, empleado_id, descripcion, cuota_quincenal, saldo, fecha_primera_deduccion, tipo')
        .in('empleado_id', empIds),
      sb.from('abonos_prestamo_emp')
        .select('prestamo_id, empleado_id, monto').eq('periodo', periodo)
    ])
    const descById = {}
    ;(loans || []).forEach(l => { descById[l.id] = l.descripcion || '' })
    const abonosByEmp = {}
    ;(abonos || []).forEach(a => { (abonosByEmp[a.empleado_id] ||= []).push(a) })
    for (const d of data) {
      const eid = d.empleado_id
      if (!eid) continue
      const cxc = Math.round((d.cxc || 0) * 100) / 100
      if (cxc <= 0) continue
      const lista = []
      if (abonosByEmp[eid]?.length) {
        // Planilla aprobada: montos reales por préstamo.
        for (const a of abonosByEmp[eid]) {
          const m = Math.round((a.monto || 0) * 100) / 100
          if (m > 0) lista.push({ desc: descById[a.prestamo_id] || '', monto: m })
        }
      } else {
        // Borrador: proyección repartiendo cxc entre préstamos activos vigentes.
        const activos = (loans || [])
          .filter(l => l.empleado_id === eid && (l.tipo || 'prestamo') === 'prestamo')
          .filter(l => { const fpd = String(l.fecha_primera_deduccion || '').slice(0, 10); return !fpd || !finP10 || fpd <= finP10 })
          .sort((a, b) => String(a.id).localeCompare(String(b.id)))
        let restante = cxc
        for (const l of activos) {
          if (restante <= 0.005) break
          const cuota = parseFloat(l.cuota_quincenal) || 0
          const saldo = parseFloat(l.saldo) || 0
          const m = Math.round(Math.min(cuota, saldo, restante) * 100) / 100
          if (m > 0) { lista.push({ desc: l.descripcion || '', monto: m }); restante = Math.round((restante - m) * 100) / 100 }
        }
        if (restante > 0.005) lista.push({ desc: '', monto: restante })   // remanente sin info de préstamo
      }
      prestBreakdown[eid] = lista
    }
  }

  const filas = arr => arr.map(([label, val, always]) => {
    const n = Number(val) || 0
    if (!always && Math.abs(n) < 0.005) return ''
    return `<tr><td>${label}</td><td class="num">${fmt(n)}</td></tr>`
  }).join('')

  const voucher = d => {
    const ingresos = filas([
      ['Sueldo quincenal', d.sueldo_quincenal, true],
      [`Horas extra${d.horas_extra ? ` (${d.horas_extra} h)` : ''}`, d.monto_he],
      ['Vacaciones', d.vacaciones],
      ['Incapacidad', d.incapacidad],
      ['Bonificaciones', d.bonificaciones],
      ['Ajuste de sueldo', d.ajuste_sueldo],
      ['Otros ingresos', d.otros_ingresos],
      ['Comisiones', d.comisiones_venta]
    ])
    const prestLineas = prestBreakdown[d.empleado_id] || []
    const dedArr = [
      ['IHSS', d.ihss_laboral],
      ['FOVIIF (vivienda)', d.foviif_laboral],
      ['Impuesto vecinal', d.imp_vecinal],
      ['Anticipos', d.anticipos]
    ]
    if (prestLineas.length) {
      prestLineas.forEach(p => {
        // Un préstamo cuya descripción es de impuesto vecinal se muestra como "Impuesto vecinal"
        // (no como "Préstamo · …"), para que en el voucher se lea igual que la deducción de vecinal.
        const _esVecinal = /impuesto\s*vecinal/i.test(p.desc || '')
        const _label = _esVecinal ? 'Impuesto vecinal' : `Préstamo${p.desc ? ' · ' + p.desc : ''}`
        dedArr.push([_label, p.monto])
      })
    } else if ((d.cxc || 0) > 0.005) {
      dedArr.push(['Préstamo', d.cxc])
    }
    dedArr.push(['Trucha', d.trucha])
    dedArr.push(['Otras deducciones', d.otras_deducciones])
    const deducciones = filas(dedArr) || '<tr><td colspan="2" class="muted">Sin deducciones</td></tr>'
    return `
      <div class="voucher">
        <div class="vh">
          <div class="vh-co">TECNIMAX</div>
          <div class="vh-sub">Comprobante de pago de planilla</div>
          <div class="vh-per">Quincena: ${periodoTxt}</div>
        </div>
        <div class="vemp">
          <div class="vname">${d.nombre || ''}</div>
          <div class="vmeta">${d.seccion || ''} · Días: ${d.dias_trabajados ?? ''} · Pago: ${d.forma_pago || ''}</div>
        </div>
        <table class="vt">
          <tr class="sec"><td colspan="2">INGRESOS</td></tr>
          ${ingresos}
          <tr class="tot"><td>Total devengado</td><td class="num">${fmt(d.total_devengado)}</td></tr>
          <tr class="sec"><td colspan="2">DEDUCCIONES</td></tr>
          ${deducciones}
          <tr class="tot"><td>Total deducciones</td><td class="num">${fmt(d.total_deducciones)}</td></tr>
        </table>
        <div class="vneto"><span>NETO A PAGAR</span><span>L.&nbsp;${fmt(d.sueldo_neto)}</span></div>
        <div class="vfirma">Recibí conforme: ____________________</div>
      </div>`
  }

  const cuerpo = data.map(voucher).join('')

  const html = `<!DOCTYPE html><html lang="es"><head><meta charset="utf-8"><title>Vouchers ${currentPlanilla?.periodo || ''}</title>
  <style>
    *{box-sizing:border-box}
    body{font-family:Arial,Helvetica,sans-serif;margin:0;color:#111}
    .sheet{columns:2;column-gap:6mm}
    .voucher{border:1px dashed #888;border-radius:4px;padding:5mm;margin:0 0 6mm;display:block;font-size:11px;line-height:1.45;break-inside:avoid;-webkit-column-break-inside:avoid;page-break-inside:avoid}
    .vh{text-align:center;border-bottom:1px solid #000;padding-bottom:2mm;margin-bottom:2mm}
    .vh-co{font-size:16px;font-weight:700;letter-spacing:1px}
    .vh-sub,.vh-per{font-size:10px;color:#444}
    .vemp{margin-bottom:2.5mm}
    .vname{font-weight:700;font-size:12.5px}
    .vmeta{font-size:10px;color:#555}
    .vt{width:100%;border-collapse:collapse}
    .vt td{padding:.8mm 0}
    .vt td.num{text-align:right;font-variant-numeric:tabular-nums}
    .vt tr.sec td{font-weight:700;font-size:10px;color:#fff;background:#333;padding:1mm 1.5mm;letter-spacing:.5px}
    .vt tr.tot td{font-weight:700;border-top:1px solid #000}
    .vt td.muted{color:#888;font-style:italic}
    .vneto{display:flex;justify-content:space-between;align-items:center;font-weight:700;font-size:13.5px;background:var(--gold-bg,#f0a500);color:#000;padding:2mm 2.5mm;border-radius:3px;margin-top:3mm}
    .vfirma{font-size:9px;color:#555;margin-top:3mm}
    @page{size:A4 portrait;margin:8mm}
    @media print{.noprint{display:none}}
  </style></head>
  <body>
    <div class="noprint" style="padding:10px;text-align:center">
      <button onclick="window.print()" style="padding:8px 16px;font-size:14px;cursor:pointer"><svg class=ico aria-hidden=true><use href=#i-printer></use></svg> Imprimir</button>
      <span style="color:#666;margin-left:10px">${data.length} voucher(s)</span>
    </div>
    <div class="sheet">${cuerpo}</div>
  </body></html>`

  const win = window.open('', '_blank')
  if (!win) { window.toast?.('Permití las ventanas emergentes para imprimir los vouchers', 'error'); return }
  win.document.write(html)
  win.document.close()
}

window.exportarPlanillaExcel = () => {
  if (!currentDetalle.length) return
  const XLSX = window.XLSX

  const headers = [
    '#', 'Nombre', 'Puesto', 'Sección', 'Centro Costo', 'Sueldo Mensual',
    'Días', 'Sueldo Quincenal', 'Horas Extra', 'Monto H/E',
    'Ajuste Sueldo', 'Vacaciones', 'Incapacidad', 'Bonificaciones',
    'Otros Ingresos', 'Comisiones', 'Total Devengado',
    'Imp. Vecinal', 'Anticipos', 'Préstamo', 'Trucha', 'Otras Ded.',
    'IHSS Laboral', 'FOVIIF Laboral', 'Total Deducciones', 'Sueldo Neto', 'IHSS Patronal',
    'RAP Patronal', 'FOVIIF Patronal',
    'Banco', 'Cuenta', 'Forma Pago'
  ]

  const rows = currentDetalle.map((d, i) => [
    i + 1, d.nombre, d.puesto, d.seccion, d.centro_costo, d.sueldo_mensual,
    d.dias_trabajados, d.sueldo_quincenal, d.horas_extra, d.monto_he,
    d.ajuste_sueldo, d.vacaciones, d.incapacidad, d.bonificaciones,
    d.otros_ingresos, d.comisiones_venta, d.total_devengado,
    d.imp_vecinal, d.anticipos, d.cxc, d.trucha, d.otras_deducciones,
    d.ihss_laboral, d.foviif_laboral || 0, d.total_deducciones, d.sueldo_neto, d.ihss_patronal,
    d.rap_patronal || 0, d.foviif_patronal || 0,
    d.banco, d.cuenta_bancaria, d.forma_pago
  ])

  const ws = XLSX.utils.aoa_to_sheet([
    [`TECNIMAX S. DE R.L.`],
    [`PLANILLA SUELDOS Y SALARIOS`],
    [`${currentPlanilla.periodo}`],
    [],
    headers,
    ...rows
  ])

  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, ws, 'Planilla')
  XLSX.writeFile(wb, `Planilla_${currentPlanilla.periodo}.xlsx`)
  window.logDescarga?.('Planilla (Excel)', `${currentPlanilla.periodo}`)
  window.toast?.('Excel exportado', 'ok')
}


// ══════════════════════════════════════════════
// ═══  3. PRÉSTAMOS A EMPLEADOS  ═══
// ══════════════════════════════════════════════

window.loadPrestamosEmp = async () => {
  // Load employees if needed
  if (allEmpleados.length === 0) {
    const { data } = await getSb().from('empleados').select('*').eq('activo', true).order('nombre')
    allEmpleados = data || []
  }

  const { data, error } = await getSb().from('prestamos_empleados')
    .select('*, empleado:empleados(nombre,cuenta_cxc)')
    .order('created_at', { ascending: false })

  if (error) { window.toast?.('Error: ' + error.message, 'error'); return }
  allPrestamosEmp = data || []

  // Stats
  const activos = allPrestamosEmp.filter(p => p.activo)
  const totalSaldo = activos.reduce((s, p) => s + (p.saldo || 0), 0)
  document.getElementById('stat-pe-activos').textContent = activos.length
  document.getElementById('stat-pe-monto').textContent = 'L. ' + fmt(totalSaldo)

  // Filtro por tipo: los tipos que existen en la tabla (conserva lo elegido)
  const selTipo = document.getElementById('pe-f-tipo')
  if (selTipo) {
    const actual = selTipo.value
    const tipos = [...new Set(allPrestamosEmp.map(p => p.tipo).filter(Boolean))]
      .sort((a, b) => peTipoLabel(a).localeCompare(peTipoLabel(b)))
    selTipo.innerHTML = '<option value="">Todos los tipos</option>' +
      tipos.map(t => `<option value="${t}">${peTipoLabel(t)}</option>`).join('')
    selTipo.value = tipos.includes(actual) ? actual : ''
  }

  // Table
  filtrarPrestamosEmp()

  // Populate employee select in modal
  const sel = document.getElementById('pe-empleado')
  sel.innerHTML = '<option value="">Seleccionar empleado...</option>' +
    allEmpleados.filter(e => e.activo).map(e => `<option value="${e.id}">${e.nombre}</option>`).join('')
}

function peTipoLabel(t) {
  return t === 'prestaciones' ? 'Cargo a prestaciones'
    : t === 'adelanto_aguinaldo' ? 'Adelanto aguinaldo'
    : t === 'adelanto_catorceavo' ? 'Adelanto catorceavo'
    : t === 'prestamo' ? 'Préstamo' : (t || '—')
}

// Fila de totales de lo que se ve (según búsqueda, tipo y estado)
function renderPrestamosEmpTotales(lista) {
  const tf = document.getElementById('tfoot-prestamos-emp')
  if (!tf) return
  if (!lista.length) { tf.innerHTML = ''; return }
  const sum = (k) => lista.reduce((s, p) => s + (Number(p[k]) || 0), 0)
  const activos = lista.filter(p => p.activo)
  const cuota = activos.reduce((s, p) => s + (Number(p.cuota_quincenal) || 0), 0)
  tf.innerHTML = `<tr style="font-weight:700;background:var(--bg3)">
      <td colspan="3">TOTAL · ${lista.length} préstamo(s)${activos.length !== lista.length ? ` · ${activos.length} activo(s)` : ''}</td>
      <td style="text-align:right">L. ${fmt(sum('monto_original'))}</td>
      <td style="text-align:right;color:var(--gold)">L. ${fmt(sum('saldo'))}</td>
      <td style="text-align:right" title="Suma de cuotas de los préstamos activos">L. ${fmt(cuota)}</td>
      <td colspan="4"></td>
    </tr>`
}

function renderPrestamosEmpTable(lista) {
  const tbody = document.getElementById('tbody-prestamos-emp')
  if (!tbody) return
  renderPrestamosEmpTotales(lista)
  if (!lista.length) {
    tbody.innerHTML = '<tr><td colspan="10" style="text-align:center;padding:24px;color:var(--text3)">Sin préstamos</td></tr>'
    return
  }
  const tipoLabel = peTipoLabel
  const sinCuota = (t) => t === 'prestaciones' || t === 'adelanto_aguinaldo' || t === 'adelanto_catorceavo'
  const esSuper = window._currentProfile?.()?.rol === 'super_admin'
  tbody.innerHTML = lista.map(p => `
    <tr style="${!p.activo ? 'opacity:0.5' : ''}">
      <td><strong>${p.empleado?.nombre || '—'}</strong></td>
      <td>${p.descripcion || '—'}</td>
      <td><span style="font-size:11px;padding:2px 8px;background:${p.tipo === 'prestaciones' ? 'rgba(245,158,11,0.15)' : 'var(--bg1)'};border-radius:4px">${tipoLabel(p.tipo)}</span></td>
      <td style="text-align:right">L. ${fmt(p.monto_original)}</td>
      <td style="text-align:right;font-weight:600;color:${p.saldo > 0 ? 'var(--gold)' : 'var(--green)'}">L. ${fmt(p.saldo)}</td>
      <td style="text-align:right">${sinCuota(p.tipo) ? '—' : 'L. ' + fmt(p.cuota_quincenal)}</td>
      <td style="font-size:12px;color:var(--text3)">${p.fecha_prestamo || '—'}</td>
      <td style="font-size:12px;color:var(--text3)">${sinCuota(p.tipo) ? '— (en planilla bono)' : (p.fecha_primera_deduccion || '—')}</td>
      <td>${p.activo ? '<span style="color:var(--gold)">● Activo</span>' : '<span style="color:var(--green)">● Pagado</span>'}</td>
      <td style="white-space:nowrap">
        ${esSuper ? `<button class="btn btn-ghost" style="padding:4px 8px;font-size:12px" onclick="editarPrestamoEmp('${p.id}')"><svg class=ico aria-hidden=true><use href=#i-edit></use></svg> Editar</button>` : ''}
        ${p.activo ? `<button class="btn btn-ghost" style="padding:4px 8px;font-size:12px" onclick="liquidarPrestamoEmp('${p.id}')"><svg class=ico aria-hidden=true><use href=#i-moneybag></use></svg> Liquidar</button>` : ''}
      </td>
    </tr>
  `).join('')
}

window.filtrarPrestamosEmp = () => {
  const q = (document.getElementById('pe-buscar')?.value || '').trim().toUpperCase()
  const tipo = document.getElementById('pe-f-tipo')?.value || ''
  const estado = document.getElementById('pe-f-estado')?.value || ''
  const lista = allPrestamosEmp.filter(p =>
    (!q || (p.empleado?.nombre || '').toUpperCase().includes(q)) &&
    (!tipo || p.tipo === tipo) &&
    (!estado || (estado === 'activo' ? p.activo : !p.activo)))
  renderPrestamosEmpTable(lista)
}

// Mostrar/ocultar cuota y fecha de deducción según el tipo
window.onPrestamoTipoChange = () => {
  const tipo = document.getElementById('pe-tipo').value
  const esPrestaciones = (tipo === 'prestaciones' || tipo === 'adelanto_aguinaldo' || tipo === 'adelanto_catorceavo')
  const cuotaWrap = document.getElementById('pe-cuota-wrap')
  const fechaWrap = document.getElementById('pe-fecha-deduccion-wrap')
  if (cuotaWrap) cuotaWrap.style.display = esPrestaciones ? 'none' : ''
  if (fechaWrap) fechaWrap.style.display = esPrestaciones ? 'none' : ''
  if (esPrestaciones) {
    const c = document.getElementById('pe-cuota'); if (c) c.value = ''
    const f = document.getElementById('pe-fecha-deduccion'); if (f) f.value = ''
  }
}

// Cuenta de gasto PRESTACIONES LABORALES según sección del empleado (GO/GV/GA)
function cuentaPrestaciones(seccion) {
  const p = (seccion || '').trim().toUpperCase().split(/\s+/)[0]
  if (p === 'GV') return '610102-006'
  if (p === 'GA') return '610103-006'
  return '610101-006' // GO (default)
}

window.openModalPrestamoEmp = () => {
  editandoPrestamoId = null
  document.getElementById('pe-monto').value = ''
  document.getElementById('pe-cuota').value = ''
  document.getElementById('pe-descripcion').value = ''
  document.getElementById('pe-tipo').value = 'prestamo'
  document.getElementById('pe-forma-entrega').value = 'efectivo'
  document.getElementById('pe-empleado').value = ''
  document.getElementById('pe-fecha-prestamo').value = new Date().toLocaleDateString('en-CA')
  document.getElementById('pe-fecha-deduccion').value = ''
  const ga = document.getElementById('pe-generar-asiento'); if (ga) ga.checked = (window._peGenerarAsiento !== false)
  // Restaurar campos/título por si venía de una edición
  ;['pe-empleado', 'pe-tipo', 'pe-monto', 'pe-forma-entrega'].forEach(qid => { const el = document.getElementById(qid); if (el) el.disabled = false })
  const aw = document.getElementById('pe-asiento-wrap'); if (aw) aw.style.display = ''
  const tt = document.getElementById('pe-modal-title'); if (tt) tt.textContent = 'Nuevo préstamo / anticipo'
  ensureAdelantoOptions()
  onPrestamoTipoChange()
  openModal('modal-prestamo-emp')
}

// Editar préstamo (solo super_admin): corrige cuota quincenal, descripción y fecha de 1ª
// deducción. No toca empleado/tipo/monto ni re-genera el asiento contable, para no
// descuadrar la partida ya posteada (si el monto está mal, liquidar y recrear).
window.editarPrestamoEmp = (id) => {
  if (window._currentProfile?.()?.rol !== 'super_admin') { window.toast?.('Solo super_admin puede editar préstamos', 'error'); return }
  const p = (allPrestamosEmp || []).find(x => String(x.id) === String(id))
  if (!p) { window.toast?.('Préstamo no encontrado', 'error'); return }
  editandoPrestamoId = id
  ensureAdelantoOptions()
  document.getElementById('pe-empleado').value = p.empleado_id || ''
  document.getElementById('pe-tipo').value = p.tipo || 'prestamo'
  document.getElementById('pe-monto').value = p.monto_original ?? ''
  document.getElementById('pe-cuota').value = p.cuota_quincenal ?? ''
  document.getElementById('pe-descripcion').value = p.descripcion || ''
  document.getElementById('pe-fecha-prestamo').value = (p.fecha_prestamo || '').slice(0, 10)
  document.getElementById('pe-fecha-deduccion').value = (p.fecha_primera_deduccion || '').slice(0, 10)
  onPrestamoTipoChange()
  // Bloquear lo que no debe cambiarse en edición y ocultar el asiento
  ;['pe-empleado', 'pe-tipo', 'pe-monto', 'pe-forma-entrega'].forEach(qid => { const el = document.getElementById(qid); if (el) el.disabled = true })
  const aw = document.getElementById('pe-asiento-wrap'); if (aw) aw.style.display = 'none'
  const tt = document.getElementById('pe-modal-title'); if (tt) tt.textContent = '✏️ Editar préstamo (cuota / descripción / fecha)'
  openModal('modal-prestamo-emp')
}

window.guardarPrestamoEmp = async () => {
  const empleadoId = document.getElementById('pe-empleado').value
  const monto = parseFloat(document.getElementById('pe-monto').value) || 0
  const cuota = parseFloat(document.getElementById('pe-cuota').value) || 0
  const fechaPrestamo = document.getElementById('pe-fecha-prestamo').value
  const fechaDeduccion = document.getElementById('pe-fecha-deduccion').value
  const descripcion = document.getElementById('pe-descripcion').value.trim() || null
  const tipo = document.getElementById('pe-tipo').value
  const formaEntrega = document.getElementById('pe-forma-entrega').value  // efectivo | banco
  const generarAsiento = document.getElementById('pe-generar-asiento')?.checked !== false
  window._peGenerarAsiento = generarAsiento  // recordar la última elección

  if (!empleadoId) { window.toast?.('Seleccioná un empleado', 'error'); return }
  if (monto <= 0) { window.toast?.('Ingresá un monto válido', 'error'); return }
  if (!fechaPrestamo) { window.toast?.('Ingresá la fecha del préstamo', 'error'); return }
  // Un préstamo con cuota en cero queda activo y con saldo, pero la planilla
  // descuenta Math.min(cuota, saldo) = 0 y nunca lo cobra. Los tipos que se
  // liquidan en la planilla de bono (prestaciones, adelantos) sí van sin cuota.
  const _sinCuota = t => t === 'prestaciones' || t === 'adelanto_aguinaldo' || t === 'adelanto_catorceavo'
  if (!_sinCuota(tipo) && cuota <= 0) {
    window.toast?.('Ingresá la cuota quincenal: sin cuota, la planilla nunca lo descuenta', 'error')
    document.getElementById('pe-cuota')?.focus()
    return
  }

  // ── Modo EDICIÓN (solo super_admin): actualiza cuota, descripción y fecha 1ª deducción.
  // No re-postea asiento ni cambia empleado/tipo/monto (evita descuadrar la partida).
  if (editandoPrestamoId) {
    if (window._currentProfile?.()?.rol !== 'super_admin') { window.toast?.('Solo super_admin puede editar préstamos', 'error'); return }
    const { error: errUpd } = await getSb().from('prestamos_empleados').update({
      cuota_quincenal: cuota,
      descripcion,
      fecha_primera_deduccion: fechaDeduccion || null
    }).eq('id', editandoPrestamoId)
    if (errUpd) { window.toast?.('Error: ' + errUpd.message, 'error'); return }
    editandoPrestamoId = null
    closeModal('modal-prestamo-emp')
    window.toast?.('Préstamo actualizado ✓', 'success')
    if (typeof window.loadPrestamosEmp === 'function') window.loadPrestamosEmp()
    return
  }

  const { data: prestamo, error } = await getSb().from('prestamos_empleados').insert({
    empleado_id: empleadoId,
    descripcion,
    tipo,
    monto_original: monto,
    saldo: monto,
    cuota_quincenal: cuota,
    fecha_prestamo: fechaPrestamo,
    fecha_primera_deduccion: fechaDeduccion || null,
    activo: true
  }).select().single()

  if (error) { window.toast?.('Error: ' + error.message, 'error'); return }

  // Generar partida contable automática (cuadrada: Débito CXC / Crédito Caja o Banco)
  const emp = allEmpleados.find(e => e.id === empleadoId)
  if (!generarAsiento) {
    window.toast?.('Préstamo registrado sin asiento contable ✓', 'success')
  } else if (emp?.cuenta_cxc && tipo === 'prestamo') {
    try {
      const sb = getSb()
      const codCredito = formaEntrega === 'banco' ? '110103-001' : '110102-001'
      const nombreOrigen = formaEntrega === 'banco' ? 'BANCO/CHEQUERA' : 'EFECTIVO/CAJA GENERAL'
      // Buscar cuenta CXC del empleado y la cuenta de origen (caja/banco)
      const { data: cuentas } = await sb.from('catalogo_cuentas')
        .select('id, codigo, nombre').in('codigo', [emp.cuenta_cxc, codCredito])
      const cuentaCxC = (cuentas || []).find(c => c.codigo === emp.cuenta_cxc)
      const cuentaOrigen = (cuentas || []).find(c => c.codigo === codCredito)

      if (cuentaCxC && cuentaOrigen) {
        // Obtener siguiente número de partida (atómico)
        const numPartida = await window.siguienteNumeroPartida()

        const descPartida = `PRESTAMO ${emp.nombre} - ${descripcion || nombreOrigen}`.toUpperCase()

        // Crear partida borrador
        const { data: partida, error: pErr } = await sb.from('partidas_contables').insert({
          centro_costo_id: null,
          fecha_partida: fechaPrestamo,
          numero_partida: numPartida,
          descripcion: descPartida,
          tipo_origen: 'otro',
          estado: 'borrador',
          total: monto,
          generada_por: window._currentProfile?.()?.id || null
        }).select().single()
        if (pErr || !partida) throw new Error(pErr?.message || 'No se creó la partida')

        // Líneas: Débito CXC empleado / Crédito Caja o Banco (CUADRADA)
        const { error: lErr } = await sb.from('lineas_partida').insert([
          {
            partida_id: partida.id,
            cuenta_id: cuentaCxC.id, cuenta_codigo: cuentaCxC.codigo, cuenta_nombre: cuentaCxC.nombre,
            tipo: 'debito', monto, descripcion: descPartida, aplica_fiscal: false
          },
          {
            partida_id: partida.id,
            cuenta_id: cuentaOrigen.id, cuenta_codigo: cuentaOrigen.codigo, cuenta_nombre: cuentaOrigen.nombre,
            tipo: 'credito', monto, descripcion: descPartida, aplica_fiscal: false
          }
        ])
        if (lErr) throw new Error(lErr.message)
        window.toast?.(`Préstamo guardado + Partida #${numPartida} (borrador) — entrega por ${nombreOrigen}`, 'success')
      } else {
        window.toast?.('Préstamo guardado. No se encontró la cuenta CXC o la de origen para la partida.', 'info')
      }
    } catch(e) {
      console.error('Error generando partida:', e)
      window.toast?.('Préstamo guardado, pero hubo error al generar la partida: ' + e.message, 'error')
    }
  } else if (tipo === 'prestaciones') {
    // Cargo a prestaciones: Débito 610x01-006 PRESTACIONES LABORALES (por sección) / Crédito forma de entrega
    try {
      const sb = getSb()
      const codGasto = cuentaPrestaciones(emp?.seccion)
      const codCredito = formaEntrega === 'banco' ? '110103-001' : '110102-001'
      const nombreOrigen = formaEntrega === 'banco' ? 'BANCO/CHEQUERA' : 'EFECTIVO/CAJA GENERAL'
      const { data: cuentas } = await sb.from('catalogo_cuentas')
        .select('id, codigo, nombre').in('codigo', [codGasto, codCredito])
      const cuentaGasto = (cuentas || []).find(c => c.codigo === codGasto)
      const cuentaOrigen = (cuentas || []).find(c => c.codigo === codCredito)
      if (cuentaGasto && cuentaOrigen) {
        const numPartida = await window.siguienteNumeroPartida()
        const descPartida = `CARGO A PRESTACIONES ${emp?.nombre || ''} - ${descripcion || nombreOrigen}`.toUpperCase()
        const { data: partida, error: pErr } = await sb.from('partidas_contables').insert({
          centro_costo_id: null, fecha_partida: fechaPrestamo, numero_partida: numPartida,
          descripcion: descPartida, tipo_origen: 'otro', estado: 'borrador', total: monto,
          generada_por: window._currentProfile?.()?.id || null
        }).select().single()
        if (pErr || !partida) throw new Error(pErr?.message || 'No se creó la partida')
        const { error: lErr } = await sb.from('lineas_partida').insert([
          { partida_id: partida.id, cuenta_id: cuentaGasto.id, cuenta_codigo: cuentaGasto.codigo, cuenta_nombre: cuentaGasto.nombre, tipo: 'debito', monto, descripcion: descPartida, aplica_fiscal: false },
          { partida_id: partida.id, cuenta_id: cuentaOrigen.id, cuenta_codigo: cuentaOrigen.codigo, cuenta_nombre: cuentaOrigen.nombre, tipo: 'credito', monto, descripcion: descPartida, aplica_fiscal: false }
        ])
        if (lErr) throw new Error(lErr.message)
        window.toast?.(`Cargo a prestaciones guardado + Partida #${numPartida} (borrador) — entrega por ${nombreOrigen}`, 'success')
      } else {
        window.toast?.(`Guardado, pero no se encontró la cuenta ${codGasto} o ${codCredito} para la partida.`, 'info')
      }
    } catch(e) {
      console.error('Error generando partida prestaciones:', e)
      window.toast?.('Guardado, pero hubo error al generar la partida: ' + e.message, 'error')
    }
  } else if (tipo === 'adelanto_aguinaldo' || tipo === 'adelanto_catorceavo') {
    // Adelanto de bono: Débito gasto décimo tercer/cuarto (por sección) / Crédito caja o banco
    // (mismo patrón que 'prestaciones'; el gasto del bono se reconoce al pagar el adelanto).
    try {
      const sb = getSb()
      const tipoBono = tipo === 'adelanto_aguinaldo' ? 'aguinaldo' : 'catorceavo'
      const codGasto = cuentaBono(emp?.seccion, tipoBono)
      const codCredito = formaEntrega === 'banco' ? '110103-001' : '110102-001'
      const nombreOrigen = formaEntrega === 'banco' ? 'BANCO/CHEQUERA' : 'EFECTIVO/CAJA GENERAL'
      const { data: cuentas } = await sb.from('catalogo_cuentas')
        .select('id, codigo, nombre').in('codigo', [codGasto, codCredito])
      const cuentaGasto = (cuentas || []).find(c => c.codigo === codGasto)
      const cuentaOrigen = (cuentas || []).find(c => c.codigo === codCredito)
      if (cuentaGasto && cuentaOrigen) {
        const numPartida = await window.siguienteNumeroPartida()
        const etiqueta = tipoBono === 'aguinaldo' ? 'ADELANTO AGUINALDO' : 'ADELANTO CATORCEAVO'
        const descPartida = `${etiqueta} ${emp?.nombre || ''} - ${descripcion || nombreOrigen}`.toUpperCase()
        const { data: partida, error: pErr } = await sb.from('partidas_contables').insert({
          centro_costo_id: null, fecha_partida: fechaPrestamo, numero_partida: numPartida,
          descripcion: descPartida, tipo_origen: 'otro', estado: 'borrador', total: monto,
          generada_por: window._currentProfile?.()?.id || null
        }).select().single()
        if (pErr || !partida) throw new Error(pErr?.message || 'No se creó la partida')
        const { error: lErr } = await sb.from('lineas_partida').insert([
          { partida_id: partida.id, cuenta_id: cuentaGasto.id, cuenta_codigo: cuentaGasto.codigo, cuenta_nombre: cuentaGasto.nombre, tipo: 'debito', monto, descripcion: descPartida, aplica_fiscal: false },
          { partida_id: partida.id, cuenta_id: cuentaOrigen.id, cuenta_codigo: cuentaOrigen.codigo, cuenta_nombre: cuentaOrigen.nombre, tipo: 'credito', monto, descripcion: descPartida, aplica_fiscal: false }
        ])
        if (lErr) throw new Error(lErr.message)
        window.toast?.(`${etiqueta} guardado + Partida #${numPartida} (borrador) — entrega por ${nombreOrigen}`, 'success')
      } else {
        window.toast?.(`Guardado, pero no se encontró la cuenta ${codGasto} o ${codCredito} en el catálogo.`, 'info')
      }
    } catch(e) {
      console.error('Error generando partida adelanto bono:', e)
      window.toast?.('Guardado, pero hubo error al generar la partida: ' + e.message, 'error')
    }
  } else {
    window.toast?.('Préstamo registrado ✓', 'ok')
  }

  closeModal('modal-prestamo-emp')
  window.logActividad?.('prestamo_emp_creado', 'rrhh', `${emp?.nombre || ''} · L.${monto} · ${tipo}`)
  await loadPrestamosEmp()
}

let _liqCtx = null  // contexto de la liquidación en curso

window.onLiqFormaChange = () => {
  const f = document.getElementById('liq-forma').value
  document.getElementById('liq-fld-condon').style.display = f === 'condonado' ? '' : 'none'
}

window.liquidarPrestamoEmp = async (id) => {
  const sb = getSb()
  const { data: prest } = await sb.from('prestamos_empleados')
    .select('id, empleado_id, saldo, empleado:empleados(nombre, cuenta_cxc)').eq('id', id).maybeSingle()
  if (!prest) { window.toast?.('No se encontró el préstamo', 'error'); return }
  _liqCtx = {
    id, empleado_id: prest.empleado_id,
    nombre: prest.empleado?.nombre || '',
    cuenta_cxc: prest.empleado?.cuenta_cxc || null,
    saldo: parseFloat(prest.saldo) || 0
  }
  document.getElementById('liq-nombre').textContent = _liqCtx.nombre
  document.getElementById('liq-saldo').textContent = 'L. ' + _liqCtx.saldo.toFixed(2)
  document.getElementById('liq-forma').value = 'efectivo'
  document.getElementById('liq-cuenta-gasto').value = ''
  document.getElementById('liq-fld-condon').style.display = 'none'
  openModal('modal-liquidar-prestamo')
}

window.confirmarLiquidacion = async () => {
  if (!_liqCtx) return
  const sb = getSb()
  const { id, empleado_id, nombre, cuenta_cxc, saldo } = _liqCtx
  const forma = document.getElementById('liq-forma').value
  const hoy = new Date().toLocaleDateString('en-CA')  // YYYY-MM-DD local
  const quienNombre = window._currentProfile?.()?.nombre || null

  // Candado anti-duplicado: ¿ya hay abono de liquidación para este préstamo?
  const { data: yaLiq } = await sb.from('abonos_prestamo_emp')
    .select('id').eq('prestamo_id', id).eq('origen', 'liquidacion').limit(1)
  const yaLiquidado = (yaLiq || []).length > 0

  // Cuenta de débito (contrapartida) según forma de pago
  let codDebito = null, etiqueta = ''
  if (forma === 'efectivo') { codDebito = '110102-001'; etiqueta = 'EFECTIVO/CAJA' }
  else if (forma === 'banco') { codDebito = '110103-001'; etiqueta = 'BANCO/CHEQUERA' }
  else if (forma === 'condonado') {
    codDebito = (document.getElementById('liq-cuenta-gasto').value || '').trim()
    if (!codDebito) { window.toast?.('Ingresá la cuenta de gasto para la condonación', 'error'); return }
    etiqueta = 'CONDONADO'
  }

  // Partida (Débito caja/banco/gasto / Crédito CXC empleado) — solo si aplica y no se hizo antes
  if (!yaLiquidado && forma !== 'ninguna' && saldo > 0) {
    if (!cuenta_cxc) { window.toast?.('El empleado no tiene cuenta CXC; no se puede contabilizar', 'error'); return }
    const { data: cuentas } = await sb.from('catalogo_cuentas').select('id, codigo, nombre').in('codigo', [cuenta_cxc, codDebito])
    const cCxc = (cuentas || []).find(c => c.codigo === cuenta_cxc)
    const cDeb = (cuentas || []).find(c => c.codigo === codDebito)
    if (!cCxc || !cDeb) { window.toast?.(`No se encontró la cuenta ${!cCxc ? cuenta_cxc : codDebito} en el catálogo`, 'error'); return }
    const numPartida = await window.siguienteNumeroPartida()
    const desc = `LIQUIDACION PRESTAMO ${nombre} - ${etiqueta}`.toUpperCase()
    const { data: partida, error: pErr } = await sb.from('partidas_contables').insert({
      centro_costo_id: null, fecha_partida: hoy, numero_partida: numPartida, descripcion: desc,
      tipo_origen: 'otro', estado: 'borrador', total: saldo, generada_por: window._currentProfile?.()?.id || null
    }).select().single()
    if (pErr || !partida) { window.toast?.('Error creando partida: ' + (pErr?.message || ''), 'error'); return }
    const { error: lErr } = await sb.from('lineas_partida').insert([
      { partida_id: partida.id, cuenta_id: cDeb.id, cuenta_codigo: cDeb.codigo, cuenta_nombre: cDeb.nombre, tipo: 'debito', monto: saldo, descripcion: desc, aplica_fiscal: false },
      { partida_id: partida.id, cuenta_id: cCxc.id, cuenta_codigo: cCxc.codigo, cuenta_nombre: cCxc.nombre, tipo: 'credito', monto: saldo, descripcion: desc, aplica_fiscal: false }
    ])
    if (lErr) { window.toast?.('Error en líneas de partida: ' + lErr.message, 'error'); return }
  }

  // Abono (traza) — solo si no se hizo antes
  if (!yaLiquidado && saldo > 0) {
    const { error: aErr } = await sb.from('abonos_prestamo_emp').insert({
      prestamo_id: id, empleado_id, empleado_nombre: nombre, fecha: hoy, monto: saldo,
      saldo_resultante: 0, periodo: null, origen: 'liquidacion', created_by: quienNombre
    })
    if (aErr) { window.toast?.('Error grabando el abono: ' + aErr.message, 'error'); return }
  }

  // Cerrar el préstamo
  const { error } = await sb.from('prestamos_empleados').update({ saldo: 0, activo: false }).eq('id', id)
  if (error) { window.toast?.('Error: ' + error.message, 'error'); return }

  closeModal('modal-liquidar-prestamo')
  const conPartida = !yaLiquidado && forma !== 'ninguna' && saldo > 0
  window.toast?.('Préstamo liquidado ✓' + (conPartida ? ' + partida (borrador)' : ''), 'ok')
  window.logActividad?.('prestamo_liquidado', 'rrhh', `${nombre} · L.${saldo.toFixed(2)} · ${forma}`)
  _liqCtx = null
  await loadPrestamosEmp()
}

// ── Helper: open/close modals (match app.js pattern) ──
function openModal(id) {
  const m = document.getElementById(id)
  if (m) m.classList.add('open')
}
function closeModal(id) {
  const m = document.getElementById(id)
  if (m) m.classList.remove('open')
}

// ══════════════════════════════════════════════
// ═══  PLANILLA DE BONO (AGUINALDO / CATORCEAVO)  ═══
//  Proporcional por fecha_ingreso (base 30/360). Exenta de IHSS/ISR/vecinal.
//  Deduce solo adelantos del MISMO concepto. Autoinyecta su vista y modal.
// ══════════════════════════════════════════════

// Cuenta de gasto del bono por sección: GO=610101, GV=610102, GA=610103; 003=aguinaldo, 004=catorceavo
function cuentaBono(seccion, tipoBono) {
  const p = (seccion || '').trim().toUpperCase().split(/\s+/)[0]
  const suf = tipoBono === 'aguinaldo' ? '003' : '004'
  if (p === 'GV') return `610102-${suf}`
  if (p === 'GA') return `610103-${suf}`
  return `610101-${suf}` // GO (default)
}

// Diferencia de días en base 30/360 (método US/NASD), como en los ejemplos de la ley
function dias360(d1, d2) {
  let y1 = d1.getFullYear(), m1 = d1.getMonth() + 1, dd1 = d1.getDate()
  let y2 = d2.getFullYear(), m2 = d2.getMonth() + 1, dd2 = d2.getDate()
  if (dd1 === 31) dd1 = 30
  if (dd2 === 31 && dd1 >= 30) dd2 = 30
  return (y2 - y1) * 360 + (m2 - m1) * 30 + (dd2 - dd1)
}

// Días trabajados dentro del período del bono (360 = completó el año → 100%)
function diasBono(fechaIngreso, desde, hasta) {
  const dDesde = new Date(desde + 'T00:00:00'), dHasta = new Date(hasta + 'T00:00:00')
  if (!fechaIngreso) return 360
  const ing = new Date(String(fechaIngreso).slice(0, 10) + 'T00:00:00')
  if (isNaN(ing)) return 360
  if (ing <= dDesde) return 360       // trabajó todo el período
  if (ing > dHasta) return 0          // ingresó después del período
  return Math.min(360, Math.max(0, dias360(ing, dHasta)))
}

function periodoBono(tipoBono, anio) {
  if (tipoBono === 'catorceavo') return { desde: `${anio - 1}-07-01`, hasta: `${anio}-06-30`, label: `CATORCEAVO ${anio}` }
  return { desde: `${anio}-01-01`, hasta: `${anio}-12-31`, label: `AGUINALDO ${anio}` }
}

let _bonoCtx = null  // { tipo, anio, desde, hasta, label, filas, existe }

// Agrega las opciones de adelanto al <select id="pe-tipo"> del modal de préstamos (sin tocar index.html)
function ensureAdelantoOptions() {
  const sel = document.getElementById('pe-tipo')
  if (!sel) return
  const vals = [...sel.options].map(o => o.value)
  if (!vals.includes('adelanto_aguinaldo')) sel.insertAdjacentHTML('beforeend', '<option value="adelanto_aguinaldo">Adelanto de aguinaldo</option>')
  if (!vals.includes('adelanto_catorceavo')) sel.insertAdjacentHTML('beforeend', '<option value="adelanto_catorceavo">Adelanto de catorceavo</option>')
}

// Botón lanzador dentro de la vista de planilla quincenal
function ensureBonoLauncher() {
  if (document.getElementById('btn-planilla-bono')) return
  const anchor = document.getElementById('planilla-resultado')
  if (!anchor || !anchor.parentNode) return
  const btn = document.createElement('button')
  btn.id = 'btn-planilla-bono'; btn.type = 'button'
  btn.className = 'btn btn-ghost'; btn.style.margin = '0 0 12px'
  btn.textContent = '🎁 Planilla de aguinaldo / catorceavo'
  btn.onclick = () => window.abrirPlanillaBono()
  anchor.parentNode.insertBefore(btn, anchor)
}

function ensureBonoModal() {
  if (document.getElementById('modal-planilla-bono')) return
  const div = document.createElement('div')
  div.className = 'modal-backdrop'; div.id = 'modal-planilla-bono'
  const now = new Date()
  let opts = ''
  for (let y = now.getFullYear() - 1; y <= now.getFullYear() + 1; y++) opts += `<option value="${y}" ${y === now.getFullYear() ? 'selected' : ''}>${y}</option>`
  div.innerHTML = `
    <div class="modal" style="width:min(960px,94vw);max-width:960px;max-height:88vh;display:flex;flex-direction:column">
      <div class="modal-header"><h3>🎁 Planilla de aguinaldo / catorceavo</h3><button class="modal-close" onclick="closeModalBono()">✕</button></div>
      <div class="modal-body" style="flex:1;min-height:0;overflow-y:auto">
        <div style="display:flex;gap:14px;align-items:end;flex-wrap:wrap;margin-bottom:12px">
          <div class="fld"><label>Tipo</label><select id="pb-tipo">
            <option value="catorceavo">Catorceavo (14.º · jul–jun · pago junio)</option>
            <option value="aguinaldo">Aguinaldo (13.º · ene–dic · pago diciembre)</option>
          </select></div>
          <div class="fld"><label>Año de pago</label><select id="pb-anio">${opts}</select></div>
          <div class="fld"><label>Fecha de pago</label><input type="date" id="pb-fecha-pago" value="${now.toLocaleDateString('en-CA')}"></div>
          <button class="btn btn-gold" type="button" onclick="window.calcularPlanillaBono()">Calcular →</button>
        </div>
        <div id="pb-periodo" style="font-size:12px;color:var(--text3);margin-bottom:8px"></div>
        <div id="pb-resultado"></div>
      </div>
      <div class="modal-actions">
        <button class="btn btn-ghost" type="button" onclick="closeModalBono()">Cerrar</button>
        <button class="btn btn-ghost" id="pb-btn-excel" type="button" onclick="window.descargarPlanillaBonoExcel()" style="display:none"><svg class=ico aria-hidden=true><use href=#i-download></use></svg> Descargar Excel</button>
        <button class="btn btn-gold" id="pb-btn-partida" type="button" onclick="window.generarPartidaBono()" style="display:none">Generar partida (borrador) + liquidar adelantos</button>
      </div>
    </div>`
  document.body.appendChild(div)
}

window.closeModalBono = () => { const m = document.getElementById('modal-planilla-bono'); if (m) m.classList.remove('open') }

window.abrirPlanillaBono = () => {
  ensureBonoModal()
  _bonoCtx = null
  document.getElementById('pb-resultado').innerHTML = ''
  document.getElementById('pb-periodo').textContent = ''
  document.getElementById('pb-btn-partida').style.display = 'none'
  document.getElementById('pb-btn-excel').style.display = 'none'
  document.getElementById('modal-planilla-bono').classList.add('open')
}

// Baja a Excel lo que se calculó en pantalla, con el sueldo y la fórmula para revisarlo.
window.descargarPlanillaBonoExcel = () => {
  const XLSX = window.XLSX
  if (!XLSX) { window.toast?.('No cargó la librería de Excel, recargá la página', 'error'); return }
  if (!_bonoCtx || !_bonoCtx.filas.length) { window.toast?.('Primero calculá la planilla', 'error'); return }
  const { tipo, desde, hasta, label, filas } = _bonoCtx
  const r2 = x => Math.round(x * 100) / 100
  const titulo = tipo === 'catorceavo' ? 'Catorceavo' : 'Aguinaldo'
  const fechaPago = document.getElementById('pb-fecha-pago')?.value || ''
  const enc = ['#', 'Empleado', 'Sección', 'Fecha ingreso', 'Sueldo mensual', 'Días', '% del año',
    'Bono (sueldo / 360 × días)', 'Adelantos', 'Neto a pagar', 'Cuenta CxC']
  const datos = filas.map((f, i) => [
    i + 1, f.nombre, f.seccion || '', f.fecha_ingreso || '', r2(f.sueldo_mensual), f.dias,
    r2(Math.min(f.dias, 360) / 360 * 100), f.bono_bruto, f.adelantos, f.neto, f.cuenta_cxc || ''
  ])
  const tot = i => r2(filas.reduce((s, f) => s + (f[i] || 0), 0))
  const aoa = [
    [`Planilla de ${titulo} ${label}`],
    [`Período: ${desde} a ${hasta} · Fecha de pago: ${fechaPago} · Base 30/360, exento de IHSS/ISR`],
    [],
    enc,
    ...datos,
    [],
    ['', 'TOTALES', '', '', tot('sueldo_mensual'), '', '', tot('bono_bruto'), tot('adelantos'), tot('neto'), ''],
  ]
  const ws = XLSX.utils.aoa_to_sheet(aoa)
  ws['!cols'] = [4, 38, 12, 13, 15, 7, 10, 24, 13, 15, 14].map(wch => ({ wch }))
  // Formato de lempiras en las columnas de montos
  for (let r = 4; r < aoa.length; r++) {
    for (const c of [4, 7, 8, 9]) {
      const cell = ws[XLSX.utils.encode_cell({ r, c })]
      if (cell && typeof cell.v === 'number') cell.z = '#,##0.00'
    }
  }
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, ws, titulo)
  XLSX.writeFile(wb, `Planilla_${label.replace(/\s+/g, '_')}.xlsx`)
  window.logActividad?.('planilla_bono_descargada', 'rrhh', `${titulo} ${label} · ${filas.length} empleados`)
}

window.calcularPlanillaBono = async () => {
  const tipo = document.getElementById('pb-tipo').value
  const anio = parseInt(document.getElementById('pb-anio').value, 10)
  const { desde, hasta, label } = periodoBono(tipo, anio)
  document.getElementById('pb-periodo').textContent = `Período: ${desde} a ${hasta} · ${label} · (base 30/360, exento de IHSS/ISR)`

  const r2 = x => Math.round(x * 100) / 100
  const sb = getSb()

  // ¿Ya existe esta planilla de bono?
  const { data: yaExiste } = await sb.from('planillas_bono')
    .select('id, estado, partida_numero').eq('tipo', tipo).eq('periodo', label).maybeSingle()

  // Empleados activos
  const { data: emps } = await sb.from('empleados').select('*').eq('activo', true).order('seccion').order('nombre')
  const activos = emps || []

  // Adelantos del MISMO concepto, activos
  const tipoAdel = tipo === 'catorceavo' ? 'adelanto_catorceavo' : 'adelanto_aguinaldo'
  const { data: adelantos } = await sb.from('prestamos_empleados')
    .select('id, empleado_id, saldo, activo, tipo').eq('activo', true).eq('tipo', tipoAdel)
  const adelPorEmp = {}
  for (const a of (adelantos || [])) {
    if (!adelPorEmp[a.empleado_id]) adelPorEmp[a.empleado_id] = { total: 0, prestamos: [] }
    const s = parseFloat(a.saldo) || 0
    adelPorEmp[a.empleado_id].total += s
    adelPorEmp[a.empleado_id].prestamos.push({ id: a.id, saldo: s })
  }

  const filas = activos.map(e => {
    const dias = diasBono(e.fecha_ingreso, desde, hasta)
    const bono = r2((e.sueldo_mensual || 0) / 360 * dias)
    const ad = adelPorEmp[e.id] || { total: 0, prestamos: [] }
    const adel = r2(ad.total)
    return {
      empleado_id: e.id, nombre: e.nombre, seccion: e.seccion, cuenta_cxc: e.cuenta_cxc,
      sueldo_mensual: e.sueldo_mensual || 0, fecha_ingreso: e.fecha_ingreso || null,
      dias, bono_bruto: bono, adelantos: adel, neto: r2(bono - adel), prestamos: ad.prestamos
    }
  }).filter(f => f.bono_bruto > 0 || f.adelantos > 0)

  _bonoCtx = { tipo, anio, desde, hasta, label, filas, existe: yaExiste || null }

  const totBono = r2(filas.reduce((s, f) => s + f.bono_bruto, 0))
  const totAdel = r2(filas.reduce((s, f) => s + f.adelantos, 0))
  const totNeto = r2(filas.reduce((s, f) => s + f.neto, 0))
  const negativos = filas.filter(f => f.neto < 0)

  document.getElementById('pb-resultado').innerHTML = `
    <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:12px;margin-bottom:12px">
      <div class="stat-card"><div class="stat-num" style="font-size:16px">${filas.length}</div><div class="stat-label">Empleados</div></div>
      <div class="stat-card"><div class="stat-num" style="font-size:15px">L. ${fmt(totBono)}</div><div class="stat-label">Bono bruto</div></div>
      <div class="stat-card"><div class="stat-num" style="font-size:15px;color:var(--gold)">L. ${fmt(totAdel)}</div><div class="stat-label">Adelantos</div></div>
      <div class="stat-card"><div class="stat-num" style="font-size:15px;color:var(--green)">L. ${fmt(totNeto)}</div><div class="stat-label">Neto a pagar</div></div>
    </div>
    ${yaExiste ? `<div style="padding:8px 12px;background:rgba(245,158,11,0.12);border-radius:8px;color:var(--gold);font-size:12px;margin-bottom:10px">⚠️ Ya existe la planilla ${label}${yaExiste.partida_numero ? ` (partida #${yaExiste.partida_numero})` : ''}. <button class="btn btn-ghost" style="padding:2px 8px;font-size:11px;margin-left:8px" onclick="window.regenerarBono()"><svg class=ico aria-hidden=true><use href=#i-trash></use></svg> Borrar y regenerar</button></div>` : ''}
    ${negativos.length ? `<div style="padding:8px 12px;background:rgba(239,68,68,0.12);border-radius:8px;color:var(--red);font-size:12px;margin-bottom:10px">⚠️ ${negativos.length} empleado(s) con adelanto mayor al bono (${negativos.map(f => f.nombre).join(', ')}). Corregí antes de generar.</div>` : ''}
    <div class="table-wrap" style="overflow-x:auto"><table style="width:100%;min-width:600px"><thead><tr>
      <th>Empleado</th><th>Sección</th><th>Ingreso</th><th style="text-align:center">Días</th>
      <th style="text-align:right">Bono</th><th style="text-align:right">Adelanto</th><th style="text-align:right">Neto</th>
    </tr></thead><tbody>
    ${filas.map(f => `<tr>
      <td>${f.nombre}</td>
      <td style="font-size:12px">${f.seccion || '—'}</td>
      <td style="font-size:12px;color:var(--text3)">${f.fecha_ingreso || '—'}</td>
      <td style="text-align:center">${f.dias}${f.dias >= 360 ? ' <span style="color:var(--green);font-size:10px">100%</span>' : ''}</td>
      <td style="text-align:right;font-family:var(--mono)">L. ${fmt(f.bono_bruto)}</td>
      <td style="text-align:right;font-family:var(--mono);color:${f.adelantos > 0 ? 'var(--gold)' : 'inherit'}">${f.adelantos > 0 ? 'L. ' + fmt(f.adelantos) : '—'}</td>
      <td style="text-align:right;font-family:var(--mono);font-weight:600;color:${f.neto < 0 ? 'var(--red)' : 'var(--green)'}">L. ${fmt(f.neto)}</td>
    </tr>`).join('')}
    </tbody></table></div>`

  document.getElementById('pb-btn-partida').style.display = (negativos.length || yaExiste) ? 'none' : ''
  document.getElementById('pb-btn-excel').style.display = filas.length ? '' : 'none'
}

window.regenerarBono = async () => {
  if (!_bonoCtx || !_bonoCtx.existe) return
  if (!confirm(`¿Borrar la planilla ${_bonoCtx.label} y regenerar? Se restaurarán los adelantos liquidados (la partida borrador, si existe, deberás anularla manualmente).`)) return
  await borrarPlanillaBono(_bonoCtx.tipo, _bonoCtx.label)
  await window.calcularPlanillaBono()
}

async function borrarPlanillaBono(tipo, label) {
  const sb = getSb()
  const { data: cab } = await sb.from('planillas_bono')
    .select('id, adelantos_liquidados').eq('tipo', tipo).eq('periodo', label).maybeSingle()
  if (!cab) return
  // Restaurar adelantos liquidados (reactivar préstamos con su saldo)
  const liq = Array.isArray(cab.adelantos_liquidados) ? cab.adelantos_liquidados : []
  for (const x of liq) {
    if (x && x.id) await sb.from('prestamos_empleados').update({ saldo: x.saldo, activo: true }).eq('id', x.id)
  }
  await sb.from('detalle_planilla_bono').delete().eq('planilla_bono_id', cab.id)
  await sb.from('planillas_bono').delete().eq('id', cab.id)
}

window.generarPartidaBono = async () => {
  if (!_bonoCtx || !_bonoCtx.filas.length) return
  const { tipo, anio, desde, hasta, label, filas, existe } = _bonoCtx
  if (existe) { window.toast?.(`Ya existe la planilla ${label}. Borrala primero para regenerar.`, 'error'); return }
  if (filas.some(f => f.neto < 0)) { window.toast?.('Hay netos negativos. Corregí los adelantos primero.', 'error'); return }
  const sb = getSb()
  const r2 = x => Math.round(x * 100) / 100

  const btn = document.getElementById('pb-btn-partida'); btn.disabled = true; btn.textContent = 'Procesando...'
  try {
    // Re-chequear idempotencia (por si dos pestañas)
    const { data: dup } = await sb.from('planillas_bono').select('id').eq('tipo', tipo).eq('periodo', label).limit(1)
    if ((dup || []).length) throw new Error(`Ya existe la planilla ${label}.`)

    // Validar cuentas de gasto presentes + chequera
    const codigosGasto = [...new Set(filas.filter(f => f.neto > 0).map(f => cuentaBono(f.seccion, tipo)))]
    const codChequera = '110103-001'
    const { data: cuentas } = await sb.from('catalogo_cuentas').select('id, codigo, nombre').in('codigo', [...codigosGasto, codChequera])
    const mapC = {}; for (const c of (cuentas || [])) mapC[c.codigo] = c
    const faltan = [...codigosGasto, codChequera].filter(c => !mapC[c])
    if (faltan.length) throw new Error('Faltan cuentas en el catálogo: ' + faltan.join(', '))

    // Cabecera
    const fechaPago = document.getElementById('pb-fecha-pago').value || hasta
    const adelantosLiquidados = filas.flatMap(f => (f.prestamos || []).map(p => ({ id: p.id, saldo: p.saldo })))
    const { data: cab, error: cErr } = await sb.from('planillas_bono').insert({
      tipo, periodo: label, fecha_desde: desde, fecha_hasta: hasta, fecha_pago: fechaPago,
      estado: 'borrador', adelantos_liquidados: adelantosLiquidados,
      created_by: window._currentProfile?.()?.id || null
    }).select().single()
    if (cErr || !cab) throw new Error(cErr?.message || 'No se creó la planilla de bono')

    // Detalle
    const det = filas.map(f => ({
      planilla_bono_id: cab.id, empleado_id: f.empleado_id, nombre: f.nombre, seccion: f.seccion,
      cuenta_cxc: f.cuenta_cxc, sueldo_mensual: f.sueldo_mensual, fecha_ingreso: f.fecha_ingreso,
      dias_trabajados: f.dias, bono_bruto: f.bono_bruto, adelantos: f.adelantos, neto: f.neto
    }))
    const { error: dErr } = await sb.from('detalle_planilla_bono').insert(det)
    if (dErr) throw new Error('Detalle: ' + dErr.message)

    // Partida: Débito gasto bono por sección (NETO) / Crédito chequera (NETO). El adelanto ya se gastó.
    const deb = {}
    for (const f of filas) {
      if (f.neto <= 0) continue
      const cod = cuentaBono(f.seccion, tipo)
      deb[cod] = r2((deb[cod] || 0) + f.neto)
    }
    const totalNeto = r2(Object.values(deb).reduce((s, m) => s + m, 0))
    let numPartida = null
    if (totalNeto > 0) {
      const desc = `PLANILLA ${label}`
      numPartida = await window.siguienteNumeroPartida()
      const { data: partida, error: pErr } = await sb.from('partidas_contables').insert({
        centro_costo_id: null, fecha_partida: fechaPago, numero_partida: numPartida,
        descripcion: `${desc} (${filas.length} EMPLEADOS)`, tipo_origen: 'otro', estado: 'borrador',
        total: totalNeto, generada_por: window._currentProfile?.()?.id || null
      }).select().single()
      if (pErr || !partida) throw new Error('Partida: ' + (pErr?.message || ''))
      const lineas = []
      for (const [cod, m] of Object.entries(deb)) {
        const c = mapC[cod]
        lineas.push({ partida_id: partida.id, cuenta_id: c.id, cuenta_codigo: c.codigo, cuenta_nombre: c.nombre, tipo: 'debito', monto: r2(m), descripcion: desc, aplica_fiscal: false })
      }
      const ch = mapC[codChequera]
      lineas.push({ partida_id: partida.id, cuenta_id: ch.id, cuenta_codigo: ch.codigo, cuenta_nombre: ch.nombre, tipo: 'credito', monto: totalNeto, descripcion: desc, aplica_fiscal: false })
      const { error: lErr } = await sb.from('lineas_partida').insert(lineas)
      if (lErr) throw new Error('Líneas: ' + lErr.message)
      await sb.from('planillas_bono').update({ partida_numero: numPartida }).eq('id', cab.id)
    }

    // Liquidar adelantos consumidos (saldo→0, inactivo). Se pueden restaurar al borrar la planilla.
    const idsAdel = adelantosLiquidados.map(x => x.id)
    if (idsAdel.length) await sb.from('prestamos_empleados').update({ saldo: 0, activo: false }).in('id', idsAdel)

    window.toast?.(`Planilla ${label} generada ✓${numPartida ? ` · Partida #${numPartida} (borrador)` : ''} · ${idsAdel.length} adelanto(s) liquidados`, 'success')
    window.logActividad?.('planilla_bono_generada', 'rrhh', `${label} · ${filas.length} empleados · neto L.${totalNeto}`)
    closeModalBono()
    await window.loadPrestamosEmp?.()
  } catch (e) {
    console.error('generarPartidaBono:', e)
    window.toast?.('Error: ' + e.message, 'error')
  } finally {
    btn.disabled = false; btn.textContent = 'Generar partida (borrador) + liquidar adelantos'
  }
}

// ══════════════════════════════════════════════
// ═══  PLANILLA DE BONO EDUCATIVO  ═══
// ══════════════════════════════════════════════
// Beneficio anual (Ley del Bono Educativo, Decreto 43-97). El monto es fijo de la tabla
// STSS según rama + tamaño de empresa (parametrizado en config_planilla); NO depende del
// sueldo. Elegibles: aplica_bono_educativo ✔ + sueldo ≤ tope (2 sal. mín.) + activo + !socio.
// Prorrateo base 30/360 por tiempo laborado en el año. Modelo A: gasto directo (6101xx-008).

function getBonoEduCfg() {
  const cfg = window._configPlanilla || {}
  return {
    monto: parseFloat(cfg.bono_educativo_monto) || 2068.58,
    tope:  parseFloat(cfg.bono_educativo_tope)  || 27970.32,
    anio:  parseInt(cfg.bono_educativo_anio, 10) || new Date().getFullYear()
  }
}

// Cuenta de gasto del bono educativo por sección (sufijo 008): GO=610101, GV=610102, GA=610103
function cuentaBonoEdu(seccion) {
  const p = (seccion || '').trim().toUpperCase().split(/\s+/)[0]
  if (p === 'GV') return '610102-008'
  if (p === 'GA') return '610103-008'
  return '610101-008' // GO (default)
}

let _bonoEduCtx = null  // { anio, desde, hasta, label, monto, tope, filas, existe }

function ensureBonoEduLauncher() {
  if (document.getElementById('btn-bono-educativo')) return
  const anchor = document.getElementById('planilla-resultado')
  if (!anchor || !anchor.parentNode) return
  const btn = document.createElement('button')
  btn.id = 'btn-bono-educativo'; btn.type = 'button'
  btn.className = 'btn btn-ghost'; btn.style.margin = '0 0 12px 8px'
  btn.textContent = '🎒 Planilla de bono educativo'
  btn.onclick = () => window.abrirBonoEducativo()
  const bonoBtn = document.getElementById('btn-planilla-bono')
  if (bonoBtn && bonoBtn.parentNode) bonoBtn.parentNode.insertBefore(btn, bonoBtn.nextSibling)
  else anchor.parentNode.insertBefore(btn, anchor)
}

function ensureBonoEduModal() {
  if (document.getElementById('modal-bono-edu')) return
  const div = document.createElement('div')
  div.className = 'modal-backdrop'; div.id = 'modal-bono-edu'
  const now = new Date()
  const cfg = getBonoEduCfg()
  let opts = ''
  for (let y = now.getFullYear() - 1; y <= now.getFullYear() + 1; y++) opts += `<option value="${y}" ${y === cfg.anio ? 'selected' : ''}>${y}</option>`
  div.innerHTML = `
    <div class="modal" style="width:min(1000px,95vw);max-width:1000px;max-height:88vh;display:flex;flex-direction:column">
      <div class="modal-header"><h3>🎒 Planilla de bono educativo</h3><button class="modal-close" onclick="closeModalBonoEdu()">✕</button></div>
      <div class="modal-body" style="flex:1;min-height:0;overflow-y:auto">
        <div style="display:flex;gap:14px;align-items:end;flex-wrap:wrap;margin-bottom:12px">
          <div class="fld"><label>Año</label><select id="be-anio">${opts}</select></div>
          <div class="fld"><label>Fecha de pago</label><input type="date" id="be-fecha-pago" value="${now.toLocaleDateString('en-CA')}"></div>
          <button class="btn btn-gold" type="button" onclick="window.calcularBonoEducativo()">Calcular →</button>
        </div>
        <div id="be-periodo" style="font-size:12px;color:var(--text3);margin-bottom:8px"></div>
        <div id="be-resultado"></div>
      </div>
      <div class="modal-actions">
        <button class="btn btn-ghost" type="button" onclick="closeModalBonoEdu()">Cerrar</button>
        <button class="btn btn-gold" id="be-btn-partida" type="button" onclick="window.generarBonoEducativo()" style="display:none">Generar partida (borrador)</button>
      </div>
    </div>`
  document.body.appendChild(div)
}

window.closeModalBonoEdu = () => { const m = document.getElementById('modal-bono-edu'); if (m) m.classList.remove('open') }

window.abrirBonoEducativo = () => {
  ensureBonoEduModal()
  _bonoEduCtx = null
  document.getElementById('be-resultado').innerHTML = ''
  document.getElementById('be-periodo').textContent = ''
  document.getElementById('be-btn-partida').style.display = 'none'
  document.getElementById('modal-bono-edu').classList.add('open')
}

// Marca/desmarca quién aplica (persiste empleados.aplica_bono_educativo) y recalcula
window.toggleAplicaBonoEdu = async (empleadoId, checked) => {
  const sb = getSb()
  const { error } = await sb.from('empleados').update({ aplica_bono_educativo: checked }).eq('id', empleadoId)
  if (error) { window.toast?.('No se pudo guardar: ' + error.message, 'error'); return }
  const emp = allEmpleados.find(e => e.id === empleadoId); if (emp) emp.aplica_bono_educativo = checked
  await window.calcularBonoEducativo()
}

window.calcularBonoEducativo = async () => {
  const sb = getSb()
  const r2 = x => Math.round(x * 100) / 100
  const cfg = getBonoEduCfg()
  const anio = parseInt(document.getElementById('be-anio').value, 10)
  const desde = `${anio}-01-01`, hasta = `${anio}-12-31`
  const label = `BONO EDUCATIVO ${anio}`
  document.getElementById('be-periodo').textContent = `Período: ${desde} a ${hasta} · monto base L. ${fmt(cfg.monto)} · tope L. ${fmt(cfg.tope)} · base 30/360 (exento de IHSS/ISR, no integra prestaciones/13.º/14.º)`

  const { data: yaExiste } = await sb.from('planillas_bono_educativo')
    .select('id, estado, partida_numero').eq('periodo', label).maybeSingle()

  const { data: emps } = await sb.from('empleados').select('*').eq('activo', true).order('seccion').order('nombre')
  const candidatos = (emps || []).filter(e => !e.es_socio && (e.sueldo_mensual || 0) <= cfg.tope)

  const filas = candidatos.map(e => {
    const dias = diasBono(e.fecha_ingreso, desde, hasta)
    const aplica = !!e.aplica_bono_educativo
    const monto = aplica ? r2(cfg.monto / 360 * dias) : 0
    return {
      empleado_id: e.id, nombre: e.nombre, seccion: e.seccion, centro_costo: e.centro_costo,
      sueldo_mensual: e.sueldo_mensual || 0, fecha_ingreso: e.fecha_ingreso || null,
      dias, aplica, monto
    }
  })

  _bonoEduCtx = { anio, desde, hasta, label, monto: cfg.monto, tope: cfg.tope, filas, existe: yaExiste || null }

  const aplicables = filas.filter(f => f.aplica)
  const total = r2(aplicables.reduce((s, f) => s + f.monto, 0))

  document.getElementById('be-resultado').innerHTML = `
    <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:12px;margin-bottom:12px">
      <div class="stat-card"><div class="stat-num" style="font-size:16px">${aplicables.length}</div><div class="stat-label">Aplican</div></div>
      <div class="stat-card"><div class="stat-num" style="font-size:16px">${filas.length}</div><div class="stat-label">Elegibles (≤ tope)</div></div>
      <div class="stat-card"><div class="stat-num" style="font-size:15px;color:var(--green)">L. ${fmt(total)}</div><div class="stat-label">Total a pagar</div></div>
    </div>
    ${yaExiste ? `<div style="padding:8px 12px;background:rgba(245,158,11,0.12);border-radius:8px;color:var(--gold);font-size:12px;margin-bottom:10px">⚠️ Ya existe la planilla ${label}${yaExiste.partida_numero ? ` (partida #${yaExiste.partida_numero})` : ''}. <button class="btn btn-ghost" style="padding:2px 8px;font-size:11px;margin-left:8px" onclick="window.regenerarBonoEdu()"><svg class=ico aria-hidden=true><use href=#i-trash></use></svg> Borrar y regenerar</button></div>` : ''}
    <div style="font-size:11px;color:var(--text3);margin-bottom:6px">Marca quién presentó constancia de matrícula (se guarda al instante). Solo aparecen empleados activos, no socios y con sueldo ≤ tope.</div>
    <div class="table-wrap" style="overflow-x:auto"><table style="width:100%;min-width:660px"><thead><tr>
      <th style="text-align:center">Aplica</th><th>Empleado</th><th>Sección</th><th>Ingreso</th>
      <th style="text-align:center">Días</th><th style="text-align:right">Sueldo</th><th style="text-align:right">Bono</th>
    </tr></thead><tbody>
    ${filas.map(f => `<tr style="${f.aplica ? '' : 'opacity:0.55'}">
      <td style="text-align:center"><input type="checkbox" ${f.aplica ? 'checked' : ''} onchange="window.toggleAplicaBonoEdu('${f.empleado_id}', this.checked)"></td>
      <td>${f.nombre}</td>
      <td style="font-size:12px">${f.seccion || '—'}</td>
      <td style="font-size:12px;color:var(--text3)">${f.fecha_ingreso || '—'}</td>
      <td style="text-align:center">${f.dias}${f.dias >= 360 ? ' <span style="color:var(--green);font-size:10px">100%</span>' : ''}</td>
      <td style="text-align:right;font-family:var(--mono);font-size:12px">L. ${fmt(f.sueldo_mensual)}</td>
      <td style="text-align:right;font-family:var(--mono);font-weight:600;color:${f.aplica ? 'var(--green)' : 'var(--text3)'}">${f.aplica ? 'L. ' + fmt(f.monto) : '—'}</td>
    </tr>`).join('')}
    </tbody></table></div>`

  document.getElementById('be-btn-partida').style.display = (yaExiste || aplicables.length === 0) ? 'none' : ''
}

window.regenerarBonoEdu = async () => {
  if (!_bonoEduCtx || !_bonoEduCtx.existe) return
  if (!confirm(`¿Borrar la planilla ${_bonoEduCtx.label} y regenerar? La partida borrador, si existe, deberás anularla manualmente.`)) return
  const sb = getSb()
  const { data: cab } = await sb.from('planillas_bono_educativo').select('id').eq('periodo', _bonoEduCtx.label).maybeSingle()
  if (cab) {
    await sb.from('detalle_bono_educativo').delete().eq('planilla_id', cab.id)
    await sb.from('planillas_bono_educativo').delete().eq('id', cab.id)
  }
  await window.calcularBonoEducativo()
}

window.generarBonoEducativo = async () => {
  if (!_bonoEduCtx) return
  const { anio, desde, hasta, label, monto, tope, filas, existe } = _bonoEduCtx
  if (existe) { window.toast?.(`Ya existe la planilla ${label}. Bórrala primero para regenerar.`, 'error'); return }
  const aplicables = filas.filter(f => f.aplica && f.monto > 0)
  if (!aplicables.length) { window.toast?.('No hay empleados marcados que apliquen.', 'error'); return }
  const sb = getSb()
  const r2 = x => Math.round(x * 100) / 100

  const btn = document.getElementById('be-btn-partida'); btn.disabled = true; btn.textContent = 'Procesando...'
  try {
    const { data: dup } = await sb.from('planillas_bono_educativo').select('id').eq('periodo', label).limit(1)
    if ((dup || []).length) throw new Error(`Ya existe la planilla ${label}.`)

    const codigosGasto = [...new Set(aplicables.map(f => cuentaBonoEdu(f.seccion)))]
    const codChequera = '110103-001'
    const { data: cuentas } = await sb.from('catalogo_cuentas').select('id, codigo, nombre').in('codigo', [...codigosGasto, codChequera])
    const mapC = {}; for (const c of (cuentas || [])) mapC[c.codigo] = c
    const faltan = [...codigosGasto, codChequera].filter(c => !mapC[c])
    if (faltan.length) throw new Error('Faltan cuentas en el catálogo: ' + faltan.join(', '))

    const fechaPago = document.getElementById('be-fecha-pago').value || hasta
    const total = r2(aplicables.reduce((s, f) => s + f.monto, 0))

    const { data: cab, error: cErr } = await sb.from('planillas_bono_educativo').insert({
      anio, periodo: label, fecha_desde: desde, fecha_hasta: hasta, fecha_pago: fechaPago,
      monto_unitario: monto, tope_salario: tope, estado: 'borrador',
      created_by: window._currentProfile?.()?.id || null
    }).select().single()
    if (cErr || !cab) throw new Error(cErr?.message || 'No se creó la planilla de bono educativo')

    const det = aplicables.map(f => ({
      planilla_id: cab.id, empleado_id: f.empleado_id, nombre: f.nombre, seccion: f.seccion,
      centro_costo: f.centro_costo, sueldo_mensual: f.sueldo_mensual, fecha_ingreso: f.fecha_ingreso,
      dias_trabajados: f.dias, monto: f.monto
    }))
    const { error: dErr } = await sb.from('detalle_bono_educativo').insert(det)
    if (dErr) throw new Error('Detalle: ' + dErr.message)

    // Partida borrador: Débito gasto bono educativo (6101xx-008) por sección / Crédito chequera
    const deb = {}
    for (const f of aplicables) {
      const cod = cuentaBonoEdu(f.seccion)
      deb[cod] = r2((deb[cod] || 0) + f.monto)
    }
    const desc = `PLANILLA ${label}`
    const numPartida = await window.siguienteNumeroPartida()
    const { data: partida, error: pErr } = await sb.from('partidas_contables').insert({
      centro_costo_id: null, fecha_partida: fechaPago, numero_partida: numPartida,
      descripcion: `${desc} (${aplicables.length} EMPLEADOS)`, tipo_origen: 'nomina', estado: 'borrador',
      total, generada_por: window._currentProfile?.()?.id || null
    }).select().single()
    if (pErr || !partida) throw new Error('Partida: ' + (pErr?.message || ''))

    const lineas = []
    for (const [cod, m] of Object.entries(deb)) {
      const c = mapC[cod]
      lineas.push({ partida_id: partida.id, cuenta_id: c.id, cuenta_codigo: c.codigo, cuenta_nombre: c.nombre, tipo: 'debito', monto: r2(m), descripcion: desc, aplica_fiscal: false })
    }
    const ch = mapC[codChequera]
    lineas.push({ partida_id: partida.id, cuenta_id: ch.id, cuenta_codigo: ch.codigo, cuenta_nombre: ch.nombre, tipo: 'credito', monto: total, descripcion: desc, aplica_fiscal: false })
    const { error: lErr } = await sb.from('lineas_partida').insert(lineas)
    if (lErr) throw new Error('Líneas: ' + lErr.message)

    await sb.from('planillas_bono_educativo').update({ partida_numero: numPartida }).eq('id', cab.id)

    window.toast?.(`Planilla ${label} generada ✓ · Partida #${numPartida} (borrador) · ${aplicables.length} empleados · L. ${fmt(total)}`, 'success')
    window.logActividad?.('bono_educativo_generado', 'rrhh', `${label} · ${aplicables.length} empleados · L.${total}`)
    closeModalBonoEdu()
  } catch (e) {
    console.error('generarBonoEducativo:', e)
    window.toast?.('Error: ' + e.message, 'error')
  } finally {
    btn.disabled = false; btn.textContent = 'Generar partida (borrador)'
  }
}

})(); // end IIFE