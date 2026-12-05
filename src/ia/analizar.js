// Lee la conversación de un contacto y completa su ficha: tipo, datos, trabajos, resumen, carpeta y seguimiento.
// Lo que una persona editó a mano (campos_manuales / carpeta_confirmada) no se pisa.
const db = require('../db');
const config = require('../config');
const { encolar } = require('../cola');

const ESTADOS_TRABAJO = ['consulta', 'cotizado', 'aceptado', 'en_curso', 'terminado', 'cobrado', 'perdido'];
const TIPOS = ['cliente', 'posible_cliente', 'proveedor', 'personal', 'otro'];

function fechaLocal(d, zona = config.zona) {
  return new Intl.DateTimeFormat('es-PE', { timeZone: zona, day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })
    .format(new Date(d)).replace(',', '');
}
function hoyISO(zona = config.zona) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: zona }).format(new Date());
}

// Últimos mensajes en formato compacto, sin pasar de ~14 000 caracteres
function transcripcion(mensajes, max = 14000) {
  const lineas = mensajes.map((m) => `[${fechaLocal(m.enviado_en)}] ${m.direccion === 'entrante' ? 'Contacto' : 'Negocio'}: ${String(m.texto || `[${m.tipo}]`).slice(0, 600).replace(/\n+/g, ' ')}`);
  const out = [];
  let total = 0;
  for (let i = lineas.length - 1; i >= 0; i--) {
    total += lineas[i].length + 1;
    if (total > max) break;
    out.unshift(lineas[i]);
  }
  return out.join('\n');
}

const nul = (t) => ({ type: [t, 'null'] });
function esquema(carpetas) {
  return {
    type: 'object', additionalProperties: false,
    required: ['tipo', 'nombre', 'empresa', 'direccion', 'distrito', 'email', 'resumen', 'trabajos', 'carpeta', 'seguimiento', 'pendiente_responder'],
    properties: {
      tipo: { type: 'string', enum: TIPOS },
      nombre: nul('string'), empresa: nul('string'), direccion: nul('string'), distrito: nul('string'), email: nul('string'),
      resumen: { type: 'string' },
      trabajos: {
        type: 'array',
        items: {
          type: 'object', additionalProperties: false, required: ['descripcion', 'estado', 'monto', 'moneda', 'fecha'],
          properties: {
            descripcion: { type: 'string' }, estado: { type: 'string', enum: ESTADOS_TRABAJO },
            monto: nul('number'), moneda: { type: ['string', 'null'], enum: ['PEN', 'USD', null] }, fecha: nul('string'),
          },
        },
      },
      carpeta: { type: 'string', enum: carpetas.map((c) => c.nombre) },
      seguimiento: {
        type: 'object', additionalProperties: false, required: ['fecha', 'motivo'],
        properties: { fecha: nul('string'), motivo: nul('string') },
      },
      pendiente_responder: { type: 'boolean' },
    },
  };
}

function prompt(empresa, carpetas, contacto, mensajes) {
  const sistema = `Organizas la cartera de clientes de "${empresa.nombre}"${empresa.descripcion ? ` (${empresa.descripcion})` : ''}.
Lees la conversación de WhatsApp entre el negocio y un contacto y completas su ficha. Reglas:
- Usa solo lo que aparece en la conversación o en los nombres dados. Si un dato no aparece, devuelve null. No inventes.
- nombre: nombre y apellido reales del contacto si se pueden saber (puede venir de cómo lo guardó el negocio en su agenda).
- empresa: empresa del contacto si menciona una (no la del negocio).
- resumen: 1 o 2 frases en español: qué necesitaba, qué se hizo o cotizó y en qué quedó. Máximo 280 caracteres.
- trabajos: cada servicio, reparación o venta conversada, del más antiguo al más reciente. monto como número (sin símbolo); moneda PEN para soles y USD para dólares.
- carpeta: la que mejor describe la situación ACTUAL del contacto según el último estado de la conversación.
- seguimiento: solo si hay algo concreto pendiente (cotización sin respuesta: 3 a 5 días después del último mensaje; pago prometido para una fecha; mantenimiento periódico mencionado). Fecha AAAA-MM-DD, nunca antes de hoy. Si no hay nada, ambos null.
- pendiente_responder: true si el último mensaje es del contacto y espera una respuesta del negocio.
Hoy es ${hoyISO()}.`;
  const usuario = `CARPETAS DISPONIBLES:
${carpetas.map((c) => `- ${c.nombre}: ${c.descripcion || ''}`).join('\n')}

CONTACTO: número +${contacto.wa_id}; guardado en la agenda como "${contacto.nombre_agenda || '-'}"; nombre de perfil "${contacto.nombre_perfil || '-'}".

CONVERSACIÓN (más reciente al final):
${transcripcion(mensajes)}`;
  return [{ role: 'system', content: sistema }, { role: 'user', content: usuario }];
}

