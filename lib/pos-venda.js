// Etapa 4 (equipe e pos-venda) da lista 360 — 23/12/2026.
// Itens 34, 35, 37, 38 (config) e 48 (link de satisfacao por token).
// Config da equipe vive em equipe_config/{organizationId} (somente
// servidor, regras read/write false): metas por vendedor, % de
// comissao por vendedor/plano, permissoes finas por papel e scripts.
// Gerente escreve; membro ativo le somente o recorte do papel dele:
// vendedor ve a propria meta/comissao, supervisor ve metas da equipe
// dele mas NAO comissao da equipe, so gerente ve valores da equipe.
// Sem % configurado nao se inventa numero: comissao fica "sem dado".
// Link de satisfacao: satisfacao_links/{token} somente servidor,
// igual agendamento/proposta; payload publico sem leadId/telefone/
// notas; nota cai na ficha (lead ou cliente). Nenhum envio automatico.
import crypto from 'node:crypto';
import { requireFirebaseUser, sendJson } from './firebase-auth.js';
import { createFirestoreClient } from './firestore-rest.js';
import { isActive, naOrganizacao, normalizeRole } from './equipe.js';
import { corpoMuitoGrande, logSeguranca } from './http-security.js';

const COLECAO_SATISFACAO = 'satisfacao_links';
const CHAVES_PERMISSAO = ['exportar', 'excluir', 'verValores', 'verComissao',
  'verBaseToda', 'transferir', 'gerenciarEquipe'];
// Padrao seguro: gerente tudo; supervisor transfere e ve valores da
// equipe dele, sem exportar/excluir/comissao/base toda; vendedor so
// os proprios valores/comissao. Gerente nunca se tranca fora.
const PERMISSOES_PADRAO = {
  gerente: { exportar: true, excluir: true, verValores: true, verComissao: true, verBaseToda: true, transferir: true, gerenciarEquipe: true },
  supervisor: { exportar: false, excluir: false, verValores: true, verComissao: false, verBaseToda: false, transferir: true, gerenciarEquipe: false },
  vendedor: { exportar: false, excluir: false, verValores: true, verComissao: true, verBaseToda: false, transferir: false, gerenciarEquipe: false },
};

