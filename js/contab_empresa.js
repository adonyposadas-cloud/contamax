// ══════════════════════════════════════════════════════════════
// CONTABILIDAD POR EMPRESA · Libro diario, Mayor, Balance de comprobación,
// Estado de resultados y Balance general
//
// La misma pantalla sirve a dos públicos:
//   · el usuario de CONSULTA (externo): ve solo su empresa, fija;
//   · super_admin / contador: eligen la empresa y ven exactamente lo que
//     vería ese usuario, para revisar antes de dar un acceso.
//
// Los datos vienen ya armados de la base (rpc contab_empresa_partidas y
// contab_empresa_saldos):
// las líneas propias completas y las de cada otra empresa resumidas en una
// sola línea "Cuenta <empresa>". Esta pantalla no resume ni esconde nada por
// su cuenta: lo que no debe verse ni siquiera llega al navegador.
// ══════════════════════════════════════════════════════════════
(function () {
  const sb = () => window._sb
  const perfil = () => (window._currentProfile?.() || {})
  const esConsulta = () => perfil().rol === 'consulta'

  const esc = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
  const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100
  const fmt = (n) => (Number(n) || 0).toLocaleString('es-HN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  const hoyStr = () => new Date().toLocaleDateString('en-CA')
  const iniMesStr = () => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), 1).toLocaleDateString('en-CA') }
  const fFecha = (iso) => { const [y, m, d] = String(iso || '').split('-'); return d ? `${d}/${m}/${y}` : '' }

  let datos = []          // partidas cargadas: { partida_id, numero_partida, fecha_partida, numero_documento, descripcion, total, lineas[] }
  let filtradas = []
  let mostrar = 100
  const abiertas = new Set()
  let empresaNombre = ''
  let tab = 'libro'       // libro | mayor | comprobacion | resultados | balance
  let cargadoKey = ''     // empresa|desde|hasta de "datos"
  let saldos = null, saldosKey = ''
  let mayorCuenta = ''
  let reporte = null      // { hoja, head, filas } del reporte en pantalla, para el Excel

  const TABS = [
    ['libro', 'Libro diario'], ['mayor', 'Mayor'], ['comprobacion', 'Balance de comprobación'],
    ['resultados', 'Estado de resultados'], ['balance', 'Balance general']]

  function ensureView() {
    let v = document.getElementById('view-contab-empresa')
    if (v) return v
    const any = document.querySelector('.view')
    if (!any || !any.parentNode) return null
    v = document.createElement('div')
    v.className = 'view'; v.id = 'view-contab-empresa'
    any.parentNode.appendChild(v)
    return v
  }

  // Empresas = centros que no reportan dentro de otro. La por defecto va primero.
  // Las contabilidades personales (centros privados) solo las ve el Super Admin
  // real; la base también lo exige (contab_empresa_libro).
  function empresas() {
    const esSuper = (perfil()._rolReal || perfil().rol) === 'super_admin'
    const todos = (window._todosLosCentros?.() || []).filter(c => !c.empresa_id && (esSuper || !c.privado))
    return todos.sort((a, b) => (b.es_empresa_defecto ? 1 : 0) - (a.es_empresa_defecto ? 1 : 0) || String(a.nombre).localeCompare(b.nombre))
  }

  window.initContabEmpresa = function () {
    const view = ensureView()
    if (!view) return
    if (!view.classList.contains('active')) {
      document.querySelectorAll('.view').forEach(x => x.classList.remove('active'))
      view.classList.add('active')
    }
    if (view.dataset.listo) return   // ya armada: conserva filtros y resultados al volver
    view.dataset.listo = '1'

    const selEmpresa = esConsulta()
      ? `<div class="fld"><label>Empresa</label><div style="padding:9px 2px;font-weight:600">${esc(perfil().empresa || '—')}</div></div>`
      : `<div class="fld" style="min-width:220px"><label>Empresa</label>
           <select id="ce-empresa">${empresas().map(c => `<option value="${c.id}">${esc(c.nombre)}${c.es_empresa_defecto ? ' (por defecto)' : ''}</option>`).join('')}</select></div>`

    view.innerHTML = `
      <div class="page-header">
        <div>
          <div class="page-title">Contabilidad${esConsulta() ? ' · ' + esc(perfil().empresa || '') : ' por empresa'}</div>
          <div class="page-sub">${esConsulta()
            ? 'Partidas aprobadas. Los movimientos con otras empresas se muestran resumidos en una sola línea por empresa.'
            : 'Así ve la contabilidad un usuario de consulta de la empresa elegida: sus líneas completas y las de otras empresas resumidas.'}</div>
        </div>
      </div>
      <div class="caja-tabs" id="ce-tabs">${TABS.map(([k, t]) =>
        `<button class="caja-tab${k === tab ? ' active' : ''}" data-tab="${k}" onclick="window._ceTab('${k}')">${t}</button>`).join('')}</div>
      <div class="form-card" style="margin-bottom:14px">
        <div style="display:flex;gap:14px;align-items:end;flex-wrap:wrap">
          ${selEmpresa}
          <div class="fld" id="ce-desde-fld"><label>Desde</label><input type="date" id="ce-desde" value="${iniMesStr()}"></div>
          <div class="fld"><label>Hasta</label><input type="date" id="ce-hasta" value="${hoyStr()}"></div>
          <button class="btn btn-gold" id="ce-btn" onclick="window._ceConsultar()">Consultar</button>
          <button class="btn btn-ghost" id="ce-xlsx" onclick="window._ceExcel()" disabled>Exportar Excel</button>
        </div>
        <div id="ce-mayor-fld" style="display:none;margin-top:12px">
          <select id="ce-cuenta" onchange="window._ceMayorCuenta(this.value)" style="max-width:520px;width:100%"></select>
        </div>
        <div id="ce-buscar-fld" style="display:flex;gap:10px;align-items:center;margin-top:12px">
          <input id="ce-buscar" placeholder="Buscar descripción, N° de partida, documento o cuenta…" autocomplete="off"
                 oninput="window._ceFiltrar()" style="flex:1;max-width:520px">
          <span id="ce-info" style="font-size:12px;color:var(--text3)"></span>
        </div>
      </div>
      <div id="ce-resultado"><div style="text-align:center;padding:24px;color:var(--text3)">Elegí el período y tocá Consultar.</div></div>`
    ajustarFiltros()
  }

  // Qué filtros aplican a cada pestaña.
  function ajustarFiltros() {
    const g = (id) => document.getElementById(id)
    if (!g('ce-tabs')) return
    g('ce-tabs').querySelectorAll('.caja-tab').forEach(b => b.classList.toggle('active', b.dataset.tab === tab))
    g('ce-buscar-fld').style.display = tab === 'libro' ? 'flex' : 'none'
    g('ce-mayor-fld').style.display = tab === 'mayor' ? 'block' : 'none'
    // El Balance general es a una fecha: "Desde" no aplica.
    g('ce-desde-fld').style.display = tab === 'balance' ? 'none' : ''
  }

  window._ceTab = function (k) {
    tab = k
    ajustarFiltros()
    const key = claveActual()
    // Si ya hay datos del mismo período, se muestran sin volver a consultar.
    // (El balance puede usar los saldos de cualquier período con el mismo "Hasta":
    // antes + período = todo hasta esa fecha.)
    const okLibro = cargadoKey === key, okSaldos = saldosKey === key
    if (key && ((k === 'libro' && okLibro) || (k === 'mayor' && okLibro && okSaldos) ||
                (['comprobacion', 'resultados', 'balance'].includes(k) && okSaldos))) { pintar(); return }
    reporte = null
    document.getElementById('ce-xlsx').disabled = true
    document.getElementById('ce-resultado').innerHTML = '<div style="text-align:center;padding:24px;color:var(--text3)">Tocá Consultar.</div>'
  }

  function args() {
    const desde = document.getElementById('ce-desde').value
    const hasta = document.getElementById('ce-hasta').value
    const sel = document.getElementById('ce-empresa')
    // Al usuario de consulta la base le fija su empresa diga lo que diga el
    // parámetro; se manda null igual para no aparentar que puede elegir.
    const p_empresa = esConsulta() ? null : (sel?.value || null)
    return { p_empresa, p_desde: desde, p_hasta: hasta }
  }
  function claveActual() {
    const a = args()
    return a.p_desde && a.p_hasta ? `${a.p_empresa}|${a.p_desde}|${a.p_hasta}` : ''
  }

  // Trae todas las partidas del período, de a 1,000 (límite de la API).
  async function traerTodo(args) {
    const out = [], size = 1000
    for (let from = 0; ; from += size) {
      const { data, error } = await sb().rpc('contab_empresa_partidas', args).range(from, from + size - 1)
      if (error) throw new Error(error.message)
      out.push(...(data || []))
      if (!data || data.length < size) break
    }
    return out
  }

  async function traerSaldos(a) {
    const out = [], size = 1000
    for (let from = 0; ; from += size) {
      const { data, error } = await sb().rpc('contab_empresa_saldos', a).range(from, from + size - 1)
      if (error) throw new Error(error.message)
      out.push(...(data || []))
      if (!data || data.length < size) break
    }
    return out
  }

  window._ceConsultar = async function () {
    const a = args()
    if (tab === 'balance') a.p_desde = a.p_hasta   // a una fecha: "Desde" no aplica
    if (!a.p_desde || !a.p_hasta) { window.toast?.('Elegí las fechas', 'error'); return }
    if (a.p_desde > a.p_hasta) { window.toast?.('"Desde" es posterior a "Hasta"', 'error'); return }
    const sel = document.getElementById('ce-empresa')
    empresaNombre = esConsulta() ? (perfil().empresa || '') : (sel?.selectedOptions?.[0]?.textContent || '').replace(/ \(por defecto\)$/, '')
    const key = claveActual()

    const btn = document.getElementById('ce-btn')
    btn.disabled = true; btn.textContent = 'Cargando…'
    document.getElementById('ce-resultado').innerHTML = '<div style="text-align:center;padding:24px"><div class="spinner"></div></div>'
    try {
      if (tab === 'libro' || tab === 'mayor') {
        datos = await traerTodo(a)
        cargadoKey = key
        abiertas.clear(); mostrar = 100
      }
      if (tab !== 'libro') {
        saldos = await traerSaldos(a)
        // Los del balance vienen con desde = hasta: no sirven para un reporte de período.
        saldosKey = tab === 'balance' ? '' : key
      }
      pintar()
    } catch (e) {
      document.getElementById('ce-resultado').innerHTML = `<div style="text-align:center;padding:24px;color:var(--red)">Error: ${esc(e.message)}</div>`
    } finally {
      btn.disabled = false; btn.textContent = 'Consultar'
    }
  }

  function pintar() {
    if (tab === 'libro') { document.getElementById('ce-xlsx').disabled = !datos.length; window._ceFiltrar(); return }
    if (tab === 'mayor') return pintarMayor(true)
    if (tab === 'comprobacion') return pintarComprobacion()
    if (tab === 'resultados') return pintarResultados()
    if (tab === 'balance') return pintarBalance()
  }

  window._ceFiltrar = function () {
    const q = (document.getElementById('ce-buscar')?.value || '').trim().toLowerCase()
    filtradas = !q ? datos : datos.filter(p =>
      String(p.numero_partida).includes(q) ||
      String(p.descripcion || '').toLowerCase().includes(q) ||
      String(p.numero_documento || '').toLowerCase().includes(q) ||
      (p.lineas || []).some(l => String(l.cuenta_codigo || '').includes(q) || String(l.cuenta_nombre || '').toLowerCase().includes(q)))
    mostrar = 100
    render()
  }

  window._ceToggle = function (id) {
    abiertas.has(id) ? abiertas.delete(id) : abiertas.add(id)
    render()
  }
  window._ceMas = function () { mostrar += 200; render() }

  function filaLineas(p) {
    const ls = p.lineas || []
    return `<tr><td colspan="5" style="padding:0 0 10px 0;background:var(--bg3)">
      <table style="width:100%;font-size:12.5px">
        <thead><tr><th style="width:120px">Cuenta</th><th>Nombre</th><th>Detalle</th><th style="text-align:right;width:130px">Debe</th><th style="text-align:right;width:130px">Haber</th></tr></thead>
        <tbody>${ls.map(l => `<tr${l.resumen ? ' style="font-style:italic;color:var(--text2)"' : ''}>
          <td style="font-family:var(--mono)">${esc(l.cuenta_codigo || '—')}</td>
          <td>${esc(l.cuenta_nombre || '')}${l.resumen ? ' <span class="badge badge-blue" style="font-size:10px;font-style:normal" title="Movimientos con otra empresa, resumidos en una sola línea">resumen</span>' : ''}</td>
          <td style="color:var(--text3)">${esc(l.descripcion || '')}</td>
          <td style="text-align:right;font-family:var(--mono)">${l.tipo === 'debito' ? fmt(l.monto) : ''}</td>
          <td style="text-align:right;font-family:var(--mono)">${l.tipo === 'credito' ? fmt(l.monto) : ''}</td>
        </tr>`).join('')}</tbody>
      </table></td></tr>`
  }

  function render() {
    const cont = document.getElementById('ce-resultado')
    if (!cont) return
    const total = r2(filtradas.reduce((s, p) => s + Number(p.total || 0), 0))
    document.getElementById('ce-info').textContent = datos.length
      ? `${filtradas.length.toLocaleString('es-HN')} de ${datos.length.toLocaleString('es-HN')} partida(s) · Total L. ${fmt(total)}`
      : ''
    if (!datos.length) {
      cont.innerHTML = '<div style="text-align:center;padding:24px;color:var(--text3)">No hay partidas aprobadas de esta empresa en el período.</div>'
      return
    }
    const vis = filtradas.slice(0, mostrar)
    cont.innerHTML = `
      <div class="table-wrap">
        <table style="width:100%">
          <thead><tr><th style="width:80px">N°</th><th style="width:100px">Fecha</th><th style="width:170px">N° documento</th><th>Descripción</th><th style="text-align:right;width:140px">Total</th></tr></thead>
          <tbody>${vis.map(p => `
            <tr style="cursor:pointer" onclick="window._ceToggle('${p.partida_id}')">
              <td style="color:var(--gold);font-weight:600;white-space:nowrap">${abiertas.has(p.partida_id) ? '▾' : '▸'} ${p.numero_partida}</td>
              <td>${fFecha(p.fecha_partida)}</td>
              <td style="font-size:12px;color:var(--text3)">${esc(p.numero_documento || '—')}</td>
              <td>${esc(p.descripcion || '')}</td>
              <td style="text-align:right;font-family:var(--mono)">L. ${fmt(p.total)}</td>
            </tr>${abiertas.has(p.partida_id) ? filaLineas(p) : ''}`).join('')}
          </tbody>
        </table>
      </div>
      ${filtradas.length > mostrar ? `<div style="text-align:center;margin-top:12px"><button class="btn btn-ghost" onclick="window._ceMas()">Mostrar más (${(filtradas.length - mostrar).toLocaleString('es-HN')} restantes)</button></div>` : ''}`
  }

  // Excel: una fila por línea, con la partida repetida, para poder filtrar y
  // sumar en Excel. Exporta lo filtrado (si hay búsqueda), no solo lo visible.
  window._ceExcel = function () {
    const XL = window.XLSX
    if (!XL) { window.toast?.('No se pudo cargar el generador de Excel', 'error'); return }
    if (tab !== 'libro') return excelReporte(XL)
    const desde = document.getElementById('ce-desde').value
    const hasta = document.getElementById('ce-hasta').value
    const filas = []
    for (const p of filtradas) for (const l of (p.lineas || [])) {
      filas.push({
        'N° partida': p.numero_partida,
        Fecha: fFecha(p.fecha_partida),
        'N° documento': p.numero_documento || '',
        Descripción: p.descripcion || '',
        Cuenta: l.cuenta_codigo || '',
        'Nombre de la cuenta': l.cuenta_nombre || '',
        Detalle: l.descripcion || '',
        Debe: l.tipo === 'debito' ? r2(l.monto) : 0,
        Haber: l.tipo === 'credito' ? r2(l.monto) : 0,
        Resumen: l.resumen ? 'Sí' : ''
      })
    }
    const ws = XL.utils.json_to_sheet(filas)
    ws['!cols'] = [10, 11, 22, 50, 14, 40, 36, 14, 14, 9].map(w => ({ wch: w }))
    ws['!autofilter'] = { ref: ws['!ref'] }
    const wb = XL.utils.book_new()
    XL.utils.book_append_sheet(wb, ws, 'Libro diario')
    const limpio = String(empresaNombre || 'empresa').replace(/[^\w-]+/g, '_')
    XL.writeFile(wb, `Libro_diario_${limpio}_${desde}_al_${hasta}.xlsx`)
  }

  // ══════════════════════════════════════════════════════════════
  // REPORTES (Mayor, Comprobación, Resultados, Balance)
  // Todo sale de contab_empresa_saldos: una fila por cuenta con lo de antes del
  // período (ant_*) y lo del período. Las cuentas resumidas ("Cuenta Yonker")
  // vienen con tipo_cuenta = 'otras_empresas'.
  // ══════════════════════════════════════════════════════════════
  const ORDEN_TIPO = { activo: 1, pasivo: 2, capital: 3, ingreso: 4, costo: 5, gasto: 6, otras_empresas: 7, sin_tipo: 8 }
  const N = (x) => Number(x) || 0
  const claveCta = (c) => c.cuenta_codigo || ('N:' + c.cuenta_nombre)
  const natSigno = (c) => c.naturaleza === 'acreedora' ? -1 : 1
  const ordenar = (a, b) => (ORDEN_TIPO[a.tipo_cuenta] || 9) - (ORDEN_TIPO[b.tipo_cuenta] || 9) ||
    String(a.cuenta_codigo || '~').localeCompare(String(b.cuenta_codigo || '~')) || String(a.cuenta_nombre).localeCompare(String(b.cuenta_nombre))
  const periodoTxt = () => {
    const d = document.getElementById('ce-desde').value, h = document.getElementById('ce-hasta').value
    return tab === 'balance' ? `Al ${fFecha(h)}` : `Del ${fFecha(d)} al ${fFecha(h)}`
  }

  // Tabla genérica: filas { k: 'h' (título de sección) | 'r' (cuenta) | 't' (subtotal) | 'g' (total grande), c: [...] }.
  // Las celdas numéricas se formatean; null queda en blanco. La misma estructura sirve al Excel.
  function tablaReporte(hoja, head, filas, numDesde, nota) {
    reporte = { hoja, head, filas }
    document.getElementById('ce-xlsx').disabled = !filas.length
    const cont = document.getElementById('ce-resultado')
    if (!filas.length) { cont.innerHTML = '<div style="text-align:center;padding:24px;color:var(--text3)">Sin movimientos en el período.</div>'; return }
    const td = (v, i, k) => {
      const num = i >= numDesde
      const st = num ? 'text-align:right;font-family:var(--mono);white-space:nowrap' : (i === 0 ? 'font-family:var(--mono);white-space:nowrap' : '')
      const val = v == null ? '' : (num ? fmt(v) : esc(v))
      return `<td style="${st}${k === 'g' ? ';font-weight:700' : ''}">${val}</td>`
    }
    cont.innerHTML = `
      ${nota ? `<div style="font-size:12px;color:var(--text3);margin-bottom:8px">${nota}</div>` : ''}
      <div class="table-wrap"><table style="width:100%">
        <thead><tr>${head.map((h, i) => `<th${i >= numDesde ? ' style="text-align:right"' : ''}>${esc(h)}</th>`).join('')}</tr></thead>
        <tbody>${filas.map(f => {
          if (f.k === 'h') return `<tr><td colspan="${head.length}" style="background:var(--bg3);color:var(--gold);font-weight:700;letter-spacing:.04em;text-transform:uppercase;font-size:11.5px">${esc(f.c[0])}</td></tr>`
          const st = f.k === 't' ? ' style="font-weight:600;border-top:1px solid var(--border2)"'
                   : f.k === 'g' ? ' style="background:var(--gold-soft)"'
                   : f.res ? ' style="font-style:italic;color:var(--text2)"' : ''
          return `<tr${st}>${f.c.map((v, i) => td(v, i, f.k)).join('')}</tr>`
        }).join('')}</tbody>
      </table></div>`
  }

  function excelReporte(XL) {
    if (!reporte) return
    const aoa = [[reporte.hoja], [empresaNombre, periodoTxt()], [], reporte.head]
    for (const f of reporte.filas) aoa.push(f.k === 'h' ? [String(f.c[0]).toUpperCase()] : f.c.map(v => v == null ? '' : (typeof v === 'number' ? r2(v) : v)))
    const ws = XL.utils.aoa_to_sheet(aoa)
    ws['!cols'] = reporte.head.map((h, i) => ({ wch: i === 0 ? 14 : i === 1 ? 46 : 16 }))
    const wb = XL.utils.book_new()
    XL.utils.book_append_sheet(wb, ws, reporte.hoja.slice(0, 31))
    const limpio = String(empresaNombre || 'empresa').replace(/[^\w-]+/g, '_')
    const h = document.getElementById('ce-hasta').value, d = document.getElementById('ce-desde').value
    XL.writeFile(wb, `${reporte.hoja.replace(/\s+/g, '_')}_${limpio}_${tab === 'balance' ? 'al_' + h : d + '_al_' + h}.xlsx`)
  }

  // ── Mayor ──
  window._ceMayorCuenta = function (k) { mayorCuenta = k; pintarMayor(false) }

  function pintarMayor(rehacerLista) {
    const cuentas = (saldos || []).filter(c => N(c.ant_debe) || N(c.ant_haber) || N(c.debe) || N(c.haber)).sort(ordenar)
    const sel = document.getElementById('ce-cuenta')
    if (!cuentas.length) { sel.innerHTML = ''; tablaReporte('Mayor', [], [], 0); return }
    if (!cuentas.some(c => claveCta(c) === mayorCuenta)) mayorCuenta = claveCta(cuentas.find(c => N(c.debe) || N(c.haber)) || cuentas[0])
    if (rehacerLista || !sel.options.length) {
      sel.innerHTML = cuentas.map(c => `<option value="${esc(claveCta(c))}">${esc((c.cuenta_codigo ? c.cuenta_codigo + ' · ' : '') + c.cuenta_nombre)}${(N(c.debe) || N(c.haber)) ? '' : ' (sin movimientos en el período)'}</option>`).join('')
    }
    sel.value = mayorCuenta
    const c = cuentas.find(x => claveCta(x) === mayorCuenta)
    const sg = natSigno(c)
    let saldo = sg * (N(c.ant_debe) - N(c.ant_haber))
    const filas = [{ k: 'r', c: ['', '', 'Saldo anterior', '', null, null, saldo] }]
    let td = 0, th = 0
    for (const p of datos) for (const l of (p.lineas || [])) {
      const k = l.cuenta_codigo || ('N:' + l.cuenta_nombre)
      if (k !== mayorCuenta) continue
      const d = l.tipo === 'debito' ? N(l.monto) : 0, h = l.tipo === 'credito' ? N(l.monto) : 0
      td += d; th += h
      saldo = r2(saldo + sg * (d - h))
      filas.push({ k: 'r', c: [fFecha(p.fecha_partida), String(p.numero_partida), p.descripcion || '', l.descripcion || '', d || null, h || null, saldo] })
    }
    filas.push({ k: 'g', c: ['', '', 'Totales del período y saldo final', '', td, th, saldo] })
    tablaReporte('Mayor ' + (c.cuenta_codigo || c.cuenta_nombre), ['Fecha', 'N° partida', 'Descripción', 'Detalle', 'Debe', 'Haber', 'Saldo'], filas, 4,
      `Saldo según la naturaleza de la cuenta (${c.naturaleza === 'acreedora' ? 'acreedora: haber − debe' : 'deudora: debe − haber'}).`)
  }

  // ── Balance de comprobación ──
  function pintarComprobacion() {
    const cs = (saldos || []).filter(c => N(c.ant_debe) || N(c.ant_haber) || N(c.debe) || N(c.haber)).sort(ordenar)
    const filas = []
    const tot = [0, 0, 0, 0, 0, 0]
    const nombresTipo = { activo: 'Activo', pasivo: 'Pasivo', capital: 'Capital', ingreso: 'Ingresos', costo: 'Costos', gasto: 'Gastos', otras_empresas: 'Cuentas con otras empresas', sin_tipo: 'Sin clasificar' }
    let tipoAnt = null
    for (const c of cs) {
      if (c.tipo_cuenta !== tipoAnt) { filas.push({ k: 'h', c: [nombresTipo[c.tipo_cuenta] || c.tipo_cuenta] }); tipoAnt = c.tipo_cuenta }
      const ant = r2(N(c.ant_debe) - N(c.ant_haber))
      const fin = r2(ant + N(c.debe) - N(c.haber))
      const v = [ant > 0 ? ant : 0, ant < 0 ? -ant : 0, N(c.debe), N(c.haber), fin > 0 ? fin : 0, fin < 0 ? -fin : 0]
      v.forEach((x, i) => tot[i] += x)
      filas.push({ k: 'r', res: c.tipo_cuenta === 'otras_empresas', c: [c.cuenta_codigo || '—', c.cuenta_nombre, ...v.map(x => x || null)] })
    }
    filas.push({ k: 'g', c: ['', 'TOTALES', ...tot.map(r2)] })
    const dif = r2(tot[4] - tot[5])
    tablaReporte('Balance de comprobación', ['Cuenta', 'Nombre', 'Saldo ant. deudor', 'Saldo ant. acreedor', 'Debe', 'Haber', 'Saldo deudor', 'Saldo acreedor'], filas, 2,
      Math.abs(dif) < 0.01 ? '✓ Cuadra: total deudor = total acreedor.' : `<span style="color:var(--red)">⚠ Diferencia de L. ${fmt(dif)} entre saldos deudores y acreedores.</span>`)
  }

  // ── Estado de resultados ── (solo movimientos del período)
  function pintarResultados() {
    const cs = (saldos || []).filter(c => ['ingreso', 'costo', 'gasto'].includes(c.tipo_cuenta) && (N(c.debe) || N(c.haber))).sort(ordenar)
    const filas = []
    const seccion = (tipo, titulo, signo) => {
      const xs = cs.filter(c => c.tipo_cuenta === tipo)
      let t = 0
      filas.push({ k: 'h', c: [titulo] })
      for (const c of xs) { const v = r2(signo * (N(c.debe) - N(c.haber))); t += v; filas.push({ k: 'r', c: [c.cuenta_codigo, c.cuenta_nombre, v] }) }
      filas.push({ k: 't', c: ['', 'Total ' + titulo.toLowerCase(), r2(t)] })
      return r2(t)
    }
    const ing = seccion('ingreso', 'Ingresos', -1)
    const cos = seccion('costo', 'Costos', 1)
    filas.push({ k: 'g', c: ['', 'UTILIDAD BRUTA', r2(ing - cos)] })
    const gas = seccion('gasto', 'Gastos', 1)
    const neta = r2(ing - cos - gas)
    filas.push({ k: 'g', c: ['', neta >= 0 ? 'UTILIDAD DEL PERÍODO' : 'PÉRDIDA DEL PERÍODO', neta] })
    tablaReporte('Estado de resultados', ['Cuenta', 'Nombre', 'Monto'], filas, 2,
      'Solo ingresos, costos y gastos de esta empresa (las líneas con centro de costo de otras empresas no entran).')
  }

  // ── Balance general ── (acumulado hasta "Hasta")
  function pintarBalance() {
    const cs = (saldos || []).map(c => ({ ...c, deb: r2(N(c.ant_debe) + N(c.debe) - N(c.ant_haber) - N(c.haber)) }))
      .filter(c => Math.abs(c.deb) >= 0.005).sort(ordenar)
    const filas = []
    const linea = (c, v) => filas.push({ k: 'r', res: c.tipo_cuenta === 'otras_empresas', c: [c.cuenta_codigo || '—', c.cuenta_nombre, v] })

    // ACTIVO
    filas.push({ k: 'h', c: ['Activo'] })
    let act = 0
    for (const c of cs.filter(c => c.tipo_cuenta === 'activo' || c.tipo_cuenta === 'sin_tipo')) { act += c.deb; linea(c, c.deb) }
    const porCobrar = cs.filter(c => c.tipo_cuenta === 'otras_empresas' && c.deb > 0)
    if (porCobrar.length) {
      filas.push({ k: 'r', c: ['', 'Cuentas por cobrar a otras empresas:', null] })
      for (const c of porCobrar) { act += c.deb; linea(c, c.deb) }
    }
    filas.push({ k: 'g', c: ['', 'TOTAL ACTIVO', r2(act)] })

    // PASIVO
    filas.push({ k: 'h', c: ['Pasivo'] })
    let pas = 0
    for (const c of cs.filter(c => c.tipo_cuenta === 'pasivo')) { pas += -c.deb; linea(c, -c.deb) }
    const porPagar = cs.filter(c => c.tipo_cuenta === 'otras_empresas' && c.deb < 0)
    if (porPagar.length) {
      filas.push({ k: 'r', c: ['', 'Cuentas por pagar a otras empresas:', null] })
      for (const c of porPagar) { pas += -c.deb; linea(c, -c.deb) }
    }
    filas.push({ k: 't', c: ['', 'Total pasivo', r2(pas)] })

    // CAPITAL (+ resultado acumulado)
    filas.push({ k: 'h', c: ['Capital'] })
    let cap = 0
    for (const c of cs.filter(c => c.tipo_cuenta === 'capital')) { cap += -c.deb; linea(c, -c.deb) }
    const resultado = r2(-cs.filter(c => ['ingreso', 'costo', 'gasto'].includes(c.tipo_cuenta)).reduce((s, c) => s + c.deb, 0))
    cap += resultado
    filas.push({ k: 'r', c: ['', 'Resultado acumulado (ingresos − costos − gastos)', resultado] })
    filas.push({ k: 't', c: ['', 'Total capital', r2(cap)] })
    filas.push({ k: 'g', c: ['', 'TOTAL PASIVO + CAPITAL', r2(pas + cap)] })

    const dif = r2(act - pas - cap)
    tablaReporte('Balance general', ['Cuenta', 'Nombre', 'Saldo'], filas, 2,
      (Math.abs(dif) < 0.01 ? '✓ Cuadra: activo = pasivo + capital.' : `<span style="color:var(--red)">⚠ Diferencia de L. ${fmt(dif)}.</span>`) +
      ' Toda la historia hasta la fecha. Los saldos con otras empresas son la suma de las líneas resumidas.')
  }
})()
