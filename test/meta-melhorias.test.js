import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  DEFAULT_ALERT_THRESHOLDS, aggregateMetaAds, buildFullFunnel, compareMetaTotals,
  compareMetric, crmCountsByCode, evaluateMetaAlerts, metaAdInsightsUrl,
  metaAdsListUrl, safeThumbnailUrl, sortMetaAds, validateAlertThresholds,
} from '../lib/meta-ads.js';

const conta = (over = {}) => ({
  slot: 1, name: 'Conta Hapvida', accountId: '111111111', configured: true,
  missing: [], error: null, message: null,
  current: { totals: {}, campaigns: [] }, previous: { totals: {} },
  ...over,
});

test('limiares: padrão sensato, validação e 0 desliga a regra', () => {
  assert.deepEqual(validateAlertThresholds({}).thresholds, DEFAULT_ALERT_THRESHOLDS);
  assert.equal(validateAlertThresholds({ spendNoConversation: 50 }).thresholds.spendNoConversation, 50);
  assert.equal(validateAlertThresholds({ spendNoConversation: 0 }).thresholds.spendNoConversation, 0);
  assert.ok(validateAlertThresholds({ spendNoConversation: -1 }).error);
  assert.ok(validateAlertThresholds({ ctrDropPct: 101 }).error);
  assert.ok(validateAlertThresholds({ desconhecido: 1 }).error);
  assert.ok(validateAlertThresholds(null).error);
});

test('alertas: gasto sem conversa, custo alto, campanha, quedas e conta pendente/erro', () => {
  const alerts = evaluateMetaAlerts([
    conta({
      current: {
        totals: { spend: 200, conversations: 4, costPerConversation: 50, ctr: 1 },
        campaigns: [{ campaignName: 'CALC1 site', spend: 45, conversations: 0 }],
      },
      previous: { totals: { conversations: 10, ctr: 2 } },
    }),
    conta({ slot: 2, name: null, accountId: null, configured: false, missing: ['META_ADS_ACCESS_TOKEN_2'] }),
    conta({ slot: 3, error: 'meta_error', message: 'token expirou' }),
  ]);
  const tipos = alerts.map(a => a.type);
  assert.ok(tipos.includes('custo-conversa-alto'));
  assert.ok(tipos.includes('campanha-sem-conversa'));
  assert.ok(tipos.includes('queda-ctr'));
  assert.ok(tipos.includes('queda-conversas'));
  assert.ok(tipos.includes('conta-desconectada'));
  assert.ok(tipos.includes('conta-erro'));
  // Severidade: alta primeiro (erro da conta 3 / custo 50 > 1,5x limiar).
  assert.equal(alerts[0].severity, 'alta');
  const custo = alerts.find(a => a.type === 'custo-conversa-alto');
  assert.equal(custo.value, 50);
  assert.equal(custo.threshold, DEFAULT_ALERT_THRESHOLDS.costPerConversationMax);
  assert.match(custo.detail, /R\$ 50,00/);
  assert.ok(custo.suggestion.length > 10);
});

test('alertas: gasto sem conversa dispara; tudo certo não gera alerta; limiar 0 desliga', () => {
  const semConversa = evaluateMetaAlerts([conta({
    current: { totals: { spend: 80, conversations: 0, costPerConversation: null, ctr: 2 }, campaigns: [] },
    previous: { totals: { conversations: 0, ctr: 2 } },
  })]);
  assert.deepEqual(semConversa.map(a => a.type), ['gasto-sem-conversa']);

  const ok = evaluateMetaAlerts([conta({
    current: { totals: { spend: 100, conversations: 10, costPerConversation: 10, ctr: 2 }, campaigns: [] },
    previous: { totals: { conversations: 9, ctr: 1.9 } },
  })]);
  assert.deepEqual(ok, []);

  const desligado = evaluateMetaAlerts([conta({
    current: { totals: { spend: 500, conversations: 0, costPerConversation: null, ctr: 0.1 }, campaigns: [] },
    previous: { totals: { conversations: 20, ctr: 3 } },
  })], { spendNoConversation: 0, conversationsDropPct: 0, ctrDropPct: 0 });
  assert.deepEqual(desligado, []);
});

