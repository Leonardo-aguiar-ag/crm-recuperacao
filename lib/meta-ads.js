// Meta Ads (somente leitura) — lógica pura, testável, sem I/O.
// Tokens vivem só em variáveis de ambiente do servidor, um par por conta/
// portfólio: conta 1 = META_ADS_ACCESS_TOKEN + META_AD_ACCOUNT_ID;
// conta N = META_ADS_ACCESS_TOKEN_N + META_AD_ACCOUNT_ID_N (N=2,3,4).
// Nenhum token chega ao frontend nem a logs.

import { leadMatchesSite, metaCodeMatchesSite } from './site-config.js';

const META_CODES = ['SM1', 'OF1', 'NT1', 'CALC1', 'RMKT1', 'LEAD1'];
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
    accountSlot: row?.__account?.slot || null,
    accountId: row?.__account?.accountId || null,
    accountName: row?.__account?.accountName || null,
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
function aggregateMetaInsights(rawRows, { site = 'todos' } = {}) {
  const rows = (rawRows || []).map(normalizeInsightRow).filter(r => r.date && metaCodeMatchesSite(r.code, site));
  const byCampaign = new Map();
  const byCode = new Map();
  const byDay = new Map();
  for (const r of rows) {
    const key = `${r.accountSlot || ''}:${r.campaignId || r.campaignName}`;
    if (!byCampaign.has(key)) byCampaign.set(key, {
      campaignId: r.campaignId, campaignName: r.campaignName, code: r.code,
      accountSlot: r.accountSlot, accountId: r.accountId, accountName: r.accountName, rows: [],
    });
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
      .map(c => ({
        campaignId: c.campaignId, campaignName: c.campaignName, code: c.code,
        accountSlot: c.accountSlot, accountId: c.accountId, accountName: c.accountName,
        ...summarize(c.rows),
      }))
      .sort((a, b) => b.spend - a.spend),
    codes: [...byCode.entries()]
      .map(([code, list]) => ({ code: code === 'sem-codigo' ? null : code, ...summarize(list) }))
      .sort((a, b) => b.spend - a.spend),
    series: [...byDay.entries()].sort(([a], [b]) => a.localeCompare(b))
      .map(([date, list]) => ({ date, ...summarize(list) })),
  };
}

function metaVarNames(slot) {
  const suffix = slot > 1 ? `_${slot}` : '';
  return { tokenVar: `META_ADS_ACCESS_TOKEN${suffix}`, accountVar: `META_AD_ACCOUNT_ID${suffix}` };
}

function metaAccountFromEnv(env, slot) {
  const { tokenVar, accountVar } = metaVarNames(slot);
  const token = String(env[tokenVar] || '').trim();
  let accountId = String(env[accountVar] || '').trim();
  if (accountId.startsWith('act_')) accountId = accountId.slice(4);
  const validAccount = /^\d{5,30}$/.test(accountId);
  return {
    slot, tokenVar, accountVar,
    configured: Boolean(token && validAccount),
    token: token || null,
    accountId: validAccount ? accountId : null,
    missing: [!token && tokenVar, !validAccount && accountVar].filter(Boolean),
  };
}

// Contas 1 e 2 sempre aparecem (estado honesto de cada portfólio);
// 3 e 4 só entram se alguma variável delas existir.
function metaAccountsFromEnv(env = {}) {
  const accounts = [metaAccountFromEnv(env, 1), metaAccountFromEnv(env, 2)];
  for (const slot of [3, 4]) {
    const { tokenVar, accountVar } = metaVarNames(slot);
    if (String(env[tokenVar] || '').trim() || String(env[accountVar] || '').trim()) {
      accounts.push(metaAccountFromEnv(env, slot));
    }
  }
  return accounts;
}

function metaConfigFromEnv(env = {}) {
  return metaAccountFromEnv(env, 1);
}

