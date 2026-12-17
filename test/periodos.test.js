import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { PERIODO_OPCOES, resolverPeriodo } from '../lib/periodos.js';
import { metaInsightsUrl, metaAdInsightsUrl } from '../lib/meta-ads.js';
import { createSiteAdminHandler } from '../api/site-admin.js';
import { createMetaAlertsHandler } from '../api/meta-alerts.js';

const AGORA = new Date('2026-12-16T15:00:00Z');
const ESPERADAS = [
  ['todos', 'Todos'], ['30', 'Últimos 30 dias'], ['60', 'Últimos 60 dias'],
  ['90', 'Últimos 90 dias'], ['120', 'Últimos 120 dias'], ['180', 'Últimos 180 dias'],
  ['mes', 'Mês atual'], ['intervalo', 'Intervalo personalizado'],
];

test('opções padrão exatas e na ordem pedida', () => {
  assert.deepEqual(PERIODO_OPCOES.map(o => [o.value, o.label]), ESPERADAS);
});

test('resolver: todos/mês/numéricos inclusivos e anterior equivalente', () => {
  assert.deepEqual(
    (({ periodo, days, startDate, endDate, previousStartDate }) =>
      ({ periodo, days, startDate, endDate, previousStartDate }))(resolverPeriodo({ periodo: 'todos' }, AGORA)),
    { periodo: 'todos', days: null, startDate: null, endDate: '2026-12-16', previousStartDate: null });
  const d30 = resolverPeriodo({ periodo: '30' }, AGORA);
  assert.equal(d30.startDate, '2026-11-17'); // hoje + 29 anteriores = 30 dias
  assert.equal(d30.endDate, '2026-12-16');
  assert.equal(d30.previousStartDate, '2026-10-18');
  assert.equal(d30.previousEndDate, '2026-11-16');
  for (const [periodo, inicio] of [['60', '2026-10-18'], ['90', '2026-09-18'], ['120', '2026-08-19'], ['180', '2026-06-20']]) {
    const r = resolverPeriodo({ periodo }, AGORA);
    assert.equal(r.startDate, inicio, periodo);
    assert.equal(r.days, Number(periodo), periodo);
  }
  const mes = resolverPeriodo({ periodo: 'mes' }, AGORA);
  assert.equal(mes.startDate, '2026-12-01');
  assert.equal(mes.days, 16);
  assert.equal(mes.previousStartDate, '2026-11-15');
  assert.equal(mes.previousEndDate, '2026-11-30');
});

test('resolver: intervalo válido/inválido e legado days', () => {
  const ok = resolverPeriodo({ periodo: 'intervalo', startDate: '2026-12-01', endDate: '2026-12-10' }, AGORA);
  assert.equal(ok.days, 10);
  assert.equal(ok.previousStartDate, '2026-11-21');
  assert.equal(ok.previousEndDate, '2026-11-30');
  for (const entrada of [
    { periodo: 'intervalo' },
    { periodo: 'intervalo', startDate: '2026-12-10', endDate: '2026-12-01' },
    { periodo: 'intervalo', startDate: '2026-02-30', endDate: '2026-12-01' },
    { periodo: 'intervalo', startDate: '2026-12-01', endDate: '2026-12-17' },
    { periodo: '7' }, { periodo: '365' }, { days: 45 },
  ]) assert.equal(resolverPeriodo(entrada, AGORA).error, 'invalid_period', JSON.stringify(entrada));
  assert.equal(resolverPeriodo({ days: 7 }, AGORA).startDate, '2026-12-10');
  assert.equal(resolverPeriodo({ days: 1 }, AGORA).days, 1);
});

