// Webhook Meta WhatsApp -> CRM (25/12/2026): verificação, assinatura,
// referral/campanha, dedupe por message.id e por telefone, qualquer
// primeira mensagem cria lead (sem sinal = origem a confirmar),
// status existente nunca é sobrescrito.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  assinaturaValida, extrairMensagens, normalizarWaId,
  createMetaWhatsappWebhookHandler,
} from '../lib/meta-whatsapp-webhook.js';

const APP_SECRET = 'segredo-app-meta-teste';
const VERIFY = 'token-verificacao-teste';

function payloadMeta({ id = 'wamid.1', from = '5511987654321', nome = 'Maria Teste',
  texto = 'Olá, quero simular (SM1)', referral = true } = {}) {
  return {
    object: 'whatsapp_business_account',
    entry: [{
      id: '123',
      changes: [{
        field: 'messages',
        value: {
          messaging_product: 'whatsapp',
          metadata: { phone_number_id: '999', display_phone_number: '5511934152666' },
          contacts: [{ profile: { name: nome }, wa_id: from }],
          messages: [{
            from, id, timestamp: '1766700000', type: 'text',
            text: { body: texto },
            ...(referral ? {
              referral: {
                source_url: 'https://fb.me/abc', source_id: '120248468615120292',
                source_type: 'ad', headline: 'MEI/CNPJ: Smart Up', body: '75% OFF',
                ctwa_clid: 'clid-teste',
              },
            } : {}),
          }],
        },
      }],
    }],
  };
}

