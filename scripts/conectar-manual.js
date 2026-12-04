// Conecta un número de la Cloud API sin Embedded Signup (útil para pruebas o un número solo de API).
//   npm run conectar-manual -- --empresa reparaciones-g-r --phone-number-id 123456 --token EAAG... [--waba 987654]
const db = require('../src/db');
const config = require('../src/config');
const { registrarCuenta } = require('../src/whatsapp/onboarding');

const args = {};
process.argv.slice(2).forEach((a, i, arr) => { if (a.startsWith('--')) args[a.slice(2)] = arr[i + 1]; });

(async () => {
  config.validar();
  await require('../src/ajustes').preparar();
  const e = await db.uno(`SELECT id, nombre FROM empresas WHERE slug = $1`, [args.empresa]);
  if (!e || !args['phone-number-id'] || !args.token) {
    console.log('Uso: --empresa <slug> --phone-number-id <id> --token <token> [--waba <id>]');
    process.exit(1);
  }
  const c = await registrarCuenta(e.id, { wabaId: args.waba, phoneNumberId: args['phone-number-id'], token: args.token });
  console.log(`✔ ${e.nombre}: número ${c.telefono || c.phone_number_id} conectado${c.coexistencia ? ' (coexistencia: se pidió contactos + historial)' : ''}.`);
  console.log(`  Webhook en Meta: ${config.baseUrl}/webhooks/whatsapp`);
  await db.pool.end();
})().catch((e) => { console.error('✘', e.message); process.exit(1); });
