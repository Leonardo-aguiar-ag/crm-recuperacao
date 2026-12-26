// Helper Firestore REST com service account — mesmo padrão de api/site-lead.js.
// Usado pelos endpoints do painel do site (site-config, site-event, site-admin).
// Nunca expõe a service account nem o token para o cliente.
import crypto from 'node:crypto';

const b64url = v => Buffer.from(v).toString('base64url');

function parseServiceAccount(raw) {
  if (!raw) return null;
  try { return JSON.parse(raw.trim().startsWith('{') ? raw : Buffer.from(raw, 'base64').toString('utf8')); }
  catch { return null; }
}

function serviceAccount() {
  return parseServiceAccount(process.env.FIREBASE_SERVICE_ACCOUNT_JSON || '');
}

// Cache por escopo+conta: token datastore não serve para identitytoolkit.
const _tokenCache = new Map();
async function googleToken(sa, scope = 'https://www.googleapis.com/auth/datastore') {
  const chave = `${scope}|${sa.client_email}`;
  const cached = _tokenCache.get(chave);
  if (cached && cached.exp > Date.now() + 60000) return cached.value;
  const now = Math.floor(Date.now() / 1000);
  const unsigned = `${b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))}.${b64url(JSON.stringify({
    iss: sa.client_email, scope,
    aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600,
  }))}`;
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(unsigned); signer.end();
  const assertion = `${unsigned}.${signer.sign(sa.private_key).toString('base64url')}`;
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }),
    signal: AbortSignal.timeout(8000),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok || !data.access_token) throw new Error('google_auth_failed');
  _tokenCache.set(chave, { value: data.access_token, exp: Date.now() + (Number(data.expires_in) || 3600) * 1000 });
  return data.access_token;
}

// --- conversão JS <-> valores tipados do Firestore REST ---
function encodeValue(value) {
  if (value === null || value === undefined) return { nullValue: null };
  if (typeof value === 'boolean') return { booleanValue: value };
  if (typeof value === 'number') return Number.isInteger(value) ? { integerValue: String(value) } : { doubleValue: value };
  if (Array.isArray(value)) return { arrayValue: { values: value.map(encodeValue) } };
  if (typeof value === 'object') {
    return { mapValue: { fields: Object.fromEntries(Object.entries(value).map(([k, v]) => [k, encodeValue(v)])) } };
  }
  return { stringValue: String(value) };
}

function decodeValue(value) {
  if (!value || typeof value !== 'object') return null;
  if ('nullValue' in value) return null;
  if ('booleanValue' in value) return value.booleanValue;
  if ('integerValue' in value) return Number(value.integerValue);
  if ('doubleValue' in value) return Number(value.doubleValue);
  if ('stringValue' in value) return value.stringValue;
  if ('timestampValue' in value) return value.timestampValue;
  if ('arrayValue' in value) return (value.arrayValue.values || []).map(decodeValue);
  if ('mapValue' in value) return decodeFields(value.mapValue.fields || {});
  return null;
}

const encodeFields = obj => Object.fromEntries(Object.entries(obj || {}).map(([k, v]) => [k, encodeValue(v)]));
const decodeFields = fields => Object.fromEntries(Object.entries(fields || {}).map(([k, v]) => [k, decodeValue(v)]));

