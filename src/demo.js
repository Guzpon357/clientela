// Empresa de DEMOSTRACIÓN con clientes ficticios ya ordenados (sin WhatsApp ni IA).
// Sirve para enseñarle la app a un cliente antes de conectar su número. Entra con 51900000000 / PIN 1234.
const db = require('./db');
const config = require('./config');
const { crearEmpresa } = require('./empresas');
const { upsertContacto, guardarMensaje } = require('./whatsapp/procesar');

const TEL = '51900000000';
const hace = (dias, horas = 0) => new Date(Date.now() - dias * 86400000 - horas * 3600000).toISOString();
const fecha = (d) => { const x = new Date(new Intl.DateTimeFormat('en-CA', { timeZone: config.zona }).format(new Date()) + 'T12:00:00Z'); x.setUTCDate(x.getUTCDate() + d); return x.toISOString().slice(0, 10); };

// [wa, agenda, nombre, empresa, carpeta, confirmada, tipo, resumen, trabajos, mensajes [quien, díasAtrás, texto], seguimiento [días, nota]]
const T = (descripcion, estado, monto, f) => ({ descripcion, estado, monto, moneda: monto ? 'PEN' : null, fecha: f || null });
const CLIENTES = [
  ['51987100001', 'Pedro tablero Textil', 'Pedro Ramírez', 'Textil Lima SAC', 'Cotización enviada', true, 'cliente',
    'Pidió revisar el tablero general de la planta; se cotizó cambio de llaves y cableado por S/ 1,200. Aún no confirma.',
    [T('Revisión y cambio de tablero general', 'cotizado', 1200)],
    [['c', 6, 'Ingeniero buenas, el tablero de la planta se está calentando, me puede revisar?'], ['n', 6, 'Claro Pedro, mañana a las 9 paso'],
      ['n', 5, 'Ya revisé: hay que cambiar 3 llaves y parte del cableado. Todo sale S/ 1,200 con materiales'], ['c', 5, 'Ok déjeme consultarlo con gerencia']],
    [0, 'Preguntar si gerencia aprobó la cotización']],
  ['51987100002', 'Molinera del Sur Carla', 'Carla Torres', 'Molinera del Sur', 'Cotización enviada', false, 'cliente',
    'Rebobinado de motor trifásico de 15 HP; cotizado S/ 2,500 con 10 días de entrega.',
    [T('Rebobinado motor trifásico 15 HP', 'cotizado', 2500)],
    [['c', 3, 'Buenas tardes, me recomendaron con usted. Tenemos un motor de 15 HP quemado'], ['n', 3, 'Mándeme foto de la placa por favor'],
      ['c', 3, '📷 Foto'], ['n', 2, 'El rebobinado sale S/ 2,500, entrega en 10 días']], [2, 'Llamar a Carla por el motor de 15 HP']],
  ['51987100003', 'Hotel Los Andes', 'Martín Vega', 'Hotel Los Andes', 'Trabajo en curso', true, 'cliente',
    'Mantenimiento de pozo a tierra y medición; se empezó el lunes, falta entregar el certificado.',
    [T('Mantenimiento de pozo a tierra + certificado', 'en_curso', 950)],
    [['c', 12, 'Necesitamos el certificado de pozo a tierra para Defensa Civil'], ['n', 12, 'Le hago mantenimiento y medición: S/ 950'],
      ['c', 11, 'Aprobado, ¿cuándo puede?'], ['n', 4, 'Ya terminé la medición, el certificado se lo llevo el viernes']]],
  ['51987100004', 'Juan luminarias nave', 'Juan Mendoza', 'Almacenes JM', 'Trabajo en curso', true, 'cliente',
    'Instalación de 24 luminarias LED en la nave; avance al 60 %.',
    [T('Instalación de 24 luminarias LED', 'en_curso', 3200)],
    [['c', 9, 'Ingeniero, ¿ya llegaron las luminarias?'], ['n', 9, 'Sí, mañana empiezo'], ['c', 1, '¿Cómo va el avance?'], ['n', 1, 'Vamos 60 %, el jueves termino']]],
  ['51987100005', 'Sra Rosa panadería', 'Rosa Quispe', 'Panadería Santa Rosa', 'Por cobrar', true, 'cliente',
    'Rebobinado del motor de la amasadora terminado; dejó S/ 400 de adelanto, falta el saldo.',
    [T('Rebobinado motor amasadora', 'terminado', 800)],
    [['c', 25, 'Se quemó el motor de la amasadora'], ['n', 24, 'Listo el rebobinado, son S/ 800'], ['c', 24, 'Le adelanto 400 y el saldo la otra semana']],
    [-3, 'Cobrar saldo de S/ 400 a la Sra. Rosa']],
  ['51987100006', 'Grifo El Sol', 'Raúl Soto', 'Grifo El Sol', 'Por cobrar', false, 'cliente',
    'Cambio de luminarias de la isla de despacho terminado; factura de S/ 650 pendiente de pago.',
    [T('Cambio de luminarias isla de despacho', 'terminado', 650)],
    [['n', 15, 'Don Raúl, ya quedaron las luminarias. Le envío la factura por S/ 650'], ['c', 15, 'Gracias, a fin de mes le pago']]],
  ['51987100007', 'Colegio San José', 'Hno. Luis', 'Colegio San José', 'Clientes frecuentes', true, 'cliente',
    'Mantenimiento anual de tableros en vacaciones; pagado. Suele llamar cada diciembre.',
    [T('Mantenimiento anual de tableros', 'cobrado', 1800, '2026-01-15')],
    [['c', 160, 'Hermano Luis le saluda, como cada año el mantenimiento de tableros'], ['n', 160, 'Con gusto, la segunda semana de enero'], ['c', 150, 'Ya le depositamos, gracias']],
    [20, 'Ofrecer mantenimiento anual al Colegio San José']],
  ['51987100008', 'Restaurante El Fogón', 'Doña Mery', 'Restaurante El Fogón', 'Clientes frecuentes', true, 'cliente',
    'Reparó la campana extractora y el tablero de cocina; pagó al contado. Vuelve seguido.',
    [T('Reparación campana extractora', 'cobrado', 380)], [['c', 40, 'Se apagó la campana otra vez'], ['n', 40, 'Paso en la tarde'], ['c', 39, 'Gracias, le yapeé']]],
  ['51987100009', null, null, null, 'Nuevos', false, 'posible_cliente',
    'Llegó por la web; tiene un motor que no arranca y envió fotos.', [],
    [['c', 0.05, 'Hola, vi su página web y quisiera información.'], ['c', 0.04, 'Tengo un motor de bomba que no arranca']], null, 'Lucho', 'web'],
  ['51987100010', null, 'Elena Paredes', null, 'Nuevos', false, 'posible_cliente',
    'Pregunta cuánto cuesta instalar un pozo a tierra para su casa.', [],
    [['c', 0.3, 'Buenas, cuánto cuesta un pozo a tierra para casa?']]],
  ['51987100011', 'Distribuidora Andina cables', 'Distribuidora Andina', 'Distribuidora Andina', 'Proveedores', true, 'proveedor',
    'Proveedor de cables y tubería; envía lista de precios cada mes.', [],
    [['c', 30, 'Buen día, le paso la lista de precios de cable vulcanizado'], ['n', 30, 'Gracias, le pido 3 rollos de 2x10']]],
  ['51987100012', 'Ferretería Industrial Ate', 'Ferretería Industrial Ate', null, 'Proveedores', true, 'proveedor',
    'Ferretería donde compra llaves y contactores.', [], [['n', 8, '¿Tiene contactor de 32A?'], ['c', 8, 'Sí, a S/ 95']]],
  ['51987100013', 'Mamá', null, null, 'Personal y otros', true, 'personal', 'Familia.', [], [['c', 1, 'Hijito vienes a almorzar el domingo?'], ['n', 1, 'Sí mamá']]],
];

