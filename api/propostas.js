// /api/propostas — link publico da proposta + controle de acesso.
// POST (dono): salva snapshot e devolve token/link/WhatsApp.
// GET ?action=list (dono): ultimas propostas com status de acesso.
// GET ?token=... (publico): devolve a folha e registra a abertura
// (contagem + primeiro/ultimo acesso; sem IP, sem user-agent).
// Armazenamento: Firestore (propostas/{token}, so servidor; regras
// read/write false) com contadores agregados e HTML comprimido.
// Links antigos do Vercel Blob migram na primeira leitura, mesmo token.
import { requireOwner, sendJson } from '../lib/firebase-auth.js';
import { createDefaultPropostasStore } from '../lib/propostas-store.js';
import {
  gerarToken, tokenValido, validarNovaProposta, validarEdicaoProposta, linkWhatsapp, mensagemWhatsapp,
  slugCliente, validadeDiasValida, cpfMascarado, validarAceite, etiquetasAutomaticas, linkQueroContratar,
} from '../lib/propostas.js';


function origem(req) {
  const host = req.headers['x-forwarded-host'] || req.headers.host || 'crm-recuperacao.vercel.app';
  const proto = req.headers['x-forwarded-proto'] || 'https';
  return `${proto}://${host}`;
}
function linkPublico(req, token, resumo) {
  const slug = (resumo && resumo.slug) || slugCliente(resumo && resumo.clienteNome);
  return `${origem(req)}/proposta/${slug}--${token}`;
}
function expirada(d, agoraIso) {
  return !!(d && d.expiraEm && new Date(d.expiraEm).getTime() <= new Date(agoraIso || Date.now()).getTime());
}
function resumoPublico(id, d, req, agoraIso) {
  const link = linkPublico(req, id, d);
  const auto = etiquetasAutomaticas(d, agoraIso);
  const manuais = Array.isArray(d.etiquetas) ? d.etiquetas : [];
  return {
    id, link, slug: d.slug || slugCliente(d.clienteNome),
    clienteNome: d.clienteNome || '', clienteCidade: d.clienteCidade || '',
    clienteTelefone: d.clienteTelefone || '', clienteEmpresa: d.clienteEmpresa || '', clienteCnpj: d.clienteCnpj || '', plano: d.plano || '',
    planoComparado: d.planoComparado || '',
    mensalTotalComparado: d.mensalTotalComparado || 0,
    mensalParcialComparado: d.mensalParcialComparado || 0,
    modalidade: d.modalidade || '', regiao: d.regiao || '',
    acomodacao: d.acomodacao || '', vidas: d.vidas || 0,
    mensalTotal: d.mensalTotal || 0, mensalParcial: d.mensalParcial || 0,
    primeiraTotal: d.primeiraTotal || 0, primeiraParcial: d.primeiraParcial || 0,
    desconto75: !!d.desconto75, criadoEm: d.criadoEm || null,
    validadeDias: validadeDiasValida(d.validadeDias), expiraEm: d.expiraEm || null,
    expirada: expirada(d, agoraIso), renovadoEm: d.renovadoEm || null,
    codigo: String(id||'').slice(0,6).toUpperCase(),
    corretora: d.corretora || 'Amels', fonte: d.fonte || 'Calculadora',
    statusComercial: d.statusComercial || ((d.aberturas||0)>0?'acessou':'enviada'),
    etiquetas: [...new Set([...manuais, ...auto])], etiquetasManuais: manuais,
    etiquetasAutomaticas: auto, observacao: d.observacao||'',
    atualizadoEm: d.atualizadoEm||null,
    acessou: (d.aberturas || 0) > 0, aberturas: d.aberturas || 0,
    primeiroAcessoEm: d.primeiroAcessoEm || null,
    ultimoAcessoEm: d.ultimoAcessoEm || null,
    tempoLeituraSegundos: d.tempoLeituraSegundos || 0,
    paginaMaxima: d.paginaMaxima || 0, ultimaLeituraEm: d.ultimaLeituraEm || null,
    aceite: d.aceite ? {
      nome: d.aceite.nome || '', cpfMascarado: d.aceite.cpfMascarado || cpfMascarado(d.aceite.cpf),
      aceitoEm: d.aceite.aceitoEm || null,
    } : null,
    whatsapp: linkWhatsapp(d, link),
    queroContratar: linkQueroContratar(d),
  };
}

