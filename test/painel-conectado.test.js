import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {
  normalizarTelefoneBR, mapearStatus, extrairCampanha, validarEvento,
  montarUpsertLead, acharLeadPorTelefone,
} from '../lib/painel-sync.js';
import { hasValidPainelSecret } from '../lib/server-secret.js';
import { createMetaAlertsHandler } from '../api/meta-alerts.js';

// ---------- módulo do navegador (lógica pura via vm, sem DOM) ----------
function carregarModulo(extra = {}) {
  const codigo = fs.readFileSync(new URL('../modules/crm-painel-conectado.js', import.meta.url), 'utf8');
  const sandbox = { console, setTimeout, clearTimeout, setInterval: () => 0, ...extra };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(codigo, sandbox);
  return sandbox.crmPainelConectado;
}
const api = carregarModulo();
const AGORA = new Date(2026, 11, 18, 19, 30, 0); // 18/12/2026 19:30 local
const iso = d => d.toISOString();
const horasAtras = h => iso(new Date(AGORA.getTime() - h * 3600000));

// ---------- funil do dia ----------
test('funil do dia conta novos, etapas e conversão rotulada dia x geral', () => {
  const leads = [
    { status: 'Em Atendimento', abertura: iso(new Date(2026, 11, 18, 9, 0)) },
    { status: 'Convertido', abertura: iso(new Date(2026, 11, 18, 10, 0)) },
    { status: 'Em Negociação', abertura: iso(new Date(2026, 11, 17, 10, 0)) },
    { status: 'Perfil Inválido', abertura: iso(new Date(2026, 11, 16, 10, 0)) },
    { status: 'Convertido', abertura: iso(new Date(2026, 11, 10, 10, 0)) },
    { status: 'Novo', abertura: iso(new Date(2026, 11, 18, 11, 0)) },
  ];
  const funil = api.funilDoDia(leads, AGORA);
  assert.equal(funil.novosHoje, 3);
  assert.equal(funil.emAtendimento, 1);
  assert.equal(funil.emNegociacao, 1);
  assert.equal(funil.convertido, 2);
  assert.equal(funil.perfilInvalido, 1);
  assert.equal(funil.conversaoDiaPct, 33.3); // 1 de 3 novos de hoje
  assert.equal(funil.conversaoGeralPct, 33.3); // 2 de 6 no total
  assert.equal(api.funilDoDia([], AGORA).conversaoGeralPct, 0);
});

// ---------- fila de follow-up 2h30 ----------
test('fila: só Em Negociação parado há 2h30+, retorno futuro sai, followupDue vencido entra', () => {
  const leads = [
    { id: 'a', nome: 'A', status: 'Em Negociação', updatedAt: horasAtras(3) },
    { id: 'b', nome: 'B', status: 'Em Negociação', ultimaInteracaoEm: horasAtras(2.4), updatedAt: horasAtras(5) },
    { id: 'c', nome: 'C', status: 'Em Atendimento', updatedAt: horasAtras(10) },
    { id: 'd', nome: 'D', status: 'Em Negociação', updatedAt: horasAtras(1), followupDue: horasAtras(0.1) },
    { id: 'e', nome: 'E', status: 'Em Negociação', updatedAt: horasAtras(9), dataRetorno: '2026-12-20' },
    { id: 'f', nome: 'F', status: 'Proposta enviada', updatedAt: horasAtras(26) },
  ];
  const fila = api.filaFollowup(leads, AGORA);
  assert.deepEqual(fila.map(i => i.lead.id), ['f', 'a', 'd']);
  assert.equal(api.formatarTempoParado(3 * 3600000 + 20 * 60000), '3h20');
  assert.equal(api.formatarTempoParado(26 * 3600000), '1 dia e 2h');
});

// ---------- retornos ----------
test('retornos hoje/atrasados ignoram convertidos e perfil inválido', () => {
  const leads = [
    { id: 'hoje', status: 'Em Negociação', dataRetorno: '2026-12-18' },
    { id: 'atrasado', status: 'Em Atendimento', followUpDate: '2026-12-15' },
    { id: 'futuro', status: 'Em Atendimento', dataRetorno: '2026-12-19' },
    { id: 'fechado', status: 'Convertido', dataRetorno: '2026-12-10' },
    { id: 'invalido', status: 'Perfil Inválido', dataRetorno: '2026-12-10' },
  ];
  const rets = api.retornos(leads, AGORA);
  assert.deepEqual(rets.hoje.map(i => i.lead.id), ['hoje']);
  assert.deepEqual(rets.atrasados.map(i => i.lead.id), ['atrasado']);
});

