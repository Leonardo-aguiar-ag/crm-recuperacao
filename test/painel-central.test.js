// Base central CRM + Painel (22/12/2026): conserto de quota (consulta
// escopada por papel, refresh 60s/aba oculta), API /api/painel-crm
// (buscar/ficha/status/nota/tarefa/criar) e regra de nao criar lead
// automatico sem origem comprovada de trafego pago.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { consultasEscopadas, podeLerRegistro } from '../lib/equipe.js';
import { origemComprovada } from '../lib/painel-sync.js';
import {
  validarAcaoPainel, consultasBusca, resumirRegistro, montarLeadManual,
} from '../lib/painel-crm.js';
import { createMetaAlertsHandler } from '../api/meta-alerts.js';

const AGORA = new Date(2026, 11, 22, 16, 30, 0);
const SEGREDO = 'segredo-painel-teste-com-mais-de-32-chars';

test('consultas escopadas: vendedor/supervisor nao leem a base inteira', () => {
  const vend = consultasEscopadas({
    role: 'vendedor', uid: 'vend1', organizationId: 'org', colecao: 'leads',
  });
  assert.ok(vend.length >= 2);
  for (const where of vend) {
    assert.ok(where.some(f => f.field === 'organizationId' && f.value === 'org'));
    assert.ok(where.some(f => ['responsavelId', 'vendedorId'].includes(f.field) && f.value === 'vend1'));
  }
  const sup = consultasEscopadas({
    role: 'supervisor', uid: 'sup1', organizationId: 'org', colecao: 'tarefas',
  });
  assert.ok(sup.some(where => where.some(f => f.field === 'supervisorId')));
  assert.ok(sup.some(where => where.length === 1 && where[0].field === 'userId')); // tarefa pessoal
  const gerente = consultasEscopadas({
    role: 'gerente', uid: 'org', organizationId: 'org', colecao: 'leads',
  });
  assert.equal(gerente.length, 2); // org + legado userId==org
  assert.deepEqual(consultasEscopadas({ role: 'vendedor', uid: '', organizationId: 'org' }), []);
});

test('isolamento: filtro podeLerRegistro continua valendo apos escopo', () => {
  const base = { organizationId: 'org', responsavelId: 'outro', supervisorId: 'supX' };
  const vend = { uid: 'vend1', profile: { role: 'vendedor', status: 'ativo', organizationId: 'org' }, ownerUid: 'org' };
  assert.equal(podeLerRegistro({ ...vend, data: base }), false);
  assert.equal(podeLerRegistro({ ...vend, data: { ...base, responsavelId: 'vend1' } }), true);
  assert.equal(podeLerRegistro({ ...vend, data: { ...base, organizationId: 'outra', responsavelId: 'vend1' } }), false);
  const pendente = { uid: 'vend1', profile: { role: 'vendedor', status: 'pendente', organizationId: 'org' }, ownerUid: 'org' };
  assert.equal(podeLerRegistro({ ...pendente, data: { ...base, responsavelId: 'vend1' } }), false);
});

test('refresh do cliente: 60s e aba oculta nao recarrega', () => {
  const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(html, /document\.hidden/);
  assert.match(html, /ms\|\|60000/);
  const handler = fs.readFileSync(new URL('../lib/equipe-handler.js', import.meta.url), 'utf8');
  assert.match(handler, /consultasEscopadas/);
  assert.match(handler, /_cacheConfigOrg/);
  const rest = fs.readFileSync(new URL('../lib/firestore-rest.js', import.meta.url), 'utf8');
  assert.match(rest, /compositeFilter/);
});

test('origem comprovada: so campanha ou etiqueta de trafego pago', () => {
  assert.equal(origemComprovada({ campaign: 'SM1', labels: [] }), true);
  assert.equal(origemComprovada({ campaign: '', labels: ['Cliente Tráfego pago'] }), true);
  assert.equal(origemComprovada({ campaign: '', labels: ['Em Atendimento'] }), false);
  assert.equal(origemComprovada(null), false);
});

