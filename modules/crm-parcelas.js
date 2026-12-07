/* CRM Parcelas — painéis de confirmação de parcelas e inadimplência.
 *
 * Painel 1 — Confirmação de parcelas por competência (em vidas):
 *   a 1ª parcela vence no mês seguinte à venda (S+1); a 2ª em S+2; a 3ª em S+3;
 *   a 4ª em S+4. Confirmada = pagamento com status "Pago" lançado na Ficha do
 *   Cliente com data dentro do mês da competência.
 * Painel 2 — Classificação de cada cliente no mês de referência:
 *   Inadimplente / Atenção / Em dia / Completo, comissão perdida e taxa de
 *   inadimplência. A classificação é só exibição: o `status` do cliente nunca
 *   é alterado por estes painéis.
 *
 * Os painéis calculam em memória a partir dos clientes já carregados pelo app
 * (nenhuma query nova, nenhum índice novo) e obedecem aos filtros próprios da
 * aba Parcelas (praça e vendedor, no topo da aba). Os painéis ficam na aba
 * Parcelas, numa seção própria do menu lateral — não na aba Análises.
 *
 * LEITURA DOS DADOS — divergência em relação ao plano: o plano assumia que os
 * dados estavam em `window.clients` / `window.pessoas`, mas no `index.html`
 * essas variáveis são declaradas com `let` no escopo léxico global (linha ~772)
 * e nunca são atribuídas a `window`. Ou seja, `window.clients` é `undefined`
 * em produção — os módulos antigos que leem só `window.clients` operam sobre
 * arrays vazios. Este módulo lê os globais léxicos (`clients`, `pessoas`) com
 * fallback para `window.*` (ver readClients/readPessoas).
 */
