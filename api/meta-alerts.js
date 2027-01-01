// GET/POST /api/meta-alerts — alertas da aba Campanhas Meta prontos para a
// verificação agendada do Muse enviar ao Leonardo no WhatsApp.
// Autenticação: segredo de servidor CRM_ALERTS_SECRET (header
// "x-crm-secret" ou "Authorization: Bearer ...", fail-closed sem a
// variável) OU dono logado (token Firebase do dono; App Check só monitoramento desde 15/12/2026).
// Somente leitura na Meta; nenhum token Meta sai daqui. Resposta enxuta:
// alertas novos (dedupe diário persistido), total avaliado e a mensagem
// curta pronta em português (null quando não há alerta novo).
// Ver docs/ALERTAS-WHATSAPP.md.
import { requireFirebaseUser, requireOwner, sendJson } from '../lib/firebase-auth.js';
import { sendPurchaseToMeta } from '../lib/meta-sale.js';
import { sendStageToMeta, META_STAGES } from '../lib/meta-capi.js';
import { createFirestoreClient } from '../lib/firestore-rest.js';
import { pushHandler } from '../lib/push-handler.js';
import { LOGO_ASSETS } from '../lib/logo-assets.js';
import { hasValidServerSecret, hasValidPainelSecret } from '../lib/server-secret.js';
import { validarEvento, montarUpsertLead, acharLeadPorTelefone, origemComprovada } from '../lib/painel-sync.js';
import { validarAcaoPainel, consultasBusca, resumirRegistro, montarLeadManual } from '../lib/painel-crm.js';
import {
  aggregateMetaInsights, evaluateMetaAlerts, metaAccountsFromEnv,
  metaErrorMessage, metaInsightsUrl, metaAccountUrl,
  validateAlertThresholds, DEFAULT_ALERT_THRESHOLDS,
} from '../lib/meta-ads.js';
import { diaFortaleza, filterNewAlerts, whatsappAlertsMessage } from '../lib/meta-alerts-whatsapp.js';
import { selectNewLeadAlerts, leadAlertsMessage } from '../lib/lead-alerts.js';
import { resolverPeriodo } from '../lib/periodos.js';
import { chaveIp, criarLimitador, responderSeLimitado, logSeguranca } from '../lib/http-security.js';
import { createEquipeHandler } from '../lib/equipe-handler.js';
import { createAgendamentoHandler } from '../lib/agendamento.js';
import { createPosVendaHandler, podeAcessarRegistro } from '../lib/pos-venda.js';
import { GOOGLE_STAGES, buildGoogleQueueDoc, sendOfflineConversion, googleQueueCsv } from '../lib/google-ads.js';
import { buildFilaAvaliacao, marcaAvaliacaoEnviada, ehVenda } from '../lib/avaliacao-pos-venda.js';
import { AVALIACAO_ASSETS } from '../lib/avaliacao-assets.js';
import { createTecnicoSegurancaHandler } from '../lib/tecnico-seguranca.js';
import { multiWhatsAppHandler } from '../lib/multiwhatsapp-handler.js';
import { createCrmLogoHandler } from '../lib/crm-logo-handler.js';
import { createMetaWhatsappWebhookHandler } from '../lib/meta-whatsapp-webhook.js';
import { createTiktokLeadWebhookHandler } from '../lib/tiktok-lead-webhook.js';
import { requireActiveMember } from '../lib/firebase-auth.js';
import { financeiroHandler } from '../lib/financeiro-handler.js';
// Painel é um cliente só (IP do Leonardo): teto geral folgado; balde
// apertado só para falha de segredo/token, que o uso legítimo não gera.
const limitePainelGeral = criarLimitador({ limite: 300 });
const limiteFalhaAuth = criarLimitador({ limite: 30 });
function falhaAuth(req, res, endpoint) {
  logSeguranca({ evento: 'auth_falha', endpoint, status: 401, motivo: 'credencial_invalida' });
  if (responderSeLimitado(res, limiteFalhaAuth.consumir(chaveIp(req, 'meta-alerts-auth')), sendJson)) return true;
  sendJson(res, 401, { ok: false, error: 'unauthorized' });
  return true;
}

const STATE_DOC = 'site_meta/meta_alerts_whatsapp';

