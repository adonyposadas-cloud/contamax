/* ============================================================================
 * CONTAMAX · ef_ihtt.js — Estado físico IHTT desde la tablet
 * Requiere: sql/ef_ihtt_tablet.sql  y  js/ef_ihtt_formularios.js (window.EF_IHTT)
 *
 * FLUJO
 *   1. El mecánico escribe la placa → se prellena con la última revisión de esa
 *      placa (datos de la unidad, medidas, ejes, propietario). El checklist y las
 *      fotos NO se prellenan: la inspección es de hoy.
 *   2. Llena el MISMO formulario que pide el portal del IHTT para ese tipo
 *      (mismos ítems, mismas opciones, mismas fotos, mismas validaciones), así el
 *      bot nunca se topa con un campo que la tablet no pidió.
 *   3. Enviar → primero se guarda EN LA TABLET (cola), después se sube. Si no hay
 *      señal, queda en la cola y se reenvía sola al volver la conexión. El id lo
 *      genera la tablet: reenviar nunca duplica.
 *   4. En la PC, el bot (C:\RPA_IHTT) la llena en el portal y se detiene antes de
 *      "Guardar".
 * ========================================================================== */
;(function () {
  'use strict'
  window.__efIhttBuild = '20261230a'

  const sb = () => window._sb || window.sb
  const $ = id => document.getElementById(id)
  const esc = s => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
  const toast = (m, t) => (window.toast ? window.toast(m, t) : console.log(m))
  const C = () => window.EF_IHTT
  const BUCKET = 'estado-fisico-fotos'
  const BUCKET_PDF = 'estado-fisico-pdf'   // comprobante y constancia del IHTT (los sube el bot)
  const LS_MEC = 'ef_ihtt_mecanico'     // mecánico IHTT de la última revisión enviada desde esta tablet

  let YO = null        // fila de usuarios
  let R = null         // revisión en edición
  let FOTOS = {}       // fotoId → { blob, url }
  let VISTA = 'lista'
  const FILTRO = { q: '', estado: '', desde: '', hasta: '', bor: '' }   // filtro de la lista (se mantiene al volver)

  // ── IndexedDB: cola de envíos y borrador (con las fotos) ────────────────────
  const DB_NAME = 'ef_ihtt', DB_VER = 1
  function idb () {
    return new Promise((ok, mal) => {
      const q = indexedDB.open(DB_NAME, DB_VER)
      q.onupgradeneeded = () => { q.result.createObjectStore('cola'); q.result.createObjectStore('borrador') }
      q.onsuccess = () => ok(q.result)
      q.onerror = () => mal(q.error)
    })
  }
  async function idbOp (store, modo, fn) {
    const db = await idb()
    return new Promise((ok, mal) => {
      const tx = db.transaction(store, modo)
      const res = fn(tx.objectStore(store))
      tx.oncomplete = () => ok(res && 'result' in res ? res.result : undefined)
      tx.onerror = () => mal(tx.error)
    })
  }
  const colaPut = (k, v) => idbOp('cola', 'readwrite', s => s.put(v, k))
  const colaDel = k => idbOp('cola', 'readwrite', s => s.delete(k))
  const colaTodo = () => idbOp('cola', 'readonly', s => s.getAll())
  const borradorPut = v => idbOp('borrador', 'readwrite', s => s.put(v, 'actual'))
  const borradorGet = () => idbOp('borrador', 'readonly', s => s.get('actual'))
  const borradorDel = () => idbOp('borrador', 'readwrite', s => s.delete('actual'))

  let _tGuardar = null
  function guardarBorrador () {
    clearTimeout(_tGuardar)
    _tGuardar = setTimeout(() => {
      if (!R || R.solo_ver) return
      const fotos = {}
      for (const [k, f] of Object.entries(FOTOS)) fotos[k] = f.blob
      borradorPut({ R, fotos }).catch(e => console.warn('[ef] borrador', e))
    }, 400)
  }

  // ── Helpers del catálogo ────────────────────────────────────────────────────
  const form = () => (R && R.formulario_id ? C().formularios[R.formulario_id] : null)
  const esCarga = () => R && R.servicio_id === 'TDS-01'
  const esBusInt = () => R && R.formulario_id === 'FRV-02'
  const llevaEjes = () => esCarga() || esBusInt()
  const nEjes = () => { const e = C().ejes.find(x => x[0] === R.unidad.ejes_id); return e ? e[1] : 0 }
  const buscarPar = (lista, texto) => {
    const t = String(texto || '').trim().toUpperCase()
    return t ? lista.find(p => p[1].toUpperCase() === t) : null
  }
  // Parecidos en la lista del IHTT: la boleta del IP a veces trae el nombre cortado
  // ("BLANCO ROJO AMA N" → "BLANCO ROJO AMA NAR"). Cada palabra escrita tiene que ser
  // el comienzo de una palabra del catálogo, en el mismo orden.
  const norm = t => String(t || '').toUpperCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Z0-9]+/g, ' ').trim()
  function parecidos (lista, texto, max = 6) {
    const pals = norm(texto).split(' ').filter(Boolean)
    if (!pals.length) return []
    const vistos = new Set(), out = []
    for (const p of lista) {
      if (vistos.has(p[1])) continue
      const w = norm(p[1]).split(' '); let i = 0
      for (const x of w) if (i < pals.length && x.startsWith(pals[i])) i++
      if (i === pals.length || norm(p[1]).replace(/ /g, '').startsWith(pals.join(''))) { vistos.add(p[1]); out.push(p[1]); if (out.length >= max) break }
    }
    return out
  }
  function sugHtml (path) {
    const lista = path === 'unidad.marca' ? C().marcas : C().colores
    const v = path.split('.').reduce((o, k) => (o || {})[k], R)
    if (!String(v || '').trim() || buscarPar(lista, v)) return ''
    const ps = parecidos(lista, v)
    return `<div class="ef-sug" style="margin-top:6px;display:flex;flex-wrap:wrap;gap:6px;align-items:center">
      <small style="color:var(--red-fg)">${ps.length ? 'No está igual en el IHTT. ¿Es alguno de estos?' : 'No está en la lista del IHTT. Probá escribir menos (ej. solo la primera palabra).'}</small>
      ${ps.map(x => `<button type="button" class="btn btn-ghost" data-act="sug" data-f="${path}" data-v="${esc(x)}" style="padding:5px 10px;font-size:13px">${esc(x)}</button>`).join('')}</div>`
  }
  const lblCapacidad = () => esCarga() ? 'Capacidad en KG' : (R.formulario_id === 'FRV-03' ? 'Capacidad en libras' : 'Capacidad de personas')
  const uuid = () => (crypto.randomUUID ? crypto.randomUUID()
    : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => { const r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 3 | 8)).toString(16) }))

  function nuevaRevision () {
    let mec = {}
    try { mec = JSON.parse(localStorage.getItem(LS_MEC) || '{}') } catch (e) {}
    return {
      id: uuid(), placa: '', servicio_id: '', formulario_id: '',
      unidad: { marca: '', modelo: '', anio: '', tipo: '', color: '', combustible_id: '', motor: '', vin: '', chasis: '',
        cilindraje: '', capacidad: '', asientos: '', alto: '', ancho: '', largo: '', ejes_id: '', distancias: {} },
      propietario_rtn: '', propietario_nombre: '',
      mecanico_identidad: mec.identidad || '', mecanico_nombre: mec.nombre || '',
      resultado: '', observacion: '', constancia: false,
      checklist: {}, historial: null, creada_en_tablet: new Date().toISOString()
    }
  }

  // Abrir una revisión ya enviada (todavía en cola o con error) para corregirla.
  // Las fotos se bajan del bucket; las que no se cambien no se vuelven a subir.
  // corregir=true: la revisión ya se emitió con un error. Se abre una COPIA (revisión
  // nueva) para emitir otra en el portal; la anterior queda como reemplazada.
  // soloVer=true: se abre para mirar (datos y fotos) sin poder cambiar nada. Es para
  // las que el bot ya está llenando o ya se emitieron. Lo que se tenía abierto se
  // guarda aparte y vuelve al cerrar.
  let _previo = null
  async function editar (id, corregir, soloVer) {
    const { data: r, error } = await sb().from('ef_revisiones').select('*').eq('id', id).single()
    if (error || !r) { toast('No se pudo abrir: ' + ((error && error.message) || 'no existe'), 'error'); return }
    if (corregir) {
      if (r.estado !== 'emitida') { toast('Solo se corrige una revisión ya emitida', 'error'); renderLista(); return }
      const ya = await sb().from('ef_revisiones').select('id, estado').eq('reemplaza_id', id).neq('estado', 'anulada')
      if (ya.data && ya.data.length) { toast('Esta ya tiene una corrección en curso. Editá esa.', 'error'); renderLista(); return }
    } else if (!soloVer && !['borrador', 'enviada', 'error'].includes(r.estado)) {
      toast('El bot ya la está llenando o ya se emitió: se abre solo para ver', 'info')
      soloVer = true
    }
    const u = r.unidad || {}, dist = {}
    for (const d of (u.distancias || [])) dist[d.eje] = d.valor
    const ed = {
      id: r.id, placa: r.placa, servicio_id: r.servicio_id, formulario_id: r.formulario_id,
      unidad: { marca: u.marca || '', modelo: u.modelo || '', anio: u.anio || '', tipo: u.tipo || '', color: u.color || '',
        combustible_id: u.combustible_id || '', motor: u.motor || '', vin: u.vin || '', chasis: u.chasis || '',
        cilindraje: u.cilindraje || '', capacidad: u.capacidad || '', asientos: u.asientos || '',
        alto: u.alto || '', ancho: u.ancho || '', largo: u.largo || '', ejes_id: u.ejes_id || '', distancias: dist },
      propietario_rtn: r.propietario_rtn || '', propietario_nombre: r.propietario_nombre || '',
      mecanico_identidad: r.mecanico_identidad || '', mecanico_nombre: r.mecanico_nombre || '',
      resultado: r.resultado || '', observacion: r.observacion || '', constancia: !!r.constancia,
      checklist: Object.fromEntries((r.checklist || []).map(x => [x.id, x.valor])),
      historial: null, creada_en_tablet: r.creada_en_tablet,
      editando: true, fotos_orig: {}, era_borrador: r.estado === 'borrador',
      reemplaza: r.reemplaza_id ? { id: r.reemplaza_id, ihtt: r.reemplaza_ihtt } : null
    }
    if (corregir) {
      // Revisión nueva: otro id, y las fotos de la anterior se reutilizan tal cual (misma ruta).
      Object.assign(ed, { id: uuid(), editando: false, era_borrador: false, creada_en_tablet: new Date().toISOString(),
        reemplaza: { id: r.id, ihtt: r.revision_ihtt } })
    }
    const fotos = {}
    try {
      for (const [fid, path] of Object.entries(r.fotos || {})) {
        const dl = await sb().storage.from(BUCKET).download(path)
        if (dl.error) throw dl.error
        fotos[fid] = { blob: dl.data, url: URL.createObjectURL(dl.data) }
        ed.fotos_orig[fid] = path
      }
    } catch (e) {
      Object.values(fotos).forEach(x => URL.revokeObjectURL(x.url))
      toast('No se pudieron bajar las fotos: ' + (e.message || e), 'error'); return
    }
    if (soloVer) {
      ed.solo_ver = true; ed.estado_ver = r.estado; ed.revision_ver = r.revision_ihtt || ''
      if (!(R && R.solo_ver)) _previo = { R, FOTOS }
      else Object.values(FOTOS).forEach(x => URL.revokeObjectURL(x.url))
      R = ed; FOTOS = fotos; VISTA = 'form'
      renderForm(); window.scrollTo(0, 0)
      return
    }
    Object.values(FOTOS).forEach(x => URL.revokeObjectURL(x.url))
    R = ed; FOTOS = fotos; VISTA = 'form'
    renderForm(); window.scrollTo(0, 0); guardarBorrador()
    toast(corregir ? `Corrección de ${r.revision_ihtt}: cambiá lo que esté mal y enviala.`
      : R.era_borrador ? `Borrador de ${R.placa}: completalo y tocá Enviar.`
      : 'Editando ' + R.placa + '. Al terminar, tocá "Guardar cambios".')
  }

  // ── Vista ──────────────────────────────────────────────────────────────────
  window.initEfIhtt = async function () {
    const v = $('view-ef-ihtt')
    if (!v) return
    if (!C()) { v.innerHTML = '<div style="padding:30px">⚠️ Falta js/ef_ihtt_formularios.js</div>'; return }
    v.innerHTML = `
      <style>
        .ef-wrap{max-width:760px;margin:0 auto;padding:0 4px 90px}
        .ef-card{background:var(--bg2);border:1px solid var(--border);border-radius:12px;padding:14px;margin-bottom:10px}
        .ef-grp{margin:20px 0 8px}.ef-grp>summary{cursor:pointer;list-style:none;padding:10px 12px;border:1px solid var(--border);border-radius:10px;background:var(--bg2)}
        .ef-grp>summary::-webkit-details-marker{display:none}.ef-grp>summary .ef-h::after{content:' ▸'}.ef-grp[open]>summary .ef-h::after{content:' ▾'}.ef-grp[open]>summary{margin-bottom:10px}
        .ef-h{font-size:11px;font-weight:800;letter-spacing:.08em;color:var(--gold);text-transform:uppercase;margin:20px 0 8px}
        .ef-grid{display:grid;grid-template-columns:1fr 1fr;gap:10px}
        @media (max-width:560px){.ef-grid{grid-template-columns:1fr}}
        .ef-f label{display:block;font-size:12px;color:var(--text2);margin-bottom:4px;font-weight:600}
        .ef-f label.req::after{content:' *';color:var(--red-fg)}
        .ef-in{width:100%;padding:12px;border-radius:8px;border:1px solid var(--border);background:var(--bg3);color:var(--text);font-size:16px}
        .ef-in.bad{border-color:var(--red)}
        .ef-big{font-size:24px;font-weight:800;letter-spacing:.06em;text-transform:uppercase;font-family:var(--mono)}
        .ef-seg{display:flex;gap:8px;flex-wrap:wrap}
        .ef-seg button{flex:1;min-width:120px;padding:14px 8px;border-radius:10px;border:1.5px solid var(--border);background:var(--bg3);color:var(--text2);font-size:15px;font-weight:700;cursor:pointer}
        .ef-seg button.on{background:var(--gold-bg);border-color:var(--gold);color:var(--on-gold)}
        .ef-seg button.on.no{background:var(--red);border-color:var(--red);color:#fff}
        .ef-cat{border:1px solid var(--border);border-radius:12px;margin-bottom:8px;background:var(--bg2);overflow:hidden}
        .ef-cat.ok{border-color:var(--green-line)}
        .ef-cat-h{display:flex;align-items:center;gap:10px;padding:14px;cursor:pointer}
        .ef-cat-h b{flex:1;font-size:14px}
        .ef-cnt{font-size:12px;font-weight:700;color:var(--text3);font-family:var(--mono)}
        .ef-cat.ok .ef-cnt{color:var(--green-fg)}
        .ef-cat-b{padding:0 12px 12px;display:none}
        .ef-cat.open .ef-cat-b{display:block}
        .ef-it{padding:10px 0;border-top:1px solid var(--border)}
        .ef-it p{margin:0 0 8px;font-size:14px;line-height:1.35}
        .ef-it .ef-seg button{min-width:0;padding:11px 4px;font-size:14px}
        .ef-it .ef-seg button.on.v2{background:var(--red);border-color:var(--red);color:#fff}
        .ef-it .ef-seg button.on.v3{background:var(--neutral-soft);border-color:var(--text3);color:var(--text)}
        .ef-foto{display:flex;align-items:center;gap:12px;padding:10px 0;border-top:1px solid var(--border)}
        .ef-foto:first-child{border-top:0}
        .ef-foto img{width:72px;height:72px;object-fit:cover;border-radius:8px;border:1px solid var(--border)}
        .ef-foto .ph{width:72px;height:72px;border-radius:8px;border:1.5px dashed var(--border2);display:flex;align-items:center;justify-content:center;font-size:26px}
        .ef-foto span{flex:1;font-weight:600}
        .ef-bar{position:fixed;left:0;right:0;bottom:0;z-index:20;background:var(--bg);border-top:1px solid var(--border);padding:10px 14px;display:flex;gap:10px;align-items:center}
        .ef-bar .msg{flex:1;font-size:13px;color:var(--text2)}
        .ef-hist{border-left:3px solid var(--blue);background:var(--blue-soft);padding:10px 12px;border-radius:8px;font-size:13px;margin-top:10px;line-height:1.5}
        .ef-row{display:flex;justify-content:space-between;align-items:center;gap:10px}
        .ef-badge{font-size:11px;font-weight:800;padding:3px 8px;border-radius:999px;white-space:nowrap}
        .ef-b-enviada{background:var(--blue-soft);color:var(--blue-fg)} .ef-b-en_portal{background:var(--amber-soft);color:var(--amber-fg)}
        .ef-card.ef-sinver{border:1.5px solid var(--gold);background:var(--gold-soft)}
        .ef-sinver-aviso{color:var(--gold);font-size:12px;font-weight:800;margin-top:4px}
        .ef-b-emitida{background:var(--green-soft);color:var(--green-fg)} .ef-b-error{background:var(--red-soft);color:var(--red-fg)}
        .ef-b-pendiente,.ef-b-en_proceso{background:var(--blue-soft);color:var(--blue-fg)} .ef-b-lista{background:var(--green-soft);color:var(--green-fg)}
        .ef-ih{margin-top:10px;border-top:1px solid var(--border);padding-top:8px}
        .ef-ih-row{display:flex;justify-content:space-between;align-items:center;gap:10px;padding:8px 0;border-bottom:1px solid var(--border);font-size:13px}
        .ef-ih-row:last-of-type{border-bottom:0}
        .ef-ih-row .ef-pdf{margin-top:0;justify-content:flex-end}
        .ef-rec{display:flex;align-items:center;gap:6px;font-weight:700;font-size:13px;white-space:nowrap;cursor:pointer}
        .ef-rec input{width:20px;height:20px;accent-color:var(--gold)}
        .ef-ih button[disabled]{opacity:.45;cursor:default}
        .ef-b-anulada,.ef-b-cola,.ef-b-borrador{background:var(--neutral-soft);color:var(--text2)}
        .ef-err{color:var(--red-fg);font-size:13px;line-height:1.6;white-space:pre-line}
        .ef-fil{display:grid;grid-template-columns:2fr 1.2fr 1fr 1fr;gap:8px;margin-bottom:10px}
        .ef-fil .ef-in{padding:9px 10px;font-size:14px}
        @media (max-width:560px){.ef-fil{grid-template-columns:1fr 1fr}.ef-fil .q,.ef-fil select{grid-column:1/-1}}
        .ef-kpis{display:grid;grid-template-columns:repeat(6,1fr);gap:8px;margin:12px 0 4px}
        @media (max-width:560px){.ef-kpis{grid-template-columns:repeat(3,1fr)}}
        .ef-kpi{background:var(--bg2);border:1px solid var(--border);border-radius:12px;padding:12px 12px 10px}
        .ef-kpi b{display:block;font-size:24px;font-weight:800;font-family:var(--mono);line-height:1.1}
        .ef-kpi span{display:flex;align-items:center;gap:5px;font-size:10px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:var(--text3);margin-top:4px}
        .ef-kpi i{width:7px;height:7px;border-radius:50%;flex:none}
        .ef-pagbar{display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;padding:6px 2px 10px;font-size:13px;color:var(--text3)}
        .ef-pagbar div{display:flex;align-items:center;gap:10px}
        .ef-pagbar button{padding:7px 12px}
        .ef-pagbar button[disabled]{opacity:.4;cursor:default}
        .ef-pdf{display:flex;gap:6px;flex-wrap:wrap;margin-top:8px}
        .ef-pdf button{padding:6px 10px;font-size:13px}
      </style>
      <div class="ef-wrap" id="ef-root"><div style="text-align:center;padding:40px;color:var(--text3)">Cargando…</div></div>`
    try { await cargarYo() } catch (e) { $('ef-root').innerHTML = `<div class="ef-card">⚠️ ${esc(e.message)}</div>`; return }
    const b = await borradorGet().catch(() => null)
    if (b && b.R && b.R.placa) {
      R = b.R; FOTOS = {}
      for (const [k, blob] of Object.entries(b.fotos || {})) FOTOS[k] = { blob, url: URL.createObjectURL(blob) }
      VISTA = 'form'; renderForm()
      toast('Seguís con la revisión de ' + R.placa)
    } else {
      VISTA = 'lista'; renderLista()
    }
    procesarCola()
  }

  const esAdmin = () => !!YO && ['admin', 'super_admin'].includes(YO.rol)
  const esSuper = () => !!YO && YO.rol === 'super_admin'

  async function cargarYo () {
    const { data: { user } } = await sb().auth.getUser()
    if (!user) throw new Error('Sesión no iniciada')
    if (YO && YO._auth === user.id) return YO
    const { data, error } = await sb().from('usuarios').select('id, nombre, rol').eq('auth_user_id', user.id).single()
    if (error || !data) throw new Error('Tu usuario no está registrado en el sistema')
    YO = Object.assign(data, { _auth: user.id })
    return YO
  }

  // ── LISTA ──────────────────────────────────────────────────────────────────
  // Arriba contadores; luego las que faltan correr en el portal (todas), los
  // borradores y el historial (emitidas/anuladas) de 10 en 10 con páginas.
  const POR_PAG = 10
  let PAG = 0
  const LBL = { enviada: 'por llenar en portal', en_portal: 'en el portal', emitida: 'emitida', error: 'con error', anulada: 'anulada' }
  const fechaCorta = f => new Date(f).toLocaleString('es-HN', { dateStyle: 'short', timeStyle: 'short' })

  async function renderLista () {
    const root = $('ef-root'); if (!root) return
    const cola = await colaTodo().catch(() => [])
    root.innerHTML = `
      <button class="btn btn-gold" style="width:100%;padding:18px;font-size:17px;margin:6px 0 4px" data-act="nueva">＋ Nuevo estado físico</button>
      ${esAdmin() ? `<button class="btn btn-ghost" style="width:100%;margin:2px 0 4px" onclick="window.efComisiones && window.efComisiones()">💰 Comisiones por estados físicos emitidos</button>` : ''}
      ${cola.length ? `<div class="ef-h">En la tablet, falta enviar (${cola.length})</div>
        ${cola.map(c => `<div class="ef-card ef-row"><div><b class="ef-big" style="font-size:17px">${esc(c.row.placa)}</b><br>
          <small style="color:var(--text3)">${esc(c.row.formulario)}${c.row.realizado_por_nombre ? ' · llenada por ' + esc(c.row.realizado_por_nombre) : ''}</small>${c.error ? `<div class="ef-err">${esc(c.error)}</div>` : ''}</div>
          <span class="ef-badge ef-b-cola">sin enviar</span></div>`).join('')}
        <button class="btn btn-ghost" style="width:100%" data-act="reintentar">↻ Reintentar envío</button>` : ''}
      <div class="ef-kpis" id="ef-kpis">${[['pend', 'Pendientes portal', 'blue'], ['error', 'Con error', 'red'], ['bor', 'Borradores', 'amber'], ['hoy', 'Emitidas hoy', 'green'], ['emi', 'Emitidas', 'green'], ['rec', 'Pedidos al bot', 'purple']]
        .map(([k, l, c]) => `<div class="ef-kpi"><b data-kpi="${k}">…</b><span><i style="background:var(--${c})"></i>${l}</span></div>`).join('')}</div>
      <div id="ef-pend"></div>
      <div id="ef-borradores"></div>
      <div class="ef-card" style="margin-top:10px">
        <div style="font-size:12px;font-weight:700;color:var(--text2);margin-bottom:6px">Consultar una placa en el IHTT (y pedir sus PDF)</div>
        <div style="display:flex;gap:8px"><input class="ef-in" id="ef-cons-placa" placeholder="Placa" value="${esc(CONSULTA.placa)}" autocomplete="off" style="padding:9px 10px;font-size:15px;text-transform:uppercase;font-family:var(--mono)">
          <button class="btn btn-ghost" data-act="consultar-ihtt" style="white-space:nowrap">🔍 Consultar</button></div>
        <div id="ef-cons-res">${CONSULTA.lista ? htmlIhtt(CONSULTA.lista, CONSULTA) : ''}</div>
      </div>
      <div id="ef-recup"></div>
      <div id="ef-sinres"></div>
      <div class="ef-h" id="ef-h-rec">Historial</div>
      <div class="ef-fil">
        <input class="ef-in q" data-fil="q" placeholder="🔍 Placa, FTT o constancia" value="${esc(FILTRO.q)}" autocomplete="off">
        <select class="ef-in" data-fil="estado">${[['', 'Todas'], ['tablet', 'Emitidas y anuladas (tablet)'], ['emitida', 'Solo emitidas'], ['anulada', 'Solo anuladas'], ['enviada', 'Por llenar en portal'], ['en_portal', 'En el portal'], ['error', 'Con error'], ['recup', 'Recuperadas del portal']]
          .map(([v, l]) => `<option value="${v}" ${FILTRO.estado === v ? 'selected' : ''}>${l}</option>`).join('')}</select>
        <input class="ef-in" type="date" data-fil="desde" value="${esc(FILTRO.desde)}" title="Desde">
        <input class="ef-in" type="date" data-fil="hasta" value="${esc(FILTRO.hasta)}" title="Hasta">
      </div>
      <div id="ef-recientes"><div style="color:var(--text3);padding:10px">Cargando…</div></div>
      <div id="ef-pag"></div>`
    await refrescarSecciones()
  }

  // Lista con título; con más de 3 queda plegada (se ve el título con las placas).
  function grupo (titulo, filas, html, extra) {
    if (filas.length <= 3) return `<div class="ef-h">${titulo}</div>` + (extra || '') + html
    const placas = [...new Set(filas.map(r => r.placa).filter(Boolean))]
    const muestra = placas.slice(0, 6).join(', ') + (placas.length > 6 ? ` y ${placas.length - 6} más` : '')
    return `<details class="ef-grp"><summary><span class="ef-h" style="margin:0">${titulo}</span>
      <small style="display:block;color:var(--text3);font-weight:400;margin-top:3px">${esc(muestra)} · tocá para ver</small></summary>${extra || ''}${html}</details>`
  }

  // Pone el HTML de una sección solo si cambió, y nunca mientras escribís en ella.
  // Los <details> abiertos siguen abiertos.
  function poner (id, html) {
    const el = $(id); if (!el) return
    if (el.dataset.h === html) return
    const a = document.activeElement
    if (a && el.contains(a) && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)) return
    const abiertos = el.querySelectorAll('details[open]').length
    el.innerHTML = html; el.dataset.h = html
    if (abiertos) el.querySelectorAll('details').forEach(d => { d.open = true })
  }

  // Lo que cambia con el bot: contadores, pedidos, pendientes, borradores e historial.
  async function refrescarSecciones () {
    cargarContadores()
    // Pendientes en el orden del bot (si falta la columna prioridad, por llegada).
    const qPend = conPrio => {
      const q = sb().from('ef_revisiones').select(conPrio ? COLS + ', prioridad' : COLS).in('estado', ['enviada', 'en_portal', 'error'])
      return (conPrio ? q.order('prioridad', { ascending: false, nullsFirst: false }) : q).order('created_at', { ascending: true })
    }
    const [pend0, bor, rec, cp] = await Promise.all([
      qPend(true),
      sb().from('ef_revisiones').select(COLS).eq('estado', 'borrador').order('updated_at', { ascending: false }),
      sb().from('ef_recuperaciones').select(COLS_REC).in('estado', ['pendiente', 'en_proceso', 'error']).order('created_at', { ascending: true }),
      sb().from('ef_revisiones').select(COLS + COLS_CP).not('constancia_pedida', 'is', null).order('constancia_pedida_at', { ascending: true })
    ])
    CONS_OK = !cp.error
    const consts = cp.error ? [] : (cp.data || [])
    CONS_PED = Object.fromEntries(consts.map(r => [r.id, r]))
    const pend = pend0.error && /prioridad/.test(pend0.error.message || '') ? await qPend(false) : pend0
    // Búsquedas de placa: las abiertas y las que fallaron en los últimos 3 días.
    const bq = await sb().from('ef_busquedas').select(COLS_BUSQ)
      .or(`estado.in.(pendiente,en_proceso),and(estado.eq.error,updated_at.gte.${new Date(Date.now() - 3 * 864e5).toISOString()})`)
      .order('created_at', { ascending: true })
    const busq = bq.error ? [] : (bq.data || [])
    const recs = rec.data || []
    const nPed = recs.length + busq.length + consts.length
    const conErr = consts.filter(r => r.constancia_pedida === 'error').map(tarjeta)
      .concat(busq.filter(b => b.estado === 'error').map(tarjetaBusq), recs.filter(r => r.estado === 'error').map(tarjetaRecup))
    const sub = (t, l, f) => l.length ? (nPed > 3 && l.length < nPed ? `<div style="font-size:12px;font-weight:700;color:var(--text2);margin:10px 0 6px">${t} (${l.length})</div>` : '') + l.map(f).join('') : ''
    const okC = consts.filter(r => r.constancia_pedida !== 'error'), okB = busq.filter(b => b.estado !== 'error'), okR = recs.filter(r => r.estado !== 'error')
    poner('ef-recup', !nPed ? '' : (conErr.length ? `<div class="ef-h">Pedidos al bot con error (${conErr.length})</div>` + conErr.join('') : '') +
      (okC.length + okB.length + okR.length ? grupo(`Pedidos al bot (${okC.length + okB.length + okR.length})`, okC.concat(okB, okR),
        sub('📄 Constancias', okC, tarjeta) + sub('🔎 Búsquedas de placa', okB, tarjetaBusq) + sub('⬇️ PDF por bajar', okR, tarjetaRecup)) : ''))
    // Placas que el bot buscó y el portal no tiene: lista de consulta, plegada.
    const sr = await sb().from('ef_busquedas').select(COLS_BUSQ).eq('estado', 'lista').eq('encontradas', 0)
      .order('lista_at', { ascending: false }).limit(50)
    if (!sr.error) {
      poner('ef-sinres', !(sr.data && sr.data.length) ? '' : `<details class="ef-card" style="margin-top:10px"><summary style="cursor:pointer;font-size:13px;font-weight:700;color:var(--text2)">
        🔎 Placas buscadas en el portal sin resultado (${sr.data.length})</summary>
        ${sr.data.map(b => `<div class="ef-ih-row"><b style="font-family:var(--mono)">${esc(b.placa)}</b>
          <small style="color:var(--text3)">buscada ${fechaCorta(b.lista_at)} · pedido por ${esc(b.pedido_por_nombre || '')}</small></div>`).join('')}</details>`)
    }
    if (!pend.error) {
      // Numera las que el bot va a llenar, en su orden; "Primero" adelanta una.
      const enCola = (pend.data || []).filter(r => r.estado === 'enviada')
      enCola.forEach((r, i) => { r._pos = i + 1; r._nCola = enCola.length })
      poner('ef-pend', pend.data && pend.data.length
        ? `<div class="ef-h">Pendientes de correr en el portal (${pend.data.length})</div>` + pend.data.map(tarjeta).join('') : '')
    }
    if (!bor.error) {
      // Con más de 5 borradores sale un buscador (placa o quien la hizo); filtra en la misma pantalla.
      poner('ef-borradores', !(bor.data && bor.data.length) ? '' : grupo(`Borradores sin enviar (<span id="ef-bor-n">${bor.data.length}</span>)`, bor.data,
        bor.data.map(tarjetaBor).join(''),
        bor.data.length > 5 ? `<input class="ef-in" data-fil="bor" placeholder="🔍 Buscar borrador por placa o quién lo hizo" value="${esc(FILTRO.bor)}" autocomplete="off" style="padding:9px 10px;font-size:14px;margin-bottom:10px">
          <div id="ef-bor-nada" class="ef-card" style="color:var(--text3);display:none">Ningún borrador con esa búsqueda.</div>` : ''))
    }
    filtrarBorradores()
    await cargarRecientes()
    await seguirConsulta()
  }

  function tarjetaBor (r) {
    return `
        <div class="ef-card ef-row" data-bor="${esc(norm((r.placa || '') + ' ' + (r.realizado_por_nombre || '') + ' ' + (r.reemplaza_ihtt || '')))}"><div>
          <b class="ef-big" style="font-size:17px">${esc(r.placa)}</b><br>
          <small style="color:var(--text3)">${esc(r.formulario)} · ${esc(r.realizado_por_nombre || '')} · guardado ${fechaCorta(r.updated_at || r.created_at)}</small>
          ${r.reemplaza_ihtt ? `<div style="color:var(--text3);font-size:12px;margin-top:2px">🔁 Corrige a ${esc(r.reemplaza_ihtt)}</div>` : ''}
        </div><div style="display:flex;flex-direction:column;align-items:flex-end;gap:6px">
          <span class="ef-badge ef-b-borrador">borrador</span>
          <div style="display:flex;gap:6px">
            <button class="btn btn-ghost" data-act="borrar-borrador" data-id="${esc(r.id)}" data-placa="${esc(r.placa)}" style="padding:6px 10px;color:var(--red-fg)" title="Eliminar borrador">🗑</button>
            <button class="btn btn-gold" data-act="editar" data-id="${esc(r.id)}" style="padding:6px 12px">Continuar</button>
          </div>
        </div></div>`
  }

  async function seguirConsulta () {
    // Placa consultada que el bot está buscando: al terminar, se actualiza su resultado.
    if (CONSULTA.placa && CONSULTA.busq && ['pendiente', 'en_proceso'].includes(CONSULTA.busq.estado)) {
      const b = await sb().from('ef_busquedas').select('estado').eq('id', CONSULTA.busq.id).maybeSingle()
      if (!b.error && b.data && b.data.estado !== CONSULTA.busq.estado && $('ef-cons-res')) {
        const inp = $('ef-cons-placa')
        if (inp && inp.value.toUpperCase().replace(/[^A-Z0-9]/g, '') === CONSULTA.placa) await consultarIhtt()
        else CONSULTA.busq.estado = b.data.estado
      }
    }
  }

  // Cada 10 s, con la lista a la vista: solo cambian los estados, no lo que escribís.
  let _refrescando = false, _vueltas = 0
  setInterval(async () => {
    if (_refrescando || VISTA !== 'lista' || document.hidden || !$('ef-root') || !YO) return
    const v = $('view-ef-ihtt'); if (!v || !v.offsetParent || $('ef-modal-foto')) return
    _refrescando = true
    // Lo que quedó "sin enviar" se reintenta solo cada 30 s.
    if (++_vueltas % 3 === 0 && navigator.onLine !== false) {
      try { if ((await colaTodo()).length) await procesarCola(true) } catch (e) { /* se intenta en la próxima */ }
    }
    try { await refrescarSecciones() } catch (e) { /* sin conexión: se intenta en 10 s */ } finally { _refrescando = false }
  }, 10000)

  async function cargarContadores () {
    const cnt = q => q.then(r => (r.error ? '–' : r.count))
    const base = () => sb().from('ef_revisiones').select('id', { count: 'exact', head: true })
    const hoy = new Date(); hoy.setHours(0, 0, 0, 0)
    const [pend, err, bor, emHoy, emi, rec, bus, cons] = await Promise.all([
      cnt(base().in('estado', ['enviada', 'en_portal'])), cnt(base().eq('estado', 'error')), cnt(base().eq('estado', 'borrador')),
      cnt(base().eq('estado', 'emitida').gte('emitida_at', hoy.toISOString())), cnt(base().eq('estado', 'emitida')),
      cnt(sb().from('ef_recuperaciones').select('id', { count: 'exact', head: true }).in('estado', ['pendiente', 'en_proceso'])),
      sb().from('ef_busquedas').select('id', { count: 'exact', head: true }).in('estado', ['pendiente', 'en_proceso']).then(r => (r.error ? 0 : r.count || 0)),
      base().in('constancia_pedida', ['pedida', 'en_portal']).then(r => (r.error ? 0 : r.count || 0))
    ]).catch(() => ['–', '–', '–', '–', '–', '–', 0, 0])
    const v = { pend, error: err, bor, hoy: emHoy, emi, rec: typeof rec === 'number' ? rec + (bus || 0) + (cons || 0) : rec }
    document.querySelectorAll('#ef-kpis [data-kpi]').forEach(b => { b.textContent = v[b.dataset.kpi] ?? '–' })
  }

  function filtrarBorradores () {
    const cards = document.querySelectorAll('#ef-borradores [data-bor]')
    const inp = document.querySelector('#ef-borradores [data-fil="bor"]')
    const q = inp ? norm(FILTRO.bor).replace(/\s+/g, '') : ''
    let n = 0
    cards.forEach(c => { const ok = !q || c.dataset.bor.replace(/\s+/g, '').includes(q); c.style.display = ok ? '' : 'none'; if (ok) n++ })
    const nb = $('ef-bor-n'); if (nb) nb.textContent = q ? `${n} de ${cards.length}` : cards.length
    const nada = $('ef-bor-nada'); if (nada) nada.style.display = q && !n ? '' : 'none'
  }

  // Constancias pedidas aparte (botón "Pedir constancia"). CONS_OK = ya se corrió el SQL.
  const COLS_CP = ', constancia_pedida, constancia_pedida_at, constancia_pedida_por_nombre, constancia_error'
  let CONS_OK = false, CONS_PED = {}
  const COLS = 'id, placa, formulario, resultado, estado, revision_ihtt, error_msg, realizado_por_nombre, editado_por_nombre, reemplaza_ihtt, reemplazada_por_ihtt, pdf_comprobante, pdf_constancia, constancia_num, emitida_at, created_at, updated_at, bot_pc, pdf_visto_at, pdf_visto_por_nombre, constancia, propietario_nombre, impresiones, impreso_at, impreso_por_nombre, impreso_cliente'
  let NREC = 0   // para que una búsqueda vieja no pise a una nueva
  async function cargarRecientes () {
    const box = $('ef-recientes'); if (!box) return
    const n = ++NREC
    const hay = !!(FILTRO.q || FILTRO.estado || FILTRO.desde || FILTRO.hasta)
    // "Todas": las de la tablet (emitidas/anuladas) y las recuperadas del portal,
    // juntas por orden de carga (emitida_at / lista_at). Se piden las primeras
    // (página+1)*10 de cada tabla y se mezclan aquí.
    const modo = FILTRO.estado
    const q = FILTRO.q.trim().replace(/[^A-Za-z0-9-]/g, '')
    const desde = FILTRO.desde ? new Date(FILTRO.desde + 'T00:00:00').toISOString() : null
    const hasta = FILTRO.hasta ? new Date(new Date(FILTRO.hasta + 'T00:00:00').getTime() + 864e5).toISOString() : null
    const filtrar = (qy, campo) => {
      if (q) qy = qy.or(`placa_norm.ilike.%${q.replace(/-/g, '').toUpperCase()}%,revision_ihtt.ilike.%${q}%,constancia_num.ilike.%${q}%`)
      if (desde) qy = qy.gte(campo, desde)
      if (hasta) qy = qy.lt(campo, hasta)
      return qy.order(campo, { ascending: false, nullsFirst: false })
    }
    // Emitidas/anuladas van por fecha de emisión; las demás (aún en cola) por fecha de creación.
    const tab = est => filtrar(est.length > 1 ? sb().from('ef_revisiones').select(COLS, { count: 'exact' }).in('estado', est)
      : sb().from('ef_revisiones').select(COLS, { count: 'exact' }).eq('estado', est[0]),
      est.every(e => e === 'emitida' || e === 'anulada') ? 'emitida_at' : 'created_at')
    const recs = () => filtrar(sb().from('ef_recuperaciones').select(COLS_REC, { count: 'exact' }).eq('estado', 'lista'), 'lista_at')
    const a0 = PAG * POR_PAG, a1 = a0 + POR_PAG - 1
    let data = [], error = null, count = 0
    if (modo === '') {
      const [a, b] = await Promise.all([tab(['emitida', 'anulada']).range(0, a1), recs().range(0, a1)])
      error = a.error
      const filas = (a.data || []).map(r => Object.assign(r, { _f: r.emitida_at || r.created_at }))
        .concat(b.error ? [] : (b.data || []).map(r => Object.assign(r, { _rec: true, _f: r.lista_at || r.created_at })))
      filas.sort((x, y) => new Date(y._f) - new Date(x._f))
      data = filas.slice(a0, a1 + 1); count = (a.count || 0) + (b.error ? 0 : (b.count || 0))
    } else {
      const r = await (modo === 'recup' ? recs() : tab(modo === 'tablet' ? ['emitida', 'anulada'] : [modo])).range(a0, a1)
      error = r.error; data = (r.data || []).map(x => Object.assign(x, { _rec: modo === 'recup' })); count = r.count || 0
    }
    if (n !== NREC || !$('ef-recientes')) return
    const total = count
    const h = $('ef-h-rec'); if (h) h.textContent = hay ? `Resultado del filtro (${total})` : `Historial · emitidas y recuperadas (${total})`
    const pag = $('ef-pag')
    if (error) { poner('ef-recientes', `<div class="ef-card">⚠️ ${esc(error.message)}</div>`); if (pag) pag.innerHTML = ''; return }
    if (!data.length && PAG > 0) { PAG = 0; return cargarRecientes() }   // la página quedó vacía (cambió el filtro)
    if (!data.length) {
      poner('ef-recientes', `<div class="ef-card" style="color:var(--text3)">${hay ? 'Ninguna revisión con ese filtro.' : 'Todavía no hay revisiones emitidas.'}</div>`)
      if (pag) pag.innerHTML = ''
      return
    }
    poner('ef-recientes', data.map(r => r._rec ? tarjetaRecup(r) : tarjeta(r)).join(''))
    const paginas = Math.max(1, Math.ceil(total / POR_PAG))
    if (pag) {
      pag.innerHTML = `<div class="ef-pagbar"><span>Mostrando ${PAG * POR_PAG + 1}–${PAG * POR_PAG + data.length} de ${total}</span>
        <div><button class="btn btn-ghost" data-act="pag" data-p="${PAG - 1}" ${PAG === 0 ? 'disabled' : ''}>← Anterior</button>
        <span>Página ${PAG + 1} de ${paginas}</span>
        <button class="btn btn-ghost" data-act="pag" data-p="${PAG + 1}" ${PAG + 1 >= paginas ? 'disabled' : ''}>Siguiente →</button></div></div>`
    }
  }

  // ── Recuperar PDF de revisiones pasadas (los baja el bot de la PC) ──────────
  const COLS_REC = 'id, placa, tipo, revision_ihtt, estado, error_msg, aviso, fecha_inspeccion, pdf_comprobante, pdf_constancia, constancia_num, pedido_por_nombre, created_at, lista_at'
  const SEL_REC = new Set()                      // revisiones marcadas con "Recuperar PDF"
  const CONSULTA = { placa: '', lista: null, busq: null, busqOk: false }   // la consulta de placa de la lista
  const COLS_BUSQ = 'id, placa, estado, encontradas, nuevas, error_msg, pedido_por_nombre, created_at, updated_at, lista_at'
  const botonesPdf = x => (x.pdf_comprobante || x.pdf_constancia) ? `<div class="ef-pdf">
      ${x.pdf_comprobante ? `<button class="btn btn-ghost" data-act="pdf" data-path="${esc(x.pdf_comprobante)}">📄 Comprobante</button>` : ''}
      ${x.pdf_constancia ? `<button class="btn btn-ghost" data-act="pdf" data-path="${esc(x.pdf_constancia)}">📄 Constancia${x.constancia_num ? ' ' + esc(x.constancia_num) : ''}</button>` : ''}
    </div>` : ''

  // Pie de la consulta: pedirle al bot que busque la placa en Consulta del portal
  // (para revisiones que no están en el Excel ni en CONTAMAX).
  function pieBusqueda (c, vacia) {
    if (!c || !c.busqOk || !c.placa) return ''
    const b = c.busq
    if (b && (b.estado === 'pendiente' || b.estado === 'en_proceso')) {
      return `<div style="margin-top:10px;font-size:12px;color:var(--text2)"><span class="ef-badge ef-b-${b.estado}">${b.estado === 'pendiente' ? '🔎 búsqueda pedida al bot' : '🔎 buscando…'}</span>
        <span style="color:var(--text3)">El bot la busca en el portal la próxima vez que corra.</span></div>`
    }
    // Ya se buscó: se muestra la respuesta del portal y no se vuelve a pedir.
    if (b && b.estado === 'lista') {
      return `<div style="font-size:12px;color:var(--text3);margin-top:8px">🔎 El bot la buscó en el portal ${fechaCorta(b.lista_at)} (pedido por ${esc(b.pedido_por_nombre || '')}): ${
        b.encontradas ? `${b.encontradas} revisión(es), ${b.nuevas} nueva(s).` : '<b style="color:var(--text2)">el portal no tiene ninguna revisión de esta placa.</b>'}</div>`
    }
    if (b && b.estado === 'error') {
      return `<div class="ef-err" style="font-size:12px;margin-top:8px">🔎 La búsqueda en el portal falló (${fechaCorta(b.updated_at || b.created_at)}): ${esc(b.error_msg || '')}</div>`
    }
    return `<button class="btn ${vacia ? 'btn-gold' : 'btn-ghost'}" data-act="buscar-portal" data-placa="${esc(c.placa)}" style="width:100%;margin-top:8px">
      🔎 ${vacia ? 'Pedir al bot que la busque en el portal' : '¿Falta alguna? Pedir al bot que busque la placa en el portal'}</button>`
  }

  function htmlIhtt (lista, c) {
    if (!lista || !lista.length) return '<div style="font-size:12px;color:var(--text3);margin-top:8px">No hay revisiones del IHTT de esta placa en CONTAMAX.</div>' + pieBusqueda(c, true)
    const filas = lista.map(x => {
      let der
      if (x.pdf_comprobante) der = botonesPdf(x)
      else if (x.recup_estado === 'pendiente' || x.recup_estado === 'en_proceso') der = `<span class="ef-badge ef-b-${x.recup_estado}">${x.recup_estado === 'pendiente' ? 'pedido al bot' : 'bajando…'}</span>`
      else {
        der = `<label class="ef-rec"><input type="checkbox" data-recup="${esc(x.revision)}" ${SEL_REC.has(x.revision) ? 'checked' : ''}> Recuperar PDF</label>`
        if (x.recup_estado === 'error') der = `<div style="text-align:right">${der}<div class="ef-err" style="font-size:11px">Falló: ${esc(x.recup_error || '')}</div></div>`
      }
      return `<div class="ef-ih-row"><div><b style="font-family:var(--mono)">${esc(x.revision)}</b> <small style="color:var(--text3)">${esc(x.resultado || '')}</small><br>
        <small style="color:var(--text3)">${esc(x.tipo || '')}${x.fecha ? ' · ' + esc(x.fecha) : ''}</small></div><div>${der}</div></div>`
    }).join('')
    const n = lista.filter(x => SEL_REC.has(x.revision)).length
    const hayQuePedir = lista.some(x => !x.pdf_comprobante && !['pendiente', 'en_proceso'].includes(x.recup_estado))
    return `<div class="ef-ih"><div style="font-size:12px;font-weight:700;color:var(--text2)">Revisiones en el IHTT (${lista.length})</div>${filas}
      ${hayQuePedir ? `<button class="btn btn-gold" data-act="pedir-recup" style="width:100%;margin-top:8px" ${n ? '' : 'disabled'}>📥 Pedir PDF al bot (${n})</button>` : ''}${pieBusqueda(c, false)}</div>`
  }

  async function pedirBusqueda (placa) {
    const { data, error } = await sb().rpc('ef_pedir_busqueda', { p_placa: placa })
    if (error) { toast('No se pudo pedir: ' + error.message, 'error'); return }
    toast(data ? `Listo: el bot busca ${placa} en el portal la próxima vez que corra y baja sus PDF.` : `${placa} ya estaba pedida.`)
    CONSULTA.placa = ''; CONSULTA.lista = null; CONSULTA.busq = null
    const y = window.scrollY; await renderLista(); window.scrollTo(0, y)
  }

  function tarjetaBusq (b) {
    const LB = { pendiente: 'pedida al bot', en_proceso: 'buscando…', error: 'falló' }
    return `
      <div class="ef-card ef-row"><div>
        <b class="ef-big" style="font-size:17px">${esc(b.placa)}</b> <small style="color:var(--text3)">🔎 buscar en el portal</small><br>
        <small style="color:var(--text3)">pedido por ${esc(b.pedido_por_nombre || '')} · ${fechaCorta(b.created_at)}</small>
        ${b.estado === 'error' && b.error_msg ? `<div class="ef-err">${esc(b.error_msg)}</div>` : ''}
      </div><div style="display:flex;flex-direction:column;align-items:flex-end;gap:6px">
        <span class="ef-badge ef-b-${esc(b.estado)}">${esc(LB[b.estado] || b.estado)}</span>
      </div></div>`
  }

  function contarSel () {
    document.querySelectorAll('#view-ef-ihtt [data-act="pedir-recup"]').forEach(b => {
      const caja = b.closest('.ef-ih')
      const n = caja ? [...caja.querySelectorAll('[data-recup]')].filter(c => c.checked).length : 0
      b.disabled = !n; b.textContent = `📥 Pedir PDF al bot (${n})`
    })
  }

  async function consultarIhtt () {
    const inp = $('ef-cons-placa'); const placa = (inp ? inp.value : '').toUpperCase().replace(/[^A-Z0-9]/g, '')
    if (placa.length < 6) { toast('Escribí la placa completa', 'error'); return }
    const box = $('ef-cons-res'); if (box) box.innerHTML = '<div style="color:var(--text3);padding:8px 0">Consultando…</div>'
    const { data, error } = await sb().rpc('ef_ihtt_por_placa', { p_placa: placa })
    if (error) { if (box) box.innerHTML = `<div class="ef-err">${esc(error.message)}</div>`; return }
    // ¿Ya se le pidió al bot que la busque en el portal? (la tabla puede no existir aún)
    const bq = await sb().from('ef_busquedas').select(COLS_BUSQ).eq('placa_norm', placa).order('created_at', { ascending: false }).limit(1)
    CONSULTA.placa = placa; CONSULTA.lista = data || []; CONSULTA.busq = bq.error ? null : ((bq.data || [])[0] || null)
    CONSULTA.busqOk = !bq.error
    if ($('ef-cons-res')) $('ef-cons-res').innerHTML = htmlIhtt(CONSULTA.lista, CONSULTA)
  }

  async function pedirRecuperacion (revs) {
    if (!revs.length) return
    const { data, error } = await sb().rpc('ef_pedir_recuperacion', { p_revisiones: revs })
    if (error) { toast('No se pudo pedir: ' + error.message, 'error'); return }
    revs.forEach(r => SEL_REC.delete(r))
    toast(data ? `Listo: ${data} PDF pedido(s). El bot los baja la próxima vez que corra.` : 'Ya estaban pedidos o ya tienen PDF')
    if (VISTA === 'form' && R && R.historial) {
      const r2 = await sb().rpc('ef_ihtt_por_placa', { p_placa: R.placa })
      if (!r2.error) { R.historial.lista = r2.data || []; const y = window.scrollY; renderForm(); window.scrollTo(0, y) }
    } else {
      // Ya se pidió: la consulta se limpia (lo pedido queda abajo en "PDF pedidos al bot").
      CONSULTA.placa = ''; CONSULTA.lista = null
      const y = window.scrollY; await renderLista(); window.scrollTo(0, y)
    }
  }

  function tarjetaRecup (r) {
    const LR = { pendiente: 'pedido al bot', en_proceso: 'bajando…', lista: 'recuperada', error: 'con error' }
    return `
      <div class="ef-card ef-row"><div>
        <b class="ef-big" style="font-size:17px">${esc(r.placa)}</b> <small style="color:var(--text3)">recuperada del portal</small><br>
        <small style="color:var(--text3)">${esc(r.tipo || '')} · pedido por ${esc(r.pedido_por_nombre || '')} · ${r.lista_at ? 'recuperada ' + fechaCorta(r.lista_at) : fechaCorta(r.created_at)}${r.fecha_inspeccion ? ' · inspección ' + esc(r.fecha_inspeccion) : ''}</small>
        <div style="font-family:var(--mono);font-size:13px;margin-top:3px">${esc(r.revision_ihtt)}</div>
        ${r.estado === 'error' && r.error_msg ? `<div class="ef-err">${esc(r.error_msg)}</div>` : ''}
        ${r.aviso ? `<div style="color:var(--amber-fg);font-size:12px;margin-top:2px">⚠ ${esc(r.aviso)}</div>` : ''}
        ${botonesPdf(r)}
      </div><div style="display:flex;flex-direction:column;align-items:flex-end;gap:6px">
        <span class="ef-badge ef-b-${esc(r.estado)}">${esc(LR[r.estado] || r.estado)}</span>
        ${r.estado === 'error' ? `<button class="btn btn-ghost" data-act="reintentar-recup" data-rev="${esc(r.revision_ihtt)}" style="padding:6px 12px">↻ Reintentar</button>` : ''}
      </div></div>`
  }

  const datosImp = r => `data-rev="${esc(r.id)}" data-placa="${esc(r.placa)}"`

  function tarjeta (r) {
    // Emitida y nadie abrió el comprobante todavía: dorada, para que la entreguen.
    const sinVer = r.estado === 'emitida' && r.pdf_comprobante && !r.pdf_visto_at
    // Constancia pedida aparte (en el historial la fila no trae esas columnas: se busca en CONS_PED).
    const cp = (r.constancia_pedida !== undefined ? r : CONS_PED[r.id]) || {}
    const pedible = CONS_OK && r.estado === 'emitida' && !r.pdf_constancia && !r.constancia && !cp.constancia_pedida
    // Historial: solo el reloj, a la par de Corregir (o de Ver/Editar si no hay Corregir).
    const conCorregir = r.estado === 'emitida' && esAdmin()
    const reloj = `<button class="btn btn-ghost" data-act="historial" data-id="${esc(r.id)}" style="padding:6px 9px" title="Historial de esta revisión" aria-label="Historial">🕘</button>`
    const abrir = ['enviada', 'error'].includes(r.estado) ? `<button class="btn btn-ghost" data-act="editar" data-id="${esc(r.id)}" style="padding:6px 12px">✏️ Editar</button>`
      : ['en_portal', 'emitida', 'anulada'].includes(r.estado) ? `<button class="btn btn-ghost" data-act="ver" data-id="${esc(r.id)}" style="padding:6px 12px">👁 Ver</button>` : ''
    return `
      <div class="ef-card ef-row${sinVer ? ' ef-sinver' : ''}"><div>
        ${r._pos ? `<span class="ef-badge" style="background:var(--gold-soft);color:var(--gold);margin-right:6px">${r._pos}º</span>` : ''}<b class="ef-big" style="font-size:17px">${esc(r.placa)}</b> <small style="color:var(--text3)">${esc(r.resultado)}</small><br>
        <small style="color:var(--text3)">${esc(r.formulario)} · ${esc(r.realizado_por_nombre || '')} · ${r.emitida_at && ['emitida', 'anulada'].includes(r.estado) ? 'emitida ' + fechaCorta(r.emitida_at) : fechaCorta(r.created_at)}</small>
        ${r.revision_ihtt ? `<div style="font-family:var(--mono);font-size:13px;margin-top:3px">${esc(r.revision_ihtt)}</div>` : ''}
        ${sinVer ? `<div class="ef-sinver-aviso">● Nadie lo ha impreso: tocá Comprobante, anotá el cliente e imprimilo</div>` : ''}
        ${r.impresiones > 0 ? `<div style="color:var(--text3);font-size:12px;margin-top:2px">🖨 Impreso${r.impresiones > 1 ? ' ' + r.impresiones + ' veces' : ''} · ${r.impresiones > 1 ? 'último ' : ''}para ${esc(r.impreso_cliente || '')} · ${esc(r.impreso_por_nombre || '')} · ${fechaCorta(r.impreso_at)}</div>` : ''}
        ${!(r.impresiones > 0) && r.estado === 'emitida' && r.pdf_visto_at && r.pdf_visto_por_nombre && r.pdf_visto_por_nombre[0] !== '(' ? `<div style="color:var(--text3);font-size:12px;margin-top:2px">👁 Visto por ${esc(r.pdf_visto_por_nombre)} · ${fechaCorta(r.pdf_visto_at)}</div>` : ''}
        ${r.estado === 'error' && r.error_msg ? `<div class="ef-err">${esc(r.error_msg)}</div>` : ''}
        ${r.reemplaza_ihtt ? `<div style="color:var(--text3);font-size:12px;margin-top:2px">🔁 Corrige a ${esc(r.reemplaza_ihtt)}</div>` : ''}
        ${r.reemplazada_por_ihtt ? `<div style="color:var(--text3);font-size:12px;margin-top:2px">Reemplazada por ${esc(r.reemplazada_por_ihtt)}</div>` : ''}
        ${r.editado_por_nombre ? `<div style="color:var(--text3);font-size:12px;margin-top:2px">✏️ Editada por ${esc(r.editado_por_nombre)}</div>` : ''}
        ${r.pdf_comprobante || r.pdf_constancia ? `<div class="ef-pdf">
          ${r.pdf_comprobante ? `<button class="btn ${sinVer ? 'btn-gold' : 'btn-ghost'}" data-act="imprimir" data-doc="comprobante" ${datosImp(r)} data-path="${esc(r.pdf_comprobante)}">📄 Comprobante</button>` : ''}
          ${r.pdf_constancia ? `<button class="btn btn-ghost" data-act="imprimir" data-doc="constancia" ${datosImp(r)} data-path="${esc(r.pdf_constancia)}">📄 Constancia${r.constancia_num ? ' ' + esc(r.constancia_num) : ''}</button>` : ''}
        </div>` : ''}
        ${cp.constancia_pedida === 'pedida' ? `<div style="color:var(--purple-fg);font-size:12px;margin-top:4px">📄 Constancia pedida al bot${cp.constancia_pedida_por_nombre ? ' por ' + esc(cp.constancia_pedida_por_nombre) : ''}${cp.constancia_pedida_at ? ' · ' + fechaCorta(cp.constancia_pedida_at) : ''}: la llena la próxima vez que corra.</div>` : ''}
        ${cp.constancia_pedida === 'en_portal' ? `<div style="color:var(--purple-fg);font-size:12px;margin-top:4px">📄 El bot está llenando la constancia en el portal${cp.bot_pc ? ' (' + esc(cp.bot_pc) + ')' : ''}…</div>` : ''}
        ${cp.constancia_pedida === 'error' ? `<div class="ef-err">📄 Constancia: ${esc(cp.constancia_error || 'falló')}</div>` : ''}
      </div><div style="display:flex;flex-direction:column;align-items:flex-end;gap:6px">
        <span class="ef-badge ef-b-${esc(r.estado)}">${esc(LBL[r.estado] || r.estado)}</span>
        ${r.estado === 'en_portal' && r.bot_pc ? `<small style="color:var(--text3);font-size:11px">🤖 ${esc(r.bot_pc)}</small>` : ''}
        ${r._pos > 1 ? `<button class="btn btn-ghost" data-act="primero" data-id="${esc(r.id)}" data-placa="${esc(r.placa)}" style="padding:6px 12px" title="El bot la llena antes que las demás">⬆ Primero</button>` : ''}
        ${!conCorregir ? `<div style="display:flex;gap:6px">${abrir}${reloj}</div>` : abrir}
        ${pedible ? `<button class="btn btn-ghost" data-act="constancia-pedir" data-id="${esc(r.id)}" data-placa="${esc(r.placa)}" data-ftt="${esc(r.revision_ihtt || '')}" style="padding:6px 12px" title="El bot llena Constancias → Nueva Constancia con los datos de esta revisión">📄 Pedir constancia</button>` : ''}
        ${cp.constancia_pedida === 'error' ? `<button class="btn btn-ghost" data-act="constancia-pedir" data-id="${esc(r.id)}" data-placa="${esc(r.placa)}" data-ftt="${esc(r.revision_ihtt || '')}" style="padding:6px 12px">↻ Reintentar constancia</button>` : ''}
        ${['pedida', 'error'].includes(cp.constancia_pedida) ? `<button class="btn btn-ghost" data-act="constancia-cancelar" data-id="${esc(r.id)}" data-placa="${esc(r.placa)}" style="padding:6px 12px">✕ Quitar pedido</button>` : ''}
        ${conCorregir ? `<div style="display:flex;gap:6px"><button class="btn btn-ghost" data-act="corregir" data-id="${esc(r.id)}" style="padding:6px 12px">🔁 Corregir</button>${esSuper() ? `<button class="btn btn-ghost" data-act="anular" data-id="${esc(r.id)}" data-placa="${esc(r.placa)}" data-ftt="${esc(r.revision_ihtt || '')}" style="padding:6px 10px;color:var(--red-fg)" title="Ya se canceló en el portal y no se hace otra en su lugar">⛔ Anular</button>` : ''}${reloj}</div>` : ''}
      </div></div>`
  }

  // ── HISTORIAL de una revisión: lo anotado por la base (ef_eventos) y, para lo
  //    de antes de esa bitácora, lo que se sabe por las fechas de la fila.
  async function verHistorial (id) {
    cerrarHist()
    const m = document.createElement('div')
    m.id = 'ef-modal-hist'
    m.setAttribute('data-act', 'cerrar-hist')
    m.style.cssText = 'position:fixed;inset:0;z-index:9999;background:rgba(0,0,0,.6);display:flex;align-items:center;justify-content:center;padding:14px'
    m.innerHTML = `<div class="ef-card" style="width:100%;max-width:560px;max-height:85vh;overflow:auto;margin:0"><div style="color:var(--text3)">Cargando historial…</div></div>`
    $('view-ef-ihtt').appendChild(m)
    const [fr, ev] = await Promise.all([
      sb().from('ef_revisiones').select('id, placa, formulario, estado, revision_ihtt, created_at, realizado_por_nombre, editado_at, editado_por_nombre, emitida_at, constancia_num, pdf_visto_at, pdf_visto_por_nombre, reemplaza_ihtt, reemplazada_por_ihtt, error_msg, bot_pc, constancia_pedida_at, constancia_pedida_por_nombre').eq('id', id).maybeSingle(),
      sb().from('ef_eventos').select('at, tipo, texto, por').eq('revision_id', id).order('at', { ascending: true }).order('id', { ascending: true })
    ])
    const caja = m.firstElementChild; if (!caja || !$('ef-modal-hist')) return
    if (fr.error || !fr.data) { caja.innerHTML = `<div class="ef-err">No se pudo leer: ${esc((fr.error && fr.error.message) || 'no existe')}</div>`; return }
    const r = fr.data, log = ev.error ? [] : (ev.data || [])
    const hay = t => log.some(e => e.tipo === t || e.tipo.startsWith(t + ':') || (t === 'creada' && e.tipo === 'creada'))
    const items = log.map(e => ({ at: e.at, texto: e.texto, por: e.por }))
    // Lo de antes de la bitácora, deducido de la fila.
    if (!hay('creada')) items.push({ at: r.created_at, texto: r.reemplaza_ihtt ? `Llenada (corrige a ${r.reemplaza_ihtt})` : 'Llenada en la tablet', por: r.realizado_por_nombre })
    if (r.editado_at && !hay('editada')) items.push({ at: r.editado_at, texto: 'Editada (última vez)', por: r.editado_por_nombre })
    if (r.emitida_at && !log.some(e => e.tipo === 'estado:emitida')) items.push({ at: r.emitida_at, texto: 'Emitida en el IHTT' + (r.revision_ihtt ? ' · ' + r.revision_ihtt : '') + (r.constancia_num ? ' · constancia ' + r.constancia_num : ''), por: r.bot_pc ? `Bot (${r.bot_pc})` : 'Bot' })
    if (r.pdf_visto_at && !hay('visto') && r.pdf_visto_por_nombre && r.pdf_visto_por_nombre[0] !== '(') items.push({ at: r.pdf_visto_at, texto: 'Abrió el comprobante', por: r.pdf_visto_por_nombre })
    if (r.constancia_pedida_at && !log.some(e => e.texto.startsWith('Constancia pedida'))) items.push({ at: r.constancia_pedida_at, texto: 'Constancia pedida al bot', por: r.constancia_pedida_por_nombre })
    items.sort((a, b) => new Date(a.at) - new Date(b.at))
    caja.innerHTML = `<div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;margin-bottom:10px">
        <div><b class="ef-big" style="font-size:18px">${esc(r.placa)}</b> <span class="ef-badge ef-b-${esc(r.estado)}">${esc(LBL[r.estado] || r.estado)}</span><br>
          <small style="color:var(--text3)">${esc(r.formulario || '')}${r.revision_ihtt ? ' · ' + esc(r.revision_ihtt) : ''}</small></div>
        <button class="btn btn-ghost" data-act="cerrar-hist" style="padding:6px 12px">✕</button></div>
      ${items.map(e => `<div style="display:flex;gap:10px;padding:8px 0;border-top:1px solid var(--border)">
        <small style="color:var(--text3);white-space:nowrap;min-width:104px">${fechaCorta(e.at)}</small>
        <div style="font-size:13px">${esc(e.texto)}${e.por ? `<br><small style="color:var(--text3)">${esc(e.por)}</small>` : ''}</div></div>`).join('')}
      ${r.estado === 'error' && r.error_msg && !log.length ? `<div class="ef-err" style="margin-top:6px">${esc(r.error_msg)}</div>` : ''}
      ${r.reemplazada_por_ihtt && !log.some(e => e.tipo === 'estado:anulada') ? `<div style="color:var(--text3);font-size:12px;margin-top:6px">Reemplazada por ${esc(r.reemplazada_por_ihtt)}</div>` : ''}
      ${ev.error || !log.length ? `<div style="color:var(--text3);font-size:11px;margin-top:10px">Fechas tomadas de la ficha: lo de antes del historial detallado no tiene cada paso.</div>` : ''}`
  }
  function cerrarHist () { const m = $('ef-modal-hist'); if (m) m.remove() }

  // ── IMPRIMIR: el PDF se abre solo desde aquí, diciendo para qué cliente es.
  //    Queda en el historial (quién, cuándo, cliente) y en la ficha.
  function pedirCliente (b) {
    cerrarImp()
    const doc = b.dataset.doc === 'constancia' ? 'Constancia' : 'Comprobante'
    const m = document.createElement('div')
    m.id = 'ef-modal-imp'
    m.setAttribute('data-act', 'cerrar-imp')
    m.style.cssText = 'position:fixed;inset:0;z-index:9999;background:rgba(0,0,0,.6);display:flex;align-items:center;justify-content:center;padding:14px'
    m.innerHTML = `<div class="ef-card" style="width:100%;max-width:440px;margin:0">
      <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;margin-bottom:10px">
        <div><b>🖨 ${doc} de <span class="ef-big">${esc(b.dataset.placa)}</span></b><br>
          <small style="color:var(--text3)">¿Quién se lo lleva? Si es el cliente que está en pista, poné &quot;Cliente en pista&quot;. Queda anotado en el historial.</small></div>
        <button class="btn btn-ghost" data-act="cerrar-imp" style="padding:6px 12px">✕</button></div>
      <div class="ef-f"><label class="req">Quién se lo lleva</label>
        <input class="ef-in" id="ef-imp-cli" value="" maxlength="120" autocomplete="off" placeholder="Ejemplo: Abogado Santos"></div>
      <button class="btn btn-gold" data-act="imp-ok" data-rev="${esc(b.dataset.rev)}" data-doc="${esc(b.dataset.doc)}" data-path="${esc(b.dataset.path)}" style="width:100%;margin-top:10px;padding:12px">📄 Abrir para imprimir</button></div>`
    $('view-ef-ihtt').appendChild(m)
    const inp = $('ef-imp-cli')
    inp.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); m.querySelector('[data-act="imp-ok"]').click() } })
    inp.focus(); inp.select()
  }
  function cerrarImp () { const m = $('ef-modal-imp'); if (m) m.remove() }

  // ── FORMULARIO ─────────────────────────────────────────────────────────────
  const campo = (path, lbl, req, extra = '') => {
    const v = path.split('.').reduce((o, k) => (o || {})[k], R)
    return `<div class="ef-f"><label class="${req ? 'req' : ''}">${lbl}</label>
      <input class="ef-in" data-f="${path}" value="${esc(v)}" ${extra}></div>`
  }
  const seg = (path, opciones, valor) => `<div class="ef-seg">${opciones.map(([v, l, cls]) =>
    `<button type="button" class="${String(valor) === String(v) ? 'on ' + (cls || '') : ''}" data-act="seg" data-f="${path}" data-v="${esc(v)}">${esc(l)}</button>`).join('')}</div>`

  function renderForm () {
    const root = $('ef-root'); if (!root || !R) return
    const c = C(), f = form()
    const forms = R.servicio_id ? c.orden.filter(id => c.formularios[id].s === R.servicio_id) : []
    root.innerHTML = `
      <div class="ef-row" style="margin:4px 0 6px">
        <button class="btn btn-ghost" data-act="salir">← Lista</button>
        ${R.solo_ver ? '' : `<button class="btn btn-ghost" data-act="descartar" style="color:var(--red-fg)">${R.editando ? 'Cancelar edición' : 'Descartar'}</button>`}
      </div>
      ${R.solo_ver ? `<div class="ef-card" style="border-color:var(--blue-fg, #4a90d9)">👁 <b>Solo para ver</b> · ${esc(LBL[R.estado_ver] || R.estado_ver)}${R.revision_ver ? ' · ' + esc(R.revision_ver) : ''}.
        No se puede cambiar nada${R.estado_ver === 'en_portal' ? ' mientras el bot la está llenando' : ''}. Tocá una foto para verla en grande.</div>` : ''}
      <fieldset ${R.solo_ver ? 'disabled' : ''} style="border:0;padding:0;margin:0;min-width:0">
      ${R.era_borrador ? `<div class="ef-card">📝 <b>Borrador.</b> Guardalo las veces que querás; al bot le llega solo cuando tocás <b>Enviar</b>.</div>` : ''}
      ${R.editando && !R.era_borrador ? `<div class="ef-card" style="border-color:var(--gold, #c9a227)">✏️ <b>Editando una revisión ya enviada.</b>
        Los cambios se aplican al tocar <b>Guardar cambios</b>. Si se mandó por error, <b>Pasar a borrador</b> la saca de la cola del bot.
        Si el bot la empieza a llenar antes, ya no se podrá guardar.</div>` : ''}
      ${R.reemplaza ? `<div class="ef-card" style="border-color:var(--red-fg)">🔁 <b>Corrección de ${esc(R.reemplaza.ihtt || 'una revisión emitida')}.</b>
        Se emite una revisión nueva en el portal. La anterior queda marcada como reemplazada; en el portal hay que eliminarla a mano.</div>` : ''}

      <div class="ef-h">1 · Placa y tipo de revisión</div>
      <div class="ef-card">
        <div class="ef-f"><label class="req">Placa</label>
          <div style="display:flex;gap:8px"><input class="ef-in ef-big" data-f="placa" value="${esc(R.placa)}" maxlength="8" autocapitalize="characters" autocomplete="off" placeholder="ABC1234">
          <button class="btn btn-gold" data-act="buscar" style="white-space:nowrap">Buscar historial</button></div></div>
        ${R.solo_ver ? '' : `<button type="button" class="btn btn-ghost" data-act="leer-boleta" style="width:100%;margin-top:8px">📷 Leer boleta</button>
          <small style="display:block;color:var(--text3);margin-top:4px">Tomale foto a la boleta del IP: llena placa, marca, modelo, año, color, motor, chasis, VIN, cilindraje y propietario.</small>`}
        <div id="ef-hist">${renderHist()}</div>
        <div class="ef-f" style="margin-top:12px"><label class="req">Tipo de servicio</label>
          ${seg('servicio_id', c.servicios.map(s => [s[0], s[1]]), R.servicio_id)}</div>
        ${R.servicio_id ? `<div class="ef-f" style="margin-top:12px"><label class="req">Tipo de formulario</label>
          <select class="ef-in" data-f="formulario_id"><option value="">Seleccione formulario</option>
          ${forms.map(id => `<option value="${id}" ${id === R.formulario_id ? 'selected' : ''}>${esc(c.formularios[id].d)}</option>`).join('')}</select></div>` : ''}
      </div>

      ${f ? renderUnidad() + renderChecklist() + renderFotos() + renderResultado() : ''}
      </fieldset>
      ${R.solo_ver ? '' : `<div class="ef-bar"><div class="msg" id="ef-prog"></div>
        <div style="display:flex;gap:8px;flex-shrink:0">
        <button class="btn btn-ghost" data-act="guardar-borrador" style="padding:14px 14px;font-size:15px" ${f ? '' : 'disabled'}>📝 ${R.editando && !R.era_borrador ? 'Pasar a borrador' : 'Guardar borrador'}</button>
        <button class="btn btn-gold" data-act="enviar" style="padding:14px 22px;font-size:16px" ${f ? '' : 'disabled'}>${R.editando && !R.era_borrador ? 'Guardar cambios' : R.reemplaza ? 'Enviar corrección' : 'Enviar'}</button></div></div>`}`
    actualizarProgreso()
  }

  function renderHist () {
    const h = R.historial; if (!h) return ''
    const partes = []
    if (h.tablet) partes.push(`Última en tablet: <b>${esc(h.tablet.formulario)}</b> · ${new Date(h.tablet.created_at).toLocaleDateString('es-HN')}${h.tablet.revision_ihtt ? ' · ' + esc(h.tablet.revision_ihtt) : ''}`)
    if (h.ihtt) partes.push(`En el IHTT: <b>${esc(h.ihtt.revision)}</b> · ${esc(h.ihtt.tipo)} · ${esc(h.ihtt.fecha || '')} · ${h.ihtt.veces} revisión(es) nuestras`)
    const lista = h.lista && h.lista.length ? htmlIhtt(h.lista) : ''
    if (!partes.length) return `<div class="ef-hist">Placa nueva para nosotros: no hay revisiones anteriores.${lista}</div>`
    return `<div class="ef-hist">${partes.join('<br>')}<br><small>${h.tablet ? 'Se prellenaron los datos y medidas de la última vez. Revisalos.' : 'Se prellenó el tipo y el propietario.'}</small>${lista}</div>`
  }

  function renderUnidad () {
    const c = C(), u = R.unidad
    const ejes = llevaEjes() ? `
      <div class="ef-f"><label class="req">Ejes</label>
        <select class="ef-in" data-f="unidad.ejes_id" data-rerender="1"><option value="">Seleccione</option>
        ${c.ejes.map(e => `<option value="${e[0]}" ${e[0] === u.ejes_id ? 'selected' : ''}>${e[1]}</option>`).join('')}</select></div>` : ''
    const dist = llevaEjes() && nEjes() > 1 ? `
      <div class="ef-f" style="grid-column:1/-1"><label>Distancia entre ejes (m)</label><div class="ef-grid">
      ${Array.from({ length: nEjes() - 1 }, (_, i) => i + 2).map(n => campo(`unidad.distancias.${n}`, `Ejes ${n - 1}-${n}`, true, 'inputmode="decimal"')).join('')}
      </div></div>` : ''
    // Lo que el IHTT ya sabe de la placa (marca, modelo, año, tipo, combustible, motor,
    // chasis, propietario) el portal lo rellena y lo BLOQUEA al escribir la placa: no
    // hace falta pedírselo al mecánico. Va aparte, opcional, solo para el vehículo que
    // el IHTT todavía no tiene. Lo que el IHTT nunca trae (VIN, cilindraje, capacidad,
    // medidas, ejes) y el color, que a veces falta, sí es obligatorio.
    const yaTiene = ['marca', 'modelo', 'anio', 'tipo', 'combustible_id', 'motor', 'chasis'].some(k => String(u[k] || '').trim())
      || String(R.propietario_nombre || '').trim()
    return `
      <div class="ef-h">2 · Datos que el IHTT no trae</div>
      <div class="ef-card"><div class="ef-grid">
        ${campo('unidad.vin', 'VIN', true, 'autocapitalize="characters"')}
        <div class="ef-f"><label class="req">Color</label><input class="ef-in${sugHtml('unidad.color') ? ' bad' : ''}" data-f="unidad.color" list="ef-dl-colores" value="${esc(u.color)}" autocapitalize="characters"><div data-sug="unidad.color" data-k="${esc(u.color)}">${sugHtml('unidad.color')}</div></div>
        ${campo('unidad.cilindraje', 'Cilindraje', true, 'inputmode="numeric"')}
        ${campo('unidad.capacidad', lblCapacidad(), true, 'inputmode="numeric"')}
        ${esBusInt() ? campo('unidad.asientos', 'Número de asientos', true, 'inputmode="numeric"') : ''}
        ${esCarga() ? campo('unidad.largo', 'Largo (m)', true, 'inputmode="decimal"') + campo('unidad.ancho', 'Ancho (m)', true, 'inputmode="decimal"') + campo('unidad.alto', 'Alto (m)', true, 'inputmode="decimal"') : ''}
        ${ejes}${dist}
      </div></div>

      <details class="ef-card" ${yaTiene ? 'open' : ''}>
        <summary style="cursor:pointer;font-weight:700;padding:2px 0">Solo si el IHTT no los trae
          <small style="display:block;font-weight:400;color:var(--text3);margin-top:3px">Marca, modelo, año, motor, chasis y propietario los pone el portal solo con la placa. Llenalos únicamente si el vehículo es nuevo en el IHTT.</small></summary>
        <div class="ef-grid" style="margin-top:12px">
        <div class="ef-f"><label>Marca</label><input class="ef-in${sugHtml('unidad.marca') ? ' bad' : ''}" data-f="unidad.marca" list="ef-dl-marcas" value="${esc(u.marca)}" autocapitalize="characters"><div data-sug="unidad.marca" data-k="${esc(u.marca)}">${sugHtml('unidad.marca')}</div></div>
        ${campo('unidad.modelo', 'Modelo', false)}
        <div class="ef-f"><label>Año</label><select class="ef-in" data-f="unidad.anio"><option value="">Seleccione</option>
          ${c.anios.map(a => `<option ${String(a) === String(u.anio) ? 'selected' : ''}>${a}</option>`).join('')}</select></div>
        ${campo('unidad.tipo', 'Tipo (ej. CAMION FURGON)', false)}
        <div class="ef-f"><label>Combustible</label><select class="ef-in" data-f="unidad.combustible_id"><option value="">Seleccione</option>
          ${c.combustibles.map(x => `<option value="${x[0]}" ${x[0] === u.combustible_id ? 'selected' : ''}>${esc(x[1])}</option>`).join('')}</select></div>
        ${campo('unidad.motor', 'Motor', false)}
        ${campo('unidad.chasis', 'Chasis', false)}
        ${campo('propietario_rtn', 'RTN del propietario', false, 'inputmode="numeric" maxlength="14"')}
        ${campo('propietario_nombre', 'Nombre del propietario', false, 'autocapitalize="characters"')}
        </div>
      </details>
      <datalist id="ef-dl-marcas">${c.marcas.map(m => `<option value="${esc(m[1])}">`).join('')}</datalist>
      <datalist id="ef-dl-colores">${c.colores.map(m => `<option value="${esc(m[1])}">`).join('')}</datalist>`
  }

  function renderChecklist () {
    const f = form()
    return `<div class="ef-h">3 · Revisión (${f.cats.reduce((n, c) => n + c.it.length, 0)} puntos)</div>
      ${f.cats.map(cat => {
        const hechos = cat.it.filter(i => R.checklist[i[0]] != null).length
        return `<div class="ef-cat ${hechos === cat.it.length ? 'ok' : ''}" id="ef-cat-${cat.id}">
          <div class="ef-cat-h" data-act="cat" data-cat="${cat.id}"><b>${esc(cat.d)}</b>
            <span class="ef-cnt" id="ef-cnt-${cat.id}">${hechos}/${cat.it.length}</span></div>
          <div class="ef-cat-b">
            <button class="btn btn-ghost" style="width:100%;margin-bottom:4px" data-act="todo" data-cat="${cat.id}">✓ Todo “${esc(f.op[0][1])}” en esta sección</button>
            ${cat.it.map(([id, d]) => `<div class="ef-it"><p>${esc(d)}</p>
              <div class="ef-seg" data-item="${id}">${f.op.map(([v, l], k) =>
                `<button type="button" class="${R.checklist[id] === v ? 'on v' + k : ''}" data-act="item" data-item="${id}" data-v="${v}" data-k="${k}">${esc(l)}</button>`).join('')}</div></div>`).join('')}
          </div></div>`
      }).join('')}`
  }

  // Celular: pantalla táctil y angosta. Ahí el botón de foto pregunta Cámara o
  // Galería con una hoja propia: el Samsung, sin capture, abre solo la galería,
  // y en iPhone capture no deja llegar al carrete. En la tablet, cámara directo.
  function esCelular () {
    const corto = Math.min(screen.width, screen.height)
    return matchMedia('(pointer: coarse)').matches && corto < 600
  }

  // Abre la cámara o la galería con un campo temporal. Se llama en el mismo
  // toque (sin await antes), si no el navegador lo bloquea.
  function abrirSelector (camara, alElegir) {
    const inp = document.createElement('input')
    inp.type = 'file'; inp.accept = 'image/*'
    if (camara) inp.setAttribute('capture', 'environment')
    inp.onchange = () => { const f = inp.files && inp.files[0]; if (f) alElegir(f) }
    inp.click()
  }
  function cerrarHoja () { const m = $('ef-hoja'); if (m) m.remove() }
  function elegirFoto (titulo, alElegir) {
    if (!esCelular()) { abrirSelector(true, alElegir); return }
    cerrarHoja()
    const m = document.createElement('div'); m.id = 'ef-hoja'
    m.style.cssText = 'position:fixed;inset:0;z-index:60;background:rgba(0,0,0,.55);display:flex;align-items:flex-end'
    m.innerHTML = `<div style="background:var(--bg2);width:100%;padding:16px 16px 24px;border-radius:16px 16px 0 0;display:flex;flex-direction:column;gap:10px">
      <b style="font-size:15px;color:var(--text)">${esc(titulo)}</b>
      <button type="button" class="btn btn-gold" data-hoja="cam" style="padding:14px;font-size:16px">📷 Tomar con la cámara</button>
      <button type="button" class="btn btn-ghost" data-hoja="gal" style="padding:14px;font-size:16px">🖼 Elegir de la galería</button>
      <button type="button" class="btn btn-ghost" data-hoja="x" style="padding:10px">Cancelar</button></div>`
    m.addEventListener('click', ev => {
      const b = ev.target.closest('[data-hoja]')
      if (!b && ev.target !== m) return
      cerrarHoja()
      if (b && b.dataset.hoja !== 'x') abrirSelector(b.dataset.hoja === 'cam', alElegir)
    })
    document.body.appendChild(m)
  }

  async function ponerFoto (id, file) {
    try {
      const blob = await comprimir(file)
      if (FOTOS[id]) URL.revokeObjectURL(FOTOS[id].url)
      FOTOS[id] = { blob, url: URL.createObjectURL(blob) }
      if (R.fotos_orig) delete R.fotos_orig[id]   // foto nueva: hay que subirla
      const y = window.scrollY; renderForm(); window.scrollTo(0, y); guardarBorrador()
    } catch (e) { toast(e.message || String(e), 'error') }
  }

  // ── Leer la boleta del IP con la cámara ─────────────────────────────────────
  // La foto va a la función de Supabase (código en supabase/functions/ef-leer-boleta), que la lee con Claude y
  // devuelve los datos del vehículo. Solo llena lo que está vacío; lo que ya
  // tenía otro valor lo avisa. La foto queda también como "Boleta de Revisión".
  const FOTO_BOLETA = 'FTO-07'
  const FN_BOLETA = 'hyper-responder'   // nombre que le quedó a la función en Supabase (no se puede cambiar)
  async function leerBoleta (file) {
    const marcar = (txt, dis) => document.querySelectorAll('#view-ef-ihtt [data-act="leer-boleta"]').forEach(b => { b.disabled = dis; b.textContent = txt })
    marcar('⏳ Leyendo boleta…', true)
    try {
      const blob = await comprimir(file)
      const b64 = await new Promise((ok, mal) => {
        const r = new FileReader()
        r.onload = () => ok(String(r.result).split(',')[1]); r.onerror = () => mal(new Error('No pude leer la foto'))
        r.readAsDataURL(blob)
      })
      const { data, error } = await sb().functions.invoke(FN_BOLETA, { body: { imagen: b64, tipo: blob.type || 'image/jpeg' } })
      if (error) {
        let m = error.message
        try { const j = await error.context.json(); if (j && j.error) m = j.error } catch (e) {}
        throw new Error(m)
      }
      const d = data && data.datos
      if (!d || !d.es_boleta) throw new Error('no parece la boleta del Instituto de la Propiedad. Tomala completa, derecha y con buena luz.')
      if (!R) return
      await aplicarBoleta(d, blob)
    } catch (e) {
      toast('No se pudo leer la boleta: ' + (e.message || e), 'error')
    } finally { marcar('📷 Leer boleta', false) }
  }

  async function aplicarBoleta (d, blob) {
    const txt = v => String(v || '').trim().toUpperCase().replace(/\s+/g, ' ')
    const solo = (v, re) => txt(v).replace(re, '')
    const placa = solo(d.placa, /[^A-Z0-9]/g)
    const avisos = []
    // Placa primero: si estaba vacía, se busca su historial (que prellena) y
    // después la boleta completa lo que haya quedado vacío.
    if (placa.length >= 6) {
      const actual = solo(R.placa, /[^A-Z0-9]/g)
      if (!actual) { R.placa = placa; await buscarHistorial() }
      else if (actual !== placa) avisos.push(`la placa de la boleta es ${placa}`)
    }
    // Marca y color: con el nombre exacto del IHTT si está en su lista (sin
    // importar barras o guiones: "AZUL/BLANCO/GRIS" = "AZUL BLANCO GRIS"); si
    // no, como viene, y la pantalla lo marca en rojo con sugerencias (no se
    // adivina: "NEGRO BLANCO GRIS" no es "NEGRO ROJO FRANJA BLANCO GRIS").
    const delCatalogo = (lista, v) => {
      if (!v) return ''
      const p = buscarPar(lista, v) || lista.find(x => norm(x[1]) === norm(v))
      return p ? p[1] : v
    }
    const chasis = solo(d.chasis, /[^A-Z0-9]/g)
    const vin = solo(d.vin, /[^A-Z0-9]/g) || (chasis.length === 17 ? chasis : '')
    const ident = solo(d.propietario_identificacion, /\D/g)
    const anio = solo(d.anio, /\D/g)
    const valores = {
      'unidad.marca': delCatalogo(C().marcas, txt(d.marca)),
      'unidad.modelo': txt(d.modelo),
      'unidad.anio': C().anios.map(String).includes(anio) ? anio : '',
      'unidad.tipo': txt(d.tipo),
      'unidad.color': delCatalogo(C().colores, txt(d.color)),
      'unidad.motor': solo(d.motor, /[^A-Z0-9]/g),
      'unidad.chasis': chasis,
      'unidad.vin': vin,
      'unidad.cilindraje': solo(d.cilindraje, /\D/g),
      propietario_nombre: txt(d.propietario_nombre),
      propietario_rtn: ident.length === 14 ? ident : ''
    }
    const nombres = { 'unidad.marca': 'marca', 'unidad.modelo': 'modelo', 'unidad.anio': 'año', 'unidad.tipo': 'tipo', 'unidad.color': 'color', 'unidad.motor': 'motor', 'unidad.chasis': 'chasis', 'unidad.vin': 'VIN', 'unidad.cilindraje': 'cilindraje', propietario_nombre: 'propietario', propietario_rtn: 'RTN del propietario' }
    let n = 0
    const cambiados = []
    const alnum = t => t.replace(/[^A-Z0-9]/g, '')
    for (const [path, v] of Object.entries(valores)) {
      if (!v) continue
      const ahora = String(path.split('.').reduce((o, k) => (o || {})[k], R) || '').trim().toUpperCase()
      if (!ahora) { setPath(path, v); n++ }
      else if (alnum(ahora) === alnum(v)) { if (ahora !== v) setPath(path, v) }   // mismo dato, escrito como en la lista del IHTT
      else if (path === 'unidad.vin' && alnum(ahora).length !== 17 && v.length === 17) {
        setPath(path, v); cambiados.push(`VIN ${ahora} → ${v}`)   // un VIN que no tiene 17 caracteres está mal
      } else avisos.push(`${nombres[path]}: la boleta dice ${v}`)
    }
    if (!FOTOS[FOTO_BOLETA]) {   // la misma foto sirve de "Boleta de Revisión"
      FOTOS[FOTO_BOLETA] = { blob, url: URL.createObjectURL(blob) }
      if (R.fotos_orig) delete R.fotos_orig[FOTO_BOLETA]
    }
    const y = window.scrollY; renderForm(); window.scrollTo(0, y); guardarBorrador()
    toast(n ? `Boleta leída: llené ${n} dato(s). Revisalos contra la boleta.` : 'Boleta leída: no había datos vacíos que llenar.', 'success')
    if (cambiados.length) toast('Corregí con la boleta: ' + cambiados.join(' · '), 'success')
    if (avisos.length) toast('Distinto a lo que ya estaba (no lo cambié): ' + avisos.join(' · '), 'error')
  }

  function renderFotos () {
    const f = form()
    return `<div class="ef-h">4 · Fotografías (${f.fotos.length})</div>
      <div class="ef-card">${f.fotos.map(([id, d], i) => `
        <div class="ef-foto">
          ${FOTOS[id] ? `<img src="${FOTOS[id].url}" alt="${esc(d)}" data-act="ver-foto" data-foto-id="${id}" data-titulo="${i + 1}. ${esc(d)}" style="cursor:zoom-in">` : '<div class="ph">📷</div>'}
          <span>${i + 1}. ${esc(d)}</span>
          ${R.solo_ver ? '' : esCelular()
            ? `<button type="button" class="btn ${FOTOS[id] ? 'btn-ghost' : 'btn-gold'}" data-act="foto-elegir" data-foto-id="${id}" data-titulo="${esc(d)}">${FOTOS[id] ? 'Cambiar' : 'Tomar'}</button>`
            : `<label class="btn ${FOTOS[id] ? 'btn-ghost' : 'btn-gold'}" style="cursor:pointer">${FOTOS[id] ? 'Cambiar' : 'Tomar'}
            <input type="file" accept="image/*" capture="environment" data-foto="${id}" style="display:none"></label>`}
        </div>`).join('')}</div>`
  }

  function renderResultado () {
    const OBS = 'VEHICULO EN OPTIMAS CONDICIONES PARA USO. SE HACE REFERENCIA AL ARTICULO # 23 DE LA LEY IHTT'
    return `<div class="ef-h">5 · Resultado</div>
      <div class="ef-card">
        <div class="ef-f"><label class="req">Resultado</label>${seg('resultado', [['APROBADA', 'Aprobada'], ['RECHAZADA', 'Rechazada', 'no']], R.resultado)}</div>
        <div class="ef-f" style="margin-top:12px"><label>Observación</label>
          <textarea class="ef-in" rows="3" data-f="observacion">${esc(R.observacion)}</textarea>
          <button class="btn btn-ghost" style="margin-top:6px;font-size:12px" data-act="obs" data-v="${esc(OBS)}">Usar: “En óptimas condiciones… Art. 23”</button></div>
        <label style="display:flex;gap:10px;align-items:center;margin-top:14px;font-size:15px">
          <input type="checkbox" data-f="constancia" ${R.constancia ? 'checked' : ''} style="width:22px;height:22px"> ¿Necesita constancia de repotenciación?</label>
        <div class="ef-grid" style="margin-top:12px">
          ${campo('mecanico_identidad', 'Mecánico responsable (identidad IHTT)', true, 'inputmode="numeric" maxlength="13"')}
          ${campo('mecanico_nombre', 'Nombre del mecánico responsable', true, 'autocapitalize="characters"')}
        </div>
        <small style="color:var(--text3)">El mecánico registrado ante el IHTT. Revisó: ${esc(YO.nombre)}.</small>
      </div>`
  }

  // ── Validación: las mismas reglas del portal (Ingreso.js) ───────────────────
  function faltantes () {
    const out = [], u = R.unidad, f = form()
    if (String(R.placa || '').trim().length < 6) out.push('Placa (mínimo 6 caracteres)')
    if (!R.servicio_id) out.push('Tipo de servicio')
    if (!f) { out.push('Tipo de formulario'); return out }
    // Marca y propietario son opcionales (los trae el IHTT), pero si se escribe una marca
    // tiene que existir en la lista del portal, o el bot no la puede elegir.
    if (String(u.marca || '').trim() && !buscarPar(C().marcas, u.marca)) out.push(`Marca “${u.marca}” no está en la lista del IHTT`)
    if (!buscarPar(C().colores, u.color)) out.push(u.color ? `Color “${u.color}” no está en la lista del IHTT` : 'Color')
    for (const [k, l] of [['vin', 'VIN'], ['cilindraje', 'Cilindraje'], ['capacidad', 'Capacidad']]) if (!String(u[k] || '').trim()) out.push(l)
    for (const k of ['cilindraje', 'capacidad']) if (String(u[k] || '').trim() && !/^\d+$/.test(String(u[k]).trim())) out.push(`${k === 'capacidad' ? 'Capacidad' : 'Cilindraje'}: solo números enteros`)
    if (esBusInt() && !String(u.asientos || '').trim()) out.push('Número de asientos')
    if (esCarga()) for (const [k, l] of [['largo', 'Largo'], ['ancho', 'Ancho'], ['alto', 'Alto']]) if (!String(u[k] || '').trim()) out.push(l)
    if (llevaEjes()) {
      if (!u.ejes_id) out.push('Ejes')
      for (let n = 2; n <= nEjes(); n++) if (!String((u.distancias || {})[n] || '').trim()) out.push(`Distancia entre ejes ${n - 1}-${n}`)
    }
    const sin = f.cats.reduce((n, c) => n + c.it.filter(i => R.checklist[i[0]] == null).length, 0)
    if (sin) out.push(`${sin} punto(s) de la revisión sin responder`)
    const sinFoto = f.fotos.filter(([id]) => !FOTOS[id]).map(x => x[1])
    if (sinFoto.length) out.push('Fotos: ' + sinFoto.join(', '))
    if (!R.resultado) out.push('Resultado')
    if (!String(R.mecanico_identidad || '').trim()) out.push('Identidad del mecánico responsable')
    if (!String(R.mecanico_nombre || '').trim()) out.push('Nombre del mecánico responsable')
    return out
  }

  function actualizarProgreso () {
    const p = $('ef-prog'); if (!p || !R) return
    const fl = faltantes()
    p.innerHTML = fl.length ? `Falta: ${esc(fl[0])}${fl.length > 1 ? ` <b>+${fl.length - 1}</b>` : ''}` : '<span style="color:var(--green-fg);font-weight:700">✓ Lista para enviar</span>'
  }

  function setPath (path, val) {
    const ks = path.split('.'); let o = R
    for (let i = 0; i < ks.length - 1; i++) o = o[ks[i]] = o[ks[i]] || {}
    o[ks[ks.length - 1]] = val
  }

  // ── Prellenado por placa ────────────────────────────────────────────────────
  async function buscarHistorial () {
    const placa = String(R.placa || '').trim().toUpperCase()
    if (placa.length < 6) { toast('Escribí la placa completa', 'error'); return }
    const [{ data, error }, todas] = await Promise.all([
      sb().rpc('ef_ultimo_por_placa', { p_placa: placa }),
      sb().rpc('ef_ihtt_por_placa', { p_placa: placa })
    ])
    if (error) { toast('No pude consultar el historial: ' + error.message, 'error'); return }
    R.historial = Object.assign({}, data || {}, { lista: todas.error ? null : (todas.data || []) })
    const t = data && data.tablet, ih = data && data.ihtt
    if (t) {
      R.servicio_id = t.servicio_id; R.formulario_id = t.formulario_id
      R.unidad = Object.assign(nuevaRevision().unidad, t.unidad || {})
      R.propietario_rtn = t.propietario_rtn || ''; R.propietario_nombre = t.propietario_nombre || ''
    } else if (ih) {
      const fid = C().orden.find(id => C().formularios[id].d === ih.tipo)
      if (fid) { R.formulario_id = fid; R.servicio_id = C().formularios[fid].s }
      if (!R.propietario_nombre) R.propietario_nombre = ih.propietario || ''
    }
    renderForm(); guardarBorrador()
  }

  // ── Fotos: se achican en la tablet (el portal acepta hasta 5 MB) ────────────
  async function comprimir (file) {
    const img = await new Promise((ok, mal) => {
      const i = new Image(); i.onload = () => ok(i); i.onerror = () => mal(new Error('No pude leer la foto'))
      i.src = URL.createObjectURL(file)
    })
    let lado = 1600, calidad = 0.82, blob = null
    for (let intento = 0; intento < 5; intento++) {
      const k = Math.min(1, lado / Math.max(img.naturalWidth, img.naturalHeight))
      const cv = document.createElement('canvas')
      cv.width = Math.round(img.naturalWidth * k); cv.height = Math.round(img.naturalHeight * k)
      cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height)
      blob = await new Promise(ok => cv.toBlob(ok, 'image/jpeg', calidad))
      if (blob && blob.size < 4.5 * 1024 * 1024) break
      lado = Math.round(lado * 0.8); calidad -= 0.08
    }
    URL.revokeObjectURL(img.src)
    if (!blob) throw new Error('No pude procesar la foto')
    return blob
  }

  // ── Envío: cola en la tablet → Supabase ────────────────────────────────────
  // borrador=true: se guarda en CONTAMAX a medias (estado 'borrador'); el bot no lo
  // toma hasta que alguien lo abra, lo complete y toque Enviar.
  async function enviar (borrador) {
    // Pasar a borrador una revisión ya enviada (o con error): sale de la cola del bot
    // hasta que alguien la vuelva a enviar. La política de la base solo lo deja si
    // sigue en 'enviada' o 'error' (si el bot ya la tomó, el guardado no se aplica).
    if (borrador && R.editando && !R.era_borrador &&
        !confirm('¿Pasar ' + (R.placa || 'esta revisión') + ' a borrador?\n\nEl bot no la va a llenar en el portal hasta que la vuelvas a abrir y toques Enviar.')) return
    if (borrador) {
      const fl = faltantes().filter(x => /^(Placa|Tipo de servicio|Tipo de formulario)/.test(x))
      if (fl.length) { toast('Para guardar el borrador falta: ' + fl.join(' · '), 'error'); return }
    } else {
      const fl = faltantes()
      if (fl.length) { toast('Falta completar: ' + fl.slice(0, 3).join(' · ') + (fl.length > 3 ? ` (+${fl.length - 3})` : ''), 'error'); return }
    }
    const f = form(), u = R.unidad
    const marca = buscarPar(C().marcas, u.marca), color = buscarPar(C().colores, u.color)
    const comb = C().combustibles.find(x => x[0] === u.combustible_id) || ['', '']
    const s = v => String(v == null ? '' : v).trim()
    const row = {
      id: R.id, placa: R.placa.trim().toUpperCase(), servicio_id: R.servicio_id, formulario_id: R.formulario_id, formulario: f.d,
      unidad: {
        // En borrador se guarda lo escrito aunque todavía no coincida con la lista del IHTT.
        marca_id: marca ? marca[0] : '', marca: marca ? marca[1] : s(u.marca), color_id: color ? color[0] : '', color: color ? color[1] : s(u.color),
        combustible_id: comb[0], combustible: comb[1],
        modelo: s(u.modelo), anio: s(u.anio), tipo: s(u.tipo), motor: s(u.motor), vin: s(u.vin).toUpperCase(), chasis: s(u.chasis),
        cilindraje: s(u.cilindraje), capacidad: s(u.capacidad),
        asientos: esBusInt() ? s(u.asientos) : '',
        largo: esCarga() ? s(u.largo) : '', ancho: esCarga() ? s(u.ancho) : '', alto: esCarga() ? s(u.alto) : '',
        ejes_id: llevaEjes() ? s(u.ejes_id) : '',
        distancias: llevaEjes() ? Array.from({ length: Math.max(0, nEjes() - 1) }, (_, i) => ({ eje: i + 2, valor: s((u.distancias || {})[i + 2]) })) : []
      },
      propietario_rtn: s(R.propietario_rtn), propietario_nombre: s(R.propietario_nombre).toUpperCase(),
      mecanico_identidad: s(R.mecanico_identidad), mecanico_nombre: s(R.mecanico_nombre).toUpperCase(),
      resultado: R.resultado || null, observacion: s(R.observacion), constancia: !!R.constancia,
      checklist: f.cats.flatMap(c => c.it.map(([id]) => ({ id, valor: R.checklist[id] == null ? null : R.checklist[id] }))),
      fotos: {},
      estado: borrador ? 'borrador' : 'enviada', realizado_por: YO.id, realizado_por_nombre: YO.nombre, creada_en_tablet: R.creada_en_tablet
    }
    // Fotos: al editar, las que no se tocaron conservan su ruta; las nuevas llevan
    // otro nombre (el bucket no deja reemplazar: la foto original queda como evidencia).
    if (R.reemplaza) { row.reemplaza_id = R.reemplaza.id; row.reemplaza_ihtt = R.reemplaza.ihtt || null }
    const fotos = {}, orig = R.fotos_orig || {}, marca_t = Date.now()
    for (const [id] of f.fotos) {
      if (!FOTOS[id]) continue   // solo pasa en borrador: la foto todavía no se tomó
      if (orig[id]) { row.fotos[id] = orig[id]; continue }
      row.fotos[id] = R.editando ? `${R.id}/${id}-${marca_t}.jpg` : `${R.id}/${id}.jpg`
      fotos[id] = FOTOS[id].blob
    }
    const editando = !!R.editando
    // Completar un borrador no cuenta como "editada".
    await colaPut(R.id, { row, fotos, modo: editando ? 'editar' : 'nueva', marcar_editada: editando && !R.era_borrador && !borrador })
    if (row.mecanico_identidad && row.mecanico_nombre)
      localStorage.setItem(LS_MEC, JSON.stringify({ identidad: row.mecanico_identidad, nombre: row.mecanico_nombre }))
    await borradorDel()
    Object.values(FOTOS).forEach(x => URL.revokeObjectURL(x.url))
    R = null; FOTOS = {}; VISTA = 'lista'
    toast(borrador ? 'Guardando borrador…' : editando ? 'Guardando cambios…' : 'Guardada en la tablet. Enviando…')
    await renderLista()
    procesarCola()
  }

  let _enCola = false
  async function procesarCola (solo) {
    if (_enCola) return
    _enCola = true
    let enviadas = 0, borradores = 0
    try {
      for (const item of await colaTodo()) {
        try {
          // La base solo acepta una revisión nueva de quien la llenó: si en este aparato
          // entró otra persona, se espera a que vuelva a entrar quien la hizo.
          if (item.modo !== 'editar' && YO && item.row.realizado_por && item.row.realizado_por !== YO.id) {
            const m = `La llenó ${item.row.realizado_por_nombre || 'otra persona'}: entrá con su usuario en este aparato para enviarla.`
            if (item.error !== m) { item.error = m; await colaPut(item.row.id, item) }
            continue
          }
          for (const [id, blob] of Object.entries(item.fotos)) {
            const up = await sb().storage.from(BUCKET).upload(item.row.fotos[id], blob, { contentType: 'image/jpeg', upsert: false })
            // Ya estaba subida de un intento anterior: está bien, seguimos.
            if (up.error && !/exist|duplicate/i.test(up.error.message || '')) throw up.error
          }
          if (item.modo === 'editar') {
            const { id, realizado_por, realizado_por_nombre, creada_en_tablet, ...cambios } = item.row
            Object.assign(cambios, { error_msg: null })
            if (item.marcar_editada !== false) Object.assign(cambios, { editado_por_nombre: YO.nombre, editado_at: new Date().toISOString() })
            const up = await sb().from('ef_revisiones').update(cambios)
              .eq('id', id).in('estado', ['borrador', 'enviada', 'error']).select('id')
            if (up.error) throw up.error
            if (!up.data || !up.data.length) {
              // El bot la tomó (o ya se emitió) mientras se editaba: no se pisa.
              await colaDel(id)
              toast(`${item.row.placa}: no se guardaron los cambios, el bot ya la estaba llenando o ya se emitió`, 'error')
              continue
            }
          } else {
            const ins = await sb().from('ef_revisiones').insert(item.row)
            if (ins.error && ins.error.code !== '23505') throw ins.error
          }
          await colaDel(item.row.id); if (item.row.estado === 'borrador') borradores++; else enviadas++
        } catch (e) {
          const m = e.message || String(e)
          item.error = navigator.onLine === false || /failed to fetch|networkerror|load failed|network request failed/i.test(m)
            ? 'Se cortó la conexión al enviar. Está guardada en este aparato y se reintenta sola.'
            : /row-level security|jwt|not authenticated/i.test(m)
              ? `CONTAMAX no la aceptó con el usuario que está abierto. Que entre ${item.row.realizado_por_nombre || 'quien la llenó'} en este aparato para enviarla; mientras tanto queda guardada aquí.`
              : m
          await colaPut(item.row.id, item)
        }
      }
    } finally { _enCola = false }
    if (enviadas) toast(`✓ ${enviadas} revisión(es) enviadas`, 'success')
    if (borradores) toast(`📝 ${borradores} borrador(es) guardado(s) en CONTAMAX`, 'success')
    // En el reintento automático solo se redibuja si algo salió (no molesta al escribir).
    if (VISTA === 'lista' && (!solo || enviadas || borradores)) renderLista()
  }
  window.addEventListener('online', () => { if (YO) procesarCola() })

  function cerrarFoto () { const m = $('ef-modal-foto'); if (m) m.remove() }
  document.addEventListener('keydown', ev => {
    if (ev.key === 'Escape') cerrarFoto()
    if (ev.key === 'Enter' && ev.target && ev.target.id === 'ef-cons-placa') { ev.preventDefault(); consultarIhtt() }
  })

  // ── Eventos (delegados en la vista) ─────────────────────────────────────────
  document.addEventListener('click', async ev => {
    const el = ev.target.closest('#view-ef-ihtt [data-act]'); if (!el) return
    const act = el.dataset.act
    if (act === 'cerrar-foto') { cerrarFoto(); return }
    if (act === 'foto-elegir') { const id = el.dataset.fotoId; elegirFoto('Foto: ' + el.dataset.titulo, f => ponerFoto(id, f)); return }
    if (act === 'leer-boleta') { elegirFoto('Foto de la boleta del Instituto de la Propiedad', f => leerBoleta(f)); return }
    if (act === 'consultar-ihtt') { consultarIhtt(); return }
    if (act === 'buscar-portal') { el.disabled = true; await pedirBusqueda(el.dataset.placa); return }
    if (act === 'pedir-recup') {
      const caja = el.closest('.ef-ih')
      const revs = caja ? [...caja.querySelectorAll('[data-recup]')].filter(c => c.checked).map(c => c.dataset.recup) : []
      el.disabled = true; el.textContent = 'Pidiendo…'
      await pedirRecuperacion(revs); return
    }
    if (act === 'reintentar-recup') { el.disabled = true; await pedirRecuperacion([el.dataset.rev]); return }
    if (act === 'pag') {
      if (el.disabled) return
      PAG = Math.max(0, Number(el.dataset.p) || 0)
      await cargarRecientes()
      const h = $('ef-h-rec'); if (h) h.scrollIntoView({ behavior: 'smooth', block: 'start' })
      return
    }
    if (act === 'imprimir') { pedirCliente(el); return }
    if (act === 'cerrar-imp') { if (ev.target === el || el.tagName === 'BUTTON') cerrarImp(); return }
    if (act === 'imp-ok') {
      const inp = $('ef-imp-cli'), cli = ((inp && inp.value) || '').trim()
      if (cli.length < 3) { toast('Escribí quién se lo lleva', 'error'); if (inp) inp.focus(); return }
      if (el.disabled) return
      // La ventana se abre YA (en el toque): después del await el aparato la bloquea.
      const w = window.open('', '_blank')
      if (w) w.document.write('<p style="font-family:sans-serif;padding:20px">Abriendo PDF…</p>')
      el.disabled = true; el.textContent = 'Abriendo…'
      const [reg, url] = await Promise.all([
        sb().rpc('ef_registrar_impresion', { p_id: el.dataset.rev, p_doc: el.dataset.doc, p_cliente: cli }),
        sb().storage.from(BUCKET_PDF).createSignedUrl(el.dataset.path, 600)
      ])
      const err = reg.error || url.error || (!url.data && { message: 'sin enlace' })
      if (err) {
        if (w) w.close()
        el.disabled = false; el.textContent = '📄 Abrir para imprimir'
        toast('No se pudo abrir: ' + err.message, 'error'); return
      }
      cerrarImp()
      if (w) w.location.href = url.data.signedUrl
      else location.href = url.data.signedUrl
      if (VISTA === 'lista') refrescarSecciones()
      return
    }
    if (act === 'pdf') {
      // La ventana se abre YA (en el toque); si se abre después del await, el
      // celular/tablet la bloquea como ventana emergente.
      const w = window.open('', '_blank')
      if (w) w.document.write('<p style="font-family:sans-serif;padding:20px">Abriendo PDF…</p>')
      const { data, error } = await sb().storage.from(BUCKET_PDF).createSignedUrl(el.dataset.path, 600)
      if (error || !data) { if (w) w.close(); toast('No se pudo abrir el PDF: ' + (error ? error.message : ''), 'error'); return }
      if (el.dataset.visto) {   // primera vez que alguien lo abre: deja de estar dorada
        sb().rpc('ef_marcar_pdf_visto', { p_id: el.dataset.visto })
          .then(r => { if (!r.error && VISTA === 'lista') refrescarSecciones() }, () => {})
      }
      if (w) w.location.href = data.signedUrl
      else location.href = data.signedUrl
      return
    }
    if (act === 'borrar-borrador') {
      if (!confirm(`¿Eliminar el borrador de ${el.dataset.placa}? No se puede deshacer.`)) return
      const del = await sb().from('ef_revisiones').delete().eq('id', el.dataset.id).eq('estado', 'borrador').select('id')
      if (del.error) toast('No se pudo eliminar: ' + del.error.message, 'error')
      else if (!del.data || !del.data.length) toast('Ya no es borrador (alguien la envió)', 'error')
      else toast('Borrador eliminado')
      renderLista(); return
    }
    if (act === 'nueva') {
      if (R && R.placa && !confirm(`Tenés sin terminar la revisión de ${R.placa}. Si empezás otra, esa se pierde (guardala antes como borrador). ¿Seguir?`)) return
      R = nuevaRevision(); FOTOS = {}; VISTA = 'form'; renderForm(); return }
    if (act === 'reintentar') { procesarCola(); return }
    if (act === 'historial') { verHistorial(el.dataset.id); return }
    if (act === 'anular') {
      if (!esSuper()) return
      const ftt = el.dataset.ftt || el.dataset.placa
      const motivo = prompt(`Anular ${el.dataset.placa} · ${ftt}

Primero cancelala en el portal (Revisiones → Cancelar Revisión).
Aquí queda anulada y sale de la conciliación si no se facturó.

Motivo:`)
      if (motivo === null) return
      if (motivo.trim().length < 5) { toast('Escribí el motivo', 'error'); return }
      if (!confirm(`¿Ya cancelaste ${ftt} en el portal del IHTT?

Aceptar = anularla en CONTAMAX.`)) return
      const { data, error } = await sb().rpc('ef_anular', { p_id: el.dataset.id, p_motivo: motivo.trim() })
      if (error) { toast('No se pudo: ' + error.message, 'error'); return }
      toast(`${el.dataset.placa}: ${data || 'anulada'}`, /OJO/.test(data || '') ? 'error' : 'success')
      await refrescarSecciones(); return
    }
    if (act === 'cerrar-hist') { if (ev.target === el || el.tagName === 'BUTTON') cerrarHist(); return }
    if (act === 'constancia-pedir') {
      const ftt = el.dataset.ftt ? ` (${el.dataset.ftt})` : ''
      if (!confirm(`¿Pedir la constancia de repotenciación de ${el.dataset.placa}${ftt}?\n\nEl bot la llena en el portal (Constancias → Nueva Constancia) con los datos de esta revisión y espera que alguien le dé Guardar.`)) return
      const { error } = await sb().rpc('ef_pedir_constancia', { p_id: el.dataset.id })
      if (error) { toast('No se pudo: ' + error.message, 'error'); return }
      toast(`Constancia de ${el.dataset.placa} pedida: el bot la llena la próxima vez que corra.`, 'success')
      await refrescarSecciones(); return
    }
    if (act === 'constancia-cancelar') {
      if (!confirm(`¿Quitar el pedido de constancia de ${el.dataset.placa}?`)) return
      const { error } = await sb().rpc('ef_cancelar_constancia', { p_id: el.dataset.id })
      if (error) { toast('No se pudo: ' + error.message, 'error'); return }
      toast('Pedido de constancia quitado.')
      await refrescarSecciones(); return
    }
    if (act === 'primero') {
      const { error } = await sb().rpc('ef_poner_primero', { p_id: el.dataset.id })
      if (error) { toast('No se pudo: ' + error.message, 'error'); return }
      toast(`${el.dataset.placa} va primero: el bot la llena antes que las demás.`, 'success')
      await refrescarSecciones(); return
    }
    if (act === 'editar') {
      if (R && R.placa && R.id !== el.dataset.id &&
          !confirm(`Tenés sin terminar la revisión de ${R.placa}. Si abrís otra, esa se pierde. ¿Seguir?`)) return
      el.disabled = true; el.textContent = 'Abriendo…'
      await editar(el.dataset.id)
      return
    }
    if (act === 'ver') {
      el.disabled = true; el.textContent = 'Abriendo…'
      await editar(el.dataset.id, false, true)
      return
    }
    if (act === 'corregir') {
      if (R && R.placa && !confirm(`Tenés sin terminar la revisión de ${R.placa}. Si abrís otra, esa se pierde. ¿Seguir?`)) return
      if (!confirm('Se va a preparar una revisión NUEVA con estos datos para emitirla otra vez en el portal. La anterior queda como reemplazada. ¿Seguir?')) return
      el.disabled = true; el.textContent = 'Abriendo…'
      await editar(el.dataset.id, true)
      return
    }
    if (act === 'salir') {
      if (R && R.solo_ver) {   // vuelve lo que se tenía abierto antes de mirar
        Object.values(FOTOS).forEach(x => URL.revokeObjectURL(x.url))
        R = _previo ? _previo.R : null; FOTOS = _previo ? _previo.FOTOS : {}; _previo = null
      }
      VISTA = 'lista'; renderLista(); return
    }   // el borrador queda guardado
    if (R && R.solo_ver && !['cat', 'ver-foto', 'cerrar-foto', 'pdf'].includes(act)) return
    if (act === 'descartar') {
      if (!confirm(R && R.editando
        ? '¿Cancelar la edición? La revisión enviada queda como estaba.'
        : '¿Descartar esta revisión? Se borran los datos y las fotos de la tablet.')) return
      await borradorDel(); Object.values(FOTOS).forEach(x => URL.revokeObjectURL(x.url))
      R = null; FOTOS = {}; VISTA = 'lista'; renderLista(); return
    }
    if (!R) return
    if (act === 'buscar') { buscarHistorial(); return }
    if (act === 'enviar') { enviar(false); return }
    if (act === 'guardar-borrador') { enviar(true); return }
    if (act === 'cat') { el.parentElement.classList.toggle('open'); return }
    if (act === 'obs') { R.observacion = el.dataset.v; const t = document.querySelector('#view-ef-ihtt [data-f="observacion"]'); if (t) t.value = R.observacion; guardarBorrador(); return }
    if (act === 'sug') {
      setPath(el.dataset.f, el.dataset.v)
      const inp = document.querySelector(`#view-ef-ihtt input[data-f="${el.dataset.f}"]`)
      if (inp) { inp.value = el.dataset.v; inp.classList.remove('bad') }
      const box = document.querySelector(`#view-ef-ihtt [data-sug="${el.dataset.f}"]`); if (box) { box.innerHTML = ''; box.dataset.k = el.dataset.v }
      actualizarProgreso(); guardarBorrador(); return
    }
    if (act === 'ver-foto') {
      const f = FOTOS[el.dataset.fotoId]; if (!f) return
      cerrarFoto()
      const m = document.createElement('div')
      m.id = 'ef-modal-foto'
      m.setAttribute('data-act', 'cerrar-foto')
      m.style.cssText = 'position:fixed;inset:0;z-index:9999;background:#000;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:12px;touch-action:pinch-zoom'
      m.innerHTML = `<div style="position:absolute;top:0;left:0;right:0;display:flex;justify-content:space-between;align-items:center;padding:12px 14px;color:#fff;font-weight:600">
          <span>${esc(el.dataset.titulo || '')}</span>
          <button type="button" data-act="cerrar-foto" style="background:rgba(255,255,255,.15);color:#fff;border:0;border-radius:50%;width:44px;height:44px;font-size:22px;cursor:pointer">✕</button></div>
        <img src="${f.url}" alt="" style="max-width:100%;max-height:calc(100% - 70px);object-fit:contain;border-radius:6px;margin-top:40px">`
      $('view-ef-ihtt').appendChild(m)
      return
    }
    if (act === 'seg') {
      setPath(el.dataset.f, el.dataset.v)
      if (el.dataset.f === 'servicio_id') R.formulario_id = ''
      renderForm(); guardarBorrador(); return
    }
    if (act === 'item' || act === 'todo') {
      const f = form()
      const items = act === 'item' ? [[el.dataset.item]] : f.cats.find(c => c.id === el.dataset.cat).it
      for (const [id] of items) {
        const v = act === 'item' ? Number(el.dataset.v) : f.op[0][0]
        R.checklist[id] = v
        const k = f.op.findIndex(o => o[0] === v)
        document.querySelectorAll(`#view-ef-ihtt .ef-seg[data-item="${id}"] button`).forEach((b, i) => { b.className = i === k ? 'on v' + k : '' })
      }
      for (const cat of f.cats) {
        const n = cat.it.filter(i => R.checklist[i[0]] != null).length
        const cnt = $('ef-cnt-' + cat.id); if (cnt) cnt.textContent = `${n}/${cat.it.length}`
        $('ef-cat-' + cat.id)?.classList.toggle('ok', n === cat.it.length)
      }
      actualizarProgreso(); guardarBorrador()
    }
  })

  let TFIL = null
  function cambioFiltro (ev) {
    const el = ev.target.closest('#view-ef-ihtt [data-fil]'); if (!el) return false
    FILTRO[el.dataset.fil] = el.value
    if (el.dataset.fil === 'bor') { filtrarBorradores(); return true }
    PAG = 0
    clearTimeout(TFIL); TFIL = setTimeout(cargarRecientes, el.dataset.fil === 'q' ? 350 : 0)
    return true
  }
  document.addEventListener('input', ev => {
    if (cambioFiltro(ev)) return
    const el = ev.target.closest('#view-ef-ihtt [data-f]'); if (!el || !R || el.tagName === 'BUTTON') return
    if (el.type === 'checkbox') return
    let v = el.value
    if (el.dataset.f === 'placa') { v = v.toUpperCase().replace(/[^A-Z0-9]/g, ''); el.value = v }
    setPath(el.dataset.f, v)
    actualizarProgreso(); guardarBorrador()
  })

  document.addEventListener('change', async ev => {
    const ck = ev.target.closest('#view-ef-ihtt [data-recup]')
    if (ck) { if (ck.checked) SEL_REC.add(ck.dataset.recup); else SEL_REC.delete(ck.dataset.recup); contarSel(); return }
    if (ev.target.closest('#view-ef-ihtt [data-fil]')) { cambioFiltro(ev); return }
    const el = ev.target.closest('#view-ef-ihtt [data-f], #view-ef-ihtt [data-foto]'); if (!el || !R) return
    if (el.dataset.foto) {
      const file = el.files && el.files[0]; if (!file) return
      await ponerFoto(el.dataset.foto, file)
      return
    }
    if (el.type === 'checkbox') setPath(el.dataset.f, el.checked)
    else setPath(el.dataset.f, el.value)
    if (el.dataset.f === 'formulario_id' || el.dataset.rerender) { const y = window.scrollY; renderForm(); window.scrollTo(0, y) }
    if (el.dataset.f === 'unidad.marca' || el.dataset.f === 'unidad.color') {
      const par = buscarPar(el.dataset.f === 'unidad.marca' ? C().marcas : C().colores, el.value)
      el.classList.toggle('bad', !!el.value && !par)
      if (par) { el.value = par[1]; setPath(el.dataset.f, par[1]) }
      const box = document.querySelector(`#view-ef-ihtt [data-sug="${el.dataset.f}"]`)
      // Solo si cambió el texto: si no, al tocar una sugerencia el "change" del campo
      // (que salta al perder el foco) borraba el botón antes de que llegara el clic.
      if (box && box.dataset.k !== el.value) { box.innerHTML = sugHtml(el.dataset.f); box.dataset.k = el.value }
    }
    actualizarProgreso(); guardarBorrador()
  })
})()
