// api/thread.js — mensajes COMPLETOS de UNA conversacion (bajo demanda al abrir el chat).
// Uso: /api/thread?c=<conversationId>  (o  ?num=<numero>  como respaldo)
// Env: ZAVU_API_KEY, ZAVU_SENDER (opcional), INBOX_PASSWORD, INBOX_SINCE (opcional)
module.exports = async (req, res) => {
  if ((req.headers['x-inbox-pass'] || '') !== process.env.INBOX_PASSWORD) {
    res.status(401).json({ error: 'unauthorized' }); return;
  }
  const KEY = process.env.ZAVU_API_KEY;
  const SENDER = process.env.ZAVU_SENDER;
  const ZAVU = 'https://api.zavu.dev/v1';
  const H = { Authorization: 'Bearer ' + KEY };
  if (SENDER) H['Zavu-Sender'] = SENDER;
  const norm = (s) => (s || '').replace(/\D/g, '');
  const SINCE = process.env.INBOX_SINCE ? Date.parse(process.env.INBOX_SINCE) : Date.parse('2020-01-01T00:00:00Z');
  const q = req.query || {};
  const qnum = norm(q.num);
  let convId = q.c || '';
  let contact = qnum;

  try {
    if (!convId) {
      let cursor = '', pages = 0, found = false;
      do {
        const url = ZAVU + '/conversations?limit=50' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : '');
        const cr = await fetch(url, { headers: H });
        if (cr.status === 401) { res.status(401).json({ error: 'unauthorized_zavu' }); return; }
        const cd = await cr.json().catch(() => ({}));
        const items = (cd && cd.items) || [];
        for (const c of items) {
          if (norm(c.contactIdentifier) === qnum) { convId = c.id; contact = c.contactIdentifier || qnum; found = true; break; }
        }
        if (found) break;
        cursor = (cd && cd.nextCursor) || '';
        pages++;
      } while (cursor && pages < 20);
    }
    if (!convId) { res.status(200).json({ messages: [] }); return; }

    const mr = await fetch(ZAVU + '/conversations/' + encodeURIComponent(convId) + '/messages?limit=100', { headers: H });
    const md = await mr.json().catch(() => ({}));
    const items = (md && md.items) || [];
    const cdig = norm(contact);
    const out = [];
    for (const m of items) {
      const mt = m.createdAt ? new Date(m.createdAt).getTime() : 0;
      if (mt && mt < SINCE) continue;
      const inbound = !!(m.from && (m.from === contact || (cdig && norm(m.from) === cdig)));
      const ct = m.content || {};
      out.push({
        convId: convId,                  // para refrescar el hilo sin volver a buscar la conversacion
        status: m.status || '',          // queued | sending | sent | delivered | read | failed | received
        err: m.errorMessage || '',       // motivo si Zavu/WhatsApp no pudo entregarlo
        errCode: m.errorCode ? String(m.errorCode) : '',
        id: m.id || '',                 // ID Zavu del mensaje — necesario para responder citando (replyToMessageId)
        rpid: ct.replyToMessageId || '', // si este mensaje es una respuesta citada: ID del mensaje citado
        rtxt: ct.replyToText || '',      // texto (recorte) del mensaje citado
        rtype: ct.replyToMessageType || '', // tipo del mensaje citado (text/image/audio/...)
        direction: inbound ? 'inbound' : 'outbound',
        from: m.from || '',
        to: m.to || '',
        body: m.text || '',
        type: m.messageType || 'text',
        mediaUrl: ct.mediaUrl || '',
        filename: ct.filename || '',
        mimeType: ct.mimeType || '',
        date: m.createdAt || m.updatedAt || new Date().toISOString()
      });
    }
    // El canal no devuelve el archivo de un mensaje de plantilla: el plan de
    // tratamiento y los comprobantes se veian aqui como texto suelto, sin el
    // PDF. Clinify si sabe que archivo mando y con que id de mensaje, asi que
    // se lo preguntamos y lo pegamos al mensaje que le corresponde.
    let docsEstado = 'sin-secreto';
    try {
      const CL_URL = process.env.CLINIFY_URL || 'https://jummdsxswnsuqtsjwfqi.supabase.co';
      const CL_KEY = process.env.CLINIFY_LLAVE_PUBLICA || 'sb_publishable_iL_C4gTVLnarQeLOjVEbmw_iCdEbTsy';
      const CL_SEC = process.env.CLINIFY_SECRETO || '';
      const faltan = out.some((m) => m.direction === 'outbound' && !m.mediaUrl);
      if (CL_SEC && faltan) {
        const cr = await fetch(CL_URL + '/rest/v1/rpc/clinify_envios_de', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', apikey: CL_KEY, Authorization: 'Bearer ' + CL_KEY },
          body: JSON.stringify({ p_secreto: CL_SEC, p_telefono: contact || qnum })
        });
        const cdoc = await cr.json().catch(() => ({}));
        docsEstado = 'resp:' + JSON.stringify(cdoc || {}).slice(0, 70);
        const porId = {};
        for (const e of (cdoc && cdoc.envios) || []) if (e && e.mensajeId) porId[e.mensajeId] = e;
        for (const m of out) {
          const e = porId[m.id];
          if (!e || m.mediaUrl) continue;
          if (e.url) { m.mediaUrl = e.url; m.filename = e.archivo || 'Documento'; }
          else if (e.archivo) { m.body = (m.body ? m.body + '\n\n' : '') + '\uD83D\uDCCE ' + e.archivo + ' (enviado)'; }
        }
      }
    } catch (e) { docsEstado = 'error:' + String((e && e.message) || e).slice(0, 80); }

    out.sort((a, b) => new Date(a.date) - new Date(b.date));
    res.status(200).json({ messages: out, docs: docsEstado });
  } catch (e) {
    res.status(200).json({ messages: [], error: String(e) });
  }
};