// Erro da Graph API -> mensagem amigável, sem detalhe técnico nem segredo.
function metaErrorMessage(error, slot = 1) {
  const { tokenVar, accountVar } = metaVarNames(slot);
  const code = Number(error?.code);
  const subcode = Number(error?.error_subcode);
  if (code === 190 || subcode === 463 || subcode === 467) {
    return `O token da Meta expirou ou foi revogado. Gere um novo token de leitura (ads_read) e atualize a variável ${tokenVar} na Vercel.`;
  }
  if (code === 200 || code === 10 || code === 294) {
    return 'O token da Meta não tem permissão de leitura (ads_read) nesta conta de anúncios. Confira o usuário do sistema e o acesso à conta.';
  }
  if (code === 17 || code === 32 || code === 613) {
    return 'A Meta limitou as consultas por alguns minutos. Tente de novo daqui a pouco.';
  }
  if (code === 100) {
    return `A Meta não reconheceu a conta de anúncios configurada. Confira ${accountVar} na Vercel (só os números, sem "act_").`;
  }
  return 'Não consegui consultar a Meta Ads agora. Tente de novo em instantes.';
}

// Monta a URL de insights (somente leitura). O token vai no header, nunca na URL.
function metaInsightsUrl(accountId, { since, until } = {}) {
  const params = new URLSearchParams({
    level: 'campaign',
    time_increment: '1',
    fields: 'campaign_id,campaign_name,spend,impressions,clicks,ctr,cpc,cpm,actions',
    // "Todos": máximo disponível na conta (sem inventar data inicial).
    ...(since && until ? { time_range: JSON.stringify({ since, until }) } : { date_preset: 'maximum' }),
    limit: '500',
  });
  return `https://graph.facebook.com/${META_GRAPH_VERSION}/act_${accountId}/insights?${params}`;
}

// Nome da conta (somente leitura), para o seletor do painel.
function metaAccountUrl(accountId) {
  return `https://graph.facebook.com/${META_GRAPH_VERSION}/act_${accountId}?fields=name`;
}

// ---------- comparativo de períodos ----------
// Métricas em que MENOR é melhor (custo); nas demais, maior é melhor.
// Gasto é neutro: gastar mais não é bom nem ruim por si só.
const META_METRIC_DEFS = [
  { key: 'spend', label: 'Gasto', format: 'money', lowerBetter: null },
  { key: 'impressions', label: 'Impressões', format: 'int', lowerBetter: false },
  { key: 'clicks', label: 'Cliques', format: 'int', lowerBetter: false },
  { key: 'ctr', label: 'CTR', format: 'pct', lowerBetter: false },
  { key: 'cpc', label: 'CPC', format: 'money', lowerBetter: true },
  { key: 'cpm', label: 'CPM', format: 'money', lowerBetter: true },
  { key: 'conversations', label: 'Conversas iniciadas', format: 'int', lowerBetter: false },
  { key: 'costPerConversation', label: 'Custo por conversa', format: 'money', lowerBetter: true },
];

// Variação atual vs. anterior sem dividir por zero: anterior 0/null e
// atual > 0 vira "novo" (pct null); ambos vazios = sem variação.
function compareMetric(current, previous, lowerBetter = false) {
  const cur = Number.isFinite(current) ? current : null;
  const prev = Number.isFinite(previous) ? previous : null;
  if (cur === null || prev === null) {
    return { current: cur, previous: prev, diff: null, pct: null, trend: 'sem-base' };
  }
  const diff = cur - prev;
  if (prev === 0) {
    return { current: cur, previous: prev, diff, pct: null, trend: cur > 0 ? 'novo' : 'igual' };
  }
  const pct = diff / Math.abs(prev) * 100;
  let trend = 'igual';
  if (diff !== 0) {
    if (lowerBetter === null) trend = diff > 0 ? 'subiu' : 'caiu';
    else trend = (diff > 0) !== lowerBetter ? 'melhor' : 'pior';
  }
  return { current: cur, previous: prev, diff, pct, trend };
}

function compareMetaTotals(current, previous) {
  return META_METRIC_DEFS.map(def => ({
    ...def, ...compareMetric(current?.[def.key], previous?.[def.key], def.lowerBetter),
  }));
}

// ---------- alertas automáticos (somente leitura) ----------
// Limiares configuráveis pelo dono no painel; 0 desliga a regra.
// Padrões pensados para o volume atual (custo/conversa ~R$ 15–26).
const DEFAULT_ALERT_THRESHOLDS = {
  spendNoConversation: 30,        // R$ no período sem nenhuma conversa
  costPerConversationMax: 20,     // meta padrão R$/conversa (editável pelo dono)
  campaignSpendNoConversation: 20, // R$ numa campanha sem conversa
  ctrDropPct: 30,                 // queda de CTR vs. período anterior (%)
  conversationsDropPct: 30,       // queda de conversas vs. anterior (%)
};
const ALERT_THRESHOLD_LIMITS = {
  spendNoConversation: 100000, costPerConversationMax: 100000,
  campaignSpendNoConversation: 100000, ctrDropPct: 100, conversationsDropPct: 100,
};

