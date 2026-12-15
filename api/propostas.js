// /api/propostas — link publico da proposta + controle de acesso.
// POST (dono): salva snapshot e devolve token/link/WhatsApp.
// GET ?action=list (dono): ultimas propostas com status de acesso.
// GET ?token=... (publico): devolve a folha e registra a abertura
// (contagem + primeiro/ultimo acesso; sem IP, sem user-agent).
// Quota: lista le no maximo 100 resumos (sem HTML); abertura le 1 doc.
import { requireOwner, sendJson } from '../lib/firebase-auth.js';
import { createFirestoreClient } from '../lib/firestore-rest.js';
import {
  gerarToken, tokenValido, validarNovaProposta, linkWhatsapp, mensagemWhatsapp,
} from '../lib/propostas.js';

const COL_RESUMO = 'propostas';
const COL_PUBLICA = 'propostas_publicas';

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
    acessou: (d.aberturas || 0) > 0, aberturas: d.aberturas || 0,
    primeiroAcessoEm: d.primeiroAcessoEm || null,
    ultimoAcessoEm: d.ultimoAcessoEm || null,
    whatsapp: linkWhatsapp(d, link),
  };
}

function createPropostasHandler({
  requireDono = requireOwner,
  createDb = createFirestoreClient,
  agora = () => new Date().toISOString(),
  novoToken = gerarToken,
} = {}) {
  return async function handler(req, res) {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const db = createDb();
      if (!db) return sendJson(res, 503, { ok: false, error: 'servico_indisponivel', message: 'Serviço indisponível agora. Tente de novo em instantes.' });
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
        await db.commit([
          { path: `${COL_RESUMO}/${token}`, data: resumo },
          {
            path: `${COL_PUBLICA}/${token}`,
            data: { html: validada.html, resumo: validada.resumo, criadoEm, aberturas: 0, primeiroAcessoEm: null, ultimoAcessoEm: null },
          },
        ]);
        const link = linkPublico(req, token);
        return sendJson(res, 201, {
          ok: true, id: token, link,
          whatsapp: linkWhatsapp(validada.resumo, link),
          mensagem: mensagemWhatsapp(validada.resumo, link),
          proposta: resumoPublico(token, resumo, req),
        });
      }

      if (req.method === 'GET' && action === 'list') {
        await requireDono(req);
        const rows = await db.query(COL_RESUMO, {
          orderBy: { field: 'criadoEm', direction: 'DESCENDING' }, limit: 100,
        });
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
        const doc = await db.getDoc(`${COL_PUBLICA}/${token}`);
        if (!doc || !doc.html) {
          return sendJson(res, 404, { ok: false, error: 'proposta_nao_encontrada', message: 'Proposta não encontrada. Confira o link ou peça um novo ao consultor.' });
        }
        const agoraIso = agora();
        const primeiro = doc.primeiroAcessoEm || agoraIso;
        // Registra abertura nos dois docs; falha de escrita nao bloqueia
        // o cliente de ver a proposta.
        try {
          await db.commit([
            {
              path: `${COL_PUBLICA}/${token}`,
              data: { ultimoAcessoEm: agoraIso, primeiroAcessoEm: primeiro },
              updateMask: ['ultimoAcessoEm', 'primeiroAcessoEm'],
              increments: { aberturas: 1 },
            },
            {
              path: `${COL_RESUMO}/${token}`,
              data: { ultimoAcessoEm: agoraIso, primeiroAcessoEm: primeiro },
              updateMask: ['ultimoAcessoEm', 'primeiroAcessoEm'],
              increments: { aberturas: 1 },
            },
          ]);
        } catch { /* acesso nao registrado; proposta continua visivel */ }
        return sendJson(res, 200, {
          ok: true, html: doc.html, resumo: doc.resumo || {},
          criadoEm: doc.criadoEm || null,
        });
      }

      return sendJson(res, 405, { ok: false, error: 'metodo_nao_permitido', message: 'Método não permitido.' });
    } catch (error) {
      const status = error.statusCode || (error.status === 429 ? 503 : 500);
      const message = error.status === 429
        ? 'Limite diário de leituras atingido. A proposta volta a abrir após a virada do limite; avise o consultor.'
        : (error.statusCode ? error.message : 'Não consegui processar a proposta agora. Tente de novo em instantes.');
      return sendJson(res, status, { ok: false, error: 'propostas_falhou', message });
    }
  };
}

export default createPropostasHandler();
export { createPropostasHandler, resumoPublico, linkPublico };
