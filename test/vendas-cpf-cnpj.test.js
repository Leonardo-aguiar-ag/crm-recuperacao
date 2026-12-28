import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');

test('vendas: coluna CPF nao cai para CNPJ e CNPJ tem coluna propria', () => {
  assert.match(html, /id="pesquisaTable"[^>]*min-width:1320px/);
  assert.match(html, /data-col="cpfTitular"[^>]*>CPF<\/th><th data-col="cnpjTitular"[^>]*>CNPJ<\/th>/);
  assert.match(html, /white-space:nowrap">\$\{_celulaDocumento\(c,11\)\}/);
  assert.match(html, /white-space:nowrap">\$\{_celulaDocumento\(c,14\)\}/);
  assert.match(html, /_celulaDocumento\(c,11\)/);
  assert.match(html, /_celulaDocumento\(c,14\)/);
  assert.doesNotMatch(html, /formatarDocumento\(c\.cpfTitular\|\|c\.cnpjTitular\)/);
});

test('documento por tamanho: legado trocado nao mistura CPF com CNPJ', () => {
  const m = html.match(/function _documentosCliente\(c\)\{[\s\S]*?function _documentoColuna\(c,tamanho\)\{[\s\S]*?return '-';\}/);
  assert.ok(m, 'helper _documentoColuna existe');
  const formatarDocumento = (d) => d;
  const fn = new Function('formatarDocumento', `${m[0]}; return _documentoColuna;`)(formatarDocumento);
  // PJ: CPF da pessoa + CNPJ da empresa, cada um na sua coluna
  const pj = { cpfTitular: '11122233344', cnpjTitular: '11222333000144' };
  assert.equal(fn(pj, 11), '11122233344');
  assert.equal(fn(pj, 14), '11222333000144');
  // Sem CPF cadastrado: coluna CPF fica vazia, nunca mostra o CNPJ
  assert.equal(fn({ cpfTitular: '', cnpjTitular: '11222333000144' }, 11), '-');
  assert.equal(fn({ cpfTitular: '', cnpjTitular: '11222333000144' }, 14), '11222333000144');
  // Legado com CNPJ gravado no campo CPF: vai para a coluna CNPJ
  assert.equal(fn({ cpfTitular: '11222333000144', cnpjTitular: '' }, 11), '-');
  assert.equal(fn({ cpfTitular: '11222333000144', cnpjTitular: '' }, 14), '11222333000144');
});

test('ficha PJ: CPF do titular continua visivel e CNPJ so persiste em PJ', () => {
  assert.match(html, /if\(cpf\)cpf\.style\.display='';/);
  assert.match(html, /cnpjTitular:document\.getElementById\('cTipoCliente'\)\.value==='PJ'/);
});

test('campos legados cpf/searchCpf/cpf_cnpj/cnpj aparecem na coluna certa', () => {
  const m = html.match(/function _documentosCliente\(c\)\{[\s\S]*?function _documentoColuna\(c,tamanho\)\{[\s\S]*?return '-';\}/);
  const fn = new Function('formatarDocumento', `${m[0]}; return _documentoColuna;`)((d) => d);
  assert.equal(fn({ cpf: '11122233344', cnpj: '11222333000144' }, 11), '11122233344');
  assert.equal(fn({ searchCpf: '11122233344' }, 11), '11122233344');
  assert.equal(fn({ cpf_cnpj: '11222333000144' }, 11), '-');
  assert.equal(fn({ cpf_cnpj: '11222333000144' }, 14), '11222333000144');
});

test('salvar ficha sincroniza a pagina da tabela (currentDocs nao fica stale)', () => {
  assert.match(html, /function _sincronizarPaginaClientes\(id,dados\)/);
  assert.match(html, /_sincronizarPaginaClientes\(id,cleanData\)/);
  assert.match(html, /clientesPaginacao\.currentDocs\.unshift/);
  assert.match(html, /\.\.\._documentosCliente\(c\)/);
});
