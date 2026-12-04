// Cifrado de tokens, PIN, sesiones firmadas y verificación de firma de Meta (solo módulo crypto)
const crypto = require('crypto');
const config = require('./config');

const clave = (uso) => {
  if (!config.secreto) throw new Error('SECRETO aún no cargado');
  return crypto.createHash('sha256').update(`${config.secreto}:${uso}`).digest();
};
const b64u = (buf) => Buffer.from(buf).toString('base64url');

function cifrar(texto) {
  if (texto == null) return null;
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', clave('cifrado'), iv);
  const datos = Buffer.concat([c.update(String(texto), 'utf8'), c.final()]);
  return [b64u(iv), b64u(c.getAuthTag()), b64u(datos)].join('.');
}

function descifrar(valor) {
  if (!valor) return null;
  const [iv, tag, datos] = valor.split('.').map((p) => Buffer.from(p, 'base64url'));
  const d = crypto.createDecipheriv('aes-256-gcm', clave('cifrado'), iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(datos), d.final()]).toString('utf8');
}

function hashPin(pin) {
  const sal = crypto.randomBytes(16);
  const h = crypto.scryptSync(String(pin), sal, 32);
  return `scrypt$${b64u(sal)}$${b64u(h)}`;
}

function verificarPin(pin, guardado) {
  const [alg, sal, h] = String(guardado || '').split('$');
  if (alg !== 'scrypt' || !sal || !h) return false;
  const calc = crypto.scryptSync(String(pin), Buffer.from(sal, 'base64url'), 32);
  const esperado = Buffer.from(h, 'base64url');
  return calc.length === esperado.length && crypto.timingSafeEqual(calc, esperado);
}

// Token firmado (para sesión e invitaciones): base64url(json).firma
function firmar(datos, segundos, uso = 'sesion') {
  const carga = b64u(JSON.stringify({ ...datos, exp: Math.floor(Date.now() / 1000) + segundos }));
  const firma = b64u(crypto.createHmac('sha256', clave(uso)).update(carga).digest());
  return `${carga}.${firma}`;
}

function verificarFirmado(token, uso = 'sesion') {
  if (!token || typeof token !== 'string' || !token.includes('.')) return null;
  const [carga, firma] = token.split('.');
  const esperada = b64u(crypto.createHmac('sha256', clave(uso)).update(carga).digest());
  if (firma.length !== esperada.length || !crypto.timingSafeEqual(Buffer.from(firma), Buffer.from(esperada))) return null;
  try {
    const d = JSON.parse(Buffer.from(carga, 'base64url').toString('utf8'));
    return d.exp > Date.now() / 1000 ? d : null;
  } catch {
    return null;
  }
}

function firmaMetaValida(crudo, cabecera, appSecret) {
  if (!appSecret) return true; // sin secreto configurado no se valida (solo desarrollo)
  const esperada = 'sha256=' + crypto.createHmac('sha256', appSecret).update(crudo).digest('hex');
  const dada = String(cabecera || '');
  return dada.length === esperada.length && crypto.timingSafeEqual(Buffer.from(dada), Buffer.from(esperada));
}

const soloDigitos = (s) => String(s || '').replace(/\D/g, '');

module.exports = { cifrar, descifrar, hashPin, verificarPin, firmar, verificarFirmado, firmaMetaValida, soloDigitos };
