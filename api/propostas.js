// /api/propostas — link publico da proposta + controle de acesso.
// POST (membro ativo): salva snapshot e devolve token/link/WhatsApp.
// GET ?action=list (membro ativo): propostas no escopo do papel
// (vendedor so as dele, supervisor equipe dele, gerente/dono org).
// GET ?token=... (publico): devolve a folha e registra a abertura
// (contagem + primeiro/ultimo acesso; sem IP, sem user-agent).
// Armazenamento: Firestore (propostas/{token}, so servidor; regras
// read/write false) com contadores agregados e HTML comprimido.
// Links antigos do Vercel Blob migram na primeira leitura, mesmo token.
// Custo publico: abertura = 1 leitura (doc) + 1 escrita atomica
// (doc+indice, reusando a meta do doc); beacon/aceite = 1 leitura de
// meta (validarERegistrar) + 1 escrita (beacon sem indice, salvo delta
// relevante/throttle). Endpoints publicos tem rate-limit em memoria
// por IP/token e cache negativo curto p/ token inexistente sair barato.
import { requireFirebaseUser, sendJson } from '../lib/firebase-auth.js';
import { createFirestoreClient } from '../lib/firestore-rest.js';
import {
  isActive, naOrganizacao, normalizeRole, podeAcessarPropostaLink, supervisorIdFor,
} from '../lib/equipe.js';
import { createDefaultPropostasStore } from '../lib/propostas-store.js';
import {
  gerarToken, tokenValido, validarNovaProposta, validarEdicaoProposta, linkWhatsapp, mensagemWhatsapp,
  slugCliente, validadeDiasValida, validadeDiasEstrita, aceiteSeguro, validarAceite, validarLeitura,
  etiquetasAutomaticas, linkQueroContratar, sanitizarHtmlProposta,
} from '../lib/propostas.js';
import { corpoMuitoGrande, logSeguranca } from '../lib/http-security.js';

// Rate-limit em memoria (por instancia): janela fixa de 1 min.
const LIMITES_PUBLICOS = {
  aberturaIp: 120, aberturaToken: 60,
  leituraIp: 120, leituraToken: 60,
  aceiteIp: 30, aceiteToken: 15,
};
const JANELA_RATE_MS = 60 * 1000;
const ratePublico = new Map(); // chave -> {contagem, reiniciaEm}
const tokensInexistentes = new Map(); // token -> expiraEm ms (cache negativo)
const CACHE_NEGATIVO_MS = 30 * 1000;

function ipDaRequisicao(req) {
  const headers = req.headers || {};
  const forwarded = String(headers['x-forwarded-for'] || '').split(',')[0].trim();
  return forwarded || String(headers['x-real-ip'] || '').trim()
    || (req.socket && req.socket.remoteAddress) || 'desconhecido';
}
function dentroDoLimite(chave, limite, agoraMs) {
  let entrada = ratePublico.get(chave);
  if (!entrada || agoraMs >= entrada.reiniciaEm) {
    entrada = { contagem: 0, reiniciaEm: agoraMs + JANELA_RATE_MS };
    ratePublico.set(chave, entrada);
    if (ratePublico.size > 2000) {
      for (const [k, v] of ratePublico) if (agoraMs >= v.reiniciaEm) ratePublico.delete(k);
      while (ratePublico.size > 2000) ratePublico.delete(ratePublico.keys().next().value);
    }
  }
  entrada.contagem++;
  return entrada.contagem <= limite;
}
function limitarPublico(res, req, tipo, token, limites, agoraMs) {
  const ip = ipDaRequisicao(req);
  const okIp = dentroDoLimite(`${tipo}:ip:${ip}`, limites[`${tipo}Ip`], agoraMs);
  const okToken = !token || dentroDoLimite(`${tipo}:token:${token}`, limites[`${tipo}Token`], agoraMs);
  if (okIp && okToken) return false;
  logSeguranca({ evento: 'rate_limit', endpoint: 'propostas-publico', status: 429, motivo: tipo });
  res.setHeader('Retry-After', '60');
  sendJson(res, 429, { ok: false, error: 'muitas_requisicoes', message: 'Muitas requisições em pouco tempo. Aguarde um minuto e tente de novo.' });
  return true;
}
function tokenInexistenteConhecido(token, agoraMs) {
  const expira = tokensInexistentes.get(token);
  if (!expira) return false;
  if (agoraMs >= expira) { tokensInexistentes.delete(token); return false; }
  return true;
}
function lembrarTokenInexistente(token, agoraMs) {
  tokensInexistentes.delete(token);
  tokensInexistentes.set(token, agoraMs + CACHE_NEGATIVO_MS);
  while (tokensInexistentes.size > 500) tokensInexistentes.delete(tokensInexistentes.keys().next().value);
}
function _resetLimitesPropostas() {
  ratePublico.clear();
  tokensInexistentes.clear();
}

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
  const aceite = aceiteSeguro(d.aceite);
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
    aceite: aceite ? { nome: aceite.nome, cpfMascarado: aceite.cpfMascarado, aceitoEm: aceite.aceitoEm } : null,
    whatsapp: linkWhatsapp(d, link),
    queroContratar: linkQueroContratar(d),
  };
}

