// Etapa 3 (item 27) — link publico de agendamento por token.
// Leonardo/equipe define os horarios livres e gera um link por lead;
// o cliente escolhe/cancela/remarca pelo link, sem login e sem abrir
// o CRM. O agendamento cai na ficha do lead (campo agendamento +
// retorno) e na agenda (tarefa), que alimenta as notificacoes.
// Armazenamento: Firestore agendamentos_links/{token} somente
// servidor (regras read/write false), igual as propostas. O payload
// publico nunca leva leadId, telefone, notas internas nem dado de
// outro cliente. Anti-spam: rate-limit por IP/token, honeypot,
// corpo pequeno e historico limitado. Nenhum envio automatico.
import crypto from 'node:crypto';
import { requireFirebaseUser, sendJson } from './firebase-auth.js';
import { createFirestoreClient } from './firestore-rest.js';
import { isActive, naOrganizacao, normalizeRole } from './equipe.js';
import { corpoMuitoGrande, logSeguranca } from './http-security.js';

const COLECAO = 'agendamentos_links';
const MAX_HORARIOS = 40;
const MAX_HISTORICO = 30;
const JANELA_RATE_MS = 60 * 1000;
const LIMITES = { leituraIp: 120, leituraToken: 60, escritaIp: 30, escritaToken: 15 };

function gerarTokenAgendamento() {
  return crypto.randomBytes(24).toString('base64url');
}
function tokenAgendamentoValido(token) {
  return typeof token === 'string' && /^[A-Za-z0-9_-]{24,64}$/.test(token);
}
function textoLimpo(v, max) {
  return String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max);
}
function primeiroNome(nome) {
  return textoLimpo(nome, 80).split(' ')[0] || '';
}
function rotuloHorario(inicioIso) {
  const d = new Date(inicioIso);
  if (isNaN(d.getTime())) return '';
  return d.toLocaleString('pt-BR', {
    timeZone: 'America/Sao_Paulo', weekday: 'short', day: '2-digit',
    month: '2-digit', hour: '2-digit', minute: '2-digit',
  }).replace(',', ' ·');
}
// Horarios livres definidos pelo consultor: ISO futuros, unicos,
// ordenados, no maximo MAX_HORARIOS e ate 90 dias a frente.
function validarHorarios(brutos, agoraMs) {
  if (!Array.isArray(brutos) || !brutos.length) {
    return { erro: 'Defina ao menos um horário livre para o cliente escolher.' };
  }
  if (brutos.length > MAX_HORARIOS) {
    return { erro: `No máximo ${MAX_HORARIOS} horários por link.` };
  }
  const vistos = new Set();
  const horarios = [];
  for (const bruto of brutos) {
    const iso = typeof bruto === 'string' ? bruto : bruto && bruto.inicioIso;
    const d = new Date(iso || '');
    if (isNaN(d.getTime())) return { erro: 'Horário inválido na lista.' };
    if (d.getTime() <= agoraMs) return { erro: 'Todos os horários precisam estar no futuro.' };
    if (d.getTime() > agoraMs + 90 * 86400000) {
      return { erro: 'Horários só até 90 dias a frente.' };
    }
    const inicioIso = d.toISOString();
    if (vistos.has(inicioIso)) continue;
    vistos.add(inicioIso);
    horarios.push({
      id: 'h' + crypto.createHash('sha256').update(inicioIso).digest('hex').slice(0, 12),
      inicioIso,
      rotulo: rotuloHorario(inicioIso),
    });
  }
  horarios.sort((a, b) => a.inicioIso.localeCompare(b.inicioIso));
  return { horarios };
}
function expirado(doc, agoraMs) {
  return !!(doc && doc.expiraEm && new Date(doc.expiraEm).getTime() <= agoraMs);
}
// Payload publico: so o necessario p/ escolher o horario.
function resumoPublicoAgendamento(doc, agoraMs) {
  const horarios = (Array.isArray(doc.horarios) ? doc.horarios : [])
    .filter(h => h && new Date(h.inicioIso).getTime() > agoraMs)
    .map(h => ({ id: h.id, inicioIso: h.inicioIso, rotulo: h.rotulo || rotuloHorario(h.inicioIso) }));
  return {
    ok: true,
    primeiroNome: doc.primeiroNome || '',
    consultorNome: doc.responsavelNome || 'Leonardo Aguiar',
    status: expirado(doc, agoraMs) ? 'expirado' : (doc.status || 'aberto'),
    horarios,
    escolhidoId: doc.escolhidoId || '',
    escolhidoRotulo: doc.escolhidoRotulo || '',
    whatsapp: 'https://wa.me/5511934152666',
  };
}
// Escopo por papel sobre o lead (mesma fronteira das telas):
// gerente/dono qualquer lead da org; supervisor os dele/equipe
// (supervisorId dele); vendedor so os atribuidos a ele.
function podeAgendarLead({ uid, role, ownerUid, lead }) {
  if (!lead) return false;
  if (lead.organizationId !== ownerUid && lead.userId !== ownerUid) return false;
  if (uid === ownerUid || role === 'gerente') return true;
  if (role === 'supervisor') {
    return lead.responsavelId === uid || lead.vendedorId === uid
      || lead.supervisorId === uid;
  }
  if (role === 'vendedor') {
    return lead.responsavelId === uid || lead.vendedorId === uid;
  }
  return false;
}
function resumoMembroAgendamento(id, doc, origem) {
  return {
    id,
    link: `${origem}/agendar/${id}`,
    leadId: doc.leadId || '',
    primeiroNome: doc.primeiroNome || '',
    status: doc.status || 'aberto',
    horarios: Array.isArray(doc.horarios) ? doc.horarios : [],
    escolhidoId: doc.escolhidoId || '',
    escolhidoRotulo: doc.escolhidoRotulo || '',
    criadoEm: doc.criadoEm || null,
    expiraEm: doc.expiraEm || null,
    agendadoEm: doc.agendadoEm || null,
    criadoPor: doc.criadoPor || '',
    responsavelId: doc.responsavelId || '',
  };
}

