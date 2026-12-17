import test from 'node:test';
import assert from 'node:assert/strict';
import {buildLeadDocument,toFirestoreFields} from '../lib/site-lead.js';
const payload={nome:'Maria Teste',whatsapp:'(11) 99999-0000',email:'maria@teste.com',cpf:'529.982.247-25',cidade:'Guarulhos/SP',tipo:'Empresarial',codigo:'CALC1',consentimento_lgpd:'sim',request_id:'req-12345678'};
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
test('grava nome/e-mail/CPF/telefone e parcial sem CPF nao quebra',()=>{
  const completo={...payload,email:'Maria@Teste.com',cpf:'529.982.247-25'};
  const r=buildLeadDocument(completo,{ownerUid:'u'});
  assert.equal(r.doc.email,'maria@teste.com'); assert.equal(r.doc.cpf,'52998224725');
  assert.equal(r.doc.searchCpf,'52998224725'); assert.equal(r.doc.telefone,'11999990000');
  const parcial=buildLeadDocument({...payload,email:'',cpf:'',progresso_status:'parcial',etapa_atual:'cpf'},{ownerUid:'u'});
  assert.equal(parcial.doc.cpf,''); assert.equal(parcial.doc.quiz.progresso,'parcial');
  assert.equal(buildLeadDocument({...completo,cpf:'111.111.111-11'},{ownerUid:'u'}).error,'invalid_cpf');
  assert.equal(buildLeadDocument({...payload,email:'',cpf:''},{ownerUid:'u'}).error,'invalid_lead');
});
test('parcial do quiz com CPF grava cpf+searchCpf e update vazio nao apaga', async () => {
  const {buildUpdateFields} = await import('../lib/site-lead.js');
  const parcial=buildLeadDocument({...payload,progresso_status:'parcial',etapa_atual:'resultado'},{ownerUid:'u'});
  assert.equal(parcial.doc.cpf,'52998224725'); assert.equal(parcial.doc.searchCpf,'52998224725');
  const campos=buildUpdateFields(parcial.doc,parcial.iso);
  assert.equal(campos.cpf.stringValue,'52998224725');
  assert.equal(campos.searchCpf.stringValue,'52998224725');
  const antigo=buildLeadDocument({...payload,email:'',cpf:'',cidade:'',progresso_status:'parcial',etapa_atual:'whatsapp'},{ownerUid:'u'});
  const camposAntigos=buildUpdateFields(antigo.doc,antigo.iso);
  assert.equal('cpf' in camposAntigos,false); assert.equal('searchCpf' in camposAntigos,false);
  assert.equal('email' in camposAntigos,false); assert.equal('searchEmail' in camposAntigos,false);
  assert.equal('cidade' in camposAntigos,false); assert.equal('uf' in camposAntigos,false);
});
