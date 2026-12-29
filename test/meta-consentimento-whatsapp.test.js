// Consentimento Meta na triagem do WhatsApp (28/12/2026): campo na
// ficha lead/cliente (sim/nao, data, fonte whatsapp-triagem, versao do
// aviso), allowlist do servidor e revogacao barrando o envio.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {
  hasMetaConsent, patchMetaConsentimento,
  META_CONSENTIMENTO_TEXTO_VERSAO, META_CONSENTIMENTO_COOKIE_VERSAO,
} from '../lib/meta-consentimento.js';
import { buildStageEvent, sendStageToMeta } from '../lib/meta-capi.js';
import { sanitizarProposta, sanitizarRegistro } from '../lib/equipe.js';
import { createEquipeHandler } from '../lib/equipe-handler.js';
import { buildLeadDocument, buildUpdateFields } from '../lib/site-lead.js';

const AGORA = '2026-12-28T22:00:00.000Z';
const SIM = {
  metaConsentimento: true, metaConsentimentoEm: AGORA,
  metaConsentimentoFonte: 'whatsapp-triagem',
  metaConsentimentoTextoVersao: META_CONSENTIMENTO_TEXTO_VERSAO,
  metaConsentimentoRevogadoEm: '',
};

test('hasMetaConsent: sim so com tupla completa; nao barra cookie; LGPD generico nao basta', () => {
  assert.equal(hasMetaConsent(SIM), true);
  assert.equal(hasMetaConsent({ metaConsentimento: true }), false);
  assert.equal(hasMetaConsent({ ...SIM, metaConsentimentoFonte: 'inventada' }), false);
  assert.equal(hasMetaConsent({ ...SIM, metaConsentimentoTextoVersao: 'v999' }), false);
  assert.equal(hasMetaConsent({ ...SIM, metaConsentimentoEm: 'ontem' }), false);
  assert.equal(hasMetaConsent({ ...SIM, metaConsentimentoEm: '2999-01-01T00:00:00.000Z' }), false);
  assert.equal(hasMetaConsent({ metaConsentimento: false, cookie_consent: 'accepted' }), false);
  assert.equal(hasMetaConsent({ cookie_consent: 'accepted' }), true);
  assert.equal(hasMetaConsent({ consentimentoLgpd: true }), false);
  assert.equal(hasMetaConsent({}), false);
});

test('patch servidor: sim incompleto nao grava nem derruba revogacao; nao sempre grava', () => {
  assert.deepEqual(patchMetaConsentimento({ metaConsentimento: true }, { metaConsentimento: false }, AGORA), {});
  assert.deepEqual(patchMetaConsentimento({}, SIM, AGORA), {});
  assert.deepEqual(patchMetaConsentimento({ metaConsentimento: '' }, SIM, AGORA), {});
  assert.deepEqual(patchMetaConsentimento(SIM, {}, AGORA), SIM);
  const revogou = patchMetaConsentimento({ metaConsentimento: false }, SIM, AGORA);
  assert.equal(revogou.metaConsentimento, false);
  assert.equal(revogou.metaConsentimentoRevogadoEm, AGORA);
  assert.equal(revogou.metaConsentimentoFonte, 'whatsapp-triagem');
  assert.equal(revogou.metaConsentimentoTextoVersao, META_CONSENTIMENTO_TEXTO_VERSAO);
});

test('allowlist proposta/registro: tupla, arte e carimbos passam; sim incompleto e escopo saem', () => {
  const out = sanitizarProposta({
    nomeTitular: 'Maria', ...SIM, arteCodigo: 'sm1-15', triagemCompletaEm: AGORA,
    vendaEm: AGORA, organizationId: 'outra', campoInventado: 'x',
  });
  assert.equal(out.metaConsentimento, true);
  assert.equal(out.metaConsentimentoFonte, 'whatsapp-triagem');
  assert.equal(out.arteCodigo, 'sm1-15');
  assert.equal(out.vendaEm, AGORA);
  assert.equal(out.organizationId, undefined);
  assert.equal(out.campoInventado, undefined);
  const incompleto = sanitizarProposta({ nomeTitular: 'Maria', metaConsentimento: true });
  assert.equal('metaConsentimento' in incompleto, false);
  const reg = sanitizarRegistro({ nome: 'Maria', metaConsentimento: true, metaConsentimentoFonte: 'x' });
  assert.equal('metaConsentimento' in reg, false);
  const regNao = sanitizarRegistro({ nome: 'Maria', metaConsentimento: false });
  assert.equal(regNao.metaConsentimento, false);
  assert.ok(regNao.metaConsentimentoRevogadoEm);
});

