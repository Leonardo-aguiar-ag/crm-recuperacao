import { buildStageEvent, sendStageToMeta, hasMetaConsent, parseMoney } from './meta-capi.js';

export const SALE_STATUSES = new Set(['convertido', 'implantado', 'vendido']);
export { hasMetaConsent, parseMoney };

export function buildPurchaseEvent(record = {}, opts = {}) {
  const status = String(record.status || '').trim().toLowerCase();
  if (!SALE_STATUSES.has(status)) return { error: 'not_sale_status' };
  return buildStageEvent(record, 'venda', opts);
}

export async function sendPurchaseToMeta(record, opts = {}) {
  const status = String(record.status || '').trim().toLowerCase();
  if (!SALE_STATUSES.has(status)) {
    return { configured: Boolean((opts.env || process.env).META_CAPI_ACCESS_TOKEN), sent: false, reason: 'not_sale_status' };
  }
  return sendStageToMeta(record, 'venda', opts);
}
