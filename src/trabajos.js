// Quién procesa la cola:
//  - En un servidor normal (Docker/PC): trabajadores permanentes (iniciarTrabajadores).
//  - En Vercel (sin procesos permanentes): cada webhook o uso de la app dispara un "drenaje" en segundo plano
//    con waitUntil; si queda trabajo, la función se vuelve a llamar a sí misma; y un cron diario barre lo pendiente.
const config = require('./config');
const db = require('./db');
const { drenar } = require('./cola');

let manejadores = null;
function obtenerManejadores() {
  if (!manejadores) {
    const { procesarWebhook } = require('./whatsapp/procesar');
    const { analizarContacto, analizarTodos } = require('./ia/analizar');
    const onboarding = require('./whatsapp/onboarding');
    manejadores = {
      procesar_webhook: (p) => procesarWebhook(p.id),
      analizar_contacto: analizarContacto,
      analizar_todos: analizarTodos,
      pedir_historial: onboarding.pedirHistorial,
    };
  }
  return manejadores;
}

let drenando = null;
async function drenarYEncadenar() {
  const r = await drenar(obtenerManejadores(), { hastaMs: 240000, paralelo: 4 });
  const token = config.cronSecret || config.tokenInterno;
  if (r.quedan > 0 && token) {
    // queda trabajo: arranca otra invocación que siga (responde al instante y sigue en segundo plano)
    await fetch(`${config.baseUrl}/api/cron/cola`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(5000) })
      .catch(() => {});
  }
  return r;
}

// Barrido corto (llamadas sin clave): solo lo que ya está listo, máximo 60 s, sin encadenar
async function drenarCorto() {
  const listo = await db.uno(`SELECT 1 FROM cola WHERE estado = 'pendiente' AND ejecutar_en <= now() LIMIT 1`);
  if (!listo) return { hechos: 0, quedan: 0 };
  return drenar(obtenerManejadores(), { hastaMs: 60000, paralelo: 2 });
}

// Llamar después de responder: en Vercel mantiene viva la función mientras procesa
function programarDrenaje(retrasoMs = 0) {
  if (!config.enVercel || drenando) return;
  drenando = (async () => {
    if (retrasoMs) await new Promise((r) => setTimeout(r, retrasoMs)); // deja que la petición encole su trabajo
    const pend = await db.uno(`SELECT 1 FROM cola WHERE estado = 'pendiente' LIMIT 1`);
    if (pend) await drenarYEncadenar();
  })().catch((e) => console.error('[drenaje]', e.message)).finally(() => { drenando = null; });
  require('@vercel/functions').waitUntil(drenando);
}

// Tareas que siguen después de responder (en Vercel hay que avisar con waitUntil o se cortan)
function enSegundoPlano(promesa) {
  const p = Promise.resolve(promesa).catch((e) => console.error('[fondo]', e.message));
  if (config.enVercel) require('@vercel/functions').waitUntil(p);
  return p;
}

module.exports = { obtenerManejadores, programarDrenaje, drenarYEncadenar, drenarCorto, enSegundoPlano };
