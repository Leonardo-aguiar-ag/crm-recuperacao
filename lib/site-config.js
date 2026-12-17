// Painel administrativo do site Hapvida — lógica pura (sem I/O), testável.
//
// Contrato da config publicada (null = site usa o padrão embutido atual):
// {
//   banner: null | {enabled, text},
//   campaign: null | {discount75Enabled, endsAt: 'YYYY-MM-DD', label},
//   texts: {heroTitle?, heroSubtitle?, ctaText?},
//   testimonials: null | [{name, city, text, authorized: true}],
//   prices: null | {'<chave>': number}   // tabela COMPLETA ao publicar
// }

const SITE_ORIGIN = 'https://hapvida-saude-nine.vercel.app';
const PRICE_DEFAULTS_URL = `${SITE_ORIGIN}/assets/data/price-defaults.json`;
const EVENT_TYPES = ['pageview','simulation','whatsapp_click','heartbeat','cookie_view','cookie_accept','cookie_reject','cookie_ignore','form_start','form_submit','button_click','click_position','form_error','form_abandon','scroll_depth','proof_view','ab_view','page_speed'];
const BUTTONS=['whatsapp','simular','calculadora','formulario','planos','rede','outro'];
const FUNNEL_TYPES = ['pageview', 'simulation', 'whatsapp_click'];
const DEVICES = ['mobile', 'desktop', 'tablet', 'Outro'];
const BROWSERS = ['Chrome', 'Safari', 'Firefox', 'Edge', 'Outro'];
const OPERATING_SYSTEMS = ['Android', 'iOS', 'Windows', 'macOS', 'Linux', 'Outro'];
const EVENT_CODES = ['SM1', 'OF1', 'NT1', 'CALC1', 'RMKT1', 'LEAD1', 'SITE1', 'organico'];
const SITE_FILTERS = ['todos', 'principal', 'simule1min'];
const SIMULE_PAGE = '/simule-em-1-minuto.html';
function normalizeSiteFilter(value) {
  if (value === undefined || value === null || value === '') return 'todos';
  const site = String(value).trim();
  return SITE_FILTERS.includes(site) ? site : null;
}
function isSimulePage(page) {
  const path = String(page || '').split(/[?#]/)[0].trim().toLowerCase().replace(/\/$/, '');
  return path === '/simule-em-1-minuto' || path === SIMULE_PAGE || path.endsWith(SIMULE_PAGE);
}
function eventMatchesSite(event, site = 'todos') {
  if (!site || site === 'todos') return true;
  // Página conhecida manda: código de atribuição (LEAD1/SITE1) não pode
  // arrastar uma visita do site principal para a página Simule, nem o
  // contrário. Código só classifica quando a página não veio no evento.
  const page = String(event?.page || '').trim();
  const simule = page ? isSimulePage(page)
    : ['LEAD1', 'SITE1'].includes(String(event?.code || '').trim().toUpperCase());
  return site === 'simule1min' ? simule : !simule;
}
function leadMatchesSite(lead, site = 'todos') {
  if (!site || site === 'todos') return true;
  const page = lead?.pagina || lead?.paginaOrigem || lead?.page || lead?.origemPagina || lead?.landing_page || '';
  const obsPage = String(lead?.obs || '').match(/Página:\s*([^\n]+)/i)?.[1] || '';
  const paginaConhecida = String(page || obsPage || '').trim();
  const simule = paginaConhecida ? (isSimulePage(page) || isSimulePage(obsPage))
    : ['LEAD1', 'SITE1'].includes(String(lead?.codigoAnuncio || '').trim().toUpperCase());
  return site === 'simule1min' ? simule : !simule;
}
function metaCodeMatchesSite(code, site = 'todos') {
  if (!site || site === 'todos') return true;
  // SITE1 é menu do site, nunca campanha Meta: no recorte Simule, a
  // Meta entra só pelo LEAD1.
  const simule = String(code || '').trim().toUpperCase() === 'LEAD1';
  return site === 'simule1min' ? simule : !simule;
}
const LIMITS = {
  bannerText: 200, campaignLabel: 120, heroTitle: 120, heroSubtitle: 300,
  ctaText: 60, testimonialName: 80, testimonialCity: 80, testimonialText: 500,
  testimonialsMax: 20, priceMax: 100000, pageMax: 120,
};

function defaultConfig() {
  return { banner: null, campaign: null, texts: {}, testimonials: null, prices: null };
}

// Cache da config publica: navegador sempre revalida (max-age=0 +
// must-revalidate) e a CDN guarda s-maxage=300 + SWR 86400: visitante
// pode ver a config anterior por ate ~5 min apos publicar (preco da quota).
const SITE_CONFIG_CACHE_CONTROL = 'public, max-age=0, must-revalidate, s-maxage=300, stale-while-revalidate=86400';

// Igualdade de configs ignorando a ordem das chaves (a grade de precos da
// tela e o documento gravado podem ordenar as chaves de forma diferente;
// JSON.stringify cru marcava "alteracoes" onde nao havia nenhuma).
function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return '[' + value.map(stableStringify).join(',') + ']';
  return '{' + Object.keys(value).sort()
    .map(k => JSON.stringify(k) + ':' + stableStringify(value[k])).join(',') + '}';
}
function configsEqual(a, b) {
  const norm = c => ({ ...defaultConfig(), ...(c || {}) });
  return stableStringify(norm(a)) === stableStringify(norm(b));
}

// Estado do painel (publicado x rascunho salvo x tela) numa regra so, para
// a faixa de estado e os botoes nunca contarem historias diferentes:
// - Publicar so com a tela diferente do publicado;
// - Salvar rascunho so com a tela diferente do publicado E do rascunho ja
//   salvo (salvar de novo sem mudar nada fica desabilitado);
// - Descartar com a tela diferente do publicado OU rascunho salvo
//   diferente do publicado (antes, desfazer as edicoes na mao desabilitava
//   o Descartar e o rascunho salvo voltava sozinho ao recarregar a pagina);
// - "Alteracoes nao publicadas" cobre tela e rascunho salvo.
function panelState({ publishedConfig, draftConfig = null, currentConfig }) {
  const telaDiferePublicado = !configsEqual(currentConfig, publishedConfig);
  const rascunhoSalvoDifere = draftConfig !== null && draftConfig !== undefined &&
    !configsEqual(draftConfig, publishedConfig);
  const telaIgualRascunhoSalvo = draftConfig !== null && draftConfig !== undefined &&
    configsEqual(currentConfig, draftConfig);
  return {
    telaDiferePublicado,
    rascunhoSalvoDifere,
    telaIgualRascunhoSalvo,
    alteracoesNaoPublicadas: telaDiferePublicado || rascunhoSalvoDifere,
    podePublicar: telaDiferePublicado,
    podeSalvarRascunho: telaDiferePublicado && !telaIgualRascunhoSalvo,
    podeDescartar: telaDiferePublicado || rascunhoSalvoDifere,
  };
}

const isPlainObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const hasHtml = v => /[<>]/.test(v) || /javascript\s*:/i.test(v) || /on\w+\s*=/i.test(v);

function cleanText(value, max) {
  if (typeof value !== 'string') return null;
  const text = value.replace(/\s+/g, ' ').trim();
  if (text.length > max || hasHtml(text)) return null;
  return text;
}

function isValidDateStr(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

function extraKeys(obj, allowed) {
  return Object.keys(obj).filter(k => !allowed.includes(k));
}

// Valida e normaliza a config. Opções:
// - priceKeys: array de chaves esperadas (do price-defaults.json do site) ou null.
// - requireCompletePrices: ao publicar, prices não-null exige tabela completa;
//   se priceKeys for null nesse caso, recusa (não inventa/completa valores).
// Retorna {config} normalizada ou {error, message, details?}.
function validateConfig(input, { priceKeys = null, requireCompletePrices = false } = {}) {
  const fail = (message, details) => ({ error: 'invalid_config', message, ...(details ? { details } : {}) });
  if (!isPlainObject(input)) return fail('Configuração inválida: esperado um objeto.');
  const unknown = extraKeys(input, ['banner', 'campaign', 'texts', 'testimonials', 'prices']);
  if (unknown.length) return fail(`Campos desconhecidos na configuração: ${unknown.join(', ')}.`);

  const config = defaultConfig();

  // banner
  if (input.banner !== undefined && input.banner !== null) {
    const b = input.banner;
    if (!isPlainObject(b) || extraKeys(b, ['enabled', 'text']).length) return fail('Banner inválido.');
    if (typeof b.enabled !== 'boolean') return fail('Banner: "enabled" deve ser verdadeiro ou falso.');
    const text = cleanText(b.text ?? '', LIMITS.bannerText);
    if (text === null) return fail(`Banner: texto inválido (máx. ${LIMITS.bannerText} caracteres, sem HTML).`);
    if (b.enabled && !text) return fail('Banner ligado precisa de texto.');
    // Desligado e sem texto = null (padrao embutido do site). Publicar com o
    // campo vazio nunca apaga nem esconde a faixa padrao atual.
    config.banner = (!b.enabled && !text) ? null : { enabled: b.enabled, text };
  }

  // campaign
  if (input.campaign !== undefined && input.campaign !== null) {
    const c = input.campaign;
    if (!isPlainObject(c) || extraKeys(c, ['discount75Enabled', 'endsAt', 'label']).length) return fail('Campanha inválida.');
    if (typeof c.discount75Enabled !== 'boolean') return fail('Campanha: "discount75Enabled" deve ser verdadeiro ou falso.');
    if (!isValidDateStr(c.endsAt)) return fail('Campanha: data final inválida (use AAAA-MM-DD).');
    const label = cleanText(c.label ?? '', LIMITS.campaignLabel);
    if (label === null) return fail(`Campanha: rótulo inválido (máx. ${LIMITS.campaignLabel} caracteres, sem HTML).`);
    config.campaign = { discount75Enabled: c.discount75Enabled, endsAt: c.endsAt, label };
  }

  // texts
  if (input.texts !== undefined) {
    if (!isPlainObject(input.texts)) return fail('Textos inválidos.');
    const unknownTexts = extraKeys(input.texts, ['heroTitle', 'heroSubtitle', 'ctaText']);
    if (unknownTexts.length) return fail(`Textos desconhecidos: ${unknownTexts.join(', ')}.`);
    for (const key of ['heroTitle', 'heroSubtitle', 'ctaText']) {
      if (input.texts[key] === undefined) continue;
      const text = cleanText(input.texts[key], LIMITS[key]);
      if (text === null) return fail(`Texto "${key}" inválido (máx. ${LIMITS[key]} caracteres, sem HTML).`);
      if (text) config.texts[key] = text; // vazio = usa o padrão do site
    }
  }

  // testimonials — só com autorização explícita do cliente
  if (input.testimonials !== undefined && input.testimonials !== null) {
    if (!Array.isArray(input.testimonials)) return fail('Depoimentos inválidos.');
    if (input.testimonials.length > LIMITS.testimonialsMax) return fail(`Máximo de ${LIMITS.testimonialsMax} depoimentos.`);
    const list = [];
    for (const [i, t] of input.testimonials.entries()) {
      if (!isPlainObject(t) || extraKeys(t, ['name', 'city', 'text', 'authorized']).length) return fail(`Depoimento ${i + 1} inválido.`);
      if (t.authorized !== true) return fail(`Depoimento ${i + 1} sem autorização do cliente — não pode ser publicado.`);
      const name = cleanText(t.name, LIMITS.testimonialName);
      const city = cleanText(t.city, LIMITS.testimonialCity);
      const text = cleanText(t.text, LIMITS.testimonialText);
      if (!name || !city || !text) return fail(`Depoimento ${i + 1}: nome, cidade e texto são obrigatórios (sem HTML).`);
      list.push({ name, city, text, authorized: true });
    }
    config.testimonials = list.length ? list : null;
  }

  // prices — null (padrão do site) ou tabela completa de números válidos
  if (input.prices !== undefined && input.prices !== null) {
    if (!isPlainObject(input.prices)) return fail('Preços inválidos: esperado objeto ou null.');
    const entries = Object.entries(input.prices);
    if (!entries.length) return fail('Preços vazios: envie a tabela completa ou null para usar o padrão do site.');
    const prices = {};
    for (const [key, value] of entries) {
      if (!/^[A-Za-z0-9._-]{1,120}$/.test(key)) return fail(`Chave de preço inválida: "${key}".`);
      if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > LIMITS.priceMax) {
        return fail(`Preço inválido em "${key}": deve ser número maior que zero e até ${LIMITS.priceMax}.`);
      }
      prices[key] = Math.round(value * 100) / 100;
    }
    if (requireCompletePrices) {
      if (!Array.isArray(priceKeys) || !priceKeys.length) {
        return { error: 'price_defaults_unavailable', message: 'Não foi possível conferir a tabela completa de preços no site agora. Publique sem alterar preços ou tente novamente.' };
      }
      const expected = new Set(priceKeys);
      const missing = priceKeys.filter(k => !(k in prices));
      const extra = Object.keys(prices).filter(k => !expected.has(k));
      if (missing.length || extra.length) {
        return fail('Tabela de preços incompleta ou com chaves desconhecidas — nada foi publicado.', { missing, extra });
      }
    }
    config.prices = prices;
  }

  return { config };
}

// Evento público do site (contrato estendido estilo Vercel Analytics).
// Campos extras são ignorados (nunca gravados). Tudo é validado/sanitizado:
// página sem query, referrer só hostname, UTMs curtas sem PII, enums fechados
// e vid/sid apenas como UUID anônimo (o servidor grava só o hash SHA-256).
function sanitizePage(value) {
  if (value === undefined || value === null || value === '') return '/';
  if (typeof value !== 'string' || value.length > LIMITS.pageMax) return null;
  const page = value.split(/[?#]/)[0].trim();
  if (!/^\/[A-Za-z0-9._~/-]*$/.test(page)) return null;
  return page;
}
function sanitizeReferrer(value) {
  if (value === undefined || value === null || value === '') return 'direto';
  if (typeof value !== 'string' || value.length > 200) return null;
  let host = value.trim().toLowerCase();
  if (host === 'direto' || host === 'direct') return 'direto';
  if (host.includes('://')) {
    try { host = new URL(host).hostname; } catch { return null; }
  }
  host = host.split('/')[0].replace(/^www\./, '');
  if (!/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/.test(host) || host.length > 80 || !host.includes('.')) return null;
  return host;
}
function sanitizeUtm(value) {
  if (value === undefined || value === null) return {};
  if (!isPlainObject(value)) return null;
  const utm = {};
  for (const key of ['source', 'medium', 'campaign']) {
    if (value[key] === undefined || value[key] === null || value[key] === '') continue;
    if (typeof value[key] !== 'string') return null;
    const text = value[key].trim();
    if (text.length > 60 || /[@<>]/.test(text) || hasHtml(text)) return null;
    utm[key] = text;
  }
  return utm;
}
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function validateEvent(body) {
  if (!isPlainObject(body)) return { error: 'invalid_event' };
  const type = typeof body.type === 'string' ? body.type.trim() : '';
  const code = typeof body.code === 'string' ? body.code.trim() : '';
  if (!EVENT_TYPES.includes(type)) return { error: 'invalid_event_type' };
  if (!EVENT_CODES.includes(code)) return { error: 'invalid_event_code' };
  const page = sanitizePage(body.page);
  if (page === null) return { error: 'invalid_event_page' };
  const referrer = sanitizeReferrer(body.referrer);
  if (referrer === null) return { error: 'invalid_event_referrer' };
  const utm = sanitizeUtm(body.utm);
  if (utm === null) return { error: 'invalid_event_utm' };
  const device = body.device === undefined ? 'Outro' : body.device;
  const browser = body.browser === undefined ? 'Outro' : body.browser;
  const os = body.os === undefined ? 'Outro' : body.os;
  if (!DEVICES.includes(device)) return { error: 'invalid_event_device' };
  if (!BROWSERS.includes(browser)) return { error: 'invalid_event_browser' };
  if (!OPERATING_SYSTEMS.includes(os)) return { error: 'invalid_event_os' };
  // Cidade/UF opcionais, sem PII: só o que o visitante digitou na
  // simulação/formulário. Histórico sem cidade continua sem cidade.
  let city = null, uf = null;
  if (!type.startsWith('cookie_') && body.city !== undefined && body.city !== null && body.city !== '') {
    if (typeof body.city !== 'string') return { error: 'invalid_event_city' };
    city = body.city.trim().replace(/\s+/g, ' ');
    if (city.length < 2 || city.length > 60 || /[@<>0-9]/.test(city) || hasHtml(city)) return { error: 'invalid_event_city' };
  }
  if (!type.startsWith('cookie_') && body.uf !== undefined && body.uf !== null && body.uf !== '') {
    if (typeof body.uf !== 'string' || !/^[A-Za-z]{2}$/.test(body.uf.trim())) return { error: 'invalid_event_uf' };
    uf = body.uf.trim().toUpperCase();
  }
  const vid = body.vid === undefined || body.vid === null ? null : body.vid;
  const sid = body.sid === undefined || body.sid === null ? null : body.sid;
  if (!type.startsWith('cookie_') && vid !== null && (typeof vid !== 'string' || !UUID_RE.test(vid))) return { error: 'invalid_event_vid' };
  if (!type.startsWith('cookie_') && sid !== null && (typeof sid !== 'string' || !UUID_RE.test(sid))) return { error: 'invalid_event_sid' };
  const cookieEvent=type.startsWith('cookie_');
  const button=BUTTONS.includes(body.button)?body.button:null;
  const elapsedSec=Number.isFinite(body.elapsedSec)?Math.max(0,Math.min(86400,Math.round(body.elapsedSec))):null;
  // Pré-consentimento: servidor descarta qualquer identificador/cidade/UTM.
  return cookieEvent ? {type,code,page,referrer:'direto',utm:{},device:'Outro',browser:'Outro',os:'Outro',vid:null,sid:null,city:null,uf:null,button:null,elapsedSec:null,returning:false}
    : { type, code, page, referrer, utm, device, browser, os, vid, sid, city, uf, button, elapsedSec, returning: body.returning===true, variant:['A','B'].includes(body.variant)?body.variant:null, bucket:/^[0-9]-[0-9]$/.test(body.bucket||'')?body.bucket:null, field:['nome','whatsapp','cidade','idades','modalidade','consentimento','outro'].includes(body.field)?body.field:null, depth:[25,50,75,90].includes(body.depth)?body.depth:null, loadMs:Number.isFinite(body.loadMs)?Math.max(0,Math.min(60000,Math.round(body.loadMs))):null };
}

// Aceita array ou qualquer iterável (ex.: Map.values()): iterador não tem
// .filter/.map sem iterator helpers — era o erro só no período de 24h.
const comoArray = docs => (docs ? Array.from(docs) : []);

function emptyRow(code) {
  return { code, pageview: 0, simulation: 0, whatsapp_click: 0 };
}

// docs: [{date:'YYYY-MM-DD', code, pageview, simulation, whatsapp_click}]
function aggregateFunnel(docs) {
  const rows = Object.fromEntries(EVENT_CODES.map(code => [code, emptyRow(code)]));
  for (const doc of comoArray(docs)) {
    const row = rows[doc?.code];
    if (!row) continue;
    for (const type of FUNNEL_TYPES) {
      const n = Number(doc[type]);
      if (Number.isFinite(n) && n > 0) row[type] += n;
    }
  }
  const list = EVENT_CODES.map(code => rows[code]);
  const totals = { pageview: 0, simulation: 0, whatsapp_click: 0 };
  for (const row of list) for (const type of FUNNEL_TYPES) totals[type] += row[type];
  return { rows: list, totals };
}

// Série diária esparsa (só dias/códigos com documento), ordenada.
function dailySeries(docs) {
  return comoArray(docs)
    .filter(d => d && isValidDateStr(d.date) && EVENT_CODES.includes(d.code))
    .map(d => ({
      date: d.date, code: d.code,
      pageview: Math.max(0, Number(d.pageview) || 0),
      simulation: Math.max(0, Number(d.simulation) || 0),
      whatsapp_click: Math.max(0, Number(d.whatsapp_click) || 0),
    }))
    .sort((a, b) => a.date.localeCompare(b.date) || a.code.localeCompare(b.code));
}

const sameJson = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

// --- Zerar métricas: marcador de corte (reset timestamp) no servidor ---
// Zerar NÃO apaga eventos nem leads: as métricas passam a contar só eventos
// com ts DEPOIS do corte. Eventos antigos ficam guardados (auditoria) e
// leads/clientes/vendas nunca são tocados por este marcador.
const METRICS_RESET_CONFIRM_TEXT = 'ZERAR';
function metricsResetConfirmationOk(value) {
  return value === METRICS_RESET_CONFIRM_TEXT;
}
// Aceita só ISO válido; qualquer outra coisa = sem corte.
function metricsResetCutoff(meta) {
  const raw = meta?.metricsResetAt;
  if (typeof raw !== 'string' || !raw) return null;
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}
// Eventos que contam depois do corte (ts estritamente maior que o corte).
function applyMetricsReset(docs, resetAt) {
  const cutoff = metricsResetCutoff({ metricsResetAt: resetAt });
  const list = comoArray(docs);
  if (!cutoff) return list;
  return list.filter(d => d && typeof d.ts === 'string' && d.ts > cutoff);
}

// Conta alterações entre a config publicada e a nova (para modal/histórico).
// effectivePricesBefore: preços vigentes hoje (publicados ou padrão do site),
// usado só para contar quantos valores mudam de fato.
function countConfigChanges(before, after, effectivePricesBefore = null) {
  const b = { ...defaultConfig(), ...(before || {}) };
  const a = { ...defaultConfig(), ...(after || {}) };
  let contentChanges = 0;
  if (!sameJson(b.banner, a.banner)) contentChanges++;
  if (!sameJson(b.campaign, a.campaign)) contentChanges++;
  for (const key of ['heroTitle', 'heroSubtitle', 'ctaText']) {
    if ((b.texts?.[key] || '') !== (a.texts?.[key] || '')) contentChanges++;
  }
  if (!sameJson(b.testimonials, a.testimonials)) contentChanges++;

  let priceChanges = 0;
  const pricesModeChanged = (b.prices === null) !== (a.prices === null);
  if (a.prices && effectivePricesBefore) {
    for (const [key, value] of Object.entries(a.prices)) {
      if (effectivePricesBefore[key] !== value) priceChanges++;
    }
  } else if (!sameJson(b.prices, a.prices)) {
    const keys = new Set([...Object.keys(b.prices || {}), ...Object.keys(a.prices || {})]);
    for (const key of keys) if ((b.prices || {})[key] !== (a.prices || {})[key]) priceChanges++;
  }
  return { contentChanges, priceChanges, pricesModeChanged, total: contentChanges + priceChanges + (pricesModeChanged && !priceChanges ? 1 : 0) };
}

function summarizeChanges(changes) {
  const parts = [];
  if (changes.priceChanges) parts.push(`${changes.priceChanges} preço(s) alterado(s)`);
  if (changes.pricesModeChanged) parts.push('modo de preços alterado (padrão do site ↔ tabela publicada)');
  if (changes.contentChanges) parts.push(`${changes.contentChanges} item(ns) de conteúdo alterado(s)`);
  return parts.length ? parts.join(' · ') : 'sem alterações de conteúdo/preços';
}


// --- Analytics estilo Vercel a partir dos eventos brutos anônimos ---
// docs: [{ts, date, type, code, page, referrer, utm, device, browser, os,
//         country, vidHash, sidHash}]
// Identidade do visitante = vidHash (fallback sidHash); nunca há PII aqui.
const visitorKey = d => d.vidHash || d.sidHash || null;

function windowMetrics(docs) {
  const pageviews = docs.filter(d => d.type === 'pageview');
  const visitors = new Set(pageviews.map(visitorKey).filter(Boolean));
  const sessions = new Map();
  for (const d of docs) {
    if (!d.sidHash) continue;
    const s = sessions.get(d.sidHash) || { pageview: 0, simulation: 0, whatsapp_click: 0 };
    if (FUNNEL_TYPES.includes(d.type)) s[d.type]++;
    sessions.set(d.sidHash, s);
  }
  const comPageview = [...sessions.values()].filter(s => s.pageview > 0);
  const bounces = comPageview.filter(s => s.pageview === 1 && s.simulation === 0 && s.whatsapp_click === 0).length;
  return {
    visitors: visitors.size,
    pageViews: pageviews.length,
    sessions: comPageview.length,
    bounceRate: comPageview.length ? Math.round(bounces / comPageview.length * 1000) / 10 : null,
  };
}

// Percentual sobre o total da própria tabela (soma das contagens das
// linhas), somando ~100%. Antes o denominador era o total de visitantes
// únicos: quem visitou 4 páginas contava 100% em cada uma e a tabela
// somava 200%+, confuso na tela. A contagem por linha segue sendo
// visitantes únicos daquele valor.
function dimensionRows(docs, keyFn, limit = 20) {
  const porValor = new Map();
  for (const d of docs) {
    if (d.type !== 'pageview') continue;
    const valor = keyFn(d);
    if (valor === null || valor === undefined || valor === '') continue;
    if (!porValor.has(valor)) porValor.set(valor, new Set());
    const vk = visitorKey(d);
    if (vk) porValor.get(valor).add(vk);
  }
  const linhas = [...porValor.entries()]
    .map(([value, set]) => ({ value, visitors: set.size, pct: 0 }))
    .sort((a, b) => b.visitors - a.visitors || String(a.value).localeCompare(String(b.value)));
  const totalTabela = linhas.reduce((s, r) => s + r.visitors, 0);
  for (const r of linhas) {
    r.pct = totalTabela > 0 ? Math.round(r.visitors / totalTabela * 1000) / 10 : 0;
  }
  return linhas.slice(0, limit);
}

// Janela atual [fromTs,toTs] e anterior [prevFromTs,prevToTs] em ISO.
// granularity 'day' (bucket AAAA-MM-DD) ou 'hour' (bucket ISO da hora, UTC).
function aggregateAnalytics(docs, { fromTs, toTs, prevFromTs, prevToTs, now, code = 'todos', site = 'todos', granularity = 'day', resetAt = null }) {
  const filtrados = applyMetricsReset(docs, resetAt).filter(d => d && d.ts && (code === 'todos' || d.code === code) && eventMatchesSite(d, site));
  const atual = filtrados.filter(d => d.ts >= fromTs && d.ts <= toTs);
  const anterior = filtrados.filter(d => d.ts >= prevFromTs && d.ts <= prevToTs);
  const metrics = windowMetrics(atual);
  const previous = windowMetrics(anterior);

  const limiteOnline = new Date(new Date(now).getTime() - 5 * 60 * 1000).toISOString();
  const online = new Set(filtrados.filter(d => d.ts >= limiteOnline).map(d => d.sidHash || d.vidHash).filter(Boolean));

  const buckets = new Map();
  for (const d of atual) {
    if (d.type !== 'pageview') continue;
    const bucket = granularity === 'hour' ? d.ts.slice(0, 13) : d.ts.slice(0, 10);
    if (!buckets.has(bucket)) buckets.set(bucket, { bucket, pageViews: 0, visitorsSet: new Set() });
    const b = buckets.get(bucket);
    b.pageViews++;
    const vk = visitorKey(d);
    if (vk) b.visitorsSet.add(vk);
  }
  const series = [...buckets.values()]
    .sort((a, b) => a.bucket.localeCompare(b.bucket))
    .map(b => ({ bucket: b.bucket, visitors: b.visitorsSet.size, pageViews: b.pageViews }));

  const utmRows = [];
  for (const param of ['source', 'medium', 'campaign']) {
    for (const row of dimensionRows(atual, d => d.utm?.[param])) {
      utmRows.push({ param: `utm_${param}`, ...row });
    }
  }
  utmRows.sort((a, b) => b.visitors - a.visitors);
  // A tabela UTM mistura os três parâmetros: percentual recalculado sobre
  // o total da tabela combinada, para somar ~100% como as demais.
  const totalUtm = utmRows.reduce((s, r) => s + r.visitors, 0);
  for (const r of utmRows) {
    r.pct = totalUtm > 0 ? Math.round(r.visitors / totalUtm * 1000) / 10 : 0;
  }

  return {
    ...metrics,
    onlineNow: online.size,
    previous,
    series,
    dimensions: {
      pages: dimensionRows(atual, d => d.page || '/'),
      referrers: dimensionRows(atual, d => d.referrer || 'direto'),
      utm: utmRows.slice(0, 20),
      countries: dimensionRows(atual, d => d.country || '—'),
      devices: dimensionRows(atual, d => d.device || 'Outro'),
      browsers: dimensionRows(atual, d => d.browser || 'Outro'),
      os: dimensionRows(atual, d => d.os || 'Outro'),
    },
  };
}

// Linhas do funil por código a partir dos eventos brutos (janela 24h).
function funnelRowsFromRaw(docs, { fromTs, toTs, resetAt = null, site = 'todos' }) {
  const rows = Object.fromEntries(EVENT_CODES.map(code => [code, emptyRow(code)]));
  for (const d of applyMetricsReset(docs, resetAt)) {
    if (!d || d.ts < fromTs || d.ts > toTs || !rows[d.code] || !eventMatchesSite(d, site)) continue;
    if (FUNNEL_TYPES.includes(d.type)) rows[d.code][d.type]++;
  }
  const list = EVENT_CODES.map(code => rows[code]);
  const totals = { pageview: 0, simulation: 0, whatsapp_click: 0 };
  for (const row of list) for (const type of FUNNEL_TYPES) totals[type] += row[type];
  return { rows: list, totals };
}

// CORS restrito ao site público (config/eventos). Retorna true se é preflight.
function applySiteCors(req, res) {
  // Vary: Origin SEMPRE, mesmo sem Origin na requisicao: sem isso a CDN
  // podia guardar a resposta de uma requisicao sem Origin (sem
  // Access-Control-Allow-Origin) e servi-la ao site, que entao falhava no
  // CORS e ficava no padrao embutido mesmo com a config publicada.
  res.setHeader('Vary', 'Origin');
  if (req.headers?.origin === SITE_ORIGIN) {
    res.setHeader('Access-Control-Allow-Origin', SITE_ORIGIN);
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.setHeader('Access-Control-Max-Age', '86400');
  }
  return req.method === 'OPTIONS';
}

// Mensagens amigaveis (pt-BR) para os codigos de erro da API do painel.
// A tela nunca mostra o codigo cru (ex.: "site_admin_failed").
const SITE_ADMIN_ERROR_MESSAGES = {
  site_admin_failed: 'Não consegui carregar os dados do painel agora. Tente de novo em instantes.',
  site_admin_not_configured: 'O painel do site ainda não está configurado no servidor.',
  unauthorized: 'Sua sessão expirou. Faça login de novo para usar o painel do site.',
  forbidden: 'Este painel é só do dono do CRM.',
  app_check_required: 'A verificação de segurança (App Check) não foi confirmada. Atualize a página do CRM e tente de novo.',
  method_not_allowed: 'Requisição inválida para o painel do site.',
  invalid_json: 'Requisição inválida para o painel do site.',
  unknown_action: 'Ação desconhecida no painel do site.',
  invalid_days: 'Período inválido.',
  invalid_period: 'Período inválido. Confira o período e as datas do intervalo personalizado.',
  invalid_code: 'Código de origem inválido.',
  invalid_site: 'Site/página inválido.',
  confirmation_required: 'Publicação exige confirmação explícita.',
  reset_confirmation_required: 'Para zerar as métricas, digite ZERAR na confirmação.',
  invalid_history_id: 'Versão do histórico inválida.',
  history_not_found: 'Versão do histórico não encontrada.',
};
function siteAdminErrorMessage(error) {
  return SITE_ADMIN_ERROR_MESSAGES[error] || 'Algo deu errado no painel do site. Tente de novo em instantes.';
}

export {
  SITE_ADMIN_ERROR_MESSAGES, siteAdminErrorMessage,
  SITE_ORIGIN, PRICE_DEFAULTS_URL, EVENT_TYPES, EVENT_CODES, BUTTONS, SITE_FILTERS, SIMULE_PAGE,
  normalizeSiteFilter, isSimulePage, eventMatchesSite, leadMatchesSite, metaCodeMatchesSite,
  LIMITS, applySiteCors,
  SITE_CONFIG_CACHE_CONTROL, configsEqual, panelState,
  defaultConfig, validateConfig, validateEvent, isValidDateStr,
  aggregateFunnel, dailySeries, countConfigChanges, summarizeChanges,
  aggregateAnalytics, funnelRowsFromRaw, FUNNEL_TYPES,
  METRICS_RESET_CONFIRM_TEXT, metricsResetConfirmationOk, metricsResetCutoff, applyMetricsReset,
};
