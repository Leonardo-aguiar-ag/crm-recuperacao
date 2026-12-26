// Webhook TikTok Leads -> CRM (26/12/2026): assinatura oficial/token,
// trava de conta/formulário, dedupe por lead_id e por telefone, status
// existente nunca sobrescrito, fail-closed sem segredo.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  assinaturaTiktokValida, extrairLeads, createTiktokLeadWebhookHandler,
  ADVERTISER_PADRAO, PAGE_PADRAO,
} from '../lib/tiktok-lead-webhook.js';

const SECRET = 'segredo-teste-tiktok';
const TOKEN = 'token-generico-teste';
const AGORA = new Date('2026-12-26T19:55:00.000Z');

function payloadOficial({ leadId = 'lead-1', pageId = PAGE_PADRAO,
  advertiserId = ADVERTISER_PADRAO, telefone = '+55 11 98765-4321' } = {}) {
  return {
    object: 1,
    entry: [{
      changes: [{
        field: 'lead',
        value: {
          lead_id: leadId, advertiser_id: advertiserId, page_id: pageId,
          field_data: [
            { name: 'nome', values: ['Maria Teste'] },
            { name: 'whatsapp', values: [telefone] },
            { name: 'cidade', values: ['São Paulo/SP'] },
            { name: 'quais idades entrariam no plano?', values: ['34, 32 e 5 anos'] },
            { name: 'você tem cnpj ou mei?', values: ['Sim, tenho CNPJ/MEI'] },
          ],
        },
      }],
    }],
  };
}

function fakeDb(inicial = {}) {
  const docs = new Map(Object.entries(inicial));
  return {
    docs,
    async getDoc(path) { return docs.get(path) || null; },
    async query(colecao, { where } = {}) {
      return [...docs.entries()]
        .filter(([path, data]) => path.startsWith(colecao + '/')
          && data[where.field] === where.value)
        .map(([path, data]) => ({ id: path.split('/')[1], data }));
    },
    async commit(writes) {
      for (const w of writes) {
        if (w.currentDocument?.exists === false && docs.has(w.path)) {
          const e = new Error('already_exists'); e.status = 409; throw e;
        }
      }
      for (const w of writes) {
        if (w.updateMask) docs.set(w.path, { ...(docs.get(w.path) || {}), ...w.data });
        else docs.set(w.path, w.data);
      }
    },
  };
}

function fakeRes() {
  return {
    statusCode: 0, headers: {}, body: '',
    setHeader(k, v) { this.headers[k] = v; },
    status(c) { this.statusCode = c; return this; },
    send(b) { this.body = b; return this; },
  };
}
const sendJson = (res, status, body) => {
  res.statusCode = status; res.body = JSON.stringify(body); return res;
};

function handlerCom(db, envExtra = {}) {
  return createTiktokLeadWebhookHandler({
    env: {
      TIKTOK_WEBHOOK_SECRET: SECRET, TIKTOK_LEAD_WEBHOOK_TOKEN: TOKEN,
      CRM_LEAD_OWNER_UID: 'dono1', ...envExtra,
    },
    createDb: () => db, sendJson,
    now: () => AGORA,
    pushLeadNovo: async () => {},
  });
}

function reqAssinado(payload, { ts = Math.floor(AGORA.getTime() / 1000), secret = SECRET } = {}) {
  const raw = JSON.stringify(payload);
  const s = crypto.createHmac('sha256', secret).update(`${ts}.`).update(raw).digest('hex');
  return {
    method: 'POST', url: '/api/tiktok-lead-webhook', query: {},
    headers: { 'tiktok-signature': `t=${ts},s=${s}` },
    rawBody: Buffer.from(raw), body: payload,
  };
}

test('extrai lead oficial com cidade/idades/CNPJ do formulário', () => {
  const [lead] = extrairLeads(payloadOficial());
  assert.equal(lead.nome, 'Maria Teste');
  assert.equal(lead.telefone, '5511987654321');
  assert.equal(lead.cidade, 'São Paulo');
  assert.equal(lead.uf, 'SP');
  assert.equal(lead.idades, '34, 32 e 5 anos');
  assert.equal(lead.cnpjMei, 'Sim, tenho CNPJ/MEI');
});