test('HTML: todos os campos Período com as 8 opções exatas e padrões preservados', () => {
  const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const padroes = { periodoFiltro: 'todos', funilPeriodo: 'mes', anPeriodo: '90', shPeriodo: '30', shMetaPeriodo: '30' };
  for (const [id, padrao] of Object.entries(padroes)) {
    const m = html.match(new RegExp(`<select id="${id}"[^>]*>(.*?)</select>`));
    assert.ok(m, id);
    const opcoes = [...m[1].matchAll(/<option value="([^"]*)"( selected)?>([^<]*)<\/option>/g)]
      .map(o => [o[1], o[3], !!o[2]]);
    assert.deepEqual(opcoes.map(o => [o[0], o[1]]), ESPERADAS, id);
    assert.equal(opcoes.find(o => o[2])?.[0], padrao, `${id} padrão`);
  }
  for (const id of ['dataInicioIntervalo', 'dataFimIntervalo', 'funilDataInicio', 'funilDataFim',
    'anDataInicio', 'anDataFim', 'shDataInicio', 'shDataFim', 'shMetaDataInicio', 'shMetaDataFim']) {
    assert.ok(html.includes(`id="${id}"`), id);
  }
  assert.ok(!html.includes('Últimas 24 horas'));
  assert.ok(!html.includes('Últimos 7 dias'));
});

test('helper do navegador resolve igual e contém datas', () => {
  const codigo = fs.readFileSync(new URL('../modules/crm-periodos.js', import.meta.url), 'utf8');
  const sandbox = { window: {}, console };
  vm.runInNewContext(codigo, sandbox);
  const api = sandbox.window.crmPeriodos;
  assert.equal(JSON.stringify(api.OPCOES.map(o => [o.value, o.label])), JSON.stringify(ESPERADAS));
  const hoje = AGORA; // instante fixo (meio-dia em America/Fortaleza): nao depende do fuso do runner
  assert.equal(api.resolver({ periodo: '30' }, hoje).startDate, '2026-11-17');
  assert.equal(api.resolver({ periodo: 'mes' }, hoje).startDate, '2026-12-01');
  assert.equal(api.contem(api.resolver({ periodo: 'todos' }, hoje), ''), true);
  assert.equal(api.contem(api.resolver({ periodo: 'mes' }, hoje), '2026-11-30'), false);
  assert.ok(api.resolver({ periodo: 'intervalo', startDate: '2026-12-10', endDate: '2026-12-01' }, hoje).error);
});

test('funil local aceita todos/mês/intervalo e rejeita intervalo inválido', () => {
  const codigo = fs.readFileSync(new URL('../modules/crm-funil-meta-aniv.js', import.meta.url), 'utf8');
  const sandbox = { window: {}, console };
  sandbox.window = sandbox;
  vm.runInNewContext(codigo, sandbox);
  const api = sandbox.crmFunilMetaAniv;
  const leads = [{ abertura: '2020-01-01' }, { abertura: '2026-12-02' }];
  const clients = [{ data: '2020-01-01', status: 'Implantado' }, { data: '2026-12-03', status: 'Em Análise' }];
  const hoje = AGORA; // instante fixo (meio-dia em America/Fortaleza): nao depende do fuso do runner
  assert.equal(api.funilVendas(leads, clients, 'todos', hoje).etapas[0].valor, 2);
  assert.equal(api.funilVendas(leads, clients, 'mes', hoje).etapas[0].valor, 1);
  assert.equal(api.funilVendas(leads, clients, 'intervalo', hoje, '2026-12-01', '2026-12-31').etapas[1].valor, 1);
  assert.ok(api.funilVendas(leads, clients, 'intervalo', hoje, '', '').erro);
});

test('Meta: Todos usa date_preset=maximum; intervalo usa time_range', () => {
  assert.match(metaInsightsUrl('12345', { since: null, until: '2026-12-16' }), /date_preset=maximum/);
  assert.match(metaAdInsightsUrl('12345', {}), /date_preset=maximum/);
  const url = metaInsightsUrl('12345', { since: '2026-12-01', until: '2026-12-10' });
  assert.match(decodeURIComponent(url), /"since":"2026-12-01"/);
  assert.doesNotMatch(url, /date_preset/);
});

