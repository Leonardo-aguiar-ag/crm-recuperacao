import test from 'node:test';
import assert from 'node:assert/strict';
import { aggregateCities, aggregateHours, fortalezaHour, hotLeads, buildCodeInsights } from '../lib/site-insights.js';
import { validateEvent } from '../lib/site-config.js';

const docs = [
  { ts: '2026-12-16T13:10:00.000Z', type: 'pageview', code: 'CALC1', city: 'Campinas', uf: 'SP', sidHash: 'a' },
  { ts: '2026-12-16T13:12:00.000Z', type: 'simulation', code: 'CALC1', city: 'Campinas', uf: 'SP', sidHash: 'a' },
  { ts: '2026-12-16T13:15:00.000Z', type: 'whatsapp_click', code: 'CALC1', city: 'Campinas', uf: 'SP', sidHash: 'a' },
  { ts: '2026-12-16T14:00:00.000Z', type: 'pageview', code: 'SM1', sidHash: 'b' },
];
const win = { fromTs: '2026-12-16T00:00:00.000Z', toTs: '2026-12-16T23:59:59.999Z' };

test('cidades: só cidade informada, sem inventar histórico', () => {
  const r = aggregateCities(docs, win);
  assert.equal(r.rows[0].city, 'Campinas/SP');
  assert.equal(r.rows[0].whatsapp_click, 1);
  assert.equal(r.withoutCity, 1);
});

test('horário Fortaleza UTC-3 e melhor hora', () => {
  assert.equal(fortalezaHour('2026-12-16T13:15:00.000Z'), 10);
  const r = aggregateHours(docs, win);
  assert.equal(r.bestHour.hour, 10);
  assert.equal(r.timezone, 'America/Fortaleza');
});

test('lead quente: simulou + clicou mesma sessão, sem PII', () => {
  const r = hotLeads(docs, win);
  assert.equal(r.length, 1);
  assert.equal(r[0].code, 'CALC1');
  assert.equal(r[0].city, 'Campinas/SP');
  assert.equal('nome' in r[0], false);
});

test('insights CALC1 sem conversa e SM1 custo', () => {
  const cur = [
    { code: 'CALC1', spend: 41.21, clicks: 224, visits: 100, conversations: 0, costs: { perConversation: null } },
    { code: 'SM1', spend: 213.97, clicks: 90, visits: 0, conversations: 15, costs: { perConversation: 14.26 } },
  ];
  const prev = [
    { code: 'CALC1', spend: 10, clicks: 50, visits: 20, conversations: 0, costs: { perConversation: null } },
    { code: 'SM1', spend: 200, clicks: 80, visits: 0, conversations: 10, costs: { perConversation: 20 } },
  ];
  const r = buildCodeInsights(cur, prev);
  assert.ok(r.some(i => i.text.includes('CALC1 gastou')));
  assert.ok(r.some(i => i.text.includes('SM1: conversas subiram 50%')));
  assert.ok(r.some(i => i.text.includes('custo por conversa melhorou')));
});

test('validateEvent aceita cidade/UF e rejeita PII disfarçada', () => {
  const base = { type: 'simulation', code: 'CALC1', page: '/planos.html' };
  assert.equal(validateEvent({ ...base, city: 'Campinas', uf: 'sp' }).uf, 'SP');
  assert.equal(validateEvent({ ...base, city: 'a@b.com' }).error, 'invalid_event_city');
  assert.equal(validateEvent({ ...base, uf: 'SPX' }).error, 'invalid_event_uf');
});
