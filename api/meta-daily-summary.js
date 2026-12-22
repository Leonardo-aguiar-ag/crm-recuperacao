// GET/POST /api/meta-daily-summary — resumo diário das Campanhas Meta
// pronto para o agendamento das 9h enviar ao Leonardo no WhatsApp.
// Resume o dia anterior fechado (America/Fortaleza): gasto, conversas,
// custo/conversa x meta, melhor campanha, alertas e sugestão de verba.
// Autenticação: CRM_ALERTS_SECRET (fail-closed) OU dono logado.
// mode=preview não grava dedupe; sem preview, o mesmo dia não repete.
// Este endpoint NÃO envia WhatsApp nem escreve na Meta.
import { requireFirebaseUser, sendJson } from '../lib/firebase-auth.js';
import { createFirestoreClient } from '../lib/firestore-rest.js';
import { hasValidServerSecret } from '../lib/server-secret.js';
import {
  aggregateMetaInsights, crmCountsByCode, evaluateMetaAlerts,
  metaAccountsFromEnv, metaErrorMessage, metaInsightsUrl, metaAccountUrl,
  validateAlertThresholds, DEFAULT_ALERT_THRESHOLDS,
} from '../lib/meta-ads.js';
import { budgetSuggestions, costGoalStatus } from '../lib/meta-operations.js';
import { lerLeadsPeriodo, LIMITE_LEADS_DIA } from '../lib/leads-resumo.js';
import {
  diaAnteriorFortaleza, deslocarDia, whatsappDailySummaryMessage,
} from '../lib/meta-alerts-whatsapp.js';

const STATE_DOC = 'site_meta/meta_daily_summary_whatsapp';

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

async function fetchAccount(fetchImpl, cfg, range, previousRange) {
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
    console.error('meta-daily-summary:', cfg.slot, error.metaError?.code || error.message);
    return {
      ...base, name, error: 'meta_error',
      message: metaErrorMessage(error.metaError, cfg.slot),
      current: null, previous: null,
    };
  }
}

function createMetaDailySummaryHandler({
  env = process.env,
  createDb = createFirestoreClient,
  fetchImpl = fetch,
  requireUser = requireFirebaseUser,
  now = () => new Date(),
} = {}) {
  return async function handler(req, res) {
    res.setHeader('Cache-Control', 'no-store');
    if (!['GET', 'POST'].includes(req.method)) {
      return sendJson(res, 405, { ok: false, error: 'method_not_allowed' });
    }
    if (!hasValidServerSecret(req, ['CRM_ALERTS_SECRET'], env)) {
      let user = null;
      try { user = await requireUser(req); } catch { /* cai no 401 */ }
      const ownerUid = env.CRM_LEAD_OWNER_UID || '';
      if (!user || !ownerUid || user.uid !== ownerUid) {
        return sendJson(res, 401, { ok: false, error: 'unauthorized' });
      }
    }
    const entrada = { ...(req.query || {}), ...(req.body || {}) };
    const preview = entrada.mode === 'preview' || entrada.preview === true || entrada.preview === '1';
    const date = /^\d{4}-\d{2}-\d{2}$/.test(String(entrada.date || ''))
      ? String(entrada.date) : diaAnteriorFortaleza(now());
    const range = { since: date, until: date };
    const previousRange = { since: deslocarDia(date, -1), until: deslocarDia(date, -1) };

    const db = createDb();
    if (!db) return sendJson(res, 503, { ok: false, error: 'not_configured' });

    try {
      const ownerUid = env.CRM_LEAD_OWNER_UID || '';
      const [thresholdsDoc, estado, leadsRows] = await Promise.all([
        db.getDoc('site_meta/meta_alerts').catch(() => null),
        db.getDoc(STATE_DOC).catch(() => null),
        // Quota (item 3): so os leads do dia resumido, projecao enxuta
        // (antes: ate 5.000 leads inteiros por chamada).
        ownerUid
          ? lerLeadsPeriodo(db, { ownerUid, since: date, until: date, limite: LIMITE_LEADS_DIA })
            .then(r => r.rows).catch(() => null)
          : Promise.resolve(null),
      ]);
      if (!preview && estado?.lastPreparedDate === date) {
        return sendJson(res, 200, {
          ok: true, date, suppressed: true, message: null,
          detail: 'Resumo deste dia já preparado; dedupe diário ativo.',
        });
      }
      const valid = validateAlertThresholds(thresholdsDoc?.thresholds || {});
      const thresholds = valid.error ? { ...DEFAULT_ALERT_THRESHOLDS } : valid.thresholds;
      const accounts = await Promise.all(
        metaAccountsFromEnv(env).map(cfg => fetchAccount(fetchImpl, cfg, range, previousRange)));
      const configured = accounts.filter(a => a.configured && !a.error && a.current);
      const totalsRows = configured.flatMap(a => a.current.campaigns.map(c => ({
        date_start: date, campaign_id: c.campaignId, campaign_name: c.campaignName,
        spend: c.spend, impressions: c.impressions, clicks: c.clicks,
        actions: c.conversations ? [{
          action_type: 'onsite_conversion.messaging_conversation_started_7d',
          value: c.conversations,
        }] : [],
        __account: { slot: a.slot, accountId: a.accountId, accountName: a.name },
      })));
      const agregado = aggregateMetaInsights(totalsRows);
      const bestCampaign = agregado.campaigns
        .filter(c => c.conversations > 0)
        .sort((a, b) => a.costPerConversation - b.costPerConversation || b.conversations - a.conversations)[0] || null;
      const alerts = evaluateMetaAlerts(accounts, thresholds)
        .filter(a => a.type !== 'conta-desconectada');
      const suggestions = budgetSuggestions({
        codes: agregado.codes, campaigns: agregado.campaigns, thresholds, days: 1,
      });
      let crm = null;
      if (Array.isArray(leadsRows)) {
        const counts = crmCountsByCode(leadsRows.map(r => r.data), range);
        crm = Object.values(counts).reduce((acc, item) => ({
          leads: acc.leads + item.leads,
          proposals: acc.proposals + item.proposals,
          sales: acc.sales + item.sales,
        }), { leads: 0, proposals: 0, sales: 0 });
      }
      const goal = thresholds.costPerConversationMax || null;
      const summary = {
        date, totals: agregado.totals, bestCampaign, alerts,
        budgetSuggestions: suggestions, goal,
        goalStatus: costGoalStatus(
          agregado.totals.costPerConversation, goal, agregado.totals.conversations).label,
        crm,
      };
      const message = whatsappDailySummaryMessage(summary);
      if (!preview) {
        await db.setDoc(STATE_DOC, {
          lastPreparedDate: date, preparedAt: now().toISOString(),
        });
      }
      return sendJson(res, 200, {
        ok: true, date, preview, suppressed: false,
        configured: configured.length > 0,
        summary, message,
        activation: 'Envio no WhatsApp depende de CRM_ALERTS_SECRET na Vercel e do agendamento das 9h ativado; este endpoint só prepara a mensagem.',
      });
    } catch (error) {
      console.error('meta-daily-summary:', error.message);
      return sendJson(res, 502, { ok: false, error: 'meta_daily_summary_failed' });
    }
  };
}

export { createMetaDailySummaryHandler };
export default createMetaDailySummaryHandler();
