/* Etapa 2 (funil e ficha) da lista 360 — 23/12/2026.
   10) Acoes em massa no funil/lista: checkbox por lead, selecionar
       visiveis, mover de coluna, etiquetar e atribuir responsavel
       (atribuir so gerente/supervisor, pela mesma API 'assign' da
       equipe), com confirmacao mostrando a contagem, desfazer e
       historico/auditoria por lead.
   12) Motivo de perda estruturado (lista fechada + outro com texto)
       ao mover para Perfil Invalido — no arrastar, na massa e na
       ficha. Grava motivoPerda (rotulo, alimenta a conversao por
       campanha e os relatorios existentes) + motivoPerdaCodigo.
   13) Reativacao 30/60/90 dias: visao separada por faixa de quem
       esfriou, abordagem sugerida pronta para copiar (sem saudacao,
       sem envio automatico), fora encerrados/sem interesse/
       Waldemir/Jamile e retorno futuro.
   16) Carteira do cliente na ficha: plano atual, operadora,
       vigencia, vidas/dependentes, valor e status — editavel,
       pre-preenchida so com dados reais da ficha/cliente vinculado.
   17) Documentos na ficha com checklist (RG/CNH, CPF, comprovante
       de endereco; CNPJ/cartao quando PJ): pendente/recebido/
       ilegive, data e quem marcou. Foto do documento pelo celular
       (camera/galeria) anexada no item: sobe comprimida para o
       Vercel Blob PRIVADO ja usado pelo CRM (kind=anexo, prefixo da
       organizacao), sem link publico — previa e exclusao so dentro
       da ficha autenticada, com confirmacao.
   Isolamento: so leads ja carregados no escopo do papel
   (window.leadsData); gravacao pela mesma rota das telas atuais
   (db.collection com wrapper de equipe / API assign). Nada de
   Portais, MFA opcional, sem mensagem automatica a cliente,
   nunca confirma carencia. */
