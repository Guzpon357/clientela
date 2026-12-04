// Crea/actualiza las tablas: npm run migrar
const fs = require('fs');
const path = require('path');
const db = require('../src/db');

(async () => {
  await db.q(fs.readFileSync(path.join(__dirname, '..', 'sql', 'schema.sql'), 'utf8'));
  console.log('✔ Base de datos lista');
  await db.pool.end();
})().catch((e) => { console.error('✘', e.message); process.exit(1); });
