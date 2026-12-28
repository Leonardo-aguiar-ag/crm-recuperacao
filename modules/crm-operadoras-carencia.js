// Pesquisa de operadoras que constam na lista de aproveitamento de carência
// do Planium GNDI (levantamento 28/12/2026, cruzado com cadastro ANS/CADOP).
// Somente leitura: não lê nem grava dados de cliente/lead, não toca em login,
// papéis ou isolamento. A lista é carregada sob demanda ao abrir a aba.
(function () {
  'use strict';
  var dados = null;
  var carregando = null;
  var filtro = 'todas'; // todas | cce | comum

  function norm(s) {
    return String(s == null ? '' : s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim();
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  // Linha: [codigoPlanium, operadora, ans, confianca, nomeOficialAns, situacaoAns, tipo?, convenioCce?, vigenciaCce?]
  function buscar(termo, lista) {
    var q = norm(termo);
    if (!q) return [];
    var tokens = q.split(' ').filter(Boolean);
    var achados = [];
    for (var i = 0; i < lista.length; i++) {
      var r = lista[i];
      var alvo = norm(r[0] + ' ' + r[1] + ' ' + r[2] + ' ' + r[4] + ' ' + (r[6] || '') + ' ' + (r[7] || ''));
      var ok = tokens.every(function (t) { return alvo.indexOf(t) !== -1; });
      if (!ok) continue;
      var pontos = 0;
      if (String(r[0]) === q) pontos += 100;
      if (r[2] && String(r[2]) === q) pontos += 100;
      if (norm(r[1]).indexOf(q) === 0) pontos += 40;
      if (norm(r[4]).indexOf(q) === 0) pontos += 30;
      if (alvo.indexOf(q) !== -1) pontos += 10;
      achados.push({ r: r, pontos: pontos });
    }
    achados.sort(function (a, b) { return b.pontos - a.pontos || a.r[0] - b.r[0]; });
    return achados.map(function (a) { return a.r; });
  }

  function seloConfianca(c) {
    if (c === 'exata') return '<span class="badge bg-success">ANS exata</span>';
    if (c === 'aproximada') return '<span class="badge bg-warning text-dark">ANS aproximada</span>';
    return '<span class="badge bg-secondary">ANS não localizada</span>';
  }
  function seloCce(r) {
    if (!r[6]) return '';
    return '<span class="badge bg-dark">CCE cópia total especial</span> ' +
      '<span class="badge bg-info text-dark">convênio ' + esc(r[7]) + ' · até ' + esc(r[8]) + '</span>';
  }
  function seloSituacao(s) {
    if (s === 'ativa') return '<span class="badge bg-primary">ativa na ANS</span>';
    if (s === 'cancelada') return '<span class="badge bg-danger">cancelada na ANS</span>';
    return '';
  }

  function renderResultados(termo) {
    var box = document.getElementById('operadorasCarenciaResultados');
    var resumo = document.getElementById('operadorasCarenciaResumo');
    if (!box || !dados) return;
    var q = String(termo || '').trim();
    var base = dados.filter(function (r) {
      if (filtro === 'cce') return !!r[6];
      if (filtro === 'comum') return !r[6];
      return true;
    });
    if (!q && filtro === 'todas') {
      resumo.textContent = dados.length + ' operadoras na lista (' +
        dados.filter(function (r) { return r[6]; }).length +
        ' CCE cópia total especial). Digite nome, código Planium ou número ANS, ou use o filtro CCE.';
      box.innerHTML = '<p class="text-muted mb-0">Exemplos: PLENA, AMIL, 364, 348830 ou CCE. Sem acento também encontra.</p>';
      return;
    }
    var res = q ? buscar(q, base) : base.slice();
    if (!res.length) {
      resumo.textContent = 'Nenhuma operadora encontrada para "' + q + '".';
      box.innerHTML = '<div class="alert alert-warning mb-0">Não consta na lista de aproveitamento do Planium. Confira a grafia ou o nome na carteirinha do cliente antes de concluir que não aproveita.</div>';
      return;
    }
    var mostrar = res.slice(0, 100);
    resumo.textContent = res.length + (res.length === 1 ? ' operadora encontrada' : ' operadoras encontradas') +
      (res.length > mostrar.length ? ' (mostrando as 100 primeiras — refine a busca)' : '') + ' para "' + q + '".';
    var html = '<div class="table-responsive"><table class="table table-sm align-middle mb-0"><thead><tr>' +
      '<th>Código Planium</th><th>Operadora anterior</th><th>Número ANS</th><th>Nome oficial ANS</th><th>Tipo</th><th>Conferência</th>' +
      '</tr></thead><tbody>';
    mostrar.forEach(function (r) {
      html += '<tr><td><strong>' + esc(r[0]) + '</strong></td><td>' + esc(r[1]) + '</td><td>' +
        (r[2] ? '<strong>' + esc(r[2]) + '</strong>' : '<span class="text-muted">—</span>') + '</td><td>' +
        (r[4] ? esc(r[4]) : '<span class="text-muted">—</span>') + '</td><td>' +
        (r[6] ? '<strong>CCE cópia total especial</strong><br><span class="small text-muted">convênio ' + esc(r[7]) + ' · até ' + esc(r[8]) + '</span>'
              : '<span class="text-muted">Aproveitamento comum</span>') + '</td><td>' +
        seloCce(r) + (r[6] ? ' ' : '') + seloConfianca(r[3]) + ' ' + seloSituacao(r[5]) + '</td></tr>';
    });
    box.innerHTML = html + '</tbody></table></div>';
  }

  function montar() {
    var alvo = document.getElementById('operadorasCarenciaConteudo');
    if (!alvo || alvo.dataset.montado) return;
    alvo.dataset.montado = '1';
    alvo.innerHTML =
      '<div class="row g-2 align-items-end mb-3">' +
      '<div class="col-12 col-md-9"><label class="form-label" for="operadorasCarenciaBusca">Buscar operadora anterior</label>' +
      '<input id="operadorasCarenciaBusca" class="form-control form-control-lg" type="search" autocomplete="off" ' +
      'placeholder="Nome, código Planium, número ANS ou CCE — ex.: PLENA, 364, 348830, CCE" aria-label="Buscar operadora que aproveita carência"></div>' +
      '<div class="col-12 col-md-3"><button type="button" class="btn btn-outline-secondary w-100" id="operadorasCarenciaLimpar">Limpar busca</button></div></div>' +
      '<div class="btn-group mb-3" role="group" aria-label="Filtrar por tipo de aproveitamento">' +
      '<button type="button" class="btn btn-primary" data-filtro-carencia="todas">Todas</button>' +
      '<button type="button" class="btn btn-outline-dark" data-filtro-carencia="cce">⭐ CCE cópia total especial</button>' +
      '<button type="button" class="btn btn-outline-secondary" data-filtro-carencia="comum">Aproveitamento comum</button></div>' +
      '<p class="small text-muted" id="operadorasCarenciaResumo" role="status">Carregando lista de operadoras…</p>' +
      '<div id="operadorasCarenciaResultados"></div>' +
      '<div class="alert alert-info mt-3 mb-0 small">Constar nesta lista significa que a operadora aparece em “Com aproveitamento de carências” no Planium GNDI (levantamento de 28/12/2026, ANS cruzado com o cadastro oficial). Operadoras com selo CCE têm cópia de carência especial PF/SS 2026 até 31/12/2026 (inclui parto e CPT, exceto terapias, até 74 anos). Isso não confirma sozinho o aproveitamento do cliente: depende de tempo de plano, segmentação, documentos (carta de permanência, carteirinha e boletos pagos) e da análise da operadora.</div>';
    var input = document.getElementById('operadorasCarenciaBusca');
    input.addEventListener('input', function () { renderResultados(input.value); });
    document.getElementById('operadorasCarenciaLimpar').addEventListener('click', function () {
      input.value = ''; filtro = 'todas'; pintarFiltro(); renderResultados(''); input.focus();
    });
    function pintarFiltro() {
      alvo.querySelectorAll('[data-filtro-carencia]').forEach(function (b) {
        var ativo = b.getAttribute('data-filtro-carencia') === filtro;
        b.classList.toggle('btn-primary', ativo);
        b.classList.toggle('btn-outline-dark', !ativo && b.getAttribute('data-filtro-carencia') === 'cce');
        b.classList.toggle('btn-outline-secondary', !ativo && b.getAttribute('data-filtro-carencia') !== 'cce');
      });
    }
    alvo.querySelectorAll('[data-filtro-carencia]').forEach(function (b) {
      b.addEventListener('click', function () {
        filtro = b.getAttribute('data-filtro-carencia');
        pintarFiltro();
        renderResultados(input.value);
      });
    });
  }

  function carregar() {
    if (dados) return Promise.resolve(dados);
    if (!carregando) {
      carregando = fetch('/modules/operadoras-carencia-dados.json?v=20261228-cce', { credentials: 'same-origin' })
        .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
        .then(function (j) { dados = j; return j; })
        .catch(function (e) { carregando = null; throw e; });
    }
    return carregando;
  }

  window.renderOperadorasCarencia = function () {
    montar();
    var resumo = document.getElementById('operadorasCarenciaResumo');
    carregar().then(function () {
      var input = document.getElementById('operadorasCarenciaBusca');
      renderResultados(input ? input.value : '');
      if (input && !input.value) input.focus();
    }).catch(function () {
      if (resumo) resumo.textContent = 'Não foi possível carregar a lista agora. Verifique a internet e abra a aba de novo.';
    });
  };

  // Exportado só para teste automatizado da lógica de busca.
  window.__crmOperadorasCarenciaBusca = buscar;
})();
