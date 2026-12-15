import test from 'node:test';
import assert from 'node:assert/strict';
import {
  aggregateAnalytics, aggregateFunnel, countConfigChanges, dailySeries,
  defaultConfig, funnelRowsFromRaw, siteAdminErrorMessage, validateConfig, validateEvent,
} from '../lib/site-config.js';
import { decodeFields, encodeFields } from '../lib/firestore-rest.js';

const KEYS = ['smart_up.sp.0-18', 'smart_up.sp.19-23', 'nosso_medico.rj.0-18'];
const FULL_PRICES = { 'smart_up.sp.0-18': 100.5, 'smart_up.sp.19-23': 120, 'nosso_medico.rj.0-18': 90.25 };

test('default tudo-null = site atual (sem banner/campanha/depoimentos/preços)', () => {
  assert.deepEqual(defaultConfig(), { banner: null, campaign: null, texts: {}, testimonials: null, prices: null });
  assert.deepEqual(validateConfig({}).config, defaultConfig());
  assert.deepEqual(validateConfig(defaultConfig()).config, defaultConfig());
});

test('conteúdo válido normaliza (texto vazio some, espaços colapsam)', () => {
  const r = validateConfig({
    banner: { enabled: true, text: '  Condições   de dezembro ' },
    campaign: { discount75Enabled: true, endsAt: '2026-12-31', label: '75% OFF na 1ª mensalidade empresarial SP/RJ' },
    texts: { heroTitle: 'Plano de saúde para sua família', ctaText: '' },
    testimonials: [{ name: 'Maria', city: 'Guarulhos/SP', text: 'Atendimento ótimo.', authorized: true }],
    prices: null,
  });
  assert.equal(r.error, undefined);
  assert.equal(r.config.banner.text, 'Condições de dezembro');
  assert.deepEqual(r.config.texts, { heroTitle: 'Plano de saúde para sua família' });
  assert.equal(r.config.testimonials[0].authorized, true);
});

test('rejeita HTML/script, banner ligado sem texto e data inválida', () => {
  assert.ok(validateConfig({ banner: { enabled: true, text: '<script>alert(1)</script>' } }).error);
  assert.ok(validateConfig({ texts: { heroTitle: 'Oi <b>mundo</b>' } }).error);
  assert.ok(validateConfig({ banner: { enabled: true, text: '  ' } }).error);
  assert.ok(validateConfig({ campaign: { discount75Enabled: true, endsAt: '2026-02-30', label: '' } }).error);
  assert.ok(validateConfig({ campaign: { discount75Enabled: 'sim', endsAt: '2026-12-31', label: '' } }).error);
  assert.ok(validateConfig({ texts: { outro: 'x' } }).error);
  assert.ok(validateConfig({ segredo: 'x' }).error);
});

test('depoimento sem autorização nunca valida; lista vazia vira null', () => {
  const sem = validateConfig({ testimonials: [{ name: 'A', city: 'SP', text: 'Bom', authorized: false }] });
  assert.ok(sem.error);
  assert.match(sem.message, /autorização/);
  assert.ok(validateConfig({ testimonials: [{ name: 'A', city: 'SP', text: 'Bom' }] }).error);
  assert.equal(validateConfig({ testimonials: [] }).config.testimonials, null);
});

test('preços: completo publica; incompleto/extra/zero/negativo/texto recusam', () => {
  const ok = validateConfig({ prices: FULL_PRICES }, { priceKeys: KEYS, requireCompletePrices: true });
  assert.equal(ok.error, undefined);
  assert.deepEqual(ok.config.prices, FULL_PRICES);

  const incompleto = validateConfig(
    { prices: { 'smart_up.sp.0-18': 100 } },
    { priceKeys: KEYS, requireCompletePrices: true },
  );
  assert.ok(incompleto.error);
  assert.deepEqual(incompleto.details.missing.sort(), ['nosso_medico.rj.0-18', 'smart_up.sp.19-23']);

  const extra = validateConfig(
    { prices: { ...FULL_PRICES, 'chave.inventada': 10 } },
    { priceKeys: KEYS, requireCompletePrices: true },
  );
  assert.ok(extra.error);
  assert.deepEqual(extra.details.extra, ['chave.inventada']);

  for (const bad of [0, -5, NaN, Infinity, '100', 100001, null]) {
    assert.ok(validateConfig({ prices: { ...FULL_PRICES, [KEYS[0]]: bad } },
      { priceKeys: KEYS, requireCompletePrices: true }).error, String(bad));
  }
  assert.ok(validateConfig({ prices: {} }).error);
});

test('publicar preços sem conferir a tabela do site é recusado; sem preços, passa', () => {
  const r = validateConfig({ prices: FULL_PRICES }, { priceKeys: null, requireCompletePrices: true });
  assert.equal(r.error, 'price_defaults_unavailable');
  const semPrecos = validateConfig({ banner: { enabled: false, text: '' }, prices: null },
    { priceKeys: null, requireCompletePrices: true });
  assert.equal(semPrecos.error, undefined);
});

