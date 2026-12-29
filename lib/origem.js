// Origem estruturada de lead/cliente (pacote 1-11, item 11, 22/12/2026).
// Campos canonicos gravados no documento:
//   origem       ex.: 'Tráfego Pago' | 'Google' | 'Site Hapvida' | texto livre do formulario
//   campanha     codigo da campanha (SM1/OF1/LEAD1/SITE1/RMKT1/AMP1) ou ''
//   codigoOrigem mesmo codigo, nome explicito p/ relatorio/filtro
//   origemEvidencia de onde veio a inferencia (campo/etiqueta/observacao)
// Regra de ouro: sem evidencia, nao inventa. Codigo so entra se aparecer
// como token isolado num campo de codigo, etiqueta ou observacao;
// 'Cliente Tráfego pago' sem codigo vira origem Tráfego Pago sem campanha;
// Google so com etiqueta 'Cliente Google', campo de origem/fonte Google ou
// observacao dizendo a origem (mencao solta a "google" nao conta).
const CODIGOS_ORIGEM = ['SM1', 'OF1', 'LEAD1', 'SITE1', 'RMKT1', 'AMP1', 'GOOGLE1'];
const RE_CODIGO = /\b(SM1|OF1|LEAD1|SITE1|RMKT1|AMP1|GOOGLE1)\b/;

const texto = v => (typeof v === 'string' || typeof v === 'number') ? String(v).trim() : '';
const semAcento = v => texto(v).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

function codigoValido(v) {
  const c = texto(v).toUpperCase();
  return CODIGOS_ORIGEM.includes(c) ? c : '';
}
function codigoEmTexto(v) {
  const m = texto(v).toUpperCase().match(RE_CODIGO);
  return m ? m[1] : '';
}
function listaTextos(v) {
  return (Array.isArray(v) ? v : [v]).map(texto).filter(Boolean);
}
function temEtiqueta(registro, alvo) {
  const etiquetas = [...listaTextos(registro?.etiquetas), ...listaTextos(registro?.labels)];
  return etiquetas.some(e => semAcento(e) === semAcento(alvo));
}

