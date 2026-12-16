/* Funil de vendas, meta do mês e aniversários.
   Usa somente dados já carregados (clients/leadsData): nenhuma leitura
   extra ao Firestore, nenhum polling. Mensagem de aniversário é editável
   e só abre o WhatsApp ao clicar — sem envio automático. */
(function (global) {
  'use strict';
  function dataStr(v) { return String(v || '').slice(0, 10); }
  function dois(n) { return String(n).padStart(2, '0'); }
  function formatarData(d) { return d.getFullYear() + '-' + dois(d.getMonth() + 1) + '-' + dois(d.getDate()); }
  // Janela padrão (crm-periodos.js): Todos/30/60/90/120/180/Mês atual/
  // Intervalo personalizado. Fallback local só p/ teste isolado do módulo.
  function janelaPeriodo(periodo, hoje, inicio, fim) {
    if (global.crmPeriodos) {
      return global.crmPeriodos.resolver({ periodo: periodo || 'mes', startDate: inicio || '', endDate: fim || '' }, hoje);
    }
    var h = hoje || new Date();
    var hojeStr = formatarData(h);
    var p = periodo || 'mes';
    if (p === 'todos' || p === '') return { periodo: 'todos', startDate: null, endDate: hojeStr };
    if (p === 'intervalo' || p === 'custom') {
      if (!inicio || !fim || inicio > fim) return { error: 'invalid_period', periodo: 'intervalo', mensagem: 'Informe a data inicial e a data final para aplicar o intervalo personalizado.' };
      return { periodo: 'intervalo', startDate: inicio, endDate: fim };
    }
    if (p === 'mes') return { periodo: 'mes', startDate: hojeStr.slice(0, 7) + '-01', endDate: hojeStr };
    var dias = Number(p);
    if ([30, 60, 90, 120, 180].indexOf(dias) < 0) return { error: 'invalid_period', periodo: p, mensagem: 'Período inválido.' };
    return { periodo: p, startDate: formatarData(new Date(h.getFullYear(), h.getMonth(), h.getDate() - (dias - 1))), endDate: hojeStr };
  }
  function inicioPeriodo(periodo, hoje) {
    var j = janelaPeriodo(periodo || 'mes', hoje);
    return j.startDate || '';
  }
  function noPeriodo(data, janela) {
    if (!janela || janela.error) return false;
    if (janela.periodo === 'todos') return true;
    var d = dataStr(data);
    return !!d && d >= janela.startDate && d <= janela.endDate;
  }
  function implantado(c) { return c && (c.status === 'Implantado' || c.status === 'Vendido' || !!c.dataImplantacao); }
  function pago(c) {
    if (!c) return false;
    if (c.dataPagamento) return true;
    return (c.pagamentos || []).some(function (p) { return /pago|recebido|quitado/i.test(String(p && p.status || '')); });
  }
  function funilVendas(leads, clients, periodo, hoje, inicio, fim) {
    var janela = janelaPeriodo(periodo || 'mes', hoje, inicio, fim);
    var ls = janela.error ? [] : (leads || []).filter(function (l) { return noPeriodo(l.abertura || l.createdAt || l.data, janela); });
    var propostas = janela.error ? [] : (clients || []).filter(function (c) { return noPeriodo(c.data || c.createdAt, janela) && c.status !== 'Desistiu'; });
    var implantacoes = propostas.filter(implantado);
    var pagamentos = implantacoes.filter(pago);
    var etapas = [
      { id: 'leads', rotulo: 'Leads', valor: ls.length },
      { id: 'propostas', rotulo: 'Propostas', valor: propostas.length },
      { id: 'implantacao', rotulo: 'Implantação', valor: implantacoes.length },
      { id: 'pagamento', rotulo: 'Pagamento', valor: pagamentos.length }
    ];
    etapas.forEach(function (e, i) {
      e.conversaoAnterior = i === 0 ? null : (etapas[i - 1].valor > 0 ? Math.round(e.valor / etapas[i - 1].valor * 1000) / 10 : null);
      e.conversaoTotal = etapas[0].valor > 0 ? Math.round(e.valor / etapas[0].valor * 1000) / 10 : null;
    });
    return { periodo: janela.periodo, inicio: janela.startDate, fim: janela.endDate, erro: janela.error || null, mensagem: janela.mensagem || '', etapas: etapas };
  }
  function valorDe(c) {
    if (typeof global._getValorEfetivo === 'function') { try { return Number(global._getValorEfetivo(c)) || 0; } catch (e) { /* segue */ } }
    var v = c && (c.valorComDescontoNum != null ? c.valorComDescontoNum : c.valorComDesconto);
    if (typeof v === 'number') return v;
    return Number(String(v || '').replace(/[^\d,.-]/g, '').replace(/\./g, '').replace(',', '.')) || 0;
  }
  function metaMes(clients, config, hoje) {
    var cfg = config || {};
    var inicio = inicioPeriodo('mes', hoje);
    var janelaMes = janelaPeriodo('mes', hoje); var doMes = (clients || []).filter(function (c) { return noPeriodo(c.data || c.createdAt, janelaMes) && c.status !== 'Desistiu'; });
    var vendas = doMes.length;
    var valor = doMes.reduce(function (a, c) { return a + valorDe(c); }, 0);
    var metaVendas = Math.max(0, parseInt(cfg.metaVendas, 10) || 0);
    var metaValor = Math.max(0, Number(cfg.metaValor) || 0);
    var comissaoPct = Math.max(0, Number(cfg.comissaoPct) || 0);
    return {
      vendas: vendas, valor: valor, metaVendas: metaVendas, metaValor: metaValor, comissaoPct: comissaoPct,
      comissaoEstimada: valor * comissaoPct / 100,
      faltaVendas: Math.max(0, metaVendas - vendas), faltaValor: Math.max(0, metaValor - valor),
      progressoVendas: metaVendas > 0 ? Math.min(100, Math.round(vendas / metaVendas * 100)) : null,
      progressoValor: metaValor > 0 ? Math.min(100, Math.round(valor / metaValor * 100)) : null
    };
  }
  function proximosAniversarios(pessoas, hoje, dias) {
    var h = hoje || new Date(); h = new Date(h.getFullYear(), h.getMonth(), h.getDate());
    var limite = dias == null ? 30 : dias;
    return (pessoas || []).map(function (p) {
      var nasc = dataStr(p && (p.dataNascimento || p.nascimento));
      if (!/^\d{4}-\d{2}-\d{2}$/.test(nasc)) return null;
      var mes = Number(nasc.slice(5, 7)) - 1, dia = Number(nasc.slice(8, 10));
      var prox = new Date(h.getFullYear(), mes, dia);
      if (prox < h) prox = new Date(h.getFullYear() + 1, mes, dia);
      var emDias = Math.round((prox - h) / 86400000);
      if (emDias > limite) return null;
      return { id: p.id || '', nome: p.nomeTitular || p.nome || 'Cliente', telefone: p.telefoneTitular || p.telefone || '', dataNascimento: nasc, proximo: prox.toISOString().slice(0, 10), emDias: emDias, idade: prox.getFullYear() - Number(nasc.slice(0, 4)) };
    }).filter(Boolean).sort(function (a, b) { return a.emDias - b.emDias || a.nome.localeCompare(b.nome); });
  }
  function mensagemAniversario(nome) {
    var primeiro = String(nome || '').trim().split(/\s+/)[0] || '';
    return 'Olá' + (primeiro ? ', ' + primeiro : '') + '! Parabéns pelo seu aniversário! Desejo muita saúde e felicidade. Um abraço, Leonardo.';
  }
  function waLink(tel, mensagem) {
    if (global.crmIntegracoes && global.crmIntegracoes.waLink) return global.crmIntegracoes.waLink(tel, mensagem);
    var d = String(tel || '').replace(/\D/g, '');
    if (d.length === 10 || d.length === 11) d = '55' + d;
    return d.length >= 12 ? 'https://wa.me/' + d + '?text=' + encodeURIComponent(mensagem || '') : '';
  }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function moeda(v) { return typeof global.formatarMoeda === 'function' ? global.formatarMoeda(v) : 'R$ ' + Number(v || 0).toFixed(2).replace('.', ','); }
  function configAtual() {
    var cfg = {};
    try { cfg = JSON.parse(global.localStorage.getItem('crmMetaMesConfig') || '{}') || {}; } catch (e) { cfg = {}; }
    var mv = document.getElementById('anMetaVendas'), mvl = document.getElementById('anMetaValor'), cp = document.getElementById('anComissaoPct');
    if (mv && mv.value !== '') cfg.metaVendas = mv.value;
    if (mvl && mvl.value !== '') cfg.metaValor = mvl.value;
    if (cp && cp.value !== '') cfg.comissaoPct = cp.value;
    return cfg;
  }
  function renderFunil() {
    var el = document.getElementById('funilVendasDashboard'); if (!el) return;
    var periodo = (document.getElementById('funilPeriodo') || {}).value || 'mes';
    var personalizado = periodo === 'intervalo';
    ['funilDataInicioWrap', 'funilDataFimWrap'].forEach(function (id) {
      var wrap = document.getElementById(id);
      if (wrap) wrap.style.display = personalizado ? 'block' : 'none';
    });
    var inicio = (document.getElementById('funilDataInicio') || {}).value || '';
    var fim = (document.getElementById('funilDataFim') || {}).value || '';
    var fimInput = document.getElementById('funilDataFim');
    if (fimInput) fimInput.min = inicio || '';
    var f = funilVendas(global.leadsData || [], global.clients || [], periodo, null, inicio, fim);
    var feedback = document.getElementById('funilPeriodoFeedback');
    if (feedback) feedback.textContent = f.erro ? f.mensagem : '';
    var max = Math.max.apply(null, f.etapas.map(function (e) { return e.valor; }).concat([1]));
    var cores = ['#29a3e8', '#0057b8', '#00a381', '#f26522'];
    el.innerHTML = f.etapas.map(function (e, i) {
      var conv = e.conversaoAnterior == null ? '' : ' <span class="text-muted">(' + String(e.conversaoAnterior).replace('.', ',') + '% da etapa anterior)</span>';
      return '<div class="mb-2"><div class="d-flex justify-content-between small mb-1"><span>' + esc(e.rotulo) + conv + '</span><strong>' + e.valor + '</strong></div>' +
        '<div class="progress" style="height:14px"><div class="progress-bar" role="progressbar" style="width:' + Math.round(e.valor / max * 100) + '%;background:' + cores[i] + '" aria-valuenow="' + e.valor + '"></div></div></div>';
    }).join('') + '<div class="small text-muted">Status reais dos leads e propostas já carregados, sem leitura extra ao banco.</div>';
  }
  function renderMeta() {
    var el = document.getElementById('metaMesDashboard'); if (!el) return;
    var cfg = configAtual();
    var m = metaMes(global.clients || [], cfg);
    function barra(pct, cor) { return pct == null ? '' : '<div class="progress mb-2" style="height:12px"><div class="progress-bar" style="width:' + pct + '%;background:' + cor + '"></div></div>'; }
    el.innerHTML =
      '<div class="d-flex justify-content-between small mb-1"><span>Vendas no mês</span><strong>' + m.vendas + (m.metaVendas ? ' / ' + m.metaVendas : '') + '</strong></div>' + barra(m.progressoVendas, '#0057b8') +
      '<div class="d-flex justify-content-between small mb-1"><span>Valor</span><strong>' + moeda(m.valor) + (m.metaValor ? ' / ' + moeda(m.metaValor) : '') + '</strong></div>' + barra(m.progressoValor, '#00a381') +
      '<div class="d-flex justify-content-between small mb-1"><span>Comissão estimada' + (m.comissaoPct ? ' (' + String(m.comissaoPct).replace('.', ',') + '%)' : '') + '</span><strong>' + (m.comissaoPct ? moeda(m.comissaoEstimada) : 'defina o %') + '</strong></div>' +
      '<div class="small mb-3">' + (m.metaVendas || m.metaValor ? 'Faltam <strong>' + m.faltaVendas + ' venda(s)</strong>' + (m.metaValor ? ' e <strong>' + moeda(m.faltaValor) + '</strong>' : '') + ' para a meta.' : 'Defina a meta e o % de comissão abaixo.') + '</div>' +
      '<div class="row g-2 align-items-end"><div class="col-4"><label class="small">Meta vendas</label><input type="number" min="0" id="metaMesVendasInput" class="form-control form-control-sm" value="' + esc(cfg.metaVendas || '') + '"></div>' +
      '<div class="col-4"><label class="small">Meta R$</label><input type="number" min="0" step="0.01" id="metaMesValorInput" class="form-control form-control-sm" value="' + esc(cfg.metaValor || '') + '"></div>' +
      '<div class="col-4"><label class="small">% comissão</label><input type="number" min="0" step="0.1" id="metaMesComissaoInput" class="form-control form-control-sm" placeholder="0" value="' + esc(cfg.comissaoPct || '') + '"></div></div>' +
      '<button type="button" class="btn btn-primary btn-sm mt-2" onclick="crmFunilMetaAniv.salvarMeta()"><i class="bi bi-save me-1"></i>Salvar meta</button>';
  }
  function salvarMeta() {
    var cfg = {
      metaVendas: document.getElementById('metaMesVendasInput').value,
      metaValor: document.getElementById('metaMesValorInput').value,
      comissaoPct: document.getElementById('metaMesComissaoInput').value
    };
    try { global.localStorage.setItem('crmMetaMesConfig', JSON.stringify(cfg)); } catch (e) { /* sem cache local */ }
    var mv = document.getElementById('anMetaVendas'), mvl = document.getElementById('anMetaValor'), cp = document.getElementById('anComissaoPct');
    if (mv) mv.value = cfg.metaVendas; if (mvl) mvl.value = cfg.metaValor; if (cp) cp.value = cfg.comissaoPct;
    if (typeof global.salvarMetas === 'function' && global.currentUser) global.salvarMetas();
    renderMeta();
  }
  function renderAniversarios() {
    var el = document.getElementById('aniversariosDashboard'); if (!el) return;
    var lista = proximosAniversarios((global.clients || []).concat(global.leadsData || []));
    if (!lista.length) { el.innerHTML = '<p class="small text-muted mb-0">Nenhum aniversário hoje ou nos próximos 30 dias. Preencha a <strong>Data de nascimento</strong> na ficha do cliente.</p>'; return; }
    el.innerHTML = lista.map(function (a, i) {
      var quando = a.emDias === 0 ? '<span class="badge bg-danger">hoje</span>' : 'em ' + a.emDias + ' dia(s)';
      var msg = mensagemAniversario(a.nome);
      var link = waLink(a.telefone, msg);
      return '<div class="border-bottom py-2"><div class="d-flex justify-content-between gap-2"><strong>' + esc(a.nome) + '</strong><span class="small">' + quando + ' · faz ' + a.idade + ' anos</span></div>' +
        '<div class="input-group input-group-sm mt-1"><input type="text" class="form-control" id="anivMsg' + i + '" value="' + esc(msg) + '" aria-label="Mensagem de aniversário editável">' +
        (link ? '<a class="btn btn-success" target="_blank" rel="noopener" href="' + esc(link) + '" onclick="this.href=crmFunilMetaAniv.waLink(\'' + esc(a.telefone) + '\',document.getElementById(\'anivMsg' + i + '\').value)"><i class="bi bi-whatsapp"></i> Abrir</a>' : '<span class="input-group-text">sem telefone</span>') +
        '</div></div>';
    }).join('') + '<div class="small text-muted mt-2">Mensagem editável; nada é enviado automaticamente.</div>';
  }
  function render() { try { renderFunil(); } catch (e) { console.warn('funil:', e); } try { renderMeta(); } catch (e) { console.warn('metaMes:', e); } try { renderAniversarios(); } catch (e) { console.warn('aniversarios:', e); } }
  global.crmFunilMetaAniv = { funilVendas: funilVendas, metaMes: metaMes, proximosAniversarios: proximosAniversarios, mensagemAniversario: mensagemAniversario, waLink: waLink, render: render, renderFunil: renderFunil, renderMeta: renderMeta, renderAniversarios: renderAniversarios, salvarMeta: salvarMeta };
  if (typeof document !== 'undefined') document.addEventListener('DOMContentLoaded', render);
})(typeof window !== 'undefined' ? window : globalThis);
