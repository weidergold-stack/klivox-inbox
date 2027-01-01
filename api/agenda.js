// api/agenda.js — Boton "Agendar" de la bandeja. Le pide a Victoria (LIA_URL/api/agenda)
// los espacios libres o que cree la cita, y deja el chat en "Cita Agendada".
//
// POST { accion:'libres', fecha, durMin }
// POST { accion:'crear', prof, fecha, hora, durMin, paciente, motivo, telefono, notas, forzar }
// POST { accion:'incompletas' }  citas hechas a mano en el calendario sin celular o sin AUREUM
// POST { accion:'completar', prof, eventId, telefono } | { accion:'descartar', prof, eventId }
// Env (ya existentes): INBOX_PASSWORD, LIA_URL, PUENTE_SECRET, KV_REST_API_URL, KV_REST_API_TOKEN
const BS = require('../lib/botstate');

// Un control no le quita al paciente la etapa clinica en la que ya va.
const CLINICAS = ['Asistió con plan', 'Solo pagó valoración', 'Inició tratamiento'];

async function marcarAgendada(tel) {
  const id = BS.chatId(tel), K = 'etapa:' + BS.NS;
  const act = await BS.pipeline([['HGET', K, id]]);
  if (!id || !act || CLINICAS.includes(act[0])) return null;
  const w = await BS.pipeline([['HSET', K, id, 'Cita Agendada'], ['SREM', 'etapaman:' + BS.NS, id]]);
  return w ? 'Cita Agendada' : null;
}

module.exports = async (req, res) => {
  const pass = req.headers['x-inbox-pass'] || '';
  if (!process.env.INBOX_PASSWORD || pass !== process.env.INBOX_PASSWORD) {
    return res.status(401).json({ ok: false, motivo: 'unauthorized' });
  }
  if (req.method !== 'POST') return res.status(405).json({ ok: false, motivo: 'metodo' });
  const base = (process.env.LIA_URL || '').replace(/\/+$/, '');
  if (!base || !process.env.PUENTE_SECRET) return res.status(200).json({ ok: false, motivo: 'sin_bot' });
  let b = req.body || {};
  if (typeof b === 'string') { try { b = JSON.parse(b); } catch (_) { b = {}; } }
  if (b.telefono) b.telefono = BS.canon(b.telefono);

  let d;
  try {
    const r = await fetch(base + '/api/agenda', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-puente-secret': process.env.PUENTE_SECRET },
      body: JSON.stringify(b),
      signal: AbortSignal.timeout(25000)
    });
    d = await r.json().catch(() => null);
    if (!r.ok || !d) return res.status(200).json({ ok: false, motivo: 'error' });
  } catch (_) {
    return res.status(200).json({ ok: false, motivo: 'sin_respuesta' });
  }
  if ((b.accion === 'crear' || b.accion === 'completar') && d.ok) {
    try { d.etapa = await marcarAgendada(b.telefono); } catch (_) {}
  }
  return res.status(200).json(d);
};