async function fetchInsights(fetchImpl, cfg, name, urlInicial) {
  const rows = [];
  let url = urlInicial;
  for (let page = 0; page < 10 && url; page++) {
    const r = await fetchImpl(url, {
      headers: { Authorization: `Bearer ${cfg.token}`, Accept: 'application/json' },
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok || data.error) {
      const error = new Error('meta_error');
      error.metaError = data.error;
      throw error;
    }
    for (const row of (Array.isArray(data.data) ? data.data : [])) {
      rows.push({ ...row, __account: { slot: cfg.slot, accountId: cfg.accountId, accountName: name } });
    }
    url = data.paging?.next || null;
  }
  return rows;
}

async function fetchAccountAlerts(fetchImpl, cfg, range, previousRange) {
  const base = { slot: cfg.slot, accountId: cfg.accountId, configured: cfg.configured, missing: cfg.missing };
  if (!cfg.configured) return { ...base, name: null, error: null, current: null, previous: null };
  let name = null;
  try {
    const r = await fetchImpl(metaAccountUrl(cfg.accountId), {
      headers: { Authorization: `Bearer ${cfg.token}`, Accept: 'application/json' },
    });
    const data = await r.json().catch(() => ({}));
    if (r.ok && data.name) name = String(data.name);
  } catch { /* nome é só rótulo */ }
  try {
    const [rows, previousRows] = await Promise.all([
      fetchInsights(fetchImpl, cfg, name, metaInsightsUrl(cfg.accountId, range)),
      fetchInsights(fetchImpl, cfg, name, metaInsightsUrl(cfg.accountId, previousRange)),
    ]);
    return {
      ...base, name, error: null,
      current: aggregateMetaInsights(rows),
      previous: aggregateMetaInsights(previousRows),
    };
  } catch (error) {
    console.error('meta-alerts:', cfg.slot, error.metaError?.code || error.message);
    return {
      ...base, name, error: 'meta_error',
      message: metaErrorMessage(error.metaError, cfg.slot),
      current: null, previous: null,
    };
  }
}

// Dependências injetáveis para teste; produção usa as reais.
function createMetaAlertsHandler({
  env = process.env,
  createDb = createFirestoreClient,
  fetchImpl = fetch,
  requireUser = requireFirebaseUser,
  now = () => new Date(),
} = {}) {
  const equipeHandler = createEquipeHandler({ env, createDb, requireUser, now });
  const agendamentoHandler = createAgendamentoHandler({ env, createDb, requireUser, agora: now });
  const posVendaHandler = createPosVendaHandler({ env, createDb, requireUser, agora: now });
  const tecnicoSegurancaHandler = createTecnicoSegurancaHandler({ env, createDb, requireUser, agora: now });
  const crmLogoHandler = createCrmLogoHandler({ createDb, requireUser: requireActiveMember, now });
  const metaWhatsappWebhookHandler = createMetaWhatsappWebhookHandler({ env, createDb, sendJson, now });
  const tiktokLeadWebhookHandler = createTiktokLeadWebhookHandler({ env, createDb, sendJson, now });
  return async function handler(req, res) {
    res.setHeader('Cache-Control', 'no-store');
    // Corpo bruto (bodyParser desligado abaixo): necessário p/ conferir a
    // assinatura HMAC do webhook Meta sobre os bytes exatos recebidos.
    // Para as demais ações, o JSON é parseado aqui como antes.
    if (['POST','PATCH','DELETE'].includes(req.method) && req.body === undefined && typeof req.on === 'function') {
      const chunks = []; let total = 0; let grande = false;
      for await (const chunk of req) {
        total += chunk.length;
        if (total > 2 * 1024 * 1024) { grande = true; break; }
        chunks.push(chunk);
      }
      if (grande) return sendJson(res, 413, { ok: false, error: 'payload_too_large' });
      req.rawBody = Buffer.concat(chunks);
      const texto = req.rawBody.toString('utf8');
      if (!texto) req.body = {};
      else { try { req.body = JSON.parse(texto); } catch { req.body = texto; } }
    }
    // /api/financeiro (rewrite -> ?rota=financeiro; action=conta/sync-meta
    // preservado): consolidado aqui pelo limite de 12 funcoes do Hobby.
    if ((req.query || {}).rota === 'financeiro') return financeiroHandler(req, res);
    // /api/meta-whatsapp-webhook (rewrite -> ?action=meta-whatsapp-webhook):
    // lead do anúncio Click to WhatsApp nasce no CRM. Rota também pelo
    // caminho, p/ query hub.* da verificação chegar intacta.
    if ((req.query || {}).action === 'meta-whatsapp-webhook'
      || String(req.url || '').split('?')[0].endsWith('/api/meta-whatsapp-webhook')) {
      return metaWhatsappWebhookHandler(req, res);
    }
    // /api/tiktok-lead-webhook (rewrite -> ?action=tiktok-lead-webhook):
    // lead do formulário TikTok Ads nasce no CRM. Consolidado aqui pelo
    // limite de 12 funções do Hobby; assinatura/token fail-closed.
    if ((req.query || {}).action === 'tiktok-lead-webhook'
      || String(req.url || '').split('?')[0].endsWith('/api/tiktok-lead-webhook')) {
      return tiktokLeadWebhookHandler(req, res);
    }
    // /api/equipe (rewrite -> ?action=equipe): equipe gerente/supervisor/
    // vendedor. Consolidado aqui pelo limite de 12 funcoes do Hobby.
    if ((req.query || {}).action === 'equipe') return equipeHandler(req, res);
    // /api/agendamento (rewrite -> ?action=agendamento): link publico
    // de agendamento por token + criar/listar p/ membro ativo.
    // Consolidado aqui pelo limite de 12 funcoes do Hobby.
    if ((req.query || {}).action === 'agendamento') return agendamentoHandler(req, res);
    // /api/pos-venda (rewrite -> ?action=pos-venda): Etapa 4 — config
    // metas/comissao/permissoes/scripts + link de satisfacao por token.
    if ((req.query || {}).action === 'pos-venda') return posVendaHandler(req, res);
    // /api/tecnico-seguranca (rewrite -> ?action=tecnico-seguranca):
    // Etapa 5 — sessoes, revelar auditado, importacao, fila offline,
    // lixeira 30d, teste de backup e prefs de notificacao.
    if ((req.query || {}).action === 'tecnico-seguranca') return tecnicoSegurancaHandler(req, res);
    // /api/push (rewrite -> ?action=push): inscrição push mobile,
    // desativada sem PUSH_ENABLED/VAPID. Consolidado pelo limite de 12 funções.
    if ((req.query || {}).action === 'multiwhatsapp') return multiWhatsAppHandler(req, res);
    if ((req.query || {}).action === 'push') return pushHandler(req, res, { env, createDb, requireUser });
    // /api/crm-logo (rewrite -> ?action=crm-logo): logo adaptável por upload do gerente.
    if ((req.query || {}).action === 'crm-logo') return crmLogoHandler(req, res);
    // Logo/icones PWA (rewrite /logo-nd-hv.jpg e /icon-*.png): publico,
    // cache longo; base64 em lib/logo-assets.js (push sem binario).
    if ((req.query || {}).action === 'logo-asset') {
      const asset = LOGO_ASSETS[String((req.query || {}).name || '')];
      if (!asset) return sendJson(res, 404, { ok: false, error: 'not_found' });
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      res.setHeader('Content-Type', asset.mime);
      return res.status(200).send(Buffer.from(asset.base64, 'base64'));
    }
    // /api/meta-sale (rewrite -> ?action=meta-sale): venda fechada -> CAPI
    // Purchase. Consolidado aqui porque o plano Hobby da Vercel limita 12
    // funcoes serverless e api/meta-sale.js era a 13a (deploy caia/404).
    // Membro ativo logado; sem token na Vercel nada e enviado.
    if ((req.query || {}).action === 'meta-sale') {
      if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'method_not_allowed' });
      try {
        // Membro ativo (dono ou equipe): transicao de vendedor tambem sinaliza.
        const member = await requireActiveMember(req);
        let body = req.body;
        if (typeof body === 'string') { try { body = JSON.parse(body); } catch { return sendJson(res, 400, { ok: false, error: 'invalid_json' }); } }
        if (!body || typeof body !== 'object') return sendJson(res, 400, { ok: false, error: 'invalid_sale' });
        // Cliente manda SO id+etapa. Consentimento, carimbo, contato e
        // valor vem do documento gravado (leads/clients), nunca do payload:
        // payload forjado nao cria evento nem consentimento.
        const recordId = String(body.id || body.recordId || '').trim().slice(0, 160);
        const stage = META_STAGES[body.stage] ? body.stage : 'venda';
        if (!recordId || /[\s/]/.test(recordId)) return sendJson(res, 400, { ok: false, error: 'invalid_record' });
        const db = createDb();
        if (!db) return sendJson(res, 200, { ok: true, configured: Boolean(env.META_CAPI_ACCESS_TOKEN), sent: false, stage, reason: 'db_unavailable' });
        const doc = (await db.getDoc(`leads/${recordId}`).catch(() => null))
          || (await db.getDoc(`clients/${recordId}`).catch(() => null));
        if (!doc) return sendJson(res, 200, { ok: true, configured: Boolean(env.META_CAPI_ACCESS_TOKEN), sent: false, stage, reason: 'record_not_found' });
        const ownerUid = member.ownerUid || env.CRM_LEAD_OWNER_UID || '';
        const docOrg = doc.organizationId || doc.userId || '';
        if (ownerUid && docOrg && docOrg !== ownerUid) {
          return sendJson(res, 403, { ok: false, error: 'forbidden' });
        }
        const record = { ...doc, id: recordId };
        const result = stage === 'venda' && !body.stage
          ? await sendPurchaseToMeta(record, { env })
          : await sendStageToMeta(record, stage, { env });
        return sendJson(res, 200, { ok: true, ...result });
      } catch (error) {
        if (error.statusCode) {
          logSeguranca({ evento: 'auth_falha', endpoint: 'meta-sale', status: error.statusCode, motivo: 'token_invalido' });
          if (responderSeLimitado(res, limiteFalhaAuth.consumir(chaveIp(req, 'meta-alerts-auth')), sendJson)) return;
        }
        return sendJson(res, error.statusCode || 502, { ok: false, error: error.statusCode ? 'unauthorized' : 'meta_sale_failed' });
      }
    }
    // Artes pos-venda (cartao v3 + Indique & Ganhe): publico, cache
    // longo, sem PII (mesmo padrao do logo-asset).
    if ((req.query || {}).action === 'avaliacao-asset') {
      const asset = AVALIACAO_ASSETS[String((req.query || {}).name || '')];
      if (!asset) return sendJson(res, 404, { ok: false, error: 'not_found' });
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      res.setHeader('Content-Type', asset.mime);
      return res.status(200).send(Buffer.from(asset.base64, 'base64'));
    }
    // /api/google-ads-stage: etapa triagem/proposta/venda -> fila
    // offline (dedupe) + envio so com env/credencial (fail-closed).
    // Cliente manda SO id+etapa; gclid/consentimento vem do documento.
    if ((req.query || {}).action === 'google-ads-stage') {
      if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'method_not_allowed' });
      try {
        const member = await requireActiveMember(req);
        let body = req.body;
        if (typeof body === 'string') { try { body = JSON.parse(body); } catch { return sendJson(res, 400, { ok: false, error: 'invalid_json' }); } }
        if (!body || typeof body !== 'object') return sendJson(res, 400, { ok: false, error: 'invalid_stage' });
        const db = createDb();
        if (!db) return sendJson(res, 200, { ok: true, configured: false, sent: false, queued: false, reason: 'db_unavailable' });
        // Exportacao manual da fila (fallback sem API): so gerente.
        if (body.op === 'exportar-csv') {
          if (member.role !== 'gerente' && !member.isOwner) return sendJson(res, 403, { ok: false, error: 'forbidden' });
          const rows = await db.query('fila_google_ads', {
            where: { field: 'organizationId', op: 'EQUAL', value: member.ownerUid }, limit: 500,
          });
          const pendentes = rows.map(r => ({ id: r.id, ...r.data }))
            .filter(d => ['pendente_config', 'pendente', 'erro'].includes(d.status));
          const csv = googleQueueCsv(pendentes, { conversionName: env.GOOGLE_ADS_CONVERSION_NAME || '' });
          res.setHeader('Content-Type', 'text/csv; charset=utf-8');
          res.setHeader('Content-Disposition', 'attachment; filename="google-ads-conversoes-offline.csv"');
          return res.status(200).send(csv);
        }
        const recordId = String(body.id || body.recordId || '').trim().slice(0, 160);
        const stage = GOOGLE_STAGES[body.stage] ? body.stage : '';
        if (!recordId || /[\s/]/.test(recordId) || !stage) return sendJson(res, 400, { ok: false, error: 'invalid_record' });
        const colecao = (await db.getDoc(`leads/${recordId}`).catch(() => null)) ? 'leads' : 'clients';
        const doc = await db.getDoc(`${colecao}/${recordId}`).catch(() => null);
        if (!doc) return sendJson(res, 200, { ok: true, sent: false, queued: false, stage, reason: 'record_not_found' });
        if (!podeAcessarRegistro({ uid: member.uid, role: member.role, ownerUid: member.ownerUid, registro: doc })) {
          return sendJson(res, 403, { ok: false, error: 'forbidden' });
        }
        const record = { ...doc, id: recordId };
        const fila = buildGoogleQueueDoc(record, stage, { now: now(), env, organizationId: member.ownerUid });
        if (fila.error) return sendJson(res, 200, { ok: true, sent: false, queued: false, stage, reason: fila.error });
        const criou = await db.createDocIfAbsent(`fila_google_ads/${fila.id}`, fila.doc);
        const existente = criou ? fila.doc : await db.getDoc(`fila_google_ads/${fila.id}`).catch(() => null);
        if (existente?.status === 'enviado') {
          return sendJson(res, 200, { ok: true, sent: true, queued: true, duplicate: true, stage, orderId: fila.id });
        }
        const resultado = await sendOfflineConversion(record, stage, { env, fetchImpl, now: now() });
        const iso = now().toISOString();
        const statusFila = resultado.sent ? 'enviado' : (resultado.configured ? 'erro' : 'pendente_config');
        await db.patchDoc(`fila_google_ads/${fila.id}`, {
          status: statusFila, atualizadoEm: iso,
          enviadoEm: resultado.sent ? iso : (existente?.enviadoEm || ''),
          tentativas: (Number(existente?.tentativas) || 0) + (resultado.configured ? 1 : 0),
          ultimoErro: resultado.sent ? '' : (resultado.reason || ''),
        }).catch(() => {});
        // Marca na ficha (visibilidade + dedupe entre telas).
        const marcas = { ...(doc.googleAdsConversoes || {}), [stage]: { orderId: fila.id, status: statusFila, em: iso } };
        await db.patchDoc(`${colecao}/${recordId}`, { googleAdsConversoes: marcas }).catch(() => {});
        return sendJson(res, 200, {
          ok: true, queued: true, duplicate: !criou, stage, orderId: fila.id,
          configured: resultado.configured, sent: resultado.sent,
          ...(resultado.sent ? {} : { reason: resultado.reason, missing: resultado.missing || [] }),
        });
      } catch (error) {
        if (error.statusCode) {
          logSeguranca({ evento: 'auth_falha', endpoint: 'google-ads-stage', status: error.statusCode, motivo: 'token_invalido' });
          if (responderSeLimitado(res, limiteFalhaAuth.consumir(chaveIp(req, 'meta-alerts-auth')), sendJson)) return;
        }
        return sendJson(res, error.statusCode || 502, { ok: false, error: error.statusCode ? 'unauthorized' : 'google_ads_failed' });
      }
    }
    // /api/avaliacao-pos-venda: fila de aprovacao 1 clique ao fechar
    // venda (cartao v3 + Indique & Ganhe + link Google). Nada e
    // enviado sozinho; marcar-enviado e a aprovacao humana.
    if ((req.query || {}).action === 'avaliacao-pos-venda') {
      if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'method_not_allowed' });
      try {
        const member = await requireActiveMember(req);
        let body = req.body;
        if (typeof body === 'string') { try { body = JSON.parse(body); } catch { return sendJson(res, 400, { ok: false, error: 'invalid_json' }); } }
        if (!body || typeof body !== 'object') return sendJson(res, 400, { ok: false, error: 'invalid_payload' });
        const db = createDb();
        if (!db) return sendJson(res, 503, { ok: false, error: 'db_unavailable' });
        const iso = now().toISOString();
        const noEscopo = (d) => member.role === 'gerente' || member.isOwner
          || d.responsavelId === member.uid;
        if (body.op === 'listar') {
          const rows = await db.query('fila_avaliacao_pos_venda', {
            where: { field: 'organizationId', op: 'EQUAL', value: member.ownerUid }, limit: 200,
          });
          const itens = rows.map(r => ({ id: r.id, ...r.data })).filter(noEscopo)
            .sort((a, b) => String(b.criadoEm).localeCompare(String(a.criadoEm)));
          return sendJson(res, 200, { ok: true, itens });
        }
        if (body.op === 'enfileirar') {
          const recordId = String(body.id || body.recordId || '').trim().slice(0, 160);
          if (!recordId || /[\s/]/.test(recordId)) return sendJson(res, 400, { ok: false, error: 'invalid_record' });
          const lead = await db.getDoc(`leads/${recordId}`).catch(() => null);
          const colecao = lead ? 'leads' : 'clients';
          const doc = lead || await db.getDoc(`clients/${recordId}`).catch(() => null);
          if (!doc) return sendJson(res, 200, { ok: true, queued: false, reason: 'record_not_found' });
          if (!podeAcessarRegistro({ uid: member.uid, role: member.role, ownerUid: member.ownerUid, registro: doc })) {
            return sendJson(res, 403, { ok: false, error: 'forbidden' });
          }
          if (!ehVenda(doc)) return sendJson(res, 200, { ok: true, queued: false, reason: 'not_sale' });
          const fila = buildFilaAvaliacao({ ...doc, id: recordId }, {
            organizationId: member.ownerUid,
            registroTipo: colecao === 'clients' ? 'cliente' : 'lead',
            agoraIso: iso,
          });
          if (fila.error) return sendJson(res, 200, { ok: true, queued: false, reason: fila.error });
          const criou = await db.createDocIfAbsent(`fila_avaliacao_pos_venda/${fila.id}`, fila.doc);
          const item = criou ? fila.doc : await db.getDoc(`fila_avaliacao_pos_venda/${fila.id}`).catch(() => fila.doc);
          return sendJson(res, 200, { ok: true, queued: true, duplicate: !criou, item: { id: fila.id, ...item } });
        }
        if (body.op === 'marcar-enviado') {
          const filaId = String(body.filaId || '').trim().slice(0, 160);
          if (!/^aval_[a-f0-9]{40}$/.test(filaId)) return sendJson(res, 400, { ok: false, error: 'invalid_queue_id' });
          const item = await db.getDoc(`fila_avaliacao_pos_venda/${filaId}`).catch(() => null);
          if (!item || item.organizationId !== member.ownerUid || !noEscopo(item)) {
            return sendJson(res, 403, { ok: false, error: 'forbidden' });
          }
          if (item.status === 'enviado') {
            return sendJson(res, 200, { ok: true, duplicate: true, item: { id: filaId, ...item } });
          }
          const atualizado = {
            ...item, status: 'enviado', atualizadoEm: iso,
            aprovadoEm: iso, aprovadoPor: member.uid, enviadoEm: iso, enviadoPor: member.uid,
          };
          await db.patchDoc(`fila_avaliacao_pos_venda/${filaId}`, {
            status: 'enviado', atualizadoEm: iso, aprovadoEm: iso,
            aprovadoPor: member.uid, enviadoEm: iso, enviadoPor: member.uid,
          });
          const colecao = item.registroTipo === 'cliente' ? 'clients' : 'leads';
          await db.patchDoc(`${colecao}/${item.registroId}`,
            marcaAvaliacaoEnviada(filaId, { uid: member.uid, agoraIso: iso })).catch(() => {});
          return sendJson(res, 200, { ok: true, duplicate: false, item: { id: filaId, ...atualizado } });
        }
        return sendJson(res, 400, { ok: false, error: 'invalid_op' });
      } catch (error) {
        if (error.statusCode) {
          logSeguranca({ evento: 'auth_falha', endpoint: 'avaliacao-pos-venda', status: error.statusCode, motivo: 'token_invalido' });
          if (responderSeLimitado(res, limiteFalhaAuth.consumir(chaveIp(req, 'meta-alerts-auth')), sendJson)) return;
        }
        return sendJson(res, error.statusCode || 502, { ok: false, error: error.statusCode ? 'unauthorized' : 'avaliacao_failed' });
      }
    }
    // /api/painel-sync (rewrite -> ?action=painel-sync): Painel
    // Multi-sessão -> CRM. Consolidado aqui pelo limite de 12 funções.
    // Autenticação só pelo header x-painel-secret == PAINEL_SYNC_SECRET
    // (tempo constante, fail-closed sem a variável). Upsert do lead por
    // telefone na conta do dono; nenhum envio a cliente, nenhum log de
    // segredo ou de preview de mensagem.
    if ((req.query || {}).action === 'painel-sync') {
      if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'method_not_allowed' });
      if (responderSeLimitado(res, limitePainelGeral.consumir(chaveIp(req, 'painel-sync')), sendJson)) {
        logSeguranca({ evento: 'rate_limit', endpoint: 'painel-sync', status: 429, motivo: 'geral' });
        return;
      }
      if (!hasValidPainelSecret(req, env)) return falhaAuth(req, res, 'painel-sync');
      let body = req.body;
      if (typeof body === 'string') {
        if (body.length > 16384) return sendJson(res, 413, { ok: false, error: 'payload_too_large' });
        try { body = JSON.parse(body); } catch { return sendJson(res, 400, { ok: false, error: 'invalid_json' }); }
      }
      if (body && typeof body === 'object' && JSON.stringify(body).length > 16384) {
        return sendJson(res, 413, { ok: false, error: 'payload_too_large' });
      }
      const validado = validarEvento(body, now());
      if (!validado.ok) {
        logSeguranca({ evento: 'payload_rejeitado', endpoint: 'painel-sync', status: 400, motivo: validado.error });
        return sendJson(res, 400, { ok: false, error: validado.error });
      }
      const ownerUid = env.CRM_LEAD_OWNER_UID || '';
      if (!ownerUid) return sendJson(res, 503, { ok: false, error: 'not_configured' });
      const db = createDb();
      if (!db) return sendJson(res, 503, { ok: false, error: 'not_configured' });
      try {
        const evento = validado.evento;
        // Busca escopada por telefone (conserto de quota): nao le 500
        // leads a cada evento do painel.
        const rows = await db.query('leads', {
          where: { field: 'searchTelefone', op: 'EQUAL', value: evento.phone }, limit: 5,
        });
        const existente = acharLeadPorTelefone(rows, evento.phone);
        if (!existente && !origemComprovada(evento)) {
          // Sem codigo/etiqueta de trafego pago nao cria lead
          // automatico (CRM so trafego pago): sugestao manual.
          return sendJson(res, 200, { ok: true, created: false, sugestaoCadastro: true });
        }
        const { criar, campos } = montarUpsertLead(
          existente ? existente.data : null, evento, ownerUid, now());
        // ID determinístico na criação: reenvio do mesmo evento não duplica.
        const leadId = existente ? existente.id : `painel_${evento.phone}`;
        await db.commit([{
          path: `leads/${leadId}`,
          data: campos,
          ...(criar ? {} : { updateMask: Object.keys(campos) }),
        }]);
        return sendJson(res, 200, { ok: true, leadId, created: criar, status: campos.status });
      } catch (error) {
        console.error('painel-sync:', error.message);
        return sendJson(res, 502, { ok: false, error: 'painel_sync_failed' });
      }
    }

    // /api/painel-crm (rewrite -> ?action=painel-crm): aba CRM do
    // Painel Multi-WhatsApp sobre a base central (mesmas colecoes do
    // CRM Web). Mesmo segredo/fail-closed do painel-sync; resposta
    // enxuta sem CPF/e-mail; nenhum envio a cliente.
    if ((req.query || {}).action === 'painel-crm') {
      if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'method_not_allowed' });
      if (responderSeLimitado(res, limitePainelGeral.consumir(chaveIp(req, 'painel-crm')), sendJson)) {
        logSeguranca({ evento: 'rate_limit', endpoint: 'painel-crm', status: 429, motivo: 'geral' });
        return;
      }
      if (!hasValidPainelSecret(req, env)) return falhaAuth(req, res, 'painel-crm');
      let body = req.body;
      if (typeof body === 'string') {
        if (body.length > 16384) return sendJson(res, 413, { ok: false, error: 'payload_too_large' });
        try { body = JSON.parse(body); } catch { return sendJson(res, 400, { ok: false, error: 'invalid_json' }); }
      }
      if (body && typeof body === 'object' && JSON.stringify(body).length > 16384) {
        return sendJson(res, 413, { ok: false, error: 'payload_too_large' });
      }
      const validado = validarAcaoPainel(body);
      if (!validado.ok) return sendJson(res, 400, { ok: false, error: validado.error });
      const ownerUid = env.CRM_LEAD_OWNER_UID || '';
      if (!ownerUid) return sendJson(res, 503, { ok: false, error: 'not_configured' });
      const db = createDb();
      if (!db) return sendJson(res, 503, { ok: false, error: 'not_configured' });
      const acao = validado.acao;
      const colecaoDe = tipo => (tipo === 'cliente' ? 'clients' : 'leads');
      const daOrg = data => data && (data.organizationId === ownerUid
        || (!data.organizationId && data.userId === ownerUid));
      try {
        if (acao.action === 'buscar') {
          const where = consultasBusca(acao.q);
          const [leads, clientes] = await Promise.all([
            db.query('leads', { where, limit: 20 }),
            db.query('clients', { where, limit: 20 }),
          ]);
          const resultados = [
            ...leads.filter(r => daOrg(r.data)).map(r => resumirRegistro(r, 'lead')),
            ...clientes.filter(r => daOrg(r.data)).map(r => resumirRegistro(r, 'cliente')),
          ].slice(0, 30).map(({ historico, obs, ...resto }) => resto);
          return sendJson(res, 200, { ok: true, resultados });
        }
        if (acao.action === 'ficha') {
          if (acao.phone) {
            const [leads, clientes] = await Promise.all([
              db.query('leads', { where: { field: 'searchTelefone', op: 'EQUAL', value: acao.phone }, limit: 5 }),
              db.query('clients', { where: { field: 'searchTelefone', op: 'EQUAL', value: acao.phone }, limit: 5 }),
            ]);
            const lead = leads.find(r => daOrg(r.data));
            if (lead) return sendJson(res, 200, { ok: true, ficha: resumirRegistro(lead, 'lead') });
            const cliente = clientes.find(r => daOrg(r.data));
            if (cliente) return sendJson(res, 200, { ok: true, ficha: resumirRegistro(cliente, 'cliente') });
            return sendJson(res, 200, { ok: true, ficha: null });
          }
          const doc = await db.getDoc(`${colecaoDe(acao.tipo)}/${acao.id}`).catch(() => null);
          if (!doc || !daOrg(doc)) return sendJson(res, 200, { ok: true, ficha: null });
          return sendJson(res, 200, {
            ok: true, ficha: resumirRegistro({ id: acao.id, data: doc }, acao.tipo),
          });
        }
        if (acao.action === 'criar') {
          const rows = await db.query('leads', {
            where: { field: 'searchTelefone', op: 'EQUAL', value: acao.telefone }, limit: 5,
          });
          const existente = rows.find(r => daOrg(r.data));
          if (existente) {
            return sendJson(res, 200, { ok: true, id: existente.id, created: false });
          }
          const id = `painel_${acao.telefone}`;
          await db.commit([{ path: `leads/${id}`, data: montarLeadManual(acao, ownerUid, now()) }]);
          return sendJson(res, 200, { ok: true, id, created: true });
        }
        // status / nota / tarefa sobre registro existente da org.
        const colecao = colecaoDe(acao.tipo);
        const doc = await db.getDoc(`${colecao}/${acao.id}`).catch(() => null);
        if (!doc || !daOrg(doc)) return sendJson(res, 404, { ok: false, error: 'not_found' });
        const tsIso = now().toISOString();
        if (acao.action === 'status') {
          const historicoStatus = [...(Array.isArray(doc.historicoStatus) ? doc.historicoStatus : []), {
            de: doc.status || null, para: acao.status, em: tsIso,
            por: 'painel-multisessao', motivo: acao.motivo || '',
          }].slice(-50);
          const historico = [...(Array.isArray(doc.historico) ? doc.historico : []), {
            em: tsIso, tipo: 'painel:status', texto: `Status: ${acao.status}`, sessao: '',
          }].slice(-100);
          await db.commit([{
            path: `${colecao}/${acao.id}`,
            data: { status: acao.status, historicoStatus, historico, updatedAt: tsIso },
            updateMask: ['status', 'historicoStatus', 'historico', 'updatedAt'],
          }]);
          return sendJson(res, 200, { ok: true, status: acao.status });
        }
        if (acao.action === 'nota') {
          const historico = [...(Array.isArray(doc.historico) ? doc.historico : []), {
            em: tsIso, tipo: 'painel:nota', texto: acao.texto, sessao: '',
          }].slice(-100);
          await db.commit([{
            path: `${colecao}/${acao.id}`,
            data: { historico, updatedAt: tsIso },
            updateMask: ['historico', 'updatedAt'],
          }]);
          return sendJson(res, 200, { ok: true });
        }
        // tarefa / proxima acao
        const tarefaId = `painel_${acao.id}_${Date.now().toString(36)}`;
        await db.commit([
          {
            path: `tarefas/${tarefaId}`,
            data: {
              titulo: acao.titulo, tipo: 'Follow-up', data: acao.data || '',
              hora: '', urgencia: 'Normal', descricao: 'Criada pelo Painel Multi-WhatsApp.',
              concluida: false, leadId: acao.tipo === 'lead' ? acao.id : '',
              leadNome: doc.nome || doc.nomeTitular || '',
              userId: ownerUid, organizationId: ownerUid,
              responsavelId: ownerUid, supervisorId: null, createdAt: tsIso,
            },
          },
          {
            path: `${colecao}/${acao.id}`,
            data: {
              proximaAcao: acao.titulo,
              ...(acao.data ? { dataRetorno: acao.data } : {}),
              updatedAt: tsIso,
            },
            updateMask: acao.data
              ? ['proximaAcao', 'dataRetorno', 'updatedAt']
              : ['proximaAcao', 'updatedAt'],
          },
        ]);
        return sendJson(res, 200, { ok: true, tarefaId });
      } catch (error) {
        console.error('painel-crm:', error.message);
        return sendJson(res, 502, { ok: false, error: 'painel_crm_failed' });
      }
    }
    if (!['GET', 'POST'].includes(req.method)) {
      return sendJson(res, 405, { ok: false, error: 'method_not_allowed' });
    }
    // Segredo do agente/cron OU dono logado. Sem nenhum dos dois: 401.
    if (!hasValidServerSecret(req, ['CRM_ALERTS_SECRET'], env)) {
      let user = null;
      try { user = await requireUser(req); } catch { /* cai no 401 abaixo */ }
      const ownerUid = env.CRM_LEAD_OWNER_UID || '';
      if (!user || !ownerUid || user.uid !== ownerUid) {
        return falhaAuth(req, res, 'meta-alerts');
      }
    }

    // ?action=lead-alerts: leads novos desde a ultima verificacao, mensagem
    // pronta p/ o agente entregar no WhatsApp. Sem CPF/e-mail/telefone.
    // Dedupe por id + marca d'agua em site_meta/lead_alerts_whatsapp.
    if ((req.query || {}).action === 'lead-alerts') {
      const ownerUid = env.CRM_LEAD_OWNER_UID || '';
      if (!ownerUid) return sendJson(res, 503, { ok: false, error: 'not_configured' });
      const db = createDb();
      if (!db) return sendJson(res, 503, { ok: false, error: 'not_configured' });
      try {
        const [rows, state] = await Promise.all([
          db.query('leads', { where: { field: 'userId', op: 'EQUAL', value: ownerUid }, limit: 500 }),
          db.getDoc('site_meta/lead_alerts_whatsapp').catch(() => null),
        ]);
        const { alerts, firstRun, state: nextState } = selectNewLeadAlerts(rows, state, now());
        await db.setDoc('site_meta/lead_alerts_whatsapp', nextState);
        return sendJson(res, 200, {
          ok: true, firstRun, totalNew: alerts.length, newLeads: alerts,
          message: leadAlertsMessage(alerts),
        });
      } catch (error) {
        console.error('lead-alerts:', error.message);
        return sendJson(res, 502, { ok: false, error: 'lead_alerts_failed' });
      }
    }

    // Aceita período padrão (30/60/90/120/180/mes/intervalo) e o legado
    // days=1/7/30/90 do agendamento. "Todos" não serve p/ alerta: sem
    // período anterior equivalente, queda de CTR/conversas não é avaliável.
    const entrada = { ...(req.query || {}), ...(req.body || {}) };
    if (entrada.periodo == null && entrada.days == null) entrada.days = 7;
    const janela = resolverPeriodo(entrada, now());
    if (janela.error || janela.periodo === 'todos') {
      return sendJson(res, 400, { ok: false, error: 'invalid_period' });
    }
    const days = janela.days;

    const db = createDb();
    if (!db) return sendJson(res, 503, { ok: false, error: 'not_configured' });

    try {
      const until = now();
      const range = { since: janela.startDate, until: janela.endDate };
      const previousRange = { since: janela.previousStartDate, until: janela.previousEndDate };

      const [thresholdsDoc, estado] = await Promise.all([
        db.getDoc('site_meta/meta_alerts').catch(() => null),
        db.getDoc(STATE_DOC).catch(() => null),
      ]);
      const valid = validateAlertThresholds(thresholdsDoc?.thresholds || {});
      const thresholds = valid.error ? { ...DEFAULT_ALERT_THRESHOLDS } : valid.thresholds;

      const accounts = await Promise.all(
        metaAccountsFromEnv(env).map(cfg => fetchAccountAlerts(fetchImpl, cfg, range, previousRange)));
      const alerts = evaluateMetaAlerts(accounts, thresholds);

      const hoje = diaFortaleza(until);
      const { novos, repetidos, estado: novoEstado } = filterNewAlerts(alerts, estado, hoje);
      // Persiste o dedupe mesmo sem alerta novo (poda entradas velhas).
      await db.setDoc(STATE_DOC, novoEstado);

      return sendJson(res, 200, {
        ok: true,
        periodo: janela.periodo, days, ...range, previousRange, date: hoje,
        thresholds,
        totalAlerts: alerts.length,
        newAlerts: novos,
        suppressedToday: repetidos.length,
        message: whatsappAlertsMessage(novos, { days, periodo: janela.periodo, ...range }),
      });
    } catch (error) {
      console.error('meta-alerts:', error.message);
      return sendJson(res, 502, { ok: false, error: 'meta_alerts_failed' });
    }
  };
}

export { createMetaAlertsHandler };
// Sem bodyParser: o webhook Meta precisa do corpo bruto p/ HMAC; o
// handler acima lê o stream e parseia o JSON das demais ações.
export const config = { api: { bodyParser: false } };
export default createMetaAlertsHandler();
