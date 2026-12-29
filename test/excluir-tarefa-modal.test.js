import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const sw = readFileSync(new URL('../sw.js', import.meta.url), 'utf8');

test('excluir tarefa: modal próprio _confirmar, sem confirm nativo', () => {
  const fn = html.match(/async function excluirTarefa\(id\)\{[\s\S]*?\n\}/)?.[0] || '';
  assert.ok(fn, 'excluirTarefa encontrada');
  assert.doesNotMatch(fn, /(?<!_)\bconfirm\(/);
  assert.match(fn, /await _confirmar\(`Excluir a tarefa/);
  assert.match(fn, /'Excluir'\)/);
});

test('excluir tarefa: os dois caminhos chamam excluirTarefa', () => {
  assert.match(html, /onclick="excluirTarefa\('\$\{t\.id\}'\)"/); // lixeira da Lista
  assert.match(html, /btnExcluirTarefa'\)\?\.addEventListener\('click'/); // modal Editar
});

test('excluir tarefa: SW bumpado', () => {
  const _swV = sw.match(/crm-recupera-v(\d+)-/); assert.ok(_swV && Number(_swV[1]) >= 127, 'SW bumpado (v127+)');
});
