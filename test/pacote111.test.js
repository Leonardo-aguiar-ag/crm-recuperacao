// Pacote 1-11 (22/12/2026), itens 1,3,4,5,6,9,10,11 — testes novos.
// Tudo com fakes/fixtures: nenhuma base real, nenhuma mescla real,
// nenhuma migracao real, producao intocada.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  extrairOrigemEstruturada, patchOrigemEstruturada,
  planejarBackfillOrigem, rotuloOrigem,
} from '../lib/origem.js';
import {
  gruposDuplicados, planoMescla, relatorioDuplicados, statusMaisAvancado,
} from '../lib/duplicados.js';
import { lerLeadsPeriodo } from '../lib/leads-resumo.js';
import { createEquipeHandler } from '../lib/equipe-handler.js';
import { sanitizarRegistro } from '../lib/equipe.js';
import { createBlobUploadHandler, FOTO_FALLBACK_MAX_BYTES } from '../api/blob-upload.js';
import {
  createFirestorePropostasStore, createHybridPropostasStore, _resetCachesPropostas,
} from '../lib/propostas-store.js';
import { integridadeBackup, restoreBackupData, collectBackup } from '../lib/backup-crm.js';
import { buildLeadDocument } from '../lib/site-lead.js';

const DONO = 'uid-dono';
const AGORA = new Date('2026-12-22T12:00:00.000Z');
const ISO = AGORA.toISOString();

