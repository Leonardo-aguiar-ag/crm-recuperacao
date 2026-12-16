// Operações do painel Meta (somente leitura): meta de custo/conversa,
// sugestão de verba, qualidade dos leads do site e tempo até o primeiro
// registro de atendimento no CRM. Lógica pura, sem I/O e sem escrita na Meta.
import { META_CODES, leadOpeningIso, isSiteLead } from './meta-ads.js';
import { leadMatchesSite } from './site-config.js';

const brl = v => `R$ ${Number(v || 0).toFixed(2).replace('.', ',')}`;
const pct = (n, d) => d > 0 ? n / d * 100 : null;
const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

function costGoalStatus(costPerConversation, goal, conversations = null) {
  const meta = Number(goal);
  if (!Number.isFinite(meta) || meta <= 0) return { status: 'sem-meta', label: 'sem meta', goal: null };
  if (conversations === 0 || costPerConversation === null || costPerConversation === undefined) {
    return { status: 'sem-conversa', label: 'sem conversa', goal: meta };
  }
  const custo = Number(costPerConversation);
  if (!Number.isFinite(custo)) return { status: 'sem-conversa', label: 'sem conversa', goal: meta };
  return custo <= meta
    ? { status: 'dentro', label: 'dentro da meta', goal: meta, diff: custo - meta }
    : { status: 'acima', label: 'acima da meta', goal: meta, diff: custo - meta };
}

// Sugestão (nunca execução) de mover verba da pior entrega para a melhor.
// Prioriza códigos (SM1/CALC1...); sem código, usa campanhas. O valor é
// uma referência proporcional ao gasto médio diário do período, limitada
// a R$ 10/dia e a 30% do gasto diário da origem.
function budgetSuggestions({ codes = [], campaigns = [], thresholds = {}, days = null } = {}) {
  const goal = Number(thresholds.costPerConversationMax) || 0;
  const noConvThreshold = Number(thresholds.campaignSpendNoConversation) || 20;
  const usarCodigos = codes.some(c => c.code && c.spend > 0);
  const itens = (usarCodigos ? codes.filter(c => c.code) : campaigns).map(item => ({
    label: usarCodigos ? item.code : item.campaignName,
    code: item.code || null,
    campaignName: item.campaignName || null,
    accountSlot: item.accountSlot || null,
    spend: Number(item.spend) || 0,
    clicks: Number(item.clicks) || 0,
    conversations: Number(item.conversations) || 0,
    costPerConversation: item.costPerConversation ?? null,
  })).filter(i => i.spend > 0);
  if (itens.length < 2) return [];

  const candidatasDestino = itens
    .filter(i => i.conversations > 0 && i.costPerConversation !== null)
    .sort((a, b) => a.costPerConversation - b.costPerConversation || b.conversations - a.conversations);
  const destino = candidatasDestino[0];
  if (!destino) return [];

  const candidatasOrigem = itens.filter(i => i.label !== destino.label && (
    (!i.conversations && i.spend >= noConvThreshold) ||
    (goal > 0 && i.costPerConversation > goal * 1.5)
  )).sort((a, b) => {
    const peso = i => !i.conversations ? i.spend * 2 : i.spend;
    return peso(b) - peso(a);
  });
  const origem = candidatasOrigem[0];
  if (!origem) {
    if (goal > 0 && destino.costPerConversation <= goal) {
      return [{
        type: 'manter', severity: 'info', from: null, to: destino,
        title: `Manter o foco em ${destino.label}`,
        detail: `${destino.label} está a ${brl(destino.costPerConversation)}/conversa, dentro da meta de ${brl(goal)}, e nenhuma outra entrega passou do critério de corte.`,
        suggestion: 'Só sugestão: não alterei nada na Meta. Se for escalar, faça aos poucos no Gerenciador de Anúncios e acompanhe o custo por conversa.',
        amountPerDay: null,
      }];
    }
    return [];
  }

  const dias = Number(days) > 0 ? Number(days) : null;
  const gastoDiarioOrigem = dias ? origem.spend / dias : null;
  const amountPerDay = gastoDiarioOrigem
    ? Math.max(1, Math.min(10, Math.round(gastoDiarioOrigem * 0.3 * 100) / 100))
    : null;
  const motivoOrigem = origem.conversations
    ? `${brl(origem.costPerConversation)}/conversa, acima da meta de ${brl(goal)}`
    : `${brl(origem.spend)} gastos, ${origem.clicks} clique(s) e nenhuma conversa`;
  return [{
    type: 'mover-verba', severity: origem.conversations ? 'media' : 'alta',
    from: origem, to: destino, amountPerDay,
    title: amountPerDay
      ? `Sugestão: mover cerca de ${brl(amountPerDay)}/dia de ${origem.label} para ${destino.label}`
      : `Sugestão: reduzir ${origem.label} e concentrar em ${destino.label}`,
    detail: `${origem.label}: ${motivoOrigem}. ${destino.label}: ${brl(destino.costPerConversation)}/conversa em ${destino.conversations} conversa(s).`,
    suggestion: 'Só sugestão, sem escrita na Meta: você decide e altera manualmente no Gerenciador de Anúncios. Reavalie após 2–3 dias para não tirar conclusão de amostra pequena.',
  }];
}

