// Panel del administrador (Leonardo): dar de alta empresas, generar el enlace para conectar WhatsApp,
// cambiar PIN, crear la demo y revisar que todo esté configurado. Protegido con ADMIN_TOKEN.
const crypto = require('crypto');
const express = require('express');
const config = require('./config');
const db = require('./db');
const { RUBROS } = require('./plantillas');
const { crearEmpresa } = require('./empresas');
const { crearInvitacion, registrarCuenta } = require('./whatsapp/onboarding');
const { hashPin, soloDigitos } = require('./seguridad');

const r = express.Router();

const sha = (t) => crypto.createHash('sha256').update(String(t)).digest();
// Clave del panel: ADMIN_TOKEN (variable) > la que se cambió desde el panel > la inicial (solo su huella está en el código)
function tokenValido(dado) {
  if (!dado || String(dado).length < 12) return false;
  if (config.adminToken) return crypto.timingSafeEqual(sha(dado), sha(config.adminToken));
  const huella = config.adminHash || require('./admin-inicial');
  return crypto.timingSafeEqual(sha(dado), Buffer.from(huella, 'hex'));
}

r.use((req, res, next) => {
  const dado = (req.get('authorization') || '').replace(/^Bearer\s+/i, '') || req.get('x-admin-token');
  if (!tokenValido(dado)) return res.status(401).json({ error: 'Clave de administrador incorrecta' });
  next();
});

r.get('/estado', async (req, res) => {
  const empresas = (await db.q(`
    SELECT e.id, e.nombre, e.slug, e.rubro, e.activa, e.creado_en,
      (SELECT string_agg(u.telefono, ', ') FROM usuarios u WHERE u.empresa_id = e.id AND u.rol = 'dueno') AS dueno,
      (SELECT count(*) FROM contactos c WHERE c.empresa_id = e.id) AS contactos,
      (SELECT json_agg(json_build_object('telefono', cw.telefono, 'nombre', cw.nombre_visible, 'estado', cw.estado,
          'coexistencia', cw.coexistencia, 'historial', cw.historial_sync, 'progreso', cw.historial_progreso))
         FROM cuentas_whatsapp cw WHERE cw.empresa_id = e.id) AS whatsapp
    FROM empresas e ORDER BY e.id DESC`)).rows;
  const cola = (await db.q(`SELECT estado, count(*)::int AS n FROM cola GROUP BY estado`)).rows;
  const ultimoWebhook = await db.uno(`SELECT max(recibido_en) AS t FROM webhooks`).catch(() => null);
  res.json({
    baseUrl: config.baseUrl,
    webhookUrl: `${config.baseUrl}/webhooks/whatsapp`,
    meta: { appId: config.meta.appId, configId: config.meta.configId, appSecret: !!config.meta.appSecret, verifyToken: config.meta.verifyToken,
      desdeEntorno: !!(process.env.META_APP_ID || process.env.META_APP_SECRET) },
    claveInicial: !config.adminToken && !config.adminHash,
    ia: config.ia.apiKey ? 'OpenAI' : (config.ia.gatewayKey || config.enVercel ? `Vercel AI Gateway (${config.ia.modeloGateway})` : 'sin configurar'),
    rubros: Object.fromEntries(Object.entries(RUBROS).map(([k, v]) => [k, v.etiqueta])),
    empresas, cola, ultimoWebhook: ultimoWebhook && ultimoWebhook.t,
  });
});

// Conexión con Meta: se guarda en la base (el App Secret cifrado)
r.post('/meta', async (req, res) => {
  const b = req.body || {};
  const limpio = (v) => (v == null ? null : String(v).trim());
  const appId = limpio(b.appId), configId = limpio(b.configId), appSecret = limpio(b.appSecret);
  if (appId != null && appId && !/^\d{5,20}$/.test(appId)) return res.status(400).json({ error: 'El App ID son solo números' });
  if (configId != null && configId && !/^\d{5,20}$/.test(configId)) return res.status(400).json({ error: 'El Configuration ID son solo números' });
  if (appSecret && !/^[a-f0-9]{32}$/i.test(appSecret)) return res.status(400).json({ error: 'El App Secret son 32 caracteres (0-9, a-f)' });
  await require('./ajustes').guardar({ meta_app_id: appId, meta_config_id: configId, meta_app_secret: appSecret || null });
  res.json({ ok: true });
});

