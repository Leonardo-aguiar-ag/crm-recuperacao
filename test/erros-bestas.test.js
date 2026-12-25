// Regressões da auditoria 25/12/2026: erros bestas que quebravam o uso diário.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const operacao = readFileSync(new URL('../modules/crm-operacao.js', import.meta.url), 'utf8');
const botid = readFileSync(new URL('../botid-client.js', import.meta.url), 'utf8');

test('BotID: shim de process antes do core (sem "process is not defined")', () => {
  assert.match(botid, /globalThis\.process = globalThis\.process \|\|/);
  assert.match(botid, /import\('\.\/vendor\/botid-client-core\.mjs'\)/);
  assert.doesNotMatch(botid, /^import \{ initBotId \}/m);
});

test('crm-operacao: injeção no modal não quebra sem ancestral .mb-3', () => {
  assert.match(operacao, /\(obs\.closest\('\.mb-3'\) \|\| obs\)\.after\(div\)/);
  // Uma falha não pode impedir envolverSalvar/envolverContatar de rodar.
  assert.match(operacao, /\[injetarCamposModal, envolverSalvar, envolverContatar\]\.forEach/);
});

test('Análises: sem Leaflet/Chart (CDN fora) a aba não derruba', () => {
  assert.match(html, /typeof L==='undefined'/);
  assert.match(html, /typeof Chart==='undefined'/);
});

test('data de hoje é local, não UTC (não vira o dia às 21h)', () => {
  assert.match(html, /function _dataLocalIso\(d\)/);
  assert.doesNotMatch(html, /diaSelecionadoTarefa=new Date\(\)\.toISOString/);
  assert.doesNotMatch(html, /t\.data===hoje\.toISOString/);
  assert.doesNotMatch(html, /const hoje=new Date\(\)\.toISOString\(\)\.split\('T'\)\[0\];document\.getElementById\('statPendentes'\)/);
  // Comportamento: 25/12 22h no Brasil ainda é 25/12.
  const fn = html.match(/function _dataLocalIso\(d\)\{[^}]+\}/)[0];
  const _dataLocalIso = eval(`(${fn.replace('function _dataLocalIso', 'function')})`);
  assert.equal(_dataLocalIso(new Date(2026, 11, 25, 22, 30)), '2026-12-25');
  assert.equal(_dataLocalIso(new Date(2026, 0, 5, 9, 0)), '2026-01-05');
});

test('App Check desativado de propósito não loga como erro', () => {
  assert.doesNotMatch(html, /console\.error\(appCheckMessage\)/);
});
