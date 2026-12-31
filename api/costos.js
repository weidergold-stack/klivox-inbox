// api/costos.js — Gasto de IA del mes (Claude + notas de voz) para el panel de la bandeja.
// Se lo pide a Victoria (LIA_URL/api/costos), que lleva el registro. Va por el servidor
// para que el navegador no tenga que hablar con otro dominio.
//
// Devuelve: { ok, mes, total, claude:{usd,respuestas}, audios:{usd,cantidad,segundos} } en USD.
// Env (ya existentes): INBOX_PASSWORD, LIA_URL
module.exports = async (req, res) => {
  const pass = req.headers['x-inbox-pass'] || '';
  if (!process.env.INBOX_PASSWORD || pass !== process.env.INBOX_PASSWORD) {
    return res.status(401).json({ ok: false, error: 'unauthorized' });
  }
  const base = (process.env.LIA_URL || '').replace(/\/+$/, '');
  if (!base) return res.status(200).json({ ok: false, error: 'sin_bot' });
  try {
    const r = await fetch(base + '/api/costos', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clave: pass }),
      signal: AbortSignal.timeout(20000)
    });
    const d = await r.json().catch(() => null);
    if (!r.ok || !d || !d.ok) return res.status(200).json({ ok: false, error: 'bot_http_' + r.status });
    return res.status(200).json(d);
  } catch (_) {
    return res.status(200).json({ ok: false, error: 'bot_sin_respuesta' });
  }
};