test('envio: sem tupla/revogado nao chama a Meta; com sim chama mockado', async () => {
  const base = { id: 'lead-1', telefone: '11987654321', triagemCompletaEm: AGORA };
  assert.equal(buildStageEvent({ ...base, metaConsentimento: true }, 'triagem').error, 'consent_required');
  let chamadas = 0;
  const fetchImpl = async () => { chamadas++; return { ok: true, status: 200, json: async () => ({ events_received: 1 }) }; };
  const env = { META_CAPI_ACCESS_TOKEN: 't' };
  const barrado = await sendStageToMeta({ ...base, ...SIM, metaConsentimento: false }, 'triagem',
    { env, fetchImpl, now: new Date(AGORA) });
  assert.equal(barrado.sent, false);
  assert.equal(barrado.reason, 'consent_required');
  assert.equal(chamadas, 0);
  const ok = await sendStageToMeta({ ...base, ...SIM }, 'triagem',
    { env, fetchImpl, now: new Date(AGORA) });
  assert.equal(ok.sent, true);
  assert.equal(chamadas, 1);
});

test('site: cookie grava tupla versionada; update progressivo nunca reescreve consentimento', () => {
  const payload = {
    nome: 'Maria Teste', whatsapp: '11999990000', email: 'm@t.com',
    cpf: '529.982.247-25', cidade: 'Guarulhos/SP',
    consentimento_lgpd: 'sim', request_id: 'req-consent-1', cookie_consent: 'accepted',
  };
  const { doc, iso } = buildLeadDocument(payload, { ownerUid: 'u', now: new Date(AGORA) });
  assert.equal(doc.metaConsentimento, true);
  assert.equal(doc.metaConsentimentoFonte, 'cookie-site');
  assert.equal(doc.metaConsentimentoTextoVersao, META_CONSENTIMENTO_COOKIE_VERSAO);
  assert.equal(hasMetaConsent(doc), true);
  const fields = buildUpdateFields(doc, iso);
  for (const k of ['metaConsentimento', 'metaConsentimentoEm', 'metaConsentimentoFonte',
    'metaConsentimentoTextoVersao', 'metaConsentimentoRevogadoEm']) {
    assert.equal(k in fields, false, k);
  }
});

test('salvar-cliente servidor: revogacao preservada em parcial, carimbo de venda, sim incompleto fora', async () => {
  const DONO = 'uid-dono';
  const store = new Map(Object.entries({
    'clients/cliente-1': {
      nomeTitular: 'Maria', status: 'Em Negociação', userId: DONO, organizationId: DONO,
      responsavelId: DONO, ...SIM, metaConsentimento: false, metaConsentimentoRevogadoEm: AGORA,
    },
  }));
  const db = {
    store,
    async getDoc(p) { return store.has(p) ? structuredClone(store.get(p)) : null; },
    async setDoc(p, d) { store.set(p, structuredClone(d)); },
    async patchDoc(p, d) { store.set(p, { ...(store.get(p) || {}), ...structuredClone(d) }); },
    async commit() {},
    async query() { return []; },
  };
  const handler = createEquipeHandler({
    env: { CRM_LEAD_OWNER_UID: DONO }, createDb: () => db,
    requireUser: async () => ({ uid: DONO, email: 'dono@teste.com' }),
    now: () => new Date(AGORA), listAuthUsers: async () => [],
  });
  const chamar = async (body) => {
    const res = {
      statusCode: null, body: null,
      setHeader() { return this; },
      status(c) { this.statusCode = c; return this; },
      send(t) { this.body = JSON.parse(t); return this; },
    };
    await handler({ method: 'POST', headers: {}, body }, res);
    return res;
  };
  // Payload tenta "sim" sem tupla e muda p/ venda: revogacao fica,
  // vendaEm carimba uma vez.
  const r = await chamar({
    action: 'salvar-cliente', id: 'cliente-1',
    data: { nomeTitular: 'Maria', status: 'Implantado', metaConsentimento: true },
  });
  assert.equal(r.statusCode, 200);
  const salvo = store.get('clients/cliente-1');
  assert.equal(salvo.metaConsentimento, false);
  assert.equal(salvo.metaConsentimentoRevogadoEm, AGORA);
  assert.equal(salvo.vendaEm, AGORA);
  // SIM novo completo reativa com data nova.
  const r2 = await chamar({
    action: 'salvar-cliente', id: 'cliente-1',
    data: { nomeTitular: 'Maria', status: 'Implantado', ...SIM },
  });
  assert.equal(r2.statusCode, 200);
  assert.equal(store.get('clients/cliente-1').metaConsentimento, true);
  assert.equal(store.get('clients/cliente-1').metaConsentimentoRevogadoEm, '');
});

