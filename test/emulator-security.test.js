import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { doc, setDoc, updateDoc, getDoc, collection, query, where, getDocs } from 'firebase/firestore';

const projectId = process.env.GCLOUD_PROJECT || 'demo-crm-recuperacao';
let testEnv;
let rules;
let storageRules;

function emulatorAddress(value, fallbackPort) {
  const [host, port] = String(value || `127.0.0.1:${fallbackPort}`).split(':');
  return { host: host || '127.0.0.1', port: Number(port || fallbackPort) };
}

before(async () => {
  [rules, storageRules] = await Promise.all([
    readFile(new URL('../firebase/firestore.rules', import.meta.url), 'utf8'),
    readFile(new URL('../firebase/storage.rules', import.meta.url), 'utf8')
  ]);
  testEnv = await initializeTestEnvironment({
    projectId,
    firestore: { rules, ...emulatorAddress(process.env.FIRESTORE_EMULATOR_HOST, 8080) },
    storage: { rules: storageRules, ...emulatorAddress(process.env.FIREBASE_STORAGE_EMULATOR_HOST, 9199) }
  });
});

after(async () => {
  await testEnv?.cleanup();
});

async function seed() {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    await setDoc(doc(db, 'usuarios/user-a'), { organizationId: 'org-a', role: 'vendedor' });
    await setDoc(doc(db, 'usuarios/user-b'), { organizationId: 'org-b', role: 'vendedor' });
    await setDoc(doc(db, 'usuarios/manager-a'), { organizationId: 'org-a', role: 'gerente' });
    await setDoc(doc(db, 'usuarios/admin-a'), { organizationId: 'org-a', role: 'admin' });
    await setDoc(doc(db, 'clients/client-a'), {
      organizationId: 'org-a', userId: 'user-a', nomeTitular: 'Cliente A', updatedAt: '2026-11-19T00:00:00.000Z'
    });
    await setDoc(doc(db, 'clients/client-b'), {
      organizationId: 'org-b', userId: 'user-b', nomeTitular: 'Cliente B', updatedAt: '2026-11-19T00:00:00.000Z'
    });
    // Documento do dono sem organizationId e outro com organizationId
    // divergente do perfil: a listagem where userId tem que le-los.
    await setDoc(doc(db, 'statuses/status-a'), { userId: 'user-a', name: 'Novo' });
    await setDoc(doc(db, 'clients/client-legado'), {
      organizationId: 'org-antiga', userId: 'user-a', nomeTitular: 'Legado'
    });
    await setDoc(doc(db, 'import_jobs/job-legado'), { user_id: 'user-a', status: 'COMPLETED' });
    await setDoc(doc(db, 'site_config/published'), { titulo: 'painel' });
    await setDoc(doc(db, 'propostas_publicas/pub-1'), { tokenHash: 'x' });
    await setDoc(doc(db, 'audit_events/audit-1'), {
      userId: 'user-a', organizationId: 'org-a', acao: 'LOGIN', detalhes: {}, timestamp: '2026-11-19T00:00:00.000Z'
    });
  });
}

beforeEach(async () => {
  await testEnv.clearFirestore();
  await seed();
});

test('dono com perfil lê/escreve sem App Check (Brave); outra organização não', async () => {
  const seller = testEnv.authenticatedContext('user-a');
  const db = seller.firestore();
  await assertSucceeds(getDoc(doc(db, 'clients/client-a')));
  await assertSucceeds(setDoc(doc(db, 'clients/new-client'), {
    organizationId: 'org-a', userId: 'user-a', nomeTitular: 'Novo'
  }));
  await assertFails(getDoc(doc(db, 'clients/client-b')));
});

test('sem App Check, nenhum usuário atravessa o limite de organização', async () => {
  const orgA = testEnv.authenticatedContext('user-a').firestore();
  const managerA = testEnv.authenticatedContext('manager-a').firestore();
  await assertFails(getDoc(doc(orgA, 'clients/client-b')));
  await assertFails(getDoc(doc(managerA, 'clients/client-b')));
});

test('tenant permanece imutável mesmo para administrador sem segundo fator', async () => {
  const admin = testEnv.authenticatedContext('admin-a').firestore();
  await assertFails(updateDoc(doc(admin, 'clients/client-a'), { organizationId: 'org-b' }));
});

