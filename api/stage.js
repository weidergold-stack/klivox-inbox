// api/stage.js — Etapa del pipeline por chat, aislada por bandeja (INBOX_NS).
// Replica el pipeline "Pacientes" del consultorio (GoHighLevel).
//
// Guardado en Redis:
//   etapa:<NS>      HASH  { chatId: "Nombre de la etapa" }
//   etapaman:<NS>   SET   chatIds cuya etapa se puso A MANO (el auto no la pisa)
//
// Auth:
//   - x-inbox-pass  (equipo, desde la bandeja): puede leer y fijar a mano.
//   - x-puente-secret (Victoria/el bot): solo fija automático, y NUNCA pisa un
//     estado puesto a mano.
const BS = require('../lib/botstate');

// Las 12 etapas, en orden. Deben coincidir con el pipeline "Pacientes" del CRM.
const ETAPAS = [
  'Atención Inicial',
  'En conversación',
  'Cita Agendada',
  'No asistió',
  'Asistió con plan',
  'Solo pagó valoración',
  'Inició tratamiento',
  'Soporte',
  'Perdido - no contestó',
  'Perdido - dijo que no',
  'Por retomar',
  'Por reagendar'
];

const K = 'etapa:' + BS.NS;
const KMAN = 'etapaman:' + BS.NS;

function quien(req) {
  const pass = req.headers['x-inbox-pass'];
  const puente = req.headers['x-puente-secret'];
  if (pass !== undefined) return pass === process.env.INBOX_PASSWORD ? 'equipo' : null;
  if (puente !== undefined) return (!!process.env.PUENTE_SECRET && puente === process.env.PUENTE_SECRET) ? 'bot' : null;
  return null;
}

// HGETALL por el pipeline de Upstash puede volver como arreglo [f,v,f,v] o como objeto.
function aMapa(x) {
  const m = {};
  if (Array.isArray(x)) { for (let i = 0; i < x.length - 1; i += 2) m[x[i]] = x[i + 1]; }
  else if (x && typeof x === 'object') Object.assign(m, x);
  return m;
}

module.exports = async (req, res) => {
  const rol = quien(req);
  if (!rol) { res.status(401).json({ error: 'unauthorized' }); return; }

  if (req.method === 'GET') {
    const r = await BS.pipeline([['HGETALL', K]]);
    res.status(200).json({ etapas: ETAPAS, stages: aMapa(r && r[0]) });
    return;
  }

  if (req.method === 'POST') {
    let b = {};
    try { b = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {}); } catch (_) { b = {}; }
    const id = BS.chatId(b.number || b.to || '');
    const stage = String(b.stage || '').trim();
    if (!id) { res.status(400).json({ error: 'falta_number' }); return; }
    if (!ETAPAS.includes(stage)) { res.status(400).json({ error: 'etapa_invalida' }); return; }

    if (rol === 'bot') {
      const chk = await BS.pipeline([['SISMEMBER', KMAN, id], ['HGET', K, id]]);
      const manual = chk && Number(chk[0]) === 1;
      const actual = (chk && chk[1]) || '';
      // El bot NO pisa un estado puesto a mano... salvo force:true (un hecho real,
      // p. ej. Victoria creó la cita): ahí corrige y libera la marca manual.
      if (manual && !b.force) { res.status(200).json({ ok: true, omitido: 'manual' }); return; }
      // soloSi: lista de etapas desde las que SÍ se puede auto-cambiar. Sin valor
      // (o etapa por defecto) siempre se permite. Así "Soporte" o "Por retomar"
      // no pisan una cita ya agendada ni una etapa clínica.
      if (!b.force && Array.isArray(b.soloSi) && b.soloSi.length) {
        const ok = !actual || b.soloSi.indexOf(actual) !== -1;
        if (!ok) { res.status(200).json({ ok: true, omitido: 'etapa_actual' }); return; }
      }
      if (b.force && manual) await BS.pipeline([['SREM', KMAN, id]]);
      await BS.pipeline([['HSET', K, id, stage]]);
    } else {
      // A mano. Poner "Atención Inicial" = devolver el chat al AUTOMÁTICO (quita la
      // marca manual). Cualquier otra etapa gana sobre el auto (marca manual).
      if (stage === 'Atención Inicial') {
        await BS.pipeline([['HSET', K, id, stage], ['SREM', KMAN, id]]);
      } else {
        await BS.pipeline([['HSET', K, id, stage], ['SADD', KMAN, id]]);
      }
    }
    res.status(200).json({ ok: true, id, stage, por: rol });
    return;
  }

  res.status(405).json({ error: 'metodo' });
};

module.exports.ETAPAS = ETAPAS;
