/* Melhorias 22/12/2026 — itens 3, 5, 6, 7 (1 = E2E de papéis; 2 = CSS;
   8 = crm-push.js; item 4 NÃO implementado por decisão do Leonardo).
   Regras duras: nada aqui apaga/mescla/escreve em lead/cliente (dry-run);
   chance e valor só com dado presente/confirmado — sem dado, "sem dado";
   só lê o que já está no escopo do usuário (window.leadsData/clients). */
(function (root, factory) {
  var api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.crmMelhorias = api;
})(typeof globalThis !== 'undefined' ? globalThis : null, function () {
  'use strict';

  var FINAL = /perdido|desistiu|perfil inv|convertido|implantado|vendido/i;
  var CODIGOS = ['SM1', 'OF1', 'LEAD1', 'SITE1'];
  var digitos = function (v) { return String(v == null ? '' : v).replace(/\D/g, ''); };
  var dataDe = function (v) {
    if (!v) return null;
    var d = v.toDate ? v.toDate() : new Date(String(v).length === 10 ? v + 'T12:00:00' : v);
    return isNaN(d) ? null : d;
  };
  var dia = function (d) { var x = new Date(d); x.setHours(0, 0, 0, 0); return x; };

  /* ---------- 6: origem estruturada com evidência ---------- */
  var CAMPOS_EVIDENCIA = [
    'codigoOrigem', 'campanha', 'codigoAnuncio', 'codigo', 'utmCampaign',
    'utmContent', 'origem', 'fonte', 'fonteVenda', 'etiquetas', 'labels',
    'primeiraMensagem', 'obs', 'observacoes', 'observacao',
  ];
  function extrairOrigem(lead) {
    var l = lead || {};
    // Já estruturado e válido: vale, com a própria evidência gravada.
    var estruturado = String(l.origemEstruturada || '').toUpperCase();
    if (CODIGOS.indexOf(estruturado) >= 0) {
      return { codigo: estruturado, evidencia: l.origemEvidencia || { campo: 'origemEstruturada', trecho: estruturado }, estado: 'estruturada' };
    }
    for (var i = 0; i < CAMPOS_EVIDENCIA.length; i++) {
      var campo = CAMPOS_EVIDENCIA[i];
      var valores = Array.isArray(l[campo]) ? l[campo] : [l[campo]];
      for (var j = 0; j < valores.length; j++) {
        var texto = String(valores[j] == null ? '' : valores[j]);
        var m = texto.toUpperCase().match(/\b(SM1|OF1|LEAD1|SITE1)\b/);
        if (m) {
          return {
            codigo: m[1],
            evidencia: { campo: campo, trecho: texto.slice(0, 120) },
            estado: 'com-evidencia',
          };
        }
      }
    }
    if (l.quiz && (l.quiz.codigo || l.quiz.origem)) {
      var q = String(l.quiz.codigo || l.quiz.origem).toUpperCase().match(/\b(SM1|OF1|LEAD1|SITE1)\b/);
      if (q) return { codigo: q[1], evidencia: { campo: 'quiz', trecho: String(l.quiz.codigo || l.quiz.origem).slice(0, 120) }, estado: 'com-evidencia' };
    }
    return { codigo: null, evidencia: null, estado: 'sem-evidencia' };
  }
  // Backfill SÓ dry-run: propõe patch onde há evidência; nunca escreve.
  function backfillOrigemDryRun(leads) {
    var propostas = [], semEvidencia = [], jaEstruturados = 0;
    (leads || []).forEach(function (l) {
      var o = extrairOrigem(l);
      if (o.estado === 'estruturada') { jaEstruturados++; return; }
      if (o.estado === 'sem-evidencia') { semEvidencia.push(l.id); return; }
      propostas.push({
        id: l.id, nome: l.nome || '',
        patch: { origemEstruturada: o.codigo, origemEvidencia: o.evidencia },
        acao: 'nenhuma (dry-run)',
      });
    });
    return { propostas: propostas, semEvidencia: semEvidencia, jaEstruturados: jaEstruturados, dryRun: true };
  }

  /* ---------- 3: fila inteligente de follow-up (regras transparentes) ---------- */
  function chanceLead(l) {
    var v = [l.probabilidadeFechamento, l.probabilidade, l.chance]
      .find(function (x) { return x !== undefined && x !== null && x !== '' && isFinite(Number(x)); });
    if (v === undefined) return null; // sem dado: não inventa chance
    var n = Number(v);
    return n > 1 ? Math.min(100, n) : Math.round(n * 100);
  }
  function filaFollowUp(leads, agora) {
    agora = agora || new Date();
    var hoje = dia(agora);
    var itens = (leads || [])
      .filter(function (l) { return !FINAL.test(String(l.status || '')); })
      .map(function (l) {
        var prazo = dataDe(l.proximaAcaoData || l.dataRetorno || l.followUpDate);
        var ultimo = dataDe(l.ultimoContato || l.updatedAt || l.abertura);
        var diasParado = ultimo ? Math.floor((hoje - dia(ultimo)) / 864e5) : null;
        var pontos = 0, motivos = [], faixa;
        if (prazo && dia(prazo) < hoje) {
          var atraso = Math.floor((hoje - dia(prazo)) / 864e5);
          pontos += 50 + Math.min(20, atraso * 2);
          motivos.push('retorno vencido há ' + atraso + 'd');
          faixa = 'vencido';
        } else if (prazo && dia(prazo).getTime() === hoje.getTime()) {
          pontos += 45; motivos.push('retorno hoje'); faixa = 'hoje';
        } else if (prazo && (dia(prazo) - hoje) / 864e5 <= 7) {
          pontos += 25; motivos.push('retorno em até 7d'); faixa = 'proximos-7d';
        } else if (!prazo) {
          pontos += 10; motivos.push('sem data de retorno'); faixa = 'sem-data';
        } else {
          faixa = 'futuro';
        }
        var status = String(l.status || '').toLowerCase();
        if (/negocia|proposta|documenta/.test(status)) { pontos += 20; motivos.push('em negociação/documentação'); }
        else if (/atendimento|contato|cad[êe]ncia/.test(status)) { pontos += 8; motivos.push('em atendimento'); }
        else if (/dispon|novo/.test(status)) { pontos += 12; motivos.push('ainda sem atendimento'); }
        if (diasParado !== null && diasParado >= 7) { pontos += 15; motivos.push('parado há ' + diasParado + 'd'); }
        else if (diasParado !== null && diasParado >= 3) { pontos += 6; motivos.push('parado há ' + diasParado + 'd'); }
        var chance = chanceLead(l);
        if (chance !== null) { pontos += Math.round(chance / 5); motivos.push('chance registrada ' + chance + '%'); }
        return {
          id: l.id, nome: l.nome || 'Sem nome', status: l.status || 'Novo',
          faixa: faixa, pontos: pontos, motivos: motivos,
          prazo: prazo ? prazo.toISOString().slice(0, 10) : null,
          diasParado: diasParado,
          chance: chance, // null = sem dado (exibir "sem dado", nunca estimar)
          responsavelId: l.responsavelId || l.vendedorId || null,
        };
      })
      .sort(function (a, b) {
        return b.pontos - a.pontos
          || String(a.prazo || '9999').localeCompare(String(b.prazo || '9999'))
          || a.nome.localeCompare(b.nome);
      });
    var faixas = { vencido: 0, hoje: 0, 'proximos-7d': 0, 'sem-data': 0, futuro: 0 };
    itens.forEach(function (i) { faixas[i.faixa]++; });
    return { itens: itens, faixas: faixas, regras: REGRAS_FILA };
  }
  var REGRAS_FILA = [
    'Retorno vencido: +50 (e +2 por dia de atraso, teto +20)',
    'Retorno hoje: +45 · em até 7 dias: +25 · sem data: +10',
    'Em negociação/documentação: +20 · sem atendimento: +12 · em atendimento: +8',
    'Parado há 7d+: +15 · parado há 3d+: +6',
    'Chance só entra se estiver registrada no lead (chance/5); sem registro, não estima',
  ];

  /* ---------- 5: qualidade da base (dry-run) ---------- */
  function telefoneValidoBR(v) {
    var d = digitos(v);
    if (d.startsWith('55') && d.length >= 12) d = d.slice(2);
    if (d.length !== 10 && d.length !== 11) return false;
    var ddd = Number(d.slice(0, 2));
    if (ddd < 11 || ddd > 99) return false;
    if (d.length === 11 && d[2] !== '9') return false;
    return true;
  }
  function chaveTelefone(v) {
    var d = digitos(v);
    if (d.startsWith('55') && d.length >= 12) d = d.slice(2);
    return d.length >= 10 ? d : '';
  }
  function qualidadeBase(leads, agora) {
    agora = agora || new Date();
    var hoje = dia(agora);
    var porTelefone = {}, porEmail = {}, porDocumento = {};
    var telefoneInvalido = [], origemSemEvidencia = [], parados = [], semResponsavel = [], semCidade = [];
    (leads || []).forEach(function (l) {
      var tel = chaveTelefone(l.telefoneNormalizado || l.telefone);
      if (tel) (porTelefone[tel] = porTelefone[tel] || []).push(l.id);
      var email = String(l.email || '').trim().toLowerCase();
      if (email) (porEmail[email] = porEmail[email] || []).push(l.id);
      var doc = digitos(l.cpf || l.cpf_cnpj || l.searchCpf);
      if (doc.length === 11 || doc.length === 14) (porDocumento[doc] = porDocumento[doc] || []).push(l.id);

      if (!telefoneValidoBR(l.telefoneNormalizado || l.telefone)) telefoneInvalido.push(l.id);
      if (extrairOrigem(l).estado === 'sem-evidencia') origemSemEvidencia.push(l.id);
      if (!l.responsavelId && !l.vendedorId) semResponsavel.push(l.id);
      if (!l.cidade) semCidade.push(l.id);
      if (!FINAL.test(String(l.status || ''))) {
        var ultimo = dataDe(l.ultimoContato || l.updatedAt || l.abertura);
        if (ultimo && Math.floor((hoje - dia(ultimo)) / 864e5) >= 7) parados.push(l.id);
      }
    });
    var grupos = function (mapa, tipo) {
      return Object.entries(mapa).filter(function (e) { return e[1].length > 1; })
        .map(function (e) { return { tipo: tipo, chave: e[0], ids: e[1], acao: 'nenhuma (dry-run)' }; });
    };
    var duplicados = grupos(porTelefone, 'telefone').concat(grupos(porEmail, 'email'), grupos(porDocumento, 'documento'));
    return {
      total: (leads || []).length,
      duplicados: duplicados,
      telefoneInvalido: telefoneInvalido,
      origemSemEvidencia: origemSemEvidencia,
      parados7d: parados,
      semResponsavel: semResponsavel,
      semCidade: semCidade,
      dryRun: true,
    };
  }

  /* ---------- 7: financeiro/comissão/custo Meta só com dado confirmado ---------- */
  function valorCliente(c) {
    var v = Number(c.valorComDescontoNum || c.valorComDesconto || c.valorSemDescontoNum || c.valorSemDesconto || 0);
    return isFinite(v) && v > 0 ? v : 0;
  }
  function resumoFinanceiro(entrada) {
    var e = entrada || {};
    var clients = e.clients || [], leads = e.leads || [];
    var gastos = e.gastosMeta || {}; // {SM1: valor} informado/importado, com fonte
    var pct = (e.comissaoPct === undefined || e.comissaoPct === null || e.comissaoPct === '')
      ? null : Number(e.comissaoPct);
    if (pct !== null && (!isFinite(pct) || pct < 0)) pct = null;

    var confirmados = clients.filter(function (c) {
      return /implantado|convertido|vendido/i.test(String(c.status || '')) && valorCliente(c) > 0;
    });
    var receitaConfirmada = confirmados.reduce(function (s, c) { return s + valorCliente(c); }, 0);
    var vidasConfirmadas = confirmados.reduce(function (s, c) { return s + (parseInt(c.qtdVidas, 10) || 0); }, 0);

    var porCodigo = {};
    CODIGOS.concat(['SEM_EVIDENCIA']).forEach(function (c) {
      porCodigo[c] = { codigo: c, leads: 0, vendasConfirmadas: 0, gastoMeta: null, custoPorLead: null, custoPorVenda: null, estado: 'sem dado de gasto' };
    });
    leads.forEach(function (l) {
      var codigo = extrairOrigem(l).codigo || 'SEM_EVIDENCIA';
      porCodigo[codigo].leads++;
    });
    confirmados.forEach(function (c) {
      var codigo = extrairOrigem(c).codigo || 'SEM_EVIDENCIA';
      porCodigo[codigo].vendasConfirmadas++;
    });
    Object.values(porCodigo).forEach(function (r) {
      var g = Number(gastos[r.codigo]);
      if (isFinite(g) && g > 0) {
        r.gastoMeta = g;
        r.estado = 'gasto informado';
        r.custoPorLead = r.leads ? g / r.leads : null;
        r.custoPorVenda = r.vendasConfirmadas ? g / r.vendasConfirmadas : null;
      }
    });

    return {
      vendasConfirmadas: confirmados.length,
      vidasConfirmadas: vidasConfirmadas,
      receitaConfirmada: receitaConfirmada,
      comissaoPct: pct,
      // Sem % confirmado, comissão é "sem dado" — nunca percentual inventado.
      comissaoEstimada: pct === null ? null : receitaConfirmada * (pct / 100),
      porCodigo: Object.values(porCodigo),
      observacao: 'Só Implantado/Convertido com valor entra; gasto Meta só o informado/importado.',
    };
  }

  var api = {
    CODIGOS: CODIGOS, REGRAS_FILA: REGRAS_FILA,
    extrairOrigem: extrairOrigem, backfillOrigemDryRun: backfillOrigemDryRun,
    chanceLead: chanceLead, filaFollowUp: filaFollowUp,
    telefoneValidoBR: telefoneValidoBR, qualidadeBase: qualidadeBase,
    resumoFinanceiro: resumoFinanceiro,
  };

  /* ---------- UI (só leitura do escopo já carregado) ---------- */
  if (typeof document !== 'undefined') {
    var esc = function (v) {
      return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
        return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
      });
    };
    var moeda = function (v) {
      return v === null || v === undefined ? 'sem dado'
        : Number(v).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
    };
    var leadsAtuais = function () { return (typeof window !== 'undefined' && window.leadsData) || []; };
    var clientsAtuais = function () { return (typeof window !== 'undefined' && window.clients) || []; };

    function renderFila() {
      var host = document.getElementById('crmFilaFollowUp');
      if (!host) return;
      var fila = filaFollowUp(leadsAtuais());
      var rotuloFaixa = { vencido: '🔴 vencido', hoje: '🟠 hoje', 'proximos-7d': '🟡 até 7d', 'sem-data': '⚪ sem data', futuro: '⚪ futuro' };
      var recolhida = false;
      try { recolhida = localStorage.getItem('crmFilaRecolhida') === '1'; } catch (e) {}
      host.innerHTML =
        '<div class="d-flex justify-content-between align-items-center flex-wrap gap-2">'
        + '<h6 class="fw-bold m-0">🎯 Fila de follow-up (prioridade explicada)</h6>'
        + '<span class="d-flex gap-2"><button type="button" class="btn btn-outline-secondary btn-sm" id="crmFilaToggle" aria-expanded="' + (!recolhida) + '">' + (recolhida ? 'Expandir' : 'Recolher') + '</button>'
        + '<button type="button" class="btn btn-outline-secondary btn-sm" id="crmFilaAtualizar">Atualizar</button></span></div>'
        + '<div id="crmFilaCorpo"' + (recolhida ? ' hidden' : '') + '>'
        + '<p class="small text-muted mt-2 mb-2">Vencidos: <strong>' + fila.faixas.vencido + '</strong> · Hoje: <strong>'
        + fila.faixas.hoje + '</strong> · Até 7d: <strong>' + fila.faixas['proximos-7d']
        + '</strong> · Sem data: <strong>' + fila.faixas['sem-data'] + '</strong>. '
        + 'Chance só aparece se estiver registrada no lead.</p>'
        + (fila.itens.length
          ? '<ol class="crm-fila-lista">' + fila.itens.slice(0, 10).map(function (i) {
            return '<li><button type="button" class="crm-fila-item" data-fila-lead="' + esc(i.id) + '">'
              + '<span class="crm-fila-nome">' + esc(i.nome) + '</span>'
              + '<span class="badge bg-light text-dark border">' + esc(rotuloFaixa[i.faixa]) + '</span>'
              + '<span class="small text-muted">' + esc(i.status)
              + (i.prazo ? ' · retorno ' + esc(i.prazo) : '')
              + ' · chance: ' + (i.chance === null ? 'sem dado' : i.chance + '%')
              + '</span><span class="small d-block text-muted">' + esc(i.motivos.join(' · ') || 'sem sinais') + '</span>'
              + '</button></li>';
          }).join('') + '</ol>'
          : '<p class="small text-muted mb-0">Nenhum lead aberto no seu escopo.</p>')
        + '<details class="small mt-2"><summary>Como a prioridade é calculada</summary><ul>'
        + REGRAS_FILA.map(function (r) { return '<li>' + esc(r) + '</li>'; }).join('') + '</ul></details></div>';
      var toggle = document.getElementById('crmFilaToggle');
      if (toggle) toggle.addEventListener('click', function () {
        var corpo = document.getElementById('crmFilaCorpo');
        var abrir = corpo && corpo.hidden;
        if (corpo) corpo.hidden = !abrir;
        toggle.textContent = abrir ? 'Recolher' : 'Expandir';
        toggle.setAttribute('aria-expanded', String(!!abrir));
        try { localStorage.setItem('crmFilaRecolhida', abrir ? '0' : '1'); } catch (e) {}
      });
      var btn = document.getElementById('crmFilaAtualizar');
      if (btn) btn.addEventListener('click', renderFila);
      host.querySelectorAll('[data-fila-lead]').forEach(function (b) {
        b.addEventListener('click', function () {
          if (typeof window.editarLead === 'function') window.editarLead(b.getAttribute('data-fila-lead'));
        });
      });
    }

    function renderQualidadeFinanceiro() {
      var host = document.getElementById('crmQualidadeFinanceiro');
      if (!host) return;
      var leads = leadsAtuais();
      var q = qualidadeBase(leads);
      var backfill = backfillOrigemDryRun(leads);
      var gastos = {};
      try { gastos = JSON.parse(localStorage.getItem('crmGastoMetaPorCodigo') || '{}'); } catch (e) { gastos = {}; }
      var pctEl = document.getElementById('anComissaoPct');
      var fin = resumoFinanceiro({
        clients: clientsAtuais(), leads: leads, gastosMeta: gastos,
        comissaoPct: pctEl && pctEl.value !== '' ? pctEl.value : null,
      });
      var linha = function (rotulo, valor) {
        return '<div class="col-6 col-md-3"><div class="crm-qualidade-card"><span>' + esc(rotulo)
          + '</span><strong>' + esc(valor) + '</strong></div></div>';
      };
      host.innerHTML =
        '<div class="d-flex justify-content-between align-items-center flex-wrap gap-2">'
        + '<h6 class="fw-bold m-0">🧹 Qualidade da base, origem e financeiro confirmado</h6>'
        + '<button type="button" class="btn btn-outline-secondary btn-sm" id="crmQualidadeAtualizar">Atualizar</button></div>'
        + '<p class="small text-muted mt-2">Somente leitura (dry-run): nada é apagado, mesclado ou gravado aqui. '
        + 'Base no seu escopo: <strong>' + q.total + ' lead(s)</strong>.</p>'
        + '<div class="row g-2">'
        + linha('Grupos duplicados', q.duplicados.length)
        + linha('Telefone inválido', q.telefoneInvalido.length)
        + linha('Origem sem evidência', q.origemSemEvidencia.length)
        + linha('Parados há 7d+', q.parados7d.length)
        + linha('Sem responsável', q.semResponsavel.length)
        + linha('Sem cidade', q.semCidade.length)
        + linha('Backfill origem (dry-run)', backfill.propostas.length + ' proposta(s)')
        + linha('Já estruturados', backfill.jaEstruturados)
        + '</div>'
        + (q.duplicados.length
          ? '<p class="small mt-2 mb-1"><strong>Duplicados (só relatório):</strong> '
            + q.duplicados.slice(0, 10).map(function (g) {
              return esc(g.tipo) + ' ' + esc(g.chave) + ' (' + g.ids.length + ' registros)';
            }).join(' · ') + '</p>'
          : '')
        + '<h6 class="fw-bold mt-3">Financeiro confirmado</h6>'
        + '<p class="small mb-1">Vendas confirmadas (Implantado/Convertido com valor): <strong>'
        + fin.vendasConfirmadas + '</strong> · Vidas: <strong>' + fin.vidasConfirmadas
        + '</strong> · Receita confirmada: <strong>' + moeda(fin.receitaConfirmada) + '</strong> · Comissão: <strong>'
        + (fin.comissaoEstimada === null ? 'sem dado (% não confirmado)' : moeda(fin.comissaoEstimada) + ' (' + fin.comissaoPct + '%)')
        + '</strong></p>'
        + '<div class="table-responsive"><table class="table table-sm align-middle mb-1"><thead><tr>'
        + '<th>Código</th><th>Leads</th><th>Vendas conf.</th><th>Gasto Meta</th><th>Custo/lead</th><th>Custo/venda</th>'
        + '</tr></thead><tbody>'
        + fin.porCodigo.map(function (r) {
          return '<tr><td><strong>' + esc(r.codigo) + '</strong></td><td>' + r.leads + '</td><td>'
            + r.vendasConfirmadas + '</td><td>' + moeda(r.gastoMeta) + '</td><td>' + moeda(r.custoPorLead)
            + '</td><td>' + moeda(r.custoPorVenda) + '</td></tr>';
        }).join('')
        + '</tbody></table></div>'
        + '<p class="small text-muted mb-0">' + esc(fin.observacao)
        + ' Gasto Meta vem do campo “Gasto Meta do período” acima (informado/importado).</p>';
      var btn = document.getElementById('crmQualidadeAtualizar');
      if (btn) btn.addEventListener('click', renderQualidadeFinanceiro);
    }

    function montar() {
      var leadsTab = document.getElementById('leadsTab');
      if (leadsTab && !document.getElementById('crmFilaFollowUp')) {
        var fila = document.createElement('section');
        fila.id = 'crmFilaFollowUp';
        fila.className = 'card card-custom mb-3';
        fila.setAttribute('aria-label', 'Fila inteligente de follow-up');
        var filtros = leadsTab.querySelector('.lead-filtros');
        if (filtros) filtros.after(fila); else leadsTab.prepend(fila);
      }
      var analises = document.getElementById('analisesTab');
      if (analises && !document.getElementById('crmQualidadeFinanceiro')) {
        var painel = document.createElement('section');
        painel.id = 'crmQualidadeFinanceiro';
        painel.className = 'card card-custom mb-4';
        painel.setAttribute('aria-label', 'Qualidade da base, origem e financeiro confirmado');
        analises.appendChild(painel);
      }
      renderFila();
      renderQualidadeFinanceiro();
    }
    api.renderFila = renderFila;
    api.renderQualidadeFinanceiro = renderQualidadeFinanceiro;
    api.montar = montar;
    if (document.readyState !== 'loading') montar();
    else document.addEventListener('DOMContentLoaded', montar);
    // loadAll é assíncrono: re-renderiza quando os dados do escopo mudam
    // (assinatura barata), sem polling de rede nem escrita.
    var assinatura = '';
    setInterval(function () {
      var atual = leadsAtuais().length + ':' + clientsAtuais().length + ':'
        + leadsAtuais().map(function (l) { return l.id + (l.status || '') + (l.dataRetorno || l.followUpDate || ''); }).join(',');
      if (atual !== assinatura) { assinatura = atual; montar(); }
    }, 1000);
    // Dados chegam async (loadAll): re-renderiza quando a aba abre.
    document.addEventListener('click', function (e) {
      var link = e.target.closest && e.target.closest('.sidebar .nav-link');
      if (link) setTimeout(montar, 350);
    });
  }

  return api;
});
