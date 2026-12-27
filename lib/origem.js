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
const CODIGOS_ORIGEM = ['SM1', 'OF1', 'LEAD1', 'SITE1', 'RMKT1', 'AMP1'];
const RE_CODIGO = /\b(SM1|OF1|LEAD1|SITE1|RMKT1|AMP1)\b/;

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
      origem: texto(registro.origem) || (estruturado === 'SITE1' ? 'Site Hapvida' : 'Tráfego Pago'),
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
        origem: codigo === 'SITE1' ? 'Site Hapvida' : 'Tráfego Pago',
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
        origem: codigo === 'SITE1' ? 'Site Hapvida' : 'Tráfego Pago',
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
        origem: codigo === 'SITE1' ? 'Site Hapvida' : 'Tráfego Pago',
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
        origem: codigo === 'SITE1' ? 'Site Hapvida' : 'Tráfego Pago',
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

export {
  CODIGOS_ORIGEM, codigoValido, codigoEmTexto, extrairOrigemEstruturada,
  patchOrigemEstruturada, rotuloOrigem, planejarBackfillOrigem,
};