function createPropostasHandler({
  requireDono = requireOwner,
  createStore = createDefaultPropostasStore,
  agora = () => new Date().toISOString(),
  novoToken = gerarToken,
} = {}) {
  return async function handler(req, res) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    res.setHeader('Referrer-Policy', 'no-referrer');
    try {
      const store = await createStore();
      const url = new URL(req.url || '/', 'https://crm.local');
      const action = url.searchParams.get('action') || '';


      const bodyReq = (req.method === 'POST' || req.method === 'PATCH' || req.method === 'DELETE')
        ? (typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {})) : {};
      if (req.method === 'POST' && (action === 'leitura' || action === 'aceite')) {
        const token = bodyReq.token || '';
        if (!tokenValido(token)) return sendJson(res, 404, { ok:false, error:'proposta_nao_encontrada', message:'Proposta não encontrada.' });
        const meta = store.obterMeta ? await store.obterMeta(token) : null;
        if (!meta) return sendJson(res, 404, { ok:false, error:'proposta_nao_encontrada', message:'Proposta não encontrada.' });
        if (expirada(meta, agora())) {
          return sendJson(res, 410, { ok:false, error:'proposta_expirada', message:'Esta proposta expirou. Fale com o consultor Leonardo pelo WhatsApp (11) 93415-2666 para receber uma nova.' });
        }
        if (action === 'leitura') {
          await store.registrarLeitura(token, bodyReq, agora());
          return sendJson(res, 200, { ok:true });
        }
        const validado = validarAceite(bodyReq);
        if (validado.erro) return sendJson(res, 400, { ok:false, error:'aceite_invalido', message:validado.erro });
        const atualizada = await store.registrarAceite(token, validado.aceite, agora());
        return sendJson(res, 200, {
          ok:true, statusComercial:'aceitou',
          aceite:{ nome:atualizada.aceite.nome, cpfMascarado:cpfMascarado(atualizada.aceite.cpf), aceitoEm:atualizada.aceite.aceitoEm },
          queroContratar: linkQueroContratar(atualizada),
        });
      }

      if (req.method === 'POST') {
        const dono = await requireDono(req);
        const body = bodyReq;
        const validada = validarNovaProposta(body);
        if (validada.erro) return sendJson(res, 400, { ok: false, error: 'proposta_invalida', message: validada.erro });
        const token = novoToken();
        const criadoEm = agora();
        const expiraEm = new Date(new Date(criadoEm).getTime() + validada.resumo.validadeDias * 86400000).toISOString();
        const resumo = {
          ...validada.resumo, expiraEm, userId: dono.uid, criadoEm,
          aberturas: 0, primeiroAcessoEm: null, ultimoAcessoEm: null,
          tempoLeituraSegundos: 0, paginaMaxima: 0, aceite: null,
        };
        await store.criar(token, { html: validada.html, resumo, criadoEm, userId: dono.uid });
        const link = linkPublico(req, token, resumo);
        return sendJson(res, 201, {
          ok: true, id: token, link,
          whatsapp: linkWhatsapp(validada.resumo, link),
          mensagem: mensagemWhatsapp(validada.resumo, link),
          proposta: resumoPublico(token, resumo, req, criadoEm),
        });
      }

      if (req.method === 'PATCH' || req.method === 'DELETE') {
        const dono = await requireDono(req);
        const body = bodyReq;
        const ids = (Array.isArray(body.ids) ? body.ids : [body.id || url.searchParams.get('id') || ''])
          .filter(id => tokenValido(id)).slice(0, 100);
        if (!ids.length) return sendJson(res, 400, { ok:false, error:'id_invalido', message:'Proposta nao identificada.' });
        if (req.method === 'DELETE') {
          let apagadas = 0;
          for (const id of ids) { if (await store.apagar(id, dono.uid)) apagadas++; }
          return sendJson(res, 200, { ok:true, apagadas });
        }
        if (body.action === 'renovar') {
          const renovadas = [];
          for (const id of ids) {
            const meta = await store.renovar(id, validadeDiasValida(body.validadeDias), agora(), dono.uid);
            if (meta) renovadas.push(resumoPublico(id, meta, req, agora()));
          }
          if (!renovadas.length) return sendJson(res, 404, { ok:false, error:'proposta_nao_encontrada', message:'Proposta nao encontrada.' });
          return sendJson(res, 200, { ok:true, propostas: renovadas });
        }
        const validada = validarEdicaoProposta(body.patch || body);
        if (validada.erro) return sendJson(res, 400, { ok:false, error:'edicao_invalida', message: validada.erro });
        const atualizadas = [];
        for (const id of ids) {
          const meta = await store.atualizarMeta(id, validada.patch, dono.uid);
          if (meta) atualizadas.push(resumoPublico(id, meta, req, agora()));
        }
        if (!atualizadas.length) return sendJson(res, 404, { ok:false, error:'proposta_nao_encontrada', message:'Proposta nao encontrada.' });
        return sendJson(res, 200, { ok:true, propostas: atualizadas });
      }

      if (req.method === 'GET' && action === 'list') {
        const dono = await requireDono(req);
        const rows = await store.listar(100, dono.uid, { force: url.searchParams.get('force') === '1' });
        const propostas = rows.map(r => resumoPublico(r.id, r.data, req, agora()));
        return sendJson(res, 200, {
          ok: true, propostas, parcial: !!rows.parcial, cota: !!rows.cota, fonte: rows.fonte || '',
          aviso: rows.cota
            ? 'Mostrando as propostas guardadas. A lista completa volta sozinha quando o limite diário liberar — nada foi apagado.'
            : rows.parcial ? 'Lista parcial: recuperação das propostas antigas ainda em andamento.' : '',
          total: propostas.length,
          acessaram: propostas.filter(p => p.acessou).length,
          naoAcessaram: propostas.filter(p => !p.acessou).length,
          negociando: propostas.filter(p => p.statusComercial === 'negociando').length,
          fechadas: propostas.filter(p => p.statusComercial === 'fechada').length,
          aceitaram: propostas.filter(p => p.statusComercial === 'aceitou').length,
          valorAberto: Math.round(propostas
            .filter(p => !['fechada','perdida'].includes(p.statusComercial))
            .reduce((a,p)=>a+Math.max(p.mensalTotal||0,p.mensalParcial||0),0)*100)/100,
        });
      }

      if (req.method === 'GET') {
        const token = url.searchParams.get('token') || '';
        if (!tokenValido(token)) {
          return sendJson(res, 404, { ok: false, error: 'proposta_nao_encontrada', message: 'Proposta não encontrada. Confira o link ou peça um novo ao consultor.' });
        }
        const doc = await store.obter(token);
        const dados = (doc && doc.resumo) || {};
        if (doc && expirada(dados, agora())) {
          return sendJson(res, 410, { ok:false, error:'proposta_expirada',
            message:'Esta proposta expirou. Fale com o consultor Leonardo pelo WhatsApp (11) 93415-2666 para receber uma nova proposta.' });
        }
        if (!doc || !doc.html) {
          return sendJson(res, 404, { ok: false, error: 'proposta_nao_encontrada', message: 'Proposta não encontrada. Confira o link ou peça um novo ao consultor.' });
        }
        // Registra abertura nos metadados; falha nao bloqueia o cliente.
        try { await store.registrarAcesso(token, agora()); }
        catch { /* acesso nao registrado; proposta continua visivel */ }
        // Publico recebe so a folha e o nome para o titulo da aba:
        // nada de telefone, valores estruturados ou dados de outros.
        return sendJson(res, 200, {
          ok: true, html: doc.html,
          resumo: {
            clienteNome: dados.clienteNome || '', plano: dados.plano || '',
            planoComparado: dados.planoComparado || '',
            mensalTotal: dados.mensalTotal || 0, mensalParcial: dados.mensalParcial || 0,
            validadeDias: validadeDiasValida(dados.validadeDias), expiraEm: dados.expiraEm || null,
            aceitou: !!dados.aceite,
          },
          queroContratar: linkQueroContratar(dados),
          criadoEm: doc.criadoEm || null,
        });
      }

      return sendJson(res, 405, { ok: false, error: 'metodo_nao_permitido', message: 'Método não permitido.' });
    } catch (error) {
      console.error('propostas_falhou', error && error.message);
      const quota = /429|quota|resource_exhausted/i.test(String(error&&error.message));
      const status = error.statusCode || (quota ? 503 : 500);
      const message = error.statusCode ? error.message
        : quota ? 'O limite diário de leituras foi atingido. As propostas não foram apagadas; a lista volta quando o limite liberar.'
        : 'Não consegui processar a proposta agora. Tente de novo em instantes.';
      const diag = /429|quota|resource_exhausted/i.test(String(error&&error.message)) ? 'firestore_quota'
        : /firestore_indisponivel|google_auth/i.test(String(error&&error.message)) ? 'firestore_config'
        : /token|unauthor|forbidden|403|401/i.test(String(error&&error.message)) ? 'auth' : 'interno';
      return sendJson(res, status, { ok: false, error: 'propostas_falhou', diag, message });
    }
  };
}

export default createPropostasHandler();
export { createPropostasHandler, resumoPublico, linkPublico };
