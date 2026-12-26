import test from 'node:test';
import assert from 'node:assert';
import { validarSessao, statusCanonico, chatIdDeTelefone, gatewayConfig, PRESETS, presetDaSessao } from '../lib/multiwhatsapp.js';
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
