// Convierte los webhooks de Meta en contactos y mensajes de cada empresa.
// Campos: messages (entrantes + estados), smb_message_echoes (lo que el negocio escribe desde su app),
// history (hasta 6 meses al conectar), smb_app_state_sync (agenda de contactos), account_update.
const db = require('../db');
const config = require('../config');
const { encolar } = require('../cola');
const { soloDigitos } = require('../seguridad');

// ---------------------------------------------------------------- funciones puras

const ETIQUETAS = {
  image: '📷 Foto', video: '🎥 Video', audio: '🎤 Audio', document: '📄 Documento', sticker: '🙂 Sticker',
};

function resumirContenido(m) {
  const t = m.type;
  const out = { tipo: t, texto: null, media: null };
  switch (t) {
    case 'text':
      out.texto = (m.text && m.text.body) || '';
      break;
    case 'image': case 'video': case 'audio': case 'document': case 'sticker': {
      const o = m[t] || {};
      out.media = { id: o.id || null, mime: o.mime_type || null, nombre: o.filename || null, voz: !!o.voice };
      const etiqueta = t === 'audio' && o.voice ? '🎤 Nota de voz' : ETIQUETAS[t];
      out.texto = [etiqueta + (o.filename ? `: ${o.filename}` : ''), o.caption].filter(Boolean).join(' — ');
      break;
    }
    case 'location': {
      const l = m.location || {};
      out.texto = `📍 Ubicación${l.name ? ': ' + l.name : ''}${l.address ? ' (' + l.address + ')' : ''}`;
      out.media = { lat: l.latitude, lng: l.longitude };
      break;
    }
    case 'contacts': {
      const c = (m.contacts || [])[0] || {};
      out.texto = `👤 Contacto compartido: ${(c.name && (c.name.formatted_name || c.name.first_name)) || ''}`.trim();
      break;
    }
    case 'interactive': {
      const r = (m.interactive && (m.interactive.button_reply || m.interactive.list_reply || m.interactive.nfm_reply)) || {};
      out.texto = r.title || r.body || '[respuesta interactiva]';
      break;
    }
    case 'button':
      out.texto = (m.button && (m.button.text || m.button.payload)) || '[botón]';
      break;
    case 'template':
      out.texto = '[Mensaje de plantilla]';
      break;
    case 'media_placeholder':
      out.texto = '📎 Archivo (del historial; no disponible)';
      break;
    case 'reaction': case 'ephemeral': case 'system': case 'unsupported': case 'revoke':
      return null; // no aportan a la ficha
    default:
      out.texto = `[${t || 'mensaje'}]`;
  }
  return out;
}

const fechaDe = (ts) => new Date(Number(ts) * 1000 || Date.now()).toISOString();

function extraerEventos(cuerpo) {
  const out = [];
  for (const entry of (cuerpo && cuerpo.entry) || []) {
    for (const ch of entry.changes || []) {
      const v = ch.value || {};
      out.push({ campo: ch.field, wabaId: entry.id, pnid: v.metadata && v.metadata.phone_number_id,
        telefonoNegocio: soloDigitos(v.metadata && v.metadata.display_phone_number), value: v });
    }
  }
  // formato "Partner Webhook" de algunos proveedores: { event, data }
  if (cuerpo && cuerpo.event && cuerpo.data) {
    const v = cuerpo.data;
    out.push({ campo: cuerpo.event, wabaId: v.id, pnid: v.metadata && v.metadata.phone_number_id,
      telefonoNegocio: soloDigitos(v.metadata && v.metadata.display_phone_number), value: v });
  }
  return out;
}

// history → lista plana de mensajes con dirección
function leerHistorial(value) {
  const res = { mensajes: [], progreso: null, rechazado: false, errores: [] };
  for (const h of value.history || []) {
    if (h.errors && h.errors.length) {
      res.errores.push(...h.errors);
      if (h.errors.some((e) => Number(e.code) === 2593109)) res.rechazado = true;
      continue;
    }
    const md = h.metadata || {};
    if (md.progress != null) res.progreso = Math.max(res.progreso || 0, Number(md.progress));
    for (const th of h.threads || []) {
      const cliente = soloDigitos(th.id);
      for (const m of th.messages || []) {
        const c = resumirContenido(m);
        if (!c) continue;
        const saliente = soloDigitos(m.from) !== cliente;
        res.mensajes.push({ waId: cliente, wamid: m.id, direccion: saliente ? 'saliente' : 'entrante', via: 'historial',
          enviado_en: fechaDe(m.timestamp), estado: (m.history_context && m.history_context.status) || null, ...c });
      }
    }
  }
  return res;
}

// ---------------------------------------------------------------- base de datos

