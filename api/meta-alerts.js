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
import { createFirestoreClient } from '../lib/firestore-rest.js';
import { hasValidServerSecret, hasValidPainelSecret } from '../lib/server-secret.js';
import { validarEvento, montarUpsertLead, acharLeadPorTelefone } from '../lib/painel-sync.js';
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
  return async function handler(req, res) {
    res.setHeader('Cache-Control', 'no-store');
    // /api/equipe (rewrite -> ?action=equipe): equipe gerente/supervisor/
    // vendedor. Consolidado aqui pelo limite de 12 funcoes do Hobby.
    if ((req.query || {}).action === 'equipe') return equipeHandler(req, res);
    // /api/meta-sale (rewrite -> ?action=meta-sale): venda fechada -> CAPI
    // Purchase. Consolidado aqui porque o plano Hobby da Vercel limita 12
    // funcoes serverless e api/meta-sale.js era a 13a (deploy caia/404).
    // Somente dono logado; sem token na Vercel nada e enviado.
    if ((req.query || {}).action === 'meta-sale') {
      if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'method_not_allowed' });
      try {
        await requireOwner(req);
        let body = req.body;
        if (typeof body === 'string') { try { body = JSON.parse(body); } catch { return sendJson(res, 400, { ok: false, error: 'invalid_json' }); } }
        if (!body || typeof body !== 'object') return sendJson(res, 400, { ok: false, error: 'invalid_sale' });
        const ALLOWED = ['id','recordId','numeroProposta','status','nome','nomeTitular','email','emailTitular','telefone','telefoneTitular','whatsapp','cidade','uf','valor','valorComDesconto','valorSemDesconto','valorProposta','planoEscolhido','produto','codigo','codigoAnuncio','dataImplantacao','dataVenda','updatedAt','consentimentoLgpd','consentimento_lgpd','metaConsentimento','cookie_consent','cookieConsent'];
        const record = Object.fromEntries(ALLOWED.filter((k) => k in body).map((k) => [k, body[k]]));
        const result = await sendPurchaseToMeta(record);
        return sendJson(res, 200, { ok: true, ...result });
      } catch (error) {
        if (error.statusCode) {
          logSeguranca({ evento: 'auth_falha', endpoint: 'meta-sale', status: error.statusCode, motivo: 'token_invalido' });
          if (responderSeLimitado(res, limiteFalhaAuth.consumir(chaveIp(req, 'meta-alerts-auth')), sendJson)) return;
        }
        return sendJson(res, error.statusCode || 502, { ok: false, error: error.statusCode ? 'unauthorized' : 'meta_sale_failed' });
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
        const rows = await db.query('leads', {
          where: { field: 'userId', op: 'EQUAL', value: ownerUid }, limit: 500,
        });
        const existente = acharLeadPorTelefone(rows, evento.phone);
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
export default createMetaAlertsHandler();
