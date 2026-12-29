import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  buildOfflineConversion, buildGoogleQueueDoc, sendOfflineConversion,
  googleQueueCsv, googleAdsConfig, sanitizeGclid, hasGoogleConsent,
  GOOGLE_ADS_CUSTOMER_ID, GOOGLE_ADS_CONVERSION_ACTION_ID,
} from '../lib/google-ads.js';
import { buildLeadDocument, buildUpdateFields } from '../lib/site-lead.js';
import { codigoValido, extrairOrigemEstruturada } from '../lib/origem.js';
import {
  buildFilaAvaliacao, marcaAvaliacaoEnviada, mensagemAvaliacao,
  LINK_AVALIACAO_GOOGLE,
} from '../lib/avaliacao-pos-venda.js';

const agora = new Date('2026-12-29T18:00:00.000Z');
const leadGoogle = {
  id: 'lead-1', status: 'Convertido', nome: 'Maria Teste',
  telefone: '11999990000', email: 'maria@teste.com', cpf: '52998224725',
  planoEscolhido: 'Smart Up', valorComDesconto: '412,71',
  gclid: 'Cj0KCQiA1234567890abcDEF', gclidCapturadoEm: '2026-12-28T10:00:00.000Z',
  googleConsentimento: true, googleConsentimentoEm: '2026-12-28T10:00:00.000Z',
  googleConsentimentoFonte: 'site-planos',
  googleConsentimentoTextoVersao: 'google-planos-v1-20261229',
  googleConsentimentoRevogadoEm: '',
  triagemCompletaEm: '2026-12-29T10:00:00.000Z',
  propostaEnviadaEm: '2026-12-29T12:00:00.000Z',
  vendaEm: '2026-12-29T17:00:00.000Z',
};

test('google offline: conversao por etapa sem PII/saude, sem remarketing', () => {
  for (const stage of ['triagem', 'proposta', 'venda']) {
    const { conversion, error } = buildOfflineConversion(leadGoogle, stage, { now: agora, env: {} });
    assert.equal(error, undefined);
    assert.equal(conversion.gclid, leadGoogle.gclid);
    assert.equal(conversion.conversionAction,
      `customers/${GOOGLE_ADS_CUSTOMER_ID}/conversionActions/${GOOGLE_ADS_CONVERSION_ACTION_ID}`);
    assert.match(conversion.conversionDateTime, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\+00:00$/);
    assert.deepEqual(conversion.consent, { adUserData: 'GRANTED', adPersonalization: 'DENIED' });
    const json = JSON.stringify(conversion);
    assert.doesNotMatch(json, /Maria|maria@teste|52998224725|Smart Up|999990000/);
  }
  const venda = buildOfflineConversion(leadGoogle, 'venda', { now: agora, env: {} }).conversion;
  assert.equal(venda.conversionValue, 412.71);
  assert.equal(venda.currencyCode, 'BRL');
  const triagem = buildOfflineConversion(leadGoogle, 'triagem', { now: agora, env: {} }).conversion;
  assert.equal(triagem.conversionValue, undefined);
  // Dedupe estavel por registro+etapa.
  assert.equal(buildOfflineConversion(leadGoogle, 'venda', { now: agora, env: {} }).orderId, venda.orderId);
});

test('google offline: sem consentimento/gclid nao enfileira nem envia', async () => {
  assert.equal(hasGoogleConsent({ ...leadGoogle, googleConsentimento: false }), false);
  assert.equal(hasGoogleConsent({ ...leadGoogle, googleConsentimentoRevogadoEm: '2026-12-29T00:00:00.000Z' }), false);
  assert.equal(hasGoogleConsent({ ...leadGoogle, googleConsentimentoFonte: 'lgpd-generico' }), false);
  assert.equal(buildOfflineConversion({ ...leadGoogle, googleConsentimento: false }, 'venda', { now: agora, env: {} }).error, 'consent_required');
  assert.equal(buildOfflineConversion({ ...leadGoogle, gclid: '' }, 'venda', { now: agora, env: {} }).error, 'gclid_required');
  assert.equal(sanitizeGclid('maria@teste.com'), '');
  assert.equal(sanitizeGclid('11999990000'), '');
  let chamou = false;
  const r = await sendOfflineConversion(leadGoogle, 'venda', {
    env: {}, now: agora, fetchImpl: async () => { chamou = true; throw new Error('nao deve chamar'); },
  });
  assert.equal(chamou, false);
  assert.equal(r.sent, false);
  assert.equal(r.reason, 'missing_config');
  assert.ok(r.missing.includes('GOOGLE_ADS_OFFLINE_ENABLED=true'));
  assert.ok(r.missing.includes('GOOGLE_ADS_DEVELOPER_TOKEN'));
  assert.equal(googleAdsConfig({}).configured, false);
});

