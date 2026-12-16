import test from 'node:test';
import assert from 'node:assert/strict';
import { aggregateCities, aggregateHours, fortalezaHour, hotLeads, buildCodeInsights, aggregateExtraMetrics } from '../lib/site-insights.js';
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

test('métricas extras: cookies agregado sem id, formulário, tempo, retorno, botões e lead',()=>{
 const docs=[
  {ts:'2026-12-16T12:00:00Z',type:'cookie_view',code:'LEAD1',page:'/simule-em-1-minuto.html'},
  {ts:'2026-12-16T12:01:00Z',type:'cookie_accept',code:'LEAD1',page:'/simule-em-1-minuto.html'},
  {ts:'2026-12-16T12:02:00Z',type:'pageview',code:'LEAD1',page:'/simule-em-1-minuto.html',vidHash:'a',returning:true},
  {ts:'2026-12-16T12:03:00Z',type:'form_start',code:'LEAD1',page:'/simule-em-1-minuto.html'},
  {ts:'2026-12-16T12:04:00Z',type:'form_submit',code:'LEAD1',page:'/simule-em-1-minuto.html',city:'Campinas',uf:'SP',elapsedSec:120},
  {ts:'2026-12-16T12:05:00Z',type:'button_click',code:'LEAD1',page:'/simule-em-1-minuto.html',button:'whatsapp'}];
 const r=aggregateExtraMetrics(docs,{fromTs:'2026-12-16T00:00:00Z',toTs:'2026-12-16T23:59:59Z'});
 assert.equal(r.cookie.acceptRate,100); assert.equal(r.form.submitRate,100);
 assert.equal(r.timeToLead.medianSec,120); assert.equal(r.returning.rate,100);
 assert.equal(r.buttons[0].value,'whatsapp'); assert.equal(r.leadCities[0].value,'Campinas/SP');
 const ev=validateEvent({type:'cookie_view',code:'LEAD1',page:'/',vid:'123e4567-e89b-12d3-a456-426614174000',city:'X'});
 assert.equal(ev.vid,null); assert.equal(ev.city,null);
});

test('regressao: metricas extras dentro de renderInsightsSite e painel com timeout', async () => {
  const fs = await import('node:fs');
  const modulo = fs.readFileSync(new URL('../modules/crm-site-hapvida.js', import.meta.url), 'utf8');
  const inicio = modulo.indexOf('function renderInsightsSite');
  const extras = modulo.indexOf("var extrasEl=el('shMetricasExtras')");
  const analytics = modulo.indexOf('function nomePais');
  assert.ok(inicio >= 0 && extras > inicio && extras < analytics);
  assert.match(modulo, /AbortController/);
  assert.match(modulo, /25000/);
  const api = fs.readFileSync(new URL('../api/site-admin.js', import.meta.url), 'utf8');
  assert.match(api, /const corteCrm = null/);
  assert.match(api, /queryFromDateEfetiva/);
});
