// CRM -> Google Ads: conversao offline (uploadClickConversions) por
// etapa, caminho gclid + consentimento especifico (29/12/2026).
//
// Politica de saude do Google: remarketing de visitantes e proibido
// (personalized advertising / health). Por isso:
// - consent.adPersonalization = DENIED sempre (nunca remarketing);
// - nunca CPF, plano, operadora, rede, carencia ou dado de saude;
// - sem e-mail/telefone (enhanced conversions for leads exigiria
//   consentimento proprio + conversion action configurada; nao usar
//   sem ordem/configuracao expressa);
// - so gclid + etapa + horario + (venda) valor + orderId de dedupe.
//
// Envio real fica atras de env (fail-closed): sem
// GOOGLE_ADS_OFFLINE_ENABLED=true e sem credencial da API, a etapa
// entra na fila (fila_google_ads, id deterministico = dedupe) como
// 'pendente_config' e nada sai. Ver docs/GOOGLE-ADS-OFFLINE.md.
import crypto from 'node:crypto';

export const GOOGLE_ADS_CUSTOMER_ID = '6789714813'; // 678-971-4813
export const GOOGLE_ADS_GTM_ID = 'GTM-WBPWZJH8';
export const GOOGLE_ADS_TAG_ID = 'AW-18661034297';
export const GOOGLE_ADS_CONVERSION_ACTION_ID = '7965783792';
export const GOOGLE_STAGES = {
  triagem: { stamp: 'triagemCompletaEm' },
  proposta: { stamp: 'propostaEnviadaEm' },
  venda: { stamp: 'vendaEm' },
};
export const GOOGLE_CONSENTIMENTO_FONTES = ['cookie-site', 'whatsapp-triagem', 'site-planos'];
export const GOOGLE_CONSENTIMENTO_VERSOES = [
  'google-cookie-v1-20261229', 'google-whatsapp-v1-20261229', 'google-planos-v1-20261229',
];
export const GOOGLE_CONSENTIMENTO_CAMPOS = [
  'googleConsentimento', 'googleConsentimentoEm', 'googleConsentimentoFonte',
  'googleConsentimentoTextoVersao', 'googleConsentimentoRevogadoEm',
];

const clean = (v, max = 300) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

// gclid: token opaco do clique. Formato estrito p/ nao gravar PII
// (e-mail/telefone/CPF nao casam: sem @, sem espacos, minimo 10).
export function sanitizeGclid(v) {
  const s = clean(v, 255);
  return /^[A-Za-z0-9._-]{10,255}$/.test(s) && !/^\d{10,14}$/.test(s) ? s : '';
}
export function gclidDoRegistro(record = {}) {
  return sanitizeGclid(record.gclid || record.googleAds?.gclid || record.quiz?.gclid);
}

function dataValida(v) {
  const s = clean(v, 40);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:?\d{2})?$/.test(s)) return '';
  const t = Date.parse(s);
  if (!Number.isFinite(t) || t > Date.now() + 24 * 3600 * 1000) return '';
  return new Date(t).toISOString();
}

// Consentimento especifico Google: tupla completa registrada.
// Cookie generico/LGPD nao autoriza; nao/revogacao barra tudo.
export function hasGoogleConsent(record = {}) {
  if (!record || record.googleConsentimento !== true) return false;
  return GOOGLE_CONSENTIMENTO_FONTES.includes(clean(record.googleConsentimentoFonte, 40))
    && GOOGLE_CONSENTIMENTO_VERSOES.includes(clean(record.googleConsentimentoTextoVersao, 60))
    && Boolean(dataValida(record.googleConsentimentoEm))
    && !clean(record.googleConsentimentoRevogadoEm, 40);
}

