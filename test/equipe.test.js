import test from 'node:test';
import assert from 'node:assert/strict';
import { createEquipeHandler, limparCacheConfigOrg } from '../lib/equipe-handler.js';
import {
  normalizeRole, normalizeStatus, chooseRoundRobin, hashInviteToken,
  aplicarRodizioSiteLead, mapAuthUser,
} from '../lib/equipe.js';
import { buildLeadDocument, buildUpdateFields } from '../lib/site-lead.js';

const DONO = 'uid-dono';
const AGORA = new Date('2026-12-21T12:00:00.000Z');
const ISO = AGORA.toISOString();

// ---------- fakes ----------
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
  return {
    store,
    async getDoc(path) { return store.has(path) ? structuredClone(store.get(path)) : null; },
    async setDoc(path, data) { store.set(path, structuredClone(data)); },
    async patchDoc(path, data) {
      store.set(path, { ...(store.get(path) || {}), ...structuredClone(data) });
    },
    async createDocIfAbsent(path, data) {
      if (store.has(path)) return false;
      store.set(path, structuredClone(data));
      return true;
    },
    async commit(writes) {
      for (const w of writes) {
        if (w.currentDocument?.exists && !store.has(w.path)) {
          const e = new Error('precondition'); e.status = 400; throw e;
        }
        if (w.delete) { store.delete(w.path); continue; }
        if (w.updateMask) {
          const atual = { ...(store.get(w.path) || {}) };
          for (const campo of w.updateMask) {
            if (campo in (w.data || {})) atual[campo] = structuredClone(w.data[campo]);
            else delete atual[campo];
          }
          store.set(w.path, atual);
        } else {
          store.set(w.path, structuredClone(w.data));
        }
      }
    },
    async query(collection, { where = null, limit = 300 } = {}) {
      const rows = [];
      for (const [path, data] of store) {
        const [col, id] = path.split('/');
        if (col !== collection || !id) continue;
        if (where && data[where.field] !== where.value) continue;
        rows.push({ id, data: structuredClone(data) });
      }
      return rows.slice(0, limit);
    },
  };
}

const perfil = (over = {}) => ({
  nome: 'Pessoa', email: 'pessoa@teste.com', role: 'vendedor', status: 'ativo',
  organizationId: DONO, supervisorId: '', createdAt: ISO, updatedAt: ISO, lastAccessAt: '',
  ...over,
});

function handlerCom(db, { authUsers = [], authFalha = false, createAuthUser = null } = {}) {
  return createEquipeHandler({
    env: { CRM_LEAD_OWNER_UID: DONO },
    createDb: () => db,
    requireUser: async req => {
      if (!req.testUid) { const e = new Error('sem token'); e.statusCode = 401; throw e; }
      return { uid: req.testUid, email: req.testEmail || null };
    },
    now: () => AGORA,
    ...(createAuthUser ? { createAuthUser } : {}),
    listAuthUsers: async () => {
      if (authFalha) throw new Error('identitytoolkit_http_403');
      return authUsers;
    },
  });
}

async function chamar(handler, uid, body, email = null) {
  const res = fakeRes();
  await handler(
    { method: 'POST', headers: {}, body, testUid: uid, testEmail: email },
    res,
  );
  return res;
}

// ---------- lógica pura ----------
test('normalizeRole/status: admin legado=gerente, ausente=ativo/vendedor, inválido fail-closed', () => {
  assert.equal(normalizeRole('admin'), 'gerente');
  assert.equal(normalizeRole(undefined), 'vendedor');
  assert.equal(normalizeRole('root'), null);
  assert.equal(normalizeStatus(undefined), 'ativo');
  assert.equal(normalizeStatus('estranho'), 'pendente');
});

test('chooseRoundRobin: próximo a partir do cursor, pula inativo e dá a volta', () => {
  const members = [
    { uid: 'a', ...perfil({ status: 'bloqueado' }) },
    { uid: 'b', ...perfil() },
    { uid: 'c', ...perfil({ role: 'supervisor' }) },
  ];
  const config = { autoAssignEnabled: true, memberUids: ['a', 'b', 'c'], cursor: 0 };
  const escolha = chooseRoundRobin(members, config, { organizationId: DONO });
  assert.equal(escolha.uid, 'b'); // 'a' bloqueado é pulado
  assert.equal(escolha.nextCursor, 2);
  const volta = chooseRoundRobin(members, { ...config, cursor: 3 }, { organizationId: DONO });
  assert.equal(volta.uid, 'b'); // cursor 3 volta p/ início e pula 'a'
  assert.equal(chooseRoundRobin([], config, { organizationId: DONO }), null);
});

test('mapAuthUser nunca expõe hash/senha', () => {
  const user = mapAuthUser({
    localId: 'uid-x', email: 'X@Teste.com', displayName: 'X', disabled: true,
    createdAt: '1766000000000', lastLoginAt: '1766100000000',
    passwordHash: 'segredo', salt: 'segredo',
  });
  assert.equal(user.uid, 'uid-x');
  assert.equal(user.email, 'x@teste.com');
  assert.equal(user.disabled, true);
  assert.equal('passwordHash' in user, false);
  assert.equal('salt' in user, false);
});

// ---------- session ----------
test('session owner: bootstrap gerente/ativo/org sem apagar campos', async () => {
  const db = fakeDb({ [`usuarios/${DONO}`]: { nome: 'Léo', role: 'admin', foto: 'foto.png' } });
  const res = await chamar(handlerCom(db), DONO, { action: 'session', intent: 'login' }, 'leo@teste.com');
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.access, 'ativo');
  assert.equal(res.body.profile.role, 'gerente');
  assert.equal(res.body.profile.organizationId, DONO);
  const salvo = db.store.get(`usuarios/${DONO}`);
  assert.equal(salvo.foto, 'foto.png');
  assert.equal(salvo.nome, 'Léo');
  assert.equal(salvo.status, 'ativo');
  assert.equal(salvo.lastAccessAt, ISO);
});

test('session cadastro: nasce pendente vendedor, papel pedido é ignorado', async () => {
  const db = fakeDb();
  const h = handlerCom(db);
  const res = await chamar(h, 'uid-novo', {
    action: 'session', intent: 'cadastro', nome: 'Novo Vendedor', role: 'gerente',
  }, 'novo@teste.com');
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.access, 'pendente');
  assert.equal(res.body.profile.role, 'vendedor');
  assert.equal(res.body.profile.status, 'pendente');
  // Login seguinte continua pendente, sem dados além do perfil.
  const login = await chamar(h, 'uid-novo', { action: 'session', intent: 'login' }, 'novo@teste.com');
  assert.equal(login.statusCode, 200);
  assert.equal(login.body.access, 'pendente');
});

test('session sem perfil e sem convite: 403 sem_acesso; sem token: 401', async () => {
  const h = handlerCom(fakeDb());
  const res = await chamar(h, 'uid-estranho', { action: 'session', intent: 'login' });
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.error, 'sem_acesso');
  assert.equal(res.body.access, 'sem_acesso');
  const semToken = await chamar(h, null, { action: 'session', intent: 'login' });
  assert.equal(semToken.statusCode, 401);
});

