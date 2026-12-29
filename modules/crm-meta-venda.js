(() => {
  const STAGES = [
    ['triagem', 'triagemCompletaEm'],
    ['proposta', 'propostaEnviadaEm'],
    ['documentos', 'documentosRecebidosEm'],
    ['venda', 'vendaEm'],
  ];
  const SALE = new Set(['convertido', 'implantado', 'vendido']);
  const isSale = (r) => SALE.has(String(r?.status || '').trim().toLowerCase());
  // Consentimento especifico Meta: cookie aceito ou metaConsentimento.
  // LGPD generico do atendimento nao autoriza compartilhar com a Meta.
  const hasConsent = (r) => r?.metaConsentimento !== false && (r?.metaConsentimento === true
    || String(r?.cookie_consent || r?.cookieConsent || '').toLowerCase() === 'accepted');

  // Apos salvar transicao: envia cada etapa nova uma vez (dedupe no
  // servidor/Meta pelo event_id estavel). Fire-and-forget.
  window.crmNotificarVendaMeta = async (antes, depois) => {
    try {
      if (!depois) return { sent: false, reason: 'no_record' };
      const merged = { ...antes, ...depois };
      if (!hasConsent(merged)) return { sent: false, reason: 'consent_required' };
      const novas = STAGES.filter(([stage, stamp]) =>
        (depois[stamp] && !antes?.[stamp])
        || (stage === 'venda' && isSale(depois) && !isSale(antes)));
      if (!novas.length) return { sent: false, reason: 'not_transition' };
      const user = window.firebase?.auth?.().currentUser;
      if (!user) return { sent: false, reason: 'not_logged' };
      const token = await user.getIdToken();
      // Payload minimo: so id+etapa. Servidor rele o documento gravado.
      const base = { id: merged.id };
      const results = [];
      for (const [stage] of novas) {
        const response = await fetch('/api/meta-sale', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({ ...base, stage }),
          keepalive: true,
        });
        results.push(await response.json().catch(() => ({ sent: false, stage })));
      }
      return { sent: results.some((r) => r.sent), results };
    } catch (_) {
      return { sent: false, reason: 'request_failed' };
    }
  };
})();
