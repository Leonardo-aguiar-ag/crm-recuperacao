/* CRM Enhancements — camada incremental de evolução do CRM. */
(function (window, document) {
  'use strict';

  const state = { lastFilters: null };
  const esc = value => String(value == null ? '' : value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const money = value => {
    if (typeof window.formatarMoeda === 'function') return window.formatarMoeda(Number(value) || 0);
    return (Number(value) || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  };
  const valueOf = client => typeof window._getValorEfetivo === 'function' ? Number(window._getValorEfetivo(client) || 0) : Number(client?.valorComDesconto || 0);
  const today = () => new Date().toISOString().slice(0, 10);
  const monthKey = date => String(date || '').slice(0, 7);
  const DEFAULT_STAGE_PROBABILITIES = Object.freeze({ 'Novo': 10, 'Em contato': 25, 'Proposta enviada': 45, 'Em análise': 60, 'Documentação pendente': 75, 'Em Cadência': 30, 'Outras etapas': 20 });
  const safePercent = (value, fallback) => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value)) ? Math.max(0, Math.min(100, Number(value))) : fallback;
  const projectionStorageKey = () => `crm-projection-settings:${window.currentUser?.uid || 'anon'}`;
  function projectionSettings() {
    const defaults = { conservativePercent: 75, optimisticUplift: 25, stageProbabilities: { ...DEFAULT_STAGE_PROBABILITIES } };
    try {
      const saved = JSON.parse(window.localStorage?.getItem(projectionStorageKey()) || '{}');
      defaults.conservativePercent = safePercent(saved.conservativePercent, defaults.conservativePercent);
      defaults.optimisticUplift = safePercent(saved.optimisticUplift, defaults.optimisticUplift);
      Object.keys(defaults.stageProbabilities).forEach(stage => {
        defaults.stageProbabilities[stage] = safePercent(saved.stageProbabilities?.[stage], defaults.stageProbabilities[stage]);
      });
    } catch (_) {}
    return defaults;
  }
  function saveProjectionSettings() {
    const card = document.getElementById('crmProjecaoAvancada');
    if (!card) return;
    const settings = projectionSettings();
    const conservative = card.querySelector('#crmProjectionConservative');
    const optimistic = card.querySelector('#crmProjectionOptimistic');
    if (conservative) settings.conservativePercent = safePercent(conservative.value, settings.conservativePercent);
    if (optimistic) settings.optimisticUplift = safePercent(optimistic.value, settings.optimisticUplift);
    card.querySelectorAll('[data-projection-stage]').forEach(input => {
      settings.stageProbabilities[input.dataset.projectionStage] = safePercent(input.value, settings.stageProbabilities[input.dataset.projectionStage] ?? 20);
    });
    try {
      window.localStorage?.setItem(projectionStorageKey(), JSON.stringify(settings));
      window.showToast?.('Premissas de projeção salvas neste navegador.', 'success');
      refreshEnhancements();
    } catch (_) {
      window.showToast?.('Não foi possível salvar as premissas neste navegador.', 'warning');
    }
  }
  function resetProjectionSettings() {
    try { window.localStorage?.removeItem(projectionStorageKey()); } catch (_) {}
    window.showToast?.('Premissas padrão restauradas.', 'info');
    refreshEnhancements();
  }
  const selectedPeriod = () => {
    const period = document.getElementById('anPeriodo')?.value || '90';
    const janela = window.crmPeriodos
      ? crmPeriodos.resolver({ periodo: period, startDate: document.getElementById('anDataInicio')?.value || '', endDate: document.getElementById('anDataFim')?.value || '' })
      : { error: 'invalid_period' };
    return { period, start: janela.startDate || '', end: janela.endDate || '', praca: document.getElementById('anPraca')?.value || '', vendedor: document.getElementById('anVendedor')?.value || '', valid: !janela.error, janela };
  };
  const getFilters = () => {
    const f = selectedPeriod();
    state.lastFilters = f;
    return f;
  };
  const clientMatches = (client, f) => {
    if (!f.valid || !client) return false;
    if (f.period !== 'todos' && (!client.data || client.data < f.start || (f.end && client.data > f.end))) return false;
    if (f.praca && client.praca !== f.praca) return false;
    if (f.vendedor) {
      const person = (window.pessoas || []).find(p => p.id === f.vendedor);
      if (client.vendedorId !== f.vendedor && client.codigo !== person?.codigo) return false;
    }
    return true;
  };
  const filteredClients = () => (window.clients || []).filter(c => clientMatches(c, getFilters()));
  const filteredLeads = () => {
    const f = getFilters();
    if (!f.valid) return [];
    return (window.leadsData || []).filter(l => {
      const d = String(l.abertura || l.createdAt || '').slice(0, 10);
      if (f.period !== 'todos' && (!d || d < f.start || (f.end && d > f.end))) return false;
      if (f.praca && l.praca !== f.praca) return false;
      if (f.vendedor && l.vendedorId !== f.vendedor && l.responsavelId !== f.vendedor) return false;
      return true;
    });
  };
  const installCard = (id, title, html, className = 'card card-custom mb-4') => {
    let card = document.getElementById(id);
    if (!card) {
      card = document.createElement('div');
      card.id = id;
      card.className = className;
      const anchor = document.querySelector('#analisesTab .card-custom:last-child') || document.getElementById('analisesTab');
      anchor?.parentNode?.insertBefore(card, anchor.nextSibling);
    }
    card.innerHTML = `<h6 class="fw-bold mb-3">${title}</h6>${html}`;
    return card;
  };


  const codigoCampanha = (x) => { const q = (x && x.quiz) || {}; const fontes = [x?.codigoOrigem, x?.campanha, x?.codigo, x?.codigoAnuncio, x?.origem, x?.fonte, x?.fonteVenda, x?.obs, x?.observacoes, x?.observacao, x?.etiquetas, x?.labels, q.codigo, q.origem];
    for (const f of fontes) for (const t of (Array.isArray(f) ? f : [f])) { const m = String(t || '').toUpperCase().match(/\b(SM1|OF1|LEAD1|SITE1|RMKT1|AMP1)\b/); if (m) return m[1]; } return ''; };
  const origemDe = (x) => codigoCampanha(x) || x?.origem || x?.fonteVenda || x?.fonte || x?.source || 'Não informado';
  const nomeVendedor = (x) => { const id = x?.vendedorId || x?.responsavelId || x?.codigo; const p = (window.pessoas || []).find(p => p.id === id || p.codigo === id);
    return p?.nome || x?.vendedorNome || x?.responsavelNome || x?.vendedor_nome || (id && !/^[A-Za-z0-9_-]{16,}$/.test(String(id)) ? id : 'Não Atribuído'); };
  const parseValorBR = (v) => { const t = String(v ?? '').trim().replace(/R\$\s*/i, ''); if (!t) return 0;
    return Math.max(0, Number(t.includes(',') ? t.replace(/\./g, '').replace(',', '.') : (/^\d{1,3}(\.\d{3})+$/.test(t) ? t.replace(/\./g, '') : t)) || 0); };

  function renderSourceDashboard() {
    const clients = filteredClients();
    const leads = filteredLeads();
    const rows = {};
    leads.forEach(l => { const k = origemDe(l); rows[k] ||= { leads: 0, propostas: 0, vendas: 0, valor: 0 }; rows[k].leads++; });
    clients.forEach(c => { const k = origemDe(c); rows[k] ||= { leads: 0, propostas: 0, vendas: 0, valor: 0 }; rows[k].propostas++; if (c.status === 'Implantado' || c.status === 'Vendido') rows[k].vendas++; rows[k].valor += valueOf(c); });
    const body = Object.entries(rows).sort((a, b) => b[1].valor - a[1].valor).map(([name, x]) => `<tr><td>${esc(name)}</td><td>${x.leads}</td><td>${x.propostas}</td><td>${x.vendas}</td><td>${x.propostas ? Math.round(x.vendas / x.propostas * 100) : 0}%</td><td>${money(x.valor)}</td></tr>`).join('') || '<tr><td colspan="6" class="text-muted">Sem dados no período.</td></tr>';
    installCard('crmOrigemDashboard', `Origem e retorno comercial <span class="small text-muted fw-normal">(${clients.length} propostas · ${leads.length} leads)</span>`, `<div class="table-responsive"><table class="table table-sm"><thead><tr><th>Origem</th><th>Leads</th><th>Propostas</th><th>Vendas</th><th>Conversão</th><th>Valor</th></tr></thead><tbody>${body}</tbody></table></div>`);
  }

  function renderSalesGoals() {
    const people = window.pessoas || [];
    const data = filteredClients();
    const by = {};
    data.forEach(c => { const key = c.vendedorId || c.codigo || '(sem vendedor)'; by[key] ||= { value: 0, sales: 0, people: 0 }; by[key].value += valueOf(c); if (c.status !== 'Desistiu') by[key].sales++; });
    const body = people.map(p => {
      const key = p.id || p.codigo; const actual = by[key] || by[p.codigo] || { value: 0, sales: 0 }; const goalValue = Number(p.metaValor || 0); const goalSales = Number(p.metaVendas || 0); const metaSuspeita = goalValue > 0 && goalValue < 100; const pctV = goalValue && !metaSuspeita ? Math.round(actual.value / goalValue * 100) : null; const pctS = goalSales ? Math.round(actual.sales / goalSales * 100) : 0;
      const action = ['admin','gerente','supervisor'].includes(String(window.userRole||'').toLowerCase()) ? `<button class="btn btn-sm btn-outline-primary" type="button" onclick="crmEditSellerGoal('${esc(p.id)}')">Editar</button>` : '<span class="text-muted">—</span>';
      return `<tr><td>${esc(p.nome || p.codigo || 'Vendedor')}</td><td>${actual.sales}</td><td>${goalSales}</td><td>${pctS}%</td><td>${money(actual.value)}</td><td>${money(goalValue)}${metaSuspeita ? ' <span class="text-warning" title="Valor muito baixo para meta mensal — confira se faltaram zeros (ex.: 6.000)">⚠ confira</span>' : ''}</td><td>${pctV === null ? '—' : pctV + '%'}</td><td>${action}</td></tr>`;
    }).join('') || '<tr><td colspan="7" class="text-muted">Cadastre vendedores para acompanhar metas.</td></tr>';
    installCard('crmMetasVendedores', 'Metas por vendedor', `<p class="small text-muted">As metas configuradas no cadastro de cada vendedor são comparadas com o período selecionado. Administradores podem editar as metas diretamente aqui.</p><div class="table-responsive"><table class="table table-sm"><thead><tr><th>Vendedor</th><th>Vendas</th><th>Meta</th><th>%</th><th>Valor</th><th>Meta R$</th><th>%</th><th></th></tr></thead><tbody>${body}</tbody></table></div>`);
  }

  window.crmEditSellerGoal = async function (id) { const name = ((window.pessoas || []).find(p => p.id === id) || {}).nome || 'Vendedor';
    if (!['admin','gerente','supervisor'].includes(String(window.userRole||'').toLowerCase()) || !id || !window.db) return window.showToast?.('Apenas gerente/supervisor pode editar metas.', 'warning');
    const sales = prompt(`Meta de vendas para ${name}:`, String((window.pessoas || []).find(p => p.id === id)?.metaVendas || 0));
    if (sales === null) return;
    const value = prompt(`Meta em R$ para ${name}:`, String((window.pessoas || []).find(p => p.id === id)?.metaValor || 0));
    if (value === null) return;
    try { await window.db.collection('pessoas').doc(id).update({ metaVendas: Math.max(0, parseInt(sales, 10) || 0), metaValor: parseValorBR(value), metaAtualizadaEm: new Date().toISOString() }); const p = (window.pessoas || []).find(x => x.id === id); if (p) { p.metaVendas = parseInt(sales, 10) || 0; p.metaValor = parseValorBR(value); } renderSalesGoals(); window.showToast?.('Meta atualizada.', 'success'); } catch (error) { window.showToast?.('Não foi possível atualizar a meta: ' +mensagemErroAmigavel(error), 'danger'); }
  };

  function renderPostSaleAndFinance() {
    const data = filteredClients();
    const todayValue = today();
    const postSale = data.filter(c => c.status === 'Implantado' && (!c.dataImplantacao || c.dataImplantacao >= state.lastFilters.start));
    const renewals = data.filter(c => c.dataVigencia && c.dataVigencia >= todayValue && c.dataVigencia <= new Date(Date.now() + 90 * 86400000).toISOString().slice(0, 10));
    let paid = 0, pending = 0, overdue = 0;
    data.forEach(c => (c.pagamentos || []).forEach(p => { const v = Number(String(p.valor || 0).replace(/\./g, '').replace(',', '.')) || 0; if (p.status === 'Pago') paid += v; else if (p.status === 'Atrasado') overdue += v; else pending += v; }));
    const tasks = (window.tarefas || []).filter(t => !t.concluida && t.data && t.data <= todayValue).length;
    const renewalRows = renewals.slice(0, 8).map(c => `<tr><td>${esc(c.nomeTitular || 'Cliente')}</td><td>${esc(c.dataVigencia)}</td><td>${money(valueOf(c))}</td><td><button class="btn btn-sm btn-outline-primary" type="button" onclick="editarCliente('${esc(c.id)}')">Abrir</button></td></tr>`).join('') || '<tr><td colspan="4" class="text-muted">Nenhuma renovação nos próximos 90 dias.</td></tr>';
    const overdueRows = data.flatMap(c => (c.pagamentos || []).filter(p => p.status === 'Atrasado').map(p => ({ c, p }))).slice(0, 8).map(({ c, p }) => `<tr><td>${esc(c.nomeTitular || 'Cliente')}</td><td>${esc(p.data || '')}</td><td>${money(Number(String(p.valor || 0).replace(/\./g, '').replace(',', '.')) || 0)}</td><td><button class="btn btn-sm btn-outline-danger" type="button" onclick="editarCliente('${esc(c.id)}')">Cobrar</button></td></tr>`).join('') || '<tr><td colspan="4" class="text-muted">Nenhum pagamento atrasado.</td></tr>';
    installCard('crmPosVendaFinanceiro', 'Pós-venda, renovação e financeiro', `<div class="row g-2 mb-3"><div class="col-md-3"><div class="border rounded p-2"><div class="small text-muted">Pós-venda</div><strong>${postSale.length}</strong></div></div><div class="col-md-3"><div class="border rounded p-2"><div class="small text-muted">Renovações em 90 dias</div><strong>${renewals.length}</strong></div></div><div class="col-md-3"><div class="border rounded p-2"><div class="small text-muted">Tarefas vencidas</div><strong class="text-danger">${tasks}</strong></div></div><div class="col-md-3"><div class="border rounded p-2"><div class="small text-muted">Recebido / pendente / atraso</div><strong>${money(paid)} / ${money(pending)} / ${money(overdue)}</strong></div></div></div><div class="row g-3"><div class="col-lg-6"><h6 class="small fw-bold">Próximas renovações</h6><div class="table-responsive"><table class="table table-sm"><thead><tr><th>Cliente</th><th>Vigência</th><th>Valor</th><th></th></tr></thead><tbody>${renewalRows}</tbody></table></div></div><div class="col-lg-6"><h6 class="small fw-bold">Cobranças atrasadas</h6><div class="table-responsive"><table class="table table-sm"><thead><tr><th>Cliente</th><th>Data</th><th>Valor</th><th></th></tr></thead><tbody>${overdueRows}</tbody></table></div></div></div>`);
  }

  function renderFilteredCommissions() {
    const table = document.querySelector('#tabelaComissoes tbody'); if (!table) return;
    const pct = Number(document.getElementById('comissaoPct')?.value || 5); const grouped = {};
    filteredClients().filter(c => c.status !== 'Desistiu').forEach(c => { const key = c.codigo || c.vendedorId || '(sem vendedor)'; grouped[key] ||= { sales: 0, lives: 0, value: 0 }; grouped[key].sales++; grouped[key].lives += Number(c.qtdVidas || 0); grouped[key].value += valueOf(c); });
    const rows = Object.entries(grouped).sort((a, b) => b[1].value - a[1].value).map(([key, x]) => `<tr><td><strong>${esc((window.pessoas || []).find(p => p.codigo === key || p.id === key)?.nome || key)}</strong></td><td>${x.sales}</td><td>${x.lives}</td><td>${money(x.value)}</td><td><strong class="text-success">${money(x.value * pct / 100)}</strong></td></tr>`).join('');
    table.innerHTML = rows || '<tr><td colspan="5" class="text-center text-muted">Nenhuma venda no período.</td></tr>';
  }

  function renderFilteredMetas() {
    const data = filteredClients(); const value = data.reduce((sum, c) => sum + valueOf(c), 0); const sales = data.filter(c => c.status !== 'Desistiu').length;
    const goalValue = Number(document.getElementById('anMetaValor')?.value || 0); const goalSales = Number(document.getElementById('anMetaVendas')?.value || 0);
    const set = (id, value) => { const el = document.getElementById(id); if (el) el.textContent = value; }; const pct = (a, b) => b ? Math.min(100, Math.round(a / b * 100)) : 0;
    set('metaValorBar', ''); const barValue = document.getElementById('metaValorBar'); if (barValue) barValue.style.width = pct(value, goalValue) + '%'; set('metaValorPct', pct(value, goalValue) + '%'); set('metaValorReal', money(value)); set('metaValorMeta', money(goalValue));
    const barSales = document.getElementById('metaVendasBar'); if (barSales) barSales.style.width = pct(sales, goalSales) + '%'; set('metaVendasPct', pct(sales, goalSales) + '%'); set('metaVendasReal', sales); set('metaVendasMeta', goalSales);
  }

  function renderFilteredCashflow() {
    const ctx = document.getElementById('fluxoCaixaChart')?.getContext('2d'); if (!ctx) return;
    const f = getFilters(), end = f.end || today(), months = []; if (!f.valid) { if (window.charts?.fluxoCaixa) window.charts.fluxoCaixa.destroy(); ['fluxoTotalPago','fluxoTotalPendente','fluxoTotalAtrasado','fluxoSaldoLiquido'].forEach(id => { const el = document.getElementById(id); if (el) el.textContent = money(0); }); return; } const last = new Date(`${end.slice(0, 7)}-01T12:00:00`); const inicioGrafico = new Date(last.getFullYear(), last.getMonth() - 23, 1, 12); let cursor = f.start ? new Date(`${f.start.slice(0, 7)}-01T12:00:00`) : inicioGrafico; if (cursor < inicioGrafico) cursor = inicioGrafico;
    while (cursor <= last && months.length < 24) { months.push({ key: cursor.toISOString().slice(0, 7), label: cursor.toLocaleDateString('pt-BR', { month: 'short', year: '2-digit' }) }); cursor = new Date(cursor.getFullYear(), cursor.getMonth() + 1, 1, 12); }
    const totals = {}; let paid = 0, pending = 0, overdue = 0;
    filteredClients().forEach(c => (c.pagamentos || []).forEach(p => { if (!p.data || (f.start && p.data < f.start) || p.data > end) return; const key = p.data.slice(0, 7); totals[key] ||= { paid: 0, pending: 0, overdue: 0 }; const value = Number(String(p.valor || 0).replace(/\./g, '').replace(',', '.')) || 0; if (p.status === 'Pago') { totals[key].paid += value; paid += value; } else if (p.status === 'Atrasado') { totals[key].overdue += value; overdue += value; } else { totals[key].pending += value; pending += value; } }));
    if (window.charts?.fluxoCaixa) window.charts.fluxoCaixa.destroy(); window.charts.fluxoCaixa = new Chart(ctx, { type: 'bar', data: { labels: months.map(x => x.label), datasets: [{ label: 'Recebido', data: months.map(x => totals[x.key]?.paid || 0), backgroundColor: '#00b894' }, { label: 'Pendente', data: months.map(x => totals[x.key]?.pending || 0), backgroundColor: '#fdcb6e' }, { label: 'Atrasado', data: months.map(x => totals[x.key]?.overdue || 0), backgroundColor: '#e17055' }] }, options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { position: 'bottom' } } } });
    const set = (id, value) => { const el = document.getElementById(id); if (el) el.textContent = money(value); }; set('fluxoTotalPago', paid); set('fluxoTotalPendente', pending); set('fluxoTotalAtrasado', overdue); set('fluxoSaldoLiquido', paid - overdue);
  }

  function renderFilteredPivot() {
    const target = document.getElementById('pivotOutput'); if (!target || !window.$ || typeof $.fn.pivotUI !== 'function') return;
    const data = filteredClients().map(c => ({ Vendedor: nomeVendedor(c), Praça: c.praca || 'N/A', Status: c.status || 'Sem status', Produto: c.produto || 'Saúde', Origem: origemDe(c), Valor: valueOf(c) }));
    $(target).empty().pivotUI(data, { rows: ['Vendedor'], cols: ['Status'], vals: ['Valor'], aggregatorName: 'Sum', rendererName: 'Table' }, true);
  }

  function forecastFor(client) {
    if (client?.status === 'Implantado' || client?.status === 'Vendido') return 100;
    if (client?.status === 'Perdido' || client?.status === 'Desistiu') return 0;
    const configuredProbability = client?.probabilidadeFechamento;
    if (configuredProbability !== null && configuredProbability !== undefined && configuredProbability !== '' && Number.isFinite(Number(configuredProbability))) return Math.max(0, Math.min(100, Number(configuredProbability)));
    const settings = projectionSettings();
    return settings.stageProbabilities[client?.status] ?? settings.stageProbabilities['Outras etapas'] ?? 20;
  }

  function buildProbabilityCalibration(data) {
    const wonStatuses = new Set(['Implantado', 'Vendido']);
    const lostStatuses = new Set(['Perdido', 'Desistiu']);
    const samples = [];
    for (const client of data || []) {
      if (!wonStatuses.has(client.status) && !lostStatuses.has(client.status)) continue;
      const snapshots = Array.isArray(client.historico) ? client.historico : [];
      const terminalSnapshot = [...snapshots].reverse().find(item => item?.acao === 'STATUS_DECISION'
        && (wonStatuses.has(item.status) || lostStatuses.has(item.status)));
      const rawProbability = terminalSnapshot ? terminalSnapshot.probabilidadeFechamento : client.probabilidadeFechamento;
      if (rawProbability === null || rawProbability === undefined || rawProbability === '' || !Number.isFinite(Number(rawProbability))) continue;
      const predicted = Math.max(0, Math.min(100, Number(rawProbability)));
      samples.push({ predicted, won: wonStatuses.has(client.status) });
    }
    const buckets = Array.from({ length: 5 }, (_, index) => ({ min: index * 20, max: index === 4 ? 100 : index * 20 + 19, count: 0, wins: 0, predictedTotal: 0 }));
    samples.forEach(sample => {
      const index = Math.min(4, Math.floor(sample.predicted / 20));
      buckets[index].count++;
      buckets[index].wins += sample.won ? 1 : 0;
      buckets[index].predictedTotal += sample.predicted;
    });
    const totalWins = samples.reduce((sum, sample) => sum + (sample.won ? 1 : 0), 0);
    return { samples: samples.length, globalRate: samples.length ? totalWins / samples.length : 0, buckets };
  }

  function calibrationUniverse(filters) {
    return (window.clients || []).filter(client => {
      if (filters.praca && client.praca !== filters.praca) return false;
      if (filters.vendedor) {
        const person = (window.pessoas || []).find(item => item.id === filters.vendedor);
        if (client.vendedorId !== filters.vendedor && client.codigo !== person?.codigo) return false;
      }
      return true;
    });
  }

  function calibratedProbability(probability, calibration) {
    const raw = Math.max(0, Math.min(100, Number(probability) || 0));
    const bucket = calibration?.buckets?.[Math.min(4, Math.floor(raw / 20))];
    if (!bucket || bucket.count < 8 || !calibration.samples) return raw;
    const priorWeight = 5;
    return (bucket.wins + calibration.globalRate * priorWeight) / (bucket.count + priorWeight) * 100;
  }

  function calibratedForecastFor(client, calibration) {
    if (client?.status === 'Implantado' || client?.status === 'Vendido') return 100;
    if (client?.status === 'Perdido' || client?.status === 'Desistiu') return 0;
    return calibratedProbability(forecastFor(client), calibration);
  }

  function projectionFor(data, scenario, filters = getFilters(), calibration = buildProbabilityCalibration(calibrationUniverse(filters))) {
    const closedStatuses = new Set(['Implantado', 'Vendido', 'Perdido', 'Desistiu']);
    const closed = data.filter(client => ['Implantado', 'Vendido'].includes(client.status));
    const deployed = data.filter(client => client.status === 'Implantado');
    const open = data.filter(client => !closedStatuses.has(client.status));
    const datas = data.map(c => String(c.data || c.createdAt || '').slice(0, 10)).filter(Boolean).sort();
    const monthStart = filters.start ? new Date(`${filters.start}T12:00:00`) : datas[0] ? new Date(`${datas[0]}T12:00:00`) : new Date();
    const monthEnd = filters.end ? new Date(`${filters.end}T12:00:00`) : new Date();
    const months = Math.max(1, (monthEnd.getFullYear() - monthStart.getFullYear()) * 12 + monthEnd.getMonth() - monthStart.getMonth() + 1);
    const settings = projectionSettings();
    const probabilityFor = client => {
      const calibrated = calibratedProbability(forecastFor(client), calibration);
      if (scenario === 'conservador') return calibrated * settings.conservativePercent / 100;
      if (scenario === 'otimista') return calibrated + (100 - calibrated) * settings.optimisticUplift / 100;
      return calibrated;
    };
    const weightedOpenValue = open.reduce((sum, client) => sum + valueOf(client) * probabilityFor(client) / 100, 0);
    const weightedOpenLives = open.reduce((sum, client) => sum + Math.max(0, Number(client.qtdVidas) || 0) * probabilityFor(client) / 100, 0);
    const closedValue = closed.reduce((sum, client) => sum + valueOf(client), 0);
    const closedLives = closed.reduce((sum, client) => sum + Math.max(0, Number(client.qtdVidas) || 0), 0);
    const openValue = open.reduce((sum, client) => sum + valueOf(client), 0);
    const weightedProbability = openValue ? weightedOpenValue / openValue * 100 : open.length ? open.reduce((sum, client) => sum + probabilityFor(client), 0) / open.length : 0;
    const projectedValue = closedValue + weightedOpenValue;
    const monthlyValue = projectedValue / months;
    const monthlyProposals = (closed.length + open.reduce((sum, client) => sum + probabilityFor(client) / 100, 0)) / months;
    const goalValue = Number(document.getElementById('anMetaValor')?.value || 0);
    const goalProposals = Number(document.getElementById('anMetaVendas')?.value || 0);
    return {
      name: scenario,
      openCount: open.length,
      deployedCount: deployed.length,
      deployedLives: deployed.reduce((sum, client) => sum + Math.max(0, Number(client.qtdVidas) || 0), 0),
      projectedLives: closedLives + weightedOpenLives,
      probability: weightedProbability,
      monthlyValue,
      monthlyProposals,
      valueGoalProgress: goalValue ? monthlyValue / goalValue * 100 : null,
      proposalGoalProgress: goalProposals ? monthlyProposals / goalProposals * 100 : null,
      months
    };
  }

  function renderCommercialProjection() {
    if (!document.getElementById('analisesTab')) return;
    const filters = getFilters();
    const data = filters.valid ? filteredClients() : [];
    const settings = projectionSettings();
    const calibration = buildProbabilityCalibration(calibrationUniverse(filters));
    const scenarios = ['conservador', 'provável', 'otimista'].map(name => projectionFor(data, name, filters, calibration));
    const body = scenarios.map(result => `<tr><th scope="row" class="text-capitalize">${esc(result.name)}</th><td>${result.openCount}</td><td>${result.deployedCount}<span class="text-muted small"> · ${Math.round(result.deployedLives)} vidas</span></td><td>${Math.round(result.projectedLives)}</td><td>${result.probability.toFixed(1)}%</td><td><strong>${money(result.monthlyValue)}</strong></td><td>${result.valueGoalProgress === null ? 'Meta não definida' : `${result.valueGoalProgress.toFixed(0)}%`}</td><td>${result.proposalGoalProgress === null ? 'Meta não definida' : `${result.proposalGoalProgress.toFixed(0)}%`}</td></tr>`).join('');
    const stageInputs = Object.entries(settings.stageProbabilities).map(([stage, probability]) => `<div class="col-6 col-md-3"><label class="form-label small" for="crmProjectionStage${esc(stage)}">${esc(stage)} (%)</label><input class="form-control form-control-sm" type="number" min="0" max="100" step="1" id="crmProjectionStage${esc(stage)}" data-projection-stage="${esc(stage)}" value="${probability}"></div>`).join('');
    const bucketRows = calibration.buckets.map(bucket => `<tr><th scope="row">${bucket.min}–${bucket.max}%</th><td>${bucket.count}</td><td>${bucket.count ? `${(bucket.predictedTotal / bucket.count).toFixed(1)}%` : '—'}</td><td>${bucket.count ? `${(bucket.wins / bucket.count * 100).toFixed(1)}%` : '—'}</td><td>${bucket.count >= 8 ? 'Aplicada' : 'Amostra insuficiente'}</td></tr>`).join('');
    const period = !filters.valid ? 'Intervalo personalizado inválido' : filters.period === 'todos' ? 'Todos' : `${esc(filters.start || '—')} a ${esc(filters.end || today())}`;
    const note = calibration.samples ? `${calibration.samples} fechamento(s) históricos com probabilidade registrada (vendedor/praça selecionados; sem restringir pela data da proposta). A calibração é aplicada por faixa somente a partir de 8 casos; usa suavização com a taxa geral para reduzir oscilações.` : 'Sem histórico suficiente com probabilidade registrada no fechamento; projeções usam as premissas editáveis por etapa.';
    const html = `<p class="small text-muted">Período: ${period}. Média mensal comparada às metas mensais. ${note}</p><details class="mb-3"><summary class="fw-semibold">Ajustar premissas e probabilidades por etapa</summary><div class="row g-2 mt-1"><div class="col-6 col-md-3"><label class="form-label small" for="crmProjectionConservative">Conservador: % da probabilidade calibrada</label><input class="form-control form-control-sm" type="number" min="0" max="100" step="1" id="crmProjectionConservative" value="${settings.conservativePercent}"></div><div class="col-6 col-md-3"><label class="form-label small" for="crmProjectionOptimistic">Otimista: % do espaço até 100%</label><input class="form-control form-control-sm" type="number" min="0" max="100" step="1" id="crmProjectionOptimistic" value="${settings.optimisticUplift}"></div>${stageInputs}<div class="col-12 d-flex flex-wrap gap-2"><button type="button" class="btn btn-sm btn-primary" id="crmProjectionSave">Salvar premissas</button><button type="button" class="btn btn-sm btn-outline-secondary" id="crmProjectionReset">Restaurar padrão</button><span class="small text-muted align-self-center">Configuração local deste usuário e navegador.</span></div></div></details><div class="table-responsive"><table class="table table-sm align-middle"><thead><tr><th scope="col">Cenário</th><th scope="col">Propostas abertas</th><th scope="col">Implantadas</th><th scope="col">Vidas projetadas</th><th scope="col">Prob. ponderada</th><th scope="col">Média mensal</th><th scope="col">Meta R$</th><th scope="col">Meta propostas</th></tr></thead><tbody>${body}</tbody></table></div><details><summary class="fw-semibold">Calibração com fechamentos reais (${calibration.samples})</summary><div class="table-responsive mt-2"><table class="table table-sm"><thead><tr><th scope="col">Probabilidade prevista</th><th scope="col">Casos</th><th scope="col">Média prevista</th><th scope="col">Fechamento real</th><th scope="col">Uso</th></tr></thead><tbody>${bucketRows}</tbody></table><p class="small text-muted mb-0">Amostra usa todos os fechamentos disponíveis para vendedor/praça selecionados, independentemente da data da proposta. Considera apenas probabilidade explícita no último evento de fechamento ou no campo atual. Implantado/Vendido contam como sucesso; Perdido/Desistiu como não conversão.</p></div></details>`;
    installCard('crmProjecaoAvancada', 'Projeção comercial avançada', html);
    document.getElementById('crmProjectionSave')?.addEventListener('click', saveProjectionSettings);
    document.getElementById('crmProjectionReset')?.addEventListener('click', resetProjectionSettings);
  }

  function enhancePipeline() {
    if (typeof window.renderPipelinePropostas !== 'function' || window.renderPipelinePropostas.__crmEnhanced) return;
    const original = window.renderPipelinePropostas;
    const wrapped = function () {
      original.apply(this, arguments);
      const container = document.getElementById('pipelinePropostasContainer');
      if (!container) return;
      const rows = {};
      const calibration = buildProbabilityCalibration(window.clients || []);
      (window.clients || []).forEach(c => { const key = c.status || 'Sem status'; rows[key] ||= { count: 0, value: 0, forecast: 0 }; rows[key].count++; rows[key].value += valueOf(c); rows[key].forecast += valueOf(c) * calibratedForecastFor(c, calibration) / 100; });
      container.querySelectorAll('.pipeline-column').forEach(col => { const status = col.querySelector('h6')?.textContent?.trim(); const x = rows[status]; if (!x || col.querySelector('.crm-forecast')) return; const details = document.createElement('div'); details.className = 'crm-forecast small text-muted px-2 pb-2'; details.innerHTML = `${x.count} proposta(s) · ${money(x.value)}<br><strong>Previsão: ${money(x.forecast)}</strong>`; col.querySelector('.pipeline-column-header')?.after(details); });
      const total = Object.values(rows).reduce((a, x) => a + x.forecast, 0); let summary = document.getElementById('crmForecastSummary'); if (!summary) { summary = document.createElement('div'); summary.id = 'crmForecastSummary'; summary.className = 'alert alert-info py-2 mb-3'; container.parentNode?.insertBefore(summary, container); } summary.innerHTML = `<strong>Previsão ponderada do pipeline:</strong> ${money(total)} <span class="small">(probabilidades calibradas com ${calibration.samples} fechamento(s) explícitos; faixas com menos de 8 casos mantêm a probabilidade original)</span>`;
    };
    wrapped.__crmEnhanced = true;
    window.renderPipelinePropostas = wrapped;
  }

  function exportRows() { return filteredClients().map(c => ({ Proposta: c.numeroProposta || '', Cliente: c.nomeTitular || '', Status: c.status || '', Vendedor: c.codigo || c.vendedorId || '', Origem: c.fonteVenda || '', Praça: c.praca || '', Administradora: c.administradora || '', Valor: valueOf(c), Vidas: Number(c.qtdVidas || 0), Data: c.data || '' })); }
  function exportExcel() {
    const rows = exportRows();
    if (!window.XLSX) return window.showToast?.('Biblioteca Excel indisponível.', 'warning');
    const sheet = XLSX.utils.json_to_sheet(rows); const book = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(book, sheet, 'Análises'); XLSX.writeFile(book, `crm-analises-${today()}.xlsx`); window.logAuditoria?.('EXPORT_ANALISES_XLSX', { rows: rows.length });
  }
  function exportPdf() {
    const f = getFilters(), rows = exportRows(); const win = window.open('', '_blank'); if (!win) return window.showToast?.('Permita pop-ups para gerar o relatório.', 'warning');
    win.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>Relatório CRM</title><style>body{font:12px Arial;padding:24px;color:#222}h1{color:#6c5ce7}table{border-collapse:collapse;width:100%}th,td{border:1px solid #ddd;padding:6px;text-align:left}th{background:#ede9fe}.meta{color:#555;margin-bottom:16px}</style></head><body><h1>Relatório Comercial</h1><div class="meta">Período: ${f.period === 'todos' ? 'Todos' : esc(f.start) + ' a ' + esc(f.end || 'hoje')} · Praça: ${esc(f.praca || 'Todas')} · Vendedor: ${esc(f.vendedor || 'Todos')}</div><table><thead><tr><th>Proposta</th><th>Cliente</th><th>Status</th><th>Vendedor</th><th>Origem</th><th>Valor</th><th>Vidas</th><th>Data</th></tr></thead><tbody>${rows.map(r => `<tr><td>${esc(r.Proposta)}</td><td>${esc(r.Cliente)}</td><td>${esc(r.Status)}</td><td>${esc(r.Vendedor)}</td><td>${esc(r.Origem)}</td><td>${money(r.Valor)}</td><td>${r.Vidas}</td><td>${esc(r.Data)}</td></tr>`).join('')}</tbody></table><script>window.onload=()=>setTimeout(()=>window.print(),200)<\/script></body></html>`); win.document.close(); window.logAuditoria?.('EXPORT_ANALISES_PDF', { rows: rows.length });
  }

  function addReportActions() {
    const header = document.querySelector('#analisesTab .card-custom h6');
    if (!header || document.getElementById('crmReportActions')) return;
    const actions = document.createElement('span'); actions.id = 'crmReportActions'; actions.className = 'float-end d-flex gap-1'; actions.innerHTML = '<button class="btn btn-sm btn-outline-success" type="button" title="Exportar Excel">Excel</button><button class="btn btn-sm btn-outline-danger" type="button" title="Gerar PDF">PDF</button>'; header.parentNode.appendChild(actions); actions.children[0].onclick = exportExcel; actions.children[1].onclick = exportPdf;
  }

  function refreshEnhancements() {
    if (!document.getElementById('analisesTab')) return;
    getFilters(); addReportActions(); renderSourceDashboard(); renderSalesGoals(); renderCommercialProjection(); renderPostSaleAndFinance();
    if (window.crmParcelas) { window.crmParcelas.renderPainelConfirmacao(); window.crmParcelas.renderPainelClassificacao(); }
  }

  function installWrappers() {
    enhancePipeline();
    if (typeof window.renderComissoes === 'function' && !window.renderComissoes.__crmEnhanced) { window.renderComissoes = function () { renderFilteredCommissions(); renderSourceDashboard(); renderSalesGoals(); renderPostSaleAndFinance(); }; window.renderComissoes.__crmEnhanced = true; }
    if (typeof window.renderMetas === 'function' && !window.renderMetas.__crmEnhanced) { window.renderMetas = function () { renderFilteredMetas(); renderSalesGoals(); }; window.renderMetas.__crmEnhanced = true; }
    if (typeof window.renderFluxoCaixa === 'function' && !window.renderFluxoCaixa.__crmEnhanced) { window.renderFluxoCaixa = function () { renderFilteredCashflow(); renderPostSaleAndFinance(); }; window.renderFluxoCaixa.__crmEnhanced = true; }
    if (typeof window.initPivotTable === 'function' && !window.initPivotTable.__crmEnhanced) { window.initPivotTable = function () { renderFilteredPivot(); }; window.initPivotTable.__crmEnhanced = true; }
  }

  window.crmEnhancements = { getFilters, filteredClients, refresh: refreshEnhancements, exportExcel, exportPdf, forecastFor, projectionFor, buildProbabilityCalibration, calibrationUniverse, calibratedProbability, calibratedForecastFor, projectionSettings };
  const originalSwitch = window.switchTab;
  if (typeof originalSwitch === 'function' && !originalSwitch.__crmEnhanced) { window.switchTab = function (id) { const result = originalSwitch.apply(this, arguments); if (id === 'analisesTab') setTimeout(refreshEnhancements, 80); if (id === 'dashboardTab') setTimeout(renderPostSaleAndFinance, 80); return result; }; window.switchTab.__crmEnhanced = true; }
  const originalRenderAnalysis = window.renderAnalises;
  if (typeof originalRenderAnalysis === 'function' && !originalRenderAnalysis.__crmEnhanced) { window.renderAnalises = function () { const result = originalRenderAnalysis.apply(this, arguments); setTimeout(refreshEnhancements, 0); return result; }; window.renderAnalises.__crmEnhanced = true; }
  installWrappers();
})(window, document);
