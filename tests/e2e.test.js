// Prueba de punta a punta con Postgres real y Meta/OpenAI simulados.
//   E2E_DB=postgres://usuario:clave@127.0.0.1:5434 node --test tests/e2e.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { Client } = require('pg');

const BASE_PG = process.env.E2E_DB;
const APP_SECRET = 'secreto_app_meta';
const SIM = { llamadas: [], syncs: [], reenvios: [], ia: [] };
let simUrl;

// ------------------------------------------------------------ simulador Meta + OpenAI
const NUMEROS = {
  PN_A: { id: 'PN_A', display_phone_number: '+51 999 000 111', verified_name: 'Reparaciones G&R', is_on_biz_app: true, platform_type: 'CLOUD_API' },
  PN_B: { id: 'PN_B', display_phone_number: '+51 941 980 352', verified_name: 'Fisioterapia Guzman', is_on_biz_app: false, platform_type: 'CLOUD_API' },
};
const hoyMas = (d) => { const x = new Date(new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Lima' }).format(new Date()) + 'T12:00:00Z'); x.setUTCDate(x.getUTCDate() + d); return x.toISOString().slice(0, 10); };

function fichaSimulada(req) {
  const todo = req.messages.find((m) => m.role === 'user').content;
  const u = todo.slice(todo.indexOf('CONTACTO:'));  // solo el contacto y su conversación (no las descripciones de carpetas)
  const carpetas = req.response_format.json_schema.schema.properties.carpeta.enum;
  const base = { tipo: 'cliente', nombre: null, empresa: null, direccion: null, distrito: null, email: null, resumen: '', trabajos: [],
    carpeta: carpetas[0], seguimiento: { fecha: null, motivo: null }, pendiente_responder: false };
  const agenda = /guardado en la agenda como "([^"]*)"/.exec(u)[1];
  if (/cables|rollos/i.test(u)) return { ...base, tipo: 'proveedor', nombre: 'Distribuidora Andina', resumen: 'Proveedor de cables.', carpeta: 'Proveedores' };
  if (/hijito/i.test(u)) return { ...base, tipo: 'personal', resumen: 'Conversación familiar.', carpeta: 'Personal y otros' };
  if (/saldo/i.test(u)) return { ...base, nombre: 'Rosa Quispe', empresa: 'Panadería Santa Rosa', distrito: 'Ate', resumen: 'Rebobinado de motor terminado; falta el saldo.',
    trabajos: [{ descripcion: 'Rebobinado de motor 5 HP', estado: 'terminado', monto: 800, moneda: 'PEN', fecha: '2026-10-02' }], carpeta: 'Por cobrar',
    seguimiento: { fecha: hoyMas(2), motivo: 'Cobrar saldo de S/ 400' } };
  if (/tablero/i.test(u)) return { ...base, nombre: 'NOMBRE IA', empresa: 'Textil Lima SAC', direccion: 'Av. Industrial 123', resumen: 'Pidió revisar tablero; se cotizó S/ 1,200 y no respondió.',
    trabajos: [{ descripcion: 'Revisión y cambio de tablero', estado: 'cotizado', monto: 1200, moneda: 'PEN', fecha: null }], carpeta: 'Cotización enviada',
    seguimiento: { fecha: hoyMas(3), motivo: 'Preguntar si acepta la cotización' }, pendiente_responder: false };
  if (/vi su p[aá]gina web/i.test(u)) return { ...base, tipo: 'posible_cliente', resumen: `Llegó por la web (${agenda}).`, carpeta: 'Nuevos', pendiente_responder: true };
  return { ...base, resumen: 'Consulta general.', carpeta: carpetas[0] };
}

