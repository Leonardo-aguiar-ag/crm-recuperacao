import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  costGoalStatus, budgetSuggestions, leadQualityByCode, firstResponseStats,
} from '../lib/meta-operations.js';
import {
  diaAnteriorFortaleza, whatsappDailySummaryMessage,
} from '../lib/meta-alerts-whatsapp.js';
import { createMetaDailySummaryHandler } from '../api/meta-daily-summary.js';

test('meta custo/conversa: verde dentro, vermelho acima/sem conversa', () => {
  assert.equal(costGoalStatus(14.26, 20, 15).status, 'dentro');
  assert.equal(costGoalStatus(26.98, 20, 8).status, 'acima');
  assert.equal(costGoalStatus(null, 20, 0).status, 'sem-conversa');
  assert.equal(costGoalStatus(10, 0, 3).status, 'sem-meta');
});

test('sugestão de verba: CALC1 sem conversa -> SM1, só sugestão', () => {
  const [sugestao] = budgetSuggestions({
    codes: [
      { code: 'SM1', spend: 213.97, clicks: 90, conversations: 15, costPerConversation: 14.26 },
      { code: 'CALC1', spend: 41.21, clicks: 224, conversations: 0, costPerConversation: null },
    ],
    thresholds: { costPerConversationMax: 20, campaignSpendNoConversation: 20 },
    days: 30,
  });
  assert.equal(sugestao.type, 'mover-verba');
  assert.equal(sugestao.from.code, 'CALC1');
  assert.equal(sugestao.to.code, 'SM1');
  assert.ok(sugestao.amountPerDay > 0 && sugestao.amountPerDay <= 10);
  assert.match(sugestao.suggestion, /sem escrita na Meta/);
  assert.match(sugestao.title, /CALC1.*SM1/);
});

test('sugestão de verba: sem comparação segura não inventa', () => {
  assert.deepEqual(budgetSuggestions({
    codes: [{ code: 'SM1', spend: 10, clicks: 5, conversations: 0, costPerConversation: null }],
    thresholds: { costPerConversationMax: 20, campaignSpendNoConversation: 20 }, days: 30,
  }), []);
});

const lead = (over = {}) => ({
  origin: 'site-hapvida', codigoAnuncio: 'SM1',
  abertura: '2026-12-14T10:00:00.000Z', ultimoContato: '2026-12-14T10:00:00.000Z',
  status: 'Novo',
  historicoStatus: [{ de: null, para: 'Novo', em: '2026-12-14T10:00:00.000Z', por: 'site-hapvida' }],
  ...over,
});

test('qualidade por código: triagem/proposta/implantado/sumiu sem inferir silêncio', () => {
  const rows = leadQualityByCode([
    lead(),
    lead({
      status: 'Implantado',
      historicoStatus: [
        { de: null, para: 'Novo', em: '2026-12-14T10:00:00.000Z' },
        { de: 'Novo', para: 'Em Atendimento', em: '2026-12-14T10:03:00.000Z' },
        { de: 'Em Atendimento', para: 'Proposta enviada', em: '2026-12-14T11:00:00.000Z' },
        { de: 'Proposta enviada', para: 'Implantado', em: '2026-12-15T10:00:00.000Z' },
      ],
    }),
    lead({ codigoAnuncio: 'CALC1', status: 'Perdido', motivoPerda: 'sem retorno' }),
    lead({ origin: 'outro', status: 'Implantado' }),
  ], { since: '2026-12-01', until: '2026-12-16' });
  const sm1 = rows.find(r => r.code === 'SM1');
  assert.deepEqual(
    [sm1.leads, sm1.triagem, sm1.proposta, sm1.implantado, sm1.sumiuPerdido, sm1.aguardandoTriagem],
    [2, 1, 1, 1, 0, 1]);
  const calc1 = rows.find(r => r.code === 'CALC1');
  assert.equal(calc1.sumiuPerdido, 1);
});

test('primeira resposta: mediana/amostra e limitação WhatsApp rotulada', () => {
  const stats = firstResponseStats([
    lead({ historicoStatus: [
      { de: null, para: 'Novo', em: '2026-12-14T10:00:00.000Z' },
      { de: 'Novo', para: 'Em Atendimento', em: '2026-12-14T10:04:00.000Z' },
    ] }),
    lead({ abertura: '2026-12-14T12:00:00.000Z', ultimoContato: '2026-12-14T12:40:00.000Z' }),
    lead({ abertura: '2026-12-14T13:00:00.000Z', ultimoContato: '2026-12-14T13:00:00.000Z' }),
  ], { since: '2026-12-01', until: '2026-12-16' });
  assert.equal(stats.total, 3);
  assert.equal(stats.measured, 2);
  assert.equal(stats.medianMinutes, 22);
  assert.equal(stats.within5MinutesPct, 50);
  assert.equal(stats.withoutRecord, 1);
  assert.match(stats.limitation, /não o horário real.*WhatsApp/);
});

