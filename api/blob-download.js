import { get } from '@vercel/blob';
import { requireOwner, sendJson } from '../lib/firebase-auth.js';
import { requireHuman } from '../lib/botid.js';

export default async function handler(req, res) {
  if (req.method !== 'GET') return sendJson(res, 405, { error: 'Método não permitido.' });

  try {
    if (!(await requireHuman(req, res, sendJson))) return;
    const user = await requireOwner(req); // só o dono do CRM
    const pathname = String(req.query.pathname || '');
    const allowedPrefixes = [
      `clientes/${user.uid}/`,
      `usuarios/${user.uid}/perfil/`,
      `usuarios/${user.uid}/testes/`,
      `backups/${user.uid}/`,
    ];
    if (!pathname || pathname.includes('..') || !allowedPrefixes.some(prefix => pathname.startsWith(prefix))) {
      return sendJson(res, 400, { error: 'Caminho de arquivo inválido.' });
    }

    const result = await get(pathname, { access: 'private' });
    if (!result || result.statusCode === 404 || !result.stream || !result.blob) {
      return sendJson(res, 404, { error: 'Arquivo não encontrado.' });
    }

    res.statusCode = 200;
    res.setHeader('Cache-Control', 'private, no-cache');
    res.setHeader('Content-Type', result.blob.contentType || 'application/octet-stream');
    res.setHeader('Content-Disposition', 'inline');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return result.stream.pipe(res);
  } catch (error) {
    console.error('blob-download:', error);
    return sendJson(res, error.statusCode || 500, { error: error.message || 'Falha ao abrir o arquivo.' });
  }
};
