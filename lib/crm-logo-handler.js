// /api/crm-logo (rewrite -> meta-alerts?action=crm-logo, limite 12 funções Hobby) — logo adaptável.
// GET público: logo atual (ou padrão) p/ login/sidebar/header de todos.
// POST {logoDataUrl} e DELETE (restaurar padrão): só gerente/admin/dono.
import { requireActiveMember, sendJson } from './firebase-auth.js';
import { createFirestoreClient } from './firestore-rest.js';
import { LOGO_DOC, logoPublica, podeTrocarLogo, validarLogoDataUrl } from './crm-logo.js';

async function lerCorpoJson(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > 600 * 1024) {
      const e = new Error('Logo muito grande.');
      e.statusCode = 413;
      throw e;
    }
    chunks.push(chunk);
  }
  const texto = Buffer.concat(chunks).toString('utf8');
  return texto ? JSON.parse(texto) : {};
}

function createCrmLogoHandler({
  createDb = createFirestoreClient,
  requireUser = requireActiveMember,
  now = () => new Date(),
} = {}) {
  return async function handler(req, res) {
    try {
      const db = createDb();
      if (req.method === 'GET') {
        res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate, s-maxage=60, stale-while-revalidate=300');
        if (!db) return sendJson(res, 200, logoPublica(null));
        const doc = await db.getDoc(LOGO_DOC).catch(() => null);
        return sendJson(res, 200, logoPublica(doc));
      }
      if (req.method !== 'POST' && req.method !== 'DELETE') {
        return sendJson(res, 405, { error: 'Método não permitido.' });
      }
      const user = await requireUser(req, res);
      if (!user) return;
      if (!podeTrocarLogo(user)) {
        return sendJson(res, 403, { error: 'Trocar a logo é só do gerente.' });
      }
      if (!db) return sendJson(res, 503, { error: 'Armazenamento não configurado no servidor.' });
      if (req.method === 'DELETE') {
        await db.patchDoc(LOGO_DOC, {
          logoDataUrl: '', updatedAt: now().toISOString(), updatedBy: user.uid,
        });
        return sendJson(res, 200, logoPublica(null));
      }
      const corpo = await lerCorpoJson(req);
      const logo = validarLogoDataUrl(corpo.logoDataUrl);
      const doc = {
        logoDataUrl: logo.dataUrl,
        contentType: logo.contentType,
        size: logo.size,
        updatedAt: now().toISOString(),
        updatedBy: user.uid,
      };
      await db.patchDoc(LOGO_DOC, doc);
      return sendJson(res, 200, logoPublica(doc));
    } catch (error) {
      console.error('crm-logo:', error.message);
      return sendJson(res, error.statusCode || 500, { error: error.message || 'Falha ao salvar a logo.' });
    }
  };
}

export { createCrmLogoHandler };
