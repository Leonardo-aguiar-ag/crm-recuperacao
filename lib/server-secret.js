// Segredo de servidor para endpoints consumidos por cron/agente sem login
// interativo (alertas WhatsApp, backup). Fail-closed: sem a variável de
// ambiente configurada, nenhum segredo é aceito. Comparação em tempo
// constante sobre o hash (não vaza tamanho nem prefixo).
// Auditoria 15/12/2026: segredo configurado com menos de 32 caracteres é
// recusado mesmo se o valor enviado conferir — segredo curto é adivinhável
// e esses endpoints não têm login. Se o segredo atual na Vercel for curto,
// alertas/backup passam a responder 401 até trocar por um de 32+ caracteres
// (eles ainda não estavam ativos; ver retorno da auditoria).
import crypto from 'node:crypto';

const SEGREDO_MINIMO = 32;
const digest = v => crypto.createHash('sha256').update(String(v)).digest();

function secretEquals(provided, expected) {
  if (!provided || !expected) return false;
  if (String(expected).length < SEGREDO_MINIMO) return false;
  if (String(provided).length < SEGREDO_MINIMO) return false;
  return crypto.timingSafeEqual(digest(provided), digest(expected));
}

// Aceita "Authorization: Bearer <segredo>" (padrão do cron da Vercel) ou
// "x-crm-secret: <segredo>". envNames: variáveis aceitas, em ordem.
function hasValidServerSecret(req, envNames, env = process.env) {
  const header = String(req?.headers?.authorization || '');
  const bearer = header.match(/^Bearer\s+(.+)$/i)?.[1]?.trim() || '';
  const provided = bearer || String(req?.headers?.['x-crm-secret'] || '').trim();
  if (!provided) return false;
  return envNames.some(name => secretEquals(provided, String(env[name] || '').trim()));
}

// Painel Multi-sessão -> CRM (action=painel-sync): header próprio
// "x-painel-secret" comparado em tempo constante com PAINEL_SYNC_SECRET.
// Fail-closed: sem a variável na Vercel (ou com menos de 32 caracteres),
// nenhum evento do painel é aceito. O valor é gerado e colado pelo
// Leonardo direto na Vercel e no painel — nunca passa pelo chat/frontend.
function hasValidPainelSecret(req, env = process.env) {
  const provided = String(req?.headers?.['x-painel-secret'] || '').trim();
  if (!provided) return false;
  return secretEquals(provided, String(env.PAINEL_SYNC_SECRET || '').trim());
}

export { hasValidServerSecret, hasValidPainelSecret, secretEquals, SEGREDO_MINIMO };
