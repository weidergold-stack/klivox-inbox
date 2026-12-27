// lib/respuestas.js — anota lo que el equipo le responde a un paciente, y lo que
// el paciente escribe en los chats donde Lia no atiende.
//
// Se guarda en la base de Lia (tabla aparte, que Lia no lee para escribirle a
// nadie) para que el resumen de la manana sepa a quien ya le contestaron.
// Regla de oro: esto corre DESPUES de que el mensaje salio y nunca lo demora ni
// lo tumba. Si falla, solo se pierde la anotacion.
const BS = require('./botstate');

const pausa = (ms) => new Promise((ok) => setTimeout(ok, ms));

// Deja una tarea corriendo despues de contestar. En Vercel, waitUntil mantiene
// viva la funcion (es lo mismo que hace el paquete @vercel/functions). Donde no
// exista, devuelve false y quien llama decide cuanto esperar.
function despues(promesa) {
  try {
    const ctx = globalThis[Symbol.for('@vercel/request-context')];
    const c = ctx && ctx.get && ctx.get();
    if (c && typeof c.waitUntil === 'function') { c.waitUntil(promesa); return true; }
  } catch (_) {}
  return false;
}

// ¿Quien mando este envio? La pagina de la bandeja siempre trae su propio
// origen; otro programa que use /api/send no lo trae.
function viaDe(req) {
  const h = (req && req.headers) || {};
  try {
    if (h.origin && new URL(h.origin).host === h.host) return 'bandeja';
  } catch (_) {}
  return 'otro_sistema';
}

// Anota la respuesta. Un reintento: la clave evita que quede dos veces.
async function anotar(to, datos) {
  let r = await BS.lia('respuesta', to, datos, 5000);
  if (!r || r.ok === false) r = await BS.lia('respuesta', to, datos, 5000);
  return !!(r && r.ok);
}

// WhatsApp puede rechazar un mensaje segundos despues de aceptarlo (por ejemplo,
// pasadas las 24 horas). Sin esto figuraria como contestado alguien que no
// recibio nada.
async function revisarEntrega(to, clave, id) {
  if (!id) return;
  await pausa(6000);
  const r = await fetch('https://api.zavu.dev/v1/messages/' + encodeURIComponent(id), {
    headers: { Authorization: 'Bearer ' + process.env.ZAVU_API_KEY }
  });
  if (!r.ok) return;
  const d = await r.json().catch(() => ({}));
  const m = (d && d.message) || d || {};
  if (m.status === 'failed') await BS.lia('respuesta_fallida', to, { clave }, 5000);
}

// Desde /api/send. Nunca lanza un error. Solo espera (poco) donde no hay waitUntil.
async function anotarEnvio(to, datos, id) {
  if (!BS.liaReady()) return;
  const tarea = anotar(to, datos)
    .then((ok) => (ok ? revisarEntrega(to, datos.clave, id) : null))
    .catch(() => {});
  if (!despues(tarea)) await Promise.race([tarea, pausa(1500)]);
}

// El paciente escribio y Lia no lo recibio (bot apagado, o un archivo sin texto).
// Se anota para que alguien lo vea esperando. Lia no contesta por esto.
async function anotarEntrante(from, datos) {
  if (!BS.liaReady()) return;
  if (datos.tipo === 'reaction') return; // un emoji sobre un mensaje no espera respuesta
  const tarea = (async () => {
    const r = await BS.lia('escribio', from, datos, 5000);
    if (!r || r.ok === false) await BS.lia('escribio', from, datos, 5000);
  })().catch(() => {});
  if (!despues(tarea)) await Promise.race([tarea, pausa(1500)]);
}

// Avisos de Zavu que no son del paciente. Devuelve true si el aviso ya quedo atendido.
//   - Mensaje escrito en el CELULAR (app WhatsApp Business): message.sent con
//     source "whatsapp_business_app", o whatsapp.message_echo.
//   - message.failed: WhatsApp rechazo un envio nuestro.
async function avisoDeZavu(ev) {
  const nombre = String((ev && (ev.event || ev.type)) || '');
  const d = (ev && ev.data) || {};
  const id = String(d.messageId || d.id || '').trim();
  const to = String(d.to || (ev && ev.to) || '').trim();

  if (nombre === 'message.failed') {
    if (id && to) await BS.lia('respuesta_fallida', to, { clave: id }, 5000);
    return true;
  }
  const eco = nombre === 'whatsapp.message_echo' ||
    (nombre === 'message.sent' && d.source === 'whatsapp_business_app');
  if (!eco) return false;
  if (!to || !id) return true;
  const tipo = String(d.messageType || 'text');
  if (tipo === 'reaction') return true; // un emoji sobre un mensaje no es una respuesta
  const ms = Number(d.providerTimestamp || ev.timestamp || 0);
  await anotar(to, {
    clave: id,
    via: 'celular',
    tipo: tipo === 'text' ? 'texto' : 'archivo',
    texto: String(d.text || '').trim() || (tipo === 'text' ? '' : '(' + tipo + ')'),
    fecha: ms > 0 ? new Date(ms < 1e12 ? ms * 1000 : ms).toISOString() : null
  });
  return true;
}

module.exports = { anotarEnvio, anotarEntrante, avisoDeZavu, viaDe, despues, pausa };
