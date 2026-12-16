// Alertas Meta -> WhatsApp (somente leitura): dedupe diário persistido e
// mensagem curta pronta em português. A avaliação em si reutiliza
// evaluateMetaAlerts de lib/meta-ads.js (mesma lógica da aba Campanhas Meta).

// Dia civil em America/Fortaleza (fuso do Leonardo), YYYY-MM-DD.
function diaFortaleza(date = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Fortaleza', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(date);
}

// Identidade do alerta para dedupe: tipo + conta + campanha.
function alertKey(alert) {
  return [
    alert.type || '',
    alert.accountSlot ?? alert.accountId ?? '',
    String(alert.campaignName || '').trim().toLowerCase(),
  ].join('|');
}

// estado: { sent: { [key]: 'YYYY-MM-DD' } } persistido em
// site_meta/meta_alerts_whatsapp. Mesmo alerta+conta+campanha não repete
// no mesmo dia; entradas com mais de 7 dias são podadas.
function filterNewAlerts(alerts, estado, hoje) {
  const sent = { ...(estado?.sent || {}) };
  const limite = new Date(`${hoje}T12:00:00Z`);
  limite.setUTCDate(limite.getUTCDate() - 7);
  const limiteDia = limite.toISOString().slice(0, 10);
  for (const [key, dia] of Object.entries(sent)) {
    if (String(dia) < limiteDia) delete sent[key];
  }
  const novos = [];
  const repetidos = [];
  for (const alert of alerts || []) {
    const key = alertKey(alert);
    if (sent[key] === hoje) { repetidos.push(alert); continue; }
    sent[key] = hoje;
    novos.push(alert);
  }
  return { novos, repetidos, estado: { sent, updatedAt: new Date().toISOString() } };
}

const SEVERIDADE_ROTULO = { alta: '🔴', media: '🟠', info: '🔵' };

// Mensagem curta pronta para o WhatsApp. Sem alerta novo -> null (o agente
// agendado simplesmente não envia nada).
function whatsappAlertsMessage(novos, { days = 7, periodo = null, since = null, until = null } = {}) {
  if (!novos?.length) return null;
  const rotuloPeriodo = periodo === 'mes' ? 'mês atual' : periodo === 'intervalo' && since && until ? `${since} a ${until}` : days === 1 ? 'últimas 24h' : `últimos ${days} dias`;
  const linhas = novos.map(a =>
    `${SEVERIDADE_ROTULO[a.severity] || '•'} ${a.title}\n${a.detail}`);
  return `⚠️ Alertas Campanhas Meta (${rotuloPeriodo})\n\n${linhas.join('\n\n')}\n\nDetalhes e limiares na aba Campanhas Meta do CRM.`;
}

export { alertKey, diaFortaleza, filterNewAlerts, whatsappAlertsMessage };

// ---------- resumo diário Meta -> WhatsApp ----------
// Preparado para o agendamento das 9h (America/Fortaleza): resume o dia
// anterior já fechado. O endpoint só entrega a mensagem pronta; envio
// continua dependendo de segredo + agendamento ativados pelo Leonardo.
function diaAnteriorFortaleza(date = new Date()) {
  const hoje = diaFortaleza(date);
  const d = new Date(`${hoje}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}
function deslocarDia(dia, delta) {
  const d = new Date(`${dia}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().slice(0, 10);
}
const brlResumo = v => v === null || v === undefined
  ? '—' : `R$ ${Number(v).toFixed(2).replace('.', ',')}`;
function dataBr(dia) {
  const [ano, mes, diaMes] = String(dia || '').split('-');
  return diaMes ? `${diaMes}/${mes}/${ano}` : String(dia || '');
}

// summary: {date, totals, bestCampaign, alerts, budgetSuggestions,
//           goal, goalStatus, crm:{leads,proposals,sales}|null}
function whatsappDailySummaryMessage(summary) {
  if (!summary) return null;
  const t = summary.totals || {};
  const linhas = [
    `📊 Resumo Meta de ontem (${dataBr(summary.date)})`,
    '',
    `Gasto: ${brlResumo(t.spend)}`,
    `Conversas: ${t.conversations || 0} · custo/conversa: ${brlResumo(t.costPerConversation)}` +
      (summary.goal ? ` (meta ${brlResumo(summary.goal)}${summary.goalStatus ? ` — ${summary.goalStatus}` : ''})` : ''),
    `Cliques: ${t.clicks || 0} · CTR: ${t.ctr === null || t.ctr === undefined ? '—' : `${t.ctr.toFixed(2).replace('.', ',')}%`}`,
  ];
  if (summary.bestCampaign) {
    const b = summary.bestCampaign;
    linhas.push(`Melhor campanha: ${b.campaignName} — ${b.conversations} conversa(s) a ${brlResumo(b.costPerConversation)}/conversa`);
  } else {
    linhas.push('Melhor campanha: nenhuma conversa ontem.');
  }
  if (summary.crm) {
    linhas.push(`CRM (leads do site abertos ontem): ${summary.crm.leads} lead(s), ${summary.crm.proposals} em proposta, ${summary.crm.sales} implantado(s) pelo status atual.`);
  }
  const alertas = summary.alerts || [];
  linhas.push(alertas.length
    ? `Alertas: ${alertas.length} — ${alertas[0].title}`
    : 'Alertas: nenhum.');
  const sugestao = (summary.budgetSuggestions || [])[0];
  if (sugestao) linhas.push(`Sugestão de verba: ${sugestao.title}. Só sugestão; nada foi alterado na Meta.`);
  linhas.push('', 'Detalhes na aba Site Hapvida → Campanhas Meta do CRM.');
  return linhas.join('\n');
}

export { diaAnteriorFortaleza, deslocarDia, whatsappDailySummaryMessage };
