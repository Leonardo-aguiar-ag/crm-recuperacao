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
function whatsappAlertsMessage(novos, { days = 7 } = {}) {
  if (!novos?.length) return null;
  const periodo = days === 1 ? 'últimas 24h' : `últimos ${days} dias`;
  const linhas = novos.map(a =>
    `${SEVERIDADE_ROTULO[a.severity] || '•'} ${a.title}\n${a.detail}`);
  return `⚠️ Alertas Campanhas Meta (${periodo})\n\n${linhas.join('\n\n')}\n\nDetalhes e limiares na aba Campanhas Meta do CRM.`;
}

export { alertKey, diaFortaleza, filterNewAlerts, whatsappAlertsMessage };
