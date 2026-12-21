// Auditoria de botoes: nenhum handler inline aponta para funcao
// inexistente, nenhum botao estatico fica sem acao e todo modal
// referenciado existe. Pega regressao de "botao que nao funciona".
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const modulos = readdirSync(new URL('../modules', import.meta.url))
  .filter(f => f.endsWith('.js'))
  .map(f => readFileSync(new URL(`../modules/${f}`, import.meta.url), 'utf8'));
const tudo = [html, ...modulos].join('\n');

test('todo handler inline chama funcao definida', () => {
  const definidas = new Set([
    ...tudo.matchAll(/function\s+([A-Za-z_$][\w$]*)\s*\(/g),
  ].map(m => m[1]));
  for (const m of tudo.matchAll(/(?:window|global)\.([A-Za-z_$][\w$]*)\s*=/g)) definidas.add(m[1]);
  for (const m of tudo.matchAll(/(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:function|\()/g)) definidas.add(m[1]);
  const builtins = new Set(['if', 'for', 'while', 'return', 'confirm', 'alert', 'prompt',
    'parseInt', 'parseFloat', 'Number', 'String', 'Boolean', 'setTimeout', 'clearTimeout',
    'encodeURIComponent', 'decodeURIComponent', 'function']);
  const faltando = new Set();
  for (const m of tudo.matchAll(/on(?:click|change|input|submit|keyup|keydown|blur|focus)="([^"]*)"/g)) {
    for (const fn of m[1].matchAll(/(?<![\w$.])([A-Za-z_$][\w$]*)\s*\(/g)) {
      if (!definidas.has(fn[1]) && !builtins.has(fn[1])) faltando.add(fn[1]);
    }
  }
  assert.deepEqual([...faltando], []);
});

test('nenhum botao estatico sem acao (onclick, submit, modal ou listener)', () => {
  const semAcao = [];
  for (const m of html.matchAll(/<button([^>]*)>([\s\S]*?)<\/button>/g)) {
    const attrs = m[1];
    if (/onclick=|data-bs-|type="submit"/.test(attrs)) continue;
    const id = attrs.match(/id="([^"]+)"/)?.[1];
    if (id && (tudo.includes(`getElementById('${id}')`) || tudo.includes(`getElementById("${id}")`))) continue;
    // Abas de tarefas: ligadas por delegacao no init.
    if (/data-view=/.test(attrs) && tudo.includes('#tarefaSubTabs .nav-link')) continue;
    semAcao.push(attrs.trim().slice(0, 80));
  }
  assert.deepEqual(semAcao, []);
});

test('ids unicos e alvos de modal existentes', () => {
  const ids = [...html.matchAll(/(?<![-\w])id="([^"]+)"/g)].map(m => m[1]);
  const duplicados = ids.filter((id, i) => ids.indexOf(id) !== i);
  assert.deepEqual([...new Set(duplicados)], []);
  const alvos = [...html.matchAll(/data-bs-target="#([^"]+)"/g)].map(m => m[1]);
  assert.deepEqual(alvos.filter(a => !ids.includes(a)), []);
});

test('equipe: revogar/recusar sem window.confirm (dois cliques no botao)', () => {
  const equipe = readFileSync(new URL('../modules/crm-equipe.js', import.meta.url), 'utf8');
  assert.ok(!equipe.includes('window.confirm('));
  assert.match(equipe, /confirmarDoisCliques\(btn, 'Confirmar revogação do convite\?'/);
  assert.match(equipe, /action: 'invite-revoke', inviteId: inviteId/);
});
