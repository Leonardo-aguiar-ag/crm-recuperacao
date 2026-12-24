// Quota Firestore Spark (15/12/2026: 50k/50k leituras, 429) + auditoria do
// mesmo dia: cache era WeakMap chaveado pelo objeto db, mas
// createFirestoreClient() cria cliente NOVO por request — cache nunca
// acertava e stale-429 nunca existia. Estes testes simulam exatamente
// isso: createDb retornando objeto novo a cada chamada.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createSiteAdminHandler } from '../api/site-admin.js';
import { createSiteConfigHandler } from '../api/site-config.js';
import { createSiteEventHandler } from '../api/site-event.js';
import { SITE_CONFIG_CACHE_CONTROL } from '../lib/site-config.js';

const DONO = 'uid-leonardo';
function fakeRes() {
  return { statusCode: null, headers: {}, body: null,
    status(c) { this.statusCode = c; return this; },
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; return this; },
    send(b) { this.body = b; return this; }, json() { return JSON.parse(this.body); } };
}
const adminCom = (extra = {}) => createSiteAdminHandler({
  requireUser: async () => ({ uid: DONO, email: 'dono@exemplo.com' }),
  fetchDefaults: async () => null, ownerUid: DONO, ...extra,
});
const postAdmin = async (admin, payload) => {
  const res = fakeRes();
  await admin({ method: 'POST', headers: {}, body: payload }, res);
  return { status: res.statusCode, body: res.json() };
};

test('auto-refresh do painel e 60s; CDN da config publica e 5 min', () => {
  const modulo = readFileSync(new URL('../modules/crm-site-hapvida.js', import.meta.url), 'utf8');
  assert.match(modulo, /AUTO_INTERVALO_MS = 60 \* 1000/);
  assert.match(SITE_CONFIG_CACHE_CONTROL, /s-maxage=300/);
});

test('funnel repetido com db NOVO por request usa cache: 1 leitura por fonte', async () => {
  let leituras = 0;
  // Objeto novo a cada createDb(), como createFirestoreClient() em produção.
  const createDb = () => ({
    async getDoc() { leituras++; return null; },
    async query() { leituras++; return []; },
    async setDoc() {}, async commit() {},
  });
  const admin = adminCom({ createDb, cacheLeitura: new Map(), cacheMeta: new Map() });
  for (let i = 0; i < 5; i++) {
    const r = await postAdmin(admin, { action: 'funnel', days: 30, code: 'todos' });
    assert.equal(r.status, 200);
  }
  assert.equal(leituras, 7); // daily+raw uma vez; meta fresco (1 doc) por polling
});

test('cache de modulo compartilhado entre handlers (producao, sem injecao)', async () => {
  let leituras = 0;
  const createDb = () => ({
    async getDoc() { leituras++; return null; },
    async query() { leituras++; return []; },
    async setDoc() {}, async commit() {},
  });
  // Dois handlers sem cache injetado = mesma instância quente em produção.
  // days=90 só aqui para não colidir com outros usos do cache de módulo.
  const a = adminCom({ createDb });
  const b = adminCom({ createDb });
  await postAdmin(a, { action: 'funnel', days: 90, code: 'todos' });
  await postAdmin(b, { action: 'funnel', days: 90, code: 'todos' });
  await postAdmin(b, { action: 'funnel', days: 90, code: 'SM1' });
  assert.equal(leituras, 5); // historico cacheado; meta fresco por polling
});

