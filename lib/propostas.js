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
// nunca deve executar codigo vindo do snapshot. Sanitizador por ALLOWLIST
// com tokenizer linear (sem regex sobre HTML): so emite tags/atributos do
// vocabulario da folha; todo o resto e descartado/desembrulhado, texto e
// re-escapado e tags abertas sao fechadas. Resolve handler sem espaco,
// entidade em URL, area/map, srcset, style overlay, id/name (clobbering)
// e ReDoS do regex antigo.
const TAGS_OK = new Set(['article','section','header','footer','div','span','p','h1','h5','h6','strong','small','em','table','thead','tbody','tr','th','td','ul','ol','li','br','img','i','details','summary']);
const TAGS_DROP_CONTEUDO = new Set(['script','style','svg','math','template','title','textarea','noscript','iframe','object','form','select','button','video','audio','canvas']);
function decodificarEntidades(t) {
  return String(t).replace(/&#x([0-9a-fA-F]+);?/g, (_, h) => { const n = parseInt(h, 16); return n > 0 && n < 0x110000 ? String.fromCodePoint(n) : ''; })
    .replace(/&#(\d+);?/g, (_, d) => { const n = +d; return n > 0 && n < 0x110000 ? String.fromCodePoint(n) : ''; })
    .replace(/&(amp|lt|gt|quot|apos|nbsp);/g, (_, e) => ({ amp:'&', lt:'<', gt:'>', quot:'"', apos:"'", nbsp:' ' }[e]));
}
function escHtml(t) {
  return decodificarEntidades(t).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
}
function escAttr(t) { return escHtml(t).replace(/"/g,'&quot;'); }
function attrsOk(tag, attrs) {
  const out = [];
  for (const [nome, valor] of attrs) {
    if (nome === 'class') {
      const toks = decodificarEntidades(valor).split(/\s+/).filter(x => /^(prop|cot|btn|bi|text|small|mut|badge)[a-z0-9-]*$/i.test(x));
      if (toks.length) out.push(`class="${escAttr(toks.join(' '))}"`);
    } else if (nome === 'aria-label' || nome === 'alt') {
      out.push(`${nome}="${escAttr(valor).slice(0, 200)}"`);
    } else if (nome === 'src' && tag === 'img') {
      const v = decodificarEntidades(valor).trim().replace(/^(?:\.\/)?(logo-nd-hv\.svg|logo\.png)/, '/$1');
      if (/^\/(logo-nd-hv\.svg|logo\.png)(\?[a-zA-Z0-9=&._-]*)?$/.test(v)) out.push(`src="${escAttr(v)}"`);
    } else if (nome === 'style') {
      if (/^\s*display\s*:\s*none\s*;?\s*$/i.test(decodificarEntidades(valor))) out.push('style="display:none"');
    } else if ((nome === 'colspan' || nome === 'rowspan') && /^\d{1,2}$/.test(valor.trim())) {
      out.push(`${nome}="${valor.trim()}"`);
    }
  }
  return out.length ? ' ' + out.join(' ') : '';
}
function sanitizarHtmlProposta(html) {
  const h = String(html || '');
  if (!h || h.length > MAX_HTML) return '';
  let out = '', i = 0;
  const pilha = [];
  let dropTag = null, dropProfundidade = 0;
  while (i < h.length) {
    const lt = h.indexOf('<', i);
    if (lt === -1) { if (!dropTag) out += escHtml(h.slice(i)); break; }
    if (lt > i && !dropTag) out += escHtml(h.slice(i, lt));
    if (h.startsWith('<!--', lt)) { const fim = h.indexOf('-->', lt + 4); i = fim === -1 ? h.length : fim + 3; continue; }
    // Tokeniza a tag: nome, atributos (com/sem aspas, sem espaco apos
    // aspas, '/' solto) ate '>' fora de aspas. Sem '>' = texto escapado.
    let j = lt + 1, fechando = false;
    if (h[j] === '/') { fechando = true; j++; }
    if (h[j] === '!' || h[j] === '?') { const fim = h.indexOf('>', j); i = fim === -1 ? h.length : fim + 1; continue; }
    const mNome = /^[a-zA-Z][a-zA-Z0-9-]*/.exec(h.slice(j, j + 32));
    if (!mNome) { if (!dropTag) out += '&lt;'; i = lt + 1; continue; }
    const tag = mNome[0].toLowerCase(); j += mNome[0].length;
    const attrs = []; let autoFecha = false, fechou = false;
    while (j < h.length) {
      while (j < h.length && /[\s/]/.test(h[j])) { if (h[j] === '/' && h[j + 1] === '>') autoFecha = true; j++; }
      if (j >= h.length) break;
      if (h[j] === '>') { fechou = true; j++; break; }
      const mAttr = /^[^\s=\/>]+/.exec(h.slice(j));
      if (!mAttr) { j++; continue; }
      const nome = mAttr[0].toLowerCase(); j += mAttr[0].length;
      while (j < h.length && /\s/.test(h[j])) j++;
      let valor = '';
      if (h[j] === '=') {
        j++; while (j < h.length && /\s/.test(h[j])) j++;
        const q = h[j];
        if (q === '"' || q === "'") { const fim = h.indexOf(q, j + 1); valor = fim === -1 ? h.slice(j + 1) : h.slice(j + 1, fim); j = fim === -1 ? h.length : fim + 1; }
        else { const mV = /^[^\s>]*/.exec(h.slice(j)); valor = mV[0]; j += mV[0].length; }
      }
      attrs.push([nome, valor]);
    }
    if (!fechou) { if (!dropTag) out += escHtml(h.slice(lt)); break; }
    i = j;
    if (dropTag) {
      if (tag === dropTag && !autoFecha) dropProfundidade += fechando ? -1 : 1;
      if (dropProfundidade <= 0) dropTag = null;
      continue;
    }
    if (fechando) {
      if (TAGS_OK.has(tag) && tag !== 'br' && tag !== 'img') {
        const idx = pilha.lastIndexOf(tag);
        if (idx !== -1) { while (pilha.length > idx) out += `</${pilha.pop()}>`; }
      }
      continue;
    }
    if (TAGS_DROP_CONTEUDO.has(tag)) {
      if (!autoFecha) { dropTag = tag; dropProfundidade = 1; }
      continue;
    }
    if (!TAGS_OK.has(tag)) continue; // desembrulha: mantem o texto interno
    if (tag === 'br') { out += '<br>'; continue; }
    if (tag === 'img') { const a = attrsOk(tag, attrs); if (a.includes('src=')) out += `<img${a}>`; continue; }
    out += `<${tag}${attrsOk(tag, attrs)}>`;
    if (autoFecha) out += `</${tag}>`; else pilha.push(tag);
  }
  while (pilha.length) out += `</${pilha.pop()}>`;
  return out;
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
    desconto75: !!sim.desconto75, descontoFamiliaPct: numero(sim.descontoFamiliaPct),
    mensalTotalTabela: numero(sim.mensalTotalTabela), mensalParcialTabela: numero(sim.mensalParcialTabela),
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
