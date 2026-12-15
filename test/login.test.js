import test from 'node:test';
import assert from 'node:assert/strict';
await import('../modules/crm-login.js');
const { mensagemErroLogin, deveUsarRedirect, navegadorEmbutido } = globalThis.CRMLogin;

test('erro de MFA/internal-error nao mostra mensagem tecnica crua', () => {
  const msg = mensagemErroLogin({ code: 'auth/internal-error', message: 'Firebase: Error (auth/internal-error).' });
  assert.ok(!msg.includes('Firebase') && !msg.includes('auth/') && !msg.includes('MFA'));
  assert.match(msg, /conta cadastrada/);
});

test('conta/senha errada: mensagem amigavel sem revelar e-mail cadastrado', () => {
  for (const code of ['auth/invalid-credential', 'auth/wrong-password', 'auth/user-not-found']) {
    const msg = mensagemErroLogin({ code });
    assert.match(msg, /não conferem/);
    assert.ok(!msg.includes('@'));
  }
});

test('popup bloqueado/ambiente sem suporte cai para redirect; cancelado nao', () => {
  assert.equal(deveUsarRedirect({ code: 'auth/popup-blocked' }), true);
  assert.equal(deveUsarRedirect({ code: 'auth/operation-not-supported-in-this-environment' }), true);
  assert.equal(deveUsarRedirect({ code: 'auth/popup-closed-by-user' }), false);
  assert.equal(deveUsarRedirect({ code: 'auth/invalid-credential' }), false);
  assert.match(mensagemErroLogin({ code: 'auth/popup-closed-by-user' }), /fechada/);
});

test('detecta navegador embutido (WhatsApp/Instagram/Facebook)', () => {
  assert.equal(navegadorEmbutido('Mozilla/5.0 WhatsApp/2.24'), true);
  assert.equal(navegadorEmbutido('Mozilla/5.0 Instagram 300.0'), true);
  assert.equal(navegadorEmbutido('Mozilla/5.0 (Linux; Android 14) Chrome/130 Mobile'), false);
});
