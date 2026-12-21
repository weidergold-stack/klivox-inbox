// api/msg-status.js — El acuse real de un mensaje ya enviado.
//
// Existe porque /api/send responde "ok" en cuanto Zavu acepta el mensaje, y el
// rechazo de WhatsApp (ventana de 24 horas cerrada, numero que no existe) llega
// despues. Quien solo mira la respuesta del envio cree que llego algo que no
// llego. Aqui se pregunta por el estado de verdad.
//
// Uso: /api/msg-status?id=<id>  o  ?ids=<id>,<id>,...   (maximo 20)
// Env: ZAVU_API_KEY, INBOX_PASSWORD
module.exports = async (req, res) => {
  if ((req.headers['x-inbox-pass'] || '') !== process.env.INBOX_PASSWORD) {
    res.status(401).json({ ok: false, error: 'unauthorized' }); return;
  }
  const KEY = process.env.ZAVU_API_KEY;
  const ZAVU = 'https://api.zavu.dev/v1';
  const H = { Authorization: 'Bearer ' + KEY };

  const q = req.query || {};
  const ids = String(q.ids || q.id || '').split(',').map(s => s.trim()).filter(Boolean).slice(0, 20);
  if (!ids.length) { res.status(400).json({ ok: false, error: 'Falta el id del mensaje' }); return; }

  const salida = [];
  for (const id of ids) {
    try {
      const r = await fetch(ZAVU + '/messages/' + encodeURIComponent(id), { headers: H });
      if (r.status === 404) { salida.push({ id, status: 'desconocido', errorMessage: 'Zavu no tiene ese mensaje' }); continue; }
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { salida.push({ id, status: 'desconocido', errorMessage: (d && (d.message || d.error)) || ('HTTP ' + r.status) }); continue; }
      const m = (d && d.message) || d || {};
      salida.push({
        id,
        status: m.status || 'desconocido',
        errorCode: m.errorCode || null,
        errorMessage: m.errorMessage || null,
        updatedAt: m.updatedAt || m.createdAt || null,
      });
    } catch (e) {
      salida.push({ id, status: 'desconocido', errorMessage: String(e).slice(0, 140) });
    }
  }
  res.status(200).json({ ok: true, mensajes: salida });
};