// Proveedor de IA:
//  1) OPENAI_API_KEY → OpenAI (o cualquier API compatible con OPENAI_BASE_URL)
//  2) AI_GATEWAY_API_KEY, o estando en Vercel → Vercel AI Gateway (en Vercel usa el token OIDC del proyecto: sin claves)
let modeloGatewayActivo = null; // si el modelo elegido no está en el plan gratis, se cambia al de respaldo

async function proveedorIA() {
  if (config.ia.apiKey) return { url: config.ia.baseUrl, token: config.ia.apiKey, modelo: config.ia.modelo, nombre: 'OpenAI' };
  const modelo = modeloGatewayActivo || config.ia.modeloGateway;
  if (config.ia.gatewayKey) return { url: config.ia.gatewayUrl, token: config.ia.gatewayKey, modelo, nombre: 'AI Gateway' };
  if (config.enVercel) {
    const { getVercelOidcToken } = require('@vercel/oidc');
    return { url: config.ia.gatewayUrl, token: await getVercelOidcToken(), modelo, nombre: 'AI Gateway' };
  }
  throw new Error('Falta configurar la IA (clave de OpenAI en el panel, OPENAI_API_KEY o AI_GATEWAY_API_KEY)');
}

async function pedir(p, messages, schema) {
  const cuerpo = { model: p.modelo, messages, response_format: { type: 'json_schema', json_schema: { name: 'ficha_contacto', strict: true, schema } } };
  if (/^(openai\/)?(gpt-5|o\d)/.test(p.modelo)) cuerpo.reasoning_effort = 'low';
  const r = await fetch(`${p.url}/chat/completions`, {
    method: 'POST', signal: AbortSignal.timeout(90000),
    headers: { Authorization: `Bearer ${p.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(cuerpo),
  });
  const d = await r.json().catch(() => ({}));
  return { r, d };
}

async function llamarModelo(messages, schema) {
  let p = await proveedorIA();
  let { r, d } = await pedir(p, messages, schema);
  const msgError = () => (d.error && (d.error.message || d.error.type)) || '';
  if (!r.ok && p.nombre === 'AI Gateway' && r.status === 403 && /free/i.test(msgError()) && p.modelo !== config.ia.modeloGatewayGratis) {
    modeloGatewayActivo = config.ia.modeloGatewayGratis;   // plan gratis: usa un modelo incluido
    p = { ...p, modelo: modeloGatewayActivo };
    ({ r, d } = await pedir(p, messages, schema));
  }
  if (!r.ok) throw new Error(`${p.nombre} ${r.status}: ${msgError()}`);
  const msg = d.choices && d.choices[0] && d.choices[0].message;
  if (!msg || msg.refusal) throw new Error('El modelo no devolvió la ficha');
  return JSON.parse(String(msg.content).replace(/^```(?:json)?\s*|\s*```$/g, ''));
}

const vacio = (v) => v == null || String(v).trim() === '';

// moverConfirmados: con mensajes nuevos la IA puede cambiar de carpeta aunque el dueño la haya confirmado
// (el cambio vuelve a "Por revisar" para que lo vea). Si es false, solo deja una sugerencia.
async function aplicar(contacto, f, carpetas, moverConfirmados = true) {
  const man = new Set(contacto.campos_manuales || []);
  const valor = (campo, nuevo) => (man.has(campo) ? contacto[campo] : (vacio(nuevo) ? contacto[campo] : String(nuevo).trim()));
  const carpeta = carpetas.find((c) => c.nombre === f.carpeta) || null;
  const cambia = carpeta && carpeta.id !== contacto.carpeta_id;
  const puedeMover = !contacto.carpeta_confirmada || moverConfirmados;
  const carpetaId = cambia && puedeMover ? carpeta.id : contacto.carpeta_id;
  const sugerida = cambia && !puedeMover ? carpeta.id : null;
  const confirmada = cambia && puedeMover ? false : contacto.carpeta_confirmada;
  const datos = { ...(contacto.datos || {}), trabajos: f.trabajos || [], distrito: f.distrito || (contacto.datos || {}).distrito || null,
    pendiente_responder: !!f.pendiente_responder };
  await db.tx(async (cl) => {
    await cl.query(`
      UPDATE contactos SET tipo = $2, nombre = $3, empresa_cliente = $4, direccion = $5, email = $6, resumen = $7, datos = $8,
        carpeta_id = $9, carpeta_sugerida_id = $10, carpeta_confirmada = $12, ia_estado = 'listo', ia_mensajes_vistos = $11,
        ia_actualizado_en = now(), actualizado_en = now()
      WHERE id = $1`,
    [contacto.id, man.has('tipo') ? contacto.tipo : f.tipo, valor('nombre', f.nombre), valor('empresa_cliente', f.empresa),
      valor('direccion', f.direccion), valor('email', f.email), f.resumen || contacto.resumen, datos, carpetaId, sugerida,
      contacto.mensajes_total, confirmada]);
    const s = f.seguimiento || {};
    if (s.fecha && /^\d{4}-\d{2}-\d{2}$/.test(s.fecha) && s.fecha >= hoyISO() && s.motivo) {
      // un solo seguimiento automático pendiente por contacto (se actualiza)
      const r = await cl.query(`UPDATE seguimientos SET fecha = $3, nota = $4 WHERE empresa_id = $1 AND contacto_id = $2 AND origen = 'ia' AND NOT hecho RETURNING id`,
        [contacto.empresa_id, contacto.id, s.fecha, s.motivo]);
      if (!r.rowCount) {
        await cl.query(`INSERT INTO seguimientos (empresa_id, contacto_id, fecha, nota, origen) VALUES ($1,$2,$3,$4,'ia')`,
          [contacto.empresa_id, contacto.id, s.fecha, s.motivo]);
      }
    }
  });
}

async function analizarContacto({ contacto_id: id, forzar }) {
  const contacto = await db.uno(`SELECT * FROM contactos WHERE id = $1`, [id]);
  if (!contacto || !contacto.mensajes_total) return;
  if (!forzar && contacto.ia_estado === 'listo' && contacto.ia_mensajes_vistos >= contacto.mensajes_total) return; // nada nuevo
  const empresa = await db.uno(`SELECT * FROM empresas WHERE id = $1`, [contacto.empresa_id]);
  const carpetas = (await db.q(`SELECT * FROM carpetas WHERE empresa_id = $1 ORDER BY orden, id`, [contacto.empresa_id])).rows;
  if (!carpetas.length) return;
  const mensajes = (await db.q(
    `SELECT * FROM (SELECT * FROM mensajes WHERE contacto_id = $1 ORDER BY enviado_en DESC LIMIT $2) x ORDER BY enviado_en`,
    [id, config.ia.maxMensajes])).rows;
  try {
    const ficha = await llamarModelo(prompt(empresa, carpetas, contacto, mensajes), esquema(carpetas));
    await aplicar(contacto, ficha, carpetas, (empresa.config || {}).ia_mueve_confirmados !== false);
  } catch (e) {
    await db.q(`UPDATE contactos SET ia_estado = 'error' WHERE id = $1 AND ia_estado <> 'listo'`, [id]);
    throw e;
  }
}

// Al terminar el historial: encola el análisis de todos los contactos con mensajes nuevos
async function analizarTodos(_p, trabajo) {
  const r = await db.q(`
    SELECT id FROM contactos WHERE empresa_id = $1 AND mensajes_total > 0
      AND (ia_estado <> 'listo' OR mensajes_total > ia_mensajes_vistos) ORDER BY ultimo_mensaje_en DESC NULLS LAST`, [trabajo.empresa_id]);
  for (const [i, c] of r.rows.entries()) {
    await encolar('analizar_contacto', trabajo.empresa_id, { contacto_id: c.id }, { clave: `analizar:${c.id}`, reprogramar: true, enSegundos: Math.floor(i / 5) });
  }
}

module.exports = { llamarModelo, proveedorIA, transcripcion, esquema, prompt, aplicar, analizarContacto, analizarTodos, hoyISO };
