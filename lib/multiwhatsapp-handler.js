// POST /api/multiwhatsapp — proxy dono-only pro gateway de sessões (WAHA).
// Sem MULTIWA_GATEWAY_URL: devolve configurado:false + presets + passo manual.
import { requireOwner, sendJson } from './firebase-auth.js';
import { PRESETS, validarSessao, statusCanonico, chatIdDeTelefone, gatewayConfig, presetDaSessao, urlsMidiaGateway, previaMensagem, textoMensagem, tipoMensagem, idMensagem, miniaturaDe, temMidiaMensagem } from './multiwhatsapp.js';
import { analisarConversa, CANAIS_FUTUROS } from './multiwhatsapp-insights.js';
import { webmParaOggOpus } from './webm-ogg-opus.js';

async function gw(path, opts = {}) {
  const { url } = gatewayConfig();
  const { timeoutMs, ...resto } = opts;
  return fetch(url + path, {
    ...resto, signal: AbortSignal.timeout(timeoutMs || 20000),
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
      const brutas = Array.isArray(data) ? data : [];
      // Persistência: no WAHA Core a sessão autenticada não religa sozinha
      // quando o gateway reinicia (autostart é Plus). Sessão STOPPED que
      // ainda tem conta vinculada (me) é religada aqui, sem novo QR.
      // Desconectar faz logout (limpa o vínculo), então não religa.
      for (const s of brutas) {
        if (String(s.status || '').toUpperCase() === 'STOPPED' && s.me && s.me.id) {
          await gw(`/api/sessions/${s.name}/start`, { method: 'POST', body: '{}' }).catch(() => {});
          s.status = 'STARTING';
        }
      }
      const sessoes = brutas.map(s => {
        const numero = String((s.me && s.me.id) || (s.config && s.config.metadata && s.config.metadata.numero) || '').replace(/\D/g, '');
        const preset = presetDaSessao({ id: s.name, numero: (s.me && s.me.id || '').replace(/\D/g, '') });
        return { id: s.name, status: statusCanonico(s.status), numero, presetId: preset ? preset.id : '' };
      });
      return sendJson(res, 200, { ok: true, configurado: true, presets: PRESETS, canais: CANAIS_FUTUROS, sessoes });
    }
    if (action === 'start') {
      const v = validarSessao(body.nome, body.numero);
      if (!v.ok) return sendJson(res, 400, { ok: false, erro: v.erro });
      // Mesmo número já conectado em outra sessão (ex.: criada pelo
      // "Adicionar número"): reaproveita, não cria sessão duplicada.
      if (v.numero && !body.recriar) {
        const lista = await gw('/api/sessions?all=true').then(r => r.json()).catch(() => []);
        const outra = (Array.isArray(lista) ? lista : []).find(s => s.name !== v.id
          && String(s.status || '').toUpperCase() === 'WORKING'
          && String((s.me && s.me.id) || '').replace(/\D/g, '') === v.numero);
        if (outra) return sendJson(res, 200, { ok: true, id: outra.name, status: 'conectado' });
      }
      const existente = await sessaoAtual(v.id);
      const stAtual = String((existente && existente.status) || '').toUpperCase();
      if (existente && stAtual === 'WORKING' && !body.recriar) {
        return sendJson(res, 200, { ok: true, id: v.id, status: 'conectado' });
      }
      let r;
      if (existente && body.recriar) {
        // Recriar apaga a autenticação e troca o QR: só quando a tela pede
        // explicitamente (último recurso), nunca a cada falha — era o loop
        // do 6740, com QR mudando antes de dar tempo de escanear.
        r = await recriarSessao(v.id, v.numero);
      } else if (existente && stAtual === 'FAILED') {
        // Falhou aguardando QR: reinicia a MESMA sessão preservando dados;
        // só apaga/recria se o restart também falhar.
        r = await gw(`/api/sessions/${v.id}/start`, { method: 'POST', body: '{}' });
        if (!r.ok) r = await recriarSessao(v.id, v.numero);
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
      const atual = await sessaoAtual(v.id);
      if (!atual) return sendJson(res, 200, { ok: false, chats: [], erro: 'Sessão não existe no gateway. Conecte pelo QR primeiro.' });
      if (String(atual.status || '').toUpperCase() !== 'WORKING') {
        return sendJson(res, 200, { ok: false, chats: [], erro: `Sessão ${statusCanonico(atual.status)} no gateway. Conecte pelo QR primeiro.` });
      }
      // WEBJS getChats é lento em conta com muitas conversas: timeout maior
      // e uma nova tentativa antes de desistir.
      const limiteChats = Math.min(Math.max(parseInt(body.limit, 10) || 100, 1), 500);
      const offsetChats = Math.max(parseInt(body.offset, 10) || 0, 0);
      const rotaChats = `/api/${v.id}/chats?limit=${limiteChats}&offset=${offsetChats}`;
      let r = await gw(rotaChats, { timeoutMs: 55000 }).catch(() => null);
      if (!r || !r.ok) r = await gw(rotaChats, { timeoutMs: 55000 }).catch(() => null);
      if (!r) return sendJson(res, 200, { ok: false, chats: [], erro: 'Gateway não respondeu ao listar conversas (timeout). Tente de novo.' });
      if (!r.ok) return sendJson(res, 200, { ok: false, chats: [], erro: await gwErro(r) });
      const data = await r.json().catch(() => []);
      const idTexto = id => typeof id === 'string' ? id : (id && (id._serialized || (id.user ? id.user + '@' + (id.server || 'c.us') : ''))) || '';
      const chats = (Array.isArray(data) ? data : []).map(c => {
        const lm = c.lastMessage || {};
        // Foto: body é base64 da miniatura — prévia vira "📷 Foto".
        const ultima = previaMensagem(lm);
        const ts = lm.timestamp || (lm._data && lm._data.t) || c.timestamp || null;
        const id = idTexto(c.id);
        return {
          id, nome: c.name || id.replace(/@.*$/, ''), ultima,
          naoLidas: c.unreadCount || 0, insight: analisarConversa(ultima),
          quando: ts ? ts * 1000 : null, grupo: /@g\.us$/.test(id),
          minhaUltima: !!(lm.fromMe || (lm._data && lm._data.fromMe)),
          ackUltima: (lm.ack != null ? lm.ack : (lm._data && lm._data.ack != null ? lm._data.ack : null)),
          foto: c.picture || c.image || (c.contact && (c.contact.profilePicUrl || c.contact.picture)) || '',
          sobre: c.about || c.status || (c.contact && (c.contact.about || c.contact.status || c.contact.pushName)) || '',
        };
      }).filter(c => c.id);
      return sendJson(res, 200, { ok: true, chats });
    }
    if (action === 'messages') {
      const v = validarSessao(body.nome, '');
      const chatId = String(body.chatId || '');
      if (!/^[\w.-]+@(c\.us|g\.us|lid)$/.test(chatId)) return sendJson(res, 400, { ok: false, erro: 'Conversa inválida.' });
      const atual = await sessaoAtual(v.id);
      if (!atual || String(atual.status || '').toUpperCase() !== 'WORKING') {
        return sendJson(res, 200, { ok: false, mensagens: [], erro: 'Sessão desconectada no gateway. Conecte pelo QR primeiro.' });
      }
      const limite = Math.min(Math.max(parseInt(body.limit, 10) || 100, 1), 200);
      const r = await gw(`/api/${v.id}/chats/${encodeURIComponent(chatId)}/messages?limit=${limite}&downloadMedia=false`, { timeoutMs: 55000 }).catch(() => null);
      if (!r) return sendJson(res, 200, { ok: false, mensagens: [], erro: 'Gateway não respondeu ao abrir a conversa (timeout). Tente de novo.' });
      if (!r.ok) return sendJson(res, 200, { ok: false, mensagens: [], erro: await gwErro(r) });
      const data = await r.json().catch(() => []);
      const mensagens = (Array.isArray(data) ? data : []).map(m => {
        const tipo = tipoMensagem(m);
        return {
          id: idMensagem(m, chatId),
          // body de foto é base64: vira miniatura, nunca texto na bolha.
          texto: textoMensagem(m),
          miniatura: miniaturaDe(m.body) || miniaturaDe(m._data && m._data.body) || miniaturaDe(m.thumbnail) || miniaturaDe(m._data && m._data.thumbnail) || miniaturaDe(m.mediaPreview),
          minha: !!(m.fromMe || (m._data && m._data.fromMe)),
          quando: m.timestamp ? m.timestamp * 1000 : ((m._data && m._data.t) ? m._data.t * 1000 : null),
          tipo,
          // Histórico antigo nem sempre traz hasMedia/id serializado:
          // tipo de mídia ou miniatura já basta pra bolha mostrar foto.
          temMidia: temMidiaMensagem(m),
          midiaMime: (m.media && m.media.mimetype) || m.mimetype || (m._data && m._data.mimetype) || '',
          midiaNome: (m.media && m.media.filename) || m.filename || (m._data && m._data.filename) || '',
          autor: m.author || m.participant || (m._data && m._data.author) || '',
          ack: (m.ack != null ? m.ack : (m._data && m._data.ack != null ? m._data.ack : null)),
        };
      }).sort((a, b) => (a.quando || 0) - (b.quando || 0));
      return sendJson(res, 200, { ok: true, mensagens });
    }
    if (action === 'media') {
      // Mídia lazy: histórico vem sem baixar nada (rápido); só a foto/áudio/
      // documento clicado é buscado no gateway, com downloadMedia=true.
      const v = validarSessao(body.nome, '');
      const chatId = String(body.chatId || '');
      const messageId = String(body.messageId || '');
      if (!/^[\w.-]+@(c\.us|g\.us|lid)$/.test(chatId)) return sendJson(res, 400, { ok: false, erro: 'Conversa inválida.' });
      if (!/^[\w@.:-]{3,200}$/.test(messageId)) return sendJson(res, 400, { ok: false, erro: 'Mensagem inválida.' });
      const ids = [messageId, messageId.replace(/^(true|false)_/, '')].filter((x,i,a)=>x&&a.indexOf(x)===i);
      const rotas = ids.flatMap(mid => [
        `/api/${v.id}/chats/${encodeURIComponent(chatId)}/messages/${encodeURIComponent(mid)}?downloadMedia=true`,
        `/api/${v.id}/messages/${encodeURIComponent(mid)}?downloadMedia=true`,
      ]);
      let msg = null, ultimoErro = '';
      for (const rota of rotas) {
        const r = await gw(rota, { timeoutMs: 55000 }).catch(() => null);
        if (r && r.ok) { msg = await r.json().catch(() => null); if (msg) break; }
        else if (r) ultimoErro = await gwErro(r);
      }
      if (!msg) return sendJson(res, 200, { ok: false, erro: ultimoErro || 'Gateway não devolveu a mídia.' });
      const media = msg.media || {};
      if (media.error && !media.url && !media.data) return sendJson(res, 200, { ok: false, erro: 'Gateway não baixou esta mídia: ' + String(media.error).slice(0,160) });
      const filename = media.filename || msg.filename || (msg._data && msg._data.filename) || 'arquivo';
      // Áudio antigo como documento vem octet-stream: infere pela extensão
      // pra tela montar player inline em vez de link de download.
      const mimeExt = { webm: 'audio/webm', ogg: 'audio/ogg', opus: 'audio/ogg', mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', wav: 'audio/wav', amr: 'audio/amr' }[(String(filename).match(/\.(\w+)$/) || [])[1]?.toLowerCase()];
      let mimetype = media.mimetype || msg.mimetype || (msg._data && msg._data.mimetype) || '';
      if (!mimetype || mimetype === 'application/octet-stream') mimetype = mimeExt || 'application/octet-stream';
      if (media.data) {
        if (String(media.data).length > 12000000) return sendJson(res, 200, { ok: false, erro: 'Mídia grande demais pra abrir aqui.' });
        return sendJson(res, 200, { ok: true, mimetype, filename, dataUrl: `data:${mimetype};base64,${media.data}` });
      }
      // media.url do WAHA vem com origem interna (localhost:3000):
      // reescreve pro domínio público do gateway antes de baixar.
      const candidatas = urlsMidiaGateway(gatewayConfig().url, media.url, v.id, messageId, mimetype);
      let ultimoStatus = 0;
      for (const alvo of candidatas) {
        const r = await fetch(alvo, { headers: { 'X-Api-Key': process.env.MULTIWA_GATEWAY_TOKEN || '' }, signal: AbortSignal.timeout(55000) }).catch(() => null);
        if (!r) continue;
        if (!r.ok) { ultimoStatus = r.status; continue; }
        const buf = Buffer.from(await r.arrayBuffer());
        if (!buf.length) continue;
        if (buf.length > 9000000) return sendJson(res, 200, { ok: false, erro: 'Mídia grande demais pra abrir aqui.' });
        const ct = (r.headers.get('content-type') || '').split(';')[0];
        const mimeFinal = (!ct || ct === 'application/octet-stream') ? mimetype : ct;
        return sendJson(res, 200, { ok: true, mimetype: mimeFinal, filename, dataUrl: `data:${mimeFinal};base64,` + buf.toString('base64') });
      }
      if (candidatas.length) return sendJson(res, 200, { ok: false, erro: `Não baixou a mídia do gateway${ultimoStatus ? ' (' + ultimoStatus + ')' : ''}. Toque para tentar de novo.` });
      return sendJson(res, 200, { ok: false, erro: 'Esta mídia não está mais disponível no gateway.' });
    }
    if (action === 'send') {
      const v = validarSessao(body.nome, '');
      const chatId = String(body.chatId || '') || chatIdDeTelefone(body.telefone);
      if (!chatId || !String(body.texto || '').trim()) return sendJson(res, 400, { ok: false, erro: 'Destino e texto obrigatórios.' });
      const r = await gw('/api/sendText', { method: 'POST', body: JSON.stringify({ session: v.id, chatId, text: String(body.texto).slice(0, 4000) }) });
      if (!r.ok) return sendJson(res, 200, { ok: false, erro: await gwErro(r) });
      return sendJson(res, 200, { ok: true });
    }
    if (action === 'sendMedia') {
      const v = validarSessao(body.nome, '');
      const chatId = String(body.chatId || '') || chatIdDeTelefone(body.telefone);
      const dados = String(body.dados || '');
      if (!chatId || !dados) return sendJson(res, 400, { ok: false, erro: 'Destino e arquivo obrigatórios.' });
      if (dados.length > 4200000) return sendJson(res, 400, { ok: false, erro: 'Arquivo grande demais (máx. ~3 MB aqui). Comprima e tente de novo.' });
      let mimetype = String(body.mimetype || 'application/octet-stream').split(';')[0];
      let dadosFinal = dados;
      let nomeFinal = String(body.filename || 'arquivo').slice(0, 120);
      const caption = String(body.caption || '').slice(0, 1000);
      const tipo = body.tipo || (mimetype.startsWith('image/') ? 'image' : mimetype.startsWith('video/') ? 'video' : mimetype.startsWith('audio/') ? 'voice' : 'file');
      // Voz gravada no Brave/Chrome vem WebM/Opus e o WhatsApp só aceita
      // Ogg/Opus como mensagem de voz (webm virava arquivo). Remux aqui,
      // sem re-encodar; se falhar, avisa em vez de mandar arquivo.
      if (tipo === 'voice' && (mimetype.includes('webm') || /\.webm$/i.test(nomeFinal))) {
        try {
          dadosFinal = webmParaOggOpus(Buffer.from(dados, 'base64')).toString('base64');
          mimetype = 'audio/ogg';
          nomeFinal = nomeFinal.replace(/\.webm$/i, '') + '.opus';
        } catch (e) {
          return sendJson(res, 200, { ok: false, erro: 'Não consegui converter o áudio pra voz do WhatsApp: ' + e.message });
        }
      }
      const ehVoz = tipo === 'voice' || tipo === 'audio';
      if (ehVoz && (mimetype.includes('ogg') || /\.(ogg|opus)$/i.test(nomeFinal))) {
        // Sem "; codecs=opus" o WhatsApp recebe a voz sem duração/waveform
        // e não carrega. Nome .opus igual ao exemplo oficial do WAHA.
        mimetype = 'audio/ogg; codecs=opus';
        nomeFinal = nomeFinal.replace(/\.(ogg|opus|webm)$/i, '') + '.opus';
      }
      const file = { mimetype, filename: nomeFinal, data: dadosFinal };
      const rota = { image: '/api/sendImage', video: '/api/sendVideo', voice: '/api/sendVoice', audio: '/api/sendVoice', file: '/api/sendFile' }[tipo] || '/api/sendFile';
      // convert:true = gateway normaliza pra opus e o WhatsApp Web calcula
      // duração + waveform; sem isso a voz chega "não carrega".
      const corpo = rota === '/api/sendVoice' ? { session: v.id, chatId, file, convert: true } : { session: v.id, chatId, file, caption };
      let r = await gw(rota, { method: 'POST', timeoutMs: 55000, body: JSON.stringify(corpo) }).catch(() => null);
      if ((!r || !r.ok) && rota !== '/api/sendFile' && tipo !== 'voice') {
        r = await gw('/api/sendFile', { method: 'POST', timeoutMs: 55000, body: JSON.stringify({ session: v.id, chatId, file }) }).catch(() => null);
      }
      if (!r) return sendJson(res, 200, { ok: false, erro: 'Gateway não respondeu ao enviar a mídia (timeout).' });
      if (!r.ok) return sendJson(res, 200, { ok: false, erro: await gwErro(r) });
      return sendJson(res, 200, { ok: true });
    }
    if (action === 'read' || action === 'archive' || action === 'unarchive') {
      const v = validarSessao(body.nome, '');
      const chatId = String(body.chatId || '');
      if (!/^[\w.-]+@(c\.us|g\.us|lid)$/.test(chatId)) return sendJson(res, 400, { ok: false, erro: 'Conversa inválida.' });
      const rotas = action === 'read'
        ? [`/api/${v.id}/chats/${encodeURIComponent(chatId)}/messages/read`, `/api/${v.id}/chats/${encodeURIComponent(chatId)}/read`]
        : [`/api/${v.id}/chats/${encodeURIComponent(chatId)}/${action}`];
      let ultimo = null;
      for (const rota of rotas) {
        const r = await gw(rota, { method: 'POST', body: '{}' }).catch(() => null);
        if (r && r.ok) return sendJson(res, 200, { ok: true });
        ultimo = r;
      }
      return sendJson(res, 200, { ok: false, erro: ultimo ? await gwErro(ultimo) : 'Gateway não respondeu.' });
    }
    if (action === 'labels') {
      const v = validarSessao(body.nome, '');
      const r = await gw(`/api/${v.id}/labels`).catch(() => null);
      if (!r || !r.ok) return sendJson(res, 200, { ok: false, labels: [], erro: r ? await gwErro(r) : 'Gateway não respondeu.' });
      const data = await r.json().catch(() => []);
      const labels = (Array.isArray(data) ? data : []).map(l => ({ id: String(l.id || ''), nome: l.name || l.nome || String(l.id || '') }));
      return sendJson(res, 200, { ok: true, labels });
    }
    if (action === 'labelChat') {
      const v = validarSessao(body.nome, '');
      const chatId = String(body.chatId || '');
      const labelId = String(body.labelId || '');
      if (!chatId || !labelId) return sendJson(res, 400, { ok: false, erro: 'Conversa e etiqueta obrigatórias.' });
      const metodo = body.remover ? 'DELETE' : 'PUT';
      const r = await gw(`/api/${v.id}/labels/${encodeURIComponent(labelId)}/chats/${encodeURIComponent(chatId)}`, { method: metodo, body: '{}' }).catch(() => null);
      if (!r || !r.ok) return sendJson(res, 200, { ok: false, erro: r ? await gwErro(r) : 'Gateway não respondeu.' });
      return sendJson(res, 200, { ok: true });
    }

    if (action === 'chatInfo') {
      const v = validarSessao(body.nome, '');
      const chatId = String(body.chatId || '');
      if (!/^[\w.-]+@(c\.us|g\.us|lid)$/.test(chatId)) return sendJson(res, 400, { ok: false, erro: 'Conversa inválida.' });
      const grupo = /@g\.us$/.test(chatId);
      const rotas = grupo
        ? [`/api/${v.id}/groups/${encodeURIComponent(chatId)}`, `/api/${v.id}/chats/${encodeURIComponent(chatId)}`]
        : [`/api/contacts?contactId=${encodeURIComponent(chatId)}&session=${encodeURIComponent(v.id)}`, `/api/${v.id}/chats/${encodeURIComponent(chatId)}`];
      let info = null;
      for (const rota of rotas) {
        const r = await gw(rota, { timeoutMs: 30000 }).catch(() => null);
        if (r && r.ok) { const d = await r.json().catch(() => null); if (d && typeof d === 'object') { info = d; if (grupo && (d.participants || d.groupMetadata)) break; if (!grupo) break; } }
      }
      const meta = (info && (info.groupMetadata || info.metadata)) || info || {};
      const brutos = meta.participants || (info && info.participants) || [];
      const idTxt = x => typeof x === 'string' ? x : (x && (x._serialized || x.id && (x.id._serialized || x.id) || (x.user ? x.user + '@' + (x.server || 'c.us') : ''))) || '';
      const participantes = (Array.isArray(brutos) ? brutos : []).map(p => {
        const pid = idTxt(p.id || p);
        return { id: pid, numero: pid.replace(/@.*$/, ''), nome: p.name || p.pushName || p.notify || (p.contact && (p.contact.name || p.contact.pushName)) || pid.replace(/@.*$/, ''), admin: !!(p.isAdmin || p.isSuperAdmin || p.admin === 'admin' || p.admin === 'superadmin'), foto: p.picture || (p.contact && p.contact.profilePicUrl) || '' };
      }).filter(p => p.id);
      return sendJson(res, 200, {
        ok: true, grupo,
        nome: (info && (info.name || info.subject)) || meta.subject || '',
        descricao: meta.desc || meta.description || (info && info.description) || '',
        sobre: (info && (info.about || info.status)) || '',
        foto: (info && (info.picture || info.image || info.profilePicUrl)) || '',
        criadoEm: meta.creation ? meta.creation * 1000 : null,
        dono: idTxt(meta.owner || ''),
        participantes,
        totalParticipantes: participantes.length || meta.size || null,
        bloqueado: !!(info && info.isBlocked),
        silenciado: !!(info && (info.isMuted || info.muteExpiration)),
        temporarias: (meta.ephemeralDuration || (info && info.ephemeralDuration)) || null,
        disponivel: !!info,
      });
    }
    if (action === 'chatAction') {
      // Silenciar/bloquear/limpar/apagar no gateway (best-effort WAHA):
      // tenta as rotas conhecidas; se nenhuma aceitar, avisa sem fingir.
      const v = validarSessao(body.nome, '');
      const chatId = String(body.chatId || '');
      const op = String(body.op || '');
      if (!/^[\w.-]+@(c\.us|g\.us|lid)$/.test(chatId)) return sendJson(res, 400, { ok: false, erro: 'Conversa inválida.' });
      const enc = encodeURIComponent(chatId);
      const tentativas = {
        mute: [['PUT', `/api/${v.id}/chats/${enc}/mute`, { duration: 60 * 60 * 24 * 365 }], ['POST', `/api/${v.id}/chats/${enc}/mute`, {}]],
        unmute: [['PUT', `/api/${v.id}/chats/${enc}/unmute`, {}], ['POST', `/api/${v.id}/chats/${enc}/unmute`, {}]],
        block: [['POST', `/api/contacts/block?session=${encodeURIComponent(v.id)}`, { contactId: chatId }], ['PUT', `/api/${v.id}/contacts/${enc}/block`, {}]],
        unblock: [['POST', `/api/contacts/unblock?session=${encodeURIComponent(v.id)}`, { contactId: chatId }], ['PUT', `/api/${v.id}/contacts/${enc}/unblock`, {}]],
        clear: [['POST', `/api/${v.id}/chats/${enc}/clear`, {}], ['DELETE', `/api/${v.id}/chats/${enc}/messages`, null]],
        delete: [['DELETE', `/api/${v.id}/chats/${enc}`, null], ['POST', `/api/${v.id}/chats/${enc}/delete`, {}]],
      }[op];
      if (!tentativas) return sendJson(res, 400, { ok: false, erro: 'Ação inválida.' });
      let ultimo = null;
      for (const [metodo, rota, corpo] of tentativas) {
        const r = await gw(rota, { method: metodo, timeoutMs: 30000, body: corpo ? JSON.stringify(corpo) : undefined }).catch(() => null);
        if (r && r.ok) return sendJson(res, 200, { ok: true });
        ultimo = r;
      }
      return sendJson(res, 200, { ok: false, erro: ultimo ? await gwErro(ultimo) : 'Gateway não respondeu.' });
    }
    if (action === 'stop') {
      const v = validarSessao(body.nome, '');
      // Logout limpa o vínculo: sem isso a religação automática do status
      // reviveria uma sessão que o dono mandou desconectar.
      await gw(`/api/sessions/${v.id}/logout`, { method: 'POST', body: '{}' }).catch(() => {});
      const r = await gw(`/api/sessions/${v.id}/stop`, { method: 'POST', body: '{}' });
      if (!r.ok && r.status !== 404) return sendJson(res, 200, { ok: false, erro: await gwErro(r) });
      return sendJson(res, 200, { ok: true });
    }
    return sendJson(res, 400, { ok: false, erro: 'Ação inválida.' });
  } catch (e) {
    return sendJson(res, e.statusCode || 500, { ok: false, erro: e.message || 'Erro.' });
  }
}