test('rascunho aceita tabela incompleta, mas não valor inválido', () => {
  assert.equal(validateConfig({ prices: { 'smart_up.sp.0-18': 99.9 } }).error, undefined);
  assert.ok(validateConfig({ prices: { 'smart_up.sp.0-18': 0 } }).error);
});

test('evento valida enums e ignora campos extras (sem PII gravada)', () => {
  const e = validateEvent({ type: 'pageview', code: 'CALC1', page: '/planos.html' });
  assert.equal(e.type, 'pageview'); assert.equal(e.page, '/planos.html');
  assert.equal(e.referrer, 'direto'); assert.equal(e.vid, null);
  const comPii = validateEvent({ type: 'whatsapp_click', code: 'organico', nome: 'Maria', telefone: '11999990000' });
  assert.equal(comPii.nome, undefined); assert.equal(comPii.telefone, undefined);
  assert.ok(validateEvent({ type: 'clique', code: 'SM1' }).error);
  assert.ok(validateEvent({ type: 'pageview', code: 'XX1' }).error);
  assert.ok(validateEvent({ type: 'pageview', code: 'SM1', page: 'x'.repeat(121) }).error);
  assert.ok(validateEvent(null).error);
});

test('evento estendido sanitiza página/referrer/UTM e valida enums/UUID', () => {
  const vid = '123e4567-e89b-12d3-a456-426614174000';
  const e = validateEvent({
    type: 'heartbeat', code: 'SM1', page: '/planos.html?utm_source=x#topo',
    referrer: 'https://www.google.com/search?q=plano', utm: { source: 'google', medium: 'cpc', campaign: 'calc1', extra: 'x' },
    device: 'mobile', browser: 'Chrome', os: 'Android', vid, sid: vid,
  });
  assert.equal(e.error, undefined);
  assert.equal(e.page, '/planos.html');
  assert.equal(e.referrer, 'google.com');
  assert.deepEqual(e.utm, { source: 'google', medium: 'cpc', campaign: 'calc1' });
  assert.equal(validateEvent({ type: 'pageview', code: 'SM1', referrer: 'maria@email.com' }).error, 'invalid_event_referrer');
  assert.equal(validateEvent({ type: 'pageview', code: 'SM1', utm: { source: 'a@b.com' } }).error, 'invalid_event_utm');
  assert.equal(validateEvent({ type: 'pageview', code: 'SM1', device: 'tv' }).error, 'invalid_event_device');
  assert.equal(validateEvent({ type: 'pageview', code: 'SM1', browser: 'Opera' }).error, 'invalid_event_browser');
  assert.equal(validateEvent({ type: 'pageview', code: 'SM1', os: 'ChromeOS' }).error, 'invalid_event_os');
  assert.equal(validateEvent({ type: 'pageview', code: 'SM1', vid: 'maria-123' }).error, 'invalid_event_vid');
  assert.equal(validateEvent({ type: 'pageview', code: 'SM1', page: '/<script>' }).error, 'invalid_event_page');
});

test('analytics: visitors, pageviews, bounce, online e dimensões', () => {
  const base = { date: '2026-12-15', code: 'CALC1', page: '/', referrer: 'google.com', utm: { source: 'google' }, device: 'mobile', browser: 'Chrome', os: 'Android', country: 'BR' };
  const docs = [
    { ...base, ts: '2026-12-15T10:00:00.000Z', type: 'pageview', vidHash: 'v1', sidHash: 's1' },
    { ...base, ts: '2026-12-15T10:01:00.000Z', type: 'pageview', page: '/planos.html', vidHash: 'v1', sidHash: 's1' },
    { ...base, ts: '2026-12-15T10:02:00.000Z', type: 'simulation', vidHash: 'v1', sidHash: 's1' },
    { ...base, ts: '2026-12-15T11:00:00.000Z', type: 'pageview', referrer: 'direto', utm: {}, device: 'desktop', browser: 'Safari', os: 'macOS', country: null, vidHash: 'v2', sidHash: 's2' },
    { ...base, ts: '2026-12-15T11:59:00.000Z', type: 'heartbeat', vidHash: 'v2', sidHash: 's2' },
    { ...base, ts: '2026-12-08T10:00:00.000Z', type: 'pageview', vidHash: 'v9', sidHash: 's9' },
  ];
  const a = aggregateAnalytics(docs, {
    fromTs: '2026-12-15T00:00:00.000Z', toTs: '2026-12-15T23:59:59.999Z',
    prevFromTs: '2026-12-08T00:00:00.000Z', prevToTs: '2026-12-14T23:59:59.999Z',
    now: '2026-12-15T12:00:00.000Z',
  });
  assert.equal(a.visitors, 2);
  assert.equal(a.pageViews, 3);
  assert.equal(a.sessions, 2);
  assert.equal(a.bounceRate, 50); // s2: 1 pageview, sem simulação/clique
  assert.equal(a.onlineNow, 1); // heartbeat de s2 há 1 min
  assert.equal(a.previous.visitors, 1);
  assert.deepEqual(a.series, [{ bucket: '2026-12-15', visitors: 2, pageViews: 3 }]);
  assert.deepEqual(a.dimensions.pages[0], { value: '/', visitors: 2, pct: 100 });
  assert.equal(a.dimensions.referrers.find(r => r.value === 'google.com').visitors, 1);
  assert.deepEqual(a.dimensions.utm[0], { param: 'utm_source', value: 'google', visitors: 1, pct: 50 });
  assert.equal(a.dimensions.countries.find(r => r.value === '—').visitors, 1);
  assert.equal(a.dimensions.devices.find(r => r.value === 'mobile').pct, 50);
  const vazio = aggregateAnalytics([], {
    fromTs: '2026-12-15T00:00:00.000Z', toTs: '2026-12-15T23:59:59.999Z',
    prevFromTs: '2026-12-08T00:00:00.000Z', prevToTs: '2026-12-14T23:59:59.999Z',
    now: '2026-12-15T12:00:00.000Z',
  });
  assert.equal(vazio.bounceRate, null);
  assert.equal(vazio.onlineNow, 0);
  const rows = funnelRowsFromRaw(docs, { fromTs: '2026-12-15T00:00:00.000Z', toTs: '2026-12-15T23:59:59.999Z' });
  assert.deepEqual(rows.rows.find(r => r.code === 'CALC1'),
    { code: 'CALC1', pageview: 3, simulation: 1, whatsapp_click: 0 }); // heartbeat fora
});

