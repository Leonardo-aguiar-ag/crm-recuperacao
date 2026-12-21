const PROJECT_ID = 'crm-recuperacao';
const issuer = `https://securetoken.google.com/${PROJECT_ID}`;
const jwksUrl = new URL('https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com');
let joseModulePromise;
let jwks;

async function loadJose() {
  if (!joseModulePromise) joseModulePromise = import('jose');
  const jose = await joseModulePromise;
  if (!jwks) jwks = jose.createRemoteJWKSet(jwksUrl);
  return { jwtVerify: jose.jwtVerify, jwks };
}

async function requireFirebaseUser(req) {
  const header = req.headers.authorization || '';
  const match = header.match(/^Bearer\s+(.+)$/i);
  if (!match) {
    const error = new Error('Autenticação obrigatória.');
    error.statusCode = 401;
    throw error;
  }

  let payload;
  try {
    const jose = await loadJose();
    ({ payload } = await jose.jwtVerify(match[1], jose.jwks, {
      issuer,
      audience: PROJECT_ID,
    }));
  } catch (cause) {
    const error = new Error('Token Firebase expirado ou inválido.');
    error.statusCode = 401;
    error.cause = cause;
    throw error;
  }

  if (!payload.sub || (payload.user_id && payload.sub !== payload.user_id)) {
    const error = new Error('Token Firebase inválido.');
    error.statusCode = 401;
    throw error;
  }

  return { uid: payload.sub, email: payload.email || null };
}

function sendJson(res, status, body) {
  res.status(status).setHeader('Content-Type', 'application/json; charset=utf-8').send(JSON.stringify(body));
}

// CRM bloqueado só para o dono: além do token Firebase válido, o uid precisa
// ser o do Leonardo (CRM_LEAD_OWNER_UID). Sem a variável, nega tudo (fail closed).
async function requireOwner(req) {
  const user = await requireFirebaseUser(req);
  const ownerUid = process.env.CRM_LEAD_OWNER_UID || '';
  if (!ownerUid || user.uid !== ownerUid) {
    const error = new Error('Acesso restrito ao dono do CRM.');
    error.statusCode = 403;
    throw error;
  }
  return user;
}


// Membro ativo da equipe (dono ou perfil ativo da organizacao do dono).
// Usado pelos arquivos Blob: anexo/foto/teste de vendedor nao pode
// depender de ser dono. Pendente/bloqueado/outra org: 403.
async function requireActiveMember(req) {
  const user = await requireFirebaseUser(req);
  const ownerUid = process.env.CRM_LEAD_OWNER_UID || '';
  if (!ownerUid) {
    const error = new Error('Acesso não configurado.');
    error.statusCode = 503;
    throw error;
  }
  if (user.uid === ownerUid) return { ...user, ownerUid, isOwner: true, role: 'gerente' };
  let profile = null;
  try {
    const { createFirestoreClient } = await import('./firestore-rest.js');
    const db = createFirestoreClient();
    profile = db ? await db.getDoc(`usuarios/${user.uid}`) : null;
  } catch { profile = null; }
  const status = String(profile?.status || '').toLowerCase();
  if (!profile || profile.organizationId !== ownerUid || (status && status !== 'ativo')) {
    const error = new Error('Seu acesso ainda não foi liberado para arquivos. Aguarde a aprovação do Leonardo.');
    error.statusCode = 403;
    throw error;
  }
  return { ...user, ownerUid, isOwner: false, role: String(profile.role || 'vendedor').toLowerCase() };
}

export { requireFirebaseUser, requireOwner, requireActiveMember, sendJson };
