// Integração Painel Multi-sessão -> CRM (18/12/2026).
// O painel envia eventos da conversa (mensagem nova, etiqueta/status,
// histórico, follow-up vencido) para POST /api/meta-alerts?action=painel-sync
// (rewrite /api/painel-sync), autenticado pelo header x-painel-secret
// comparado em tempo constante com PAINEL_SYNC_SECRET (lib/server-secret.js,
// fail-closed sem a variável). Sem nova função Vercel: limite de 12 do Hobby.
//
// Aqui fica só a lógica pura (validação, mapeamento etiqueta->status,
// campanha, montagem do upsert do lead); o handler em api/meta-alerts.js
// faz a leitura/escrita no Firestore REST. Nada de segredo nem preview
// completo em log: preview é truncado em 280 caracteres e só vai para o
// campo historico do lead (dado do próprio Leonardo, CRM só dele).
// Nenhum envio automático a cliente acontece aqui.

import { carimbosTransicao } from './origem.js';

const TIPOS_EVENTO = ['message_new', 'label_status', 'history', 'followup_due'];
const STATUS_LEAD = ['Em Atendimento', 'Em Negociação', 'Perfil Inválido', 'Convertido'];
const CAMPANHAS = ['SM1', 'OF1', 'LEAD1', 'SITE1'];
const PREVIEW_MAX = 280;
const FOLLOWUP_MS = 2.5 * 60 * 60 * 1000; // 2h30, ritmo de follow-up do Leonardo

const semAcento = v => String(v == null ? '' : v)
  .normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
const digitos = v => String(v == null ? '' : v).replace(/\D/g, '');
const truncar = (v, max) => String(v == null ? '' : v).trim().slice(0, max);

// Telefone BR -> dígitos com DDI 55, ou '' se inválido. Aceita
// (11) 9xxxx-xxxx, 11 9xxxx-xxxx e +55 11 9xxxx-xxxx (fixo com DDD também).
function normalizarTelefoneBR(valor) {
  let d = digitos(valor);
  if (d.length === 10 || d.length === 11) d = '55' + d;
  if (!/^55\d{10,11}$/.test(d)) return '';
  const ddd = Number(d.slice(2, 4));
  if (ddd < 11 || ddd > 99) return '';
  const assinante = d.slice(4);
  if (assinante.length === 9 && assinante[0] !== '9') return '';
  if (assinante.length === 8 && !/^[2-9]/.test(assinante)) return '';
  if (/^(\d)\1+$/.test(assinante)) return '';
  return d;
}

// Etiqueta do WhatsApp / status informado -> status canônico do lead.
// Terminal ganha de etapa aberta quando há mais de uma etiqueta.
function mapearStatus(etiquetas, statusInformado) {
  const textos = [statusInformado, ...(Array.isArray(etiquetas) ? etiquetas : [])]
    .map(semAcento).filter(Boolean);
  const tem = (...termos) => textos.some(t => termos.some(termo => t === termo || t.includes(termo)));
  if (tem('convertido', 'vendido', 'implantado', 'fechado')) return 'Convertido';
  if (tem('perfil invalido', 'sem interesse', 'perdido', 'desistiu')) return 'Perfil Inválido';
  if (tem('em negociacao', 'negociacao', 'proposta enviada')) return 'Em Negociação';
  if (tem('em atendimento', 'atendimento', 'em contato')) return 'Em Atendimento';
  return '';
}

// Campanha do código (SM1/OF1/LEAD1/SITE1) em campo próprio, etiquetas ou
// observações. Sem código visível, '' — nunca inventar origem.
function extrairCampanha(...fontes) {
  for (const fonte of fontes) {
    const textos = Array.isArray(fonte) ? fonte : [fonte];
    for (const texto of textos) {
      const achado = String(texto == null ? '' : texto).toUpperCase()
        .match(new RegExp(`\\b(${CAMPANHAS.join('|')})\\b`));
      if (achado) return achado[1];
    }
  }
  return '';
}

