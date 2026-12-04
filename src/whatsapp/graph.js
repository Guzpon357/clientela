// Cliente mínimo de la Graph API de Meta (WhatsApp Cloud API)
const config = require('../config');

async function graph(metodo, ruta, { token, cuerpo, query } = {}) {
  const url = new URL(`${config.meta.graphBase}/${config.meta.graphVersion}/${ruta.replace(/^\//, '')}`);
  for (const [k, v] of Object.entries(query || {})) url.searchParams.set(k, v);
  const r = await fetch(url, {
    method: metodo,
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(cuerpo ? { 'Content-Type': 'application/json' } : {}) },
    body: cuerpo ? JSON.stringify(cuerpo) : undefined,
  });
  const texto = await r.text();
  let datos;
  try { datos = texto ? JSON.parse(texto) : {}; } catch { datos = { crudo: texto }; }
  if (!r.ok) {
    const e = new Error(`Graph ${metodo} ${ruta}: ${r.status} ${(datos.error && datos.error.message) || texto.slice(0, 200)}`);
    e.status = r.status;
    e.datos = datos;
    throw e;
  }
  return datos;
}

// Embedded Signup devuelve un "code" que se canjea por un token de negocio del cliente
const canjearCodigo = (code) => graph('GET', 'oauth/access_token', {
  query: { client_id: config.meta.appId, client_secret: config.meta.appSecret, code },
});

const numerosDeWaba = (wabaId, token) => graph('GET', `${wabaId}/phone_numbers`, {
  token, query: { fields: 'id,display_phone_number,verified_name,platform_type,is_on_biz_app' },
});

const infoNumero = (phoneNumberId, token) => graph('GET', phoneNumberId, {
  token, query: { fields: 'id,display_phone_number,verified_name,platform_type,is_on_biz_app' },
});

const suscribirApp = (wabaId, token) => graph('POST', `${wabaId}/subscribed_apps`, { token });

// Coexistencia: primero contactos, luego historial. Una sola vez cada uno y dentro de las 24 h.
const pedirSincronizacion = (phoneNumberId, token, tipo) => graph('POST', `${phoneNumberId}/smb_app_data`, {
  token, cuerpo: { messaging_product: 'whatsapp', sync_type: tipo },
});

async function descargarMedia(mediaId, token) {
  const info = await graph('GET', mediaId, { token });
  const r = await fetch(info.url, { headers: { Authorization: `Bearer ${token}` } });
  if (!r.ok) throw new Error(`media ${r.status}`);
  return { tipo: info.mime_type || r.headers.get('content-type') || 'application/octet-stream', datos: Buffer.from(await r.arrayBuffer()) };
}

module.exports = { graph, canjearCodigo, numerosDeWaba, infoNumero, suscribirApp, pedirSincronizacion, descargarMedia };