test('google offline: envio com mock (OAuth + uploadClickConversions)', async () => {
  const env = {
    GOOGLE_ADS_OFFLINE_ENABLED: 'true', GOOGLE_ADS_DEVELOPER_TOKEN: 'dev-token',
    GOOGLE_ADS_CLIENT_ID: 'cid', GOOGLE_ADS_CLIENT_SECRET: 'secret',
    GOOGLE_ADS_REFRESH_TOKEN: 'refresh', GOOGLE_ADS_VALIDATE_ONLY: 'true',
  };
  const chamadas = [];
  const fetchImpl = async (url, opts) => {
    chamadas.push({ url: String(url), opts });
    if (String(url).includes('oauth2.googleapis.com')) {
      return { ok: true, status: 200, json: async () => ({ access_token: 'at-1' }) };
    }
    return { ok: true, status: 200, json: async () => ({ results: [{ gclid: leadGoogle.gclid }] }) };
  };
  const r = await sendOfflineConversion(leadGoogle, 'proposta', { env, fetchImpl, now: agora });
  assert.equal(r.sent, true);
  assert.equal(chamadas.length, 2);
  assert.match(chamadas[1].url, /googleads\.googleapis\.com\/v21\/customers\/6789714813:uploadClickConversions/);
  assert.equal(chamadas[1].opts.headers['developer-token'], 'dev-token');
  const body = JSON.parse(chamadas[1].opts.body);
  assert.equal(body.validateOnly, true);
  assert.equal(body.partialFailure, true);
  assert.doesNotMatch(chamadas[1].opts.body, /maria@teste|52998224725|Smart/);
  // Fila + CSV de fallback.
  const fila = buildGoogleQueueDoc(leadGoogle, 'venda', { now: agora, env: {}, organizationId: 'org-1' });
  assert.equal(fila.doc.status, 'pendente_config');
  assert.doesNotMatch(JSON.stringify(fila.doc), /maria@teste|52998224725|Smart Up/);
  const csv = googleQueueCsv([{ id: fila.id, ...fila.doc }], { conversionName: 'Venda CRM' });
  assert.match(csv, /Google Click ID,Conversion Name,Conversion Time/);
  assert.match(csv, /Venda CRM/);
  assert.match(csv, /412\.71,BRL/);
});

const payloadPlanos = {
  nome: 'Maria Teste', whatsapp: '(11) 99999-0000', email: 'Maria@Teste.com',
  cpf: '529.982.247-25', cidade: 'São Paulo/SP', idades: '35, 33',
  plano: 'Smart Up', valor: 'R$ 412,71', codigo: 'GOOGLE1',
  pagina: '/planos.html', consentimento_lgpd: 'sim',
  request_id: 'req-planos-1', gclid: 'Cj0KCQiA1234567890abcDEF',
  google_consent: 'accepted',
};

test('planos.html GOOGLE1: lead com cidade/idades/plano/valor/gclid, id por telefone', () => {
  assert.equal(codigoValido('GOOGLE1'), 'GOOGLE1');
  assert.equal(extrairOrigemEstruturada({ codigoOrigem: 'GOOGLE1' }).origem, 'Google');
  const r = buildLeadDocument(payloadPlanos, { ownerUid: 'u1', now: agora });
  assert.match(r.id, /^planos_/);
  assert.equal(r.doc.origem, 'Google');
  assert.equal(r.doc.campanha, 'GOOGLE1');
  assert.equal(r.doc.cidade, 'São Paulo');
  assert.equal(r.doc.idades, '35, 33');
  assert.equal(r.doc.planoEscolhido, 'Smart Up');
  assert.deepEqual(r.doc.simulacao, {
    cidade: 'São Paulo/SP', idades: '35, 33', plano: 'Smart Up',
    valor: 412.71, codigo: 'GOOGLE1', pagina: '/planos.html',
  });
  assert.equal(r.doc.gclid, payloadPlanos.gclid);
  assert.equal(r.doc.googleConsentimento, true);
  assert.equal(r.doc.cpf, '52998224725'); // CPF so no CRM
  // Mesmo telefone, outro request_id: mesmo id (dedupe simultaneo).
  const r2 = buildLeadDocument({ ...payloadPlanos, request_id: 'req-planos-2' }, { ownerUid: 'u1', now: agora });
  assert.equal(r2.id, r.id);
});

