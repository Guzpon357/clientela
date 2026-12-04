const path = require('path');
const express = require('express');
const config = require('./config');
const db = require('./db');
const webhook = require('./whatsapp/webhook');
const onboarding = require('./whatsapp/onboarding');
const { iniciarTrabajadores } = require('./cola');
const { obtenerManejadores, programarDrenaje, drenarYEncadenar, drenarCorto } = require('./trabajos');
const { cargarAjustes } = require('./ajustes');
const { asegurarEsquema, hayBaseDeDatos } = require('./esquema');
const { soloDigitos } = require('./seguridad');

config.validar();
const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);

app.use((req, res, next) => {
  res.set('X-Content-Type-Options', 'nosniff').set('Referrer-Policy', 'same-origin');
  next();
});

// Antes de cualquier ruta con datos: base de datos, tablas (se crean solas) y ajustes (claves, conexión con Meta)
app.use(async (req, res, next) => {
  const necesitaBase = req.method !== 'GET' || /^\/(api\/|salud|w\/|webhooks\/)/.test(req.path);
  if (!necesitaBase) return next(); // archivos de la app
  if (!hayBaseDeDatos()) return res.status(503).json({ error: 'Falta conectar la base de datos (DATABASE_URL)' });
  try { await asegurarEsquema(); await cargarAjustes(); next(); } catch (e) { next(e); }
});

// Webhook de Meta: GET para verificarlo; POST firmado con el cuerpo crudo (va antes del parser JSON)
app.get('/webhooks/whatsapp', webhook.verificar);
app.post('/webhooks/whatsapp', express.raw({ type: '*/*', limit: '50mb' }), webhook.recibir);

// Cron diario de Vercel y autollamada de la cola. Con clave: trabajo completo; sin clave (el cron de Vercel
// cuando no hay CRON_SECRET): solo un barrido corto, que no hace nada si la cola está vacía.
app.get('/api/cron/cola', (req, res) => {
  const dada = (req.get('authorization') || '').replace(/^Bearer\s+/i, '');
  const conClave = !!dada && [config.cronSecret, config.tokenInterno].some((c) => c && c === dada);
  const trabajo = (conClave ? drenarYEncadenar() : drenarCorto()).catch((e) => console.error('[cron]', e.message));
  if (config.enVercel) require('@vercel/functions').waitUntil(trabajo);
  res.status(202).json({ ok: true });
});

app.use(express.json({ limit: '1mb' }));
app.get('/salud', async (req, res) => {
  await db.q('SELECT 1');
  res.json({ ok: true, url: config.baseUrl });
});
// Cada uso de la app aprovecha para avanzar la cola (en Vercel no hay trabajadores permanentes)
app.use('/api', (req, res, next) => { programarDrenaje(1000); next(); });
app.get('/api/onboarding/config', onboarding.configuracion);
app.post('/api/onboarding/finalizar', onboarding.finalizar);
app.use('/api/admin', require('./admin'));
app.use('/api', require('./api'));

// Botón de WhatsApp para la web de cada empresa: <script src="https://APP/w/SLUG.js" async></script>
app.get('/w/:slug.js', async (req, res) => {
  const e = await db.uno(`SELECT e.nombre, e.config, cw.telefono FROM empresas e
    LEFT JOIN cuentas_whatsapp cw ON cw.empresa_id = e.id WHERE e.slug = $1 AND e.activa ORDER BY cw.id LIMIT 1`, [req.params.slug]);
  res.type('application/javascript').set('Cache-Control', 'public, max-age=600');
  if (!e || !e.telefono) return res.send('/* sin WhatsApp conectado */');
  const w = (e.config && e.config.widget) || {};
  const tel = soloDigitos(w.telefono || e.telefono);
  const texto = w.texto || `Hola, vi su página web y quisiera información.`;
  res.send(`(function(){var a=document.createElement('a');a.href='https://wa.me/${tel}?text='+encodeURIComponent(${JSON.stringify(texto)});
a.target='_blank';a.rel='noopener';a.setAttribute('aria-label','Escríbenos por WhatsApp');
a.style.cssText='position:fixed;right:18px;bottom:18px;width:60px;height:60px;border-radius:50%;background:#25d366;box-shadow:0 4px 14px rgba(0,0,0,.25);display:flex;align-items:center;justify-content:center;z-index:2147483000';
a.innerHTML='<svg width="32" height="32" viewBox="0 0 32 32" fill="#fff"><path d="M16 3C9 3 3.3 8.6 3.3 15.6c0 2.5.7 4.9 2 7L3 29l6.6-2.2a12.7 12.7 0 0 0 6.4 1.7c7 0 12.7-5.7 12.7-12.7S23 3 16 3zm0 23.2c-2 0-4-.6-5.7-1.6l-.4-.2-3.9 1.3 1.3-3.8-.3-.4a10.5 10.5 0 1 1 9 4.7zm5.8-7.8c-.3-.2-1.9-.9-2.2-1s-.5-.2-.7.2-.8 1-1 1.2-.4.2-.7 0a8.6 8.6 0 0 1-4.3-3.7c-.3-.6.3-.5.9-1.7.1-.2 0-.4 0-.5l-1-2.4c-.3-.6-.5-.5-.7-.5h-.6c-.2 0-.6.1-.9.4s-1.2 1.1-1.2 2.8 1.2 3.2 1.4 3.4c.2.2 2.4 3.6 5.7 5 2.1.9 2.9 1 4 .8.6-.1 1.9-.8 2.2-1.5.3-.7.3-1.3.2-1.5-.1-.1-.3-.2-.6-.3z"/></svg>';
document.body.appendChild(a);})();`);
});

// La app del celular (PWA)
app.use(express.static(path.join(__dirname, '..', 'public'), { maxAge: '1h', index: 'index.html' }));

app.use((err, req, res, _next) => {
  console.error('[error]', req.method, req.path, err.message);
  res.status(500).json({ error: 'Error interno' });
});

if (require.main === module) {
  app.listen(config.puerto, () => console.log(`${config.nombreApp} en ${config.baseUrl} (puerto ${config.puerto})`));
  asegurarEsquema().then(() => cargarAjustes(true)).then(() => iniciarTrabajadores(obtenerManejadores(), config.trabajadores))
    .catch((e) => { console.error('✘ Base de datos:', e.message); process.exit(1); });
}

module.exports = app;