// Extrai a origem estruturada com a evidencia mais forte disponivel.
// Retorna null quando nao ha evidencia nenhuma (nunca chuta).
function extrairOrigemEstruturada(registro) {
  if (!registro || typeof registro !== 'object') return null;
  const quiz = (registro.quiz && typeof registro.quiz === 'object') ? registro.quiz : {};

  // 1) Ja estruturado (formulario/API gravou): respeita e completa o par.
  const estruturado = codigoValido(registro.codigoOrigem) || codigoValido(registro.campanha);
  if (estruturado) {
    return {
      origem: texto(registro.origem) || (estruturado === 'SITE1' ? 'Site Hapvida' : estruturado === 'GOOGLE1' ? 'Google' : 'Tráfego Pago'),
      campanha: estruturado, codigoOrigem: estruturado,
      origemEvidencia: texto(registro.origemEvidencia) || 'campo-estruturado',
    };
  }
  if (texto(registro.origem) && texto(registro.origemEvidencia)) {
    return {
      origem: texto(registro.origem).slice(0, 80), campanha: '', codigoOrigem: '',
      origemEvidencia: texto(registro.origemEvidencia).slice(0, 60),
    };
  }

  // 2) Campo de codigo (codigoAnuncio do site, codigo do cliente, quiz).
  for (const [campo, valor] of [
    ['codigoAnuncio', registro.codigoAnuncio], ['codigo', registro.codigo],
    ['quiz.codigo', quiz.codigo],
  ]) {
    const codigo = codigoValido(valor) || (texto(valor).length <= 40 ? codigoEmTexto(valor) : '');
    if (codigo) {
      return {
        origem: codigo === 'SITE1' ? 'Site Hapvida' : codigo === 'GOOGLE1' ? 'Google' : 'Tráfego Pago',
        campanha: codigo, codigoOrigem: codigo, origemEvidencia: campo,
      };
    }
  }

  // 3) Etiquetas: codigo, Cliente Trafego pago, Cliente Google.
  const etiquetas = [...listaTextos(registro.etiquetas), ...listaTextos(registro.labels)];
  for (const etiqueta of etiquetas) {
    const codigo = codigoEmTexto(etiqueta);
    if (codigo) {
      return {
        origem: codigo === 'SITE1' ? 'Site Hapvida' : codigo === 'GOOGLE1' ? 'Google' : 'Tráfego Pago',
        campanha: codigo, codigoOrigem: codigo, origemEvidencia: 'etiqueta',
      };
    }
  }
  if (temEtiqueta(registro, 'Cliente Google')) {
    return { origem: 'Google', campanha: '', codigoOrigem: '', origemEvidencia: 'etiqueta' };
  }

  // 4) Campo de origem/fonte declarado (formulario, fonteVenda, quiz).
  const fontes = [registro.origem, registro.fonteVenda, registro.fonte, quiz.origem];
  for (const fonte of fontes) {
    const codigo = codigoEmTexto(fonte);
    if (codigo) {
      return {
        origem: codigo === 'SITE1' ? 'Site Hapvida' : codigo === 'GOOGLE1' ? 'Google' : 'Tráfego Pago',
        campanha: codigo, codigoOrigem: codigo, origemEvidencia: 'fonte',
      };
    }
  }
  const fonteTexto = fontes.map(texto).find(Boolean) || '';
  if (/^google$/i.test(semAcento(fonteTexto)) || semAcento(fonteTexto) === 'cliente google') {
    return { origem: 'Google', campanha: '', codigoOrigem: '', origemEvidencia: 'fonte' };
  }
  if (registro.origin === 'site-hapvida' || registro.createdBy === 'site-hapvida'
    || semAcento(fonteTexto) === 'site hapvida') {
    return { origem: 'Site Hapvida', campanha: '', codigoOrigem: '', origemEvidencia: 'fonte' };
  }
  if (semAcento(fonteTexto).includes('trafego pago')) {
    return { origem: 'Tráfego Pago', campanha: '', codigoOrigem: '', origemEvidencia: 'fonte' };
  }

  // 5) Etiqueta de trafego pago sem codigo: origem sim, campanha nao.
  if (temEtiqueta(registro, 'Cliente Tráfego pago')) {
    return { origem: 'Tráfego Pago', campanha: '', codigoOrigem: '', origemEvidencia: 'etiqueta' };
  }

  // 6) Observacoes: codigo como token isolado ou origem declarada.
  const observacoes = [registro.observacoes, registro.obs, registro.observacao, registro.anotacoes]
    .map(texto).filter(Boolean).join('\n');
  if (observacoes) {
    const codigo = codigoEmTexto(observacoes);
    if (codigo) {
      return {
        origem: codigo === 'SITE1' ? 'Site Hapvida' : codigo === 'GOOGLE1' ? 'Google' : 'Tráfego Pago',
        campanha: codigo, codigoOrigem: codigo, origemEvidencia: 'observacoes',
      };
    }
    if (/cliente google/i.test(semAcento(observacoes))
      || /(origem|campanha|veio|chegou|indicacao)\s+(do|pelo|via|de)?\s*google/i.test(semAcento(observacoes))) {
      return { origem: 'Google', campanha: '', codigoOrigem: '', origemEvidencia: 'observacoes' };
    }
    if (/cliente trafego pago/i.test(semAcento(observacoes))) {
      return { origem: 'Tráfego Pago', campanha: '', codigoOrigem: '', origemEvidencia: 'observacoes' };
    }
  }
  return null;
}

// Patch p/ gravar: so os campos que faltam/divergem da evidencia.
// Registro ja estruturado igual = {} (idempotente). Sem evidencia = {}.
function patchOrigemEstruturada(registro) {
  const extraida = extrairOrigemEstruturada(registro);
  if (!extraida) return {};
  const patch = {};
  for (const campo of ['origem', 'campanha', 'codigoOrigem', 'origemEvidencia']) {
    if (texto(registro[campo]) !== extraida[campo]) patch[campo] = extraida[campo];
  }
  return patch;
}

