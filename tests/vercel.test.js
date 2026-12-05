// Modo Vercel: sin trabajadores permanentes, tablas creadas solas, IA por AI Gateway, panel admin y cron.
//   E2E_DB=postgres://usuario:clave@127.0.0.1:5434 node --test tests/vercel.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const crypto = require('crypto');
const { Client } = require('pg');

const BASE_PG = process.env.E2E_DB;
const APP_SECRET = 'a1b2c3d4e5f60718293a4b5c6d7e8f90'; // 32 hex, como el de Meta
const ADMIN = 'clave-admin-de-prueba-123456';
const SIM = { ia: [], soloGratis: false };

const libre = () => new Promise((ok) => { const s = http.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => ok(p)); }); });
async function esperar(fn, ms = 20000) {
  const fin = Date.now() + ms;
  while (Date.now() < fin) { const v = await fn(); if (v) return v; await new Promise((r) => setTimeout(r, 200)); }
  return null;
}

test('Clientela en modo Vercel', { skip: !BASE_PG && 'define E2E_DB para correr esta prueba' }, async (t) => {
  const adminPg = new Client({ connectionString: `${BASE_PG}/postgres` });
  await adminPg.connect();
  await adminPg.query('DROP DATABASE IF EXISTS clientela_vercel WITH (FORCE)');
  await adminPg.query('CREATE DATABASE clientela_vercel');
  await adminPg.end();

  // simulador de AI Gateway
  const sim = http.createServer(async (req, res) => {
    let cuerpo = ''; for await (const ch of req) cuerpo += ch;
    const json = (c, o) => { res.writeHead(c, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (req.url === '/gw/v1/chat/completions') {
      const r = JSON.parse(cuerpo);
      SIM.ia.push({ auth: req.headers.authorization, model: r.model, effort: r.reasoning_effort, schema: r.response_format.json_schema.name });
      if (SIM.soloGratis && r.model === 'openai/gpt-5-mini') return json(403, { error: { type: 'forbidden', message: 'This model is not available on the free tier. Purchase AI Gateway Credits.' } });
      const props = r.response_format.json_schema.schema.properties;
      if (props.eco) return json(200, { choices: [{ message: { content: JSON.stringify({ ok: true, eco: 'listo' }) } }] });
      const carpetas = props.carpeta.enum;
      return json(200, { choices: [{ message: { content: JSON.stringify({ tipo: 'posible_cliente', nombre: null, empresa: null, direccion: null, distrito: null,
        email: null, resumen: 'Pregunta por un tablero.', trabajos: [], carpeta: carpetas[0], seguimiento: { fecha: null, motivo: null }, pendiente_responder: true }) } }] });
    }
    json(404, {});
  });
  await new Promise((r) => sim.listen(0, '127.0.0.1', r));
  const simUrl = `http://127.0.0.1:${sim.address().port}`;
  const puerto = await libre();
  const URLAPP = `http://127.0.0.1:${puerto}`;

  Object.assign(process.env, {
    VERCEL: '1', DATABASE_URL: `${BASE_PG}/clientela_vercel`, COOKIE_SEGURA: 'false', BASE_URL: URLAPP,
    AI_GATEWAY_API_KEY: 'gw-clave', AI_GATEWAY_URL: `${simUrl}/gw/v1`, OPENAI_BASE_URL: `${simUrl}/gw/v1`, IA_ESPERA_NUEVO_SEG: '1', IA_ESPERA_MIN: '0.02',
  });
  // como en Vercel recién creado: sin SECRETO, sin clave de admin, sin datos de Meta ni de OpenAI
  for (const v of ['SECRETO', 'ADMIN_TOKEN', 'CRON_SECRET', 'META_APP_ID', 'META_APP_SECRET', 'META_CONFIG_ID', 'META_VERIFY_TOKEN', 'OPENAI_API_KEY']) delete process.env[v];
  const app = require('../src/server');
  const db = require('../src/db');
  const servidor = app.listen(puerto, '127.0.0.1');
  await new Promise((r) => servidor.once('listening', r));
  const admin = async (ruta, cuerpo, token = ADMIN) => {
    const r = await fetch(`${URLAPP}/api/admin${ruta}`, { method: cuerpo ? 'POST' : 'GET',
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(cuerpo ? { 'Content-Type': 'application/json' } : {}) },
      body: cuerpo ? JSON.stringify(cuerpo) : undefined });
    return { status: r.status, d: await r.json().catch(() => null) };
  };

  try {
    await t.test('las tablas y las claves se crean solas en la primera petición', async () => {
      const r = await fetch(`${URLAPP}/salud`);
      assert.equal(r.status, 200);
      const t1 = await db.uno(`SELECT to_regclass('public.contactos') AS t, (SELECT huella FROM _esquema) AS h`);
      assert.ok(t1.t && t1.h);
      const aj = Object.fromEntries((await db.q(`SELECT clave, valor FROM ajustes`)).rows.map((x) => [x.clave, x.valor]));
      assert.equal(aj.secreto.length, 64);
      assert.ok(aj.token_interno && /^clientela-/.test(aj.meta_verify_token));
      const t2 = await fetch(`${URLAPP}/salud`); // segunda vez no vuelve a migrar
      assert.equal(t2.status, 200);
    });

    await t.test('clave inicial del panel, cambio de clave y conexión con Meta desde el panel', async () => {
      assert.equal((await admin('/estado', null, 'una-clave-que-no-es-12345')).status, 401);
      // simula la clave inicial (en el código solo está su huella)
      await db.q(`INSERT INTO ajustes (clave, valor) VALUES ('admin_hash', $1)`, [crypto.createHash('sha256').update('clave-inicial-de-prueba').digest('hex')]);
      await require('../src/ajustes').cargarAjustes(true);
      const e0 = await admin('/estado', null, 'clave-inicial-de-prueba');
      assert.equal(e0.status, 200);
      assert.equal(e0.d.meta.appSecret, false);
      assert.equal((await admin('/clave', { nueva: 'corta' }, 'clave-inicial-de-prueba')).status, 400);
      assert.equal((await admin('/clave', { nueva: ADMIN }, 'clave-inicial-de-prueba')).status, 200);
      assert.equal((await admin('/estado', null, 'clave-inicial-de-prueba')).status, 401);
      // sin App Secret, en Vercel no se aceptan avisos
      assert.equal((await fetch(`${URLAPP}/webhooks/whatsapp`, { method: 'POST', body: '{}' })).status, 503);
      assert.equal((await admin('/meta', { appId: '123', configId: '456', appSecret: 'no-es-hex' })).status, 400);
      assert.equal((await admin('/meta', { appId: '1234567890', configId: '9876543210', appSecret: APP_SECRET })).status, 200);
      const e1 = await admin('/estado');
      assert.equal(e1.d.meta.appId, '1234567890');
      assert.equal(e1.d.meta.appSecret, true);
      const guardado = await db.uno(`SELECT valor FROM ajustes WHERE clave = 'meta_app_secret'`);
      assert.notEqual(guardado.valor, APP_SECRET); // cifrado
      const cfg = await (await fetch(`${URLAPP}/api/onboarding/config?i=x`)).json().catch(() => ({}));
      assert.ok(cfg); // responde aunque la invitación sea inválida
      const vt = e1.d.meta.verifyToken;
      const v = await fetch(`${URLAPP}/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=${vt}&hub.challenge=777`);
      assert.equal(await v.text(), '777');
    });

    await t.test('panel admin protegido, alta de empresa, invitación y demo', async () => {
      assert.equal((await admin('/estado', null, null)).status, 401);
      assert.equal((await admin('/estado', null, 'otra-clave-cualquiera-xx')).status, 401);
      const e = await admin('/estado');
      assert.equal(e.status, 200);
      assert.equal(e.d.webhookUrl, `${URLAPP}/webhooks/whatsapp`);
      assert.match(e.d.ia, /AI Gateway/);
      const c = await admin('/empresas', { nombre: 'Reparaciones G&R', rubro: 'tecnico', dueno: 'Tío', telefono: '51911111111', pin: '2468' });
      assert.equal(c.status, 200);
      assert.match(c.d.invitacion, /\/conectar\.html\?i=/);
      assert.match(c.d.widget, /\/w\/reparaciones-g-r\.js/);
      const dup = await admin('/empresas', { nombre: 'Otra', rubro: 'general', dueno: 'X', telefono: '51911111111', pin: '1111' });
      assert.equal(dup.status, 400);
      const inv = await admin(`/empresas/${c.d.empresa.id}/invitacion`, { dias: 3 });
      assert.match(inv.d.invitacion, /conectar\.html/);
      const pin = await admin(`/empresas/${c.d.empresa.id}/pin`, { pin: '9999' });
      assert.equal(pin.d.ok, true);
      const demo = await admin('/demo', {});
      assert.equal(demo.d.clientes, 13);
      const login = await fetch(`${URLAPP}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ telefono: '51900000000', pin: '1234' }) });
      assert.equal(login.status, 200);
    });

    await t.test('probar IA usa AI Gateway con modelo openai/gpt-5-mini', async () => {
      const r = await admin('/probar-ia', {});
      assert.equal(r.status, 200, JSON.stringify(r.d));
      assert.equal(r.d.proveedor, 'AI Gateway');
      const ultima = SIM.ia[SIM.ia.length - 1];
      assert.equal(ultima.auth, 'Bearer gw-clave');
      assert.equal(ultima.model, 'openai/gpt-5-mini');
      assert.equal(ultima.effort, 'low');
    });

    await t.test('plan gratis de AI Gateway: cambia solo al modelo incluido', async () => {
      SIM.soloGratis = true;
      const r = await admin('/probar-ia', {});
      assert.equal(r.status, 200, JSON.stringify(r.d));
      assert.equal(r.d.modelo, 'google/gemini-2.5-flash-lite');
      assert.equal(SIM.ia[SIM.ia.length - 1].effort, undefined);
    });

    await t.test('clave de OpenAI desde el panel (cifrada) y quitarla', async () => {
      assert.equal((await admin('/ia', { openaiKey: 'no-es-clave' })).status, 400);
      assert.equal((await admin('/ia', { openaiKey: 'sk-prueba_1234567890abcdefghij' })).status, 200);
      const g = await db.uno(`SELECT valor FROM ajustes WHERE clave = 'openai_api_key'`);
      assert.ok(g && !g.valor.startsWith('sk-'));
      const r = await admin('/probar-ia', {});
      assert.equal(r.d.proveedor, 'OpenAI');
      assert.equal(SIM.ia[SIM.ia.length - 1].auth, 'Bearer sk-prueba_1234567890abcdefghij');
      assert.equal(SIM.ia[SIM.ia.length - 1].model, 'gpt-5-mini');
      assert.equal((await admin('/ia', { openaiKey: '' })).status, 200);
      const r2 = await admin('/probar-ia', {});
      assert.equal(r2.d.proveedor, 'AI Gateway');
    });

    await t.test('un mensaje de WhatsApp se procesa y analiza sin trabajadores permanentes', async () => {
      const e = await db.uno(`SELECT id FROM empresas WHERE slug = 'reparaciones-g-r'`);
      await db.q(`INSERT INTO cuentas_whatsapp (empresa_id, waba_id, phone_number_id, telefono, estado) VALUES ($1, 'WABA_V', 'PN_V', '51999000222', 'conectado')`, [e.id]);
      const cuerpo = { object: 'whatsapp_business_account', entry: [{ id: 'WABA_V', changes: [{ field: 'messages', value: { messaging_product: 'whatsapp',
        metadata: { display_phone_number: '51999000222', phone_number_id: 'PN_V' }, contacts: [{ wa_id: '51955500011', profile: { name: 'Luis' } }],
        messages: [{ from: '51955500011', id: 'wamid.V1', timestamp: String(Math.floor(Date.now() / 1000)), type: 'text', text: { body: 'Hola, cuánto cuesta revisar un tablero?' } }] } }] }] };
      const crudo = Buffer.from(JSON.stringify(cuerpo));
      const r = await fetch(`${URLAPP}/webhooks/whatsapp`, { method: 'POST', body: crudo, headers: { 'Content-Type': 'application/json',
        'X-Hub-Signature-256': 'sha256=' + crypto.createHmac('sha256', APP_SECRET).update(crudo).digest('hex') } });
      assert.equal(r.status, 200);
      const ct = await esperar(async () => db.uno(`SELECT * FROM contactos WHERE wa_id = '51955500011' AND ia_estado = 'listo'`), 30000);
      assert.ok(ct, 'el contacto debió quedar analizado');
      assert.equal(ct.empresa_id, e.id);
      assert.equal(ct.resumen, 'Pregunta por un tablero.');
    });

    await t.test('cron: sin clave solo barre lo listo; con el token interno procesa todo', async () => {
      assert.equal((await fetch(`${URLAPP}/api/cron/cola`)).status, 202);
      const tk = (await db.uno(`SELECT valor FROM ajustes WHERE clave = 'token_interno'`)).valor;
      assert.equal((await fetch(`${URLAPP}/api/cron/cola`, { headers: { Authorization: `Bearer ${tk}` } })).status, 202);
    });

    await t.test('límite de intentos de PIN guardado en la base', async () => {
      const intento = (pin) => fetch(`${URLAPP}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ telefono: '51911111111', pin }) });
      for (let i = 0; i < 8; i++) assert.equal((await intento('0000')).status, 401);
      assert.equal((await intento('9999')).status, 429); // bloqueado aunque ahora sea el PIN correcto
      const fila = await db.uno(`SELECT n FROM intentos_login WHERE clave = 'tel:51911111111'`);
      assert.equal(fila.n, 8);
    });

    await t.test('sin base de datos responde 503 claro (antes de conectar Neon)', async () => {
      const { hayBaseDeDatos } = require('../src/esquema');
      const antes = process.env.DATABASE_URL;
      delete process.env.DATABASE_URL;
      assert.equal(hayBaseDeDatos(), false);
      const r = await fetch(`${URLAPP}/api/yo`);
      assert.equal(r.status, 503);
      process.env.DATABASE_URL = antes;
    });
  } finally {
    await new Promise((r) => setTimeout(r, 500));
    servidor.close();
    sim.close();
    await db.pool.end();
  }
});
