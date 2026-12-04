/* Clientela · app del celular (sin dependencias). Rutas con #: #/, #/carpeta/ID, #/c/ID, #/revisar, #/buscar, #/recordatorios, #/ajustes */
(() => {
  const $app = document.getElementById('app');
  const $hoja = document.getElementById('hoja');
  const $aviso = document.getElementById('aviso');
  const ZONA = 'America/Lima';
  let YO = null;
  let CARPETAS = [];

  // ---------------------------------------------------------------- utilidades
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const COLORES = ['#0f766e', '#2563eb', '#7c3aed', '#db2777', '#ea580c', '#16a34a', '#0891b2', '#9333ea'];
  const colorDe = (t) => COLORES[[...String(t)].reduce((a, c) => a + c.charCodeAt(0), 0) % COLORES.length];
  const iniciales = (n) => String(n || '?').replace(/^\+/, '').split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]).join('').toUpperCase() || '?';
  const hoyLocal = () => new Intl.DateTimeFormat('en-CA', { timeZone: ZONA }).format(new Date());
  const sumarDias = (n) => { const d = new Date(hoyLocal() + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const fechaCorta = (iso) => new Intl.DateTimeFormat('es-PE', { timeZone: ZONA, day: 'numeric', month: 'short' }).format(new Date(iso));
  const horaDe = (iso) => new Intl.DateTimeFormat('es-PE', { timeZone: ZONA, hour: '2-digit', minute: '2-digit' }).format(new Date(iso));
  const diaLargo = (iso) => new Intl.DateTimeFormat('es-PE', { timeZone: ZONA, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(new Date(iso));
  const fechaTexto = (ymd) => new Intl.DateTimeFormat('es-PE', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' }).format(new Date(ymd + 'T12:00:00Z'));
  function haceCuanto(iso) {
    if (!iso) return '';
    const min = (Date.now() - new Date(iso)) / 60000;
    if (min < 1) return 'ahora';
    if (min < 60) return `${Math.floor(min)} min`;
    if (min < 1440) return `${Math.floor(min / 60)} h`;
    if (min < 2880) return 'ayer';
    if (min < 10080) return `${Math.floor(min / 1440)} días`;
    return fechaCorta(iso);
  }
  const soles = (t) => (t.monto == null ? '' : `${t.moneda === 'USD' ? 'US$' : 'S/'} ${Number(t.monto).toLocaleString('es-PE')}`);
  const ESTADOS = { consulta: ['Consulta', '#64748b'], cotizado: ['Cotizado', '#7c3aed'], aceptado: ['Aceptado', '#2563eb'],
    en_curso: ['En curso', '#0891b2'], terminado: ['Terminado', '#ea580c'], cobrado: ['Cobrado', '#16a34a'], perdido: ['Perdido', '#94a3b8'] };
  const TIPOS = { cliente: 'Cliente', posible_cliente: 'Posible cliente', proveedor: 'Proveedor', personal: 'Personal', otro: 'Otro' };

  function avisar(texto) {
    $aviso.textContent = texto;
    $aviso.hidden = false;
    clearTimeout(avisar.t);
    avisar.t = setTimeout(() => { $aviso.hidden = true; }, 2600);
  }

  async function api(ruta, op = {}) {
    const r = await fetch('/api' + ruta, {
      method: op.metodo || (op.cuerpo ? 'POST' : 'GET'),
      headers: op.crudo ? { 'Content-Type': 'application/octet-stream' } : op.cuerpo ? { 'Content-Type': 'application/json' } : {},
      body: op.crudo || (op.cuerpo ? JSON.stringify(op.cuerpo) : undefined),
      credentials: 'same-origin',
    });
    if (r.status === 401 && ruta !== '/login') { location.hash = '#/login'; throw new Error('sesión'); }
    if (r.status === 413) throw new Error('El archivo pesa demasiado. En WhatsApp exporta el chat "Sin archivos".');
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || 'No se pudo completar');
    return d;
  }

  const barra = (titulo, { atras, sub, derecha } = {}) => `
    <header class="barra">
      ${atras ? `<a class="icono-btn" href="${atras}" aria-label="Volver">←</a>` : ''}
      <h1>${esc(titulo)}${sub ? `<div class="sub">${esc(sub)}</div>` : ''}</h1>
      ${derecha || ''}
    </header>`;

  function filaContacto(c, extra = '') {
    return `<a class="fila" href="#/c/${c.id}">
      <div class="avatar" style="background:${colorDe(c.mostrar)}">${esc(iniciales(c.mostrar))}</div>
      <div class="principal">
        <div class="titulo">${c.ultimo_mensaje_dir === 'entrante' ? '<span class="punto" title="Esperando respuesta"></span>' : ''}${esc(c.mostrar)}</div>
        <div class="detalle">${esc([c.empresa_cliente, c.resumen || c.ultimo_mensaje_txt].filter(Boolean).join(' · ') || 'Sin conversación')}</div>
        ${extra}
      </div>
      <div class="hora">${esc(haceCuanto(c.ultimo_mensaje_en))}</div>
    </a>`;
  }

  // ---------------------------------------------------------------- hoja inferior
  function abrirHoja(html, alMontar) {
    $hoja.innerHTML = `<div class="panel" role="dialog">${html}</div>`;
    $hoja.hidden = false;
    $hoja.onclick = (e) => { if (e.target === $hoja) cerrarHoja(); };
    if (alMontar) alMontar($hoja.querySelector('.panel'));
  }
  function cerrarHoja() { $hoja.hidden = true; $hoja.innerHTML = ''; }

  async function elegirCarpeta(actualId) {
    if (!CARPETAS.length) CARPETAS = (await api('/carpetas')).carpetas;
    return new Promise((ok) => {
      abrirHoja(`<h3>¿En qué carpeta va?</h3>
        ${CARPETAS.map((c) => `<button class="opcion ${c.id === actualId ? 'activa' : ''}" data-id="${c.id}"><span class="emoji">${esc(c.emoji)}</span>${esc(c.nombre)}</button>`).join('')}
        <button class="btn sec" data-id="">Cancelar</button>`, (p) => {
        p.querySelectorAll('[data-id]').forEach((b) => b.addEventListener('click', () => { cerrarHoja(); ok(b.dataset.id ? Number(b.dataset.id) : null); }));
      });
    });
  }

  function pedirTexto(titulo, valor = '', { multilinea, tipo = 'text', ayuda = '' } = {}) {
    return new Promise((ok) => {
      abrirHoja(`<h3>${esc(titulo)}</h3>${ayuda ? `<div style="color:var(--gris)">${esc(ayuda)}</div>` : ''}
        ${multilinea ? `<textarea rows="5">${esc(valor)}</textarea>` : `<input type="${tipo}" value="${esc(valor)}">`}
        <button class="btn" data-a="ok">Guardar</button><button class="btn sec" data-a="no">Cancelar</button>`, (p) => {
        const campo = p.querySelector('input,textarea');
        setTimeout(() => campo.focus(), 50);
        p.querySelector('[data-a=ok]').onclick = () => { cerrarHoja(); ok(campo.value); };
        p.querySelector('[data-a=no]').onclick = () => { cerrarHoja(); ok(null); };
      });
    });
  }

  function recordar(contacto, alGuardar) {
    const opciones = [['Mañana', 1], ['En 3 días', 3], ['En 1 semana', 7], ['En 1 mes', 30], ['En 6 meses', 182]];
    abrirHoja(`<h3>⏰ Recordarme de ${esc(contacto.mostrar)}</h3>
      <input id="nota" value="${esc('Escribir a ' + contacto.mostrar)}" aria-label="Qué hacer">
      ${opciones.map(([t, d]) => `<button class="opcion" data-d="${d}">${t} <span style="margin-left:auto;color:var(--gris);font-weight:500">${fechaTexto(sumarDias(d))}</span></button>`).join('')}
      <label class="opcion">Otra fecha <input id="otra" type="date" style="margin-left:auto;width:auto;padding:8px" min="${hoyLocal()}"></label>
      <button class="btn sec" data-d="x">Cancelar</button>`, (p) => {
      const guardar = async (fecha) => {
        cerrarHoja();
        await api('/seguimientos', { cuerpo: { contacto_id: contacto.id, fecha, nota: p.querySelector('#nota').value || 'Seguimiento' } });
        avisar('Te lo recordaré el ' + fechaTexto(fecha));
        if (alGuardar) alGuardar();
      };
      p.querySelectorAll('[data-d]').forEach((b) => b.addEventListener('click', () => (b.dataset.d === 'x' ? cerrarHoja() : guardar(sumarDias(Number(b.dataset.d))))));
      p.querySelector('#otra').addEventListener('change', (e) => e.target.value && guardar(e.target.value));
    });
  }

  // ---------------------------------------------------------------- vistas
  async function vistaLogin() {
    $app.innerHTML = `<form class="login" autocomplete="on">
      <div class="logo">📇</div><h1>Clientela</h1><p>Tus clientes de WhatsApp, ordenados.</p>
      <input name="telefono" type="tel" inputmode="numeric" placeholder="Tu celular (ej. 51987654321)" autocomplete="tel" required>
      <input name="pin" type="password" inputmode="numeric" placeholder="PIN" autocomplete="current-password" required>
      <button class="btn" type="submit">Entrar</button><div class="error" hidden></div></form>`;
    const f = $app.querySelector('form');
    f.onsubmit = async (e) => {
      e.preventDefault();
      const err = f.querySelector('.error');
      try {
        await api('/login', { cuerpo: { telefono: f.telefono.value, pin: f.pin.value } });
        YO = null;
        location.hash = '#/';
      } catch (x) { err.textContent = x.message; err.hidden = false; }
    };
  }

  async function asegurarYo() {
    if (!YO) YO = await api('/yo');
    return YO;
  }

  async function vistaInicio() {
    const yo = await asegurarYo();
    const d = await api('/inicio');
    CARPETAS = d.carpetas;
    const cu = d.cuenta;
    let estadoImport = '';
    if (!cu) {
      estadoImport = `<div class="tarjeta info">📱 Todavía no conectas tu WhatsApp. ${yo.usuario.rol === 'dueno' ? '<a href="#/ajustes"><b>Conéctalo aquí →</b></a>' : ''}</div>`;
    } else if (['pedido', 'recibiendo'].includes(cu.historial_sync)) {
      estadoImport = `<div class="tarjeta info">⏳ Trayendo tus chats de los últimos 6 meses… ${cu.historial_progreso || 0}%
        <div class="barra-progreso"><div style="width:${cu.historial_progreso || 0}%"></div></div>
        <div style="font-size:14px;margin-top:6px">Mantén WhatsApp Business abierto en tu celular hasta que termine.</div></div>`;
    } else if (Number(d.ordenando) > 0) {
      estadoImport = `<div class="tarjeta info">🤖 Ordenando ${d.ordenando} contactos en carpetas…</div>`;
    }
    $app.innerHTML = `${barra(yo.empresa.nombre, { derecha: `<a class="icono-btn" href="#/ajustes" aria-label="Ajustes">⚙️</a>` })}
      <main class="contenido">
        <form class="buscador" action="#/buscar"><input name="q" type="search" placeholder="Buscar cliente, empresa o lo que hablaron"></form>
        ${estadoImport}
        ${Number(d.por_revisar) > 0 ? `<a class="tarjeta destacada" href="#/revisar"><div class="grande">${d.por_revisar}</div>
          <div><b>Revisa cómo quedaron ordenados</b><br><span style="opacity:.9">Toca ✅ si está bien o cámbialo de carpeta →</span></div></a>` : ''}
        ${d.hoy.length ? `<section class="seccion"><h2>⏰ Para hoy</h2><div class="tarjeta">${d.hoy.map((s) => `
          <div class="fila"><a class="principal" href="#/c/${s.contacto_id}"><div class="titulo">${esc(s.mostrar)}</div>
            <div class="detalle">${esc(s.nota)}${s.fecha < hoyLocal() ? ` · <b style="color:var(--rojo)">desde el ${esc(fechaTexto(s.fecha))}</b>` : ''}</div></a>
            <button class="btn peq sec" data-hecho="${s.id}" aria-label="Hecho">✓ Hecho</button></div>`).join('')}</div></section>` : ''}
        ${d.sin_responder.length ? `<section class="seccion"><h2>💬 Te escribieron</h2><div class="tarjeta">${d.sin_responder.slice(0, 6).map((c) => filaContacto({ ...c, ultimo_mensaje_dir: 'entrante', resumen: null })).join('')}</div></section>` : ''}
        <section class="seccion"><h2>📁 Carpetas</h2><div class="carpetas">
          ${d.carpetas.map((c) => `<a class="carpeta" href="#/carpeta/${c.id}" style="--c:${esc(c.color)}">
            ${Number(c.esperando) ? `<span class="burbuja" title="Esperando respuesta">${c.esperando}</span>` : ''}
            <div class="emoji">${esc(c.emoji)}</div><div><div class="total">${c.total}</div><div class="nombre">${esc(c.nombre)}</div></div></a>`).join('')}
          ${Number(d.sin_carpeta) ? `<a class="carpeta" href="#/carpeta/sin" style="--c:#64748b"><div class="emoji">📥</div><div><div class="total">${d.sin_carpeta}</div><div class="nombre">Sin carpeta</div></div></a>` : ''}
        </div></section>
        <div class="enlaces"><a class="btn sec peq" href="#/recordatorios">⏰ Recordatorios</a><button class="btn sec peq" id="nuevo">➕ Agregar cliente</button></div>
        <div class="pie">${d.con_chat} contactos con conversación</div>
      </main>`;
    $app.querySelector('.buscador').onsubmit = (e) => { e.preventDefault(); location.hash = '#/buscar?q=' + encodeURIComponent(e.target.q.value); };
    $app.querySelectorAll('[data-hecho]').forEach((b) => b.addEventListener('click', async () => {
      await api('/seguimientos/' + b.dataset.hecho, { metodo: 'PATCH', cuerpo: { hecho: true } });
      b.closest('.fila').remove();
      avisar('¡Listo!');
    }));
    $app.querySelector('#nuevo').onclick = agregarCliente;
  }

  async function agregarCliente() {
    const tel = await pedirTexto('Número de WhatsApp del cliente', '', { tipo: 'tel', ayuda: 'Ej.: 987654321 (Perú) o con código de país' });
    if (!tel) return;
    const nombre = await pedirTexto('Nombre del cliente', '');
    const carpeta = await elegirCarpeta(null);
    const r = await api('/contactos', { cuerpo: { telefono: tel, nombre: nombre || null, carpeta_id: carpeta } });
    location.hash = '#/c/' + r.id;
  }

  async function vistaCarpeta(id) {
    const d = await api(`/carpetas/${id}/contactos`);
    $app.innerHTML = `${barra(`${d.carpeta.emoji} ${d.carpeta.nombre}`, { atras: '#/', sub: `${d.contactos.length} contactos` })}
      <main class="contenido">
        ${d.carpeta.descripcion ? `<div style="color:var(--gris);font-size:15px">${esc(d.carpeta.descripcion)}</div>` : ''}
        <div class="tarjeta">${d.contactos.map((c) => filaContacto(c)).join('') || '<div class="vacio">No hay nadie en esta carpeta.</div>'}</div>
      </main>`;
  }

  function burbujas(mensajes) {
    let dia = '';
    return mensajes.map((m) => {
      const d = diaLargo(m.enviado_en);
      const sep = d !== dia ? `<div class="dia">${esc(d)}</div>` : '';
      dia = d;
      const media = m.tiene_media ? `<br><a href="/api/media/${m.id}" target="_blank" style="color:var(--verde);font-weight:600">Ver archivo</a>` : '';
      return `${sep}<div class="globo ${m.direccion}">${esc(m.texto || `[${m.tipo}]`)}${media}<div class="meta">${esc(horaDe(m.enviado_en))}</div></div>`;
    }).join('');
  }

  async function vistaContacto(id) {
    const d = await api('/contactos/' + id);
    const c = d.contacto;
    const datos = c.datos || {};
    const trabajos = datos.trabajos || [];
    const tel = '+' + c.wa_id;
    const fila = (campo, etiqueta, valor, multi) => `<button class="dato" style="width:100%;text-align:left;background:none" data-editar="${campo}" data-multi="${multi ? 1 : ''}">
      <div class="etq">${etiqueta}</div><div class="val ${valor ? '' : 'falta'}">${esc(valor || 'Agregar')}</div><span aria-hidden="true">✏️</span></button>`;
    $app.innerHTML = `${barra('', { atras: d.carpeta ? `#/carpeta/${d.carpeta.id}` : '#/' })}
      <div class="cabecera-ficha">
        <h2>${esc(c.mostrar)}</h2>
        <div>${esc([c.empresa_cliente, tel].filter(Boolean).join(' · '))}</div>
        <div class="chips">
          <button class="chip" id="cambiar-carpeta">${d.carpeta ? `${esc(d.carpeta.emoji)} ${esc(d.carpeta.nombre)}` : '📥 Sin carpeta'} ▾</button>
          ${c.tipo ? `<span class="chip">${esc(TIPOS[c.tipo] || c.tipo)}</span>` : ''}
          ${c.origen === 'web' ? '<span class="chip">🌐 Llegó por la web</span>' : ''}
        </div>
      </div>
      <div class="acciones">
        <a class="accion wa" href="https://wa.me/${esc(c.wa_id)}"><span class="ico">💬</span>WhatsApp</a>
        <a class="accion" href="tel:${esc(tel)}"><span class="ico">📞</span>Llamar</a>
        <button class="accion" id="recordar"><span class="ico">⏰</span>Recordar</button>
      </div>
      <main class="contenido">
        ${d.sugerida ? `<div class="sugerencia"><div>🤖 Por lo último que hablaron, creo que va en <b>${esc(d.sugerida.emoji)} ${esc(d.sugerida.nombre)}</b>.</div>
          <div class="enlaces"><button class="btn peq" id="aceptar-sug">Moverlo</button><button class="btn peq sec" id="rechazar-sug">Dejarlo aquí</button></div></div>` : ''}
        ${d.seguimientos.length ? `<section class="seccion"><h2>⏰ Recordatorios</h2><div class="tarjeta">${d.seguimientos.map((s) => `
          <div class="fila"><div class="principal"><div class="titulo">${esc(fechaTexto(s.fecha.slice(0, 10)))}</div><div class="detalle">${esc(s.nota)}</div></div>
          <button class="btn peq sec" data-hecho="${s.id}">✓ Hecho</button></div>`).join('')}</div></section>` : ''}
        <section class="seccion"><h2>🤖 Resumen</h2><div class="tarjeta"><div class="resumen">${esc(c.resumen || (c.ia_estado === 'listo' ? 'Sin resumen' : 'Preparando el resumen…'))}</div></div></section>
        ${trabajos.length ? `<section class="seccion"><h2>🔧 Trabajos</h2><div class="tarjeta">${trabajos.slice().reverse().map((t) => {
          const [et, col] = ESTADOS[t.estado] || [t.estado, '#64748b'];
          return `<div class="trabajo"><div class="linea"><b>${esc(t.descripcion)}</b><span class="monto">${esc(soles(t))}</span></div>
            <div class="linea"><span class="chip color" style="--c:${col}">${esc(et)}</span><span style="color:var(--gris);font-size:14px">${esc(t.fecha || '')}</span></div></div>`;
        }).join('')}</div></section>` : ''}
        <section class="seccion"><h2>📋 Datos</h2><div class="tarjeta">
          ${fila('nombre', 'Nombre', c.nombre || c.nombre_agenda || c.nombre_perfil)}
          ${fila('empresa_cliente', 'Empresa', c.empresa_cliente)}
          ${fila('direccion', 'Dirección', [c.direccion, datos.distrito].filter(Boolean).join(', '))}
          ${fila('email', 'Correo', c.email)}
          ${fila('notas', 'Notas', c.notas, true)}
          ${c.nombre_agenda ? `<div class="dato"><div class="etq">En tu agenda</div><div class="val">${esc(c.nombre_agenda)}</div></div>` : ''}
        </div></section>
        <section class="seccion"><h2>💬 Conversación (${c.mensajes_total})</h2><div class="tarjeta">
          ${d.hay_mas ? '<button class="btn sec" id="mas" style="border-radius:0">Ver mensajes anteriores</button>' : ''}
          <div class="chat" id="chat">${burbujas(d.mensajes) || '<div class="vacio">Sin mensajes</div>'}</div></div></section>
        <div class="enlaces">
          <label class="btn sec peq">📥 Importar chat exportado<input type="file" id="archivo" accept=".txt,.zip,text/plain,application/zip" hidden></label>
          <button class="btn sec peq" id="reanalizar">🤖 Volver a analizar</button>
          <button class="btn sec peq" id="archivar">${c.archivado ? '📤 Desarchivar' : '🗄️ Archivar'}</button>
        </div>
      </main>`;
    const recargar = () => vistaContacto(id);
    $app.querySelector('#cambiar-carpeta').onclick = async () => {
      const nueva = await elegirCarpeta(d.carpeta && d.carpeta.id);
      if (nueva === null && !confirm('¿Quitarlo de la carpeta?')) return;
      await api(`/contactos/${c.id}/carpeta`, { cuerpo: { carpeta_id: nueva } });
      avisar('Movido');
      recargar();
    };
    $app.querySelector('#recordar').onclick = () => recordar(c, recargar);
    $app.querySelectorAll('[data-hecho]').forEach((b) => b.addEventListener('click', async () => {
      await api('/seguimientos/' + b.dataset.hecho, { metodo: 'PATCH', cuerpo: { hecho: true } }); recargar();
    }));
    $app.querySelectorAll('[data-editar]').forEach((b) => b.addEventListener('click', async () => {
      const campo = b.dataset.editar;
      const etiquetas = { nombre: 'Nombre', empresa_cliente: 'Empresa', direccion: 'Dirección', email: 'Correo', notas: 'Notas' };
      const v = await pedirTexto(etiquetas[campo], campo === 'direccion' ? c.direccion || '' : (campo === 'nombre' ? c.nombre || c.nombre_agenda || c.nombre_perfil : c[campo]) || '', { multilinea: !!b.dataset.multi });
      if (v === null) return;
      await api('/contactos/' + c.id, { metodo: 'PATCH', cuerpo: { [campo]: v } });
      avisar('Guardado');
      recargar();
    }));
    const sug = $app.querySelector('#aceptar-sug');
    if (sug) {
      sug.onclick = async () => { await api(`/contactos/${c.id}/confirmar`, { cuerpo: {} }); avisar('Movido'); recargar(); };
      $app.querySelector('#rechazar-sug').onclick = async () => { await api(`/contactos/${c.id}/carpeta`, { cuerpo: { carpeta_id: d.carpeta ? d.carpeta.id : null } }); recargar(); };
    }
    $app.querySelector('#reanalizar').onclick = async () => { await api(`/contactos/${c.id}/analizar`, { cuerpo: {} }); avisar('Lo reviso en unos segundos'); };
    $app.querySelector('#archivar').onclick = async () => { await api('/contactos/' + c.id, { metodo: 'PATCH', cuerpo: { archivado: !c.archivado } }); avisar(c.archivado ? 'Desarchivado' : 'Archivado'); recargar(); };
    const mas = $app.querySelector('#mas');
    if (mas) {
      let primero = d.mensajes.length ? d.mensajes[0].enviado_en : null;
      mas.onclick = async () => {
        const r = await api(`/contactos/${c.id}/mensajes?antes=${encodeURIComponent(primero)}`);
        if (!r.mensajes.length) { mas.remove(); return; }
        primero = r.mensajes[0].enviado_en;
        $app.querySelector('#chat').insertAdjacentHTML('afterbegin', burbujas(r.mensajes));
      };
    }
    const chat = $app.querySelector('#chat');
    $app.querySelector('#archivo').onchange = async (e) => {
      const f = e.target.files[0];
      if (!f) return;
      if (f.size > 4.3 * 1024 * 1024) { avisar('El archivo pesa demasiado. En WhatsApp exporta el chat "Sin archivos".'); e.target.value = ''; return; }
      const buf = await f.arrayBuffer();
      const subir = async (yo) => api(`/contactos/${c.id}/importar?archivo=${encodeURIComponent(f.name)}${yo ? '&yo=' + encodeURIComponent(yo) : ''}`, { crudo: buf });
      try {
        let r = await subir();
        if (r.necesita_elegir) {
          const yo = await new Promise((ok) => abrirHoja(`<h3>¿Cuál de estos eres tú?</h3>${r.participantes.map((p) => `<button class="opcion" data-p="${esc(p)}">${esc(p)}</button>`).join('')}`,
            (p) => p.querySelectorAll('[data-p]').forEach((b) => b.addEventListener('click', () => { cerrarHoja(); ok(b.dataset.p); }))));
          r = await subir(yo);
        }
        avisar(`Importados ${r.importados} mensajes`);
        recargar();
      } catch (x) { avisar(x.message); }
    };
  }

  async function vistaRevisar() {
    const d = await api('/revisar');
    let i = 0;
    const pintar = () => {
      const c = d.contactos[i];
      if (!c) { $app.innerHTML = `${barra('Revisar', { atras: '#/' })}<main class="contenido"><div class="vacio" style="font-size:20px">🎉 ¡Todo revisado!</div><a class="btn" href="#/">Volver al inicio</a></main>`; return; }
      $app.innerHTML = `${barra('Revisar', { atras: '#/', sub: `${i + 1} de ${d.contactos.length}` })}
        <main class="contenido"><div class="tarjeta revision">
          <h2>${esc(c.mostrar)}</h2>
          ${c.empresa_cliente ? `<div style="color:var(--gris)">${esc(c.empresa_cliente)}</div>` : ''}
          <div>${esc(c.resumen || '')}</div>
          ${c.ultimo_mensaje_txt ? `<div class="ultimo">Último mensaje (${esc(haceCuanto(c.ultimo_mensaje_en))}): «${esc(c.ultimo_mensaje_txt)}»</div>` : ''}
          <div style="color:var(--gris);font-weight:600">Lo puse en:</div>
          <div class="carpeta-propuesta" style="--c:${esc(c.color)}"><span style="font-size:30px">${esc(c.emoji)}</span>${esc(c.carpeta)}</div>
          <button class="btn" id="ok">✅ Está bien</button>
          <button class="btn sec" id="cambiar">📁 Cambiar de carpeta</button>
          <div class="enlaces" style="justify-content:space-between"><a class="btn sec peq" href="#/c/${c.id}">Ver ficha</a><button class="btn sec peq" id="saltar">Saltar →</button></div>
        </div></main>`;
      $app.querySelector('#ok').onclick = async () => { await api(`/contactos/${c.id}/confirmar`, { cuerpo: {} }); i++; pintar(); };
      $app.querySelector('#cambiar').onclick = async () => {
        const n = await elegirCarpeta(c.carpeta_id);
        if (n === null) return;
        await api(`/contactos/${c.id}/carpeta`, { cuerpo: { carpeta_id: n } }); i++; pintar();
      };
      $app.querySelector('#saltar').onclick = () => { i++; pintar(); };
    };
    pintar();
  }

  async function vistaBuscar(q) {
    $app.innerHTML = `${barra('Buscar', { atras: '#/' })}<main class="contenido">
      <form class="buscador"><input name="q" type="search" value="${esc(q)}" placeholder="Nombre, empresa, “tablero”, “cotización”…" autofocus></form>
      <div id="res"></div></main>`;
    const f = $app.querySelector('form');
    const buscar = async () => {
      const t = f.q.value.trim();
      const res = $app.querySelector('#res');
      if (t.length < 2) { res.innerHTML = ''; return; }
      const d = await api('/buscar?q=' + encodeURIComponent(t));
      res.innerHTML = `<div class="tarjeta">${d.contactos.map((c) => filaContacto(c, c.carpeta ? `<div class="detalle">${esc(c.emoji)} ${esc(c.carpeta)}</div>` : '')).join('') || '<div class="vacio">No encontré nada</div>'}</div>`;
    };
    f.onsubmit = (e) => { e.preventDefault(); history.replaceState(null, '', '#/buscar?q=' + encodeURIComponent(f.q.value)); buscar(); };
    let t;
    f.q.oninput = () => { clearTimeout(t); t = setTimeout(buscar, 350); };
    if (q) buscar();
  }

  async function vistaRecordatorios() {
    const d = await api('/seguimientos');
    $app.innerHTML = `${barra('Recordatorios', { atras: '#/' })}<main class="contenido"><div class="tarjeta">
      ${d.seguimientos.map((s) => `<div class="fila"><a class="principal" href="#/c/${s.contacto_id}"><div class="titulo">${esc(s.mostrar)}</div>
        <div class="detalle">${esc(fechaTexto(s.fecha.slice(0, 10)))} · ${esc(s.nota)}${s.origen === 'ia' ? ' · 🤖' : ''}</div></a>
        <button class="btn peq sec" data-hecho="${s.id}">✓</button></div>`).join('') || '<div class="vacio">No tienes recordatorios pendientes.</div>'}
      </div></main>`;
    $app.querySelectorAll('[data-hecho]').forEach((b) => b.addEventListener('click', async () => {
      await api('/seguimientos/' + b.dataset.hecho, { metodo: 'PATCH', cuerpo: { hecho: true } }); b.closest('.fila').remove();
    }));
  }

  async function vistaAjustes() {
    YO = null;
    const yo = await asegurarYo();
    const { carpetas } = await api('/carpetas');
    CARPETAS = carpetas;
    const cu = yo.cuenta;
    const estados = { no: 'No pedido', pedido: 'Pedido a Meta', recibiendo: 'Recibiendo', completo: 'Completo ✅', rechazado: 'No compartido en el celular', recibido: 'Recibido ✅', error: 'Error' };
    $app.innerHTML = `${barra('Ajustes', { atras: '#/' })}<main class="contenido">
      <section class="seccion"><h2>📱 WhatsApp</h2><div class="tarjeta">
        ${cu ? `<div class="dato"><div class="etq">Número</div><div class="val">+${esc(cu.telefono || '')} ${cu.nombre_visible ? '· ' + esc(cu.nombre_visible) : ''}</div></div>
          <div class="dato"><div class="etq">Estado</div><div class="val">${cu.estado === 'conectada' ? '🟢 Conectado' : '🔴 Desconectado'}${cu.coexistencia ? ' · sigues usando WhatsApp Business en tu celular' : ''}</div></div>
          ${cu.coexistencia ? `<div class="dato"><div class="etq">Contactos</div><div class="val">${esc(estados[cu.contactos_sync] || cu.contactos_sync)}</div></div>
          <div class="dato"><div class="etq">Historial</div><div class="val">${esc(estados[cu.historial_sync] || cu.historial_sync)}${cu.historial_sync === 'recibiendo' ? ` (${cu.historial_progreso}%)` : ''}</div></div>` : ''}`
        : '<div class="vacio">Sin WhatsApp conectado.</div>'}
        ${yo.usuario.rol === 'dueno' && (!cu || cu.estado !== 'conectada') ? '<div style="padding:12px 16px"><button class="btn" id="conectar">Conectar mi WhatsApp</button></div>' : ''}
      </div></section>
      <section class="seccion"><h2>📁 Carpetas</h2><div class="tarjeta">
        ${carpetas.map((c) => `<button class="dato" style="width:100%;text-align:left;background:none" data-carpeta="${c.id}"><div class="etq" style="width:auto;font-size:24px">${esc(c.emoji)}</div>
          <div class="val"><b>${esc(c.nombre)}</b><div style="color:var(--gris);font-size:14px">${esc(c.descripcion || '')}</div></div><span>✏️</span></button>`).join('')}
        <div style="padding:12px 16px"><button class="btn sec" id="nueva-carpeta">➕ Nueva carpeta</button></div>
      </div><div style="color:var(--gris);font-size:14px;margin:8px 4px">La descripción le dice a la IA qué clientes van en cada carpeta.</div></section>
      <section class="seccion"><h2>🏢 Tu negocio</h2><div class="tarjeta">
        <button class="dato" style="width:100%;text-align:left;background:none" id="descripcion"><div class="etq">A qué te dedicas</div><div class="val ${yo.empresa.descripcion ? '' : 'falta'}">${esc(yo.empresa.descripcion || 'Ayuda a la IA a entender tus chats')}</div><span>✏️</span></button>
        <div class="dato"><div class="etq">Botón para tu web</div><div class="val"><code>&lt;script src="${esc(location.origin)}/w/${esc(yo.empresa.slug)}.js" async&gt;&lt;/script&gt;</code></div></div>
      </div></section>
      <button class="btn peligro" id="salir">Cerrar sesión</button>
      <div class="pie">${esc(yo.app)} · ${esc(yo.usuario.nombre)}</div></main>`;
    const con = $app.querySelector('#conectar');
    if (con) con.onclick = async () => { const r = await api('/conectar'); location.href = r.enlace; };
    $app.querySelector('#salir').onclick = async () => { await api('/logout', { cuerpo: {} }); YO = null; location.hash = '#/login'; };
    $app.querySelector('#descripcion').onclick = async () => {
      const v = await pedirTexto('¿A qué se dedica tu negocio?', yo.empresa.descripcion || '', { multilinea: true, ayuda: 'Ej.: Reparación de motores y tableros eléctricos industriales, mantenimiento preventivo.' });
      if (v === null) return;
      await api('/empresa', { metodo: 'PATCH', cuerpo: { descripcion: v } }); vistaAjustes();
    };
    $app.querySelector('#nueva-carpeta').onclick = async () => {
      const nombre = await pedirTexto('Nombre de la carpeta', '');
      if (!nombre) return;
      const descripcion = await pedirTexto('¿Quiénes van aquí?', '', { multilinea: true, ayuda: 'La IA usa esto para ordenar. Ej.: clientes que pidieron garantía.' });
      try { await api('/carpetas', { cuerpo: { nombre, descripcion } }); } catch (x) { avisar(x.message); }
      vistaAjustes();
    };
    $app.querySelectorAll('[data-carpeta]').forEach((b) => b.addEventListener('click', () => {
      const c = carpetas.find((x) => x.id === Number(b.dataset.carpeta));
      abrirHoja(`<h3>${esc(c.emoji)} ${esc(c.nombre)}</h3>
        <button class="opcion" data-a="nombre">✏️ Cambiar nombre</button>
        <button class="opcion" data-a="emoji">😀 Cambiar ícono</button>
        <button class="opcion" data-a="descripcion">📝 Quiénes van aquí</button>
        <button class="opcion" data-a="borrar" style="color:var(--rojo)">🗑️ Borrar carpeta</button>
        <button class="btn sec" data-a="x">Cerrar</button>`, (p) => p.querySelectorAll('[data-a]').forEach((o) => o.addEventListener('click', async () => {
        cerrarHoja();
        const a = o.dataset.a;
        if (a === 'x') return;
        if (a === 'borrar') {
          if (!confirm(`¿Borrar "${c.nombre}"? Sus contactos quedarán sin carpeta.`)) return;
          await api('/carpetas/' + c.id, { metodo: 'DELETE' });
        } else {
          const v = await pedirTexto(a === 'emoji' ? 'Ícono (un emoji)' : a === 'nombre' ? 'Nombre' : 'Quiénes van aquí', c[a] || '', { multilinea: a === 'descripcion' });
          if (v === null) return;
          await api('/carpetas/' + c.id, { metodo: 'PATCH', cuerpo: { [a]: v } });
        }
        vistaAjustes();
      })));
    }));
  }

  // ---------------------------------------------------------------- router
  async function ruta() {
    cerrarHoja();
    const [camino, consulta] = (location.hash.slice(1) || '/').split('?');
    const partes = camino.split('/').filter(Boolean);
    const q = new URLSearchParams(consulta || '');
    try {
      if (partes[0] === 'login') return vistaLogin();
      $app.innerHTML = '<div class="cargando">Cargando…</div>';
      if (!partes.length) return await vistaInicio();
      if (partes[0] === 'carpeta') return await vistaCarpeta(partes[1]);
      if (partes[0] === 'c') return await vistaContacto(partes[1]);
      if (partes[0] === 'revisar') return await vistaRevisar();
      if (partes[0] === 'buscar') return await vistaBuscar(q.get('q') || '');
      if (partes[0] === 'recordatorios') return await vistaRecordatorios();
      if (partes[0] === 'ajustes') return await vistaAjustes();
      location.hash = '#/';
    } catch (e) {
      if (e.message !== 'sesión') $app.innerHTML = `<div class="cargando">😕 ${esc(e.message)}<br><br><a class="btn peq" href="#/">Volver</a></div>`;
    }
  }
  window.addEventListener('hashchange', () => { ruta(); window.scrollTo(0, 0); });
  ruta();
})();
