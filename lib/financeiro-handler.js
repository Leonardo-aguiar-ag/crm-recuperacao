// Financeiro do leo — banco próprio Firestore (coleções financeiro_lancamentos
// e financeiro_contas), somente dono. Planilha Google = fonte de importação/
// espelho. Meta Ads sync leitura via META_ADS_ACCESS_TOKEN já existente.
// Sem login do dono: 401/403, nenhum dado.
import { requireOwner, sendJson } from './firebase-auth.js';
import { createFirestoreClient } from './firestore-rest.js';
import crypto from 'node:crypto';

const SHEET_ID = process.env.FINANCEIRO_SHEET_ID || '1dB6mkKOE2Dr_sGyqgc-JRDRHFWU-5ICqcG5dgD8awpE';
const TABS = { receitas:'Receitas', comissoes:'Comissões a Receber', despesas:'Despesas',
  trafego:'Tráfego e Marketing', cartao:'Cartão e Parcelas',
  recorrentes:'Recorrentes e Assinaturas', impostos:'Impostos e MEI', metas:'Metas e Reserva' };
const b64url = s => Buffer.from(s).toString('base64url');
const hash = s => crypto.createHash('sha256').update(s).digest('hex').slice(0, 24);
const num = v => { const n = parseFloat(String(v ?? '').replace(/\./g,'').replace(',','.')); return Number.isFinite(n) ? n : 0; };
const truthy = v => /^(true|sim|1)$/i.test(String(v ?? '').trim());
const isExample = s => /\(exemplo\)/i.test(String(s || ''));
const isoDate = v => { const m = String(v||'').match(/(\d{2})\/(\d{2})\/(\d{4})/); return m ? `${m[3]}-${m[2]}-${m[1]}` : ''; };
const clean = (v, max=160) => String(v ?? '').replace(/[<>]/g,'').trim().slice(0, max);

