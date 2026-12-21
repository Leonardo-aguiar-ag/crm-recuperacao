// Painel administrativo do site Hapvida (aba Site Hapvida).
// Funil/gráficos (Chart.js já usado no CRM), leads do site, conteúdo,
// preços com prévia e trava de publicação, rascunho e histórico.
// Toda escrita passa por POST /api/site-admin com o ID token do usuário;
// o servidor valida de novo (aqui é só experiência de uso).
(function () {
  'use strict';
  var CODIGOS = ['SM1', 'OF1', 'NT1', 'CALC1', 'RMKT1', 'LEAD1', 'SITE1', 'organico'];
  var ROTULO_CODIGO = { SM1: 'SM1', OF1: 'OF1', NT1: 'NT1', CALC1: 'CALC1', RMKT1: 'RMKT1', LEAD1: 'LEAD1', SITE1: 'SITE1', organico: 'Orgânico' };
  var PALETA = ['#0057b8', '#f26522', '#00a381', '#ffb81c', '#29a3e8', '#7c4dff', '#e4572e', '#44586e'];
  var PRECO_DEFAULTS_URL = 'https://hapvida-saude-nine.vercel.app/assets/data/price-defaults.json';

  var SH = {
    loaded: false, loading: false,
    published: null, draft: null, history: [], eventsStartedAt: null,
    defaults: null, defaultsError: false,
    depoimentos: [], funnel: null, meta: null, charts: {}, precosTimer: null,
    metaConta: 'todas', metaOrdemCriativos: 'costPerConversation', editandoLimiares: false,
    autoTimer: null, autoAtualizando: false, ultimaAtualizacao: null, metricsResetAt: null,
    // Degradação (auditoria 15/12/2026): getState com fonte indisponível
    // (ex.: quota/429) NÃO substitui o último dado bom pelo padrão nem
    // libera escrita por cima. estadoConfiavel só volta a true com um
    // getState íntegro (unavailable vazio).
    indisponiveis: [], estadoConfiavel: false, ultimoEstadoBom: false,
    funnelIndisponivel: false,
  };

  function el(id) { return document.getElementById(id); }
  function esc(v) {
    if (typeof _esc === 'function') return _esc(v);
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function toast(msg, type) { if (typeof showToast === 'function') showToast(msg, type || 'info', 5000); }
  function moeda(v) {
    return Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  }
  function dataHora(iso) {
    if (!iso) return '—';
    var d = new Date(iso);
    return isNaN(d) ? '—' : d.toLocaleString('pt-BR');
  }
  // DD/MM HH:MM no fuso de quem esta olhando (faixa de estado do painel).
  function dataHoraCurta(iso) {
    if (!iso) return '—';
    var d = new Date(iso);
    if (isNaN(d)) return '—';
    var dois = function (n) { return String(n).padStart(2, '0'); };
    return dois(d.getDate()) + '/' + dois(d.getMonth() + 1) + ' ' +
      dois(d.getHours()) + ':' + dois(d.getMinutes());
  }
  function dataCurta(iso) {
    if (!iso) return '—';
    // Data sem hora (AAAA-MM-DD) é dia de calendário: new Date() a lê como
    // meia-noite UTC e, no fuso de Fortaleza (UTC-3), o rótulo voltava um
    // dia (período terminando "ontem" com eventos de hoje contados).
    // Meio-dia local mantém o dia certo em qualquer fuso.
    var texto = String(iso);
    var d = /^\d{4}-\d{2}-\d{2}$/.test(texto) ? new Date(texto + 'T12:00:00') : new Date(iso);
    return isNaN(d) ? '—' : d.toLocaleDateString('pt-BR');
  }
  function pct(num, den) { return den > 0 ? (num / den * 100).toFixed(1).replace('.', ',') + '%' : '—'; }
  function norm(s) {
    return String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  }
  var ROTULO_SITE = { todos: 'Todos os sites', principal: 'Site principal', simule1min: 'Simule em 1 minuto (LEAD1/SITE1)' };
  function siteSelecionado() {
    var select = el('shSiteFiltro');
    var site = select ? select.value : 'todos';
    return ROTULO_SITE[site] ? site : 'todos';
  }
  function ehPaginaSimule(pagina) {
    var path = String(pagina || '').split(/[?#]/)[0].trim().toLowerCase().replace(/\/$/, '');
    return path === '/simule-em-1-minuto' || path === '/simule-em-1-minuto.html' || path.endsWith('/simule-em-1-minuto.html');
  }
  function leadDoSiteSelecionado(lead, site) {
    site = site || siteSelecionado();
    if (site === 'todos') return true;
    var pagina = lead.pagina || lead.paginaOrigem || lead.page || lead.origemPagina || lead.landing_page || '';
    var obs = String(lead.obs || '').match(/Página:\s*([^\n]+)/i);
    var paginaConhecida = String(pagina || (obs && obs[1]) || '').trim();
    var simule = paginaConhecida ? (ehPaginaSimule(pagina) || ehPaginaSimule(obs && obs[1]))
      : ['LEAD1', 'SITE1'].indexOf(codigoDoLead(lead)) >= 0;
    return site === 'simule1min' ? simule : !simule;
  }
  function configPadrao() {
    return { banner: null, campaign: null, texts: {}, testimonials: null, prices: null };
  }

  // Período padrão (Todos/30/60/90/120/180/Mês atual/Intervalo) do
  // funil do site e das Campanhas Meta. Mostra/esconde início/fim,
  // valida o intervalo na tela e monta o payload da API. Intervalo
  // inválido retorna null: nenhuma consulta sai e o dado bom fica.
  function periodoSelecionado(prefixo) {
    var select = el(prefixo + 'Periodo');
    var periodo = select ? select.value : '30';
    var personalizado = periodo === 'intervalo';
    [prefixo + 'DataInicioWrap', prefixo + 'DataFimWrap'].forEach(function (id) {
      var wrap = el(id);
      if (wrap) wrap.style.display = personalizado ? 'block' : 'none';
    });
    var inicio = el(prefixo + 'DataInicio') ? el(prefixo + 'DataInicio').value : '';
    var fim = el(prefixo + 'DataFim') ? el(prefixo + 'DataFim').value : '';
    var fimInput = el(prefixo + 'DataFim');
    if (fimInput) fimInput.min = inicio || '';
    var janela = window.crmPeriodos
      ? crmPeriodos.resolver({ periodo: periodo, startDate: inicio, endDate: fim })
      : { error: 'invalid_period', mensagem: 'Período inválido.' };
    var feedback = el(prefixo + 'PeriodoFeedback');
    if (feedback) feedback.textContent = janela.error ? (janela.mensagem || 'Período inválido.') : '';
    if (janela.error) return null;
    return {
      periodo: janela.periodo, startDate: inicio || undefined, endDate: fim || undefined,
      chave: janela.chave, label: janela.label
    };
  }
  function rotuloPeriodoDados(periodo, inicio, fim) {
    if (periodo === 'todos') {
      return inicio ? 'Todos (desde ' + dataCurta(inicio) + ')' : 'Todos';
    }
    return dataCurta(inicio) + ' a ' + dataCurta(fim);
  }
  // Série longa (Todos/intervalo de anos) agrupa por mês no gráfico
  // para não travar a tela com milhares de pontos diários.
  function agruparSerieLonga(pontos, campoData) {
    if (!pontos || pontos.length <= 366) return pontos || [];
    var porMes = {};
    pontos.forEach(function (p) {
      var mes = String(p[campoData] || '').slice(0, 7);
      if (!mes) return;
      var item = porMes[mes] || (porMes[mes] = { [campoData]: mes + '-01' });
      Object.keys(p).forEach(function (k) {
        if (k !== campoData && typeof p[k] === 'number') item[k] = (item[k] || 0) + p[k];
      });
    });
    return Object.values(porMes).sort(function (a, b) {
      return String(a[campoData]).localeCompare(String(b[campoData]));
    });
  }

  // ---------- degradação: banner + trava de escrita ----------
  var ROTULO_INDISPONIVEL = {
    published: 'configuração publicada', draft: 'rascunho',
    history: 'histórico', meta: 'marcador de métricas',
    getState: 'estado do painel',
  };
  function bannerIndisponivelHtml() {
    if (!SH.indisponiveis.length) return '';
    var partes = SH.indisponiveis.map(function (n) { return ROTULO_INDISPONIVEL[n] || n; }).join(', ');
    return '<div class="alert alert-warning small mt-2 mb-0" role="alert">' +
      '<strong>Dados indisponíveis agora</strong> (' + esc(partes) + ') — possível limite/quota do Firestore. ' +
      (SH.ultimoEstadoBom
        ? 'Mantendo o último dado bom na tela. '
        : 'O que está na tela pode ser só o padrão, não o publicado real. ') +
      'Publicar, salvar rascunho, restaurar e zerar métricas estão <strong>bloqueados</strong> ' +
      'até carregar o estado íntegro. Tente <strong>Recarregar</strong> em instantes.</div>';
  }
  // Botões de escrita fora da faixa de estado (zerar/restaurar) também
  // acompanham a trava, mesmo antes do primeiro carregamento.
  function aplicarBloqueioEscrita() {
    var zerar = el('shBtnZerarMetricas');
    if (zerar) zerar.disabled = !SH.estadoConfiavel;
    if (!SH.estadoConfiavel) {
      ['shBtnDescartar', 'shBtnSalvarRascunho', 'shBtnPublicar'].forEach(function (id) {
        var btn = el(id);
        if (btn) btn.disabled = true;
      });
    }
  }
  function escritaBloqueada() {
    if (SH.estadoConfiavel) return false;
    toast('Bloqueado: dados do painel indisponíveis (possível quota). ' +
      'Recarregue até carregar íntegro antes de publicar, salvar ou zerar.', 'warning');
    return true;
  }
  // Funil degradado (eventsUnavailable) nunca substitui o último funil bom
  // do mesmo período/código com zeros: mantém os números e sinaliza.
  function aceitarFunil(novo, periodo, codigo, site) {
    if (novo && novo.eventsUnavailable && SH.funnel && !SH.funnel.eventsUnavailable &&
        (SH.funnel.periodoChave || String(SH.funnel.days)) === (periodo && periodo.chave ? periodo.chave : String(periodo)) && (SH.funnel.code || 'todos') === codigo && (SH.funnel.site || 'todos') === (site || 'todos')) {
      SH.funnelIndisponivel = true;
      if (SH.metricsResetAt && (!SH.funnel.metricsResetAt ||
          SH.metricsResetAt > SH.funnel.metricsResetAt)) {
        SH.funnel.metricsResetAt = SH.metricsResetAt;
      }
      return false;
    }
    SH.funnel = novo;
    SH.funnelIndisponivel = !!(novo && novo.eventsUnavailable);
    if (novo && !novo.eventsUnavailable) {
      try { localStorage.setItem('crm_site_hapvida_funil_bom', JSON.stringify({ salvoEm: new Date().toISOString(), funnel: novo })); } catch (e) {}
    }
    return true;
  }

  // auth/currentUser/leadsData nascem como const/let no script inline do
  // index.html (não viram window.* sozinhos); o index expõe em window, e aqui
  // ainda há fallback para o identificador global, por segurança.
  function authAtual() {
    if (window.auth) return window.auth;
    try { return typeof auth !== 'undefined' ? auth : null; } catch (e) { return null; }
  }
  function usuarioAtual() {
    var a = authAtual();
    if (a && a.currentUser) return a.currentUser;
    if (window.currentUser) return window.currentUser;
    try { return typeof currentUser !== 'undefined' ? currentUser : null; } catch (e) { return null; }
  }
  function leadsAtuais() {
    if (Array.isArray(window.leadsData) && window.leadsData.length) return window.leadsData;
    try {
      if (typeof leadsData !== 'undefined' && Array.isArray(leadsData)) return leadsData;
    } catch (e) { /* sem leads ainda */ }
    return Array.isArray(window.leadsData) ? window.leadsData : [];
  }
  // Na abertura, a sessão do Firebase ainda pode estar restaurando
  // (currentUser null por instantes mesmo logado): espera o auth ficar
  // pronto antes de declarar "faça login". Só erra se, após a espera,
  // realmente não houver usuário.
  function aguardarUsuario(timeoutMs) {
    var user = usuarioAtual();
    if (user) return Promise.resolve(user);
    return new Promise(function (resolve) {
      var pronto = false;
      var terminar = function (u) { if (!pronto) { pronto = true; resolve(u || null); } };
      var a = authAtual();
      var cancelar = null;
      if (a && typeof a.onAuthStateChanged === 'function') {
        cancelar = a.onAuthStateChanged(function (u) { if (u) { if (cancelar) cancelar(); terminar(u); } });
      }
      var inicio = Date.now();
      var timer = setInterval(function () {
        var u = usuarioAtual();
        if (u) { clearInterval(timer); if (cancelar) cancelar(); terminar(u); }
        else if (Date.now() - inicio >= (timeoutMs || 6000)) {
          clearInterval(timer); if (cancelar) cancelar(); terminar(null);
        }
      }, 150);
    });
  }

  var ACOES_ESCRITA = ['saveDraft', 'publish', 'restore', 'resetMetrics', 'saveMetaAlertThresholds', 'saveAutomation'];
  var automacaoCache = null;

  async function tokenAppCheck(forcarRenovar) {
    try {
      if (typeof firebase === 'undefined' || !firebase.appCheck) return null;
      var resultado = await Promise.race([
        firebase.appCheck().getToken(!!forcarRenovar),
        new Promise(function (resolve) { setTimeout(function () { resolve(null); }, 8000); }),
      ]);
      return resultado && resultado.token ? resultado.token : null;
    } catch (e) { return null; }
  }

  async function apiAdmin(payload, jaTentouAppCheck) {
    var user = await aguardarUsuario();
    if (!user) throw new Error('Faça login para usar o painel do site.');
    var token = await Promise.race([user.getIdToken(), new Promise(function(_,reject){setTimeout(function(){reject(new Error('Sessão demorou para responder. Recarregue a página.'));},10000);})]);
    var headers = { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token };
    // App Check: o servidor exige o token nas acoes de escrita (publicar,
    // rascunho, restaurar...), alem do login do dono. Na escrita esperamos o
    // token (ate 8s) e, se o servidor recusar por App Check, renovamos o
    // token e repetimos UMA vez antes de mostrar erro. Leitura nao trava.
    var ehEscrita = ACOES_ESCRITA.indexOf(payload && payload.action) >= 0;
    var appCheck = ehEscrita ? await tokenAppCheck(!!jaTentouAppCheck) : null;
    if (appCheck) headers['X-Firebase-AppCheck'] = appCheck;
    else if (ehEscrita && !jaTentouAppCheck) {
      appCheck = await tokenAppCheck(true);
      if (appCheck) headers['X-Firebase-AppCheck'] = appCheck;
    }
    var controlador = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var timerFetch = controlador ? setTimeout(function(){ controlador.abort(); }, 25000) : null;
    var r;
    try {
      r = await fetch('/api/site-admin', {
        method: 'POST', headers: headers, body: JSON.stringify(payload),
        signal: controlador ? controlador.signal : undefined,
      });
    } catch (e) {
      if (timerFetch) clearTimeout(timerFetch);
      if (!ehEscrita && !jaTentouAppCheck) {
        await new Promise(function(resolve){ setTimeout(resolve, 1000); });
        return apiAdmin(payload, true);
      }
      throw new Error(e && e.name === 'AbortError'
        ? 'O painel demorou mais de 25 segundos para responder. Tente Recarregar; os últimos números foram mantidos.'
        : 'Falha de conexão com o painel. Tente Recarregar; os últimos números foram mantidos.');
    }
    if (timerFetch) clearTimeout(timerFetch);
    var data = await r.json().catch(function () { return {}; });
    if (ehEscrita && data.error === 'app_check_required' && !jaTentouAppCheck) {
      return apiAdmin(payload, true);
    }
    if (!r.ok || data.ok === false) {
      var mensagens = {
        site_admin_failed: 'Não consegui carregar os dados do painel agora. Tente de novo em instantes.',
        site_admin_not_configured: 'O painel do site ainda não está configurado no servidor.',
        unauthorized: 'Sua sessão expirou. Faça login de novo para usar o painel do site.',
        forbidden: 'Este painel é só do dono do CRM.',
        app_check_required: 'A verificação de segurança não foi concluída. Atualize a página e tente publicar de novo.',
      };
      throw new Error(data.message || mensagens[data.error] ||
        'Algo deu errado no painel do site. Tente de novo em instantes.');
    }
    return data;
  }

  // ---------- leads do site (coleção leads já carregada no CRM) ----------
  function leadsDoSite(site) {
    var todos = leadsAtuais();
    return todos.filter(function (l) {
      return l && (l.origin === 'site-hapvida' || l.createdBy === 'site-hapvida' ||
        l.fonteVenda === 'Site Hapvida' || l.fonte === 'Site Hapvida') && leadDoSiteSelecionado(l, site);
    });
  }
  // Data de abertura do lead em ISO, tolerando os formatos que já existiram
  // na coleção: ISO, DD/MM/AAAA (importação) e Timestamp do Firestore
  // (objeto com toDate()/seconds). Sem isso, lead real podia ficar fora da
  // janela do período só pelo formato da data.
  function aberturaIsoLead(lead) {
    var bruto = lead.abertura || lead.createdAt || lead.createdAtTs || lead.updatedAt || '';
    if (bruto && typeof bruto === 'object') {
      if (typeof bruto.toDate === 'function') return bruto.toDate().toISOString();
      if (typeof bruto.seconds === 'number') return new Date(bruto.seconds * 1000).toISOString();
      return '';
    }
    var texto = String(bruto).trim();
    var m = texto.match(/^(\d{2})\/(\d{2})\/(\d{4})/);
    if (m) return m[3] + '-' + m[2] + '-' + m[1] + 'T12:00:00.000Z';
    return texto;
  }
  function codigoDoLead(lead) {
    var codigo = String(lead.codigoAnuncio || '').trim().toUpperCase();
    return CODIGOS.indexOf(codigo) >= 0 && codigo !== 'ORGANICO' ? codigo : 'organico';
  }
  function modalidadeDoLead(lead) {
    var bruta = lead.modalidade || lead.tipo || '';
    if (!bruta && lead.obs) {
      var m = String(lead.obs).match(/Modalidade:\s*(.+)/i);
      if (m) bruta = m[1].trim();
    }
    var n = norm(bruta);
    if (!n) return 'Não informado';
    if (n.indexOf('mei') >= 0) return 'MEI';
    if (/(^|\b)(pf|individual|familiar|familia|pessoa fisica)/.test(n)) return 'PF';
    if (/(pj|empres|pme|empresa|cnpj|caepf)/.test(n)) return 'Empresas';
    return String(bruta).slice(0, 40);
  }
  function leadsNoPeriodo(inicio, fim, codigo, site) {
    return leadsDoSite(site).filter(function (l) {
      var dia = aberturaIsoLead(l).slice(0, 10);
      if (!dia || (inicio && dia < inicio) || (fim && dia > fim)) return false;
      return codigo === 'todos' || codigoDoLead(l) === codigo;
    });
  }

  // ---------- gráficos (Chart.js do CRM) ----------
  function desenharGrafico(id, config) {
    var canvas = el(id);
    if (!canvas) return;
    if (SH.charts[id]) { SH.charts[id].destroy(); delete SH.charts[id]; }
    if (typeof Chart === 'undefined') return;
    SH.charts[id] = new Chart(canvas.getContext('2d'), config);
  }
  function mostrarVazio(canvasId, vazioId, mensagem) {
    var canvas = el(canvasId), vazio = el(vazioId);
    if (SH.charts[canvasId]) { SH.charts[canvasId].destroy(); delete SH.charts[canvasId]; }
    if (canvas && canvas.parentElement) canvas.parentElement.style.display = mensagem ? 'none' : '';
    if (vazio) { vazio.style.display = mensagem ? '' : 'none'; vazio.textContent = mensagem || ''; }
  }
  function legenda(){return { position: 'bottom', labels: { usePointStyle: true, pointStyle: 'circle', boxWidth: 8, boxHeight: 8, padding: 12, color: document.body.classList.contains('dark-mode')?'#cfe0ef':'#33475e', font: { size: 11, weight: '600' } } };}
  var TOOLTIP = { backgroundColor: '#003d82', titleFont: { weight: '700' }, bodyFont: { weight: '600' }, padding: 12, cornerRadius: 10 };
  function eixo(){var escuro=document.body.classList.contains('dark-mode');return { grid: { color: escuro?'rgba(167,188,207,.15)':'rgba(84,104,124,.15)' }, ticks: { color: escuro?'#a7bccf':'#54687c', precision: 0 }, border: { display: false } };}
  function corTick(){return document.body.classList.contains('dark-mode')?'#cfe0ef':'#33475e';}

  function graficoRosca(canvasId, vazioId, contagem, mensagemVazio) {
    var entradas = Object.entries(contagem).filter(function (e) { return e[1] > 0; })
      .sort(function (a, b) { return b[1] - a[1]; });
    if (!entradas.length) return mostrarVazio(canvasId, vazioId, mensagemVazio);
    mostrarVazio(canvasId, vazioId, null);
    desenharGrafico(canvasId, {
      type: 'doughnut',
      data: {
        labels: entradas.map(function (e) { return e[0]; }),
        datasets: [{ data: entradas.map(function (e) { return e[1]; }), backgroundColor: PALETA, borderColor: '#fff', borderWidth: 3, hoverOffset: 8, borderRadius: 6, spacing: 2 }],
      },
      options: { responsive: true, maintainAspectRatio: false, cutout: '62%', plugins: { legend: legenda(), tooltip: TOOLTIP } },
    });
  }
  function graficoBarras(canvasId, vazioId, contagem, mensagemVazio, limite) {
    var entradas = Object.entries(contagem).filter(function (e) { return e[1] > 0; })
      .sort(function (a, b) { return b[1] - a[1]; });
    if (limite && entradas.length > limite) {
      var resto = entradas.slice(limite).reduce(function (s, e) { return s + e[1]; }, 0);
      entradas = entradas.slice(0, limite);
      if (resto > 0) entradas.push(['Outros', resto]);
    }
    if (!entradas.length) return mostrarVazio(canvasId, vazioId, mensagemVazio);
    mostrarVazio(canvasId, vazioId, null);
    desenharGrafico(canvasId, {
      type: 'bar',
      data: {
        labels: entradas.map(function (e) { return e[0]; }),
        datasets: [{ label: 'Leads', data: entradas.map(function (e) { return e[1]; }), backgroundColor: '#0057b8', hoverBackgroundColor: '#f26522', borderRadius: 8, maxBarThickness: 36 }],
      },
      options: {
        indexAxis: 'y', responsive: true, maintainAspectRatio: false,
        plugins: { legend: { display: false }, tooltip: TOOLTIP },
        scales: { x: Object.assign({ beginAtZero: true }, eixo()), y: { grid: { display: false }, ticks: { color: corTick(), font: { size: 11, weight: '600' } } } },
      },
    });
  }

  // ---------- funil / cards / comparativo ----------
  function variacao(atual, anterior, baseValida) {
    if (!baseValida || !anterior) return '<span class="text-muted">sem base anterior</span>';
    var v = (atual - anterior) / anterior * 100;
    var sinal = v >= 0 ? '▲' : '▼';
    var cor = v >= 0 ? '#0a7d4f' : '#c0392b';
    return '<span style="color:' + cor + ';font-weight:700;">' + sinal + ' ' +
      Math.abs(v).toFixed(1).replace('.', ',') + '%</span> <span class="text-muted">vs. período anterior</span>';
  }

  function renderFunil() {
    var f = SH.funnel;
    var aviso = el('shEventosAviso');
    if (!f) {
      try {
        var snap = JSON.parse(localStorage.getItem('crm_site_hapvida_funil_bom') || 'null');
        if (snap && snap.funnel) { SH.funnel = snap.funnel; SH.funnelIndisponivel = true; SH.funilSalvoEm = snap.salvoEm; return renderFunil(); }
      } catch (e) {}
      if (aviso) aviso.textContent = 'Eventos ainda não carregaram. Se persistir, pode ser limite/quota do Firestore; leads e conteúdo continuam disponíveis e a atualização automática tenta de novo em 1 minuto.';
      return;
    }
    var codigo = el('shCodigoFiltro').value;
    var site = siteSelecionado();
    var coletando = !!f.eventsStartedAt;
    SH.metricsResetAt = f.metricsResetAt || SH.metricsResetAt || null;
    var infoZeradas = el('shMetricasZeradasInfo');
    if (infoZeradas) {
      infoZeradas.textContent = SH.metricsResetAt
        ? 'Métricas zeradas em ' + dataHora(SH.metricsResetAt) + ' — contando só depois disso.'
        : '';
    }
    if (aviso) {
      aviso.textContent = (f.eventsUnavailable || SH.funnelIndisponivel)
        ? 'Eventos indisponíveis agora (possível limite/quota do Firestore) — ' +
          (SH.funnelIndisponivel && !f.eventsUnavailable
            ? 'mantendo os últimos números bons abaixo; '
            : 'os números podem estar incompletos e isso não significa ausência de coleta; ') +
          (SH.funilSalvoEm ? 'mostrando o último dado bom salvo às ' + dataHora(SH.funilSalvoEm) + '; ' : '') + 'a atualização automática tenta de novo em 1 minuto. Os leads abaixo continuam reais.'
        : coletando
          ? 'Eventos do site contam a partir de ' + dataHora(f.eventsStartedAt) + '; antes disso só há leads. ' +
            'Período: ' + rotuloPeriodoDados(f.periodo, f.startDate || (f.series && f.series[0] && f.series[0].date), f.endDate) + '. Site/página: ' + ROTULO_SITE[site] + '.'
          : 'Ainda sem eventos — a coleta começa quando o site atualizado entrar no ar. Por enquanto, só os leads abaixo são reais.';
    }
    renderAnalytics(f);
    var linhas = f.rows.filter(function (r) { return codigo === 'todos' || r.code === codigo; });
    var anteriores = (f.previous.rows || []).filter(function (r) { return codigo === 'todos' || r.code === codigo; });
    var soma = function (rows, campo) { return rows.reduce(function (s, r) { return s + (r[campo] || 0); }, 0); };
    var visitas = soma(linhas, 'pageview'), simulacoes = soma(linhas, 'simulation'), cliques = soma(linhas, 'whatsapp_click');
    var visitasAnt = soma(anteriores, 'pageview'), simulacoesAnt = soma(anteriores, 'simulation'), cliquesAnt = soma(anteriores, 'whatsapp_click');
    var leads = leadsNoPeriodo(f.startDate, f.endDate, codigo, site);
    var leadsAnt = f.previousStartDate
      ? leadsNoPeriodo(f.previousStartDate, f.previousEndDate, codigo, site) : [];
    // Variação de eventos só vale se a coleta já existia no período anterior inteiro.
    var baseEventos = coletando && !!f.previousStartDate &&
      String(f.eventsStartedAt).slice(0, 10) <= f.previousStartDate;
    var conversao = visitas > 0 ? leads.length / visitas * 100 : null;
    var conversaoAnt = visitasAnt > 0 ? leadsAnt.length / visitasAnt * 100 : null;

    var card = function (icone, titulo, valor, sub) {
      return '<div class="col-lg col-md-4 col-6"><div class="card card-custom h-100 sh-card-resumo">' +
        '<div class="small text-muted"><i class="bi ' + icone + ' me-1"></i>' + titulo + '</div>' +
        '<div class="sh-card-valor">' + valor + '</div><div class="small">' + sub + '</div></div></div>';
    };
    el('shCards').innerHTML =
      card('bi-eye', 'Visitas', coletando ? visitas : '—', coletando ? variacao(visitas, visitasAnt, baseEventos) : '<span class="text-muted">coleta não começou</span>') +
      card('bi-calculator', 'Simulações', coletando ? simulacoes : '—', coletando ? variacao(simulacoes, simulacoesAnt, baseEventos) : '<span class="text-muted">coleta não começou</span>') +
      card('bi-whatsapp', 'Cliques WhatsApp', coletando ? cliques : '—', coletando ? variacao(cliques, cliquesAnt, baseEventos) : '<span class="text-muted">coleta não começou</span>') +
      card('bi-people', 'Leads', leads.length, variacao(leads.length, leadsAnt.length, true)) +
      card('bi-percent', 'Conversão geral', conversao === null ? '—' : conversao.toFixed(1).replace('.', ',') + '%',
        conversao === null || conversaoAnt === null ? '<span class="text-muted">sem base anterior</span>'
          : variacao(conversao, conversaoAnt, baseEventos));

    // Gráfico de funil + taxas entre etapas
    var semEventos = !coletando
      ? 'Ainda sem eventos — a coleta começa com o site atualizado no ar.'
      : (visitas + simulacoes + cliques === 0 ? 'Sem eventos no período/filtro escolhido.' : null);
    if (semEventos) {
      mostrarVazio('shFunilChart', 'shFunilVazio', semEventos);
      el('shFunilTaxas').innerHTML = leads.length
        ? 'Leads no período: <strong>' + leads.length + '</strong> (eventos ainda sem coleta).' : '';
    } else {
      mostrarVazio('shFunilChart', 'shFunilVazio', null);
      desenharGrafico('shFunilChart', {
        type: 'bar',
        data: {
          labels: ['Visitas', 'Simulações', 'Cliques WhatsApp', 'Leads'],
          datasets: [{ label: 'Quantidade', data: [visitas, simulacoes, cliques, leads.length], backgroundColor: ['#0057b8', '#29a3e8', '#f26522', '#00a381'], borderRadius: 8, maxBarThickness: 44 }],
        },
        options: {
          indexAxis: 'y', responsive: true, maintainAspectRatio: false,
          plugins: { legend: { display: false }, tooltip: TOOLTIP },
          scales: { x: Object.assign({ beginAtZero: true }, eixo()), y: { grid: { display: false }, ticks: { color: corTick(), font: { size: 11, weight: '600' } } } },
        },
      });
      el('shFunilTaxas').innerHTML =
        'Visita → simulação: <strong>' + pct(simulacoes, visitas) + '</strong> · ' +
        'Simulação → clique: <strong>' + pct(cliques, simulacoes) + '</strong> · ' +
        'Clique → lead: <strong>' + pct(leads.length, cliques) + '</strong> · ' +
        'Visita → lead: <strong>' + pct(leads.length, visitas) + '</strong>';
    }

    // Série diária
    if (semEventos && !leads.length) {
      mostrarVazio('shSerieChart', 'shSerieVazio', semEventos);
    } else {
      mostrarVazio('shSerieChart', 'shSerieVazio', null);
      var datasSerie = (f.series || []).map(function (s) { return s.date; })
        .concat(leads.map(function (l) { return aberturaIsoLead(l).slice(0, 10); }))
        .filter(Boolean).sort();
      var inicioSerie = f.startDate || datasSerie[0] || f.endDate;
      var totalDias = Math.round((Date.parse(f.endDate + 'T12:00:00') - Date.parse(inicioSerie + 'T12:00:00')) / 86400000) + 1;
      var porMes = totalDias > 366;
      var chaveData = function (dia) { return porMes ? dia.slice(0, 7) + '-01' : dia; };
      var dias = [];
      if (porMes) {
        var cursor = inicioSerie.slice(0, 7) + '-01';
        while (cursor <= f.endDate) {
          dias.push(cursor);
          var partes = cursor.split('-').map(Number);
          var prox = new Date(Date.UTC(partes[0], partes[1], 1));
          cursor = prox.toISOString().slice(0, 10);
        }
      } else {
        for (var d = new Date(inicioSerie + 'T00:00:00Z'); d.toISOString().slice(0, 10) <= f.endDate; d.setUTCDate(d.getUTCDate() + 1)) {
          dias.push(d.toISOString().slice(0, 10));
        }
      }
      var porDia = {};
      dias.forEach(function (dia) { porDia[dia] = { pageview: 0, simulation: 0, whatsapp_click: 0, leads: 0 }; });
      (f.series || []).forEach(function (s) {
        if (codigo !== 'todos' && s.code !== codigo) return;
        var chave = chaveData(s.date);
        if (!porDia[chave]) return;
        porDia[chave].pageview += s.pageview || 0;
        porDia[chave].simulation += s.simulation || 0;
        porDia[chave].whatsapp_click += s.whatsapp_click || 0;
      });
      leads.forEach(function (l) {
        var chave = chaveData(aberturaIsoLead(l).slice(0, 10));
        if (porDia[chave]) porDia[chave].leads++;
      });
      var serie = function (campo, rotulo, cor) {
        return { label: rotulo, data: dias.map(function (dia) { return porDia[dia][campo]; }), borderColor: cor, backgroundColor: cor, tension: 0.3, pointRadius: dias.length > 31 ? 0 : 3, fill: false };
      };
      desenharGrafico('shSerieChart', {
        type: 'line',
        data: {
          labels: dias.map(function (dia) { return porMes ? dia.slice(5, 7) + '/' + dia.slice(0, 4) : dia.slice(8, 10) + '/' + dia.slice(5, 7); }),
          datasets: [serie('pageview', 'Visitas', '#0057b8'), serie('simulation', 'Simulações', '#29a3e8'),
            serie('whatsapp_click', 'Cliques WhatsApp', '#f26522'), serie('leads', 'Leads', '#00a381')],
        },
        options: {
          responsive: true, maintainAspectRatio: false, interaction: { mode: 'index', intersect: false },
          plugins: { legend: legenda(), tooltip: TOOLTIP },
          scales: { y: Object.assign({ beginAtZero: true }, eixo()), x: { grid: { display: false }, ticks: { color: corTick(), maxTicksLimit: 10 } } },
        },
      });
    }

    // Comparativo por código (tabela sempre completa; filtro destaca a linha)
    var leadsPorCodigo = {};
    CODIGOS.forEach(function (c) { leadsPorCodigo[c] = leadsNoPeriodo(f.startDate, f.endDate, c, site).length; });
    var tbody = el('shCampanhaTabela').querySelector('tbody');
    tbody.innerHTML = f.rows.map(function (r) {
      var destaque = codigo !== 'todos' && r.code === codigo ? ' class="table-active fw-bold"' : '';
      var ev = function (v) { return coletando ? v : '—'; };
      return '<tr' + destaque + '><td>' + esc(ROTULO_CODIGO[r.code]) + '</td><td>' + ev(r.pageview) + '</td><td>' +
        ev(r.simulation) + '</td><td>' + ev(r.whatsapp_click) + '</td><td>' + leadsPorCodigo[r.code] + '</td><td>' +
        (coletando ? pct(r.simulation, r.pageview) : '—') + '</td><td>' +
        (coletando ? pct(leadsPorCodigo[r.code], r.whatsapp_click) : '—') + '</td></tr>';
    }).join('');
    var totalLeads = CODIGOS.reduce(function (s, c) { return s + leadsPorCodigo[c]; }, 0);
    if (!coletando && !totalLeads) {
      mostrarVazio('shCampanhaChart', 'shCampanhaVazio', 'Ainda sem eventos nem leads no período — nada para comparar ainda.');
    } else {
      mostrarVazio('shCampanhaChart', 'shCampanhaVazio', null);
      desenharGrafico('shCampanhaChart', {
        data: {
          labels: CODIGOS.map(function (c) { return ROTULO_CODIGO[c]; }),
          datasets: [
            { type: 'bar', label: 'Leads', data: CODIGOS.map(function (c) { return leadsPorCodigo[c]; }), backgroundColor: '#0057b8', hoverBackgroundColor: '#f26522', borderRadius: 8, maxBarThickness: 40, yAxisID: 'y' },
            { type: 'line', label: 'Conversão lead/visita (%)', data: f.rows.map(function (r) { return coletando && r.pageview > 0 ? +(leadsPorCodigo[r.code] / r.pageview * 100).toFixed(1) : null; }), borderColor: '#f26522', backgroundColor: '#f26522', tension: 0.3, yAxisID: 'y1', spanGaps: false },
          ],
        },
        options: {
          responsive: true, maintainAspectRatio: false,
          plugins: { legend: legenda(), tooltip: TOOLTIP },
          scales: {
            y: Object.assign({ beginAtZero: true, title: { display: true, text: 'Leads' } }, eixo()),
            y1: { beginAtZero: true, position: 'right', grid: { drawOnChartArea: false }, ticks: { color: '#f26522' }, title: { display: true, text: '% lead/visita' } },
            x: { grid: { display: false }, ticks: { color: corTick(), font: { weight: '600' } } },
          },
        },
      });
    }

    // Recortes dos leads (período + código aplicados)
    var contar = function (fn) {
      var c = {};
      leads.forEach(function (l) { var k = fn(l); c[k] = (c[k] || 0) + 1; });
      return c;
    };
    var vazioLeads = 'Sem leads do site no período/filtro escolhido.';
    graficoRosca('shLeadsCodigoChart', 'shLeadsCodigoVazio',
      contar(function (l) { return ROTULO_CODIGO[codigoDoLead(l)]; }), vazioLeads);
    graficoBarras('shLeadsCidadeChart', 'shLeadsCidadeVazio',
      contar(function (l) { return (l.cidade || 'Não informado') + (l.uf ? '/' + l.uf : ''); }), vazioLeads, 8);
    graficoRosca('shLeadsModalidadeChart', 'shLeadsModalidadeVazio',
      contar(modalidadeDoLead), vazioLeads);
    graficoBarras('shLeadsStatusChart', 'shLeadsStatusVazio',
      contar(function (l) { return l.status || 'Sem status'; }), vazioLeads, 8);
    renderInsightsSite(f, leads);
  }

  // Opções 6-8: cidades, horários e lead quente (dados consentidos).
  function renderInsightsSite(f, leads) {
    var telefones={}, duplicateLeads=0;
    (leads||[]).forEach(function(l){var t=String(l.telefone||'').replace(/\D/g,'');if(t){if(telefones[t])duplicateLeads++;telefones[t]=1;}});
    var cidadesEl = el('shCidadesRanking');
    if (cidadesEl) {
      var porCidade = {};
      ((f.cities && f.cities.rows) || []).forEach(function (r) {
        porCidade[r.city] = { city: r.city, pageview: r.pageview || 0, simulation: r.simulation || 0, whatsapp_click: r.whatsapp_click || 0, leads: 0 };
      });
      (leads || []).forEach(function (l) {
        var cidade = (l.cidade || '') + (l.uf ? '/' + l.uf : '');
        if (!cidade) return;
        var item = porCidade[cidade] || (porCidade[cidade] = { city: cidade, pageview: 0, simulation: 0, whatsapp_click: 0, leads: 0 });
        item.leads++;
      });
      var cidades = Object.values(porCidade).sort(function (a, b) {
        return (b.whatsapp_click + b.simulation + b.leads) - (a.whatsapp_click + a.simulation + a.leads);
      }).slice(0, 10);
      cidadesEl.innerHTML = cidades.length
        ? '<div class="table-responsive"><table class="table table-sm"><thead><tr><th>Cidade</th><th>Visitas</th><th>Simul.</th><th>WhatsApp</th><th>Leads</th></tr></thead><tbody>' +
          cidades.map(function (r) { return '<tr><td>' + esc(r.city) + '</td><td>' + r.pageview + '</td><td>' + r.simulation + '</td><td>' + r.whatsapp_click + '</td><td>' + r.leads + '</td></tr>'; }).join('') +
          '</tbody></table></div><p class="small text-muted mb-0">Cidade do evento só entra quando o visitante informa na simulação e aceita cookies; histórico antigo sem cidade não é inventado.</p>'
        : '<p class="text-muted small mb-0">Sem cidade coletada ainda. A coleta consentida começa quando o site atualizado entrar no ar; leads do formulário aparecem aqui pela cidade informada.</p>';
    }
    var horasEl = el('shHorariosRanking');
    if (horasEl) {
      var horas = ((f.hours && f.hours.rows) || []).filter(function (r) { return r.pageview || r.simulation || r.whatsapp_click; })
        .sort(function (a, b) { return b.whatsapp_click - a.whatsapp_click || b.simulation - a.simulation; }).slice(0, 8);
      var melhor = f.hours && f.hours.bestHour;
      horasEl.innerHTML = horas.length
        ? (melhor ? '<p class="small mb-2">Melhor hora: <strong>' + esc(melhor.label) + '</strong> (America/Fortaleza), ' + melhor.whatsapp_click + ' clique(s) WhatsApp.</p>' : '') +
          '<div class="table-responsive"><table class="table table-sm"><thead><tr><th>Hora</th><th>Visitas</th><th>Simul.</th><th>WhatsApp</th><th>Conv.</th></tr></thead><tbody>' +
          horas.map(function (r) { return '<tr><td>' + esc(r.label) + '</td><td>' + r.pageview + '</td><td>' + r.simulation + '</td><td>' + r.whatsapp_click + '</td><td>' + (r.conversionRate === null ? '—' : String(r.conversionRate).replace('.', ',') + '%') + '</td></tr>'; }).join('') +
          '</tbody></table></div><p class="small text-muted mb-0">Conversas Meta são diárias na API atual, sem hora; horário aqui é do site.</p>'
        : '<p class="text-muted small mb-0">Sem eventos por hora no período.</p>';
    }
    var quenteEl = el('shLeadQuente');
    if (quenteEl) {
      var quentes = f.hotLeads || [];
      quenteEl.innerHTML = quentes.length
        ? '<div class="table-responsive"><table class="table table-sm"><thead><tr><th>Quando</th><th>Código</th><th>Cidade</th></tr></thead><tbody>' +
          quentes.map(function (r) { return '<tr><td>' + dataHoraCurta(r.whatsappAt) + '</td><td><span class="badge bg-danger">🔥 ' + esc(r.code || 'organico') + '</span></td><td>' + esc(r.city || 'Não informada') + '</td></tr>'; }).join('') +
          '</tbody></table></div><p class="small text-muted mb-0">Simulou e clicou WhatsApp na mesma sessão anônima. Sem nome/telefone aqui; lead identificado fica na aba Leads.</p>'
        : '<p class="text-muted small mb-0">Nenhum visitante simulou e clicou WhatsApp na mesma sessão no período.</p>';
    }
    var extrasEl=el('shMetricasExtras');
    if(extrasEl){
      var x=f.extraMetrics||{}, c=x.cookie||{}, fm=x.form||{}, t=x.timeToLead||{}, ret=x.returning||{};
      var fmtSec=function(v){return v===null||v===undefined?'—':(v<60?v+'s':Math.floor(v/60)+'min '+(v%60)+'s');};
      var lista=function(rows){return rows&&rows.length?rows.map(function(r){return esc(r.value)+': <strong>'+r.count+'</strong>';}).join(' · '):'sem dados ainda';};
      extrasEl.innerHTML='<div class="row g-3 small">'+
       '<div class="col-md-4"><strong>Cookies</strong><br>Viram: '+ (c.view||0)+' · Aceitaram: '+(c.accept||0)+' · Recusaram: '+(c.reject||0)+' · Ignoraram: '+(c.ignore||0)+'<br>Aceite: <strong>'+(c.acceptRate===null||c.acceptRate===undefined?'—':String(c.acceptRate).replace('.',',')+'%')+'</strong><br><span class="text-muted">Contagem agregada, sem identificador antes do aceite.</span></div>'+
       '<div class="col-md-4"><strong>Formulário</strong><br>Visitas: '+(fm.visits||0)+' → começaram: '+(fm.start||0)+' → enviaram: '+(fm.submit||0)+'<br>Começou: '+(fm.startRate==null?'—':String(fm.startRate).replace('.',',')+'%')+' · Enviou de quem começou: '+(fm.submitRate==null?'—':String(fm.submitRate).replace('.',',')+'%')+'</div>'+
       '<div class="col-md-4"><strong>Tempo até lead</strong><br>Mediana: '+fmtSec(t.medianSec)+' · Média: '+fmtSec(t.avgSec)+' · Amostras: '+(t.samples||0)+'<br><strong>Visitante que voltou:</strong> '+(ret.returning||0)+' de '+(ret.visitors||0)+' ('+(ret.rate==null?'—':String(ret.rate).replace('.',',')+'%')+')</div>'+
       '<div class="col-md-6"><strong>Botões mais clicados</strong><br>'+lista(x.buttons)+'</div>'+
       '<div class="col-md-6"><strong>Lead por origem / página</strong><br>'+lista(x.leadOrigin)+'<br>'+lista(x.leadPages)+'</div>'+
       '<div class="col-md-6"><strong>Lead por horário (Fortaleza)</strong><br>'+lista(x.leadHours)+'</div>'+
       '<div class="col-md-6"><strong>Lead por cidade</strong><br>'+lista(x.leadCities)+'</div></div>'+
       '<div class="row g-2 mt-2"><div class="col-md-8"><strong>Mapa de cliques:</strong> '+lista(x.heatmap)+'<br><strong>Erros formulário:</strong> '+lista(x.formErrors)+' · Abandonos: '+(x.formAbandon||0)+'<br><strong>Rolagem:</strong> '+lista(x.scroll)+' · Prova/benefícios vistos: '+(x.proofViews||0)+'<br><strong>A/B headline:</strong> visitas '+lista(x.ab&&x.ab.views)+' · envios '+lista(x.ab&&x.ab.submits)+'<br><strong>Aparelhos:</strong> '+((x.devices||[]).map(function(d){return d.device+' '+d.submits+'/'+d.visits;}).join(' · '))+'</div>'+
       '<div class="col-12"><strong>Velocidade média:</strong> '+((x.speed&&x.speed.avgMs)||'—')+' ms ('+((x.speed&&x.speed.samples)||0)+' amostras) · <strong>Origem detalhada lead:</strong> '+lista(x.leadReferrers)+' · UTM: '+lista(x.leadUtm)+'<br><strong>Leads duplicados no período:</strong> '+duplicateLeads+' · <strong>GA4:</strong> coleta só com consentimento (se configurado no site) · <strong>Search Console:</strong> preparado, aguardando credencial/conexão do Google para exibir consultas reais.<br><span class="text-muted">Previsão de gasto, meta de custo e sugestão de verba ficam na aba Campanhas Meta, somente leitura, sem escrever no Meta.</span></div>'+
       '<div class="col-md-4"><strong>Automações (desligadas por padrão)</strong><br><label><input type="checkbox" id="shAutoLead"' + (automacaoCache && automacaoCache.leadAlert ? ' checked' : '') + '> Alerta de lead novo</label><br><label><input type="checkbox" id="shAutoFollow"' + (automacaoCache && automacaoCache.followup ? ' checked' : '') + '> Follow-up configurável</label> <select id="shAutoHours"><option' + (automacaoCache && automacaoCache.followupHours === 2 ? ' selected' : '') + '>2</option><option' + (automacaoCache && automacaoCache.followupHours === 6 ? ' selected' : '') + '>6</option><option' + (automacaoCache && automacaoCache.followupHours === 12 ? ' selected' : '') + '>12</option><option' + (!automacaoCache || automacaoCache.followupHours === 24 ? ' selected' : '') + '>24</option><option' + (automacaoCache && automacaoCache.followupHours === 48 ? ' selected' : '') + '>48</option></select>h<br><label><input type="checkbox" id="shAutoDaily"' + (automacaoCache && automacaoCache.dailySummary ? ' checked' : '') + '> Resumo diário 9h</label><br><label><input type="checkbox" id="shAutoWeekly"' + (automacaoCache && automacaoCache.weeklyReport ? ' checked' : '') + '> Relatório semanal seg 9h</label><br><label><input type="checkbox" id="shAutoAB"' + (!automacaoCache || automacaoCache.abEnabled !== false ? ' checked' : '') + '> Teste A/B headline</label><br><button class="btn btn-sm btn-primary mt-1" id="shAutoSave">Salvar automações</button><div class="text-muted" id="shAutoMsg">Salvar não dispara mensagens; envio depende de segredo/infraestrutura.</div></div></div>'+
       '<p class="small text-muted mt-2 mb-0">Clique Meta → visita, lead → conversa/proposta/venda e custo por proposta/venda ficam na aba Campanhas Meta. Novas métricas contam a partir da publicação.</p>';
      ligarAutomacoes();
    }
  }
  function ligarAutomacoes() {
    var btn = el('shAutoSave');
    if (!btn || btn.getAttribute('data-ligado') === '1') return;
    btn.setAttribute('data-ligado', '1');
    if (!automacaoCache) {
      apiAdmin({ action: 'getAutomation' }).then(function (dados) {
        automacaoCache = dados.automation || {};
        var mapa = { shAutoLead: 'leadAlert', shAutoFollow: 'followup', shAutoDaily: 'dailySummary', shAutoWeekly: 'weeklyReport', shAutoAB: 'abEnabled' };
        Object.keys(mapa).forEach(function (id) { var c = el(id); if (c) c.checked = automacaoCache[mapa[id]] === true; });
        var horas = el('shAutoHours'); if (horas && automacaoCache.followupHours) horas.value = String(automacaoCache.followupHours);
      }).catch(function (e) { var m = el('shAutoMsg'); if (m) m.textContent = 'Não consegui carregar as automações salvas: ' + e.message; });
    }
    btn.addEventListener('click', function () {
      var automation = {
        leadAlert: !!(el('shAutoLead') || {}).checked,
        followup: !!(el('shAutoFollow') || {}).checked,
        followupHours: parseInt((el('shAutoHours') || {}).value, 10) || 24,
        dailySummary: !!(el('shAutoDaily') || {}).checked,
        weeklyReport: !!(el('shAutoWeekly') || {}).checked,
        abEnabled: !!(el('shAutoAB') || {}).checked,
      };
      btn.disabled = true;
      apiAdmin({ action: 'saveAutomation', automation: automation }).then(function (dados) {
        automacaoCache = dados.automation || automation;
        var m = el('shAutoMsg'); if (m) m.textContent = dados.note || 'Automações salvas.';
      }).catch(function (e) {
        var m = el('shAutoMsg'); if (m) m.textContent = 'Não foi possível salvar: ' + e.message;
      }).then(function () { btn.disabled = false; });
    });
  }

  // ---------- visão estilo Vercel Analytics ----------
  function nomePais(codigo) {
    if (!codigo || codigo === '—') return '—';
    try {
      var nome = new Intl.DisplayNames(['pt-BR'], { type: 'region' }).of(codigo);
      return nome ? nome + ' (' + codigo + ')' : codigo;
    } catch (e) { return codigo; }
  }
  function renderDimensao(id, linhas, formatar) {
    var alvo = el(id);
    if (!alvo) return;
    if (!linhas || !linhas.length) {
      alvo.innerHTML = '<p class="text-muted small mb-0">Ainda sem dados — a coleta começa com o site atualizado no ar.</p>';
      return;
    }
    alvo.innerHTML = linhas.map(function (r) {
      var rotulo = formatar ? formatar(r) : r.value;
      return '<div class="sh-dim-linha"><div class="sh-dim-barra" style="width:' + Math.min(100, r.pct) + '%"></div>' +
        '<div class="sh-dim-conteudo"><span class="sh-dim-valor" title="' + esc(rotulo) + '">' + esc(rotulo) + '</span>' +
        '<span><strong>' + r.visitors + '</strong> <span class="text-muted">' +
        String(r.pct).replace('.', ',') + '%</span></span></div></div>';
    }).join('');
  }
  function renderAnalytics(f) {
    var a = f.analytics;
    var coletando = !!f.eventsStartedAt;
    el('shOnlineAgora').textContent = coletando && a && a.onlineNow !== null && a.onlineNow !== undefined ? a.onlineNow : '—';
    var card = function (titulo, valor, sub) {
      return '<div class="col-lg-4 col-md-4 col-6"><div class="card card-custom h-100 sh-card-resumo">' +
        '<div class="small text-muted">' + titulo + '</div><div class="sh-card-valor">' + valor +
        '</div><div class="small">' + sub + '</div></div></div>';
    };
    if (!coletando || !a) {
      el('shVercelCards').innerHTML =
        card('Visitors', '—', '<span class="text-muted">coleta não começou</span>') +
        card('Page Views', '—', '<span class="text-muted">coleta não começou</span>') +
        card('Bounce Rate', '—', '<span class="text-muted">coleta não começou</span>');
      mostrarVazio('shVisitorsChart', 'shVisitorsVazio', 'Ainda sem eventos — a coleta começa com o site atualizado no ar.');
      ['shDimPages', 'shDimReferrers', 'shDimUtm', 'shDimCountries', 'shDimDevices', 'shDimBrowsers', 'shDimOs']
        .forEach(function (id) { renderDimensao(id, []); });
      return;
    }
    var baseValida = !!f.previousStartDate &&
      String(f.eventsStartedAt).slice(0, 10) <= f.previousStartDate;
    el('shVercelCards').innerHTML =
      card('Visitors', a.visitors, variacao(a.visitors, a.previous.visitors, baseValida)) +
      card('Page Views', a.pageViews, variacao(a.pageViews, a.previous.pageViews, baseValida)) +
      card('Bounce Rate', a.bounceRate === null ? '—' : String(a.bounceRate).replace('.', ',') + '%',
        a.bounceRate === null || a.previous.bounceRate === null
          ? '<span class="text-muted">sem base anterior</span>'
          : variacao(a.bounceRate, a.previous.bounceRate, baseValida));
    if (!a.series.length) {
      mostrarVazio('shVisitorsChart', 'shVisitorsVazio', 'Sem visitas no período/filtro escolhido.');
    } else {
      mostrarVazio('shVisitorsChart', 'shVisitorsVazio', null);
      var rotuloBucket = function (b) {
        return b.length > 10 ? b.slice(11, 13) + 'h' : b.slice(8, 10) + '/' + b.slice(5, 7);
      };
      desenharGrafico('shVisitorsChart', {
        type: 'line',
        data: {
          labels: a.series.map(function (x) { return rotuloBucket(x.bucket); }),
          datasets: [
            { label: 'Visitors', data: a.series.map(function (x) { return x.visitors; }), borderColor: '#0057b8', backgroundColor: 'rgba(0,87,184,.18)', fill: true, tension: 0.35, pointRadius: a.series.length > 31 ? 0 : 3 },
            { label: 'Page Views', data: a.series.map(function (x) { return x.pageViews; }), borderColor: '#f26522', backgroundColor: 'rgba(242,101,34,.14)', fill: true, tension: 0.35, pointRadius: a.series.length > 31 ? 0 : 3 },
          ],
        },
        options: {
          responsive: true, maintainAspectRatio: false, interaction: { mode: 'index', intersect: false },
          plugins: { legend: legenda(), tooltip: TOOLTIP },
          scales: { y: Object.assign({ beginAtZero: true }, eixo()), x: { grid: { display: false }, ticks: { color: corTick(), maxTicksLimit: 10 } } },
        },
      });
    }
    renderDimensao('shDimPages', a.dimensions.pages);
    renderDimensao('shDimReferrers', a.dimensions.referrers);
    renderDimensao('shDimUtm', a.dimensions.utm, function (r) { return r.param + ': ' + r.value; });
    renderDimensao('shDimCountries', a.dimensions.countries, function (r) { return nomePais(r.value); });
    renderDimensao('shDimDevices', a.dimensions.devices);
    renderDimensao('shDimBrowsers', a.dimensions.browsers);
    renderDimensao('shDimOs', a.dimensions.os);
  }

  function renderLeadsRecentes() {
    var leads = leadsDoSite(siteSelecionado()).slice()
      .sort(function (a, b) { return aberturaIsoLead(b).localeCompare(aberturaIsoLead(a)); })
      .slice(0, 15);
    if (!leads.length) {
      el('shLeadsRecentes').innerHTML = '<p class="text-muted small mb-0">Nenhum lead neste site/página ainda. Eles aparecem aqui e na aba Leads quando o formulário enviar.</p>';
      return;
    }
    var mascara = typeof _maskPhone === 'function' ? _maskPhone : function (p) { return p ? '****' + String(p).slice(-4) : '—'; };
    el('shLeadsRecentes').innerHTML =
      '<div class="table-responsive"><table class="table table-sm align-middle"><thead><tr>' +
      '<th>Data</th><th>Nome</th><th>Cidade/UF</th><th>Modalidade</th><th>Código</th><th>Telefone</th><th>Status</th></tr></thead><tbody>' +
      leads.map(function (l) {
        return '<tr><td>' + dataHora(aberturaIsoLead(l)) + '</td><td>' + esc(l.nome || '—') + '</td><td>' +
          esc((l.cidade || '—') + (l.uf ? '/' + l.uf : '')) + '</td><td>' + esc(modalidadeDoLead(l)) + '</td><td>' +
          esc(ROTULO_CODIGO[codigoDoLead(l)]) + '</td><td>' + esc(mascara(l.telefone)) + '</td><td>' + esc(l.status || '—') + '</td></tr>';
      }).join('') + '</tbody></table></div>';
  }


  // ---------- campanhas Meta (somente leitura) ----------
  function leadsComCodigoNoPeriodo(inicio, fim, resetAt) {
    // Cruzamento com o CRM: leads com codigo de anuncio no periodo.
    // Proposta/venda usam o status ATUAL do lead (o CRM nao guarda a data
    // da mudanca de status) — rotulado na tela como limitacao.
    var porCodigo = {};
    leadsAtuais().forEach(function (l) {
      var codigo = String(l.codigoAnuncio || '').trim().toUpperCase();
      if (['SM1', 'OF1', 'NT1', 'CALC1', 'RMKT1', 'LEAD1', 'SITE1'].indexOf(codigo) < 0) return;
      if (!leadDoSiteSelecionado(l)) return;
      var abertura = aberturaIsoLead(l);
      var dia = abertura.slice(0, 10);
      if (!dia || (inicio && dia < inicio) || (fim && dia > fim)) return;
      // Custo por lead pós-corte: lead aberto antes do zeramento não entra
      // no cruzamento (o lead em si nunca é apagado, só sai desta conta).
      if (resetAt && abertura <= resetAt) return;
      var item = porCodigo[codigo] || (porCodigo[codigo] = { leads: 0, propostas: 0, vendas: 0 });
      item.leads++;
      var status = String(l.status || '');
      if (['Em Negociação', 'Proposta enviada', 'Em análise', 'Documentação pendente', 'Negociação'].indexOf(status) >= 0) item.propostas++;
      if (['Convertido', 'Implantado', 'Vendido'].indexOf(status) >= 0) item.vendas++;
    });
    return porCodigo;
  }

  // Conta selecionada no seletor: 'todas' soma os portfólios (lead do CRM
  // contado uma única vez no funil/cruzamento); conta individual usa o
  // agregado dela. A seleção sobrevive à atualização automática.
  function metaDadosSelecionados() {
    var m = SH.meta;
    if (!m) return null;
    if (SH.metaConta !== 'todas') {
      var conta = (m.accounts || []).find(function (a) { return String(a.slot) === String(SH.metaConta); });
      if (conta) {
        return {
          conta: conta,
          totals: conta.totals || null, campaigns: conta.campaigns || [],
          codes: conta.codes || [], series: conta.series || [],
          previous: conta.previous || null, comparison: conta.comparison || null,
          ads: conta.ads || [], adsError: conta.adsError || null,
          fullFunnel: conta.fullFunnel || null,
          fullFunnelPrevious: conta.fullFunnelPrevious || null, insights: conta.insights || [],
          budgetSuggestions: conta.budgetSuggestions || [],
        };
      }
    }
    return {
      conta: null,
      totals: m.totals, campaigns: m.campaigns || [], codes: m.codes || [],
      series: m.series || [], previous: m.previous || null,
      comparison: m.comparison || null, ads: m.ads || [],
      adsError: m.adsError || null, fullFunnel: m.fullFunnel || null,
      fullFunnelPrevious: m.fullFunnelPrevious || null, insights: m.insights || [],
      budgetSuggestions: m.budgetSuggestions || [],
    };
  }

  function rotuloContaMeta(conta) { return metaRotuloConta(conta); }
  function metaRotuloConta(conta) {
    var nome = conta.name || ('Conta ' + conta.slot);
    var finalId = conta.accountId ? ' · final ' + String(conta.accountId).slice(-4) : '';
    return nome + finalId;
  }

  // Seletor Todas/cada conta renderizado com os dados (seleção em
  // SH.metaConta sobrevive à atualização automática de 1 min).
  function metaSeletorContasHtml() {
    var contas = (SH.meta && SH.meta.accounts) || [];
    var existe = SH.metaConta === 'todas' ||
      contas.some(function (a) { return String(a.slot) === String(SH.metaConta); });
    if (!existe) SH.metaConta = 'todas';
    var opcao = function (valor, rotulo) {
      return '<option value="' + valor + '"' +
        (String(SH.metaConta) === String(valor) ? ' selected' : '') + '>' + esc(rotulo) + '</option>';
    };
    return '<div class="row g-2 align-items-end mb-3"><div class="col-md-4 col-8">' +
      '<label for="shMetaConta">Conta de anúncios</label>' +
      '<select id="shMetaConta" class="form-select" onchange="siteHapvidaMetaConta(this.value)">' +
      opcao('todas', 'Todas as contas') +
      contas.map(function (a) {
        var estado = !a.configured ? ' (não conectada)' : a.error ? ' (erro)' : '';
        return opcao(a.slot, rotuloContaMeta(a) + estado);
      }).join('') + '</select></div></div>';
  }

  window.siteHapvidaMetaConta = function (valor) {
    SH.metaConta = valor;
    renderMeta();
  };
  window.siteHapvidaMetaContaMudou = function () {
    window.siteHapvidaMetaConta(el('shMetaConta').value);
  };
  window.siteHapvidaMetaOrdemCriativos = function () {
    SH.metaOrdemCriativos = el('shMetaOrdemCriativos').value;
    renderMeta();
  };

  // Instruções de conexão por conta (par de variáveis de cada portfólio).
  function metaInstrucoesConta(conta) {
    var sufixo = conta.slot > 1 ? '_' + conta.slot : '';
    return '<li><strong>' + esc(metaRotuloConta(conta)) + '</strong>: no Gerenciador de Negócios deste portfólio, ' +
      'crie um <strong>usuário do sistema</strong> com acesso à conta de anúncios e gere um token só de leitura ' +
      '<strong>ads_read</strong>; na Vercel (crm-recuperacao → Settings → Environment Variables → Production) cadastre ' +
      '<code>META_ADS_ACCESS_TOKEN' + sufixo + '</code> com o token e ' +
      '<code>META_AD_ACCOUNT_ID' + sufixo + '</code> com o número da conta (só números, sem <code>act_</code>); ' +
      'depois faça um redeploy. Faltando agora: ' + esc((conta.missing || []).join(', ')) + '.</li>';
  }

  function metaFmtComparativo(item, formatar) {
    if (!item || item.trend === 'sem-base') return '<span class="text-muted">sem base anterior</span>';
    if (item.trend === 'novo') return '<span style="color:#0a7d4f;font-weight:700;">novo</span> <span class="text-muted">vs. período anterior</span>';
    if (item.trend === 'igual' || !item.pct) return '<span class="text-muted">igual ao período anterior</span>';
    var cor = item.trend === 'melhor' ? '#0a7d4f' : item.trend === 'pior' ? '#c0392b' : 'inherit';
    var sinal = item.pct >= 0 ? '▲' : '▼';
    return '<span style="color:' + cor + ';font-weight:700;">' + sinal + ' ' +
      Math.abs(item.pct).toFixed(1).replace('.', ',') + '%</span> <span class="text-muted">(' +
      (item.diff >= 0 ? '+' : '−') + formatar(Math.abs(item.diff)) + ') vs. período anterior</span>';
  }


  function metaObjetivoCusto() {
    var lim = (SH.meta && SH.meta.thresholds) || {};
    var meta = Number(lim.costPerConversationMax);
    return Number.isFinite(meta) && meta > 0 ? meta : null;
  }
  function metaSeloCusto(custo, conversas) {
    var meta = metaObjetivoCusto();
    if (!meta) return '<span class="badge bg-secondary">sem meta</span>';
    if (!conversas || custo === null || custo === undefined) {
      return '<span class="badge bg-danger">sem conversa</span>';
    }
    return custo <= meta
      ? '<span class="badge bg-success">dentro da meta ' + moeda(meta) + '</span>'
      : '<span class="badge bg-danger">acima da meta ' + moeda(meta) + '</span>';
  }
  function metaCelulaCusto(custo, conversas) {
    var meta = metaObjetivoCusto();
    var cor = !conversas || custo === null || custo === undefined ? '#c0392b'
      : meta && custo <= meta ? '#0a7d4f' : meta ? '#c0392b' : 'inherit';
    return '<span style="color:' + cor + ';font-weight:700;">' +
      (custo === null || custo === undefined ? '—' : moeda(custo)) + '</span><br>' +
      metaSeloCusto(custo, conversas);
  }
  function metaDuracao(minutos) {
    if (minutos === null || minutos === undefined || !Number.isFinite(minutos)) return '—';
    if (minutos < 1) return 'menos de 1 min';
    if (minutos < 60) return Math.round(minutos) + ' min';
    if (minutos < 1440) {
      var h = Math.floor(minutos / 60), min = Math.round(minutos % 60);
      return h + 'h' + (min ? String(min).padStart(2, '0') : '');
    }
    return (minutos / 1440).toFixed(1).replace('.', ',') + ' dia(s)';
  }

  function renderMeta() {
    var alvo = el('shMetaConteudo');
    var m = SH.meta;
    if (!m) { alvo.innerHTML = '<p class="text-muted small">Carregando…</p>'; return; }
    var contas = m.accounts || [];
    if (!m.configured) {
      alvo.innerHTML = metaSeletorContasHtml() +
        '<div class="card card-custom"><h6 class="fw-bold mb-2"><i class="bi bi-plug me-2"></i>Meta Ads ainda não conectado</h6>' +
        '<p class="small">Para ver gasto, cliques e conversas das campanhas aqui, conecte cada portfólio (token de usuário do sistema é por portfólio). Nunca cole o token em chat nem em formulário — só na variável da Vercel.</p>' +
        '<ol class="small">' + contas.map(metaInstrucoesConta).join('') + '</ol>' +
        '<p class="small text-muted mb-0">Sem conexão, nenhum número é mostrado.</p></div>';
      return;
    }
    var dados = metaDadosSelecionados();
    var t = dados.totals;
    var numFmt = function (v) { return Number(v || 0).toLocaleString('pt-BR'); };
    var pctFmt = function (v) { return v === null || v === undefined ? '—' : v.toFixed(2).replace('.', ',') + '%'; };
    var moedaFmt = function (v) { return v === null || v === undefined ? '—' : moeda(v); };
    var comp = {};
    (dados.comparison || []).forEach(function (item) { comp[item.key] = item; });
    var card = function (icone, titulo, valor, sub, chaveComp, formatarDiff) {
      return '<div class="col-lg col-md-4 col-6"><div class="card card-custom h-100 sh-card-resumo">' +
        '<div class="small text-muted"><i class="bi ' + icone + ' me-1"></i>' + titulo + '</div>' +
        '<div class="sh-card-valor">' + valor + '</div><div class="small text-muted">' + sub + '</div>' +
        (chaveComp ? '<div class="small">' + metaFmtComparativo(comp[chaveComp], formatarDiff) + '</div>' : '') +
        '</div></div>';
    };

    var html = metaSeletorContasHtml() + '<p class="small text-muted">Período: ' + rotuloPeriodoDados(m.periodo, m.since, m.until) +
      (m.previousRange ? ' · anterior: ' + dataCurta(m.previousRange.since) + ' a ' + dataCurta(m.previousRange.until) : '') +
      ' · ' + (dados.conta ? esc(metaRotuloConta(dados.conta)) : 'todas as contas conectadas somadas') +
      ' · fonte: Meta Marketing API (somente leitura).' + (m.periodo === 'todos' ? ' <strong>Todos na Meta = máximo da conta</strong>; site/CRM contam da coleta/zeramento, por isso os inícios podem diferir e taxas cruzadas ficam —.' : '') + ' Conversas = conversas iniciadas após 7 dias sem mensagem.</p>';

    // Estado honesto de cada conta: pendente/erro não some atrás da conectada.
    contas.forEach(function (conta) {
      if (dados.conta && conta.slot !== dados.conta.slot) return;
      if (!conta.configured) {
        html += '<div class="alert alert-info small"><strong>' + esc(metaRotuloConta(conta)) +
          ' ainda não conectada.</strong> As contas conectadas seguem mostrando normalmente.' +
          '<ol class="mb-0 mt-1">' + metaInstrucoesConta(conta) + '</ol></div>';
      } else if (conta.error) {
        html += '<div class="alert alert-warning small"><strong>' + esc(metaRotuloConta(conta)) +
          ':</strong> ' + esc(conta.message || 'Não consegui consultar esta conta agora.') + '</div>';
      }
    });

    if (!t) {
      html += '<p class="text-muted small">Sem dados desta conta no período.</p>';
      alvo.innerHTML = html;
      return;
    }

    html += '<div class="row g-3 mb-3">' +
      card('bi-cash-stack', 'Gasto', moeda(t.spend), 'no período', 'spend', moeda) +
      card('bi-eye', 'Impressões', numFmt(t.impressions), 'CPM ' + moedaFmt(t.cpm), 'impressions', numFmt) +
      card('bi-cursor', 'Cliques', numFmt(t.clicks), 'CTR ' + pctFmt(t.ctr) + ' · CPC ' + moedaFmt(t.cpc), 'clicks', numFmt) +
      card('bi-chat-dots', 'Conversas iniciadas', numFmt(t.conversations), 'custo/conversa ' + moedaFmt(t.costPerConversation) + '<br>' + metaSeloCusto(t.costPerConversation, t.conversations), 'conversations', numFmt) +
      '</div>';

    // ---------- alertas automáticos + limiares ----------
    var alertas = (m.alerts || []).filter(function (a) {
      return !dados.conta || a.accountSlot === dados.conta.slot;
    });
    var lim = m.thresholds || {};
    var seloSeveridade = function (s) {
      return s === 'alta' ? '<span class="badge bg-danger">alta</span>'
        : s === 'media' ? '<span class="badge bg-warning text-dark">média</span>'
        : '<span class="badge bg-info text-dark">info</span>';
    };
    html += '<div class="card card-custom mb-3"><h6 class="fw-bold mb-2"><i class="bi bi-bell me-2"></i>Alertas automáticos</h6>' +
      (alertas.length
        ? alertas.map(function (a) {
            return '<div class="border rounded p-2 mb-2 small">' + seloSeveridade(a.severity) +
              ' <strong>' + esc(a.title) + '</strong>' +
              (a.accountName ? '<br><span class="text-muted">Conta de anúncios: <strong>' + esc(a.accountName) + '</strong></span>' : '') +
              '<br>' + esc(a.detail) +
              '<br><span class="text-muted">Sugestão: ' + esc(a.suggestion) + '</span></div>';
          }).join('')
        : '<p class="small mb-2"><span class="badge bg-success">tudo certo</span> Nenhum alerta no período com os limiares atuais.</p>') +
      '<details class="small"><summary class="fw-bold" style="cursor:pointer;">Limiares dos alertas (0 desliga a regra)</summary>' +
      '<div class="row g-2 mt-1" id="shMetaLimiares">' +
      [['spendNoConversation', 'Gasto sem conversa (R$)'],
       ['costPerConversationMax', 'Meta custo/conversa (R$)'],
       ['campaignSpendNoConversation', 'Gasto por campanha sem conversa (R$)'],
       ['ctrDropPct', 'Queda de CTR (%)'],
       ['conversationsDropPct', 'Queda de conversas (%)']].map(function (campo) {
        return '<div class="col-md-4 col-6"><label for="shLim_' + campo[0] + '">' + campo[1] + '</label>' +
          '<input type="number" min="0" step="any" class="form-control" id="shLim_' + campo[0] +
          '" value="' + esc(lim[campo[0]] !== undefined ? lim[campo[0]] : '') +
          '" oninput="siteHapvidaMetaLimiaresEditando()"></div>';
      }).join('') +
      '<div class="col-12 d-flex gap-2 flex-wrap"><button class="btn btn-primary btn-sm" onclick="siteHapvidaMetaSalvarLimiares()">Salvar limiares</button>' +
      '<button class="btn btn-outline-secondary btn-sm" onclick="siteHapvidaMetaLimiaresPadrao()">Restaurar padrão</button>' +
      '<span class="text-muted align-self-center">Padrão: R$ 30 sem conversa · meta R$ 20/conversa · R$ 20/campanha · queda de 30%. Verde = dentro da meta; vermelho = acima ou sem conversa.</span></div>' +
      '</div></details></div>';


    // ---------- sugestão de verba / qualidade / 1ª resposta / resumo ----------
    var sugestoesVerba = dados.budgetSuggestions || [];
    html += '<div class="card card-custom mb-3"><h6 class="fw-bold mb-2"><i class="bi bi-piggy-bank me-2"></i>Sugestão automática de verba</h6>' +
      (sugestoesVerba.length
        ? sugestoesVerba.map(function (sug) {
            return '<div class="alert alert-' + (sug.severity === 'alta' ? 'danger' : sug.severity === 'media' ? 'warning' : 'success') + ' small py-2 mb-2">' +
              '<strong>' + esc(sug.title) + '</strong><br>' + esc(sug.detail) +
              '<br><span class="text-muted">' + esc(sug.suggestion) + '</span></div>';
          }).join('')
        : '<p class="small text-muted mb-0">Sem sugestão segura neste período: falta uma entrega claramente melhor e outra claramente pior para comparar.</p>') +
      '<p class="small text-muted mb-0">Somente sugestão. O CRM não pausa campanha nem altera orçamento na Meta.</p></div>';

    var qualidade = m.leadQuality || [];
    html += '<div class="card card-custom mb-3"><h6 class="fw-bold mb-2"><i class="bi bi-gem me-2"></i>Qualidade do lead Meta por campanha/código</h6>' +
      '<p class="small text-muted">Só leads com código Meta (SITE1/menu e orgânico ficam no site, fora desta tabela). Triagem = saiu de “Novo” ou teve primeiro registro de atendimento; proposta/implantado pelo status atual + histórico; sumiu/perdido só quando o status foi marcado assim — silêncio não é contado como perda.</p>' +
      '<div class="table-responsive"><table class="table table-sm align-middle"><thead><tr><th>Código</th><th>Leads</th><th>Responderam triagem</th><th>Chegaram a proposta</th><th>Implantados</th><th>Sumiram/perdidos</th><th>Aguardando triagem</th></tr></thead><tbody>' +
      qualidade.map(function (q) {
        var celula = function (n, taxa) {
          return n + (taxa === null || taxa === undefined ? '' : ' <span class="text-muted">(' + taxa.toFixed(1).replace('.', ',') + '%)</span>');
        };
        return '<tr><td><strong>' + esc(q.code === 'organico' ? 'Orgânico' : q.code) + '</strong></td><td>' + q.leads +
          '</td><td>' + celula(q.triagem, q.rates && q.rates.triagem) +
          '</td><td>' + celula(q.proposta, q.rates && q.rates.proposta) +
          '</td><td>' + celula(q.implantado, q.rates && q.rates.implantado) +
          '</td><td>' + celula(q.sumiuPerdido, q.rates && q.rates.sumiuPerdido) +
          '</td><td>' + q.aguardandoTriagem + '</td></tr>';
      }).join('') + '</tbody></table></div></div>';

    var primeira = m.firstResponse || {};
    html += '<div class="card card-custom mb-3"><h6 class="fw-bold mb-2"><i class="bi bi-stopwatch me-2"></i>Tempo de primeira resposta</h6>' +
      (primeira.measured
        ? '<div class="row g-3 mb-2">' +
          '<div class="col-md-3 col-6"><div class="small text-muted">Mediana</div><div class="sh-card-valor">' + metaDuracao(primeira.medianMinutes) + '</div></div>' +
          '<div class="col-md-3 col-6"><div class="small text-muted">Média</div><div class="sh-card-valor">' + metaDuracao(primeira.averageMinutes) + '</div></div>' +
          '<div class="col-md-3 col-6"><div class="small text-muted">Até 5 min</div><div class="sh-card-valor">' + pctFmt(primeira.within5MinutesPct) + '</div></div>' +
          '<div class="col-md-3 col-6"><div class="small text-muted">Até 30 min</div><div class="sh-card-valor">' + pctFmt(primeira.within30MinutesPct) + '</div></div></div>' +
          '<p class="small mb-1">Amostra: ' + primeira.measured + ' de ' + primeira.total + ' lead(s) do site com registro; ' +
          primeira.withoutRecord + ' sem registro de atendimento no CRM.</p>'
        : '<p class="small mb-1">Ainda sem amostra: nenhum lead do site do período tem registro de atendimento no CRM.</p>') +
      '<p class="small text-muted mb-0">' + esc(primeira.limitation || 'Primeiro registro de atendimento no CRM, não o horário real da primeira mensagem no WhatsApp.') + '</p></div>';

    var resumoDiario = m.dailySummary || {};
    html += '<div class="card card-custom mb-3"><h6 class="fw-bold mb-2"><i class="bi bi-whatsapp me-2"></i>Resumo diário no WhatsApp</h6>' +
      '<p class="small mb-2">Preparado para <strong>9h (America/Fortaleza)</strong>, resumindo ontem: gasto, conversas, custo/conversa x meta, melhor campanha, alertas e sugestão de verba.</p>' +
      '<p class="small text-muted">' + esc(resumoDiario.activation || 'Envio depende de segredo e agendamento ativados; aqui é só prévia.') + '</p>' +
      '<button class="btn btn-outline-primary btn-sm" onclick="siteHapvidaMetaResumoDiarioPrevia()">Ver prévia de ontem</button>' +
      '<pre id="shMetaResumoDiarioPrevia" class="small border rounded p-2 mt-2 mb-0" style="display:none;white-space:pre-wrap;"></pre></div>';

    // ---------- funil completo Meta -> site -> CRM ----------
    var funil = dados.fullFunnel;
    if (funil) {
      var rotuloCodigoFunil = { SM1: 'Meta · SM1', OF1: 'Meta · OF1', NT1: 'Meta · NT1', CALC1: 'Meta · CALC1', RMKT1: 'Meta · RMKT1', LEAD1: 'Meta · LEAD1', SITE1: 'Site · SITE1 (menu)', organico: 'Site · Orgânico', 'sem-codigo': 'Meta · Sem código', total: 'TOTAL META', 'site-total': 'TOTAL SITE (sem Meta)' };
      var corteMeta = m.metricsResetAt && (!m.startDate || m.metricsResetAt.slice(0, 10) >= m.startDate) ? m.metricsResetAt : null;
      html += '<div class="card card-custom mb-3"><h6 class="fw-bold mb-2"><i class="bi bi-funnel me-2"></i>Funil por origem: Meta separado do site</h6>' +
        '<p class="small text-muted">Linhas <strong>Meta</strong>: gasto/impressões/cliques/conversas da Meta + visita/lead atribuídos pelo código. Linhas <strong>Site</strong> (SITE1/menu e orgânico): só site/CRM, sem gasto Meta e <strong>fora do TOTAL Meta</strong>.' +
        (corteMeta ? ' Métricas zeradas em <strong>' + dataHora(corteMeta) + '</strong>: site e leads contam só depois do corte (gasto da Meta é o do período inteiro).' : '') +
        ' Campanha <strong>sem código</strong> tem gasto real, mas visita/lead não é atribuível a ela. Proposta/venda usam o <strong>status atual</strong> do lead (aproximação).' +
        (funil.total && funil.total.mixedOrigins
          ? ' No <strong>TOTAL</strong>, custo/visita, custo/simulação, custo/clique WhatsApp e custo/lead/proposta/venda ficam <strong>—</strong>: o gasto sem código não gera visita/lead atribuível e a visita orgânica/CALC1 não veio desse gasto, então dividir um pelo outro enganaria. Veja o custo por código nas linhas acima.'
          : '') +
        (m.siteUnavailable || m.crmUnavailable ? ' <strong>Aviso:</strong> parte dos dados do site/CRM não carregou agora; os números podem estar incompletos.' : '') + '</p>' +
        '<div class="sh-chart-wrap mb-2"><canvas id="shMetaFunilChart"></canvas></div>' +
        '<p class="text-muted small mb-0 sh-vazio" id="shMetaFunilVazio" style="display:none;"></p>' +
        '<h6 class="fw-bold mt-3">Meta (gasto e atribuição por código)</h6>' +
        '<div class="table-responsive"><table class="table table-sm align-middle"><thead><tr>' +
        '<th>Código</th><th>Gasto</th><th>Impressões</th><th>Cliques</th><th>Conversas</th><th>Visitas</th><th>Simulações</th><th>Cliques WhatsApp</th><th>Leads</th><th>Propostas</th><th>Vendas</th></tr></thead><tbody>' +
        funil.rows.filter(function (r) { return r.source !== 'site'; }).concat([funil.total]).map(function (r) {
          var forte = (r.code === 'total' || r.code === 'site-total') ? ' class="fw-bold"' : '';
          var cel = function (v) { return v === null || v === undefined ? '—' : numFmt(v); };
          return '<tr' + forte + '><td>' + esc(rotuloCodigoFunil[r.code] || r.code) + '</td><td>' + moeda(r.spend) +
            '</td><td>' + cel(r.impressions) + '</td><td>' + cel(r.clicks) + '</td><td>' + cel(r.conversations) +
            '</td><td>' + cel(r.visits) + '</td><td>' + cel(r.simulations) + '</td><td>' + cel(r.whatsappClicks) +
            '</td><td>' + cel(r.leads) + '</td><td>' + cel(r.proposals) + '</td><td>' + cel(r.sales) + '</td></tr>';
        }).join('') + '</tbody></table></div>' +
        '<h6 class="fw-bold mt-3">Site/CRM sem Meta (SITE1/menu e orgânico)</h6>' +
        '<div class="table-responsive"><table class="table table-sm align-middle"><thead><tr>' +
        '<th>Origem</th><th>Visitas</th><th>Simulações</th><th>Cliques WhatsApp</th><th>Leads</th><th>Propostas</th><th>Vendas</th></tr></thead><tbody>' +
        funil.rows.filter(function (r) { return r.source === 'site'; }).concat([funil.siteOnlyTotal].filter(Boolean)).map(function (r) {
          var forte = r.code === 'site-total' ? ' class="fw-bold"' : '';
          var cel = function (v) { return v === null || v === undefined ? '—' : numFmt(v); };
          return '<tr' + forte + '><td>' + esc(rotuloCodigoFunil[r.code] || r.code) + '</td><td>' + cel(r.visits) +
            '</td><td>' + cel(r.simulations) + '</td><td>' + cel(r.whatsappClicks) + '</td><td>' + cel(r.leads) +
            '</td><td>' + cel(r.proposals) + '</td><td>' + cel(r.sales) + '</td></tr>';
        }).join('') + '</tbody></table></div>' +
        (funil.ratesUnavailable ? '<div class="alert alert-warning small">' + esc(funil.ratesUnavailableReason) + '</div>' : '') +
        '<div class="table-responsive"><table class="table table-sm align-middle"><thead><tr>' +
        '<th>Código</th><th>Clique→visita</th><th>Visita→simulação</th><th>Simulação→WhatsApp</th><th>WhatsApp→lead</th><th>Lead→proposta</th><th>Proposta→venda</th>' +
        '<th>Custo/visita</th><th>Custo/simulação</th><th>Custo/clique WhatsApp</th><th>Custo/lead</th><th>Custo/proposta</th><th>Custo/venda</th></tr></thead><tbody>' +
        funil.rows.filter(function (r) { return r.source !== 'site'; }).concat([funil.total]).map(function (r) {
          var forte = (r.code === 'total' || r.code === 'site-total') ? ' class="fw-bold"' : '';
          return '<tr' + forte + '><td>' + esc(rotuloCodigoFunil[r.code] || r.code) + '</td>' +
            '<td>' + pctFmt(r.conversions.clickToVisit) + '</td><td>' + pctFmt(r.conversions.visitToSimulation) +
            '</td><td>' + pctFmt(r.conversions.simulationToWhatsapp) + '</td><td>' + pctFmt(r.conversions.whatsappToLead) +
            '</td><td>' + pctFmt(r.conversions.leadToProposal) + '</td><td>' + pctFmt(r.conversions.proposalToSale) +
            '</td><td>' + moedaFmt(r.costs.perVisit) + '</td><td>' + moedaFmt(r.costs.perSimulation) +
            '</td><td>' + moedaFmt(r.costs.perWhatsappClick) + '</td><td>' + moedaFmt(r.costs.perLead) +
            '</td><td>' + moedaFmt(r.costs.perProposal) + '</td><td>' + moedaFmt(r.costs.perSale) + '</td></tr>';
        }).join('') + '</tbody></table></div></div>';
    }

    // ---------- comparativo de períodos ----------
    if (dados.comparison) {
      var fmtValor = function (item, v) {
        if (v === null || v === undefined) return '—';
        if (item.format === 'money') return moeda(v);
        if (item.format === 'pct') return pctFmt(v);
        return numFmt(v);
      };
      html += '<div class="card card-custom mb-3"><h6 class="fw-bold mb-2"><i class="bi bi-arrow-left-right me-2"></i>Comparativo: período atual x anterior equivalente</h6>' +
        '<div class="table-responsive"><table class="table table-sm align-middle"><thead><tr><th>Métrica</th><th>Atual</th><th>Anterior</th><th>Variação</th></tr></thead><tbody>' +
        dados.comparison.map(function (item) {
          return '<tr><td>' + esc(item.label) + '</td><td>' + fmtValor(item, item.current) +
            '</td><td>' + fmtValor(item, item.previous) + '</td><td>' +
            metaFmtComparativo(item, function (v) { return fmtValor(item, v); }) + '</td></tr>';
        }).join('') + '</tbody></table></div>' +
        '<p class="small text-muted mb-0">Custo menor é melhor; conversa/clique/CTR maiores são melhores; gasto é neutro.</p></div>';
    }

    if ((dados.insights || []).length) {
      html += '<div class="card card-custom mb-3"><h6 class="fw-bold mb-2"><i class="bi bi-lightbulb me-2"></i>Insights automáticos</h6>' +
        dados.insights.map(function (i) {
          return '<div class="alert alert-' + (i.level === 'positive' ? 'success' : 'warning') + ' small py-2 mb-2">' + esc(i.text) + '</div>';
        }).join('') + '</div>';
    }

    html += '<div class="card card-custom mb-3"><h6 class="fw-bold mb-3"><i class="bi bi-graph-up me-2"></i>Gasto x conversas por dia</h6>' +
      '<div class="sh-chart-wrap"><canvas id="shMetaChart"></canvas></div>' +
      '<p class="text-muted small mb-0 sh-vazio" id="shMetaChartVazio" style="display:none;"></p></div>';

    html += '<div class="card card-custom mb-3"><h6 class="fw-bold mb-3">Por campanha</h6>' +
      (dados.campaigns.length
        ? '<div class="table-responsive"><table class="table table-sm align-middle"><thead><tr><th>Campanha</th>' +
          (dados.conta ? '' : '<th>Conta</th>') +
          '<th>Código</th><th>Gasto</th><th>Impressões</th><th>Cliques</th><th>CTR</th><th>CPC</th><th>CPM</th><th>Conversas</th><th>Custo/conversa</th></tr></thead><tbody>' +
          dados.campaigns.map(function (c) {
            return '<tr><td class="small">' + esc(c.campaignName) + '</td>' +
              (dados.conta ? '' : '<td class="small">' + esc(c.accountName || ('Conta ' + c.accountSlot)) + '</td>') +
              '<td>' + esc(c.code || 'sem código') + '</td><td>' + moeda(c.spend) +
              '</td><td>' + numFmt(c.impressions) + '</td><td>' + numFmt(c.clicks) + '</td><td>' + pctFmt(c.ctr) +
              '</td><td>' + moedaFmt(c.cpc) + '</td><td>' + moedaFmt(c.cpm) + '</td><td>' + numFmt(c.conversations) +
               '</td><td>' + metaCelulaCusto(c.costPerConversation, c.conversations) + '</td></tr>';
          }).join('') + '</tbody></table></div>'
        : '<p class="text-muted small mb-0">Nenhuma campanha com entrega no período.</p>') + '</div>';

    var corteRanking = m.metricsResetAt && (!m.startDate || m.metricsResetAt.slice(0, 10) >= m.startDate) ? m.metricsResetAt : null;
    var cruzamentoRanking = leadsComCodigoNoPeriodo(m.startDate, m.until, corteRanking);
    var gastoPorCodigo = {};
    (dados.codes || []).forEach(function (c) { if (c.code) gastoPorCodigo[c.code] = c.spend || 0; });
    // ---------- ranking de criativos ----------
    var ordem = SH.metaOrdemCriativos || 'costPerConversation';
    var anuncios = (dados.ads || []).slice();
    anuncios.forEach(function (ad) {
      var crm = ad.code ? (cruzamentoRanking[ad.code] || { propostas: 0, vendas: 0 }) : null;
      ad._propostasCodigo = crm ? crm.propostas : null;
      ad._implantadosCodigo = crm ? crm.vendas : null;
      ad._custoImplantadoCodigo = crm && crm.vendas > 0 ? (gastoPorCodigo[ad.code] || 0) / crm.vendas : null;
    });
    anuncios.sort(function (a, b) {
      if (ordem === 'proposals') return (b._propostasCodigo || 0) - (a._propostasCodigo || 0) || b.conversations - a.conversations;
      if (ordem === 'sales') return (b._implantadosCodigo || 0) - (a._implantadosCodigo || 0) || b.conversations - a.conversations;
      if (ordem === 'conversations') return b.conversations - a.conversations || b.spend - a.spend;
      if (ordem === 'spend') return b.spend - a.spend;
      if (ordem === 'ctr') return (b.ctr || 0) - (a.ctr || 0) || b.spend - a.spend;
      if (ordem === 'implanted') return (b._implantadosCodigo || 0) - (a._implantadosCodigo || 0) || b.spend - a.spend;
      if (ordem === 'costPerImplanted') {
        if (a._custoImplantadoCodigo === null && b._custoImplantadoCodigo === null) return b.spend - a.spend;
        if (a._custoImplantadoCodigo === null) return 1;
        if (b._custoImplantadoCodigo === null) return -1;
        return a._custoImplantadoCodigo - b._custoImplantadoCodigo;
      }
      var ca = a.costPerConversation, cb = b.costPerConversation;
      if (ca === null && cb === null) return b.spend - a.spend;
      if (ca === null) return 1;
      if (cb === null) return -1;
      return ca - cb || b.conversations - a.conversations;
    });
    html += '<div class="card card-custom mb-3"><div class="d-flex justify-content-between align-items-center flex-wrap gap-2 mb-3">' +
      '<h6 class="fw-bold m-0"><i class="bi bi-trophy me-2"></i>Ranking de criativos</h6>' +
      '<select id="shMetaOrdemCriativos" class="form-select form-select-sm" style="width:auto;" onchange="siteHapvidaMetaOrdemCriativos()" aria-label="Ordenar ranking de criativos">' +
      [['conversations', 'Mais conversas'], ['proposals', 'Mais propostas (código)'], ['sales', 'Mais vendas (código)'], ['costPerConversation', 'Menor custo por conversa'],
       ['spend', 'Maior gasto'], ['ctr', 'Maior CTR'], ['implanted', 'Mais implantados (código)'], ['costPerImplanted', 'Menor custo/implantado (código)']].map(function (op) {
        return '<option value="' + op[0] + '"' + (ordem === op[0] ? ' selected' : '') + '>' + op[1] + '</option>';
      }).join('') + '</select></div>' +
      '<p class="small text-muted">Propostas/implantados são do <strong>código</strong> (SM1/CALC1…), compartilhados entre anúncios do mesmo código: o CRM não guarda vínculo anúncio → proposta, então não atribuímos venda a um criativo específico.</p>' +
      (dados.adsError ? '<div class="alert alert-warning small">' + esc(dados.adsError) + '</div>' : '') +
      (anuncios.length
        ? '<div class="table-responsive"><table class="table table-sm align-middle"><thead><tr><th>#</th><th>Criativo</th><th>Anúncio / campanha</th>' +
          (dados.conta ? '' : '<th>Conta</th>') +
          '<th>Gasto</th><th>Impressões</th><th>Cliques</th><th>CTR</th><th>Conversas</th><th>Custo/conversa</th><th>Propostas (código)</th><th>Implantados (código)</th><th>Custo/implantado (código)</th></tr></thead><tbody>' +
          anuncios.map(function (ad, i) {
            var thumb = ad.thumbnailUrl
              ? '<img src="' + esc(ad.thumbnailUrl) + '" alt="" loading="lazy" class="sh-meta-thumb" onerror="this.outerHTML=\'<span class=&quot;sh-meta-thumb sh-meta-thumb-vazia&quot; aria-hidden=&quot;true&quot;><i class=&quot;bi bi-image&quot;></i></span>\'">'
              : '<span class="sh-meta-thumb sh-meta-thumb-vazia" aria-hidden="true"><i class="bi bi-image"></i></span>';
            return '<tr><td>' + (i + 1) + '</td><td>' + thumb + '</td>' +
              '<td class="small"><strong>' + esc(ad.adName) + '</strong><br><span class="text-muted">' + esc(ad.campaignName) +
              (ad.code ? ' · ' + esc(ad.code) : '') + '</span></td>' +
              (dados.conta ? '' : '<td class="small">' + esc(ad.accountName || ('Conta ' + ad.accountSlot)) + '</td>') +
              '<td>' + moeda(ad.spend) + '</td><td>' + numFmt(ad.impressions) + '</td><td>' + numFmt(ad.clicks) +
              '</td><td>' + pctFmt(ad.ctr) + '</td><td>' + numFmt(ad.conversations) +
               '</td><td>' + metaCelulaCusto(ad.costPerConversation, ad.conversations) + '</td><td>' +
              (ad._propostasCodigo === null ? '— sem vínculo' : ad._propostasCodigo) + '</td><td>' +
              (ad._implantadosCodigo === null ? '— sem vínculo' : ad._implantadosCodigo) + '</td><td>' +
              moedaFmt(ad._custoImplantadoCodigo) + '</td></tr>';
          }).join('') + '</tbody></table></div>'
        : '<p class="text-muted small mb-0">Nenhum anúncio com entrega no período.</p>') + '</div>';

    var corteMeta2 = m.metricsResetAt && (!m.startDate || m.metricsResetAt.slice(0, 10) >= m.startDate) ? m.metricsResetAt : null;
    var cruzamento = leadsComCodigoNoPeriodo(m.startDate, m.until, corteMeta2);
    html += '<div class="card card-custom"><h6 class="fw-bold mb-2">Custo por lead / proposta / venda (cruzamento com o CRM)</h6>' +
      '<p class="small text-muted">Gasto da Meta por código (nome da campanha contendo SM1, OF1, NT1, CALC1, RMKT1 ou LEAD1) dividido pelos leads do CRM com o mesmo código abertos no período.' +
      (corteMeta2 ? ' Métricas zeradas em <strong>' + dataHora(corteMeta2) + '</strong>: o cruzamento conta só leads abertos <strong>depois do corte</strong> (o gasto da Meta é o do período inteiro).' : '') +
      ' Proposta/venda usam o <strong>status atual</strong> do lead — o CRM não guarda a data da mudança de status, então trate como aproximação.</p>' +
      '<div class="table-responsive"><table class="table table-sm align-middle"><thead><tr><th>Código</th><th>Gasto Meta</th><th>Conversas</th><th>Leads CRM</th><th>Custo/lead</th><th>Propostas</th><th>Custo/proposta</th><th>Vendas</th><th>Custo/venda</th></tr></thead><tbody>' +
      dados.codes.map(function (c) {
        var crm = c.code ? (cruzamento[c.code] || { leads: 0, propostas: 0, vendas: 0 }) : null;
        var custo = function (n) { return crm && n > 0 ? moeda(c.spend / n) : '—'; };
        return '<tr><td><strong>' + esc(c.code || 'sem código') + '</strong></td><td>' + moeda(c.spend) + '</td><td>' + numFmt(c.conversations) +
          '</td><td>' + (crm ? crm.leads : '—') + '</td><td>' + (crm ? custo(crm.leads) : '—') +
          '</td><td>' + (crm ? crm.propostas : '—') + '</td><td>' + (crm ? custo(crm.propostas) : '—') +
          '</td><td>' + (crm ? crm.vendas : '—') + '</td><td>' + (crm ? custo(crm.vendas) : '—') + '</td></tr>';
      }).join('') + '</tbody></table></div></div>';
    alvo.innerHTML = html;

    if (funil && funil.total) {
      var etapas = [
        ['Impressões', funil.total.impressions], ['Cliques', funil.total.clicks],
        ['Conversas', funil.total.conversations], ['Visitas', funil.total.visits],
        ['Simulações', funil.total.simulations], ['Cliques WhatsApp', funil.total.whatsappClicks],
        ['Leads', funil.total.leads], ['Propostas', funil.total.proposals], ['Vendas', funil.total.sales],
      ];
      if (!etapas.some(function (e) { return e[1] > 0; })) {
        mostrarVazio('shMetaFunilChart', 'shMetaFunilVazio', 'Sem dados de funil no período.');
      } else {
        mostrarVazio('shMetaFunilChart', 'shMetaFunilVazio', null);
        desenharGrafico('shMetaFunilChart', {
          type: 'bar',
          // Valor real escrito no fim de cada barra (a barra usa raiz
          // quadrada; sem o número, a etapa pequena some ao lado das
          // impressões e o gráfico não diz nada sozinho).
          plugins: [{
            id: 'shValoresFunil',
            afterDatasetsDraw: function (chart) {
              var ctx = chart.ctx;
              ctx.save();
              ctx.font = '600 11px sans-serif';
              ctx.fillStyle = corTick();
              ctx.textBaseline = 'middle';
              chart.getDatasetMeta(0).data.forEach(function (barra, i) {
                var valor = etapas[i][1] || 0;
                ctx.fillText(valor.toLocaleString('pt-BR'), barra.x + 6, barra.y);
              });
              ctx.restore();
            },
          }],
          data: {
            labels: etapas.map(function (e) { return e[0]; }),
            datasets: [{
              // Raiz quadrada só para enxergar as etapas pequenas ao lado
              // das impressões; o tooltip mostra o número real.
              label: 'Total no período', data: etapas.map(function (e) { return Math.sqrt(e[1] || 0); }),
              backgroundColor: PALETA.concat(PALETA), borderRadius: 6, maxBarThickness: 36,
            }],
          },
          options: {
            indexAxis: 'y', responsive: true, maintainAspectRatio: false,
            layout: { padding: { right: 64 } },
            plugins: { legend: { display: false }, tooltip: Object.assign({}, TOOLTIP, { callbacks: { label: function (ctx) { return ' ' + etapas[ctx.dataIndex][1].toLocaleString('pt-BR'); } } }) },
            scales: {
              x: Object.assign({}, eixo(), { beginAtZero: true, ticks: { color: corTick(), callback: function (v) { return Math.round(v * v).toLocaleString('pt-BR'); } } }),
              y: { grid: { display: false }, ticks: { color: corTick(), font: { size: 11, weight: '600' } } },
            },
          },
        });
      }
    }

    var serieMeta = agruparSerieLonga(dados.series, 'date');
    var serieMetaMensal = serieMeta.length !== dados.series.length;
    if (!dados.series.length) {
      mostrarVazio('shMetaChart', 'shMetaChartVazio', 'Sem entrega no período.');
    } else {
      mostrarVazio('shMetaChart', 'shMetaChartVazio', null);
      desenharGrafico('shMetaChart', {
        data: {
          labels: serieMeta.map(function (x) { return serieMetaMensal ? x.date.slice(5, 7) + '/' + x.date.slice(0, 4) : x.date.slice(8, 10) + '/' + x.date.slice(5, 7); }),
          datasets: [
            { type: 'bar', label: 'Gasto (R$)', data: serieMeta.map(function (x) { return x.spend; }), backgroundColor: '#0057b8', hoverBackgroundColor: '#f26522', borderRadius: 6, maxBarThickness: 36, yAxisID: 'y' },
            { type: 'line', label: 'Conversas iniciadas', data: serieMeta.map(function (x) { return x.conversations; }), borderColor: '#f26522', backgroundColor: '#f26522', tension: 0.3, yAxisID: 'y1' },
          ],
        },
        options: {
          responsive: true, maintainAspectRatio: false,
          plugins: { legend: legenda(), tooltip: TOOLTIP },
          scales: {
            y: Object.assign({ beginAtZero: true, title: { display: true, text: 'Gasto (R$)' } }, eixo()),
            y1: { beginAtZero: true, position: 'right', grid: { drawOnChartArea: false }, ticks: { color: '#f26522', precision: 0 }, title: { display: true, text: 'Conversas' } },
            x: { grid: { display: false }, ticks: { color: corTick(), maxTicksLimit: 10 } },
          },
        },
      });
    }
  }

  window.siteHapvidaMetaLimiaresEditando = function () { SH.editandoLimiares = true; };

  window.siteHapvidaMetaSalvarLimiares = async function () {
    var campos = ['spendNoConversation', 'costPerConversationMax', 'campaignSpendNoConversation', 'ctrDropPct', 'conversationsDropPct'];
    var thresholds = {};
    for (var i = 0; i < campos.length; i++) {
      var valor = Number(el('shLim_' + campos[i]).value);
      if (!Number.isFinite(valor) || valor < 0) {
        return toast('Limiar inválido: use número maior ou igual a zero (0 desliga a regra).', 'warning');
      }
      thresholds[campos[i]] = valor;
    }
    try {
      var r = await apiAdmin({ action: 'saveMetaAlertThresholds', thresholds: thresholds });
      SH.editandoLimiares = false;
      toast('Limiares de alerta salvos.', 'success');
      if (SH.meta) SH.meta.thresholds = r.thresholds;
      await siteHapvidaMetaCarregar(true);
    } catch (e) {
      toast(mensagemErroAmigavel(e), 'danger');
    }
  };

  window.siteHapvidaMetaLimiaresPadrao = function () {
    var padrao = { spendNoConversation: 30, costPerConversationMax: 20, campaignSpendNoConversation: 20, ctrDropPct: 30, conversationsDropPct: 30 };
    Object.keys(padrao).forEach(function (campo) {
      var input = el('shLim_' + campo);
      if (input) input.value = padrao[campo];
    });
    SH.editandoLimiares = true;
    toast('Padrão preenchido — clique em Salvar limiares para valer.', 'info');
  };


  window.siteHapvidaMetaResumoDiarioPrevia = async function () {
    var alvo = el('shMetaResumoDiarioPrevia');
    if (!alvo) return;
    alvo.style.display = 'block';
    alvo.textContent = 'Preparando prévia de ontem…';
    try {
      var user = await aguardarUsuario();
      if (!user) throw new Error('Faça login para ver a prévia.');
      var token = await Promise.race([user.getIdToken(), new Promise(function(_,reject){setTimeout(function(){reject(new Error('Sessão demorou para responder. Recarregue a página.'));},10000);})]);
      var r = await fetch('/api/meta-daily-summary?mode=preview', {
        headers: { Authorization: 'Bearer ' + token, Accept: 'application/json' },
      });
      var dados = await r.json().catch(function () { return {}; });
      if (!r.ok || dados.ok === false) throw new Error(dados.message || 'Não consegui preparar a prévia agora.');
      alvo.textContent = dados.message || 'Sem mensagem preparada para ontem.';
    } catch (e) {
      alvo.textContent = mensagemErroAmigavel(e);
    }
  };

  window.siteHapvidaMetaCarregar = async function (silencioso) {
    // Atualização automática (silenciosa) não apaga o que está na tela:
    // só troca quando a resposta nova chega; falha mantém os números.
    // Editando limiares: atualiza os dados sem re-renderizar por cima.
    var periodo = periodoSelecionado('shMeta');
    if (!periodo) return; // intervalo inválido: mantém o dado bom
    var site = siteSelecionado();
    if (!silencioso || !SH.meta) {
      el('shMetaConteudo').innerHTML = '<p class="text-muted small">Consultando a Meta Ads (somente leitura)…</p>';
    }
    try {
      var dados = await apiAdmin({ action: 'metaAds', periodo: periodo.periodo, startDate: periodo.startDate, endDate: periodo.endDate, site: site });
      var atual = periodoSelecionado('shMeta');
      if (!atual || atual.chave !== periodo.chave || siteSelecionado() !== site) return; // filtro mudou no meio
      // Atualização silenciosa degradada (erro de conta ou fonte do
      // site/CRM indisponível) não apaga o último dado bom do mesmo
      // período; carregamento manual mostra o estado honesto novo.
      var degradado = dados.siteUnavailable || dados.crmUnavailable ||
        (dados.accounts || []).some(function (a) { return a.configured && a.error; });
      var anteriorLimpo = SH.meta && (SH.meta.periodoChave || String(SH.meta.days)) === periodo.chave && (SH.meta.site || 'todos') === site &&
        !SH.meta.siteUnavailable && !SH.meta.crmUnavailable &&
        !(SH.meta.accounts || []).some(function (a) { return a.configured && a.error; });
      if (silencioso && degradado && anteriorLimpo) return;
      SH.meta = dados;
      if (!(silencioso && SH.editandoLimiares)) renderMeta();
    } catch (e) {
      if (!silencioso || !SH.meta) {
        el('shMetaConteudo').innerHTML = '<div class="alert alert-warning small mb-0">' + esc(mensagemErroAmigavel(e)) + '</div>';
      }
    }
  };


  // ---------- conteúdo / depoimentos ----------
  function renderDepoimentos() {
    var lista = el('shDepoimentosLista');
    if (!SH.depoimentos.length) {
      lista.innerHTML = '<p class="text-muted small mb-0">Nenhum depoimento — o site não mostra depoimentos (padrão atual).</p>';
      return;
    }
    lista.innerHTML = SH.depoimentos.map(function (t, i) {
      return '<div class="d-flex justify-content-between align-items-start gap-2 border rounded p-2 mb-2">' +
        '<div class="small"><strong>' + esc(t.name) + '</strong> · ' + esc(t.city) +
        ' <span class="badge bg-success">autorizado</span><br>' + esc(t.text) + '</div>' +
        '<button class="btn btn-outline-danger btn-sm" onclick="siteHapvidaRemoverDepoimento(' + i + ')" aria-label="Remover depoimento"><i class="bi bi-trash"></i></button></div>';
    }).join('');
  }

  window.siteHapvidaAdicionarDepoimento = function () {
    var nome = el('shDepNome').value.trim(), cidade = el('shDepCidade').value.trim(), texto = el('shDepTexto').value.trim();
    if (!nome || !cidade || !texto) return toast('Preencha nome, cidade e o depoimento.', 'warning');
    if (!el('shDepAutorizacao').checked) {
      return toast('Sem a autorização do cliente o depoimento não pode ser salvo nem publicado.', 'warning');
    }
    SH.depoimentos.push({ name: nome, city: cidade, text: texto, authorized: true });
    el('shDepNome').value = ''; el('shDepCidade').value = ''; el('shDepTexto').value = '';
    el('shDepAutorizacao').checked = false;
    renderDepoimentos(); atualizarEstado();
    toast('Depoimento adicionado ao rascunho. Salve/publicar para valer no site.', 'success');
  };
  window.siteHapvidaRemoverDepoimento = function (i) {
    SH.depoimentos.splice(i, 1);
    renderDepoimentos(); atualizarEstado();
  };
  window.siteHapvidaCampanhaCustomMudou = function () {
    var custom = el('shCampaignCustom').checked;
    ['shCampaignEnabled', 'shCampaignEndsAt', 'shCampaignLabel'].forEach(function (id) { el(id).disabled = !custom; });
    atualizarEstado();
  };

  // ---------- preços ----------
  function precosVigentes() {
    if (SH.published && SH.published.config.prices) return SH.published.config.prices;
    return SH.defaults ? SH.defaults.prices : null;
  }
  function rotuloPreco(chave) {
    return (SH.defaults && SH.defaults.labels && SH.defaults.labels[chave]) || chave;
  }
  function grupoPreco(chave) {
    var rotulo = rotuloPreco(chave);
    var partes = rotulo.split(/\s+[—–|]\s+/);
    return partes.length > 1 ? partes[0] : 'Preços';
  }
  function parseValor(texto) {
    var v = Number(String(texto || '').trim().replace(/\./g, '').replace(',', '.'));
    return Number.isFinite(v) ? Math.round(v * 100) / 100 : NaN;
  }
  function lerPrecosEditados() {
    var prices = {}, invalidos = [];
    document.querySelectorAll('#shPrecosGrade input[data-sh-preco]').forEach(function (input) {
      var chave = input.getAttribute('data-sh-preco');
      var valor = parseValor(input.value);
      if (!Number.isFinite(valor) || valor <= 0 || valor > 100000) invalidos.push(chave);
      else prices[chave] = valor;
    });
    return { prices: prices, invalidos: invalidos };
  }
  function diferencasPrecos() {
    var vigentes = precosVigentes() || {};
    var lidos = lerPrecosEditados();
    var diffs = [];
    Object.keys(lidos.prices).forEach(function (chave) {
      if (vigentes[chave] !== undefined && vigentes[chave] !== lidos.prices[chave]) {
        diffs.push({ chave: chave, antes: vigentes[chave], depois: lidos.prices[chave] });
      }
    });
    return { diffs: diffs, invalidos: lidos.invalidos };
  }

  function renderGradePrecos(valoresIniciais) {
    var grade = el('shPrecosGrade');
    if (!SH.defaults) {
      grade.innerHTML = '<tr><td colspan="3" class="text-muted small">Tabela padrão indisponível — edição de preços desativada.</td></tr>';
      el('shPreviaChave').innerHTML = '';
      return;
    }
    var vigentes = precosVigentes() || {};
    var chaves = Object.keys(SH.defaults.prices);
    var grupos = {};
    chaves.forEach(function (chave) {
      var g = grupoPreco(chave);
      (grupos[g] = grupos[g] || []).push(chave);
    });
    var editando = el('shPrecosEditar').checked;
    var html = '';
    Object.keys(grupos).sort().forEach(function (grupo) {
      html += '<tr class="sh-preco-grupo" data-sh-grupo="' + esc(grupo) + '"><td colspan="3" class="fw-bold">' + esc(grupo) + '</td></tr>';
      grupos[grupo].forEach(function (chave) {
        var inicial = valoresIniciais && valoresIniciais[chave] !== undefined ? valoresIniciais[chave] : vigentes[chave];
        var mudou = inicial !== undefined && vigentes[chave] !== undefined && Number(inicial) !== Number(vigentes[chave]);
        html += '<tr class="sh-preco-linha' + (mudou ? ' sh-preco-mudou' : '') + '" data-sh-busca="' +
          esc(norm(rotuloPreco(chave) + ' ' + chave + ' ' + grupo)) + '" data-sh-grupo-linha="' + esc(grupo) + '">' +
          '<td class="small">' + esc(rotuloPreco(chave)) + '</td>' +
          '<td class="small">' + (vigentes[chave] !== undefined ? moeda(vigentes[chave]) : '—') + '</td>' +
          '<td><input type="text" inputmode="decimal" class="form-control form-control-sm" data-sh-preco="' + esc(chave) +
          '" value="' + (inicial !== undefined ? Number(inicial).toFixed(2).replace('.', ',') : '') + '"' +
          (editando ? '' : ' disabled') + ' oninput="siteHapvidaPrecoMudou(this)" aria-label="Novo valor de ' + esc(rotuloPreco(chave)) + '"></td></tr>';
      });
    });
    grade.innerHTML = html;
    el('shPreviaChave').innerHTML = chaves.map(function (chave) {
      return '<option value="' + esc(chave) + '">' + esc(rotuloPreco(chave)) + '</option>';
    }).join('');
    atualizarResumoPrecos();
    siteHapvidaPrevia();
    if (el('shPrecosBusca').value.trim()) siteHapvidaPrecosFiltrar();
  }

  function atualizarResumoPrecos() {
    var resumo = el('shPrecosResumo');
    if (!SH.defaults) { resumo.textContent = ''; return; }
    if (!el('shPrecosEditar').checked) {
      resumo.textContent = SH.published && SH.published.config.prices
        ? 'Ao publicar assim, o site volta aos preços padrão embutidos.'
        : 'Site usando os preços padrão embutidos.';
      return;
    }
    var d = diferencasPrecos();
    resumo.textContent = d.invalidos.length
      ? d.invalidos.length + ' valor(es) inválido(s) — corrija para salvar/publicar.'
      : d.diffs.length + ' preço(s) diferente(s) do vigente.';
  }

  window.siteHapvidaPrecosToggle = function () {
    var editando = el('shPrecosEditar').checked;
    document.querySelectorAll('#shPrecosGrade input[data-sh-preco]').forEach(function (input) {
      input.disabled = !editando || !SH.defaults;
    });
    atualizarResumoPrecos(); atualizarEstado();
    // Se a seção Diferenças estiver aberta, o texto acompanha o liga/desliga
    // na hora (antes seguia "Edição desligada..." até clicar Ver diferenças).
    if (el('shDiferencasCard').style.display !== 'none') renderDiferencas();
    siteHapvidaPrevia();
  };
  window.siteHapvidaPrecoMudou = function (input) {
    var vigentes = precosVigentes() || {};
    var chave = input.getAttribute('data-sh-preco');
    var valor = parseValor(input.value);
    var linha = input.closest('tr');
    var invalido = !Number.isFinite(valor) || valor <= 0 || valor > 100000;
    input.classList.toggle('is-invalid', invalido);
    if (linha) linha.classList.toggle('sh-preco-mudou', !invalido && vigentes[chave] !== valor);
    atualizarResumoPrecos(); atualizarEstado();
    clearTimeout(SH.precosTimer);
    SH.precosTimer = setTimeout(function () {
      if (el('shDiferencasCard').style.display !== 'none') renderDiferencas();
      siteHapvidaPrevia();
    }, 400);
  };
  window.siteHapvidaPrecosFiltrar = function () {
    var q = norm(el('shPrecosBusca').value.trim());
    var gruposVisiveis = {};
    document.querySelectorAll('#shPrecosGrade .sh-preco-linha').forEach(function (linha) {
      var mostra = !q || linha.getAttribute('data-sh-busca').indexOf(q) >= 0;
      linha.style.display = mostra ? '' : 'none';
      if (mostra) gruposVisiveis[linha.getAttribute('data-sh-grupo-linha')] = true;
    });
    document.querySelectorAll('#shPrecosGrade .sh-preco-grupo').forEach(function (linha) {
      linha.style.display = gruposVisiveis[linha.getAttribute('data-sh-grupo')] ? '' : 'none';
    });
  };

  function renderDiferencas() {
    var card = el('shDiferencasCard');
    card.style.display = '';
    if (!el('shPrecosEditar').checked) {
      mostrarVazio('shPrecosChart', 'shPrecosChartVazio', 'Edição de preços desligada — o site usa a tabela padrão embutida.');
      el('shPrecosDiferencas').innerHTML = '';
      return;
    }
    var d = diferencasPrecos();
    if (!d.diffs.length) {
      mostrarVazio('shPrecosChart', 'shPrecosChartVazio', 'Nenhum preço diferente do vigente.');
      el('shPrecosDiferencas').innerHTML = d.invalidos.length
        ? '<p class="text-danger small mb-0">' + d.invalidos.length + ' valor(es) inválido(s) na grade.</p>' : '';
      return;
    }
    mostrarVazio('shPrecosChart', 'shPrecosChartVazio', null);
    var top = d.diffs.slice(0, 30);
    desenharGrafico('shPrecosChart', {
      type: 'bar',
      data: {
        labels: top.map(function (x) { return rotuloPreco(x.chave); }),
        datasets: [
          { label: 'Publicado', data: top.map(function (x) { return x.antes; }), backgroundColor: '#98a8bb', borderRadius: 6 },
          { label: 'Editado', data: top.map(function (x) { return x.depois; }), backgroundColor: '#f26522', borderRadius: 6 },
        ],
      },
      options: {
        indexAxis: 'y', responsive: true, maintainAspectRatio: false,
        plugins: { legend: legenda(), tooltip: Object.assign({}, TOOLTIP, { callbacks: { label: function (ctx) { return ctx.dataset.label + ': ' + moeda(ctx.parsed.x); } } }) },
        scales: {
          x: { beginAtZero: true, grid: { color: 'rgba(0,87,184,.10)' }, ticks: { color: '#52677d', callback: function (v) { return moeda(v); } } },
          y: { grid: { display: false }, ticks: { color: corTick(), font: { size: 10 } } },
        },
      },
    });
    el('shPrecosDiferencas').innerHTML =
      (d.diffs.length > 30 ? '<p class="small text-muted">Gráfico com as 30 primeiras alterações; tabela completa abaixo (' + d.diffs.length + ').</p>' : '') +
      '<div class="table-responsive sh-precos-scroll"><table class="table table-sm align-middle"><thead><tr>' +
      '<th>Plano / faixa</th><th>Publicado</th><th>Editado</th><th>Diferença</th></tr></thead><tbody>' +
      d.diffs.map(function (x) {
        var dif = x.depois - x.antes;
        return '<tr><td class="small">' + esc(rotuloPreco(x.chave)) + '</td><td>' + moeda(x.antes) + '</td><td><strong>' +
          moeda(x.depois) + '</strong></td><td style="color:' + (dif >= 0 ? '#c0392b' : '#0a7d4f') + ';font-weight:700;">' +
          (dif >= 0 ? '+' : '−') + moeda(Math.abs(dif)) + '</td></tr>';
      }).join('') + '</tbody></table></div>';
  }
  window.siteHapvidaVerDiferencas = function () { renderDiferencas(); };

  window.siteHapvidaPrevia = function () {
    var chave = el('shPreviaChave').value;
    var alvo = el('shPreviaResultado');
    if (!chave || !SH.defaults) { alvo.textContent = 'Prévia indisponível sem a tabela padrão do site.'; return; }
    var vigentes = precosVigentes() || {};
    var antes = vigentes[chave];
    var input = document.querySelector('#shPrecosGrade input[data-sh-preco="' + CSS.escape(chave) + '"]');
    var depois = el('shPrecosEditar').checked && input ? parseValor(input.value) : antes;
    if (antes === undefined || !Number.isFinite(depois)) { alvo.textContent = 'Valor inválido para a prévia.'; return; }
    alvo.innerHTML =
      'Mensalidade: <strong>' + moeda(antes) + '</strong> → <strong>' + moeda(depois) + '</strong><br>' +
      '1ª mensalidade empresarial com 75% OFF (SP/RJ): <strong>' + moeda(antes * 0.25) + '</strong> → <strong>' + moeda(depois * 0.25) + '</strong>';
  };

  // ---------- config da tela / estado ----------
  function coletarConfig() {
    var bannerTexto = el('shBannerText').value.trim();
    var bannerAtivo = el('shBannerEnabled').checked;
    var texts = {};
    [['heroTitle', 'shHeroTitle'], ['heroSubtitle', 'shHeroSubtitle'], ['ctaText', 'shCtaText']].forEach(function (par) {
      var v = el(par[1]).value.trim();
      if (v) texts[par[0]] = v;
    });
    var prices = null, invalidos = [];
    if (!SH.defaults && SH.published && SH.published.config.prices) {
      prices = SH.published.config.prices; // sem tabela padrão, preserva o publicado
    } else if (el('shPrecosEditar').checked && SH.defaults) {
      var lidos = lerPrecosEditados();
      prices = lidos.prices; invalidos = lidos.invalidos;
    }
    return {
      config: {
        banner: !bannerAtivo && !bannerTexto ? null : { enabled: bannerAtivo, text: bannerTexto },
        campaign: el('shCampaignCustom').checked ? {
          discount75Enabled: el('shCampaignEnabled').checked,
          endsAt: el('shCampaignEndsAt').value,
          label: el('shCampaignLabel').value.trim(),
        } : null,
        texts: texts,
        testimonials: SH.depoimentos.length ? SH.depoimentos.slice() : null,
        prices: prices,
      },
      invalidos: invalidos,
    };
  }

  function aplicarConfigNaTela(config) {
    var c = Object.assign(configPadrao(), config || {});
    el('shBannerEnabled').checked = !!(c.banner && c.banner.enabled);
    el('shBannerText').value = c.banner ? c.banner.text || '' : '';
    el('shCampaignCustom').checked = !!c.campaign;
    el('shCampaignEnabled').checked = c.campaign ? !!c.campaign.discount75Enabled : true;
    el('shCampaignEndsAt').value = c.campaign ? c.campaign.endsAt : '2026-12-31';
    el('shCampaignLabel').value = c.campaign ? c.campaign.label || '' : '75% OFF na 1ª mensalidade';
    siteHapvidaCampanhaCustomMudou();
    el('shHeroTitle').value = c.texts.heroTitle || '';
    el('shHeroSubtitle').value = c.texts.heroSubtitle || '';
    el('shCtaText').value = c.texts.ctaText || '';
    SH.depoimentos = (c.testimonials || []).map(function (t) {
      return { name: t.name, city: t.city, text: t.text, authorized: true };
    });
    renderDepoimentos();
    el('shPrecosEditar').checked = !!c.prices && !!SH.defaults;
    if (!SH.defaults) el('shPrecosEditar').disabled = true;
    renderGradePrecos(c.prices || null);
    if (el('shDiferencasCard').style.display !== 'none') renderDiferencas();
    atualizarEstado();
  }

  function contarAlteracoes(antes, depois) {
    var conteudo = 0;
    var igual = function (a, b) { return JSON.stringify(a == null ? null : a) === JSON.stringify(b == null ? null : b); };
    if (!igual(antes.banner, depois.banner)) conteudo++;
    if (!igual(antes.campaign, depois.campaign)) conteudo++;
    ['heroTitle', 'heroSubtitle', 'ctaText'].forEach(function (k) {
      if ((antes.texts[k] || '') !== (depois.texts[k] || '')) conteudo++;
    });
    if (!igual(antes.testimonials, depois.testimonials)) conteudo++;
    var precos = 0;
    if (depois.prices && precosVigentes()) {
      var vigentes = precosVigentes();
      Object.keys(depois.prices).forEach(function (k) { if (vigentes[k] !== depois.prices[k]) precos++; });
    }
    return {
      conteudo: conteudo, precos: precos,
      modoPrecos: (antes.prices === null) !== (depois.prices === null),
    };
  }

  // Igualdade ignorando ordem de chaves (espelho de configsEqual/panelState
  // em lib/site-config.js): a grade de precos e o documento gravado podem
  // ordenar as chaves diferente sem haver alteracao nenhuma.
  function estavel(v) {
    if (v === null || typeof v !== 'object') return JSON.stringify(v == null ? null : v);
    if (Array.isArray(v)) return '[' + v.map(estavel).join(',') + ']';
    return '{' + Object.keys(v).sort().map(function (k) {
      return JSON.stringify(k) + ':' + estavel(v[k]);
    }).join(',') + '}';
  }
  function configsIguais(a, b) {
    var norm = function (c) { return Object.assign(configPadrao(), c || {}); };
    return estavel(norm(a)) === estavel(norm(b));
  }
  function estadoPainel(publicado, rascunhoSalvo, tela) {
    var telaDifere = !configsIguais(tela, publicado);
    var rascunhoDifere = !!rascunhoSalvo && !configsIguais(rascunhoSalvo, publicado);
    var telaIgualRascunho = !!rascunhoSalvo && configsIguais(tela, rascunhoSalvo);
    return {
      telaDiferePublicado: telaDifere,
      rascunhoSalvoDifere: rascunhoDifere,
      telaIgualRascunhoSalvo: telaIgualRascunho,
      alteracoesNaoPublicadas: telaDifere || rascunhoDifere,
      podePublicar: telaDifere,
      podeSalvarRascunho: telaDifere && !telaIgualRascunho,
      podeDescartar: telaDifere || rascunhoDifere,
    };
  }

  function atualizarEstado() {
    var barra = el('shEstadoBar');
    if (!barra || !SH.published) return;
    var publicado = SH.published.version > 0
      ? 'Publicado em <strong>' + dataHoraCurta(SH.published.publishedAt) + '</strong> (versão ' +
        SH.published.version + ')' +
        (SH.published.publishedBy ? ' por ' + esc(SH.published.publishedBy) : '') +
        ' — é esta versão que está no site.'
      : 'Ainda nada publicado pelo painel — o site usa o padrão embutido atual.';
    var estado = estadoPainel(
      SH.published.config,
      SH.draft && SH.draft.config,
      coletarConfig().config
    );
    var linha = estado.alteracoesNaoPublicadas
      ? ' <span class="badge bg-warning text-dark">Alterações não publicadas</span>'
      : ' <span class="badge bg-success">Sem alterações pendentes</span>';
    if (estado.rascunhoSalvoDifere && SH.draft.updatedAt) {
      linha += ' <span class="text-muted">Rascunho salvo em ' + dataHoraCurta(SH.draft.updatedAt) +
        (estado.telaIgualRascunhoSalvo
          ? ' — salvo, mas ainda não está no site. Clique em Publicar para ir ao ar.'
          : ' (a tela já mudou depois de salvar).') + '</span>';
    } else if (estado.telaDiferePublicado) {
      linha += ' <span class="text-muted">As alterações da tela ainda não estão no site.</span>';
    }
    barra.innerHTML = publicado + '<br>' + linha + bannerIndisponivelHtml();
    // Botao sem acao possivel fica desabilitado: Salvar sem mudanca desde o
    // ultimo rascunho, Publicar sem diferenca do publicado e Descartar so
    // quando nao ha nada (tela nem rascunho salvo) para descartar. Com
    // estado degradado (indisponivel/quota), toda escrita fica bloqueada
    // ate um getState integro, mesmo havendo alteracao na tela.
    var botoes = {
      shBtnDescartar: estado.podeDescartar,
      shBtnSalvarRascunho: estado.podeSalvarRascunho,
      shBtnPublicar: estado.podePublicar,
    };
    Object.keys(botoes).forEach(function (id) {
      var btn = el(id);
      if (btn) btn.disabled = !botoes[id] || !SH.estadoConfiavel;
    });
    aplicarBloqueioEscrita();
  }

  // Depois de publicar/restaurar, confirma na configuracao PUBLICA (a mesma
  // que o site le) que a versao nova ja esta no servidor. Janela realista
  // (auditoria 15/12/2026): a CDN guarda a config por s-maxage=300, entao
  // a confirmacao usa query unica para furar a CDN e pergunta direto a
  // origem; outra instancia quente ainda pode ter o cache de modulo de
  // 60s com a versao anterior. Por isso tenta por ate 90s antes de
  // avisar — avisar em 10s era alarme falso. Para visitantes, a CDN pode
  // segurar a versao anterior por ate ~5 min mesmo apos a confirmacao.
  async function confirmarVersaoNoSite(versao) {
    var limite = Date.now() + 90 * 1000;
    for (;;) {
      try {
        var opcoes = { headers: { Accept: 'application/json' }, cache: 'no-store' };
        if (typeof AbortSignal !== 'undefined' && AbortSignal.timeout) {
          opcoes.signal = AbortSignal.timeout(8000);
        }
        var r = await fetch('/api/site-config?confirmar=' + versao + '&t=' + Date.now(), opcoes);
        var dados = await r.json().catch(function () { return {}; });
        if (r.ok && dados.ok && Number(dados.version) >= versao) return dados;
      } catch (e) { /* tenta de novo */ }
      if (Date.now() >= limite) return null;
      await new Promise(function (resolve) { setTimeout(resolve, 5000); });
    }
  }
  function aplicarPublicacaoLocal(r, configFallback) {
    SH.published = {
      version: r.version,
      publishedAt: r.publishedAt,
      publishedBy: SH.published ? SH.published.publishedBy : null,
      config: r.config || configFallback,
    };
    SH.draft = { config: SH.published.config, updatedAt: r.publishedAt };
    SH.ultimoEstadoBom = true; // publicado veio da resposta do servidor
    aplicarConfigNaTela(SH.published.config);
  }

  function validarNaTela(coletado) {
    var c = coletado.config;
    if (c.banner && c.banner.enabled && !c.banner.text) return 'Banner ligado precisa de texto.';
    if (c.campaign && !c.campaign.endsAt) return 'Informe a data final da campanha.';
    if (coletado.invalidos.length) {
      return coletado.invalidos.length + ' preço(s) inválido(s) (vazio, zero ou negativo). Corrija antes de salvar/publicar.';
    }
    if (el('shPrecosEditar').checked && SH.defaults && c.prices &&
        Object.keys(c.prices).length !== Object.keys(SH.defaults.prices).length) {
      return 'Tabela de preços incompleta — não dá para publicar assim.';
    }
    return null;
  }

  window.siteHapvidaSalvarRascunho = async function () {
    if (escritaBloqueada()) return;
    var coletado = coletarConfig();
    var erro = validarNaTela(coletado);
    if (erro) return toast(erro, 'warning');
    try {
      var r = await apiAdmin({ action: 'saveDraft', config: coletado.config });
      SH.draft = { config: r.config || coletado.config, updatedAt: r.updatedAt };
      atualizarEstado();
      toast('Rascunho salvo em ' + dataHoraCurta(r.updatedAt) +
        '. O site continua como está até você publicar.', 'success');
    } catch (e) { toast(mensagemErroAmigavel(e), 'danger'); }
  };

  window.siteHapvidaDescartarRascunho = async function () {
    if (escritaBloqueada()) return;
    if (!SH.published) return;
    var confirmar = typeof _confirmar === 'function'
      ? await _confirmar('Descartar o rascunho e voltar ao que está publicado?', 'Descartar', 'btn-warning')
      : window.confirm('Descartar o rascunho e voltar ao que está publicado?');
    if (!confirmar) return;
    try {
      var r = await apiAdmin({ action: 'saveDraft', config: SH.published.config });
      SH.draft = { config: SH.published.config, updatedAt: r.updatedAt };
      el('shPrecosBusca').value = '';
      aplicarConfigNaTela(SH.published.config);
      toast('Rascunho descartado.', 'success');
    } catch (e) { toast(mensagemErroAmigavel(e), 'danger'); }
  };

  window.siteHapvidaAbrirPublicar = function () {
    if (escritaBloqueada()) return;
    var coletado = coletarConfig();
    var erro = validarNaTela(coletado);
    if (erro) return toast(erro, 'warning');
    var alteracoes = contarAlteracoes(SH.published.config, coletado.config);
    var linhas = [];
    linhas.push('<strong>' + alteracoes.conteudo + '</strong> alteração(ões) de conteúdo (banner/campanha/textos/depoimentos)');
    if (coletado.config.prices) {
      linhas.push('<strong>' + alteracoes.precos + '</strong> preço(s) diferente(s) do vigente, em tabela completa de ' +
        Object.keys(coletado.config.prices).length + ' valores');
      var d = diferencasPrecos().diffs.slice(0, 10);
      if (d.length) {
        linhas.push(d.map(function (x) {
          return esc(rotuloPreco(x.chave)) + ': ' + moeda(x.antes) + ' → <strong>' + moeda(x.depois) + '</strong>';
        }).join('<br>') + (alteracoes.precos > 10 ? '<br>… e mais ' + (alteracoes.precos - 10) + ' (veja em Ver diferenças).' : ''));
      }
    } else if (SH.published.config.prices) {
      linhas.push('Preços voltam ao <strong>padrão embutido do site</strong> (tabela editada sai do ar).');
    } else {
      linhas.push('Preços continuam no padrão embutido do site.');
    }
    if (coletado.config.campaign && !coletado.config.campaign.discount75Enabled) {
      linhas.push('<span class="text-danger fw-bold">Atenção: o 75% OFF será desligado no site.</span>');
    }
    if (!alteracoes.conteudo && !alteracoes.precos && !alteracoes.modoPrecos) {
      linhas.push('<span class="text-muted">Nenhuma alteração em relação ao publicado.</span>');
    }
    el('shPublicarResumo').innerHTML = linhas.join('<br>');
    el('shPublicarConfirmacao').checked = false;
    el('shBtnPublicarConfirmar').disabled = true;
    bootstrap.Modal.getOrCreateInstance(el('shModalPublicar')).show();
  };
  window.siteHapvidaPublicarConfirmacaoMudou = function () {
    el('shBtnPublicarConfirmar').disabled =
      !el('shPublicarConfirmacao').checked || !SH.estadoConfiavel;
  };
  window.siteHapvidaPublicar = async function () {
    if (escritaBloqueada()) return;
    if (!el('shPublicarConfirmacao').checked) return;
    var coletado = coletarConfig();
    var erro = validarNaTela(coletado);
    if (erro) return toast(erro, 'warning');
    var btn = el('shBtnPublicarConfirmar');
    btn.disabled = true;
    try {
      var r = await apiAdmin({ action: 'publish', config: coletado.config, confirm: true });
      bootstrap.Modal.getInstance(el('shModalPublicar'))?.hide();
      aplicarPublicacaoLocal(r, coletado.config);
      toast('Publicado em ' + dataHoraCurta(r.publishedAt) + ' (versão ' + r.version +
        '). Confirmando no site…', 'success');
      var confirmado = await confirmarVersaoNoSite(r.version);
      toast(confirmado
        ? 'Versão ' + r.version + ' confirmada na configuração pública. Para visitantes, o cache pode segurar a anterior por até ~5 minutos.'
        : 'Publicado (versão ' + r.version + '), mas a confirmação pública ainda não voltou — o cache pode segurar por alguns minutos; não precisa publicar de novo.',
        confirmado ? 'success' : 'warning');
      await carregarTudo(false);
    } catch (e) {
      toast(mensagemErroAmigavel(e), 'danger');
      btn.disabled = false;
    }
  };

  // ---------- histórico ----------
  function renderHistorico() {
    var lista = el('shHistoricoLista');
    if (!SH.history.length) {
      lista.innerHTML = '<p class="text-muted small mb-0">Nenhuma versão publicada pelo painel ainda. A primeira publicação aparece aqui e pode ser restaurada depois.</p>';
      return;
    }
    lista.innerHTML = '<div class="table-responsive"><table class="table table-sm align-middle"><thead><tr>' +
      '<th>Versão</th><th>Publicada em</th><th>Por</th><th>Resumo</th><th></th></tr></thead><tbody>' +
      SH.history.map(function (h) {
        return '<tr><td><strong>v' + esc(h.version) + '</strong></td><td>' + dataHora(h.publishedAt) + '</td><td>' +
          esc(h.publishedBy || '—') + '</td><td class="small">' + esc(h.summary || '') + '</td>' +
          '<td><button class="btn btn-outline-primary btn-sm"' + (SH.estadoConfiavel ? '' : ' disabled') + ' onclick="siteHapvidaRestaurar(\'' + esc(h.id) + '\',' + Number(h.version) + ')">Restaurar</button></td></tr>';
      }).join('') + '</tbody></table></div>';
  }
  window.siteHapvidaRestaurar = async function (historyId, versao) {
    if (escritaBloqueada()) return;
    var confirmar = typeof _confirmar === 'function'
      ? await _confirmar('Restaurar a v' + versao + '? Ela será publicada como uma nova versão no site.', 'Restaurar e publicar', 'btn-warning')
      : window.confirm('Restaurar a v' + versao + ' como nova versão publicada?');
    if (!confirmar) return;
    try {
      var r = await apiAdmin({ action: 'restore', historyId: historyId, confirm: true });
      aplicarPublicacaoLocal(r, SH.published.config);
      toast('Versão ' + versao + ' restaurada e publicada em ' + dataHoraCurta(r.publishedAt) +
        ' (versão ' + r.version + '). Confirmando no site…', 'success');
      var confirmado = await confirmarVersaoNoSite(r.version);
      toast(confirmado
        ? 'Versão ' + r.version + ' confirmada na configuração pública. Para visitantes, o cache pode segurar a anterior por até ~5 minutos.'
        : 'Restaurado (versão ' + r.version + '), mas a confirmação pública ainda não voltou — o cache pode segurar por alguns minutos; não precisa restaurar de novo.',
        confirmado ? 'success' : 'warning');
      await carregarTudo(false);
    } catch (e) { toast(mensagemErroAmigavel(e), 'danger'); }
  };

  // ---------- zerar métricas (marcador de corte, sem apagar nada) ----------
  window.siteHapvidaZerarMetricas = function () {
    if (escritaBloqueada()) return;
    var antigo = el('shModalZerarMetricas');
    if (antigo) antigo.remove();
    var wrap = document.createElement('div');
    wrap.innerHTML =
      '<div class="modal fade" id="shModalZerarMetricas" tabindex="-1" style="z-index:10020!important">' +
      '<div class="modal-dialog modal-dialog-centered"><div class="modal-content" style="background:var(--card)">' +
      '<div class="modal-header"><h5 class="modal-title"><i class="bi bi-eraser me-2"></i>Zerar métricas do site</h5>' +
      '<button type="button" class="btn-close" data-sh-zerar-cancelar aria-label="Fechar"></button></div>' +
      '<div class="modal-body">' +
      '<p class="small">As métricas do site voltam a contar do zero a partir de agora: visitas, page views, simulações, cliques no WhatsApp, visitantes/bounce/online, páginas, referrers, UTM, países, dispositivos, navegadores, sistemas, funil e comparativo por código.</p>' +
      '<p class="small"><strong>Não apaga nada:</strong> leads, clientes, propostas, vendas, conteúdo, preços e histórico de versões ficam exatamente como estão. Os eventos antigos também não são destruídos — só deixam de entrar nas contas.</p>' +
      '<label class="form-label small" for="shZerarConfirmacao">Para confirmar, digite <strong>ZERAR</strong>:</label>' +
      '<input type="text" class="form-control" id="shZerarConfirmacao" autocomplete="off" placeholder="ZERAR">' +
      '</div><div class="modal-footer">' +
      '<button class="btn btn-secondary" data-sh-zerar-cancelar>Cancelar</button>' +
      '<button class="btn btn-danger" id="shBtnZerarConfirmar" disabled>Zerar métricas</button>' +
      '</div></div></div></div>';
    document.body.appendChild(wrap.firstElementChild);
    var modalEl = el('shModalZerarMetricas');
    var modal = new bootstrap.Modal(modalEl, { backdrop: 'static' });
    var input = el('shZerarConfirmacao');
    var btn = el('shBtnZerarConfirmar');
    input.addEventListener('input', function () { btn.disabled = input.value !== 'ZERAR'; });
    modalEl.querySelectorAll('[data-sh-zerar-cancelar]').forEach(function (b) {
      b.addEventListener('click', function () { modal.hide(); });
    });
    modalEl.addEventListener('hidden.bs.modal', function () {
      modalEl.remove();
      document.querySelectorAll('.modal-backdrop').forEach(function (b, i, a) {
        if (i < a.length - 1 || !document.querySelector('.modal.show')) b.remove();
      });
      if (document.querySelector('.modal.show')) document.body.classList.add('modal-open');
    });
    btn.addEventListener('click', async function () {
      if (escritaBloqueada()) return;
      if (input.value !== 'ZERAR') return;
      btn.disabled = true;
      try {
        var r = await apiAdmin({ action: 'resetMetrics', confirmText: 'ZERAR' });
        SH.metricsResetAt = r.metricsResetAt;
        modal.hide();
        toast('Métricas zeradas em ' + dataHora(r.metricsResetAt) + '. Leads e vendas não foram tocados.', 'success');
        await siteHapvidaFiltroMudou();
        marcarAtualizado();
      } catch (e) {
        toast(mensagemErroAmigavel(e), 'danger');
        btn.disabled = input.value !== 'ZERAR';
      }
    });
    modal.show();
    setTimeout(function () {
      var bd = document.querySelectorAll('.modal-backdrop');
      if (bd.length) bd[bd.length - 1].style.setProperty('z-index', '10015', 'important');
      input.focus();
    }, 50);
  };

  // ---------- navegação / filtros / carga ----------
  window.siteHapvidaSecao = function (secao) {
    document.querySelectorAll('#shSubNav .nav-link').forEach(function (b) {
      b.classList.toggle('active', b.getAttribute('data-sh-section') === secao);
    });
    ['funil', 'meta', 'leads', 'conteudo', 'precos', 'historico'].forEach(function (nome) {
      var div = el('shSecao' + nome.charAt(0).toUpperCase() + nome.slice(1));
      if (div) div.style.display = nome === secao ? '' : 'none';
    });
    if (secao === 'meta') siteHapvidaMetaCarregar();
    if (secao === 'leads') renderLeadsRecentes();
    if (secao === 'funil') renderFunil();
  };


  // ---------- atualização automática das métricas (60s, meta+delta, quota Firestore) ----------
  // Atualiza só funil/gráficos/leads (e Meta se a seção estiver aberta),
  // preservando filtros e NUNCA tocando em rascunho de conteúdo/preços,
  // modal aberto ou estado de edição. Pausa com a aba oculta e retoma ao
  // voltar; falha mantém os números exibidos, sem toast repetido.
  var AUTO_INTERVALO_MS = 60 * 1000;
  function marcarAtualizado() {
    SH.ultimaAtualizacao = new Date();
    var alvo = el('shAoVivo');
    if (alvo) {
      var hora = SH.ultimaAtualizacao.toLocaleTimeString('pt-BR');
      alvo.innerHTML = '<span style="color:#00a381;">●</span> ao vivo · atualizado às ' + hora;
    }
  }
  async function atualizarMetricasAutomatico() {
    if (!SH.loaded || SH.loading || SH.autoAtualizando) return;
    if (typeof document !== 'undefined' && document.hidden) return;
    var pane = el('siteHapvidaTab');
    if (!pane || pane.offsetParent === null && !pane.classList.contains('active')) return;
    if (document.querySelector('.modal.show')) return; // modal aberto (inclusive o de zerar, no body): não mexer
    var periodo = periodoSelecionado('sh');
    if (!periodo) return;
    var codigo = el('shCodigoFiltro').value;
    var site = siteSelecionado();
    SH.autoAtualizando = true;
    try {
      var funnel = await apiAdmin({ action: 'funnel', periodo: periodo.periodo, startDate: periodo.startDate, endDate: periodo.endDate, code: codigo, site: site });
      // Filtro mudou durante a busca: descarta o resultado velho.
      var atual = periodoSelecionado('sh');
      if (!atual || atual.chave !== periodo.chave || el('shCodigoFiltro').value !== codigo || siteSelecionado() !== site) return;
      // Degradado não zera: mantém o último funil bom do mesmo filtro.
      var aceitou = aceitarFunil(funnel, periodo, codigo, site);
      renderFunil();
      renderLeadsRecentes();
      var secaoMeta = el('shSecaoMeta');
      if (secaoMeta && secaoMeta.style.display !== 'none' && SH.meta) {
        try { await siteHapvidaMetaCarregar(true); } catch (e) { /* mantém o exibido */ }
      }
      if (aceitou && !SH.funnelIndisponivel) {
        marcarAtualizado();
      } else {
        var alvoDegradado = el('shAoVivo');
        if (alvoDegradado) {
          alvoDegradado.innerHTML = '<span style="color:#f26522;">●</span> eventos indisponíveis (possível quota) — números mantidos';
        }
      }
    } catch (e) {
      var alvo = el('shAoVivo');
      if (alvo) alvo.innerHTML = '<span style="color:#f26522;">●</span> reconectando… números mantidos';
    } finally {
      SH.autoAtualizando = false;
    }
  }
  function iniciarAtualizacaoAutomatica() {
    if (SH.autoTimer) return;
    SH.autoTimer = setInterval(atualizarMetricasAutomatico, AUTO_INTERVALO_MS);
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) atualizarMetricasAutomatico();
    });
  }

  function limparNumerosAoTrocarFiltro() {
    // Nunca mostrar número do filtro anterior sob o rótulo novo.
    SH.funnel = null; SH.meta = null; SH.funnelIndisponivel = false;
    if (el('shCards')) el('shCards').innerHTML = '<p class="text-muted small">Carregando filtro selecionado…</p>';
    if (el('shMetaConteudo')) el('shMetaConteudo').innerHTML = '<p class="text-muted small">Carregando filtro selecionado…</p>';
  }
  window.siteHapvidaSiteMudou = async function () {
    limparNumerosAoTrocarFiltro();
    renderLeadsRecentes();
    await siteHapvidaFiltroMudou();
    var secaoMeta = el('shSecaoMeta');
    if ((secaoMeta && secaoMeta.style.display !== 'none') || SH.meta) {
      await siteHapvidaMetaCarregar(false);
    }
  };

  window.siteHapvidaFiltroMudou = async function () {
    var periodo = periodoSelecionado('sh');
    if (!periodo) return;
    try {
      var codigo = el('shCodigoFiltro').value;
      var site = siteSelecionado();
      var funnel = await apiAdmin({ action: 'funnel', periodo: periodo.periodo, startDate: periodo.startDate, endDate: periodo.endDate, code: codigo, site: site });
      if (!aceitarFunil(funnel, periodo, codigo, site)) {
        toast('Eventos indisponíveis agora (possível quota) — mantendo os últimos números bons.', 'warning');
      }
      renderFunil();
    } catch (e) {
      // Mantém o último funil bom e os leads já exibidos: só avisa o erro.
      toast(mensagemErroAmigavel(e), 'danger');
      if (SH.funnel) renderFunil();
      renderLeadsRecentes();
    }
  };

  async function carregarPrecosPadrao() {
    try {
      var r = await fetch(PRECO_DEFAULTS_URL, { headers: { Accept: 'application/json' } });
      if (!r.ok) throw new Error('http ' + r.status);
      var data = await r.json();
      if (!data || !data.prices || !Object.keys(data.prices).length) throw new Error('formato inválido');
      SH.defaults = data; SH.defaultsError = false;
      el('shPrecosAviso').className = 'alert alert-info small';
      el('shPrecosAviso').textContent = 'Tabela padrão do site carregada: ' + Object.keys(data.prices).length +
        ' valores' + (data.referenceDate ? ' (referência ' + data.referenceDate + ')' : '') + '.';
    } catch (e) {
      SH.defaults = null; SH.defaultsError = true;
      el('shPrecosAviso').className = 'alert alert-warning small';
      el('shPrecosAviso').textContent = 'Não consegui carregar a tabela padrão de preços do site — a edição de preços está desativada (nenhum valor é inventado). Conteúdo e funil continuam funcionando.';
      el('shPrecosEditar').disabled = true;
    }
  }

  async function carregarTudo(manterEdicao) {
    if (SH.loading) return;
    SH.loading = true;
    try {
      var estado = await apiAdmin({ action: 'getState' });
      var indisponiveis = Array.isArray(estado.unavailable) ? estado.unavailable : [];
      if (indisponiveis.length) {
        // Degradado (fonte falhou ou veio stale, ex.: quota/429): NÃO
        // substitui o último dado bom pelo padrão, NÃO reaplica config
        // na tela por cima da edição e bloqueia publicar/salvar/zerar
        // até um getState íntegro. Sem dado bom anterior, mostra o que
        // veio só para visualização, com banner e escrita bloqueada.
        SH.indisponiveis = indisponiveis;
        SH.estadoConfiavel = false;
        if (!SH.ultimoEstadoBom) {
          SH.published = estado.published;
          SH.draft = estado.draft;
          SH.history = estado.history || [];
          SH.eventsStartedAt = estado.eventsStartedAt;
          SH.metricsResetAt = estado.metricsResetAt || null;
          await carregarPrecosPadrao();
          if (!manterEdicao) {
            aplicarConfigNaTela((SH.draft && SH.draft.config) || SH.published.config);
          } else {
            atualizarEstado();
          }
        } else {
          atualizarEstado();
        }
        renderHistorico();
        renderLeadsRecentes();
        SH.loaded = true;
        iniciarAtualizacaoAutomatica();
        toast('Dados indisponíveis agora (possível quota) — mantendo o último dado bom e bloqueando escrita até carregar íntegro.', 'warning');
      } else {
        SH.indisponiveis = [];
        SH.estadoConfiavel = true;
        SH.ultimoEstadoBom = true;
        SH.published = estado.published;
        SH.draft = estado.draft;
        SH.history = estado.history || [];
        SH.eventsStartedAt = estado.eventsStartedAt;
        SH.metricsResetAt = estado.metricsResetAt || null;
        await carregarPrecosPadrao();
        if (!manterEdicao) {
          aplicarConfigNaTela((SH.draft && SH.draft.config) || SH.published.config);
        } else {
          atualizarEstado();
        }
        renderHistorico();
        renderLeadsRecentes();
        SH.loaded = true;
        marcarAtualizado();
        iniciarAtualizacaoAutomatica();
      }
      try {
        var periodo = periodoSelecionado('sh');
        if (!periodo) throw new Error('periodo_invalido');
        var codigo = el('shCodigoFiltro').value;
        var site = siteSelecionado();
        var funnel = await apiAdmin({ action: 'funnel', periodo: periodo.periodo, startDate: periodo.startDate, endDate: periodo.endDate, code: codigo, site: site });
        aceitarFunil(funnel, periodo, codigo, site);
        renderFunil();
      } catch (e) {
        // Funil falhou, mas conteúdo/preços/leads já estão na tela: mantém
        // o último funil bom (se houver) e os leads; só avisa.
        SH.funnelIndisponivel = true;
        toast(mensagemErroAmigavel(e), 'danger');
        if (SH.funnel) renderFunil();
        renderLeadsRecentes();
      }
    } catch (e) {
      // Falha total do getState também bloqueia escrita até recarregar
      // íntegro; o último dado bom continua na tela.
      SH.indisponiveis = ['getState'];
      SH.estadoConfiavel = false;
      if (SH.published) {
        atualizarEstado();
      } else {
        el('shEstadoBar').innerHTML = '<span class="text-danger">Não foi possível carregar o painel do site: ' +
          esc(mensagemErroAmigavel(e)) + '</span>' + bannerIndisponivelHtml();
        aplicarBloqueioEscrita();
      }
      renderHistorico();
      renderLeadsRecentes();
      toast(mensagemErroAmigavel(e), 'danger');
    } finally {
      SH.loading = false;
    }
  }

  window.siteHapvidaRecarregar = async function () {
    if (SH.loaded && SH.published) {
      // So avisa se a tela tem mudanca ainda nao salva como rascunho:
      // rascunho salvo volta igual ao recarregar, nao se perde.
      var estado = estadoPainel(SH.published.config, SH.draft && SH.draft.config, coletarConfig().config);
      if (estado.telaDiferePublicado && !estado.telaIgualRascunhoSalvo) {
        var confirmar = typeof _confirmar === 'function'
          ? await _confirmar('Recarregar descarta alterações não salvas da tela. Continuar?', 'Recarregar', 'btn-warning')
          : window.confirm('Recarregar descarta alterações não salvas da tela. Continuar?');
        if (!confirmar) return;
      }
    }
    carregarTudo(false);
  };

  // Chamado pelo index.html quando os leads chegam/mudam (loadAll e
  // listener em tempo real): sem isto o painel ficava com o retrato da
  // primeira carga (ex.: Leads=0 se abriu antes dos leads chegarem).
  window.siteHapvidaLeadsAtualizados = function () {
    if (!el('siteHapvidaTab')) return;
    if (SH.funnel) renderFunil();
    renderLeadsRecentes();
    if (SH.meta) renderMeta();
  };

  window.siteHapvidaInit = function () {
    // Site Hapvida e so do dono (Leonardo): nao-dono nao inicializa
    // nem busca dado nenhum (servidor tambem nega com 403).
    var perfil = window.currentProfile;
    var usuario = window.currentUser;
    var ehDono = !!usuario && !!perfil && (perfil.isOwner === true
      || (perfil.organizationId === usuario.uid
        && ['gerente', 'admin'].includes(String(perfil.role || '').toLowerCase())));
    if (!ehDono) return;
    if (!SH.loaded) carregarTudo(false);
    else { renderFunil(); renderLeadsRecentes(); }
  };

  // Qualquer edição na aba atualiza a faixa de estado (rascunho sujo).
  var pane = el('siteHapvidaTab');
  if (pane) pane.addEventListener('input', function () { if (SH.published) atualizarEstado(); });
  // Antes do primeiro getState íntegro, escrita já nasce bloqueada.
  aplicarBloqueioEscrita();
})();
