window.__repBuild = '20260905e-rentab-filtros-memoria'
// ══════════════════════════════════════════════
// ── REPORTES FINANCIEROS · js/reportes.js
// ── Depende de: window._sb, window._empresas(), window.catalogoCuentas, 
// ── window.XLSX, window.toast, window.editarPartida (de app.js)
// ── window._todosLosCentros(), window._currentProfile()
// ══════════════════════════════════════════════

const fmtL = (v) => (v || 0).toLocaleString('es-HN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const getSb = () => window._sb
const getEmpresas = () => window._empresas ? window._empresas() : []
const getCatalogo = () => window.catalogoCuentas || []

// ── PRIVACIDAD: Helpers ──
const esSuperAdmin = () => {
  const p = window._currentProfile ? window._currentProfile() : null
  // Usa el rol REAL: app.js aliasa 'admin' -> 'super_admin' (guardando el real en _rolReal).
  // Para la privacidad de centros de costo, un admin NO debe contar como super_admin.
  return (p?._rolReal || p?.rol) === 'super_admin'
}

const getCentrosPrivados = () => {
  const todos = window._todosLosCentros ? window._todosLosCentros() : []
  return todos.filter(c => c.privado)
}

const getIdsPrivados = () => new Set(getCentrosPrivados().map(c => c.id))

// Centros que se consolidan en una sola cuenta en reportes consolidados (ej. Adony Posadas → 110202-001).
// Devuelve Map<centro_id, codigo_cuenta_destino> leído de centros_costo.consolidar_en_cuenta
const getCentrosConsolidacion = () => {
  const todos = window._todosLosCentros ? window._todosLosCentros() : []
  const m = new Map()
  todos.forEach(c => { if (c.consolidar_en_cuenta) m.set(c.id, c.consolidar_en_cuenta) })
  return m
}

const getNombreCentro = (id) => {
  const todos = window._todosLosCentros ? window._todosLosCentros() : []
  const c = todos.find(x => x.id === id)
  return c ? c.nombre : id
}

// Centros visibles para selects de reportes (sin privados para no-super_admin)
const getEmpresasReporte = () => {
  if (esSuperAdmin()) return getEmpresas()
  const idsPriv = getIdsPrivados()
  return getEmpresas().filter(e => !idsPriv.has(e.id))
}


// ── AUXILIAR DE CUENTAS ──

let auxData = null

window.initAuxiliar = function() {
  const hoy = new Date()
  const primerDia = new Date(hoy.getFullYear(), hoy.getMonth(), 1).toISOString().split('T')[0]
  const ultimoDia = hoy.toISOString().split('T')[0]
  document.getElementById('aux-fecha-ini').value = primerDia
  document.getElementById('aux-fecha-fin').value = ultimoDia
  document.getElementById('aux-resultado').classList.add('hidden')
  document.getElementById('btn-auxiliar-xlsx').style.display = 'none'
  auxData = null

  // Limpiar drill-down desde Estado de Resultados (si venía de ahí)
  erDrillState = null
  document.getElementById('btn-volver-er')?.remove()

  // Llenar centros de costo (sin privados para no-super_admin)
  const sel = document.getElementById('aux-centro')
  sel.innerHTML = '<option value="">Todos</option>' + getEmpresasReporte().map(e => `<option value="${e.id}">${e.nombre}</option>`).join('')

  injectAuxBusquedaGlobal()
  const bg = document.getElementById('aux-buscar-global'); if (bg) bg.value = ''
}

// Pequeño escape para el render de la búsqueda global
// ── BITÁCORA DE LECTURA ──
// El log de actividad guardaba solo lo que la gente CAMBIABA. Quién miró un
// reporte o se llevó el Excel no quedaba en ningún lado, así que no había forma
// de contestar "¿qué consultó y qué se bajó Carolina?". Estas dos lo anotan.
// _logVer se llama cuando se dispara la consulta, no cuando termina: lo que
// interesa es qué pidió la persona, aunque la consulta no devuelva nada.
const _logVer = (reporte, detalle) => window.logConsulta?.(reporte, detalle)
const _logBajar = (reporte, detalle) => window.logDescarga?.(reporte, detalle)
// El centro y el libro se guardan por nombre, no por id: un uuid en la bitácora
// no le dice nada a quien la lee dentro de seis meses.
const _logCentro = (id) => {
  if (!id) return 'todos los centros'
  const c = (window._allCentros?.() || []).find(x => String(x.id) === String(id))
  return c ? c.nombre : 'centro ' + id
}
const _logLibro = (v) => !v || v === 'todos' ? 'ambos libros' : 'libro ' + v

function auxEsc(s) {
  return String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))
}

// Inyecta el campo de búsqueda global (texto libre en descripción de líneas y partidas),
// una sola vez, entre los filtros y el área de resultados. No requiere tocar index.html.
function injectAuxBusquedaGlobal() {
  if (document.getElementById('aux-buscar-global')) return
  const resultado = document.getElementById('aux-resultado')
  if (!resultado || !resultado.parentNode) return
  const cont = document.createElement('div')
  cont.id = 'aux-busqueda-global-card'
  cont.style.cssText = 'margin:0 0 16px 0;padding:12px 14px;border-radius:var(--radius);background:var(--bg3);border:1px dashed var(--gold)'
  cont.innerHTML = `
    <label style="display:block;font-size:11px;letter-spacing:.5px;color:var(--text3);margin-bottom:6px">🔎 BUSCAR EN DESCRIPCIÓN · TODAS LAS CUENTAS</label>
    <input type="text" id="aux-buscar-global" placeholder="ej. 7191 alquiler — busca en el rango de fechas, sin importar la cuenta"
      style="width:100%;box-sizing:border-box;padding:9px 12px;border-radius:var(--radius);border:1px solid var(--border);background:var(--bg2);color:var(--text);font-size:13px"
      onkeydown="if(event.key==='Enter'){event.preventDefault();generarAuxiliar()}">
    <div style="font-size:11px;color:var(--text3);margin-top:6px">Con texto aquí la cuenta es opcional: barre todas las cuentas y muestra en qué partida y cuenta quedó cada coincidencia. Varias palabras = todas deben aparecer. Clic en una fila abre la partida.</div>`
  resultado.parentNode.insertBefore(cont, resultado)
}

window.openAuxCuentaDD = () => {
  const dd = document.getElementById('aux-cuenta-dd')
  dd.style.display = 'block'
  const inputVal = document.getElementById('aux-cuenta-input').value.trim()
  const codigoActual = inputVal.split(' ')[0]
  if (codigoActual.length === 6 && !codigoActual.includes('-')) {
    const catalogo = getCatalogo()
    const grupo = catalogo.find(c => c.codigo === codigoActual && c.activa)
    if (grupo && catalogo.some(h => h.activa && h.codigo.startsWith(codigoActual + '-'))) {
      selectAuxCuenta(grupo.id, grupo.codigo, grupo.nombre, true)
    }
  }
  filterAuxCuentas(inputVal)
}

window.filterAuxCuentas = (val) => {
  auxCuentaDDIndex = -1
  const dd = document.getElementById('aux-cuenta-dd')
  dd.style.display = 'block'
  const term = (val || '').toLowerCase().trim()
  const catalogo = getCatalogo()

  // Helper: is this code a group? (has children with codigo + '-XXX')
  const tieneHijas = (codigo) => catalogo.some(h => h.activa && h.codigo.startsWith(codigo + '-'))
  const esGrupo = (c) => c.codigo.length === 6 && !c.codigo.includes('-') && tieneHijas(c.codigo)

  const filtered = catalogo
    .filter(c => c.activa)
    .filter(c => {
      // Show accounts with dash (detail subcuentas)
      if (c.codigo.includes('-')) return true
      // Show level 4 groups that have children
      if (esGrupo(c)) return true
      return false
    })
    .filter(c => !term || c.codigo.toLowerCase().includes(term) || c.nombre.toLowerCase().includes(term))
    .slice(0, 40)

  dd.innerHTML = filtered.length ? filtered.map(c => {
    const isGrp = esGrupo(c)
    return `<div class="cuenta-opt" onclick="selectAuxCuenta('${c.id}','${c.codigo}','${c.nombre.replace(/'/g, '')}',${isGrp})" style="${isGrp ? 'background:var(--bg3);font-weight:600' : ''}">
      <span style="color:var(--gold);font-family:var(--mono)">${c.codigo}</span> ${c.nombre} ${isGrp ? '<span style="font-size:10px;color:var(--text3)">(grupo)</span>' : ''}
    </div>`
  }).join('') : '<div style="padding:10px;color:var(--text3);font-size:12px">No se encontraron cuentas</div>'

  // Auto-detect group from typed value
  const codigoTyped = term.split(' ')[0]
  const rangoDiv = document.getElementById('aux-rango-sub')
  if (codigoTyped.length === 6 && !codigoTyped.includes('-')) {
    const grupo = filtered.find(c => c.codigo.toLowerCase() === codigoTyped && esGrupo(c))
    if (grupo) {
      document.getElementById('aux-cuenta-id').value = grupo.id
      document.getElementById('aux-cuenta-es-grupo').value = grupo.codigo
      const hijas = catalogo.filter(c => c.activa && c.codigo.startsWith(grupo.codigo + '-'))
      const sufijos = hijas.map(c => c.codigo.split('-').pop()).sort()
      document.getElementById('aux-sub-desde').value = sufijos[0] || '001'
      document.getElementById('aux-sub-hasta').value = sufijos[sufijos.length - 1] || '999'
      document.getElementById('aux-rango-info').textContent = `${hijas.length} subcuentas (${sufijos[0] || '?'} a ${sufijos[sufijos.length - 1] || '?'})`
      rangoDiv.style.display = 'grid'
      return
    }
  }
  if (codigoTyped.includes('-') || codigoTyped.length > 6 || codigoTyped.length < 6) {
    rangoDiv.style.display = 'none'
    document.getElementById('aux-cuenta-es-grupo').value = ''
  }
}

window.selectAuxCuenta = (id, codigo, nombre, isGroup) => {
  document.getElementById('aux-cuenta-input').value = `${codigo} ${nombre}`
  document.getElementById('aux-cuenta-id').value = id
  document.getElementById('aux-cuenta-dd').style.display = 'none'
  document.getElementById('aux-cuenta-es-grupo').value = isGroup ? codigo : ''
  auxCuentaDDIndex = -1

  const rangoDiv = document.getElementById('aux-rango-sub')
  if (isGroup) {
    rangoDiv.style.display = 'grid'
    const hijas = getCatalogo().filter(c => c.activa && c.codigo.includes('-') && c.codigo.startsWith(codigo + '-'))
    const sufijos = hijas.map(c => c.codigo.split('-').pop()).sort()
    document.getElementById('aux-sub-desde').value = sufijos[0] || '001'
    document.getElementById('aux-sub-hasta').value = sufijos[sufijos.length - 1] || '999'
    document.getElementById('aux-rango-info').textContent = `${hijas.length} subcuentas disponibles (${sufijos[0] || '?'} a ${sufijos[sufijos.length - 1] || '?'})`
  } else {
    rangoDiv.style.display = 'none'
  }
}

let auxCuentaDDIndex = -1

window.navAuxCuentaDD = (e) => {
  const dd = document.getElementById('aux-cuenta-dd')
  if (!dd || dd.style.display === 'none') return
  const opts = dd.querySelectorAll('.cuenta-opt')
  if (!opts.length) return

  if (e.key === 'ArrowDown') {
    e.preventDefault()
    auxCuentaDDIndex = Math.min(auxCuentaDDIndex + 1, opts.length - 1)
    opts.forEach((o, i) => o.style.background = i === auxCuentaDDIndex ? 'var(--bg3)' : '')
    opts[auxCuentaDDIndex].scrollIntoView({ block: 'nearest' })
  } else if (e.key === 'ArrowUp') {
    e.preventDefault()
    auxCuentaDDIndex = Math.max(auxCuentaDDIndex - 1, 0)
    opts.forEach((o, i) => o.style.background = i === auxCuentaDDIndex ? 'var(--bg3)' : '')
    opts[auxCuentaDDIndex].scrollIntoView({ block: 'nearest' })
  } else if (e.key === 'Enter') {
    e.preventDefault()
    if (auxCuentaDDIndex >= 0 && opts[auxCuentaDDIndex]) {
      opts[auxCuentaDDIndex].click()
    }
  } else if (e.key === 'Escape') {
    dd.style.display = 'none'
    auxCuentaDDIndex = -1
  } else {
    auxCuentaDDIndex = -1
  }
}

// Cerrar dropdown al hacer click fuera
document.addEventListener('click', (e) => {
  if (!e.target.closest('#aux-cuenta-input') && !e.target.closest('#aux-cuenta-dd')) {
    const dd = document.getElementById('aux-cuenta-dd')
    if (dd) dd.style.display = 'none'
  }
})

