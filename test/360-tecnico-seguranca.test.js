import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {
  createTecnicoSegurancaHandler, mascararTelefone, mascararDocumento,
  configTecnico, podeRevelar, veCompleto, validarOrigemImportacao,
  classificarImportacao, diasRestantesLixeira, expiradoLixeira,
  testarRestauracaoBackup,
} from '../lib/tecnico-seguranca.js';

// Etapa 5 (tecnico e seguranca) da lista 360 — 23/12/2026: itens 51-60.

const modulo = fs.readFileSync(
  new URL('../modules/crm-360-tecnico-seguranca.js', import.meta.url), 'utf8');
const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const css = fs.readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
const regras = fs.readFileSync(
  new URL('../firebase/firestore.rules', import.meta.url), 'utf8');
const vercel = JSON.parse(fs.readFileSync(
  new URL('../vercel.json', import.meta.url), 'utf8'));
const manifest = JSON.parse(fs.readFileSync(
  new URL('../manifest.json', import.meta.url), 'utf8'));
const sw = fs.readFileSync(new URL('../sw.js', import.meta.url), 'utf8');

function carregar() {
  const window = {
    localStorage: { getItem: () => null, setItem: () => {} },
    addEventListener: () => {},
  };
  const document = {
    body: { classList: { contains: () => false, toggle: () => {} } },
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: () => {},
    readyState: 'complete',
  };
  vm.runInNewContext(modulo, {
    window, document, setInterval: () => 0, setTimeout, clearTimeout,
    console, navigator: { onLine: true, userAgent: 'teste' },
    localStorage: window.localStorage, URLSearchParams, Blob: class {},
  });
  return window.crm360Tecnico;
}

// Fake Firestore em memoria p/ o handler.
function fakeDb(seed = {}) {
  const docs = new Map(Object.entries(seed));
  return {
    docs,
    async getDoc(path) { return docs.has(path) ? structuredClone(docs.get(path)) : null; },
    async setDoc(path, data) { docs.set(path, structuredClone(data)); },
    async patchDoc(path, data) {
      docs.set(path, { ...(docs.get(path) || {}), ...structuredClone(data) });
    },
    async createDocIfAbsent(path, data) {
      if (docs.has(path)) return false;
      docs.set(path, structuredClone(data));
      return true;
    },
    async commit(writes) {
      for (const w of writes) {
        if (w.delete) docs.delete(w.path);
        else docs.set(w.path, structuredClone(w.data));
      }
    },
    async query(collection, { where = null, limit = 300 } = {}) {
      const rows = [];
      for (const [path, data] of docs) {
        if (!path.startsWith(collection + '/')) continue;
        if (where && data[where.field] !== where.value) continue;
        rows.push({ id: path.slice(collection.length + 1), data: structuredClone(data) });
        if (rows.length >= limit) break;
      }
      return rows;
    },
  };
}
function chamar(handler, { method = 'GET', op, uid, body } = {}) {
  return new Promise(resolve => {
    const req = {
      method, url: `/api/tecnico-seguranca?op=${op}`,
      headers: { authorization: `Bearer ${uid}` }, body,
    };
    const res = {
      statusCode: 0, headers: {},
      setHeader(k, v) { this.headers[k] = v; return this; },
      status(code) { this.statusCode = code; return this; },
      send(texto) { resolve({ status: this.statusCode, dados: JSON.parse(texto) }); },
    };
    handler(req, res);
  });
}
function handlerCom(db) {
  return createTecnicoSegurancaHandler({
    env: { CRM_LEAD_OWNER_UID: 'leo' },
    createDb: () => db,
    requireUser: async req => {
      const uid = String(req.headers.authorization || '').replace('Bearer ', '');
      if (!uid) { const e = new Error('sem token'); e.statusCode = 401; throw e; }
      return { uid, email: `${uid}@teste.local` };
    },
    agora: () => new Date('2026-12-23T12:00:00.000Z'),
  });
}
const SEED = {
  'usuarios/ana': { organizationId: 'leo', status: 'ativo', role: 'vendedor', nome: 'Ana' },
  'usuarios/bia': { organizationId: 'leo', status: 'ativo', role: 'vendedor', nome: 'Bia' },
  'usuarios/pendente': { organizationId: 'leo', status: 'pendente', role: 'vendedor' },
  'leads/l1': {
    nome: 'Maria', telefone: '(11) 98765-4321', cpf_cnpj: '123.456.789-00',
    organizationId: 'leo', userId: 'leo', responsavelId: 'ana', status: 'Novo',
  },
  'leads/l2': {
    nome: 'João', telefone: '(11) 97654-3210',
    organizationId: 'leo', userId: 'leo', responsavelId: 'bia', status: 'Novo',
  },
};

