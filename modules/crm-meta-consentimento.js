/* Consentimento Meta na triagem do WhatsApp (28/12/2026).
   Campo organizado na ficha do lead e do cliente: sim/nao, data,
   fonte 'whatsapp-triagem' e versao do aviso. Sem sim registrado
   (tupla completa) nada e enviado a Meta; nao/revogacao barra mesmo
   com cookie aceito antes. Playbook: docs/META-CONSENTIMENTO-WHATSAPP.md */
(() => {
  const TEXTO_VERSAO = 'meta-whatsapp-v1-20261228';
  const FONTE = 'whatsapp-triagem';
  const AVISO = 'Pra melhorar os anúncios e não te mostrar propaganda à toa, '
    + 'posso compartilhar com a Meta só um sinal de que você avançou nas etapas '
    + 'do atendimento (triagem, proposta, documentos e fechamento), junto com '
    + 'seu telefone/e-mail de forma codificada e, se fechar, o valor? Não vai '
    + 'plano, dado de saúde nem documento. Responde SIM ou NÃO — o atendimento '
    + 'continua igual dos dois jeitos, e você pode revogar quando quiser.';

  const valorDoRegistro = (r) => (r?.metaConsentimento === true ? 'sim'
    : r?.metaConsentimento === false ? 'nao' : '');

  // valor: '' (nao perguntado) | 'sim' | 'nao'. Mesma decisao ja gravada
  // preserva data/fonte/versao originais (ex.: lead vinculado a proposta
  // nova, ou salvar a ficha sem mexer no campo). '' nunca apaga decisao
  // anterior — revogacao so sai com um SIM novo e explicito.
  function montar(valor, antigo, agoraIso) {
    const agora = agoraIso || new Date().toISOString();
    if (valor !== 'sim' && valor !== 'nao') {
      return antigo && typeof antigo.metaConsentimento === 'boolean'
        ? {
          metaConsentimento: antigo.metaConsentimento,
          metaConsentimentoEm: antigo.metaConsentimentoEm || '',
          metaConsentimentoFonte: antigo.metaConsentimentoFonte || '',
          metaConsentimentoTextoVersao: antigo.metaConsentimentoTextoVersao || '',
          metaConsentimentoRevogadoEm: antigo.metaConsentimentoRevogadoEm || '',
        }
        : {};
    }
    const decisao = valor === 'sim';
    if (antigo && antigo.metaConsentimento === decisao
      && antigo.metaConsentimentoEm && antigo.metaConsentimentoFonte
      && antigo.metaConsentimentoTextoVersao) {
      return {
        metaConsentimento: decisao,
        metaConsentimentoEm: antigo.metaConsentimentoEm,
        metaConsentimentoFonte: antigo.metaConsentimentoFonte,
        metaConsentimentoTextoVersao: antigo.metaConsentimentoTextoVersao,
        metaConsentimentoRevogadoEm: decisao ? '' : (antigo.metaConsentimentoRevogadoEm || antigo.metaConsentimentoEm),
      };
    }
    return {
      metaConsentimento: decisao,
      metaConsentimentoEm: agora,
      metaConsentimentoFonte: FONTE,
      metaConsentimentoTextoVersao: TEXTO_VERSAO,
      metaConsentimentoRevogadoEm: decisao ? '' : agora,
    };
  }

  function dataBr(iso) {
    const t = Date.parse(iso || '');
    return Number.isFinite(t)
      ? new Date(t).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })
      : '';
  }

  function rotuloInfo(r) {
    if (!r || typeof r.metaConsentimento !== 'boolean') {
      return 'Não perguntado ainda — sem registro, nenhum sinal é enviado à Meta.';
    }
    const partes = [
      r.metaConsentimento ? 'Sim, autorizou' : 'Não autorizou / revogou',
      dataBr(r.metaConsentimentoEm),
      r.metaConsentimentoFonte === 'cookie-site' ? 'fonte: cookie do site'
        : r.metaConsentimentoFonte === FONTE ? 'fonte: triagem no WhatsApp' : '',
      r.metaConsentimentoTextoVersao ? 'aviso ' + r.metaConsentimentoTextoVersao : '',
    ].filter(Boolean);
    return partes.join(' · ')
      + (r.metaConsentimento ? '.' : '. Envio à Meta barrado.');
  }

  // prefixo 'novoLead' (modal do lead) ou 'c' (ficha do cliente).
  function preencher(prefixo, registro) {
    const sel = document.getElementById(prefixo + 'MetaConsentimento');
    if (sel) sel.value = valorDoRegistro(registro);
    const info = document.getElementById(prefixo + 'MetaConsentimentoInfo');
    if (info) info.textContent = rotuloInfo(registro);
  }

  async function copiarAviso() {
    try {
      await navigator.clipboard.writeText(AVISO);
      window.showToast?.('Aviso copiado. Cole no WhatsApp e registre SIM ou NÃO na ficha.', 'success');
    } catch (_) {
      window.showToast?.('Não consegui copiar. O aviso está em docs/META-CONSENTIMENTO-WHATSAPP.md.', 'warning');
    }
  }

  window.crmMetaConsentimento = {
    TEXTO_VERSAO, FONTE, AVISO, valorDoRegistro, montar, rotuloInfo, preencher, copiarAviso,
  };
})();
