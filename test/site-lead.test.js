import test from 'node:test';
import assert from 'node:assert/strict';
import {buildLeadDocument,toFirestoreFields} from '../lib/site-lead.js';
const payload={nome:'Maria Teste',whatsapp:'(11) 99999-0000',cidade:'Guarulhos/SP',tipo:'Empresarial',codigo:'CALC1',consentimento_lgpd:'sim',request_id:'req-12345678'};
test('mapeia lead do site para aba Leads',()=>{
  const r=buildLeadDocument(payload,{ownerUid:'uid-leo',now:new Date('2026-12-14T17:00:00Z')});
  assert.equal(r.doc.status,'Novo'); assert.equal(r.doc.telefone,'11999990000');
  assert.equal(r.doc.cidade,'Guarulhos'); assert.equal(r.doc.uf,'SP');
  assert.equal(r.doc.userId,'uid-leo'); assert.equal(r.doc.organizationId,'uid-leo');
  assert.match(r.doc.obs,/CALC1/); assert.match(r.id,/^site_/);
  assert.equal(toFirestoreFields(r.doc,r.iso).createdAtTs.timestampValue,r.iso);
});
test('idempotente e valida consentimento/honeypot',()=>{
  assert.equal(buildLeadDocument(payload,{ownerUid:'u'}).id,buildLeadDocument(payload,{ownerUid:'u'}).id);
  assert.equal(buildLeadDocument({...payload,consentimento_lgpd:''},{ownerUid:'u'}).error,'consent_required');
  assert.equal(buildLeadDocument({...payload,website:'x'},{ownerUid:'u'}).error,'spam_rejected');
});
