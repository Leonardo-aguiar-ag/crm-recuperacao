import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

// Preenchimento automatico da nova proposta (23/12/2026): digitar nome,
// CPF ou telefone reconhece lead/cliente da base escopada e puxa os dados;
// sugestao nao expoe CPF/e-mail; vinculo sem duplicar cliente.

const modulo = fs.readFileSync(new URL('../modules/crm-proposta-autocomplete.js', import.meta.url), 'utf8');
const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const equipe = fs.readFileSync(new URL('../lib/equipe.js', import.meta.url), 'utf8');

function carregar() {
  const window = { leadsData: [], clients: [] };
  const document = {
    readyState: 'complete',
    getElementById: () => null,
    addEventListener() {}
  };
  vm.runInNewContext(modulo, { window, document, setTimeout: () => 0, clearTimeout() {} });
  return window.crmPropostaAutocomplete;
}

const lead = {
  id: 'lead1', nome: 'Maria Exemplo', telefone: '+5511934152666',
  email: 'maria@exemplo.com', cpf: '12345678901', cidade: 'São Paulo',
  uf: 'SP', status: 'Em Negociação', origem: 'Tráfego Pago', obs: 'Quer família'
};
const cliente = {
  id: 'cli1', nomeTitular: 'João Exemplo', telefoneTitular: '(21) 98765-4321',
  emailTitular: 'joao@exemplo.com', cpfTitular: '98765432100',
  dataNascimento: '1990-05-10', tipoCliente: 'PF', praca: 'Rio de Janeiro',
  status: 'Implantado', modalidadePlano: 'Smart Up', qtdVidas: 3,
  numeroProposta: '999', valorComDesconto: 500
};

test('reconhece por nome sem acento, prefixo primeiro', () => {
  const ac = carregar();
  const base = { leads: [lead], clients: [cliente] };
  assert.equal(ac.buscarCandidatos('maria', 'nome', base)[0].id, 'lead1');
  assert.equal(ac.buscarCandidatos('joao', 'nome', base)[0].id, 'cli1');
  assert.equal(ac.buscarCandidatos('exemplo', 'nome', base).length, 2);
  assert.equal(ac.buscarCandidatos('x', 'nome', base).length, 0);
  assert.equal(ac.buscarCandidatos('ninguem', 'nome', base).length, 0);
});

test('reconhece por CPF parcial e completo, sem expor na sugestao', () => {
  const ac = carregar();
  const base = { leads: [lead], clients: [cliente] };
  const achado = ac.buscarCandidatos('123.456', 'cpf', base)[0];
  assert.equal(achado.id, 'lead1');
  assert.equal(ac.buscarCandidatos('98765432100', 'cpf', base)[0].id, 'cli1');
  assert.ok(!JSON.stringify({ ...achado, registro: undefined }).includes('12345678901'));
  assert.ok(!JSON.stringify({ ...achado, registro: undefined }).includes('maria@exemplo.com'));
});

test('reconhece por telefone em qualquer formato, com/sem 9o digito', () => {
  const ac = carregar();
  const base = { leads: [lead], clients: [cliente] };
  for (const formato of ['+55 11 93415-2666', '5511934152666', '(11) 93415-2666', '11 3415-2666', '93415-2666']) {
    assert.equal(ac.buscarCandidatos(formato, 'telefone', base)[0]?.id, 'lead1', formato);
  }
  assert.equal(ac.buscarCandidatos('21 8765-4321', 'telefone', base)[0]?.id, 'cli1');
  assert.equal(ac.mascararTelefone('+5511934152666'), '(11) ••••-2666');
});

test('lead e cliente da mesma pessoa viram uma sugestao com os dois vinculos', () => {
  const ac = carregar();
  const mesmoCliente = { ...cliente, id: 'cli9', nomeTitular: 'Maria Exemplo', telefoneTitular: '11934152666', cpfTitular: '12345678901' };
  const achados = ac.buscarCandidatos('maria', 'nome', { leads: [lead], clients: [mesmoCliente] });
  assert.equal(achados.length, 1);
  assert.equal(achados[0].tipo, 'cliente');
  assert.equal(achados[0].leadId, 'lead1');
  assert.equal(achados[0].clienteOrigemId, 'cli9');
});

test('preenchimento do lead puxa dados sem inventar campo', () => {
  const ac = carregar();
  const candidato = ac.buscarCandidatos('maria', 'nome', { leads: [lead], clients: [] })[0];
  const valores = ac.montarPreenchimento(candidato);
  assert.equal(valores.cNomeTitular, 'Maria Exemplo');
  assert.equal(valores.cTelefoneTitular, '(11) 93415-2666');
  assert.equal(valores.cEmailTitular, 'maria@exemplo.com');
  assert.equal(valores.cCpfTitular, '123.456.789-01');
  assert.equal(valores.cPraca, 'São Paulo');
  assert.equal(valores.cAnotacoes, 'Quer família');
  assert.ok(!('cNumeroProposta' in valores));
});

test('preenchimento do cliente nao traz numero/status/valor da proposta antiga', () => {
  const ac = carregar();
  const candidato = ac.buscarCandidatos('joao', 'nome', { leads: [], clients: [cliente] })[0];
  const valores = ac.montarPreenchimento(candidato);
  assert.equal(valores.cNomeTitular, 'João Exemplo');
  assert.equal(valores.cDataNascimento, '1990-05-10');
  assert.equal(valores.cModalidadePlano, 'Smart Up');
  assert.equal(valores.cQtdVidas, '3');
  assert.ok(!('cNumeroProposta' in valores));
  assert.ok(!('cStatus' in valores));
  assert.ok(!('cValorComDesconto' in valores));
});

test('ligacao no CRM: script, vinculo no salvamento e whitelist do servidor', () => {
  assert.ok(html.includes('/modules/crm-proposta-autocomplete.js'));
  assert.ok(html.includes('leadId:window._crmPropostaVinculo?.leadId'));
  assert.ok(html.includes('clienteOrigemId:window._crmPropostaVinculo?.clienteOrigemId'));
  assert.ok(equipe.includes("'leadId','clienteOrigemId'"));
});
