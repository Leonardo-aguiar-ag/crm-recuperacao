// Checagem de senha vazada (credential stuffing) — k-anonymity HIBP.
// A senha NUNCA sai do navegador: só os 5 primeiros caracteres do
// SHA-1 vão para api.pwnedpasswords.com/range/{prefixo}; a comparação
// do restante do hash é local. Usar no cadastro, na troca de senha e,
// como sinal de risco (sem bloquear sozinho), no login.
// Falha de rede = null (não trava o dono; risco segue pelos outros sinais).
(function () {
  async function sha1Hex(texto) {
    const buf = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(texto));
    return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('').toUpperCase();
  }

  // Retorna: numero de vazamentos (0 = nao encontrada) ou null se nao deu.
  async function vezesVazada(senha) {
    if (!senha) return null;
    try {
      const hash = await sha1Hex(String(senha));
      const prefixo = hash.slice(0, 5);
      const resto = hash.slice(5);
      const resp = await fetch('https://api.pwnedpasswords.com/range/' + prefixo, {
        headers: { 'Add-Padding': 'true' },
        signal: AbortSignal.timeout ? AbortSignal.timeout(3000) : undefined,
      });
      if (!resp.ok) return null;
      const linhas = (await resp.text()).split('\n');
      for (const linha of linhas) {
        const [sufixo, contagem] = linha.trim().split(':');
        if (sufixo === resto) return Number(contagem) || 0;
      }
      return 0;
    } catch { return null; }
  }

  // Cadastro/troca: bloquear senha vazada com mensagem clara.
  // Login: apenas sinal de risco (quem acerta com senha vazada pode ser
  // o dono; pedir confirmacao extra se houver 2FA, sugerir troca).
  async function avaliar(senha, contexto) {
    const vezes = await vezesVazada(senha);
    if (vezes === null) return { ok: true, vazada: null };
    if (vezes > 0 && contexto !== 'login') {
      return {
        ok: false, vazada: vezes,
        mensagem: 'Essa senha já apareceu em vazamentos conhecidos. Escolha outra senha, diferente das que você usa em outros sites.',
      };
    }
    return { ok: true, vazada: vezes, sugerirTroca: vezes > 0 };
  }

  window.CrmSenhaVazada = { vezesVazada, avaliar };
})();
