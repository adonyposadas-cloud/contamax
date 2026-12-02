/* ══════════════════════════════════════════════════════════════════════
 * pintarSinPerderFoco(contenedor, html, selector?)
 *
 * Igual que `contenedor.innerHTML = html`, pero si el cursor está en un campo
 * de adentro (el buscador mientras se escribe), ese campo NO se reemplaza: se
 * cambia todo lo que lo rodea y él se queda en su lugar.
 *
 * Por qué: los buscadores que repintan la pantalla con cada tecla y después
 * le devuelven el foco al campo nuevo funcionan en la PC, pero en el teléfono
 * el teclado se reinicia con cada tecla (vuelve al de letras, se cierra o
 * pierde lo que se iba escribiendo). Con el mismo campo vivo, el teclado ni se
 * entera.
 *
 * El campo se reconoce por su id, o por `selector` si no tiene id.
 * Si el html nuevo no trae ese campo, o lo trae en otra posición, se hace un
 * innerHTML normal (como antes).
 * ════════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict'

  // Ancestros de `el` hasta `tope` (sin incluirlo), del más alto al más bajo.
  function cadena (el, tope) {
    const c = []
    while (el && el !== tope) { c.unshift(el); el = el.parentNode }
    return el === tope ? c : null
  }

  function copiarAtributos (destino, origen) {
    Array.from(destino.attributes).forEach(a => { if (!origen.hasAttribute(a.name)) destino.removeAttribute(a.name) })
    Array.from(origen.attributes).forEach(a => { if (destino.getAttribute(a.name) !== a.value) destino.setAttribute(a.name, a.value) })
  }

  window.pintarSinPerderFoco = function (cont, html, selector) {
    if (!cont) return
    const act = document.activeElement
    const normal = () => { cont.innerHTML = html }
    if (!act || act === cont || !cont.contains(act) || !/^(INPUT|TEXTAREA|SELECT)$/.test(act.tagName)) return normal()

    const tmp = cont.cloneNode(false)
    tmp.innerHTML = html
    const nuevo = selector ? tmp.querySelector(selector)
      : act.id ? Array.from(tmp.querySelectorAll('[id]')).find(e => e.id === act.id) : null
    if (!nuevo || nuevo.tagName !== act.tagName) return normal()

    const cv = cadena(act, cont); const cn = cadena(nuevo, tmp)
    if (!cv || !cn || cv.length !== cn.length || cv.some((e, i) => e.tagName !== cn[i].tagName)) return normal()

    // Nivel por nivel: se quedan solo los ancestros del campo y todo lo demás
    // se cambia por lo nuevo, en el mismo orden.
    let pv = cont; let pn = tmp
    for (let i = 0; i < cv.length; i++) {
      const v = cv[i]; const n = cn[i]
      Array.from(pv.childNodes).forEach(x => { if (x !== v) pv.removeChild(x) })
      let despues = false
      Array.from(pn.childNodes).forEach(x => {
        if (x === n) { despues = true; return }
        if (despues) pv.appendChild(x); else pv.insertBefore(x, v)
      })
      // Los contenedores toman los atributos nuevos (estilos, clases). El campo
      // mismo se deja como está: tiene lo que se está escribiendo.
      if (i < cv.length - 1) copiarAtributos(v, n)
      pv = v; pn = n
    }
  }
})()