function fakeDb(inicial = {}) {
  const docs = new Map(Object.entries(inicial));
  const commits = [];
  return {
    docs, commits,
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
      commits.push(writes);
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
  return createMetaWhatsappWebhookHandler({
    env: {
      META_WHATSAPP_VERIFY_TOKEN: VERIFY, META_APP_SECRET: APP_SECRET,
      CRM_LEAD_OWNER_UID: 'dono1', ...envExtra,
    },
    createDb: () => db, sendJson,
    now: () => new Date('2026-12-25T21:00:00.000Z'),
    pushLeadNovo: async () => {},
  });
}

function reqPost(payload, { assinatura = true, segredo = APP_SECRET } = {}) {
  const raw = JSON.stringify(payload);
  return {
    method: 'POST', url: '/api/meta-whatsapp-webhook', query: {},
    headers: assinatura ? {
      'x-hub-signature-256': 'sha256='
        + crypto.createHmac('sha256', segredo).update(raw).digest('hex'),
    } : {},
    rawBody: Buffer.from(raw), body: payload,
  };
}

test('verificação GET devolve challenge só com token certo', async () => {
  const handler = handlerCom(fakeDb());
  const ok = fakeRes();
  await handler({
    method: 'GET', headers: {}, query: {
      'hub.mode': 'subscribe', 'hub.verify_token': VERIFY, 'hub.challenge': '12345',
    },
  }, ok);
  assert.equal(ok.statusCode, 200);
  assert.equal(ok.body, '12345');
  const ruim = fakeRes();
  await handler({
    method: 'GET', headers: {}, query: {
      'hub.mode': 'subscribe', 'hub.verify_token': 'errado', 'hub.challenge': '12345',
    },
  }, ruim);
  assert.equal(ruim.statusCode, 403);
});

test('assinatura aceita segredo com espaço/quebra/aspas (colado na Vercel)', () => {
  const corpo = JSON.stringify(payloadMeta());
  const sig = 'sha256=' + crypto.createHmac('sha256', APP_SECRET).update(corpo).digest('hex');
  assert.equal(assinaturaValida(corpo, sig, `  ${APP_SECRET}\n`), true);
  assert.equal(assinaturaValida(corpo, sig, `"${APP_SECRET}"`), true);
  assert.equal(assinaturaValida(corpo, sig, `'${APP_SECRET}'`), true);
});

test('assinatura HMAC obrigatória e fail-closed sem segredo', async () => {
  assert.equal(assinaturaValida('abc', 'sha256=x', ''), false);
  const db = fakeDb();
  const res = fakeRes();
  await handlerCom(db)(reqPost(payloadMeta(), { assinatura: false }), res);
  assert.equal(res.statusCode, 401);
  assert.equal(db.docs.size, 0);
});

test('extrai mensagem com referral e campanha do código', () => {
  const [msg] = extrairMensagens(payloadMeta());
  assert.equal(msg.telefone, '5511987654321');
  assert.equal(msg.nome, 'Maria Teste');
  assert.equal(msg.campanha, 'SM1');
  assert.equal(msg.referral.sourceId, '120248468615120292');
  assert.equal(normalizarWaId('244923359890'), '244923359890');
  assert.equal(normalizarWaId('123'), '');
});

test('lead novo nasce Em Atendimento com campanha e push; reentrega não duplica', async () => {
  const db = fakeDb();
  const handler = handlerCom(db);
  const res = fakeRes();
  await handler(reqPost(payloadMeta()), res);
  assert.equal(res.statusCode, 200);
  const lead = db.docs.get('leads/meta_wa_5511987654321');
  assert.ok(lead);
  assert.equal(lead.status, 'Em Atendimento');
  assert.equal(lead.nome, 'Maria Teste');
  assert.equal(lead.campanha, 'SM1');
  assert.equal(lead.origem, 'Tráfego Pago');
  assert.equal(lead.responsavelId, 'dono1');
  const res2 = fakeRes();
  await handler(reqPost(payloadMeta()), res2);
  assert.equal(JSON.parse(res2.body).duplicados, 1);
  assert.equal(lead.historico.length, 1);
});

test('telefone já no CRM só atualiza, sem reabrir status', async () => {
  const db = fakeDb({
    'leads/lead-existente': {
      nome: 'Maria', searchTelefone: '11987654321', telefone: '11987654321',
      status: 'Perfil Inválido', organizationId: 'dono1', historico: [],
    },
  });
  const res = fakeRes();
  await handlerCom(db)(reqPost(payloadMeta({ id: 'wamid.2' })), res);
  assert.equal(JSON.parse(res.body).atualizados, 1);
  assert.equal(db.docs.has('leads/meta_wa_5511987654321'), false);
  const lead = db.docs.get('leads/lead-existente');
  assert.equal(lead.status, 'Perfil Inválido');
  assert.equal(lead.campanha, 'SM1');
  assert.equal(lead.historico.length, 1);
});

test('sem referral e sem código cria lead origem a confirmar (não perde o cliente)', async () => {
  const db = fakeDb();
  const res = fakeRes();
  await handlerCom(db)(reqPost(payloadMeta({ id: 'wamid.3', referral: false, texto: 'oi' })), res);
  const body = JSON.parse(res.body);
  assert.equal(body.criados, 1);
  assert.equal(body.ignorados, 0);
  const lead = db.docs.get('leads/meta_wa_5511987654321');
  assert.ok(lead);
  assert.equal(lead.status, 'Em Atendimento');
  assert.equal(lead.origem, 'A confirmar');
  assert.equal(lead.campanha, '');
  assert.equal(lead.origemEvidencia, 'meta-sem-referral-sem-codigo');
  const evento = [...db.docs.values()].find(d => d.resultado);
  assert.equal(evento.resultado, 'criado-origem-a-confirmar');
});

test('standby sem referral só com emoji cria lead a confirmar (caso Paulo sm1-15)', async () => {
  const db = fakeDb();
  const base = payloadMeta({
    id: 'wamid.paulo', from: '5511945499424', nome: 'Paulo',
    texto: '❤️❤️', referral: false,
  });
  const v = base.entry[0].changes[0].value;
  const payload = {
    object: 'whatsapp_business_account',
    entry: [{ id: '123', changes: [{ field: 'standby', value: {
      messaging_product: 'whatsapp', metadata: v.metadata,
      standby: { contacts: v.contacts, messages: v.messages },
    } }] }],
  };
  const res = fakeRes();
  await handlerCom(db)(reqPost(payload), res);
  assert.equal(res.statusCode, 200);
  assert.equal(JSON.parse(res.body).criados, 1);
  const lead = db.docs.get('leads/meta_wa_5511945499424');
  assert.ok(lead);
  assert.equal(lead.nome, 'Paulo');
  assert.equal(lead.origem, 'A confirmar');
  assert.equal(lead.campanha, '');
  assert.match(lead.historico[0].texto, /origem a confirmar/);
});

test('áudio sem código em messages cria lead a confirmar com tipo no histórico', async () => {
  const db = fakeDb();
  const payload = payloadMeta({ id: 'wamid.audio', referral: false });
  const msg = payload.entry[0].changes[0].value.messages[0];
  msg.type = 'audio';
  delete msg.text;
  msg.audio = { id: 'media1', mime_type: 'audio/ogg' };
  const res = fakeRes();
  await handlerCom(db)(reqPost(payload), res);
  assert.equal(JSON.parse(res.body).criados, 1);
  const lead = db.docs.get('leads/meta_wa_5511987654321');
  assert.equal(lead.origemEvidencia, 'meta-sem-referral-sem-codigo');
  assert.match(lead.historico[0].texto, /\[áudio\]/);
  assert.equal(lead.ultimaMensagemPreview, '[áudio]');
});

test('código AMP1 na mensagem qualifica campanha AMP1', async () => {
  const db = fakeDb();
  const res = fakeRes();
  await handlerCom(db)(reqPost(payloadMeta({
    id: 'wamid.amp1', referral: false,
    texto: 'Olá! Quero simular o plano empresarial (AMP1)',
  })), res);
  assert.equal(JSON.parse(res.body).criados, 1);
  const lead = db.docs.get('leads/meta_wa_5511987654321');
  assert.equal(lead.campanha, 'AMP1');
  assert.equal(lead.origem, 'Tráfego Pago');
  assert.equal(lead.origemEvidencia, 'meta-codigo-mensagem');
});

test('referral.source_id conhecido mapeia campanha mesmo sem código no texto', async () => {
  const db = fakeDb();
  const payload = payloadMeta({ id: 'wamid.sourceid', texto: 'quero saber mais' });
  const ref = payload.entry[0].changes[0].value.messages[0].referral;
  ref.headline = 'Plano de saúde'; ref.body = 'Simule agora';
  const res = fakeRes();
  await handlerCom(db)(reqPost(payload), res);
  assert.equal(JSON.parse(res.body).criados, 1);
  const lead = db.docs.get('leads/meta_wa_5511987654321');
  assert.equal(lead.campanha, 'SM1');
  assert.equal(lead.origemEvidencia, 'meta-referral');
});

test('assinatura aceita o segundo segredo configurado', async () => {
  const db = fakeDb();
  const handler = handlerCom(db, {
    META_APP_SECRET: 'segredo-velho-desatualizado',
    META_WHATSAPP_APP_SECRET: APP_SECRET,
  });
  const res = fakeRes();
  await handler(reqPost(payloadMeta({ id: 'wamid.segundo' })), res);
  assert.equal(res.statusCode, 200);
  assert.equal(JSON.parse(res.body).criados, 1);
  const resRuim = fakeRes();
  await handler(reqPost(payloadMeta({ id: 'wamid.terceiro' }),
    { segredo: 'segredo-que-nao-esta-na-vercel' }), resRuim);
  assert.equal(resRuim.statusCode, 401);
});

test('statuses da Meta são ignorados', async () => {
  const db = fakeDb();
  const payload = payloadMeta();
  payload.entry[0].changes[0].value.messages = [];
  payload.entry[0].changes[0].value.statuses = [{ id: 'wamid.1', status: 'delivered' }];
  const res = fakeRes();
  await handlerCom(db)(reqPost(payload), res);
  assert.equal(JSON.parse(res.body).criados, 0);
});

test('sem referral mas com código SM1 na mensagem cria lead (caso Regina)', async () => {
  const db = fakeDb();
  const res = fakeRes();
  await handlerCom(db)(reqPost(payloadMeta({
    id: 'wamid.regina', from: '5516991227131', nome: 'Regina Celia',
    texto: 'Olá! Quero simular o Hapvida Smart Up (SM1-15)', referral: false,
  })), res);
  assert.equal(res.statusCode, 200);
  assert.equal(JSON.parse(res.body).criados, 1);
  const lead = db.docs.get('leads/meta_wa_5516991227131');
  assert.ok(lead);
  assert.equal(lead.campanha, 'SM1');
  assert.equal(lead.origemEvidencia, 'meta-codigo-mensagem');
  assert.equal(lead.status, 'Em Atendimento');
});

test('campo standby (shape real value.standby.messages) cria lead com referral', async () => {
  const db = fakeDb();
  const base = payloadMeta({ id: 'wamid.standby', texto: 'Quero simular meu plano' });
  const v = base.entry[0].changes[0].value;
  const payload = {
    object: 'whatsapp_business_account',
    entry: [{ id: '123', changes: [{ field: 'standby', value: {
      messaging_product: 'whatsapp', metadata: v.metadata,
      standby: { contacts: v.contacts, messages: v.messages },
    } }] }],
  };
  const res = fakeRes();
  await handlerCom(db)(reqPost(payload), res);
  assert.equal(res.statusCode, 200);
  assert.equal(JSON.parse(res.body).criados, 1);
  const lead = db.docs.get('leads/meta_wa_5511987654321');
  assert.ok(lead);
  assert.equal(lead.status, 'Em Atendimento');
  assert.equal(lead.origemEvidencia, 'meta-referral');
});

test('phone_number_id trocado na env não descarta lead do 2666 (display confere)', async () => {
  const db = fakeDb();
  const res = fakeRes();
  await handlerCom(db, { META_WHATSAPP_PHONE_NUMBER_ID: 'id-trocado' })(
    reqPost(payloadMeta({ id: 'wamid.display' })), res);
  assert.equal(JSON.parse(res.body).criados, 1);
});

test('echo standby (value.standby.message_echoes) registra diagnóstico', async () => {
  const db = fakeDb();
  const payload = {
    object: 'whatsapp_business_account',
    entry: [{ id: '123', changes: [{ field: 'standby', value: {
      messaging_product: 'whatsapp',
      metadata: { phone_number_id: '999', display_phone_number: '5511934152666' },
      standby: { message_echoes: [{
        id: 'wamid.echo-standby', timestamp: '1766700000',
        message: { to: '5511987654321', type: 'text', text: { body: 'saudação' } },
      }] },
    } }] }],
  };
  const res = fakeRes();
  await handlerCom(db)(reqPost(payload), res);
  assert.equal(res.statusCode, 200);
  const eventos = [...db.docs.values()];
  assert.equal(eventos.length, 1);
  assert.equal(eventos[0].resultado, 'echo');
  assert.equal(eventos[0].campo, 'standby');
});

test('echo do app registra evento de diagnóstico e não cria lead', async () => {
  const db = fakeDb();
  const payload = {
    object: 'whatsapp_business_account',
    entry: [{
      id: '123',
      changes: [{
        field: 'smb_message_echoes',
        value: {
          messaging_product: 'whatsapp',
          metadata: { phone_number_id: '999' },
          message_echoes: [{
            from: '5511934152666', to: '5516991227131', id: 'wamid.echo1',
            timestamp: '1766700000', type: 'text', text: { body: 'oi' },
          }],
        },
      }],
    }],
  };
  const res = fakeRes();
  await handlerCom(db)(reqPost(payload), res);
  assert.equal(res.statusCode, 200);
  assert.equal(JSON.parse(res.body).criados, 0);
  const eventos = [...db.docs.entries()].filter(([k]) => k.startsWith('meta_whatsapp_events/'));
  assert.equal(eventos.length, 1);
  assert.equal(eventos[0][1].resultado, 'echo');
  assert.equal([...db.docs.keys()].filter(k => k.startsWith('leads/')).length, 0);
});

test('erro real do Firestore retorna 502, precondition vira duplicado', async () => {
  const dbErro = fakeDb();
  dbErro.commit = async () => {
    const e = new Error('firestore_http_400: Invalid argument');
    e.status = 400; e.firestoreStatus = 'INVALID_ARGUMENT'; throw e;
  };
  const resErro = fakeRes();
  await handlerCom(dbErro)(reqPost(payloadMeta({ id: 'wamid.erro' })), resErro);
  assert.equal(resErro.statusCode, 502);

  const dbDup = fakeDb();
  dbDup.commit = async () => {
    const e = new Error('firestore_http_400: Document already exists');
    e.status = 400; e.firestoreStatus = 'FAILED_PRECONDITION'; throw e;
  };
  const resDup = fakeRes();
  await handlerCom(dbDup)(reqPost(payloadMeta({ id: 'wamid.dup' })), resDup);
  assert.equal(resDup.statusCode, 200);
  assert.equal(JSON.parse(resDup.body).duplicados, 1);
});
