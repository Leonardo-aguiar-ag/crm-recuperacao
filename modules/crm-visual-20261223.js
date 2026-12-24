/* Visual 23/12/2026 (itens 3 e 6): avatar de inicial nos cards de lead e
   grafico simples do dashboard (leads por dia + vendas do mes), SVG/CSS
   proprio, sem biblioteca nova. Dados: somente os ja carregados no escopo
   do papel (quem chama passa as listas filtradas); nada e inventado. */
(function (window, document) {
  'use strict';

  const escapeHtml = value => String(value == null ? '' : value).replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[char]));

  // ---------- Avatar do lead (inicial, cor estavel) ----------
  function inicialNome(nome) {
    const limpo = String(nome || '').trim().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    const letra = limpo.match(/[A-Za-z0-9]/);
    return letra ? letra[0].toUpperCase() : '?';
  }
  // Hash estavel do nome+id: mesmo lead, mesma cor, em qualquer tela.
  function corAvatar(lead) {
    const base = `${String(lead?.nome || '').trim().toLowerCase()}|${String(lead?.id || '')}`;
    let hash = 0;
    for (let i = 0; i < base.length; i++) hash = (hash * 31 + base.charCodeAt(i)) >>> 0;
    const matiz = hash % 360;
    return `hsl(${matiz} 52% 40%)`;
  }
  function avatarHtml(lead, classe) {
    const inicial = inicialNome(lead?.nome);
    return `<span class="lead-avatar${classe ? ' ' + classe : ''}" style="background:${corAvatar(lead)}" aria-hidden="true">${escapeHtml(inicial)}</span>`;
  }

  // ---------- Serie de leads por dia ----------
  function chaveDiaLocal(data) {
    const d = data instanceof Date ? data : new Date(data);
    if (isNaN(d.getTime())) return '';
    const mes = String(d.getMonth() + 1).padStart(2, '0');
    const dia = String(d.getDate()).padStart(2, '0');
    return `${d.getFullYear()}-${mes}-${dia}`;
  }
  function serieLeadsPorDia(leads, dias, hoje) {
    const total = dias === 7 ? 7 : 14;
    const referencia = hoje ? new Date(hoje) : new Date();
    referencia.setHours(12, 0, 0, 0);
    const serie = [];
    const porDia = new Map();
    for (let i = total - 1; i >= 0; i--) {
      const d = new Date(referencia);
      d.setDate(d.getDate() - i);
      const chave = chaveDiaLocal(d);
      const item = { chave, rotulo: `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}`, total: 0 };
      serie.push(item);
      porDia.set(chave, item);
    }
    for (const lead of leads || []) {
      const abertura = lead?.abertura || lead?.createdAt;
      if (!abertura) continue;
      const item = porDia.get(chaveDiaLocal(abertura));
      if (item) item.total++;
    }
    return serie;
  }

  // ---------- Vendas do mes ----------
  function vendasDoMes(clientes, hoje, valorDe) {
    const referencia = hoje ? new Date(hoje) : new Date();
    const mesAtual = `${referencia.getFullYear()}-${String(referencia.getMonth() + 1).padStart(2, '0')}`;
    const doMes = (clientes || []).filter(cliente =>
      String(cliente?.data || '').slice(0, 7) === mesAtual && cliente?.status !== 'Desistiu');
    const implantadas = doMes.filter(cliente => cliente.status === 'Implantado');
    return {
      mes: mesAtual,
      vendas: doMes.length,
      implantadas: implantadas.length,
      vidas: implantadas.reduce((soma, cliente) => soma + (parseInt(cliente.qtdVidas, 10) || 0), 0),
      valor: doMes.reduce((soma, cliente) => soma + (valorDe ? Number(valorDe(cliente)) || 0 : 0), 0)
    };
  }

  // ---------- Render do grafico (SVG proprio) ----------
  const estado = { dias: 14, dados: null };

  function svgBarras(serie) {
    const largura = 560;
    const altura = 190;
    const base = 158;
    const maximo = Math.max(1, ...serie.map(item => item.total));
    const passo = largura / serie.length;
    const larguraBarra = Math.min(34, passo * 0.62);
    const barras = serie.map((item, indice) => {
      const alturaBarra = Math.round((item.total / maximo) * 118);
      const x = Math.round(indice * passo + (passo - larguraBarra) / 2);
      const y = base - alturaBarra;
      const hoje = indice === serie.length - 1;
      return `<g>
        <rect class="grafico-barra${hoje ? ' grafico-barra-hoje' : ''}" x="${x}" y="${y}" width="${Math.round(larguraBarra)}" height="${alturaBarra}" rx="5"><title>${item.rotulo}: ${item.total} lead(s)</title></rect>
        <text class="grafico-valor" x="${Math.round(indice * passo + passo / 2)}" y="${y - 6}" text-anchor="middle">${item.total}</text>
        <text class="grafico-rotulo" x="${Math.round(indice * passo + passo / 2)}" y="${base + 18}" text-anchor="middle">${item.rotulo}</text>
      </g>`;
    }).join('');
    return `<svg class="grafico-leads-dia" viewBox="0 0 ${largura} ${altura}" role="img" aria-label="Leads por dia nos últimos ${serie.length} dias">${barras}<line class="grafico-eixo" x1="0" y1="${base}" x2="${largura}" y2="${base}"/></svg>`;
  }

  function formatarMoeda(valor) {
    return Number(valor || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  }

  function renderGrafico(dados) {
    if (dados) estado.dados = dados;
    const alvo = document.getElementById('graficoLeadsDia');
    const alvoVendas = document.getElementById('graficoVendasMes');
    if (!alvo || !estado.dados) return;
    const { leads, clientes, valorDe, recorte } = estado.dados;
    const serie = serieLeadsPorDia(leads, estado.dias);
    const totalPeriodo = serie.reduce((soma, item) => soma + item.total, 0);
    alvo.innerHTML = svgBarras(serie)
      + `<p class="grafico-legenda">${totalPeriodo} lead(s) nos últimos ${estado.dias} dias (data de abertura)`
      + `${recorte ? ` · ${escapeHtml(recorte)}` : ''}.</p>`;
    document.querySelectorAll('[data-grafico-dias]').forEach(botao => {
      const ativo = Number(botao.dataset.graficoDias) === estado.dias;
      botao.classList.toggle('active', ativo);
      botao.setAttribute('aria-pressed', String(ativo));
    });
    if (alvoVendas) {
      const vendas = vendasDoMes(clientes, null, valorDe);
      const nomeMes = new Date().toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' });
      alvoVendas.innerHTML = `
        <div class="vendas-mes-numero">${vendas.vendas}</div>
        <div class="vendas-mes-rotulo">venda(s) em ${escapeHtml(nomeMes)}</div>
        <div class="vendas-mes-detalhe">${formatarMoeda(vendas.valor)} processado · ${vendas.implantadas} implantada(s) · ${vendas.vidas} vida(s)</div>
        <p class="grafico-legenda">Propostas não desistidas com data no mês atual${recorte ? ` · ${escapeHtml(recorte)}` : ''}.</p>`;
    }
  }

  function setDias(dias) {
    estado.dias = dias === 7 ? 7 : 14;
    renderGrafico();
  }

  // ---------- 1) Arrastar card por toque (mouse ja tem HTML5 drag) ----------
  // Toque longo (350ms) no card ativa o arrasto; soltar sobre a coluna
  // chama aoSoltar(id, coluna), que usa a mesma regra do menu Mover.
  // Sem toque longo, o gesto continua rolando o funil normalmente.
  function ativarArrastarToque(container, aoSoltar) {
    if (!container || container.dataset.arrastarToque) return;
    container.dataset.arrastarToque = '1';
    let timer = null;
    let arrasto = null;

    function limpar() {
      clearTimeout(timer);
      timer = null;
      if (arrasto) {
        arrasto.clone.remove();
        container.querySelectorAll('.lead-col-alvo').forEach(col => col.classList.remove('lead-col-alvo'));
        arrasto = null;
      }
    }
    container.addEventListener('pointerdown', event => {
      if (event.pointerType === 'mouse') return;
      const card = event.target.closest('.lead-card[data-lead-id]');
      if (!card || event.target.closest('button,select,input,a,label')) return;
      const inicioX = event.clientX;
      const inicioY = event.clientY;
      timer = setTimeout(() => {
        const rect = card.getBoundingClientRect();
        const clone = card.cloneNode(true);
        clone.classList.add('lead-card-arrastando');
        clone.style.width = rect.width + 'px';
        clone.style.left = rect.left + 'px';
        clone.style.top = rect.top + 'px';
        document.body.appendChild(clone);
        arrasto = { id: card.dataset.leadId, clone, dx: inicioX - rect.left, dy: inicioY - rect.top, coluna: null };
        if (navigator.vibrate) navigator.vibrate(30);
      }, 350);
      const cancelarSeMover = move => {
        if (!arrasto && (Math.abs(move.clientX - inicioX) > 12 || Math.abs(move.clientY - inicioY) > 12)) {
          clearTimeout(timer);
          timer = null;
          container.removeEventListener('pointermove', cancelarSeMover);
        }
      };
      container.addEventListener('pointermove', cancelarSeMover);
      setTimeout(() => container.removeEventListener('pointermove', cancelarSeMover), 400);
    });
    container.addEventListener('pointermove', event => {
      if (!arrasto) return;
      event.preventDefault();
      arrasto.clone.style.left = (event.clientX - arrasto.dx) + 'px';
      arrasto.clone.style.top = (event.clientY - arrasto.dy) + 'px';
      arrasto.clone.style.display = 'none';
      const abaixo = document.elementFromPoint(event.clientX, event.clientY);
      arrasto.clone.style.display = '';
      const coluna = abaixo && abaixo.closest ? abaixo.closest('.lead-col[data-coluna]') : null;
      container.querySelectorAll('.lead-col-alvo').forEach(col => col.classList.toggle('lead-col-alvo', col === coluna));
      arrasto.coluna = coluna ? coluna.dataset.coluna : null;
    }, { passive: false });
    container.addEventListener('pointerup', () => {
      const soltar = arrasto && arrasto.coluna ? { id: arrasto.id, coluna: arrasto.coluna } : null;
      limpar();
      if (soltar && aoSoltar) aoSoltar(soltar.id, soltar.coluna);
    });
    container.addEventListener('pointercancel', limpar);
  }

  // ---------- 2) Aviso sonoro + destaque de lead novo ----------
  const CHAVE_SOM = 'crmAvisoLeadNovoSom';
  let usuarioInteragiu = false;
  let contextoAudio = null;
  function somAtivo() {
    try { return window.localStorage?.getItem(CHAVE_SOM) !== 'off'; } catch (_) { return true; }
  }
  function atualizarBotaoSom() {
    const botao = document.getElementById('btnAvisoLeadNovo');
    if (!botao) return;
    const ativo = somAtivo();
    botao.setAttribute('aria-pressed', String(ativo));
    botao.title = ativo ? 'Aviso sonoro de lead novo ligado — clique para silenciar'
      : 'Aviso sonoro de lead novo silenciado — clique para ligar';
    const icone = botao.querySelector('i');
    if (icone) icone.className = ativo ? 'bi bi-volume-up-fill' : 'bi bi-volume-mute-fill';
  }
  function alternarAvisoLeadNovo() {
    try { window.localStorage?.setItem(CHAVE_SOM, somAtivo() ? 'off' : 'on'); } catch (_) {}
    atualizarBotaoSom();
    if (somAtivo()) tocarAviso();
  }
  function tocarAviso() {
    // Navegador so libera audio apos interacao: sem interacao, so visual.
    if (!somAtivo() || !usuarioInteragiu) return false;
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return false;
      contextoAudio = contextoAudio || new AudioCtx();
      if (contextoAudio.state === 'suspended') contextoAudio.resume();
      [880, 1174].forEach((frequencia, indice) => {
        const oscilador = contextoAudio.createOscillator();
        const ganho = contextoAudio.createGain();
        const inicio = contextoAudio.currentTime + indice * 0.16;
        oscilador.frequency.value = frequencia;
        ganho.gain.setValueAtTime(0.0001, inicio);
        ganho.gain.exponentialRampToValueAtTime(0.12, inicio + 0.02);
        ganho.gain.exponentialRampToValueAtTime(0.0001, inicio + 0.14);
        oscilador.connect(ganho).connect(contextoAudio.destination);
        oscilador.start(inicio);
        oscilador.stop(inicio + 0.15);
      });
      return true;
    } catch (_) { return false; }
  }
  function destacarLeads(ids, tentativas) {
    const restantes = [];
    (ids || []).forEach(id => {
      const alvos = document.querySelectorAll(`[data-lead-id="${CSS.escape(String(id))}"]`);
      if (!alvos.length) { restantes.push(id); return; }
      alvos.forEach(alvo => {
        alvo.classList.add('lead-novo-destaque');
        setTimeout(() => alvo.classList.remove('lead-novo-destaque'), 12000);
      });
    });
    if (restantes.length && (tentativas || 0) < 5) {
      setTimeout(() => destacarLeads(restantes, (tentativas || 0) + 1), 600);
    }
  }
  function avisarLeadNovo(novos, texto) {
    const lista = novos || [];
    if (!lista.length) return;
    const primeiro = lista[0];
    const mensagem = texto || `Lead novo: ${primeiro.nome || 'sem nome'}${primeiro.cidade ? ' · ' + primeiro.cidade : ''}${lista.length > 1 ? ` (+${lista.length - 1})` : ''}`;
    if (window.showToast) window.showToast(mensagem, 'success', 8000);
    tocarAviso();
    destacarLeads(lista.map(lead => lead.id));
  }
  if (document.addEventListener) {
    const marcarInteracao = () => { usuarioInteragiu = true; };
    document.addEventListener('pointerdown', marcarInteracao, { once: true });
    document.addEventListener('keydown', marcarInteracao, { once: true });
    document.addEventListener('DOMContentLoaded', atualizarBotaoSom);
  }

  // ---------- 3) Linha do tempo do lead (dados reais) ----------
  function montarTimelineLead(lead, contexto) {
    const { tarefas, clientes } = contexto || {};
    const eventos = [];
    const adicionar = (tipo, icone, titulo, desc, data) => {
      if (data) eventos.push({ tipo, icone, titulo, desc: desc || '', data: String(data) });
    };
    adicionar('criacao', 'bi-star-fill', 'Lead criado',
      `Status inicial: ${(lead.historicoStatus && lead.historicoStatus[0]?.para) || lead.status || 'Novo'}`,
      lead.abertura || lead.createdAt);
    if (lead.origin && lead.data_importacao) {
      adicionar('importacao', 'bi-cloud-upload', 'Importado via CSV',
        `Origem: ${lead.origin}`, lead.data_importacao);
    }
    (lead.historicoStatus || []).slice(1).forEach(item => {
      adicionar('status', 'bi-arrow-left-right',
        `Status: ${item.de || '-'} → ${item.para || '-'}`,
        item.motivo ? `Motivo: ${item.motivo}` : '', item.em);
    });
    if (lead.obs) {
      adicionar('nota', 'bi-sticky', 'Observação', lead.obs, lead.updatedAt || lead.abertura);
    }
    (tarefas || []).filter(tarefa => tarefa.leadId === lead.id).forEach(tarefa => {
      adicionar('tarefa', tarefa.concluida ? 'bi-check-circle-fill' : 'bi-circle',
        `Tarefa: ${tarefa.titulo || '-'}`,
        `${tarefa.tipo || 'Tarefa'} · ${tarefa.concluida ? 'Concluída' : 'Pendente'}${tarefa.data ? ' · vence ' + String(tarefa.data).slice(0, 10).split('-').reverse().join('/') : ''}`,
        tarefa.createdAt || tarefa.data);
    });
    (clientes || []).forEach(cliente => {
      adicionar('proposta', 'bi-file-earmark-text',
        `Proposta ${cliente.numeroProposta || ''}`.trim(),
        `${cliente.planoEscolhido || cliente.modalidadePlano || 'Plano não informado'} · ${cliente.status || '-'}`,
        cliente.data || cliente.createdAt);
      (cliente.interacoes || []).forEach(interacao => {
        adicionar('interacao', 'bi-chat-dots',
          `${interacao.tipo || 'Interação'}: ${interacao.desc || ''}`.trim(),
          `Cliente: ${cliente.nomeTitular || '-'}`, interacao.data);
      });
    });
    const retorno = String(lead.dataRetorno || lead.followUpDate || '').slice(0, 10);
    if (retorno) {
      adicionar('retorno', 'bi-calendar-check', 'Retorno marcado',
        `Para ${retorno.split('-').reverse().join('/')}`, retorno + 'T12:00:00');
    }
    if (lead.ultimoContato && lead.ultimoContato !== lead.abertura) {
      adicionar('contato', 'bi-telephone', 'Último contato registrado', '', lead.ultimoContato);
    }
    return eventos.sort((a, b) => b.data.localeCompare(a.data));
  }

  // ---------- 4) Campanha/origem p/ filtro do dashboard ----------
  const CAMPANHAS_DASHBOARD = ['SM1', 'OF1', 'LEAD1', 'SITE1', 'RMKT1', 'Google', 'Site Hapvida', 'Orgânico/sem código'];
  function classificarCampanha(registro, codigo, rotuloOrigem) {
    const cod = String(codigo || '').toUpperCase();
    if (CAMPANHAS_DASHBOARD.includes(cod)) return cod;
    const texto = `${rotuloOrigem || ''} ${registro?.origem || ''} ${registro?.fonte || ''} ${registro?.fonteVenda || ''}`.toLowerCase();
    if (/google/.test(texto)) return 'Google';
    if (/site/.test(texto)) return 'Site Hapvida';
    return 'Orgânico/sem código';
  }

  // ---------- 5) CSV de leads filtrados (sem CPF/e-mail) ----------
  const CAMPOS_EXPORTACAO_LEADS = ['nome', 'telefone', 'cidade', 'uf', 'status', 'campanha',
    'origem', 'abertura', 'ultimo_contato', 'data_retorno'];
  function celulaCsv(valor) {
    let texto = String(valor == null ? '' : valor);
    if (/^[=+\-@]/.test(texto)) texto = "'" + texto; // anti formula injection
    return '"' + texto.replace(/"/g, '""') + '"';
  }
  function csvLeadsFiltrados(linhas) {
    const cabecalho = CAMPOS_EXPORTACAO_LEADS.join(';');
    const corpo = (linhas || []).map(linha =>
      CAMPOS_EXPORTACAO_LEADS.map(campo => celulaCsv(linha[campo])).join(';'));
    return [cabecalho, ...corpo].join('\r\n');
  }

  // ---------- 6) Retorno do lead ----------
  function estadoRetorno(lead, hoje) {
    const data = String(lead?.dataRetorno || lead?.followUpDate || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(data)) return null;
    const referencia = hoje || chaveDiaLocal(new Date());
    return {
      data,
      rotulo: data.split('-').reverse().join('/'),
      estado: data < referencia ? 'atrasado' : data === referencia ? 'hoje' : 'futuro'
    };
  }

  window.crmVisual = {
    inicialNome,
    corAvatar,
    avatarHtml,
    serieLeadsPorDia,
    vendasDoMes,
    svgBarras,
    renderGrafico,
    setDias,
    ativarArrastarToque,
    somAtivo,
    alternarAvisoLeadNovo,
    atualizarBotaoSom,
    tocarAviso,
    avisarLeadNovo,
    montarTimelineLead,
    CAMPANHAS_DASHBOARD,
    classificarCampanha,
    CAMPOS_EXPORTACAO_LEADS,
    csvLeadsFiltrados,
    estadoRetorno
  };
})(window, document);
