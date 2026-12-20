import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  chaveIp, criarLimitador, responderSeLimitado,
  corpoMuitoGrande, objetoSimples, logSeguranca,
} from '../lib/http-security.js';
import { validateSiteLead } from '../lib/site-lead.js';

const reqIp = ip => ({ headers: { 'x-forwarded-for': `${ip}, 10.0.0.1` } });

test('rate-limit: limita apos o teto, com Retry-After, e janela renova', () => {
  const lim = criarLimitador({ limite: 3, janelaMs: 60000 });
  const chave = chaveIp(reqIp('203.0.113.9'), 'teste');
  assert.equal(chave.includes('203'), false, 'chave nao guarda IP cru');
  for (let i = 0; i < 3; i++) assert.equal(lim.consumir(chave, 1000).limitado, false);
  const estourado = lim.consumir(chave, 2000);
  assert.equal(estourado.limitado, true);
  assert.ok(estourado.retryAfterSegundos >= 58 && estourado.retryAfterSegundos <= 60);
  // outro IP nao e afetado; janela nova libera
  assert.equal(lim.consumir(chaveIp(reqIp('198.51.100.2'), 'teste'), 2000).limitado, false);
  assert.equal(lim.consumir(chave, 61001).limitado, false);
});

test('responderSeLimitado: 429 + Retry-After so quando limitado', () => {
  const headers = {}; let status = 0; let corpo = null;
  const res = { setHeader: (k, v) => { headers[k] = v; } };
  const sendJson = (r, s, b) => { status = s; corpo = b; };
  assert.equal(responderSeLimitado(res, { limitado: false }, sendJson), false);
  assert.equal(status, 0);
  assert.equal(responderSeLimitado(res, { limitado: true, retryAfterSegundos: 42 }, sendJson), true);
  assert.equal(status, 429);
  assert.equal(headers['Retry-After'], '42');
  assert.equal(corpo.error, 'rate_limited');
});

test('corpoMuitoGrande e objetoSimples', () => {
  assert.equal(corpoMuitoGrande({ a: 'x'.repeat(100) }, 50), true);
  assert.equal(corpoMuitoGrande({ a: 'x' }, 50), false);
  assert.equal(corpoMuitoGrande('x'.repeat(51), 50), true);
  assert.equal(corpoMuitoGrande(null, 50), false);
  assert.equal(objetoSimples({}), true);
  assert.equal(objetoSimples([]), false);
  assert.equal(objetoSimples('x'), false);
  assert.equal(objetoSimples(null), false);
});

test('logSeguranca: allowlist descarta PII e campos extras', () => {
  const linhas = [];
  logSeguranca({
    evento: 'auth_falha', endpoint: 'site-lead', status: 401, motivo: 'segredo_invalido',
    email: 'alguem@exemplo.com', cpf: '52998224725', ip: '203.0.113.9', token: 'abc',
  }, l => linhas.push(l));
  const linha = JSON.parse(linhas[0]);
  assert.equal(linha.evento, 'auth_falha');
  assert.equal(linha.status, 401);
  for (const proibido of ['email', 'cpf', 'ip', 'token']) assert.equal(proibido in linha, false);
  assert.equal(linhas[0].includes('exemplo.com'), false);
});

test('site-lead: tipos forjados e WhatsApp invalido sao recusados', () => {
  const base = {
    nome: 'Maria Teste', whatsapp: '(11) 99999-0000', email: 'maria@teste.com',
    cpf: '529.982.247-25', consentimento_lgpd: 'sim', request_id: 'req-12345678',
  };
  assert.equal(validateSiteLead(base).error, undefined);
  assert.equal(validateSiteLead({ ...base, nome: { x: 1 } }).error, 'invalid_payload');
  assert.equal(validateSiteLead({ ...base, email: ['a@b.com'] }).error, 'invalid_payload');
  assert.equal(validateSiteLead({ ...base, nome: 'x'.repeat(1001) }).error, 'invalid_payload');
  assert.equal(validateSiteLead({ ...base, whatsapp: '(00) 99999-0000' }).error, 'invalid_lead');
  assert.equal(validateSiteLead({ ...base, whatsapp: '(11) 89999-0000' }).error, 'invalid_lead');
  // parcial com fixo de 10 digitos continua aceito
  const parcial = validateSiteLead({
    ...base, whatsapp: '(11) 3222-0000', email: '', cpf: '', progresso_status: 'parcial',
  });
  assert.equal(parcial.error, undefined);
});

test('headers: COOP permite popup Google e CSP mantem Firebase', () => {
  const vercel = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'));
  const global = vercel.headers.find(h => h.source === '/(.*)');
  const coop = global.headers.find(h => h.key === 'Cross-Origin-Opener-Policy');
  assert.equal(coop.value, 'same-origin-allow-popups');
  const csp = global.headers.find(h => h.key === 'Content-Security-Policy').value;
  assert.match(csp, /form-action 'self' https:\/\/accounts\.google\.com/);
  assert.match(csp, /upgrade-insecure-requests/);
  assert.match(csp, /script-src[^;]*https:\/\/apis\.google\.com/);
  assert.match(csp, /frame-src[^;]*https:\/\/accounts\.google\.com/);
  assert.match(global.headers.find(h => h.key === 'Strict-Transport-Security').value, /max-age=63072000/);
});

test('endpoints publicos tem rate-limit e teto de corpo no codigo', () => {
  const ler = nome => readFileSync(new URL(`../api/${nome}`, import.meta.url), 'utf8');
  for (const nome of ['site-lead.js', 'meta-alerts.js', 'site-config.js']) {
    assert.match(ler(nome), /criarLimitador/, nome);
    assert.match(ler(nome), /logSeguranca/, nome);
  }
  for (const nome of ['site-lead.js', 'site-event.js', 'propostas.js', 'login-seguranca.js']) {
    assert.match(ler(nome), /corpoMuitoGrande/, nome);
  }
  assert.match(ler('login-seguranca.js'), /Retry-After/);
  assert.match(ler('meta-alerts.js'), /painel-sync/);
});
