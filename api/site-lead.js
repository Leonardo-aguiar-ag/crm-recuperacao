import crypto from 'node:crypto';
import { buildLeadDocument, toFirestoreFields, buildUpdateFields } from '../lib/site-lead.js';
import { createFirestoreClient } from '../lib/firestore-rest.js';
import { aplicarRodizioSiteLead } from '../lib/equipe.js';
import { dispararPushLeadNovo } from '../lib/push.js';
import { chaveIp, criarLimitador, responderSeLimitado, corpoMuitoGrande, objetoSimples, logSeguranca } from '../lib/http-security.js';
// Servidor do site manda todos os leads de um IP só: teto geral folgado
// (600/min) e balde apertado só para falha de segredo (30/min por IP).
const limiteGeral = criarLimitador({ limite: 600 });
const limiteFalhaAuth = criarLimitador({ limite: 30 });
const MAX_CORPO_BYTES = 32 * 1024;
const sendJson=(res,status,body)=>res.status(status).setHeader('Content-Type','application/json; charset=utf-8').send(JSON.stringify(body));
const b64url = v => Buffer.from(v).toString('base64url');
function secretOk(req){
  const expected=process.env.CRM_SITE_LEAD_SECRET||'';
  const got=String(req.headers.authorization||'').replace(/^Bearer\s+/i,'');
  return expected.length>=24 && got.length===expected.length && crypto.timingSafeEqual(Buffer.from(got),Buffer.from(expected));
}
function serviceAccount(){
  const raw=process.env.FIREBASE_SERVICE_ACCOUNT_JSON||'';
  if(!raw) return null;
  try { return JSON.parse(raw.trim().startsWith('{')?raw:Buffer.from(raw,'base64').toString('utf8')); } catch { return null; }
}
let _tokenCache=null;
async function googleToken(sa){
  if(_tokenCache&&_tokenCache.exp>Date.now()+60000)return _tokenCache.value;
  const now=Math.floor(Date.now()/1000);
  const unsigned=`${b64url(JSON.stringify({alg:'RS256',typ:'JWT'}))}.${b64url(JSON.stringify({iss:sa.client_email,scope:'https://www.googleapis.com/auth/datastore',aud:'https://oauth2.googleapis.com/token',iat:now,exp:now+3600}))}`;
  const signer=crypto.createSign('RSA-SHA256'); signer.update(unsigned); signer.end();
  const assertion=`${unsigned}.${signer.sign(sa.private_key).toString('base64url')}`;
  const r=await fetch('https://oauth2.googleapis.com/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({grant_type:'urn:ietf:params:oauth:grant-type:jwt-bearer',assertion})});
  const data=await r.json().catch(()=>({}));
  if(!r.ok||!data.access_token) throw new Error('google_auth_failed');
  _tokenCache={value:data.access_token,exp:Date.now()+(Number(data.expires_in)||3600)*1000};
  return data.access_token;
}

// Dedupe telefone/e-mail (planos.html/GOOGLE1 e quiz): mesmo contato
// atualiza o registro existente da organizacao, nao cria outro.
// Telefone manda; e-mail so casa se nao houver telefone igual.
// Falha na busca nao perde o lead: segue p/ criacao idempotente.
async function encontrarExistente(db, built, ownerUid, organizationId){
  if(!db) return null;
  const daOrg=d=>d&&(d.organizationId===organizationId||d.organizationId===ownerUid
    ||(!d.organizationId&&(d.userId===ownerUid||d.userId===organizationId)));
  const buscas=[['telefone','searchTelefone',built.doc.telefone]];
  if(built.doc.email) buscas.push(['email','searchEmail',built.doc.searchEmail]);
  for(const [por,campo,valor] of buscas){
    for(const colecao of ['leads','clients']){
      const rows=await db.query(colecao,{where:{field:campo,op:'EQUAL',value:valor},limit:5});
      const achado=(rows||[]).find(r=>r.id!==built.id&&daOrg(r.data));
      if(achado) return {colecao,id:achado.id,data:achado.data,por};
    }
  }
  return null;
}

export default async function handler(req,res){
  res.setHeader('Cache-Control','no-store');
  if(req.method!=='POST') return sendJson(res,405,{ok:false,error:'method_not_allowed'});
  if(responderSeLimitado(res, limiteGeral.consumir(chaveIp(req,'site-lead')), sendJson)){
    logSeguranca({evento:'rate_limit',endpoint:'site-lead',status:429,motivo:'geral'});
    return;
  }
  if(!secretOk(req)){
    logSeguranca({evento:'auth_falha',endpoint:'site-lead',status:401,motivo:'segredo_invalido'});
    if(responderSeLimitado(res, limiteFalhaAuth.consumir(chaveIp(req,'site-lead-auth')), sendJson)) return;
    return sendJson(res,401,{ok:false,error:'unauthorized'});
  }
  const ownerUid=process.env.CRM_LEAD_OWNER_UID||'';
  const sa=serviceAccount();
  if(!ownerUid||!sa?.client_email||!sa?.private_key) return sendJson(res,503,{ok:false,error:'crm_lead_ingest_not_configured'});
  if(corpoMuitoGrande(req.body, MAX_CORPO_BYTES)){
    logSeguranca({evento:'payload_rejeitado',endpoint:'site-lead',status:413,motivo:'corpo_grande'});
    return sendJson(res,413,{ok:false,error:'payload_too_large'});
  }
  let payload=req.body;
  if(typeof payload==='string'){ try{payload=JSON.parse(payload);}catch{return sendJson(res,400,{ok:false,error:'invalid_json'});} }
  if(!objetoSimples(payload)) return sendJson(res,400,{ok:false,error:'invalid_payload'});
  const built=buildLeadDocument(payload||{},{ownerUid,organizationId:process.env.CRM_LEAD_ORGANIZATION_ID||ownerUid});
  if(built.error){
    logSeguranca({evento:'payload_rejeitado',endpoint:'site-lead',status:400,motivo:built.error});
    return sendJson(res,400,{ok:false,error:built.error});
  }
  const organizationId=process.env.CRM_LEAD_ORGANIZATION_ID||ownerUid;
  // Dedupe antes do rodizio: contato ja conhecido atualiza a ficha.
  try{
    const existente=await encontrarExistente(createFirestoreClient(),built,ownerUid,organizationId);
    if(existente){
      const db=createFirestoreClient();
      if(existente.colecao==='clients'){
        const patch={simulacao:built.doc.simulacao,idades:built.doc.idades,
          planoEscolhido:built.doc.planoEscolhido,ultimoContato:built.iso,updatedAt:built.iso};
        if(built.doc.gclid){patch.gclid=built.doc.gclid;patch.gclidCapturadoEm=built.doc.gclidCapturadoEm;patch.googleAds=built.doc.googleAds;}
        if(built.doc.googleConsentimento===true||built.doc.googleConsentimento===false){
          for(const k of ['googleConsentimento','googleConsentimentoEm','googleConsentimentoFonte','googleConsentimentoTextoVersao','googleConsentimentoRevogadoEm'])patch[k]=built.doc[k];
        }
        await db.patchDoc(`clients/${existente.id}`,patch);
        return sendJson(res,200,{ok:true,duplicate:true,updated:true,cliente:true,dedupePor:existente.por,leadId:existente.id});
      }
      const fields=buildUpdateFields(built.doc,built.iso);
      // Atribuicao/identidade ja gravadas nao sao sobrescritas pelo
      // reenvio da calculadora (origem original continua valendo).
      for(const k of ['nome','searchNome','origem','fonte','fonteVenda','origin','origin_id','codigoAnuncio','campanha','codigoOrigem','origemEvidencia','arteCodigo','arteId','arteNome','arteEvidencia']){
        if(existente.data[k]) delete fields[k];
      }
      const obsAntiga=String(existente.data.obs||'');
      const obsNova=built.doc.obs||'';
      const obsFinal=obsAntiga&&obsNova&&!obsAntiga.includes(obsNova.split('\n').slice(1).join('\n')||obsNova)
        ? `${obsAntiga}\n---\n${obsNova}`.slice(0,4000) : (obsAntiga||obsNova);
      fields.obs={stringValue:obsFinal};
      const quizMesclado={...(existente.data.quiz||{})};
      for(const [k,v] of Object.entries(built.doc.quiz||{})) if(v) quizMesclado[k]=v;
      fields.quiz=toFirestoreFields({quiz:quizMesclado},built.iso).quiz;
      const project=sa.project_id||process.env.FIREBASE_PROJECT_ID||'crm-recuperacao';
      const token=await googleToken(sa);
      const base=`https://firestore.googleapis.com/v1/projects/${encodeURIComponent(project)}/databases/(default)/documents/leads`;
      const mask=Object.keys(fields).map(k=>`updateMask.fieldPaths=${encodeURIComponent(k)}`).join('&');
      const r=await fetch(`${base}/${encodeURIComponent(existente.id)}?${mask}`,{method:'PATCH',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},body:JSON.stringify({fields})});
      if(!r.ok){ console.error('site-lead dedupe firestore status',r.status); return sendJson(res,502,{ok:false,error:'firestore_write_failed'}); }
      return sendJson(res,200,{ok:true,duplicate:true,updated:true,dedupePor:existente.por,leadId:existente.id});
    }
  }catch(error){
    logSeguranca({evento:'dedupe_falha',endpoint:'site-lead',status:200,motivo:'segue_criacao'});
  }
  // Rodízio opcional da equipe (equipe_config/{ownerUid}): lead novo pode
  // cair direto para o próximo vendedor/supervisor ativo. Qualquer falha
  // aqui NÃO perde o lead: ele segue para o dono como sempre. Duplicate/
  // update não redistribui (checagem dentro de aplicarRodizioSiteLead e
  // buildUpdateFields preserva a atribuição gravada).
  try{
    await aplicarRodizioSiteLead(createFirestoreClient(), built, {ownerUid, iso:built.iso});
  }catch(error){
    built.doc.responsavelId=ownerUid; built.doc.vendedorId=ownerUid;
    delete built.doc.supervisorId; delete built.doc.historicoAtribuicao;
    logSeguranca({evento:'rodizio_falha',endpoint:'site-lead',status:200,motivo:'fallback_dono'});
  }
  try{
    const project=sa.project_id||process.env.FIREBASE_PROJECT_ID||'crm-recuperacao';
    const token=await googleToken(sa);
    const base=`https://firestore.googleapis.com/v1/projects/${encodeURIComponent(project)}/databases/(default)/documents/leads`;
    const url=`${base}?documentId=${encodeURIComponent(built.id)}`;
    let r=await fetch(url,{method:'POST',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},body:JSON.stringify({fields:toFirestoreFields(built.doc,built.iso)})});
    if(r.status===409){
      // Mesmo request_id: atualiza o mesmo lead (parcial -> completo), sem duplicar.
      const fields=buildUpdateFields(built.doc,built.iso);
      const mask=Object.keys(fields).map(k=>`updateMask.fieldPaths=${encodeURIComponent(k)}`).join('&');
      r=await fetch(`${base}/${encodeURIComponent(built.id)}?${mask}`,{method:'PATCH',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},body:JSON.stringify({fields})});
      if(r.ok) return sendJson(res,200,{ok:true,duplicate:true,updated:true,leadId:built.id});
    }
    if(!r.ok){ console.error('site-lead firestore status',r.status); return sendJson(res,502,{ok:false,error:'firestore_write_failed'}); }
    // Push de lead novo (so com PUSH_ENABLED+VAPID): falha aqui nunca
    // desfaz nem atrasa o lead ja gravado.
    try{ await dispararPushLeadNovo(createFirestoreClient(),{uid:built.doc.responsavelId||ownerUid,nome:built.doc.nome||'',leadId:built.id}); }catch(_e){}
    return sendJson(res,201,{ok:true,duplicate:false,leadId:built.id});
  }catch(error){ console.error('site-lead:',error.message); return sendJson(res,502,{ok:false,error:'crm_lead_ingest_failed'}); }
};
