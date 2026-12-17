import crypto from 'node:crypto';

export const SALE_STATUSES = new Set(['convertido', 'implantado', 'vendido']);
const clean = (v, max = 300) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const digits = (v) => String(v ?? '').replace(/\D/g, '');
const sha256 = (v) => crypto.createHash('sha256').update(String(v).trim().toLowerCase()).digest('hex');
const normText = (v) => clean(v, 120).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z]/g, '');

export function parseMoney(value) {
  if (typeof value === 'number') return Number.isFinite(value) && value > 0 ? Math.round(value * 100) / 100 : null;
  const raw = clean(value, 60).replace(/[^\d,.-]/g, '');
  if (!raw) return null;
  const normalized = raw.includes(',')
    ? raw.replace(/\./g, '').replace(',', '.')
    : raw;
  const n = Number(normalized);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null;
}

export function hasMetaConsent(record = {}) {
  return record.consentimentoLgpd === true
    || record.consentimento_lgpd === true
    || clean(record.consentimento_lgpd).toLowerCase() === 'sim'
    || record.metaConsentimento === true
    || clean(record.cookie_consent).toLowerCase() === 'accepted'
    || clean(record.cookieConsent).toLowerCase() === 'accepted';
}

export function buildPurchaseEvent(record = {}, { now = new Date() } = {}) {
  const status = clean(record.status, 60).toLowerCase();
  if (!SALE_STATUSES.has(status)) return { error: 'not_sale_status' };
  if (!hasMetaConsent(record)) return { error: 'consent_required' };

  const recordId = clean(record.id || record.recordId || record.numeroProposta, 120);
  if (!recordId) return { error: 'record_id_required' };

  const email = clean(record.email || record.emailTitular, 160).toLowerCase();
  let phone = digits(record.telefone || record.telefoneTitular || record.whatsapp).replace(/^0+/, '');
  if ((phone.length === 10 || phone.length === 11) && !phone.startsWith('55')) phone = '55' + phone;
  const name = clean(record.nome || record.nomeTitular, 160);
  const names = name.toLowerCase().replace(/[^\p{L}\s]/gu, '').split(/\s+/).filter(Boolean);
  const city = clean(record.cidade, 100);
  const uf = clean(record.uf, 2).toLowerCase();
  const value = parseMoney(record.valor ?? record.valorComDesconto ?? record.valorSemDesconto ?? record.valorProposta);

  const userData = {
    ...(/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) ? { em: [sha256(email)] } : {}),
    ...(phone.length >= 12 && phone.length <= 13 ? { ph: [sha256(phone)] } : {}),
    ...(names[0] ? { fn: [sha256(names[0])] } : {}),
    ...(names.length > 1 ? { ln: [sha256(names.slice(1).join(' '))] } : {}),
    ...(city ? { ct: [sha256(normText(city))] } : {}),
    ...(uf.length === 2 ? { st: [sha256(uf)] } : {}),
    country: [sha256('br')],
    external_id: [sha256(recordId)],
  };
  if (!userData.em && !userData.ph) return { error: 'contact_required' };

  const eventId = 'purchase_' + crypto.createHash('sha256').update(recordId).digest('hex').slice(0, 40);
  const occurred = record.dataImplantacao || record.dataVenda || record.updatedAt;
  const occurredDate = occurred ? new Date(occurred) : now;
  const eventTime = Math.floor((Number.isNaN(occurredDate.getTime()) ? now : occurredDate).getTime() / 1000);

  return {
    event: {
      event_name: 'Purchase',
      event_time: eventTime,
      event_id: eventId,
      action_source: 'system_generated',
      user_data: userData,
      custom_data: {
        event_source: 'crm',
        order_id: recordId,
        content_name: clean(record.planoEscolhido || record.produto || 'Plano de saúde', 200),
        content_category: clean(record.status, 60),
        ...(clean(record.codigoAnuncio || record.codigo, 80) ? { content_ids: [clean(record.codigoAnuncio || record.codigo, 80)] } : {}),
        ...(value ? { value, currency: 'BRL' } : {}),
      },
    },
  };
}

export async function sendPurchaseToMeta(record, { env = process.env, fetchImpl = fetch, now = new Date() } = {}) {
  const built = buildPurchaseEvent(record, { now });
  if (built.error) return { configured: Boolean(env.META_CAPI_ACCESS_TOKEN), sent: false, reason: built.error };
  const token = env.META_CAPI_ACCESS_TOKEN || '';
  const pixelId = env.META_PIXEL_ID || '1109561711811511';
  if (!token) return { configured: false, sent: false, reason: 'missing_token', event_id: built.event.event_id };
  const testEvent = Boolean(env.META_CAPI_TEST_EVENT_CODE);
  const response = await fetchImpl(`https://graph.facebook.com/v21.0/${encodeURIComponent(pixelId)}/events`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      data: [built.event],
      access_token: token,
      ...(testEvent ? { test_event_code: env.META_CAPI_TEST_EVENT_CODE } : {}),
    }),
    signal: AbortSignal.timeout(5000),
  });
  const data = await response.json().catch(() => ({}));
  const eventsReceived = Number(data.events_received);
  const sent = response.ok && (!Number.isFinite(eventsReceived) || eventsReceived >= 1);
  // Diagnóstico sem dado pessoal/token. test_event=true denuncia
  // META_CAPI_TEST_EVENT_CODE esquecido (não entra em produção).
  console[sent ? 'info' : 'warn'](JSON.stringify({
    event: 'capi_purchase', sent, meta_status: response.status, event_id: built.event.event_id,
    events_received: Number.isFinite(eventsReceived) ? eventsReceived : null,
    fbtrace_id: data.fbtrace_id || null, test_event: testEvent,
    error_code: data.error?.code ?? null, error_subcode: data.error?.error_subcode ?? null,
  }));
  return { configured: true, sent, event_id: built.event.event_id, metaStatus: response.status, ...(sent ? {} : { reason: 'meta_rejected' }) };
}
