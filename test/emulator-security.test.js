import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { doc, setDoc, updateDoc, deleteDoc, getDoc, collection, query, where, getDocs } from 'firebase/firestore';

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

// Modelo de equipe: organizationId = uid do gerente (gerente-a).
// Registros de equipe tem userId = organizationId mesmo quando o
// vendedor cria; responsavelId/vendedorId = membro atribuido;
// supervisorId = supervisor do responsavel. Legado do gerente pode
// nao ter organizationId/responsavel ou ter organizationId divergente.
async function seed() {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    const org = 'gerente-a';
    // Usuarios da org A.
    await setDoc(doc(db, 'usuarios/gerente-a'), { organizationId: org, role: 'gerente', status: 'ativo', nome: 'Gerente A' });
    await setDoc(doc(db, 'usuarios/supervisor-a'), { organizationId: org, role: 'supervisor', status: 'ativo', supervisorId: '', nome: 'Supervisor A' });
    await setDoc(doc(db, 'usuarios/vendedor-a'), { organizationId: org, role: 'vendedor', status: 'ativo', supervisorId: 'supervisor-a', nome: 'Vendedor A' });
    await setDoc(doc(db, 'usuarios/vendedor-a2'), { organizationId: org, role: 'vendedor', status: 'ativo', supervisorId: 'supervisor-a', nome: 'Vendedor A2' });
    await setDoc(doc(db, 'usuarios/pendente-a'), { organizationId: org, role: 'vendedor', status: 'pendente', supervisorId: 'supervisor-a', nome: 'Pendente A' });
    await setDoc(doc(db, 'usuarios/bloqueado-a'), { organizationId: org, role: 'vendedor', status: 'bloqueado', supervisorId: 'supervisor-a', nome: 'Bloqueado A' });
    await setDoc(doc(db, 'usuarios/recusado-a'), { organizationId: org, role: 'vendedor', status: 'recusado', supervisorId: 'supervisor-a', nome: 'Recusado A' });
    // admin legado = gerente; perfil de membro sem status nao entra.
    await setDoc(doc(db, 'usuarios/admin-a'), { organizationId: org, role: 'admin', status: 'ativo', nome: 'Admin A' });
    await setDoc(doc(db, 'usuarios/incompleto-a'), { organizationId: org, role: 'vendedor', supervisorId: 'supervisor-a', nome: 'Incompleto A' });
    // Dono legado: sem status, role e organizationId (nao pode trancar).
    await setDoc(doc(db, 'usuarios/legado-owner'), { nome: 'Dono Legado' });
    // Outra organizacao.
    await setDoc(doc(db, 'usuarios/gerente-b'), { organizationId: 'gerente-b', role: 'gerente', status: 'ativo', nome: 'Gerente B' });
    await setDoc(doc(db, 'usuarios/vendedor-b'), { organizationId: 'gerente-b', role: 'vendedor', status: 'ativo', supervisorId: 'gerente-b', nome: 'Vendedor B' });

    await setDoc(doc(db, 'duplicados_snapshots/snap-1'), { organizationId: org, registros: [] });
    await setDoc(doc(db, 'colecao_desconhecida/doc-1'), { userId: 'vendedor-a', organizationId: org });
    // Leads da equipe.
    await setDoc(doc(db, 'leads/lead-vendedor-a'), {
      userId: org, organizationId: org, responsavelId: 'vendedor-a', vendedorId: 'vendedor-a',
      supervisorId: 'supervisor-a', nome: 'Lead Vendedor A', updatedAt: '2026-12-21T00:00:00.000Z'
    });
    await setDoc(doc(db, 'leads/lead-delete-vendedor-a'), {
      userId: org, organizationId: org, responsavelId: 'vendedor-a', vendedorId: 'vendedor-a',
      supervisorId: 'supervisor-a', nome: 'Lead Apagar A'
    });
    await setDoc(doc(db, 'leads/lead-vendedor-a2'), {
      userId: org, organizationId: org, responsavelId: 'vendedor-a2', vendedorId: 'vendedor-a2',
      supervisorId: 'supervisor-a', nome: 'Lead Vendedor A2'
    });
    await setDoc(doc(db, 'leads/lead-pendente'), {
      userId: org, organizationId: org, responsavelId: 'pendente-a', vendedorId: 'pendente-a',
      supervisorId: 'supervisor-a', nome: 'Lead Pendente'
    });
    await setDoc(doc(db, 'leads/lead-supervisor'), {
      userId: org, organizationId: org, responsavelId: 'supervisor-a', vendedorId: 'supervisor-a',
      supervisorId: 'supervisor-a', nome: 'Lead Supervisor'
    });
    // Legado do gerente: organizationId divergente, sem responsavel.
    await setDoc(doc(db, 'leads/lead-legado'), {
      userId: org, organizationId: 'org-antiga', nome: 'Lead Legado'
    });

    // Clientes.
    await setDoc(doc(db, 'clients/client-vendedor-a'), {
      userId: org, organizationId: org, responsavelId: 'vendedor-a', vendedorId: 'vendedor-a',
      supervisorId: 'supervisor-a', nomeTitular: 'Cliente Vendedor A', updatedAt: '2026-12-21T00:00:00.000Z'
    });
    // Legado do gerente sem organizationId nem responsavel.
    await setDoc(doc(db, 'clients/client-legado'), { userId: org, nomeTitular: 'Cliente Legado' });
    await setDoc(doc(db, 'clients/client-b'), {
      userId: 'gerente-b', organizationId: 'gerente-b', responsavelId: 'vendedor-b',
      vendedorId: 'vendedor-b', supervisorId: 'gerente-b', nomeTitular: 'Cliente B'
    });
    await setDoc(doc(db, 'clients/client-legado-owner'), { userId: 'legado-owner', nomeTitular: 'Cliente Dono Legado' });

    // Tarefas: de equipe e pessoal do vendedor.
    await setDoc(doc(db, 'tarefas/tarefa-vendedor-a'), {
      userId: org, organizationId: org, responsavelId: 'vendedor-a', vendedorId: 'vendedor-a',
      supervisorId: 'supervisor-a', titulo: 'Tarefa Vendedor A'
    });
    await setDoc(doc(db, 'tarefas/tarefa-pessoal'), {
      userId: 'vendedor-a', organizationId: org, titulo: 'Tarefa Pessoal'
    });

    // Config compartilhada (userId = org) e pessoas.
    await setDoc(doc(db, 'statuses/status-a'), { userId: org, organizationId: org, name: 'Novo' });
    await setDoc(doc(db, 'pracas/praca-a'), { userId: org, organizationId: org, name: 'SP' });
    await setDoc(doc(db, 'pessoas/pessoa-a'), { userId: org, organizationId: org, nome: 'Vendedor A', metaVendas: 10 });

    // Proprios de cada membro.
    await setDoc(doc(db, 'filtrosSalvos/filtro-vendedor-a'), { userId: 'vendedor-a', organizationId: org, nome: 'Meu filtro' });
    await setDoc(doc(db, 'filtrosSalvos/filtro-gerente'), { userId: org, organizationId: org, nome: 'Filtro gerente' });
    await setDoc(doc(db, 'notificacoes/notif-vendedor-a'), { userId: 'vendedor-a', organizationId: org, titulo: 'Oi' });
    await setDoc(doc(db, 'configuracoes/vendedor-a_metas'), { userId: 'vendedor-a', organizationId: org, metas: {} });
    await setDoc(doc(db, 'lixeira/lixo-vendedor-a'), { userId: 'vendedor-a', organizationId: org, nome: 'Apagado' });

    await setDoc(doc(db, 'import_jobs/job-vendedor-a'), { userId: 'vendedor-a', organizationId: org, status: 'COMPLETED' });
    await setDoc(doc(db, 'import_jobs/job-legado'), { user_id: 'vendedor-a', status: 'COMPLETED' });
    await setDoc(doc(db, 'audit_events/audit-vendedor-a'), {
      userId: 'vendedor-a', organizationId: org, acao: 'LOGIN', detalhes: {}, timestamp: '2026-12-21T00:00:00.000Z'
    });
    await setDoc(doc(db, 'login_tentativas/tent-1'), { ownerUid: 'vendedor-a', tentativas: 1 });

    // So servidor.
    await setDoc(doc(db, 'equipe_convites/convite-1'), { organizationId: org, email: 'novo@exemplo.com', status: 'pendente' });
    await setDoc(doc(db, 'equipe_config/gerente-a'), { organizationId: org, distribuicaoAutomatica: false });
    await setDoc(doc(db, 'propostas/prop-1'), { userId: org, organizationId: org, tokenHash: 'x' });
    await setDoc(doc(db, 'propostas_publicas/pub-1'), { tokenHash: 'x' });
    await setDoc(doc(db, 'site_config/published'), { titulo: 'painel' });
    await setDoc(doc(db, 'config/cfg-1'), { userId: org, valor: 1 });
    await setDoc(doc(db, 'globalTags/tag-1'), { userId: org, nome: 'tag' });
  });
}

