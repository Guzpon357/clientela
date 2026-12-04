// Cola de trabajos sobre Postgres (FOR UPDATE SKIP LOCKED). Sin Redis ni dependencias extra.
const db = require('./db');

/**
 * encolar('analizar_contacto', empresaId, { contacto_id }, { clave, enSegundos, reprogramar })
 * - clave: si ya hay uno pendiente con la misma clave, no se duplica
 * - reprogramar: si existe, se mueve su hora (sirve para esperar a que "se calme" algo)
 */
async function encolar(tipo, empresaId, payload = {}, op = {}, cliente = db.pool) {
  const cuando = `now() + make_interval(secs => $5)`;
  const conflicto = op.clave
    ? op.reprogramar
      ? `ON CONFLICT (clave) WHERE estado = 'pendiente' DO UPDATE SET ejecutar_en = EXCLUDED.ejecutar_en, payload = EXCLUDED.payload`
      : `ON CONFLICT (clave) WHERE estado = 'pendiente' DO NOTHING`
    : '';
  await cliente.query(
    `INSERT INTO cola (tipo, empresa_id, payload, clave, ejecutar_en) VALUES ($1, $2, $3, $4, ${cuando}) ${conflicto}`,
    [tipo, empresaId || null, payload, op.clave || null, Number(op.enSegundos || 0)],
  );
}

async function tomarSiguiente() {
  const r = await db.q(`
    UPDATE cola SET estado = 'procesando', intentos = intentos + 1, tomado_en = now()
    WHERE id = (
      SELECT id FROM cola WHERE estado = 'pendiente' AND ejecutar_en <= now()
      ORDER BY ejecutar_en, id FOR UPDATE SKIP LOCKED LIMIT 1
    ) RETURNING *`);
  return r.rows[0] || null;
}

async function procesarUno(manejadores) {
  const t = await tomarSiguiente();
  if (!t) return false;
  const fn = manejadores[t.tipo];
  try {
    if (!fn) throw new Error(`sin manejador para ${t.tipo}`);
    await fn(t.payload, t);
    await db.q(`UPDATE cola SET estado = 'hecho', error = NULL WHERE id = $1`, [t.id]);
  } catch (e) {
    const reintentar = t.intentos < 5;
    console.error(`[cola] ${t.tipo}#${t.id} intento ${t.intentos}:`, e.message);
    await db.q(
      `UPDATE cola SET estado = $2, error = $3, ejecutar_en = now() + make_interval(secs => $4) WHERE id = $1`,
      [t.id, reintentar ? 'pendiente' : 'error', String(e.message).slice(0, 2000), 15 * 2 ** t.intentos],
    ).catch(async (e2) => {
      // si ya hay otro pendiente con la misma clave, este se da por terminado
      if (/cola_clave_pendiente/.test(e2.message)) await db.q(`UPDATE cola SET estado='hecho' WHERE id=$1`, [t.id]);
      else throw e2;
    });
  }
  return true;
}

function iniciarTrabajadores(manejadores, cantidad = 3) {
  let activo = true;
  // trabajos que quedaron "procesando" por un reinicio vuelven a la cola
  db.q(`UPDATE cola SET estado = 'pendiente' WHERE estado = 'procesando' AND tomado_en < now() - interval '10 minutes'`).catch(() => {});
  const bucle = async () => {
    while (activo) {
      let hubo = false;
      try {
        hubo = await procesarUno(manejadores);
      } catch (e) {
        console.error('[cola]', e.message);
      }
      if (!hubo) await new Promise((r) => setTimeout(r, 700));
    }
  };
  for (let i = 0; i < cantidad; i++) bucle();
  return () => { activo = false; };
}

// Modo sin servidor (Vercel): procesa lo que esté listo durante como máximo `hastaMs`, con `paralelo` trabajos a la vez.
// Si hay trabajos programados para dentro de poco (dentro del tiempo que queda), espera y los toma.
async function drenar(manejadores, { hastaMs = 240000, paralelo = 4 } = {}) {
  const limite = Date.now() + hastaMs;
  let hechos = 0;
  const trabajador = async () => {
    while (Date.now() < limite - 15000) {
      if (await procesarUno(manejadores)) { hechos++; continue; }
      const prox = await db.uno(`SELECT EXTRACT(EPOCH FROM (min(ejecutar_en) - now())) * 1000 AS ms FROM cola WHERE estado = 'pendiente'`);
      const ms = prox && prox.ms != null ? Number(prox.ms) : null;
      if (ms == null || Date.now() + ms > limite - 20000) return;   // nada pendiente a tiempo
      await new Promise((r) => setTimeout(r, Math.max(300, Math.min(ms, 5000))));
    }
  };
  await Promise.all(Array.from({ length: paralelo }, trabajador));
  const quedan = await db.uno(`SELECT count(*) FILTER (WHERE ejecutar_en <= now() + interval '30 seconds') AS listos FROM cola WHERE estado = 'pendiente'`);
  return { hechos, quedan: Number(quedan.listos) };
}

module.exports = { encolar, procesarUno, iniciarTrabajadores, drenar };
