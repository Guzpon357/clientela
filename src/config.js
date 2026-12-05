// Configuración desde variables de entorno (.env lo carga docker compose o scripts/env.js)
require('./env');

function req(nombre) {
  const v = process.env[nombre];
  if (!v) throw new Error(`Falta la variable de entorno ${nombre}`);
  return v;
}

const c = {
  nombreApp: process.env.NOMBRE_APP || 'Clientela',
  puerto: Number(process.env.PORT || 3000),
  baseUrl: (process.env.BASE_URL || (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : 'http://localhost:3000')).replace(/\/$/, ''),
  enVercel: !!process.env.VERCEL,
  adminToken: process.env.ADMIN_TOKEN || '',        // panel /admin.html para dar de alta empresas
  cronSecret: process.env.CRON_SECRET || '',
  databaseUrl: process.env.DATABASE_URL || 'postgres://clientela:clientela@localhost:5432/clientela',
  secreto: process.env.SECRETO || '',
  cookieSegura: process.env.COOKIE_SEGURA !== 'false',
  meta: {
    appId: process.env.META_APP_ID || '',
    appSecret: process.env.META_APP_SECRET || '',
    configId: process.env.META_CONFIG_ID || '',          // configuración de Embedded Signup
    verifyToken: process.env.META_VERIFY_TOKEN || '',
    graphBase: (process.env.GRAPH_API_BASE || 'https://graph.facebook.com').replace(/\/$/, ''),
    graphVersion: process.env.GRAPH_API_VERSION || 'v25.0',
  },
  ia: {
    // Con OPENAI_API_KEY se usa OpenAI directo; sin ella, en Vercel se usa AI Gateway con el token OIDC del proyecto.
    apiKey: process.env.OPENAI_API_KEY || '',
    baseUrl: (process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/$/, ''),
    modelo: process.env.OPENAI_MODEL || 'gpt-5-mini',
    gatewayUrl: (process.env.AI_GATEWAY_URL || 'https://ai-gateway.vercel.sh/v1').replace(/\/$/, ''),
    gatewayKey: process.env.AI_GATEWAY_API_KEY || '',
    modeloGateway: process.env.IA_MODELO_GATEWAY || 'openai/gpt-5-mini',
    modeloGatewayGratis: process.env.IA_MODELO_GATEWAY_GRATIS || 'google/gemini-2.5-flash-lite',
    esperaMin: Number(process.env.IA_ESPERA_MIN || 10),   // re-analiza un chat activo como máximo cada N min
    esperaNuevoSeg: Number(process.env.IA_ESPERA_NUEVO_SEG || 120), // contacto nuevo: lo ordena a los N segundos
    esperaHistorialSeg: Number(process.env.IA_ESPERA_HISTORIAL_SEG || 45),      // tras el último bloque del historial
    esperaHistorialParcialSeg: Number(process.env.IA_ESPERA_HISTORIAL_PARCIAL_SEG || 600), // si Meta no llega al 100 %
    maxMensajes: Number(process.env.IA_MAX_MENSAJES || 80),
  },
  trabajadores: Number(process.env.TRABAJADORES || 3),
  zona: process.env.ZONA_HORARIA || 'America/Lima',
};

// SECRETO puede venir del entorno o generarse y guardarse en la base (src/ajustes.js).
c.validar = () => {
  if (c.secreto && c.secreto.length < 24) throw new Error('SECRETO debe tener al menos 24 caracteres');
};
c.tokenInterno = '';   // lo carga src/ajustes.js (autollamada de la cola)
c.adminHash = '';      // sha256 de la clave del panel, si se cambió desde el panel
c.req = req;
module.exports = c;
