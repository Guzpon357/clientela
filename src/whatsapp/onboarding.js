// Alta de una empresa con Embedded Signup (coexistencia: sigue usando su WhatsApp Business en el celular)
const db = require('../db');
const config = require('../config');
const { encolar } = require('../cola');
const { cifrar, firmar, verificarFirmado, soloDigitos } = require('../seguridad');
const g = require('./graph');
const { olvidarCuenta } = require('./procesar');

const crearInvitacion = (empresaId, dias = 7) =>
  `${config.baseUrl}/conectar.html?i=${encodeURIComponent(firmar({ eid: empresaId }, dias * 86400, 'invitacion'))}`;

async function configuracion(req, res) {
  const inv = verificarFirmado(String(req.query.i || ''), 'invitacion');
  if (!inv) return res.status(400).json({ error: 'El enlace venció o no es válido. Pide uno nuevo.' });
  const e = await db.uno(`SELECT id, nombre FROM empresas WHERE id = $1 AND activa`, [inv.eid]);
  if (!e) return res.status(404).json({ error: 'Empresa no encontrada' });
  res.json({ empresa: e.nombre, appId: config.meta.appId, configId: config.meta.configId, graphVersion: config.meta.graphVersion });
}

// Guarda la cuenta y pide la sincronización. Sirve tanto para Embedded Signup como para conexión manual.
async function registrarCuenta(empresaId, { wabaId, phoneNumberId, token }) {
  let info = {};
  if (phoneNumberId) {
    info = await g.infoNumero(phoneNumberId, token).catch(() => ({ id: phoneNumberId }));
  } else {
    const nums = (await g.numerosDeWaba(wabaId, token)).data || [];
    info = nums.find((n) => n.is_on_biz_app) || nums[0];
    if (!info) throw new Error('La cuenta de WhatsApp no tiene números');
  }
  const pnid = info.id || phoneNumberId;
  const coexistencia = info.is_on_biz_app === true;
  if (wabaId) await g.suscribirApp(wabaId, token).catch((e) => console.error('[onboarding] subscribed_apps:', e.message));
  const cuenta = await db.uno(`
    INSERT INTO cuentas_whatsapp (empresa_id, waba_id, phone_number_id, telefono, nombre_visible, token_cifrado, coexistencia, estado)
    VALUES ($1,$2,$3,$4,$5,$6,$7,'conectada')
    ON CONFLICT (phone_number_id) DO UPDATE SET empresa_id = EXCLUDED.empresa_id, waba_id = COALESCE(EXCLUDED.waba_id, cuentas_whatsapp.waba_id),
      telefono = EXCLUDED.telefono, nombre_visible = EXCLUDED.nombre_visible, token_cifrado = EXCLUDED.token_cifrado,
      coexistencia = EXCLUDED.coexistencia, estado = 'conectada', actualizado_en = now()
    RETURNING *`,
  [empresaId, wabaId || null, pnid, soloDigitos(info.display_phone_number), info.verified_name || null, cifrar(token), coexistencia]);
  olvidarCuenta(pnid);
  if (coexistencia) {
    // Meta: primero contactos, luego historial; una vez cada uno y dentro de las 24 h
    await g.pedirSincronizacion(pnid, token, 'smb_app_state_sync')
      .then(() => db.q(`UPDATE cuentas_whatsapp SET contactos_sync = 'pedido' WHERE id = $1`, [cuenta.id]))
      .catch((e) => db.q(`UPDATE cuentas_whatsapp SET contactos_sync = 'error' WHERE id = $1`, [cuenta.id]).then(() => console.error(e.message)));
    await encolar('pedir_historial', empresaId, { cuenta_id: cuenta.id }, { clave: `historial:${cuenta.id}`, enSegundos: 20 });
  }
  return cuenta;
}

async function pedirHistorial({ cuenta_id: id }) {
  const { descifrar } = require('../seguridad');
  const c = await db.uno(`SELECT * FROM cuentas_whatsapp WHERE id = $1`, [id]);
  if (!c || c.historial_sync !== 'no') return;
  await g.pedirSincronizacion(c.phone_number_id, descifrar(c.token_cifrado), 'history');
  await db.q(`UPDATE cuentas_whatsapp SET historial_sync = 'pedido', actualizado_en = now() WHERE id = $1`, [id]);
}

async function finalizar(req, res) {
  const { i, code, waba_id: wabaId, phone_number_id: phoneNumberId } = req.body || {};
  const inv = verificarFirmado(String(i || ''), 'invitacion');
  if (!inv) return res.status(400).json({ error: 'El enlace venció o no es válido.' });
  if (!code || !wabaId) return res.status(400).json({ error: 'Faltan datos de Meta (code / waba_id).' });
  try {
    const t = await g.canjearCodigo(code);
    const cuenta = await registrarCuenta(inv.eid, { wabaId, phoneNumberId, token: t.access_token });
    res.json({ ok: true, telefono: cuenta.telefono, coexistencia: cuenta.coexistencia });
  } catch (e) {
    console.error('[onboarding]', e.message);
    res.status(502).json({ error: 'Meta no aceptó la conexión: ' + e.message });
  }
}

module.exports = { crearInvitacion, configuracion, finalizar, registrarCuenta, pedirHistorial };
