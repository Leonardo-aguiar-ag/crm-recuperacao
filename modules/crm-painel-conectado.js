/* CRM + Painel Multi-sessão conectados (18/12/2026).
   Operação de vendas na Visão geral (dashboard): funil do dia, fila de
   follow-up de quem está Em Negociação parado há 2h30+, retornos de
   hoje/atrasados, templates rápidos por etapa e relatório CSV por
   status/campanha. Tudo calculado dos leads já carregados (sem leitura
   extra no Firestore) e SEM envio automático: cada botão só abre o
   Painel Multi-sessão (painel-multisessao://) com o texto pronto para o
   Leonardo revisar e enviar. O último WhatsApp de atendimento de cada
   lead (campo ultimoWhatsAppAtendimento, gravado pelo painel via
   /api/painel-sync, ou lembrado no localStorage) vai como &prefer= no
   link para o seletor do painel pré-escolher a sessão certa. */
(function (global) {
  'use strict';

  var STATUS_LEAD = ['Em Atendimento', 'Em Negociação', 'Perfil Inválido', 'Convertido'];
  var CAMPANHAS = ['SM1', 'OF1', 'LEAD1', 'SITE1'];
  var FOLLOWUP_MS = 2.5 * 60 * 60 * 1000;
  var LS_KEY = 'crmPainelUltimoWhatsApp';

  var doc = function () { return typeof document !== 'undefined' ? document : null; };
  var esc = function (v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  };
  var digitos = function (v) { return String(v == null ? '' : v).replace(/\D/g, ''); };
  var semAcento = function (v) {
    return String(v == null ? '' : v).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
  };

  function normalizarTelefone(valor) {
    var d = digitos(valor);
    if (d.length === 10 || d.length === 11) d = '55' + d;
    return /^55\d{10,11}$/.test(d) ? d : '';
  }

  // Status gravado (com variantes antigas) -> etapa canônica do funil.
  function statusCanonico(leadOuStatus) {
    var st = semAcento(typeof leadOuStatus === 'string' ? leadOuStatus
      : (leadOuStatus && leadOuStatus.status) || '');
    if (['', 'novo', 'disponivel', 'disponiveis'].indexOf(st) >= 0) return 'Disponíveis';
    if (['em atendimento', 'em contato', 'em cadencia', 'contato'].indexOf(st) >= 0) return 'Em Atendimento';
    if (['em negociacao', 'negociacao', 'proposta enviada', 'em analise', 'documentacao pendente'].indexOf(st) >= 0) return 'Em Negociação';
    if (['perfil invalido', 'perdido', 'desistiu'].indexOf(st) >= 0) return 'Perfil Inválido';
    if (['convertido', 'implantado', 'vendido'].indexOf(st) >= 0) return 'Convertido';
    return 'Em Atendimento';
  }

  // Campanha do código em codigo/origem/fonte/observações/etiquetas.
  // Sem código visível retorna '' (origem não é inventada).
  function campanhaDoLead(lead) {
    if (!lead) return '';
    var fontes = [lead.codigo, lead.codigoAnuncio, lead.campanha, lead.origem, lead.fonte,
      lead.fonteVenda, lead.obs, lead.observacoes,
      lead.quiz && lead.quiz.codigo, lead.quiz && lead.quiz.origem,
      lead.etiquetas, lead.labels];
    for (var i = 0; i < fontes.length; i++) {
      var textos = Array.isArray(fontes[i]) ? fontes[i] : [fontes[i]];
      for (var j = 0; j < textos.length; j++) {
        var achado = String(textos[j] == null ? '' : textos[j]).toUpperCase()
          .match(new RegExp('\\b(' + CAMPANHAS.join('|') + ')\\b'));
        if (achado) return achado[1];
      }
    }
    return '';
  }

  function parseData(valor) {
    if (!valor) return null;
    if (valor instanceof Date || typeof valor.getTime === 'function') {
      var tempo = valor.getTime();
      return isNaN(tempo) ? null : new Date(tempo);
    }
    if (typeof valor === 'object') {
      if (typeof valor.toDate === 'function') return parseData(valor.toDate());
      if (typeof valor.seconds === 'number') return new Date(valor.seconds * 1000);
      return null;
    }
    var d = new Date(valor);
    return isNaN(d.getTime()) ? null : d;
  }

  function diaLocal(data) {
    var d = parseData(data);
    if (!d) return '';
    var pad = function (n) { return String(n).padStart(2, '0'); };
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }

  function criadoEm(lead) {
    return parseData(lead && (lead.abertura || lead.createdAt || lead.criadoEm));
  }

  // Funil do dia: novos de hoje + etapas atuais + conversão rotulada
  // (do dia = convertidos entre os que entraram hoje; geral = todos).
  function funilDoDia(leads, agora) {
    agora = agora || new Date();
    var hoje = diaLocal(agora);
    var lista = leads || [];
    var novosHoje = 0, convertidosHoje = 0;
    var contagem = { 'Disponíveis': 0, 'Em Atendimento': 0, 'Em Negociação': 0, 'Perfil Inválido': 0, 'Convertido': 0 };
    lista.forEach(function (lead) {
      contagem[statusCanonico(lead)] += 1;
      var criado = criadoEm(lead);
      if (criado && diaLocal(criado) === hoje) {
        novosHoje += 1;
        if (statusCanonico(lead) === 'Convertido') convertidosHoje += 1;
      }
    });
    var pct = function (parte, total) { return total ? Math.round(parte / total * 1000) / 10 : 0; };
    return {
      novosHoje: novosHoje,
      disponiveis: contagem['Disponíveis'],
      emAtendimento: contagem['Em Atendimento'],
      emNegociacao: contagem['Em Negociação'],
      perfilInvalido: contagem['Perfil Inválido'],
      convertido: contagem['Convertido'],
      total: lista.length,
      conversaoDiaPct: pct(convertidosHoje, novosHoje),
      convertidosHoje: convertidosHoje,
      conversaoGeralPct: pct(contagem['Convertido'], lista.length),
    };
  }

  function ultimaInteracao(lead) {
    var datas = [lead && lead.ultimaInteracaoEm, lead && lead.updatedAt]
      .map(parseData).filter(Boolean);
    if (!datas.length) return criadoEm(lead);
    return new Date(Math.max.apply(null, datas.map(function (d) { return d.getTime(); })));
  }

  function dataRetornoDoLead(lead) {
    var valor = String((lead && (lead.dataRetorno || lead.followUpDate)) || '').slice(0, 10);
    return /^\d{4}-\d{2}-\d{2}$/.test(valor) ? valor : '';
  }

  // Fila de follow-up: Em Negociação sem atualização/resposta há 2h30+
  // (ou com followupDue vencido vindo do painel). Retorno agendado para
  // depois de hoje tira da fila — quem manda é a data combinada.
  function filaFollowup(leads, agora) {
    agora = agora || new Date();
    var hoje = diaLocal(agora);
    return (leads || []).map(function (lead) {
      if (statusCanonico(lead) !== 'Em Negociação') return null;
      var retorno = dataRetornoDoLead(lead);
      if (retorno && retorno > hoje) return null;
      var ref = ultimaInteracao(lead);
      var paradoMs = ref ? agora.getTime() - ref.getTime() : null;
      var due = parseData(lead.followupDue);
      var vencido = !!(due && due.getTime() <= agora.getTime());
      if (!vencido && (paradoMs === null || paradoMs < FOLLOWUP_MS)) return null;
      return { lead: lead, paradoMs: paradoMs, ultimaInteracao: ref, followupDue: due };
    }).filter(Boolean).sort(function (a, b) {
      return (b.paradoMs || 0) - (a.paradoMs || 0);
    });
  }

  function retornos(leads, agora) {
    agora = agora || new Date();
    var hoje = diaLocal(agora);
    var itens = (leads || []).map(function (lead) {
      var status = statusCanonico(lead);
      if (status === 'Convertido' || status === 'Perfil Inválido') return null;
      var data = dataRetornoDoLead(lead);
      if (!data || data > hoje) return null;
      return { lead: lead, dataRetorno: data, atrasado: data < hoje };
    }).filter(Boolean).sort(function (a, b) {
      return a.dataRetorno.localeCompare(b.dataRetorno);
    });
    return {
      hoje: itens.filter(function (i) { return !i.atrasado; }),
      atrasados: itens.filter(function (i) { return i.atrasado; }),
    };
  }

  function formatarTempoParado(ms) {
    if (ms === null || ms === undefined || !isFinite(ms)) return 'sem registro';
    var minutos = Math.max(0, Math.floor(ms / 60000));
    if (minutos < 60) return minutos + 'min';
    var horas = Math.floor(minutos / 60);
    if (horas < 24) return horas + 'h' + (minutos % 60 ? String(minutos % 60).padStart(2, '0') : '');
    var dias = Math.floor(horas / 24);
    return dias + (dias === 1 ? ' dia' : ' dias') + (horas % 24 ? ' e ' + (horas % 24) + 'h' : '');
  }

  // ---------- templates rápidos por etapa ----------
  // Texto pronto para revisar no painel antes de enviar. Valores NUNCA
  // são inventados: proposta sai com placeholders [preencher ...] e a
  // prova social é um espaço para um exemplo real do Leonardo.
  function primeiroNome(lead) {
    var nome = String((lead && lead.nome) || '').trim();
    if (!nome || /^sem\s+nome$/i.test(semAcento(nome))) return '';
    return nome.split(/\s+/)[0];
  }

  function listaTemplates(lead) {
    var nome = primeiroNome(lead);
    var ola = nome ? 'Olá ' + nome + ', tudo bem?' : 'Olá, tudo bem?';
    var cidade = String((lead && lead.cidade) || '').trim();
    return [
      {
        id: 'triagem', etapa: 'Triagem', titulo: 'Triagem — cidade e idades',
        texto: ola + ' Sou o Leonardo, consultor Hapvida NotreDame. Para montar sua simulação certinha, me confirma só duas coisas: '
          + (cidade ? 'você mora em ' + cidade + ', certo? E quais' : 'em qual cidade você mora e quais')
          + ' as idades de quem vai entrar no plano?',
      },
      {
        id: 'proposta-smart-up', etapa: 'Proposta', titulo: 'Proposta Smart Up — total e parcial',
        texto: ola + ' Montei sua simulação no Smart Up, que é o plano completo (consultas, exames, cirurgia simples e internação, respeitando as carências, com rede própria e clube de benefícios).'
          + '\n\nCoparticipação total: [preencher valor por pessoa] por pessoa, total de [preencher total]/mês. Nessa opção a mensalidade é menor e você paga uma coparticipação quando usa consultas e exames.'
          + '\nCoparticipação parcial: [preencher valor por pessoa] por pessoa, total de [preencher total]/mês. A mensalidade é um pouco maior e a coparticipação no uso é bem menor.'
          + (cidade ? '\n\nA rede perto de ' + cidade + ' eu te mando em seguida.' : '')
          + '\n\nO que achou? Cabe no seu orçamento?',
      },
      {
        id: 'objecao-preco', etapa: 'Objeção', titulo: 'Objeção de preço',
        texto: ola + ' Entendo você olhar o preço — é um investimento mensal da família. Só um ponto: a gente não é uma empresa comum que só vende e some; eu acompanho você na escolha da rede, na carência e no pós-venda.'
          + '\n[prova social verdadeira: citar um caso real seu, ex.: família atendida na mesma cidade — sem inventar depoimento]'
          + '\nSendo bem direto: não é o plano mais barato, e é de propósito. Vale investir um pouco mais para ter rede própria e atendimento de verdade quando precisar.'
          + '\n\nQuer que eu ajuste a simulação para caber melhor no orçamento, ou prefere manter essa cobertura?',
      },
      {
        id: 'fechamento', etapa: 'Fechamento', titulo: 'Fechamento — total ou parcial',
        texto: ola + ' Fechando então: você prefere a coparticipação total ou a parcial?'
          + '\nMe confirma a opção que eu já transfiro para a digitação do contrato e te passo os próximos passos.',
      },
    ];
  }

  function textoTemplate(id, lead) {
    var achado = listaTemplates(lead).find(function (t) { return t.id === id; });
    return achado ? achado.texto : '';
  }

  // ---------- relatório CSV por status/campanha ----------
  function csvSafe(valor) {
    var texto = String(valor == null ? '' : valor);
    if (/^[=+\-@\t\r]/.test(texto)) texto = "'" + texto;
    return '"' + texto.replace(/"/g, '""') + '"';
  }

  function relatorioCsv(leads, agora) {
    agora = agora || new Date();
    var lista = leads || [];
    var porStatus = {}, porCampanha = {}, porStatusCampanha = {};
    lista.forEach(function (lead) {
      var status = statusCanonico(lead);
      var campanha = campanhaDoLead(lead) || 'Sem código';
      porStatus[status] = (porStatus[status] || 0) + 1;
      porCampanha[campanha] = (porCampanha[campanha] || 0) + 1;
      var chave = status + '|' + campanha;
      porStatusCampanha[chave] = (porStatusCampanha[chave] || 0) + 1;
    });
    var linhas = ['Relatório de leads por status e campanha;' + diaLocal(agora), ''];
    linhas.push('Resumo por status;quantidade');
    Object.keys(porStatus).sort().forEach(function (s) { linhas.push([csvSafe(s), porStatus[s]].join(';')); });
    linhas.push('', 'Resumo por campanha;quantidade');
    Object.keys(porCampanha).sort().forEach(function (c) { linhas.push([csvSafe(c), porCampanha[c]].join(';')); });
    linhas.push('', 'Resumo status x campanha;quantidade');
    Object.keys(porStatusCampanha).sort().forEach(function (chave) {
      var partes = chave.split('|');
      linhas.push([csvSafe(partes[0]), csvSafe(partes[1]), porStatusCampanha[chave]].join(';'));
    });
    linhas.push('', ['nome', 'telefone', 'cidade', 'uf', 'status', 'campanha', 'origem',
      'abertura', 'ultimaInteracaoEm', 'dataRetorno', 'ultimoWhatsAppAtendimento'].join(';'));
    lista.forEach(function (lead) {
      var campanha = campanhaDoLead(lead);
      var origem = lead.origem || lead.fonte || (campanha ? 'Tráfego Pago' : 'Não informada');
      linhas.push([
        lead.nome || '', lead.telefone || '', lead.cidade || '', lead.uf || '',
        statusCanonico(lead), campanha || 'Sem código', origem,
        diaLocal(criadoEm(lead)), diaLocal(ultimaInteracao(lead)),
        dataRetornoDoLead(lead), lead.ultimoWhatsAppAtendimento || '',
      ].map(csvSafe).join(';'));
    });
    return linhas.join('\r\n');
  }

  // ---------- último WhatsApp usado por lead (&prefer=) ----------
  function lerMapaLocal() {
    try {
      var bruto = global.localStorage && global.localStorage.getItem(LS_KEY);
      var mapa = bruto ? JSON.parse(bruto) : {};
      return mapa && typeof mapa === 'object' ? mapa : {};
    } catch (_) { return {}; }
  }

  function preferDoLead(lead) {
    if (!lead) return '';
    var doCampo = normalizarTelefone(lead.ultimoWhatsAppAtendimento || lead.whatsappAtendimentoNumero || '');
    if (doCampo) return doCampo;
    var mapa = lerMapaLocal();
    var telefone = normalizarTelefone(lead.telefone || lead.telefoneNormalizado || '');
    return normalizarTelefone(mapa[telefone] || (lead.id && mapa['id:' + lead.id]) || '');
  }

  function lembrarUltimoWhatsApp(leadOuTelefone, numero) {
    var sessao = normalizarTelefone(numero);
    if (!sessao) return '';
    var lead = leadOuTelefone && typeof leadOuTelefone === 'object' ? leadOuTelefone : null;
    var telefone = normalizarTelefone(lead ? (lead.telefone || lead.telefoneNormalizado) : leadOuTelefone);
    try {
      if (global.localStorage && (telefone || (lead && lead.id))) {
        var mapa = lerMapaLocal();
        if (telefone) mapa[telefone] = sessao;
        if (lead && lead.id) mapa['id:' + lead.id] = sessao;
        global.localStorage.setItem(LS_KEY, JSON.stringify(mapa));
      }
    } catch (_) { /* localStorage indisponível: campo no Firestore cobre */ }
    if (lead && lead.id) {
      lead.ultimoWhatsAppAtendimento = sessao;
      if (global.db && global.currentUser) {
        global.db.collection('leads').doc(lead.id)
          .update({ ultimoWhatsAppAtendimento: sessao }).catch(function () { /* só memória/local */ });
      }
    }
    return sessao;
  }

  function acharLead(id) {
    return (global.leadsData || []).find(function (l) { return l.id === id; }) || null;
  }

  function acharLeadPorTelefone(telefone) {
    var alvo = normalizarTelefone(telefone);
    if (!alvo) return null;
    return (global.leadsData || []).find(function (l) {
      return normalizarTelefone(l.telefone || l.telefoneNormalizado) === alvo;
    }) || null;
  }

  // ---------- ações (só abrem o painel; nada é enviado sozinho) ----------
  function abrirWhatsAppLead(id, mensagem) {
    var lead = acharLead(id);
    if (!lead) { if (global.showToast) global.showToast('Lead não encontrado.', 'warning'); return false; }
    var dados = {
      telefone: lead.telefone || lead.telefoneNormalizado || '',
      nome: lead.nome || '',
      prefer: preferDoLead(lead),
    };
    if (mensagem) dados.mensagem = mensagem;
    if (typeof global.crmAbrirSeletorWhatsApp === 'function') {
      return global.crmAbrirSeletorWhatsApp(dados);
    }
    var numero = normalizarTelefone(dados.telefone);
    if (!numero) { if (global.showToast) global.showToast('Telefone inválido para WhatsApp.', 'warning'); return false; }
    var texto = mensagem || (typeof global.crmSaudacaoWhatsApp === 'function'
      ? global.crmSaudacaoWhatsApp(lead.nome) : 'Olá, tudo bem?');
    var link = 'painel-multisessao://conversa?phone=' + numero + '&text=' + encodeURIComponent(texto)
      + (dados.prefer ? '&prefer=' + dados.prefer : '');
    if (global.location) global.location.href = link;
    return true;
  }

  function abrirTemplateLead(id, templateId) {
    var lead = acharLead(id);
    var texto = textoTemplate(templateId, lead);
    if (!lead || !texto) return false;
    return abrirWhatsAppLead(id, texto);
  }

  async function mudarStatusLead(id, status) {
    if (STATUS_LEAD.indexOf(status) < 0) return false;
    if (typeof global.moverLeadColuna === 'function') {
      await global.moverLeadColuna(id, status);
      render();
      return true;
    }
    var lead = acharLead(id);
    if (!lead || !global.db) return false;
    var agora = new Date().toISOString();
    await global.db.collection('leads').doc(id).update({ status: status, updatedAt: agora });
    lead.status = status; lead.updatedAt = agora;
    render();
    return true;
  }

  async function definirDataRetorno(id, valor) {
    var lead = acharLead(id);
    var data = /^\d{4}-\d{2}-\d{2}$/.test(String(valor || '')) ? valor : '';
    if (!lead) return false;
    lead.dataRetorno = data;
    lead.followUpDate = data;
    if (global.db && global.currentUser) {
      try {
        await global.db.collection('leads').doc(id).update({
          dataRetorno: data, followUpDate: data, updatedAt: new Date().toISOString(),
        });
        if (global.showToast) global.showToast(data ? 'Retorno agendado para ' + data.split('-').reverse().join('/') + '.' : 'Data de retorno limpa.', 'success');
      } catch (_) {
        if (global.showToast) global.showToast('Não foi possível salvar a data de retorno.', 'danger');
        return false;
      }
    }
    render();
    return true;
  }

  function exportarRelatorio() {
    var d = doc();
    if (!d) return false;
    var csv = relatorioCsv(global.leadsData || [], new Date());
    var blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
    var a = d.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'relatorio-leads-status-campanha-' + diaLocal(new Date()) + '.csv';
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
    if (global.showToast) global.showToast('Relatório CSV exportado (' + (global.leadsData || []).length + ' lead(s)).', 'success');
    return true;
  }

  // ---------- render da Operação de vendas ----------
  function linhaLead(lead, detalhe) {
    var campanha = campanhaDoLead(lead);
    var templates = listaTemplates(lead).map(function (t) {
      return '<option value="' + esc(t.id) + '">' + esc(t.etapa) + ' — ' + esc(t.titulo) + '</option>';
    }).join('');
    return '<div class="d-flex flex-wrap align-items-center gap-2 py-2 border-bottom">'
      + '<div style="min-width:180px;flex:1"><strong>' + esc(lead.nome || 'Sem nome') + '</strong>'
      + (campanha ? ' <span class="badge bg-secondary">' + esc(campanha) + '</span>' : '')
      + '<div class="small text-muted">' + esc(detalhe) + (lead.cidade ? ' · ' + esc(lead.cidade) + (lead.uf ? '/' + esc(lead.uf) : '') : '') + '</div></div>'
      + '<button type="button" class="btn btn-success btn-sm" data-acao="whatsapp" data-lead="' + esc(lead.id) + '" title="Abrir no Painel Multi-sessão"><i class="bi bi-whatsapp"></i> WhatsApp</button>'
      + '<select class="form-select form-select-sm" style="width:auto;max-width:230px" data-template-lead="' + esc(lead.id) + '" title="Template rápido por etapa (abre no painel para revisar)"><option value="">Template rápido…</option>' + templates + '</select>'
      + '<label class="small text-muted mb-0">Retorno <input type="date" class="form-control form-control-sm d-inline-block" style="width:auto" data-retorno-lead="' + esc(lead.id) + '" value="' + esc(dataRetornoDoLead(lead)) + '"></label>'
      + '<button type="button" class="btn btn-outline-primary btn-sm" data-acao="ficha" data-lead="' + esc(lead.id) + '">Ficha</button>'
      + '</div>';
  }

  function render() {
    var d = doc();
    if (!d) return;
    var box = d.getElementById('crmPainelConectado');
    if (!box) return;
    var leads = global.leadsData || [];
    var agora = new Date();
    var funil = funilDoDia(leads, agora);
    var fila = filaFollowup(leads, agora);
    var rets = retornos(leads, agora);
    var pct = function (v) { return String(v).replace('.', ',') + '%'; };
    var card = function (titulo, valor, sub) {
      return '<div class="col"><div class="card-custom p-2 text-center h-100"><div class="small text-muted text-uppercase fw-bold">'
        + esc(titulo) + '</div><strong style="font-size:1.3rem">' + esc(valor) + '</strong>'
        + (sub ? '<div class="small text-muted">' + esc(sub) + '</div>' : '') + '</div></div>';
    };
    var listaFila = fila.length ? fila.slice(0, 30).map(function (item) {
      return linhaLead(item.lead, 'Em Negociação parado há ' + formatarTempoParado(item.paradoMs) + ' (sem atualização/resposta)');
    }).join('') : '<p class="text-muted small mb-0">Ninguém em negociação parado há 2h30 ou mais. 🎉</p>';
    var listaRetornos = (rets.atrasados.concat(rets.hoje)).slice(0, 30).map(function (item) {
      return linhaLead(item.lead, (item.atrasado ? 'Retorno atrasado desde ' : 'Retorno hoje (')
        + item.dataRetorno.split('-').reverse().join('/') + (item.atrasado ? '' : ')')
        + ' · ' + statusCanonico(item.lead));
    }).join('') || '<p class="text-muted small mb-0">Nenhum retorno para hoje e nenhum atrasado.</p>';

    box.innerHTML = '<div class="card card-custom mb-4">'
      + '<div class="d-flex justify-content-between align-items-center flex-wrap gap-2 mb-3">'
      + '<h5 class="fw-bold m-0"><i class="bi bi-diagram-3 me-2"></i>Operação de vendas — CRM + Painel Multi-sessão</h5>'
      + '<button type="button" class="btn btn-outline-success btn-sm" data-acao="exportar"><i class="bi bi-filetype-csv"></i> Relatório CSV status/campanha</button></div>'
      + '<div class="row g-2 mb-3 row-cols-2 row-cols-md-4 row-cols-xl-8">'
      + card('Novos hoje', funil.novosHoje)
      + card('Em Atendimento', funil.emAtendimento)
      + card('Em Negociação', funil.emNegociacao)
      + card('Convertido', funil.convertido)
      + card('Perfil Inválido', funil.perfilInvalido)
      + card('Conversão do dia', pct(funil.conversaoDiaPct), funil.convertidosHoje + ' de ' + funil.novosHoje + ' novos de hoje')
      + card('Conversão geral', pct(funil.conversaoGeralPct), funil.convertido + ' de ' + funil.total + ' leads')
      + card('Fila follow-up 2h30', fila.length)
      + '</div>'
      + '<h6 class="fw-bold mt-3"><i class="bi bi-alarm me-1"></i>Fila de follow-up do dia (Em Negociação parado há 2h30+)</h6>'
      + '<div>' + listaFila + '</div>'
      + '<h6 class="fw-bold mt-4"><i class="bi bi-calendar-check me-1"></i>Retornos hoje/atrasados</h6>'
      + '<div>' + listaRetornos + '</div>'
      + '<p class="small text-muted mt-3 mb-0">Os botões só abrem o Painel Multi-sessão com a conversa/texto pronto — nada é enviado automaticamente. '
      + 'Templates de proposta saem com placeholders de valor para preencher com a cotação real.</p>'
      + '</div>';

    if (!box.__crmPainelConectado) {
      box.__crmPainelConectado = true;
      box.addEventListener('click', function (event) {
        var alvo = event.target.closest('[data-acao]');
        if (!alvo) return;
        if (alvo.dataset.acao === 'whatsapp') abrirWhatsAppLead(alvo.dataset.lead);
        else if (alvo.dataset.acao === 'ficha' && typeof global.editarLead === 'function') global.editarLead(alvo.dataset.lead);
        else if (alvo.dataset.acao === 'exportar') exportarRelatorio();
      });
      box.addEventListener('change', function (event) {
        var select = event.target.closest('[data-template-lead]');
        if (select && select.value) { abrirTemplateLead(select.dataset.templateLead, select.value); select.value = ''; return; }
        var input = event.target.closest('[data-retorno-lead]');
        if (input) definirDataRetorno(input.dataset.retornoLead, input.value);
      });
    }
  }

  // Templates também dentro da ficha do lead (modal), usando o lead aberto.
  function injetarTemplatesNaFicha() {
    var d = doc();
    if (!d) return;
    var corpo = d.querySelector('#modalNovoLead .modal-body');
    if (!corpo || d.getElementById('crmPainelTemplatesFicha')) return;
    var div = d.createElement('div');
    div.id = 'crmPainelTemplatesFicha';
    div.className = 'mb-3';
    div.innerHTML = '<label class="small fw-bold" for="crmPainelTemplateSelect">Template rápido (abre no Painel Multi-sessão para revisar)</label>'
      + '<div class="d-flex gap-2"><select id="crmPainelTemplateSelect" class="form-select">'
      + listaTemplates(null).map(function (t) {
        return '<option value="' + esc(t.id) + '">' + esc(t.etapa) + ' — ' + esc(t.titulo) + '</option>';
      }).join('')
      + '</select><button type="button" class="btn btn-success" id="crmPainelTemplateAbrir"><i class="bi bi-whatsapp"></i> Abrir</button></div>';
    corpo.appendChild(div);
    d.getElementById('crmPainelTemplateAbrir').addEventListener('click', function () {
      var id = (d.getElementById('novoLeadId') || {}).value;
      if (!id) {
        if (global.showToast) global.showToast('Salve o lead primeiro para usar o template.', 'warning');
        return;
      }
      abrirTemplateLead(id, d.getElementById('crmPainelTemplateSelect').value);
    });
  }

  var renderTimer = null;
  function renderAgendado() {
    if (renderTimer) return;
    renderTimer = setTimeout(function () { renderTimer = null; render(); }, 150);
  }

  function envolver(nome) {
    var original = global[nome];
    if (typeof original !== 'function' || original.__crmPainelConectado) return;
    var wrapped = function () {
      var resultado = original.apply(this, arguments);
      renderAgendado();
      return resultado;
    };
    wrapped.__crmPainelConectado = true;
    global[nome] = wrapped;
  }

  // Qualquer abertura pelo seletor ganha &prefer= do último WhatsApp do
  // lead quando conhecido (campo do lead ou localStorage).
  function envolverSeletor() {
    var original = global.crmAbrirSeletorWhatsApp;
    if (typeof original !== 'function' || original.__crmPainelConectado) return;
    var wrapped = function (dados) {
      dados = dados || {};
      if (!dados.prefer) {
        var lead = dados.leadId ? acharLead(dados.leadId) : acharLeadPorTelefone(dados.telefone);
        var prefer = preferDoLead(lead);
        if (prefer) dados = Object.assign({}, dados, { prefer: prefer });
      }
      return original.call(this, dados);
    };
    wrapped.__crmPainelConectado = true;
    global.crmAbrirSeletorWhatsApp = wrapped;
  }

  function init() {
    envolverSeletor();
    envolver('updateDashboard');
    envolver('renderLeads');
    envolver('renderPipeline');
    injetarTemplatesNaFicha();
    render();
    // A fila de 2h30 anda com o relógio mesmo sem recarregar os leads.
    setInterval(render, 5 * 60 * 1000);
  }

  var api = {
    STATUS_LEAD: STATUS_LEAD,
    statusCanonico: statusCanonico,
    campanhaDoLead: campanhaDoLead,
    funilDoDia: funilDoDia,
    filaFollowup: filaFollowup,
    retornos: retornos,
    formatarTempoParado: formatarTempoParado,
    listaTemplates: listaTemplates,
    textoTemplate: textoTemplate,
    relatorioCsv: relatorioCsv,
    preferDoLead: preferDoLead,
    lembrarUltimoWhatsApp: lembrarUltimoWhatsApp,
    abrirWhatsAppLead: abrirWhatsAppLead,
    abrirTemplateLead: abrirTemplateLead,
    mudarStatusLead: mudarStatusLead,
    definirDataRetorno: definirDataRetorno,
    exportarRelatorio: exportarRelatorio,
    render: render,
  };
  global.crmPainelConectado = api;
  function crmExportarRelatorioLeads() { return exportarRelatorio(); }
  global.crmExportarRelatorioLeads = crmExportarRelatorioLeads;
  function crmDefinirDataRetorno(id, valor) { return definirDataRetorno(id, valor); }
  global.crmDefinirDataRetorno = crmDefinirDataRetorno;
  function crmLembrarUltimoWhatsApp(leadOuTelefone, numero) {
    return lembrarUltimoWhatsApp(leadOuTelefone, numero);
  }
  global.crmLembrarUltimoWhatsApp = crmLembrarUltimoWhatsApp;

  if (doc()) {
    if (doc().readyState === 'loading') doc().addEventListener('DOMContentLoaded', init);
    else setTimeout(init, 0);
  }
})(typeof window !== 'undefined' ? window : globalThis);
