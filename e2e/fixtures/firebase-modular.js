// Fake do SDK modular (firebase-app.js / firebase-auth.js) p/ E2E local.
// Compartilha a sessão com o fake compat via localStorage (e2eFakeUid/Db).
// MFA: código fictício aceito = 123456 (só neste mock; nunca produção).

function lerDb() {
  try { return JSON.parse(localStorage.getItem('e2eFakeDb') || '{}'); } catch (e) { return {}; }
}
function erro(code) { const e = new Error('Firebase: Error (' + code + ').'); e.code = code; return e; }
function registroPorEmail(email) {
  return (lerDb().authUsers || []).find((u) => u.email === String(email || '').trim().toLowerCase()) || null;
}
function registroAtual() {
  const uid = localStorage.getItem('e2eFakeUid');
  return (lerDb().authUsers || []).find((u) => u.uid === uid) || null;
}
function usuarioPublico(r) {
  if (!r) return null;
  return {
    uid: r.uid, email: r.email, displayName: r.displayName || '', emailVerified: true,
    metadata: { creationTime: '2026-12-01T12:00:00.000Z' },
    providerData: [{ providerId: 'password', email: r.email }],
    multiFactor: { enrolledFactors: r.mfa ? [{ uid: 'fator-teste', factorId: 'totp' }] : [] },
    getIdToken: async () => 'e2e-token-' + r.uid,
    getIdTokenResult: async () => ({ token: 'e2e-token-' + r.uid, signInProvider: 'password', claims: {} }),
    reload: async () => {},
  };
}

export function initializeApp() { return { name: '[DEFAULT]' }; }
export function getApp() { return { name: '[DEFAULT]' }; }
export const browserLocalPersistence = { type: 'LOCAL' };
export const browserSessionPersistence = { type: 'SESSION' };
export async function setPersistence() { /* noop */ }

const authModular = { currentUser: null };
export function getAuth() {
  authModular.currentUser = usuarioPublico(registroAtual());
  return authModular;
}
export function onAuthStateChanged(auth, cb) {
  const timer = setTimeout(() => cb(usuarioPublico(registroAtual())), 0);
  return () => clearTimeout(timer);
}
export async function signInWithEmailAndPassword(auth, email, senha) {
  const registro = registroPorEmail(email);
  if (!registro || registro.password !== senha) throw erro('auth/invalid-credential');
  if (registro.mfa && !window.__E2E_MFA_OK__) throw erro('auth/multi-factor-auth-required');
  localStorage.setItem('e2eFakeUid', registro.uid);
  auth.currentUser = usuarioPublico(registro);
  return { user: auth.currentUser };
}
export class GoogleAuthProvider {
  setCustomParameters() { /* noop */ }
  addScope() { /* noop */ }
  static credential() { return { providerId: 'google.com' }; }
  static credentialFromResult() { return null; }
  static credentialFromError() { return null; }
}
export async function signInWithPopup() { throw erro('auth/popup-closed-by-user'); }
export async function signInWithRedirect() { /* noop */ }
export async function getRedirectResult() { return null; }
export async function signOut(auth) {
  localStorage.removeItem('e2eFakeUid');
  if (auth) auth.currentUser = null;
}

export const TotpMultiFactorGenerator = {
  assertionForSignIn: (uid, code) => ({ uid, code }),
  assertionForEnrollment: (secret, code) => ({ secret, code }),
};
export function getMultiFactorResolver(auth, error) {
  if (!error || error.code !== 'auth/multi-factor-auth-required') throw erro('auth/missing-multi-factor-info');
  return {
    hints: [{ uid: 'fator-teste', factorId: 'totp', displayName: 'TESTE' }],
    resolveSignIn: async (assertion) => {
      if (!assertion || assertion.code !== '123456') throw erro('auth/invalid-verification-code');
      window.__E2E_MFA_OK__ = true;
      // O app recarrega após resolver; a sessão precisa estar gravada.
      // Recupera o e-mail digitado na tela de login (fluxo real do CRM).
      const email = (document.getElementById('loginEmail') || {}).value || '';
      const registro = registroPorEmail(email);
      if (registro) localStorage.setItem('e2eFakeUid', registro.uid);
      return { user: usuarioPublico(registro) };
    },
  };
}