function simulador() {
  return http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x');
    let cuerpo = '';
    for await (const ch of req) cuerpo += ch;
    const json = (c, o) => { res.writeHead(c, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
    const p = u.pathname;
    SIM.llamadas.push(`${req.method} ${p}`);
    if (p === '/reenvio') { SIM.reenvios.push({ firma: req.headers['x-hub-signature-256'], cuerpo }); return json(200, {}); }
    if (p === '/openai/v1/chat/completions') {
      const r = JSON.parse(cuerpo);
      SIM.ia.push(r);
      return json(200, { choices: [{ index: 0, message: { role: 'assistant', content: JSON.stringify(fichaSimulada(r)) }, finish_reason: 'stop' }] });
    }
    if (p === '/media/foto1') { res.writeHead(200, { 'Content-Type': 'image/jpeg' }); return res.end(Buffer.from('JPEGDATA')); }
    const m = /^\/graph\/v[\d.]+\/(.+)$/.exec(p);
    if (!m) return json(404, {});
    const ruta = m[1];
    if (ruta === 'oauth/access_token') return json(200, { access_token: 'TOKEN_' + u.searchParams.get('code') });
    if (/\/phone_numbers$/.test(ruta)) return json(200, { data: [NUMEROS.PN_A] });
    if (/\/subscribed_apps$/.test(ruta)) return json(200, { success: true });
    if (/\/smb_app_data$/.test(ruta)) { SIM.syncs.push({ pnid: ruta.split('/')[0], tipo: JSON.parse(cuerpo).sync_type, auth: req.headers.authorization }); return json(200, { messaging_product: 'whatsapp', request_id: 'R1' }); }
    if (NUMEROS[ruta]) return json(200, NUMEROS[ruta]);
    if (ruta === 'MEDIA_FOTO') return json(200, { url: `${simUrl}/media/foto1`, mime_type: 'image/jpeg' });
    return json(404, { error: { message: 'no simulado ' + ruta } });
  });
}

// ------------------------------------------------------------ utilidades
const ts = (diasAtras, min = 0) => String(Math.floor(Date.now() / 1000) - diasAtras * 86400 + min * 60);
function cuerpoWebhook(pnid, display, field, value) {
  return { object: 'whatsapp_business_account', entry: [{ id: 'WABA_A', changes: [{ field, value: { messaging_product: 'whatsapp', metadata: { display_phone_number: display, phone_number_id: pnid }, ...value } }] }] };
}
async function esperar(fn, ms = 20000) {
  const fin = Date.now() + ms;
  while (Date.now() < fin) { const v = await fn(); if (v) return v; await new Promise((r) => setTimeout(r, 200)); }
  return null;
}

