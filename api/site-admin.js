// POST /api/site-admin — painel administrativo do site Hapvida (autenticado).
// Exige ID token Firebase válido E uid === CRM_LEAD_OWNER_UID (só o Leonardo);
// Decisão 15/12/2026 (Brave aceito): App Check é só monitoramento,
// não exigência do servidor; dono autenticado lê e escreve.
// Ações: getState | saveDraft | publish | restore | funnel | metaAds | resetMetrics.
// Publicar/restaurar exigem confirm:true e validam a config no servidor;
// preços só publicam como tabela completa conferida contra o
// price-defaults.json do site (sem conseguir conferir, recusa os preços).
import { requireFirebaseUser, sendJson } from '../lib/firebase-auth.js';
import { limparCacheSiteConfig } from './site-config.js';
import { createFirestoreClient } from '../lib/firestore-rest.js';
import {
  EVENT_CODES, PRICE_DEFAULTS_URL, aggregateAnalytics, aggregateFunnel,
  applyMetricsReset, countConfigChanges, dailySeries, defaultConfig,
  funnelRowsFromRaw, metricsResetConfirmationOk, metricsResetCutoff,
  siteAdminErrorMessage, summarizeChanges, validateConfig,
} from '../lib/site-config.js';
import {
  aggregateMetaAds, aggregateMetaInsights, buildFullFunnel, compareMetaTotals,
  creativeThumbnail, crmCountsByCode, evaluateMetaAlerts, metaAccountsFromEnv,
  metaAdImagesUrl, metaAdInsightsUrl, metaAdsListUrl, metaErrorMessage,
  metaInsightsUrl, metaAccountUrl, metaVideoThumbnailUrl, safeThumbnailUrl,
  validateAlertThresholds, videoThumbnailFromResponse, DEFAULT_ALERT_THRESHOLDS,
} from '../lib/meta-ads.js';

// Cache em memória das chaves/valores padrão de preços do site (5 min).
let priceDefaultsCache = null;
// Cache curto da consulta Meta Ads (45s), sem token na chave nem no valor.
let metaAdsCache = null;
// Quota Spark 15/12/2026: painel atualiza a cada 1 min (pedido de
// Leonardo); leituras leves com cache de 60s, consultas pesadas
// (eventos brutos/leads/historico) com cache de 5 min, e ultimo dado
// bom em erro (429 nao derruba painel nem zera numeros).
const LEITURA_TTL_MS = 60 * 1000;
const LEITURA_PESADA_TTL_MS = 5 * 60 * 1000;
const leituraCaches = new WeakMap();
let leituraCacheAtual = new Map();
async function leituraCacheada(chave, buscar, ttlMs = LEITURA_TTL_MS) {
  const hit = leituraCacheAtual.get(chave);
  if (hit && hit.exp > Date.now()) return hit.value;
  try {
    const value = await buscar();
    leituraCacheAtual.set(chave, { value, exp: Date.now() + ttlMs });
    return value;
  } catch (error) {
    if (hit) return hit.value; // ultimo dado bom
    throw error;
  }
}
const docCacheado = (db, path) => leituraCacheada('doc:' + path, () => db.getDoc(path));
const queryCacheada = (db, col, opts, ttlMs) =>
  leituraCacheada('q:' + col + ':' + JSON.stringify(opts), () => db.query(col, opts), ttlMs);
function limparCachesLeitura() { leituraCacheAtual.clear(); metaAdsCache = null; limparCacheSiteConfig(); }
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
  limparCachesLeitura();
  return { version, publishedAt, summary };
}

async function validateForPublish(config, fetchDefaults = fetchPriceDefaults) {
  if (!config || config.prices === null || config.prices === undefined) {
    return { validated: validateConfig(config || {}), defaults: null };
  }
  const defaults = await fetchDefaults();
  const validated = validateConfig(config, {
    priceKeys: defaults?.keys || null,
    requireCompletePrices: true,
  });
  return { validated, defaults };
}

