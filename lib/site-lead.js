import crypto from 'node:crypto';
import { codigoValido, arteDeUtmContent, carimbosTransicao } from './origem.js';
import { META_CONSENTIMENTO_COOKIE_VERSAO } from './meta-consentimento.js';
import { sanitizeGclid, patchGoogleConsentimento, GOOGLE_CONSENTIMENTO_CAMPOS } from './google-ads.js';
const clean = (v, max=300) => String(v ?? '').replace(/\s+/g,' ').trim().slice(0,max);
const digits = v => String(v ?? '').replace(/\D/g,'');
const norm = v => clean(v,300).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'');
function parseCidadeUf(value){
  const raw=clean(value,120); const m=raw.match(/^(.*?)[\s\/,-]+([A-Za-z]{2})$/);
  return m ? {cidade:clean(m[1],100), uf:m[2].toUpperCase()} : {cidade:raw, uf:''};
}
function validateSiteLead(p={}){
  if (!p || typeof p!=='object' || Array.isArray(p)) return {error:'invalid_payload'};
  // Campos de contato precisam ser texto/número: objeto/array aqui é
  // payload forjado (clean() coagiria para "[object Object]").
  for (const campo of ['nome','whatsapp','telefone','email','cpf','request_id','consentimento_lgpd','cidade','website','gclid','google_consent','consentimento_google','idades','vidas_idades','plano','plano_escolhido','codigo','pagina','landing_page']) {
    const v=p[campo];
    if (v!==undefined && v!==null && typeof v!=='string' && typeof v!=='number') return {error:'invalid_payload'};
    if (typeof v==='string' && v.length>1000) return {error:'invalid_payload'};
  }
  if (clean(p.website)) return {error:'spam_rejected'};
  if (!['sim','true','1'].includes(clean(p.consentimento_lgpd).toLowerCase())) return {error:'consent_required'};
  const nome=clean(p.nome,120); let telefone=digits(p.whatsapp||p.telefone);
  if (telefone.length===13 && telefone.startsWith('55')) telefone=telefone.slice(2);
  if (nome.length<2 || ![10,11].includes(telefone.length)) return {error:'invalid_lead'};
  // DDD brasileiro (11-99) e celular de 11 dígitos começando com 9.
  const ddd=Number(telefone.slice(0,2));
  if (!(ddd>=11 && ddd<=99) || (telefone.length===11 && telefone[2]!=='9')) return {error:'invalid_lead'};
  const email=clean(p.email,160).toLowerCase();
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return {error:'invalid_email'};
  // CPF só fica no CRM do dono: fora de link público, Meta e logs.
  // Parcial/legado sem CPF continua aceito; CPF presente precisa ser válido.
  const cpf=digits(p.cpf).slice(0,11);
  const validCpf=cpf.length===11 && !/^(\d)\1{10}$/.test(cpf) && [9,10].every(len=>{let s=0;for(let i=0;i<len;i+=1)s+=Number(cpf[i])*(len+1-i);const r=(s*10)%11;return (r===10?0:r)===Number(cpf[len]);});
  if (cpf && !validCpf) return {error:'invalid_cpf'};
  const completo=clean(p.progresso_status,30).toLowerCase()!=='parcial';
  if (completo && (!email || !validCpf || telefone.length!==11)) return {error:'invalid_lead'};
  const requestId=clean(p.request_id,100);
  if (!/^[A-Za-z0-9._:-]{8,100}$/.test(requestId)) return {error:'invalid_request_id'};
  return {nome,telefone,email,cpf,requestId};
}
function buildLeadDocument(p, {ownerUid, organizationId, now=new Date()}={}){
  const v=validateSiteLead(p); if(v.error) return v;
  const {cidade,uf}=parseCidadeUf(p.cidade); const iso=now.toISOString();
  // Arte do utm_content (validado, sem PII). Sem codigo explicito, o
  // prefixo da arte (sm1-15 -> SM1) e evidencia de campanha.
  const arte=arteDeUtmContent(p.utm_content);
  // Calculadora planos.html (GOOGLE1): aliases cidade/idades/plano/valor.
  const idades=clean(p.idades||p.vidas_idades,200);
  const planoEscolhido=clean(p.plano||p.plano_escolhido,500);
  const valorBruto=typeof p.valor==='number'?p.valor:clean(p.valor_simulado??p.valor,60);
  const valorNum=typeof valorBruto==='number'
    ? (Number.isFinite(valorBruto)&&valorBruto>0?Math.round(valorBruto*100)/100:null)
    : (()=>{const raw=String(valorBruto).replace(/[^\d,.-]/g,'');if(!raw)return null;
      const n=Number(raw.includes(',')?raw.replace(/\./g,'').replace(',','.'):raw);
      return Number.isFinite(n)&&n>0?Math.round(n*100)/100:null;})();
  const pagina=clean(p.pagina||p.landing_page,200);
  const ehPlanos=codigoValido(p.codigo)==='GOOGLE1'||/planos\.html/i.test(pagina);
  // gclid so com consentimento especifico Google; sem consentimento o
  // identificador do clique e descartado (nunca grava p/ remarketing).
  const googleConsent=patchGoogleConsentimento(p,{fonte:ehPlanos?'site-planos':'cookie-site',agoraIso:iso});
  const gclid=googleConsent.googleConsentimento===true?sanitizeGclid(p.gclid):'';
  const codigoCampanha=codigoValido(p.codigo)
    || (arte.arteCodigo ? codigoValido(arte.arteCodigo.split('-')[0]) : '');
  const details=[['Modalidade',p.tipo],['Para quem',p.para_quem],['Preferência econômico/completo',p.perfil_preferencia],['Perfil profissional',p.perfil_profissional],['Acomodação',p.acomodacao],['Escolha da rede recomendada',p.rede_escolha],['Unidades de rede mostradas',p.rede_recomendada],['Dependentes',p.dependentes],['Cobertura',p.cobertura],['Coparticipação',p.coparticipacao],['Odontológico',p.odonto],['CEP',p.cep],['Plano escolhido',planoEscolhido],['Idades',idades],['Valor simulado',valorNum?String(valorNum):''],['Resultado da simulação',p.resultado_simulacao],['Tabela de referência',p.tabela_referencia],['Progresso do quiz',p.progresso_status],['Etapa atual',p.etapa_atual],['Plano atual',p.plano_atual],['Vidas/idades',idades],['Perfil de interesse',p.perfil_interesse],['Código do anúncio',p.codigo],['Origem',p.origem],['Página',pagina],['UTM source',p.utm_source],['UTM medium',p.utm_medium],['UTM campaign',p.utm_campaign],['UTM content',p.utm_content],['UTM term',p.utm_term]]
    .map(([k,val])=>[k,clean(val,300)]).filter(([,val])=>val).map(([k,val])=>`${k}: ${val}`).join('\n');
  const doc={
    nome:v.nome, searchNome:norm(v.nome), telefone:v.telefone, telefoneNormalizado:v.telefone, searchTelefone:v.telefone,
    email:v.email, searchEmail:norm(v.email), cpf:v.cpf, searchCpf:v.cpf, cidade, uf, status:'Novo',
    operadoraAtual:clean(p.operadora_atual,80), vigenciaAtual:/^\d{4}-\d{2}-\d{2}$/.test(clean(p.vigencia_atual,10))?clean(p.vigencia_atual,10):'', fonteVerificada:['cliente-informou','carteirinha','boleto','portal','outro'].includes(clean(p.fonte_verificada,30))?clean(p.fonte_verificada,30):'',
    obs:`Lead recebido pelo site Hapvida.${details?'\n'+details:''}`,
    motivoPerda:'', followUpDate:'', abertura:iso, ultimoContato:iso, updatedAt:iso,
    createdBy:'site-hapvida', updatedBy:'site-hapvida', responsavelId:ownerUid, vendedorId:ownerUid,
    organizationId:organizationId||ownerUid, userId:ownerUid,
    fonteVenda:'Site Hapvida', fonte:'Site Hapvida', origin:'site-hapvida', origin_id:v.requestId,
    codigoAnuncio:clean(p.codigo,80), consentimentoLgpd:true,
    idades, planoEscolhido,
    simulacao:{cidade:clean(p.cidade,120),idades,plano:planoEscolhido,valor:valorNum,codigo:clean(p.codigo,80),pagina},
    // Google Ads offline: gclid + tupla de consentimento (ou vazio).
    gclid, gclidCapturadoEm:gclid?iso:'',
    googleAds:gclid?{gclid,capturadoEm:iso,fonte:ehPlanos?'planos.html':'site'}:{gclid:'',capturadoEm:'',fonte:''},
    googleConsentimento:googleConsent.googleConsentimento??null,
    googleConsentimentoEm:googleConsent.googleConsentimentoEm||'',
    googleConsentimentoFonte:googleConsent.googleConsentimentoFonte||'',
    googleConsentimentoTextoVersao:googleConsent.googleConsentimentoTextoVersao||'',
    googleConsentimentoRevogadoEm:googleConsent.googleConsentimentoRevogadoEm||'',
    // Medicao Meta so com cookie aceito (texto do banner cobre Meta);
    // LGPD generico nao autoriza. Revogacao posterior: metaConsentimento=false.
    metaConsentimento:clean(p.cookie_consent,20).toLowerCase()==='accepted',
    metaConsentimentoEm:clean(p.cookie_consent,20).toLowerCase()==='accepted'?iso:'',
    metaConsentimentoFonte:clean(p.cookie_consent,20).toLowerCase()==='accepted'?'cookie-site':'',
    metaConsentimentoTextoVersao:clean(p.cookie_consent,20).toLowerCase()==='accepted'?META_CONSENTIMENTO_COOKIE_VERSAO:'',
    metaConsentimentoRevogadoEm:'',
    // Origem estruturada (item 11): codigo so se for campanha conhecida.
    origem:codigoCampanha==='GOOGLE1'?'Google':'Site Hapvida',
    campanha:codigoCampanha, codigoOrigem:codigoCampanha,
    origemEvidencia:codigoValido(p.codigo) ? 'codigoAnuncio'
      : codigoCampanha ? 'utm_content' : 'fonte',
    arteCodigo:arte.arteCodigo, arteId:arte.arteId,
    arteNome:arte.arteNome, arteEvidencia:arte.arteEvidencia,
    quiz:{progresso:clean(p.progresso_status,30)||'completo',etapaAtual:clean(p.etapa_atual,60),paraQuem:clean(p.para_quem,120),perfilPreferencia:clean(p.perfil_preferencia,80),perfilProfissional:clean(p.perfil_profissional,120),acomodacao:clean(p.acomodacao,80),redeEscolha:clean(p.rede_escolha,120),redeRecomendada:clean(p.rede_recomendada,500),dependentes:clean(p.dependentes,80),cobertura:clean(p.cobertura,80),coparticipacao:clean(p.coparticipacao,80),odonto:clean(p.odonto,80),cep:clean(p.cep,20),idades,planoAtual:clean(p.plano_atual,200),planoEscolhido,modalidade:clean(p.tipo,120),cidadeUf:clean(p.cidade,120),origem:clean(p.origem,200),codigo:clean(p.codigo,80),pagina,resultadoSimulacao:clean(p.resultado_simulacao,1000),tabelaReferencia:clean(p.tabela_referencia,500),utmSource:clean(p.utm_source,200),utmMedium:clean(p.utm_medium,200),utmCampaign:clean(p.utm_campaign,200),utmContent:clean(p.utm_content,200),utmTerm:clean(p.utm_term,200)},
    historicoStatus:[{de:null,para:'Novo',em:iso,por:'site-hapvida',motivo:'Lead do site'}]
  };
  // Quiz completo com cidade+idades+modalidade = triagem completa na
  // entrada (carimbo uma vez; update progressivo nao apaga, ver abaixo).
  Object.assign(doc, carimbosTransicao({}, {
    cidade, status:doc.status,
    idades, paraQuem:clean(p.para_quem,120),
    quiz:{modalidade:clean(p.tipo,120), paraQuem:clean(p.para_quem,120)},
  }, iso));
  // planos.html/GOOGLE1: id deterministico por telefone, p/ dois envios
  // simultaneos da calculadora cairem no mesmo lead (409 -> update).
  const id=ehPlanos
    ? 'planos_'+crypto.createHash('sha256').update(v.telefone).digest('hex').slice(0,40)
    : 'site_'+crypto.createHash('sha256').update(v.requestId).digest('hex').slice(0,40);
  return {id,doc,iso};
}
function firestoreValue(value){
  if (value===null||value===undefined) return {nullValue:null};
  if (typeof value==='boolean') return {booleanValue:value};
  if (typeof value==='number') return Number.isInteger(value)?{integerValue:String(value)}:{doubleValue:value};
  if (Array.isArray(value)) return {arrayValue:{values:value.map(firestoreValue)}};
  if (typeof value==='object') return {mapValue:{fields:Object.fromEntries(Object.entries(value).map(([k,v])=>[k,firestoreValue(v)]))}};
  return {stringValue:String(value)};
}
function toFirestoreFields(doc, iso){
  const fields=Object.fromEntries(Object.entries(doc).map(([k,v])=>[k,firestoreValue(v)]));
  fields.createdAtTs={timestampValue:iso}; fields.updatedAtTs={timestampValue:iso};
  return fields;
}
// Atualização progressiva do quiz: requisição antiga/fora de ordem (etapa
// anterior ao CPF/e-mail) não pode apagar dado já gravado. Campo de contato
// vazio sai do PATCH em vez de sobrescrever o valor existente.
function buildUpdateFields(doc, iso){
  const fields=toFirestoreFields(doc, iso);
  delete fields.abertura; delete fields.createdAtTs; delete fields.historicoStatus; delete fields.status;
  // Atribuição/organização já gravadas nunca são sobrescritas pelo update
  // progressivo: lead redistribuído (rodízio/manual) continua com o dono
  // atual, mesmo se o quiz reenviar o mesmo request_id.
  for (const k of ['responsavelId','vendedorId','supervisorId','userId','organizationId','createdBy','historicoAtribuicao']) {
    delete fields[k];
  }
  for (const k of ['cpf','searchCpf','email','searchEmail','cidade','uf','operadoraAtual','vigenciaAtual','fonteVerificada',
    'arteCodigo','arteId','arteNome','arteEvidencia','triagemCompletaEm','campanha','codigoOrigem','metaConsentimentoEm','metaConsentimentoFonte','metaConsentimentoTextoVersao','metaConsentimentoRevogadoEm']) {
    if (!doc[k]) delete fields[k];
  }
  // Consentimento Meta nunca entra no update progressivo: a decisao da
  // criacao (cookie) ou da ficha (WhatsApp) vale, e um reenvio do quiz
  // nao desfaz uma revogacao registrada entre uma etapa e outra.
  for (const k of ['metaConsentimento','metaConsentimentoEm','metaConsentimentoFonte',
    'metaConsentimentoTextoVersao','metaConsentimentoRevogadoEm']) delete fields[k];
  // Google: sem decisao nova (null) nao mexe na tupla gravada; sim/nao
  // explicito atualiza (revogacao propaga). gclid vazio nao apaga o
  // capturado; simulacao/idades/plano vazios nao apagam o gravado.
  if (doc.googleConsentimento!==true && doc.googleConsentimento!==false) {
    for (const k of GOOGLE_CONSENTIMENTO_CAMPOS) delete fields[k];
    delete fields.gclid; delete fields.gclidCapturadoEm; delete fields.googleAds;
  } else if (!doc.gclid) {
    delete fields.gclid; delete fields.gclidCapturadoEm; delete fields.googleAds;
  }
  if (!doc.idades) delete fields.idades;
  if (!doc.planoEscolhido) delete fields.planoEscolhido;
  const sim=doc.simulacao||{};
  if (!sim.idades && !sim.plano && !sim.valor) delete fields.simulacao;
  return fields;
}
export {buildLeadDocument,validateSiteLead,parseCidadeUf,toFirestoreFields,buildUpdateFields};
