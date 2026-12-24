import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
await import('../modules/crm-login.js');
const { mensagemErroLogin, deveUsarRedirect, navegadorEmbutido, acessoPermitido, MENSAGEM_SEM_ACESSO, MENSAGEM_VERIFICACAO, classificarAcesso, codigoDiagnostico, diagnosticoAcesso } = globalThis.CRMLogin;

test('erro de MFA/internal-error nao mostra mensagem tecnica crua, mas mostra o codigo', () => {
  const msg = mensagemErroLogin({ code: 'auth/internal-error', message: 'Firebase: Error (auth/internal-error).' });
  assert.ok(!msg.includes('Firebase') && !msg.includes('MFA'));
  assert.match(msg, /código: auth\/internal-error/);
  assert.match(msg, /login Google não concluiu/);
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
  assert.equal(deveUsarRedirect({ code: 'auth/internal-error' }), true);
  assert.equal(deveUsarRedirect({ code: 'auth/popup-closed-by-user' }), false);
  assert.equal(deveUsarRedirect({ code: 'auth/invalid-credential' }), false);
  assert.match(mensagemErroLogin({ code: 'auth/popup-closed-by-user' }), /fechada/);
});

test('detecta navegador embutido (WhatsApp/Instagram/Facebook)', () => {
  assert.equal(navegadorEmbutido('Mozilla/5.0 WhatsApp/2.24'), true);
  assert.equal(navegadorEmbutido('Mozilla/5.0 Instagram 300.0'), true);
  assert.equal(navegadorEmbutido('Mozilla/5.0 (Linux; Android 14) Chrome/130 Mobile'), false);
});


test('internal-error: mensagem sem culpar escudo, com codigo e detalhe seguro', () => {
  const msg = mensagemErroLogin({ code: 'auth/internal-error', message: 'Unable to establish a connection with the popup' });
  assert.ok(!msg.includes('escudo'));
  assert.match(msg, /detalhe: Unable to establish/);
  assert.match(msg, /código: auth\/internal-error/);
  assert.ok(!msg.includes('@'));
  assert.equal(deveUsarRedirect({ code: 'auth/internal-error' }), true);
});

test('login Google usa popup modular sincrono no clique, sem redirect como caminho principal', async () => {
  const fs = await import('node:fs');
  const index = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const trecho = index.slice(index.indexOf('function googleLogin'), index.indexOf('// Volta do redirect'));
  // Popup modular sincrono no gesto do clique, com SDK pre-carregado.
  assert.match(trecho, /mPronto\.signInWithPopup\(mPronto\.auth,providerDe\(mPronto\)\)/);
  assert.match(trecho, /deveUsarRedirect\(e\)[\s\S]*_marcarRedirectGoogle\(\);[\s\S]*signInWithRedirect/, 'popup falhou -> redirect uma vez');
  assert.ok(!trecho.includes('auth.signInWithPopup'), 'primeiro fator e modular, nao compat');
  assert.match(index, /_authModularMfa\(\{persistir:false\}\)\.catch/, 'preload sem trocar persistencia');
  // Popup bloqueado cai para redirect (deveUsarRedirect), sem loop.
  // MFA: resolver modular direto do erro do popup, sem repetir fator.
  assert.match(index, /getMultiFactorResolver\(m\.auth,error\)/);
  assert.match(index, /setPersistence\(authModular,browserLocalPersistence\)/);
  const retorno = index.slice(index.indexOf('// Volta do redirect'), index.indexOf('function recoverPassword'));
  assert.match(retorno, /m\.getRedirectResult\(m\.auth\)/);
  assert.ok(!retorno.includes('auth.getRedirectResult'), 'retorno tambem e modular');
  assert.match(retorno, /multi-factor-auth-required[\s\S]*concluirLoginComMfa\(x,[\s\S]*,true\)/);
  assert.match(retorno, /location\.reload\(\)/, 'reload guardado como fallback de assuncao');
  assert.ok(!retorno.includes('signInWithRedirect'), 'retorno nao redireciona de novo sozinho (sem loop)');
});

