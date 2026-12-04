// Cambia el PIN de un usuario:  node scripts/cambiar-pin.js 51XXXXXXXXX 123456
const db = require('../src/db');
const { hashPin, soloDigitos } = require('../src/seguridad');

(async () => {
  const [tel, pin] = process.argv.slice(2);
  if (!tel || !/^\d{4,8}$/.test(String(pin || ''))) { console.log('Uso: node scripts/cambiar-pin.js 51XXXXXXXXX 123456'); process.exit(1); }
  const r = await db.q('UPDATE usuarios SET pin_hash = $1 WHERE telefono = $2', [hashPin(pin), soloDigitos(tel)]);
  console.log(r.rowCount ? '✔ PIN actualizado' : '✘ No existe un usuario con ese teléfono');
  await db.pool.end();
})().catch((e) => { console.error('✘', e.message); process.exit(1); });