function parseTs(valor, agora) {
  let ms = NaN;
  if (typeof valor === 'number' && Number.isFinite(valor)) ms = valor < 1e12 ? valor * 1000 : valor;
  else if (typeof valor === 'string' && valor.trim()) ms = Date.parse(valor);
  if (!Number.isFinite(ms)) return agora;
  // Relógio do painel adiantado não joga o lead para o futuro.
  if (ms > agora.getTime() + 5 * 60 * 1000) return agora;
  return new Date(ms);
}

// Valida e normaliza o evento. Retorna { ok:true, evento } ou
// { ok:false, error } sem ecoar o corpo recebido.
function validarEvento(body, agora = new Date()) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, error: 'invalid_event' };
  }
  const type = truncar(body.type, 40);
  if (!TIPOS_EVENTO.includes(type)) return { ok: false, error: 'invalid_type' };
  const phone = normalizarTelefoneBR(body.phone);
  if (!phone) return { ok: false, error: 'invalid_phone' };
  const sessionPhone = body.sessionPhone ? normalizarTelefoneBR(body.sessionPhone) : '';
  if (body.sessionPhone && !sessionPhone) return { ok: false, error: 'invalid_session_phone' };
  const labels = (Array.isArray(body.labels) ? body.labels : [])
    .slice(0, 20).map(l => truncar(l, 60)).filter(Boolean);
  const campaign = extrairCampanha(body.campaign, labels);
  const status = mapearStatus(labels, body.status);
  return {
    ok: true,
    evento: {
      type,
      phone,
      name: truncar(body.name, 120),
      sessionPhone,
      sessionLabel: truncar(body.sessionLabel, 60),
      labels,
      campaign,
      status,
      lastMessagePreview: truncar(body.lastMessagePreview, PREVIEW_MAX),
      objection: truncar(body.objection, PREVIEW_MAX),
      proposalSent: body.proposalSent === true,
      ts: parseTs(body.ts, agora),
    },
  };
}

function entradaHistorico(evento) {
  const partes = [];
  if (evento.type === 'message_new') partes.push('Mensagem nova no WhatsApp');
  if (evento.type === 'label_status') partes.push('Etiqueta/status atualizado no WhatsApp');
  if (evento.type === 'followup_due') partes.push('Follow-up vencido (sem resposta)');
  if (evento.proposalSent) partes.push('Proposta enviada');
  if (evento.objection) partes.push(`Objeção: ${evento.objection}`);
  if (evento.lastMessagePreview) partes.push(`Última mensagem: ${evento.lastMessagePreview}`);
  if (evento.status) partes.push(`Status: ${evento.status}`);
  if (evento.campaign) partes.push(`Campanha ${evento.campaign}`);
  return {
    em: evento.ts.toISOString(),
    tipo: `painel:${evento.type}`,
    texto: partes.join(' · ').slice(0, 600),
    sessao: evento.sessionLabel || evento.sessionPhone || '',
  };
}

