/* ══════════════════════════════════════════════════════════════════════
 * CONTAMAX · Estados Físicos (EFTM/IHTT) — ingesta y conciliación
 *  1) Ingerís el Excel de estados físicos -> upsert por 'revision' (fecha_subida).
 *  2) Conciliás subiendo el "Reporte de productos vendidos" (fecha+factura+placa):
 *     marca facturado por placa ±3 días de la fecha de subida.
 *  3) Las líneas facturadas SIN placa se concilian a mano (asignando el número).
 * ════════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict'
  const $ = (id) => document.getElementById(id)
  const sb = () => window._sb
  const toast = (m, t) => (window.toast ? window.toast(m, t) : console.log(m))
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
  const num = (v) => { const n = parseFloat(String(v).replace(/[^0-9.\-]/g, '')); return isNaN(n) ? 0 : n }
  const fmt = (n) => (Math.round((Number(n) || 0) * 100) / 100).toLocaleString('es-HN', { minimumFractionDigits: 2 })
  const cleanPlate = (s) => String(s).toUpperCase().replace(/[^A-Z0-9]/g, '').trim()
  const findPlates = (s) => (String(s).toUpperCase().match(/[A-Z]{3}[\s\-]?[0-9]{4}/g) || []).map(p => p.replace(/[^A-Z0-9]/g, ''))
  // ══════════════════════════════════════════════
  // ═══  PLACAS PARECIDAS  ═══
  // ══════════════════════════════════════════════
  // El conciliador casa por placa exacta (placa_norm). Una sola letra mal tecleada en
  // la descripción de la factura y la línea cae en "sin match", aunque el estado físico
  // esté ahí mismo en la lista de pendientes. Eso se estaba resolviendo a ojo, buscando
  // a mano entre cientos de placas.
  //
  // Esto NO concilia solo: ordena los candidatos y los pone a un clic. La decisión
  // sigue siendo de quien mira, porque dos placas a una letra de distancia pueden ser
  // dos carros de verdad.

  // Caracteres que se confunden al teclear o al leer de un papel. Un cambio entre estos
  // cuesta la mitad que un cambio de verdad: "HCE0434" vs "HCEO434" casi seguro es el
  // mismo carro, "HCE0434" vs "HCE0435" ya puede ser otro.
  const EF_PARECIDOS = [['O', '0'], ['I', '1'], ['L', '1'], ['S', '5'], ['B', '8'], ['Z', '2'],
    ['G', '6'], ['Q', '0'], ['D', '0'], ['U', 'V'], ['C', 'G'], ['E', 'F'], ['M', 'N'], ['P', 'R']]
  const EF_PAR = new Set()
  EF_PARECIDOS.forEach(([a, b]) => { EF_PAR.add(a + b); EF_PAR.add(b + a) })

  // Distancia de edición pesada: cambiar un carácter por uno parecido cuesta 1, por uno
  // distinto cuesta 2, y meter o quitar un carácter cuesta 2. Se corta en `tope` para no
  // recorrer entera una matriz que ya se sabe que no sirve.
  function efDistancia (a, b, tope = 6) {
    a = String(a || ''); b = String(b || '')
    if (a === b) return 0
    if (Math.abs(a.length - b.length) * 2 > tope) return tope + 1
    let prev = Array.from({ length: b.length + 1 }, (_, j) => j * 2)
    for (let i = 1; i <= a.length; i++) {
      const fila = [i * 2]
      let mejorFila = fila[0]
      for (let j = 1; j <= b.length; j++) {
        const ca = a[i - 1], cb = b[j - 1]
        const cambio = ca === cb ? 0 : (EF_PAR.has(ca + cb) ? 1 : 2)
        const v = Math.min(prev[j - 1] + cambio, prev[j] + 2, fila[j - 1] + 2)
        fila.push(v)
        if (v < mejorFila) mejorFila = v
      }
      if (mejorFila > tope) return tope + 1
      prev = fila
    }
    return prev[b.length]
  }

  // Saca de un texto cualquier cosa con pinta de placa, aunque venga incompleta, mal
  // escrita o partida por un espacio. Tiene que aguantar los tres casos que más joden:
  //   "HCEO434"     → entero, no "CEO434" (una expresión de 3 letras + dígitos se comía
  //                    la primera letra justo cuando el error era una O por un 0)
  //   "JD0 6020"    → "JD06020", pegando palabras vecinas
  //   "TCJ-9472"    → "TCJ9472"
  // El filtro es por forma, no por expresión: de 5 a 9 caracteres, de 2 a 4 letras y de
  // 2 a 5 dígitos. Así "F84365" (una letra) y "CONST4973" (cinco) quedan fuera solos.
  const efTrozosPlaca = (s) => {
    const palabras = String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, ' ').split(/\s+/).filter(Boolean)
    const sirve = (x) => {
      if (x.length < 5 || x.length > 9) return false
      const le = (x.match(/[A-Z]/g) || []).length
      const di = (x.match(/[0-9]/g) || []).length
      return le >= 2 && le <= 4 && di >= 2 && di <= 5
    }
    const out = []
    const meter = (x) => { if (sirve(x) && !out.includes(x)) out.push(x) }
    palabras.forEach((p, i) => {
      meter(p)
      if (i + 1 < palabras.length) meter(p + palabras[i + 1])
      if (i + 2 < palabras.length) meter(p + palabras[i + 1] + palabras[i + 2])
    })
    return out
  }

  // Compara un trozo contra una placa de 7. Si el trozo viene corto (HCE434) se compara
  // contra la placa completa igual: la distancia ya cobra el carácter que falta.
  function efParecido (trozo, placa) {
    if (!trozo || !placa) return null
    const d = efDistancia(trozo, placa, 5)
    if (d > 5) return null
    // Las tres letras iguales son la señal más fuerte que hay: si coinciden, el resto
    // casi siempre es un dígito mal copiado.
    const mismasLetras = trozo.slice(0, 3) === placa.slice(0, 3)
    return { d, puntos: Math.max(0, 100 - d * 14) + (mismasLetras ? 10 : 0) }
  }

  // Lo contrario: para una placa pendiente, qué facturas sin casar podrían ser la suya.
  // Mismo par visto del otro lado, y con las mismas dos pistas: la placa que trae la
  // descripción y, cuando la descripción no dice nada, el cliente que pagó.
  function efCandidatosFactura (placa, propietario, subida) {
    if (!ULTIMA) return null
    const lineas = [...(ULTIMA.sinMatch || []), ...(ULTIMA.sinPlaca || [])]
    const porPlaca = []
    const cerca = []           // lo más cercano aunque no llegue al corte
    for (const l of lineas) {
      let mejor = null
      for (const t of [...(l.placas || []), ...efTrozosPlaca(l.producto)]) {
        const d = efDistancia(t, placa, 9)
        if (!mejor || d < mejor.d) mejor = { d, trozo: t }
      }
      if (!mejor) continue
      const fila = { l, ...mejor, vf: efVeredictoFecha(subida, l.fecha), puntos: Math.max(0, 100 - mejor.d * 14) }
      if (mejor.d <= 5) porPlaca.push(fila); else if (mejor.d <= 9) cerca.push(fila)
    }
    const porFecha = (a, b) => ((a.vf && a.vf.orden) || 0) - ((b.vf && b.vf.orden) || 0)
    porPlaca.sort((a, b) => porFecha(a, b) || b.puntos - a.puntos || a.l.factura.localeCompare(b.l.factura))
    cerca.sort((a, b) => porFecha(a, b) || a.d - b.d || a.l.factura.localeCompare(b.l.factura))
    const yaEsta = new Set(porPlaca.map(s => s.l.factura))
    const porCliente = lineas
      .filter(l => l.cliente && !yaEsta.has(l.factura))
      .map(l => ({ l, pc: efParecidoCliente(l.cliente, propietario), vf: efVeredictoFecha(subida, l.fecha) }))
      .filter(s => s.pc >= 50)
      .sort((a, b) => porFecha(a, b) || b.pc - a.pc || a.l.factura.localeCompare(b.l.factura))
    return { nLineas: lineas.length, porPlaca: porPlaca.slice(0, 8),
      porCliente: porCliente.slice(0, 8), cerca: cerca.slice(0, 3) }
  }

  function efPintarSugF (placa, propietario, subida) {
    const c = efCandidatosFactura(placa, propietario, subida)
    const gris = (t) => `<div style="font-size:12px;color:var(--text3)">${t}</div>`
    if (!c) return gris('Corré una conciliación y acá salen las facturas sin casar que se parezcan.')
    const titulo = (t) => `<div style="font-size:12px;color:var(--text3);margin:6px 0 4px">${t}</div>`
    const fila = (s, color, sello) =>
      `<button class="btn" data-sugf="${esc(s.l.factura)}" style="display:flex;flex-direction:column;align-items:stretch;gap:2px;width:100%;text-align:left;margin-bottom:4px;font-size:12px;line-height:1.5">` +
      `<span style="display:flex;gap:8px;align-items:baseline"><span style="flex:1;min-width:0">` +
      `<span style="color:${color}">●</span> <b>${esc(s.l.factura)}</b> ` +
      `<span style="color:var(--text3)">${esc(s.l.fecha || '')} · L. ${fmt(s.l.monto)}</span></span>` +
      `<span style="color:${color};font-size:11px;white-space:nowrap">${sello}</span></span>` +
      `<span style="color:var(--text3)">${esc(String(s.l.producto).slice(0, 80))}</span>` +
      `${s.vf ? `<span style="color:${s.vf.color};font-size:11px">${efTxtDesdePend(s.vf)}</span>` : ''}</button>`
    let html = ''
    if (c.porPlaca.length) {
      html += titulo('Facturas sin casar que traen una placa parecida:')
      html += c.porPlaca.map(s => fila(s, efColorD(s.d), `dice “${esc(s.trozo)}” · ${efSelloD(s.d)}`)).join('')
    }
    if (c.porCliente.length) {
      html += titulo(`Facturas a nombre de ${esc(propietario)} — la placa no coincide o no viene:`)
      html += c.porCliente.map(s => fila(s, 'var(--blue)', `${s.pc}% del nombre`)).join('')
    }
    if (html) return html
    let t = gris(`Ninguna de las ${c.nLineas} facturas sin casar trae una placa parecida a ésta` +
      (propietario ? `, ni está a nombre de ${esc(propietario)}` : '') + '.')
    if (c.cerca.length) {
      t += titulo('Lo más cercano que hay, y no se parece — solo para descartar:')
      t += c.cerca.map(s => fila(s, 'var(--text3)', `dice “${esc(s.trozo)}” · lejana`)).join('')
    }
    return t
  }
  // Pinta una lista de candidatos. `d` es la distancia: 1 o 2 es "una letra", de ahí
  // para arriba ya conviene mirarlo dos veces, y por eso se dice cuánto difiere.
  const efColorD = (d) => d <= 2 ? 'var(--green)' : d <= 4 ? 'var(--amber)' : 'var(--text3)'
  const efSelloD = (d) => d === 0 ? 'igual' : d <= 2 ? 'casi igual' : d <= 4 ? 'parecida' : 'lejana'


  // ── La fecha manda sobre el parecido ──
  // Una placa puede parecerse mucho y aun así ser imposible: si el estado físico entró
  // a la base DESPUÉS de la factura, esa factura no lo pudo estar cobrando. Y al revés,
  // un estado físico de hace año y medio contra una factura de este mes casi nunca es
  // el par bueno — es otro carro que se parece. Sin la fecha a la vista, las dos cosas
  // se concilian a ciegas.
  const EF_DIA = 86400000
  const efDias = (a, b) => {
    if (!a || !b) return null
    const x = Date.parse(String(a).slice(0, 10)), y = Date.parse(String(b).slice(0, 10))
    return (isNaN(x) || isNaN(y)) ? null : Math.round((y - x) / EF_DIA)
  }

  // `subida` = cuándo entró el estado físico. `fac` = fecha de la factura.
  // Devuelve null cuando falta alguna de las dos: no se inventa un veredicto.
  function efVeredictoFecha (subida, fac) {
    const d = efDias(subida, fac)
    if (d === null) return null
    if (d < 0) return { d, txt: `${-d} día(s) DESPUÉS de la factura — imposible`, color: 'var(--red)', orden: 2 }
    if (d > 365) return { d, txt: `${Math.floor(d / 30)} meses antes — revisá`, color: 'var(--amber)', orden: 1 }
    return { d, txt: `${d} día(s) antes`, color: 'var(--text3)', orden: 0 }
  }
  // Lo mismo dicho desde el pendiente: ahí lo que se mueve es la fecha de la factura.
  const efTxtDesdePend = (vf) => vf.orden === 2 ? 'factura anterior al estado físico — imposible'
    : vf.orden === 1 ? `el estado físico es ${Math.floor(vf.d / 30)} meses más viejo — revisá`
    : `facturada ${vf.d} día(s) después de subirlo`

  // ── Por cliente, cuando la placa no alcanza ──
  // Hay facturas cuya descripción dice solo "ESTADO FISICO": no hay placa que comparar
  // y el parecido no sirve de nada. Lo único que queda es quién pagó: el cliente de la
  // factura contra el propietario del vehículo. No es prueba —un cliente puede tener
  // diez carros— pero baja la búsqueda de 106 pendientes a los tres o cuatro de esa
  // persona, que es la diferencia entre revisar una lista y revisar un renglón.
  const EF_RUIDO = new Set(['DE', 'LA', 'EL', 'LOS', 'LAS', 'DEL', 'Y', 'SA', 'CV', 'RL',
    'SRL', 'SDERL', 'SOCIEDAD', 'RESPONSABILIDAD', 'LIMITADA', 'ANONIMA', 'CAPITAL',
    'VARIABLE', 'COMERCIAL', 'EMPRESA', 'COMPANIA'])
  const efTokens = (s) => String(s || '').toUpperCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Z0-9]/g, ' ').split(/\s+/)
    .filter(t => t.length >= 3 && !EF_RUIDO.has(t))

  // Qué tanto se parecen dos nombres. Se cuenta sobre el que tiene MENOS palabras
  // útiles: "MARTINEZ ESPINAL MARLON" contra "MARTINEZ ESPINAL MARLON EDUARDO" da 100,
  // que es lo que uno quiere — en las facturas los nombres vienen recortados.
  function efParecidoCliente (cliente, propietario) {
    const a = efTokens(cliente), b = efTokens(propietario)
    if (!a.length || !b.length) return 0
    const sb2 = new Set(b)
    const comunes = a.filter(t => sb2.has(t)).length
    if (!comunes) return 0
    // Una sola palabra en común no dice nada: "RENT" o un apellido muy repetido.
    if (comunes === 1 && Math.min(a.length, b.length) > 1) return 0
    return Math.round(comunes / Math.min(a.length, b.length) * 100)
  }

  // Todo lo que se puede proponer para UNA línea de factura, separado por qué tan
  // confiable es cada cosa, y diciendo siempre qué se leyó. El modal necesita poder
  // explicar por qué no hay nada, no solo mostrar la lista vacía.
  function efCandidatos (linea) {
    const pend = pendAgrupados()
    const trozos = []
    for (const t of [...(linea.placas || []), ...efTrozosPlaca(linea.producto)]) {
      if (t && !trozos.includes(t)) trozos.push(t)
    }
    const porPlaca = []
    const cerca = []           // lo más cercano aunque no llegue al corte
    for (const g of pend) {
      let mejor = null
      for (const t of trozos) {
        const d = efDistancia(t, g.placa, 9)
        if (!mejor || d < mejor.d) mejor = { d, trozo: t }
      }
      if (!mejor) continue
      const mismasLetras = mejor.trozo.slice(0, 3) === g.placa.slice(0, 3)
      const vf = efVeredictoFecha(g.subida, linea.fecha)
      const fila = { ...g, ...mejor, vf, puntos: Math.max(0, 100 - mejor.d * 14) + (mismasLetras ? 10 : 0) }
      if (mejor.d === 0) continue
      if (mejor.d <= 5) porPlaca.push(fila); else if (mejor.d <= 9) cerca.push(fila)
    }
    const porFecha = (a, b) => ((a.vf && a.vf.orden) || 0) - ((b.vf && b.vf.orden) || 0)
    porPlaca.sort((a, b) => porFecha(a, b) || b.puntos - a.puntos || a.placa.localeCompare(b.placa))
    cerca.sort((a, b) => porFecha(a, b) || a.d - b.d || a.placa.localeCompare(b.placa))

    const porCliente = []
    if (linea.cliente) {
      for (const g of pend) {
        const p = efParecidoCliente(linea.cliente, g.propietario)
        if (p >= 50) porCliente.push({ ...g, pc: p, vf: efVeredictoFecha(g.subida, linea.fecha) })
      }
      porCliente.sort((a, b) => porFecha(a, b) || b.pc - a.pc || (a.nums[0] || 0) - (b.nums[0] || 0))
    }
    return { trozos, nPend: pend.length, porPlaca: porPlaca.slice(0, 8),
      porCliente: porCliente.slice(0, 8), cerca: cerca.slice(0, 3) }
  }

  // Pinta los candidatos de una línea de factura. Va aparte porque el estado vacío
  // importa tanto como la lista: antes decía siempre "no trae nada con forma de placa",
  // hasta cuando SÍ había leído la placa y lo que pasaba era que ninguna pendiente se
  // le parecía. Mandaba a buscar a mano lo que no existía.
  function efPintarSug (linea) {
    const c = efCandidatos(linea)
    const yaEsta = new Set(c.porPlaca.map(g => g.placa))
    const porCliente = c.porCliente.filter(g => !yaEsta.has(g.placa))
    const titulo = (t) => `<div style="font-size:12px;color:var(--text3);margin:6px 0 4px">${t}</div>`
    // En flex y no con float: a 390px el float se metía DENTRO del renglón del
    // propietario y lo partía en dos ("FTT03- casi igual 4975-2026").
    const fila = (g, color, sello, extra) =>
      `<button class="btn" data-sugn="${esc(g.rev || g.nums[0] || '')}" style="display:flex;flex-direction:column;align-items:stretch;gap:2px;width:100%;text-align:left;margin-bottom:4px;font-size:12px;line-height:1.5">` +
      `<span style="display:flex;gap:8px;align-items:baseline"><span style="flex:1;min-width:0">` +
      `<span style="color:${color}">●</span> <b class="ef-plate">${esc(g.placa)}</b> ` +
      `<span style="color:var(--text3)">${extra}</span> · #${g.nums.join('/')} · ${esc(g.label)}</span>` +
      `<span style="color:${color};font-size:11px;white-space:nowrap">${sello}</span></span>` +
      `<span style="color:var(--text3)">${esc(g.propietario)}${g.rev ? ' · ' + esc(g.rev) : ''}` +
      `${g.subida ? ` · subido ${esc(String(g.subida).slice(0, 10))}` : ''}</span>` +
      `${g.vf ? `<span style="color:${g.vf.color};font-size:11px">${g.vf.txt}</span>` : ''}</button>`

    let html = ''
    if (c.porPlaca.length) {
      html += titulo('Placas parecidas a lo que dice la factura — mirá cuál es antes de elegir:')
      html += c.porPlaca.map(g => fila(g, efColorD(g.d), efSelloD(g.d), `dice “${esc(g.trozo)}”`)).join('')
    }
    if (porCliente.length) {
      html += titulo(c.porPlaca.length
        ? `Del mismo cliente (${esc(linea.cliente)}):`
        : `Pendientes de este cliente (${esc(linea.cliente)}) — la factura no da más pistas:`)
      html += porCliente.map(g => fila(g, 'var(--blue)', 'mismo cliente', `${g.pc}% del nombre`)).join('')
    }
    if (html) return html

    // Nada que proponer: decir exactamente por qué.
    const gris = (t) => `<div style="font-size:12px;color:var(--text3)">${t}</div>`
    if (!c.trozos.length) {
      return gris('La descripción no trae nada con forma de placa' +
        (linea.cliente ? ` y ningún pendiente está a nombre de ${esc(linea.cliente)}` : ' y la factura no trae cliente') +
        '. Buscá el N° en la lista de pendientes.')
    }
    let t = gris(`Leí la placa <b class="ef-plate">${esc(c.trozos[0])}</b> y <b>ninguna</b> de las ${c.nPend} pendientes se le parece` +
      (linea.cliente ? `, ni hay pendientes a nombre de ${esc(linea.cliente)}` : '') +
      '. O el estado físico ya se facturó, o no está en la base.')
    if (c.cerca.length) {
      t += titulo('Lo más cercano que hay, y no se parece — solo para descartar:')
      t += c.cerca.map(g => fila(g, 'var(--text3)', 'lejana', `dice “${esc(g.trozo)}”`)).join('')
    }
    return t
  }

  const PLATE1 = /^[A-Z]{3}[0-9]{4}$/
  const hoy = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Tegucigalpa' })
  const fechaISO = (s) => { const m = String(s).trim().match(/(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})/); return m ? `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}` : null }
  const daysDiff = (a, b) => { if (!a || !b) return 999; return Math.abs((new Date(a) - new Date(b)) / 86400000) }
  const CORTE_KEY = 'ef_fecha_corte'
  const getFechaCorte = () => { try { return localStorage.getItem(CORTE_KEY) || '2026-03-17' } catch (e) { return '2026-03-17' } }

  let ESTADO = null   // {total, facturados, pendientes, cerrados}
  let ALL = []        // todos los estados físicos
  let PEND = []       // pendientes (no facturado, no cerrado)
  let HUERFANAS = []  // repotenciaciones sin estado físico (EF borrado)
  let ULTIMA = null   // resultado de la última conciliación (para el panel)
  let ES_SUPER = false
  let _manualLinea = null
  // Filtro de fechas del panel de Conciliados (vacío = sin límite).
  // Es un filtro REAL sobre los datos, no un ocultar filas: así el tope de 400
  // facturas se aplica DESPUÉS de filtrar y no se pierden las del rango pedido.
  let CONC_D = ''     // desde (YYYY-MM-DD)
  let CONC_H = ''     // hasta (YYYY-MM-DD)
  let CONC_T = ''     // texto del buscador (placa/N°/factura)
  // Filtro de Pendientes por FECHA DE SUBIDA: para pedir día a día los estados
  // físicos que entraron a la base y todavía no aparecen en ninguna factura.
  let PEND_D = ''     // desde (YYYY-MM-DD)
  let PEND_H = ''     // hasta (YYYY-MM-DD)
  let PEND_T = ''     // texto del buscador de pendientes

  function viewHTML () {
    return `
    <style>
      #view-estados-fisicos .ef-wrap{max-width:1080px;margin:0 auto}
      #view-estados-fisicos .ef-stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(108px,1fr));gap:11px;margin:0 0 16px}
      #view-estados-fisicos .ef-stat{background:var(--bg2,#161b22);border:1px solid var(--border,#2a3340);border-radius:10px;padding:12px;text-align:center}
      #view-estados-fisicos .ef-stat .n{font-size:20px;font-weight:800}
      #view-estados-fisicos .ef-stat .l{font-size:11px;color:var(--text3,#8b949e);margin-top:2px}
      #view-estados-fisicos .ef-cards{display:grid;grid-template-columns:1fr 1fr;gap:14px;margin-bottom:16px}
      #view-estados-fisicos .form-card{background:var(--bg2,#161b22);border:1px solid var(--border,#2a3340);border-radius:12px;padding:16px}
      #view-estados-fisicos .form-card-title{font-weight:700;color:var(--gold,#c8a24a);margin-bottom:10px;text-transform:uppercase;font-size:12px;letter-spacing:.5px}
      #view-estados-fisicos input[type=file]{width:100%;font-size:13px;color:var(--text2,#c9d1d9);margin-bottom:8px}
      #view-estados-fisicos .btn{padding:8px 16px;border-radius:8px;border:1px solid var(--border,#2a3340);cursor:pointer;font-weight:600;background:var(--bg3,#1c2333);color:var(--text2,#c9d1d9)}
      #view-estados-fisicos .btn-gold{background:var(--gold-bg,#c8a24a);color:#1a1a1a;border-color:var(--gold,#c8a24a)}
      #view-estados-fisicos .btn:disabled{opacity:.5;cursor:not-allowed}
      #view-estados-fisicos .ef-in{background:var(--bg3,#1c2333);border:1px solid var(--border,#2a3340);border-radius:6px;padding:6px 10px;color:var(--text1,#e6edf3);font-size:13px}
      #view-estados-fisicos .ef-info{font-size:12px;color:var(--text3,#8b949e);margin-top:6px;min-height:14px}
      #view-estados-fisicos .ef-grp{background:var(--bg2,#161b22);border:1px solid var(--border,#2a3340);border-radius:12px;padding:14px;margin-bottom:14px}
      #view-estados-fisicos .ef-grp-t{font-weight:700;margin-bottom:8px;display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px}
      #view-estados-fisicos .ef-row{display:flex;justify-content:space-between;gap:10px;padding:6px 0;border-bottom:1px solid var(--border,#2a3340);font-size:13px;align-items:center}
      #view-estados-fisicos .ef-plate{font-weight:700;font-family:monospace;letter-spacing:1px}
      @media (max-width:680px){#view-estados-fisicos .ef-cards{grid-template-columns:1fr}#view-estados-fisicos .ef-stats{grid-template-columns:repeat(2,1fr)}}
    </style>
    <div class="ef-wrap">
      <div id="ef-stats" class="ef-stats"></div>
      <div class="ef-cards">
        <div class="form-card">
          <div class="form-card-title">1 · Ingerir estados físicos (EFTM/IHTT)</div>
          <input type="file" id="ef-file-ef" accept=".xlsx,.xls">
          <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
            <label style="font-size:12px;color:var(--text3,#8b949e)">Fecha de subida:</label>
            <input type="date" id="ef-fecha" class="ef-in" value="${hoy()}">
            <button class="btn btn-gold" id="ef-subir" disabled>Subir →</button>
          </div>
          <div id="ef-info-ef" class="ef-info"></div>
        </div>
        <div class="form-card">
          <div class="form-card-title">2 · Subir ventas (productos vendidos)</div>
          <input type="file" id="ef-file-ve" accept=".xlsx,.xls">
          <button class="btn btn-gold" id="ef-conciliar" disabled>Subir →</button>
          <div id="ef-info-ve" class="ef-info">El RPA sube esto solo cada día. Usá esto únicamente para cargar un día viejo o si el RPA falló. Después dale a “Conciliar pendientes con datos guardados”.</div>
        </div>
      </div>

      <div class="form-card" style="margin-bottom:14px">
        <div class="form-card-title">3 · Conciliar aviso de cobro del IHTT (canon)</div>
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
          <input type="file" id="ef-file-aviso" accept=".pdf,application/pdf" style="max-width:320px">
          <button class="btn btn-gold" id="ef-aviso-btn" disabled>Conciliar aviso →</button>
        </div>
        <div class="ef-info">Subí el PDF del aviso de cobro (SIGRE IHTT). Se compara placa por placa contra los estados físicos: cuáles tenemos, cuáles ya se facturaron al cliente, cuáles no están en la base y cuáles vienen cobrados dos veces.</div>
      </div>
      <div id="ef-aviso-res"></div>

      <!-- Corte inicial: se usó en la primera carga. Se deja escondido por si hace falta. -->
      <div style="margin-bottom:10px">
        <button class="btn" id="ef-corte-toggle" style="font-size:12px;padding:4px 10px;color:var(--text3,#8b949e)">⚙ Corte inicial y cierres <span id="ef-corte-caret">▸</span></button>
      </div>
      <div class="form-card" id="ef-corte-card" style="margin-bottom:14px;display:none">
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:8px">
          <span style="font-size:12px;color:var(--text3,#8b949e)">Corte — Estados físicos N° &lt;</span>
          <input type="number" id="ef-cerrar-num" class="ef-in" placeholder="1951" style="width:90px">
          <span style="font-size:12px;color:var(--text3,#8b949e)">· Repotenciación N° &lt;</span>
          <input type="number" id="ef-cerrar-repot" class="ef-in" placeholder="542" style="width:90px">
          <button class="btn" id="ef-cerrar-btn">Marcar cerrados →</button>
        </div>
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
          <span style="font-size:12px;color:var(--text3,#8b949e)">Sugerir corte repot. desde CSV (formulario):</span>
          <input type="file" id="ef-csv" accept=".csv" style="max-width:220px">
          <span id="ef-csv-info" style="font-size:12px;color:var(--gold,#c8a24a)"></span>
          <span style="font-size:12px;color:var(--text3,#8b949e);margin-left:12px">Fecha de corte ventas s/placa:</span>
          <input type="date" id="ef-fecha-corte" class="ef-in" style="width:150px">
        </div>
      </div>
      <div style="text-align:center;margin:0 0 14px"><button class="btn btn-gold" id="ef-conc-guardado"><svg class=ico aria-hidden=true><use href=#i-refresh></use></svg> Conciliar pendientes con datos guardados</button> <button class="btn" id="ef-export"><svg class=ico aria-hidden=true><use href=#i-download></use></svg> Exportar Excel</button></div>
      <div id="ef-result"></div>
    </div>

    <!-- Modal conciliación manual (sin placa) -->
    <div class="modal-backdrop" id="ef-modal">
      <div class="modal" style="width:520px;max-width:94vw">
        <div class="modal-title">Conciliar venta con un estado físico</div>
        <div style="font-size:12px;color:var(--text3,#8b949e);margin-bottom:8px">Esta venta se facturó sin placa clara. Elegí a qué estado físico pendiente corresponde:</div>
        <div id="ef-modal-linea" style="font-size:13px;margin-bottom:10px;padding:8px 10px;background:var(--bg3,#1c2333);border-radius:6px"></div>
        <div id="ef-modal-yacon" style="margin-bottom:8px"></div>
        <div id="ef-modal-sug" style="margin-bottom:8px"></div>
        <div class="fld"><label>…o escribí el N° de estado físico</label>
          <input id="ef-modal-num" class="ef-in" type="text" placeholder="N° (ej. 2480) o revisión (FTT03-14213-2026)" style="width:100%;text-transform:uppercase"></div>
        <div id="ef-modal-hint" style="font-size:12px;margin-top:8px;min-height:16px"></div>
        <div class="modal-actions" style="justify-content:space-between;margin-top:14px">
          <button class="btn" id="ef-modal-cancel">Cancelar</button>
          <button class="btn btn-gold" id="ef-modal-ok">Marcar facturado</button>
        </div>
      </div>
    </div>

    <div class="modal-backdrop" id="ef-pmodal">
      <div class="modal" style="width:480px;max-width:94vw">
        <div class="modal-title">Conciliar pendiente con una factura</div>
        <div id="ef-pmodal-info" style="font-size:13px;margin-bottom:10px;padding:8px 10px;background:var(--bg3,#1c2333);border-radius:6px"></div>
        <div id="ef-pmodal-sug" style="margin-bottom:8px;max-height:260px;overflow:auto"></div>
        <div class="fld"><label>N° de factura donde se cobró (aunque la placa esté mal escrita)</label>
          <input id="ef-pmodal-fact" class="ef-in" placeholder="ej. 84858" style="width:100%"></div>
        <div id="ef-pmodal-hint" style="font-size:12px;margin-top:8px;min-height:16px"></div>
        <div class="modal-actions" style="justify-content:space-between;margin-top:14px">
          <button class="btn" id="ef-pmodal-cancel">Cancelar</button>
          <div style="display:flex;gap:8px">
            <button class="btn" id="ef-pmodal-anular" style="display:none;color:var(--red,#f85149);border-color:var(--red,#f85149)">Anular sin factura</button>
            <button class="btn btn-gold" id="ef-pmodal-ok">Marcar facturado</button>
          </div>
        </div>
      </div>
    </div>`
  }

  window.initEstadosFisicos = function () {
    const v = $('view-estados-fisicos')
    if (!v) return
    if (!v.dataset.built) { v.innerHTML = viewHTML(); v.dataset.built = '1'; wire() }
    const prof = window._currentProfile ? window._currentProfile() : null
    ES_SUPER = !!(prof && (prof.rol === 'super_admin' || prof.rol === 'superadmin'))
    cargarEstado()
  }

  function wire () {
    $('ef-file-ef').addEventListener('change', e => { $('ef-subir').disabled = !e.target.files[0] })
    $('ef-subir').addEventListener('click', subirEstados)
    $('ef-file-ve').addEventListener('change', e => { $('ef-conciliar').disabled = !e.target.files[0] })
    $('ef-conciliar').addEventListener('click', conciliarVentas)
    $('ef-conc-guardado').addEventListener('click', conciliarGuardado)
    $('ef-cerrar-btn').addEventListener('click', cerrarHasta)
    $('ef-pmodal-cancel').addEventListener('click', () => $('ef-pmodal').classList.remove('open'))
    $('ef-pmodal-ok').addEventListener('click', aplicarConciliarPlaca)
    $('ef-pmodal-anular').addEventListener('click', anularPendiente)
    let dpf; $('ef-pmodal-fact').addEventListener('input', () => { clearTimeout(dpf); dpf = setTimeout(hintConciliarPlaca, 300) })
    $('view-estados-fisicos').addEventListener('click', (e) => { const p = e.target.closest('[data-pconc]'); if (p) abrirConciliarPlaca(p.dataset.pconc) })
    $('ef-export').addEventListener('click', exportarExcel)
    $('ef-csv').addEventListener('change', e => { if (e.target.files[0]) sugerirCorte(e.target.files[0]) })
    const fc = $('ef-fecha-corte')
    if (fc) { fc.value = getFechaCorte(); fc.addEventListener('change', e => { try { localStorage.setItem(CORTE_KEY, e.target.value) } catch (x) {} }) }
    // Corte inicial: escondido por defecto (ya se usó en la primera carga)
    const ct = $('ef-corte-toggle')
    if (ct) ct.addEventListener('click', () => {
      const card = $('ef-corte-card'); const car = $('ef-corte-caret')
      const abrir = card.style.display === 'none'
      card.style.display = abrir ? '' : 'none'
      if (car) car.textContent = abrir ? '▾' : '▸'
    })
    $('ef-modal-cancel').addEventListener('click', () => $('ef-modal').classList.remove('open'))
    $('ef-modal-ok').addEventListener('click', aplicarManual)
    $('ef-modal-num').addEventListener('input', hintManual)
    $('ef-file-aviso').addEventListener('change', e => { $('ef-aviso-btn').disabled = !e.target.files[0] })
    $('ef-aviso-btn').addEventListener('click', conciliarAvisoIHTT)
  }

  // ══════════════════════════════════════════════════════════════════════
  //  CONCILIACIÓN DEL AVISO DE COBRO IHTT (canon por estado físico)
  //  El IHTT cobra un "NUEVO COBRO" por placa. Se cruza cada línea del aviso con
  //  los estados físicos de la base para ver: si lo tenemos, si ya se le facturó
  //  al cliente, si no existe en la base (posible cobro indebido) o si viene
  //  repetido (dos cobros para la misma placa y un solo estado físico).
  // ══════════════════════════════════════════════════════════════════════
  const AVISO_DIAS_VIEJO = 90   // EF más viejo que esto respecto al aviso: pudo cobrarse en un aviso anterior

  async function pdfTexto (file) {
    const lib = window.pdfjsLib
    if (!lib) throw new Error('el lector de PDF no cargó; recargá la página e intentá de nuevo')
    try { lib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js' } catch (e) {}
    const pdf = await lib.getDocument({ data: await file.arrayBuffer() }).promise
    let texto = ''
    for (let p = 1; p <= pdf.numPages; p++) {
      const tc = await (await pdf.getPage(p)).getTextContent()
      const rows = new Map()   // agrupar por renglón (misma altura), de arriba a abajo y de izquierda a derecha
      tc.items.forEach(it => { const s = (it.str || '').trim(); if (!s) return; const y = Math.round(it.transform[5]); if (!rows.has(y)) rows.set(y, []); rows.get(y).push({ x: it.transform[4], s }) })
      texto += [...rows.keys()].sort((a, b) => b - a).map(y => rows.get(y).sort((a, b) => a.x - b.x).map(i => i.s).join(' ')).join('\n') + '\n'
    }
    return texto
  }

  // Formato SIGRE: "N IHTT-3306 NUEVO COBRO DE <tipo>, PENDIENTE, <PLACA>, <RTN>, TECNIMAX S DE RL, <servicio> 134.00"
  // Un ítem puede partirse entre páginas: se quitan encabezados/pies y se une todo.
  function parsearAvisoIHTT (texto) {
    const numAviso = (texto.match(/AVISO DE COBRO:\s*(\d+)/) || [])[1] || ''
    const fEm = texto.match(/FECHA EMISI[ÓO]N:\s*(\d{2})\/(\d{2})\/(\d{4})/) || []
    const emision = fEm[3] ? `${fEm[3]}-${fEm[2]}-${fEm[1]}` : hoy()
    const totalAviso = num((texto.match(/TOTAL AVISO:\s*([\d,]+\.\d{2})/) || [])[1] || '0')
    const limpio = texto.split('\n')
      .filter(l => !/^(AVISO DE COBRO:|FECHA EMISI|FECHA VENCIMIENTO|DETALLE AVISO DE COBRO|Generado por SIGRE)/.test(l.trim()))
      .join(' ').replace(/\s+/g, ' ')
    const ini = limpio.indexOf('ITEM CODIGO DETALLE'), fin = limpio.indexOf('TOTAL AVISO')
    const cuerpo = limpio.slice(ini >= 0 ? ini : 0, fin > 0 ? fin : undefined)
    const re = /(?:^|\s)(\d{1,4})\s+(IHTT-\d{3,5})\s+(.*?)\s(\d{1,3}(?:,\d{3})*\.\d{2})(?=\s+\d{1,4}\s+IHTT-|\s*$)/g
    const items = []
    let m
    while ((m = re.exec(cuerpo))) {
      const desc = m[3]
      items.push({
        item: +m[1], codigo: m[2],
        placa: cleanPlate((desc.match(/PENDIENTE,\s*([A-Z]{3}\s?\d{4})\s*,/) || [])[1] || ''),
        tipo: ((desc.match(/NUEVO COBRO DE (.*?),\s*PENDIENTE/) || [])[1] || desc.slice(0, 40)).trim(),
        servicio: ((desc.match(/TECNIMAX S DE RL,\s*(.*)$/) || [])[1] || '').trim(),
        valor: num(m[4]),
      })
    }
    return { numAviso, emision, totalAviso, items }
  }

  // Clasifica cada línea. Si una placa viene N veces se le asignan hasta N estados
  // físicos distintos (el más cercano a la fecha del aviso primero); lo que sobra es cobro repetido.
  function cruzarAviso (av) {
    const porPlaca = {}
    ALL.forEach(e => { if (e.placa_norm) (porPlaca[e.placa_norm] = porPlaca[e.placa_norm] || []).push(e) })
    const usados = new Set()
    const dist = (e) => daysDiff(String(e.fecha_subida || '').slice(0, 10), av.emision)
    return av.items.map(it => {
      const cands = (porPlaca[it.placa] || []).filter(e => !usados.has(e.id))
      const vivos = cands.filter(e => !e.descartado).sort((a, b) => dist(a) - dist(b))
      const ef = vivos[0] || cands.sort((a, b) => dist(a) - dist(b))[0] || null
      if (ef) usados.add(ef.id)
      let estado
      if (!it.placa) estado = 'sin_placa'
      else if (!ef) estado = (porPlaca[it.placa] || []).length ? 'repetido' : 'no_en_base'
      else if (ef.descartado) estado = 'descartado'
      else if (ef.facturado) estado = 'facturado'
      else if (ef.cerrado) estado = 'cerrado'
      else estado = 'pendiente'
      const viejo = ef && dist(ef) > AVISO_DIAS_VIEJO
      return { ...it, ef, estado, viejo }
    })
  }

  const AV_ESTADOS = {
    facturado: { t: 'Facturado al cliente', c: 'var(--green,#3fb950)' },
    pendiente: { t: 'En base, SIN facturar', c: 'var(--gold,#c8a24a)' },
    cerrado: { t: 'Cerrado sin factura', c: 'var(--text2,#adbac7)' },
    descartado: { t: 'Descartado en base', c: 'var(--text2,#adbac7)' },
    no_en_base: { t: 'NO está en la base', c: 'var(--red,#f85149)' },
    repetido: { t: 'Cobro repetido', c: 'var(--red,#f85149)' },
    sin_placa: { t: 'Sin placa en el aviso', c: 'var(--red,#f85149)' },
  }
  let AV_ULT = null, AV_FILTRO = ''

  async function conciliarAvisoIHTT () {
    const file = $('ef-file-aviso').files[0]
    if (!file) return
    const cont = $('ef-aviso-res')
    cont.innerHTML = '<div class="ef-info">Leyendo el aviso…</div>'
    try {
      if (!ALL.length) await cargarEstado()
      const av = parsearAvisoIHTT(await pdfTexto(file))
      if (!av.items.length) throw new Error('no se encontraron líneas de cobro; ¿es un aviso de cobro del SIGRE IHTT?')
      const suma = Math.round(av.items.reduce((s, i) => s + i.valor, 0) * 100) / 100
      AV_ULT = { ...av, suma, filas: cruzarAviso(av) }
      AV_FILTRO = ''
      pintarAviso()
      window.logActividad?.('conciliar_aviso_ihtt', 'estados_fisicos', `Aviso ${av.numAviso}: ${av.items.length} cobros, L ${fmt(suma)}`)
    } catch (e) {
      console.error('[aviso IHTT]', e)
      cont.innerHTML = `<div class="ef-info" style="color:var(--red,#f85149)">No se pudo conciliar: ${esc(e.message || e)}</div>`
    }
  }

  function pintarAviso () {
    const R = AV_ULT, cont = $('ef-aviso-res')
    if (!R) { cont.innerHTML = ''; return }
    const grupo = (k) => R.filas.filter(f => f.estado === k)
    const monto = (arr) => arr.reduce((s, f) => s + f.valor, 0)
    const cuadra = Math.abs(R.suma - R.totalAviso) < 0.005
    const orden = ['no_en_base', 'repetido', 'sin_placa', 'pendiente', 'cerrado', 'descartado', 'facturado']
    const tarjetas = orden.filter(k => grupo(k).length).map(k => `
      <button class="ef-stat" data-avf="${k}" style="cursor:pointer;${AV_FILTRO === k ? 'outline:2px solid ' + AV_ESTADOS[k].c : ''}">
        <div style="font-size:22px;font-weight:700;color:${AV_ESTADOS[k].c}">${grupo(k).length}</div>
        <div style="font-size:11px">${AV_ESTADOS[k].t}</div>
        <div style="font-size:11px;color:var(--text3,#8b949e)">L. ${fmt(monto(grupo(k)))}</div>
      </button>`).join('')
    const viejos = R.filas.filter(f => f.viejo && f.estado !== 'no_en_base')
    const vis = R.filas.filter(f => !AV_FILTRO || f.estado === AV_FILTRO)
      .sort((a, b) => orden.indexOf(a.estado) - orden.indexOf(b.estado) || a.item - b.item)
    cont.innerHTML = `
      <div class="form-card" style="margin-bottom:14px">
        <div class="ef-grp-t">
          <span>Aviso ${esc(R.numAviso)} · ${esc(R.emision)} · ${R.items.length} cobros · L. ${fmt(R.suma)}</span>
          <span style="font-size:12px;color:${cuadra ? 'var(--green,#3fb950)' : 'var(--red,#f85149)'}">${cuadra ? '✓ suma igual al total del aviso' : `⚠ el aviso dice L. ${fmt(R.totalAviso)}: revisar lectura`}</span>
        </div>
        <div class="ef-stats" style="margin-top:8px">${tarjetas}
          ${AV_FILTRO ? '<button class="ef-stat" data-avf="" style="cursor:pointer"><div style="font-size:13px;font-weight:600">Ver todo</div></button>' : ''}</div>
        ${viejos.length ? `<div class="ef-info" style="color:var(--gold,#c8a24a)">⚠ ${viejos.length} placa(s) se cruzaron con un estado físico de hace más de ${AV_DIAS_VIEJO} días: puede que ese ya se haya cobrado en un aviso anterior y este sea un cobro nuevo sin estado físico. Están marcadas con ⏳.</div>` : ''}
        <div style="text-align:right;margin:6px 0"><button class="btn" id="ef-aviso-xls"><svg class=ico aria-hidden=true><use href=#i-download></use></svg> Excel de la conciliación</button></div>
        <div style="max-height:520px;overflow:auto">
          <table style="width:100%;font-size:12px">
            <thead><tr><th>Ítem</th><th>Placa</th><th>Tipo</th><th style="text-align:right">Valor</th><th>Estado</th><th>EF N°</th><th>Fecha EF</th><th>Propietario</th><th>Factura</th></tr></thead>
            <tbody>${vis.map(f => `<tr>
              <td>${f.item}</td><td class="ef-plate">${esc(f.placa || '—')}</td>
              <td>${esc(f.tipo)}</td><td style="text-align:right">${fmt(f.valor)}</td>
              <td style="color:${AV_ESTADOS[f.estado].c};font-weight:600">${AV_ESTADOS[f.estado].t}${f.viejo ? ' ⏳' : ''}</td>
              <td>${f.ef ? esc(f.ef.numero) : ''}</td><td>${f.ef ? esc(String(f.ef.fecha_subida || '').slice(0, 10)) : ''}</td>
              <td>${f.ef ? esc(f.ef.propietario || '') : ''}</td>
              <td>${f.ef && f.ef.facturado ? esc(f.ef.factura_ref || '') + (f.ef.fecha_factura ? ' · ' + esc(String(f.ef.fecha_factura).slice(0, 10)) : '') : ''}</td>
            </tr>`).join('')}</tbody>
          </table>
        </div>
      </div>`
    cont.querySelectorAll('[data-avf]').forEach(b => b.addEventListener('click', () => { AV_FILTRO = b.dataset.avf; pintarAviso() }))
    $('ef-aviso-xls').addEventListener('click', exportarAviso)
  }

  function exportarAviso () {
    const R = AV_ULT
    if (!R || !window.XLSX) return
    const filas = R.filas.map(f => ({
      'Ítem': f.item, 'Código': f.codigo, 'Placa': f.placa, 'Tipo': f.tipo, 'Servicio': f.servicio, 'Valor': f.valor,
      'Estado': AV_ESTADOS[f.estado].t + (f.viejo ? ' (EF antiguo)' : ''),
      'EF N°': f.ef?.numero ?? '', 'Fecha EF': String(f.ef?.fecha_subida || '').slice(0, 10), 'Categoría EF': f.ef?.categoria || '',
      'Propietario': f.ef?.propietario || '', 'Factura': f.ef?.facturado ? (f.ef.factura_ref || '') : '',
      'Fecha factura': f.ef?.facturado ? String(f.ef.fecha_factura || '').slice(0, 10) : '', 'Monto facturado': f.ef?.facturado ? (f.ef.monto ?? '') : '',
    }))
    const ws = window.XLSX.utils.json_to_sheet(filas)
    const wb = window.XLSX.utils.book_new()
    window.XLSX.utils.book_append_sheet(wb, ws, 'Conciliación')
    window.XLSX.writeFile(wb, `Conciliacion_aviso_IHTT_${R.numAviso || R.emision}.xlsx`)
    window.logDescarga?.('Conciliación de aviso IHTT (Excel)', `aviso ${R.numAviso || R.emision}`)
  }

  // Expuesto solo para pruebas del lector (no toca datos)
  window._efAviso = { parsearAvisoIHTT, cruzarAviso: (av, all) => { const prev = ALL; ALL = all; try { return cruzarAviso(av) } finally { ALL = prev } } }

  function leerXlsx (file, cb) {
    if (!window.XLSX) { toast('Falta la librería XLSX', 'error'); return }
    const r = new FileReader()
    r.onload = (e) => { try { cb(window.XLSX.read(new Uint8Array(e.target.result), { type: 'array' })) } catch (err) { console.error('[EF xlsx]', err); toast('No se pudo leer el archivo', 'error') } }
    r.readAsArrayBuffer(file)
  }

  async function fetchAll (query) {
    const out = []; let from = 0; const step = 1000
    for (let i = 0; i < 30; i++) {
      const { data, error } = await query.range(from, from + step - 1)
      if (error) throw error
      out.push(...(data || []))
      if (!data || data.length < step) break
      from += step
    }
    return out
  }

  async function cargarEstado () {
    const st = $('ef-stats')
    try {
      const rows = await fetchAll(sb().from('estados_fisicos').select('id,numero,revision,placa_norm,propietario,tipo,servicio,categoria,fecha_subida,facturado,cerrado,descartado,conciliado_manual,fecha_factura,factura_ref,monto').order('numero', { ascending: true }))
      ALL = rows
      const fact = rows.filter(r => r.facturado)
      const cerr = rows.filter(r => r.cerrado && !r.facturado)
      const desc = rows.filter(r => r.descartado && !r.facturado)
      PEND = rows.filter(r => !r.facturado && !r.cerrado && !r.descartado)
      const factEF = fact.filter(r => r.categoria === 'estado_fisico')
      const suma = factEF.reduce((a, r) => a + (Number(r.monto) || 0), 0)
      const prom = factEF.length ? suma / factEF.length : 0
      ESTADO = { total: rows.length, facturados: fact.length, pendientes: PEND.length, cerrados: cerr.length, descartados: desc.length }
      const card = (n, l, color, sub) => `<div class="ef-stat"><div class="n" style="color:${tcol(color,'fg')}">${n}</div><div class="l">${l}</div>${sub ? `<div class="l" style="color:${tcol(color,'fg')};margin-top:2px">${sub}</div>` : ''}</div>`
      st.innerHTML =
        card(rows.length, 'Estados físicos', 'var(--text1,#e6edf3)') +
        card(fact.length, 'Facturados', 'var(--green,#16a34a)', `L. ${fmt(suma)} · prom L. ${fmt(prom)}`) +
        card(PEND.length, 'Pendientes de facturar', 'var(--amber,#f59e0b)') +
        card(PEND.filter(r => r.categoria === 'repotenciacion').length, 'Repotenciación pend.', 'var(--text3,#8b949e)') +
        card(cerr.length, 'Cerrados', 'var(--text3,#8b949e)') +
        card(desc.length, 'Descartados (sin cobro)', 'var(--red,#f85149)')
      if (!ULTIMA) renderPendientes()
    } catch (e) { console.error('[EF estado]', e); st.innerHTML = `<div style="color:var(--red,#f85149)">Error: ${esc(e.message || e)}</div>` }
  }

  // ── 1) INGESTA de estados físicos ──
  function subirEstados () {
    const file = $('ef-file-ef').files[0]; if (!file) return
    const fsub = $('ef-fecha').value || hoy()
    $('ef-subir').disabled = true; $('ef-info-ef').textContent = 'Leyendo…'
    leerXlsx(file, async (wb) => {
      const rows = []; const vistas = new Set()
      wb.SheetNames.forEach(sh => {
        const U = sh.toUpperCase()
        const categoria = U.includes('REPOT') ? 'repotenciacion' : (U.includes('FISIC') ? 'estado_fisico' : 'estado_fisico')
        const data = window.XLSX.utils.sheet_to_json(wb.Sheets[sh], { header: 1, defval: '' })
        data.forEach(row => {
          const pl = cleanPlate(row[4])
          if (!PLATE1.test(pl)) return
          const rev = String(row[1] || '').trim() || null
          const key = rev || (pl + '|' + String(row[0] || ''))
          if (vistas.has(key)) return; vistas.add(key)
          rows.push({
            numero: parseInt(String(row[0]).replace(/[^0-9]/g, ''), 10) || null,
            revision: rev, placa: String(row[4] || '').trim().toUpperCase(), placa_norm: pl,
            servicio: String(row[2] || '').trim(), tipo: String(row[3] || '').trim(),
            propietario: String(row[5] || '').trim(), resultado: String(row[6] || '').trim(),
            categoria, fecha_subida: fsub, origen: 'excel_eftm'
          })
        })
      })
      if (!rows.length) { $('ef-info-ef').textContent = 'No se encontraron placas válidas.'; $('ef-subir').disabled = false; return }
      try {
        let nuevos = 0
        for (let i = 0; i < rows.length; i += 500) {
          const lote = rows.slice(i, i + 500)
          const { data, error } = await sb().from('estados_fisicos').upsert(lote, { onConflict: 'revision', ignoreDuplicates: true }).select('id')
          if (error) throw error
          nuevos += (data ? data.length : 0)
        }

        // ── Resincronizar correlativos ──
        // El N° del IHTT NO es estable: si borran una revisión, todos los
        // posteriores se corren (el 2509 de ayer es el 2508 de hoy). La identidad
        // es la REVISIÓN. Como el upsert ignora los que ya existen, sus N° quedan
        // congelados con el valor viejo → se duplican contra los nuevos.
        // Acá se le pone a cada revisión el N° que trae el reporte de hoy.
        let resync = 0
        const conRev = rows.filter(r => r.revision && r.numero)
        if (conRev.length) {
          const revs = conRev.map(r => r.revision)
          const actuales = []
          for (let i = 0; i < revs.length; i += 300) {
            const { data } = await sb().from('estados_fisicos').select('id,revision,numero').in('revision', revs.slice(i, i + 300))
            if (data) actuales.push(...data)
          }
          const numDe = {}
          conRev.forEach(r => { numDe[r.revision] = r.numero })
          const cambiar = actuales.filter(a => numDe[a.revision] != null && a.numero !== numDe[a.revision])
          for (const a of cambiar) {
            const { error } = await sb().from('estados_fisicos').update({ numero: numDe[a.revision] }).eq('id', a.id)
            if (!error) resync++
          }
        }

        const msgResync = resync ? ` · ${resync} N° corregidos (el IHTT corrió los correlativos)` : ''
        $('ef-info-ef').textContent = `✓ ${rows.length} leídos · ${nuevos} nuevos ingresados (fecha ${fsub}) · ${rows.length - nuevos} ya existían${msgResync}`
        toast(`${nuevos} estados físicos nuevos${resync ? ` · ${resync} N° resincronizados` : ''}`, 'success')
        ULTIMA = null; await cargarEstado()
      } catch (e) { console.error('[EF subir]', e); $('ef-info-ef').textContent = 'Error: ' + (e.message || e); toast('Error al subir', 'error') }
      $('ef-subir').disabled = false
    })
  }

  // ── 2) CONCILIACIÓN con productos vendidos ──
  //
  // El reporte llega en dos formatos distintos y hay que leer los dos:
  //
  //   · ALPHA (hasta octubre 2026): "Servicios y productos vendidos", una sola
  //     hoja plana de 20 columnas, una fila por línea, con la fecha en la A.
  //   · APP NUEVA: "ventas-productos", una fila por FACTURA y debajo un bloque
  //     PRODUCTOS con sus líneas; hojas Contado y Crédito; fecha ISO con hora.
  //
  // Los dos terminan en el mismo registro de productos_vendidos.

  // Alpha escribía 10/07/2026; la app nueva, 2026-10-31 09:52:00.
  const fechaDeReporte = (v) => {
    const iso = String(v).trim().match(/^(\d{4})-(\d{2})-(\d{2})/)
    return iso ? iso[0] : fechaISO(v)
  }

  const esEncabezadoNuevo = (f) => String(f[0]).trim().toLowerCase() === 'no. factura interna'

  // "Productos vendidos" de la app nueva: una fila por línea, con fecha y las dos
  // facturas. A diferencia del reporte de ventas, trae también los estados físicos
  // cobrados como servicio (código ALPHA-2296), que allá no tienen bloque PRODUCTOS.
  // Columnas: 0 fecha · 1 interna · 2 electrónica · 3 cliente · 4 código · 5 producto ·
  // 6 descripción · 7 costo · 8 cantidad · 9 precio sin IVA · 10 IVA % · 11 con IVA · 12 total.
  const esEncabezadoProductos = (f) => String(f[0]).trim() === 'Fecha' && String(f[1]).trim() === 'No. Factura' && String(f[6]).trim() === 'Descripción'

  function filasFormatoProductos (filas) {
    const inicio = filas.findIndex(esEncabezadoProductos)
    if (inicio < 0) return []
    const out = []
    filas.slice(inicio + 1).forEach(row => {
      const fecha = fechaDeReporte(row[0]); if (!fecha) return
      const nombre = String(row[5] == null ? '' : row[5]).trim()
      const rec = marcarEF({
        fecha, no_factura: String(row[1] == null ? '' : row[1]).trim(), no_consecutivo: String(row[2] == null ? '' : row[2]).trim(),
        cajero: '', ced_cliente: '', cliente: String(row[3] == null ? '' : row[3]).trim(),
        cod_producto: String(row[4] == null ? '' : row[4]).trim(), cod_cabys: '', producto: String(row[6] == null ? '' : row[6]).trim() || nombre,
        moneda: '', costo: num(row[7]), cantidad: num(row[8]), precio_sin_iva: num(row[9]),
        iva_pct: String(row[10] == null ? '' : row[10]).trim(), precio_con_iva: num(row[11]), total: num(row[12]),
        marca: '', categoria: '', sub_categoria: '', proveedor: ''
      })
      // El producto se llama "ESTADO FISICO 2" aunque la descripción venga con otra palabra
      if (!rec.es_estado_fisico && nombre.toUpperCase().includes('ESTADO F')) {
        rec.es_estado_fisico = true; rec.placa_norm = findPlates(rec.producto.toUpperCase())[0] || null
      }
      out.push(rec)
    })
    return out
  }

  // Marca de estado físico / repotenciación: misma regla para los dos formatos.
  function marcarEF (rec) {
    const codp = rec.cod_producto.toUpperCase(); const prod = rec.producto.toUpperCase()
    // Línea sin código cuya descripción es solo placa(s), ej. "TCA0802": la cajera no
    // escribió "estado físico" pero es eso lo que se cobró.
    const soloPlacas = !codp.trim() && /^([A-Z]{3}[\s-]?[0-9]{4}[\s,;/-]*)+$/.test(prod.trim())
    const esEF = soloPlacas || codp.includes('ESTADO F') || prod.includes('ESTADO F') || codp.includes('REPOTENCIA') || prod.includes('REPOTENCIA')
    const placas = esEF ? findPlates(prod) : []
    return Object.assign(rec, { es_estado_fisico: esEF, placa_norm: placas[0] || null, origen: 'excel_prod_vendidos' })
  }

  function filasFormatoAlpha (filas) {
    const out = []
    filas.forEach(row => {
      const fecha = fechaDeReporte(row[0]); if (!fecha) return   // saltea encabezado/títulos
      out.push(marcarEF({
        fecha, no_factura: String(row[1] || '').trim(), no_consecutivo: String(row[2] || '').trim(),
        cajero: String(row[3] || '').trim(), ced_cliente: String(row[4] || '').trim(), cliente: String(row[5] || '').trim(),
        cod_producto: String(row[6] || '').trim(), cod_cabys: String(row[7] || '').trim(), producto: String(row[8] || '').trim(),
        moneda: String(row[9] || '').trim(), costo: num(row[10]), cantidad: num(row[11]), precio_sin_iva: num(row[12]),
        iva_pct: String(row[13] || '').trim(), precio_con_iva: num(row[14]), total: num(row[15]),
        marca: String(row[16] || '').trim(), categoria: String(row[17] || '').trim(), sub_categoria: String(row[18] || '').trim(),
        proveedor: String(row[19] || '').trim()
      }))
    })
    return out
  }

  // Columnas de la factura: 0 interna · 4 electrónica · 7 facturado por ·
  // 10 cliente · 11 RTN · 14 moneda · 17 fecha.
  // Columnas del bloque: 1 código · 2 CABYS · 3 descripción · 5 cantidad ·
  // 8 costo · 9 precio unitario · 10 total.
  function filasFormatoNuevo (filas) {
    const inicio = filas.findIndex(esEncabezadoNuevo)
    if (inicio < 0) return []
    const out = []
    let fac = null; let enBloque = false; let saltarCabecera = false
    for (let i = inicio + 1; i < filas.length; i++) {
      const row = filas[i]
      const a = String(row[0] == null ? '' : row[0]).trim()
      if (/^RESUMEN DE TOTALES/i.test(a)) break
      if (a.toUpperCase() === 'PRODUCTOS') { enBloque = true; saltarCabecera = true; continue }
      if (a) { fac = row; enBloque = false; continue }      // arranca otra factura
      if (!enBloque) continue
      if (saltarCabecera) { saltarCabecera = false; continue }   // la fila "Código | CABYS | …"
      const codigo = String(row[1] == null ? '' : row[1]).trim()
      const desc = String(row[3] == null ? '' : row[3]).trim()
      if (!codigo && !desc) { enBloque = false; continue }   // la línea en blanco cierra el bloque
      if (!fac) continue
      // Las líneas vienen SIN ISV; el de Alpha traía el total con ISV y la conciliación
      // prorratea ese. Se lleva cada línea con el ISV de su factura (Subtotal + Impuestos).
      const subFac = num(fac[18])
      const conIsv = subFac > 0 ? (subFac + num(fac[19])) / subFac : 1
      out.push(marcarEF({
        fecha: fechaDeReporte(fac[17]),
        no_factura: String(fac[0] == null ? '' : fac[0]).trim(),
        no_consecutivo: String(fac[4] == null ? '' : fac[4]).trim(),
        cajero: String(fac[7] == null ? '' : fac[7]).trim(),
        ced_cliente: String(fac[11] == null ? '' : fac[11]).trim(),
        cliente: String(fac[10] == null ? '' : fac[10]).trim(),
        cod_producto: codigo, cod_cabys: String(row[2] == null ? '' : row[2]).trim(), producto: desc,
        moneda: String(fac[14] == null ? '' : fac[14]).trim(),
        costo: num(row[8]), cantidad: num(row[5]), precio_sin_iva: num(row[9]),
        iva_pct: '', precio_con_iva: Math.round(num(row[9]) * conIsv * 100) / 100, total: Math.round(num(row[10]) * conIsv * 100) / 100,
        marca: '', categoria: '', sub_categoria: '', proveedor: ''
      }))
    }
    return out.filter(r => r.fecha)
  }

  function conciliarVentas () {
    const file = $('ef-file-ve').files[0]; if (!file) return
    $('ef-conciliar').disabled = true; $('ef-info-ve').textContent = 'Leyendo…'
    leerXlsx(file, async (wb) => {
      // Todas las hojas: el formato nuevo reparte las facturas entre Contado y Crédito.
      const hojas = wb.SheetNames.map(h => window.XLSX.utils.sheet_to_json(wb.Sheets[h], { header: 1, defval: '' }))
      const nuevo = hojas.some(f => f.some(esEncabezadoNuevo))
      const prodVend = hojas.some(f => f.some(esEncabezadoProductos))
      const lector = prodVend ? filasFormatoProductos : (nuevo ? filasFormatoNuevo : filasFormatoAlpha)
      const pvRows = hojas.reduce((acc, filas) => acc.concat(lector(filas)), [])
      if (!pvRows.length) { $('ef-info-ve').textContent = 'No se encontraron líneas en el reporte.'; $('ef-conciliar').disabled = false; return }

      try {
        // Guardar TODAS las líneas en el histórico (dedup por linea_hash).
        // NO se concilia acá: para eso está "Conciliar pendientes con datos guardados".
        // linea_hash no alcanza entre formatos (Alpha y app nueva dan otro hash para la
        // misma venta): se omite la línea si su factura ya tiene ese mismo producto.
        const nums = [...new Set(pvRows.map(r => r.no_factura).filter(Boolean))]
        const ya = new Set()
        for (let i = 0; i < nums.length; i += 150) {
          const { data: ex, error } = await sb().from('productos_vendidos').select('no_factura,producto').in('no_factura', nums.slice(i, i + 150))
          if (error) throw error
          ;(ex || []).forEach(r => ya.add(clavePV(r)))
        }
        const nuevas = pvRows.filter(r => !ya.has(clavePV(r)))
        let guardados = 0
        for (let i = 0; i < nuevas.length; i += 500) {
          const { data: d, error } = await sb().from('productos_vendidos').upsert(nuevas.slice(i, i + 500), { onConflict: 'linea_hash', ignoreDuplicates: true }).select('id')
          if (error) throw error
          guardados += (d ? d.length : 0)
        }
        const ef = pvRows.filter(r => r.es_estado_fisico).length
        // Se dice qué formato se leyó: si alguien sube el archivo equivocado,
        // el número de líneas solo no alcanza para darse cuenta.
        $('ef-info-ve').textContent = `✓ ${pvRows.length} líneas leídas (${prodVend ? 'productos vendidos, app nueva' : (nuevo ? 'app nueva' : 'Alpha')}) · ${guardados} nuevas guardadas (${pvRows.length - guardados} ya existían) · ${ef} de estado físico. Ahora dale a "Conciliar pendientes con datos guardados".`
        toast(`${guardados} líneas guardadas`, 'success')
      } catch (e) { console.error('[EF subir ventas]', e); $('ef-info-ve').textContent = 'Error: ' + (e.message || e); toast('Error al subir', 'error') }
      $('ef-conciliar').disabled = false
    })
  }

  // Una venta = factura + descripción. Sirve para no guardar ni contar dos veces la
  // misma línea cuando se subió el mismo día con el reporte de Alpha y el de la app nueva.
  function clavePV (r) {
    // Los espacios no cuentan: Alpha escribía "ESTADO FISICO  JDN…" (doble) y la app nueva uno solo
    return `${String(r.no_factura || '').trim()}|${String(r.producto || '').trim().toUpperCase().replace(/\s+/g, ' ')}`
  }

  // Quita las líneas repetidas; se queda con la de Alpha. La app nueva guarda la
  // factura electrónica completa (000-002-01-…) en no_consecutivo; Alpha solo el número.
  function sinRepetidas (rows) {
    const m = new Map()
    rows.forEach(r => {
      const k = clavePV(r); const prev = m.get(k)
      const deAlpha = x => !String(x.no_consecutivo || '').includes('-')
      if (!prev || (!deAlpha(prev) && deAlpha(r))) m.set(k, r)
    })
    return [...m.values()]
  }

  const claveLinea = (factura, montoLinea) => `${String(factura)}|${(Number(montoLinea) || 0).toFixed(2)}`

  // Cuántos estados físicos cubre una factura. Una placa de la descripción que no casó
  // (mal escrita) es justo la que se concilia a mano: la conciliada a mano ocupa ese
  // hueco en vez de sumarse aparte. Solo suma las que pasen de los huecos.
  function totalPlacasLinea (descPlacas, casadas, manuales) {
    return Math.max(descPlacas, casadas + manuales)
  }

  // Núcleo de conciliación: por cada línea con placa marca UN estado físico Y
  // UNA repotenciación de esa placa (misma factura — la repot. se deriva del EF).
  async function conciliarLineas (lineas) {
    await cargarEstado()
    const byActivo = {}; const byCerrado = {}
    ALL.filter(e => !e.descartado).forEach(e => { const m = e.cerrado ? byCerrado : byActivo; (m[e.placa_norm] = m[e.placa_norm] || []).push(e) })
    Object.values(byActivo).forEach(a => a.sort((x, y) => (x.numero || 0) - (y.numero || 0)))
    Object.values(byCerrado).forEach(a => a.sort((x, y) => (x.numero || 0) - (y.numero || 0)))
    // E.Físico conciliados a mano por factura (placas mal escritas que no están en la descripción): suman al total
    // Por factura Y línea: una factura puede traer varias líneas de estado físico, cada
    // una con su total (monto_linea), y la conciliada a mano cuenta solo en la suya.
    const manualCount = {}
    ALL.filter(e => e.conciliado_manual && e.categoria === 'estado_fisico' && e.factura_ref)
      .forEach(e => { const k = claveLinea(e.factura_ref, e.monto_linea); manualCount[k] = (manualCount[k] || 0) + 1 })
    const usados = new Set(); const updates = []; const conciliados = []; const sinMatch = []; const sinPlaca = []; const manualFix = []
    const fCorte = getFechaCorte()
    const preCorte = (l) => fCorte && l.fecha && l.fecha < fCorte
    lineas.forEach(l => {
      if (!l.placas.length) {
        if (preCorte(l)) return
        if (/CANCELAC|ABONO|PAGO PENDIENTE|CUENTA PENDIENTE/.test(String(l.producto).toUpperCase())) return
        sinPlaca.push(l); return
      }
      // Primero se eligen los registros de cada placa; el prorrateo necesita saber cuántas casaron
      const picks = []
      l.placas.forEach(pl => {
        let reabrir = false
        let cands = (byActivo[pl] || []).filter(e => !usados.has(e.id) && !e.conciliado_manual)
        if (!cands.length && preCorte(l)) { cands = (byCerrado[pl] || []).filter(e => !usados.has(e.id) && !e.conciliado_manual); reabrir = true }
        if (!cands.length) return
        ;['estado_fisico', 'repotenciacion'].forEach(cat => {
          const cc = cands.filter(e => e.categoria === cat && !usados.has(e.id))
          if (!cc.length) return
          // Si la placa tiene varios, primero el que ya estaba en esta factura (el más cercano
          // en fecha si hay dos), luego uno libre; uno de otra factura queda de último.
          const rango = e => String(e.factura_ref) === String(l.factura) ? 0 : (!e.facturado ? 1 : 2)
          const pick = cc.slice().sort((a, b) => rango(a) - rango(b) ||
            (rango(a) === 0 ? daysDiff(l.fecha, a.fecha_subida) - daysDiff(l.fecha, b.fecha_subida) : 0) ||
            ((daysDiff(l.fecha, a.fecha_subida) <= 3 ? 0 : 1) - (daysDiff(l.fecha, b.fecha_subida) <= 3 ? 0 : 1)) ||
            (a.numero || 0) - (b.numero || 0))[0]
          usados.add(pick.id)
          picks.push({ pick, pl, reabrir })
        })
      })
      const N = totalPlacasLinea(l.placas.length, new Set(picks.map(p => p.pl)).size, manualCount[claveLinea(l.factura, l.monto)] || 0)
      const prorat = N ? Math.round((l.monto / N) * 100) / 100 : l.monto
      picks.forEach(({ pick, pl, reabrir }) => {
        const upd = { id: pick.id, facturado: true, fecha_factura: l.fecha, factura_ref: l.factura, monto: prorat, factura_compartida: N > 1, placas_linea: N, monto_linea: l.monto }
        if (reabrir) upd.cerrado = false
        updates.push(upd)
        conciliados.push({ numero: pick.numero, placa: pl, categoria: pick.categoria, propietario: pick.propietario, fecha: l.fecha, factura: l.factura, consecutivo: l.consecutivo || '', linea: l.pv_id, monto: prorat, compartida: N > 1, placas_linea: N, monto_linea: l.monto })
      })
      if (!picks.length) sinMatch.push(l)
      // Las conciliadas a mano de esta factura quedan con el mismo prorrateo
      if (manualCount[claveLinea(l.factura, l.monto)]) manualFix.push({ factura: l.factura, monto: prorat, placas_linea: N, monto_linea: l.monto, factura_compartida: N > 1 })
    })
    for (let i = 0; i < updates.length; i += 500) {
      const { error } = await sb().from('estados_fisicos').upsert(updates.slice(i, i + 500))
      if (error) throw error
    }
    // Un registro que quedó marcado con una factura de esta corrida pero ya no le toca
    // (ej. la placa tiene dos estados físicos y la factura cobró uno) vuelve a pendiente.
    // Los conciliados a mano no se tocan, ni las repotenciaciones: no llevan monto propio.
    const facturasVistas = new Set(lineas.map(l => String(l.factura)))
    const elegidos = new Set(updates.map(u => u.id))
    const liberar = ALL.filter(e => e.categoria === 'estado_fisico' && e.facturado && !e.conciliado_manual && e.factura_ref &&
      facturasVistas.has(String(e.factura_ref)) && !elegidos.has(e.id)).map(e => e.id)
    for (let i = 0; i < liberar.length; i += 150) {
      const { error } = await sb().from('estados_fisicos').update({ facturado: false, factura_ref: null, fecha_factura: null, monto: 0, factura_compartida: false, placas_linea: 1, monto_linea: 0 }).in('id', liberar.slice(i, i + 150))
      if (error) throw error
    }
    for (const m of manualFix) {
      const { factura, ...campos } = m
      const { error } = await sb().from('estados_fisicos').update(campos).eq('factura_ref', factura).eq('conciliado_manual', true).eq('monto_linea', campos.monto_linea)
      if (error) throw error
    }
    // incluir los conciliados a mano (facturados que no matchean ninguna línea, ej. placa mal escrita)
    const yaEnLista = new Set(conciliados.map(c => c.numero + '|' + c.placa))
    const fixPorFactura = new Map(manualFix.map(m => [claveLinea(m.factura, m.monto_linea), m]))
    const consecPorFactura = new Map(lineas.map(l => [String(l.factura), l.consecutivo || '']))
    ALL.filter(e => e.facturado && e.conciliado_manual && !e.descartado).forEach(e => {
      const k = e.numero + '|' + e.placa_norm
      const fx = fixPorFactura.get(claveLinea(e.factura_ref, e.monto_linea))   // ALL se cargó antes de recalcular
      const monto = fx ? fx.monto : e.monto; const placas = fx ? fx.placas_linea : (e.placas_linea || 1)
      if (!yaEnLista.has(k)) { yaEnLista.add(k); conciliados.push({ numero: e.numero, placa: e.placa_norm, categoria: e.categoria, propietario: e.propietario, fecha: e.fecha_factura, factura: e.factura_ref, consecutivo: consecPorFactura.get(String(e.factura_ref)) || '', monto, compartida: placas > 1, placas_linea: placas, monto_linea: fx ? fx.monto_linea : (e.monto_linea || e.monto) }) }
    })
    ULTIMA = { conciliados, sinMatch, sinPlaca, liberados: liberar.length }
    await cargarEstado(); renderResultado()
    return ULTIMA
  }

  // Conciliar usando lo YA guardado en productos_vendidos (sin resubir)
  async function conciliarGuardado () {
    const btn = $('ef-conc-guardado'); if (btn) { btn.disabled = true; btn.textContent = 'Conciliando…' }
    try {
      // El cliente es la única pista de las líneas que dicen solo "ESTADO FISICO":
      // sin placa en el texto, lo que queda es cruzar quién pagó contra el propietario
      // del vehículo. El esquema no está versionado, así que si esta base no tiene la
      // columna se sigue sin ella en vez de dejar la pantalla sin conciliar.
      const COLS = 'id,fecha,no_factura,no_consecutivo,producto,total,precio_con_iva'
      const traerPV = (cols) => fetchAll(sb().from('productos_vendidos').select(cols)
        .eq('es_estado_fisico', true).eq('ef_ignorado', false).order('fecha', { ascending: true }))
      let pv, hayCliente = true
      try { pv = await traerPV(COLS + ',cliente') } catch (e) {
        console.warn('[EF] productos_vendidos sin columna cliente:', e.message || e)
        hayCliente = false; pv = await traerPV(COLS)
      }
      const lineas = sinRepetidas(pv).map(r => ({ pv_id: r.id, fecha: r.fecha, factura: r.no_factura, consecutivo: r.no_consecutivo || '', producto: r.producto, cliente: hayCliente ? (r.cliente || '') : '', placas: findPlates(String(r.producto).toUpperCase()), monto: r.total || r.precio_con_iva }))
      const R = await conciliarLineas(lineas)
      toast(`${R.conciliados.length} conciliados${R.liberados ? ` · ${R.liberados} vuelven a pendientes (estaban de más en su factura)` : ''}`, 'success')
    } catch (e) { console.error('[EF conc guardado]', e); toast('Error: ' + (e.message || e), 'error') }
    if (btn) { btn.disabled = false; btn.textContent = '🔄 Conciliar pendientes con datos guardados' }
  }

  // Sugerir el N° de corte de repotenciación: toma las primeras 50 placas del CSV
  // (las más viejas, del 17/03/2026) y busca el menor N° donde aparecen en repotenciación.
  function cortePorGap (nums) {
    if (!nums.length) return ''
    if (nums.length < 4) return nums[0]
    let maxGap = -1; let corte = nums[0]
    for (let i = 1; i < nums.length; i++) { const g = nums[i] - nums[i - 1]; if (g > maxGap) { maxGap = g; corte = nums[i] } }
    return corte
  }

  function sugerirCorte (file) {
    const info = $('ef-csv-info'); info.textContent = 'Leyendo…'
    const r = new FileReader()
    r.onload = async (e) => {
      try {
        const lineas = String(e.target.result).split(/\r?\n/)
        const ref = []
        for (let i = 1; i < lineas.length && ref.length < 50; i++) {
          const cols = lineas[i].split(','); const pl = cleanPlate(cols[2] || '')
          if (PLATE1.test(pl)) ref.push(pl)
        }
        const refSet = new Set(ref)
        const rows = await fetchAll(sb().from('estados_fisicos').select('numero,placa_norm,categoria').in('categoria', ['repotenciacion', 'estado_fisico']))
        const numsRe = rows.filter(x => x.categoria === 'repotenciacion' && refSet.has(x.placa_norm) && x.numero).map(x => x.numero).sort((a, b) => a - b)
        const numsEF = rows.filter(x => x.categoria === 'estado_fisico' && refSet.has(x.placa_norm) && x.numero).map(x => x.numero).sort((a, b) => a - b)
        const corteRe = cortePorGap(numsRe)                       // cluster denso (salto más grande)
        const corteEF = numsEF.length ? numsEF[0] : ''            // estados físicos: consecutivos -> el mínimo
        if (corteRe) $('ef-cerrar-repot').value = corteRe
        if (corteEF) $('ef-cerrar-num').value = corteEF
        info.textContent = `${ref.length} placas ref · EF corte N° ${corteEF || '—'} · Repot corte N° ${corteRe || '—'} (${numsRe.length} coincid.)`
      } catch (err) { console.error('[EF csv]', err); info.textContent = 'Error al leer el CSV' }
    }
    r.readAsText(file)
  }

  // Cierre administrativo por N°: EF < numEF y repotenciación < numRepot se cierran.
  // Las repotenciaciones que quedan (>= corte) sin estado físico son HUÉRFANAS (a justificar).
  async function cerrarHasta () {
    const numEF = parseInt($('ef-cerrar-num').value, 10)
    const numRepot = parseInt($('ef-cerrar-repot').value, 10)
    if (!numEF && !numRepot) { toast('Ingresá al menos un N° de corte', 'error'); return }
    if (!confirm(`¿Marcar como CERRADOS los estados físicos con N° < ${numEF || '—'} y las repotenciaciones con N° < ${numRepot || '—'}? No se podrán conciliar.`)) return
    const btn = $('ef-cerrar-btn'); btn.disabled = true; btn.textContent = 'Cerrando…'
    try {
      if (numEF) {
        const { error } = await sb().from('estados_fisicos').update({ cerrado: true }).eq('categoria', 'estado_fisico').lt('numero', numEF).eq('facturado', false).eq('cerrado', false)
        if (error) throw error
      }
      if (numRepot) {
        const { error } = await sb().from('estados_fisicos').update({ cerrado: true }).eq('categoria', 'repotenciacion').lt('numero', numRepot).eq('facturado', false).eq('cerrado', false)
        if (error) throw error
      }
      // recalcular huérfanas: repotenciaciones pendientes (>= corte) cuya placa no tiene estado físico
      const all = await fetchAll(sb().from('estados_fisicos').select('id,numero,placa_norm,propietario,categoria,facturado,cerrado'))
      const efPlate = new Set(all.filter(e => e.categoria === 'estado_fisico').map(e => e.placa_norm))
      HUERFANAS = all.filter(e => e.categoria === 'repotenciacion' && !e.facturado && !e.cerrado && !efPlate.has(e.placa_norm))
      toast(`Cerrado hasta EF #${numEF || '—'} / Repot #${numRepot || '—'} · ${HUERFANAS.length} huérfanas`, 'success')
      await cargarEstado(); renderResultado()
    } catch (e) { console.error('[EF cerrar]', e); toast('Error: ' + (e.message || e), 'error') }
    btn.disabled = false; btn.textContent = 'Marcar cerrados →'
  }

  function huerfanasHTML () {
    if (!HUERFANAS || !HUERFANAS.length) return ''
    return `<div class="ef-grp" style="border-color:var(--red,#f85149)">
      <div class="ef-grp-t" style="color:var(--red,#f85149)">⚠ Repotenciaciones huérfanas (${HUERFANAS.length}) — su estado físico fue borrado <input class="ef-filter ef-in" data-target="ef-list-huerf" placeholder="🔍 placa/N°…" style="width:180px;text-transform:uppercase"></div>
      <div id="ef-list-huerf" style="max-height:220px;overflow:auto">${HUERFANAS.map(r => `<div class="ef-row"><span>#${r.numero || '—'} · <span class="ef-plate">${esc(r.placa_norm)}</span></span><span style="color:var(--text3,#8b949e)">${esc(r.propietario || '')}</span></div>`).join('')}</div></div>`
  }

  let _pconcPlaca = null
  function abrirConciliarPlaca (placa) {
    _pconcPlaca = placa
    const items = PEND.filter(e => e.placa_norm === placa)
    const cats = items.map(x => x.categoria)
    const label = (cats.includes('estado_fisico') && cats.includes('repotenciacion')) ? 'E.Físico + Repot.' : (cats.includes('repotenciacion') ? 'Repot.' : 'E.Físico')
    const nums = items.map(x => x.numero).filter(n => n).sort((a, b) => a - b)
    const tipo = (items.find(x => x.tipo) || {}).tipo || ''
    // Cuándo entró este estado físico a la base: decide qué facturas son posibles.
    const subidaPend = items.map(x => x.fecha_subida).filter(Boolean).sort()[0] || ''
    $('ef-pmodal-info').innerHTML = `<span class="ef-plate">${esc(placa)}</span> · ${esc(label)}${tipo ? ` · <span style="color:var(--gold,#c8a24a)">${esc(tipo)}</span>` : ''}${nums.length ? ' · #' + nums.join('/') : ''} · ${esc(items[0] && items[0].propietario || '')}` +
      `${subidaPend ? ` · subido <b>${esc(String(subidaPend).slice(0, 10))}</b>` : ''}`
    $('ef-pmodal-fact').value = ''; $('ef-pmodal-hint').textContent = ''
    // El mismo par que el modal de arriba, visto desde el otro lado: para esta placa
    // pendiente, cuáles facturas sin casar traen una placa parecida y cuáles están a
    // nombre del propietario. Es lo que se estaba buscando a mano entre cientos de líneas.
    $('ef-pmodal-sug').innerHTML = efPintarSugF(placa, (items[0] && items[0].propietario) || '', subidaPend)
    $('ef-pmodal-sug').querySelectorAll('[data-sugf]').forEach(b => b.addEventListener('click', () => {
      $('ef-pmodal-fact').value = b.dataset.sugf
      hintConciliarPlaca()
    }))
    const btnA = $('ef-pmodal-anular'); if (btnA) btnA.style.display = ES_SUPER ? '' : 'none'
    $('ef-pmodal').classList.add('open')
    setTimeout(() => $('ef-pmodal-fact').focus(), 120)
  }

  // Solo super_admin: saca un pendiente de la lista SIN factura (no se cobró: repetido/error/baja).
  async function anularPendiente () {
    if (!ES_SUPER) { toast('Solo super_admin puede anular sin factura', 'error'); return }
    const items = PEND.filter(e => e.placa_norm === _pconcPlaca)
    if (!items.length) { toast('Esta placa ya no está pendiente', 'error'); return }
    const motivo = prompt('Motivo por el que NO se facturó (ej. repetido por error, no se cobró, unidad de baja):')
    if (motivo === null) return
    if (!String(motivo).trim()) { toast('Ingresá un motivo', 'error'); return }
    try {
      const prof = window._currentProfile ? window._currentProfile() : null
      const por = prof ? (prof.nombre || prof.email || '') : ''
      const { error } = await sb().from('estados_fisicos').update({ descartado: true, motivo_descarte: String(motivo).trim(), descartado_por: por, fecha_descarte: new Date().toISOString(), monto: 0 }).in('id', items.map(e => e.id))
      if (error) throw error
      $('ef-pmodal').classList.remove('open')
      toast(`Descartado (${items.length}) · ${String(motivo).trim().slice(0, 40)}`, 'success')
      await cargarEstado(); renderResultado()
    } catch (e) { console.error('[EF anular]', e); toast('Error: ' + (e.message || e), 'error') }
  }

  // El N° puede venir como factura interna (85986) o electrónica (93516 o
  // 000-002-01-00093516), igual que en el buscador. Devuelve la interna.
  async function resolverFactura (txt) {
    const t = String(txt || '').trim()
    if (!t) return ''
    const { data: interna } = await sb().from('productos_vendidos').select('no_factura').eq('no_factura', t).eq('es_estado_fisico', true).limit(1)
    if (interna && interna.length) return t
    const nucleo = (t.split('-').pop() || '').replace(/^0+/, '')
    if (!/^\d+$/.test(nucleo)) return t
    const { data } = await sb().from('productos_vendidos').select('no_factura,no_consecutivo').eq('es_estado_fisico', true).like('no_consecutivo', '%' + nucleo)
    const hit = (data || []).find(r => (String(r.no_consecutivo).split('-').pop() || '').replace(/^0+/, '') === nucleo)
    return hit ? String(hit.no_factura) : t
  }

  // A mano se concilia contra UNA línea de la factura: la que tiene una placa sin
  // estado físico (la mal escrita). Si la factura tiene una sola línea, es esa.
  async function facturaResumen (factura, incluirNuevo) {
    const { data } = await sb().from('productos_vendidos').select('no_factura,no_consecutivo,producto,fecha,total,precio_con_iva').eq('no_factura', factura).eq('es_estado_fisico', true)
    if (!data || !data.length) return null
    const deFactura = ALL.filter(e => e.facturado && e.categoria === 'estado_fisico' && String(e.factura_ref) === String(factura))
    const lineas = sinRepetidas(data).map(r => {
      const total = Number(r.total) || Number(r.precio_con_iva) || 0
      const enLinea = deFactura.filter(e => claveLinea(factura, e.monto_linea) === claveLinea(factura, total))
      const manual = enLinea.filter(e => e.conciliado_manual).length
      const placas = findPlates(String(r.producto).toUpperCase()).length || 1
      return { total, fecha: r.fecha, placas, casadas: enLinea.length - manual, manual, hueco: placas - enLinea.length }
    })
    const ln = lineas.find(x => x.hueco > 0) || lineas[0]
    const totPlacas = totalPlacasLinea(ln.placas, ln.casadas, ln.manual + (incluirNuevo ? 1 : 0))
    const prorat = totPlacas ? Math.round(ln.total / totPlacas * 100) / 100 : ln.total
    return { descPlacas: ln.placas, manualYa: ln.manual, totPlacas, montoTotal: ln.total, fecha: ln.fecha, prorat, nLineas: lineas.length }
  }

  let _hintSeq = 0
  async function hintConciliarPlaca () {
    // Una consulta vieja (de lo que había escrito antes) no pisa el aviso de la última
    const seq = ++_hintSeq
    const escrito = $('ef-pmodal-fact').value.trim()
    const h = $('ef-pmodal-hint')
    if (!escrito) { h.textContent = ''; return }
    try {
      const factura = await resolverFactura(escrito)
      const r = await facturaResumen(factura, true)
      if (seq !== _hintSeq) return
      if (!r) { h.style.color = 'var(--red,#f85149)'; h.textContent = 'No se encontró esa factura con estados físicos.'; return }
      h.style.color = 'var(--green,#16a34a)'
      h.textContent = `Factura ${factura}${factura !== escrito ? ' (' + escrito + ')' : ''}: quedará en ${r.totPlacas} estados físicos · total L. ${fmt(r.montoTotal)}${r.nLineas > 1 ? ` (una de sus ${r.nLineas} líneas)` : ''} · ${r.fecha} → L. ${fmt(r.prorat)} c/u`
    } catch (e) { h.textContent = '' }
  }

  async function aplicarConciliarPlaca () {
    if (!$('ef-pmodal-fact').value.trim()) { toast('Ingresá el N° de factura', 'error'); return }
    try {
      const factura = await resolverFactura($('ef-pmodal-fact').value)
      const r = await facturaResumen(factura, true)
      if (!r) { toast('No se encontró esa factura con estados físicos', 'error'); return }
      const items = PEND.filter(e => e.placa_norm === _pconcPlaca)
      if (!items.length) { toast('Esta placa ya no está pendiente', 'error'); return }
      const ids = items.map(e => e.id)
      // 1) marcar los pendientes de esta placa como facturados a mano
      let resp = await sb().from('estados_fisicos').update({ facturado: true, fecha_factura: r.fecha, factura_ref: factura, conciliado_manual: true, monto_linea: r.montoTotal }).in('id', ids)
      if (resp.error) throw resp.error
      // 2) re-prorratear esa LÍNEA de la factura con el nuevo total de placas → todos a L. prorat
      resp = await sb().from('estados_fisicos').update({ monto: r.prorat, placas_linea: r.totPlacas, monto_linea: r.montoTotal, factura_compartida: r.totPlacas > 1 }).eq('factura_ref', factura).eq('monto_linea', r.montoTotal)
      if (resp.error) throw resp.error
      // 3) reflejarlo en la vista de Conciliados sin re-conciliar
      if (ULTIMA && Array.isArray(ULTIMA.conciliados)) {
        ULTIMA.conciliados.forEach(c => { if (claveLinea(c.factura, c.monto_linea) === claveLinea(factura, r.montoTotal)) { c.monto = r.prorat; c.placas_linea = r.totPlacas; c.monto_linea = r.montoTotal; c.compartida = r.totPlacas > 1 } })
        items.forEach(e => ULTIMA.conciliados.push({ numero: e.numero, placa: e.placa_norm, categoria: e.categoria, propietario: e.propietario, fecha: r.fecha, factura, monto: r.prorat, compartida: r.totPlacas > 1, placas_linea: r.totPlacas, monto_linea: r.montoTotal }))
      }
      // sacar esa factura de "con placa que NO está entre los pendientes" y de
      // "Facturados SIN placa" (ya quedó conciliada a mano → no hay nada que asignar)
      if (ULTIMA && Array.isArray(ULTIMA.sinMatch)) ULTIMA.sinMatch = ULTIMA.sinMatch.filter(l => String(l.factura) !== String(factura))
      if (ULTIMA && Array.isArray(ULTIMA.sinPlaca)) ULTIMA.sinPlaca = ULTIMA.sinPlaca.filter(l => String(l.factura) !== String(factura))
      $('ef-pmodal').classList.remove('open')
      toast(`Conciliado · factura ${factura} ahora ${r.totPlacas} estados físicos · L. ${fmt(r.prorat)} c/u`, 'success')
      await cargarEstado(); renderResultado()
    } catch (e) { console.error('[EF conc placa]', e); toast('Error: ' + (e.message || e), 'error') }
  }

  // Descarta PERMANENTEMENTE una línea de "Facturados SIN placa" (ya resuelta a mano).
  // Se marca en la base (ef_ignorado) porque la lista se recalcula en cada conciliación
  // y el RPA reinyecta a diario: ocultarla solo en pantalla no alcanza.
  async function descartarSinPlaca (l) {
    if (!l) return
    if (!confirm(`¿Descartar esta línea de "Facturados SIN placa"?\n\n${l.producto}\nFactura ${l.factura} · L. ${fmt(l.monto)}\n\nNo se va a volver a mostrar (usalo cuando ya la conciliaste por otro lado).`)) return
    try {
      const q = sb().from('productos_vendidos').update({ ef_ignorado: true })
      // por id si lo tenemos (viene de "conciliar con datos guardados"); si no, por factura+producto
      const { error } = l.pv_id
        ? await q.eq('id', l.pv_id)
        : await q.eq('no_factura', String(l.factura)).eq('producto', l.producto).eq('es_estado_fisico', true)
      if (error) throw error
      if (ULTIMA && Array.isArray(ULTIMA.sinPlaca)) ULTIMA.sinPlaca = ULTIMA.sinPlaca.filter(x => x !== l)
      renderResultado()
      toast('Descartada — no vuelve a aparecer', 'success')
    } catch (e) { console.error('[EF descartar sin placa]', e); toast('Error: ' + (e.message || e), 'error') }
  }

  function exportarExcel () {
    if (!window.XLSX) { toast('Falta la librería XLSX', 'error'); return }
    const wb = window.XLSX.utils.book_new()
    const add = (name, rows) => { const ws = window.XLSX.utils.json_to_sheet(rows.length ? rows : [{ vacio: '' }]); window.XLSX.utils.book_append_sheet(wb, ws, name.slice(0, 31)) }
    const fC = getFechaCorte()
    let nDesdeCorte = null
    add('Pendientes', pendAgrupados().map(g => ({ Placa: g.placa, Categoria: g.label, Tipo: g.tipo, Numeros: g.nums.join('/'), Propietario: g.propietario })))
    if (ULTIMA) {
      // Una sola lista con todo lo que quedó sin conciliar DESDE el corte en
      // adelante — los dos casos juntos, porque para revisar da igual si la
      // descripción no traía placa o si traía una que no está entre las
      // pendientes: en los dos hay una factura cobrada sin estado físico detrás.
      // Lo anterior al corte es historia vieja y no entra.
      const desdeCorte = [
        ...ULTIMA.sinMatch.map(l => ({ l, caso: 'Placa que no está entre las pendientes' })),
        ...ULTIMA.sinPlaca.map(l => ({ l, caso: 'Sin placa en la descripción' }))
      ].filter(x => x.l.fecha && (!fC || x.l.fecha >= fC))
        .sort((a, b) => String(a.l.fecha).localeCompare(String(b.l.fecha)) ||
          String(a.l.factura).localeCompare(String(b.l.factura)))
      nDesdeCorte = desdeCorte.length
      add(`Sin conciliar desde ${fC || 'inicio'}`, desdeCorte.map(({ l, caso }) => ({
        Fecha: l.fecha, Factura: l.factura, Consecutivo: l.consecutivo || '',
        Producto: l.producto, Placa_leida: (l.placas || []).join(','),
        Cliente: l.cliente || '', Monto: l.monto, Caso: caso
      })))
      add('Sin placa', ULTIMA.sinPlaca.map(l => ({ Producto: l.producto, Factura: l.factura, Fecha: l.fecha, Monto: l.monto })))
      add('Revisar (no pendiente)', ULTIMA.sinMatch.map(l => ({ Producto: l.producto, Placa: (l.placas || []).join(','), Factura: l.factura, Fecha: l.fecha, Monto: l.monto, Revisar: (fC && l.fecha && l.fecha >= fC) ? 'SI' : '' })))
      add('Conciliados', ULTIMA.conciliados.map(c => ({ Numero: c.numero, Placa: c.placa, Tipo: c.categoria === 'repotenciacion' ? 'Repot.' : 'E.Fisico', Propietario: c.propietario, Factura: c.factura, Fecha: c.fecha, Monto: c.categoria === 'repotenciacion' ? 0 : c.monto, Total_linea: c.monto_linea, Compartida: c.compartida ? 'SI' : '' })))
    }
    add('Huerfanas', HUERFANAS.map(r => ({ Numero: r.numero, Placa: r.placa_norm, Propietario: r.propietario })))
    window.XLSX.writeFile(wb, `estados_fisicos_${hoy()}.xlsx`)
    window.logDescarga?.('Estados Físicos (Excel)', `${nDesdeCorte === null ? "sin conciliación corrida" : nDesdeCorte + " sin conciliar desde " + fC}`)
    toast(`Excel exportado${nDesdeCorte === null ? '' : ` · ${nDesdeCorte} sin conciliar desde ${fC}`}`, 'success')
  }

  // ── CONCILIADOS: bloque con filtro por rango de fechas ────────────────────
  //  La fecha que manda es la de la FACTURA (c.fecha), que es lo que se busca
  //  cuando alguien pregunta "¿qué se facturó en estos días?".
  //  Las fechas vienen en ISO (YYYY-MM-DD), así que comparar como texto es
  //  correcto y evita líos de zona horaria.
  function hoyISO () {
    return new Date().toLocaleDateString('en-CA', { timeZone: 'America/Tegucigalpa' })
  }
  function diasAtrasISO (n) {
    const d = new Date()
    d.setDate(d.getDate() - n)
    return d.toLocaleDateString('en-CA', { timeZone: 'America/Tegucigalpa' })
  }

  // El buscador filtra los datos, no las filas pintadas: la lista solo pinta 400
  // facturas y lo que quedaba fuera de esas no se encontraba.
  function concBuscar (vis) {
    if (!CONC_T) return vis
    return vis.filter(items => items.some(c =>
      `${c.numero || ''} ${c.placa || ''} ${c.propietario || ''} ${c.factura || ''} ${c.consecutivo || ''}`.toUpperCase().includes(CONC_T)))
  }

  function concFiltrar (grpArr) {
    if (!CONC_D && !CONC_H) return grpArr
    return grpArr.filter(items => {
      const f = (items[0] && items[0].fecha) ? String(items[0].fecha).slice(0, 10) : ''
      if (!f) return false                       // sin fecha no entra a un rango
      if (CONC_D && f < CONC_D) return false
      if (CONC_H && f > CONC_H) return false
      return true
    })
  }

  function concBloqueHTML (grpArr) {
    const vis = concFiltrar(grpArr)
    // La repotenciación va en la misma factura que su estado físico: no se cuenta aparte
    const nEF = vis.reduce((a, items) => a + items.filter(c => c.categoria !== 'repotenciacion').length, 0)
    const totL = vis.reduce((a, items) => a + totalFactura(items), 0)
    const rango = !!(CONC_D || CONC_H)

    const btn = (txt, d, h, activo) =>
      `<button class="btn ef-conc-rng" data-d="${d}" data-h="${h}" style="font-size:11px;padding:3px 9px;${activo ? 'border-color:var(--green,#16a34a);color:var(--green,#16a34a)' : 'color:var(--text3,#8b949e)'}">${txt}</button>`

    const hoy = hoyISO()
    const esRango = (d, h) => CONC_D === d && CONC_H === h

    const controles = `
      <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin-top:6px">
        ${btn('Hoy', hoy, hoy, esRango(hoy, hoy))}
        ${btn('3 días', diasAtrasISO(2), hoy, esRango(diasAtrasISO(2), hoy))}
        ${btn('7 días', diasAtrasISO(6), hoy, esRango(diasAtrasISO(6), hoy))}
        ${btn('30 días', diasAtrasISO(29), hoy, esRango(diasAtrasISO(29), hoy))}
        ${btn('Todo', '', '', !rango)}
        <span style="color:var(--text3,#8b949e);font-size:11px;margin-left:4px">Desde</span>
        <input type="date" id="ef-conc-desde" class="ef-in" value="${CONC_D}" style="width:150px;padding:3px 6px;font-size:12px">
        <span style="color:var(--text3,#8b949e);font-size:11px">Hasta</span>
        <input type="date" id="ef-conc-hasta" class="ef-in" value="${CONC_H}" style="width:150px;padding:3px 6px;font-size:12px">
        ${rango ? `<span style="color:var(--green,#16a34a);font-size:11.5px;margin-left:4px">Total del rango: <b>L. ${fmt(totL)}</b></span>` : ''}
      </div>`

    return `<div class="ef-grp">
      <div class="ef-grp-t" style="color:var(--green,#16a34a)">
        ✓ Conciliados (${nEF}) · ${vis.length} facturas${rango ? ` <span style="color:var(--amber,#f59e0b);font-size:11.5px">· filtrado por fecha (de ${grpArr.length})</span>` : ''}
        <input class="ef-filter ef-in" data-target="ef-list-conc" value="${esc(CONC_T)}" placeholder="🔍 placa/N°/factura…" style="width:200px;text-transform:uppercase">
      </div>
      ${controles}
      <div id="ef-list-conc" style="max-height:360px;overflow:auto;margin-top:8px">${concListaHTML(concBuscar(vis))}</div>
    </div>`
  }

  // Una factura puede traer varias líneas de estado físico (ej. 87522: una por placa y
  // otra compartida). La tarjeta es por factura y adentro va cada línea con su monto.
  // Las conciliadas a mano no traen la línea: van con la que tiene su mismo total.
  function lineasFactura (items) {
    const m = new Map()
    items.filter(c => c.linea).forEach(c => { const k = c.linea; if (!m.has(k)) m.set(k, []); m.get(k).push(c) })
    items.filter(c => !c.linea).forEach(c => {
      const k = [...m.keys()].find(x => Number(m.get(x)[0].monto_linea) === Number(c.monto_linea)) || 'm|' + c.monto_linea
      if (!m.has(k)) m.set(k, []); m.get(k).push(c)
    })
    return [...m.values()]
  }

  function totalFactura (items) {
    return lineasFactura(items).reduce((a, ln) => a + (Number(ln[0].monto_linea) || 0), 0)
  }

  function concListaHTML (vis) {
    if (!vis.length) {
      return `<div style="padding:18px;text-align:center;color:var(--text3,#8b949e);font-size:12.5px">No hay facturas conciliadas en ese rango de fechas.</div>`
    }
    return vis.slice(0, 400).map(items => {
      const c0 = items[0]
      const fila = c => `<div class="ef-row" style="border:none;padding:3px 0"><span>#${c.numero || '—'} · <span class="ef-plate">${esc(c.placa)}</span> · ${c.categoria === 'repotenciacion' ? 'Repot.' : 'E.Físico'} · <span style="color:var(--text3,#8b949e)">${esc(c.propietario || '')}</span></span><span style="color:var(--text3,#8b949e)">${c.categoria === 'repotenciacion' ? 'incluida' : 'L. ' + fmt(c.monto)}</span></div>`
      const lns = lineasFactura(items)
      const cuerpo = lns.map((ln, i) => {
        const l0 = ln[0]
        const efCount = l0.placas_linea || ln.filter(x => x.categoria !== 'repotenciacion').length
        const head = l0.compartida ? `<div style="font-size:11px;color:var(--amber,#f59e0b);margin-bottom:3px">🔗 Línea compartida · ${efCount} estados físicos · total L. ${fmt(l0.monto_linea)} (prorrateado)</div>` : ''
        const sep = i ? 'border-top:1px dashed var(--border,#2a3340);margin-top:4px;padding-top:4px' : ''
        return `<div style="${sep}">${head}${ln.map(fila).join('')}</div>`
      }).join('')
      return `<div style="border:1px solid var(--border,#2a3340);border-radius:8px;padding:8px 10px;margin-bottom:8px">${cuerpo}
        <div style="display:flex;justify-content:space-between;border-top:1px solid var(--border,#2a3340);margin-top:4px;padding-top:4px;font-size:12px"><span style="color:var(--text3,#8b949e)">Factura ${esc(c0.factura)}${c0.consecutivo ? ' (' + esc(c0.consecutivo) + ')' : ''} · ${esc(c0.fecha)}${lns.length > 1 ? ` · ${lns.length} líneas` : ''}</span><b style="color:var(--gold,#c8a24a)">Total L. ${fmt(totalFactura(items))}</b></div>
      </div>`
    }).join('') + (vis.length > 400
      ? `<div style="font-size:12px;color:var(--text3,#8b949e)">… y ${vis.length - 400} facturas más. Achicá el rango de fechas para verlas.</div>`
      : '')
  }

  // Repinta SOLO el bloque de conciliados (no toda la pantalla): así no se
  // pierde el scroll ni lo que haya escrito en los otros buscadores.
  function repintarConc () {
    const R = ULTIMA; if (!R) return
    const grupos = {}
    R.conciliados.forEach(c => { const k = String(c.factura); (grupos[k] = grupos[k] || []).push(c) })
    const grpArr = Object.values(grupos)
    const cont = document.getElementById('ef-list-conc')
    const grp = cont && cont.closest('.ef-grp')
    if (!grp) return
    grp.outerHTML = concBloqueHTML(grpArr)
    wireConc(); wireFilters()
  }

  function wireConc () {
    const d = $('ef-conc-desde'); const h = $('ef-conc-hasta')
    if (d) d.onchange = () => { CONC_D = d.value || ''; repintarConc() }
    if (h) h.onchange = () => { CONC_H = h.value || ''; repintarConc() }
    document.querySelectorAll('#view-estados-fisicos .ef-conc-rng').forEach(b => {
      b.onclick = () => { CONC_D = b.dataset.d || ''; CONC_H = b.dataset.h || ''; repintarConc() }
    })
  }

  function wireFilters () {
    document.querySelectorAll('#view-estados-fisicos .ef-filter').forEach(inp => {
      inp.oninput = () => {
        const t = inp.value.trim().toUpperCase()
        const list = document.getElementById(inp.dataset.target); if (!list) return
        if (inp.dataset.target === 'ef-list-conc' && ULTIMA) {
          CONC_T = t
          const grupos = {}
          ULTIMA.conciliados.forEach(c => { const k = String(c.factura); (grupos[k] = grupos[k] || []).push(c) })
          list.innerHTML = concListaHTML(concBuscar(concFiltrar(Object.values(grupos))))
          return
        }
        Array.from(list.children).forEach(row => { row.style.display = (!t || row.textContent.toUpperCase().includes(t)) ? '' : 'none' })
      }
    })
  }

  function renderResultado () {
    if (!ULTIMA) { renderPendientes(); return }
    const R = ULTIMA
    const fCorte = getFechaCorte()
    const filtro = (target) => `<input class="ef-filter ef-in" data-target="${target}" placeholder="🔍 placa/N°/factura…" style="width:200px;text-transform:uppercase">`
    const gSinPlaca = R.sinPlaca.length ? `<div class="ef-grp" style="border-color:var(--red,#f85149)">
      <div class="ef-grp-t" style="color:var(--red,#f85149)">⚠ Facturados SIN placa (${R.sinPlaca.length}) — asignales el N° a mano ${filtro('ef-list-sinplaca')}</div>
      <div id="ef-list-sinplaca" style="max-height:300px;overflow:auto">${R.sinPlaca.map((l, i) => {
        // ¿su factura ya tiene estados físicos conciliados? (p.ej. se concilió desde Pendientes) → ya no hay nada que asignar
        const ya = ALL.filter(e => e.facturado && String(e.factura_ref) === String(l.factura)).length
        return `<div class="ef-row"${ya ? ' style="background:rgba(22,163,74,.07)"' : ''}><span>${ya ? '✓ ' : ''}${esc(l.producto)} · <span style="color:var(--text3,#8b949e)">F${esc(l.factura)} · ${esc(l.fecha || '')}</span>${ya ? ` <span style="font-size:11px;color:var(--green,#16a34a)">ya conciliada (${ya})</span>` : ''}</span>
        <span style="display:flex;gap:10px;align-items:center;flex-shrink:0"><b style="color:var(--gold,#c8a24a)">L. ${fmt(l.monto)}</b><button class="btn" data-spdesc="${i}" style="font-size:11px;padding:3px 10px;color:var(--text3,#8b949e)" title="Ya está resuelta: no volver a mostrarla">✕ Descartar</button><button class="btn" data-manual="${i}" style="font-size:11px;padding:3px 10px">Conciliar</button></span></div>`
      }).join('')}</div>
    </div>` : ''
    const grupos = {}
    R.conciliados.forEach(c => { const k = String(c.factura); (grupos[k] = grupos[k] || []).push(c) })
    const grpArr = Object.values(grupos)
    const gConc = concBloqueHTML(grpArr)
    const gNo = R.sinMatch.length ? `<div class="ef-grp"><div class="ef-grp-t" style="color:var(--text3,#8b949e)">Facturados con placa que NO está entre los pendientes (${R.sinMatch.length}) — <span style="color:var(--red,#f85149)">rojo = posterior al corte, revisar (placa mal escrita)</span> ${filtro('ef-list-nomatch')}</div>
      <div id="ef-list-nomatch" style="max-height:260px;overflow:auto">${R.sinMatch.map((l, i) => { const rev = fCorte && l.fecha && l.fecha >= fCorte; return `<div class="ef-row"${rev ? ' style="background:rgba(248,81,73,.06)"' : ''}><span>${rev ? '⚠ ' : ''}${esc(l.producto)} · <span class="ef-plate">${(l.placas || []).join(', ')}</span></span><span style="display:flex;gap:10px;align-items:center;flex-shrink:0;color:var(--text3,#8b949e)">F${esc(l.factura)} · ${esc(l.fecha || '')} · <b style="color:var(--gold,#c8a24a)">L. ${fmt(l.monto)}</b><button class="btn" data-nomatch="${i}" style="font-size:11px;padding:3px 10px">Conciliar</button></span></div>` }).join('')}</div></div>` : ''
    $('ef-result').innerHTML = gSinPlaca + huerfanasHTML() + pendientesHTML() + gNo + gConc
    $('ef-result').querySelectorAll('[data-manual]').forEach(b => b.addEventListener('click', () => abrirManual(R.sinPlaca[parseInt(b.dataset.manual, 10)])))
    $('ef-result').querySelectorAll('[data-spdesc]').forEach(b => b.addEventListener('click', () => descartarSinPlaca(R.sinPlaca[parseInt(b.dataset.spdesc, 10)])))
    $('ef-result').querySelectorAll('[data-nomatch]').forEach(b => b.addEventListener('click', () => abrirManual(R.sinMatch[parseInt(b.dataset.nomatch, 10)])))
    bindPendBuscador(); wireFilters(); wireConc()
  }

  function pendAgrupados (lista = PEND) {
    const byPlate = {}
    lista.forEach(e => { (byPlate[e.placa_norm] = byPlate[e.placa_norm] || []).push(e) })
    return Object.keys(byPlate).map(placa => {
      const items = byPlate[placa]
      const cats = items.map(x => x.categoria)
      const label = (cats.includes('estado_fisico') && cats.includes('repotenciacion')) ? 'E.Físico + Repot.' : (cats.includes('repotenciacion') ? 'Repot.' : 'E.Físico')
      const nums = items.map(x => x.numero).filter(n => n).sort((a, b) => a - b)
      const tipo = (items.find(x => x.tipo) || {}).tipo || ''
      const revs = items.map(x => x.revision).filter(Boolean)
      // La fecha más vieja del grupo: es cuando el carro entró a la base. Una factura
      // no puede estar pagando un estado físico que todavía no existía.
      const subidas = items.map(x => x.fecha_subida).filter(Boolean).sort()
      return { placa, label, nums, tipo, revs, rev: revs[0] || '', propietario: items[0].propietario || '', subida: subidas[0] || '' }
    }).sort((a, b) => (a.nums[0] || 0) - (b.nums[0] || 0))
  }
  // Los pendientes cuya fecha de subida cae en el rango. Se filtra cada estado
  // físico (no la placa): si una placa tiene uno viejo y uno de hoy, "Hoy" trae
  // solo el de hoy.
  function pendEnRango () {
    if (!PEND_D && !PEND_H) return PEND
    return PEND.filter(e => {
      const f = String(e.fecha_subida || '').slice(0, 10)
      if (!f) return false
      if (PEND_D && f < PEND_D) return false
      if (PEND_H && f > PEND_H) return false
      return true
    })
  }
  function pendBuscar (grupos) {
    const t = PEND_T
    if (!t) return grupos
    return grupos.filter(g => (g.placa || '').includes(t) || g.nums.some(n => String(n).includes(t)) || (g.revs || []).some(r => String(r).toUpperCase().includes(t)) || (g.propietario || '').toUpperCase().includes(t) || (g.tipo || '').toUpperCase().includes(t))
  }
  function pendListaHTML (grupos) {
    if (!grupos.length) return `<div style="color:var(--text3,#8b949e);padding:8px">${PEND_D || PEND_H ? 'No hay estados físicos pendientes subidos en ese rango.' : 'Sin resultados'}</div>`
    return grupos.slice(0, 500).map(filaPend).join('') + (grupos.length > 500 ? `<div style="font-size:12px;color:var(--text3,#8b949e);padding-top:6px">… y ${grupos.length - 500} más (usá el buscador o achicá el rango)</div>` : '')
  }
  function pendientesHTML () {
    const enRango = pendEnRango()
    const grupos = pendAgrupados(enRango)
    const rango = !!(PEND_D || PEND_H)
    const hoyS = hoyISO(); const ayer = diasAtrasISO(1)
    const esRango = (d, h) => PEND_D === d && PEND_H === h
    const btn = (txt, d, h) => `<button class="btn ef-pend-rng" data-d="${d}" data-h="${h}" style="font-size:11px;padding:3px 9px;${esRango(d, h) ? 'border-color:var(--amber,#f59e0b);color:var(--amber,#f59e0b)' : 'color:var(--text3,#8b949e)'}">${txt}</button>`
    return `<div class="ef-grp"><div class="ef-grp-t"><span style="color:var(--amber,#f59e0b)">Pendientes de facturar (${grupos.length} placas · ${enRango.length} estados físicos)${rango ? ` <span style="font-size:11.5px">· subidos ${PEND_D === PEND_H ? 'el ' + PEND_D : `${PEND_D ? 'desde ' + PEND_D : ''} ${PEND_H ? 'hasta ' + PEND_H : ''}`} (de ${PEND.length})</span>` : ''}</span>
      <input id="ef-pq" class="ef-in" value="${esc(PEND_T)}" placeholder="🔍 placa, N° o propietario…" style="width:240px;text-transform:uppercase"></div>
      <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin-bottom:8px">
        <span style="color:var(--text3,#8b949e);font-size:11px">Subidos:</span>
        ${btn('Hoy', hoyS, hoyS)}
        ${btn('Ayer', ayer, ayer)}
        ${btn('3 días', diasAtrasISO(2), hoyS)}
        ${btn('7 días', diasAtrasISO(6), hoyS)}
        ${btn('Todo', '', '')}
        <span style="color:var(--text3,#8b949e);font-size:11px;margin-left:4px">Desde</span>
        <input type="date" id="ef-pend-desde" class="ef-in" value="${PEND_D}" style="width:150px;padding:3px 6px;font-size:12px">
        <span style="color:var(--text3,#8b949e);font-size:11px">Hasta</span>
        <input type="date" id="ef-pend-hasta" class="ef-in" value="${PEND_H}" style="width:150px;padding:3px 6px;font-size:12px">
        <button class="btn" id="ef-pend-export" style="font-size:11px;padding:3px 10px" title="Lista para pedir que los busquen"><svg class=ico aria-hidden=true><use href=#i-download></use></svg> Excel de esta lista</button>
      </div>
      <div id="ef-pend-list" style="max-height:340px;overflow:auto">${pendListaHTML(pendBuscar(grupos))}</div></div>`
  }
  function filaPend (g) {
    return `<div class="ef-row"><span>${g.nums.length ? '#' + g.nums.join('/') + ' · ' : ''}<span class="ef-plate">${esc(g.placa)}</span> · ${esc(g.label)}${g.tipo ? ` · <span style="color:var(--gold,#c8a24a)">${esc(g.tipo)}</span>` : ''}${g.rev ? ` · <span style="font-size:11px;color:var(--text3,#8b949e)">${esc(g.rev)}</span>` : ''}${g.subida ? ` · <span style="font-size:11px;color:var(--text3,#8b949e)">subido ${esc(String(g.subida).slice(0, 10))}</span>` : ''}</span><span style="display:flex;gap:10px;align-items:center;flex-shrink:0"><span style="color:var(--text3,#8b949e)">${esc(g.propietario)}</span><button class="btn" data-pconc="${esc(g.placa)}" style="font-size:11px;padding:3px 10px">Conciliar</button></span></div>`
  }
  function renderPendientes () { $('ef-result').innerHTML = huerfanasHTML() + pendientesHTML(); bindPendBuscador() }
  // Repinta solo el bloque de pendientes, sin perder el scroll ni los otros buscadores.
  function repintarPend () {
    const grp = document.getElementById('ef-pend-list')?.closest('.ef-grp')
    if (!grp) return
    grp.outerHTML = pendientesHTML()
    bindPendBuscador()
  }
  function bindPendBuscador () {
    const q = $('ef-pq'); if (!q) return
    q.addEventListener('input', () => {
      PEND_T = q.value.trim().toUpperCase()
      $('ef-pend-list').innerHTML = pendListaHTML(pendBuscar(pendAgrupados(pendEnRango())))
    })
    const d = $('ef-pend-desde'); const h = $('ef-pend-hasta')
    if (d) d.onchange = () => { PEND_D = d.value || ''; repintarPend() }
    if (h) h.onchange = () => { PEND_H = h.value || ''; repintarPend() }
    document.querySelectorAll('#view-estados-fisicos .ef-pend-rng').forEach(b => {
      b.onclick = () => { PEND_D = b.dataset.d || ''; PEND_H = b.dataset.h || ''; repintarPend() }
    })
    const ex = $('ef-pend-export'); if (ex) ex.onclick = exportarPendRango
  }
  // Excel de lo que se ve en Pendientes (rango + buscador), una fila por estado
  // físico, para mandarlo a que busquen dónde se cobró.
  function exportarPendRango () {
    if (!window.XLSX) { toast('Falta la librería XLSX', 'error'); return }
    const placas = new Set(pendBuscar(pendAgrupados(pendEnRango())).map(g => g.placa))
    const filas = pendEnRango().filter(e => placas.has(e.placa_norm))
      .sort((a, b) => String(a.fecha_subida || '').localeCompare(String(b.fecha_subida || '')) || (a.numero || 0) - (b.numero || 0))
      .map(e => ({
        'Fecha subida': String(e.fecha_subida || '').slice(0, 10), 'N°': e.numero ?? '', 'Revisión': e.revision || '',
        Placa: e.placa_norm, Tipo: e.categoria === 'repotenciacion' ? 'Repot.' : 'E.Físico',
        Servicio: e.tipo || '', Propietario: e.propietario || ''
      }))
    if (!filas.length) { toast('No hay pendientes en esa lista', 'error'); return }
    const wb = window.XLSX.utils.book_new()
    window.XLSX.utils.book_append_sheet(wb, window.XLSX.utils.json_to_sheet(filas), 'Pendientes')
    const sufijo = PEND_D || PEND_H ? `${PEND_D || 'inicio'}_a_${PEND_H || hoy()}` : 'todos'
    window.XLSX.writeFile(wb, `ef_pendientes_${sufijo}.xlsx`)
    window.logDescarga?.('Estados Físicos (pendientes por fecha de subida)', `${filas.length} pendientes · ${sufijo}`)
    toast(`Excel exportado · ${filas.length} pendientes`, 'success')
  }

  // ── 3) CONCILIACIÓN MANUAL (sin placa) ──
  function abrirManual (linea) {
    _manualLinea = linea
    $('ef-modal-linea').innerHTML = `<b>${esc(linea.producto)}</b><br><span style="color:var(--text3,#8b949e)">Factura ${esc(linea.factura)} · ${esc(linea.fecha || '')}</span> · <b style="color:var(--gold,#c8a24a)">L. ${fmt(linea.monto)}</b>`
    $('ef-modal-sug').innerHTML = efPintarSug(linea)
    $('ef-modal-num').value = ''; $('ef-modal-hint').textContent = ''
    // ¿la factura ya tiene estados físicos conciliados? -> ofrecer ocultar
    const yaFact = ALL.filter(e => e.facturado && String(e.factura_ref) === String(linea.factura))
    $('ef-modal-yacon').innerHTML = yaFact.length
      ? `<div style="padding:8px 10px;border-radius:6px;background:rgba(22,163,74,.12);border:1px solid var(--green,#16a34a);font-size:12px">✓ La factura ${esc(linea.factura)} ya tiene ${yaFact.length} estado(s) físico(s) conciliado(s) (la placa está mal escrita en la factura). <button class="btn" id="ef-modal-ocultar" style="font-size:11px;padding:3px 10px;margin-top:6px;display:block">Ya está conciliada — ocultar de la lista</button></div>`
      : ''
    $('ef-modal').classList.add('open')
    const bo = $('ef-modal-ocultar'); if (bo) bo.addEventListener('click', ocultarSinMatch)
    $('ef-modal-sug').querySelectorAll('[data-sugn]').forEach(b => b.addEventListener('click', () => { $('ef-modal-num').value = b.dataset.sugn; hintManual() }))
    setTimeout(() => $('ef-modal-num').focus(), 120)
  }

  function ocultarSinMatch () {
    if (ULTIMA && Array.isArray(ULTIMA.sinMatch)) ULTIMA.sinMatch = ULTIMA.sinMatch.filter(l => l !== _manualLinea)
    $('ef-modal').classList.remove('open')
    renderResultado()
    toast('Oculta de la lista', 'success')
  }
  // Busca el estado físico pendiente por REVISIÓN (FTT03-…, identidad estable)
  // o por N° correlativo. Devuelve {ef} | {ambiguo:[...]} | {}
  function buscarPend (txt) {
    const t = String(txt || '').trim().toUpperCase()
    if (!t) return {}
    if (/[A-Z]/.test(t)) {                                   // parece una revisión
      const ef = PEND.find(e => String(e.revision || '').toUpperCase() === t)
      return ef ? { ef } : {}
    }
    const n = parseInt(t, 10)
    if (!n) return {}
    const m = PEND.filter(e => e.numero === n)
    if (!m.length) return {}
    if (m.length > 1) return { ambiguo: m }                  // N° repetido (correlativo corrido)
    return { ef: m[0] }
  }

  function hintManual () {
    const r = buscarPend($('ef-modal-num').value)
    const h = $('ef-modal-hint')
    if (!$('ef-modal-num').value.trim()) { h.textContent = ''; return }
    if (r.ambiguo) {
      h.style.color = 'var(--amber,#f59e0b)'
      h.innerHTML = `⚠ Ese N° está repetido (el IHTT corrió los correlativos). Pegá la revisión exacta:<br>` +
        r.ambiguo.map(e => `<b>${esc(e.revision || '—')}</b> → ${esc(e.placa_norm)} · ${esc(e.propietario || '')}`).join('<br>')
      return
    }
    if (!r.ef) { h.style.color = 'var(--red,#f85149)'; h.textContent = 'No hay un estado físico pendiente con ese N° o revisión.'; return }
    const ef = r.ef
    h.style.color = 'var(--green,#16a34a)'
    h.textContent = `→ ${ef.placa_norm} · ${ef.propietario || ''} (${ef.categoria === 'repotenciacion' ? 'Repot.' : 'E.Físico'})${ef.revision ? ' · ' + ef.revision : ''}`
  }
  async function aplicarManual () {
    const r = buscarPend($('ef-modal-num').value)
    if (r.ambiguo) { toast('Ese N° está repetido — pegá la revisión (FTT03-…) para elegir bien', 'error'); return }
    const ef = r.ef
    if (!ef) { toast('N° o revisión no encontrados entre pendientes', 'error'); return }
    try {
      // marcar el estado físico elegido Y su repotenciación de la misma placa (misma factura)
      const items = PEND.filter(e => e.placa_norm === ef.placa_norm)
      const lista = items.length ? items : [ef]
      const ids = lista.map(e => e.id)
      const { error } = await sb().from('estados_fisicos').update({ facturado: true, fecha_factura: _manualLinea.fecha, factura_ref: _manualLinea.factura, monto: _manualLinea.monto, conciliado_manual: true }).in('id', ids)
      if (error) throw error
      if (ULTIMA) {
        if (Array.isArray(ULTIMA.conciliados)) lista.forEach(e => ULTIMA.conciliados.push({ numero: e.numero, placa: e.placa_norm, categoria: e.categoria, propietario: e.propietario, fecha: _manualLinea.fecha, factura: _manualLinea.factura, monto: _manualLinea.monto, compartida: false, placas_linea: 1, monto_linea: _manualLinea.monto }))
        if (Array.isArray(ULTIMA.sinPlaca)) ULTIMA.sinPlaca = ULTIMA.sinPlaca.filter(l => l !== _manualLinea)
        if (Array.isArray(ULTIMA.sinMatch)) ULTIMA.sinMatch = ULTIMA.sinMatch.filter(l => l !== _manualLinea)
      }
      $('ef-modal').classList.remove('open')
      toast(`${ef.placa_norm} marcado facturado (${ids.length})`, 'success')
      await cargarEstado(); renderResultado()
    } catch (e) { console.error('[EF manual]', e); toast('Error: ' + (e.message || e), 'error') }
  }
})()