test('item 51: PWA instalável (manifest, metas, botão) e push só com permissão/VAPID', () => {
  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.start_url, '/dashboard');
  assert.ok(manifest.icons.some(i => i.purpose === 'maskable'));
  assert.ok(manifest.shortcuts.some(s => s.url === '/tecnico-seguranca'));
  assert.match(html, /apple-touch-icon/);
  assert.match(html, /mobile-web-app-capable/);
  assert.match(modulo, /beforeinstallprompt/);
  assert.match(modulo, /Instalar app neste aparelho/);
  assert.match(modulo, /crmPush\.ativarNesteAparelho/);
  assert.match(sw, /addEventListener\('push'/);
  assert.match(sw, /lead novo/);
});

test('item 52: offline — fila idempotente, indicador e snapshot sem CPF', async () => {
  const tec = carregar();
  let fila = tec.enfileirar([], {
    chaveIdempotencia: 'k1', tipo: 'nota', registroId: 'l1', texto: 'oi',
  });
  fila = tec.enfileirar(fila, {
    chaveIdempotencia: 'k1', tipo: 'nota', registroId: 'l1', texto: 'oi de novo',
  });
  assert.equal(fila.length, 1); // nao duplica na fila
  assert.equal(tec.estadoConexao(false, 2).rotulo, 'Offline · 2 pendente(s)');
  assert.equal(tec.estadoConexao(true, 0).rotulo, 'Online');
  const snap = tec.snapshotRecentes([
    { id: 'l1', tipo: 'lead', nome: 'Maria', status: 'Novo', telefone: '(11) 98765-4321', cpf: '123' },
  ]);
  assert.equal(snap[0].telefoneMascarado, '(11) •••••-••21');
  assert.equal(JSON.stringify(snap).includes('123.456'), false);
  assert.match(sw, /SHELL_CACHE/);
  assert.match(sw, /Rede primeiro/);

  // Servidor: aplica uma vez, reenvio vira duplicado, fora de escopo recusa.
  const db = fakeDb(structuredClone(SEED));
  const handler = handlerCom(db);
  const item = {
    chaveIdempotencia: 'nota-l1-1', tipo: 'nota', registroTipo: 'lead',
    registroId: 'l1', texto: 'Liguei offline', em: '2026-12-23T11:00:00Z',
  };
  const r1 = await chamar(handler, {
    method: 'POST', op: 'fila-aplicar', uid: 'ana', body: { itens: [item] },
  });
  assert.equal(r1.status, 200);
  assert.deepEqual(r1.dados.aplicados, ['nota-l1-1']);
  const r2 = await chamar(handler, {
    method: 'POST', op: 'fila-aplicar', uid: 'ana', body: { itens: [item] },
  });
  assert.deepEqual(r2.dados.duplicados, ['nota-l1-1']);
  assert.equal(db.docs.get('leads/l1').historicoAcoes.length, 1);
  const r3 = await chamar(handler, {
    method: 'POST', op: 'fila-aplicar', uid: 'ana',
    body: { itens: [{ ...item, chaveIdempotencia: 'x2', registroId: 'l2' }] },
  });
  assert.equal(r3.dados.recusados.length, 1); // lead da Bia
});

