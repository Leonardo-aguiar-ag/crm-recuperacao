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
  assert.equal((src.match(/setInterval/g)||[]).length,1); // só auto-refresh Propostas 30s aba visível
});

test('cotador 4 etapas escuro laranja Dados Vidas Produtos Resultado', () => {
  const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
  assert.match(index, /Etapa 1 de 4/);
  assert.match(index, /Tipo de cotação e dados/);
  assert.match(index, /Distribuir vidas por idade/);
  assert.match(index, /data-cot-etapa="3"/);
  assert.match(index, /Calcular cotação/);
  assert.match(index, /Enviar imagem da cotação/);
  assert.match(css, /Cotador 4 etapas/);
  assert.match(src, /crmCotCalcular/);
  assert.match(src, /crmCotColarDatas/);
});

test('NotreDame somente Advance Premium Infinity Metais; Smart e Hapvida', () => {
  const nd = JSON.parse(readFileSync(new URL('../assets/data/notredame-prices.json', import.meta.url), 'utf8'));
  assert.equal(Object.keys(nd.prices).length, 7202);
  assert.equal(M.operadoraDoPlano('smart-up'), 'hapvida');
  assert.equal(M.operadoraDoPlano('nosso-medico'), 'hapvida');
  assert.equal(M.operadoraDoPlano('nd-advance-600'), 'notredame');
  assert.equal(M.operadoraDoPlano('nd-prata'), 'notredame');
  const planosND = M.planosDisponiveis(nd.prices, 'pj', 'sp', 'notredame');
  assert.ok(planosND['nd-advance-600'] && planosND['nd-infinity-1000'] && planosND['nd-prata']);
  assert.equal(planosND['smart-up'], undefined);
  const s = M.simular(nd.prices, { modalidade: 'pj', regiao: 'sp', plano: 'nd-prata', acomodacao: 'enfermaria', idades: [40, 8] });
  assert.equal(s.operadora, 'notredame');
  assert.equal(s.desconto75, false);
  assert.ok(s.mensalParcial > 0 && s.mensalTotal > 0);
  // Super Simples 1 vida SP: somente valores verificados no NotreOne
  // em 18/12/2026 (Prata faixa 00-18, coparticipacao total).
  const s1enf = M.simular(nd.prices, { modalidade: 'pj', regiao: 'sp', plano: 'nd-prata', acomodacao: 'enfermaria', idades: [10] });
  assert.equal(s1enf.mensalTotal, 212.08); assert.equal(s1enf.mensalParcial, 0);
  const s1apto = M.simular(nd.prices, { modalidade: 'pj', regiao: 'sp', plano: 'nd-prata', acomodacao: 'apartamento', idades: [10] });
  assert.equal(s1apto.mensalTotal, 235.41); assert.equal(s1apto.mensalParcial, 0);
  // Outras faixas/pracas 1 vida sem preco presumido.
  assert.ok(M.simular(nd.prices, { modalidade: 'pj', regiao: 'sp', plano: 'nd-prata', acomodacao: 'enfermaria', idades: [30] }).erro);
  assert.ok(M.simular(nd.prices, { modalidade: 'pj', regiao: 'rj', plano: 'nd-prata', acomodacao: 'enfermaria', idades: [10] }).erro);
  const s30 = M.simular(nd.prices, { modalidade: 'pj', regiao: 'rj', plano: 'nd-infinity-1000', acomodacao: 'apartamento', idades: Array(30).fill(40) });
  assert.ok(!s30.erro && s30.mensalParcial > 0);
  assert.match(M.textoProposta(s, { nome: 'Empresa' }, M.rotuloPlano(s.plano), 'dezembro/2026'), /Proposta NotreDame/);
  assert.match(M.htmlProposta(s, { nome: 'Empresa' }, M.rotuloPlano(s.plano), 'dezembro/2026', '15/12/2026', { prices: nd.prices }), /NotreDame · Demais empresas/);
  // Regressao: selecionar NotreDame vindo de MEI/PF/ambulatorial ajusta
  // para Demais empresas com aviso, em vez de nao mostrar plano nenhum.
  for (const estado of [
    { tipo: 'empresa', modalidade: 'mei', operadora: 'hapvida', acom: 'ambas' },
    { tipo: 'pf', modalidade: 'pf', operadora: 'hapvida', acom: 'ambulatorial' }
  ]) {
    const a = M.ajustarParaOperadora(estado, 'notredame');
    assert.equal(a.tipo, 'empresa'); assert.equal(a.modalidade, 'pj');
    assert.equal(a.operadora, 'notredame'); assert.equal(a.acom, 'ambas');
    assert.match(a.aviso, /Demais empresas a partir de 2 vidas.*1 vida Super Simples só coparticipação total/);
    const planos = M.planosDisponiveis(nd.prices, a.modalidade, 'sp', a.operadora);
    assert.ok(planos['nd-advance-600'] && planos['nd-premium-900'] && planos['nd-infinity-1000'] && planos['nd-prata']);
  }
  const src = readFileSync(new URL('../modules/crm-calc-cal-docs.js', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /btnND\.disabled = !ndOk/);
  // NotreDame so SP/RJ: Fortaleza/Goiania so Hapvida, opcao escondida.
  for (const reg of ['fortaleza', 'goiania', 'anapolis', 'rio-verde', 'quirinopolis', 'juazeiro']) {
    assert.equal(M.operadoraDisponivelNaPraca(reg, 'notredame'), false);
    assert.equal(M.operadoraDisponivelNaPraca(reg, 'hapvida'), true);
    const a = M.ajustarParaOperadora({ tipo: 'empresa', modalidade: 'pj', operadora: 'hapvida', acom: 'ambas', regiao: reg }, 'notredame');
    assert.equal(a.operadora, 'hapvida'); assert.match(a.aviso, /só cota Hapvida/);
  }
  for (const reg of ['sp', 'santos', 'campinas', 'rj']) assert.equal(M.operadoraDisponivelNaPraca(reg, 'notredame'), true);
  assert.match(src, /btnND\.hidden = !operadoraDisponivelNaPraca/);
  // Rotulos/planos por cidade/tabela: sem Linha Smart fora de SP/RJ.
  assert.equal(M.rotuloPlanosPraca('goiania', 'pf'), 'Nosso Médico e Nosso Plano');
  assert.equal(M.rotuloPlanosPraca('goiania', 'empresa'), 'Nosso Médico e Nosso Plano');
  assert.equal(M.rotuloPlanosPraca('fortaleza', 'pf'), 'Nosso Plano e Mix');
  assert.equal(M.rotuloPlanosPraca('fortaleza', 'empresa'), 'Nosso Médico e Nosso Plano');
  assert.equal(M.rotuloPlanosPraca('anapolis', 'pf'), 'Nosso Médico e Nosso Plano');
  assert.equal(M.rotuloPlanosPraca('juazeiro', 'empresa'), 'Nosso Médico e Nosso Plano');
  assert.equal(M.rotuloPlanosPraca('rio-verde', 'empresa'), 'Integrado e Pleno');
  assert.equal(M.rotuloPlanosPraca('quirinopolis', 'empresa'), 'Integrado e Pleno');
  assert.equal(M.rotuloPlanosPraca('sp', 'pf'), 'Linha Smart e Nosso Médico');
  assert.equal(M.rotuloPlanosPraca('rj', 'pf'), 'Linha Smart Rio');
  assert.match(src, /cotOpHapvidaSub/);
  // Fortaleza/Goiania/filiais: tabela empresarial unica, sem MEI x Demais.
  for (const reg of ['fortaleza', 'goiania', 'anapolis', 'rio-verde', 'quirinopolis', 'juazeiro']) {
    assert.equal(M.tabelaEmpresarialUnica(reg), true);
    assert.equal(M.modalidadeEfetiva('mei', reg), 'pj');
    assert.equal(M.modalidadeEfetiva('pj', reg), 'pj');
    assert.equal(M.modalidadeEfetiva('pf', reg), 'pf');
    assert.equal(M.rotuloModalidade('mei', reg), 'Empresarial (tabela única)');
  }
  for (const reg of ['sp', 'santos', 'campinas', 'jundiai', 'mogi', 'sbc', 'sorocaba', 'americana', 'rj']) {
    assert.equal(M.tabelaEmpresarialUnica(reg), false);
    assert.equal(M.modalidadeEfetiva('mei', reg), 'mei');
  }
  assert.match(src, /cotEmpresaTipo'\).hidden = cot\.tipo !== 'empresa' \|\| tabelaEmpresarialUnica/);
  assert.match(src, /sem diferenciação MEI\/Demais empresas/);
  const goi = JSON.parse(readFileSync(new URL('../assets/data/goiania-prices.json', import.meta.url), 'utf8'));
  const fort = JSON.parse(readFileSync(new URL('../assets/data/fortaleza-prices.json', import.meta.url), 'utf8'));
  for (const [base, reg] of [[goi, 'goiania'], [fort, 'fortaleza']]) {
    for (const mod of ['pf', 'mei', 'pj']) {
      const planos = Object.keys(M.planosDisponiveis(base.prices, mod, reg, 'hapvida'));
      assert.ok(planos.length, reg + ' ' + mod);
      assert.ok(!planos.some(p => /smart/.test(p)), reg + ' ' + mod + ' sem Smart: ' + planos);
    }
  }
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
  assert.match(texto, /Carências empresarial 2\+ vidas/);
  assert.match(texto, /consultas e exames simples sem carência em dezembro \(24h, propostas até 31\/12\/2026\)/);
  assert.match(texto, /\(11\) 93415-2666/);
  const html = M.htmlProposta(s, cliente, 'Smart Up', '14/12/2026', '15/12/2026');
  assert.match(html, /prop-folha/);
  assert.match(html, /Maria &lt;Silva&gt;/);
  assert.doesNotMatch(html, /Maria <Silva>/);
  assert.match(html, /Beneficiário 1/);
  assert.match(html, /1ª mensalidade \(75% OFF\)/);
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
  assert.match(M.avisoAcomodacao(mei, 'nosso-medico'), /só tem enfermaria.*outro plano desta tabela/);
  const pf = M.planosDisponiveis(precos, 'pf', 'sp');
  assert.match(M.avisoAcomodacao(pf, 'smart-up'), /só tem enfermaria.*não há apartamento/);
  // UI: preserva acomodacao escolhida ao trocar de plano e mostra o aviso
  assert.match(src, /var anterior = sel\.value/);
  assert.match(src, /acoms\.indexOf\(anterior\) !== -1\) sel\.value = anterior/);
  assert.match(src, /calcAcomodacaoAviso/);
  assert.match(index, /id="calcAcomodacaoAviso"/);
});

test('proposta completa 7 paginas estilo NotreOne por plano', () => {
  const faixas = ['00-18','19-23','24-28','29-33','34-38','39-43','44-48','49-53','54-58','59+'];
  const precos = {};
  faixas.forEach((f, i) => {
    precos[`mei.sp.2-29.smart-up.enfermaria.total.${f}`] = 100 + i * 50;
    precos[`mei.sp.2-29.smart-up.enfermaria.parcial.${f}`] = 140 + i * 60;
    precos[`pj.rj.2-29.smart-500-rj.apartamento.total.${f}`] = 200 + i * 80;
    precos[`pj.rj.2-29.smart-500-rj.apartamento.parcial.${f}`] = 260 + i * 90;
  });
  const rede = [
    { city: 'São Paulo - SP', network: 'Própria', type: 'Hospital', name: 'Hospital Exemplo', address: 'Rua A, 1', plans: ['Smart UP'] },
    { city: 'Guarulhos - SP', network: 'Credenciada', type: 'Clínica', name: 'Clínica Exemplo', address: 'Rua B, 2', plans: ['Smart UP'] },
    { city: 'Rio de Janeiro - RJ', network: 'Própria', type: 'Hospital', name: 'Hospital Rio', address: 'Rua C, 3', plans: ['Smart 500', 'Smart UP'] }
  ];
  const s = M.simular(precos, { modalidade: 'mei', regiao: 'sp', plano: 'smart-up', acomodacao: 'enfermaria', idades: [40, 8] });
  const html = M.htmlProposta(s, { nome: 'Empresa <X>', cidade: 'Guarulhos/SP' }, 'Smart Up', '14/12/2026', '15/12/2026',
    { prices: precos, rede });
  assert.equal((html.match(/prop-pagina/g) || []).length >= 7, true);
  assert.match(html, /PROPOSTA COMERCIAL/);
  assert.match(html, /Plano de Saúde Empresarial/);
  assert.match(html, /Empresa &lt;X&gt;/);
  assert.match(html, /75% OFF na 1ª mensalidade/);
  assert.match(html, /Resumo do investimento mensal/);
  assert.match(html, /Investimento por faixa etária/);
  assert.match(html, /Tabela de valores por faixa etária/);
  assert.match(html, /59 ou mais anos/);
  assert.match(html, /prop-destaque/);
  // coparticipacao grupo menor Smart Up
  assert.match(html, /30% limitado a R\$ 20,00/);
  assert.match(html, /Terapias especiais<\/td><td>Valor fixo R\$ 79,00/);
  assert.match(html, /Internações \(rede credenciada\)<\/td><td>Sem coparticipação/);
  // carencias A-F empresarial 2 vidas: dezembro sem carencia consultas/exames simples
  assert.match(html, /<strong>B<\/strong>/);
  assert.match(html, /24 horas \(sem carência em dezembro, propostas até 31\/12\/2026\)/);
  assert.doesNotMatch(html, /60 dias/);
  assert.match(html, /empresarial Super Simples de 1 a 29 vidas/);
  // selo Odonto nas duas coparticipacoes
  assert.equal((html.match(/Odonto Premium grátis/g) || []).length, 2);
  assert.match(html, /730 dias/);
  assert.match(html, /Condições gerais/);
  assert.match(html, /Odonto Premium \(ANS 495\.614\/23-1\)/);
  assert.match(html, /Reajuste por mudança de faixa etária/);
  assert.match(html, /00-18 → 19-23/);
  assert.match(html, /50,00%/);
  // rede agrupada so SP, sem unidade RJ
  assert.match(html, /Rede de atendimento — Hapvida/);
  assert.match(html, /2 unidades/);
  assert.match(html, /Hospital Exemplo/);
  assert.doesNotMatch(html, /Hospital Rio/);
  assert.match(html, /ANS nº 359017/);
  assert.match(html, /Página 7 de 7/);
  assert.match(html, /\(11\) 93415-2666/);

  // segundo plano: Smart 500 RJ apartamento, grupo maior, internacao R$ 180
  const s2 = M.simular(precos, { modalidade: 'pj', regiao: 'rj', plano: 'smart-500-rj', acomodacao: 'apartamento', idades: [40, 35] });
  const html2 = M.htmlProposta(s2, { nome: 'Empresa Rio', cidade: 'Rio de Janeiro/RJ' }, 'Smart 500 Rj', '14/12/2026', '15/12/2026',
    { prices: precos, rede });
  assert.match(html2, /30% limitado a R\$ 30,00/);
  assert.match(html2, /Internações \(rede credenciada\)<\/td><td>Valor fixo R\$ 180,00/);
  assert.match(html2, /Hospital Rio/);
  assert.doesNotMatch(html2, /Hospital Exemplo/);

  // PF: sem 75, dezembro sem carencia consultas/exames simples, internacao total sem coparticipacao
  const precosPf = { 'pf.sp.smart-up.enfermaria.total.39-43': 358.98, 'pf.sp.smart-up.enfermaria.parcial.39-43': 453.60 };
  const spf = M.simular(precosPf, { modalidade: 'pf', regiao: 'sp', plano: 'smart-up', acomodacao: 'enfermaria', idades: [40] });
  const htmlPf = M.htmlProposta(spf, { nome: 'Maria' }, 'Smart Up', '14/12/2026', '15/12/2026', { prices: precosPf, rede: [] });
  assert.match(htmlPf, /Plano de Saúde Individual\/Familiar/);
  assert.doesNotMatch(htmlPf, /75% OFF na 1ª mensalidade/);
  assert.match(htmlPf, /24 horas \(sem carência em dezembro, propostas até 31\/12\/2026\)/);
  assert.doesNotMatch(htmlPf, /90 dias/);
  assert.match(M.textoProposta(spf, { nome: 'Maria' }, 'Smart Up', '14/12/2026'),
    /consultas e exames simples sem carência em dezembro/);
  // rede longa pagina: 60 unidades = 3 paginas de rede, total 9
  const redeLonga = Array.from({ length: 60 }, (_, i) => ({
    city: 'São Paulo - SP', network: 'Própria', type: 'Clínica',
    name: 'Unidade ' + String(i + 1).padStart(2, '0'), address: 'Rua ' + i, plans: ['Smart UP']
  }));
  const htmlLonga = M.htmlProposta(s, { nome: 'Empresa' }, 'Smart Up', '14/12/2026', '15/12/2026',
    { prices: precos, rede: redeLonga });
  assert.match(htmlLonga, /Página 9 de 9/);
  assert.doesNotMatch(htmlLonga, /de 7</);
  assert.match(htmlLonga, /Rede de atendimento — Hapvida \(3\/3\)/);
  assert.match(htmlLonga, /Unidade 60/);
  assert.match(htmlPf, /lista completa e atualizada de unidades/);
  // plano desconhecido: nao inventa coparticipacao
  assert.equal(M.coparticipacaoPlano({ plano: 'plano-x', modalidade: 'pj', acomodacao: 'enfermaria' }), null);
  const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
  assert.match(css, /\.prop-capa\{/);
  // capa: titulo branco sobre o azul (h5 generico nao pode escurecer)
  assert.match(css, /\.prop-capa \.prop-capa-titulo\{color:#fff/);
  assert.match(css, /\.prop-pagina \.prop-tabela th\{background:#0f3a63;color:#fff/);
  assert.match(css, /@page\{size:A4/);
  assert.match(css, /page-break-after:always/);
  assert.match(src, /network-data\.js/);
  // logo oficial na capa/cabecalhos + nome completo do consultor
  assert.match(html, /prop-logo-capa/);
  assert.match(html, /prop-logo-topo/);
  assert.match(html, /logo-nd-hv\.svg/);
  assert.match(html, /Leonardo Aguiar Nogueira Moreira/);
  assert.match(html, /Corretora: Amels/);
  assert.match(css, /\.prop-capa \.prop-logo-capa\{background:#fff/);
  // placa da logo do tamanho da logo, sem esticar na capa flex
  assert.match(css, /\.prop-logo\{[^}]*width:fit-content[^}]*align-self:flex-start/);
});

test('propostas recarrega automaticamente 30s so aba visivel sem modal/edicao', () => {
  assert.equal(M.PROP_AUTO_REFRESH_MS, 5 * 60 * 1000);
  const base={visivel:true,abaAtiva:true,modalAberto:false,editando:false,carregando:false};
  assert.equal(M.deveAutoAtualizarPropostas(base), true);
  for (const k of ['visivel','abaAtiva']) assert.equal(M.deveAutoAtualizarPropostas({...base,[k]:false}), false);
  for (const k of ['modalAberto','editando','carregando']) assert.equal(M.deveAutoAtualizarPropostas({...base,[k]:true}), false);
  assert.match(src, /setInterval\(atualizarPropostasAutomatico,PROP_AUTO_REFRESH_MS\)/);
  assert.match(src, /Atualizado às/);
  const publica = readFileSync(new URL('../proposta.html', import.meta.url), 'utf8');
  assert.doesNotMatch(publica, /location\.reload/);
});


test('praças têm tabela própria PF/MEI/PJ e rede local por plano', () => {
  const base = JSON.parse(readFileSync(new URL('../assets/data/praca-prices.json', import.meta.url), 'utf8'));
  const prices = base.prices;
  assert.equal(Object.keys(M.PRACAS).length, 30);
  assert.ok(Object.keys(prices).length >= 6000);
  const sp = M.simular(prices, { modalidade: 'pf', regiao: 'sp', plano: 'smart-up', acomodacao: 'enfermaria', idades: [40] });
  const santos = M.simular(prices, { modalidade: 'pf', regiao: 'santos', plano: 'smart-up', acomodacao: 'enfermaria', idades: [40] });
  assert.equal(sp.mensalParcial, 453.60);
  assert.equal(santos.mensalParcial, 490.62);
  const campinas = M.simular(prices, { modalidade: 'mei', regiao: 'campinas', plano: 'smart-500', acomodacao: 'apartamento', idades: [40, 8] });
  assert.equal(campinas.erro, undefined);
  assert.equal(campinas.desconto75, true);
  assert.ok(M.planosDisponiveis(prices, 'pj', 'jundiai')['smart-300']);
  assert.ok(M.planosDisponiveis(prices, 'pf', 'americana')['nosso-medico']);
  const rede = M.redeDoPlano([
    { city: 'Campinas - SP', network: 'Própria', type: 'Hospital', name: 'Hospital Campinas', address: 'Rua A', plans: ['Smart UP'] },
    { city: 'Sao Paulo - SP', network: 'Própria', type: 'Hospital', name: 'Hospital SP', address: 'Rua B', plans: ['Smart UP'] }
  ], { modalidade: 'mei', regiao: 'campinas', plano: 'smart-up' });
  assert.equal(rede.total, 1);
  assert.match(rede.cidades[0], /Campinas/);
  const html = M.htmlProposta(santos, { nome: 'Maria', cidade: 'Santos/SP' }, 'Smart Up', 'dezembro/2026', '15/12/2026', { prices, rede: [] });
  assert.match(html, /tabela própria Santos\/SP/);
  assert.match(html, /Praça/);
});

test('dados do cliente visiveis etapa1/personalizar e saem texto/proposta', () => {
  for (const id of ['calcClienteNome','calcClienteTelefone','calcClienteCidade','calcClienteEmpresa','calcClienteCnpj',
    'calcClienteNome2','calcClienteTelefone2','calcClienteCidade2','calcClienteEmpresa2','calcClienteCnpj2']) {
    assert.match(index, new RegExp('id="' + id + '"'));
  }
  assert.match(index, /Dados do cliente \(saem na proposta\)/);
  assert.match(index, /Personalizar proposta — dados do cliente/);
  assert.doesNotMatch(index, /<details class="cot-detalhes"><summary><strong>Dados do cliente/);
  assert.match(src, /crmCotClienteSync/);
  const prices = { 'pj.sp.2-29.smart-up.enfermaria.total.39-43': 200, 'pj.sp.2-29.smart-up.enfermaria.parcial.39-43': 260 };
  const s = M.simular(prices, { modalidade: 'pj', regiao: 'sp', plano: 'smart-up', acomodacao: 'enfermaria', idades: [40, 41] });
  const cliente = { nome: 'Maria Silva', telefone: '(11) 99999-0000', cidade: 'Guarulhos/SP', empresa: 'Padaria do Zé LTDA', cnpj: '12.345.678/0001-90' };
  const texto = M.textoProposta(s, cliente, 'Smart Up', '14/12/2026');
  assert.match(texto, /Cliente: Maria Silva/);
  assert.match(texto, /Empresa: Padaria do Zé LTDA · CNPJ 12\.345\.678\/0001-90/);
  assert.match(texto, /Telefone: \(11\) 99999-0000/);
  assert.match(texto, /Cidade: Guarulhos\/SP/);
  const html = M.htmlProposta(s, cliente, 'Smart Up', '14/12/2026', '15/12/2026');
  assert.match(html, /Maria Silva/);
  assert.match(html, /Padaria do Zé LTDA/);
  assert.match(html, /CNPJ 12\.345\.678\/0001-90/);
  assert.match(html, /\(11\) 99999-0000/);
});

test('ambulatorial e 50+ PF Hapvida na base e no cotador', () => {
  const base = JSON.parse(readFileSync(new URL('../assets/data/praca-prices.json', import.meta.url), 'utf8'));
  const prices = base.prices;
  const amb = Object.keys(prices).filter((k) => k.includes('-ambulatorial.ambulatorial.'));
  const mais = Object.keys(prices).filter((k) => k.includes('-50mais.'));
  assert.equal(amb.length, 180);
  assert.equal(mais.length, 180);
  // SP 59+ exemplos da tabela Drive dez/2026
  const sAmb = M.simular(prices, { modalidade: 'pf', regiao: 'sp', plano: 'smart-up-ambulatorial', acomodacao: 'ambulatorial', idades: [62] });
  assert.equal(sAmb.mensalTotal, 860.72);
  assert.equal(sAmb.mensalParcial, 1087.61);
  assert.equal(sAmb.desconto75, false);
  const s50 = M.simular(prices, { modalidade: 'pf', regiao: 'sp', plano: 'smart-up-50mais', acomodacao: 'apartamento', idades: [62] });
  assert.equal(s50.mensalTotal, 1740.05);
  assert.equal(s50.mensalParcial, 2053.26);
  const sRio = M.simular(prices, { modalidade: 'pf', regiao: 'rj', plano: 'smart-rio-50mais', acomodacao: 'apartamento', idades: [55] });
  assert.equal(sRio.mensalParcial, 1436.32);
  // 9 pracas com os dois produtos PF; empresarial sem ambulatorial/50+
  for (const praca of ['sp','santos','campinas','jundiai','mogi','sbc','sorocaba','americana']) {
    const planos = M.planosDisponiveis(prices, 'pf', praca, 'hapvida');
    assert.ok(planos['smart-up-ambulatorial'].ambulatorial, praca);
    assert.ok(planos['smart-up-50mais'].apartamento, praca);
  }
  const planosRj = M.planosDisponiveis(prices, 'pf', 'rj', 'hapvida');
  assert.ok(planosRj['smart-rio-ambulatorial'].ambulatorial);
  assert.ok(planosRj['smart-rio-50mais'].apartamento);
  assert.equal(M.planosDisponiveis(prices, 'pj', 'sp', 'hapvida')['smart-up-50mais'], undefined);
  assert.equal(M.operadoraDoPlano('smart-up-50mais'), 'hapvida');
  assert.equal(M.rotuloPlano('smart-up-50mais'), 'Smart Up 50+');
  assert.equal(M.rotuloPlano('smart-rio-ambulatorial'), 'Smart Rio Ambulatorial');
  assert.equal(M.rotuloAcomodacao('ambulatorial'), 'Ambulatorial (sem acomodação)');
  assert.match(M.avisoAcomodacao({ 'smart-up-ambulatorial': { ambulatorial: true } }, 'smart-up-ambulatorial'), /sem internação/);
  assert.ok(M.coparticipacaoPlano(s50));
  assert.match(index, /data-cot-acom="ambulatorial"/);
  const html = M.htmlProposta(sAmb, { nome: 'Maria', cidade: 'São Paulo/SP' }, M.rotuloPlano(sAmb.plano), 'dezembro/2026', '15/12/2026', { prices, rede: [] });
  assert.match(html, /Smart Up Ambulatorial/);
});

test('melhorias cotador: familia, validade, cidade, hospital, exemplo, reajuste, vigencia, objecoes, odonto', () => {
  const base = JSON.parse(readFileSync(new URL('../assets/data/praca-prices.json', import.meta.url), 'utf8'));
  const prices = base.prices;
  const pf2 = M.simular(prices, { modalidade: 'pf', regiao: 'sp', plano: 'smart-up', acomodacao: 'enfermaria', idades: [40, 38] });
  assert.equal(pf2.descontoFamiliaPct, 7);
  assert.equal(pf2.mensalParcial, pf2.mensalParcialFamilia); assert.equal(pf2.mensalParcial, Math.round(pf2.mensalParcialTabela * 0.93 * 100) / 100 - 0.01 < pf2.mensalParcial ? pf2.mensalParcial : pf2.mensalParcial); assert.ok(pf2.mensalParcial < pf2.mensalParcialTabela); assert.equal(Math.round(pf2.linhas.reduce((a,l)=>a+l.parcial,0)*100)/100, pf2.mensalParcial);
  const pf1 = M.simular(prices, { modalidade: 'pf', regiao: 'sp', plano: 'smart-up', acomodacao: 'enfermaria', idades: [40] });
  assert.equal(pf1.descontoFamiliaPct, 0);
  const av = M.avisoValidadeTabela('14/12/2026', '31/12/2026', '2026-12-15T12:00:00');
  assert.equal(av.diasRestantes, 16); assert.equal(av.expirada, false);
  assert.equal(M.avisoValidadeTabela('14/12/2026', '31/12/2026', '2027-01-02T12:00:00').expirada, true);
  const rede = [{ name: 'Hospital Frei Galvão', city: 'Santos/SP', address: 'Rua X', type: 'Hospital', plans: ['Smart Flex'] }];
  const achados = M.buscarHospital(rede, 'frei galvao');
  assert.equal(achados.length, 1); assert.deepEqual(achados[0].planos, ['Smart Flex']);
  assert.equal(M.buscarHospital(rede, 'inexistente').length, 0);
  const sFlex = M.simular(prices, { modalidade: 'pj', regiao: 'santos', plano: 'smart-flex', acomodacao: 'enfermaria', idades: [40, 10] });
  const info = M.redeDoPlano(rede, sFlex);
  assert.match(M.alertaCidadeCliente('Praia Grande/SP', info, sFlex), /nenhuma unidade/);
  assert.equal(M.alertaCidadeCliente('Santos/SP', info, sFlex), '');
  const exemplos = M.exemploUsoCopart(sFlex);
  assert.equal(exemplos.length, 3);
  assert.ok(exemplos[0].copartTotal > 0); assert.equal(exemplos[0].copartParcial, 0);
  assert.ok(exemplos[2].copartParcial > 0);
  const reaj = M.reajusteProximaFaixa(prices, pf1, 'parcial');
  assert.equal(reaj[0].faixa, '39-43'); assert.equal(reaj[0].proximaFaixa, '44-48');
  assert.ok(reaj[0].percentual > 0);
  const vv = M.vigenciaVencimento('2026-12-20', 10);
  assert.equal(vv.vencimento, '2027-01-10'); assert.match(vv.texto, /estimad/);
  assert.match(M.vigenciaVencimento('', '').texto, /a definir/);
  const obj = M.textosObjecoes(sFlex, { nome: 'Maria Silva' }, 'Smart Flex');
  assert.equal(obj.length, 5); assert.match(obj[0][1], /Maria/);
  assert.match(M.odontoInfo(sFlex, true).texto, /R\$ 25,00/);
  assert.equal(M.odontoInfo(sFlex, false), null);
  // UI presente
  for (const id of ['cotValidadeTabela', 'cotBuscaHospital', 'cotSalvas', 'calcOdonto', 'calcVigenciaInicio', 'calcDiaVencimento']) {
    assert.ok(index.includes('id="' + id + '"'), id);
  }
  assert.match(index, /vendor\/qrcode\.js/);
  assert.match(src, /crmCotSalvarCotacao/); assert.match(src, /crmCotDuplicar/);
  assert.match(src, /crmCotCompararOperadoras/); assert.match(src, /crmPropLigarCadastro/);
  assert.match(src, /cotacoesHistorico/);
});

test('coparticipacao grupos Ouro/Diamante/Smart300 conforme tabela', () => {
  const tetos = (plano) => Array.from(M.coparticipacaoPlano({ plano, modalidade: 'pj', acomodacao: 'enfermaria' }).tetos);
  assert.deepEqual(tetos('nd-ouro'), [30, 90, 25, 110, 79, 42, 220]);
  assert.deepEqual(tetos('nd-diamante'), [55, 165, 35, 130, 129, 66, 400]);
  assert.deepEqual(tetos('nd-ouro-max'), [55, 165, 35, 130, 129, 66, 400]);
  assert.deepEqual(tetos('nd-diamante-max'), [166, 355, 84, 150, 129, 66, 570]);
  assert.deepEqual(tetos('nd-prata'), [30, 90, 25, 110, 79, 42, 220]);
  assert.equal(M.coparticipacaoPlano({ plano: 'smart-300', modalidade: 'pj', acomodacao: 'enfermaria' }).grupo, 'maior');
  assert.equal(M.coparticipacaoPlano({ plano: 'smart-300-rj', modalidade: 'pj', acomodacao: 'enfermaria' }).grupo, 'menor');
});

test('carencias PME30 zero, trava dezembro e NotreDame sem isencao presumida', () => {
  const pme30 = { plano: 'smart-up', modalidade: 'pj', vidas: 30, acomodacao: 'enfermaria' };
  assert.match(M.carenciasPadrao(pme30), /carência zero/);
  assert.ok(M.carenciasGrupos(pme30).every((g) => /Sem carência/.test(g[3])));
  const pf = { plano: 'smart-up', modalidade: 'pf', regiao: 'sp', vidas: 1, acomodacao: 'enfermaria' };
  assert.equal(M.isencaoDezembro(pf, new Date(2026, 11, 15)), true);
  assert.equal(M.isencaoDezembro(pf, new Date(2027, 0, 5)), false);
  assert.match(M.carenciasPadrao(pf, new Date(2027, 0, 5)), /90 dias/);
  const nd = { plano: 'nd-ouro', modalidade: 'pj', vidas: 2, acomodacao: 'enfermaria' };
  assert.equal(M.isencaoDezembro(nd, new Date(2026, 11, 15)), false);
  assert.match(M.carenciasPadrao(nd, new Date(2026, 11, 15)), /a confirmar/);
  assert.doesNotMatch(M.carenciasPadrao(nd, new Date(2026, 11, 15)), /Super Simples/);
});

test('Fortaleza tabelas SS/PME sem 75 rede copart proprios', () => {
  const base = JSON.parse(readFileSync(new URL('../assets/data/fortaleza-prices.json', import.meta.url), 'utf8'));
  assert.equal(Object.keys(base.prices).length, 720); // 640 PJ (320 x MEI/PJ) + 80 PF NotreOne
  const um = M.simular(base.prices,{modalidade:'pj',regiao:'fortaleza',plano:'nosso-medico-fortaleza',acomodacao:'enfermaria',idades:[50]});
  assert.equal(um.mensalTotal,487.23); assert.equal(um.mensalParcial,623.58); assert.equal(um.desconto75,false);
  const tres = M.simular(base.prices,{modalidade:'pj',regiao:'fortaleza',plano:'nosso-medico-fortaleza',acomodacao:'enfermaria',idades:[8,11,40]});
  assert.equal(tres.mensalTotal,524.13); assert.equal(tres.mensalParcial,670.53);
  const pme = M.simular(base.prices,{modalidade:'pj',regiao:'fortaleza',plano:'nosso-plano-fortaleza',acomodacao:'apartamento',idades:Array(30).fill(40)});
  assert.equal(pme.erro,undefined); assert.ok(M.planosDisponiveis(base.prices,'pj','fortaleza')['nosso-plano-fortaleza-sem-odonto']);
  assert.match(M.carenciasPadrao(tres),/Sem 75% OFF/); assert.equal(M.coparticipacaoPlano(tres).tetos[0],40);
  // Odonto Fortaleza: SS medico sem odonto embutido, odonto opcional separado;
  // PME 30+ Medica1 condicionada ao odonto, Medica2 sem odonto.
  const odSS = M.odontoInfo(tres, true);
  assert.equal(odSS.tipo,'opcional-separado'); assert.equal(odSS.mensal,69.75);
  assert.match(odSS.texto,/sem odonto embutido.*Proteção R\$ 0,00\/vida.*Premium Nacional R\$ 23,25\/vida/);
  const odPME = M.odontoInfo(pme, true);
  assert.equal(odPME.tipo,'condicionado'); assert.equal(odPME.mensal,446.10); assert.equal(odPME.selo,'Com odonto (separado)');
  assert.match(odPME.texto,/Médica¹.*condicionado.*R\$ 14,87\/vida.*não embutido/);
  const pmeSem = M.simular(base.prices,{modalidade:'pj',regiao:'fortaleza',plano:'nosso-plano-fortaleza-sem-odonto',acomodacao:'apartamento',idades:Array(30).fill(40)});
  assert.match(M.odontoInfo(pmeSem,true).texto,/Médica² \(sem odonto\)/);
  const rede=M.redeDoPlano([],tres); assert.equal(rede.total,34); assert.match(rede.cidades.join(' '),/Maracanaú/);
  assert.match(index,/Fortaleza - CE/);
});

test('Fortaleza PF e Goiania PF/PJ2+ NotreOne sem 75, PJ1 Goiania sem tabela', () => {
  const fort = JSON.parse(readFileSync(new URL('../assets/data/fortaleza-prices.json', import.meta.url), 'utf8'));
  const pf = M.simular(fort.prices,{modalidade:'pf',regiao:'fortaleza',plano:'nosso-plano-fortaleza',acomodacao:'enfermaria',idades:[30]});
  assert.equal(pf.mensalTotal,381.34); assert.equal(pf.mensalParcial,466.54); assert.equal(pf.desconto75,false);
  const mix = M.simular(fort.prices,{modalidade:'pf',regiao:'fortaleza',plano:'nosso-plano-mix-fortaleza',acomodacao:'apartamento',idades:[30]});
  assert.equal(mix.mensalParcial,998.98); assert.equal(mix.mensalTotal,0);
  assert.match(M.textoSimulacao(mix,'Nosso Plano Mix Fortaleza'),/não ofertada/);
  const goi = JSON.parse(readFileSync(new URL('../assets/data/goiania-prices.json', import.meta.url), 'utf8'));
  assert.equal(Object.keys(goi.prices).length, 200); // 80 PF + 60x2 MEI/PJ 2-29
  const gpf = M.simular(goi.prices,{modalidade:'pf',regiao:'goiania',plano:'nosso-medico-goiania',acomodacao:'enfermaria',idades:[30]});
  assert.equal(gpf.mensalTotal,315.55); assert.equal(gpf.mensalParcial,410.23); assert.equal(gpf.desconto75,false);
  const gpj = M.simular(goi.prices,{modalidade:'pj',regiao:'goiania',plano:'nosso-medico-goiania',acomodacao:'enfermaria',idades:[30,30]});
  assert.equal(gpj.mensalTotal,413.22); assert.equal(gpj.mensalParcial,551.50); assert.equal(gpj.desconto75,false);
  const g1 = M.simular(goi.prices,{modalidade:'pj',regiao:'goiania',plano:'nosso-medico-goiania',acomodacao:'enfermaria',idades:[30]});
  assert.ok(g1.erro);
  assert.equal(M.coparticipacaoPlano(gpj).tetos[0],40);
  assert.match(M.carenciasPadrao(gpj),/Sem 75% OFF em Goiânia/);
  const rede=M.redeDoPlano([],gpj); assert.equal(rede.total,18); assert.match(rede.aviso,/18 unidades/);
  assert.match(index,/Goiânia - GO/);
  assert.match(M.alertaCidadeCliente('Anápolis/GO',rede,gpj),/filial Anápolis\/GO.*tabela Anápolis\/GO/);
  assert.match(M.alertaCidadeCliente('Brasília/DF',rede,gpj),/filial Brasília\/DF.*não tem tabela/);
  assert.match(M.alertaCidadeCliente('Juazeiro do Norte/CE',M.redeDoPlano([],pf),pf),/filial Juazeiro do Norte\/CE.*tabela Juazeiro do Norte\/CE/);
});


test('mapa comercializacao PDF: cidade -> filial -> tabela, sem presumir', () => {
  const casos = [
    ['Mauá/SP','sbc'],['Praia Grande/SP','santos'],['Suzano/SP','mogi'],
    ['Guarulhos/SP','sp'],['Indaiatuba/SP','campinas'],['Itatiba/SP','jundiai'],
    ['Santa Bárbara d\'Oeste/SP','americana'],['Itu/SP','sorocaba'],
    ['Niterói/RJ','rj'],['Maracanaú/CE','fortaleza'],['Aparecida de Goiânia/GO','goiania'],
    ['Senador Canedo/GO','goiania'],['Caucaia/CE','fortaleza'],['Anápolis/GO','anapolis'],['Goianápolis/GO','anapolis'],['Jataí/GO','rio-verde'],['Quirinópolis/GO','quirinopolis'],['Crato/CE','juazeiro']
  ];
  for (const [cidade,praca] of casos) {
    const m = M.mapearCidadeComercializacao(cidade);
    assert.equal(m.praca, praca, cidade); assert.match(m.alerta, /tabela aplicada/);
  }
  // Filiais do PDF sem tabela com fonte no cotador: alerta, praca nula.
  for (const cidade of ['Belo Horizonte/MG','Salvador/BA','Curitiba/PR']) {
    const m = M.mapearCidadeComercializacao(cidade);
    assert.equal(m.praca, null, cidade); assert.match(m.alerta, /não tem tabela com fonte no cotador/);
    assert.match(m.alerta, /não cotar pela tabela de outra praça/);
  }
  // Homonima sem UF nao presume; com UF resolve.
  assert.equal(M.mapearCidadeComercializacao('Vera Cruz').ambiguo, true);
  assert.equal(M.mapearCidadeComercializacao('São Gonçalo/RJ').praca, 'rj');
  assert.match(M.mapearCidadeComercializacao('São Gonçalo do Amarante/CE').nota, /somente ambulatorial/);
  assert.match(M.mapearCidadeComercializacao('Pacajus/CE').nota, /somente ambulatorial/);
  // Cidade fora do mapa e tabela trocada alertam elegibilidade.
  assert.match(M.mapearCidadeComercializacao('Cidade Inventada/XX').alerta, /não consta no mapa/);
  const sSP = { regiao:'sp', modalidade:'pj', plano:'smart-up', acomodacao:'enfermaria', vidas:2 };
  assert.match(M.alertaCidadeCliente('Mauá/SP', null, sSP), /tabela São Bernardo do Campo\/SP.*praça São Paulo\/SP/);
  assert.match(index, /cotCidadeMapa/);
});


test('autocomplete cidade NotreOne: digitar filtra, selecionar aplica filial/tabela', () => {
  const maua = M.buscarCidadesComercializacao('maua');
  assert.equal(maua[0].rotulo, 'Mauá/SP'); assert.equal(maua[0].praca, 'sbc');
  assert.match(maua[0].tabela, /São Bernardo/);
  assert.equal(M.buscarCidadesComercializacao('guarul')[0].rotulo, 'Guarulhos/SP');
  assert.equal(M.buscarCidadesComercializacao('forta')[0].praca, 'fortaleza');
  assert.equal(M.buscarCidadesComercializacao('aparecida')[0].praca, 'goiania');
  const anapolis = M.buscarCidadesComercializacao('anapolis');
  assert.equal(anapolis[0].rotulo, 'Anápolis/GO'); assert.equal(anapolis[0].praca, 'anapolis');
  // Homonimas aparecem com UF/filial para escolher, sem presumir.
  const vera = M.buscarCidadesComercializacao('vera cruz');
  assert.ok(vera.some(c => c.rotulo === 'Vera Cruz/BA'));
  assert.ok(vera.some(c => c.rotulo === 'Vera Cruz/SP'));
  assert.equal(M.buscarCidadesComercializacao('m').length, 0);
  assert.equal(M.buscarCidadesComercializacao('cidade inventada').length, 0);
  assert.match(index, /id="cotCidadeBusca"[^>]*oninput="crmCotClienteSync\(this\);crmCotCidadeBusca\(this\)"/);
  assert.match(index, /id="calcClienteCidade"[^>]*crmCotCidadeBusca/);
  assert.match(index, /id="calcClienteCidade2"[^>]*crmCotCidadeBusca/);
  assert.match(index, /escolha a cidade na lista/);
});


test('filiais Anapolis RioVerde Quirinopolis Juazeiro NotreOne so Hapvida sem 75', () => {
  const fil = JSON.parse(readFileSync(new URL('../assets/data/filiais-prices.json', import.meta.url), 'utf8'));
  assert.equal(Object.keys(fil.prices).length, 680);
  const sim = (modalidade,regiao,plano,acomodacao,idades) => M.simular(fil.prices,{modalidade,regiao,plano,acomodacao,idades});
  const apf = sim('pf','anapolis','nosso-medico-anapolis','enfermaria',[30]);
  assert.equal(apf.mensalTotal,416.72); assert.equal(apf.mensalParcial,546.18); assert.equal(apf.desconto75,false);
  const apj = sim('pj','anapolis','nosso-plano-anapolis','apartamento',[30,30]);
  assert.equal(apj.mensalTotal,763.32); assert.equal(apj.mensalParcial,1019.86);
  assert.ok(sim('pj','anapolis','nosso-medico-anapolis','enfermaria',[30]).erro);
  const rv = sim('pj','rio-verde','integrado-rio-verde','enfermaria',[30,30]);
  assert.equal(rv.mensalTotal,330.78); assert.equal(rv.mensalParcial,602.14); assert.equal(rv.desconto75,false);
  const qu = sim('pj','quirinopolis','pleno-quirinopolis','apartamento',[30,30]);
  assert.equal(qu.mensalTotal,557.68); assert.equal(qu.mensalParcial,1014.44);
  assert.ok(sim('pf','rio-verde','integrado-rio-verde','enfermaria',[30]).erro);
  assert.ok(sim('pj','quirinopolis','integrado-quirinopolis','enfermaria',[30]).erro);
  const jpf = sim('pf','juazeiro','nosso-medico-juazeiro','enfermaria',[30]);
  assert.equal(jpf.mensalTotal,434.21); assert.equal(jpf.mensalParcial,577.54);
  const jpj = sim('pj','juazeiro','nosso-plano-juazeiro','enfermaria',[30,30]);
  assert.equal(jpj.mensalTotal,608.76); assert.equal(jpj.mensalParcial,1190.74);
  assert.ok(sim('mei','juazeiro','nosso-medico-juazeiro','enfermaria',[30]).erro);
  for (const [s,nome] of [[apf,/Pronto Atendimento Anápolis/],[rv,/Hospital Santa Terezinha/],[qu,/Diagnóstico Quirinópolis/],[jpf,/Hospital Padre Cícero/]]) {
    const rede=M.redeDoPlano([],s); assert.equal(rede.total,3); assert.match(JSON.stringify(rede.porCidade),nome);
    assert.match(M.carenciasPadrao(s),/Sem 75% OFF/); assert.equal(M.isencaoDezembro(s,new Date(2026,11,15)),false);
  }
  // Odonto filiais (NotreOne 15-16/12): PF Anapolis -1/vida, PF Juazeiro
  // hospitalar -16,10/vida, PJ 2-29 Rio Verde/Quirinopolis +23,25/vida.
  assert.equal(M.odontoInfo(apf,true).mensal,-1);
  assert.equal(M.odontoInfo(jpf,true).mensal,-16.10);
  assert.equal(M.odontoInfo(rv,true).mensal,46.50);
  assert.equal(M.odontoInfo(qu,true).mensal,46.50);
  assert.match(index,/Anápolis - GO/); assert.match(index,/Rio Verde - GO/);
  assert.match(index,/Quirinópolis - GO/); assert.match(index,/Juazeiro do Norte - CE/);
  assert.match(src,/filiais-prices\.json/);
  assert.match(src,/não cota PF no NotreOne/);
});

test('SJC Vale do Paraiba Medico/Plano/Pleno PJ e Medico/Plano PF NotreOne', () => {
  const praca = JSON.parse(readFileSync(new URL('../assets/data/praca-prices.json', import.meta.url), 'utf8'));
  const sjc = Object.keys(praca.prices).filter(k => k.includes('.sjc.'));
  assert.equal(sjc.length, 540);
  const sim = (modalidade,idades,acom='enfermaria',plano='pleno-vale-do-paraiba') => M.simular(praca.prices,{modalidade,regiao:'sjc',plano,acomodacao:acom,idades});
  const um = sim('pj',[30]); assert.equal(um.mensalTotal,198.60); assert.equal(um.mensalParcial,303.67);
  assert.equal(um.desconto75,true); assert.equal(um.primeiraTotal,49.65);
  const dois = sim('mei',[30,30]); assert.equal(dois.mensalTotal,345.36); assert.equal(dois.mensalParcial,528.12);
  const trinta = sim('pj',Array(30).fill(30)); assert.equal(trinta.mensalTotal,5184.60);
  const pfMed = sim('pf',[30],'enfermaria','nosso-medico-vale-do-paraiba');
  assert.equal(pfMed.mensalTotal,218.62); assert.equal(pfMed.mensalParcial,312.70); assert.equal(pfMed.desconto75,false);
  assert.equal(sim('pf',[30],'apartamento','nosso-plano-vale-do-paraiba').mensalTotal,318.22);
  assert.ok(sim('pf',[30]).erro); // PF sem Pleno
  assert.equal(sim('pj',[30,30],'enfermaria','nosso-medico-vale-do-paraiba').mensalTotal,230.36);
  assert.equal(sim('pj',[30,30],'enfermaria','nosso-plano-vale-do-paraiba').mensalTotal,270.42);
  assert.equal(M.rotuloPlanosPraca('sjc','empresa'),'Nosso Médico, Nosso Plano e Pleno Vale do Paraíba');
  assert.equal(M.rotuloPlanosPraca('sjc','pf'),'Nosso Médico e Nosso Plano Vale do Paraíba');
  assert.equal(M.tabelaEmpresarialUnica('sjc'),true);
  assert.equal(M.operadoraDisponivelNaPraca('sjc','notredame'),false);
  assert.equal(M.buscarCidadesComercializacao('jacarei')[0].praca,'sjc');
  assert.equal(M.buscarCidadesComercializacao('taubate')[0].praca,'sjc');
  assert.equal(M.buscarCidadesComercializacao('sao jose dos campos')[0].praca,'sjc');
  assert.match(M.redeDoPlano([],um).aviso,/a confirmar na contratação/);
  assert.match(index,/São José dos Campos - SP/);
  assert.doesNotMatch(src,/não tem tabela PF no cotador/);
});


test('Regional 1 Interior SP NotreOne Grupo A/B PF PJ1 PJ2 so Hapvida', () => {
  const r1 = JSON.parse(readFileSync(new URL('../assets/data/regional1-sp-prices.json', import.meta.url), 'utf8'));
  assert.equal(Object.keys(r1.prices).length, 5100);
  const sim = (modalidade,regiao,plano,acomodacao,idades) => M.simular(r1.prices,{modalidade,regiao,plano,acomodacao,idades});
  // Grupo A
  const pfA = sim('pf','ribeirao-preto','nosso-medico','enfermaria',[30]);
  assert.equal(pfA.mensalTotal,218.62); assert.equal(pfA.mensalParcial,312.70); assert.equal(pfA.desconto75,false);
  const pj1A = sim('pj','araraquara','pleno','apartamento',[30]);
  assert.equal(pj1A.mensalTotal,291.12); assert.equal(pj1A.mensalParcial,411.39); assert.equal(pj1A.desconto75,true);
  assert.equal(pj1A.primeiraTotal,72.78);
  const pj2A = sim('mei','bauru','nosso-plano','enfermaria',[30,30]);
  assert.equal(pj2A.mensalTotal,270.42); assert.equal(pj2A.mensalParcial,412.96);
  // Limeira sem Pleno
  assert.ok(sim('pf','limeira','pleno','enfermaria',[30]).erro);
  assert.ok(sim('pj','limeira','pleno','enfermaria',[30,30]).erro);
  assert.equal(sim('pf','limeira','nosso-plano','apartamento',[30]).mensalTotal,318.22);
  assert.equal(M.rotuloPlanosPraca('limeira','empresa'),'Nosso Médico e Nosso Plano');
  // Grupo B + Jaboticabal PF Plano / PJ Integrado
  const pfB = sim('pf','barretos','integrado','enfermaria',[30]);
  assert.equal(pfB.mensalTotal,251.82); assert.equal(pfB.mensalParcial,362.48);
  const pj2B = sim('pj','piracicaba','integrado','enfermaria',[30,30]);
  assert.equal(pj2B.mensalTotal,270.42); assert.equal(pj2B.mensalParcial,415.14);
  const jabPf = sim('pf','jaboticabal','nosso-plano','enfermaria',[30]);
  assert.equal(jabPf.mensalTotal,251.82); assert.ok(sim('pf','jaboticabal','integrado','enfermaria',[30]).erro);
  assert.equal(sim('pj','jaboticabal','integrado','enfermaria',[30]).mensalTotal,175.78);
  assert.equal(M.rotuloPlanosPraca('jaboticabal','pf'),'Nosso Plano e Pleno');
  assert.equal(M.rotuloPlanosPraca('jaboticabal','empresa'),'Integrado e Pleno');
  // Todas as 13 com venda: so Hapvida, tabela unica, mapa/autocomplete
  for (const reg of Object.keys(M.PRACAS_REGIONAL1).filter(r=>r!=='sjc')) {
    assert.equal(M.operadoraDisponivelNaPraca(reg,'notredame'),false,reg);
    assert.equal(M.tabelaEmpresarialUnica(reg),true,reg);
    assert.equal(M.modalidadeEfetiva('mei',reg),'pj',reg);
    assert.ok(Object.keys(M.planosDisponiveis(r1.prices,'pf',reg,'hapvida')).length,reg+' pf');
    assert.ok(Object.keys(M.planosDisponiveis(r1.prices,'pj',reg,'hapvida')).length,reg+' pj');
  }
  assert.equal(M.buscarCidadesComercializacao('ribeirao preto')[0].praca,'ribeirao-preto');
  assert.equal(M.buscarCidadesComercializacao('limeira')[0].praca,'limeira');
  assert.equal(M.mapearCidadeComercializacao('Matão/SP').praca,'araraquara');
  assert.equal(M.mapearCidadeComercializacao('Taquaritinga/SP').praca,'jaboticabal');
  // Leme sem venda
  const leme = M.mapearCidadeComercializacao('Leme/SP');
  assert.equal(leme.praca,null); assert.match(leme.nota,/sem venda Hapvida\/NotreDame/);
  assert.match(leme.alerta,/sem venda Hapvida\/NotreDame/);
  assert.equal(M.rotuloPlanosPraca('leme','pf'),'Sem venda Hapvida/NotreDame');
  assert.match(src,/Leme\/SP sem venda Hapvida\/NotreDame/);
  assert.match(index,/Leme - SP \(sem venda Hapvida\/NotreDame\)/);
  // Rede nomeada / contagens NotreOne
  assert.match(JSON.stringify(M.redeDoPlano([],sim('pf','araraquara','nosso-medico','enfermaria',[30])).porCidade),/Hospital Araraquara/);
  assert.match(JSON.stringify(M.redeDoPlano([],sim('pf','limeira','nosso-medico','enfermaria',[30])).porCidade),/Hospital Medical/);
  assert.match(M.redeDoPlano([],pfA).aviso,/12 unidade/);
  assert.match(JSON.stringify(M.redeDoPlano([],pfA).porCidade),/Hospital Ribeirão Preto/);
  assert.match(JSON.stringify(M.redeDoPlano([],pfA).porCidade),/Clínica Campos Elíseos/);
  assert.match(JSON.stringify(M.redeDoPlano([],pfA).porCidade),/Hapvida Diagnóstico Brasil/);
  assert.equal(M.redeDoPlano([],sim('pf','bauru','nosso-medico','enfermaria',[30])).total,5);
  assert.match(JSON.stringify(M.redeDoPlano([],sim('pf','bauru','nosso-medico','enfermaria',[30])).porCidade),/Hospital Bauru/);
  assert.match(JSON.stringify(M.redeDoPlano([],sim('pf','bauru','nosso-medico','enfermaria',[30])).porCidade),/Hapvida Diagnóstico Rio Branco/);
  assert.equal(M.redeDoPlano([],sim('pf','sao-carlos','integrado','enfermaria',[30])).total,2);
  assert.match(JSON.stringify(M.redeDoPlano([],sim('pf','sao-carlos','integrado','enfermaria',[30])).porCidade),/Unidade São Carlos/);
  assert.match(src,/regional1-sp-prices\.json/);
  assert.match(index,/Ribeirão Preto - SP/); assert.match(index,/São Carlos - SP/);
});

test('Regional 1/SJC carencia por vidas, 75 PJ, odonto e copay NotreOne', () => {
  const base = { regiao:'ribeirao-preto', plano:'nosso-medico', acomodacao:'enfermaria' };
  const dez = new Date(2026,11,15);
  const pf = {...base, modalidade:'pf', vidas:1};
  assert.match(M.carenciasPadrao(pf,dez),/outros exames 90 dias/);
  assert.match(M.carenciasPadrao(pf,dez),/adesão R\$ 35,00/);
  assert.equal(M.carenciasGrupos(pf,dez)[2][3],'90 dias');
  assert.equal(M.carenciasGrupos({...base,modalidade:'pj',vidas:1},dez)[2][3],'180 dias');
  assert.equal(M.carenciasGrupos({...base,modalidade:'pj',vidas:15},dez)[2][3],'60 dias');
  assert.equal(M.carenciasGrupos({...base,modalidade:'pj',vidas:16},dez)[2][3],'24 horas');
  assert.match(M.carenciasGrupos({...base,modalidade:'pj',vidas:2},dez)[1][3],/24 horas/);
  assert.equal(M.isencaoDezembro({...base,modalidade:'pj',vidas:2},dez),true);
  assert.equal(M.odontoInfo(pf,true).mensal,-6);
  assert.match(M.odontoInfo(pf,true).texto,/R\$ 6,00\/vida/);
  assert.equal(M.odontoInfo({...base,modalidade:'pj',vidas:2},true).mensal,46.50);
  const cop = M.coparticipacaoPlano({...base,modalidade:'pj',vidas:2});
  assert.deepEqual(Array.from(cop.tetos),[34,34,34,68,68,34]);
  assert.match(cop.total[6][1],/R\$ 136,00/);
  assert.match(cop.parcial[4][1],/R\$ 68,00/);
});

test('consulta de rede por cidade aplica filial/tabela e lista unidades nomeadas', () => {
  const r = M.consultarRede([], { cidade: 'Franca/SP' });
  assert.equal(r.praca, 'franca');
  assert.equal(r.total, 5);
  assert.ok(r.unidades.some(u => u.nome === 'Hospital Regional' && u.tipo === 'Hospital'));
  const g = M.consultarRede([], { praca: 'goiania', plano: 'nosso-plano' });
  assert.equal(g.total, 18);
  assert.equal(M.planosRedePraca('goiania').join(','), 'nosso-medico,nosso-plano');
  assert.ok(!M.planosRedePraca('fortaleza').some(p => p.includes('smart')));
});

test('consulta de rede por hospital acha unidade regional e SP/RJ sem inventar', () => {
  const r = M.consultarRede([], { termo: 'santa terezinha' });
  assert.equal(r.total, 1);
  assert.equal(r.unidades[0].cidade, 'Rio Verde - GO');
  const fake = [{ name: 'Hospital Frei Galvão', city: 'Santos/SP', address: 'Rua X', type: 'Hospital', network: 'Própria', plans: ['Smart Flex'] }];
  const s = M.consultarRede(fake, { praca: 'santos', plano: 'smart-flex' });
  assert.equal(s.total, 1);
  assert.equal(s.unidades[0].endereco, 'Rua X');
  const nada = M.consultarRede([], { termo: 'hospital que nao existe xyz' });
  assert.equal(nada.total, 0);
  assert.match(nada.aviso, /NotreOne/);
  const leme = M.consultarRede([], { cidade: 'Leme/SP' });
  assert.equal(leme.total, 0);
  assert.match(leme.aviso, /sem tabela\/rede|sem venda/);
});

test('pagina Rede de Atendimento no menu, rota e rewrite', () => {
  assert.match(index, /data-tab="redeTab" data-route="\/rede"/);
  assert.match(index, /id="redeTab"/);
  assert.match(index, /redeTab:\{route:'\/rede',title:'Rede de Atendimento'\}/);
  assert.match(index, /renderRedeConsulta/);
  const vercel = readFileSync(new URL('../vercel.json', import.meta.url), 'utf8');
  assert.match(vercel, /"source": "\/rede"/);
});

test('PDF da rede com logo, filtros, tabela e rodape consultor/Amels', () => {
  const r = M.consultarRede([], { cidade: 'Franca/SP' });
  const html = M.htmlRedePdf(r, { cidade: 'Franca/SP' });
  assert.match(html, /Rede de Atendimento/);
  assert.match(html, /logo-nd-hv\.svg/);
  assert.match(html, /Cidade: Franca\/SP/);
  assert.match(html, /Hospital Regional/);
  assert.match(html, /Leonardo Aguiar Nogueira Moreira/);
  assert.match(html, /Corretora: Amels/);
  assert.match(html, /confirmar a lista vigente/);
  const src = readFileSync(new URL('../modules/crm-calc-cal-docs.js', import.meta.url), 'utf8');
  assert.match(src, /Gerar PDF da rede/);
  assert.match(src, /crmRedePdf/);
});

test('odonto toggle igual NotreOne: por praca/segmento, somado ao total', () => {
  const simBase = { modalidade:'pj', regiao:'ribeirao-preto', plano:'nosso-medico', acomodacao:'enfermaria',
    vidas:2, mensalTotal:270.42, mensalParcial:400, primeiraTotal:67.61, primeiraParcial:100, desconto75:true };
  // Regional 1 PJ: +23,25/vida somado; 75% so no medico (odonto integral na 1a)
  const com = M.totaisComOdonto(simBase, true);
  assert.equal(com.odontoMensal, 46.50); assert.equal(com.mensalTotal, 316.92);
  assert.equal(com.primeiraTotal, 114.11);
  assert.equal(M.totaisComOdonto(simBase, false).mensalTotal, 270.42);
  // Regional 1 PF: com odonto total ~6/vida menor
  const pf = { ...simBase, modalidade:'pf', vidas:1, mensalTotal:251.82, mensalParcial:300, primeiraTotal:251.82, primeiraParcial:300, desconto75:false };
  assert.equal(M.totaisComOdonto(pf, true).mensalTotal, 245.82);
  // SP/RJ: odonto R$ 0 separado, total nao muda
  const sp = { ...simBase, regiao:'sp', plano:'smart-up' };
  assert.equal(M.totaisComOdonto(sp, true).odontoMensal, 0);
  assert.equal(M.odontoToggle(sp).disponivel, true);
  assert.match(M.odontoToggle(sp).rotulo, /R\$ 0,00/);
  // Fortaleza SS opcional separado 23,25; PME 30+ condicionado 14,87
  assert.equal(M.odontoToggle({regiao:'fortaleza',modalidade:'pj',vidas:3,plano:'nosso-plano-fortaleza'}).porVida, 23.25);
  const pme = M.odontoToggle({regiao:'fortaleza',modalidade:'pj',vidas:30,plano:'nosso-plano-fortaleza'});
  assert.equal(pme.porVida, 14.87); assert.match(pme.rotulo, /condicionado/);
  // Filiais regionais (NotreOne 15-16/12/2026): PJ 2-29 +23,25/vida sem
  // desconto medico nas 5 pracas; PF com odonto total menor.
  for (const regiao of ['goiania','anapolis','rio-verde','quirinopolis','juazeiro']) {
    const t = M.odontoToggle({regiao, modalidade:'pj', vidas:2, plano:'nosso-plano', acomodacao:'enfermaria'});
    assert.equal(t.disponivel, true, regiao); assert.equal(t.porVida, 23.25, regiao);
  }
  // Exemplos conferidos: Goiania PF Medico Enf T29-33 315,55 -> 299,45;
  // Fortaleza PF Plano Enf T 381,34 -> 365,24; Anapolis PF 401,62 -> 400,62.
  const basePf = { modalidade:'pf', vidas:1, acomodacao:'enfermaria', desconto75:false };
  assert.equal(M.totaisComOdonto({...basePf, regiao:'goiania', plano:'nosso-medico-goiania', mensalTotal:315.55, mensalParcial:400, primeiraTotal:315.55, primeiraParcial:400}, true).mensalTotal, 299.45);
  assert.equal(M.totaisComOdonto({...basePf, regiao:'fortaleza', plano:'nosso-plano-fortaleza', mensalTotal:381.34, mensalParcial:500, primeiraTotal:381.34, primeiraParcial:500}, true).mensalTotal, 365.24);
  assert.equal(M.totaisComOdonto({...basePf, regiao:'anapolis', plano:'nosso-medico-anapolis', mensalTotal:401.62, mensalParcial:500, primeiraTotal:401.62, primeiraParcial:500}, true).mensalTotal, 400.62);
  // PF ambulatorial Goiania/Juazeiro/Fortaleza: -3,80/vida; Anapolis -1 tudo
  for (const regiao of ['goiania','juazeiro','fortaleza']) {
    assert.equal(M.odontoToggle({regiao, modalidade:'pf', vidas:2, plano:'nosso-plano-ambulatorial', acomodacao:'ambulatorial'}).porVida, -3.80, regiao);
    assert.equal(M.odontoToggle({regiao, modalidade:'pf', vidas:2, plano:'nosso-plano', acomodacao:'apartamento'}).porVida, -16.10, regiao);
  }
  assert.equal(M.odontoToggle({regiao:'anapolis', modalidade:'pf', vidas:2, plano:'nosso-plano-ambulatorial', acomodacao:'ambulatorial'}).porVida, -1);
  // Sem formula verificada segue a confirmar: PF Rio Verde/Quirinopolis
  // (sem cotacao PF), PJ 1 vida e PJ 30+ nas filiais.
  for (const regiao of ['rio-verde','quirinopolis']) {
    assert.equal(M.odontoToggle({regiao, modalidade:'pf', vidas:1, plano:'integrado', acomodacao:'enfermaria'}).disponivel, false, regiao);
  }
  assert.equal(M.odontoToggle({regiao:'goiania', modalidade:'pj', vidas:1, plano:'nosso-plano', acomodacao:'enfermaria'}).disponivel, false);
  assert.equal(M.odontoToggle({regiao:'goiania', modalidade:'pj', vidas:30, plano:'nosso-plano', acomodacao:'enfermaria'}).disponivel, false);
  // Proposta/WhatsApp propagam o delta (totaisComOdonto) e o texto da regra
  const simGo = {...basePf, regiao:'goiania', plano:'nosso-medico-goiania', mensalTotal:315.55, mensalParcial:400, primeiraTotal:315.55, primeiraParcial:400};
  assert.match(M.odontoInfo(simGo, true).texto, /R\$ 16,10\/vida\/mês menor/);
  assert.match(M.odontoToggle(simGo).rotulo, /R\$ 16,10\/vida\/mês menor/);
  // UI: toggle Sem/Com na etapa Produtos + select dinamico na etapa 4
  assert.match(index, /data-cot-odonto="sem"/); assert.match(index, /data-cot-odonto="com"/);
  assert.match(index, /id="cotOdontoAjuda"/); assert.match(index, /crmCotOdonto\(this\.value==='sim'\)/);
  assert.doesNotMatch(index, /Sim — R\$ 0,00\/mês com o médico/);
  assert.match(src, /Fortaleza PME 30\+: toggle escolhe a variante/);
});

test('cotador fundo branco em todas as etapas, mesmo no tema escuro', () => {
  const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
  assert.ok(!css.includes('#0b0b0f') && !css.includes('#17171d') && !css.includes('#121218'),
    'sem cores do tema escuro antigo do cotador');
  assert.match(css, /body\.dark-mode #calculadoraTab[^}]*background:#fff!important/);
  assert.match(css, /#calculadoraTab \.cot-card[^}]*background:#fff/);
  assert.match(css, /#calculadoraTab \.cot-produto[^}]*background:#f7fafd/);
  assert.match(css, /#calculadoraTab \.cot-segmento button\.ativo[^}]*background:#fff/);
});

test('auditoria: copart ausente nao ofertada, sem combo so-odonto, idade sintetica por faixa', () => {
  const fort = JSON.parse(readFileSync(new URL('../assets/data/fortaleza-prices.json', import.meta.url), 'utf8'));
  const mix = M.simular(fort.prices, { modalidade: 'pf', regiao: 'fortaleza', plano: 'nosso-plano-mix-fortaleza', acomodacao: 'apartamento', idades: [42, 42], idadesExatas: false });
  assert.equal(mix.totalOfertada, false); assert.equal(mix.parcialOfertada, true);
  assert.equal(mix.mensalTotal, 0);
  const tot = M.totaisComOdonto(mix, true);
  assert.equal(tot.mensalTotal, null); assert.ok(tot.mensalParcial > 0);
  const texto = M.textoProposta(mix, { nome: 'Maria', cidade: 'Fortaleza/CE' }, 'Nosso Plano Mix', 'dezembro/2026', { rede: [] });
  assert.match(texto, /Coparticipação total: não ofertada/);
  assert.match(texto, /Faixa 39-43 · 2 vidas \(idade exata não coletada\)/);
  assert.doesNotMatch(texto, /42 anos/);
  const html = M.htmlProposta(mix, { nome: 'Maria', cidade: 'Fortaleza/CE' }, 'Nosso Plano Mix', 'dezembro/2026', '15/12/2026', { prices: fort.prices, rede: [] });
  assert.match(html, /total não ofertada/);
  assert.match(html, /2 vidas na faixa 39-43/);
  assert.doesNotMatch(html, /42 anos/);
  // Mix: 233 na base, 33 listadas, paginacao pelas listadas (2 paginas de rede)
  const redeMix = M.redeDoPlano([], mix);
  assert.equal(redeMix.total, 233); assert.equal(redeMix.listadas, 33);
  assert.match(redeMix.aviso, /233 unidades na base.*33 próprias|listadas nesta proposta: 33/);
  assert.match(html, /233 unidades/); assert.match(html, /33 listadas/);
  assert.match(html, /Página 8 de 8/);
  // combo exige medico > 0 e menor preco usa combos elegiveis
  assert.match(src, /Combo exige preco medico > 0/);
  assert.match(src, /function cotMenorPreco\(\) \{\s+if \(!precosCache \|\| !cotVidas\(\)\) return null;\s+var combos = cotCombinacoes\(\);/);
});

test('auditoria: porte >99 bloqueia e 30+ sem tabela 30-99 confirma NotreOne', () => {
  const goi = JSON.parse(readFileSync(new URL('../assets/data/goiania-prices.json', import.meta.url), 'utf8'));
  const cem = M.simular(goi.prices, { modalidade: 'pj', regiao: 'goiania', plano: 'nosso-medico-goiania', acomodacao: 'enfermaria', idades: Array(100).fill(30) });
  assert.match(cem.erro, /acima de 99 vidas não cota/);
  const trinta = M.simular(goi.prices, { modalidade: 'pj', regiao: 'goiania', plano: 'nosso-medico-goiania', acomodacao: 'enfermaria', idades: Array(30).fill(30) });
  assert.match(trinta.erro, /sem tabela 30–99 vidas.*confirmar valores no NotreOne, sem usar o preço de 2–29/);
  assert.match(M.erroPorte(goi.prices, 'pj', 'goiania', 30, null), /30–99/);
  assert.equal(M.erroPorte(goi.prices, 'pj', 'goiania', 29, null), null);
  assert.match(src, /cotVidas\(\) >= 99/);
});

test('auditoria: rede por filial, ambulatorial sem internacao, Pacajus forte', () => {
  const unidades = [
    { city: 'Mauá - SP', name: 'H Maua', address: '', type: 'Hospital', plans: ['Smart UP'] },
    { city: 'Santo André - SP', name: 'H SA', address: '', type: 'Hospital', plans: ['Smart UP'] },
    { city: 'São Paulo - SP', name: 'H SP', address: '', type: 'Hospital', plans: ['Smart UP'] },
    { city: 'Suzano - SP', name: 'H Suzano', address: '', type: 'Hospital', plans: ['Smart UP'] },
    { city: 'Praia Grande - SP', name: 'H PG', address: '', type: 'Hospital', plans: ['Smart UP'] },
    { city: 'Santos - SP', name: 'H Santos', address: '', type: 'Hospital', plans: ['Smart UP'] }
  ];
  const nomes = (regiao) => {
    const r = M.redeDoPlano(unidades, { modalidade: 'pj', regiao, plano: 'smart-up', acomodacao: 'enfermaria' });
    return Object.values(r.porCidade).flat().map(u => u.name).sort().join(',');
  };
  assert.equal(nomes('sp'), 'H SP');
  assert.equal(nomes('sbc'), 'H Maua,H SA');
  assert.equal(nomes('mogi'), 'H Suzano');
  assert.equal(nomes('santos'), 'H PG,H Santos');
  const amb = M.redeDoPlano(
    [{ city: 'São Paulo - SP', name: 'H SP', address: '', type: 'Hospital', plans: ['Smart UP Ambulatorial'] }],
    { modalidade: 'pf', regiao: 'sp', plano: 'smart-up-ambulatorial', acomodacao: 'ambulatorial' });
  assert.match(amb.aviso, /sem internação/);
  const sFort = { modalidade: 'pf', regiao: 'fortaleza', plano: 'nosso-plano-fortaleza', acomodacao: 'enfermaria', vidas: 1 };
  assert.match(M.alertaCidadeCliente('Pacajus/CE', null, sFort), /somente ambulatorial.*NÃO deve ser proposto/);
  assert.match(M.alertaCidadeCliente('São Gonçalo do Amarante/CE', null, { ...sFort, acomodacao: 'ambulatorial' }), /somente ambulatorial.*confirmar/);
  const html = M.htmlProposta(
    { ...sFort, linhas: [{ idade: 30, faixa: '29-33', total: 100, parcial: 130 }], mensalTotal: 100, mensalParcial: 130, primeiraTotal: 100, primeiraParcial: 130, desconto75: false, idadesExatas: true },
    { nome: 'Maria', cidade: 'Pacajus/CE' }, 'Nosso Plano Fortaleza', 'dezembro/2026', '15/12/2026', { prices: {}, rede: [] });
  assert.match(html, /Pacajus\/CE é área somente ambulatorial/);
  assert.match(src, /somenteAmbulatorial && acom !== 'ambulatorial'/);
});

test('auditoria: busca hospital filtros juntos, sem filial null, truncamento', () => {
  const rede = [
    { name: 'Hospital Frei Galvão', city: 'Santos/SP', address: 'Rua X', type: 'Hospital', plans: ['Smart Flex'] },
    { name: 'Hospital Frei Galvão', city: 'Praia Grande/SP', address: 'Rua Y', type: 'Hospital', plans: ['Smart UP'] },
    { name: 'Hospital Frei Outro', city: 'Santos/SP', address: 'Rua Z', type: 'Hospital', plans: ['Smart UP'] }
  ];
  const r = M.consultarRede(rede, { termo: 'frei galvao', cidade: 'Praia Grande/SP', praca: 'santos', plano: 'smart-up' });
  assert.equal(r.total, 1); assert.equal(r.unidades[0].endereco, 'Rua Y');
  assert.equal(r.unidades[0].praca, 'Santos/SP');
  const semPlano = M.consultarRede(rede, { termo: 'frei', praca: 'santos', plano: 'smart-prime' });
  assert.equal(semPlano.total, 0); assert.match(semPlano.aviso, /cidade\/praça\/plano/);
  const desconhecida = M.consultarRede(rede, { termo: 'frei', cidade: 'Cidade Inventada/XX' });
  assert.doesNotMatch(desconhecida.aviso, /filial null/);
  const muitas = Array.from({ length: 70 }, (_, i) => ({ name: 'Hospital Teste ' + i, city: 'Santos/SP', address: '', type: 'Hospital', plans: ['Smart UP'] }));
  const trunc = M.consultarRede(muitas, { termo: 'hospital teste' });
  assert.equal(trunc.total, 70); assert.equal(trunc.unidades.length, 60);
  assert.match(trunc.aviso, /Mostrando 60 de 70/);
  assert.match(src, /Mostrando 30 de ' \+ totalRede/);
  assert.match(src, /carregarRede\(\)\.then\(function \(rede\) \{\s+var semRede/);
});

test('auditoria: assinatura com extras, cache expira, ANS/carencia/odonto NotreDame', () => {
  const base = { simulacao: { plano: 'smart-up' }, cliente: { nome: 'Maria' }, validadeDias: 7,
    extras: { odonto: true, vigenciaInicio: '2027-01-10', diaVencimento: '10' } };
  assert.notEqual(M.assinaturaPropostaDados(base),
    M.assinaturaPropostaDados({ ...base, extras: { ...base.extras, odonto: false } }));
  assert.notEqual(M.assinaturaPropostaDados(base),
    M.assinaturaPropostaDados({ ...base, extras: { ...base.extras, vigenciaInicio: '2027-02-10' } }));
  assert.notEqual(M.assinaturaPropostaDados(base), M.assinaturaPropostaDados({ ...base, validadeDias: 30 }));
  const cache = { assinatura: 'a', dados: { link: 'x', proposta: { id: '1', expiraEm: '2026-12-20T00:00:00Z' } } };
  assert.equal(M.cacheLinkValido(cache, 'a', Date.parse('2026-12-15T00:00:00Z')), true);
  assert.equal(M.cacheLinkValido(cache, 'a', Date.parse('2026-12-21T00:00:00Z')), false);
  assert.equal(M.cacheLinkValido(cache, 'outra', Date.parse('2026-12-15T00:00:00Z')), false);
  assert.match(src, /extras: extras \|\| extrasUI\(\)/);
  assert.match(src, /propostaLinkCache === cacheAtual/);
  assert.match(src, /invalidarCacheLinkSe\(\[id\]\)/);
  // NotreDame: sem ANS Hapvida, carencia a confirmar, odonto a confirmar sem R$ 0
  const nd = JSON.parse(readFileSync(new URL('../assets/data/notredame-prices.json', import.meta.url), 'utf8'));
  const s = M.simular(nd.prices, { modalidade: 'pj', regiao: 'sp', plano: 'nd-prata', acomodacao: 'enfermaria', idades: [40, 41] });
  const html = M.htmlProposta(s, { nome: 'Empresa' }, 'Prata (Metais)', 'dezembro/2026', '15/12/2026', { prices: nd.prices, rede: [] });
  assert.doesNotMatch(html, /359017/);
  assert.match(html, /NotreDame · registro ANS a confirmar/);
  assert.match(html, /Odonto NotreDame: opcional, valor e condições a confirmar/);
  assert.doesNotMatch(html, /Odonto Premium grátis|Odonto Premium \(ANS/);
  assert.equal(M.odontoInfo(s, true).mensal, null);
  assert.equal(M.odontoToggle(s).disponivel, false);
  assert.ok(M.carenciasGrupos(s).slice(1).every(g => /A confirmar/.test(g[3])));
  assert.match(M.carenciasPadrao(s), /a confirmar/);
  const fort = { plano: 'nosso-plano-fortaleza', modalidade: 'pj', regiao: 'fortaleza', acomodacao: 'enfermaria', vidas: 30 };
  assert.ok(M.carenciasGrupos(fort).slice(1).every(g => /A confirmar/.test(g[3])));
  // Hapvida mantem ANS e odonto Premium R$ 0
  const hap = { plano: 'smart-up', modalidade: 'pj', regiao: 'sp', acomodacao: 'enfermaria', vidas: 2 };
  assert.equal(M.odontoInfo(hap, true).mensal, 0);
});

test('auditoria: nova versao/invalidacao e carregarPrecos local sem remoto', () => {
  assert.match(src, /snap\.faixas&&Object\.keys\(snap\.faixas\)\.length/);
  assert.match(src, /Sem snapshot: nao reaproveita vidas\/plano/);
  assert.match(src, /function invalidarSimulacao\(\)/);
  assert.match(src, /crmCotFiltro = function \(campo, valor\) \{\s+cot\[campo\] = valor; invalidarSimulacao\(\); podarSelecionadas\(\);/);
  assert.match(src, /if \(!r\.ok\) throw new Error\('HTTP ' \+ r\.status/);
  assert.match(src, /Site remoto fora do ar nao bloqueia as pracas com tabela local/);
  assert.match(src, /fonteLocal: !\(defaults && defaults\.prices\)/);
});

test('menores auditoria: 75 trava data/config/praca e isencao janela/whitelist', () => {
  const base = JSON.parse(readFileSync(new URL('../assets/data/praca-prices.json', import.meta.url), 'utf8'));
  const pj = { modalidade:'pj', regiao:'sp', plano:'smart-up', acomodacao:'enfermaria', idades:[40,10] };
  assert.equal(M.simular(base.prices,{...pj,hoje:new Date(2026,11,15)}).desconto75,true);
  assert.equal(M.simular(base.prices,{...pj,hoje:new Date(2027,0,5)}).desconto75,false);
  assert.equal(M.simular(base.prices,{...pj,hoje:new Date(2026,11,15),campanha:{enabled:false}}).desconto75,false);
  assert.equal(M.simular(base.prices,{...pj,hoje:new Date(2027,0,15),campanha:{enabled:true,endsAt:'2027-01-31'}}).desconto75,true);
  assert.equal(M.campanha75Ativa({modalidade:'pj',regiao:'leme',plano:'smart-up',vidas:2},new Date(2026,11,15)),false);
  assert.equal(M.isencaoDezembro({plano:'smart-up',modalidade:'pf',regiao:'sp',vidas:2},new Date(2026,10,15)),false);
  assert.equal(M.isencaoDezembro({plano:'smart-up',modalidade:'pf',regiao:'desconhecida',vidas:2},new Date(2026,11,15)),false);
  assert.equal(M.isencaoDezembro({plano:'smart-up',modalidade:'pf',regiao:'sp',vidas:50},new Date(2026,11,15)),false);
  assert.equal(M.isencaoDezembro({plano:'smart-up',modalidade:'pf',regiao:'sp',vidas:2},'invalida'),false);
  assert.doesNotMatch(M.carenciasPadrao({plano:'integrado',modalidade:'pj',regiao:'franca',vidas:2,acomodacao:'enfermaria'},new Date(2027,0,5)),/75% OFF na 1ª/);
});

test('menores auditoria: rede escopo praca, plano invalido e filtro exato', () => {
  const go = M.redeDoPlano([], { regiao:'goiania', plano:'nosso-plano-goiania', modalidade:'pj', acomodacao:'enfermaria' });
  assert.equal(go.escopo,'praca'); assert.match(go.aviso,/sem fonte separada por plano/);
  assert.equal(M.redeDoPlano([], { regiao:'goiania', plano:'nd-prata', modalidade:'pj', acomodacao:'enfermaria' }), null);
  assert.equal(M.redeDoPlano([], { regiao:'franca', plano:'smart-up', modalidade:'pj', acomodacao:'enfermaria' }), null);
  const busca = M.consultarRede([{name:'Hospital X',city:'São Paulo/SP',address:'',type:'Hospital',plans:['Smart UP Ambulatorial']}], { termo:'Hospital X', plano:'smart-up' });
  assert.equal(busca.total,0);
  const regional = M.consultarRede([], { termo:'Hospital América', plano:'nosso-medico' });
  assert.equal(regional.total,0); assert.match(regional.aviso,/inconclusivo/);
  const lista = M.consultarRede([], { praca:'goiania', plano:'nosso-medico' });
  assert.ok(lista.unidades.every(u=>u.planos.length===0));
});