test('validacao das acoes do painel e busca por prefixo', () => {
  assert.equal(validarAcaoPainel({ action: 'buscar', q: 'ana' }).ok, true);
  assert.equal(validarAcaoPainel({ action: 'buscar', q: 'a' }).ok, false);
  assert.equal(validarAcaoPainel({ action: 'status', id: 'x1', status: 'Inventado' }).ok, false);
  assert.equal(validarAcaoPainel({ action: 'criar', nome: 'Ana', telefone: '11964778885' }).ok, true);
  assert.equal(validarAcaoPainel({ action: 'criar', nome: 'Ana', telefone: '123' }).ok, false);
  assert.equal(validarAcaoPainel({ action: 'apagar' }).ok, false);
  const tel = consultasBusca('1196477');
  assert.equal(tel[0].field, 'searchTelefone');
  assert.equal(tel[0].value, '551196477');
  const nome = consultasBusca('Ana Souza');
  assert.equal(nome[0].field, 'searchNome');
  assert.equal(nome[0].value, 'ana souza');
});

test('resumo da ficha nao expoe CPF/e-mail e lead manual nao inventa origem', () => {
  const resumo = resumirRegistro({
    id: 'l1',
    data: {
      nome: 'Ana', telefone: '+5511964778885', cpf: '12345678901',
      email: 'ana@exemplo.com', status: 'Em Negociação', historico: [{ em: 'x', tipo: 't', texto: 'oi' }],
    },
  }, 'lead');
  assert.equal('cpf' in resumo, false);
  assert.equal('email' in resumo, false);
  assert.equal(resumo.telefone, '+5511964778885');
  const manual = montarLeadManual(
    { nome: 'Bia', telefone: '5511988887777', cidade: 'Osasco', campanha: '' }, 'org', AGORA);
  assert.equal(manual.origem, 'Painel WhatsApp');
  assert.equal(manual.codigo, '');
  const comCampanha = montarLeadManual(
    { nome: 'Bia', telefone: '5511988887777', cidade: '', campanha: 'OF1' }, 'org', AGORA);
  assert.equal(comCampanha.origem, 'Tráfego Pago');
});

// ---------- handler com banco fake ----------
function fakeRes() {
  return {
    statusCode: null, body: null, headers: {},
    setHeader(k, v) { this.headers[k] = v; return this; },
    status(code) { this.statusCode = code; return this; },
    send(text) { this.body = JSON.parse(text); return this; },
  };
}
function handlerFake({ env = {}, docs = {} } = {}) {
  const store = new Map(Object.entries(docs).map(([k, v]) => [k, { ...v }]));
  const queries = [];
  const match = (data, f) => {
    const v = data[f.field];
    if (f.op === 'EQUAL') return v === f.value;
    if (f.op === 'GREATER_THAN_OR_EQUAL') return String(v || '') >= f.value;
    if (f.op === 'LESS_THAN') return String(v || '') < f.value;
    return false;
  };
  const db = {
    store, queries,
    async query(collection, { where } = {}) {
      queries.push({ collection, where });
      const filtros = Array.isArray(where) ? where : where ? [where] : [];
      return [...store.entries()]
        .filter(([path]) => path.startsWith(`${collection}/`))
        .map(([path, data]) => ({ id: path.split('/')[1], data: { ...data } }))
        .filter(row => filtros.every(f => match(row.data, f)));
    },
    async commit(writes) {
      for (const w of writes) {
        if (w.updateMask) store.set(w.path, { ...(store.get(w.path) || {}), ...w.data });
        else store.set(w.path, { ...w.data });
      }
    },
    async getDoc(path) { return store.has(path) ? { ...store.get(path) } : null; },
    async setDoc() {},
  };
  const handler = createMetaAlertsHandler({
    env: { CRM_LEAD_OWNER_UID: 'org', ...env },
    createDb: () => db,
    fetchImpl: async () => { throw new Error('sem rede no teste'); },
    requireUser: async () => { throw new Error('sem login'); },
    now: () => AGORA,
  });
  return { handler, db };
}
const req = (action, body, headers = { 'x-painel-secret': SEGREDO }) => ({
  method: 'POST', query: { action }, headers, body,
});
const leadAna = {
  nome: 'Ana Souza', searchNome: 'ana souza', telefone: '+5511964778885',
  searchTelefone: '5511964778885', cidade: 'São Paulo', uf: 'SP',
  status: 'Em Atendimento', codigo: 'SM1', origem: 'Tráfego Pago',
  cpf: '12345678901', email: 'ana@exemplo.com',
  userId: 'org', organizationId: 'org', responsavelId: 'org', historico: [],
};

