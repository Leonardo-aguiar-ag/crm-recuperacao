/* Inspirações aprovadas 23/12/2026 ("pode fazer tudo"):
   1) Fila "Precisa de você agora" no topo do dashboard;
   2) Conversão por campanha/origem + motivos de Perfil Inválido;
   3) Temperatura do card no funil (tempo sem contato);
   4) Campos de triagem na ficha (para quem / idades / vidas / CNPJ-CAEPF);
   5) Score simples e transparente do lead.
   Somente dados já carregados no escopo do papel (quem chama passa as
   listas); nada é inventado e o score não promete fechamento. */
(function (window, document) {
  'use strict';

  function escapeHtml(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, char => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[char]));
  }

  const CAMPANHAS = ['SM1', 'OF1', 'LEAD1', 'SITE1', 'RMKT1', 'Google', 'Site Hapvida', 'Orgânico/sem código'];
  const COLUNAS_FINAIS = ['Convertido', 'Perfil Inválido'];

  function colunaLead(status) {
    const st = String(status || 'Novo').trim();
    if (['Novo', 'Disponível', 'Disponíveis', ''].includes(st)) return 'Disponíveis';
    if (['Em Atendimento', 'Em contato', 'Em Cadência', 'Contato'].includes(st)) return 'Em Atendimento';
    if (['Em Negociação', 'Proposta enviada', 'Em análise', 'Documentação pendente', 'Negociação'].includes(st)) return 'Em Negociação';
    if (['Perfil Inválido', 'Perdido', 'Desistiu'].includes(st)) return 'Perfil Inválido';
    if (['Convertido', 'Implantado', 'Vendido'].includes(st)) return 'Convertido';
    return 'Em Atendimento';
  }

  function chaveDia(data) {
    const d = data instanceof Date ? data : new Date(data);
    if (isNaN(d.getTime())) return '';
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  // Dias sem contato: último contato registrado; sem ele, a abertura.
  function diasSemContato(lead, hoje) {
    const ref = lead?.ultimoContato || lead?.abertura || lead?.createdAt;
    if (!ref) return null;
    const d = new Date(ref);
    if (isNaN(d.getTime())) return null;
    const referencia = hoje ? new Date(hoje) : new Date();
    referencia.setHours(0, 0, 0, 0);
    const diaRef = new Date(d); diaRef.setHours(0, 0, 0, 0);
    return Math.max(0, Math.floor((referencia - diaRef) / 86400000));
  }

  // ---------- 3) Temperatura do card ----------
  function temperaturaLead(lead, hoje) {
    const coluna = colunaLead(lead?.status);
    if (COLUNAS_FINAIS.includes(coluna)) {
      return { classe: 'temp-neutra', rotulo: coluna, dias: diasSemContato(lead, hoje) };
    }
    const dias = diasSemContato(lead, hoje);
    if (dias === null) return { classe: 'temp-sem-data', rotulo: 'Sem data de contato', dias: null };
    if (dias <= 2) return { classe: 'temp-recente', rotulo: dias === 0 ? 'Contato hoje' : `Contato há ${dias} dia(s)`, dias };
    if (dias <= 7) return { classe: 'temp-esfriando', rotulo: `Esfriando · ${dias} dias sem contato`, dias };
    return { classe: 'temp-parado', rotulo: `Parado · ${dias} dias sem contato`, dias };
  }
  function legendaTemperaturaHtml() {
    return `<div class="temp-legenda" role="note" aria-label="Legenda da temperatura dos cards">
      <span class="temp-legenda-titulo"><i class="bi bi-thermometer-half"></i> Temperatura pelo tempo sem contato:</span>
      <span><i class="temp-ponto temp-recente"></i> Verde · até 2 dias (recente)</span>
      <span><i class="temp-ponto temp-esfriando"></i> Amarelo · 3 a 7 dias (esfriando)</span>
      <span><i class="temp-ponto temp-parado"></i> Vermelho · mais de 7 dias (parado)</span>
      <span><i class="temp-ponto temp-sem-data"></i> Cinza · sem data ou finalizado</span>
    </div>`;
  }

  // ---------- 4) Triagem (para quem / idades / vidas / documento) ----------
  const PARA_QUEM_OPCOES = ['Só eu', 'Família', 'Empresa'];
  function paraQuemLead(lead) {
    const bruto = String(lead?.paraQuem || lead?.quiz?.paraQuem || '').trim();
    if (!bruto) return '';
    const norm = bruto.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    if (/empresa|cnpj|mei|pj/.test(norm)) return 'Empresa';
    if (/familia|espos|marid|filh|conjuge|dependente/.test(norm)) return 'Família';
    if (/so eu|somente eu|individual|para mim/.test(norm)) return 'Só eu';
    return PARA_QUEM_OPCOES.includes(bruto) ? bruto : '';
  }
  function idadesLead(lead) {
    return String(lead?.idades || lead?.quiz?.idades || '').trim();
  }
  function vidasLead(lead) {
    const n = parseInt(lead?.qtdVidas, 10);
    if (Number.isFinite(n) && n > 0) return n;
    const idades = idadesLead(lead).match(/\d{1,3}/g);
    return idades ? idades.length : null;
  }
  function documentoEmpresaLead(lead) {
    const digitos = String(lead?.documentoEmpresa || lead?.cnpj || '').replace(/\D/g, '');
    if (!digitos) return null;
    const tipo = String(lead?.tipoDocumentoEmpresa || 'CNPJ').toUpperCase() === 'CAEPF' ? 'CAEPF' : 'CNPJ';
    return { tipo, digitos, formatado: formatarDocumentoEmpresa(digitos) };
  }
  function formatarDocumentoEmpresa(valor) {
    const d = String(valor || '').replace(/\D/g, '').slice(0, 14);
    if (d.length <= 2) return d;
    if (d.length <= 5) return `${d.slice(0, 2)}.${d.slice(2)}`;
    if (d.length <= 8) return `${d.slice(0, 2)}.${d.slice(2, 5)}.${d.slice(5)}`;
    if (d.length <= 12) return `${d.slice(0, 2)}.${d.slice(2, 5)}.${d.slice(5, 8)}/${d.slice(8)}`;
    return `${d.slice(0, 2)}.${d.slice(2, 5)}.${d.slice(5, 8)}/${d.slice(8, 12)}-${d.slice(12)}`;
  }
  // Linha curta de triagem para card/ficha; vazia quando nada foi informado.
  function triagemResumo(lead) {
    const partes = [];
    const paraQuem = paraQuemLead(lead);
    if (paraQuem) partes.push(paraQuem);
    const vidas = vidasLead(lead);
    if (vidas) partes.push(`${vidas} vida(s)`);
    const idades = idadesLead(lead);
    if (idades) partes.push(`idades: ${idades}`);
    const doc = documentoEmpresaLead(lead);
    if (doc) partes.push(`${doc.tipo} ${doc.formatado}`);
    return partes.join(' · ');
  }
  function triagemHtml(lead) {
    const resumo = triagemResumo(lead);
    if (!resumo) return '';
    return `<div class="p-detail lead-triagem"><span title="Triagem"><i class="bi bi-people"></i> ${escapeHtml(resumo)}</span></div>`;
  }

  // ---------- 5) Score transparente (0–100, sem prometer fechamento) ----------
  // respondeu 25 · triagem completa 25 · proposta enviada 25 ·
  // retorno marcado 15 · contato recente 10. Cada ponto tem motivo visível.
  function scoreLead(lead, contexto) {
    const { temProposta, hoje } = contexto || {};
    const coluna = colunaLead(lead?.status);
    const motivos = [];
    let total = 0;
    const somar = (pontos, rotulo, ok) => {
      if (ok) total += pontos;
      motivos.push({ pontos: ok ? pontos : 0, maximo: pontos, rotulo, ok: !!ok });
    };

    const respondeu = ['Em Atendimento', 'Em Negociação', 'Convertido'].includes(coluna)
      || (Array.isArray(lead?.historicoStatus) && lead.historicoStatus.length > 1);
    somar(25, respondeu ? 'Respondeu / avançou no atendimento' : 'Ainda não respondeu', respondeu);

    const temCidade = !!(String(lead?.cidade || '').trim() && String(lead?.uf || '').trim());
    const temParaQuem = !!paraQuemLead(lead);
    const temIdades = !!(idadesLead(lead) || vidasLead(lead));
    const triagemPontos = (temCidade ? 10 : 0) + (temParaQuem ? 5 : 0) + (temIdades ? 10 : 0);
    total += triagemPontos;
    const faltam = [!temCidade && 'cidade/UF', !temParaQuem && 'para quem é', !temIdades && 'idades/vidas'].filter(Boolean);
    motivos.push({
      pontos: triagemPontos, maximo: 25, ok: triagemPontos === 25,
      rotulo: triagemPontos === 25 ? 'Triagem completa (cidade/UF, para quem, idades)'
        : `Triagem parcial${faltam.length ? ' — falta ' + faltam.join(', ') : ''}`
    });

    const proposta = !!temProposta || coluna === 'Em Negociação' || coluna === 'Convertido';
    somar(25, proposta ? 'Proposta enviada / em negociação' : 'Sem proposta ainda', proposta);

    const retorno = String(lead?.dataRetorno || lead?.followUpDate || '').slice(0, 10);
    const temRetorno = /^\d{4}-\d{2}-\d{2}$/.test(retorno) && !COLUNAS_FINAIS.includes(coluna);
    somar(15, temRetorno ? `Retorno marcado para ${retorno.split('-').reverse().join('/')}` : 'Sem retorno marcado', temRetorno);

    const dias = diasSemContato(lead, hoje);
    const recentePontos = dias === null ? 0 : dias <= 2 ? 10 : dias <= 7 ? 6 : dias <= 15 ? 3 : 0;
    total += recentePontos;
    motivos.push({
      pontos: recentePontos, maximo: 10, ok: recentePontos === 10,
      rotulo: dias === null ? 'Sem data de contato registrada'
        : dias === 0 ? 'Contato hoje' : `${dias} dia(s) sem contato`
    });

    const nivel = total >= 70 ? 'Alto' : total >= 40 ? 'Médio' : 'Baixo';
    const explicacao = motivos.map(m => `${m.rotulo} (+${m.pontos})`).join(' · ');
    return { total, nivel, motivos, explicacao, diasSemContato: dias, coluna };
  }
  function scoreChipHtml(lead, contexto) {
    const score = scoreLead(lead, contexto);
    const classe = score.total >= 70 ? 'score-alto' : score.total >= 40 ? 'score-medio' : 'score-baixo';
    return `<span class="lead-score ${classe}" title="Score ${score.total}/100 — ${escapeHtml(score.explicacao)}. Score é só organização da fila, não promete fechamento."><i class="bi bi-speedometer2"></i> Score ${score.total}</span>`;
  }
  function scoreDetalheHtml(lead, contexto) {
    const score = scoreLead(lead, contexto);
    const linhas = score.motivos.map(m =>
      `<li class="${m.ok ? 'score-ok' : 'score-falta'}"><span>${m.ok ? '✓' : '○'} ${escapeHtml(m.rotulo)}</span><strong>+${m.pontos}/${m.maximo}</strong></li>`).join('');
    return `<div class="score-detalhe">
      <div class="score-detalhe-cabecalho"><strong>Score do lead: ${score.total}/100 (${score.nivel})</strong>
      <span>Organiza a fila “Precisa de você agora”; não promete fechamento.</span></div>
      <ul>${linhas}</ul></div>`;
  }

  // ---------- 1) Fila "Precisa de você agora" ----------
  function montarFila(leads, opcoes) {
    const { hoje, temPropostaDe } = opcoes || {};
    const hojeChave = chaveDia(hoje || new Date());
    const itens = [];
    for (const lead of leads || []) {
      const coluna = colunaLead(lead?.status);
      if (COLUNAS_FINAIS.includes(coluna)) continue;
      const temProposta = temPropostaDe ? !!temPropostaDe(lead) : false;
      const score = scoreLead(lead, { temProposta, hoje });
      const dias = score.diasSemContato;
      const retorno = String(lead?.dataRetorno || lead?.followUpDate || '').slice(0, 10);
      const retornoValido = /^\d{4}-\d{2}-\d{2}$/.test(retorno);
      let categoria = null;
      let urgencia = 0;
      let motivo = '';
      if (retornoValido && retorno < hojeChave) {
        const atraso = Math.max(1, Math.floor((new Date(hojeChave) - new Date(retorno)) / 86400000));
        categoria = 'retorno-atrasado';
        urgencia = 400 + Math.min(atraso, 30) * 2 + score.total;
        motivo = `Retorno atrasado há ${atraso} dia(s) (${retorno.split('-').reverse().join('/')})`;
      } else if (retornoValido && retorno === hojeChave) {
        categoria = 'retorno-hoje';
        urgencia = 350 + score.total;
        motivo = 'Retorno marcado para hoje';
      } else if (temProposta || coluna === 'Em Negociação') {
        categoria = 'proposta-aguardando';
        urgencia = 300 + score.total + Math.min(dias || 0, 15);
        motivo = dias ? `Proposta aguardando · ${dias} dia(s) sem contato` : 'Proposta aguardando retorno do cliente';
      } else if (coluna === 'Disponíveis') {
        categoria = 'novo-sem-contato';
        urgencia = 360 + score.total + Math.min(dias || 0, 15);
        motivo = dias ? `Lead novo sem atendimento há ${dias} dia(s)` : 'Lead novo aguardando primeiro contato';
      } else if (dias !== null && dias >= 3) {
        categoria = 'parado';
        urgencia = 200 + score.total + Math.min(dias, 30);
        motivo = `Parado há ${dias} dias sem contato`;
      }
      if (categoria) itens.push({ lead, categoria, urgencia, motivo, score, dias });
    }
    return itens.sort((a, b) => b.urgencia - a.urgencia
      || String(a.lead.abertura || '').localeCompare(String(b.lead.abertura || '')));
  }

  const ROTULOS_CATEGORIA = {
    'retorno-atrasado': 'Retorno atrasado',
    'retorno-hoje': 'Retorno hoje',
    'novo-sem-contato': 'Novo sem contato',
    'proposta-aguardando': 'Proposta aguardando',
    'parado': 'Parado sem contato'
  };
  let filaExpandida = false;
  function renderFila(dados) {
    const alvo = document.getElementById('filaPrecisaVoce');
    if (!alvo) return;
    const { leads, temPropostaDe, campanhaDe, avatarHtml, recorte } = dados || {};
    const fila = montarFila(leads, { temPropostaDe });
    if (!fila.length) {
      alvo.innerHTML = `<div class="fila-vazia"><i class="bi bi-check-circle-fill"></i>
        <div><strong>Nada pendente agora.</strong><span>Sem retorno vencido/de hoje, lead novo sem contato, proposta aguardando ou lead parado há 3+ dias${recorte ? ` (${escapeHtml(recorte)})` : ''}.</span></div></div>`;
      return;
    }
    const limite = filaExpandida ? 50 : 8;
    const visiveis = fila.slice(0, limite);
    const contagens = {};
    fila.forEach(item => { contagens[item.categoria] = (contagens[item.categoria] || 0) + 1; });
    const resumo = Object.keys(ROTULOS_CATEGORIA)
      .filter(c => contagens[c])
      .map(c => `<span class="fila-resumo-item fila-cat-${c}">${ROTULOS_CATEGORIA[c]}: <strong>${contagens[c]}</strong></span>`)
      .join('');
    const linhas = visiveis.map(item => {
      const lead = item.lead;
      const temp = temperaturaLead(lead);
      const cidade = [lead.cidade, lead.uf].filter(Boolean).join(' · ');
      const campanha = campanhaDe ? campanhaDe(lead) : '';
      const triagem = triagemResumo(lead);
      return `<div class="fila-item fila-cat-${item.categoria}" data-lead-id="${escapeHtml(lead.id)}" role="button" tabindex="0"
          onclick="editarLead('${escapeHtml(lead.id)}')" onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();editarLead('${escapeHtml(lead.id)}')}"
          title="Abrir a ficha do lead">
        ${avatarHtml ? avatarHtml(lead) : ''}
        <div class="fila-item-textos">
          <div class="fila-item-nome">${escapeHtml(lead.nome || 'Sem nome')}
            <span class="fila-categoria">${ROTULOS_CATEGORIA[item.categoria]}</span></div>
          <div class="fila-item-motivo">${escapeHtml(item.motivo)}</div>
          <div class="fila-item-meta">${[cidade, campanha, triagem].filter(Boolean).map(escapeHtml).join(' · ')}</div>
        </div>
        <div class="fila-item-lado">
          <span class="lead-score ${item.score.total >= 70 ? 'score-alto' : item.score.total >= 40 ? 'score-medio' : 'score-baixo'}"
            title="Score ${item.score.total}/100 — ${escapeHtml(item.score.explicacao)}"><i class="bi bi-speedometer2"></i> ${item.score.total}</span>
          <span class="fila-temp"><i class="temp-ponto ${temp.classe}"></i>${escapeHtml(temp.rotulo)}</span>
        </div>
        <div class="fila-item-acoes">
          <button type="button" class="btn btn-sm btn-success" title="WhatsApp" aria-label="WhatsApp"
            onclick="event.stopPropagation();contatarWhatsApp('${escapeHtml(lead.id)}')"><i class="bi bi-whatsapp"></i></button>
          <button type="button" class="btn btn-sm btn-outline-secondary" title="Histórico" aria-label="Histórico"
            onclick="event.stopPropagation();verTimelineLead('${escapeHtml(lead.id)}')"><i class="bi bi-clock-history"></i></button>
        </div>
      </div>`;
    }).join('');
    alvo.innerHTML = `
      <div class="fila-resumo">${resumo}<span class="fila-total">${fila.length} lead(s) na fila, do mais urgente para o menos urgente (urgência + score).</span></div>
      <div class="fila-lista">${linhas}</div>
      ${fila.length > 8 ? `<button type="button" class="btn btn-outline-primary btn-sm fila-mais"
        onclick="window.crmInspiracoes&&crmInspiracoes.alternarFila()">${filaExpandida ? 'Mostrar menos' : `Mostrar mais (${Math.min(fila.length, 50) - 8} de ${fila.length})`}</button>` : ''}`;
    alvo.dataset.ultimaFila = JSON.stringify({ total: fila.length });
    estadoFila.dados = dados;
  }
  const estadoFila = { dados: null };
  function alternarFila() {
    filaExpandida = !filaExpandida;
    if (estadoFila.dados) renderFila(estadoFila.dados);
  }

  // ---------- 2) Conversão por campanha/origem + motivos ----------
  function classificarCampanha(registro, codigo, rotuloOrigem) {
    const cod = String(codigo || '').toUpperCase();
    if (CAMPANHAS.includes(cod)) return cod;
    const texto = `${rotuloOrigem || ''} ${registro?.origem || ''} ${registro?.fonte || ''} ${registro?.fonteVenda || ''}`.toLowerCase();
    if (/google/.test(texto)) return 'Google';
    if (/site/.test(texto)) return 'Site Hapvida';
    return 'Orgânico/sem código';
  }
  function conversaoPorCampanha(leads, clientes, opcoes) {
    const { campanhaLead, campanhaCliente } = opcoes || {};
    const porCampanha = new Map(CAMPANHAS.map(c => [c, { campanha: c, leads: 0, propostas: 0, convertidos: 0 }]));
    for (const lead of leads || []) {
      const campanha = campanhaLead ? campanhaLead(lead) : classificarCampanha(lead);
      const linha = porCampanha.get(campanha) || porCampanha.get('Orgânico/sem código');
      linha.leads++;
      if (colunaLead(lead.status) === 'Convertido') linha.convertidos++;
    }
    for (const cliente of clientes || []) {
      if (cliente?.status === 'Desistiu') continue;
      const campanha = campanhaCliente ? campanhaCliente(cliente) : classificarCampanha(cliente);
      const linha = porCampanha.get(campanha) || porCampanha.get('Orgânico/sem código');
      linha.propostas++;
    }
    return [...porCampanha.values()].map(linha => ({
      ...linha,
      taxa: linha.leads ? Math.round((linha.convertidos / linha.leads) * 100) : null
    }));
  }
  function motivosPerfilInvalido(leads) {
    const contagens = new Map();
    for (const lead of leads || []) {
      if (colunaLead(lead?.status) !== 'Perfil Inválido') continue;
      let motivo = String(lead.motivoPerda || lead.motivo || '').trim().replace(/\s+/g, ' ');
      if (!motivo) motivo = 'Sem motivo registrado';
      else motivo = motivo.charAt(0).toUpperCase() + motivo.slice(1);
      contagens.set(motivo, (contagens.get(motivo) || 0) + 1);
    }
    return [...contagens.entries()]
      .map(([motivo, total]) => ({ motivo, total }))
      .sort((a, b) => b.total - a.total || a.motivo.localeCompare(b.motivo))
      .slice(0, 8);
  }
  function renderConversao(dados) {
    const alvo = document.getElementById('conversaoCampanha');
    const alvoMotivos = document.getElementById('motivosPerfilInvalido');
    if (!alvo) return;
    const { leads, clientes, campanhaLead, campanhaCliente, recorte } = dados || {};
    const linhas = conversaoPorCampanha(leads, clientes, { campanhaLead, campanhaCliente });
    const maximo = Math.max(1, ...linhas.flatMap(l => [l.leads, l.propostas, l.convertidos]));
    const barra = (valor, classe, rotulo) =>
      `<div class="conv-barra-linha"><span class="conv-barra-rotulo">${rotulo}</span>
        <span class="conv-barra-trilho"><span class="conv-barra ${classe}" style="width:${Math.round((valor / maximo) * 100)}%"></span></span>
        <strong class="conv-barra-valor">${valor}</strong></div>`;
    alvo.innerHTML = linhas.map(linha => `
      <div class="conv-campanha${linha.leads || linha.propostas ? '' : ' conv-vazia'}">
        <div class="conv-campanha-cabecalho"><strong>${escapeHtml(linha.campanha)}</strong>
          <span>${linha.taxa === null ? 'sem leads no recorte' : `conversão ${linha.taxa}% (${linha.convertidos}/${linha.leads})`}</span></div>
        ${barra(linha.leads, 'conv-leads', 'Leads')}
        ${barra(linha.propostas, 'conv-propostas', 'Propostas')}
        ${barra(linha.convertidos, 'conv-convertidos', 'Convertidos')}
      </div>`).join('')
      + `<p class="grafico-legenda">Leads e convertidos vêm do funil; propostas são os registros de proposta (sem desistências) da mesma campanha/origem${recorte ? ` · ${escapeHtml(recorte)}` : ''}. Campanha sem código cai em Orgânico/sem código.</p>`;
    if (alvoMotivos) {
      const motivos = motivosPerfilInvalido(leads);
      const totalInvalidos = (leads || []).filter(l => colunaLead(l.status) === 'Perfil Inválido').length;
      if (!motivos.length) {
        alvoMotivos.innerHTML = '<p class="text-muted small mb-0">Nenhum lead em Perfil Inválido no recorte.</p>';
      } else {
        const maxMotivo = Math.max(1, ...motivos.map(m => m.total));
        alvoMotivos.innerHTML = motivos.map(m => `
          <div class="motivo-linha"><span class="motivo-nome" title="${escapeHtml(m.motivo)}">${escapeHtml(m.motivo)}</span>
            <span class="conv-barra-trilho"><span class="conv-barra conv-motivo" style="width:${Math.round((m.total / maxMotivo) * 100)}%"></span></span>
            <strong class="conv-barra-valor">${m.total}</strong></div>`).join('')
          + `<p class="grafico-legenda">${totalInvalidos} lead(s) em Perfil Inválido no recorte; motivo como registrado na ficha.</p>`;
      }
    }
  }

  window.crmInspiracoes = {
    CAMPANHAS,
    PARA_QUEM_OPCOES,
    colunaLead,
    diasSemContato,
    temperaturaLead,
    legendaTemperaturaHtml,
    paraQuemLead,
    idadesLead,
    vidasLead,
    documentoEmpresaLead,
    formatarDocumentoEmpresa,
    triagemResumo,
    triagemHtml,
    scoreLead,
    scoreChipHtml,
    scoreDetalheHtml,
    montarFila,
    renderFila,
    alternarFila,
    classificarCampanha,
    conversaoPorCampanha,
    motivosPerfilInvalido,
    renderConversao
  };
})(window, document);
