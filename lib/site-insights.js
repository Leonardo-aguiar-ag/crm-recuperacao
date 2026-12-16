// Insights do painel Site Hapvida (opções 5-8, 16/12/2026): lógica pura.
// Só usa eventos anônimos já coletados com consentimento (site_events_raw)
// e agregados Meta/CRM existentes. Cidade é opcional e sem PII: só entra
// quando o visitante informa cidade/UF na simulação/formulário e aceita
// cookies; histórico anterior não tem cidade e aparece como sem dados.
import { applyMetricsReset, eventMatchesSite } from './site-config.js';

const FUNNEL = ['pageview', 'simulation', 'whatsapp_click'];
const inWindow = (d, fromTs, toTs) => d && d.ts >= fromTs && d.ts <= toTs;
const cityLabel = d => {
  const city = String(d?.city || '').trim();
  const uf = String(d?.uf || '').trim().toUpperCase();
  return city ? (uf ? `${city}/${uf}` : city) : null;
};

function aggregateCities(docs, { fromTs, toTs, resetAt = null, code = 'todos', site = 'todos' } = {}) {
  const rows = new Map();
  let withoutCity = 0;
  for (const d of applyMetricsReset(docs, resetAt)) {
    if (!inWindow(d, fromTs, toTs) || !FUNNEL.includes(d.type)) continue;
    if ((code !== 'todos' && d.code !== code) || !eventMatchesSite(d, site)) continue;
    const label = cityLabel(d);
    if (!label) { withoutCity++; continue; }
    const row = rows.get(label) || { city: label, pageview: 0, simulation: 0, whatsapp_click: 0, leads: 0 };
    row[d.type]++;
    rows.set(label, row);
  }
  return {
    rows: [...rows.values()].sort((a, b) =>
      (b.whatsapp_click + b.simulation + b.pageview) - (a.whatsapp_click + a.simulation + a.pageview)
      || a.city.localeCompare(b.city)).slice(0, 20),
    withoutCity,
    hasCityData: rows.size > 0,
  };
}

// Hora em America/Fortaleza (UTC-3, sem horário de verão desde 2019).
function fortalezaHour(ts) {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return null;
  return (d.getUTCHours() + 21) % 24;
}

function aggregateHours(docs, { fromTs, toTs, resetAt = null, code = 'todos', site = 'todos' } = {}) {
  const rows = Array.from({ length: 24 }, (_, hour) => ({
    hour, label: `${String(hour).padStart(2, '0')}h`, pageview: 0, simulation: 0, whatsapp_click: 0,
    conversionRate: null,
  }));
  for (const d of applyMetricsReset(docs, resetAt)) {
    if (!inWindow(d, fromTs, toTs) || !FUNNEL.includes(d.type)) continue;
    if ((code !== 'todos' && d.code !== code) || !eventMatchesSite(d, site)) continue;
    const hour = fortalezaHour(d.ts);
    if (hour !== null) rows[hour][d.type]++;
  }
  for (const r of rows) {
    r.conversionRate = r.pageview > 0 ? Math.round(r.whatsapp_click / r.pageview * 1000) / 10 : null;
  }
  const best = rows.filter(r => r.whatsapp_click > 0)
    .sort((a, b) => b.whatsapp_click - a.whatsapp_click || b.simulation - a.simulation || a.hour - b.hour)[0] || null;
  return { timezone: 'America/Fortaleza', rows, bestHour: best };
}

