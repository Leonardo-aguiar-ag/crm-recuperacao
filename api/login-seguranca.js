// POST /api/login-seguranca — limite de tentativas + log de login.
// Body: {acao:'verificar'|'falha'|'sucesso', email, metodo?, codigo?}
// NUNCA recebe senha: payload com campo de senha é recusado (400).
// - verificar: 1 leitura no Firestore, responde se este IP+conta aguarda.
// - falha: registra no documento agregado login_tentativas/{conta_ip}
//   (hashes, sem e-mail/IP crus, retenção 30 dias, leitura só do dono
//   pelas regras do Firestore; escrita só servidor/service account).
// - sucesso: exige token Firebase válido do próprio e-mail (senão um
//   atacante "registraria sucesso" para zerar o próprio bloqueio).
// Falha de infraestrutura responde permitido (fail-open): quem trava de
// verdade é o Firebase Auth (auth/too-many-requests) + atraso local do
// navegador; esta camada não pode trancar o dono fora do CRM.
import { createFirestoreClient } from '../lib/firestore-rest.js';
import { requireFirebaseUser, sendJson } from '../lib/firebase-auth.js';
import {
  normalizarEmail, chaveTentativas, estadoTentativas,
  registrarFalha, registrarSucesso, categoriaFalha,
} from '../lib/login-seguranca.js';
import { corpoMuitoGrande, logSeguranca } from '../lib/http-security.js';
import { chavesContadores, esperaCombinada, registrarFalhaContador } from '../lib/login-seguranca-v2.js';

const COLECAO = 'login_tentativas';
// Teto por IP em memória para o endpoint público não queimar quota.
const JANELA_MS = 60 * 1000;
const TETO_IP_MIN = 40;
const buckets = new Map();

function ipDoRequest(req) {
  return String(req.headers?.['x-forwarded-for'] || '').split(',')[0].trim()
    || String(req.headers?.['x-real-ip'] || '').trim()
    || String(req.socket?.remoteAddress || '')
    || 'sem-ip';
}

function limitado(ip, agoraMs) {
  const b = buckets.get(ip);
  if (!b || agoraMs - b.inicio >= JANELA_MS) {
    buckets.set(ip, { inicio: agoraMs, contagem: 1 });
    if (buckets.size > 5000) {
      for (const [k, v] of buckets) if (agoraMs - v.inicio >= JANELA_MS) buckets.delete(k);
    }
    return false;
  }
  b.contagem += 1;
  return b.contagem > TETO_IP_MIN;
}

function origemPermitida(req) {
  const origin = String(req.headers?.origin || '');
  if (!origin) return true; // curl/healthcheck sem Origin; rate-limit segura
  try {
    const host = new URL(origin).hostname.toLowerCase();
    return host === 'crm-recuperacao.vercel.app'
      || host.endsWith('.vercel.app')
      || host === 'localhost' || host === '127.0.0.1';
  } catch { return false; }
}


