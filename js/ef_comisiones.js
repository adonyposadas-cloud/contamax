/* ============================================================================
 * CONTAMAX · ef_comisiones.js — Comisión por estados físicos emitidos
 *
 * Para quien llena revisiones en la tablet y cobra un % de lo facturado.
 *   ef_revisiones      → quién la llenó (realizado_por_nombre), FTT, fecha emitida
 *   estados_fisicos    → si ya se facturó (revision = FTT): factura, fecha, monto
 *                        con ISV (ya prorrateado si la factura trae varias placas)
 *   productos_vendidos → cliente de la factura y su relación con/sin ISV
 *
 * Solo revisiones EMITIDAS y vigentes (no anuladas ni reemplazadas por una
 * corrección). Las facturadas a nombre del mismo usuario van aparte, sin comisión.
 * ========================================================================== */
;(function () {
  'use strict'
  const sb = () => window._sb || window.sb
  const esc = s => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
  const fmt = v => (Number(v) || 0).toLocaleString('es-HN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  const r2 = v => Math.round((Number(v) || 0) * 100) / 100
  const toast = (m, t) => (window.toast ? window.toast(m, t) : console.log(m))
  const fechaHN = f => f ? new Date(f).toLocaleDateString('en-CA', { timeZone: 'America/Tegucigalpa' }) : ''
  const ISV_DEF = 1.15
  const LS = 'ef_comisiones_filtro'

  let ULT = null   // último resultado (para exportar)

  function filtroGuardado () {
    try { return Object.assign({ quien: 'ARLYN', desde: '2026-12-16', hasta: '', pct: 10, excluir: 'ARLYN' }, JSON.parse(localStorage.getItem(LS) || '{}')) } catch (_) { return { quien: 'ARLYN', desde: '2026-12-16', hasta: '', pct: 10, excluir: 'ARLYN' } }
  }

  async function traerTodo (q) {
    const out = []; let from = 0; const step = 1000
    for (;;) {
      const { data, error } = await q().range(from, from + step - 1)
      if (error) throw error
      out.push(...(data || []))
      if (!data || data.length < step) break
      from += step
    }
    return out
  }

  async function calcular (f) {
    // 1) Revisiones emitidas por esa persona en el rango
    const revs = await traerTodo(() => {
      let q = sb().from('ef_revisiones')
        .select('id, placa, formulario, estado, revision_ihtt, realizado_por_nombre, emitida_at, reemplazada_por_ihtt, propietario_nombre')
        .eq('estado', 'emitida').ilike('realizado_por_nombre', `%${f.quien.trim()}%`)
        .not('revision_ihtt', 'is', null)
        .order('emitida_at', { ascending: true })
      if (f.desde) q = q.gte('emitida_at', `${f.desde}T00:00:00-06:00`)
      if (f.hasta) q = q.lte('emitida_at', `${f.hasta}T23:59:59-06:00`)
      return q
    })
    const vigentes = revs.filter(r => !r.reemplazada_por_ihtt)

    // 2) Su estado en la conciliación (por número FTT)
    const ftts = [...new Set(vigentes.map(r => r.revision_ihtt))]
    const efPor = new Map()
    for (let i = 0; i < ftts.length; i += 150) {
      const { data, error } = await sb().from('estados_fisicos')
        .select('revision, facturado, factura_ref, fecha_factura, monto, factura_compartida, placas_linea, descartado, cerrado')
        .in('revision', ftts.slice(i, i + 150))
      if (error) throw error
      ;(data || []).forEach(e => efPor.set(e.revision, e))
    }

    // 3) Cliente y relación ISV de cada factura
    const facts = [...new Set([...efPor.values()].filter(e => e.facturado && e.factura_ref).map(e => String(e.factura_ref)))]
    const facInfo = new Map()   // factura → { cliente, ratio }
    for (let i = 0; i < facts.length; i += 150) {
      let { data, error } = await sb().from('productos_vendidos')
        .select('no_factura, cliente, cantidad, precio_sin_iva, total').in('no_factura', facts.slice(i, i + 150))
      if (error) {   // instalaciones viejas sin columna cliente
        ({ data, error } = await sb().from('productos_vendidos')
          .select('no_factura, cantidad, precio_sin_iva, total').in('no_factura', facts.slice(i, i + 150)))
        if (error) throw error
      }
      const acc = new Map()
      ;(data || []).forEach(l => {
        const k = String(l.no_factura)
        const a = acc.get(k) || { cliente: '', sin: 0, con: 0 }
        if (!a.cliente && l.cliente) a.cliente = String(l.cliente).trim()
        a.sin += (Number(l.precio_sin_iva) || 0) * (Number(l.cantidad) || 1)
        a.con += Number(l.total) || 0
        acc.set(k, a)
      })
      acc.forEach((a, k) => {
        let ratio = a.sin > 0 ? a.con / a.sin : ISV_DEF
        // 1.00 = exenta, 1.15 = gravada. Cualquier otra cosa es redondeo raro → 15%.
        if (!(ratio >= 0.995 && ratio <= 1.16)) ratio = ISV_DEF
        facInfo.set(k, { cliente: a.cliente, ratio })
      })
    }

    const excl = f.excluir.trim().toUpperCase()
    const pct = (Number(f.pct) || 0) / 100
    const comision = [], propias = [], sinFacturar = []
    const hoyMs = Date.now()
    for (const r of vigentes) {
      const ef = efPor.get(r.revision_ihtt)
      const base = {
        placa: r.placa, ftt: r.revision_ihtt, emitida: fechaHN(r.emitida_at), formulario: r.formulario || '',
        propietario: r.propietario_nombre || '', por: r.realizado_por_nombre || ''
      }
      if (ef && ef.facturado) {
        const fi = facInfo.get(String(ef.factura_ref)) || { cliente: '', ratio: ISV_DEF }
        const con = r2(ef.monto)
        const sin = r2(con / fi.ratio)
        const fila = Object.assign(base, {
          factura: ef.factura_ref, fechaFactura: String(ef.fecha_factura || '').slice(0, 10), cliente: fi.cliente,
          compartida: ef.factura_compartida ? (ef.placas_linea || 2) : 0, con, sin, exenta: fi.ratio < 1.01,
          comision: r2(sin * pct)
        })
        if (excl && fi.cliente.toUpperCase().includes(excl)) propias.push(fila)
        else comision.push(fila)
      } else {
        const motivo = !ef ? 'No pasó a la conciliación' : ef.descartado ? 'Descartado (sin cobro)' : ef.cerrado ? 'Cerrado sin factura' : 'Pendiente de facturar'
        sinFacturar.push(Object.assign(base, { motivo, dias: r.emitida_at ? Math.floor((hoyMs - new Date(r.emitida_at)) / 864e5) : 0 }))
      }
    }
    const tot = (arr, k) => r2(arr.reduce((s, x) => s + (Number(x[k]) || 0), 0))
    return {
      f, comision, propias, sinFacturar,
      anuladasOcultas: revs.length - vigentes.length,
      totCon: tot(comision, 'con'), totSin: tot(comision, 'sin'), totCom: tot(comision, 'comision')
    }
  }

  function tabla (cols, filas, pie) {
    const th = cols.map(c => `<th style="text-align:${c.r ? 'right' : 'left'};padding:6px 8px;font-size:11px;color:var(--text3);border-bottom:1px solid var(--border);white-space:nowrap">${c.t}</th>`).join('')
    const tr = filas.map(x => `<tr>${cols.map(c => `<td style="padding:5px 8px;font-size:12.5px;border-bottom:1px solid var(--border);text-align:${c.r ? 'right' : 'left'};${c.r ? 'font-family:var(--mono);' : ''}white-space:nowrap">${c.v(x)}</td>`).join('')}</tr>`).join('')
    return `<div style="overflow:auto"><table style="width:100%;border-collapse:collapse"><thead><tr>${th}</tr></thead><tbody>${tr}</tbody>${pie || ''}</table></div>`
  }

  function render (R) {
    const box = document.getElementById('efc-res'); if (!box) return
    const pct = Number(R.f.pct) || 0
    const kpi = (n, l, c) => `<div style="flex:1;min-width:130px;background:var(--bg3);border:1px solid var(--border);border-radius:8px;padding:10px 12px"><div style="font-size:18px;font-weight:700;font-family:var(--mono);color:${c}">${n}</div><div style="font-size:11px;color:var(--text3)">${l}</div></div>`
    const colsCom = [
      { t: 'Emitida', v: x => esc(x.emitida) }, { t: 'Placa', v: x => `<b>${esc(x.placa)}</b>` }, { t: 'FTT', v: x => esc(x.ftt) },
      { t: 'Factura', v: x => esc(x.factura) + (x.compartida ? ` <small style="color:var(--text3)" title="La factura cubre ${x.compartida} placas; el monto ya viene repartido">÷${x.compartida}</small>` : '') },
      { t: 'Fecha fact.', v: x => esc(x.fechaFactura) }, { t: 'Cliente', v: x => esc(x.cliente || '—') },
      { t: 'Con ISV', r: 1, v: x => fmt(x.con) }, { t: 'Base sin ISV', r: 1, v: x => fmt(x.sin) + (x.exenta ? ' <small style="color:var(--text3)">exenta</small>' : '') },
      { t: `${pct}%`, r: 1, v: x => `<b style="color:var(--green)">${fmt(x.comision)}</b>` }
    ]
    const pieCom = `<tfoot><tr style="font-weight:700"><td colspan="6" style="padding:7px 8px">TOTAL (${R.comision.length})</td><td style="text-align:right;font-family:var(--mono);padding:7px 8px">${fmt(R.totCon)}</td><td style="text-align:right;font-family:var(--mono);padding:7px 8px">${fmt(R.totSin)}</td><td style="text-align:right;font-family:var(--mono);padding:7px 8px;color:var(--green)">${fmt(R.totCom)}</td></tr></tfoot>`
    const colsPend = [
      { t: 'Emitida', v: x => esc(x.emitida) }, { t: 'Placa', v: x => `<b>${esc(x.placa)}</b>` }, { t: 'FTT', v: x => esc(x.ftt) },
      { t: 'Propietario', v: x => esc(x.propietario || '—') }, { t: 'Estado', v: x => esc(x.motivo) },
      { t: 'Días', r: 1, v: x => `<span style="color:${x.dias > 7 ? 'var(--red)' : 'inherit'}">${x.dias}</span>` }
    ]
    const colsProp = colsCom.slice(0, 8)
    box.innerHTML = `
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin:12px 0">
        ${kpi(R.comision.length, 'Facturadas con comisión', 'var(--text1)')}
        ${kpi('L. ' + fmt(R.totSin), 'Base sin ISV', 'var(--text1)')}
        ${kpi('L. ' + fmt(R.totCom), `Comisión ${pct}%`, 'var(--green)')}
        ${kpi(R.sinFacturar.length, 'Enviadas sin facturar', R.sinFacturar.length ? 'var(--amber)' : 'var(--text3)')}
        ${kpi(R.propias.length, 'Facturadas a su nombre', 'var(--text3)')}
      </div>
      <div style="font-weight:700;font-size:13px;margin:14px 0 6px;color:var(--gold)">✅ Facturadas · pagan comisión (${R.comision.length})</div>
      ${R.comision.length ? tabla(colsCom, R.comision, pieCom) : '<div style="color:var(--text3);font-size:13px">Ninguna en el rango.</div>'}
      <div style="font-weight:700;font-size:13px;margin:18px 0 6px;color:var(--amber)">⏳ Enviadas sin facturar (${R.sinFacturar.length})</div>
      <div style="font-size:11.5px;color:var(--text3);margin-bottom:6px">Si ya se cobraron, falta subir el reporte de ventas y conciliar en Estados físicos.</div>
      ${R.sinFacturar.length ? tabla(colsPend, R.sinFacturar) : '<div style="color:var(--text3);font-size:13px">Todas las emitidas están facturadas.</div>'}
      <details style="margin-top:18px"><summary style="cursor:pointer;font-weight:700;font-size:13px;color:var(--text3)">🚫 Facturadas a nombre de “${esc(R.f.excluir)}” · sin comisión (${R.propias.length})</summary>
        <div style="margin-top:6px">${R.propias.length ? tabla(colsProp, R.propias) : '<div style="color:var(--text3);font-size:13px">Ninguna.</div>'}</div></details>
      ${R.anuladasOcultas ? `<div style="font-size:11.5px;color:var(--text3);margin-top:10px">${R.anuladasOcultas} revisión(es) reemplazadas por una corrección no se cuentan (cuenta solo la vigente).</div>` : ''}`
  }

  async function correr () {
    const g = id => document.getElementById(id)
    const f = { quien: g('efc-quien').value, desde: g('efc-desde').value, hasta: g('efc-hasta').value, pct: g('efc-pct').value, excluir: g('efc-excl').value }
    if (!f.quien.trim()) { toast('Escribí el nombre de quien llenó las revisiones', 'error'); return }
    localStorage.setItem(LS, JSON.stringify(f))
    const box = g('efc-res'); box.innerHTML = '<div style="color:var(--text3);padding:14px">Calculando…</div>'
    g('efc-xlsx').disabled = true
    try {
      ULT = await calcular(f)
      render(ULT)
      g('efc-xlsx').disabled = false
    } catch (e) {
      console.error('[EF comisiones]', e)
      box.innerHTML = `<div style="color:var(--red);padding:14px">Error: ${esc(e.message || e)}</div>`
    }
  }

  function exportar () {
    const R = ULT; if (!R) return
    if (!window.XLSX) { toast('Falta la librería XLSX', 'error'); return }
    const pct = Number(R.f.pct) || 0
    const hCom = R.comision.map(x => ({ Emitida: x.emitida, Placa: x.placa, FTT: x.ftt, Factura: x.factura, 'Fecha factura': x.fechaFactura, Cliente: x.cliente, 'Placas en factura': x.compartida || 1, 'Con ISV': x.con, 'Base sin ISV': x.sin, [`Comisión ${pct}%`]: x.comision }))
    hCom.push({ Emitida: 'TOTAL', 'Con ISV': R.totCon, 'Base sin ISV': R.totSin, [`Comisión ${pct}%`]: R.totCom })
    const hPend = R.sinFacturar.map(x => ({ Emitida: x.emitida, Placa: x.placa, FTT: x.ftt, Propietario: x.propietario, Estado: x.motivo, Días: x.dias }))
    const hProp = R.propias.map(x => ({ Emitida: x.emitida, Placa: x.placa, FTT: x.ftt, Factura: x.factura, 'Fecha factura': x.fechaFactura, Cliente: x.cliente, 'Con ISV': x.con, 'Base sin ISV': x.sin }))
    const wb = window.XLSX.utils.book_new()
    window.XLSX.utils.book_append_sheet(wb, window.XLSX.utils.json_to_sheet(hCom.length ? hCom : [{ Nota: 'Sin facturadas' }]), 'Comision')
    window.XLSX.utils.book_append_sheet(wb, window.XLSX.utils.json_to_sheet(hPend.length ? hPend : [{ Nota: 'Sin pendientes' }]), 'Sin facturar')
    window.XLSX.utils.book_append_sheet(wb, window.XLSX.utils.json_to_sheet(hProp.length ? hProp : [{ Nota: 'Ninguna' }]), 'A su nombre')
    const nom = R.f.quien.trim().toUpperCase().replace(/[^A-Z0-9]+/g, '_')
    window.XLSX.writeFile(wb, `Comision_EF_${nom}_${R.f.desde || 'inicio'}_${R.f.hasta || fechaHN(new Date())}.xlsx`)
  }

  window.efComisiones = function () {
    document.getElementById('efc-modal')?.remove()
    const f = filtroGuardado()
    const ov = document.createElement('div')
    ov.id = 'efc-modal'
    ov.className = 'modal-overlay open'
    ov.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.6);z-index:9999;display:flex;align-items:flex-start;justify-content:center;padding:24px 16px;overflow:auto'
    ov.onclick = ev => { if (ev.target === ov) ov.remove() }
    const inp = 'background:var(--bg3);border:1px solid var(--border);border-radius:6px;color:var(--text1);padding:7px 9px;font-size:13px;width:100%'
    const lbl = t => `<div style="font-size:10.5px;color:var(--text3);text-transform:uppercase;letter-spacing:.04em;margin-bottom:3px">${t}</div>`
    ov.innerHTML = `<div style="background:var(--bg2);border:1px solid var(--border);border-radius:var(--radius);max-width:1100px;width:100%;padding:20px">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px">
        <div style="font-size:16px;font-weight:700">💰 Comisión por estados físicos emitidos</div>
        <button class="btn btn-ghost" style="padding:4px 10px" onclick="this.closest('.modal-overlay').remove()">✕</button>
      </div>
      <div style="display:grid;grid-template-columns:2fr 1fr 1fr 80px 1.5fr auto auto;gap:10px;align-items:end">
        <div>${lbl('Llenadas por (contiene)')}<input id="efc-quien" style="${inp}" value="${esc(f.quien)}"></div>
        <div>${lbl('Emitidas desde')}<input id="efc-desde" type="date" style="${inp}" value="${esc(f.desde)}"></div>
        <div>${lbl('Hasta')}<input id="efc-hasta" type="date" style="${inp}" value="${esc(f.hasta)}"></div>
        <div>${lbl('%')}<input id="efc-pct" type="number" step="0.5" style="${inp}" value="${esc(f.pct)}"></div>
        <div>${lbl('Excluir cliente que contenga')}<input id="efc-excl" style="${inp}" value="${esc(f.excluir)}"></div>
        <button class="btn btn-gold" id="efc-go">Calcular</button>
        <button class="btn btn-ghost" id="efc-xlsx" disabled>⬇ Excel</button>
      </div>
      <div style="font-size:11.5px;color:var(--text3);margin-top:8px">Solo revisiones emitidas y vigentes. La base es lo facturado sin ISV (si la factura cubre varias placas, ya viene repartido).</div>
      <div id="efc-res"></div>
    </div>`
    document.body.appendChild(ov)
    document.getElementById('efc-go').onclick = correr
    document.getElementById('efc-xlsx').onclick = exportar
    correr()
  }
})()
