// Importa un chat exportado desde WhatsApp ("Más > Exportar chat"), para historial de más de 6 meses
// o cuando no se puede usar coexistencia. Acepta el .txt (Android) o el .zip (iPhone / con archivos).
const crypto = require('crypto');
const AdmZip = require('adm-zip');

// "12/08/24, 14:03 - Juan: hola"  |  "[12/08/24, 2:03:10 p. m.] Juan: hola"  |  "8/12/24 14:03 - Juan: hola"
const RE_LINEA = /^\[?(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4}),?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([ap])?\.?\s?m?\.?\]?\s*(?:-\s*)?(.*)$/i;
const RE_ADJUNTO = /(multimedia omitido|media omitted|imagen omitida|image omitted|video omitido|audio omitido|sticker omitido|documento omitido|\(archivo adjunto\)|<adjunto:)/i;

function textoDesdeArchivo(buf, nombre = '') {
  if (/\.zip$/i.test(nombre) || (buf[0] === 0x50 && buf[1] === 0x4b)) {
    const zip = new AdmZip(buf);
    const e = zip.getEntries().find((x) => /\.txt$/i.test(x.entryName));
    if (!e) throw new Error('El .zip no tiene el archivo de texto del chat');
    return e.getData().toString('utf8');
  }
  return buf.toString('utf8');
}

function parsearChat(texto) {
  const limpio = texto.replace(/\r/g, '').replace(/[‎‏‪-‮]/g, '').replace(/[  ]/g, ' ');
  const brutos = [];
  for (const linea of limpio.split('\n')) {
    const m = RE_LINEA.exec(linea);
    if (m) {
      const resto = m[8];
      const dos = resto.indexOf(': ');
      if (dos <= 0) { brutos.push({ sistema: true, m }); continue; }   // mensajes del sistema (cifrado, cambios…)
      brutos.push({ m, autor: resto.slice(0, dos).trim(), texto: resto.slice(dos + 2) });
    } else if (brutos.length && !brutos[brutos.length - 1].sistema && linea.length) {
      brutos[brutos.length - 1].texto += '\n' + linea;               // continuación de un mensaje de varias líneas
    }
  }
  const validos = brutos.filter((b) => !b.sistema);
  // ¿día/mes o mes/día? En Perú es día/mes; solo se cambia si los datos lo exigen.
  const mesDia = validos.some((b) => Number(b.m[2]) > 12) && !validos.some((b) => Number(b.m[1]) > 12);
  return validos.map((b) => {
    const [, a, bb, anio, h, min, seg, ampm] = b.m;
    const dia = Number(mesDia ? bb : a);
    const mes = Number(mesDia ? a : bb);
    let hora = Number(h);
    if (ampm) {
      const pm = ampm.toLowerCase() === 'p';
      if (pm && hora < 12) hora += 12;
      if (!pm && hora === 12) hora = 0;
    }
    const y = Number(anio) < 100 ? 2000 + Number(anio) : Number(anio);
    const p2 = (n) => String(n).padStart(2, '0');
    const local = `${y}-${p2(mes)}-${p2(dia)}T${p2(hora)}:${p2(min)}:${p2(seg || 0)}`;
    const adjunto = RE_ADJUNTO.test(b.texto);
    return { autor: b.autor, texto: adjunto ? '📎 Archivo (importado)' : b.texto.trim(), local, tipo: adjunto ? 'media_placeholder' : 'text' };
  });
}

const normal = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');

/**
 * Decide quién es el cliente. nombresCliente: nombres conocidos del contacto (agenda, perfil, número).
 * Devuelve { participantes, cliente } — cliente null si no se puede decidir (la app pregunta).
 */
function identificarCliente(mensajes, nombresCliente, yo) {
  const participantes = [...new Set(mensajes.map((m) => m.autor))];
  if (yo) return { participantes, cliente: participantes.find((p) => p !== yo) || null };
  const claves = nombresCliente.map(normal).filter((x) => x.length >= 3);
  const coincide = participantes.filter((p) => claves.some((k) => normal(p).includes(k) || k.includes(normal(p))));
  return { participantes, cliente: coincide.length === 1 ? coincide[0] : null };
}

function aMensajes(mensajes, contactoId, cliente, offset = '-05:00') {
  return mensajes.map((m) => {
    const enviado = new Date(`${m.local}${offset}`).toISOString();
    const huella = crypto.createHash('sha1').update(`${contactoId}|${m.local}|${m.autor}|${m.texto}`).digest('hex').slice(0, 24);
    return { wamid: `imp:${huella}`, direccion: m.autor === cliente ? 'entrante' : 'saliente', via: 'importado',
      tipo: m.tipo, texto: m.texto, media: null, enviado_en: enviado };
  });
}

module.exports = { textoDesdeArchivo, parsearChat, identificarCliente, aMensajes };
