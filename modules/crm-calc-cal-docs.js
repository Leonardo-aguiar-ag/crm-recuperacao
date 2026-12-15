/* Calculadora no CRM, calendário de boletos e documentos por tipo.
   Preços: price-defaults do site + config publicada do painel (override),
   nunca preço inventado. Sem leitura Firestore em polling: usa clients já
   carregados e fetch com cache de sessão para a tabela. */
(function (global) {
  'use strict';
  var FAIXAS = ['00-18','19-23','24-28','29-33','34-38','39-43','44-48','49-53','54-58','59+'];
  var TIPOS_DOC = ['RG/CNH','CPF','Comprovante de residência','CNPJ/CAEPF','Proposta assinada','Boleto','Outro'];
  function faixaEtaria(idade) {
    var i = Number(idade);
    if (!Number.isFinite(i) || i < 0 || i > 120) return null;
    if (i <= 18) return '00-18'; if (i <= 23) return '19-23'; if (i <= 28) return '24-28';
    if (i <= 33) return '29-33'; if (i <= 38) return '34-38'; if (i <= 43) return '39-43';
    if (i <= 48) return '44-48'; if (i <= 53) return '49-53'; if (i <= 58) return '54-58';
    return '59+';
  }
  function chavePreco(modalidade, regiao, vidas, plano, acomodacao, copart, faixa) {
    if (modalidade === 'pf') return ['pf', regiao, plano, acomodacao, copart, faixa].join('.');
    var porte = vidas <= 1 ? '1-vida' : '2-29';
    return [modalidade, regiao, porte, plano, acomodacao, copart, faixa].join('.');
  }
  function planosDisponiveis(prices, modalidade, regiao) {
    var out = {};
    Object.keys(prices || {}).forEach(function (k) {
      var p = k.split('.');
      if (p[0] !== modalidade || p[1] !== regiao) return;
      var plano = modalidade === 'pf' ? p[2] : p[3];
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
  function avisoAcomodacao(planos, plano) {
    var acoms = Object.keys((planos || {})[plano] || {});
    if (!acoms.length || acoms.indexOf('apartamento') !== -1) return '';
    var outroTemApartamento = Object.keys(planos || {}).some(function (p) {
      return p !== plano && planos[p] && planos[p].apartamento;
    });
    if (outroTemApartamento) {
      return 'Este plano só tem enfermaria na tabela. Apartamento existe nos Smart empresariais — troque o plano para simular.';
    }
    return 'Este plano só tem enfermaria na tabela; não há apartamento nesta modalidade/região.';
  }
  function simular(prices, opts) {
    var idades = (opts.idades || []).map(Number).filter(function (i) { return Number.isFinite(i); });
    if (!idades.length) return { erro: 'Informe ao menos uma idade.' };
    var vidas = idades.length;
    var linhas = [], total = { total: 0, parcial: 0 };
    for (var n = 0; n < idades.length; n++) {
      var faixa = faixaEtaria(idades[n]);
      if (!faixa) return { erro: 'Idade inválida: ' + idades[n] };
      var linha = { idade: idades[n], faixa: faixa };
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
    var empresarial = opts.modalidade === 'mei' || opts.modalidade === 'pj';
    var desconto75 = empresarial && (opts.regiao === 'sp' || opts.regiao === 'rj');
    return {
      linhas: linhas, vidas: vidas, modalidade: opts.modalidade, regiao: opts.regiao,
      plano: opts.plano, acomodacao: opts.acomodacao,
      mensalTotal: Math.round(total.total * 100) / 100,
      mensalParcial: Math.round(total.parcial * 100) / 100,
      primeiraTotal: desconto75 ? Math.round(total.total * 0.25 * 100) / 100 : Math.round(total.total * 100) / 100,
      primeiraParcial: desconto75 ? Math.round(total.parcial * 0.25 * 100) / 100 : Math.round(total.parcial * 100) / 100,
      desconto75: desconto75
    };
  }
  function moeda(v) { return Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }).replace(/ /g, ' '); }
  function textoSimulacao(s, rotuloPlano) {
    var linhas = s.linhas.map(function (l) {
      return l.idade + ' anos: total ' + moeda(l.total) + ' | parcial ' + moeda(l.parcial);
    }).join('\n');
    var t = 'Simulação ' + (rotuloPlano || s.plano) + ' (' + s.modalidade.toUpperCase() + ' ' + s.regiao.toUpperCase() + ', ' + s.acomodacao + ')\n' + linhas +
      '\nCoparticipação total: ' + moeda(s.mensalTotal) + '/mês' +
      '\nCoparticipação parcial: ' + moeda(s.mensalParcial) + '/mês';
    if (s.desconto75) t += '\n1ª mensalidade com 75% OFF: total ' + moeda(s.primeiraTotal) + ' | parcial ' + moeda(s.primeiraParcial);
    return t;
  }
  function carenciasPadrao(s) {
    if (s.modalidade === 'pf') return 'Carências padrão PF: urgência/emergência 24h · consultas e exames simples 90 dias · internação/cirurgia 180 dias · parto 300 dias.';
    if (s.vidas >= 2) return 'Carências padrão empresarial 2+ vidas: urgência/emergência 24h · consultas e exames simples 60 dias · internação/cirurgia 180 dias · parto 300 dias.';
    return 'Carências: confirmar no fechamento conforme modalidade e vigência (empresarial 1 vida pode variar).';
  }
  function textoProposta(s, cliente, rotuloPlano, referencia) {
    cliente = cliente || {};
    var t = 'Proposta Hapvida NotreDame — ' + (rotuloPlano || s.plano) + '\n';
    if (cliente.nome) t += 'Cliente: ' + cliente.nome + '\n';
    if (cliente.cidade) t += 'Cidade: ' + cliente.cidade + '\n';
    t += textoSimulacao(s, rotuloPlano) + '\n' + carenciasPadrao(s);
    if (referencia) t += '\nTabela ref. ' + referencia + '. Valores sujeitos a confirmação no fechamento.';
    t += '\nLeonardo Aguiar · Consultor Hapvida NotreDame · (11) 93415-2666';
    return t;
  }
  function htmlProposta(s, cliente, rotuloPlano, referencia, data) {
    cliente = cliente || {};
    var linhas = s.linhas.map(function (l, i) {
      return '<tr><td>Beneficiário ' + (i + 1) + '</td><td>' + l.idade + ' anos</td><td>' + l.faixa + '</td><td class="prop-num">' + moeda(l.total) + '</td><td class="prop-num">' + moeda(l.parcial) + '</td></tr>';
    }).join('');
    return '<article class="prop-folha" aria-label="Proposta de cotação">' +
      '<header class="prop-cab"><div><strong class="prop-marca">Hapvida <span>NotreDame</span></strong><small>Proposta de plano de saúde</small></div>' +
      '<div class="prop-cab-dir"><span>Cotação</span><strong>' + esc(data || '') + '</strong></div></header>' +
      '<section class="prop-cliente">' +
      '<div><span>Cliente</span><strong>' + esc(cliente.nome || '—') + '</strong></div>' +
      '<div><span>Cidade/UF</span><strong>' + esc(cliente.cidade || '—') + '</strong></div>' +
      (cliente.telefone ? '<div><span>Telefone</span><strong>' + esc(cliente.telefone) + '</strong></div>' : '') +
      '<div><span>Consultor</span><strong>Leonardo Aguiar · (11) 93415-2666</strong></div></section>' +
      '<section class="prop-plano"><h6>' + esc(rotuloPlano || s.plano) + '</h6><p>' +
      esc(s.modalidade.toUpperCase()) + ' · ' + esc(s.regiao.toUpperCase()) + ' · ' + esc(s.acomodacao) + ' · ' + s.vidas + (s.vidas === 1 ? ' vida' : ' vidas') + '</p></section>' +
      '<table class="prop-tabela"><thead><tr><th>Beneficiário</th><th>Idade</th><th>Faixa</th><th class="prop-num">Copart. total</th><th class="prop-num">Copart. parcial</th></tr></thead><tbody>' + linhas + '</tbody>' +
      '<tfoot><tr><td colspan="3">Mensalidade</td><td class="prop-num">' + moeda(s.mensalTotal) + '</td><td class="prop-num">' + moeda(s.mensalParcial) + '</td></tr>' +
      (s.desconto75 ? '<tr class="prop-primeira-linha"><td colspan="3">1ª mensalidade com 75% OFF (empresarial SP/RJ)</td><td class="prop-num">' + moeda(s.primeiraTotal) + '</td><td class="prop-num">' + moeda(s.primeiraParcial) + '</td></tr>' : '') +
      '</tfoot></table>' +
      '<p class="prop-nota"><strong>Coparticipação total:</strong> paga em consultas, exames e urgência. <strong>Parcial:</strong> só em terapias especiais.</p>' +
      '<p class="prop-nota">' + esc(carenciasPadrao(s)) + '</p>' +
      '<footer class="prop-rodape"><span>Tabela ref. ' + esc(referencia || '') + ' · valores sujeitos a confirmação no fechamento · fidelidade de 12 meses</span>' +
      '<strong>Leonardo Aguiar · Hapvida NotreDame · (11) 93415-2666</strong></footer></article>' +
      '<div class="calc-acoes prop-acoes"><button class="btn calc-btn-proposta" onclick="crmCalcImprimir()"><i class="bi bi-printer-fill me-2"></i>Imprimir / salvar PDF</button>' +
      '<button class="btn calc-btn-whats" onclick="crmCalcCopiar()"><i class="bi bi-whatsapp me-2"></i>Copiar p/ WhatsApp</button></div>';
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
  var precosCache = null, ultimaSimulacao = null, ultimoCliente = {}, ultimaReferencia = '';
  function dadosCliente() {
    var v = function (id) { var el = document.getElementById(id); return el ? el.value.trim() : ''; };
    return { nome: v('calcClienteNome'), cidade: v('calcClienteCidade'), telefone: v('calcClienteTelefone') };
  }
  function carregarPrecos() {
    if (precosCache) return Promise.resolve(precosCache);
    return Promise.all([
      fetch('https://hapvida-saude-nine.vercel.app/assets/data/price-defaults.json').then(function (r) { return r.json(); }).catch(function () { return null; }),
      fetch('/api/site-config').then(function (r) { return r.json(); }).catch(function () { return null; })
    ]).then(function (res) {
      var defaults = res[0], config = res[1];
      if (!defaults || !defaults.prices) throw new Error('Tabela de preços indisponível.');
      var prices = Object.assign({}, defaults.prices);
      if (config && config.config && config.config.prices) Object.assign(prices, config.config.prices);
      precosCache = { prices: prices, referenceDate: defaults.referenceDate || '', publicada: !!(config && config.config && config.config.prices) };
      return precosCache;
    });
  }
  function rotuloPlano(plano) {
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
      atualizarAcomodacoes(planos);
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
  function calcular() {
    carregarPrecos().then(function (t) {
      var idades = document.getElementById('calcIdades').value.split(/[,\s;]+/).filter(Boolean);
      var s = simular(t.prices, {
        modalidade: document.getElementById('calcModalidade').value,
        regiao: document.getElementById('calcRegiao').value,
        plano: document.getElementById('calcPlano').value,
        acomodacao: document.getElementById('calcAcomodacao').value,
        idades: idades
      });
      var el = document.getElementById('calcResultado');
      if (s.erro) { el.innerHTML = '<div class="calc-erro"><i class="bi bi-exclamation-triangle-fill"></i><span>' + esc(s.erro) + '</span></div>'; ultimaSimulacao = null; return; }
      ultimaSimulacao = s; ultimoCliente = dadosCliente(); ultimaReferencia = t.referenceDate || '';
      el.innerHTML =
        '<div class="calc-resumo"><span class="calc-resumo-plano">' + esc(rotuloPlano(s.plano)) + '</span>' +
        '<span class="calc-chip">' + esc(s.modalidade.toUpperCase()) + ' · ' + esc(s.regiao.toUpperCase()) + '</span>' +
        '<span class="calc-chip">' + esc(rotuloPlano(s.acomodacao)) + '</span>' +
        '<span class="calc-chip">' + s.vidas + (s.vidas === 1 ? ' vida' : ' vidas') + '</span></div>' +
        '<div class="calc-precos">' +
          '<div class="calc-preco calc-preco-total"><span class="calc-preco-rotulo">Coparticipação total</span>' +
          '<strong class="calc-preco-valor">' + moeda(s.mensalTotal) + '<small>/mês</small></strong>' +
          '<span class="calc-preco-nota">Paga coparticipação em consultas, exames e urgência</span></div>' +
          '<div class="calc-preco calc-preco-parcial"><span class="calc-preco-rotulo">Coparticipação parcial</span>' +
          '<strong class="calc-preco-valor">' + moeda(s.mensalParcial) + '<small>/mês</small></strong>' +
          '<span class="calc-preco-nota">Coparticipação só em terapias especiais</span></div>' +
        '</div>' +
        (s.desconto75
          ? '<div class="calc-primeira"><i class="bi bi-tag-fill"></i><div><strong>1ª mensalidade com 75% OFF</strong><span>Empresarial SP/RJ · total ' + moeda(s.primeiraTotal) + ' · parcial ' + moeda(s.primeiraParcial) + '</span></div></div>'
          : '<div class="calc-primeira calc-primeira-neutra"><i class="bi bi-info-circle-fill"></i><div><strong>Sem 75% OFF nesta simulação</strong><span>O desconto da 1ª mensalidade é só empresarial SP/RJ.</span></div></div>') +
        '<div class="calc-pessoas"><h6>Valor por pessoa</h6>' +
        s.linhas.map(function (l) {
          return '<div class="calc-pessoa"><span class="calc-pessoa-idade">' + l.idade + ' anos</span><span class="calc-pessoa-faixa">faixa ' + l.faixa + '</span><span class="calc-pessoa-valor">total <strong>' + moeda(l.total) + '</strong></span><span class="calc-pessoa-valor">parcial <strong>' + moeda(l.parcial) + '</strong></span></div>';
        }).join('') + '</div>' +
        '<div class="calc-acoes"><button class="btn calc-btn-proposta" onclick="crmCalcProposta()"><i class="bi bi-file-earmark-text-fill me-2"></i>Gerar proposta/print</button>' +
        '<button class="btn calc-btn-whats" onclick="crmCalcCopiar()"><i class="bi bi-whatsapp me-2"></i>Copiar p/ WhatsApp</button>' +
        '<div class="calc-salvar"><select id="calcSalvarCliente" class="form-select" aria-label="Salvar na ficha de"><option value="">Salvar na ficha de...</option>' +
        (global.clients || []).map(function (c) { return '<option value="' + esc(c.id) + '">' + esc(c.nomeTitular || c.nome || c.id) + '</option>'; }).join('') + '</select>' +
        '<button class="btn calc-btn-salvar" onclick="crmCalcSalvar()"><i class="bi bi-folder-check me-2"></i>Salvar simulação</button></div></div>';
    });
  }
  global.crmCalcProposta = function () {
    if (!ultimaSimulacao) return;
    ultimoCliente = dadosCliente();
    var area = document.getElementById('calcPropostaArea');
    if (!area) return;
    area.innerHTML = htmlProposta(ultimaSimulacao, ultimoCliente, rotuloPlano(ultimaSimulacao.plano), ultimaReferencia,
      new Date().toLocaleDateString('pt-BR'));
    area.hidden = false;
    area.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  global.crmCalcImprimir = function () { global.print(); };
  global.crmCalcCopiar = function () {
    if (!ultimaSimulacao) return;
    ultimoCliente = dadosCliente();
    var texto = textoProposta(ultimaSimulacao, ultimoCliente, rotuloPlano(ultimaSimulacao.plano), ultimaReferencia);
    if (navigator.clipboard) navigator.clipboard.writeText(texto).then(function () { if (global.showToast) global.showToast('Simulação copiada.', 'success'); });
  };
  global.crmCalcSalvar = function () {
    var sel = document.getElementById('calcSalvarCliente');
    if (!ultimaSimulacao || !sel || !sel.value) { if (global.showToast) global.showToast('Escolha a ficha para salvar.', 'warning'); return; }
    var cliente = (global.clients || []).find(function (c) { return c.id === sel.value; });
    ultimoCliente = dadosCliente();
    var simulacoes = ((cliente && cliente.simulacoes) || []).concat([{
      data: new Date().toISOString(), cliente: ultimoCliente,
      texto: textoProposta(ultimaSimulacao, ultimoCliente, rotuloPlano(ultimaSimulacao.plano), ultimaReferencia),
      mensalTotal: ultimaSimulacao.mensalTotal, mensalParcial: ultimaSimulacao.mensalParcial
    }]);
    global.db.collection('clients').doc(sel.value).update({ simulacoes: simulacoes }).then(function () {
      if (cliente) cliente.simulacoes = simulacoes;
      if (global.showToast) global.showToast('Simulação salva na ficha.', 'success');
    }).catch(function (e) { if (global.showToast) global.showToast('Erro ao salvar: ' + e.message, 'danger'); });
  };
  global.renderCalculadora = function () { atualizarPlanos(); };
  global.crmCalcCalcular = calcular;
  global.crmCalcAcom = function () { atualizarAcomodacoes(); };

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
    faixaEtaria: faixaEtaria, chavePreco: chavePreco, planosDisponiveis: planosDisponiveis,
    ordenarAcomodacoes: ordenarAcomodacoes, avisoAcomodacao: avisoAcomodacao,
    simular: simular, textoSimulacao: textoSimulacao, textoProposta: textoProposta,
    htmlProposta: htmlProposta, carenciasPadrao: carenciasPadrao, eventosBoletos: eventosBoletos,
    checklistDocs: checklistDocs, TIPOS_DOC: TIPOS_DOC
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = global.crmCalcCalDocs;
})(typeof window !== 'undefined' ? window : globalThis);