test('funnel: meta fresco, delta apos 5min e stale-while-error real em 429', async () => {
  let agoraMs = Date.parse('2026-12-15T15:00:00Z');
  let falhar = false;
  const consultas = { daily: 0, raw: 0, meta: 0 };
  // Periodo do funil usa a data real local; doc diario de ontem
  // (America/Fortaleza) fica sempre dentro da janela de 7 dias.
  const hoje = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Fortaleza' })
    .format(new Date(Date.now() - 24 * 60 * 60 * 1000));
  const createDb = () => ({
    async getDoc() {
      consultas.meta++;
      if (falhar) throw new Error('firestore_http_429');
      return { startedAt: '2026-12-01T00:00:00.000Z' };
    },
    async query(colecao) {
      if (colecao === 'site_events_daily') consultas.daily++; else consultas.raw++;
      if (falhar) throw new Error('firestore_http_429');
      return colecao === 'site_events_daily'
        ? [{ id: `${hoje}_CALC1`, data: { date: hoje, code: 'CALC1', pageview: 7, simulation: 2, whatsapp_click: 1 } }]
        : [];
    },
    async setDoc() {}, async commit() {},
  });
  const admin = adminCom({
    createDb, cacheLeitura: new Map(), cacheMeta: new Map(), agora: () => agoraMs,
  });
  const funnel = () => postAdmin(admin, { action: 'funnel', days: 7, code: 'todos' });

  const bom = await funnel();
  assert.equal(bom.body.totals.pageview, 7);
  assert.equal(bom.body.eventsUnavailable, false);
  assert.deepEqual(consultas, { daily: 1, raw: 1, meta: 1 });

  // Polling sem evento novo: so meta (1 doc); historico nao rele.
  for (let i = 0; i < 4; i++) { agoraMs += 60 * 1000; await funnel(); }
  assert.equal(consultas.daily, 1);
  assert.equal(consultas.raw, 1);
  assert.equal(consultas.meta, 5);

  // Passado o TTL com Firestore em 429: último dado bom, marcado
  // indisponível — nunca zera os números.
  agoraMs += 2 * 60 * 1000;
  falhar = true;
  const degradado = await funnel();
  assert.equal(degradado.status, 200);
  assert.equal(degradado.body.totals.pageview, 7);
  assert.equal(degradado.body.eventsUnavailable, true);
});

test('getState stale marca unavailable (cliente bloqueia escrita)', async () => {
  let agoraMs = Date.parse('2026-12-15T15:00:00Z');
  let falhar = false;
  const createDb = () => ({
    async getDoc(path) {
      if (falhar) throw new Error('firestore_http_429');
      if (path === 'site_config/published') {
        return { version: 3, publishedAt: '2026-12-15T12:00:00Z', publishedBy: 'dono',
          config: { banner: null, campaign: null, texts: {}, testimonials: null, prices: null } };
      }
      return null;
    },
    async query() { if (falhar) throw new Error('firestore_http_429'); return []; },
    async setDoc() {}, async commit() {},
  });
  const admin = adminCom({
    createDb, cacheLeitura: new Map(), cacheMeta: new Map(), agora: () => agoraMs,
  });
  const bom = await postAdmin(admin, { action: 'getState' });
  assert.deepEqual(bom.body.unavailable, []);
  assert.equal(bom.body.published.version, 3);

  agoraMs += 20 * 60 * 1000;
  falhar = true;
  const degradado = await postAdmin(admin, { action: 'getState' });
  // Último dado bom preservado (versão 3, não padrão versão 0)...
  assert.equal(degradado.body.published.version, 3);
  // ...mas sinalizado indisponível para o cliente travar a escrita.
  assert.deepEqual(degradado.body.unavailable, ['published', 'draft', 'history', 'meta']);
});

test('metaAds: cache por periodo (alternar 7/30/7 nao refaz consulta)', async () => {
  const envAntes = { ...process.env };
  const fetchAntes = globalThis.fetch;
  process.env.META_ADS_ACCESS_TOKEN = 'token-de-teste';
  process.env.META_AD_ACCOUNT_ID = '123456';
  delete process.env.META_ADS_ACCESS_TOKEN_2;
  delete process.env.META_AD_ACCOUNT_ID_2;
  let chamadasMeta = 0;
  globalThis.fetch = async () => {
    chamadasMeta++;
    return { ok: true, json: async () => ({ name: 'Conta Teste', data: [] }) };
  };
  try {
    const createDb = () => ({
      async getDoc() { return null; },
      async query() { return []; },
      async setDoc() {}, async commit() {},
    });
    const admin = adminCom({ createDb, cacheLeitura: new Map(), cacheMeta: new Map() });
    const meta = days => postAdmin(admin, { action: 'metaAds', days });

    assert.equal((await meta(7)).status, 200);
    const apos7 = chamadasMeta;
    assert.ok(apos7 > 0);
    assert.equal((await meta(7)).status, 200);
    assert.equal(chamadasMeta, apos7); // mesmo período: cache
    assert.equal((await meta(30)).status, 200);
    const apos30 = chamadasMeta;
    assert.ok(apos30 > apos7); // período novo: consulta
    assert.equal((await meta(7)).status, 200);
    assert.equal(chamadasMeta, apos30); // voltou ao 7: cache dele continua
  } finally {
    globalThis.fetch = fetchAntes;
    process.env = envAntes;
  }
});

