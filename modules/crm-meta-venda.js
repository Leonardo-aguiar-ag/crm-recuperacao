(() => {
  const STAGES = [
    ['triagem', 'triagemCompletaEm'],
    ['proposta', 'propostaEnviadaEm'],
    ['documentos', 'documentosRecebidosEm'],
    ['venda', 'vendaEm'],
  ];
  const SALE = new Set(['convertido', 'implantado', 'vendido']);
  const isSale = (r) => SALE.has(String(r?.status || '').trim().toLowerCase());
  // Consentimento especifico Meta (espelho de lib/meta-consentimento.js):
  // sim so com tupla completa (data/fonte/versao conhecidas) ou cookie
  // aceito sem decisao contraria; nao/revogacao barra tudo. LGPD
  // generico do atendimento nao autoriza compartilhar com a Meta.
  const FONTES = ['whatsapp-triagem', 'cookie-site'];
  const VERSOES = ['meta-whatsapp-v1-20261228', 'cookie-site-v1-20261228'];
  const hasConsent = (r) => {
    if (!r || r.metaConsentimento === false) return false;
    if (r.metaConsentimento === true) {
      return FONTES.includes(r.metaConsentimentoFonte)
        && VERSOES.includes(r.metaConsentimentoTextoVersao)
        && Number.isFinite(Date.parse(r.metaConsentimentoEm || ''));
    }
    return String(r.cookie_consent || r.cookieConsent || '').toLowerCase() === 'accepted';
  };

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
