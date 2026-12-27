// Integração Meta WhatsApp (Cloud API / coexistência) -> CRM (25/12/2026).
// Webhook oficial da Meta: quando o cliente clica no anúncio (Click to
// WhatsApp) e manda a primeira mensagem, a Meta chama
// POST /api/meta-whatsapp-webhook (rewrite -> meta-alerts?action=...,
// consolidado pelo limite de 12 funções do Hobby) e o lead nasce no CRM
// em "Em Atendimento", com nome/telefone/campanha do referral — sem
// cadastro manual. NENHUMA mensagem é enviada ao cliente aqui, e o
// número 2666 NÃO é migrado por este código: conectar o número na
// plataforma da Meta (coexistência com o app) é passo manual do
// Leonardo, documentado em docs/META-WHATSAPP-WEBHOOK.md.
//
// Segurança (fail-closed):
// - GET de verificação: hub.verify_token comparado em tempo constante
//   com META_WHATSAPP_VERIFY_TOKEN (Vercel); sem a variável, 503.
// - POST: assinatura X-Hub-Signature-256 (HMAC-SHA256 do corpo bruto
//   com META_APP_SECRET) obrigatória; sem segredo/corpo bruto, recusa.
// - Idempotência: cada message.id vira doc em meta_whatsapp_events no
//   mesmo commit atômico do lead; reentrega da Meta não duplica lead
//   nem histórico. Dedupe também por telefone (lead/cliente existente
//   só é atualizado, status nunca é rebaixado/reaberto por webhook).
// - CRM só tráfego pago: lead NOVO só nasce com referral de anúncio
//   (Click to WhatsApp) OU com código de campanha visível na primeira
//   mensagem (SM1/OF1/... — ex.: "(SM1-15)" do anúncio/FAQ, quando a
//   coexistência entrega a mensagem sem o objeto referral). Mensagem
//   sem referral e sem código de quem já está no CRM atualiza o
//   contato; de desconhecido, é ignorada (sem inventar origem).
// - Standby (Conversation Routing / Meta Business Agent como primary):
//   o payload NÃO traz value.messages — traz value.standby.messages e
//   value.standby.contacts. Ler só value.messages descartava em silêncio
//   todo lead entregue em standby (200, 0 extraídas). Corrigido 27/12.
// - Diagnóstico (Regina SM1 25/12 21h não caiu): todo POST loga um
//   resumo JSON (campos recebidos, referral/código por mensagem com
//   telefone mascarado, resultado) e echoes do app (smb_message_echoes)
//   viram evento em meta_whatsapp_events — assim dá p/ distinguir
//   "Meta não chamou" de "chamou sem referral" nos logs da Vercel.
//   Erro do Firestore só vira "duplicado" se for precondition de
//   documento já existente; outro 400/409 retorna 502 p/ Meta
//   reentregar, nunca é mascarado como sucesso.
import crypto from 'node:crypto';
import { codigoEmTexto } from './origem.js';
import { normalizarTelefoneBR, acharLeadPorTelefone } from './painel-sync.js';
import { dispararPushLeadNovo } from './push.js';
import { chaveIp, criarLimitador, responderSeLimitado, logSeguranca } from './http-security.js';

const limiteGeral = criarLimitador({ limite: 600 });
const MAX_CORPO_BYTES = 256 * 1024;

const truncar = (v, max) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max);
const digitos = v => String(v == null ? '' : v).replace(/\D/g, '');
const semAcento = v => truncar(v, 200).normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '').toLowerCase();

