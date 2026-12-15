import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const src = readFileSync(new URL('../modules/crm-calc-cal-docs.js', import.meta.url), 'utf8');
const sandbox = { console };
sandbox.globalThis = sandbox;
vm.runInNewContext(src, sandbox);
const M = sandbox.crmCalcCalDocs;
const index = readFileSync(new URL('../index.html', import.meta.url), 'utf8');

const prices = {
  'pf.sp.smart-up.enfermaria.total.39-43': 358.98,
  'pf.sp.smart-up.enfermaria.parcial.39-43': 453.60,
  'pj.sp.2-29.smart-up.enfermaria.total.39-43': 251.06,
  'pj.sp.2-29.smart-up.enfermaria.parcial.39-43': 334.75,
  'pj.sp.2-29.smart-up.enfermaria.total.00-18': 117.77,
  'pj.sp.2-29.smart-up.enfermaria.parcial.00-18': 157.02
};

test('faixa etaria e chave pf/pj', () => {
  assert.equal(M.faixaEtaria(8), '00-18');
  assert.equal(M.faixaEtaria(40), '39-43');
  assert.equal(M.faixaEtaria(70), '59+');
  assert.equal(M.chavePreco('pf', 'sp', 1, 'smart-up', 'enfermaria', 'total', '39-43'),
    'pf.sp.smart-up.enfermaria.total.39-43');
  assert.equal(M.chavePreco('pj', 'sp', 2, 'smart-up', 'enfermaria', 'total', '39-43'),
    'pj.sp.2-29.smart-up.enfermaria.total.39-43');
});

test('simulacao PF sem 75 e PJ com 75 na primeira', () => {
  const pf = M.simular(prices, { modalidade: 'pf', regiao: 'sp', plano: 'smart-up', acomodacao: 'enfermaria', idades: [40] });
  assert.equal(pf.mensalTotal, 358.98);
  assert.equal(pf.desconto75, false);
  assert.equal(pf.primeiraTotal, 358.98);
  const pj = M.simular(prices, { modalidade: 'pj', regiao: 'sp', plano: 'smart-up', acomodacao: 'enfermaria', idades: [40, 8] });
  assert.equal(pj.mensalTotal, 368.83);
  assert.equal(pj.desconto75, true);
  assert.equal(pj.primeiraTotal, 92.21);
  assert.match(M.textoSimulacao(pj, 'Smart Up'), /75% OFF/);
  assert.match(M.simular(prices, { modalidade: 'pf', regiao: 'rj', plano: 'x', acomodacao: 'enfermaria', idades: [40] }).erro, /Sem preço/);
});

test('valores pt-BR com milhar no texto da simulacao', () => {
  const s = { plano: 'Smart Up', modalidade: 'mei', regiao: 'sp', acomodacao: 'enfermaria',
    linhas: [{ idade: 50, total: 372.30, parcial: 496.38 }],
    mensalTotal: 1883.73, mensalParcial: 2511.54, desconto75: true, primeiraTotal: 470.93, primeiraParcial: 627.89 };
  const t = M.textoSimulacao(s, 'Smart Up');
  assert.match(t, /R\$ 1\.883,73/);
  assert.match(t, /R\$ 2\.511,54/);
  assert.match(t, /R\$ 470,93/);
  assert.doesNotMatch(t, /1883,73|2511,54/);
});

test('calendario boletos status total e proximos 7', () => {
  const hoje = new Date(2026, 11, 15);
  const clients = [
    { id: '1', nomeTitular: 'A', boletoVencimento: '2026-12-17', boletoValor: 100, dataVigencia: '2026-12-17' },
    { id: '2', nomeTitular: 'B', boletoVencimento: '2026-12-10', boletoValor: 200 },
    { id: '3', nomeTitular: 'C', boletoVencimento: '2026-12-20', boletoValor: 300, dataPagamento: '2026-12-01' },
    { id: '4', nomeTitular: 'D', boletoVencimento: '2027-01-05', boletoValor: 400 }
  ];
  const r = M.eventosBoletos(clients, 2026, 11, hoje);
  assert.equal(r.eventos.length, 3);
  assert.equal(r.totalMes, 600);
  assert.equal(r.totalPago, 300);
  assert.equal(r.eventos.map(e => e.status).join(','), 'atrasado,pendente,pago');
  assert.equal(r.proximos7.length, 1);
});

test('checklist documentos por tipo', () => {
  const c = M.checklistDocs([{ tipo: 'RG/CNH' }, { tipo: 'Boleto' }, {}]);
  assert.equal(c.find(d => d.tipo === 'RG/CNH').presente, true);
  assert.equal(c.find(d => d.tipo === 'CPF').presente, false);
  assert.equal(c.length, 7);
});

