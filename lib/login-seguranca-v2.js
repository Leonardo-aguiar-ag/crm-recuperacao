// Segurança de login v2 — vídeos @ayres.sec (27/12/2026) + @edusites (26/12).
// Complementa lib/login-seguranca.js (conta+IP) SEM duplicar:
// 1) Password spraying/distribuído: contadores separados por CONTA, por
//    FAIXA de IP (/24 IPv4, /64 IPv6) e pela SENHA TENTADA — esta só como
//    HMAC com segredo de servidor, nunca senha crua, nunca log.
//    Espera progressiva com teto, nunca bloqueio total/permanente:
//    contador só-de-conta tem teto BAIXO (60s) para ninguém travar o
//    dono de propósito; quem sobe de verdade é faixa/senha (o atacante).
// 2) Credential stuffing: risco do acesso (aparelho novo, país novo,
//    horário atípico, falhas recentes) -> confirmação extra SOMENTE se
//    o usuário já tiver 2FA cadastrado; MFA segue opcional, nunca imposto.
//    Senha vazada: checagem k-anonymity no cliente (modules/), a senha
//    não sai do navegador além do prefixo de 5 chars do SHA-1.
// 3) Código de confirmação: contador único atômico no servidor
//    (Firestore commit com increment + precondition), uso único,
//    validade curta, invalida após 5 erros — compartilhado por rotas.
import crypto from 'node:crypto';

const JANELA_MS = 15 * 60 * 1000;
const RETENCAO_MS = 30 * 24 * 60 * 60 * 1000;

// Atraso (s) após n falhas na janela, por tipo de contador.
const ATRASO = {
  // conta+IP: igual ao v1 (não muda comportamento atual)
  contaIp: [0, 0, 30, 60, 120, 300, 600],
  // só conta (ataque distribuído): teto baixo anti-DoS contra o dono;
  // acima disso quem age é o risco/step-up, não travar a conta.
  conta: [0, 0, 0, 15, 30, 45, 60],
  // faixa de IP (spraying de uma rede): sobe rápido, teto 10 min.
  faixa: [0, 0, 30, 60, 180, 300, 600],
  // mesma senha tentada em várias contas (spraying clássico): idem.
  senha: [0, 0, 30, 60, 180, 300, 600],
};

function atraso(tipo, falhas) {
  const tabela = ATRASO[tipo] || ATRASO.contaIp;
  const n = Math.max(0, Math.floor(Number(falhas) || 0));
  if (n <= 0) return 0;
  return tabela[Math.min(n - 1, tabela.length - 1)];
}

// Faixa do IP: IPv4 /24 (a.b.c.0), IPv6 /64 (4 primeiros grupos).
// IP inválido/sem IP vira 'sem-ip' (contador próprio, sem punir todos).
function faixaIp(ip) {
  const s = String(ip || '').trim().toLowerCase();
  const v4 = s.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.\d{1,3}$/);
  if (v4) return `${v4[1]}.${v4[2]}.${v4[3]}.0/24`;
  if (s.includes(':')) {
    const grupos = s.split(':').filter(Boolean);
    if (grupos.length >= 2) return grupos.slice(0, 4).join(':') + '::/64';
  }
  return 'sem-ip';
}

function hmac(valor, segredo) {
  if (!segredo || String(segredo).length < 16) return '';
  return crypto.createHmac('sha256', String(segredo)).update(String(valor)).digest('hex');
}

// Chaves dos contadores (documentos login_contadores/{tipo}_{hash32}).
// senhaTentada: OPCIONAL e só entra se um dia o login passar pelo
// servidor via TLS; hoje o login é direto no Firebase e a senha NÃO
// deve ser enviada à API só para contar (ver INTEGRACAO.md, decisão).
// Sem segredo de servidor, contador de senha é recusado (hash sem
// chave de senha comum é quebrável offline — nunca gravar).
function chavesContadores({ email, ip, senhaTentada }, segredo) {
  const conta = String(email || '').trim().toLowerCase();
  const chaves = [
    { tipo: 'conta', id: 'conta_' + hmac('conta:' + conta, segredo).slice(0, 32) },
    { tipo: 'faixa', id: 'faixa_' + hmac('faixa:' + faixaIp(ip), segredo).slice(0, 32) },
  ].filter(c => c.id.length > c.tipo.length + 1);
  if (senhaTentada) {
    const h = hmac('senha-tentada:' + String(senhaTentada), segredo);
    if (h) chaves.push({ tipo: 'senha', id: 'senha_' + h.slice(0, 32) });
  }
  return chaves;
}

