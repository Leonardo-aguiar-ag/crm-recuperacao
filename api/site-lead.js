import crypto from 'node:crypto';
import { buildLeadDocument, toFirestoreFields } from '../lib/site-lead.js';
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
export default async function handler(req,res){
  res.setHeader('Cache-Control','no-store');
  if(req.method!=='POST') return sendJson(res,405,{ok:false,error:'method_not_allowed'});
  if(!secretOk(req)) return sendJson(res,401,{ok:false,error:'unauthorized'});
  const ownerUid=process.env.CRM_LEAD_OWNER_UID||'';
  const sa=serviceAccount();
  if(!ownerUid||!sa?.client_email||!sa?.private_key) return sendJson(res,503,{ok:false,error:'crm_lead_ingest_not_configured'});
  let payload=req.body;
  if(typeof payload==='string'){ try{payload=JSON.parse(payload);}catch{return sendJson(res,400,{ok:false,error:'invalid_json'});} }
  const built=buildLeadDocument(payload||{},{ownerUid,organizationId:process.env.CRM_LEAD_ORGANIZATION_ID||ownerUid});
  if(built.error) return sendJson(res,400,{ok:false,error:built.error});
  try{
    const project=sa.project_id||process.env.FIREBASE_PROJECT_ID||'crm-recuperacao';
    const token=await googleToken(sa);
    const base=`https://firestore.googleapis.com/v1/projects/${encodeURIComponent(project)}/databases/(default)/documents/leads`;
    const url=`${base}?documentId=${encodeURIComponent(built.id)}`;
    let r=await fetch(url,{method:'POST',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},body:JSON.stringify({fields:toFirestoreFields(built.doc,built.iso)})});
    if(r.status===409){
      // Mesmo request_id: atualiza o mesmo lead (parcial -> completo), sem duplicar.
      const fields=toFirestoreFields(built.doc,built.iso);
      delete fields.abertura; delete fields.createdAtTs; delete fields.historicoStatus; delete fields.status;
      const mask=Object.keys(fields).map(k=>`updateMask.fieldPaths=${encodeURIComponent(k)}`).join('&');
      r=await fetch(`${base}/${encodeURIComponent(built.id)}?${mask}`,{method:'PATCH',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},body:JSON.stringify({fields})});
      if(r.ok) return sendJson(res,200,{ok:true,duplicate:true,updated:true,leadId:built.id});
    }
    if(!r.ok){ console.error('site-lead firestore status',r.status); return sendJson(res,502,{ok:false,error:'firestore_write_failed'}); }
    return sendJson(res,201,{ok:true,duplicate:false,leadId:built.id});
  }catch(error){ console.error('site-lead:',error.message); return sendJson(res,502,{ok:false,error:'crm_lead_ingest_failed'}); }
};
