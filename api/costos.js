// api/costos.js — Gasto de IA del mes (Claude + notas de voz) para el panel de la bandeja.
// Se lo pide a Victoria (LIA_URL/api/costos), que lleva el registro. Va por el servidor
// para que el navegador no tenga que hablar con otro dominio.
//
// Devuelve: { ok, mes, total, claude:{usd,respuestas}, audios:{usd,cantidad,segundos} } en USD.
// y ademas trm: pesos por dolar (TRM oficial, datos.gov.co), o null si nunca se pudo leer.
// Env (ya existentes): INBOX_PASSWORD, LIA_URL, KV_REST_API_URL, KV_REST_API_TOKEN
const BS = require('../lib/botstate');

const TRM_URL = 'https://www.datos.gov.co/resource/32sa-8pi3.json?$limit=1&$order=vigenciadesde%20DESC';
const K_TRM = 'trm:' + BS.NS;       // fresca: se vuelve a pedir cada 6 horas
const K_TRM_ULT = 'trmult:' + BS.NS; // la ultima buena, por si la fuente se cae

async function trmHoy() {
  const g = await BS.pipeline([['GET', K_TRM], ['GET', K_TRM_ULT]]);
  const fresca = Number(g && g[0]);
  if (fresca > 0) return fresca;
  try {
    const r = await fetch(TRM_URL, { signal: AbortSignal.timeout(6000) });
    const v = Number(((await r.json())[0] || {}).valor);
    if (r.ok && v > 1000 && v < 20000) { // fuera de ese rango es un dato danado
      await BS.pipeline([['SET', K_TRM, String(v), 'EX', 21600], ['SET', K_TRM_ULT, String(v)]]);
      return v;
    }
  } catch (_) {}
  return Number(g && g[1]) || null;
}

module.exports = async (req, res) => {
  const pass = req.headers['x-inbox-pass'] || '';
  if (!process.env.INBOX_PASSWORD || pass !== process.env.INBOX_PASSWORD) {
    return res.status(401).json({ ok: false, error: 'unauthorized' });
  }
  const trmP = trmHoy().catch(() => null);
  const base = (process.env.LIA_URL || '').replace(/\/+$/, '');
  if (!base) return res.status(200).json({ ok: false, error: 'sin_bot', trm: await trmP });
  try {
    const r = await fetch(base + '/api/costos', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clave: pass }),
      signal: AbortSignal.timeout(20000)
    });
    const d = await r.json().catch(() => null);
    if (!r.ok || !d || !d.ok) return res.status(200).json({ ok: false, error: 'bot_http_' + r.status, trm: await trmP });
    return res.status(200).json(Object.assign({}, d, { trm: await trmP }));
  } catch (_) {
    return res.status(200).json({ ok: false, error: 'bot_sin_respuesta', trm: await trmP });
  }
};