const cacheCuentas = new Map();
async function cuentaPorPnid(pnid) {
  const c = cacheCuentas.get(pnid);
  if (c && c.t > Date.now() - 60000) return c.v;
  const v = await db.uno(
    `SELECT cw.*, e.config AS empresa_config FROM cuentas_whatsapp cw JOIN empresas e ON e.id = cw.empresa_id
     WHERE cw.phone_number_id = $1 AND e.activa`, [pnid]);
  cacheCuentas.set(pnid, { v, t: Date.now() });
  return v;
}
const olvidarCuenta = (pnid) => cacheCuentas.delete(pnid);
const cuentaPorWaba = (wabaId) => db.uno(`SELECT * FROM cuentas_whatsapp WHERE waba_id = $1 ORDER BY id LIMIT 1`, [wabaId]);

async function upsertContacto(cl, empresaId, waId, { nombrePerfil, nombreAgenda, origen } = {}) {
  const r = await cl.query(`
    INSERT INTO contactos (empresa_id, wa_id, nombre_perfil, nombre_agenda, origen)
    VALUES ($1, $2, $3, $4, $5)
    ON CONFLICT (empresa_id, wa_id) DO UPDATE SET
      nombre_perfil = COALESCE(EXCLUDED.nombre_perfil, contactos.nombre_perfil),
      nombre_agenda = COALESCE(EXCLUDED.nombre_agenda, contactos.nombre_agenda),
      actualizado_en = now()
    RETURNING id, (xmax = 0) AS nuevo, mensajes_total, origen`,
  [empresaId, waId, nombrePerfil || null, nombreAgenda || null, origen || 'whatsapp']);
  return r.rows[0];
}

async function guardarMensaje(cl, empresaId, contactoId, m) {
  const r = await cl.query(`
    INSERT INTO mensajes (empresa_id, contacto_id, wamid, direccion, via, tipo, texto, media, enviado_en, estado)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT (empresa_id, wamid) DO NOTHING RETURNING id`,
  [empresaId, contactoId, m.wamid, m.direccion, m.via, m.tipo, m.texto, m.media, m.enviado_en, m.estado || null]);
  if (!r.rowCount) return false;
  await cl.query(`
    UPDATE contactos SET
      mensajes_total = mensajes_total + 1,
      primer_mensaje_en = LEAST(COALESCE(primer_mensaje_en, $2::timestamptz), $2::timestamptz),
      ultimo_mensaje_dir = CASE WHEN ultimo_mensaje_en IS NULL OR $2::timestamptz >= ultimo_mensaje_en THEN $3 ELSE ultimo_mensaje_dir END,
      ultimo_mensaje_txt = CASE WHEN ultimo_mensaje_en IS NULL OR $2::timestamptz >= ultimo_mensaje_en THEN left($4, 160) ELSE ultimo_mensaje_txt END,
      ultimo_mensaje_en = GREATEST(COALESCE(ultimo_mensaje_en, $2::timestamptz), $2::timestamptz),
      archivado = CASE WHEN $3 = 'entrante' THEN false ELSE archivado END,
      actualizado_en = now()
    WHERE id = $1`, [contactoId, m.enviado_en, m.direccion, m.texto || '']);
  return true;
}

const normal = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

async function procesarMensajesEntrantes(cuenta, v) {
  const nombres = {};
  for (const c of v.contacts || []) nombres[soloDigitos(c.wa_id)] = c.profile && c.profile.name;
  const marcador = normal(((cuenta.empresa_config || {}).widget || {}).marcador || 'vi su pagina web');
  for (const m of v.messages || []) {
    const c = resumirContenido(m);
    if (!c) continue;
    const waId = soloDigitos(m.from);
    await db.tx(async (cl) => {
      const ct = await upsertContacto(cl, cuenta.empresa_id, waId, { nombrePerfil: nombres[waId] });
      const nuevo = await guardarMensaje(cl, cuenta.empresa_id, ct.id, {
        wamid: m.id, direccion: 'entrante', via: 'cliente', enviado_en: fechaDe(m.timestamp), ...c });
      if (nuevo && c.texto && ct.mensajes_total <= 3 && normal(c.texto).includes(marcador)) {
        await cl.query(`UPDATE contactos SET origen = 'web' WHERE id = $1`, [ct.id]);
      }
      if (nuevo) await programarAnalisis(cl, cuenta.empresa_id, ct.id, ct.nuevo);
    });
  }
  for (const s of v.statuses || []) {
    await db.q(`UPDATE mensajes SET estado = $3 WHERE empresa_id = $1 AND wamid = $2`, [cuenta.empresa_id, s.id, s.status]);
  }
}