function fakeRes() {
  return {
    statusCode: null, body: null, headers: {},
    setHeader(k, v) { this.headers[k] = v; return this; },
    status(code) { this.statusCode = code; return this; },
    send(text) { this.body = JSON.parse(text); return this; },
  };
}
function fakeDb(docs = {}) {
  const store = new Map(Object.entries(structuredClone(docs)));
  const aplicar = (path, data, updateMask) => {
    if (!updateMask) { store.set(path, structuredClone(data)); return; }
    const atual = { ...(store.get(path) || {}) };
    for (const campo of updateMask) {
      const partes = campo.replace(/`/g, '').split('.');
      let alvo = atual; let origem = data;
      for (let i = 0; i < partes.length - 1; i++) {
        alvo[partes[i]] = { ...(alvo[partes[i]] || {}) };
        alvo = alvo[partes[i]]; origem = origem?.[partes[i]];
      }
      const ultimo = partes[partes.length - 1];
      if (origem && ultimo in origem) alvo[ultimo] = structuredClone(origem[ultimo]);
      else delete alvo[ultimo];
    }
    store.set(path, atual);
  };
  return {
    store,
    async getDoc(path) { return store.has(path) ? structuredClone(store.get(path)) : null; },
    async setDoc(path, data) { store.set(path, structuredClone(data)); },
    async patchDoc(path, data) {
      store.set(path, { ...(store.get(path) || {}), ...structuredClone(data) });
    },
    async createDocIfAbsent(path, data) {
      if (store.has(path)) return false;
      store.set(path, structuredClone(data)); return true;
    },
    async commit(writes) {
      for (const w of writes) {
        if (w.delete) { store.delete(w.path); continue; }
        aplicar(w.path, w.data || {}, w.updateMask);
      }
    },
    async query(collection, { where = null, limit = 300, offset = 0 } = {}) {
      const filtros = !where ? [] : (Array.isArray(where) ? where : [where]);
      const rows = [];
      for (const [path, data] of store) {
        const [col, id] = path.split('/');
        if (col !== collection || !id) continue;
        const ok = filtros.every(f => {
          const v = data[f.field];
          if (f.op === 'GREATER_THAN_OR_EQUAL') return String(v || '') >= String(f.value);
          if (f.op === 'LESS_THAN_OR_EQUAL') return String(v || '') <= String(f.value);
          return v === f.value;
        });
        if (ok) rows.push({ id, data: structuredClone(data) });
      }
      return rows.slice(offset, offset + limit);
    },
  };
}
const perfil = (over = {}) => ({
  nome: 'Pessoa', email: 'p@teste.com', role: 'vendedor', status: 'ativo',
  organizationId: DONO, supervisorId: '', createdAt: ISO, updatedAt: ISO, ...over,
});
function handlerEquipe(db) {
  return createEquipeHandler({
    env: { CRM_LEAD_OWNER_UID: DONO },
    createDb: () => db,
    requireUser: async req => {
      if (!req.testUid) { const e = new Error('sem token'); e.statusCode = 401; throw e; }
      return { uid: req.testUid, email: null };
    },
    now: () => AGORA,
    listAuthUsers: async () => [],
  });
}
async function chamar(handler, uid, body) {
  const res = fakeRes();
  await handler({ method: 'POST', headers: {}, body, testUid: uid }, res);
  return res;
}

// ---------- item 11: origem estruturada ----------
test('11 origem: codigo/etiqueta/Google/site com evidencia, sem inventar', () => {
  assert.deepEqual(extrairOrigemEstruturada({ codigoAnuncio: 'SM1' }),
    { origem: 'Tráfego Pago', campanha: 'SM1', codigoOrigem: 'SM1', origemEvidencia: 'codigoAnuncio' });
  assert.equal(extrairOrigemEstruturada({ etiquetas: ['Cliente Tráfego pago', 'RMKT1'] }).codigoOrigem, 'RMKT1');
  const semCodigo = extrairOrigemEstruturada({ etiquetas: ['Cliente Tráfego pago'] });
  assert.equal(semCodigo.origem, 'Tráfego Pago');
  assert.equal(semCodigo.campanha, '');
  assert.equal(extrairOrigemEstruturada({ etiquetas: ['Cliente Google'] }).origem, 'Google');
  assert.equal(extrairOrigemEstruturada({ observacoes: 'veio pelo Google' }).origem, 'Google');
  assert.equal(extrairOrigemEstruturada({ obs: 'pesquisou no google e achou caro' }), null);
  assert.equal(extrairOrigemEstruturada({ fonteVenda: 'Site Hapvida' }).origem, 'Site Hapvida');
  assert.equal(extrairOrigemEstruturada({ nome: 'Maria', obs: 'quer cotacao' }), null);
  assert.equal(extrairOrigemEstruturada({ obs: 'campanha OF1 dezembro' }).codigoOrigem, 'OF1');
  // Estruturado existente vence evidencia fraca.
  assert.equal(extrairOrigemEstruturada(
    { codigoOrigem: 'LEAD1', origem: 'Tráfego Pago', obs: 'SM1' }).codigoOrigem, 'LEAD1');
  assert.equal(rotuloOrigem({ codigoOrigem: 'SITE1', origem: 'Site Hapvida' }), 'SITE1');
  assert.equal(rotuloOrigem({}), 'Não informado');
});

test('11 backfill: dry-run planeja so com evidencia e e idempotente', () => {
  const registros = [
    { id: 'a', obs: 'SM1' },
    { id: 'b', etiquetas: ['Cliente Google'] },
    { id: 'c', nome: 'Sem evidencia' },
    { id: 'd', origem: 'Tráfego Pago', campanha: 'OF1', codigoOrigem: 'OF1', origemEvidencia: 'formulario' },
  ];
  const plano = planejarBackfillOrigem(registros);
  assert.equal(plano.total, 4);
  assert.equal(plano.paraAtualizar, 2);
  assert.equal(plano.semEvidencia, 1);
  assert.equal(plano.jaEstruturados, 1);
  assert.deepEqual(plano.porCodigo, { SM1: 1, '(sem codigo)': 1 });
  const aplicado = registros.map(r => {
    const p = plano.patches.find(x => x.id === r.id);
    return p ? { ...r, ...p.patch } : r;
  });
  assert.equal(planejarBackfillOrigem(aplicado).paraAtualizar, 0);
  assert.deepEqual(patchOrigemEstruturada({ nome: 'x' }), {});
});

test('11 site-lead grava origem/campanha/codigoOrigem estruturados', () => {
  const base = {
    nome: 'Maria Silva', whatsapp: '11999990001', email: 'm@x.com',
    cpf: '52998224725', consentimento_lgpd: 'sim', request_id: 'req-teste-123',
  };
  const comCodigo = buildLeadDocument({ ...base, codigo: 'SM1' },
    { ownerUid: DONO, organizationId: DONO, now: AGORA });
  assert.equal(comCodigo.doc.origem, 'Site Hapvida');
  assert.equal(comCodigo.doc.campanha, 'SM1');
  assert.equal(comCodigo.doc.codigoOrigem, 'SM1');
  const semCodigo = buildLeadDocument({ ...base, codigo: 'XYZ' },
    { ownerUid: DONO, organizationId: DONO, now: AGORA });
  assert.equal(semCodigo.doc.campanha, '');
  assert.equal(semCodigo.doc.origem, 'Site Hapvida');
});

// ---------- item 4: duplicados ----------
const leadDup = (over = {}) => ({
  userId: DONO, organizationId: DONO, telefone: '11999990001', ...over,
});
test('4 plano de mescla preserva historico/status/etiquetas/anexos/origem', () => {
  const grupo = [
    leadDup({
      id: 'a', nome: 'Maria', status: 'Perfil Inválido', obs: 'primeiro contato',
      historicoStatus: [{ de: null, para: 'Novo', em: '2026-12-01T00:00:00Z' }],
      etiquetas: ['Cliente Tráfego pago', 'SM1'],
      anexos: [{ nome: 'rg.pdf', pathname: 'anexos/rg.pdf' }],
    }),
    leadDup({
      id: 'b', nome: 'Maria Silva', email: 'm@x.com', cidade: 'São Paulo',
      status: 'Em Negociação', obs: 'pediu proposta',
      historicoStatus: [{ de: 'Novo', para: 'Em Negociação', em: '2026-12-05T00:00:00Z' }],
      interacoes: [{ texto: 'liguei', criadoEm: '2026-12-05T10:00:00Z' }],
      etiquetas: ['Família'],
    }),
  ];
  const plano = planoMescla(grupo);
  assert.equal(plano.principal.id, 'b'); // mais completo
  assert.equal(plano.patch.status, undefined); // ja e o mais avancado
  assert.equal(plano.patch.historicoStatus.length, 2);
  assert.equal(plano.patch.interacoes.length, 1);
  assert.equal(plano.patch.anexos.length, 1);
  assert.ok(plano.patch.etiquetas.includes('SM1'));
  assert.ok(plano.patch.etiquetas.includes('Família'));
  assert.match(plano.patch.obs, /primeiro contato/);
  assert.match(plano.patch.obs, /pediu proposta/);
  assert.equal(plano.patch.codigoOrigem, 'SM1');
  assert.deepEqual(plano.patch.mesclaDuplicados.idsMesclados, ['a']);
  assert.equal(statusMaisAvancado(grupo), 'Em Negociação');
  // Telefone invalido/curto nao forma grupo (nunca apagar por chute).
  assert.equal(gruposDuplicados([{ id: 'x', telefone: '123' }, { id: 'y', telefone: '123' }]).length, 0);
  const rel = relatorioDuplicados(grupo);
  assert.equal(rel.totalGrupos, 1);
  assert.equal(rel.grupos[0].telefoneMascarado, '•••0001');
  assert.ok(!JSON.stringify(rel).includes('11999990001'));
});

test('4 acao duplicados: dry-run nao escreve, vendedor negado, mescla reversivel', async () => {
  const db = fakeDb({
    [`usuarios/${DONO}`]: perfil({ role: 'gerente' }),
    'usuarios/vend-1': perfil(),
    'leads/a': leadDup({ nome: 'Maria', status: 'Novo', obs: 'SM1' }),
    'leads/b': leadDup({ nome: 'Maria Silva', email: 'm@x.com', cidade: 'SP', status: 'Em Negociação' }),
    'leads/c': leadDup({ nome: 'João', telefone: '11988880002', status: 'Novo' }),
  });
  const handler = handlerEquipe(db);
  const antes = db.store.size;
  let res = await chamar(handler, DONO, { action: 'duplicados', colecao: 'leads' });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.dryRun, true);
  assert.equal(res.body.totalGrupos, 1);
  assert.equal(db.store.size, antes); // dry-run nao escreveu
  res = await chamar(handler, 'vend-1', { action: 'duplicados', colecao: 'leads' });
  assert.equal(res.statusCode, 403);
  // Telefones diferentes: recusa sem tocar em nada.
  res = await chamar(handler, DONO,
    { action: 'duplicados', colecao: 'leads', confirmar: true, ids: ['a', 'c'] });
  assert.equal(res.statusCode, 400);
  assert.ok(db.store.has('leads/a') && db.store.has('leads/c'));
  // Mescla confirmada: snapshot + principal + lixeira com ponteiro.
  res = await chamar(handler, DONO,
    { action: 'duplicados', colecao: 'leads', confirmar: true, ids: ['a', 'b'] });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.principalId, 'b');
  assert.deepEqual(res.body.idsMesclados, ['a']);
  assert.ok(res.body.snapshotId);
  assert.equal(db.store.has('leads/a'), false);
  const snapshot = db.store.get(`duplicados_snapshots/${res.body.snapshotId}`);
  assert.equal(snapshot.registros.length, 2);
  const lixeira = db.store.get('lixeira/lead-a');
  assert.equal(lixeira.mescladoEmId, 'b');
  assert.equal(lixeira.snapshotId, res.body.snapshotId);
  assert.equal(db.store.get('leads/b').codigoOrigem, 'SM1');
  // Reversivel pela restauracao da lixeira existente.
  res = await chamar(handler, DONO,
    { action: 'registro', op: 'lixeira-restaurar', colecao: 'leads', id: 'lead-a' });
  assert.equal(res.statusCode, 200);
  assert.ok(db.store.has('leads/a'));
});

test('11 acao origem-backfill: dry-run sem escrita, confirmar grava so evidencia', async () => {
  const db = fakeDb({
    [`usuarios/${DONO}`]: perfil({ role: 'gerente' }),
    'leads/a': leadDup({ nome: 'Maria', obs: 'veio do SM1' }),
    'leads/b': leadDup({ nome: 'João', telefone: '11988880002' }),
  });
  const handler = handlerEquipe(db);
  let res = await chamar(handler, DONO, { action: 'origem-backfill', colecao: 'leads' });
  assert.equal(res.body.dryRun, true);
  assert.equal(res.body.paraAtualizar, 1);
  assert.equal(res.body.semEvidencia, 1);
  assert.equal(db.store.get('leads/a').codigoOrigem, undefined);
  res = await chamar(handler, DONO,
    { action: 'origem-backfill', colecao: 'leads', confirmar: true });
  assert.equal(res.body.atualizados, 1);
  assert.equal(db.store.get('leads/a').codigoOrigem, 'SM1');
  assert.equal(db.store.get('leads/b').codigoOrigem, undefined);
});

// ---------- item 3: quota ----------
test('3 lerLeadsPeriodo: recorte por periodo, projecao, truncamento e fallback', async () => {
  const chamadas = [];
  const rowsPeriodo = [
    { id: '1', data: { userId: DONO, abertura: '2026-12-15T10:00:00.000Z' } },
    { id: '2', data: { userId: DONO, abertura: '2026-12-15T11:00:00.000Z' } },
    { id: '3', data: { userId: DONO, abertura: '2026-12-15T12:00:00.000Z' } },
  ];
  const db = {
    async query(colecao, opts) {
      chamadas.push({ colecao, opts });
      return rowsPeriodo.slice(0, opts.limit);
    },
  };
  const r = await lerLeadsPeriodo(db,
    { ownerUid: DONO, since: '2026-12-15', until: '2026-12-15', limite: 2 });
  assert.equal(r.rows.length, 2);
  assert.equal(r.truncou, true);
  assert.equal(r.docsLidos, 3); // teto 2 + 1 p/ detectar, nao 5.000
  assert.ok(chamadas[0].opts.select.includes('abertura'));
  assert.equal(chamadas[0].opts.where.length, 3); // userId + faixa
  // Indice composto ausente: fallback so por abertura + dono na memoria.
  let tentativas = 0;
  const dbSemIndice = {
    async query(colecao, opts) {
      tentativas++;
      if (Array.isArray(opts.where) && opts.where.length > 2) {
        const e = new Error('FAILED_PRECONDITION index'); e.status = 400; throw e;
      }
      return [...rowsPeriodo, { id: '9', data: { userId: 'outro', abertura: '2026-12-15T09:00:00.000Z' } }]
        .slice(0, opts.limit);
    },
  };
  const r2 = await lerLeadsPeriodo(dbSemIndice,
    { ownerUid: DONO, since: '2026-12-15', until: '2026-12-15', limite: 100 });
  assert.equal(tentativas, 2);
  assert.equal(r2.rows.length, 3); // lead de outro dono fora
  assert.equal(r2.truncou, false);
});

// ---------- item 5: foto/Blob/anexos ----------
function jpegBytes(extra = 0) {
  const sof = Buffer.alloc(11);
  sof[0] = 0xff; sof[1] = 0xc0; sof.writeUInt16BE(9, 2); sof[4] = 8;
  sof.writeUInt16BE(5, 5); sof.writeUInt16BE(4, 7); sof[9] = 1; sof[10] = 0x11;
  return Buffer.concat([Buffer.from([0xff, 0xd8]), sof,
    Buffer.alloc(extra), Buffer.from([0xff, 0xd9])]);
}
function reqUpload(buffer) {
  return {
    method: 'POST', query: { kind: 'foto', filename: 'foto.jpg' },
    headers: { 'content-length': String(buffer.length), 'content-type': 'image/jpeg' },
    async *[Symbol.asyncIterator]() { yield buffer; },
  };
}
test('5 foto no Blob: servidor confirma pathname e so entao limpa dataUrl', async () => {
  const gravado = {};
  const handler = createBlobUploadHandler({
    putImpl: async pathname => ({ url: 'https://blob/x', pathname }),
    createDb: () => ({
      async patchDoc(path, data) { gravado[path] = data; },
    }),
    requireUser: async () => ({ uid: 'u1', ownerUid: DONO, isOwner: false }),
    now: () => AGORA,
  });
  const res = fakeRes();
  await handler(reqUpload(jpegBytes()), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.storage, 'blob');
  assert.equal(res.body.perfilAtualizado, true);
  assert.equal(gravado['usuarios/u1'].fotoDataUrl, '');
  assert.match(gravado['usuarios/u1'].fotoPathname, /usuarios\/u1\/perfil\//);
});

test('5 foto fallback: dataUrl enxuta ok, acima de 200 KB recusada', async () => {
  assert.equal(FOTO_FALLBACK_MAX_BYTES, 200 * 1024);
  const gravado = {};
  const handler = createBlobUploadHandler({
    putImpl: async () => { throw new Error('storage limit exceeded'); },
    createDb: () => ({ async patchDoc(path, data) { gravado[path] = data; } }),
    requireUser: async () => ({ uid: 'u1', ownerUid: DONO, isOwner: false }),
    now: () => AGORA,
  });
  let res = fakeRes();
  await handler(reqUpload(jpegBytes(1000)), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.fotoDataUrl, true);
  assert.ok(gravado['usuarios/u1'].fotoDataUrl.length <= 280000);
  res = fakeRes();
  await handler(reqUpload(jpegBytes(300 * 1024)), res);
  assert.equal(res.statusCode, 503); // grande demais p/ Firestore: nao grava
});

test('5 anexos pesados fora do Firestore e foto sem truncamento', async () => {
  const limpo = sanitizarRegistro({
    nome: 'Maria',
    anexos: [{ nome: 'doc.pdf', pathname: 'anexos/doc.pdf', url: `data:application/pdf;base64,${'A'.repeat(9000)}` }],
  });
  assert.equal(limpo.anexos[0].pathname, 'anexos/doc.pdf');
  assert.equal(limpo.anexos[0].url, ''); // data: pesado nao persiste
  // registro usuarios: fotoDataUrl de 5.000 chars nao e truncada em 4.000.
  const db = fakeDb({ 'usuarios/vend-1': perfil() });
  const handler = handlerEquipe(db);
  const foto = `data:image/jpeg;base64,${'A'.repeat(5000)}`;
  let res = await chamar(handler, 'vend-1', {
    action: 'registro', op: 'update', colecao: 'usuarios', id: 'vend-1',
    data: { fotoDataUrl: foto },
  });
  assert.equal(res.statusCode, 200);
  assert.equal(db.store.get('usuarios/vend-1').fotoDataUrl, foto);
  res = await chamar(handler, 'vend-1', {
    action: 'registro', op: 'update', colecao: 'usuarios', id: 'vend-1',
    data: { fotoDataUrl: `data:image/jpeg;base64,${'A'.repeat(280001)}` },
  });
  assert.equal(res.statusCode, 400);
});

// ---------- item 6: propostas antigas do Blob ----------
function blobFake(legadas) {
  return {
    async listar(limite) {
      return legadas.slice(0, limite).map(l => ({ id: l.id, data: l.meta }));
    },
    async obter(token) {
      const l = legadas.find(x => x.id === token);
      return l && l.html ? { html: l.html, resumo: l.meta, criadoEm: l.meta.criadoEm } : null;
    },
    async obterMeta(token) {
      return legadas.find(x => x.id === token)?.meta || null;
    },
    async apagar() { throw new Error('migracao nao pode apagar do Blob'); },
  };
}
test('6 migrarLegadasBlob: dry-run, idempotente, sem token no relatorio', async () => {
  _resetCachesPropostas();
  const meta = userId => ({
    userId, criadoEm: '2026-12-01T00:00:00.000Z', clienteNome: 'Cliente',
    statusComercial: 'enviada', aberturas: 0,
  });
  const legadas = [
    { id: 'tok-pendente', html: '<html>proposta</html>', meta: meta(DONO) },
    { id: 'tok-ja', html: '<html>velha</html>', meta: meta(DONO) },
    { id: 'tok-outro', html: '<html>outro</html>', meta: meta('outro-dono') },
    { id: 'tok-sem-html', html: '', meta: meta(DONO) },
  ];
  const db = fakeDb({
    'propostas/tok-ja': {
      userId: DONO, criadoEm: '2026-12-01T00:00:00.000Z',
      resumo: { ...meta(DONO), statusComercial: 'aceitou' }, htmlGzip: 'existente',
    },
  });
  const hibrido = createHybridPropostasStore(
    createFirestorePropostasStore(db), blobFake(legadas));
  const dry = await hibrido.migrarLegadasBlob({ ownerUid: DONO, dryRun: true });
  assert.deepEqual(
    { total: dry.total, ja: dry.jaMigradas, pend: dry.pendentes, outro: dry.outroDono },
    { total: 4, ja: 1, pend: 2, outro: 1 });
  assert.equal(db.store.has('propostas/tok-pendente'), false); // dry-run nao grava
  assert.ok(!JSON.stringify(dry).includes('tok-')); // token nao sai
  const exec = await hibrido.migrarLegadasBlob({ ownerUid: DONO, dryRun: false });
  assert.equal(exec.migradas, 1);
  assert.equal(exec.falhas, 1); // sem HTML = falha, nao sucesso vazio
  assert.ok(db.store.has('propostas/tok-pendente')); // mesmo token/link
  assert.equal(db.store.get('propostas/tok-ja').resumo.statusComercial, 'aceitou'); // nao sobrescreveu
  assert.equal(db.store.get('propostas_migracao/blob').completa, false); // falha = nao completa
  // Rodar de novo: pendente vira jaMigradas (idempotente).
  const deNovo = await hibrido.migrarLegadasBlob({ ownerUid: DONO, dryRun: true });
  assert.equal(deNovo.jaMigradas, 2);
  _resetCachesPropostas();
});

// ---------- item 10: backup/restauracao isolada ----------
test('10 backup: hash canonico, restauracao isolada confere contagens/hash', async () => {
  const fixture = {
    meta: { uid: DONO, exportadoEm: ISO, app: 'CRM Recupera AI', versao: 2 },
    dados: {
      clients: [{ id: 'c1', userId: DONO, nomeTitular: 'Cliente Um' }],
      leads: [
        { id: 'l2', userId: DONO, nome: 'Lead Dois', status: 'Novo' },
        { id: 'l1', userId: DONO, nome: 'Lead Um', status: 'Em Negociação' },
      ],
      usuario: { id: DONO, nome: 'Léo', role: 'gerente', organizationId: DONO },
    },
    painel: {},
  };
  fixture.meta.integridade = integridadeBackup(fixture);
  // Ordem das listas nao muda o hash (canonico).
  const reordenado = structuredClone(fixture);
  reordenado.dados.leads.reverse();
  assert.equal(integridadeBackup(reordenado).hash, fixture.meta.integridade.hash);
  // Dry-run nao grava nada.
  const dbDry = fakeDb({});
  const dry = await restoreBackupData(fixture, { db: dbDry, ownerUid: DONO, dryRun: true });
  assert.equal(dbDry.store.size, 0);
  assert.equal(dry.integridadeOk, true);
  assert.equal(dry.counts.leads, 2);
  // Restauracao isolada em store falso + conferencia por hash/contagem.
  const db = fakeDb({ [`usuarios/${DONO}`]: { role: 'gerente', organizationId: DONO } });
  const r = await restoreBackupData(fixture, { db, ownerUid: DONO });
  assert.equal(r.integridadeOk, true);
  assert.equal(db.store.get('leads/l1').nome, 'Lead Um');
  assert.equal(db.store.get('clients/c1').userId, DONO);
  assert.equal(db.store.get(`usuarios/${DONO}`).nome, 'Léo');
  const { backup, counts } = await collectBackup(db, DONO, { now: AGORA });
  assert.equal(counts.leads, 2);
  assert.equal(backup.meta.integridade.porColecao.leads.count, 2);
  assert.equal(backup.meta.integridade.porColecao.leads.hash,
    fixture.meta.integridade.porColecao.leads.hash);
});

// ---------- itens 1 e 9: regras/papeis/bibliotecas (estatico) ----------
test('1 regras: papeis, isolamento, allowlist, snapshot e foto limitados', () => {
  const rules = readFileSync(new URL('../firebase/firestore.rules', import.meta.url), 'utf8');
  for (const trecho of [
    'function isGerente()', 'function isSupervisor()', 'function isActiveMember()',
    'pendente', 'canReadTeamRecord', 'organizationId() == uid()',
    "return name in ['lixeira', 'csv_mappings'];",
    'match /duplicados_snapshots/{id}',
    'function fotoDataUrlOk(data)', '280000',
    "allow create: if false;", // usuarios: cadastro so pelo servidor
  ]) assert.ok(rules.includes(trecho), trecho);
  const script = readFileSync(new URL('../scripts/test-emulator.sh', import.meta.url), 'utf8');
  assert.match(script, /emulators:exec --only firestore,storage/);
  assert.match(script, /demo-crm-recuperacao/);
  const indices = JSON.parse(readFileSync(
    new URL('../firebase/firestore.indexes.json', import.meta.url), 'utf8'));
  assert.ok(indices.indexes.some(i => i.collectionGroup === 'leads'
    && i.fields.map(f => f.fieldPath).join(',') === 'userId,abertura'));
});

test('9 bibliotecas atualizadas e sem referencia morta no codigo', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.dependencies.botid, '^1.5.17');
  assert.equal(pkg.dependencies.jose, '^6.3.1');
  assert.equal(pkg.devDependencies['firebase-tools'], '^15.40.0');
  // Majors nao sobem sem teste dedicado.
  assert.equal(pkg.dependencies['@vercel/blob'], '^2.9.0');
  assert.equal(pkg.devDependencies['@firebase/rules-unit-testing'], '^5.0.2');
  for (const arquivo of ['../lib/equipe-handler.js', '../api/site-admin.js', '../index.html']) {
    const src = readFileSync(new URL(arquivo, import.meta.url), 'utf8');
    assert.doesNotMatch(src, /ADMIN_PANEL_PASSWORD|ADMIN_PANEL_SECRET|ADMIN_SESSION_VERSION|HAPVIDA_LEADS_READ_TOKEN/);
  }
});
