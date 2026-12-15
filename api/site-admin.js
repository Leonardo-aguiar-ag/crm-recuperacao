// POST /api/site-admin — painel administrativo do site Hapvida (autenticado).
// Exige ID token Firebase válido E uid === CRM_LEAD_OWNER_UID (só o Leonardo).
// Ações: getState | saveDraft | publish | restore | funnel.
// Publicar/restaurar exigem confirm:true e validam a config no servidor;
// preços só publicam como tabela completa conferida contra o
// price-defaults.json do site (sem conseguir conferir, recusa os preços).
import { requireFirebaseUser, sendJson } from '../lib/firebase-auth.js';
import { createFirestoreClient } from '../lib/firestore-rest.js';
import {
  EVENT_CODES, PRICE_DEFAULTS_URL, aggregateAnalytics, aggregateFunnel,
  countConfigChanges, dailySeries, defaultConfig, funnelRowsFromRaw,
  summarizeChanges, validateConfig,
} from '../lib/site-config.js';

// Cache em memória das chaves/valores padrão de preços do site (5 min).
let priceDefaultsCache = null;
async function fetchPriceDefaults() {
  if (priceDefaultsCache && priceDefaultsCache.exp > Date.now()) return priceDefaultsCache.value;
  try {
    const r = await fetch(PRICE_DEFAULTS_URL, { headers: { Accept: 'application/json' } });
    if (!r.ok) return null;
    const data = await r.json().catch(() => null);
    if (!data || typeof data.prices !== 'object' || data.prices === null) return null;
    const keys = Object.keys(data.prices);
    if (!keys.length || !keys.every(k => Number.isFinite(data.prices[k]) && data.prices[k] > 0)) return null;
    const value = { keys, prices: data.prices, referenceDate: data.referenceDate || null };
    priceDefaultsCache = { value, exp: Date.now() + 5 * 60 * 1000 };
    return value;
  } catch {
    return null;
  }
}

async function readPublished(db) {
  const doc = await db.getDoc('site_config/published');
  if (!doc) return { version: 0, publishedAt: null, publishedBy: null, config: defaultConfig() };
  const validated = validateConfig(doc.config || {});
  return {
    version: Number.isInteger(doc.version) ? doc.version : 0,
    publishedAt: doc.publishedAt || null,
    publishedBy: doc.publishedBy || null,
    config: validated.error ? defaultConfig() : validated.config,
  };
}

// Grava published + histórico (e sincroniza o rascunho) numa transação só.
async function publishConfig(db, { config, publishedBy, summary }) {
  const current = await readPublished(db);
  const version = current.version + 1;
  const publishedAt = new Date().toISOString();
  const record = { version, publishedAt, publishedBy, summary, config };
  await db.commit([
    { path: 'site_config/published', data: record },
    { path: `site_config_history/v${version}`, data: record },
    { path: 'site_config/draft', data: { config, updatedAt: publishedAt, updatedBy: publishedBy } },
  ]);
  return { version, publishedAt, summary };
}

