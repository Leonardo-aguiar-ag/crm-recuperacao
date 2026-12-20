// Proteções compartilhadas dos endpoints públicos/de segredo do CRM
// (pacote de segurança 20/12/2026): rate-limit em memória por IP,
// teto de tamanho de corpo e log estruturado SEM dado pessoal.
//
// Rate-limit em memória é por instância serverless (cold start zera):
// é proteção contra flood/abuso e queima de quota, não trava absoluta.
// Os tetos são folgados de propósito para nunca bloquear o uso real:
// - site-lead/painel-sync são servidor->servidor (um IP legítimo manda
//   todos os eventos): teto geral alto; o que aperta é o balde de
//   FALHAS de autenticação, que o cliente legítimo não alimenta.
// - nenhum limite aqui vale para o login do dono (Firebase Auth cuida
//   disso; api/login-seguranca é fail-open e por conta+IP).
import crypto from 'node:crypto';

const JANELA_MS = 60 * 1000;
const MAX_CHAVES = 5000;

function ipDoRequest(req) {
  const headers = req?.headers || {};
  return String(headers['x-forwarded-for'] || '').split(',')[0].trim()
    || String(headers['x-real-ip'] || '').trim()
    || String(req?.socket?.remoteAddress || '')
    || 'sem-ip';
}

// Chave só como hash: IP cru nunca fica guardado nem vai para log.
function chaveIp(req, escopo) {
  return crypto.createHash('sha256').update(`${escopo}|${ipDoRequest(req)}`).digest('hex');
}

// Balde de janela fixa. Retorna { limitado, retryAfterSegundos }.
function criarLimitador({ limite, janelaMs = JANELA_MS } = {}) {
  const baldes = new Map(); // hash -> { inicio, contagem }
  return {
    consumir(chave, agoraMs = Date.now()) {
      let balde = baldes.get(chave);
      if (!balde || agoraMs - balde.inicio >= janelaMs) {
        balde = { inicio: agoraMs, contagem: 0 };
        baldes.set(chave, balde);
        if (baldes.size > MAX_CHAVES) {
          for (const [k, v] of baldes) if (agoraMs - v.inicio >= janelaMs) baldes.delete(k);
          while (baldes.size > MAX_CHAVES) baldes.delete(baldes.keys().next().value);
        }
      }
      balde.contagem += 1;
      const limitado = balde.contagem > limite;
      return {
        limitado,
        retryAfterSegundos: limitado
          ? Math.max(1, Math.ceil((balde.inicio + janelaMs - agoraMs) / 1000))
          : 0,
      };
    },
    _limpar() { baldes.clear(); },
  };
}

// Responde 429 com Retry-After. Retorna true se limitou (handler para).
function responderSeLimitado(res, resultado, sendJson) {
  if (!resultado.limitado) return false;
  res.setHeader('Retry-After', String(resultado.retryAfterSegundos || 60));
  sendJson(res, 429, {
    ok: false, error: 'rate_limited',
    message: 'Muitas requisições em pouco tempo. Aguarde e tente de novo.',
  });
  return true;
}

// Tamanho aproximado do corpo já parseado pela Vercel (ou string crua).
function corpoMuitoGrande(body, maxBytes) {
  if (body == null) return false;
  if (typeof body === 'string') return Buffer.byteLength(body, 'utf8') > maxBytes;
  try { return Buffer.byteLength(JSON.stringify(body), 'utf8') > maxBytes; }
  catch { return true; } // não serializável = payload inválido
}

function objetoSimples(body) {
  return !!body && typeof body === 'object' && !Array.isArray(body);
}

// Log estruturado de rejeição/falha de auth: só campos de uma allowlist
// fixa (evento, endpoint, status, motivo categórico). Nunca recebe nem
// emite nome/e-mail/CPF/telefone/token/IP — quem chama passa só a
// categoria; qualquer campo fora da lista é descartado aqui.
const CAMPOS_LOG = ['evento', 'endpoint', 'status', 'motivo'];
function logSeguranca(campos = {}, escrever = console.warn) {
  const linha = { ts: new Date().toISOString(), tipo: 'seguranca' };
  for (const campo of CAMPOS_LOG) {
    const valor = campos[campo];
    if (typeof valor === 'string' && valor.length <= 80) linha[campo] = valor;
    else if (typeof valor === 'number' && Number.isFinite(valor)) linha[campo] = valor;
  }
  try { escrever(JSON.stringify(linha)); } catch { /* log nunca quebra o handler */ }
  return linha;
}

export {
  JANELA_MS, ipDoRequest, chaveIp, criarLimitador,
  responderSeLimitado, corpoMuitoGrande, objetoSimples, logSeguranca,
};
