// Backup automático do CRM (somente dono) para o Vercel Blob privado.
// Formato compatível com o backup manual do painel ({meta, dados}), mais a
// seção `painel` com site_config/site_meta (configurações e limiares).
// Nenhuma função aqui loga ou retorna dado pessoal: só contagens/tamanhos.
import crypto from 'node:crypto';
import { diaFortaleza } from './meta-alerts-whatsapp.js';

// Coleções do dono (mesma lista do backup manual + csv_mappings).
const OWNER_COLLECTIONS = [
  'clients', 'leads', 'tarefas', 'pessoas', 'statuses', 'leadStatuses',
  'pracas', 'administradoras', 'acomodacoes', 'coparticipacoes',
  'modalidades', 'fontesVenda', 'filtrosSalvos', 'configuracoes',
  'lixeira', 'csv_mappings',
];
// Documentos do painel/site (sem userId; só servidor lê/escreve).
const PANEL_DOCS = [
  'site_config/published', 'site_config/draft',
  'site_meta/events', 'site_meta/meta_alerts',
];
const STATUS_DOC = 'site_meta/backup_status';
const RETENTION = { daily: 14, weekly: 4 };

const backupPrefix = ownerUid => `backups/${ownerUid}/auto/`;
const dailyPath = (ownerUid, dia) => `${backupPrefix(ownerUid)}diario-${dia}.json`;
const weeklyPath = (ownerUid, dia) => `${backupPrefix(ownerUid)}semanal-${dia}.json`;

// Segunda-feira (dia civil de Fortaleza) também gera a cópia semanal.
function isWeeklyDay(date = new Date()) {
  const dia = diaFortaleza(date);
  return new Date(`${dia}T12:00:00Z`).getUTCDay() === 1;
}

async function listOwnerCollection(db, collection, ownerUid, pageSize = 1000) {
  const rows = [];
  for (let offset = 0; ; offset += pageSize) {
    const page = await db.query(collection, {
      where: { field: 'userId', op: 'EQUAL', value: ownerUid },
      limit: pageSize, offset,
    });
    rows.push(...page);
    if (page.length < pageSize) return rows;
  }
}

// Integridade verificavel (item 10): serializacao canonica (chaves
// ordenadas, listas de documentos ordenadas por id) + SHA-256 geral e
// por colecao. Restauracao isolada confere contagens e hash sem tocar
// producao; hash nao expoe conteudo pessoal.
function canonico(valor) {
  if (Array.isArray(valor)) return valor.map(canonico);
  if (valor && typeof valor === 'object') {
    return Object.fromEntries(Object.keys(valor).sort()
      .map(k => [k, canonico(valor[k])]));
  }
  return valor;
}
const sha256 = texto => crypto.createHash('sha256').update(texto).digest('hex');
function integridadeBackup(backup) {
  const dados = (backup && backup.dados) || {};
  const porColecao = {};
  for (const colecao of Object.keys(dados).sort()) {
    const itens = dados[colecao];
    const normalizado = Array.isArray(itens)
      ? [...itens].sort((a, b) => String(a?.id || '').localeCompare(String(b?.id || '')))
      : itens;
    porColecao[colecao] = {
      count: Array.isArray(itens) ? itens.length : (itens ? 1 : 0),
      hash: sha256(JSON.stringify(canonico(normalizado))),
    };
  }
  const dadosNormalizados = {};
  for (const colecao of Object.keys(dados).sort()) {
    const itens = dados[colecao];
    dadosNormalizados[colecao] = Array.isArray(itens)
      ? [...itens].sort((a, b) => String(a?.id || '').localeCompare(String(b?.id || '')))
      : itens;
  }
  return {
    algoritmo: 'sha256',
    hash: sha256(JSON.stringify(canonico(
      { dados: dadosNormalizados, painel: backup?.painel || {} }))),
    porColecao,
  };
}

// Coleta tudo e monta o objeto de backup + contagens (sem expor conteúdo).
async function collectBackup(db, ownerUid, { now = new Date() } = {}) {
  const dados = {};
  const counts = {};
  for (const collection of OWNER_COLLECTIONS) {
    const rows = await listOwnerCollection(db, collection, ownerUid);
    dados[collection] = rows.map(r => ({ id: r.id, ...r.data }));
    counts[collection] = rows.length;
  }
  const usuario = await db.getDoc(`usuarios/${ownerUid}`).catch(() => null);
  if (usuario) { dados.usuario = { id: ownerUid, ...usuario }; counts.usuario = 1; }

  const painel = {};
  for (const path of PANEL_DOCS) {
    const doc = await db.getDoc(path).catch(() => null);
    if (doc) painel[path] = doc;
  }
  const history = await db.query('site_config_history', {
    orderBy: { field: 'version', direction: 'DESCENDING' }, limit: 100,
  }).catch(() => []);
  painel.site_config_history = history.map(r => ({ id: r.id, ...r.data }));
  counts.painel = Object.keys(painel).length;

  const backup = {
    meta: {
      uid: ownerUid, exportadoEm: now.toISOString(),
      app: 'CRM Recupera AI', versao: 2, origem: 'backup-automatico-servidor',
    },
    dados, painel,
  };
  backup.meta.integridade = integridadeBackup(backup);
  return { backup, counts };
}

