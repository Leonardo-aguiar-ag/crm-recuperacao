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
import { resolverPeriodo } from '../lib/periodos.js';
import {
  EVENT_CODES, PRICE_DEFAULTS_URL, aggregateAnalytics, aggregateFunnel,
  applyMetricsReset, countConfigChanges, dailySeries, defaultConfig,
  funnelRowsFromRaw, metricsResetConfirmationOk, metricsResetCutoff, normalizeSiteFilter, eventMatchesSite,
  siteAdminErrorMessage, summarizeChanges, validateConfig,
} from '../lib/site-config.js';
import { aggregateCities, aggregateHours, hotLeads, buildCodeInsights, aggregateExtraMetrics } from '../lib/site-insights.js';
import { budgetSuggestions, leadQualityByCode, firstResponseStats } from '../lib/meta-operations.js';
import { lerLeadsPeriodo } from '../lib/leads-resumo.js';
import {
  aggregateMetaAds, aggregateMetaInsights, buildFullFunnel, compareMetaTotals,
  creativeThumbnail, crmCountsByCode, evaluateMetaAlerts, metaAccountsFromEnv,
  metaAdImagesUrl, metaAdInsightsUrl, metaAdsListUrl, metaErrorMessage,
  metaInsightsUrl, metaAccountUrl, metaVideoThumbnailUrl, safeThumbnailUrl,
  validateAlertThresholds, videoThumbnailFromResponse, DEFAULT_ALERT_THRESHOLDS,
} from '../lib/meta-ads.js';

// Cache em memória das chaves/valores padrão de preços do site (5 min).
let priceDefaultsCache = null;
// Quota Spark 15/12/2026: painel atualiza a cada 1 min (pedido de
// Leonardo). Auditoria do mesmo dia: o cache era WeakMap chaveado pelo
// objeto db, mas createFirestoreClient() cria um cliente NOVO a cada
// request — o cache nunca acertava, cada polling relia tudo e o
// stale-while-error em 429 nunca existia. Agora são Maps de MÓDULO,
// compartilhados entre requests da mesma instância quente, com chave por
// ação/parâmetros (ex.: funnel:daily:<data>, metaAds:leads:<uid>).
// TTL: documentos leves do getState 60s; consultas do funil/Meta
// (daily, raw, leads, histórico) 5 min — o polling de 1 min não relê as
// coleções pesadas. Em erro com dado anterior, devolve o último dado bom
// marcado stale:true para a tela avisar e travar escrita, em vez de
// zerar números ou fingir que está fresco.
const LEITURA_TTL_MS = 60 * 1000;
const LEITURA_PESADA_TTL_MS = 15 * 60 * 1000;
const META_CACHE_TTL_MS = 5 * 60 * 1000;
const MAX_ENTRADAS_CACHE = 200;
// Projecao dos eventos: relatorio nao precisa do documento inteiro.
const CAMPOS_EVENTO_RAW = ['ts', 'date', 'type', 'code', 'page', 'referrer', 'utm',
  'device', 'browser', 'os', 'country', 'city', 'uf', 'vidHash', 'sidHash',
  'button', 'elapsedSec', 'returning', 'variant', 'bucket', 'field', 'depth', 'loadMs'];
const CAMPOS_EVENTO_DAILY = ['date', 'code', 'pageview', 'simulation', 'whatsapp_click'];
const LIMITE_RAW_META = 5000; // antes 20.000 por chamada fria do metaAds
const leituraCacheModulo = new Map();
const metaAdsCacheModulo = new Map(); // por período/contas, sem token na chave nem no valor

function podarCache(cache, agoraMs) {
  if (cache.size <= MAX_ENTRADAS_CACHE) return;
  for (const [chave, entrada] of cache) {
    if (entrada.exp <= agoraMs) cache.delete(chave);
  }
  while (cache.size > MAX_ENTRADAS_CACHE) cache.delete(cache.keys().next().value);
}