// Rotulo p/ relatorio/filtro: estruturado primeiro, legado como fallback.
function rotuloOrigem(registro) {
  const extraida = extrairOrigemEstruturada(registro);
  if (extraida?.codigoOrigem) return extraida.codigoOrigem;
  if (extraida?.origem) return extraida.origem;
  return texto(registro?.fonteVenda) || texto(registro?.fonte)
    || texto(registro?.origem) || 'Não informado';
}

// Backfill em lote (dry-run por padrao no chamador): relatorio com
// contagens e patches; registro sem evidencia fica intocado.
function planejarBackfillOrigem(registros) {
  const patches = [];
  let semEvidencia = 0;
  let jaEstruturados = 0;
  const porCodigo = {};
  for (const registro of registros || []) {
    const patch = patchOrigemEstruturada(registro);
    if (!Object.keys(patch).length) {
      if (extrairOrigemEstruturada(registro)) jaEstruturados++;
      else semEvidencia++;
      continue;
    }
    const codigo = patch.codigoOrigem || registro.codigoOrigem || '(sem codigo)';
    porCodigo[codigo] = (porCodigo[codigo] || 0) + 1;
    patches.push({ id: registro.id, patch });
  }
  return {
    total: (registros || []).length,
    paraAtualizar: patches.length,
    jaEstruturados, semEvidencia, porCodigo, patches,
  };
}

// ---------- Arte/anúncio (sinal por arte, 28/12/2026) ----------
// Campos aditivos no lead: arteCodigo (ex.: 'sm1-15'), arteId (id do
// anúncio na Meta ou utm_content numérico), arteNome (headline/ad_name)
// e arteEvidencia ('meta-referral' | 'utm_content' | 'meta-texto' |
// 'manual'). Sem evidência, tudo '' — nunca inventa arte.
const RE_ARTE = /\b(sm1|of1|lead1|site1|rmkt1|amp1)-(\d{1,4})\b/i;

function arteCodigoEmTexto(v) {
  const m = texto(v).match(RE_ARTE);
  return m ? `${m[1].toLowerCase()}-${m[2]}` : '';
}

// utm_content seguro p/ gravar como arte: slug curto, sem cara de PII
// (e-mail, telefone/CPF/CNPJ). Valor fora do padrão vira arte vazia,
// mas o utmContent bruto continua no quiz como já era.
function arteDeUtmContent(v) {
  const bruto = texto(v).slice(0, 80);
  const vazio = { arteCodigo: '', arteId: '', arteNome: '', arteEvidencia: '' };
  if (!bruto || bruto.includes('@') || /\s/.test(bruto)) return vazio;
  if (!/^[A-Za-z0-9._-]+$/.test(bruto)) return vazio;
  const digitos = bruto.replace(/\D/g, '');
  // Sequência longa de dígitos que não é id de anúncio (15-20) tem cara
  // de telefone/CPF/CNPJ: não grava como arte.
  if (/^\d+$/.test(bruto) && (bruto.length < 15 || bruto.length > 20)) return vazio;
  if (!/^\d+$/.test(bruto) && digitos.length >= 10 && !arteCodigoEmTexto(bruto)) return vazio;
  return {
    arteCodigo: arteCodigoEmTexto(bruto),
    arteId: /^\d+$/.test(bruto) ? bruto : '',
    arteNome: '',
    arteEvidencia: 'utm_content',
  };
}

// Arte do referral Meta: id/nome vêm do referral; o código da arte sai
// do headline/body/URL/welcome/texto ou do mapa conhecido do chamador.
function arteDeReferral(referral, textos = [], artePorSourceId = {}) {
  const vazio = { arteCodigo: '', arteId: '', arteNome: '', arteEvidencia: '' };
  const arteCodigo = arteCodigoEmTexto(textos.filter(Boolean).join(' '))
    || arteCodigoEmTexto(artePorSourceId[texto(referral?.sourceId)] || '');
  if (!referral && !arteCodigo) return vazio;
  return {
    arteCodigo,
    arteId: texto(referral?.sourceId).slice(0, 60),
    arteNome: texto(referral?.headline).slice(0, 200),
    arteEvidencia: referral ? 'meta-referral' : 'meta-texto',
  };
}