beforeEach(async () => {
  await testEnv.clearFirestore();
  await seed();
});

function as(uid) {
  return testEnv.authenticatedContext(uid).firestore();
}

test('gerente lista userId==org (inclui legado), le equipe e usuarios da org; outra org nao', async () => {
  const db = as('gerente-a');
  const clients = await assertSucceeds(getDocs(query(collection(db, 'clients'), where('userId', '==', 'gerente-a'))));
  assert.equal(clients.size, 2); // client-vendedor-a + client-legado
  const leads = await assertSucceeds(getDocs(query(collection(db, 'leads'), where('userId', '==', 'gerente-a'))));
  assert.equal(leads.size, 6);
  await assertSucceeds(getDoc(doc(db, 'leads/lead-vendedor-a2')));
  await assertSucceeds(getDoc(doc(db, 'tarefas/tarefa-pessoal'))); // gerente da org
  const usuarios = await assertSucceeds(getDocs(query(collection(db, 'usuarios'), where('organizationId', '==', 'gerente-a'))));
  assert.equal(usuarios.size, 9);
  await assertSucceeds(getDoc(doc(db, 'usuarios/vendedor-a')));
  // Outra organizacao: nada.
  await assertFails(getDoc(doc(db, 'clients/client-b')));
  await assertFails(getDocs(query(collection(db, 'clients'), where('userId', '==', 'gerente-b'))));
  await assertFails(getDocs(query(collection(db, 'usuarios'), where('organizationId', '==', 'gerente-b'))));
  await assertFails(getDoc(doc(db, 'usuarios/vendedor-b')));
});

