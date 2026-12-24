/* Etapa 1 (visual) da lista 360 — 23/12/2026.
   1) Paleta de comandos Ctrl/Cmd+K (nome/telefone + acoes) e atalhos
      (N novo lead e / busca ja existiam; aqui entram ? ajuda e a paleta,
      sempre sem disparar digitando em campo nem com modal aberto).
   2) Densidade compacta/confortavel (preferencia salva, reaproveita a
      chave crmDensidade) com botoes no topo e no Meu Perfil.
   3) Visoes salvas de filtros com nome (chips criar/aplicar/excluir),
      por usuario, sobre os presets de leads ja existentes — incluindo
      retornos de hoje e modo lista/pipeline na visao.
   4) Fonte maior + contraste reforcado (preferencia salva); status
      sempre com icone + texto, nunca so pela cor.
   5) Menu lateral recolhivel com favoritos (estado salvo por usuario).
   6) Tela inicial por papel: faixa no topo do dashboard com o recorte
      do papel (gerente geral/equipe, supervisor equipe/fila, vendedor
      sua fila; pendente/sem acesso nao ve nada).
   Isolamento: so usa dados ja carregados no escopo do papel
   (window.leadsData/clients/tarefas) e acoes que o papel ja pode ver
   (Equipe so gerente, Site Hapvida so dono). Nada de Portais, MFA
   continua opcional, CRM segue so trafego pago. */
