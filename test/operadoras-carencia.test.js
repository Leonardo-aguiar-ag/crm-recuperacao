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
  assert.match(index, /crm-operadoras-carencia\.js\?v=20261228-cce/);
});

test('CCE cópia total especial PF/SS 2026: 17 marcadas sem duplicar', () => {
  const cce = dados.filter((r) => r[6]);
  assert.equal(dados.length, 666);
  assert.equal(cce.length, 17);
  assert.ok(cce.every((r) => r[6] === 'CCE cópia total especial PF/SS 2026' && r[7] === r[0] && r[8] === '31/12/2026'));
  assert.deepEqual(cce.map((r) => r[0]).sort((a, b) => a - b),
    [338, 383, 395, 396, 397, 398, 401, 402, 403, 404, 405, 406, 407, 408, 409, 410, 411]);
  assert.equal(buscar('CCE', dados).filter((r) => r[6]).length, 17);
  assert.ok(buscar('KLINI', dados).some((r) => r[0] === 396 && r[2] === '422029' && r[6]));
  assert.equal(buscar('422029', dados).find((r) => r[0] === 396)[7], 396);
  assert.match(modulo, /CCE cópia total especial/);
});

test('filtro e coluna Tipo separam CCE de aproveitamento comum', () => {
  assert.match(modulo, /data-filtro-carencia="cce"/);
  assert.match(modulo, /data-filtro-carencia="comum"/);
  assert.match(modulo, /Aproveitamento comum/);
  assert.match(modulo, /<th>Tipo<\/th>/);
});
