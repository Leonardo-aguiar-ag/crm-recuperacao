// Login do CRM — mensagens amigáveis e escolha popup x redirect.
// Nunca mostra código técnico cru nem revela qual e-mail está cadastrado.
(function (root, factory) {
  var api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.CRMLogin = api;
})(typeof globalThis !== 'undefined' ? globalThis : null, function () {
  'use strict';

  var MENSAGENS = {
    'auth/invalid-credential': 'E-mail ou senha não conferem. Confira os dados ou use "Entrar com Google" com a conta cadastrada no CRM.',
    'auth/wrong-password': 'E-mail ou senha não conferem. Confira os dados ou use "Entrar com Google" com a conta cadastrada no CRM.',
    'auth/user-not-found': 'E-mail ou senha não conferem. Confira os dados ou use "Entrar com Google" com a conta cadastrada no CRM.',
    'auth/invalid-email': 'Digite um e-mail válido.',
    'auth/user-disabled': 'E-mail ou senha não conferem. Confira os dados ou use "Entrar com Google" com a conta cadastrada no CRM.',
    'auth/too-many-requests': 'Muitas tentativas seguidas. Aguarde alguns minutos e tente de novo.',
    'auth/network-request-failed': 'Sem conexão com o servidor de login. Confira sua internet e tente de novo.',
    'auth/popup-blocked': 'O navegador bloqueou a janela do Google. Vou tentar de outro jeito…',
    'auth/popup-closed-by-user': 'A janela do Google foi fechada antes de concluir. Toque em "Entrar com Google" e escolha a conta cadastrada.',
    'auth/cancelled-popup-request': 'A janela do Google foi fechada antes de concluir. Toque em "Entrar com Google" e escolha a conta cadastrada.',
    'auth/operation-not-supported-in-this-environment': 'Este navegador não abre a janela do Google. Vou redirecionar para concluir o login…',
    'auth/unauthorized-domain': 'Este endereço não está autorizado para login. Abra o CRM pelo endereço oficial.',
    'auth/account-exists-with-different-credential': 'Sua conta do CRM já existe com e-mail e senha. Digite sua senha abaixo e toque em Entrar uma única vez para vincular o Google a ela.',
    'auth/multi-factor-auth-required': 'Este login exige o segundo fator. Digite o código do aplicativo autenticador.',
    'auth/invalid-verification-code': 'Código do autenticador inválido. Confira e tente de novo.',
    'auth/admin-restricted-operation': 'O cadastro direto está fechado. Use a aba "Solicitar acesso": sua solicitação fica pendente até o Leonardo aprovar.',
    'auth/email-already-in-use': 'Este e-mail já tem conta. Entre com e-mail e senha ou toque em "Esqueci minha senha".',
    'auth/weak-password': 'Senha muito fraca. Use pelo menos 8 caracteres.',
    'auth/operation-not-allowed': 'Este método de login não está ativado. Use e-mail/senha ou "Entrar com Google" com a conta cadastrada.',
    'auth/internal-error': 'O login Google não concluiu neste navegador. Toque em "Entrar com Google" de novo ou entre com e-mail e senha.',
    'auth/firebase-app-check-token-is-invalid': 'A verificação de segurança do CRM falhou neste navegador. Feche e abra o CRM pelo endereço oficial e tente de novo.',
    'auth/app-check-token-is-invalid': 'A verificação de segurança do CRM falhou neste navegador. Feche e abra o CRM pelo endereço oficial e tente de novo.',
  };

  function mensagemErroLogin(error) {
    var code = error && error.code;
    var base = MENSAGENS[code] ||
      'Não foi possível concluir o login agora. Confira os dados ou use "Entrar com Google" com a conta cadastrada no CRM.';
    // Código discreto para diagnóstico (sem dado pessoal): sem ele, todo
    // erro do Google virava a mesma mensagem genérica e não dava para
    // distinguir popup bloqueado, domínio ou conta errada.
    // Exceção: erros de credencial ficam idênticos entre si (não revelar
    // se o e-mail existe); neles o código não aparece.
    var SEM_CODIGO = ['auth/invalid-credential', 'auth/wrong-password', 'auth/user-not-found', 'auth/user-disabled', 'auth/admin-restricted-operation', 'auth/email-already-in-use', 'auth/weak-password'];
    if (SEM_CODIGO.indexOf(code) >= 0) return base;
    var codigo = codigoDiagnostico(error);
    if (codigo === 'sem-codigo') return base;
    var detalhe = detalheSeguroErro(error);
    return base + ' (código: ' + codigo + (detalhe ? '; detalhe: ' + detalhe : '') + ')';
  }

  // Login Google usa signInWithRedirect como caminho principal desde
  // 17/12/2026 (popup bloqueado no Brave/ambiente com
  // auth/internal-error, mesmo first-party). deveUsarRedirect fica
  // apenas como registro dos erros em que popup nunca funciona;
  // nenhum fluxo atual abre popup para o primeiro fator Google.
  var REDIRECT_CODES = [
    'auth/popup-blocked',
    'auth/operation-not-supported-in-this-environment',
    'auth/web-storage-unsupported',
    'auth/internal-error',
  ];
  function deveUsarRedirect(error) {
    return REDIRECT_CODES.indexOf(error && error.code) >= 0;
  }

  // Navegadores embutidos (WhatsApp/Instagram/Facebook) costumam bloquear
  // popup e até o OAuth do Google: vai direto de redirect.
  function navegadorEmbutido(userAgent) {
    return /WhatsApp|Instagram|FBAN|FBAV|FB_IAB|Line\/|MicroMessenger/i.test(String(userAgent || ''));
  }

  // CRM bloqueado só para o dono: só entra quem já tem perfil cadastrado
  // (usuarios/{uid} criado previamente). Conta sem perfil é recusada e
  // deslogada na hora, sem mostrar nenhum dado.
  var MENSAGEM_SEM_ACESSO = 'Esta conta não tem acesso ao CRM. Toque em "Entrar com Google" e escolha a sua conta pessoal cadastrada.';
  function acessoPermitido(perfilExiste) { return perfilExiste === true; }

  // Falha de verificação de segurança (App Check/regras) NÃO é conta errada:
  // o dono não pode ser deslogado por isso. Só perfil confirmado inexistente
  // (leitura concluída, documento ausente) recusa e desloga o estranho.
  var MENSAGEM_VERIFICACAO = 'A verificação de segurança do CRM falhou neste navegador e não consegui confirmar seu acesso. Toque em "Limpar cache e tentar de novo"; se persistir, abra o CRM pelo endereço oficial no Chrome.';
  function classificarAcesso(perfilExiste, erroCode) {
    if (erroCode) return 'verificacao';
    return perfilExiste === true ? 'permitido' : 'sem-acesso';
  }
  // Detalhe seguro do erro (e.message) para fechar causa sem expor
  // token, e-mail ou URL: só letras/números/espaço e pontuação curta.
  function detalheSeguroErro(error) {
    // A mensagem padrao do SDK ("Firebase: Error (auth/internal-error).")
    // nao diz nada; o detalhe util vem do servidor em
    // customData._tokenResponse.error.message (ex.: INVALID_IDP_RESPONSE,
    // MISSING_INITIAL_STATE) ou do nome do erro. Sem isso o teste ao vivo
    // de 17/12 nao mostrou detalhe nenhum e a causa ficou aberta.
    var bruto = '';
    try {
      var cd = error && error.customData;
      var tr = cd && cd._tokenResponse;
      bruto = (tr && tr.error && tr.error.message) || (cd && cd.message) || '';
    } catch (e) { bruto = ''; }
    if (!bruto) bruto = error && error.message ? String(error.message) : '';
    var msg = String(bruto).replace(/Firebase:\s*Error\s*\([^)]*\)\.?/i, '').trim();
    if (!msg && error && error.name && error.name !== 'Error') msg = String(error.name);
    if (!msg) return 'sem-detalhe-do-servidor';
    msg = msg.slice(0, 120);
    if (/[@]|https?:|bearer|(access_token|refresh_token|id_token)=/i.test(msg)) return 'detalhe-omitido';
    return /^[A-Za-z0-9 ,.;:_\/()'-]+$/.test(msg) ? msg : 'detalhe-omitido';
  }
  // Código discreto para diagnóstico, sem dado pessoal.
  function codigoDiagnostico(error) {
    var code = error && error.code ? String(error.code) : '';
    return /^[a-z0-9/_-]{1,60}$/i.test(code) ? code : 'sem-codigo';
  }

  // Diagnóstico discreto distinguindo as três causas, com status do token.
  // tokenStatus: 'ok' | 'ausente' | 'erro' | 'timeout' | 'desconhecido'
  function diagnosticoAcesso(perfilExiste, erroCode, tokenStatus) {
    var token = ['ok','ausente','erro','timeout'].indexOf(tokenStatus) >= 0 ? tokenStatus : 'desconhecido';
    if (token !== 'ok' && token !== 'desconhecido') return { tipo: 'token-ausente', rotulo: 'token de segurança ' + token };
    if (erroCode === 'permission-denied') return { tipo: 'regra-negou', rotulo: 'token ok, acesso negado pela regra (permission-denied)' };
    if (erroCode) return { tipo: 'verificacao', rotulo: 'token ' + token + ', erro ' + codigoDiagnostico({ code: erroCode }) };
    if (perfilExiste === true) return { tipo: 'permitido', rotulo: 'token ' + token + ', perfil encontrado' };
    return { tipo: 'sem-perfil', rotulo: 'token ' + token + ', perfil não encontrado' };
  }


  // Atraso local progressivo por conta neste navegador (complemento do
  // limite conta+IP do servidor e do auth/too-many-requests do Firebase).
  // Teto de 10 min e janela de 15 min: nunca trava ninguém em definitivo.
  var ATRASOS_SEG = [0, 0, 30, 60, 120, 300, 600];
  function atrasoLocalSegundos(falhas) {
    var n = Math.max(0, Math.floor(Number(falhas) || 0));
    if (n <= 0) return 0;
    return ATRASOS_SEG[Math.min(n - 1, ATRASOS_SEG.length - 1)];
  }
  // estado: {falhas, ultimaFalhaMs, bloqueadoAteMs} | null
  function registrarFalhaLocal(estado, agoraMs) {
    var anterior = estado && (agoraMs - (Number(estado.ultimaFalhaMs) || 0) <= 15 * 60 * 1000)
      ? Math.floor(Number(estado.falhas) || 0) : 0;
    var falhas = anterior + 1;
    var atraso = atrasoLocalSegundos(falhas);
    return { falhas: falhas, ultimaFalhaMs: agoraMs, bloqueadoAteMs: atraso > 0 ? agoraMs + atraso * 1000 : 0 };
  }
  function aguardarLocalSegundos(estado, agoraMs) {
    if (!estado) return 0;
    return Math.max(0, Math.ceil(((Number(estado.bloqueadoAteMs) || 0) - agoraMs) / 1000));
  }
  function mensagemAguardar(segundos) {
    var s = Math.max(1, Math.ceil(Number(segundos) || 0));
    if (s < 60) return 'Muitas tentativas seguidas. Aguarde ' + s + ' segundo' + (s > 1 ? 's' : '') + ' e tente de novo.';
    var m = Math.ceil(s / 60);
    return 'Muitas tentativas seguidas. Aguarde ' + m + ' minuto' + (m > 1 ? 's' : '') + ' e tente de novo.';
  }

  return { atrasoLocalSegundos: atrasoLocalSegundos, registrarFalhaLocal: registrarFalhaLocal, aguardarLocalSegundos: aguardarLocalSegundos, mensagemAguardar: mensagemAguardar, mensagemErroLogin: mensagemErroLogin, deveUsarRedirect: deveUsarRedirect, navegadorEmbutido: navegadorEmbutido, acessoPermitido: acessoPermitido, MENSAGEM_SEM_ACESSO: MENSAGEM_SEM_ACESSO, MENSAGEM_VERIFICACAO: MENSAGEM_VERIFICACAO, classificarAcesso: classificarAcesso, codigoDiagnostico: codigoDiagnostico, detalheSeguroErro: detalheSeguroErro, diagnosticoAcesso: diagnosticoAcesso };
});
