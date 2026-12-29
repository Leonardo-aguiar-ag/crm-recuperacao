import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildStageEvent, sendStageToMeta, hasMetaConsent } from '../lib/meta-capi.js';
import { buildLeadDocument } from '../lib/site-lead.js';

const base = { id:'lead-1', email:'a@b.com', telefone:'11987654321', arteCodigo:'sm1-a',
  metaConsentimento:true, metaConsentimentoEm:new Date().toISOString(), metaConsentimentoFonte:'whatsapp-triagem', metaConsentimentoTextoVersao:'meta-whatsapp-v1-20261228', triagemCompletaEm:new Date().toISOString(),
  propostaEnviadaEm:new Date().toISOString(), documentosRecebidosEm:new Date().toISOString(),
  vendaEm:new Date().toISOString(), valor:300, planoEscolhido:'Smart Up', cpf:'52998224725' };

test('etapas neutras, sem saude/CPF/plano, dedupe estavel', () => {
  const names = ['triagem','proposta','documentos','venda'].map(s=>buildStageEvent(base,s).event.event_name);
  assert.deepEqual(names,['CompleteRegistration','InitiateCheckout','SubmitApplication','Purchase']);
  const ev = buildStageEvent(base,'venda').event;
  assert.equal(ev.custom_data.value,300); assert.deepEqual(ev.custom_data.content_ids,['sm1-a']);
  assert.doesNotMatch(JSON.stringify(ev),/Smart|529982|a@b\.com|98765/);
  assert.equal(buildStageEvent(base,'venda').event.event_id, ev.event_id);
  assert.equal(buildStageEvent(base,'triagem').event.custom_data.value, undefined);
});

test('consentimento: LGPD generico nao basta; revogado barra', () => {
  assert.equal(hasMetaConsent({consentimentoLgpd:true}), false);
  assert.equal(hasMetaConsent({cookie_consent:'accepted'}), true);
  assert.equal(hasMetaConsent({metaConsentimento:false, cookie_consent:'accepted'}), false);
  assert.equal(buildStageEvent({...base,metaConsentimento:false},'triagem').error,'consent_required');
});

test('ctwa vira business_messaging whatsapp', () => {
  const ev=buildStageEvent({...base,ctwaClid:'clid-123',whatsappBusinessAccountId:'1167088532317090'},'triagem').event;
  assert.equal(ev.event_name,'QualifiedLead');
  assert.equal(buildStageEvent({...base,ctwaClid:'clid-123',whatsappBusinessAccountId:'1167088532317090'},'proposta').error,'stage_not_supported_ctwa');
  assert.equal(buildStageEvent({...base,ctwaClid:'clid-123'},'triagem').error,'waba_id_required');
  assert.equal(ev.action_source,'business_messaging'); assert.equal(ev.messaging_channel,'whatsapp');
  assert.equal(ev.user_data.ctwa_clid,'clid-123');
});

test('envio mockado e site grava consentimento Meta so com cookie', async () => {
  let body; const r=await sendStageToMeta(base,'proposta',{env:{META_CAPI_ACCESS_TOKEN:'t'},
    fetchImpl:async(u,o)=>{body=o.body;return{ok:true,status:200,json:async()=>({events_received:1})};}});
  assert.equal(r.sent,true); assert.match(body,/InitiateCheckout/); assert.doesNotMatch(body,/Smart|529982/);
  const payload={nome:'Maria Teste',whatsapp:'11999990000',email:'m@t.com',cpf:'529.982.247-25',
    cidade:'Guarulhos/SP',consentimento_lgpd:'sim',request_id:'req-meta-123',cookie_consent:'accepted'};
  assert.equal(buildLeadDocument(payload,{ownerUid:'u'}).doc.metaConsentimento,true);
  assert.equal(buildLeadDocument({...payload,cookie_consent:'rejected'},{ownerUid:'u'}).doc.metaConsentimento,false);
});

test('cliente minimo e hooks', () => {
  const client=fs.readFileSync(new URL('../modules/crm-meta-venda.js',import.meta.url),'utf8');
  assert.doesNotMatch(client,/consentimentoLgpd|nomeTitular|telefoneTitular/);
  assert.match(client,/\{ id: merged\.id, stage \}/); assert.doesNotMatch(client,/cpf|emailTitular/); assert.match(client,/triagemCompletaEm/);
  const html=fs.readFileSync(new URL('../index.html',import.meta.url),'utf8');
  assert.ok((html.match(/crmNotificarVendaMeta/g)||[]).length>=5);
});

test('360: WABA env/default nao e apagada por campo vazio; rede nao derruba', async () => {
  let body;
  const ok = async (u, o) => { body = JSON.parse(o.body); return { ok: true, status: 200, json: async () => ({ events_received: 1 }) }; };
  const r1 = await sendStageToMeta({ ...base, ctwaClid: 'clid-9', whatsappBusinessAccountId: '', wabaId: '' }, 'triagem',
    { env: { META_CAPI_ACCESS_TOKEN: 't', META_WABA_ID: '1234567890' }, fetchImpl: ok });
  assert.equal(r1.sent, true);
  assert.equal(body.data[0].user_data.whatsapp_business_account_id, '1234567890');
  const r2 = await sendStageToMeta({ ...base, ctwaClid: 'clid-9', whatsappBusinessAccountId: '' }, 'triagem',
    { env: { META_CAPI_ACCESS_TOKEN: 't' }, fetchImpl: ok });
  assert.equal(r2.sent, true);
  assert.equal(body.data[0].user_data.whatsapp_business_account_id, '1167088532317090');
  const r3 = await sendStageToMeta(base, 'triagem',
    { env: { META_CAPI_ACCESS_TOKEN: 't' }, fetchImpl: async () => { throw new Error('timeout'); } });
  assert.deepEqual([r3.sent, r3.reason], [false, 'network_error']);
});