async function leituraCacheada(cache, chave, buscar, ttlMs, agoraMs) {
  const hit = cache.get(chave);
  if (hit && hit.exp > agoraMs) return { value: hit.value, stale: false };
  try {
    const value = await buscar();
    cache.set(chave, { value, exp: agoraMs + ttlMs });
    podarCache(cache, agoraMs);
    return { value, stale: false };
  } catch (error) {
    if (hit) return { value: hit.value, stale: true }; // último dado bom
    throw error;
  }
}

// Fetch de servidor com teto de espera (Meta/price-defaults): sem timeout,
// uma resposta pendurada segurava a função até o limite da plataforma.
const fetchComTimeout = (url, options = {}, timeoutMs = 10000) =>
  fetch(url, { ...options, signal: AbortSignal.timeout(timeoutMs) });
async function fetchPriceDefaults() {
  if (priceDefaultsCache && priceDefaultsCache.exp > Date.now()) return priceDefaultsCache.value;
  try {
    const r = await fetchComTimeout(PRICE_DEFAULTS_URL, { headers: { Accept: 'application/json' } }, 8000);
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
async function publishConfig(db, { config, publishedBy, summary }, limparCaches) {
  const current = await readPublished(db);
  const version = current.version + 1;
  const publishedAt = new Date().toISOString();
  const record = { version, publishedAt, publishedBy, summary, config };
  await db.commit([
    { path: 'site_config/published', data: record },
    { path: `site_config_history/v${version}`, data: record },
    { path: 'site_config/draft', data: { config, updatedAt: publishedAt, updatedBy: publishedBy } },
  ]);
  limparCaches();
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

// Dependências injetáveis para teste (Firestore/auth/caches/clock falsos);
// produção usa as reais, com os caches de módulo compartilhados.
function createSiteAdminHandler({
  requireUser = requireFirebaseUser,
  createDb = createFirestoreClient,
  fetchDefaults = fetchPriceDefaults,
  ownerUid = null,
  cacheLeitura = leituraCacheModulo,
  cacheMeta = metaAdsCacheModulo,
  limparCachePublico = limparCacheSiteConfig,
  agora = Date.now,
} = {}) {
  // Escrita invalida as leituras desta instância (outras instâncias
  // quentes convergem no TTL). Cache público só expira: o último dado
  // bom continua servindo de stale se o Firestore falhar na releitura.
  const limparCaches = () => {
    cacheLeitura.clear();
    cacheMeta.clear();
    limparCachePublico();
  };
  const ler = (chave, buscar, ttlMs = LEITURA_TTL_MS) =>
    leituraCacheada(cacheLeitura, chave, buscar, ttlMs, agora());
  const versaoEventos = meta => Number(meta?.eventsVersion || 0);
  const versaoFunil = meta => Number(meta?.funnelVersion || 0);
  const mesclarPorId = (antigas, novas) => {
    const mapa = new Map((antigas || []).map(r => [r.id, r]));
    for (const r of novas || []) mapa.set(r.id, r);
    return [...mapa.values()];
  };
  // Meta fresco (1 leitura) + delta recente: evento novo aparece no
  // proximo polling (15s), sem reler todo o historico a cada polling.
  async function lerEventosDelta(db, queryFromDate, meta) {
    const chave = `funnel:state:${queryFromDate}`;
    const estado = cacheLeitura.get(chave)?.value || null;
    const versao = versaoEventos(meta);
    const agoraMs = agora();
    if (estado && estado.eventsVersion === versao && agoraMs - estado.fetchedAt < LEITURA_PESADA_TTL_MS) {
      return { dailyRows: estado.dailyRows, rawRows: estado.rawRows, stale: false };
    }
    try {
      let dailyRows, rawRows;
      if (estado) {
        const desdeTs = new Date(estado.fetchedAt - 2 * 60 * 1000).toISOString();
        const desdeData = desdeTs.slice(0, 10);
        [dailyRows, rawRows] = await Promise.all([
          db.query('site_events_daily', { where: { field: 'date', op: 'GREATER_THAN_OR_EQUAL', value: desdeData }, limit: 50, select: CAMPOS_EVENTO_DAILY }),
          db.query('site_events_raw', { where: { field: 'ts', op: 'GREATER_THAN_OR_EQUAL', value: desdeTs }, limit: 1000, select: CAMPOS_EVENTO_RAW }),
        ]);
        dailyRows = mesclarPorId(estado.dailyRows, dailyRows);
        rawRows = mesclarPorId(estado.rawRows, rawRows);
      } else {
        [dailyRows, rawRows] = await Promise.all([
          db.query('site_events_daily', { where: { field: 'date', op: 'GREATER_THAN_OR_EQUAL', value: queryFromDate }, limit: 400, select: CAMPOS_EVENTO_DAILY }),
          db.query('site_events_raw', { where: { field: 'date', op: 'GREATER_THAN_OR_EQUAL', value: queryFromDate }, limit: 5000, select: CAMPOS_EVENTO_RAW }),
        ]);
      }
      const novoEstado = { dailyRows, rawRows, eventsVersion: versao, fetchedAt: agoraMs };
      cacheLeitura.set(chave, { value: novoEstado, exp: agoraMs + LEITURA_PESADA_TTL_MS });
      podarCache(cacheLeitura, agoraMs);
      return { dailyRows, rawRows, stale: false };
    } catch (error) {
      console.error('site-admin funnel delta (degradado):', error?.message); if (estado) return { dailyRows: estado.dailyRows, rawRows: estado.rawRows, stale: true };
      throw error;
    }
  }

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
        ler('getState:published', () => readPublished(db)),
        ler('getState:draft', () => db.getDoc('site_config/draft')),
        ler('getState:history', () => db.query('site_config_history', { orderBy: { field: 'version', direction: 'DESCENDING' }, limit: 30 }), LEITURA_PESADA_TTL_MS),
        ler('getState:meta', () => db.getDoc('site_meta/events')),
      ]);
      const [published, draftDoc, historyRows, meta] = settled.map((r,i)=>
        r.status==='fulfilled' ? r.value.value : [ {version:0,publishedAt:null,publishedBy:null,config:defaultConfig()}, null, [], null ][i]);
      // Fonte rejeitada OU servida stale (último dado bom em erro) conta
      // como indisponível: o cliente mantém o que tem, avisa e bloqueia
      // publicar/salvar/zerar até um getState íntegro.
      const unavailable = settled.map((r,i)=>
        (r.status==='rejected' || r.value.stale) ? ['published','draft','history','meta'][i] : null).filter(Boolean);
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
      limparCaches();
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
      }, limparCaches);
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
      }, limparCaches);
      return sendJson(res, 200, { ok: true, ...result, restoredFrom: doc.version, changes, config: validated.config });
    }

    if (action === 'funnel') {
      // Período padrão: Todos/30/60/90/120/180/Mês atual/Intervalo.
      // Legado days=1/7 continua aceito p/ chamadas antigas, sem seletor.
      const now = new Date();
      const janela = resolverPeriodo(payload, now);
      if (janela.error) return fail(res, 400, 'invalid_period');
      const days = janela.days;
      const code = payload.code === undefined ? 'todos' : String(payload.code);
      if (code !== 'todos' && !EVENT_CODES.includes(code)) return fail(res, 400, 'invalid_code');
      const site = normalizeSiteFilter(payload.site);
      if (!site) return fail(res, 400, 'invalid_site');
      const startDate = janela.startDate;
      const endDate = janela.endDate;
      let fromTs, prevFromTs, prevToTs, queryFromDate, toTs;
      if (janela.periodo === '1') {
        // Legado: 24h móvel.
        fromTs = new Date(now.getTime() - 24 * 3600 * 1000).toISOString();
        prevToTs = fromTs;
        prevFromTs = new Date(now.getTime() - 48 * 3600 * 1000).toISOString();
        queryFromDate = prevFromTs.slice(0, 10);
        toTs = now.toISOString();
      } else {
        fromTs = startDate ? `${startDate}T00:00:00.000Z` : '0000-01-01T00:00:00.000Z';
        toTs = endDate === now.toISOString().slice(0, 10) ? now.toISOString() : `${endDate}T23:59:59.999Z`;
        prevFromTs = janela.previousStartDate ? `${janela.previousStartDate}T00:00:00.000Z` : '0000-01-01T00:00:00.000Z';
        prevToTs = janela.previousEndDate ? `${janela.previousEndDate}T23:59:59.999Z` : '0000-01-01T00:00:00.000Z';
        queryFromDate = janela.previousStartDate || startDate || '0000-01-01';
      }
      // Colecoes de eventos podem ainda nao existir (coleta nao comecou) ou a
      // consulta pode falhar pontualmente. Daily e raw sao consultas pesadas
      // (TTL 5 min: o polling de 1 min nao rele as colecoes); o marcador
      // meta fica em 60s para o corte do Zerar aparecer logo. Fonte que
      // falha sem dado anterior degrada para vazio; com dado anterior,
      // serve o ultimo bom marcado stale. Nos dois casos
      // eventsUnavailable avisa a tela para manter os numeros bons e
      // mostrar indisponivel/quota, nunca zerar por cima.
      let meta = null, metaStale = false, quotaLikely = false;
      try {
        meta = await db.getDoc('site_meta/events');
        cacheLeitura.set('funnel:meta:last', { value: meta, exp: agora() + LEITURA_PESADA_TTL_MS });
      } catch (error) {
        meta = cacheLeitura.get('funnel:meta:last')?.value || null;
        metaStale = true;
        quotaLikely = /429|RESOURCE_EXHAUSTED|quota/i.test(String(error?.message || error?.status || ''));
        console.error('site-admin funnel meta (degradado):', error?.message);
      }
      let dailyRows = null, rawRows = null, eventosStale = false;
      const metricsResetAtPre = metricsResetCutoff(meta);
      const queryFromDateEfetiva = metricsResetAtPre && metricsResetAtPre.slice(0,10) > queryFromDate ? metricsResetAtPre.slice(0,10) : queryFromDate;
      try {
        const eventos = await lerEventosDelta(db, queryFromDateEfetiva, meta);
        dailyRows = eventos.dailyRows; rawRows = eventos.rawRows; eventosStale = eventos.stale;
      } catch (error) {
        eventosStale = true;
        console.error('site-admin funnel eventos (degradado):', error?.message);
      }
      const eventsUnavailable = metaStale || eventosStale;
      const rawDocs = (rawRows || []).map(r => r.data);
      // Zerar métricas = marcador de corte: só contam eventos após ele.
      // Leads não passam por aqui (vêm da coleção leads, intocada).
      const metricsResetAt = metricsResetCutoff(meta);
      const analytics = aggregateAnalytics(rawDocs, {
        fromTs, toTs, prevFromTs, prevToTs, now: now.toISOString(), code,
        granularity: days === 1 ? 'hour' : 'day', resetAt: metricsResetAt, site,
      });
      // Intervalo encerrado no passado não tem "online agora" na janela.
      if (endDate < now.toISOString().slice(0, 10)) analytics.onlineNow = null;
      let current, previous, series;
      // Com corte dentro da janela consultada, contadores diários contariam
      // o dia do zeramento parcial: usa os eventos brutos filtrados.
      const corteNaJanela = metricsResetAt && metricsResetAt >= prevFromTs;
      if (days === 1 || corteNaJanela || site !== 'todos') {
        // Contadores diários não recortam 24h móveis nem o corte: usa brutos.
        current = funnelRowsFromRaw(rawDocs, { fromTs, toTs, resetAt: metricsResetAt, site });
        previous = funnelRowsFromRaw(rawDocs, { fromTs: prevFromTs, toTs: prevToTs, resetAt: metricsResetAt, site });
        series = dailySeries([...applyMetricsReset(rawDocs, metricsResetAt)
          .filter(d => d.ts >= fromTs && d.ts <= toTs && d.type !== 'heartbeat' && eventMatchesSite(d, site))
          .reduce((acc, d) => {
            const key = `${d.date}_${d.code}`;
            const row = acc.get(key) || { date: d.date, code: d.code, pageview: 0, simulation: 0, whatsapp_click: 0 };
            if (row[d.type] !== undefined) row[d.type]++;
            acc.set(key, row);
            return acc;
          }, new Map()).values()]);
      } else {
        const docs = (dailyRows || []).map(r => r.data);
        current = aggregateFunnel(docs.filter(d => (!startDate || d.date >= startDate) && d.date <= endDate));
        previous = janela.previousStartDate
          ? aggregateFunnel(docs.filter(d => d.date >= janela.previousStartDate && d.date <= janela.previousEndDate))
          : aggregateFunnel([]);
        series = dailySeries(docs.filter(d => (!startDate || d.date >= startDate) && d.date <= endDate));
      }
      return sendJson(res, 200, {
        ok: true, periodo: janela.periodo, periodoChave: janela.chave, days, code, site, startDate, endDate, fromTs, toTs,
        previousStartDate: janela.previousStartDate, previousEndDate: janela.previousEndDate,
        eventsStartedAt: meta?.startedAt || null, metricsResetAt, eventsUnavailable, quotaLikely, dataUpdatedAt: new Date(agora()).toISOString(), eventsVersion: versaoEventos(meta), lastEventAt: meta?.lastEventAt || null,
        ...current, previous, series,
        cities: aggregateCities(rawDocs, { fromTs, toTs, resetAt: metricsResetAt, code, site }),
        hours: aggregateHours(rawDocs, { fromTs, toTs, resetAt: metricsResetAt, code, site }),
        hotLeads: hotLeads(rawDocs, { fromTs, toTs, resetAt: metricsResetAt, code, site }),
        extraMetrics: aggregateExtraMetrics(rawDocs,{fromTs,toTs,resetAt:metricsResetAt,code,site}),
        visitors: analytics.visitors, pageViews: analytics.pageViews,
        bounceRate: analytics.bounceRate, onlineNow: analytics.onlineNow,
        analytics,
      });
    }

    if (action === 'getAutomation') {
      const doc = await db.getDoc('site_meta/automation').catch(()=>null);
      return sendJson(res,200,{ok:true,automation:{leadAlert:false,followup:false,dailySummary:false,weeklyReport:false,abEnabled:true,followupHours:24,...(doc||{})}});
    }
    if (action === 'saveAutomation') {
      const a=payload.automation||{};
      const automation={leadAlert:a.leadAlert===true,followup:a.followup===true,dailySummary:a.dailySummary===true,weeklyReport:a.weeklyReport===true,abEnabled:a.abEnabled!==false,followupHours:[2,6,12,24,48].includes(a.followupHours)?a.followupHours:24,updatedAt:new Date().toISOString(),updatedBy:actor};
      await db.setDoc('site_meta/automation',automation);
      return sendJson(res,200,{ok:true,automation,note:'Configuração salva. Envio WhatsApp continua dependente de segredo/infraestrutura e regra segura; nenhum disparo em massa é feito por esta tela.'});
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
      limparCaches(); // alertas recalculam já na próxima leitura
      return sendJson(res, 200, { ok: true, thresholds: validated.thresholds, updatedAt });
    }

    if (action === 'metaAds') {
      // Meta Ads SOMENTE LEITURA, um par token+conta por portfólio
      // (conta 1: META_ADS_ACCESS_TOKEN/META_AD_ACCOUNT_ID; conta N:
      // sufixo _N). Tokens só em variáveis do servidor, no header.
      // Conta faltando ou com erro não derruba as outras nem o painel.
      // Inclui período anterior equivalente (comparativo/alertas),
      // ranking de criativos e o funil completo Meta -> site -> CRM.
      const until = new Date();
      const janela = resolverPeriodo(payload, until);
      if (janela.error) return fail(res, 400, 'invalid_period');
      const days = janela.days;
      const site = normalizeSiteFilter(payload.site);
      if (!site) return fail(res, 400, 'invalid_site');
      const accounts = metaAccountsFromEnv(process.env);
      const range = { since: janela.startDate, until: janela.endDate };
      const previousRange = janela.previousStartDate
        ? { since: janela.previousStartDate, until: janela.previousEndDate }
        : null;

      // Cache em memória POR PERÍODO (Map, não slot único: alternar
      // 7/30/7 dias não refaz a consulta da Meta a cada troca), TTL 5 min
      // para o polling de 1 min não martelar Meta nem Firestore. Chave
      // sem token; valor sem token. Resposta degradada (erro de conta ou
      // fonte do site/CRM indisponível/stale) NÃO entra no cache: o
      // próximo ciclo tenta de novo em vez de travar o erro por 5 min.
      let metaFresh = null;
      try { metaFresh = await db.getDoc('site_meta/events'); } catch { metaFresh = null; }
      const cacheKey = `${janela.chave}:${site}:fv${versaoFunil(metaFresh)}:${metaFresh?.metricsResetAt || ''}:${accounts.map(a => `${a.slot}:${a.configured ? a.accountId : 'off'}`).join('|')}`;
      const metaHit = cacheMeta.get(cacheKey);
      if (metaHit && metaHit.exp > agora()) {
        return sendJson(res, 200, metaHit.value);
      }

      const [metaSettled, thresholdsSettled, rawSettled, leadsSettled] = await Promise.allSettled([
        ler('metaAds:meta', () => db.getDoc('site_meta/events')),
        ler('metaAds:thresholds', () => db.getDoc('site_meta/meta_alerts')),
        // Quota (item 3): raw com teto 5.000 + projecao (antes 20.000
        // inteiros) e leads so do periodo, projecao enxuta (antes 5.000
        // de qualquer data). Truncamento vira parcial sinalizado, nunca
        // numero silenciosamente menor.
        ler(`metaAds:raw:${previousRange?.since || 'todos'}:fv${versaoFunil(metaFresh)}`, async () => {
          const rows = await db.query('site_events_raw', {
            where: { field: 'date', op: 'GREATER_THAN_OR_EQUAL', value: [previousRange?.since || '0000-01-01', metaFresh?.metricsResetAt?.slice(0,10) || '0000-01-01'].sort().pop() },
            limit: LIMITE_RAW_META + 1, select: CAMPOS_EVENTO_RAW,
            orderBy: { field: 'date', direction: 'DESCENDING' },
          });
          return { rows: rows.slice(0, LIMITE_RAW_META), truncou: rows.length > LIMITE_RAW_META };
        }, LEITURA_PESADA_TTL_MS),
        ler(`metaAds:leads:${donoUid}:${previousRange?.since || range.since || 'todos'}`, () =>
          lerLeadsPeriodo(db, { ownerUid: donoUid, since: previousRange?.since || range.since || null, until: range.until }),
          LEITURA_PESADA_TTL_MS),
      ]);
      const metaDoc = metaSettled.status === 'fulfilled' ? metaSettled.value.value : null;
      const thresholdsDoc = thresholdsSettled.status === 'fulfilled' ? thresholdsSettled.value.value : null;
      const metricsResetAt = metricsResetCutoff(metaDoc);
      const thresholdsValid = validateAlertThresholds(thresholdsDoc?.thresholds || {});
      const thresholds = thresholdsValid.error ? { ...DEFAULT_ALERT_THRESHOLDS } : thresholdsValid.thresholds;
      const rawValor = rawSettled.status === 'fulfilled' ? rawSettled.value.value : null;
      const rawDocs = (Array.isArray(rawValor) ? rawValor : rawValor?.rows || []).map(r => r.data);
      const siteParcial = !!rawValor?.truncou;
      const siteUnavailable = rawSettled.status === 'rejected' || rawSettled.value.stale;
      const leadsValor = leadsSettled.status === 'fulfilled' ? leadsSettled.value.value : null;
      const crmLeads = (Array.isArray(leadsValor) ? leadsValor : leadsValor?.rows || []).map(r => r.data);
      const crmParcial = !!leadsValor?.truncou;
      const crmUnavailable = leadsSettled.status === 'rejected' || leadsSettled.value.stale;
      if (siteUnavailable || crmUnavailable) {
        console.error('meta-ads funil (degradado):',
          [rawSettled, leadsSettled].filter(r => r.status === 'rejected').map(r => r.reason?.message).join('; '));
      }
      // Funil do site nos mesmos dias corridos do período Meta (UTC),
      // respeitando o corte do Zerar métricas.
      const siteRowsAtual = funnelRowsFromRaw(rawDocs, {
        fromTs: range.since ? `${range.since}T00:00:00.000Z` : '0000-01-01T00:00:00.000Z',
        toTs: range.until === until.toISOString().slice(0, 10) ? until.toISOString() : `${range.until}T23:59:59.999Z`,
        resetAt: metricsResetAt, site,
      }).rows;
      const siteRowsAnterior = previousRange ? funnelRowsFromRaw(rawDocs, {
        fromTs: `${previousRange.since}T00:00:00.000Z`,
        toTs: `${previousRange.until}T23:59:59.999Z`, resetAt: metricsResetAt, site,
      }).rows : funnelRowsFromRaw([], { fromTs: '0000-01-01T00:00:00.000Z', toTs: '0000-01-01T00:00:00.000Z' }).rows;
      const corteCrm = null; // Zerar métricas é só eventos do site; lead CRM nunca some da contagem.
      const crmAtual = crmCountsByCode(crmLeads, { since: range.since || '0000-01-01', until: range.until, resetAt: corteCrm, site });
      const crmAnterior = previousRange
        ? crmCountsByCode(crmLeads, { ...previousRange, resetAt: corteCrm, site })
        : crmCountsByCode([], { since: '0000-01-01', until: '0000-01-01' });

      const fetchInsights = async (cfg, headers, name, urlInicial) => {
        const rows = [];
        let url = urlInicial;
        for (let page = 0; page < 10 && url; page++) {
          const r = await fetchComTimeout(url, { headers });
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
          const nr = await fetchComTimeout(metaAccountUrl(cfg.accountId), { headers });
          const nd = await nr.json().catch(() => ({}));
          if (nr.ok && nd.name) name = String(nd.name);
        } catch { /* nome é só rótulo do seletor */ }
        let rows, previousRows;
        try {
          [rows, previousRows] = await Promise.all([
            fetchInsights(cfg, headers, name, metaInsightsUrl(cfg.accountId, range)),
            previousRange ? fetchInsights(cfg, headers, name, metaInsightsUrl(cfg.accountId, previousRange)) : Promise.resolve([]),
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
              const r = await fetchComTimeout(url, { headers });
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
              const r = await fetchComTimeout(metaAdImagesUrl(cfg.accountId, hashes), { headers });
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
                  const r = await fetchComTimeout(metaVideoThumbnailUrl(p.videoId), { headers });
                  const data = await r.json().catch(() => ({}));
                  const thumb = r.ok && !data.error ? videoThumbnailFromResponse(data) : null;
                  if (thumb) thumbs.set(p.adId, thumb);
                } catch { /* placeholder */ }
              }));
          } catch { /* sem thumbnail: placeholder na tela */ }
          ads = aggregateMetaAds(adRows.map(row => ({
            ...row, __thumbnailUrl: thumbs.get(String(row.ad_id || '')) || null,
          })), { site });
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
      const atual = aggregateMetaInsights(allRows, { site });
      const anterior = previousRange ? aggregateMetaInsights(allPreviousRows, { site }) : null;

      const accountsOut = results.map(({ rows, previousRows, ...a }) => {
        const contaAtual = a.configured && !a.error ? aggregateMetaInsights(rows, { site }) : null;
        const contaAnterior = previousRange && a.configured && !a.error ? aggregateMetaInsights(previousRows, { site }) : null;
        return {
          ...a,
          ...(contaAtual || {}),
          previous: contaAnterior,
          comparison: contaAtual && contaAnterior
            ? compareMetaTotals(contaAtual.totals, contaAnterior.totals) : null,
          fullFunnel: contaAtual
            ? buildFullFunnel({ metaCodes: contaAtual.codes, siteRows: siteRowsAtual, crmByCode: crmAtual, site, resetAt: metricsResetAt, startDate: range.since })
            : null,
          fullFunnelPrevious: contaAnterior
            ? buildFullFunnel({ metaCodes: contaAnterior.codes, siteRows: siteRowsAnterior, crmByCode: crmAnterior, site })
            : null,
          budgetSuggestions: contaAtual ? budgetSuggestions({
            codes: contaAtual.codes, campaigns: contaAtual.campaigns, thresholds, days,
          }) : [],
          insights: contaAtual ? buildCodeInsights(
            buildFullFunnel({ metaCodes: contaAtual.codes, siteRows: siteRowsAtual, crmByCode: crmAtual, site, resetAt: metricsResetAt, startDate: range.since }).rows,
            contaAnterior ? buildFullFunnel({ metaCodes: contaAnterior.codes, siteRows: siteRowsAnterior, crmByCode: crmAnterior, site }).rows : [],
          ) : [],
        };
      });
      const alerts = evaluateMetaAlerts(results.map((r, i) => ({
        slot: r.slot, name: r.name, accountId: r.accountId, configured: r.configured,
        missing: r.missing, error: r.error, message: r.message,
        current: accountsOut[i].totals ? accountsOut[i] : null,
        previous: accountsOut[i].previous,
      })), thresholds);

      const body = {
        ok: true, configured: anyConfigured, periodo: janela.periodo, periodoChave: janela.chave, site,
        days, since: range.since || atual.series[0]?.date || null, until: range.until,
        startDate: range.since, endDate: range.until, previousRange, metricsResetAt,
        missing: results.flatMap(a => a.missing),
        accounts: accountsOut,
        ...atual,
        previous: anterior,
        comparison: anterior ? compareMetaTotals(atual.totals, anterior.totals) : null,
        ads: results.flatMap(a => a.ads),
        adsError: results.find(a => a.adsError)?.adsError || null,
        alerts, thresholds,
        fullFunnel: buildFullFunnel({ metaCodes: atual.codes, siteRows: siteRowsAtual, crmByCode: crmAtual, site, resetAt: metricsResetAt, startDate: range.since }),
        fullFunnelPrevious: anterior ? buildFullFunnel({
          metaCodes: anterior.codes, siteRows: siteRowsAnterior, crmByCode: crmAnterior, site,
        }) : null,
        insights: buildCodeInsights(
          buildFullFunnel({ metaCodes: atual.codes, siteRows: siteRowsAtual, crmByCode: crmAtual, site, resetAt: metricsResetAt, startDate: range.since }).rows,
          anterior ? buildFullFunnel({ metaCodes: anterior.codes, siteRows: siteRowsAnterior, crmByCode: crmAnterior, site }).rows : [],
        ),
        budgetSuggestions: budgetSuggestions({
          codes: atual.codes, campaigns: atual.campaigns, thresholds, days,
        }),
        leadQuality: leadQualityByCode(crmLeads, {
          since: range.since || '0000-01-01', until: range.until, resetAt: corteCrm, site,
        }),
        firstResponse: firstResponseStats(crmLeads, {
          since: range.since || '0000-01-01', until: range.until, resetAt: corteCrm, site,
        }),
        dailySummary: {
          endpoint: '/api/meta-daily-summary',
          schedule: '09:00 America/Fortaleza (dia anterior)',
          active: false,
          activation: 'Depende de CRM_ALERTS_SECRET na Vercel e do agendamento ativado; o painel só prepara/pré-visualiza, não envia WhatsApp.',
        },
        siteUnavailable, crmUnavailable, siteParcial, crmParcial,
      };
      const degradado = siteUnavailable || crmUnavailable || siteParcial || crmParcial
        || results.some(a => a.configured && a.error);
      if (!degradado) {
        cacheMeta.set(cacheKey, { value: body, exp: agora() + META_CACHE_TTL_MS });
        podarCache(cacheMeta, agora());
      }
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
      limparCaches();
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
