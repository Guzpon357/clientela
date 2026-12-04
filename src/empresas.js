// Alta de empresas (la usan scripts/crear-empresa.js, scripts/demo.js y las pruebas)
const db = require('./db');
const { hashPin, soloDigitos } = require('./seguridad');
const { RUBROS } = require('./plantillas');

function slugDe(texto) {
  return String(texto).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'empresa';
}

async function crearEmpresa({ nombre, rubro = 'general', descripcion = null, slug, dueno, telefono, pin, config = {} }) {
  const r = RUBROS[rubro] ? rubro : 'general';
  const tel = soloDigitos(telefono);
  if (!nombre) throw new Error('Falta el nombre');
  if (tel.length < 10) throw new Error('Teléfono del dueño inválido (con código de país, ej. 51987654321)');
  if (!/^\d{4,8}$/.test(String(pin || ''))) throw new Error('El PIN debe tener de 4 a 8 dígitos');
  return db.tx(async (cl) => {
    let base = slug || slugDe(nombre);
    let s = base;
    for (let i = 2; (await cl.query('SELECT 1 FROM empresas WHERE slug = $1', [s])).rowCount; i++) s = `${base}-${i}`;
    const e = (await cl.query(`INSERT INTO empresas (nombre, slug, rubro, descripcion, config) VALUES ($1,$2,$3,$4,$5) RETURNING *`,
      [nombre, s, r, descripcion, config])).rows[0];
    await cl.query(`INSERT INTO usuarios (empresa_id, nombre, telefono, pin_hash, rol) VALUES ($1,$2,$3,$4,'dueno')`,
      [e.id, dueno || nombre, tel, hashPin(pin)]);
    for (const [i, c] of RUBROS[r].carpetas.entries()) {
      await cl.query(`INSERT INTO carpetas (empresa_id, nombre, emoji, color, descripcion, orden) VALUES ($1,$2,$3,$4,$5,$6)`,
        [e.id, c.nombre, c.emoji, c.color, c.descripcion, i + 1]);
    }
    return e;
  });
}

module.exports = { crearEmpresa, slugDe };