test('convite: cria link, guarda só hash, ativa pendente e não aceita reuso', async () => {
  const db = fakeDb({
    [`usuarios/${DONO}`]: perfil({ role: 'gerente' }),
    'usuarios/uid-sup': perfil({ role: 'supervisor', nome: 'Sup' }),
    'usuarios/uid-pend': perfil({ status: 'pendente', nome: 'Pendente' }),
  });
  const h = handlerCom(db);
  const criado = await chamar(h, DONO, {
    action: 'invite-create', role: 'vendedor', supervisorId: 'uid-sup',
    email: 'vend@teste.com', expiresDays: 7,
  });
  assert.equal(criado.statusCode, 200);
  const token = decodeURIComponent(criado.body.linkPath.replace('/?convite=', ''));
  assert.ok(token.length >= 40);
  const docConvite = db.store.get(`equipe_convites/${criado.body.invite.id}`);
  assert.equal(criado.body.invite.id, hashInviteToken(token));
  assert.equal(JSON.stringify(docConvite).includes(token), false);

  const ativado = await chamar(h, 'uid-pend', {
    action: 'session', intent: 'convite', inviteToken: token,
  }, 'vend@teste.com');
  assert.equal(ativado.statusCode, 200);
  assert.equal(ativado.body.access, 'ativo');
  assert.equal(ativado.body.profile.role, 'vendedor');
  assert.equal(ativado.body.profile.supervisorId, 'uid-sup');
  assert.equal(db.store.get(`equipe_convites/${criado.body.invite.id}`).usedBy, 'uid-pend');

  const reuso = await chamar(h, 'uid-outro', {
    action: 'session', intent: 'convite', inviteToken: token,
  }, 'vend@teste.com');
  assert.equal(reuso.statusCode, 403);
  assert.equal(reuso.body.error, 'convite_utilizado');
  assert.equal(db.store.has('usuarios/uid-outro'), false);
});

test('convite expirado e e-mail divergente: erro claro, sem criar acesso', async () => {
  const tokenExp = 'token-expirado-teste';
  const tokenEmail = 'token-email-teste';
  const db = fakeDb({
    [`equipe_convites/${hashInviteToken(tokenExp)}`]: {
      email: '', role: 'vendedor', supervisorId: '', organizationId: DONO,
      expiresAt: '2026-12-20T12:00:00.000Z', createdAt: ISO, createdBy: DONO,
      usedAt: '', usedBy: '', revokedAt: '',
    },
    [`equipe_convites/${hashInviteToken(tokenEmail)}`]: {
      email: 'certa@teste.com', role: 'supervisor', supervisorId: '', organizationId: DONO,
      expiresAt: '2026-12-28T12:00:00.000Z', createdAt: ISO, createdBy: DONO,
      usedAt: '', usedBy: '', revokedAt: '',
    },
  });
  const h = handlerCom(db);
  const expirado = await chamar(h, 'uid-a', {
    action: 'session', intent: 'convite', inviteToken: tokenExp,
  }, 'a@teste.com');
  assert.equal(expirado.statusCode, 400);
  assert.equal(expirado.body.error, 'convite_expirado');
  const divergente = await chamar(h, 'uid-b', {
    action: 'session', intent: 'convite', inviteToken: tokenEmail,
  }, 'outra@teste.com');
  assert.equal(divergente.statusCode, 403);
  assert.equal(divergente.body.error, 'convite_email_divergente');
  assert.equal(db.store.has('usuarios/uid-a'), false);
  assert.equal(db.store.has('usuarios/uid-b'), false);
});

test('invite-create valida papel, supervisor ativo e validade', async () => {
  const db = fakeDb({
    [`usuarios/${DONO}`]: perfil({ role: 'gerente' }),
    'usuarios/uid-sup-bloq': perfil({ role: 'supervisor', status: 'bloqueado' }),
  });
  const h = handlerCom(db);
  assert.equal((await chamar(h, DONO, { action: 'invite-create', role: 'admin' })).body.error, 'invalid_role');
  assert.equal((await chamar(h, DONO, {
    action: 'invite-create', role: 'vendedor', supervisorId: 'uid-sup-bloq',
  })).body.error, 'invalid_supervisor');
  assert.equal((await chamar(h, DONO, {
    action: 'invite-create', role: 'vendedor', expiresDays: 31,
  })).body.error, 'invalid_expires_days');
  // Vendedor não cria convite.
  const db2 = fakeDb({ 'usuarios/uid-vend': perfil() });
  assert.equal((await chamar(handlerCom(db2), 'uid-vend', {
    action: 'invite-create', role: 'vendedor',
  })).statusCode, 403);
});

// ---------- list / members ----------
test('list: só gerente, conta Auth sem perfil da org não vaza e degrada sem Auth', async () => {
  const db = fakeDb({
    [`usuarios/${DONO}`]: perfil({ role: 'gerente', nome: 'Léo' }),
    'usuarios/uid-vend': perfil({ nome: 'Vend' }),
    [`equipe_config/${DONO}`]: {
      autoAssignEnabled: true, memberUids: ['uid-vend'], cursor: 1, updatedAt: ISO, updatedBy: DONO,
    },
  });
  const authUsers = [
    { uid: DONO, nome: 'Léo', email: 'leo@teste.com', disabled: false, createdAt: ISO, lastLoginAt: ISO },
    { uid: 'uid-auth', nome: 'Só Auth', email: 'auth@teste.com', disabled: true, createdAt: ISO, lastLoginAt: ISO },
  ];
  const res = await chamar(handlerCom(db, { authUsers }), DONO, { action: 'list' });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.authUnavailable, false);
  // Isolamento: conta Auth sem perfil nesta organizacao e de outra
  // base/conta — nao aparece nem com e-mail/nome.
  assert.equal(res.body.members.find(m => m.uid === 'uid-auth'), undefined);
  assert.equal(res.body.members.find(m => m.uid === DONO).role, 'gerente');
  assert.equal(res.body.config.cursor, 1);

  const negado = await chamar(handlerCom(db, { authUsers }), 'uid-vend', { action: 'list' });
  assert.equal(negado.statusCode, 403);

  const degradado = await chamar(handlerCom(db, { authFalha: true }), DONO, { action: 'list' });
  assert.equal(degradado.statusCode, 200);
  assert.equal(degradado.body.authUnavailable, true);
  assert.equal(degradado.body.members.length, 2);
});

test('members: supervisor vê só ele e seus vendedores; gerente vê todos', async () => {
  const db = fakeDb({
    [`usuarios/${DONO}`]: perfil({ role: 'gerente' }),
    'usuarios/uid-sup': perfil({ role: 'supervisor' }),
    'usuarios/uid-v1': perfil({ supervisorId: 'uid-sup' }),
    'usuarios/uid-v2': perfil({ supervisorId: 'uid-outro-sup' }),
    'usuarios/uid-pend': perfil({ status: 'pendente', supervisorId: 'uid-sup' }),
  });
  const h = handlerCom(db);
  const doSup = await chamar(h, 'uid-sup', { action: 'members' });
  assert.deepEqual(doSup.body.members.map(m => m.uid).sort(), ['uid-sup', 'uid-v1']);
  const doGerente = await chamar(h, DONO, { action: 'members' });
  assert.equal(doGerente.body.members.length, 4); // pendente fora
  assert.equal((await chamar(h, 'uid-v1', { action: 'members' })).statusCode, 403);
});

