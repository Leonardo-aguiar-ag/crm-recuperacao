// POST /api/site-event — eventos anônimos do site Hapvida (funil + analytics).
// Body: {type:'pageview'|'simulation'|'whatsapp_click'|'heartbeat',
//        code:'SM1'|'NT1'|'CALC1'|'RMKT1'|'LEAD1'|'SITE1'|'organico', page, referrer,
//        utm:{source,medium,campaign}, device, browser, os, vid, sid}
// Grava: contador diário site_events_daily/{AAAA-MM-DD}_{code} (heartbeat não
// entra) + evento bruto anônimo em site_events_raw com vid/sid apenas como
// hash SHA-256. País vem do header geo da Vercel (x-vercel-ip-country).
// Nunca grava IP nem user-agent bruto. O site ignora erros desta chamada.
//
// Rate-limit em memória (auditoria 15/12/2026): endpoint público sem teto
// queimava quota de escrita do Firestore com flood. Janela fixa de 1 min
// por IP+vid (chave só como hash, IP nunca fica guardado) e um teto maior
// só por IP, para rotação de vid não furar o limite. Teto folgado para
// navegação real (pageview/simulação/clique); heartbeat é amostrado a no
// máximo 1 a cada 20s por IP+vid (a janela "online agora" é de 5 min, não
// perde ninguém) e o excedente responde 200 sem gravar, sem quebrar o site.
import crypto from 'node:crypto';
import { createFirestoreClient } from '../lib/firestore-rest.js';
import { applySiteCors, validateEvent } from '../lib/site-config.js';
import { corpoMuitoGrande, objetoSimples, logSeguranca } from '../lib/http-security.js';

const sendJson = (res, status, body) =>
  res.status(status).setHeader('Content-Type', 'application/json; charset=utf-8').send(JSON.stringify(body));

const hashId = value => value ? crypto.createHash('sha256').update(value).digest('hex') : null;

const JANELA_MS = 60 * 1000;
const TETO_IP_VID = 60; // eventos/min por visitante (navegação real fica bem abaixo)
const TETO_IP = 240; // eventos/min por IP (NAT compartilhado + rotação de vid)
const HEARTBEAT_MIN_MS = 20 * 1000; // amostragem: no máximo 1 heartbeat/20s por IP+vid
const MAX_BUCKETS = 10000;

// Buckets do processo: chave hash -> { inicio, contagem, ultimoHeartbeat }.
// Instância nova (cold start) zera a contagem — limite é proteção de quota,
// não trava de segurança; a CDN/borda continua sendo a primeira linha.
const bucketsModulo = new Map();

function ipDoRequest(req) {
  const forwarded = String(req.headers?.['x-forwarded-for'] || '').split(',')[0].trim();
  return forwarded
    || String(req.headers?.['x-real-ip'] || '').trim()
    || String(req.socket?.remoteAddress || '')
    || 'sem-ip';
}

function podarBuckets(buckets, agoraMs) {
  if (buckets.size <= MAX_BUCKETS) return;
  for (const [chave, bucket] of buckets) {
    if (agoraMs - bucket.inicio >= JANELA_MS && agoraMs - bucket.ultimoHeartbeat >= JANELA_MS) {
      buckets.delete(chave);
    }
  }
  while (buckets.size > MAX_BUCKETS) buckets.delete(buckets.keys().next().value);
}

// Retorna 'ok' | 'amostrado' (heartbeat excedente, não grava) | 'limitado'.
function consumirRateLimit(buckets, req, event, agoraMs) {
  const ip = ipDoRequest(req);
  const chaveVisitante = hashId(`${ip}|${event.vid || ''}`);
  const chaveIp = hashId(`ip|${ip}`);
  const bucketDe = chave => {
    let bucket = buckets.get(chave);
    if (!bucket) {
      bucket = { inicio: agoraMs, contagem: 0, ultimoHeartbeat: 0 };
      buckets.set(chave, bucket);
    }
    if (agoraMs - bucket.inicio >= JANELA_MS) {
      bucket.inicio = agoraMs;
      bucket.contagem = 0;
    }
    return bucket;
  };
  const visitante = bucketDe(chaveVisitante);
  const porIp = bucketDe(chaveIp);
  podarBuckets(buckets, agoraMs);

  if (event.type === 'heartbeat') {
    if (agoraMs - visitante.ultimoHeartbeat < HEARTBEAT_MIN_MS) return 'amostrado';
    // Heartbeat aceito também conta no teto por IP (flood de vid rotativo),
    // mas não no teto do visitante: ele já é amostrado a 3/min.
    if (porIp.contagem >= TETO_IP) return 'limitado';
    visitante.ultimoHeartbeat = agoraMs;
    porIp.contagem++;
    return 'ok';
  }
  if (visitante.contagem >= TETO_IP_VID || porIp.contagem >= TETO_IP) return 'limitado';
  visitante.contagem++;
  porIp.contagem++;
  return 'ok';
}

