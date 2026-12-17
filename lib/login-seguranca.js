// Segurança de login (checklist @devvithor adaptado ao Firebase Auth).
// - Senha/hash: quem guarda é o Firebase Auth; este código nunca recebe,
//   grava ou loga senha (payload com campo de senha é recusado na API).
// - Limite de tentativas: atraso progressivo por conta+IP. Travar só a
//   conta permitiria a um terceiro travar o dono de propósito; por IP,
//   o atacante trava apenas o próprio endereço e o teto é temporário.
// - Log: um documento agregado por conta+IP (hashes, sem e-mail/IP crus),
//   últimas tentativas limitadas e retenção de 30 dias — economia de
//   Firestore: 1 leitura para verificar, 1 leitura + 1 escrita por falha.
import crypto from 'node:crypto';

const JANELA_FALHAS_MS = 15 * 60 * 1000; // falhas fora da janela não contam
const RETENCAO_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_EVENTOS = 20;
// Atraso após a n-ésima falha na janela (segundos). Teto de 10 min:
// bloqueio sempre temporário, nunca permanente.
const ATRASOS_SEG = [0, 0, 30, 60, 120, 300, 600];

function atrasoSegundos(falhasNaJanela) {
  const n = Math.max(0, Math.floor(Number(falhasNaJanela) || 0));
  if (n <= 0) return 0;
  return ATRASOS_SEG[Math.min(n - 1, ATRASOS_SEG.length - 1)];
}

function normalizarEmail(email) {
  const e = String(email || '').trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) && e.length <= 254 ? e : '';
}

// Hash com HMAC quando há segredo de servidor; sem segredo, SHA-256 com
// domínio fixo (e-mail/IP nunca ficam crus no Firestore de qualquer forma).
function hashIdentificador(valor, segredo) {
  const v = String(valor || '');
  if (segredo && String(segredo).length >= 16) {
    return crypto.createHmac('sha256', String(segredo)).update(v).digest('hex');
  }
  return crypto.createHash('sha256').update('crm-login:' + v).digest('hex');
}

function chaveTentativas(email, ip, segredo) {
  const contaHash = hashIdentificador('conta:' + normalizarEmail(email), segredo);
  const ipHash = hashIdentificador('ip:' + String(ip || 'sem-ip'), segredo);
  return { contaHash, ipHash, docId: contaHash.slice(0, 32) + '_' + ipHash.slice(0, 32) };
}

// Estado derivado do documento agregado num instante dado.
function estadoTentativas(doc, agoraMs) {
  const bloqueadoAteMs = Number(doc?.bloqueadoAteMs) || 0;
  const aguardarSegundos = Math.max(0, Math.ceil((bloqueadoAteMs - agoraMs) / 1000));
  return { permitido: aguardarSegundos <= 0, aguardarSegundos };
}

function eventosRecentes(doc, agoraMs) {
  const eventos = Array.isArray(doc?.eventos) ? doc.eventos : [];
  return eventos.filter(e => e && Number(e.emMs) > agoraMs - RETENCAO_MS).slice(-MAX_EVENTOS);
}

// Novo documento após uma falha. Janela deslizante: se a última falha foi
// há mais de 15 min, a contagem recomeça (dono que errou de manhã não
// carrega atraso à noite).
function registrarFalha(doc, { contaHash, ipHash, ownerUid, metodo, categoria }, agoraMs) {
  const ultimaFalhaMs = Number(doc?.ultimaFalhaMs) || 0;
  const falhas = (agoraMs - ultimaFalhaMs <= JANELA_FALHAS_MS ? Number(doc?.falhasNaJanela) || 0 : 0) + 1;
  const atraso = atrasoSegundos(falhas);
  const eventos = eventosRecentes(doc, agoraMs);
  eventos.push({ emMs: agoraMs, resultado: 'falha', metodo: metodo || 'email', categoria: categoria || 'credencial' });
  return {
    contaHash, ipHash, ownerUid: ownerUid || '',
    falhasNaJanela: falhas,
    totalFalhas: (Number(doc?.totalFalhas) || 0) + 1,
    totalSucessos: Number(doc?.totalSucessos) || 0,
    ultimaFalhaMs: agoraMs,
    ultimoSucessoMs: Number(doc?.ultimoSucessoMs) || 0,
    bloqueadoAteMs: atraso > 0 ? agoraMs + atraso * 1000 : 0,
    eventos: eventos.slice(-MAX_EVENTOS),
    atualizadoEmMs: agoraMs,
    expiraEmMs: agoraMs + RETENCAO_MS,
  };
}

// Sucesso autenticado (token Firebase conferido na API) zera a contagem
// daquele IP+conta e entra no log agregado.
function registrarSucesso(doc, { contaHash, ipHash, ownerUid, metodo }, agoraMs) {
  const eventos = eventosRecentes(doc, agoraMs);
  eventos.push({ emMs: agoraMs, resultado: 'sucesso', metodo: metodo || 'email', categoria: 'ok' });
  return {
    contaHash, ipHash, ownerUid: ownerUid || '',
    falhasNaJanela: 0,
    totalFalhas: Number(doc?.totalFalhas) || 0,
    totalSucessos: (Number(doc?.totalSucessos) || 0) + 1,
    ultimaFalhaMs: Number(doc?.ultimaFalhaMs) || 0,
    ultimoSucessoMs: agoraMs,
    bloqueadoAteMs: 0,
    eventos: eventos.slice(-MAX_EVENTOS),
    atualizadoEmMs: agoraMs,
    expiraEmMs: agoraMs + RETENCAO_MS,
  };
}

const CATEGORIAS_FALHA = ['credencial', 'muitas-tentativas', 'rede', 'mfa', 'outro'];
function categoriaFalha(codigo) {
  const c = String(codigo || '');
  if (['auth/invalid-credential', 'auth/wrong-password', 'auth/user-not-found', 'auth/invalid-email'].includes(c)) return 'credencial';
  if (c === 'auth/too-many-requests') return 'muitas-tentativas';
  if (c === 'auth/network-request-failed') return 'rede';
  if (c.includes('multi-factor') || c.includes('verification-code')) return 'mfa';
  return 'outro';
}

export {
  JANELA_FALHAS_MS, RETENCAO_MS, MAX_EVENTOS, ATRASOS_SEG, CATEGORIAS_FALHA,
  atrasoSegundos, normalizarEmail, hashIdentificador, chaveTentativas,
  estadoTentativas, registrarFalha, registrarSucesso, categoriaFalha,
};