// Contadores v2 (spraying/distribuido): conta (teto baixo anti-DoS) e
// faixa de IP. Sem CRM_LOGIN_HASH_SECRET nao gravam (por desenho) e
// vale so o v1 conta+IP. Senha tentada NUNCA entra aqui: payload com
// senha e recusado acima e contador por senha exige arquitetura nova
// aprovada pelo dono.
async function lerContadores(db, email, ip, segredo) {
  const chaves = chavesContadores({ email, ip }, segredo);
  const docs = {};
  for (const c of chaves) docs[c.tipo] = await db.getDoc('login_contadores/' + c.id);
  return { chaves, docs };
}
function estadoCombinado(docV1, docsV2, agoraMs) {
  const v1 = estadoTentativas(docV1, agoraMs);
  const v2 = esperaCombinada(docsV2, agoraMs);
  const aguardarSegundos = Math.max(v1.aguardarSegundos, v2.aguardarSegundos);
  return { permitido: aguardarSegundos <= 0, aguardarSegundos };
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return sendJson(res, 405, { erro: 'metodo' });
  if (!origemPermitida(req)) {
    logSeguranca({ evento: 'payload_rejeitado', endpoint: 'login-seguranca', status: 403, motivo: 'origem' });
    return sendJson(res, 403, { erro: 'origem' });
  }
  if (corpoMuitoGrande(req.body, 4096)) return sendJson(res, 413, { erro: 'payload' });

  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch { body = null; } }
  if (!body || typeof body !== 'object') return sendJson(res, 400, { erro: 'payload' });
  // Senha nunca trafega para cá — se veio, é bug/abuso: recusa sem logar.
  if ('senha' in body || 'password' in body || 'pass' in body) {
    return sendJson(res, 400, { erro: 'payload' });
  }
  if (['acao', 'email', 'metodo', 'codigo'].some(c => body[c] !== undefined && typeof body[c] !== 'string')) {
    return sendJson(res, 400, { erro: 'payload' });
  }
  const acao = String(body.acao || '');
  const email = normalizarEmail(body.email);
  if (!['verificar', 'falha', 'sucesso'].includes(acao) || !email) {
    return sendJson(res, 400, { erro: 'payload' });
  }
  const metodo = ['email', 'google', 'recuperacao'].includes(body.metodo) ? body.metodo : 'email';
  const agoraMs = Date.now();
  const ip = ipDoRequest(req);
  if (limitado(ip, agoraMs)) {
    res.setHeader('Retry-After', '60');
    logSeguranca({ evento: 'rate_limit', endpoint: 'login-seguranca', status: 429, motivo: 'ip' });
    return sendJson(res, 429, { permitido: false, aguardarSegundos: 60 });
  }

  const segredo = process.env.CRM_LOGIN_HASH_SECRET || process.env.PROPOSTAS_CPF_HMAC_SECRET || '';
  const { contaHash, ipHash, docId } = chaveTentativas(email, ip, segredo);
  const ownerUid = process.env.CRM_LEAD_OWNER_UID || '';
  const caminho = `${COLECAO}/${docId}`;

  try {
    const db = createFirestoreClient();
    if (!db) return sendJson(res, 200, { permitido: true, aguardarSegundos: 0, degradado: true });

    if (acao === 'verificar') {
      const doc = await db.getDoc(caminho);
      if (doc && Number(doc.expiraEmMs) > 0 && Number(doc.expiraEmMs) < agoraMs) {
        // Retenção vencida: apaga oportunisticamente (sem cron varrendo).
        db.commit([{ path: caminho, delete: true }]).catch(() => {});
        return sendJson(res, 200, { permitido: true, aguardarSegundos: 0 });
      }
      const { docs } = await lerContadores(db, email, ip, segredo);
      return sendJson(res, 200, estadoCombinado(doc, docs, agoraMs));
    }

    if (acao === 'falha') {
      const doc = await db.getDoc(caminho);
      const novo = registrarFalha(doc, {
        contaHash, ipHash, ownerUid, metodo, categoria: categoriaFalha(body.codigo),
      }, agoraMs);
      await db.setDoc(caminho, novo);
      const { chaves, docs } = await lerContadores(db, email, ip, segredo);
      const novos = {};
      for (const c of chaves) {
        novos[c.tipo] = { ...registrarFalhaContador(docs[c.tipo], c.tipo, agoraMs), ownerUid };
        await db.setDoc('login_contadores/' + c.id, novos[c.tipo]);
      }
      return sendJson(res, 200, estadoCombinado(novo, novos, agoraMs));
    }

    // sucesso: só com token Firebase válido e do mesmo e-mail.
    let user;
    try { user = await requireFirebaseUser(req); }
    catch { return sendJson(res, 401, { erro: 'auth' }); }
    if (normalizarEmail(user.email) !== email) return sendJson(res, 403, { erro: 'auth' });
    const doc = await db.getDoc(caminho);
    const novo = registrarSucesso(doc, { contaHash, ipHash, ownerUid, metodo }, agoraMs);
    await db.setDoc(caminho, novo);
    const { chaves, docs } = await lerContadores(db, email, ip, segredo);
    for (const c of chaves) {
      if (!docs[c.tipo]) continue;
      await db.setDoc('login_contadores/' + c.id, {
        ...docs[c.tipo], ownerUid, falhasNaJanela: 0, bloqueadoAteMs: 0,
        ultimoSucessoMs: agoraMs, atualizadoEmMs: agoraMs,
      });
    }
    return sendJson(res, 200, { permitido: true, aguardarSegundos: 0 });
  } catch {
    // Fail-open deliberado (ver cabeçalho): não tranca o dono.
    return sendJson(res, 200, { permitido: true, aguardarSegundos: 0, degradado: true });
  }
}