function validateAlertThresholds(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { error: 'invalid_thresholds', message: 'Limiares de alerta inválidos.' };
  }
  const thresholds = { ...DEFAULT_ALERT_THRESHOLDS };
  for (const [key, value] of Object.entries(input)) {
    if (!(key in DEFAULT_ALERT_THRESHOLDS)) {
      return { error: 'invalid_thresholds', message: `Limiar desconhecido: ${key}.` };
    }
    const n = Number(value);
    if (!Number.isFinite(n) || n < 0 || n > ALERT_THRESHOLD_LIMITS[key]) {
      return { error: 'invalid_thresholds', message: `Limiar "${key}" deve ser número entre 0 e ${ALERT_THRESHOLD_LIMITS[key]} (0 desliga a regra).` };
    }
    thresholds[key] = Math.round(n * 100) / 100;
  }
  return { thresholds };
}

const brl = v => `R$ ${Number(v || 0).toFixed(2).replace('.', ',')}`;

// accounts: [{slot, name, accountId, configured, missing, error, message,
//             current:{totals,campaigns}, previous:{totals}}]
// Retorna alertas ordenados por severidade (alta > média > info).
function evaluateMetaAlerts(accounts, thresholds = DEFAULT_ALERT_THRESHOLDS) {
  const t = { ...DEFAULT_ALERT_THRESHOLDS, ...(thresholds || {}) };
  const alerts = [];
  const push = (severity, type, account, title, detail, suggestion, extra = {}) => alerts.push({
    severity, type, accountSlot: account.slot,
    accountName: account.name || `Conta ${account.slot}`,
    accountId: account.accountId || null,
    campaignName: extra.campaignName || null,
    code: extra.code || null,
    title, detail, suggestion,
    value: extra.value ?? null, threshold: extra.threshold ?? null,
  });

  for (const account of accounts || []) {
    const nome = account.name || `Conta ${account.slot}`;
    if (!account.configured) {
      push('info', 'conta-desconectada', account,
        `${nome} ainda não conectada`,
        `Faltando: ${(account.missing || []).join(', ') || 'token/conta'}.`,
        'Gere o token de leitura (ads_read) deste portfólio e cadastre as variáveis na Vercel.');
      continue;
    }
    if (account.error) {
      push('alta', 'conta-erro', account,
        `${nome} com erro de consulta`,
        account.message || 'Não consegui consultar esta conta na Meta.',
        'Confira o token e o acesso do usuário do sistema a esta conta de anúncios.');
      continue;
    }
    const cur = account.current?.totals || {};
    const prev = account.previous?.totals || {};

    if (t.spendNoConversation > 0 && cur.spend >= t.spendNoConversation && !cur.conversations) {
      push('alta', 'gasto-sem-conversa', account,
        `${nome}: gasto sem conversa`,
        `${brl(cur.spend)} gastos no período e nenhuma conversa iniciada (limiar ${brl(t.spendNoConversation)}).`,
        'Revise criativo/público ou pause a entrega no Gerenciador de Anúncios se não fizer sentido manter.',
        { value: cur.spend, threshold: t.spendNoConversation });
    }
    if (t.costPerConversationMax > 0 && cur.costPerConversation > t.costPerConversationMax) {
      push(cur.costPerConversation > t.costPerConversationMax * 1.5 ? 'alta' : 'media',
        'custo-conversa-alto', account,
        `${nome}: custo por conversa acima do limiar`,
        `${brl(cur.costPerConversation)} por conversa (limiar ${brl(t.costPerConversationMax)}; ${cur.conversations || 0} conversa(s), gasto ${brl(cur.spend)}).`,
        'Compare os criativos no ranking e concentre o orçamento nos de conversa mais barata.',
        { value: cur.costPerConversation, threshold: t.costPerConversationMax });
    }
    for (const campaign of account.current?.campaigns || []) {
      if (t.campaignSpendNoConversation > 0 &&
          campaign.spend >= t.campaignSpendNoConversation && !campaign.conversations) {
        push('media', 'campanha-sem-conversa', account,
          `Campanha sem conversa: ${campaign.campaignName}`,
          `Conta ${nome}: ${brl(campaign.spend)} gastos e nenhuma conversa iniciada (limiar ${brl(t.campaignSpendNoConversation)}).`,
          'Confira se o anúncio leva ao WhatsApp certo e se o criativo chama para a conversa.',
          { campaignName: campaign.campaignName, code: campaign.code || null, value: campaign.spend, threshold: t.campaignSpendNoConversation });
      }
      // Custo por conversa também por campanha: o total pode estar dentro
      // do limiar e uma campanha específica estar cara (ex.: R$ 62,61).
      const custoCampanha = campaign.costPerConversation ??
        (campaign.conversations > 0 ? campaign.spend / campaign.conversations : null);
      if (t.costPerConversationMax > 0 && custoCampanha > t.costPerConversationMax) {
        push(custoCampanha > t.costPerConversationMax * 1.5 ? 'alta' : 'media',
          'campanha-custo-conversa-alto', account,
          `Campanha com custo por conversa acima do limiar: ${campaign.campaignName}`,
          `Conta ${nome}: ${brl(custoCampanha)} por conversa (limiar ${brl(t.costPerConversationMax)}; ${campaign.conversations || 0} conversa(s), gasto ${brl(campaign.spend)}).`,
          'Compare os criativos desta campanha no ranking e concentre o orçamento nos de conversa mais barata.',
          { campaignName: campaign.campaignName, code: campaign.code || null, value: custoCampanha, threshold: t.costPerConversationMax });
      }
    }
    if (t.ctrDropPct > 0 && prev.ctr > 0 && cur.ctr !== null && cur.ctr !== undefined) {
      const queda = (prev.ctr - cur.ctr) / prev.ctr * 100;
      if (queda >= t.ctrDropPct) {
        push('media', 'queda-ctr', account,
          `${nome}: CTR caiu ${queda.toFixed(0)}%`,
          `CTR de ${prev.ctr.toFixed(2).replace('.', ',')}% para ${cur.ctr.toFixed(2).replace('.', ',')}% vs. período anterior (limiar ${t.ctrDropPct}%).`,
          'Criativo pode estar cansando: teste uma variação de imagem/texto.',
          { value: queda, threshold: t.ctrDropPct });
      }
    }
    // Conversas: só alerta com base mínima anterior (evita ruído 2 -> 1).
    if (t.conversationsDropPct > 0 && prev.conversations >= 3) {
      const queda = (prev.conversations - (cur.conversations || 0)) / prev.conversations * 100;
      if (queda >= t.conversationsDropPct) {
        push('media', 'queda-conversas', account,
          `${nome}: conversas caíram ${queda.toFixed(0)}%`,
          `De ${prev.conversations} para ${cur.conversations || 0} conversas vs. período anterior (limiar ${t.conversationsDropPct}%).`,
          'Confira orçamento, status das campanhas e se o WhatsApp de destino está conectado.',
          { value: queda, threshold: t.conversationsDropPct });
      }
    }
  }
  const peso = { alta: 0, media: 1, info: 2 };
  return alerts.sort((a, b) => peso[a.severity] - peso[b.severity] || a.accountSlot - b.accountSlot);
}