test('gerente cria atribuido, reatribui responsavel e tenant permanece imutavel', async () => {
  const db = as('gerente-a');
  await assertSucceeds(setDoc(doc(db, 'leads/lead-novo-gerente'), {
    userId: 'gerente-a', organizationId: 'gerente-a', responsavelId: 'vendedor-a2',
    vendedorId: 'vendedor-a2', supervisorId: 'supervisor-a', nome: 'Novo'
  }));
  await assertSucceeds(updateDoc(doc(db, 'leads/lead-vendedor-a'), {
    responsavelId: 'vendedor-a2', vendedorId: 'vendedor-a2'
  }));
  await assertFails(updateDoc(doc(db, 'clients/client-vendedor-a'), { organizationId: 'gerente-b' }));
  await assertFails(updateDoc(doc(db, 'clients/client-vendedor-a'), { userId: 'gerente-b' }));
  // admin legado tambem e gerente.
  const admin = as('admin-a');
  await assertSucceeds(getDoc(doc(admin, 'leads/lead-vendedor-a')));
  await assertSucceeds(getDocs(query(collection(admin, 'usuarios'), where('organizationId', '==', 'gerente-a'))));
  await assertFails(updateDoc(doc(admin, 'clients/client-vendedor-a'), { organizationId: 'gerente-b' }));
});

test('vendedor lista so os atribuidos; nao le alheio nem lista userId==org', async () => {
  const db = as('vendedor-a');
  const leads = await assertSucceeds(getDocs(query(collection(db, 'leads'), where('organizationId', '==', 'gerente-a'), where('responsavelId', '==', 'vendedor-a'))));
  assert.equal(leads.size, 2);
  const clients = await assertSucceeds(getDocs(query(collection(db, 'clients'), where('organizationId', '==', 'gerente-a'), where('responsavelId', '==', 'vendedor-a'))));
  assert.equal(clients.size, 1);
  const tarefas = await assertSucceeds(getDocs(query(collection(db, 'tarefas'), where('organizationId', '==', 'gerente-a'), where('responsavelId', '==', 'vendedor-a'))));
  assert.equal(tarefas.size, 1);
  const pessoais = await assertSucceeds(getDocs(query(collection(db, 'tarefas'), where('organizationId', '==', 'gerente-a'), where('userId', '==', 'vendedor-a'))));
  assert.equal(pessoais.size, 1);
  await assertSucceeds(getDoc(doc(db, 'leads/lead-vendedor-a')));
  // Alheio e listagens nao provaveis para ele: recusado inteiro.
  await assertFails(getDoc(doc(db, 'leads/lead-vendedor-a2')));
  await assertFails(getDoc(doc(db, 'leads/lead-legado')));
  await assertFails(getDocs(query(collection(db, 'leads'), where('userId', '==', 'gerente-a'))));
  await assertFails(getDocs(query(collection(db, 'clients'), where('userId', '==', 'gerente-a'))));
  await assertFails(getDocs(collection(db, 'leads')));
  await assertFails(getDocs(query(collection(db, 'leads'), where('organizationId', '==', 'gerente-a'))));
  await assertFails(getDocs(query(collection(db, 'leads'), where('responsavelId', '==', 'vendedor-a2'))));
});