// Patch a partir de payload do site (planos.html/quiz): so decisao
// explicita google_consent=accepted|rejected (ou consentimento_google).
export function patchGoogleConsentimento(payload = {}, { fonte = 'site-planos', agoraIso = new Date().toISOString() } = {}) {
  const bruto = clean(payload.google_consent ?? payload.consentimento_google ?? payload.googleConsent, 20).toLowerCase();
  const fonteOk = GOOGLE_CONSENTIMENTO_FONTES.includes(fonte) ? fonte : 'site-planos';
  const versao = fonteOk === 'cookie-site' ? 'google-cookie-v1-20261229'
    : fonteOk === 'whatsapp-triagem' ? 'google-whatsapp-v1-20261229' : 'google-planos-v1-20261229';
  if (['accepted', 'sim', 'true', '1'].includes(bruto)) {
    return {
      googleConsentimento: true, googleConsentimentoEm: agoraIso,
      googleConsentimentoFonte: fonteOk, googleConsentimentoTextoVersao: versao,
      googleConsentimentoRevogadoEm: '',
    };
  }
  if (['rejected', 'nao', 'não', 'false', '0'].includes(bruto)) {
    return {
      googleConsentimento: false, googleConsentimentoEm: agoraIso,
      googleConsentimentoFonte: fonteOk, googleConsentimentoTextoVersao: versao,
      googleConsentimentoRevogadoEm: agoraIso,
    };
  }
  return {};
}

function parseMoney(value) {
  if (typeof value === 'number') return Number.isFinite(value) && value > 0 ? Math.round(value * 100) / 100 : null;
  const raw = clean(value, 60).replace(/[^\d,.-]/g, '');
  if (!raw) return null;
  const n = Number(raw.includes(',') ? raw.replace(/\./g, '').replace(',', '.') : raw);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null;
}

