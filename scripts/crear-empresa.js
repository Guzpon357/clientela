// Da de alta una empresa con su dueño y sus carpetas iniciales, y muestra el enlace para conectar WhatsApp.
//   npm run crear-empresa -- --nombre "Reparaciones G&R" --rubro tecnico --dueno "Tío" --telefono 51999888777 --pin 123456 \
//        --descripcion "Reparaciones eléctricas industriales y mantenimiento de tableros"
const db = require('../src/db');
const config = require('../src/config');
const { RUBROS } = require('../src/plantillas');
const { crearEmpresa } = require('../src/empresas');
const { crearInvitacion } = require('../src/whatsapp/onboarding');

const args = {};
process.argv.slice(2).forEach((a, i, arr) => { if (a.startsWith('--')) args[a.slice(2)] = arr[i + 1]; });

(async () => {
  config.validar();
  await require('../src/ajustes').preparar();
  if (!args.nombre) {
    console.log('Uso: --nombre "Mi Empresa" --rubro tecnico|salud|general --dueno "Nombre" --telefono 51XXXXXXXXX --pin 1234 [--descripcion "..."]');
    process.exit(1);
  }
  const e = await crearEmpresa({ nombre: args.nombre, rubro: args.rubro, descripcion: args.descripcion, slug: args.slug,
    dueno: args.dueno, telefono: args.telefono, pin: args.pin });
  console.log(`✔ Empresa "${e.nombre}" creada (id ${e.id}, ${RUBROS[e.rubro].etiqueta})`);
  console.log(`  Entra en ${config.baseUrl} con el teléfono del dueño y su PIN.`);
  console.log(`  Enlace para conectar su WhatsApp (válido 7 días):\n  ${crearInvitacion(e.id, 7)}`);
  console.log(`  Botón para su web: <script src="${config.baseUrl}/w/${e.slug}.js" async></script>`);
  await db.pool.end();
})().catch((e) => { console.error('✘', e.message); process.exit(1); });
