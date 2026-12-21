import { put } from '@vercel/blob';
import { requireActiveMember, sendJson } from '../lib/firebase-auth.js';
import { requireActiveMemberHuman } from '../lib/botid.js';
import { KINDS, validarUpload, nomeSeguroComExt } from '../lib/upload-security.js';

// Upload autenticado (dono ou membro ativo da equipe) para o Vercel Blob PRIVADO.
// Segurança (20/12/2026, lib/upload-security.js): o tipo real vem dos
// magic bytes — Content-Type/extensão do cliente são ignorados (SVG
// declarado ou nos bytes é sempre recusado; imagem SVG só entra
// convertida para PNG pelo canvas do cliente). Teto de tamanho é
// conferido no Content-Length ANTES de ler e durante a leitura, com
// timeout; dimensões/pixels, dado anexado (poliglota) e contêiner
// DOCX/XLSX são validados antes de gravar. O Content-Type gravado e a
// extensão do pathname são definidos pelo servidor.
const TIMEOUT_LEITURA_MS = 30_000;

async function lerCorpoComLimite(req, maxBytes) {
  const chunks = [];
  let total = 0;
  const leitura = (async () => {
    for await (const chunk of req) {
      total += chunk.length;
      if (total > maxBytes) {
        const e = new Error('O arquivo excede o limite de tamanho do upload.');
        e.statusCode = 413;
        throw e;
      }
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  })();
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const e = new Error('O envio demorou demais e foi interrompido. Tente de novo.');
      e.statusCode = 408;
      reject(e);
    }, TIMEOUT_LEITURA_MS);
  });
  try {
    return await Promise.race([leitura, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return sendJson(res, 405, { error: 'Método não permitido.' });

  try {
    // Membro ativo autenticado nao e barrado por falso positivo do
    // BotID (Brave); sem prova de membro ativo, anti-robo vale.
    const user = await requireActiveMemberHuman(req, res, sendJson, requireActiveMember);
    if (!user) return;
    const kindNome = String(req.query.kind || 'anexo');
    const kind = KINDS[kindNome];
    if (!kind) return sendJson(res, 400, { error: 'Tipo de envio inválido.' });

    // Teto antes de ler qualquer byte (Content-Length declarado).
    const contentLength = Number(req.headers['content-length'] || 0);
    if (!Number.isFinite(contentLength) || contentLength < 0) {
      return sendJson(res, 400, { error: 'Tamanho do arquivo inválido.' });
    }
    if (contentLength > kind.maxBytes) {
      return sendJson(res, 413, { error: 'O arquivo excede o limite de 4,5 MB do upload da Vercel.' });
    }

    const buffer = await lerCorpoComLimite(req, kind.maxBytes);
    if (!buffer.length) return sendJson(res, 400, { error: 'Arquivo vazio.' });
    if (contentLength && buffer.length !== contentLength) {
      return sendJson(res, 400, { error: 'Arquivo truncado no envio. Tente de novo.' });
    }

    const validado = validarUpload(kindNome, buffer, req.headers['content-type']);
    const filename = nomeSeguroComExt(req.query.filename, validado.ext);
    if (kindNome === 'backup' && !user.isOwner) return sendJson(res, 403, { error: 'Backup é só do dono do CRM.' });
    // Anexo nasce na pasta da organizacao p/ a equipe escopada abrir;
    // foto/teste/backup na pasta do proprio usuario.
    const donoPasta = kindNome === 'anexo' ? user.ownerUid : user.uid;
    const pathname = `${kind.prefix(donoPasta)}${Date.now()}-${filename}`;
    const blob = await put(pathname, buffer, {
      access: 'private',
      contentType: validado.contentType,
      addRandomSuffix: true,
    });

    return sendJson(res, 200, {
      url: blob.url,
      pathname: blob.pathname,
      contentType: validado.contentType,
      size: buffer.length,
      nome: filename,
    });
  } catch (error) {
    console.error('blob-upload:', error.message);
    return sendJson(res, error.statusCode || 500, { error: error.message || 'Falha no upload.' });
  }
};