// ---------- approve / reject / block / set-role ----------
test('approve/block: dono protegido; authOnly aprovado com nome/e-mail do corpo', async () => {
  const db = fakeDb({
    [`usuarios/${DONO}`]: perfil({ role: 'gerente', nome: 'Léo' }),
    'usuarios/uid-sup': perfil({ role: 'supervisor' }),
  });
  const h = handlerCom(db);
  assert.equal((await chamar(h, DONO, {
    action: 'block', uid: DONO, blocked: true,
  })).body.error, 'owner_protegido');
  assert.equal((await chamar(h, DONO, {
    action: 'set-role', uid: DONO, role: 'vendedor',
  })).body.error, 'owner_protegido');
  assert.equal((await chamar(h, DONO, {
    action: 'reject', uid: DONO,
  })).body.error, 'owner_protegido');

  const aprovado = await chamar(h, DONO, {
    action: 'approve', uid: 'uid-auth', role: 'vendedor', supervisorId: 'uid-sup',
    nome: 'Do Auth', email: 'auth@teste.com',
  });
  assert.equal(aprovado.statusCode, 200);
  assert.equal(aprovado.body.profile.status, 'ativo');
  assert.equal(aprovado.body.profile.supervisorId, 'uid-sup');
  assert.equal(db.store.get('usuarios/uid-auth').nome, 'Do Auth');

  const bloqueado = await chamar(h, DONO, { action: 'block', uid: 'uid-auth', blocked: true });
  assert.equal(bloqueado.body.profile.status, 'bloqueado');
  const desbloqueado = await chamar(h, DONO, { action: 'block', uid: 'uid-auth', blocked: false });
  assert.equal(desbloqueado.body.profile.status, 'ativo');
  const recusado = await chamar(h, DONO, { action: 'reject', uid: 'uid-auth' });
  assert.equal(recusado.body.profile.status, 'recusado');
});

// ---------- assign ----------
test('assign: gerente atribui qualquer; histórico limitado e campos atualizados', async () => {
  const db = fakeDb({
    [`usuarios/${DONO}`]: perfil({ role: 'gerente' }),
    'usuarios/uid-sup': perfil({ role: 'supervisor' }),
    'usuarios/uid-v1': perfil({ supervisorId: 'uid-sup' }),
    'leads/lead-1': {
      nome: 'Lead', organizationId: DONO, userId: DONO,
      responsavelId: DONO, vendedorId: DONO, supervisorId: '',
      historicoAtribuicao: Array.from({ length: 50 }, (_, i) => ({ de: '', para: `x${i}`, em: ISO, por: DONO, via: 'manual' })),
    },
  });
  const res = await chamar(handlerCom(db), DONO, {
    action: 'assign', collection: 'leads', id: 'lead-1', responsavelId: 'uid-v1',
  });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.assignment.supervisorId, 'uid-sup');
  assert.equal(res.body.assignment.verified, true);
  const lead = db.store.get('leads/lead-1');
  assert.equal(lead.responsavelId, 'uid-v1');
  assert.equal(lead.vendedorId, 'uid-v1');
  assert.equal(lead.historicoAtribuicao.length, 50);
  assert.equal(lead.historicoAtribuicao.at(-1).via, 'manual');
  assert.equal(lead.historicoAtribuicao.at(-1).de, DONO);
  // responsavelId null remove o responsável (fila sem dono).
  const removido = await chamar(handlerCom(db), DONO, {
    action: 'assign', collection: 'leads', id: 'lead-1', responsavelId: null,
  });
  assert.equal(removido.statusCode, 200);
  assert.equal(db.store.get('leads/lead-1').responsavelId, '');
  assert.equal(db.store.get('leads/lead-1').supervisorId, '');
});

test('assign: lead legado transferido aparece p/ vendedor em dados; outro vendedor e pendente nao', async () => {
  const db = fakeDb({
    [`usuarios/${DONO}`]: perfil({ role: 'gerente' }),
    'usuarios/uid-teste': perfil({ nome: 'Leonardo teste', email: 'leonardo.moreira.hapvida@gmail.com' }),
    'usuarios/uid-outro': perfil(),
    'usuarios/uid-pend': perfil({ status: 'pendente' }),
    // Legado: sem organizationId, so userId do dono (transferencia real).
    'leads/lead-legado': { nome: 'Lead transferido', userId: DONO, responsavelId: DONO, vendedorId: DONO },
    'leads/lead-dono': { nome: 'Lead do dono', userId: DONO, organizationId: DONO, responsavelId: DONO },
  });
  const h = handlerCom(db);
  const res = await chamar(h, DONO, {
    action: 'assign', collection: 'leads', id: 'lead-legado', responsavelId: 'uid-teste',
  });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.assignment.organizationId, DONO);
  const lead = db.store.get('leads/lead-legado');
  assert.equal(lead.organizationId, DONO);
  assert.equal(lead.userId, DONO);
  assert.equal(lead.responsavelId, 'uid-teste');
  assert.equal(lead.vendedorId, 'uid-teste');
  assert.equal(lead.historicoAtribuicao.at(-1).para, 'uid-teste');
  // Vendedor destino ve so o transferido; outro vendedor nao ve nenhum.
  const dadosTeste = await chamar(h, 'uid-teste', { action: 'dados' });
  assert.equal(dadosTeste.statusCode, 200);
  assert.deepEqual(dadosTeste.body.dados.leads.map(l => l.id), ['lead-legado']);
  const dadosOutro = await chamar(h, 'uid-outro', { action: 'dados' });
  assert.deepEqual(dadosOutro.body.dados.leads, []);
  // Pendente nao recebe transferencia nem dados.
  const pPendente = await chamar(h, DONO, {
    action: 'assign', collection: 'leads', id: 'lead-dono', responsavelId: 'uid-pend',
  });
  assert.equal(pPendente.statusCode, 400);
  assert.equal(db.store.get('leads/lead-dono').responsavelId, DONO);
  assert.equal((await chamar(h, 'uid-pend', { action: 'dados' })).statusCode, 403);
  // Redistribuir p/ outro vendedor move a visibilidade sem duplicar.
  const redist = await chamar(h, DONO, {
    action: 'assign', collection: 'leads', id: 'lead-legado', responsavelId: 'uid-outro',
  });
  assert.equal(redist.statusCode, 200);
  assert.deepEqual((await chamar(h, 'uid-teste', { action: 'dados' })).body.dados.leads, []);
  assert.deepEqual(
    (await chamar(h, 'uid-outro', { action: 'dados' })).body.dados.leads.map(l => l.id),
    ['lead-legado'],
  );
});

