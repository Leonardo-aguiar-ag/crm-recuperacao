/* CRM Recupera AI — Equipe (frontend)
   Gerente/admin: aba Equipe completa (usuários, convites, rodízio,
   painel por vendedor e fila de distribuição).
   Supervisor/gerente: select de atribuição injetado nos cards de lead.
   Contrato: POST /api/equipe (Bearer ID token) {action,...}. */
(function () {
  'use strict';

  var estado = {
    carregado: false,
    carregando: false,
    users: [],
    invites: [],
    config: { autoAssignEnabled: false, memberUids: [] },
    members: [],
    membersUid: null,
    authUnavailable: false,
    erro: '',
    aviso: '',
    linkConvite: '',
    buscaFila: '',
    uidAtual: null
  };

  function esc(v) {
    return String(v == null ? '' : v)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function perfil() { return window.currentProfile || null; }
  function papel() { return String((perfil() && perfil().role) || window.userRole || '').toLowerCase(); }
  function ehGerente() { return papel() === 'gerente' || papel() === 'admin'; }
  function ehSupervisor() { return papel() === 'supervisor'; }
  function toast(msg, tipo) { if (typeof window.showToast === 'function') window.showToast(msg, tipo || 'info', 6000); }

  /* O Firebase Auth pode ainda estar restaurando a sessão quando a aba
     abre (auth.currentUser null por instantes, perfil já na tela). Sem
     usuário, aguardamos a primeira emissão do Auth — com teto — em vez de
     falhar na hora; a API nunca é chamada sem ID token. */
  function usuarioAtual() {
    return window.currentUser || (window.auth && window.auth.currentUser) || null;
  }
  function aguardarUsuario(timeoutMs) {
    var atual = usuarioAtual();
    if (atual) return Promise.resolve(atual);
    return new Promise(function (resolve) {
      var feito = false;
      var concluir = function (u) {
        if (feito) return;
        feito = true;
        resolve(u || usuarioAtual());
      };
      var auth = window.auth;
      if (auth && typeof auth.onAuthStateChanged === 'function') {
        try {
          var cancelar = auth.onAuthStateChanged(function (u) {
            // Emissão null pode ser só a restauração ainda em curso:
            // continua aguardando (polling/teto) em vez de desistir.
            if (!u) return;
            if (typeof cancelar === 'function') { try { cancelar(); } catch (e) {} }
            concluir(u);
          });
        } catch (e) { /* cai no polling abaixo */ }
      }
      var tentativas = 0;
      var timer = setInterval(function () {
        tentativas += 1;
        if (usuarioAtual() || tentativas >= 40) {
          clearInterval(timer);
          concluir(usuarioAtual());
        }
      }, 250);
      setTimeout(function () { clearInterval(timer); concluir(usuarioAtual()); }, timeoutMs || 10000);
    });
  }

  function apiDireta(payload) {
    return aguardarUsuario().then(function (user) {
      if (!user) throw new Error('Sessão não autenticada.');
      var chamar = function (forcarToken) {
        var tokenPromise;
        try { tokenPromise = user.getIdToken(!!forcarToken); }
        catch (e) { tokenPromise = Promise.reject(e); }
        return tokenPromise.catch(function (e) {
          if (forcarToken) throw e;
          return user.getIdToken(true);
        }).then(function (token) {
          return fetch('/api/equipe', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
            body: JSON.stringify(payload)
          });
        }).then(function (r) {
          return r.json().catch(function () { return null; }).then(function (dados) {
            return { r: r, dados: dados };
          });
        });
      };
      return chamar(false).then(function (res) {
        // Token vencido/revogado: renova uma vez e repete.
        if (res.r.status === 401) return chamar(true);
        return res;
      }).then(function (res) {
        if (!res.r.ok || !res.dados || res.dados.ok === false) {
          var e = new Error((res.dados && (res.dados.message || res.dados.error)) || ('Erro ' + res.r.status + ' ao falar com o servidor da equipe.'));
          e.dados = res.dados; e.status = res.r.status; throw e;
        }
        return res.dados;
      });
    });
  }

  function api(payload) {
    if (typeof window.crmEquipeApi === 'function') {
      return window.crmEquipeApi(payload).catch(function (e) {
        // Sessão ainda inicializando do outro lado: espera o usuário
        // aparecer e tenta uma única vez de novo.
        if (!e || !/Sessão não autenticada/.test(e.message || '')) throw e;
        return aguardarUsuario().then(function (user) {
          if (!user) throw e;
          return window.crmEquipeApi(payload);
        });
      });
    }
    return apiDireta(payload);
  }

  var ROTULO_PAPEL = { gerente: 'Gerente', admin: 'Gerente', supervisor: 'Supervisor', vendedor: 'Vendedor' };
  var ROTULO_STATUS = { ativo: 'Ativo', pendente: 'Pendente', bloqueado: 'Bloqueado', recusado: 'Recusado', sem_acesso: 'Sem acesso' };
  function rotuloPapel(r) { return ROTULO_PAPEL[String(r || '').toLowerCase()] || (r || '—'); }
  function rotuloStatus(s) { return ROTULO_STATUS[String(s || '').toLowerCase()] || (s || '—'); }
  function classeStatus(s) {
    s = String(s || '').toLowerCase();
    if (s === 'ativo') return 'bg-success';
    if (s === 'pendente') return 'bg-warning text-dark';
    if (s === 'bloqueado' || s === 'recusado') return 'bg-danger';
    return 'bg-secondary';
  }
  function formatarData(v) {
    if (!v) return '—';
    var d = null;
    if (typeof v === 'number') d = new Date(v);
    else if (typeof v === 'string') d = new Date(v);
    else if (v && typeof v.seconds === 'number') d = new Date(v.seconds * 1000);
    else if (v && typeof v.toDate === 'function') { try { d = v.toDate(); } catch (e) { d = null; } }
    if (!d || isNaN(d.getTime())) return '—';
    return d.toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  }
  function nomeMembro(uid) {
    if (!uid) return 'Sem responsável';
    var m = estado.members.find(function (x) { return x.uid === uid; })
      || estado.users.find(function (x) { return x.uid === uid; });
    if (m) return m.nome || m.email || uid;
    var eu = window.currentUser;
    if (eu && eu.uid === uid) return (perfil() && perfil().nome) || eu.displayName || eu.email || 'Você';
    return uid;
  }
  function supervisores() {
    var base = estado.users.length ? estado.users : estado.members;
    return base.filter(function (u) {
      return String(u.role || '').toLowerCase() === 'supervisor'
        && (!u.status || String(u.status).toLowerCase() === 'ativo');
    });
  }
  function opcoesPapel(atual) {
    return ['vendedor', 'supervisor', 'gerente'].map(function (r) {
      return '<option value="' + r + '"' + (String(atual || '').toLowerCase() === r || (r === 'gerente' && String(atual || '').toLowerCase() === 'admin') ? ' selected' : '') + '>' + rotuloPapel(r) + '</option>';
    }).join('');
  }
  function opcoesSupervisor(atual, excluirUid) {
    var opts = '<option value="">Sem supervisor</option>';
    supervisores().forEach(function (s) {
      if (excluirUid && s.uid === excluirUid) return;
      opts += '<option value="' + esc(s.uid) + '"' + (atual === s.uid ? ' selected' : '') + '>' + esc(s.nome || s.email || s.uid) + '</option>';
    });
    return opts;
  }
  window.crmEquipeMembrosAtribuiveis = function () { return membrosAtribuiveis(); };
  function membrosAtribuiveis() {
    var base = estado.members.length ? estado.members : estado.users;
    return base.filter(function (u) {
      var r = String(u.role || '').toLowerCase();
      return (r === 'vendedor' || r === 'supervisor' || r === 'gerente' || r === 'admin')
        && (!u.status || String(u.status).toLowerCase() === 'ativo');
    });
  }

  /* ---------- painel por vendedor ---------- */
  var STATUS_NEGOCIACAO = ['Em Negociação', 'Proposta enviada', 'Em análise', 'Documentação pendente', 'Negociação'];
  var STATUS_CONVERTIDO = ['Convertido', 'Implantado', 'Vendido'];
  var STATUS_FINAL = ['Perfil Inválido', 'Perdido', 'Desistiu'];
  function painelPorVendedor() {
    var leads = Array.isArray(window.leadsData) ? window.leadsData : [];
    var clientes = Array.isArray(window.clients) ? window.clients : [];
    var linhas = membrosAtribuiveis()
      .filter(function (u) { var r = String(u.role || '').toLowerCase(); return r === 'vendedor' || r === 'supervisor'; })
      .map(function (u) { return { uid: u.uid, nome: u.nome || u.email || u.uid, papel: u.role }; });
    var semResp = { uid: '', nome: 'Sem responsável', papel: '' };
    if (leads.some(function (l) { return !l.responsavelId; })) linhas.push(semResp);
    linhas.forEach(function (linha) {
      var meusLeads = leads.filter(function (l) { return (l.responsavelId || '') === linha.uid; });
      var meusClientes = clientes.filter(function (c) { return (c.responsavelId || '') === linha.uid; });
      linha.leads = meusLeads.length;
      linha.atendimento = meusLeads.filter(function (l) {
        return STATUS_NEGOCIACAO.indexOf(l.status) < 0 && STATUS_CONVERTIDO.indexOf(l.status) < 0 && STATUS_FINAL.indexOf(l.status) < 0;
      }).length;
      linha.negociacao = meusLeads.filter(function (l) { return STATUS_NEGOCIACAO.indexOf(l.status) >= 0; }).length;
      linha.convertidos = meusLeads.filter(function (l) { return STATUS_CONVERTIDO.indexOf(l.status) >= 0; }).length;
      linha.clientes = meusClientes.length;
      linha.implantadas = meusClientes.filter(function (c) { return c.status === 'Implantado'; }).length;
      linha.conversao = linha.clientes ? Math.round(linha.implantadas / linha.clientes * 100) : 0;
    });
    return linhas;
  }

  /* ---------- fila de distribuição ---------- */
  function leadsFila() {
    var leads = Array.isArray(window.leadsData) ? window.leadsData : [];
    var busca = estado.buscaFila.trim().toLowerCase();
    var filtrados = busca ? leads.filter(function (l) {
      return [l.nome, l.telefone, l.email, l.cidade, l.uf, l.status]
        .some(function (v) { return String(v || '').toLowerCase().indexOf(busca) >= 0; });
    }) : leads.slice();
    filtrados.sort(function (a, b) {
      var sa = a.responsavelId ? 1 : 0, sb = b.responsavelId ? 1 : 0;
      if (sa !== sb) return sa - sb; // sem responsável primeiro
      return String(b.abertura || b.createdAt || '').localeCompare(String(a.abertura || a.createdAt || ''));
    });
    return filtrados.slice(0, 100);
  }

  /* ---------- seletor de responsavel (popover largo, sem corte) ----------
     Substitui o <select> nativo dentro do card/fila: o dropdown nativo
     era cortado pela coluna do pipeline. Popover fixo no body, nome
     completo + papel, abre p/ cima perto do fim da tela/coluna, fecha
     com clique fora/Esc, setas/Home/End/Enter no teclado. */
  var popAberto = null;
  function fecharPopoverResponsavel(devolverFoco) {
    if (!popAberto) return;
    var pop = popAberto;
    popAberto = null;
    document.removeEventListener('mousedown', pop.fora, true);
    document.removeEventListener('keydown', pop.tecla, true);
    window.removeEventListener('resize', pop.fechar);
    window.removeEventListener('scroll', pop.fechar, true);
    if (pop.el.parentNode) pop.el.parentNode.removeChild(pop.el);
    if (pop.btn) pop.btn.setAttribute('aria-expanded', 'false');
    if (devolverFoco && pop.btn && pop.btn.focus) pop.btn.focus();
  }
  function rotuloResponsavel(uid) {
    if (!uid) return { nome: 'Sem responsável', papel: '' };
    var m = membrosAtribuiveis().find(function (u) { return u.uid === uid; });
    if (m) return { nome: m.nome || m.email || uid, papel: rotuloPapel(m.role) };
    return { nome: nomeMembro(uid), papel: '' };
  }
  function htmlBotaoResponsavel(leadId, atual, aria) {
    var r = rotuloResponsavel(atual);
    return '<button type="button" class="equipe-assign-btn" data-equipe-assign-btn="' + esc(leadId)
      + '" data-responsavel-atual="' + esc(atual || '') + '" aria-haspopup="listbox" aria-expanded="false" aria-label="'
      + esc(aria || 'Responsável pelo lead') + '"><span class="equipe-assign-nome">' + esc(r.nome) + '</span>'
      + (r.papel ? '<span class="equipe-assign-papel">' + esc(r.papel) + '</span>' : '')
      + '<span aria-hidden="true">▾</span></button>';
  }
  function abrirPopoverResponsavel(btn, leadId) {
    if (popAberto && popAberto.btn === btn) { fecharPopoverResponsavel(true); return; }
    fecharPopoverResponsavel(false);
    var atual = btn.getAttribute('data-responsavel-atual') || '';
    var opcoes = [{ uid: '', nome: 'Sem responsável', papel: '' }].concat(
      membrosAtribuiveis().map(function (u) {
        return { uid: u.uid, nome: u.nome || u.email || u.uid, papel: rotuloPapel(u.role) };
      }));
    var el = document.createElement('div');
    el.className = 'equipe-assign-pop';
    el.setAttribute('role', 'listbox');
    el.setAttribute('aria-label', 'Atribuir responsável');
    el.innerHTML = '<div class="equipe-assign-pop-titulo">Atribuir para</div>' + opcoes.map(function (o) {
      return '<button type="button" class="equipe-assign-opcao" role="option" data-uid="' + esc(o.uid)
        + '" aria-selected="' + (o.uid === atual ? 'true' : 'false') + '"><span>' + esc(o.nome)
        + (o.uid === atual ? ' ✓' : '') + '</span>'
        + (o.papel ? '<span class="equipe-assign-papel">' + esc(o.papel) + '</span>' : '') + '</button>';
    }).join('');
    document.body.appendChild(el);
    // Posicionamento inteligente: largura legivel, preso as bordas da
    // janela, abre p/ cima quando nao cabe abaixo (fim da coluna).
    var rect = btn.getBoundingClientRect();
    var largura = Math.min(340, window.innerWidth - 16);
    var esquerda = Math.max(8, Math.min(rect.left, window.innerWidth - largura - 8));
    el.style.width = largura + 'px';
    el.style.left = esquerda + 'px';
    var altura = el.offsetHeight;
    var abaixo = window.innerHeight - rect.bottom - 8;
    el.style.top = (altura <= abaixo ? rect.bottom + 6 : Math.max(8, rect.top - altura - 6)) + 'px';
    btn.setAttribute('aria-expanded', 'true');
    var itens = Array.prototype.slice.call(el.querySelectorAll('.equipe-assign-opcao'));
    var ativo = Math.max(0, opcoes.findIndex(function (o) { return o.uid === atual; }));
    var marcar = function () {
      itens.forEach(function (b, i) { b.classList.toggle('ativa', i === ativo); });
      if (itens[ativo]) itens[ativo].focus();
    };
    var pop = { el: el, btn: btn };
    pop.fora = function (e) { if (!el.contains(e.target) && e.target !== btn && !btn.contains(e.target)) fecharPopoverResponsavel(false); };
    pop.fechar = function () { fecharPopoverResponsavel(false); };
    pop.tecla = function (e) {
      if (e.key === 'Escape') { e.preventDefault(); fecharPopoverResponsavel(true); }
      else if (e.key === 'ArrowDown') { e.preventDefault(); ativo = Math.min(itens.length - 1, ativo + 1); marcar(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); ativo = Math.max(0, ativo - 1); marcar(); }
      else if (e.key === 'Home') { e.preventDefault(); ativo = 0; marcar(); }
      else if (e.key === 'End') { e.preventDefault(); ativo = itens.length - 1; marcar(); }
      else if (e.key === 'Tab') { fecharPopoverResponsavel(false); }
    };
    popAberto = pop;
    document.addEventListener('mousedown', pop.fora, true);
    document.addEventListener('keydown', pop.tecla, true);
    window.addEventListener('resize', pop.fechar);
    window.addEventListener('scroll', pop.fechar, true);
    itens.forEach(function (b, i) {
      b.addEventListener('mouseenter', function () { ativo = i; itens.forEach(function (x, j) { x.classList.toggle('ativa', j === ativo); }); });
      b.addEventListener('click', function (e) {
        e.stopPropagation();
        var uid = b.getAttribute('data-uid') || '';
        fecharPopoverResponsavel(false);
        if (uid !== atual) assign('leads', leadId, uid || null).catch(function () {});
      });
    });
    marcar();
  }
  function ligarBotoesResponsavel(raiz) {
    (raiz || document).querySelectorAll('[data-equipe-assign-btn]').forEach(function (btn) {
      if (btn.getAttribute('data-ligado') === '1') return;
      btn.setAttribute('data-ligado', '1');
      btn.addEventListener('click', function (e) {
        e.stopPropagation(); e.preventDefault();
        abrirPopoverResponsavel(btn, btn.getAttribute('data-equipe-assign-btn'));
      });
      btn.addEventListener('mousedown', function (e) { e.stopPropagation(); });
      btn.addEventListener('dragstart', function (e) { e.preventDefault(); e.stopPropagation(); });
    });
  }

  function opcoesResponsavel(atual) {
    var opts = '<option value="">Sem responsável</option>';
    membrosAtribuiveis().forEach(function (u) {
      opts += '<option value="' + esc(u.uid) + '"' + (atual === u.uid ? ' selected' : '') + '>'
        + esc(u.nome || u.email || u.uid) + ' (' + esc(rotuloPapel(u.role)) + ')</option>';
    });
    return opts;
  }
  function htmlFila() {
    var lista = leadsFila();
    if (!lista.length) return '<p class="text-muted small mb-0">Nenhum lead encontrado.</p>';
    return '<div class="equipe-fila">' + lista.map(function (l) {
      return '<div class="equipe-fila-item">'
        + '<div class="equipe-fila-info"><strong>' + esc(l.nome || 'Sem nome') + '</strong>'
        + '<span class="badge bg-light text-dark border ms-1">' + esc(l.status || 'Novo') + '</span>'
        + '<div class="small text-muted">' + esc([l.cidade, l.uf].filter(Boolean).join('/') || 'Cidade não informada')
        + (l.telefone ? ' · ' + esc(l.telefone) : '') + '</div>'
        + '<div class="small">Responsável atual: <strong>' + esc(nomeMembro(l.responsavelId)) + '</strong></div></div>'
        + '<div class="equipe-fila-acao"><span class="small text-muted">Atribuir para</span>'
        + htmlBotaoResponsavel(l.id, l.responsavelId || '', 'Atribuir lead ' + (l.nome || '')) + '</div>'
        + '</div>';
    }).join('') + '</div>'
      + '<p class="small text-muted mt-2 mb-0">Mostrando até 100 leads (sem responsável primeiro). Use a busca para encontrar outros.</p>';
  }

  /* ---------- render principal (gerente) ---------- */
  function htmlUsuarios() {
    if (!estado.users.length) return '<p class="text-muted small mb-0">Nenhum usuário encontrado ainda. Convide alguém ou aguarde uma solicitação de acesso.</p>';
    var eu = window.currentUser && window.currentUser.uid;
    var linhas = estado.users.map(function (u) {
      var status = String(u.status || (u.authOnly ? 'sem_acesso' : '')).toLowerCase();
      var souEu = eu && u.uid === eu;
      var acoes = '';
      if (status === 'pendente' || status === 'recusado' || status === 'sem_acesso') {
        acoes += '<button type="button" class="btn btn-success btn-sm" data-equipe-acao="approve" data-uid="' + esc(u.uid) + '">Aprovar</button>';
      }
      if (status === 'pendente') {
        acoes += '<button type="button" class="btn btn-outline-danger btn-sm" data-equipe-acao="reject" data-uid="' + esc(u.uid) + '">Recusar</button>';
      }
      if (status === 'ativo' && !souEu) {
        acoes += '<button type="button" class="btn btn-outline-primary btn-sm" data-equipe-acao="set-role" data-uid="' + esc(u.uid) + '">Salvar papel</button>'
          + '<button type="button" class="btn btn-outline-danger btn-sm" data-equipe-acao="block" data-uid="' + esc(u.uid) + '">Revogar acesso</button>';
      }
      if (status === 'bloqueado' && !souEu) {
        acoes += '<button type="button" class="btn btn-outline-success btn-sm" data-equipe-acao="unblock" data-uid="' + esc(u.uid) + '">Reativar acesso</button>';
      }
      return '<tr data-equipe-user="' + esc(u.uid) + '">'
        + '<td><strong>' + esc(u.nome || 'Sem nome') + '</strong>' + (souEu ? ' <span class="badge bg-primary">você</span>' : '')
        + (u.authOnly ? ' <span class="badge bg-secondary" title="Conta criada no login, ainda sem perfil no CRM">só login</span>' : '')
        + (u.disabled ? ' <span class="badge bg-dark">login desativado</span>' : '')
        + '<div class="small text-muted">' + esc(u.email || '') + '</div></td>'
        + '<td><select class="form-select form-select-sm equipe-papel" aria-label="Papel de ' + esc(u.nome || u.email || '') + '"' + (souEu ? ' disabled' : '') + '>' + opcoesPapel(u.role || 'vendedor') + '</select></td>'
        + '<td><select class="form-select form-select-sm equipe-supervisor" aria-label="Supervisor de ' + esc(u.nome || u.email || '') + '"' + (souEu ? ' disabled' : '') + '>' + opcoesSupervisor(u.supervisorId || '', u.uid) + '</select></td>'
        + '<td><span class="badge ' + classeStatus(status) + '">' + esc(rotuloStatus(status)) + '</span></td>'
        + '<td class="small">' + esc(formatarData(u.lastAccessAt)) + '</td>'
        + '<td><div class="equipe-acoes">' + acoes + '</div></td>'
        + '</tr>';
    }).join('');
    return '<div class="table-responsive"><table class="table table-sm align-middle equipe-tabela">'
      + '<thead><tr><th>Usuário</th><th>Papel</th><th>Supervisor</th><th>Status</th><th>Último acesso</th><th>Ações</th></tr></thead>'
      + '<tbody>' + linhas + '</tbody></table></div>';
  }
  function htmlConvites() {
    var pendentes = estado.invites.filter(function (i) { return !i.usedAt && !i.revokedAt; });
    if (!pendentes.length) return '<p class="text-muted small mb-0">Nenhum convite pendente.</p>';
    return '<ul class="list-group list-group-flush">' + pendentes.map(function (i) {
      return '<li class="list-group-item d-flex justify-content-between align-items-center gap-2 flex-wrap px-0">'
        + '<span><strong>' + esc(i.email || 'Convite por link (qualquer e-mail)') + '</strong>'
        + ' <span class="badge bg-light text-dark border">' + esc(rotuloPapel(i.role)) + '</span>'
        + (i.supervisorId ? ' <span class="small text-muted">supervisor: ' + esc(nomeMembro(i.supervisorId)) + '</span>' : '')
        + '<div class="small text-muted">' + (i.expiresAt ? 'Expira em ' + esc(formatarData(i.expiresAt)) : 'Sem validade (não expira)') + '</div></span>'
        + '<button type="button" class="btn btn-outline-danger btn-sm" data-equipe-acao="invite-revoke" data-invite="' + esc(i.id) + '">Revogar convite</button>'
        + '</li>';
    }).join('') + '</ul>';
  }
  function htmlRodizio() {
    var membros = membrosAtribuiveis().filter(function (u) {
      var r = String(u.role || '').toLowerCase();
      return r === 'vendedor' || r === 'supervisor';
    });
    var marcados = estado.config.memberUids || [];
    var checks = membros.length ? membros.map(function (u) {
      return '<label class="equipe-check"><input type="checkbox" class="form-check-input" data-equipe-rodizio="' + esc(u.uid) + '"'
        + (marcados.indexOf(u.uid) >= 0 ? ' checked' : '') + '> ' + esc(u.nome || u.email || u.uid)
        + ' <span class="text-muted small">(' + esc(rotuloPapel(u.role)) + ')</span></label>';
    }).join('') : '<p class="text-muted small mb-0">Nenhum vendedor ou supervisor ativo para o rodízio.</p>';
    return '<div class="form-check form-switch mb-2">'
      + '<input class="form-check-input" type="checkbox" id="equipeAutoAssign"' + (estado.config.autoAssignEnabled ? ' checked' : '') + '>'
      + '<label class="form-check-label" for="equipeAutoAssign">Distribuir leads novos automaticamente (rodízio)</label></div>'
      + '<div class="equipe-checks">' + checks + '</div>'
      + '<button type="button" class="btn btn-primary btn-sm mt-2" data-equipe-acao="config-set">Salvar rodízio</button>';
  }
  function htmlPainel() {
    var linhas = painelPorVendedor();
    if (!linhas.length) return '<p class="text-muted small mb-0">Sem vendedores ativos ainda.</p>';
    return '<div class="table-responsive"><table class="table table-sm align-middle equipe-tabela">'
      + '<thead><tr><th>Vendedor</th><th>Leads</th><th>Em atendimento</th><th>Em negociação</th><th>Convertidos</th><th>Clientes</th><th>Vendas implantadas</th><th>Conversão</th></tr></thead><tbody>'
      + linhas.map(function (l) {
        return '<tr><td><strong>' + esc(l.nome) + '</strong>' + (l.papel ? ' <span class="small text-muted">(' + esc(rotuloPapel(l.papel)) + ')</span>' : '') + '</td>'
          + '<td>' + l.leads + '</td><td>' + l.atendimento + '</td><td>' + l.negociacao + '</td><td>' + l.convertidos + '</td>'
          + '<td>' + l.clientes + '</td><td>' + l.implantadas + '</td><td>' + l.conversao + '%</td></tr>';
      }).join('')
      + '</tbody></table></div>';
  }

  function htmlCarregando(texto) {
    return '<div class="d-flex align-items-center gap-2 text-muted small" role="status" aria-live="polite">'
      + '<span class="spinner-border spinner-border-sm" aria-hidden="true"></span><span>' + esc(texto) + '</span></div>';
  }

  function pintar() {
    var cont = document.getElementById('equipeContainer');
    if (!cont) return;
    if (!ehGerente()) {
      cont.innerHTML = '<div class="alert alert-warning">A aba Equipe é só do gerente.</div>';
      return;
    }
    var semDados = !estado.carregado;
    var carregandoInicial = semDados && !estado.erro;
    var placeholder = carregandoInicial
      ? htmlCarregando('Carregando equipe…')
      : '<p class="text-muted small mb-0">Dados ainda não carregados. Clique em Atualizar para tentar novamente.</p>';
    var ativos = semDados ? '—' : estado.users.filter(function (u) { return String(u.status || '').toLowerCase() === 'ativo'; }).length;
    var pendentes = semDados ? '—' : estado.users.filter(function (u) { return String(u.status || '').toLowerCase() === 'pendente'; }).length;
    var bloqueados = semDados ? '—' : estado.users.filter(function (u) { return String(u.status || '').toLowerCase() === 'bloqueado'; }).length;
    cont.innerHTML =
      '<div class="d-flex justify-content-between align-items-center flex-wrap gap-2 mb-3">'
      + '<h5 class="fw-bold m-0"><i class="bi bi-people me-2"></i>Equipe</h5>'
      + '<button type="button" class="btn btn-outline-primary btn-sm" data-equipe-acao="refresh"' + (estado.carregando ? ' disabled aria-disabled="true"' : '') + '><i class="bi bi-arrow-clockwise me-1"></i>' + (estado.carregando ? 'Atualizando…' : 'Atualizar') + '</button></div>'
      + (carregandoInicial ? '<div class="alert alert-light border">' + htmlCarregando('Carregando usuários, convites e distribuição…') + '</div>' : '')
      + (estado.carregando && estado.carregado ? '<div class="alert alert-light border">' + htmlCarregando('Atualizando equipe…') + '</div>' : '')
      + (estado.erro ? '<div class="alert alert-danger">' + esc(estado.erro) + '</div>' : '')
      + (estado.aviso ? '<div class="alert alert-success">' + esc(estado.aviso) + '</div>' : '')
      + (estado.authUnavailable ? '<div class="alert alert-warning">Não foi possível listar as contas de login agora; mostrando só quem já tem perfil no CRM.</div>' : '')
      + '<div class="equipe-resumo">'
      + '<div class="equipe-card-resumo"><span>Ativos</span><strong>' + ativos + '</strong></div>'
      + '<div class="equipe-card-resumo"><span>Pendentes</span><strong>' + pendentes + '</strong></div>'
      + '<div class="equipe-card-resumo"><span>Bloqueados</span><strong>' + bloqueados + '</strong></div>'
      + '</div>'
      + '<div class="card card-custom mb-3"><h6 class="fw-bold">Usuários</h6>'
      + (semDados ? placeholder : htmlUsuarios())
      + '</div>'
      + '<div class="row g-3">'
      + '<div class="col-lg-6"><div class="card card-custom h-100"><h6 class="fw-bold">Convidar para a equipe</h6>'
      + '<div class="row g-2">'
      + '<div class="col-12"><label class="form-label small" for="equipeConviteEmail">E-mail (opcional)</label>'
      + '<input type="email" class="form-control" id="equipeConviteEmail" placeholder="vendedor@exemplo.com"></div>'
      + '<div class="col-md-4"><label class="form-label small" for="equipeConvitePapel">Papel</label>'
      + '<select class="form-select" id="equipeConvitePapel">' + opcoesPapel('vendedor') + '</select></div>'
      + '<div class="col-md-4"><label class="form-label small" for="equipeConviteSupervisor">Supervisor</label>'
      + '<select class="form-select" id="equipeConviteSupervisor">' + opcoesSupervisor('') + '</select></div>'
      + '<div class="col-md-4"><label class="form-label small" for="equipeConviteValidade">Validade</label>'
      + '<select class="form-select" id="equipeConviteValidade">'
      + '<option value="" selected>Sem validade (indefinida)</option>'
      + '<option value="7">7 dias</option><option value="15">15 dias</option><option value="30">30 dias</option>'
      + '</select></div>'
      + '</div>'
      + '<button type="button" class="btn btn-primary btn-sm mt-3" data-equipe-acao="invite-create"' + (semDados ? ' disabled aria-disabled="true"' : '') + '>Criar convite</button>'
      + (estado.linkConvite
        ? '<div class="input-group mt-3"><input type="text" class="form-control" id="equipeLinkConvite" readonly value="' + esc(estado.linkConvite) + '">'
          + '<button type="button" class="btn btn-outline-primary" data-equipe-acao="copy-link">Copiar link</button></div>'
          + '<p class="small text-muted mt-1 mb-0">Envie este link para a pessoa entrar ou criar a conta. Ele vale uma vez.</p>'
        : '')
      + '<h6 class="fw-bold mt-4">Convites pendentes</h6>' + (semDados ? placeholder : htmlConvites())
      + '</div></div>'
      + '<div class="col-lg-6"><div class="card card-custom h-100"><h6 class="fw-bold">Distribuição automática</h6>'
      + (semDados ? placeholder : htmlRodizio()) + '</div></div>'
      + '</div>'
      + '<div class="card card-custom mt-3"><h6 class="fw-bold">Painel por vendedor</h6>' + (semDados ? placeholder : htmlPainel()) + '</div>'
      + '<div class="card card-custom mt-3"><h6 class="fw-bold">Fila de distribuição de leads</h6>'
      + '<input type="search" class="form-control mb-3" id="equipeBuscaFila" placeholder="Buscar lead por nome, telefone, e-mail ou cidade…" value="' + esc(estado.buscaFila) + '"' + (semDados ? ' disabled' : '') + '>'
      + '<div id="equipeFilaLista">' + (semDados ? placeholder : htmlFila()) + '</div></div>';
    ligarEventos(cont);
  }

  function carregar() {
    if (!ehGerente()) return Promise.resolve();
    if (estado.carregando) { pintar(); return Promise.resolve(); }
    estado.carregando = true;
    pintar();
    return api({ action: 'list' }).then(function (dados) {
      estado.users = Array.isArray(dados.users) ? dados.users : [];
      estado.invites = Array.isArray(dados.invites) ? dados.invites : [];
      estado.config = dados.config || { autoAssignEnabled: false, memberUids: [] };
      estado.authUnavailable = !!dados.authUnavailable;
      estado.erro = '';
      estado.carregado = true;
      if (!estado.members.length) {
        estado.members = estado.users.filter(function (u) { return String(u.status || '').toLowerCase() === 'ativo'; });
        estado.membersUid = window.currentUser && window.currentUser.uid;
      }
    }).catch(function (e) {
      estado.erro = 'Não foi possível carregar a equipe: ' + (e.message || e);
    }).then(function () {
      estado.carregando = false;
      pintar();
      injetarSelectsCards();
    });
  }

  function render(forcar) {
    if (!document.getElementById('equipeContainer')) return;
    if (!ehGerente()) { pintar(); return; }
    if (estado.erro && /Sessão não autenticada/.test(estado.erro) && usuarioAtual()) estado.erro = '';
    if (forcar || !estado.carregado || estado.erro) carregar();
    else pintar();
  }

  /* ---------- ações ---------- */
  function linhaUsuario(uid) {
    return document.querySelector('[data-equipe-user="' + uid + '"]');
  }
  function papelSupervisorDaLinha(uid) {
    var tr = linhaUsuario(uid);
    var u = estado.users.find(function (x) { return x.uid === uid; }) || {};
    return {
      role: tr ? tr.querySelector('.equipe-papel').value : (u.role || 'vendedor'),
      supervisorId: tr ? (tr.querySelector('.equipe-supervisor').value || null) : (u.supervisorId || null),
      nome: u.nome || '',
      email: u.email || ''
    };
  }
  function executar(payload, sucesso) {
    estado.aviso = ''; estado.erro = '';
    return api(payload).then(function (dados) {
      if (sucesso) { estado.aviso = sucesso; toast(sucesso, 'success'); }
      return carregar().then(function () { return dados; });
    }).catch(function (e) {
      estado.erro = e.message || String(e);
      toast(estado.erro, 'danger');
      pintar();
      throw e;
    });
  }

  function travarSelectsAtribuicao(id, travar) {
    document.querySelectorAll('[data-equipe-assign="' + id + '"], [data-equipe-assign-btn="' + id + '"], .lead-card[data-lead-id="' + id + '"] .equipe-assign-select')
      .forEach(function (sel) {
        if (travar) { sel.setAttribute('data-atribuindo', '1'); sel.disabled = true; }
        else { sel.removeAttribute('data-atribuindo'); sel.disabled = false; }
      });
  }
  function assign(collection, id, responsavelId) {
    travarSelectsAtribuicao(id, true);
    return api({ action: 'assign', collection: collection, id: id, responsavelId: responsavelId || null })
      .then(function (resp) {
        var atribuicao = (resp && resp.assignment) || {};
        var membro = membrosAtribuiveis().find(function (u) { return u.uid === responsavelId; });
        var lista = collection === 'clients' ? window.clients : window.leadsData;
        var item = Array.isArray(lista) ? lista.find(function (x) { return x.id === id; }) : null;
        if (item) {
          item.responsavelId = atribuicao.responsavelId || responsavelId || null;
          item.vendedorId = atribuicao.vendedorId || responsavelId || null;
          item.organizationId = atribuicao.organizationId || item.organizationId || null;
          item.supervisorId = atribuicao.supervisorId || (membro ? (membro.supervisorId || null) : null);
        }
        travarSelectsAtribuicao(id, false);
        toast(responsavelId ? ('Lead transferido para ' + nomeMembro(responsavelId) + '. Já aparece para ele.') : 'Responsável removido.', 'success');
        if (typeof window.renderLeads === 'function') window.renderLeads();
        if (typeof window.renderPipeline === 'function') window.renderPipeline();
        var pane = document.getElementById('equipeTab');
        if (pane && pane.classList.contains('active')) pintar();
        injetarSelectsCards();
      })
      .catch(function (e) {
        travarSelectsAtribuicao(id, false);
        toast('Não foi possível transferir: ' + (e.message || e), 'danger');
        var pane = document.getElementById('equipeTab');
        if (pane && pane.classList.contains('active')) pintar();
        injetarSelectsCards(true);
        throw e;
      });
  }

  // Confirmacao em dois cliques no proprio botao: window.confirm pode
  // ser bloqueado/dispensado sem retorno e o clique parece morto.
  function confirmarDoisCliques(btn, rotuloConfirmar, acao) {
    if (btn.getAttribute('data-confirmando') === '1') {
      btn.removeAttribute('data-confirmando');
      btn.disabled = true;
      btn.textContent = 'Processando…';
      acao();
      return;
    }
    var original = btn.textContent;
    btn.setAttribute('data-confirmando', '1');
    btn.textContent = rotuloConfirmar;
    btn.classList.add('btn-danger');
    btn.classList.remove('btn-outline-danger');
    setTimeout(function () {
      if (btn.getAttribute('data-confirmando') === '1') {
        btn.removeAttribute('data-confirmando');
        btn.textContent = original;
        btn.classList.remove('btn-danger');
        btn.classList.add('btn-outline-danger');
      }
    }, 6000);
  }
  function ligarEventos(cont) {
    cont.querySelectorAll('[data-equipe-acao]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var acao = btn.getAttribute('data-equipe-acao');
        var uid = btn.getAttribute('data-uid');
        if (acao === 'refresh') { carregar(); }
        else if (acao === 'approve' && uid) {
          var ps = papelSupervisorDaLinha(uid);
          executar({ action: 'approve', uid: uid, role: ps.role, supervisorId: ps.supervisorId, nome: ps.nome, email: ps.email }, 'Acesso aprovado.');
        } else if (acao === 'reject' && uid) {
          confirmarDoisCliques(btn, 'Confirmar recusa?', function () {
            executar({ action: 'reject', uid: uid }, 'Solicitação recusada.').catch(function () {});
          });
        } else if (acao === 'block' && uid) {
          confirmarDoisCliques(btn, 'Confirmar revogação? Leads ficam salvos', function () {
            executar({ action: 'block', uid: uid, blocked: true }, 'Acesso revogado.').catch(function () {});
          });
        } else if (acao === 'unblock' && uid) {
          executar({ action: 'block', uid: uid, blocked: false }, 'Acesso reativado.');
        } else if (acao === 'set-role' && uid) {
          var ps2 = papelSupervisorDaLinha(uid);
          executar({ action: 'set-role', uid: uid, role: ps2.role, supervisorId: ps2.supervisorId }, 'Papel atualizado.');
        } else if (acao === 'invite-create') {
          var email = (document.getElementById('equipeConviteEmail') || {}).value || '';
          var role = (document.getElementById('equipeConvitePapel') || {}).value || 'vendedor';
          var supervisorId = (document.getElementById('equipeConviteSupervisor') || {}).value || null;
          var validadeValor = (document.getElementById('equipeConviteValidade') || {}).value;
          var expiresDays = validadeValor === '' || validadeValor == null ? null : parseInt(validadeValor, 10);
          estado.aviso = ''; estado.erro = '';
          api({ action: 'invite-create', email: email.trim() || null, role: role, supervisorId: supervisorId || null, expiresDays: expiresDays })
            .then(function (dados) {
              var link = dados.linkPath || '';
              estado.linkConvite = /^https?:\/\//.test(link) ? link : (window.location.origin + link);
              estado.aviso = 'Convite criado. Copie o link e envie para a pessoa.';
              return carregar();
            })
            .catch(function (e) { estado.erro = e.message || String(e); pintar(); });
        } else if (acao === 'copy-link') {
          var input = document.getElementById('equipeLinkConvite');
          if (input) {
            input.select();
            var feito = function () { toast('Link do convite copiado.', 'success'); };
            if (navigator.clipboard && navigator.clipboard.writeText) {
              navigator.clipboard.writeText(input.value).then(feito).catch(function () {
                try { document.execCommand('copy'); feito(); } catch (e) { /* mantém selecionado */ }
              });
            } else {
              try { document.execCommand('copy'); feito(); } catch (e) { /* mantém selecionado */ }
            }
          }
        } else if (acao === 'invite-revoke') {
          var inviteId = btn.getAttribute('data-invite');
          if (!inviteId) { toast('Convite sem identificação. Clique em Atualizar e tente de novo.', 'danger'); return; }
          confirmarDoisCliques(btn, 'Confirmar revogação do convite?', function () {
            executar({ action: 'invite-revoke', inviteId: inviteId }, 'Convite revogado. O link não funciona mais.')
              .catch(function () {});
          });
        } else if (acao === 'config-set') {
          var auto = !!(document.getElementById('equipeAutoAssign') || {}).checked;
          var memberUids = Array.prototype.slice.call(cont.querySelectorAll('[data-equipe-rodizio]:checked'))
            .map(function (c) { return c.getAttribute('data-equipe-rodizio'); });
          executar({ action: 'config-set', autoAssignEnabled: auto, memberUids: memberUids }, 'Distribuição automática salva.');
        }
      });
    });
    var busca = cont.querySelector('#equipeBuscaFila');
    if (busca) {
      busca.addEventListener('input', function () {
        estado.buscaFila = busca.value;
        var lista = document.getElementById('equipeFilaLista');
        if (lista) { lista.innerHTML = htmlFila(); ligarSelectsFila(cont); }
      });
    }
    ligarSelectsFila(cont);
  }
  function ligarSelectsFila(cont) { ligarBotoesResponsavel(cont); }

  /* ---------- membros + select nos cards (gerente/supervisor) ---------- */
  var membrosEmVoo = null;
  function carregarMembros() {
    if (!ehGerente() && !ehSupervisor()) return Promise.resolve([]);
    var uid = window.currentUser && window.currentUser.uid;
    if (estado.membersUid === uid) return Promise.resolve(estado.members);
    if (membrosEmVoo) return membrosEmVoo;
    membrosEmVoo = api({ action: 'members' }).then(function (dados) {
      estado.members = Array.isArray(dados.members) ? dados.members : [];
      estado.membersUid = uid;
      membrosEmVoo = null;
      injetarSelectsCards();
      if (typeof window.renderLeads === 'function') window.renderLeads();
      if (typeof window.renderPipeline === 'function') window.renderPipeline();
      return estado.members;
    }).catch(function (e) {
      membrosEmVoo = null;
      estado.membersUid = uid; // nao repete em loop; init/troca de conta recarrega
      toast('Não consegui carregar a equipe para atribuir responsáveis: ' + (e.message || e), 'danger');
      return estado.members;
    });
    return membrosEmVoo;
  }

  function injetarSelectsCards(forcar) {
    if (!ehGerente() && !ehSupervisor()) return;
    if (estado.membersUid !== (window.currentUser && window.currentUser.uid)) { carregarMembros(); return; }
    var leads = Array.isArray(window.leadsData) ? window.leadsData : [];
    var alvos = [];
    document.querySelectorAll('.lead-card[data-lead-id]').forEach(function (card) { alvos.push(card); });
    document.querySelectorAll('#leadsBody tr[data-lead-id] .lead-assign-cell').forEach(function (cel) {
      cel.setAttribute('data-lead-id', cel.closest('tr').getAttribute('data-lead-id'));
      alvos.push(cel);
    });
    alvos.forEach(function (card) {
      var leadId = card.getAttribute('data-lead-id');
      var lead = leads.find(function (l) { return l.id === leadId; });
      var atual = lead ? (lead.responsavelId || '') : '';
      var existente = card.querySelector('.equipe-assign-wrap');
      if (existente && !forcar) {
        var btnAtual = existente.querySelector('[data-equipe-assign-btn]');
        if (btnAtual && btnAtual.getAttribute('data-responsavel-atual') === atual) return;
        existente.remove();
      } else if (existente) existente.remove();
      var wrap = document.createElement('div');
      wrap.className = 'equipe-assign-wrap';
      if (!card.classList.contains('lead-assign-cell')) {
        var rotulo = document.createElement('span');
        rotulo.className = 'equipe-assign-rotulo';
        rotulo.textContent = 'Responsável';
        wrap.appendChild(rotulo);
      }
      wrap.innerHTML += htmlBotaoResponsavel(leadId, atual);
      card.appendChild(wrap);
      ligarBotoesResponsavel(wrap);
    });
  }

  var observador = null;
  var timerInjecao = null;
  function observarCards() {
    if (observador || typeof MutationObserver === 'undefined' || !document.body) return;
    observador = new MutationObserver(function () {
      if (timerInjecao) return;
      timerInjecao = setTimeout(function () { timerInjecao = null; injetarSelectsCards(); }, 250);
    });
    observador.observe(document.body, { childList: true, subtree: true });
  }

  function init() {
    var uid = window.currentUser && window.currentUser.uid;
    if (uid !== estado.uidAtual) {
      estado.uidAtual = uid;
      estado.carregado = false;
      estado.carregando = false;
      estado.erro = '';
      estado.aviso = '';
      estado.linkConvite = '';
      estado.members = [];
      estado.membersUid = null;
      estado.users = [];
      estado.invites = [];
      fecharPopoverResponsavel(false);
    }
    if (!uid || !perfil()) return;
    var nav = document.getElementById('navEquipe');
    if (nav) nav.style.display = ehGerente() ? '' : 'none';
    if (ehGerente() || ehSupervisor()) {
      observarCards();
      carregarMembros().then(injetarSelectsCards);
    }
    if (ehGerente() && !estado.carregado && !estado.carregando) {
      var pane = document.getElementById('equipeTab');
      if (pane && pane.classList && pane.classList.contains('active')) {
        if (/Sessão não autenticada/.test(estado.erro || '')) estado.erro = '';
        carregar();
      }
    }
  }

  // O perfil chega de forma assíncrona (login); acompanha até estabilizar.
  var timerInit = setInterval(function () {
    if (window.currentUser && perfil()) init();
  }, 1500);
  if (document.readyState !== 'loading') init();
  else document.addEventListener('DOMContentLoaded', init);
  // Não deixa o intervalo rodando para sempre depois de estabilizar o uid.
  setTimeout(function () { clearInterval(timerInit); }, 120000);

  window.crmEquipe = {
    render: render,
    init: init,
    assign: assign,
    carregarMembros: carregarMembros,
    injetarSelectsCards: injetarSelectsCards,
    painelPorVendedor: painelPorVendedor,
    _estado: estado
  };
})();
