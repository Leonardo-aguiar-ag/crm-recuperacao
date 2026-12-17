import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildPurchaseEvent, parseMoney, sendPurchaseToMeta } from '../lib/meta-sale.js';

const sale = {
  id: 'cliente-1', status: 'Implantado', nomeTitular: 'Maria Silva',
  emailTitular: ' Maria@Example.com ', telefoneTitular: '(11) 98765-4321',
  cidade: 'São Paulo', uf: 'SP', valorComDesconto: '1.234,56',
  codigoAnuncio: 'LEAD1', consentimentoLgpd: true, dataImplantacao: '2026-12-16',
};

test('Purchase CRM: hashed, valor BRL, dedupe estável', () => {
  const { event, error } = buildPurchaseEvent(sale);
  assert.equal(error, undefined);
  assert.equal(event.event_name, 'Purchase');
  assert.equal(event.action_source, 'system_generated');
  assert.equal(event.custom_data.value, 1234.56);
  assert.equal(event.custom_data.currency, 'BRL');
  assert.match(event.user_data.em[0], /^[a-f0-9]{64}$/);
  assert.match(event.user_data.ph[0], /^[a-f0-9]{64}$/);
  assert.equal(buildPurchaseEvent(sale).event.event_id, event.event_id);
  assert.doesNotMatch(JSON.stringify(event), /Maria@Example|98765/);
});

test('sem consentimento ou status não-venda não envia', async () => {
  assert.equal(buildPurchaseEvent({ ...sale, consentimentoLgpd: false }).error, 'consent_required');
  assert.equal(buildPurchaseEvent({ ...sale, status: 'Novo' }).error, 'not_sale_status');
  const r = await sendPurchaseToMeta(sale, { env: {}, fetchImpl: async () => { throw new Error('não deve chamar'); } });
  assert.deepEqual({ configured: r.configured, sent: r.sent, reason: r.reason }, { configured: false, sent: false, reason: 'missing_token' });
});

test('parseMoney e hooks no index', () => {
  assert.equal(parseMoney('R$ 97,29'), 97.29);
  assert.equal(parseMoney(0), null);
  const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(html, /crm-meta-venda\.js/);
  assert.equal((html.match(/crmNotificarVendaMeta/g) || []).length, 4);
});