(function (window, document) {
  'use strict';

  const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
  const norm = v => String(v || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase('pt-BR').trim();

  function acessoAtivo() {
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
  function toast(msg, tipo) {
    if (typeof window.showToast === 'function') window.showToast(msg, tipo || 'info');
  }
  function leads() { return Array.isArray(window.leadsData) ? window.leadsData : []; }
  function leadPorId(id) { return leads().find(l => l && l.id === id) || null; }
  function meuNome() {
    const p = window.currentProfile || {};
    return p.nome || window.currentUser?.displayName || window.currentUser?.email || 'Você';
  }
  function agoraIso() { return new Date().toISOString(); }
  function dataCurta(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    return isNaN(d.getTime()) ? '' : d.toLocaleDateString('pt-BR');
  }

  // ---------- 12) Motivo de perda estruturado ----------
  const MOTIVOS_PERDA = [
    { codigo: 'sem_interesse', rotulo: 'Sem interesse' },
    { codigo: 'clicou_por_erro', rotulo: 'Clicou por erro' },
    { codigo: 'ja_tem_plano', rotulo: 'Já tem plano' },
    { codigo: 'preco', rotulo: 'Preço' },
    { codigo: 'sem_cnpj_caepf', rotulo: 'Sem CNPJ/CAEPF' },
    { codigo: 'fora_da_praca', rotulo: 'Fora da praça' },
    { codigo: 'nao_respondeu', rotulo: 'Não respondeu' },
    { codigo: 'outro', rotulo: 'Outro' }
  ];
  function motivoPorCodigo(codigo) {
    return MOTIVOS_PERDA.find(m => m.codigo === codigo) || null;
  }
  // Texto livre legado -> codigo da lista (relatorios antigos nao quebram).
  function codigoDoMotivo(texto) {
    const t = norm(texto);
    if (!t) return '';
    const direto = MOTIVOS_PERDA.find(m => norm(m.rotulo) === t || m.codigo === t);
    if (direto) return direto.codigo;
    if (/sem interesse|nao quer|nao tenho interesse|desist/.test(t)) return 'sem_interesse';
    if (/erro|engano|clicou/.test(t)) return 'clicou_por_erro';
    if (/ja tem|ja possui|outro plano|concorr/.test(t)) return 'ja_tem_plano';
    if (/preco|caro|valor|orcamento/.test(t)) return 'preco';
    if (/cnpj|caepf|mei|empresa/.test(t)) return 'sem_cnpj_caepf';
    if (/praca|cidade|regiao|fora/.test(t)) return 'fora_da_praca';
    if (/nao responde|sem retorno|sumiu|sem resposta/.test(t)) return 'nao_respondeu';
    return 'outro';
  }
  // {codigo, textoOutro} -> {motivoPerda (rotulo p/ relatorio), motivoPerdaCodigo}
  function montarMotivo(codigo, textoOutro) {
    const m = motivoPorCodigo(codigo);
    if (!m) return null;
    if (codigo === 'outro') {
      const texto = String(textoOutro || '').trim().replace(/\s+/g, ' ').slice(0, 300);
      if (!texto) return null;
      return { motivoPerda: texto, motivoPerdaCodigo: 'outro' };
    }
    return { motivoPerda: m.rotulo, motivoPerdaCodigo: m.codigo };
  }

  // ---------- colunas do funil (mesmas do index) ----------
  const COLUNAS = [
    { nome: 'Disponíveis', status: 'Disponível' },
    { nome: 'Em Atendimento', status: 'Em Atendimento' },
    { nome: 'Em Negociação', status: 'Em Negociação' },
    { nome: 'Perfil Inválido', status: 'Perfil Inválido' },
    { nome: 'Convertido', status: 'Convertido' }
  ];
  function colunaLead(status) {
    const st = String(status || 'Novo').trim();
    if (['Novo', 'Disponível', 'Disponíveis', ''].includes(st)) return 'Disponíveis';
    if (['Em Atendimento', 'Em contato', 'Em Cadência', 'Contato'].includes(st)) return 'Em Atendimento';
    if (['Em Negociação', 'Proposta enviada', 'Em análise', 'Documentação pendente', 'Negociação'].includes(st)) return 'Em Negociação';
    if (['Perfil Inválido', 'Perdido', 'Desistiu'].includes(st)) return 'Perfil Inválido';
    if (['Convertido', 'Implantado', 'Vendido'].includes(st)) return 'Convertido';
    return 'Em Atendimento';
  }
  const STATUS_FINAIS = ['Convertido', 'Perfil Inválido'];

  // ---------- 13) Reativacao 30/60/90 ----------
  // Fora da fila: finalizado, sem interesse, encerrado, retorno futuro
  // e os nomes que o Leonardo mandou nao reabordar (Waldemir/Jamile).
  const NOMES_FORA_REATIVACAO = ['waldemir', 'jamile'];
  function diasSemContato(lead, hoje) {
    const ref = lead?.ultimoContato || lead?.ultimaAtividade || lead?.updatedAt || lead?.abertura;
    if (!ref) return null;
    const d = new Date(ref);
    if (isNaN(d.getTime())) return null;
    const base = hoje ? new Date(hoje) : new Date();
    return Math.floor((base - d) / 86400000);
  }
  function foraDaReativacao(lead, hoje) {
    if (!lead) return true;
    if (STATUS_FINAIS.includes(colunaLead(lead.status))) return true;
    if (lead.encerrado === true || lead.semInteresse === true || lead.naoContatar === true) return true;
    const codigo = lead.motivoPerdaCodigo || codigoDoMotivo(lead.motivoPerda || '');
    if (codigo === 'sem_interesse' || codigo === 'clicou_por_erro') return true;
    const nome = norm(lead.nome).split(' ')[0];
    if (NOMES_FORA_REATIVACAO.includes(nome)) return true;
    const retorno = String(lead.dataRetorno || lead.followUpDate || '').slice(0, 10);
    const dia = (hoje ? new Date(hoje) : new Date()).toISOString().slice(0, 10);
    if (retorno && retorno > dia) return true; // retorno futuro combinado
    return false;
  }
  function faixaReativacao(lead, hoje) {
    if (foraDaReativacao(lead, hoje)) return null;
    const dias = diasSemContato(lead, hoje);
    if (dias == null || dias < 30) return null;
    if (dias < 60) return 30;
    if (dias < 90) return 60;
    return 90;
  }
  function filaReativacao(lista, hoje) {
    const faixas = { 30: [], 60: [], 90: [] };
    (lista || []).forEach(lead => {
      const faixa = faixaReativacao(lead, hoje);
      if (faixa) faixas[faixa].push({ lead, dias: diasSemContato(lead, hoje) });
    });
    [30, 60, 90].forEach(f => faixas[f].sort((a, b) => b.dias - a.dias));
    return faixas;
  }
  // Abordagem pronta para copiar: sem saudacao, direta, sem promessa
  // de carencia/preco; so usa dado real da ficha (cidade/plano atual).
  function abordagemReativacao(lead, faixa) {
    const nome = String(lead?.nome || '').trim().split(' ')[0];
    const cidade = String(lead?.cidade || '').trim();
    const operadora = String(lead?.carteira?.operadora || lead?.operadoraAtual || '').trim();
    const abertura = nome ? `${nome}, ` : '';
    if (faixa >= 90) {
      return `${abertura}retomando por aqui: ainda faz sentido eu montar uma simulação de plano de saúde${cidade ? ` para ${cidade}` : ''} para você comparar com calma? Se não for o momento, me fala que eu encerro por aqui sem insistir.`;
    }
    if (faixa >= 60) {
      return `${abertura}faz um tempo que a gente conversou sobre plano de saúde${operadora ? ` (você tinha ${operadora})` : ''}. Quer que eu atualize a simulação com os valores de agora para você comparar?`;
    }
    return `${abertura}passando para retomar nossa conversa sobre o plano de saúde${cidade ? ` em ${cidade}` : ''}. Posso te mandar a simulação atualizada para você avaliar sem compromisso?`;
  }

  // ---------- 16) Carteira ----------
  const STATUS_CARTEIRA = [
    { codigo: 'sem_plano', rotulo: 'Sem plano' },
    { codigo: 'ativo', rotulo: 'Ativo' },
    { codigo: 'aguardando', rotulo: 'Aguardando implantação' },
    { codigo: 'cancelado', rotulo: 'Cancelado' }
  ];
  function clienteVinculado(lead, clientes) {
    if (!lead || !Array.isArray(clientes)) return null;
    const digitos = v => String(v || '').replace(/\D/g, '');
    const tel = digitos(lead.telefoneNormalizado || lead.telefone).slice(-11);
    return clientes.find(c => c && (c.leadId === lead.id || c.id === lead.clienteId))
      || clientes.find(c => c && tel.length >= 10
        && digitos(c.telefoneNormalizado || c.telefoneTitular).slice(-11) === tel)
      || null;
  }
  // Visao unica da carteira: lead.carteira manda; sem ela, so o que ja
  // existe de real na ficha (operadora/vigencia) ou no cliente
  // vinculado (plano/valor/vidas). Nada inventado.
  function carteiraDe(lead, cliente) {
    const c = (lead && lead.carteira) || {};
    const valorCliente = cliente
      ? (cliente.valorComDescontoNum ?? cliente.valorComDesconto ?? cliente.valorSemDescontoNum ?? '')
      : '';
    return {
      planoAtual: c.planoAtual || cliente?.plano || cliente?.modalidadePlano || '',
      operadora: c.operadora || lead?.operadoraAtual || cliente?.operadora || cliente?.administradora || '',
      vigencia: c.vigencia || lead?.vigenciaAtual || cliente?.vigencia || cliente?.dataVigencia || '',
      vidas: c.vidas ?? lead?.qtdVidas ?? cliente?.qtdVidas ?? '',
      dependentes: Array.isArray(c.dependentes) ? c.dependentes
        : (Array.isArray(cliente?.dependentes)
          ? cliente.dependentes.map(d => (typeof d === 'string' ? d : (d?.nome || ''))).filter(Boolean)
          : []),
      valorMensal: c.valorMensal ?? (valorCliente === '' ? '' : valorCliente),
      status: c.status || (cliente ? 'aguardando' : 'sem_plano'),
      atualizadoEm: c.atualizadoEm || '',
      atualizadoPorNome: c.atualizadoPorNome || ''
    };
  }

  // ---------- 17) Documentos / checklist ----------
  const DOCS_BASE = [
    { codigo: 'rg_cnh', rotulo: 'RG ou CNH' },
    { codigo: 'cpf', rotulo: 'CPF' },
    { codigo: 'endereco', rotulo: 'Comprovante de endereço' }
  ];
  const DOCS_PJ = [
    { codigo: 'cnpj', rotulo: 'CNPJ / cartão CNPJ' },
    { codigo: 'contrato_social', rotulo: 'Contrato social ou CCMEI' }
  ];
  const STATUS_DOC = [
    { codigo: 'pendente', rotulo: 'Pendente', icone: 'bi-hourglass-split' },
    { codigo: 'recebido', rotulo: 'Recebido', icone: 'bi-check-circle-fill' },
    { codigo: 'ilegivel', rotulo: 'Ilegível — pedir de novo', icone: 'bi-exclamation-triangle-fill' }
  ];
  function ehPj(lead) {
    if (!lead) return false;
    if (lead.documentoEmpresa || lead.cnpj) return true;
    return /empresa|pj|mei|caepf|cnpj/i.test(
      [lead.paraQuem, lead.tipo, lead.tipoCliente, lead.modalidadePlano, lead.quiz?.modalidade]
        .filter(Boolean).join(' '));
  }
  function itensChecklist(lead) {
    return ehPj(lead) ? [...DOCS_BASE, ...DOCS_PJ] : [...DOCS_BASE];
  }
  function checklistDe(lead) {
    const salvo = (lead && lead.documentosChecklist) || {};
    const saida = {};
    itensChecklist(lead).forEach(item => {
      const atual = salvo[item.codigo] || {};
      saida[item.codigo] = {
        status: STATUS_DOC.some(s => s.codigo === atual.status) ? atual.status : 'pendente',
        marcadoEm: atual.marcadoEm || '',
        marcadoPorNome: atual.marcadoPorNome || '',
        arquivoPathname: atual.arquivoPathname || '',
        arquivoNome: atual.arquivoNome || '',
        arquivoEm: atual.arquivoEm || ''
      };
    });
    return saida;
  }
  function resumoChecklist(lead) {
    const itens = itensChecklist(lead);
    const checklist = checklistDe(lead);
    const recebidos = itens.filter(i => checklist[i.codigo].status === 'recebido').length;
    return { recebidos, total: itens.length, completo: recebidos === itens.length };
  }

  // ---------- Carimbos de etapa (28/12/2026) ----------
  // Mesma regra do servidor (lib/origem.js): carimba uma vez, na
  // transição que completa a etapa; legado sem carimbo não ganha
  // data retroativa. antes/depois são visões do lead (depois mesclado).
  const STATUS_PROPOSTA = ['Em Negociação', 'Proposta enviada', 'Em análise',
    'Documentação pendente', 'Negociação'];
  const STATUS_VENDA = ['Convertido', 'Implantado', 'Vendido'];
  function triagemCompletaDados(registro) {
    if (!registro) return false;
    const quiz = registro.quiz || {};
    const cidade = String(registro.cidade || quiz.cidadeUf || '').trim();
    const idades = String(registro.idades || quiz.idades || '').trim();
    if (!cidade || !idades) return false;
    if (String(registro.documentoEmpresa || registro.cnpj || '').trim()) return true;
    return /so eu|familia|pessoa fisica|^pf$/.test(
      norm(registro.paraQuem || quiz.paraQuem || quiz.modalidade || ''));
  }
  function carimbosTransicao(antes, depois, agora) {
    const a = antes || {};
    const d = depois || {};
    const patch = {};
    if (!a.triagemCompletaEm && !triagemCompletaDados(a) && triagemCompletaDados(d)) {
      patch.triagemCompletaEm = agora;
    }
    const propostaAntes = STATUS_PROPOSTA.includes(a.status) || STATUS_VENDA.includes(a.status);
    const propostaDepois = STATUS_PROPOSTA.includes(d.status) || STATUS_VENDA.includes(d.status);
    if (!a.propostaEnviadaEm && propostaDepois && !propostaAntes) {
      patch.propostaEnviadaEm = agora;
    }
    if (!a.documentosRecebidosEm && !resumoChecklist(a).completo
      && resumoChecklist(d).completo) {
      patch.documentosRecebidosEm = agora;
    }
    if (!a.vendaEm && !STATUS_VENDA.includes(a.status) && STATUS_VENDA.includes(d.status)) {
      patch.vendaEm = agora;
    }
    return patch;
  }

  // ---------- 10) Acoes em massa (plano puro, testavel) ----------
  // acao: {tipo:'mover', coluna, motivo} | {tipo:'etiqueta', etiqueta}
  //       | {tipo:'atribuir', responsavelId}
  // Devolve por lead {id, antes, depois} p/ gravar e desfazer.
  function planoMassa(lista, acao, ctx) {
    const agora = (ctx && ctx.agora) || agoraIso();
    const por = (ctx && ctx.por) || '';
    const porNome = (ctx && ctx.porNome) || '';
    return (lista || []).filter(Boolean).map(lead => {
      const antes = {
        status: lead.status || 'Novo',
        motivoPerda: lead.motivoPerda || '',
        motivoPerdaCodigo: lead.motivoPerdaCodigo || '',
        etiquetas: Array.isArray(lead.etiquetas) ? [...lead.etiquetas] : [],
        responsavelId: lead.responsavelId || lead.vendedorId || ''
      };
      let depois = null;
      let historico = null;
      if (acao.tipo === 'mover') {
        const coluna = COLUNAS.find(c => c.nome === acao.coluna);
        if (!coluna || colunaLead(lead.status) === acao.coluna) return { id: lead.id, antes, depois, historico };
        depois = { status: coluna.status,
          ...carimbosTransicao(lead, { ...lead, status: coluna.status }, agora) };
        if (acao.coluna === 'Perfil Inválido' && acao.motivo) {
          depois.motivoPerda = acao.motivo.motivoPerda;
          depois.motivoPerdaCodigo = acao.motivo.motivoPerdaCodigo;
        }
        historico = {
          de: antes.status, para: coluna.status, em: agora, por,
          motivo: depois.motivoPerda || '', via: 'massa'
        };
      } else if (acao.tipo === 'etiqueta') {
        const etiqueta = String(acao.etiqueta || '').trim().slice(0, 60);
        if (!etiqueta || antes.etiquetas.some(e => norm(typeof e === 'object' ? e.name : e) === norm(etiqueta))) {
          return { id: lead.id, antes, depois, historico };
        }
        depois = { etiquetas: [...antes.etiquetas, etiqueta] };
        historico = { acao: 'etiqueta', detalhe: etiqueta, em: agora, por, porNome, via: 'massa' };
      } else if (acao.tipo === 'atribuir') {
        if ((antes.responsavelId || '') === (acao.responsavelId || '')) {
          return { id: lead.id, antes, depois, historico };
        }
        depois = { responsavelId: acao.responsavelId || '' };
        historico = {
          acao: 'atribuir', de: antes.responsavelId, para: acao.responsavelId || '',
          em: agora, por, porNome, via: 'massa'
        };
      }
      return { id: lead.id, antes, depois, historico };
    });
  }

  // ================= UI =================
  const estado = {
    selecionados: new Set(),
    ultimoDesfazer: null,
    reativacaoAberta: false,
    fichaLeadId: null,
    previews: {}
  };

  function membrosAtribuiveis() {
    try {
      return typeof window.crmEquipeMembrosAtribuiveis === 'function'
        ? window.crmEquipeMembrosAtribuiveis() : [];
    } catch (_) { return []; }
  }
  function podeAtribuir() { return ['gerente', 'supervisor'].includes(papelAtual()); }

  async function gravarLead(id, campos) {
    const antes = leadPorId(id) ? { ...leadPorId(id) } : null;
    await window.db.collection('leads').doc(id).update(campos);
    const lead = leadPorId(id);
    if (lead) Object.assign(lead, campos);
    // Sinal qualificado CRM->Meta na transicao de etapa (consentimento
    // e payload minimo tratados em crm-meta-venda.js/servidor).
    if (antes) window.crmNotificarVendaMeta?.(antes, { ...antes, ...campos, id });
  }
  async function auditar(acao, detalhes) {
    try {
      if (typeof window.logAuditoria === 'function') await window.logAuditoria(acao, detalhes);
    } catch (_) {}
  }
  function rerenderFunil() {
    if (typeof window.renderPipeline === 'function') window.renderPipeline();
    if (typeof window.renderLeads === 'function') window.renderLeads();
  }

  // ----- modal generico (confirmacao / motivo) -----
  function abrirModal({ titulo, corpoHtml, rotuloConfirmar, perigo }) {
    return new Promise(resolve => {
      document.getElementById('crm360Modal')?.remove();
      const fundo = document.createElement('div');
      fundo.id = 'crm360Modal';
      fundo.className = 'crm360-modal-fundo show';
      fundo.innerHTML = `
        <div class="crm360-modal-card" role="dialog" aria-modal="true" aria-label="${esc(titulo)}">
          <div class="crm360-modal-topo"><strong>${esc(titulo)}</strong>
            <button type="button" class="btn-close" data-crm360-fechar aria-label="Fechar"></button></div>
          <div class="crm360-modal-corpo">${corpoHtml}</div>
          <div class="crm360-modal-acoes">
            <button type="button" class="btn btn-outline-secondary" data-crm360-fechar>Cancelar</button>
            <button type="button" class="btn ${perigo ? 'btn-danger' : 'btn-primary'}" data-crm360-confirmar>${esc(rotuloConfirmar || 'Confirmar')}</button>
          </div>
        </div>`;
      document.body.appendChild(fundo);
      const fechar = valor => { fundo.remove(); resolve(valor); };
      fundo.addEventListener('click', evento => {
        if (evento.target === fundo || evento.target.closest('[data-crm360-fechar]')) fechar(null);
      });
      fundo.querySelector('[data-crm360-confirmar]').addEventListener('click', () => fechar(fundo));
      fundo.querySelector('select, input, textarea, [data-crm360-confirmar]')?.focus();
    });
  }

  // 12) Pede o motivo estruturado com validacao antes de fechar;
  // resolve {motivoPerda, motivoPerdaCodigo} ou null (cancelou).
  function pedirMotivoPerdaValidado(quantidade) {
    return new Promise(resolve => {
      document.getElementById('crm360Modal')?.remove();
      const fundo = document.createElement('div');
      fundo.id = 'crm360Modal';
      fundo.className = 'crm360-modal-fundo show';
      const opcoes = MOTIVOS_PERDA.map(m =>
        `<label class="crm360-motivo-opcao"><input type="radio" name="crm360Motivo" value="${m.codigo}">
         <span>${esc(m.rotulo)}</span></label>`).join('');
      fundo.innerHTML = `
        <div class="crm360-modal-card" role="dialog" aria-modal="true" aria-label="Motivo de perda">
          <div class="crm360-modal-topo"><strong>${quantidade > 1
            ? `Motivo de perda — ${quantidade} leads para Perfil Inválido`
            : 'Motivo de perda — Perfil Inválido'}</strong>
            <button type="button" class="btn-close" data-fechar aria-label="Fechar"></button></div>
          <div class="crm360-modal-corpo">
            <p class="small text-muted">Escolha o motivo. Ele entra nos relatórios e na conversão por campanha.</p>
            <div class="crm360-motivos" role="radiogroup" aria-label="Motivo de perda">${opcoes}</div>
            <input type="text" class="form-control mt-2" id="crm360MotivoOutro" maxlength="300"
              placeholder="Descreva o motivo (obrigatório em Outro)" style="display:none">
            <div class="text-danger small mt-2" id="crm360MotivoErro" role="alert"></div>
          </div>
          <div class="crm360-modal-acoes">
            <button type="button" class="btn btn-outline-secondary" data-fechar>Cancelar</button>
            <button type="button" class="btn btn-danger" data-confirmar>Mover para Perfil Inválido</button>
          </div>
        </div>`;
      document.body.appendChild(fundo);
      const outro = fundo.querySelector('#crm360MotivoOutro');
      fundo.addEventListener('change', evento => {
        if (evento.target.name === 'crm360Motivo') {
          outro.style.display = evento.target.value === 'outro' ? '' : 'none';
          if (evento.target.value === 'outro') outro.focus();
        }
      });
      const fechar = valor => { fundo.remove(); resolve(valor); };
      fundo.addEventListener('click', evento => {
        if (evento.target === fundo || evento.target.closest('[data-fechar]')) fechar(null);
      });
      fundo.querySelector('[data-confirmar]').addEventListener('click', () => {
        const codigo = fundo.querySelector('input[name="crm360Motivo"]:checked')?.value || '';
        const motivo = montarMotivo(codigo, outro.value);
        if (!motivo) {
          fundo.querySelector('#crm360MotivoErro').textContent = codigo === 'outro'
            ? 'Descreva o motivo em Outro para continuar.'
            : 'Escolha um motivo da lista para continuar.';
          return;
        }
        fechar(motivo);
      });
      fundo.querySelector('input[name="crm360Motivo"]')?.focus();
    });
  }

  // ----- 10) selecao + barra de massa -----
  function idsVisiveis() {
    const ids = [];
    document.querySelectorAll('#pipelineContainer .lead-card[data-lead-id], #leadsBody tr[data-lead-id]')
      .forEach(el => { const id = el.getAttribute('data-lead-id'); if (id && !ids.includes(id)) ids.push(id); });
    return ids.filter(id => leadPorId(id));
  }
  function atualizarBarraMassa() {
    const barra = document.getElementById('crm360BarraMassa');
    if (!barra) return;
    const n = estado.selecionados.size;
    barra.classList.toggle('show', n > 0);
    const rotulo = barra.querySelector('[data-massa-contagem]');
    if (rotulo) rotulo.textContent = n === 1 ? '1 lead selecionado' : `${n} leads selecionados`;
    document.querySelectorAll('[data-crm360-selecionar]').forEach(caixa => {
      caixa.checked = estado.selecionados.has(caixa.getAttribute('data-crm360-selecionar'));
      caixa.closest('.lead-card, tr')?.classList.toggle('crm360-selecionado', caixa.checked);
    });
  }
  function injetarCheckboxes() {
    if (!acessoAtivo()) return;
    document.querySelectorAll('#pipelineContainer .lead-card[data-lead-id]').forEach(card => {
      if (card.querySelector('[data-crm360-selecionar]')) return;
      const id = card.getAttribute('data-lead-id');
      const rotulo = document.createElement('label');
      rotulo.className = 'crm360-check';
      rotulo.title = 'Selecionar para ação em massa';
      rotulo.innerHTML = `<input type="checkbox" data-crm360-selecionar="${esc(id)}" aria-label="Selecionar lead para ação em massa">`;
      rotulo.addEventListener('click', evento => evento.stopPropagation());
      rotulo.querySelector('input').addEventListener('change', evento => {
        if (evento.target.checked) estado.selecionados.add(id);
        else estado.selecionados.delete(id);
        atualizarBarraMassa();
      });
      card.prepend(rotulo);
    });
    document.querySelectorAll('#leadsBody tr[data-lead-id]').forEach(linha => {
      if (linha.querySelector('[data-crm360-selecionar]')) return;
      const id = linha.getAttribute('data-lead-id');
      const celula = document.createElement('td');
      celula.className = 'crm360-check-celula';
      celula.innerHTML = `<input type="checkbox" data-crm360-selecionar="${esc(id)}" aria-label="Selecionar lead para ação em massa">`;
      celula.querySelector('input').addEventListener('change', evento => {
        if (evento.target.checked) estado.selecionados.add(id);
        else estado.selecionados.delete(id);
        atualizarBarraMassa();
      });
      linha.prepend(celula);
    });
    atualizarBarraMassa();
  }

  function montarBarraMassa() {
    if (document.getElementById('crm360BarraMassa')) return;
    const aba = document.getElementById('leadsTab');
    if (!aba) return;
    const barra = document.createElement('div');
    barra.id = 'crm360BarraMassa';
    barra.className = 'crm360-barra-massa';
    barra.setAttribute('role', 'region');
    barra.setAttribute('aria-label', 'Ações em massa nos leads selecionados');
    const colunas = COLUNAS.map(c => `<option value="${esc(c.nome)}">${esc(c.nome)}</option>`).join('');
    barra.innerHTML = `
      <strong data-massa-contagem>0 leads selecionados</strong>
      <label class="crm360-massa-campo">Mover para
        <select class="form-select form-select-sm" id="crm360MassaColuna">
          <option value="">Escolha a coluna…</option>${colunas}
        </select></label>
      <button type="button" class="btn btn-primary btn-sm" data-massa="mover">Mover</button>
      <label class="crm360-massa-campo">Etiqueta
        <input type="text" class="form-control form-control-sm" id="crm360MassaEtiqueta"
          maxlength="60" placeholder="Ex.: Retorno janeiro" list="crm360EtiquetasConhecidas">
        <datalist id="crm360EtiquetasConhecidas"></datalist></label>
      <button type="button" class="btn btn-outline-primary btn-sm" data-massa="etiqueta">Etiquetar</button>
      <span data-massa-atribuir-wrap></span>
      <button type="button" class="btn btn-outline-secondary btn-sm" data-massa="limpar">Limpar seleção</button>`;
    aba.prepend(barra);
    barra.addEventListener('click', evento => {
      const botao = evento.target.closest('[data-massa]');
      if (!botao) return;
      const tipo = botao.getAttribute('data-massa');
      if (tipo === 'limpar') { estado.selecionados.clear(); atualizarBarraMassa(); return; }
      executarMassa(tipo);
    });
    atualizarAtribuirMassa();
    atualizarEtiquetasConhecidas();
  }
  function atualizarEtiquetasConhecidas() {
    const lista = document.getElementById('crm360EtiquetasConhecidas');
    if (!lista) return;
    const nomes = new Set();
    leads().forEach(l => (l.etiquetas || []).forEach(e =>
      nomes.add(typeof e === 'object' ? e.name : e)));
    lista.innerHTML = [...nomes].filter(Boolean).slice(0, 60)
      .map(n => `<option value="${esc(n)}">`).join('');
  }
  function atualizarAtribuirMassa() {
    const wrap = document.querySelector('[data-massa-atribuir-wrap]');
    if (!wrap) return;
    if (!podeAtribuir()) { wrap.innerHTML = ''; return; }
    const membros = membrosAtribuiveis();
    wrap.innerHTML = `
      <label class="crm360-massa-campo">Responsável
        <select class="form-select form-select-sm" id="crm360MassaResponsavel">
          <option value="">Escolha…</option>
          ${membros.map(m => `<option value="${esc(m.uid)}">${esc(m.nome || m.email || m.uid)}</option>`).join('')}
        </select></label>
      <button type="button" class="btn btn-outline-primary btn-sm" data-massa="atribuir">Atribuir</button>`;
  }

  function montarToolbarFunil() {
    if (document.getElementById('crm360ToolbarFunil')) return;
    const alvo = document.querySelector('#leadsTab .lead-filtros-acoes')
      || document.getElementById('leadViewContainer');
    if (!alvo) return;
    const barra = document.createElement('div');
    barra.id = 'crm360ToolbarFunil';
    barra.className = 'crm360-toolbar-funil';
    barra.innerHTML = `
      <button type="button" class="btn btn-outline-primary btn-sm" data-funil="selecionar-visiveis">
        <i class="bi bi-check2-square"></i> Selecionar visíveis</button>
      <button type="button" class="btn btn-outline-primary btn-sm" data-funil="reativacao"
        aria-pressed="false"><i class="bi bi-arrow-counterclockwise"></i> Reativação 30/60/90</button>
      <span class="small text-muted">Marque os leads nos cards ou na lista para mover, etiquetar${podeAtribuir() ? ' ou atribuir' : ''} em massa.</span>`;
    alvo.parentNode.insertBefore(barra, alvo.nextSibling);
    barra.addEventListener('click', evento => {
      const botao = evento.target.closest('[data-funil]');
      if (!botao) return;
      if (botao.getAttribute('data-funil') === 'selecionar-visiveis') {
        idsVisiveis().forEach(id => estado.selecionados.add(id));
        atualizarBarraMassa();
        toast(`${estado.selecionados.size} lead(s) selecionado(s).`, 'info');
      } else {
        estado.reativacaoAberta = !estado.reativacaoAberta;
        botao.setAttribute('aria-pressed', String(estado.reativacaoAberta));
        renderReativacao();
      }
    });
  }

  async function confirmarMassa(descricao, afetados) {
    const nomes = afetados.slice(0, 8).map(l => esc(l.nome || 'Sem nome')).join(', ');
    const resto = afetados.length > 8 ? ` e mais ${afetados.length - 8}` : '';
    const fundo = await abrirModal({
      titulo: 'Confirmar ação em massa',
      corpoHtml: `<p>${esc(descricao)}</p>
        <p class="small text-muted">${afetados.length} lead(s): ${nomes}${resto}.
        Cada lead guarda o histórico da ação e dá para desfazer logo depois.</p>`,
      rotuloConfirmar: `Aplicar em ${afetados.length} lead(s)`
    });
    return !!fundo;
  }

  async function executarMassa(tipo) {
    if (!acessoAtivo()) return;
    const selecionados = [...estado.selecionados].map(leadPorId).filter(Boolean);
    if (!selecionados.length) { toast('Selecione ao menos um lead.', 'warning'); return; }
    let acao = null;
    let descricao = '';
    if (tipo === 'mover') {
      const coluna = document.getElementById('crm360MassaColuna')?.value || '';
      if (!coluna) { toast('Escolha a coluna de destino.', 'warning'); return; }
      acao = { tipo: 'mover', coluna };
      descricao = `Mover para a coluna "${coluna}".`;
      if (coluna === 'Perfil Inválido') {
        const motivo = await pedirMotivoPerdaValidado(selecionados.length);
        if (!motivo) return;
        acao.motivo = motivo;
        descricao = `Mover para Perfil Inválido com o motivo "${motivo.motivoPerda}".`;
      }
    } else if (tipo === 'etiqueta') {
      const etiqueta = document.getElementById('crm360MassaEtiqueta')?.value.trim() || '';
      if (!etiqueta) { toast('Digite a etiqueta.', 'warning'); return; }
      acao = { tipo: 'etiqueta', etiqueta };
      descricao = `Adicionar a etiqueta "${etiqueta}" (quem já tem, mantém).`;
    } else if (tipo === 'atribuir') {
      if (!podeAtribuir()) { toast('Atribuir responsável é só para gerente/supervisor.', 'warning'); return; }
      const responsavelId = document.getElementById('crm360MassaResponsavel')?.value || '';
      if (!responsavelId) { toast('Escolha o responsável.', 'warning'); return; }
      const membro = membrosAtribuiveis().find(m => m.uid === responsavelId);
      acao = { tipo: 'atribuir', responsavelId };
      descricao = `Atribuir para ${membro?.nome || membro?.email || 'o responsável escolhido'}.`;
    } else return;

    const plano = planoMassa(selecionados, acao, {
      por: window.currentUser.uid, porNome: meuNome()
    }).filter(p => p.depois);
    if (!plano.length) { toast('Nada muda nesses leads com essa ação.', 'info'); return; }
    const afetados = plano.map(p => leadPorId(p.id)).filter(Boolean);
    if (!(await confirmarMassa(descricao, afetados))) return;

    let feitos = 0;
    const falhas = [];
    for (const passo of plano) {
      try {
        if (acao.tipo === 'atribuir') {
          // Mesma API da equipe: valida papel/escopo no servidor e
          // grava historicoAtribuicao.
          await window.crmEquipeApi({
            action: 'assign', collection: 'leads', id: passo.id,
            responsavelId: acao.responsavelId
          });
          const lead = leadPorId(passo.id);
          if (lead) { lead.responsavelId = acao.responsavelId; lead.vendedorId = acao.responsavelId; }
          await gravarLead(passo.id, {
            historicoAcoes: [...(leadPorId(passo.id)?.historicoAcoes || []), passo.historico].slice(-100),
            updatedAt: agoraIso(), updatedBy: window.currentUser.uid
          });
        } else {
          const lead = leadPorId(passo.id);
          const campos = { ...passo.depois, updatedAt: agoraIso(), updatedBy: window.currentUser.uid };
          if (acao.tipo === 'mover') {
            campos.historicoStatus = [...(lead?.historicoStatus || []), passo.historico].slice(-50);
          }
          campos.historicoAcoes = [...(lead?.historicoAcoes || []), {
            ...(passo.historico || {}),
            acao: acao.tipo === 'mover' ? 'mover' : passo.historico?.acao,
            detalhe: acao.tipo === 'mover' ? acao.coluna : (passo.historico?.detalhe || '')
          }].slice(-100);
          await gravarLead(passo.id, campos);
          if (acao.tipo === 'mover' && STATUS_FINAIS.includes(acao.coluna)
            && typeof window.cancelarTarefasDoLead === 'function') {
            await window.cancelarTarefasDoLead(passo.id).catch(() => {});
          }
        }
        feitos += 1;
      } catch (erro) {
        falhas.push(`${leadPorId(passo.id)?.nome || passo.id}: ${erro.message || erro}`);
      }
    }
    await auditar('MASSA_' + acao.tipo.toUpperCase(), {
      quantidade: feitos, ids: plano.map(p => p.id),
      coluna: acao.coluna || '', etiqueta: acao.etiqueta || '',
      responsavelId: acao.responsavelId || '',
      motivoPerdaCodigo: acao.motivo?.motivoPerdaCodigo || ''
    });
    estado.ultimoDesfazer = { acao, plano: plano.slice(0, feitos), em: Date.now() };
    estado.selecionados.clear();
    rerenderFunil();
    atualizarBarraMassa();
    mostrarDesfazer(feitos, falhas);
  }

  function mostrarDesfazer(feitos, falhas) {
    document.getElementById('crm360Desfazer')?.remove();
    const caixa = document.createElement('div');
    caixa.id = 'crm360Desfazer';
    caixa.className = 'crm360-desfazer';
    caixa.setAttribute('role', 'status');
    caixa.innerHTML = `<span>${feitos} lead(s) atualizado(s)${falhas.length ? ` · ${falhas.length} falha(s): ${esc(falhas[0])}` : ''}.</span>
      <button type="button" class="btn btn-warning btn-sm" data-desfazer>Desfazer</button>
      <button type="button" class="btn btn-outline-secondary btn-sm" data-fechar-desfazer>Fechar</button>`;
    document.body.appendChild(caixa);
    const timer = setTimeout(() => caixa.remove(), 30000);
    caixa.addEventListener('click', async evento => {
      if (evento.target.closest('[data-fechar-desfazer]')) { clearTimeout(timer); caixa.remove(); return; }
      if (!evento.target.closest('[data-desfazer]')) return;
      clearTimeout(timer);
      caixa.remove();
      await desfazerUltimaMassa();
    });
  }

  async function desfazerUltimaMassa() {
    const ultimo = estado.ultimoDesfazer;
    if (!ultimo) return;
    estado.ultimoDesfazer = null;
    let feitos = 0;
    for (const passo of ultimo.plano) {
      try {
        if (ultimo.acao.tipo === 'atribuir') {
          await window.crmEquipeApi({
            action: 'assign', collection: 'leads', id: passo.id,
            responsavelId: passo.antes.responsavelId || null
          });
          const lead = leadPorId(passo.id);
          if (lead) { lead.responsavelId = passo.antes.responsavelId; lead.vendedorId = passo.antes.responsavelId; }
        } else {
          const lead = leadPorId(passo.id);
          const campos = {
            status: passo.antes.status,
            motivoPerda: passo.antes.motivoPerda,
            motivoPerdaCodigo: passo.antes.motivoPerdaCodigo,
            etiquetas: passo.antes.etiquetas,
            updatedAt: agoraIso(), updatedBy: window.currentUser.uid,
            historicoAcoes: [...(lead?.historicoAcoes || []), {
              acao: 'desfazer-massa', detalhe: ultimo.acao.tipo,
              em: agoraIso(), por: window.currentUser.uid, porNome: meuNome()
            }].slice(-100)
          };
          if (ultimo.acao.tipo === 'mover') {
            campos.historicoStatus = [...(lead?.historicoStatus || []), {
              de: passo.depois.status, para: passo.antes.status,
              em: agoraIso(), por: window.currentUser.uid, motivo: '', via: 'desfazer-massa'
            }].slice(-50);
          }
          await gravarLead(passo.id, campos);
        }
        feitos += 1;
      } catch (_) { /* lead fora do escopo: segue os demais */ }
    }
    await auditar('MASSA_DESFAZER', { quantidade: feitos, tipo: ultimo.acao.tipo });
    rerenderFunil();
    toast(`Desfeito em ${feitos} lead(s).`, 'success');
  }

  // ----- 13) visao de reativacao -----
  function renderReativacao() {
    let secao = document.getElementById('crm360Reativacao');
    if (!estado.reativacaoAberta) { secao?.remove(); return; }
    if (!secao) {
      secao = document.createElement('section');
      secao.id = 'crm360Reativacao';
      secao.className = 'card card-custom crm360-reativacao';
      secao.setAttribute('aria-label', 'Reativação de leads antigos');
      const alvo = document.getElementById('leadViewContainer');
      alvo?.parentNode.insertBefore(secao, alvo);
    }
    const faixas = filaReativacao(leads());
    const total = faixas[30].length + faixas[60].length + faixas[90].length;
    const bloco = faixa => {
      const itens = faixas[faixa];
      const rotulo = faixa === 90 ? '90+ dias' : `${faixa}–${faixa + 29} dias`;
      if (!itens.length) {
        return `<div class="crm360-reativacao-faixa"><h6>${rotulo} <span class="badge bg-secondary">0</span></h6>
          <p class="small text-muted mb-0">Ninguém esfriou nessa faixa.</p></div>`;
      }
      return `<div class="crm360-reativacao-faixa"><h6>${rotulo}
        <span class="badge bg-primary">${itens.length}</span></h6>
        ${itens.slice(0, 30).map(({ lead, dias }) => `
        <article class="crm360-reativacao-item">
          <div class="crm360-reativacao-topo">
            <strong>${esc(lead.nome || 'Sem nome')}</strong>
            <span class="small text-muted">${dias} dia(s) sem contato · ${esc(colunaLead(lead.status))}${lead.cidade ? ' · ' + esc(lead.cidade) : ''}</span>
          </div>
          <p class="crm360-abordagem">${esc(abordagemReativacao(lead, faixa))}</p>
          <div class="d-flex gap-2 flex-wrap">
            <button type="button" class="btn btn-outline-primary btn-sm" data-reativacao-copiar="${esc(lead.id)}" data-faixa="${faixa}">
              <i class="bi bi-clipboard"></i> Copiar abordagem</button>
            <button type="button" class="btn btn-outline-secondary btn-sm" data-reativacao-ficha="${esc(lead.id)}">
              <i class="bi bi-pencil-square"></i> Abrir ficha</button>
          </div>
        </article>`).join('')}
        ${itens.length > 30 ? `<p class="small text-muted">Mostrando 30 de ${itens.length}.</p>` : ''}
      </div>`;
    };
    secao.innerHTML = `
      <div class="d-flex justify-content-between align-items-center flex-wrap gap-2 mb-2">
        <h5 class="fw-bold mb-0"><i class="bi bi-arrow-counterclockwise me-2"></i>Reativação de leads antigos</h5>
        <span class="badge bg-primary">${total} na fila</span>
      </div>
      <p class="small text-muted">Quem esfriou há 30, 60 ou 90+ dias, no seu escopo. A abordagem é só para copiar e colar onde você atende — nada é enviado automaticamente. Fora da fila: convertidos, Perfil Inválido, sem interesse, encerrados e retorno futuro combinado.</p>
      <div class="crm360-reativacao-grade">${bloco(30)}${bloco(60)}${bloco(90)}</div>`;
    secao.querySelectorAll('[data-reativacao-copiar]').forEach(botao => {
      botao.addEventListener('click', async () => {
        const lead = leadPorId(botao.getAttribute('data-reativacao-copiar'));
        const texto = abordagemReativacao(lead, Number(botao.getAttribute('data-faixa')));
        try {
          await navigator.clipboard.writeText(texto);
          toast('Abordagem copiada. Cole onde você atende — nada foi enviado.', 'success');
        } catch (_) {
          toast('Não consegui copiar automaticamente. Selecione o texto e copie.', 'warning');
        }
      });
    });
    secao.querySelectorAll('[data-reativacao-ficha]').forEach(botao => {
      botao.addEventListener('click', () => window.editarLead?.(botao.getAttribute('data-reativacao-ficha')));
    });
  }

  // ----- 16+17) carteira e documentos na ficha -----
  function leadDaFicha() {
    const id = document.getElementById('novoLeadId')?.value || '';
    return id ? leadPorId(id) : null;
  }
  function montarSecoesFicha() {
    const corpo = document.querySelector('#modalNovoLead .modal-body');
    if (!corpo || document.getElementById('crm360FichaExtra')) return;
    const secao = document.createElement('div');
    secao.id = 'crm360FichaExtra';
    corpo.appendChild(secao);
    secao.addEventListener('click', evento => {
      const foto = evento.target.closest('[data-doc-foto]');
      if (foto) { secao.querySelector(`[data-doc-arquivo="${foto.getAttribute('data-doc-foto')}"]`)?.click(); return; }
      const galeria = evento.target.closest('[data-doc-galeria]');
      if (galeria) { secao.querySelector(`[data-doc-arquivo-galeria="${galeria.getAttribute('data-doc-galeria')}"]`)?.click(); return; }
      const ver = evento.target.closest('[data-doc-ver]');
      if (ver) { verDocumento(ver.getAttribute('data-doc-ver')); return; }
      const excluir = evento.target.closest('[data-doc-excluir]');
      if (excluir) { excluirDocumento(excluir.getAttribute('data-doc-excluir')); return; }
      if (evento.target.closest('[data-carteira-salvar]')) { salvarCarteira(); }
    });
    secao.addEventListener('change', evento => {
      const status = evento.target.closest('[data-doc-status]');
      if (status) { marcarDocumento(status.getAttribute('data-doc-status'), status.value); return; }
      const arquivo = evento.target.closest('[data-doc-arquivo], [data-doc-arquivo-galeria]');
      if (arquivo && arquivo.files?.[0]) {
        const codigo = arquivo.getAttribute('data-doc-arquivo')
          || arquivo.getAttribute('data-doc-arquivo-galeria');
        enviarFotoDocumento(codigo, arquivo.files[0]);
        arquivo.value = '';
      }
    });
  }

  function renderSecoesFicha() {
    montarSecoesFicha();
    const secao = document.getElementById('crm360FichaExtra');
    if (!secao) return;
    const lead = leadDaFicha();
    if (!lead) {
      secao.innerHTML = `<fieldset class="ficha-lead-secao crm360-ficha-secao">
        <legend><span class="ficha-lead-passo">+</span> Carteira e documentos</legend>
        <p class="small text-muted mb-0">Salve o lead primeiro para preencher a carteira do cliente e o checklist de documentos (com foto pelo celular).</p>
      </fieldset>`;
      return;
    }
    const cliente = clienteVinculado(lead, window.clients || []);
    const carteira = carteiraDe(lead, cliente);
    const checklist = checklistDe(lead);
    const resumo = resumoChecklist(lead);
    const opcoesStatus = STATUS_CARTEIRA.map(s =>
      `<option value="${s.codigo}" ${carteira.status === s.codigo ? 'selected' : ''}>${s.rotulo}</option>`).join('');
    const itensHtml = itensChecklist(lead).map(item => {
      const atual = checklist[item.codigo];
      const opcoes = STATUS_DOC.map(s =>
        `<option value="${s.codigo}" ${atual.status === s.codigo ? 'selected' : ''}>${s.rotulo}</option>`).join('');
      const selo = STATUS_DOC.find(s => s.codigo === atual.status);
      return `<div class="crm360-doc-item" data-doc-item="${item.codigo}">
        <div class="crm360-doc-topo">
          <strong><i class="bi ${selo.icone}" aria-hidden="true"></i> ${esc(item.rotulo)}</strong>
          <span class="small text-muted">${atual.marcadoEm
            ? `${esc(selo.rotulo)} em ${dataCurta(atual.marcadoEm)}${atual.marcadoPorNome ? ' por ' + esc(atual.marcadoPorNome) : ''}`
            : 'Ainda não marcado'}</span>
        </div>
        <div class="crm360-doc-acoes">
          <label class="visually-hidden" for="crm360DocStatus-${item.codigo}">Status de ${esc(item.rotulo)}</label>
          <select class="form-select form-select-sm" id="crm360DocStatus-${item.codigo}" data-doc-status="${item.codigo}">${opcoes}</select>
          <button type="button" class="btn btn-outline-primary btn-sm" data-doc-foto="${item.codigo}">
            <i class="bi bi-camera"></i> Fotografar</button>
          <button type="button" class="btn btn-outline-secondary btn-sm" data-doc-galeria="${item.codigo}">
            <i class="bi bi-images"></i> Galeria</button>
          <input type="file" accept="image/*" capture="environment" class="d-none" style="display:none" data-doc-arquivo="${item.codigo}" aria-label="Fotografar ${esc(item.rotulo)}">
          <input type="file" accept="image/*,.pdf" class="d-none" style="display:none" data-doc-arquivo-galeria="${item.codigo}" aria-label="Anexar ${esc(item.rotulo)} da galeria">
        </div>
        ${atual.arquivoPathname ? `<div class="crm360-doc-arquivo">
          <span class="small"><i class="bi bi-paperclip"></i> ${esc(atual.arquivoNome || 'Documento anexado')}${atual.arquivoEm ? ' · ' + dataCurta(atual.arquivoEm) : ''} · arquivo privado, sem link público</span>
          <span class="d-flex gap-2">
            <button type="button" class="btn btn-outline-primary btn-sm" data-doc-ver="${item.codigo}"><i class="bi bi-eye"></i> Ver</button>
            <button type="button" class="btn btn-outline-danger btn-sm" data-doc-excluir="${item.codigo}"><i class="bi bi-trash"></i> Excluir</button>
          </span>
          <div class="crm360-doc-preview" data-doc-preview="${item.codigo}"></div>
        </div>` : ''}
      </div>`;
    }).join('');
    secao.innerHTML = `
      <fieldset class="ficha-lead-secao crm360-ficha-secao">
        <legend><span class="ficha-lead-passo">+</span> Carteira do cliente</legend>
        <p class="small text-muted">Visão única do plano atual, só com dado real da ficha${cliente ? ' e da proposta vinculada' : ''}. Edite e salve aqui mesmo.</p>
        <div class="row g-3">
          <div class="col-12 col-md-6"><label class="ficha-lead-rotulo" for="crm360CarteiraPlano">Plano atual</label>
            <input type="text" class="form-control" id="crm360CarteiraPlano" maxlength="120" value="${esc(carteira.planoAtual)}" placeholder="Ex.: Smart Up"></div>
          <div class="col-12 col-md-6"><label class="ficha-lead-rotulo" for="crm360CarteiraOperadora">Operadora</label>
            <input type="text" class="form-control" id="crm360CarteiraOperadora" maxlength="80" value="${esc(carteira.operadora)}" placeholder="Ex.: Hapvida NotreDame"></div>
          <div class="col-6 col-md-4"><label class="ficha-lead-rotulo" for="crm360CarteiraVigencia">Vigência</label>
            <input type="date" class="form-control" id="crm360CarteiraVigencia" value="${esc(String(carteira.vigencia || '').slice(0, 10))}"></div>
          <div class="col-6 col-md-4"><label class="ficha-lead-rotulo" for="crm360CarteiraVidas">Vidas</label>
            <input type="number" class="form-control" id="crm360CarteiraVidas" min="1" max="999" inputmode="numeric" value="${esc(carteira.vidas)}"></div>
          <div class="col-6 col-md-4"><label class="ficha-lead-rotulo" for="crm360CarteiraValor">Valor mensal (R$)</label>
            <input type="number" class="form-control" id="crm360CarteiraValor" min="0" step="0.01" inputmode="decimal" value="${esc(carteira.valorMensal)}"></div>
          <div class="col-12 col-md-6"><label class="ficha-lead-rotulo" for="crm360CarteiraStatus">Status da carteira</label>
            <select class="form-select" id="crm360CarteiraStatus">${opcoesStatus}</select></div>
          <div class="col-12 col-md-6"><label class="ficha-lead-rotulo" for="crm360CarteiraDependentes">Dependentes (um por linha)</label>
            <textarea class="form-control" id="crm360CarteiraDependentes" rows="2" maxlength="1000" placeholder="Nome de cada dependente">${esc((carteira.dependentes || []).join('\n'))}</textarea></div>
        </div>
        <div class="d-flex align-items-center gap-2 flex-wrap mt-3">
          <button type="button" class="btn btn-primary btn-sm" data-carteira-salvar><i class="bi bi-save"></i> Salvar carteira</button>
          ${carteira.atualizadoEm ? `<span class="small text-muted">Atualizada em ${dataCurta(carteira.atualizadoEm)}${carteira.atualizadoPorNome ? ' por ' + esc(carteira.atualizadoPorNome) : ''}</span>` : ''}
        </div>
      </fieldset>
      <fieldset class="ficha-lead-secao crm360-ficha-secao">
        <legend><span class="ficha-lead-passo">+</span> Documentos
          <span class="badge ${resumo.completo ? 'bg-success' : 'bg-secondary'}">${resumo.recebidos}/${resumo.total} recebidos</span></legend>
        <p class="small text-muted">Checklist do fechamento. Fotografe pelo celular ou anexe da galeria: a foto fica no armazenamento privado do CRM, sem link público, e só abre aqui dentro para quem tem acesso à ficha.</p>
        <div class="crm360-docs">${itensHtml}</div>
      </fieldset>`;
  }

  async function salvarCarteira() {
    const lead = leadDaFicha();
    if (!lead || !acessoAtivo()) return;
    const valor = id => document.getElementById(id)?.value ?? '';
    const vidas = parseInt(valor('crm360CarteiraVidas'), 10);
    const valorMensal = parseFloat(String(valor('crm360CarteiraValor')).replace(',', '.'));
    const carteira = {
      planoAtual: valor('crm360CarteiraPlano').trim().slice(0, 120),
      operadora: valor('crm360CarteiraOperadora').trim().slice(0, 80),
      vigencia: valor('crm360CarteiraVigencia') || '',
      vidas: Number.isFinite(vidas) && vidas > 0 ? vidas : '',
      dependentes: valor('crm360CarteiraDependentes').split('\n')
        .map(n => n.trim()).filter(Boolean).slice(0, 30),
      valorMensal: Number.isFinite(valorMensal) && valorMensal >= 0 ? valorMensal : '',
      status: valor('crm360CarteiraStatus') || 'sem_plano',
      atualizadoEm: agoraIso(),
      atualizadoPor: window.currentUser.uid,
      atualizadoPorNome: meuNome()
    };
    try {
      await gravarLead(lead.id, {
        carteira,
        // Espelhos que a ficha/triagem ja leem:
        operadoraAtual: carteira.operadora,
        vigenciaAtual: carteira.vigencia,
        updatedAt: agoraIso(), updatedBy: window.currentUser.uid,
        historicoAcoes: [...(lead.historicoAcoes || []), {
          acao: 'carteira', detalhe: carteira.planoAtual || carteira.status,
          em: agoraIso(), por: window.currentUser.uid, porNome: meuNome()
        }].slice(-100)
      });
      const opEl = document.getElementById('novoLeadOperadoraAtual');
      if (opEl) opEl.value = carteira.operadora;
      const vigEl = document.getElementById('novoLeadVigenciaAtual');
      if (vigEl) vigEl.value = carteira.vigencia;
      await auditar('CARTEIRA_ATUALIZADA', { leadId: lead.id });
      toast('Carteira salva na ficha.', 'success');
      renderSecoesFicha();
    } catch (erro) {
      toast('Não consegui salvar a carteira: ' + (erro.message || erro), 'danger');
    }
  }

  async function gravarChecklist(lead, checklist, detalhe) {
    const antesMeta = { ...lead };
    const carimbosMeta = carimbosTransicao(lead, { ...lead, documentosChecklist: checklist }, agoraIso());
    await gravarLead(lead.id, {
      documentosChecklist: checklist,
      ...carimbosTransicao(lead, { ...lead, documentosChecklist: checklist }, agoraIso()),
      updatedAt: agoraIso(), updatedBy: window.currentUser.uid,
      historicoAcoes: [...(lead.historicoAcoes || []), {
        acao: 'documento', detalhe, em: agoraIso(),
        por: window.currentUser.uid, porNome: meuNome()
      }].slice(-100)
    });
  }

  async function marcarDocumento(codigo, status) {
    const lead = leadDaFicha();
    if (!lead || !acessoAtivo()) return;
    const checklist = checklistDe(lead);
    if (!checklist[codigo]) return;
    checklist[codigo] = {
      ...checklist[codigo], status,
      marcadoEm: agoraIso(), marcadoPor: window.currentUser.uid, marcadoPorNome: meuNome()
    };
    try {
      await gravarChecklist(lead, checklist, `${codigo}:${status}`);
      await auditar('DOCUMENTO_MARCADO', { leadId: lead.id, documento: codigo, status });
      toast('Documento marcado.', 'success');
      renderSecoesFicha();
    } catch (erro) {
      toast('Não consegui marcar o documento: ' + (erro.message || erro), 'danger');
      renderSecoesFicha();
    }
  }

  // Comprime a foto no aparelho (max 1600px, JPEG) antes de subir:
  // documento legivel, envio rapido no 4G e sem metadados da camera.
  async function comprimirFoto(arquivo) {
    if (!/^image\//.test(arquivo.type || '')) return arquivo;
    try {
      const bitmap = await createImageBitmap(arquivo);
      const escala = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(bitmap.width * escala));
      canvas.height = Math.max(1, Math.round(bitmap.height * escala));
      canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise(res => canvas.toBlob(res, 'image/jpeg', 0.82));
      return blob && blob.size < arquivo.size ? blob : arquivo;
    } catch (_) { return arquivo; }
  }

  async function enviarFotoDocumento(codigo, arquivo) {
    const lead = leadDaFicha();
    if (!lead || !acessoAtivo()) return;
    if (arquivo.size > 15 * 1024 * 1024) {
      toast('Arquivo maior que 15 MB. Fotografe de novo ou reduza antes de enviar.', 'warning');
      return;
    }
    toast('Enviando documento para o armazenamento privado…', 'info');
    try {
      const pronto = await comprimirFoto(arquivo);
      const nome = `doc-${codigo}-${lead.id}.jpg`;
      let resultado;
      if (typeof window.enviarArquivoBlob === 'function') {
        resultado = await window.enviarArquivoBlob(pronto, nome, 'anexo', pronto.type || 'image/jpeg');
      } else {
        const idToken = await window.currentUser.getIdToken();
        const resposta = await fetch(
          `/api/blob-upload?kind=anexo&filename=${encodeURIComponent(nome)}`,
          { method: 'POST', headers: { Authorization: `Bearer ${idToken}`, 'Content-Type': pronto.type || 'image/jpeg' }, body: pronto });
        resultado = await resposta.json().catch(() => ({}));
        if (!resposta.ok) throw new Error(resultado.error || `Falha no upload (${resposta.status}).`);
      }
      if (!resultado.pathname) throw new Error('O servidor não confirmou o arquivo. Tente de novo.');
      const checklist = checklistDe(lead);
      checklist[codigo] = {
        ...checklist[codigo],
        status: 'recebido',
        marcadoEm: agoraIso(), marcadoPor: window.currentUser.uid, marcadoPorNome: meuNome(),
        arquivoPathname: resultado.pathname,
        arquivoNome: resultado.nome || nome,
        arquivoEm: agoraIso()
      };
      await gravarChecklist(lead, checklist, `${codigo}:foto-recebida`);
      await auditar('DOCUMENTO_FOTO', { leadId: lead.id, documento: codigo });
      toast('Documento anexado na ficha (arquivo privado, sem link público). Confira se está legível.', 'success');
      renderSecoesFicha();
    } catch (erro) {
      toast('Não consegui anexar o documento: ' + (erro.message || erro), 'danger');
    }
  }

  async function verDocumento(codigo) {
    const lead = leadDaFicha();
    const item = lead && checklistDe(lead)[codigo];
    if (!item?.arquivoPathname) return;
    const preview = document.querySelector(`[data-doc-preview="${codigo}"]`);
    try {
      let blob;
      if (typeof window.baixarArquivoBlob === 'function') {
        blob = await window.baixarArquivoBlob(item.arquivoPathname);
      } else {
        const idToken = await window.currentUser.getIdToken();
        const resposta = await fetch(
          `/api/blob-download?pathname=${encodeURIComponent(item.arquivoPathname)}`,
          { headers: { Authorization: `Bearer ${idToken}` } });
        if (!resposta.ok) throw new Error('Não foi possível abrir o arquivo.');
        blob = await resposta.blob();
      }
      if (estado.previews[codigo]) URL.revokeObjectURL(estado.previews[codigo]);
      const url = URL.createObjectURL(blob);
      estado.previews[codigo] = url;
      if (preview) {
        preview.innerHTML = /^image\//.test(blob.type)
          ? `<img src="${url}" alt="Prévia do documento anexado" class="crm360-doc-img">`
          : `<a href="${url}" target="_blank" rel="noopener">Abrir documento anexado</a>`;
      }
    } catch (erro) {
      toast('Não consegui abrir o documento: ' + (erro.message || erro), 'danger');
    }
  }

  async function excluirDocumento(codigo) {
    const lead = leadDaFicha();
    const item = lead && checklistDe(lead)[codigo];
    if (!item?.arquivoPathname) return;
    const fundo = await abrirModal({
      titulo: 'Excluir documento anexado',
      corpoHtml: `<p>Excluir a foto/arquivo de <strong>${esc(item.arquivoNome || codigo)}</strong> da ficha de ${esc(lead.nome || 'lead')}?</p>
        <p class="small text-muted">O arquivo sai do armazenamento privado e o item volta para pendente. Não dá para desfazer.</p>`,
      rotuloConfirmar: 'Excluir documento',
      perigo: true
    });
    if (!fundo) return;
    try {
      if (typeof window.excluirArquivoBlob === 'function') {
        await window.excluirArquivoBlob(item.arquivoPathname);
      } else {
        const idToken = await window.currentUser.getIdToken();
        const resposta = await fetch(
          `/api/blob-delete?pathname=${encodeURIComponent(item.arquivoPathname)}`,
          { method: 'POST', headers: { Authorization: `Bearer ${idToken}` } });
        if (!resposta.ok) throw new Error('Não foi possível excluir o arquivo.');
      }
      const checklist = checklistDe(lead);
      checklist[codigo] = {
        status: 'pendente', marcadoEm: agoraIso(),
        marcadoPor: window.currentUser.uid, marcadoPorNome: meuNome(),
        arquivoPathname: '', arquivoNome: '', arquivoEm: ''
      };
      await gravarChecklist(lead, checklist, `${codigo}:foto-excluida`);
      await auditar('DOCUMENTO_FOTO_EXCLUIDA', { leadId: lead.id, documento: codigo });
      toast('Documento excluído e item voltou para pendente.', 'success');
      renderSecoesFicha();
    } catch (erro) {
      toast('Não consegui excluir o documento: ' + (erro.message || erro), 'danger');
    }
  }

  // ----- init / observacao -----
  let observador = null;
  let timer = null;
  function sincronizar() {
    if (!acessoAtivo()) return;
    montarBarraMassa();
    montarToolbarFunil();
    atualizarAtribuirMassa();
    injetarCheckboxes();
    if (estado.reativacaoAberta) renderReativacao();
    const modal = document.getElementById('modalNovoLead');
    if (modal?.classList.contains('show')) {
      const id = document.getElementById('novoLeadId')?.value || '';
      if (id !== estado.fichaLeadId || !document.getElementById('crm360FichaExtra')?.innerHTML) {
        estado.fichaLeadId = id;
        renderSecoesFicha();
      }
    }
  }
  function init() {
    if (typeof MutationObserver !== 'undefined' && document.body && !observador) {
      observador = new MutationObserver(() => {
        if (timer) return;
        timer = setTimeout(() => { timer = null; sincronizar(); }, 300);
      });
      observador.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
    }
    sincronizar();
  }

  window.crm360Funil = {
    MOTIVOS_PERDA, motivoPorCodigo, codigoDoMotivo, montarMotivo,
    pedirMotivoPerda: pedirMotivoPerdaValidado,
    COLUNAS, colunaLead,
    diasSemContato, foraDaReativacao, faixaReativacao, filaReativacao, abordagemReativacao,
    STATUS_CARTEIRA, clienteVinculado, carteiraDe,
    DOCS_BASE, DOCS_PJ, STATUS_DOC, ehPj, itensChecklist, checklistDe, resumoChecklist,
    planoMassa, podeAtribuir, renderReativacao, renderSecoesFicha, sincronizar,
    carimbosTransicao, triagemCompletaDados
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})(typeof window !== 'undefined' ? window : globalThis,
   typeof document !== 'undefined' ? document : { body: null, getElementById: () => null, querySelector: () => null, querySelectorAll: () => [], addEventListener: () => {}, readyState: 'complete' });
