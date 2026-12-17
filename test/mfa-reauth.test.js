import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const html = fs.readFileSync(path.join(process.cwd(), 'index.html'), 'utf8');

test('hint MFA ativado só aparece com segundo fator cadastrado', () => {
  assert.match(html, /logoutHint\.style\.display=enabled\?'block':'none'/);
  assert.match(html, /enrolledFactors/);
  assert.match(html, /MFA ainda não cadastrado nesta conta/);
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