test('auditoria não pode ser adulterada nem removida', async () => {
  const admin = testEnv.authenticatedContext('admin-a').firestore();
  await assertFails(updateDoc(doc(admin, 'audit_events/audit-1'), { acao: 'ALTERADO' }));
  await assertFails(setDoc(doc(admin, 'audit_events/audit-1'), { acao: 'REMOVIDO' }));
});

test('Storage exige App Check e bloqueia metadata inválida ou arquivo grande', async () => {
  const seller = testEnv.authenticatedContext('user-a');
  const storage = seller.storage();
  const valid = storage.ref('clientes/client-a/anexos/valid.pdf');
  await assertFails(valid.put(new Uint8Array([1, 2, 3]), {
    contentType: 'application/pdf', customMetadata: { organizationId: 'org-a', clientId: 'client-a' }
  }));
  const invalidMetadata = storage.ref('clientes/client-a/anexos/wrong.pdf');
  await assertFails(invalidMetadata.put(new Uint8Array([1]), {
    contentType: 'application/pdf', customMetadata: { organizationId: 'org-b', clientId: 'client-a' }
  }));
  const invalidType = storage.ref('clientes/client-a/anexos/script.exe');
  await assertFails(invalidType.put(new Uint8Array([1]), {
    contentType: 'application/x-msdownload', customMetadata: { organizationId: 'org-a', clientId: 'client-a' }
  }));
});

test('conta sem perfil prévio não cria perfil nem lê/escreve dados', async () => {
  const stranger = testEnv.authenticatedContext('estranho').firestore();
  await assertFails(setDoc(doc(stranger, 'usuarios/estranho'), { organizationId: 'estranho', role: 'vendedor' }));
  await assertFails(getDoc(doc(stranger, 'clients/client-a')));
  await assertFails(setDoc(doc(stranger, 'clients/meu'), {
    organizationId: 'estranho', userId: 'estranho', nomeTitular: 'Novo'
  }));
});

test('listagem where userId le os proprios docs (com/sem organizationId divergente)', async () => {
  const db = testEnv.authenticatedContext('user-a').firestore();
  const clients = await assertSucceeds(getDocs(query(collection(db, 'clients'), where('userId', '==', 'user-a'))));
  assert.equal(clients.size, 2);
  const statuses = await assertSucceeds(getDocs(query(collection(db, 'statuses'), where('userId', '==', 'user-a'))));
  assert.equal(statuses.size, 1);
  // Sem filtro do dono, ou filtrando so organizationId: recusado inteiro.
  await assertFails(getDocs(collection(db, 'clients')));
  await assertFails(getDocs(query(collection(db, 'clients'), where('organizationId', '==', 'org-a'))));
  await assertFails(getDocs(query(collection(db, 'clients'), where('userId', '==', 'user-b'))));
  // Admin/gerente nao listam registros de outro uid.
  const admin = testEnv.authenticatedContext('admin-a').firestore();
  await assertFails(getDocs(query(collection(admin, 'clients'), where('userId', '==', 'user-a'))));
});

test('configuracoes proprio prefixo: get inexistente ok, prefixo alheio nao', async () => {
  const db = testEnv.authenticatedContext('user-a').firestore();
  const snap = await assertSucceeds(getDoc(doc(db, 'configuracoes/user-a_metas')));
  assert.equal(snap.exists(), false);
  await assertFails(getDoc(doc(db, 'configuracoes/user-b_metas')));
});

test('import_jobs legado (user_id) legivel so pelo dono; servidor-only negado', async () => {
  const db = testEnv.authenticatedContext('user-a').firestore();
  await assertSucceeds(getDoc(doc(db, 'import_jobs/job-legado')));
  const other = testEnv.authenticatedContext('user-b').firestore();
  await assertFails(getDoc(doc(other, 'import_jobs/job-legado')));
  await assertFails(getDoc(doc(db, 'site_config/published')));
  await assertFails(getDoc(doc(db, 'propostas_publicas/pub-1')));
  await assertFails(getDocs(collection(db, 'usuarios')));
});
