/* Itens 4,5,6,7,9,10,12 (21/12/2026): deduplicação, respostas rápidas,
   SLA, custo Meta x CRM, score, PWA/notificação local e auditoria legível.
   Só usa dados já carregados no escopo do usuário (isolamento preservado). */
(function (global) {
  'use strict';
  const digitos = v => String(v || '').replace(/\D/g, '');
  const telNorm = v => { let d = digitos(v); if (d.startsWith('55') && d.length >= 12) d = d.slice(2); return d; };
  const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const moeda = v => (Number(v) || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  const dataDe = v => { if (!v) return null; const d = v.toDate ? v.toDate() : new Date(v); return isNaN(d) ? null : d; };
  const FINAL = /perdido|desistiu|perfil inv|convertido|implantado|vendido/i;

  /* 4 — grupos duplicados por telefone normalizado */
  function gruposDuplicados(leads) {
    const mapa = new Map();
    (leads || []).forEach(l => { const t = telNorm(l.telefoneNormalizado || l.telefone); if (t.length < 10) return;
      if (!mapa.has(t)) mapa.set(t, []); mapa.get(t).push(l); });
    return [...mapa.entries()].filter(([, g]) => g.length > 1).map(([telefone, leads]) => ({ telefone, leads }));
  }
  /* Mescla manual: mantém o mais completo, junta histórico/obs, resto vai p/ lixeira. */
  function planoMescla(grupo) {
    const completude = l => ['nome','email','cidade','uf','cpf','obs'].filter(k => l[k]).length + ((l.historicoStatus || []).length);
    const ordenado = [...grupo].sort((a, b) => completude(b) - completude(a));
    const principal = ordenado[0], outros = ordenado.slice(1);
    const hist = [...(principal.historicoStatus || [])];
    outros.forEach(o => (o.historicoStatus || []).forEach(h => hist.push(h)));
    const obs = [principal.obs, ...outros.map(o => o.obs)].filter(Boolean).join(' | ').slice(0, 2000);
    return { principal, outros, historicoStatus: hist.slice(-50), obs };
  }

  /* 9 — score de prioridade 0-100 */
  function scoreLead(l, agora) {
    agora = agora || new Date(); let s = 0; const motivos = [];
    const txt = JSON.stringify([l.obs, l.origem, l.fonte, l.modalidade, l.quiz]).toLowerCase();
    if (/cnpj|mei|empresarial|pj/.test(txt) || l.cnpj) { s += 20; motivos.push('CNPJ/MEI'); }
    if (l.cidade && (l.idades || (l.quiz && l.quiz.idades) || /idade/.test(txt))) { s += 20; motivos.push('triagem completa'); }
    else if (l.cidade) { s += 8; motivos.push('cidade'); }
    if (/em negocia|proposta/.test(String(l.status || '').toLowerCase())) { s += 25; motivos.push('em negociação'); }
    else if (/atendimento|contato|cadência|cadencia/.test(String(l.status || '').toLowerCase())) { s += 10; motivos.push('em atendimento'); }
    const valor = Number(l.valorProposta || l.valor || 0);
    if (valor >= 500) { s += 15; motivos.push('valor alto'); } else if (valor > 0) { s += 7; motivos.push('com valor'); }
    const ref = dataDe(l.ultimoContato || l.abertura);
    if (ref) { const h = (agora - ref) / 36e5; if (h <= 2.5) { s += 15; motivos.push('recente'); } else if (h <= 48) { s += 8; } else if (h > 24 * 7) { s -= 10; motivos.push('parado +7d'); } }
    if (FINAL.test(String(l.status || ''))) s = Math.min(s, 5);
    return { score: Math.max(0, Math.min(100, s)), motivos };
  }

  /* 6 — SLA primeira resposta e parado */
  function slaLead(l, agora) {
    agora = agora || new Date();
    const abertura = dataDe(l.abertura || l.createdAt);
    const primeiro = dataDe(l.primeiroContatoEm || l.primeiraRespostaEm);
    const ultimo = dataDe(l.ultimoContato || l.abertura);
    const final = FINAL.test(String(l.status || ''));
    return {
      primeiraRespostaMin: (abertura && primeiro) ? Math.max(0, Math.round((primeiro - abertura) / 6e4)) : null,
      semPrimeiraRespostaMin: (!final && abertura && !primeiro) ? Math.max(0, Math.round((agora - abertura) / 6e4)) : null,
      paradoHoras: (!final && ultimo) ? Math.max(0, Math.round((agora - ultimo) / 36e5)) : null,
      alerta: !final && ((abertura && !primeiro && (agora - abertura) > 30 * 6e4) || (ultimo && /negocia/.test(String(l.status||'').toLowerCase()) && (agora - ultimo) > 48 * 36e5))
    };
  }

  /* 7 — custo por triagem/proposta por código e por arte; gasto
     informado/importado, nunca inventado. Etapa conta pelo carimbo
     (triagemCompletaEm/propostaEnviadaEm/vendaEm); legado sem carimbo
     entra pela heurística antiga, contado à parte como estimado. */
  function codigoLead(l) {
    const fontes = [l.codigoOrigem, l.campanha, l.codigo, l.codigoAnuncio, l.arteCodigo, l.origem, l.fonte, l.fonteVenda, l.obs, l.observacoes, l.observacao, l.etiquetas, l.labels, l.quiz && l.quiz.codigo, l.quiz && l.quiz.origem, l.quiz && l.quiz.utmContent];
    for (const f of fontes) for (const t of (Array.isArray(f) ? f : [f])) { const m = String(t || '').toUpperCase().match(/\b(SM1|OF1|LEAD1|SITE1|RMKT1|AMP1)\b/); if (m) return m[1]; }
    return 'SEM_CODIGO';
  }
  function arteLead(l) {
    const direta = String(l.arteCodigo || '').toLowerCase().match(/\b(sm1|of1|lead1|site1|rmkt1|amp1)-\d{1,4}\b/);
    if (direta) return direta[0];
    const utm = String((l.quiz && l.quiz.utmContent) || '').toLowerCase().match(/\b(sm1|of1|lead1|site1|rmkt1|amp1)-\d{1,4}\b/);
    return utm ? utm[0] : 'SEM_ARTE';
  }
  function triagemCompleta(l) { return !!(l.triagemCompletaEm || (l.cidade && (l.idades || (l.quiz && l.quiz.idades) || /idade|cnpj|mei/i.test(String(l.obs || ''))))); }
  function temProposta(l) { return !!l.propostaEnviadaEm || /negocia|proposta|convertido|implantado/i.test(String(l.status || '')) || Number(l.valorProposta || 0) > 0; }
  function temVenda(l) { return !!l.vendaEm || /convertido|implantado|vendido/i.test(String(l.status || '')); }
  function agruparCusto(leads, gastos, chaveDe, rotulo, preSemeia) {
    const out = {};
    (preSemeia || []).forEach(c => { out[c] = { [rotulo]: c, leads: 0, triagens: 0, propostas: 0, vendas: 0, triagensEstimadas: 0, propostasEstimadas: 0, vendasEstimadas: 0 }; });
    (leads || []).forEach(l => { const c = chaveDe(l);
      out[c] = out[c] || { [rotulo]: c, leads: 0, triagens: 0, propostas: 0, vendas: 0, triagensEstimadas: 0, propostasEstimadas: 0, vendasEstimadas: 0 };
      out[c].leads++;
      if (triagemCompleta(l)) { out[c].triagens++; if (!l.triagemCompletaEm) out[c].triagensEstimadas++; }
      if (temProposta(l)) { out[c].propostas++; if (!l.propostaEnviadaEm) out[c].propostasEstimadas++; }
      if (temVenda(l)) { out[c].vendas++; if (!l.vendaEm) out[c].vendasEstimadas++; } });
    Object.values(out).forEach(r => { const g = Number((gastos || {})[r[rotulo]]);
      r.gasto = isFinite(g) && g > 0 ? g : null;
      r.custoTriagem = r.gasto && r.triagens ? r.gasto / r.triagens : null;
      r.custoProposta = r.gasto && r.propostas ? r.gasto / r.propostas : null;
      r.custoVenda = r.gasto && r.vendas ? r.gasto / r.vendas : null; });
    return Object.values(out).sort((a, b) => b.leads - a.leads);
  }
  function custoPorCodigo(leads, gastos) {
    return agruparCusto(leads, gastos, codigoLead, 'codigo', ['SM1', 'OF1', 'LEAD1', 'AMP1']);
  }
  function custoPorArte(leads, gastos) {
    return agruparCusto(leads, gastos, arteLead, 'arte', []);
  }
  function parseGastoCsv(texto) { /* linhas CODIGO;valor, AMP1 90 ou sm1-15;120 */
    const out = {};
    String(texto || '').split(/\r?\n/).forEach(linha => {
      const arte = linha.toLowerCase().match(/\b(sm1|of1|lead1|site1|rmkt1|amp1)-\d{1,4}\b[^0-9]*([0-9]+(?:[.,][0-9]{1,2})?)/);
      if (arte) { out[arte[0].match(/\b(?:sm1|of1|lead1|site1|rmkt1|amp1)-\d{1,4}\b/)[0]] = Number(arte[2].replace(',', '.')); return; }
      const m = linha.toUpperCase().match(/(SM1|OF1|LEAD1|SITE1|RMKT1|AMP1)[^0-9]*([0-9]+(?:[.,][0-9]{1,2})?)/);
      if (m) out[m[1]] = Number(m[2].replace(',', '.')); });
    return out;
  }

  /* 5 — respostas rápidas (sem saudação, direto ao ponto) */
  const RESPOSTAS = [
    { id: 'triagem', titulo: 'Triagem: cidade e idades', texto: '{nome}, para eu montar a simulação certa me confirma: qual a sua cidade e as idades de quem vai entrar no plano?' },
    { id: 'cnpj', titulo: 'CNPJ/MEI ou pessoa física', texto: 'Você tem CNPJ ou MEI ativo, ou seria como pessoa física? No empresarial o valor costuma ficar bem menor.' },
    { id: 'orcamento', titulo: 'Sondar orçamento', texto: 'Quanto você imagina investir por mês no plano? Assim eu te mostro a opção que cabe no seu orçamento sem perder cobertura.' },
    { id: 'mais-barato', titulo: 'Objeção: vi mais barato', texto: 'Pode ser mesmo — nem sempre sou o mais barato. Me manda a proposta que você viu que eu comparo item a item: rede perto da sua casa, internação, coparticipação e carências. Aí você decide com a comparação na mão.' },
    { id: 'copart', titulo: 'Explicar coparticipação', texto: 'Na parcial você só paga a mais nas terapias. Na total paga um valor por procedimento, com teto. A mensalidade da total é menor, mas no uso a parcial pesa menos.' },
    { id: 'documentos', titulo: 'Pedir documentos p/ fechar', texto: 'Para fechar, me manda foto do RG/CPF e comprovante de residência de quem vai entrar. Recebendo, já transfiro para a digitação do contrato.' },
    { id: 'encerramento', titulo: 'Encerramento respeitoso', texto: 'Sem problema, {nome}. Fico à disposição quando quiser retomar — é só me chamar aqui.' }
  ];
  function preencherResposta(texto, lead) {
    const nome = String((lead && lead.nome) || '').trim().split(/\s+/)[0] || '';
    return String(texto || '').replaceAll('{nome}', nome).replaceAll('{valor}', lead && lead.valorProposta ? moeda(lead.valorProposta) : '')
      .replaceAll('{plano}', (lead && lead.plano) || '').replace(/\s{2,}/g, ' ').trim();
  }


  /* 14 — próxima ação obrigatória */
  function proximaAcaoStatus(l, agora) {
    agora = agora || new Date();
    if (FINAL.test(String(l.status || ''))) return { estado: 'final', rotulo: '' };
    if (!l.proximaAcao || !l.proximaAcaoData) return { estado: 'faltando', rotulo: '⚠️ sem próxima ação' };
    const d = dataDe(l.proximaAcaoData + 'T23:59:59');
    if (d && d < agora) return { estado: 'vencida', rotulo: '🔴 ' + l.proximaAcao + ' (venceu ' + l.proximaAcaoData + ')' };
    return { estado: 'ok', rotulo: '➡️ ' + l.proximaAcao + ' · ' + l.proximaAcaoData };
  }
  /* 15 — histórico WhatsApp estruturado (só CRM/manual/importação; sem inventar) */
  function registrarHistorico(lead, entrada) {
    const item = { em: entrada.em || new Date().toISOString(), direcao: entrada.direcao === 'recebida' ? 'recebida' : 'enviada',
      texto: String(entrada.texto || '').slice(0, 2000), origem: ['crm','manual','importacao'].includes(entrada.origem) ? entrada.origem : 'manual',
      por: entrada.por || '' };
    if (!item.texto.trim()) return lead.historicoWhatsApp || [];
    return [...(lead.historicoWhatsApp || []), item].slice(-100);
  }
  function parseImportacaoWhatsApp(texto) {
    const out = [];
    String(texto || '').split(/\r?\n/).forEach(linha => {
      const m = linha.match(/^\[?(\d{1,2}\/\d{1,2}\/\d{2,4})[^\]]*\]?\s*[-–]?\s*([^:]{1,60}):\s*(.+)$/);
      if (m) out.push({ em: m[1], autor: m[2].trim(), texto: m[3].trim(), origem: 'importacao' });
      else if (linha.trim() && out.length) out[out.length - 1].texto += '\n' + linha.trim();
    });
    return out.slice(-100);
  }


  /* 21-27 */
  function leadQuente(l, agora) { const r = scoreLead(l, agora); return { quente: r.score >= 60 && !FINAL.test(String(l.status||'')), score: r.score, motivos: r.motivos }; }
  function resumoConversa(l) {
    const hist = l.historicoWhatsApp || [];
    const partes = ['Status: ' + (l.status || 'Novo')];
    if (l.cidade) partes.push('Cidade: ' + l.cidade + (l.uf ? '/' + l.uf : ''));
    if (l.obs) partes.push('Obs: ' + String(l.obs).slice(0, 200));
    if (hist.length) { partes.push(hist.length + ' registro(s) WhatsApp; último: ' + String(hist[hist.length-1].texto).slice(0, 160)); }
    else partes.push('Sem histórico WhatsApp registrado na ficha.');
    const pa = proximaAcaoStatus(l); if (pa.rotulo) partes.push('Próxima ação: ' + pa.rotulo);
    return partes.join(' · ');
  }
  function sugestaoMensagem(l) {
    const st = String(l.status || '').toLowerCase(); let id = 'triagem';
    if (/negocia|proposta/.test(st)) id = 'orcamento';
    else if (l.cidade && !/cnpj|mei/i.test(JSON.stringify(l.obs || ''))) id = 'cnpj';
    if (/perfil inv|perdido|desistiu/.test(st)) id = 'encerramento';
    const r = RESPOSTAS.find(x => x.id === id) || RESPOSTAS[0];
    return { id: r.id, titulo: r.titulo, texto: preencherResposta(r.texto, l) };
  }
  function comparadorPropostas(leads, clients) {
    const rows = [];
    (leads || []).forEach(l => { const v = Number(l.valorProposta || l.valor || 0);
      if (v > 0) rows.push({ nome: l.nome || 'Lead', plano: l.plano || '-', valor: v, status: l.status || '-', origem: 'lead' }); });
    (clients || []).forEach(c => { const v = Number(c.valorComDescontoNum || c.valorSemDescontoNum || 0);
      if (v > 0) rows.push({ nome: c.nomeTitular || 'Cliente', plano: c.plano || c.modalidade || '-', valor: v, status: c.status || '-', origem: 'proposta' }); });
    return rows.sort((a, b) => a.valor - b.valor).slice(0, 20);
  }
  const DOCUMENTOS = ['RG/CPF titular','Comprovante de residência','CNPJ/MEI ou CAEPF','Carteirinha/boleto plano atual'];
  function documentosStatus(l) { const d = l.documentos || {};
    const itens = DOCUMENTOS.map(nome => ({ nome, ok: !!d[nome] }));
    return { itens, faltam: itens.filter(i => !i.ok).map(i => i.nome), completo: itens.every(i => i.ok) }; }
  function agendaRetornos(leads, agora) {
    agora = agora || new Date();
    return (leads || []).filter(l => !FINAL.test(String(l.status || '')))
      .map(l => ({ lead: l, data: l.proximaAcaoData || l.dataRetorno || l.followUpDate || null, acao: l.proximaAcao || 'retorno' }))
      .filter(x => x.data).sort((a, b) => String(a.data).localeCompare(String(b.data))).slice(0, 20);
  }
  function redePorCepOuCidade(units, termo) {
    const t = String(termo || '').trim().toLowerCase(); const cep = digitos(termo);
    if (!t) return [];
    return (units || []).filter(u => (cep.length >= 3 && digitos(u.cep).startsWith(cep.slice(0, 3))) ||
      String(u.city || '').toLowerCase().includes(t) || String(u.address || '').toLowerCase().includes(t)).slice(0, 10);
  }

  const api = { leadQuente, resumoConversa, sugestaoMensagem, comparadorPropostas, DOCUMENTOS, documentosStatus, agendaRetornos, redePorCepOuCidade, proximaAcaoStatus, registrarHistorico, parseImportacaoWhatsApp, telNorm, gruposDuplicados, planoMescla, scoreLead, slaLead, codigoLead, arteLead, triagemCompleta, temProposta, temVenda, custoPorCodigo, custoPorArte, parseGastoCsv, RESPOSTAS, preencherResposta };
  global.crmOperacao = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof document === 'undefined') return;

  const leads = () => global.leadsData || [];
  const toast = (m, t) => global.showToast && global.showToast(m, t || 'info', 5000);

  /* ---------- UI: painel em Análises ---------- */
  function painel() {
    const tab = document.getElementById('analisesTab'); if (!tab || document.getElementById('crmOperacaoPainel')) return;
    const div = document.createElement('div'); div.id = 'crmOperacaoPainel'; div.className = 'card card-custom mb-4';
    div.innerHTML = '<h6 class="fw-bold mb-3"><i class="bi bi-speedometer2 me-2"></i>Operação: SLA, custo por código e duplicados</h6>' +
      '<div id="crmOperacaoConteudo" class="small">Carregando…</div>' +
      '<div class="row g-2 mt-2 align-items-end"><div class="col-md-8"><label class="form-label">Gasto Meta do período por código (cole do Gerenciador: SM1 220,00 — um por linha)</label>' +
      '<textarea id="crmGastoMeta" class="form-control" rows="2" placeholder="SM1 220,00&#10;OF1 165,00"></textarea></div>' +
      '<div class="col-md-4 d-flex gap-2"><button type="button" class="btn btn-primary" id="crmGastoSalvar">Salvar gasto</button>' +
      '<button type="button" class="btn btn-outline-secondary" id="crmOperacaoAtualizar">Atualizar</button></div></div>' +
      '<div class="d-flex flex-wrap gap-2 mt-3"><button type="button" class="btn btn-outline-primary btn-sm" id="crmInstalarApp">📱 Instalar app / ativar avisos</button>' +
      '<button type="button" class="btn btn-outline-secondary btn-sm" id="crmAuditoriaBtn">🧾 Auditoria recente (gerente)</button></div>' +
      '<div id="crmAuditoriaLista" class="small mt-2"></div>';
    tab.appendChild(div);
    document.getElementById('crmGastoSalvar').addEventListener('click', () => {
      const g = parseGastoCsv(document.getElementById('crmGastoMeta').value);
      try { localStorage.setItem('crmGastoMetaPorCodigo', JSON.stringify(g)); } catch (e) {}
      renderPainel(); toast('Gasto salvo neste aparelho. Custos recalculados.', 'success');
    });
    document.getElementById('crmOperacaoAtualizar').addEventListener('click', renderPainel);
    document.getElementById('crmInstalarApp').addEventListener('click', instalarOuAvisos);
    document.getElementById('crmAuditoriaBtn').addEventListener('click', mostrarAuditoria);
    renderPainel();
  }
  function gastosSalvos() { try { return JSON.parse(localStorage.getItem('crmGastoMetaPorCodigo') || '{}'); } catch (e) { return {}; } }
  function renderPainel() {
    const el = document.getElementById('crmOperacaoConteudo'); if (!el) return;
    const ls = leads(), agora = new Date();
    const alertas = ls.map(l => ({ l, s: slaLead(l, agora) })).filter(x => x.s.alerta)
      .sort((a, b) => (b.s.paradoHoras || 0) - (a.s.paradoHoras || 0)).slice(0, 10);
    const custos = custoPorCodigo(ls, gastosSalvos());
    const custosArte = custoPorArte(ls, gastosSalvos()).filter(r => r.arte !== 'SEM_ARTE' || r.leads);
    const dups = gruposDuplicados(ls);
    el.innerHTML =
      '<div class="row g-3"><div class="col-lg-5"><strong>⏰ SLA / parados (' + alertas.length + ')</strong>' +
      (alertas.length ? '<ul class="mb-0 ps-3">' + alertas.map(x => '<li>' + esc(x.l.nome || 'Lead') + ' — ' +
        (x.s.semPrimeiraRespostaMin != null ? 'sem 1ª resposta há ' + x.s.semPrimeiraRespostaMin + ' min' : 'em negociação parado há ' + x.s.paradoHoras + 'h') + '</li>').join('') + '</ul>'
        : '<div class="text-muted">Nenhum lead estourando SLA agora.</div>') + '</div>' +
      '<div class="col-lg-7"><strong>💸 Custo Meta × CRM por código</strong><div class="table-responsive"><table class="table table-sm mb-0"><thead><tr><th>Código</th><th>Leads</th><th>Triagens</th><th>Propostas</th><th>Vendas</th><th>Gasto</th><th>R$/triagem</th><th>R$/proposta</th></tr></thead><tbody>' +
      custos.map(r => '<tr><td>' + r.codigo + '</td><td>' + r.leads + '</td><td>' + r.triagens + '</td><td>' + r.propostas + '</td><td>' + r.vendas + '</td><td>' +
        (r.gasto ? moeda(r.gasto) : '<span class="text-muted">informar abaixo</span>') + '</td><td>' + (r.custoTriagem ? moeda(r.custoTriagem) : '—') + '</td><td>' + (r.custoProposta ? moeda(r.custoProposta) : '—') + '</td></tr>').join('') +
      '</tbody></table></div>' +
      '<strong class="d-block mt-2">🎨 Por arte</strong><div class="table-responsive"><table class="table table-sm mb-0"><thead><tr><th>Arte</th><th>Leads</th><th>Triagens</th><th>Propostas</th><th>Vendas</th><th>Gasto</th><th>R$/triagem</th><th>R$/proposta</th></tr></thead><tbody>' +
      (custosArte.length ? custosArte.map(r => '<tr><td>' + esc(r.arte) + '</td><td>' + r.leads + '</td><td>' + r.triagens + (r.triagensEstimadas ? ' <span class="text-muted">(' + r.triagensEstimadas + ' est.)</span>' : '') + '</td><td>' + r.propostas + '</td><td>' + r.vendas + '</td><td>' +
        (r.gasto ? moeda(r.gasto) : '<span class="text-muted">informar abaixo</span>') + '</td><td>' + (r.custoTriagem ? moeda(r.custoTriagem) : '—') + '</td><td>' + (r.custoProposta ? moeda(r.custoProposta) : '—') + '</td></tr>').join('')
        : '<tr><td colspan="8" class="text-muted">Sem arte registrada ainda (entra pelo anúncio Meta ou utm_content do site).</td></tr>') +
      '</tbody></table></div><div class="text-muted">Etapa pelo carimbo da transição; (est.) = legado sem carimbo, pela heurística antiga. Gasto por arte: cole ex. sm1-15;120.</div></div></div>' +
      '<div class="mt-3"><strong>🔥 Leads quentes:</strong> ' + (ls.filter(l=>leadQuente(l,agora).quente).slice(0,10).map(l=>esc(l.nome||'Lead')+' ('+leadQuente(l,agora).score+')').join(', ') || 'nenhum') + '</div>' +
      '<div class="mt-2"><strong>📅 Agenda de retornos:</strong> ' + (agendaRetornos(ls,agora).slice(0,10).map(x=>esc(x.data)+' '+esc(x.lead.nome||'Lead')+' — '+esc(x.acao)).join(' · ') || 'vazia') + '</div>' +
      '<div class="mt-2"><strong>⚖️ Comparador (valores registrados):</strong> ' + (comparadorPropostas(ls, global.clients||[]).slice(0,10).map(r=>esc(r.nome)+' '+esc(r.plano)+' '+moeda(r.valor)).join(' · ') || 'sem valores registrados') + '</div>' +
      '<div class="mt-3"><strong>➡️ Próxima ação:</strong> ' + ls.filter(l=>proximaAcaoStatus(l,agora).estado==='faltando').length + ' sem ação · ' +
      ls.filter(l=>proximaAcaoStatus(l,agora).estado==='vencida').length + ' vencida(s)</div>' +
      '<div class="mt-3"><strong>👥 Duplicados por telefone: ' + dups.length + ' grupo(s)</strong> ' +
      (dups.length ? dups.slice(0, 10).map((g, i) => '<div class="d-flex flex-wrap gap-2 align-items-center mt-1"><span>' + esc(g.leads.map(l => l.nome || 'Lead').join(' + ')) +
        ' (' + esc(g.telefone) + ')</span><button type="button" class="btn btn-sm btn-outline-warning" data-mesclar="' + i + '">Mesclar (manual)</button></div>').join('')
        : '<span class="text-muted">nenhum.</span>') + '</div>';
    el.querySelectorAll('[data-mesclar]').forEach(b => b.addEventListener('click', () => mesclar(dups[Number(b.dataset.mesclar)])));
  }
  async function mesclar(grupo) {
    if (!grupo) return;
    // Mescla segura no servidor (item 4): dry-run, snapshot antes,
    // status mais avancado, historico preservado, duplicados na
    // lixeira com ponteiro (restauravel). So gerente; nada e apagado
    // por chute — ids explicitos do grupo confirmado aqui.
    if (global._ehGerenteEquipe && !global._ehGerenteEquipe()) {
      toast('Mesclar duplicados é só do gerente.', 'warning'); return;
    }
    const ids = grupo.leads.map(l => l.id).filter(Boolean);
    const nomes = grupo.leads.map(l => l.nome || 'Lead').join(' + ');
    if (!confirm('Mesclar os cards de "' + nomes + '" em um só? O servidor guarda um snapshot antes, preserva histórico/status mais avançado e manda os repetidos para a lixeira (restaurável).')) return;
    try {
      const r = await global._apiEquipe({ action: 'duplicados', colecao: 'leads', confirmar: true, ids });
      const mesclados = (r && r.idsMesclados) || [];
      global.leadsData = leads().filter(l => !mesclados.includes(l.id));
      global.renderLeads && global.renderLeads(); global.renderPipeline && global.renderPipeline(); renderPainel();
      toast('Leads mesclados. Cards repetidos foram para a lixeira (restaurável).', 'success');
    } catch (e) { toast('Não consegui mesclar: ' + (global.mensagemErroAmigavel ? global.mensagemErroAmigavel(e) : e.message), 'danger'); }
  }

  /* ---------- 12: auditoria legível (só gerente; leitura no escopo) ---------- */
  async function mostrarAuditoria() {
    const el = document.getElementById('crmAuditoriaLista'); if (!el) return;
    if (global._ehGerenteEquipe && !global._ehGerenteEquipe()) { el.textContent = 'Auditoria é só do gerente.'; return; }
    el.textContent = 'Carregando auditoria…';
    try {
      const snap = await global.db.collection('audit_events').orderBy('timestamp', 'desc').limit(30).get();
      const rows = []; snap.forEach(d => rows.push(d.data()));
      el.innerHTML = rows.length ? '<ul class="ps-3 mb-0">' + rows.map(r => '<li>' +
        esc(new Date(r.timestamp).toLocaleString('pt-BR')) + ' — <strong>' + esc(r.acao || '') + '</strong> · ' + esc(r.userEmail || '') + '</li>').join('') + '</ul>'
        : 'Sem eventos recentes legíveis (regras do Firestore podem limitar a leitura direta).';
    } catch (e) { el.textContent = 'Não consegui ler a auditoria agora (provável regra do Firestore ainda não publicada).'; }
  }

  /* ---------- 10: PWA instalar + notificação local honesta (sem push de servidor) ---------- */
  let promptInstalar = null;
  global.addEventListener('beforeinstallprompt', e => { e.preventDefault(); promptInstalar = e; });
  async function instalarOuAvisos() {
    if (promptInstalar) { promptInstalar.prompt(); const r = await promptInstalar.userChoice; promptInstalar = null;
      toast(r && r.outcome === 'accepted' ? 'App instalado.' : 'Instalação cancelada.', 'info'); }
    if ('Notification' in global && Notification.permission === 'default') {
      const p = await Notification.requestPermission();
      try { localStorage.setItem('notifOptIn', p); } catch (e) {}
      toast(p === 'granted' ? 'Avisos locais ativados neste aparelho (lead parado/SLA com o app aberto ou instalado).' : 'Avisos não autorizados.', p === 'granted' ? 'success' : 'warning');
    } else if (!promptInstalar) toast('Se o botão de instalar não apareceu, use o menu do navegador: “Adicionar à tela inicial”.', 'info');
  }
  function avisarSlaLocal() {
    if (!('Notification' in global) || Notification.permission !== 'granted' || document.visibilityState === 'visible') return;
    const n = leads().filter(l => slaLead(l).alerta).length;
    if (n) new Notification('CRM Recupera AI', { body: n + ' lead(s) estourando SLA/parado(s). Abra o CRM para atender.', tag: 'crm-sla' });
  }
  setInterval(avisarSlaLocal, 10 * 60 * 1000);

  /* ---------- 5+9: botões nos cards/lista (delegação, sem reescrever render) ---------- */
  function enfeitarCards() {
    document.querySelectorAll('.lead-card[data-lead-id], #leadsBody tr[data-lead-id]').forEach(card => {
      if (card.dataset.crmOperacao) return; card.dataset.crmOperacao = '1';
      const l = leads().find(x => x.id === card.dataset.leadId); if (!l) return;
      const { score, motivos } = scoreLead(l);
      const alvo = card.querySelector('.p-name') || card.children[1]; if (!alvo) return;
      const badge = document.createElement('span');
      badge.className = 'badge ms-1 ' + (score >= 60 ? 'bg-success' : score >= 35 ? 'bg-warning text-dark' : 'bg-secondary');
      badge.textContent = '⭐ ' + score; badge.title = 'Prioridade: ' + (motivos.join(', ') || 'sem sinais fortes');
      alvo.appendChild(badge);
      const btn = document.createElement('button');
      btn.type = 'button'; btn.className = 'btn btn-sm btn-outline-info py-0 px-2 ms-1'; btn.textContent = '💬 Respostas';
      btn.addEventListener('click', ev => { ev.stopPropagation(); abrirRespostas(l); });
      (card.querySelector('.mt-2') || alvo).appendChild(btn);
      const pa = proximaAcaoStatus(l);
      if (pa.rotulo) { const b2 = document.createElement('div'); b2.className = 'small mt-1 ' + (pa.estado === 'ok' ? 'text-muted' : 'text-danger fw-bold');
        b2.textContent = pa.rotulo; card.appendChild(b2); }
      const btnA = document.createElement('button'); btnA.type = 'button';
      btnA.className = 'btn btn-sm btn-outline-primary py-0 px-2 ms-1'; btnA.textContent = '➡️ Ação';
      btnA.addEventListener('click', ev => { ev.stopPropagation(); definirProximaAcao(l); });
      (card.querySelector('.mt-2') || alvo).appendChild(btnA);
    });
  }
  function abrirRespostas(lead) {
    let box = document.getElementById('crmRespostasRapidas');
    if (!box) { box = document.createElement('div'); box.id = 'crmRespostasRapidas';
      box.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:2000;display:flex;align-items:center;justify-content:center;padding:12px';
      box.addEventListener('click', e => { if (e.target === box) box.remove(); }); document.body.appendChild(box); }
    box.innerHTML = '<div class="card p-3" style="max-width:560px;width:100%;max-height:85vh;overflow:auto" role="dialog" aria-label="Respostas rápidas">' +
      '<div class="d-flex justify-content-between align-items-center mb-2"><strong>Respostas rápidas — ' + esc(lead.nome || 'lead') + '</strong>' +
      '<button type="button" class="btn btn-sm btn-outline-secondary" id="crmRespFechar">Fechar</button></div>' +
      RESPOSTAS.map((r, i) => '<div class="border rounded p-2 mb-2"><div class="fw-bold small">' + esc(r.titulo) + '</div>' +
        '<div class="small text-muted mb-1">' + esc(preencherResposta(r.texto, lead)) + '</div>' +
        '<button type="button" class="btn btn-sm btn-success" data-resp="' + i + '">Copiar</button> ' +
        '<button type="button" class="btn btn-sm btn-outline-success" data-resp-wa="' + i + '">Abrir no WhatsApp</button></div>').join('') +
      '<hr><strong class="small">📝 Resumo da conversa</strong><div class="small">' + esc(resumoConversa(lead)) + '</div>' +
      '<strong class="small d-block mt-2">💡 Sugestão de próxima mensagem (' + esc(sugestaoMensagem(lead).titulo) + ')</strong>' +
      '<div class="small text-muted">' + esc(sugestaoMensagem(lead).texto) + '</div>' +
      '<button type="button" class="btn btn-sm btn-outline-success mt-1" id="crmSugestaoCopiar">Copiar sugestão</button>' +
      '<strong class="small d-block mt-3">🗂️ Documentos</strong>' +
      documentosStatus(lead).itens.map(i => '<label class="d-block small"><input type="checkbox" data-doc="' + esc(i.nome) + '"' + (i.ok ? ' checked' : '') + '> ' + esc(i.nome) + '</label>').join('') +
      '<strong class="small d-block mt-3">🏥 Rede por CEP/cidade (fonte existente — confirmar antes de prometer)</strong>' +
      '<div class="d-flex gap-2"><input id="crmRedeTermo" class="form-control form-control-sm" placeholder="CEP ou cidade" value="' + esc(lead.cep || lead.cidade || '') + '">' +
      '<button type="button" class="btn btn-sm btn-outline-primary" id="crmRedeBuscar">Buscar</button></div><div id="crmRedeResultado" class="small mt-1"></div>' +
      '<hr><strong class="small">Histórico WhatsApp na ficha</strong>' +
      '<div class="small text-muted">Registra envios feitos pelo CRM, registro manual e importação colada. Não lê o WhatsApp automaticamente.</div>' +
      '<ul class="small ps-3">' + ((lead.historicoWhatsApp || []).slice(-20).map(h => '<li>' + esc(new Date(h.em).toLocaleString('pt-BR')) + ' · ' + esc(h.direcao) + ' (' + esc(h.origem) + '): ' + esc(h.texto) + '</li>').join('') || '<li class="text-muted">Sem registros ainda.</li>') + '</ul>' +
      '<textarea id="crmWhatsManual" class="form-control form-control-sm mb-2" rows="3" placeholder="Cole aqui trecho exportado do WhatsApp ou registre manualmente o que foi conversado"></textarea>' +
      '<button type="button" class="btn btn-sm btn-primary" id="crmWhatsSalvar">Salvar no histórico</button></div>';
    box.querySelector('#crmRespFechar').addEventListener('click', () => box.remove());
    box.querySelector('#crmSugestaoCopiar').addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(sugestaoMensagem(lead).texto); toast('Sugestão copiada.', 'success'); } catch (e) {} });
    box.querySelectorAll('[data-doc]').forEach(ch => ch.addEventListener('change', async () => {
      const documentos = { ...(lead.documentos || {}), [ch.dataset.doc]: ch.checked };
      try { await salvarLeadCampos(lead, { documentos }, 'DOCUMENTS'); } catch (e) { toast('Não consegui salvar documento.', 'danger'); } }));
    box.querySelector('#crmRedeBuscar').addEventListener('click', async () => {
      const out = box.querySelector('#crmRedeResultado'); out.textContent = 'Buscando na fonte de rede existente…';
      try { const r = await fetch('https://hapvida-saude-nine.vercel.app/assets/js/network-data.js');
        const txt = await r.text(); const m = txt.match(/HAPVIDA_NETWORK_UNITS\s*=\s*(\[[\s\S]*?\]);/);
        const units = m ? JSON.parse(m[1]) : [];
        const achados = redePorCepOuCidade(units, box.querySelector('#crmRedeTermo').value);
        out.innerHTML = achados.length ? achados.map(u => '<div>• ' + esc(u.name) + ' — ' + esc(u.city) + ' · ' + esc(u.address || '') +
          ' <span class="text-muted">(confirmar rede/plano antes de prometer)</span></div>').join('')
          : 'Nada encontrado nessa fonte para esse CEP/cidade. Confirmar no NotreOne.'; }
      catch (e) { out.textContent = 'Fonte de rede indisponível agora. Confirmar no NotreOne.'; } });
    box.querySelector('#crmWhatsSalvar').addEventListener('click', async () => {
      const texto = box.querySelector('#crmWhatsManual').value.trim(); if (!texto) return;
      const importadas = parseImportacaoWhatsApp(texto);
      if (importadas.length) { let hist = lead.historicoWhatsApp || [];
        importadas.forEach(i => { hist = registrarHistorico({ historicoWhatsApp: hist }, { texto: i.autor + ': ' + i.texto, origem: 'importacao', direcao: 'recebida' }); });
        try { await salvarLeadCampos(lead, { historicoWhatsApp: hist }, 'WHATSAPP_IMPORT'); toast(importadas.length + ' mensagem(ns) importada(s).', 'success'); } catch (e) { toast('Não consegui importar.', 'danger'); } }
      else { await registrarWhats(lead, texto, 'manual', 'enviada'); toast('Registrado no histórico.', 'success'); }
      box.remove(); });
    box.querySelectorAll('[data-resp]').forEach(b => b.addEventListener('click', async () => {
      const texto = preencherResposta(RESPOSTAS[Number(b.dataset.resp)].texto, lead);
      try { await navigator.clipboard.writeText(texto); toast('Resposta copiada.', 'success'); } catch (e) { toast(texto, 'info'); }
    }));
    box.querySelectorAll('[data-resp-wa]').forEach(b => b.addEventListener('click', () => {
      const texto = preencherResposta(RESPOSTAS[Number(b.dataset.respWa)].texto, lead); registrarWhats(lead, texto, 'crm', 'enviada');
      if (global.crmAbrirSeletorWhatsApp) global.crmAbrirSeletorWhatsApp({ telefone: lead.telefone, nome: lead.nome || '', texto });
      else if (lead.telefone) global.open('https://wa.me/55' + telNorm(lead.telefone) + '?text=' + encodeURIComponent(texto), '_blank');
    }));
  }

  async function salvarLeadCampos(lead, campos, acao) {
    await global.db.collection('leads').doc(lead.id).update({ ...campos, updatedAt: new Date().toISOString() });
    Object.assign(lead, campos);
    if (global.logAuditoria) await global.logAuditoria(acao, { leadId: lead.id });
    global.renderLeads && global.renderLeads(); global.renderPipeline && global.renderPipeline(); renderPainel();
  }
  async function definirProximaAcao(lead) {
    const acao = prompt('Próxima ação (ex.: ligar, mandar proposta, cobrar documentos):', lead.proximaAcao || '');
    if (!acao || !acao.trim()) return;
    const data = prompt('Data da próxima ação (AAAA-MM-DD):', lead.proximaAcaoData || new Date().toISOString().slice(0, 10));
    if (!/^\d{4}-\d{2}-\d{2}$/.test(data || '')) return toast('Data inválida. Use AAAA-MM-DD.', 'warning');
    try { await salvarLeadCampos(lead, { proximaAcao: acao.trim().slice(0, 200), proximaAcaoData: data }, 'NEXT_ACTION');
      toast('Próxima ação salva.', 'success'); }
    catch (e) { toast('Não consegui salvar a ação.', 'danger'); }
  }
  async function registrarWhats(lead, texto, origem, direcao) {
    try { const historicoWhatsApp = registrarHistorico(lead, { texto, origem: origem || 'crm', direcao,
      por: (global.currentUser && global.currentUser.email) || '' });
      await salvarLeadCampos(lead, { historicoWhatsApp, ultimoContato: new Date().toISOString() }, 'WHATSAPP_LOG'); } catch (e) {}
  }
  /* 14: exige próxima ação ao salvar lead não-final (campos injetados no modal) */
  function injetarCamposModal() {
    const modal = document.getElementById('modalNovoLead'); if (!modal || document.getElementById('novoLeadProximaAcao')) return;
    const obs = document.getElementById('novoLeadObs'); if (!obs) return;
    const div = document.createElement('div'); div.className = 'mb-3';
    div.innerHTML = '<label class="small fw-bold" for="novoLeadProximaAcao">Próxima ação *</label>' +
      '<input type="text" id="novoLeadProximaAcao" class="form-control" maxlength="200" placeholder="Ex.: ligar / mandar proposta / cobrar documentos">' +
      '<label class="small fw-bold mt-2" for="novoLeadProximaAcaoData">Data da próxima ação *</label>' +
      '<input type="date" id="novoLeadProximaAcaoData" class="form-control">';
    (obs.closest('.mb-3') || obs).after(div);
  }
  function envolverSalvar() {
    if (!global.salvarNovoLead || global.salvarNovoLead.__crmOperacao) return;
    const original = global.salvarNovoLead;
    const wrapped = async function () {
      injetarCamposModal();
      const status = (document.getElementById('novoLeadStatus') || {}).value || '';
      const acao = ((document.getElementById('novoLeadProximaAcao') || {}).value || '').trim();
      const data = (document.getElementById('novoLeadProximaAcaoData') || {}).value || '';
      const idEdit = (document.getElementById('novoLeadId') || {}).value || '';
      const existente = idEdit ? leads().find(l => l.id === idEdit) : null;
      if (!FINAL.test(status) && !(acao && data) && !(existente && existente.proximaAcao && existente.proximaAcaoData))
        return toast('Defina a próxima ação e a data antes de salvar.', 'warning');
      await original.apply(this, arguments);
      if (acao && data) { const tel = telNorm((document.getElementById('novoLeadTelefone') || {}).value);
        const lead = existente || leads().find(l => telNorm(l.telefone) === tel);
        if (lead) try { await salvarLeadCampos(lead, { proximaAcao: acao.slice(0, 200), proximaAcaoData: data }, 'NEXT_ACTION'); } catch (e) {} }
    };
    wrapped.__crmOperacao = true; global.salvarNovoLead = wrapped;
  }
  /* 15: registra abertura de conversa pelo CRM (não lê WhatsApp automaticamente) */
  function envolverContatar() {
    if (!global.contatarWhatsApp || global.contatarWhatsApp.__crmOperacao) return;
    const original = global.contatarWhatsApp;
    const wrapped = function (id) { const lead = leads().find(l => l.id === id);
      if (lead) registrarWhats(lead, 'Conversa aberta pelo CRM', 'crm', 'enviada');
      return original.apply(this, arguments); };
    wrapped.__crmOperacao = true; global.contatarWhatsApp = wrapped;
  }

  const obs = new MutationObserver(() => { enfeitarCards(); painel(); });
  document.addEventListener('DOMContentLoaded', () => { painel(); enfeitarCards();
    obs.observe(document.body, { childList: true, subtree: true }); [injetarCamposModal, envolverSalvar, envolverContatar].forEach(fn => { try { fn(); } catch (e) { console.warn('crm-operacao:', e); } }); });
})(typeof window !== 'undefined' ? window : globalThis);