test('assign: fronteiras do supervisor e documento de outra organização', async () => {
  const db = fakeDb({
    'usuarios/uid-sup': perfil({ role: 'supervisor' }),
    'usuarios/uid-v1': perfil({ supervisorId: 'uid-sup' }),
    'usuarios/uid-v2': perfil({ supervisorId: 'uid-sup' }),
    'usuarios/uid-v-fora': perfil({ supervisorId: 'uid-outro-sup' }),
    'leads/lead-meu': {
      organizationId: DONO, responsavelId: 'uid-v1', vendedorId: 'uid-v1', supervisorId: 'uid-sup',
    },
    'leads/lead-alheio': {
      organizationId: DONO, responsavelId: 'uid-v-fora', vendedorId: 'uid-v-fora', supervisorId: 'uid-outro-sup',
    },
    'clients/cliente-outra-org': {
      organizationId: 'outra-org', userId: 'outra-org', responsavelId: 'uid-v1',
    },
  });
  const h = handlerCom(db);
  const ok = await chamar(h, 'uid-sup', {
    action: 'assign', collection: 'leads', id: 'lead-meu', responsavelId: 'uid-v2',
  });
  assert.equal(ok.statusCode, 200);
  const leadAlheio = await chamar(h, 'uid-sup', {
    action: 'assign', collection: 'leads', id: 'lead-alheio', responsavelId: 'uid-v1',
  });
  assert.equal(leadAlheio.statusCode, 403);
  const destinoFora = await chamar(h, 'uid-sup', {
    action: 'assign', collection: 'leads', id: 'lead-meu', responsavelId: 'uid-v-fora',
  });
  assert.equal(destinoFora.statusCode, 403);
  const outraOrg = await chamar(h, 'uid-sup', {
    action: 'assign', collection: 'clients', id: 'cliente-outra-org', responsavelId: 'uid-v1',
  });
  assert.equal(outraOrg.statusCode, 403);
  assert.equal(outraOrg.body.error, 'documento_fora_da_organizacao');
  // Vendedor não atribui.
  assert.equal((await chamar(h, 'uid-v1', {
    action: 'assign', collection: 'leads', id: 'lead-meu', responsavelId: 'uid-v1',
  })).statusCode, 403);
});

// ---------- config + rodízio ----------
test('config-set: valida membros e preserva cursor', async () => {
  const db = fakeDb({
    [`usuarios/${DONO}`]: perfil({ role: 'gerente' }),
    'usuarios/uid-v1': perfil(),
    'usuarios/uid-pend': perfil({ status: 'pendente' }),
    [`equipe_config/${DONO}`]: {
      autoAssignEnabled: false, memberUids: [], cursor: 5, updatedAt: ISO, updatedBy: DONO,
    },
  });
  const h = handlerCom(db);
  const invalido = await chamar(h, DONO, {
    action: 'config-set', autoAssignEnabled: true, memberUids: ['uid-v1', 'uid-pend'],
  });
  assert.equal(invalido.statusCode, 400);
  assert.equal(invalido.body.error, 'membro_invalido');
  const gerenteNaLista = await chamar(h, DONO, {
    action: 'config-set', autoAssignEnabled: true, memberUids: [DONO],
  });
  assert.equal(gerenteNaLista.statusCode, 400);
  const ok = await chamar(h, DONO, {
    action: 'config-set', autoAssignEnabled: true, memberUids: ['uid-v1', 'uid-v1'],
  });
  assert.equal(ok.statusCode, 200);
  assert.deepEqual(ok.body.config.memberUids, ['uid-v1']);
  assert.equal(ok.body.config.cursor, 5);
});

test('rodízio site-lead: escolhe próximo ativo, persiste cursor; duplicate não redistribui', async () => {
  const db = fakeDb({
    'usuarios/uid-v1': perfil({ status: 'bloqueado' }),
    'usuarios/uid-sup': perfil({ role: 'supervisor' }),
    'usuarios/uid-v2': perfil({ supervisorId: 'uid-sup' }),
    [`equipe_config/${DONO}`]: {
      autoAssignEnabled: true, memberUids: ['uid-v1', 'uid-v2', 'uid-sup'],
      cursor: 0, updatedAt: ISO, updatedBy: DONO,
    },
  });
  const built = { id: 'site_abc', iso: ISO, doc: { responsavelId: DONO, vendedorId: DONO } };
  const escolhido = await aplicarRodizioSiteLead(db, built, { ownerUid: DONO, iso: ISO });
  assert.equal(escolhido, 'uid-v2'); // v1 bloqueado pulado
  assert.equal(built.doc.responsavelId, 'uid-v2');
  assert.equal(built.doc.supervisorId, 'uid-sup');
  assert.equal(built.doc.historicoAtribuicao[0].via, 'rodizio');
  assert.equal(db.store.get(`equipe_config/${DONO}`).cursor, 2);

  // Lead já existente: não consome cursor nem muda atribuição.
  db.store.set('leads/site_dup', { responsavelId: 'uid-sup' });
  const dup = { id: 'site_dup', iso: ISO, doc: { responsavelId: DONO, vendedorId: DONO } };
  assert.equal(await aplicarRodizioSiteLead(db, dup, { ownerUid: DONO, iso: ISO }), null);
  assert.equal(dup.doc.responsavelId, DONO);
  assert.equal(db.store.get(`equipe_config/${DONO}`).cursor, 2);

  // Rodízio desligado: lead fica com o dono.
  db.store.set(`equipe_config/${DONO}`, {
    autoAssignEnabled: false, memberUids: ['uid-v2'], cursor: 0, updatedAt: ISO, updatedBy: DONO,
  });
  const desligado = { id: 'site_novo', iso: ISO, doc: { responsavelId: DONO, vendedorId: DONO } };
  assert.equal(await aplicarRodizioSiteLead(db, desligado, { ownerUid: DONO, iso: ISO }), null);
  assert.equal(desligado.doc.responsavelId, DONO);
});

test('buildUpdateFields preserva atribuição/organização já gravadas', () => {
  const built = buildLeadDocument({
    nome: 'Maria Teste', whatsapp: '(11) 99999-0000', email: 'maria@teste.com',
    cpf: '529.982.247-25', cidade: 'Guarulhos/SP', consentimento_lgpd: 'sim',
    request_id: 'req-equipe-1',
  }, { ownerUid: DONO, now: AGORA });
  built.doc.responsavelId = 'uid-v2';
  built.doc.vendedorId = 'uid-v2';
  built.doc.supervisorId = 'uid-sup';
  built.doc.historicoAtribuicao = [{ de: DONO, para: 'uid-v2', em: ISO, por: 'site-lead', via: 'rodizio' }];
  const fields = buildUpdateFields(built.doc, built.iso);
  for (const campo of [
    'responsavelId', 'vendedorId', 'supervisorId', 'userId',
    'organizationId', 'createdBy', 'historicoAtribuicao',
  ]) {
    assert.equal(campo in fields, false, campo);
  }
  assert.equal(fields.nome.stringValue, 'Maria Teste');
});

