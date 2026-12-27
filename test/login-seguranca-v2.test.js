import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  atraso, faixaIp, chavesContadores, esperaCombinada,
  registrarFalhaContador, riscoAcesso, estadoCodigo, hashCodigo, codigoConfere,
} from '../lib/login-seguranca-v2.js';

const SEG = 'segredo-de-teste-com-mais-de-16-chars';

test('faixa de IP /24 e /64', () => {
  assert.equal(faixaIp('187.44.10.99'), '187.44.10.0/24');
  assert.equal(faixaIp('2804:14d:5c80:1234:abcd::1'), '2804:14d:5c80:1234::/64');
  assert.equal(faixaIp(''), 'sem-ip');
});

test('conta sozinha tem teto baixo (nao trava o dono); faixa/senha sobem', () => {
  assert.equal(atraso('conta', 99), 60);
  assert.equal(atraso('faixa', 99), 600);
  assert.equal(atraso('senha', 3), 30);
  assert.equal(atraso('contaIp', 3), 30); // igual ao v1
});

test('contador de senha exige segredo e nunca guarda senha crua', () => {
  const sem = chavesContadores({ email: 'a@b.com', ip: '1.2.3.4', senhaTentada: '123456' }, '');
  assert.equal(sem.length, 0); // sem segredo, nenhum contador novo
  const com = chavesContadores({ email: 'a@b.com', ip: '1.2.3.4', senhaTentada: '123456' }, SEG);
  assert.deepEqual(com.map(c => c.tipo), ['conta', 'faixa', 'senha']);
  assert.ok(!JSON.stringify(com).includes('123456'));
});

test('espera combinada e temporaria e usa o maior contador', () => {
  const agora = 1_000_000;
  const docs = { conta: { bloqueadoAteMs: agora + 60_000 }, faixa: { bloqueadoAteMs: agora + 300_000 } };
  assert.deepEqual(esperaCombinada(docs, agora), { permitido: false, aguardarSegundos: 300 });
  assert.equal(esperaCombinada(docs, agora + 301_000).permitido, true);
});

test('falha fora da janela recomeca a contagem', () => {
  const doc = registrarFalhaContador({ falhasNaJanela: 9, ultimaFalhaMs: 0 }, 'faixa', 16 * 60 * 1000);
  assert.equal(doc.falhasNaJanela, 1);
  assert.equal(doc.bloqueadoAteMs, 0);
});

test('risco: aparelho+pais novos = alto; dono habitual = baixo', () => {
  const hist = { aparelhos: ['h1'], paises: ['BR'], horasHabituais: [8, 9, 10, 11, 14] };
  assert.equal(riscoAcesso(hist, { aparelhoHash: 'h1', pais: 'BR', horaLocal: 9 }).nivel, 'baixo');
  const alto = riscoAcesso(hist, { aparelhoHash: 'h2', pais: 'RU', horaLocal: 3, falhasRecentes: 4 });
  assert.equal(alto.nivel, 'alto');
  assert.equal(alto.pedirConfirmacaoExtra, true);
  assert.equal(riscoAcesso(hist, { aparelhoHash: 'h1', pais: 'BR', horaLocal: 9, senhaVazada: true }).nivel, 'medio');
});

test('codigo: 6 digitos/10min/5 erros/uso unico', () => {
  const doc = { codigoHash: hashCodigo('123456', SEG), erros: 0, expiraEmMs: 600_000 };
  assert.equal(estadoCodigo(doc, 0).valido, true);
  assert.equal(codigoConfere(doc, '123456', SEG), true);
  assert.equal(codigoConfere(doc, '000000', SEG), false);
  assert.equal(estadoCodigo({ ...doc, erros: 5 }, 0).motivo, 'erros-demais');
  assert.equal(estadoCodigo(doc, 600_001).motivo, 'expirado');
  assert.equal(estadoCodigo({ ...doc, usadoEmMs: 1 }, 0).motivo, 'ja-usado');
});