// Estado combinado: maior espera entre contadores, sempre temporária.
function esperaCombinada(docsPorTipo, agoraMs) {
  let aguardar = 0;
  for (const doc of Object.values(docsPorTipo || {})) {
    const ate = Number(doc?.bloqueadoAteMs) || 0;
    aguardar = Math.max(aguardar, Math.ceil((ate - agoraMs) / 1000));
  }
  return { permitido: aguardar <= 0, aguardarSegundos: Math.max(0, aguardar) };
}

function registrarFalhaContador(doc, tipo, agoraMs) {
  const ultima = Number(doc?.ultimaFalhaMs) || 0;
  const falhas = (agoraMs - ultima <= JANELA_MS ? Number(doc?.falhasNaJanela) || 0 : 0) + 1;
  const espera = atraso(tipo, falhas);
  return {
    tipo, falhasNaJanela: falhas,
    totalFalhas: (Number(doc?.totalFalhas) || 0) + 1,
    ultimaFalhaMs: agoraMs,
    bloqueadoAteMs: espera > 0 ? agoraMs + espera * 1000 : 0,
    atualizadoEmMs: agoraMs, expiraEmMs: agoraMs + RETENCAO_MS,
  };
}

// Risco do acesso (stuffing acerta de primeira: contador não pega).
// historico: { aparelhos:[hash], paises:[cc], horasHabituais:[0-23] }
// atual: { aparelhoHash, pais, horaLocal, falhasRecentes, senhaVazada }
// Retorna nivel baixo|medio|alto + motivos (sem dado cru).
function riscoAcesso(historico, atual) {
  const h = historico || {}; const a = atual || {};
  let pontos = 0; const motivos = [];
  const aparelhos = Array.isArray(h.aparelhos) ? h.aparelhos : [];
  if (a.aparelhoHash && aparelhos.length && !aparelhos.includes(a.aparelhoHash)) {
    pontos += 2; motivos.push('aparelho-novo');
  }
  const paises = Array.isArray(h.paises) ? h.paises : [];
  if (a.pais && paises.length && !paises.includes(a.pais)) {
    pontos += 3; motivos.push('pais-novo');
  }
  const horas = Array.isArray(h.horasHabituais) ? h.horasHabituais : [];
  if (horas.length >= 5 && Number.isInteger(a.horaLocal) && !horas.includes(a.horaLocal)) {
    pontos += 1; motivos.push('horario-atipico');
  }
  if (Number(a.falhasRecentes) >= 3) { pontos += 2; motivos.push('falhas-recentes'); }
  if (a.senhaVazada) { pontos += 4; motivos.push('senha-vazada'); }
  const nivel = pontos >= 5 ? 'alto' : pontos >= 2 ? 'medio' : 'baixo';
  // Step-up só com 2FA já cadastrado pelo usuário (opcional p/ o dono);
  // sem 2FA, risco alto vira aviso + troca de senha sugerida, não trava.
  return { nivel, pontos, motivos, pedirConfirmacaoExtra: nivel === 'alto' };
}

// Código de confirmação/recuperação: 6 dígitos, 10 min, uso único,
// invalida após 5 erros. O contador de erros é ÚNICO no servidor e
// atômico: gravar com Firestore commit { increments:{erros:1},
// currentDocument:{exists:true} } e reler — todas as rotas de
// identidade (login, recuperação, troca de e-mail) usam o MESMO doc
// login_codigos/{contaHash}, então trocar de rota não zera o contador.
const CODIGO = { digitos: 6, validadeMs: 10 * 60 * 1000, maxErros: 5 };

function estadoCodigo(doc, agoraMs) {
  if (!doc || !doc.codigoHash) return { valido: false, motivo: 'sem-codigo' };
  if (doc.usadoEmMs) return { valido: false, motivo: 'ja-usado' };
  if (Number(doc.erros) >= CODIGO.maxErros) return { valido: false, motivo: 'erros-demais' };
  if (agoraMs > Number(doc.expiraEmMs || 0)) return { valido: false, motivo: 'expirado' };
  return { valido: true, errosRestantes: CODIGO.maxErros - (Number(doc.erros) || 0) };
}

function hashCodigo(codigo, segredo) {
  return hmac('codigo:' + String(codigo || ''), segredo);
}

function codigoConfere(doc, codigo, segredo) {
  const esperado = String(doc?.codigoHash || '');
  const recebido = hashCodigo(codigo, segredo);
  if (!esperado || !recebido || esperado.length !== recebido.length) return false;
  return crypto.timingSafeEqual(Buffer.from(esperado), Buffer.from(recebido));
}

export {
  JANELA_MS, RETENCAO_MS, ATRASO, CODIGO,
  atraso, faixaIp, hmac, chavesContadores, esperaCombinada,
  registrarFalhaContador, riscoAcesso, estadoCodigo, hashCodigo, codigoConfere,
};
