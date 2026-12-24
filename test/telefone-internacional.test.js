import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { telefoneValido, classificarImportacao } from '../lib/tecnico-seguranca.js';
import { telefoneValidoGrupo, gruposDuplicados } from '../lib/duplicados.js';

// Telefone internacional no cadastro (24/12/2026): +244 923 359 890
// (Angola) era recusado. BR continua igual; lixo continua recusado.

const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');

function funcaoDoHtml(nome) {
  const inicio = html.indexOf(`function ${nome}(`);
  assert.ok(inicio >= 0, nome);
  let profundidade = 0;
  for (let i = html.indexOf('{', inicio); i < html.length; i++) {
    if (html[i] === '{') profundidade++;
    if (html[i] === '}' && --profundidade === 0) return html.slice(inicio, i + 1);
  }
  throw new Error(nome);
}
const ctx = {};
vm.runInNewContext(
  `${funcaoDoHtml('_normalizarTelefone')};${funcaoDoHtml('formatarTelefoneFichaLead')};`
  + 'this.normalizar=_normalizarTelefone;this.formatar=formatarTelefoneFichaLead;', ctx);
const normalizar = ctx.normalizar;

test('cadastro aceita Angola com e sem +', () => {
  assert.equal(normalizar('+244 923 359 890'), '+244923359890');
  assert.equal(normalizar('244 923 359 890'), '+244923359890');
  assert.equal(normalizar('244923359890'), '+244923359890');
  assert.equal(normalizar('+351 912 345 678'), '+351912345678');
});

test('BR com/sem 55 continua igual (inclusive DDD 55)', () => {
  assert.equal(normalizar('(11) 93415-2666'), '+5511934152666');
  assert.equal(normalizar('11934152666'), '+5511934152666');
  assert.equal(normalizar('+55 11 93415-2666'), '+5511934152666');
  assert.equal(normalizar('5511934152666'), '+5511934152666');
  assert.equal(normalizar('11 3415-2666'), '+551134152666');
  assert.equal(normalizar('(55) 99999-1234'), '+5555999991234');
});

test('lixo continua recusado', () => {
  for (const v of ['', '123', '923359890', '+244 123', '11111111111',
    '+012345678', 'telefone123456', '2449233598901234', '+55 11 123']) {
    assert.equal(normalizar(v), '', v);
  }
});

test('mascara da ficha nao trunca internacional nem quebra BR', () => {
  const campo = { value: '+244 923 359 890' };
  ctx.formatar(campo);
  assert.equal(normalizar(campo.value), '+244923359890');
  const semMais = { value: '244923359890' };
  ctx.formatar(semMais);
  assert.equal(normalizar(semMais.value), '+244923359890');
  const br = { value: '11934152666' };
  ctx.formatar(br);
  assert.equal(br.value, '(11) 93415-2666');
  const brDdi = { value: '+5511934152666' };
  ctx.formatar(brDdi);
  assert.equal(brDdi.value, '+55 (11) 93415-2666');
});

function carregarBusca(leads) {
  const modulo = fs.readFileSync(
    new URL('../modules/crm-global-search.js', import.meta.url), 'utf8');
  const window = { leadsData: leads, clients: [], tarefas: [] };
  vm.runInNewContext(modulo, {
    window, document: { getElementById: () => null },
    setTimeout: () => 0, clearTimeout() {}
  });
  return window.crmGlobalSearch;
}

test('busca acha internacional exato e BR segue igual', () => {
  const busca = carregarBusca([
    { id: 'ao', nome: 'Cliente Angola', telefone: '+244923359890', status: 'Novo' },
    { id: 'br', nome: 'Cliente BR', telefone: '+5511934152666', status: 'Novo' }
  ]);
  for (const termo of ['+244 923 359 890', '244923359890']) {
    const r = busca.buscarLocal(termo);
    assert.equal(r.length, 1, termo);
    assert.equal(r[0].leadId, 'ao', termo);
  }
  assert.equal(busca.buscarLocal('(11) 93415-2666')[0].leadId, 'br');
  assert.equal(busca.buscarLocal('5511934152666')[0].leadId, 'br');
  assert.equal(busca.formatarTelefone('+244923359890'), '+244 923 359 890');
  assert.equal(busca.formatarTelefone('+5511934152666'), '(11) 93415-2666');
  assert.deepEqual([...busca.prefixosTelefone('+244923359890')], ['244923359890']);
});

test('importacao e duplicados aceitam internacional sem misturar BR', () => {
  assert.equal(telefoneValido('+244 923 359 890'), true);
  assert.equal(telefoneValido('244923359890'), true);
  assert.equal(telefoneValido('(11) 93415-2666'), true);
  assert.equal(telefoneValido('123'), false);
  const linhas = classificarImportacao(
    [{ nome: 'A', telefone: '+244 923 359 890' },
     { nome: 'B', telefone: '244923359890' },
     { nome: 'C', telefone: '123' }], []);
  assert.deepEqual(linhas.map(l => l.classe), ['novo', 'duplicado', 'erro']);
  assert.equal(telefoneValidoGrupo('+244923359890'), '244923359890');
  assert.equal(telefoneValidoGrupo('+5511934152666'), '11934152666');
  assert.equal(telefoneValidoGrupo('123'), '');
  const grupos = gruposDuplicados([
    { id: '1', telefone: '+244923359890' },
    { id: '2', telefone: '244 923 359 890' },
    { id: '3', telefone: '+5511934152666' }]);
  assert.equal(grupos.length, 1);
  assert.equal(grupos[0].telefone, '244923359890');
});