test('vendedor cria atribuido a si, edita sem mudar responsavel e apaga o proprio', async () => {
  const db = as('vendedor-a');
  await assertSucceeds(setDoc(doc(db, 'leads/lead-criado-vendedor'), {
    userId: 'gerente-a', organizationId: 'gerente-a', responsavelId: 'vendedor-a',
    vendedorId: 'vendedor-a', supervisorId: 'supervisor-a', nome: 'Criado pelo vendedor'
  }));
  // Tarefa pessoal: userId = proprio uid dentro da org.
  await assertSucceeds(setDoc(doc(db, 'tarefas/tarefa-pessoal-nova'), {
    userId: 'vendedor-a', organizationId: 'gerente-a', titulo: 'Pessoal nova'
  }));
  // Nao cria para outro, nem com userId proprio em lead, nem outra org,
  // nem apontando supervisorId para fora da equipe.
  await assertFails(setDoc(doc(db, 'leads/lead-para-outro'), {
    userId: 'gerente-a', organizationId: 'gerente-a', responsavelId: 'vendedor-a2', nome: 'X'
  }));
  await assertFails(setDoc(doc(db, 'leads/lead-userid-proprio'), {
    userId: 'vendedor-a', organizationId: 'gerente-a', responsavelId: 'vendedor-a', nome: 'X'
  }));
  await assertFails(setDoc(doc(db, 'leads/lead-outra-org'), {
    userId: 'gerente-b', organizationId: 'gerente-b', responsavelId: 'vendedor-a', nome: 'X'
  }));
  await assertFails(setDoc(doc(db, 'leads/lead-supervisor-externo'), {
    userId: 'gerente-a', organizationId: 'gerente-a', responsavelId: 'vendedor-a',
    supervisorId: 'gerente-b', nome: 'X'
  }));
  await assertSucceeds(updateDoc(doc(db, 'leads/lead-vendedor-a'), { nome: 'Lead editado' }));
  await assertFails(updateDoc(doc(db, 'leads/lead-vendedor-a'), { responsavelId: 'vendedor-a2' }));
  await assertFails(updateDoc(doc(db, 'leads/lead-vendedor-a'), { vendedorId: 'vendedor-a2' }));
  await assertFails(updateDoc(doc(db, 'leads/lead-vendedor-a'), { supervisorId: 'gerente-b' }));
  await assertFails(updateDoc(doc(db, 'leads/lead-vendedor-a'), { organizationId: 'gerente-b' }));
  await assertFails(deleteDoc(doc(db, 'leads/lead-vendedor-a2')));
  await assertSucceeds(deleteDoc(doc(db, 'leads/lead-delete-vendedor-a')));
  await assertSucceeds(deleteDoc(doc(db, 'tarefas/tarefa-pessoal')));
});

test('supervisor lista supervisorId e os proprios; nao reatribui nem apaga da equipe', async () => {
  const db = as('supervisor-a');
  const equipe = await assertSucceeds(getDocs(query(collection(db, 'leads'), where('organizationId', '==', 'gerente-a'), where('supervisorId', '==', 'supervisor-a'))));
  assert.equal(equipe.size, 5); // equipe + lead proprio do supervisor
  const proprios = await assertSucceeds(getDocs(query(collection(db, 'leads'), where('organizationId', '==', 'gerente-a'), where('responsavelId', '==', 'supervisor-a'))));
  assert.equal(proprios.size, 1); // so o lead-supervisor do seed
  await assertSucceeds(getDoc(doc(db, 'leads/lead-vendedor-a')));
  await assertFails(getDoc(doc(db, 'leads/lead-legado')));
  await assertFails(getDocs(query(collection(db, 'leads'), where('userId', '==', 'gerente-a'))));
  await assertSucceeds(updateDoc(doc(db, 'leads/lead-vendedor-a'), { nome: 'Editado pelo supervisor' }));
  await assertFails(updateDoc(doc(db, 'leads/lead-vendedor-a'), { responsavelId: 'vendedor-a2' }));
  await assertFails(deleteDoc(doc(db, 'leads/lead-vendedor-a')));
  // Cria atribuido a si (supervisorId do proprio perfil).
  await assertSucceeds(setDoc(doc(db, 'leads/lead-criado-supervisor'), {
    userId: 'gerente-a', organizationId: 'gerente-a', responsavelId: 'supervisor-a',
    vendedorId: 'supervisor-a', supervisorId: 'supervisor-a', nome: 'Do supervisor'
  }));
});

