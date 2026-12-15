// Verificação de App Check no servidor para as escritas do painel do site
// (salvar rascunho, publicar, restaurar, zerar métricas, limiares).
// O navegador já ativa o App Check (reCAPTCHA Enterprise) e as regras do
// Firestore exigem o token, mas as APIs da Vercel usam service account e
// furavam essa camada: só o ID token do dono era conferido. Agora a escrita
// exige dono + App Check válido, como no restante do CRM.
//
// O número do projeto é público (é o messagingSenderId da config web em
// index.html); FIREBASE_PROJECT_NUMBER sobrescreve. Emergência: definir
// SITE_ADMIN_APP_CHECK=off na Vercel desliga só esta camada (o dono continua
// obrigatório) — usar apenas se o reCAPTCHA travar a publicação legítima.
const DEFAULT_PROJECT_NUMBER = '347011763386';
const JWKS_URL = new URL('https://firebaseappcheck.googleapis.com/v1/jwks');

let joseModulePromise;
let jwks;

async function loadJose() {
  if (!joseModulePromise) joseModulePromise = import('jose');
  const jose = await joseModulePromise;
  if (!jwks) jwks = jose.createRemoteJWKSet(JWKS_URL);
  return { jwtVerify: jose.jwtVerify, jwks };
}

function appCheckProjectNumber(env = process.env) {
  const raw = String(env.FIREBASE_PROJECT_NUMBER || '').trim();
  return /^\d+$/.test(raw) ? raw : DEFAULT_PROJECT_NUMBER;
}

function appCheckEnforced(env = process.env) {
  return String(env.SITE_ADMIN_APP_CHECK || '').trim().toLowerCase() !== 'off';
}

// verify(token, {issuer, audience}) injetável para teste; em produção é o
// jwtVerify do jose contra o JWKS público do App Check.
async function verifyAppCheckToken(token, { projectNumber, verify } = {}) {
  if (!token || typeof token !== 'string') return false;
  const numero = projectNumber || appCheckProjectNumber();
  const options = {
    issuer: `https://firebaseappcheck.googleapis.com/${numero}`,
    audience: `projects/${numero}`,
  };
  try {
    if (verify) {
      await verify(token, options);
    } else {
      const jose = await loadJose();
      await jose.jwtVerify(token, jose.jwks, options);
    }
    return true;
  } catch {
    return false;
  }
}

async function requireAppCheck(req, deps = {}) {
  const env = deps.env || process.env;
  if (!appCheckEnforced(env)) return true;
  const token = req.headers?.['x-firebase-appcheck'] || '';
  return verifyAppCheckToken(token, {
    projectNumber: appCheckProjectNumber(env),
    verify: deps.verify,
  });
}

export {
  DEFAULT_PROJECT_NUMBER, appCheckEnforced, appCheckProjectNumber,
  requireAppCheck, verifyAppCheckToken,
};