test('convite sem validade: não expira, uso único, revogado é recusado', async () => {
  const db = fakeDb({
    [`usuarios/${DONO}`]: perfil({ role: 'gerente' }),
    'leads/lead-da-pessoa': {
      nome: 'Lead', organizationId: DONO, responsavelId: 'uid-vend',
      historicoAtribuicao: [{ de: DONO, para: 'uid-vend', em: ISO, por: DONO, via: 'manual' }],
    },
    'usuarios/uid-vend': perfil(),
    'usuarios/uid-ger2': perfil({ role: 'gerente', nome: 'Gerente 2' }),
  });
  const h = handlerCom(db);
  const criado = await chamar(h, DONO, {
    action: 'invite-create', role: 'vendedor', email: 'semvalidade@teste.com', expiresDays: null,
  });
  assert.equal(criado.statusCode, 200);
  assert.equal(criado.body.invite.expiresAt, '');
  assert.equal(criado.body.invite.semValidade, true);
  const token = decodeURIComponent(criado.body.linkPath.replace('/?convite=', ''));
  const docConvite = db.store.get(`equipe_convites/${criado.body.invite.id}`);
  assert.equal(docConvite.expiresAt, '');
  assert.equal(JSON.stringify(docConvite).includes(token), false); // só hash

  // Lista mostra pendente sem validade (não "expirado").
  const lista = await chamar(h, DONO, { action: 'list' });
  const naLista = lista.body.invites.find(i => i.id === criado.body.invite.id);
  assert.equal(naLista.status, 'pendente');
  assert.equal(naLista.semValidade, true);

  // Muito depois de qualquer prazo, continua aceitável (uso único).
  const { inviteError } = await import('../lib/equipe.js');
  assert.equal(inviteError(docConvite, {
    organizationId: DONO, email: 'semvalidade@teste.com',
    nowMs: Date.parse('2036-12-21T12:00:00.000Z'),
  }), null);
  const ativado = await chamar(h, 'uid-novo-sem-validade', {
    action: 'session', intent: 'convite', inviteToken: token,
  }, 'semvalidade@teste.com');
  assert.equal(ativado.statusCode, 200);
  assert.equal(ativado.body.access, 'ativo');
  const reuso = await chamar(h, 'uid-outro-sem-validade', {
    action: 'session', intent: 'convite', inviteToken: token,
  }, 'semvalidade@teste.com');
  assert.equal(reuso.body.error, 'convite_utilizado');

  // Outro convite sem validade, revogado antes do uso: recusado.
  const criado2 = await chamar(h, DONO, {
    action: 'invite-create', role: 'supervisor', expiresDays: 'indefinida',
  });
  assert.equal(criado2.statusCode, 200);
  const token2 = decodeURIComponent(criado2.body.linkPath.replace('/?convite=', ''));
  const revogado = await chamar(h, DONO, {
    action: 'invite-revoke', inviteId: criado2.body.invite.id,
  });
  assert.equal(revogado.statusCode, 200);
  assert.equal(revogado.body.invite.status, 'revogado');
  const usoRevogado = await chamar(h, 'uid-revogado', {
    action: 'session', intent: 'convite', inviteToken: token2,
  }, 'revogado@teste.com');
  assert.equal(usoRevogado.statusCode, 403);
  assert.equal(usoRevogado.body.error, 'convite_revogado');
  assert.equal(db.store.has('usuarios/uid-revogado'), false);

  // Validades inválidas continuam recusadas no backend.
  for (const expiresDays of [31, -1, 1.5, true, 'abc']) {
    const invalido = await chamar(h, DONO, {
      action: 'invite-create', role: 'vendedor', expiresDays,
    });
    assert.equal(invalido.body.error, 'invalid_expires_days', String(expiresDays));
  }

  // Revogar acesso não apaga leads/histórico; reativar volta a ativo.
  const leadAntes = structuredClone(db.store.get('leads/lead-da-pessoa'));
  const revogou = await chamar(h, DONO, { action: 'block', uid: 'uid-vend', blocked: true });
  assert.equal(revogou.body.profile.status, 'bloqueado');
  assert.deepEqual(db.store.get('leads/lead-da-pessoa'), leadAntes);
  const sessaoBloqueada = await chamar(h, 'uid-vend', { action: 'session', intent: 'login' });
  assert.equal(sessaoBloqueada.body.access, 'bloqueado');
  const reativou = await chamar(h, DONO, { action: 'block', uid: 'uid-vend', blocked: false });
  assert.equal(reativou.body.profile.status, 'ativo');
  assert.deepEqual(db.store.get('leads/lead-da-pessoa'), leadAntes);

  // Ninguém revoga a si mesmo; dono (Leonardo) protegido; gerente
  // continua existindo mesmo com outro gerente na equipe.
  const autoRevogacao = await chamar(h, 'uid-ger2', {
    action: 'block', uid: 'uid-ger2', blocked: true,
  });
  assert.equal(autoRevogacao.statusCode, 403);
  assert.equal(autoRevogacao.body.error, 'auto_revogacao');
  assert.equal(db.store.get('usuarios/uid-ger2').status, 'ativo');
  const dono = await chamar(h, 'uid-ger2', { action: 'block', uid: DONO, blocked: true });
  assert.equal(dono.body.error, 'owner_protegido');
});


// ---------- dados: isolamento entre bases (A nao ve base de B) ----------
function dbDados() {
  limparCacheConfigOrg(); // cache de config e do processo; cada fake e uma base
  return fakeDb({
    [`usuarios/${DONO}`]: perfil({ role: 'gerente', nome: 'Léo' }),
    'usuarios/uid-vend-a': perfil({ supervisorId: 'uid-sup' }),
    'usuarios/uid-vend-b': perfil({ supervisorId: 'uid-sup' }),
    'usuarios/uid-sup': perfil({ role: 'supervisor' }),
    'usuarios/uid-gerente': perfil({ role: 'gerente' }),
    'usuarios/uid-pend': perfil({ status: 'pendente' }),
    'usuarios/uid-bloq': perfil({ status: 'bloqueado' }),
    'usuarios/uid-outra-org': perfil({ organizationId: 'uid-outro-dono', role: 'gerente' }),
    'leads/lead-a': { nome: 'Lead A', userId: DONO, organizationId: DONO, responsavelId: 'uid-vend-a', vendedorId: 'uid-vend-a', supervisorId: 'uid-sup' },
    'leads/lead-b': { nome: 'Lead B', userId: DONO, organizationId: DONO, responsavelId: 'uid-vend-b', vendedorId: 'uid-vend-b', supervisorId: 'uid-sup' },
    'leads/lead-dono': { nome: 'Lead Dono', userId: DONO, organizationId: DONO, responsavelId: DONO },
    'leads/lead-outra-org': { nome: 'Lead Outra Org', userId: 'uid-outro-dono', organizationId: 'uid-outro-dono', responsavelId: 'uid-vend-a', supervisorId: 'uid-sup' },
    'clients/cliente-a': { nomeTitular: 'Cliente A', userId: DONO, organizationId: DONO, responsavelId: 'uid-vend-a' },
    'clients/cliente-b': { nomeTitular: 'Cliente B', userId: DONO, organizationId: DONO, responsavelId: 'uid-vend-b' },
    'tarefas/tarefa-a': { titulo: 'Tarefa A', userId: DONO, organizationId: DONO, responsavelId: 'uid-vend-a', supervisorId: 'uid-sup' },
    'tarefas/tarefa-pessoal-a': { titulo: 'Pessoal A', userId: 'uid-vend-a', organizationId: DONO, responsavelId: 'uid-vend-a' },
    'tarefas/tarefa-b': { titulo: 'Tarefa B', userId: DONO, organizationId: DONO, responsavelId: 'uid-vend-b', supervisorId: 'uid-sup' },
    'statuses/st1': { name: 'Novo', userId: DONO, organizationId: DONO },
    'pessoas/p1': { nome: 'Vend A', userId: DONO, organizationId: DONO },
    'filtrosSalvos/f-a': { nome: 'Filtro A', userId: 'uid-vend-a' },
    'filtrosSalvos/f-b': { nome: 'Filtro B', userId: 'uid-vend-b' },
  });
}

