import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  atrasoSegundos, normalizarEmail, chaveTentativas, estadoTentativas,
  registrarFalha, registrarSucesso, categoriaFalha, RETENCAO_MS,
} from '../lib/login-seguranca.js';
await import('../modules/crm-login.js');
const CRMLogin = globalThis.CRMLogin;

test('atraso progressivo com teto temporario de 10 min', () => {
  assert.equal(atrasoSegundos(0), 0);
  assert.equal(atrasoSegundos(1), 0);
  assert.equal(atrasoSegundos(2), 0);
  assert.equal(atrasoSegundos(3), 30);
  assert.equal(atrasoSegundos(4), 60);
  assert.equal(atrasoSegundos(5), 120);
  assert.equal(atrasoSegundos(6), 300);
  assert.equal(atrasoSegundos(7), 600);
  assert.equal(atrasoSegundos(100), 600); // nunca permanente
});

test('chave conta+IP: atacante em outro IP nao trava o dono', () => {
  const a = chaveTentativas('Dono@Exemplo.com ', '1.2.3.4', 'segredo-de-teste-123456');
  const b = chaveTentativas('dono@exemplo.com', '5.6.7.8', 'segredo-de-teste-123456');
  assert.equal(a.contaHash, b.contaHash);
  assert.notEqual(a.docId, b.docId);
  assert.ok(!a.docId.includes('@') && !a.docId.includes('1.2.3.4'));
});

test('falha registra agregado sem senha/email/IP crus e bloqueia temporario', () => {
  const agora = 1_000_000_000_000;
  let doc = null;
  const base = { contaHash: 'c'.repeat(64), ipHash: 'i'.repeat(64), ownerUid: 'dono', metodo: 'email', categoria: 'credencial' };
  for (let i = 0; i < 3; i++) doc = registrarFalha(doc, base, agora + i * 1000);
  assert.equal(doc.falhasNaJanela, 3);
  assert.equal(estadoTentativas(doc, agora + 2000).permitido, false);
  assert.ok(estadoTentativas(doc, agora + 2000).aguardarSegundos <= 30);
  assert.equal(estadoTentativas(doc, agora + 2000 + 31_000).permitido, true);
  const texto = JSON.stringify(doc);
  assert.ok(!texto.includes('@') && !/senha|password/i.test(texto));
  assert.equal(doc.expiraEmMs, agora + 2000 + RETENCAO_MS);
});

test('janela de 15 min reseta contagem; sucesso zera', () => {
  const agora = 1_000_000_000_000;
  const base = { contaHash: 'c', ipHash: 'i', ownerUid: 'dono', metodo: 'email', categoria: 'credencial' };
  let doc = registrarFalha(null, base, agora);
  doc = registrarFalha(doc, base, agora + 16 * 60 * 1000);
  assert.equal(doc.falhasNaJanela, 1);
  doc = registrarSucesso(doc, base, agora + 17 * 60 * 1000);
  assert.equal(doc.falhasNaJanela, 0);
  assert.equal(doc.bloqueadoAteMs, 0);
  assert.equal(doc.totalSucessos, 1);
});

test('categoria de falha nao distingue usuario inexistente de senha errada', () => {
  assert.equal(categoriaFalha('auth/user-not-found'), 'credencial');
  assert.equal(categoriaFalha('auth/wrong-password'), 'credencial');
  assert.equal(normalizarEmail(' nao-e-email '), '');
});

test('mensagem generica igual para user-not-found/wrong-password/user-disabled', () => {
  const msgs = ['auth/user-not-found', 'auth/wrong-password', 'auth/invalid-credential', 'auth/user-disabled']
    .map(code => CRMLogin.mensagemErroLogin({ code }));
  assert.ok(msgs.every(m => m === msgs[0]));
  assert.ok(!msgs[0].includes('@'));
});

test('atraso local progressivo e mensagem de aguardar', () => {
  const agora = 1_000_000_000_000;
  let estado = null;
  for (let i = 0; i < 3; i++) estado = CRMLogin.registrarFalhaLocal(estado, agora);
  assert.equal(CRMLogin.aguardarLocalSegundos(estado, agora), 30);
  assert.match(CRMLogin.mensagemAguardar(30), /30 segundos/);
  assert.match(CRMLogin.mensagemAguardar(600), /10 minutos/);
});

test('index: sem codigo tecnico no erro, sem QR externo, MFA local', () => {
  const index = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.ok(!index.includes('api.qrserver.com'));
  assert.ok(!index.includes("+' (código: '+codigo+')'") || index.includes('mostrarErroVerificacao'));
  const mostrarErro = index.match(/function mostrarErroLogin\(e\)\{[^}]*\}/)?.[0] || '';
  assert.ok(!mostrarErro.includes('codigo'));
  assert.match(index, /\/api\/login-seguranca/);
  assert.match(index, /window\.qrcode\(0,'M'\)/);
  assert.match(index, /secretKey/);
  assert.ok(!index.includes("'+uri+'</p>'"));
});

test('regras: login_tentativas leitura so dono, escrita cliente negada', () => {
  const rules = fs.readFileSync(new URL('../firebase/firestore.rules', import.meta.url), 'utf8');
  assert.match(rules, /match \/login_tentativas\/\{id\}/);
  assert.match(rules, /resource\.data\.ownerUid == uid\(\)/);
  assert.match(rules, /allow create, update, delete: if false;/);
});

test('api recusa payload com senha e sucesso exige token', () => {
  const api = fs.readFileSync(new URL('../api/login-seguranca.js', import.meta.url), 'utf8');
  assert.match(api, /'senha' in body/);
  assert.match(api, /requireFirebaseUser/);
  assert.ok(!api.includes('body.senha') && !api.includes('body.password'));
});