// Dependências injetáveis para teste; produção usa Firestore/buckets reais.
function createSiteEventHandler({
  createDb = createFirestoreClient,
  buckets = bucketsModulo,
  agora = Date.now,
} = {}) {
  // Evita tentar criar site_meta/events a cada evento na mesma instância.
  let metaKnown = false;

  return async function handler(req, res) {
    if (applySiteCors(req, res)) return res.status(204).send('');
    res.setHeader('Cache-Control', 'no-store');
    if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'method_not_allowed' });

    if (corpoMuitoGrande(req.body, 16 * 1024)) {
      logSeguranca({ evento: 'payload_rejeitado', endpoint: 'site-event', status: 413, motivo: 'corpo_grande' });
      return sendJson(res, 413, { ok: false, error: 'payload_too_large' });
    }
    let payload = req.body;
    if (typeof payload === 'string') {
      try { payload = JSON.parse(payload); } catch { return sendJson(res, 400, { ok: false, error: 'invalid_json' }); }
    }
    if (!objetoSimples(payload)) return sendJson(res, 400, { ok: false, error: 'invalid_payload' });
    const event = validateEvent(payload);
    if (event.error) {
      logSeguranca({ evento: 'payload_rejeitado', endpoint: 'site-event', status: 400, motivo: event.error });
      return sendJson(res, 400, { ok: false, error: event.error });
    }

    const limite = consumirRateLimit(buckets, req, event, agora());
    if (limite === 'amostrado') return sendJson(res, 200, { ok: true, sampled: true });
    if (limite === 'limitado') {
      logSeguranca({ evento: 'rate_limit', endpoint: 'site-event', status: 429, motivo: 'ip_vid' });
      res.setHeader('Retry-After', '60');
      return sendJson(res, 429, {
        ok: false, error: 'rate_limited',
        message: 'Muitos eventos em pouco tempo. Tente de novo em instantes.',
      });
    }

    const db = createDb();
    if (!db) return sendJson(res, 503, { ok: false, error: 'events_not_configured' });

    const countryHeader = String(req.headers['x-vercel-ip-country'] || '').toUpperCase();
    const country = /^[A-Z]{2}$/.test(countryHeader) ? countryHeader : null;
    const now = new Date();
    const ts = now.toISOString();
    const date = ts.slice(0, 10); // dia em UTC
    const raw = {
      ts, date, type: event.type, code: event.code, page: event.page,
      referrer: event.referrer, utm: event.utm, device: event.device,
      browser: event.browser, os: event.os, country, city: event.city, uf: event.uf,
      vidHash: hashId(event.vid), sidHash: hashId(event.sid), button:event.button||null, elapsedSec:event.elapsedSec??null, returning:event.returning===true, variant:event.variant||null, bucket:event.bucket||null, field:event.field||null, depth:event.depth||null, loadMs:event.loadMs??null,
    };
    const writes = [{ path: `site_events_raw/${crypto.randomUUID()}`, data: raw }];
    // Marcador de versao atomico: painel le 1 doc e sabe na hora que ha
    // evento novo, sem esperar TTL de 5 min nem reler historico inteiro.
    writes.push({
      path: 'site_meta/events',
      data: { lastEventAt: ts, ...(event.type !== 'heartbeat' ? { lastFunnelEventAt: ts } : {}) },
      updateMask: event.type === 'heartbeat' ? ['lastEventAt'] : ['lastEventAt', 'lastFunnelEventAt'],
      increments: event.type === 'heartbeat' ? {} : { eventsVersion: 1, funnelVersion: 1 },
    });
    if (event.type !== 'heartbeat') {
      writes.push({
        path: `site_events_daily/${date}_${event.code}`,
        data: { date, code: event.code, updatedAt: ts },
        updateMask: ['date', 'code', 'updatedAt'],
        increments: { [event.type]: 1 },
      });
    }
    try {
      if (!metaKnown) {
        // Primeira coleta: cria marcador sem sobrescrever startedAt/reset.
        await db.createDocIfAbsent('site_meta/events', {
          startedAt: ts, eventsVersion: 0, funnelVersion: 0,
        });
        metaKnown = true;
      }
      await db.commit(writes);
      return sendJson(res, 200, { ok: true });
    } catch (error) {
      console.error('site-event:', error.message);
      return sendJson(res, 503, { ok: false, error: 'events_unavailable' });
    }
  };
}

export { createSiteEventHandler };
export default createSiteEventHandler();