(function (window, document) {
  'use strict';

  /* ---------------- utilidades ---------------- */
  const esc = value => String(value == null ? '' : value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const money = value => {
    if (typeof window.formatarMoeda === 'function') return window.formatarMoeda(Number(value) || 0);
    return (Number(value) || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  };
  const valueOf = client => {
    if (typeof window._getValorEfetivo === 'function') return Number(window._getValorEfetivo(client) || 0);
    return Number(client?.valorComDesconto || 0);
  };

  /* ---------------- leitura dos globais do app ---------------- */
  const readClients = () => {
    try { if (typeof clients !== 'undefined' && Array.isArray(clients)) return clients; } catch (_) { /* em TDZ ou ausente */ }
    return Array.isArray(window.clients) ? window.clients : [];
  };
  const readPessoas = () => {
    try { if (typeof pessoas !== 'undefined' && Array.isArray(pessoas)) return pessoas; } catch (_) {}
    return Array.isArray(window.pessoas) ? window.pessoas : [];
  };
  const readCurrentUid = () => {
    try { if (typeof currentUser !== 'undefined' && currentUser && currentUser.uid) return currentUser.uid; } catch (_) {}
    if (window.currentUser && window.currentUser.uid) return window.currentUser.uid;
    return 'anon';
  };

  /* ---------------- datas (mês "YYYY-MM") ---------------- */
  const MESES_CURTO = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
  function monthKey(value) {
    const s = String(value || '');
    return /^\d{4}-\d{2}/.test(s) ? s.slice(0, 7) : '';
  }
  function currentMonthKey(now) {
    const d = now instanceof Date ? now : new Date();
    return d.toISOString().slice(0, 7);
  }
  function addMonths(key, n) {
    const m = /^(\d{4})-(\d{2})/.exec(String(key || ''));
    if (!m) return '';
    let year = Number(m[1]);
    let month = Number(m[2]) - 1 + n;
    year += Math.floor(month / 12);
    month = ((month % 12) + 12) % 12;
    return `${year}-${String(month + 1).padStart(2, '0')}`;
  }
  function monthLabel(key) {
    const m = /^(\d{4})-(\d{2})/.exec(String(key || ''));
    if (!m) return '—';
    return `${MESES_CURTO[Number(m[2]) - 1]}/${m[1]}`;
  }
  function monthDiff(a, b) {
    const ma = /^(\d{4})-(\d{2})/.exec(String(a || ''));
    const mb = /^(\d{4})-(\d{2})/.exec(String(b || ''));
    if (!ma || !mb) return 0;
    return (Number(mb[1]) - Number(ma[1])) * 12 + (Number(mb[2]) - Number(ma[2]));
  }

  /* ---------------- núcleo puro ---------------- */
  const STATUSES_EXCLUIDOS = ['Desistiu', 'Perdido'];
  const vidasOf = c => Math.max(0, Number(c?.qtdVidas) || 0);
  const isVendaValida = c => !!c && !STATUSES_EXCLUIDOS.includes(c.status);
  // O pagamento é associado à parcela pelo mês do pagamento (o registro de
  // pagamentos não tem número de parcela nem vencimento).
  const pagoNoMes = (c, mes) => (c.pagamentos || []).some(p => p && p.status === 'Pago' && monthKey(p.data) === mes);
  const parcelaPaga = (c, anchorMes, k) => pagoNoMes(c, addMonths(anchorMes, k));
  const defaultMetaVidas = pessoas => (pessoas || []).reduce((s, p) => s + Math.max(0, Number(p?.metaVendas) || 0), 0);

  // Painel 1: confirmação por parcela na competência M (parcela k = vendas de M-k).
  function calcularConfirmacao(clientes, competencia, metaVidas) {
    const linhas = [];
    let totalVendidas = 0;
    let totalConfirmadas = 0;
    for (let k = 1; k <= 4; k++) {
      const coorte = addMonths(competencia, -k);
      const daCoorte = (clientes || []).filter(c => isVendaValida(c) && monthKey(c.data) === coorte);
      const vendidas = daCoorte.reduce((s, c) => s + vidasOf(c), 0);
      const confirmadas = daCoorte.filter(c => pagoNoMes(c, competencia)).reduce((s, c) => s + vidasOf(c), 0);
      linhas.push({ parcela: k, coorte, vendidas, confirmadas, semConfirmar: vendidas - confirmadas, pct: vendidas ? confirmadas / vendidas * 100 : null });
      totalVendidas += vendidas;
      totalConfirmadas += confirmadas;
    }
    const meta = Math.max(0, Number(metaVidas) || 0);
    return {
      competencia, linhas,
      totalVendidas, totalConfirmadas,
      totalSemConfirmar: totalVendidas - totalConfirmadas,
      pctTotal: totalVendidas ? totalConfirmadas / totalVendidas * 100 : null,
      meta,
      faltam: meta > 0 ? Math.max(0, meta - totalConfirmadas) : null,
      metaBatida: meta > 0 && totalConfirmadas >= meta
    };
  }

  // Painel 2: análise de um cliente no mês de referência M.
  // Retorna null quando o cliente não tem parcela vencendo até M (venda no mês
  // de referência ou futura, ou sem data de venda).
  function analisarCliente(c, mesRef, opts) {
    const anchor = monthKey(c?.data);
    if (!anchor) return null;
    const maxK = monthDiff(anchor, mesRef); // nº de parcelas com vencimento até M
    if (maxK < 1) return null;
    const pagos = {};
    for (let k = 1; k <= maxK; k++) pagos[k] = parcelaPaga(c, anchor, k);
    const faltando = [];
    for (let k = 1; k <= maxK; k++) if (!pagos[k]) faltando.push(k);
    const completo = [1, 2, 3].every(k => pagos[k] === true);
    const inadimplente = faltando.some(k => k <= maxK - 1);
    let classificacao;
    if (completo) classificacao = 'Completo';
    else if (inadimplente) classificacao = 'Inadimplente';
    else if (faltando.length > 0) classificacao = 'Atenção';
    else classificacao = 'Em dia';
    let ultimaParcela = null;
    for (let k = maxK; k >= 1; k--) {
      if (pagos[k]) { ultimaParcela = { parcela: k, mes: addMonths(anchor, k) }; break; }
    }
    const horizonte = opts && opts.horizonte === 1 ? 1 : 3;
    const pct = opts && Number.isFinite(Number(opts.comissaoPct)) ? Number(opts.comissaoPct) : 5;
    const perdidas = [];
    for (let k = 1; k <= Math.min(horizonte, maxK); k++) if (!pagos[k]) perdidas.push(k);
    const comissaoPerdida = perdidas.length * valueOf(c) * pct / 100;
    return {
      anchor, maxK, classificacao,
      ultimaParcela,
      faltando: faltando.map(k => ({ parcela: k, mes: addMonths(anchor, k) })),
      comissaoPerdida
    };
  }

  const ORDEM_CLASSIFICACAO = { Inadimplente: 0, 'Atenção': 1, 'Em dia': 2, Completo: 3 };
  function nomeVendedor(c, pessoas) {
    const p = (pessoas || []).find(x => (c.vendedorId && x.id === c.vendedorId) || (c.codigo && x.codigo === c.codigo));
    return p?.nome || c.codigo || c.vendedorId || '—';
  }
  function calcularClassificacao(clientes, pessoas, mesRef, opts) {
    const validos = (clientes || []).filter(c => isVendaValida(c) && monthKey(c.data));
    const mesDenominador = addMonths(mesRef, -2);
    const denominador = validos.filter(c => monthKey(c.data) <= mesDenominador);
    const linhas = [];
    const contagem = { Inadimplente: 0, 'Atenção': 0, 'Em dia': 0, Completo: 0 };
    let inadimplentesDenominador = 0;
    validos.forEach(c => {
      const a = analisarCliente(c, mesRef, opts);
      if (!a) return;
      contagem[a.classificacao]++;
      if (a.classificacao === 'Inadimplente' && monthKey(c.data) <= mesDenominador) inadimplentesDenominador++;
      linhas.push({
        id: c.id || '',
        cliente: c.nomeTitular || 'Cliente',
        numeroProposta: c.numeroProposta || '',
        vendedor: nomeVendedor(c, pessoas),
        entrada: monthLabel(a.anchor),
        entradaMes: a.anchor,
        ultimaParcela: a.ultimaParcela,
        faltando: a.faltando,
        classificacao: a.classificacao,
        comissaoPerdida: a.comissaoPerdida
      });
    });
    linhas.sort((x, y) => (ORDEM_CLASSIFICACAO[x.classificacao] - ORDEM_CLASSIFICACAO[y.classificacao]) || String(x.cliente).localeCompare(String(y.cliente), 'pt-BR'));
    return {
      mesRef,
      denominador: denominador.length,
      inadimplentesDenominador,
      taxaInadimplencia: denominador.length ? inadimplentesDenominador / denominador.length * 100 : null,
      contagem,
      linhas
    };
  }

  /* ---------------- configurações (neste navegador) ---------------- */
  const SETTINGS_DEFAULTS = Object.freeze({ metaOverride: null, comissaoPct: 5, horizonte: 3 });
  const settingsKey = () => `crm-parcelas-settings:${readCurrentUid()}`;
  function loadSettings() {
    const settings = { ...SETTINGS_DEFAULTS };
    try {
      const saved = JSON.parse(window.localStorage?.getItem(settingsKey()) || '{}');
      if (saved.metaOverride === null) settings.metaOverride = null;
      else if (Number.isFinite(Number(saved.metaOverride)) && Number(saved.metaOverride) >= 0) settings.metaOverride = Math.floor(Number(saved.metaOverride));
      if (Number.isFinite(Number(saved.comissaoPct)) && Number(saved.comissaoPct) >= 0 && Number(saved.comissaoPct) <= 100) settings.comissaoPct = Number(saved.comissaoPct);
      if (saved.horizonte === 1 || saved.horizonte === 3) settings.horizonte = saved.horizonte;
    } catch (_) {}
    return settings;
  }
  function saveSettings(patch) {
    const settings = { ...loadSettings(), ...patch };
    try { window.localStorage?.setItem(settingsKey(), JSON.stringify(settings)); } catch (_) {}
    return settings;
  }

  const state = { competencia: currentMonthKey(), mesRef: currentMonthKey(), settings: loadSettings() };

  /* ---------------- filtros da aba Parcelas (praça e vendedor) ---------------- */
  // O filtro de período (anPeriodo) NÃO é aplicado aqui: as coortes são
  // ancoradas na competência/mês de referência, e o período cortaria parcelas
  // antigas (ex.: a 4ª parcela é de vendas de 4 meses antes). Os filtros são
  // os seletores próprios da aba Parcelas, independentes da aba Análises.
  function readParcelasFilters() {
    return {
      praca: document.getElementById('parcelasPraca')?.value || '',
      vendedor: document.getElementById('parcelasVendedor')?.value || ''
    };
  }
  function baseClients() {
    const f = readParcelasFilters();
    const pessoas = readPessoas();
    return readClients().filter(c => {
      if (!c) return false;
      if (f.praca && c.praca !== f.praca) return false;
      if (f.vendedor) {
        const person = pessoas.find(p => p.id === f.vendedor);
        if (c.vendedorId !== f.vendedor && c.codigo !== person?.codigo) return false;
      }
      return true;
    });
  }

  const installCard = (id, title, html, className = 'card card-custom mb-4') => {
    let card = document.getElementById(id);
    if (!card) {
      card = document.createElement('div');
      card.id = id;
      card.className = className;
      // Os cards vivem no contêiner próprio da aba Parcelas, na ordem em que
      // são instalados (confirmação primeiro, classificação depois).
      const container = document.getElementById('crmParcelasCards') || document.getElementById('parcelasTab');
      container?.appendChild(card);
    }
    card.innerHTML = `<h6 class="fw-bold mb-3">${title}</h6>${html}`;
    return card;
  };

  /* ---------------- Painel 1 ---------------- */
  function renderPainelConfirmacao() {
    if (!document.getElementById('parcelasTab')) return;
    state.settings = loadSettings();
    const pessoas = readPessoas();
    const metaPadrao = defaultMetaVidas(pessoas);
    const temOverride = state.settings.metaOverride !== null && state.settings.metaOverride !== undefined;
    const meta = temOverride ? state.settings.metaOverride : metaPadrao;
    const r = calcularConfirmacao(baseClients(), state.competencia, meta);
    const pctFmt = v => (v === null || v === undefined ? '—' : `${v.toFixed(1).replace('.', ',')}%`);
    const body = r.linhas.map(l => `<tr><td><strong>${l.parcela}ª parcela</strong></td><td>${monthLabel(l.coorte)}</td><td>${l.vendidas}</td><td>${l.confirmadas}</td><td>${l.semConfirmar}</td><td>${pctFmt(l.pct)}</td></tr>`).join('');
    const metaBloco = meta > 0
      ? (r.metaBatida
        ? '<span class="badge bg-success fs-6">Meta ✓ batida</span>'
        : `<span class="badge bg-warning text-dark fs-6">Faltam ${r.faltam} vida(s) para a meta</span>`)
      : '<span class="text-muted">Meta não definida — ajuste a meta da equipe abaixo.</span>';
    const html = `
      <div class="row g-2 align-items-end mb-3">
        <div class="col-6 col-md-3">
          <label class="form-label small" for="crmParcelasCompetencia">Competência</label>
          <input class="form-control form-control-sm" type="month" id="crmParcelasCompetencia" value="${esc(state.competencia)}">
        </div>
        <div class="col-6 col-md-3">
          <label class="form-label small" for="crmParcelasMeta">Meta do supervisor (vidas)</label>
          <input class="form-control form-control-sm" type="number" min="0" step="1" id="crmParcelasMeta" value="${meta}">
        </div>
        <div class="col-12 col-md-6">
          ${temOverride
            ? `<span class="small text-muted">Meta personalizada. Padrão: soma das metas dos vendedores (${metaPadrao} vida(s)).</span> <button type="button" class="btn btn-sm btn-outline-secondary" id="crmParcelasMetaAuto">Usar soma das metas</button>`
            : `<span class="small text-muted">Padrão: soma das metas de vendas dos vendedores cadastrados (${metaPadrao} vida(s)). Edite o valor para ajustar.</span>`}
        </div>
      </div>
      <div class="table-responsive"><table class="table table-sm align-middle"><thead><tr><th scope="col">Parcela</th><th scope="col">Vendas de</th><th scope="col">Vendidas (vidas)</th><th scope="col">Confirmadas (vidas)</th><th scope="col">Sem confirmar (vidas)</th><th scope="col">% de confirmação</th></tr></thead><tbody>${body}<tr class="table-light"><td colspan="2"><strong>Total</strong></td><td><strong>${r.totalVendidas}</strong></td><td><strong>${r.totalConfirmadas}</strong></td><td><strong>${r.totalSemConfirmar}</strong></td><td><strong>${pctFmt(r.pctTotal)}</strong></td></tr></tbody></table></div>
      <div class="d-flex flex-wrap gap-2 align-items-center mb-2"><span class="small text-muted">Meta (total do painel):</span>${metaBloco}</div>
      <details><summary class="fw-semibold small">Como funciona</summary>
        <ul class="small text-muted mt-2 mb-0">
          <li><strong>Vendidas:</strong> vidas vendidas que deveriam pagar a parcela nesta competência. <strong>Confirmadas:</strong> dessas, as que pagaram. <strong>Sem confirmar:</strong> as que ainda não pagaram.</li>
          <li><strong>% de confirmação</strong> = confirmadas ÷ vendidas. Na competência de um mês, a 2ª parcela é das vendas de 2 meses antes, a 3ª de 3 meses antes e a 4ª de 4 meses antes.</li>
          <li><strong>2ª · vidas</strong> (e 3ª, 4ª): vidas confirmadas / vidas vendidas naquela parcela. <strong>2ª · %:</strong> o % de confirmação dela.</li>
          <li><strong>Faltam:</strong> quantas vidas ainda precisam confirmar para chegar à meta do supervisor. <strong>Meta ✓:</strong> meta batida.</li>
          <li>Confirmada = pagamento com status <strong>Pago</strong> lançado na Ficha do Cliente com data dentro da competência. O pagamento é associado à parcela pelo mês do pagamento.</li>
        </ul>
      </details>`;
    installCard('crmParcelasConfirmacao', 'Confirmação de parcelas por competência', html);
    document.getElementById('crmParcelasCompetencia')?.addEventListener('change', e => {
      if (/^\d{4}-\d{2}$/.test(e.target.value)) { state.competencia = e.target.value; renderPainelConfirmacao(); }
    });
    document.getElementById('crmParcelasMeta')?.addEventListener('change', e => {
      const v = e.target.value === '' ? null : Math.max(0, parseInt(e.target.value, 10) || 0);
      state.settings = saveSettings({ metaOverride: v });
      renderPainelConfirmacao();
    });
    document.getElementById('crmParcelasMetaAuto')?.addEventListener('click', () => {
      state.settings = saveSettings({ metaOverride: null });
      renderPainelConfirmacao();
    });
  }

  /* ---------------- Painel 2 ---------------- */
  function renderPainelClassificacao() {
    if (!document.getElementById('parcelasTab')) return;
    state.settings = loadSettings();
    const r = calcularClassificacao(baseClients(), readPessoas(), state.mesRef, { comissaoPct: state.settings.comissaoPct, horizonte: state.settings.horizonte });
    const taxaTxt = r.taxaInadimplencia === null ? '—' : `${r.taxaInadimplencia.toFixed(1).replace('.', ',')}% (${r.inadimplentesDenominador}/${r.denominador})`;
    const badge = cls => ({ Inadimplente: 'bg-danger', 'Atenção': 'bg-warning text-dark', 'Em dia': 'bg-success', Completo: 'bg-primary' }[cls] || 'bg-secondary');
    const rows = r.linhas.map(l => `<tr><td>${esc(l.cliente)}${l.numeroProposta ? `<br><span class="small text-muted">${esc(l.numeroProposta)}</span>` : ''}</td><td>${esc(l.vendedor)}</td><td>${esc(l.entrada)}</td><td>${l.ultimaParcela ? `${l.ultimaParcela.parcela}ª — ${monthLabel(l.ultimaParcela.mes)}` : '—'}</td><td>${l.faltando.length ? l.faltando.map(f => `${f.parcela}ª (${monthLabel(f.mes)})`).join(', ') : '—'}</td><td><span class="badge ${badge(l.classificacao)}">${esc(l.classificacao)}</span></td><td>${money(l.comissaoPerdida)}</td><td><button class="btn btn-sm btn-outline-primary" type="button" onclick="editarCliente('${esc(l.id)}')">Abrir</button></td></tr>`).join('')
      || '<tr><td colspan="8" class="text-muted">Nenhum cliente com parcela vencendo até o mês selecionado.</td></tr>';
    const html = `
      <div class="row g-2 align-items-end mb-3">
        <div class="col-6 col-md-3">
          <label class="form-label small" for="crmParcelasMesRef">Mês de referência</label>
          <input class="form-control form-control-sm" type="month" id="crmParcelasMesRef" value="${esc(state.mesRef)}">
        </div>
        <div class="col-6 col-md-3">
          <label class="form-label small" for="crmParcelasComissaoPct">Comissão por parcela (%)</label>
          <input class="form-control form-control-sm" type="number" min="0" max="100" step="0.1" id="crmParcelasComissaoPct" value="${state.settings.comissaoPct}">
        </div>
        <div class="col-6 col-md-3">
          <label class="form-label small" for="crmParcelasHorizonte">Parcelas comissionadas</label>
          <select class="form-select form-select-sm" id="crmParcelasHorizonte">
            <option value="1"${state.settings.horizonte === 1 ? ' selected' : ''}>1ª parcela</option>
            <option value="3"${state.settings.horizonte === 3 ? ' selected' : ''}>1ª à 3ª parcela</option>
          </select>
        </div>
        <div class="col-12 col-md-3"><span class="small text-muted">Comissão perdida = parcelas não pagas (até o horizonte) × valor mensal × %.</span></div>
      </div>
      <div class="d-flex flex-wrap gap-2 mb-3">
        <span class="badge bg-light text-dark border">Taxa de inadimplência: <strong>${taxaTxt}</strong></span>
        <span class="badge bg-danger">Inadimplente: ${r.contagem.Inadimplente}</span>
        <span class="badge bg-warning text-dark">Atenção: ${r.contagem['Atenção']}</span>
        <span class="badge bg-success">Em dia: ${r.contagem['Em dia']}</span>
        <span class="badge bg-primary">Completo: ${r.contagem.Completo}</span>
      </div>
      <div class="table-responsive" style="max-height:480px;overflow:auto;"><table class="table table-sm align-middle"><thead><tr><th scope="col">Cliente</th><th scope="col">Vendedor</th><th scope="col">Entrada</th><th scope="col">Última parcela</th><th scope="col">Faltando</th><th scope="col">Classificação</th><th scope="col">Comissão perdida</th><th scope="col"></th></tr></thead><tbody>${rows}</tbody></table></div>
      <details><summary class="fw-semibold small">Como foi calculado</summary>
        <ul class="small text-muted mt-2 mb-0">
          <li><strong>Inadimplente:</strong> o cliente não pagou uma parcela que venceu até o mês anterior ao de referência.</li>
          <li><strong>Atenção:</strong> falta só a parcela do mês de referência, que pode ser apenas atraso.</li>
          <li><strong>Em dia:</strong> o cliente pagou todas as parcelas que já venceram.</li>
          <li><strong>Completo:</strong> o cliente pagou todas as parcelas até a 3ª.</li>
          <li><strong>Entrada:</strong> mês da venda. <strong>Última parcela:</strong> a última parcela que o cliente pagou e o mês do pagamento. <strong>Faltando:</strong> parcelas que já venceram e não foram pagas.</li>
          <li><strong>Comissão perdida:</strong> a comissão que o vendedor deixou de receber por causa das parcelas que o cliente não pagou (até a 3ª). Fica R$ 0,00 quando o vendedor não perdeu nada — por exemplo, quando ele recebe só a 1ª parcela e ela já foi paga.</li>
          <li><strong>Taxa de inadimplência:</strong> inadimplentes ÷ clientes que entraram até 2 meses antes do mês de referência.</li>
          <li>Precedência: Completo &gt; Inadimplente &gt; Atenção &gt; Em dia. O pagamento é associado à parcela pelo mês do pagamento. A classificação é só exibição e não altera o status do cliente.</li>
        </ul>
      </details>`;
    installCard('crmParcelasClassificacao', 'Pagamentos por cliente — inadimplência e comissão', html);
    document.getElementById('crmParcelasMesRef')?.addEventListener('change', e => {
      if (/^\d{4}-\d{2}$/.test(e.target.value)) { state.mesRef = e.target.value; renderPainelClassificacao(); }
    });
    document.getElementById('crmParcelasComissaoPct')?.addEventListener('change', e => {
      const v = Number(e.target.value);
      state.settings = saveSettings({ comissaoPct: Number.isFinite(v) ? Math.max(0, Math.min(100, v)) : 5 });
      renderPainelClassificacao();
    });
    document.getElementById('crmParcelasHorizonte')?.addEventListener('change', e => {
      state.settings = saveSettings({ horizonte: Number(e.target.value) === 1 ? 1 : 3 });
      renderPainelClassificacao();
    });
  }

  /* Renderiza os dois painéis da aba Parcelas (chamado ao abrir a aba e ao
   * mudar os filtros de praça/vendedor da aba). */
  function renderParcelas() {
    renderPainelConfirmacao();
    renderPainelClassificacao();
  }

  // Os filtros da aba Parcelas re-renderizam os painéis ao mudar.
  document.getElementById('parcelasPraca')?.addEventListener('change', renderParcelas);
  document.getElementById('parcelasVendedor')?.addEventListener('change', renderParcelas);

  window.crmParcelas = {
    renderParcelas,
    renderPainelConfirmacao,
    renderPainelClassificacao,
    calcularConfirmacao,
    calcularClassificacao,
    analisarCliente,
    monthKey,
    addMonths,
    monthLabel,
    monthDiff,
    pagoNoMes,
    parcelaPaga,
    isVendaValida,
    vidasOf,
    defaultMetaVidas
  };
})(window, document);
