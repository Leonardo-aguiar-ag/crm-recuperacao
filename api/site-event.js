// POST /api/site-event — eventos anônimos do site Hapvida (funil + analytics).
// Body: {type:'pageview'|'simulation'|'whatsapp_click'|'heartbeat',
//        code:'SM1'|'NT1'|'CALC1'|'RMKT1'|'organico', page, referrer,
//        utm:{source,medium,campaign}, device, browser, os, vid, sid}
// Grava: contador diário site_events_daily/{AAAA-MM-DD}_{code} (heartbeat não
// entra) + evento bruto anônimo em site_events_raw com vid/sid apenas como
// hash SHA-256. País vem do header geo da Vercel (x-vercel-ip-country).
// Nunca grava IP nem user-agent bruto. O site ignora erros desta chamada.
import crypto from 'node:crypto';
import { createFirestoreClient } from '../lib/firestore-rest.js';
import { applySiteCors, validateEvent } from '../lib/site-config.js';

const sendJson = (res, status, body) =>
  res.status(status).setHeader('Content-Type', 'application/json; charset=utf-8').send(JSON.stringify(body));

const hashId = value => value ? crypto.createHash('sha256').update(value).digest('hex') : null;

// Evita tentar criar site_meta/events a cada evento na mesma instância.
let metaKnown = false;

export default async function handler(req, res) {
  if (applySiteCors(req, res)) return res.status(204).send('');
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'method_not_allowed' });

  let payload = req.body;
  if (typeof payload === 'string') {
    try { payload = JSON.parse(payload); } catch { return sendJson(res, 400, { ok: false, error: 'invalid_json' }); }
  }
  const event = validateEvent(payload || {});
  if (event.error) return sendJson(res, 400, { ok: false, error: event.error });

  const db = createFirestoreClient();
  if (!db) return sendJson(res, 503, { ok: false, error: 'events_not_configured' });

  const countryHeader = String(req.headers['x-vercel-ip-country'] || '').toUpperCase();
  const country = /^[A-Z]{2}$/.test(countryHeader) ? countryHeader : null;
  const now = new Date();
  const ts = now.toISOString();
  const date = ts.slice(0, 10); // dia em UTC
  const raw = {
    ts, date, type: event.type, code: event.code, page: event.page,
    referrer: event.referrer, utm: event.utm, device: event.device,
    browser: event.browser, os: event.os, country,
    vidHash: hashId(event.vid), sidHash: hashId(event.sid),
  };
  const writes = [{ path: `site_events_raw/${crypto.randomUUID()}`, data: raw }];
  if (event.type !== 'heartbeat') {
    writes.push({
      path: `site_events_daily/${date}_${event.code}`,
      data: { date, code: event.code, updatedAt: ts },
      updateMask: ['date', 'code', 'updatedAt'],
      increments: { [event.type]: 1 },
    });
  }
  try {
    await db.commit(writes);
    if (!metaKnown) {
      // Primeira coleta: marca quando a contagem começou (não sobrescreve).
      await db.createDocIfAbsent('site_meta/events', { startedAt: ts });
      metaKnown = true;
    }
    return sendJson(res, 200, { ok: true });
  } catch (error) {
    console.error('site-event:', error.message);
    return sendJson(res, 503, { ok: false, error: 'events_unavailable' });
  }
}