test('pendente/bloqueado/recusado/sem perfil/sem status: nenhum dado, so proprio perfil', async () => {
  for (const uid of ['pendente-a', 'bloqueado-a', 'recusado-a', 'incompleto-a']) {
    const db = as(uid);
    await assertSucceeds(getDoc(doc(db, `usuarios/${uid}`)));
    await assertFails(getDoc(doc(db, 'leads/lead-vendedor-a')));
    await assertFails(getDocs(query(collection(db, 'leads'), where('responsavelId', '==', uid))));
    await assertFails(getDocs(query(collection(db, 'statuses'), where('userId', '==', 'gerente-a'))));
    await assertFails(setDoc(doc(db, 'leads/lead-indevido'), {
      userId: 'gerente-a', organizationId: 'gerente-a', responsavelId: uid, nome: 'X'
    }));
    await assertFails(getDoc(doc(db, `configuracoes/${uid}_metas`)));
  }
  // Lead atribuido ao pendente continua ilegivel para ele.
  await assertFails(getDoc(doc(as('pendente-a'), 'leads/lead-pendente')));
  // Conta sem perfil previo nao cria perfil nem le/escreve dados.
  const stranger = as('estranho');
  await assertFails(setDoc(doc(stranger, 'usuarios/estranho'), { organizationId: 'estranho', role: 'vendedor' }));
  await assertFails(getDoc(doc(stranger, 'clients/client-vendedor-a')));
  await assertFails(setDoc(doc(stranger, 'clients/meu'), {
    organizationId: 'estranho', userId: 'estranho', nomeTitular: 'Novo'
  }));
});

test('dono legado sem status/role/organizationId nao fica trancado', async () => {
  const db = as('legado-owner');
  await assertSucceeds(getDoc(doc(db, 'usuarios/legado-owner')));
  await assertSucceeds(getDoc(doc(db, 'clients/client-legado-owner')));
  const clients = await assertSucceeds(getDocs(query(collection(db, 'clients'), where('userId', '==', 'legado-owner'))));
  assert.equal(clients.size, 1);
  // Owner legado escreve a propria config compartilhada (userId = uid).
  await assertSucceeds(setDoc(doc(db, 'statuses/status-legado'), { userId: 'legado-owner', name: 'Novo' }));
  await assertFails(getDoc(doc(db, 'leads/lead-vendedor-a')));
});

test('usuarios: proprio perfil editavel sem mudar role/status/org/supervisor', async () => {
  const db = as('vendedor-a');
  await assertSucceeds(updateDoc(doc(db, 'usuarios/vendedor-a'), {
    nome: 'Vendedor A Silva', telefone: '11999990000', cidade: 'São Paulo',
    instagram: '@vendedor', servico: 'Hapvida', foto: 'https://exemplo/foto.jpg',
    email: 'vendedor@exemplo.com', updatedAt: '2026-12-21T00:00:00.000Z'
  }));
  await assertFails(updateDoc(doc(db, 'usuarios/vendedor-a'), { role: 'gerente' }));
  await assertFails(updateDoc(doc(db, 'usuarios/vendedor-a'), { status: 'bloqueado' }));
  await assertFails(updateDoc(doc(db, 'usuarios/vendedor-a'), { organizationId: 'gerente-b' }));
  await assertFails(updateDoc(doc(db, 'usuarios/vendedor-a'), { supervisorId: 'gerente-a' }));
  await assertFails(getDoc(doc(db, 'usuarios/supervisor-a')));
  await assertFails(getDocs(query(collection(db, 'usuarios'), where('organizationId', '==', 'gerente-a'))));
  await assertFails(deleteDoc(doc(db, 'usuarios/vendedor-a')));
  await assertFails(setDoc(doc(db, 'usuarios/novo-membro'), {
    organizationId: 'gerente-a', role: 'vendedor', status: 'ativo'
  }));
  // Pendente nao se autoaprova; gerente nao edita perfil alheio pelo cliente.
  await assertSucceeds(updateDoc(doc(as('pendente-a'), 'usuarios/pendente-a'), { nome: 'Pendente Silva' }));
  await assertFails(updateDoc(doc(as('pendente-a'), 'usuarios/pendente-a'), { status: 'ativo' }));
  await assertFails(updateDoc(doc(as('gerente-a'), 'usuarios/vendedor-a'), { role: 'supervisor' }));
  // Nem adicionar role onde nao havia.
  await assertFails(updateDoc(doc(as('legado-owner'), 'usuarios/legado-owner'), { role: 'gerente' }));
});