test('painel-crm fail-closed sem segredo e com segredo errado', async () => {
  const semEnv = handlerFake({ docs: { 'leads/l1': leadAna } });
  let res = fakeRes();
  await semEnv.handler(req('painel-crm', { action: 'buscar', q: 'ana' }), res);
  assert.equal(res.statusCode, 401);
  const comEnv = handlerFake({ env: { PAINEL_SYNC_SECRET: SEGREDO }, docs: { 'leads/l1': leadAna } });
  res = fakeRes();
  await comEnv.handler(req('painel-crm', { action: 'buscar', q: 'ana' },
    { 'x-painel-secret': 'errado-com-mais-de-32-caracteres-ok' }), res);
  assert.equal(res.statusCode, 401);
});

test('painel-crm buscar/ficha/status/nota/tarefa/criar na base central', async () => {
  const { handler, db } = handlerFake({
    env: { PAINEL_SYNC_SECRET: SEGREDO }, docs: { 'leads/l1': leadAna },
  });
  let res = fakeRes();
  await handler(req('painel-crm', { action: 'buscar', q: 'ana' }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.resultados.length, 1);
  assert.equal(res.body.resultados[0].nome, 'Ana Souza');
  assert.equal('cpf' in res.body.resultados[0], false);

  res = fakeRes();
  await handler(req('painel-crm', { action: 'ficha', phone: '11964778885' }), res);
  assert.equal(res.body.ficha.id, 'l1');
  assert.equal('email' in res.body.ficha, false);

  res = fakeRes();
  await handler(req('painel-crm', { action: 'ficha', phone: '11900001111' }), res);
  assert.equal(res.body.ficha, null);

  res = fakeRes();
  await handler(req('painel-crm', { action: 'status', id: 'l1', tipo: 'lead', status: 'Em Negociação' }), res);
  assert.equal(res.body.status, 'Em Negociação');
  assert.equal(db.store.get('leads/l1').status, 'Em Negociação');
  assert.equal(db.store.get('leads/l1').historicoStatus.length, 1);

  res = fakeRes();
  await handler(req('painel-crm', { action: 'nota', id: 'l1', tipo: 'lead', texto: 'Pediu rede perto de casa' }), res);
  assert.equal(res.body.ok, true);
  assert.match(db.store.get('leads/l1').historico.at(-1).texto, /rede perto/);

  res = fakeRes();
  await handler(req('painel-crm', {
    action: 'tarefa', id: 'l1', tipo: 'lead', titulo: 'Retornar proposta', data: '2026-12-23',
  }), res);
  assert.equal(res.body.ok, true);
  assert.ok(db.store.get(`tarefas/${res.body.tarefaId}`));
  assert.equal(db.store.get('leads/l1').proximaAcao, 'Retornar proposta');

  // Criar dedupe por telefone: Ana ja existe, nao duplica.
  res = fakeRes();
  await handler(req('painel-crm', { action: 'criar', nome: 'Ana Souza', telefone: '11964778885' }), res);
  assert.equal(res.body.created, false);
  assert.equal(res.body.id, 'l1');

  res = fakeRes();
  await handler(req('painel-crm', { action: 'criar', nome: 'Bia Lima', telefone: '11988887777', cidade: 'Osasco' }), res);
  assert.equal(res.body.created, true);
  assert.equal(db.store.get('leads/painel_5511988887777').origem, 'Painel WhatsApp');
});

test('painel-sync sem origem comprovada nao cria lead; com campanha cria', async () => {
  const { handler, db } = handlerFake({ env: { PAINEL_SYNC_SECRET: SEGREDO } });
  let res = fakeRes();
  await handler(req('painel-sync', {
    type: 'message_new', phone: '11911112222', name: 'Sem Origem', labels: [],
  }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.created, false);
  assert.equal(res.body.sugestaoCadastro, true);
  assert.equal(db.store.size, 0);

  res = fakeRes();
  await handler(req('painel-sync', {
    type: 'message_new', phone: '11911112222', name: 'Com Campanha', labels: ['OF1'],
  }), res);
  assert.equal(res.body.created, true);
  assert.equal(db.store.get('leads/painel_5511911112222').codigo, 'OF1');
  // Consulta escopada por telefone, nao leitura de 500 leads.
  assert.ok(db.queries.every(q => JSON.stringify(q.where).includes('searchTelefone')));
});

test('rewrite /api/painel-crm existe sem nova funcao serverless', () => {
  const vercel = JSON.parse(fs.readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'));
  assert.ok(vercel.rewrites.some(r => r.source === '/api/painel-crm'
    && r.destination === '/api/meta-alerts?action=painel-crm'));
  assert.equal(fs.readdirSync(new URL('../api/', import.meta.url)).filter(f => f.endsWith('.js')).length, 12);
});
