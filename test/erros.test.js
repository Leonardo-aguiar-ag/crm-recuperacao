import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
await import('../modules/crm-erros.js');
const { mensagemErroAmigavel } = globalThis.CRMErros;

test('erros tecnicos viram mensagem amigavel em portugues', () => {
  assert.match(mensagemErroAmigavel({ code: 'permission-denied', message: 'Missing or insufficient permissions.' }), /Acesso recusado/);
  assert.match(mensagemErroAmigavel({ code: 'unavailable', message: 'The service is currently unavailable.' }), /indisponível ou sem conexão/);
  assert.match(mensagemErroAmigavel({ code: 'not-found', message: 'No document to update' }), /não encontrado/);
  assert.match(mensagemErroAmigavel(new Error('Failed to fetch')), /indisponível ou sem conexão/);
  assert.match(mensagemErroAmigavel(new Error('FirebaseError: something exploded')), /Algo não saiu/);
  assert.match(mensagemErroAmigavel(null, 'salvar'), /Não foi possível salvar/);
  for (const e of [{ code: 'internal', message: 'INTERNAL' }, new Error('TypeError: x is not a function')]) {
    assert.doesNotMatch(mensagemErroAmigavel(e), /INTERNAL|TypeError|Firebase/);
  }
});

test('mensagem propria ja em portugues e preservada', () => {
  assert.equal(mensagemErroAmigavel(new Error('Informe senha atual.')), 'Informe senha atual.');
  assert.equal(mensagemErroAmigavel(new Error('Mínimo 6 caracteres.')), 'Mínimo 6 caracteres.');
  assert.equal(mensagemErroAmigavel(new Error('Não consegui carregar os dados do painel agora.')), 'Não consegui carregar os dados do painel agora.');
});

test('nenhum toast mostra e.message cru nos fluxos principais', () => {
  for (const file of ['index.html', 'modules/crm-tags.js', 'modules/crm-enhancements.js', 'modules/crm-site-hapvida.js']) {
    const src = fs.readFileSync(new URL('../' + file, import.meta.url), 'utf8');
    assert.doesNotMatch(src, /(?:showToast|toast)\([^)]*?(?:e|error|err)\.message/, file);
    assert.doesNotMatch(src, /esc\(e\.message\)/, file);
  }
  const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.ok(html.includes('modules/crm-erros.js'));
});
