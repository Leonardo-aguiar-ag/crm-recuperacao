import test from 'node:test';
import assert from 'node:assert';
import { validarSessao, statusCanonico, chatIdDeTelefone, gatewayConfig, PRESETS } from '../lib/multiwhatsapp.js';
test('2666 oficial nunca entra no gateway', () => {
  assert.equal(validarSessao('principal', '5511934152666').ok, false);
  assert.equal(PRESETS.find(p => p.numero === '5511934152666').tipo, 'oficial');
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