// PostgREST corta cada respuesta a ~1000 filas y .limit() NO sube ese tope. Para reportes
// que agregan muchas líneas (balanza, estado de resultados, saldo anterior del auxiliar) hay
// que paginar o se pierden filas en silencio (descuadra el reporte). buildQuery() debe
// construir una consulta NUEVA en cada llamada y traer un .order estable (ej. .order('id')).
async function _fetchAllPaginado(buildQuery, pageSize = 1000) {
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

// Saldo acumulado de la cuenta ANTES de fechaIni (el "vienen")
async function _auxSaldoAnterior(cuenta, fechaIni, centroId, libro, estadoFiltro) {
  const lineas = await _fetchAllPaginado(() => {
    let q = getSb().from('lineas_partida')
      .select('tipo, monto, centro_costo_id, partida:partidas_contables(fecha_partida, estado)')
      .eq('cuenta_id', cuenta.id)
      .lt('partida.fecha_partida', fechaIni)
      .order('id', { ascending: true })
    if (centroId) q = q.eq('centro_costo_id', centroId)
    if (libro === 'fiscal') q = q.eq('aplica_fiscal', true)
    if (libro === 'interno') q = q.eq('aplica_fiscal', false)
    return q
  })
  let filtered = (lineas || []).filter(l => l.partida && l.partida.fecha_partida)
  if (estadoFiltro !== 'todos') filtered = filtered.filter(l => l.partida.estado === estadoFiltro)
  if (!centroId && !esSuperAdmin()) {
    const idsPriv = getIdsPrivados()
    filtered = filtered.filter(l => !l.centro_costo_id || !idsPriv.has(l.centro_costo_id))
  }
  // Excluir centros consolidados (ej. Adony Posadas) en vista "todos", para todos los usuarios
  if (!centroId) {
    const mapCons = getCentrosConsolidacion()
    if (mapCons.size) filtered = filtered.filter(l => !(l.centro_costo_id && mapCons.has(l.centro_costo_id)))
  }
  const naturaleza = cuenta.naturaleza || 'deudora'
  let saldo = 0
  for (const l of filtered) {
    const debe = l.tipo === 'debito' ? parseFloat(l.monto) || 0 : 0
    const haber = l.tipo === 'credito' ? parseFloat(l.monto) || 0 : 0
    saldo += naturaleza === 'deudora' ? (debe - haber) : (haber - debe)
  }
  return Math.round(saldo * 100) / 100
}

window.generarAuxiliar = async () => {
  const fechaIni = document.getElementById('aux-fecha-ini').value
  const fechaFin = document.getElementById('aux-fecha-fin').value
  const cuentaId = document.getElementById('aux-cuenta-id').value
  const centroId = document.getElementById('aux-centro').value
  const libro = document.getElementById('aux-libro').value
  const estadoFiltro = document.getElementById('aux-estado').value
  const grupoCodigo = document.getElementById('aux-cuenta-es-grupo').value

  // ── Modo búsqueda global por descripción (cuenta opcional) ──
  const termGlobal = (document.getElementById('aux-buscar-global')?.value || '').trim()
  if (termGlobal) {
    if (!fechaIni || !fechaFin) { toast('Selecciona rango de fechas', 'error'); return }
    return generarAuxiliarBusqueda(termGlobal, fechaIni, fechaFin, centroId, libro, estadoFiltro)
  }

  if (!fechaIni || !fechaFin) { toast('Selecciona rango de fechas', 'error'); return }
  if (!cuentaId && !grupoCodigo) { toast('Selecciona una cuenta contable', 'error'); return }

  const cuentaInput = document.getElementById('aux-cuenta-input').value || ''
  const codigoCuenta = cuentaInput.split(' ')[0]
  if (esCuentaSensible(codigoCuenta) && !puedeVerSensibles()) {
    toast('Solo el Super Admin puede consultar saldos de caja y bancos', 'error'); return
  }
  if (centroId && !esSuperAdmin()) {
    const idsPriv = getIdsPrivados()
    if (idsPriv.has(centroId)) { toast('No tienes acceso al detalle de este centro de costo', 'error'); return }
  }

  _logVer('Auxiliar', `${grupoCodigo ? 'grupo ' + grupoCodigo : codigoCuenta} · ${fechaIni} a ${fechaFin} · ${_logCentro(centroId)} · ${_logLibro(libro)}${estadoFiltro ? ' · ' + estadoFiltro : ''}`)
  const btn = document.getElementById('btn-auxiliar')
  btn.disabled = true; btn.textContent = 'Consultando...'

  // Determinar cuentas a consultar
  let cuentasConsultar = []
  if (grupoCodigo) {
    const subDesde = document.getElementById('aux-sub-desde').value.trim()
    const subHasta = document.getElementById('aux-sub-hasta').value.trim()
    cuentasConsultar = getCatalogo()
      .filter(c => c.activa && c.codigo.includes('-') && c.codigo.startsWith(grupoCodigo + '-'))
      .filter(c => {
        const sufijo = c.codigo.split('-').pop()
        return (!subDesde || sufijo >= subDesde) && (!subHasta || sufijo <= subHasta)
      })
      .sort((a, b) => a.codigo.localeCompare(b.codigo))
    if (!cuentasConsultar.length) { toast('No hay subcuentas en ese rango', 'error'); btn.disabled = false; btn.textContent = 'Consultar →'; return }
  } else {
    const cuenta = getCatalogo().find(c => c.id === cuentaId)
    if (cuenta) cuentasConsultar = [cuenta]
  }

  // Consultar cada cuenta
  const bloques = []
  let grandTotalDebe = 0, grandTotalHaber = 0

  for (const cuenta of cuentasConsultar) {
    if (esCuentaSensible(cuenta.codigo) && !puedeVerSensibles()) continue

    const lineas = await _fetchAllPaginado(() => {
      let q = getSb().from('lineas_partida')
        .select('*, partida:partidas_contables(id, fecha_partida, numero_partida, descripcion, estado, tipo_origen)')
        .eq('cuenta_id', cuenta.id)
        .gte('partida.fecha_partida', fechaIni)
        .lte('partida.fecha_partida', fechaFin)
        .order('id', { ascending: true })
      if (centroId) q = q.eq('centro_costo_id', centroId)
      if (libro === 'fiscal') q = q.eq('aplica_fiscal', true)
      if (libro === 'interno') q = q.eq('aplica_fiscal', false)
      return q
    })
    let filtered = (lineas || []).filter(l => l.partida && l.partida.fecha_partida)
    if (estadoFiltro !== 'todos') filtered = filtered.filter(l => l.partida.estado === estadoFiltro)
    if (!centroId && !esSuperAdmin()) {
      const idsPriv = getIdsPrivados()
      filtered = filtered.filter(l => !l.centro_costo_id || !idsPriv.has(l.centro_costo_id))
    }
    // Excluir centros consolidados (ej. Adony Posadas) en vista "todos", para todos los usuarios
    if (!centroId) {
      const mapCons = getCentrosConsolidacion()
      if (mapCons.size) filtered = filtered.filter(l => !(l.centro_costo_id && mapCons.has(l.centro_costo_id)))
    }
    filtered.sort((a, b) => {
      const da = a.partida.fecha_partida, db = b.partida.fecha_partida
      if (da !== db) return da.localeCompare(db)
      return (a.partida.numero_partida || 0) - (b.partida.numero_partida || 0)
    })

    const naturaleza = cuenta.naturaleza || 'deudora'
    const saldoAnterior = await _auxSaldoAnterior(cuenta, fechaIni, centroId, libro, estadoFiltro)
    let saldo = saldoAnterior
    const movimientos = filtered.map(l => {
      const debe = l.tipo === 'debito' ? parseFloat(l.monto) || 0 : 0
      const haber = l.tipo === 'credito' ? parseFloat(l.monto) || 0 : 0
      if (naturaleza === 'deudora') saldo += debe - haber
      else saldo += haber - debe
      return { fecha: l.partida.fecha_partida, partida: l.partida.numero_partida || '—', partidaId: l.partida.id, descripcion: l.descripcion || l.partida.descripcion || '', origen: l.partida.tipo_origen || '', debe, haber, saldo: Math.round(saldo * 100) / 100, fiscal: l.aplica_fiscal, estado: l.partida.estado }
    })
    const totalDebe = movimientos.reduce((s, m) => s + m.debe, 0)
    const totalHaber = movimientos.reduce((s, m) => s + m.haber, 0)
    grandTotalDebe += totalDebe
    grandTotalHaber += totalHaber
    bloques.push({ cuenta, movimientos, totalDebe, totalHaber, saldoFinal: saldo, saldoAnterior, naturaleza })
  }

  // Para compatibilidad con exportar Excel (cuenta única)
  if (bloques.length === 1) {
    const b = bloques[0]
    auxData = { movimientos: b.movimientos, cuenta: b.cuenta, fechaIni, fechaFin, totalDebe: b.totalDebe, totalHaber: b.totalHaber, saldoFinal: b.saldoFinal, saldoAnterior: b.saldoAnterior }
  } else {
    auxData = { bloques, fechaIni, fechaFin, grandTotalDebe, grandTotalHaber, grupoCodigo }
  }

  // Render
  if (bloques.length === 1) {
    // Render single account (unchanged)
    const b = bloques[0]
    renderAuxiliarSingle(b, fechaIni, fechaFin)
  } else {
    // Render multi-account
    renderAuxiliarMulti(bloques, fechaIni, fechaFin, grandTotalDebe, grandTotalHaber, grupoCodigo)
  }

  btn.disabled = false; btn.textContent = 'Consultar →'
  document.getElementById('btn-auxiliar-xlsx').style.display = 'inline-flex'

  // Si venimos de drill-down del Estado de Resultados, mostrar botón de regreso
  injectAuxBackBtn()
}

// ════════════════════════════════════════════════════════════════════
// BÚSQUEDA GLOBAL POR DESCRIPCIÓN (transversal a todas las cuentas)
// Busca el texto en la descripción de la LÍNEA y de la PARTIDA, dentro del
// rango de fechas. Útil para hallar un registro mal cargado sin saber la cuenta.
// ════════════════════════════════════════════════════════════════════

// Trae las líneas de un conjunto de partidas, en lotes para no chocar con el
// truncado silencioso de .in() de PostgREST (~1000) ni perder filas.
async function _auxLineasPorPartidas(ids, centroId, libro) {
  const out = []
  for (let i = 0; i < ids.length; i += 300) {
    const chunk = ids.slice(i, i + 300)
    const data = await _fetchAllPaginado(() => {
      let q = getSb().from('lineas_partida')
        .select('*, partida:partidas_contables(id, fecha_partida, numero_partida, descripcion, estado, tipo_origen)')
        .in('partida_id', chunk)
        .order('id', { ascending: true })
      if (centroId) q = q.eq('centro_costo_id', centroId)
      if (libro === 'fiscal') q = q.eq('aplica_fiscal', true)
      if (libro === 'interno') q = q.eq('aplica_fiscal', false)
      return q
    })
    out.push(...(data || []))
  }
  return out
}

window.generarAuxiliarBusqueda = async (termino, fechaIni, fechaFin, centroId, libro, estadoFiltro) => {
  _logVer('Auxiliar (búsqueda)', `"${termino}" · ${fechaIni} a ${fechaFin} · ${_logCentro(centroId)} · ${_logLibro(libro)}`)
  const btn = document.getElementById('btn-auxiliar')
  btn.disabled = true; btn.textContent = 'Buscando...'
  try {
    const tokens = termino.toLowerCase().split(/\s+/).filter(Boolean)
    // token más selectivo (el más largo) para acotar en el servidor; el resto se afina en memoria
    const seed = tokens.slice().sort((a, b) => b.length - a.length)[0] || termino

    // A) líneas cuya propia descripción contiene el seed
    const lineasA = await _fetchAllPaginado(() => {
      let q = getSb().from('lineas_partida')
        .select('*, partida:partidas_contables(id, fecha_partida, numero_partida, descripcion, estado, tipo_origen)')
        .ilike('descripcion', `%${seed}%`)
        .gte('partida.fecha_partida', fechaIni)
        .lte('partida.fecha_partida', fechaFin)
        .order('id', { ascending: true })
      if (centroId) q = q.eq('centro_costo_id', centroId)
      if (libro === 'fiscal') q = q.eq('aplica_fiscal', true)
      if (libro === 'interno') q = q.eq('aplica_fiscal', false)
      return q
    })

    // B) partidas cuya descripción contiene el seed -> sus líneas (capta casos donde el
    //    texto está en la cabecera de la partida pero no en la línea, ej. "Banco")
    const partsB = await _fetchAllPaginado(() => getSb().from('partidas_contables')
      .select('id')
      .ilike('descripcion', `%${seed}%`)
      .gte('fecha_partida', fechaIni)
      .lte('fecha_partida', fechaFin)
      .order('id', { ascending: true }))
    const lineasB = partsB.length ? await _auxLineasPorPartidas(partsB.map(p => p.id), centroId, libro) : []

    // Unir y deduplicar por id de línea
    const map = new Map()
    ;[...lineasA, ...lineasB].forEach(l => { if (l && l.id != null) map.set(l.id, l) })
    let filtered = [...map.values()].filter(l => l.partida && l.partida.fecha_partida)

    // Mismos filtros de estado y privacidad que el auxiliar normal
    if (estadoFiltro !== 'todos') filtered = filtered.filter(l => l.partida.estado === estadoFiltro)
    if (!centroId && !esSuperAdmin()) {
      const idsPriv = getIdsPrivados()
      filtered = filtered.filter(l => !l.centro_costo_id || !idsPriv.has(l.centro_costo_id))
    }
    // NOTA: a diferencia del auxiliar de totales, la búsqueda NO excluye centros de
    // consolidación (ej. Adony Posadas). Es un buscador: cada línea tiene un solo centro,
    // así que mostrarla no duplica saldos, y el objetivo es hallar el registro esté donde esté.
    if (!puedeVerSensibles()) filtered = filtered.filter(l => !esCuentaSensible(l.cuenta_codigo))

    // Todas las palabras deben aparecer (en descripción de línea + de partida)
    filtered = filtered.filter(l => {
      const hay = ((l.descripcion || '') + ' ' + (l.partida.descripcion || '')).toLowerCase()
      return tokens.every(t => hay.includes(t))
    })

    filtered.sort((a, b) => {
      const da = a.partida.fecha_partida, db = b.partida.fecha_partida
      if (da !== db) return da.localeCompare(db)
      return (a.partida.numero_partida || 0) - (b.partida.numero_partida || 0)
    })

    const cm = {}; getEmpresasReporte().forEach(e => { cm[e.id] = e.nombre })
    const rows = filtered.map(l => {
      const debe = l.tipo === 'debito' ? parseFloat(l.monto) || 0 : 0
      const haber = l.tipo === 'credito' ? parseFloat(l.monto) || 0 : 0
      return {
        fecha: l.partida.fecha_partida, partida: l.partida.numero_partida || '—', partidaId: l.partida.id,
        cuentaCod: l.cuenta_codigo || '', cuentaNom: l.cuenta_nombre || '',
        centro: l.centro_costo_id ? (cm[l.centro_costo_id] || '—') : '—',
        descripcion: l.descripcion || l.partida.descripcion || '', debe, haber, estado: l.partida.estado
      }
    })

    auxData = { busqueda: true, termino, rows, fechaIni, fechaFin }
    renderAuxiliarBusqueda(rows, termino, fechaIni, fechaFin)
    document.getElementById('btn-auxiliar-xlsx').style.display = 'none'
  } catch (e) {
    toast('Error en la búsqueda: ' + (e.message || e), 'error')
  } finally {
    btn.disabled = false; btn.textContent = 'Consultar →'
  }
}

function renderAuxiliarBusqueda(rows, termino, fechaIni, fechaFin) {
  document.getElementById('aux-resultado').classList.remove('hidden')
  document.getElementById('aux-resumen').innerHTML = `
    <div style="padding:16px;border-radius:var(--radius);background:var(--bg3);border-left:3px solid var(--gold)">
      <div style="font-size:15px;font-weight:600;margin-bottom:4px">🔎 Resultados de "${auxEsc(termino)}"</div>
      <div style="font-size:12px;color:var(--text3)">${rows.length} coincidencia(s) en descripción de líneas y partidas · ${fechaIni} a ${fechaFin}</div>
      ${rows.length ? `<div style="display:flex;align-items:center;gap:10px;margin-top:10px;flex-wrap:wrap">
        <input type="text" id="aux-busq-filtro" placeholder="Filtrar estos resultados: palabra, cuenta, partida, centro o monto…" oninput="auxFiltrarBusqueda()"
          style="flex:1;min-width:220px">
        <span id="aux-busq-cuenta" style="font-size:12px;color:var(--text3)"></span>
      </div>` : ''}
    </div>`
  auxPintarBusqueda(rows, termino)
}

// Segundo filtro sobre los resultados ya traídos (no vuelve a consultar): todas las palabras
// deben aparecer en alguna columna de la fila. Los totales se recalculan con lo filtrado.
window.auxFiltrarBusqueda = () => {
  if (!auxData?.busqueda) return
  const tk = (document.getElementById('aux-busq-filtro')?.value || '').toLowerCase().split(/\s+/).filter(Boolean)
  const rows = !tk.length ? auxData.rows : auxData.rows.filter(r => {
    const hay = [r.fecha, r.partida, r.cuentaCod, r.cuentaNom, r.descripcion, r.centro,
      r.debe ? fmtL(r.debe) : '', r.haber ? fmtL(r.haber) : '', r.debe || '', r.haber || ''].join(' ').toLowerCase()
    return tk.every(t => hay.includes(t))
  })
  const c = document.getElementById('aux-busq-cuenta')
  if (c) c.textContent = tk.length ? `${rows.length} de ${auxData.rows.length}` : ''
  auxPintarBusqueda(rows, auxData.termino)
}

function auxPintarBusqueda(rows, termino) {
  const totDebe = rows.reduce((s, r) => s + r.debe, 0)
  const totHaber = rows.reduce((s, r) => s + r.haber, 0)
  document.getElementById('aux-tabla').innerHTML = `
    <table>
      <thead><tr>
        <th>Fecha</th><th>N° Part.</th><th>Cuenta</th><th>Descripción</th><th>Centro</th>
        <th style="text-align:right">Debe</th><th style="text-align:right">Haber</th>
      </tr></thead>
      <tbody>${rows.length ? rows.map(r => `
        <tr style="cursor:pointer" onclick="verPartida('${r.partidaId}')" title="Abrir partida ${r.partida}">
          <td style="font-family:var(--mono);font-size:12px;white-space:nowrap">${r.fecha}</td>
          <td style="font-family:var(--mono);color:var(--gold)">${r.partida}</td>
          <td style="font-family:var(--mono);font-size:12px;white-space:nowrap">${auxEsc(r.cuentaCod)} <span style="color:var(--text3)">${auxEsc(r.cuentaNom)}</span></td>
          <td style="max-width:320px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${auxEsc(r.descripcion)}">${auxEsc(r.descripcion)}</td>
          <td style="font-size:12px;color:var(--text2)">${auxEsc(r.centro)}</td>
          <td style="text-align:right;font-family:var(--mono);color:${r.debe ? 'var(--green)' : 'var(--text3)'}">${r.debe ? fmtL(r.debe) : '—'}</td>
          <td style="text-align:right;font-family:var(--mono);color:${r.haber ? 'var(--red)' : 'var(--text3)'}">${r.haber ? fmtL(r.haber) : '—'}</td>
        </tr>`).join('') : `<tr><td colspan="7" style="text-align:center;color:var(--text3);padding:24px">Sin coincidencias para "${auxEsc(termino)}" en ese rango de fechas</td></tr>`}
      </tbody>
      ${rows.length ? `<tfoot><tr style="background:var(--bg3);font-weight:600">
        <td colspan="5" style="text-align:right">TOTALES (${rows.length})</td>
        <td style="text-align:right;font-family:var(--mono);color:var(--green)">L. ${fmtL(totDebe)}</td>
        <td style="text-align:right;font-family:var(--mono);color:var(--red)">L. ${fmtL(totHaber)}</td>
      </tr></tfoot>` : ''}
    </table>`
}

function renderAuxiliarSingle(b, fechaIni, fechaFin) {
  const { cuenta, movimientos, totalDebe, totalHaber, saldoFinal, naturaleza } = b
  const saldo = saldoFinal
  const saldoAnterior = b.saldoAnterior || 0
  const tieneVienen = Math.abs(saldoAnterior) >= 0.005
  const labelNat = (v) => v >= 0 ? (naturaleza === 'deudora' ? 'deudor' : 'acreedor') : (naturaleza === 'deudora' ? 'acreedor' : 'deudor')

  // Render resumen
  document.getElementById('aux-resumen').innerHTML = `
    <div style="padding:16px;border-radius:var(--radius);background:var(--bg3);border-left:3px solid var(--gold)">
      <div style="font-size:16px;font-weight:600;margin-bottom:6px">${cuenta?.codigo} — ${cuenta?.nombre}</div>
      <div style="font-size:13px;color:var(--text3);margin-bottom:12px">Período: ${fechaIni} al ${fechaFin} · Naturaleza: ${naturaleza} · ${movimientos.length} movimientos</div>
      <div style="display:grid;grid-template-columns:repeat(${tieneVienen ? 4 : 3},1fr);gap:12px">
        ${tieneVienen ? `<div class="stat-card"><div class="stat-num" style="color:var(--text2)">L. ${fmtL(Math.abs(saldoAnterior))}</div><div class="stat-label">Saldo anterior (vienen)</div></div>` : ''}
        <div class="stat-card"><div class="stat-num" style="color:var(--green)">L. ${fmtL(totalDebe)}</div><div class="stat-label">Total débitos</div></div>
        <div class="stat-card"><div class="stat-num" style="color:var(--red)">L. ${fmtL(totalHaber)}</div><div class="stat-label">Total créditos</div></div>
        <div class="stat-card"><div class="stat-num" style="color:var(--gold)">L. ${fmtL(Math.abs(saldo))}</div><div class="stat-label">Saldo ${tieneVienen ? 'final ' : ''}${labelNat(saldo)}</div></div>
      </div>
    </div>`

  // Render tabla
  const searchId = 'aux-buscar-desc'
  document.getElementById('aux-tabla').innerHTML = `
    <div style="display:flex;align-items:center;gap:10px;margin-bottom:10px">
      <input type="text" id="${searchId}" placeholder="🔍 Buscar por descripción o monto — ej. 612 · 1,286.43 · 500-1000" style="flex:1;max-width:400px;padding:8px 12px;border-radius:var(--radius);border:1px solid var(--border);background:var(--bg2);color:var(--text);font-size:13px">
      <span id="aux-buscar-count" style="font-size:12px;color:var(--text3)"></span>
    </div>
    <table>
      <thead><tr>
        <th>Fecha</th><th>N° Part.</th><th>Descripción</th><th>Origen</th>
        <th style="text-align:right">Debe</th><th style="text-align:right">Haber</th><th style="text-align:right">Saldo</th>
      </tr></thead>
      <tbody id="aux-tbody">${tieneVienen ? `
        <tr style="background:var(--bg2);font-style:italic;color:var(--text2)">
          <td colspan="6" style="text-align:right">Saldo anterior (vienen) al ${fechaIni}</td>
          <td style="text-align:right;font-family:var(--mono);font-weight:600">${fmtL(saldoAnterior)}</td>
        </tr>` : ''}${movimientos.map((m, i) => `
        <tr style="cursor:pointer" data-idx="${i}" data-desc="${(m.descripcion||'').toLowerCase()}" data-monto="${m.debe || m.haber || 0}" onclick="verPartida('${m.partidaId}')">
          <td style="font-family:var(--mono);font-size:12px;white-space:nowrap">${m.fecha}</td>
          <td style="font-family:var(--mono);color:var(--gold)">${m.partida}</td>
          <td style="max-width:300px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${m.descripcion}">${m.descripcion}</td>
          <td><span class="badge" style="font-size:10px">${m.origen}</span></td>
          <td style="text-align:right;font-family:var(--mono);color:${m.debe ? 'var(--green)' : 'var(--text3)'}">${m.debe ? fmtL(m.debe) : '—'}</td>
          <td style="text-align:right;font-family:var(--mono);color:${m.haber ? 'var(--red)' : 'var(--text3)'}">${m.haber ? fmtL(m.haber) : '—'}</td>
          <td style="text-align:right;font-family:var(--mono);font-weight:500">${fmtL(m.saldo)}</td>
        </tr>`).join('')}
      </tbody>
      <tfoot><tr style="background:var(--bg3);font-weight:600">
        <td colspan="4" style="text-align:right">TOTALES</td>
        <td style="text-align:right;font-family:var(--mono);color:var(--green)">L. ${fmtL(totalDebe)}</td>
        <td style="text-align:right;font-family:var(--mono);color:var(--red)">L. ${fmtL(totalHaber)}</td>
        <td style="text-align:right;font-family:var(--mono);color:var(--gold)">L. ${fmtL(Math.abs(saldo))}</td>
      </tr></tfoot>
    </table>`

  // ── Filtro de búsqueda por descripción o monto (client-side) ──
  document.getElementById(searchId).addEventListener('input', function() {
    const term = this.value.toLowerCase().trim()
    const rows = document.querySelectorAll('#aux-tbody tr[data-idx]')
    let shown = 0
    const vienen = document.querySelector('#aux-tbody tr:not([data-idx])')
    if (vienen) vienen.style.display = term ? 'none' : ''
    rows.forEach(tr => {
      const desc = tr.getAttribute('data-desc') || ''
      const match = !term || _auxCoincide(term, desc, tr.getAttribute('data-monto'))
      tr.style.display = match ? '' : 'none'
      if (match) shown++
    })
    const countEl = document.getElementById('aux-buscar-count')
    if (countEl) countEl.textContent = term ? `${shown} de ${rows.length} registros` : ''
  })

  document.getElementById('aux-resultado').classList.remove('hidden')
  document.getElementById('btn-auxiliar-xlsx').style.display = ''
}

function renderAuxiliarMulti(bloques, fechaIni, fechaFin, grandTotalDebe, grandTotalHaber, grupoCodigo) {
  const totalMovs = bloques.reduce((s, b) => s + b.movimientos.length, 0)
  document.getElementById('aux-resumen').innerHTML = `
    <div style="padding:16px;border-radius:var(--radius);background:var(--bg3);border-left:3px solid var(--gold)">
      <div style="font-size:16px;font-weight:600;margin-bottom:6px">${grupoCodigo} — Reporte de ${bloques.length} subcuentas</div>
      <div style="font-size:13px;color:var(--text3);margin-bottom:12px">Período: ${fechaIni} al ${fechaFin} · ${totalMovs} movimientos totales</div>
      <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:12px">
        <div class="stat-card"><div class="stat-num" style="color:var(--green)">L. ${fmtL(grandTotalDebe)}</div><div class="stat-label">Total débitos</div></div>
        <div class="stat-card"><div class="stat-num" style="color:var(--red)">L. ${fmtL(grandTotalHaber)}</div><div class="stat-label">Total créditos</div></div>
        <div class="stat-card"><div class="stat-num" style="color:var(--gold)">${bloques.length}</div><div class="stat-label">Subcuentas</div></div>
      </div>
    </div>`

  let tablaHTML = `<div style="display:flex;align-items:center;gap:10px;margin-bottom:10px">
    <input type="text" id="aux-multi-buscar" placeholder="🔍 Buscar por descripción o monto — ej. 612 · 1,286.43 · 500-1000" oninput="filtrarAuxMulti(this.value)" style="flex:1;max-width:400px;padding:8px 12px;border-radius:var(--radius);border:1px solid var(--border);background:var(--bg2);color:var(--text);font-size:13px">
    <span id="aux-multi-count" style="font-size:12px;color:var(--text3)"></span>
  </div>`
  for (const b of bloques) {
    const { cuenta, movimientos, totalDebe, totalHaber, saldoFinal, naturaleza } = b
    if (!movimientos.length) continue
    const saldoAntB = b.saldoAnterior || 0
    const vienenB = Math.abs(saldoAntB) >= 0.005
    tablaHTML += `
    <div class="aux-multi-bloque" style="margin-bottom:24px;border:1px solid var(--border);border-radius:var(--radius);overflow:hidden">
      <div style="padding:10px 14px;background:var(--bg3);font-weight:600;font-size:13px;display:flex;justify-content:space-between;align-items:center">
        <span><span style="color:var(--gold);font-family:var(--mono)">${cuenta.codigo}</span> ${cuenta.nombre}</span>
        <span style="font-size:12px;color:var(--text3)">${movimientos.length} mov. · Saldo: <span style="color:var(--gold)">L. ${fmtL(Math.abs(saldoFinal))}</span></span>
      </div>
      <table>
        <thead><tr>
          <th>Fecha</th><th>N° Part.</th><th>Descripción</th><th>Origen</th>
          <th style="text-align:right">Debe</th><th style="text-align:right">Haber</th><th style="text-align:right">Saldo</th>
        </tr></thead>
        <tbody>${vienenB ? `
          <tr class="aux-multi-vienen" style="background:var(--bg2);font-style:italic;color:var(--text2)">
            <td colspan="6" style="text-align:right">Saldo anterior (vienen) al ${fechaIni}</td>
            <td style="text-align:right;font-family:var(--mono);font-weight:600">${fmtL(saldoAntB)}</td>
          </tr>` : ''}${movimientos.map(m => `
          <tr class="aux-multi-row" data-desc="${(m.descripcion||'').toLowerCase()}" data-monto="${m.debe || m.haber || 0}" style="cursor:pointer" onclick="verPartida('${m.partidaId}')">
            <td style="font-family:var(--mono);font-size:12px;white-space:nowrap">${m.fecha}</td>
            <td style="font-family:var(--mono);color:var(--gold)">${m.partida}</td>
            <td style="max-width:300px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${m.descripcion}">${m.descripcion}</td>
            <td><span class="badge" style="font-size:10px">${m.origen}</span></td>
            <td style="text-align:right;font-family:var(--mono);color:${m.debe ? 'var(--green)' : 'var(--text3)'}">${m.debe ? fmtL(m.debe) : '—'}</td>
            <td style="text-align:right;font-family:var(--mono);color:${m.haber ? 'var(--red)' : 'var(--text3)'}">${m.haber ? fmtL(m.haber) : '—'}</td>
            <td style="text-align:right;font-family:var(--mono);font-weight:500">${fmtL(m.saldo)}</td>
          </tr>`).join('')}
        </tbody>
        <tfoot><tr style="background:var(--bg3);font-weight:600">
          <td colspan="4" style="text-align:right">TOTALES ${cuenta.codigo}</td>
          <td style="text-align:right;font-family:var(--mono);color:var(--green)">L. ${fmtL(totalDebe)}</td>
          <td style="text-align:right;font-family:var(--mono);color:var(--red)">L. ${fmtL(totalHaber)}</td>
          <td style="text-align:right;font-family:var(--mono);color:var(--gold)">L. ${fmtL(Math.abs(saldoFinal))}</td>
        </tr></tfoot>
      </table>
    </div>`
  }

  document.getElementById('aux-tabla').innerHTML = tablaHTML
  document.getElementById('aux-resultado').classList.remove('hidden')
  document.getElementById('btn-auxiliar-xlsx').style.display = ''
}

// Comparador de los filtros del reporte (cuenta única y multicuenta).
// Acepta texto, monto o ambos:
//   "gasolina"      -> solo texto
//   "12655"         -> sin decimales: montos cuya parte entera EMPIEZA con esos dígitos
//                      (12,655.32 · 126,550.00), así se va cerrando mientras se escribe:
//                      "61" -> 6,189 y 61,200 · "618" -> 6,189 · "6189" -> 6,189.xx
//   "12655.32"      -> con decimales: monto exacto
//   "1,286.43"      -> ignora comas y el prefijo L.
//   "500-1000"      -> rango de montos
//   "gasolina 500"  -> descripción con gasolina Y monto 500.xx
function _auxCoincide(term, desc, monto) {
  if (!term) return true
  const _lim = s => String(s).replace(/^l\.?\s*/i, '').replace(/\$/g, '').replace(/,/g, '').trim()
  const _num = s => {
    const t = _lim(s)
    return /^\d+(\.\d+)?$/.test(t) ? parseFloat(t) : null
  }
  const m = parseFloat(monto) || 0
  const rango = term.match(/^([\d.,]+)\s*-\s*([\d.,]+)$/)
  if (rango) {
    const a = _num(rango[1]), b = _num(rango[2])
    if (a != null && b != null) {
      const min = Math.min(a, b), max = Math.max(a, b)
      return m >= min - 0.005 && m <= max + 0.005
    }
  }
  const tokens = term.split(/\s+/).filter(Boolean)
  const nums = tokens
    .map(t => ({ raw: t, v: _num(t), ent: _lim(t).split('.')[0], exacto: _lim(t).includes('.') }))
    .filter(x => x.v != null)
  const txt = tokens.filter(t => _num(t) === null)
  if (!txt.every(t => desc.includes(t))) return false
  if (!nums.length) return true
  return nums.every(x => {
    // Con decimales: coincidencia al centavo. Sin decimales: la parte entera
    // empieza con lo escrito (antes pedía el entero completo y al ir tecleando
    // "618" no salía 6,189.00 hasta escribir "6189").
    const calzaMonto = x.exacto
      ? Math.abs(m - x.v) < 0.005
      : String(Math.floor(m + 0.0000001)).startsWith(String(parseInt(x.ent, 10)))
    return calzaMonto || desc.includes(x.raw) || desc.includes(x.v.toFixed(2))
  })
}
window._auxCoincide = _auxCoincide

window.filtrarAuxMulti = (val) => {
  const term = val.toLowerCase().trim()
  const rows = document.querySelectorAll('.aux-multi-row')
  let shown = 0
  rows.forEach(tr => {
    const match = _auxCoincide(term, tr.getAttribute('data-desc') || '', tr.getAttribute('data-monto'))
    tr.style.display = match ? '' : 'none'
    if (match) shown++
  })
  document.querySelectorAll('.aux-multi-vienen').forEach(tr => { tr.style.display = term ? 'none' : '' })
  // Hide empty blocks
  document.querySelectorAll('.aux-multi-bloque').forEach(bloque => {
    const visibleRows = bloque.querySelectorAll('.aux-multi-row:not([style*="display: none"])')
    bloque.style.display = visibleRows.length || !term ? '' : 'none'
  })
  const countEl = document.getElementById('aux-multi-count')
  if (countEl) countEl.textContent = term ? `${shown} de ${rows.length} registros` : ''
}

window.exportarAuxiliarXLSX = () => {
  if (!auxData) return

  if (auxData.bloques) {
    // Multi-account export
    const { bloques, fechaIni, fechaFin, grandTotalDebe, grandTotalHaber, grupoCodigo } = auxData
    const rows = [
      ['AUXILIAR DE CUENTAS — CONTAMAX'],
      [`Grupo: ${grupoCodigo} — ${bloques.length} subcuentas`],
      [`Período: ${fechaIni} al ${fechaFin}`],
      []
    ]
    for (const b of bloques) {
      if (!b.movimientos.length) continue
      rows.push([`${b.cuenta.codigo} — ${b.cuenta.nombre}`])
      rows.push(['Fecha', 'N° Partida', 'Descripción', 'Origen', 'Debe', 'Haber', 'Saldo'])
      if (Math.abs(b.saldoAnterior || 0) >= 0.005) rows.push(['', '', `Saldo anterior (vienen) al ${fechaIni}`, '', '', '', b.saldoAnterior])
      for (const m of b.movimientos) {
        rows.push([m.fecha, m.partida, m.descripcion, m.origen, m.debe || '', m.haber || '', m.saldo])
      }
      rows.push(['', '', '', `TOTALES ${b.cuenta.codigo}`, b.totalDebe, b.totalHaber, Math.abs(b.saldoFinal)])
      rows.push([])
    }
    rows.push(['', '', '', 'GRAN TOTAL', grandTotalDebe, grandTotalHaber, Math.abs(grandTotalDebe - grandTotalHaber)])
    const ws = window.XLSX.utils.aoa_to_sheet(rows)
    ws['!cols'] = [{ wch: 12 }, { wch: 10 }, { wch: 45 }, { wch: 18 }, { wch: 14 }, { wch: 14 }, { wch: 14 }]
    const wb = window.XLSX.utils.book_new()
    window.XLSX.utils.book_append_sheet(wb, ws, 'Auxiliar')
    window.XLSX.writeFile(wb, `Auxiliar_${grupoCodigo}_${fechaIni}_${fechaFin}.xlsx`)
    _logBajar('Auxiliar (Excel)', `${bloques.length} subcuentas del grupo ${grupoCodigo} · ${fechaIni} a ${fechaFin}`)
    toast(`Excel con ${bloques.length} cuentas exportado ✓`, 'success')
  } else {
    // Single account export
    const { movimientos, cuenta, fechaIni, fechaFin, totalDebe, totalHaber, saldoFinal, saldoAnterior } = auxData
    const vienen = Math.abs(saldoAnterior || 0) >= 0.005
    const rows = [
      ['AUXILIAR DE CUENTAS — CONTAMAX'],
      [`Cuenta: ${cuenta.codigo} — ${cuenta.nombre}`],
      [`Período: ${fechaIni} al ${fechaFin}`],
      [],
      ['Fecha', 'N° Partida', 'Descripción', 'Origen', 'Debe', 'Haber', 'Saldo'],
      ...(vienen ? [['', '', `Saldo anterior (vienen) al ${fechaIni}`, '', '', '', saldoAnterior]] : []),
      ...movimientos.map(m => [m.fecha, m.partida, m.descripcion, m.origen, m.debe || '', m.haber || '', m.saldo]),
      [],
      ['', '', '', 'TOTALES', totalDebe, totalHaber, Math.abs(saldoFinal)]
    ]
    const ws = window.XLSX.utils.aoa_to_sheet(rows)
    ws['!cols'] = [{ wch: 12 }, { wch: 10 }, { wch: 45 }, { wch: 14 }, { wch: 14 }, { wch: 14 }, { wch: 14 }]
    const wb = window.XLSX.utils.book_new()
    window.XLSX.utils.book_append_sheet(wb, ws, 'Auxiliar')
    window.XLSX.writeFile(wb, `Auxiliar_${cuenta.codigo}_${fechaIni}_${fechaFin}.xlsx`)
    _logBajar('Auxiliar (Excel)', `${cuenta.codigo} ${cuenta.nombre} · ${fechaIni} a ${fechaFin} · ${movimientos.length} movimiento(s)`)
    toast('Excel exportado ✓', 'success')
  }
}

// ── BALANCE DE COMPROBACIÓN ──

let bcData = null

window.initBalance = function() {
  const hoy = new Date()
  document.getElementById('bc-fecha-ini').value = new Date(hoy.getFullYear(), hoy.getMonth(), 1).toISOString().split('T')[0]
  document.getElementById('bc-fecha-fin').value = hoy.toISOString().split('T')[0]
  document.getElementById('bc-resultado').classList.add('hidden')
  document.getElementById('btn-balance-xlsx').style.display = 'none'
  bcData = null
  // Centros de reporte (sin privados para no-super_admin)
  const sel = document.getElementById('bc-centro')
  sel.innerHTML = '<option value="">Todos</option>' + getEmpresasReporte().map(e => `<option value="${e.id}">${e.nombre}</option>`).join('')
}

window.generarBalance = async () => {
  const fechaIni = document.getElementById('bc-fecha-ini').value
  const fechaFin = document.getElementById('bc-fecha-fin').value
  const centroId = document.getElementById('bc-centro').value
  const libro = document.getElementById('bc-libro').value
  const mostrar = document.getElementById('bc-mostrar').value

  if (!fechaIni || !fechaFin) { toast('Selecciona rango de fechas', 'error'); return }

  _logVer('Balance de Comprobación', `${fechaIni} a ${fechaFin} · ${_logCentro(centroId)} · ${_logLibro(libro)}`)
  const btn = document.getElementById('btn-balance')
  btn.disabled = true; btn.textContent = 'Consultando...'

  // Traer todas las líneas del período (paginado: PostgREST corta a ~1000 por respuesta)
  let lineas
  try {
    lineas = await _fetchAllPaginado(() => {
      let q = getSb().from('lineas_partida')
        .select('cuenta_id, cuenta_codigo, cuenta_nombre, tipo, monto, aplica_fiscal, centro_costo_id, partida:partidas_contables(fecha_partida, estado)')
        .gte('partida.fecha_partida', fechaIni)
        .lte('partida.fecha_partida', fechaFin)
        .order('id', { ascending: true })
      if (centroId) q = q.eq('centro_costo_id', centroId)
      if (libro === 'fiscal') q = q.eq('aplica_fiscal', true)
      if (libro === 'interno') q = q.eq('aplica_fiscal', false)
      return q
    })
  } catch (error) { toast('Error: ' + error.message, 'error'); btn.disabled = false; btn.textContent = 'Consultar →'; return }

  // Solo partidas aprobadas, revalidando el rango en JS (defensa por si el filtro embebido falla)
  const validas = (lineas || []).filter(l => {
    const f = (l.partida?.fecha_partida || '').slice(0, 10)
    return l.partida?.estado === 'aprobada' && f >= fechaIni && f <= fechaFin
  })

  // ── Consolidar centros marcados (ej. Adony Posadas → 110202-001) en vista "Todos" ──
  // Remapea sus líneas a la cuenta destino (centro=null) para que se sumen a los
  // movimientos directos de esa cuenta; el cuadre se preserva porque no se elimina ninguna pierna.
  const _mapCons = getCentrosConsolidacion()
  const validasBC = (!centroId && _mapCons.size)
    ? validas.map(l => {
        const dest = l.centro_costo_id && _mapCons.get(l.centro_costo_id)
        if (!dest) return l
        const cat = getCatalogo().find(x => x.codigo === dest)
        return { ...l, cuenta_codigo: dest, cuenta_nombre: cat?.nombre || dest, cuenta_id: cat?.id || l.cuenta_id, centro_costo_id: null }
      })
    : validas

  // ── Privacidad: separar líneas de centros privados ──
  const idsPriv = getIdsPrivados()
  const esAdmin = esSuperAdmin()
  const necesitaConsolidar = !esAdmin && !centroId // consolidar solo en vista "Todos"

  let lineasNormales = validasBC
  let lineasPrivadas = []

  if (necesitaConsolidar) {
    lineasNormales = validasBC.filter(l => !l.centro_costo_id || !idsPriv.has(l.centro_costo_id))
    lineasPrivadas = validasBC.filter(l => l.centro_costo_id && idsPriv.has(l.centro_costo_id))
  }

  // Agrupar líneas normales por cuenta
  const cuentaMap = {}
  lineasNormales.forEach(l => {
    const key = l.cuenta_codigo || l.cuenta_id
    if (!cuentaMap[key]) {
      cuentaMap[key] = { codigo: l.cuenta_codigo, nombre: l.cuenta_nombre, debe: 0, haber: 0 }
    }
    if (l.tipo === 'debito') cuentaMap[key].debe += parseFloat(l.monto) || 0
    else cuentaMap[key].haber += parseFloat(l.monto) || 0
  })

  // Enriquecer con naturaleza del catálogo
  const cuentas = Object.values(cuentaMap).map(c => {
    const cat = getCatalogo().find(x => x.codigo === c.codigo)
    const naturaleza = cat?.naturaleza || 'deudora'
    const sensible = esCuentaSensible(c.codigo) && !puedeVerSensibles()
    const neto = c.debe - c.haber
    return {
      ...c,
      naturaleza,
      nivel: cat?.nivel || 1,
      tipo: cat?.tipo || '',
      saldoDeudor: neto > 0 ? Math.round(neto * 100) / 100 : 0,
      saldoAcreedor: neto < 0 ? Math.round(Math.abs(neto) * 100) / 100 : 0,
      _sensible: sensible,
    }
  })

  // ── Agregar líneas consolidadas de centros privados ──
  if (necesitaConsolidar && lineasPrivadas.length) {
    // Agrupar por centro de costo privado
    const porCentro = {}
    lineasPrivadas.forEach(l => {
      const ccId = l.centro_costo_id
      if (!porCentro[ccId]) porCentro[ccId] = { debe: 0, haber: 0 }
      if (l.tipo === 'debito') porCentro[ccId].debe += parseFloat(l.monto) || 0
      else porCentro[ccId].haber += parseFloat(l.monto) || 0
    })

    Object.entries(porCentro).forEach(([ccId, totals]) => {
      const nombre = getNombreCentro(ccId)
      const neto = totals.debe - totals.haber
      cuentas.push({
        codigo: '🔒',
        nombre: `${nombre} (consolidado)`,
        debe: Math.round(totals.debe * 100) / 100,
        haber: Math.round(totals.haber * 100) / 100,
        naturaleza: '—',
        nivel: 1,
        tipo: '',
        saldoDeudor: neto > 0 ? Math.round(neto * 100) / 100 : 0,
        saldoAcreedor: neto < 0 ? Math.round(Math.abs(neto) * 100) / 100 : 0,
        _privado: true,
      })
    })
  }

  // Filtrar cuentas sin movimiento si aplica
  const filtradas = mostrar === 'con-movimiento' ? cuentas.filter(c => c.debe > 0 || c.haber > 0) : cuentas
  // Ordenar: cuentas normales por código, privadas al final
  filtradas.sort((a, b) => {
    if (a._privado && !b._privado) return 1
    if (!a._privado && b._privado) return -1
    return a.codigo.localeCompare(b.codigo)
  })

  const totDebe = filtradas.reduce((s, c) => s + c.debe, 0)
  const totHaber = filtradas.reduce((s, c) => s + c.haber, 0)
  const totSaldoD = filtradas.reduce((s, c) => s + c.saldoDeudor, 0)
  const totSaldoA = filtradas.reduce((s, c) => s + c.saldoAcreedor, 0)

  bcData = { cuentas: filtradas, fechaIni, fechaFin, totDebe, totHaber, totSaldoD, totSaldoA }

  document.getElementById('bc-resumen').innerHTML = `
    <div style="padding:16px;border-radius:var(--radius);background:var(--bg3);border-left:3px solid var(--gold)">
      <div style="font-size:16px;font-weight:600;margin-bottom:6px">Balance de comprobación</div>
      <div style="font-size:13px;color:var(--text3);margin-bottom:12px">Período: ${fechaIni} al ${fechaFin} · ${filtradas.length} cuentas${necesitaConsolidar && lineasPrivadas.length ? ' (incluye centros consolidados)' : ''}</div>
      <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:12px">
        <div class="stat-card"><div class="stat-num" style="color:var(--green);font-size:16px">L. ${fmtL(totDebe)}</div><div class="stat-label">Débitos</div></div>
        <div class="stat-card"><div class="stat-num" style="color:var(--red);font-size:16px">L. ${fmtL(totHaber)}</div><div class="stat-label">Créditos</div></div>
        <div class="stat-card"><div class="stat-num" style="color:var(--green);font-size:16px">L. ${fmtL(totSaldoD)}</div><div class="stat-label">Saldo deudor</div></div>
        <div class="stat-card"><div class="stat-num" style="color:var(--red);font-size:16px">L. ${fmtL(totSaldoA)}</div><div class="stat-label">Saldo acreedor</div></div>
      </div>
    </div>`

  document.getElementById('bc-tabla').innerHTML = `
    <table>
      <thead><tr>
        <th>Código</th><th>Cuenta</th><th>Nat.</th>
        <th style="text-align:right">Debe</th><th style="text-align:right">Haber</th>
        <th style="text-align:right">Saldo deudor</th><th style="text-align:right">Saldo acreedor</th>
      </tr></thead>
      <tbody>${filtradas.map(c => {
        const masked = c._sensible
        const mDebe = masked ? '🔒' : (c.debe ? fmtL(c.debe) : '—')
        const mHaber = masked ? '🔒' : (c.haber ? fmtL(c.haber) : '—')
        const mSD = masked ? '🔒' : (c.saldoDeudor ? fmtL(c.saldoDeudor) : '—')
        const mSA = masked ? '🔒' : (c.saldoAcreedor ? fmtL(c.saldoAcreedor) : '—')
        const rowStyle = c._privado ? ' style="background:rgba(239,68,68,0.04);border-left:3px solid var(--red)"' : (masked ? ' style="background:rgba(239,68,68,0.03)"' : '')
        return `<tr${rowStyle}>
          <td style="font-family:var(--mono);color:var(--gold);font-size:12px">${c.codigo}</td>
          <td style="max-width:250px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${c.nombre}${masked ? ' <span style="font-size:10px;color:var(--text3)">(restringido)</span>' : ''}</td>
          <td style="font-size:11px;color:var(--text3)">${c.naturaleza === 'deudora' ? 'D' : c.naturaleza === 'acreedora' ? 'A' : c.naturaleza}</td>
          <td style="text-align:right;font-family:var(--mono)">${mDebe}</td>
          <td style="text-align:right;font-family:var(--mono)">${mHaber}</td>
          <td style="text-align:right;font-family:var(--mono);color:var(--green)">${mSD}</td>
          <td style="text-align:right;font-family:var(--mono);color:var(--red)">${mSA}</td>
        </tr>`}).join('')}
      </tbody>
      <tfoot><tr style="background:var(--bg3);font-weight:600">
        <td colspan="3" style="text-align:right">TOTALES</td>
        <td style="text-align:right;font-family:var(--mono)">L. ${fmtL(totDebe)}</td>
        <td style="text-align:right;font-family:var(--mono)">L. ${fmtL(totHaber)}</td>
        <td style="text-align:right;font-family:var(--mono);color:var(--green)">L. ${fmtL(totSaldoD)}</td>
        <td style="text-align:right;font-family:var(--mono);color:var(--red)">L. ${fmtL(totSaldoA)}</td>
      </tr></tfoot>
    </table>`

  document.getElementById('bc-resultado').classList.remove('hidden')
  document.getElementById('btn-balance-xlsx').style.display = ''
  btn.disabled = false; btn.textContent = 'Consultar →'
}

window.exportarBalanceXLSX = () => {
  if (!bcData) return
  const { cuentas, fechaIni, fechaFin, totDebe, totHaber, totSaldoD, totSaldoA } = bcData
  const rows = [
    ['BALANCE DE COMPROBACIÓN — CONTAMAX'],
    [`Período: ${fechaIni} al ${fechaFin}`],
    [],
    ['Código', 'Cuenta', 'Naturaleza', 'Debe', 'Haber', 'Saldo Deudor', 'Saldo Acreedor'],
    ...cuentas.map(c => [c._privado ? '🔒' : c.codigo, c.nombre, c.naturaleza, c.debe || '', c.haber || '', c.saldoDeudor || '', c.saldoAcreedor || '']),
    [],
    ['', '', 'TOTALES', totDebe, totHaber, totSaldoD, totSaldoA]
  ]
  const ws = window.XLSX.utils.aoa_to_sheet(rows)
  ws['!cols'] = [{ wch: 16 }, { wch: 40 }, { wch: 12 }, { wch: 14 }, { wch: 14 }, { wch: 14 }, { wch: 14 }]
  const wb = window.XLSX.utils.book_new()
  window.XLSX.utils.book_append_sheet(wb, ws, 'Balance')
  window.XLSX.writeFile(wb, `Balance_Comprobacion_${fechaIni}_${fechaFin}.xlsx`)
  _logBajar('Balance de Comprobación (Excel)', `${fechaIni} a ${fechaFin}`)
  toast('Excel exportado ✓', 'success')
}

// ── ESTADO DE RESULTADOS ──

let erData = null

window.initEstadoResultados = function() {
  const hoy = new Date()
  document.getElementById('er-fecha-ini').value = new Date(hoy.getFullYear(), hoy.getMonth(), 1).toISOString().split('T')[0]
  document.getElementById('er-fecha-fin').value = hoy.toISOString().split('T')[0]
  document.getElementById('er-resultado').classList.add('hidden')
  document.getElementById('btn-er-xlsx').style.display = 'none'
  erData = null
  // Centros de reporte (sin privados para no-super_admin)
  const sel = document.getElementById('er-centro')
  sel.innerHTML = '<option value="">Todos (consolidado)</option>' + getEmpresasReporte().map(e => `<option value="${e.id}">${e.nombre}</option>`).join('')
}

window.generarEstadoResultados = async () => {
  const fechaIni = document.getElementById('er-fecha-ini').value
  const fechaFin = document.getElementById('er-fecha-fin').value
  const centroId = document.getElementById('er-centro').value
  const libro = document.getElementById('er-libro').value

  if (!fechaIni || !fechaFin) { toast('Selecciona rango de fechas', 'error'); return }

  _logVer('Estado de Resultados', `${fechaIni} a ${fechaFin} · ${_logCentro(centroId)} · ${_logLibro(libro)}`)
  const btn = document.getElementById('btn-er')
  btn.disabled = true; btn.textContent = 'Consultando...'

  let lineas
  try {
    lineas = await _fetchAllPaginado(() => {
      let q = getSb().from('lineas_partida')
        .select('cuenta_id, cuenta_codigo, cuenta_nombre, tipo, monto, aplica_fiscal, centro_costo_id, partida:partidas_contables(fecha_partida, estado)')
        .gte('partida.fecha_partida', fechaIni)
        .lte('partida.fecha_partida', fechaFin)
        .order('id', { ascending: true })
      if (centroId) q = q.eq('centro_costo_id', centroId)
      if (libro === 'fiscal') q = q.eq('aplica_fiscal', true)
      if (libro === 'interno') q = q.eq('aplica_fiscal', false)
      return q
    })
  } catch (error) { toast('Error: ' + error.message, 'error'); btn.disabled = false; btn.textContent = 'Consultar →'; return }

  const validas = (lineas || []).filter(l => {
    const f = (l.partida?.fecha_partida || '').slice(0, 10)
    return l.partida?.estado === 'aprobada' && f >= fechaIni && f <= fechaFin
  })

  // ── Excluir centros consolidados del Estado de Resultados (vista consolidada) ──
  // Su P&L es contabilidad personal y no debe afectar la utilidad de la empresa.
  const _mapCons = getCentrosConsolidacion()
  const validasER = (!centroId && _mapCons.size)
    ? validas.filter(l => !(l.centro_costo_id && _mapCons.has(l.centro_costo_id)))
    : validas

  // ── Privacidad ──
  const idsPriv = getIdsPrivados()
  const esAdmin = esSuperAdmin()
  const necesitaConsolidar = !esAdmin && !centroId

  let lineasNormales = validasER
  let lineasPrivadas = []

  if (necesitaConsolidar) {
    lineasNormales = validasER.filter(l => !l.centro_costo_id || !idsPriv.has(l.centro_costo_id))
    lineasPrivadas = validasER.filter(l => l.centro_costo_id && idsPriv.has(l.centro_costo_id))
  }

  // Agrupar por cuenta (líneas normales)
  const cuentaMap = {}
  lineasNormales.forEach(l => {
    const key = l.cuenta_codigo
    if (!cuentaMap[key]) {
      cuentaMap[key] = { codigo: l.cuenta_codigo, nombre: l.cuenta_nombre, debe: 0, haber: 0 }
    }
    if (l.tipo === 'debito') cuentaMap[key].debe += parseFloat(l.monto) || 0
    else cuentaMap[key].haber += parseFloat(l.monto) || 0
  })

  // Clasificar por tipo de cuenta (4=Ingresos, 5=Costos, 6=Gastos)
  const ingresos = []
  const costos = []
  const gastos = []

  Object.values(cuentaMap).forEach(c => {
    const cat = getCatalogo().find(x => x.codigo === c.codigo)
    const tipo = cat?.tipo || ''
    const saldo = c.haber - c.debe
    const item = { ...c, saldo: Math.round(saldo * 100) / 100, tipoCuenta: tipo }

    if (c.codigo.startsWith('4')) ingresos.push(item)
    else if (c.codigo.startsWith('5')) costos.push(item)
    else if (c.codigo.startsWith('6')) gastos.push(item)
  })

  // ── Agregar líneas consolidadas de centros privados al ER ──
  if (necesitaConsolidar && lineasPrivadas.length) {
    const porCentro = {}
    lineasPrivadas.forEach(l => {
      const ccId = l.centro_costo_id
      const prefix = l.cuenta_codigo?.charAt(0) || ''
      const key = `${ccId}_${prefix}`
      if (!porCentro[key]) porCentro[key] = { ccId, prefix, debe: 0, haber: 0 }
      if (l.tipo === 'debito') porCentro[key].debe += parseFloat(l.monto) || 0
      else porCentro[key].haber += parseFloat(l.monto) || 0
    })

    Object.values(porCentro).forEach(({ ccId, prefix, debe, haber }) => {
      const nombre = getNombreCentro(ccId)
      const saldo = haber - debe
      const item = {
        codigo: '🔒',
        nombre: `${nombre} (consolidado)`,
        debe, haber,
        saldo: Math.round(saldo * 100) / 100,
        tipoCuenta: '',
        _privado: true
      }
      if (prefix === '4') ingresos.push(item)
      else if (prefix === '5') costos.push(item)
      else if (prefix === '6') gastos.push(item)
    })
  }

  ingresos.sort((a, b) => { if (a._privado && !b._privado) return 1; if (!a._privado && b._privado) return -1; return (a.codigo||'').localeCompare(b.codigo||'') })
  costos.sort((a, b) => { if (a._privado && !b._privado) return 1; if (!a._privado && b._privado) return -1; return (a.codigo||'').localeCompare(b.codigo||'') })
  gastos.sort((a, b) => { if (a._privado && !b._privado) return 1; if (!a._privado && b._privado) return -1; return (a.codigo||'').localeCompare(b.codigo||'') })

  const totalIngresos = ingresos.reduce((s, c) => s + c.saldo, 0)
  const totalCostos = costos.reduce((s, c) => s + (-c.saldo), 0)   // costos: debe-haber = -(haber-debe)
  const totalGastos = gastos.reduce((s, c) => s + (-c.saldo), 0)   // gastos: idem
  const utilidadBruta = totalIngresos - totalCostos
  const utilidadNeta = utilidadBruta - totalGastos

  erData = { ingresos, costos, gastos, totalIngresos, totalCostos, totalGastos, utilidadBruta, utilidadNeta, fechaIni, fechaFin }

  // Para costos y gastos, mostramos debe-haber (positivo en cuentas de gasto normales)
  const invertir = (arr) => arr.map(c => ({ ...c, saldo: -c.saldo }))

  const renderSeccion = (titulo, items, color, signo) => {
    if (items.length === 0) return ''
    const total = items.reduce((s, c) => s + c.saldo, 0)
    const fmtSigned = (v) => (v < 0 ? '(' + fmtL(Math.abs(v)) + ')' : fmtL(v))
    return `
      <tr style="background:var(--bg3)"><td colspan="4" style="font-weight:600;color:${tcol(color,'fg')};padding:10px 14px">${titulo}</td></tr>
      ${items.map(c => `<tr${c._privado ? ' style="background:rgba(239,68,68,0.04)"' : ` class="er-row-dd" style="cursor:pointer" onclick="erDrillDown('${c.codigo}')" title="Click para ver las transacciones que componen este monto"`}>
        <td style="font-family:var(--mono);color:var(--gold);font-size:12px;padding-left:24px">${c.codigo}</td>
        <td>${c.nombre}${c._privado ? '' : ' <span style="font-size:10px;color:var(--text3)">🔍</span>'}</td>
        <td style="text-align:right;font-family:var(--mono);${c.saldo < 0 ? 'color:var(--red)' : ''}">${fmtSigned(c.saldo)}</td>
        <td></td>
      </tr>`).join('')}
      <tr style="border-top:1px solid var(--border)">
        <td></td><td style="text-align:right;font-weight:500">Total ${titulo.toLowerCase()}</td>
        <td></td><td style="text-align:right;font-family:var(--mono);font-weight:600;color:${tcol(color,'fg')}">L. ${fmtSigned(total)}</td>
      </tr>`
  }

  document.getElementById('er-resumen').innerHTML = `
    <div style="padding:16px;border-radius:var(--radius);background:var(--bg3);border-left:3px solid ${utilidadNeta >= 0 ? 'var(--green)' : 'var(--red)'}">
      <div style="font-size:16px;font-weight:600;margin-bottom:6px">Estado de resultados</div>
      <div style="font-size:13px;color:var(--text3);margin-bottom:12px">Período: ${fechaIni} al ${fechaFin}</div>
      <div style="display:grid;grid-template-columns:repeat(5,1fr);gap:10px">
        <div class="stat-card"><div class="stat-num" style="color:var(--green);font-size:14px">L. ${fmtL(totalIngresos)}</div><div class="stat-label">Ingresos</div></div>
        <div class="stat-card"><div class="stat-num" style="color:var(--red);font-size:14px">L. ${fmtL(totalCostos)}</div><div class="stat-label">Costos</div></div>
        <div class="stat-card"><div class="stat-num" style="color:var(--blue);font-size:14px">L. ${fmtL(utilidadBruta)}</div><div class="stat-label">Utilidad bruta</div></div>
        <div class="stat-card"><div class="stat-num" style="color:var(--amber);font-size:14px">L. ${fmtL(totalGastos)}</div><div class="stat-label">Gastos</div></div>
        <div class="stat-card"><div class="stat-num" style="color:${utilidadNeta >= 0 ? 'var(--green)' : 'var(--red)'};font-size:14px">L. ${fmtL(utilidadNeta)}</div><div class="stat-label">${utilidadNeta >= 0 ? 'Utilidad' : 'Pérdida'} neta</div></div>
      </div>
    </div>`

  document.getElementById('er-tabla').innerHTML = `
    <table>
      <thead><tr><th>Código</th><th>Cuenta</th><th style="text-align:right">Monto</th><th style="text-align:right">Subtotal</th></tr></thead>
      <tbody>
        ${renderSeccion('INGRESOS', ingresos, 'var(--green)', '+')}
        ${renderSeccion('COSTOS DE VENTA', invertir(costos), 'var(--red)', '-')}
        <tr style="background:rgba(59,130,246,0.08);font-weight:600">
          <td colspan="3" style="text-align:right;color:var(--blue)">UTILIDAD BRUTA</td>
          <td style="text-align:right;font-family:var(--mono);color:var(--blue)">L. ${fmtL(utilidadBruta)}</td>
        </tr>
        ${renderSeccion('GASTOS OPERATIVOS', invertir(gastos), 'var(--amber)', '-')}
        <tr style="background:${utilidadNeta >= 0 ? 'rgba(16,185,129,0.08)' : 'rgba(239,68,68,0.08)'};font-weight:700">
          <td colspan="3" style="text-align:right;color:${utilidadNeta >= 0 ? 'var(--green)' : 'var(--red)'}">${utilidadNeta >= 0 ? 'UTILIDAD NETA' : 'PÉRDIDA NETA'}</td>
          <td style="text-align:right;font-family:var(--mono);font-size:16px;color:${utilidadNeta >= 0 ? 'var(--green)' : 'var(--red)'}">L. ${fmtL(Math.abs(utilidadNeta))}</td>
        </tr>
      </tbody>
    </table>`

  document.getElementById('er-resultado').classList.remove('hidden')
  document.getElementById('btn-er-xlsx').style.display = ''
  btn.disabled = false; btn.textContent = 'Consultar →'
}

// ── DRILL-DOWN: Estado de Resultados → Auxiliar → Estado de Resultados ──

let erDrillState = null

window.erDrillDown = async (codigo) => {
  if (!codigo || codigo === '🔒') return

  const cuenta = getCatalogo().find(c => c.codigo === codigo)
  if (!cuenta) { toast('Cuenta no encontrada en el catálogo: ' + codigo, 'error'); return }

  // Guardar el estado completo del ER (filtros + render + datos) para restaurarlo al regresar
  const savedState = {
    fechaIni: document.getElementById('er-fecha-ini').value,
    fechaFin: document.getElementById('er-fecha-fin').value,
    centroId: document.getElementById('er-centro').value,
    libro: document.getElementById('er-libro').value,
    resumenHTML: document.getElementById('er-resumen').innerHTML,
    tablaHTML: document.getElementById('er-tabla').innerHTML,
    scroll: document.getElementById('er-tabla').scrollTop,
    erDataSnapshot: erData
  }

  // Navegar al auxiliar (initAuxiliar resetea campos y limpia erDrillState)
  showView('auxiliar', 'Auxiliar de cuentas')
  erDrillState = savedState

  // Heredar los mismos filtros del ER
  document.getElementById('aux-fecha-ini').value = savedState.fechaIni
  document.getElementById('aux-fecha-fin').value = savedState.fechaFin
  document.getElementById('aux-libro').value = savedState.libro || 'todos'
  document.getElementById('aux-estado').value = 'aprobada' // el ER solo suma partidas aprobadas
  const selCentro = document.getElementById('aux-centro')
  selCentro.value = savedState.centroId || ''
  if (selCentro.value !== (savedState.centroId || '')) selCentro.value = '' // centro no disponible en el select

  // Seleccionar la cuenta (siempre como cuenta única: el ER agrupa por código exacto de línea)
  selectAuxCuenta(cuenta.id, cuenta.codigo, cuenta.nombre, false)

  // Consultar automáticamente
  await generarAuxiliar()
}

function injectAuxBackBtn() {
  if (!erDrillState) return
  if (document.getElementById('btn-volver-er')) return
  const resumen = document.getElementById('aux-resumen')
  if (!resumen) return
  const div = document.createElement('div')
  div.id = 'btn-volver-er'
  div.style.cssText = 'margin-bottom:12px'
  div.innerHTML = `<button class="btn btn-ghost" onclick="volverAEstadoResultados()" style="border:1px solid var(--gold);color:var(--gold)">← Regresar al Estado de Resultados</button>
    <span style="font-size:12px;color:var(--text3);margin-left:10px">Se conservan los filtros y resultados del reporte anterior</span>`
  resumen.parentNode.insertBefore(div, resumen)
}

window.volverAEstadoResultados = () => {
  const st = erDrillState
  erDrillState = null
  document.getElementById('btn-volver-er')?.remove()

  showView('estado-resultados', 'Estado de resultados') // initEstadoResultados resetea la vista

  if (!st) return // no había estado guardado: queda la vista limpia

  // Restaurar filtros
  document.getElementById('er-fecha-ini').value = st.fechaIni
  document.getElementById('er-fecha-fin').value = st.fechaFin
  document.getElementById('er-centro').value = st.centroId || ''
  document.getElementById('er-libro').value = st.libro || 'todos'

  // Restaurar render y datos sin re-consultar
  document.getElementById('er-resumen').innerHTML = st.resumenHTML
  document.getElementById('er-tabla').innerHTML = st.tablaHTML
  document.getElementById('er-resultado').classList.remove('hidden')
  document.getElementById('btn-er-xlsx').style.display = ''
  erData = st.erDataSnapshot
  requestAnimationFrame(() => { const t = document.getElementById('er-tabla'); if (t) t.scrollTop = st.scroll || 0 })
}

window.exportarERXLSX = () => {
  if (!erData) return
  const { ingresos, costos, gastos, totalIngresos, totalCostos, totalGastos, utilidadBruta, utilidadNeta, fechaIni, fechaFin } = erData
  const rows = [
    ['ESTADO DE RESULTADOS — CONTAMAX'],
    [`Período: ${fechaIni} al ${fechaFin}`],
    [],
    ['Código', 'Cuenta', 'Monto'],
    ['', 'INGRESOS', ''],
    ...ingresos.map(c => [c._privado ? '🔒' : c.codigo, c.nombre, Math.round(c.saldo * 100) / 100]),
    ['', 'Total ingresos', totalIngresos],
    [],
    ['', 'COSTOS DE VENTA', ''],
    ...costos.map(c => [c._privado ? '🔒' : c.codigo, c.nombre, Math.round(-c.saldo * 100) / 100]),
    ['', 'Total costos', totalCostos],
    [],
    ['', 'UTILIDAD BRUTA', utilidadBruta],
    [],
    ['', 'GASTOS OPERATIVOS', ''],
    ...gastos.map(c => [c._privado ? '🔒' : c.codigo, c.nombre, Math.round(-c.saldo * 100) / 100]),
    ['', 'Total gastos', totalGastos],
    [],
    ['', utilidadNeta >= 0 ? 'UTILIDAD NETA' : 'PÉRDIDA NETA', Math.round(utilidadNeta * 100) / 100],
  ]
  const ws = window.XLSX.utils.aoa_to_sheet(rows)
  ws['!cols'] = [{ wch: 16 }, { wch: 45 }, { wch: 16 }]
  const wb = window.XLSX.utils.book_new()
  window.XLSX.utils.book_append_sheet(wb, ws, 'Estado Resultados')
  window.XLSX.writeFile(wb, `Estado_Resultados_${fechaIni}_${fechaFin}.xlsx`)
  _logBajar('Estado de Resultados (Excel)', `${fechaIni} a ${fechaFin}`)
  toast('Excel exportado ✓', 'success')
}

// ══════════════════ FLUJO DE EFECTIVO (método directo) ══════════════════
let feData = null
const _FE_EFECTIVO = ['110101', '110102', '110103']  // caja chica, caja general, bancos
const _feEsEfectivo = (cod) => _FE_EFECTIVO.some(p => (cod || '').startsWith(p))
function _feCategoria(cod) {
  cod = cod || ''
  if (cod.startsWith('12')) return 'inversion'               // activo fijo (incl. 120103 construcciones)
  if (cod.startsWith('2104') || cod.startsWith('3')) return 'financiamiento'  // préstamos y capital
  return 'operacion'
}

window.generarFlujoEfectivo = async () => {
  const fechaIni = document.getElementById('fe-fecha-ini').value
  const fechaFin = document.getElementById('fe-fecha-fin').value
  const libro = document.getElementById('fe-libro')?.value || 'todos'
  if (!fechaIni || !fechaFin) { toast('Selecciona el rango de fechas', 'error'); return }
  _logVer('Flujo de Efectivo', `${fechaIni} a ${fechaFin} · ${_logLibro(libro)}`)
  const btn = document.getElementById('btn-fe')
  btn.disabled = true; btn.textContent = 'Calculando...'
  try {
    // 1) Líneas aprobadas del rango (paginado)
    const lineas = await _fetchAllPaginado(() => {
      let q = getSb().from('lineas_partida')
        .select('partida_id, cuenta_codigo, cuenta_nombre, tipo, monto, centro_costo_id, partida:partidas_contables(fecha_partida, estado)')
        .gte('partida.fecha_partida', fechaIni)
        .lte('partida.fecha_partida', fechaFin)
        .order('id', { ascending: true })
      if (libro === 'fiscal') q = q.eq('aplica_fiscal', true)
      if (libro === 'interno') q = q.eq('aplica_fiscal', false)
      return q
    })
    const validas = (lineas || []).filter(l => {
      const f = (l.partida?.fecha_partida || '').slice(0, 10)
      return l.partida?.estado === 'aprobada' && f >= fechaIni && f <= fechaFin
    })

    // 2) Agrupar por partida y, para las que tocan efectivo, atribuir el movimiento de caja
    //    a las contracuentas (crédito = entrada de efectivo, débito = salida).
    // Consolidar centros marcados (ej. Adony Posadas → 110202-001), igual que el balance
    const _mapCons = getCentrosConsolidacion()
    const validasFE = _mapCons.size
      ? validas.map(l => {
          const dest = l.centro_costo_id && _mapCons.get(l.centro_costo_id)
          if (!dest) return l
          const cat = getCatalogo().find(x => x.codigo === dest)
          return { ...l, cuenta_codigo: dest, cuenta_nombre: cat?.nombre || dest }
        })
      : validas

    const porPartida = {}
    for (const l of validasFE) (porPartida[l.partida_id] = porPartida[l.partida_id] || []).push(l)
    const cats = { operacion: {}, inversion: {}, financiamiento: {} }
    for (const lns of Object.values(porPartida)) {
      if (!lns.some(l => _feEsEfectivo(l.cuenta_codigo))) continue   // la partida no mueve efectivo
      for (const l of lns) {
        if (_feEsEfectivo(l.cuenta_codigo)) continue                 // la línea de caja es el efectivo, no el concepto
        const flujo = (l.tipo === 'credito' ? 1 : -1) * (parseFloat(l.monto) || 0)
        if (!flujo) continue
        const cat = _feCategoria(l.cuenta_codigo)
        const key = l.cuenta_codigo || l.cuenta_nombre
        if (!cats[cat][key]) cats[cat][key] = { codigo: l.cuenta_codigo, nombre: l.cuenta_nombre, monto: 0 }
        cats[cat][key].monto += flujo
      }
    }

    // 3) Efectivo al inicio = movimientos de caja/banco ANTES de fechaIni (paginado)
    const lineasAntes = await _fetchAllPaginado(() => {
      let q = getSb().from('lineas_partida')
        .select('cuenta_codigo, tipo, monto, partida:partidas_contables(fecha_partida, estado)')
        .like('cuenta_codigo', '1101%')
        .lt('partida.fecha_partida', fechaIni)
        .order('id', { ascending: true })
      if (libro === 'fiscal') q = q.eq('aplica_fiscal', true)
      if (libro === 'interno') q = q.eq('aplica_fiscal', false)
      return q
    })
    let efectivoInicial = 0
    for (const l of (lineasAntes || [])) {
      const f = (l.partida?.fecha_partida || '').slice(0, 10)
      if (l.partida?.estado !== 'aprobada' || !(f < fechaIni)) continue
      if (!_feEsEfectivo(l.cuenta_codigo)) continue
      efectivoInicial += (l.tipo === 'debito' ? 1 : -1) * (parseFloat(l.monto) || 0)
    }

    const r2 = x => Math.round(x * 100) / 100
    const totCat = c => r2(Object.values(cats[c]).reduce((s, x) => s + x.monto, 0))
    const totOp = totCat('operacion'), totInv = totCat('inversion'), totFin = totCat('financiamiento')
    const flujoNeto = r2(totOp + totInv + totFin)
    efectivoInicial = r2(efectivoInicial)
    const efectivoFinal = r2(efectivoInicial + flujoNeto)

    feData = { fechaIni, fechaFin, cats, totOp, totInv, totFin, flujoNeto, efectivoInicial, efectivoFinal }
    renderFlujoEfectivo(feData)
    document.getElementById('fe-resultado').classList.remove('hidden')
    document.getElementById('btn-fe-xlsx').style.display = ''
  } catch (error) {
    toast('Error: ' + error.message, 'error')
  } finally {
    btn.disabled = false; btn.textContent = 'Consultar →'
  }
}

function renderFlujoEfectivo(d) {
  const seccion = (titulo, cat, total) => {
    const items = Object.values(d.cats[cat]).filter(x => Math.round(x.monto * 100) / 100 !== 0).sort((a, b) => a.monto - b.monto)
    if (!items.length) return `<div style="margin-bottom:8px;color:var(--text3);font-size:13px">${titulo}: sin movimientos</div>`
    return `<div style="margin-bottom:16px">
      <div style="font-weight:600;margin-bottom:6px">${titulo}</div>
      <table><tbody>
        ${items.map(x => `<tr>
          <td style="font-family:var(--mono);color:var(--gold);font-size:12px">${x.codigo || ''}</td>
          <td style="max-width:320px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${x.nombre || ''}</td>
          <td style="text-align:right;font-family:var(--mono);color:${x.monto >= 0 ? 'var(--green)' : 'var(--red)'}">L. ${fmtL(x.monto)}</td>
        </tr>`).join('')}
        <tr style="border-top:1px solid var(--border);font-weight:600">
          <td colspan="2" style="text-align:right">Subtotal ${titulo.toLowerCase()}</td>
          <td style="text-align:right;font-family:var(--mono)">L. ${fmtL(total)}</td>
        </tr>
      </tbody></table>
    </div>`
  }
  document.getElementById('fe-resumen').innerHTML = `
    <div style="padding:16px;border-radius:var(--radius);background:var(--bg3);border-left:3px solid var(--gold)">
      <div style="font-size:16px;font-weight:600;margin-bottom:6px">Flujo de efectivo (método directo)</div>
      <div style="font-size:13px;color:var(--text3);margin-bottom:12px">Período: ${d.fechaIni} al ${d.fechaFin}</div>
      <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:12px">
        <div class="stat-card"><div class="stat-num" style="font-size:16px">L. ${fmtL(d.totOp)}</div><div class="stat-label">Operación</div></div>
        <div class="stat-card"><div class="stat-num" style="font-size:16px">L. ${fmtL(d.totInv)}</div><div class="stat-label">Inversión</div></div>
        <div class="stat-card"><div class="stat-num" style="font-size:16px">L. ${fmtL(d.totFin)}</div><div class="stat-label">Financiamiento</div></div>
        <div class="stat-card"><div class="stat-num" style="font-size:16px;color:${d.flujoNeto >= 0 ? 'var(--green)' : 'var(--red)'}">L. ${fmtL(d.flujoNeto)}</div><div class="stat-label">Flujo neto</div></div>
      </div>
    </div>`
  document.getElementById('fe-tabla').innerHTML = `
    ${seccion('Actividades de operación', 'operacion', d.totOp)}
    ${seccion('Actividades de inversión', 'inversion', d.totInv)}
    ${seccion('Actividades de financiamiento', 'financiamiento', d.totFin)}
    <div style="border-top:2px solid var(--border);padding-top:12px;margin-top:6px">
      <table><tbody>
        <tr><td>Flujo neto del período</td><td style="text-align:right;font-family:var(--mono);font-weight:600;color:${d.flujoNeto >= 0 ? 'var(--green)' : 'var(--red)'}">L. ${fmtL(d.flujoNeto)}</td></tr>
        <tr><td>Efectivo al inicio <span style="color:var(--text3);font-size:11px">(depende de saldos de apertura)</span></td><td style="text-align:right;font-family:var(--mono)">L. ${fmtL(d.efectivoInicial)}</td></tr>
        <tr style="font-weight:700;border-top:1px solid var(--border)"><td>Efectivo al final</td><td style="text-align:right;font-family:var(--mono)">L. ${fmtL(d.efectivoFinal)}</td></tr>
      </tbody></table>
    </div>`
}

window.exportarFlujoXLSX = () => {
  if (!feData) return
  const d = feData
  const rows = [['Flujo de efectivo (método directo)'], [`Período: ${d.fechaIni} al ${d.fechaFin}`], []]
  const seccionXls = (titulo, cat, total) => {
    rows.push([titulo])
    Object.values(d.cats[cat]).filter(x => Math.round(x.monto * 100) / 100 !== 0).sort((a, b) => a.monto - b.monto)
      .forEach(x => rows.push([x.codigo || '', x.nombre || '', x.monto]))
    rows.push(['', 'Subtotal', total]); rows.push([])
  }
  seccionXls('Actividades de operación', 'operacion', d.totOp)
  seccionXls('Actividades de inversión', 'inversion', d.totInv)
  seccionXls('Actividades de financiamiento', 'financiamiento', d.totFin)
  rows.push(['', 'Flujo neto del período', d.flujoNeto])
  rows.push(['', 'Efectivo al inicio (depende de saldos de apertura)', d.efectivoInicial])
  rows.push(['', 'Efectivo al final', d.efectivoFinal])
  const ws = window.XLSX.utils.aoa_to_sheet(rows)
  const wb = window.XLSX.utils.book_new()
  window.XLSX.utils.book_append_sheet(wb, ws, 'Flujo Efectivo')
  window.XLSX.writeFile(wb, `Flujo_Efectivo_${d.fechaIni}_${d.fechaFin}.xlsx`)
  _logBajar('Flujo de Efectivo (Excel)', `${d.fechaIni} a ${d.fechaFin}`)
  toast('Excel exportado ✓', 'success')
}

// ══════════════════════════════════════════════
// ── REPORTE: RENTABILIDAD POR UNIDAD (TAXIS) · vista autoinyectada
// ══════════════════════════════════════════════
let rentUnidades = []
let rentSort = { col: 'neto', dir: 'desc' }

window.ordenarRentabilidad = (col) => {
  if (rentSort.col === col) {
    rentSort.dir = rentSort.dir === 'asc' ? 'desc' : 'asc'
  } else {
    rentSort.col = col
    // por defecto: texto asc, números desc
    rentSort.dir = (col === 'registro' || col === 'modalidad') ? 'asc' : 'desc'
  }
  renderRentabilidad()
}

function ensureRentabilidadView() {
  if (document.getElementById('view-rentabilidad-taxis')) return
  const anyView = document.querySelector('.view')
  if (!anyView || !anyView.parentNode) return
  const v = document.createElement('div')
  v.className = 'view'
  v.id = 'view-rentabilidad-taxis'
  anyView.parentNode.appendChild(v)
}

window.initRentabilidadTaxis = async function () {
  ensureRentabilidadView()
  const view = document.getElementById('view-rentabilidad-taxis')
  if (view && !view.classList.contains('active')) {
    document.querySelectorAll('.view').forEach(x => x.classList.remove('active'))
    view.classList.add('active')
  }
  const hoy = new Date()
  const ini = new Date(hoy.getFullYear(), hoy.getMonth(), 1).toLocaleDateString('en-CA')
  const fin = hoy.toLocaleDateString('en-CA')

  // Cargar lista de propietarios para el filtro
  const { data: unidades } = await getSb().from('unidades_taxis').select('propietario').eq('activo', true)
  const props = [...new Set((unidades || []).map(u => u.propietario).filter(Boolean))].sort()

  view.innerHTML = `
    <div class="page-header">
      <div>
        <div class="page-title">📊 Rentabilidad por unidad</div>
        <div class="page-sub">Ingresos y egresos por taxi en un rango de fechas</div>
      </div>
      <button class="btn btn-ghost" id="btn-rent-xlsx" style="display:none" onclick="exportRentabilidadXlsx()"><svg class=ico aria-hidden=true><use href=#i-chart-bar></use></svg> Exportar Excel</button>
    </div>

    <div class="form-card" style="margin-bottom:16px">
      <div style="display:flex;gap:14px;align-items:end;flex-wrap:wrap">
        <div class="fld"><label>Fecha inicio</label><input type="date" id="rent-desde" value="${ini}"></div>
        <div class="fld"><label>Fecha fin</label><input type="date" id="rent-hasta" value="${fin}"></div>
        <div class="fld" style="min-width:200px">
          <label>Propietario</label>
          <select id="rent-prop">
            <option value="">Todos los propietarios</option>
            ${props.map(p => `<option value="${p}">${p}</option>`).join('')}
          </select>
        </div>
        <div class="fld" style="min-width:140px">
          <label>Modalidad</label>
          <select id="rent-mod">
            <option value="">Todas</option>
            <option value="TAXI">TAXI</option>
            <option value="VIP">VIP</option>
            <option value="BUS">BUS</option>
            <option value="PARTICULAR">PARTICULAR</option>
          </select>
        </div>
        <div class="fld" style="min-width:200px">
          <label>Buscar unidad</label>
          <input type="text" id="rent-buscar" placeholder="N° unidad, propietario o VIN"
                 autocomplete="off" style="text-transform:none">
        </div>
        <button class="btn btn-gold" id="btn-rent-consultar" onclick="consultarRentabilidad()">Consultar →</button>
        <div class="fld"><label>Mes</label>
          <div style="display:flex;gap:6px">
            <button class="btn btn-ghost" onclick="rentMoverMes(-1)" title="Mismas fechas, un mes atrás (si es un mes completo, el mes anterior completo)">◀ Anterior</button>
            <button class="btn btn-ghost" onclick="rentMoverMes(1)" title="Mismas fechas, un mes adelante">Siguiente ▶</button>
          </div>
        </div>
      </div>
    </div>

    <div id="rent-resumen" style="margin-bottom:16px"></div>
    <div class="table-wrap" id="rent-tabla"></div>`

  // Enganchar el buscador desde JS. Con oninput= en el HTML no funciona: este archivo
  // se carga como <script type="module"> y los atributos inline solo ven el ambito global.
  const refiltrar = () => { if (rentUnidades.length) renderRentabilidad() }
  document.getElementById('rent-buscar')?.addEventListener('input', refiltrar)
  document.getElementById('rent-prop')?.addEventListener('change', refiltrar)
  document.getElementById('rent-mod')?.addEventListener('change', refiltrar)
}

// Corre el rango un mes (como en Revisión de entregas) y vuelve a consultar. Mueve las dos
// fechas el mismo número de meses, ajustando el día si el mes es más corto (31 → 30/28).
// Si el rango es un mes completo (día 1 al último día), queda el mes completo de destino.
const _rentFinDeMes = (y, m) => new Date(y, m + 1, 0).getDate()
const _rentMoverFecha = (iso, meses, fin) => {
  const [y, m, d] = iso.split('-').map(Number)
  const t = new Date(y, m - 1 + meses, 1)
  const ult = _rentFinDeMes(t.getFullYear(), t.getMonth())
  const dia = fin ? ult : Math.min(d, ult)
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(dia).padStart(2, '0')}`
}
window.rentMoverMes = (meses) => {
  const de = document.getElementById('rent-desde'), ha = document.getElementById('rent-hasta')
  if (!de?.value || !ha?.value) { window.toast?.('Elegí primero las dos fechas', 'error'); return }
  const [y1, m1, d1] = de.value.split('-').map(Number)
  const [y2, m2, d2] = ha.value.split('-').map(Number)
  const mesCompleto = d1 === 1 && y1 === y2 && m1 === m2 && d2 === _rentFinDeMes(y2, m2 - 1)
  de.value = _rentMoverFecha(de.value, meses, false)
  ha.value = _rentMoverFecha(ha.value, meses, mesCompleto)
  window.consultarRentabilidad()
}

window.consultarRentabilidad = async function () {
  const desde = document.getElementById('rent-desde').value
  const hasta = document.getElementById('rent-hasta').value
  if (!desde || !hasta) { window.toast?.('Seleccioná el rango de fechas', 'error'); return }

  _logVer('Rentabilidad por Unidad', `${desde} a ${hasta}`)
  const btn = document.getElementById('btn-rent-consultar')
  if (btn) { btn.disabled = true; btn.textContent = 'Consultando...' }
  const tabla = document.getElementById('rent-tabla')
  tabla.innerHTML = '<div style="text-align:center;padding:24px"><div class="spinner"></div></div>'

  try {
    const sb = getSb()
    // 1) TODAS las unidades activas. Propietario y modalidad ya no filtran aqui:
    // se aplican en memoria junto con el buscador (ver rentFiltradas), asi los tres
    // filtros responden al instante sin volver a consultar la base. Solo el rango de
    // fechas obliga a reconsultar, porque cambia los datos que se acumulan.
    const { data: unidades } = await sb.from('unidades_taxis')
      .select('registro, modalidad, propietario, motorista').eq('activo', true).order('registro')

    // Helper: traer TODAS las filas paginando (Supabase corta en 1000 por defecto)
    const fetchAll = async (build) => {
      let all = [], from = 0, size = 1000
      while (true) {
        const { data, error } = await build().range(from, from + size - 1)
        if (error || !data || !data.length) break
        all.push(...data)
        if (data.length < size) break
        from += size
      }
      return all
    }

    // 2) Entregas del rango (paginado)
    // Solo las VÁLIDAS: 'Aprobada' (flujo nuevo) y 'Programado' (legacy, anterior
    // al cambio de flujo del 2026-06-25). Se excluyen 'Rechazada' (depósito
    // invalidado) y 'Pendiente' (sin revisar). Mismo criterio que
    // FIN_ESTADOS_ENTREGA_VALIDA en financiamiento.js: antes esta consulta no
    // filtraba estado y una entrega rechazada sumaba como ingreso de la unidad.
    const REP_ESTADOS_ENTREGA_VALIDA = ['Aprobada', 'Programado']
    const entregasRaw = await fetchAll(() => sb.from('entregas_taxis')
      .select('unidad, monto, estado').gte('fecha_deposito', desde).lte('fecha_deposito', hasta))
    const entregas = (entregasRaw || []).filter(e => REP_ESTADOS_ENTREGA_VALIDA.includes(e.estado))
    const entregasDescartadas = (entregasRaw || []).length - entregas.length
    if (entregasDescartadas) console.info(`[rent] ${entregasDescartadas} entrega(s) excluidas por estado (rechazadas o pendientes)`)

    // 2b) Km recorridos del rango (GPS, km_diarios_taxis), para ver de un vistazo qué unidad se mueve
    const kmRaw = await fetchAll(() => sb.from('km_diarios_taxis')
      .select('unidad, km_recorridos').gte('fecha', desde).lte('fecha', hasta))

    // 3) FUENTE ÚNICA DE EGRESOS: lineas_partida.
    // Antes se sumaba también facturas_taxis, pero esas facturas ya están
    // asentadas como líneas de partida, así que repuestos y mano de obra se
    // contaban dos veces (los egresos salían casi al doble). Ahora la
    // contabilidad manda y facturas_taxis no participa del cálculo.

    // 4) TODAS las líneas de partidas aprobadas del rango que tengan centro de costo
    const partidasRango = await fetchAll(() => sb.from('partidas_contables')
      .select('id, descripcion').eq('estado', 'aprobada')
      .gte('fecha_partida', desde).lte('fecha_partida', hasta))
    const partidaMap = Object.fromEntries((partidasRango || []).map(p => [p.id, p]))
    const pIds = (partidasRango || []).map(p => p.id)
    let lineas = []
    // Traer en lotes de 200 ids para no exceder límites de URL
    for (let i = 0; i < pIds.length; i += 200) {
      const chunk = pIds.slice(i, i + 200)
      const data = await fetchAll(() => sb.from('lineas_partida')
        .select('descripcion, monto, tipo, cuenta_codigo, centro_costo_id, partida_id')
        .in('partida_id', chunk))
      if (data?.length) lineas.push(...data)
    }
    // Solo líneas con centro de costo (excluye bancos/caja), y nunca las de Tecnicentro:
    // Tecnicentro no tiene carros, así que una compra suya que mencione "TAXI 1234"
    // (ej. repuesto para inventario) no es gasto de esa unidad.
    const { data: ccTech } = await sb.from('centros_costo').select('id').eq('codigo', 'TECH')
    const idsTech = new Set((ccTech || []).map(c => c.id))
    lineas = lineas.filter(l => l.centro_costo_id && !idsTech.has(l.centro_costo_id))

    // ── Acumular por unidad ──
    // Normalizamos la clave a solo dígitos para que coincida sin importar
    // si viene como número, texto, con espacios o ceros (ej. 7036, "7036", " 7036").
    // Normaliza a 4 dígitos (los últimos), que es como se identifica una unidad:
    // "89" = "0089" y "00025" = "0025". Sin esto, una descripción con distinta
    // cantidad de ceros no emparejaba con el registro y el gasto caía al pool.
    const keyOf = (v) => {
      const d = String(v ?? '').replace(/\D/g, '')
      return d ? d.slice(-4).padStart(4, '0') : ''
    }
    const acc = {}
    for (const u of (unidades || [])) acc[keyOf(u.registro)] = { ingresos: 0, egresos: 0, km: 0, diasKm: 0 }

    for (const r of (kmRaw || [])) {
      const k = keyOf(r.unidad)
      if (acc[k]) { acc[k].km += parseFloat(r.km_recorridos) || 0; acc[k].diasKm++ }
    }

    for (const e of (entregas || [])) {
      const k = keyOf(e.unidad)
      if (acc[k]) acc[k].ingresos += parseFloat(e.monto) || 0
    }
    // Líneas de partida: emparejar la unidad por su número en la descripción
    const esIngreso = (l) => l.tipo === 'credito' && String(l.cuenta_codigo || '').startsWith('4')
    for (const l of lineas) {
      const texto = ((l.descripcion || '') + ' ' + (partidaMap[l.partida_id]?.descripcion || '')).toUpperCase()
      // Detectar registro: "TAXI 1234", "VIP 1234", "T_1234", etc.
      // TAXY incluido a propósito: es un error de escritura frecuente al
      // capturar, y sin él esos gastos caían al pool en vez de a su unidad.
      const m = texto.match(/(?:TAXI|TAXY|VIP|T_)\s*[_ ]?\s*(\d{1,5})(?!\d)/)
      if (!m) continue
      const k = keyOf(m[1])
      if (!acc[k]) continue
      const monto = parseFloat(l.monto) || 0
      if (esIngreso(l)) acc[k].ingresos += monto
      else acc[k].egresos += monto
    }

    rentUnidades = (unidades || []).map(u => {
      const a = acc[keyOf(u.registro)] || { ingresos: 0, egresos: 0, km: 0, diasKm: 0 }
      return { ...u, totalIngresos: a.ingresos, totalEgresos: a.egresos, neto: a.ingresos - a.egresos, km: a.km, diasKm: a.diasKm }
    }).sort((x, y) => y.neto - x.neto)

    renderRentabilidad()
  } catch (e) {
    console.error('consultarRentabilidad:', e)
    tabla.innerHTML = '<div style="text-align:center;padding:24px;color:var(--red)">Error al consultar</div>'
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = 'Consultar →' }
  }
}

// Buscador: filtra en memoria sobre lo ya consultado (unidad, propietario, motorista/VIN).
// Lo usan el render y la exportación a Excel, para que el archivo salga con lo que se ve.
function rentFiltradas() {
  const q    = (document.getElementById('rent-buscar')?.value || '').trim().toLowerCase()
  const prop = document.getElementById('rent-prop')?.value || ''
  const mod  = document.getElementById('rent-mod')?.value || ''
  let lista = rentUnidades
  if (prop) lista = lista.filter(u => u.propietario === prop)
  if (mod)  lista = lista.filter(u => u.modalidad === mod)
  if (q)    lista = lista.filter(u => [u.registro, u.propietario, u.motorista, u.modalidad]
    .some(v => String(v ?? '').toLowerCase().includes(q)))
  return { q, prop, mod, lista, hayFiltro: !!(q || prop || mod) }
}

function renderRentabilidad() {
  const tabla = document.getElementById('rent-tabla')
  const { hayFiltro, lista: visibles } = rentFiltradas()

  const totI = visibles.reduce((s, u) => s + u.totalIngresos, 0)
  const totE = visibles.reduce((s, u) => s + u.totalEgresos, 0)
  const totN = totI - totE
  const totKm = visibles.reduce((s, u) => s + (u.km || 0), 0)
  const fmtKm = (v) => Math.round(v || 0).toLocaleString('en-US')
  // Sin GPS (ningún registro en el rango) se muestra "—"; con GPS pero parado (<15 km/día) en rojo
  const celdaKm = (u) => {
    if (!u.diasKm) return '<span style="color:var(--text3)" title="Sin registros de GPS en el rango">—</span>'
    const prom = u.km / u.diasKm
    const color = prom < 15 ? 'var(--red)' : 'var(--text)'
    return `<span style="color:${color}" title="${u.diasKm} día(s) con GPS · promedio ${fmtKm(prom)} km/día">${fmtKm(u.km)}</span>`
  }

  document.getElementById('rent-resumen').innerHTML = `
    <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:12px">
      <div class="stat-card"><div class="stat-num" style="font-size:18px">${visibles.length}${hayFiltro ? ` <span style="font-size:11px;color:var(--text3)">de ${rentUnidades.length}</span>` : ''}</div><div class="stat-label">Unidades</div></div>
      <div class="stat-card"><div class="stat-num" style="color:var(--green);font-size:18px">L. ${fmtL(totI)}</div><div class="stat-label">Ingresos</div></div>
      <div class="stat-card"><div class="stat-num" style="color:var(--red);font-size:18px">L. ${fmtL(totE)}</div><div class="stat-label">Egresos</div></div>
      <div class="stat-card"><div class="stat-num" style="color:${totN >= 0 ? 'var(--green)' : 'var(--red)'};font-size:18px">L. ${fmtL(totN)}</div><div class="stat-label">${totN >= 0 ? 'Utilidad' : 'Pérdida'}</div></div>
    </div>`

  if (!visibles.length) {
    tabla.innerHTML = `<div style="text-align:center;padding:24px;color:var(--text3)">${hayFiltro ? 'Ninguna unidad coincide con los filtros' : 'Sin unidades en el rango de fechas'}</div>`
    document.getElementById('btn-rent-xlsx').style.display = 'none'
    return
  }
  document.getElementById('btn-rent-xlsx').style.display = ''

  // Ordenar según la columna/dirección seleccionada
  const { col, dir } = rentSort
  const mult = dir === 'asc' ? 1 : -1
  const ordenadas = [...visibles].sort((a, b) => {
    let va, vb
    if (col === 'registro') { va = a.registro; vb = b.registro }
    else if (col === 'modalidad') { va = a.modalidad || ''; vb = b.modalidad || '' }
    else if (col === 'ingresos') { va = a.totalIngresos; vb = b.totalIngresos }
    else if (col === 'egresos') { va = a.totalEgresos; vb = b.totalEgresos }
    else if (col === 'km') { va = a.diasKm ? a.km : -1; vb = b.diasKm ? b.km : -1 }
    else { va = a.neto; vb = b.neto }
    if (typeof va === 'string') return va.localeCompare(vb) * mult
    return (va - vb) * mult
  })

  const flecha = (c) => rentSort.col === c ? (rentSort.dir === 'asc' ? ' ▲' : ' ▼') : ''
  const th = (c, label, align) => `<th style="cursor:pointer;user-select:none;${align ? 'text-align:' + align : ''}" onclick="ordenarRentabilidad('${c}')">${label}${flecha(c)}</th>`

  tabla.innerHTML = `
    <table style="width:100%">
      <thead><tr>
        ${th('registro', 'Unidad')}
        ${th('modalidad', 'Modalidad')}
        <th>Propietario</th><th>Motorista</th>
        ${th('km', 'Km', 'right')}
        ${th('ingresos', 'Ingresos', 'right')}
        ${th('egresos', 'Egresos', 'right')}
        ${th('neto', 'Total', 'right')}
      </tr></thead>
      <tbody>
        ${ordenadas.map(u => `
          <tr style="cursor:pointer" onclick="verDetalleUnidad(${u.registro}, document.getElementById('rent-desde').value, document.getElementById('rent-hasta').value)">
            <td style="font-family:var(--mono);font-size:16px;font-weight:700;color:var(--gold)">${u.registro}</td>
            <td><span class="badge ${u.modalidad === 'VIP' ? 'badge-blue' : u.modalidad === 'BUS' ? 'badge-green' : u.modalidad === 'PARTICULAR' ? 'badge-red' : 'badge-amber'}">${u.modalidad}</span></td>
            <td style="font-size:13px">${u.propietario || '—'}</td>
            <td style="font-size:13px;color:var(--text3)">${u.motorista || '—'}</td>
            <td style="text-align:right;font-family:var(--mono)">${celdaKm(u)}</td>
            <td style="text-align:right;font-family:var(--mono);color:var(--green)">L. ${fmtL(u.totalIngresos)}</td>
            <td style="text-align:right;font-family:var(--mono);color:var(--red)">L. ${fmtL(u.totalEgresos)}</td>
            <td style="text-align:right;font-family:var(--mono);font-weight:600;color:${u.neto >= 0 ? 'var(--green)' : 'var(--red)'}">L. ${fmtL(u.neto)}</td>
          </tr>`).join('')}
      </tbody>
      <tfoot>
        <tr style="background:var(--bg3);font-weight:700">
          <td colspan="4" style="text-align:right">TOTALES</td>
          <td style="text-align:right;font-family:var(--mono)">${fmtKm(totKm)}</td>
          <td style="text-align:right;font-family:var(--mono);color:var(--green)">L. ${fmtL(totI)}</td>
          <td style="text-align:right;font-family:var(--mono);color:var(--red)">L. ${fmtL(totE)}</td>
          <td style="text-align:right;font-family:var(--mono);color:${totN >= 0 ? 'var(--green)' : 'var(--red)'}">L. ${fmtL(totN)}</td>
        </tr>
      </tfoot>
    </table>
    <div style="font-size:11px;color:var(--text3);padding:8px 4px">Hacé clic en un encabezado para ordenar · clic en una unidad para ver el detalle · Km del GPS: "—" sin GPS en el rango, en rojo menos de 15 km/día.</div>`
}

window.exportRentabilidadXlsx = function () {
  const { q, prop, mod, hayFiltro, lista: expUnidades } = rentFiltradas()
  if (!expUnidades.length || !window.XLSX) return
  const desde = document.getElementById('rent-desde').value
  const hasta = document.getElementById('rent-hasta').value
  const rows = [
    ['RENTABILIDAD POR UNIDAD'],
    [`Período: ${desde} a ${hasta}`],
    ...(hayFiltro ? [[`Filtros:${prop ? ' propietario ' + prop : ''}${mod ? ' · modalidad ' + mod : ''}${q ? ' · búsqueda "' + q + '"' : ''} — ${expUnidades.length} de ${rentUnidades.length} unidades`]] : []),
    [],
    ['Unidad', 'Modalidad', 'Propietario', 'Motorista', 'Km', 'Ingresos', 'Egresos', 'Total'],
    ...expUnidades.map(u => [u.registro, u.modalidad, u.propietario || '', u.motorista || '',
      u.diasKm ? Math.round(u.km) : '', Math.round(u.totalIngresos * 100) / 100, Math.round(u.totalEgresos * 100) / 100, Math.round(u.neto * 100) / 100]),
    [],
    ['', '', '', 'TOTALES',
      Math.round(expUnidades.reduce((s, u) => s + (u.km || 0), 0)),
      Math.round(expUnidades.reduce((s, u) => s + u.totalIngresos, 0) * 100) / 100,
      Math.round(expUnidades.reduce((s, u) => s + u.totalEgresos, 0) * 100) / 100,
      Math.round(expUnidades.reduce((s, u) => s + u.neto, 0) * 100) / 100]
  ]
  const ws = window.XLSX.utils.aoa_to_sheet(rows)
  ws['!cols'] = [{ wch: 10 }, { wch: 12 }, { wch: 18 }, { wch: 24 }, { wch: 10 }, { wch: 14 }, { wch: 14 }, { wch: 14 }]
  const wb = window.XLSX.utils.book_new()
  window.XLSX.utils.book_append_sheet(wb, ws, 'Rentabilidad')
  window.XLSX.writeFile(wb, `Rentabilidad_Unidades_${desde}_${hasta}.xlsx`)
  _logBajar('Rentabilidad por Unidad (Excel)', `${desde} a ${hasta}`)
  window.toast?.('Excel exportado ✓', 'success')
}

// ══════════════════════════════════════════════
// ── SALDOS DE CUENTAS · saldo al día, sin detalle
// ── Consulta rápida: "¿cuánto tengo en bancos hoy?"
// ── La suma se hace en el servidor (RPC saldos_por_cuenta).
// ══════════════════════════════════════════════

let scData = null

const _SC_GRUPOS = {
  bancos:           { label: 'Bancos y chequeras', test: c => c.startsWith('110103') || c.startsWith('110104') },
  disponibilidades: { label: 'Disponibilidades (caja + bancos)', test: c => c.startsWith('1101') },
  activo:           { label: 'Activo', test: c => c.startsWith('1') },
  pasivo:           { label: 'Pasivo', test: c => c.startsWith('2') },
  patrimonio:       { label: 'Patrimonio', test: c => c.startsWith('3') },
  todas:            { label: 'Todas las cuentas', test: () => true },
}

function ensureSaldosView() {
  if (document.getElementById('view-saldos-cuentas')) return
  const anyView = document.querySelector('.view')
  if (!anyView || !anyView.parentNode) return
  const v = document.createElement('div')
  v.className = 'view'
  v.id = 'view-saldos-cuentas'
  anyView.parentNode.appendChild(v)
}

window.initSaldosCuentas = function () {
  ensureSaldosView()
  const view = document.getElementById('view-saldos-cuentas')
  if (!view) return
  if (!view.classList.contains('active')) {
    document.querySelectorAll('.view').forEach(x => x.classList.remove('active'))
    view.classList.add('active')
  }
  scData = null
  const hoy = new Date().toLocaleDateString('en-CA')

  view.innerHTML = `
    <div class="page-header">
      <div>
        <div class="page-title">💰 Saldos de cuentas</div>
        <div class="page-sub">Saldo a una fecha de corte · sin movimientos</div>
      </div>
      <button class="btn btn-ghost" id="btn-sc-xlsx" style="display:none" onclick="exportarSaldosXLSX()"><svg class=ico aria-hidden=true><use href=#i-chart-bar></use></svg> Exportar Excel</button>
    </div>

    <div class="form-card" style="margin-bottom:16px">
      <div style="display:flex;gap:14px;align-items:end;flex-wrap:wrap">
        <div class="fld"><label>Fecha de corte</label><input type="date" id="sc-fecha" value="${hoy}"></div>
        <div class="fld" style="min-width:220px">
          <label>Grupo</label>
          <select id="sc-grupo">
            ${Object.entries(_SC_GRUPOS).map(([k, g]) => `<option value="${k}">${g.label}</option>`).join('')}
          </select>
        </div>
        <div class="fld" style="min-width:180px">
          <label>Centro de costo</label>
          <select id="sc-centro">
            <option value="">Todos</option>
            ${getEmpresasReporte().map(e => `<option value="${e.id}">${e.nombre}</option>`).join('')}
          </select>
        </div>
        <div class="fld" style="min-width:130px">
          <label>Libro</label>
          <select id="sc-libro">
            <option value="todos">Todos</option>
            <option value="fiscal">Fiscal</option>
            <option value="interno">Interno</option>
          </select>
        </div>
        <label style="display:flex;align-items:center;gap:6px;font-size:12px;color:var(--text3);padding-bottom:8px">
          <input type="checkbox" id="sc-cero"> Mostrar cuentas en cero
        </label>
        <button class="btn btn-gold" id="btn-sc" onclick="generarSaldosCuentas()">Consultar →</button>
      </div>
      <div id="sc-buscar-zona" style="display:none;margin-top:14px;padding-top:14px;border-top:1px solid var(--bg3)">
        <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap">
          <input type="text" id="sc-buscar" placeholder="Buscar por código o nombre de cuenta..."
                 oninput="filtrarSaldosCuentas()" style="flex:1;min-width:260px">
          <button class="btn btn-ghost" onclick="document.getElementById('sc-buscar').value='';filtrarSaldosCuentas()"
                  style="padding:6px 14px;font-size:12px">Limpiar</button>
          <span id="sc-buscar-info" style="font-size:12px;color:var(--text3)"></span>
        </div>
      </div>
    </div>

    <div id="sc-resumen" style="margin-bottom:16px"></div>
    <div class="table-wrap" id="sc-tabla"></div>`
}

window.generarSaldosCuentas = async () => {
  const fecha    = document.getElementById('sc-fecha').value
  const grupoKey = document.getElementById('sc-grupo').value
  const centroId = document.getElementById('sc-centro').value
  const libro    = document.getElementById('sc-libro').value
  const verCero  = document.getElementById('sc-cero').checked

  if (!fecha) { window.toast?.('Selecciona la fecha de corte', 'error'); return }

  _logVer('Saldos de Cuentas', `al ${fecha}${grupoKey ? ' · grupo ' + grupoKey : ''} · ${_logCentro(centroId)} · ${_logLibro(libro)}`)
  const btn = document.getElementById('btn-sc')
  btn.disabled = true; btn.textContent = 'Consultando...'

  let filas
  try {
    const { data, error } = await getSb().rpc('saldos_por_cuenta', {
      p_fecha_corte: fecha,
      p_libro: libro
    })
    if (error) throw error
    filas = data || []
  } catch (e) {
    window.toast?.('Error: ' + e.message, 'error')
    btn.disabled = false; btn.textContent = 'Consultar →'
    return
  }

  // ── Filtro por centro de costo ──
  if (centroId) filas = filas.filter(f => f.centro_id === centroId)

  // ── Consolidación de centros marcados (mismo criterio que Balance comprobación) ──
  const mapCons = getCentrosConsolidacion()
  if (!centroId && mapCons.size) {
    filas = filas.map(f => {
      const dest = f.centro_id && mapCons.get(f.centro_id)
      if (!dest) return f
      const cat = getCatalogo().find(x => x.codigo === dest)
      return { ...f, codigo: dest, nombre: cat?.nombre || dest, centro_id: null }
    })
  }

  // ── Privacidad: los centros privados se consolidan en una sola línea ──
  const idsPriv = getIdsPrivados()
  const esAdmin = esSuperAdmin()
  const consolidarPriv = !esAdmin && !centroId
  let normales = filas
  let privadas = []
  if (consolidarPriv) {
    normales = filas.filter(f => !f.centro_id || !idsPriv.has(f.centro_id))
    privadas = filas.filter(f => f.centro_id && idsPriv.has(f.centro_id))
  }

  // ── Agrupar por cuenta ──
  const porCuenta = {}
  normales.forEach(f => {
    if (!porCuenta[f.codigo]) porCuenta[f.codigo] = { codigo: f.codigo, nombre: f.nombre, debe: 0, haber: 0 }
    porCuenta[f.codigo].debe  += parseFloat(f.debe)  || 0
    porCuenta[f.codigo].haber += parseFloat(f.haber) || 0
  })

  const test = (_SC_GRUPOS[grupoKey] || _SC_GRUPOS.todas).test
  let cuentas = Object.values(porCuenta)
    .filter(c => test(c.codigo || ''))
    .map(c => {
      const cat = getCatalogo().find(x => x.codigo === c.codigo)
      const neto = Math.round((c.debe - c.haber) * 100) / 100
      const naturaleza = cat?.naturaleza || (String(c.codigo).startsWith('1') ? 'deudora' : 'acreedora')
      return {
        codigo: c.codigo,
        nombre: cat?.nombre || c.nombre || c.codigo,
        naturaleza,
        // Se presenta en la naturaleza de la cuenta: un pasivo con saldo
        // acreedor se muestra positivo, que es como lo lee un contador.
        saldo: naturaleza === 'acreedora' ? -neto : neto,
        _sensible: window.esCuentaSensible?.(c.codigo) && !window.puedeVerSensibles?.(),
      }
    })

  if (!verCero) cuentas = cuentas.filter(c => Math.abs(c.saldo) >= 0.005)
  cuentas.sort((a, b) => String(a.codigo).localeCompare(String(b.codigo)))

  // ── Línea consolidada de centros privados ──
  if (consolidarPriv && privadas.length) {
    const neto = privadas.reduce((s, f) => s + (parseFloat(f.debe) || 0) - (parseFloat(f.haber) || 0), 0)
    if (Math.abs(neto) >= 0.005) {
      cuentas.push({ codigo: '🔒', nombre: 'Centros privados (consolidado)', naturaleza: '—',
                     saldo: Math.round(neto * 100) / 100, _privado: true })
    }
  }

  const total = cuentas.reduce((s, c) => s + (c._sensible ? 0 : c.saldo), 0)
  const grupoLabel = (_SC_GRUPOS[grupoKey] || _SC_GRUPOS.todas).label
  scData = { cuentas, fecha, grupoLabel, total }

  document.getElementById('sc-resumen').innerHTML = `
    <div style="padding:16px;border-radius:var(--radius);background:var(--bg3);border-left:3px solid var(--gold)">
      <div style="font-size:16px;font-weight:600;margin-bottom:6px">${grupoLabel}</div>
      <div style="font-size:13px;color:var(--text3);margin-bottom:12px">Saldo al ${fecha} · ${cuentas.length} cuenta${cuentas.length === 1 ? '' : 's'} · solo partidas aprobadas</div>
      <div class="stat-card" style="display:inline-block;min-width:220px">
        <div class="stat-num" style="color:var(--gold);font-size:20px">L. ${fmtL(total)}</div>
        <div class="stat-label">Total del grupo</div>
      </div>
    </div>`

  const buscador = document.getElementById('sc-buscar')
  if (buscador) buscador.value = ''
  document.getElementById('sc-buscar-zona').style.display = ''
  _scPintarTabla(cuentas, total)

  document.getElementById('btn-sc-xlsx').style.display = ''
  btn.disabled = false; btn.textContent = 'Consultar →'
}

// Pinta la tabla. Se llama al consultar y en cada tecla del buscador.
// El TOTAL siempre es el del grupo completo, no el de lo filtrado: el
// buscador sirve para encontrar una cuenta, no para recalcular saldos.
function _scPintarTabla(cuentas, totalGrupo, filtrado) {
  const cont = document.getElementById('sc-tabla')
  if (!cont) return
  if (!cuentas.length) {
    cont.innerHTML = `<div style="padding:28px;text-align:center;color:var(--text3)">Ninguna cuenta coincide con la búsqueda</div>`
    return
  }
  cont.innerHTML = `
    <table>
      <thead><tr>
        <th style="width:130px">Código</th><th>Cuenta</th>
        <th style="text-align:right;width:170px">Saldo</th>
      </tr></thead>
      <tbody>${cuentas.map(c => {
        const val = c._sensible ? '🔒' : fmtL(c.saldo)
        const color = c._sensible ? 'var(--text3)' : (c.saldo < 0 ? 'var(--red)' : 'var(--text)')
        const rowStyle = c._privado ? ' style="background:rgba(239,68,68,0.04);border-left:3px solid var(--red)"' : ''
        return `<tr${rowStyle}>
          <td style="font-family:var(--mono);color:var(--gold);font-size:12px">${c.codigo}</td>
          <td>${c.nombre}${c._sensible ? ' <span style="font-size:10px;color:var(--text3)">(restringido)</span>' : ''}</td>
          <td style="text-align:right;font-family:var(--mono);color:${tcol(color,'fg')}">${val}</td>
        </tr>`
      }).join('')}</tbody>
      <tfoot>
        ${filtrado ? `<tr style="background:var(--bg3);font-weight:600">
          <td colspan="2" style="text-align:right">TOTAL FILTRADO (${cuentas.length} de ${filtrado.deTotal})</td>
          <td style="text-align:right;font-family:var(--mono);color:var(--gold)">L. ${fmtL(filtrado.suma)}</td>
        </tr>` : ''}
        <tr style="background:var(--bg3);${filtrado ? 'opacity:.65' : 'font-weight:600'}">
          <td colspan="2" style="text-align:right">TOTAL DEL GRUPO</td>
          <td style="text-align:right;font-family:var(--mono);color:${filtrado ? 'var(--text3)' : 'var(--gold)'}">L. ${fmtL(totalGrupo)}</td>
        </tr>
      </tfoot>
    </table>`
}

window.filtrarSaldosCuentas = () => {
  if (!scData) return
  const q = (document.getElementById('sc-buscar')?.value || '').trim().toLowerCase()
  const info = document.getElementById('sc-buscar-info')

  if (!q) {
    _scPintarTabla(scData.cuentas, scData.total)
    if (info) info.textContent = ''
    return
  }
  // Cada palabra debe aparecer en el código o en el nombre. Así "bac ahorro"
  // encuentra la cuenta aunque las palabras estén separadas en el nombre.
  const terminos = q.split(/\s+/)
  const filtradas = scData.cuentas.filter(c => {
    const texto = `${c.codigo} ${c.nombre}`.toLowerCase()
    return terminos.every(t => texto.includes(t))
  })
  const suma = filtradas.reduce((s, c) => s + (c._sensible ? 0 : c.saldo), 0)
  _scPintarTabla(filtradas, scData.total, { suma, deTotal: scData.cuentas.length })
  if (info) {
    info.textContent = filtradas.length
      ? `${filtradas.length} de ${scData.cuentas.length} cuentas`
      : `Sin coincidencias en ${scData.cuentas.length} cuentas`
  }
}

window.exportarSaldosXLSX = () => {
  if (!scData) return
  const { cuentas, fecha, grupoLabel, total } = scData
  const rows = [
    ['SALDOS DE CUENTAS — CONTAMAX'],
    [grupoLabel],
    [`Saldo al ${fecha} · solo partidas aprobadas`],
    [],
    ['Código', 'Cuenta', 'Saldo'],
    ...cuentas.map(c => [c.codigo, c.nombre, c._sensible ? 'restringido' : c.saldo]),
    [],
    ['', 'TOTAL', total]
  ]
  const ws = window.XLSX.utils.aoa_to_sheet(rows)
  ws['!cols'] = [{ wch: 16 }, { wch: 46 }, { wch: 16 }]
  const wb = window.XLSX.utils.book_new()
  window.XLSX.utils.book_append_sheet(wb, ws, 'Saldos')
  window.XLSX.writeFile(wb, `Saldos_Cuentas_${fecha}.xlsx`)
  _logBajar('Saldos de Cuentas (Excel)', `al ${fecha}`)
  window.toast?.('Excel exportado ✓', 'success')
}


// ══════════════════════════════════════════════
// ── BALANCE GENERAL · situación financiera a una fecha
// ──
// ── Tecnimax nunca ha hecho partida de cierre anual, así que las
// ── cuentas de resultado (4/5/6/7) acumulan desde el primer día del
// ── sistema. Para que el balance signifique algo, el resultado se
// ── parte en dos: lo anterior al ejercicio en curso va a "Resultados
// ── acumulados" y lo del año en curso a "Resultado del ejercicio".
// ── Las dos piezas viven en Patrimonio, así que el balance cuadra
// ── igual, pero se puede leer.
// ──
// ── Clasificación por primer dígito, igual que Estado de Resultados:
// ── 1 activo · 2 pasivo · 3 patrimonio · 4+ resultado.
// ══════════════════════════════════════════════

let bgData = null

// Agrupa las filas del RPC por cuenta, aplicando consolidación de centros
// y privacidad con el mismo criterio que Balance de comprobación.
function _bgAgrupar(filas, centroId) {
  if (centroId) filas = filas.filter(f => f.centro_id === centroId)

  const mapCons = getCentrosConsolidacion()
  if (!centroId && mapCons.size) {
    filas = filas.map(f => {
      const dest = f.centro_id && mapCons.get(f.centro_id)
      if (!dest) return f
      const cat = getCatalogo().find(x => x.codigo === dest)
      return { ...f, codigo: dest, nombre: cat?.nombre || dest, centro_id: null }
    })
  }

  const idsPriv = getIdsPrivados()
  const consolidarPriv = !esSuperAdmin() && !centroId
  const normales = consolidarPriv ? filas.filter(f => !f.centro_id || !idsPriv.has(f.centro_id)) : filas
  const privadas = consolidarPriv ? filas.filter(f =>  f.centro_id && idsPriv.has(f.centro_id))  : []

  const porCuenta = {}
  normales.forEach(f => {
    if (!porCuenta[f.codigo]) porCuenta[f.codigo] = { codigo: f.codigo, nombre: f.nombre, neto: 0 }
    porCuenta[f.codigo].neto += (parseFloat(f.debe) || 0) - (parseFloat(f.haber) || 0)
  })
  const netoPrivado = privadas.reduce((s, f) => s + (parseFloat(f.debe) || 0) - (parseFloat(f.haber) || 0), 0)

  return { porCuenta, netoPrivado }
}

const _bgResultado = (porCuenta) => Object.values(porCuenta)
  .filter(c => /^[4-9]/.test(String(c.codigo)))
  .reduce((s, c) => s + c.neto, 0)

window.initBalanceGeneral = function () {
  if (!document.getElementById('view-balance-general')) {
    const anyView = document.querySelector('.view')
    if (anyView && anyView.parentNode) {
      const v = document.createElement('div')
      v.className = 'view'; v.id = 'view-balance-general'
      anyView.parentNode.appendChild(v)
    }
  }
  const view = document.getElementById('view-balance-general')
  if (!view) return
  if (!view.classList.contains('active')) {
    document.querySelectorAll('.view').forEach(x => x.classList.remove('active'))
    view.classList.add('active')
  }
  bgData = null
  const hoy = new Date().toLocaleDateString('en-CA')

  view.innerHTML = `
    <div class="page-header">
      <div>
        <div class="page-title">📗 Balance general</div>
        <div class="page-sub">Situación financiera a una fecha de corte</div>
      </div>
      <button class="btn btn-ghost" id="btn-bg-xlsx" style="display:none" onclick="exportarBalanceGeneralXLSX()"><svg class=ico aria-hidden=true><use href=#i-chart-bar></use></svg> Exportar Excel</button>
    </div>

    <div class="form-card" style="margin-bottom:16px">
      <div style="display:flex;gap:14px;align-items:end;flex-wrap:wrap">
        <div class="fld"><label>Fecha de corte</label><input type="date" id="bg-fecha" value="${hoy}"></div>
        <div class="fld"><label>Inicio del ejercicio</label><input type="date" id="bg-inicio" value="${hoy.slice(0, 4)}-01-01"></div>
        <div class="fld" style="min-width:180px">
          <label>Centro de costo</label>
          <select id="bg-centro">
            <option value="">Todos</option>
            ${getEmpresasReporte().map(e => `<option value="${e.id}">${e.nombre}</option>`).join('')}
          </select>
        </div>
        <div class="fld" style="min-width:130px">
          <label>Libro</label>
          <select id="bg-libro">
            <option value="todos">Todos</option>
            <option value="fiscal">Fiscal</option>
            <option value="interno">Interno</option>
          </select>
        </div>
        <label style="display:flex;align-items:center;gap:6px;font-size:12px;color:var(--text3);padding-bottom:8px">
          <input type="checkbox" id="bg-detalle" checked> Detalle por cuenta
        </label>
        <button class="btn btn-gold" id="btn-bg" onclick="generarBalanceGeneral()">Consultar →</button>
      </div>
    </div>

    <div id="bg-resumen" style="margin-bottom:16px"></div>
    <div class="table-wrap" id="bg-tabla"></div>`
}

window.generarBalanceGeneral = async () => {
  const fecha    = document.getElementById('bg-fecha').value
  const inicio   = document.getElementById('bg-inicio').value
  const centroId = document.getElementById('bg-centro').value
  const libro    = document.getElementById('bg-libro').value
  const detalle  = document.getElementById('bg-detalle').checked

  if (!fecha || !inicio) { window.toast?.('Indicá la fecha de corte y el inicio del ejercicio', 'error'); return }
  if (inicio > fecha)    { window.toast?.('El inicio del ejercicio no puede ser posterior al corte', 'error'); return }

  _logVer('Balance General', `al ${fecha} · ejercicio desde ${inicio} · ${_logCentro(centroId)} · ${_logLibro(libro)}`)
  const btn = document.getElementById('btn-bg')
  btn.disabled = true; btn.textContent = 'Consultando...'

  // Día anterior al inicio del ejercicio, para separar el resultado acumulado
  const dPrev = new Date(inicio + 'T00:00:00')
  dPrev.setDate(dPrev.getDate() - 1)
  const fechaPrev = dPrev.toLocaleDateString('en-CA')

  let filasCorte, filasPrev
  try {
    const [rCorte, rPrev] = await Promise.all([
      getSb().rpc('saldos_por_cuenta', { p_fecha_corte: fecha,      p_libro: libro }),
      getSb().rpc('saldos_por_cuenta', { p_fecha_corte: fechaPrev,  p_libro: libro }),
    ])
    if (rCorte.error) throw rCorte.error
    if (rPrev.error)  throw rPrev.error
    filasCorte = rCorte.data || []
    filasPrev  = rPrev.data  || []
  } catch (e) {
    window.toast?.('Error: ' + e.message, 'error')
    btn.disabled = false; btn.textContent = 'Consultar →'
    return
  }

  const { porCuenta, netoPrivado } = _bgAgrupar(filasCorte, centroId)
  const { porCuenta: porCuentaPrev } = _bgAgrupar(filasPrev, centroId)

  // Resultado: el neto de las cuentas 4+ es deudor, así que se invierte.
  const resultadoTotal     = -_bgResultado(porCuenta)
  const resultadoAcumulado = -_bgResultado(porCuentaPrev)
  const resultadoEjercicio = Math.round((resultadoTotal - resultadoAcumulado) * 100) / 100

  const r2 = (n) => Math.round(n * 100) / 100
  const oculta = (cod) => window.esCuentaSensible?.(cod) && !window.puedeVerSensibles?.()

  // Secciones: el activo se presenta en saldo deudor; pasivo y patrimonio en acreedor.
  const armar = (digito) => Object.values(porCuenta)
    .filter(c => String(c.codigo).startsWith(digito))
    .map(c => ({
      codigo: c.codigo,
      nombre: getCatalogo().find(x => x.codigo === c.codigo)?.nombre || c.nombre || c.codigo,
      saldo: r2(digito === '1' ? c.neto : -c.neto),
      _sensible: oculta(c.codigo),
    }))
    .filter(c => Math.abs(c.saldo) >= 0.005)
    .sort((a, b) => String(a.codigo).localeCompare(String(b.codigo)))

  const activo     = armar('1')
  const pasivo     = armar('2')
  const patrimonio = armar('3')

  // Los centros privados consolidados entran como una sola línea del activo,
  // que es donde su neto deudor pertenece sin revelar la cuenta.
  if (Math.abs(netoPrivado) >= 0.005) {
    activo.push({ codigo: '🔒', nombre: 'Centros privados (consolidado)', saldo: r2(netoPrivado), _privado: true })
  }

  patrimonio.push({ codigo: '—', nombre: 'Resultados acumulados de ejercicios anteriores', saldo: r2(resultadoAcumulado), _calc: true })
  patrimonio.push({ codigo: '—', nombre: `Resultado del ejercicio (${inicio} al ${fecha})`,   saldo: resultadoEjercicio,  _calc: true })

  const sum = (arr) => r2(arr.reduce((s, c) => s + (c._sensible ? 0 : c.saldo), 0))
  const totActivo     = sum(activo)
  const totPasivo     = sum(pasivo)
  const totPatrimonio = sum(patrimonio)
  const descuadre     = r2(totActivo - totPasivo - totPatrimonio)

  bgData = { fecha, inicio, activo, pasivo, patrimonio, totActivo, totPasivo, totPatrimonio, descuadre }

  const cuadra = Math.abs(descuadre) < 0.005
  document.getElementById('bg-resumen').innerHTML = `
    <div style="padding:16px;border-radius:var(--radius);background:var(--bg3);border-left:3px solid ${cuadra ? 'var(--gold)' : 'var(--red)'}">
      <div style="font-size:16px;font-weight:600;margin-bottom:6px">Balance general al ${fecha}</div>
      <div style="font-size:13px;color:var(--text3);margin-bottom:12px">Ejercicio desde ${inicio} · solo partidas aprobadas</div>
      <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:12px">
        <div class="stat-card"><div class="stat-num" style="font-size:16px;color:var(--green)">L. ${fmtL(totActivo)}</div><div class="stat-label">Activo</div></div>
        <div class="stat-card"><div class="stat-num" style="font-size:16px;color:var(--red)">L. ${fmtL(totPasivo)}</div><div class="stat-label">Pasivo</div></div>
        <div class="stat-card"><div class="stat-num" style="font-size:16px;color:var(--gold)">L. ${fmtL(totPatrimonio)}</div><div class="stat-label">Patrimonio</div></div>
        <div class="stat-card"><div class="stat-num" style="font-size:16px;color:${cuadra ? 'var(--green)' : 'var(--red)'}">${cuadra ? 'Cuadra ✓' : 'L. ' + fmtL(descuadre)}</div><div class="stat-label">${cuadra ? 'Activo = Pasivo + Patrimonio' : 'DESCUADRE'}</div></div>
      </div>
    </div>`

  const filaSeccion = (titulo, total) => `
    <tr style="background:var(--bg3);font-weight:600">
      <td colspan="2" style="color:var(--gold)">${titulo}</td>
      <td style="text-align:right;font-family:var(--mono);color:var(--gold)">L. ${fmtL(total)}</td>
    </tr>`

  const filasCuentas = (arr) => !detalle ? '' : arr.map(c => {
    const val = c._sensible ? '🔒' : fmtL(c.saldo)
    const estilo = c._privado ? ' style="background:rgba(239,68,68,0.04);border-left:3px solid var(--red)"'
                 : c._calc    ? ' style="font-style:italic"' : ''
    return `<tr${estilo}>
      <td style="font-family:var(--mono);color:var(--text3);font-size:12px;padding-left:18px">${c.codigo}</td>
      <td>${c.nombre}${c._sensible ? ' <span style="font-size:10px;color:var(--text3)">(restringido)</span>' : ''}</td>
      <td style="text-align:right;font-family:var(--mono);color:${c.saldo < 0 ? 'var(--red)' : 'var(--text)'}">${val}</td>
    </tr>`
  }).join('')

  document.getElementById('bg-tabla').innerHTML = `
    <table>
      <thead><tr><th style="width:130px">Código</th><th>Cuenta</th><th style="text-align:right;width:180px">Saldo</th></tr></thead>
      <tbody>
        ${filaSeccion('ACTIVO', totActivo)}
        ${filasCuentas(activo)}
        ${filaSeccion('PASIVO', totPasivo)}
        ${filasCuentas(pasivo)}
        ${filaSeccion('PATRIMONIO', totPatrimonio)}
        ${filasCuentas(patrimonio)}
      </tbody>
      <tfoot>
        <tr style="background:var(--bg3);font-weight:600">
          <td colspan="2" style="text-align:right">PASIVO + PATRIMONIO</td>
          <td style="text-align:right;font-family:var(--mono)">L. ${fmtL(r2(totPasivo + totPatrimonio))}</td>
        </tr>
        <tr style="background:var(--bg3);font-weight:600">
          <td colspan="2" style="text-align:right">TOTAL ACTIVO</td>
          <td style="text-align:right;font-family:var(--mono);color:${cuadra ? 'var(--green)' : 'var(--red)'}">L. ${fmtL(totActivo)}</td>
        </tr>
      </tfoot>
    </table>`

  document.getElementById('btn-bg-xlsx').style.display = ''
  btn.disabled = false; btn.textContent = 'Consultar →'
}

window.exportarBalanceGeneralXLSX = () => {
  if (!bgData) return
  const { fecha, inicio, activo, pasivo, patrimonio, totActivo, totPasivo, totPatrimonio, descuadre } = bgData
  const bloque = (titulo, arr, total) => [
    [titulo], ...arr.map(c => [c.codigo, c.nombre, c._sensible ? 'restringido' : c.saldo]), ['', `TOTAL ${titulo}`, total], []
  ]
  const rows = [
    ['BALANCE GENERAL — CONTAMAX'],
    [`Al ${fecha} · ejercicio desde ${inicio} · solo partidas aprobadas`],
    [],
    ['Código', 'Cuenta', 'Saldo'],
    ...bloque('ACTIVO', activo, totActivo),
    ...bloque('PASIVO', pasivo, totPasivo),
    ...bloque('PATRIMONIO', patrimonio, totPatrimonio),
    ['', 'PASIVO + PATRIMONIO', Math.round((totPasivo + totPatrimonio) * 100) / 100],
    ['', 'DESCUADRE', descuadre],
  ]
  const ws = window.XLSX.utils.aoa_to_sheet(rows)
  ws['!cols'] = [{ wch: 16 }, { wch: 52 }, { wch: 18 }]
  const wb = window.XLSX.utils.book_new()
  window.XLSX.utils.book_append_sheet(wb, ws, 'Balance general')
  window.XLSX.writeFile(wb, `Balance_General_${fecha}.xlsx`)
  _logBajar('Balance General (Excel)', `al ${fecha} · ejercicio desde ${inicio}`)
  window.toast?.('Excel exportado ✓', 'success')
}