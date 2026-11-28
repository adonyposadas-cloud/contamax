/* ============================================================
   CONTAMAX · Control de tarjetas de crédito

   El cuadro "CONTROL DE TARJETAS DE CREDITO" en una tabla
   (`tarjetas_credito`, ver sql/tarjetas_credito.sql).

   Desde la partida se busca con los 4 dígitos de la terminación y
   dice de quién es la tarjeta (titular) y quién compró con ella (el
   adicional; si no tiene, el mismo titular). En la misma ventana se
   agregan, corrigen o quitan tarjetas.

   Abre con window.abrirTarjetas(). La lista se guarda en memoria y
   se vuelve a leer cada vez que se abre, por si otro la cambió.
   ============================================================ */
(function () {
  const csb = () => window._sb
  const esc = s => String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
  const toast = (m, t) => window.toast ? window.toast(m, t) : alert(m)

  let tarjetas = []
  let editandoId = null
  const puedeEditar = () => ['super_admin', 'admin', 'contador', 'aux_contable'].includes(window._currentProfile?.()?.rol)

  function crearModal() {
    if (document.getElementById('modal-tarjetas')) return
    const div = document.createElement('div')
    div.className = 'modal-backdrop'
    div.id = 'modal-tarjetas'
    div.innerHTML = `
  <div class="modal" style="width:1000px;max-width:96vw;max-height:90vh;display:flex;flex-direction:column">
    <div class="modal-title" style="display:flex;justify-content:space-between;align-items:center">
      <span>💳 Control de tarjetas de crédito</span>
      <span id="tj-cuenta" style="font-size:11px;color:var(--text3);font-weight:400"></span>
    </div>
    <div style="display:flex;gap:10px;align-items:center;margin-bottom:10px">
      <input type="text" id="tj-buscar" inputmode="numeric" placeholder="Terminación (ej: 5831) o nombre…" autocomplete="off"
        oninput="window._tjFiltrar()" style="flex:1;font-size:15px;padding:10px 12px;font-family:var(--mono)">
      <button class="btn btn-gold" id="tj-btn-nueva" onclick="window._tjNueva()" style="white-space:nowrap">+ Agregar tarjeta</button>
    </div>
    <div id="tj-resultado" style="margin-bottom:10px"></div>
    <div id="tj-form" style="display:none;background:var(--bg3);border:0.5px solid var(--border);border-radius:var(--radius);padding:12px;margin-bottom:10px">
      <div style="font-size:12px;font-weight:600;color:var(--gold);margin-bottom:8px" id="tj-form-titulo">Nueva tarjeta</div>
      <div style="display:grid;grid-template-columns:110px 1fr 1fr;gap:8px">
        <div class="fld"><label>Terminación</label><input id="tj-f-term" maxlength="4" inputmode="numeric" placeholder="0000" style="font-family:var(--mono)"></div>
        <div class="fld"><label>Titular de la tarjeta</label><input id="tj-f-titular" placeholder="Ej: ADONY FABRICIO, POSADAS AGUILAR"></div>
        <div class="fld"><label>Adicional (quien la usa)</label><input id="tj-f-adicional" placeholder="Vacío si la usa el titular"></div>
      </div>
      <div style="display:grid;grid-template-columns:1fr 140px 90px 90px;gap:8px">
        <div class="fld"><label>Producto</label><input id="tj-f-producto" placeholder="Ej: ELITE LIFEMILES AMEX"></div>
        <div class="fld"><label>Banco</label><input id="tj-f-banco" list="tj-bancos" placeholder="BAC / FICOHSA"><datalist id="tj-bancos"></datalist></div>
        <div class="fld"><label>Día corte</label><input id="tj-f-corte" type="number" min="1" max="31"></div>
        <div class="fld"><label>Día pago</label><input id="tj-f-pago" type="number" min="1" max="31"></div>
      </div>
      <div class="fld"><label>Notas (opcional)</label><input id="tj-f-notas"></div>
      <div style="display:flex;gap:8px;justify-content:flex-end">
        <button class="btn btn-ghost" onclick="window._tjCancelar()">Cancelar</button>
        <button class="btn btn-gold" onclick="window._tjGuardar()">Guardar</button>
      </div>
    </div>
    <div style="overflow-y:auto;flex:1;min-height:120px;border:0.5px solid var(--border);border-radius:var(--radius)">
      <table style="width:100%;font-size:12px">
        <thead><tr style="position:sticky;top:0;background:var(--bg2);z-index:1">
          <th data-tj-sort="terminacion" onclick="window._tjOrdenar('terminacion')" style="cursor:pointer;user-select:none">Term.<span class="tj-arrow"></span></th><th data-tj-sort="titular" onclick="window._tjOrdenar('titular')" style="cursor:pointer;user-select:none">Titular<span class="tj-arrow"></span></th><th data-tj-sort="adicional" onclick="window._tjOrdenar('adicional')" style="cursor:pointer;user-select:none">Adicional (compra)<span class="tj-arrow"></span></th><th data-tj-sort="producto" onclick="window._tjOrdenar('producto')" style="cursor:pointer;user-select:none">Producto<span class="tj-arrow"></span></th><th data-tj-sort="banco" onclick="window._tjOrdenar('banco')" style="cursor:pointer;user-select:none">Banco<span class="tj-arrow"></span></th>
          <th data-tj-sort="dia_corte" onclick="window._tjOrdenar('dia_corte')" style="cursor:pointer;user-select:none;text-align:center">Corte<span class="tj-arrow"></span></th><th data-tj-sort="dia_pago" onclick="window._tjOrdenar('dia_pago')" style="cursor:pointer;user-select:none;text-align:center">Pago<span class="tj-arrow"></span></th><th></th>
        </tr></thead>
        <tbody id="tj-tbody"></tbody>
      </table>
    </div>
    <div style="display:flex;justify-content:flex-end;margin-top:12px">
      <button class="btn btn-ghost" onclick="closeModal('modal-tarjetas')">Cerrar</button>
    </div>
  </div>`
    document.body.appendChild(div)
    // Enter en la búsqueda con un único resultado no hace nada más; Esc cierra (lo maneja app.js)
  }

  async function cargar() {
    const { data, error } = await csb().from('tarjetas_credito').select('*').order('banco').order('titular').order('terminacion')
    if (error) {
      document.getElementById('tj-tbody').innerHTML = `<tr><td colspan="8" style="padding:20px;text-align:center;color:var(--red)">${esc(error.message)}${/does not exist|schema cache/i.test(error.message) ? '<br>Falta correr sql/tarjetas_credito.sql en Supabase.' : ''}</td></tr>`
      tarjetas = []
      return
    }
    tarjetas = data || []
    const bancos = [...new Set(tarjetas.map(t => t.banco).filter(Boolean))].sort()
    document.getElementById('tj-bancos').innerHTML = bancos.map(b => `<option value="${esc(b)}">`).join('')
  }

  window.abrirTarjetas = async (termInicial) => {
    crearModal()
    document.getElementById('tj-btn-nueva').style.display = puedeEditar() ? '' : 'none'
    window._tjCancelar()
    const inp = document.getElementById('tj-buscar')
    inp.value = termInicial || ''
    document.getElementById('tj-tbody').innerHTML = '<tr><td colspan="8" style="padding:20px;text-align:center"><div class="spinner"></div></td></tr>'
    document.getElementById('modal-tarjetas').classList.add('open')
    setTimeout(() => inp.focus(), 50)
    await cargar()
    window._tjFiltrar()
  }

  const quienCompra = t => t.adicional || t.titular

  // Orden de la tabla: clic en un título ordena por esa columna, otro clic invierte.
  // Sin orden elegido queda como viene (banco, titular, terminación).
  let orden = { campo: null, asc: true }
  window._tjOrdenar = (campo) => {
    orden = orden.campo === campo ? { campo, asc: !orden.asc } : { campo, asc: true }
    window._tjFiltrar()
  }
  function ordenar(lista) {
    if (!orden.campo) return lista
    const c = orden.campo, dir = orden.asc ? 1 : -1
    const num = c === 'dia_corte' || c === 'dia_pago'
    // En Adicional, las que no tienen (las usa el titular) van al final en ascendente
    const val = t => num ? (t[c] || 0) : String((c === 'adicional' ? t.adicional || '~' : t[c]) || '')
    return [...lista].sort((a, b) => {
      const A = val(a), B = val(b)
      const r = num ? A - B : A.localeCompare(B, 'es')
      return r ? r * dir : a.terminacion.localeCompare(b.terminacion)
    })
  }

  window._tjFiltrar = () => {
    const raw = (document.getElementById('tj-buscar')?.value || '').trim()
    const digitos = raw.replace(/\D/g, '')
    const soloNumero = raw && /^[\d\s*xX-]+$/.test(raw)
    const texto = raw.toUpperCase()
    let lista = tarjetas
    if (soloNumero && digitos) {
      // Con números se busca por terminación: primero las que terminan así, luego las que lo contienen
      const fin = lista.filter(t => t.terminacion.endsWith(digitos.slice(-4)))
      const resto = digitos.length < 4 ? lista.filter(t => !fin.includes(t) && t.terminacion.includes(digitos)) : []
      lista = fin.concat(resto)
    } else if (texto) {
      lista = lista.filter(t => [t.titular, t.adicional, t.producto, t.banco, t.notas].some(v => String(v || '').toUpperCase().includes(texto)))
    }
    document.getElementById('tj-cuenta').textContent = `${lista.length} de ${tarjetas.length} tarjetas`

    // Respuesta grande arriba cuando la terminación es exacta
    const res = document.getElementById('tj-resultado')
    const exactas = soloNumero && digitos.length === 4 ? tarjetas.filter(t => t.terminacion === digitos) : []
    if (exactas.length) {
      res.innerHTML = exactas.map(t => `
        <div style="display:flex;gap:18px;flex-wrap:wrap;align-items:center;background:var(--bg3);border:0.5px solid var(--gold);border-radius:var(--radius);padding:10px 14px;margin-bottom:6px">
          <div style="font-family:var(--mono);font-size:20px;color:var(--gold)">•••• ${esc(t.terminacion)}</div>
          <div><div style="font-size:10px;color:var(--text3);text-transform:uppercase">Titular</div><div style="font-weight:600">${esc(t.titular)}</div></div>
          <div><div style="font-size:10px;color:var(--text3);text-transform:uppercase">Compró</div><div style="font-weight:600;color:var(--green)">${esc(quienCompra(t))}</div></div>
          <div style="font-size:12px;color:var(--text2)">${esc(t.producto || '')} · ${esc(t.banco || '')}${t.dia_corte ? ` · corte ${t.dia_corte}` : ''}${t.dia_pago ? ` · pago ${t.dia_pago}` : ''}</div>
          ${t.activa === false ? '<span class="badge badge-red">Inactiva</span>' : ''}
          ${window.editorPartidaAbierto?.() ? `<button class="btn btn-gold" style="margin-left:auto;padding:6px 12px;font-size:12px" onclick="window._tjCrearLinea('${t.id}')" title="Agrega la línea de la tarjeta del titular en el Haber, con la descripción">+ Crear línea${t.cuenta_codigo ? ' · ' + esc(t.cuenta_codigo) : ''}</button>` : ''}
        </div>`).join('') + '<div id="tj-elegir-cuenta"></div>'
    } else if (soloNumero && digitos.length === 4) {
      res.innerHTML = `<div style="padding:10px 14px;background:var(--bg3);border-radius:var(--radius);color:var(--red);font-size:13px">No hay ninguna tarjeta que termine en ${esc(digitos)}.${puedeEditar() ? ` <a href="#" onclick="event.preventDefault();window._tjNueva('${esc(digitos)}')" style="color:var(--gold)">Agregarla</a>` : ''}</div>`
    } else res.innerHTML = ''

    const edita = puedeEditar()
    // Si se buscó por número, las que terminan exacto siguen arriba aunque haya orden
    lista = soloNumero && digitos ? ordenar(lista.filter(t => t.terminacion.endsWith(digitos.slice(-4)))).concat(ordenar(lista.filter(t => !t.terminacion.endsWith(digitos.slice(-4))))) : ordenar(lista)
    document.querySelectorAll('[data-tj-sort]').forEach(th => {
      const sp = th.querySelector('.tj-arrow')
      sp.textContent = th.getAttribute('data-tj-sort') === orden.campo ? (orden.asc ? ' ▲' : ' ▼') : ''
      sp.style.color = 'var(--gold)'
    })
    document.getElementById('tj-tbody').innerHTML = lista.length ? lista.map(t => `
      <tr style="${t.activa === false ? 'opacity:0.5' : ''}">
        <td style="font-family:var(--mono);color:var(--gold)">${esc(t.terminacion)}</td>
        <td>${esc(t.titular)}</td>
        <td style="color:${t.adicional ? 'var(--green)' : 'var(--text3)'}">${esc(t.adicional || '(titular)')}</td>
        <td>${esc(t.producto || '')}</td>
        <td>${esc(t.banco || '')}</td>
        <td style="text-align:center">${t.dia_corte || ''}</td>
        <td style="text-align:center">${t.dia_pago || ''}</td>
        <td style="white-space:nowrap">${edita ? `
          <button class="btn btn-ghost" style="padding:2px 8px;font-size:11px" onclick="window._tjEditar('${t.id}')">Editar</button>
          <button class="btn btn-ghost" style="padding:2px 8px;font-size:11px;color:var(--red)" onclick="window._tjBorrar('${t.id}')">✕</button>` : ''}</td>
      </tr>`).join('')
      : '<tr><td colspan="8" style="padding:20px;text-align:center;color:var(--text3)">Sin resultados</td></tr>'
  }

  // ── Crear la línea en la partida ──
  // Cada tarjeta guarda la cuenta por pagar de su titular (210701-…). La primera vez
  // se elige de la lista y se puede guardar para todas las tarjetas del mismo titular.
  // Un nombre y un apellido: "ADONY FABRICIO, POSADAS AGUILAR" → "ADONY POSADAS".
  // El cuadro escribe NOMBRES, APELLIDOS (o NOMBRE/APELLIDOS); sin separador
  // ("JIMENA POSADAS", "TECNIMAX S DE R L") queda tal cual.
  const nombreCorto = (n) => {
    const p = String(n || '').split(/\s*[,\/]\s*/)
    if (p.length < 2) return String(n || '').trim()
    return [p[0].split(/\s+/)[0], p[1].split(/\s+/)[0]].filter(Boolean).join(' ')
  }
  const descTarjeta = t => `CARGO TARJETA ${t.terminacion} COMPRO ${nombreCorto(quienCompra(t))}`

  window._tjCrearLinea = (id) => {
    const t = tarjetas.find(x => x.id === id)
    if (!t) return
    if (t.cuenta_codigo && window.cuentasTarjetaCredito().some(c => c.codigo === t.cuenta_codigo)) return crear(t, t.cuenta_codigo)
    const ctas = window.cuentasTarjetaCredito()
    const box = document.getElementById('tj-elegir-cuenta')
    if (!ctas.length) { toast('No hay cuentas "TARJETA DE CREDITO" en el catálogo', 'error'); return }
    const mismoTitular = tarjetas.filter(x => x.titular === t.titular).length
    box.innerHTML = `
      <div style="background:var(--bg3);border:0.5px solid var(--border);border-radius:var(--radius);padding:10px 14px;margin-top:6px;display:flex;gap:10px;align-items:center;flex-wrap:wrap">
        <span style="font-size:12px">¿A qué cuenta va la tarjeta de <b>${esc(t.titular)}</b>?</span>
        <select id="tj-cta-sel" style="min-width:300px">
          <option value="">Elegí la cuenta…</option>
          ${ctas.map(c => `<option value="${esc(c.codigo)}">${esc(c.codigo)} ${esc(c.nombre)}</option>`).join('')}
        </select>
        ${mismoTitular > 1 ? `<label style="font-size:12px;display:flex;gap:4px;align-items:center"><input type="checkbox" id="tj-cta-todas" checked> Para las ${mismoTitular} tarjetas de este titular</label>` : ''}
        <button class="btn btn-gold" style="padding:5px 12px;font-size:12px" onclick="window._tjGuardarCuenta('${t.id}')">Guardar y crear línea</button>
      </div>`
  }

  window._tjGuardarCuenta = async (id) => {
    const t = tarjetas.find(x => x.id === id)
    const codigo = document.getElementById('tj-cta-sel')?.value
    if (!t || !codigo) { toast('Elegí la cuenta', 'error'); return }
    const todas = document.getElementById('tj-cta-todas')?.checked
    if (puedeEditar()) {
      const q = csb().from('tarjetas_credito').update({ cuenta_codigo: codigo, updated_at: new Date().toISOString() })
      const { error } = todas ? await q.eq('titular', t.titular) : await q.eq('id', t.id)
      if (error) toast('No se guardó la cuenta en la tarjeta: ' + error.message, 'error')
      else tarjetas.forEach(x => { if (x.id === t.id || (todas && x.titular === t.titular)) x.cuenta_codigo = codigo })
    }
    crear(t, codigo)
  }

  function crear(t, codigo) {
    if (window.agregarLineaTarjeta?.(codigo, descTarjeta(t))) {
      window.closeModal?.('modal-tarjetas')
      toast(`Línea ${codigo} agregada · completá la descripción y el monto`, 'success')
    }
  }

  const campos = ['term', 'titular', 'adicional', 'producto', 'banco', 'corte', 'pago', 'notas']
  const f = n => document.getElementById('tj-f-' + n)

  window._tjNueva = (term) => {
    editandoId = null
    campos.forEach(n => { f(n).value = '' })
    if (term) f('term').value = term
    document.getElementById('tj-form-titulo').textContent = 'Nueva tarjeta'
    document.getElementById('tj-form').style.display = ''
    ;(term ? f('titular') : f('term')).focus()
  }

  window._tjEditar = (id) => {
    const t = tarjetas.find(x => x.id === id)
    if (!t) return
    editandoId = id
    f('term').value = t.terminacion; f('titular').value = t.titular || ''; f('adicional').value = t.adicional || ''
    f('producto').value = t.producto || ''; f('banco').value = t.banco || ''
    f('corte').value = t.dia_corte || ''; f('pago').value = t.dia_pago || ''; f('notas').value = t.notas || ''
    document.getElementById('tj-form-titulo').textContent = `Editar tarjeta •••• ${t.terminacion}`
    document.getElementById('tj-form').style.display = ''
    f('titular').focus()
  }

  window._tjCancelar = () => {
    editandoId = null
    const fm = document.getElementById('tj-form'); if (fm) fm.style.display = 'none'
  }

  window._tjGuardar = async () => {
    const up = v => String(v || '').trim().toUpperCase().replace(/\s+/g, ' ')
    const dia = v => { const n = parseInt(v, 10); return n >= 1 && n <= 31 ? n : null }
    const term = String(f('term').value || '').replace(/\D/g, '')
    if (term.length !== 4) { toast('La terminación son 4 dígitos', 'error'); f('term').focus(); return }
    const titular = up(f('titular').value)
    if (!titular) { toast('Falta el titular', 'error'); f('titular').focus(); return }
    const fila = {
      terminacion: term, titular,
      adicional: up(f('adicional').value) || null,
      producto: up(f('producto').value) || null,
      banco: up(f('banco').value) || null,
      dia_corte: dia(f('corte').value), dia_pago: dia(f('pago').value),
      notas: String(f('notas').value || '').trim() || null,
      updated_at: new Date().toISOString()
    }
    // La misma terminación en el mismo banco ya existe: se avisa en vez de fallar con el error de la base
    const dup = tarjetas.find(t => t.id !== editandoId && t.terminacion === term && (t.banco || '') === (fila.banco || ''))
    if (dup) { toast(`Ya existe la •••• ${term} de ${dup.banco || 'sin banco'} (${dup.titular})`, 'error'); return }
    let error
    if (editandoId) ({ error } = await csb().from('tarjetas_credito').update(fila).eq('id', editandoId))
    else ({ error } = await csb().from('tarjetas_credito').insert({ ...fila, creado_por: window._currentProfile?.()?.nombre || null }))
    if (error) { toast('Error: ' + error.message, 'error'); return }
    toast(`Tarjeta •••• ${term} ${editandoId ? 'actualizada' : 'agregada'}`, 'success')
    window.logActividad?.(editandoId ? 'tarjeta_editada' : 'tarjeta_agregada', 'tarjetas', `•••• ${term} · ${titular}${fila.adicional ? ' · ' + fila.adicional : ''}`)
    window._tjCancelar()
    await cargar()
    document.getElementById('tj-buscar').value = term
    window._tjFiltrar()
  }

  window._tjBorrar = async (id) => {
    const t = tarjetas.find(x => x.id === id)
    if (!t || !confirm(`¿Quitar la tarjeta •••• ${t.terminacion} de ${t.titular}${t.adicional ? ' (' + t.adicional + ')' : ''}?`)) return
    const { error } = await csb().from('tarjetas_credito').delete().eq('id', id)
    if (error) { toast('Error: ' + error.message, 'error'); return }
    toast(`Tarjeta •••• ${t.terminacion} quitada`, 'success')
    window.logActividad?.('tarjeta_quitada', 'tarjetas', `•••• ${t.terminacion} · ${t.titular}`)
    await cargar()
    window._tjFiltrar()
  }
})()