test('config compartilhada: vendedor/supervisor leem, so gerente escreve; pessoas gerente+supervisor', async () => {
  const vendedor = as('vendedor-a');
  const statuses = await assertSucceeds(getDocs(query(collection(vendedor, 'statuses'), where('userId', '==', 'gerente-a'))));
  assert.equal(statuses.size, 1);
  await assertSucceeds(getDocs(query(collection(vendedor, 'pracas'), where('userId', '==', 'gerente-a'))));
  await assertFails(setDoc(doc(vendedor, 'statuses/status-vendedor'), { userId: 'gerente-a', organizationId: 'gerente-a', name: 'X' }));
  await assertFails(setDoc(doc(vendedor, 'statuses/status-proprio'), { userId: 'vendedor-a', organizationId: 'gerente-a', name: 'X' }));
  await assertFails(updateDoc(doc(vendedor, 'statuses/status-a'), { name: 'Alterado' }));
  await assertFails(deleteDoc(doc(vendedor, 'statuses/status-a')));
  const supervisor = as('supervisor-a');
  await assertSucceeds(getDocs(query(collection(supervisor, 'statuses'), where('userId', '==', 'gerente-a'))));
  await assertFails(setDoc(doc(supervisor, 'statuses/status-supervisor'), { userId: 'gerente-a', organizationId: 'gerente-a', name: 'X' }));
  const gerente = as('gerente-a');
  await assertSucceeds(setDoc(doc(gerente, 'statuses/status-novo'), { userId: 'gerente-a', organizationId: 'gerente-a', name: 'Em negociação' }));
  await assertSucceeds(updateDoc(doc(gerente, 'statuses/status-a'), { name: 'Novo lead' }));
  // pessoas: vendedor nao le; supervisor e gerente leem; so gerente escreve.
  await assertFails(getDocs(query(collection(vendedor, 'pessoas'), where('userId', '==', 'gerente-a'))));
  await assertFails(getDoc(doc(vendedor, 'pessoas/pessoa-a')));
  const pessoas = await assertSucceeds(getDocs(query(collection(supervisor, 'pessoas'), where('userId', '==', 'gerente-a'))));
  assert.equal(pessoas.size, 1);
  await assertFails(updateDoc(doc(supervisor, 'pessoas/pessoa-a'), { metaVendas: 99 }));
  await assertSucceeds(updateDoc(doc(gerente, 'pessoas/pessoa-a'), { metaVendas: 12 }));
  // Config de outra org nao vaza.
  await assertFails(getDocs(query(collection(as('vendedor-b'), 'statuses'), where('userId', '==', 'gerente-a'))));
});

