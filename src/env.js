// Carga .env (si existe) sin dependencias. Las variables ya definidas no se pisan.
const fs = require('fs');
const path = require('path');

const ruta = process.env.ENV_FILE || path.join(__dirname, '..', '.env');
if (fs.existsSync(ruta)) {
  for (const linea of fs.readFileSync(ruta, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(linea);
    if (!m || linea.trim().startsWith('#')) continue;
    if (process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}