// Cliente mínimo. Lança Error com .status em falha HTTP (exceto 404 em get).
function createFirestoreClient() {
  const sa = serviceAccount();
  if (!sa?.client_email || !sa?.private_key) return null;
  const project = sa.project_id || process.env.FIREBASE_PROJECT_ID || 'crm-recuperacao';
  const base = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(project)}/databases/(default)/documents`;
  const docName = path => `projects/${project}/databases/(default)/documents/${path}`;

  async function request(url, options = {}) {
    const token = await googleToken(sa);
    const r = await fetch(url, {
      signal: AbortSignal.timeout(12000),
      ...options,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...(options.headers || {}) },
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) {
      const detalhe = String(data?.error?.message || '').slice(0, 200);
      const error = new Error(`firestore_http_${r.status}${detalhe ? `: ${detalhe}` : ''}`);
      error.status = r.status;
      // Ex.: FAILED_PRECONDITION (doc já existe) x INVALID_ARGUMENT
      // (erro real) — quem chama precisa distinguir os dois.
      error.firestoreStatus = String(data?.error?.status || '');
      throw error;
    }
    return data;
  }

  return {
    // Retorna o objeto do documento ou null se não existir.
    async getDoc(path, { fields = null } = {}) {
      try {
        const mask = Array.isArray(fields) && fields.length
          ? '?' + fields.map(f => `mask.fieldPaths=${encodeURIComponent(f)}`).join('&')
          : '';
        const data = await request(`${base}/${path.split('/').map(encodeURIComponent).join('/')}${mask}`);
        return decodeFields(data.fields || {});
      } catch (error) {
        if (error.status === 404) return null;
        throw error;
      }
    },

    // Substitui o documento inteiro (cria se não existir).
    async setDoc(path, data) {
      await request(`${base}/${path.split('/').map(encodeURIComponent).join('/')}`, {
        method: 'PATCH', body: JSON.stringify({ fields: encodeFields(data) }),
      });
    },

    // Atualiza só os campos do updateMask (padrão: chaves de data),
    // preservando o resto do documento. Cria se não existir.
    async patchDoc(path, data, updateMask = null) {
      const mask = Array.isArray(updateMask) && updateMask.length
        ? updateMask : Object.keys(data || {});
      if (!mask.length) return;
      const fields = {};
      for (const campo of mask) {
        if (data && campo in data) fields[campo] = encodeValue(data[campo]);
      }
      const query = mask.map(f => `updateMask.fieldPaths=${encodeURIComponent(f)}`).join('&');
      await request(`${base}/${path.split('/').map(encodeURIComponent).join('/')}?${query}`, {
        method: 'PATCH', body: JSON.stringify({ fields }),
      });
    },

    // Cria só se ainda não existir. Retorna true se criou, false se já existia.
    async createDocIfAbsent(path, data) {
      try {
        await request(`${base}/${path.split('/').map(encodeURIComponent).join('/')}?currentDocument.exists=false`, {
          method: 'PATCH', body: JSON.stringify({ fields: encodeFields(data) }),
        });
        return true;
      } catch (error) {
        if (error.status === 400 || error.status === 409) return false; // precondition: já existe
        throw error;
      }
    },

    // Commit atômico. writes: [{path, data} | {path, data, updateMask:[...],
    //   increments:{campo:1}, currentDocument:{exists:true}} | {path, delete:true}]
    async commit(writes) {
      const body = {
        writes: writes.map(w => {
          if (w.delete) return { delete: docName(w.path) };
          const write = { update: { name: docName(w.path), fields: encodeFields(w.data || {}) } };
          if (w.updateMask) write.updateMask = { fieldPaths: w.updateMask };
          // Precondition (ex.: exists=true p/ nao ressuscitar doc apagado).
          if (w.currentDocument) write.currentDocument = w.currentDocument;
          if (w.increments) {
            write.updateTransforms = Object.entries(w.increments).map(([fieldPath, by]) => ({
              fieldPath, increment: { integerValue: String(by) },
            }));
          }
          return write;
        }),
      };
      await request(`${base}:commit`, { method: 'POST', body: JSON.stringify(body) });
    },

    // Consulta via runQuery. `where` aceita um filtro ou lista de
    // filtros combinados com AND (compositeFilter): é o que permite
    // consulta escopada (organizationId + responsavelId) e busca por
    // prefixo (searchTelefone >= x AND < x+￿) sem ler a coleção
    // inteira — conserto de quota de 22/12/2026.
    async query(collection, { where = null, orderBy = null, limit = 300, offset = 0, select = null } = {}) {
      const structuredQuery = { from: [{ collectionId: collection }], limit };
      if (Array.isArray(select) && select.length) {
        structuredQuery.select = { fields: select.map(fieldPath => ({ fieldPath })) };
      }
      if (offset > 0) structuredQuery.offset = offset;
      const filtros = (Array.isArray(where) ? where : where ? [where] : [])
        .filter(f => f && f.field && f.op)
        .map(f => ({
          fieldFilter: {
            field: { fieldPath: f.field }, op: f.op,
            value: encodeValue(f.value),
          },
        }));
      if (filtros.length === 1) structuredQuery.where = filtros[0];
      else if (filtros.length > 1) {
        structuredQuery.where = { compositeFilter: { op: 'AND', filters: filtros } };
      }
      if (orderBy) {
        structuredQuery.orderBy = [{ field: { fieldPath: orderBy.field }, direction: orderBy.direction || 'ASCENDING' }];
      }
      const rows = await request(`${base}:runQuery`, {
        method: 'POST', body: JSON.stringify({ structuredQuery }),
      });
      return (Array.isArray(rows) ? rows : [])
        .filter(r => r.document)
        .map(r => ({
          id: String(r.document.name || '').split('/').pop(),
          data: decodeFields(r.document.fields || {}),
        }));
    },
  };
}

export {
  createFirestoreClient, encodeValue, decodeValue, encodeFields, decodeFields,
  parseServiceAccount, googleToken,
};
