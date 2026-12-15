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
    'auth/user-disabled': 'Este acesso está desativado. Fale com o administrador do CRM.',
    'auth/too-many-requests': 'Muitas tentativas seguidas. Aguarde alguns minutos e tente de novo.',
    'auth/network-request-failed': 'Sem conexão com o servidor de login. Confira sua internet e tente de novo.',
    'auth/popup-blocked': 'O navegador bloqueou a janela do Google. Vou tentar de outro jeito…',
    'auth/popup-closed-by-user': 'A janela do Google foi fechada antes de concluir. Toque em "Entrar com Google" e escolha a conta cadastrada.',
    'auth/cancelled-popup-request': 'A janela do Google foi fechada antes de concluir. Toque em "Entrar com Google" e escolha a conta cadastrada.',
    'auth/operation-not-supported-in-this-environment': 'Este navegador não abre a janela do Google. Vou redirecionar para concluir o login…',
    'auth/unauthorized-domain': 'Este endereço não está autorizado para login. Abra o CRM pelo endereço oficial.',
    'auth/account-exists-with-different-credential': 'Esta conta já entra por outro método. Use o método original de cadastro.',
    'auth/multi-factor-auth-required': 'Este login exige o segundo fator. Digite o código do aplicativo autenticador.',
    'auth/invalid-verification-code': 'Código do autenticador inválido. Confira e tente de novo.',
    'auth/operation-not-allowed': 'Este método de login não está ativado. Use e-mail/senha ou "Entrar com Google" com a conta cadastrada.',
    'auth/internal-error': 'Não foi possível concluir o login agora. Confira se está usando a conta cadastrada no CRM ou toque em "Entrar com Google".',
  };

  function mensagemErroLogin(error) {
    var code = error && error.code;
    return MENSAGENS[code] ||
      'Não foi possível concluir o login agora. Confira os dados ou use "Entrar com Google" com a conta cadastrada no CRM.';
  }

  // Erros de popup que devem cair para redirect (celular, navegador embutido).
  var REDIRECT_CODES = [
    'auth/popup-blocked',
    'auth/operation-not-supported-in-this-environment',
    'auth/web-storage-unsupported',
  ];
  function deveUsarRedirect(error) {
    return REDIRECT_CODES.indexOf(error && error.code) >= 0;
  }

  // Navegadores embutidos (WhatsApp/Instagram/Facebook) costumam bloquear
  // popup e até o OAuth do Google: vai direto de redirect.
  function navegadorEmbutido(userAgent) {
    return /WhatsApp|Instagram|FBAN|FBAV|FB_IAB|Line\/|MicroMessenger/i.test(String(userAgent || ''));
  }

  return { mensagemErroLogin: mensagemErroLogin, deveUsarRedirect: deveUsarRedirect, navegadorEmbutido: navegadorEmbutido };
});
