import { del } from '@vercel/blob';
import { requireActiveMember, sendJson } from '../lib/firebase-auth.js';
import { requireActiveMemberHuman } from '../lib/botid.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') return sendJson(res, 405, { error: 'Método não permitido.' });

  try {
    // Membro ativo autenticado nao e barrado por falso positivo do
    // BotID (Brave); sem prova de membro ativo, anti-robo vale.
    const user = await requireActiveMemberHuman(req, res, sendJson, requireActiveMember);
    if (!user) return;
    const pathname = String(req.query.pathname || '');
    const allowedPrefixes = [
      `clientes/${user.ownerUid}/`,
      `usuarios/${user.uid}/perfil/`,
      `usuarios/${user.uid}/testes/`,
      `backups/${user.uid}/`,
    ];
    if (!pathname || pathname.includes('..') || !allowedPrefixes.some(prefix => pathname.startsWith(prefix))) {
      return sendJson(res, 400, { error: 'Caminho de arquivo inválido.' });
    }

    await del(pathname);
    return sendJson(res, 200, { ok: true, pathname });
  } catch (error) {
    console.error('blob-delete:', error);
    return sendJson(res, error.statusCode || 500, { error: error.message || 'Falha ao excluir o arquivo.' });
  }
};
