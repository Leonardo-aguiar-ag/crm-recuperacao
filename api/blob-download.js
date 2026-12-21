import { get } from '@vercel/blob';
import { requireActiveMember, sendJson } from '../lib/firebase-auth.js';
import { requireActiveMemberHuman } from '../lib/botid.js';
import { headersDownload } from '../lib/upload-security.js';

// Download autenticado (dono ou membro ativo da equipe) do Vercel Blob PRIVADO.
// O Content-Type servido é redetectado dos bytes (nunca o gravado, que
// em arquivo legado pode ter vindo forjado do cliente): SVG/HTML legado
// sai como application/octet-stream attachment, nunca executável na
// origem do CRM. Inline só para imagem raster; o resto é attachment,
// com nosniff, CSP sandbox e cache privado sem armazenamento.
const MAX_DOWNLOAD_BYTES = 16 * 1024 * 1024;

export default async function handler(req, res) {
  if (req.method !== 'GET') return sendJson(res, 405, { error: 'Método não permitido.' });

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

    const result = await get(pathname, { access: 'private' });
    if (!result || result.statusCode === 404 || !result.stream || !result.blob) {
      return sendJson(res, 404, { error: 'Arquivo não encontrado.' });
    }
    if (result.blob.size > MAX_DOWNLOAD_BYTES) {
      return sendJson(res, 413, { error: 'Arquivo grande demais para abrir pelo CRM.' });
    }

    const chunks = [];
    let total = 0;
    for await (const chunk of result.stream) {
      total += chunk.length;
      if (total > MAX_DOWNLOAD_BYTES) {
        return sendJson(res, 413, { error: 'Arquivo grande demais para abrir pelo CRM.' });
      }
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    const buffer = Buffer.concat(chunks);

    res.statusCode = 200;
    for (const [nome, valor] of Object.entries(headersDownload(buffer, pathname))) {
      res.setHeader(nome, valor);
    }
    return res.end(buffer);
  } catch (error) {
    console.error('blob-download:', error.message);
    return sendJson(res, error.statusCode || 500, { error: error.message || 'Falha ao abrir o arquivo.' });
  }
};