// ---------- ranking de criativos (anúncios) ----------
function metaAdInsightsUrl(accountId, { since, until } = {}) {
  const params = new URLSearchParams({
    level: 'ad',
    fields: 'ad_id,ad_name,campaign_id,campaign_name,spend,impressions,clicks,actions',
    ...(since && until ? { time_range: JSON.stringify({ since, until }) } : { date_preset: 'maximum' }),
    limit: '500',
  });
  return `https://graph.facebook.com/${META_GRAPH_VERSION}/act_${accountId}/insights?${params}`;
}

// Lista de anúncios com o criativo (thumbnail), somente leitura. Pede
// todos os lugares onde a Meta guarda a imagem do criativo: thumbnail/
// image_url diretos, object_story_spec (link/foto/vídeo) e asset_feed_spec
// (anúncios flexíveis/Advantage+). video_id/image_hash permitem buscar a
// imagem depois quando nenhum campo direto vem preenchido.
function metaAdsListUrl(accountId) {
  const params = new URLSearchParams({
    fields: 'id,name,creative{thumbnail_url,image_url,image_hash,video_id,' +
      'object_story_spec{link_data{picture,image_hash},photo_data{url,image_hash},video_data{image_url,video_id}},' +
      'asset_feed_spec{images{url,hash},videos{thumbnail_url,video_id}}}',
    limit: '500',
  });
  return `https://graph.facebook.com/${META_GRAPH_VERSION}/act_${accountId}/ads?${params}`;
}

