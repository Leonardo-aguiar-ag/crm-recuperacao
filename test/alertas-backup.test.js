import test from 'node:test';
import assert from 'node:assert/strict';
import { hasValidServerSecret } from '../lib/server-secret.js';
import { alertKey, diaFortaleza, filterNewAlerts, whatsappAlertsMessage } from '../lib/meta-alerts-whatsapp.js';
import { createMetaAlertsHandler } from '../api/meta-alerts.js';
import {
  collectBackup, isWeeklyDay, readBackupStatus, restoreBackupData,
  retentionPlan, runBackup,
} from '../lib/backup-crm.js';
import { createBackupHandler } from '../api/backup-crm.js';

// ---------- fakes ----------
function fakeRes() {
  return {
    statusCode: null, body: null, headers: {},
    setHeader(k, v) { this.headers[k] = v; return this; },
    status(code) { this.statusCode = code; return this; },
    send(text) { this.body = JSON.parse(text); return this; },
  };
}
const req = (over = {}) => ({ method: 'GET', headers: {}, query: {}, ...over });

function fakeDb(docs = {}, collections = {}) {
  const store = new Map(Object.entries(docs));
  return {
    store,
    async getDoc(path) { return store.has(path) ? structuredClone(store.get(path)) : null; },
    async setDoc(path, data) { store.set(path, structuredClone(data)); },
    async commit(writes) {
      for (const w of writes) {
        if (w.delete) store.delete(w.path);
        else store.set(w.path, structuredClone(w.data));
      }
    },
    async query(collection, { where = null, limit = 300, offset = 0 } = {}) {
      let rows = (collections[collection] || []).map(r => ({ id: r.id, data: { ...r } }));
      for (const r of rows) delete r.data.id;
      if (where) rows = rows.filter(r => r.data[where.field] === where.value);
      return rows.slice(offset, offset + limit);
    },
  };
}

function fakeBlob(existing = []) {
  const files = new Map(existing.map(p => [p, 'x']));
  return {
    files,
    async put(pathname, body, opts) {
      assert.equal(opts.access, 'private');
      files.set(pathname, body);
      return { pathname };
    },
    async list({ prefix }) {
      return { blobs: [...files.keys()].filter(p => p.startsWith(prefix)).map(pathname => ({ pathname })) };
    },
    async del(paths) { for (const p of [].concat(paths)) files.delete(p); },
  };
}

// ---------- segredo de servidor ----------
test('segredo: fail-closed sem variável, aceita Bearer e x-crm-secret', () => {
  const env = { CRM_ALERTS_SECRET: 'segredo-teste-com-mais-de-32-caracteres' };
  assert.equal(hasValidServerSecret(req({ headers: { authorization: 'Bearer segredo-teste-com-mais-de-32-caracteres' } }), ['CRM_ALERTS_SECRET'], env), true);
  assert.equal(hasValidServerSecret(req({ headers: { 'x-crm-secret': 'segredo-teste-com-mais-de-32-caracteres' } }), ['CRM_ALERTS_SECRET'], env), true);
  assert.equal(hasValidServerSecret(req({ headers: { authorization: 'Bearer errado' } }), ['CRM_ALERTS_SECRET'], env), false);
  assert.equal(hasValidServerSecret(req({ headers: { authorization: 'Bearer segredo-teste-com-mais-de-32-caracteres' } }), ['CRM_ALERTS_SECRET'], {}), false);
  assert.equal(hasValidServerSecret(req(), ['CRM_ALERTS_SECRET'], env), false);
  // Auditoria: segredo configurado curto (<32) é recusado mesmo conferindo.
  const envCurto = { CRM_ALERTS_SECRET: 'curto-demais' };
  assert.equal(hasValidServerSecret(
    req({ headers: { authorization: 'Bearer curto-demais' } }), ['CRM_ALERTS_SECRET'], envCurto), false);
  const exato32 = 'x'.repeat(32);
  assert.equal(hasValidServerSecret(
    req({ headers: { authorization: `Bearer ${exato32}` } }),
    ['CRM_ALERTS_SECRET'], { CRM_ALERTS_SECRET: exato32 }), true);
});

