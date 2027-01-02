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


const DRIVE_ROOT = process.env.FINANCEIRO_DRIVE_FOLDER_ID || '1lZQAAvXxCBSC7Z2oi72eUnKunzzT4goX';
async function driveToken(sa){
  const now=Math.floor(Date.now()/1000);
  const unsigned=`${b64url(JSON.stringify({alg:'RS256',typ:'JWT'}))}.${b64url(JSON.stringify({
    iss:sa.client_email,scope:'https://www.googleapis.com/auth/drive',
    aud:'https://oauth2.googleapis.com/token',iat:now,exp:now+3600}))}`;
  const signer=crypto.createSign('RSA-SHA256');signer.update(unsigned);
  const r=await fetch('https://oauth2.googleapis.com/token',{method:'POST',
    headers:{'Content-Type':'application/x-www-form-urlencoded'},
    body:new URLSearchParams({grant_type:'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion:`${unsigned}.${signer.sign(sa.private_key,'base64url')}`})});
  const d=await r.json().catch(()=>({}));return d.access_token||null;
}
async function driveFolder(token,name,parent){
  const q=encodeURIComponent(`name='${name.replace(/'/g,"")}' and '${parent}' in parents and mimeType='application/vnd.google-apps.folder' and trashed=false`);
  const r=await fetch(`https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id)`,
    {headers:{Authorization:`Bearer ${token}`}});
  const d=await r.json().catch(()=>({}));
  if(d.files?.[0]?.id)return d.files[0].id;
  const c=await fetch('https://www.googleapis.com/drive/v3/files',{method:'POST',
    headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},
    body:JSON.stringify({name,mimeType:'application/vnd.google-apps.folder',parents:[parent]})});
  const cd=await c.json().catch(()=>({}));return cd.id||null;
}
async function driveUpload(sa,{nome,mime,dataUrl,categoria,data}){
  try{
    if(!sa?.client_email)return null;
    const token=await driveToken(sa);if(!token)return null;
    const cat=clean(categoria,60)||'Outros';
    const mes=/^\d{4}-\d{2}/.test(data||'')?data.slice(0,7):new Date().toISOString().slice(0,7);
    const catId=await driveFolder(token,cat,DRIVE_ROOT);if(!catId)return null;
    const mesId=await driveFolder(token,mes,catId);if(!mesId)return null;
    const b64=dataUrl.split(',')[1]||'';
    const boundary='fin'+Date.now();
    const meta=JSON.stringify({name:nome||'comprovante',parents:[mesId]});
    const body=Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Type: application/json\r\n\r\n${meta}\r\n--${boundary}\r\nContent-Type: ${mime}\r\nContent-Transfer-Encoding: base64\r\n\r\n`),
      Buffer.from(b64),Buffer.from(`\r\n--${boundary}--`)]);
    const r=await fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,webViewLink',
      {method:'POST',headers:{Authorization:`Bearer ${token}`,
        'Content-Type':`multipart/related; boundary=${boundary}`},body});
    const d=await r.json().catch(()=>({}));
    return r.ok?{driveId:d.id,driveLink:d.webViewLink||'',pasta:`Financeiro/Comprovantes/${cat}/${mes}`}:null;
  }catch{return null;}
}
export async function financeiroHandler(req, res) {
  try {
    const owner = await requireOwner(req);
    const db = createFirestoreClient();
    if (!db) return sendJson(res, 503, { error:'Banco do CRM não configurado no servidor.' });
    let sa; try { sa = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON || ''); } catch { sa = null; }
    const body = typeof req.body==='string' ? JSON.parse(req.body||'{}') : (req.body||{});
    const action = String(req.query?.action || body.action || '');

    if (req.method==='POST' && action==='comprovante') {
      const dataUrl=String(body.dataUrl||'');
      if (!/^data:(image\/(jpeg|png|webp)|application\/pdf);base64,[A-Za-z0-9+/=]+$/.test(dataUrl))
        return sendJson(res,400,{error:'Comprovante inválido (imagem ou PDF).'});
      if (dataUrl.length>900000) return sendJson(res,413,{error:'Comprovante grande demais (máx. ~650 KB). Tire foto menor.'});
      const id='comp-'+hash(owner.uid+'|'+Date.now()+'|'+dataUrl.slice(-64));
      const drive=await driveUpload(sa,{nome:clean(body.nome,120),mime:clean(body.mime,60),
        dataUrl,categoria:body.categoria,data:body.data});
      await db.setDoc(`financeiro_comprovantes/${id}`,{ownerUid:owner.uid,
        nome:clean(body.nome,120),mime:clean(body.mime,60),dataUrl,
        categoria:clean(body.categoria,60),driveId:drive?.driveId||'',
        driveLink:drive?.driveLink||'',drivePasta:drive?.pasta||'',
        criadoEm:new Date().toISOString()});
      return sendJson(res,200,{ok:true,id,drive:!!drive,pasta:drive?.pasta||'',
        avisoDrive:drive?'':(sa?.client_email?
          `Drive: compartilhe a pasta Financeiro/Comprovantes com ${sa.client_email} (editor) para espelhar lá. Banco já salvou.`:
          'Drive não configurado no servidor. Banco já salvou.')});
    }
    if (req.method==='GET' && action==='comprovante') {
      const id=clean(req.query?.id,80);
      const doc=id?await db.getDoc(`financeiro_comprovantes/${id}`):null;
      if (!doc||doc.ownerUid!==owner.uid) return sendJson(res,404,{error:'Comprovante não encontrado.'});
      return sendJson(res,200,{nome:doc.nome,mime:doc.mime,dataUrl:doc.dataUrl});
    }
    if (req.method==='POST' && action==='conta') {
      const nome = clean(body.nome,80);
      if (!nome) return sendJson(res,400,{error:'Nome da conta/cartão obrigatório.'});
      const id = 'conta-'+hash(owner.uid+'|'+nome.toLowerCase());
      await db.setDoc(`financeiro_contas/${id}`, { ownerUid:owner.uid, nome,
        banco:clean(body.banco,60), tipo:['conta','cartao','carteira','investimento'].includes(body.tipo)?body.tipo:'conta',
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
        if (!(row.date_start>='2027-01-02')) continue;
        const dedupe = hash(`meta|${row.date_start}|${row.campaign_name}|${valor}`);
        const created = await db.createDocIfAbsent(`financeiro_lancamentos/${dedupe}`, {
          ownerUid:owner.uid, data:row.date_start, desc:`Meta Ads — ${clean(row.campaign_name,100)}`,
          categoria:'Meta (Facebook/Instagram)', valor, pago:true, tipo:'despesa', area:'trafego',
          origem:'Meta Ads', conversas, fonte:'Meta Ads (sync)', syncMeta:true, dedupe, criadoEm:new Date().toISOString() });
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
        forma:clean(body.forma,40), comprovante:clean(body.comprovante,300), comprovanteId:clean(body.comprovanteId,80),
        fonte:'Financeiro (manual)', manual:true, dedupe, criadoEm:new Date().toISOString() });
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

    // GET: banco próprio. Importação da planilha DESLIGADA (01/01/2027):
    // trouxe exemplos e inflou saldo/lançamentos. Só banco + reais abaixo.
    let sheetInfo = { ok:false, desligada:true };
    let recorrentes = [];
    // Print Cofrinhos Mercado Pago (01/01/2027): total R$ 886,67 =
    // Reserva casa R$ 524,17 + Cofrinho virada R$ 362,50; Lista de
    // presentes R$ 0. Sem objetivo inventado (objetivo 0 = só guardado).
    let metas = [
      { nome:'Reserva casa (Cofrinho Mercado Pago)', guardado:524.17, objetivo:0, fonte:'Mercado Pago Cofrinhos' },
      { nome:'Cofrinho virada (Mercado Pago)', guardado:362.50, objetivo:0, fonte:'Mercado Pago Cofrinhos' },
      { nome:'Lista de presentes (Mercado Pago)', guardado:0, objetivo:0, fonte:'Mercado Pago Cofrinhos' },
    ];
    // Lançamentos reais confirmados pelo leo (01/01/2027) direto no banco,
    // sem depender do compartilhamento da planilha. Anti-duplicação por id fixo.
    const reais = [
      { data:'2026-12-29', desc:'Meta Ads', categoria:'Meta (Facebook/Instagram)', valor:34.65, pago:true, tipo:'despesa', area:'trafego', origem:'Meta Ads', destino:'', forma:'', fonte:'Importado direto (confirmado)' },
      { data:'2026-12-31', desc:'Meta Ads', categoria:'Meta (Facebook/Instagram)', valor:34.17, pago:true, tipo:'despesa', area:'trafego', origem:'Meta Ads', destino:'', forma:'', fonte:'Importado direto (confirmado)' },
      { data:'2027-01-01', desc:'Movimentação Itaú pessoal → C6 empresa', categoria:'Movimentação entre contas', valor:920.91, pago:true, tipo:'movimentacao', area:'pessoal', origem:'Itaú pessoal', destino:'C6 empresa', contaNome:'Itaú pessoal', forma:'Pix', fonte:'Importado direto (confirmado)' },
      { data:'2027-01-01', desc:'Movimentação C6 empresa → Mercado Pago pessoal', categoria:'Transferência/Pró-labore', valor:150, pago:true, tipo:'movimentacao', area:'pessoal', origem:'C6 empresa', destino:'Mercado Pago pessoal', contaNome:'C6 empresa', forma:'Pix', fonte:'Financeiro (manual)', manual:true },
      { data:'2027-01-01', hora:'20:39', desc:'Meta Ads — operação 198615816200', categoria:'Meta (Facebook/Instagram)', valor:45.79, pago:true, tipo:'despesa', area:'trafego', origem:'Meta Ads', destino:'Meta (Facebook/Instagram)', contaNome:'Mercado Pago pessoal', forma:'Cartão Mercado Pago final 1308', fonte:'Financeiro (manual)', manual:true },
    ];
    for (const it of reais) {
      const dedupe = hash(`real|${it.data}|${it.desc}|${it.valor}`);
      await db.createDocIfAbsent(`financeiro_lancamentos/${dedupe}`,
        {...it, ownerUid:owner.uid, dedupe, criadoEm:new Date().toISOString()});
    }
    // pré-cadastro conhecido (sem limite inventado)
    for (const nome of ['Itaú pessoal','C6 empresa','Nubank Gold','Mercado Pago pessoal']) {
      const id='conta-'+hash(owner.uid+'|'+nome.toLowerCase());
      await db.createDocIfAbsent(`financeiro_contas/${id}`, { ownerUid:owner.uid, nome,
        banco:nome.includes('Mercado Pago')?'Mercado Pago':nome.split(' ')[0], tipo:nome.includes('Nubank')?'cartao':nome.includes('Mercado Pago')?'carteira':'conta',
        limite:0, fechamento:0, vencimento:0, saldoInicial:0, final4:'', atualizadoEm:new Date().toISOString() });
    }
    // Prints Itaú do leo (01/01/2027 21:56): conta corrente saldo R$ 0,00
    // (saldoInicial 920,91 - movimentação Pix 920,91 = 0), cartão Itaú
    // Platinum final 3993 fatura aberta R$ 0, limite disponível R$ 350,
    // melhor data de compras dia 15, investimentos R$ 2.312,02 (ativo).
    // Aplicado uma única vez (flag), id fixo por nome = sem duplicar.
    const itauFlagId='itau-prints-'+hash(owner.uid);
    if (!(await db.getDoc(`financeiro_meta/${itauFlagId}`))) {
      const ajustes=[
        { nome:'Itaú pessoal', banco:'Itaú', tipo:'conta', saldoInicial:920.91 },
        { nome:'Itaú Platinum', banco:'Itaú', tipo:'cartao', final4:'3993', limite:350, limiteDisponivel:350, melhorCompra:15, faturaAberta:0, saldoInicial:0 },
        { nome:'Investimentos Itaú', banco:'Itaú', tipo:'investimento', saldoInicial:2312.02 },
      ];
      for (const a of ajustes) {
        const id='conta-'+hash(owner.uid+'|'+a.nome.toLowerCase());
        const atual=await db.getDoc(`financeiro_contas/${id}`);
        await db.setDoc(`financeiro_contas/${id}`, { ...(atual||{}), ownerUid:owner.uid,
          limite:0, fechamento:0, vencimento:0, final4:'', ...a,
          atualizadoEm:new Date().toISOString() });
      }
      await db.setDoc(`financeiro_meta/${itauFlagId}`,{ownerUid:owner.uid,feitoEm:new Date().toISOString()});
    }
    // Vídeo bancos do leo (01/01/2027 21:57-22:00, 13min): saldos atuais
    // Nubank PF R$ 0 / fatura R$ 32,90, Nu Empresas R$ 0, 99Pay R$ 0,04,
    // C6 empresa R$ 1.073,61 (cheque especial R$ 2.000), Mercado Pago
    // R$ 134,42 e cartão Visa limite disponível R$ 2.958,50, total
    // R$ 60,37 fecha 11/jan. saldoInicial ajustado p/ saldo exibido bater
    // com movimentações já lançadas (C6: 302,70+920,91-150=1.073,61;
    // Mercado Pago: 30,21+150-45,79=134,42). Uma vez (flag), id por nome.
    const videoFlagId='video-bancos-'+hash(owner.uid);
    if (!(await db.getDoc(`financeiro_meta/${videoFlagId}`))) {
      const ajustesVideo=[
        { nome:'Nubank pessoal', banco:'Nubank', tipo:'conta', saldoInicial:0 },
        { nome:'Nubank Gold', banco:'Nubank', tipo:'cartao', faturaAberta:32.90, vencimentoTexto:'em ~20 dias', saldoInicial:0 },
        { nome:'Nu Empresas', banco:'Nubank', tipo:'conta', saldoInicial:0 },
        { nome:'99Pay', banco:'99Pay', tipo:'carteira', saldoInicial:0.04 },
        { nome:'C6 empresa', banco:'C6', tipo:'conta', saldoInicial:302.70, limite:2000, chequeEspecial:2000 },
        { nome:'Mercado Pago pessoal', banco:'Mercado Pago', tipo:'carteira', saldoInicial:30.21 },
        { nome:'Mercado Pago Visa', banco:'Mercado Pago', tipo:'cartao', limite:3018.87, limiteDisponivel:2958.50, faturaAberta:60.37, fechamento:11, saldoInicial:0 },
      ];
      for (const a of ajustesVideo) {
        const id='conta-'+hash(owner.uid+'|'+a.nome.toLowerCase());
        const atual=await db.getDoc(`financeiro_contas/${id}`);
        await db.setDoc(`financeiro_contas/${id}`, { ...(atual||{}), ownerUid:owner.uid,
          limite:0, fechamento:0, vencimento:0, final4:'', ...a,
          atualizadoEm:new Date().toISOString() });
      }
      await db.setDoc(`financeiro_meta/${videoFlagId}`,{ownerUid:owner.uid,feitoEm:new Date().toISOString()});
    }
    // Faturas vídeo v2: flag anterior já rodou sem vencimentoTexto;
    // reaplica só Nubank/MP Visa uma vez (sem inventar dia exato).
    const fatFlagId='faturas-video-v2-'+hash(owner.uid);
    if (!(await db.getDoc(`financeiro_meta/${fatFlagId}`))) {
      for (const a of [
        { nome:'Nubank Gold', faturaAberta:32.90, vencimentoTexto:'em ~20 dias' },
        { nome:'Mercado Pago Visa', faturaAberta:60.37, limiteDisponivel:2958.50, fechamento:11 },
      ]) {
        const id='conta-'+hash(owner.uid+'|'+a.nome.toLowerCase());
        const atual=await db.getDoc(`financeiro_contas/${id}`);
        if (atual) await db.setDoc(`financeiro_contas/${id}`, { ...atual, ...a, atualizadoEm:new Date().toISOString() });
      }
      await db.setDoc(`financeiro_meta/${fatFlagId}`,{ownerUid:owner.uid,feitoEm:new Date().toISOString()});
    }

    // Vídeo bancos 01/01/2027: resumos categoria jul-dez/2026 (455
    // transações Open Finance) agregados identificados em Todos.
    // movimentacao=fora saldo atual, sem duplicar existentes.
    const videoLanc=[
      ['Saúde',5874.14,22],['Transferências',4638.52,36],['Serviços digitais',3410.43,70],
      ['Compras',1752.17,24],['Educação',1491.15,4],['Veículo/transporte',1176.82,205],
      ['Bares/restaurantes',962.62,29],['Mercado',416.84,17],['Pagamentos',387.51,22],
      ['Não categorizado',350.57,14],['Prestadores',237.00,3],['Entretenimento',198.16,4],
      ['Impostos/tarifas',108.03,2],['Contas da casa',58.00,3],
    ].map(([categoria,valor,n])=>({data:'2026-12-31',
      desc:`Vídeo bancos jul–dez/2026 — ${categoria} (${n} transações)`,
      categoria,valor,sinal:-1,agregadoVideo:true,pago:true,tipo:'movimentacao',area:'pessoal',
      contaNome:'Nubank pessoal',origem:'Vídeo bancos (resumo Open Finance)',
      fonte:'Vídeo bancos 01/01/2027 (agregado)',manual:true}));
    videoLanc.push({data:'2026-12-31',desc:'Vídeo bancos jul–dez/2026 — Entradas totais',
      categoria:'Entradas',valor:19512.57,sinal:1,entrada:true,agregadoVideo:true,pago:true,tipo:'movimentacao',area:'pessoal',
      contaNome:'Nubank pessoal',origem:'Vídeo bancos (resumo Open Finance)',
      fonte:'Vídeo bancos 01/01/2027 (agregado)',manual:true});
    videoLanc.push({data:'2026-12-28',desc:'C6 empresa — saída (extrato vídeo)',
      categoria:'Transferências',valor:150,sinal:-1,agregadoVideo:true,pago:true,tipo:'movimentacao',area:'pessoal',
      contaNome:'C6 empresa',fonte:'Vídeo bancos 01/01/2027',manual:true});
    videoLanc.push({data:'2026-12-27',desc:'Google (extrato C6 vídeo)',
      categoria:'Serviços digitais',valor:180,sinal:-1,agregadoVideo:true,pago:true,tipo:'movimentacao',area:'negocio',
      contaNome:'C6 empresa',fonte:'Vídeo bancos 01/01/2027',manual:true});
    const videoIds=new Set();
    for(const it of videoLanc){
      const dedupe=hash(`video-lanc-v23|${owner.uid}|${it.data}|${it.desc}|${it.valor}`); it.dedupe=dedupe;
      videoIds.add(dedupe);
      // v24: upsert corrige categoria/valor/sinal trocados já gravados
      await db.setDoc(`financeiro_lancamentos/${dedupe}`,
        {...it,ownerUid:owner.uid,dedupe,criadoEm:new Date().toISOString()});
    }
    const [lanc, contas] = await Promise.all([
      db.query('financeiro_lancamentos',{where:{field:'ownerUid',op:'EQUAL',value:owner.uid},limit:1000}),
      db.query('financeiro_contas',{where:{field:'ownerUid',op:'EQUAL',value:owner.uid},limit:100}),
    ]);
    // Limpeza v2 01/01/2027 (única vez, flag no banco): apaga TUDO que não
    // seja os 3 reais — planilha, exemplos, teste e duplicados Meta sync.
    // Depois da flag, preserva só manual marcado (manual:true) e reais;
    // sync Meta futuro entra marcado syncMeta:true a partir de 02/01/2027.
    // v24: remove extras errados do vídeo (ex.: Saída C6 R$ 4.000,
    // Google R$ 29,90) e qualquer agregado de vídeo fora do conjunto exato.
    const erradosVideo=lanc.filter(r=>!videoIds.has(r.id)&&(
      /^Vídeo bancos/i.test(r.data.desc||'')||
      /saída c6|c6.*saída/i.test(r.data.desc||'')||
      (/google/i.test(r.data.desc||'')&&Math.abs((r.data.valor||0)-29.90)<0.01)||
      (Math.abs((r.data.valor||0)-4000)<0.01&&/c6/i.test(r.data.desc||''))));
    for(const t of erradosVideo) await db.commit([{path:`financeiro_lancamentos/${t.id}`,delete:true}]);
    const lancOk=lanc.filter(r=>!erradosVideo.includes(r));
    const reaisIds = new Set(reais.map(it=>hash(`real|${it.data}|${it.desc}|${it.valor}`)));
    const flagId = 'limpeza-v2-'+hash(owner.uid);
    const flag = await db.getDoc(`financeiro_meta/${flagId}`);
    let lixo;
    if (!flag) {
      lixo = lancOk.filter(r=>!reaisIds.has(r.id));
      for (const t of lixo) await db.commit([{path:`financeiro_lancamentos/${t.id}`, delete:true}]);
      await db.setDoc(`financeiro_meta/${flagId}`,{ownerUid:owner.uid,feitoEm:new Date().toISOString(),apagados:lixo.length});
    } else {
      lixo = lancOk.filter(r=>!reaisIds.has(r.id) && r.data.manual!==true && r.data.syncMeta!==true);
      for (const t of lixo) await db.commit([{path:`financeiro_lancamentos/${t.id}`, delete:true}]);
    }
    const videoVelho=lancOk.filter(r=>/^Vídeo bancos/.test(r.data.fonte||'')&&!videoIds.has(r.id));
    for(const t of videoVelho) await db.commit([{path:`financeiro_lancamentos/${t.id}`,delete:true}]);
    const limpos = lancOk.filter(r=>!lixo.includes(r)&&!videoVelho.includes(r));
    return sendJson(res,200,{
      items:limpos.map(r=>({id:r.id,...r.data})),
      contas:contas.map(r=>({id:r.id,...r.data})),
      recorrentes, metas, planilha:sheetInfo,
      banco:'Firestore do CRM (financeiro_lancamentos + financeiro_contas)',
      fonte:'Banco próprio (planilha desligada)' });
  } catch (e) { return sendJson(res, e.statusCode||500, { error:e.message||'Erro no financeiro.' }); }
}