function createAgendamentoHandler({
  env = process.env,
  createDb = createFirestoreClient,
  requireUser = requireFirebaseUser,
  agora = () => new Date(),
  novoToken = gerarTokenAgendamento,
} = {}) {
  const rate = new Map();
  function dentroDoLimite(chave, limite, agoraMs) {
    let entrada = rate.get(chave);
    if (!entrada || agoraMs >= entrada.reiniciaEm) {
      entrada = { contagem: 0, reiniciaEm: agoraMs + JANELA_RATE_MS };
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
    const ok = dentroDoLimite(`${tipo}:ip:${ip}`, LIMITES[`${tipo}Ip`], agoraMs)
      && (!token || dentroDoLimite(`${tipo}:token:${token}`, LIMITES[`${tipo}Token`], agoraMs));
    if (ok) return false;
    logSeguranca({ evento: 'rate_limit', endpoint: 'agendamento-publico', status: 429, motivo: tipo });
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
      const e = new Error('Acesso ainda não liberado para agendamento.');
      e.statusCode = 403; throw e;
    }
    if (user.uid === ownerUid) {
      return { uid: user.uid, email: user.email, ownerUid, role: 'gerente', isOwner: true, profile: { nome: 'Leonardo Aguiar' } };
    }
    const profile = db ? await db.getDoc(`usuarios/${user.uid}`) : null;
    if (!naOrganizacao(profile, ownerUid) || !isActive(profile)) {
      const e = new Error('Seu acesso ainda não foi liberado. Aguarde a aprovação do Leonardo.');
      e.statusCode = 403; throw e;
    }
    return { uid: user.uid, email: user.email, ownerUid, role: normalizeRole(profile.role), isOwner: false, profile };
  }

  // Grava o resultado na ficha + agenda. Tarefa com id deterministico
  // (hash do token, sem expor o token) p/ remarcar/cancelar na mesma.
  async function refletirNaFicha(db, doc, token, agoraIso) {
    const lead = await db.getDoc(`leads/${doc.leadId}`);
    if (!lead) return;
    const agendado = doc.status === 'agendado' && doc.escolhidoInicioIso;
    const data = agendado ? doc.escolhidoInicioIso.slice(0, 10) : '';
    const hora = agendado
      ? new Date(doc.escolhidoInicioIso).toLocaleTimeString('pt-BR', {
        timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit', hour12: false,
      }) : '';
    const historicoAcoes = [...(Array.isArray(lead.historicoAcoes) ? lead.historicoAcoes : []), {
      acao: agendado ? 'agendamento' : 'agendamento-cancelado',
      detalhe: agendado ? doc.escolhidoRotulo : 'Cliente cancelou pelo link',
      em: agoraIso, por: 'link-publico', porNome: 'Link de agendamento',
    }].slice(-100);
    const camposLead = {
      agendamento: {
        status: doc.status, inicioIso: doc.escolhidoInicioIso || '',
        rotulo: doc.escolhidoRotulo || '', atualizadoEm: agoraIso, via: 'link-publico',
      },
      historicoAcoes, updatedAt: agoraIso, updatedBy: 'link-publico',
    };
    if (agendado) { camposLead.dataRetorno = data; camposLead.followUpDate = data; }
    await db.patchDoc(`leads/${doc.leadId}`, camposLead);
    const tarefaId = 'agend-' + crypto.createHash('sha256').update(token).digest('hex').slice(0, 20);
    await db.patchDoc(`tarefas/${tarefaId}`, {
      titulo: `Agendamento com ${lead.nome || doc.primeiroNome || 'cliente'}`,
      searchTitulo: `agendamento ${String(lead.nome || '').toLowerCase()}`,
      tipo: 'Ligar', data: data || agoraIso.slice(0, 10), hora,
      urgencia: 'Alta',
      descricao: agendado
        ? `Cliente escolheu ${doc.escolhidoRotulo} pelo link de agendamento.`
        : 'Cliente cancelou o agendamento pelo link.',
      concluida: !agendado, status: agendado ? 'aberta' : 'cancelada',
      leadId: doc.leadId, leadNome: lead.nome || '',
      userId: doc.organizationId, organizationId: doc.organizationId,
      responsavelId: doc.responsavelId || lead.responsavelId || '',
      supervisorId: lead.supervisorId ?? null,
      agendamentoLink: true,
      updatedAt: agoraIso, updatedBy: 'link-publico',
      ...(doc.tarefaCriadaEm ? {} : { createdAt: agoraIso }),
    });
    doc.tarefaCriadaEm = doc.tarefaCriadaEm || agoraIso;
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
        if (corpoMuitoGrande(body, 16 * 1024)) {
          return sendJson(res, 413, { ok: false, error: 'payload_too_large', message: 'Dados enviados grandes demais.' });
        }
      }
      const db = createDb();
      if (!db) return sendJson(res, 503, { ok: false, error: 'indisponivel', message: 'Agendamento indisponível agora. Fale com o consultor pelo WhatsApp (11) 93415-2666.' });

      // ---------- publico: ler / escolher / cancelar ----------
      if (req.method === 'GET' && op === 'publico') {
        const token = url.searchParams.get('token') || '';
        if (limitar(res, req, 'leitura', tokenAgendamentoValido(token) ? token : '', agoraMs)) return;
        if (!tokenAgendamentoValido(token)) {
          return sendJson(res, 404, { ok: false, error: 'nao_encontrado', message: 'Link de agendamento não encontrado.' });
        }
        const doc = await db.getDoc(`${COLECAO}/${token}`);
        if (!doc) return sendJson(res, 404, { ok: false, error: 'nao_encontrado', message: 'Link de agendamento não encontrado.' });
        return sendJson(res, 200, resumoPublicoAgendamento(doc, agoraMs));
      }
      if (req.method === 'POST' && (op === 'escolher' || op === 'cancelar')) {
        const token = typeof body.token === 'string' ? body.token : '';
        if (limitar(res, req, 'escrita', tokenAgendamentoValido(token) ? token : '', agoraMs)) return;
        // Honeypot: campo invisivel que humano nao preenche.
        if (body.website) {
          logSeguranca({ evento: 'honeypot', endpoint: 'agendamento-publico', status: 400, motivo: op });
          return sendJson(res, 400, { ok: false, error: 'invalido', message: 'Não foi possível concluir. Tente de novo.' });
        }
        if (!tokenAgendamentoValido(token)) {
          return sendJson(res, 404, { ok: false, error: 'nao_encontrado', message: 'Link de agendamento não encontrado.' });
        }
        const doc = await db.getDoc(`${COLECAO}/${token}`);
        if (!doc) return sendJson(res, 404, { ok: false, error: 'nao_encontrado', message: 'Link de agendamento não encontrado.' });
        if (expirado(doc, agoraMs)) {
          return sendJson(res, 410, { ok: false, error: 'expirado', message: 'Este link expirou. Fale com o consultor Leonardo pelo WhatsApp (11) 93415-2666 para receber novos horários.' });
        }
        const historico = [...(Array.isArray(doc.historico) ? doc.historico : [])];
        if (op === 'cancelar') {
          if (doc.status !== 'agendado') {
            return sendJson(res, 200, resumoPublicoAgendamento(doc, agoraMs));
          }
          doc.status = 'cancelado';
          doc.canceladoEm = agoraIso;
          historico.push({ acao: 'cancelado', em: agoraIso, horario: doc.escolhidoRotulo || '' });
          doc.escolhidoId = ''; doc.escolhidoInicioIso = ''; doc.escolhidoRotulo = '';
        } else {
          const horario = (Array.isArray(doc.horarios) ? doc.horarios : [])
            .find(h => h && h.id === body.horarioId);
          if (!horario || new Date(horario.inicioIso).getTime() <= agoraMs) {
            return sendJson(res, 400, { ok: false, error: 'horario_invalido', message: 'Esse horário não está mais disponível. Escolha outro da lista.' });
          }
          const remarcou = doc.status === 'agendado' && doc.escolhidoId !== horario.id;
          doc.status = 'agendado';
          doc.escolhidoId = horario.id;
          doc.escolhidoInicioIso = horario.inicioIso;
          doc.escolhidoRotulo = horario.rotulo || rotuloHorario(horario.inicioIso);
          doc.agendadoEm = agoraIso;
          doc.canceladoEm = '';
          historico.push({ acao: remarcou ? 'remarcado' : 'agendado', em: agoraIso, horario: doc.escolhidoRotulo });
        }
        doc.historico = historico.slice(-MAX_HISTORICO);
        doc.atualizadoEm = agoraIso;
        await db.setDoc(`${COLECAO}/${token}`, doc);
        await refletirNaFicha(db, doc, token, agoraIso);
        if (doc.tarefaCriadaEm) await db.patchDoc(`${COLECAO}/${token}`, { tarefaCriadaEm: doc.tarefaCriadaEm });
        return sendJson(res, 200, resumoPublicoAgendamento(doc, agoraMs));
      }

      // ---------- membro ativo: criar / listar ----------
      if (req.method === 'POST' && op === 'criar') {
        const membro = await exigirMembro(req, db);
        const leadId = textoLimpo(body.leadId, 200);
        if (!leadId || /[/.]/.test(leadId)) {
          return sendJson(res, 400, { ok: false, error: 'lead_invalido', message: 'Escolha um lead da sua base para gerar o link.' });
        }
        const lead = await db.getDoc(`leads/${leadId}`);
        if (!lead || !podeAgendarLead({ uid: membro.uid, role: membro.role, ownerUid: membro.ownerUid, lead })) {
          return sendJson(res, 403, { ok: false, error: 'fora_do_escopo', message: 'Esse lead não está no seu escopo.' });
        }
        const validacao = validarHorarios(body.horarios, agoraMs);
        if (validacao.erro) return sendJson(res, 400, { ok: false, error: 'horarios_invalidos', message: validacao.erro });
        const ultimo = validacao.horarios[validacao.horarios.length - 1];
        const token = novoToken();
        const doc = {
          organizationId: membro.ownerUid, userId: membro.ownerUid,
          leadId, primeiroNome: primeiroNome(lead.nome),
          responsavelId: lead.responsavelId || lead.vendedorId || membro.uid,
          responsavelNome: textoLimpo(membro.profile?.nome || membro.email || 'Leonardo Aguiar', 80),
          criadoPor: membro.uid, criadoEm: agoraIso, atualizadoEm: agoraIso,
          expiraEm: new Date(new Date(ultimo.inicioIso).getTime() + 86400000).toISOString(),
          horarios: validacao.horarios, status: 'aberto',
          escolhidoId: '', escolhidoInicioIso: '', escolhidoRotulo: '',
          agendadoEm: '', canceladoEm: '', tarefaCriadaEm: '',
          historico: [{ acao: 'criado', em: agoraIso, horario: '' }],
        };
        const criou = await db.createDocIfAbsent(`${COLECAO}/${token}`, doc);
        if (!criou) return sendJson(res, 500, { ok: false, error: 'falha_criar', message: 'Não consegui gerar o link. Tente de novo.' });
        return sendJson(res, 201, { ok: true, agendamento: resumoMembroAgendamento(token, doc, origem(req)) });
      }
      if (req.method === 'GET' && op === 'listar') {
        const membro = await exigirMembro(req, db);
        const rows = await db.query(COLECAO, {
          where: { field: 'organizationId', op: 'EQUAL', value: membro.ownerUid },
          limit: 300,
        });
        const itens = rows
          .filter(r => membro.role === 'gerente'
            || r.data.criadoPor === membro.uid
            || r.data.responsavelId === membro.uid)
          .sort((a, b) => String(b.data.criadoEm || '').localeCompare(String(a.data.criadoEm || '')))
          .slice(0, 100)
          .map(r => resumoMembroAgendamento(r.id, r.data, origem(req)));
        return sendJson(res, 200, { ok: true, agendamentos: itens });
      }
      return sendJson(res, 404, { ok: false, error: 'rota_invalida', message: 'Operação não encontrada.' });
    } catch (erro) {
      const status = erro.statusCode || 500;
      if (status >= 500) console.error('agendamento:', erro.message || erro);
      return sendJson(res, status, {
        ok: false, error: status === 401 ? 'unauthorized' : 'erro',
        message: status < 500 ? erro.message : 'Não foi possível concluir agora. Tente de novo em instantes.',
      });
    }
  };
}

export {
  createAgendamentoHandler, gerarTokenAgendamento, tokenAgendamentoValido,
  validarHorarios, resumoPublicoAgendamento, podeAgendarLead, rotuloHorario,
  primeiroNome, MAX_HORARIOS,
};
