import test from 'node:test';
import assert from 'node:assert/strict';
import {
  aggregateMetaInsights, conversationsFromActions, mapCampaignCode,
  metaConfigFromEnv, metaErrorMessage, metaInsightsUrl, normalizeInsightRow,
} from '../lib/meta-ads.js';

test('mapeia código pelo nome da campanha; sem código vira null', () => {
  assert.equal(mapCampaignCode('SM1 - vídeo Smart Up - Dez/2026'), 'SM1');
  assert.equal(mapCampaignCode('calc1 calculadora site'), 'CALC1');
  assert.equal(mapCampaignCode('[RMKT1] Remarketing'), 'RMKT1');
  assert.equal(mapCampaignCode('NT1_Natal'), 'NT1');
  assert.equal(mapCampaignCode('Campanha institucional'), null);
  assert.equal(mapCampaignCode('SM10 teste'), null); // não casa prefixo
  assert.equal(mapCampaignCode(''), null);
});

test('conversas usam só messaging_conversation_started_7d, sem somar variantes', () => {
  const actions = [
    { action_type: 'onsite_conversion.messaging_conversation_started_7d', value: '12' },
    { action_type: 'onsite_conversion.total_messaging_connection', value: '9' },
    { action_type: 'onsite_conversion.messaging_first_reply', value: '11' },
    { action_type: 'link_click', value: '40' },
  ];
  assert.equal(conversationsFromActions(actions), 12);
  assert.equal(conversationsFromActions([]), 0);
  assert.equal(conversationsFromActions(undefined), 0);
});

const ROW = (date, name, spend, impressions, clicks, conversations) => ({
  date_start: date, campaign_id: name, campaign_name: name,
  spend: String(spend), impressions: String(impressions), clicks: String(clicks),
  actions: [{ action_type: 'onsite_conversion.messaging_conversation_started_7d', value: String(conversations) }],
});

test('agrega por campanha, código e dia com CTR/CPC/CPM/custo por conversa', () => {
  const out = aggregateMetaInsights([
    ROW('2026-12-14', 'SM1 - vídeo', 100, 10000, 200, 10),
    ROW('2026-12-15', 'SM1 - vídeo', 50, 5000, 50, 5),
    ROW('2026-12-15', 'Institucional', 30, 3000, 30, 0),
  ]);
  assert.equal(out.totals.spend, 180);
  assert.equal(out.totals.conversations, 15);
  assert.equal(out.totals.costPerConversation, 12);
  const sm1 = out.campaigns.find(c => c.code === 'SM1');
  assert.equal(sm1.spend, 150);
  assert.equal(sm1.ctr, 250 / 15000 * 100);
  assert.equal(sm1.cpc, 150 / 250);
  assert.equal(sm1.cpm, 10);
  const semCodigo = out.codes.find(c => c.code === null);
  assert.equal(semCodigo.spend, 30);
  assert.equal(semCodigo.costPerConversation, null);
  assert.deepEqual(out.series.map(s => [s.date, s.spend, s.conversations]),
    [['2026-12-14', 100, 10], ['2026-12-15', 80, 5]]);
  assert.deepEqual(aggregateMetaInsights([]).campaigns, []);
});

test('linha normalizada não inventa métrica sem base', () => {
  const r = normalizeInsightRow(ROW('2026-12-15', 'X', 0, 0, 0, 0));
  assert.equal(r.ctr, null); assert.equal(r.cpc, null);
  assert.equal(r.cpm, null); assert.equal(r.costPerConversation, null);
});

test('sem token/conta = não configurado, listando só os nomes das variáveis', () => {
  assert.deepEqual(metaConfigFromEnv({}).missing, ['META_ADS_ACCESS_TOKEN', 'META_AD_ACCOUNT_ID']);
  assert.equal(metaConfigFromEnv({}).configured, false);
  const ok = metaConfigFromEnv({ META_ADS_ACCESS_TOKEN: 'segredo', META_AD_ACCOUNT_ID: 'act_123456789' });
  assert.equal(ok.configured, true);
  assert.equal(ok.accountId, '123456789');
  assert.equal(metaConfigFromEnv({ META_ADS_ACCESS_TOKEN: 'x', META_AD_ACCOUNT_ID: 'abc' }).configured, false);
});

test('erro da Meta vira mensagem amigável sem detalhe técnico', () => {
  assert.match(metaErrorMessage({ code: 190 }), /expirou/);
  assert.match(metaErrorMessage({ code: 200 }), /ads_read/);
  assert.match(metaErrorMessage({ code: 17 }), /limitou/);
  assert.match(metaErrorMessage({ code: 100 }), /META_AD_ACCOUNT_ID/);
  assert.ok(!metaErrorMessage({ code: 999, message: 'raw' }).includes('raw'));
});

test('URL de insights é somente leitura e não carrega token', () => {
  const url = metaInsightsUrl('123456789', { since: '2026-12-01', until: '2026-12-15' });
  assert.match(url, /act_123456789\/insights/);
  assert.match(url, /level=campaign/);
  assert.ok(!url.includes('access_token'));
});
