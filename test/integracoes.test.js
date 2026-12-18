import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
require('../modules/crm-integracoes.js');
const api = globalThis.crmIntegracoes;
const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const mod = fs.readFileSync(new URL('../modules/crm-integracoes.js', import.meta.url), 'utf8');

test('whatsapp normaliza +55 e monta WhatsApp Web sem divulgar numero interno', () => {
  assert.equal(api.normalizarTelefoneWhats('(11) 93415-2666'), '5511934152666');
  assert.equal(api.normalizarTelefoneWhats('+55 11 93415-2666'), '5511934152666');
  assert.equal(api.waLink('11934152666', 'Olá!'), 'https://web.whatsapp.com/send?phone=5511934152666&text=Ol%C3%A1!');
  assert.equal(api.waLink('123'), '');
  assert.ok(!mod.includes('94287'));
});
test('google agenda link e ics de tarefas abertas', () => {
  const link = api.googleCalendarLink({ titulo: 'Retorno Ana', data: '2026-12-16', hora: '09:00', descricao: 'Ligar' });
  assert.ok(link.startsWith('https://calendar.google.com/calendar/render?'));
  assert.ok(link.includes('20261216T090000'));
  const ics = api.gerarIcs([{ id: '1', titulo: 'Retorno; Ana', data: '2026-12-16', hora: '09:00' }, { id: '2', titulo: 'Feita', data: '2026-12-16', concluida: true }], new Date('2026-12-15T12:00:00Z'));
  assert.ok(ics.includes('BEGIN:VCALENDAR') && ics.includes('Retorno\\; Ana') && !ics.includes('Feita'));
});
test('alerta de vencimento do boleto', () => {
  assert.equal(api.alertaVencimento('2026-12-15', new Date(2026, 11, 15)).texto, 'Boleto vence hoje');
  assert.equal(api.alertaVencimento('2026-12-14', new Date(2026, 11, 15)).nivel, 'danger');
  assert.equal(api.alertaVencimento('2026-12-20', new Date(2026, 11, 15)).nivel, 'success');
});
test('sem Portais e barra lateral agrupada por uso', () => {
  for (const trecho of ['id="portaisTab"', 'href="/portais"', 'id="cPortalNome"', 'Portais de venda', 'renderPortais']) assert.ok(!html.includes(trecho), trecho);
  assert.ok(!mod.includes('PORTAIS') && !mod.includes("collection('portais')"));
  const grupos = ['Atendimento', 'Vendas', 'Financeiro', 'Sistema'];
  let pos = -1;
  for (const g of grupos) { const i = html.indexOf('nav-group-title">' + g); assert.ok(i > pos, g); pos = i; }
  for (const trecho of ['id="cBoletoValor"', 'id="cBoletoVencimento"', 'boletoVencimento:document', 'crm-integracoes.js']) assert.ok(html.includes(trecho), trecho);
});
