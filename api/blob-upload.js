import { put } from '@vercel/blob';
import { requireActiveMember, sendJson } from '../lib/firebase-auth.js';
import { requireActiveMemberHuman } from '../lib/botid.js';
import { KINDS, validarUpload, nomeSeguroComExt } from '../lib/upload-security.js';
import { createFirestoreClient } from '../lib/firestore-rest.js';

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


// O Blob estourou o limite do plano em 15/12/2026 (propostas migraram
// p/ Firestore por isso; retomada indicada 14/01/2027). Foto de perfil
// nao pode depender dele: se o put recusar, a foto (ja validada por
// magic bytes e reduzida no cliente) grava como data URL no proprio
// usuarios/{uid} pelo servidor. Teto p/ caber no doc de 1 MiB.
const FOTO_FALLBACK_MAX_BYTES = 200 * 1024; // item 5: dataUrl enxuta (~267k chars)

function diagBlob(error) {
  const texto = String(error?.message || error || '');
  if (/limit|quota|exceeded|usage|storage.*full/i.test(texto)) return 'blob_limite';
  if (/token/i.test(texto)) return 'blob_token';
  if (/private.*public|public.*private|access/i.test(texto)) return 'blob_acesso';
  return 'blob_erro';
}

function mensagemBlob(diag, kindNome) {
  if (diag === 'blob_limite') return 'O armazenamento de arquivos atingiu o limite do plano. ' + (kindNome === 'foto' ? 'A foto foi salva no perfil mesmo assim.' : 'Tente de novo quando o limite liberar ou fale com o Leonardo.');
  if (diag === 'blob_token') return 'O armazenamento de arquivos não está configurado no servidor. Fale com o Leonardo.';
  return 'O armazenamento de arquivos recusou o envio. Tente de novo em instantes.';
}

async function salvarFotoNoPerfil(user, buffer, contentType, createDb = createFirestoreClient) {
  if (buffer.length > FOTO_FALLBACK_MAX_BYTES) return false;
  const db = createDb();
  if (!db) return false;
  const fotoDataUrl = `data:${contentType};base64,${buffer.toString('base64')}`;
  await db.patchDoc(`usuarios/${user.uid}`, {
    fotoDataUrl, fotoPathname: '', fotoURL: '', updatedAt: new Date().toISOString(),
  });
  return true;
}

function createBlobUploadHandler({
  putImpl = put, createDb = createFirestoreClient,
  requireUser = (req, res) => requireActiveMemberHuman(req, res, sendJson, requireActiveMember),
  now = () => new Date(),
} = {}) {
  return async function handler(req, res) {
  if (req.method !== 'POST') return sendJson(res, 405, { error: 'Método não permitido.' });

  try {
    // Membro ativo autenticado nao e barrado por falso positivo do
    // BotID (Brave); sem prova de membro ativo, anti-robo vale.
    const user = await requireUser(req, res);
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
    const pathname = `${kind.prefix(donoPasta)}${now().getTime()}-${filename}`;
    let blob;
    try {
      blob = await putImpl(pathname, buffer, {
        access: 'private',
        contentType: validado.contentType,
        addRandomSuffix: true,
      });
    } catch (blobError) {
      const diag = diagBlob(blobError);
      console.error('blob-upload: put recusado', diag, blobError.message);
      if (kindNome === 'foto') {
        try {
          if (await salvarFotoNoPerfil(user, buffer, validado.contentType, createDb)) {
            return sendJson(res, 200, {
              pathname: '', fotoDataUrl: true, storage: 'firestore',
              contentType: validado.contentType, size: buffer.length, nome: filename, diag,
            });
          }
        } catch (fallbackError) {
          console.error('blob-upload: fallback foto falhou', fallbackError.message);
        }
        const e = new Error('Não foi possível salvar a foto agora: o armazenamento atingiu o limite e a imagem ficou grande para o perfil. Envie uma foto menor.');
        e.statusCode = 503; e.diag = diag;
        throw e;
      }
      const e = new Error(mensagemBlob(diag, kindNome));
      e.statusCode = 503; e.diag = diag;
      throw e;
    }

    // Foto no Blob confirmado: servidor grava o pathname e SO ENTAO
    // limpa a fotoDataUrl antiga (migracao oportunista, item 5) — se a
    // gravacao falhar, a dataUrl continua valendo e o cliente tenta.
    let perfilAtualizado = false;
    if (kindNome === 'foto') {
      try {
        const db = createDb();
        if (db) {
          await db.patchDoc(`usuarios/${user.uid}`, {
            fotoPathname: blob.pathname, fotoDataUrl: '', fotoURL: '',
            updatedAt: now().toISOString(),
          });
          perfilAtualizado = true;
        }
      } catch (perfilError) {
        console.error('blob-upload: perfil foto falhou', perfilError.message);
      }
    }
    return sendJson(res, 200, {
      url: blob.url,
      pathname: blob.pathname,
      storage: 'blob',
      ...(kindNome === 'foto' ? { perfilAtualizado } : {}),
      contentType: validado.contentType,
      size: buffer.length,
      nome: filename,
    });
  } catch (error) {
    console.error('blob-upload:', error.message);
    return sendJson(res, error.statusCode || 500, { error: error.message || 'Falha no upload.', ...(error.diag ? { diag: error.diag } : {}) });
  }
  };
}

export { createBlobUploadHandler, FOTO_FALLBACK_MAX_BYTES };
export default createBlobUploadHandler();
