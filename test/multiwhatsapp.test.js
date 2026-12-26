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

import { webmParaOggOpus, amostrasPacoteOpus } from '../lib/webm-ogg-opus.js';
test('webm/opus do navegador vira ogg/opus de voz (remux, sem arquivo)', () => {
  const webm = Buffer.from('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', 'base64');
  const ogg = webmParaOggOpus(webm);
  assert.equal(ogg.subarray(0, 4).toString('ascii'), 'OggS');
  assert.ok(ogg.includes(Buffer.from('OpusHead')));
  assert.ok(ogg.includes(Buffer.from('OpusTags')));
  assert.throws(() => webmParaOggOpus(Buffer.from('nao e webm')), /sem pacotes/);
  assert.equal(amostrasPacoteOpus(Buffer.from([0xf8, 0x00])), 960); // CELT 20ms
});
test('gravação tem parar/cancelar/prévia/enviar e servidor converte webm', () => {
  const tela = readFileSync(new URL('../modules/crm-multiwhatsapp.js', import.meta.url), 'utf8');
  for (const fn of ['pararAudio', 'cancelarAudio', 'descartarAudio', 'enviarAudioGravado', 'Parar e ouvir', 'Enviar áudio']) assert.ok(tela.includes(fn), fn);
  const handler = readFileSync(new URL('../lib/multiwhatsapp-handler.js', import.meta.url), 'utf8');
  assert.match(handler, /webmParaOggOpus/);
  assert.match(handler, /audio\/ogg/);
});
test('audio antigo webm documento vira player inline e voz vai codecs=opus convert', () => {
  const tela = readFileSync(new URL('../modules/crm-multiwhatsapp.js', import.meta.url), 'utf8');
  assert.match(tela, /ehAudioArq/);
  assert.match(tela, /Carregando player/);
  const handler = readFileSync(new URL('../lib/multiwhatsapp-handler.js', import.meta.url), 'utf8');
  assert.match(handler, /audio\/ogg; codecs=opus/);
  assert.match(handler, /convert: true/);
  assert.match(handler, /mimeExt/);
});

test('gravação mostra nível do mic, duração real e player próprio (sem 0:00)', () => {
  const tela = readFileSync(new URL('../modules/crm-multiwhatsapp.js', import.meta.url), 'utf8');
  for (const marca of ['playerAudioHtml','alternarAudio','buscarAudio','audioMeta','mwNivelMic','createAnalyser','echoCancellation','autoGainControl','Fale agora','Voz captando','Quase não captou voz']) assert.ok(tela.includes(marca), marca);
  assert.doesNotMatch(tela, /<audio controls/);
});

test('ferramentas WhatsApp: 14 itens ligados na tela', () => {
  const feat = readFileSync(new URL('../modules/crm-multiwa-features.js', import.meta.url), 'utf8');
  for (const fn of ['telaAgendar','confirmarAgendar','telaProposta','montarProposta','telaTranscrever','ditar','resumoConversa','telaParados','telaCatalogo','telaPix','montarPix','telaAniversario','telaReativacao','confirmarReativacao','telaRelatorio','baixarRelatorio','telaBuscaGlobal','alternarTema','filtrarEtiqueta','processarFila']) assert.ok(feat.includes(fn), fn);
  const tela = readFileSync(new URL('../modules/crm-multiwhatsapp.js', import.meta.url), 'utf8');
  assert.ok(tela.includes('crmMultiWhats.ferramentas()'));
  assert.ok(tela.includes('_estado = estado'));
  const index = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.ok(index.includes('crm-multiwa-features.js'));
});
