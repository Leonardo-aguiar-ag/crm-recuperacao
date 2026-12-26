// Integração TikTok Leads -> CRM (26/12/2026).
// Formulário instantâneo "Cotação Hapvida MEI/família CNPJ" do TikTok
// Ads: quando o lead envia o formulário, o TikTok (app de desenvolvedor
// TikTok for Business, assinatura LEAD) ou um conector (Zapier/Make no
// Leads Center) chama POST /api/tiktok-lead-webhook (rewrite ->
// meta-alerts?action=tiktok-lead-webhook, consolidado pelo limite de 12
// funções do Hobby) e o lead nasce no CRM em "Em Atendimento", origem
// Tráfego Pago · TikTok, com cidade/idades/CNPJ-MEI nas observações.
// NENHUMA mensagem é enviada ao cliente aqui. Passo manual de
// assinatura/segredos: docs/TIKTOK-LEADS-CRM.md.
//
// Segurança (fail-closed):
// - Assinatura oficial TikTok-Signature "t=<ts>,s=<hmac>" =
//   HMAC-SHA256("<ts>.<corpo bruto>", TIKTOK_WEBHOOK_SECRET), com
//   janela anti-replay; OU token genérico (Authorization: Bearer /
//   x-crm-webhook-token == TIKTOK_LEAD_WEBHOOK_TOKEN) p/ Zapier/Make.
// - Sem nenhuma das duas variáveis na Vercel: 503, nunca aceita lead
//   sem autenticação. Segredo nunca no chat/repo.
// - Trava de origem: se o payload trouxer advertiser_id/page_id, só
//   aceita a conta/formulário do Leonardo (configuráveis por env
//   TIKTOK_ADVERTISER_ID / TIKTOK_LEAD_PAGE_ID).
// - Idempotência: cada lead_id vira doc em tiktok_lead_events no mesmo
//   commit atômico do lead; reentrega não duplica. Dedupe também por
//   telefone (lead/cliente existente só é atualizado, status nunca é
//   rebaixado/reaberto por webhook).
import crypto from 'node:crypto';
import { normalizarTelefoneBR, acharLeadPorTelefone } from './painel-sync.js';
import { dispararPushLeadNovo } from './push.js';
import { chaveIp, criarLimitador, responderSeLimitado, logSeguranca } from './http-security.js';

const limiteGeral = criarLimitador({ limite: 600 });
const MAX_CORPO_BYTES = 256 * 1024;
const JANELA_REPLAY_MS = 10 * 60 * 1000;
// Conta de anúncios e formulário criados em 26/12/2026 (rascunho).
const ADVERTISER_PADRAO = '7723701304572919829';
const PAGE_PADRAO = '7723686579247612168';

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

// Assinatura oficial do TikTok: header "TikTok-Signature: t=...,s=..."
// com s = HMAC-SHA256("t.corpo bruto", secret do app). Timestamp fora
// da janela anti-replay (passado ou futuro) recusa.
function assinaturaTiktokValida(rawBody, header, secretBruto, agoraMs = Date.now()) {
  const secret = limparSegredo(secretBruto);
  if (!secret || rawBody == null) return false;
  const partes = {};
  for (const trecho of String(header || '').split(',')) {
    const [k, ...resto] = trecho.split('=');
    if (k && resto.length) partes[k.trim()] = resto.join('=').trim();
  }
  const t = partes.t || '';
  const s = (partes.s || '').toLowerCase();
  if (!/^\d+$/.test(t) || !/^[0-9a-f]{64}$/.test(s)) return false;
  // TikTok manda timestamp em segundos; aceita ms se vier com 13 dígitos.
  const tsMs = t.length >= 13 ? Number(t) : Number(t) * 1000;
  if (!Number.isFinite(tsMs) || Math.abs(agoraMs - tsMs) > JANELA_REPLAY_MS) return false;
  const esperado = crypto.createHmac('sha256', secret)
    .update(`${t}.`).update(rawBody).digest('hex');
  return igualTempoConstante(s, esperado);
}

function tokenGenericoValido(req, tokenBruto) {
  const token = limparSegredo(tokenBruto);
  if (!token) return false;
  const auth = String(req.headers?.authorization || '').trim();
  const bearer = auth.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : '';
  const header = String(req.headers?.['x-crm-webhook-token'] || '').trim();
  return igualTempoConstante(bearer, token) || igualTempoConstante(header, token);
}