test('site-config: db novo por request, cache de modulo e stale em 429', async () => {
  let agoraMs = Date.parse('2026-12-15T15:00:00Z');
  let leituras = 0; let falhar = false;
  const createDb = () => ({ async getDoc() {
    leituras++;
    if (falhar) throw new Error('firestore_http_429');
    return { version: 2, publishedAt: '2026-12-15T12:40:48Z',
      config: { banner: null, campaign: { discount75Enabled: true, endsAt: '2026-12-31', label: '75% OFF' },
        texts: {}, testimonials: null, prices: null } };
  } });
  const handler = createSiteConfigHandler({
    createDb, cache: { entrada: null }, agora: () => agoraMs,
  });
  const get = async () => {
    const r = fakeRes();
    await handler({ method: 'GET', headers: {} }, r);
    return { headers: r.headers, body: r.json() };
  };
  assert.equal((await get()).body.version, 2);
  assert.equal((await get()).body.version, 2);
  assert.equal(leituras, 1); // cache acertou mesmo com db novo por request

  // Vencido o TTL (60s) com 429: último dado bom, cache público curtinho.
  agoraMs += 61 * 1000;
  falhar = true;
  const stale = await get();
  assert.equal(stale.body.version, 2);
  assert.match(stale.headers['cache-control'], /s-maxage=10/);
  assert.equal(leituras, 2);
});

test('site-config: fallback versao 0 nao cacheia publicamente nem no modulo', async () => {
  let doc = null;
  const createDb = () => ({ async getDoc() { return doc; } });
  const handler = createSiteConfigHandler({ createDb, cache: { entrada: null } });
  const get = async () => {
    const r = fakeRes();
    await handler({ method: 'GET', headers: {} }, r);
    return { headers: r.headers, body: r.json() };
  };
  const fallback = await get();
  assert.equal(fallback.body.version, 0);
  assert.equal(fallback.headers['cache-control'], 'no-store');

  // Config real aparece na chamada seguinte (fallback não ficou grudado).
  doc = { version: 5, publishedAt: '2026-12-15T13:00:00Z',
    config: { banner: null, campaign: null, texts: {}, testimonials: null, prices: null } };
  const real = await get();
  assert.equal(real.body.version, 5);
  assert.equal(real.headers['cache-control'], SITE_CONFIG_CACHE_CONTROL);
});

test('site-event: rate-limit por IP+vid com 429 amigavel, sem gravar excedente', async () => {
  let commits = 0;
  const handler = createSiteEventHandler({
    createDb: () => ({
      async commit() { commits++; },
      async createDocIfAbsent() { return true; },
    }),
    buckets: new Map(),
    agora: () => Date.parse('2026-12-15T15:00:00Z'),
  });
  const vid = '11111111-1111-4111-8111-111111111111';
  const enviar = async (v = vid, ip = '203.0.113.10') => {
    const r = fakeRes();
    await handler({
      method: 'POST',
      headers: { 'x-forwarded-for': ip },
      body: { type: 'pageview', code: 'CALC1', page: '/', vid: v },
    }, r);
    return { status: r.statusCode, headers: r.headers, body: r.json() };
  };
  for (let i = 0; i < 60; i++) assert.equal((await enviar()).status, 200);
  const excedente = await enviar();
  assert.equal(excedente.status, 429);
  assert.equal(excedente.body.error, 'rate_limited');
  assert.equal(excedente.headers['retry-after'], '60');
  assert.equal(commits, 60); // excedente não gravou (quota protegida)

  // Outro visitante no mesmo IP continua navegando normalmente.
  assert.equal((await enviar('22222222-2222-4222-8222-222222222222')).status, 200);
});