test('dados: vendedor só vê atribuídos a ele; nada da base do outro nem de outra org', async () => {
  const h = handlerCom(dbDados());
  const res = await chamar(h, 'uid-vend-a', { action: 'dados' });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body.dados.leads.map(l => l.id), ['lead-a']);
  assert.deepEqual(res.body.dados.clients.map(c => c.id), ['cliente-a']);
  assert.deepEqual(res.body.dados.tarefas.map(t => t.id).sort(), ['tarefa-a', 'tarefa-pessoal-a']);
  assert.deepEqual(res.body.dados.pessoas, []);
  assert.deepEqual(res.body.dados.filtrosSalvos.map(f => f.id), ['f-a']);
  assert.equal(res.body.dados.statuses.length, 1);
  const texto = JSON.stringify(res.body);
  assert.equal(texto.includes('Lead B'), false);
  assert.equal(texto.includes('Outra Org'), false);
});

test('dados: supervisor vê equipe dele; gerente não-dono e dono veem a org, nunca outra org', async () => {
  const h = handlerCom(dbDados());
  const sup = await chamar(h, 'uid-sup', { action: 'dados' });
  assert.deepEqual(sup.body.dados.leads.map(l => l.id).sort(), ['lead-a', 'lead-b']);
  assert.equal(sup.body.dados.pessoas.length, 1);
  for (const uid of ['uid-gerente', DONO]) {
    const res = await chamar(h, uid, { action: 'dados' });
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body.dados.leads.map(l => l.id).sort(), ['lead-a', 'lead-b', 'lead-dono']);
    assert.equal(JSON.stringify(res.body).includes('Outra Org'), false);
  }
});

test('dados: pendente, bloqueado, sem perfil e outra org recebem 403 sem dado nenhum', async () => {
  const h = handlerCom(dbDados());
  for (const uid of ['uid-pend', 'uid-bloq', 'uid-sem-perfil', 'uid-outra-org']) {
    const res = await chamar(h, uid, { action: 'dados' });
    assert.equal(res.statusCode, 403, uid);
    assert.equal(res.body.dados, undefined);
    assert.equal(JSON.stringify(res.body).includes('Lead'), false);
  }
  assert.equal((await chamar(h, null, { action: 'dados' })).statusCode, 401);
});


// ---------- cadastro publico por e-mail/senha (servidor) ----------
test('cadastro-email novo: cria Auth + perfil pendente isolado, sem dados', async () => {
  const db = fakeDb({
    [`usuarios/${DONO}`]: perfil({ role: 'gerente', email: 'dono@teste.com' }),
    'leads/lead-dono': { nome: 'Lead do dono', userId: DONO, organizationId: DONO, responsavelId: null },
  });
  let criado = null;
  const h = handlerCom(db, {
    createAuthUser: async dados => { criado = dados; return 'uid-novo'; },
  });
  const r = await chamar(h, null, {
    action: 'cadastro-email', nome: 'Pessoa Nova', email: 'Nova@Teste.com',
    senha: 'senha-forte-1', role: 'gerente', organizationId: 'outra',
  });
  assert.equal(r.statusCode, 200);
  assert.equal(r.body.access, 'pendente');
  assert.equal(criado.email, 'nova@teste.com');
  const p = db.store.get('usuarios/uid-novo');
  assert.equal(p.status, 'pendente');
  assert.equal(p.role, 'vendedor'); // papel do corpo ignorado
  assert.equal(p.organizationId, DONO);
  // Pendente nao le dado nenhum.
  const dados = await chamar(h, 'uid-novo', { action: 'dados' }, 'nova@teste.com');
  assert.equal(dados.statusCode, 403);
  assert.equal(JSON.stringify(dados.body).includes('Lead do dono'), false);
  // Sessao do pendente nao ativa.
  const sessao = await chamar(h, 'uid-novo', { action: 'session', intent: 'login' }, 'nova@teste.com');
  assert.equal(sessao.body.access, 'pendente');
});

test('cadastro-email duplicado: mesma resposta generica, sem vazar nem criar perfil', async () => {
  const db = fakeDb({ [`usuarios/${DONO}`]: perfil({ role: 'gerente' }) });
  const hNovo = handlerCom(db, { createAuthUser: async () => 'uid-a' });
  const rNovo = await chamar(hNovo, null, {
    action: 'cadastro-email', nome: 'Ana', email: 'a@teste.com', senha: 'senha-forte-1',
  });
  const hDup = handlerCom(db, {
    createAuthUser: async () => { const e = new Error('EMAIL_EXISTS'); e.code = 'EMAIL_EXISTS'; throw e; },
  });
  const rDup = await chamar(hDup, null, {
    action: 'cadastro-email', nome: 'Outra', email: 'dono@teste.com', senha: 'senha-forte-2',
  });
  assert.equal(rDup.statusCode, 200);
  assert.deepEqual(rDup.body, rNovo.body); // identica: nao vaza existencia
  assert.equal([...db.store.keys()].filter(k => k.startsWith('usuarios/')).length, 2);
});

test('cadastro-email invalido: 400 amigavel, nao cria conta', async () => {
  const db = fakeDb({});
  let chamou = false;
  const h = handlerCom(db, { createAuthUser: async () => { chamou = true; return 'x'; } });
  for (const body of [
    { action: 'cadastro-email', nome: '', email: 'a@teste.com', senha: 'senha-forte-1' },
    { action: 'cadastro-email', nome: 'Ana', email: 'invalido', senha: 'senha-forte-1' },
    { action: 'cadastro-email', nome: 'Ana', email: 'a@teste.com', senha: 'curta' },
  ]) {
    const r = await chamar(h, null, body);
    assert.equal(r.statusCode, 400);
    assert.match(r.body.message, /pelo menos 8 caracteres/);
  }
  assert.equal(chamou, false);
});

