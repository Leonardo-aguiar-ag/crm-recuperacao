import { checkBotId } from 'botid/server';

// Classificacao BotID (anti-robo) das rotas de arquivo.
// O cliente (botid-client.js) anexa x-is-human/x-path/x-method; aqui o
// servidor confirma a classificacao com o servico da Vercel.
async function classificarHumano(req, verificar = checkBotId) {
  const requestPath = String(req.url || '').split('?')[0] || '/';
  return verificar({
    advancedOptions: {
      checkLevel: 'basic',
      headers: {
        ...req.headers,
        'x-path': requestPath,
        'x-method': req.method || 'GET',
      },
    },
  });
}

async function requireHuman(req, res, sendJson, verificar) {
  const verification = await classificarHumano(req, verificar);
  if (verification.isBot) {
    sendJson(res, 403, { error: 'Acesso bloqueado pela proteção anti-robô.' });
    return false;
  }
  return true;
}

// Arquivos do CRM (anexo/foto/backup) NAO sao rota publica: exigem token
// Firebase de dono/membro ATIVO da equipe. O BotID sozinho barrando um
// membro ativo e falso positivo conhecido (Brave Shields bloqueia o
// script de fingerprint do BotID e a classificacao volta isBot mesmo
// para o dono logado — foto de perfil recusada em 21/12/2026).
// Regra: autenticacao ativa manda; BotID continua valendo para quem
// NAO provou ser membro ativo (sem token, token invalido, pendente,
// bloqueado ou outra organizacao), que recebe o bloqueio anti-robo ou
// o erro de autenticacao, nunca o arquivo.
async function requireActiveMemberHuman(req, res, sendJson, requireActiveMember, verificar) {
  let user;
  try {
    user = await requireActiveMember(req);
  } catch (authError) {
    if (!(await requireHuman(req, res, sendJson, verificar))) return null;
    throw authError;
  }
  try {
    const verification = await classificarHumano(req, verificar);
    if (verification.isBot) {
      console.warn('botid: membro ativo classificado como robo (falso positivo provavel); acesso mantido pela autenticacao.');
    }
  } catch (error) {
    console.warn('botid: classificacao indisponivel p/ membro ativo:', error.message);
  }
  return user;
}

export { classificarHumano, requireHuman, requireActiveMemberHuman };
