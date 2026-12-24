import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const css = fs.readFileSync(new URL('../styles.css', import.meta.url), 'utf8');

test('card Total de Leads encaixado na fileira dos leads sem contato', () => {
  const dash = html.slice(html.indexOf('id="dashboardTab"'), html.indexOf('id="crmPainelConectado"'));
  assert.match(dash, /id="dashTotalLeads"/);
  assert.match(dash, /id="dashTotalLeadsDetalhe"/);
  // Quarto card da fileira SLA, depois de >15/>7/>3 dias sem contato.
  const sla = dash.slice(dash.indexOf('Leads >15 dias sem contato'));
  assert.ok(sla.indexOf('Leads >3 dias sem contato') < sla.indexOf('Total de Leads'),
    'Total de Leads fecha a fileira dos leads sem contato');
  assert.ok(dash.indexOf('Total de Vendas') < dash.indexOf('Total de Leads'),
    'Total de Leads não é mais o primeiro card');
  // Fileira SLA com 4 cards iguais (col-md-3 col-sm-6), sem estourar a grade.
  const fileiraSla = dash.split('<div class="row g-3 mb-4">')[1];
  assert.equal((fileiraSla.match(/col-md-3 col-sm-6/g) || []).length, 4);
  for (const id of ['sla15', 'sla7', 'sla3', 'dashTotalLeads']) assert.ok(fileiraSla.includes(`id="${id}"`), id);
});

test('total soma todas as colunas sobre leads carregados, com filtro período/praça', () => {
  const upd = html.slice(html.indexOf('function updateDashboard()'), html.indexOf('function renderGestaoDashboard()'));
  assert.match(upd, /COLUNAS_LEADS\.reduce/);
  assert.match(upd, /_colunaLead\(l\.status\)/);
  assert.match(upd, /crmPeriodos\.contem\(janelaPeriodo,dataLead\(l\)\)/);
  assert.match(upd, /_leadPraca\(l/);
  for (const rotulo of ['Disp.', 'Atend.', 'Negoc.', 'Invál.', 'Conv.']) assert.ok(upd.includes(rotulo), rotulo);
});

test('colunas do pipeline mostram contagem no cabeçalho', () => {
  assert.match(html, /pipeline-column-header[^`]*class="count" title=/);
  assert.match(css, /\.pipeline-column-header \.count\{[^}]*min-width:30px/);
  assert.match(css, /\.dashboard-card\.bg-teal\{/);
});

test('_colunaLead cobre as 5 colunas e status legados', () => {
  const ini = html.indexOf('const COLUNAS_LEADS=');
  const fim = html.indexOf('async function moverLeadColuna');
  assert.ok(ini >= 0 && fim > ini);
  const ctx = {};
  vm.createContext(ctx);
  vm.runInContext(html.slice(ini, fim) + '\n;this.api={COLUNAS_LEADS,_colunaLead};', ctx);
  const { COLUNAS_LEADS, _colunaLead } = ctx.api;
  assert.equal(COLUNAS_LEADS.map(c => c.nome).join('|'),
    'Disponíveis|Em Atendimento|Em Negociação|Perfil Inválido|Convertido');
  const casos = { Novo: 'Disponíveis', 'Disponível': 'Disponíveis', 'Em Atendimento': 'Em Atendimento',
    'Proposta enviada': 'Em Negociação', 'Perfil Inválido': 'Perfil Inválido', Perdido: 'Perfil Inválido',
    Convertido: 'Convertido', Vendido: 'Convertido' };
  for (const [status, coluna] of Object.entries(casos)) assert.equal(_colunaLead(status), coluna, status);
  // Todo status cai em alguma coluna: a soma das colunas é o total de leads.
  const leads = Object.keys(casos).map(status => ({ status }));
  const soma = COLUNAS_LEADS.reduce((a, c) => a + leads.filter(l => _colunaLead(l.status) === c.nome).length, 0);
  assert.equal(soma, leads.length);
});
