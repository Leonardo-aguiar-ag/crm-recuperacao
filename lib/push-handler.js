// POST /api/push (rewrite -> /api/meta-alerts?action=push, limite de 12
// funções do Hobby) — inscrição de push mobile (item 8).
// DESATIVADO por padrão: sem PUSH_ENABLED=true + chaves VAPID no ambiente,
// responde 501 e não grava nada. Ativação é passo manual do Leonardo
// (docs/push-mobile.md); nenhum push real é enviado por este endpoint.
import { createFirestoreClient } from './firestore-rest.js';
import { requireFirebaseUser, sendJson } from './firebase-auth.js';
import { pushAtivado, validarInscricao, idInscricao } from './push.js';

export async function pushHandler(req, res, { env = process.env, createDb = createFirestoreClient, requireUser = requireFirebaseUser } = {}) {
  if (req.method === 'GET') {
    // Chave PUBLICA pode ir ao navegador; a privada nunca sai do servidor.
    if (!pushAtivado(env)) return sendJson(res, 200, { ok: true, estado: 'nao-ativado', vapidPublicKey: '' });
    return sendJson(res, 200, { ok: true, estado: 'ativo', vapidPublicKey: env.VAPID_PUBLIC_KEY });
  }
  if (req.method !== 'POST') return sendJson(res, 405, { ok: false, message: 'Método não permitido.' });
  if (!pushAtivado(env)) {
    return sendJson(res, 501, {
      ok: false, estado: 'nao-ativado',
      message: 'Push ainda não ativado no servidor (PUSH_ENABLED/VAPID). Ver docs/push-mobile.md.',
    });
  }
  let user;
  try {
    user = await requireUser(req);
  } catch (erro) {
    return sendJson(res, erro.statusCode || 401, { ok: false, message: erro.message });
  }
  const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
  const db = createDb();
  if (!db) return sendJson(res, 503, { ok: false, message: 'Servidor sem acesso ao banco.' });

  if (body.action === 'subscribe') {
    const inscricao = validarInscricao(body.subscription);
    if (!inscricao) return sendJson(res, 400, { ok: false, message: 'Inscrição de push inválida.' });
    await db.setDoc(`push_inscricoes/${idInscricao(inscricao.endpoint)}`, {
      uid: user.uid,
      endpoint: inscricao.endpoint,
      keys: inscricao.keys,
      expirationTime: inscricao.expirationTime,
      atualizadoEm: new Date().toISOString(),
    });
    return sendJson(res, 200, { ok: true, estado: 'inscrito' });
  }
  if (body.action === 'unsubscribe') {
    const inscricao = validarInscricao(body.subscription);
    if (!inscricao) return sendJson(res, 400, { ok: false, message: 'Inscrição de push inválida.' });
    const existente = await db.getDoc(`push_inscricoes/${idInscricao(inscricao.endpoint)}`);
    if (existente && existente.uid === user.uid) {
      await db.patchDoc(`push_inscricoes/${idInscricao(inscricao.endpoint)}`,
        { removidoEm: new Date().toISOString() });
    }
    return sendJson(res, 200, { ok: true, estado: 'removido' });
  }
  return sendJson(res, 400, { ok: false, message: 'Ação desconhecida.' });
}
