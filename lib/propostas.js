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

const STATUS_COMERCIAL = ['enviada','acessou','negociando','fechada','perdida'];
function statusComercialValido(v){return STATUS_COMERCIAL.includes(v);}
function normalizarEtiquetas(v){
  const arr = Array.isArray(v) ? v : String(v||'').split(',');
  return [...new Set(arr.map(x=>texto(x,40)).filter(Boolean))].slice(0,12);
}
function validarEdicaoProposta(body){
  if(!body||typeof body!=='object')return{erro:'Dados ausentes.'};
  const patch={};
  if('clienteNome' in body){const n=texto(body.clienteNome,120);if(!n)return{erro:'Nome do cliente obrigatorio.'};patch.clienteNome=n;}
  if('clienteTelefone' in body)patch.clienteTelefone=texto(body.clienteTelefone,40);
  if('clienteCidade' in body)patch.clienteCidade=texto(body.clienteCidade,120);
  if('statusComercial' in body){if(!statusComercialValido(body.statusComercial))return{erro:'Status comercial invalido.'};patch.statusComercial=body.statusComercial;}
  if('etiquetas' in body)patch.etiquetas=normalizarEtiquetas(body.etiquetas);
  if('observacao' in body)patch.observacao=texto(body.observacao,500);
  if('fonte' in body)patch.fonte=texto(body.fonte,60);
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
    observacao: texto(body.observacao,500),
  };
  if (!resumo.plano || (!resumo.mensalTotal && !resumo.mensalParcial)) {
    return { erro: 'Simulacao incompleta para gerar o link.' };
  }
  return { html, resumo };
}

function mensagemWhatsapp(resumo, link) {
  const primeiro = String(resumo.clienteNome || '').split(' ')[0];
  const saudacao = primeiro ? `Olá, ${primeiro}!` : 'Olá!';
  return `${saudacao} Preparei sua proposta Hapvida NotreDame (${resumo.plano}). ` +
    `Você pode ver todos os valores, carências e rede neste link: ${link}\n\n` +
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
};
