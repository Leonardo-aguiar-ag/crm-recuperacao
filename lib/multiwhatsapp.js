// MultiWhatsApp web (26/12/2026): lógica pura do gateway de sessões.
// Arquitetura: Vercel (serverless) NÃO segura socket do WhatsApp Web, então
// as sessões vivem num gateway sempre ligado compatível com WAHA
// (MULTIWA_GATEWAY_URL + MULTIWA_GATEWAY_TOKEN nas envs da Vercel, nunca no
// chat/front). O 2666 oficial (coexistência Meta) também pode conectar por
// QR a pedido do dono, com aviso de risco visível na tela.
export const NUMERO_OFICIAL = '5511934152666';
export const PRESETS = [
  { id: 'oficial-2666', nome: 'Principal tráfego pago', numero: NUMERO_OFICIAL, tipo: 'gateway', aviso: 'Oficial Meta em coexistência: conectar por QR aqui é possível, mas gateway não oficial pode restringir/banir o número e afetar a coexistência. Sem disparo neste número.' },
  { id: 'disparos-6740', nome: 'Disparos / vendas-form', numero: '5511942876740', tipo: 'gateway', aviso: 'Risco de restrição em disparo em massa.' },
  { id: 'pessoal-3692', nome: 'Pessoal', numero: '558591833692', tipo: 'gateway', aviso: 'Número pessoal — conectar só se quiser.' },
  { id: 'restrito-9676', nome: 'Restrito 16/12', numero: '5511934319676', tipo: 'gateway', aviso: 'Restringiu em 16/12 — não forçar.' },
  { id: 'banido-3328', nome: 'Banido 16/12', numero: '5511926923328', tipo: 'bloqueado', aviso: 'Banido em 16/12 — não reconectar.' },
];
export function slugSessao(v) {
  return String(v || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
}
export function validarSessao(nome, numero) {
  const id = slugSessao(nome);
  let digitos = String(numero || '').replace(/\D/g, '');
  if (digitos.length === 10 || digitos.length === 11) digitos = '55' + digitos;
  if (!id) return { ok: false, erro: 'Nome da sessão obrigatório.' };
  if (digitos && !/^55\d{10,11}$/.test(digitos)) return { ok: false, erro: 'Número inválido (DDD + número).' };
  return { ok: true, id, numero: digitos };
}
export function statusCanonico(s) {
  const v = String(s || '').toUpperCase();
  if (v === 'WORKING' || v === 'CONNECTED') return 'conectado';
  if (v === 'SCAN_QR_CODE' || v === 'STARTING') return 'aguardando_qr';
  if (v === 'FAILED') return 'falhou';
  return 'desconectado';
}
export function chatIdDeTelefone(tel) {
  const d = String(tel || '').replace(/\D/g, '');
  const full = d.length === 10 || d.length === 11 ? '55' + d : d;
  return /^55\d{10,11}$/.test(full) ? full + '@c.us' : '';
}
// Sessão criada pelo "Adicionar número" ganha id do nome digitado (ex.:
// "numero-principal"), diferente do id do preset ("oficial-2666"). Sem
// casar pelo número conectado, ao recarregar a página o card mostrava
// Desconectado e a caixa única abria a sessão errada (vazia).
export function presetDaSessao(sessao) {
  if (!sessao) return null;
  const numero = String(sessao.numero || '').replace(/\D/g, '');
  return PRESETS.find(p => p.id === sessao.id)
    || (numero ? PRESETS.find(p => p.numero === numero) : null)
    || null;
}
export function gatewayConfig(env = process.env) {
  const url = String(env.MULTIWA_GATEWAY_URL || '').replace(/\/+$/, '');
  return { configurado: /^https:\/\//.test(url), url, temToken: !!env.MULTIWA_GATEWAY_TOKEN };
}
// O WAHA devolve media.url com a origem interna dele (ex.:
// http://localhost:3000/api/files/...), inalcançável da Vercel — era o
// "Não baixou a mídia do gateway" ao abrir foto. Reescreve a origem pro
// domínio público do gateway, mantendo caminho/query, e garante ?session=.
// Sem media.url (histórico antigo), monta /api/files/{messageId}.{ext}.
export function urlsMidiaGateway(gatewayUrl, mediaUrl, sessao, messageId, mimetype) {
  const base = String(gatewayUrl || '').replace(/\/+$/, '');
  const urls = [];
  const add = u => { if (u && !urls.includes(u)) urls.push(u); };
  const comSessao = u => {
    if (!sessao || /[?&]session=/.test(u)) return u;
    return u + (u.includes('?') ? '&' : '?') + 'session=' + encodeURIComponent(sessao);
  };
  if (mediaUrl) {
    try {
      const u = new URL(mediaUrl, base + '/');
      add(comSessao(base + u.pathname + u.search));
      add(base + u.pathname + u.search);
    } catch {
      add(comSessao(base + (String(mediaUrl).startsWith('/') ? mediaUrl : '/' + mediaUrl)));
    }
  }
  if (messageId) {
    const ext = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif',
      'audio/ogg': 'ogg', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'video/mp4': 'mp4',
      'application/pdf': 'pdf' }[String(mimetype || '').split(';')[0].trim()] || '';
    if (ext) add(comSessao(`${base}/api/files/${encodeURIComponent(messageId)}.${ext}`));
    else for (const e of ['jpg','png','webp','ogg','mp4','pdf']) add(comSessao(`${base}/api/files/${encodeURIComponent(messageId)}.${e}`));
    add(comSessao(`${base}/api/files/${encodeURIComponent(messageId)}`));
  }
  return urls;
}

// --- Mídia no histórico/lista -------------------------------------------------
// WEBJS devolve body de foto como base64 da miniatura (/9j/… jpeg, iVBOR…
// png). Sem tratar, isso vazava como texto na prévia da lista (Mumu) e a
// bolha virava placeholder "📎 Mídia" sem foto. Aqui: prévia vira rótulo,
// texto some e a miniatura vai separada pra bolha mostrar a foto na hora.
export const ROTULOS_MIDIA = { midia: '📎 Mídia', image: '📷 Foto', video: '🎥 Vídeo', audio: '🎤 Áudio', ptt: '🎤 Áudio', document: '📄 Documento', sticker: '🏷 Figurinha', location: '📍 Localização', vcard: '👤 Contato' };
const PREFIXOS_IMG = [ ['/9j/', 'image/jpeg'], ['iVBOR', 'image/png'], ['R0lGOD', 'image/gif'], ['UklGR', 'image/webp'] ];
export function pareceBase64(texto) {
  const t = String(texto || '').trim();
  if (t.length < 80) return false;
  if (/^data:[^;,]+;base64,/i.test(t)) return true;
  return /^[A-Za-z0-9+/=_-]+$/.test(t.replace(/\s+/g, ''));
}
export function miniaturaDe(texto) {
  let t = String(texto || '').trim().replace(/\s+/g, '');
  const dataUrl = t.match(/^data:(image\/[a-z0-9.+-]+);base64,(.+)$/i);
  if (dataUrl) return dataUrl[2].length <= 900000 ? `data:${dataUrl[1]};base64,${dataUrl[2]}` : '';
  if (!t || t.length > 900000) return '';
  const achado = PREFIXOS_IMG.find(([p]) => t.startsWith(p));
  return achado ? `data:${achado[1]};base64,${t}` : '';
}
function legendaLimpa(m) {
  const c = String((m && (m.caption || (m._data && m._data.caption))) || '').trim();
  return c && !pareceBase64(c) ? c.slice(0, 500) : '';
}
export function previaMensagem(m) {
  if (!m) return '';
  const tipo = m.type || (m._data && m._data.type) || '';
  const legenda = legendaLimpa(m);
  if (legenda) return legenda;
  if (ROTULOS_MIDIA[tipo]) return ROTULOS_MIDIA[tipo];
  const corpo = String(m.body || (m._data && m._data.body) || '');
  if (pareceBase64(corpo)) return miniaturaDe(corpo) ? '📷 Foto' : '📎 Mídia';
  return corpo.slice(0, 200);
}
export function textoMensagem(m) {
  const legenda = legendaLimpa(m);
  if (legenda) return legenda;
  const corpo = String((m && m.body) || '');
  if (pareceBase64(corpo)) return '';
  const tipo = (m && (m.type || (m._data && m._data.type))) || '';
  if (ROTULOS_MIDIA[tipo] && corpo === ROTULOS_MIDIA[tipo]) return '';
  return corpo;
}
export function tipoMensagem(m) {
  const bruto = String((m && (m.type || (m._data && m._data.type))) || '').toLowerCase();
  const aliases = { imagem:'image', photo:'image', picture:'image', voice:'ptt', file:'document', arquivo:'document', audio:'audio' };
  const tipo = aliases[bruto] || bruto;
  if (tipo && tipo !== 'chat' && tipo !== 'text') return tipo;
  const mime = String((m && ((m.media && m.media.mimetype) || m.mimetype || (m._data && m._data.mimetype))) || '');
  if (mime.startsWith('image/')) return 'image';
  if (mime.startsWith('video/')) return 'video';
  if (mime.startsWith('audio/')) return 'audio';
  if (mime) return 'document';
  // Foto do WEBJS: body é base64 da miniatura (às vezes data: ou grande
  // demais pra miniatura) — continua sendo foto clicável, nunca texto.
  if (pareceBase64(m && m.body) || pareceBase64(m && m._data && m._data.body)) return 'image';
  if (m && (m.hasMedia || (m.media && (m.media.url || m.media.mimetype || m.media.filename)))) return 'midia';
  return tipo || 'chat';
}
export function temMidiaMensagem(m) {
  if (!m) return false;
  return !!m.hasMedia || !!ROTULOS_MIDIA[tipoMensagem(m)]
    || pareceBase64(m.body) || pareceBase64(m._data && m._data.body)
    || !!(m.media && (m.media.url || m.media.mimetype || m.media.filename || m.media.data))
    || !!((m._data && m._data.mimetype) || m.mimetype || m.filename || (m._data && m._data.filename));
}
export function idMensagem(m, chatId) {
  if (!m) return '';
  if (typeof m.id === 'string' && m.id) return m.id;
  if (typeof m.messageId === 'string' && m.messageId) return m.messageId;
  if (m.key && typeof m.key.id === 'string' && m.key.id) {
    const remoto = m.key.remoteJid || chatId || '';
    return remoto ? `${m.key.fromMe || m.fromMe ? 'true' : 'false'}_${remoto.replace('@s.whatsapp.net','@c.us')}_${m.key.id}` : m.key.id;
  }
  const candidatos = [m.id, m._data && m._data.id];
  for (const c of candidatos) {
    if (c && typeof c === 'object') {
      if (c._serialized) return c._serialized;
      if (c.id) {
        const remoto = c.remote || chatId || '';
        if (remoto) return `${c.fromMe || m.fromMe ? 'true' : 'false'}_${remoto}_${c.id}`;
        return String(c.id);
      }
    }
  }
  return '';
}