test('item 53: importar CSV/Excel — prévia, origem tráfego pago, grava e desfaz', async () => {
  const tec = carregar();
  const parsed = tec.parseCsv('nome;telefone;email\nMaria;(11) 98765-4321;m@x.com\n"Silva, João";11911112222;\n');
  assert.deepEqual([...parsed.cabecalho], ['nome', 'telefone', 'email']);
  assert.equal(parsed.linhas[1].nome, 'Silva, João');
  const mapa = tec.autoMapear(['Nome do cliente', 'WhatsApp', 'Cidade']);
  assert.equal(mapa.nome, 'Nome do cliente');
  assert.equal(mapa.telefone, 'WhatsApp');
  const classificadas = classificarImportacao([
    { nome: 'Nova', telefone: '(11) 91111-2222' },
    { nome: 'Dup CRM', telefone: '5511987654321' },
    { nome: 'Dup arquivo', telefone: '(11) 91111-2222' },
    { nome: '', telefone: '(11) 92222-3333' },
    { nome: 'Sem tel', telefone: '123' },
  ], ['(11) 98765-4321']);
  assert.deepEqual(classificadas.map(l => l.classe),
    ['novo', 'duplicado', 'duplicado', 'erro', 'erro']);
  assert.ok(validarOrigemImportacao('', 'SM1', false).erro);
  assert.ok(validarOrigemImportacao('SM1', '', false).erro);
  assert.ok(validarOrigemImportacao('vendas-form', 'x', false).erro);
  assert.equal(validarOrigemImportacao('vendas-form', 'x', true).foraTrafegoPago, true);
  assert.ok(validarOrigemImportacao('indicacao-rua', 'x', false).erro);

  const db = fakeDb(structuredClone(SEED));
  const handler = handlerCom(db);
  const semOrigem = await chamar(handler, {
    method: 'POST', op: 'importar', uid: 'ana',
    body: { linhas: [{ nome: 'X', telefone: '(11) 91111-2222' }] },
  });
  assert.equal(semOrigem.status, 400);
  const imp = await chamar(handler, {
    method: 'POST', op: 'importar', uid: 'ana',
    body: {
      arquivo: 'leads.xlsx', origem: 'SM1', campanha: 'SM1 família SP',
      linhas: [
        { nome: 'Nova', telefone: '(11) 91111-2222', cidade: 'São Paulo' },
        { nome: 'Dup', telefone: '(11) 98765-4321' },
        { nome: 'Erro', telefone: '123' },
      ],
    },
  });
  assert.equal(imp.status, 201);
  assert.deepEqual(imp.dados.resumo, { total: 3, novos: 1, duplicados: 1, erros: 1 });
  const criados = [...db.docs.entries()].filter(([p]) => p.startsWith('leads/lead-'));
  assert.equal(criados.length, 1);
  assert.equal(criados[0][1].responsavelId, 'ana'); // vendedor so os seus
  assert.equal(criados[0][1].origem, 'SM1');
  assert.ok([...db.docs.values()].some(d => d.acao === 'IMPORTACAO_PLANILHA'));
  // Desfazer: vai p/ lixeira, nao apaga de vez; repetir nao duplica.
  const desfaz = await chamar(handler, {
    method: 'POST', op: 'importacao-desfazer', uid: 'ana',
    body: { importacaoId: imp.dados.importacaoId },
  });
  assert.equal(desfaz.dados.movidosLixeira, 1);
  assert.equal([...db.docs.keys()].some(p => p.startsWith('lixeira/lead-')), true);
  const deNovo = await chamar(handler, {
    method: 'POST', op: 'importacao-desfazer', uid: 'ana',
    body: { importacaoId: imp.dados.importacaoId },
  });
  assert.equal(deNovo.dados.jaDesfeita, true);
});

test('item 54: Google Agenda/Gmail sem OAuth novo, timeline só do cliente', () => {
  const tec = carregar();
  const link = tec.linkGoogleAgenda({
    titulo: 'Retorno — Maria', inicioIso: '2026-12-24T13:00:00.000Z',
    fimIso: '2026-12-24T13:30:00.000Z', descricao: 'CRM',
  });
  assert.match(link, /calendar\.google\.com\/calendar\/render/);
  assert.match(decodeURIComponent(link), /20261224T130000Z\/20261224T133000Z/);
  const ics = tec.gerarIcs({
    titulo: 'Retorno — Maria', inicioIso: '2026-12-24T13:00:00.000Z',
    fimIso: '2026-12-24T13:30:00.000Z', uid: 'r1',
  });
  assert.match(ics, /BEGIN:VEVENT/);
  assert.match(ics, /DTSTART:20261224T130000Z/);
  assert.match(tec.linkGmail({ para: 'm@x.com', assunto: 'Oi' }),
    /mail\.google\.com\/mail\/\?view=cm/);
  assert.match(modulo, /historicoAcoes/);
  assert.match(modulo, /Google: retorno e e-mail/);
});

