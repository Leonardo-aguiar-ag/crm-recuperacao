/* Melhorias 17/12/2026: Ctrl+K, dashboard vendas, mobile, tema/densidade,
   confiança (loading/erro/salvou) e backup visível. Só dados já carregados
   do dono; nenhum CPF é exibido na busca. */
(function (window, document) {
  'use strict';
  const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const money = v => (Number(v) || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  const norm = v => String(v || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

  /* ---------- 5. Confiança: loading com timeout, erro claro, salvou ---------- */
  let loadingTimer = null;
  function loading(on, texto) {
    let el = document.getElementById('crmLoadingGlobal');
    if (!el) {
      el = document.createElement('div'); el.id = 'crmLoadingGlobal'; el.className = 'crm-loading-global';
      el.setAttribute('role', 'status'); el.setAttribute('aria-live', 'polite');
      el.innerHTML = '<span class="crm-spinner" aria-hidden="true"></span><span id="crmLoadingTexto"></span>';
      document.body.appendChild(el);
    }
    clearTimeout(loadingTimer);
    if (on) {
      el.querySelector('#crmLoadingTexto').textContent = texto || 'Carregando...';
      el.classList.add('show');
      loadingTimer = setTimeout(() => { // nunca trava: some e avisa
        el.classList.remove('show');
        window.showToast?.('Está demorando mais que o normal. Verifique a conexão e tente de novo.', 'warning', 6000);
      }, 20000);
    } else el.classList.remove('show');
  }
  function salvou(texto) { window.showToast?.(texto || 'Salvo com sucesso.', 'success'); }
  function erroClaro(e, contexto) {
    const msg = window.mensagemErroAmigavel ? window.mensagemErroAmigavel(e, contexto)
      : 'Não foi possível concluir. Verifique a conexão e tente de novo.';
    window.showToast?.(msg, 'danger', 6000); return msg;
  }

  /* ---------- 1. Busca global Ctrl+K (sem CPF no resultado) ---------- */
  function itensBusca() {
    const out = [];
    (window.clients || []).forEach(c => out.push({ tipo: 'Cliente/Proposta', titulo: c.nomeTitular || 'Cliente',
      sub: [c.numeroProposta && 'Proposta ' + c.numeroProposta, c.status, c.telefoneTitular].filter(Boolean).join(' · '),
      busca: norm([c.nomeTitular, c.numeroProposta, c.status, c.telefoneTitular, c.emailTitular].join(' ')),
      abrir: () => window.editarCliente?.(c.id) }));
    (window.leadsData || []).forEach(l => out.push({ tipo: 'Lead', titulo: l.nome || 'Lead',
      sub: [l.status, l.cidade && l.cidade + (l.uf ? '/' + l.uf : ''), l.telefone].filter(Boolean).join(' · '),
      busca: norm([l.nome, l.status, l.cidade, l.telefone, l.email].join(' ')),
      abrir: () => window.editarLead?.(l.id) }));
    (window.tarefas || []).forEach(t => out.push({ tipo: 'Tarefa', titulo: t.titulo || 'Tarefa',
      sub: [t.leadNome || t.clientNome, t.data, t.status].filter(Boolean).join(' · '),
      busca: norm([t.titulo, t.leadNome, t.clientNome, t.descricao].join(' ')),
      abrir: () => window.editarTarefa?.(t.id) }));
    return out;
  }
  function abrirBusca() {
    let box = document.getElementById('crmBuscaCtrlK');
    if (!box) {
      box = document.createElement('div'); box.id = 'crmBuscaCtrlK'; box.className = 'crm-ctrlk';
      box.innerHTML = '<div class="crm-ctrlk-card" role="dialog" aria-label="Busca global">' +
        '<input id="crmCtrlKInput" type="text" placeholder="Buscar cliente, lead, proposta ou tarefa..." autocomplete="off" aria-label="Buscar">' +
        '<div id="crmCtrlKResultados" class="crm-ctrlk-resultados"></div>' +
        '<div class="crm-ctrlk-dica">↑↓ navegar · Enter abrir · Esc fechar</div></div>';
      box.addEventListener('click', e => { if (e.target === box) fecharBusca(); });
      document.body.appendChild(box);
      const input = box.querySelector('#crmCtrlKInput');
      input.addEventListener('input', () => renderBusca(input.value));
      input.addEventListener('keydown', e => {
        const itens = [...box.querySelectorAll('.crm-ctrlk-item')];
        const atual = itens.findIndex(i => i.classList.contains('ativo'));
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          const prox = e.key === 'ArrowDown' ? Math.min(itens.length - 1, atual + 1) : Math.max(0, atual - 1);
          itens.forEach((i, ix) => i.classList.toggle('ativo', ix === prox));
          itens[prox]?.scrollIntoView({ block: 'nearest' });
        } else if (e.key === 'Enter') { e.preventDefault(); (itens[atual] || itens[0])?.click(); }
        else if (e.key === 'Escape') fecharBusca();
      });
    }
    box.classList.add('show'); renderBusca('');
    setTimeout(() => box.querySelector('#crmCtrlKInput')?.focus(), 30);
  }
  function fecharBusca() { document.getElementById('crmBuscaCtrlK')?.classList.remove('show'); }
  function renderBusca(termo) {
    const el = document.getElementById('crmCtrlKResultados'); if (!el) return;
    const t = norm(termo).trim();
    const achados = itensBusca().filter(i => !t || t.split(/\s+/).every(p => i.busca.includes(p))).slice(0, 20);
    el.innerHTML = achados.length ? achados.map((i, ix) =>
      `<button type="button" class="crm-ctrlk-item${ix === 0 ? ' ativo' : ''}" data-ix="${ix}"><span class="crm-ctrlk-tipo">${esc(i.tipo)}</span><span class="crm-ctrlk-titulo">${esc(i.titulo)}</span><span class="crm-ctrlk-sub">${esc(i.sub)}</span></button>`).join('')
      : '<div class="crm-ctrlk-vazio">Nada encontrado. Tente outro nome, telefone ou número da proposta.</div>';
    el.querySelectorAll('.crm-ctrlk-item').forEach((b, ix) => b.addEventListener('click', () => { fecharBusca(); achados[ix].abrir(); }));
  }
  // Ctrl+K e / pertencem a busca global da topbar (crm-global-search);
  // este modal segue disponivel via window.crmMelhorias6.abrirBusca.

  /* ---------- 2. Dashboard de vendas por origem/código ---------- */
  const FECHADO = /implantado|vendido|convertido|processado|aguardando pagamento/i;
  function origemDe(x) {
    const q = x.quiz || {};
    // Estruturado primeiro (item 11), legado como fallback.
    const codigo = String(x.codigoOrigem || x.campanha || q.codigo || x.codigoAnuncio || '').trim().toUpperCase();
    if (/^(SM1|OF1|LEAD1|SITE1|RMKT1|AMP1)$/.test(codigo)) return codigo;
    if (x.origem) return String(x.origem);
    const fonte = String(x.fonte || x.fonteVenda || q.origem || '').trim();
    if (x.origin === 'site-hapvida' || x.createdBy === 'site-hapvida'
      || x.quiz || /site|hapvida-saude|simule/i.test(fonte)) return 'Site Hapvida';
    if (x.origin || x.import_job_id) return 'Importação';
    return fonte || 'Não informada';
  }
  function noPeriodo(dataStr) {
    const periodo = document.getElementById('periodoFiltro')?.value || 'todos';
    if (!window.crmPeriodos || periodo === 'todos') return true;
    const janela = window.crmPeriodos.resolver({ periodo,
      startDate: document.getElementById('dataInicioIntervalo')?.value || '',
      endDate: document.getElementById('dataFimIntervalo')?.value || '' });
    return janela.error ? true : window.crmPeriodos.contem(janela, dataStr);
  }
  function renderDashboardVendas() {
    const dash = document.getElementById('dashboardTab'); if (!dash) return;
    let card = document.getElementById('crmDashboardVendas');
    if (!card) {
      card = document.createElement('div'); card.id = 'crmDashboardVendas'; card.className = 'card card-custom mb-4';
      const gestao = document.getElementById('gestaoDashboardCard');
      if (gestao) gestao.before(card); else dash.appendChild(card);
    }
    const leads = (window.leadsData || []).filter(l => noPeriodo(String(l.abertura || l.createdAt || '').slice(0, 10)));
    const propostas = (window.clients || []).filter(c => noPeriodo(c.data));
    const fechadas = propostas.filter(c => FECHADO.test(String(c.status || '')));
    const valor = fechadas.reduce((a, c) => a + (Number(c.valorComDesconto ?? c.valor) || 0), 0);
    const conversao = leads.length ? (fechadas.length / leads.length * 100) : 0;
    const porOrigem = {};
    leads.forEach(l => { const o = origemDe(l); (porOrigem[o] ||= { leads: 0, propostas: 0, fechadas: 0, valor: 0 }).leads++; });
    propostas.forEach(c => { const o = origemDe(c); const r = (porOrigem[o] ||= { leads: 0, propostas: 0, fechadas: 0, valor: 0 });
      r.propostas++; if (FECHADO.test(String(c.status || ''))) { r.fechadas++; r.valor += Number(c.valorComDesconto ?? c.valor) || 0; } });
    const ranking = Object.entries(porOrigem).sort((a, b) => b[1].fechadas - a[1].fechadas || b[1].propostas - a[1].propostas || b[1].leads - a[1].leads || b[1].valor - a[1].valor);
    const semCodigo = x => !String((x.quiz || {}).codigo || x.codigoAnuncio || x.codigoOrigem || '').trim();
    const semCodLeads = leads.filter(semCodigo).length;
    const semCodVendas = fechadas.filter(semCodigo).length;
    const linhas = ranking
      .map(([o, r]) => `<tr><td data-label="Origem/código">${esc(o)}</td><td data-label="Leads">${r.leads}</td><td data-label="Propostas">${r.propostas}</td><td data-label="Fechamentos">${r.fechadas}</td><td data-label="Conversão">${r.leads ? (r.fechadas / r.leads * 100).toFixed(1).replace('.', ',') + '%' : '—'}</td><td data-label="Valor">${money(r.valor)}</td></tr>`).join('');
    card.innerHTML = '<h5 class="fw-bold mb-3"><i class="bi bi-graph-up-arrow me-2"></i>Vendas por origem/código</h5>' +
      '<div class="row g-2 mb-3">' +
      [['Leads', leads.length], ['Propostas', propostas.length], ['Fechamentos', fechadas.length],
       ['Conversão lead→fechamento', conversao.toFixed(1).replace('.', ',') + '%'], ['Valor fechado', money(valor)]]
        .map(([k, v]) => `<div class="col-6 col-md"><div class="crm-vendas-kpi"><span>${k}</span><strong>${v}</strong></div></div>`).join('') + '</div>' +
      '<div class="table-responsive"><table class="table crm-tabela-cartoes"><thead><tr><th>Origem/código</th><th>Leads</th><th>Propostas</th><th>Fechamentos</th><th>Conversão</th><th>Valor</th></tr></thead><tbody>' +
      (linhas || '<tr><td colspan="6" class="text-center text-muted py-3">Sem dados no período.</td></tr>') + '</tbody></table></div>' +
      '<div class="small text-muted mt-2"><strong>Ranking por resultado:</strong> ordenado por vendas, propostas e leads do CRM. Conversas por anúncio/arte ficam no painel Campanhas Meta (Site Hapvida), separadas do site — proposta/venda só é atribuída quando há código (SM1, OF1, LEAD1...). Sem código no período: ' + semCodLeads + ' lead(s) e ' + semCodVendas + ' venda(s) sem atribuição — não entram em nenhum anúncio.</div>';
  }

  /* ---------- 3. Barra inferior mobile ---------- */
  function barraMobile() {
    if (document.getElementById('crmBarraMobile')) return;
    const nav = document.createElement('nav'); nav.id = 'crmBarraMobile'; nav.className = 'crm-barra-mobile';
    nav.setAttribute('aria-label', 'Navegação rápida');
    nav.innerHTML = [['leadsTab', 'bi-funnel', 'Leads'], ['tarefasTab', 'bi-check2-square', 'Tarefas'],
      ['propostasTab', 'bi-file-earmark-text', 'Propostas'], ['mais', 'bi-grid', 'Mais']]
      .map(([tab, icon, label]) => `<button type="button" data-tab="${tab}"><i class="bi ${icon}"></i><span>${label}</span></button>`).join('');
    nav.addEventListener('click', e => {
      const b = e.target.closest('button[data-tab]'); if (!b) return;
      if (b.dataset.tab === 'mais') document.getElementById('sidebar')?.classList.add('mobile-open');
      else window.switchTab?.(b.dataset.tab);
    });
    document.body.appendChild(nav);
  }

  /* ---------- 4. Tema + densidade (barra 275px intacta) ---------- */
  function aplicarDensidade(d) {
    document.body.classList.toggle('crm-densidade-compacta', d === 'compacto');
    document.body.classList.toggle('crm-densidade-confortavel', d !== 'compacto');
    try { localStorage.setItem('crmDensidade', d); } catch {}
    document.querySelectorAll('[data-crm-densidade]').forEach(b => b.classList.toggle('active', b.dataset.crmDensidade === d));
  }
  function controlesTemaDensidade() {
    const perfil = document.getElementById('perfilTab'); if (!perfil || document.getElementById('crmTemaDensidade')) return;
    const card = document.createElement('div'); card.id = 'crmTemaDensidade'; card.className = 'card card-custom mb-3';
    card.innerHTML = '<h6 class="fw-bold mb-2">Tema e densidade</h6>' +
      '<div class="d-flex flex-wrap gap-2 mb-2"><button type="button" class="btn btn-outline-primary" onclick="setTheme(\'light\')">☀️ Claro</button>' +
      '<button type="button" class="btn btn-outline-primary" onclick="setTheme(\'dark\')">🌙 Escuro</button></div>' +
      '<div class="d-flex flex-wrap gap-2"><button type="button" class="btn btn-outline-secondary" data-crm-densidade="compacto">Compacto</button>' +
      '<button type="button" class="btn btn-outline-secondary" data-crm-densidade="confortavel">Confortável</button></div>';
    card.querySelectorAll('[data-crm-densidade]').forEach(b => b.addEventListener('click', () => { aplicarDensidade(b.dataset.crmDensidade); salvou('Densidade salva.'); }));
    perfil.prepend(card);
    aplicarDensidade(localStorage.getItem('crmDensidade') || 'confortavel');
  }

  /* ---------- 6. Backup visível + testar restauração (dry-run) ---------- */
  async function token() { try { return await window.auth?.currentUser?.getIdToken(); } catch { return null; } }
  async function backupApi(action) {
    const t = await token();
    const r = await fetch('/api/backup-crm?action=' + action, { headers: t ? { Authorization: 'Bearer ' + t } : {} });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || j.ok === false) throw new Error(j.error || ('HTTP ' + r.status));
    return j;
  }
  function fmtBytes(n) { if (!n) return '—'; const u = ['B', 'KB', 'MB', 'GB']; let i = 0; while (n >= 1024 && i < 3) { n /= 1024; i++; } return n.toFixed(i ? 1 : 0).replace('.', ',') + ' ' + u[i]; }
  async function renderBackup() {
    const perfil = document.getElementById('perfilTab'); if (!perfil) return;
    let card = document.getElementById('crmBackupVisivel');
    if (!card) {
      card = document.createElement('div'); card.id = 'crmBackupVisivel'; card.className = 'card card-custom mb-3';
      card.innerHTML = '<h6 class="fw-bold mb-2"><i class="bi bi-shield-check me-1"></i>Backup do CRM</h6>' +
        '<div id="crmBackupInfo" class="small text-muted mb-2">Consultando última cópia...</div>' +
        '<button type="button" class="btn btn-outline-success" id="crmBackupTestar">Testar restauração (sem tocar nos dados)</button>' +
        '<div id="crmBackupResultado" class="small mt-2" role="status" aria-live="polite"></div>';
      perfil.prepend(card);
      card.querySelector('#crmBackupTestar').addEventListener('click', async ev => {
        const btn = ev.currentTarget, out = card.querySelector('#crmBackupResultado');
        btn.disabled = true; loading(true, 'Testando restauração...');
        try {
          const j = await backupApi('test-restore');
          out.textContent = 'Teste OK: ' + (j.totalWrites ?? 0) + ' registros seriam restaurados. Nada foi alterado.';
          salvou('Teste de restauração concluído sem alterar dados.');
        } catch (e) { out.textContent = erroClaro(e, 'backup'); }
        finally { btn.disabled = false; loading(false); }
      });
    }
    try {
      const j = await backupApi('status'); const s = j.status || {};
      const quando = s.lastSuccessAt || s.updatedAt || s.finishedAt;
      card.querySelector('#crmBackupInfo').textContent =
        'Última cópia: ' + (quando ? new Date(quando).toLocaleString('pt-BR') : 'ainda não registrada') +
        ' · Tamanho: ' + fmtBytes(s.bytes || s.sizeBytes || s.tamanhoBytes) +
        (s.totalRecords ? ' · Registros: ' + s.totalRecords : '');
    } catch { card.querySelector('#crmBackupInfo').textContent = 'Não foi possível consultar a última cópia agora.'; }
  }

  /* ---------- Atalhos: N lead, T tarefa, P proposta, / buscar ---------- */
  function digitando(e) {
    const el = e.target;
    return !!(el && (el.isContentEditable || /INPUT|TEXTAREA|SELECT/.test(el.tagName || '')));
  }
  function ajudaAtalhos() {
    if (document.getElementById('crmAtalhosAjuda')) return;
    const el = document.createElement('div'); el.id = 'crmAtalhosAjuda'; el.className = 'crm-atalhos-ajuda';
    el.setAttribute('aria-label', 'Atalhos de teclado');
    el.innerHTML = '<kbd>N</kbd> novo lead · <kbd>T</kbd> tarefa · <kbd>P</kbd> proposta · <kbd>/</kbd> buscar · <kbd>Ctrl+K</kbd> busca global';
    document.body.appendChild(el);
  }
  document.addEventListener('keydown', e => {
    if (e.ctrlKey || e.metaKey || e.altKey || digitando(e)) return;
    if (document.querySelector('.modal.show')) return;
    const k = e.key.toLowerCase();
    if (k === 'n') { e.preventDefault(); window.abrirModalNovoLead?.(); }
    else if (k === 't') { e.preventDefault(); window.abrirModalTarefa?.(); }
    else if (k === 'p') { e.preventDefault(); window.switchTab?.('propostasTab'); }
  });

  function init() {
    ajudaAtalhos();
    barraMobile(); controlesTemaDensidade(); renderBackup(); renderDashboardVendas();
    ['periodoFiltro', 'dataInicioIntervalo', 'dataFimIntervalo'].forEach(id =>
      document.getElementById(id)?.addEventListener('change', renderDashboardVendas));
    setInterval(renderDashboardVendas, 60000);
    const ph = document.getElementById('buscaGlobal');
    if (ph) ph.placeholder = '🔍 Buscar cliente, lead, tarefa... (Ctrl+K)';
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
  window.crmMelhorias6 = { abrirBusca, digitando, renderDashboardVendas, aplicarDensidade, loading, salvou, erroClaro, origemDe };
})(window, document);