// Capa de um vídeo do anúncio (somente leitura), para criativo de vídeo
// sem thumbnail no objeto creative.
function metaVideoThumbnailUrl(videoId) {
  const params = new URLSearchParams({ fields: 'picture,thumbnails{uri,is_preferred}' });
  return `https://graph.facebook.com/${META_GRAPH_VERSION}/${encodeURIComponent(videoId)}?${params}`;
}

// Imagens da conta por hash (somente leitura), para criativo que só
// referencia image_hash sem URL.
function metaAdImagesUrl(accountId, hashes) {
  const params = new URLSearchParams({
    fields: 'hash,url,permalink_url',
    hashes: JSON.stringify(hashes),
  });
  return `https://graph.facebook.com/${META_GRAPH_VERSION}/act_${accountId}/adimages?${params}`;
}

// Só aceita thumbnail https (URL da Meta expira; a tela degrada p/ placeholder).
function safeThumbnailUrl(value) {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' ? url.toString() : null;
  } catch { return null; }
}

// Extrai a melhor imagem disponível do objeto creative, na ordem:
// campos diretos, object_story_spec e asset_feed_spec. Retorna também
// videoId/imageHash para a busca complementar quando não há URL.
function creativeThumbnail(creative) {
  const c = creative || {};
  const story = c.object_story_spec || {};
  const feed = c.asset_feed_spec || {};
  const candidatos = [
    c.thumbnail_url, c.image_url,
    story.link_data?.picture, story.photo_data?.url, story.video_data?.image_url,
    ...(Array.isArray(feed.images) ? feed.images.map(i => i?.url) : []),
    ...(Array.isArray(feed.videos) ? feed.videos.map(v => v?.thumbnail_url) : []),
  ];
  const url = candidatos.map(safeThumbnailUrl).find(Boolean) || null;
  const videoId = c.video_id || story.video_data?.video_id ||
    (Array.isArray(feed.videos) ? feed.videos.find(v => v?.video_id)?.video_id : null) || null;
  const imageHash = c.image_hash || story.link_data?.image_hash || story.photo_data?.image_hash ||
    (Array.isArray(feed.images) ? feed.images.find(i => i?.hash)?.hash : null) || null;
  return { url, videoId: videoId ? String(videoId) : null, imageHash: imageHash ? String(imageHash) : null };
}

// Capa a partir da resposta de /{video-id}?fields=picture,thumbnails.
function videoThumbnailFromResponse(data) {
  const thumbs = Array.isArray(data?.thumbnails?.data) ? data.thumbnails.data : [];
  const preferida = thumbs.find(t => t?.is_preferred) || thumbs[0];
  return safeThumbnailUrl(preferida?.uri) || safeThumbnailUrl(data?.picture);
}

function normalizeAdRow(row) {
  const spend = num(row?.spend);
  const impressions = Math.round(num(row?.impressions));
  const clicks = Math.round(num(row?.clicks));
  const conversations = conversationsFromActions(row?.actions);
  return {
    accountSlot: row?.__account?.slot || null,
    accountId: row?.__account?.accountId || null,
    accountName: row?.__account?.accountName || null,
    adId: String(row?.ad_id || ''),
    adName: String(row?.ad_name || '(sem nome)'),
    campaignId: String(row?.campaign_id || ''),
    campaignName: String(row?.campaign_name || '(sem nome)'),
    code: mapCampaignCode(row?.campaign_name),
    spend, impressions, clicks, conversations,
    ctr: impressions > 0 ? clicks / impressions * 100 : null,
    cpc: clicks > 0 ? spend / clicks : null,
    costPerConversation: conversations > 0 ? spend / conversations : null,
    thumbnailUrl: safeThumbnailUrl(row?.__thumbnailUrl),
  };
}

