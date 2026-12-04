// Pruebas de funciones puras: node --test tests/unidad.test.js
process.env.SECRETO = process.env.SECRETO || 'secreto_de_prueba_muy_largo_1234567890';
const test = require('node:test');
const assert = require('node:assert/strict');
const p = require('../src/whatsapp/procesar');
const imp = require('../src/whatsapp/importar_txt');
const s = require('../src/seguridad');
const ia = require('../src/ia/analizar');

test('contenido de mensajes', () => {
  assert.deepEqual(p.resumirContenido({ type: 'text', text: { body: 'Hola' } }).texto, 'Hola');
  const img = p.resumirContenido({ type: 'image', image: { id: 'M1', caption: 'tablero quemado', mime_type: 'image/jpeg' } });
  assert.equal(img.texto, '📷 Foto — tablero quemado');
  assert.equal(img.media.id, 'M1');
  assert.equal(p.resumirContenido({ type: 'audio', audio: { id: 'A', voice: true } }).texto, '🎤 Nota de voz');
  assert.equal(p.resumirContenido({ type: 'document', document: { id: 'D', filename: 'cotizacion.pdf' } }).texto, '📄 Documento: cotizacion.pdf');
  assert.equal(p.resumirContenido({ type: 'reaction', reaction: { emoji: '👍' } }), null);
  assert.match(p.resumirContenido({ type: 'media_placeholder' }).texto, /no disponible/);
  assert.equal(p.resumirContenido({ type: 'interactive', interactive: { button_reply: { title: 'Sí' } } }).texto, 'Sí');
});

const HIST = {
  object: 'whatsapp_business_account',
  entry: [{ id: 'WABA1', changes: [{ field: 'history', value: {
    messaging_product: 'whatsapp', metadata: { display_phone_number: '51 999 000 111', phone_number_id: 'PN1' },
    history: [{ metadata: { phase: 1, chunk_order: 2, progress: 55 }, threads: [{ id: '51987654321', messages: [
      { from: '51987654321', id: 'h1', timestamp: '1760000000', type: 'text', text: { body: 'Buenas, cuánto por revisar un tablero?' }, history_context: { status: 'read' } },
      { from: '51999000111', id: 'h2', timestamp: '1760000300', type: 'text', text: { body: 'S/ 150 la visita' }, history_context: { status: 'read' } },
      { from: '51987654321', id: 'h3', timestamp: '1760000400', type: 'media_placeholder', history_context: { status: 'delivered' } },
    ] }] }],
  } }] }],
};

test('historial: dirección, progreso y rechazo', () => {
  const ev = p.extraerEventos(HIST);
  assert.equal(ev[0].campo, 'history');
  assert.equal(ev[0].pnid, 'PN1');
  const h = p.leerHistorial(ev[0].value);
  assert.equal(h.progreso, 55);
  assert.deepEqual(h.mensajes.map((m) => m.direccion), ['entrante', 'saliente', 'entrante']);
  assert.equal(h.mensajes[0].waId, '51987654321');
  const rech = p.leerHistorial({ history: [{ errors: [{ code: 2593109, title: 'History sync is turned off' }] }] });
  assert.equal(rech.rechazado, true);
  // formato "partner webhook" { event, data }
  const pw = p.extraerEventos({ id: 'x', event: 'smb_app_state_sync', data: { metadata: { phone_number_id: 'PN1' }, state_sync: [] } });
  assert.equal(pw[0].campo, 'smb_app_state_sync');
});

test('importar chat exportado (Android, iPhone, 12 h, multilínea)', () => {
  const android = [
    '12/08/24, 14:03 - Los mensajes y las llamadas están cifrados de extremo a extremo.',
    '12/08/24, 14:03 - Pedro Tablero Ate: Buenas tardes ingeniero',
    'necesito revisar un tablero',
    '12/08/24, 14:10 - Leo: Claro, mañana paso',
    '13/08/24, 9:15 - Pedro Tablero Ate: <Multimedia omitido>',
  ].join('\n');
  const a = imp.parsearChat(android);
  assert.equal(a.length, 3);
  assert.equal(a[0].texto, 'Buenas tardes ingeniero\nnecesito revisar un tablero');
  assert.equal(a[0].local, '2024-08-12T14:03:00');
  assert.equal(a[2].tipo, 'media_placeholder');
  const id = imp.identificarCliente(a, ['Pedro Tablero Ate', '51987654321'], null);
  assert.equal(id.cliente, 'Pedro Tablero Ate');
  const ms = imp.aMensajes(a, 7, id.cliente);
  assert.deepEqual(ms.map((m) => m.direccion), ['entrante', 'saliente', 'entrante']);
  assert.equal(ms[0].enviado_en, '2024-08-12T19:03:00.000Z');
  assert.equal(imp.aMensajes(a, 7, id.cliente)[0].wamid, ms[0].wamid); // reimportar no duplica

  const ios = '‎[3/11/24, 2:05:10 p. m.] Juan: hola\n[3/11/24, 2:06:00 p. m.] Yo: dime';
  const b = imp.parsearChat(ios);
  assert.equal(b.length, 2);
  assert.equal(b[0].local, '2024-11-03T14:05:10');
  assert.equal(imp.identificarCliente(b, ['Desconocido'], null).cliente, null); // no sabe: la app pregunta
  assert.equal(imp.identificarCliente(b, [], 'Yo').cliente, 'Juan');
  // formato mes/día detectado por los datos
  const us = imp.parsearChat('8/25/24, 10:00 - Ana: hi');
  assert.equal(us[0].local, '2024-08-25T10:00:00');
});

test('seguridad: cifrado, PIN y tokens firmados', () => {
  const c = s.cifrar('EAAG-token');
  assert.notEqual(c, 'EAAG-token');
  assert.equal(s.descifrar(c), 'EAAG-token');
  const h = s.hashPin('123456');
  assert.ok(s.verificarPin('123456', h));
  assert.ok(!s.verificarPin('654321', h));
  const t = s.firmar({ uid: 1 }, 60);
  assert.equal(s.verificarFirmado(t).uid, 1);
  assert.equal(s.verificarFirmado(t + 'x'), null);
  assert.equal(s.verificarFirmado(t, 'invitacion'), null); // otro uso, otra clave
  assert.equal(s.verificarFirmado(s.firmar({ uid: 1 }, -5)), null); // vencido
  const crudo = Buffer.from('{"a":1}');
  const firma = 'sha256=' + require('crypto').createHmac('sha256', 'app').update(crudo).digest('hex');
  assert.ok(s.firmaMetaValida(crudo, firma, 'app'));
  assert.ok(!s.firmaMetaValida(crudo, firma, 'otra'));
});

test('IA: esquema estricto y transcripción acotada', () => {
  const carpetas = [{ nombre: 'Nuevos' }, { nombre: 'Por cobrar' }];
  const e = ia.esquema(carpetas);
  assert.deepEqual(e.properties.carpeta.enum, ['Nuevos', 'Por cobrar']);
  assert.deepEqual(e.required.sort(), Object.keys(e.properties).sort()); // strict: todos requeridos
  const muchos = Array.from({ length: 500 }, (_, i) => ({ direccion: i % 2 ? 'saliente' : 'entrante', texto: 'x'.repeat(100), enviado_en: '2026-01-01T15:00:00Z', tipo: 'text' }));
  const t = ia.transcripcion(muchos, 5000);
  assert.ok(t.length <= 5000);
  assert.match(t.split('\n').at(-1), /^\[01\/01\/26 10:00\] Negocio:/);
});