// ---------- templates ----------
test('templates por etapa preenchem nome/cidade sem inventar valores nem depoimento', () => {
  const lead = { nome: 'Maria Silva', cidade: 'Campinas', uf: 'SP' };
  const triagem = api.textoTemplate('triagem', lead);
  assert.match(triagem, /Olá Maria/);
  assert.match(triagem, /Campinas/);
  assert.match(triagem, /idades/);
  const triagemSemCidade = api.textoTemplate('triagem', { nome: 'João' });
  assert.match(triagemSemCidade, /em qual cidade você mora e quais as idades/);
  const proposta = api.textoTemplate('proposta-smart-up', lead);
  assert.match(proposta, /Smart Up/);
  assert.match(proposta, /Coparticipação total: \[preencher/);
  assert.match(proposta, /Coparticipação parcial: \[preencher/);
  assert.doesNotMatch(proposta, /R\$\s*\d/); // nenhum valor inventado
  const objecao = api.textoTemplate('objecao-preco', lead);
  assert.match(objecao, /não é uma empresa comum/);
  assert.match(objecao, /prova social verdadeira/);
  assert.match(objecao, /não é o plano mais barato/);
  assert.match(api.textoTemplate('fechamento', lead), /coparticipação total ou a parcial/);
  assert.match(api.textoTemplate('triagem', { nome: 'Sem nome' }), /^Olá, tudo bem\?/);
});

// ---------- campanha + CSV ----------
test('campanha sai de codigo/origem/observações e CSV traz contagens e linhas', () => {
  assert.equal(api.campanhaDoLead({ codigo: 'SM1' }), 'SM1');
  assert.equal(api.campanhaDoLead({ obs: 'Veio do tráfego pago (OF1), etiqueta aplicada' }), 'OF1');
  assert.equal(api.campanhaDoLead({ origem: 'Não informada', observacoes: 'campanha LEAD1 quiz' }), 'LEAD1');
  assert.equal(api.campanhaDoLead({ origem: 'Não informada' }), '');
  const csv = api.relatorioCsv([
    { nome: 'Ana', telefone: '+5511999990000', cidade: 'São Paulo', uf: 'SP', status: 'Em Negociação', obs: '(SM1)', abertura: iso(AGORA) },
    { nome: '=Formula', telefone: '+5511988880000', status: 'Convertido', codigo: 'OF1', abertura: iso(AGORA) },
    { nome: 'Beto', telefone: '+5511977770000', status: 'Em Atendimento', abertura: iso(AGORA) },
  ], AGORA);
  assert.match(csv, /Resumo por status/);
  assert.match(csv, /"Em Negociação";1/);
  assert.match(csv, /"SM1";1/);
  assert.match(csv, /"Sem código";1/);
  assert.match(csv, /"Em Negociação";"SM1";1/);
  assert.match(csv, /"'=Formula"/); // anti fórmula
  assert.match(csv, /nome;telefone;cidade;uf;status;campanha/);
});

// ---------- último WhatsApp / prefer ----------
test('prefer vem do campo do lead ou do localStorage lembrado', () => {
  const memoria = new Map();
  const comStorage = carregarModulo({
    localStorage: {
      getItem: k => memoria.get(k) || null,
      setItem: (k, v) => memoria.set(k, v),
    },
  });
  const lead = { id: 'l1', telefone: '+5511964778885' };
  assert.equal(comStorage.preferDoLead(lead), '');
  comStorage.lembrarUltimoWhatsApp(lead, '(11) 93415-2666');
  assert.equal(comStorage.preferDoLead({ telefone: '11964778885' }), '5511934152666');
  assert.equal(comStorage.preferDoLead({ id: 'l1' }), '5511934152666');
  assert.equal(
    comStorage.preferDoLead({ ultimoWhatsAppAtendimento: '5511942876740', telefone: '11964778885' }),
    '5511942876740',
  );
});

// ---------- mapeamento etiqueta/status e campanha (servidor) ----------
test('mapearStatus e extrairCampanha do painel-sync', () => {
  assert.equal(mapearStatus(['Cliente Tráfego pago', 'Negociação']), 'Em Negociação');
  assert.equal(mapearStatus(['Perfil Inválido']), 'Perfil Inválido');
  assert.equal(mapearStatus([], 'convertido'), 'Convertido');
  assert.equal(mapearStatus(['Em Atendimento', 'Convertido']), 'Convertido'); // terminal ganha
  assert.equal(mapearStatus(['SM1']), '');
  assert.equal(extrairCampanha('', ['Cliente Tráfego pago', 'OF1']), 'OF1');
  assert.equal(extrairCampanha('lead1'), 'LEAD1');
  assert.equal(normalizarTelefoneBR('(11) 96477-8885'), '5511964778885');
  assert.equal(normalizarTelefoneBR('123'), '');
  assert.equal(normalizarTelefoneBR('(11) 86477-8885'), '');
});

test('validarEvento trunca preview em 280 e rejeita tipo/telefone inválidos', () => {
  const ok = validarEvento({
    type: 'message_new', phone: '(11) 96477-8885', name: 'Ana',
    sessionPhone: '5511934152666', labels: ['SM1', 'Negociação'],
    lastMessagePreview: 'x'.repeat(500), ts: AGORA.toISOString(),
  }, AGORA);
  assert.equal(ok.ok, true);
  assert.equal(ok.evento.lastMessagePreview.length, 280);
  assert.equal(ok.evento.campaign, 'SM1');
  assert.equal(ok.evento.status, 'Em Negociação');
  assert.equal(validarEvento({ type: 'outro', phone: '11964778885' }, AGORA).ok, false);
  assert.equal(validarEvento({ type: 'message_new', phone: '999' }, AGORA).error, 'invalid_phone');
  assert.equal(validarEvento(null, AGORA).ok, false);
});

test('montarUpsertLead cria com origem/campanha e atualiza sem apagar a ficha', () => {
  const evento = validarEvento({
    type: 'message_new', phone: '11964778885', name: 'Ana Souza',
    sessionPhone: '5511934152666', sessionLabel: 'Clientes',
    labels: ['Cliente Tráfego pago', 'SM1', 'Negociação'],
    lastMessagePreview: 'Quero simular', ts: AGORA.toISOString(),
  }, AGORA).evento;
  const criado = montarUpsertLead(null, evento, 'dono-uid', AGORA);
  assert.equal(criado.criar, true);
  assert.equal(criado.campos.status, 'Em Negociação');
  assert.equal(criado.campos.origem, 'Tráfego Pago');
  assert.equal(criado.campos.codigo, 'SM1');
  assert.equal(criado.campos.userId, 'dono-uid');
  assert.equal(criado.campos.ultimoWhatsAppAtendimento, '5511934152666');
  assert.equal(criado.campos.ultimaInteracaoEm, AGORA.toISOString());
  assert.equal(criado.campos.followupDue, new Date(AGORA.getTime() + 2.5 * 3600000).toISOString());
  assert.match(criado.campos.historico[0].texto, /Última mensagem: Quero simular/);

  const existente = { nome: 'Ana S.', status: 'Em Atendimento', codigo: 'OF1', historico: [{ em: 'x', texto: 'antes' }] };
  const atualizado = montarUpsertLead(existente, evento, 'dono-uid', AGORA);
  assert.equal(atualizado.criar, false);
  assert.equal(atualizado.campos.nome, undefined); // não sobrescreve nome da ficha
  assert.equal(atualizado.campos.codigo, undefined); // campanha já registrada fica
  assert.equal(atualizado.campos.historico.length, 2);
  assert.equal(atualizado.campos.historicoStatus.at(-1).para, 'Em Negociação');

  const achado = acharLeadPorTelefone(
    [{ id: 'x', data: { telefone: '+55 11 96477-8885' } }], '11964778885');
  assert.equal(achado.id, 'x');
});

// ---------- auth + endpoint ----------
function fakeRes() {
  return {
    statusCode: null, body: null, headers: {},
    setHeader(k, v) { this.headers[k] = v; return this; },
    status(code) { this.statusCode = code; return this; },
    send(text) { this.body = JSON.parse(text); return this; },
  };
}
const SEGREDO = 'segredo-painel-teste-com-mais-de-32-chars';
function handlerPainel({ env = {}, leads = [] } = {}) {
  const store = new Map(leads.map(l => [`leads/${l.id}`, { ...l.data }]));
  const db = {
    store,
    async query(collection, { where } = {}) {
      return [...store.entries()]
        .filter(([path]) => path.startsWith(`${collection}/`))
        .map(([path, data]) => ({ id: path.split('/')[1], data: { ...data } }))
        .filter(row => !where || row.data[where.field] === where.value);
    },
    async commit(writes) {
      for (const w of writes) {
        if (w.updateMask) store.set(w.path, { ...(store.get(w.path) || {}), ...w.data });
        else store.set(w.path, { ...w.data });
      }
    },
    async getDoc() { return null; },
    async setDoc() {},
  };
  const handler = createMetaAlertsHandler({
    env: { CRM_LEAD_OWNER_UID: 'dono-uid', ...env },
    createDb: () => db,
    fetchImpl: async () => { throw new Error('sem rede no teste'); },
    requireUser: async () => { throw new Error('sem login'); },
    now: () => AGORA,
  });
  return { handler, db };
}
const reqPainel = (body, headers = {}) => ({
  method: 'POST', query: { action: 'painel-sync' }, headers, body,
});
const corpoEvento = {
  type: 'label_status', phone: '11964778885', name: 'Ana Souza',
  sessionPhone: '5511934152666', labels: ['SM1', 'Negociação'],
  lastMessagePreview: 'Pode me mandar os valores?', ts: AGORA.toISOString(),
};

test('auth do painel-sync: fail-closed sem env, rejeita segredo errado/curto', async () => {
  assert.equal(hasValidPainelSecret({ headers: { 'x-painel-secret': SEGREDO } }, {}), false);
  assert.equal(hasValidPainelSecret({ headers: { 'x-painel-secret': SEGREDO } }, { PAINEL_SYNC_SECRET: SEGREDO }), true);
  assert.equal(hasValidPainelSecret({ headers: { 'x-painel-secret': 'curto' } }, { PAINEL_SYNC_SECRET: 'curto' }), false);

  const semEnv = handlerPainel();
  let res = fakeRes();
  await semEnv.handler(reqPainel(corpoEvento, { 'x-painel-secret': SEGREDO }), res);
  assert.equal(res.statusCode, 401);

  const comEnv = handlerPainel({ env: { PAINEL_SYNC_SECRET: SEGREDO } });
  res = fakeRes();
  await comEnv.handler(reqPainel(corpoEvento, { 'x-painel-secret': 'errado-com-mais-de-32-caracteres-ok' }), res);
  assert.equal(res.statusCode, 401);
  res = fakeRes();
  await comEnv.handler(reqPainel(corpoEvento), res);
  assert.equal(res.statusCode, 401);
});

test('endpoint cria lead novo e depois atualiza o mesmo por telefone', async () => {
  const { handler, db } = handlerPainel({ env: { PAINEL_SYNC_SECRET: SEGREDO } });
  let res = fakeRes();
  await handler(reqPainel(corpoEvento, { 'x-painel-secret': SEGREDO }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.created, true);
  assert.equal(res.body.status, 'Em Negociação');
  const criado = db.store.get('leads/painel_5511964778885');
  assert.equal(criado.origem, 'Tráfego Pago');
  assert.equal(criado.codigo, 'SM1');
  assert.equal(criado.ultimoWhatsAppAtendimento, '5511934152666');

  res = fakeRes();
  await handler(reqPainel(
    { ...corpoEvento, type: 'history', proposalSent: true, objection: 'achou caro', labels: ['SM1'] },
    { 'x-painel-secret': SEGREDO },
  ), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.created, false);
  assert.equal(res.body.leadId, 'painel_5511964778885');
  const atualizado = db.store.get('leads/painel_5511964778885');
  assert.equal(atualizado.historico.length, 2);
  assert.match(atualizado.historico[1].texto, /Proposta enviada/);
  assert.match(atualizado.historico[1].texto, /Objeção: achou caro/);
  assert.equal(atualizado.status, 'Em Negociação'); // sem etiqueta de status, mantém
});

test('endpoint rejeita payload grande e evento inválido sem gravar', async () => {
  const { handler, db } = handlerPainel({ env: { PAINEL_SYNC_SECRET: SEGREDO } });
  let res = fakeRes();
  await handler(reqPainel({ ...corpoEvento, lastMessagePreview: 'x'.repeat(20000) }, { 'x-painel-secret': SEGREDO }), res);
  assert.equal(res.statusCode, 413);
  res = fakeRes();
  await handler(reqPainel({ type: 'message_new', phone: '123' }, { 'x-painel-secret': SEGREDO }), res);
  assert.equal(res.statusCode, 400);
  assert.equal(db.store.size, 0);
});

// ---------- ligação no HTML ----------
test('HTML liga dashboard, relatório, retorno na lista/ficha e módulo novo', () => {
  const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(html, /id="crmPainelConectado"/);
  assert.match(html, /crmExportarRelatorioLeads\(\)/);
  assert.match(html, /crmDefinirDataRetorno/);
  assert.match(html, /dataRetorno:document\.getElementById\('novoLeadFollowUp'\)/);
  assert.match(html, /crm-painel-conectado\.js\?v=20261218-painel1/);
  assert.doesNotMatch(html, /wa\.me|web\.whatsapp\.com/);
  const busca = fs.readFileSync(new URL('../modules/crm-global-search.js', import.meta.url), 'utf8');
  assert.match(busca, /ctrlKey \|\| event\.metaKey/);
  assert.match(busca, /data-acao-lead="whatsapp"/);
  assert.match(busca, /'Em Atendimento', 'Em Negociação', 'Perfil Inválido', 'Convertido'/);
  const vercel = JSON.parse(fs.readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'));
  assert.ok(vercel.rewrites.some(r => r.source === '/api/painel-sync'
    && r.destination === '/api/meta-alerts?action=painel-sync'));
  assert.equal(fs.readdirSync(new URL('../api/', import.meta.url)).filter(f => f.endsWith('.js')).length, 12);
});
