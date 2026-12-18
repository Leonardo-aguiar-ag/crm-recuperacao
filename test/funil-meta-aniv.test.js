import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
require('../modules/crm-funil-meta-aniv.js');
const api = globalThis.crmFunilMetaAniv;
const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const mod = fs.readFileSync(new URL('../modules/crm-funil-meta-aniv.js', import.meta.url), 'utf8');

test('funil lead proposta implantacao pagamento com conversao', () => {
  const hoje = new Date(2026, 11, 15);
  const leads = [{ abertura: '2026-12-02' }, { abertura: '2026-12-03' }, { abertura: '2026-11-20' }];
  const clients = [
    { data: '2026-12-04', status: 'Em Análise' },
    { data: '2026-12-05', status: 'Implantado', dataPagamento: '2026-12-06' },
    { data: '2026-12-06', status: 'Implantado', pagamentos: [{ status: 'Pendente' }] },
    { data: '2026-12-07', status: 'Desistiu' }
  ];
  const f = api.funilVendas(leads, clients, 'mes', hoje);
  assert.deepEqual(f.etapas.map(e => e.valor), [2, 3, 2, 1]);
  assert.equal(f.etapas[2].conversaoAnterior, 66.7);
  assert.equal(f.etapas[3].conversaoTotal, 50);
  const f30 = api.funilVendas(leads, clients, '30', hoje);
  assert.equal(f30.etapas[0].valor, 3);
});

test('meta do mes comissao editavel padrao zero e falta', () => {
  const hoje = new Date(2026, 11, 15);
  const clients = [
    { data: '2026-12-02', status: 'Implantado', valorComDescontoNum: 1000 },
    { data: '2026-12-03', status: 'Em Análise', valorComDescontoNum: 500 },
    { data: '2026-11-03', status: 'Implantado', valorComDescontoNum: 999 }
  ];
  const sem = api.metaMes(clients, {}, hoje);
  assert.equal(sem.vendas, 2); assert.equal(sem.valor, 1500);
  assert.equal(sem.comissaoPct, 0); assert.equal(sem.comissaoEstimada, 0);
  const m = api.metaMes(clients, { metaVendas: 5, metaValor: 3000, comissaoPct: 10 }, hoje);
  assert.equal(m.comissaoEstimada, 150); assert.equal(m.faltaVendas, 3);
  assert.equal(m.faltaValor, 1500); assert.equal(m.progressoVendas, 40);
});

test('aniversarios hoje e 30 dias com mensagem wa editavel', () => {
  const hoje = new Date(2026, 11, 15);
  const lista = api.proximosAniversarios([
    { nomeTitular: 'Ana Silva', telefoneTitular: '(11) 99999-0000', dataNascimento: '1990-12-15' },
    { nome: 'Bruno', telefone: '11988880000', dataNascimento: '1985-01-10' },
    { nome: 'Carla', dataNascimento: '1992-06-01' },
    { nome: 'Sem Data' }
  ], hoje);
  assert.deepEqual(lista.map(a => a.nome), ['Ana Silva', 'Bruno']);
  assert.equal(lista[0].emDias, 0); assert.equal(lista[0].idade, 36);
  assert.ok(api.mensagemAniversario('Ana Silva').includes('Ana'));
  assert.ok(api.waLink('(11) 99999-0000', 'Parabéns!').startsWith('painel-multisessao://conversa?phone=5511999990000&text='));
});

test('tela ligada sem polling nem leitura extra', () => {
  for (const t of ['id="funilVendasDashboard"', 'id="funilPeriodo"', 'id="aniversariosDashboard"', 'id="cDataNascimento"', 'dataNascimento:document', "cDataNascimento:'dataNascimento'", 'id="anComissaoPct"', 'comissaoPct:cp', 'crm-funil-meta-aniv.js']) assert.ok(html.includes(t), t);
  assert.ok(!mod.includes('setInterval'));
  assert.ok(!mod.includes("collection('clients')"));
  assert.ok(html.includes('window.clients=clients'));
});