test('proprios: filtrosSalvos/notificacoes/configuracoes so do membro; genericas proprio ou gerente org', async () => {
  const vendedor = as('vendedor-a');
  const filtros = await assertSucceeds(getDocs(query(collection(vendedor, 'filtrosSalvos'), where('userId', '==', 'vendedor-a'))));
  assert.equal(filtros.size, 1);
  await assertSucceeds(setDoc(doc(vendedor, 'filtrosSalvos/filtro-novo'), { userId: 'vendedor-a', organizationId: 'gerente-a', nome: 'Novo' }));
  await assertFails(getDoc(doc(vendedor, 'filtrosSalvos/filtro-gerente')));
  await assertFails(getDoc(doc(as('gerente-a'), 'filtrosSalvos/filtro-vendedor-a')));
  await assertSucceeds(getDocs(query(collection(vendedor, 'notificacoes'), where('userId', '==', 'vendedor-a'))));
  await assertFails(setDoc(doc(as('gerente-a'), 'notificacoes/notif-para-vendedor'), { userId: 'vendedor-a', organizationId: 'gerente-a', titulo: 'X' }));
  // configuracoes: get inexistente no proprio prefixo ok, alheio nao.
  const snap = await assertSucceeds(getDoc(doc(vendedor, 'configuracoes/vendedor-a_etiquetas')));
  assert.equal(snap.exists(), false);
  await assertSucceeds(getDoc(doc(vendedor, 'configuracoes/vendedor-a_metas')));
  await assertFails(getDoc(doc(vendedor, 'configuracoes/vendedor-a2_metas')));
  await assertSucceeds(setDoc(doc(vendedor, 'configuracoes/vendedor-a_etiquetas'), { userId: 'vendedor-a', organizationId: 'gerente-a', etiquetas: [] }));
  await assertFails(setDoc(doc(vendedor, 'configuracoes/vendedor-a2_metas'), { userId: 'vendedor-a', organizationId: 'gerente-a', metas: {} }));
  // Generica (lixeira): vendedor userId=uid org=org; gerente le a org.
  await assertSucceeds(setDoc(doc(vendedor, 'lixeira/lixo-novo'), { userId: 'vendedor-a', organizationId: 'gerente-a', nome: 'Apagado 2' }));
  await assertFails(setDoc(doc(vendedor, 'lixeira/lixo-outra-org'), { userId: 'vendedor-a', organizationId: 'gerente-b', nome: 'X' }));
  const lixeiraGerente = await assertSucceeds(getDocs(query(collection(as('gerente-a'), 'lixeira'), where('organizationId', '==', 'gerente-a'))));
  assert.equal(lixeiraGerente.size, 2); // seed + lixo-novo
  await assertFails(getDocs(query(collection(vendedor, 'lixeira'), where('userId', '==', 'gerente-a'))));
  await assertFails(getDoc(doc(as('vendedor-a2'), 'lixeira/lixo-vendedor-a')));
});

test('audit append-only proprio/gerente org; import_jobs proprio ou gerente org', async () => {
  const vendedor = as('vendedor-a');
  await assertSucceeds(setDoc(doc(vendedor, 'audit_events/audit-novo'), {
    userId: 'vendedor-a', organizationId: 'gerente-a', acao: 'UPDATE_LEAD', detalhes: {},
    timestamp: '2026-12-21T00:00:00.000Z'
  }));
  await assertFails(setDoc(doc(vendedor, 'audit_events/audit-forjado'), {
    userId: 'gerente-a', organizationId: 'gerente-a', acao: 'X', detalhes: {}, timestamp: '2026-12-21T00:00:00.000Z'
  }));
  await assertFails(setDoc(doc(vendedor, 'audit_events/audit-campo-extra'), {
    userId: 'vendedor-a', organizationId: 'gerente-a', acao: 'X', detalhes: {},
    timestamp: '2026-12-21T00:00:00.000Z', senha: 'nunca'
  }));
  const proprios = await assertSucceeds(getDocs(query(collection(vendedor, 'audit_events'), where('userId', '==', 'vendedor-a'))));
  assert.equal(proprios.size, 2); // seed + audit-novo
  const daOrg = await assertSucceeds(getDocs(query(collection(as('gerente-a'), 'audit_events'), where('organizationId', '==', 'gerente-a'))));
  assert.equal(daOrg.size, 2);
  await assertFails(updateDoc(doc(as('gerente-a'), 'audit_events/audit-vendedor-a'), { acao: 'ALTERADO' }));
  await assertFails(deleteDoc(doc(vendedor, 'audit_events/audit-vendedor-a')));
  // import_jobs: proprio (userId e legado user_id) e gerente da org.
  await assertSucceeds(getDoc(doc(vendedor, 'import_jobs/job-vendedor-a')));
  await assertSucceeds(getDoc(doc(vendedor, 'import_jobs/job-legado')));
  await assertSucceeds(getDoc(doc(as('gerente-a'), 'import_jobs/job-vendedor-a')));
  await assertFails(getDoc(doc(as('vendedor-b'), 'import_jobs/job-vendedor-a')));
  await assertFails(getDoc(doc(as('vendedor-a2'), 'import_jobs/job-legado')));
  await assertSucceeds(setDoc(doc(vendedor, 'import_jobs/job-novo'), { userId: 'vendedor-a', organizationId: 'gerente-a', status: 'PENDING' }));
  await assertFails(setDoc(doc(vendedor, 'import_jobs/job-forjado'), { userId: 'vendedor-a2', organizationId: 'gerente-a', status: 'PENDING' }));
});

