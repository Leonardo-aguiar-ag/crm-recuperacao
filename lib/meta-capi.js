import crypto from 'node:crypto';
import { hasMetaConsent } from './meta-consentimento.js';

export { hasMetaConsent };

// CRM -> Meta CAPI: sinal qualificado por etapa, nomes padrao neutros.
// Nunca CPF, plano, operadora, rede, carencia ou qualquer dado de saude.
// Consentimento especifico de medicao Meta: tupla completa registrada
// na ficha (sim/data/fonte/versao do aviso) ou cookie aceito no site;
// LGPD generico nao autoriza e nao/revogacao barra (lib/meta-consentimento.js).
export const META_STAGES = {
  triagem: { eventName: 'CompleteRegistration', stamp: 'triagemCompletaEm' },
  proposta: { eventName: 'InitiateCheckout', stamp: 'propostaEnviadaEm' },
  documentos: { eventName: 'SubmitApplication', stamp: 'documentosRecebidosEm' },
  venda: { eventName: 'Purchase', stamp: 'vendaEm' },
};
const clean = (v, max = 300) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const digits = (v) => String(v ?? '').replace(/\D/g, '');
const sha256 = (v) => crypto.createHash('sha256').update(String(v).trim().toLowerCase()).digest('hex');

export function parseMoney(value) {
  if (typeof value === 'number') return Number.isFinite(value) && value > 0 ? Math.round(value * 100) / 100 : null;
  const raw = clean(value, 60).replace(/[^\d,.-]/g, '');
  if (!raw) return null;
  const n = Number(raw.includes(',') ? raw.replace(/\./g, '').replace(',', '.') : raw);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null;
}

export function buildStageEvent(record = {}, stage, { now = new Date() } = {}) {
  const def = META_STAGES[stage];
  if (!def) return { error: 'invalid_stage' };
  if (!hasMetaConsent(record)) return { error: 'consent_required' };
  const recordId = clean(record.id || record.recordId, 120);
  if (!recordId) return { error: 'record_id_required' };

  const email = clean(record.email || record.emailTitular, 160).toLowerCase();
  let phone = digits(record.telefone || record.telefoneTitular || record.whatsapp).replace(/^0+/, '');
  if ((phone.length === 10 || phone.length === 11) && !phone.startsWith('55')) phone = '55' + phone;
  const ctwaClid = clean(record.ctwaClid || record.metaReferral?.ctwaClid || record.metaReferral?.ctwa_clid, 200);
  const userData = {
    ...(/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) ? { em: [sha256(email)] } : {}),
    ...(phone.length >= 12 && phone.length <= 13 ? { ph: [sha256(phone)] } : {}),
    ...(ctwaClid ? { ctwa_clid: ctwaClid, whatsapp_business_account_id: clean(record.whatsappBusinessAccountId || record.wabaId, 40) } : {}),
    country: [sha256('br')],
    external_id: [sha256(recordId)],
  };
  if (!userData.em && !userData.ph && !ctwaClid) return { error: 'contact_required' };

  const occurred = record[def.stamp] || (stage === 'venda' ? (record.dataImplantacao || record.dataVenda) : null) || record.updatedAt;
  const occurredDate = occurred ? new Date(occurred) : now;
  const validDate = Number.isNaN(occurredDate.getTime()) ? now : occurredDate;
  if (now.getTime() - validDate.getTime() > 7 * 24 * 3600 * 1000) return { error: 'event_too_old' };
  const eventTime = Math.floor(Math.min(validDate.getTime(), now.getTime()) / 1000);
  const eventId = `${stage}_` + crypto.createHash('sha256').update(recordId).digest('hex').slice(0, 40);
  // Codigo de campanha/arte validado (sem PII): ajuda a Meta e o CRM.
  const codigo = clean(record.arteCodigo || record.codigoOrigem || record.codigoAnuncio || record.codigo, 40).toLowerCase();
  const codigoOk = /^(sm1|of1|lead1|site1|rmkt1|amp1|nt1|calc1)(-[a-z0-9]{1,12})?$/.test(codigo) ? codigo : '';
  const value = stage === 'venda'
    ? parseMoney(record.valor ?? record.valorComDesconto ?? record.valorSemDesconto ?? record.valorProposta) : null;

  // CTWA/Business Messaging tem lista fixa: triagem=QualifiedLead,
  // venda=Purchase; proposta/documentos nao tem equivalente (nao forcar).
  if (ctwaClid && !['triagem','venda'].includes(stage)) return { error: 'stage_not_supported_ctwa' };
  const wabaId = clean(record.whatsappBusinessAccountId || record.wabaId, 40);
  if (ctwaClid && !/^\d{5,30}$/.test(wabaId)) return { error: 'waba_id_required' };
  return {
    event: {
      event_name: ctwaClid && stage === 'triagem' ? 'QualifiedLead' : def.eventName,
      event_time: eventTime,
      event_id: eventId,
      action_source: ctwaClid ? 'business_messaging' : 'system_generated',
      ...(ctwaClid ? { messaging_channel: 'whatsapp' } : {}),
      user_data: userData,
      custom_data: {
        event_source: 'crm',
        content_category: stage,
        ...(codigoOk ? { content_ids: [codigoOk] } : {}),
        ...(value ? { value, currency: 'BRL' } : {}),
      },
    },
  };
}