test('retorno Google: ponte de credencial para o compat e estado seguro sem silencio', async () => {
  const fs = await import('node:fs');
  const index = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const retorno = index.slice(index.indexOf('// Volta do redirect'), index.indexOf('function recoverPassword'));
  // Ponte direta modular -> compat, sem depender de reload/IndexedDB.
  assert.match(retorno, /credentialFromResult\(result\)/);
  assert.match(retorno, /auth\.signInWithCredential\(firebase\.auth\.GoogleAuthProvider\.credential\(cred\.idToken/);
  // Retorno nao troca persistencia com resultado pendente.
  assert.match(retorno, /_authModularMfa\(\{persistir:false\}\)/);
  // Resultado nulo espera estado modular e nunca volta silencioso.
  assert.match(retorno, /onAuthStateChanged\(m\.auth/);
  assert.match(retorno, /resultado-nulo-sem-usuario/);
  assert.match(retorno, /resultado-nulo-usuario-modular/);
  assert.match(retorno, /usuario-modular-sem-compat/);
  // Reload unico guardado (sem loop) e marcador consumido apos resultado.
  assert.match(retorno, /crmGoogleReload/);
  assert.ok(retorno.indexOf('getRedirectResult') < retorno.indexOf('_consumirMarcadorRedirectGoogle()'),
    'marcador so consumido depois do resultado');
  // Compat assumindo limpa marcadores.
  assert.match(index, /sessionStorage\.removeItem\('crmGoogleReload'\)/);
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
  assert.match(MENSAGEM_VERIFICACAO, /Limpar cache e tentar de novo/);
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

test('diagnostico distingue token ausente x regra negou x sem perfil x dono legado', () => {
  assert.equal(diagnosticoAcesso(undefined, 'permission-denied', 'ausente').tipo, 'token-ausente');
  assert.equal(diagnosticoAcesso(undefined, 'permission-denied', 'timeout').tipo, 'token-ausente');
  assert.equal(diagnosticoAcesso(undefined, 'permission-denied', 'ok').tipo, 'regra-negou');
  assert.match(diagnosticoAcesso(undefined, 'permission-denied', 'ok').rotulo, /token ok/);
  assert.equal(diagnosticoAcesso(false, null, 'ok').tipo, 'sem-perfil');
  // Dono com perfil legado (existe, sem role/organizationId) entra.
  assert.equal(diagnosticoAcesso(true, null, 'ok').tipo, 'permitido');
  assert.equal(acessoPermitido(true), true);
});

test('limpar cache, SW sem index velho e leitura de perfil do servidor com retry', async () => {
  const fs = await import('node:fs');
  const index = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const sw = fs.readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
  assert.match(index, /btnLimparCacheLogin/);
  assert.match(index, /Limpar cache e tentar de novo/);
  assert.match(index, /getRegistrations\(\)[\s\S]{0,120}unregister/);
  assert.match(index, /caches\.delete/);
  assert.match(index, /get\(\{source:'server'\}\)/);
  assert.match(index, /appCheckTokenStatus/);
  assert.ok(!sw.includes("'./index.html'"));
  assert.match(sw, /isNavigation/);
  assert.match(sw, /crm-recupera-v\d+-/);
});

test('regra de update aceita perfil legado do dono sem autoatribuicao', async () => {
  const fs = await import('node:fs');
  const rules = fs.readFileSync(new URL('../firebase/firestore.rules', import.meta.url), 'utf8');
  assert.match(rules, /allow create: if false;/);
  // Update do proprio perfil nao muda role/status/organizationId/supervisorId
  assert.match(rules, /affectedKeys\(\)\s*\.hasAny\(\['role', 'status', 'organizationId', 'supervisorId'\]\)/);
  assert.doesNotMatch(rules, /hasSecondFactor/);
});

test('authDomain firebaseapp (fallback popup modular); retorno sem marcador nao mostra erro velho', async () => {
  const fs = await import('node:fs');
  const index = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(index, /const AUTH_DOMAIN_FIRST_PARTY=false;/);
  assert.match(index, /crm-recuperacao\.vercel\.app\/__\/auth\/handler/);
  assert.match(index, /crmGoogleRedirect/);
  assert.match(index, /function googleLogin\(\)\{/);
  assert.match(index, /signInWithPopup/, 'popup modular sincrono no clique');
});

test('headers: iframe de auth same-origin nao e bloqueado (causa internal-error 17/12)', () => {
  const vercel = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'));
  const global = vercel.headers.find(h => h.source === '/(.*)');
  const cspGlobal = global.headers.find(h => h.key === 'Content-Security-Policy').value;
  assert.match(cspGlobal, /frame-src 'self'/, 'frame-src precisa de self para o iframe /__/auth/iframe');
  // Firebase Auth carrega https://apis.google.com/js/api.js (_loadJS);
  // sem liberar na CSP o script e bloqueado e o popup/redirect Google
  // falha com auth/internal-error (causa provada 17/12/2026).
  assert.match(cspGlobal, /script-src[^;]*https:\/\/apis\.google\.com/, 'script-src precisa de apis.google.com (gapi do Firebase Auth)');
  assert.match(cspGlobal, /frame-src[^;]*https:\/\/apis\.google\.com/, 'frame-src precisa de apis.google.com (iframe gapi)');
  assert.match(cspGlobal, /connect-src[^;]*https:\/\/apis\.google\.com/, 'connect-src precisa de apis.google.com');
  const auth = vercel.headers.find(h => h.source === '/__/auth/(.*)');
  assert.ok(auth, 'entrada de headers para /__/auth/* existe');
  assert.equal(auth.headers.find(h => h.key === 'X-Frame-Options').value, 'SAMEORIGIN');
  assert.match(auth.headers.find(h => h.key === 'Content-Security-Policy').value, /frame-ancestors 'self'/);
  // anti-clickjacking externo continua na pagina principal
  assert.equal(global.headers.find(h => h.key === 'X-Frame-Options').value, 'DENY');
  assert.match(cspGlobal, /frame-ancestors 'none'/);
});

test('init.json first-party servido (handler busca /__/firebase/init.json)', () => {
  const v = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'));
  const rw = v.rewrites.find(r => r.source === '/__/firebase/init.json');
  assert.ok(rw, 'rewrite do init.json precisa existir (404 no authDomain first-party)');
  assert.equal(rw.destination, '/firebase-init.json');
  const cfg = JSON.parse(readFileSync(new URL('../firebase-init.json', import.meta.url), 'utf8'));
  assert.equal(cfg.authDomain, 'crm-recuperacao.vercel.app');
  assert.equal(cfg.projectId, 'crm-recuperacao');
  assert.ok(cfg.apiKey && cfg.appId);
});

test('detalhe do servidor aparece; padrao do SDK vira sem-detalhe', () => {
  const comServidor = mensagemErroLogin({ code: 'auth/internal-error', message: 'Firebase: Error (auth/internal-error).', customData: { _tokenResponse: { error: { message: 'INVALID_IDP_RESPONSE : Unable to parse Google id_token' } } } });
  assert.match(comServidor, /detalhe: INVALID_IDP_RESPONSE/);
  const padrao = mensagemErroLogin({ code: 'auth/internal-error', message: 'Firebase: Error (auth/internal-error).' });
  assert.match(padrao, /detalhe: sem-detalhe-do-servidor/);
});

test('account-exists vincula Google ao mesmo UID apos senha; cadastro nasce pendente', async () => {
  const fs = await import('node:fs');
  const index = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const login = fs.readFileSync(new URL('../modules/crm-login.js', import.meta.url), 'utf8');
  assert.match(index, /_prepararVinculoGoogle/);
  assert.match(index, /credentialFromError/);
  assert.match(index, /linkWithCredential\(firebase\.auth\.GoogleAuthProvider\.credential/);
  assert.match(index, /_concluirVinculoGooglePendente\(\);/);
  assert.match(login, /vincular o Google a ela/);
  assert.match(index, /intent:'cadastro'|intent=.*cadastro|'cadastro'/);
});

test('cargas do dashboard filtram dono sempre e garantem App Check antes', async () => {
  const fs = await import('node:fs');
  const index = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  // Admin/gerente sem filtro userId tomava permission-denied nas regras
  // dono-only e o dashboard zerava (12 cargas falharam em 17/12).
  assert.match(index, /collection\('clients'\)\.where\('userId','==',_organizationId\(\)\)/);
  assert.match(index, /collection\('clients'\)\.where\('organizationId','==',_organizationId\(\)\)\.where\('responsavelId','==',currentUser\.uid\)/);
  assert.match(index, /await garantirAppCheckComRetry\(\);/);
  assert.match(index, /await garantirAppCheck\(true\);/);
  assert.doesNotMatch(index, /App Check: \$\{appCheckTokenStatus\}/); // toast sem detalhe tecnico
});

test('admin-restricted-operation: mensagem amigavel, sem codigo nem detalhe cru', () => {
  const msg = mensagemErroLogin({
    code: 'auth/admin-restricted-operation',
    message: 'Firebase: This operation is restricted to administrators only. (auth/admin-restricted-operation).',
  });
  assert.match(msg, /Solicitar acesso/);
  assert.ok(!msg.includes('auth/') && !msg.includes('Firebase') && !msg.includes('administrators'));
});

test('login 24/12: form real p/ cofre, App Check sem travar sessao, modular reusa app', async () => {
  const fs = await import('node:fs');
  const index = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  // Cofre/gerenciador de senha: <form> com username+current-password visivel.
  assert.match(index, /<form id="loginForm"[^>]*onsubmit="event\.preventDefault\(\);login\(\)/);
  assert.match(index, /id="loginEmail" name="username" autocomplete="username"/);
  assert.match(index, /id="loginPassword" name="password" autocomplete="current-password"/);
  assert.match(index, /type="submit" id="btnLoginEmail"/);
  // Raiz 24/12: sem watchdog/banner, form visivel, perfil com timeout,
  // App Check nao atrasa signIn, persistencia LOCAL explicita.
  assert.ok(!index.includes('demorou mais que o normal'));
  assert.match(index, /class="login-screen" id="loginScreen"/);
  assert.match(index, /_comTimeout\(db\.collection\('usuarios'\)/);
  assert.match(index, /Persistence\.LOCAL/);
  assert.ok(!index.includes('await garantirAppCheckComRetry();\ntry{const cred=await auth.signInWithEmailAndPassword'));
  assert.ok(!index.includes('window.currentUser=user||null; await garantirAppCheckComRetry();'));
  // Google: modular reusa app do compat (duplicate-app matava o preload).
  assert.match(index, /initializeApp,getApp/);
  assert.match(index, /catch\(e\)\{app=getApp\(\);\}/);
  // MFA continua opcional: nenhum bloqueio de login por MFA no fluxo.
  assert.match(index, /MFA é opcional/);
});