function normalizarPermissoes(bruto) {
  const fonte = bruto && typeof bruto === 'object' ? bruto : {};
  const saida = {};
  for (const papel of ['gerente', 'supervisor', 'vendedor']) {
    saida[papel] = {};
    for (const chave of CHAVES_PERMISSAO) {
      saida[papel][chave] = papel === 'gerente'
        ? true
        : (typeof fonte[papel]?.[chave] === 'boolean'
          ? fonte[papel][chave] : PERMISSOES_PADRAO[papel][chave]);
    }
  }
  return saida;
}
function pode(permissoes, papel, chave) {
  const p = normalizarPermissoes(permissoes);
  return !!(p[papel] && p[papel][chave]);
}
const textoLimpo = (v, max) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max);
const uidOk = v => typeof v === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(v);
function numeroOuNull(v, max) {
  if (v === '' || v == null) return null;
  const n = Number(String(v).replace(',', '.'));
  if (!Number.isFinite(n) || n < 0 || n > max) return undefined; // invalido
  return Math.round(n * 100) / 100;
}
function normalizarMetas(bruto) {
  if (!bruto || typeof bruto !== 'object' || Array.isArray(bruto)) return null;
  const saida = {};
  for (const [uid, meta] of Object.entries(bruto).slice(0, 200)) {
    if (!uidOk(uid) || !meta || typeof meta !== 'object') return null;
    const vendas = numeroOuNull(meta.vendas, 100000);
    const valor = numeroOuNull(meta.valor, 100000000);
    if (vendas === undefined || valor === undefined) return null;
    saida[uid] = { vendas: vendas == null ? null : Math.round(vendas), valor };
  }
  return saida;
}
function normalizarComissoes(bruto) {
  if (!bruto || typeof bruto !== 'object' || Array.isArray(bruto)) return null;
  const saida = {};
  for (const [uid, cfg] of Object.entries(bruto).slice(0, 200)) {
    if (!uidOk(uid) || !cfg || typeof cfg !== 'object') return null;
    const padraoPct = numeroOuNull(cfg.padraoPct, 100);
    if (padraoPct === undefined) return null;
    const planos = {};
    const planosBrutos = cfg.planos && typeof cfg.planos === 'object' ? cfg.planos : {};
    for (const [plano, pct] of Object.entries(planosBrutos).slice(0, 60)) {
      const nome = textoLimpo(plano, 80);
      const valor = numeroOuNull(pct, 100);
      if (!nome || valor === undefined) return null;
      if (valor != null) planos[nome] = valor;
    }
    saida[uid] = { padraoPct, planos };
  }
  return saida;
}
function normalizarScripts(bruto) {
  if (!Array.isArray(bruto) || bruto.length > 200) return null;
  const saida = [];
  for (const item of bruto) {
    if (!item || typeof item !== 'object') return null;
    const titulo = textoLimpo(item.titulo, 120);
    const texto = String(item.texto || '').trim().slice(0, 4000);
    if (!titulo || !texto) return null;
    saida.push({
      id: textoLimpo(item.id, 80) || ('script-' + crypto.randomBytes(6).toString('hex')),
      titulo,
      categoria: textoLimpo(item.categoria, 60) || 'Geral',
      texto,
    });
  }
  return saida;
}
// Recorte de leitura por papel. membrosEquipe = uids que o supervisor
// pode ver nas metas (ele + vendedores dele); gerente ve tudo.
function recortarConfig(config, { uid, role, membrosEquipe = [] }) {
  const cfg = config || {};
  const metas = normalizarMetas(cfg.metas) || {};
  const comissoes = normalizarComissoes(cfg.comissoes) || {};
  const permissoes = normalizarPermissoes(cfg.permissoes);
  const scripts = Array.isArray(cfg.scripts) ? cfg.scripts : null;
  if (role === 'gerente') return { metas, comissoes, permissoes, scripts };
  const metasVisiveis = {};
  const uidsMetas = role === 'supervisor' ? [uid, ...membrosEquipe] : [uid];
  for (const id of uidsMetas) if (metas[id]) metasVisiveis[id] = metas[id];
  // Comissao: cada um so a propria; valores da equipe so o gerente.
  const comissoesVisiveis = comissoes[uid] ? { [uid]: comissoes[uid] } : {};
  return { metas: metasVisiveis, comissoes: comissoesVisiveis, permissoes, scripts };
}

function gerarTokenSatisfacao() { return crypto.randomBytes(24).toString('base64url'); }
function tokenSatisfacaoValido(token) {
  return typeof token === 'string' && /^[A-Za-z0-9_-]{24,64}$/.test(token);
}
function validarNotaSatisfacao(bruto) {
  const nota = Number(bruto);
  if (!Number.isInteger(nota) || nota < 1 || nota > 5) {
    return { erro: 'Escolha uma nota de 1 a 5.' };
  }
  return { nota };
}
function resumoPublicoSatisfacao(doc, agoraMs) {
  const expirado = !!(doc.expiraEm && new Date(doc.expiraEm).getTime() <= agoraMs);
  return {
    ok: true,
    primeiroNome: doc.primeiroNome || '',
    consultorNome: doc.responsavelNome || 'Leonardo Aguiar',
    status: expirado ? 'expirado' : (doc.status || 'aberto'),
    nota: doc.status === 'respondido' ? (doc.nota || null) : null,
    whatsapp: 'https://wa.me/5511934152666',
  };
}
// Mesmo escopo das telas: gerente qualquer registro da org;
// supervisor os dele/equipe; vendedor so os atribuidos a ele.
function podeAcessarRegistro({ uid, role, ownerUid, registro }) {
  if (!registro) return false;
  if (registro.organizationId !== ownerUid && registro.userId !== ownerUid) return false;
  if (uid === ownerUid || role === 'gerente') return true;
  if (role === 'supervisor') {
    return registro.responsavelId === uid || registro.vendedorId === uid
      || registro.supervisorId === uid;
  }
  if (role === 'vendedor') {
    return registro.responsavelId === uid || registro.vendedorId === uid;
  }
  return false;
}