async function procesarEcos(cuenta, v) {
  for (const m of v.message_echoes || []) {
    const c = resumirContenido(m);
    if (!c) continue;
    const waId = soloDigitos(m.to);
    await db.tx(async (cl) => {
      const ct = await upsertContacto(cl, cuenta.empresa_id, waId, {});
      const nuevo = await guardarMensaje(cl, cuenta.empresa_id, ct.id, {
        wamid: m.id, direccion: 'saliente', via: 'app', enviado_en: fechaDe(m.timestamp), ...c });
      if (nuevo) await programarAnalisis(cl, cuenta.empresa_id, ct.id, ct.nuevo);
    });
  }
}

async function procesarHistorial(cuenta, v) {
  const h = leerHistorial(v);
  if (h.rechazado) {
    await db.q(`UPDATE cuentas_whatsapp SET historial_sync = 'rechazado', actualizado_en = now() WHERE id = $1`, [cuenta.id]);
    return;
  }
  // agrupado por cliente: una transacción por conversación
  const porCliente = new Map();
  for (const m of h.mensajes) {
    if (!porCliente.has(m.waId)) porCliente.set(m.waId, []);
    porCliente.get(m.waId).push(m);
  }
  for (const [waId, lista] of porCliente) {
    await db.tx(async (cl) => {
      const ct = await upsertContacto(cl, cuenta.empresa_id, waId, { origen: 'historial' });
      for (const m of lista) await guardarMensaje(cl, cuenta.empresa_id, ct.id, m);
    });
  }
  const progreso = h.progreso == null ? null : Math.min(100, h.progreso);
  await db.q(`
    UPDATE cuentas_whatsapp SET historial_progreso = GREATEST(historial_progreso, COALESCE($2, historial_progreso)),
      historial_sync = CASE WHEN GREATEST(historial_progreso, COALESCE($2, 0)) >= 100 THEN 'completo' ELSE 'recibiendo' END,
      actualizado_en = now() WHERE id = $1`, [cuenta.id, progreso]);
  // ordenar con IA cuando el historial termine (o tras 10 min sin nuevos bloques)
  await encolar('analizar_todos', cuenta.empresa_id, {}, {
    clave: `analizar_todos:${cuenta.empresa_id}`, reprogramar: true,
    enSegundos: progreso >= 100 ? config.ia.esperaHistorialSeg : config.ia.esperaHistorialParcialSeg });
}

async function procesarAgenda(cuenta, v) {
  for (const s of v.state_sync || []) {
    if (s.type !== 'contact' || !s.contact) continue;
    const waId = soloDigitos(s.contact.phone_number);
    if (!waId) continue;
    const nombre = s.contact.full_name || s.contact.first_name || null;
    if (s.action === 'remove') {
      await db.q(`UPDATE contactos SET nombre_agenda = NULL WHERE empresa_id = $1 AND wa_id = $2`, [cuenta.empresa_id, waId]);
    } else {
      await db.tx((cl) => upsertContacto(cl, cuenta.empresa_id, waId, { nombreAgenda: nombre, origen: 'agenda' }));
    }
  }
  await db.q(`UPDATE cuentas_whatsapp SET contactos_sync = 'recibido', actualizado_en = now() WHERE id = $1`, [cuenta.id]);
}

async function programarAnalisis(cl, empresaId, contactoId, esNuevo) {
  await encolar('analizar_contacto', empresaId, { contacto_id: contactoId }, {
    clave: `analizar:${contactoId}`, enSegundos: esNuevo ? config.ia.esperaNuevoSeg : config.ia.esperaMin * 60 }, cl);
}

async function procesarWebhook(id) {
  const fila = await db.uno(`SELECT * FROM webhooks WHERE id = $1`, [id]);
  if (!fila) return;
  for (const ev of extraerEventos(fila.cuerpo)) {
    const cuenta = ev.pnid ? await cuentaPorPnid(ev.pnid) : ev.wabaId ? await cuentaPorWaba(ev.wabaId) : null;
    if (!cuenta) continue;
    switch (ev.campo) {
      case 'messages': await procesarMensajesEntrantes(cuenta, ev.value); break;
      case 'smb_message_echoes': await procesarEcos(cuenta, ev.value); break;
      case 'history': await procesarHistorial(cuenta, ev.value); break;
      case 'smb_app_state_sync': await procesarAgenda(cuenta, ev.value); break;
      case 'account_update':
        if (/OFFBOARD|REMOVED|DISCONNECT|DELETED/i.test(JSON.stringify(ev.value))) {
          await db.q(`UPDATE cuentas_whatsapp SET estado = 'desconectada', actualizado_en = now() WHERE id = $1`, [cuenta.id]);
          olvidarCuenta(cuenta.phone_number_id);
        }
        break;
      default:
    }
  }
  await db.q(`UPDATE webhooks SET procesado_en = now(), error = NULL WHERE id = $1`, [id]);
}

module.exports = {
  resumirContenido, extraerEventos, leerHistorial, procesarWebhook, upsertContacto, guardarMensaje, cuentaPorPnid, olvidarCuenta,
};