// Retenção: últimos 14 diários + 4 semanais dentro de backups/{uid}/auto/.
// Nunca toca backups manuais (fora de auto/). blobs: [{pathname}].
function retentionPlan(blobs, ownerUid) {
  const prefix = backupPrefix(ownerUid);
  const doAuto = (blobs || []).filter(b => b.pathname?.startsWith(prefix));
  const diarios = doAuto.filter(b => /\/diario-\d{4}-\d{2}-\d{2}\.json$/.test(b.pathname))
    .sort((a, b) => b.pathname.localeCompare(a.pathname));
  const semanais = doAuto.filter(b => /\/semanal-\d{4}-\d{2}-\d{2}\.json$/.test(b.pathname))
    .sort((a, b) => b.pathname.localeCompare(a.pathname));
  const manter = new Set([
    ...diarios.slice(0, RETENTION.daily),
    ...semanais.slice(0, RETENTION.weekly),
  ].map(b => b.pathname));
  return {
    keep: [...manter],
    remove: doAuto.map(b => b.pathname).filter(p => !manter.has(p)),
  };
}

// Executa o backup: coleta -> Blob privado -> retenção -> status.
// blob: { put(pathname, body, opts), list({prefix}), del(pathnames) }
// injetável para teste; produção usa @vercel/blob.
async function runBackup({ db, blob, ownerUid, now = new Date() }) {
  const startedAt = now.toISOString();
  try {
    const { backup, counts } = await collectBackup(db, ownerUid, { now });
    const body = JSON.stringify(backup);
    const sizeBytes = Buffer.byteLength(body);
    const dia = diaFortaleza(now);
    const paths = [dailyPath(ownerUid, dia)];
    if (isWeeklyDay(now)) paths.push(weeklyPath(ownerUid, dia));
    for (const pathname of paths) {
      await blob.put(pathname, body, {
        access: 'private', contentType: 'application/json',
        addRandomSuffix: false, allowOverwrite: true,
      });
    }
    const listed = await blob.list({ prefix: backupPrefix(ownerUid) });
    const plan = retentionPlan(listed.blobs || listed, ownerUid);
    if (plan.remove.length) await blob.del(plan.remove);

    const status = {
      lastRunAt: startedAt, lastSuccessAt: new Date().toISOString(),
      lastErrorAt: null, lastError: null,
      counts, sizeBytes, files: paths, integridadeHash: backup.meta.integridade.hash,
      retention: { kept: plan.keep.length, deleted: plan.remove.length },
    };
    await db.setDoc(STATUS_DOC, status);
    return { ok: true, ...status };
  } catch (error) {
    // Só o código do erro no status/log — nunca dado pessoal.
    const code = String(error?.message || 'backup_failed').slice(0, 80);
    const anterior = await db.getDoc(STATUS_DOC).catch(() => null);
    await db.setDoc(STATUS_DOC, {
      ...(anterior || {}),
      lastRunAt: startedAt, lastErrorAt: new Date().toISOString(), lastError: code,
    }).catch(() => {});
    throw error;
  }
}

async function readBackupStatus(db) {
  const doc = await db.getDoc(STATUS_DOC).catch(() => null);
  if (!doc) return { lastRunAt: null, lastSuccessAt: null, lastErrorAt: null, lastError: null };
  const { files, ...rest } = doc; // pathname (com uid) não sai na resposta
  return rest;
}

// Restauração (testada com fakes; produção só com ordem do Leonardo).
// - Coleções do dono: grava por id, forçando userId do dono.
// - usuarios/{dono}: mescla sem tocar role/organizationId (acesso não muda).
// - painel: site_config/site_meta de volta; backup_status e o dedupe de
//   alertas NÃO são restaurados (estado operacional atual prevalece).
// dryRun só conta, não grava. Retorna contagens, nunca conteúdo.
async function restoreBackupData(backup, { db, ownerUid, dryRun = false } = {}) {
  if (!backup || typeof backup !== 'object' || !backup.dados || typeof backup.dados !== 'object') {
    throw new Error('invalid_backup_format');
  }
  const counts = {};
  const writes = [];
  for (const collection of OWNER_COLLECTIONS) {
    const items = Array.isArray(backup.dados[collection]) ? backup.dados[collection] : [];
    counts[collection] = items.length;
    for (const item of items) {
      const { id, ...data } = item || {};
      if (!id) continue;
      writes.push({ path: `${collection}/${id}`, data: { ...data, userId: ownerUid } });
    }
  }
  if (backup.dados.usuario && typeof backup.dados.usuario === 'object') {
    const { id, role, organizationId, ...data } = backup.dados.usuario;
    const atual = dryRun ? null : await db.getDoc(`usuarios/${ownerUid}`).catch(() => null);
    writes.push({ path: `usuarios/${ownerUid}`, data: { ...(atual || {}), ...data } });
    counts.usuario = 1;
  }
  const painel = backup.painel && typeof backup.painel === 'object' ? backup.painel : {};
  let painelCount = 0;
  for (const path of PANEL_DOCS) {
    if (painel[path] && typeof painel[path] === 'object') {
      writes.push({ path, data: painel[path] });
      painelCount++;
    }
  }
  for (const item of (Array.isArray(painel.site_config_history) ? painel.site_config_history : [])) {
    const { id, ...data } = item || {};
    if (!id) continue;
    writes.push({ path: `site_config_history/${id}`, data });
    painelCount++;
  }
  counts.painel = painelCount;

  if (!dryRun) {
    for (let i = 0; i < writes.length; i += 200) {
      await db.commit(writes.slice(i, i + 200));
    }
  }
  const integridade = integridadeBackup(backup);
  const esperada = backup.meta && backup.meta.integridade;
  return {
    dryRun, counts, totalWrites: writes.length, integridade,
    integridadeOk: esperada ? esperada.hash === integridade.hash : null,
  };
}

export {
  OWNER_COLLECTIONS, PANEL_DOCS, STATUS_DOC, RETENTION,
  backupPrefix, dailyPath, weeklyPath, isWeeklyDay,
  collectBackup, retentionPlan, runBackup, readBackupStatus, restoreBackupData,
  integridadeBackup, canonico,
};