async function validateForPublish(config) {
  if (!config || config.prices === null || config.prices === undefined) {
    return { validated: validateConfig(config || {}), defaults: null };
  }
  const defaults = await fetchPriceDefaults();
  const validated = validateConfig(config, {
    priceKeys: defaults?.keys || null,
    requireCompletePrices: true,
  });
  return { validated, defaults };
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'method_not_allowed' });

  let user;
  try {
    user = await requireFirebaseUser(req);
  } catch (error) {
    return sendJson(res, error.statusCode || 401, { ok: false, error: 'unauthorized' });
  }
  const ownerUid = process.env.CRM_LEAD_OWNER_UID || '';
  if (!ownerUid || user.uid !== ownerUid) return sendJson(res, 403, { ok: false, error: 'forbidden' });

  const db = createFirestoreClient();
  if (!db) return sendJson(res, 503, { ok: false, error: 'site_admin_not_configured' });

  let payload = req.body;
  if (typeof payload === 'string') {
    try { payload = JSON.parse(payload); } catch { return sendJson(res, 400, { ok: false, error: 'invalid_json' }); }
  }
  const action = payload?.action;
  const actor = user.email || 'dono do CRM';

  try {
    if (action === 'getState') {
      const [published, draftDoc, historyRows, meta] = await Promise.all([
        readPublished(db),
        db.getDoc('site_config/draft'),
        db.query('site_config_history', { orderBy: { field: 'version', direction: 'DESCENDING' }, limit: 30 }),
        db.getDoc('site_meta/events'),
      ]);
      let draft = null;
      if (draftDoc?.config) {
        const validated = validateConfig(draftDoc.config);
        if (!validated.error) draft = { config: validated.config, updatedAt: draftDoc.updatedAt || null };
      }
      return sendJson(res, 200, {
        ok: true, published, draft,
        history: historyRows.map(r => ({
          id: r.id, version: r.data.version, publishedAt: r.data.publishedAt,
          publishedBy: r.data.publishedBy, summary: r.data.summary || '',
        })),
        eventsStartedAt: meta?.startedAt || null,
      });
    }

    if (action === 'saveDraft') {
      // Rascunho valida tudo, mas aceita tabela de preços ainda incompleta
      // (a completude é exigida na publicação).
      const validated = validateConfig(payload.config || {});
      if (validated.error) return sendJson(res, 400, { ok: false, error: validated.error, message: validated.message, details: validated.details });
      const updatedAt = new Date().toISOString();
      await db.setDoc('site_config/draft', { config: validated.config, updatedAt, updatedBy: actor });
      return sendJson(res, 200, { ok: true, updatedAt });
    }

    if (action === 'publish') {
      if (payload.confirm !== true) return sendJson(res, 400, { ok: false, error: 'confirmation_required', message: 'Publicação exige confirmação explícita.' });
      const { validated, defaults } = await validateForPublish(payload.config);
      if (validated.error) return sendJson(res, 400, { ok: false, error: validated.error, message: validated.message, details: validated.details });
      const current = await readPublished(db);
      const effectiveBefore = current.config.prices || defaults?.prices || null;
      const changes = countConfigChanges(current.config, validated.config, effectiveBefore);
      const result = await publishConfig(db, {
        config: validated.config, publishedBy: actor, summary: summarizeChanges(changes),
      });
      return sendJson(res, 200, { ok: true, ...result, changes });
    }

    if (action === 'restore') {
      if (payload.confirm !== true) return sendJson(res, 400, { ok: false, error: 'confirmation_required', message: 'Restauração exige confirmação explícita.' });
      const historyId = String(payload.historyId || '');
      if (!/^v\d+$/.test(historyId)) return sendJson(res, 400, { ok: false, error: 'invalid_history_id' });
      const doc = await db.getDoc(`site_config_history/${historyId}`);
      if (!doc?.config) return sendJson(res, 404, { ok: false, error: 'history_not_found' });
      const { validated, defaults } = await validateForPublish(doc.config);
      if (validated.error) return sendJson(res, 400, { ok: false, error: validated.error, message: validated.message, details: validated.details });
      const current = await readPublished(db);
      const changes = countConfigChanges(current.config, validated.config, current.config.prices || defaults?.prices || null);
      const result = await publishConfig(db, {
        config: validated.config, publishedBy: actor,
        summary: `restauração da v${doc.version} · ${summarizeChanges(changes)}`,
      });
      return sendJson(res, 200, { ok: true, ...result, restoredFrom: doc.version, changes });
    }

    if (action === 'funnel') {
      const days = Number(payload.days);
      if (![1, 7, 30, 90].includes(days)) return sendJson(res, 400, { ok: false, error: 'invalid_days' });
      const code = payload.code === undefined ? 'todos' : String(payload.code);
      if (code !== 'todos' && !EVENT_CODES.includes(code)) return sendJson(res, 400, { ok: false, error: 'invalid_code' });
      const now = new Date();
      const endDate = now.toISOString().slice(0, 10);
      // Janelas: 24h é móvel (últimas 24 horas); 7/30/90 são dias corridos.
      let startDate, fromTs, prevFromTs, prevToTs, queryFromDate;
      if (days === 1) {
        fromTs = new Date(now.getTime() - 24 * 3600 * 1000).toISOString();
        prevToTs = fromTs;
        prevFromTs = new Date(now.getTime() - 48 * 3600 * 1000).toISOString();
        startDate = fromTs.slice(0, 10);
        queryFromDate = prevFromTs.slice(0, 10);
      } else {
        const start = new Date(now); start.setUTCDate(start.getUTCDate() - (days - 1));
        startDate = start.toISOString().slice(0, 10);
        fromTs = `${startDate}T00:00:00.000Z`;
        const prevStart = new Date(start); prevStart.setUTCDate(prevStart.getUTCDate() - days);
        queryFromDate = prevStart.toISOString().slice(0, 10);
        prevFromTs = `${queryFromDate}T00:00:00.000Z`;
        prevToTs = new Date(start.getTime() - 1).toISOString();
      }
      const toTs = now.toISOString();
      const [dailyRows, rawRows, meta] = await Promise.all([
        db.query('site_events_daily', { where: { field: 'date', op: 'GREATER_THAN_OR_EQUAL', value: queryFromDate }, limit: 1000 }),
        db.query('site_events_raw', { where: { field: 'date', op: 'GREATER_THAN_OR_EQUAL', value: queryFromDate }, limit: 20000 }),
        db.getDoc('site_meta/events'),
      ]);
      const rawDocs = rawRows.map(r => r.data);
      const analytics = aggregateAnalytics(rawDocs, {
        fromTs, toTs, prevFromTs, prevToTs, now: toTs, code,
        granularity: days === 1 ? 'hour' : 'day',
      });
      let current, previous, series;
      if (days === 1) {
        // Contadores diários não recortam 24h móveis: usa os eventos brutos.
        current = funnelRowsFromRaw(rawDocs, { fromTs, toTs });
        previous = funnelRowsFromRaw(rawDocs, { fromTs: prevFromTs, toTs: prevToTs });
        series = dailySeries(rawDocs
          .filter(d => d.ts >= fromTs && d.type !== 'heartbeat')
          .reduce((acc, d) => {
            const key = `${d.date}_${d.code}`;
            const row = acc.get(key) || { date: d.date, code: d.code, pageview: 0, simulation: 0, whatsapp_click: 0 };
            row[d.type] = (row[d.type] || 0) + 1;
            acc.set(key, row);
            return acc;
          }, new Map()).values());
      } else {
        const docs = dailyRows.map(r => r.data);
        current = aggregateFunnel(docs.filter(d => d.date >= startDate));
        previous = aggregateFunnel(docs.filter(d => d.date >= queryFromDate && d.date < startDate));
        series = dailySeries(docs.filter(d => d.date >= startDate));
      }
      return sendJson(res, 200, {
        ok: true, days, code, startDate, endDate,
        eventsStartedAt: meta?.startedAt || null,
        ...current, previous, series,
        visitors: analytics.visitors, pageViews: analytics.pageViews,
        bounceRate: analytics.bounceRate, onlineNow: analytics.onlineNow,
        analytics,
      });
    }

    return sendJson(res, 400, { ok: false, error: 'unknown_action' });
  } catch (error) {
    console.error('site-admin:', error.message);
    return sendJson(res, 502, { ok: false, error: 'site_admin_failed' });
  }
}