// Formato exigido pela Google Ads API: "yyyy-mm-dd hh:mm:ss+|-hh:mm".
export function formatoDataConversao(date) {
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) return '';
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} `
    + `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}+00:00`;
}

export function orderIdGoogle(recordId, stage) {
  return `google_${stage}_` + crypto.createHash('sha256').update(String(recordId)).digest('hex').slice(0, 40);
}

export function buildOfflineConversion(record = {}, stage, { now = new Date(), env = process.env } = {}) {
  const def = GOOGLE_STAGES[stage];
  if (!def) return { error: 'invalid_stage' };
  if (!hasGoogleConsent(record)) return { error: 'consent_required' };
  const gclid = gclidDoRegistro(record);
  if (!gclid) return { error: 'gclid_required' };
  const recordId = clean(record.id || record.recordId, 160);
  if (!recordId) return { error: 'record_id_required' };
  const occurredRaw = record[def.stamp]
    || (stage === 'venda' ? (record.dataImplantacao || record.dataVenda) : null)
    || record.updatedAt;
  const occurred = occurredRaw ? new Date(occurredRaw) : now;
  const valid = Number.isNaN(occurred.getTime()) ? now : occurred;
  const quando = new Date(Math.min(valid.getTime(), now.getTime()));
  // Janela de upload do clique: 90 dias da captura do gclid (quando
  // conhecida). Fora disso o Google rejeita; nao enfileirar lixo.
  const capturadoEm = dataValida(record.gclidCapturadoEm || record.googleAds?.capturadoEm);
  if (capturadoEm && quando.getTime() - Date.parse(capturadoEm) > 90 * 24 * 3600 * 1000) {
    return { error: 'click_too_old' };
  }
  const customerId = clean(env.GOOGLE_ADS_CUSTOMER_ID, 20).replace(/\D/g, '') || GOOGLE_ADS_CUSTOMER_ID;
  const actionId = clean(env.GOOGLE_ADS_CONVERSION_ACTION_ID, 20).replace(/\D/g, '')
    || GOOGLE_ADS_CONVERSION_ACTION_ID;
  const value = stage === 'venda'
    ? parseMoney(record.valor ?? record.valorComDesconto ?? record.valorSemDesconto ?? record.valorProposta)
    : null;
  const conversion = {
    gclid,
    conversionAction: `customers/${customerId}/conversionActions/${actionId}`,
    conversionDateTime: formatoDataConversao(quando),
    orderId: orderIdGoogle(recordId, stage),
    consent: { adUserData: 'GRANTED', adPersonalization: 'DENIED' },
    ...(value ? { conversionValue: value, currencyCode: 'BRL' } : {}),
  };
  return { conversion, stage, orderId: conversion.orderId, quandoIso: quando.toISOString() };
}

// Documento da fila (sem PII: sem nome/e-mail/telefone/CPF/plano).
export function buildGoogleQueueDoc(record = {}, stage, { now = new Date(), env = process.env, organizationId = '' } = {}) {
  const built = buildOfflineConversion(record, stage, { now, env });
  if (built.error) return built;
  const iso = now.toISOString();
  return {
    id: built.orderId,
    doc: {
      organizationId: clean(organizationId || record.organizationId || record.userId, 160),
      registroId: clean(record.id || record.recordId, 160),
      etapa: stage,
      status: 'pendente_config',
      conversao: built.conversion,
      conversionName: clean(env.GOOGLE_ADS_CONVERSION_NAME, 120),
      criadoEm: iso, atualizadoEm: iso, enviadoEm: '', tentativas: 0, ultimoErro: '',
    },
    built,
  };
}

// Exportacao manual (fallback sem API): template de importacao
// offline do Google Ads. Exige nome da conversao configurado.
export function googleQueueCsv(docs = [], { conversionName = '' } = {}) {
  const nome = clean(conversionName, 120);
  const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const linhas = [[
    'Google Click ID', 'Conversion Name', 'Conversion Time',
    'Conversion Value', 'Conversion Currency', 'Order ID',
  ].join(',')];
  for (const d of docs) {
    const c = d?.conversao || {};
    if (!c.gclid || !c.conversionDateTime) continue;
    linhas.push([
      esc(c.gclid), esc(clean(d.conversionName, 120) || nome), esc(c.conversionDateTime),
      c.conversionValue ?? '', c.currencyCode || '', esc(c.orderId || d.id || ''),
    ].join(','));
  }
  return linhas.join('\r\n') + '\r\n';
}

export function googleAdsConfig(env = process.env) {
  const enabled = clean(env.GOOGLE_ADS_OFFLINE_ENABLED, 10).toLowerCase() === 'true';
  const missing = [];
  if (!enabled) missing.push('GOOGLE_ADS_OFFLINE_ENABLED=true');
  if (!clean(env.GOOGLE_ADS_DEVELOPER_TOKEN, 200)) missing.push('GOOGLE_ADS_DEVELOPER_TOKEN');
  const hasAccess = Boolean(clean(env.GOOGLE_ADS_ACCESS_TOKEN, 500));
  const oauth = ['GOOGLE_ADS_CLIENT_ID', 'GOOGLE_ADS_CLIENT_SECRET', 'GOOGLE_ADS_REFRESH_TOKEN']
    .filter((k) => !clean(env[k], 500));
  if (!hasAccess && oauth.length) missing.push(...oauth);
  return { enabled, configured: missing.length === 0, missing };
}

async function accessToken(env, fetchImpl) {
  if (clean(env.GOOGLE_ADS_ACCESS_TOKEN, 500)) return env.GOOGLE_ADS_ACCESS_TOKEN;
  const r = await fetchImpl('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      client_id: env.GOOGLE_ADS_CLIENT_ID,
      client_secret: env.GOOGLE_ADS_CLIENT_SECRET,
      refresh_token: env.GOOGLE_ADS_REFRESH_TOKEN,
    }),
    signal: AbortSignal.timeout(8000),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok || !data.access_token) throw new Error('google_ads_oauth_failed');
  return data.access_token;
}

// Envia 1 conversao. Sem config: nao chama rede (mock prova).
export async function sendOfflineConversion(record, stage, { env = process.env, fetchImpl = fetch, now = new Date() } = {}) {
  const built = buildOfflineConversion(record, stage, { now, env });
  if (built.error) return { configured: googleAdsConfig(env).configured, sent: false, stage, reason: built.error };
  const cfg = googleAdsConfig(env);
  if (!cfg.configured) {
    return { configured: false, sent: false, stage, reason: 'missing_config', missing: cfg.missing, orderId: built.orderId };
  }
  const customerId = clean(env.GOOGLE_ADS_CUSTOMER_ID, 20).replace(/\D/g, '') || GOOGLE_ADS_CUSTOMER_ID;
  const apiVersion = /^v\d+$/.test(clean(env.GOOGLE_ADS_API_VERSION, 10)) ? clean(env.GOOGLE_ADS_API_VERSION, 10) : 'v21';
  try {
    const token = await accessToken(env, fetchImpl);
    const loginCustomerId = clean(env.GOOGLE_ADS_LOGIN_CUSTOMER_ID, 20).replace(/\D/g, '');
    const r = await fetchImpl(
      `https://googleads.googleapis.com/${apiVersion}/customers/${customerId}:uploadClickConversions`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
          'developer-token': env.GOOGLE_ADS_DEVELOPER_TOKEN,
          ...(loginCustomerId ? { 'login-customer-id': loginCustomerId } : {}),
        },
        body: JSON.stringify({
          conversions: [built.conversion],
          partialFailure: true,
          validateOnly: clean(env.GOOGLE_ADS_VALIDATE_ONLY, 10).toLowerCase() === 'true',
        }),
        signal: AbortSignal.timeout(10000),
      },
    );
    const data = await r.json().catch(() => ({}));
    const partialError = data.partialFailureError || null;
    const sent = r.ok && !partialError && Array.isArray(data.results) && data.results.length >= 1;
    console[sent ? 'info' : 'warn'](JSON.stringify({
      event: 'google_ads_offline', stage, sent, google_status: r.status,
      order_id: built.orderId, partial_failure: Boolean(partialError),
    }));
    return {
      configured: true, sent, stage, orderId: built.orderId, googleStatus: r.status,
      ...(sent ? {} : { reason: partialError ? 'partial_failure' : 'google_rejected' }),
    };
  } catch {
    console.warn(JSON.stringify({ event: 'google_ads_offline', stage, sent: false, order_id: built.orderId, reason: 'network_error' }));
    return { configured: true, sent: false, stage, orderId: built.orderId, reason: 'network_error' };
  }
}