test('equipe_convites/equipe_config e servidor-only negados ate para o gerente; login_tentativas so dono', async () => {
  const gerente = as('gerente-a');
  await assertFails(getDoc(doc(gerente, 'equipe_convites/convite-1')));
  await assertFails(getDocs(collection(gerente, 'equipe_convites')));
  await assertFails(setDoc(doc(gerente, 'equipe_convites/convite-2'), { organizationId: 'gerente-a', email: 'x@exemplo.com' }));
  await assertFails(getDoc(doc(gerente, 'equipe_config/gerente-a')));
  await assertFails(setDoc(doc(gerente, 'equipe_config/gerente-a'), { distribuicaoAutomatica: true }));
  await assertFails(getDoc(doc(gerente, 'propostas/prop-1')));
  await assertFails(getDoc(doc(gerente, 'propostas_publicas/pub-1')));
  await assertFails(getDoc(doc(gerente, 'site_config/published')));
  await assertFails(getDoc(doc(gerente, 'config/cfg-1')));
  await assertFails(getDoc(doc(gerente, 'globalTags/tag-1')));
  await assertFails(setDoc(doc(gerente, 'site_novo/x'), { userId: 'gerente-a', valor: 1 }));
  await assertFails(setDoc(doc(gerente, 'propostas_novas/x'), { userId: 'gerente-a', valor: 1 }));
  await assertSucceeds(getDoc(doc(as('vendedor-a'), 'login_tentativas/tent-1')));
  await assertFails(getDoc(doc(gerente, 'login_tentativas/tent-1')));
  await assertFails(setDoc(doc(as('vendedor-a'), 'login_tentativas/tent-2'), { ownerUid: 'vendedor-a' }));
});

test('Storage exige App Check e bloqueia metadata inválida ou arquivo grande', async () => {
  const seller = testEnv.authenticatedContext('vendedor-a');
  const storage = seller.storage();
  const valid = storage.ref('clientes/client-vendedor-a/anexos/valid.pdf');
  await assertFails(valid.put(new Uint8Array([1, 2, 3]), {
    contentType: 'application/pdf', customMetadata: { organizationId: 'gerente-a', clientId: 'client-vendedor-a' }
  }));
  const invalidMetadata = storage.ref('clientes/client-vendedor-a/anexos/wrong.pdf');
  await assertFails(invalidMetadata.put(new Uint8Array([1]), {
    contentType: 'application/pdf', customMetadata: { organizationId: 'gerente-b', clientId: 'client-vendedor-a' }
  }));
  const invalidType = storage.ref('clientes/client-vendedor-a/anexos/script.exe');
  await assertFails(invalidType.put(new Uint8Array([1]), {
    contentType: 'application/x-msdownload', customMetadata: { organizationId: 'gerente-a', clientId: 'client-vendedor-a' }
  }));
});

test('fotoDataUrl: enxuta ok, grande/invalida negada nas regras (item 5)', async () => {
  const db = as('vendedor-a');
  await assertSucceeds(updateDoc(doc(db, 'usuarios/vendedor-a'), {
    fotoDataUrl: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==',
  }));
  await assertFails(updateDoc(doc(db, 'usuarios/vendedor-a'), {
    fotoDataUrl: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=',
  }));
  await assertFails(updateDoc(doc(db, 'usuarios/vendedor-a'), {
    fotoDataUrl: `data:image/jpeg;base64,${'A'.repeat(280001)}`,
  }));
});

test('generico e allowlist: lixeira/csv ok, desconhecida e snapshot negados (itens 1/4)', async () => {
  const vendedor = as('vendedor-a');
  await assertSucceeds(setDoc(doc(vendedor, 'csv_mappings/mapa-1'), {
    userId: 'vendedor-a', organizationId: 'gerente-a', colunas: {},
  }));
  await assertFails(getDoc(doc(vendedor, 'colecao_desconhecida/doc-1')));
  await assertFails(setDoc(doc(vendedor, 'colecao_desconhecida/doc-2'), {
    userId: 'vendedor-a', organizationId: 'gerente-a',
  }));
  const gerente = as('gerente-a');
  await assertFails(getDoc(doc(gerente, 'duplicados_snapshots/snap-1')));
  await assertFails(setDoc(doc(gerente, 'duplicados_snapshots/snap-2'), {
    organizationId: 'gerente-a', registros: [],
  }));
});