test('site-event: heartbeat amostrado a 1/20s por visitante', async () => {
  let agoraMs = Date.parse('2026-12-15T15:00:00Z');
  let commits = 0;
  const handler = createSiteEventHandler({
    createDb: () => ({
      async commit() { commits++; },
      async createDocIfAbsent() { return true; },
    }),
    buckets: new Map(),
    agora: () => agoraMs,
  });
  const enviar = async () => {
    const r = fakeRes();
    await handler({
      method: 'POST',
      headers: { 'x-forwarded-for': '203.0.113.20' },
      body: { type: 'heartbeat', code: 'organico', page: '/',
        vid: '33333333-3333-4333-8333-333333333333' },
    }, r);
    return { status: r.statusCode, body: r.json() };
  };
  assert.equal((await enviar()).status, 200);
  const amostrado = await enviar();
  assert.equal(amostrado.status, 200); // site não quebra
  assert.equal(amostrado.body.sampled, true);
  assert.equal(commits, 1); // excedente não gravou
  agoraMs += 21 * 1000;
  assert.equal((await enviar()).status, 200);
  assert.equal(commits, 2);
});

test('cliente: degradacao mantem ultimo bom, banner e trava de escrita', () => {
  const modulo = readFileSync(new URL('../modules/crm-site-hapvida.js', import.meta.url), 'utf8');
  // getState indisponível é lido e trava escrita até íntegro.
  assert.match(modulo, /estado\.unavailable/);
  assert.match(modulo, /estadoConfiavel: false/);
  assert.match(modulo, /SH\.estadoConfiavel = true/);
  assert.match(modulo, /Dados indisponíveis agora/);
  assert.match(modulo, /possível limite\/quota do Firestore/);
  assert.match(modulo, /escritaBloqueada\(\)/);
  assert.match(modulo, /shBtnZerarMetricas/);
  // Funil degradado não substitui o bom com zeros.
  assert.match(modulo, /function aceitarFunil/);
  assert.match(modulo, /eventsUnavailable && SH\.funnel/);
  assert.match(modulo, /mantendo os últimos números bons/);
  // Confirmação pós-publicação espera janela realista e fura a CDN.
  assert.match(modulo, /90 \* 1000/);
  assert.match(modulo, /site-config\?confirmar=/);
});

test('menores auditoria: backup cliente com trava/cache e login sem duplicar leads', () => {
  const index = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.ok(!index.includes('loadPaged(qLeads)'));
  assert.match(index, /iniciarListenerLeads\(\)\]/);
  assert.match(index, /backupAutoLockMs/);
  assert.match(index, /coletarDadosBackup\(true\)/);
  assert.match(index, /visibilityState==='hidden'/);
  assert.ok(!index.includes("catch(e){out.dados[c]=[];}"));
  const busca = readFileSync(new URL('../modules/crm-global-search.js', import.meta.url), 'utf8');
  assert.match(busca, /buildPrefixQuery/);
  assert.ok(!busca.includes('.limit(500)'));
});


test('funnel: eventsVersion novo entra no proximo polling via delta', async () => {
  let versao = 1;
  const agoraMs = Date.parse('2026-12-15T15:00:00Z');
  const hoje = new Date(agoraMs).toISOString().slice(0, 10);
  const agoraIso = new Date(agoraMs).toISOString();
  let raw = [{ id: 'e1', data: { ts: agoraIso, date: hoje, type: 'pageview', code: 'LEAD1', page: '/simule-em-1-minuto.html', vidHash: 'a', sidHash: 'a' } }];
  const createDb = () => ({
    async getDoc() { return { startedAt: '2026-12-01T00:00:00.000Z', eventsVersion: versao, funnelVersion: versao }; },
    async query(colecao, opts) {
      if (colecao === 'site_events_daily') return [];
      return opts?.where?.field === 'ts' ? raw.slice(1) : raw;
    },
    async setDoc() {}, async commit() {},
  });
  const admin = adminCom({ createDb, cacheLeitura: new Map(), cacheMeta: new Map(), agora: () => agoraMs });
  const funnel = () => postAdmin(admin, { action: 'funnel', days: 30, code: 'todos', site: 'simule1min' });
  assert.equal((await funnel()).body.totals.pageview, 1);
  versao = 2;
  raw = [...raw, { id: 'e2', data: { ts: agoraIso, date: hoje, type: 'simulation', code: 'LEAD1', page: '/simule-em-1-minuto.html', vidHash: 'a', sidHash: 'a' } }];
  const depois = await funnel();
  assert.equal(depois.body.totals.pageview, 1);
  assert.equal(depois.body.totals.simulation, 1);
  assert.equal(depois.body.eventsVersion, 2);
});