test('Clientela de punta a punta', { skip: !BASE_PG && 'define E2E_DB para correr esta prueba' }, async (t) => {
  // base de datos limpia
  const admin = new Client({ connectionString: `${BASE_PG}/postgres` });
  await admin.connect();
  await admin.query('DROP DATABASE IF EXISTS clientela_e2e WITH (FORCE)');
  await admin.query('CREATE DATABASE clientela_e2e');
  await admin.end();

  const sim = simulador();
  await new Promise((r) => sim.listen(0, '127.0.0.1', r));
  simUrl = `http://127.0.0.1:${sim.address().port}`;
  Object.assign(process.env, {
    DATABASE_URL: `${BASE_PG}/clientela_e2e`, SECRETO: 'secreto_de_prueba_muy_largo_1234567890', COOKIE_SEGURA: 'false',
    META_APP_ID: 'APP1', META_APP_SECRET: APP_SECRET, META_CONFIG_ID: 'CFG1', META_VERIFY_TOKEN: 'verifica', GRAPH_API_BASE: `${simUrl}/graph`,
    OPENAI_API_KEY: 'sk-prueba', OPENAI_BASE_URL: `${simUrl}/openai/v1`, IA_ESPERA_NUEVO_SEG: '1', IA_ESPERA_MIN: '0.02',
    IA_ESPERA_HISTORIAL_SEG: '1', IA_ESPERA_HISTORIAL_PARCIAL_SEG: '3', BASE_URL: 'http://localhost',
  });
  const db = require('../src/db');
  await db.q(fs.readFileSync(path.join(__dirname, '..', 'sql', 'schema.sql'), 'utf8'));
  const app = require('../src/server');
  const { iniciarTrabajadores } = require('../src/cola');
  const { procesarWebhook } = require('../src/whatsapp/procesar');
  const { analizarContacto, analizarTodos } = require('../src/ia/analizar');
  const onboarding = require('../src/whatsapp/onboarding');
  const { crearEmpresa } = require('../src/empresas');
  const detener = iniciarTrabajadores({ procesar_webhook: (p) => procesarWebhook(p.id), analizar_contacto: analizarContacto,
    analizar_todos: analizarTodos, pedir_historial: onboarding.pedirHistorial }, 3);
  const servidor = app.listen(0, '127.0.0.1');
  await new Promise((r) => servidor.once('listening', r));
  const URLAPP = `http://127.0.0.1:${servidor.address().port}`;
  const colaVacia = () => esperar(async () => Number((await db.uno(`SELECT count(*) n FROM cola WHERE estado IN ('pendiente','procesando')`)).n) === 0, 30000);

  const enviarWebhook = async (cuerpo, firmar = true) => {
    const crudo = Buffer.from(JSON.stringify(cuerpo));
    const h = { 'Content-Type': 'application/json' };
    if (firmar) h['X-Hub-Signature-256'] = 'sha256=' + crypto.createHmac('sha256', APP_SECRET).update(crudo).digest('hex');
    return fetch(`${URLAPP}/webhooks/whatsapp`, { method: 'POST', headers: h, body: crudo });
  };
  const sesion = async (telefono, pin) => {
    const r = await fetch(`${URLAPP}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ telefono, pin }) });
    const cookie = (r.headers.get('set-cookie') || '').split(';')[0];
    return { status: r.status, api: async (ruta, op = {}) => {
      const res = await fetch(`${URLAPP}/api${ruta}`, { method: op.metodo || (op.cuerpo || op.crudo ? 'POST' : 'GET'), headers: { Cookie: cookie,
        ...(op.cuerpo ? { 'Content-Type': 'application/json' } : {}), ...(op.crudo ? { 'Content-Type': 'application/octet-stream' } : {}) },
      body: op.crudo || (op.cuerpo ? JSON.stringify(op.cuerpo) : undefined) });
      return { status: res.status, datos: await res.json().catch(() => null) };
    } };
  };

  try {
    // ---------------------------------------------------------- alta y conexión
    const A = await crearEmpresa({ nombre: 'Reparaciones G&R', rubro: 'tecnico', descripcion: 'Reparaciones eléctricas industriales', dueno: 'Tío', telefono: '51911111111', pin: '2468',
      config: { reenviar_webhooks: [`${simUrl}/reenvio`] } });
    const B = await crearEmpresa({ nombre: 'Fisioterapia Guzman', rubro: 'salud', dueno: 'Marco', telefono: '51922222222', pin: '1357' });

    await t.test('conexión por Embedded Signup con coexistencia pide contactos y luego historial', async () => {
      const cfg = await (await fetch(`${URLAPP}/api/onboarding/config?i=${encodeURIComponent(new URL(onboarding.crearInvitacion(A.id)).searchParams.get('i'))}`)).json();
      assert.equal(cfg.empresa, 'Reparaciones G&R');
      assert.equal(cfg.configId, 'CFG1');
      const inv = new URL(onboarding.crearInvitacion(A.id)).searchParams.get('i');
      const r = await fetch(`${URLAPP}/api/onboarding/finalizar`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ i: inv, code: 'ABC', waba_id: 'WABA_A' }) });
      const d = await r.json();
      assert.equal(r.status, 200, JSON.stringify(d));
      assert.equal(d.telefono, '51999000111');
      assert.equal(d.coexistencia, true);
      await esperar(() => SIM.syncs.length >= 2, 30000);
      assert.deepEqual(SIM.syncs.map((s) => s.tipo), ['smb_app_state_sync', 'history']);
      assert.equal(SIM.syncs[0].auth, 'Bearer TOKEN_ABC');
      const cu = await db.uno(`SELECT * FROM cuentas_whatsapp WHERE empresa_id = $1`, [A.id]);
      assert.equal(cu.historial_sync, 'pedido');
      assert.ok(!cu.token_cifrado.includes('TOKEN_ABC'), 'el token se guarda cifrado');
      const malo = await fetch(`${URLAPP}/api/onboarding/finalizar`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ i: 'x.y', code: 'A', waba_id: 'W' }) });
      assert.equal(malo.status, 400);
      // Fisioterapia: número solo de API, conectado manualmente
      await onboarding.registrarCuenta(B.id, { phoneNumberId: 'PN_B', token: 'TOKEN_B' });
    });

    await t.test('webhook: verificación y firma', async () => {
      const ok = await fetch(`${URLAPP}/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=verifica&hub.challenge=777`);
      assert.equal(await ok.text(), '777');
      assert.equal((await fetch(`${URLAPP}/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=mal&hub.challenge=1`)).status, 403);
      assert.equal((await enviarWebhook(cuerpoWebhook('PN_A', '51999000111', 'messages', { messages: [] }), false)).status, 401);
    });

    await t.test('importa agenda + 6 meses de historial y la IA ordena en carpetas', async () => {
      await enviarWebhook(cuerpoWebhook('PN_A', '51 999 000 111', 'smb_app_state_sync', { state_sync: [
        { type: 'contact', contact: { full_name: 'Pedro tablero Textil', first_name: 'Pedro', phone_number: '+51 987 000 001' }, action: 'add', metadata: { timestamp: ts(0) } },
        { type: 'contact', contact: { full_name: 'Sra Rosa panadería', first_name: 'Rosa', phone_number: '51987000002' }, action: 'add', metadata: { timestamp: ts(0) } },
        { type: 'contact', contact: { full_name: 'Mamá', phone_number: '51987000004' }, action: 'add', metadata: { timestamp: ts(0) } },
        { type: 'contact', contact: { full_name: 'Contacto sin chat', phone_number: '51987000099' }, action: 'add', metadata: { timestamp: ts(0) } },
      ] }));
      const th = (id, msgs) => ({ id, messages: msgs.map(([quien, dias, texto, tipo], i) => ({
        from: quien === 'c' ? id : '51999000111', id: `h_${id}_${i}`, timestamp: ts(dias, i), type: tipo || 'text',
        ...(tipo ? {} : { text: { body: texto } }), history_context: { status: 'read' } })) });
      // dos bloques, llegan en desorden; el segundo marca 100 %
      await enviarWebhook(cuerpoWebhook('PN_A', '51999000111', 'history', { history: [{ metadata: { phase: 1, chunk_order: 2, progress: 100 }, threads: [
        th('51987000003', [['c', 40, 'Buenas, le ofrezco rollos de cable vulcanizado'], ['n', 40, 'Mándeme precios']]),
        th('51987000004', [['c', 3, 'Hijito ya almorzaste?'], ['n', 3, 'Sí mamá']]),
      ] }] }));
      await enviarWebhook(cuerpoWebhook('PN_A', '51999000111', 'history', { history: [{ metadata: { phase: 0, chunk_order: 1, progress: 50 }, threads: [
        th('51987000001', [['c', 20, 'Ingeniero, necesito que revise un tablero en la planta'], ['n', 20, 'Claro, la revisión y cambio sale S/ 1,200'], ['c', 19, null, 'media_placeholder']]),
        th('51987000002', [['c', 45, 'Se quemó el motor de la amasadora'], ['n', 44, 'Listo el rebobinado, son S/ 800'], ['c', 43, 'Le adelanto 400 y el saldo la otra semana']]),
      ] }] }));
      assert.ok(await colaVacia(), 'la cola terminó');
      const cu = await db.uno(`SELECT * FROM cuentas_whatsapp WHERE empresa_id = $1`, [A.id]);
      assert.equal(cu.historial_sync, 'completo');
      assert.equal(cu.contactos_sync, 'recibido');
      const filas = (await db.q(`SELECT c.wa_id, c.nombre, c.nombre_agenda, c.tipo, c.mensajes_total, c.ultimo_mensaje_dir, ca.nombre carpeta, c.resumen, c.datos
        FROM contactos c LEFT JOIN carpetas ca ON ca.id = c.carpeta_id WHERE c.empresa_id = $1 ORDER BY c.wa_id`, [A.id])).rows;
      const por = Object.fromEntries(filas.map((f) => [f.wa_id, f]));
      assert.equal(por['51987000001'].carpeta, 'Cotización enviada');
      assert.equal(por['51987000001'].nombre_agenda, 'Pedro tablero Textil');
      assert.equal(por['51987000001'].mensajes_total, 3);
      assert.equal(por['51987000002'].carpeta, 'Por cobrar');
      assert.equal(por['51987000002'].datos.trabajos[0].monto, 800);
      assert.equal(por['51987000003'].carpeta, 'Proveedores');
      assert.equal(por['51987000004'].carpeta, 'Personal y otros');
      assert.equal(por['51987000099'].carpeta, null, 'sin chat no se clasifica');
      assert.equal(SIM.ia.length, 4, 'una llamada a la IA por contacto con chat');
      const pedido = SIM.ia.find((r) => r.messages[1].content.includes('tablero'));
      assert.match(pedido.messages[1].content, /Negocio: Claro, la revisión y cambio sale S\/ 1,200/);
      assert.match(pedido.messages[0].content, /Reparaciones eléctricas industriales/);
      const seg = await db.q(`SELECT nota, origen FROM seguimientos WHERE empresa_id = $1 ORDER BY fecha`, [A.id]);
      assert.equal(seg.rowCount, 2);
      assert.equal(seg.rows[0].origen, 'ia');
    });

    let api;
    await t.test('login y pantalla de inicio', async () => {
      assert.equal((await sesion('51911111111', '0000')).status, 401);
      const s = await sesion('51911111111', '2468');
      assert.equal(s.status, 200);
      api = s.api;
      const { datos } = await api('/inicio');
      const c = Object.fromEntries(datos.carpetas.map((x) => [x.nombre, Number(x.total)]));
      assert.equal(c['Cotización enviada'], 1);
      assert.equal(c['Por cobrar'], 1);
      assert.equal(Number(datos.por_revisar), 4);
      assert.equal(datos.hoy.length, 0, 'los seguimientos de la IA son para días futuros');
      assert.equal(datos.cuenta.historial_sync, 'completo');
      assert.equal((await fetch(`${URLAPP}/api/inicio`)).status, 401);
    });

    await t.test('mensaje nuevo desde la web, respuesta desde el celular (eco) y reenvío al asistente', async () => {
      SIM.reenvios.length = 0;
      await enviarWebhook(cuerpoWebhook('PN_A', '51999000111', 'messages', {
        contacts: [{ profile: { name: 'Lucho' }, wa_id: '51987000005' }],
        messages: [{ from: '51987000005', id: 'w1', timestamp: ts(0), type: 'text', text: { body: 'Hola, vi su página web y quisiera información.' } },
          { from: '51987000005', id: 'w2', timestamp: ts(0, 1), type: 'image', image: { id: 'MEDIA_FOTO', caption: 'Así está el motor', mime_type: 'image/jpeg' } }] }));
      assert.ok(await colaVacia());
      let ct = await db.uno(`SELECT c.*, ca.nombre carpeta FROM contactos c LEFT JOIN carpetas ca ON ca.id = c.carpeta_id WHERE wa_id = '51987000005'`);
      assert.equal(ct.origen, 'web');
      assert.equal(ct.nombre_perfil, 'Lucho');
      assert.equal(ct.carpeta, 'Nuevos');
      assert.equal(SIM.reenvios.length, 1, 'se reenvió al asistente');
      assert.match(SIM.reenvios[0].firma, /^sha256=/);
      let ini = (await api('/inicio')).datos;
      assert.ok(ini.sin_responder.some((x) => x.mostrar === 'Lucho'));
      // el dueño responde desde WhatsApp Business en su celular → llega como eco
      await enviarWebhook(cuerpoWebhook('PN_A', '51999000111', 'smb_message_echoes', { message_echoes: [
        { from: '51999000111', to: '51987000005', id: 'e1', timestamp: ts(0, 3), type: 'text', text: { body: 'Hola Lucho, mañana paso a verlo' } }] }));
      assert.ok(await colaVacia());
      ct = await db.uno(`SELECT * FROM contactos WHERE wa_id = '51987000005'`);
      assert.equal(ct.ultimo_mensaje_dir, 'saliente');
      assert.equal(ct.mensajes_total, 3);
      ini = (await api('/inicio')).datos;
      assert.ok(!ini.sin_responder.some((x) => x.mostrar === 'Lucho'), 'ya no figura como "te escribieron"');
      // foto: se descarga a través de la app
      const ficha = (await api(`/contactos/${ct.id}`)).datos;
      const foto = ficha.mensajes.find((m) => m.tiene_media);
      assert.ok(foto);
      const fr = await fetch(`${URLAPP}/api/media/${foto.id}`, { headers: { Cookie: '' } });
      assert.equal(fr.status, 401);
      const s = await sesion('51911111111', '2468');
      const cookie = await fetch(`${URLAPP}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ telefono: '51911111111', pin: '2468' }) });
      const img = await fetch(`${URLAPP}/api/media/${foto.id}`, { headers: { Cookie: cookie.headers.get('set-cookie').split(';')[0] } });
      assert.equal(img.headers.get('content-type'), 'image/jpeg');
      assert.equal(await img.text(), 'JPEGDATA');
      assert.equal(s.status, 200);
    });

    await t.test('ficha: edición manual no la pisa la IA; mover de carpeta; recordatorio; búsqueda', async () => {
      const pedro = await db.uno(`SELECT id FROM contactos WHERE wa_id = '51987000001'`);
      let f = (await api(`/contactos/${pedro.id}`)).datos;
      assert.equal(f.contacto.nombre, 'NOMBRE IA');
      assert.equal(f.carpeta.nombre, 'Cotización enviada');
      assert.equal(f.seguimientos.length, 1);
      await api(`/contactos/${pedro.id}`, { metodo: 'PATCH', cuerpo: { nombre: 'Pedro Ramírez', notas: 'Gerente de planta' } });
      await api(`/contactos/${pedro.id}/analizar`, { cuerpo: {} });
      assert.ok(await colaVacia());
      f = (await api(`/contactos/${pedro.id}`)).datos;
      assert.equal(f.contacto.nombre, 'Pedro Ramírez', 'lo editado a mano se respeta');
      assert.equal(f.contacto.empresa_cliente, 'Textil Lima SAC');
      // mover y confirmar
      const carpetas = (await api('/carpetas')).datos.carpetas;
      const enCurso = carpetas.find((c) => c.nombre === 'Trabajo en curso');
      await api(`/contactos/${pedro.id}/carpeta`, { cuerpo: { carpeta_id: enCurso.id } });
      f = (await api(`/contactos/${pedro.id}`)).datos;
      assert.equal(f.carpeta.nombre, 'Trabajo en curso');
      assert.equal(f.contacto.carpeta_confirmada, true);
      const rev = (await api('/revisar')).datos.contactos;
      assert.ok(!rev.some((x) => x.id === pedro.id));
      // recordatorio para hoy
      await api('/seguimientos', { cuerpo: { contacto_id: pedro.id, fecha: hoyMas(0), nota: 'Llevar repuestos' } });
      const ini = (await api('/inicio')).datos;
      assert.ok(ini.hoy.some((s) => s.nota === 'Llevar repuestos'));
      // búsqueda por lo conversado y sin tildes
      const b1 = (await api('/buscar?q=amasadora')).datos.contactos;
      assert.equal(b1.length, 1);
      assert.equal(b1[0].mostrar, 'Rosa Quispe');
      const b2 = (await api('/buscar?q=revision')).datos.contactos;
      assert.ok(b2.some((x) => x.id === pedro.id), 'encuentra "revisión" buscando "revision"');
      const b3 = (await api('/buscar?q=987000003')).datos.contactos;
      assert.equal(b3.length, 1);
    });

    await t.test('importar un chat exportado a mano', async () => {
      const rosa = await db.uno(`SELECT id, mensajes_total FROM contactos WHERE wa_id = '51987000002'`);
      const txt = ['03/01/25, 10:00 - Sra Rosa panadería: Buen día, el horno no prende', '03/01/25, 10:05 - Tío: Voy a las 3', '03/01/25, 10:06 - Sra Rosa panadería: Gracias'].join('\n');
      const r = await api(`/contactos/${rosa.id}/importar?archivo=chat.txt`, { crudo: Buffer.from(txt) });
      assert.equal(r.status, 200, JSON.stringify(r.datos));
      assert.equal(r.datos.importados, 3);
      const r2 = await api(`/contactos/${rosa.id}/importar?archivo=chat.txt`, { crudo: Buffer.from(txt) });
      assert.equal(r2.datos.importados, 0, 'reimportar no duplica');
      const m = (await db.q(`SELECT direccion FROM mensajes WHERE contacto_id = $1 AND via = 'importado' ORDER BY enviado_en`, [rosa.id])).rows;
      assert.deepEqual(m.map((x) => x.direccion), ['entrante', 'saliente', 'entrante']);
    });

    await t.test('aislamiento entre empresas', async () => {
      const sb = await sesion('51922222222', '1357');
      const pedro = await db.uno(`SELECT id FROM contactos WHERE wa_id = '51987000001' AND empresa_id = $1`, [A.id]);
      assert.equal((await sb.api(`/contactos/${pedro.id}`)).status, 404);
      assert.equal((await sb.api(`/contactos/${pedro.id}/carpeta`, { cuerpo: { carpeta_id: null } })).status, 404);
      assert.equal((await sb.api('/buscar?q=tablero')).datos.contactos.length, 0);
      // mismo paciente escribe a la clínica: es otro contacto, de otra empresa
      await enviarWebhook(cuerpoWebhook('PN_B', '51941980352', 'messages', { contacts: [{ profile: { name: 'Pedro' }, wa_id: '51987000001' }],
        messages: [{ from: '51987000001', id: 'b1', timestamp: ts(0), type: 'text', text: { body: 'Quiero una cita' } }] }));
      assert.ok(await colaVacia());
      const ini = (await sb.api('/inicio')).datos;
      assert.equal(Number(ini.con_chat), 1);
      const n = await db.uno(`SELECT count(*) n FROM contactos WHERE wa_id = '51987000001'`);
      assert.equal(Number(n.n), 2);
      const carpetaB = (await sb.api('/carpetas')).datos.carpetas[0];
      const ajena = (await api(`/contactos/${pedro.id}/carpeta`, { cuerpo: { carpeta_id: carpetaB.id } }));
      assert.equal(ajena.status, 400, 'no se puede usar una carpeta de otra empresa');
    });

    await t.test('historial rechazado en el celular', async () => {
      await db.q(`UPDATE cuentas_whatsapp SET historial_sync = 'pedido' WHERE empresa_id = $1`, [A.id]);
      await enviarWebhook(cuerpoWebhook('PN_A', '51999000111', 'history', { history: [{ errors: [{ code: 2593109, title: 'History sync is turned off by the business from the WhatsApp Business App' }] }] }));
      assert.ok(await colaVacia());
      assert.equal((await db.uno(`SELECT historial_sync FROM cuentas_whatsapp WHERE empresa_id = $1`, [A.id])).historial_sync, 'rechazado');
    });

    await t.test('botón para la web', async () => {
      const js = await (await fetch(`${URLAPP}/w/${A.slug}.js`)).text();
      assert.match(js, /wa\.me\/51999000111/);
      assert.match(js, /vi su p.gina web/);
    });
  } finally {
    detener();
    servidor.close();
    sim.close();
    await new Promise((r) => setTimeout(r, 900));
    await db.pool.end();
  }
});
