// Quota Firestore Spark (15/12/2026: 50k/50k leituras, 429): cache de
// 5 min nas leituras do painel/site-config e ultimo dado bom em erro.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createSiteAdminHandler } from '../api/site-admin.js';
import { createSiteConfigHandler } from '../api/site-config.js';
import { SITE_CONFIG_CACHE_CONTROL } from '../lib/site-config.js';

const DONO = 'uid-leonardo';
function fakeRes() {
  return { statusCode: null, headers: {}, body: null,
    status(c) { this.statusCode = c; return this; },
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; return this; },
    send(b) { this.body = b; return this; }, json() { return JSON.parse(this.body); } };
}

test('auto-refresh do painel e 5 min, nao 30s', () => {
  const modulo = readFileSync(new URL('../modules/crm-site-hapvida.js', import.meta.url), 'utf8');
  assert.match(modulo, /AUTO_INTERVALO_MS = 5 \* 60 \* 1000/);
  assert.match(SITE_CONFIG_CACHE_CONTROL, /s-maxage=300/);
});

test('funnel repetido usa cache: 1 leitura por fonte em 5 min', async () => {
  let leituras = 0;
  const db = {
    async getDoc() { leituras++; return null; },
    async query() { leituras++; return []; },
    async setDoc() {}, async commit() {},
  };
  const admin = createSiteAdminHandler({
    requireUser: async () => ({ uid: DONO, email: 'dono@exemplo.com' }),
    createDb: () => db, fetchDefaults: async () => null, ownerUid: DONO,
  });
  for (let i = 0; i < 5; i++) {
    const res = fakeRes();
    await admin({ method: 'POST', headers: {}, body: { action: 'funnel', days: 30, code: 'todos' } }, res);
    assert.equal(res.statusCode, 200);
  }
  assert.equal(leituras, 3); // daily + raw + meta, uma vez so
});

test('site-config cacheia e degrada com ultimo dado bom em 429', async () => {
  let leituras = 0; let falhar = false;
  const db = { async getDoc() {
    leituras++;
    if (falhar) throw new Error('firestore_http_429');
    return { version: 2, publishedAt: '2026-12-15T12:40:48Z',
      config: { banner: null, campaign: { discount75Enabled: true, endsAt: '2026-12-31', label: '75% OFF' },
        texts: {}, testimonials: null, prices: null } };
  } };
  const handler = createSiteConfigHandler({ createDb: () => db });
  const get = async () => { const r = fakeRes(); await handler({ method: 'GET', headers: {} }, r); return r.json(); };
  assert.equal((await get()).version, 2);
  assert.equal((await get()).version, 2);
  assert.equal(leituras, 1);
  falhar = true;
  assert.equal((await get()).version, 2); // cache vigente, sem nova leitura
  assert.equal(leituras, 1);
});
