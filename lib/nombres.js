// lib/nombres.js — el nombre que el paciente tiene puesto en WhatsApp.
//
// Sirve para que un chat con el numero oculto ("CO.1539040588107391") se lea con
// un nombre. Llega por dos lados:
//   - con cada mensaje del paciente (profileName en el aviso de Zavu)  -> guardar()
//   - de la lista de contactos de Zavu, para los chats que ya existian -> sincronizar()
// Se guarda en Redis, en un mapa APARTE de los nombres que escribe el equipo
// (names:<NS>): el del equipo siempre manda y nunca se toca desde aqui.
//
// La bandeja se refresca cada 5 segundos, por eso /api/messages no le pregunta a
// Zavu por cada chat: lee de la memoria, y a Redis solo por los que falten.
// Nada de esto puede tumbar la lista ni demorar a Lia: si falla, no hay nombre.
const BS = require('./botstate');

const K_NOMBRES = 'wanames:' + BS.NS;
const K_SYNC = 'wanames:sync:' + BS.NS;
const ZAVU = 'https://api.zavu.dev/v1';
const SYNC_SEG = 3600;            // la lista de contactos se repasa maximo una vez por hora
const REINTENTO_SEG = 300;        // si Zavu fallo, se intenta otra vez a los 5 minutos
const MEM_MS = 10 * 60 * 1000;    // un nombre conocido se vuelve a leer cada 10 minutos
const FALTA_MS = 30 * 1000;       // uno que no aparecio, a los 30 segundos

// Deja el nombre presentable, o '' si no sirve como nombre (un telefono, el
// mismo codigo largo, o solo puntos y emojis).
function limpiar(v) {
  const s = String(v || '').normalize('NFC')
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, (x) => (x.includes('\u200d') ? '\u200d' : ' '))
    .replace(/\s+/g, ' ').trim();
  if (!/\p{L}/u.test(s)) return '';
  if (/^[A-Za-z]{2}\.\d{6,}$/.test(s)) return '';
  return Array.from(s).slice(0, 60).join('').trim();
}

function nombreDe(perfil, mostrado, usuario) {
  const u = String(usuario || '').replace(/^@/, '').trim();
  return limpiar(perfil) || limpiar(mostrado) || (u ? limpiar('@' + u) : '');
}

// Claves con las que se puede buscar a un contacto: su numero o codigo, y su id de Zavu.
function claves(idContacto, identificadores) {
  const out = new Set();
  for (const v of identificadores) { const k = BS.chatId(v); if (k) out.add(k); }
  if (idContacto) out.add('id:' + idContacto);
  return Array.from(out);
}

// ---- Guardar el nombre que viene en el aviso de un mensaje entrante ----
async function guardar(data) {
  const d = data || {}, wa = d.whatsapp || {};
  const nombre = nombreDe(d.profileName, '', wa.username);
  if (!nombre) return false;
  const pares = [];
  for (const k of claves(d.contactId, [d.from, wa.bsuid])) pares.push(k, nombre);
  if (!pares.length) return false;
  return !!(await BS.pipeline([['HSET', K_NOMBRES].concat(pares)]));
}

// ---- Traer los nombres de los chats que ya existian ----
let proximaSync = 0;
async function sincronizar() {
  if (Date.now() < proximaSync || !process.env.ZAVU_API_KEY) return null;
  proximaSync = Date.now() + REINTENTO_SEG * 1000;
  // Un solo repaso a la vez, aunque haya varias bandejas abiertas.
  const turno = await BS.pipeline([['SET', K_SYNC, '1', 'NX', 'EX', String(REINTENTO_SEG)]]);
  if (!turno || turno[0] !== 'OK') return null;

  const H = { Authorization: 'Bearer ' + process.env.ZAVU_API_KEY };
  let cursor = '', paginas = 0, guardados = 0;
  do {
    const r = await fetch(ZAVU + '/contacts?limit=100' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''), { headers: H });
    if (!r.ok) return guardados; // el turno vence solo en 5 minutos y se reintenta
    const d = await r.json();
    const pares = [];
    for (const c of ((d && d.items) || [])) {
      const wa = c.whatsapp || {};
      const nombre = nombreDe(c.profileName, c.displayName, wa.username);
      if (!nombre) continue;
      const ids = [c.primaryPhone, wa.bsuid].concat((c.channels || []).filter(x => x && x.channel === 'whatsapp').map(x => x.identifier));
      for (const k of claves(c.id, ids)) pares.push(k, nombre);
    }
    if (pares.length) {
      if (!(await BS.pipeline([['HSET', K_NOMBRES].concat(pares)]))) return guardados;
      guardados += pares.length / 2;
    }
    cursor = (d && d.nextCursor) || '';
    paginas++;
  } while (cursor && paginas < 60);

  await BS.pipeline([['SET', K_SYNC, '1', 'EX', String(SYNC_SEG)]]);
  proximaSync = Date.now() + SYNC_SEG * 1000;
  // Los que antes no aparecian se vuelven a buscar en el proximo refresco.
  for (const [k, v] of memoria) if (!v.n) memoria.delete(k);
  return guardados;
}

// ---- Leer: chats = [{ who, contactId, username }]  ->  [nombre o ''] ----
const memoria = new Map();
async function leer(chats) {
  const ahora = Date.now();
  const filas = chats.map(c => ({ ks: claves(c.contactId, [c.who]), u: c.username }));
  const faltan = new Set();
  for (const f of filas) for (const k of f.ks) {
    const m = memoria.get(k);
    if (!m || m.hasta < ahora) faltan.add(k);
  }
  if (faltan.size) {
    const lista = Array.from(faltan), cmds = [];
    for (let i = 0; i < lista.length; i += 500) cmds.push(['HMGET', K_NOMBRES].concat(lista.slice(i, i + 500)));
    const r = await BS.pipeline(cmds);
    if (r) {
      const vals = [].concat(...r.map((x, i) => (Array.isArray(x) ? x : new Array(cmds[i].length - 2).fill(null))));
      lista.forEach((k, i) => memoria.set(k, { n: vals[i] || '', hasta: ahora + (vals[i] ? MEM_MS : FALTA_MS) }));
    }
  }
  return filas.map(f => {
    for (const k of f.ks) { const m = memoria.get(k); if (m && m.n) return m.n; }
    return nombreDe('', '', f.u);
  });
}

module.exports = { limpiar, nombreDe, guardar, sincronizar, leer, K_NOMBRES };