test('aprovacao do dono ativa o pendente, que so ve o atribuido a ele', async () => {
  const db = fakeDb({
    [`usuarios/${DONO}`]: perfil({ role: 'gerente', email: 'dono@teste.com' }),
    'leads/lead-dono': { nome: 'Lead do dono', userId: DONO, organizationId: DONO, responsavelId: null },
    'leads/lead-novo': { nome: 'Lead do novo', userId: DONO, organizationId: DONO, responsavelId: 'uid-novo' },
  });
  const h = handlerCom(db, { createAuthUser: async () => 'uid-novo' });
  await chamar(h, null, {
    action: 'cadastro-email', nome: 'Novo', email: 'novo@teste.com', senha: 'senha-forte-1',
  });
  const aprov = await chamar(h, DONO, { action: 'approve', uid: 'uid-novo', role: 'vendedor' }, 'dono@teste.com');
  assert.equal(aprov.statusCode, 200);
  assert.equal(db.store.get('usuarios/uid-novo').status, 'ativo');
  const dados = await chamar(h, 'uid-novo', { action: 'dados' }, 'novo@teste.com');
  assert.equal(dados.statusCode, 200);
  assert.deepEqual(dados.body.dados.leads.map(l => l.id), ['lead-novo']);
});

// ---------- salvar-cliente: proposta pelo servidor, escopo por papel ----------
test('salvar-cliente: vendedor ativo cria proposta dele e edita atribuida, sem reatribuir', async () => {
  const db = dbDados();
  const h = handlerCom(db);
  const nova = await chamar(h, 'uid-vend-a', {
    action: 'salvar-cliente',
    data: { nomeTitular: 'Nova', status: 'Em Análise', responsavelId: 'uid-vend-b', organizationId: 'outra', userId: 'outra', campoInventado: 'x' },
  });
  assert.equal(nova.statusCode, 200);
  const criada = db.store.get(`clients/${nova.body.id}`);
  assert.equal(criada.responsavelId, 'uid-vend-a'); // corpo nao manda
  assert.equal(criada.vendedorId, 'uid-vend-a');
  assert.equal(criada.supervisorId, 'uid-sup');
  assert.equal(criada.organizationId, DONO);
  assert.equal(criada.userId, DONO);
  assert.equal(criada.campoInventado, undefined);
  const edicao = await chamar(h, 'uid-vend-a', {
    action: 'salvar-cliente', id: 'cliente-a',
    data: { nomeTitular: 'Cliente A2', status: 'Implantado', responsavelId: 'uid-vend-b' },
  });
  assert.equal(edicao.statusCode, 200);
  assert.equal(db.store.get('clients/cliente-a').nomeTitular, 'Cliente A2');
  assert.equal(db.store.get('clients/cliente-a').responsavelId, 'uid-vend-a');
  // Pos-venda criado pelo servidor na implantacao.
  const tarefas = [...db.store.entries()].filter(([k, v]) => k.startsWith('tarefas/') && v.posVenda);
  assert.equal(tarefas.length, 3);
  // Anexos pelo servidor.
  const anx = await chamar(h, 'uid-vend-a', {
    action: 'salvar-cliente', id: 'cliente-a', anexosOnly: true,
    anexos: [{ nome: 'doc.pdf', url: 'https://x/doc.pdf' }],
  });
  assert.equal(anx.statusCode, 200);
  assert.equal(db.store.get('clients/cliente-a').anexos[0].nome, 'doc.pdf');
});

test('salvar-cliente: nao atribuida/outra org = mensagem especifica, nada gravado', async () => {
  const db = dbDados();
  db.store.set('clients/cliente-outra-org', { nomeTitular: 'X', userId: 'uid-outro-dono', organizationId: 'uid-outro-dono', responsavelId: 'uid-vend-a' });
  const h = handlerCom(db);
  for (const id of ['cliente-b', 'cliente-outra-org']) {
    const r = await chamar(h, 'uid-vend-a', {
      action: 'salvar-cliente', id, data: { nomeTitular: 'Invadido' },
    });
    assert.equal(r.statusCode, 403, id);
    assert.match(r.body.message, /não está atribuída a você/);
    assert.equal(JSON.stringify(r.body).includes('permission-denied'), false);
  }
  assert.equal(db.store.get('clients/cliente-b').nomeTitular, 'Cliente B');
  assert.equal(db.store.get('clients/cliente-outra-org').nomeTitular, 'X');
});

test('salvar-cliente: pendente/recusado/bloqueado/sem perfil/outra org nao salvam', async () => {
  const db = dbDados();
  db.store.set('usuarios/uid-rec', perfil({ status: 'recusado' }));
  const h = handlerCom(db);
  for (const uid of ['uid-pend', 'uid-rec', 'uid-bloq', 'uid-sem-perfil', 'uid-outra-org']) {
    const r = await chamar(h, uid, {
      action: 'salvar-cliente', data: { nomeTitular: 'Nao Pode' },
    });
    assert.equal(r.statusCode, 403, uid);
    assert.match(r.body.message, /ainda não foi liberado para salvar propostas/);
  }
  assert.equal([...db.store.values()].some(v => v.nomeTitular === 'Nao Pode'), false);
  assert.equal((await chamar(h, null, { action: 'salvar-cliente', data: { nomeTitular: 'X' } })).statusCode, 401);
});

test('salvar-cliente: supervisor equipe dele, gerente e dono organizacao', async () => {
  const db = dbDados();
  const h = handlerCom(db);
  const sup = await chamar(h, 'uid-sup', {
    action: 'salvar-cliente', id: 'cliente-b', data: { nomeTitular: 'Cliente B2' },
  });
  assert.equal(sup.statusCode, 200);
  assert.equal(db.store.get('clients/cliente-b').responsavelId, 'uid-vend-b');
  const supNova = await chamar(h, 'uid-sup', {
    action: 'salvar-cliente', data: { nomeTitular: 'Do Sup', responsavelId: 'uid-vend-a' },
  });
  assert.equal(supNova.statusCode, 200);
  assert.equal(db.store.get(`clients/${supNova.body.id}`).supervisorId, 'uid-sup');
  for (const uid of ['uid-gerente', DONO]) {
    const r = await chamar(h, uid, {
      action: 'salvar-cliente', id: 'cliente-a', data: { nomeTitular: `Editado ${uid}` },
    });
    assert.equal(r.statusCode, 200, uid);
  }
  const invalida = await chamar(h, DONO, { action: 'salvar-cliente', data: { status: 'x' } });
  assert.equal(invalida.statusCode, 400);
});

// ---------- permissoes de abas: Analises p/ todo membro ativo ----------
test('metas-analises: vendedor/supervisor/gerente/dono leem e salvam as proprias; pendente 403', async () => {
  const db = dbDados();
  const h = handlerCom(db);
  for (const uid of ['uid-vend-a', 'uid-sup', 'uid-gerente', DONO]) {
    const salvo = await chamar(h, uid, {
      action: 'metas-analises', modo: 'salvar',
      metas: { metaValor: 10000, metaVendas: 5, comissaoPct: 10 },
    });
    assert.equal(salvo.statusCode, 200, uid);
    assert.deepEqual(salvo.body.metas, { metaValor: 10000, metaVendas: 5, comissaoPct: 10 });
    assert.equal(db.store.get(`configuracoes/${uid}_metas`).userId, uid);
    const lido = await chamar(h, uid, { action: 'metas-analises', modo: 'ler' });
    assert.equal(lido.body.metas.metaValor, 10000);
  }
  // Metas de um nao vazam para outro.
  await chamar(h, 'uid-vend-a', {
    action: 'metas-analises', modo: 'salvar', metas: { metaValor: 777, metaVendas: 1, comissaoPct: 1 },
  });
  const deB = await chamar(h, 'uid-vend-b', { action: 'metas-analises', modo: 'ler' });
  assert.equal(deB.body.metas.metaValor, 0);
  for (const uid of ['uid-pend', 'uid-bloq', 'uid-sem-perfil', 'uid-outra-org']) {
    const res = await chamar(h, uid, { action: 'metas-analises', modo: 'ler' });
    assert.equal(res.statusCode, 403, uid);
    assert.equal(res.body.metas, undefined);
  }
});


