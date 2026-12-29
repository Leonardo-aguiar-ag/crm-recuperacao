/* Preenchimento automatico da nova proposta (23/12/2026): ao digitar
   nome, CPF/CNPJ ou telefone na ficha da proposta, reconhece lead/cliente
   ja cadastrado na base JA ESCOPADA pelo papel (window.leadsData /
   window.clients, carregados pelo login) e puxa os dados para a proposta,
   editaveis, sem redigitar e sem duplicar cliente (vincula leadId /
   clienteOrigemId). Sugestoes nunca expoem CPF/e-mail. */
(function (window, document) {
  'use strict';

  const normalize = value => String(value == null ? '' : value)
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase('pt-BR').trim().replace(/\s+/g, ' ');
  const digits = value => String(value == null ? '' : value).replace(/\D/g, '');
  const escapeHtml = value => String(value == null ? '' : value).replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[char]));

  // Telefone BR canonico/variantes: reaproveita a busca por telefone ja
  // testada (crm-global-search) quando presente; copia local de reserva.
  const buscaTelefone = () => window.crmGlobalSearch || null;
  function telefoneCanonico(value) {
    const busca = buscaTelefone();
    if (busca && busca.telefoneCanonico) return busca.telefoneCanonico(value);
    let d = digits(value);
    if (d.startsWith('55') && d.length >= 12) d = d.slice(2);
    return d.length === 10 || d.length === 11 ? d : '';
  }
  function variantesTelefone(canonico) {
    const busca = buscaTelefone();
    if (busca && busca.variantesTelefone) return new Set(busca.variantesTelefone(canonico));
    const variantes = new Set();
    if (!canonico) return variantes;
    variantes.add(canonico);
    if (canonico.length === 11 && canonico[2] === '9') variantes.add(canonico.slice(0, 2) + canonico.slice(3));
    else if (canonico.length === 10 && /[6-9]/.test(canonico[2])) variantes.add(canonico.slice(0, 2) + '9' + canonico.slice(2));
    return variantes;
  }
  function formatarTelefone(value) {
    const busca = buscaTelefone();
    if (busca && busca.formatarTelefone) return busca.formatarTelefone(value);
    const canonico = telefoneCanonico(value);
    if (!canonico) return String(value == null ? '' : value).trim();
    const assinante = canonico.slice(2);
    const corte = assinante.length === 9 ? 5 : 4;
    return `(${canonico.slice(0, 2)}) ${assinante.slice(0, corte)}-${assinante.slice(corte)}`;
  }
  // Telefone na sugestao: DDD + ultimos 4, sem expor o numero inteiro.
  function mascararTelefone(value) {
    const canonico = telefoneCanonico(value);
    if (!canonico) return '';
    return `(${canonico.slice(0, 2)}) ••••-${canonico.slice(-4)}`;
  }
  function formatarDocumento(value) {
    const d = digits(value);
    if (d.length === 11) return `${d.slice(0, 3)}.${d.slice(3, 6)}.${d.slice(6, 9)}-${d.slice(9)}`;
    if (d.length === 14) return `${d.slice(0, 2)}.${d.slice(2, 5)}.${d.slice(5, 8)}/${d.slice(8, 12)}-${d.slice(12)}`;
    return String(value == null ? '' : value).trim();
  }

  function telefonesDe(registro, tipo) {
    return tipo === 'lead'
      ? [registro.telefone, registro.telefoneNormalizado, registro.searchTelefone]
      : [registro.telefoneTitular, registro.telefoneNormalizado, registro.searchTelefone];
  }
  function documentosDe(registro, tipo) {
    return (tipo === 'lead'
      ? [registro.cpf, registro.searchCpf, registro.cpf_cnpj, registro.cnpj]
      : [registro.cpfTitular, registro.cnpjTitular])
      .map(digits).filter(d => d.length >= 11);
  }
  function nomeDe(registro, tipo) {
    return String((tipo === 'lead' ? registro.nome : registro.nomeTitular) || '').trim();
  }

  // Pontua um registro contra o termo digitado no campo (nome|cpf|telefone).
  // 0 = nao casa. Nome: prefixo vale mais. Documento/telefone: digitos,
  // completo exige igualdade (telefone com variantes do 9o digito).
  function pontuar(termo, campo, registro, tipo) {
    const texto = String(termo || '').trim();
    if (!texto) return 0;
    if (campo === 'nome') {
      const consulta = normalize(texto);
      if (consulta.length < 2) return 0;
      const nome = normalize(nomeDe(registro, tipo));
      if (!nome) return 0;
      if (nome.startsWith(consulta)) return 100 - Math.min(9, Math.floor((nome.length - consulta.length) / 10));
      if (nome.split(' ').some(parte => parte.startsWith(consulta))) return 80;
      return nome.includes(consulta) ? 60 : 0;
    }
    const consultaDigitos = digits(texto);
    if (campo === 'cpf') {
      if (consultaDigitos.length < 4) return 0;
      let melhor = 0;
      for (const documento of documentosDe(registro, tipo)) {
        if (documento === consultaDigitos) melhor = Math.max(melhor, 100);
        else if (documento.startsWith(consultaDigitos)) melhor = Math.max(melhor, 80);
        else if (documento.includes(consultaDigitos)) melhor = Math.max(melhor, 60);
      }
      return melhor;
    }
    // telefone
    if (consultaDigitos.length < 4) return 0;
    const canonicoConsulta = telefoneCanonico(texto);
    const variantesConsulta = canonicoConsulta ? variantesTelefone(canonicoConsulta) : null;
    let melhor = 0;
    for (const gravado of telefonesDe(registro, tipo)) {
      const canonico = telefoneCanonico(gravado);
      if (variantesConsulta && canonico) {
        // Intersecao das variantes: consulta sem o 9 casa com gravado com 9.
        if ([...variantesTelefone(canonico)].some(v => variantesConsulta.has(v))) {
          melhor = Math.max(melhor, 100);
        }
        continue;
      }
      // Parcial (sem DDD ou incompleto): casa por trecho do numero canonico.
      const alvo = canonico || digits(gravado);
      if (!alvo) continue;
      const consultaSemDdi = consultaDigitos.startsWith('55') && consultaDigitos.length >= 12
        ? consultaDigitos.slice(2) : consultaDigitos;
      if (alvo.endsWith(consultaSemDdi) || alvo.includes(consultaSemDdi)) {
        melhor = Math.max(melhor, consultaSemDdi.length >= 8 ? 80 : 50);
      }
    }
    return melhor;
  }

  function candidatoDe(registro, tipo, score) {
    const nome = nomeDe(registro, tipo);
    const telefone = telefonesDe(registro, tipo).find(v => telefoneCanonico(v)) || '';
    const cidade = tipo === 'lead'
      ? [registro.cidade, registro.uf].filter(Boolean).join(' · ')
      : String(registro.praca || '').trim();
    return {
      tipo,
      id: registro.id,
      leadId: tipo === 'lead' ? registro.id : (registro.leadId || ''),
      clienteOrigemId: tipo === 'cliente' ? registro.id : '',
      nome,
      telefoneMascarado: mascararTelefone(telefone),
      cidade,
      status: String(registro.status || '').trim(),
      score,
      registro
    };
  }

  // Busca nos leads/clientes ja escopados. Lead e cliente da mesma pessoa
  // (mesmo telefone canonico ou documento) viram uma sugestao so, com os
  // dados do cliente e o vinculo do lead.
  function buscarCandidatos(termo, campo, base) {
    const leads = (base && base.leads) || [];
    const clients = (base && base.clients) || [];
    const achados = [];
    for (const lead of leads) {
      const score = pontuar(termo, campo, lead, 'lead');
      if (score) achados.push(candidatoDe(lead, 'lead', score));
    }
    for (const cliente of clients) {
      const score = pontuar(termo, campo, cliente, 'cliente');
      if (score) achados.push(candidatoDe(cliente, 'cliente', score));
    }
    const chavePessoa = candidato => {
      const telefone = telefoneCanonico(telefonesDe(candidato.registro, candidato.tipo).find(Boolean) || '');
      const documento = documentosDe(candidato.registro, candidato.tipo)[0] || '';
      return documento ? `doc:${documento}` : (telefone ? `tel:${telefone}` : `${candidato.tipo}:${candidato.id}`);
    };
    const porPessoa = new Map();
    for (const candidato of achados) {
      const chave = chavePessoa(candidato);
      const atual = porPessoa.get(chave);
      if (!atual) { porPessoa.set(chave, candidato); continue; }
      const preferido = atual.tipo === 'cliente' ? atual : candidato;
      const outro = preferido === atual ? candidato : atual;
      preferido.leadId = preferido.leadId || outro.leadId || '';
      preferido.clienteOrigemId = preferido.clienteOrigemId || outro.clienteOrigemId || '';
      preferido.score = Math.max(atual.score, candidato.score);
      porPessoa.set(chave, preferido);
    }
    return [...porPessoa.values()]
      .sort((a, b) => b.score - a.score || a.nome.localeCompare(b.nome, 'pt-BR'))
      .slice(0, 8);
  }

  // Mapa campo-da-proposta -> valor puxado da ficha. So o que a proposta ja
  // usa e existe na ficha; numero/status/valores/datas da proposta antiga
  // nao vem (proposta nova). Tudo continua editavel.
  function montarPreenchimento(candidato) {
    const r = candidato.registro || {};
    const valores = {};
    const por = (campo, valor) => {
      const texto = String(valor == null ? '' : valor).trim();
      if (texto) valores[campo] = texto;
    };
    if (candidato.tipo === 'lead') {
      por('cNomeTitular', r.nome);
      por('cTelefoneTitular', formatarTelefone(r.telefone || r.telefoneNormalizado));
      por('cEmailTitular', r.email);
      const documento = documentosDe(r, 'lead')[0] || '';
      if (documento.length === 14) { por('cCnpjTitular', formatarDocumento(documento)); por('cTipoCliente', 'PJ'); }
      else if (documento) por('cCpfTitular', formatarDocumento(documento));
      por('cPraca', r.cidade);
      por('cFonteVenda', r.origem || r.fonte);
      por('cAnotacoes', r.obs);
    } else {
      por('cNomeTitular', r.nomeTitular);
      por('cTelefoneTitular', formatarTelefone(r.telefoneTitular || r.telefoneNormalizado));
      por('cEmailTitular', r.emailTitular);
      por('cCpfTitular', formatarDocumento(r.cpfTitular));
      por('cCnpjTitular', formatarDocumento(r.cnpjTitular));
      por('cTipoDocEmp', r.tipoDocEmp);
      por('cTipoCliente', r.tipoCliente || (r.cnpjTitular ? 'PJ' : 'PF'));
      por('cDataNascimento', r.dataNascimento);
      por('cPraca', r.praca);
      por('cFonteVenda', r.fonteVenda);
      por('cVendedor', r.vendedorId);
      por('cCodigo', r.codigo);
      por('cProduto', r.produto);
      por('cModalidadePlano', r.modalidadePlano);
      por('cPlanoEscolhido', r.planoEscolhido);
      por('cAcomodacao', r.acomodacao);
      por('cCoparticipacao', r.coparticipacao);
      por('cAdministradora', r.administradora);
      if (Number(r.qtdVidas) > 1) valores.cQtdVidas = String(r.qtdVidas);
    }
    return valores;
  }

  /* ---------------- DOM: sugestoes sob nome/CPF/telefone ---------------- */
  const CAMPOS = [
    { id: 'cNomeTitular', campo: 'nome' },
    { id: 'cCpfTitular', campo: 'cpf' },
    { id: 'cCnpjTitular', campo: 'cpf' },
    { id: 'cTelefoneTitular', campo: 'telefone' }
  ];
  const estado = { candidatos: [], ativo: -1, campoAtual: null, vinculado: null, timer: null, aplicando: false };

  function baseAtual() {
    return {
      leads: Array.isArray(window.leadsData) ? window.leadsData : [],
      clients: Array.isArray(window.clients) ? window.clients : []
    };
  }
  function editandoPropostaExistente() {
    const id = document.getElementById('clientId');
    return !!(id && id.value);
  }

  function garantirCaixa(campoEl) {
    let caixa = document.getElementById('propostaAutocomplete');
    if (!caixa) {
      caixa = document.createElement('div');
      caixa.id = 'propostaAutocomplete';
      caixa.className = 'proposta-autocomplete';
      caixa.setAttribute('role', 'listbox');
      caixa.style.display = 'none';
      document.body.appendChild(caixa);
    }
    const rect = campoEl.getBoundingClientRect();
    caixa.style.left = `${rect.left + window.scrollX}px`;
    caixa.style.top = `${rect.bottom + window.scrollY + 4}px`;
    caixa.style.width = `${Math.max(rect.width, 260)}px`;
    return caixa;
  }
  function fecharSugestoes() {
    const caixa = document.getElementById('propostaAutocomplete');
    if (caixa) { caixa.style.display = 'none'; caixa.innerHTML = ''; }
    estado.candidatos = [];
    estado.ativo = -1;
  }
  function renderSugestoes(campoEl) {
    const caixa = garantirCaixa(campoEl);
    if (!estado.candidatos.length) { fecharSugestoes(); return; }
    caixa.innerHTML = estado.candidatos.map((candidato, indice) => `
      <button type="button" role="option" class="proposta-autocomplete-item${indice === estado.ativo ? ' ativo' : ''}"
        data-indice="${indice}" aria-selected="${indice === estado.ativo}">
        <span class="proposta-autocomplete-avatar">${escapeHtml((candidato.nome || '?').trim().charAt(0).toUpperCase())}</span>
        <span class="proposta-autocomplete-textos">
          <span class="proposta-autocomplete-nome">${escapeHtml(candidato.nome || 'Sem nome')}</span>
          <span class="proposta-autocomplete-sub">${escapeHtml([
            candidato.tipo === 'lead' ? 'Lead' : 'Cliente',
            candidato.telefoneMascarado, candidato.cidade, candidato.status
          ].filter(Boolean).join(' · '))}</span>
        </span>
        <span class="proposta-autocomplete-acao">Preencher</span>
      </button>`).join('');
    caixa.style.display = 'block';
    caixa.querySelectorAll('.proposta-autocomplete-item').forEach(botao => {
      botao.addEventListener('mousedown', evento => {
        evento.preventDefault();
        selecionar(Number(botao.dataset.indice));
      });
    });
  }

  function mostrarVinculo() {
    let aviso = document.getElementById('propostaVinculoAviso');
    const nomeEl = document.getElementById('cNomeTitular');
    if (!nomeEl) return;
    if (!estado.vinculado) { if (aviso) aviso.remove(); return; }
    if (!aviso) {
      aviso = document.createElement('div');
      aviso.id = 'propostaVinculoAviso';
      aviso.className = 'proposta-vinculo-aviso';
      nomeEl.closest('.col-12, .col-lg-7, div')?.appendChild(aviso);
    }
    aviso.innerHTML = `<i class="bi bi-link-45deg"></i> Dados puxados da ficha de
      <strong>${escapeHtml(estado.vinculado.nome)}</strong>
      (${estado.vinculado.tipo === 'lead' ? 'lead' : 'cliente'} já cadastrado).
      Confira e edite o que precisar.
      <button type="button" class="btn btn-link btn-sm p-0 align-baseline" id="propostaVinculoLimpar">Limpar vínculo</button>`;
    aviso.querySelector('#propostaVinculoLimpar')?.addEventListener('click', limparVinculo);
  }
  function limparVinculo() {
    estado.vinculado = null;
    window._crmPropostaVinculo = null;
    // Consentimento era da pessoa vinculada: sem vinculo, volta a
    // "nao perguntado" (nunca herda sim/nao de outra pessoa).
    window.crmMetaConsentimento?.preencher('c', null);
    mostrarVinculo();
  }

  function aplicarValor(id, valor) {
    const el = document.getElementById(id);
    if (!el || valor == null || valor === '') return;
    if (el.tagName === 'SELECT') {
      const opcao = [...el.options].find(o =>
        normalize(o.value) === normalize(valor) || normalize(o.textContent) === normalize(valor));
      if (!opcao) return; // sem opcao correspondente, nao forca
      el.value = opcao.value;
    } else {
      el.value = valor;
    }
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function selecionar(indice) {
    const candidato = estado.candidatos[indice];
    if (!candidato) return;
    const valores = montarPreenchimento(candidato);
    // Tipo PF/PJ primeiro (mostra/esconde CPF/CNPJ), resto depois.
    if (valores.cTipoCliente && typeof window.sincronizarTipoPessoa === 'function') {
      window.sincronizarTipoPessoa(valores.cTipoCliente);
    }
    estado.aplicando = true;
    for (const [id, valor] of Object.entries(valores)) {
      if (id === 'cAnotacoes') {
        const atual = document.getElementById(id)?.value?.trim();
        if (atual) continue; // nao apaga anotacao ja digitada
      }
      aplicarValor(id, valor);
    }
    estado.aplicando = false;
    estado.vinculado = candidato;
    const registro = candidato.registro || {};
    // Consentimento Meta e arte acompanham a mesma pessoa do lead p/
    // a proposta (data/fonte/versao originais; revogacao tambem).
    window.crmMetaConsentimento?.preencher('c', registro);
    window._crmPropostaVinculo = {
      leadId: candidato.leadId || '',
      clienteOrigemId: candidato.clienteOrigemId || '',
      metaConsentimentoRegistro: typeof registro.metaConsentimento === 'boolean' ? {
        metaConsentimento: registro.metaConsentimento,
        metaConsentimentoEm: registro.metaConsentimentoEm || '',
        metaConsentimentoFonte: registro.metaConsentimentoFonte || '',
        metaConsentimentoTextoVersao: registro.metaConsentimentoTextoVersao || '',
        metaConsentimentoRevogadoEm: registro.metaConsentimentoRevogadoEm || ''
      } : null,
      googleRegistro: typeof registro.googleConsentimento === 'boolean' || registro.gclid ? {
        gclid: registro.gclid || '',
        gclidCapturadoEm: registro.gclidCapturadoEm || '',
        googleAds: registro.googleAds || null,
        googleConsentimento: registro.googleConsentimento,
        googleConsentimentoEm: registro.googleConsentimentoEm || '',
        googleConsentimentoFonte: registro.googleConsentimentoFonte || '',
        googleConsentimentoTextoVersao: registro.googleConsentimentoTextoVersao || '',
        googleConsentimentoRevogadoEm: registro.googleConsentimentoRevogadoEm || '',
        simulacao: registro.simulacao || null,
        idades: registro.idades || ''
      } : null,
      arteCodigo: registro.arteCodigo || '',
      arteId: registro.arteId || '',
      arteNome: registro.arteNome || '',
      arteEvidencia: registro.arteEvidencia || ''
    };
    fecharSugestoes();
    mostrarVinculo();
    if (typeof window.showToast === 'function') {
      window.showToast(`Dados de ${candidato.nome} preenchidos. Confira antes de salvar.`, 'success', 4000);
    }
  }

  function aoDigitar(campoEl, campo) {
    if (estado.aplicando) return;
    clearTimeout(estado.timer);
    estado.timer = setTimeout(() => {
      if (editandoPropostaExistente()) { fecharSugestoes(); return; }
      estado.campoAtual = campoEl;
      estado.candidatos = buscarCandidatos(campoEl.value, campo, baseAtual());
      estado.ativo = estado.candidatos.length ? 0 : -1;
      renderSugestoes(campoEl);
    }, 180);
  }

  function ligar() {
    for (const { id, campo } of CAMPOS) {
      const el = document.getElementById(id);
      if (!el || el.dataset.propostaAutocomplete) continue;
      el.dataset.propostaAutocomplete = '1';
      el.setAttribute('autocomplete', 'off');
      el.addEventListener('input', () => aoDigitar(el, campo));
      el.addEventListener('keydown', evento => {
        if (!estado.candidatos.length) return;
        if (evento.key === 'ArrowDown' || evento.key === 'ArrowUp') {
          evento.preventDefault();
          const passo = evento.key === 'ArrowDown' ? 1 : -1;
          estado.ativo = (estado.ativo + passo + estado.candidatos.length) % estado.candidatos.length;
          renderSugestoes(el);
        } else if (evento.key === 'Enter' && estado.ativo >= 0) {
          evento.preventDefault();
          selecionar(estado.ativo);
        } else if (evento.key === 'Escape') fecharSugestoes();
      });
      el.addEventListener('blur', () => setTimeout(fecharSugestoes, 150));
    }
    // Limpar/clonar a ficha tambem limpa o vinculo.
    for (const nome of ['clearForm', 'clonarProposta', 'editarCliente']) {
      const original = window[nome];
      if (typeof original === 'function' && !original._propostaAutocomplete) {
        const embrulho = function (...args) { limparVinculo(); return original.apply(this, args); };
        embrulho._propostaAutocomplete = true;
        window[nome] = embrulho;
      }
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', ligar);
  else ligar();

  window.crmPropostaAutocomplete = {
    buscarCandidatos, montarPreenchimento, pontuar, mascararTelefone,
    formatarDocumento, telefoneCanonico, variantesTelefone: c => [...variantesTelefone(c)],
    selecionar, limparVinculo, ligar,
    _estado: estado
  };
})(window, document);
