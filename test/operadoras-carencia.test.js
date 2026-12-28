import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const dados = JSON.parse(fs.readFileSync(new URL('../modules/operadoras-carencia-dados.json', import.meta.url), 'utf8'));
const index = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const modulo = fs.readFileSync(new URL('../modules/crm-operadoras-carencia.js', import.meta.url), 'utf8');

// Carrega só a lógica de busca do módulo (sem DOM).
const janela = {};
new Function('window', modulo)(janela);
const buscar = janela.__crmOperadorasCarenciaBusca;

test('base tem 666 operadoras com código e nome', () => {
  assert.equal(dados.length, 666);
  assert.ok(dados.every((r) => Number.isInteger(r[0]) && r[1]));
  assert.equal(dados.filter((r) => r[2]).length, 351);
});

test('busca por nome, código e ANS encontra a Plena', () => {
  for (const termo of ['PLENA', 'plena saude', '364', '348830']) {
    const res = buscar(termo, dados);
    assert.ok(res.some((r) => r[0] === 364 && r[2] === '348830'), termo);
  }
  assert.equal(buscar('364', dados)[0][0], 364);
  assert.equal(buscar('348830', dados)[0][0], 364);
});

test('operadora inexistente e termo vazio não retornam nada', () => {
  assert.deepEqual(buscar('OPERADORA QUE NAO EXISTE XYZ', dados), []);
  assert.deepEqual(buscar('', dados), []);
  assert.deepEqual(buscar('PREVINA', dados), []);
});

test('aba encaixada no menu, rota e carregamento do módulo', () => {
  assert.match(index, /data-tab="operadorasTab" data-route="\/operadoras-carencia"/);
  assert.match(index, /id="operadorasTab"/);
  assert.match(index, /operadorasTab:\{route:'\/operadoras-carencia'/);
  assert.match(index, /renderOperadorasCarencia/);
  assert.match(index, /crm-operadoras-carencia\.js\?v=20261228-operadoras-carencia/);
});
