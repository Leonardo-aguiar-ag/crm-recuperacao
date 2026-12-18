// Cargas do Firestore (17/12/2026): listagem dono-only precisa ser
// provavel pela consulta. Regra dependendo de organizationId negava a
// consulta inteira (where userId nao prova o outro campo) e as 12 cargas
// do dashboard falhavam com permission-denied mesmo com App Check ok.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const read = p => readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const index = read('index.html');
const rules = read('firebase/firestore.rules');
const modules = readdirSync(new URL('../modules', import.meta.url))
  .filter(f => f.endsWith('.js'))
  .map(f => read('modules/' + f))
  .join('\n');
const client = index + '\n' + modules;

test('canRead depende so de userId + perfil previo (consulta where userId prova)', () => {
  const belongs = rules.match(/function belongsToUser\(data\) \{[^}]*\}/)[0];
  assert.match(belongs, /data\.userId == uid\(\)/);
  assert.doesNotMatch(belongs, /organizationId/);
  assert.match(rules, /function canRead\(data\) \{\s*return hasProfile\(uid\(\)\) && belongsToUser\(data\);/);
});

test('nenhuma listagem do cliente filtra por organizationId', () => {
  assert.doesNotMatch(client, /\.where\('organizationId'/);
  // Toda listagem filtra o dono; user_id so aparece no historico legado
  // de import_jobs, sempre ao lado da consulta por userId.
  const wheres = [...client.matchAll(/\.where\('([^']+)'/g)].map(m => m[1]);
  assert.ok(wheres.length >= 15);
  assert.ok(wheres.every(f => f === 'userId' || f === 'user_id'), wheres.join(','));
  assert.equal(wheres.filter(f => f === 'user_id').length, 1);
  assert.match(index, /collection\('import_jobs'\)\.where\('userId','==',currentUser\.uid\)/);
});

test('queryClientesOrganizacional filtra userId tambem para admin/gerente', () => {
  const fn = index.match(/function queryClientesOrganizacional[\s\S]*?\n\}/)[0];
  assert.match(fn, /where\('userId','==',currentUser\.uid\)/);
  assert.doesNotMatch(fn, /userRole|organizationId/);
});

test('RBAC nao lista usuarios nem muda role pelo cliente (dono-only)', () => {
  const fn = index.match(/async function carregarUsuariosRBAC\(\)\{[\s\S]*?\n\}/)[0];
  assert.match(fn, /collection\('usuarios'\)\.doc\(currentUser\.uid\)\.get\(\)/);
  assert.doesNotMatch(fn, /\.where\(/);
  assert.doesNotMatch(index, /collection\('usuarios'\)\.doc\(uid\)\.update\(\{role\}\)/);
});

test('import_jobs novo grava userId; legado user_id legivel so pelo dono', () => {
  assert.match(index, /user_id:currentUser\.uid,userId:currentUser\.uid,organizationId:_organizationId\(\)/);
  const match = rules.match(/match \/import_jobs\/\{id\} \{[\s\S]*?\n    \}/)[0];
  assert.match(match, /resource\.data\.user_id == uid\(\)/);
  assert.match(match, /hasProfile\(uid\(\)\)/);
});

test('configuracoes: get inexistente do proprio prefixo nao e permission-denied', () => {
  const match = rules.match(/match \/configuracoes\/\{id\} \{[\s\S]*?\n    \}/)[0];
  assert.match(match, /allow get: if canRead\(resource\.data\)/);
  assert.match(match, /id\.matches\(uid\(\) \+ '_\.\*'\)/);
  assert.match(match, /allow list: if canRead\(resource\.data\);/);
});

test('colecoes so do servidor negadas ao cliente (sem abrir dados)', () => {
  for (const col of ['propostas', 'propostas_publicas', 'propostas_migracao',
    'site_config', 'site_meta', 'site_events_raw', 'site_events_daily',
    'site_config_history', 'config', 'globalTags']) {
    const match = rules.match(new RegExp(`match /${col}/\\{id\\} \\{[\\s\\S]*?\\n    \\}`));
    assert.ok(match, col);
    assert.match(match[0], /allow read, write: if false;/, col);
  }
  // Cliente nao le essas colecoes direto: so via /api owner-only.
  assert.doesNotMatch(client, /collection\('(site_|propostas|config'|globalTags|login_tentativas)/);
});

test('cadastro fechado e sem segundo fator nas regras', () => {
  const usuarios = rules.match(/match \/usuarios\/\{userId\} \{[\s\S]*?\n    \}/)[0];
  assert.match(usuarios, /allow create: if false;/);
  assert.match(usuarios, /allow read: if signedIn\(\) && uid\(\) == userId;/);
  assert.doesNotMatch(rules, /verifiedApp\(\)/); // App Check = monitoramento (Brave)
});

test('restauracao pelo painel so escreve colecoes do dono (allowlist)', () => {
  assert.match(index, /COLECOES_RESTAURAVEIS=\['clients','leads','tarefas'/);
  assert.match(index, /'csv_mappings'\]/);
  assert.match(index, /delete dados\.role;delete dados\.organizationId;/);
  // Backup manual cobre a mesma lista do backup do servidor.
  assert.match(index, /'lixeira','csv_mappings'\];const cache=/);
});

test('backup do servidor: colecoes do dono + painel, restore com dry-run', () => {
  const backup = read('lib/backup-crm.js');
  assert.match(backup, /where: \{ field: 'userId', op: 'EQUAL', value: ownerUid \}/);
  assert.match(backup, /async function restoreBackupData\(backup, \{ db, ownerUid, dryRun = false \}/);
  assert.match(backup, /if \(!dryRun\)/);
  assert.match(backup, /const \{ id, role, organizationId, \.\.\.data \} = backup\.dados\.usuario;/);
});

test('retry de cargas renova ID token e nao duplica contagem de falhas', () => {
  assert.match(index, /await currentUser\.getIdToken\(true\)/);
  assert.match(index, /retryPorNome/);
  assert.doesNotMatch(index, /concat\(retry\.filter\(Boolean\)\)/);
  assert.doesNotMatch(rules, /sign_in_second_factor|hasSecondFactor/);
});

test('fallback pelo servidor e dono-only com ID token, sem segredo', () => {
  assert.match(index, /\/api\/backup-crm\?action=export/);
  assert.match(index, /Authorization:'Bearer '\+token/);
  assert.match(index, /metaUid===currentUser\.uid/);
  assert.doesNotMatch(index, /CRM_BACKUP_SECRET|PAINEL_SYNC_SECRET/);
});
