/* Agenda estilo Trello dentro da aba Minhas Tarefas (agenda do CRM).
   Visões novas: Quadro (colunas por prazo/status, arrastar e soltar +
   botões de mover dia p/ celular) e Linha do tempo da semana.
   Calendário, Lista e Dashboard existentes ficam como estão.
   Dados: window.tarefas e follow-ups de window.leadsData, já filtrados
   por papel no carregamento (vendedor só vê o seu). Persistência direta
   no Firestore (coleções tarefas/leads), sem tocar em webhook nenhum. */
(function () {
  'use strict';
  if (window.__crmAgendaTrello) return;
  window.__crmAgendaTrello = true;

  var semanaOffset = 0; // 0 = semana atual (linha do tempo)

  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function iso(d) {
    var p = function (n) { return String(n).padStart(2, '0'); };
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
  }
  function hojeIso() { return iso(new Date()); }
  function addDias(isoStr, dias) {
    var p = String(isoStr).split('-').map(Number);
    var d = new Date(p[0], p[1] - 1, p[2]);
    d.setDate(d.getDate() + dias);
    return iso(d);
  }
  function fmtData(isoStr) {
    if (!isoStr) return '';
    var p = String(isoStr).split('-');
    return p.length === 3 ? p[2] + '/' + p[1] : isoStr;
  }
  function toast(msg, tipo) {
    if (typeof window.showToast === 'function') window.showToast(msg, tipo || 'success');
  }

  /* ---------- itens da agenda: tarefas + follow-ups de leads ---------- */
  function statusFinal(s) {
    return /convertido|perdido|inv[aá]lido|implantado|desistiu/i.test(String(s || ''));
  }
  function itens() {
    var lista = [];
    (window.tarefas || []).forEach(function (t) {
      // Cadência e cancelada entram também: a Lista mostra todas as
      // tarefas, então Quadro/Linha do tempo têm que somar igual.
      // Cancelada cai na coluna Concluídas com selo próprio.
      var cancelada = t.status === 'cancelada';
      lista.push({
        chave: 'tarefa:' + t.id, id: t.id, fonte: 'tarefa',
        titulo: t.titulo || 'Sem título', tipo: t.tipo || 'Tarefa',
        data: t.data || '', hora: t.hora || '',
        concluida: !!t.concluida || cancelada, cancelada: cancelada,
        cadencia: !!t.cadencia,
        urgencia: t.urgencia || 'Normal', leadNome: t.leadNome || '',
        descricao: t.descricao || ''
      });
    });
    (window.leadsData || []).forEach(function (l) {
      if (!l.followUpDate || statusFinal(l.status)) return;
      lista.push({
        chave: 'followup:' + l.id, id: l.id, fonte: 'followup',
        titulo: 'Follow-up — ' + (l.nome || 'Lead'), tipo: 'Follow-up',
        data: l.followUpDate, hora: '', concluida: false,
        urgencia: 'Normal', leadNome: l.nome || '', descricao: l.status || ''
      });
    });
    return lista.sort(function (a, b) {
      return (a.data + a.hora).localeCompare(b.data + b.hora);
    });
  }

  /* ---------- colunas do quadro ---------- */
  function colunas() {
    var h = hojeIso();
    return [
      { id: 'vencidas', titulo: '⚠ Vencidas', cor: '#e17055',
        entra: function (i) { return !i.concluida && i.data && i.data < h; },
        soltar: function () { return { data: addDias(h, -1), concluida: false }; } },
      { id: 'hoje', titulo: '📌 Hoje', cor: '#0984e3',
        entra: function (i) { return !i.concluida && i.data === h; },
        soltar: function () { return { data: h, concluida: false }; } },
      { id: 'amanha', titulo: 'Amanhã', cor: '#6c5ce7',
        entra: function (i) { return !i.concluida && i.data === addDias(h, 1); },
        soltar: function () { return { data: addDias(h, 1), concluida: false }; } },
      { id: 'semana', titulo: 'Próximos 7 dias', cor: '#00b894',
        entra: function (i) { return !i.concluida && i.data > addDias(h, 1) && i.data <= addDias(h, 7); },
        soltar: function () { return { data: addDias(h, 3), concluida: false }; } },
      { id: 'depois', titulo: 'Depois', cor: '#636e72',
        entra: function (i) { return !i.concluida && (!i.data || i.data > addDias(h, 7)); },
        soltar: function () { return { data: addDias(h, 14), concluida: false }; } },
      { id: 'concluidas', titulo: '✅ Concluídas', cor: '#00b894',
        entra: function (i) { return i.concluida; },
        soltar: function (i) { return { data: i.data || h, concluida: true }; } }
    ];
  }

  function cartao(i) {
    var urg = /alta/i.test(i.urgencia) ? 'border-left:4px solid #e17055;' : '';
    return '<div class="agenda-card" draggable="true" data-chave="' + esc(i.chave) + '" ' +
      'style="background:var(--bs-body-bg,#fff);border:1px solid var(--bs-border-color,#dee2e6);' + urg +
      'border-radius:10px;padding:8px 10px;margin-bottom:8px;cursor:grab;box-shadow:0 1px 3px rgba(0,0,0,.08)">' +
      '<div class="fw-bold small">' + esc(i.titulo) + '</div>' +
      '<div class="small text-muted">' + esc(i.tipo) +
      (i.data ? ' · 📅 ' + fmtData(i.data) : ' · sem data') +
      (i.hora ? ' · ' + esc(i.hora) : '') +
      (i.leadNome && i.fonte === 'tarefa' ? ' · 🔗 ' + esc(i.leadNome) : '') +
      (i.cadencia ? ' · ⚡ Cadência' : '') +
      (i.cancelada ? ' · 🚫 Cancelada' : '') + '</div>' +
      (i.descricao ? '<div class="small text-muted text-truncate">' + esc(i.descricao) + '</div>' : '') +
      '<div class="d-flex gap-1 mt-2">' +
      '<button class="btn btn-sm btn-outline-secondary py-0 px-2" data-acao="menos" title="Um dia antes">◀</button>' +
      '<button class="btn btn-sm btn-outline-secondary py-0 px-2" data-acao="mais" title="Um dia depois">▶</button>' +
      '<button class="btn btn-sm btn-outline-primary py-0 px-2" data-acao="abrir" title="Abrir"><i class="bi bi-pencil"></i></button>' +
      (i.fonte === 'tarefa'
        ? '<button class="btn btn-sm btn-outline-success py-0 px-2" data-acao="concluir" title="Concluir/reabrir"><i class="bi ' + (i.concluida ? 'bi-arrow-counterclockwise' : 'bi-check') + '"></i></button>'
        : '') +
      '</div></div>';
  }

  /* ---------- persistência ---------- */
  function aplicar(chave, mudanca) {
    var partes = chave.split(':');
    var fonte = partes[0], id = partes.slice(1).join(':');
    var db = window.db;
    if (!db) { toast('Sem conexão com o banco agora.', 'danger'); return Promise.resolve(); }
    var now = new Date().toISOString();
    if (fonte === 'tarefa') {
      var upd = { updatedAt: now };
      if (mudanca.data) upd.data = mudanca.data;
      if (typeof mudanca.concluida === 'boolean') {
        upd.concluida = mudanca.concluida;
        upd.status = mudanca.concluida ? 'concluida' : 'aberta';
        upd.completedAt = mudanca.concluida ? now : null;
      }
      return db.collection('tarefas').doc(id).update(upd).then(function () {
        var t = (window.tarefas || []).find(function (x) { return x.id === id; });
        if (t) Object.assign(t, upd);
        refrescar();
        toast('Agenda atualizada.');
      }).catch(function (e) { toast('Erro ao mover: ' + (e && e.message || e), 'danger'); });
    }
    // follow-up de lead: move a data do follow-up
    if (!mudanca.data) return Promise.resolve();
    return db.collection('leads').doc(id).update({ followUpDate: mudanca.data, updatedAt: now })
      .then(function () {
        var l = (window.leadsData || []).find(function (x) { return x.id === id; });
        if (l) l.followUpDate = mudanca.data;
        refrescar();
        toast('Follow-up reagendado para ' + fmtData(mudanca.data) + '.');
      }).catch(function (e) { toast('Erro ao reagendar: ' + (e && e.message || e), 'danger'); });
  }

  function refrescar() {
    try { if (typeof window.renderTarefasPaginadas === 'function') window.renderTarefasPaginadas(); } catch (e) {}
    try { if (typeof window.renderCalendarioTarefa === 'function') window.renderCalendarioTarefa(); } catch (e) {}
    renderQuadro();
    renderTimeline();
  }

  /* ---------- visão Quadro ---------- */
  function renderQuadro() {
    var el = document.getElementById('agendaQuadroContainer');
    if (!el) return;
    var todos = itens();
    el.innerHTML = colunas().map(function (col) {
      var daColuna = todos.filter(col.entra);
      return '<div class="agenda-coluna" data-coluna="' + col.id + '" ' +
        'style="flex:0 0 250px;max-width:85vw;background:var(--bs-tertiary-bg,#f1f3f5);border-radius:12px;padding:10px;min-height:180px">' +
        '<div class="fw-bold mb-2" style="color:' + col.cor + '">' + col.titulo +
        ' <span class="badge bg-secondary">' + daColuna.length + '</span></div>' +
        (daColuna.length ? daColuna.map(cartao).join('')
          : '<div class="small text-muted text-center py-3">Nada aqui.<br>Arraste um cartão pra cá.</div>') +
        '</div>';
    }).join('');
    ligarEventos(el);
  }

  /* ---------- visão Linha do tempo (semana) ---------- */
  function segundaDaSemana(offset) {
    var d = new Date();
    var dia = (d.getDay() + 6) % 7; // 0 = segunda
    d.setDate(d.getDate() - dia + offset * 7);
    return d;
  }
  function renderTimeline() {
    var el = document.getElementById('agendaTimelineContainer');
    if (!el) return;
    var seg = segundaDaSemana(semanaOffset);
    var nomes = ['Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb', 'Dom'];
    var todos = itens();
    var h = hojeIso();
    var titulo = document.getElementById('agendaTimelineTitulo');
    if (titulo) {
      titulo.textContent = 'Semana de ' + fmtData(iso(seg)) + ' a ' + fmtData(addDias(iso(seg), 6));
    }
    var vencidas = todos.filter(function (i) { return !i.concluida && i.data && i.data < iso(seg); });
    var html = '';
    if (semanaOffset === 0 && vencidas.length) {
      html += '<div class="alert alert-danger py-2 small">⚠ ' + vencidas.length +
        ' item(ns) vencido(s) de semanas anteriores — veja na coluna Vencidas do Quadro.</div>';
    }
    html += nomes.map(function (nome, idx) {
      var data = addDias(iso(seg), idx);
      var doDia = todos.filter(function (i) { return i.data === data; });
      return '<div class="d-flex gap-2 mb-2 align-items-stretch">' +
        '<div class="agenda-dia-rotulo text-center" style="flex:0 0 64px;border-radius:10px;padding:8px 2px;' +
        (data === h ? 'background:#0984e3;color:#fff;' : 'background:var(--bs-tertiary-bg,#f1f3f5);') + '">' +
        '<div class="fw-bold small">' + nome + '</div><div class="small">' + fmtData(data) + '</div>' +
        '<span class="badge ' + (data === h ? 'bg-light text-dark' : 'bg-secondary') + '">' + doDia.length + '</span></div>' +
        '<div class="agenda-coluna flex-grow-1" data-data="' + data + '" ' +
        'style="border:1px dashed var(--bs-border-color,#dee2e6);border-radius:10px;padding:8px;min-height:56px">' +
        (doDia.length ? doDia.map(cartao).join('')
          : '<span class="small text-muted">Livre</span>') +
        '</div></div>';
    }).join('');
    el.innerHTML = html;
    ligarEventos(el);
  }

  /* ---------- eventos: arrastar, soltar e botões ---------- */
  function ligarEventos(raiz) {
    raiz.querySelectorAll('.agenda-card').forEach(function (card) {
      card.addEventListener('dragstart', function (ev) {
        ev.dataTransfer.setData('text/plain', card.dataset.chave);
        ev.dataTransfer.effectAllowed = 'move';
      });
      card.querySelectorAll('button[data-acao]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var chave = card.dataset.chave;
          var item = itens().find(function (i) { return i.chave === chave; });
          if (!item) return;
          var acao = btn.dataset.acao;
          if (acao === 'menos' || acao === 'mais') {
            var base = item.data || hojeIso();
            aplicar(chave, { data: addDias(base, acao === 'mais' ? 1 : -1), concluida: false });
          } else if (acao === 'concluir') {
            if (typeof window.toggleConcluirTarefa === 'function') {
              Promise.resolve(window.toggleConcluirTarefa(item.id)).then(refrescar);
            }
          } else if (acao === 'abrir') {
            if (item.fonte === 'tarefa' && typeof window.editarTarefa === 'function') window.editarTarefa(item.id);
            if (item.fonte === 'followup' && typeof window.editarLead === 'function') window.editarLead(item.id);
          }
        });
      });
    });
    raiz.querySelectorAll('.agenda-coluna').forEach(function (col) {
      col.addEventListener('dragover', function (ev) {
        ev.preventDefault();
        col.style.outline = '2px dashed #0984e3';
      });
      col.addEventListener('dragleave', function () { col.style.outline = ''; });
      col.addEventListener('drop', function (ev) {
        ev.preventDefault();
        col.style.outline = '';
        var chave = ev.dataTransfer.getData('text/plain');
        if (!chave) return;
        var item = itens().find(function (i) { return i.chave === chave; });
        if (!item) return;
        if (col.dataset.data) { // linha do tempo: solta no dia
          aplicar(chave, { data: col.dataset.data, concluida: false });
        } else { // quadro: solta na coluna
          var destino = colunas().find(function (c) { return c.id === col.dataset.coluna; });
          if (destino) aplicar(chave, destino.soltar(item));
        }
      });
    });
  }

  /* ---------- montagem na tela de agenda existente ---------- */
  function montar() {
    var subTabs = document.getElementById('tarefaSubTabs');
    var container = document.getElementById('tarefaViewContainer');
    if (!subTabs || !container || document.getElementById('agendaQuadroView')) return false;

    if (!document.getElementById('agendaTrelloStyle')) {
      var style = document.createElement('style');
      style.id = 'agendaTrelloStyle';
      style.textContent =
        '.agenda-card{word-break:break-word}' +
        '.agenda-card .d-flex{flex-wrap:wrap}' +
        '@media (max-width:576px){' +
        '.agenda-coluna{flex-basis:82vw!important}' +
        '.agenda-dia-rotulo{flex-basis:52px!important}' +
        '#agendaTimelineTitulo{font-size:1rem}}';
      document.head.appendChild(style);
    }

    function botao(view, rotulo) {
      var li = document.createElement('li');
      li.className = 'nav-item';
      li.innerHTML = '<button class="nav-link" data-view="' + view + '">' + rotulo + '</button>';
      li.querySelector('button').addEventListener('click', function () { trocar(view); });
      return li;
    }
    // Quadro e Linha do tempo logo depois de Lista; Calendário/Dashboard seguem.
    var primeiro = subTabs.children[1] || null;
    subTabs.insertBefore(botao('timeline', '🗓 Linha do tempo'), primeiro);
    subTabs.insertBefore(botao('quadro', '📌 Quadro'), primeiro);

    var quadro = document.createElement('div');
    quadro.id = 'agendaQuadroView';
    quadro.className = 'tarefa-view';
    quadro.style.display = 'none';
    quadro.innerHTML =
      '<div class="small text-muted mb-2">Arraste o cartão pra outra coluna pra reagendar/concluir. ' +
      'No celular, use ◀ ▶ pra mover um dia.</div>' +
      '<div id="agendaQuadroContainer" class="d-flex gap-3 pb-2" style="overflow-x:auto;align-items:flex-start"></div>';
    container.appendChild(quadro);

    var timeline = document.createElement('div');
    timeline.id = 'agendaTimelineView';
    timeline.className = 'tarefa-view';
    timeline.style.display = 'none';
    timeline.innerHTML =
      '<div class="d-flex justify-content-between align-items-center mb-3">' +
      '<button class="btn btn-sm btn-outline-primary" id="agendaSemanaAnt"><i class="bi bi-chevron-left"></i></button>' +
      '<h5 id="agendaTimelineTitulo" class="m-0 fw-bold"></h5>' +
      '<span><button class="btn btn-sm btn-outline-secondary me-1" id="agendaSemanaHoje">Hoje</button>' +
      '<button class="btn btn-sm btn-outline-primary" id="agendaSemanaProx"><i class="bi bi-chevron-right"></i></button></span></div>' +
      '<div id="agendaTimelineContainer"></div>';
    container.appendChild(timeline);
    timeline.querySelector('#agendaSemanaAnt').addEventListener('click', function () { semanaOffset--; renderTimeline(); });
    timeline.querySelector('#agendaSemanaProx').addEventListener('click', function () { semanaOffset++; renderTimeline(); });
    timeline.querySelector('#agendaSemanaHoje').addEventListener('click', function () { semanaOffset = 0; renderTimeline(); });

    // Renomeia o título da aba pra Agenda (é a tela de agenda do CRM).
    var titulo = document.querySelector('#tarefasTab h5');
    if (titulo) titulo.innerHTML = '<i class="bi bi-calendar-week me-2"></i>Agenda';

    return true;
  }

  function trocar(view) {
    if (view !== 'quadro' && view !== 'timeline') {
      if (typeof window.__switchTarefaViewOriginal === 'function') {
        window.__switchTarefaViewOriginal(view);
      }
      return;
    }
    document.querySelectorAll('#tarefaSubTabs .nav-link').forEach(function (b) {
      b.classList.toggle('active', b.dataset.view === view);
    });
    document.querySelectorAll('.tarefa-view').forEach(function (el) { el.style.display = 'none'; });
    var alvo = document.getElementById(view === 'quadro' ? 'agendaQuadroView' : 'agendaTimelineView');
    if (alvo) alvo.style.display = 'block';
    if (view === 'quadro') renderQuadro(); else renderTimeline();
  }

  function iniciar() {
    if (!montar()) return;
    if (typeof window.switchTarefaView === 'function' && !window.__switchTarefaViewOriginal) {
      window.__switchTarefaViewOriginal = window.switchTarefaView;
      window.switchTarefaView = trocar;
    }
    if (typeof window._atualizarTelasTarefa === 'function' && !window.__atualizarTelasOriginal) {
      window.__atualizarTelasOriginal = window._atualizarTelasTarefa;
      window._atualizarTelasTarefa = function () {
        window.__atualizarTelasOriginal();
        renderQuadro();
        renderTimeline();
      };
    }
    renderQuadro();
    renderTimeline();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', iniciar);
  } else {
    iniciar();
  }
  // A tela pode montar depois do login; tenta de novo por alguns segundos.
  var tentativas = 0;
  var timer = setInterval(function () {
    tentativas++;
    if (document.getElementById('agendaQuadroView') || tentativas > 20) {
      clearInterval(timer);
      return;
    }
    iniciar();
  }, 500);

  window.crmAgendaTrello = { renderQuadro: renderQuadro, renderTimeline: renderTimeline, itens: itens };
})();
