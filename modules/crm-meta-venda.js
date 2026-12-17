(() => {
  const SALE = new Set(['convertido', 'implantado', 'vendido']);
  const isSale = (r) => SALE.has(String(r?.status || '').trim().toLowerCase());
  const hasConsent = (r) => r?.consentimentoLgpd === true || r?.metaConsentimento === true
    || String(r?.consentimento_lgpd || '').toLowerCase() === 'sim'
    || String(r?.cookie_consent || r?.cookieConsent || '').toLowerCase() === 'accepted';

  // Chamada após salvar transição para Implantado/Vendido/Convertido.
  // Fire-and-forget: falha aqui nunca bloqueia o salvamento no CRM.
  // Sem consentimento registrado ou sem token no servidor, nada é enviado.
  window.crmNotificarVendaMeta = async (antes, depois) => {
    try {
      if (!depois || !isSale(depois) || isSale(antes)) return { sent: false, reason: 'not_transition' };
      if (!hasConsent(depois) && !hasConsent(antes)) return { sent: false, reason: 'consent_required' };
      const user = window.firebase?.auth?.().currentUser;
      if (!user) return { sent: false, reason: 'not_logged' };
      const token = await user.getIdToken();
      const valor = typeof window._getValorEfetivo === 'function' ? window._getValorEfetivo(depois) : depois.valor;
      const response = await fetch('/api/meta-sale', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ ...antes, ...depois, valor }),
        keepalive: true,
      });
      return await response.json().catch(() => ({ sent: false }));
    } catch (_) {
      return { sent: false, reason: 'request_failed' };
    }
  };
})();
