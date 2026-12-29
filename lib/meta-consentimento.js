// Consentimento especifico p/ compartilhar sinal de etapa com a Meta
// (CRM -> CAPI). Consentimento LGPD generico do atendimento NAO autoriza.
//
// Tupla registrada na ficha (lead e cliente):
//   metaConsentimento              true (sim) | false (nao/revogou)
//   metaConsentimentoEm            ISO da decisao
//   metaConsentimentoFonte         'whatsapp-triagem' | 'cookie-site'
//   metaConsentimentoTextoVersao   versao do aviso aceito/recusado
//   metaConsentimentoRevogadoEm    ISO da revogacao ('' quando sim)
//
// Regras:
// - sim so vale com tupla completa e valida (fonte/versao conhecidas,
//   data valida). Tupla incompleta/forjada nunca autoriza envio.
// - nao/revogacao (false) barra sempre, inclusive cookie aceito antes.
// - campo ausente = nao perguntado: nao autoriza e nao apaga decisao
//   anterior em salvamento parcial.
export const META_CONSENTIMENTO_TEXTO_VERSAO = 'meta-whatsapp-v1-20261228';
export const META_CONSENTIMENTO_COOKIE_VERSAO = 'cookie-site-v1-20261228';
export const META_CONSENTIMENTO_FONTES = ['whatsapp-triagem', 'cookie-site'];
export const META_CONSENTIMENTO_VERSOES = [
  META_CONSENTIMENTO_TEXTO_VERSAO,
  META_CONSENTIMENTO_COOKIE_VERSAO,
];
export const META_CONSENTIMENTO_CAMPOS = [
  'metaConsentimento', 'metaConsentimentoEm', 'metaConsentimentoFonte',
  'metaConsentimentoTextoVersao', 'metaConsentimentoRevogadoEm',
];

const clean = (v, max = 80) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

export function metaConsentimentoDataValida(v) {
  const s = clean(v, 40);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:?\d{2})?$/.test(s)) return '';
  const t = Date.parse(s);
  if (!Number.isFinite(t)) return '';
  // Data futura alem de tolerancia de relogio nao e evidencia valida.
  if (t > Date.now() + 24 * 3600 * 1000) return '';
  return new Date(t).toISOString();
}

export function metaConsentimentoTuplaValida(record = {}) {
  return META_CONSENTIMENTO_FONTES.includes(clean(record.metaConsentimentoFonte, 40))
    && META_CONSENTIMENTO_VERSOES.includes(clean(record.metaConsentimentoTextoVersao, 60))
    && Boolean(metaConsentimentoDataValida(record.metaConsentimentoEm));
}

export function hasMetaConsent(record = {}) {
  if (record.metaConsentimento === false) return false; // nao/revogou: barra tudo
  if (record.metaConsentimento === true) return metaConsentimentoTuplaValida(record);
  // Sem decisao registrada na ficha: cookie aceito no site (banner cobre
  // Meta) autoriza; LGPD generico do atendimento, nao.
  return clean(record.cookie_consent, 20).toLowerCase() === 'accepted'
    || clean(record.cookieConsent, 20).toLowerCase() === 'accepted';
}

// Patch de servidor a partir do payload + documento existente.
// Retorna {} quando o payload nao traz decisao (preserva o gravado) ou
// quando traz "sim" sem tupla completa (nunca inventa consentimento e
// nunca derruba uma revogacao anterior com payload incompleto).
export function patchMetaConsentimento(dados, existente = {}, agoraIso = new Date().toISOString()) {
  if (!dados || typeof dados !== 'object') return {};
  if (dados.metaConsentimento !== true && dados.metaConsentimento !== false) return {};
  const em = metaConsentimentoDataValida(dados.metaConsentimentoEm) || agoraIso;
  const fonte = META_CONSENTIMENTO_FONTES.includes(clean(dados.metaConsentimentoFonte, 40))
    ? clean(dados.metaConsentimentoFonte, 40) : '';
  const versao = META_CONSENTIMENTO_VERSOES.includes(clean(dados.metaConsentimentoTextoVersao, 60))
    ? clean(dados.metaConsentimentoTextoVersao, 60) : '';
  if (dados.metaConsentimento === true) {
    if (!fonte || !versao || !metaConsentimentoDataValida(dados.metaConsentimentoEm)) return {};
    return {
      metaConsentimento: true,
      metaConsentimentoEm: em,
      metaConsentimentoFonte: fonte,
      metaConsentimentoTextoVersao: versao,
      metaConsentimentoRevogadoEm: '',
    };
  }
  // Nao/revogacao sempre grava e barra, mesmo sem tupla completa: o
  // metadado que falta vem do registro anterior ou do aviso vigente.
  return {
    metaConsentimento: false,
    metaConsentimentoEm: em,
    metaConsentimentoFonte: fonte
      || (META_CONSENTIMENTO_FONTES.includes(clean(existente?.metaConsentimentoFonte, 40))
        ? clean(existente.metaConsentimentoFonte, 40) : 'whatsapp-triagem'),
    metaConsentimentoTextoVersao: versao
      || (META_CONSENTIMENTO_VERSOES.includes(clean(existente?.metaConsentimentoTextoVersao, 60))
        ? clean(existente.metaConsentimentoTextoVersao, 60) : META_CONSENTIMENTO_TEXTO_VERSAO),
    metaConsentimentoRevogadoEm: em,
  };
}

// Sanitiza a tupla dentro de um objeto ja copiado por allowlist
// generica (registro): "sim" incompleto sai (preserva o gravado na
// escrita parcial); metadado invalido sai; "nao" fica.
export function sanitizarMetaConsentimento(out) {
  if (!out || typeof out !== 'object') return out;
  const patch = patchMetaConsentimento(out, {}, new Date().toISOString());
  for (const campo of META_CONSENTIMENTO_CAMPOS) delete out[campo];
  return Object.assign(out, patch);
}
