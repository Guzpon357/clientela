// API de la app del celular. Todo se filtra por la empresa de la sesión (req.eid).
const express = require('express');
const db = require('./db');
const config = require('./config');
const { encolar } = require('./cola');
const s = require('./seguridad');
const g = require('./whatsapp/graph');
const { crearInvitacion } = require('./whatsapp/onboarding');
const imp = require('./whatsapp/importar_txt');
const { upsertContacto, guardarMensaje } = require('./whatsapp/procesar');
const { hoyISO } = require('./ia/analizar');

const r = express.Router();
const COOKIE = 'cl_s';
const MOSTRAR = `COALESCE(NULLIF(c.nombre,''), NULLIF(c.nombre_agenda,''), NULLIF(c.nombre_perfil,''), '+' || c.wa_id)`;

// ------------------------------------------------------------------ sesión
function leerCookie(req) {
  const m = new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`).exec(req.headers.cookie || '');
  return m ? decodeURIComponent(m[1]) : null;
}
function ponerCookie(res, valor, segundos) {
  res.setHeader('Set-Cookie', `${COOKIE}=${encodeURIComponent(valor)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${segundos}${config.cookieSegura ? '; Secure' : ''}`);
}

// Límite de intentos fallidos guardado en la base (sirve aunque haya varias instancias del servidor)
const VENTANA = "interval '15 minutes'";
async function bloqueado(claves) {
  const r = await db.q(`SELECT 1 FROM intentos_login WHERE clave = ANY($1) AND desde > now() - ${VENTANA}
                          AND n >= CASE WHEN clave LIKE 'ip:%' THEN 40 ELSE 8 END`, [claves]);
  return r.rowCount > 0;
}
async function fallo(claves) {
  for (const c of claves) {
    await db.q(`INSERT INTO intentos_login (clave, n, desde) VALUES ($1, 1, now())
      ON CONFLICT (clave) DO UPDATE SET n = CASE WHEN intentos_login.desde > now() - ${VENTANA} THEN intentos_login.n + 1 ELSE 1 END,
        desde = CASE WHEN intentos_login.desde > now() - ${VENTANA} THEN intentos_login.desde ELSE now() END`, [c]);
  }
}

r.post('/login', async (req, res) => {
  const telefono = s.soloDigitos(req.body && req.body.telefono);
  const claves = [`tel:${telefono}`, `ip:${req.ip}`];
  if (await bloqueado(claves)) return res.status(429).json({ error: 'Demasiados intentos. Espera 15 minutos.' });
  const u = await db.uno(`SELECT u.*, e.activa FROM usuarios u JOIN empresas e ON e.id = u.empresa_id WHERE u.telefono = $1`, [telefono]);
  if (!u || !u.activa || !s.verificarPin(String((req.body && req.body.pin) || ''), u.pin_hash)) {
    await fallo(claves);
    return res.status(401).json({ error: 'Teléfono o PIN incorrecto' });
  }
  await db.q(`DELETE FROM intentos_login WHERE clave = $1`, [claves[0]]);
  ponerCookie(res, s.firmar({ uid: u.id, eid: u.empresa_id }, 30 * 86400), 30 * 86400);
  res.json({ ok: true });
});

r.post('/logout', (req, res) => { ponerCookie(res, '', 0); res.json({ ok: true }); });

r.use(async (req, res, next) => {
  const ses = s.verificarFirmado(leerCookie(req));
  if (!ses) return res.status(401).json({ error: 'Inicia sesión' });
  const u = await db.uno(`SELECT u.id, u.nombre, u.rol, u.empresa_id FROM usuarios u JOIN empresas e ON e.id = u.empresa_id
                          WHERE u.id = $1 AND u.empresa_id = $2 AND e.activa`, [ses.uid, ses.eid]);
  if (!u) return res.status(401).json({ error: 'Inicia sesión' });
  req.usuario = u;
  req.eid = u.empresa_id;
  next();
});

const id = (v) => (/^\d+$/.test(String(v)) ? Number(v) : -1);
async function contactoDe(req, cid) {
  return db.uno(`SELECT c.*, ${MOSTRAR} AS mostrar FROM contactos c WHERE c.id = $1 AND c.empresa_id = $2`, [id(cid), req.eid]);
}

// ------------------------------------------------------------------ inicio
r.get('/yo', async (req, res) => {
  const e = await db.uno(`SELECT id, nombre, slug, rubro, descripcion, config FROM empresas WHERE id = $1`, [req.eid]);
  const cuenta = await db.uno(`SELECT telefono, nombre_visible, coexistencia, estado, contactos_sync, historial_sync, historial_progreso, conectado_en
                               FROM cuentas_whatsapp WHERE empresa_id = $1 ORDER BY id LIMIT 1`, [req.eid]);
  res.json({ app: config.nombreApp, usuario: req.usuario, empresa: e, cuenta });
});

r.get('/inicio', async (req, res) => {
  const eid = req.eid;
  const [carpetas, cont, hoy, sinResp, cuenta] = await Promise.all([
    db.q(`SELECT ca.id, ca.nombre, ca.emoji, ca.color,
            count(c.id) FILTER (WHERE NOT c.archivado) AS total,
            count(c.id) FILTER (WHERE NOT c.archivado AND c.ultimo_mensaje_dir = 'entrante' AND c.ultimo_mensaje_en > now() - interval '14 days') AS esperando
          FROM carpetas ca LEFT JOIN contactos c ON c.carpeta_id = ca.id AND c.empresa_id = ca.empresa_id
          WHERE ca.empresa_id = $1 GROUP BY ca.id ORDER BY ca.orden, ca.id`, [eid]),
    db.uno(`SELECT count(*) FILTER (WHERE carpeta_id IS NULL AND mensajes_total > 0 AND NOT archivado) AS sin_carpeta,
                   count(*) FILTER (WHERE NOT carpeta_confirmada AND carpeta_id IS NOT NULL AND ia_estado = 'listo' AND NOT archivado) AS por_revisar,
                   count(*) FILTER (WHERE ia_estado <> 'listo' AND mensajes_total > 0) AS ordenando,
                   count(*) FILTER (WHERE mensajes_total > 0) AS con_chat
            FROM contactos WHERE empresa_id = $1`, [eid]),
    db.q(`SELECT sg.id, sg.fecha, sg.nota, sg.origen, c.id AS contacto_id, ${MOSTRAR} AS mostrar
          FROM seguimientos sg JOIN contactos c ON c.id = sg.contacto_id
          WHERE sg.empresa_id = $1 AND NOT sg.hecho AND sg.fecha <= $2::date ORDER BY sg.fecha, sg.id LIMIT 30`, [eid, hoyISO()]),
    db.q(`SELECT c.id, ${MOSTRAR} AS mostrar, c.ultimo_mensaje_en, c.ultimo_mensaje_txt
          FROM contactos c WHERE c.empresa_id = $1 AND NOT c.archivado AND c.ultimo_mensaje_dir = 'entrante'
            AND c.ultimo_mensaje_en > now() - interval '14 days' AND COALESCE(c.tipo, '') <> 'personal'
          ORDER BY c.ultimo_mensaje_en DESC LIMIT 15`, [eid]),
    db.uno(`SELECT estado, coexistencia, contactos_sync, historial_sync, historial_progreso FROM cuentas_whatsapp WHERE empresa_id = $1 ORDER BY id LIMIT 1`, [eid]),
  ]);
  res.json({ carpetas: carpetas.rows, ...cont, hoy: hoy.rows, sin_responder: sinResp.rows, cuenta });
});

// ------------------------------------------------------------------ listas
const CAMPOS_LISTA = `c.id, ${MOSTRAR} AS mostrar, c.empresa_cliente, c.tipo, c.ultimo_mensaje_en, c.ultimo_mensaje_dir,
  c.ultimo_mensaje_txt, left(c.resumen, 140) AS resumen, c.carpeta_confirmada, c.origen, (c.datos->>'pendiente_responder')::boolean AS pendiente`;

r.get('/carpetas/:id/contactos', async (req, res) => {
  const sin = req.params.id === 'sin';
  const filas = await db.q(`SELECT ${CAMPOS_LISTA} FROM contactos c
    WHERE c.empresa_id = $1 AND NOT c.archivado AND ${sin ? 'c.carpeta_id IS NULL AND c.mensajes_total > 0' : 'c.carpeta_id = $2'}
    ORDER BY c.ultimo_mensaje_en DESC NULLS LAST LIMIT 300`, sin ? [req.eid] : [req.eid, id(req.params.id)]);
  const carpeta = sin ? { id: 'sin', nombre: 'Sin carpeta', emoji: '📥', color: '#64748b' }
    : await db.uno(`SELECT id, nombre, emoji, color, descripcion FROM carpetas WHERE id = $1 AND empresa_id = $2`, [id(req.params.id), req.eid]);
  if (!carpeta) return res.status(404).json({ error: 'Carpeta no encontrada' });
  res.json({ carpeta, contactos: filas.rows });
});

r.get('/revisar', async (req, res) => {
  const filas = await db.q(`SELECT ${CAMPOS_LISTA}, ca.id AS carpeta_id, ca.nombre AS carpeta, ca.emoji, ca.color
    FROM contactos c JOIN carpetas ca ON ca.id = c.carpeta_id
    WHERE c.empresa_id = $1 AND NOT c.carpeta_confirmada AND c.ia_estado = 'listo' AND NOT c.archivado
    ORDER BY c.ultimo_mensaje_en DESC NULLS LAST LIMIT 30`, [req.eid]);
  res.json({ contactos: filas.rows });
});

r.get('/buscar', async (req, res) => {
  const texto = String(req.query.q || '').trim();
  if (texto.length < 2) return res.json({ contactos: [] });
  const patron = `%${texto.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[%_]/g, '')}%`;
  const digitos = s.soloDigitos(texto);
  const filas = await db.q(`SELECT ${CAMPOS_LISTA}, ca.nombre AS carpeta, ca.emoji
    FROM contactos c LEFT JOIN carpetas ca ON ca.id = c.carpeta_id
    WHERE c.empresa_id = $1 AND (
      f_norm(coalesce(c.nombre,'') || ' ' || coalesce(c.nombre_agenda,'') || ' ' || coalesce(c.nombre_perfil,'') || ' ' ||
             coalesce(c.empresa_cliente,'') || ' ' || coalesce(c.notas,'') || ' ' || coalesce(c.resumen,'')) LIKE $2
      OR ($3 <> '' AND length($3) >= 4 AND c.wa_id LIKE '%' || $3 || '%')
      OR EXISTS (SELECT 1 FROM mensajes m WHERE m.contacto_id = c.id AND f_norm(m.texto) LIKE $2))
    ORDER BY c.ultimo_mensaje_en DESC NULLS LAST LIMIT 40`, [req.eid, patron, digitos]);
  res.json({ contactos: filas.rows });
});

// ------------------------------------------------------------------ ficha
r.get('/contactos/:id', async (req, res) => {
  const c = await contactoDe(req, req.params.id);
  if (!c) return res.status(404).json({ error: 'No encontrado' });
  const [carpeta, sugerida, seg, msgs] = await Promise.all([
    c.carpeta_id ? db.uno(`SELECT id, nombre, emoji, color FROM carpetas WHERE id = $1`, [c.carpeta_id]) : null,
    c.carpeta_sugerida_id ? db.uno(`SELECT id, nombre, emoji, color FROM carpetas WHERE id = $1`, [c.carpeta_sugerida_id]) : null,
    db.q(`SELECT id, fecha, nota, origen FROM seguimientos WHERE contacto_id = $1 AND NOT hecho ORDER BY fecha`, [c.id]),
    db.q(`SELECT * FROM (SELECT id, direccion, via, tipo, texto, (media->>'id') IS NOT NULL AS tiene_media, enviado_en
          FROM mensajes WHERE contacto_id = $1 ORDER BY enviado_en DESC LIMIT 40) x ORDER BY enviado_en`, [c.id]),
  ]);
  delete c.campos_manuales;
  res.json({ contacto: c, carpeta, sugerida, seguimientos: seg.rows, mensajes: msgs.rows, hay_mas: c.mensajes_total > msgs.rows.length });
});

r.get('/contactos/:id/mensajes', async (req, res) => {
  const c = await contactoDe(req, req.params.id);
  if (!c) return res.status(404).json({ error: 'No encontrado' });
  const antes = req.query.antes ? new Date(String(req.query.antes)) : new Date();
  const msgs = await db.q(`SELECT * FROM (SELECT id, direccion, via, tipo, texto, (media->>'id') IS NOT NULL AS tiene_media, enviado_en
    FROM mensajes WHERE contacto_id = $1 AND enviado_en < $2 ORDER BY enviado_en DESC LIMIT 60) x ORDER BY enviado_en`, [c.id, antes]);
  res.json({ mensajes: msgs.rows });
});

const EDITABLES = ['nombre', 'empresa_cliente', 'direccion', 'email', 'notas', 'tipo'];
r.patch('/contactos/:id', async (req, res) => {
  const c = await contactoDe(req, req.params.id);
  if (!c) return res.status(404).json({ error: 'No encontrado' });
  const b = req.body || {};
  const campos = EDITABLES.filter((k) => k in b);
  const sets = campos.map((k, i) => `${k} = $${i + 3}`);
  const vals = campos.map((k) => (b[k] == null ? null : String(b[k]).slice(0, 2000)));
  if ('archivado' in b) { sets.push(`archivado = $${vals.length + 3}`); vals.push(!!b.archivado); }
  if (!sets.length) return res.json({ ok: true });
  await db.q(`UPDATE contactos SET ${sets.join(', ')}, campos_manuales = ARRAY(SELECT DISTINCT unnest(campos_manuales || $2::text[])),
              actualizado_en = now() WHERE id = $1`, [c.id, campos, ...vals]);
  res.json({ ok: true });
});

r.post('/contactos/:id/carpeta', async (req, res) => {
  const c = await contactoDe(req, req.params.id);
  if (!c) return res.status(404).json({ error: 'No encontrado' });
  const cid = req.body && req.body.carpeta_id != null ? id(req.body.carpeta_id) : null;
  if (cid !== null && !(await db.uno(`SELECT 1 FROM carpetas WHERE id = $1 AND empresa_id = $2`, [cid, req.eid]))) {
    return res.status(400).json({ error: 'Carpeta inválida' });
  }
  await db.q(`UPDATE contactos SET carpeta_id = $2, carpeta_confirmada = true, carpeta_sugerida_id = NULL, actualizado_en = now() WHERE id = $1`, [c.id, cid]);
  res.json({ ok: true });
});

r.post('/contactos/:id/confirmar', async (req, res) => {
  const c = await contactoDe(req, req.params.id);
  if (!c) return res.status(404).json({ error: 'No encontrado' });
  await db.q(`UPDATE contactos SET carpeta_id = COALESCE(carpeta_sugerida_id, carpeta_id), carpeta_sugerida_id = NULL,
              carpeta_confirmada = true, actualizado_en = now() WHERE id = $1`, [c.id]);
  res.json({ ok: true });
});

r.post('/contactos/:id/analizar', async (req, res) => {
  const c = await contactoDe(req, req.params.id);
  if (!c) return res.status(404).json({ error: 'No encontrado' });
  await encolar('analizar_contacto', req.eid, { contacto_id: c.id, forzar: true }, { clave: `analizar:${c.id}`, reprogramar: true });
  res.json({ ok: true });
});

r.post('/contactos', async (req, res) => {
  const waId = s.soloDigitos(req.body && req.body.telefono);
  const conPais = waId.length === 9 && waId.startsWith('9') ? `51${waId}` : waId;  // celulares de Perú sin código
  if (conPais.length < 10) return res.status(400).json({ error: 'Número inválido (incluye el código de país)' });
  const ct = await db.tx((cl) => upsertContacto(cl, req.eid, conPais, { origen: 'manual' }));
  const b = req.body || {};
  if (b.nombre || b.carpeta_id) {
    await db.q(`UPDATE contactos SET nombre = COALESCE($2, nombre), campos_manuales = CASE WHEN $2 IS NULL THEN campos_manuales ELSE array_append(campos_manuales, 'nombre') END,
                carpeta_id = COALESCE((SELECT id FROM carpetas WHERE id = $3 AND empresa_id = $4), carpeta_id),
                carpeta_confirmada = ($3 IS NOT NULL) WHERE id = $1`, [ct.id, b.nombre || null, b.carpeta_id ? id(b.carpeta_id) : null, req.eid]);
  }
  res.json({ ok: true, id: ct.id });
});

// Importar un chat exportado (.txt o .zip) a este contacto
r.post('/contactos/:id/importar', express.raw({ type: '*/*', limit: '60mb' }), async (req, res) => {
  const c = await contactoDe(req, req.params.id);
  if (!c) return res.status(404).json({ error: 'No encontrado' });
  let msgs;
  try {
    msgs = imp.parsearChat(imp.textoDesdeArchivo(req.body, String(req.query.archivo || '')));
  } catch (e) { return res.status(400).json({ error: e.message }); }
  if (!msgs.length) return res.status(400).json({ error: 'No encontré mensajes en el archivo' });
  const { participantes, cliente } = imp.identificarCliente(msgs, [c.nombre, c.nombre_agenda, c.nombre_perfil, c.wa_id, c.wa_id.slice(-9)].filter(Boolean),
    req.query.yo ? String(req.query.yo) : null);
  if (participantes.length > 2) return res.status(400).json({ error: 'Parece un chat de grupo; solo se importan chats individuales.' });
  if (!cliente) return res.json({ necesita_elegir: true, participantes });
  let nuevos = 0;
  await db.tx(async (cl) => {
    for (const m of imp.aMensajes(msgs, c.id, cliente)) if (await guardarMensaje(cl, req.eid, c.id, m)) nuevos++;
  });
  if (nuevos) await encolar('analizar_contacto', req.eid, { contacto_id: c.id, forzar: true }, { clave: `analizar:${c.id}`, reprogramar: true, enSegundos: 5 });
  res.json({ ok: true, importados: nuevos, total: msgs.length });
});

r.get('/media/:mensajeId', async (req, res) => {
  const m = await db.uno(`SELECT m.media FROM mensajes m WHERE m.id = $1 AND m.empresa_id = $2`, [id(req.params.mensajeId), req.eid]);
  const cuenta = await db.uno(`SELECT token_cifrado FROM cuentas_whatsapp WHERE empresa_id = $1 ORDER BY id LIMIT 1`, [req.eid]);
  if (!m || !m.media || !m.media.id || !cuenta) return res.status(404).end();
  try {
    const f = await g.descargarMedia(m.media.id, s.descifrar(cuenta.token_cifrado));
    res.set('Content-Type', f.tipo).set('Cache-Control', 'private, max-age=86400').send(f.datos);
  } catch {
    res.status(410).json({ error: 'El archivo ya no está disponible en WhatsApp' });
  }
});

// ------------------------------------------------------------------ seguimientos
r.get('/seguimientos', async (req, res) => {
  const filas = await db.q(`SELECT sg.id, sg.fecha, sg.nota, sg.origen, c.id AS contacto_id, ${MOSTRAR} AS mostrar
    FROM seguimientos sg JOIN contactos c ON c.id = sg.contacto_id WHERE sg.empresa_id = $1 AND NOT sg.hecho ORDER BY sg.fecha LIMIT 200`, [req.eid]);
  res.json({ seguimientos: filas.rows });
});

r.post('/seguimientos', async (req, res) => {
  const b = req.body || {};
  const c = await contactoDe(req, b.contacto_id);
  if (!c || !/^\d{4}-\d{2}-\d{2}$/.test(String(b.fecha || '')) || !String(b.nota || '').trim()) return res.status(400).json({ error: 'Faltan datos' });
  const f = await db.uno(`INSERT INTO seguimientos (empresa_id, contacto_id, fecha, nota) VALUES ($1,$2,$3,$4) RETURNING id`,
    [req.eid, c.id, b.fecha, String(b.nota).slice(0, 500)]);
  res.json({ ok: true, id: f.id });
});

r.patch('/seguimientos/:id', async (req, res) => {
  const b = req.body || {};
  await db.q(`UPDATE seguimientos SET hecho = COALESCE($3, hecho), fecha = COALESCE($4::date, fecha) WHERE id = $1 AND empresa_id = $2`,
    [id(req.params.id), req.eid, typeof b.hecho === 'boolean' ? b.hecho : null, /^\d{4}-\d{2}-\d{2}$/.test(String(b.fecha || '')) ? b.fecha : null]);
  res.json({ ok: true });
});

// ------------------------------------------------------------------ carpetas
r.get('/carpetas', async (req, res) => {
  res.json({ carpetas: (await db.q(`SELECT id, nombre, emoji, color, descripcion, orden FROM carpetas WHERE empresa_id = $1 ORDER BY orden, id`, [req.eid])).rows });
});

r.post('/carpetas', async (req, res) => {
  const b = req.body || {};
  if (!String(b.nombre || '').trim()) return res.status(400).json({ error: 'Ponle un nombre' });
  const f = await db.uno(`INSERT INTO carpetas (empresa_id, nombre, emoji, color, descripcion, orden)
    VALUES ($1,$2,$3,$4,$5,(SELECT COALESCE(max(orden),0)+1 FROM carpetas WHERE empresa_id = $1)) ON CONFLICT DO NOTHING RETURNING id`,
  [req.eid, String(b.nombre).trim().slice(0, 40), b.emoji || '📁', b.color || '#64748b', b.descripcion || null]);
  if (!f) return res.status(409).json({ error: 'Ya existe una carpeta con ese nombre' });
  res.json({ ok: true, id: f.id });
});

r.patch('/carpetas/:id', async (req, res) => {
  const b = req.body || {};
  await db.q(`UPDATE carpetas SET nombre = COALESCE($3, nombre), emoji = COALESCE($4, emoji), color = COALESCE($5, color),
              descripcion = COALESCE($6, descripcion), orden = COALESCE($7, orden) WHERE id = $1 AND empresa_id = $2`,
  [id(req.params.id), req.eid, b.nombre ? String(b.nombre).slice(0, 40) : null, b.emoji || null, b.color || null, b.descripcion ?? null,
    Number.isInteger(b.orden) ? b.orden : null]);
  res.json({ ok: true });
});

r.delete('/carpetas/:id', async (req, res) => {
  await db.q(`DELETE FROM carpetas WHERE id = $1 AND empresa_id = $2`, [id(req.params.id), req.eid]);
  res.json({ ok: true });
});

// ------------------------------------------------------------------ cuenta y empresa
r.get('/conectar', async (req, res) => {
  if (req.usuario.rol !== 'dueno') return res.status(403).json({ error: 'Solo el dueño' });
  res.json({ enlace: crearInvitacion(req.eid, 1) });
});

r.patch('/empresa', async (req, res) => {
  if (req.usuario.rol !== 'dueno') return res.status(403).json({ error: 'Solo el dueño' });
  const b = req.body || {};
  await db.q(`UPDATE empresas SET descripcion = COALESCE($2, descripcion) WHERE id = $1`, [req.eid, b.descripcion ?? null]);
  res.json({ ok: true });
});

module.exports = r;
