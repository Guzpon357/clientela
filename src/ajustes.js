// Ajustes guardados en la base: así la app funciona en Vercel sin cargar variables a mano.
//  - secreto, token interno y token de verificación del webhook: se generan solos la primera vez.
//  - conexión con Meta (App ID, Configuration ID, App Secret): se cargan desde el panel /admin.html.
// Si existe la variable de entorno equivalente, manda la variable.
const crypto = require('crypto');
const config = require('./config');
const db = require('./db');

let cargadoEn = 0;
let cargando = null;
const azar = (n) => crypto.randomBytes(n).toString('hex');

async function generarSiFalta(a, clave, valor) {
  if (a[clave]) return;
  await db.q(`INSERT INTO ajustes (clave, valor) VALUES ($1, $2) ON CONFLICT (clave) DO NOTHING`, [clave, valor]);
  a[clave] = (await db.uno(`SELECT valor FROM ajustes WHERE clave = $1`, [clave])).valor; // por si otra instancia ganó
}

async function leer() {
  const a = Object.fromEntries((await db.q(`SELECT clave, valor FROM ajustes`)).rows.map((r) => [r.clave, r.valor]));
  if (!process.env.SECRETO) await generarSiFalta(a, 'secreto', azar(32));
  await generarSiFalta(a, 'token_interno', azar(24));
  await generarSiFalta(a, 'meta_verify_token', `clientela-${azar(8)}`);

  if (!process.env.SECRETO) config.secreto = a.secreto;
  const { descifrar } = require('./seguridad');
  config.tokenInterno = a.token_interno;
  config.adminHash = a.admin_hash || '';
  config.meta.appId = process.env.META_APP_ID || a.meta_app_id || '';
  config.meta.configId = process.env.META_CONFIG_ID || a.meta_config_id || '';
  config.meta.verifyToken = process.env.META_VERIFY_TOKEN || a.meta_verify_token;
  let secretoMeta = '';
  try { secretoMeta = a.meta_app_secret ? descifrar(a.meta_app_secret) : ''; } catch { secretoMeta = ''; }
  config.meta.appSecret = process.env.META_APP_SECRET || secretoMeta;
  let claveIA = '';
  try { claveIA = a.openai_api_key ? descifrar(a.openai_api_key) : ''; } catch { claveIA = ''; }
  config.ia.apiKey = process.env.OPENAI_API_KEY || claveIA;
  cargadoEn = Date.now();
}

// Se llama en cada petición: relee como máximo cada 60 s (los cambios del panel llegan a todas las instancias)
function cargarAjustes(forzar = false) {
  if (!forzar && cargadoEn && Date.now() - cargadoEn < 60000) return Promise.resolve();
  if (!cargando) cargando = leer().finally(() => { cargando = null; });
  return cargando;
}

async function guardar(cambios) {
  const { cifrar } = require('./seguridad');
  for (const [clave, valor] of Object.entries(cambios)) {
    if (valor == null) continue;
    if (valor === '') { await db.q(`DELETE FROM ajustes WHERE clave = $1`, [clave]); continue; }
    const v = ['meta_app_secret', 'openai_api_key'].includes(clave) ? cifrar(valor) : String(valor);
    await db.q(`INSERT INTO ajustes (clave, valor) VALUES ($1, $2)
      ON CONFLICT (clave) DO UPDATE SET valor = EXCLUDED.valor, actualizado_en = now()`, [clave, v]);
  }
  await cargarAjustes(true);
}

// Para scripts de consola: tablas + ajustes
async function preparar() {
  await require('./esquema').asegurarEsquema();
  await cargarAjustes(true);
}

module.exports = { cargarAjustes, guardar, preparar };
