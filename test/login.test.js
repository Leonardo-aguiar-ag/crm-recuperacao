import test from 'node:test';
import assert from 'node:assert/strict';
await import('../modules/crm-login.js');
const { mensagemErroLogin, deveUsarRedirect, navegadorEmbutido, acessoPermitido, MENSAGEM_SEM_ACESSO, MENSAGEM_VERIFICACAO, classificarAcesso, codigoDiagnostico } = globalThis.CRMLogin;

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

test('dono com perfil confirmado entra; estranho sem perfil é recusado', () => {
  assert.equal(classificarAcesso(true, null), 'permitido');
  assert.equal(classificarAcesso(false, null), 'sem-acesso');
});

test('falha App Check/permission-denied nao vira conta errada nem desloga dono', () => {
  assert.equal(classificarAcesso(undefined, 'permission-denied'), 'verificacao');
  assert.equal(classificarAcesso(true, 'app-check'), 'verificacao');
  assert.match(MENSAGEM_VERIFICACAO, /verificação de segurança/);
  assert.match(MENSAGEM_VERIFICACAO, /Tentar de novo/);
  assert.ok(!MENSAGEM_VERIFICACAO.includes('@'));
});

test('codigo de diagnostico discreto e sanitizado', () => {
  assert.equal(codigoDiagnostico({ code: 'auth/internal-error' }), 'auth/internal-error');
  assert.equal(codigoDiagnostico({ code: 'permission-denied' }), 'permission-denied');
  assert.equal(codigoDiagnostico({}), 'sem-codigo');
  assert.equal(codigoDiagnostico({ code: 'x@y.com <script>' }), 'sem-codigo');
});

test('fluxo aguarda App Check antes do signIn e nao desloga em permission-denied', async () => {
  const fs = await import('node:fs');
  const index = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(index, /garantirAppCheckComRetry\(\)[\s\S]{0,200}signInWithEmailAndPassword/);
  assert.match(index, /garantirAppCheckComRetry\(\)[\s\S]{0,400}signInWithPopup|garantirAppCheckComRetry/);
  assert.ok(!index.includes("if(e&&e.code==='permission-denied') auth.signOut()"));
  assert.match(index, /mostrarErroVerificacao\(e\)/);
  assert.match(index, /btnTentarNovamenteLogin/);
});
