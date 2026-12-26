import test from 'node:test';
import assert from 'node:assert';
import { validarSessao, statusCanonico, chatIdDeTelefone, gatewayConfig, PRESETS, presetDaSessao, urlsMidiaGateway } from '../lib/multiwhatsapp.js';
test('sessão do Adicionar número casa com preset pelo número', () => {
  assert.equal(presetDaSessao({ id: 'numero-principal', numero: '5511934152666' }).id, 'oficial-2666');
  assert.equal(presetDaSessao({ id: 'disparos-6740', numero: '' }).id, 'disparos-6740');
  assert.equal(presetDaSessao({ id: 'loja', numero: '5585999998888' }), null);
});
test('2666 oficial conecta por QR com aviso de risco', () => {
  const v = validarSessao('oficial-2666', '5511934152666');
  assert.equal(v.ok, true); assert.equal(v.numero, '5511934152666');
  const p = PRESETS.find(p => p.numero === '5511934152666');
  assert.equal(p.tipo, 'gateway');
  assert.match(p.aviso, /coexistência/i);
  assert.match(p.aviso, /restringir\/banir/i);
});
test('sessão válida e slug', () => {
  const v = validarSessao('Disparos Loja!', '11942876740');
  assert.equal(v.ok, true); assert.equal(v.id, 'disparos-loja');
});
test('status e chatId', () => {
  assert.equal(statusCanonico('WORKING'), 'conectado');
  assert.equal(statusCanonico('SCAN_QR_CODE'), 'aguardando_qr');
  assert.equal(chatIdDeTelefone('11999998888'), '5511999998888@c.us');
  assert.equal(gatewayConfig({}).configurado, false);
  assert.equal(gatewayConfig({ MULTIWA_GATEWAY_URL: 'https://gw.exemplo' }).configurado, true);
});
import { analisarConversa, distribuirVendedor } from '../lib/multiwhatsapp-insights.js';
test('IA resumo/objeção/próximo passo', () => {
  assert.equal(analisarConversa('achei caro o valor').objecao, 'preço');
  assert.equal(analisarConversa('não quero, sem interesse').etapa, 'Perfil Inválido');
  assert.equal(distribuirVendedor([{nome:'A'},{nome:'B'}],1).nome,'B');
});

test('media.url localhost do WAHA reescreve pro gateway público', () => {
  const urls = urlsMidiaGateway('https://waha.exemplo', 'http://localhost:3000/api/files/true_123@c.us_ABC.jpg', 'oficial-2666', 'true_123@c.us_ABC', 'image/jpeg');
  assert.equal(urls[0], 'https://waha.exemplo/api/files/true_123@c.us_ABC.jpg?session=oficial-2666');
  assert.ok(urls.every(u => !u.includes('localhost')));
});
test('mídia antiga sem url monta /api/files pelo messageId', () => {
  const urls = urlsMidiaGateway('https://waha.exemplo', null, 'oficial-2666', 'false_120@g.us_XYZ', 'image/jpeg');
  assert.equal(urls[0], 'https://waha.exemplo/api/files/false_120%40g.us_XYZ.jpg?session=oficial-2666');
});

import { previaMensagem, textoMensagem, tipoMensagem, idMensagem, miniaturaDe } from '../lib/multiwhatsapp.js';
test('prévia da lista: foto base64 vira rótulo, nunca vaza', () => {
  const b64 = '/9j/4AAQSkZJRgABAQAAAQABAAD' + 'A'.repeat(200);
  assert.equal(previaMensagem({ type: 'image', body: b64 }), '📷 Foto');
  assert.equal(previaMensagem({ body: b64 }), '📷 Foto');
  assert.equal(previaMensagem({ type: 'image', body: b64, caption: 'segue a foto' }), 'segue a foto');
  assert.equal(previaMensagem({ type: 'chat', body: 'combinado' }), 'combinado');
  assert.equal(textoMensagem({ type: 'image', body: b64 }), '');
  assert.ok(miniaturaDe(b64).startsWith('data:image/jpeg;base64,/9j/'));
  assert.equal(tipoMensagem({ type: 'chat', body: b64 }), 'image');
});
test('id de mensagem antiga sem _serialized é reconstruído', () => {
  assert.equal(idMensagem({ id: { fromMe: true, remote: '120@g.us', id: 'ABC123' } }, '120@g.us'), 'true_120@g.us_ABC123');
  assert.equal(idMensagem({ _data: { id: { _serialized: 'false_5511@c.us_XYZ' } } }, '5511@c.us'), 'false_5511@c.us_XYZ');
});

import { temMidiaMensagem } from '../lib/multiwhatsapp.js';
test('foto base64 grande/data-url continua foto clicável, nunca texto', () => {
  const grande = '/9j/4AAQ' + 'A'.repeat(300000);
  assert.equal(tipoMensagem({ type: 'chat', body: grande }), 'image');
  assert.equal(temMidiaMensagem({ type: 'chat', body: grande }), true);
  assert.ok(miniaturaDe(grande).startsWith('data:image/jpeg;base64,'));
  const dataUrl = 'data:image/jpeg;base64,/9j/4AAQ' + 'A'.repeat(200);
  assert.equal(tipoMensagem({ body: dataUrl }), 'image');
  assert.ok(miniaturaDe(dataUrl).startsWith('data:image/jpeg;base64,/9j/'));
  assert.equal(temMidiaMensagem({ hasMedia: true, body: '' }), true);
  assert.equal(tipoMensagem({ hasMedia: true, body: '' }), 'midia');
  assert.equal(temMidiaMensagem({ type: 'chat', body: 'combinado' }), false);
});

import { readFileSync } from 'node:fs';
test('Permissions-Policy libera microfone/camera pro proprio CRM (self)', () => {
  const vercel = readFileSync(new URL('../vercel.json', import.meta.url), 'utf8');
  assert.match(vercel, /microphone=\(self\)/);
  assert.match(vercel, /camera=\(self\)/);
  assert.doesNotMatch(vercel, /microphone=\(\)/);
});
test('fallback de audio do aparelho existe na tela', () => {
  const tela = readFileSync(new URL('../modules/crm-multiwhatsapp.js', import.meta.url), 'utf8');
  assert.match(tela, /anexarAudio/);
  assert.match(tela, /accept="audio\/\*"/);
  assert.match(tela, /diagnosticoMic/);
});