test('item 55: velocidade — debounce, cache, paginação e janela virtual', async () => {
  const tec = carregar();
  let chamadas = 0;
  const fn = tec.debounce(() => { chamadas++; }, 5);
  fn(); fn(); fn();
  await new Promise(r => setTimeout(r, 30));
  assert.equal(chamadas, 1);
  const cache = tec.criarCacheBusca(2);
  cache.set('a', 1); cache.set('b', 2); cache.set('c', 3);
  assert.equal(cache.get('a'), undefined);
  assert.equal(cache.tamanho(), 2);
  const pagina = tec.paginar(Array.from({ length: 100 }, (_, i) => i), 2, 25);
  assert.equal(pagina.itens.length, 25);
  assert.equal(pagina.itens[0], 25);
  const janela = tec.janelaVirtual(1000, 0, 48, 480);
  assert.ok(janela.fim <= 25, `janela renderiza ${janela.fim} de 1000`);
  assert.match(html, /rel="preconnect"/);
  assert.match(sw, /stale|revalida/i);
});

test('item 56: central por urgência, agrupada, lida e silenciar', async () => {
  const tec = carregar();
  const central = tec.agruparNotificacoes([
    { id: '1', tipo: 'followup', titulo: 'Retorno vencido' },
    { id: '2', tipo: 'lead', titulo: 'Lead novo' },
    { id: '3', tipo: 'nota-baixa', titulo: 'Nota baixa' },
    { id: '4', tipo: 'proposta-aberta', titulo: 'Proposta aberta' },
    { id: '5', tipo: 'venda', titulo: 'Venda' },
  ], ['venda'], ['2']);
  assert.equal(central.grupos.alta.length, 2);
  assert.equal(central.grupos.media.length, 2);
  assert.equal(central.grupos.silenciadas.length, 1);
  assert.equal(central.naoLidas, 3);
  const db = fakeDb(structuredClone(SEED));
  const handler = handlerCom(db);
  await chamar(handler, {
    method: 'POST', op: 'notif-prefs-salvar', uid: 'ana',
    body: { silenciadas: ['venda'] },
  });
  const prefs = await chamar(handler, { op: 'notif-prefs', uid: 'ana' });
  assert.deepEqual(prefs.dados.silenciadas, ['venda']);
  const prefsBia = await chamar(handler, { op: 'notif-prefs', uid: 'bia' });
  assert.deepEqual(prefsBia.dados.silenciadas, []); // isolamento
});

test('item 57: sessões/dispositivos, derrubar outra, nunca a atual, MFA opcional', async () => {
  const db = fakeDb(structuredClone(SEED));
  const handler = handlerCom(db);
  const r1 = await chamar(handler, {
    method: 'POST', op: 'sessao-registrar', uid: 'ana',
    body: { dispositivoId: 'cel-ana', rotulo: 'Celular', plataforma: 'Android' },
  });
  assert.equal(r1.dados.novoDispositivo, true);
  const r2 = await chamar(handler, {
    method: 'POST', op: 'sessao-registrar', uid: 'ana',
    body: { dispositivoId: 'cel-ana', rotulo: 'Celular', plataforma: 'Android' },
  });
  assert.equal(r2.dados.novoDispositivo, false);
  await chamar(handler, {
    method: 'POST', op: 'sessao-registrar', uid: 'ana',
    body: { dispositivoId: 'pc-ana', rotulo: 'Computador', plataforma: 'Windows' },
  });
  const lista = await chamar(handler, { op: 'sessoes', uid: 'ana' });
  assert.equal(lista.dados.sessoes.length, 2);
  // Derrubar a atual: recusado (nao tranca fora).
  const atual = lista.dados.sessoes.find(s => s.rotulo === 'Celular');
  const recusa = await chamar(handler, {
    method: 'POST', op: 'sessao-revogar', uid: 'ana',
    body: { sessaoId: atual.id, dispositivoAtual: 'cel-ana' },
  });
  assert.equal(recusa.status, 400);
  // Derrubar a outra: ok, e ela cai no proximo registro.
  const outra = lista.dados.sessoes.find(s => s.rotulo === 'Computador');
  const revoga = await chamar(handler, {
    method: 'POST', op: 'sessao-revogar', uid: 'ana',
    body: { sessaoId: outra.id, dispositivoAtual: 'cel-ana' },
  });
  assert.equal(revoga.status, 200);
  const caiu = await chamar(handler, {
    method: 'POST', op: 'sessao-registrar', uid: 'ana',
    body: { dispositivoId: 'pc-ana', rotulo: 'Computador' },
  });
  assert.equal(caiu.status, 403);
  assert.equal(caiu.dados.error, 'sessao_revogada');
  // Vendedor nao ve sessao de outra; pendente nada.
  const alheia = await chamar(handler, { op: 'sessoes&uid=bia', uid: 'ana' });
  assert.equal(alheia.status, 403);
  const pendente = await chamar(handler, { op: 'sessoes', uid: 'pendente' });
  assert.equal(pendente.status, 403);
  assert.match(modulo, /MFA continua opcional/);
});

