import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  normalizeSiteFilter, eventMatchesSite, leadMatchesSite,
  aggregateAnalytics, funnelRowsFromRaw,
} from '../lib/site-config.js';
import { aggregateCities, aggregateHours, hotLeads } from '../lib/site-insights.js';
import { aggregateMetaInsights, aggregateMetaAds, crmCountsByCode, buildFullFunnel } from '../lib/meta-ads.js';
import { leadQualityByCode, firstResponseStats } from '../lib/meta-operations.js';

const ts = '2026-12-16T12:00:00.000Z';
const eventos = [
  { ts, date: '2026-12-16', type: 'pageview', code: 'organico', page: '/', city: 'São Paulo', uf: 'SP', sidHash: 'a', vidHash: 'a' },
  { ts, date: '2026-12-16', type: 'simulation', code: 'CALC1', page: '/calculadora.html', sidHash: 'a', vidHash: 'a' },
  { ts, date: '2026-12-16', type: 'pageview', code: 'organico', page: '/simule-em-1-minuto.html', city: 'Campinas', uf: 'SP', sidHash: 'b', vidHash: 'b' },
  { ts, date: '2026-12-16', type: 'simulation', code: 'LEAD1', page: '/simule-em-1-minuto.html', sidHash: 'b', vidHash: 'b' },
  { ts, date: '2026-12-16', type: 'whatsapp_click', code: 'LEAD1', page: '/simule-em-1-minuto.html', sidHash: 'b', vidHash: 'b' },
];
const janela = { fromTs: '2026-12-16T00:00:00.000Z', toTs: '2026-12-16T23:59:59.999Z' };

test('seletor de site valida valores e classifica página/código LEAD1', () => {
  assert.equal(normalizeSiteFilter(undefined), 'todos');
  assert.equal(normalizeSiteFilter('principal'), 'principal');
  assert.equal(normalizeSiteFilter('simule1min'), 'simule1min');
  assert.equal(normalizeSiteFilter('outro'), null);
  assert.equal(eventMatchesSite(eventos[2], 'simule1min'), true);
  assert.equal(eventMatchesSite(eventos[3], 'simule1min'), true);
  assert.equal(eventMatchesSite(eventos[0], 'principal'), true);
  assert.equal(eventMatchesSite(eventos[2], 'principal'), false);
  assert.equal(leadMatchesSite({ codigoAnuncio: 'LEAD1' }, 'simule1min'), true);
  assert.equal(leadMatchesSite({ codigoAnuncio: 'SITE1' }, 'simule1min'), true);
  assert.equal(leadMatchesSite({ codigoAnuncio: 'SITE1' }, 'principal'), false);
  assert.equal(eventMatchesSite({ code: 'SITE1', page: '/' }, 'principal'), true); // página manda, código não arrasta
  assert.equal(eventMatchesSite({ code: 'LEAD1', page: '/' }, 'simule1min'), false);
  assert.equal(eventMatchesSite({ code: 'SITE1' }, 'simule1min'), true);
  assert.equal(leadMatchesSite({ obs: 'Página: /simule-em-1-minuto.html' }, 'principal'), false);
  assert.equal(leadMatchesSite({ codigoAnuncio: 'SM1' }, 'principal'), true);
});

test('funil, analytics, cidades, horários e lead quente respeitam site/página', () => {
  const principal = funnelRowsFromRaw(eventos, { ...janela, site: 'principal' });
  const simule = funnelRowsFromRaw(eventos, { ...janela, site: 'simule1min' });
  assert.equal(principal.totals.pageview, 1);
  assert.equal(principal.totals.simulation, 1);
  assert.equal(simule.totals.pageview, 1);
  assert.equal(simule.totals.simulation, 1);
  assert.equal(simule.totals.whatsapp_click, 1);

  const analytics = aggregateAnalytics(eventos, {
    ...janela, prevFromTs: '2026-12-15T00:00:00.000Z', prevToTs: '2026-12-15T23:59:59.999Z',
    now: ts, site: 'simule1min',
  });
  assert.equal(analytics.pageViews, 1);
  assert.deepEqual(analytics.dimensions.pages.map(r => r.value), ['/simule-em-1-minuto.html']);
  assert.deepEqual(aggregateCities(eventos, { ...janela, site: 'principal' }).rows.map(r => r.city), ['São Paulo/SP']);
  assert.equal(aggregateHours(eventos, { ...janela, site: 'simule1min' }).bestHour.whatsapp_click, 1);
  assert.equal(hotLeads(eventos, { ...janela, site: 'simule1min' }).length, 1);
  assert.equal(hotLeads(eventos, { ...janela, site: 'principal' }).length, 0);
});