// Agrega linhas de anúncio (insights level=ad, sem time_increment: já vem
// uma linha por anúncio no período; soma por segurança se vier repetido).
function aggregateMetaAds(rawRows, { site = 'todos' } = {}) {
  const byAd = new Map();
  for (const row of rawRows || []) {
    const ad = normalizeAdRow(row);
    if (!metaCodeMatchesSite(ad.code, site)) continue;
    const key = `${ad.accountSlot || ''}:${ad.adId || ad.adName}`;
    const prev = byAd.get(key);
    if (!prev) { byAd.set(key, ad); continue; }
    prev.spend += ad.spend; prev.impressions += ad.impressions;
    prev.clicks += ad.clicks; prev.conversations += ad.conversations;
    prev.thumbnailUrl = prev.thumbnailUrl || ad.thumbnailUrl;
    prev.ctr = prev.impressions > 0 ? prev.clicks / prev.impressions * 100 : null;
    prev.cpc = prev.clicks > 0 ? prev.spend / prev.clicks : null;
    prev.costPerConversation = prev.conversations > 0 ? prev.spend / prev.conversations : null;
  }
  return [...byAd.values()];
}

// Ordenações do ranking. Custo/conversa: quem tem conversa primeiro
// (menor custo no topo); sem conversa vai para o fim, por gasto.
function sortMetaAds(ads, order = 'costPerConversation') {
  const list = [...(ads || [])];
  const desc = key => (a, b) => (b[key] ?? -Infinity) - (a[key] ?? -Infinity) || b.spend - a.spend;
  if (order === 'conversations') return list.sort(desc('conversations'));
  if (order === 'spend') return list.sort(desc('spend'));
  if (order === 'ctr') return list.sort(desc('ctr'));
  return list.sort((a, b) => {
    const ca = a.costPerConversation, cb = b.costPerConversation;
    if (ca === null && cb === null) return b.spend - a.spend;
    if (ca === null) return 1;
    if (cb === null) return -1;
    return ca - cb || b.conversations - a.conversations;
  });
}

// ---------- funil completo Meta -> site -> CRM ----------
// Códigos do funil na ordem da tela. 'organico' = visita/lead sem código
// de anúncio; 'sem-codigo' = campanha Meta sem SM1/NT1/CALC1/RMKT1/LEAD1 no
// nome (gasto real, mas sem visita/lead atribuível a ele).
const FULL_FUNNEL_CODES = [...META_CODES, 'SITE1', 'organico', 'sem-codigo'];

const PROPOSAL_STATUSES = ['Em Negociação', 'Proposta enviada', 'Em análise', 'Documentação pendente', 'Negociação'];
const SALE_STATUSES = ['Convertido', 'Implantado', 'Vendido'];

// Data de abertura do lead em ISO, tolerando ISO, DD/MM/AAAA e Timestamp
// (objeto {seconds} ou string ISO vinda do decode REST).
function leadOpeningIso(lead) {
  const bruto = lead?.abertura || lead?.createdAt || lead?.createdAtTs || lead?.updatedAt || '';
  if (bruto && typeof bruto === 'object') {
    if (typeof bruto.toDate === 'function') return bruto.toDate().toISOString();
    if (typeof bruto.seconds === 'number') return new Date(bruto.seconds * 1000).toISOString();
    return '';
  }
  const texto = String(bruto).trim();
  const m = texto.match(/^(\d{2})\/(\d{2})\/(\d{4})/);
  if (m) return `${m[3]}-${m[2]}-${m[1]}T12:00:00.000Z`;
  return texto;
}

function isSiteLead(lead) {
  return Boolean(lead) && (lead.origin === 'site-hapvida' || lead.createdBy === 'site-hapvida' ||
    lead.fonteVenda === 'Site Hapvida' || lead.fonte === 'Site Hapvida');
}

// Leads/propostas/vendas do CRM por código no período. Proposta/venda
// usam o status ATUAL do lead (o CRM não guarda a data da mudança) —
// aproximação rotulada na tela. Lead aberto antes do corte do Zerar
// métricas fica fora da conta (o lead nunca é apagado).
function crmCountsByCode(leads, { since, until, resetAt = null, site = 'todos' } = {}) {
  const porCodigo = {};
  for (const lead of leads || []) {
    if (!isSiteLead(lead) || !leadMatchesSite(lead, site)) continue;
    const abertura = leadOpeningIso(lead);
    const dia = abertura.slice(0, 10);
    if (!dia || (since && dia < since) || (until && dia > until)) continue;
    if (resetAt && abertura <= resetAt) continue;
    const bruto = String(lead.codigoAnuncio || '').trim().toUpperCase();
    const codigo = [...META_CODES, 'SITE1'].includes(bruto) ? bruto : 'organico';
    const item = porCodigo[codigo] || (porCodigo[codigo] = { leads: 0, proposals: 0, sales: 0 });
    item.leads++;
    const status = String(lead.status || '');
    if (PROPOSAL_STATUSES.includes(status)) item.proposals++;
    if (SALE_STATUSES.includes(status)) item.sales++;
  }
  return porCodigo;
}