const fail = (res, status, error) =>
  sendJson(res, status, { ok: false, error, message: siteAdminErrorMessage(error) });

// Dependências injetáveis para teste (Firestore/auth falsos);
// produção usa as reais.
function createSiteAdminHandler({
  requireUser = requireFirebaseUser,
  createDb = createFirestoreClient,
  fetchDefaults = fetchPriceDefaults,
  ownerUid = null,
} = {}) {
  return async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return fail(res, 405, 'method_not_allowed');

  let user;
  try {
    user = await requireUser(req);
  } catch (error) {
    return fail(res, error.statusCode || 401, 'unauthorized');
  }
  const donoUid = ownerUid ?? process.env.CRM_LEAD_OWNER_UID ?? '';
  if (!donoUid || user.uid !== donoUid) return fail(res, 403, 'forbidden');

  const db = createDb();
  if (!db) return fail(res, 503, 'site_admin_not_configured');
  if (!leituraCaches.has(db)) leituraCaches.set(db, new Map());
  leituraCacheAtual = leituraCaches.get(db);

  let payload = req.body;
  if (typeof payload === 'string') {
    try { payload = JSON.parse(payload); } catch { return fail(res, 400, 'invalid_json'); }
  }
  const action = payload?.action;
  const actor = user.email || 'dono do CRM';

  try {
    if (action === 'getState') {
      // Cada fonte degrada sozinha: histórico/meta/rascunho falhando não
      // derruba o painel inteiro com 502 (causa do erro 15/12 no Brave).
      const settled = await Promise.allSettled([
        leituraCacheada('published', () => readPublished(db)),
        docCacheado(db, 'site_config/draft'),
        queryCacheada(db, 'site_config_history', { orderBy: { field: 'version', direction: 'DESCENDING' }, limit: 30 }, LEITURA_PESADA_TTL_MS),
        docCacheado(db, 'site_meta/events'),
      ]);
      const [published, draftDoc, historyRows, meta] = settled.map((r,i)=>
        r.status==='fulfilled' ? r.value : [ {version:0,publishedAt:null,publishedBy:null,config:defaultConfig()}, null, [], null ][i]);
      const unavailable = settled.map((r,i)=>r.status==='rejected'?['published','draft','history','meta'][i]:null).filter(Boolean);
      if (unavailable.length) console.error('site-admin getState degradado:', unavailable.join(','), settled.filter(r=>r.status==='rejected').map(r=>r.reason?.message).join(';'));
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
        metricsResetAt: metricsResetCutoff(meta),
        unavailable,
      });
    }

    if (action === 'saveDraft') {
      // Rascunho valida tudo, mas aceita tabela de preços ainda incompleta
      // (a completude é exigida na publicação).
      const validated = validateConfig(payload.config || {});
      if (validated.error) return sendJson(res, 400, { ok: false, error: validated.error, message: validated.message, details: validated.details });
      const updatedAt = new Date().toISOString();
      await db.setDoc('site_config/draft', { config: validated.config, updatedAt, updatedBy: actor });
      limparCachesLeitura();
      return sendJson(res, 200, { ok: true, updatedAt, config: validated.config });
    }

    if (action === 'publish') {
      if (payload.confirm !== true) return sendJson(res, 400, { ok: false, error: 'confirmation_required', message: 'Publicação exige confirmação explícita.' });
      const { validated, defaults } = await validateForPublish(payload.config, fetchDefaults);
      if (validated.error) return sendJson(res, 400, { ok: false, error: validated.error, message: validated.message, details: validated.details });
      const current = await readPublished(db);
      const effectiveBefore = current.config.prices || defaults?.prices || null;
      const changes = countConfigChanges(current.config, validated.config, effectiveBefore);
      const result = await publishConfig(db, {
        config: validated.config, publishedBy: actor, summary: summarizeChanges(changes),
      });
      return sendJson(res, 200, { ok: true, ...result, changes, config: validated.config });
    }

    if (action === 'restore') {
      if (payload.confirm !== true) return sendJson(res, 400, { ok: false, error: 'confirmation_required', message: 'Restauração exige confirmação explícita.' });
      const historyId = String(payload.historyId || '');
      if (!/^v\d+$/.test(historyId)) return fail(res, 400, 'invalid_history_id');
      const doc = await db.getDoc(`site_config_history/${historyId}`);
      if (!doc?.config) return fail(res, 404, 'history_not_found');
      const { validated, defaults } = await validateForPublish(doc.config, fetchDefaults);
      if (validated.error) return sendJson(res, 400, { ok: false, error: validated.error, message: validated.message, details: validated.details });
      const current = await readPublished(db);
      const changes = countConfigChanges(current.config, validated.config, current.config.prices || defaults?.prices || null);
      const result = await publishConfig(db, {
        config: validated.config, publishedBy: actor,
        summary: `restauração da v${doc.version} · ${summarizeChanges(changes)}`,
      });
      return sendJson(res, 200, { ok: true, ...result, restoredFrom: doc.version, changes, config: validated.config });
    }

    if (action === 'funnel') {
      const days = Number(payload.days);
      if (![1, 7, 30, 90].includes(days)) return fail(res, 400, 'invalid_days');
      const code = payload.code === undefined ? 'todos' : String(payload.code);
      if (code !== 'todos' && !EVENT_CODES.includes(code)) return fail(res, 400, 'invalid_code');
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
      // Colecoes de eventos podem ainda nao existir (coleta nao comecou) ou a
      // consulta pode falhar pontualmente: isso e estado vazio honesto para a
      // tela, nao erro. Cada fonte degrada sozinha para vazio.
      const settled = await Promise.allSettled([
        queryCacheada(db, 'site_events_daily', { where: { field: 'date', op: 'GREATER_THAN_OR_EQUAL', value: queryFromDate }, limit: 1000 }),
        queryCacheada(db, 'site_events_raw', { where: { field: 'date', op: 'GREATER_THAN_OR_EQUAL', value: queryFromDate }, limit: 20000 }, LEITURA_PESADA_TTL_MS),
        docCacheado(db, 'site_meta/events'),
      ]);
      const [dailyRows, rawRows, meta] = settled.map(r => (r.status === 'fulfilled' ? r.value : null));
      const eventsUnavailable = settled.some(r => r.status === 'rejected');
      if (eventsUnavailable) {
        console.error('site-admin funnel (degradado p/ vazio):',
          settled.filter(r => r.status === 'rejected').map(r => r.reason?.message).join('; '));
      }
      const rawDocs = (rawRows || []).map(r => r.data);
      // Zerar métricas = marcador de corte: só contam eventos após ele.
      // Leads não passam por aqui (vêm da coleção leads, intocada).
      const metricsResetAt = metricsResetCutoff(meta);
      const analytics = aggregateAnalytics(rawDocs, {
        fromTs, toTs, prevFromTs, prevToTs, now: toTs, code,
        granularity: days === 1 ? 'hour' : 'day', resetAt: metricsResetAt,
      });
      let current, previous, series;
      // Com corte dentro da janela consultada, contadores diários contariam
      // o dia do zeramento parcial: usa os eventos brutos filtrados.
      const corteNaJanela = metricsResetAt && metricsResetAt >= prevFromTs;
      if (days === 1 || corteNaJanela) {
        // Contadores diários não recortam 24h móveis nem o corte: usa brutos.
        current = funnelRowsFromRaw(rawDocs, { fromTs, toTs, resetAt: metricsResetAt });
        previous = funnelRowsFromRaw(rawDocs, { fromTs: prevFromTs, toTs: prevToTs, resetAt: metricsResetAt });
        series = dailySeries([...applyMetricsReset(rawDocs, metricsResetAt)
          .filter(d => d.ts >= fromTs && d.ts <= toTs && d.type !== 'heartbeat')
          .reduce((acc, d) => {
            const key = `${d.date}_${d.code}`;
            const row = acc.get(key) || { date: d.date, code: d.code, pageview: 0, simulation: 0, whatsapp_click: 0 };
            if (row[d.type] !== undefined) row[d.type]++;
            acc.set(key, row);
            return acc;
          }, new Map()).values()]);
      } else {
        const docs = (dailyRows || []).map(r => r.data);
        current = aggregateFunnel(docs.filter(d => d.date >= startDate));
        previous = aggregateFunnel(docs.filter(d => d.date >= queryFromDate && d.date < startDate));
        series = dailySeries(docs.filter(d => d.date >= startDate));
      }
      return sendJson(res, 200, {
        ok: true, days, code, startDate, endDate, fromTs, toTs,
        eventsStartedAt: meta?.startedAt || null, metricsResetAt, eventsUnavailable,
        ...current, previous, series,
        visitors: analytics.visitors, pageViews: analytics.pageViews,
        bounceRate: analytics.bounceRate, onlineNow: analytics.onlineNow,
        analytics,
      });
    }

    if (action === 'saveMetaAlertThresholds') {
      // Limiares dos alertas automáticos da aba Campanhas Meta. Só o dono
      // (já conferido acima); não toca em campanha, lead, preço ou conteúdo.
      const validated = validateAlertThresholds(payload.thresholds || {});
      if (validated.error) return sendJson(res, 400, { ok: false, error: validated.error, message: validated.message });
      const updatedAt = new Date().toISOString();
      await db.setDoc('site_meta/meta_alerts', {
        thresholds: validated.thresholds, updatedAt, updatedBy: actor,
      });
      limparCachesLeitura(); // alertas recalculam já na próxima leitura
      return sendJson(res, 200, { ok: true, thresholds: validated.thresholds, updatedAt });
    }

    if (action === 'metaAds') {
      // Meta Ads SOMENTE LEITURA, um par token+conta por portfólio
      // (conta 1: META_ADS_ACCESS_TOKEN/META_AD_ACCOUNT_ID; conta N:
      // sufixo _N). Tokens só em variáveis do servidor, no header.
      // Conta faltando ou com erro não derruba as outras nem o painel.
      // Inclui período anterior equivalente (comparativo/alertas),
      // ranking de criativos e o funil completo Meta -> site -> CRM.
      const days = Number(payload.days);
      if (![1, 7, 30, 90].includes(days)) return fail(res, 400, 'invalid_days');
      const accounts = metaAccountsFromEnv(process.env);
      const until = new Date();
      const since = new Date(until);
      since.setUTCDate(since.getUTCDate() - (days - 1));
      const range = { since: since.toISOString().slice(0, 10), until: until.toISOString().slice(0, 10) };
      const prevUntil = new Date(since); prevUntil.setUTCDate(prevUntil.getUTCDate() - 1);
      const prevSince = new Date(prevUntil); prevSince.setUTCDate(prevSince.getUTCDate() - (days - 1));
      const previousRange = {
        since: prevSince.toISOString().slice(0, 10),
        until: prevUntil.toISOString().slice(0, 10),
      };

      // Cache curto em memória (60s): a atualização automática de 1 min não
      // martela a Meta a cada ciclo. Chave sem token; valor sem token.
      const cacheKey = `${days}:${accounts.map(a => `${a.slot}:${a.configured ? a.accountId : 'off'}`).join('|')}`;
      if (metaAdsCache && metaAdsCache.key === cacheKey && metaAdsCache.exp > Date.now()) {
        return sendJson(res, 200, metaAdsCache.value);
      }

      const [metaDoc, thresholdsDoc, rawSettled, leadsSettled] = await Promise.all([
        docCacheado(db, 'site_meta/events').catch(() => null),
        docCacheado(db, 'site_meta/meta_alerts').catch(() => null),
        Promise.allSettled([
          queryCacheada(db, 'site_events_raw', {
            where: { field: 'date', op: 'GREATER_THAN_OR_EQUAL', value: previousRange.since }, limit: 20000,
          }, LEITURA_PESADA_TTL_MS),
        ]).then(([r]) => r),
        Promise.allSettled([
          queryCacheada(db, 'leads', { where: { field: 'userId', op: 'EQUAL', value: donoUid }, limit: 5000 }, LEITURA_PESADA_TTL_MS),
        ]).then(([r]) => r),
      ]);
      const metricsResetAt = metricsResetCutoff(metaDoc);
      const thresholdsValid = validateAlertThresholds(thresholdsDoc?.thresholds || {});
      const thresholds = thresholdsValid.error ? { ...DEFAULT_ALERT_THRESHOLDS } : thresholdsValid.thresholds;
      const rawDocs = rawSettled.status === 'fulfilled' ? rawSettled.value.map(r => r.data) : [];
      const siteUnavailable = rawSettled.status === 'rejected';
      const crmLeads = leadsSettled.status === 'fulfilled' ? leadsSettled.value.map(r => r.data) : [];
      const crmUnavailable = leadsSettled.status === 'rejected';
      if (siteUnavailable || crmUnavailable) {
        console.error('meta-ads funil (degradado):',
          [rawSettled, leadsSettled].filter(r => r.status === 'rejected').map(r => r.reason?.message).join('; '));
      }
      // Funil do site nos mesmos dias corridos do período Meta (UTC),
      // respeitando o corte do Zerar métricas.
      const siteRowsAtual = funnelRowsFromRaw(rawDocs, {
        fromTs: `${range.since}T00:00:00.000Z`, toTs: until.toISOString(), resetAt: metricsResetAt,
      }).rows;
      const siteRowsAnterior = funnelRowsFromRaw(rawDocs, {
        fromTs: `${previousRange.since}T00:00:00.000Z`,
        toTs: `${previousRange.until}T23:59:59.999Z`, resetAt: metricsResetAt,
      }).rows;
      const corteCrm = metricsResetAt && metricsResetAt.slice(0, 10) >= range.since ? metricsResetAt : null;
      const crmAtual = crmCountsByCode(crmLeads, { ...range, resetAt: corteCrm });
      const crmAnterior = crmCountsByCode(crmLeads, { ...previousRange, resetAt: corteCrm });

      const fetchInsights = async (cfg, headers, name, urlInicial) => {
        const rows = [];
        let url = urlInicial;
        for (let page = 0; page < 10 && url; page++) {
          const r = await fetch(url, { headers });
          const data = await r.json().catch(() => ({}));
          if (!r.ok || data.error) {
            const error = new Error('meta_error');
            error.metaError = data.error;
            error.status = r.status;
            throw error;
          }
          for (const row of (Array.isArray(data.data) ? data.data : [])) {
            rows.push({ ...row, __account: { slot: cfg.slot, accountId: cfg.accountId, accountName: name } });
          }
          url = data.paging?.next || null;
        }
        return rows;
      };

      const fetchAccount = async cfg => {
        const base = { slot: cfg.slot, accountId: cfg.accountId, configured: cfg.configured, missing: cfg.missing };
        if (!cfg.configured) {
          return { ...base, name: null, error: null, rows: [], previousRows: [], ads: [], adsError: null };
        }
        const headers = { Authorization: `Bearer ${cfg.token}`, Accept: 'application/json' };
        let name = null;
        try {
          const nr = await fetch(metaAccountUrl(cfg.accountId), { headers });
          const nd = await nr.json().catch(() => ({}));
          if (nr.ok && nd.name) name = String(nd.name);
        } catch { /* nome é só rótulo do seletor */ }
        let rows, previousRows;
        try {
          [rows, previousRows] = await Promise.all([
            fetchInsights(cfg, headers, name, metaInsightsUrl(cfg.accountId, range)),
            fetchInsights(cfg, headers, name, metaInsightsUrl(cfg.accountId, previousRange)),
          ]);
        } catch (error) {
          console.error('meta-ads:', cfg.slot, error.metaError?.code || error.status || error.message);
          return {
            ...base, name, error: 'meta_error',
            message: metaErrorMessage(error.metaError, cfg.slot),
            rows: [], previousRows: [], ads: [], adsError: null,
          };
        }
        // Ranking de criativos: falha aqui degrada só o ranking.
        let ads = [], adsError = null;
        try {
          const adRows = await fetchInsights(cfg, headers, name, metaAdInsightsUrl(cfg.accountId, range));
          const thumbs = new Map();
          const pendentes = []; // {adId, videoId, imageHash} sem URL direta
          try {
            let url = metaAdsListUrl(cfg.accountId);
            for (let page = 0; page < 10 && url; page++) {
              const r = await fetch(url, { headers });
              const data = await r.json().catch(() => ({}));
              if (!r.ok || data.error) break;
              for (const ad of (Array.isArray(data.data) ? data.data : [])) {
                if (!ad.id) continue;
                const { url: thumb, videoId, imageHash } = creativeThumbnail(ad.creative);
                if (thumb) thumbs.set(String(ad.id), thumb);
                else if (videoId || imageHash) pendentes.push({ adId: String(ad.id), videoId, imageHash });
              }
              url = data.paging?.next || null;
            }
          } catch { /* sem thumbnail: placeholder na tela */ }
          // Busca complementar (somente leitura, teto de consultas): capa
          // do vídeo e imagem por hash, só para anúncio com entrega e sem
          // URL direta. Falha aqui mantém o placeholder honesto.
          try {
            const comEntrega = new Set(adRows.map(row => String(row.ad_id || '')));
            const alvo = pendentes.filter(p => comEntrega.has(p.adId)).slice(0, 30);
            const hashes = [...new Set(alvo.map(p => p.imageHash).filter(Boolean))];
            if (hashes.length) {
              const r = await fetch(metaAdImagesUrl(cfg.accountId, hashes), { headers });
              const data = await r.json().catch(() => ({}));
              if (r.ok && !data.error) {
                const porHash = new Map((Array.isArray(data.data) ? data.data : [])
                  .map(img => [String(img.hash || ''), safeThumbnailUrl(img.url) || safeThumbnailUrl(img.permalink_url)]));
                for (const p of alvo) {
                  const thumb = p.imageHash && porHash.get(p.imageHash);
                  if (thumb && !thumbs.has(p.adId)) thumbs.set(p.adId, thumb);
                }
              }
            }
            await Promise.all(alvo
              .filter(p => p.videoId && !thumbs.has(p.adId))
              .map(async p => {
                try {
                  const r = await fetch(metaVideoThumbnailUrl(p.videoId), { headers });
                  const data = await r.json().catch(() => ({}));
                  const thumb = r.ok && !data.error ? videoThumbnailFromResponse(data) : null;
                  if (thumb) thumbs.set(p.adId, thumb);
                } catch { /* placeholder */ }
              }));
          } catch { /* sem thumbnail: placeholder na tela */ }
          ads = aggregateMetaAds(adRows.map(row => ({
            ...row, __thumbnailUrl: thumbs.get(String(row.ad_id || '')) || null,
          })));
        } catch (error) {
          console.error('meta-ads ranking:', cfg.slot, error.metaError?.code || error.status || error.message);
          adsError = 'Não consegui carregar o ranking de criativos desta conta agora.';
        }
        return { ...base, name, error: null, rows, previousRows, ads, adsError };
      };

      const results = await Promise.all(accounts.map(cfg =>
        fetchAccount(cfg).catch(() => ({
          slot: cfg.slot, accountId: cfg.accountId, configured: cfg.configured, missing: cfg.missing,
          name: null, error: 'meta_error', message: metaErrorMessage(null, cfg.slot),
          rows: [], previousRows: [], ads: [], adsError: null,
        }))));
      const anyConfigured = results.some(a => a.configured);
      const allRows = results.flatMap(a => a.rows);
      const allPreviousRows = results.flatMap(a => a.previousRows);
      const atual = aggregateMetaInsights(allRows);
      const anterior = aggregateMetaInsights(allPreviousRows);

      const accountsOut = results.map(({ rows, previousRows, ...a }) => {
        const contaAtual = a.configured && !a.error ? aggregateMetaInsights(rows) : null;
        const contaAnterior = a.configured && !a.error ? aggregateMetaInsights(previousRows) : null;
        return {
          ...a,
          ...(contaAtual || {}),
          previous: contaAnterior,
          comparison: contaAtual && contaAnterior
            ? compareMetaTotals(contaAtual.totals, contaAnterior.totals) : null,
          fullFunnel: contaAtual
            ? buildFullFunnel({ metaCodes: contaAtual.codes, siteRows: siteRowsAtual, crmByCode: crmAtual })
            : null,
          fullFunnelPrevious: contaAnterior
            ? buildFullFunnel({ metaCodes: contaAnterior.codes, siteRows: siteRowsAnterior, crmByCode: crmAnterior })
            : null,
        };
      });
      const alerts = evaluateMetaAlerts(results.map((r, i) => ({
        slot: r.slot, name: r.name, accountId: r.accountId, configured: r.configured,
        missing: r.missing, error: r.error, message: r.message,
        current: accountsOut[i].totals ? accountsOut[i] : null,
        previous: accountsOut[i].previous,
      })), thresholds);

      const body = {
        ok: true, configured: anyConfigured, days, ...range, previousRange, metricsResetAt,
        missing: results.flatMap(a => a.missing),
        accounts: accountsOut,
        ...atual,
        previous: anterior,
        comparison: compareMetaTotals(atual.totals, anterior.totals),
        ads: results.flatMap(a => a.ads),
        adsError: results.find(a => a.adsError)?.adsError || null,
        alerts, thresholds,
        fullFunnel: buildFullFunnel({ metaCodes: atual.codes, siteRows: siteRowsAtual, crmByCode: crmAtual }),
        fullFunnelPrevious: buildFullFunnel({
          metaCodes: anterior.codes, siteRows: siteRowsAnterior, crmByCode: crmAnterior,
        }),
        siteUnavailable, crmUnavailable,
      };
      metaAdsCache = { key: cacheKey, exp: Date.now() + LEITURA_TTL_MS, value: body };
      return sendJson(res, 200, body);
    }

    if (action === 'resetMetrics') {
      // Zerar métricas: grava só o marcador de corte + auditoria. Nenhum
      // evento, lead, cliente, proposta, venda, conteúdo ou preço é apagado.
      if (!metricsResetConfirmationOk(payload.confirmText)) {
        return fail(res, 400, 'reset_confirmation_required');
      }
      const metricsResetAt = new Date().toISOString();
      const metaAtual = await db.getDoc('site_meta/events').catch(() => null);
      await db.commit([
        {
          path: 'site_meta/events',
          data: { ...(metaAtual || {}), metricsResetAt, metricsResetBy: actor },
        },
        {
          path: `site_metrics_resets/${metricsResetAt.replace(/[:.]/g, '-')}`,
          data: { resetAt: metricsResetAt, resetBy: actor, scope: 'site_events_only' },
        },
      ]);
      limparCachesLeitura();
      return sendJson(res, 200, { ok: true, metricsResetAt });
    }

    return fail(res, 400, 'unknown_action');
  } catch (error) {
    const causa = String(error?.message || 'erro').replace(/[^a-z0-9_:-]/gi,'').slice(0,60);
    console.error('site-admin:', action, causa);
    return sendJson(res, 502, { ok:false, error:'site_admin_failed',
      message: siteAdminErrorMessage('site_admin_failed') + ` (código: ${action || 'sem-acao'}:${causa})` });
  }
  }
}

export { createSiteAdminHandler };
export default createSiteAdminHandler();