// ---------- dedupe + mensagem ----------
test('dedupe: mesmo alerta+conta+campanha não repete no mesmo dia; poda velhos', () => {
  const alerta = { type: 'campanha-sem-conversa', accountSlot: 1, campaignName: 'CALC1 Site', severity: 'media', title: 'T', detail: 'D' };
  const outro = { ...alerta, campaignName: 'SM1' };
  const estado = { sent: { [alertKey(alerta)]: '2026-12-15', 'velho|1|': '2026-12-01' } };
  const { novos, repetidos, estado: novo } = filterNewAlerts([alerta, outro], estado, '2026-12-15');
  assert.deepEqual(novos, [outro]);
  assert.equal(repetidos.length, 1);
  assert.equal(novo.sent[alertKey(outro)], '2026-12-15');
  assert.equal(novo.sent['velho|1|'], undefined);
  // No dia seguinte volta a ser novo.
  assert.equal(filterNewAlerts([alerta], novo, '2026-12-16').novos.length, 1);
});

test('mensagem WhatsApp: curta, em português, null sem alerta novo', () => {
  assert.equal(whatsappAlertsMessage([], { days: 7 }), null);
  const msg = whatsappAlertsMessage([
    { severity: 'alta', title: 'Conta 1: gasto sem conversa', detail: 'R$ 80,00 gastos e nenhuma conversa.' },
  ], { days: 7 });
  assert.match(msg, /Alertas Campanhas Meta \(últimos 7 dias\)/);
  assert.match(msg, /gasto sem conversa/);
  assert.match(msg, /aba Campanhas Meta do CRM/);
});

test('dia Fortaleza e dia semanal (segunda)', () => {
  assert.equal(diaFortaleza(new Date('2026-12-15T02:30:00Z')), '2026-12-14'); // 23:30 do dia 14
  assert.equal(isWeeklyDay(new Date('2026-12-14T12:00:00Z')), true); // segunda 14/12/2026
  assert.equal(isWeeklyDay(new Date('2026-12-15T12:00:00Z')), false);
});

// ---------- endpoint de alertas ----------
const metaFetchFake = async url => {
  const u = String(url);
  if (u.includes('fields=name')) return { ok: true, json: async () => ({ name: 'Conta Hapvida' }) };
  // Insights: gasto sem conversa na conta (dispara gasto-sem-conversa).
  return {
    ok: true,
    json: async () => ({
      data: [{
        date_start: '2026-12-14', campaign_id: '1', campaign_name: 'CALC1 site',
        spend: '80', impressions: '1000', clicks: '10', actions: [],
      }],
    }),
  };
};

