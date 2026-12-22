// /api/backup-crm — backup automático do CRM no Vercel Blob privado.
// - GET  ?action=run     executa (cron da Vercel, ver vercel.json)
// - POST                 executa (manual/agente)
// - GET  ?action=status  última execução/sucesso/erro (só contagens/tamanhos)
// Autenticação: segredo de servidor CRON_SECRET (o cron da Vercel manda
// "Authorization: Bearer $CRON_SECRET") ou CRM_BACKUP_SECRET
// (x-crm-secret), fail-closed sem variável; OU dono logado (App Check só monitoramento desde 15/12/2026).
// Resposta nunca traz dado pessoal nem pathname: só contagens, tamanho e
// datas. Ver docs/BACKUP-CRM.md.
import { put, list, del } from '@vercel/blob';
import { requireFirebaseUser, sendJson } from '../lib/firebase-auth.js';
import { createFirestoreClient } from '../lib/firestore-rest.js';
import { hasValidServerSecret } from '../lib/server-secret.js';
import { collectBackup, readBackupStatus, runBackup, restoreBackupData } from '../lib/backup-crm.js';
import { backupExportPayload } from '../lib/backup-export.js';

function createBackupHandler({
  env = process.env,
  createDb = createFirestoreClient,
  blob = { put, list, del },
  requireUser = requireFirebaseUser,
  now = () => new Date(),
} = {}) {
  return async function handler(req, res) {
    res.setHeader('Cache-Control', 'no-store');
    if (!['GET', 'POST'].includes(req.method)) {
      return sendJson(res, 405, { ok: false, error: 'method_not_allowed' });
    }
    if (!hasValidServerSecret(req, ['CRON_SECRET', 'CRM_BACKUP_SECRET'], env)) {
      let user = null;
      try { user = await requireUser(req); } catch { /* cai no 401 abaixo */ }
      const ownerUid = env.CRM_LEAD_OWNER_UID || '';
      if (!user || !ownerUid || user.uid !== ownerUid) {
        return sendJson(res, 401, { ok: false, error: 'unauthorized' });
      }
    }
    const ownerUid = env.CRM_LEAD_OWNER_UID || '';
    if (!ownerUid) return sendJson(res, 503, { ok: false, error: 'not_configured' });
    const db = createDb();
    if (!db) return sendJson(res, 503, { ok: false, error: 'not_configured' });

    const action = String(req.query?.action || (req.method === 'POST' ? 'run' : 'status'));
    try {
      if (action === 'status') {
        return sendJson(res, 200, { ok: true, status: await readBackupStatus(db) });
      }
      // ?action=export: JSON completo (sem segredos) p/ o agente salvar no
      // Google Drive privado do dono, atualizando sempre o mesmo arquivo.
      if (action === 'export') {
        const backup = await collectBackup(db, ownerUid, { now: now() });
        return sendJson(res, 200, { ok: true, ...backupExportPayload(backup, now()) });
      }
      if (action === 'test-restore') {
        // Dry-run: coleta e simula a restauração sem gravar nada.
        const { backup } = await collectBackup(db, ownerUid, { now: now() });
        const result = await restoreBackupData(backup, { db, ownerUid, dryRun: true });
        return sendJson(res, 200, {
          ok: true, dryRun: true, totalWrites: result.totalWrites, counts: result.counts,
          integridadeHash: result.integridade.hash, integridadeOk: result.integridadeOk,
        });
      }
      if (action === 'run') {
        const result = await runBackup({ db, blob, ownerUid, now: now() });
        const { files, ...rest } = result; // pathname não sai na resposta
        return sendJson(res, 200, rest);
      }
      return sendJson(res, 400, { ok: false, error: 'unknown_action' });
    } catch (error) {
      console.error('backup-crm:', String(error?.message || 'failed').slice(0, 80));
      return sendJson(res, 502, { ok: false, error: 'backup_failed' });
    }
  };
}

export { createBackupHandler };
export default createBackupHandler();
