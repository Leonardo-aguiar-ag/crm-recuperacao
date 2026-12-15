// Segredo de servidor para endpoints consumidos por cron/agente sem login
// interativo (alertas WhatsApp, backup). Fail-closed: sem a variável de
// ambiente configurada, nenhum segredo é aceito. Comparação em tempo
// constante sobre o hash (não vaza tamanho nem prefixo).
import crypto from 'node:crypto';

const digest = v => crypto.createHash('sha256').update(String(v)).digest();

function secretEquals(provided, expected) {
  if (!provided || !expected) return false;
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

export { hasValidServerSecret, secretEquals };
