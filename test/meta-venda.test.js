import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildPurchaseEvent, parseMoney, sendPurchaseToMeta } from '../lib/meta-sale.js';

const sale = {
  id: 'cliente-1', status: 'Implantado', nomeTitular: 'Maria Silva',
  emailTitular: ' Maria@Example.com ', telefoneTitular: '(11) 98765-4321',
  cidade: 'São Paulo', uf: 'SP', valorComDesconto: '1.234,56',
  codigoAnuncio: 'LEAD1', metaConsentimento: true, metaConsentimentoEm: new Date().toISOString(),
  metaConsentimentoFonte: 'whatsapp-triagem', metaConsentimentoTextoVersao: 'meta-whatsapp-v1-20261228', dataImplantacao: new Date().toISOString(),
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
  assert.equal(buildPurchaseEvent({ ...sale, metaConsentimento: false }).error, 'consent_required');
  assert.equal(buildPurchaseEvent({ ...sale, status: 'Novo' }).error, 'not_sale_status');
  const r = await sendPurchaseToMeta(sale, { env: {}, fetchImpl: async () => { throw new Error('não deve chamar'); } });
  assert.deepEqual({ configured: r.configured, sent: r.sent, reason: r.reason }, { configured: false, sent: false, reason: 'missing_token' });
});

test('rejeicao do Meta no Purchase vira reason/metaStatus sem PII', async () => {
  const fetchImpl = async (url, options) => {
    assert.match(String(url), /graph\.facebook\.com\/v21\.0\/1109561711811511\/events/);
    assert.ok(!options.body.includes('test_event_code'), 'sem test_event_code fora de teste');
    assert.ok(!options.body.includes('Maria@Example'));
    return { ok: false, status: 400, json: async () => ({ error: { code: 100, error_subcode: 1 } }) };
  };
  const r = await sendPurchaseToMeta(sale, { env: { META_CAPI_ACCESS_TOKEN: 'token-teste' }, fetchImpl });
  assert.deepEqual({ sent: r.sent, reason: r.reason, metaStatus: r.metaStatus }, { sent: false, reason: 'meta_rejected', metaStatus: 400 });
});

test('parseMoney e hooks no index', () => {
  assert.equal(parseMoney('R$ 97,29'), 97.29);
  assert.equal(parseMoney(0), null);
  const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(html, /crm-meta-venda\.js/);
  assert.equal((html.match(/crmNotificarVendaMeta/g) || []).length, 6); // + criacao do lead ja carimbado
});

test('busca CPF/e-mail/telefone igual lista/pipeline/global e ficha mostra CPF', () => {
  const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  // Lista usa o mesmo criterio "meus" do pipeline (userId/responsavelId)
  assert.match(html, /if\(f\.meus&&admin!==ctx\.uid\)return false/); assert.match(html, /l\.responsavelId\|\|l\.vendedorId\|\|l\.criadoPor\|\|l\.createdBy\|\|l\.userId\|\|l\.organizationId/);
  assert.match(html, /l\.searchCpf/);
  assert.match(html, /for="novoLeadCpf">CPF/);
  assert.match(html, /_cpfFormatado\(l\.cpf\|\|l\.searchCpf\|\|l\.cpf_cnpj\)/);
  assert.match(html, /modalConfirmarExcluirLead/);
  assert.match(html, /confirmarExcluirLead\(\)/);
  const global = fs.readFileSync(new URL('../modules/crm-global-search.js', import.meta.url), 'utf8');
  assert.match(global, /item\.cpf, item\.searchCpf/);
  assert.match(global, /return 'cpf'/);
  assert.match(global, /mode === 'cpf' \? 'searchCpf'/);
});

test('meta-sale consolidado em meta-alerts (limite 12 funcoes Hobby)', () => {
  assert.equal(fs.existsSync(new URL('../api/meta-sale.js', import.meta.url)), false);
  const api = fs.readdirSync(new URL('../api/', import.meta.url)).filter(f => f.endsWith('.js'));
  assert.ok(api.length <= 12, `api tem ${api.length} funcoes`);
  const vercel = JSON.parse(fs.readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'));
  assert.ok(vercel.rewrites.some(r => r.source === '/api/meta-sale' && r.destination.includes('action=meta-sale')));
  const alerts = fs.readFileSync(new URL('../api/meta-alerts.js', import.meta.url), 'utf8');
  assert.match(alerts, /action === 'meta-sale'/);
  assert.match(alerts, /requireActiveMember\(req\)/);
  assert.match(alerts, /getDoc\(`leads\//); assert.match(alerts, /getDoc\(`clients\//);
  assert.doesNotMatch(alerts, /planoEscolhido','produto'/);
});
