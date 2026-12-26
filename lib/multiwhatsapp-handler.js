// POST /api/multiwhatsapp — proxy dono-only pro gateway de sessões (WAHA).
// Sem MULTIWA_GATEWAY_URL: devolve configurado:false + presets + passo manual.
import { requireOwner, sendJson } from './firebase-auth.js';
import { PRESETS, validarSessao, statusCanonico, chatIdDeTelefone, gatewayConfig } from './multiwhatsapp.js';
import { analisarConversa, CANAIS_FUTUROS } from './multiwhatsapp-insights.js';

async function gw(path, opts = {}) {
  const { url } = gatewayConfig();
  const r = await fetch(url + path, {
    ...opts,
    headers: { 'Content-Type': 'application/json', 'X-Api-Key': process.env.MULTIWA_GATEWAY_TOKEN || '', ...(opts.headers || {}) },
  });
  return r;
}
export async function multiWhatsAppHandler(req, res) {
  try {
    await requireOwner(req);
    const cfg = gatewayConfig();
    const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
    const action = body.action || 'status';
    if (!cfg.configurado) {
      return sendJson(res, 200, { ok: true, configurado: false, presets: PRESETS, canais: CANAIS_FUTUROS,
        passoManual: 'Subir gateway WAHA sempre ligado (VPS/Render/Railway) e cadastrar MULTIWA_GATEWAY_URL + MULTIWA_GATEWAY_TOKEN nas envs da Vercel. Depois conectar cada número 1x por QR nesta aba; a sessão fica salva no gateway.' });
    }
    if (action === 'status' || action === 'list') {
      const r = await gw('/api/sessions?all=true');
      const data = await r.json().catch(() => []);
      const sessoes = (Array.isArray(data) ? data : []).map(s => ({
        id: s.name, status: statusCanonico(s.status), numero: (s.me && s.me.id || '').replace(/\D/g, ''),
      }));
      return sendJson(res, 200, { ok: true, configurado: true, presets: PRESETS, canais: CANAIS_FUTUROS, sessoes });
    }
    if (action === 'start') {
      const v = validarSessao(body.nome, body.numero);
      if (!v.ok) return sendJson(res, 400, { ok: false, erro: v.erro });
      let r = await gw('/api/sessions', { method: 'POST', body: JSON.stringify({ name: v.id, start: true }) });
      if (r.status === 422 || r.status === 409) r = await gw(`/api/sessions/${v.id}/start`, { method: 'POST', body: '{}' });
      return sendJson(res, 200, { ok: r.ok, id: v.id });
    }
    if (action === 'qr') {
      const v = validarSessao(body.nome, '');
      const r = await gw(`/api/sessions/${v.id}/auth/qr?format=image`);
      if (!r.ok) return sendJson(res, 200, { ok: false, erro: 'QR indisponível (sessão já conectada ou iniciando).' });
      const buf = Buffer.from(await r.arrayBuffer());
      return sendJson(res, 200, { ok: true, qr: 'data:image/png;base64,' + buf.toString('base64') });
    }
    if (action === 'chats') {
      const v = validarSessao(body.nome, '');
      const r = await gw(`/api/${v.id}/chats?limit=30`);
      const data = await r.json().catch(() => []);
      const chats = (Array.isArray(data) ? data : []).map(c => ({
        id: c.id, nome: c.name || c.id, ultima: (c.lastMessage && (c.lastMessage.body || c.lastMessage._data?.body)) || '',
        naoLidas: c.unreadCount || 0, insight: analisarConversa((c.lastMessage && (c.lastMessage.body || '')) || ''),
      }));
      return sendJson(res, 200, { ok: true, chats });
    }
    if (action === 'send') {
      const v = validarSessao(body.nome, '');
      const chatId = String(body.chatId || '') || chatIdDeTelefone(body.telefone);
      if (!chatId || !String(body.texto || '').trim()) return sendJson(res, 400, { ok: false, erro: 'Destino e texto obrigatórios.' });
      const r = await gw('/api/sendText', { method: 'POST', body: JSON.stringify({ session: v.id, chatId, text: String(body.texto).slice(0, 4000) }) });
      return sendJson(res, 200, { ok: r.ok });
    }
    if (action === 'stop') {
      const v = validarSessao(body.nome, '');
      const r = await gw(`/api/sessions/${v.id}/stop`, { method: 'POST', body: '{}' });
      return sendJson(res, 200, { ok: r.ok });
    }
    return sendJson(res, 400, { ok: false, erro: 'Ação inválida.' });
  } catch (e) {
    return sendJson(res, e.statusCode || 500, { ok: false, erro: e.message || 'Erro.' });
  }
}
