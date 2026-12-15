// Mensagens de erro amigáveis do CRM (15/12/2026).
// Nunca mostra texto técnico cru (Firebase/inglês) ao usuário: o detalhe
// fica no console de quem chamou. Mensagens próprias já em português
// (validações da tela) são preservadas.
(function (root, factory) {
  var api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) {
    root.CRMErros = api;
    root.mensagemErroAmigavel = api.mensagemErroAmigavel;
  }
})(typeof globalThis !== 'undefined' ? globalThis : null, function () {
  'use strict';

  var POR_CODIGO = {
    'permission-denied': 'Acesso recusado. Atualize a página e tente de novo; se continuar, confira se está logado com a sua conta.',
    'unauthenticated': 'Sua sessão expirou. Faça login de novo para continuar.',
    'unavailable': 'Serviço indisponível ou sem conexão. Confira sua internet e tente de novo em instantes.',
    'network-request-failed': 'Sem conexão com o servidor. Confira sua internet e tente de novo.',
    'not-found': 'Registro não encontrado. Ele pode ter sido removido; atualize a página.',
    'already-exists': 'Esse registro já existe.',
    'invalid-argument': 'Algum dado informado não é válido. Confira os campos e tente de novo.',
    'failed-precondition': 'Falta uma configuração no servidor para concluir. Tente de novo em instantes.',
    'resource-exhausted': 'Limite de uso atingido por agora. Aguarde alguns minutos e tente de novo.',
    'deadline-exceeded': 'A operação demorou demais e foi interrompida. Tente de novo.',
    'cancelled': 'Operação cancelada.',
    'aborted': 'A operação foi interrompida por conflito com outra alteração. Tente de novo.',
    'data-loss': 'Não foi possível concluir por um problema nos dados. Tente de novo.',
    'internal': 'Algo falhou no servidor. Tente de novo em instantes.',
    'unknown': 'Algo não saiu como esperado. Tente de novo em instantes.',
  };

  var PADROES = [
    [/permission|insufficient permissions|unauthorized|forbidden/i, POR_CODIGO['permission-denied']],
    [/unauthenticated|session expired|token.*expired/i, POR_CODIGO['unauthenticated']],
    [/network|fetch|offline|connection|timeout|timed out/i, POR_CODIGO['unavailable']],
    [/not[ -]?found|no document/i, POR_CODIGO['not-found']],
    [/already exists|duplicate/i, POR_CODIGO['already-exists']],
    [/invalid|validation|required field/i, POR_CODIGO['invalid-argument']],
    [/quota|rate limit|too many/i, POR_CODIGO['resource-exhausted']],
    [/app[ -]?check|recaptcha/i, 'A verificação de segurança do aplicativo bloqueou a operação. Atualize a página e tente de novo.'],
  ];

  // Mensagem própria da tela, já em português: preserva como está.
  function pareceAmigavel(texto) {
    if (!texto || texto.length > 220) return false;
    if (/[ãõçáéíóúâêôà]/i.test(texto)) return true;
    return /^(Não|Erro ao|Confira|Digite|Informe|Mínimo|Selecione|Preencha|Aguarde|Registro|Esse|Essa|Este|Esta|Falta|Algo|Sua|Seu|Acesso|Sem conexão|Limite|Operação|Marque|Confirme|Digite ZERAR)/.test(texto);
  }

  function mensagemErroAmigavel(error, contexto) {
    var codigo = error && typeof error.code === 'string' ? error.code.replace(/^firestore\//, '') : '';
    if (codigo && POR_CODIGO[codigo]) return POR_CODIGO[codigo];
    var texto = error && error.message ? String(error.message) : (typeof error === 'string' ? error : '');
    for (var i = 0; i < PADROES.length; i += 1) {
      if (PADROES[i][0].test(texto) || PADROES[i][0].test(codigo)) return PADROES[i][1];
    }
    if (pareceAmigavel(texto)) return texto;
    return contexto
      ? 'Não foi possível ' + contexto + ' agora. Tente de novo em instantes.'
      : 'Algo não saiu como esperado. Tente de novo em instantes.';
  }

  return { mensagemErroAmigavel: mensagemErroAmigavel, POR_CODIGO: POR_CODIGO };
});