const MSG_NAO_ENCONTRADA = 'Proposta não encontrada.';
const MSG_EXPIRADA = 'Esta proposta expirou. Fale com o consultor Leonardo pelo WhatsApp (11) 93415-2666 para receber uma nova.';

const MSG_SEM_ACESSO_PROPOSTAS =
  'Seu acesso ainda não foi liberado para propostas. Aguarde a aprovação do Leonardo.';

// Membro ativo da organizacao (dono sempre). Pendente/recusado/
// bloqueado/sem perfil/outra org: 403 amigavel, sem dado nenhum.
function criarRequireMembroPadrao(env, createDb) {
  return async function requireMembro(req) {
    const user = await requireFirebaseUser(req);
    const ownerUid = env.CRM_LEAD_OWNER_UID || '';
    if (!ownerUid) {
      const e = new Error(MSG_SEM_ACESSO_PROPOSTAS); e.statusCode = 403; throw e;
    }
    if (user.uid === ownerUid) {
      return { uid: user.uid, email: user.email, ownerUid, organizationId: ownerUid,
        role: 'gerente', profile: { role: 'gerente', status: 'ativo', organizationId: ownerUid },
        isOwner: true };
    }
    const db = createDb();
    const profile = db ? await db.getDoc(`usuarios/${user.uid}`) : null;
    if (!naOrganizacao(profile, ownerUid) || !isActive(profile)) {
      const e = new Error(MSG_SEM_ACESSO_PROPOSTAS); e.statusCode = 403; throw e;
    }
    return { uid: user.uid, email: user.email, ownerUid, organizationId: ownerUid,
      role: normalizeRole(profile.role), profile, isOwner: false };
  };
}