export const DEFAULT_WABA_ID = '1167088532317090';

export async function sendStageToMeta(record = {}, stage, { env = process.env, fetchImpl = fetch, now = new Date() } = {}) {
  // WABA: env manda; registro so se tiver valor; campo vazio do documento
  // nao apaga a env. Default = WABA conhecida do numero 2666 (id publico,
  // nao e segredo) p/ CTWA funcionar mesmo sem META_WABA_ID na Vercel.
  const wabaId = clean(env.META_WABA_ID, 40) || clean(record.whatsappBusinessAccountId || record.wabaId, 40) || DEFAULT_WABA_ID;
  const built = buildStageEvent({ ...record, whatsappBusinessAccountId: wabaId }, stage, { now });
  if (built.error) return { configured: Boolean(env.META_CAPI_ACCESS_TOKEN), sent: false, stage, reason: built.error };
  const token = env.META_CAPI_ACCESS_TOKEN || '';
  const pixelId = env.META_PIXEL_ID || '1109561711811511';
  if (!token) return { configured: false, sent: false, stage, reason: 'missing_token', event_id: built.event.event_id };
  const testEvent = Boolean(env.META_CAPI_TEST_EVENT_CODE);
  let response;
  try {
    response = await fetchImpl(`https://graph.facebook.com/v21.0/${encodeURIComponent(pixelId)}/events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        data: [built.event], access_token: token,
        ...(testEvent ? { test_event_code: env.META_CAPI_TEST_EVENT_CODE } : {}),
      }),
      signal: AbortSignal.timeout(5000),
    });
  } catch {
    // Rede/timeout nao derruba a transicao no CRM: sinal fica nao enviado,
    // sem PII no log, e a proxima transicao tenta de novo (dedupe estavel).
    console.warn(JSON.stringify({ event: 'capi_crm_stage', stage, sent: false, meta_status: null, event_id: built.event.event_id, reason: 'network_error' }));
    return { configured: true, sent: false, stage, reason: 'network_error', event_id: built.event.event_id };
  }
  const data = await response.json().catch(() => ({}));
  const eventsReceived = Number(data.events_received);
  const sent = response.ok && (!Number.isFinite(eventsReceived) || eventsReceived >= 1);
  console[sent ? 'info' : 'warn'](JSON.stringify({
    event: 'capi_crm_stage', stage, sent, meta_status: response.status,
    event_id: built.event.event_id,
    events_received: Number.isFinite(eventsReceived) ? eventsReceived : null,
    fbtrace_id: data.fbtrace_id || null, test_event: testEvent,
    error_code: data.error?.code ?? null, error_subcode: data.error?.error_subcode ?? null,
  }));
  return { configured: true, sent, stage, event_id: built.event.event_id, metaStatus: response.status, ...(sent ? {} : { reason: 'meta_rejected' }) };
}
