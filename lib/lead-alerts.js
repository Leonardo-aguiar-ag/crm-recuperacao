// Alertas de lead novo para o agente entregar no WhatsApp do Leonardo.
// Payload minimo: nome, origem/codigo, cidade/UF e horario. NUNCA CPF,
// e-mail ou telefone no alerta. Dedupe por id do lead + marca d'agua.
const clean = (v, max = 120) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

function leadTime(lead) {
  const raw = lead?.abertura || lead?.createdAt || lead?.updatedAt || '';
  const t = Date.parse(raw);
  return Number.isFinite(t) ? t : 0;
}

function selectNewLeadAlerts(rows, state, now = new Date()) {
  const seen = new Set(Array.isArray(state?.seenIds) ? state.seenIds : []);
  const watermark = Number(state?.watermarkMs || 0);
  const fresh = (Array.isArray(rows) ? rows : [])
    .map((r) => ({ id: String(r.id || ''), data: r.data || {} }))
    .filter((r) => r.id && !seen.has(r.id) && leadTime(r.data) > watermark)
    .sort((a, b) => leadTime(a.data) - leadTime(b.data));
  // Primeira execucao (sem estado): nao despeja historico; so marca a
  // posicao atual e alerta do proximo lead em diante.
  const firstRun = !state || !watermark;
  const alerts = firstRun ? [] : fresh.map(({ id, data }) => ({
    id,
    nome: clean(data.nome, 80) || 'Lead sem nome',
    origem: clean(data.codigoAnuncio || data.quiz?.codigo || data.fonteVenda || data.fonte || data.origin, 60),
    cidade: [clean(data.cidade, 60), clean(data.uf, 2)].filter(Boolean).join('/'),
    progresso: clean(data.quiz?.progresso, 30),
    horario: new Date(leadTime(data)).toISOString(),
  }));
  const maxTime = Math.max(watermark, ...fresh.map((r) => leadTime(r.data)), firstRun ? now.getTime() : 0);
  const nextSeen = [...seen, ...fresh.map((r) => r.id)].slice(-500);
  return {
    alerts,
    firstRun,
    state: { seenIds: nextSeen, watermarkMs: maxTime, updatedAt: now.toISOString() },
  };
}

function leadAlertsMessage(alerts) {
  if (!alerts?.length) return null;
  const lines = alerts.map((a) => {
    const hora = new Date(a.horario).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Fortaleza' });
    const partes = [a.nome, a.cidade, a.origem, a.progresso === 'parcial' ? 'parcial' : ''].filter(Boolean).join(' · ');
    return `• ${partes} (${hora})`;
  });
  return `🔔 Lead novo no CRM (${alerts.length})\n\n${lines.join('\n')}`;
}

export { selectNewLeadAlerts, leadAlertsMessage };