// Monta o funil por código + total ligando Meta, site e CRM.
// metaCodes: saída de aggregateMetaInsights().codes; siteRows: linhas do
// funil do site [{code,pageview,simulation,whatsapp_click}];
// crmByCode: saída de crmCountsByCode.
function buildFullFunnel({ metaCodes = [], siteRows = [], crmByCode = {}, site = 'todos', resetAt = null, startDate = null } = {}) {
  const metaPorCodigo = new Map(metaCodes.map(c => [c.code || 'sem-codigo', c]));
  const sitePorCodigo = new Map(siteRows.map(r => [r.code, r]));
  const linha = code => {
    const meta = metaPorCodigo.get(code) || {};
    const site = sitePorCodigo.get(code) || {};
    const crm = code === 'sem-codigo' ? null : (crmByCode[code] || { leads: 0, proposals: 0, sales: 0 });
    const spend = meta.spend || 0;
    const stages = {
      spend,
      impressions: meta.impressions || 0,
      clicks: meta.clicks || 0,
      conversations: meta.conversations || 0,
      visits: site.pageview || 0,
      simulations: site.simulation || 0,
      whatsappClicks: site.whatsapp_click || 0,
      leads: crm ? crm.leads : null,
      proposals: crm ? crm.proposals : null,
      sales: crm ? crm.sales : null,
    };
    const conv = (numStage, denStage) => (denStage > 0 && numStage !== null ? numStage / denStage * 100 : null);
    const custo = n => (spend > 0 && n > 0 ? spend / n : null);
    return {
      code, ...stages,
      conversions: {
        clickToVisit: conv(stages.visits, stages.clicks),
        visitToSimulation: conv(stages.simulations, stages.visits),
        simulationToWhatsapp: conv(stages.whatsappClicks, stages.simulations),
        whatsappToLead: conv(stages.leads, stages.whatsappClicks),
        leadToProposal: conv(stages.proposals, stages.leads),
        proposalToSale: conv(stages.sales, stages.proposals),
        visitToLead: conv(stages.leads, stages.visits),
      },
      costs: {
        perVisit: custo(stages.visits),
        perSimulation: custo(stages.simulations),
        perWhatsappClick: custo(stages.whatsappClicks),
        perLead: custo(stages.leads),
        perProposal: custo(stages.proposals),
        perSale: custo(stages.sales),
        perConversation: custo(stages.conversations),
      },
    };
  };
  const codigosFunil = site === 'simule1min' ? ['LEAD1', 'SITE1', 'organico']
    : site === 'principal' ? FULL_FUNNEL_CODES.filter(code => !['LEAD1', 'SITE1'].includes(code))
    : FULL_FUNNEL_CODES;
  const rows = codigosFunil.map(linha).map(row => ({
    ...row,
    source: row.code === 'SITE1' || row.code === 'organico' ? 'site' : 'meta',
  }));
  // TOTAL do funil é só do que tem origem Meta atribuível. SITE1 (menu)
  // e orgânico são site/CRM sem gasto Meta: somá-los ao gasto LEAD1
  // misturava Meta com site. Eles ganham total próprio (siteOnlyTotal).
  const totalStages = {
    spend: 0, impressions: 0, clicks: 0, conversations: 0,
    visits: 0, simulations: 0, whatsappClicks: 0, leads: 0, proposals: 0, sales: 0,
  };
  const siteOnlyStages = { ...totalStages };
  for (const row of rows) {
    const alvo = row.source === 'site' ? siteOnlyStages : totalStages;
    for (const key of Object.keys(totalStages)) {
      if (row[key] !== null) alvo[key] += row[key];
    }
  }
  const total = linha('__total__');
  Object.assign(total, totalStages);
  total.code = 'total';
  const conv = (n, d) => (d > 0 ? n / d * 100 : null);
  const custo = n => (total.spend > 0 && n > 0 ? total.spend / n : null);
  total.conversions = {
    clickToVisit: conv(total.visits, total.clicks),
    visitToSimulation: conv(total.simulations, total.visits),
    simulationToWhatsapp: conv(total.whatsappClicks, total.simulations),
    whatsappToLead: conv(total.leads, total.whatsappClicks),
    leadToProposal: conv(total.proposals, total.leads),
    proposalToSale: conv(total.sales, total.proposals),
    visitToLead: conv(total.leads, total.visits),
  };
  // TOTAL mistura origens: gasto de campanha sem código não gera visita/
  // lead atribuível, e visita orgânica/CALC1 não veio desse gasto. Dividir
  // o gasto total pelas visitas daria um custo/visita enganoso (ex.: R$
  // 428,20). Com gasto sem código no período, custos de site/CRM do TOTAL
  // viram null (— na tela, com explicação); custo/conversa é só Meta e
  // continua válido. Sem gasto sem código, o TOTAL é atribuição real.
  const semCodigo = rows.find(r => r.code === 'sem-codigo');
  total.mixedOrigins = Boolean(semCodigo && semCodigo.spend > 0);
  total.costs = {
    perVisit: total.mixedOrigins ? null : custo(total.visits),
    perSimulation: total.mixedOrigins ? null : custo(total.simulations),
    perWhatsappClick: total.mixedOrigins ? null : custo(total.whatsappClicks),
    perLead: total.mixedOrigins ? null : custo(total.leads),
    perProposal: total.mixedOrigins ? null : custo(total.proposals),
    perSale: total.mixedOrigins ? null : custo(total.sales),
    perConversation: custo(total.conversations),
  };
  const siteOnlyTotal = linha('__site__');
  Object.assign(siteOnlyTotal, siteOnlyStages);
  siteOnlyTotal.code = 'site-total';
  siteOnlyTotal.source = 'site';
  siteOnlyTotal.conversions = {
    clickToVisit: null,
    visitToSimulation: conv(siteOnlyTotal.simulations, siteOnlyTotal.visits),
    simulationToWhatsapp: conv(siteOnlyTotal.whatsappClicks, siteOnlyTotal.simulations),
    whatsappToLead: conv(siteOnlyTotal.leads, siteOnlyTotal.whatsappClicks),
    leadToProposal: conv(siteOnlyTotal.proposals, siteOnlyTotal.leads),
    proposalToSale: conv(siteOnlyTotal.sales, siteOnlyTotal.proposals),
    visitToLead: conv(siteOnlyTotal.leads, siteOnlyTotal.visits),
  };
  siteOnlyTotal.costs = {
    perVisit: null, perSimulation: null, perWhatsappClick: null,
    perLead: null, perProposal: null, perSale: null, perConversation: null,
  };
  // Zeramento corta site/CRM num instante, mas gasto Meta é diário e do
  // período inteiro: taxa/custo cruzando os dois seria mistura de cortes.
  const ratesUnavailable = Boolean(resetAt && (!startDate || resetAt.slice(0, 10) >= startDate));
  if (ratesUnavailable) {
    for (const row of [...rows, total]) {
      if (row.source === 'site') continue;
      row.conversions = { ...row.conversions, clickToVisit: null, whatsappToLead: null, visitToLead: null };
      row.costs = { ...row.costs, perVisit: null, perSimulation: null, perWhatsappClick: null, perLead: null, perProposal: null, perSale: null };
    }
  }
  return { rows, total, siteOnlyTotal, ratesUnavailable,
    ratesUnavailableReason: ratesUnavailable ? 'Zeramento cortou site/CRM depois do início do período Meta; taxas Meta→site/CRM indisponíveis neste recorte.' : null };
}

export {
  META_CODES, CONVERSATION_ACTION, META_GRAPH_VERSION,
  mapCampaignCode, conversationsFromActions, normalizeInsightRow,
  summarize, aggregateMetaInsights, metaConfigFromEnv, metaAccountsFromEnv,
  metaVarNames, metaErrorMessage, metaInsightsUrl, metaAccountUrl,
  META_METRIC_DEFS, compareMetric, compareMetaTotals,
  DEFAULT_ALERT_THRESHOLDS, validateAlertThresholds, evaluateMetaAlerts,
  metaAdInsightsUrl, metaAdsListUrl, metaVideoThumbnailUrl, metaAdImagesUrl,
  safeThumbnailUrl, creativeThumbnail, videoThumbnailFromResponse, normalizeAdRow,
  aggregateMetaAds, sortMetaAds,
  FULL_FUNNEL_CODES, leadOpeningIso, isSiteLead, crmCountsByCode, buildFullFunnel,
};