// Telefone: BR normalizado com DDI 55; internacional mantém dígitos.
function normalizarTelefone(valor) {
  const d = digitos(valor);
  if (d.length < 8 || d.length > 15) return '';
  const br = normalizarTelefoneBR(d);
  if (br) return br;
  return d.startsWith('55') ? '' : d;
}

// Valor de campo do formulário: string, número ou array de valores.
function valorCampo(v) {
  if (Array.isArray(v)) return truncar(v.map(x => valorCampo(x)).filter(Boolean).join(', '), 300);
  if (v && typeof v === 'object') return truncar(v.value ?? v.answer ?? v.text ?? '', 300);
  return truncar(v, 300);
}

// Achata as respostas do formulário em pares nome->valor, aceitando:
// - field_data/lead_data/questions_answers: [{name|question, values|answer}]
// - objeto plano {nome: ..., whatsapp: ...} (Zapier/Make)
// - perguntas personalizadas do formulário do Leonardo (idades, CNPJ/MEI)
function achatarCampos(fonte) {
  const campos = {};
  if (!fonte || typeof fonte !== 'object') return campos;
  const listas = [fonte.field_data, fonte.lead_data, fonte.questions_answers,
    fonte.questions, fonte.answers, fonte.fields];
  for (const lista of listas) {
    if (!Array.isArray(lista)) continue;
    for (const item of lista) {
      if (!item || typeof item !== 'object') continue;
      const nome = semAcento(item.name || item.question || item.label || item.key || '');
      const valor = valorCampo(item.values ?? item.value ?? item.answer ?? item.text);
      if (nome && valor && !(nome in campos)) campos[nome] = valor;
    }
  }
  for (const [k, v] of Object.entries(fonte)) {
    if (v == null || typeof v === 'object') continue;
    const nome = semAcento(k);
    if (nome && !(nome in campos)) campos[nome] = valorCampo(v);
  }
  return campos;
}

function pegar(campos, padroes) {
  for (const [nome, valor] of Object.entries(campos)) {
    if (padroes.some(p => p.test(nome))) return valor;
  }
  return '';
}

function montarLeadBruto(fonte, extras = {}) {
  const campos = achatarCampos(fonte);
  const nome = pegar(campos, [/^(nome|name|full_name|nome_completo)$/, /nome|name/]);
  const telefoneBruto = pegar(campos,
    [/whatsapp/, /telefone|phone|celular|mobile/]);
  const email = pegar(campos, [/e-?mail/]);
  let cidade = pegar(campos, [/cidade|city/]);
  let uf = pegar(campos, [/^(uf|estado|state)$/]);
  // Campo único "Cidade/UF" do formulário: "São Paulo/SP".
  const cidadeUf = cidade.match(/^(.*?)[\s,/|-]+([A-Za-z]{2})$/);
  if (!uf && cidadeUf) { cidade = cidadeUf[1].trim(); uf = cidadeUf[2].toUpperCase(); }
  // "cidade" contém "idade": exige fronteira de palavra.
  const idades = pegar(campos, [/(^|[^a-z])idades?([^a-z]|$)/, /(^|[^a-z])ages?([^a-z]|$)/]);
  const cnpjMei = pegar(campos, [/cnpj|mei/]);
  return {
    leadId: truncar(extras.leadId
      || fonte?.lead_id || fonte?.leadId || fonte?.id || '', 200),
    advertiserId: truncar(extras.advertiserId
      || fonte?.advertiser_id || fonte?.advertiserId || '', 60),
    pageId: truncar(extras.pageId
      || fonte?.page_id || fonte?.pageId || fonte?.form_id || '', 60),
    nome: truncar(nome, 120),
    telefone: normalizarTelefone(telefoneBruto),
    telefoneBruto: truncar(telefoneBruto, 40),
    email: truncar(email, 160).toLowerCase(),
    cidade: truncar(cidade, 80),
    uf: truncar(uf, 2).toUpperCase(),
    idades: truncar(idades, 120),
    cnpjMei: truncar(cnpjMei, 120),
    criadoEm: truncar(extras.criadoEm || fonte?.created_time
      || fonte?.create_time || fonte?.created_at || '', 40),
  };
}