function carregarModuloConsentimento() {
  const src = fs.readFileSync(new URL('../modules/crm-meta-consentimento.js', import.meta.url), 'utf8');
  const window = {};
  vm.runInNewContext(src, { window, document: { getElementById: () => null }, navigator: {} });
  return window.crmMetaConsentimento;
}

test('frontend montar: sim/nao gravam tupla; vazio e mesma decisao preservam o original', () => {
  const m = carregarModuloConsentimento();
  assert.equal(m.TEXTO_VERSAO, META_CONSENTIMENTO_TEXTO_VERSAO);
  assert.equal(m.FONTE, 'whatsapp-triagem');
  assert.deepEqual({ ...m.montar('sim', null, AGORA) }, SIM);
  const nao = m.montar('nao', SIM, '2026-12-29T10:00:00.000Z');
  assert.equal(nao.metaConsentimento, false);
  assert.equal(nao.metaConsentimentoRevogadoEm, '2026-12-29T10:00:00.000Z');
  assert.deepEqual({ ...m.montar('', nao, AGORA) }, { ...nao });
  assert.deepEqual({ ...m.montar('sim', SIM, '2026-12-29T10:00:00.000Z') }, SIM);
  assert.deepEqual({ ...m.montar('', null, AGORA) }, {});
  assert.match(m.AVISO, /SIM ou NÃO/);
  assert.match(m.rotuloInfo(nao), /barrado/);
  assert.match(m.rotuloInfo(null), /nenhum sinal/);
});

test('frontend CAPI: sem tupla/revogado nao chama servidor; com sim chama so id+etapa', async () => {
  const src = fs.readFileSync(new URL('../modules/crm-meta-venda.js', import.meta.url), 'utf8');
  const chamadas = [];
  const window = {
    firebase: { auth: () => ({ currentUser: { getIdToken: async () => 'tok' } }) },
  };
  const fetch = async (url, opts) => {
    chamadas.push({ url, body: JSON.parse(opts.body) });
    return { json: async () => ({ sent: true }) };
  };
  vm.runInNewContext(src, { window, fetch });
  const antes = { id: 'lead-1', status: 'Em Atendimento' };
  const semTupla = await window.crmNotificarVendaMeta(antes,
    { ...antes, triagemCompletaEm: AGORA, metaConsentimento: true });
  assert.equal(semTupla.reason, 'consent_required');
  const revogado = await window.crmNotificarVendaMeta(antes,
    { ...antes, triagemCompletaEm: AGORA, ...SIM, metaConsentimento: false });
  assert.equal(revogado.reason, 'consent_required');
  assert.equal(chamadas.length, 0);
  const ok = await window.crmNotificarVendaMeta(antes,
    { ...antes, triagemCompletaEm: AGORA, ...SIM });
  assert.equal(ok.sent, true);
  assert.deepEqual(chamadas[0].body, { id: 'lead-1', stage: 'triagem' });
});

test('UI organizada lead+cliente, wiring, clone sem consentimento, playbook com aviso', () => {
  const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  for (const id of ['novoLeadMetaConsentimento', 'novoLeadMetaConsentimentoInfo',
    'cMetaConsentimento', 'cMetaConsentimentoInfo']) {
    assert.match(html, new RegExp(`id="${id}"`), id);
  }
  assert.match(html, /6 · Privacidade e medição Meta/);
  assert.match(html, /Copiar aviso p\/ WhatsApp/);
  assert.match(html, /crm-meta-consentimento\.js\?v=20261228-meta-consentimento/);
  assert.ok(html.indexOf('crm-meta-consentimento.js') < html.indexOf('crm-meta-venda.js'));
  assert.match(html, /_metaConsentimentoFormulario\('novoLead',old,now\)/);
  assert.match(html, /_metaConsentimentoFormulario\('novoLead',null,now\)/);
  assert.match(html, /_metaConsentimentoFormulario\('c',existenteAntes\|\|window\._crmPropostaVinculo/);
  assert.match(html, /preencher\('novoLead',l\)/);
  assert.match(html, /preencher\('c',c\)/);
  assert.match(html, /window\._crmPropostaVinculo=null;window\.crmMetaConsentimento\?\.preencher\('c',null\)/);
  const auto = fs.readFileSync(new URL('../modules/crm-proposta-autocomplete.js', import.meta.url), 'utf8');
  assert.match(auto, /metaConsentimentoRegistro/);
  const docs = fs.readFileSync(new URL('../docs/META-CONSENTIMENTO-WHATSAPP.md', import.meta.url), 'utf8');
  assert.match(docs, /meta-whatsapp-v1-20261228/);
  assert.match(docs, /whatsapp-triagem/);
  assert.match(docs, /SIM ou NÃO/);
  const sw = fs.readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
  assert.match(sw, /crm-recupera-v137-20261228-meta-consentimento/);
});