// Lead quente anônimo: mesma sessão/visitante simulou E clicou WhatsApp.
// Não expõe nome/telefone; só código, cidade opcional e horário.
function hotLeads(docs, { fromTs, toTs, resetAt = null, code = 'todos', site = 'todos', limit = 20 } = {}) {
  const byVisitor = new Map();
  for (const d of applyMetricsReset(docs, resetAt)) {
    if (!inWindow(d, fromTs, toTs) || !FUNNEL.includes(d.type)) continue;
    if ((code !== 'todos' && d.code !== code) || !eventMatchesSite(d, site)) continue;
    const key = d.sidHash || d.vidHash;
    if (!key) continue;
    const item = byVisitor.get(key) || {
      code: d.code || 'organico', city: cityLabel(d), simulationAt: null,
      whatsappAt: null, page: d.page || '/',
    };
    if (d.code && d.code !== 'organico') item.code = d.code;
    item.city = item.city || cityLabel(d);
    if (d.type === 'simulation' && (!item.simulationAt || d.ts < item.simulationAt)) item.simulationAt = d.ts;
    if (d.type === 'whatsapp_click' && (!item.whatsappAt || d.ts > item.whatsappAt)) {
      item.whatsappAt = d.ts; item.page = d.page || item.page;
    }
    byVisitor.set(key, item);
  }
  return [...byVisitor.values()]
    .filter(i => i.simulationAt && i.whatsappAt)
    .sort((a, b) => b.whatsappAt.localeCompare(a.whatsappAt))
    .slice(0, limit);
}

const pctChange = (cur, prev) => (prev > 0 ? Math.round((cur - prev) / prev * 1000) / 10 : null);
const brl = v => Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

// Insights automáticos atual x anterior por código (SM1/CALC1 etc.).
// current/previous: buildFullFunnel().rows; sem anterior = sem comparativo.
function buildCodeInsights(currentRows = [], previousRows = []) {
  const prev = new Map((previousRows || []).map(r => [r.code, r]));
  const insights = [];
  for (const cur of currentRows || []) {
    if (!['SM1', 'NT1', 'CALC1', 'RMKT1', 'LEAD1'].includes(cur.code)) continue;
    const old = prev.get(cur.code);
    if (cur.spend > 0 && !cur.conversations && cur.code === 'CALC1') {
      insights.push({
        code: cur.code, level: 'warning',
        text: `CALC1 gastou ${brl(cur.spend)} com ${cur.clicks} cliques Meta e ${cur.visits} visitas, mas 0 conversas: gargalo depois do clique (calculadora → WhatsApp).`,
      });
    } else if (cur.spend >= 30 && !cur.conversations) {
      insights.push({
        code: cur.code, level: 'warning',
        text: `${cur.code} gastou ${brl(cur.spend)} sem conversa no período.`,
      });
    }
    if (!old) continue;
    const convChange = pctChange(cur.conversations, old.conversations);
    if (convChange !== null && Math.abs(convChange) >= 10) {
      insights.push({
        code: cur.code, level: convChange > 0 ? 'positive' : 'warning',
        text: `${cur.code}: conversas ${convChange > 0 ? 'subiram' : 'caíram'} ${Math.abs(convChange).toLocaleString('pt-BR')}% vs período anterior (${old.conversations} → ${cur.conversations}).`,
      });
    }
    const curCost = cur.costs?.perConversation;
    const oldCost = old.costs?.perConversation;
    if (curCost && oldCost) {
      const change = pctChange(curCost, oldCost);
      if (change !== null && Math.abs(change) >= 10) {
        insights.push({
          code: cur.code, level: change < 0 ? 'positive' : 'warning',
          text: `${cur.code}: custo por conversa ${change < 0 ? 'melhorou' : 'piorou'} ${Math.abs(change).toLocaleString('pt-BR')}% (${brl(oldCost)} → ${brl(curCost)}).`,
        });
      }
    }
    if (cur.code === 'SM1' && cur.conversations > 0 && curCost) {
      insights.push({
        code: 'SM1', level: 'positive',
        text: `SM1 segue gerando conversa a ${brl(curCost)} (${cur.conversations} no período).`,
      });
    }
  }
  return insights.slice(0, 8);
}

export { aggregateCities, aggregateHours, fortalezaHour, hotLeads, buildCodeInsights };