test('comparativo: variação, custo menor é melhor, sem dividir por zero', () => {
  assert.equal(compareMetric(120, 100, false).trend, 'melhor');
  assert.equal(compareMetric(80, 100, false).trend, 'pior');
  assert.equal(compareMetric(10, 20, true).trend, 'melhor'); // custo caiu
  assert.equal(compareMetric(30, 20, true).trend, 'pior');
  assert.equal(compareMetric(150, 100, null).trend, 'subiu'); // gasto neutro
  assert.equal(compareMetric(5, 0, false).trend, 'novo');
  assert.equal(compareMetric(5, 0, false).pct, null);
  assert.equal(compareMetric(0, 0, false).trend, 'igual');
  assert.equal(compareMetric(null, 10, false).trend, 'sem-base');
  const comp = compareMetaTotals(
    { spend: 200, conversations: 10, costPerConversation: 20 },
    { spend: 100, conversations: 10, costPerConversation: 10 });
  assert.equal(comp.find(c => c.key === 'spend').pct, 100);
  assert.equal(comp.find(c => c.key === 'costPerConversation').trend, 'pior');
  assert.equal(comp.find(c => c.key === 'conversations').trend, 'igual');
});

test('funil completo: etapas, conversões e custos por código e total', () => {
  const funil = buildFullFunnel({
    metaCodes: [
      { code: 'CALC1', spend: 100, impressions: 10000, clicks: 200, conversations: 10 },
      { code: null, spend: 50, impressions: 5000, clicks: 50, conversations: 2 },
    ],
    siteRows: [
      { code: 'CALC1', pageview: 100, simulation: 40, whatsapp_click: 20 },
      { code: 'organico', pageview: 30, simulation: 5, whatsapp_click: 2 },
    ],
    crmByCode: {
      CALC1: { leads: 10, proposals: 4, sales: 1 },
      organico: { leads: 2, proposals: 0, sales: 0 },
    },
  });
  const calc1 = funil.rows.find(r => r.code === 'CALC1');
  assert.equal(calc1.visits, 100);
  assert.equal(calc1.conversions.clickToVisit, 50);
  assert.equal(calc1.conversions.visitToSimulation, 40);
  assert.equal(calc1.conversions.whatsappToLead, 50);
  assert.equal(calc1.conversions.proposalToSale, 25);
  assert.equal(calc1.costs.perVisit, 1);
  assert.equal(calc1.costs.perLead, 10);
  assert.equal(calc1.costs.perSale, 100);
  const semCodigo = funil.rows.find(r => r.code === 'sem-codigo');
  assert.equal(semCodigo.spend, 50);
  assert.equal(semCodigo.leads, null); // não atribuível
  assert.equal(semCodigo.costs.perLead, null);
  assert.equal(funil.total.spend, 150);
  assert.equal(funil.total.visits, 130);
  assert.equal(funil.total.leads, 12); // lead contado uma única vez
  assert.equal(funil.total.costs.perLead, 12.5);
  // Sem base: conversão/custo viram null, nunca Infinity/NaN.
  const sm1 = funil.rows.find(r => r.code === 'SM1');
  assert.equal(sm1.conversions.visitToSimulation, null);
  assert.equal(sm1.costs.perLead, null);
});

test('CRM por código: só lead do site, período, corte do zerar e status atual', () => {
  const leads = [
    { origin: 'site-hapvida', codigoAnuncio: 'CALC1', abertura: '2026-12-14T10:00:00.000Z', status: 'Convertido' },
    { origin: 'site-hapvida', codigoAnuncio: 'CALC1', abertura: '2026-12-10T10:00:00.000Z', status: 'Novo' }, // antes do corte
    { fonteVenda: 'Site Hapvida', abertura: '14/12/2026', status: 'Em Negociação' }, // orgânico
    { origin: 'outro', codigoAnuncio: 'CALC1', abertura: '2026-12-14T10:00:00.000Z', status: 'Convertido' },
    { origin: 'site-hapvida', codigoAnuncio: 'SM1', abertura: '2026-11-01T10:00:00.000Z', status: 'Novo' }, // fora do período
  ];
  const counts = crmCountsByCode(leads, {
    since: '2026-12-01', until: '2026-12-15', resetAt: '2026-12-12T00:00:00.000Z',
  });
  assert.deepEqual(counts.CALC1, { leads: 1, proposals: 0, sales: 1 });
  assert.deepEqual(counts.organico, { leads: 1, proposals: 1, sales: 0 });
  assert.equal(counts.SM1, undefined);
});