// Extrai os leads do payload. Formato oficial TikTok:
// {object: 1|"lead", entry: [{changes: [{field, value: {...lead...}}]}]}
// Formato genérico (Zapier/Make): objeto plano ou {lead|data: {...}}.
function extrairLeads(payload) {
  const leads = [];
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return leads;
  let oficial = false;
  for (const entry of Array.isArray(payload.entry) ? payload.entry : []) {
    for (const change of Array.isArray(entry?.changes) ? entry.changes : []) {
      const value = change?.value;
      if (!value || typeof value !== 'object') continue;
      oficial = true;
      leads.push(montarLeadBruto(value, {
        leadId: value.lead_id || value.leadId || entry.id,
        advertiserId: value.advertiser_id || entry.advertiser_id,
        pageId: value.page_id || entry.page_id,
        criadoEm: value.created_time || value.create_time,
      }));
    }
  }
  if (oficial) return leads;
  const fonte = (payload.lead && typeof payload.lead === 'object') ? payload.lead
    : (payload.data && typeof payload.data === 'object' && !Array.isArray(payload.data))
      ? payload.data : payload;
  leads.push(montarLeadBruto(fonte, {
    advertiserId: payload.advertiser_id,
    pageId: payload.page_id || payload.form_id,
  }));
  return leads;
}

function idEvento(lead) {
  const base = lead.leadId
    || [lead.telefone, lead.email, lead.nome, lead.idades, lead.cnpjMei].join('|');
  return 'tt_' + crypto.createHash('sha256').update(String(base)).digest('hex').slice(0, 40);
}

function detalhesTexto(lead) {
  const partes = [];
  if (lead.cidade) partes.push(`Cidade: ${lead.cidade}${lead.uf ? '/' + lead.uf : ''}`);
  if (lead.idades) partes.push(`Idades: ${lead.idades}`);
  if (lead.cnpjMei) partes.push(`CNPJ/MEI: ${lead.cnpjMei}`);
  if (lead.email) partes.push(`E-mail: ${lead.email}`);
  return partes;
}

function entradaHistorico(lead, iso) {
  const partes = ['Lead do formulário TikTok Ads', ...detalhesTexto(lead)];
  return {
    em: iso, tipo: 'tiktok:lead',
    texto: partes.join(' · ').slice(0, 600), sessao: 'tiktok-leads',
  };
}

function montarLeadNovo(lead, { ownerUid, organizationId, iso }) {
  const nome = lead.nome || 'Sem nome';
  const detalhes = detalhesTexto(lead);
  return {
    nome,
    searchNome: semAcento(lead.nome),
    telefone: `+${lead.telefone}`,
    telefoneNormalizado: `+${lead.telefone}`,
    searchTelefone: lead.telefone,
    email: lead.email, searchEmail: semAcento(lead.email),
    cpf: '', searchCpf: '',
    cidade: lead.cidade, uf: lead.uf,
    status: 'Em Atendimento',
    origem: 'Tráfego Pago',
    campanha: '', codigoOrigem: '', codigo: '', codigoAnuncio: '',
    origemEvidencia: 'tiktok-formulario',
    fonte: 'Tráfego Pago · TikTok',
    fonteVenda: 'Tráfego Pago',
    origin: 'tiktok-lead',
    origin_id: lead.leadId,
    tiktokLead: {
      leadId: lead.leadId, advertiserId: lead.advertiserId,
      pageId: lead.pageId, idades: lead.idades, cnpjMei: lead.cnpjMei,
    },
    obs: `Lead automático do formulário TikTok Ads (Cotação Hapvida MEI/família CNPJ).`
      + (detalhes.length ? `\n${detalhes.join('\n')}` : ''),
    abertura: iso,
    ultimoContato: iso,
    ultimaInteracaoEm: iso,
    ultimaMensagemPreview: '',
    dataRetorno: '', followupDue: '',
    historico: [entradaHistorico(lead, iso)],
    historicoStatus: [{
      de: null, para: 'Em Atendimento', em: iso,
      por: 'tiktok-leads', motivo: 'Lead do formulário TikTok Ads',
    }],
    userId: ownerUid,
    organizationId: organizationId || ownerUid,
    responsavelId: ownerUid,
    vendedorId: ownerUid,
    createdBy: 'tiktok-leads',
    updatedBy: 'tiktok-leads',
    updatedAt: iso,
  };
}