const PROPOSAL_STATUSES = new Set([
  'em negociacao', 'proposta enviada', 'em analise', 'documentacao pendente',
  'negociacao', 'proposta', 'aguardando pagamento', 'processado',
]);
const SALE_STATUSES = new Set(['convertido', 'implantado', 'vendido']);
const LOST_STATUSES = new Set(['perdido', 'desistiu', 'sem retorno', 'sumiu', 'perfil invalido']);

function statusHistory(lead) {
  return Array.isArray(lead?.historicoStatus) ? lead.historicoStatus : [];
}
function reachedStatus(lead, set) {
  if (set.has(norm(lead?.status))) return true;
  return statusHistory(lead).some(h => set.has(norm(h?.para)));
}
function leadCode(lead) {
  const code = String(lead?.codigoAnuncio || '').trim().toUpperCase();
  return [...META_CODES, 'SITE1'].includes(code) ? code : 'organico';
}
function inRange(lead, { since, until, resetAt }) {
  const abertura = leadOpeningIso(lead);
  const dia = abertura.slice(0, 10);
  if (!dia || (since && dia < since) || (until && dia > until)) return false;
  if (resetAt && abertura <= resetAt) return false;
  return true;
}
function firstAttendanceIso(lead) {
  const abertura = leadOpeningIso(lead);
  const aberturaMs = Date.parse(abertura);
  if (!Number.isFinite(aberturaMs)) return null;
  const candidatos = [];
  for (const h of statusHistory(lead)) {
    const para = norm(h?.para);
    const em = h?.em || h?.data || h?.createdAt;
    const ms = Date.parse(em || '');
    // A criação pelo site grava de:null -> Novo; isso não é atendimento.
    if (Number.isFinite(ms) && ms > aberturaMs && para && para !== 'novo') candidatos.push(ms);
  }
  for (const interacao of Array.isArray(lead?.interacoes) ? lead.interacoes : []) {
    const ms = Date.parse(interacao?.criadoEm || interacao?.data || interacao?.createdAt || '');
    if (Number.isFinite(ms) && ms > aberturaMs) candidatos.push(ms);
  }
  const ultimoContatoMs = Date.parse(lead?.ultimoContato || '');
  if (Number.isFinite(ultimoContatoMs) && ultimoContatoMs > aberturaMs + 60000) {
    candidatos.push(ultimoContatoMs);
  }
  return candidatos.length ? new Date(Math.min(...candidatos)).toISOString() : null;
}