test('resumo diário: ontem Fortaleza e mensagem pronta', () => {
  assert.equal(diaAnteriorFortaleza(new Date('2026-12-16T12:00:00Z')), '2026-12-15');
  const msg = whatsappDailySummaryMessage({
    date: '2026-12-15',
    totals: { spend: 48.27, conversations: 3, costPerConversation: 16.09, clicks: 40, ctr: 1.8 },
    bestCampaign: { campaignName: 'SM1', conversations: 3, costPerConversation: 16.09 },
    alerts: [], budgetSuggestions: [], goal: 20, goalStatus: 'dentro da meta',
    crm: { leads: 2, proposals: 1, sales: 0 },
  });
  assert.match(msg, /Resumo Meta de ontem \(15\/12\/2026\)/);
  assert.match(msg, /Gasto: R\$ 48,27/);
  assert.match(msg, /Melhor campanha: SM1/);
  assert.match(msg, /Alertas: nenhum/);
});

function fakeRes() {
  return {
    statusCode: null, body: null, headers: {},
    setHeader(k, v) { this.headers[k] = v; return this; },
    status(code) { this.statusCode = code; return this; },
    send(text) { this.body = JSON.parse(text); return this; },
  };
}
function fakeDb(docs = {}, collections = {}) {
  const store = new Map(Object.entries(docs));
  return {
    store,
    async getDoc(path) { return store.has(path) ? structuredClone(store.get(path)) : null; },
    async setDoc(path, data) { store.set(path, structuredClone(data)); },
    async query(collection, { where = null, limit = 300 } = {}) {
      let rows = (collections[collection] || []).map(r => ({ id: r.id, data: { ...r } }));
      for (const r of rows) delete r.data.id;
      if (where) rows = rows.filter(r => r.data[where.field] === where.value);
      return rows.slice(0, limit);
    },
  };
}

test('endpoint resumo diário: segredo, preview sem dedupe, depois dedupe', async () => {
  const db = fakeDb(
    { 'site_meta/meta_alerts': { thresholds: { costPerConversationMax: 20 } } },
    { leads: [{ id: 'l1', userId: 'dono1', origin: 'site-hapvida', codigoAnuncio: 'SM1', abertura: '2026-12-15T10:00:00.000Z', status: 'Proposta enviada' }] },
  );
  const fetchImpl = async url => {
    const u = String(url);
    if (u.includes('fields=name')) return { ok: true, json: async () => ({ name: 'Conta Hapvida' }) };
    const anterior = decodeURIComponent(u).includes('2026-12-14');
    return {
      ok: true,
      json: async () => ({
        data: [{
          date_start: anterior ? '2026-12-14' : '2026-12-15',
          campaign_id: '1', campaign_name: '[SM1] Smart Up',
          spend: anterior ? '30' : '42', impressions: '1000', clicks: '50',
          actions: [{ action_type: 'onsite_conversion.messaging_conversation_started_7d', value: '3' }],
        }],
      }),
    };
  };
  const handler = createMetaDailySummaryHandler({
    env: {
      CRM_ALERTS_SECRET: 'segredo-resumo-diario-com-mais-de-32-caracteres',
      CRM_LEAD_OWNER_UID: 'dono1',
      META_ADS_ACCESS_TOKEN: 'token-fake', META_AD_ACCOUNT_ID: '123456789',
    },
    createDb: () => db, fetchImpl,
    requireUser: async () => { throw Object.assign(new Error('x'), { statusCode: 401 }); },
    now: () => new Date('2026-12-16T12:00:00Z'),
  });
  const req = (over = {}) => ({ method: 'GET', headers: {}, query: {}, ...over });

  let res = fakeRes(); await handler(req(), res);
  assert.equal(res.statusCode, 401);

  const auth = { headers: { 'x-crm-secret': 'segredo-resumo-diario-com-mais-de-32-caracteres' } };
  res = fakeRes(); await handler(req({ ...auth, query: { mode: 'preview' } }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.date, '2026-12-15');
  assert.match(res.body.message, /Resumo Meta de ontem/);
  assert.equal(db.store.has('site_meta/meta_daily_summary_whatsapp'), false);
  assert.ok(!JSON.stringify(res.body).includes('token-fake'));

  res = fakeRes(); await handler(req(auth), res);
  assert.equal(res.body.suppressed, false);
  assert.ok(res.body.message);

  res = fakeRes(); await handler(req(auth), res);
  assert.equal(res.body.suppressed, true);
  assert.equal(res.body.message, null);
});

test('tela/API: opções 1,3,4,5,6,7 ligadas e sem escrita Meta', () => {
  const modulo = readFileSync(new URL('../modules/crm-site-hapvida.js', import.meta.url), 'utf8');
  const api = readFileSync(new URL('../api/site-admin.js', import.meta.url), 'utf8');
  const resumo = readFileSync(new URL('../api/meta-daily-summary.js', import.meta.url), 'utf8');
  for (const texto of [
    'Alertas automáticos', 'Meta custo/conversa', 'dentro da meta', 'acima da meta',
    'Sugestão automática de verba', 'Qualidade do lead Meta por campanha/código',
    'Tempo de primeira resposta', 'Resumo diário no WhatsApp',
    'siteHapvidaMetaResumoDiarioPrevia',
  ]) assert.ok(modulo.includes(texto), texto);
  for (const texto of ['budgetSuggestions', 'leadQualityByCode', 'firstResponseStats', 'dailySummary']) {
    assert.ok(api.includes(texto), texto);
  }
  assert.ok(!resumo.includes("method: 'POST'"));
  assert.ok(!resumo.includes('access_token='));
});