async function sheetsToken(sa) {
  const now = Math.floor(Date.now()/1000);
  const unsigned = `${b64url(JSON.stringify({alg:'RS256',typ:'JWT'}))}.${b64url(JSON.stringify({
    iss: sa.client_email, scope:'https://www.googleapis.com/auth/spreadsheets',
    aud:'https://oauth2.googleapis.com/token', iat:now, exp:now+3600 }))}`;
  const signer = crypto.createSign('RSA-SHA256'); signer.update(unsigned);
  const assertion = `${unsigned}.${signer.sign(sa.private_key,'base64url')}`;
  const r = await fetch('https://oauth2.googleapis.com/token',{method:'POST',
    headers:{'Content-Type':'application/x-www-form-urlencoded'},
    body:new URLSearchParams({grant_type:'urn:ietf:params:oauth:grant-type:jwt-bearer',assertion})});
  const d = await r.json().catch(()=>({}));
  if (!r.ok || !d.access_token) throw new Error('Falha ao autenticar no Google Sheets.');
  return d.access_token;
}
function normalize(key, rows) {
  const out = [];
  for (const r of rows.slice(6)) {
    if (!r || !r.some(c => String(c||'').trim())) continue;
    let it = null;
    if (key==='receitas') it={data:isoDate(r[1]),desc:r[2],categoria:r[3]||'Receita',valor:num(r[4]),pago:truthy(r[5]),tipo:'receita',area:'pessoal'};
    else if (key==='comissoes') it={data:isoDate(r[1]),desc:`Comissão — ${r[2]||''} ${r[4]||''}`.trim(),categoria:'Comissões',valor:num(r[5]),pago:truthy(r[6]),tipo:'receita',area:'comissoes'};
    else if (key==='despesas') it={data:isoDate(r[1]),desc:r[2],categoria:r[3]||'Despesa',valor:num(r[5]),pago:truthy(r[6]),tipo:/movimenta/i.test(r[2]||'')?'movimentacao':'despesa',area:'pessoal',forma:r[8]||''};
    else if (key==='trafego') it={data:isoDate(r[1]),desc:r[4]||r[2],categoria:r[2]||'Tráfego',valor:num(r[5]),pago:truthy(r[6]),tipo:'despesa',area:'trafego',origem:r[2]||''};
    else if (key==='cartao') it={data:isoDate(r[1]),desc:r[2],categoria:r[3]||'Cartão',valor:num(r[6]),pago:truthy(r[7]),tipo:'despesa',area:'pessoal',contaNome:r[3]||''};
    else if (key==='impostos') it={data:isoDate(r[1]),desc:r[2],categoria:'Impostos e MEI',valor:num(r[3]),pago:truthy(r[4]),tipo:'despesa',area:'negocio'};
    if (it && it.desc && !isExample(it.desc) && it.valor>0)
      out.push({...it, fonte:TABS[key], dedupe:hash(`${it.data}|${it.desc}|${it.valor}|${key}`)});
  }
  return out;
}
async function readSheet(sa) {
  const token = await sheetsToken(sa);
  const ranges = Object.values(TABS).map(t=>`ranges=${encodeURIComponent(`${t}!A1:Q200`)}`).join('&');
  const r = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${SHEET_ID}/values:batchGet?${ranges}`,
    {headers:{Authorization:`Bearer ${token}`}});
  if (!r.ok) return null;
  const data = await r.json(); const byTab = {};
  Object.keys(TABS).forEach((k,i)=>{ byTab[k]=data.valueRanges?.[i]?.values||[]; });
  return byTab;
}

export async function financeiroHandler(req, res) {
  try {
    const owner = await requireOwner(req);
    const db = createFirestoreClient();
    if (!db) return sendJson(res, 503, { error:'Banco do CRM não configurado no servidor.' });
    let sa; try { sa = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON || ''); } catch { sa = null; }
    const body = typeof req.body==='string' ? JSON.parse(req.body||'{}') : (req.body||{});
    const action = String(req.query?.action || body.action || '');

    if (req.method==='POST' && action==='conta') {
      const nome = clean(body.nome,80);
      if (!nome) return sendJson(res,400,{error:'Nome da conta/cartão obrigatório.'});
      const id = 'conta-'+hash(owner.uid+'|'+nome.toLowerCase());
      await db.setDoc(`financeiro_contas/${id}`, { ownerUid:owner.uid, nome,
        banco:clean(body.banco,60), tipo:['conta','cartao','carteira'].includes(body.tipo)?body.tipo:'conta',
        limite:num(body.limite), fechamento:num(body.fechamento), vencimento:num(body.vencimento),
        saldoInicial:num(body.saldoInicial), final4:clean(body.final4,4).replace(/\D/g,''),
        atualizadoEm:new Date().toISOString() });
      return sendJson(res,200,{ok:true,id});
    }
    if (req.method==='POST' && action==='sync-meta') {
      const token = process.env.META_ADS_ACCESS_TOKEN || '';
      const acct = String(process.env.META_AD_ACCOUNT_ID || '1524724069485732').replace(/^act_/,'');
      if (!token) return sendJson(res,503,{error:'Token Meta não configurado no servidor do CRM (META_ADS_ACCESS_TOKEN).'});
      const url = `https://graph.facebook.com/v21.0/act_${acct}/insights?level=campaign&time_increment=1&date_preset=last_90d&fields=campaign_name,spend,actions&limit=500&access_token=${encodeURIComponent(token)}`;
      const r = await fetch(url); const d = await r.json().catch(()=>({}));
      if (!r.ok) return sendJson(res,502,{error:'Meta recusou a leitura de gasto (token/permissão). Nenhuma campanha foi alterada.'});
      let novos=0;
      for (const row of (d.data||[])) {
        const valor = num(row.spend); if (!(valor>0)) continue;
        const conversas = (row.actions||[]).filter(a=>/messaging_conversation_started/.test(a.action_type||''))
          .reduce((s,a)=>s+num(a.value),0);
        const dedupe = hash(`meta|${row.date_start}|${row.campaign_name}|${valor}`);
        const created = await db.createDocIfAbsent(`financeiro_lancamentos/${dedupe}`, {
          ownerUid:owner.uid, data:row.date_start, desc:`Meta Ads — ${clean(row.campaign_name,100)}`,
          categoria:'Meta (Facebook/Instagram)', valor, pago:true, tipo:'despesa', area:'trafego',
          origem:'Meta Ads', conversas, fonte:'Meta Ads (sync)', dedupe, criadoEm:new Date().toISOString() });
        if (created) novos++;
      }
      return sendJson(res,200,{ok:true,novos,google:'Google Ads: falta developer token/OAuth no servidor — gasto entra pela planilha/aba Tráfego por enquanto.'});
    }
    if (req.method==='POST') {
      const tipo = ['receita','despesa','trafego','comissao','movimentacao'].includes(body.tipo)?body.tipo:'despesa';
      if (!clean(body.desc) || !(+body.valor>0) || !/^\d{4}-\d{2}-\d{2}$/.test(body.data||''))
        return sendJson(res,400,{error:'Lançamento inválido.'});
      const dedupe = hash(`${body.data}|${clean(body.desc)}|${+body.valor}|manual|${Date.now()}`);
      await db.setDoc(`financeiro_lancamentos/${dedupe}`, { ownerUid:owner.uid, data:body.data,
        desc:clean(body.desc), categoria:clean(body.categoria,60)||'Outros', valor:+body.valor,
        pago:!!body.pago, tipo: tipo==='comissao'?'receita':tipo==='trafego'?'despesa':tipo,
        area: tipo==='trafego'?'trafego':tipo==='comissao'?'comissoes':(['pessoal','negocio'].includes(body.area)?body.area:'pessoal'),
        contaId:clean(body.contaId,80), contaNome:clean(body.contaNome,80),
        origem:clean(body.origem,100), destino:clean(body.destino,100),
        forma:clean(body.forma,40), comprovante:clean(body.comprovante,300),
        fonte:'Financeiro (manual)', dedupe, criadoEm:new Date().toISOString() });
      return sendJson(res,200,{ok:true,id:dedupe});
    }
    if (req.method==='PATCH') {
      const id = clean(body.id,80); if (!id) return sendJson(res,400,{error:'id obrigatório.'});
      const doc = await db.getDoc(`financeiro_lancamentos/${id}`);
      if (!doc || doc.ownerUid!==owner.uid) return sendJson(res,404,{error:'Lançamento não encontrado.'});
      await db.patchDoc(`financeiro_lancamentos/${id}`, { pago:!!body.pago });
      return sendJson(res,200,{ok:true});
    }
    if (req.method==='DELETE') {
      const id = clean(body.id || req.query?.id,80); if (!id) return sendJson(res,400,{error:'id obrigatório.'});
      const doc = await db.getDoc(`financeiro_lancamentos/${id}`);
      if (!doc || doc.ownerUid!==owner.uid) return sendJson(res,404,{error:'Lançamento não encontrado.'});
      await db.commit([{path:`financeiro_lancamentos/${id}`, delete:true}]);
      return sendJson(res,200,{ok:true});
    }

    // GET: banco próprio + importação da planilha (anti-duplicação) + contas
    let sheetInfo = { ok:false };
    let recorrentes = [], metas = [];
    if (sa?.client_email) {
      const byTab = await readSheet(sa).catch(()=>null);
      if (byTab) {
        sheetInfo = { ok:true };
        const imported = ['receitas','comissoes','despesas','trafego','cartao','impostos']
          .flatMap(k=>normalize(k,byTab[k]));
        for (const it of imported)
          await db.createDocIfAbsent(`financeiro_lancamentos/${it.dedupe}`,
            {...it, ownerUid:owner.uid, criadoEm:new Date().toISOString()});
        recorrentes = byTab.recorrentes.slice(6).filter(r=>r?.[0]&&!isExample(r[0]))
          .map(r=>({desc:r[0],categoria:r[1]||'',valor:num(r[2]),dia:r[3]||'',ativa:truthy(r[5]),anual:num(r[8])||num(r[2])*12}));
        metas = byTab.metas.slice(6).filter(r=>r?.[0]&&!isExample(r[0]))
          .map(r=>({nome:r[0],objetivo:num(r[1]),guardado:num(r[2]),meses:num(r[5]),porMes:num(r[6])}));
      } else sheetInfo = { ok:false, shareWith:sa.client_email };
    }

    // Lançamentos reais confirmados pelo leo (01/01/2027) direto no banco,
    // sem depender do compartilhamento da planilha. Anti-duplicação por id fixo.
    const reais = [
      { data:'2026-12-29', desc:'Meta Ads', categoria:'Meta (Facebook/Instagram)', valor:34.65, pago:true, tipo:'despesa', area:'trafego', origem:'Meta Ads', destino:'', forma:'', fonte:'Importado direto (confirmado)' },
      { data:'2026-12-31', desc:'Meta Ads', categoria:'Meta (Facebook/Instagram)', valor:34.17, pago:true, tipo:'despesa', area:'trafego', origem:'Meta Ads', destino:'', forma:'', fonte:'Importado direto (confirmado)' },
      { data:'2027-01-01', desc:'Movimentação Itaú pessoal → C6 empresa', categoria:'Movimentação entre contas', valor:920.91, pago:true, tipo:'movimentacao', area:'pessoal', origem:'Itaú pessoal', destino:'C6 empresa', contaNome:'Itaú pessoal', forma:'Pix', fonte:'Importado direto (confirmado)' },
    ];
    for (const it of reais) {
      const dedupe = hash(`real|${it.data}|${it.desc}|${it.valor}`);
      await db.createDocIfAbsent(`financeiro_lancamentos/${dedupe}`,
        {...it, ownerUid:owner.uid, dedupe, criadoEm:new Date().toISOString()});
    }
    // pré-cadastro conhecido (sem limite inventado)
    for (const nome of ['Itaú pessoal','C6 empresa','Nubank Gold']) {
      const id='conta-'+hash(owner.uid+'|'+nome.toLowerCase());
      await db.createDocIfAbsent(`financeiro_contas/${id}`, { ownerUid:owner.uid, nome,
        banco:nome.split(' ')[0], tipo:nome.includes('Nubank')?'cartao':'conta',
        limite:0, fechamento:0, vencimento:0, saldoInicial:0, final4:'', atualizadoEm:new Date().toISOString() });
    }
    const [lanc, contas] = await Promise.all([
      db.query('financeiro_lancamentos',{where:{field:'ownerUid',op:'EQUAL',value:owner.uid},limit:1000}),
      db.query('financeiro_contas',{where:{field:'ownerUid',op:'EQUAL',value:owner.uid},limit:100}),
    ]);
    const testes = lanc.filter(r=>/teste/i.test(r.data.desc||'') && Math.abs((+r.data.valor||0)-1)<0.005);
    for (const t of testes) await db.commit([{path:`financeiro_lancamentos/${t.id}`, delete:true}]);
    const limpos = lanc.filter(r=>!testes.includes(r));
    return sendJson(res,200,{
      items:limpos.map(r=>({id:r.id,...r.data})),
      contas:contas.map(r=>({id:r.id,...r.data})),
      recorrentes, metas, planilha:sheetInfo,
      banco:'Firestore do CRM (financeiro_lancamentos + financeiro_contas)',
      fonte:'Banco próprio + importação da planilha Google' });
  } catch (e) { return sendJson(res, e.statusCode||500, { error:e.message||'Erro no financeiro.' }); }
}