test('index tem calculadora boletos e anexos por tipo sem polling novo', () => {
  assert.match(index, /id="calculadoraTab"/);
  assert.match(index, /id="boletosTab"/);
  assert.match(index, /id="anexoTipo"/);
  assert.match(index, /id="anexoFiltroTipo"/);
  assert.match(index, /crm-calc-cal-docs\.js/);
  assert.doesNotMatch(src, /setInterval/);
});

test('calculadora redesenhada: hero, cards, precos em destaque e mobile', () => {
  const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
  assert.match(index, /class="calc-hero"/);
  assert.match(index, /class="calc-grid"/);
  assert.match(index, /calc-btn-simular/);
  assert.match(src, /calc-preco-total/);
  assert.match(src, /calc-preco-parcial/);
  assert.match(src, /calc-primeira/);
  assert.match(src, /crmCalcCopiar/);
  assert.match(src, /crmCalcSalvar/);
  assert.match(css, /\.calc-grid\{display:grid/);
  assert.match(css, /\.calc-precos\{grid-template-columns:1fr\}/);
  assert.match(css, /body\.dark-mode \.calc-preco-parcial/);
});

test('proposta estilo NotreOne com cliente, milhar pt-BR e carencias rotuladas', () => {
  const prices = {
    'mei.sp.2-29.smart-up.enfermaria.total.49-53': 372.30,
    'mei.sp.2-29.smart-up.enfermaria.parcial.49-53': 496.38,
    'mei.sp.2-29.smart-up.enfermaria.total.59+': 697.58,
    'mei.sp.2-29.smart-up.enfermaria.parcial.59+': 930.07
  };
  const s = M.simular(prices, { modalidade: 'mei', regiao: 'sp', plano: 'smart-up', acomodacao: 'enfermaria', idades: [50, 60, 70] });
  const cliente = { nome: 'Maria <Silva>', cidade: 'Guarulhos/SP', telefone: '(11) 99999-0000' };
  const texto = M.textoProposta(s, cliente, 'Smart Up', '14/12/2026');
  assert.match(texto, /Cliente: Maria <Silva>/);
  assert.match(texto, /Guarulhos\/SP/);
  assert.match(texto, /R\$ 1\.767,46/);
  assert.match(texto, /75% OFF/);
  assert.match(texto, /Carências padrão empresarial 2\+ vidas/);
  assert.match(texto, /\(11\) 93415-2666/);
  const html = M.htmlProposta(s, cliente, 'Smart Up', '14/12/2026', '15/12/2026');
  assert.match(html, /prop-folha/);
  assert.match(html, /Maria &lt;Silva&gt;/);
  assert.doesNotMatch(html, /Maria <Silva>/);
  assert.match(html, /Beneficiário 1/);
  assert.match(html, /1ª mensalidade com 75% OFF/);
  assert.match(html, /crmCalcImprimir/);
  assert.match(index, /id="calcClienteNome"/);
  assert.match(index, /id="calcClienteCidade"/);
  assert.match(index, /id="calcClienteTelefone"/);
  assert.match(index, /id="calcPropostaArea"/);
  assert.match(src, /Gerar proposta\/print/);
});

test('acomodacao: enfermaria antes de apartamento, aviso so-enfermaria e preservacao', () => {
  assert.deepEqual([...M.ordenarAcomodacoes(['apartamento', 'enfermaria'])], ['enfermaria', 'apartamento']);
  assert.deepEqual([...M.ordenarAcomodacoes(['ambulatorial', 'apartamento', 'enfermaria'])],
    ['enfermaria', 'apartamento', 'ambulatorial']);
  const precos = {
    'mei.sp.1-vida.nosso-medico.enfermaria.total.39-43': 200,
    'mei.sp.1-vida.smart-up.enfermaria.total.39-43': 210,
    'mei.sp.1-vida.smart-up.apartamento.total.39-43': 280,
    'pf.sp.smart-up.enfermaria.total.39-43': 358.98
  };
  const mei = M.planosDisponiveis(precos, 'mei', 'sp');
  assert.equal(M.avisoAcomodacao(mei, 'smart-up'), '');
  assert.match(M.avisoAcomodacao(mei, 'nosso-medico'), /só tem enfermaria.*Smart empresariais/);
  const pf = M.planosDisponiveis(precos, 'pf', 'sp');
  assert.match(M.avisoAcomodacao(pf, 'smart-up'), /só tem enfermaria.*não há apartamento/);
  // UI: preserva acomodacao escolhida ao trocar de plano e mostra o aviso
  assert.match(src, /var anterior = sel\.value/);
  assert.match(src, /acoms\.indexOf\(anterior\) !== -1\) sel\.value = anterior/);
  assert.match(src, /calcAcomodacaoAviso/);
  assert.match(index, /id="calcAcomodacaoAviso"/);
});
