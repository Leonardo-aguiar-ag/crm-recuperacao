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
    if (!['SM1', 'OF1', 'NT1', 'CALC1', 'RMKT1', 'LEAD1'].includes(cur.code)) continue;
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

function aggregateExtraMetrics(docs,{fromTs,toTs,resetAt=null,code='todos',site='todos'}={}){
 const rows=applyMetricsReset(docs,resetAt).filter(d=>inWindow(d,fromTs,toTs)&&(code==='todos'||d.code===code)&&eventMatchesSite(d,site));
 const count=t=>rows.filter(d=>d.type===t).length;
 const cookie={view:count('cookie_view'),accept:count('cookie_accept'),reject:count('cookie_reject'),ignore:count('cookie_ignore')};
 cookie.acceptRate=cookie.view?Math.round(cookie.accept/cookie.view*1000)/10:null;
 const form={visits:count('pageview'),start:count('form_start'),submit:count('form_submit')};
 form.startRate=form.visits?Math.round(form.start/form.visits*1000)/10:null;
 form.submitRate=form.start?Math.round(form.submit/form.start*1000)/10:null;
 const elapsed=rows.filter(d=>d.type==='form_submit'&&Number.isFinite(d.elapsedSec)).map(d=>d.elapsedSec).sort((a,b)=>a-b);
 const median=elapsed.length?elapsed[Math.floor((elapsed.length-1)/2)]:null;
 const avg=elapsed.length?Math.round(elapsed.reduce((a,b)=>a+b,0)/elapsed.length):null;
 const visitors=new Set(rows.filter(d=>d.type==='pageview').map(d=>d.vidHash).filter(Boolean));
 const returningVisitors=new Set(rows.filter(d=>d.type==='pageview'&&d.returning).map(d=>d.vidHash).filter(Boolean));
 const group=(items,key)=>{const m=new Map();for(const d of items){const k=key(d);if(k)m.set(k,(m.get(k)||0)+1);}return [...m].map(([value,count])=>({value,count})).sort((a,b)=>b.count-a.count).slice(0,10);};
 const submits=rows.filter(d=>d.type==='form_submit');
 return {cookie,form,timeToLead:{samples:elapsed.length,medianSec:median,avgSec:avg},
  returning:{visitors:visitors.size,returning:returningVisitors.size,rate:visitors.size?Math.round(returningVisitors.size/visitors.size*1000)/10:null},
  buttons:group(rows.filter(d=>d.type==='button_click'),d=>d.button||'outro'),
  leadOrigin:group(submits,d=>d.code||'organico'),leadPages:group(submits,d=>d.page||'/'),
  leadHours:group(submits,d=>{const h=fortalezaHour(d.ts);return h===null?null:String(h).padStart(2,'0')+'h';}),
  leadCities:group(submits,d=>cityLabel(d)||'Não informada'),
  heatmap:group(rows.filter(d=>d.type==='click_position'),d=>d.bucket),
  formErrors:group(rows.filter(d=>d.type==='form_error'),d=>d.field||'outro'),
  formAbandon:count('form_abandon'), proofViews:count('proof_view'),
  scroll:group(rows.filter(d=>d.type==='scroll_depth'),d=>String(d.depth)+'%'),
  ab:{views:group(rows.filter(d=>d.type==='ab_view'),d=>d.variant),submits:group(submits,d=>d.variant)},
  speed:{samples:rows.filter(d=>d.type==='page_speed'&&Number.isFinite(d.loadMs)).length,avgMs:(()=>{const v=rows.filter(d=>d.type==='page_speed'&&Number.isFinite(d.loadMs)).map(d=>d.loadMs);return v.length?Math.round(v.reduce((a,b)=>a+b,0)/v.length):null;})()},
  leadReferrers:group(submits,d=>d.referrer||'direto'),leadUtm:group(submits,d=>[d.utm?.source,d.utm?.medium,d.utm?.campaign].filter(Boolean).join(' / ')||'sem UTM'),
  devices:['mobile','desktop','tablet'].map(device=>({device,visits:rows.filter(d=>d.type==='pageview'&&d.device===device).length,submits:submits.filter(d=>d.device===device).length}))};
}
export { aggregateExtraMetrics };
