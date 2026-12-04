// Recepción de webhooks de Meta: valida firma, guarda tal cual, encola y responde 200 al instante.
const db = require('../db');
const config = require('../config');
const { encolar } = require('../cola');
const { firmaMetaValida } = require('../seguridad');
const { extraerEventos, cuentaPorPnid } = require('./procesar');

function verificar(req, res) {
  const q = req.query;
  if (q['hub.mode'] === 'subscribe' && config.meta.verifyToken && q['hub.verify_token'] === config.meta.verifyToken) {
    return res.status(200).type('text/plain').send(String(q['hub.challenge'] || ''));
  }
  return res.sendStatus(403);
}

async function recibir(req, res) {
  const crudo = Buffer.isBuffer(req.body) ? req.body : Buffer.from('');
  const firma = req.get('x-hub-signature-256');
  // En producción no se acepta nada sin la clave de la app de Meta (cárgala en el panel /admin.html)
  if (!config.meta.appSecret && config.enVercel) return res.sendStatus(503);
  if (!firmaMetaValida(crudo, firma, config.meta.appSecret)) return res.sendStatus(401);
  let cuerpo;
  try { cuerpo = JSON.parse(crudo.toString('utf8') || '{}'); } catch { return res.sendStatus(400); }
  const eventos = extraerEventos(cuerpo);
  const pnid = (eventos.find((e) => e.pnid) || {}).pnid || null;
  await db.tx(async (cl) => {
    const r = await cl.query(`INSERT INTO webhooks (phone_number_id, campos, cuerpo) VALUES ($1, $2, $3) RETURNING id`,
      [pnid, [...new Set(eventos.map((e) => e.campo))].join(','), cuerpo]);
    await encolar('procesar_webhook', null, { id: r.rows[0].id }, {}, cl);
  });
  const trabajos = require('../trabajos');
  trabajos.programarDrenaje();
  res.sendStatus(200);
  // reenvío opcional (p. ej. al asistente de n8n de esa empresa) con la misma firma
  if (pnid && eventos.some((e) => e.campo === 'messages')) trabajos.enSegundoPlano(reenviar(pnid, crudo, firma));
}

async function reenviar(pnid, crudo, firma) {
  const cuenta = await cuentaPorPnid(pnid);
  const destinos = (cuenta && cuenta.empresa_config && cuenta.empresa_config.reenviar_webhooks) || [];
  await Promise.allSettled(destinos.map((url) => fetch(url, {
    method: 'POST', body: crudo, signal: AbortSignal.timeout(8000),
    headers: { 'Content-Type': 'application/json', ...(firma ? { 'X-Hub-Signature-256': firma } : {}) },
  })));
}

module.exports = { verificar, recibir };