// ---------- Carimbos de etapa (28/12/2026) ----------
// triagemCompletaEm / propostaEnviadaEm / documentosRecebidosEm /
// vendaEm: gravados UMA vez, na transição que completa a etapa.
// Legado sem carimbo não ganha data retroativa inventada: o relatório
// usa heurística rotulada como estimada p/ quem não tem carimbo.
const STATUS_PROPOSTA = ['Em Negociação', 'Proposta enviada', 'Em análise',
  'Documentação pendente', 'Negociação'];
const STATUS_VENDA = ['Convertido', 'Implantado', 'Vendido'];

function triagemCompletaDados(registro) {
  if (!registro || typeof registro !== 'object') return false;
  const quiz = (registro.quiz && typeof registro.quiz === 'object') ? registro.quiz : {};
  const cidade = texto(registro.cidade) || texto(quiz.cidadeUf);
  const idades = texto(registro.idades) || texto(quiz.idades);
  if (!cidade || !idades) return false;
  // Rota confirmada: documento de empresa (CNPJ/MEI/CAEPF) ou paraQuem
  // pessoa física/família respondido na ficha/quiz.
  if (texto(registro.documentoEmpresa) || texto(registro.cnpj)) return true;
  const paraQuem = semAcento(registro.paraQuem || quiz.paraQuem || quiz.modalidade);
  return /so eu|familia|pessoa fisica|^pf$/.test(paraQuem);
}

function checklistDocumentosCompleto(registro) {
  const checklist = registro?.documentosChecklist;
  if (checklist && typeof checklist === 'object' && !Array.isArray(checklist)) {
    const itens = Object.values(checklist);
    if (itens.length && itens.every(i => (typeof i === 'object' ? i?.status : i) === 'recebido')) {
      return true;
    }
  }
  const documentos = registro?.documentos;
  if (documentos && typeof documentos === 'object' && !Array.isArray(documentos)) {
    const itens = Object.values(documentos);
    if (itens.length && itens.every(Boolean)) return true;
  }
  return false;
}

// Patch de carimbos p/ uma transição antes -> depois (depois já é a
// visão mesclada). Só carimba etapa que ANTES não estava completa e
// ainda não tem carimbo. propostaEnviada=true força o carimbo de
// proposta (evento explícito do painel), mesmo sem mudar o status.
function carimbosTransicao(antes, depois, agoraIso, { propostaEnviada = false } = {}) {
  const a = antes || {};
  const d = depois || {};
  const patch = {};
  if (!a.triagemCompletaEm && !triagemCompletaDados(a) && triagemCompletaDados(d)) {
    patch.triagemCompletaEm = agoraIso;
  }
  const propostaAntes = STATUS_PROPOSTA.includes(texto(a.status))
    || STATUS_VENDA.includes(texto(a.status));
  const propostaDepois = STATUS_PROPOSTA.includes(texto(d.status))
    || STATUS_VENDA.includes(texto(d.status));
  if (!a.propostaEnviadaEm && ((propostaDepois && !propostaAntes) || propostaEnviada)) {
    patch.propostaEnviadaEm = agoraIso;
  }
  if (!a.documentosRecebidosEm && !checklistDocumentosCompleto(a)
    && checklistDocumentosCompleto(d)) {
    patch.documentosRecebidosEm = agoraIso;
  }
  if (!a.vendaEm && !STATUS_VENDA.includes(texto(a.status))
    && STATUS_VENDA.includes(texto(d.status))) {
    patch.vendaEm = agoraIso;
  }
  return patch;
}

export {
  CODIGOS_ORIGEM, codigoValido, codigoEmTexto, extrairOrigemEstruturada,
  patchOrigemEstruturada, rotuloOrigem, planejarBackfillOrigem,
  arteCodigoEmTexto, arteDeUtmContent, arteDeReferral,
  STATUS_PROPOSTA, STATUS_VENDA, triagemCompletaDados,
  checklistDocumentosCompleto, carimbosTransicao,
};