function createPropostasHandler({
  requireDono = null,
  requireMembro = null,
  env = process.env,
  createDb = createFirestoreClient,
  createStore = createDefaultPropostasStore,
  agora = () => new Date().toISOString(),
  novoToken = gerarToken,
  relogio = () => Date.now(),
  limitesPublicos = LIMITES_PUBLICOS,
} = {}) {
  // Compatibilidade: testes antigos injetam requireDono (dono).
  const exigirMembro = requireMembro || (requireDono
    ? async req => {
        const dono = await requireDono(req);
        return { uid: dono.uid, email: dono.email || null, ownerUid: dono.uid,
          organizationId: dono.uid, role: 'gerente',
          profile: { role: 'gerente', status: 'ativo', organizationId: dono.uid },
          isOwner: true };
      }
    : criarRequireMembroPadrao(env, createDb));
  const noEscopo = (membro, meta) => podeAcessarPropostaLink({
    uid: membro.uid, profile: membro.profile, ownerUid: membro.ownerUid, data: meta,
  });
  return async function handler(req, res) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    res.setHeader('Referrer-Policy', 'no-referrer');
    try {
      const url = new URL(req.url || '/', 'https://crm.local');
      const action = url.searchParams.get('action') || '';

      // Corpo: JSON invalido e 400 (nao 500); corpo precisa ser objeto.
      let bodyReq = {};
      if (req.method === 'POST' || req.method === 'PATCH' || req.method === 'DELETE') {
        if (typeof req.body === 'string') {
          try { bodyReq = JSON.parse(req.body || '{}'); }
          catch { return sendJson(res, 400, { ok: false, error: 'json_invalido', message: 'Dados enviados em formato inválido.' }); }
        } else bodyReq = req.body || {};
        if (!bodyReq || typeof bodyReq !== 'object' || Array.isArray(bodyReq)) {
          return sendJson(res, 400, { ok: false, error: 'json_invalido', message: 'Dados enviados em formato inválido.' });
        }
      }

      // Publico: beacon de leitura e aceite. Validacao barata primeiro
      // (formato/sessao/CPF), depois metodo unico validar+registrar
      // com 1 leitura de meta reusada no registro.
      if (req.method === 'POST' && (action === 'leitura' || action === 'aceite')) {
        if (corpoMuitoGrande(bodyReq, 8 * 1024)) {
          logSeguranca({ evento: 'payload_rejeitado', endpoint: 'propostas-publico', status: 413, motivo: 'corpo_grande' });
          return sendJson(res, 413, { ok: false, error: 'payload_too_large', message: 'Dados enviados grandes demais.' });
        }
        const token = typeof bodyReq.token === 'string' ? bodyReq.token : '';
        if (limitarPublico(res, req, action, tokenValido(token) ? token : '', limitesPublicos, relogio())) return;
        if (!tokenValido(token) || tokenInexistenteConhecido(token, relogio())) {
          return sendJson(res, 404, { ok:false, error:'proposta_nao_encontrada', message: MSG_NAO_ENCONTRADA });
        }
        let dados;
        if (action === 'leitura') {
          const validada = validarLeitura(bodyReq);
          if (validada.erro) return sendJson(res, 400, { ok:false, error:'leitura_invalida', message: validada.erro });
          dados = validada.leitura;
        } else {
          const validado = validarAceite(bodyReq);
          if (validado.erro) return sendJson(res, 400, { ok:false, error:'aceite_invalido', message: validado.erro });
          dados = validado.aceite; // so mascarado (+hash), nunca CPF puro
        }
        const agoraIso = agora();
        const store = await createStore();
        const validarMeta = meta => (expirada(meta, agoraIso) ? 'expirada' : null);
        let resultado;
        if (store.validarERegistrar) {
          resultado = await store.validarERegistrar(token, action, dados, agoraIso, validarMeta);
        } else {
          // Store antigo sem metodo unico: caminho compativel.
          const meta = store.obterMeta ? await store.obterMeta(token) : null;
          if (!meta) resultado = { meta: null };
          else if (validarMeta(meta)) resultado = { meta, erro: 'expirada' };
          else resultado = { meta: action === 'leitura'
            ? await store.registrarLeitura(token, dados, agoraIso)
            : await store.registrarAceite(token, dados, agoraIso) };
        }
        if (resultado.erro === 'expirada') {
          return sendJson(res, 410, { ok:false, error:'proposta_expirada', message: MSG_EXPIRADA });
        }
        const atualizada = resultado.meta;
        if (!atualizada) {
          lembrarTokenInexistente(token, relogio());
          return sendJson(res, 404, { ok:false, error:'proposta_nao_encontrada', message: MSG_NAO_ENCONTRADA });
        }
        if (action === 'leitura') return sendJson(res, 200, { ok:true });
        if (atualizada._aceiteResultado === 'ja_existia') {
          return sendJson(res, 409, { ok:false, error:'aceite_ja_registrado', message:'Seu interesse já foi confirmado nesta proposta.' });
        }
        if (atualizada._aceiteResultado === 'encerrada') {
          return sendJson(res, 409, { ok:false, error:'proposta_encerrada', message:'Esta proposta já foi encerrada. Fale com o consultor Leonardo pelo WhatsApp (11) 93415-2666.' });
        }
        const aceite = aceiteSeguro(atualizada.aceite);
        return sendJson(res, 200, {
          ok:true, statusComercial:'aceitou',
          aceite:{ nome: aceite.nome, cpfMascarado: aceite.cpfMascarado, aceitoEm: aceite.aceitoEm },
          queroContratar: linkQueroContratar(atualizada),
        });
      }

      const store = await createStore();

      // Migracao das propostas antigas do Blob (item 6): so o dono,
      // dry-run por padrao; executar exige {confirmar:true} no corpo.
      // Pronta p/ 14/01/2027 (limite do Blob); nao apaga nada do Blob
      // e o relatorio traz so contagens, sem token/link.
      if (req.method === 'POST' && action === 'migrar-legadas') {
        const membro = await exigirMembro(req);
        if (!membro.isOwner) {
          return sendJson(res, 403, { ok:false, error:'forbidden', message:'Migração das propostas antigas é só do dono do CRM.' });
        }
        if (!store.migrarLegadasBlob) {
          return sendJson(res, 503, { ok:false, error:'migracao_indisponivel', message:'Migração indisponível agora.' });
        }
        const relatorio = await store.migrarLegadasBlob({
          ownerUid: membro.organizationId,
          dryRun: !(bodyReq && bodyReq.confirmar === true),
        });
        return sendJson(res, 200, { ok:true, ...relatorio });
      }

      if (req.method === 'POST') {
        const membro = await exigirMembro(req);
        const body = bodyReq;
        const validada = validarNovaProposta(body);
        if (validada.erro) return sendJson(res, 400, { ok: false, error: 'proposta_invalida', message: validada.erro });
        const token = novoToken();
        const criadoEm = agora();
        const expiraEm = new Date(new Date(criadoEm).getTime() + validada.resumo.validadeDias * 86400000).toISOString();
        const resumo = {
          ...validada.resumo, expiraEm, criadoEm,
          // userId/organizationId = organizacao (indice da lista);
          // responsavelId = quem criou (escopo do vendedor).
          userId: membro.organizationId, organizationId: membro.organizationId,
          responsavelId: membro.uid, criadoPor: membro.uid,
          supervisorId: supervisorIdFor(membro.uid, membro.profile, membro.ownerUid) || '',
          aberturas: 0, primeiroAcessoEm: null, ultimoAcessoEm: null,
          tempoLeituraSegundos: 0, paginaMaxima: 0, aceite: null,
        };
        await store.criar(token, {
          html: validada.html, resumo, criadoEm, userId: membro.organizationId,
        });
        tokensInexistentes.delete(token);
        const link = linkPublico(req, token, resumo);
        return sendJson(res, 201, {
          ok: true, id: token, link,
          whatsapp: linkWhatsapp(validada.resumo, link),
          mensagem: mensagemWhatsapp(validada.resumo, link),
          proposta: resumoPublico(token, resumo, req, criadoEm),
        });
      }

      if (req.method === 'PATCH' || req.method === 'DELETE') {
        const membro = await exigirMembro(req);
        // Fora do escopo = nao encontrada (nao vaza existencia).
        const metaNoEscopo = async id => {
          if (!store.obterMeta) return true;
          const meta = await store.obterMeta(id);
          return !!meta && noEscopo(membro, meta);
        };
        const body = bodyReq;
        const brutos = Array.isArray(body.ids) ? body.ids : [body.id || url.searchParams.get('id') || ''];
        // Sem corte silencioso: lote acima do teto e erro claro.
        if (brutos.length > 100) {
          return sendJson(res, 400, { ok:false, error:'lote_muito_grande', message:'Lote com mais de 100 propostas. Divida em lotes de até 100.' });
        }
        const ids = [...new Set(brutos.map(id => String(id || '')))]; // dedupe
        if (!ids.length || (ids.length === 1 && !tokenValido(ids[0]))) {
          return sendJson(res, 400, { ok:false, error:'id_invalido', message:'Proposta nao identificada.' });
        }
        // Resultado por id: sucesso, nao encontrada ou id invalido.
        const resultados = [];
        if (req.method === 'DELETE') {
          let apagadas = 0;
          for (const id of ids) {
            if (!tokenValido(id)) { resultados.push({ id, ok:false, error:'id_invalido' }); continue; }
            const apagou = await metaNoEscopo(id)
              ? await store.apagar(id, membro.organizationId) : false;
            if (apagou) { apagadas++; tokensInexistentes.delete(id); }
            resultados.push(apagou ? { id, ok:true } : { id, ok:false, error:'proposta_nao_encontrada' });
          }
          return sendJson(res, 200, { ok:true, apagadas, resultados });
        }
        if (body.action === 'renovar') {
          const dias = validadeDiasEstrita(body.validadeDias);
          if (dias == null) {
            return sendJson(res, 400, { ok:false, error:'validade_invalida', message:'Validade inválida: informe de 1 a 90 dias.' });
          }
          const renovadas = [];
          for (const id of ids) {
            if (!tokenValido(id)) { resultados.push({ id, ok:false, error:'id_invalido' }); continue; }
            const meta = await metaNoEscopo(id)
              ? await store.renovar(id, dias, agora(), membro.organizationId) : null;
            if (meta) {
              tokensInexistentes.delete(id);
              const proposta = resumoPublico(id, meta, req, agora());
              renovadas.push(proposta);
              resultados.push({ id, ok:true, proposta });
            } else resultados.push({ id, ok:false, error:'proposta_nao_encontrada' });
          }
          if (!renovadas.length) return sendJson(res, 404, { ok:false, error:'proposta_nao_encontrada', message:'Proposta nao encontrada.', resultados });
          return sendJson(res, 200, { ok:true, propostas: renovadas, resultados });
        }
        const validada = validarEdicaoProposta(body.patch || body);
        if (validada.erro) return sendJson(res, 400, { ok:false, error:'edicao_invalida', message: validada.erro });
        const atualizadas = [];
        for (const id of ids) {
          if (!tokenValido(id)) { resultados.push({ id, ok:false, error:'id_invalido' }); continue; }
          const meta = await metaNoEscopo(id)
            ? await store.atualizarMeta(id, validada.patch, membro.organizationId, agora()) : null;
          if (meta) {
            const proposta = resumoPublico(id, meta, req, agora());
            atualizadas.push(proposta);
            resultados.push({ id, ok:true, proposta });
          } else resultados.push({ id, ok:false, error:'proposta_nao_encontrada' });
        }
        if (!atualizadas.length) return sendJson(res, 404, { ok:false, error:'proposta_nao_encontrada', message:'Proposta nao encontrada.', resultados });
        return sendJson(res, 200, { ok:true, propostas: atualizadas, resultados });
      }

      if (req.method === 'GET' && action === 'list') {
        const membro = await exigirMembro(req);
        const todas = await store.listar(100, membro.organizationId,
          { force: url.searchParams.get('force') === '1' });
        const rows = todas.filter(r => noEscopo(membro, r.data));
        rows.parcial = todas.parcial; rows.cota = todas.cota; rows.fonte = todas.fonte;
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
        if (limitarPublico(res, req, 'abertura', tokenValido(token) ? token : '', limitesPublicos, relogio())) return;
        if (!tokenValido(token) || tokenInexistenteConhecido(token, relogio())) {
          return sendJson(res, 404, { ok: false, error: 'proposta_nao_encontrada', message: 'Proposta não encontrada. Confira o link ou peça um novo ao consultor.' });
        }
        const doc = await store.obter(token);
        const dados = (doc && doc.resumo) || {};
        if (doc && expirada(dados, agora())) {
          return sendJson(res, 410, { ok:false, error:'proposta_expirada',
            message:'Esta proposta expirou. Fale com o consultor Leonardo pelo WhatsApp (11) 93415-2666 para receber uma nova proposta.' });
        }
        if (!doc || !doc.html) {
          lembrarTokenInexistente(token, relogio());
          return sendJson(res, 404, { ok: false, error: 'proposta_nao_encontrada', message: 'Proposta não encontrada. Confira o link ou peça um novo ao consultor.' });
        }
        // Registra abertura reusando a meta do doc ja lido (sem reler);
        // falha nao bloqueia o cliente.
        try { await store.registrarAcesso(token, agora(), dados); }
        catch { /* acesso nao registrado; proposta continua visivel */ }
        // Publico recebe so a folha e o nome para o titulo da aba:
        // nada de telefone, valores estruturados ou dados de outros.
        return sendJson(res, 200, {
          ok: true, html: sanitizarHtmlProposta(doc.html), // re-sanitiza legado na leitura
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
export { createPropostasHandler, resumoPublico, linkPublico, _resetLimitesPropostas };