test('funil agrega por código com zeros e série diária ordenada', () => {
  const docs = [
    { date: '2026-12-14', code: 'CALC1', pageview: 10, simulation: 4, whatsapp_click: 2 },
    { date: '2026-12-15', code: 'CALC1', pageview: 5, simulation: 1, whatsapp_click: 1 },
    { date: '2026-12-15', code: 'organico', pageview: 3 },
    { date: '2026-12-15', code: 'XX1', pageview: 99 },
  ];
  const { rows, totals } = aggregateFunnel(docs);
  assert.deepEqual(rows.map(r => r.code), ['SM1', 'NT1', 'CALC1', 'RMKT1', 'organico']);
  assert.deepEqual(rows[2], { code: 'CALC1', pageview: 15, simulation: 5, whatsapp_click: 3 });
  assert.deepEqual(rows[0], { code: 'SM1', pageview: 0, simulation: 0, whatsapp_click: 0 });
  assert.deepEqual(totals, { pageview: 18, simulation: 5, whatsapp_click: 3 });
  const series = dailySeries(docs);
  assert.equal(series.length, 3);
  assert.equal(series[0].date, '2026-12-14');
  assert.deepEqual(aggregateFunnel([]).totals, { pageview: 0, simulation: 0, whatsapp_click: 0 });
});

test('contagem de alterações separa conteúdo e preços', () => {
  const before = defaultConfig();
  const after = {
    ...defaultConfig(),
    banner: { enabled: true, text: 'Novo' },
    texts: { ctaText: 'Simular agora' },
    prices: { ...FULL_PRICES, [KEYS[0]]: 110 },
  };
  const changes = countConfigChanges(before, after, FULL_PRICES);
  assert.equal(changes.contentChanges, 2);
  assert.equal(changes.priceChanges, 1);
  assert.equal(changes.pricesModeChanged, true);
  assert.deepEqual(countConfigChanges(before, defaultConfig()),
    { contentChanges: 0, priceChanges: 0, pricesModeChanged: false, total: 0 });
});

test('conversão Firestore REST ida e volta preserva a config', () => {
  const config = {
    banner: { enabled: true, text: 'Oi' }, campaign: null, texts: { heroTitle: 'Título' },
    testimonials: [{ name: 'Maria', city: 'SP', text: 'Bom', authorized: true }],
    prices: FULL_PRICES,
  };
  const doc = { version: 3, publishedAt: '2026-12-15T11:00:00.000Z', config };
  assert.deepEqual(decodeFields(encodeFields(doc)), doc);
});

test('publicar conteudo vazio nao apaga o padrao do site (tudo volta a null/vazio)', () => {
  const r = validateConfig({
    banner: { enabled: false, text: '' },
    campaign: null,
    texts: { heroTitle: '', heroSubtitle: '   ', ctaText: '' },
    testimonials: [],
    prices: null,
  });
  assert.equal(r.error, undefined);
  assert.deepEqual(r.config, defaultConfig());
  // Banner desligado COM texto continua sendo escolha explicita de esconder.
  const oculto = validateConfig({ banner: { enabled: false, text: 'Faixa antiga' } });
  assert.deepEqual(oculto.config.banner, { enabled: false, text: 'Faixa antiga' });
});

test('erro da API do painel vira mensagem amigavel, nunca codigo cru', () => {
  for (const codigo of ['site_admin_failed', 'unauthorized', 'forbidden', 'qualquer_outro']) {
    const msg = siteAdminErrorMessage(codigo);
    assert.ok(msg.length > 10 && !msg.includes(codigo) && !msg.includes('_'), codigo);
  }
});