// Monta os campos do upsert. existente=null cria lead novo (origem
// Tráfego Pago/campanha da etiqueta); existente atualiza sem apagar o que
// já está na ficha (nome/status/campanha só entram quando o evento traz).
function montarUpsertLead(existente, evento, ownerUid, agora = new Date()) {
  const tsIso = evento.ts.toISOString();
  const entrada = entradaHistorico(evento);
  const historicoAnterior = existente && Array.isArray(existente.historico) ? existente.historico : [];
  const historico = [...historicoAnterior, entrada].slice(-100);
  const status = evento.status || (existente && existente.status) || 'Em Atendimento';
  // Follow-up vencido: devido agora. Mensagem nova em negociação: devido
  // em 2h30 se ninguém responder/atualizar até lá (fila do dashboard).
  let followupDue = existente && existente.followupDue ? existente.followupDue : '';
  if (evento.type === 'followup_due') followupDue = tsIso;
  else if (evento.type === 'message_new' && status === 'Em Negociação') {
    followupDue = new Date(evento.ts.getTime() + FOLLOWUP_MS).toISOString();
  } else if (evento.type === 'label_status' && status !== 'Em Negociação') {
    followupDue = '';
  }

  const campos = {
    historico,
    status,
    ultimaInteracaoEm: tsIso,
    updatedAt: agora.toISOString(),
    followupDue,
  };
  if (evento.name && (!existente || !String(existente.nome || '').trim()
    || /^sem nome$/i.test(semAcento(existente.nome)))) campos.nome = evento.name;
  if (evento.sessionPhone) campos.ultimoWhatsAppAtendimento = evento.sessionPhone;
  if (evento.sessionLabel) campos.ultimoWhatsAppAtendimentoNome = evento.sessionLabel;
  if (evento.lastMessagePreview) campos.ultimaMensagemPreview = evento.lastMessagePreview;
  if (evento.campaign && !(existente && existente.codigo)) campos.codigo = evento.campaign;
  if (evento.status && (!existente || existente.status !== evento.status)) {
    const anterior = existente && Array.isArray(existente.historicoStatus) ? existente.historicoStatus : [];
    campos.historicoStatus = [...anterior, {
      de: (existente && existente.status) || null, para: evento.status,
      em: tsIso, por: 'painel-multisessao', motivo: '',
    }].slice(-50);
  }
  // Carimbos de etapa na transição (uma vez só): proposta enviada
  // explícita do painel ou entrada em negociação/venda pelo status.
  Object.assign(campos, carimbosTransicao(existente || {},
    { ...(existente || {}), status }, tsIso,
    { propostaEnviada: evento.proposalSent === true }));

  if (existente) return { criar: false, campos };

  const obs = evento.campaign
    ? `Lead do WhatsApp (Painel Multi-sessão). Campanha ${evento.campaign} pela etiqueta/código.`
    : 'Lead do WhatsApp (Painel Multi-sessão).';
  return {
    criar: true,
    campos: {
      ...campos,
      nome: evento.name || 'Sem nome',
      searchNome: semAcento(evento.name),
      telefone: `+${evento.phone}`,
      telefoneNormalizado: `+${evento.phone}`,
      searchTelefone: evento.phone,
      email: '', searchEmail: '', cpf: '', searchCpf: '',
      cidade: '', uf: '',
      origem: 'Tráfego Pago',
      fonte: evento.campaign ? `Tráfego Pago · ${evento.campaign}` : 'Tráfego Pago',
      fonteVenda: 'Tráfego Pago',
      codigo: evento.campaign || '',
      obs,
      abertura: tsIso,
      ultimoContato: tsIso,
      dataRetorno: '',
      historicoStatus: campos.historicoStatus || [{
        de: null, para: status, em: tsIso, por: 'painel-multisessao', motivo: '',
      }],
      userId: ownerUid,
      organizationId: ownerUid,
      responsavelId: ownerUid,
      vendedorId: ownerUid,
      createdBy: 'painel-multisessao',
    },
  };
}

// Acha o lead do dono pelo telefone, aceitando os formatos já gravados
// (+55..., só dígitos, com/sem DDI). rows: [{ id, data }] do Firestore REST.
function acharLeadPorTelefone(rows, phone) {
  const alvo = normalizarTelefoneBR(phone);
  if (!alvo) return null;
  for (const row of rows || []) {
    const data = (row && row.data) || {};
    const candidatos = [data.telefoneNormalizado, data.searchTelefone, data.telefone];
    if (candidatos.some(c => normalizarTelefoneBR(c) === alvo)) return row;
  }
  return null;
}

// Origem comprovada de trafego pago: codigo de campanha (SM1/OF1/
// LEAD1/SITE1) ou etiqueta "Cliente Trafego pago". Sem isso, mensagem
// nova NAO cria lead automaticamente (regra do Leonardo: CRM so
// trafego pago; vendas-form/outra origem fica fora) — vira sugestao de
// cadastro manual no painel. Lead existente sempre atualiza.
function origemComprovada(evento) {
  if (!evento) return false;
  if (evento.campaign && CAMPANHAS.includes(evento.campaign)) return true;
  return (evento.labels || []).some(l => semAcento(l).includes('trafego pago'));
}

export {
  TIPOS_EVENTO, STATUS_LEAD, CAMPANHAS, PREVIEW_MAX, FOLLOWUP_MS,
  normalizarTelefoneBR, mapearStatus, extrairCampanha, validarEvento,
  montarUpsertLead, acharLeadPorTelefone, entradaHistorico, origemComprovada,
};
