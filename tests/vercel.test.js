// Modo Vercel: sin trabajadores permanentes, tablas creadas solas, IA por AI Gateway, panel admin y cron.
//   E2E_DB=postgres://usuario:clave@127.0.0.1:5434 node --test tests/vercel.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const crypto = require('crypto');
const { Client } = require('pg');

const BASE_PG = process.env.E2E_DB;
const APP_SECRET = 'secreto_app_meta_vercel';
const ADMIN = 'clave-admin-de-prueba-123456';
const CRON = 'cron-secreto-de-prueba';
const SIM = { ia: [] };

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
    VERCEL: '1', DATABASE_URL: `${BASE_PG}/clientela_vercel`, SECRETO: 'secreto_de_prueba_muy_largo_0987654321', COOKIE_SEGURA: 'false',
    META_APP_SECRET: APP_SECRET, META_VERIFY_TOKEN: 'verifica', BASE_URL: URLAPP, ADMIN_TOKEN: ADMIN, CRON_SECRET: CRON,
    AI_GATEWAY_API_KEY: 'gw-clave', AI_GATEWAY_URL: `${simUrl}/gw/v1`, IA_ESPERA_NUEVO_SEG: '1', IA_ESPERA_MIN: '0.02',
  });
  delete process.env.OPENAI_API_KEY;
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
    await t.test('las tablas se crean solas en la primera petición', async () => {
      const r = await fetch(`${URLAPP}/salud`);
      assert.equal(r.status, 200);
      const t1 = await db.uno(`SELECT to_regclass('public.contactos') AS t, (SELECT huella FROM _esquema) AS h`);
      assert.ok(t1.t && t1.h);
      const t2 = await fetch(`${URLAPP}/salud`); // segunda vez no vuelve a migrar
      assert.equal(t2.status, 200);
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

    await t.test('cron protegido con CRON_SECRET', async () => {
      assert.equal((await fetch(`${URLAPP}/api/cron/cola`)).status, 401);
      assert.equal((await fetch(`${URLAPP}/api/cron/cola`, { headers: { Authorization: 'Bearer otra' } })).status, 401);
      assert.equal((await fetch(`${URLAPP}/api/cron/cola`, { headers: { Authorization: `Bearer ${CRON}` } })).status, 202);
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