// Atualização de quem já está no CRM: contato/histórico e campo que
// falta. Status, responsável e origem gravados nunca são sobrescritos.
function camposAtualizacao(existente, lead, iso) {
  const historico = [...(Array.isArray(existente.historico) ? existente.historico : []),
    entradaHistorico(lead, iso)].slice(-100);
  const campos = {
    historico,
    ultimoContato: iso,
    ultimaInteracaoEm: iso,
    updatedAt: iso,
    updatedBy: 'tiktok-leads',
  };
  if (lead.nome && (!String(existente.nome || '').trim()
    || semAcento(existente.nome) === 'sem nome')) {
    campos.nome = lead.nome;
    campos.searchNome = semAcento(lead.nome);
  }
  if (lead.email && !existente.email) {
    campos.email = lead.email;
    campos.searchEmail = semAcento(lead.email);
  }
  if (lead.cidade && !existente.cidade) campos.cidade = lead.cidade;
  if (lead.uf && !existente.uf) campos.uf = lead.uf;
  const detalhes = detalhesTexto(lead);
  if (detalhes.length) {
    const obsAtual = String(existente.obs || '');
    const bloco = `TikTok Ads: ${detalhes.join(' · ')}`;
    if (!obsAtual.includes(bloco)) {
      campos.obs = (obsAtual ? `${obsAtual}\n${bloco}` : bloco).slice(0, 2000);
    }
  }
  return campos;
}

