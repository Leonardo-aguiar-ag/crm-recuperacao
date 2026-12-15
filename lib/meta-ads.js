// Meta Ads (somente leitura) — lógica pura, testável, sem I/O.
// O token vive só em variável de ambiente do servidor (META_ADS_ACCESS_TOKEN)
// e a conta em META_AD_ACCOUNT_ID; nada disso chega ao frontend nem a logs.

const META_CODES = ['SM1', 'NT1', 'CALC1', 'RMKT1'];
// "Messaging conversations started" na Marketing API. Nunca somar variantes
// de messaging (duplicaria a mesma conversa).
const CONVERSATION_ACTION = 'onsite_conversion.messaging_conversation_started_7d';
const META_GRAPH_VERSION = 'v21.0';

function mapCampaignCode(name) {
  const upper = String(name || '').toUpperCase();
  for (const code of META_CODES) {
    if (new RegExp(`(^|[^A-Z0-9])${code}([^A-Z0-9]|$)`).test(upper)) return code;
  }
  return null; // sem código
}

const num = v => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
};

function conversationsFromActions(actions) {
  if (!Array.isArray(actions)) return 0;
  const found = actions.find(a => a && a.action_type === CONVERSATION_ACTION);
  return found ? num(found.value) : 0;
}

// Linha bruta de insights (level=campaign, time_increment=1) -> normalizada.
function normalizeInsightRow(row) {
  const spend = num(row?.spend);
  const impressions = Math.round(num(row?.impressions));
  const clicks = Math.round(num(row?.clicks));
  const conversations = conversationsFromActions(row?.actions);
  return {
    date: String(row?.date_start || '').slice(0, 10),
    campaignId: String(row?.campaign_id || ''),
    campaignName: String(row?.campaign_name || '(sem nome)'),
    code: mapCampaignCode(row?.campaign_name),
    spend, impressions, clicks, conversations,
    ctr: impressions > 0 ? clicks / impressions * 100 : null,
    cpc: clicks > 0 ? spend / clicks : null,
    cpm: impressions > 0 ? spend / impressions * 1000 : null,
    costPerConversation: conversations > 0 ? spend / conversations : null,
  };
}

function summarize(rows) {
  const total = { spend: 0, impressions: 0, clicks: 0, conversations: 0 };
  for (const r of rows) {
    total.spend += r.spend; total.impressions += r.impressions;
    total.clicks += r.clicks; total.conversations += r.conversations;
  }
  return {
    ...total,
    ctr: total.impressions > 0 ? total.clicks / total.impressions * 100 : null,
    cpc: total.clicks > 0 ? total.spend / total.clicks : null,
    cpm: total.impressions > 0 ? total.spend / total.impressions * 1000 : null,
    costPerConversation: total.conversations > 0 ? total.spend / total.conversations : null,
  };
}

// Agrega linhas diárias por campanha e por código, e monta a série diária.
function aggregateMetaInsights(rawRows) {
  const rows = (rawRows || []).map(normalizeInsightRow).filter(r => r.date);
  const byCampaign = new Map();
  const byCode = new Map();
  const byDay = new Map();
  for (const r of rows) {
    const key = r.campaignId || r.campaignName;
    if (!byCampaign.has(key)) byCampaign.set(key, { campaignId: r.campaignId, campaignName: r.campaignName, code: r.code, rows: [] });
    byCampaign.get(key).rows.push(r);
    const codeKey = r.code || 'sem-codigo';
    if (!byCode.has(codeKey)) byCode.set(codeKey, []);
    byCode.get(codeKey).push(r);
    if (!byDay.has(r.date)) byDay.set(r.date, []);
    byDay.get(r.date).push(r);
  }
  return {
    totals: summarize(rows),
    campaigns: [...byCampaign.values()]
      .map(c => ({ campaignId: c.campaignId, campaignName: c.campaignName, code: c.code, ...summarize(c.rows) }))
      .sort((a, b) => b.spend - a.spend),
    codes: [...byCode.entries()]
      .map(([code, list]) => ({ code: code === 'sem-codigo' ? null : code, ...summarize(list) }))
      .sort((a, b) => b.spend - a.spend),
    series: [...byDay.entries()].sort(([a], [b]) => a.localeCompare(b))
      .map(([date, list]) => ({ date, ...summarize(list) })),
  };
}

function metaConfigFromEnv(env = {}) {
  const token = String(env.META_ADS_ACCESS_TOKEN || '').trim();
  let accountId = String(env.META_AD_ACCOUNT_ID || '').trim();
  if (accountId.startsWith('act_')) accountId = accountId.slice(4);
  const validAccount = /^\d{5,30}$/.test(accountId);
  return {
    configured: Boolean(token && validAccount),
    token: token || null,
    accountId: validAccount ? accountId : null,
    missing: [!token && 'META_ADS_ACCESS_TOKEN', !validAccount && 'META_AD_ACCOUNT_ID'].filter(Boolean),
  };
}

// Erro da Graph API -> mensagem amigável, sem detalhe técnico nem segredo.
function metaErrorMessage(error) {
  const code = Number(error?.code);
  const subcode = Number(error?.error_subcode);
  if (code === 190 || subcode === 463 || subcode === 467) {
    return 'O token da Meta expirou ou foi revogado. Gere um novo token de leitura (ads_read) e atualize a variável META_ADS_ACCESS_TOKEN na Vercel.';
  }
  if (code === 200 || code === 10 || code === 294) {
    return 'O token da Meta não tem permissão de leitura (ads_read) nesta conta de anúncios. Confira o usuário do sistema e o acesso à conta.';
  }
  if (code === 17 || code === 32 || code === 613) {
    return 'A Meta limitou as consultas por alguns minutos. Tente de novo daqui a pouco.';
  }
  if (code === 100) {
    return 'A Meta não reconheceu a conta de anúncios configurada. Confira META_AD_ACCOUNT_ID na Vercel (só os números, sem "act_").';
  }
  return 'Não consegui consultar a Meta Ads agora. Tente de novo em instantes.';
}

// Monta a URL de insights (somente leitura). O token vai no header, nunca na URL.
function metaInsightsUrl(accountId, { since, until }) {
  const params = new URLSearchParams({
    level: 'campaign',
    time_increment: '1',
    fields: 'campaign_id,campaign_name,spend,impressions,clicks,ctr,cpc,cpm,actions',
    time_range: JSON.stringify({ since, until }),
    limit: '500',
  });
  return `https://graph.facebook.com/${META_GRAPH_VERSION}/act_${accountId}/insights?${params}`;
}

export {
  META_CODES, CONVERSATION_ACTION, META_GRAPH_VERSION,
  mapCampaignCode, conversationsFromActions, normalizeInsightRow,
  summarize, aggregateMetaInsights, metaConfigFromEnv, metaErrorMessage,
  metaInsightsUrl,
};
