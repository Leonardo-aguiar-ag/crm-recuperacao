(() => {
  const STAGES = [
    ['triagem', 'triagemCompletaEm'],
    ['proposta', 'propostaEnviadaEm'],
    ['documentos', 'documentosRecebidosEm'],
    ['venda', 'vendaEm'],
  ];
  const GOOGLE_STAGES = new Set(['triagem', 'proposta', 'venda']);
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
  // Consentimento especifico Google (espelho de lib/google-ads.js):
  // tupla completa + gclid; sem isso nada vai p/ fila offline.
  const G_FONTES = ['cookie-site', 'whatsapp-triagem', 'site-planos'];
  const G_VERSOES = ['google-cookie-v1-20261229', 'google-whatsapp-v1-20261229', 'google-planos-v1-20261229'];
  const hasGoogleConsent = (r) => Boolean(r)
    && r.googleConsentimento === true
    && !r.googleConsentimentoRevogadoEm
    && G_FONTES.includes(r.googleConsentimentoFonte)
    && G_VERSOES.includes(r.googleConsentimentoTextoVersao)
    && Number.isFinite(Date.parse(r.googleConsentimentoEm || ''))
    && /^[A-Za-z0-9._-]{10,255}$/.test(String(r.gclid || r.googleAds?.gclid || ''));

  async function postJson(url, token, body) {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
      keepalive: true,
    });
    return response.json().catch(() => ({ sent: false }));
  }

  // Apos salvar transicao: envia cada etapa nova uma vez (dedupe no
  // servidor/Meta/Google pelo id estavel). Fire-and-forget.
  // Payload minimo: so id+etapa. Servidor rele o documento gravado.
  window.crmNotificarVendaMeta = async (antes, depois) => {
    try {
      if (!depois) return { sent: false, reason: 'no_record' };
      const merged = { ...antes, ...depois };
      const novas = STAGES.filter(([stage, stamp]) =>
        (depois[stamp] && !antes?.[stamp])
        || (stage === 'venda' && isSale(depois) && !isSale(antes)));
      if (!novas.length) return { sent: false, reason: 'not_transition' };
      const user = window.firebase?.auth?.().currentUser;
      if (!user) return { sent: false, reason: 'not_logged' };
      const token = await user.getIdToken();
      const results = [];
      if (hasConsent(merged)) {
        for (const [stage] of novas) {
          results.push(await postJson('/api/meta-sale', token, { id: merged.id, stage }));
        }
      }
      // Google Ads offline: mesma transicao, so com gclid+consentimento.
      const googleResults = [];
      if (hasGoogleConsent(merged)) {
        for (const [stage] of novas.filter(([s]) => GOOGLE_STAGES.has(s))) {
          googleResults.push(await postJson('/api/google-ads-stage', token, { id: merged.id, stage }));
        }
      }
      // Venda fechada: fila de avaliacao pos-venda (aprovacao 1 clique,
      // nada e enviado sozinho; dedupe no servidor).
      let avaliacao = null;
      if (novas.some(([s]) => s === 'venda')
        && merged.avaliacaoPosVenda?.status !== 'enviado') {
        avaliacao = await postJson('/api/avaliacao-pos-venda', token,
          { op: 'enfileirar', id: merged.id }).catch(() => null);
      }
      if (!results.length && !googleResults.length && !avaliacao) {
        return { sent: false, reason: 'consent_required' };
      }
      return {
        sent: results.some((r) => r.sent) || googleResults.some((r) => r.sent),
        results, googleResults, avaliacao,
      };
    } catch (_) {
      return { sent: false, reason: 'request_failed' };
    }
  };
})();
