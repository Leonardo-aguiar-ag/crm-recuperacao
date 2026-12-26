// POST /api/multiwhatsapp — proxy dono-only pro gateway de sessões (WAHA).
// Sem MULTIWA_GATEWAY_URL: devolve configurado:false + presets + passo manual.
import { requireOwner, sendJson } from './firebase-auth.js';
import { PRESETS, validarSessao, statusCanonico, chatIdDeTelefone, gatewayConfig } from './multiwhatsapp.js';
import { analisarConversa, CANAIS_FUTUROS } from './multiwhatsapp-insights.js';

async function gw(path, opts = {}) {
  const { url } = gatewayConfig();
  return fetch(url + path, {
    ...opts, signal: AbortSignal.timeout(20000),
    headers: { 'Content-Type': 'application/json', 'X-Api-Key': process.env.MULTIWA_GATEWAY_TOKEN || '', ...(opts.headers || {}) },
  });
}
async function gwErro(r) {
  const t = await r.text().catch(() => '');
  let msg = t; try { const j = JSON.parse(t); msg = j.message || j.error || t; } catch {}
  return `Gateway ${r.status}: ${String(msg || 'sem detalhe').slice(0, 300)}`;
}
async function criarSessao(id, numero) {
  return gw('/api/sessions', { method: 'POST', body: JSON.stringify({ name: id, start: true, config: { metadata: { numero: numero || '' } } }) });
}
const dormir = ms => new Promise(r => setTimeout(r, ms));
async function sessaoAtual(id) {
  const r = await gw(`/api/sessions/${id}`);
  if (!r.ok) return null;
  return r.json().catch(() => null);
}
// Apaga a sessão e espera ela sumir de verdade antes de recriar: o WAHA
// apaga de forma assíncrona e recriar na hora devolve 422 (sessão 6740
// falhava aguardando QR e a recriação automática não pegava).
async function recriarSessao(id, numero) {
  await gw(`/api/sessions/${id}`, { method: 'DELETE' }).catch(() => {});
  for (let i = 0; i < 10; i++) {
    if (!(await sessaoAtual(id))) break;
    await dormir(1000);
  }
  let r = await criarSessao(id, numero);
  for (let i = 0; i < 3 && (r.status === 422 || r.status === 409); i++) {
    await dormir(2000);
    const atual = await sessaoAtual(id);
    if (atual && String(atual.status || '').toUpperCase() !== 'FAILED') {
      return { ok: true, status: 200, text: async () => '', json: async () => atual };
    }
    await gw(`/api/sessions/${id}`, { method: 'DELETE' }).catch(() => {});
    await dormir(1000);
    r = await criarSessao(id, numero);
  }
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
      const existente = await sessaoAtual(v.id);
      const stAtual = String((existente && existente.status) || '').toUpperCase();
      if (existente && stAtual === 'WORKING' && !body.recriar) {
        return sendJson(res, 200, { ok: true, id: v.id, status: 'conectado' });
      }
      let r;
      if (existente && (body.recriar || stAtual === 'FAILED')) {
        // Falhou aguardando QR (ou a tela pediu recriar): apaga, espera
        // sumir e cria de novo, sem depender de outro clique.
        r = await recriarSessao(v.id, v.numero);
      } else if (existente && ['SCAN_QR_CODE','STARTING'].includes(stAtual)) {
        return sendJson(res, 200, { ok: true, id: v.id, status: 'aguardando_qr' });
      } else if (existente) {
        r = await gw(`/api/sessions/${v.id}/start`, { method: 'POST', body: '{}' });
        if (!r.ok) r = await recriarSessao(v.id, v.numero);
      } else {
        r = await criarSessao(v.id, v.numero);
        if (r.status === 422 || r.status === 409) r = await recriarSessao(v.id, v.numero);
      }
      if (!r.ok) return sendJson(res, 200, { ok: false, id: v.id, erro: await gwErro(r) });
      return sendJson(res, 200, { ok: true, id: v.id, status: 'iniciando' });
    }
    if (action === 'qr') {
      const v = validarSessao(body.nome, '');
      let r = await gw(`/api/sessions/${v.id}/auth/qr?format=image`);
      if (!r.ok) r = await gw(`/api/${v.id}/auth/qr?format=image`);
      if (!r.ok) {
        const atual = await gw(`/api/sessions/${v.id}`);
        const sess = await atual.json().catch(() => ({}));
        return sendJson(res, 200, { ok: false, status: statusCanonico(sess.status), erro: await gwErro(r) });
      }
      const buf = Buffer.from(await r.arrayBuffer());
      if (!buf.length) return sendJson(res, 200, { ok: false, erro: 'Gateway devolveu QR vazio.' });
      return sendJson(res, 200, { ok: true, qr: 'data:image/png;base64,' + buf.toString('base64') });
    }
    if (action === 'chats') {
      const v = validarSessao(body.nome, '');
      const r = await gw(`/api/${v.id}/chats?limit=30`);
      if (!r.ok) return sendJson(res, 200, { ok: false, chats: [], erro: await gwErro(r) });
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
      if (!r.ok) return sendJson(res, 200, { ok: false, erro: await gwErro(r) });
      return sendJson(res, 200, { ok: true });
    }
    if (action === 'stop') {
      const v = validarSessao(body.nome, '');
      const r = await gw(`/api/sessions/${v.id}/stop`, { method: 'POST', body: '{}' });
      if (!r.ok && r.status !== 404) return sendJson(res, 200, { ok: false, erro: await gwErro(r) });
      return sendJson(res, 200, { ok: true });
    }
    return sendJson(res, 400, { ok: false, erro: 'Ação inválida.' });
  } catch (e) {
    return sendJson(res, e.statusCode || 500, { ok: false, erro: e.message || 'Erro.' });
  }
}
