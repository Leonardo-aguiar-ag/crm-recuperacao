import test from 'node:test';
import assert from 'node:assert/strict';
import {
  aggregateAnalytics, aggregateFunnel, applyMetricsReset, countConfigChanges, dailySeries,
  defaultConfig, funnelRowsFromRaw, metricsResetConfirmationOk, metricsResetCutoff,
  siteAdminErrorMessage, validateConfig, validateEvent,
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
  const e = validateEvent({ type: 'pageview', code: 'LEAD1', page: '/simule-em-1-minuto.html' });
  assert.equal(e.type, 'pageview'); assert.equal(e.code, 'LEAD1'); assert.equal(e.page, '/simule-em-1-minuto.html');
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
  // Percentual sobre o total da tabela (soma ~100%), não sobre visitantes
  // únicos: '/' tem 2 e '/planos.html' 1 -> 66,7% / 33,3% (antes 100%/50%).
  assert.deepEqual(a.dimensions.pages[0], { value: '/', visitors: 2, pct: 66.7 });
  assert.deepEqual(a.dimensions.pages[1], { value: '/planos.html', visitors: 1, pct: 33.3 });
  assert.equal(a.dimensions.referrers.find(r => r.value === 'google.com').visitors, 1);
  assert.deepEqual(a.dimensions.utm[0], { param: 'utm_source', value: 'google', visitors: 1, pct: 100 });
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
  assert.deepEqual(rows.map(r => r.code), ['SM1', 'OF1', 'NT1', 'CALC1', 'RMKT1', 'LEAD1', 'SITE1', 'organico']);
  assert.deepEqual(rows[3], { code: 'CALC1', pageview: 15, simulation: 5, whatsapp_click: 3 });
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

test('dailySeries/funil/analytics aceitam iterador sem .filter (regressão 24h)', () => {
  // Map.values() não tem .filter/.map sem iterator helpers: era o TypeError
  // que derrubava só o período "Últimas 24 horas" (days=1) no site-admin.
  const mapa = new Map([
    ['2026-12-15_CALC1', { date: '2026-12-15', code: 'CALC1', pageview: 3, simulation: 1, whatsapp_click: 1 }],
    ['2026-12-14_CALC1', { date: '2026-12-14', code: 'CALC1', pageview: 2, simulation: 0, whatsapp_click: 0 }],
  ]);
  // Simula o runtime sem iterator helpers: iterável cujo iterador não tem
  // .filter/.map (só next/Symbol.iterator), como o Map.values() na Vercel.
  const semHelpers = {
    [Symbol.iterator]() {
      const it = mapa.values();
      return { next: () => it.next() };
    },
  };
  assert.equal(typeof semHelpers[Symbol.iterator]().filter, 'undefined');
  const series = dailySeries(semHelpers);
  assert.deepEqual(series.map(s => s.date), ['2026-12-14', '2026-12-15']);
  assert.equal(series[1].pageview, 3);

  function* gerador() { yield* mapa.values(); }
  assert.equal(aggregateFunnel(gerador()).totals.pageview, 5);
  assert.deepEqual(dailySeries(null), []);
  assert.deepEqual(dailySeries(undefined), []);
});

test('janela 24h móvel: funil bruto, série por reduce/Map e analytics por hora', () => {
  const fromTs = '2026-12-14T12:00:00.000Z';
  const toTs = '2026-12-15T12:00:00.000Z';
  const raw = [
    { ts: '2026-12-14T11:59:59.000Z', date: '2026-12-14', type: 'pageview', code: 'CALC1', page: '/', vidHash: 'v0', sidHash: 's0' }, // fora (antes)
    { ts: '2026-12-14T13:00:00.000Z', date: '2026-12-14', type: 'pageview', code: 'CALC1', page: '/', vidHash: 'v1', sidHash: 's1' },
    { ts: '2026-12-15T09:30:00.000Z', date: '2026-12-15', type: 'pageview', code: 'CALC1', page: '/', vidHash: 'v1', sidHash: 's1' },
    { ts: '2026-12-15T09:31:00.000Z', date: '2026-12-15', type: 'simulation', code: 'CALC1', page: '/', vidHash: 'v1', sidHash: 's1' },
    { ts: '2026-12-15T09:32:00.000Z', date: '2026-12-15', type: 'heartbeat', code: 'CALC1', page: '/', vidHash: 'v1', sidHash: 's1' },
    { ts: '2026-12-15T10:00:00.000Z', date: '2026-12-15', type: 'whatsapp_click', code: 'organico', page: '/', vidHash: 'v2', sidHash: 's2' },
  ];
  const { rows, totals } = funnelRowsFromRaw(raw, { fromTs, toTs });
  assert.deepEqual(rows.find(r => r.code === 'CALC1'),
    { code: 'CALC1', pageview: 2, simulation: 1, whatsapp_click: 0 });
  assert.deepEqual(totals, { pageview: 2, simulation: 1, whatsapp_click: 1 });

  // Mesmo caminho do api/site-admin.js em days=1 (reduce p/ Map + dailySeries).
  const series = dailySeries([...raw
    .filter(d => d.ts >= fromTs && d.type !== 'heartbeat')
    .reduce((acc, d) => {
      const key = `${d.date}_${d.code}`;
      const row = acc.get(key) || { date: d.date, code: d.code, pageview: 0, simulation: 0, whatsapp_click: 0 };
      if (row[d.type] !== undefined) row[d.type]++;
      acc.set(key, row);
      return acc;
    }, new Map()).values()]);
  assert.deepEqual(series, [
    { date: '2026-12-14', code: 'CALC1', pageview: 1, simulation: 0, whatsapp_click: 0 },
    { date: '2026-12-15', code: 'CALC1', pageview: 1, simulation: 1, whatsapp_click: 0 },
    { date: '2026-12-15', code: 'organico', pageview: 0, simulation: 0, whatsapp_click: 1 },
  ]);
  // E direto com o iterador (sem spread) também funciona.
  assert.equal(dailySeries(new Map(series.map(s => [`${s.date}_${s.code}`, s])).values()).length, 3);

  const a = aggregateAnalytics(raw, {
    fromTs, toTs,
    prevFromTs: '2026-12-13T12:00:00.000Z', prevToTs: fromTs,
    now: toTs, granularity: 'hour',
  });
  assert.equal(a.pageViews, 2);
  assert.equal(a.visitors, 1);
  assert.deepEqual(a.series.map(x => x.bucket), ['2026-12-14T13', '2026-12-15T09']);
});

test('painel: leads/auth ligados ao index e falha de funil não apaga leads', async () => {
  const { readFileSync } = await import('node:fs');
  const index = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const modulo = readFileSync(new URL('../modules/crm-site-hapvida.js', import.meta.url), 'utf8');
  // auth/db/currentUser/leadsData são let/const do script inline: o index
  // precisa expor em window para os módulos enxergarem.
  assert.ok(index.includes('window.auth=auth;window.db=db;'));
  assert.ok(index.includes('window.currentUser=user||null;'));
  assert.ok(index.includes('window.leadsData=leadsData;'));
  // loadAll e listener avisam o painel quando os leads chegam/mudam.
  assert.ok(index.split('siteHapvidaLeadsAtualizados').length >= 3);
  assert.ok(modulo.includes('window.siteHapvidaLeadsAtualizados = function'));
  // Abertura aguarda a sessão restaurar antes de dizer "faça login".
  assert.ok(modulo.includes('aguardarUsuario'));
  assert.ok(modulo.includes('onAuthStateChanged'));
  // Falha do funnel mantém o último funil bom e re-renderiza os leads.
  assert.ok(modulo.includes('if (SH.funnel) renderFunil();'));
  // Campanhas Meta (dois portfólios): tela pede os pares que o servidor lê
  // (conta 1 sem sufixo, conta 2 com _2) e tem seletor Todas/cada conta.
  assert.ok(modulo.includes("<code>META_ADS_ACCESS_TOKEN' + sufixo + '</code>"));
  assert.ok(modulo.includes("<code>META_AD_ACCOUNT_ID' + sufixo + '</code>"));
  assert.ok(modulo.includes('Todas as contas'));
  assert.ok(modulo.includes('siteHapvidaMetaConta'));
  // Regressão 15/12: com a conta 1 conectada, o seletor e o aviso da
  // conta 2 pendente continuam na tela (auditoria não pode sobrescrever).
  assert.ok(modulo.includes('id="shMetaConta"'));
  assert.ok(modulo.includes("metaConta: 'todas'"));
  assert.ok(modulo.includes('ainda não conectada.</strong>'));
  assert.ok(modulo.includes('As contas conectadas seguem mostrando normalmente.'));
  assert.ok(modulo.includes('rotuloContaMeta'));
  assert.ok(modulo.includes('todas as contas conectadas somadas'));
});


test('atualização automática das métricas: 1 min (quota), pausa oculta, preserva edição', async () => {
  const { readFileSync } = await import('node:fs');
  const modulo = readFileSync(new URL('../modules/crm-site-hapvida.js', import.meta.url), 'utf8');
  const index = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(modulo, /AUTO_INTERVALO_MS = 60 \* 1000/);
  assert.match(modulo, /setInterval\(atualizarMetricasAutomatico, AUTO_INTERVALO_MS\)/);
  assert.match(modulo, /document\.hidden/);
  assert.match(modulo, /visibilitychange/);
  assert.match(modulo, /atualizado às/);
  assert.match(modulo, /modal\.show/); // não mexe com modal aberto
  const auto = modulo.slice(modulo.indexOf('atualizarMetricasAutomatico'), modulo.indexOf('iniciarAtualizacaoAutomatica'));
  assert.doesNotMatch(auto, /carregarTudo|aplicarConfigNaTela|coletarConfig/); // rascunho intocado
  assert.match(auto, /periodoSelecionado\('sh'\)/); // preserva período/filtros selecionados
  assert.match(index, /id="shAoVivo"/);
});


test('zerar métricas: confirmação exige digitar ZERAR e corte valida ISO', () => {
  assert.equal(metricsResetConfirmationOk('ZERAR'), true);
  for (const v of ['zerar', 'ZERAR ', ' ZERAR', '', null, undefined, true]) {
    assert.equal(metricsResetConfirmationOk(v), false, String(v));
  }
  assert.equal(metricsResetCutoff({ metricsResetAt: '2026-12-15T12:00:00.000Z' }), '2026-12-15T12:00:00.000Z');
  assert.equal(metricsResetCutoff({ metricsResetAt: 'lixo' }), null);
  assert.equal(metricsResetCutoff({}), null);
  assert.equal(metricsResetCutoff(null), null);
  assert.match(siteAdminErrorMessage('reset_confirmation_required'), /ZERAR/);
});

test('zerar métricas: corte zera eventos antigos e novos voltam a contar', () => {
  const corte = '2026-12-15T12:00:00.000Z';
  const base = { date: '2026-12-15', code: 'CALC1', page: '/planos.html', referrer: 'google.com', utm: {}, device: 'mobile', browser: 'Chrome', os: 'Android', country: 'BR' };
  const docs = [
    { ...base, ts: '2026-12-15T10:00:00.000Z', type: 'pageview', vidHash: 'v1', sidHash: 's1' },
    { ...base, ts: '2026-12-15T11:00:00.000Z', type: 'simulation', vidHash: 'v1', sidHash: 's1' },
    { ...base, ts: corte, type: 'pageview', vidHash: 'v2', sidHash: 's2' }, // no instante do corte: fora
    { ...base, ts: '2026-12-15T12:30:00.000Z', type: 'pageview', vidHash: 'v3', sidHash: 's3' },
    { ...base, ts: '2026-12-15T12:31:00.000Z', type: 'whatsapp_click', vidHash: 'v3', sidHash: 's3' },
    { ...base, ts: '2026-12-15T12:32:00.000Z', type: 'heartbeat', vidHash: 'v3', sidHash: 's3' },
  ];
  // Sem corte: tudo conta (comportamento anterior preservado).
  assert.equal(applyMetricsReset(docs, null).length, docs.length);
  assert.deepEqual(applyMetricsReset(docs, corte).map(d => d.ts), [
    '2026-12-15T12:30:00.000Z', '2026-12-15T12:31:00.000Z', '2026-12-15T12:32:00.000Z',
  ]);
  const janela = {
    fromTs: '2026-12-15T00:00:00.000Z', toTs: '2026-12-15T23:59:59.999Z',
    prevFromTs: '2026-12-14T00:00:00.000Z', prevToTs: '2026-12-14T23:59:59.999Z',
    now: '2026-12-15T12:33:00.000Z',
  };
  const a = aggregateAnalytics(docs, { ...janela, resetAt: corte });
  assert.equal(a.visitors, 1);
  assert.equal(a.pageViews, 1);
  assert.equal(a.onlineNow, 1);
  assert.equal(a.previous.visitors, 0);
  assert.deepEqual(a.dimensions.pages, [{ value: '/planos.html', visitors: 1, pct: 100 }]);
  const { rows, totals } = funnelRowsFromRaw(docs, { ...janela, resetAt: corte });
  assert.deepEqual(rows.find(r => r.code === 'CALC1'),
    { code: 'CALC1', pageview: 1, simulation: 0, whatsapp_click: 1 });
  assert.deepEqual(totals, { pageview: 1, simulation: 0, whatsapp_click: 1 });
  // Janelas 7/30/90 (mesma função bruta quando há corte): período anterior
  // ao corte fica zerado, atual conta só depois do corte.
  for (const dias of [7, 30, 90]) {
    const inicio = new Date('2026-12-15T00:00:00.000Z');
    inicio.setUTCDate(inicio.getUTCDate() - (dias - 1));
    const r = funnelRowsFromRaw(docs, {
      fromTs: inicio.toISOString(), toTs: janela.toTs, resetAt: corte,
    });
    assert.deepEqual(r.totals, { pageview: 1, simulation: 0, whatsapp_click: 1 }, `dias=${dias}`);
  }
});

test('zerar métricas: botão/modal no painel e ação no servidor sem tocar leads', async () => {
  const { readFileSync } = await import('node:fs');
  const index = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const modulo = readFileSync(new URL('../modules/crm-site-hapvida.js', import.meta.url), 'utf8');
  const api = readFileSync(new URL('../api/site-admin.js', import.meta.url), 'utf8');
  assert.match(index, /id="shBtnZerarMetricas"/);
  assert.match(index, /Zerar métricas/);
  assert.match(modulo, /siteHapvidaZerarMetricas/);
  assert.match(modulo, /input\.value !== 'ZERAR'/); // botão só libera digitando ZERAR
  assert.match(modulo, /Não apaga nada/);
  assert.match(modulo, /leads, clientes, propostas, vendas, conteúdo, preços e histórico/);
  assert.match(modulo, /action: 'resetMetrics', confirmText: 'ZERAR'/);
  assert.match(modulo, /Métricas zeradas em/);
  // Servidor: confirmação obrigatória, só marcador + auditoria, sem delete.
  assert.match(api, /action === 'resetMetrics'/);
  assert.match(api, /metricsResetConfirmationOk\(payload\.confirmText\)/);
  assert.match(api, /site_metrics_resets\//);
  const trecho = api.slice(api.indexOf("action === 'resetMetrics'"), api.indexOf("return fail(res, 400, 'unknown_action')"));
  assert.doesNotMatch(trecho, /delete|leads|clients/i);
  // Funnel e Meta expõem o corte para a tela rotular.
  assert.match(api, /metricsResetAt, eventsUnavailable/);
  assert.match(modulo, /depois do corte/);
});

test('correções de tela do painel: período, percentuais, botões, diferenças e leads', async () => {
  const { readFileSync } = await import('node:fs');
  const modulo = readFileSync(new URL('../modules/crm-site-hapvida.js', import.meta.url), 'utf8');
  const index = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
  const api = readFileSync(new URL('../api/site-admin.js', import.meta.url), 'utf8');

  // 1) Rótulo do período padrão: data sem hora não volta um dia no
  // fuso UTC-3; Todos/mês/intervalo usam a janela resolvida na API.
  assert.match(modulo, /T12:00:00/);
  assert.match(modulo, /rotuloPeriodoDados/);
  assert.doesNotMatch(index, /Últimas 24 horas|Últimos 7 dias/);
  assert.match(api, /startDate, endDate, fromTs, toTs/);
  const dia = new Date('2026-12-15T12:00:00');
  assert.equal(dia.toLocaleDateString('pt-BR', { timeZone: 'America/Fortaleza' }), '15/12/2026');

  // 2) Percentuais das dimensões somam ~100% em cada tabela, inclusive
  // quando o mesmo visitante aparece em várias páginas.
  const base = { date: '2026-12-15', code: 'CALC1', referrer: 'direto', utm: { source: 'google', medium: 'cpc' }, device: 'desktop', browser: 'Chrome', os: 'Linux', country: 'US' };
  const docs = ['/', '/planos.html', '/beneficios.html', '/rede.html'].map((page, i) => ({
    ...base, page, type: 'pageview', ts: `2026-12-15T1${i}:00:00.000Z`, vidHash: 'v1', sidHash: 's1',
  }));
  const a = aggregateAnalytics(docs, {
    fromTs: '2026-12-15T00:00:00.000Z', toTs: '2026-12-15T23:59:59.999Z',
    prevFromTs: '2026-12-14T00:00:00.000Z', prevToTs: '2026-12-14T23:59:59.999Z',
    now: '2026-12-15T15:00:00.000Z',
  });
  for (const tabela of Object.values(a.dimensions)) {
    const soma = tabela.reduce((s, r) => s + r.pct, 0);
    assert.ok(Math.abs(soma - 100) <= 0.2, `soma=${soma}`);
  }
  assert.deepEqual(a.dimensions.pages.map(r => r.pct), [25, 25, 25, 25]);

  // 3) Descartar/Salvar/Publicar desabilitados em cinza, cursor not-allowed.
  assert.match(css, /#shBtnDescartar:disabled,#shBtnSalvarRascunho:disabled,#shBtnPublicar:disabled/);
  assert.match(css, /cursor:not-allowed/);

  // 4) Ligar/desligar Editar preços atualiza a seção Diferenças aberta.
  const toggle = modulo.slice(modulo.indexOf('window.siteHapvidaPrecosToggle'), modulo.indexOf('window.siteHapvidaPrecoMudou'));
  assert.match(toggle, /shDiferencasCard/);
  assert.match(toggle, /renderDiferencas\(\)/);

  // 5) Leads do site: origem/fonte reconhecidas, data tolerante a formatos
  // e listener com nova tentativa (não fica zerado a sessão inteira).
  assert.match(modulo, /l\.fonte === 'Site Hapvida'/);
  assert.match(modulo, /function aberturaIsoLead/);
  assert.match(modulo, /toDate/);
  assert.match(index, /Listener leads:/);
  assert.match(index, /_leadsListenerUid=null/);
  assert.match(index, /_leadsRetryMs/); assert.match(index, /resource-exhausted/); assert.ok(!index.includes('loadPaged(qLeads)'));
});
