/* WhatsApps empresariais de atendimento (pedido de Leonardo, 16/12/2026).
   Cadastro em Meu Perfil/Configurações, vínculo na ficha do cliente e
   ranking no dashboard. Economia de Firestore: 1 leitura do documento de
   configuração por usuário/sessão; ranking e filtros usam somente os
   clientes já carregados. Remover um número do cadastro NÃO apaga nem
   altera clientes/interações: o snapshot nome+número fica no registro. */
(function (global) {
  'use strict';

  var state = { items: [], loadedFor: null, loading: null, editingId: null };
  var esc = function (value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  };
  var doc = function () { return typeof document !== 'undefined' ? document : null; };
  var uid = function () { return global.currentUser && global.currentUser.uid ? global.currentUser.uid : null; };

  function digitos(valor) { return String(valor || '').replace(/\D/g, ''); }

  // Normaliza para dígitos com DDI 55. Aceita (11) 9xxxx-xxxx,
  // 11 9xxxx-xxxx, +55 11 9xxxx-xxxx e fixo empresarial com DDD.
  function normalizarNumero(valor) {
    var d = digitos(valor);
    if (d.length === 10 || d.length === 11) d = '55' + d;
    return d;
  }

  function validarNumero(valor) {
    var d = normalizarNumero(valor);
    if (!/^55\d{10,11}$/.test(d)) return { ok: false, mensagem: 'Informe um WhatsApp válido com DDD. Ex.: (11) 93415-2666.' };
    var ddd = Number(d.slice(2, 4));
    if (ddd < 11 || ddd > 99) return { ok: false, mensagem: 'DDD inválido no número de WhatsApp.' };
    var assinante = d.slice(4);
    if (assinante.length === 9 && assinante[0] !== '9') {
      return { ok: false, mensagem: 'Celular com 9 dígitos precisa começar com 9.' };
    }
    if (assinante.length === 8 && !/^[2-9]/.test(assinante)) {
      return { ok: false, mensagem: 'Número fixo/empresarial inválido.' };
    }
    if (/^(\d)\1+$/.test(assinante)) return { ok: false, mensagem: 'Número de WhatsApp inválido.' };
    return { ok: true, numero: d };
  }

  function formatarNumero(valor) {
    var d = normalizarNumero(valor);
    if (!/^55\d{10,11}$/.test(d)) return String(valor || '');
    var ddd = d.slice(2, 4), assinante = d.slice(4);
    var corte = assinante.length === 9 ? 5 : 4;
    return '+55 (' + ddd + ') ' + assinante.slice(0, corte) + '-' + assinante.slice(corte);
  }

  function normalizarItem(item) {
    if (!item || typeof item !== 'object') return null;
    var nome = String(item.nome || item.apelido || '').trim().slice(0, 60);
    var validado = validarNumero(item.numero || item.telefone || '');
    if (!nome || !validado.ok) return null;
    return {
      id: String(item.id || ('wa-' + validado.numero)),
      nome: nome,
      numero: validado.numero,
      numeroFormatado: formatarNumero(validado.numero),
      createdAt: item.createdAt || null,
      updatedAt: item.updatedAt || null
    };
  }

  function validarCadastro(nome, numero, items, editingId) {
    var nomeLimpo = String(nome || '').trim();
    if (!nomeLimpo) return { ok: false, mensagem: 'Informe um nome/apelido para este WhatsApp. Ex.: Principal, Vendas ou CNPJ.' };
    if (nomeLimpo.length > 60) return { ok: false, mensagem: 'O nome/apelido pode ter no máximo 60 caracteres.' };
    var validado = validarNumero(numero);
    if (!validado.ok) return validado;
    var duplicado = (items || []).some(function (item) {
      return item.numero === validado.numero && item.id !== editingId;
    });
    if (duplicado) return { ok: false, mensagem: 'Este número já está cadastrado nos seus WhatsApps de atendimento.' };
    return { ok: true, nome: nomeLimpo, numero: validado.numero };
  }

  function vinculoDoCliente(cliente) {
    if (!cliente) return null;
    var id = String(cliente.whatsappAtendimentoId || '');
    var numero = normalizarNumero(cliente.whatsappAtendimentoNumero || '');
    var nome = String(cliente.whatsappAtendimentoNome || '').trim();
    if (!id && !numero && !nome) return null;
    return { id: id, nome: nome, numero: numero };
  }

  function valorCliente(cliente, valorFn) {
    if (typeof valorFn === 'function') {
      var v = Number(valorFn(cliente));
      if (Number.isFinite(v)) return v;
    }
    var bruto = cliente && (cliente.valorComDescontoNum != null ? cliente.valorComDescontoNum
      : cliente.valorComDesconto != null ? cliente.valorComDesconto : cliente.valorSemDesconto);
    if (typeof bruto === 'number') return Number.isFinite(bruto) ? bruto : 0;
    var texto = String(bruto || '').replace(/[^\d,.-]/g, '');
    if (texto.includes(',')) texto = texto.replace(/\./g, '').replace(',', '.');
    var numero = Number(texto);
    return Number.isFinite(numero) ? numero : 0;
  }

  function dentroDaJanela(cliente, janela) {
    if (!janela) return true;
    if (janela.error) {
      var diaErro = String((cliente && cliente.data) || '').slice(0, 10);
      if (janela.inicio && (!diaErro || diaErro < janela.inicio)) return false;
      if (janela.fim && (!diaErro || diaErro > janela.fim)) return false;
      return true;
    }
    if (global.crmPeriodos && typeof global.crmPeriodos.contem === 'function') {
      return global.crmPeriodos.contem(janela, cliente && cliente.data);
    }
    if (janela.periodo === 'todos' || !janela.startDate) return true;
    var dia = String((cliente && cliente.data) || '').slice(0, 10);
    return !!dia && dia >= janela.startDate && dia <= janela.endDate;
  }

  // Ranking somente com dados existentes: clientes/propostas já carregados,
  // interações registradas na ficha, status Implantado e valor da proposta.
  function calcularRanking(clientes, cadastrados, opcoes) {
    opcoes = opcoes || {};
    var buckets = new Map();
    var porId = new Map();
    var porNumero = new Map();

    function novoBucket(chave, nome, numero, cadastrado, semVinculo) {
      var bucket = {
        chave: chave, nome: nome, numero: numero || '',
        numeroFormatado: numero ? formatarNumero(numero) : '',
        cadastrado: !!cadastrado, semVinculo: !!semVinculo,
        clientes: 0, propostas: 0, interacoesWhatsApp: 0,
        implantadas: 0, valorImplantado: 0, valorTotal: 0, participacao: 0
      };
      buckets.set(chave, bucket);
      return bucket;
    }

    (cadastrados || []).map(normalizarItem).filter(Boolean).forEach(function (item) {
      var bucket = novoBucket('id:' + item.id, item.nome, item.numero, true, false);
      bucket.id = item.id;
      porId.set(item.id, bucket);
      porNumero.set(item.numero, bucket);
    });
    var semVinculo = novoBucket('sem-vinculo', 'Sem WhatsApp vinculado', '', false, true);

    function bucketDoVinculo(vinculo) {
      if (!vinculo) return semVinculo;
      if (vinculo.id && porId.has(vinculo.id)) return porId.get(vinculo.id);
      if (vinculo.numero && porNumero.has(vinculo.numero)) return porNumero.get(vinculo.numero);
      var chave = vinculo.id ? 'id:' + vinculo.id : 'numero:' + vinculo.numero;
      if (!buckets.has(chave)) {
        var bucket = novoBucket(chave, vinculo.nome || 'WhatsApp removido do cadastro', vinculo.numero, false, false);
        bucket.id = vinculo.id || '';
        if (vinculo.id) porId.set(vinculo.id, bucket);
        if (vinculo.numero) porNumero.set(vinculo.numero, bucket);
      }
      return buckets.get(chave);
    }

    var filtrados = (clientes || []).filter(function (cliente) {
      if (opcoes.praca && cliente.praca !== opcoes.praca) return false;
      return dentroDaJanela(cliente, opcoes.janela);
    });

    filtrados.forEach(function (cliente) {
      var bucket = bucketDoVinculo(vinculoDoCliente(cliente));
      bucket.clientes += 1;
      if (String(cliente.numeroProposta || '').trim()) bucket.propostas += 1;
      var valor = valorCliente(cliente, opcoes.valorFn);
      bucket.valorTotal += valor;
      if (cliente.status === 'Implantado') {
        bucket.implantadas += 1;
        bucket.valorImplantado += valor;
      }
      (Array.isArray(cliente.interacoes) ? cliente.interacoes : []).forEach(function (interacao) {
        if (!interacao || String(interacao.tipo || '').toLowerCase() !== 'whatsapp') return;
        var vinculoInteracao = vinculoDoCliente({
          whatsappAtendimentoId: interacao.whatsappAtendimentoId,
          whatsappAtendimentoNome: interacao.whatsappAtendimentoNome,
          whatsappAtendimentoNumero: interacao.whatsappAtendimentoNumero
        });
        bucketDoVinculo(vinculoInteracao || vinculoDoCliente(cliente)).interacoesWhatsApp += 1;
      });
    });

    var vinculados = filtrados.filter(function (c) { return !!vinculoDoCliente(c); }).length;
    var lista = Array.from(buckets.values());
    lista.forEach(function (bucket) {
      bucket.participacao = vinculados && !bucket.semVinculo
        ? Math.round(bucket.clientes / vinculados * 100) : 0;
    });
    lista.sort(function (a, b) {
      if (a.semVinculo !== b.semVinculo) return a.semVinculo ? 1 : -1;
      return b.clientes - a.clientes || b.implantadas - a.implantadas
        || b.valorImplantado - a.valorImplantado || a.nome.localeCompare(b.nome, 'pt-BR');
    });
    return { itens: lista, totalClientes: filtrados.length, totalVinculados: vinculados };
  }

  function moeda(valor) {
    if (typeof global.formatarMoeda === 'function') return global.formatarMoeda(valor);
    return Number(valor || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  }

  function rotuloItem(item) {
    return item.nome + ' · ' + (item.numeroFormatado || formatarNumero(item.numero));
  }

  function badge(cliente) {
    var vinculo = vinculoDoCliente(cliente);
    if (!vinculo) return '<span class="text-muted small">—</span>';
    var cadastrado = state.items.find(function (item) {
      return item.id === vinculo.id || (vinculo.numero && item.numero === vinculo.numero);
    });
    var nome = cadastrado ? cadastrado.nome : (vinculo.nome || 'WhatsApp');
    var numero = cadastrado ? cadastrado.numero : vinculo.numero;
    var titulo = numero ? formatarNumero(numero) : nome;
    return '<span class="crm-whatsapp-badge" title="' + esc(titulo) + '"><i class="bi bi-whatsapp" aria-hidden="true"></i>' + esc(nome) + '</span>';
  }

  function opcoesHtml(selecionado, vazioLabel) {
    var html = '<option value="">' + esc(vazioLabel) + '</option>';
    var achou = false;
    state.items.forEach(function (item) {
      var selected = selecionado && (selecionado.id === item.id
        || (selecionado.numero && selecionado.numero === item.numero));
      if (selected) achou = true;
      html += '<option value="' + esc(item.id) + '" data-nome="' + esc(item.nome)
        + '" data-numero="' + esc(item.numero) + '"' + (selected ? ' selected' : '') + '>'
        + esc(rotuloItem(item)) + '</option>';
    });
    if (selecionado && (selecionado.id || selecionado.numero) && !achou) {
      var valor = selecionado.id || ('numero:' + selecionado.numero);
      var nome = selecionado.nome || 'WhatsApp removido do cadastro';
      html += '<option value="' + esc(valor) + '" data-nome="' + esc(nome)
        + '" data-numero="' + esc(selecionado.numero || '') + '" data-historico="1" selected>'
        + esc(nome + (selecionado.numero ? ' · ' + formatarNumero(selecionado.numero) : '') + ' (histórico)') + '</option>';
    }
    return html;
  }

  function snapshotDoSelect(select) {
    if (!select || !select.value) return { id: '', nome: '', numero: '' };
    var option = select.options[select.selectedIndex];
    var id = select.value.indexOf('numero:') === 0 ? '' : select.value;
    return {
      id: id,
      nome: option ? (option.dataset.nome || '') : '',
      numero: option ? normalizarNumero(option.dataset.numero || '') : ''
    };
  }

  function preencherSelect(id, selecionado, vazioLabel) {
    var d = doc(); if (!d) return;
    var select = d.getElementById(id); if (!select) return;
    var atual = selecionado || snapshotDoSelect(select);
    select.innerHTML = opcoesHtml(atual, vazioLabel);
    if (atual && (atual.id || atual.numero)) {
      var valor = atual.id || ('numero:' + atual.numero);
      var item = state.items.find(function (x) {
        return x.id === atual.id || (atual.numero && x.numero === atual.numero);
      });
      select.value = item ? item.id : valor;
    } else select.value = '';
  }

  function renderSelects(cliente) {
    var d = doc(); if (!d) return;
    var vinculo = cliente ? vinculoDoCliente(cliente) : null;
    preencherSelect('cWhatsAppAtendimento', vinculo, state.items.length
      ? 'Selecione o WhatsApp do atendimento' : 'Cadastre em Meu Perfil primeiro');
    var selectCliente = d.getElementById('cWhatsAppAtendimento');
    var atualCliente = snapshotDoSelect(selectCliente);
    var selectInteracao = d.getElementById('interacaoWhatsAppAtendimento');
    var atualInteracao = snapshotDoSelect(selectInteracao);
    preencherSelect('interacaoWhatsAppAtendimento',
      cliente ? vinculo : (atualInteracao.id || atualInteracao.numero ? atualInteracao
        : (atualCliente.id || atualCliente.numero ? atualCliente : vinculo)),
      'WhatsApp da interação (opcional)');
    var filtro = d.getElementById('filterWhatsAppAtendimento');
    var filtroAtual = filtro ? filtro.value : 'ALL';
    preencherSelect('filterWhatsAppAtendimento', null, 'Todos');
    filtro = d.getElementById('filterWhatsAppAtendimento');
    if (filtro && !filtro.querySelector('option[value="SEM_VINCULO"]')) {
      var option = d.createElement('option');
      option.value = 'SEM_VINCULO';
      option.textContent = 'Sem vínculo';
      filtro.appendChild(option);
    }
    if (filtro && filtroAtual) filtro.value = filtroAtual;
  }

  function renderSettings() {
    var d = doc(); if (!d) return;
    var box = d.getElementById('crmWhatsAppsAtendimentoList');
    if (!box) return;
    if (!uid()) {
      box.innerHTML = '<p class="text-muted small mb-0">Faça login para cadastrar seus WhatsApps empresariais.</p>';
      return;
    }
    if (!state.items.length) {
      box.innerHTML = '<div class="crm-whatsapp-empty"><i class="bi bi-whatsapp"></i><div><strong>Nenhum WhatsApp cadastrado ainda.</strong><span>Cadastre o principal, o de vendas, o de CNPJ e os demais números que você usa no atendimento.</span></div></div>';
      return;
    }
    box.innerHTML = state.items.map(function (item, index) {
      return '<div class="crm-whatsapp-item">'
        + '<span class="crm-whatsapp-avatar" aria-hidden="true"><i class="bi bi-whatsapp"></i></span>'
        + '<span class="crm-whatsapp-item-main"><strong>' + esc(item.nome) + '</strong>'
        + '<small>' + esc(item.numeroFormatado) + '</small></span>'
        + '<span class="crm-whatsapp-item-actions">'
        + '<button type="button" class="btn btn-outline-primary btn-sm" onclick="crmEditarWhatsAppAtendimento(' + index + ')" aria-label="Editar ' + esc(item.nome) + '"><i class="bi bi-pencil"></i></button>'
        + '<button type="button" class="btn btn-outline-danger btn-sm" onclick="crmRemoverWhatsAppAtendimento(' + index + ')" aria-label="Remover ' + esc(item.nome) + '"><i class="bi bi-trash"></i></button>'
        + '</span></div>';
    }).join('');
  }

  function janelaDashboard() {
    var d = doc();
    var periodo = d && d.getElementById('periodoFiltro') ? d.getElementById('periodoFiltro').value : 'todos';
    var inicio = d && d.getElementById('dataInicioIntervalo') ? d.getElementById('dataInicioIntervalo').value : '';
    var fim = d && d.getElementById('dataFimIntervalo') ? d.getElementById('dataFimIntervalo').value : '';
    if (global.crmPeriodos) {
      var janela = global.crmPeriodos.resolver({ periodo: periodo, startDate: inicio, endDate: fim });
      if (janela.error) janela = { error: true, inicio: inicio, fim: fim, label: 'Intervalo personalizado' };
      return janela;
    }
    return { periodo: 'todos', label: 'Todos' };
  }

  function renderRanking() {
    var d = doc(); if (!d) return;
    var box = d.getElementById('rankingWhatsAppAtendimento');
    if (!box) return;
    var praca = d.getElementById('filtroPraca') ? d.getElementById('filtroPraca').value : '';
    var janela = janelaDashboard();
    var resultado = calcularRanking(global.clients || [], state.items, {
      janela: janela,
      praca: praca,
      valorFn: typeof global._getValorEfetivo === 'function' ? global._getValorEfetivo : null
    });
    var periodoLabel = janela.label || 'Todos';
    var subtitulo = d.getElementById('rankingWhatsAppPeriodo');
    if (subtitulo) {
      subtitulo.textContent = periodoLabel + (praca ? ' · ' + praca : '')
        + ' · ' + resultado.totalVinculados + ' de ' + resultado.totalClientes + ' cliente(s) vinculados';
    }
    if (!state.items.length && !resultado.totalVinculados) {
      box.innerHTML = '<div class="crm-whatsapp-ranking-empty"><i class="bi bi-whatsapp"></i>'
        + '<div><strong>Cadastre seus WhatsApps em Meu Perfil</strong>'
        + '<span>Depois selecione o número usado em cada ficha para o ranking aparecer aqui.</span></div>'
        + '<button type="button" class="btn btn-success btn-sm" onclick="switchTab(\'perfilTab\')">Cadastrar agora</button></div>';
      return;
    }
    var maior = Math.max.apply(null, resultado.itens.map(function (x) { return x.clientes; }).concat([1]));
    var medalhas = ['🥇', '🥈', '🥉'];
    box.innerHTML = resultado.itens.map(function (item, index) {
      var posicao = item.semVinculo ? '—' : (medalhas[index] || (index + 1) + 'º');
      var largura = Math.round(item.clientes / maior * 100);
      return '<div class="crm-whatsapp-rank' + (item.semVinculo ? ' is-empty' : '') + '">'
        + '<span class="crm-whatsapp-rank-pos" aria-hidden="true">' + posicao + '</span>'
        + '<div class="crm-whatsapp-rank-main"><div class="crm-whatsapp-rank-title"><strong>' + esc(item.nome) + '</strong>'
        + (item.numeroFormatado ? '<small>' + esc(item.numeroFormatado) + '</small>' : '')
        + (!item.cadastrado && !item.semVinculo ? '<span class="badge text-bg-secondary">histórico</span>' : '')
        + '</div><div class="crm-whatsapp-rank-bar" aria-hidden="true"><span style="width:' + largura + '%"></span></div>'
        + '<div class="crm-whatsapp-rank-meta">' + item.propostas + ' proposta(s) · '
        + item.interacoesWhatsApp + ' interação(ões) WhatsApp · '
        + item.implantadas + ' implantada(s) · ' + esc(moeda(item.valorImplantado)) + ' implantado</div></div>'
        + '<div class="crm-whatsapp-rank-value"><strong>' + item.clientes + '</strong><small>cliente(s)'
        + (item.semVinculo ? '' : ' · ' + item.participacao + '%') + '</small></div></div>';
    }).join('');
  }

  function renderTudo(cliente) {
    renderSettings();
    renderSelects(cliente);
    renderRanking();
  }

  function refConfig() {
    return global.db.collection('configuracoes').doc(uid() + '_whatsapps_atendimento');
  }

  async function load() {
    if (!uid() || !global.db) { renderTudo(); return []; }
    if (state.loadedFor === uid()) { renderTudo(); return state.items; }
    if (state.loading) return state.loading;
    var dono = uid();
    state.loading = refConfig().get().then(function (snap) {
      var data = snap.exists ? snap.data() : {};
      var vistos = new Set();
      state.items = (Array.isArray(data.whatsapps) ? data.whatsapps : [])
        .map(normalizarItem).filter(function (item) {
          if (!item || vistos.has(item.numero)) return false;
          vistos.add(item.numero);
          return true;
        }).slice(0, 30);
      state.loadedFor = dono;
      state.loading = null;
      renderTudo();
      if (typeof global.renderTable === 'function') global.renderTable();
      return state.items;
    }).catch(function (error) {
      state.loading = null;
      if (global.showToast) global.showToast('Não foi possível carregar os WhatsApps de atendimento: '
        + (typeof global.mensagemErroAmigavel === 'function' ? global.mensagemErroAmigavel(error) : 'tente novamente.'), 'danger', 6000);
      renderTudo();
      return [];
    });
    return state.loading;
  }

  async function save() {
    if (!uid() || !global.db) throw new Error('Sessão não disponível.');
    var organizationId = (global.currentProfile && global.currentProfile.organizationId) || uid();
    await refConfig().set({
      whatsapps: state.items,
      userId: uid(),
      organizationId: organizationId,
      updatedAt: new Date().toISOString()
    }, { merge: true });
  }

  function limparFormulario() {
    var d = doc(); if (!d) return;
    state.editingId = null;
    var nome = d.getElementById('novoWhatsAppAtendimentoNome');
    var numero = d.getElementById('novoWhatsAppAtendimentoNumero');
    var botao = d.getElementById('btnSalvarWhatsAppAtendimento');
    var cancelar = d.getElementById('btnCancelarWhatsAppAtendimento');
    if (nome) nome.value = '';
    if (numero) numero.value = '';
    if (botao) botao.innerHTML = '<i class="bi bi-plus"></i> Adicionar WhatsApp';
    if (cancelar) cancelar.style.display = 'none';
  }

  async function salvarFormulario() {
    var d = doc(); if (!d) return;
    if (!uid()) return global.showToast && global.showToast('Faça login para cadastrar o WhatsApp.', 'warning');
    await load();
    var nome = d.getElementById('novoWhatsAppAtendimentoNome');
    var numero = d.getElementById('novoWhatsAppAtendimentoNumero');
    var validado = validarCadastro(nome && nome.value, numero && numero.value, state.items, state.editingId);
    if (!validado.ok) return global.showToast && global.showToast(validado.mensagem, 'warning', 6000);
    if (!state.editingId && state.items.length >= 30) {
      return global.showToast && global.showToast('Limite de 30 WhatsApps de atendimento atingido.', 'warning');
    }
    var anterior = state.items.slice();
    var agora = new Date().toISOString();
    if (state.editingId) {
      state.items = state.items.map(function (item) {
        return item.id === state.editingId ? Object.assign({}, item, {
          nome: validado.nome,
          numero: validado.numero,
          numeroFormatado: formatarNumero(validado.numero),
          updatedAt: agora
        }) : item;
      });
    } else {
      var id = global.crypto && typeof global.crypto.randomUUID === 'function'
        ? global.crypto.randomUUID()
        : 'wa-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 9);
      state.items.push({
        id: id, nome: validado.nome, numero: validado.numero,
        numeroFormatado: formatarNumero(validado.numero), createdAt: agora, updatedAt: agora
      });
    }
    try {
      await save();
      var editando = !!state.editingId;
      limparFormulario();
      renderTudo();
      if (typeof global.renderTable === 'function') global.renderTable();
      if (global.showToast) global.showToast(editando ? 'WhatsApp atualizado.' : 'WhatsApp cadastrado.', 'success');
    } catch (error) {
      state.items = anterior;
      renderTudo();
      if (global.showToast) global.showToast('Não foi possível salvar o WhatsApp: '
        + (typeof global.mensagemErroAmigavel === 'function' ? global.mensagemErroAmigavel(error) : 'tente novamente.'), 'danger', 6000);
    }
  }

  function editar(index) {
    var item = state.items[index]; var d = doc();
    if (!item || !d) return;
    state.editingId = item.id;
    d.getElementById('novoWhatsAppAtendimentoNome').value = item.nome;
    d.getElementById('novoWhatsAppAtendimentoNumero').value = item.numeroFormatado;
    d.getElementById('btnSalvarWhatsAppAtendimento').innerHTML = '<i class="bi bi-save"></i> Salvar edição';
    d.getElementById('btnCancelarWhatsAppAtendimento').style.display = '';
    d.getElementById('novoWhatsAppAtendimentoNome').focus();
  }

  async function remover(index) {
    var item = state.items[index];
    if (!item) return;
    if (!global.confirm('Remover "' + item.nome + '" (' + item.numeroFormatado + ') do cadastro?\n\nClientes e interações já vinculados NÃO serão apagados nem alterados; eles mantêm o nome e o número no histórico.')) return;
    var anterior = state.items.slice();
    state.items.splice(index, 1);
    if (state.editingId === item.id) limparFormulario();
    try {
      await save();
      renderTudo();
      if (typeof global.renderTable === 'function') global.renderTable();
      if (global.showToast) global.showToast('WhatsApp removido do cadastro. Históricos preservados.', 'success');
    } catch (error) {
      state.items = anterior;
      renderTudo();
      if (global.showToast) global.showToast('Não foi possível remover: '
        + (typeof global.mensagemErroAmigavel === 'function' ? global.mensagemErroAmigavel(error) : 'tente novamente.'), 'danger', 6000);
    }
  }


  // Seletor de abertura (18/12/2026): escolher por qual WhatsApp de
  // atendimento falar antes de abrir a conversa. O WhatsApp Web usa a
  // conta logada no perfil/janela do navegador; por isso cada número
  // abre numa janela nomeada própria e o seletor avisa para conferir o
  // perfil antes de enviar. Padrões: 2666 (clientes) e 6740 (CNPJ);
  // qualquer outro número, inclusive o pessoal, só aparece se estiver
  // cadastrado em Meu Perfil.
  var PADROES_ABERTURA = [
    { id: 'padrao-clientes', nome: 'Clientes · tráfego pago e indicações', numero: '5511934152666' },
    { id: 'padrao-cnpj', nome: 'Disparos CNPJ', numero: '5511942876740' }
  ];

  function opcoesAbertura(cadastrados) {
    var vistos = new Set();
    var lista = [];
    (cadastrados || []).map(normalizarItem).filter(Boolean).forEach(function (item) {
      if (vistos.has(item.numero)) return;
      vistos.add(item.numero);
      lista.push(item);
    });
    PADROES_ABERTURA.forEach(function (padrao) {
      if (vistos.has(padrao.numero)) return;
      vistos.add(padrao.numero);
      lista.push(normalizarItem(padrao));
    });
    return lista;
  }

  // Saudação sem inventar nome: vazio, 'Sem nome' e variantes viram
  // só 'Olá, tudo bem?' (bug 'Olá Sem, tudo bem?' de 18/12/2026).
  function saudacao(nome) {
    var limpo = String(nome || '').trim();
    var semAcento = limpo.normalize ? limpo.normalize('NFD').replace(/[\u0300-\u036f]/g, '') : limpo;
    if (!limpo || /^sem\s+nome$/i.test(semAcento) || /^sem$/i.test(semAcento)) return 'Olá, tudo bem?';
    return 'Olá ' + limpo.split(/\s+/)[0] + ', tudo bem?';
  }

  function linkConversa(destino, mensagem) {
    var numero = normalizarNumero(destino);
    if (!validarNumero(numero).ok) return '';
    return 'painel-multisessao://conversa?phone=' + numero
      + (mensagem ? '&text=' + encodeURIComponent(mensagem) : '');
  }

  function nomeJanela(remetente) {
    return 'crm-whatsapp-' + normalizarNumero(remetente && remetente.numero || remetente || '');
  }

  // Fluxo confirmado (18/12/2026): CRM -> Painel Multi-sessão.
  // O link abre o painel já com número/mensagem do lead; lá dentro o
  // Leonardo escolhe qual WhatsApp/sessão usar e a conversa abre direto
  // na sessão escolhida. Sem api.whatsapp.com/"Abrir app".
  function linkPainel(dados) {
    dados = dados || {};
    var telefone = normalizarNumero(dados.telefone || '');
    if (!validarNumero(telefone).ok) return '';
    var mensagem = dados.mensagem != null && String(dados.mensagem).trim()
      ? String(dados.mensagem) : saudacao(dados.nome);
    var link = 'painel-multisessao://conversa?phone=' + encodeURIComponent(telefone)
      + '&text=' + encodeURIComponent(mensagem);
    if (dados.nome && saudacao(dados.nome) !== 'Olá, tudo bem?') {
      link += '&nome=' + encodeURIComponent(String(dados.nome).trim());
    }
    // Último WhatsApp de atendimento usado com esse lead: o seletor do
    // painel pré-escolhe essa sessão (só entra se for número válido).
    var prefer = normalizarNumero(dados.prefer || '');
    if (prefer && validarNumero(prefer).ok) {
      link += '&prefer=' + encodeURIComponent(prefer);
    }
    return link;
  }

  function abrirSeletor(dados) {
    var link = linkPainel(dados);
    if (!link) {
      if (global.showToast) global.showToast('Telefone inválido para WhatsApp.', 'warning');
      return false;
    }
    if (global.showToast) {
      global.showToast('Abrindo o Painel Multi-sessão: escolha qual WhatsApp usar para falar com essa pessoa. Se o painel não abrir, instale/atualize o Painel Multi-sessão (v0.22.30+).', 'info', 7000);
    }
    if (global.location) global.location.href = link;
    return true;
  }

  function matchesFilter(cliente, valor) {
    if (!valor || valor === 'ALL') return true;
    var vinculo = vinculoDoCliente(cliente);
    if (valor === 'SEM_VINCULO') return !vinculo;
    if (!vinculo) return false;
    if (vinculo.id === valor) return true;
    var item = state.items.find(function (x) { return x.id === valor; });
    return !!(item && vinculo.numero && item.numero === vinculo.numero);
  }

  function patchDashboard() {
    if (typeof global.updateDashboard !== 'function' || global.updateDashboard.__crmWhatsApp) return;
    var original = global.updateDashboard;
    var wrapped = function () {
      var resultado = original.apply(this, arguments);
      renderRanking();
      return resultado;
    };
    wrapped.__crmWhatsApp = true;
    global.updateDashboard = wrapped;
  }

  function patchSave() {
    if (typeof global.saveClient !== 'function' || global.saveClient.__crmWhatsApp) return;
    var original = global.saveClient;
    var wrapped = async function () {
      var d = doc();
      var anterior = global._crmWhatsAppSaveHook;
      global._crmWhatsAppSaveHook = snapshotDoSelect(d && d.getElementById('cWhatsAppAtendimento'));
      try { return await original.apply(this, arguments); }
      finally { global._crmWhatsAppSaveHook = anterior; }
    };
    wrapped.__crmWhatsApp = true;
    global.saveClient = wrapped;
  }

  function patchSwitch() {
    if (typeof global.switchTab !== 'function' || global.switchTab.__crmWhatsApp) return;
    var original = global.switchTab;
    var wrapped = function (id) {
      var resultado = original.apply(this, arguments);
      if (id === 'perfilTab' || id === 'clientesTab' || id === 'dashboardTab' || id === 'pesquisaTab') load();
      if (id === 'dashboardTab') renderRanking();
      return resultado;
    };
    wrapped.__crmWhatsApp = true;
    global.switchTab = wrapped;
  }

  function init() {
    patchDashboard(); patchSave(); patchSwitch();
    var d = doc();
    if (d) {
      var selectCliente = d.getElementById('cWhatsAppAtendimento');
      if (selectCliente && !selectCliente.__crmWhatsApp) {
        selectCliente.addEventListener('change', function () {
          preencherSelect('interacaoWhatsAppAtendimento', snapshotDoSelect(selectCliente),
            'WhatsApp da interação (opcional)');
        });
        selectCliente.__crmWhatsApp = true;
      }
      var numero = d.getElementById('novoWhatsAppAtendimentoNumero');
      if (numero && !numero.__crmWhatsApp) {
        numero.addEventListener('blur', function () {
          if (validarNumero(numero.value).ok) numero.value = formatarNumero(numero.value);
        });
        numero.__crmWhatsApp = true;
      }
    }
    if (global.auth && typeof global.auth.onAuthStateChanged === 'function' && !global.__crmWhatsAppAuth) {
      global.__crmWhatsAppAuth = true;
      global.auth.onAuthStateChanged(function (user) {
        if (user && state.loadedFor !== user.uid) load();
        if (!user) { state.items = []; state.loadedFor = null; renderTudo(); }
      });
    }
    if (uid()) load(); else renderTudo();
  }

  async function crmSalvarWhatsAppAtendimento() { return salvarFormulario(); }
  global.crmSalvarWhatsAppAtendimento = crmSalvarWhatsAppAtendimento;
  global.crmEditarWhatsAppAtendimento = editar;
  global.crmRemoverWhatsAppAtendimento = remover;
  function crmCancelarEdicaoWhatsAppAtendimento() { return limparFormulario(); }
  global.crmCancelarEdicaoWhatsAppAtendimento = crmCancelarEdicaoWhatsAppAtendimento;
  global.crmRenderWhatsAppAtendimento = function (cliente) {
    load().then(function () { renderTudo(cliente); });
  };
  global.crmResetWhatsAppAtendimento = function () {
    var d = doc();
    ['cWhatsAppAtendimento', 'interacaoWhatsAppAtendimento'].forEach(function (id) {
      var select = d && d.getElementById(id);
      if (select) select.value = '';
    });
    renderSelects(null);
  };
  global.crmWhatsAppBadge = badge;
  global.crmAbrirSeletorWhatsApp = abrirSeletor;
  global.crmSaudacaoWhatsApp = saudacao;
  global.crmMatchesWhatsAppAtendimento = matchesFilter;
  global.crmWhatsAppSnapshotInteracao = function () {
    var d = doc();
    var interacao = snapshotDoSelect(d && d.getElementById('interacaoWhatsAppAtendimento'));
    if (interacao.id || interacao.numero) return interacao;
    return snapshotDoSelect(d && d.getElementById('cWhatsAppAtendimento'));
  };
  global.crmWhatsAppAtendimento = {
    load: load,
    renderRanking: renderRanking,
    calcularRanking: calcularRanking,
    normalizarNumero: normalizarNumero,
    validarNumero: validarNumero,
    formatarNumero: formatarNumero,
    validarCadastro: validarCadastro,
    vinculoDoCliente: vinculoDoCliente,
    badge: badge,
    matchesFilter: matchesFilter,
    opcoesAbertura: opcoesAbertura,
    saudacao: saudacao,
    linkConversa: linkConversa,
    nomeJanela: nomeJanela,
    abrirSeletor: abrirSeletor,
    linkPainel: linkPainel,
    get items() { return state.items; }
  };

  if (doc() && doc().readyState === 'loading') doc().addEventListener('DOMContentLoaded', init);
  else if (doc()) setTimeout(init, 0);
})(typeof window !== 'undefined' ? window : globalThis);
