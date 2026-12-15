// ══════════════════════════════════════════════
// ── MÓDULO PAGO DE COMISIONES · js/comisiones_pago.js
// ── Monto por empleado (los de la planilla) → recibos para firmar + partida del pago.
// ── Las comisiones son salario: van a "BONIFICACIONES Y/O COMISIONES" de su sección
// ── (GO 610101-007 · GV 610102-007 · GA 610103-031), con centro de costo por zona,
// ── igual que la planilla. El borrador queda en este navegador hasta limpiarlo.
// ══════════════════════════════════════════════
;(function () {
"use strict";

const getSb = () => window._sb
const fmt = (v) => (v || 0).toLocaleString('es-HN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
const r2 = (x) => Math.round(x * 100) / 100
// Se paga en efectivo sin monedas: cada comisión se redondea al múltiplo de
// L. 5 más cercano (2,011.53 → 2,010 · 873.91 → 875).
const r5 = (x) => Math.round((+x || 0) / 5) * 5

const CAJA_GENERAL = '110102-001'
const BANCO = '110103-001'
const LS_KEY = 'contamax_comisiones_borrador'
const LS_NUM = 'contamax_comisiones_sig_num'

let comEmps = []
let borr = { desde: '', hasta: '', periodo: '', fecha: '', forma: 'Efectivo', montos: {}, conceptos: {} }

function cuentaComision(seccion) {
  const p = (seccion || '').trim().toUpperCase().split(/\s+/)[0]
  if (p === 'GV') return '610102-007'
  if (p === 'GA') return '610103-031'
  return '610101-007'
}
const zonaDe = (e) => e.planilla_confidencial
  ? (e.conf_centro === 'YONKER' ? 'Yonker' : 'Taller')
  : (/yonker/i.test(e.seccion || '') ? 'Yonker' : 'Taller')

function leerBorrador() {
  try { const b = JSON.parse(localStorage.getItem(LS_KEY) || 'null'); if (b) borr = { ...borr, ...b } } catch (_) {}
  for (const k of Object.keys(borr.montos || {})) { const v = r5(borr.montos[k]); if (v > 0) borr.montos[k] = v; else delete borr.montos[k] }
}
function guardarBorrador() {
  try { localStorage.setItem(LS_KEY, JSON.stringify(borr)) } catch (_) {}
}
function sigNumero() {
  try { return parseInt(localStorage.getItem(LS_NUM) || '1') || 1 } catch (_) { return 1 }
}

// Período por fechas: días sueltos (liquidación), quincena o mes
const iso = (d) => d.toLocaleDateString('en-CA')
function rangoDefecto() {   // la quincena anterior a hoy
  const h = new Date()
  if (h.getDate() <= 15) return [iso(new Date(h.getFullYear(), h.getMonth() - 1, 16)), iso(new Date(h.getFullYear(), h.getMonth(), 0))]
  return [iso(new Date(h.getFullYear(), h.getMonth(), 1)), iso(new Date(h.getFullYear(), h.getMonth(), 15))]
}
function textoPeriodo(desde, hasta) {
  if (!desde || !hasta) return ''
  const a = new Date(desde + 'T12:00'), b = new Date(hasta + 'T12:00')
  const mes = (d) => d.toLocaleDateString('es-HN', { month: 'long' })
  if (desde === hasta) return `${a.getDate()} de ${mes(a)} ${a.getFullYear()}`
  if (a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth()) return `${a.getDate()} al ${b.getDate()} de ${mes(b)} ${b.getFullYear()}`
  if (a.getFullYear() === b.getFullYear()) return `${a.getDate()} de ${mes(a)} al ${b.getDate()} de ${mes(b)} ${b.getFullYear()}`
  return `${a.getDate()} de ${mes(a)} ${a.getFullYear()} al ${b.getDate()} de ${mes(b)} ${b.getFullYear()}`
}
// Atajos: toman el mes de la fecha "desde"
window.comPagoRango = (tipo) => {
  const base = new Date((document.getElementById('com-desde').value || iso(new Date())) + 'T12:00')
  const y = base.getFullYear(), m = base.getMonth()
  const r = tipo === 'q1' ? [new Date(y, m, 1), new Date(y, m, 15)]
    : tipo === 'q2' ? [new Date(y, m, 16), new Date(y, m + 1, 0)]
    : [new Date(y, m, 1), new Date(y, m + 1, 0)]
  document.getElementById('com-desde').value = iso(r[0])
  document.getElementById('com-hasta').value = iso(r[1])
  document.getElementById('com-desde').dispatchEvent(new Event('change'))
}

window.loadComisionesPago = async () => {
  const root = document.getElementById('view-comisiones-pago')
  if (!root) return
  const rol = window._currentProfile?.()?.rol
  if (!['super_admin', 'contador'].includes(rol)) { root.innerHTML = '<div style="padding:24px;color:var(--red)">Sin permiso.</div>'; return }
  leerBorrador()
  if (!borr.desde || !borr.hasta) [borr.desde, borr.hasta] = rangoDefecto()
  borr.periodo = textoPeriodo(borr.desde, borr.hasta)
  if (!borr.fecha) borr.fecha = new Date().toLocaleDateString('en-CA')

  root.innerHTML = `
    <div class="page-header">
      <div>
        <div class="page-title">💰 Pago de comisiones</div>
        <div class="page-sub">Monto por empleado → recibos para firmar y partida del pago (cuenta Bonificaciones y/o Comisiones de su sección)</div>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <input type="file" id="com-xlsx" accept=".xlsx,.xls,.csv" style="display:none" onchange="comPagoExcel(this)">
        <button class="btn btn-ghost" onclick="document.getElementById('com-xlsx').click()" title="Llena los montos con la columna &quot;Total a pagar&quot; del reporte de comisiones"><svg class=ico aria-hidden=true><use href=#i-chart-bar></use></svg> Cargar Excel</button>
        <button class="btn btn-ghost" onclick="comHistToggle()"><svg class=ico aria-hidden=true><use href=#i-notebook></use></svg> Historial</button>
        <button class="btn btn-ghost" onclick="comPagoPartida()"><svg class=ico aria-hidden=true><use href=#i-notebook></use></svg> Armar partida</button>
        <button class="btn btn-gold" onclick="comPagoImprimir()"><svg class=ico aria-hidden=true><use href=#i-printer></use></svg> Imprimir recibos</button>
      </div>
    </div>
    <div class="form-card" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:10px;align-items:end">
      <div class="fld"><label>Período desde</label><input type="date" id="com-desde" value="${esc(borr.desde)}"></div>
      <div class="fld"><label>Período hasta</label><input type="date" id="com-hasta" value="${esc(borr.hasta)}"></div>
      <div class="fld"><label>Atajos (mes de "desde")</label><div style="display:flex;gap:4px">
        <button class="btn btn-ghost" style="padding:6px 8px;font-size:12px" onclick="comPagoRango('q1')">1ra Q</button>
        <button class="btn btn-ghost" style="padding:6px 8px;font-size:12px" onclick="comPagoRango('q2')">2da Q</button>
        <button class="btn btn-ghost" style="padding:6px 8px;font-size:12px" onclick="comPagoRango('mes')">Mes</button></div></div>
      <div class="fld"><label>Fecha de pago</label><input type="date" id="com-fecha" value="${esc(borr.fecha)}"></div>
      <div class="fld"><label>Forma de pago</label><select id="com-forma">
        ${['Efectivo', 'Transferencia', 'Cheque'].map(f => `<option ${borr.forma === f ? 'selected' : ''}>${f}</option>`).join('')}</select></div>
      <div class="fld"><label>Primer No. de recibo</label><input type="number" id="com-num" min="1" value="" placeholder="…" title="Sale del historial: el mayor número del año + 1"></div>
      <div class="fld"><label>Buscar empleado</label><input id="com-buscar" placeholder="Nombre o sección…"></div>
      <label style="display:flex;gap:6px;align-items:center;font-size:13px;padding-bottom:8px"><input type="checkbox" id="com-solo"> Solo con monto</label>
    </div>
    <div id="com-hist" style="display:none"></div>
    <div id="com-imp" style="display:none"></div>
    <div id="com-per-txt" style="font-size:13px;color:var(--gold);margin-top:8px">Período: ${esc(borr.periodo)}</div>
    <div class="table-wrap" style="margin-top:8px">
      <table>
        <thead><tr><th>Empleado</th><th>Sección</th><th>Cuenta</th><th style="text-align:right;width:150px">Comisión L.</th><th>Detalle (opcional)</th></tr></thead>
        <tbody id="com-tbody"><tr><td colspan="5" style="padding:20px;color:var(--text3)">Cargando empleados…</td></tr></tbody>
        <tfoot><tr><td colspan="3" style="text-align:right;font-weight:600" id="com-cuenta-n"></td>
          <td style="text-align:right;font-family:var(--mono);font-weight:700;color:var(--gold)" id="com-total">0.00</td>
          <td><button class="btn btn-ghost" style="font-size:12px;padding:3px 10px" onclick="comPagoLimpiar()">Limpiar montos</button></td></tr></tfoot>
      </table>
    </div>`

  const onCab = () => {
    borr.desde = document.getElementById('com-desde').value
    borr.hasta = document.getElementById('com-hasta').value
    if (borr.desde && borr.hasta && borr.hasta < borr.desde) {
      window.toast?.('La fecha "hasta" es anterior a "desde"', 'error')
    }
    borr.periodo = textoPeriodo(borr.desde, borr.hasta)
    const lbl = document.getElementById('com-per-txt'); if (lbl) lbl.textContent = borr.periodo ? 'Período: ' + borr.periodo : ''
    borr.fecha = document.getElementById('com-fecha').value
    borr.forma = document.getElementById('com-forma').value
    guardarBorrador()
  }
  refrescarNumero()
  document.getElementById('com-fecha').addEventListener('change', () => refrescarNumero())
  ;['com-desde', 'com-hasta', 'com-fecha', 'com-forma'].forEach(id => document.getElementById(id).addEventListener('change', onCab))
  document.getElementById('com-buscar').addEventListener('input', pintar)
  document.getElementById('com-solo').addEventListener('change', pintar)

  const { data, error } = await getSb().from('empleados').select('id, nombre, seccion, identidad, planilla_confidencial, conf_centro, es_socio')
    .eq('activo', true).order('seccion').order('nombre')
  if (error) { document.getElementById('com-tbody').innerHTML = `<tr><td colspan="5" style="color:var(--red)">${esc(error.message)}</td></tr>`; return }
  comEmps = (data || []).filter(e => !e.es_socio)
  pintar()
}

function pintar() {
  const tb = document.getElementById('com-tbody')
  if (!tb) return
  const q = (document.getElementById('com-buscar')?.value || '').trim().toLowerCase()
  const solo = document.getElementById('com-solo')?.checked
  // Los que tienen monto van primero y abajo el resto, para poder agregar a
  // cualquiera. "Solo con monto" esconde a los demás, pero si se busca un
  // nombre aparece aunque no tenga monto (así se le puede poner uno).
  const tiene = e => (borr.montos[e.id] || 0) > 0
  const lista = comEmps.filter(e => q ? `${e.nombre} ${e.seccion}`.toLowerCase().includes(q) : (!solo || tiene(e)))
    .sort((a, b) => tiene(b) - tiene(a))
  tb.innerHTML = lista.length ? lista.map(e => `<tr>
      <td><strong>${esc(e.nombre)}</strong>${e.planilla_confidencial ? ' <span style="color:var(--purple-fg,#a78bfa);font-size:11px">🔒 CONF</span>' : ''}</td>
      <td style="font-size:12px;color:var(--text2)">${esc(e.seccion || '')}</td>
      <td style="font-size:12px;font-family:var(--mono);color:var(--text3)">${cuentaComision(e.seccion)}</td>
      <td style="text-align:right"><input type="number" step="5" min="0" data-com="${e.id}" value="${borr.montos[e.id] || ''}" placeholder="0.00"
        style="width:130px;text-align:right;font-family:var(--mono)" onfocus="this.select()"></td>
      <td><input data-con="${e.id}" value="${esc(borr.conceptos[e.id] || '')}" placeholder="Ej: mano de obra órdenes 56300-56346" style="width:100%"></td>
    </tr>`).join('') : '<tr><td colspan="5" style="padding:16px;color:var(--text3)">Ningún empleado coincide.</td></tr>'
  tb.querySelectorAll('[data-com]').forEach(i => {
    i.addEventListener('input', () => {
      const v = r5(parseFloat(i.value) || 0)
      if (v > 0) borr.montos[i.dataset.com] = v; else delete borr.montos[i.dataset.com]
      guardarBorrador(); totales()
    })
    i.addEventListener('change', () => { i.value = borr.montos[i.dataset.com] || '' })
  })
  tb.querySelectorAll('[data-con]').forEach(i => i.addEventListener('input', () => {
    if (i.value.trim()) borr.conceptos[i.dataset.con] = i.value; else delete borr.conceptos[i.dataset.con]
    guardarBorrador()
  }))
  totales()
}

// ══════════════════════════════════════════════
// ── CARGAR EXCEL del reporte de comisiones
// ── Toma cada tabla que tenga "Nombre" y "Total a pagar" en la cabecera (en el
// ── reporte vienen dos: mecánicos y cotizador/jefes de pista). Los nombres son
// ── apodos ("PINKI", "DAGO"), así que cada fila se empareja con un empleado:
// ── solo si es claro, o lo elige el usuario. Lo elegido se recuerda en este
// ── navegador para el próximo mes.
// ══════════════════════════════════════════════
const LS_ALIAS = 'contamax_comisiones_alias'
let comImp = null   // { archivo, filas: [{ nombre, clave, total, emp }] }

const sinAcentos = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '')
const claveNom = (s) => sinAcentos(s).toUpperCase().replace(/[^A-Z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim()
// Los emparejamientos se guardan en la tabla comisiones_alias (sirven en
// cualquier PC) y también en este navegador, por si la tabla aún no existe.
function aliasLocal() { try { return JSON.parse(localStorage.getItem(LS_ALIAS) || '{}') || {} } catch (_) { return {} } }
async function leerAlias() {
  const a = aliasLocal()
  const { data, error } = await getSb().from('comisiones_alias').select('clave, empleado_id')
  if (!error) (data || []).forEach(r => { a[r.clave] = r.empleado_id || 'x' })
  return a
}
async function guardarAlias(cambios) {
  const a = { ...aliasLocal(), ...cambios }
  try { localStorage.setItem(LS_ALIAS, JSON.stringify(a)) } catch (_) {}
  // Se suben todos (no solo los de hoy): así los que quedaron guardados solo
  // en este navegador pasan a la tabla la primera vez que exista.
  const filas = Object.entries(a).map(([clave, v]) => ({ clave, empleado_id: v === 'x' ? null : v, updated_at: new Date().toISOString() }))
  if (!filas.length) return
  const { error } = await getSb().from('comisiones_alias').upsert(filas, { onConflict: 'clave' })
  if (error) window.toast?.('Los nombres se recordarán solo en este navegador (falta la tabla comisiones_alias): ' + error.message, 'info')
}

function numero(v) {
  if (typeof v === 'number') return v
  const s = String(v ?? '').replace(/[^\d.,-]/g, '').replace(/,/g, '')
  return parseFloat(s) || 0
}
// La celda trae la inicial del avatar pegada: "PPINKI" → "PINKI"
function limpiarNombre(v) {
  let s = String(v ?? '').replace(/^[^\p{L}]+/u, '').split(/\s{2,}|\n/)[0].trim()
  if (s.length > 2 && s[0].toUpperCase() === s[1].toUpperCase()) s = s.slice(1)
  return s
}

// Empleado al que claramente se refiere el apodo, o null si no es claro.
function adivinarEmpleado(nombre) {
  const t = claveNom(nombre).split(' ').filter(x => x.length >= 2)
  if (!t.length) return null
  const cands = comEmps.filter(e => {
    const et = claveNom(e.nombre).split(' ')
    return t.every(x => et.some(y => y.startsWith(x)))
  })
  if (cands.length === 1) return cands[0].id
  const exactos = cands.filter(e => claveNom(e.nombre).split(' ').includes(t[0]))
  return exactos.length === 1 ? exactos[0].id : null
}

function leerFilasExcel(wb) {
  const filas = []
  for (const hoja of wb.SheetNames) {
    const aoa = window.XLSX.utils.sheet_to_json(wb.Sheets[hoja], { header: 1, raw: true, defval: '' })
    let cNom = -1, cTot = -1
    for (const row of aoa) {
      const txt = row.map(c => claveNom(c))
      const iNom = txt.findIndex(c => c === 'NOMBRE'), iTot = txt.findIndex(c => c.startsWith('TOTAL A PAGAR'))
      if (iNom >= 0 && iTot >= 0) { cNom = iNom; cTot = iTot; continue }
      if (cNom < 0) continue
      if (/^\d+\s/.test(String(row[cNom] ?? '').replace(/^[^\p{L}\d]+/u, ''))) continue   // fila de totales ("13 mecánicos")
      const nombre = limpiarNombre(row[cNom])
      if (!nombre) continue
      filas.push({ nombre, clave: claveNom(nombre), total: r2(numero(row[cTot])) })
    }
  }
  return filas
}

window.comPagoExcel = async (inp) => {
  const f = inp.files?.[0]; inp.value = ''
  if (!f) return
  if (!window.XLSX) { window.toast?.('No se pudo cargar el lector de Excel', 'error'); return }
  if (!comEmps.length) { window.toast?.('Todavía no cargan los empleados', 'error'); return }
  let filas
  try { filas = leerFilasExcel(window.XLSX.read(await f.arrayBuffer(), { type: 'array' })) }
  catch (e) { window.toast?.('No se pudo leer el archivo: ' + e.message, 'error'); return }
  if (!filas.length) { window.toast?.('No encontré columnas "Nombre" y "Total a pagar" en el archivo', 'error'); return }
  const alias = await leerAlias()
  filas.forEach(r => {
    const a = alias[r.clave]
    if (a === 'x') { r.emp = ''; r.origen = 'guardado' }
    else if (a && comEmps.some(e => e.id === a)) { r.emp = a; r.origen = 'guardado' }
    else { r.emp = adivinarEmpleado(r.nombre) || ''; r.origen = r.emp ? 'auto' : '' }
  })
  comImp = { archivo: f.name, filas }
  pintarImport()
}

function pintarImport() {
  const box = document.getElementById('com-imp')
  if (!box) return
  if (!comImp) { box.style.display = 'none'; box.innerHTML = ''; return }
  const ops = [...comEmps].sort((a, b) => a.nombre.localeCompare(b.nombre))
  const usados = {}
  comImp.filas.forEach(r => { if (r.emp && r.total > 0) usados[r.emp] = (usados[r.emp] || 0) + 1 })
  const sinElegir = comImp.filas.filter(r => !r.emp && r.total > 0)
  const porEmp = {}
  comImp.filas.forEach(r => { if (r.emp && r.total > 0) porEmp[r.emp] = (porEmp[r.emp] || 0) + r.total })
  const totCarga = Object.values(porEmp).reduce((s, v) => s + r5(v), 0)
  const totExcel = r2(comImp.filas.reduce((s, r) => s + r.total, 0))
  box.style.display = ''
  box.innerHTML = `<div class="form-card" style="margin-top:12px;border-color:var(--gold)">
    <div style="display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap;align-items:center;margin-bottom:8px">
      <div><strong>${esc(comImp.archivo)}</strong> · ${comImp.filas.length} fila(s) · Total del Excel L. ${fmt(totExcel)}
        <div style="font-size:12px;color:var(--text3)">Elige a qué empleado va cada nombre. Lo que elijas se recuerda para el próximo Excel.</div></div>
      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
        <label style="font-size:12px;display:flex;gap:5px;align-items:center"><input type="checkbox" id="com-imp-borrar" checked> Borrar los montos que ya hay</label>
        <button class="btn btn-ghost" onclick="comImpCancelar()">Cancelar</button>
        <button class="btn btn-gold" onclick="comImpAplicar()">Llenar comisiones · L. ${fmt(totCarga)}</button>
      </div>
    </div>
    ${sinElegir.length ? `<div style="font-size:12px;color:var(--amber);margin-bottom:6px">${sinElegir.length} nombre(s) con monto sin empleado: no se cargan hasta que elijas uno.</div>` : ''}
    <div class="table-wrap"><table>
      <thead><tr><th>Nombre en el Excel</th><th style="text-align:right">Total a pagar</th><th style="text-align:right">A pagar (al 5)</th><th>Empleado</th><th></th></tr></thead>
      <tbody>${comImp.filas.map((r, i) => `<tr style="${r.total > 0 ? '' : 'opacity:.5'}">
        <td>${esc(r.nombre)}</td>
        <td style="text-align:right;font-family:var(--mono)">${fmt(r.total)}</td>
        <td style="text-align:right;font-family:var(--mono);color:var(--gold)">${fmt(r5(r.total))}</td>
        <td><select data-imp="${i}" style="min-width:240px;${!r.emp && r.total > 0 ? 'border-color:var(--amber)' : ''}">
          <option value="">— no cargar —</option>
          ${ops.map(e => `<option value="${e.id}" ${r.emp === e.id ? 'selected' : ''}>${esc(e.nombre)} · ${esc(e.seccion || '')}</option>`).join('')}
        </select></td>
        <td style="font-size:11px;white-space:nowrap">${r.emp && usados[r.emp] > 1 ? '<span style="color:var(--amber)">se suma con otra fila</span>'
          : r.origen === 'guardado' ? '<span style="color:var(--text3)">recordado</span>'
          : r.origen === 'auto' ? '<span style="color:var(--green)">por nombre · revisa</span>' : ''}</td>
      </tr>`).join('')}</tbody>
    </table></div></div>`
  box.querySelectorAll('[data-imp]').forEach(s => s.addEventListener('change', () => {
    const r = comImp.filas[+s.dataset.imp]
    r.emp = s.value; r.origen = 'elegido'; r.tocado = true
    pintarImport()
  }))
}

window.comImpCancelar = () => { comImp = null; pintarImport() }

window.comImpAplicar = () => {
  if (!comImp) return
  const borrar = document.getElementById('com-imp-borrar')?.checked
  const sum = {}
  comImp.filas.forEach(r => { if (r.emp && r.total > 0) sum[r.emp] = r2((sum[r.emp] || 0) + r.total) })
  for (const k of Object.keys(sum)) { sum[k] = r5(sum[k]); if (!sum[k]) delete sum[k] }
  if (!Object.keys(sum).length) { window.toast?.('Ninguna fila tiene empleado elegido', 'error'); return }
  if (borrar) borr.montos = {}
  Object.assign(borr.montos, sum)
  guardarBorrador()
  // Recordar los emparejamientos (también "no cargar" si se eligió a propósito)
  const cambios = {}
  comImp.filas.forEach(r => { if (r.emp) cambios[r.clave] = r.emp; else if (r.tocado) cambios[r.clave] = 'x' })
  guardarAlias(cambios)
  const n = Object.keys(sum).length, t = r2(Object.values(sum).reduce((s, v) => s + v, 0))
  comImp = null; pintarImport()
  pintar()
  window.toast?.(`${n} empleado(s) con comisión · L. ${fmt(t)}`, 'success')
}

function conMonto() {
  return comEmps.filter(e => (borr.montos[e.id] || 0) > 0)
}
function totales() {
  const l = conMonto()
  const t = r2(l.reduce((s, e) => s + borr.montos[e.id], 0))
  const el = document.getElementById('com-total'); if (el) el.textContent = 'L. ' + fmt(t)
  const n = document.getElementById('com-cuenta-n'); if (n) n.textContent = `${l.length} empleado(s) con comisión · Total`
}

window.comPagoLimpiar = () => {
  if (!confirm('¿Borrar todos los montos y detalles cargados?')) return
  borr.montos = {}; borr.conceptos = {}; guardarBorrador(); pintar()
}

// ── Monto en letras (lempiras) ──
function letras(n) {
  const U = ['', 'UN', 'DOS', 'TRES', 'CUATRO', 'CINCO', 'SEIS', 'SIETE', 'OCHO', 'NUEVE', 'DIEZ', 'ONCE', 'DOCE', 'TRECE', 'CATORCE', 'QUINCE',
    'DIECISEIS', 'DIECISIETE', 'DIECIOCHO', 'DIECINUEVE', 'VEINTE', 'VEINTIUN', 'VEINTIDOS', 'VEINTITRES', 'VEINTICUATRO', 'VEINTICINCO',
    'VEINTISEIS', 'VEINTISIETE', 'VEINTIOCHO', 'VEINTINUEVE']
  const D = ['', '', '', 'TREINTA', 'CUARENTA', 'CINCUENTA', 'SESENTA', 'SETENTA', 'OCHENTA', 'NOVENTA']
  const C = ['', 'CIENTO', 'DOSCIENTOS', 'TRESCIENTOS', 'CUATROCIENTOS', 'QUINIENTOS', 'SEISCIENTOS', 'SETECIENTOS', 'OCHOCIENTOS', 'NOVECIENTOS']
  const cien = x => {
    if (x === 100) return 'CIEN'
    const c = Math.floor(x / 100), r = x % 100
    const dec = r < 30 ? U[r] : D[Math.floor(r / 10)] + (r % 10 ? ' Y ' + U[r % 10] : '')
    return [C[c], dec].filter(Boolean).join(' ')
  }
  const ent = Math.floor(n), cent = Math.round((n - ent) * 100)
  const mill = Math.floor(ent / 1e6), mil = Math.floor((ent % 1e6) / 1000), resto = ent % 1000
  const p = []
  if (mill) p.push(mill === 1 ? 'UN MILLON' : cien(mill) + ' MILLONES')
  if (mil) p.push(mil === 1 ? 'MIL' : cien(mil) + ' MIL')
  if (resto) p.push(cien(resto))
  return (p.join(' ') || 'CERO') + ` LEMPIRAS CON ${String(cent).padStart(2, '0')}/100`
}

// d = { numero, nombre, identidad, seccion, periodo, forma, fecha (ISO), monto, detalle }
function recibo(d, etiqueta) {
  const m = d.monto
  const fecha = d.fecha ? new Date(d.fecha + 'T12:00').toLocaleDateString('es-HN', { day: '2-digit', month: 'long', year: 'numeric' }) : ''
  return `<div class="v">
    <div class="v-head">
      <div><div class="v-emp">TECNIMAX</div><div>RTN 08019010278503</div></div>
      <div class="v-tit">RECIBO DE PAGO DE COMISIONES<small>No. ${esc(d.numero)}</small><small>Fecha: ${esc(fecha)}</small></div>
    </div>
    <div class="v-dat">
      <div><b>Empleado:</b> ${esc(d.nombre)}</div><div><b>Identidad:</b> ${esc(d.identidad || '')}</div>
      <div><b>Sección:</b> ${esc(d.seccion || '')}</div><div><b>Período:</b> ${esc(d.periodo)}</div>
      <div><b>Forma de pago:</b> ${esc(d.forma)}</div>
    </div>
    <table><thead><tr><th>Concepto</th><th class="n">Monto L.</th></tr></thead>
      <tbody><tr><td>Comisiones del período ${esc(d.periodo)}${d.detalle ? ' — ' + esc(d.detalle) : ''}</td><td class="n">${fmt(m)}</td></tr></tbody>
      <tfoot><tr><td><b>NETO RECIBIDO</b></td><td class="n"><b>L. ${fmt(m)}</b></td></tr></tfoot></table>
    <div class="v-rec">Recibí de <b>TECNIMAX</b> la cantidad de <b>${letras(m)}</b> (L. ${fmt(m)}) en concepto de comisiones correspondientes al
      período <b>${esc(d.periodo)}</b>, calculadas según la política de comisiones vigente.</div>
    <div class="v-firmas"><div>Firma del empleado<br>Identidad: ${esc(d.identidad || '')}</div><div>Entregado / autorizado por</div></div>
    <div class="v-copia">${etiqueta}</div>
  </div>`
}

// Abre los recibos (dos por hoja carta) en una pestaña nueva y lanza la
// impresión. La pestaña se abre al dar clic (antes de consultar la base) para
// que Chrome no la bloquee; aquí solo se llena. Al cerrar la ventana de
// impresión se llama a despues() una sola vez.
function abrirVentana() {
  const win = window.open('', '_blank')
  if (!win) { window.toast?.('Permití las ventanas emergentes para imprimir los recibos', 'error'); return null }
  win.document.write('<p style="font:14px Arial;padding:20px">Preparando recibos…</p>')
  return win
}
function imprimirRecibos(lista, etiqueta, despues, win) {
  const pares = []
  for (let i = 0; i < lista.length; i += 2) pares.push([i, i + 1].filter(k => k < lista.length))
  const paginas = pares.map(p => `<div class="pag">${p.map(k => recibo(lista[k], etiqueta)).join('<div class="corte"></div>')}</div>`).join('')
  const html = `<!doctype html><html lang="es"><head><meta charset="utf-8"><title>Recibos de comisiones</title><style>
    @page { size: letter; margin: 10mm; }
    body { margin:0; font:12px/1.4 Arial, sans-serif; color:#000; }
    .pag { page-break-after: always; } .pag:last-child { page-break-after: auto; }
    .v { border:1.5px solid #000; padding:12px 16px; }
    .corte { border-top:1px dashed #777; margin:9mm 0; }
    .v-head { display:flex; justify-content:space-between; border-bottom:1.5px solid #000; padding-bottom:6px; margin-bottom:8px; }
    .v-emp { font-weight:800; font-size:16px; } .v-tit { text-align:right; font-weight:700; } .v-tit small { display:block; font-weight:400; }
    .v-dat { display:grid; grid-template-columns:1fr 1fr; gap:2px 16px; margin-bottom:8px; }
    table { width:100%; border-collapse:collapse; } th, td { border-bottom:1px solid #999; padding:4px; text-align:left; }
    th { font-size:10px; text-transform:uppercase; } .n { text-align:right; white-space:nowrap; }
    .v-rec { margin:10px 0 4px; text-align:justify; }
    .v-firmas { display:grid; grid-template-columns:1fr 1fr; gap:30px; margin-top:30px; text-align:center; }
    .v-firmas div { border-top:1px solid #000; padding-top:3px; }
    .v-copia { font-size:10px; text-align:right; margin-top:6px; }
    .barra { padding:10px; text-align:center; font:14px Arial; background:#f3f3f3; margin-bottom:10px; }
    .barra button { padding:8px 18px; font-size:14px; cursor:pointer; }
    @media print { .barra { display:none; } }
  </style></head><body><div class="barra"><button onclick="window.print()">Imprimir</button>
    <span style="margin-left:10px;color:#555">${lista.length} recibo(s)</span></div>${paginas}</body></html>`
  win = win || abrirVentana()
  if (!win) return
  win.document.open(); win.document.write(html); win.document.close()
  let listo = false
  const fin = () => { if (listo) return; listo = true; setTimeout(() => { window.focus(); despues?.() }, 200) }
  if (despues) win.addEventListener('afterprint', fin)
  setTimeout(() => { try { win.focus(); win.print() } catch (_) {} }, 400)
}

// ══════════════════════════════════════════════
// ── CORRELATIVO E HISTORIAL (tabla comisiones_recibos)
// ── Cada recibo impreso y confirmado queda registrado con su número. El
// ── siguiente número sale del historial (el mayor del año + 1), en cualquier
// ── PC. Si la tabla aún no existe se usa el contador de este navegador.
// ══════════════════════════════════════════════
let histOk = true   // false si la tabla no existe
const anioDe = (f) => parseInt((f || '').slice(0, 4)) || new Date().getFullYear()
const numDe = (anio, n) => `COM-${anio}-${String(n).padStart(3, '0')}`

async function siguienteNumero(anio) {
  const { data, error } = await getSb().from('comisiones_recibos').select('correlativo')
    .eq('anio', anio).order('correlativo', { ascending: false }).limit(1)
  histOk = !error
  const local = sigNumero()
  if (error) return local
  return (data?.[0]?.correlativo || 0) + 1
}
async function refrescarNumero() {
  const n = document.getElementById('com-num')
  if (!n) return
  n.value = await siguienteNumero(anioDe(borr.fecha))
}
window._comRefrescarNumero = refrescarNumero

window.comPagoImprimir = async () => {
  const l = conMonto()
  if (!l.length) { window.toast?.('Ningún empleado tiene monto de comisión', 'info'); return }
  if (!borr.desde || !borr.hasta || borr.hasta < borr.desde) { window.toast?.('Revisá las fechas del período', 'error'); return }
  const win = abrirVentana()
  if (!win) return
  const ini = parseInt(document.getElementById('com-num')?.value) || 1
  const anio = anioDe(borr.fecha)
  const nums = l.map((_, i) => ini + i)
  // No repetir números que ya están en el historial
  const { data: usados, error } = await getSb().from('comisiones_recibos').select('numero')
    .eq('anio', anio).in('correlativo', nums)
  histOk = !error
  if (usados?.length) {
    const sig = await siguienteNumero(anio)
    window.toast?.(`Los números ${usados.map(u => u.numero).join(', ')} ya están en el historial. El siguiente libre es el ${numDe(anio, sig)}.`, 'error')
    const n = document.getElementById('com-num'); if (n) n.value = sig
    win.close()
    return
  }
  const lista = l.map((e, i) => ({
    numero: numDe(anio, nums[i]), correlativo: nums[i], empleado_id: e.id, nombre: e.nombre, identidad: e.identidad || '',
    seccion: e.seccion || '', periodo: borr.periodo, forma: borr.forma, fecha: borr.fecha, monto: borr.montos[e.id],
    detalle: borr.conceptos[e.id] || ''
  }))
  imprimirRecibos(lista, 'ORIGINAL', async () => {
    const ultimo = nums[nums.length - 1]
    if (!confirm(`¿Se imprimieron bien los ${l.length} recibo(s) (${lista[0].numero} a ${lista[lista.length - 1].numero})?\nQuedan en el historial y el próximo pago sigue con el ${numDe(anio, ultimo + 1)}.`)) return
    try { localStorage.setItem(LS_NUM, String(ultimo + 1)) } catch (_) {}
    const prof = window._currentProfile?.() || {}
    const lote = (crypto?.randomUUID && crypto.randomUUID()) || null
    const filas = lista.map(d => ({
      numero: d.numero, anio, correlativo: d.correlativo, lote, empleado_id: d.empleado_id, empleado_nombre: d.nombre,
      identidad: d.identidad, seccion: d.seccion, periodo: d.periodo, desde: borr.desde, hasta: borr.hasta,
      fecha_pago: d.fecha || null, forma_pago: d.forma, monto: d.monto, detalle: d.detalle || null,
      creado_por: prof.id || null, creado_por_nombre: prof.nombre || null
    }))
    const { error: e2 } = await getSb().from('comisiones_recibos').insert(filas)
    if (e2) window.toast?.('No se guardó en el historial: ' + e2.message, 'error')
    else { window.toast?.(`${filas.length} recibo(s) guardados en el historial`, 'success'); window.logActividad?.('comisiones_recibos', 'rrhh', `${lista[0].numero} a ${lista[lista.length - 1].numero} · L. ${fmt(lista.reduce((s, d) => s + d.monto, 0))}`) }
    refrescarNumero()
    if (document.getElementById('com-hist')?.style.display !== 'none') cargarHistorial()
  }, win)
}

// ── Historial: un renglón por impresión (lote), con sus recibos al abrirlo ──
let histData = [], histAbierto = null
window.comHistToggle = () => {
  const box = document.getElementById('com-hist')
  if (!box) return
  if (box.style.display !== 'none') { box.style.display = 'none'; return }
  box.style.display = ''
  cargarHistorial()
}
async function cargarHistorial() {
  const box = document.getElementById('com-hist')
  if (!box) return
  box.innerHTML = '<div class="form-card" style="margin-top:12px;color:var(--text3)">Cargando historial…</div>'
  const { data, error } = await getSb().from('comisiones_recibos').select('*')
    .order('anio', { ascending: false }).order('correlativo', { ascending: false }).limit(1000)
  if (error) { box.innerHTML = `<div class="form-card" style="margin-top:12px;color:var(--amber)">No se pudo leer el historial: ${esc(error.message)}. Corre sql/comisiones_recibos.sql en Supabase.</div>`; return }
  histData = data || []
  pintarHistorial()
}
function pintarHistorial() {
  const box = document.getElementById('com-hist')
  if (!box) return
  const lotes = []
  const idx = {}
  histData.forEach(r => {
    const k = r.lote || r.id
    if (!idx[k]) { idx[k] = { k, recibos: [] }; lotes.push(idx[k]) }
    idx[k].recibos.push(r)
  })
  const filas = lotes.map(L => {
    const rs = [...L.recibos].sort((a, b) => a.correlativo - b.correlativo), r0 = rs[0]
    const vivos = rs.filter(r => !r.anulado)
    const tot = r2(vivos.reduce((s, r) => s + (+r.monto || 0), 0))
    const rango = rs.length > 1 ? `${r0.numero} a ${rs[rs.length - 1].numero}` : r0.numero
    const abierto = histAbierto === L.k
    return `<tr style="cursor:pointer" onclick="comHistAbrir('${L.k}')">
        <td style="white-space:nowrap">${esc(r0.fecha_pago || '')}</td>
        <td>${esc(r0.periodo || '')}</td>
        <td style="font-family:var(--mono);font-size:12px;white-space:nowrap">${esc(rango)}</td>
        <td style="text-align:center">${vivos.length}${vivos.length < rs.length ? ` <span style="color:var(--red);font-size:11px">(${rs.length - vivos.length} anulado)</span>` : ''}</td>
        <td style="text-align:right;font-family:var(--mono)">${fmt(tot)}</td>
        <td style="font-size:12px">${esc(r0.forma_pago || '')}</td>
        <td style="font-size:12px;color:var(--text3)">${esc(r0.creado_por_nombre || '')}</td>
        <td onclick="event.stopPropagation()" style="white-space:nowrap"><button class="btn btn-ghost" style="font-size:11px;padding:3px 8px" onclick="comHistCargar('${L.k}')" title="Pone estos montos, período, fecha y forma de pago en la pantalla para armar la partida">Cargar</button>
          <button class="btn btn-ghost" style="font-size:11px;padding:3px 8px" onclick="comHistReimprimir('${L.k}')">Reimprimir</button></td>
      </tr>${abierto ? `<tr><td colspan="8" style="background:var(--bg3)"><table style="width:100%">
        <thead><tr><th>No.</th><th>Empleado</th><th>Sección</th><th style="text-align:right">Monto</th><th>Detalle</th><th></th></tr></thead>
        <tbody>${rs.map(r => `<tr style="${r.anulado ? 'opacity:.5;text-decoration:line-through' : ''}">
          <td style="font-family:var(--mono);font-size:12px">${esc(r.numero)}</td><td>${esc(r.empleado_nombre)}</td>
          <td style="font-size:12px">${esc(r.seccion || '')}</td><td style="text-align:right;font-family:var(--mono)">${fmt(+r.monto)}</td>
          <td style="font-size:12px">${esc(r.detalle || '')}</td>
          <td>${r.anulado ? '<span style="font-size:11px;color:var(--red)">anulado</span>' : `<button class="btn btn-ghost" style="font-size:11px;padding:2px 8px;color:var(--red)" onclick="comHistAnular('${r.id}')">Anular</button>`}</td>
        </tr>`).join('')}</tbody></table></td></tr>` : ''}`
  }).join('')
  const totAnio = {}
  histData.filter(r => !r.anulado).forEach(r => { totAnio[r.anio] = (totAnio[r.anio] || 0) + (+r.monto || 0) })
  box.innerHTML = `<div class="form-card" style="margin-top:12px">
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;flex-wrap:wrap;gap:8px">
      <strong>Historial de recibos de comisiones</strong>
      <span style="font-size:12px;color:var(--text3)">${Object.entries(totAnio).sort((a, b) => b[0] - a[0]).map(([a, t]) => `${a}: L. ${fmt(r2(t))}`).join(' · ')}</span>
    </div>
    ${lotes.length ? `<div class="table-wrap" style="max-height:420px;overflow-y:auto"><table>
      <thead><tr><th>Pago</th><th>Período</th><th>Recibos</th><th style="text-align:center">Cant.</th><th style="text-align:right">Total L.</th><th>Forma</th><th>Por</th><th></th></tr></thead>
      <tbody>${filas}</tbody></table></div>` : '<div style="color:var(--text3);font-size:13px">Todavía no hay recibos en el historial. Se guardan al confirmar que se imprimieron bien.</div>'}
  </div>`
}
window.comHistAbrir = (k) => { histAbierto = histAbierto === k ? null : k; pintarHistorial() }
window.comHistReimprimir = (k) => {
  const rs = histData.filter(r => (r.lote || r.id) === k && !r.anulado).sort((a, b) => a.correlativo - b.correlativo)
  if (!rs.length) { window.toast?.('No hay recibos vigentes en ese pago', 'info'); return }
  imprimirRecibos(rs.map(r => ({ numero: r.numero, nombre: r.empleado_nombre, identidad: r.identidad, seccion: r.seccion, periodo: r.periodo,
    forma: r.forma_pago, fecha: r.fecha_pago, monto: +r.monto, detalle: r.detalle })), 'COPIA', null, abrirVentana())
}
// Cargar un pago del historial en la pantalla (montos, período, fecha y forma)
// para armar su partida si no se hizo al imprimir. No imprime ni da números.
window.comHistCargar = (k) => {
  const rs = histData.filter(r => (r.lote || r.id) === k && !r.anulado && +r.monto > 0).sort((a, b) => a.correlativo - b.correlativo)
  if (!rs.length) { window.toast?.('No hay recibos vigentes en ese pago', 'info'); return }
  if (Object.keys(borr.montos).length && !confirm('Se reemplazan los montos que están ahora en pantalla por los de este pago. ¿Seguir?')) return
  const r0 = rs[0]
  const ids = new Set(comEmps.map(e => e.id))
  const fuera = rs.filter(r => !r.empleado_id || !ids.has(r.empleado_id))
  borr.montos = {}; borr.conceptos = {}
  rs.filter(r => r.empleado_id && ids.has(r.empleado_id)).forEach(r => {
    borr.montos[r.empleado_id] = r2((borr.montos[r.empleado_id] || 0) + (+r.monto))
    if (r.detalle) borr.conceptos[r.empleado_id] = r.detalle
  })
  if (r0.desde) borr.desde = r0.desde
  if (r0.hasta) borr.hasta = r0.hasta
  borr.periodo = r0.periodo || textoPeriodo(borr.desde, borr.hasta)
  if (r0.fecha_pago) borr.fecha = r0.fecha_pago
  if (r0.forma_pago) borr.forma = r0.forma_pago
  guardarBorrador()
  const set = (id, v) => { const el = document.getElementById(id); if (el) el.value = v || '' }
  set('com-desde', borr.desde); set('com-hasta', borr.hasta); set('com-fecha', borr.fecha); set('com-forma', borr.forma)
  const lbl = document.getElementById('com-per-txt'); if (lbl) lbl.textContent = borr.periodo ? 'Período: ' + borr.periodo : ''
  const solo = document.getElementById('com-solo'); if (solo) solo.checked = true
  const bus = document.getElementById('com-buscar'); if (bus) bus.value = ''
  pintar()
  const box = document.getElementById('com-hist'); if (box) box.style.display = 'none'
  if (fuera.length) alert(`Estos recibos no se cargaron porque el empleado ya no está activo o no está ligado:\n\n${fuera.map(r => `${r.numero} · ${r.empleado_nombre} · L. ${fmt(+r.monto)}`).join('\n')}\n\nAgrégalos a mano en la partida.`)
  window.toast?.(`Cargado el pago ${rs.length > 1 ? rs[0].numero + ' a ' + rs[rs.length - 1].numero : r0.numero}. Revisa y pulsa "Armar partida". No vuelvas a imprimir.`, 'success')
}
window.comHistAnular = async (id) => {
  const r = histData.find(x => x.id === id)
  if (!r || !confirm(`¿Anular el recibo ${r.numero} de ${r.empleado_nombre} (L. ${fmt(+r.monto)})?\nEl número queda usado y no se vuelve a dar.`)) return
  const { error } = await getSb().from('comisiones_recibos').update({ anulado: true }).eq('id', id)
  if (error) { window.toast?.('No se pudo anular: ' + error.message, 'error'); return }
  r.anulado = true
  window.logActividad?.('comisiones_recibo_anulado', 'rrhh', `${r.numero} · ${r.empleado_nombre} · L. ${fmt(+r.monto)}`)
  pintarHistorial()
}

// ── Partida del pago: DEBE gasto por empleado (cuenta y centro de su sección) · HABER caja o banco ──
window.comPagoPartida = async () => {
  const l = conMonto()
  if (!l.length) { window.toast?.('Ningún empleado tiene monto de comisión', 'info'); return }
  if (!borr.desde || !borr.hasta || borr.hasta < borr.desde) { window.toast?.('Revisá las fechas del período', 'error'); return }
  const sb = getSb()
  const codigos = [...new Set([...l.map(e => cuentaComision(e.seccion)), CAJA_GENERAL, BANCO])]
  const [{ data: cuentas, error }, { data: centros }] = await Promise.all([
    sb.from('catalogo_cuentas').select('id, codigo, nombre').in('codigo', codigos),
    sb.from('centros_costo').select('id, nombre')
  ])
  if (error) { alert('No se pudo leer el catálogo: ' + error.message); return }
  const cat = Object.fromEntries((cuentas || []).map(c => [c.codigo, c]))
  const falta = codigos.filter(c => !cat[c])
  if (falta.length) { alert('Faltan cuentas en el catálogo: ' + falta.join(', ')); return }
  const centroZona = {
    Taller: (centros || []).find(c => /tecnicentro/i.test(c.nombre))?.id || '',
    Yonker: (centros || []).find(c => /yonker/i.test(c.nombre))?.id || ''
  }
  const per = (borr.periodo || '').toUpperCase()
  let id = 0, total = 0
  const lineas = l.map(e => {
    const c = cat[cuentaComision(e.seccion)], m = borr.montos[e.id]
    total += m
    return { id: ++id, cuenta_id: c.id, cuenta_codigo: c.codigo, cuenta_nombre: c.nombre, tipo: 'debito', monto: m,
      centro_costo_id: centroZona[zonaDe(e)] || '', descripcion: `COMISIONES ${per} · ${e.nombre.toUpperCase()}`, aplica_fiscal: false }
  })
  total = r2(total)
  const haber = cat[borr.forma === 'Efectivo' ? CAJA_GENERAL : BANCO]
  lineas.push({ id: ++id, cuenta_id: haber.id, cuenta_codigo: haber.codigo, cuenta_nombre: haber.nombre, tipo: 'credito', monto: total,
    centro_costo_id: '', descripcion: `PAGO COMISIONES ${per}`, aplica_fiscal: false })
  window._prefillPartida = { lineas, fecha: borr.fecha, descripcion: `PAGO DE COMISIONES ${per} (${l.length} EMPLEADOS)` }
  window._origenPartida = { view: 'comisiones-pago', label: 'Pago de comisiones', init: 'loadComisionesPago' }
  if (typeof window.nuevaPartida === 'function') window.nuevaPartida()
}

})();