test('planos.html: sem consentimento Google o gclid e descartado; revogacao propaga', () => {
  const sem = buildLeadDocument({ ...payloadPlanos, google_consent: '' }, { ownerUid: 'u1', now: agora });
  assert.equal(sem.doc.gclid, '');
  assert.equal(sem.doc.googleConsentimento, null);
  const camposSem = buildUpdateFields(sem.doc, sem.iso);
  assert.equal('gclid' in camposSem, false);
  assert.equal('googleConsentimento' in camposSem, false);
  const revogado = buildLeadDocument({ ...payloadPlanos, google_consent: 'rejected' }, { ownerUid: 'u1', now: agora });
  assert.equal(revogado.doc.googleConsentimento, false);
  assert.equal(revogado.doc.gclid, '');
  assert.equal(buildUpdateFields(revogado.doc, revogado.iso).googleConsentimento.booleanValue, false);
});

test('avaliacao pos-venda: fila 1 clique, pacote completo, sem duplicar', () => {
  const fila = buildFilaAvaliacao(leadGoogle, { organizationId: 'org-1', agoraIso: agora.toISOString() });
  assert.match(fila.id, /^aval_[a-f0-9]{40}$/);
  assert.equal(fila.doc.status, 'aguardando_aprovacao');
  assert.equal(fila.doc.linkAvaliacao, LINK_AVALIACAO_GOOGLE);
  assert.deepEqual(fila.doc.assets.map((a) => a.nome), ['cartao', 'indique']);
  assert.match(fila.doc.mensagem, /g\.page\/r\/CRzlQ3dMhc8bECE\/review/);
  assert.equal(fila.doc.telefone, '5511999990000');
  assert.doesNotMatch(JSON.stringify(fila.doc), /52998224725|Smart Up|maria@teste/);
  // Id deterministico: reenfileirar cai no mesmo documento.
  assert.equal(buildFilaAvaliacao(leadGoogle, { organizationId: 'org-1' }).id, fila.id);
  // Nao-venda e ja enviado nao entram.
  assert.equal(buildFilaAvaliacao({ ...leadGoogle, status: 'Em Atendimento' }, {}).error, 'not_sale');
  assert.equal(buildFilaAvaliacao(
    { ...leadGoogle, avaliacaoPosVenda: { status: 'enviado' } }, {}).error, 'already_sent');
  const marca = marcaAvaliacaoEnviada(fila.id, { uid: 'u1', agoraIso: agora.toISOString() });
  assert.equal(marca.avaliacaoPosVenda.status, 'enviado');
  assert.match(mensagemAvaliacao('Maria Teste'), /^Maria, obrigado/);
});

test('integracao: rotas, cliente e assets ligados (sem funcao nova na Vercel)', () => {
  const vercel = JSON.parse(fs.readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'));
  for (const rota of ['/api/google-ads-stage', '/api/avaliacao-pos-venda', '/api/avaliacao-asset']) {
    assert.ok(vercel.rewrites.some((r) => r.source === rota && r.destination.includes('action=')), rota);
  }
  const api = fs.readdirSync(new URL('../api/', import.meta.url)).filter((f) => f.endsWith('.js'));
  assert.ok(api.length <= 12, `api tem ${api.length} funcoes`);
  const alerts = fs.readFileSync(new URL('../api/meta-alerts.js', import.meta.url), 'utf8');
  assert.match(alerts, /action === 'google-ads-stage'/);
  assert.match(alerts, /action === 'avaliacao-pos-venda'/);
  assert.match(alerts, /fila_google_ads/);
  assert.match(alerts, /fila_avaliacao_pos_venda/);
  const siteLead = fs.readFileSync(new URL('../api/site-lead.js', import.meta.url), 'utf8');
  assert.match(siteLead, /encontrarExistente/);
  assert.match(siteLead, /searchTelefone/);
  assert.match(siteLead, /searchEmail/);
  const cliente = fs.readFileSync(new URL('../modules/crm-meta-venda.js', import.meta.url), 'utf8');
  assert.match(cliente, /\/api\/google-ads-stage/);
  assert.match(cliente, /op: 'enfileirar'/);
  const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(html, /crm-avaliacao-pos-venda\.js/);
  const assets = fs.readFileSync(new URL('../lib/avaliacao-assets.js', import.meta.url), 'utf8');
  assert.match(assets, /"cartao"/);
  assert.match(assets, /"indique"/);
});
