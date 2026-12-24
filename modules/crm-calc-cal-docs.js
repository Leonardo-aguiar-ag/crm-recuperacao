/* Calculadora no CRM, calendário de boletos e documentos por tipo.
   Preços: price-defaults do site + config publicada do painel (override),
   nunca preço inventado. Sem leitura Firestore em polling: usa clients já
   carregados e fetch com cache de sessão para a tabela. */
(function (global) {
  'use strict';
  var FAIXAS = ['00-18','19-23','24-28','29-33','34-38','39-43','44-48','49-53','54-58','59+'];
  var PRACAS = {
    sp: 'São Paulo/SP', santos: 'Santos/SP', campinas: 'Campinas/SP', jundiai: 'Jundiaí/SP',
    mogi: 'Mogi das Cruzes/SP', sbc: 'São Bernardo do Campo/SP', sorocaba: 'Sorocaba/SP',
    americana: 'Americana/SP', sjc: 'São José dos Campos/SP', rj: 'Rio de Janeiro/RJ', fortaleza: 'Fortaleza/CE', goiania: 'Goiânia/GO',
    anapolis: 'Anápolis/GO', 'rio-verde': 'Rio Verde/GO', quirinopolis: 'Quirinópolis/GO', juazeiro: 'Juazeiro do Norte/CE',
    'ribeirao-preto': 'Ribeirão Preto/SP', araraquara: 'Araraquara/SP', barretos: 'Barretos/SP',
    jaboticabal: 'Jaboticabal/SP', limeira: 'Limeira/SP', lins: 'Lins/SP', marilia: 'Marília/SP',
    franca: 'Franca/SP', piracicaba: 'Piracicaba/SP', pirassununga: 'Pirassununga/SP',
    sertaozinho: 'Sertãozinho/SP', 'sao-carlos': 'São Carlos/SP', bauru: 'Bauru/SP', leme: 'Leme/SP'
  };
  // Filiais regionais Hapvida (NotreOne 15/12/2026): sem NotreDame, sem
  // 75% OFF SP/RJ e sem desconto familia PF presumido.
  var PRACAS_REGIONAIS = { fortaleza: 1, goiania: 1, anapolis: 1, 'rio-verde': 1, quirinopolis: 1, juazeiro: 1 };
  function pracaRegional(regiao) { return !!PRACAS_REGIONAIS[regiao]; }
  // Regional 1 Interior SP (NotreOne 15/12/2026): so Hapvida, PF/PJ1/PJ2,
  // tabela empresarial unica; 75% OFF empresarial observado na tela.
  // Leme consta no PDF, mas Hapvida/NotreDame nao cotam (sem venda).
  var PRACAS_REGIONAL1 = { 'ribeirao-preto': 1, araraquara: 1, barretos: 1, jaboticabal: 1,
    limeira: 1, lins: 1, marilia: 1, franca: 1, piracicaba: 1, pirassununga: 1,
    sertaozinho: 1, 'sao-carlos': 1, bauru: 1, sjc: 1 };
  function pracaRegional1(regiao) { return !!PRACAS_REGIONAL1[regiao]; }
  // Fortaleza/Goiania/filiais regionais e Regional 1: tabela empresarial
  // UNICA, sem diferenciacao MEI x Demais empresas (seletor escondido).
  function tabelaEmpresarialUnica(regiao) { return pracaRegional(regiao) || pracaRegional1(regiao); }
  function modalidadeEfetiva(modalidade, regiao) {
    return modalidade !== 'pf' && tabelaEmpresarialUnica(regiao) ? 'pj' : modalidade;
  }
  function rotuloModalidade(modalidade, regiao) {
    if (modalidade === 'pf') return 'Individual/Familiar (PF)';
    if (tabelaEmpresarialUnica(regiao)) return 'Empresarial (tabela única)';
    return modalidade === 'mei' ? 'Empresarial MEI' : 'Demais empresas';
  }
  function rotuloPraca(regiao) { return PRACAS[regiao] || String(regiao || '').toUpperCase(); }
  var TIPOS_DOC = ['RG/CNH','CPF','Comprovante de residência','CNPJ/CAEPF','Proposta assinada','Boleto','Outro'];
  function faixaEtaria(idade) {
    var i = Number(idade);
    if (!Number.isFinite(i) || i < 0 || i > 120) return null;
    if (i <= 18) return '00-18'; if (i <= 23) return '19-23'; if (i <= 28) return '24-28';
    if (i <= 33) return '29-33'; if (i <= 38) return '34-38'; if (i <= 43) return '39-43';
    if (i <= 48) return '44-48'; if (i <= 53) return '49-53'; if (i <= 58) return '54-58';
    return '59+';
  }
  // NotreDame = somente Advance 600/700, Premium 900, Infinity e Linha
  // Metais (Prata e demais). Smart/Nosso Medico/Ambulatorial sao Hapvida.
  var PLANOS_NOTREDAME = {
    'nd-prata': 'Prata (Metais)', 'nd-prata-max': 'Prata Max (Metais)',
    'nd-ouro': 'Ouro (Metais)', 'nd-ouro-max': 'Ouro Max (Metais)',
    'nd-diamante': 'Diamante (Metais)', 'nd-diamante-max': 'Diamante Max (Metais)',
    'nd-advance-600': 'Advance 600', 'nd-advance-700': 'Advance 700',
    'nd-advance-600-rp': 'Advance 600 (reembolso parcial)', 'nd-advance-700-rp': 'Advance 700 (reembolso parcial)',
    'nd-premium-900-care': 'Premium 900 (Care)', 'nd-premium-900-care-rp': 'Premium 900 (Care, reembolso parcial)',
    'nd-premium-900': 'Premium 900', 'nd-infinity-1000': 'Infinity 1000'
  };
  function operadoraDoPlano(plano) { return PLANOS_NOTREDAME[plano] ? 'notredame' : 'hapvida'; }
  // NotreDame (Metais/Tradicional) so cota nas pracas SP/RJ com tabela.
  // Fortaleza, Goiania e demais filiais sao so Hapvida: a opcao NotreDame
  // nao aparece e nunca e presumida nessas pracas.
  var PRACAS_NOTREDAME = { sp: 1, santos: 1, campinas: 1, jundiai: 1, mogi: 1, sbc: 1, sorocaba: 1, americana: 1, rj: 1 };
  function operadoraDisponivelNaPraca(regiao, operadora) {
    if (operadora !== 'notredame') return true;
    return !regiao || !!PRACAS_NOTREDAME[regiao];
  }
  // Rotulo dos planos Hapvida de cada tabela/cidade (nunca Linha Smart
  // fora de SP/RJ): Goiania Nosso Medico/Nosso Plano, Fortaleza PF
  // Nosso Plano/Mix e PJ Nosso Medico/Nosso Plano, RJ Linha Smart Rio.
  function rotuloPlanosPraca(regiao, tipo) {
    if (regiao === 'goiania' || regiao === 'anapolis' || regiao === 'juazeiro') return 'Nosso Médico e Nosso Plano';
    if (regiao === 'limeira') return 'Nosso Médico e Nosso Plano';
    if (['ribeirao-preto','araraquara','lins','franca','sertaozinho','bauru'].indexOf(regiao) !== -1) return 'Nosso Médico, Nosso Plano e Pleno';
    if (regiao === 'jaboticabal') return tipo === 'pf' ? 'Nosso Plano e Pleno' : 'Integrado e Pleno';
    if (regiao === 'leme') return 'Sem venda Hapvida/NotreDame';
    if (regiao === 'sjc') return tipo === 'pf' ? 'Nosso Médico e Nosso Plano Vale do Paraíba' : 'Nosso Médico, Nosso Plano e Pleno Vale do Paraíba';
    if (regiao === 'rio-verde' || regiao === 'quirinopolis' || pracaRegional1(regiao)) return 'Integrado e Pleno';
    if (regiao === 'fortaleza') return tipo === 'pf' ? 'Nosso Plano e Mix' : 'Nosso Médico e Nosso Plano';
    if (regiao === 'rj') return 'Linha Smart Rio';
    if (PRACAS_NOTREDAME[regiao]) return 'Linha Smart e Nosso Médico';
    return 'Planos da tabela local';
  }
  // NotreDame na tabela dez/2026: Demais empresas (pj) 2+ vidas; em SP,
  // Super Simples 1 vida somente coparticipacao total e somente onde ha
  // preco verificado no NotreOne (Prata faixa 00-18 em 18/12/2026).
  // Ao selecionar NotreDame, ajusta tipo/modalidade/acomodacao em vez de
  // desabilitar o botao em silencio (planos "nao apareciam" em MEI/PF).
  function ajustarParaOperadora(estado, op) {
    var e = Object.assign({}, estado);
    e.aviso = '';
    if (op === 'notredame' && !operadoraDisponivelNaPraca(e.regiao, op)) {
      e.operadora = 'hapvida';
      e.aviso = 'Nesta praça só cota Hapvida — NotreDame (Metais/Tradicional) é só SP/RJ.';
    } else if (op === 'notredame') {
      if (e.tipo !== 'empresa' || e.modalidade !== 'pj') {
        e.aviso = 'NotreDame nesta tabela é Demais empresas a partir de 2 vidas (sem PF ou MEI; em SP, 1 vida Super Simples só coparticipação total na faixa verificada) — ajustei para Empresa · Demais empresas para os planos aparecerem.';
      }
      e.tipo = 'empresa'; e.modalidade = 'pj'; e.operadora = 'notredame';
      if (e.acom === 'ambulatorial') e.acom = 'ambas';
    } else {
      e.operadora = 'hapvida';
    }
    return e;
  }
  function chavePreco(modalidade, regiao, vidas, plano, acomodacao, copart, faixa) {
    if (modalidade === 'pf') return ['pf', regiao, plano, acomodacao, copart, faixa].join('.');
    var porte = vidas <= 1 ? '1-vida' : (vidas <= 29 ? '2-29' : '30-99');
    return [modalidade, regiao, porte, plano, acomodacao, copart, faixa].join('.');
  }
  function planosDisponiveis(prices, modalidade, regiao, operadora) {
    var out = {};
    Object.keys(prices || {}).forEach(function (k) {
      var p = k.split('.');
      if (p[0] !== modalidade || p[1] !== regiao) return;
      var plano = modalidade === 'pf' ? p[2] : p[3];
      if (operadora && operadoraDoPlano(plano) !== operadora) return;
      var acom = modalidade === 'pf' ? p[3] : p[4];
      (out[plano] = out[plano] || {})[acom] = true;
    });
    return out;
  }
  var ORDEM_ACOMODACAO = ['enfermaria', 'apartamento'];
  function ordenarAcomodacoes(acoms) {
    return (acoms || []).slice().sort(function (a, b) {
      var ia = ORDEM_ACOMODACAO.indexOf(a), ib = ORDEM_ACOMODACAO.indexOf(b);
      if (ia !== -1 || ib !== -1) return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
      return String(a).localeCompare(String(b));
    });
  }
  function rotuloAcomodacao(acom) {
    if (acom === 'ambulatorial') return 'Ambulatorial (sem acomodação)';
    if (acom === 'enfermaria') return 'Enfermaria';
    if (acom === 'apartamento') return 'Apartamento';
    return rotuloPlano(acom);
  }
  function avisoAcomodacao(planos, plano) {
    var acoms = Object.keys((planos || {})[plano] || {});
    if (acoms.length === 1 && acoms[0] === 'ambulatorial') {
      return 'Plano ambulatorial: sem internação/acomodação, cobertura de consultas, exames e urgência até 12h.';
    }
    if (!acoms.length || acoms.indexOf('apartamento') !== -1) return '';
    var outroTemApartamento = Object.keys(planos || {}).some(function (p) {
      return p !== plano && planos[p] && planos[p].apartamento;
    });
    if (outroTemApartamento) {
      return 'Este plano só tem enfermaria na tabela. Apartamento existe em outro plano desta tabela — troque o plano para simular.';
    }
    return 'Este plano só tem enfermaria na tabela; não há apartamento nesta modalidade/região.';
  }
  // Porte: acima de 99 vidas nao cota neste cotador; 30+ sem tabela
  // 30-99 da praca/plano nao usa preco 2-29, confirma no NotreOne.
  function erroPorte(prices, modalidade, regiao, vidas, plano) {
    if (vidas > 99) return 'Cotação com ' + vidas + ' vidas: acima de 99 vidas não cota neste cotador — confirmar valores e condições no NotreOne, sem preço presumido.';
    if (modalidade !== 'pf' && vidas >= 30 && prices) {
      var prefixo = modalidade + '.' + regiao + '.30-99.' + (plano ? plano + '.' : '');
      var tem = Object.keys(prices).some(function (k) { return k.indexOf(prefixo) === 0; });
      if (!tem) return 'Praça ' + rotuloPraca(regiao) + ' sem tabela 30–99 vidas no cotador' +
        (plano ? ' para este plano' : '') + ' — confirmar valores no NotreOne, sem usar o preço de 2–29 vidas.';
    }
    return null;
  }
  var PRACAS_CAMPANHA75 = { sp:1, santos:1, campinas:1, jundiai:1, mogi:1, sbc:1, sorocaba:1, americana:1, rj:1,
    'ribeirao-preto':1, araraquara:1, barretos:1, jaboticabal:1, limeira:1, lins:1, marilia:1, franca:1,
    piracicaba:1, pirassununga:1, sertaozinho:1, 'sao-carlos':1, bauru:1, sjc:1 };
  function dataCampanha(v, fimDia) {
    if (!v) return null;
    var m = String(v).match(/^(\d{4})-(\d{2})-(\d{2})/) || String(v).match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
    var d = m && m[1].length === 4 ? new Date(+m[1], +m[2]-1, +m[3]) : m ? new Date(+m[3], +m[2]-1, +m[1]) : new Date(v);
    if (isNaN(d)) return null;
    if (fimDia) d.setHours(23,59,59,999); else d.setHours(0,0,0,0);
    return d;
  }
  // Fonte unica 75%: empresarial Hapvida, praca da campanha, ate 29 vidas
  // e dentro da janela. Config do painel (enabled/endsAt) trava de verdade;
  // sem config, janela documentada 01-31/12/2026.
  function campanha75Ativa(s, hoje, campanha) {
    if (!s || (s.modalidade !== 'mei' && s.modalidade !== 'pj')) return false;
    if (!PRACAS_CAMPANHA75[s.regiao] || operadoraDoPlano(s.plano) !== 'hapvida') return false;
    if (!(s.vidas >= 1 && s.vidas <= 29)) return false;
    var cfg = campanha || s.campanha || null;
    if (cfg && (cfg.enabled === false || cfg.discount75Enabled === false)) return false;
    var d = hoje ? new Date(hoje) : new Date();
    if (isNaN(d)) return false;
    var inicio = dataCampanha(cfg && (cfg.startsAt || cfg.inicio), false) || new Date(2026,11,1);
    var fim = dataCampanha(cfg && (cfg.endsAt || cfg.fim), true) || new Date(2026,11,31,23,59,59);
    return d >= inicio && d <= fim;
  }
  function simular(prices, opts) {
    var idades = (opts.idades || []).map(Number).filter(function (i) { return Number.isFinite(i); });
    if (!idades.length) return { erro: 'Informe ao menos uma idade.' };
    var vidas = idades.length;
    var erroP = erroPorte(prices, opts.modalidade, opts.regiao, vidas, opts.plano);
    if (erroP) return { erro: erroP };
    var linhas = [], total = { total: 0, parcial: 0 };
    for (var n = 0; n < idades.length; n++) {
      var faixa = faixaEtaria(idades[n]);
      if (!faixa) return { erro: 'Idade inválida: ' + idades[n] };
      var linha = { idade: idades[n], faixa: faixa, idadeExata: opts.idadesExatas !== false };
      ['total', 'parcial'].forEach(function (cop) {
        var chave = chavePreco(opts.modalidade, opts.regiao, vidas, opts.plano, opts.acomodacao, cop, faixa);
        var v = prices ? prices[chave] : undefined;
        linha[cop] = typeof v === 'number' && v > 0 ? v : null;
        linha['chave_' + cop] = chave;
        if (linha[cop] != null) total[cop] += linha[cop];
      });
      if (linha.total == null && linha.parcial == null) return { erro: 'Sem preço na tabela para esta combinação (' + linha.chave_total + ').' };
      linhas.push(linha);
    }
    // Coparticipacao so e ofertada se TODAS as vidas tem preco medico
    // nela; ausente nunca vira R$ 0 nem combo so de odonto.
    var ofertada = { total: linhas.every(function (l) { return l.total != null && l.total > 0; }),
      parcial: linhas.every(function (l) { return l.parcial != null && l.parcial > 0; }) };
    if (!ofertada.total) total.total = 0;
    if (!ofertada.parcial) total.parcial = 0;
    // Desconto familia PF 2+ vidas SP/RJ (NotreOne 14/12/2026, decisao
    // Leonardo): e o TOTAL PRINCIPAL, nao linha paralela. Tabela cheia
    // fica em mensal*Tabela p/ DE/POR; linhas por pessoa ja com desconto.
    var descontoFamiliaPct = (opts.modalidade === 'pf' && vidas >= 2 && !pracaRegional(opts.regiao) && !pracaRegional1(opts.regiao) && operadoraDoPlano(opts.plano) === 'hapvida') ? 7 : 0;
    var fatorFamilia = 1 - descontoFamiliaPct / 100;
    var tabela = { total: total.total, parcial: total.parcial };
    if (descontoFamiliaPct) {
      linhas.forEach(function (l) {
        ['total','parcial'].forEach(function (cop) {
          l[cop + 'Tabela'] = l[cop];
          if (l[cop] != null) l[cop] = Math.round(l[cop] * fatorFamilia * 100) / 100;
        });
      });
      total = { total: ofertada.total ? linhas.reduce(function(a,l){return a+l.total;},0) : 0,
        parcial: ofertada.parcial ? linhas.reduce(function(a,l){return a+l.parcial;},0) : 0 };
    }
    var desconto75 = campanha75Ativa({ modalidade: opts.modalidade, regiao: opts.regiao, plano: opts.plano, vidas: vidas }, opts.hoje, opts.campanha);
    function r2(v){return Math.round(v*100)/100;}
    return {
      linhas: linhas, vidas: vidas, idadesExatas: opts.idadesExatas !== false,
      totalOfertada: ofertada.total, parcialOfertada: ofertada.parcial,
      modalidade: opts.modalidade, regiao: opts.regiao, operadora: operadoraDoPlano(opts.plano),
      plano: opts.plano, acomodacao: opts.acomodacao, campanha: opts.campanha || null,
      mensalTotal: r2(total.total), mensalParcial: r2(total.parcial),
      mensalTotalTabela: r2(tabela.total), mensalParcialTabela: r2(tabela.parcial),
      primeiraTotal: desconto75 ? r2(total.total * 0.25) : r2(total.total),
      primeiraParcial: desconto75 ? r2(total.parcial * 0.25) : r2(total.parcial),
      desconto75: desconto75, descontoFamiliaPct: descontoFamiliaPct,
      mensalTotalFamilia: r2(total.total), mensalParcialFamilia: r2(total.parcial)
    };
  }
  function moedaOuNao(v) { return v == null || !(Number(v) > 0) ? 'não ofertada' : moeda(v); }
  function moeda(v) { return Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }).replace(/ /g, ' '); }
  function copartOfertada(s, cop) {
    if (!s) return false;
    if (cop === 'total') return s.totalOfertada != null ? !!s.totalOfertada : Number(s.mensalTotal) > 0;
    return s.parcialOfertada != null ? !!s.parcialOfertada : Number(s.mensalParcial) > 0;
  }
  // Idade sintetica (distribuicao por faixa) nunca vira idade inventada:
  // proposta/WhatsApp mostram faixa e quantidade.
  function rotuloVidasSimulacao(s) {
    if (!s || !s.linhas) return '';
    if (s.idadesExatas !== false) return s.linhas.map(function (l) { return l.idade + ' anos'; }).join(', ');
    var porFaixa = {};
    s.linhas.forEach(function (l) { porFaixa[l.faixa] = (porFaixa[l.faixa] || 0) + 1; });
    return FAIXAS.filter(function (f) { return porFaixa[f]; }).map(function (f) {
      return porFaixa[f] + (porFaixa[f] === 1 ? ' vida' : ' vidas') + ' na faixa ' + f;
    }).join('; ') + ' (idade exata não coletada)';
  }
  function textoSimulacao(s, rotuloPlano) {
    var linhas;
    if (s.idadesExatas === false) {
      var grupos = {};
      s.linhas.forEach(function (l) { (grupos[l.faixa] = grupos[l.faixa] || []).push(l); });
      linhas = FAIXAS.filter(function (f) { return grupos[f]; }).map(function (f) {
        var g = grupos[f][0];
        return 'Faixa ' + f + ' · ' + grupos[f].length + (grupos[f].length === 1 ? ' vida' : ' vidas') +
          ' (idade exata não coletada): total ' + moedaOuNao(g.total) + (g.total > 0 ? '/vida' : '') +
          ' | parcial ' + moedaOuNao(g.parcial) + (g.parcial > 0 ? '/vida' : '');
      }).join('\n');
    } else {
      linhas = s.linhas.map(function (l) {
        return l.idade + ' anos: total ' + moedaOuNao(l.total) + ' | parcial ' + moedaOuNao(l.parcial);
      }).join('\n');
    }
    var t = 'Simulação ' + (rotuloPlano || s.plano) + ' (' + (tabelaEmpresarialUnica(s.regiao) && s.modalidade !== 'pf' ? 'EMPRESARIAL' : s.modalidade.toUpperCase()) + ' ' + rotuloPraca(s.regiao) + ', ' + s.acomodacao + ')\n' + linhas +
      '\nCoparticipação total: ' + moedaOuNao(s.mensalTotal) + (s.mensalTotal > 0 ? '/mês' : '') +
      '\nCoparticipação parcial: ' + moedaOuNao(s.mensalParcial) + (s.mensalParcial > 0 ? '/mês' : '');
    if (s.descontoFamiliaPct) t += '\nValores já com desconto família de ' + s.descontoFamiliaPct + '% (PF 2+ vidas). Tabela cheia: total ' + moedaOuNao(copartOfertada(s, 'total') ? s.mensalTotalTabela : null) + ' | parcial ' + moedaOuNao(copartOfertada(s, 'parcial') ? s.mensalParcialTabela : null) + '.';
    if (s.desconto75) t += '\n1ª mensalidade com 75% OFF: total ' + moedaOuNao(copartOfertada(s, 'total') ? s.primeiraTotal : null) + ' | parcial ' + moedaOuNao(copartOfertada(s, 'parcial') ? s.primeiraParcial : null);
    return t;
  }
  function isencaoDezembro(s, hoje) {
    // Dezembro/2026 (Hapvida): Individual/Familiar e Super Simples 1 a 29
    // vidas sem carencia em consultas/exames simples, propostas ate
    // 31/12/2026. NotreDame nao presume a isencao (confirmar no fechamento).
    if (!s || operadoraDoPlano(s.plano) === 'notredame' || !PRACAS_CAMPANHA75[s.regiao]) return false;
    if (['pf','mei','pj'].indexOf(s.modalidade) === -1 || !(s.vidas >= 1 && s.vidas <= 29)) return false;
    var d = hoje ? new Date(hoje) : new Date();
    if (isNaN(d)) return false;
    return d >= new Date(2026, 11, 1) && d <= new Date(2026, 11, 31, 23, 59, 59);
  }
  function carenciaZeroPME(s) { return s.modalidade !== 'pf' && s.vidas >= 30 && operadoraDoPlano(s.plano) !== 'notredame' && !pracaRegional(s.regiao); }
  function carenciasPadrao(s, hoje) {
    if (pracaRegional(s.regiao) && s.regiao !== 'fortaleza') return 'Carências ' + rotuloPraca(s.regiao) + ' a confirmar no fechamento (não presumir isenção de dezembro). Sem 75% OFF em ' + rotuloPraca(s.regiao) + '.';
    if (s.regiao === 'fortaleza') return 'Carências Fortaleza a confirmar no fechamento (material indica 60 dias até 29 vidas e isenção 30+ no bloco odonto; não presumir isenção médica). Sem 75% OFF em Fortaleza. Taxa de adesão R$ 20,00/usuário.';
    if (carenciaZeroPME(s)) return 'Carências empresarial 30+ vidas: carência zero (tabela PME 30+).';
    if (pracaRegional1(s.regiao)) {
      var bR1 = isencaoDezembro(s, hoje) ? 'consultas e exames simples 24h promocional (dezembro, propostas até 31/12/2026)' : 'consultas e exames simples ' + (s.modalidade === 'pf' ? '90' : '60') + ' dias';
      var cR1 = s.modalidade === 'pf' ? '90 dias' : s.vidas <= 1 ? '180 dias' : s.vidas <= 15 ? '60 dias' : '24h';
      return 'Carências ' + (s.modalidade === 'pf' ? 'PF' : 'empresarial ' + s.vidas + (s.vidas === 1 ? ' vida' : ' vidas')) + ' ' + rotuloPraca(s.regiao) + ': urgência/emergência 24h · ' + bR1 + ' · outros exames ' + cR1 + ' · internações/cirurgias/terapias/exames especiais 180 dias · parto 300 dias · CPT 730 dias.' +
        (s.modalidade === 'pf' ? ' Sem 75% OFF no PF; taxa de adesão R$ 35,00.' : campanha75Ativa(s, hoje) ? ' 75% OFF na 1ª mensalidade empresarial na campanha vigente.' : ' Sem 75% OFF fora da campanha vigente.');
    }
    if (operadoraDoPlano(s.plano) === 'notredame') return 'Carências NotreDame a confirmar no fechamento (isenção de dezembro não presumida para NotreDame).';
    var simples = isencaoDezembro(s, hoje)
      ? 'consultas e exames simples sem carência em dezembro (24h, propostas até 31/12/2026)'
      : 'consultas e exames simples ' + (s.modalidade === 'pf' ? '90' : '60') + ' dias';
    var ressalvaND = operadoraDoPlano(s.plano) === 'notredame'
      ? ' Isenção de dezembro a confirmar no fechamento (não presumida para NotreDame).' : '';
    if (s.modalidade === 'pf') return 'Carências PF: urgência/emergência 24h · ' + simples + ' · internação/cirurgia 180 dias · parto 300 dias.';
    return 'Carências empresarial ' + (s.vidas >= 2 ? '2+ vidas' : '1 vida') + ': urgência/emergência 24h · ' + simples + ' · internação/cirurgia 180 dias · parto 300 dias.' + ressalvaND;
  }
  var PLANOS_COPART_MENOR = ['nosso-medico','smart-up','smart-up-ambulatorial','smart-rio','smart-rio-ambulatorial','smart-up-50mais','smart-rio-50mais','smart-200-rio','smart-300-rj'];
  var PLANOS_COPART_MAIOR = ['pleno-vale-do-paraiba','smart-flex','smart-prime','smart-500-rj','smart-prime-rj','smart-500','smart-300']; // Smart 300 interior = grupo maior; Smart 300 RJ = menor
  function coparticipacaoPlano(s) {
    if (operadoraDoPlano(s.plano) === 'notredame') {
      // Tabelas Linha Metais/Tradicional dez/2026: grupo por plano.
      // Grupos tabela Metais/Tradicional: base Advance/Prata/Prata Max/Ouro;
      // premium Ouro Max/Diamante/Premium 900; maximo Diamante Max/Infinity.
      var grupoND = /diamante-max|infinity/.test(s.plano) ? 'maximo'
        : /ouro-max|diamante|premium/.test(s.plano) ? 'premium' : 'base';
      var premium = grupoND !== 'base';
      var tetosND = grupoND === 'maximo' ? ['R$ 166,00','R$ 355,00','R$ 84,00','R$ 150,00','R$ 129,00','R$ 66,00','Valor fixo R$ 570,00']
        : grupoND === 'premium' ? ['R$ 55,00','R$ 165,00','R$ 35,00','R$ 130,00','R$ 129,00','R$ 66,00','Valor fixo R$ 400,00']
        : ['R$ 30,00','R$ 90,00','R$ 25,00','R$ 110,00','R$ 79,00','R$ 42,00','Valor fixo R$ 220,00'];
      function pctND(t) { return '30% limitado a ' + t; }
      return { grupo: 'notredame-' + grupoND, tetos: tetosND.map(function (t) { return Number(String(t).replace(/[^0-9,]/g, '').replace(',', '.')) || 0; }),
        total: [['Consultas eletivas', pctND(tetosND[0])],['Consultas de urgência', pctND(tetosND[1])],
          ['Exames simples', pctND(tetosND[2])],['Exames complexos', pctND(tetosND[3])],
          ['Terapias especiais', 'Valor fixo ' + tetosND[4]],['Demais terapias', 'Valor fixo ' + tetosND[5]],
          ['Internações (rede credenciada)', tetosND[6]]],
        parcial: [['Consultas eletivas','Sem coparticipação'],['Consultas de urgência','Sem coparticipação'],
          ['Exames simples','Sem coparticipação'],['Exames complexos','Sem coparticipação'],
          ['Terapias especiais','Valor fixo ' + tetosND[4]],['Demais terapias','Valor fixo ' + tetosND[5]],
          ['Internações (rede credenciada)','Sem coparticipação']] };
    }
    if (s.regiao === 'fortaleza' || s.regiao === 'goiania') {
      var nmFort = s.plano.indexOf('nosso-medico') === 0;
      var ambFort = s.acomodacao === 'ambulatorial';
      var totalFort = nmFort
        ? [['Consultas eletivas','40% limitado a R$ 40,00'],['Consultas de urgência','40% limitado a R$ 80,00'],['Exames simples','40% limitado a R$ 29,00'],['Exames complexos','40% limitado a R$ 120,00'],['Terapias especiais','Valor fixo R$ 78,87'],['Demais terapias','40% limitado a R$ 60,00'],['Internações (rede credenciada)','Sem coparticipação indicada na tabela']]
        : [['Consultas eletivas','Valor fixo R$ 25,42'],['Consultas de urgência','Valor fixo R$ 43,63'],['Exames simples','40% limitado a R$ 45,79'],['Exames complexos','40% limitado a R$ 114,48'],['Terapias especiais','Valor fixo R$ 78,87'],['Demais terapias','Valor fixo R$ 24,27'],['Internações (rede credenciada)', ambFort ? 'Não se aplica (plano ambulatorial)' : 'Sem coparticipação indicada na tabela']];
      var parcialFort = totalFort.map(function (r) { return [r[0], /Terapias/.test(r[0]) ? (nmFort && r[0] === 'Demais terapias' ? '40% limitado a R$ 60,00' : (!nmFort && r[0] === 'Demais terapias' && s.vidas >= 30 ? 'Valor fixo R$ 42,47' : r[1])) : 'Sem coparticipação']; });
      return { grupo: s.regiao, tetos: nmFort ? [40,80,29,120,78.87,60] : [25.42,43.63,45.79,114.48,78.87, s.vidas >= 30 ? 42.47 : 24.27], total: totalFort, parcial: parcialFort };
    }
    if (pracaRegional1(s.regiao)) {
      var ambR1 = /ambulatorial/.test(s.plano) || s.acomodacao === 'ambulatorial';
      return { grupo: 'regional1', tetos: [34,34,34,68,68,34],
        total: [['Consultas eletivas','30% limitado a R$ 34,00 (credenciada 40% até R$ 45,33)'],['Consultas de urgência','30% limitado a R$ 34,00'],['Exames simples','30% limitado a R$ 34,00'],['Exames complexos','30% limitado a R$ 68,00'],['Terapias especiais','30% limitado a R$ 68,00'],['Demais terapias','30% limitado a R$ 34,00'],['Internações (rede credenciada)', ambR1 ? 'Não se aplica (plano ambulatorial)' : 'Rede própria sem coparticipação; credenciada 30% limitado a R$ 136,00']],
        parcial: [['Consultas eletivas','Sem coparticipação'],['Consultas de urgência','Sem coparticipação'],['Exames simples','Sem coparticipação'],['Exames complexos','Sem coparticipação'],['Terapias especiais','30% limitado a R$ 68,00'],['Demais terapias','30% limitado a R$ 34,00'],['Internações (rede credenciada)','Sem coparticipação']] };
    }
    var menor = PLANOS_COPART_MENOR.indexOf(s.plano) !== -1;
    var maior = PLANOS_COPART_MAIOR.indexOf(s.plano) !== -1;
    if (!menor && !maior) return null;
    var ambulatorial = /ambulatorial/.test(s.plano) || s.acomodacao === 'ambulatorial';
    var internacaoTotal = ambulatorial ? 'Não se aplica (plano ambulatorial)'
      : (s.modalidade === 'pf' || menor ? 'Sem coparticipação' : 'Valor fixo R$ 180,00');
    var tetos = menor ? ['R$ 20,00','R$ 55,00','R$ 15,00','R$ 55,00'] : ['R$ 30,00','R$ 80,00','R$ 20,00','R$ 100,00'];
    function pct(teto) { return '30% limitado a ' + teto; }
    return {
      grupo: menor ? 'menor' : 'maior',
      tetos: tetos.concat(['R$ 79,00', 'R$ 42,00']).map(function (t) { return Number(String(t).replace(/[^0-9,]/g, '').replace(',', '.')) || 0; }),
      total: [
        ['Consultas eletivas', pct(tetos[0])],
        ['Consultas de urgência', pct(tetos[1])],
        ['Exames simples', pct(tetos[2])],
        ['Exames complexos', pct(tetos[3])],
        ['Terapias especiais', 'Valor fixo R$ 79,00'],
        ['Demais terapias', 'Valor fixo R$ 42,00'],
        ['Internações (rede credenciada)', internacaoTotal]
      ],
      parcial: [
        ['Consultas eletivas', 'Sem coparticipação'],
        ['Consultas de urgência', 'Sem coparticipação'],
        ['Exames simples', 'Sem coparticipação'],
        ['Exames complexos', 'Sem coparticipação'],
        ['Terapias especiais', 'Valor fixo R$ 79,00'],
        ['Demais terapias', 'Valor fixo R$ 42,00'],
        ['Internações (rede credenciada)', ambulatorial ? 'Não se aplica (plano ambulatorial)' : 'Sem coparticipação']
      ]
    };
  }
  function carenciasGrupos(s, hoje) {
    var ambulatorial = /ambulatorial/.test(s.plano) || s.acomodacao === 'ambulatorial';
    var zero = carenciaZeroPME(s);
    var aConfirmar = pracaRegional(s.regiao) || operadoraDoPlano(s.plano) === 'notredame';
    var txtConfirmar = 'A confirmar no fechamento (' + (operadoraDoPlano(s.plano) === 'notredame' ? 'NotreDame' : rotuloPraca(s.regiao)) + ')';
    var prazoB = aConfirmar ? txtConfirmar : zero ? 'Sem carência (PME 30+ vidas)'
      : isencaoDezembro(s, hoje)
      ? '24 horas (sem carência em dezembro, propostas até 31/12/2026)'
      : (s.modalidade === 'pf' ? '90 dias' : '60 dias');
    var prazo = function (normal) { return aConfirmar ? txtConfirmar : zero ? 'Sem carência (PME 30+ vidas)' : normal; };
    return [
      ['A', 'Urgência e emergência', 'Acidentes pessoais e complicações gestacionais (ref. CONSU nº 13/98).', aConfirmar ? '24 horas (confirmar demais prazos no fechamento)' : prazo('24 horas')],
      ['B', 'Consultas e exames simples', 'Consultas, exames laboratoriais simples e raio-X simples, conforme rol e regras do plano.', prazoB],
      ['C', 'Outros exames', 'Exames cardiológicos, oftalmológicos e de otorrino simples, raio-X contrastado, ultrassom e similares.',
        pracaRegional1(s.regiao) && !aConfirmar ? (zero ? 'Sem carência (PME 30+ vidas)' : s.modalidade === 'pf' ? '90 dias' : s.vidas <= 1 ? '180 dias' : s.vidas <= 15 ? '60 dias' : '24 horas') : prazo('180 dias')],
      ['D', ambulatorial ? 'Terapias e exames especiais' : 'Internações, cirurgias, terapias e exames especiais',
        'Inclui tomografia, ressonância, endoscopia, colonoscopia e medicina nuclear, conforme cobertura do plano.', prazo('180 dias')],
      ['E', 'Parto a termo', 'Somente planos com obstetrícia.', ambulatorial ? 'Não se aplica' : prazo('300 dias')],
      ['F', 'Doenças e lesões preexistentes (CPT)', 'Cobertura parcial temporária para alta complexidade, cirurgias e leitos de alta tecnologia.', prazo('730 dias')]
    ];
  }
  function rotuloRede(s) {
    var mapa = {
      'nosso-medico': 'Nosso Médico RMSP',
      'smart-up': s.modalidade === 'pf' ? 'Smart UP (PF)' : 'Smart UP',
      'smart-up-ambulatorial': 'Smart UP Ambulatorial',
      'smart-flex': 'Smart Flex',
      'smart-prime': 'Smart Prime',
      'smart-rio': 'Smart Rio',
      'smart-rio-ambulatorial': 'Smart Rio Ambulatorial',
      'smart-200-rio': 'Smart 200 RIO',
      'smart-300-rj': 'Smart 300',
      'smart-500-rj': 'Smart 500',
      'smart-prime-rj': 'Smart Prime',
      'smart-300': 'Smart 300',
      'smart-500': 'Smart 500'
    };
    return mapa[s.plano] || null;
  }
  function avisoAmbulatorialRede(s) {
    return (/ambulatorial/.test(s.plano || '') || s.acomodacao === 'ambulatorial')
      ? 'Plano ambulatorial: sem internação/acomodação — hospitais/unidades listados atendem consultas, exames e urgência até 12h, sem internação.' : '';
  }
  function planoBaseRede(plano) {
    return String(plano || '').replace(/-sem-odonto$/, '')
      .replace(/-(fortaleza|goiania|anapolis|juazeiro|rio-verde|quirinopolis)$/, '')
      .replace(/-vale-do-paraiba$/, function(m){ return m; });
  }
  function planoValidoNaPraca(regiao, plano) {
    var lista = (typeof PLANOS_REDE_PRACA !== 'undefined' && PLANOS_REDE_PRACA[regiao]) || null;
    if (!lista) return true;
    var base = planoBaseRede(plano);
    return lista.indexOf(plano) !== -1 || lista.indexOf(base) !== -1 ||
      lista.some(function (x) { return planoBaseRede(x) === base; });
  }
  var AVISO_ESCOPO_PRACA = 'Rede própria da praça (base NotreOne 15/12/2026), sem fonte separada por plano — atendimento de cada plano a confirmar na contratação.';
  function redeDoPlano(unidades, s) {
    if (!s || !planoValidoNaPraca(s.regiao, s.plano)) return null;
    if (pracaRegional(s.regiao)) {
      var nmR = s.plano.indexOf('nosso-medico') === 0;
      var redesRegionais = {
        goiania: { cidade: 'Goiânia - GO', aviso: 'Rede própria Goiás no NotreOne (15/12/2026): 18 unidades em Goiânia. Confirmar lista vigente na contratação.',
          unidades: [['Hospital América','Hospital materno-infantil/pediátrico','Al. Cel. Joaquim de Bastos, 120, Setor Marista'],['Hospital Jardim América','Hospital geral adulto','Rua C-148, 1280, Jardim América'],['Hospital Promed','Hospital','Rua C-184, 401, Jardim América'],['Pronto Atendimento Cora Coralina','Pronto Atendimento','Av. Anhanguera, 11231, Esplanada dos Anicuns'],['Centro de Imagem Jardim América','Clínica/Imagem',''],['Clínica Areião','Clínica',''],['Clínica Avenida 85','Clínica',''],['Clínica C-139','Clínica',''],['Clínica C-147','Clínica',''],['Clínica Castelo Branco','Clínica',''],['Clínica Cardiologia Jardim América','Clínica',''],['Clínica Nova Suíça','Clínica',''],['Clínica Rio Araguaia','Clínica',''],['Clínica Setor Bueno','Clínica',''],['Clínica Setor dos Funcionários','Clínica',''],['Clínica Setor Oeste','Clínica',''],['Clínica Setor Sul','Clínica',''],['Diagnóstico Goiânia','Diagnóstico','Rua C-149, 1400, Jardim América']] },
        anapolis: { cidade: 'Anápolis - GO', aviso: 'Rede própria Anápolis no NotreOne (15/12/2026): 3 unidades, sem hospital próprio listado — internação depende da rede regional (Goiânia), confirmar na contratação.',
          unidades: [['Pronto Atendimento Anápolis','Pronto Atendimento',''],['Clínica Anápolis','Clínica',''],['Diagnóstico Anápolis','Diagnóstico','']] },
        'rio-verde': { cidade: 'Rio Verde - GO', aviso: 'Rede própria Rio Verde no NotreOne (15/12/2026): 3 unidades. Confirmar lista vigente na contratação.',
          unidades: [['Hospital Santa Terezinha','Hospital/PS',''],['Clínica Rio Verde','Clínica',''],['Diagnóstico Rio Verde','Diagnóstico','']] },
        quirinopolis: { cidade: 'Quirinópolis - GO', aviso: 'Rede própria Quirinópolis no NotreOne (15/12/2026): 3 unidades, sem hospital próprio listado — confirmar internação/rede regional na contratação.',
          unidades: [['Pronto Atendimento Quirinópolis','Pronto Atendimento',''],['Clínica Quirinópolis','Clínica',''],['Diagnóstico Quirinópolis','Diagnóstico','']] },
        juazeiro: { cidade: 'Juazeiro do Norte - CE', aviso: 'Rede própria Juazeiro do Norte no NotreOne (15/12/2026): 3 unidades. Confirmar lista vigente na contratação.',
          unidades: [['Hospital Padre Cícero','Hospital/PS',''],['Clínica Juazeiro do Norte','Clínica',''],['Diagnóstico Juazeiro do Norte','Diagnóstico','']] }
      };
      if (redesRegionais[s.regiao]) {
        var rr = redesRegionais[s.regiao];
        var listaR = rr.unidades.map(function (u) { return { city: rr.cidade, name: u[0], address: u[2] || '', type: u[1], network: 'Própria', plans: [] }; });
        var pcR = {}; pcR[rr.cidade] = listaR;
        return { rotulo: rotuloPlano(s.plano), escopo: 'praca', praca: rotuloPraca(s.regiao), total: listaR.length, listadas: listaR.length,
          cidades: [rr.cidade], porCidade: pcR, aviso: [AVISO_ESCOPO_PRACA, rr.aviso, avisoAmbulatorialRede(s)].filter(Boolean).join(' ') };
      }
      if (s.regiao === 'fortaleza') {
        var lista = [];
        if (nmR) ['Nosso Médico MSF Maracanaú'].forEach(function(n){lista.push({city:n.indexOf('Maracanaú')!==-1?'Maracanaú - CE':'Fortaleza - CE',name:n,address:'',type:'Núcleo Nosso Médico',network:'Própria',plans:[]});});
        [['Hospital Aldeota','Hospital','Av. Pe. Antônio Tomás, 2056, Aldeota'],['Hospital Antônio Prudente','Hospital','Av. Aguanambi, 1827, Fátima'],['Hosp. e Maternidade Eugênia Pinheiro','Maternidade','Av. Heráclito Graça, 500, Centro'],['Hospital Luís França','Hospital pediátrico','Av. Heráclito Graça, 100, Centro'],['Hospital Santa Maria','Hospital','Rua Eusébio de Souza, 1560, José Bonifácio'],['Pronto Atendimento Bezerra de Menezes','Pronto Atendimento','Rua Ribeiro da Silva, 727, São Geraldo'],['Pronto Atendimento Mário Barreto','Pronto Atendimento','Rua São Raimundo, 1781, Cambeba'],['Pronto Atendimento Parangaba','Pronto Atendimento','Av. Godofredo Maciel, 88, Parangaba']].forEach(function(u){lista.push({city:'Fortaleza - CE',name:u[0],address:u[2],type:u[1],network:'Própria',plans:[]});});
        ['Antônio Sales','Aquarela','Barão de Studart','Conjunto Ceará','Dom Manuel','Francisco Sá','Harmony','Heráclito Graça','Isaac Newton','Joaquim Távora','José Walter','Lobo Filho','Messejana','Monte Castelo','Montese','Pereira Filgueiras','Presidente Kennedy','Rodrigues Júnior','Santos Dumont','São Gerardo'].forEach(function(n){lista.push({city:'Fortaleza - CE',name:'Clínica ' + n,address:'',type:'Clínica',network:'Própria',plans:[]});});
        ['Conjunto Ceará','Heráclito Graça','Lobo Filho','Padre Valdevino','Parangaba'].forEach(function(n){lista.push({city:'Fortaleza - CE',name:'Diagnóstico ' + n,address:'',type:'Diagnóstico',network:'Própria',plans:[]});});
        var pc={}; lista.forEach(function(u){(pc[u.city]=pc[u.city]||[]).push(u);});
        var mix = /mix/.test(s.plano);
        return { rotulo: rotuloPlano(s.plano), escopo: 'praca', praca: 'Fortaleza/CE', total: mix ? 233 : lista.length, listadas: lista.length, cidades: Object.keys(pc).sort(), porCidade: pc,
          aviso: [AVISO_ESCOPO_PRACA, mix ? 'Nosso Plano Mix PF: 233 unidades na base em Fortaleza no NotreOne (33 próprias + 3 hospitais credenciados + 197 clínicas/laboratórios credenciados); listadas nesta proposta: ' + lista.length + ' próprias nomeadas — as 200 credenciadas não estão listadas, lista completa a confirmar na contratação.'
            : 'Rede própria Fortaleza no NotreOne (15/12/2026): 33 unidades na cidade (40 em 4 cidades da região). Confirmar lista vigente na contratação.',
            avisoAmbulatorialRede(s)].filter(Boolean).join(' ') };
      }
    }
    if (s.regiao === 'sjc') return { rotulo: rotuloPlano(s.plano), escopo: 'praca', praca: rotuloPraca(s.regiao), total: 0, listadas: 0, cidades: [], porCidade: {}, aviso: ['Rede Vale do Paraíba (São José dos Campos e cidades da filial no PDF de comercialização) a confirmar na contratação — sem unidade presumida.', avisoAmbulatorialRede(s)].filter(Boolean).join(' ') };
    if (pracaRegional1(s.regiao)) {
      var redesR1 = {
        'ribeirao-preto': { cidade: 'Ribeirão Preto - SP', total: 12, unidades: [['Hospital Ribeirão Preto','Hospital'],['PA Ribeirão','Pronto Atendimento'],['PA Infantil','Pronto Atendimento'],['Clínica Jardim Sumaré','Clínica'],['Clínica Vila Seixas','Clínica'],['Clínica Ipiranga','Clínica'],['Clínica Campos Elíseos','Clínica'],['Clínica Ribeirão','Clínica'],['Diagnóstico Imagem','Diagnóstico'],['Hapvida Diagnóstico Brasil','Diagnóstico'],['HEMAC','Diagnóstico'],['Laboratório','Laboratório']] },
        araraquara: { cidade: 'Araraquara - SP', unidades: [['Hospital Araraquara','Hospital'],['Clínica Jardim Primavera','Clínica'],['Unidade de Araraquara','Unidade própria'],['Hemac Araraquara','Diagnóstico']] },
        barretos: { cidade: 'Barretos - SP', unidades: [['Hospital São Jorge','Hospital'],['PA Barretos','Pronto Atendimento'],['CEDIB','Diagnóstico'],['Diagnóstico Jardim Alvorada','Diagnóstico'],['HEMAC','Diagnóstico']] },
        jaboticabal: { cidade: 'Jaboticabal - SP', unidades: [['PA Jaboticabal','Pronto Atendimento'],['Laboratório São Francisco','Laboratório']], nota: 'Sem hospital próprio listado no NotreOne — confirmar internação/rede regional.' },
        limeira: { cidade: 'Limeira - SP', unidades: [['Hospital Medical','Hospital'],['Clínica de Especialidades','Clínica'],['Clínica Médica Limeira','Clínica'],['Clínica Oncológica','Clínica'],['Clínica Trajano de Barros','Clínica'],['Diagnóstico Vila São João','Diagnóstico']] },
        lins: { cidade: 'Lins - SP', unidades: [['Hospital Lins','Hospital'],['Clínica Lins','Clínica']] },
        marilia: { cidade: 'Marília - SP', unidades: [['Hospital Unimar (HBU)','Hospital'],['Pronto Atendimento Marília','Pronto Atendimento']] },
        franca: { cidade: 'Franca - SP', unidades: [['Hospital Regional','Hospital'],['Clínica e Diagnóstico Conceição','Clínica/Diagnóstico'],['Clínica Médica Franca','Clínica'],['Unidade de Franca','Unidade própria'],['Diagnóstico Campos Sales','Diagnóstico']] },
        piracicaba: { cidade: 'Piracicaba - SP', unidades: [['PA Piracicaba','Pronto Atendimento'],['Clínica Campos Sales','Clínica'],['Clínica Prudente de Moraes','Clínica'],['Clínica Florença Paulista','Clínica'],['Hospital Dia','Hospital Dia'],['Diagnóstico Frei Evaristo','Diagnóstico'],['Diagnóstico Madre Cecília','Diagnóstico']] },
        pirassununga: { cidade: 'Pirassununga - SP', unidades: [['Clínica e Diagnóstico Lauro Pozzi','Clínica/Diagnóstico'],['Unidade Oncologia','Oncologia'],['Unidade Pirassununga','Unidade própria']], nota: 'Sem hospital próprio listado no NotreOne — confirmar internação/rede regional.' },
        sertaozinho: { cidade: 'Sertãozinho - SP', unidades: [['Hospital Netto Campello','Hospital'],['Clínica Barão do Rio Branco','Clínica'],['Hemac','Diagnóstico']] },
        'sao-carlos': { cidade: 'São Carlos - SP', total: 2, unidades: [['Unidade São Carlos','Unidade própria'],['HEMAC','Diagnóstico']] },
        bauru: { cidade: 'Bauru - SP', total: 5, unidades: [['Hospital Bauru','Hospital'],['Clínica Rodrigues Abreu','Clínica'],['Análise Laboratorial','Laboratório'],['Diagnóstico Imagem','Diagnóstico'],['Hapvida Diagnóstico Rio Branco','Diagnóstico']] }
      };
      var r1 = redesR1[s.regiao];
      var listaR1 = r1.unidades.map(function (u) { return { city: r1.cidade, name: u[0], address: '', type: u[1], network: 'Própria', plans: [] }; });
      var pcR1 = {}; pcR1[r1.cidade] = listaR1;
      var totalR1 = r1.total || listaR1.length;
      return { rotulo: rotuloPlano(s.plano), escopo: 'praca', praca: rotuloPraca(s.regiao), total: totalR1, listadas: listaR1.length,
        cidades: [r1.cidade], porCidade: pcR1,
        aviso: AVISO_ESCOPO_PRACA + ' ' + (avisoAmbulatorialRede(s) ? avisoAmbulatorialRede(s) + ' ' : '') + 'Rede própria ' + rotuloPraca(s.regiao) + ' no NotreOne (15/12/2026): ' + totalR1 + ' unidade(s) na base, ' + listaR1.length + ' listada(s)' +
          (listaR1.length ? ' — ' + listaR1.map(function (u) { return u.name; }).join('; ') + '.' : ' (nomes a confirmar na contratação, sem unidade presumida).') +
          (r1.nota ? ' ' + r1.nota : '') + ' Confirmar lista vigente na contratação.' };
    }
    var rotulo = rotuloRede(s);
    if (!rotulo || !Array.isArray(unidades)) return null;
    function normCidade(x) { return String(x || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim(); }
    var cidadePraca = normCidade(String(rotuloPraca(s.regiao)).split('/')[0]);
    // Rede da filial: so cidades da area de comercializacao da praca
    // (Maua/Santo Andre = SBC, Suzano = Mogi, Praia Grande = Santos),
    // nunca a UF inteira nem so a cidade-sede.
    var cidadesFilial = {};
    ((typeof AREAS_COMERCIALIZACAO !== 'undefined' && AREAS_COMERCIALIZACAO[s.regiao]) || [])
      .forEach(function (c) { cidadesFilial[normCidade(c)] = true; });
    var vistos = {};
    var filtradas = unidades.filter(function (u) {
      if (!u || !Array.isArray(u.plans) || u.plans.indexOf(rotulo) === -1) return false;
      var cidade = normCidade(String(u.city || '').split('/')[0].split('-')[0]);
      var naPraca = Object.keys(cidadesFilial).length ? !!cidadesFilial[cidade] : cidade === cidadePraca;
      if (!naPraca) return false;
      var chaveUnidade = cidade + '|' + normCidade(u.name) + '|' + normCidade(u.address);
      if (vistos[chaveUnidade]) return false;
      vistos[chaveUnidade] = true;
      return true;
    });
    if (!filtradas.length) return null;
    var porCidade = {};
    filtradas.forEach(function (u) { (porCidade[u.city] = porCidade[u.city] || []).push(u); });
    Object.keys(porCidade).forEach(function (c) {
      porCidade[c].sort(function (a, b) { return String(a.name).localeCompare(String(b.name), 'pt-BR'); });
    });
    return { rotulo: rotulo, praca: rotuloPraca(s.regiao), total: filtradas.length, listadas: filtradas.length, cidades: Object.keys(porCidade).sort(), porCidade: porCidade, aviso: avisoAmbulatorialRede(s) };
  }
  function precoFaixa(prices, s, copart, faixa) {
    if (!prices) return null;
    var v = prices[chavePreco(s.modalidade, s.regiao, s.vidas, s.plano, s.acomodacao, copart, faixa)];
    return typeof v === 'number' && v > 0 ? v : null;
  }

  function normTexto(x) { return String(x || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim(); }
  function avisoValidadeTabela(referencia, campanhaFim, hoje) {
    var h = hoje ? new Date(hoje) : new Date(); h = new Date(h.getFullYear(), h.getMonth(), h.getDate());
    var fim = null;
    var m = String(campanhaFim || '31/12/2026').match(/(\d{2})\/(\d{2})\/(\d{4})/);
    if (m) fim = new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1]));
    var dias = fim ? Math.round((fim - h) / 86400000) : null;
    return { referencia: referencia || '', campanhaFim: campanhaFim || '31/12/2026', diasRestantes: dias,
      expirada: dias != null && dias < 0,
      texto: 'Tabela ref. ' + (referencia || 'dezembro/2026') + ' · campanha até ' + (campanhaFim || '31/12/2026') +
        (dias == null ? '' : dias < 0 ? ' — campanha encerrada, confirmar condições atuais no NotreOne' :
          dias === 0 ? ' — último dia da campanha' : ' — faltam ' + dias + ' dia(s)') };
  }
  // Base PDF Area de Comercializacao - Varejo Brasil: cada cidade pertence
  // a uma filial; so cota pela tabela da praca quando essa filial tem tabela
  // com fonte no cotador. Filial sem tabela: alerta, nunca presumir a tabela
  // de outra praca (ex.: Anapolis nao cota pela tabela de Goiania).
  // Formato: [filial, praca|null, UF, cidades separadas por |, nota opcional]
  var FILIAIS_COMERCIALIZACAO = [
    ['São Paulo/SP','sp','SP','São Paulo|Taboão da Serra|Carapicuíba|Guarulhos|Caieiras|Embu das Artes|Barueri|Osasco|Mairiporã|Embu-Guaçu|Jandira|Franco da Rocha|Itapecerica da Serra|Cotia|Itapevi'],
    ['Santos/SP','santos','SP','Santos|São Vicente|Praia Grande|Guarujá|Cubatão|Bertioga|Mongaguá'],
    ['São Bernardo do Campo/SP','sbc','SP','São Bernardo do Campo|Santo André|Diadema|São Caetano do Sul|Mauá|Ribeirão Pires|Rio Grande da Serra'],
    ['Sorocaba/SP','sorocaba','SP','Sorocaba|Votorantim|Araçoiaba da Serra|Salto de Pirapora|Alumínio|Piedade|Ibiúna|Iperó|São Roque|Porto Feliz|Salto|Itu|Cabreúva|Sarapuí|Araçariguama|Capela do Alto'],
    ['Americana/SP','americana','SP','Americana|Artur Nogueira|Cosmópolis|Nova Odessa|Santa Bárbara d\'Oeste'],
    ['Campinas/SP','campinas','SP','Campinas|Valinhos|Paulínia|Hortolândia|Jaguariúna|Pedreira|Indaiatuba|Monte Mor|Holambra|Sumaré|Elias Fausto|Santo Antônio de Posse|Amparo'],
    ['Jundiaí/SP','jundiai','SP','Jundiaí|Várzea Paulista|Louveira|Itupeva|Cajamar|Vinhedo|Itatiba'],
    ['Mogi das Cruzes/SP','mogi','SP','Mogi das Cruzes|Suzano|Poá|Itaquaquecetuba|Ferraz de Vasconcelos|Arujá|Guararema|Santa Isabel'],
    ['Rio de Janeiro/RJ','rj','RJ','Rio de Janeiro|Niterói|Duque de Caxias|São Gonçalo|São João de Meriti|Nilópolis|Belford Roxo|Mesquita|Nova Iguaçu|Magé|Itaboraí|Maricá|Queimados'],
    ['Fortaleza/CE','fortaleza','CE','Fortaleza|Aquiraz|Caucaia|Eusébio|Itaitinga|Maracanaú|Maranguape|Pacatuba'],
    ['Fortaleza/CE','fortaleza','CE','Pacajus|São Gonçalo do Amarante','somente ambulatorial nesta área (PDF) — confirmar plano/acomodação elegível'],
    ['Goiânia/GO','goiania','GO','Goiânia|Abadia de Goiás|Aparecida de Goiânia|Araçu|Aragoiânia|Goianira|Guapó|Nerópolis|Santo Antônio de Goiás|Senador Canedo|Trindade'],
    ['Anápolis/GO','anapolis','GO','Anápolis|Abadiânia|Campo Limpo de Goiás|Goianápolis|Ouro Verde de Goiás|Terezópolis de Goiás'],
    ['Rio Verde/GO','rio-verde','GO','Rio Verde|Jataí|Montividiu|Santa Helena de Goiás','filial Super Simples/PME no PDF'],
    ['Quirinópolis/GO','quirinopolis','GO','Quirinópolis|Paranaiguara','filial Super Simples/PME no PDF'],
    ['Juazeiro do Norte/CE','juazeiro','CE','Juazeiro do Norte|Barbalha|Caririaçu|Crato|Missão Velha'],
    ['Brasília/DF',null,'DF','Brasília'],
    ['Brasília/DF',null,'GO','Águas Lindas de Goiás|Cidade Ocidental|Formosa|Novo Gama|Planaltina|Santo Antônio do Descoberto|Valparaíso de Goiás'],
    ['Belo Horizonte/MG',null,'MG','Belo Horizonte|Contagem|Santa Luzia|Juatuba|Igarapé|Sabará|Lagoa Santa|Nova Lima|Brumadinho|São José da Lapa|Esmeraldas|Vespasiano|Ibirité|Betim|Confins|Sarzedo|Rio Acima|Raposos|Ribeirão das Neves|São Joaquim de Bicas|Pedro Leopoldo|Mário Campos'],
    ['Divinópolis/MG',null,'MG','Divinópolis|São Sebastião do Oeste|Nova Serrana|São Gonçalo do Pará|Perdigão|Pitangui|Leandro Ferreira|Carmo do Cajuru|Onça de Pitangui|Carmo da Mata|Bom Despacho|Cláudio|Pará de Minas|Itaúna|Conceição do Pará|Mateus Leme|Araújos|Pedra do Indaiá|Igaratinga|Santo Antônio do Monte'],
    ['Alfenas/MG',null,'MG','Alfenas|Campos Gerais|Fama|Alterosa|Areado|Campestre|Poço Fundo|Serrania|Botelhos|Cabo Verde'],
    ['Poços de Caldas/MG',null,'MG','Poços de Caldas|Bandeira do Sul|Divinolândia|Caconde|São João da Boa Vista|Campestre|Monte Belo|São José do Rio Pardo|Águas da Prata|Santa Rita de Caldas|São Sebastião da Grama|Andradas|Vargem Grande do Sul|Ibitiúra de Minas'],
    ['Varginha/MG',null,'MG','Varginha|Elói Mendes|Três Corações|Paraguaçu|Cambuquira|Carmo da Cachoeira|Monsenhor Paulo|Santana da Vargem|Cordislândia|Três Pontas|Campanha|São Bento Abade'],
    ['Uberaba/MG',null,'MG','Uberaba'],['Uberlândia/MG',null,'MG','Uberlândia'],
    ['Salvador/BA',null,'BA','Salvador|Candeias|Lauro de Freitas|Simões Filho|Vera Cruz'],
    ['Feira de Santana/BA',null,'BA','Feira de Santana|Antônio Cardoso|Conceição do Jacuípe|São Gonçalo dos Campos'],
    ['Camaçari/BA',null,'BA','Camaçari'],
    ['Belém/PA',null,'PA','Belém|Ananindeua'],['Parauapebas/PA',null,'PA','Parauapebas|Curionópolis'],
    ['Teresina/PI',null,'PI','Teresina|Demerval Lobão|Nazária'],['Teresina/PI',null,'MA','Timon'],
    ['São Luís/MA',null,'MA','São Luís|Paço do Lumiar|Raposa|São José de Ribamar'],
    ['Recife/PE',null,'PE','Recife|Abreu e Lima|Cabo de Santo Agostinho|Camaragibe|Goiana|Igarassu|Itapissuma|Jaboatão dos Guararapes|Moreno|Olinda|Paulista|São Lourenço da Mata'],
    ['Natal/RN',null,'RN','Natal|Extremoz|Macaíba|Parnamirim|São Gonçalo do Amarante'],
    ['Mossoró/RN',null,'RN','Mossoró|Baraúna|Serra do Mel|Tibau'],
    ['Manaus/AM',null,'AM','Manaus|Careiro da Várzea|Iranduba'],
    ['Aracaju/SE',null,'SE','Aracaju|Barra dos Coqueiros|Laranjeiras|Nossa Senhora do Socorro|São Cristóvão'],
    ['Campina Grande/PB',null,'PB','Campina Grande|Fagundes|Lagoa Seca|Massaranduba|Puxinanã|Queimadas'],
    ['João Pessoa/PB',null,'PB','João Pessoa|Bayeux|Cabedelo|Conde|Santa Rita'],
    ['Maceió/AL',null,'AL','Maceió|Coqueiro Seco|Marechal Deodoro|Rio Largo|Santa Luzia do Norte|Satuba'],
    ['Cuiabá/MT',null,'MT','Cuiabá|Várzea Grande'],
    ['Rondonópolis/MT',null,'MT','Rondonópolis|Juscimeira|Pedra Preta|São José do Povo'],
    ['Campo Grande/MS',null,'MS','Campo Grande|Jaraguari|Nova Alvorada do Sul|Ribas do Rio Pardo|Sidrolândia|Terenos'],
    ['Dourados/MS',null,'MS','Dourados|Deodápolis|Douradina|Fátima do Sul|Itaporã|Rio Brilhante'],
    ['Três Lagoas/MS',null,'MS','Três Lagoas'],
    ['Ribeirão Preto/SP','ribeirao-preto','SP','Ribeirão Preto|Brodowski|Cravinhos|Dumont|Guatapará|Jardinópolis|Luís Antônio|Serrana'],
    ['Araraquara/SP','araraquara','SP','Araraquara|Américo Brasiliense|Boa Esperança do Sul|Gavião Peixoto|Matão|Motuca|Rincão|Santa Lúcia'],
    ['Barretos/SP','barretos','SP','Barretos|Colina|Colômbia|Guaíra|Guaraci|Jaborandi|Olímpia|Severínia'],
    ['Jaboticabal/SP','jaboticabal','SP','Jaboticabal|Guariba|Monte Alto|Taiúva|Taquaral|Taquaritinga'],
    ['Leme/SP',null,'SP','Leme|Araras','sem venda Hapvida/NotreDame no NotreOne (15/12/2026) — não cotar PF nem PJ; rede própria existe, mas sem tabela de venda'],
    ['Limeira/SP','limeira','SP','Limeira|Cordeirópolis|Engenheiro Coelho|Iracemápolis'],
    ['Lins/SP','lins','SP','Lins|Cafelândia|Getulina|Guaiçara|Sabino'],
    ['Marília/SP','marilia','SP','Marília|Álvaro de Carvalho|Campos Novos Paulista|Echaporã|Guaimbê|Júlio Mesquita|Ocauçu|Oriente|Pompeia|Vera Cruz'],
    ['São José dos Campos/SP','sjc','SP','São José dos Campos|Caçapava|Igaratá|Jacareí|Monteiro Lobato|Santa Branca|Paraibuna|Taubaté'],
    ['Franca/SP','franca','SP','Franca|Cristais Paulista|Patrocínio Paulista|Restinga|Ribeirão Corrente|São José da Bela Vista'],
    ['Piracicaba/SP','piracicaba','SP','Piracicaba|Capivari|Charqueada|Ipeúna|Laranjal Paulista|Rio Claro|Rio das Pedras|Saltinho|Santa Maria da Serra|São Pedro|Tietê'],
    ['Pirassununga/SP','pirassununga','SP','Pirassununga|Aguaí|Analândia|Porto Ferreira|Santa Cruz da Conceição|Santa Cruz das Palmeiras|Santa Rita do Passa Quatro'],
    ['Sertãozinho/SP','sertaozinho','SP','Sertãozinho|Barrinha|Pitangueiras|Pontal'],
    ['São Carlos/SP','sao-carlos','SP','São Carlos|Descalvado|Ibaté|Itirapina|Ribeirão Bonito'],
    ['Bauru/SP','bauru','SP','Bauru|Agudos|Arealva|Avaí|Duartina|Pederneiras|Piratininga'],
    ['Joinville/SC',null,'SC','Joinville|Araquari|Garuva|São Francisco do Sul'],
    ['Balneário Camboriú/SC',null,'SC','Balneário Camboriú|Camboriú|Itajaí|Navegantes|Itapema|Bombinhas|Porto Belo|Ilhota|Penha|Balneário Piçarras|Tijucas'],
    ['Curitiba/PR',null,'PR','Curitiba|Almirante Tamandaré|Colombo|Pinhais|Araucária|Campo Magro|Itaperuçu|Campina Grande do Sul|Campo Largo|Rio Branco do Sul|Quatro Barras|São José dos Pinhais|Piraquara|Fazenda Rio Grande'],
    ['Londrina/PR',null,'PR','Londrina|Arapongas|Rolândia|Cambé|Jataizinho|Ibiporã|Primeiro de Maio'],
    ['Maringá/PR',null,'PR','Maringá|Ângulo|Iguaraçu|Floresta|Marialva|Sarandi|Paiçandu|Mandaguaçu'],
    ['Porto Alegre/RS',null,'RS','Porto Alegre|Eldorado do Sul|Alvorada|Cachoeirinha|Viamão|Guaíba|Gravataí'],
    ['Novo Hamburgo/RS',null,'RS','Novo Hamburgo|Araricá|Dois Irmãos|Estância Velha|Ivoti|Nova Hartz|Parobé|São Sebastião do Caí|Sapiranga'],
    ['São Leopoldo/RS',null,'RS','São Leopoldo|Capela de Santana|Campo Bom|Montenegro|Portão'],
    ['Canoas/RS',null,'RS','Canoas|Esteio|Nova Santa Rita|Sapucaia do Sul']
  ];
  function mapearCidadeComercializacao(clienteCidade) {
    var bruto = String(clienteCidade || '').trim();
    if (!bruto) return null;
    var m = bruto.match(/^(.*?)[\/\-–]\s*([A-Za-z]{2})$/) ||
      bruto.match(/^(.*\S)\s+(AC|AL|AM|AP|BA|CE|DF|ES|GO|MA|MG|MS|MT|PA|PB|PE|PI|PR|RJ|RN|RO|RR|RS|SC|SE|SP|TO)$/i);
    var cidade = normTexto(m ? m[1] : bruto.split('/')[0]);
    var uf = m ? m[2].toUpperCase() : '';
    var achados = [];
    FILIAIS_COMERCIALIZACAO.forEach(function (f) {
      var cidades = f[3].split('|');
      for (var i = 0; i < cidades.length; i++) {
        if (normTexto(cidades[i]) === cidade && (!uf || f[2] === uf)) {
          achados.push({ cidade: cidades[i], uf: f[2], filial: f[0], praca: f[1],
            tabela: f[1] ? rotuloPraca(f[1]) : null, nota: f[4] || '' });
          break;
        }
      }
    });
    if (!achados.length) return { cidade: bruto, uf: uf, filial: null, praca: null, tabela: null, nota: '',
      alerta: bruto + ' não consta no mapa de área de comercialização (PDF) do cotador — confirmar elegibilidade, filial e tabela no NotreOne antes de fechar, sem presumir venda, preço ou rede local.' };
    // Sem UF e cidade homonima em pracas diferentes: nao presumir.
    var pracas = achados.map(function (a) { return a.praca || a.filial; });
    if (!uf && pracas.filter(function (v, i) { return pracas.indexOf(v) === i; }).length > 1) {
      return { cidade: bruto, uf: '', filial: null, praca: null, tabela: null, nota: '', ambiguo: true,
        alerta: bruto + ' existe em mais de uma filial (' + achados.map(function (a) { return a.filial; }).join(', ') +
          ') — informe a UF (ex.: ' + achados[0].cidade + '/' + achados[0].uf + ') para aplicar a tabela certa, sem presumir.' };
    }
    var a = achados[0];
    a.alerta = a.praca
      ? a.cidade + '/' + a.uf + ' é área da filial ' + a.filial + ' — tabela aplicada: ' + a.tabela + '.' +
        (a.nota ? ' Atenção: ' + a.nota + '.' : '')
      : a.cidade + '/' + a.uf + ' consta na área da filial ' + a.filial + ' (PDF), mas essa filial não tem tabela com fonte no cotador' +
        (a.nota ? ' (' + a.nota + ')' : '') +
        ' — não cotar pela tabela de outra praça; confirmar valores, planos e rede no NotreOne antes de propor.';
    return a;
  }

  // Autocomplete de cidade igual ao NotreOne: digitar filtra as cidades da
  // area de comercializacao (sem acento), selecionar aplica filial/tabela.
  function buscarCidadesComercializacao(termo, limite) {
    var t = normTexto(termo).replace(/\s*[\/\-]\s*[a-z]{2}$/, '').trim();
    if (t.length < 2) return [];
    var max = Math.max(1, Math.min(30, Number(limite) || 12));
    var vistos = {}, achados = [];
    FILIAIS_COMERCIALIZACAO.forEach(function (f) {
      f[3].split('|').forEach(function (cidade) {
        var chave = normTexto(cidade) + '/' + f[2] + '/' + f[0];
        if (vistos[chave]) return; vistos[chave] = true;
        var n = normTexto(cidade), score = -1;
        if (n === t) score = 0;
        else if (n.indexOf(t) === 0) score = 1;
        else if (n.split(/\s+/).some(function (w) { return w.indexOf(t) === 0; })) score = 2;
        else if (n.indexOf(t) !== -1) score = 3;
        if (score < 0) return;
        achados.push({ cidade: cidade, uf: f[2], filial: f[0], praca: f[1],
          tabela: f[1] ? rotuloPraca(f[1]) : null, nota: f[4] || '',
          rotulo: cidade + '/' + f[2], _score: score });
      });
    });
    achados.sort(function (a, b) {
      return a._score - b._score || (b.praca ? 1 : 0) - (a.praca ? 1 : 0) ||
        a.cidade.localeCompare(b.cidade, 'pt-BR') || a.uf.localeCompare(b.uf);
    });
    return achados.slice(0, max).map(function (a) { delete a._score; return a; });
  }
  var AREAS_COMERCIALIZACAO = {};
  FILIAIS_COMERCIALIZACAO.forEach(function (f) {
    if (f[1]) AREAS_COMERCIALIZACAO[f[1]] = (AREAS_COMERCIALIZACAO[f[1]] || []).concat(f[3].split('|'));
  });
  function alertaCidadeCliente(clienteCidade, rede, s) {
    if (!String(clienteCidade || '').trim()) return '';
    var mapa = mapearCidadeComercializacao(clienteCidade);
    if (!mapa.filial) return mapa.alerta;
    if (!mapa.praca) return mapa.alerta;
    if (mapa.praca !== s.regiao) return 'Atenção: ' + clienteCidade + ' é área da filial ' + mapa.filial +
      ', tabela ' + mapa.tabela + ', mas esta cotação está na praça ' + rotuloPraca(s.regiao) +
      ' — trocar a tabela antes de fechar, sem presumir o preço de outra praça.' + (mapa.nota ? ' ' + mapa.nota + '.' : '');
    if (/somente ambulatorial/.test(mapa.nota || '')) {
      var amb = /ambulatorial/.test(s.plano || '') || s.acomodacao === 'ambulatorial';
      return '⚠️ ATENÇÃO: ' + clienteCidade + ' é área somente ambulatorial (PDF de comercialização) — ' +
        (amb ? 'confirmar se este plano ambulatorial é elegível nesta cidade antes de fechar, sem presumir internação.'
             : 'este plano (' + (s.acomodacao || 'sem acomodação informada') + ') NÃO deve ser proposto para esta cidade; filtrar só ambulatorial elegível e confirmar no NotreOne antes de fechar.');
    }
    var cidade = normTexto(mapa.cidade);
    var temUnidade = rede && rede.cidades.some(function (c) { return normTexto(String(c).split('/')[0].split('-')[0]) === cidade; });
    if (!temUnidade) return clienteCidade + ' está na área de comercialização da filial ' + mapa.filial +
      ' (tabela ' + mapa.tabela + '), mas nenhuma unidade deste plano consta na cidade na base do cotador — confirmar unidade mais próxima e deslocamento com o cliente.' +
      (mapa.nota ? ' Atenção: ' + mapa.nota + '.' : '');
    return mapa.nota ? 'Atenção: ' + clienteCidade + ' — ' + mapa.nota + '.' : '';
  }
  function buscarHospital(unidades, termo, limite) {
    var t = normTexto(termo);
    if (!t || !Array.isArray(unidades)) return [];
    var max = limite == null ? 30 : limite;
    return unidades.filter(function (u) {
      return u && normTexto([u.name, u.city, u.address, u.type, u.category].join(' ')).indexOf(t) !== -1;
    }).slice(0, max).map(function (u) {
      return { nome: u.name || '', cidade: u.city || '', endereco: u.address || '', tipo: u.type || u.category || '',
        rede: u.network || '', planos: Array.isArray(u.plans) ? u.plans.slice() : [] };
    });
  }

  // Consulta de rede (cidade/plano/hospital) sobre a mesma base do cotador:
  // SP/RJ vem das unidades do site (plans), filiais regionais/Regional 1
  // das listas nomeadas do NotreOne. Sem unidade inventada: praca sem
  // lista nomeada devolve aviso de confirmar na contratacao.
  var PLANOS_REDE_PRACA = {
    sp: ['nosso-medico','smart-up','smart-flex','smart-prime','smart-up-ambulatorial','smart-up-50mais'],
    santos: ['nosso-medico','smart-up','smart-flex','smart-prime'],
    campinas: ['nosso-medico','smart-up','smart-flex','smart-prime','smart-300','smart-500'],
    jundiai: ['nosso-medico','smart-up','smart-flex','smart-prime','smart-300','smart-500'],
    mogi: ['nosso-medico','smart-up','smart-flex','smart-prime'],
    sbc: ['nosso-medico','smart-up','smart-flex','smart-prime'],
    sorocaba: ['nosso-medico','smart-up','smart-flex','smart-prime','smart-300','smart-500'],
    americana: ['nosso-medico','smart-up','smart-flex','smart-prime','smart-300','smart-500'],
    rj: ['smart-rio','smart-200-rio','smart-300-rj','smart-500-rj','smart-prime-rj','smart-rio-ambulatorial','smart-rio-50mais'],
    sjc: ['nosso-medico-vale-do-paraiba','nosso-plano-vale-do-paraiba','pleno-vale-do-paraiba'],
    fortaleza: ['nosso-plano','nosso-medico','nosso-plano-mix'],
    goiania: ['nosso-medico','nosso-plano'], anapolis: ['nosso-medico','nosso-plano'],
    juazeiro: ['nosso-medico','nosso-plano'],
    'rio-verde': ['integrado','pleno'], quirinopolis: ['integrado','pleno'],
    'ribeirao-preto': ['nosso-medico','nosso-plano','pleno'], araraquara: ['nosso-medico','nosso-plano','pleno'],
    lins: ['nosso-medico','nosso-plano','pleno'], franca: ['nosso-medico','nosso-plano','pleno'],
    sertaozinho: ['nosso-medico','nosso-plano','pleno'], bauru: ['nosso-medico','nosso-plano','pleno'],
    limeira: ['nosso-medico','nosso-plano'],
    barretos: ['integrado','pleno'], marilia: ['integrado','pleno'], piracicaba: ['integrado','pleno'],
    pirassununga: ['integrado','pleno'], 'sao-carlos': ['integrado','pleno'], jaboticabal: ['integrado','pleno','nosso-plano'],
    leme: []
  };
  function planosRedePraca(regiao) { return (PLANOS_REDE_PRACA[regiao] || []).slice(); }
  function unidadesRegionaisNomeadas() {
    var out = [];
    Object.keys(PLANOS_REDE_PRACA).forEach(function (regiao) {
      if (!pracaRegional(regiao) && !pracaRegional1(regiao)) return;
      var plano = planosRedePraca(regiao)[0];
      var rede = redeDoPlano([], { regiao: regiao, plano: plano, modalidade: 'pj', acomodacao: 'enfermaria' });
      if (!rede) return;
      Object.keys(rede.porCidade || {}).forEach(function (cidade) {
        rede.porCidade[cidade].forEach(function (u) {
          out.push({ nome: u.name, cidade: u.city, endereco: u.address || '', tipo: u.type || '',
            rede: u.network || 'Própria', planos: [], escopo: 'praca', praca: rotuloPraca(regiao) });
        });
      });
    });
    return out;
  }
  function consultarRede(unidades, filtros) {
    filtros = filtros || {};
    var praca = filtros.praca || '';
    var avisoCidade = '';
    if (!praca && filtros.cidade) {
      var mapa = mapearCidadeComercializacao(filtros.cidade);
      if (mapa && mapa.praca) praca = mapa.praca;
      else if (mapa && mapa.filial) avisoCidade = filtros.cidade + ' está na área da filial ' + mapa.filial +
        ', sem tabela/rede Hapvida no CRM — confirmar no NotreOne.';
      else if (mapa) avisoCidade = mapa.alerta;
      else avisoCidade = 'Cidade não encontrada na área de comercialização — conferir grafia/elegibilidade no NotreOne.';
    }
    var termo = normTexto(filtros.termo);
    if (termo) {
      // Busca por hospital aplica cidade + praca + plano JUNTOS, antes
      // de truncar; total e o encontrado, unidades e a pagina mostrada.
      var achados = buscarHospital(unidades, filtros.termo, Infinity).map(function (u) {
        var mU = mapearCidadeComercializacao(u.cidade);
        u.praca = mU && mU.praca ? rotuloPraca(mU.praca) : (mU && mU.filial ? mU.filial : 'a confirmar');
        u._pracaCodigo = mU && mU.praca ? mU.praca : '';
        return u;
      });
      unidadesRegionaisNomeadas().forEach(function (u) {
        if (normTexto([u.nome, u.cidade, u.endereco, u.tipo].join(' ')).indexOf(termo) !== -1) {
          var mR = mapearCidadeComercializacao(u.cidade);
          u._pracaCodigo = mR && mR.praca ? mR.praca : '';
          achados.push(u);
        }
      });
      var vistos = {};
      achados = achados.filter(function (u) {
        var k = normTexto(u.nome) + '|' + normTexto(u.cidade);
        if (vistos[k]) return false; vistos[k] = true; return true;
      });
      if (filtros.cidade) {
        var cidadeFiltro = normTexto(String(filtros.cidade).split('/')[0].split('-')[0]);
        achados = achados.filter(function (u) {
          return normTexto(String(u.cidade).split('/')[0].split('-')[0]) === cidadeFiltro;
        });
      }
      if (praca) achados = achados.filter(function (u) { return u._pracaCodigo === praca; });
      var inconclusivos = 0;
      if (filtros.plano) {
        var rotuloFiltro = normTexto(rotuloPlano(filtros.plano));
        achados = achados.filter(function (u) {
          if (!(u.planos || []).length) { inconclusivos++; return false; }
          return (u.planos || []).some(function (pl) { return normTexto(pl) === rotuloFiltro; });
        });
      }
      var totalAchados = achados.length;
      achados = achados.slice(0, 60);
      achados.forEach(function (u) { delete u._pracaCodigo; });
      var avisoBusca = avisoCidade || (totalAchados ? 'Confira se o plano do cliente atende na unidade antes de confirmar — rede sujeita a alteração.'
        : 'Nenhuma unidade com esse nome' + (filtros.cidade || praca || filtros.plano ? ' nesta combinação de cidade/praça/plano' : '') + ' na base do CRM — confirmar no NotreOne, sem presumir atendimento.');
      if (inconclusivos) avisoBusca += ' ' + inconclusivos + ' unidade(s) da rede própria da praça sem atribuição por plano na base — resultado inconclusivo para este plano, confirmar no NotreOne.';
      if (totalAchados > achados.length) avisoBusca += ' Mostrando ' + achados.length + ' de ' + totalAchados + ' unidades encontradas — refine a busca.';
      return { praca: praca, rotulo: filtros.plano ? rotuloPlano(filtros.plano) : '', total: totalAchados,
        listadas: achados.length, unidades: achados, aviso: avisoBusca };
    }
    if (!praca) return { praca: '', rotulo: '', total: 0, unidades: [],
      aviso: avisoCidade || 'Escolha a cidade ou a praça, ou busque pelo nome do hospital/unidade.' };
    if (praca === 'leme') return { praca: praca, rotulo: '', total: 0, unidades: [],
      aviso: 'Leme/SP consta no PDF de comercialização, mas Hapvida/NotreDame não cotam nesta filial (sem venda) — não confirmar rede.' };
    var plano = filtros.plano || planosRedePraca(praca)[0] || '';
    var rede = redeDoPlano(unidades, { regiao: praca, plano: plano, modalidade: filtros.modalidade || 'pj', acomodacao: filtros.acomodacao || 'enfermaria' });
    if (!rede) return { praca: praca, rotulo: rotuloPlano(plano), total: 0, unidades: [],
      aviso: 'Sem unidades nomeadas deste plano/praça na base do CRM — confirmar rede vigente no NotreOne na contratação, sem inventar unidade.' };
    var lista = [];
    Object.keys(rede.porCidade || {}).sort().forEach(function (cidade) {
      rede.porCidade[cidade].forEach(function (u) {
        lista.push({ nome: u.name, cidade: u.city, endereco: u.address || '', tipo: u.type || u.category || '',
          rede: u.network || '', planos: Array.isArray(u.plans) && u.plans.length ? u.plans.slice() : (rede.escopo === 'praca' ? [] : [rede.rotulo]), escopo: rede.escopo || 'plano',
          praca: rotuloPraca(praca) });
      });
    });
    if (filtros.cidade) {
      var cidadeNorm = normTexto(String(filtros.cidade).split('/')[0].split('-')[0]);
      var naCidade = lista.filter(function (u) {
        return normTexto(String(u.cidade).split('/')[0].split('-')[0]) === cidadeNorm;
      });
      if (naCidade.length) lista = naCidade;
      else avisoCidade = 'Nenhuma unidade deste plano consta em ' + filtros.cidade +
        ' na base — abaixo a rede da praça ' + rotuloPraca(praca) + '; confirmar unidade mais próxima com o cliente.';
    }
    return { praca: praca, rotulo: rede.rotulo, total: lista.length, totalBase: rede.total,
      listadas: lista.length, unidades: lista,
      aviso: [avisoCidade, rede.aviso || 'Rede sujeita a alteração pela operadora — confirmar lista vigente na contratação.']
        .filter(Boolean).join(' ') };
  }

  function htmlRedePdf(r, filtros) {
    r = r || { total: 0, unidades: [] }; filtros = filtros || {};
    var linhasFiltro = [];
    if (filtros.cidade) linhasFiltro.push('Cidade: ' + filtros.cidade);
    if (r.praca) linhasFiltro.push('Praça: ' + rotuloPraca(r.praca));
    if (r.rotulo) linhasFiltro.push('Plano: ' + r.rotulo);
    if (filtros.termo) linhasFiltro.push('Busca: ' + filtros.termo);
    var linhas = (r.unidades || []).map(function (u) {
      return '<tr><td><strong>' + esc(u.nome) + '</strong>' + (u.rede ? '<br><span class="mut">' + esc(u.rede) + '</span>' : '') +
        '</td><td>' + esc(u.tipo || '—') + '</td><td>' + esc(u.cidade || '—') + '</td><td>' + esc(u.endereco || '—') +
        '</td><td>' + esc((u.planos || []).join(', ') || 'confirmar por plano') + '</td></tr>';
    }).join('');
    return '<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><title>Rede de Atendimento</title><style>' +
      '@page{size:A4;margin:14mm}body{font:12px Arial,Helvetica,sans-serif;color:#22303d;margin:0}' +
      '.cab{background:linear-gradient(120deg,#041e52,#0b5cad);color:#fff;padding:18px 20px;border-radius:10px}' +
      '.logo{display:inline-block;background:#fff;border-radius:8px;padding:6px 12px}.logo img{max-height:44px;max-width:210px;width:auto;display:block}' +
      'h1{margin:12px 0 4px;font-size:22px}.sub{color:#cfe3f5;margin:0}.filtros{margin:14px 0;color:#42566a}' +
      'table{border-collapse:collapse;width:100%}th{background:#041e52;color:#fff;text-align:left;padding:7px}td{border-bottom:1px solid #dbe4ee;padding:6px 7px;vertical-align:top}' +
      'tr:nth-child(even) td{background:#f2f6fb}.mut{color:#6b7c8d;font-size:11px}.aviso{background:#fff4e5;border:1px solid #f0c27a;border-radius:8px;padding:9px 12px;margin:12px 0}' +
      'footer{margin-top:16px;border-top:2px solid #f26a1b;padding-top:8px;color:#42566a}' +
      '@media print{body{-webkit-print-color-adjust:exact;print-color-adjust:exact}thead{display:table-header-group}tr{break-inside:avoid}}' +
      '</style></head><body>' +
      '<div class="cab"><span class="logo"><img src="logo-nd-hv.svg?v=20261214-nd-hv" alt="NotreDame Saúde e Hapvida"></span>' +
      '<h1>Rede de Atendimento</h1><p class="sub">' + esc(r.total || 0) + ' unidade(s)' +
      (r.rotulo ? ' · ' + esc(r.rotulo) : '') + (r.praca ? ' · ' + esc(rotuloPraca(r.praca)) : '') + '</p></div>' +
      (linhasFiltro.length ? '<p class="filtros">' + linhasFiltro.map(esc).join(' · ') + '</p>' : '') +
      (r.aviso ? '<div class="aviso">' + esc(r.aviso) + '</div>' : '') +
      (linhas ? '<table><thead><tr><th>Unidade</th><th>Tipo</th><th>Cidade</th><th>Endereço</th><th>Planos</th></tr></thead><tbody>' + linhas + '</tbody></table>'
        : '<p>Nenhuma unidade para mostrar nesta consulta.</p>') +
      '<p class="mut">Rede sujeita a alteração pela operadora — confirmar a lista vigente na contratação.</p>' +
      '<footer><strong>Leonardo Aguiar Nogueira Moreira</strong> · Consultor Hapvida NotreDame · (11) 93415-2666 · Corretora: Amels</footer>' +
      '</body></html>';
  }
  function exemploUsoCopart(s) {
    var cop = coparticipacaoPlano(s);
    if (!cop || !cop.tetos) return null;
    // tetos: [consulta eletiva, urgencia, exame simples, exame complexo, terapia esp., demais terapias]
    var cenarios = [
      ['Uso leve no mês (1 consulta + 2 exames simples)', cop.tetos[0] + 2 * cop.tetos[2], 0],
      ['Uso moderado (1 urgência + 1 exame complexo + 1 consulta)', cop.tetos[1] + cop.tetos[3] + cop.tetos[0], 0],
      ['Terapias (4 sessões de demais terapias)', 4 * cop.tetos[5], 4 * cop.tetos[5]]
    ];
    return cenarios.map(function (c) {
      return { cenario: c[0], copartTotal: Math.round(c[1] * 100) / 100, copartParcial: Math.round(c[2] * 100) / 100,
        custoMesTotal: copartOfertada(s, 'total') ? Math.round((s.mensalTotal + c[1]) * 100) / 100 : null,
        custoMesParcial: copartOfertada(s, 'parcial') ? Math.round((s.mensalParcial + c[2]) * 100) / 100 : null };
    });
  }
  function reajusteProximaFaixa(prices, s, copart) {
    var usadas = {};
    s.linhas.forEach(function (l) { usadas[l.faixa] = (usadas[l.faixa] || 0) + 1; });
    return FAIXAS.filter(function (f) { return usadas[f]; }).map(function (f) {
      var i = FAIXAS.indexOf(f), prox = FAIXAS[i + 1] || null;
      var atual = precoFaixa(prices, s, copart, f);
      var novo = prox ? precoFaixa(prices, s, copart, prox) : null;
      return { faixa: f, vidas: usadas[f], proximaFaixa: prox, valorAtual: atual, valorProxima: novo,
        percentual: atual && novo ? Math.round((novo / atual - 1) * 10000) / 100 : null };
    });
  }
  function vigenciaVencimento(inicioIso, diaVencimento) {
    if (!inicioIso) return { vigencia: '', vencimento: '', texto: 'Vigência e vencimento a definir na contratação (regra confirmada no fechamento).' };
    var d = new Date(inicioIso + 'T12:00:00');
    if (isNaN(d)) return { vigencia: '', vencimento: '', texto: 'Data de vigência inválida.' };
    var dia = Math.min(28, Math.max(1, Math.trunc(Number(diaVencimento)) || d.getDate()));
    var venc = new Date(d.getFullYear(), d.getMonth(), dia);
    if (venc <= d) venc = new Date(d.getFullYear(), d.getMonth() + 1, dia);
    function br(x) { return x.toLocaleDateString('pt-BR'); }
    return { vigencia: inicioIso, vencimento: venc.toISOString().slice(0, 10),
      texto: 'Vigência estimada a partir de ' + br(d) + ' · 1º vencimento estimado em ' + br(venc) +
        ' (dia ' + dia + '), a confirmar na contratação.' };
  }
  function textosObjecoes(s, cliente, rotulo) {
    var nome = cliente && cliente.nome ? String(cliente.nome).split(' ')[0] : '';
    var plano = rotulo || s.plano;
    return [
      ['Achou caro', (nome ? nome + ', ' : '') + 'na coparticipação ' + (copartOfertada(s, 'total') ? 'total' : 'parcial (total não ofertada nesta tabela)') + ' o ' + plano + ' fica ' + moeda(copartOfertada(s, 'total') ? s.mensalTotal : s.mensalParcial) +
        '/mês' + (s.desconto75 ? ' e a 1ª mensalidade sai ' + moeda(copartOfertada(s, 'total') ? s.primeiraTotal : s.primeiraParcial) + ' com 75% OFF' : '') +
        '. Quer que eu compare com uma opção mais enxuta ou prefere manter a rede deste plano?'],
      ['Vou pensar', 'Sem problema. ' + ((s.desconto75 || isencaoDezembro(s)) ? 'Só reforçando: as condições de dezembro valem para propostas fechadas até 31/12/2026. ' : '') +
        'Posso te chamar amanhã para saber o que pesou mais: valor, rede ou carência?'],
      ['Rede / hospital', 'Me fala o hospital ou bairro que você mais usa que eu confirmo se o ' + plano +
        ' atende lá antes de fechar — não quero te vender rede que não serve para você.'],
      ['Carência', carenciasPadrao(s) + ' Se você já tem plano, o aproveitamento depende de análise da operadora — eu confirmo antes de prometer qualquer redução.'],
      ['Falar com cônjuge/família', 'Claro. Te mando a proposta completa com valores por pessoa, rede e carências para vocês verem juntos. ' +
        'Se surgir dúvida de qualquer um, me chama aqui que explico ponto a ponto.']
    ];
  }
  // Mapa odonto por praca (NotreOne/tabelas 15/12/2026): nem toda praca
  // inclui; onde e opcional/separado o valor medico NAO embute o odonto.
  function odontoInfo(s, incluir) {
    if (!incluir) return null;
    var info = odontoRegra(s);
    info.incluir = true;
    return info;
  }
  // Regra do toggle igual NotreOne: disponivel/padrao/rotulo por praca e
  // segmento. mensal = delta ja somado ao total medico quando "com odonto"
  // (negativo no PF Regional 1, 0 em SP/RJ, null = a confirmar, sem presumir).
  function odontoRegra(s) {
    if (pracaRegional1(s.regiao)) {
      if (s.modalidade === 'pf') return { nome: 'Odonto ' + rotuloPraca(s.regiao), tipo: 'opcional-com-desconto', selo: 'Odonto opcional', mensal: -6 * s.vidas, texto: 'Odonto PF opcional ' + rotuloPraca(s.regiao) + ': com odonto o total fica cerca de R$ 6,00/vida/mês menor (desconto médico ~R$ 30,50 − odonto R$ 24,50/vida; ambulatorial R$ 3,85), já somado no NotreOne. Taxa de adesão médica R$ 35,00.' };
      return { nome: 'Odonto Premium Nacional', tipo: 'opcional-separado', selo: 'Odonto opcional', mensal: Math.round(23.25 * s.vidas * 100) / 100, texto: 'Odonto empresarial opcional ' + rotuloPraca(s.regiao) + ': Premium Nacional promocional R$ 23,25/vida/mês somado ao total (contratação separada, carências próprias do odonto; Pro R$ 54,90/vida/mês).' };
    }
    // Filiais regionais (NotreOne 15-16/12/2026, formula verificada):
    // PF Goiania/Juazeiro/Fortaleza com odonto = sem -16,10/vida hospitalar
    // e -3,80/vida ambulatorial (desconto medico Saude Integral maior que o
    // odonto PF R$ 24,50, ambulatorial R$ 3,85, ja somado); PF Anapolis
    // -1,00/vida em tudo. PJ 2-29 Goiania/Anapolis/Juazeiro/Rio Verde/
    // Quirinopolis: +23,25/vida, sem desconto medico. Fora disso (PF Rio
    // Verde/Quirinopolis sem cotacao PF, PJ 1 ou 30+ sem formula
    // verificada) segue a confirmar, sem presumir.
    if (pracaRegional(s.regiao) && (s.regiao !== 'fortaleza' || s.modalidade === 'pf')) {
      var amb = /ambulatorial/.test(s.plano || '') || s.acomodacao === 'ambulatorial';
      if (s.modalidade === 'pf' && s.regiao !== 'rio-verde' && s.regiao !== 'quirinopolis') {
        var deltaPf = s.regiao === 'anapolis' ? -1 : (amb ? -3.80 : -16.10);
        return { nome: 'Odonto ' + rotuloPraca(s.regiao), tipo: 'opcional-com-desconto', selo: 'Odonto opcional',
          mensal: Math.round(deltaPf * s.vidas * 100) / 100,
          texto: 'Odonto PF opcional ' + rotuloPraca(s.regiao) + ': com odonto o total fica ' +
            moeda(Math.abs(deltaPf)) + '/vida/mês menor' +
            (s.regiao === 'anapolis' ? ' (hospitalar e ambulatorial)' :
              amb ? ' no ambulatorial (hospitalar: R$ 16,10/vida/mês menor)' :
              ' no hospitalar (ambulatorial: R$ 3,80/vida/mês menor)') +
            ' — desconto médico Saúde Integral maior que o odonto, já somado igual ao NotreOne.' +
            (s.regiao === 'fortaleza' ? ' Taxa de adesão médica R$ 20,00/usuário.' : '') };
      }
      if (s.modalidade !== 'pf' && s.vidas >= 2 && s.vidas <= 29) {
        return { nome: 'Odonto ' + rotuloPraca(s.regiao), tipo: 'opcional-separado', selo: 'Odonto opcional',
          mensal: Math.round(23.25 * s.vidas * 100) / 100,
          texto: 'Odonto empresarial opcional ' + rotuloPraca(s.regiao) + ': R$ 23,25/vida/mês somado ao total, sem desconto no valor médico (igual ao NotreOne).' };
      }
      return { nome: 'Odonto ' + rotuloPraca(s.regiao), tipo: 'a-confirmar', selo: 'Odonto a confirmar', mensal: null, texto: 'Odonto em ' + rotuloPraca(s.regiao) + ' neste segmento/porte: valor a confirmar no NotreOne/contratação (não presumido nesta proposta).' };
    }
    if (s.regiao === 'fortaleza') {
      var porVida = s.vidas >= 30 ? 14.87 : 23.25;
      var semOdonto = /sem-odonto/.test(s.plano || '');
      return { nome: 'Odonto Fortaleza', tipo: s.vidas >= 30 && !semOdonto ? 'condicionado' : 'opcional-separado',
        selo: s.vidas >= 30 && !semOdonto ? 'Com odonto (separado)' : 'Odonto opcional',
        mensal: Math.round(porVida * s.vidas * 100) / 100,
        texto: s.vidas >= 30
          ? (semOdonto
            ? 'Valor médico Fortaleza PME Médica² (sem odonto). Odonto opcional em contrato separado: Premium Nacional promocional R$ 14,87/vida/mês; contratando o odonto, vale a variante Médica¹ promocional. Taxa de adesão médica R$ 20,00/usuário.'
            : 'Valor médico Fortaleza PME Médica¹ já é o promocional condicionado à contratação do odonto; o odonto vai em contrato separado: Premium Nacional promocional R$ 14,87/vida/mês (não embutido no valor médico). Sem odonto, vale a variante Médica². Taxa de adesão médica R$ 20,00/usuário.')
          : 'Valor médico Fortaleza SS sem odonto embutido. Odonto opcional em contrato separado: Proteção R$ 0,00/vida/mês promocional ou Premium Nacional R$ 23,25/vida/mês promocional. Taxa de adesão médica R$ 20,00/usuário.' };
    }
    if (operadoraDoPlano(s.plano) === 'notredame') return { nome: 'Odonto NotreDame', tipo: 'a-confirmar', selo: 'Odonto a confirmar', mensal: null,
      texto: 'Odonto NotreDame: opcional, valor e condições a confirmar no NotreOne/contratação — não presumido R$ 0,00 nem Premium nesta proposta.' };
    var empresarial = s.modalidade !== 'pf';
    return { nome: 'Odonto Premium', tipo: 'incluso-separado', selo: 'Odonto Premium incluso', mensal: 0,
      texto: 'Odonto Premium R$ 0,00/mês junto com o plano médico (contrato separado)' +
        (empresarial ? ' + taxa de implantação de R$ 25,00' : '') + '.' };
  }
  function odontoToggle(s) {
    var r = odontoRegra(s);
    var disponivel = r.mensal != null;
    var porVida = disponivel && s.vidas ? Math.round(r.mensal / s.vidas * 100) / 100 : null;
    var rotulo = !disponivel ? 'Odonto a confirmar nesta praça'
      : r.tipo === 'incluso-separado' ? 'Com odonto — R$ 0,00/mês junto ao médico (contrato separado)'
      : r.tipo === 'condicionado' ? 'Com odonto (separado) — ' + moeda(porVida) + '/vida/mês; preço médico condicionado'
      : r.tipo === 'opcional-com-desconto' ? 'Com odonto — total ' + moeda(Math.abs(porVida)) + '/vida/mês menor (já somado)'
      : 'Com odontologia — +' + moeda(porVida) + '/vida/mês somado ao total (separado)';
    return { disponivel: disponivel, padrao: disponivel, porVida: porVida, rotulo: rotulo,
      tipo: r.tipo, selo: r.selo, texto: r.texto };
  }
  // Totais com o toggle aplicado: 75% OFF so no medico; odonto separado
  // entra integral tambem na 1a mensalidade (PF Regional 1: delta negativo).
  function totaisComOdonto(s, incluir) {
    var od = incluir ? odontoInfo(s, true) : null;
    var delta = od && od.mensal != null ? od.mensal : 0;
    function r2(v) { return Math.round(v * 100) / 100; }
    // Coparticipacao sem preco medico nao ganha total so de odonto.
    return { odonto: od, odontoMensal: delta,
      mensalTotal: copartOfertada(s, 'total') ? r2(s.mensalTotal + delta) : null,
      mensalParcial: copartOfertada(s, 'parcial') ? r2(s.mensalParcial + delta) : null,
      primeiraTotal: copartOfertada(s, 'total') ? r2(s.primeiraTotal + delta) : null,
      primeiraParcial: copartOfertada(s, 'parcial') ? r2(s.primeiraParcial + delta) : null };
  }
  function textoProposta(s, cliente, rotuloPlano, referencia, extras) {
    cliente = cliente || {}; extras = extras || {};
    var t = 'Proposta ' + (operadoraDoPlano(s.plano) === 'notredame' ? 'NotreDame' : 'Hapvida') + ' — ' + (rotuloPlano || s.plano) + '\n';
    if (cliente.nome) t += 'Cliente: ' + cliente.nome + '\n';
    if (cliente.empresa) t += 'Empresa: ' + cliente.empresa + (cliente.cnpj ? ' · CNPJ ' + cliente.cnpj : '') + '\n';
    else if (cliente.cnpj) t += 'CNPJ: ' + cliente.cnpj + '\n';
    if (cliente.telefone) t += 'Telefone: ' + cliente.telefone + '\n';
    if (cliente.cidade) t += 'Cidade: ' + cliente.cidade + '\n';
    t += textoSimulacao(s, rotuloPlano) + '\n' + carenciasPadrao(s);
    var cop = coparticipacaoPlano(s);
    if (cop && copartOfertada(s, 'total')) t += '\nCoparticipação total: ' + ((s.regiao === 'fortaleza' || s.regiao === 'goiania') ? 'valores/tetos próprios de ' + rotuloPraca(s.regiao) + ' na proposta' : 'consultas/exames 30% com teto por procedimento') + '; terapias especiais ' + moeda(cop.tetos[4]) + ' e demais terapias ' + moeda(cop.tetos[5]) + '.';
    else if (!copartOfertada(s, 'total')) t += '\nCoparticipação total: não ofertada nesta tabela.';
    if (cop && copartOfertada(s, 'parcial')) t += '\nCoparticipação parcial: consultas e exames sem coparticipação; só terapias (' + moeda(cop.tetos[4]) + '/' + moeda(cop.tetos[5]) + ').';
    else if (!copartOfertada(s, 'parcial')) t += '\nCoparticipação parcial: não ofertada nesta tabela.';
    var rede = redeDoPlano(extras.rede, s);
    if (rede) t += '\nRede ' + (rede.escopo === 'praca' ? 'própria da praça ' + rede.praca + ' (plano ' + rede.rotulo + ')' : rede.rotulo) + ': ' + rede.total + ' unidades na base' + (rede.listadas != null && rede.listadas !== rede.total ? ', ' + rede.listadas + ' listadas na proposta' : '') + ' em ' + rede.cidades.length + ' cidade(s).' + (rede.aviso ? ' ' + rede.aviso : '');
    if (extras.comparacao && extras.comparacao.simulacao) {
      var c2 = extras.comparacao.simulacao;
      var t2 = totaisComOdonto(c2, extras.odonto !== false);
      t += '\n\nComparando com ' + (extras.comparacao.rotulo || c2.plano) + ': total ' + moedaOuNao(t2.mensalTotal) +
        (t2.mensalTotal > 0 ? '/mês' : '') + ' | parcial ' + moedaOuNao(t2.mensalParcial) + (t2.mensalParcial > 0 ? '/mês' : '') +
        (c2.desconto75 ? ' | 1ª mensalidade total ' + moedaOuNao(t2.primeiraTotal) + ' | parcial ' + moedaOuNao(t2.primeiraParcial) : '');
    }
    var od = odontoInfo(s, extras.odonto !== false || odontoInfo(s, true).mensal == null);
    if (od) t += '\n' + od.texto;
    var totOd = totaisComOdonto(s, extras.odonto !== false);
    if (totOd.odontoMensal) t += '\nTotal já com odonto: coparticipação total ' + moedaOuNao(totOd.mensalTotal) +
      (totOd.mensalTotal > 0 ? '/mês' : '') + ' | parcial ' + moedaOuNao(totOd.mensalParcial) + (totOd.mensalParcial > 0 ? '/mês' : '') +
      (s.desconto75 ? ' | 1ª mensalidade total ' + moedaOuNao(totOd.primeiraTotal) + ' | parcial ' + moedaOuNao(totOd.primeiraParcial) + ' (75% OFF só no médico)' : '') + '.';
    if (extras.vigenciaTexto) t += '\n' + extras.vigenciaTexto;
    var alertaCid = alertaCidadeCliente(cliente.cidade, rede, s);
    if (alertaCid) t += '\n' + alertaCid;
    if (extras.validadeDias) t += '\nLink da proposta válido por ' + extras.validadeDias + ' dias.';
    if (referencia) t += '\nTabela ref. ' + referencia + '. Valores sujeitos a confirmação no fechamento.';
    t += '\nLeonardo Aguiar Nogueira Moreira · Consultor Hapvida NotreDame · Corretora: Amels · (11) 93415-2666';
    return t;
  }
  function htmlProposta(s, cliente, rotuloPlano, referencia, data, extras) {
    cliente = cliente || {}; extras = extras || {};
    var plano = rotuloPlano || s.plano;
    var empresarial = s.modalidade !== 'pf';
    var titulo = empresarial ? 'Plano de Saúde Empresarial' : 'Plano de Saúde Individual/Familiar';
    var modalidadeRotulo = rotuloModalidade(s.modalidade, s.regiao);
    var porte = empresarial ? (s.vidas <= 1 ? '1 vida' : (s.vidas <= 29 ? '2 a 29 vidas' : '30 a 99 vidas')) : 'PF';
    var operadoraTxt = operadoraDoPlano(s.plano) === 'notredame' ? 'NotreDame' : 'Hapvida';
    var vidasTxt = s.vidas + (s.vidas === 1 ? ' vida' : ' vidas');
    var acomTxt = s.acomodacao.charAt(0).toUpperCase() + s.acomodacao.slice(1);
    var fimCampanha = extras.campanhaFim || '31/12/2026';
    var resumoCab = esc(cliente.nome || (empresarial ? 'Empresa' : 'Cliente')) + ' · ' + vidasTxt +
      (cliente.cidade ? ' · ' + esc(cliente.cidade) : ' · ' + esc(rotuloPraca(s.regiao)));
    // Rede longa pagina em blocos: total de paginas calculado, nunca fixo.
    var redeInfo = redeDoPlano(extras.rede, s);
    var UNIDADES_POR_PAGINA = 24;
    var listadasRede = redeInfo ? Object.keys(redeInfo.porCidade || {}).reduce(function (a, c) { return a + redeInfo.porCidade[c].length; }, 0) : 0;
    var paginasRede = redeInfo ? Math.max(1, Math.ceil(listadasRede / UNIDADES_POR_PAGINA)) : 1;
    var alertaCidadeHtml = alertaCidadeCliente(cliente.cidade, redeInfo, s);
    var comparacao = extras.comparacao && extras.comparacao.simulacao ? extras.comparacao : null;
    var totalPaginas = 6 + paginasRede + (comparacao ? 1 : 0);
    function logoHtml(classe) {
      return '<span class="prop-logo ' + classe + '"><img src="logo-nd-hv.svg?v=20261214-nd-hv" alt="NotreDame Saúde e Hapvida" ' +
        'onerror="this.style.display=\'none\';this.nextElementSibling.style.display=\'block\'">' +
        '<strong class="prop-marca prop-logo-fallback" style="display:none">Hapvida <span>NotreDame</span></strong></span>';
    }
    function pagina(num, conteudo, classe) {
      return '<section class="prop-pagina ' + (classe || '') + '">' +
        '<header class="prop-topo">' + logoHtml('prop-logo-topo') +
        '<div class="prop-topo-dir"><strong>Proposta Comercial</strong><small>' + resumoCab + '</small></div></header>' +
        conteudo +
        '<footer class="prop-rodape"><span>' + (operadoraTxt === 'NotreDame' ? 'NotreDame · registro ANS a confirmar na contratação' : 'Hapvida · ANS nº 359017') + '</span>' +
        '<span>Consultor: Leonardo Aguiar Nogueira Moreira · Corretora: Amels · (11) 93415-2666 · Página ' + num + ' de ' + totalPaginas + '</span></footer></section>';
    }
    function tabela(cabecalho, linhasHtml, classe) {
      return '<div class="prop-tabela-wrap"><table class="prop-tabela ' + (classe || '') + '"><thead><tr>' +
        cabecalho.map(function (h) { return '<th' + (h.num ? ' class="prop-num"' : '') + '>' + esc(h.t || h) + '</th>'; }).join('') +
        '</tr></thead><tbody>' + linhasHtml + '</tbody></table></div>';
    }
    // Página 1 — capa
    var copartTxt = copartOfertada(s, 'total') && copartOfertada(s, 'parcial') ? 'Coparticipação total e parcial'
      : copartOfertada(s, 'total') ? 'Coparticipação total (parcial não ofertada)' : 'Coparticipação parcial (total não ofertada)';
    var chips = [vidasTxt, plano, copartTxt, acomTxt];
    if (s.desconto75) chips.push('75% OFF na 1ª mensalidade');
    if (comparacao) chips.push('Comparando com ' + (comparacao.rotulo || comparacao.simulacao.plano));
    if (extras.odonto !== false) chips.push(odontoInfo(s, true).selo);
    chips.push('Clube de Vantagens + TotalPass');
    var capa = '<section class="prop-pagina prop-capa">' +
      logoHtml('prop-logo-capa') +
      '<p class="prop-sobretitulo">PROPOSTA COMERCIAL</p><h5 class="prop-capa-titulo">' + titulo + '</h5>' +
      '<p class="prop-capa-contexto">' + operadoraTxt + ' · ' + esc(modalidadeRotulo) + ' · ' + esc(porte) + ' · ' + vidasTxt +
      ' · tabela própria ' + esc(rotuloPraca(s.regiao)) + (cliente.cidade ? ' · ' + esc(cliente.cidade) : '') + '</p>' +
      '<p class="prop-capa-cliente">' + esc(cliente.nome || cliente.empresa || (empresarial ? 'Empresa' : 'Cliente')) + '</p>' +
      ((cliente.empresa && cliente.nome) || cliente.cnpj || cliente.telefone
        ? '<p class="prop-capa-contexto">' + esc([cliente.empresa && cliente.nome ? cliente.empresa : '',
            cliente.cnpj ? 'CNPJ ' + cliente.cnpj : '', cliente.telefone || ''].filter(Boolean).join(' · ')) + '</p>' : '') +
      '<div class="prop-chips">' + chips.map(function (c) { return '<span class="prop-chip">' + esc(c) + '</span>'; }).join('') + '</div>' +
      '<div class="prop-capa-cards">' +
      '<div><strong>Leonardo Aguiar Nogueira Moreira</strong><span>Consultor responsável · Corretora: Amels · (11) 93415-2666</span></div>' +
       '<div><strong>' + esc(data || '') + '</strong><span>Data da proposta' + (extras.validadeDias ? ' · link válido por ' + extras.validadeDias + ' dias' : '') + '</span></div>' +
      '<div><strong>Confirmados na contratação</strong><span>Valores</span></div>' +
      '<div><strong>' + esc(copartTxt) + '</strong><span>Modalidades cotadas</span></div></div></section>';
    var tot = totaisComOdonto(s, extras.odonto !== false);
    // Página 2 — resumo do investimento
    function linhaResumo(copart, mensal, primeira) {
      return '<tr><td>' + esc(plano) + (extras.odonto !== false ? ' <span class="prop-selo">' + esc(odontoInfo(s, true).selo === 'Odonto Premium incluso' ? 'Odonto Premium grátis' : odontoInfo(s, true).selo) + '</span>' : '') + '</td>' +
        '<td>' + esc(acomTxt) + '</td><td>' + copart + '</td>' +
        '<td class="prop-num">' + moedaOuNao(mensal) + '</td>' +
        '<td class="prop-num">' + (mensal == null || !(mensal > 0) ? 'não ofertada' : (s.desconto75 ? moeda(primeira) : '—')) + '</td></tr>';
    }
    var porFaixa = {};
    s.linhas.forEach(function (l) {
      var f = porFaixa[l.faixa] = porFaixa[l.faixa] || { vidas: 0, total: 0, parcial: 0, totalOk: true, parcialOk: true };
      f.vidas++; f.total += l.total || 0; f.parcial += l.parcial || 0;
      if (!(l.total > 0)) f.totalOk = false;
      if (!(l.parcial > 0)) f.parcialOk = false;
    });
    var linhasFaixa = FAIXAS.filter(function (f) { return porFaixa[f]; }).map(function (f) {
      var d = porFaixa[f];
      return '<tr class="prop-destaque"><td>' + f.replace('59+', '59 ou mais') + ' anos</td><td>' + d.vidas + '</td>' +
        '<td class="prop-num">' + moedaOuNao(d.totalOk ? d.total : null) + '</td><td class="prop-num">' + moedaOuNao(d.parcialOk ? d.parcial : null) + '</td></tr>';
    }).join('') +
      (tot.odontoMensal ? '<tr><td>Odonto (' + esc(tot.odonto.selo) + ')</td><td>' + s.vidas + '</td>' +
        '<td class="prop-num">' + moedaOuNao(copartOfertada(s, 'total') ? tot.odontoMensal : null) + '</td><td class="prop-num">' + moedaOuNao(copartOfertada(s, 'parcial') ? tot.odontoMensal : null) + '</td></tr>' : '') +
      '<tr class="prop-total"><td>Total mensal' + (tot.odontoMensal ? ' já com odonto' : '') + '</td><td>' + s.vidas + '</td>' +
      '<td class="prop-num">' + moedaOuNao(tot.mensalTotal) + '</td><td class="prop-num">' + moedaOuNao(tot.mensalParcial) + '</td></tr>';
    var dados = [
      [empresarial ? 'Empresa' : 'Cliente', cliente.nome || '—'],
      ['Cidade do contrato', cliente.cidade || '—'],
      ['Modalidade', modalidadeRotulo],
      ['Tabela', porte + ' · ' + rotuloPraca(s.regiao)],
      ['Praça', rotuloPraca(s.regiao)],
      ['Total de vidas', String(s.vidas)],
      ['Consultor', 'Leonardo Aguiar Nogueira Moreira · (11) 93415-2666'],
      ['Corretora', 'Amels']
    ];
    if (extras.vigenciaTexto) dados.push(['Vigência/vencimento', extras.vigenciaTexto]);
    if (s.descontoFamiliaPct) dados.push(['Desconto família PF', s.descontoFamiliaPct + '% aplicado: total ' + moedaOuNao(copartOfertada(s, 'total') ? s.mensalTotalFamilia : null) + ' · parcial ' + moedaOuNao(copartOfertada(s, 'parcial') ? s.mensalParcialFamilia : null)]);
    if (cliente.telefone) dados.splice(2, 0, ['Telefone', cliente.telefone]);
    if (cliente.empresa) dados.splice(1, 0, ['Empresa', cliente.empresa]);
    if (cliente.cnpj) dados.splice(cliente.empresa ? 2 : 1, 0, ['CNPJ', cliente.cnpj]);
    var p2 = pagina(2,
      '<h6 class="prop-secao">Resumo do investimento mensal</h6>' +
      (alertaCidadeHtml ? '<p class="prop-texto"><strong>' + esc(alertaCidadeHtml) + '</strong></p>' : '') +
      '<p class="prop-texto">Valores calculados pela distribuição de vidas informada (' +
        esc(rotuloVidasSimulacao(s)) + '), tabela ' + esc(porte) + ' ' + esc(rotuloPraca(s.regiao)) +
        (s.desconto75 ? ', com a primeira mensalidade com 75% de desconto.' : '.') + '</p>' +
      tabela(['Produto', 'Acomodação', 'Coparticipação', { t: 'Total mensal', num: 1 },
        { t: s.desconto75 ? '1ª mensalidade (75% OFF)' : '1ª mensalidade', num: 1 }],
        linhaResumo('Total', tot.mensalTotal, tot.primeiraTotal) + linhaResumo('Parcial', tot.mensalParcial, tot.primeiraParcial)) +
      '<h6 class="prop-secao">Dados da cotação</h6><div class="prop-grade">' +
      dados.map(function (d) { return '<div><span>' + esc(d[0]) + '</span><strong>' + esc(d[1]) + '</strong></div>'; }).join('') + '</div>' +
      '<h6 class="prop-secao">Investimento por faixa etária (valor por vida × vidas)</h6>' +
      tabela(['Faixa etária', 'Vidas', { t: plano + ' — total', num: 1 }, { t: plano + ' — parcial', num: 1 }], linhasFaixa) +
      '<p class="prop-nota">Beneficiários: ' + (s.idadesExatas === false ? esc(rotuloVidasSimulacao(s))
        : s.linhas.map(function (l, i) { return 'Beneficiário ' + (i + 1) + ' (' + l.idade + ' anos, faixa ' + l.faixa + ')'; }).join('; ')) +
      '. Enfermaria × apartamento diferem na acomodação de internação, com a mesma cobertura e rede do plano.</p>');
    var desloc = comparacao ? 1 : 0;
    var pComparacao = '';
    if (comparacao) {
      var s2 = comparacao.simulacao, plano2 = comparacao.rotulo || s2.plano;
      var tot2 = totaisComOdonto(s2, extras.odonto !== false);
      var cop1 = coparticipacaoPlano(s), cop2 = coparticipacaoPlano(s2);
      var rede1 = redeDoPlano(extras.rede, s), rede2 = redeDoPlano(extras.rede, s2);
      function resumoCop(cop) {
        return cop ? ('Tetos consulta/urgência/exame simples/complexo: ' + cop.tetos.slice(0, 4).map(moeda).join(' / ') + '; terapias ' + moeda(cop.tetos[4]) + '/' + moeda(cop.tetos[5])) : 'Confirmar com o consultor';
      }
      function resumoRede(rede) { return rede ? rede.total + ' unidades na base' + (rede.listadas != null && rede.listadas !== rede.total ? ' (' + rede.listadas + ' listadas)' : '') + ' em ' + rede.cidades.length + ' cidades' : 'Confirmar na contratação'; }
      pComparacao = pagina(3,
        '<h6 class="prop-secao">Comparativo de planos</h6>' +
        '<p class="prop-texto">Mesmas vidas/faixas nos dois planos, para você escolher entre preço e rede.</p>' +
        tabela(['', plano, plano2], [
          ['Acomodação', acomTxt, s2.acomodacao.charAt(0).toUpperCase() + s2.acomodacao.slice(1)],
          ['Coparticipação total', moedaOuNao(tot.mensalTotal) + (tot.mensalTotal > 0 ? '/mês' : ''), moedaOuNao(tot2.mensalTotal) + (tot2.mensalTotal > 0 ? '/mês' : '')],
          ['Coparticipação parcial', moedaOuNao(tot.mensalParcial) + (tot.mensalParcial > 0 ? '/mês' : ''), moedaOuNao(tot2.mensalParcial) + (tot2.mensalParcial > 0 ? '/mês' : '')],
          ['1ª mensalidade', s.desconto75 ? moedaOuNao(tot.primeiraTotal) + ' total · ' + moedaOuNao(tot.primeiraParcial) + ' parcial' : 'Valor integral',
            s2.desconto75 ? moedaOuNao(tot2.primeiraTotal) + ' total · ' + moedaOuNao(tot2.primeiraParcial) + ' parcial' : 'Valor integral'],
          ['Coparticipação', resumoCop(cop1), resumoCop(cop2)],
          ['Rede de atendimento', resumoRede(rede1), resumoRede(rede2)]
        ].map(function (l) { return '<tr><td><strong>' + esc(l[0]) + '</strong></td><td>' + esc(l[1]) + '</td><td>' + esc(l[2]) + '</td></tr>'; }).join('')) +
        '<p class="prop-nota">Na parcial, consultas e exames não têm coparticipação nos dois planos; o extra fica nas terapias. Rede completa de cada plano confirmada na contratação.</p>');
    }
    // Página 3 — tabela completa por faixa
    var linhasTabela = FAIXAS.map(function (f) {
      var t = precoFaixa(extras.prices, s, 'total', f);
      var pa = precoFaixa(extras.prices, s, 'parcial', f);
      if (t == null && pa == null && porFaixa[f]) {
        t = porFaixa[f].totalOk ? porFaixa[f].total / porFaixa[f].vidas : null;
        pa = porFaixa[f].parcialOk ? porFaixa[f].parcial / porFaixa[f].vidas : null;
      }
      return '<tr' + (porFaixa[f] ? ' class="prop-destaque"' : '') + '><td>' + f.replace('59+', '59 ou mais') + ' anos</td>' +
        '<td class="prop-num">' + moedaOuNao(t) + '</td>' +
        '<td class="prop-num">' + moedaOuNao(pa) + '</td></tr>';
    }).join('');
    var p3 = pagina(3 + desloc,
      '<h6 class="prop-secao">Tabela de valores por faixa etária</h6>' +
      '<p class="prop-texto">Valor mensal por beneficiário em cada faixa, ' + esc(plano) + ' ' + esc(acomTxt.toLowerCase()) +
      ', tabela ' + esc(porte) + ' ' + esc(rotuloPraca(s.regiao)) + (referencia ? ' (ref. ' + esc(referencia) + ')' : '') + '.</p>' +
      tabela(['Faixa etária', { t: plano + ' — copart. total', num: 1 }, { t: plano + ' — copart. parcial', num: 1 }], linhasTabela) +
      '<p class="prop-nota">Faixas destacadas são as que têm vidas nesta cotação.</p>');
    // Página 4 — coparticipação
    var cop = coparticipacaoPlano(s);
    function tabelaCopart(tituloCop, linhas) {
      return '<h6 class="prop-subsecao">' + esc(plano) + ' — coparticipação ' + tituloCop + '</h6>' +
        tabela(['Procedimento', 'Coparticipação'], linhas.map(function (l) {
          return '<tr><td>' + esc(l[0]) + '</td><td>' + esc(l[1]) + '</td></tr>';
        }).join(''));
    }
    var p4 = pagina(4 + desloc,
      '<h6 class="prop-secao">Coparticipação</h6>' +
      '<p class="prop-texto">Cobrança por procedimento apenas quando há utilização. Na <strong>total</strong>, a mensalidade é menor e há coparticipação em consultas, exames e urgência; na <strong>parcial</strong>, consultas e exames não têm coparticipação e o extra fica só nas terapias.</p>' +
      (cop ? (copartOfertada(s, 'total') ? tabelaCopart('total', cop.total) : '<p class="prop-texto">Coparticipação total: não ofertada nesta tabela.</p>') +
             (copartOfertada(s, 'parcial') ? tabelaCopart('parcial', cop.parcial) : '<p class="prop-texto">Coparticipação parcial: não ofertada nesta tabela.</p>')
        : '<p class="prop-texto">Tabela de coparticipação deste plano: confirmar com o consultor no fechamento, sem valores presumidos nesta proposta.</p>'));
    // Página 5 — carências + condições gerais
    var condicoes = [
      ['Valores', 'confirmados no momento da contratação' + (referencia ? ' (tabela ref. ' + referencia + ')' : '') + '.']
    ];
    if (s.desconto75) condicoes.push(['Desconto promocional', '75% OFF na 1ª mensalidade empresarial nesta praça, válido para propostas fechadas até ' + fimCampanha + '; da 2ª mensalidade em diante, valor integral.']);
    condicoes.push(['Atendimento ' + operadoraTxt, operadoraTxt === 'NotreDame' ? 'rede própria e credenciada do plano, com reembolso conforme o plano e o instrumento contratual.' : 'sem reembolso; atendimento na rede própria e credenciada do plano.']);
    condicoes.push(['Carência', 'conforme o quadro acima (' + vidasTxt + ').' +
      (isencaoDezembro(s) ? ' Em dezembro de 2026, consultas e exames simples sem carência (24h) para ' +
        (empresarial ? 'empresarial Super Simples de 1 a 29 vidas' : 'Individual/Familiar') +
        ', em propostas fechadas até 31/12/2026.' : '') +
      (operadoraTxt === 'NotreDame' && !carenciaZeroPME(s) ? ' Isenção de carência de dezembro a confirmar no fechamento, sem presunção nesta proposta.' : '') +
      ' Redução ou aproveitamento de carências de plano anterior depende de análise da operadora e não é confirmado nesta proposta.']);
    if (extras.odonto !== false || odontoInfo(s, true).mensal == null) { var odCond = odontoInfo(s, true); condicoes.push(['Plano odontológico', pracaRegional1(s.regiao) || pracaRegional(s.regiao) || operadoraTxt === 'NotreDame' ? odCond.texto : 'Odonto Premium ' + (empresarial ? '(ANS 495.614/23-1) a R$ 0,00 quando contratado junto com o plano médico, em contrato separado, com taxa de implantação de R$ 25,00.' : '(ANS 495.617/23-6) a R$ 0,00 quando contratado junto com o plano médico.')]); }
    if (extras.vigenciaTexto) condicoes.push(['Vigência e vencimento', extras.vigenciaTexto]);
    condicoes.push(['Validade da tabela/campanha', avisoValidadeTabela(referencia, fimCampanha).texto + '.']);
    condicoes.push(['Clube de Vantagens', 'parceiros com descontos em medicamentos, faculdades e cursos, cinema, academias e TotalPass, conforme regras do clube.']);
    condicoes.push(['Fidelidade', '12 meses' + (empresarial ? '; cancelamento empresarial antes do prazo sujeito a multa contratual.' : '.')]);
    condicoes.push(['Rede de atendimento', 'pode mudar e deve ser confirmada na contratação.']);
    var p5 = pagina(5 + desloc,
      '<h6 class="prop-secao">Carências</h6>' +
      '<p class="prop-texto">Prazos a partir do início da vigência, para ' + vidasTxt + ' — ' + esc(plano) + '.</p>' +
      tabela(['Grupo', 'Cobertura', 'Carência'], carenciasGrupos(s).map(function (g) {
        return '<tr><td><strong>' + g[0] + '</strong></td><td><strong>' + esc(g[1]) + '</strong><br><small>' + esc(g[2]) + '</small></td><td>' + esc(g[3]) + '</td></tr>';
      }).join('')) +
      '<h6 class="prop-secao">Condições gerais</h6><ul class="prop-condicoes">' +
      condicoes.map(function (c) { return '<li><strong>' + esc(c[0]) + ':</strong> ' + esc(c[1]) + '</li>'; }).join('') + '</ul>');
    // Página 6 — reajuste por faixa
    var linhasReajuste = [];
    for (var i = 0; i < FAIXAS.length - 1; i++) {
      function pctFaixa(copart) {
        var a = precoFaixa(extras.prices, s, copart, FAIXAS[i]);
        var b = precoFaixa(extras.prices, s, copart, FAIXAS[i + 1]);
        if (a == null || b == null) return '—';
        return ((b / a - 1) * 100).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + '%';
      }
      linhasReajuste.push('<tr><td>' + FAIXAS[i] + ' → ' + FAIXAS[i + 1].replace('59+', '59 ou mais') + '</td>' +
        '<td class="prop-num">' + pctFaixa('total') + '</td><td class="prop-num">' + pctFaixa('parcial') + '</td></tr>');
    }
    var p6 = pagina(6 + desloc,
      '<h6 class="prop-secao">Reajuste por mudança de faixa etária</h6>' +
      '<p class="prop-texto">Percentual de aumento da mensalidade quando o beneficiário muda de faixa, calculado da tabela desta cotação (' + esc(plano) + '). Não inclui reajuste anual do contrato.</p>' +
      tabela(['Mudança de faixa', { t: plano + ' — total', num: 1 }, { t: plano + ' — parcial', num: 1 }], linhasReajuste.join('')));
    // Paginas 7+ — rede paginada (24 unidades/pagina, total calculado)
    var rede = redeInfo;
    var paginasRedeHtml = '';
    if (rede) {
      var todas = [];
      rede.cidades.forEach(function (cidade) {
        rede.porCidade[cidade].forEach(function (u) { todas.push({ cidade: cidade, u: u }); });
      });
      for (var bloco = 0; bloco < paginasRede; bloco++) {
        var fatia = todas.slice(bloco * UNIDADES_POR_PAGINA, (bloco + 1) * UNIDADES_POR_PAGINA);
        var cabRede = bloco === 0
          ? '<p class="prop-texto">Planos: ' + esc(rede.rotulo) + ' · Praça: ' + esc(rede.praca || rotuloPraca(s.regiao)) + '. A rede pode mudar e deve ser confirmada na contratação.</p>' +
            '<p class="prop-texto"><strong>Rede própria:</strong> unidades da Hapvida. <strong>Rede credenciada:</strong> prestadores parceiros do plano.</p>' +
            '<p class="prop-texto">Abrangência nesta base: <strong>' + rede.total + ' unidades</strong>' +
            (listadasRede !== rede.total ? ' · <strong>' + listadasRede + ' listadas</strong> nesta proposta' : '') +
            ' em <strong>' + rede.cidades.length + ' cidades</strong> (' + rede.cidades.map(esc).join(', ') + ').</p>' +
            (alertaCidadeHtml ? '<p class="prop-texto"><strong>' + esc(alertaCidadeHtml) + '</strong></p>' : '') +
            (rede.aviso ? '<p class="prop-texto">' + esc(rede.aviso) + '</p>' : '')
          : '<p class="prop-texto">Rede ' + esc(rede.rotulo) + ' — continuação (' + listadasRede + ' unidades listadas' + (listadasRede !== rede.total ? ' de ' + rede.total + ' na base' : '') + ').</p>';
        var corpoRede = '';
        var cidadeAtual = null, linhasCidade = [];
        function fecharCidade() {
          if (!cidadeAtual) return;
          corpoRede += '<h6 class="prop-subsecao">' + esc(cidadeAtual) + '</h6>' +
            tabela(['Rede', 'Tipo', 'Unidade', 'Endereço'], linhasCidade.join(''), 'prop-tabela-rede');
          linhasCidade = [];
        }
        fatia.forEach(function (item) {
          if (item.cidade !== cidadeAtual) { fecharCidade(); cidadeAtual = item.cidade; }
          var u = item.u;
          linhasCidade.push('<tr><td>' + esc(u.network || '—') + '</td><td>' + esc(u.type || u.category || '—') + '</td>' +
            '<td>' + esc(u.name || '—') + '</td><td>' + esc(u.address || '—') + '</td></tr>');
        });
        fecharCidade();
        paginasRedeHtml += pagina(7 + desloc + bloco,
          '<h6 class="prop-secao">Rede de atendimento — ' + operadoraTxt + (paginasRede > 1 ? ' (' + (bloco + 1) + '/' + paginasRede + ')' : '') + '</h6>' +
          cabRede + corpoRede, 'prop-pagina-rede');
      }
    } else {
      paginasRedeHtml = pagina(7 + desloc, '<h6 class="prop-secao">Rede de atendimento — ' + operadoraTxt + '</h6>' +
        '<p class="prop-texto">Planos: ' + esc(plano) + ' (' + operadoraTxt + '). Atendimento na rede própria e credenciada do plano na praça ' + esc(rotuloPraca(s.regiao)) + '.</p>' +
        '<p class="prop-texto">A lista completa e atualizada de unidades deste plano é confirmada com o consultor na contratação — nenhuma unidade é presumida nesta proposta.</p>',
        'prop-pagina-rede');
    }
    return '<article class="prop-folha" aria-label="Proposta de cotação">' + capa + p2 + pComparacao + p3 + p4 + p5 + p6 + paginasRedeHtml + '</article>' +
      '<div class="calc-acoes prop-acoes"><button class="btn calc-btn-whats" onclick="crmCalcEnviarLink()"><i class="bi bi-whatsapp me-2"></i>Enviar link no WhatsApp do cliente</button>' +
      '<button class="btn calc-btn-proposta" onclick="crmCalcCopiarLink()"><i class="bi bi-link-45deg me-2"></i>Copiar link da proposta</button>' +
      '<button class="btn calc-btn-proposta" onclick="crmCalcImprimir()"><i class="bi bi-printer-fill me-2"></i>Imprimir / salvar PDF</button>' +
      '<button class="btn calc-btn-whats" onclick="crmCalcCopiar()"><i class="bi bi-clipboard me-2"></i>Copiar texto p/ WhatsApp</button></div>';
  }
  function dataStr(v) { return String(v || '').slice(0, 10); }
  function valorNum(c) {
    var bv = c && (c.boletoValor != null && c.boletoValor !== '' ? c.boletoValor : c.portalBoletoValor);
    if (bv != null && bv !== '') return Number(String(bv).replace(/[^\d,.-]/g, '').replace(/\./g, '').replace(',', '.')) || 0;
    var v = c && (c.valorComDescontoNum != null ? c.valorComDescontoNum : c.valorComDesconto);
    if (typeof v === 'number') return v;
    return Number(String(v || '').replace(/[^\d,.-]/g, '').replace(/\./g, '').replace(',', '.')) || 0;
  }
  function pago(c) {
    if (!c) return false;
    if (c.dataPagamento) return true;
    return (c.pagamentos || []).some(function (p) { return /pago|recebido|quitado/i.test(String(p && p.status || '')); });
  }
  function eventosBoletos(clients, ano, mes, hoje) {
    var h = hoje || new Date(); h = new Date(h.getFullYear(), h.getMonth(), h.getDate());
    var eventos = [];
    (clients || []).forEach(function (c) {
      var venc = dataStr(c.boletoVencimento || c.portalBoletoVencimento || c.vencimentoBoleto);
      var vig = dataStr(c.dataVigencia);
      if (!venc && vig) {
        var d = new Date(vig + 'T12:00:00');
        if (!isNaN(d)) venc = new Date(ano, mes, Math.min(d.getDate(), 28)).toISOString().slice(0, 10);
      }
      if (!venc) return;
      var vd = new Date(venc + 'T12:00:00');
      if (vd.getFullYear() !== ano || vd.getMonth() !== mes) return;
      var status = pago(c) ? 'pago' : (vd < h ? 'atrasado' : 'pendente');
      eventos.push({
        id: c.id || '', nome: c.nomeTitular || c.nome || 'Cliente', proposta: c.numeroProposta || '',
        vencimento: venc, dia: vd.getDate(), vigencia: vig, valor: valorNum(c), status: status,
        emDias: Math.round((vd - h) / 86400000)
      });
    });
    eventos.sort(function (a, b) { return a.vencimento.localeCompare(b.vencimento); });
    return {
      eventos: eventos,
      totalMes: Math.round(eventos.reduce(function (a, e) { return a + e.valor; }, 0) * 100) / 100,
      totalPago: Math.round(eventos.filter(function (e) { return e.status === 'pago'; }).reduce(function (a, e) { return a + e.valor; }, 0) * 100) / 100,
      proximos7: eventos.filter(function (e) { return e.status !== 'pago' && e.emDias >= 0 && e.emDias <= 7; })
    };
  }
  function checklistDocs(anexos) {
    var presentes = {};
    (anexos || []).forEach(function (a) { if (a && a.tipo) presentes[a.tipo] = true; });
    return TIPOS_DOC.map(function (t) { return { tipo: t, presente: !!presentes[t] }; });
  }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>\"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '\"': '&quot;', "'": '&#39;' }[c]; }); }

  // ---------- UI calculadora ----------
  var precosCache = null, ultimaSimulacao = null, ultimaComparacao = null, ultimoCliente = {}, ultimaReferencia = '', redeCache = null;
  function validadeDiasUI(){var el=document.getElementById('calcValidadeDias');var n=el?Math.trunc(Number(el.value)):7;return Number.isFinite(n)&&n>=1&&n<=90?n:7;}
  function limparCacheLink() {
    if (typeof propostaLinkCache !== 'undefined') propostaLinkCache = { assinatura: '', dados: null, promessa: null, expiraEm: null };
  }
  function invalidarCacheLinkSe(ids) {
    if (typeof propostaLinkCache === 'undefined' || !propostaLinkCache.dados) return;
    var pid = propostaLinkCache.dados.proposta && propostaLinkCache.dados.proposta.id;
    if (pid && (ids || []).indexOf(pid) !== -1) limparCacheLink();
  }
  // Mudou filtro/cidade/odonto/vidas: simulacao velha nao gera proposta.
  function invalidarSimulacao() {
    ultimaSimulacao = null; ultimaComparacao = null;
    if (typeof cot !== 'undefined' && cot) cot.resultados = [];
    limparCacheLink();
  }
  function podarSelecionadas() {
    if (typeof cot === 'undefined' || !cot) return;
    if (!precosCache || !cotVidas()) {
      cot.selecionadas = cot.selecionadas.filter(function (x) {
        return (cot.acom === 'ambas' || x.acomodacao === cot.acom) && (cot.cop === 'ambas' || x.copart === cot.cop);
      });
      return;
    }
    var chaves = {};
    cotCombinacoes().forEach(function (c) { chaves[c.chave] = true; });
    cot.selecionadas = cot.selecionadas.filter(function (x) { return chaves[x.chave]; });
  }
  var CAMPOS_CLIENTE = ['Nome', 'Telefone', 'Cidade', 'Empresa', 'Cnpj'];
  function dadosCliente() {
    var v = function (campo) {
      var a = document.getElementById('calcCliente' + campo);
      var b = document.getElementById('calcCliente' + campo + '2');
      return ((a && a.value.trim()) || (b && b.value.trim()) || '');
    };
    return { nome: v('Nome'), telefone: v('Telefone'), cidade: v('Cidade'), empresa: v('Empresa'), cnpj: v('Cnpj') };
  }
  // Etapa 1 e Personalizar (etapa 4) mostram os mesmos dados do cliente.
  global.crmCotClienteSync = function (el) {
    if (!el || !el.id) return;
    var outro = document.getElementById(el.id.endsWith('2') ? el.id.slice(0, -1) : el.id + '2');
    if (outro && outro.value !== el.value) outro.value = el.value;
    if (/calcClienteCidade|cotCidadeBusca/.test(el.id)) {
      var busca = document.getElementById('cotCidadeBusca'); if (busca && busca.value !== el.value) busca.value = el.value;
      if (el._ultimaCidadeCot !== el.value) { el._ultimaCidadeCot = el.value; invalidarSimulacao(); }
      aplicarMapaCidade(el.value); podarSelecionadas();
    }
  };
  // Cidade do cliente -> filial (PDF) -> tabela da praca, automatico.
  // Filial sem tabela no cotador: so alerta, nao troca nem presume preco.
  function aplicarMapaCidade(valor) {
    var caixa = document.getElementById('cotCidadeMapa');
    var mapa = mapearCidadeComercializacao(valor);
    if (!mapa || !String(valor || '').trim()) { if (caixa) caixa.textContent = ''; return mapa; }
    if (caixa) caixa.textContent = (mapa.praca ? '📍 ' : '⚠️ ') + mapa.alerta;
    var sel = document.getElementById('calcRegiao');
    if (mapa.praca && sel && sel.value !== mapa.praca) {
      sel.value = mapa.praca;
      if (typeof cot !== 'undefined') { cot.selecionadas = []; }
      invalidarSimulacao();
      if (typeof cotRenderDados === 'function') cotRenderDados();
    }
    return mapa;
  }

  // Dropdown de cidades (NotreOne): aparece ao digitar, clique/teclado seleciona.
  function fecharListaCidades(el) {
    var lista = el && el.parentNode && el.parentNode.querySelector('.cot-cidade-lista');
    if (lista) lista.hidden = true;
    if (el) { el.setAttribute('aria-expanded', 'false'); el._cidadeAtiva = -1; }
  }
  function selecionarCidadeCotador(el, item) {
    if (!el || !item) return;
    el.value = item.rotulo;
    ['calcClienteCidade', 'calcClienteCidade2', 'cotCidadeBusca'].forEach(function (id) {
      var campo = document.getElementById(id);
      if (campo) campo.value = item.rotulo;
    });
    fecharListaCidades(el);
    invalidarSimulacao();
    aplicarMapaCidade(item.rotulo); podarSelecionadas();
  }
  global.crmCotCidadeBusca = function (el) {
    if (!el || !el.parentNode) return;
    el.parentNode.classList.add('cot-cidade-wrap');
    var lista = el.parentNode.querySelector('.cot-cidade-lista');
    if (!lista) {
      lista = document.createElement('div');
      lista.className = 'cot-cidade-lista'; lista.setAttribute('role', 'listbox');
      el.parentNode.appendChild(lista);
    }
    var itens = buscarCidadesComercializacao(el.value, 12);
    el._cidades = itens; el._cidadeAtiva = itens.length ? 0 : -1;
    if (!itens.length) {
      lista.innerHTML = String(el.value || '').trim().length >= 2
        ? '<div class="cot-cidade-vazia">Nenhuma cidade da área de comercialização com esse nome — confira a grafia ou a elegibilidade no NotreOne.</div>' : '';
      lista.hidden = !lista.innerHTML;
      el.setAttribute('aria-expanded', lista.hidden ? 'false' : 'true');
      return;
    }
    lista.innerHTML = itens.map(function (item, i) {
      return '<button type="button" role="option" class="cot-cidade-opcao' + (i === 0 ? ' ativa' : '') +
        '" data-i="' + i + '"><strong>' + esc(item.rotulo) + '</strong><small>Filial ' + esc(item.filial) +
        (item.tabela ? ' · tabela ' + esc(item.tabela) : ' · sem tabela no cotador — confirmar no NotreOne') +
        (item.nota ? ' · ' + esc(item.nota) : '') + '</small></button>';
    }).join('');
    lista.hidden = false;
    el.setAttribute('aria-expanded', 'true');
    Array.prototype.forEach.call(lista.querySelectorAll('.cot-cidade-opcao'), function (botao) {
      botao.addEventListener('mousedown', function (ev) {
        ev.preventDefault();
        selecionarCidadeCotador(el, itens[Number(botao.getAttribute('data-i'))]);
      });
    });
  };
  global.crmCotCidadeTecla = function (ev, el) {
    if (!el) return;
    var lista = el.parentNode && el.parentNode.querySelector('.cot-cidade-lista');
    var itens = el._cidades || [];
    if (ev.key === 'Escape') { fecharListaCidades(el); return; }
    if (!lista || lista.hidden || !itens.length) return;
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
      ev.preventDefault();
      el._cidadeAtiva = (el._cidadeAtiva + (ev.key === 'ArrowDown' ? 1 : -1) + itens.length) % itens.length;
      Array.prototype.forEach.call(lista.querySelectorAll('.cot-cidade-opcao'), function (b, i) {
        b.classList.toggle('ativa', i === el._cidadeAtiva);
        if (i === el._cidadeAtiva) b.scrollIntoView({ block: 'nearest' });
      });
    } else if (ev.key === 'Enter' && el._cidadeAtiva >= 0) {
      ev.preventDefault();
      selecionarCidadeCotador(el, itens[el._cidadeAtiva]);
    }
  };
  global.crmCotCidadeBlur = function (el) {
    setTimeout(function () {
      fecharListaCidades(el);
      var itens = buscarCidadesComercializacao(el.value, 30).filter(function (i) {
        return normTexto(i.rotulo) === normTexto(el.value) || normTexto(i.cidade) === normTexto(el.value);
      });
      if (itens.length === 1) selecionarCidadeCotador(el, itens[0]);
      else if (String(el.value || '').trim()) aplicarMapaCidade(el.value);
    }, 150);
  };
  function preencherCliente(cliente) {
    cliente = cliente || {};
    var valores = { Nome: cliente.nome, Telefone: cliente.telefone, Cidade: cliente.cidade, Empresa: cliente.empresa, Cnpj: cliente.cnpj };
    CAMPOS_CLIENTE.forEach(function (campo) {
      ['', '2'].forEach(function (sufixo) {
        var el = document.getElementById('calcCliente' + campo + sufixo);
        if (el) el.value = valores[campo] || '';
      });
    });
  }
  function fetchJsonOk(url) {
    return fetch(url).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status + ' em ' + url);
      return r.json();
    }).catch(function () { return null; });
  }
  function carregarPrecos() {
    if (precosCache) return Promise.resolve(precosCache);
    return Promise.all([
      fetchJsonOk('https://hapvida-saude-nine.vercel.app/assets/data/price-defaults.json'),
      fetchJsonOk('/api/site-config'),
      fetchJsonOk('assets/data/praca-prices.json'),
      fetchJsonOk('assets/data/notredame-prices.json?v=20261218-nd1vida'),
      fetchJsonOk('assets/data/fortaleza-prices.json'),
      fetchJsonOk('assets/data/goiania-prices.json'),
      fetchJsonOk('assets/data/filiais-prices.json'),
      fetchJsonOk('assets/data/regional1-sp-prices.json')
    ]).then(function (res) {
      var defaults = res[0], config = res[1], pracas = res[2], notre = res[3], fortaleza = res[4], goiania = res[5], filiais = res[6], regional1 = res[7];
      var locais = [pracas, notre, fortaleza, goiania, filiais, regional1];
      var temLocal = locais.some(function (b) { return b && b.prices && Object.keys(b.prices).length; });
      // Site remoto fora do ar nao bloqueia as pracas com tabela local.
      if ((!defaults || !defaults.prices) && !temLocal) throw new Error('Tabela de preços indisponível.');
      var prices = Object.assign({}, defaults && defaults.prices ? defaults.prices : {},
        pracas && pracas.prices ? pracas.prices : {}, notre && notre.prices ? notre.prices : {},
        fortaleza && fortaleza.prices ? fortaleza.prices : {}, goiania && goiania.prices ? goiania.prices : {},
        filiais && filiais.prices ? filiais.prices : {}, regional1 && regional1.prices ? regional1.prices : {});
      if (config && config.config && config.config.prices) Object.assign(prices, config.config.prices);
      var campanha = config && config.config && config.config.campaign;
      precosCache = { prices: prices,
        referenceDate: (defaults && defaults.referenceDate) || (pracas && pracas.referenceDate) || 'dezembro/2026',
        publicada: !!(config && config.config && config.config.prices),
        fonteLocal: !(defaults && defaults.prices),
        campanhaFim: campanha && campanha.endsAt ? campanha.endsAt.split('-').reverse().join('/') : '', campanha: campanha || null };
      return precosCache;
    });
  }
  var ROTULOS_PLANO = { 'smart-up-50mais': 'Smart Up 50+', 'smart-rio-50mais': 'Smart Rio 50+',
    'smart-up-ambulatorial': 'Smart Up Ambulatorial', 'smart-rio-ambulatorial': 'Smart Rio Ambulatorial',
    'nosso-medico-fortaleza': 'Nosso Médico Fortaleza', 'nosso-medico-fortaleza-sem-odonto': 'Nosso Médico Fortaleza (sem odonto PME)',
    'nosso-plano-fortaleza': 'Nosso Plano Fortaleza', 'nosso-plano-fortaleza-sem-odonto': 'Nosso Plano Fortaleza (sem odonto PME)',
    'nosso-plano-mix-fortaleza': 'Nosso Plano Mix Fortaleza (só parcial)',
    'nosso-medico-goiania': 'Nosso Médico Goiânia', 'nosso-plano-goiania': 'Nosso Plano Goiânia',
    'nosso-medico-anapolis': 'Nosso Médico Anápolis', 'nosso-plano-anapolis': 'Nosso Plano Anápolis',
    'integrado-rio-verde': 'Integrado Rio Verde', 'pleno-rio-verde': 'Pleno Rio Verde',
    'integrado-quirinopolis': 'Integrado Quirinópolis', 'pleno-quirinopolis': 'Pleno Quirinópolis',
    'pleno-vale-do-paraiba': 'Pleno Vale do Paraíba', 'nosso-medico-vale-do-paraiba': 'Nosso Médico Vale do Paraíba', 'nosso-plano-vale-do-paraiba': 'Nosso Plano Vale do Paraíba', 'nosso-medico': 'Nosso Médico', 'nosso-plano': 'Nosso Plano', pleno: 'Pleno', integrado: 'Integrado',
    'nosso-medico-juazeiro': 'Nosso Médico Juazeiro do Norte', 'nosso-plano-juazeiro': 'Nosso Plano Juazeiro do Norte' };
  function rotuloPlano(plano) {
    if (PLANOS_NOTREDAME[plano]) return PLANOS_NOTREDAME[plano];
    if (ROTULOS_PLANO[plano]) return ROTULOS_PLANO[plano];
    return String(plano || '').split('-').map(function (p) { return p.charAt(0).toUpperCase() + p.slice(1); }).join(' ');
  }
  function atualizarPlanos() {
    var mod = document.getElementById('calcModalidade').value;
    var reg = document.getElementById('calcRegiao').value;
    carregarPrecos().then(function (t) {
      var planos = planosDisponiveis(t.prices, mod, reg);
      var sel = document.getElementById('calcPlano');
      var planoAnterior = sel.value;
      sel.innerHTML = Object.keys(planos).sort().map(function (p) { return '<option value="' + esc(p) + '">' + esc(rotuloPlano(p)) + '</option>'; }).join('');
      if (planoAnterior && planos[planoAnterior]) sel.value = planoAnterior;
      var sel2 = document.getElementById('calcPlano2');
      if (sel2) {
        var anterior2 = sel2.value;
        sel2.innerHTML = '<option value="">Não comparar</option>' + Object.keys(planos).sort().map(function (p) {
          return '<option value="' + esc(p) + '">' + esc(rotuloPlano(p)) + '</option>';
        }).join('');
        if (anterior2 && planos[anterior2] && anterior2 !== sel.value) sel2.value = anterior2;
      }
      atualizarAcomodacoes(planos);
      atualizarAcomodacoes2(planos);
      document.getElementById('calcFonte').textContent = 'Tabela ref. ' + t.referenceDate + (t.publicada ? ' + preços publicados no painel' : ' (valores embutidos do site)');
    }).catch(function (e) { document.getElementById('calcResultado').innerHTML = '<div class="alert alert-warning">' + esc(e.message) + '</div>'; });
  }
  function atualizarAcomodacoes(planos) {
    var mod = document.getElementById('calcModalidade').value;
    var reg = document.getElementById('calcRegiao').value;
    var plano = document.getElementById('calcPlano').value;
    var fonte = planos || planosDisponiveis(precosCache ? precosCache.prices : {}, mod, reg);
    var acoms = ordenarAcomodacoes(Object.keys((fonte[plano] || {})));
    var sel = document.getElementById('calcAcomodacao');
    var anterior = sel.value;
    sel.innerHTML = acoms.map(function (a) { return '<option value="' + esc(a) + '">' + esc(rotuloPlano(a)) + '</option>'; }).join('');
    if (anterior && acoms.indexOf(anterior) !== -1) sel.value = anterior;
    var aviso = document.getElementById('calcAcomodacaoAviso');
    if (aviso) {
      var texto = avisoAcomodacao(fonte, plano);
      aviso.textContent = texto;
      aviso.hidden = !texto;
    }
  }
  function atualizarAcomodacoes2(planos) {
    var sel2 = document.getElementById('calcPlano2'), selA = document.getElementById('calcAcomodacao2');
    if (!sel2 || !selA) return;
    var mod = document.getElementById('calcModalidade').value;
    var reg = document.getElementById('calcRegiao').value;
    var fonte = planos || planosDisponiveis(precosCache ? precosCache.prices : {}, mod, reg);
    var acoms = sel2.value ? ordenarAcomodacoes(Object.keys((fonte[sel2.value] || {}))) : [];
    var anterior = selA.value || document.getElementById('calcAcomodacao').value;
    selA.innerHTML = acoms.map(function (a) { return '<option value="' + esc(a) + '">' + esc(rotuloPlano(a)) + '</option>'; }).join('');
    if (anterior && acoms.indexOf(anterior) !== -1) selA.value = anterior;
    selA.disabled = !sel2.value;
  }
  function calcular() {
    carregarPrecos().then(function (t) {
      var mapaCalc = mapearCidadeComercializacao(dadosCliente().cidade);
      if (mapaCalc && /somente ambulatorial/.test(mapaCalc.nota || '') &&
          document.getElementById('calcAcomodacao').value !== 'ambulatorial') {
        document.getElementById('calcResultado').innerHTML = '<div class="calc-erro"><i class="bi bi-exclamation-triangle-fill"></i><span>⚠️ ' +
          esc(dadosCliente().cidade) + ' é área somente ambulatorial — filtrar só ambulatorial elegível e confirmar no NotreOne, sem propor enfermaria/apartamento.</span></div>';
        invalidarSimulacao(); return;
      }
      var idades = document.getElementById('calcIdades').value.split(/[,\s;]+/).filter(Boolean);
      var s = simular(t.prices, {
        modalidade: document.getElementById('calcModalidade').value,
        regiao: document.getElementById('calcRegiao').value,
        plano: document.getElementById('calcPlano').value,
        acomodacao: document.getElementById('calcAcomodacao').value,
        idades: idades, campanha: t.campanha
      });
      var el = document.getElementById('calcResultado');
      if (s.erro) { el.innerHTML = '<div class="calc-erro"><i class="bi bi-exclamation-triangle-fill"></i><span>' + esc(s.erro) + '</span></div>'; ultimaSimulacao = null; return; }
      ultimaSimulacao = s; ultimoCliente = dadosCliente(); ultimaReferencia = t.referenceDate || '';
      ultimaComparacao = null;
      var plano2El = document.getElementById('calcPlano2');
      if (plano2El && plano2El.value && plano2El.value !== s.plano) {
        var s2 = simular(t.prices, {
          modalidade: s.modalidade, regiao: s.regiao, plano: plano2El.value,
          acomodacao: document.getElementById('calcAcomodacao2').value || s.acomodacao, idades: idades, campanha: t.campanha
        });
        if (!s2.erro) ultimaComparacao = { simulacao: s2, rotulo: rotuloPlano(s2.plano) };
      }
      el.innerHTML =
        '<div class="calc-resumo"><span class="calc-resumo-plano">' + esc(rotuloPlano(s.plano)) + '</span>' +
        '<span class="calc-chip">' + esc(tabelaEmpresarialUnica(s.regiao) && s.modalidade !== 'pf' ? 'EMPRESARIAL' : s.modalidade.toUpperCase()) + ' · ' + esc(rotuloPraca(s.regiao)) + '</span>' +
        '<span class="calc-chip">' + esc(rotuloPlano(s.acomodacao)) + '</span>' +
        '<span class="calc-chip">' + s.vidas + (s.vidas === 1 ? ' vida' : ' vidas') + '</span></div>' +
        '<div class="calc-precos">' +
          '<div class="calc-preco calc-preco-total"><span class="calc-preco-rotulo">Coparticipação total</span>' +
          '<strong class="calc-preco-valor">' + moedaOuNao(copartOfertada(s, 'total') ? s.mensalTotal : null) + (copartOfertada(s, 'total') ? '<small>/mês</small>' : '') + '</strong>' +
          '<span class="calc-preco-nota">' + (copartOfertada(s, 'total') ? 'Paga coparticipação em consultas, exames e urgência' : 'Não ofertada nesta tabela') + '</span></div>' +
          '<div class="calc-preco calc-preco-parcial"><span class="calc-preco-rotulo">Coparticipação parcial</span>' +
          '<strong class="calc-preco-valor">' + moedaOuNao(copartOfertada(s, 'parcial') ? s.mensalParcial : null) + (copartOfertada(s, 'parcial') ? '<small>/mês</small>' : '') + '</strong>' +
          '<span class="calc-preco-nota">' + (copartOfertada(s, 'parcial') ? 'Coparticipação só em terapias especiais' : 'Não ofertada nesta tabela') + '</span></div>' +
        '</div>' +
        (s.desconto75
          ? '<div class="calc-primeira"><i class="bi bi-tag-fill"></i><div><strong>1ª mensalidade com 75% OFF</strong><span>Empresarial nesta praça · total ' + moedaOuNao(copartOfertada(s, 'total') ? s.primeiraTotal : null) + ' · parcial ' + moedaOuNao(copartOfertada(s, 'parcial') ? s.primeiraParcial : null) + '</span></div></div>'
          : '<div class="calc-primeira calc-primeira-neutra"><i class="bi bi-info-circle-fill"></i><div><strong>Sem 75% OFF nesta simulação</strong><span>O desconto da 1ª mensalidade é só empresarial nas praças da campanha.</span></div></div>') +
        (ultimaComparacao ? '<div class="calc-primeira"><i class="bi bi-arrow-left-right"></i><div><strong>Comparando com ' + esc(ultimaComparacao.rotulo) + '</strong><span>total ' + moedaOuNao(copartOfertada(ultimaComparacao.simulacao, 'total') ? ultimaComparacao.simulacao.mensalTotal : null) + ' · parcial ' + moedaOuNao(copartOfertada(ultimaComparacao.simulacao, 'parcial') ? ultimaComparacao.simulacao.mensalParcial : null) + '</span></div></div>' : '') +
        '<div class="calc-pessoas"><h6>Valor por pessoa</h6>' +
        s.linhas.map(function (l) {
          return '<div class="calc-pessoa"><span class="calc-pessoa-idade">' + l.idade + ' anos</span><span class="calc-pessoa-faixa">faixa ' + l.faixa + '</span><span class="calc-pessoa-valor">total <strong>' + moedaOuNao(l.total) + '</strong></span><span class="calc-pessoa-valor">parcial <strong>' + moedaOuNao(l.parcial) + '</strong></span></div>';
        }).join('') + '</div>' +
        '<div class="calc-acoes"><button class="btn calc-btn-proposta" onclick="crmCalcProposta()"><i class="bi bi-file-earmark-text-fill me-2"></i>Gerar proposta/print</button>' +
        '<button class="btn calc-btn-whats" onclick="crmCalcEnviarLink()"><i class="bi bi-whatsapp me-2"></i>Enviar link no WhatsApp do cliente</button>' +
        '<button class="btn calc-btn-proposta" onclick="crmCalcCopiarLink()"><i class="bi bi-link-45deg me-2"></i>Copiar link da proposta</button>' +
        '<button class="btn calc-btn-whats" onclick="crmCalcCopiar()"><i class="bi bi-clipboard me-2"></i>Copiar texto p/ WhatsApp</button>' +
        '<div class="calc-salvar"><select id="calcSalvarCliente" class="form-select" aria-label="Salvar na ficha de"><option value="">Salvar na ficha de...</option>' +
        (global.clients || []).map(function (c) { return '<option value="' + esc(c.id) + '">' + esc(c.nomeTitular || c.nome || c.id) + '</option>'; }).join('') + '</select>' +
        '<button class="btn calc-btn-salvar" onclick="crmCalcSalvar()"><i class="bi bi-folder-check me-2"></i>Salvar simulação</button></div></div>';
    });
  }
  function carregarRede() {
    if (redeCache) return Promise.resolve(redeCache);
    return fetch('https://hapvida-saude-nine.vercel.app/assets/js/network-data.js')
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.text(); })
      .then(function (txt) {
        var m = txt.match(/HAPVIDA_NETWORK_UNITS\s*=\s*(\[[\s\S]*?\]);/);
        redeCache = m ? JSON.parse(m[1]) : [];
        return redeCache;
      }).catch(function () { return []; });
  }
  function extrasUI() {
    var od = document.getElementById('calcOdonto');
    if (od && !od.disabled) cot.odonto = od.value !== 'nao';
    var vig = document.getElementById('calcVigenciaInicio');
    var dia = document.getElementById('calcDiaVencimento');
    var vv = vigenciaVencimento(vig ? vig.value : '', dia ? dia.value : '');
    return { odonto: !!cot.odonto, vigenciaInicio: vig ? vig.value : '',
      diaVencimento: dia ? dia.value : '', vigenciaTexto: vv.texto, vencimento: vv.vencimento };
  }
  function extrasProposta(baseCapturada, comparacaoCapturada, validadeCapturada) {
    return carregarRede().then(function (rede) {
      return Object.assign({ prices: precosCache ? precosCache.prices : null, rede: rede,
        comparacao: comparacaoCapturada !== undefined ? comparacaoCapturada : ultimaComparacao,
        validadeDias: validadeCapturada != null ? validadeCapturada : validadeDiasUI(),
        campanhaFim: precosCache ? precosCache.campanhaFim : '' }, baseCapturada || extrasUI());
    });
  }
  global.crmCalcProposta = function () {
    if (!ultimaSimulacao) return;
    ultimoCliente = dadosCliente();
    var area = document.getElementById('calcPropostaArea');
    if (!area) return;
    extrasProposta().then(function (extras) {
      area.innerHTML = htmlProposta(ultimaSimulacao, ultimoCliente, rotuloPlano(ultimaSimulacao.plano), ultimaReferencia,
        new Date().toLocaleDateString('pt-BR'), extras);
      area.hidden = false;
      area.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  };
  global.crmCalcImprimir = function () { global.print(); };
  global.crmCalcCopiar = function () {
    if (!ultimaSimulacao) return;
    ultimoCliente = dadosCliente();
    var simCopiar = ultimaSimulacao, cliCopiar = ultimoCliente, compCopiar = ultimaComparacao;
    carregarRede().then(function (rede) {
      var semRede = !rede || !rede.length;
      var texto = textoProposta(simCopiar, cliCopiar, rotuloPlano(simCopiar.plano), ultimaReferencia,
        Object.assign({ rede: rede, comparacao: compCopiar, validadeDias: validadeDiasUI() }, extrasUI()));
      if (semRede && !pracaRegional(simCopiar.regiao) && !pracaRegional1(simCopiar.regiao)) {
        texto += '\nRede de atendimento: confirmar lista vigente na contratação (base de rede não carregou agora).';
      }
      if (navigator.clipboard) navigator.clipboard.writeText(texto).then(function () {
        if (global.showToast) global.showToast(semRede ? 'Texto copiado SEM a rede (base não carregou) — confira a rede antes de enviar.' : 'Simulação copiada com rede.', semRede ? 'warning' : 'success');
      });
    });
  };
  global.crmCalcSalvar = function () {
    var sel = document.getElementById('calcSalvarCliente');
    if (!ultimaSimulacao || !sel || !sel.value) { if (global.showToast) global.showToast('Escolha a ficha para salvar.', 'warning'); return; }
    var cliente = (global.clients || []).find(function (c) { return c.id === sel.value; });
    ultimoCliente = dadosCliente();
    var simulacoes = ((cliente && cliente.simulacoes) || []).concat([{
      data: new Date().toISOString(), cliente: ultimoCliente,
      texto: textoProposta(ultimaSimulacao, ultimoCliente, rotuloPlano(ultimaSimulacao.plano), ultimaReferencia, Object.assign({ rede: redeCache, comparacao: ultimaComparacao, validadeDias: validadeDiasUI() }, extrasUI())),
      mensalTotal: ultimaSimulacao.mensalTotal, mensalParcial: ultimaSimulacao.mensalParcial
    }]);
    global.db.collection('clients').doc(sel.value).update({ simulacoes: simulacoes }).then(function () {
      if (cliente) cliente.simulacoes = simulacoes;
      if (global.showToast) global.showToast('Simulação salva na ficha.', 'success');
    }).catch(function (e) { if (global.showToast) global.showToast('Erro ao salvar: ' + e.message, 'danger'); });
  };

  // ---------- Cotador em 4 etapas (Dados, Vidas, Produtos, Resultado) ----------
  var cot = { etapa: 1, tipo: 'empresa', modalidade: 'pj', operadora: 'hapvida', odonto: true,
    faixas: {}, acom: 'ambas', cop: 'ambas', selecionadas: [], resultados: [] };
  function cotOdontoRegra() {
    var planoRef = cot.selecionadas[0] ? cot.selecionadas[0].plano
      : (cot.operadora === 'notredame' ? 'nd-prata' : '');
    return odontoToggle({ regiao: document.getElementById('calcRegiao').value,
      modalidade: cot.modalidade, vidas: cotVidas() || 1, plano: planoRef,
      acomodacao: cot.selecionadas[0] ? cot.selecionadas[0].acomodacao : '' });
  }
  function cotRenderOdonto() {
    var regra = cotOdontoRegra();
    if (!regra.disponivel) cot.odonto = false;
    document.querySelectorAll('[data-cot-odonto]').forEach(function (el) {
      var com = el.getAttribute('data-cot-odonto') === 'com';
      el.classList.toggle('ativo', com === !!cot.odonto);
      el.disabled = com && !regra.disponivel;
    });
    var ajuda = document.getElementById('cotOdontoAjuda');
    if (ajuda) ajuda.textContent = regra.disponivel
      ? (cot.odonto ? regra.rotulo + '. Preços dos produtos já somam o odonto, igual ao NotreOne.'
                     : 'Sem odonto: preços só do plano médico nesta praça.')
      : regra.texto;
    var sel = document.getElementById('calcOdonto');
    if (sel) {
      sel.innerHTML = '<option value="sim">' + esc(regra.rotulo) + '</option><option value="nao">Sem odonto — só o médico</option>';
      sel.value = cot.odonto ? 'sim' : 'nao';
      sel.disabled = !regra.disponivel;
    }
    var rot = document.getElementById('calcOdontoRotulo');
    if (rot) rot.textContent = regra.disponivel ? 'Odonto (igual ao NotreOne)' : 'Odonto a confirmar nesta praça';
  }
  global.crmCotOdonto = function (com) {
    var tinhaResultado = cot.resultados.length > 0;
    cot.odonto = !!com && cotOdontoRegra().disponivel;
    invalidarSimulacao(); podarSelecionadas();
    cotRenderOdonto();
    if (cot.etapa === 3) cotRenderProdutos();
    if (tinhaResultado) { global.crmCotCalcular(); }
  };
  FAIXAS.forEach(function (f) { cot.faixas[f] = 0; });
  function cotIdades() {
    var idades = [];
    FAIXAS.forEach(function (f) {
      var idade = f === '59+' ? 60 : Number(f.split('-')[0]) + 2;
      for (var i = 0; i < (cot.faixas[f] || 0); i++) idades.push(idade);
    });
    return idades;
  }
  function cotVidas() { return cotIdades().length; }
  function cotCidadeTxt() { return rotuloPraca(document.getElementById('calcRegiao').value).replace('/', ' - '); }
  function cotMenorPreco() {
    if (!precosCache || !cotVidas()) return null;
    var combos = cotCombinacoes();
    if (!combos.length) return null;
    return Math.min.apply(null, combos.map(function (c) { return c.valor; }));
  }
  function cotResumo() {
    var vidas = cotVidas(), menor = cotMenorPreco();
    var txt = cotCidadeTxt() + ' · ' + (vidas ? vidas + (vidas === 1 ? ' vida' : ' vidas') : 'sem vidas') +
      (cot.selecionadas.length ? ' · ' + cot.selecionadas.length + ' opções' : '') +
      (menor != null ? ' · menor: ' + moeda(menor) : '');
    ['cotResumo1','cotResumo2','cotResumo3','cotResumo4'].forEach(function (id) {
      var el = document.getElementById(id); if (el) el.innerHTML = esc(txt).replace(/menor: (R\$ [\d.,]+)/, 'menor: <strong class="cot-destaque">$1</strong>');
    });
    var tv = document.getElementById('cotTotalVidas');
    if (tv) tv.textContent = vidas + (vidas === 1 ? ' vida' : ' vidas');
  }
  function cotSyncLegado() {
    document.getElementById('calcModalidade').value = cot.modalidade;
    document.getElementById('calcIdades').value = cotIdades().join(',');
    var sel = document.getElementById('calcPlano'), selA = document.getElementById('calcAcomodacao');
    var sel2 = document.getElementById('calcPlano2'), selA2 = document.getElementById('calcAcomodacao2');
    function preencher(el, valor) { el.innerHTML = valor ? '<option value="' + esc(valor) + '">' + esc(rotuloPlano(valor)) + '</option>' : '<option value="">Não comparar</option>'; el.value = valor || ''; }
    var p1 = cot.selecionadas[0], p2 = cot.selecionadas[1];
    preencher(sel, p1 ? p1.plano : ''); preencher(selA, p1 ? p1.acomodacao : '');
    preencher(sel2, p2 ? p2.plano : ''); preencher(selA2, p2 ? p2.acomodacao : '');
  }
  function cotRenderEtapa() {
    document.querySelectorAll('[data-cot-etapa]').forEach(function (el) {
      el.hidden = Number(el.getAttribute('data-cot-etapa')) !== cot.etapa;
    });
    document.querySelectorAll('[data-cot-passo]').forEach(function (el) {
      var n = Number(el.getAttribute('data-cot-passo'));
      el.classList.toggle('ativo', n === cot.etapa);
      el.classList.toggle('feito', n < cot.etapa);
    });
    var nomes = { 1: 'Dados', 2: 'Vidas', 3: 'Produtos', 4: 'Resultado' };
    document.getElementById('cotEtapaTxt').textContent = 'Etapa ' + cot.etapa + ' de 4';
    document.getElementById('cotEtapaNome').textContent = nomes[cot.etapa];
    cotResumo();
  }
  function cotRenderDados() {
    var regiaoDados = document.getElementById('calcRegiao').value;
    if (cot.tipo === 'empresa') cot.modalidade = modalidadeEfetiva(cot.modalidade, regiaoDados);
    document.getElementById('cotTipoEmpresa').classList.toggle('ativo', cot.tipo === 'empresa');
    document.getElementById('cotTipoPF').classList.toggle('ativo', cot.tipo === 'pf');
    document.getElementById('cotEmpresaTipo').hidden = cot.tipo !== 'empresa' || tabelaEmpresarialUnica(regiaoDados);
    document.getElementById('cotModMEI').classList.toggle('ativo', cot.modalidade === 'mei');
    document.getElementById('cotModPJ').classList.toggle('ativo', cot.modalidade === 'pj');
    document.getElementById('cotTipoAjuda').textContent = cot.tipo === 'pf'
      ? 'Plano individual ou familiar: titular e dependentes, somente Hapvida.'
      : tabelaEmpresarialUnica(regiaoDados)
        ? 'Plano empresarial — tabela única nesta praça, sem diferenciação MEI/Demais empresas.'
        : 'Plano empresarial PME (1 a 99 vidas).';
    var regiaoAtual = document.getElementById('calcRegiao').value;
    if (!operadoraDisponivelNaPraca(regiaoAtual, cot.operadora)) {
      cot.operadora = 'hapvida';
      cot.aviso = 'Nesta praça só cota Hapvida — NotreDame (Metais/Tradicional) é só SP/RJ.';
    }
    var btnND = document.getElementById('cotOpNotre');
    btnND.hidden = !operadoraDisponivelNaPraca(regiaoAtual, 'notredame');
    btnND.disabled = false;
    btnND.title = 'NotreDame nesta tabela: Demais empresas 2+ vidas; SP 1 vida Super Simples só total na faixa verificada';
    document.getElementById('cotOpHapvida').classList.toggle('ativo', cot.operadora === 'hapvida');
    btnND.classList.toggle('ativo', cot.operadora === 'notredame');
    var subHap = document.getElementById('cotOpHapvidaSub');
    if (subHap) subHap.textContent = rotuloPlanosPraca(regiaoAtual, cot.tipo);
    document.getElementById('cotOperadoraAjuda').textContent = (cot.aviso ? cot.aviso + ' ' : '') + (cot.operadora === 'notredame'
      ? 'Em ' + cotCidadeTxt() + ': NotreDame Linha Metais e Tradicional (Advance, Premium, Infinity).'
      : regiaoAtual === 'fortaleza' ? 'Em Fortaleza/CE: Hapvida ' + rotuloPlanosPraca(regiaoAtual, cot.tipo) + ' (sem 75% OFF).'
      : (regiaoAtual === 'goiania' || regiaoAtual === 'anapolis' || regiaoAtual === 'juazeiro') ? 'Em ' + cotCidadeTxt() + ': Hapvida Nosso Médico e Nosso Plano — PF e empresarial a partir de 2 vidas (PJ 1 vida sem tabela; sem 75% OFF).'
      : regiaoAtual === 'leme' ? 'Leme/SP: Hapvida e NotreDame não cotam PF nem PJ no NotreOne (sem venda) — não propor preço; confirmar alternativa na contratação.'
      : pracaRegional1(regiaoAtual) ? 'Em ' + cotCidadeTxt() + ': Hapvida ' + rotuloPlanosPraca(regiaoAtual, cot.tipo) + ' — PF, empresarial 1 vida e 2–29 vidas, tabela empresarial única (75% OFF empresarial na 1ª mensalidade, confirmar na contratação).'
      : (regiaoAtual === 'rio-verde' || regiaoAtual === 'quirinopolis') ? 'Em ' + cotCidadeTxt() + ': Hapvida Integrado e Pleno — só empresarial a partir de 2 vidas (PF e PJ 1 vida sem tabela; sem 75% OFF).'
      : 'Em ' + cotCidadeTxt() + ': Hapvida ' + rotuloPlanosPraca(regiaoAtual, cot.tipo) + (cot.tipo === 'pf' && regiaoAtual !== 'rj' ? ', Ambulatorial e 50+.' : '.'));
    document.getElementById('cotTabelaAplicada').textContent = cotCidadeTxt();
    cotRenderOdonto(); cotSyncLegado(); cotResumo();
  }
  function cotRenderFaixas() {
    document.getElementById('cotFaixas').innerHTML = FAIXAS.map(function (f) {
      var rotulo = f === '59+' ? '59 ou mais' : f.replace('-', ' a ');
      return '<div class="cot-faixa"><span>' + rotulo + '</span><div>' +
        '<button type="button" onclick="crmCotFaixa(\'' + f + '\',-1)" aria-label="Diminuir ' + rotulo + '">−</button>' +
        '<strong>' + (cot.faixas[f] || 0) + '</strong>' +
        '<button type="button" class="cot-mais" onclick="crmCotFaixa(\'' + f + '\',1)" aria-label="Aumentar ' + rotulo + '">+</button></div></div>';
    }).join('');
    document.getElementById('cotVidasAjuda').textContent = cotVidas()
      ? cotVidas() + (cotVidas() === 1 ? ' vida informada' : ' vidas informadas')
      : 'Informe pelo menos uma vida em alguma faixa etária';
    cotSyncLegado(); cotResumo();
  }
  function cotCombinacoes() {
    if (!precosCache) return [];
    var reg = document.getElementById('calcRegiao').value;
    var planos = planosDisponiveis(precosCache.prices, cot.modalidade, reg, cot.operadora);
    var combos = [];
    var mapaCliente = mapearCidadeComercializacao(dadosCliente().cidade);
    var somenteAmbulatorial = !!(mapaCliente && /somente ambulatorial/.test(mapaCliente.nota || ''));
    Object.keys(planos).sort().forEach(function (plano) {
      // Fortaleza PME 30+: toggle escolhe a variante (Medica1 com odonto x
      // Medica2 sem odonto), igual ao NotreOne — nao mistura as duas.
      if (reg === 'fortaleza' && cotVidas() >= 30) {
        if (cot.odonto && /sem-odonto/.test(plano)) return;
        if (!cot.odonto && !/sem-odonto/.test(plano)) return;
      }
      ordenarAcomodacoes(Object.keys(planos[plano])).forEach(function (acom) {
        if (somenteAmbulatorial && acom !== 'ambulatorial') return;
        if (cot.acom !== 'ambas' && cot.acom !== acom) return;
        var s = simular(precosCache.prices, { modalidade: cot.modalidade, regiao: reg, plano: plano, acomodacao: acom, idades: cotIdades(), idadesExatas: false, campanha: precosCache.campanha });
        if (s.erro) return;
        ['parcial', 'total'].forEach(function (cop) {
          if (cot.cop !== 'ambas' && cot.cop !== cop) return;
          // Combo exige preco medico > 0 naquela coparticipacao:
          // ausente nao vira combo so de odonto.
          var medico = cop === 'total' ? s.mensalTotal : s.mensalParcial;
          if (!copartOfertada(s, cop) || !(medico > 0)) return;
          var tt = totaisComOdonto(s, cot.odonto);
          var valor = cop === 'total' ? tt.mensalTotal : tt.mensalParcial;
          if (!(valor > 0)) return;
          combos.push({ chave: plano + '|' + acom + '|' + cop, plano: plano, acomodacao: acom, copart: cop, valor: valor,
            valorMedico: cop === 'total' ? s.mensalTotal : s.mensalParcial, odontoMensal: tt.odontoMensal,
            primeira: cop === 'total' ? tt.primeiraTotal : tt.primeiraParcial, simulacao: s });
        });
      });
    });
    return combos;
  }
  function cotRenderProdutos() {
    cotRenderOdonto();
    document.querySelectorAll('[data-cot-acom]').forEach(function (el) { el.classList.toggle('ativo', el.getAttribute('data-cot-acom') === cot.acom); });
    document.querySelectorAll('[data-cot-cop]').forEach(function (el) { el.classList.toggle('ativo', el.getAttribute('data-cot-cop') === cot.cop); });
    var area = document.getElementById('cotProdutos');
    if (!cotVidas()) { area.innerHTML = '<p class="cot-ajuda">Informe as vidas na etapa 2 para ver os produtos com preço.</p>'; cotResumo(); return; }
    var regProdutos = document.getElementById('calcRegiao').value;
    if (cot.operadora === 'notredame' && cotVidas() < 2 && regProdutos !== 'sp') {
      area.innerHTML = '<p class="cot-ajuda">NotreDame 1 vida (Super Simples) neste cotador só tem preço verificado em São Paulo/SP, coparticipação total, faixa 00–18. Nesta praça, cote Hapvida ou confirme no NotreOne, sem preço presumido.</p>'; cotResumo(); return;
    }
    if (regProdutos === 'leme') {
      area.innerHTML = '<p class="cot-ajuda">Leme/SP sem venda Hapvida/NotreDame no NotreOne (15/12/2026): não cota PF nem PJ, sem preço presumido. A rede própria existe, mas não há tabela de venda — confirmar alternativa antes de propor.</p>'; cotResumo(); return;
    }
    if ((regProdutos === 'rio-verde' || regProdutos === 'quirinopolis') && cot.tipo === 'pf') {
      area.innerHTML = '<p class="cot-ajuda">' + esc(rotuloPraca(regProdutos)) + ' não cota PF no NotreOne — só empresarial a partir de 2 vidas (Integrado/Pleno), sem preço presumido.</p>'; cotResumo(); return;
    }
    if (['goiania','anapolis','rio-verde','quirinopolis','juazeiro'].indexOf(regProdutos) !== -1 && cot.tipo === 'empresa' && cotVidas() === 1) {
      area.innerHTML = '<p class="cot-ajuda">' + esc(rotuloPraca(regProdutos)) + ' empresarial 1 vida não tem tabela no NotreOne — sem preço presumido. Cote a partir de 2 vidas' + ((regProdutos === 'rio-verde' || regProdutos === 'quirinopolis') ? '' : ' ou PF') + ', ou confirme no NotreOne.</p>'; cotResumo(); return;
    }
    var erroP = precosCache ? erroPorte(precosCache.prices, cot.modalidade, regProdutos, cotVidas(), null) : null;
    if (erroP) { area.innerHTML = '<p class="cot-alerta">⚠️ ' + esc(erroP) + '</p>'; cotResumo(); return; }
    var mapaProd = mapearCidadeComercializacao(dadosCliente().cidade);
    var avisoAmb = mapaProd && /somente ambulatorial/.test(mapaProd.nota || '')
      ? '<p class="cot-alerta">⚠️ ' + esc(dadosCliente().cidade) + ' é área somente ambulatorial — produtos filtrados só para ambulatorial elegível; confirmar no NotreOne antes de fechar.</p>' : '';
    var combos = cotCombinacoes();
    if (!combos.length) { area.innerHTML = avisoAmb + '<p class="cot-ajuda">' + (cot.operadora === 'notredame' && cotVidas() < 2
      ? 'NotreDame 1 vida (Super Simples) neste cotador só tem preço verificado no NotreOne em 18/12/2026 para Prata SP, faixa 00–18, coparticipação total (enfermaria R$ 212,08 · apartamento R$ 235,41). Outras faixas/planos: confirmar no NotreOne, sem preço presumido.'
      : 'Sem produto nesta combinação de tipo, praça e operadora na tabela de dezembro — confirmar no NotreOne, sem preço presumido.') + '</p>'; cotResumo(); return; }
    var porPlano = {};
    combos.forEach(function (c) { (porPlano[c.plano] = porPlano[c.plano] || []).push(c); });
    var marcadas = cot.selecionadas.length;
    area.innerHTML = avisoAmb + '<p class="cot-produtos-cab">' + (cot.operadora === 'notredame' ? 'NotreDame' : 'Hapvida') + ' · ' +
      esc(cotCidadeTxt()) + ' · <strong class="cot-destaque">' + marcadas + ' combinações marcadas</strong></p>' +
      Object.keys(porPlano).map(function (plano) {
        var lista = porPlano[plano];
        var menor = Math.min.apply(null, lista.map(function (c) { return c.valor; }));
        var acoms = [...new Set(lista.map(function (c) { return c.acomodacao; }))];
        return '<div class="cot-produto"><div class="cot-produto-topo"><div><strong>' + esc(rotuloPlano(plano)) + '</strong>' +
          '<small>' + acoms.map(function (a) { return rotuloAcomodacao(a); }).join(' e ') +
          (cot.operadora === 'notredame' ? ' · com reembolso conforme o plano' : ' · sem reembolso') + '</small></div>' +
          '<div class="cot-produto-preco"><small>a partir de</small><strong>' + moeda(menor) + '</strong></div></div>' +
          lista.map(function (c) {
            var marcada = cot.selecionadas.some(function (x) { return x.chave === c.chave; });
            return '<label class="cot-combo' + (marcada ? ' marcada' : '') + '"><input type="checkbox" ' + (marcada ? 'checked ' : '') +
              'onchange="crmCotMarcar(\'' + c.chave + '\',this.checked)"><span>' +
              rotuloAcomodacao(c.acomodacao) + ', coparticipação ' + c.copart + '</span>' +
              '<strong>' + moeda(c.valor) + '</strong></label>';
          }).join('') + '</div>';
      }).join('');
    cotSyncLegado(); cotResumo();
  }
  function cotRenderResultado() {
    var area = document.getElementById('cotResultado');
    if (!cot.resultados.length) { area.innerHTML = '<p class="cot-ajuda">Calcule na etapa Produtos para ver o resultado.</p>'; return; }
    var ordenados = cot.resultados.slice().sort(function (a, b) { return a.valor - b.valor; });
    var menor = ordenados[0].valor;
    var s0 = ordenados[0].simulacao;
    var cards = ordenados.map(function (r) {
      return '<div class="cot-resultado-card' + (r.valor === menor ? ' menor' : '') + '">' +
        (r.valor === menor ? '<span class="cot-selo-menor">Menor preço</span>' : '') +
        '<small>' + (cot.operadora === 'notredame' ? 'NotreDame' : 'Hapvida') + '</small><strong>' + esc(rotuloPlano(r.plano)) + '</strong>' +
        '<span>' + rotuloAcomodacao(r.acomodacao) + ' · copart. ' + r.copart + '</span>' +
        '<b>' + moeda(r.valor) + '<small>/mês</small></b><span>' + moeda(r.valor / s0.vidas) + ' por vida</span>' +
        (r.odontoMensal ? '<span>médico ' + moeda(r.valorMedico) + ' + odonto ' + moeda(r.odontoMensal) + ' já somado</span>' : '') +
        (r.simulacao.desconto75 ? '<span>1ª mensalidade: ' + moeda(r.primeira) + ' (75% OFF só no médico)</span>' : '') + '</div>';
    }).join('');
    var faixasUsadas = FAIXAS.filter(function (f) { return cot.faixas[f] > 0; });
    function valorFaixa(r, f) {
      var linhas = r.simulacao.linhas.filter(function (l) { return l.faixa === f; });
      if (!linhas.length) return 0;
      return linhas.reduce(function (a, l) { return a + (l[r.copart] || 0); }, 0);
    }
    var comparativo = '<details class="cot-detalhes" open><summary><strong>Comparativo por faixa etária (subtotal · unitário)</strong></summary>' +
      '<div class="cot-tabela-wrap"><table class="cot-tabela"><thead><tr><th>Faixa</th><th>Qtd</th>' +
      ordenados.map(function (r) { return '<th>' + esc(rotuloPlano(r.plano).toUpperCase()) + '<small>' + (r.acomodacao === 'enfermaria' ? 'Enf.' : (r.acomodacao === 'ambulatorial' ? 'Amb.' : 'Apto.')) + ' · cop. ' + r.copart + '</small></th>'; }).join('') +
      '</tr></thead><tbody>' + faixasUsadas.map(function (f) {
        return '<tr><td>' + (f === '59+' ? '59 ou mais' : f.replace('-', ' a ')) + '</td><td>' + cot.faixas[f] + '</td>' +
          ordenados.map(function (r) { var v = valorFaixa(r, f); return '<td>' + moeda(v) + '<small>' + moeda(v / cot.faixas[f]) + ' un.</small></td>'; }).join('') + '</tr>';
      }).join('') + (ordenados.some(function (r) { return r.odontoMensal; })
        ? '<tr><td>Odonto já somado</td><td>' + s0.vidas + '</td>' +
          ordenados.map(function (r) { return '<td>' + moeda(r.odontoMensal || 0) + '</td>'; }).join('') + '</tr>' : '') +
      '<tr class="cot-total"><td>Total mensal</td><td>' + s0.vidas + '</td>' +
      ordenados.map(function (r) { return '<td>' + moeda(r.valor) + '</td>'; }).join('') + '</tr>' +
      '<tr><td>Média por vida</td><td></td>' + ordenados.map(function (r) { return '<td>' + moeda(r.valor / s0.vidas) + '</td>'; }).join('') + '</tr>' +
      '</tbody></table></div></details>';
    function detalhe(titulo, corpo, aberto) { return '<details class="cot-detalhes"' + (aberto ? ' open' : '') + '><summary><strong>' + titulo + '</strong></summary><div class="cot-detalhe-corpo">' + corpo + '</div></details>'; }
    var tabelaFaixas = FAIXAS.map(function (f) {
      var v = precoFaixa(precosCache.prices, s0, ordenados[0].copart, f);
      return '<tr><td>' + (f === '59+' ? '59 ou mais' : f.replace('-', ' a ')) + ' anos</td><td>' + (v == null ? '—' : moeda(v)) + '</td></tr>';
    }).join('');
    cotRenderOdonto();
    var cliRes = dadosCliente(), exUI = extrasUI();
    var odRes = odontoInfo(s0, exUI.odonto);
    var avisoVal = avisoValidadeTabela(precosCache.referenceDate, precosCache.campanhaFim);
    // Coparticipacao detalhada de cada plano selecionado (total e parcial)
    var copDetalhe = ordenados.map(function (r) {
      var cop = coparticipacaoPlano(r.simulacao);
      if (!cop) return '<p><strong>' + esc(rotuloPlano(r.plano)) + ':</strong> confirmar coparticipação no fechamento.</p>';
      function tab(titulo, linhas) {
        return '<p><strong>' + esc(rotuloPlano(r.plano)) + ' — ' + titulo + '</strong></p><div class="cot-tabela-wrap"><table class="cot-tabela"><tbody>' +
          linhas.map(function (l) { return '<tr><td>' + esc(l[0]) + '</td><td>' + esc(l[1]) + '</td></tr>'; }).join('') + '</tbody></table></div>';
      }
      return (copartOfertada(r.simulacao, 'total') ? tab('coparticipação total', cop.total) : '<p><strong>' + esc(rotuloPlano(r.plano)) + ' — coparticipação total:</strong> não ofertada nesta tabela.</p>') +
        (copartOfertada(r.simulacao, 'parcial') ? tab('coparticipação parcial', cop.parcial) : '<p><strong>' + esc(rotuloPlano(r.plano)) + ' — coparticipação parcial:</strong> não ofertada nesta tabela.</p>');
    }).join('');
    var exemplos = exemploUsoCopart(s0);
    var exemploHtml = exemplos ? '<p>Exemplo com tetos máximos de coparticipação do ' + esc(rotuloPlano(s0.plano)) +
      ' (não é previsão de uso):</p><div class="cot-tabela-wrap"><table class="cot-tabela"><thead><tr><th>Cenário</th><th>Copart. total</th><th>Custo do mês (total)</th><th>Copart. parcial</th><th>Custo do mês (parcial)</th></tr></thead><tbody>' +
      exemplos.map(function (e) { return '<tr><td>' + esc(e.cenario) + '</td><td>' + moeda(e.copartTotal) + '</td><td>' + moedaOuNao(e.custoMesTotal) + '</td><td>' + moeda(e.copartParcial) + '</td><td>' + moedaOuNao(e.custoMesParcial) + '</td></tr>'; }).join('') +
      '</tbody></table></div>' : '<p>Confirmar coparticipação no fechamento.</p>';
    var reajustes = reajusteProximaFaixa(precosCache.prices, s0, ordenados[0].copart);
    var reajusteHtml = '<div class="cot-tabela-wrap"><table class="cot-tabela"><thead><tr><th>Faixa atual</th><th>Vidas</th><th>Valor/vida</th><th>Próxima faixa</th><th>Valor/vida</th><th>Reajuste</th></tr></thead><tbody>' +
      reajustes.map(function (r) {
        return '<tr><td>' + r.faixa + '</td><td>' + r.vidas + '</td><td>' + (r.valorAtual == null ? '—' : moeda(r.valorAtual)) + '</td><td>' +
          (r.proximaFaixa || '— (última faixa)') + '</td><td>' + (r.valorProxima == null ? '—' : moeda(r.valorProxima)) + '</td><td>' +
          (r.percentual == null ? '—' : r.percentual.toLocaleString('pt-BR', { minimumFractionDigits: 2 }) + '%') + '</td></tr>';
      }).join('') + '</tbody></table></div><p>Quando o beneficiário muda de faixa no aniversário. Não inclui reajuste anual do contrato.</p>';
    var objecoesHtml = textosObjecoes(s0, cliRes, rotuloPlano(s0.plano)).map(function (o, i) {
      return '<div class="cot-objecao"><strong>' + esc(o[0]) + '</strong><p>' + esc(o[1]) + '</p>' +
        '<button class="cot-btn-secundario" type="button" onclick="crmCotCopiarObjecao(' + i + ')">Copiar texto</button></div>';
    }).join('');
    area.innerHTML = '<h6 class="cot-titulo"><span>4</span> Resultado · ' + s0.vidas + (s0.vidas === 1 ? ' vida' : ' vidas') + '</h6>' +
      '<p class="cot-ajuda">' + (cot.operadora === 'notredame' ? 'NotreDame' : 'Hapvida') + ' · ' + esc(cotCidadeTxt()) + ' · ' + ordenados.length + ' opções</p>' +
      '<p class="cot-validade' + (avisoVal.expirada ? ' expirada' : '') + '">⏳ ' + esc(avisoVal.texto) + '</p>' +
      (s0.descontoFamiliaPct ? '<p class="cot-validade">👨‍👩‍👧 Desconto família PF de ' + s0.descontoFamiliaPct + '% já calculado: total <strong>' +
        moedaOuNao(copartOfertada(s0, 'total') ? s0.mensalTotalFamilia : null) + '</strong> · parcial <strong>' + moedaOuNao(copartOfertada(s0, 'parcial') ? s0.mensalParcialFamilia : null) + '</strong> (tabela: ' +
        moedaOuNao(copartOfertada(s0, 'total') ? s0.mensalTotalTabela : null) + ' / ' + moedaOuNao(copartOfertada(s0, 'parcial') ? s0.mensalParcialTabela : null) + ').</p>' : '') +
      '<div class="cot-resultado-cards">' + cards + '</div>' + comparativo +
      '<div id="cotCompararOperadoras"></div>' +
      '<div class="cot-acoes-rapidas">' + (operadoraDisponivelNaPraca(document.getElementById('calcRegiao').value, 'notredame') ? '<button class="cot-btn-secundario" type="button" onclick="crmCotCompararOperadoras()">Comparar Hapvida x NotreDame</button>' : '') +
      '<button class="cot-btn-secundario" type="button" onclick="crmCotSalvarCotacao()">Salvar cotação</button>' +
      '<button class="cot-btn-secundario" type="button" onclick="crmCotDuplicar()">Duplicar cotação</button></div>' +
      '<div class="cot-busca-linha"><select id="cotSalvarFicha" class="cot-input" aria-label="Salvar no histórico da ficha de"><option value="">Histórico: escolher ficha do cliente…</option>' +
      (global.clients || []).map(function (c) { return '<option value="' + esc(c.id) + '">' + esc(c.nomeTitular || c.nome || c.id) + '</option>'; }).join('') +
      '</select><button class="cot-btn-secundario" type="button" onclick="crmCotSalvarHistorico()">Salvar no histórico</button></div>' +
      detalhe('Rede de atendimento por plano e praça', '<div id="cotRedeResumo">Carregando rede…</div>', true) +
      detalhe('Tabela de valores por faixa etária (valor unitário)', '<table class="cot-tabela"><tbody>' + tabelaFaixas + '</tbody></table>') +
      detalhe('Coparticipação detalhada por procedimento (total e parcial)', copDetalhe) +
      detalhe('Total x parcial — exemplo de uso no mês', exemploHtml) +
      detalhe('Reajuste por mudança de faixa (aniversário)', reajusteHtml) +
      detalhe('Odonto, vigência e vencimento', '<p>' + esc(odRes ? odRes.texto : 'Odonto não incluído nesta cotação (ative em Personalizar proposta).') +
        '</p><p>' + esc(exUI.vigenciaTexto) + '</p>') +
      detalhe('Carências — ' + (cot.tipo === 'pf' ? 'Pessoa Física' : 'Empresarial'), '<p>' + esc(carenciasPadrao(s0)) + '</p>') +
      detalhe('Textos prontos para objeções', objecoesHtml) +
      detalhe('Observações', '<p>Valores confirmados na contratação. ' + (s0.desconto75 ? '75% OFF na 1ª mensalidade empresarial na campanha vigente. ' : '') +
        'Aproveitamento de carência depende de análise da operadora.</p>');
    carregarRede().then(function (rede) {
      var el = document.getElementById('cotRedeResumo'); if (!el) return;
      el.innerHTML = ordenados.map(function (r) {
        var info = redeDoPlano(rede, r.simulacao);
        var alerta = alertaCidadeCliente(cliRes.cidade, info, r.simulacao);
        if (!info) return '<p><strong>' + esc(rotuloPlano(r.plano)) + ' (' + (r.simulacao.operadora === 'notredame' ? 'NotreDame' : 'Hapvida') +
          ' · ' + esc(rotuloPraca(r.simulacao.regiao)) + '):</strong> rede própria e credenciada do plano — lista completa confirmada na contratação, sem unidade presumida.</p>' +
          (alerta ? '<p class="cot-alerta">⚠️ ' + esc(alerta) + '</p>' : '');
        var unidades = [];
        info.cidades.forEach(function (cidade) { info.porCidade[cidade].forEach(function (u) { unidades.push({ cidade: cidade, u: u }); }); });
        return '<p><strong>' + esc(rotuloPlano(r.plano)) + ' · ' + esc(info.rotulo) + ' · praça ' + esc(info.praca) + ':</strong> ' +
          info.total + ' unidades na base' + (info.listadas != null && info.listadas !== info.total ? ', ' + info.listadas + ' listadas' : '') +
          ' em ' + info.cidades.length + ' cidades (' + info.cidades.map(esc).join(', ') + ').</p>' +
          (info.aviso ? '<p>' + esc(info.aviso) + '</p>' : '') +
          (alerta ? '<p class="cot-alerta">⚠️ ' + esc(alerta) + '</p>' : '') +
          '<div class="cot-tabela-wrap"><table class="cot-tabela"><thead><tr><th>Cidade</th><th>Unidade</th><th>Tipo</th><th>Endereço</th></tr></thead><tbody>' +
          unidades.slice(0, 30).map(function (x) {
            return '<tr><td>' + esc(x.cidade) + '</td><td>' + esc(x.u.name || '—') + '</td><td>' + esc(x.u.type || x.u.category || '—') +
              '</td><td>' + esc(x.u.address || '—') + '</td></tr>';
          }).join('') + '</tbody></table></div>' +
          (unidades.length > 30 ? '<p>Mostrando 30 de ' + unidades.length + ' unidades listadas' + (info.total !== unidades.length ? ' (' + info.total + ' na base)' : '') + ' — lista completa na proposta.</p>' : '');
      }).join('');
    });
    cotResumo();
  }
  global.crmCotIr = function (etapa) {
    if (etapa >= 3 && !cotVidas()) { toastCalc('Informe pelo menos uma vida na etapa 2.', 'warning'); etapa = 2; }
    if (etapa === 4 && !cot.resultados.length) { global.crmCotCalcular(); return; }
    cot.etapa = etapa;
    if (etapa === 3) carregarPrecos().then(cotRenderProdutos);
    cotRenderEtapa();
  };
  global.crmCotNova = function () {
    cot.selecionadas = []; cot.etapa = 1; invalidarSimulacao();
    preencherCliente({});
    FAIXAS.forEach(function (f) { cot.faixas[f] = 0; });
    cotRenderDados(); cotRenderFaixas(); cotRenderEtapa();
  };
  global.crmCotTipo = function (tipo) {
    cot.tipo = tipo;
    cot.modalidade = tipo === 'pf' ? 'pf' : (cot.modalidade === 'pf' ? 'pj' : cot.modalidade);
    cot.aviso = '';
    if (cot.operadora === 'notredame' && (cot.tipo !== 'empresa' || cot.modalidade !== 'pj')) {
      cot.operadora = 'hapvida';
      cot.aviso = 'NotreDame nesta tabela é Demais empresas a partir de 2 vidas (sem PF ou MEI; SP 1 vida só total na faixa verificada) — voltei para Hapvida nesta combinação.';
    }
    cot.selecionadas = []; invalidarSimulacao();
    cotRenderDados();
  };
  global.crmCotModalidade = function (mod) {
    cot.modalidade = modalidadeEfetiva(mod, document.getElementById('calcRegiao').value); cot.aviso = '';
    if (cot.operadora === 'notredame' && mod !== 'pj') {
      cot.operadora = 'hapvida';
      cot.aviso = 'NotreDame nesta tabela é Demais empresas a partir de 2 vidas (sem PF ou MEI; SP 1 vida só total na faixa verificada) — voltei para Hapvida nesta combinação.';
    }
    cot.selecionadas = []; invalidarSimulacao(); cotRenderDados();
  };
  global.crmCotOperadora = function (op) {
    var ajustado = ajustarParaOperadora(Object.assign({}, cot, { regiao: document.getElementById('calcRegiao').value }), op);
    cot.tipo = ajustado.tipo; cot.modalidade = ajustado.modalidade;
    cot.operadora = ajustado.operadora; cot.acom = ajustado.acom; cot.aviso = ajustado.aviso;
    cot.selecionadas = []; invalidarSimulacao(); cotRenderDados();
  };
  global.crmCotCidade = function () { cot.selecionadas = []; invalidarSimulacao(); cotRenderDados(); podarSelecionadas(); };
  global.crmCotFaixa = function (faixa, delta) {
    if (delta > 0 && cotVidas() >= 99) {
      toastCalc('Acima de 99 vidas não cota neste cotador — confirmar no NotreOne.', 'warning'); return;
    }
    cot.faixas[faixa] = Math.max(0, Math.min(99, (cot.faixas[faixa] || 0) + delta));
    cot.selecionadas = []; invalidarSimulacao();
    cotRenderFaixas();
  };
  global.crmCotZerarFaixas = function () { FAIXAS.forEach(function (f) { cot.faixas[f] = 0; }); cot.selecionadas = []; invalidarSimulacao(); cotRenderFaixas(); };
  global.crmCotColarDatas = function () {
    var texto = document.getElementById('cotDatas').value || '';
    var datas = texto.match(/(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2,4})/g) || [];
    if (!datas.length) { toastCalc('Não achei datas no texto colado.', 'warning'); return; }
    var novasFaixas = {}; FAIXAS.forEach(function (f) { novasFaixas[f] = 0; });
    var hoje = new Date(), ok = 0;
    datas.forEach(function (d) {
      var p = d.split(/[\/\-.]/).map(Number);
      var ano = p[2] < 100 ? 2000 + p[2] : p[2];
      var nasc = new Date(ano, p[1] - 1, p[0]);
      if (isNaN(nasc) || nasc > hoje) return;
      var idade = hoje.getFullYear() - ano - ((hoje.getMonth() < p[1] - 1 || (hoje.getMonth() === p[1] - 1 && hoje.getDate() < p[0])) ? 1 : 0);
      var faixa = faixaEtaria(idade);
      if (faixa) { novasFaixas[faixa]++; ok++; }
    });
    if (ok > 99) { toastCalc(ok + ' vidas: acima de 99 não cota neste cotador — confirmar no NotreOne. Nada foi aplicado.', 'warning'); return; }
    cot.faixas = novasFaixas; cot.selecionadas = []; invalidarSimulacao();
    cotRenderFaixas();
    toastCalc(ok + ' data(s) convertidas em faixas.', 'success');
  };
  global.crmCotFiltro = function (campo, valor) {
    cot[campo] = valor; invalidarSimulacao(); podarSelecionadas(); cotRenderProdutos();
  };
  global.crmCotMarcar = function (chave, marcada) {
    var combo = cotCombinacoes().find(function (c) { return c.chave === chave; });
    cot.selecionadas = cot.selecionadas.filter(function (x) { return x.chave !== chave; });
    if (marcada && combo) cot.selecionadas.push({ chave: combo.chave, plano: combo.plano, acomodacao: combo.acomodacao, copart: combo.copart });
    invalidarSimulacao();
    cotRenderProdutos();
  };
  global.crmCotLimparSelecao = function () { cot.selecionadas = []; invalidarSimulacao(); cotRenderProdutos(); };
  global.crmCotSelecaoRapida = function () {
    var combos = cotCombinacoes();
    // Menor preco de cada plano, ate 4 combinacoes.
    var porPlano = {};
    combos.forEach(function (c) { if (!porPlano[c.plano] || c.valor < porPlano[c.plano].valor) porPlano[c.plano] = c; });
    cot.selecionadas = Object.values(porPlano).sort(function (a, b) { return a.valor - b.valor; }).slice(0, 4)
      .map(function (c) { return { chave: c.chave, plano: c.plano, acomodacao: c.acomodacao, copart: c.copart }; });
    invalidarSimulacao();
    cotRenderProdutos();
  };
  global.crmCotCalcular = function () {
    carregarPrecos().then(function () {
      if (!cotVidas()) { global.crmCotIr(2); return; }
      if (!cot.selecionadas.length) global.crmCotSelecaoRapida();
      var combos = cotCombinacoes();
      cot.resultados = cot.selecionadas.map(function (sel) {
        return combos.find(function (c) { return c.chave === sel.chave; });
      }).filter(Boolean);
      if (!cot.resultados.length) { toastCalc('Marque pelo menos um produto.', 'warning'); return; }
      var ordenados = cot.resultados.slice().sort(function (a, b) { return a.valor - b.valor; });
      ultimaSimulacao = ordenados[0].simulacao;
      ultimoCliente = dadosCliente();
      ultimaReferencia = precosCache.referenceDate || '';
      ultimaComparacao = ordenados[1] && ordenados[1].plano !== ordenados[0].plano
        ? { simulacao: ordenados[1].simulacao, rotulo: rotuloPlano(ordenados[1].plano) } : null;
      cotSyncLegado();
      cot.etapa = 4;
      cotRenderResultado();
      cotRenderEtapa();
    }).catch(function (e) { toastCalc(e.message, 'danger'); });
  };
  global.crmCotImagem = function () {
    if (!cot.resultados.length) { toastCalc('Calcule primeiro.', 'warning'); return; }
    // QR da proposta na imagem: gera o link (se houver nome) e desenha o QR
    // localmente (vendor/qrcode.js, MIT) — link nao vai para terceiros.
    var gerar = dadosCliente().nome && ultimaSimulacao
      ? criarLinkProposta().catch(function () { return null; }) : Promise.resolve(null);
    gerar.then(function (linkDados) {
    var ordenados = cot.resultados.slice().sort(function (a, b) { return a.valor - b.valor; });
    var canvas = document.createElement('canvas'); canvas.width = 1080; canvas.height = 860;
    var ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, 1080, 860);
    ctx.fillStyle = '#0f3355'; ctx.font = 'bold 44px sans-serif';
    ctx.fillText('Cotação ' + (cot.operadora === 'notredame' ? 'NotreDame' : 'Hapvida'), 60, 90);
    ctx.fillStyle = '#22384d'; ctx.font = '32px sans-serif';
    var cliImg = dadosCliente();
    var linhaCliente = [cliImg.nome, cliImg.empresa, cliImg.cnpj ? 'CNPJ ' + cliImg.cnpj : '', cliImg.telefone].filter(Boolean).join(' · ');
    ctx.fillText(cotCidadeTxt() + (cliImg.cidade ? ' · ' + cliImg.cidade : '') + ' · ' + cotVidas() + ' vidas', 60, 150);
    if (linhaCliente) { ctx.font = '28px sans-serif'; ctx.fillStyle = '#54687c'; ctx.fillText(linhaCliente.slice(0, 62), 60, 195); ctx.fillStyle = '#22384d'; }
    ordenados.slice(0, 4).forEach(function (r, i) {
      ctx.font = 'bold 36px sans-serif'; ctx.fillStyle = '#0f3355'; ctx.fillText(rotuloPlano(r.plano), 60, 240 + i * 100);
      ctx.font = '30px sans-serif'; ctx.fillStyle = '#54687c';
      ctx.fillText(rotuloAcomodacao(r.acomodacao) + ' · copart. ' + r.copart, 60, 282 + i * 100);
      ctx.fillStyle = '#b84a10'; ctx.font = 'bold 40px sans-serif';
      ctx.fillText(moeda(r.valor) + '/mês', 660, 258 + i * 100); ctx.fillStyle = '#22384d';
    });
    var rodapeY = 660;
    if (linkDados && linkDados.link && typeof global.qrcode === 'function') {
      try {
        var qr = global.qrcode(0, 'M'); qr.addData(linkDados.link); qr.make();
        var n = qr.getModuleCount(), cell = Math.floor(170 / n), tam = cell * n, x0 = 60, y0 = rodapeY;
        ctx.fillStyle = '#ffffff'; ctx.fillRect(x0 - 10, y0 - 10, tam + 20, tam + 20);
        ctx.fillStyle = '#000000';
        for (var r2 = 0; r2 < n; r2++) for (var c2 = 0; c2 < n; c2++) if (qr.isDark(r2, c2)) ctx.fillRect(x0 + c2 * cell, y0 + r2 * cell, cell, cell);
        ctx.fillStyle = '#0f3355'; ctx.font = 'bold 30px sans-serif';
        ctx.fillText('Aponte a câmera para ver a proposta completa', x0 + tam + 40, y0 + 60);
        ctx.font = '24px sans-serif'; ctx.fillStyle = '#54687c';
        ctx.fillText('Valores, rede, carências e aceite no link.', x0 + tam + 40, y0 + 105);
      } catch (e) { /* sem QR: imagem sai so com valores */ }
    } else {
      ctx.font = '26px sans-serif'; ctx.fillStyle = '#54687c';
      ctx.fillText('Informe o nome do cliente para incluir o QR da proposta na imagem.', 60, rodapeY + 40);
    }
    var a = document.createElement('a');
    var slugImg = String(cliImg.nome || cliImg.empresa || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    a.download = 'cotacao-' + cot.operadora + (slugImg ? '-' + slugImg : '') + '.png';
    a.href = canvas.toDataURL('image/png');
    a.click();
    });
  };
  global.crmCotCopiarObjecao = function (i) {
    if (!ultimaSimulacao) return;
    var o = textosObjecoes(ultimaSimulacao, dadosCliente(), rotuloPlano(ultimaSimulacao.plano))[i];
    if (o && navigator.clipboard) navigator.clipboard.writeText(o[1]).then(function () { toastCalc('Texto de objeção copiado.', 'success'); });
  };
  function menorDaOperadora(operadora, acom, cop) {
    var reg = document.getElementById('calcRegiao').value;
    var planos = planosDisponiveis(precosCache.prices, cot.modalidade, reg, operadora);
    var melhor = null;
    Object.keys(planos).forEach(function (plano) {
      Object.keys(planos[plano]).forEach(function (a) {
        if (acom && a !== acom) return;
        var sim = simular(precosCache.prices, { modalidade: cot.modalidade, regiao: reg, plano: plano, acomodacao: a, idades: cotIdades(), idadesExatas: false, campanha: precosCache.campanha });
        if (sim.erro || !copartOfertada(sim, cop)) return;
        var tt = totaisComOdonto(sim, cot.odonto);
        var valor = cop === 'total' ? tt.mensalTotal : tt.mensalParcial;
        if (valor > 0 && (!melhor || valor < melhor.valor)) melhor = { plano: plano, acomodacao: a, copart: cop, valor: valor,
          primeira: cop === 'total' ? tt.primeiraTotal : tt.primeiraParcial, simulacao: sim };
      });
    });
    return melhor;
  }
  global.crmCotCompararOperadoras = function () {
    var el = document.getElementById('cotCompararOperadoras'); if (!el || !precosCache) return;
    if (!operadoraDisponivelNaPraca(document.getElementById('calcRegiao').value, 'notredame')) { el.innerHTML = ''; return; }
    if (cot.modalidade !== 'pj') {
      el.innerHTML = '<p class="cot-alerta">⚠️ Hapvida x NotreDame: nesta tabela a NotreDame cota Demais empresas a partir de 2 vidas ' +
        '(em SP, 1 vida Super Simples só coparticipação total na faixa verificada). Para PF ou MEI, cote Hapvida ou confirme NotreDame no NotreOne — sem preço presumido.</p>';
      return;
    }
    var ref = cot.resultados[0] || {};
    var hap = menorDaOperadora('hapvida', ref.acomodacao, ref.copart || 'parcial');
    // NotreDame 1 vida e somente coparticipacao total.
    var nd = menorDaOperadora('notredame', ref.acomodacao, cotVidas() < 2 ? 'total' : (ref.copart || 'parcial'));
    function cel(x) {
      return x ? '<strong>' + esc(rotuloPlano(x.plano)) + '</strong><br>' + rotuloAcomodacao(x.acomodacao) + ' · copart. ' + x.copart +
        '<br><strong>' + moeda(x.valor) + '/mês</strong>' +
        (x.simulacao.desconto75 ? '<br>1ª mensalidade: ' + moeda(x.primeira) + ' (75% OFF só no médico)' : '') : 'Sem preço nesta combinação.';
    }
    el.innerHTML = '<details class="cot-detalhes" open><summary><strong>Hapvida x NotreDame — menor preço de cada operadora (mesmas vidas)</strong></summary>' +
      '<div class="cot-detalhe-corpo"><div class="cot-tabela-wrap"><table class="cot-tabela"><thead><tr><th>Hapvida</th><th>NotreDame</th></tr></thead>' +
      '<tbody><tr><td>' + cel(hap) + '</td><td>' + cel(nd) + '</td></tr></tbody></table></div>' +
      '<p>75% OFF é só Hapvida empresarial nesta praça; na NotreDame não é presumido. Rede NotreDame confirmada na contratação.</p>' +
      (hap && nd ? '<button class="cot-btn-secundario" type="button" onclick="crmCotUsarComparativoOperadora()">Usar a outra operadora como comparativo na proposta</button>' : '') +
      '</div></details>';
    cot._comparativoOperadoras = { hapvida: hap, notredame: nd };
  };
  global.crmCotUsarComparativoOperadora = function () {
    var c = cot._comparativoOperadoras; if (!c || !ultimaSimulacao) return;
    var outra = ultimaSimulacao.operadora === 'notredame' ? c.hapvida : c.notredame;
    if (!outra) return;
    ultimaComparacao = { simulacao: outra.simulacao, rotulo: rotuloPlano(outra.plano) };
    limparCacheLink();
    toastCalc('Comparativo ' + rotuloPlano(outra.plano) + ' incluído na proposta.', 'success');
  };
  // ---- Salvar / reabrir / duplicar (neste aparelho, sem gastar Firestore) ----
  var COT_SALVAS_KEY = 'crmCotacoesSalvasV1';
  function cotSalvas() { try { return JSON.parse(localStorage.getItem(COT_SALVAS_KEY) || '[]'); } catch (e) { return []; } }
  function cotSnapshot() {
    return { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 7), salvoEm: new Date().toISOString(),
      tipo: cot.tipo, modalidade: cot.modalidade, operadora: cot.operadora,
      regiao: document.getElementById('calcRegiao').value, faixas: Object.assign({}, cot.faixas),
      acom: cot.acom, cop: cot.cop, selecionadas: cot.selecionadas.slice(), cliente: dadosCliente(),
      validadeDias: validadeDiasUI(), extras: extrasUI(),
      resultados: cot.resultados.map(function (r) { return { plano: rotuloPlano(r.plano), acomodacao: r.acomodacao, copart: r.copart, valor: r.valor }; }) };
  }
  function cotRenderSalvas() {
    var el = document.getElementById('cotSalvas'); if (!el) return;
    var lista = cotSalvas();
    if (!lista.length) { el.innerHTML = '<p class="cot-ajuda">Nenhuma cotação salva ainda. No Resultado, toque em “Salvar cotação”.</p>'; return; }
    var porCliente = {};
    lista.forEach(function (c) { var k = (c.cliente && (c.cliente.nome || c.cliente.telefone)) || 'Sem cliente'; (porCliente[k] = porCliente[k] || []).push(c); });
    el.innerHTML = Object.keys(porCliente).map(function (nome) {
      return '<p class="cot-ajuda"><strong>Histórico de ' + esc(nome) + '</strong> (' + porCliente[nome].length + ')</p>' +
        porCliente[nome].map(function (c) {
          var menor = c.resultados && c.resultados.length ? Math.min.apply(null, c.resultados.map(function (r) { return r.valor; })) : null;
          return '<div class="cot-salva"><span>' + dataHoraBR(c.salvoEm) + ' · ' + (c.operadora === 'notredame' ? 'NotreDame' : 'Hapvida') +
            ' · ' + esc(rotuloPraca(c.regiao)) + (menor != null ? ' · menor ' + moeda(menor) + '/mês' : '') + '</span>' +
            '<span class="cot-salva-acoes"><button class="cot-btn-secundario" type="button" onclick="crmCotReabrir(\'' + c.id + '\')">Reabrir</button>' +
            '<button class="cot-btn-secundario" type="button" onclick="crmCotDuplicarSalva(\'' + c.id + '\')">Duplicar</button>' +
            '<button class="cot-btn-secundario" type="button" onclick="crmCotApagarSalva(\'' + c.id + '\')">Apagar</button></span></div>';
        }).join('');
    }).join('');
  }
  global.crmCotSalvarCotacao = function () {
    if (!cotVidas()) { toastCalc('Informe as vidas antes de salvar.', 'warning'); return; }
    var lista = cotSalvas(); lista.unshift(cotSnapshot());
    try { localStorage.setItem(COT_SALVAS_KEY, JSON.stringify(lista.slice(0, 100))); } catch (e) { toastCalc('Não consegui salvar neste aparelho.', 'danger'); return; }
    cotRenderSalvas(); toastCalc('Cotação salva. Reabra em Dados > Cotações salvas.', 'success');
  };
  function cotAplicarSnapshot(c, duplicar) {
    cot.tipo = c.tipo || 'empresa'; cot.modalidade = c.modalidade || 'pj'; cot.operadora = c.operadora || 'hapvida';
    cot.acom = c.acom || 'ambas'; cot.cop = c.cop || 'ambas';
    FAIXAS.forEach(function (f) { cot.faixas[f] = (c.faixas && c.faixas[f]) || 0; });
    cot.selecionadas = (c.selecionadas || []).slice(); invalidarSimulacao();
    document.getElementById('calcRegiao').value = c.regiao || 'sp';
    preencherCliente(duplicar ? Object.assign({}, c.cliente, { nome: (c.cliente && c.cliente.nome ? c.cliente.nome + ' (cópia)' : '') }) : c.cliente);
    var vd = document.getElementById('calcValidadeDias'); if (vd && c.validadeDias) vd.value = c.validadeDias;
    if (c.extras) {
      cot.odonto = c.extras.odonto !== false; cotRenderOdonto();
      var vig = document.getElementById('calcVigenciaInicio'); if (vig) vig.value = c.extras.vigenciaInicio || '';
      var dia = document.getElementById('calcDiaVencimento'); if (dia) dia.value = c.extras.diaVencimento || '';
    }
    cot.etapa = 1; cotRenderDados(); cotRenderFaixas(); cotRenderEtapa(); podarSelecionadas(); cotSyncLegado();
    toastCalc(duplicar ? 'Cotação duplicada — ajuste idade/praça e recalcule.' : 'Cotação reaberta — confira e recalcule para gerar proposta.', 'success');
  }
  global.crmCotReabrir = function (id) { var c = cotSalvas().find(function (x) { return x.id === id; }); if (c) cotAplicarSnapshot(c, false); };
  global.crmCotDuplicarSalva = function (id) { var c = cotSalvas().find(function (x) { return x.id === id; }); if (c) cotAplicarSnapshot(c, true); };
  global.crmCotDuplicar = function () { cotAplicarSnapshot(cotSnapshot(), true); };
  global.crmCotApagarSalva = function (id) {
    localStorage.setItem(COT_SALVAS_KEY, JSON.stringify(cotSalvas().filter(function (x) { return x.id !== id; })));
    cotRenderSalvas(); toastCalc('Cotação salva apagada.', 'success');
  };
  global.crmCotSalvarHistorico = function () {
    var sel = document.getElementById('cotSalvarFicha');
    if (!ultimaSimulacao || !sel || !sel.value) { toastCalc('Escolha a ficha do cliente para o histórico.', 'warning'); return; }
    var cliente = (global.clients || []).find(function (c) { return c.id === sel.value; });
    var registro = { data: new Date().toISOString(), cliente: dadosCliente(), snapshot: cotSnapshot(),
      texto: textoProposta(ultimaSimulacao, dadosCliente(), rotuloPlano(ultimaSimulacao.plano), ultimaReferencia,
        Object.assign({ rede: redeCache, comparacao: ultimaComparacao, validadeDias: validadeDiasUI() }, extrasUI())),
      mensalTotal: ultimaSimulacao.mensalTotal, mensalParcial: ultimaSimulacao.mensalParcial };
    var historico = ((cliente && cliente.cotacoesHistorico) || []).concat([registro]);
    var simulacoes = ((cliente && cliente.simulacoes) || []).concat([registro]);
    global.db.collection('clients').doc(sel.value).update({ cotacoesHistorico: historico, simulacoes: simulacoes }).then(function () {
      if (cliente) { cliente.cotacoesHistorico = historico; cliente.simulacoes = simulacoes; }
      toastCalc('Cotação salva no histórico da ficha.', 'success');
    }).catch(function (e) { toastCalc('Erro ao salvar histórico: ' + e.message, 'danger'); });
  };
  global.crmCotBuscarHospital = function () {
    var termo = (document.getElementById('cotBuscaHospital') || {}).value || '';
    var el = document.getElementById('cotHospitalResultado'); if (!el) return;
    if (!termo.trim()) { el.innerHTML = '<p class="cot-ajuda">Digite o nome do hospital, clínica ou cidade.</p>'; return; }
    el.innerHTML = '<p class="cot-ajuda">Buscando na base de rede…</p>';
    carregarRede().then(function (rede) {
      var achados = buscarHospital(rede, termo);
      el.innerHTML = achados.length ? achados.map(function (u) {
        return '<div class="cot-salva"><span><strong>' + esc(u.nome) + '</strong> · ' + esc(u.cidade) +
          (u.endereco ? '<br><small>' + esc(u.endereco) + '</small>' : '') +
          '<br><small>Planos que atendem: ' + (u.planos.length ? u.planos.map(esc).join(', ') : 'confirmar na contratação') + '</small></span></div>';
      }).join('') : '<p class="cot-alerta">⚠️ Nenhuma unidade com “' + esc(termo) + '” na base de rede Hapvida do cotador. ' +
        'Não significa que não atende — confirmar no NotreOne antes de responder ao cliente.</p>';
    });
  };
  function cotInit() {
    if (!document.getElementById('cotFaixas')) return;
    cotRenderDados(); cotRenderFaixas(); cotRenderEtapa();
    carregarPrecos().then(function (t) {
      document.getElementById('calcFonte').textContent = 'Tabela ref. ' + t.referenceDate;
      var vb = document.getElementById('cotValidadeTabela');
      if (vb) { var av = avisoValidadeTabela(t.referenceDate, t.campanhaFim); vb.textContent = '⏳ ' + av.texto; vb.classList.toggle('expirada', av.expirada); }
      cotRenderSalvas();
      cotResumo();
    }).catch(function () {});
  }


  // ---------- Link publico da proposta + controle de acesso ----------
  var propostaLinkCache = { assinatura: '', dados: null, promessa: null, expiraEm: null };
  var propostasListaCache = { em: 0, dados: null };
  var PROP_ULTIMA_LISTA_KEY='crmPropostasUltimaLista';
  function salvarUltimaListaPropostas(d){try{if(typeof localStorage!=='undefined'&&d&&Array.isArray(d.propostas)){var copia={};Object.keys(d).forEach(function(k){copia[k]=d[k];});copia.propostas=d.propostas.slice(0,100);copia.total=copia.propostas.length;localStorage.setItem(PROP_ULTIMA_LISTA_KEY,JSON.stringify({em:Date.now(),versao:3,uid:(global.currentUser&&global.currentUser.uid)||'',dados:copia}));}}catch(e){}}
  function lerUltimaListaPropostas(){try{if(typeof localStorage==='undefined')return null;var bruto=localStorage.getItem(PROP_ULTIMA_LISTA_KEY);if(!bruto)return null;var salvo=JSON.parse(bruto);var uidAtual=(global.currentUser&&global.currentUser.uid)||'';return salvo&&salvo.uid&&salvo.uid===uidAtual&&salvo.dados&&Array.isArray(salvo.dados.propostas)?salvo:null;}catch(e){return null;}}
  // Fila local de exclusoes: apagar com a cota de leitura estourada
  // remove da lista/indice do aparelho na hora e a exclusao definitiva
  // e tentada de novo sozinha nas proximas buscas, sem toast de erro.
  var PROP_APAGAR_FILA_KEY='crmPropostasApagarFila';
  function lerFilaApagar(){try{if(typeof localStorage==='undefined')return [];var fila=JSON.parse(localStorage.getItem(PROP_APAGAR_FILA_KEY)||'[]');return Array.isArray(fila)?fila.filter(function(id){return typeof id==='string'&&id;}):[];}catch(e){return [];}}
  function salvarFilaApagar(fila){try{if(typeof localStorage!=='undefined')localStorage.setItem(PROP_APAGAR_FILA_KEY,JSON.stringify(fila.slice(0,100)));}catch(e){}}
  function enfileirarApagar(ids){var fila=lerFilaApagar();(ids||[]).forEach(function(id){if(id&&!fila.includes(id))fila.push(id);});salvarFilaApagar(fila);return fila;}
  function semFilaApagar(lista){var fila=lerFilaApagar();if(!fila.length)return lista||[];return (lista||[]).filter(function(p){return p&&!fila.includes(p.id);});}
  function erroCotaPropostas(e){return !!e&&(e.diag==='firestore_quota'||/limite diário|quota|429/i.test(e.message||''));}
  // Lista parcial do servidor (migracao/cota) nao sobrescreve as antigas
  // guardadas no aparelho: une por id, servidor vence nos repetidos.
  function unirListasPropostas(nova,antiga){if(!nova||!Array.isArray(nova.propostas)||!antiga||!Array.isArray(antiga.propostas))return nova;var ids={};nova.propostas.forEach(function(p){ids[p.id]=true;});var extras=antiga.propostas.filter(function(p){return p&&p.id&&!ids[p.id];});if(!extras.length)return nova;var unida=nova.propostas.concat(extras).sort(function(a,b){return String(b.criadoEm||'').localeCompare(String(a.criadoEm||''));});var out={};Object.keys(nova).forEach(function(k){out[k]=nova[k];});out.propostas=unida;out.total=unida.length;out.parcial=true;return out;}
  // Proposta recem-criada entra no cache local na hora: mesmo com a
  // cota de leitura estourada, ela aparece na aba neste aparelho.
  function registrarPropostaLocal(proposta){
    if(!proposta||!proposta.id)return;
    var ultima=lerUltimaListaPropostas();
    var base=ultima&&ultima.dados?ultima.dados:{propostas:[]};
    var dados=unirListasPropostas({propostas:[proposta],total:1,parcial:!!base.parcial},base);
    dados.parcial=!!base.parcial;
    propostasListaCache={em:Date.now(),dados:dados};
    salvarUltimaListaPropostas(dados);
    var i=propEstado.lista.findIndex(function(x){return x.id===proposta.id;});
    if(i>=0)propEstado.lista[i]=proposta;else if(propEstado.lista.length)propEstado.lista.unshift(proposta);
  }
  function toastCalc(msg, tipo) { if (global.showToast) global.showToast(msg, tipo || 'info'); }
  function assinaturaPropostaDados(d) {
    d = d || {};
    return JSON.stringify([d.simulacao || null, d.comparacao || null, d.validadeDias || null,
      d.cliente || null, d.referencia || '', d.extras || null, d.cotacao || null]);
  }
  function cacheLinkValido(cache, assinatura, agoraMs) {
    if (!cache || cache.assinatura !== assinatura || !cache.dados) return false;
    var expira = cache.expiraEm || (cache.dados.proposta && cache.dados.proposta.expiraEm) || cache.dados.expiraEm;
    if (cache.dados.proposta && cache.dados.proposta.expirada) return false;
    if (expira && new Date(expira).getTime() <= (agoraMs || Date.now())) return false;
    return true;
  }
  function cotacaoAssinatura() {
    return { tipo: cot.tipo, modalidade: cot.modalidade, operadora: cot.operadora,
      regiao: document.getElementById('calcRegiao').value, faixas: Object.assign({}, cot.faixas),
      acom: cot.acom, cop: cot.cop, selecionadas: cot.selecionadas.slice(), odonto: !!cot.odonto };
  }
  function assinaturaProposta(cliente, extras, validade) {
    return assinaturaPropostaDados({ simulacao: ultimaSimulacao, comparacao: ultimaComparacao,
      validadeDias: validade != null ? validade : validadeDiasUI(), cliente: cliente,
      referencia: ultimaReferencia, extras: extras || extrasUI(), cotacao: cotacaoAssinatura() });
  }
  function criarLinkProposta() {
    if (!ultimaSimulacao) { toastCalc('Simule primeiro para gerar o link.', 'warning'); return Promise.reject(new Error('sem simulacao')); }
    ultimoCliente = dadosCliente();
    if (!ultimoCliente.nome) { toastCalc('Informe o nome do cliente para gerar o link.', 'warning'); return Promise.reject(new Error('sem nome')); }
    // Captura tudo que entra na proposta: mudanca durante o fetch nao
    // mistura simulacao/cliente/extras novos com a assinatura antiga.
    var simCap = ultimaSimulacao, cliCap = Object.assign({}, ultimoCliente),
      compCap = ultimaComparacao, refCap = ultimaReferencia,
      validadeCap = validadeDiasUI(), extrasCap = extrasUI(), snapshotCap = cotSnapshot();
    var assinatura = assinaturaProposta(cliCap, extrasCap, validadeCap);
    if (cacheLinkValido(propostaLinkCache, assinatura)) return Promise.resolve(propostaLinkCache.dados);
    if (propostaLinkCache.assinatura === assinatura && propostaLinkCache.promessa) return propostaLinkCache.promessa;
    if (propostaLinkCache.dados && !cacheLinkValido(propostaLinkCache, propostaLinkCache.assinatura)) limparCacheLink();
    var cacheAtual = { assinatura: assinatura, dados: null, promessa: null, expiraEm: null };
    propostaLinkCache = cacheAtual;
    cacheAtual.promessa = extrasProposta(extrasCap, compCap, validadeCap).then(function (extras) {
      var folha = htmlProposta(simCap, cliCap, rotuloPlano(simCap.plano),
        refCap, new Date().toLocaleDateString('pt-BR'), extras)
        .replace(/<div class="calc-acoes prop-acoes">[\s\S]*$/, '');
      var user = global.currentUser;
      if (!user || !user.getIdToken) throw new Error('Sessão expirada. Entre novamente.');
      return user.getIdToken().then(function (token) {
        return fetch('/api/propostas', {
          method: 'POST',
          headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            cliente: cliCap, simulacao: simCap,
            planoRotulo: rotuloPlano(simCap.plano),
            referencia: refCap, html: folha, validadeDias: validadeCap, comparativo: compCap, cotacao: snapshotCap
          })
        });
      }).then(function (r) {
        return r.json().then(function (d) {
          if (!r.ok || !d.link) throw new Error(d.message || 'Não consegui gerar o link da proposta.');
          // So grava no cache se ele ainda e o vigente (sem race).
          if (propostaLinkCache === cacheAtual) {
            cacheAtual.dados = d;
            cacheAtual.expiraEm = (d.proposta && d.proposta.expiraEm) || d.expiraEm || null;
          }
          registrarPropostaLocal(d.proposta);
          return d;
        });
      });
    }).catch(function (e) {
      if (propostaLinkCache === cacheAtual) cacheAtual.promessa = null;
      throw e;
    });
    return cacheAtual.promessa;
  }
  global.crmCalcEnviarLink = function () {
    criarLinkProposta().then(function (d) {
      if (!dadosCliente().telefone) toastCalc('Link criado. Preencha o telefone para abrir direto no cliente; por ora abre o WhatsApp para escolher o contato.', 'warning');
      global.open(d.whatsapp, '_blank', 'noopener');
      toastCalc('Proposta salva. Acompanhe o acesso em Vendas > Propostas.', 'success');
    }).catch(function (e) { if (e.message !== 'sem simulacao' && e.message !== 'sem nome') toastCalc(e.message, 'danger'); });
  };
  global.crmCalcCopiarLink = function () {
    criarLinkProposta().then(function (d) {
      var copiar = navigator.clipboard ? navigator.clipboard.writeText(d.link) : Promise.reject(new Error('clipboard'));
      return copiar.then(function () { toastCalc('Link da proposta copiado.', 'success'); })
        .catch(function () { global.prompt('Copie o link da proposta:', d.link); });
    }).catch(function (e) { if (e.message !== 'sem simulacao' && e.message !== 'sem nome') toastCalc(e.message, 'danger'); });
  };
  function dataHoraBR(iso) {
    if (!iso) return '—';
    var d = new Date(iso);
    return isNaN(d) ? '—' : d.toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  }
  var propEstado = { lista: [], modo: 'lista', selecionadas: {}, filtros: null, atualizadoEm: null, carregando: false };
  var PROP_AUTO_REFRESH_MS = 5 * 60 * 1000; // alinhado ao cache/indice do servidor: nao queima cota
  var propAutoTimer = null;
  function deveAutoAtualizarPropostas(e){return !!(e&&e.visivel&&e.abaAtiva&&!e.modalAberto&&!e.editando&&!e.carregando);}
  function horaProp(d){return d.toLocaleTimeString('pt-BR',{hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false});}
  var PROP_STATUS = [['enviada','Enviada'],['acessou','Acessou'],['negociando','Negociando'],['aceitou','Aceitou'],['fechada','Fechada'],['perdida','Perdida']];
  function propStatusRotulo(s){var f=PROP_STATUS.filter(function(x){return x[0]===s;})[0];return f?f[1]:s;}
  function propTipo(p){var m=String(p.modalidade||'').toLowerCase();if(m==='pf')return'PF';if(tabelaEmpresarialUnica(p.regiao))return'Empresarial';return m==='mei'?'MEI':'Demais empresas';}
  function propPraca(p){return rotuloPraca(p.regiao)+(p.clienteCidade?' · '+p.clienteCidade:'');}
  function propValor(p){return Math.max(Number(p.mensalTotal)||0,Number(p.mensalParcial)||0);}
  function filtrosPadrao(){return{busca:'',codigo:'',status:'',modalidade:'',praca:'',corretora:'',tipo:'',vmin:'',vmax:'',inicio:'',fim:'',mes:'',fonte:'',semAcessoDias:'',desconto:'',etiqueta:''};}
  function lerFiltrosUI(){
    var f=filtrosPadrao();
    Object.keys(f).forEach(function(k){var el=document.getElementById('propF_'+k);if(el)f[k]=el.value;});
    propEstado.filtros=f;return f;
  }
  function aplicarFiltros(lista,f){
    var agora=Date.now();
    return lista.filter(function(p){
      var busca=(f.busca||'').toLowerCase();
      if(busca&&!(p.clienteNome+' '+p.clienteTelefone+' '+p.codigo+' '+p.plano).toLowerCase().includes(busca))return false;
      if(f.codigo&&!String(p.codigo).toLowerCase().includes(f.codigo.toLowerCase()))return false;
      if(f.status==='acessou'&&!p.acessou)return false;
      if(f.status==='nao-acessou'&&p.acessou)return false;
      if(f.status==='expirada'&&!p.expirada)return false;
      if((f.status==='quente'||f.status==='frio')&&!(p.etiquetas||[]).includes(f.status))return false;
      if(f.status&&!['acessou','nao-acessou','expirada','quente','frio'].includes(f.status)&&p.statusComercial!==f.status)return false;
      if(f.modalidade&&String(p.modalidade).toLowerCase()!==f.modalidade)return false;
      if(f.praca&&String(p.regiao).toLowerCase()!==f.praca)return false;
      if(f.corretora&&p.corretora!==f.corretora)return false;
      if(f.tipo&&propTipo(p)!==f.tipo)return false;
      if(f.vmin!==''&&propValor(p)<Number(f.vmin))return false;
      if(f.vmax!==''&&propValor(p)>Number(f.vmax))return false;
      var criado=p.criadoEm?new Date(p.criadoEm):null;
      if(f.inicio&&(!criado||criado<new Date(f.inicio+'T00:00:00')))return false;
      if(f.fim&&(!criado||criado>new Date(f.fim+'T23:59:59')))return false;
      if(f.mes&&(!p.criadoEm||p.criadoEm.slice(0,7)!==f.mes))return false;
      if(f.fonte&&p.fonte!==f.fonte)return false;
      if(f.semAcessoDias!==''){
        var ref=p.ultimoAcessoEm||p.criadoEm;
        if(!ref||(agora-new Date(ref).getTime())/86400000<Number(f.semAcessoDias))return false;
      }
      if(f.desconto==='sim'&&!p.desconto75)return false;
      if(f.desconto==='nao'&&p.desconto75)return false;
      if(f.etiqueta&&!(p.etiquetas||[]).includes(f.etiqueta))return false;
      return true;
    });
  }
  function opcoes(valores,atual,rotuloTodos){
    return '<option value="">'+rotuloTodos+'</option>'+valores.map(function(v){
      var val=Array.isArray(v)?v[0]:v, rot=Array.isArray(v)?v[1]:v;
      return '<option value="'+esc(val)+'"'+(String(atual)===String(val)?' selected':'')+'>'+esc(rot)+'</option>';
    }).join('');
  }
  function campoFiltro(rotulo,id,inner){return '<div class="prop-filtro"><label for="propF_'+id+'">'+rotulo+'</label>'+inner+'</div>';}
  function inputF(id,tipo,ph,val){return '<input id="propF_'+id+'" type="'+tipo+'" class="form-control" placeholder="'+esc(ph||'')+'" value="'+esc(val||'')+'" oninput="crmPropFiltrar()" onchange="crmPropFiltrar()">';}
  function selectF(id,opts){return '<select id="propF_'+id+'" class="form-select" onchange="crmPropFiltrar()">'+opts+'</select>';}
  function htmlFiltros(lista,f){
    var etiquetas=[...new Set(lista.flatMap(function(p){return p.etiquetas||[];}))];
    var fontes=[...new Set(lista.map(function(p){return p.fonte||'Calculadora';}))];
    var pracas=[...new Set(lista.map(function(p){return String(p.regiao||'').toLowerCase();}).filter(Boolean))]
      .map(function(k){return [k,rotuloPraca(k)];});
    var avancadoAtivo=['codigo','corretora','tipo','vmin','vmax','inicio','fim','mes','fonte','semAcessoDias','desconto','etiqueta']
      .some(function(k){return f[k];});
    return '<div class="prop-busca-barra">'+
      '<div class="prop-busca-campo"><i class="bi bi-search"></i>'+
      '<input id="propF_busca" type="text" placeholder="🔍 Busca Geral — nome, telefone, código ou plano…" value="'+esc(f.busca||'')+'" oninput="crmPropFiltrar()" onchange="crmPropFiltrar()" aria-label="Busca Geral"></div>'+
      selectF('status',opcoes([['acessou','Acessou'],['nao-acessou','Não acessou'],['expirada','Expirada'],['quente','🔥 Quente'],['frio','❄️ Frio']].concat(PROP_STATUS),f.status,'Status: Todos'))+
      selectF('modalidade',opcoes([['pf','PF'],['mei','MEI'],['pj','Empresarial']],f.modalidade,'Modalidade: Todas'))+
      selectF('praca',opcoes(pracas,f.praca,'Praça: Todas'))+
      '<button class="btn btn-outline-secondary" onclick="crmPropLimparFiltros()">⌫ Limpar</button></div>'+
      '<details class="prop-filtros-avancados"'+(avancadoAtivo?' open':'')+'><summary>Mais filtros</summary><div class="prop-filtros">'+
      campoFiltro('🔑 Código','codigo',inputF('codigo','text','Código',f.codigo))+
      campoFiltro('🏢 Admin./Corretora','corretora',selectF('corretora',opcoes(['Amels'],f.corretora,'Todas')))+
      campoFiltro('👤 Tipo','tipo',selectF('tipo',opcoes(['PF','MEI','Demais empresas','Empresarial'],f.tipo,'Todos')))+
      campoFiltro('🔥 Valor min','vmin',inputF('vmin','number','',f.vmin))+
      campoFiltro('🔥 Valor max','vmax',inputF('vmax','number','',f.vmax))+
      campoFiltro('📅 Data início','inicio',inputF('inicio','date','',f.inicio))+
      campoFiltro('📅 Data fim','fim',inputF('fim','date','',f.fim))+
      campoFiltro('🗓️ Mês/Ano','mes',inputF('mes','month','',f.mes))+
      campoFiltro('📥 Fonte','fonte',selectF('fonte',opcoes(fontes,f.fonte,'Todas')))+
      campoFiltro('⏰ Sem acesso há mais de (dias)','semAcessoDias',inputF('semAcessoDias','number','dias',f.semAcessoDias))+
      campoFiltro('🏷️ Possui Desconto 75%?','desconto',selectF('desconto',opcoes([['sim','Sim'],['nao','Não']],f.desconto,'Todos')))+
      campoFiltro('🏷️ Etiqueta','etiqueta',selectF('etiqueta',opcoes(etiquetas,f.etiqueta,'Todas')))+
      '<div class="prop-filtro prop-filtro-acoes"><button class="btn btn-success" onclick="crmPropSalvarFiltro()">Salvar Filtro</button>'+
      '<select id="propFiltrosSalvos" class="form-select" onchange="crmPropAplicarFiltroSalvo(this.value)"><option value="">Filtros ▾</option>'+
      filtrosSalvos().map(function(x,i){return '<option value="'+i+'">'+esc(x.nome)+'</option>';}).join('')+'</select></div></div></details>';
  }
  function filtrosSalvos(){try{return JSON.parse(localStorage.getItem('crmPropFiltros')||'[]');}catch(e){return[];}}
  global.crmPropSalvarFiltro=function(){
    var nome=global.prompt('Nome do filtro:');if(!nome)return;
    var arr=filtrosSalvos();arr.push({nome:nome,filtros:lerFiltrosUI()});
    localStorage.setItem('crmPropFiltros',JSON.stringify(arr));renderPropTela();toastCalc('Filtro salvo.','success');
  };
  global.crmPropAplicarFiltroSalvo=function(i){
    var x=filtrosSalvos()[Number(i)];if(!x)return;
    propEstado.filtros=Object.assign(filtrosPadrao(),x.filtros);renderPropTela();
  };
  global.crmPropLimparFiltros=function(){propEstado.filtros=filtrosPadrao();renderPropTela();};
  global.crmPropFiltrar=function(){lerFiltrosUI();renderPropResultados();};
  global.crmPropModo=function(m){propEstado.modo=m;renderPropTela();};
  global.crmPropAbaStatus=function(status){
    if(!propEstado.filtros)propEstado.filtros=filtrosPadrao();
    lerFiltrosUI();propEstado.filtros.status=status;renderPropTela();
  };
  function htmlAbasStatus(lista,f){
    var abas=[['','Todas',lista.length],
      ['acessou','Acessaram',lista.filter(function(p){return p.acessou;}).length],
      ['nao-acessou','Não acessaram',lista.filter(function(p){return !p.acessou;}).length],
      ['negociando','Negociando',lista.filter(function(p){return p.statusComercial==='negociando';}).length],
      ['aceitou','Aceitaram',lista.filter(function(p){return p.statusComercial==='aceitou';}).length],
      ['fechada','Fechadas',lista.filter(function(p){return p.statusComercial==='fechada';}).length],
      ['perdida','Perdidas',lista.filter(function(p){return p.statusComercial==='perdida';}).length],
      ['expirada','Expiradas',lista.filter(function(p){return p.expirada;}).length]];
    return '<nav class="prop-abas-status" aria-label="Filtrar por status">'+abas.map(function(a){
      return '<button type="button" class="'+((f.status||'')===a[0]?'ativo':'')+'" onclick="crmPropAbaStatus(\''+a[0]+'\')">'+a[1]+' <span>'+a[2]+'</span></button>';
    }).join('')+'</nav>';
  }
  global.crmPropostasCopiar=function(link){
    if(navigator.clipboard)navigator.clipboard.writeText(link).then(function(){toastCalc('Link copiado.','success');});
    else global.prompt('Copie o link da proposta:',link);
  };
  function apiPropostas(metodo,corpo){
    var user=global.currentUser;
    if(!user||!user.getIdToken)return Promise.reject(new Error('Entre novamente.'));
    return user.getIdToken().then(function(token){
      return fetch('/api/propostas',{method:metodo,headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify(corpo)});
    }).then(function(r){return r.json().then(function(d){if(!r.ok){var erro=new Error(d.message||'Falhou.');erro.diag=d.diag||'';erro.status=r.status;throw erro;}return d;});});
  }
  var processandoFilaApagar=false;
  function processarFilaApagar(){
    var fila=lerFilaApagar();
    if(!fila.length||processandoFilaApagar)return;
    processandoFilaApagar=true;
    apiPropostas('DELETE',{ids:fila}).then(function(){salvarFilaApagar([]);})
      .catch(function(){/* continua na fila; proxima busca tenta de novo */})
      .then(function(){processandoFilaApagar=false;});
  }
  function apagarLocalEnfileirar(ids){
    invalidarCacheLinkSe(ids);
    enfileirarApagar(ids);
    propEstado.lista=propEstado.lista.filter(function(p){return !ids.includes(p.id);});
    ids.forEach(function(id){delete propEstado.selecionadas[id];});
    atualizarLocal([]);renderPropTela();
    toastCalc('Proposta removida. A exclusão definitiva ficou na fila e conclui sozinha quando o limite liberar.','info');
  }
  function atualizarLocal(atualizadas){
    (atualizadas||[]).forEach(function(nova){
      var i=propEstado.lista.findIndex(function(p){return p.id===nova.id;});
      if(i>=0)propEstado.lista[i]=nova;else propEstado.lista.unshift(nova);
    });
    propostasListaCache={em:Date.now(),dados:{propostas:propEstado.lista,total:propEstado.lista.length,
      acessaram:propEstado.lista.filter(function(p){return p.acessou;}).length,
      naoAcessaram:propEstado.lista.filter(function(p){return !p.acessou;}).length}};
    salvarUltimaListaPropostas(propostasListaCache.dados);
  }
  global.crmPropStatus=function(id,status){
    apiPropostas('PATCH',{id:id,patch:{statusComercial:status}}).then(function(d){
      atualizarLocal(d.propostas);renderPropResultados();toastCalc('Status atualizado: '+propStatusRotulo(status),'success');
    }).catch(function(e){toastCalc(e.message,'danger');renderPropResultados();});
  };
  global.crmPropEditar=function(id){
    var p=propEstado.lista.find(function(x){return x.id===id;});if(!p)return;
    var nome=global.prompt('Nome do cliente:',p.clienteNome);if(nome===null)return;
    var tel=global.prompt('Telefone:',p.clienteTelefone||'');if(tel===null)return;
    var cidade=global.prompt('Cidade/UF:',p.clienteCidade||'');if(cidade===null)return;
    var etiquetas=global.prompt('Etiquetas (separadas por vírgula):',(p.etiquetas||[]).join(', '));if(etiquetas===null)return;
    var obs=global.prompt('Observação:',p.observacao||'');if(obs===null)return;
    apiPropostas('PATCH',{id:id,patch:{clienteNome:nome,clienteTelefone:tel,clienteCidade:cidade,etiquetas:etiquetas,observacao:obs}})
      .then(function(d){invalidarCacheLinkSe([id]);atualizarLocal(d.propostas);renderPropTela();toastCalc('Proposta editada.','success');})
      .catch(function(e){toastCalc(e.message,'danger');});
  };
  global.crmPropNovaVersao=function(id){
    var p=propEstado.lista.find(function(x){return x.id===id;});if(!p)return;
    if(!global.confirm('Reabrir a calculadora com os dados de '+p.clienteNome+' para gerar nova versão/link?\n\nA proposta atual fica no histórico. Para substituir, apague a antiga depois.'))return;
    var clienteNV={nome:p.clienteNome,telefone:p.clienteTelefone,cidade:p.clienteCidade,empresa:p.clienteEmpresa,cnpj:p.clienteCnpj};
    var snap=p.cotacao;
    if(snap&&snap.faixas&&Object.keys(snap.faixas).length){
      var selNV=Array.isArray(snap.selecionadas)?snap.selecionadas:[];
      var acomsNV=[...new Set(selNV.map(function(x){return x.acomodacao;}))];
      var copsNV=[...new Set(selNV.map(function(x){return x.copart;}))];
      cotAplicarSnapshot({tipo:snap.tipo||(String(p.modalidade||'').toLowerCase()==='pf'?'pf':'empresa'),
        modalidade:snap.modalidade||String(p.modalidade||'pj').toLowerCase(),
        operadora:snap.operadora||'hapvida',regiao:snap.regiao||String(p.regiao||'sp').toLowerCase(),
        faixas:snap.faixas,selecionadas:selNV,cliente:clienteNV,validadeDias:p.validadeDias,
        acom:snap.acom||(acomsNV.length===1?acomsNV[0]:'ambas'),
        cop:snap.cop||(copsNV.length===1?copsNV[0]:'ambas'),extras:snap.extras||null},false);
      if(!snap.extras){var vigNV=document.getElementById('calcVigenciaInicio');if(vigNV)vigNV.value='';
        var diaNV=document.getElementById('calcDiaVencimento');if(diaNV)diaNV.value='';}
    }else{
      // Sem snapshot: nao reaproveita vidas/plano da cotacao anterior.
      FAIXAS.forEach(function(f){cot.faixas[f]=0;});
      cot.selecionadas=[];cot.acom='ambas';cot.cop='ambas';
      cot.tipo=String(p.modalidade||'').toLowerCase()==='pf'?'pf':'empresa';
      cot.modalidade=String(p.modalidade||'pj').toLowerCase();cot.operadora='hapvida';
      invalidarSimulacao();
      document.getElementById('calcRegiao').value=String(p.regiao||'sp').toLowerCase();
      preencherCliente(clienteNV);
      var vdNV=document.getElementById('calcValidadeDias');if(vdNV&&p.validadeDias)vdNV.value=p.validadeDias;
      cot.etapa=1;cotRenderDados();cotRenderFaixas();cotRenderEtapa();cotSyncLegado();
    }
    if(global.switchTab)global.switchTab('calculadoraTab');
    if(global.renderCalculadora)global.renderCalculadora();
    toastCalc(snap&&snap.faixas?'Nova versão: faixas/plano restaurados — confira odonto/vigência, recalcule e gere o novo link.':'Nova versão sem snapshot salvo: vidas/plano limpos — informe as faixas, simule e gere o novo link.','info');
  };
  global.crmPropRenovar=function(id){
    var p=propEstado.lista.find(function(x){return x.id===id;});
    var dias=global.prompt('Renovar validade por quantos dias?',String((p&&p.validadeDias)||7));
    if(dias===null)return;
    apiPropostas('PATCH',{id:id,action:'renovar',validadeDias:Number(dias)}).then(function(d){
      invalidarCacheLinkSe([id]);atualizarLocal(d.propostas);renderPropTela();toastCalc('Validade renovada.','success');
    }).catch(function(e){toastCalc(e.message,'danger');});
  };
  global.crmPropApagar=function(id){
    var p=propEstado.lista.find(function(x){return x.id===id;});
    if(!global.confirm('Apagar a proposta de '+(p?p.clienteNome:id)+'?\n\nO link do cliente deixa de abrir (404).'))return;
    apiPropostas('DELETE',{id:id}).then(function(){
      invalidarCacheLinkSe([id]);
      propEstado.lista=propEstado.lista.filter(function(x){return x.id!==id;});
      delete propEstado.selecionadas[id];atualizarLocal([]);renderPropTela();toastCalc('Proposta apagada.','success');
    }).catch(function(e){if(erroCotaPropostas(e))apagarLocalEnfileirar([id]);else toastCalc(e.message,'danger');});
  };
  global.crmPropSelecionar=function(id,checked){
    if(checked)propEstado.selecionadas[id]=true;else delete propEstado.selecionadas[id];
    renderPropResultados();
  };
  global.crmPropSelecionarTodas=function(checked){
    aplicarFiltros(propEstado.lista,propEstado.filtros||filtrosPadrao()).forEach(function(p){
      if(checked)propEstado.selecionadas[p.id]=true;else delete propEstado.selecionadas[p.id];
    });renderPropResultados();
  };
  function idsSelecionados(){return Object.keys(propEstado.selecionadas);}
  global.crmPropLoteStatus=function(status){
    var ids=idsSelecionados();if(!ids.length||!status)return;
    apiPropostas('PATCH',{ids:ids,patch:{statusComercial:status}}).then(function(d){
      atualizarLocal(d.propostas);renderPropResultados();toastCalc(ids.length+' proposta(s) atualizada(s).','success');
    }).catch(function(e){toastCalc(e.message,'danger');});
  };
  global.crmPropLoteEtiqueta=function(){
    var ids=idsSelecionados();if(!ids.length)return;
    var et=global.prompt('Etiqueta para aplicar nas selecionadas:');if(!et)return;
    apiPropostas('PATCH',{ids:ids,patch:{etiquetas:[et]}}).then(function(d){
      atualizarLocal(d.propostas);renderPropTela();toastCalc('Etiqueta aplicada.','success');
    }).catch(function(e){toastCalc(e.message,'danger');});
  };
  global.crmPropLoteApagar=function(){
    var ids=idsSelecionados();if(!ids.length)return;
    if(!global.confirm('Apagar '+ids.length+' proposta(s) selecionada(s)? Os links deixam de abrir.'))return;
    apiPropostas('DELETE',{ids:ids}).then(function(){
      invalidarCacheLinkSe(ids);
      propEstado.lista=propEstado.lista.filter(function(p){return !ids.includes(p.id);});
      propEstado.selecionadas={};atualizarLocal([]);renderPropTela();toastCalc('Propostas apagadas.','success');
    }).catch(function(e){if(erroCotaPropostas(e))apagarLocalEnfileirar(ids);else toastCalc(e.message,'danger');});
  };
  global.crmPropArrastar=function(ev,id){ev.dataTransfer.setData('text/plain',id);};
  global.crmPropSoltar=function(ev,status){
    ev.preventDefault();var id=ev.dataTransfer.getData('text/plain');
    if(id)crmPropStatus(id,status);
  };

  global.crmPropLigarCadastro = function (id) {
    var p = propEstado.lista.find(function (x) { return x.id === id; });
    if (!p || !p.aceite) { toastCalc('Esta proposta ainda não tem aceite.', 'warning'); return; }
    if (!global.db || !global.currentUser) { toastCalc('Entre novamente para ligar ao cadastro.', 'warning'); return; }
    var tel = String(p.clienteTelefone || '').replace(/\D/g, '');
    var nomeNorm = normTexto(p.aceite.nome || p.clienteNome);
    var existente = (global.clients || []).find(function (c) {
      var ct = String(c.telefoneTitular || '').replace(/\D/g, '');
      return (tel && ct && (ct === tel || ct.slice(-11) === tel.slice(-11))) || normTexto(c.nomeTitular || c.nome) === nomeNorm;
    });
    var agoraIso = new Date().toISOString();
    var interacao = { tipo: 'Aceite de proposta', data: agoraIso,
      desc: 'Cliente aceitou a proposta ' + p.plano + ' (' + (p.mensalParcial > 0 ? moeda(p.mensalParcial) + '/mês parcial' : moeda(p.mensalTotal) + '/mês total; parcial não ofertada') + ') pelo link. Código ' + p.codigo + '.' };
    var dados = {
      nomeTitular: p.aceite.nome || p.clienteNome, telefoneTitular: p.clienteTelefone || '',
      cnpjTitular: p.clienteCnpj || '', qtdVidas: p.vidas || 1,
      tipoCliente: String(p.modalidade || '').toLowerCase() === 'pf' ? 'PF' : 'PJ',
      produto: p.plano || '', planoEscolhido: p.plano || '', acomodacao: p.acomodacao || '',
      modalidadePlano: p.modalidade || '', praca: rotuloPraca(p.regiao), administradora: 'Amels',
      valorComDesconto: p.mensalParcial || p.mensalTotal || 0, valorComDescontoNum: p.mensalParcial || p.mensalTotal || 0,
      propostaAceitaId: p.id, propostaAceitaEm: p.aceite.aceitoEm || agoraIso,
      anotacoes: 'Aceite pelo link da proposta (' + p.codigo + '). CPF do aceite: ' + (p.aceite.cpfMascarado || 'mascarado') + '.',
      updatedAt: agoraIso
    };
    // Salva pelo servidor escopado (vendedor/supervisor nao gravam
    // direto no Firestore: regras dono-only nao publicadas).
    if (existente) dados.interacoes = ((existente.interacoes) || []).concat([interacao]);
    else {
      dados.data = agoraIso.slice(0, 10); dados.status = 'Aguardando pagamento';
      dados.interacoes = [interacao]; dados.dependentes = []; dados.pagamentos = []; dados.anexos = [];
    }
    var promessa;
    if (global.crmEquipeApi) {
      promessa = global.crmEquipeApi({ action: 'salvar-cliente',
        id: existente ? existente.id : undefined, data: dados }).then(function (r) {
        if (existente) { Object.assign(existente, dados); return existente.id; }
        if (global.clients) global.clients.unshift(Object.assign({ id: r.id }, dados));
        return r.id;
      });
    } else if (existente) {
      promessa = global.db.collection('clients').doc(existente.id).update(dados).then(function () {
        Object.assign(existente, dados); return existente.id;
      });
    } else {
      dados.userId = global.currentUser.uid;
      dados.organizationId = global.crmOrganizationId ? global.crmOrganizationId() : global.currentUser.uid;
      dados.responsavelId = global.currentUser.uid; dados.createdAt = agoraIso;
      promessa = global.db.collection('clients').add(dados).then(function (ref) {
        if (global.clients) global.clients.unshift(Object.assign({ id: ref.id }, dados));
        return ref.id;
      });
    }
    promessa.then(function () {
      toastCalc(existente ? 'Aceite ligado à ficha existente de ' + dados.nomeTitular + '.' :
        'Cadastro criado para ' + dados.nomeTitular + ' a partir do aceite.', 'success');
    }).catch(function (e) { toastCalc('Erro ao ligar ao cadastro: ' + e.message, 'danger'); });
  };
  function tempoLeituraTxt(seg){
    seg=Number(seg)||0; if(!seg)return '0s';
    if(seg<60)return seg+'s';
    var m=Math.floor(seg/60),r=seg%60;
    return m+'min'+(r?' '+r+'s':'');
  }
  function iniciaisProp(nome){
    var partes=String(nome||'?').trim().split(/\s+/).filter(Boolean);
    return ((partes[0]||'?')[0]+(partes.length>1?partes[partes.length-1][0]:'')).toUpperCase();
  }
  function badgeAcesso(p){
    var base=p.acessou
      ? '<span class="prop-olho acessou">👁 Acessou '+p.aberturas+(p.aberturas===1?' vez':' vezes')+'</span><small class="prop-acesso-detalhe">1º: '+dataHoraBR(p.primeiroAcessoEm)+'<br>Último: '+dataHoraBR(p.ultimoAcessoEm)+'<br>⏱️ Leu '+tempoLeituraTxt(p.tempoLeituraSegundos)+(p.paginaMaxima?' · até a página '+p.paginaMaxima:'')+'</small>'
      : '<span class="prop-olho nao-acessou">👁 Não acessou · 0 vezes</span>';
    if(p.expiraEm)base+='<small class="prop-acesso-detalhe">'+(p.expirada?'⛔ Expirada em ':'⏳ Válida até ')+dataHoraBR(p.expiraEm)+'</small>';
    if(p.aceite)base+='<span class="badge bg-primary prop-aceite-badge">Aceitou</span><small class="prop-acesso-detalhe">'+esc(p.aceite.nome)+' · CPF '+esc(p.aceite.cpfMascarado)+'<br>'+dataHoraBR(p.aceite.aceitoEm)+'</small>';
    return base;
  }
  function acoesProp(p){
    return '<div class="prop-lista-acoes">'+
      '<a class="btn btn-sm prop-btn-ver" href="'+esc(p.link)+'" target="_blank" rel="noopener"><i class="bi bi-eye"></i> Ver</a>'+
      '<a class="btn btn-sm calc-btn-whats" href="'+esc(p.whatsapp)+'" target="_blank" rel="noopener"><i class="bi bi-whatsapp"></i> WhatsApp</a>'+
      '<button class="btn btn-sm btn-outline-primary" onclick="crmPropostasCopiar(\''+esc(p.link)+'\')"><i class="bi bi-link-45deg"></i> Copiar</button>'+
      '<button class="btn btn-sm btn-outline-dark" onclick="crmPropEditar(\''+p.id+'\')"><i class="bi bi-pencil"></i> Editar</button>'+
      '<button class="btn btn-sm btn-outline-info" onclick="crmPropNovaVersao(\''+p.id+'\')"><i class="bi bi-files"></i> Nova versão</button>'+
       '<button class="btn btn-sm btn-outline-warning" onclick="crmPropRenovar(\''+p.id+'\')"><i class="bi bi-calendar-plus"></i> Renovar</button>'+
      (p.aceite?'<button class="btn btn-sm btn-success" onclick="crmPropLigarCadastro(\''+p.id+'\')">Ligar aceite ao cadastro</button>':'')+
      '<button class="btn btn-sm btn-outline-danger" onclick="crmPropApagar(\''+p.id+'\')"><i class="bi bi-trash"></i> Apagar</button></div>';
  }
  function htmlTabela(lista){
    if(!lista.length)return '<div class="prop-vazio"><i class="bi bi-inbox"></i><strong>Nenhuma proposta com esses filtros.</strong><span>Limpe os filtros ou gere uma nova proposta na Calculadora.</span></div>';
    return '<div class="prop-lista-topo"><label class="prop-selecionar-todas"><input type="checkbox" onchange="crmPropSelecionarTodas(this.checked)"> Selecionar todas</label><span>'+lista.length+' proposta(s) na lista</span></div>'+
      '<div class="prop-cards">'+lista.map(function(p){
        var etiquetas=(p.etiquetas||[]).map(function(e){var auto=(p.etiquetasAutomaticas||[]).includes(e);var rot=e==='quente'?'🔥 quente':e==='frio'?'❄️ frio':e;return '<span class="badge '+(auto?'bg-danger':'bg-secondary')+'">'+esc(rot)+'</span>';}).join('');
        return '<article class="prop-card'+(propEstado.selecionadas[p.id]?' selecionada':'')+'">'+
          '<div class="prop-card-cliente"><input class="prop-card-check" type="checkbox" '+(propEstado.selecionadas[p.id]?'checked':'')+' onchange="crmPropSelecionar(\''+p.id+'\',this.checked)" aria-label="Selecionar proposta de '+esc(p.clienteNome)+'">'+
            '<span class="prop-avatar prop-avatar-grande">'+esc(iniciaisProp(p.clienteNome))+'</span>'+
            '<div class="prop-card-cliente-txt"><strong>'+esc(p.clienteNome)+'</strong>'+
            '<span>'+(p.clienteCidade?esc(p.clienteCidade):'Cidade não informada')+'</span>'+
            '<span class="prop-card-telefone"><i class="bi bi-telephone"></i> '+esc(p.clienteTelefone||'—')+'</span>'+
            (p.observacao?'<small>'+esc(p.observacao)+'</small>':'')+'</div></div>'+
          '<div class="prop-card-plano"><span class="prop-card-rotulo">Plano</span><strong>'+esc(p.plano)+'</strong>'+
            (p.planoComparado?'<span>× '+esc(p.planoComparado)+'</span>':'')+
            '<span>'+esc(p.acomodacao||'')+' · enviada em '+dataHoraBR(p.criadoEm)+'</span>'+
            '<div class="prop-chips"><span>'+esc(propTipo(p))+'</span><span>'+p.vidas+' vida(s)</span><span>'+esc(propPraca(p))+'</span>'+(p.desconto75?'<span class="prop-chip-laranja">75% OFF 1ª</span>':'')+'</div>'+
            '<small>Código <code>'+esc(p.codigo)+'</code> · '+esc(p.corretora||'Amels')+'</small>'+(etiquetas?'<div class="prop-etiquetas">'+etiquetas+'</div>':'')+'</div>'+
          '<div class="prop-card-status"><span class="prop-card-rotulo">Acesso e status</span>'+badgeAcesso(p)+
            '<label class="prop-status-rotulo">Status comercial<select class="form-select prop-status-select" onchange="crmPropStatus(\''+p.id+'\',this.value)">'+
            PROP_STATUS.map(function(s){return '<option value="'+s[0]+'"'+(p.statusComercial===s[0]?' selected':'')+'>'+s[1]+'</option>';}).join('')+'</select></label></div>'+
          '<div class="prop-card-valores"><span class="prop-card-rotulo">Mensalidade</span>'+
            '<div><small>Coparticipação total</small><strong>'+moedaOuNao(p.mensalTotal)+(p.mensalTotal>0?'<em>/mês</em>':'')+'</strong></div>'+
            '<div><small>Coparticipação parcial</small><strong class="prop-valor-parcial">'+moedaOuNao(p.mensalParcial)+(p.mensalParcial>0?'<em>/mês</em>':'')+'</strong></div></div>'+
          '<div class="prop-card-acoes"><span class="prop-card-rotulo">Ações</span>'+acoesProp(p)+'</div>'+
        '</article>';
      }).join('')+'</div>';
  }
  function htmlPipeline(lista){
    return '<div class="prop-pipeline">'+PROP_STATUS.map(function(s){
      var col=lista.filter(function(p){return p.statusComercial===s[0];});
      return '<section class="prop-coluna" ondragover="event.preventDefault()" ondrop="crmPropSoltar(event,\''+s[0]+'\')">'+
        '<h6>'+s[1]+' <span class="badge bg-primary">'+col.length+'</span></h6>'+
        col.map(function(p){
          return '<article class="prop-cartao" draggable="true" ondragstart="crmPropArrastar(event,\''+p.id+'\')">'+
            '<strong>'+esc(p.clienteNome)+'</strong><br><small>'+esc(p.plano)+' · '+p.vidas+' vida(s) · '+esc(propPraca(p))+'</small>'+
             '<div class="prop-cartao-valor">'+moeda(propValor(p))+'/mês</div>'+badgeAcesso(p)+((p.etiquetas||[]).length?'<div>'+p.etiquetas.map(function(e){return '<span class="badge bg-danger me-1">'+esc(e==='quente'?'🔥 quente':e==='frio'?'❄️ frio':e)+'</span>';}).join('')+'</div>':'')+
            '<div class="mt-2">'+acoesProp(p)+'</div>'+
            '<select class="form-select form-select-sm mt-2" onchange="crmPropStatus(\''+p.id+'\',this.value)">'+
            PROP_STATUS.map(function(x){return '<option value="'+x[0]+'"'+(p.statusComercial===x[0]?' selected':'')+'>Mover: '+x[1]+'</option>';}).join('')+'</select></article>';
        }).join('')+'</section>';
    }).join('')+'</div>';
  }
  function renderPropResultados(){
    var el=document.getElementById('propResultados');if(!el)return;
    var f=propEstado.filtros||filtrosPadrao();
    var lista=aplicarFiltros(propEstado.lista,f);
    var sel=idsSelecionados().length;
    el.innerHTML='<div class="prop-toolbar"><span><strong>'+lista.length+'</strong> de '+propEstado.lista.length+' proposta(s)'+
      (sel?' · <strong>'+sel+'</strong> selecionada(s)':'')+'</span>'+
      '<span class="prop-lote"><button class="btn btn-sm btn-warning" '+(sel?'':'disabled')+' onclick="document.getElementById(\'propLoteMenu\').hidden=!document.getElementById(\'propLoteMenu\').hidden">Ações em Lote</button>'+
      '<span id="propLoteMenu" hidden><select class="form-select form-select-sm d-inline-block w-auto" onchange="crmPropLoteStatus(this.value)"><option value="">Status em lote…</option>'+
      PROP_STATUS.map(function(s){return '<option value="'+s[0]+'">'+s[1]+'</option>';}).join('')+'</select> '+
      '<button class="btn btn-sm btn-outline-secondary" onclick="crmPropLoteEtiqueta()">Etiqueta</button> '+
      '<button class="btn btn-sm btn-outline-danger" onclick="crmPropLoteApagar()">Apagar</button></span></span>'+
      '<span class="text-muted small" id="propAtualizadoEm">'+(propEstado.atualizadoEm?'Atualizado às '+horaProp(propEstado.atualizadoEm)+' · auto 5min':'Atualização automática a cada 5min')+'</span>'+'<button class="btn btn-sm btn-outline-secondary" onclick="renderPropostasCRM(true)">↻ Atualizar</button>'+'<span class="btn-group"><button class="btn btn-sm '+(propEstado.modo==='lista'?'btn-primary':'btn-outline-primary')+'" onclick="crmPropModo(\'lista\')">☰ Lista</button>'+
      '<button class="btn btn-sm '+(propEstado.modo==='pipeline'?'btn-primary':'btn-outline-primary')+'" onclick="crmPropModo(\'pipeline\')">▦ Pipeline</button></span></div>'+
      (propEstado.modo==='pipeline'?htmlPipeline(lista):htmlTabela(lista));
  }
  function renderPropTela(){
    var el=document.getElementById('propostasConteudo');if(!el)return;
    if(!propEstado.filtros)propEstado.filtros=filtrosPadrao();
    var lista=propEstado.lista;
    var valorAberto=lista.filter(function(p){return p.statusComercial!=='fechada'&&p.statusComercial!=='perdida';})
      .reduce(function(a,p){return a+propValor(p);},0);
    el.innerHTML=(propEstado.parcial? '<div class="alert alert-warning py-2">'+esc(propEstado.aviso||'Lista parcial: mostrando também as propostas guardadas neste aparelho. Toque em ↻ Atualizar para tentar de novo.')+'</div>':'')+
      htmlAbasStatus(lista,propEstado.filtros)+
      '<div class="prop-resumo-linha"><span><strong>'+lista.length+'</strong> propostas enviadas</span>'+
      '<span><strong>'+lista.filter(function(p){return p.acessou;}).length+'</strong> acessaram</span>'+
      '<span>valor em aberto: <strong>'+moeda(valorAberto)+'/mês</strong></span></div>'+
      htmlFiltros(lista,propEstado.filtros)+'<div id="propResultados"></div>'+
      (lista.length?'':'<p class="text-muted">Nenhuma proposta com link ainda. Na Calculadora, simule e toque em “Enviar link no WhatsApp do cliente”.</p>');
    renderPropResultados();
  }
  function renderPropostasDados(d,em){
    propEstado.lista=semFilaApagar(d.propostas||[]);
    propEstado.parcial=!!d.parcial;
    propEstado.aviso=d.aviso||'';
    propEstado.atualizadoEm=em?new Date(em):new Date();
    var ids={};propEstado.lista.forEach(function(p){ids[p.id]=true;});
    Object.keys(propEstado.selecionadas).forEach(function(id){if(!ids[id])delete propEstado.selecionadas[id];});
    renderPropTela();
  }
  function buscarPropostas(forcar){
    var user=global.currentUser;
    if(!user||!user.getIdToken)return Promise.reject(new Error('Entre novamente para ver as propostas.'));
    return user.getIdToken().then(function(token){
      return fetch('/api/propostas?action=list'+(forcar?'&force=1':''),{headers:{Authorization:'Bearer '+token},cache:'no-store'});
    }).then(function(r){return r.json().then(function(d){
      if(!r.ok){var erro=new Error(d.message||'Não consegui carregar as propostas.');erro.diag=d.diag||'';erro.status=r.status;throw erro;}
      if(d.parcial||d.cota){var ultima=lerUltimaListaPropostas();if(ultima){d=unirListasPropostas(d,ultima.dados);d.parcial=true;}}
      d.propostas=semFilaApagar(d.propostas||[]);d.total=d.propostas.length;
      propostasListaCache={em:Date.now(),dados:d};salvarUltimaListaPropostas(d);
      processarFilaApagar(); // exclusoes enfileiradas na cota concluem sozinhas
      return d;
    });});
  }
  function atualizarPropostasAutomatico(){
    var aba=document.getElementById('propostasTab');
    var ativo=document.activeElement;
    var conteudo=document.getElementById('propostasConteudo');
    var editando=!!(ativo&&conteudo&&conteudo.contains(ativo)&&/INPUT|SELECT|TEXTAREA/.test(ativo.tagName));
    if(!deveAutoAtualizarPropostas({visivel:!document.hidden,abaAtiva:!!(aba&&aba.classList.contains('active')),
      modalAberto:!!document.querySelector('.modal.show'),editando:editando,carregando:propEstado.carregando}))return;
    lerFiltrosUI(); // preserva filtros digitados; modo/seleção vivem em propEstado
    propEstado.carregando=true;
    buscarPropostas().then(function(d){renderPropostasDados(d);})
      .catch(function(){/* silencioso: mantém a lista atual */})
      .then(function(){propEstado.carregando=false;});
  }
  function iniciarAutoAtualizacaoPropostas(){
    if(propAutoTimer||typeof document==='undefined')return;
    propAutoTimer=setInterval(atualizarPropostasAutomatico,PROP_AUTO_REFRESH_MS);
  }
  global.renderPropostasCRM = function (forcar) {
    var el = document.getElementById('propostasConteudo');
    if (!el) return;
    iniciarAutoAtualizacaoPropostas();
    // Abre com a ultima lista boa guardada no aparelho enquanto busca;
    // cota estourada nao pode deixar a aba vazia.
    if(!propEstado.lista.length){
      var ultima=lerUltimaListaPropostas();
      if(ultima){propostasListaCache={em:ultima.em||0,dados:ultima.dados};renderPropostasDados(ultima.dados,ultima.em);}
      else el.innerHTML = '<p class="text-muted">Carregando propostas…</p>';
    }
    propEstado.carregando=true;
    buscarPropostas(!!forcar).then(function(d){renderPropostasDados(d);}).catch(function (e) {
      var ultima=lerUltimaListaPropostas();
      var dados=propostasListaCache.dados||(ultima&&ultima.dados);
      if (dados) {
        var cota=erroCotaPropostas(e);
        if(cota){
          // Lista (parcial/guardada) ja esta na tela: sem toast de erro de
          // cota, so o aviso amigavel inline da lista parcial.
          var exibida={};Object.keys(dados).forEach(function(k){exibida[k]=dados[k];});
          exibida.parcial=true;exibida.cota=true;
          exibida.aviso='Mostrando as propostas guardadas neste aparelho. A lista completa volta sozinha quando o limite diário liberar — nada foi apagado.';
          renderPropostasDados(exibida,propostasListaCache.em||(ultima&&ultima.em));
        } else {
          renderPropostasDados(dados,propostasListaCache.em||(ultima&&ultima.em));
          toastCalc(e.message+' Mostrando a última lista carregada.', 'warning');
        }
      }
      else {
        propEstado.lista=[];renderPropTela();
        el.insertAdjacentHTML('afterbegin','<div class="alert alert-warning">'+esc(e.message)+' <button class="btn btn-sm btn-outline-dark ms-2" onclick="renderPropostasCRM(true)">Tentar de novo</button></div>');
      }
    }).then(function(){propEstado.carregando=false;});
  };

  global.renderCalculadora = function () { cotInit(); };
  global.crmCalcCalcular = calcular;
  global.crmCalcAcom = function () { atualizarAcomodacoes(); };
  global.crmCalcAcom2 = function () { atualizarAcomodacoes2(); };


  // ---------- UI consulta de rede ----------
  var redeConsultaUltima = null;
  function renderRedeConsulta() {
    var el = document.getElementById('redeConsultaConteudo'); if (!el) return;
    if (!el.dataset.pronto) {
      el.dataset.pronto = '1';
      el.innerHTML =
        '<div class="row g-2 align-items-end">' +
        '<div class="col-md-3"><label class="form-label small fw-bold" for="redeCidade">Cidade</label>' +
        '<input id="redeCidade" class="form-control" list="redeCidadesLista" placeholder="Digite a cidade… Ex.: Mauá, Franca" autocomplete="off" oninput="crmRedeCidades(this)">' +
        '<datalist id="redeCidadesLista"></datalist></div>' +
        '<div class="col-md-3"><label class="form-label small fw-bold" for="redePraca">Praça (tabela)</label>' +
        '<select id="redePraca" class="form-select" onchange="crmRedePlanos()"><option value="">Pela cidade…</option>' +
        Object.keys(PRACAS).map(function (k) { return '<option value="' + esc(k) + '">' + esc(PRACAS[k]) + '</option>'; }).join('') +
        '</select></div>' +
        '<div class="col-md-3"><label class="form-label small fw-bold" for="redePlano">Plano</label>' +
        '<select id="redePlano" class="form-select"><option value="">Plano da praça…</option></select></div>' +
        '<div class="col-md-3"><label class="form-label small fw-bold" for="redeHospital">Hospital / unidade</label>' +
        '<input id="redeHospital" class="form-control" placeholder="Ex.: Frei Galvão, Santa Terezinha" autocomplete="off" onkeydown="if(event.key===\'Enter\')crmRedeBuscar()"></div>' +
        '</div>' +
        '<div class="d-flex flex-wrap gap-2 mt-3">' +
        '<button class="btn calc-btn-proposta" type="button" onclick="crmRedeBuscar()"><i class="bi bi-search me-2"></i>Consultar rede</button>' +
        '<button class="btn calc-btn-whats" type="button" onclick="crmRedeCopiar()"><i class="bi bi-whatsapp me-2"></i>Copiar p/ WhatsApp</button>' +
        '<button class="btn btn-outline-primary" type="button" onclick="crmRedePdf()"><i class="bi bi-file-earmark-pdf me-2"></i>Gerar PDF da rede</button></div>' +
        '<p class="small text-muted mt-2">Busque pela cidade (aplica a filial/tabela do PDF de comercialização), pela praça + plano, ou direto pelo nome do hospital. Base do cotador/NotreOne — confirmar lista vigente na contratação.</p>' +
        '<div id="redeResultado"></div>';
    }
  }
  global.renderRedeConsulta = renderRedeConsulta;
  global.crmRedeCidades = function (input) {
    var lista = document.getElementById('redeCidadesLista'); if (!lista) return;
    lista.innerHTML = buscarCidadesComercializacao(input.value, 12).map(function (i) {
      return '<option value="' + esc(i.cidade + '/' + i.uf) + '">' + esc(i.filial) + '</option>';
    }).join('');
    var mapa = mapearCidadeComercializacao(input.value);
    if (mapa && mapa.praca) {
      var sel = document.getElementById('redePraca');
      if (sel && sel.value !== mapa.praca) { sel.value = mapa.praca; global.crmRedePlanos(); }
    }
  };
  global.crmRedePlanos = function () {
    var praca = document.getElementById('redePraca').value;
    var sel = document.getElementById('redePlano'); if (!sel) return;
    var planos = planosRedePraca(praca);
    sel.innerHTML = planos.length
      ? planos.map(function (p) { return '<option value="' + esc(p) + '">' + esc(rotuloPlano(p)) + '</option>'; }).join('')
      : '<option value="">Plano da praça…</option>';
  };
  global.crmRedeBuscar = function () {
    var resultado = document.getElementById('redeResultado'); if (!resultado) return;
    resultado.innerHTML = '<p class="text-muted small">Consultando…</p>';
    carregarRede().then(function (rede) {
      var r = consultarRede(rede, {
        cidade: document.getElementById('redeCidade').value.trim(),
        praca: document.getElementById('redePraca').value,
        plano: document.getElementById('redePlano').value,
        termo: document.getElementById('redeHospital').value.trim()
      });
      r.filtros = { cidade: document.getElementById('redeCidade').value.trim(), termo: document.getElementById('redeHospital').value.trim(), praca: r.praca, plano: document.getElementById('redePlano').value };
      redeConsultaUltima = r;
      resultado.innerHTML =
        '<p class="mt-3 mb-1"><strong>' + r.total + ' unidade(s)' + (r.totalBase && r.totalBase !== r.total ? ' listadas de ' + r.totalBase + ' na base' : '') + (r.listadas != null && r.listadas !== r.total ? ' · mostrando ' + r.listadas : '') + '</strong>' +
        (r.rotulo ? ' · ' + esc(r.rotulo) : '') + (r.praca ? ' · ' + esc(rotuloPraca(r.praca)) : '') + '</p>' +
        (r.aviso ? '<div class="alert alert-warning py-2 small">' + esc(r.aviso) + '</div>' : '') +
        (r.unidades.length
          ? '<div class="table-responsive"><table class="table table-sm align-middle"><thead><tr><th>Unidade</th><th>Tipo</th><th>Cidade</th><th>Endereço</th><th>Planos</th></tr></thead><tbody>' +
            r.unidades.map(function (u) {
              return '<tr><td><strong>' + esc(u.nome) + '</strong>' + (u.rede ? '<br><span class="small text-muted">' + esc(u.rede) + '</span>' : '') +
                '</td><td>' + esc(u.tipo || '—') + '</td><td>' + esc(u.cidade) + '</td><td>' + esc(u.endereco || '—') +
                '</td><td class="small">' + esc((u.planos || []).join(', ') || 'confirmar por plano') + '</td></tr>';
            }).join('') + '</tbody></table></div>'
          : '<p class="text-muted small">Nenhuma unidade para mostrar.</p>');
    });
  };
  global.crmRedeCopiar = function () {
    if (!redeConsultaUltima || !redeConsultaUltima.unidades.length) {
      toastCalc('Consulte a rede primeiro para copiar.', 'warning'); return;
    }
    var r = redeConsultaUltima;
    var totalRede = r.total || r.unidades.length;
    var texto = 'Rede de atendimento' + (r.rotulo ? ' — ' + r.rotulo : '') +
      (r.praca ? ' (' + rotuloPraca(r.praca) + ')' : '') + ':\n' +
      r.unidades.slice(0, 30).map(function (u) {
        return '• ' + u.nome + (u.tipo ? ' (' + u.tipo + ')' : '') + ' — ' + u.cidade +
          (u.endereco ? ', ' + u.endereco : '');
      }).join('\n') +
      (totalRede > 30 ? '\nMostrando 30 de ' + totalRede + ' unidades nesta cópia — lista completa confirmada na contratação.' : '') +
      (r.aviso ? '\n' + r.aviso : '') +
      '\nRede sujeita a alteração — confirmo a lista vigente na contratação.';
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(texto).then(function () {
        toastCalc(totalRede > 30 ? 'Rede copiada: 30 de ' + totalRede + ' unidades (truncado).' : 'Rede copiada.', totalRede > 30 ? 'warning' : 'success');
      });
    }
  };


  global.crmRedePdf = function () {
    if (!redeConsultaUltima) { global.crmRedeBuscar(); return; }
    var win = window.open('', '_blank');
    if (!win) { toastCalc('Permita pop-ups para gerar o PDF da rede.', 'warning'); return; }
    win.document.write(htmlRedePdf(redeConsultaUltima, redeConsultaUltima.filtros || {}));
    win.document.close();
    win.onload = function () { setTimeout(function () { win.print(); }, 250); };
  };

  // ---------- UI calendário boletos ----------
  var calRef = new Date();
  function renderCalendario() {
    var el = document.getElementById('calendarioBoletos'); if (!el) return;
    var ano = calRef.getFullYear(), mes = calRef.getMonth();
    var r = eventosBoletos(global.clients || [], ano, mes);
    var nomeMes = calRef.toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' });
    var badge = { pago: 'bg-success', pendente: 'bg-warning text-dark', atrasado: 'bg-danger' };
    el.innerHTML =
      '<div class="d-flex justify-content-between align-items-center flex-wrap gap-2 mb-3">' +
      '<button class="btn btn-outline-secondary btn-sm" onclick="crmCalMes(-1)">&lt; Mês anterior</button>' +
      '<h6 class="fw-bold mb-0 text-capitalize">' + esc(nomeMes) + '</h6>' +
      '<button class="btn btn-outline-secondary btn-sm" onclick="crmCalMes(1)">Próximo mês &gt;</button></div>' +
      '<p class="small">Total do mês: <strong>' + moeda(r.totalMes) + '</strong> · Pago: <strong>' + moeda(r.totalPago) + '</strong> · ' + r.eventos.length + ' boleto(s)</p>' +
      (r.proximos7.length ? '<div class="alert alert-warning py-2 small">Vencem nos próximos 7 dias: ' + r.proximos7.map(function (e) { return esc(e.nome) + ' (' + e.vencimento.split('-').reverse().join('/') + ', ' + moeda(e.valor) + ')'; }).join('; ') + '</div>' : '') +
      (r.eventos.length ? '<div class="table-responsive"><table class="table table-sm align-middle"><thead><tr><th>Vencimento</th><th>Cliente</th><th>Proposta</th><th>Vigência</th><th>Valor</th><th>Status</th></tr></thead><tbody>' +
        r.eventos.map(function (e) {
          return '<tr><td>' + e.vencimento.split('-').reverse().join('/') + '</td><td>' + esc(e.nome) + '</td><td>' + esc(e.proposta) + '</td><td>' + (e.vigencia ? e.vigencia.split('-').reverse().join('/') : '—') + '</td><td>' + moeda(e.valor) + '</td><td><span class="badge ' + badge[e.status] + '">' + e.status + '</span></td></tr>';
        }).join('') + '</tbody></table></div>'
        : '<p class="text-muted small">Nenhum boleto neste mês. Preencha vencimento do boleto ou vigência na Ficha Cliente.</p>');
  }
  global.crmCalMes = function (delta) { calRef = new Date(calRef.getFullYear(), calRef.getMonth() + delta, 1); renderCalendario(); };
  global.renderCalendarioBoletos = renderCalendario;

  global.crmCalcCalDocs = {
    faixaEtaria: faixaEtaria, chavePreco: chavePreco, planosDisponiveis: planosDisponiveis, ajustarParaOperadora: ajustarParaOperadora,
    ordenarAcomodacoes: ordenarAcomodacoes, avisoAcomodacao: avisoAcomodacao,
    simular: simular, textoSimulacao: textoSimulacao, textoProposta: textoProposta,
    htmlProposta: htmlProposta, carenciasPadrao: carenciasPadrao, coparticipacaoPlano: coparticipacaoPlano, isencaoDezembro: isencaoDezembro,
    carenciasGrupos: carenciasGrupos, redeDoPlano: redeDoPlano, eventosBoletos: eventosBoletos,
    checklistDocs: checklistDocs, PRACAS: PRACAS, rotuloPraca: rotuloPraca, TIPOS_DOC: TIPOS_DOC, dataHoraBR: dataHoraBR,
    operadoraDoPlano: operadoraDoPlano, pracaRegional: pracaRegional, PRACAS_REGIONAIS: PRACAS_REGIONAIS, pracaRegional1: pracaRegional1, PRACAS_REGIONAL1: PRACAS_REGIONAL1, operadoraDisponivelNaPraca: operadoraDisponivelNaPraca, rotuloPlanosPraca: rotuloPlanosPraca, tabelaEmpresarialUnica: tabelaEmpresarialUnica, modalidadeEfetiva: modalidadeEfetiva, rotuloModalidade: rotuloModalidade, PRACAS_NOTREDAME: PRACAS_NOTREDAME, PLANOS_NOTREDAME: PLANOS_NOTREDAME, rotuloPlano: rotuloPlano, rotuloAcomodacao: rotuloAcomodacao, aplicarFiltrosPropostas: aplicarFiltros, filtrosPadraoPropostas: filtrosPadrao, PROP_STATUS: PROP_STATUS,
    PROP_AUTO_REFRESH_MS: PROP_AUTO_REFRESH_MS, deveAutoAtualizarPropostas: deveAutoAtualizarPropostas,
    avisoValidadeTabela: avisoValidadeTabela, alertaCidadeCliente: alertaCidadeCliente, AREAS_COMERCIALIZACAO: AREAS_COMERCIALIZACAO,
    FILIAIS_COMERCIALIZACAO: FILIAIS_COMERCIALIZACAO, mapearCidadeComercializacao: mapearCidadeComercializacao, buscarCidadesComercializacao: buscarCidadesComercializacao, buscarHospital: buscarHospital, consultarRede: consultarRede, planosRedePraca: planosRedePraca, htmlRedePdf: htmlRedePdf,
    exemploUsoCopart: exemploUsoCopart, reajusteProximaFaixa: reajusteProximaFaixa, vigenciaVencimento: vigenciaVencimento,
    textosObjecoes: textosObjecoes, odontoInfo: odontoInfo, odontoToggle: odontoToggle, totaisComOdonto: totaisComOdonto,
    erroPorte: erroPorte, campanha75Ativa: campanha75Ativa, copartOfertada: copartOfertada, rotuloVidasSimulacao: rotuloVidasSimulacao, moedaOuNao: moedaOuNao,
    assinaturaPropostaDados: assinaturaPropostaDados, cacheLinkValido: cacheLinkValido,
    carregarPrecos: carregarPrecos
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = global.crmCalcCalDocs;
})(typeof window !== 'undefined' ? window : globalThis);
