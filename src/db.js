const { Pool, types } = require('pg');
const config = require('./config');

types.setTypeParser(1082, (v) => v); // DATE como texto AAAA-MM-DD (sin corrimientos de zona horaria)

const url = process.env.DATABASE_URL || process.env.POSTGRES_URL || config.databaseUrl;
const pool = new Pool({ connectionString: url, max: config.enVercel ? 6 : 15, idleTimeoutMillis: config.enVercel ? 5000 : 30000 });
pool.on('error', (e) => console.error('[db]', e.message));
if (config.enVercel) require('@vercel/functions').attachDatabasePool(pool); // libera conexiones antes de que la función se suspenda

async function q(texto, valores) {
  return pool.query(texto, valores);
}

async function uno(texto, valores) {
  const r = await pool.query(texto, valores);
  return r.rows[0] || null;
}

// Ejecuta fn(cliente) dentro de una transacción
async function tx(fn) {
  const cliente = await pool.connect();
  try {
    await cliente.query('BEGIN');
    const r = await fn(cliente);
    await cliente.query('COMMIT');
    return r;
  } catch (e) {
    await cliente.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    cliente.release();
  }
}

module.exports = { pool, q, uno, tx };