// --- API site-admin com Firestore falso (sem rede/dado real) ---
function respostaFalsa() {
  return {
    statusCode: null, body: null,
    setHeader() { return this; },
    status(codigo) { this.statusCode = codigo; return this; },
    send(texto) { this.body = JSON.parse(texto); return this; },
    end() { return this; },
  };
}
function handlerAdmin(docs = {}) {
  const db = {
    async getDoc(path) { return docs[path] || null; },
    async query(collection) { return (docs[collection] || []).map((data, i) => ({ id: String(i), data })); },
  };
  return createSiteAdminHandler({
    requireUser: async () => ({ uid: 'dono', email: 'dono@teste' }),
    createDb: () => db,
    ownerUid: 'dono',
    cacheLeitura: new Map(), cacheMeta: new Map(),
    limparCachePublico: () => {},
  });
}
async function postAdmin(handler, payload) {
  const res = respostaFalsa();
  await handler({ method: 'POST', headers: {}, body: payload }, res);
  return res;
}

test('API funnel: intervalo filtra atual/anterior; todos sem anterior; inválido 400', async () => {
  const daily = [
    { date: '2026-11-25', code: 'SM1', pageview: 5, simulation: 1, whatsapp_click: 0 },
    { date: '2026-12-05', code: 'SM1', pageview: 10, simulation: 2, whatsapp_click: 1 },
    { date: '2026-12-20', code: 'SM1', pageview: 99, simulation: 9, whatsapp_click: 9 },
  ];
  const handler = handlerAdmin({ site_events_daily: daily, site_events_raw: [] });
  const r = await postAdmin(handler, {
    action: 'funnel', periodo: 'intervalo', startDate: '2026-12-01', endDate: '2026-12-10', code: 'todos',
  });
  assert.equal(r.statusCode, 200);
  assert.equal(r.body.periodo, 'intervalo');
  assert.equal(r.body.totals.pageview, 10);
  assert.equal(r.body.previous.totals.pageview, 5);
  assert.equal(r.body.previousStartDate, '2026-11-21');

  const todos = await postAdmin(handlerAdmin({ site_events_daily: daily, site_events_raw: [] }),
    { action: 'funnel', periodo: 'todos', code: 'todos' });
  assert.equal(todos.statusCode, 200);
  assert.equal(todos.body.startDate, null);
  assert.equal(todos.body.previousStartDate, null);
  assert.equal(todos.body.previous.totals.pageview, 0);

  const invalido = await postAdmin(handler, { action: 'funnel', periodo: 'intervalo', startDate: '2026-12-10', endDate: '2026-12-01' });
  assert.equal(invalido.statusCode, 400);
  assert.equal(invalido.body.error, 'invalid_period');
});

test('API metaAds: período inválido 400 sem consultar Meta/Firestore pesado', async () => {
  const r = await postAdmin(handlerAdmin(), { action: 'metaAds', periodo: '365' });
  assert.equal(r.statusCode, 400);
  assert.equal(r.body.error, 'invalid_period');
});

test('API meta-alerts: todos recusado; período padrão aceito na validação', async () => {
  const db = {
    async getDoc() { return null; },
    async setDoc() {},
  };
  const handler = createMetaAlertsHandler({
    env: { CRM_ALERTS_SECRET: 'segredo-teste-com-mais-de-32-caracteres', CRM_LEAD_OWNER_UID: 'dono' },
    requireUser: async () => { throw new Error('sem login'); },
    createDb: () => db,
    fetchImpl: async () => ({ ok: true, json: async () => ({ data: [] }) }),
    now: () => AGORA,
  });
  const req = query => ({ method: 'GET', headers: { 'x-crm-secret': 'segredo-teste-com-mais-de-32-caracteres' }, query });
  const todos = respostaFalsa();
  await handler(req({ periodo: 'todos' }), todos);
  assert.equal(todos.statusCode, 400);
  const mes = respostaFalsa();
  await handler(req({ periodo: 'mes' }), mes);
  assert.equal(mes.statusCode, 200);
  assert.equal(mes.body.periodo, 'mes');
  assert.equal(mes.body.since, '2026-12-01');
});
