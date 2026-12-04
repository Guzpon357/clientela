// Crea o actualiza las tablas automáticamente la primera vez que arranca una instancia
// (en Vercel no hay un paso "npm run migrar"). Solo corre el SQL si el archivo cambió.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const db = require('./db');

const SQL = fs.readFileSync(path.join(__dirname, '..', 'sql', 'schema.sql'), 'utf8');
const HUELLA = crypto.createHash('sha1').update(SQL).digest('hex');
let listo = null;

function hayBaseDeDatos() {
  return !!(process.env.DATABASE_URL || process.env.POSTGRES_URL);
}

async function aplicar() {
  const r = await db.q(`SELECT to_regclass('public._esquema') AS t`);
  if (r.rows[0].t) {
    const v = await db.uno(`SELECT huella FROM _esquema WHERE id = 1`);
    if (v && v.huella === HUELLA) return false;
  }
  await db.tx(async (cl) => {
    await cl.query(`SELECT pg_advisory_xact_lock(72411)`); // una sola instancia migra a la vez
    await cl.query(`CREATE TABLE IF NOT EXISTS _esquema (id int PRIMARY KEY, huella text NOT NULL, aplicado_en timestamptz NOT NULL DEFAULT now())`);
    const v = await cl.query(`SELECT huella FROM _esquema WHERE id = 1`);
    if (v.rows[0] && v.rows[0].huella === HUELLA) return;
    await cl.query(SQL);
    await cl.query(`INSERT INTO _esquema (id, huella) VALUES (1, $1) ON CONFLICT (id) DO UPDATE SET huella = $1, aplicado_en = now()`, [HUELLA]);
  });
  return true;
}

function asegurarEsquema() {
  if (!listo) listo = aplicar().catch((e) => { listo = null; throw e; });
  return listo;
}

module.exports = { asegurarEsquema, hayBaseDeDatos, HUELLA };