// IA: clave de OpenAI opcional (si no hay, en Vercel se usa AI Gateway). Vacía = quitarla.
r.post('/ia', async (req, res) => {
  const k = String((req.body && req.body.openaiKey) || '').trim();
  if (k && !/^sk-[A-Za-z0-9_-]{20,}$/.test(k)) return res.status(400).json({ error: 'La clave de OpenAI empieza con sk-' });
  if (process.env.OPENAI_API_KEY) return res.status(400).json({ error: 'La clave está fijada con la variable OPENAI_API_KEY' });
  await require('./ajustes').guardar({ openai_api_key: k });
  res.json({ ok: true });
});

r.post('/clave', async (req, res) => {
  const nueva = String((req.body && req.body.nueva) || '');
  if (config.adminToken) return res.status(400).json({ error: 'La clave está fijada con la variable ADMIN_TOKEN' });
  if (nueva.length < 12) return res.status(400).json({ error: 'Usa al menos 12 caracteres' });
  await require('./ajustes').guardar({ admin_hash: sha(nueva).toString('hex') });
  res.json({ ok: true });
});

r.post('/empresas', async (req, res) => {
  const b = req.body || {};
  try {
    const e = await crearEmpresa({ nombre: b.nombre, rubro: b.rubro, descripcion: b.descripcion || null,
      dueno: b.dueno, telefono: b.telefono, pin: b.pin });
    res.json({ empresa: e, invitacion: crearInvitacion(e.id, 7), widget: `<script src="${config.baseUrl}/w/${e.slug}.js" async></script>` });
  } catch (err) {
    res.status(400).json({ error: /usuarios_telefono/.test(err.message) ? 'Ese teléfono ya es usuario de otra empresa' : err.message });
  }
});

const empresa = (id) => db.uno(`SELECT * FROM empresas WHERE id = $1`, [Number(id) || -1]);

r.post('/empresas/:id/invitacion', async (req, res) => {
  const e = await empresa(req.params.id);
  if (!e) return res.status(404).json({ error: 'No existe' });
  res.json({ invitacion: crearInvitacion(e.id, Math.min(30, Number(req.body && req.body.dias) || 7)) });
});

r.post('/empresas/:id/pin', async (req, res) => {
  const e = await empresa(req.params.id);
  const pin = String((req.body && req.body.pin) || '');
  if (!e || !/^\d{4,8}$/.test(pin)) return res.status(400).json({ error: 'PIN de 4 a 8 dígitos' });
  const tel = soloDigitos(req.body.telefono || '');
  const q = tel
    ? await db.q(`UPDATE usuarios SET pin_hash = $1 WHERE empresa_id = $2 AND telefono = $3`, [hashPin(pin), e.id, tel])
    : await db.q(`UPDATE usuarios SET pin_hash = $1 WHERE empresa_id = $2 AND rol = 'dueno'`, [hashPin(pin), e.id]);
  res.json({ ok: q.rowCount > 0 });
});

r.post('/empresas/:id/activa', async (req, res) => {
  const q = await db.q(`UPDATE empresas SET activa = $2 WHERE id = $1`, [Number(req.params.id) || -1, !!(req.body && req.body.activa)]);
  res.json({ ok: q.rowCount > 0 });
});

// Conectar un número de la Cloud API a mano (pruebas, o un número que ya está en la API)
r.post('/empresas/:id/conectar', async (req, res) => {
  const e = await empresa(req.params.id);
  const b = req.body || {};
  if (!e || !b.phoneNumberId || !b.token) return res.status(400).json({ error: 'Faltan phoneNumberId y token' });
  try {
    const c = await registrarCuenta(e.id, { wabaId: b.wabaId || null, phoneNumberId: String(b.phoneNumberId), token: String(b.token) });
    res.json({ ok: true, telefono: c.telefono, coexistencia: c.coexistencia });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

r.post('/demo', async (req, res) => {
  const { crearDemo } = require('./demo');
  res.json(await crearDemo());
});

r.post('/probar-ia', async (req, res) => {
  const { llamarModelo, proveedorIA } = require('./ia/analizar');
  const t = Date.now();
  try {
    const out = await llamarModelo([{ role: 'user', content: 'Responde ok=true y eco con la palabra "listo".' }], {
      type: 'object', additionalProperties: false, required: ['ok', 'eco'],
      properties: { ok: { type: 'boolean' }, eco: { type: 'string' } } });
    const p = await proveedorIA(); // después de la llamada: refleja el modelo que realmente se usó
    res.json({ ok: true, proveedor: p.nombre, modelo: p.modelo, respuesta: out, ms: Date.now() - t });
  } catch (err) {
    res.status(502).json({ ok: false, error: err.message });
  }
});

module.exports = r;