async function crearDemo() {
  const existe = await db.uno(`SELECT e.id FROM usuarios u JOIN empresas e ON e.id = u.empresa_id WHERE u.telefono = $1`, [TEL]);
  if (existe) await db.q(`DELETE FROM empresas WHERE id = $1`, [existe.id]);
  const e = await crearEmpresa({ nombre: 'Demo · Reparaciones Eléctricas', rubro: 'tecnico', slug: 'demo-reparaciones',
    descripcion: 'Reparaciones eléctricas industriales: tableros, motores, pozos a tierra y luminarias.', dueno: 'Demo', telefono: TEL, pin: '1234' });
  const carpetas = Object.fromEntries((await db.q(`SELECT id, nombre FROM carpetas WHERE empresa_id = $1`, [e.id])).rows.map((c) => [c.nombre, c.id]));
  await db.q(`INSERT INTO cuentas_whatsapp (empresa_id, phone_number_id, telefono, nombre_visible, coexistencia, contactos_sync, historial_sync, historial_progreso)
              VALUES ($1, 'DEMO_PN', '51900000000', 'Reparaciones Demo', true, 'recibido', 'completo', 100) ON CONFLICT (phone_number_id) DO UPDATE SET empresa_id = EXCLUDED.empresa_id`, [e.id]);
  let n = 0;
  for (const [wa, agenda, nombre, emp, carpeta, conf, tipo, resumen, trabajos, msgs, seg, perfil, origen] of CLIENTES) {
    await db.tx(async (cl) => {
      const ct = await upsertContacto(cl, e.id, wa, { nombreAgenda: agenda, nombrePerfil: perfil, origen: origen || 'historial' });
      for (const [i, [quien, dias, texto]] of msgs.entries()) {
        await guardarMensaje(cl, e.id, ct.id, { wamid: `demo_${wa}_${i}`, direccion: quien === 'c' ? 'entrante' : 'saliente',
          via: 'historial', tipo: 'text', texto, enviado_en: hace(dias, -i * 0.1) });
      }
      await cl.query(`UPDATE contactos SET nombre = $2, empresa_cliente = $3, carpeta_id = $4, carpeta_confirmada = $5, tipo = $6, resumen = $7,
        datos = $8, ia_estado = 'listo', ia_mensajes_vistos = mensajes_total, ia_actualizado_en = now(), origen = COALESCE($9, origen) WHERE id = $1`,
      [ct.id, nombre, emp, carpetas[carpeta], conf, tipo, resumen, { trabajos, pendiente_responder: msgs[msgs.length - 1][0] === 'c' }, origen || null]);
      if (seg) await cl.query(`INSERT INTO seguimientos (empresa_id, contacto_id, fecha, nota, origen) VALUES ($1,$2,$3,$4,'ia')`, [e.id, ct.id, fecha(seg[0]), seg[1]]);
    });
    n++;
  }
  return { clientes: n, telefono: TEL, pin: '1234', empresaId: e.id };
}

module.exports = { crearDemo, TEL };