test('assinatura válida cria lead Em Atendimento origem TikTok', async () => {
  const db = fakeDb();
  const res = fakeRes();
  await handlerCom(db)(reqAssinado(payloadOficial()), res);
  assert.equal(res.statusCode, 200);
  assert.equal(JSON.parse(res.body).criados, 1);
  const lead = db.docs.get('leads/tiktok_5511987654321');
  assert.equal(lead.status, 'Em Atendimento');
  assert.equal(lead.fonte, 'Tráfego Pago · TikTok');
  assert.equal(lead.cidade, 'São Paulo');
  assert.match(lead.obs, /Idades: 34, 32 e 5 anos/);
  assert.match(lead.obs, /CNPJ\/MEI: Sim/);
});

test('reentrega do mesmo lead_id não duplica', async () => {
  const db = fakeDb();
  const handler = handlerCom(db);
  await handler(reqAssinado(payloadOficial()), fakeRes());
  const res = fakeRes();
  await handler(reqAssinado(payloadOficial()), res);
  assert.equal(JSON.parse(res.body).duplicados, 1);
  assert.equal([...db.docs.keys()].filter(k => k.startsWith('leads/')).length, 1);
});

test('telefone já no CRM atualiza sem rebaixar status', async () => {
  const db = fakeDb({
    'leads/existente': {
      nome: 'Maria', searchTelefone: '5511987654321', status: 'Em Negociação',
      organizationId: 'dono1', userId: 'dono1', historico: [], obs: '',
    },
  });
  const res = fakeRes();
  await handlerCom(db)(reqAssinado(payloadOficial({ leadId: 'lead-2' })), res);
  assert.equal(JSON.parse(res.body).atualizados, 1);
  const lead = db.docs.get('leads/existente');
  assert.equal(lead.status, 'Em Negociação');
  assert.equal(lead.cidade, 'São Paulo');
  assert.match(lead.obs, /TikTok Ads:/);
});

test('assinatura inválida e replay velho recusam 401', async () => {
  const db = fakeDb();
  const ruim = fakeRes();
  await handlerCom(db)(reqAssinado(payloadOficial(), { secret: 'errado' }), ruim);
  assert.equal(ruim.statusCode, 401);
  const velho = fakeRes();
  const tsVelho = Math.floor(AGORA.getTime() / 1000) - 3600;
  await handlerCom(db)(reqAssinado(payloadOficial(), { ts: tsVelho }), velho);
  assert.equal(velho.statusCode, 401);
  assert.equal(db.docs.size, 0);
  assert.equal(assinaturaTiktokValida(Buffer.from('{}'), 't=1,s=abc', SECRET, AGORA.getTime()), false);
});

test('sem segredo nem token configurado: 503 fail-closed', async () => {
  const handler = createTiktokLeadWebhookHandler({
    env: { CRM_LEAD_OWNER_UID: 'dono1' },
    createDb: () => fakeDb(), sendJson, now: () => AGORA,
  });
  const res = fakeRes();
  await handler(reqAssinado(payloadOficial()), res);
  assert.equal(res.statusCode, 503);
});

test('token genérico aceita payload plano Zapier/Make', async () => {
  const db = fakeDb();
  const payload = {
    lead_id: 'zap-1', nome: 'João', whatsapp: '11987654321',
    cidade: 'Campinas', uf: 'SP', idades: '40 anos', cnpj: 'Não tenho',
  };
  const res = fakeRes();
  await handlerCom(db)({
    method: 'POST', url: '/api/tiktok-lead-webhook', query: {},
    headers: { authorization: `Bearer ${TOKEN}` },
    rawBody: Buffer.from(JSON.stringify(payload)), body: payload,
  }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(JSON.parse(res.body).criados, 1);
  assert.equal(db.docs.get('leads/tiktok_5511987654321').cidade, 'Campinas');
});

test('outro formulário/conta é ignorado; telefone inválido também', async () => {
  const db = fakeDb();
  const handler = handlerCom(db);
  const outro = fakeRes();
  await handler(reqAssinado(payloadOficial({ pageId: '999' })), outro);
  assert.equal(JSON.parse(outro.body).ignorados, 1);
  const invalido = fakeRes();
  await handler(reqAssinado(payloadOficial({ leadId: 'lead-x', telefone: '123' })), invalido);
  assert.equal(JSON.parse(invalido.body).ignorados, 1);
  assert.equal([...db.docs.keys()].filter(k => k.startsWith('leads/')).length, 0);
});