const AD = (id, name, spend, impressions, clicks, conversations, thumb) => ({
  ad_id: id, ad_name: name, campaign_id: 'c1', campaign_name: 'CALC1 - site',
  spend: String(spend), impressions: String(impressions), clicks: String(clicks),
  actions: [{ action_type: 'onsite_conversion.messaging_conversation_started_7d', value: String(conversations) }],
  __account: { slot: 1, accountId: '111', accountName: 'Conta Hapvida' },
  __thumbnailUrl: thumb,
});

test('ranking de criativos: ordenações e sem conversa no fim do custo', () => {
  const ads = aggregateMetaAds([
    AD('1', 'Caro', 100, 1000, 50, 2, 'https://scontent.xx.fbcdn.net/a.jpg'),
    AD('2', 'Barato', 60, 2000, 120, 6, null),
    AD('3', 'Sem conversa', 200, 5000, 10, 0, 'javascript:alert(1)'),
  ]);
  assert.deepEqual(sortMetaAds(ads, 'costPerConversation').map(a => a.adName),
    ['Barato', 'Caro', 'Sem conversa']);
  assert.deepEqual(sortMetaAds(ads, 'conversations').map(a => a.adName),
    ['Barato', 'Caro', 'Sem conversa']);
  assert.deepEqual(sortMetaAds(ads, 'spend').map(a => a.adName),
    ['Sem conversa', 'Caro', 'Barato']);
  assert.deepEqual(sortMetaAds(ads, 'ctr').map(a => a.adName),
    ['Barato', 'Caro', 'Sem conversa']);
  const barato = ads.find(a => a.adName === 'Barato');
  assert.equal(barato.costPerConversation, 10);
  assert.equal(barato.thumbnailUrl, null); // degrada p/ placeholder
  assert.equal(ads.find(a => a.adName === 'Sem conversa').thumbnailUrl, null); // URL insegura fora
  assert.match(ads.find(a => a.adName === 'Caro').thumbnailUrl, /^https:/);
});

test('URLs de anúncios são somente leitura e sem token', () => {
  const insights = metaAdInsightsUrl('123456789', { since: '2026-12-01', until: '2026-12-15' });
  assert.match(insights, /act_123456789\/insights/);
  assert.match(insights, /level=ad/);
  assert.ok(!insights.includes('access_token'));
  const lista = metaAdsListUrl('123456789');
  assert.match(lista, /act_123456789\/ads/);
  assert.match(lista, /thumbnail_url/);
  assert.ok(!lista.includes('access_token'));
  assert.equal(safeThumbnailUrl('http://exemplo.com/a.jpg'), null);
  assert.equal(safeThumbnailUrl('não é url'), null);
});

test('tela: seletor de contas, alertas, funil, comparativo e ranking ligados', () => {
  const modulo = readFileSync(new URL('../modules/crm-site-hapvida.js', import.meta.url), 'utf8');
  const index = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const api = readFileSync(new URL('../api/site-admin.js', import.meta.url), 'utf8');
  assert.ok(modulo.includes('id="shMetaConta"'));
  assert.ok(modulo.includes('Todas as contas'));
  assert.ok(modulo.includes('siteHapvidaMetaContaMudou'));
  assert.ok(modulo.includes('Alertas automáticos'));
  assert.ok(modulo.includes('Funil completo: Meta → site → CRM'));
  assert.ok(modulo.includes('Comparativo: período atual x anterior'));
  assert.ok(modulo.includes('Ranking de criativos'));
  assert.ok(modulo.includes('saveMetaAlertThresholds'));
  // Editando limiares, a atualização automática não re-renderiza por cima.
  assert.ok(modulo.includes('silencioso && SH.editandoLimiares'));
  // Servidor: período anterior, ranking e funil sem expor token.
  assert.ok(api.includes('previousRange'));
  assert.ok(api.includes('buildFullFunnel'));
  assert.ok(api.includes('evaluateMetaAlerts'));
  assert.ok(!api.includes('access_token='));
});