function createTiktokLeadWebhookHandler({
  env = process.env,
  createDb,
  sendJson,
  now = () => new Date(),
  pushLeadNovo = dispararPushLeadNovo,
} = {}) {
  return async function handler(req, res) {
    if (req.method !== 'POST') {
      return sendJson(res, 405, { ok: false, error: 'method_not_allowed' });
    }
    if (responderSeLimitado(res, limiteGeral.consumir(chaveIp(req, 'tiktok-lead-webhook')), sendJson)) {
      logSeguranca({ evento: 'rate_limit', endpoint: 'tiktok-lead-webhook', status: 429, motivo: 'geral' });
      return;
    }
    const secret = limparSegredo(env.TIKTOK_WEBHOOK_SECRET);
    const token = limparSegredo(env.TIKTOK_LEAD_WEBHOOK_TOKEN);
    if (!secret && !token) return sendJson(res, 503, { ok: false, error: 'not_configured' });

    let rawBody = req.rawBody ?? (typeof req.body === 'string' ? req.body : null);
    if (rawBody == null && req.body && typeof req.body === 'object') {
      try { rawBody = JSON.stringify(req.body); } catch { rawBody = null; }
    }
    if (rawBody != null && Buffer.byteLength(rawBody) > MAX_CORPO_BYTES) {
      return sendJson(res, 413, { ok: false, error: 'payload_too_large' });
    }
    const autenticado = (secret && assinaturaTiktokValida(
      rawBody, req.headers?.['tiktok-signature'], secret, now().getTime()))
      || (token && tokenGenericoValido(req, token));
    if (!autenticado) {
      logSeguranca({
        evento: 'auth_falha', endpoint: 'tiktok-lead-webhook', status: 401,
        motivo: 'assinatura_ou_token_invalido',
        tem_assinatura: Boolean(req.headers?.['tiktok-signature']),
        tem_token: Boolean(req.headers?.authorization || req.headers?.['x-crm-webhook-token']),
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

    const advertiserEsperado = truncar(env.TIKTOK_ADVERTISER_ID, 60) || ADVERTISER_PADRAO;
    const pageEsperada = truncar(env.TIKTOK_LEAD_PAGE_ID, 60) || PAGE_PADRAO;
    const iso = now().toISOString();
    let criados = 0; let atualizados = 0; let duplicados = 0; let ignorados = 0;
    const detalhe = [];
    const registrar = (lead, resultado) => detalhe.push({
      tel4: String(lead.telefone || '').slice(-4), resultado,
    });
    try {
      for (const lead of extrairLeads(payload)) {
        // Trava de origem: ID presente e diferente = outro formulário.
        if ((lead.advertiserId && lead.advertiserId !== advertiserEsperado)
          || (lead.pageId && lead.pageId !== pageEsperada)) {
          ignorados++; registrar(lead, 'ignorado-outro-formulario'); continue;
        }
        const eventoId = idEvento(lead);
        if (await db.getDoc(`tiktok_lead_events/${eventoId}`)) {
          duplicados++; registrar(lead, 'duplicado'); continue;
        }
        const eventoDoc = {
          leadIdTiktok: lead.leadId, telefone: lead.telefone,
          advertiserId: lead.advertiserId, pageId: lead.pageId,
          recebidoEm: iso, userId: ownerUid,
        };
        if (!lead.telefone) {
          await db.commit([{
            path: `tiktok_lead_events/${eventoId}`,
            data: { ...eventoDoc, leadId: '', resultado: 'ignorado-telefone-invalido' },
            currentDocument: { exists: false },
          }]);
          ignorados++; registrar(lead, 'ignorado-telefone-invalido'); continue;
        }
        // Dedupe por telefone nos formatos já gravados (com/sem DDI).
        const variantes = [...new Set([lead.telefone,
          lead.telefone.startsWith('55') ? lead.telefone.slice(2) : ''])].filter(Boolean);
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
          const achado = acharLeadPorTelefone(rows.filter(r => daOrg(r.data)), lead.telefone);
          if (achado) { existente = achado; colecaoExistente = colecao; break; }
        }
        if (existente) {
          const campos = camposAtualizacao(existente.data, lead, iso);
          await db.commit([
            { path: `${colecaoExistente}/${existente.id}`, data: campos, updateMask: Object.keys(campos) },
            { path: `tiktok_lead_events/${eventoId}`, data: { ...eventoDoc, leadId: existente.id, resultado: 'atualizado' }, currentDocument: { exists: false } },
          ]);
          atualizados++; registrar(lead, 'atualizado');
        } else {
          // ID determinístico por telefone: reenvio não duplica lead.
          const leadId = `tiktok_${lead.telefone}`;
          const doc = montarLeadNovo(lead, {
            ownerUid, organizationId: env.CRM_LEAD_ORGANIZATION_ID || ownerUid, iso,
          });
          await db.commit([
            { path: `leads/${leadId}`, data: doc },
            { path: `tiktok_lead_events/${eventoId}`, data: { ...eventoDoc, leadId, resultado: 'criado' }, currentDocument: { exists: false } },
          ]);
          criados++; registrar(lead, 'criado');
          try {
            await pushLeadNovo(db, { uid: ownerUid, nome: doc.nome, leadId, env });
          } catch { /* push nunca desfaz o lead */ }
        }
      }
    } catch (error) {
      // Só precondition de documento já existente é duplicado de
      // reentrega simultânea; outro erro é 502 p/ reentrega.
      const jaExiste = error.firestoreStatus === 'FAILED_PRECONDITION'
        || error.firestoreStatus === 'ALREADY_EXISTS'
        || /already_exists/i.test(String(error.message || ''));
      if (jaExiste) {
        console.log(JSON.stringify({
          tipo: 'tiktok-lead-webhook',
          criados, atualizados, duplicados: duplicados + 1, ignorados, detalhe,
        }));
        return sendJson(res, 200, { ok: true, criados, atualizados, duplicados: duplicados + 1, ignorados });
      }
      console.error('tiktok-lead-webhook:', error.status || '', error.firestoreStatus || '', error.message);
      return sendJson(res, 502, { ok: false, error: 'webhook_failed' });
    }
    console.log(JSON.stringify({
      tipo: 'tiktok-lead-webhook', criados, atualizados, duplicados, ignorados, detalhe,
    }));
    return sendJson(res, 200, { ok: true, criados, atualizados, duplicados, ignorados });
  };
}

export {
  assinaturaTiktokValida, tokenGenericoValido, extrairLeads, idEvento,
  montarLeadNovo, camposAtualizacao, createTiktokLeadWebhookHandler,
  ADVERTISER_PADRAO, PAGE_PADRAO,
};