test('item 58: lixeira 30 dias — dias restantes e expurgo só do gerente', async () => {
  const agora = new Date('2026-12-23T12:00:00Z').getTime();
  assert.equal(diasRestantesLixeira('2026-12-23T12:00:00Z', agora), 30);
  assert.equal(diasRestantesLixeira('2026-11-24T12:00:00Z', agora), 1);
  assert.equal(expiradoLixeira('2026-11-20T12:00:00Z', agora), true);
  assert.equal(expiradoLixeira('2026-12-01T12:00:00Z', agora), false);
  const db = fakeDb({
    ...structuredClone(SEED),
    'lixeira/lead-velho': {
      tipo: 'leads', originalId: 'velho', organizationId: 'leo',
      deletedAt: '2026-11-01T12:00:00.000Z', deletedBy: 'ana',
    },
    'lixeira/lead-novo': {
      tipo: 'leads', originalId: 'novo', organizationId: 'leo',
      deletedAt: '2026-12-20T12:00:00.000Z', deletedBy: 'ana',
    },
  });
  const handler = handlerCom(db);
  const vendedor = await chamar(handler, {
    method: 'POST', op: 'lixeira-expurgo', uid: 'ana', body: {},
  });
  assert.equal(vendedor.status, 403);
  const gerente = await chamar(handler, {
    method: 'POST', op: 'lixeira-expurgo', uid: 'leo', body: {},
  });
  assert.equal(gerente.dados.expurgados, 1);
  assert.equal(gerente.dados.restantes, 1);
  assert.equal(db.docs.has('lixeira/lead-novo'), true);
  assert.match(modulo, /Restaurar<\/button>/);
});

test('item 59: teste de restauração do backup em dry-run isolado', async () => {
  const backup = {
    meta: { exportadoEm: '2026-12-23T03:00:00Z', app: 'CRM Recupera AI' },
    dados: {
      usuario: { id: 'leo' },
      clients: [{ id: 'c1' }, { id: 'c2' }],
      leads: [{ id: 'l1' }],
      tarefas: [],
    },
  };
  const rel = testarRestauracaoBackup(backup, '2026-12-23T12:00:00Z');
  assert.equal(rel.ok, true);
  assert.equal(rel.dryRun, true);
  assert.equal(rel.total, 4);
  assert.equal(rel.contagens.clients, 2);
  assert.ok(rel.checksum);
  const ruim = testarRestauracaoBackup({ dados: { leads: [{ sem: 'id' }] } });
  assert.equal(ruim.ok, false);
  assert.ok(ruim.problemas.length >= 1);
  assert.equal(testarRestauracaoBackup(null).ok, false);

  const db = fakeDb(structuredClone(SEED));
  const handler = handlerCom(db);
  const vendedor = await chamar(handler, {
    method: 'POST', op: 'backup-teste', uid: 'ana', body: { backup },
  });
  assert.equal(vendedor.status, 403);
  const antes = db.docs.get('leads/l1').nome;
  const gerente = await chamar(handler, {
    method: 'POST', op: 'backup-teste', uid: 'leo',
    body: { arquivo: 'crm-backup.json', backup },
  });
  assert.equal(gerente.dados.relatorio.ok, true);
  assert.equal(db.docs.get('leads/l1').nome, antes); // base real intacta
  assert.equal(db.docs.has('clients/c1'), false); // nada restaurado de verdade
  const ultimo = await chamar(handler, { op: 'backup-teste-ultimo', uid: 'leo' });
  assert.equal(ultimo.dados.relatorio.total, 4);
});