function createPosVendaHandler({
  env = process.env,
  createDb = createFirestoreClient,
  requireUser = requireFirebaseUser,
  agora = () => new Date(),
  novoToken = gerarTokenSatisfacao,
} = {}) {
  const rate = new Map();
  function dentroDoLimite(chave, limite, agoraMs) {
    let entrada = rate.get(chave);
    if (!entrada || agoraMs >= entrada.reiniciaEm) {
      entrada = { contagem: 0, reiniciaEm: agoraMs + 60000 };
      rate.set(chave, entrada);
      if (rate.size > 2000) {
        for (const [k, v] of rate) if (agoraMs >= v.reiniciaEm) rate.delete(k);
        while (rate.size > 2000) rate.delete(rate.keys().next().value);
      }
    }
    entrada.contagem++;
    return entrada.contagem <= limite;
  }
  function limitar(res, req, tipo, token, agoraMs) {
    const headers = req.headers || {};
    const ip = String(headers['x-forwarded-for'] || '').split(',')[0].trim()
      || String(headers['x-real-ip'] || '').trim() || 'desconhecido';
    const limiteIp = tipo === 'leitura' ? 120 : 30;
    const limiteToken = tipo === 'leitura' ? 60 : 15;
    const ok = dentroDoLimite(`${tipo}:ip:${ip}`, limiteIp, agoraMs)
      && (!token || dentroDoLimite(`${tipo}:token:${token}`, limiteToken, agoraMs));
    if (ok) return false;
    logSeguranca({ evento: 'rate_limit', endpoint: 'satisfacao-publica', status: 429, motivo: tipo });
    res.setHeader('Retry-After', '60');
    sendJson(res, 429, { ok: false, error: 'muitas_requisicoes', message: 'Muitas requisições em pouco tempo. Aguarde um minuto e tente de novo.' });
    return true;
  }
  function origem(req) {
    const host = req.headers['x-forwarded-host'] || req.headers.host || 'crm-recuperacao.vercel.app';
    const proto = req.headers['x-forwarded-proto'] || 'https';
    return `${proto}://${host}`;
  }
  async function exigirMembro(req, db) {
    const user = await requireUser(req);
    const ownerUid = env.CRM_LEAD_OWNER_UID || '';
    if (!ownerUid) {
      const e = new Error('Acesso ainda não liberado para equipe e pós-venda.');
      e.statusCode = 403; throw e;
    }
    if (user.uid === ownerUid) {
      return { uid: user.uid, email: user.email, ownerUid, role: 'gerente', profile: { nome: 'Leonardo Aguiar' } };
    }
    const profile = db ? await db.getDoc(`usuarios/${user.uid}`) : null;
    if (!naOrganizacao(profile, ownerUid) || !isActive(profile)) {
      const e = new Error('Seu acesso ainda não foi liberado. Aguarde a aprovação do Leonardo.');
      e.statusCode = 403; throw e;
    }
    return { uid: user.uid, email: user.email, ownerUid, role: normalizeRole(profile.role), profile };
  }
  async function auditar(db, membro, acao, detalhes, agoraIso) {
    try {
      const id = 'pv-' + crypto.randomBytes(12).toString('hex');
      await db.setDoc(`audit_events/${id}`, {
        userId: membro.uid, userEmail: membro.email || '',
        organizationId: membro.ownerUid, acao, detalhes,
        timestamp: agoraIso, createdAt: agoraIso, userAgent: 'api-pos-venda',
      });
    } catch (_) { /* auditoria nao trava a operacao */ }
  }
  async function membrosDoSupervisor(db, membro) {
    if (membro.role !== 'supervisor') return [];
    const rows = await db.query('usuarios', {
      where: { field: 'organizationId', op: 'EQUAL', value: membro.ownerUid }, limit: 500,
    });
    return rows
      .filter(r => naOrganizacao(r.data, membro.ownerUid) && isActive(r.data)
        && r.data.supervisorId === membro.uid)
      .map(r => r.id);
  }

  return async function handler(req, res) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    res.setHeader('Referrer-Policy', 'no-referrer');
    const agoraDate = agora();
    const agoraMs = agoraDate.getTime();
    const agoraIso = agoraDate.toISOString();
    try {
      const url = new URL(req.url || '/', 'https://crm.local');
      const op = url.searchParams.get('op') || '';
      let body = {};
      if (req.method === 'POST') {
        if (typeof req.body === 'string') {
          try { body = JSON.parse(req.body || '{}'); }
          catch { return sendJson(res, 400, { ok: false, error: 'json_invalido', message: 'Dados enviados em formato inválido.' }); }
        } else body = req.body || {};
        if (!body || typeof body !== 'object' || Array.isArray(body)) {
          return sendJson(res, 400, { ok: false, error: 'json_invalido', message: 'Dados enviados em formato inválido.' });
        }
        if (corpoMuitoGrande(body, 256 * 1024)) {
          return sendJson(res, 413, { ok: false, error: 'payload_too_large', message: 'Dados enviados grandes demais.' });
        }
      }
      const db = createDb();
      if (!db) return sendJson(res, 503, { ok: false, error: 'indisponivel', message: 'Equipe e pós-venda indisponível agora. Tente de novo em instantes.' });

      // ---------- publico: pesquisa de satisfacao por token ----------
      if (req.method === 'GET' && op === 'satisfacao-publico') {
        const token = url.searchParams.get('token') || '';
        if (limitar(res, req, 'leitura', tokenSatisfacaoValido(token) ? token : '', agoraMs)) return;
        if (!tokenSatisfacaoValido(token)) {
          return sendJson(res, 404, { ok: false, error: 'nao_encontrado', message: 'Link de pesquisa não encontrado.' });
        }
        const doc = await db.getDoc(`${COLECAO_SATISFACAO}/${token}`);
        if (!doc) return sendJson(res, 404, { ok: false, error: 'nao_encontrado', message: 'Link de pesquisa não encontrado.' });
        return sendJson(res, 200, resumoPublicoSatisfacao(doc, agoraMs));
      }
      if (req.method === 'POST' && op === 'satisfacao-responder') {
        const token = typeof body.token === 'string' ? body.token : '';
        if (limitar(res, req, 'escrita', tokenSatisfacaoValido(token) ? token : '', agoraMs)) return;
        if (body.website) {
          logSeguranca({ evento: 'honeypot', endpoint: 'satisfacao-publica', status: 400, motivo: op });
          return sendJson(res, 400, { ok: false, error: 'invalido', message: 'Não foi possível concluir. Tente de novo.' });
        }
        if (!tokenSatisfacaoValido(token)) {
          return sendJson(res, 404, { ok: false, error: 'nao_encontrado', message: 'Link de pesquisa não encontrado.' });
        }
        const doc = await db.getDoc(`${COLECAO_SATISFACAO}/${token}`);
        if (!doc) return sendJson(res, 404, { ok: false, error: 'nao_encontrado', message: 'Link de pesquisa não encontrado.' });
        if (doc.expiraEm && new Date(doc.expiraEm).getTime() <= agoraMs) {
          return sendJson(res, 410, { ok: false, error: 'expirado', message: 'Este link expirou. Fale com o consultor Leonardo pelo WhatsApp (11) 93415-2666.' });
        }
        if (doc.status === 'respondido') {
          return sendJson(res, 200, resumoPublicoSatisfacao(doc, agoraMs));
        }
        const validacao = validarNotaSatisfacao(body.nota);
        if (validacao.erro) {
          return sendJson(res, 400, { ok: false, error: 'nota_invalida', message: validacao.erro });
        }
        const comentario = String(body.comentario || '').trim().slice(0, 1000);
        doc.status = 'respondido';
        doc.nota = validacao.nota;
        doc.comentario = comentario;
        doc.respondidoEm = agoraIso;
        doc.atualizadoEm = agoraIso;
        await db.setDoc(`${COLECAO_SATISFACAO}/${token}`, doc);
        // Cai na ficha (lead ou cliente) + historico; nota baixa vira
        // alerta na fila/notificacoes pela tela (le a ficha carregada).
        const colecao = doc.registroTipo === 'cliente' ? 'clients' : 'leads';
        const registro = await db.getDoc(`${colecao}/${doc.registroId}`);
        if (registro) {
          const historicoAcoes = [...(Array.isArray(registro.historicoAcoes) ? registro.historicoAcoes : []), {
            acao: 'satisfacao', detalhe: `Nota ${validacao.nota}/5 pelo link de pesquisa`,
            em: agoraIso, por: 'link-publico', porNome: 'Pesquisa de satisfação',
          }].slice(-100);
          await db.patchDoc(`${colecao}/${doc.registroId}`, {
            satisfacao: { nota: validacao.nota, comentario, em: agoraIso, via: 'link' },
            historicoAcoes, updatedAt: agoraIso, updatedBy: 'link-publico',
          });
        }
        return sendJson(res, 200, resumoPublicoSatisfacao(doc, agoraMs));
      }

      // ---------- membro ativo: config (metas/comissao/permissoes/scripts) ----------
      if (req.method === 'GET' && op === 'config') {
        const membro = await exigirMembro(req, db);
        const configDoc = await db.getDoc(`equipe_config/${membro.ownerUid}`) || {};
        const membrosEquipe = await membrosDoSupervisor(db, membro);
        return sendJson(res, 200, {
          ok: true, role: membro.role, uid: membro.uid,
          config: recortarConfig(configDoc, { uid: membro.uid, role: membro.role, membrosEquipe }),
        });
      }
      if (req.method === 'POST' && op === 'config-salvar') {
        const membro = await exigirMembro(req, db);
        if (membro.role !== 'gerente') {
          return sendJson(res, 403, { ok: false, error: 'forbidden', message: 'Só o gerente configura metas, comissão, permissões e scripts.' });
        }
        const campos = {};
        const acoes = [];
        if (body.metas !== undefined) {
          const metas = normalizarMetas(body.metas);
          if (!metas) return sendJson(res, 400, { ok: false, error: 'metas_invalidas', message: 'Confira as metas: números a partir de zero.' });
          campos.metas = metas; acoes.push('metas');
        }
        if (body.comissoes !== undefined) {
          const comissoes = normalizarComissoes(body.comissoes);
          if (!comissoes) return sendJson(res, 400, { ok: false, error: 'comissoes_invalidas', message: 'Confira os percentuais de comissão (0 a 100).' });
          campos.comissoes = comissoes; acoes.push('comissoes');
        }
        if (body.permissoes !== undefined) {
          campos.permissoes = normalizarPermissoes(body.permissoes);
          acoes.push('permissoes');
        }
        if (body.scripts !== undefined) {
          const scripts = normalizarScripts(body.scripts);
          if (!scripts) return sendJson(res, 400, { ok: false, error: 'scripts_invalidos', message: 'Cada script precisa de título e texto.' });
          campos.scripts = scripts; acoes.push('scripts');
        }
        if (!acoes.length) {
          return sendJson(res, 400, { ok: false, error: 'nada_para_salvar', message: 'Nada para salvar.' });
        }
        campos.posVendaUpdatedAt = agoraIso;
        campos.posVendaUpdatedBy = membro.uid;
        // patchDoc preserva rodizio (autoAssign/memberUids/cursor).
        await db.patchDoc(`equipe_config/${membro.ownerUid}`, campos);
        await auditar(db, membro, 'POS_VENDA_CONFIG', { campos: acoes }, agoraIso);
        const configDoc = await db.getDoc(`equipe_config/${membro.ownerUid}`) || {};
        return sendJson(res, 200, {
          ok: true, role: membro.role, uid: membro.uid,
          config: recortarConfig(configDoc, { uid: membro.uid, role: membro.role }),
        });
      }

      // ---------- membro ativo: gerar link de satisfacao ----------
      if (req.method === 'POST' && op === 'satisfacao-criar') {
        const membro = await exigirMembro(req, db);
        const registroTipo = body.registroTipo === 'cliente' ? 'cliente' : 'lead';
        const registroId = textoLimpo(body.registroId, 200);
        if (!registroId || /[/.]/.test(registroId)) {
          return sendJson(res, 400, { ok: false, error: 'registro_invalido', message: 'Escolha um cliente da sua base para gerar o link.' });
        }
        const colecao = registroTipo === 'cliente' ? 'clients' : 'leads';
        const registro = await db.getDoc(`${colecao}/${registroId}`);
        if (!registro || !podeAcessarRegistro({ uid: membro.uid, role: membro.role, ownerUid: membro.ownerUid, registro })) {
          return sendJson(res, 403, { ok: false, error: 'fora_do_escopo', message: 'Esse cliente não está no seu escopo.' });
        }
        const nome = registro.nomeTitular || registro.nome || '';
        const token = novoToken();
        const doc = {
          organizationId: membro.ownerUid, userId: membro.ownerUid,
          registroTipo, registroId,
          primeiroNome: textoLimpo(nome, 80).split(' ')[0] || '',
          responsavelId: registro.responsavelId || registro.vendedorId || membro.uid,
          responsavelNome: textoLimpo(membro.profile?.nome || membro.email || 'Leonardo Aguiar', 80),
          criadoPor: membro.uid, criadoEm: agoraIso, atualizadoEm: agoraIso,
          expiraEm: new Date(agoraMs + 90 * 86400000).toISOString(),
          status: 'aberto', nota: null, comentario: '', respondidoEm: '',
        };
        const criou = await db.createDocIfAbsent(`${COLECAO_SATISFACAO}/${token}`, doc);
        if (!criou) return sendJson(res, 500, { ok: false, error: 'falha_criar', message: 'Não consegui gerar o link. Tente de novo.' });
        await auditar(db, membro, 'SATISFACAO_LINK', { registroTipo, registroId }, agoraIso);
        return sendJson(res, 201, {
          ok: true,
          satisfacao: { id: token, link: `${origem(req)}/satisfacao/${token}`, registroTipo, registroId, expiraEm: doc.expiraEm },
        });
      }
      return sendJson(res, 404, { ok: false, error: 'rota_invalida', message: 'Operação não encontrada.' });
    } catch (erro) {
      const status = erro.statusCode || 500;
      if (status >= 500) console.error('pos-venda:', erro.message || erro);
      return sendJson(res, status, {
        ok: false, error: status === 401 ? 'unauthorized' : 'erro',
        message: status < 500 ? erro.message : 'Não foi possível concluir agora. Tente de novo em instantes.',
      });
    }
  };
}

export {
  createPosVendaHandler, normalizarPermissoes, pode, normalizarMetas,
  normalizarComissoes, normalizarScripts, recortarConfig,
  gerarTokenSatisfacao, tokenSatisfacaoValido, validarNotaSatisfacao,
  resumoPublicoSatisfacao, podeAcessarRegistro,
  CHAVES_PERMISSAO, PERMISSOES_PADRAO,
};
