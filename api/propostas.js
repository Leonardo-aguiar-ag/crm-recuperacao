// /api/propostas — link publico da proposta + controle de acesso.
// POST (dono): salva snapshot e devolve token/link/WhatsApp.
// GET ?action=list (dono): ultimas propostas com status de acesso.
// GET ?token=... (publico): devolve a folha e registra a abertura
// (contagem + primeiro/ultimo acesso; sem IP, sem user-agent).
// Armazenamento: Vercel Blob privado (snapshot + metadados/acessos),
// sem leituras do Firestore — fora do limite diario de leituras.
import { requireOwner, sendJson } from '../lib/firebase-auth.js';
import { createDefaultPropostasStore } from '../lib/propostas-store.js';
import {
  gerarToken, tokenValido, validarNovaProposta, validarEdicaoProposta, linkWhatsapp, mensagemWhatsapp,
} from '../lib/propostas.js';


function origem(req) {
  const host = req.headers['x-forwarded-host'] || req.headers.host || 'crm-recuperacao.vercel.app';
  const proto = req.headers['x-forwarded-proto'] || 'https';
  return `${proto}://${host}`;
}
function linkPublico(req, token) {
  return `${origem(req)}/proposta/${token}`;
}
function resumoPublico(id, d, req) {
  const link = linkPublico(req, id);
  return {
    id, link,
    clienteNome: d.clienteNome || '', clienteCidade: d.clienteCidade || '',
    clienteTelefone: d.clienteTelefone || '', plano: d.plano || '',
    modalidade: d.modalidade || '', regiao: d.regiao || '',
    acomodacao: d.acomodacao || '', vidas: d.vidas || 0,
    mensalTotal: d.mensalTotal || 0, mensalParcial: d.mensalParcial || 0,
    primeiraTotal: d.primeiraTotal || 0, primeiraParcial: d.primeiraParcial || 0,
    desconto75: !!d.desconto75, criadoEm: d.criadoEm || null,
    codigo: String(id||'').slice(0,6).toUpperCase(),
    corretora: d.corretora || 'Amels', fonte: d.fonte || 'Calculadora',
    statusComercial: d.statusComercial || ((d.aberturas||0)>0?'acessou':'enviada'),
    etiquetas: Array.isArray(d.etiquetas)?d.etiquetas:[], observacao: d.observacao||'',
    atualizadoEm: d.atualizadoEm||null,
    acessou: (d.aberturas || 0) > 0, aberturas: d.aberturas || 0,
    primeiroAcessoEm: d.primeiroAcessoEm || null,
    ultimoAcessoEm: d.ultimoAcessoEm || null,
    whatsapp: linkWhatsapp(d, link),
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

      if (req.method === 'POST') {
        const dono = await requireDono(req);
        const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
        const validada = validarNovaProposta(body);
        if (validada.erro) return sendJson(res, 400, { ok: false, error: 'proposta_invalida', message: validada.erro });
        const token = novoToken();
        const criadoEm = agora();
        const resumo = {
          ...validada.resumo, userId: dono.uid, criadoEm,
          aberturas: 0, primeiroAcessoEm: null, ultimoAcessoEm: null,
        };
        await store.criar(token, { html: validada.html, resumo: validada.resumo, criadoEm, userId: dono.uid });
        const link = linkPublico(req, token);
        return sendJson(res, 201, {
          ok: true, id: token, link,
          whatsapp: linkWhatsapp(validada.resumo, link),
          mensagem: mensagemWhatsapp(validada.resumo, link),
          proposta: resumoPublico(token, resumo, req),
        });
      }

      if (req.method === 'PATCH' || req.method === 'DELETE') {
        await requireDono(req);
        const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
        const ids = (Array.isArray(body.ids) ? body.ids : [body.id || url.searchParams.get('id') || ''])
          .filter(id => tokenValido(id)).slice(0, 100);
        if (!ids.length) return sendJson(res, 400, { ok:false, error:'id_invalido', message:'Proposta nao identificada.' });
        if (req.method === 'DELETE') {
          let apagadas = 0;
          for (const id of ids) { if (await store.apagar(id)) apagadas++; }
          return sendJson(res, 200, { ok:true, apagadas });
        }
        const validada = validarEdicaoProposta(body.patch || body);
        if (validada.erro) return sendJson(res, 400, { ok:false, error:'edicao_invalida', message: validada.erro });
        const atualizadas = [];
        for (const id of ids) {
          const meta = await store.atualizarMeta(id, validada.patch);
          if (meta) atualizadas.push(resumoPublico(id, meta, req));
        }
        if (!atualizadas.length) return sendJson(res, 404, { ok:false, error:'proposta_nao_encontrada', message:'Proposta nao encontrada.' });
        return sendJson(res, 200, { ok:true, propostas: atualizadas });
      }

      if (req.method === 'GET' && action === 'list') {
        await requireDono(req);
        const rows = await store.listar(100);
        const propostas = rows.map(r => resumoPublico(r.id, r.data, req));
        return sendJson(res, 200, {
          ok: true, propostas,
          total: propostas.length,
          acessaram: propostas.filter(p => p.acessou).length,
          naoAcessaram: propostas.filter(p => !p.acessou).length,
        });
      }

      if (req.method === 'GET') {
        const token = url.searchParams.get('token') || '';
        if (!tokenValido(token)) {
          return sendJson(res, 404, { ok: false, error: 'proposta_nao_encontrada', message: 'Proposta não encontrada. Confira o link ou peça um novo ao consultor.' });
        }
        const doc = await store.obter(token);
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
          resumo: { clienteNome: (doc.resumo && doc.resumo.clienteNome) || '' },
          criadoEm: doc.criadoEm || null,
        });
      }

      return sendJson(res, 405, { ok: false, error: 'metodo_nao_permitido', message: 'Método não permitido.' });
    } catch (error) {
      const status = error.statusCode || 500;
      const message = error.statusCode ? error.message : 'Não consegui processar a proposta agora. Tente de novo em instantes.';
      return sendJson(res, status, { ok: false, error: 'propostas_falhou', message });
    }
  };
}

export default createPropostasHandler();
export { createPropostasHandler, resumoPublico, linkPublico };