// Sanitiza a tupla Google num objeto ja copiado por allowlist generica:
// "sim" incompleto sai (preserva gravado na escrita parcial); "nao" fica;
// gclid invalido sai.
export function sanitizarGoogleConsentimento(out) {
  if (!out || typeof out !== 'object') return out;
  if (out.gclid !== undefined) {
    const g = sanitizeGclid(out.gclid);
    if (g) out.gclid = g; else delete out.gclid;
  }
  if (out.googleConsentimento === false) {
    // Revogacao limpa o identificador do clique ja gravado.
    out.gclid = ''; out.gclidCapturadoEm = '';
    out.googleAds = { gclid: '', capturadoEm: '', fonte: '' };
  } else if (out.googleConsentimento === true && !hasGoogleConsent(out)) {
    for (const campo of GOOGLE_CONSENTIMENTO_CAMPOS) delete out[campo];
    delete out.gclid; delete out.gclidCapturadoEm; delete out.googleAds;
  } else if (out.googleConsentimento !== true) {
    // Sem decisao no payload: nao mexe na tupla nem no gclid gravados.
    for (const campo of GOOGLE_CONSENTIMENTO_CAMPOS) delete out[campo];
    delete out.gclid; delete out.gclidCapturadoEm; delete out.googleAds;
  }
  return out;
}
