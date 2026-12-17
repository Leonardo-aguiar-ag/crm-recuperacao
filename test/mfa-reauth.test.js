import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const html = fs.readFileSync(path.join(process.cwd(), 'index.html'), 'utf8');

test('hint MFA ativado só aparece com segundo fator cadastrado', () => {
  assert.match(html, /enrolledFactors/);
  assert.match(html, /Código do autenticador ATIVADO/);
  assert.match(html, /Código do autenticador DESATIVADO/);
});

test('reautenticação MFA segue o provedor da sessão com fallback Google', () => {
  assert.match(html, /signInProvider/);
  assert.match(html, /provedorSessao==='google\.com'/);
  assert.match(html, /reauthenticateWithPopup/);
  assert.match(html, /A senha não conferiu\. Quer confirmar pelo Google/);
  assert.doesNotMatch(html, /if\(provedores\.includes\('password'\)\)\{const senha=window\.prompt/);
});

test('erro MFA é específico, sem mensagem genérica de login', () => {
  assert.match(html, /Senha incorreta na confirmação do MFA/);
  assert.match(html, /Código do autenticador inválido ou expirado/);
  assert.match(html, /provedor MFA não está ativado no Firebase/);
  const erro = html.slice(html.indexOf('function erroMfa'), html.indexOf('async function reautenticarParaMfa'));
  assert.doesNotMatch(erro, /mensagemErroLogin/);
});

test('cadastro TOTP via REST: compat não expõe TotpMultiFactorGenerator', () => {
  // Causa 17/12: firebase-auth-compat 10.12.2 não tem TotpMultiFactorGenerator
  // nem getMultiFactorResolver (TOTP só no SDK modular) -> TypeError sem code.
  assert.doesNotMatch(html, /firebase\.auth\.TotpMultiFactorGenerator/);
  assert.doesNotMatch(html, /firebase\.auth\.getMultiFactorResolver/);
  assert.match(html, /identitytoolkit\.googleapis\.com\/v2\/accounts\/mfaEnrollment:/);
  assert.match(html, /totpEnrollmentInfo:\{\}/);
  assert.match(html, /totpVerificationInfo:\{sessionInfo:/);
  assert.match(html, /sharedSecretKey/);
  assert.match(html, /otpauth:\/\/totp\//);
});

test('erro MFA mostra o código Firebase/REST para diagnóstico do dono', () => {
  assert.match(html, /\(código: '\+code\+'\)/);
  assert.match(html, /auth\/second-factor-already-in-use/);
  assert.match(html, /auth\/maximum-second-factor-count-exceeded/);
  assert.match(html, /UNVERIFIED_EMAIL':'auth\/unverified-email'/);
  assert.match(html, /OPERATION_NOT_ALLOWED':'auth\/operation-not-allowed'/);
});

test('login com segundo fator resolve pelo SDK modular', () => {
  assert.match(html, /firebasejs\/10\.12\.2\/firebase-auth\.js/);
  assert.match(html, /getMultiFactorResolver\(m\.auth/);
  assert.match(html, /assertionForSignIn\(hint\.uid/);
});

test('script inline principal tem sintaxe válida (login não morre em silêncio)', () => {
  // Regressão 17/12: parêntese sobrando em erroMfa derrubava o script
  // inteiro e o clique em "Entrar com Google" não fazia nada.
  const scripts = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].map(m => m[1]);
  assert.ok(scripts.length >= 1);
  for (const code of scripts) assert.doesNotThrow(() => new Function(code));
  assert.match(html, /onclick="googleLogin\(\)"/);
  assert.match(html, /function googleLogin\(\)/);
  // Login Google atual: popup modular sincrono no clique (redirect
  // perdia o resultado no retorno, 17/12); compat nao e primeiro fator.
  assert.match(html, /mPronto\.signInWithPopup\(mPronto\.auth,providerDe\(mPronto\)\)/);
  assert.ok(!html.includes('auth.signInWithRedirect'), 'compat nao inicia login Google');
});

test('dono escolhe a autenticacao e se usa o codigo (17/12)', () => {
  // Tela de login: Google ou e-mail/senha, sem forcar caminho.
  assert.match(html, /Escolha como entrar: e-mail e senha ou Google/);
  assert.match(html, /Entrar com e-mail e senha/);
  assert.match(html, /Entrar com Google/);
  assert.match(html, /só é pedido se você tiver ativado o MFA no Meu Perfil/);
  // Desativar/remove o autenticador com confirmacao + reautenticacao.
  assert.match(html, /Desativar código \(remover autenticador\)/);
  assert.match(html, /async function desativarMfaAdmin\(\)/);
  assert.match(html, /_mfaRest\('withdraw',\{idToken,mfaEnrollmentId:fator\.uid\}\)/);
  assert.match(html, /Desativar o código do autenticador\?/);
  // Cancelar o codigo volta ao login sem loop, com saida clara.
  assert.match(html, /Código cancelado\. Você voltou à tela de login/);
  // Regras nao exigem segundo fator: MFA e escolha, dono-only intacto.
  const rules = fs.readFileSync(path.join(process.cwd(), 'firebase/firestore.rules'), 'utf8');
  assert.doesNotMatch(rules, /role\(\) == 'admin' && hasSecondFactor/);
  assert.match(rules, /function isAdmin\(\) \{\s*return signedIn\(\) && role\(\) == 'admin';/);
});
