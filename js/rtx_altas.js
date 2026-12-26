// ── CONTAMAX · Revisión de Taxis · pestaña "Altas y bajas" ──
// Cuándo empezó a entregar cada unidad (alta) y cuándo dejó de entregar (baja),
// a partir de las entregas aprobadas de entregas_taxis.
//   · Alta: la fecha de su PRIMERA entrega aprobada.
//   · Baja: su ÚLTIMA entrega, si desde entonces lleva más de N días sin entregar.
//   · Del arranque: las que entregaron en los primeros días del sistema; ya
//     trabajaban antes de que se registrara en Contamax, no son altas reales.
// Marca para revisar: unidades que entregaron muy pocos días y ya no entregan (número mal escrito o carro
// prestado) y las de montos grandes por día (pagos de financiamiento, no cuota).
// Ve la pestaña el super_admin o quien tenga el permiso 'rtx-tab-dash'.
// Depende de: window._sb, window.XLSX, window.toast, window.rtxTab
;(function () {
'use strict'

const sb = () => window._sb
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
const fmt = (n) => (+n || 0).toLocaleString('es-HN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const hoy = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Tegucigalpa' })
const sumarDias = (f, n) => { const d = new Date(f + 'T12:00:00'); d.setDate(d.getDate() + n); return d.toLocaleDateString('en-CA') }
const diasEntre = (a, b) => Math.round((new Date(b + 'T12:00:00') - new Date(a + 'T12:00:00')) / 864e5)
const MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic']
const nomMes = (ym) => { const [y, m] = ym.split('-'); return `${MESES[+m - 1]} ${y}` }

const ARRANQUE_DIAS = 10      // los primeros días del sistema cuentan como "ya trabajaban"
const POCOS_DIAS = 3          // altas con tan pocos días de entrega se marcan para revisar
const MONTO_GRANDE_DIA = 1500 // promedio por día de entrega arriba de esto = pagos grandes

let unidades = null           // [{ unidad, primera, ultima, dias, total, primerCond, condActual }]
let inicioSistema = ''
let cargando = false
const st = { desde: '', hasta: '', bajaDias: 15, buscar: '', verArranque: false }

function puedeVer() {
  const p = window._currentProfile?.()
  return p?.rol === 'super_admin' || (Array.isArray(p?.permisos_modulos) && p.permisos_modulos.includes('rtx-tab-dash'))
}

// Crea el botón y el panel (una vez), junto a las demás pestañas
window.rtxAltasEnsureTab = () => {
  const barra = document.querySelector('.rtx-tabs')
  const paneRef = document.getElementById('rtx-pane-sol') || document.getElementById('rtx-pane-dash')
  if (!barra || !paneRef) return
  let btn = document.getElementById('rtx-tab-altas')
  if (!btn) {
    btn = document.createElement('button')
    btn.id = 'rtx-tab-altas'; btn.className = 'rtx-tab'
    btn.textContent = '📈 Altas y bajas'
    btn.onclick = () => window.rtxTab('altas')
    barra.appendChild(btn)
    const pane = document.createElement('div')
    pane.id = 'rtx-pane-altas'; pane.className = 'hidden'
    pane.innerHTML = '<div id="rtx-altas-root"></div>'
    paneRef.parentNode.appendChild(pane)
  }
  btn.classList.toggle('hidden', !puedeVer())
}

window.rtxAltasAbrir = () => {
  if (!st.desde) { const d = new Date(); d.setMonth(d.getMonth() - 6); st.desde = d.toLocaleDateString('en-CA') }
  if (!st.hasta) st.hasta = hoy()
  shell()
  if (unidades) pintar(); else cargar()
}

function shell() {
  const root = document.getElementById('rtx-altas-root')
  if (!root) return
  root.innerHTML = `
    <div class="card" style="padding:14px;margin-bottom:12px">
      <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:flex-end">
        <div class="fld"><label>Desde</label><input type="date" id="rtx-alt-desde" value="${st.desde}" onchange="rtxAltasSet('desde',this.value)"></div>
        <div class="fld"><label>Hasta</label><input type="date" id="rtx-alt-hasta" value="${st.hasta}" onchange="rtxAltasSet('hasta',this.value)"></div>
        <div class="fld"><label>Baja = sin entregar más de</label><select onchange="rtxAltasSet('bajaDias',this.value)">
          ${[7, 15, 30, 60].map(n => `<option value="${n}" ${st.bajaDias === n ? 'selected' : ''}>${n} días</option>`).join('')}</select></div>
        <div class="fld" style="flex:1;min-width:180px"><label>Buscar unidad o conductor</label>
          <input type="search" id="rtx-alt-buscar" value="${esc(st.buscar)}" placeholder="Ej: 5456 o RODRIGUEZ" oninput="rtxAltasSet('buscar',this.value)" autocomplete="off"></div>
        <label style="display:flex;gap:6px;align-items:center;font-size:13px;padding-bottom:8px"><input type="checkbox" ${st.verArranque ? 'checked' : ''} onchange="rtxAltasSet('verArranque',this.checked)"> Incluir las del arranque</label>
        <button class="btn btn-ghost" onclick="rtxAltasRecargar()">Actualizar</button>
        <button class="btn btn-ghost" onclick="rtxAltasExcel()">Excel</button>
      </div>
      <div id="rtx-alt-nota" style="font-size:12px;color:var(--text3);margin-top:8px"></div>
    </div>
    <div id="rtx-alt-res"><div style="padding:20px;color:var(--text3)">Cargando entregas…</div></div>`
}

window.rtxAltasSet = (k, v) => {
  if (k === 'bajaDias') v = parseInt(v, 10) || 15
  st[k] = v
  if (unidades) pintar()
}
window.rtxAltasRecargar = () => { unidades = null; shell(); cargar() }

async function cargar() {
  if (cargando) return
  cargando = true
  try {
    const filas = []
    for (let from = 0; ; from += 1000) {
      const { data, error } = await sb().from('entregas_taxis')
        .select('unidad, fecha_deposito, monto, nombre_conductor')
        .eq('estado', 'Aprobada').order('fecha_deposito').order('id').range(from, from + 999)
      if (error) throw error
      filas.push(...(data || []))
      if (!data || data.length < 1000) break
    }
    const por = {}
    for (const e of filas) {
      const u = String(e.unidad ?? '').trim()
      if (!u || !e.fecha_deposito) continue
      const x = por[u] || (por[u] = { unidad: u, primera: e.fecha_deposito, ultima: e.fecha_deposito, fechas: new Set(), total: 0, primerCond: e.nombre_conductor || '', condActual: '' })
      if (e.fecha_deposito < x.primera) { x.primera = e.fecha_deposito; x.primerCond = e.nombre_conductor || x.primerCond }
      if (e.fecha_deposito >= x.ultima) { x.ultima = e.fecha_deposito; if (e.nombre_conductor) x.condActual = e.nombre_conductor }
      x.fechas.add(e.fecha_deposito)
      x.total += parseFloat(e.monto) || 0
    }
    unidades = Object.values(por).map(x => ({ ...x, dias: x.fechas.size, condActual: x.condActual || x.primerCond }))
    unidades.forEach(x => delete x.fechas)
    inicioSistema = unidades.reduce((m, x) => (!m || x.primera < m ? x.primera : m), '')
    pintar()
  } catch (e) {
    const res = document.getElementById('rtx-alt-res')
    if (res) res.innerHTML = `<div style="padding:20px;color:var(--red)">Error: ${esc(e.message || e)}</div>`
  } finally { cargando = false }
}

// ── Cálculo con los filtros actuales ──
function calcular() {
  const h = hoy()
  const finArranque = sumarDias(inicioSistema, ARRANQUE_DIAS)
  const q = st.buscar.trim().toLowerCase()
  const coincide = (x) => !q || x.unidad.toLowerCase().includes(q) || `${x.primerCond} ${x.condActual}`.toLowerCase().includes(q)
  const conEstado = unidades.map(x => {
    const sinEntregar = diasEntre(x.ultima, h)
    const avisos = []
    // Pocos días Y ya no entrega: una unidad que recién empezó no es sospechosa
    if (x.dias <= POCOS_DIAS && sinEntregar > st.bajaDias) avisos.push(`solo ${x.dias} día(s) de entrega y ya no entrega: ¿número mal escrito o carro prestado?`)
    if (x.dias && x.total / x.dias > MONTO_GRANDE_DIA) avisos.push(`L. ${fmt(x.total / x.dias)} por día de entrega: parecen pagos grandes, no cuota diaria`)
    return { ...x, sinEntregar, baja: sinEntregar > st.bajaDias, arranque: x.primera < finArranque, avisos }
  })
  const enRango = (f) => f >= st.desde && f <= st.hasta
  const altas = conEstado.filter(x => enRango(x.primera) && (st.verArranque || !x.arranque) && coincide(x))
    .sort((a, b) => b.primera.localeCompare(a.primera) || a.unidad.localeCompare(b.unidad))
  const bajas = conEstado.filter(x => x.baja && enRango(x.ultima) && coincide(x))
    .sort((a, b) => b.ultima.localeCompare(a.ultima) || a.unidad.localeCompare(b.unidad))
  const meses = {}
  const mes = (f) => (meses[f.slice(0, 7)] ||= { altas: [], bajas: [] })
  altas.forEach(x => mes(x.primera).altas.push(x))
  bajas.forEach(x => mes(x.ultima).bajas.push(x))
  const activas = conEstado.filter(x => !x.baja).length
  return { altas, bajas, meses, activas, total: conEstado.length, finArranque, conEstado }
}

function chips(lista, color) {
  return lista.map(x => `<span title="${esc(x.condActual)}" style="display:inline-block;margin:2px 3px 2px 0;padding:1px 7px;border-radius:9px;font-size:11px;font-family:var(--mono);background:${color};${x.avisos?.length ? 'outline:1px solid var(--amber)' : ''}">${esc(x.unidad)}</span>`).join('')
}

function pintar() {
  const res = document.getElementById('rtx-alt-res')
  if (!res || !unidades) return
  const r = calcular()
  const nota = document.getElementById('rtx-alt-nota')
  if (nota) nota.innerHTML = `Las entregas empiezan el <b>${inicioSistema}</b>. Las unidades que entregaron antes del ${r.finArranque} son <b>del arranque</b> (ya trabajaban): no cuentan como altas salvo que marques la casilla. ⚠️ = revisar.`
  const filasMes = Object.keys(r.meses).sort().reverse().map(m => {
    const v = r.meses[m], neto = v.altas.length - v.bajas.length
    return `<tr><td style="white-space:nowrap;font-weight:600">${nomMes(m)}</td>
      <td style="text-align:center;color:var(--green)">${v.altas.length || ''}</td>
      <td style="text-align:center;color:var(--red)">${v.bajas.length || ''}</td>
      <td style="text-align:center;font-weight:600;color:${neto > 0 ? 'var(--green)' : neto < 0 ? 'var(--red)' : 'var(--text3)'}">${neto > 0 ? '+' : ''}${neto}</td>
      <td>${chips(v.altas, 'rgba(16,185,129,.15)')}${v.bajas.length ? `<div>${chips(v.bajas, 'rgba(239,68,68,.15)')}</div>` : ''}</td></tr>`
  }).join('')
  const aviso = (x) => x.avisos.length ? ` <span title="${esc(x.avisos.join(' · '))}" style="cursor:help">⚠️</span>` : ''
  res.innerHTML = `
    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;margin-bottom:12px">
      <div class="stat-card"><div class="stat-num" style="color:var(--green)">${r.altas.length}</div><div class="stat-label">Altas en el rango</div></div>
      <div class="stat-card"><div class="stat-num" style="color:var(--red)">${r.bajas.length}</div><div class="stat-label">Bajas en el rango</div></div>
      <div class="stat-card"><div class="stat-num">${r.activas}</div><div class="stat-label">Activas hoy (de ${r.total})</div></div>
    </div>
    <div class="card" style="padding:14px;margin-bottom:12px">
      <div style="font-weight:600;margin-bottom:8px">Por mes</div>
      ${filasMes ? `<div class="table-wrap"><table><thead><tr><th>Mes</th><th style="text-align:center">Altas</th><th style="text-align:center">Bajas</th><th style="text-align:center">Neto</th><th>Unidades (verde alta · rojo baja)</th></tr></thead><tbody>${filasMes}</tbody></table></div>`
        : '<div style="color:var(--text3)">Nada en este rango.</div>'}
    </div>
    <div class="card" style="padding:14px;margin-bottom:12px">
      <div style="font-weight:600;margin-bottom:8px;color:var(--green)">Altas — primera entrega en el rango (${r.altas.length})</div>
      <div class="table-wrap" style="max-height:480px;overflow-y:auto"><table>
        <thead><tr><th>Unidad</th><th>Primera entrega</th><th>Última</th><th style="text-align:right">Días</th><th style="text-align:right">Total L.</th><th>Primer conductor</th><th>Conductor actual</th><th>Estado</th></tr></thead>
        <tbody>${r.altas.map(x => `<tr>
          <td style="font-family:var(--mono);font-weight:600">${esc(x.unidad)}${aviso(x)}</td>
          <td style="white-space:nowrap">${x.primera}</td><td style="white-space:nowrap">${x.ultima}</td>
          <td style="text-align:right">${x.dias}</td><td style="text-align:right;font-family:var(--mono)">${fmt(x.total)}</td>
          <td style="font-size:12px">${esc(x.primerCond)}</td>
          <td style="font-size:12px">${x.condActual !== x.primerCond ? esc(x.condActual) : '<span style="color:var(--text3)">el mismo</span>'}</td>
          <td style="font-size:12px;white-space:nowrap">${x.baja ? `<span style="color:var(--red)">baja · ${x.sinEntregar} días</span>` : '<span style="color:var(--green)">activa</span>'}</td>
        </tr>`).join('') || '<tr><td colspan="8" style="color:var(--text3);padding:14px">Ninguna.</td></tr>'}</tbody></table></div>
    </div>
    <div class="card" style="padding:14px">
      <div style="font-weight:600;margin-bottom:8px;color:var(--red)">Bajas — última entrega en el rango y más de ${st.bajaDias} días sin entregar (${r.bajas.length})</div>
      <div class="table-wrap" style="max-height:480px;overflow-y:auto"><table>
        <thead><tr><th>Unidad</th><th>Última entrega</th><th style="text-align:right">Días sin entregar</th><th>Empezó</th><th style="text-align:right">Días entregó</th><th style="text-align:right">Total L.</th><th>Último conductor</th></tr></thead>
        <tbody>${r.bajas.map(x => `<tr>
          <td style="font-family:var(--mono);font-weight:600">${esc(x.unidad)}${aviso(x)}</td>
          <td style="white-space:nowrap">${x.ultima}</td><td style="text-align:right;color:var(--red)">${x.sinEntregar}</td>
          <td style="white-space:nowrap">${x.primera}${x.arranque ? ' <span style="font-size:11px;color:var(--text3)">(arranque)</span>' : ''}</td>
          <td style="text-align:right">${x.dias}</td><td style="text-align:right;font-family:var(--mono)">${fmt(x.total)}</td>
          <td style="font-size:12px">${esc(x.condActual)}</td>
        </tr>`).join('') || '<tr><td colspan="7" style="color:var(--text3);padding:14px">Ninguna.</td></tr>'}</tbody></table></div>
    </div>`
}

window.rtxAltasExcel = () => {
  if (!unidades) { window.toast?.('Todavía no carga', 'info'); return }
  if (!window.XLSX) { window.toast?.('No se pudo cargar el generador de Excel', 'error'); return }
  const r = calcular()
  const X = window.XLSX, wb = X.utils.book_new()
  const cab = [[`ALTAS Y BAJAS DE UNIDADES — ${st.desde} al ${st.hasta}`], [`Baja = más de ${st.bajaDias} días sin entregar · Inicio del sistema: ${inicioSistema}`], []]
  const hoja = (nombre, filas, cols) => { const ws = X.utils.aoa_to_sheet([...cab, ...filas]); ws['!cols'] = cols.map(w => ({ wch: w })); X.utils.book_append_sheet(wb, ws, nombre) }
  hoja('Por mes', [['Mes', 'Altas', 'Bajas', 'Neto', 'Unidades alta', 'Unidades baja'],
    ...Object.keys(r.meses).sort().reverse().map(m => { const v = r.meses[m]; return [nomMes(m), v.altas.length, v.bajas.length, v.altas.length - v.bajas.length, v.altas.map(x => x.unidad).join(', '), v.bajas.map(x => x.unidad).join(', ')] })],
    [10, 7, 7, 7, 60, 60])
  hoja('Altas', [['Unidad', 'Primera entrega', 'Última entrega', 'Días entregando', 'Total', 'Primer conductor', 'Conductor actual', 'Estado', 'Revisar'],
    ...r.altas.map(x => [x.unidad, x.primera, x.ultima, x.dias, Math.round(x.total * 100) / 100, x.primerCond, x.condActual, x.baja ? `baja (${x.sinEntregar} días)` : 'activa', x.avisos.join(' · ')])],
    [8, 13, 13, 9, 12, 32, 32, 16, 50])
  hoja('Bajas', [['Unidad', 'Última entrega', 'Días sin entregar', 'Primera entrega', 'Del arranque', 'Días entregó', 'Total', 'Último conductor', 'Revisar'],
    ...r.bajas.map(x => [x.unidad, x.ultima, x.sinEntregar, x.primera, x.arranque ? 'sí' : '', x.dias, Math.round(x.total * 100) / 100, x.condActual, x.avisos.join(' · ')])],
    [8, 13, 10, 13, 8, 9, 12, 32, 50])
  hoja('Todas', [['Unidad', 'Primera entrega', 'Última entrega', 'Días entregando', 'Total', 'Primer conductor', 'Conductor actual', 'Días sin entregar', 'Estado', 'Del arranque'],
    ...[...r.conEstado].sort((a, b) => b.primera.localeCompare(a.primera)).map(x => [x.unidad, x.primera, x.ultima, x.dias, Math.round(x.total * 100) / 100, x.primerCond, x.condActual, x.sinEntregar, x.baja ? 'baja' : 'activa', x.arranque ? 'sí' : ''])],
    [8, 13, 13, 9, 12, 32, 32, 10, 8, 8])
  const nom = `Altas_bajas_unidades_${st.desde}_${st.hasta}.xlsx`
  X.writeFile(wb, nom)
  window.logDescarga?.('Altas y bajas de unidades (Excel)', nom)
}
})()