test('Meta, CRM, qualidade e primeira resposta separam principal de LEAD1', () => {
  const linhas = [
    { date_start: '2026-12-16', campaign_id: '1', campaign_name: 'Smart [SM1]', spend: '20', impressions: '100', clicks: '10', actions: [] },
    { date_start: '2026-12-16', campaign_id: '2', campaign_name: 'Leads [LEAD1]', spend: '30', impressions: '200', clicks: '20', actions: [] },
    { date_start: '2026-12-16', campaign_id: '3', campaign_name: 'Sem código', spend: '5', impressions: '50', clicks: '5', actions: [] },
  ];
  assert.equal(aggregateMetaInsights(linhas, { site: 'principal' }).totals.spend, 25);
  assert.equal(aggregateMetaInsights(linhas, { site: 'simule1min' }).totals.spend, 30);
  const anuncios = linhas.map((r, i) => ({ ...r, ad_id: String(i), ad_name: `Ad ${i}` }));
  assert.deepEqual(aggregateMetaAds(anuncios, { site: 'simule1min' }).map(a => a.code), ['LEAD1']);

  const leads = [
    { origin: 'site-hapvida', codigoAnuncio: 'SM1', abertura: ts, status: 'Novo' },
    { origin: 'site-hapvida', codigoAnuncio: 'LEAD1', abertura: ts, status: 'Proposta enviada',
      historicoStatus: [{ de: 'Novo', para: 'Proposta enviada', em: '2026-12-16T12:03:00.000Z' }] },
  ];
  const periodo = { since: '2026-12-16', until: '2026-12-16' };
  assert.deepEqual(Object.keys(crmCountsByCode(leads, { ...periodo, site: 'principal' })), ['SM1']);
  assert.deepEqual(Object.keys(crmCountsByCode(leads, { ...periodo, site: 'simule1min' })), ['LEAD1']);
  assert.deepEqual(leadQualityByCode(leads, { ...periodo, site: 'simule1min' }).map(r => r.code), ['LEAD1']);
  assert.equal(firstResponseStats(leads, { ...periodo, site: 'principal' }).total, 1);
  assert.equal(firstResponseStats(leads, { ...periodo, site: 'simule1min' }).medianMinutes, 3);

  const funil = buildFullFunnel({
    metaCodes: aggregateMetaInsights(linhas, { site: 'simule1min' }).codes,
    siteRows: funnelRowsFromRaw(eventos, { ...janela, site: 'simule1min' }).rows,
    crmByCode: crmCountsByCode(leads, { ...periodo, site: 'simule1min' }),
    site: 'simule1min',
  });
  assert.deepEqual(funil.rows.map(r => r.code), ['LEAD1', 'SITE1', 'organico']);
  assert.equal(funil.total.spend, 30);
  assert.equal(funil.total.leads, 1);
  // SITE1/orgânico não entram no TOTAL Meta: visita orgânica da página
  // Simule fica no total do site, separada do gasto LEAD1.
  assert.equal(funil.total.visits, 0);
  assert.equal(funil.siteOnlyTotal.visits, 1);
  assert.equal(funil.siteOnlyTotal.spend, 0);
});

test('tela tem seletor Site/Página e preserva filtro no auto-refresh', () => {
  const index = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const modulo = readFileSync(new URL('../modules/crm-site-hapvida.js', import.meta.url), 'utf8');
  assert.match(index, /id="shSiteFiltro"/);
  assert.match(index, /Todos os sites/);
  assert.match(index, /Site principal/);
  assert.match(index, /Simule em 1 minuto \(LEAD1\/SITE1\)/);
  assert.match(index, /value="LEAD1">LEAD1 — Simule em 1 minuto \(campanha\)/);
  assert.match(index, /value="SITE1">SITE1 — Simule em 1 minuto \(menu do site\)/);
  assert.match(modulo, /siteHapvidaSiteMudou/);
  assert.match(modulo, /site: site/);
  assert.match(modulo, /siteSelecionado\(\) !== site/);
});

test('evidência live: Todos soma Principal + Simule e zeramento anula taxa cruzada', () => {
  const linhas = [
    { date_start: '2026-12-16', campaign_id: 'p', campaign_name: 'Principal [SM1]', spend: '903.14', impressions: '1000', clicks: '10', actions: [] },
    { date_start: '2026-12-16', campaign_id: 's', campaign_name: 'Leads [LEAD1]', spend: '0.98', impressions: '93', clicks: '1', actions: [] },
  ];
  const todos = aggregateMetaInsights(linhas, { site: 'todos' }).totals.spend;
  const principal = aggregateMetaInsights(linhas, { site: 'principal' }).totals.spend;
  const simule = aggregateMetaInsights(linhas, { site: 'simule1min' }).totals.spend;
  assert.equal(principal, 903.14);
  assert.equal(simule, 0.98);
  assert.ok(Math.abs(todos - (principal + simule)) < 0.001);
  const funil = buildFullFunnel({
    metaCodes: [{ code: 'LEAD1', spend: 1.19, impressions: 100, clicks: 2, conversations: 0 }],
    siteRows: [{ code: 'LEAD1', pageview: 0, simulation: 0, whatsapp_click: 0 }],
    crmByCode: { LEAD1: { leads: 0, proposals: 0, sales: 0 } },
    site: 'simule1min', resetAt: '2026-12-16T12:25:42.000Z', startDate: null,
  });
  assert.equal(funil.ratesUnavailable, true);
  assert.equal(funil.total.costs.perVisit, null);
  assert.equal(funil.total.conversions.clickToVisit, null);
});