// ---------- registro: escrita escopada (botões nao-dono) ----------
function baseRegistro() {
  return fakeDb({
    [`usuarios/${DONO}`]: perfil({ role: 'gerente', email: 'dono@teste.com' }),
    'usuarios/uid-vend-a': perfil({ supervisorId: 'uid-sup' }),
    'usuarios/uid-vend-b': perfil({}),
    'usuarios/uid-sup': perfil({ role: 'supervisor' }),
    'usuarios/uid-pend': perfil({ status: 'pendente' }),
    'leads/lead-a': { nome: 'Lead A', status: 'Em Atendimento', userId: DONO, organizationId: DONO, responsavelId: 'uid-vend-a', vendedorId: 'uid-vend-a', supervisorId: 'uid-sup' },
    'leads/lead-b': { nome: 'Lead B', status: 'Em Atendimento', userId: DONO, organizationId: DONO, responsavelId: 'uid-vend-b', vendedorId: 'uid-vend-b', supervisorId: null },
  });
}

test('registro: vendedor move/edita lead dele, nao o de outro; novo nasce dele', async () => {
  const db = baseRegistro(); const h = handlerCom(db);
  const ok = await chamar(h, 'uid-vend-a', { action: 'registro', colecao: 'leads', op: 'update', id: 'lead-a', data: { status: 'Em Negociação', responsavelId: 'uid-vend-b', userId: 'uid-vend-b' } });
  assert.equal(ok.statusCode, 200);
  assert.equal(db.store.get('leads/lead-a').status, 'Em Negociação');
  assert.equal(db.store.get('leads/lead-a').responsavelId, 'uid-vend-a'); // nao reatribui
  assert.equal(db.store.get('leads/lead-a').userId, DONO);
  const fora = await chamar(h, 'uid-vend-a', { action: 'registro', colecao: 'leads', op: 'update', id: 'lead-b', data: { status: 'Convertido' } });
  assert.equal(fora.statusCode, 403);
  assert.equal(db.store.get('leads/lead-b').status, 'Em Atendimento');
  const novo = await chamar(h, 'uid-vend-a', { action: 'registro', colecao: 'leads', op: 'add', data: { nome: 'Novo', responsavelId: 'uid-vend-b' } });
  assert.equal(novo.statusCode, 200);
  assert.equal(db.store.get(`leads/${novo.body.id}`).responsavelId, 'uid-vend-a');
  assert.equal(db.store.get(`leads/${novo.body.id}`).supervisorId, 'uid-sup');
  const pend = await chamar(h, 'uid-pend', { action: 'registro', colecao: 'leads', op: 'add', data: { nome: 'X' } });
  assert.equal(pend.statusCode, 403);
});

test('registro: config so gerente (org forcada), tarefa e filtro proprios, perfil sem papel', async () => {
  const db = baseRegistro(); const h = handlerCom(db);
  assert.equal((await chamar(h, 'uid-vend-a', { action: 'registro', colecao: 'statuses', op: 'add', data: { name: 'X' } })).statusCode, 403);
  const cfg = await chamar(h, DONO, { action: 'registro', colecao: 'statuses', op: 'add', data: { name: 'Novo', userId: 'outro' } });
  assert.equal(db.store.get(`statuses/${cfg.body.id}`).userId, DONO);
  const tarefa = await chamar(h, 'uid-vend-a', { action: 'registro', colecao: 'tarefas', op: 'add', data: { titulo: 'Ligar', leadId: 'lead-a' } });
  assert.equal(db.store.get(`tarefas/${tarefa.body.id}`).responsavelId, 'uid-vend-a');
  const filtro = await chamar(h, 'uid-vend-a', { action: 'registro', colecao: 'filtrosSalvos', op: 'add', data: { nome: 'Meu', userId: 'uid-vend-b' } });
  assert.equal(db.store.get(`filtrosSalvos/${filtro.body.id}`).userId, 'uid-vend-a');
  await chamar(h, 'uid-vend-a', { action: 'registro', colecao: 'usuarios', op: 'set', id: 'uid-vend-a', merge: true, data: { nome: 'Vend A', role: 'gerente', status: 'ativo', organizationId: 'outra' } });
  assert.equal(db.store.get('usuarios/uid-vend-a').nome, 'Vend A');
  assert.equal(db.store.get('usuarios/uid-vend-a').role, 'vendedor');
  assert.equal((await chamar(h, 'uid-vend-a', { action: 'registro', colecao: 'usuarios', op: 'set', id: 'uid-vend-b', data: { nome: 'Hack' } })).statusCode, 403);
  assert.equal((await chamar(h, 'uid-vend-a', { action: 'registro', colecao: 'equipe_convites', op: 'add', data: {} })).statusCode, 400);
});

test('registro lixeira: mover atomico, gerente ve org, restaurar preserva responsavel', async () => {
  const db = baseRegistro(); const h = handlerCom(db);
  assert.equal((await chamar(h, 'uid-vend-a', { action: 'registro', op: 'lixeira-mover', colecao: 'leads', id: 'lead-b' })).statusCode, 403);
  const mov = await chamar(h, 'uid-vend-a', { action: 'registro', op: 'lixeira-mover', colecao: 'leads', id: 'lead-a' });
  assert.equal(mov.statusCode, 200);
  assert.equal(db.store.has('leads/lead-a'), false);
  assert.equal(db.store.get('lixeira/lead-lead-a').payload.responsavelId, 'uid-vend-a');
  const listaDono = await chamar(h, DONO, { action: 'registro', op: 'lixeira-list' });
  assert.equal(listaDono.body.rows.length, 1);
  const listaOutro = await chamar(h, 'uid-vend-b', { action: 'registro', op: 'lixeira-list' });
  assert.equal(listaOutro.body.rows.length, 0);
  assert.equal((await chamar(h, 'uid-vend-b', { action: 'registro', op: 'lixeira-restaurar', id: 'lead-lead-a' })).statusCode, 403);
  const rest = await chamar(h, DONO, { action: 'registro', op: 'lixeira-restaurar', id: 'lead-lead-a' });
  assert.equal(rest.statusCode, 200);
  assert.equal(db.store.get('leads/lead-a').responsavelId, 'uid-vend-a');
  assert.equal(db.store.get('leads/lead-a').userId, DONO);
  assert.equal(db.store.has('lixeira/lead-lead-a'), false);
});
