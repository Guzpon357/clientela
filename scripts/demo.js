// Crea (o rehace) la empresa de DEMOSTRACIÓN con clientes ficticios ya ordenados.
//   npm run demo            → entra con 51900000000 / PIN 1234
const db = require('../src/db');
const config = require('../src/config');
const { crearDemo } = require('../src/demo');

(async () => {
  config.validar();
  await require('../src/ajustes').preparar();
  const r = await crearDemo();
  console.log(`✔ Demo lista: ${r.clientes} clientes. Entra en ${config.baseUrl} con ${r.telefono} y PIN ${r.pin}`);
  await db.pool.end();
})().catch((e) => { console.error('✘', e.message); process.exit(1); });