test('item 60: mascaramento por papel, revelar auditado e exportação', async () => {
  assert.equal(mascararTelefone('(11) 98765-4321'), '(11) •••••-••21');
  assert.equal(mascararDocumento('123.456.789-00'), '•••.456.•••-00');
  assert.equal(veCompleto(null, 'gerente'), true);
  assert.equal(veCompleto(null, 'vendedor'), false);
  assert.equal(veCompleto({ supervisorVeCompleto: true }, 'supervisor'), true);
  assert.equal(podeRevelar(null, 'vendedor'), true);
  assert.equal(podeRevelar({ revelarVendedor: false }, 'vendedor'), false);
  assert.equal(podeRevelar(null, 'pendente'), false);
  assert.deepEqual(configTecnico(null), {
    revelarVendedor: true, revelarSupervisor: true, supervisorVeCompleto: false,
  });
  const tec = carregar();
  const linha = tec.mascararLinhaExportacao({
    nome: 'Maria', telefone: '(11) 98765-4321', cpfTitular: '123.456.789-00',
  });
  assert.equal(linha.telefone, '(11) •••••-••21');
  assert.equal(linha.cpfTitular, '•••.456.•••-00');
  assert.match(html, /mascararLinhaExportacao/);
  assert.match(html, /documentoPorPapel/);
  assert.match(html, /telefonePorPapel/);

  const db = fakeDb(structuredClone(SEED));
  const handler = handlerCom(db);
  const revelar = await chamar(handler, {
    method: 'POST', op: 'revelar', uid: 'ana',
    body: { registroTipo: 'lead', registroId: 'l1', campo: 'telefone' },
  });
  assert.equal(revelar.dados.valor, '(11) 98765-4321');
  const auditoria = [...db.docs.values()].find(d => d.acao === 'REVELAR_DADO');
  assert.ok(auditoria);
  assert.equal(JSON.stringify(auditoria).includes('98765'), false); // sem valor na auditoria
  const foraEscopo = await chamar(handler, {
    method: 'POST', op: 'revelar', uid: 'ana',
    body: { registroTipo: 'lead', registroId: 'l2', campo: 'telefone' },
  });
  assert.equal(foraEscopo.status, 403);
  // Gerente desliga revelar do vendedor -> 403.
  await chamar(handler, {
    method: 'POST', op: 'config-salvar', uid: 'leo',
    body: { revelarVendedor: false, revelarSupervisor: true, supervisorVeCompleto: false },
  });
  const bloqueado = await chamar(handler, {
    method: 'POST', op: 'revelar', uid: 'ana',
    body: { registroTipo: 'lead', registroId: 'l1', campo: 'cpf' },
  });
  assert.equal(bloqueado.status, 403);
});

test('integração: aba, rota, regras servidor, rewrites, claro/escuro e celular', () => {
  assert.match(html, /data-tab="tecnico360Tab"/);
  assert.match(html, /id="tecnico360Tab"/);
  assert.match(html, /id="crm360TecnicoHub"/);
  assert.match(html, /tecnico360Tab:\{route:'\/tecnico-seguranca'/);
  assert.match(html, /crm-360-tecnico-seguranca\.js/);
  for (const colecao of ['tecnico_sessoes', 'tecnico_prefs', 'tecnico_fila', 'tecnico_backup_testes']) {
    assert.match(regras, new RegExp(`match /${colecao}/\\{id\\} \\{\\s*allow read, write: if false;`));
  }
  assert.ok(vercel.rewrites.some(r => r.source === '/api/tecnico-seguranca'));
  assert.ok(vercel.rewrites.some(r => r.source === '/tecnico-seguranca'));
  assert.match(css, /\.crm360e5-notif\{[^}]*var\(--border\)/);
  assert.match(css, /@media\(max-width:640px\)\{\.crm360e5-notif/);
  assert.match(modulo, /Nada de Portais/);
  assert.doesNotMatch(modulo, /sendMessage|enviarMensagem/i);
});