function igualTempoConstante(a, b) {
  const ba = Buffer.from(String(a || ''));
  const bb = Buffer.from(String(b || ''));
  return ba.length > 0 && ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

// Segredo colado na Vercel pode vir com espaço/quebra/aspas envolventes.
function limparSegredo(v) {
  let s = String(v || '').trim();
  if (s.length >= 2 && ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'")))) {
    s = s.slice(1, -1).trim();
  }
  return s;
}

// Assinatura oficial: "sha256=" + HMAC-SHA256(corpo bruto, app secret).
function assinaturaValida(rawBody, header, appSecretBruto) {
  const appSecret = limparSegredo(appSecretBruto);
  if (!appSecret || rawBody == null) return false;
  const recebido = String(header || '').trim().toLowerCase();
  if (!recebido.startsWith('sha256=')) return false;
  const esperado = 'sha256=' + crypto.createHmac('sha256', appSecret)
    .update(rawBody).digest('hex');
  return igualTempoConstante(recebido, esperado);
}

// Telefone do wa_id: BR normalizado com DDI 55; internacional mantém os
// dígitos como vieram (ex.: Angola). '' se implausível.
function normalizarWaId(valor) {
  const d = digitos(valor);
  if (d.length < 8 || d.length > 15) return '';
  const br = normalizarTelefoneBR(d);
  if (br) return br;
  return d.startsWith('55') ? '' : d;
}

// Extrai as mensagens de entrada do payload da Meta. Aceita os campos
// "messages" e "standby" (roteamento de conversa); ignora statuses
// (entregue/lido) e echoes (tratados à parte, só p/ diagnóstico).
function extrairMensagens(payload) {
  const mensagens = [];
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return mensagens;
  if (payload.object && payload.object !== 'whatsapp_business_account') return mensagens;
  for (const entry of Array.isArray(payload.entry) ? payload.entry : []) {
    for (const change of Array.isArray(entry?.changes) ? entry.changes : []) {
      if (change?.field !== 'messages' && change?.field !== 'standby') continue;
      const value = change.value || {};
      // standby: mensagens/contatos vivem em value.standby.*; messages: em value.*
      const caixa = (change.field === 'standby' && value.standby && typeof value.standby === 'object')
        ? value.standby : value;
      const contatos = new Map();
      for (const c of [...(Array.isArray(caixa.contacts) ? caixa.contacts : []),
        ...(Array.isArray(value.contacts) ? value.contacts : [])]) {
        if (c?.wa_id) contatos.set(digitos(c.wa_id), truncar(c.profile?.name, 120));
      }
      for (const msg of Array.isArray(caixa.messages) ? caixa.messages : []) {
        const telefone = normalizarWaId(msg?.from);
        const id = truncar(msg?.id, 200);
        if (!telefone || !id) continue;
        const referral = (msg.referral && typeof msg.referral === 'object') ? msg.referral : null;
        const texto = truncar(
          msg.text?.body || msg.button?.text || msg.interactive?.button_reply?.title
          || msg.interactive?.list_reply?.title || '', 280);
        const campanha = codigoEmTexto([
          referral?.headline, referral?.body, referral?.source_url,
          referral?.welcome_message?.text, texto,
        ].filter(Boolean).join(' '));
        const tsSeg = Number(msg.timestamp);
        mensagens.push({
          campo: change.field,
          id,
          telefone,
          nome: contatos.get(digitos(msg.from)) || '',
          texto,
          tipo: truncar(msg.type, 40),
          em: Number.isFinite(tsSeg) && tsSeg > 0
            ? new Date(tsSeg * 1000).toISOString() : '',
          phoneNumberId: truncar(value.metadata?.phone_number_id, 40),
          displayPhoneNumber: digitos(value.metadata?.display_phone_number),
          referral: referral ? {
            sourceId: truncar(referral.source_id, 60),
            sourceType: truncar(referral.source_type, 40),
            headline: truncar(referral.headline, 200),
            ctwaClid: truncar(referral.ctwa_clid, 200),
          } : null,
          campanha,
        });
      }
    }
  }
  return mensagens;
}

// Echoes do WhatsApp Business app (coexistência): mensagens que o
// Leonardo envia pelo celular. Não criam lead (saída p/ desconhecido
// pode ser qualquer contato); só registram evento de diagnóstico —
// se o echo chega e a mensagem do cliente não, o problema está na
// entrega do campo "messages", não neste endpoint.
function extrairEchoes(payload) {
  const echoes = [];
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return echoes;
  if (payload.object && payload.object !== 'whatsapp_business_account') return echoes;
  for (const entry of Array.isArray(payload.entry) ? payload.entry : []) {
    for (const change of Array.isArray(entry?.changes) ? entry.changes : []) {
      if (change?.field !== 'smb_message_echoes' && change?.field !== 'standby') continue;
      const value = change.value || {};
      const lista = change.field === 'standby'
        ? (Array.isArray(value.standby?.message_echoes) ? value.standby.message_echoes : [])
        : (Array.isArray(value.message_echoes) ? value.message_echoes : []);
      for (const echo of lista) {
        // standby echo: {id, timestamp, message:{to,type,text:{body}}}
        const corpo = (echo?.message && typeof echo.message === 'object') ? echo.message : echo;
        const telefone = normalizarWaId(corpo?.to || echo?.recipient_id);
        const id = truncar(echo?.id, 200);
        if (!telefone || !id) continue;
        echoes.push({
          id, telefone, campo: change.field,
          texto: truncar(corpo?.text?.body || echo?.text?.body || '', 280),
          tipo: truncar(corpo?.type || echo?.type, 40),
          phoneNumberId: truncar(value.metadata?.phone_number_id, 40),
          displayPhoneNumber: digitos(value.metadata?.display_phone_number),
        });
      }
    }
  }
  return echoes;
}

function camposRecebidos(payload) {
  const campos = [];
  for (const entry of Array.isArray(payload?.entry) ? payload.entry : []) {
    for (const change of Array.isArray(entry?.changes) ? entry.changes : []) {
      if (change?.field) campos.push(String(change.field));
    }
  }
  return campos;
}

function idEvento(messageId) {
  return 'mwa_' + crypto.createHash('sha256').update(String(messageId)).digest('hex').slice(0, 40);
}

function entradaHistorico(msg, iso) {
  const partes = [msg.referral
    ? 'Mensagem no WhatsApp via anúncio Meta'
    : 'Mensagem no WhatsApp com código de campanha'];
  if (msg.campanha) partes.push(`Campanha ${msg.campanha}`);
  if (msg.referral?.headline) partes.push(`Anúncio: ${msg.referral.headline}`);
  if (msg.texto) partes.push(`Primeira mensagem: ${msg.texto}`);
  return {
    em: msg.em || iso, tipo: 'meta-whatsapp:mensagem',
    texto: partes.join(' · ').slice(0, 600), sessao: 'meta-whatsapp',
  };
}

function montarLeadNovo(msg, { ownerUid, organizationId, iso }) {
  const nome = msg.nome || 'Sem nome';
  return {
    nome,
    searchNome: semAcento(msg.nome),
    telefone: `+${msg.telefone}`,
    telefoneNormalizado: `+${msg.telefone}`,
    searchTelefone: msg.telefone,
    email: '', searchEmail: '', cpf: '', searchCpf: '',
    cidade: '', uf: '',
    status: 'Em Atendimento',
    origem: 'Tráfego Pago',
    campanha: msg.campanha || '',
    codigoOrigem: msg.campanha || '',
    codigo: msg.campanha || '',
    codigoAnuncio: msg.campanha || '',
    origemEvidencia: msg.referral ? 'meta-referral' : 'meta-codigo-mensagem',
    fonte: msg.campanha ? `Tráfego Pago · ${msg.campanha}` : 'Tráfego Pago · WhatsApp Meta',
    fonteVenda: 'Tráfego Pago',
    origin: 'meta-whatsapp',
    origin_id: msg.id,
    metaReferral: msg.referral || {},
    obs: `Lead automático do WhatsApp Meta${msg.referral ? ' (Click to WhatsApp)' : ' (código na primeira mensagem)'}.${msg.campanha ? ` Campanha ${msg.campanha}.` : ''}${msg.referral?.headline ? `\nAnúncio: ${msg.referral.headline}` : ''}${msg.texto ? `\nPrimeira mensagem: ${msg.texto}` : ''}`,
    abertura: msg.em || iso,
    ultimoContato: msg.em || iso,
    ultimaInteracaoEm: msg.em || iso,
    ultimaMensagemPreview: msg.texto || '',
    dataRetorno: '', followupDue: '',
    historico: [entradaHistorico(msg, iso)],
    historicoStatus: [{
      de: null, para: 'Em Atendimento', em: msg.em || iso,
      por: 'meta-whatsapp', motivo: 'Lead do anúncio Meta',
    }],
    userId: ownerUid,
    organizationId: organizationId || ownerUid,
    responsavelId: ownerUid,
    vendedorId: ownerUid,
    createdBy: 'meta-whatsapp',
    updatedBy: 'meta-whatsapp',
    updatedAt: iso,
  };
}

// Atualização de quem já está no CRM: contato/histórico/campanha que
// falta. Status, responsável e origem gravados nunca são sobrescritos.
function camposAtualizacao(existente, msg, iso) {
  const historico = [...(Array.isArray(existente.historico) ? existente.historico : []),
    entradaHistorico(msg, iso)].slice(-100);
  const campos = {
    historico,
    ultimoContato: msg.em || iso,
    ultimaInteracaoEm: msg.em || iso,
    updatedAt: iso,
    updatedBy: 'meta-whatsapp',
  };
  if (msg.texto) campos.ultimaMensagemPreview = msg.texto;
  if (msg.nome && (!String(existente.nome || '').trim()
    || semAcento(existente.nome) === 'sem nome')) {
    campos.nome = msg.nome;
    campos.searchNome = semAcento(msg.nome);
  }
  if (msg.campanha && !existente.codigo && !existente.codigoOrigem) {
    campos.codigo = msg.campanha;
    campos.campanha = msg.campanha;
    campos.codigoOrigem = msg.campanha;
    campos.origemEvidencia = 'meta-referral';
  }
  if (msg.referral && !existente.metaReferral) campos.metaReferral = msg.referral;
  return campos;
}

function queryParams(req) {
  const params = { ...(req.query || {}) };
  try {
    const url = new URL(req.url || '', 'http://localhost');
    for (const [k, v] of url.searchParams) if (!(k in params)) params[k] = v;
  } catch { /* query do framework basta */ }
  return params;
}

// Número exibido confere com o 2666: aceita mesmo se o
// META_WHATSAPP_PHONE_NUMBER_ID da Vercel estiver trocado (ex.: WABA id
// no lugar do phone_number_id) — antes isso descartava todo lead como
// 'ignorado-outro-numero' em silêncio.
const DISPLAY_2666 = '5511934152666';
function numeroAceito(item, phoneNumberIdEsperado) {
  if (!phoneNumberIdEsperado) return true;
  if (!item.phoneNumberId || item.phoneNumberId === phoneNumberIdEsperado) return true;
  return item.displayPhoneNumber === DISPLAY_2666;
}

function createMetaWhatsappWebhookHandler({
  env = process.env,
  createDb,
  sendJson,
  now = () => new Date(),
  pushLeadNovo = dispararPushLeadNovo,
} = {}) {
  return async function handler(req, res) {
    const verifyToken = limparSegredo(env.META_WHATSAPP_VERIFY_TOKEN);
    const appSecrets = [env.META_APP_SECRET, env.META_WHATSAPP_APP_SECRET]
      .map(limparSegredo).filter((v, i, a) => v && a.indexOf(v) === i);
    const appSecret = appSecrets[0] || '';

    // Verificação do webhook (Meta chama GET uma vez ao configurar).
    if (req.method === 'GET') {
      const q = queryParams(req);
      if (!verifyToken) return sendJson(res, 503, { ok: false, error: 'not_configured' });
      if (q['hub.mode'] === 'subscribe'
        && igualTempoConstante(q['hub.verify_token'], verifyToken)
        && q['hub.challenge']) {
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        return res.status(200).send(String(q['hub.challenge']));
      }
      logSeguranca({ evento: 'auth_falha', endpoint: 'meta-whatsapp-webhook', status: 403, motivo: 'verify_token_invalido' });
      return sendJson(res, 403, { ok: false, error: 'forbidden' });
    }
    if (req.method !== 'POST') {
      return sendJson(res, 405, { ok: false, error: 'method_not_allowed' });
    }
    if (responderSeLimitado(res, limiteGeral.consumir(chaveIp(req, 'meta-whatsapp-webhook')), sendJson)) {
      logSeguranca({ evento: 'rate_limit', endpoint: 'meta-whatsapp-webhook', status: 429, motivo: 'geral' });
      return;
    }
    if (!appSecret) return sendJson(res, 503, { ok: false, error: 'not_configured' });
    let rawBody = req.rawBody ?? (typeof req.body === 'string' ? req.body : null);
    // Fallback: se a plataforma já entregou o corpo parseado sem rawBody,
    // valida sobre o JSON re-serializado (melhor que recusar tudo).
    if (rawBody == null && req.body && typeof req.body === 'object') {
      try { rawBody = JSON.stringify(req.body); } catch { rawBody = null; }
    }
    if (rawBody != null && Buffer.byteLength(rawBody) > MAX_CORPO_BYTES) {
      return sendJson(res, 413, { ok: false, error: 'payload_too_large' });
    }
    if (!appSecrets.some(segredo => assinaturaValida(rawBody, req.headers?.['x-hub-signature-256'], segredo))) {
      logSeguranca({
        evento: 'auth_falha', endpoint: 'meta-whatsapp-webhook', status: 401,
        motivo: 'assinatura_invalida',
        secret_len: appSecret.length,
        corpo_bytes: rawBody == null ? 0 : Buffer.byteLength(rawBody),
        tem_header: Boolean(req.headers?.['x-hub-signature-256']),
        tem_raw: req.rawBody != null,
      });
      return sendJson(res, 401, { ok: false, error: 'unauthorized' });
    }
    let payload = req.body;
    if (typeof payload === 'string' || Buffer.isBuffer(payload)) {
      try { payload = JSON.parse(String(payload)); }
      catch { return sendJson(res, 400, { ok: false, error: 'invalid_json' }); }
    }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      return sendJson(res, 400, { ok: false, error: 'invalid_payload' });
    }
    const ownerUid = env.CRM_LEAD_OWNER_UID || '';
    if (!ownerUid) return sendJson(res, 503, { ok: false, error: 'not_configured' });
    const db = createDb();
    if (!db) return sendJson(res, 503, { ok: false, error: 'not_configured' });

    const phoneNumberIdEsperado = truncar(env.META_WHATSAPP_PHONE_NUMBER_ID, 40);
    const mensagensPayload = extrairMensagens(payload);
    const echoesPayload = extrairEchoes(payload);
    const mensagensExtraidas = mensagensPayload.length;
    const echoesExtraidos = echoesPayload.length;
    const iso = now().toISOString();
    let criados = 0; let atualizados = 0; let duplicados = 0; let ignorados = 0;
    const detalhe = [];
    const registrar = (msg, resultado) => detalhe.push({
      tel4: String(msg.telefone || '').slice(-4),
      campo: msg.campo || 'smb_message_echoes',
      referral: !!msg.referral, campanha: msg.campanha || '', resultado,
    });
    try {
      // Echoes do app: só evento de diagnóstico, nunca cria lead.
      for (const echo of echoesPayload) {
        if (!numeroAceito(echo, phoneNumberIdEsperado)) { ignorados++; registrar(echo, 'ignorado-outro-numero'); continue; }
        const eventoId = idEvento(echo.id);
        if (await db.getDoc(`meta_whatsapp_events/${eventoId}`)) { duplicados++; registrar(echo, 'duplicado'); continue; }
        await db.commit([{
          path: `meta_whatsapp_events/${eventoId}`,
          data: {
            messageId: echo.id, telefone: echo.telefone, campanha: '',
            temReferral: false, campo: echo.campo || 'smb_message_echoes',
            recebidoEm: iso, userId: ownerUid, leadId: '', resultado: 'echo',
          },
          currentDocument: { exists: false },
        }]);
        registrar(echo, 'echo');
      }
      for (const msg of mensagensPayload) {
        if (!numeroAceito(msg, phoneNumberIdEsperado)) { ignorados++; registrar(msg, 'ignorado-outro-numero'); continue; }
        const eventoId = idEvento(msg.id);
        if (await db.getDoc(`meta_whatsapp_events/${eventoId}`)) { duplicados++; registrar(msg, 'duplicado'); continue; }

        // Dedupe por telefone nos formatos já gravados (com/sem DDI).
        const variantes = [...new Set([msg.telefone,
          msg.telefone.startsWith('55') ? msg.telefone.slice(2) : ''])].filter(Boolean);
        const buscas = [];
        for (const colecao of ['leads', 'clients']) {
          for (const variante of variantes) {
            buscas.push(db.query(colecao, {
              where: { field: 'searchTelefone', op: 'EQUAL', value: variante }, limit: 5,
            }).then(rows => ({ colecao, rows })));
          }
        }
        const resultados = await Promise.all(buscas);
        const daOrg = data => data && (data.organizationId === ownerUid
          || (!data.organizationId && data.userId === ownerUid)
          || data.responsavelId === ownerUid);
        let existente = null; let colecaoExistente = 'leads';
        for (const { colecao, rows } of resultados) {
          const achado = acharLeadPorTelefone(rows.filter(r => daOrg(r.data)), msg.telefone);
          if (achado) { existente = achado; colecaoExistente = colecao; break; }
        }

        const eventoDoc = {
          messageId: msg.id, telefone: msg.telefone, campanha: msg.campanha || '',
          temReferral: !!msg.referral, campo: msg.campo || 'messages',
          recebidoEm: iso, userId: ownerUid,
        };
        if (existente) {
          const campos = camposAtualizacao(existente.data, msg, iso);
          await db.commit([
            { path: `${colecaoExistente}/${existente.id}`, data: campos, updateMask: Object.keys(campos) },
            { path: `meta_whatsapp_events/${eventoId}`, data: { ...eventoDoc, leadId: existente.id, resultado: 'atualizado' }, currentDocument: { exists: false } },
          ]);
          atualizados++; registrar(msg, 'atualizado');
        } else if (msg.referral || msg.campanha) {
          // ID determinístico por telefone: clique repetido não duplica.
          const leadId = `meta_wa_${msg.telefone}`;
          const doc = montarLeadNovo(msg, {
            ownerUid, organizationId: env.CRM_LEAD_ORGANIZATION_ID || ownerUid, iso,
          });
          await db.commit([
            { path: `leads/${leadId}`, data: doc },
            { path: `meta_whatsapp_events/${eventoId}`, data: { ...eventoDoc, leadId, resultado: msg.referral ? 'criado' : 'criado-codigo' }, currentDocument: { exists: false } },
          ]);
          criados++; registrar(msg, msg.referral ? 'criado' : 'criado-codigo');
          try {
            await pushLeadNovo(db, { uid: ownerUid, nome: doc.nome, leadId, env });
          } catch { /* push nunca desfaz o lead */ }
        } else {
          // Sem referral, sem código e fora do CRM: não cria (CRM só
          // tráfego pago), mas registra o evento p/ reentrega não
          // reprocessar e p/ diagnóstico ficar visível no banco.
          await db.commit([{
            path: `meta_whatsapp_events/${eventoId}`,
            data: { ...eventoDoc, leadId: '', resultado: 'ignorado-sem-referral-sem-codigo' },
            currentDocument: { exists: false },
          }]);
          ignorados++; registrar(msg, 'ignorado-sem-referral-sem-codigo');
        }
      }
    } catch (error) {
      // Só precondition de documento já existente é duplicado de
      // reentrega simultânea. Outro 400/409 é erro real: 502 p/ Meta
      // reentregar, com o motivo no log (antes era mascarado como
      // sucesso e o lead sumia sem rastro).
      const jaExiste = error.firestoreStatus === 'FAILED_PRECONDITION'
        || error.firestoreStatus === 'ALREADY_EXISTS'
        || /already_exists/i.test(String(error.message || ''));
      if (jaExiste) {
        console.log(JSON.stringify({
          tipo: 'meta-whatsapp-webhook', campos: camposRecebidos(payload), mensagens_extraidas: mensagensExtraidas, echoes_extraidos: echoesExtraidos,
          criados, atualizados, duplicados: duplicados + 1, ignorados, detalhe,
        }));
        return sendJson(res, 200, { ok: true, criados, atualizados, duplicados: duplicados + 1, ignorados });
      }
      console.error('meta-whatsapp-webhook:', error.status || '', error.firestoreStatus || '', error.message);
      // 502 faz a Meta reentregar depois (idempotência protege).
      return sendJson(res, 502, { ok: false, error: 'webhook_failed' });
    }
    console.log(JSON.stringify({
      tipo: 'meta-whatsapp-webhook', campos: camposRecebidos(payload), mensagens_extraidas: mensagensExtraidas, echoes_extraidos: echoesExtraidos,
      criados, atualizados, duplicados, ignorados, detalhe,
    }));
    return sendJson(res, 200, { ok: true, criados, atualizados, duplicados, ignorados });
  };
}

export {
  assinaturaValida, extrairMensagens, extrairEchoes, normalizarWaId, idEvento,
  montarLeadNovo, camposAtualizacao, createMetaWhatsappWebhookHandler,
};
