import test from 'node:test';
import assert from 'node:assert/strict';
await import('../modules/crm-login.js');
const { mensagemErroLogin, deveUsarRedirect, navegadorEmbutido, acessoPermitido, MENSAGEM_SEM_ACESSO } = globalThis.CRMLogin;

test('erro de MFA/internal-error nao mostra mensagem tecnica crua', () => {
  const msg = mensagemErroLogin({ code: 'auth/internal-error', message: 'Firebase: Error (auth/internal-error).' });
  assert.ok(!msg.includes('Firebase') && !msg.includes('auth/') && !msg.includes('MFA'));
  assert.match(msg, /conta pessoal cadastrada/);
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


test('internal-error orienta escolher a conta pessoal cadastrada', () => {
  const msg = mensagemErroLogin({ code: 'auth/internal-error' });
  assert.match(msg, /conta pessoal cadastrada/);
  assert.ok(!msg.includes('@'));
});

test('CRM só para o dono: sem perfil cadastrado o acesso é recusado', () => {
  assert.equal(acessoPermitido(true), true);
  assert.equal(acessoPermitido(false), false);
  assert.equal(acessoPermitido(undefined), false);
  assert.match(MENSAGEM_SEM_ACESSO, /não tem acesso ao CRM/);
  assert.match(MENSAGEM_SEM_ACESSO, /conta pessoal cadastrada/);
});


test('API só do dono: sem token Firebase válido é 401', async () => {
  const { requireOwner } = await import('../lib/firebase-auth.js');
  await assert.rejects(() => requireOwner({ headers: {} }), e => e.statusCode === 401);
});