(function (window, document) {
  'use strict';

  const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
  const norm = v => String(v || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase('pt-BR').trim();

  function uid() { return window.currentUser?.uid || 'anon'; }
  function lerPref(chave, padrao) {
    try { const v = window.localStorage?.getItem(chave); return v == null ? padrao : v; }
    catch (_) { return padrao; }
  }
  function salvarPref(chave, valor) {
    try { window.localStorage?.setItem(chave, valor); } catch (_) {}
  }
  function acessoAtivo() {
    // Pendente/bloqueado/sem acesso: shell nao aparece e nada daqui roda.
    return !!document.body?.classList?.contains('crm-acesso-ativo')
      && !!window.currentUser?.uid;
  }
  function papelAtual() {
    const perfil = window.currentProfile || {};
    const bruto = String(perfil.role || document.getElementById('userRole')?.textContent || '')
      .trim().toLowerCase();
    if (bruto === 'admin') return 'gerente';
    return ['gerente', 'supervisor', 'vendedor'].includes(bruto) ? bruto : 'vendedor';
  }
  function ehDono() {
    const perfil = window.currentProfile || {};
    if (perfil.isOwner === true) return true;
    const nav = document.getElementById('navSiteHapvida');
    return !!nav && nav.style.display !== 'none';
  }
  function digitando(evento) {
    const el = evento?.target;
    return !!(el && (el.isContentEditable || /INPUT|TEXTAREA|SELECT/.test(el.tagName || '')));
  }

  // ---------- 4) Status nunca so pela cor: icone + texto ----------
  const ICONES_STATUS = [
    [/convertido|implantado|processado|pago|conclu/i, 'bi-check-circle-fill'],
    [/perfil inv|desist|recus|cancel|perdido/i, 'bi-x-circle-fill'],
    [/negocia/i, 'bi-arrow-left-right'],
    [/atendimento|analise|análise/i, 'bi-headset'],
    [/aguardando|pendente/i, 'bi-hourglass-split'],
    [/novo|dispon/i, 'bi-stars'],
    [/retorno|follow/i, 'bi-calendar-check'],
    [/atrasad|vencid/i, 'bi-exclamation-triangle-fill']
  ];
  function statusIcone(status) {
    const texto = String(status || '');
    for (const [padrao, icone] of ICONES_STATUS) if (padrao.test(texto)) return icone;
    return 'bi-tag-fill';
  }
  function statusSeloHtml(status) {
    const texto = String(status || 'Sem status');
    return `<span class="crm360-status-selo"><i class="bi ${statusIcone(texto)}" aria-hidden="true"></i>${esc(texto)}</span>`;
  }

  // ---------- 6) Resumo da tela inicial por papel ----------
  const STATUS_FINAIS = /convertido|perfil inv|desist|implantado/i;
  function resumoHome(dados, hoje) {
    const { leads, clientes, tarefas } = dados || {};
    const dia = hoje || new Date().toISOString().slice(0, 10);
    const abertos = (leads || []).filter(l => !STATUS_FINAIS.test(String(l?.status || '')));
    const retornos = abertos.filter(l => {
      const data = String(l?.dataRetorno || l?.followUpDate || '').slice(0, 10);
      return data && data <= dia;
    });
    const novos = abertos.filter(l => /novo|dispon/i.test(String(l?.status || 'Novo')));
    const aguardando = (clientes || []).filter(c =>
      /aguardando|analise|análise/i.test(String(c?.status || '')));
    const tarefasHoje = (tarefas || []).filter(t =>
      !t?.concluida && String(t?.data || '').slice(0, 10) <= dia && t?.data);
    return {
      leadsAbertos: abertos.length,
      retornos: retornos.length,
      novos: novos.length,
      propostasAguardando: aguardando.length,
      tarefasHoje: tarefasHoje.length
    };
  }
  const RECORTE_PAPEL = {
    gerente: { titulo: 'Visão geral e da equipe', texto: 'Você vê a base completa e a equipe. Comece pelos cards e pelo gráfico; a fila de urgências fica logo abaixo.' },
    supervisor: { titulo: 'Sua equipe e sua fila', texto: 'Você vê os leads da sua equipe e os seus. Comece pelos cards; a fila de urgências fica logo abaixo do gráfico.' },
    vendedor: { titulo: 'Sua fila', texto: 'Você vê só os leads atribuídos a você. Comece pelos cards; sua fila de urgências fica logo abaixo do gráfico.' }
  };

  // ---------- 1) Acoes da paleta (respeitando o papel) ----------
  function acoesPaleta(papel, dono) {
    const acoes = [
      { id: 'novo-lead', icone: 'bi-person-plus-fill', titulo: 'Novo lead', dica: 'Atalho N', termos: 'novo lead cadastrar cliente', executar: () => window.abrirModalNovoLead?.() },
      { id: 'dashboard', icone: 'bi-grid-1x2', titulo: 'Ir para o Dashboard', dica: 'Cards e gráfico no topo', termos: 'dashboard inicio home cards grafico', executar: () => window.switchTab?.('dashboardTab') },
      { id: 'funil', icone: 'bi-funnel-fill', titulo: 'Ir para o funil de leads', dica: 'Pipeline por status', termos: 'funil leads pipeline kanban', executar: () => { window.switchTab?.('leadsTab'); window.setLeadView?.('pipeline'); } },
      { id: 'exportar-filtrados', icone: 'bi-file-earmark-spreadsheet', titulo: 'Exportar leads filtrados (CSV)', dica: 'Sem CPF e sem e-mail', termos: 'exportar csv leads filtrados planilha', executar: () => { window.switchTab?.('leadsTab'); window.exportarLeadsFiltradosCSV?.(); } },
      { id: 'tarefas', icone: 'bi-check2-square', titulo: 'Minhas tarefas', dica: '', termos: 'tarefas retorno agenda', executar: () => window.switchTab?.('tarefasTab') },
      { id: 'propostas', icone: 'bi-file-earmark-text', titulo: 'Propostas', dica: 'Atalho P', termos: 'propostas ficha cliente', executar: () => window.switchTab?.('propostasTab') },
      { id: 'calculadora', icone: 'bi-calculator', titulo: 'Calculadora / cotador', dica: '', termos: 'calculadora cotacao cotador preco', executar: () => window.switchTab?.('calculadoraTab') },
      { id: 'analises', icone: 'bi-graph-up-arrow', titulo: 'Análises', dica: '', termos: 'analises relatorio conversao campanha', executar: () => window.switchTab?.('analisesTab') },
      { id: 'perfil', icone: 'bi-person-circle', titulo: 'Meu perfil e aparência', dica: 'Tema, densidade, fonte, contraste', termos: 'perfil aparencia tema densidade fonte contraste', executar: () => window.switchTab?.('perfilTab') },
      { id: 'atalhos', icone: 'bi-keyboard', titulo: 'Ver atalhos de teclado', dica: 'Atalho ?', termos: 'atalhos teclado ajuda comandos', executar: () => abrirAjudaAtalhos() }
    ];
    if (papel === 'gerente') {
      acoes.push({ id: 'equipe', icone: 'bi-people-fill', titulo: 'Equipe', dica: 'Só gerente', termos: 'equipe vendedores supervisor distribuir', executar: () => window.switchTab?.('equipeTab') });
      acoes.push({ id: 'backup', icone: 'bi-download', titulo: 'Exportar backup (LGPD)', dica: 'Só gerente', termos: 'backup exportar base lgpd', executar: () => window.exportBackup?.() });
    }
    if (dono) {
      acoes.push({ id: 'site-hapvida', icone: 'bi-globe2', titulo: 'Site Hapvida', dica: 'Só o Leonardo', termos: 'site hapvida leads site', executar: () => window.switchTab?.('siteHapvidaTab') });
    }
    return acoes;
  }
  function filtrarAcoes(acoes, termo) {
    const t = norm(termo);
    if (!t) return acoes.slice();
    return acoes.filter(a => norm(`${a.titulo} ${a.termos || ''}`).includes(t)
      || t.split(/\s+/).every(p => norm(`${a.titulo} ${a.termos || ''}`).includes(p)));
  }

  let paletaItens = [];
  let paletaAtivo = 0;
  function fecharPaleta() {
    document.getElementById('crm360Paleta')?.classList.remove('show');
  }
  function renderPaleta(termo) {
    const lista = document.getElementById('crm360PaletaResultados');
    if (!lista) return;
    const acoes = filtrarAcoes(acoesPaleta(papelAtual(), ehDono()), termo)
      .map(a => ({ tipo: 'Ação', icone: a.icone, titulo: a.titulo, sub: a.dica || '', executar: a.executar }));
    let registros = [];
    if (String(termo || '').trim().length >= 2 && window.crmGlobalSearch?.buscarLocal) {
      registros = window.crmGlobalSearch.buscarLocal(String(termo).trim()).slice(0, 8)
        .map(r => ({
          tipo: r.type, icone: r.icon || 'bi-search', titulo: r.title, sub: r.subtitle || '',
          executar: () => {
            const id = r.leadId || String(r.key || '').split(':').slice(1).join(':');
            if (r.type === 'Lead') window.editarLead?.(id);
            else if (r.type === 'Tarefa') window.editarTarefa?.(id);
            else window.editarCliente?.(id);
          }
        }));
    }
    paletaItens = [...registros, ...acoes];
    paletaAtivo = 0;
    lista.innerHTML = paletaItens.length
      ? paletaItens.map((item, i) => `<button type="button" class="crm360-paleta-item${i === 0 ? ' ativo' : ''}" data-ix="${i}" role="option" aria-selected="${i === 0}">
          <i class="bi ${esc(item.icone)}" aria-hidden="true"></i>
          <span class="crm360-paleta-textos"><strong>${esc(item.titulo)}</strong>${item.sub ? `<small>${esc(item.sub)}</small>` : ''}</span>
          <span class="crm360-paleta-tipo">${esc(item.tipo)}</span></button>`).join('')
      : '<div class="crm360-paleta-vazio">Nada encontrado. Tente parte do nome, telefone com DDD ou uma ação (ex.: exportar).</div>';
    lista.querySelectorAll('.crm360-paleta-item').forEach(botao => {
      botao.addEventListener('click', () => executarPaleta(Number(botao.dataset.ix)));
      botao.addEventListener('mousemove', () => marcarPaleta(Number(botao.dataset.ix)));
    });
  }
  function marcarPaleta(indice) {
    paletaAtivo = Math.max(0, Math.min(indice, paletaItens.length - 1));
    document.querySelectorAll('.crm360-paleta-item').forEach((el, i) => {
      el.classList.toggle('ativo', i === paletaAtivo);
      el.setAttribute('aria-selected', String(i === paletaAtivo));
      if (i === paletaAtivo) el.scrollIntoView({ block: 'nearest' });
    });
  }
  function executarPaleta(indice) {
    const item = paletaItens[indice];
    fecharPaleta();
    if (item) setTimeout(() => { try { item.executar(); } catch (_) {} }, 30);
  }
  function abrirPaleta() {
    if (!acessoAtivo()) return;
    let box = document.getElementById('crm360Paleta');
    if (!box) {
      box = document.createElement('div');
      box.id = 'crm360Paleta';
      box.className = 'crm360-paleta';
      box.innerHTML = `<div class="crm360-paleta-card" role="dialog" aria-modal="true" aria-label="Busca global e ações">
        <div class="crm360-paleta-topo"><i class="bi bi-search" aria-hidden="true"></i>
        <input id="crm360PaletaInput" type="text" autocomplete="off" spellcheck="false"
          placeholder="Buscar por nome ou telefone, ou digite uma ação (novo lead, funil, exportar…)"
          aria-label="Buscar por nome, telefone ou ação"></div>
        <div id="crm360PaletaResultados" class="crm360-paleta-resultados" role="listbox" aria-label="Resultados e ações"></div>
        <div class="crm360-paleta-dica"><kbd>↑</kbd><kbd>↓</kbd> navegar · <kbd>Enter</kbd> abrir · <kbd>Esc</kbd> fechar · <kbd>?</kbd> atalhos</div></div>`;
      box.addEventListener('click', e => { if (e.target === box) fecharPaleta(); });
      document.body.appendChild(box);
      const input = box.querySelector('#crm360PaletaInput');
      input.addEventListener('input', () => renderPaleta(input.value));
      input.addEventListener('keydown', e => {
        if (e.key === 'ArrowDown') { e.preventDefault(); marcarPaleta(paletaAtivo + 1); }
        else if (e.key === 'ArrowUp') { e.preventDefault(); marcarPaleta(paletaAtivo - 1); }
        else if (e.key === 'Enter') { e.preventDefault(); executarPaleta(paletaAtivo); }
        else if (e.key === 'Escape') fecharPaleta();
      });
    }
    window.crmGlobalSearch?.close?.();
    box.classList.add('show');
    const input = box.querySelector('#crm360PaletaInput');
    input.value = '';
    renderPaleta('');
    setTimeout(() => input.focus(), 30);
  }

  // ---------- 1) Ajuda de atalhos (?) ----------
  function fecharAjudaAtalhos() {
    document.getElementById('crm360Atalhos')?.classList.remove('show');
  }
  function abrirAjudaAtalhos() {
    if (!acessoAtivo()) return;
    let box = document.getElementById('crm360Atalhos');
    if (!box) {
      box = document.createElement('div');
      box.id = 'crm360Atalhos';
      box.className = 'crm360-paleta';
      const linhas = [
        ['Ctrl+K / Cmd+K', 'Busca global e ações (nome, telefone, novo lead, funil, exportar)'],
        ['/', 'Buscar na barra do topo (telefone com/sem DDI 55, DDD e máscara)'],
        ['N', 'Novo lead'],
        ['T', 'Nova tarefa'],
        ['P', 'Propostas'],
        ['G depois D / L / T', 'Dashboard / Leads / Tarefas'],
        ['?', 'Esta ajuda de atalhos'],
        ['Esc', 'Fechar busca, ajuda ou janela aberta']
      ].map(([tecla, desc]) => `<div class="crm360-atalho-linha"><kbd>${esc(tecla)}</kbd><span>${esc(desc)}</span></div>`).join('');
      box.innerHTML = `<div class="crm360-paleta-card" role="dialog" aria-modal="true" aria-label="Atalhos de teclado">
        <div class="crm360-atalhos-topo"><h6 class="fw-bold m-0"><i class="bi bi-keyboard me-2"></i>Atalhos de teclado</h6>
        <button type="button" class="btn btn-sm btn-outline-secondary" id="crm360AtalhosFechar" aria-label="Fechar ajuda">Fechar</button></div>
        ${linhas}
        <p class="small text-muted mt-2 mb-0">Os atalhos de uma tecla não disparam enquanto você digita em um campo.</p></div>`;
      box.addEventListener('click', e => { if (e.target === box) fecharAjudaAtalhos(); });
      document.body.appendChild(box);
      box.querySelector('#crm360AtalhosFechar').addEventListener('click', fecharAjudaAtalhos);
    }
    box.classList.add('show');
    setTimeout(() => box.querySelector('#crm360AtalhosFechar')?.focus(), 30);
  }

  // ---------- 2+4) Densidade, fonte maior, contraste ----------
  function densidadeAtual() {
    return lerPref('crmDensidade', 'confortavel') === 'compacto' ? 'compacto' : 'confortavel';
  }
  function aplicarDensidade360(densidade) {
    const valor = densidade === 'compacto' ? 'compacto' : 'confortavel';
    if (window.crmMelhorias6?.aplicarDensidade) window.crmMelhorias6.aplicarDensidade(valor);
    else {
      document.body.classList.toggle('crm-densidade-compacta', valor === 'compacto');
      document.body.classList.toggle('crm-densidade-confortavel', valor !== 'compacto');
      salvarPref('crmDensidade', valor);
    }
    document.querySelectorAll('[data-crm360-densidade]').forEach(b => {
      const ativo = b.dataset.crm360Densidade === valor;
      b.classList.toggle('active', ativo);
      b.setAttribute('aria-pressed', String(ativo));
    });
    const topo = document.getElementById('btnDensidadeTopo');
    if (topo) {
      topo.setAttribute('aria-pressed', String(valor === 'compacto'));
      topo.title = valor === 'compacto'
        ? 'Densidade compacta ligada — clique para confortável'
        : 'Densidade confortável — clique para compacta';
    }
  }
  function contrasteAtivo() { return lerPref('crmContrasteReforcado', '0') === '1'; }
  function aplicarContraste(ativo) {
    document.body.classList.toggle('contraste-reforcado', !!ativo);
    salvarPref('crmContrasteReforcado', ativo ? '1' : '0');
    document.querySelectorAll('[data-crm360-contraste]').forEach(b => {
      b.classList.toggle('active', !!ativo);
      b.setAttribute('aria-pressed', String(!!ativo));
    });
    const topo = document.getElementById('btnContrasteTopo');
    if (topo) topo.setAttribute('aria-pressed', String(!!ativo));
  }
  function fonteMaiorAtiva() {
    return ['maior', 'extra'].includes(lerPref('fontSize', 'padrao'));
  }
  function aplicarFonteMaior(ativo) {
    if (window.setFontSize) window.setFontSize(ativo ? 'maior' : 'padrao');
    document.querySelectorAll('[data-crm360-fonte]').forEach(b => {
      b.classList.toggle('active', !!ativo);
      b.setAttribute('aria-pressed', String(!!ativo));
    });
  }

  // ---------- 5) Menu recolhivel + favoritos ----------
  function chaveMenu() { return `crmMenuRecolhido:${uid()}`; }
  function chaveFavoritos() { return `crmMenuFavoritos:${uid()}`; }
  function favoritos() {
    try {
      const v = JSON.parse(lerPref(chaveFavoritos(), '[]'));
      return Array.isArray(v) ? v.filter(x => typeof x === 'string') : [];
    } catch (_) { return []; }
  }
  function menuRecolhido() { return lerPref(chaveMenu(), '0') === '1'; }
  function aplicarMenuRecolhido(recolhido, salvar) {
    document.body.classList.toggle('menu-recolhido', !!recolhido);
    if (salvar !== false) salvarPref(chaveMenu(), recolhido ? '1' : '0');
    const botao = document.getElementById('btnMenuRecolher');
    if (botao) {
      botao.setAttribute('aria-expanded', String(!recolhido));
      botao.title = recolhido ? 'Expandir menu lateral' : 'Recolher menu lateral';
      botao.innerHTML = `<i class="bi bi-chevron-${recolhido ? 'right' : 'left'}" aria-hidden="true"></i><span class="link-text">${recolhido ? 'Expandir menu' : 'Recolher menu'}</span>`;
    }
  }
  function renderFavoritos() {
    const caixa = document.getElementById('crm360Favoritos');
    if (!caixa) return;
    const favs = favoritos();
    const links = favs.map(tab => document.querySelector(`.sidebar .nav-items > .nav-link[data-tab="${tab}"]`))
      .filter(link => link && link.style.display !== 'none');
    caixa.hidden = !links.length;
    caixa.innerHTML = links.length
      ? `<div class="nav-group-title">Favoritos</div>` + links.map(link => {
          const icone = link.querySelector('i')?.className || 'bi-star-fill';
          const texto = link.querySelector('.link-text')?.textContent || link.dataset.tab;
          const ativo = link.classList.contains('active');
          return `<a class="nav-link crm360-favorito-link${ativo ? ' active' : ''}" data-tab="${esc(link.dataset.tab)}" href="${esc(link.getAttribute('href') || '#')}" title="${esc(texto)}"><i class="${esc(icone)}"></i><span class="link-text">${esc(texto)}</span></a>`;
        }).join('')
      : '';
    caixa.querySelectorAll('.crm360-favorito-link').forEach(link => {
      link.addEventListener('click', e => {
        e.preventDefault();
        window.switchTab?.(link.dataset.tab);
      });
    });
    document.querySelectorAll('.crm360-fav-estrela').forEach(estrela => {
      const ativo = favs.includes(estrela.dataset.tab);
      estrela.classList.toggle('ativo', ativo);
      estrela.setAttribute('aria-pressed', String(ativo));
      estrela.innerHTML = `<i class="bi bi-star${ativo ? '-fill' : ''}" aria-hidden="true"></i>`;
    });
  }
  function alternarFavorito(tab) {
    const favs = favoritos();
    const proximos = favs.includes(tab) ? favs.filter(x => x !== tab) : [...favs, tab].slice(-8);
    salvarPref(chaveFavoritos(), JSON.stringify(proximos));
    renderFavoritos();
  }
  function montarMenu() {
    const nav = document.querySelector('.sidebar .nav-items');
    if (!nav || document.getElementById('crm360Favoritos')) return;
    const caixa = document.createElement('div');
    caixa.id = 'crm360Favoritos';
    caixa.className = 'crm360-favoritos';
    caixa.hidden = true;
    nav.prepend(caixa);
    nav.querySelectorAll(':scope > .nav-link[data-tab]').forEach(link => {
      if (link.querySelector('.crm360-fav-estrela')) return;
      const texto = link.querySelector('.link-text')?.textContent || link.dataset.tab;
      const estrela = document.createElement('span');
      estrela.className = 'crm360-fav-estrela';
      estrela.dataset.tab = link.dataset.tab;
      estrela.setAttribute('role', 'button');
      estrela.setAttribute('tabindex', '0');
      estrela.setAttribute('aria-pressed', 'false');
      estrela.setAttribute('aria-label', `Favoritar ${texto} no menu`);
      estrela.title = 'Favoritar no menu';
      estrela.addEventListener('click', e => {
        e.preventDefault(); e.stopPropagation();
        alternarFavorito(link.dataset.tab);
      });
      estrela.addEventListener('keydown', e => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault(); e.stopPropagation();
          alternarFavorito(link.dataset.tab);
        }
      });
      link.appendChild(estrela);
      link.title = texto;
    });
    const rodape = document.querySelector('.sidebar .sidebar-footer');
    if (rodape && !document.getElementById('btnMenuRecolher')) {
      const botao = document.createElement('button');
      botao.type = 'button';
      botao.id = 'btnMenuRecolher';
      botao.className = 'btn btn-outline-secondary btn-sm crm360-menu-recolher';
      botao.setAttribute('aria-label', 'Recolher ou expandir o menu lateral');
      botao.addEventListener('click', () => aplicarMenuRecolhido(!menuRecolhido()));
      rodape.prepend(botao);
    }
    aplicarMenuRecolhido(menuRecolhido(), false);
    renderFavoritos();
  }

  // ---------- 3) Visoes salvas (chips) sobre os presets de leads ----------
  function chaveVisoes() { return `crmLeadFiltros:${uid()}`; }
  function visoes() {
    try {
      const v = JSON.parse(lerPref(chaveVisoes(), '[]'));
      return Array.isArray(v) ? v : [];
    } catch (_) { return []; }
  }
  function resumoVisao(visao) {
    const f = visao?.filtros || {};
    const partes = [];
    if (f.status) partes.push(f.status);
    if (f.codigo) partes.push(f.codigo === 'sem_codigo' ? 'sem código' : f.codigo);
    if (f.praca) partes.push(f.praca);
    if (f.meus) partes.push('só meus');
    if (f.retornosHoje) partes.push('retornos de hoje');
    if (f.busca) partes.push(`“${f.busca}”`);
    return partes.join(' · ') || 'todos os leads';
  }
  function renderVisoes() {
    const barra = document.getElementById('crm360Visoes');
    if (!barra) return;
    const lista = visoes();
    barra.innerHTML = `<span class="crm360-visoes-titulo"><i class="bi bi-bookmarks-fill" aria-hidden="true"></i> Visões salvas</span>`
      + (lista.length
        ? lista.map(v => `<span class="crm360-visao-chip">
            <button type="button" class="crm360-visao-aplicar" data-visao="${esc(v.id)}" title="Aplicar visão: ${esc(resumoVisao(v))}">${esc(v.nome)}</button>
            <button type="button" class="crm360-visao-excluir" data-excluir-visao="${esc(v.id)}" aria-label="Excluir visão ${esc(v.nome)}" title="Excluir visão"><i class="bi bi-x" aria-hidden="true"></i></button>
          </span>`).join('')
        : '<span class="small text-muted">Nenhuma ainda — ajuste os filtros e salve com um nome.</span>')
      + `<button type="button" class="btn btn-sm btn-outline-success" id="crm360SalvarVisao"><i class="bi bi-bookmark-plus"></i> Salvar visão atual</button>`;
    barra.querySelectorAll('[data-visao]').forEach(b =>
      b.addEventListener('click', () => aplicarVisao(b.dataset.visao)));
    barra.querySelectorAll('[data-excluir-visao]').forEach(b =>
      b.addEventListener('click', () => {
        if (window.excluirFiltroLeadSalvo) window.excluirFiltroLeadSalvo(b.dataset.excluirVisao);
        setTimeout(renderVisoes, 60);
      }));
    barra.querySelector('#crm360SalvarVisao')?.addEventListener('click', salvarVisaoAtual);
  }
  function salvarVisaoAtual() {
    if (!acessoAtivo()) return;
    // Reaproveita o salvar existente (nome + filtros) e completa a visao
    // com retornos de hoje + modo lista/pipeline.
    const antes = visoes().map(v => v.id);
    window.salvarFiltroLead?.();
    const lista = visoes();
    const nova = lista.find(v => !antes.includes(v.id)) || lista[lista.length - 1];
    if (nova) {
      nova.filtros = nova.filtros || {};
      nova.filtros.retornosHoje = !!document.getElementById('filtroRetornosHoje')?.checked;
      nova.filtros.modo = document.getElementById('viewListBtn')?.classList.contains('active') ? 'lista' : 'pipeline';
      salvarPref(chaveVisoes(), JSON.stringify(lista.slice(-30)));
    }
    renderVisoes();
  }
  function aplicarVisao(id) {
    const visao = visoes().find(v => v.id === id);
    if (!visao) return;
    window.aplicarFiltroLeadSalvo?.(id);
    const retornos = document.getElementById('filtroRetornosHoje');
    if (retornos) retornos.checked = !!visao.filtros?.retornosHoje;
    if (visao.filtros?.modo) window.setLeadView?.(visao.filtros.modo);
    window.renderLeads?.();
    window.renderPipeline?.();
  }
  function montarVisoes() {
    const secao = document.querySelector('#leadsTab .lead-filtros');
    if (!secao || document.getElementById('crm360Visoes')) return;
    const barra = document.createElement('div');
    barra.id = 'crm360Visoes';
    barra.className = 'crm360-visoes';
    barra.setAttribute('aria-label', 'Visões salvas de filtros de leads');
    secao.appendChild(barra);
    renderVisoes();
  }

  // ---------- 6) Faixa inicial por papel ----------
  let assinaturaHome = '';
  function renderHomePapel() {
    const dash = document.getElementById('dashboardTab');
    if (!dash) return;
    let faixa = document.getElementById('crm360HomePapel');
    if (!acessoAtivo()) { if (faixa) faixa.remove(); assinaturaHome = ''; return; }
    const papel = papelAtual();
    const recorte = RECORTE_PAPEL[papel] || RECORTE_PAPEL.vendedor;
    const resumo = resumoHome({
      leads: window.leadsData || [], clientes: window.clients || [], tarefas: window.tarefas || []
    });
    const nome = String(window.currentProfile?.nome
      || document.getElementById('userName')?.textContent || '').trim().split(/\s+/)[0];
    const assinatura = [papel, nome, resumo.leadsAbertos, resumo.retornos, resumo.novos,
      resumo.propostasAguardando, resumo.tarefasHoje].join('|');
    if (faixa && assinatura === assinaturaHome) return;
    assinaturaHome = assinatura;
    if (!faixa) {
      faixa = document.createElement('section');
      faixa.id = 'crm360HomePapel';
      faixa.className = 'crm360-home-papel';
      faixa.setAttribute('aria-label', 'Tela inicial do seu papel');
      dash.prepend(faixa);
    }
    const acoes = [
      `<button type="button" class="btn btn-sm btn-primary" data-home-acao="novo-lead"><i class="bi bi-person-plus"></i> Novo lead</button>`,
      `<button type="button" class="btn btn-sm btn-outline-primary" data-home-acao="funil"><i class="bi bi-funnel"></i> ${papel === 'vendedor' ? 'Minha fila no funil' : 'Funil da equipe'}</button>`,
      `<button type="button" class="btn btn-sm btn-outline-primary" data-home-acao="tarefas"><i class="bi bi-check2-square"></i> Tarefas</button>`
    ];
    if (papel === 'gerente') {
      acoes.push(`<button type="button" class="btn btn-sm btn-outline-primary" data-home-acao="equipe"><i class="bi bi-people"></i> Equipe</button>`);
    }
    faixa.innerHTML = `<div class="crm360-home-textos">
        <strong>${nome ? `Olá, ${esc(nome)} · ` : ''}${esc(recorte.titulo)}</strong>
        <span>${esc(recorte.texto)}</span>
        <span class="crm360-home-numeros">
          <span><i class="bi bi-funnel" aria-hidden="true"></i> ${resumo.leadsAbertos} lead(s) aberto(s)</span>
          <span><i class="bi bi-calendar-check" aria-hidden="true"></i> ${resumo.retornos} retorno(s) vencido(s)/de hoje</span>
          <span><i class="bi bi-stars" aria-hidden="true"></i> ${resumo.novos} novo(s) sem atendimento</span>
          <span><i class="bi bi-hourglass-split" aria-hidden="true"></i> ${resumo.propostasAguardando} proposta(s) aguardando</span>
          <span><i class="bi bi-check2-square" aria-hidden="true"></i> ${resumo.tarefasHoje} tarefa(s) vencida(s)/de hoje</span>
        </span></div>
      <div class="crm360-home-acoes">${acoes.join('')}</div>`;
    faixa.querySelectorAll('[data-home-acao]').forEach(botao => {
      botao.addEventListener('click', () => {
        const acao = botao.dataset.homeAcao;
        if (acao === 'novo-lead') window.abrirModalNovoLead?.();
        else if (acao === 'funil') { window.switchTab?.('leadsTab'); window.setLeadView?.('pipeline'); }
        else if (acao === 'tarefas') window.switchTab?.('tarefasTab');
        else if (acao === 'equipe') window.switchTab?.('equipeTab');
      });
    });
  }

  // ---------- Topo + Meu Perfil: controles de aparencia ----------
  function montarTopo() {
    const acoes = document.querySelector('.topbar .nav-actions');
    if (!acoes || document.getElementById('btnPaletaTopo')) return;
    const criar = (id, icone, titulo, aoClicar) => {
      const botao = document.createElement('button');
      botao.type = 'button';
      botao.id = id;
      botao.className = 'btn btn-outline-primary btn-sm';
      botao.title = titulo;
      botao.setAttribute('aria-label', titulo);
      botao.innerHTML = `<i class="bi ${icone}" aria-hidden="true"></i>`;
      botao.addEventListener('click', aoClicar);
      return botao;
    };
    const tema = document.getElementById('btnToggleTheme');
    const inserir = botao => { if (tema) tema.before(botao); else acoes.prepend(botao); };
    inserir(criar('btnContrasteTopo', 'bi-circle-half', 'Contraste reforçado (liga/desliga)',
      () => aplicarContraste(!contrasteAtivo())));
    inserir(criar('btnDensidadeTopo', 'bi-list-ul', 'Densidade compacta/confortável',
      () => aplicarDensidade360(densidadeAtual() === 'compacto' ? 'confortavel' : 'compacto')));
    inserir(criar('btnPaletaTopo', 'bi-command', 'Busca global e ações (Ctrl+K)', abrirPaleta));
  }
  function montarPerfil() {
    const perfil = document.getElementById('perfilTab');
    if (!perfil || document.getElementById('crm360Aparencia')) return;
    const card = document.createElement('div');
    card.id = 'crm360Aparencia';
    card.className = 'card card-custom mb-3';
    card.innerHTML = `<h6 class="fw-bold mb-2"><i class="bi bi-universal-access me-1"></i>Leitura e menu (preferências salvas neste navegador)</h6>
      <div class="crm360-pref-linha"><span>Densidade das listas</span>
        <span class="btn-group" role="group" aria-label="Densidade">
          <button type="button" class="btn btn-outline-secondary btn-sm" data-crm360-densidade="compacto" aria-pressed="false">Compacta</button>
          <button type="button" class="btn btn-outline-secondary btn-sm" data-crm360-densidade="confortavel" aria-pressed="false">Confortável</button>
        </span></div>
      <div class="crm360-pref-linha"><span>Fonte maior</span>
        <button type="button" class="btn btn-outline-secondary btn-sm" data-crm360-fonte aria-pressed="false">Fonte maior</button></div>
      <div class="crm360-pref-linha"><span>Contraste reforçado (claro e escuro)</span>
        <button type="button" class="btn btn-outline-secondary btn-sm" data-crm360-contraste aria-pressed="false">Contraste reforçado</button></div>
      <div class="crm360-pref-linha"><span>Menu lateral recolhido</span>
        <button type="button" class="btn btn-outline-secondary btn-sm" id="crm360PrefMenu">Recolher/expandir menu</button></div>
      <div class="crm360-pref-linha"><span>Atalhos de teclado</span>
        <button type="button" class="btn btn-outline-secondary btn-sm" id="crm360PrefAtalhos">Ver atalhos (?)</button></div>
      <p class="small text-muted mb-0">O status aparece sempre com ícone e texto, nunca só pela cor. Favoritos do menu: toque na estrela ao lado do item.</p>`;
    perfil.prepend(card);
    card.querySelectorAll('[data-crm360-densidade]').forEach(b =>
      b.addEventListener('click', () => aplicarDensidade360(b.dataset.crm360Densidade)));
    card.querySelector('[data-crm360-fonte]')?.addEventListener('click', () =>
      aplicarFonteMaior(!fonteMaiorAtiva()));
    card.querySelector('[data-crm360-contraste]')?.addEventListener('click', () =>
      aplicarContraste(!contrasteAtivo()));
    card.querySelector('#crm360PrefMenu')?.addEventListener('click', () =>
      aplicarMenuRecolhido(!menuRecolhido()));
    card.querySelector('#crm360PrefAtalhos')?.addEventListener('click', abrirAjudaAtalhos);
  }

  // ---------- Atalhos globais desta etapa ----------
  document.addEventListener('keydown', evento => {
    if ((evento.ctrlKey || evento.metaKey) && String(evento.key || '').toLowerCase() === 'k') {
      if (!acessoAtivo()) return;
      evento.preventDefault();
      abrirPaleta();
      return;
    }
    if (evento.ctrlKey || evento.metaKey || evento.altKey || digitando(evento)) return;
    if (!acessoAtivo()) return;
    if (document.querySelector('.modal.show')) return;
    if (evento.key === '?') {
      evento.preventDefault();
      abrirAjudaAtalhos();
    } else if (evento.key === 'Escape') {
      fecharPaleta();
      fecharAjudaAtalhos();
    }
  });

  function init() {
    montarMenu();
    montarVisoes();
    montarTopo();
    montarPerfil();
    aplicarDensidade360(densidadeAtual());
    aplicarContraste(contrasteAtivo());
    aplicarFonteMaior(fonteMaiorAtiva());
    renderHomePapel();
    // Papel/dados chegam depois do login: reavalia sem custo quando muda.
    setInterval(() => {
      renderHomePapel();
      renderFavoritos();
      if (document.getElementById('leadsTab')?.classList.contains('active')) renderVisoes();
    }, 4000);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();

  window.crm360Visual = {
    abrirPaleta, fecharPaleta, abrirAjudaAtalhos, fecharAjudaAtalhos,
    acoesPaleta, filtrarAcoes, statusIcone, statusSeloHtml, resumoHome,
    papelAtual, resumoVisao, aplicarDensidade360, aplicarContraste,
    aplicarFonteMaior, aplicarMenuRecolhido, alternarFavorito,
    renderHomePapel, renderVisoes, digitando
  };
})(window, document);