// Qualidade por código usando só leads do site já lidos para o funil.
// Triagem = saiu de Novo / teve primeiro registro de atendimento.
// Proposta/implantado são cumulativos pelo status atual + histórico.
// Sumiu/perdido = status final de perda; não inferimos silêncio como perda.
function leadQualityByCode(leads, { since, until, resetAt = null, site = 'todos' } = {}) {
  // Qualidade fica na aba Campanhas Meta: só códigos Meta. SITE1
  // (menu) e orgânico são site, não entram nesta tabela.
  const ordem = (site === 'simule1min' ? ['LEAD1']
    : site === 'principal' ? META_CODES.filter(code => code !== 'LEAD1')
    : [...META_CODES]);
  const porCodigo = new Map(ordem.map(code => [code, {
    code, leads: 0, triagem: 0, proposta: 0, implantado: 0,
    sumiuPerdido: 0, aguardandoTriagem: 0,
  }]));
  for (const lead of leads || []) {
    if (!isSiteLead(lead) || !leadMatchesSite(lead, site) || !inRange(lead, { since, until, resetAt })) continue;
    const item = porCodigo.get(leadCode(lead));
    if (!item) continue;
    item.leads++;
    const implantado = reachedStatus(lead, SALE_STATUSES);
    const proposta = implantado || reachedStatus(lead, PROPOSAL_STATUSES);
    const triagem = proposta || implantado || Boolean(firstAttendanceIso(lead)) ||
      (norm(lead.status) && norm(lead.status) !== 'novo');
    if (triagem) item.triagem++; else item.aguardandoTriagem++;
    if (proposta) item.proposta++;
    if (implantado) item.implantado++;
    if (reachedStatus(lead, LOST_STATUSES)) item.sumiuPerdido++;
  }
  return [...porCodigo.values()].map(item => ({
    ...item,
    rates: {
      triagem: pct(item.triagem, item.leads),
      proposta: pct(item.proposta, item.leads),
      implantado: pct(item.implantado, item.leads),
      sumiuPerdido: pct(item.sumiuPerdido, item.leads),
    },
  }));
}

function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

// Tempo abertura -> primeiro registro de atendimento no CRM. Não é o
// horário real da primeira mensagem no WhatsApp (sem integração de leitura
// das conversas): é uma aproximação honesta a partir de status/interações.
function firstResponseStats(leads, { since, until, resetAt = null, site = 'todos' } = {}) {
  const minutos = [];
  let total = 0;
  const porCodigoMap = new Map();
  for (const lead of leads || []) {
    if (!isSiteLead(lead) || !leadMatchesSite(lead, site) || !inRange(lead, { since, until, resetAt })) continue;
    total++;
    const code = leadCode(lead);
    const item = porCodigoMap.get(code) || { code, leads: 0, measured: 0, minutes: [] };
    item.leads++;
    const aberturaMs = Date.parse(leadOpeningIso(lead));
    const respostaMs = Date.parse(firstAttendanceIso(lead) || '');
    if (Number.isFinite(aberturaMs) && Number.isFinite(respostaMs) && respostaMs >= aberturaMs) {
      const min = (respostaMs - aberturaMs) / 60000;
      minutos.push(min);
      item.measured++;
      item.minutes.push(min);
    }
    porCodigoMap.set(code, item);
  }
  const resumo = values => ({
    measured: values.length,
    medianMinutes: median(values),
    averageMinutes: values.length ? values.reduce((a, b) => a + b, 0) / values.length : null,
    within5MinutesPct: pct(values.filter(v => v <= 5).length, values.length),
    within30MinutesPct: pct(values.filter(v => v <= 30).length, values.length),
  });
  return {
    total,
    ...resumo(minutos),
    withoutRecord: total - minutos.length,
    byCode: [...porCodigoMap.values()]
      .sort((a, b) => b.leads - a.leads)
      .map(({ minutes, ...item }) => ({ ...item, ...resumo(minutes) })),
    limitation: 'Primeiro registro de atendimento no CRM (mudança de status, interação ou último contato), não o horário real da primeira mensagem no WhatsApp.',
  };
}

export {
  costGoalStatus, budgetSuggestions, leadQualityByCode,
  firstAttendanceIso, firstResponseStats,
};
