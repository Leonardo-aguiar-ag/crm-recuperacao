// Propostas compartilhaveis: token publico imprevisivel, snapshot HTML
// sanitizado e resumo para a lista do dono. Sem dados sensiveis de acesso
// (nada de IP/user-agent): so contagem e datas de abertura.
import crypto from 'node:crypto';

const TOKEN_RE = /^[A-Za-z0-9_-]{32,64}$/;
const MAX_HTML = 700000;

function gerarToken() {
  return crypto.randomBytes(24).toString('base64url'); // 32 chars, 192 bits
}
function tokenValido(token) {
  return typeof token === 'string' && TOKEN_RE.test(token);
}
function texto(v, max = 160) {
  return String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max);
}
function numero(v) {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : 0;
}
function telefoneWhatsapp(v) {
  let d = String(v || '').replace(/\D/g, '');
  if (d.startsWith('00')) d = d.slice(2);
  if (d.length === 10 || d.length === 11) d = '55' + d;
  return d.length >= 12 && d.length <= 15 ? d : '';
}

// Snapshot vem do gerador do CRM (dono autenticado), mas a pagina publica
// nunca deve executar codigo vindo do snapshot: remove tags ativas,
// handlers inline e URLs javascript:. Mantem classes/estilo da folha.
function sanitizarHtmlProposta(html) {
  let h = String(html || '');
  if (!h || h.length > MAX_HTML) return '';
  h = h.replace(/<script[\s\S]*?<\/script\s*>/gi, '')
    .replace(/<style[\s\S]*?<\/style\s*>/gi, '')
    .replace(/<(svg|math)[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<(iframe|object|embed|form|input|button|link|meta|base|video|audio|source|track)\b[^>]*>/gi, '')
    .replace(/<\/button\s*>/gi, '')
    // Sem links dentro da folha: cliente nao navega da proposta para
    // rotas do CRM nem para fora; texto do link permanece.
    .replace(/<\/?a\b[^>]*>/gi, '')
    .replace(/\son\w+\s*=\s*"[^"]*"/gi, '')
    .replace(/\son\w+\s*=\s*'[^']*'/gi, '')
    .replace(/\son\w+\s*=\s*[^\s>]+/gi, '')
    .replace(/(href|src)\s*=\s*"\s*javascript:[^"]*"/gi, '$1="#"')
    .replace(/(href|src)\s*=\s*'\s*javascript:[^']*'/gi, "$1='#'")
    .replace(/(src)\s*=\s*"\s*data:(?!image\/)[^"]*"/gi, '$1="#"')
    .replace(/\sstyle\s*=\s*"[^"]*(url\s*\(|expression\s*\()[^"]*"/gi, '')
    .replace(/\sstyle\s*=\s*'[^']*(url\s*\(|expression\s*\()[^']*'/gi, '');
  // Logo relativa precisa funcionar na rota publica /proposta/<token>.
  h = h.replace(/src="logo-nd-hv\.svg/g, 'src="/logo-nd-hv.svg')
    .replace(/src="logo\.png/g, 'src="/logo.png');
  return h;
}

const STATUS_COMERCIAL = ['enviada','acessou','negociando','aceitou','fechada','perdida'];
function statusComercialValido(v){return STATUS_COMERCIAL.includes(v);}
function normalizarEtiquetas(v){
  const arr = Array.isArray(v) ? v : String(v||'').split(',');
  return [...new Set(arr.map(x=>texto(x,40)).filter(Boolean))].slice(0,12);
}

function slugCliente(nome){
  const slug=String(nome||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'')
    .toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'').slice(0,48).replace(/-+$/,'');
  return slug||'cliente';
}
function validadeDiasValida(v){
  const n=Math.trunc(Number(v));
  return Number.isFinite(n)&&n>=1&&n<=90?n:7;
}
// Estrita p/ renovar/editar: invalido e erro do chamador, nunca 7 silencioso.
function validadeDiasEstrita(v){
  if(v==null||v===''||typeof v==='boolean')return null;
  const n=Number(v);
  return Number.isInteger(n)&&n>=1&&n<=90?n:null;
}
// Sessao de leitura: formato/tamanho validados (vira chave no documento).
const SESSAO_RE=/^[A-Za-z0-9_-]{2,64}$/;
function sessaoLeituraValida(v){return typeof v==='string'&&SESSAO_RE.test(v);}
function validarLeitura(body){
  if(!body||typeof body!=='object')return{erro:'Dados de leitura ausentes.'};
  if(!sessaoLeituraValida(body.sessao))return{erro:'Sessão de leitura inválida.'};
  const segundos=Number(body.segundos), pagina=Number(body.pagina);
  if(body.segundos!=null&&!Number.isFinite(segundos))return{erro:'Tempo de leitura inválido.'};
  if(body.pagina!=null&&!Number.isFinite(pagina))return{erro:'Página de leitura inválida.'};
  return{leitura:{
    sessao:body.sessao,
    segundos:Math.min(7200,Math.max(0,Math.trunc(segundos||0))),
    pagina:Math.min(100,Math.max(0,Math.trunc(pagina||0))),
  }};
}
function cpfDigitos(v){return String(v||'').replace(/\D/g,'');}
function cpfValido(v){
  const d=cpfDigitos(v);
  if(d.length!==11||/^(\d)\1{10}$/.test(d))return false;
  for(const t of [9,10]){
    let soma=0;
    for(let i=0;i<t;i++)soma+=Number(d[i])*(t+1-i);
    let dig=(soma*10)%11; if(dig===10)dig=0;
    if(dig!==Number(d[t]))return false;
  }
  return true;
}
function cpfMascarado(v){
  const d=cpfDigitos(v);
  return d.length===11?`***.${d.slice(3,6)}.${d.slice(6,9)}-**`:'';
}
// Hash do CPF so com segredo do servidor (HMAC): hash puro de CPF e
// reversivel por forca bruta (9 digitos livres). Sem segredo, nao guarda.
function cpfHash(v){
  const d=cpfDigitos(v);
  if(d.length!==11)return null;
  const segredo=process.env.PROPOSTAS_CPF_HMAC_SECRET||process.env.FIREBASE_SERVICE_ACCOUNT_JSON||'';
  if(!segredo)return null;
  const chave=crypto.createHash('sha256').update(String(segredo)).digest();
  return crypto.createHmac('sha256',chave).update(d).digest('hex');
}
// Aceite guardado/exibido: nunca CPF puro novo. Legado com cpf puro e
// tolerado na leitura convertendo p/ mascarado (sem propagar o puro).
function aceiteSeguro(aceite){
  if(!aceite||typeof aceite!=='object')return null;
  const out={
    nome:texto(aceite.nome,120),
    cpfMascarado:aceite.cpfMascarado||cpfMascarado(aceite.cpf),
    aceitoEm:aceite.aceitoEm||null,
  };
  const hash=aceite.cpfHash||(aceite.cpf?cpfHash(aceite.cpf):null);
  if(hash)out.cpfHash=hash;
  return out;
}
function validarAceite(body){
  if(!body||typeof body!=='object')return{erro:'Dados do aceite ausentes.'};
  const nome=texto(body.nome,120);
  if(nome.split(' ').filter(Boolean).length<2)return{erro:'Informe nome e sobrenome para confirmar o interesse.'};
  if(!cpfValido(body.cpf))return{erro:'CPF inválido. Confira os números digitados.'};
  return{aceite:aceiteSeguro({nome,cpf:cpfDigitos(body.cpf)})};
}
function etiquetasAutomaticas(meta,agoraIso){
  const out=[]; const aberturas=Number(meta&&meta.aberturas)||0;
  if(aberturas>=3)out.push('quente');
  const criado=meta&&meta.criadoEm?new Date(meta.criadoEm).getTime():NaN;
  const agora=agoraIso?new Date(agoraIso).getTime():Date.now();
  if(aberturas===0&&Number.isFinite(criado)&&agora-criado>=24*3600*1000)out.push('frio');
  if(meta&&meta.aceite)out.push('aceitou');
  return out;
}
function linkQueroContratar(resumo){
  // Rotulo casa com o valor escolhido: parcial se houver, senao total.
  const parcial=numero(resumo&&resumo.mensalParcial);
  const total=numero(resumo&&resumo.mensalTotal);
  const valor=parcial||total;
  const rotulo=parcial?'parcial':'total';
  const valorTxt=valor?valor.toLocaleString('pt-BR',{style:'currency',currency:'BRL'}):'';
  const comp=resumo&&resumo.planoComparado?` (comparando com ${resumo.planoComparado})`:'';
  const msg=`Olá, Leonardo! Quero contratar o plano ${resumo&&resumo.plano||'Hapvida NotreDame'}${comp}`+
    `${valorTxt?`, coparticipação ${rotulo} de ${valorTxt}/mês`:''}. `+
    `Sou ${resumo&&resumo.clienteNome||'cliente'} e vi a proposta. Pode me passar os próximos passos?`;
  return `https://wa.me/5511934152666?text=${encodeURIComponent(msg)}`;
}
function validarEdicaoProposta(body){
  if(!body||typeof body!=='object')return{erro:'Dados ausentes.'};
  const patch={};
  if('clienteNome' in body){const n=texto(body.clienteNome,120);if(!n)return{erro:'Nome do cliente obrigatorio.'};patch.clienteNome=n;}
  if('clienteTelefone' in body)patch.clienteTelefone=texto(body.clienteTelefone,40);
  if('clienteCidade' in body)patch.clienteCidade=texto(body.clienteCidade,120);
  if('clienteEmpresa' in body)patch.clienteEmpresa=texto(body.clienteEmpresa,120);
  if('clienteCnpj' in body)patch.clienteCnpj=texto(body.clienteCnpj,30);
  if('statusComercial' in body){if(!statusComercialValido(body.statusComercial))return{erro:'Status comercial invalido.'};patch.statusComercial=body.statusComercial;}
  if('etiquetas' in body)patch.etiquetas=normalizarEtiquetas(body.etiquetas);
  if('observacao' in body)patch.observacao=texto(body.observacao,500);
  if('fonte' in body)patch.fonte=texto(body.fonte,60);
  if('validadeDias' in body){
    const dias=validadeDiasEstrita(body.validadeDias);
    if(dias==null)return{erro:'Validade inválida: informe de 1 a 90 dias.'};
    patch.validadeDias=dias;
  }
  if(!Object.keys(patch).length)return{erro:'Nada para editar.'};
  return{patch};
}
function validarNovaProposta(body) {
  if (!body || typeof body !== 'object') return { erro: 'Dados da proposta ausentes.' };
  const cliente = body.cliente || {};
  const sim = body.simulacao || {};
  const html = sanitizarHtmlProposta(body.html);
  if (!html || !html.includes('prop-folha')) return { erro: 'Folha da proposta invalida.' };
  const nome = texto(cliente.nome, 120);
  if (!nome) return { erro: 'Informe o nome do cliente para gerar o link.' };
  const resumo = {
    clienteNome: nome,
    clienteCidade: texto(cliente.cidade, 120),
    clienteTelefone: texto(cliente.telefone, 40),
    clienteEmpresa: texto(cliente.empresa, 120),
    clienteCnpj: texto(cliente.cnpj, 30),
    plano: texto(body.planoRotulo || sim.plano, 80),
    planoCodigo: texto(sim.plano, 60),
    modalidade: texto(sim.modalidade, 20),
    regiao: texto(sim.regiao, 10),
    acomodacao: texto(sim.acomodacao, 40),
    vidas: Math.min(999, Math.max(0, Math.trunc(Number(sim.vidas) || 0))),
    mensalTotal: numero(sim.mensalTotal),
    mensalParcial: numero(sim.mensalParcial),
    primeiraTotal: numero(sim.primeiraTotal),
    primeiraParcial: numero(sim.primeiraParcial),
    desconto75: !!sim.desconto75,
    referencia: texto(body.referencia, 40),
    corretora: 'Amels', fonte: texto(body.fonte,60)||'Calculadora',
    statusComercial: 'enviada', etiquetas: normalizarEtiquetas(body.etiquetas),
    slug: slugCliente(nome), validadeDias: validadeDiasValida(body.validadeDias),
    planoComparado: texto(body.comparativo && (body.comparativo.planoRotulo || body.comparativo.rotulo || body.comparativo.simulacao && body.comparativo.simulacao.plano), 80),
    mensalTotalComparado: numero(body.comparativo && body.comparativo.simulacao && body.comparativo.simulacao.mensalTotal),
    mensalParcialComparado: numero(body.comparativo && body.comparativo.simulacao && body.comparativo.simulacao.mensalParcial),
    observacao: texto(body.observacao,500),
    cotacao: sanitizarCotacao(body.cotacao),
  };
  if (!resumo.plano || (!resumo.mensalTotal && !resumo.mensalParcial)) {
    return { erro: 'Simulacao incompleta para gerar o link.' };
  }
  return { html, resumo };
}

// Snapshot da cotacao p/ "Nova versao" restaurar faixas/plano/odonto/
// vigencia. Sanitizado e com teto: nada de objeto arbitrario inflando o doc.
function sanitizarCotacao(c) {
  if (!c || typeof c !== 'object') return null;
  const faixas = {};
  if (c.faixas && typeof c.faixas === 'object') {
    for (const [k, v] of Object.entries(c.faixas).slice(0, 12)) {
      const n = Math.trunc(Number(v) || 0);
      if (/^[0-9]{2}-[0-9]{2}$/.test(k) || k === '59+') faixas[k] = Math.min(99, Math.max(0, n));
    }
  }
  const selecionadas = (Array.isArray(c.selecionadas) ? c.selecionadas : []).slice(0, 20)
    .filter(x => x && typeof x === 'object')
    .map(x => ({ plano: texto(x.plano, 60), acomodacao: texto(x.acomodacao, 30),
      copart: texto(x.copart, 20), valor: numero(x.valor) }));
  const ex = c.extras && typeof c.extras === 'object' ? c.extras : null;
  return {
    tipo: texto(c.tipo, 20), modalidade: texto(c.modalidade, 20),
    operadora: texto(c.operadora, 20), regiao: texto(c.regiao, 40),
    acom: texto(c.acom, 20), cop: texto(c.cop, 20),
    validadeDias: validadeDiasValida(c.validadeDias),
    faixas, selecionadas,
    extras: ex ? { odonto: !!ex.odonto, vigenciaInicio: texto(ex.vigenciaInicio, 10),
      diaVencimento: texto(ex.diaVencimento, 2) } : null,
  };
}

function mensagemWhatsapp(resumo, link) {
  const primeiro = String(resumo.clienteNome || '').split(' ')[0];
  const saudacao = primeiro ? `Olá, ${primeiro}!` : 'Olá!';
  return `${saudacao} Preparei sua proposta Hapvida NotreDame (${resumo.plano}). ` +
    `Você pode ver todos os valores, carências e rede neste link: ${link}\n` +
    `O link vale por ${validadeDiasValida(resumo.validadeDias)} dias.\n\n` +
    'Qualquer dúvida, me chama por aqui. — Leonardo Aguiar Nogueira Moreira, consultor Hapvida NotreDame (corretora Amels)';
}
function linkWhatsapp(resumo, link) {
  const tel = telefoneWhatsapp(resumo.clienteTelefone);
  const textoMsg = encodeURIComponent(mensagemWhatsapp(resumo, link));
  return tel ? `https://wa.me/${tel}?text=${textoMsg}` : `https://wa.me/?text=${textoMsg}`;
}

export {
  MAX_HTML, gerarToken, tokenValido, sanitizarHtmlProposta,
  validarNovaProposta, validarEdicaoProposta, STATUS_COMERCIAL, statusComercialValido, normalizarEtiquetas, mensagemWhatsapp, linkWhatsapp, telefoneWhatsapp,
  slugCliente, validadeDiasValida, validadeDiasEstrita, cpfValido, cpfMascarado, cpfHash, aceiteSeguro,
  validarAceite, validarLeitura, sessaoLeituraValida, etiquetasAutomaticas, linkQueroContratar,
};