test('endpoint alertas: sem segredo 401; com segredo avalia, dedupe no 2º acesso', async () => {
  const db = fakeDb({ 'site_meta/meta_alerts': { thresholds: {} } });
  const handler = createMetaAlertsHandler({
    env: {
      CRM_ALERTS_SECRET: 's3-segredo-de-teste-com-32-mais-caracteres', CRM_LEAD_OWNER_UID: 'dono1',
      META_ADS_ACCESS_TOKEN: 'token-fake', META_AD_ACCOUNT_ID: '123456789',
    },
    createDb: () => db,
    fetchImpl: metaFetchFake,
    requireUser: async () => { throw Object.assign(new Error('x'), { statusCode: 401 }); },
    now: () => new Date('2026-12-15T15:00:00Z'),
  });

  let res = fakeRes();
  await handler(req(), res);
  assert.equal(res.statusCode, 401);

  res = fakeRes();
  await handler(req({ headers: { 'x-crm-secret': 'errado' } }), res);
  assert.equal(res.statusCode, 401);

  res = fakeRes();
  await handler(req({ headers: { 'x-crm-secret': 's3-segredo-de-teste-com-32-mais-caracteres' } }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.ok, true);
  assert.ok(res.body.newAlerts.some(a => a.type === 'gasto-sem-conversa'));
  assert.ok(res.body.newAlerts.some(a => a.type === 'conta-desconectada')); // conta 2
  assert.match(res.body.message, /Alertas Campanhas Meta/);
  assert.ok(!JSON.stringify(res.body).includes('token-fake'));

  // Segunda chamada no mesmo dia: tudo suprimido, mensagem null.
  res = fakeRes();
  await handler(req({ headers: { authorization: 'Bearer s3-segredo-de-teste-com-32-mais-caracteres' } }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.newAlerts.length, 0);
  assert.equal(res.body.message, null);
  assert.ok(res.body.suppressedToday >= 2);
});

// ---------- backup ----------
const dono = 'dono1';
function dbComDados() {
  return fakeDb(
    {
      'site_config/published': { version: 3, config: { precos: {} } },
      'site_meta/meta_alerts': { thresholds: { spendNoConversation: 30 } },
      'site_meta/events': { startedAt: '2026-12-14T00:00:00Z' },
      [`usuarios/${dono}`]: { nome: 'Léo', role: 'admin', organizationId: dono },
    },
    {
      clients: [{ id: 'c1', userId: dono, nome: 'Cliente Um' }, { id: 'c2', userId: 'outro', nome: 'Não entra' }],
      leads: [{ id: 'l1', userId: dono, nome: 'Lead Um', status: 'Proposta enviada' }],
      tarefas: [{ id: 't1', userId: dono, titulo: 'Ligar' }],
      site_config_history: [{ id: 'v3', version: 3, config: {} }],
    },
  );
}

test('backup: coleta só do dono + painel/limiares, grava privado, status sem dado pessoal', async () => {
  const db = dbComDados();
  const blob = fakeBlob([`backups/${dono}/manual-antigo.json`]);
  const result = await runBackup({ db, blob, ownerUid: dono, now: new Date('2026-12-15T06:00:00Z') });
  assert.equal(result.ok, true);
  assert.equal(result.counts.clients, 1);
  assert.equal(result.counts.leads, 1);
  assert.ok(result.sizeBytes > 0);
  const gravado = [...blob.files.keys()].find(p => p.includes('/auto/diario-2026-12-15'));
  assert.ok(gravado);
  const conteudo = JSON.parse(blob.files.get(gravado));
  assert.equal(conteudo.dados.clients[0].nome, 'Cliente Um');
  assert.equal(conteudo.painel['site_meta/meta_alerts'].thresholds.spendNoConversation, 30);
  assert.ok(!JSON.stringify(conteudo).includes('Não entra'));
  // Backup manual fora de auto/ intocado.
  assert.ok(blob.files.has(`backups/${dono}/manual-antigo.json`));
  const status = await readBackupStatus(db);
  assert.ok(status.lastSuccessAt);
  assert.equal(status.files, undefined);
  assert.ok(!JSON.stringify(status).includes('Cliente Um'));
});

test('backup: segunda-feira gera cópia semanal', async () => {
  const blob = fakeBlob();
  await runBackup({ db: dbComDados(), blob, ownerUid: dono, now: new Date('2026-12-14T06:00:00Z') });
  assert.ok([...blob.files.keys()].some(p => p.includes('/auto/semanal-2026-12-14')));
});

test('retenção: mantém 14 diários + 4 semanais, apaga excedentes só de auto/', async () => {
  const existentes = [];
  for (let d = 1; d <= 20; d++) existentes.push(`backups/${dono}/auto/diario-2026-11-${String(d).padStart(2, '0')}.json`);
  for (let d = 1; d <= 6; d++) existentes.push(`backups/${dono}/auto/semanal-2026-10-${String(d).padStart(2, '0')}.json`);
  existentes.push(`backups/${dono}/manual.json`);
  const plan = retentionPlan(existentes.map(pathname => ({ pathname })), dono);
  assert.equal(plan.keep.length, 18);
  assert.equal(plan.remove.length, 8);
  assert.ok(!plan.remove.includes(`backups/${dono}/manual.json`));

  const blob = fakeBlob(existentes);
  const result = await runBackup({ db: dbComDados(), blob, ownerUid: dono, now: new Date('2026-12-15T06:00:00Z') });
  assert.equal(result.retention.kept, 18);
  assert.ok(blob.files.has(`backups/${dono}/manual.json`));
});

test('restauração simulada: dry-run não grava; real grava por id e preserva acesso', async () => {
  const { backup } = await collectBackup(dbComDados(), dono);
  const destino = fakeDb({ [`usuarios/${dono}`]: { nome: 'Atual', role: 'admin', organizationId: dono } });

  const dry = await restoreBackupData(backup, { db: destino, ownerUid: dono, dryRun: true });
  assert.equal(dry.counts.clients, 1);
  assert.equal(await destino.getDoc('clients/c1'), null);

  const real = await restoreBackupData(backup, { db: destino, ownerUid: dono });
  assert.ok(real.totalWrites >= 4);
  assert.equal((await destino.getDoc('clients/c1')).userId, dono);
  assert.equal((await destino.getDoc('site_meta/meta_alerts')).thresholds.spendNoConversation, 30);
  const usuario = await destino.getDoc(`usuarios/${dono}`);
  assert.equal(usuario.role, 'admin'); // acesso não muda na restauração
  await assert.rejects(() => restoreBackupData({ nope: 1 }, { db: destino, ownerUid: dono }), /invalid_backup_format/);
});

test('endpoint backup: sem segredo 401; cron (Bearer CRON_SECRET) roda; status enxuto', async () => {
  const db = dbComDados();
  const blob = fakeBlob();
  const handler = createBackupHandler({
    env: { CRON_SECRET: 'cron-segredo-de-teste-com-32-mais-caracteres', CRM_LEAD_OWNER_UID: dono },
    createDb: () => db,
    blob,
    requireUser: async () => { throw Object.assign(new Error('x'), { statusCode: 401 }); },
    now: () => new Date('2026-12-15T06:00:00Z'),
  });

  let res = fakeRes();
  await handler(req({ query: { action: 'run' } }), res);
  assert.equal(res.statusCode, 401);
  assert.equal(blob.files.size, 0);

  res = fakeRes();
  await handler(req({ query: { action: 'run' }, headers: { authorization: 'Bearer cron-segredo-de-teste-com-32-mais-caracteres' } }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.files, undefined);
  assert.ok(!JSON.stringify(res.body).includes('Cliente Um'));
  assert.equal(blob.files.size, 1);

  res = fakeRes();
  await handler(req({ query: { action: 'status' }, headers: { authorization: 'Bearer cron-segredo-de-teste-com-32-mais-caracteres' } }), res);
  assert.equal(res.statusCode, 200);
  assert.ok(res.body.status.lastSuccessAt);
  assert.ok(!JSON.stringify(res.body).includes('Cliente Um'));
});

test('dono logado sem App Check (Brave) acessa alertas e backup; estranho não', async () => {
  const alertas = createMetaAlertsHandler({
    env: { CRM_LEAD_OWNER_UID: dono },
    createDb: () => fakeDb({ 'site_meta/meta_alerts': { thresholds: {} } }),
    fetchImpl: metaFetchFake,
    requireUser: async () => ({ uid: dono }),
    now: () => new Date('2026-12-15T15:00:00Z'),
  });
  let res = fakeRes(); await alertas(req(), res);
  assert.equal(res.statusCode, 200);

  const backup = createBackupHandler({
    env: { CRM_LEAD_OWNER_UID: dono },
    createDb: () => fakeDb(),
    blob: fakeBlob(),
    requireUser: async () => ({ uid: dono }),
  });
  res = fakeRes(); await backup(req({ query: { action: 'status' } }), res);
  assert.equal(res.statusCode, 200);

  const estranho = createBackupHandler({
    env: { CRM_LEAD_OWNER_UID: dono },
    createDb: () => fakeDb(),
    blob: fakeBlob(),
    requireUser: async () => ({ uid: 'outra-pessoa' }),
  });
  res = fakeRes(); await estranho(req({ query: { action: 'status' } }), res);
  assert.equal(res.statusCode, 401);
});
