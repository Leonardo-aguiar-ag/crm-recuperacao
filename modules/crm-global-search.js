/* Busca global com ranking local, prefix search remoto e navegação acessível. */
(function (window, document) {
  'use strict';

  const PAGE_SIZE = 8;
  const DISPLAY_PAGE_SIZE = 15;
  const state = {
    timer: null,
    sequence: 0,
    term: '',
    results: [],
    visibleLimit: DISPLAY_PAGE_SIZE,
    cursors: new Map(),
    hasMore: new Map(),
    activeIndex: -1,
    loading: false,
    remoteFailed: false,
    list: null,
    status: null,
    moreButton: null
  };

  const normalize = value => String(value == null ? '' : value)
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('pt-BR').trim().replace(/\s+/g, ' ');
  const escapeHtml = value => String(value == null ? '' : value).replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[char]));
  const digits = value => String(value == null ? '' : value).replace(/\D/g, '');
  const textValues = values => values.filter(value => value !== undefined && value !== null && value !== '')
    .map(value => String(value));

  // Telefone BR canonico: so digitos, sem DDI 55, com DDD (10/11 digitos).
  // DDD 55 (RS) nao e confundido com DDI: so corta o 55 com 12+ digitos.
  function telefoneCanonico(value) {
    let d = digits(value);
    if (d.startsWith('55') && d.length >= 12) d = d.slice(2);
    return d.length === 10 || d.length === 11 ? d : '';
  }
  // Internacional E.164 (digitos com DDI, sem +): com + aceita 8-15;
  // sem +, so 12-15 nao-BR (10/11 continua BR com DDD). '' se BR/lixo.
  function telefoneInternacional(value) {
    const bruto = String(value == null ? '' : value).trim();
    if (!bruto || /[A-Za-z]/.test(bruto)) return '';
    const temMais = bruto.startsWith('+');
    const d = digits(bruto);
    if (!d || /^(\d)\1+$/.test(d) || d[0] === '0') return '';
    if (d.startsWith('55') && (d.length === 12 || d.length === 13)) return '';
    if (temMais) return d.length >= 8 && d.length <= 15 ? d : '';
    return d.length >= 12 && d.length <= 15 ? d : '';
  }
  // Variantes com/sem o 9o digito. So adiciona o 9 em assinante antigo de
  // celular (8 digitos comecando 6-9); fixo (2-5) nao ganha 9 inventado.
  function variantesTelefone(canonico) {
    const variantes = new Set();
    if (!canonico) return variantes;
    variantes.add(canonico);
    if (canonico.length === 11 && canonico[2] === '9') {
      variantes.add(canonico.slice(0, 2) + canonico.slice(3));
    } else if (canonico.length === 10 && /[6-9]/.test(canonico[2])) {
      variantes.add(canonico.slice(0, 2) + '9' + canonico.slice(2));
    }
    return variantes;
  }
  function formatarTelefone(value) {
    const internacional = telefoneInternacional(value);
    if (internacional) return '+' + internacional.replace(/(\d{3})(?=\d)/g, '$1 ');
    const canonico = telefoneCanonico(value);
    if (!canonico) return String(value == null ? '' : value).trim();
    const assinante = canonico.slice(2);
    const corte = assinante.length === 9 ? 5 : 4;
    return `(${canonico.slice(0, 2)}) ${assinante.slice(0, corte)}-${assinante.slice(corte)}`;
  }
  // Termo so de telefone (digitos, +, mascara, espacos, hifen)?
  function consultaTelefone(term) {
    const value = String(term || '').trim();
    if (!/^\+?[\d\s().-]+$/.test(value)) return null;
    const d = digits(value);
    if (d.length < 4) return null;
    const internacional = telefoneInternacional(value);
    const canonico = internacional ? '' : telefoneCanonico(value);
    // Sem DDD: assinante de 8/9 digitos (com/sem 9). 10/11 e com DDD.
    const semDdd = !canonico && !internacional && (d.length === 8 || d.length === 9) ? d : '';
    return { digitos: d, canonico, internacional, semDdd, completo: !!(canonico || semDdd || internacional) };
  }
  // Pontua o casamento da consulta com os telefones gravados (qualquer
  // formato: +55, mascara, so digitos, com/sem 9). 0 = nao casa.
  // Numero completo exige igualdade de variante: sem falso positivo por
  // substring (ex.: CPF ou outro numero contendo os mesmos digitos).
  function pontuarTelefone(consulta, telefonesGravados) {
    if (!consulta) return 0;
    let melhor = 0;
    for (const gravado of telefonesGravados || []) {
      if (consulta.internacional) {
        // Completo internacional: igualdade E.164 exata, sem substring.
        if (telefoneInternacional(gravado) === consulta.internacional) melhor = Math.max(melhor, 100);
        continue;
      }
      const canonico = telefoneCanonico(gravado);
      if (consulta.canonico) {
        if (!canonico) continue;
        const c = consulta.canonico;
        if (c === canonico) melhor = Math.max(melhor, 100);
        // Consulta sem o 9 acha o celular gravado com 9.
        else if (c.length === 10 && canonico.length === 11 && canonico[2] === '9'
          && canonico.slice(0, 2) + canonico.slice(3) === c) melhor = Math.max(melhor, 97);
        // Consulta com 9 acha celular antigo gravado sem 9 (assinante
        // comecando 6-9); fixo (2-5) nao vira celular por engano.
        else if (c.length === 11 && c[2] === '9' && canonico.length === 10
          && /[6-9]/.test(canonico[2])
          && c.slice(0, 2) + c.slice(3) === canonico) melhor = Math.max(melhor, 97);
      } else if (consulta.semDdd) {
        if (!canonico) continue;
        const assinante = canonico.slice(2);
        const q = consulta.semDdd;
        if (q === assinante) melhor = Math.max(melhor, 95);
        else if (q.length === 8 && assinante.length === 9 && assinante[0] === '9'
          && assinante.slice(1) === q) melhor = Math.max(melhor, 95);
        else if (q.length === 9 && q[0] === '9' && assinante.length === 8
          && /[6-9]/.test(assinante[0]) && q.slice(1) === assinante) melhor = Math.max(melhor, 95);
      } else {
        // Parcial (4-7 digitos, ou com DDI incompleto): substring nas
        // variantes, com e sem 55, pontuacao menor que numero completo.
        const parcial = consulta.digitos.startsWith('55') && consulta.digitos.length >= 7
          ? consulta.digitos.slice(2) : consulta.digitos;
        if (parcial.length < 4) continue;
        const alvos = canonico
          ? [...variantesTelefone(canonico)].flatMap(v => [v, '55' + v])
          : [digits(gravado)];
        if (alvos.some(alvo => alvo.includes(parcial))) melhor = Math.max(melhor, 72);
      }
    }
    return melhor;
  }
  // Prefixos p/ busca remota em searchTelefone (gravado como digitado:
  // com/sem 55, com/sem 9). Sem DDD nao tem prefixo util: fica no local.
  function prefixosTelefone(term) {
    const consulta = consultaTelefone(term);
    if (!consulta || consulta.semDdd) return [];
    if (consulta.internacional) return [consulta.internacional];
    if (consulta.canonico) {
      return [...new Set([...variantesTelefone(consulta.canonico)]
        .flatMap(v => [v, '55' + v]))];
    }
    const parcial = consulta.digitos.startsWith('55') && consulta.digitos.length >= 7
      ? consulta.digitos.slice(2) : consulta.digitos;
    return [...new Set([parcial, '55' + parcial])];
  }

  function getElements() {
    const input = document.getElementById('buscaGlobal');
    const container = document.getElementById('resultadosBuscaGlobal');
    if (!input || !container) return null;
    if (!state.list) {
      state.list = document.createElement('div');
      state.list.id = 'resultadosBuscaGlobalLista';
      state.list.setAttribute('role', 'listbox');
      state.list.setAttribute('aria-label', 'Resultados da busca global');
      container.replaceChildren(state.list);
      state.status = document.createElement('div');
      state.status.className = 'visually-hidden';
      state.status.setAttribute('role', 'status');
      state.status.setAttribute('aria-live', 'polite');
      state.status.setAttribute('aria-atomic', 'true');
      container.appendChild(state.status);
      state.moreButton = document.createElement('button');
      state.moreButton.type = 'button';
      state.moreButton.className = 'btn btn-sm btn-link w-100 crm-search-more';
      state.moreButton.textContent = 'Carregar mais resultados';
      state.moreButton.hidden = true;
      state.moreButton.addEventListener('click', loadMore);
      container.appendChild(state.moreButton);
      // Ctrl+K: ações diretas do lead ativo (WhatsApp pelo painel, mudar
      // status, abrir ficha/proposta) sem sair da busca.
      state.actions = document.createElement('div');
      state.actions.id = 'crmGlobalSearchAcoesLead';
      state.actions.className = 'p-2 border-top';
      state.actions.hidden = true;
      container.appendChild(state.actions);
      state.actions.addEventListener('click', event => {
        const button = event.target.closest('[data-acao-lead]');
        if (!button) return;
        const leadId = button.dataset.leadId;
        const acao = button.dataset.acaoLead;
        close();
        if (acao === 'whatsapp') {
          if (window.crmPainelConectado?.abrirWhatsAppLead) window.crmPainelConectado.abrirWhatsAppLead(leadId);
          else window.contatarWhatsApp?.(leadId);
        } else if (acao === 'status') {
          if (window.crmPainelConectado?.mudarStatusLead) window.crmPainelConectado.mudarStatusLead(leadId, button.dataset.status);
          else window.moverLeadColuna?.(leadId, button.dataset.status);
        } else if (acao === 'ficha') {
          window.editarLead?.(leadId);
        }
      });
      document.addEventListener('keydown', event => {
        if ((event.ctrlKey || event.metaKey) && String(event.key || '').toLowerCase() === 'k') {
          event.preventDefault();
          const elements = getElements();
          if (!elements) return;
          elements.input.focus();
          elements.input.select();
          if (elements.input.value.trim().length >= 2) resetResults(elements.input.value.trim());
        }
      });
      container.setAttribute('role', 'region');
      container.setAttribute('aria-label', 'Resultados da busca global');
      input.setAttribute('role', 'combobox');
      input.setAttribute('aria-autocomplete', 'list');
      input.setAttribute('aria-haspopup', 'listbox');
      input.setAttribute('aria-controls', state.list.id);
      input.setAttribute('aria-expanded', 'false');
      input.setAttribute('aria-keyshortcuts', '/');
      input.setAttribute('autocomplete', 'off');
      input.setAttribute('spellcheck', 'false');
      input.setAttribute('aria-label', 'Buscar clientes, leads, tarefas e pagamentos');
      input.addEventListener('keydown', onInputKeydown);
      // Colar um telefone completo: se casar com um unico registro da base
      // ja carregada (escopo do papel), abre a ficha direto; se houver
      // mais de um, mostra a lista p/ escolher.
      input.addEventListener('paste', () => {
        setTimeout(() => resetResults(input.value.trim(), { abrirSeUnico: true }), 0);
      });
      state.list.addEventListener('click', event => {
        const option = event.target.closest('[role="option"][data-index]');
        if (option) selectResult(Number(option.dataset.index));
      });
      state.list.addEventListener('mousemove', event => {
        const option = event.target.closest('[role="option"][data-index]');
        if (option) setActive(Number(option.dataset.index));
      });
      document.addEventListener('click', event => {
        if (!event.target.closest('.left-actions')) close();
      });
    }
    return { input, container };
  }

  function setOpen(open) {
    const elements = getElements();
    if (!elements) return;
    elements.container.style.display = open ? 'block' : 'none';
    elements.input.setAttribute('aria-expanded', String(open));
    if (!open) {
      state.activeIndex = -1;
      elements.input.removeAttribute('aria-activedescendant');
    }
  }

  function close() {
    setOpen(false);
  }

  function localCandidates(term) {
    const collections = [
      {
        type: 'Proposta/Cliente', icon: 'bi-person-badge', color: 'primary',
        items: window.clients || [],
        title: item => item.nomeTitular || 'Cliente',
        fields: item => textValues([item.nomeTitular, item.cpfTitular, item.cnpjTitular,
          item.telefoneTitular, item.telefoneNormalizado, item.searchTelefone, item.emailTitular,
          item.numeroProposta, item.codigo, item.status, item.id]),
        telefones: item => textValues([item.telefoneTitular, item.telefoneNormalizado, item.searchTelefone]),
        cpfs: item => textValues([item.cpfTitular, item.cnpjTitular]),
        subtitle: item => textValues([formatarTelefone(item.telefoneTitular || item.telefoneNormalizado),
          item.numeroProposta, item.status]).join(' · '),
        open: item => window.editarCliente?.(item.id)
      },
      {
        type: 'Lead', icon: 'bi-funnel', color: 'info',
        items: window.leadsData || [],
        title: item => item.nome || 'Lead',
        fields: item => textValues([item.nome, item.telefone, item.telefoneNormalizado, item.searchTelefone,
          item.email, item.searchEmail, item.cpf, item.searchCpf, item.cpf_cnpj, item.id, item.status]),
        telefones: item => textValues([item.telefone, item.telefoneNormalizado, item.searchTelefone]),
        cpfs: item => textValues([item.cpf, item.searchCpf, item.cpf_cnpj]),
        subtitle: item => textValues([formatarTelefone(item.telefone || item.telefoneNormalizado),
          item.cidade, item.status]).join(' · '),
        open: item => window.editarLead?.(item.id),
        leadId: item => item.id
      },
      {
        type: 'Tarefa', icon: 'bi-check2-square', color: 'warning',
        items: window.tarefas || [],
        title: item => item.titulo || 'Tarefa',
        fields: item => textValues([item.titulo, item.leadNome, item.clientNome,
          item.descricao, item.id, item.data, item.status]),
        subtitle: item => textValues([item.leadNome || item.clientNome, item.data, item.status]).join(' · '),
        open: item => window.editarTarefa?.(item.id)
      }
    ];
    const candidates = [];
    const normalizedTerm = normalize(term);
    const terms = normalizedTerm.split(/\s+/).filter(Boolean);
    const consulta = consultaTelefone(term);
    for (const group of collections) {
      for (const item of group.items) {
        const fields = group.fields(item);
        const normalizedFields = fields.map(normalize);
        const allText = normalizedFields.join(' ');
        const telefones = group.telefones ? group.telefones(item) : [];
        const pontosTelefone = pontuarTelefone(consulta, telefones);
        if (consulta && consulta.completo && telefones.length) {
          // Telefone completo (com/sem DDI, DDD e 9o digito): so casa pelo
          // telefone normalizado. CPF de 11 digitos continua achando pelo
          // campo de CPF, sem expor o numero no resultado.
          const cpfCasa = consulta.digitos.length === 11
            && (group.cpfs ? group.cpfs(item) : [])
              .some(field => digits(field) === consulta.digitos);
          if (!pontosTelefone && !cpfCasa) continue;
        } else if (!terms.every(part => allText.includes(part)
          || (digits(part).length >= 4 && pontuarTelefone(consultaTelefone(part), telefones) > 0))
          && !pontosTelefone) continue;
        const exact = normalizedFields.some(field => field === normalizedTerm);
        const starts = normalizedFields.some(field => field.startsWith(normalizedTerm));
        const tokenStarts = terms.every(part => normalizedFields.some(field => field.split(/\s+/).some(token => token.startsWith(part))));
        let score = exact ? 100 : starts ? 82 : tokenStarts ? 68 : 45;
        if (pontosTelefone) score = Math.max(score, pontosTelefone);
        candidates.push({
          key: `${group.type}:${item.id}`,
          type: group.type,
          icon: group.icon,
          color: group.color,
          title: group.title(item),
          subtitle: group.subtitle(item),
          score,
          leadId: group.leadId ? group.leadId(item) : null,
          open: () => group.open(item)
        });
      }
    }
    (window.clients || []).forEach(client => {
      if (consulta && consulta.completo) return;
      (client.pagamentos || []).forEach((payment, index) => {
        const fields = textValues([client.nomeTitular, payment.data, payment.status, payment.forma,
          payment.valor, payment.id]);
        const allText = fields.map(normalize).join(' ');
        if (!terms.every(part => allText.includes(part))) return;
        candidates.push({
          key: `Pagamento:${client.id}:${payment.id || index}`,
          type: 'Pagamento', icon: 'bi-cash-coin', color: 'success',
          title: client.nomeTitular || 'Pagamento',
          subtitle: textValues([payment.data, payment.status, payment.forma]).join(' · '),
          score: 40,
          open: () => window.editarCliente?.(client.id)
        });
      });
    });
    return candidates;
  }

  function remoteSearchMode(term) {
    const value = String(term || '').trim();
    if (value.includes('@')) return 'email';
    // CPF so quando vem formatado como CPF; 11 digitos puros sao telefone
    // com DDD (a busca remota tambem consulta o campo de CPF nesse caso).
    if (/^\d{3}\.\d{3}\.\d{3}-\d{2}$/.test(value)) return 'cpf';
    if (/^\+?[\d\s().-]+$/.test(value) && digits(value).length >= 4) return 'telefone';
    return 'nome';
  }

  function normalizedRemoteTerm(term, mode) {
    if (mode === 'telefone') return telefoneCanonico(term) || digits(term);
    if (mode === 'cpf') return digits(term);
    return normalize(term);
  }

  function buildPrefixQuery(query, term, cursor) {
    const pageQuery = cursor ? query.startAfter(cursor) : query.startAt(term);
    return pageQuery.endAt(`${term}\uf8ff`).limit(PAGE_SIZE);
  }

  function queryFor(collection, field, term) {
    const db = window.db;
    const user = window.currentUser;
    if (!db || !user?.uid) return null;
    // Prefixo no servidor (indices userId+search* em firestore.indexes.json):
    // le so os matches, nao 500 docs/colecao por busca.
    return buildPrefixQuery(db.collection(collection).where('userId', '==', user.uid).orderBy(field), term);
  }

  function remoteSpecs(term) {
    const mode = remoteSearchMode(term);
    const base = [
      { collection: 'clients', type: 'Proposta/Cliente', icon: 'bi-person-badge', color: 'primary', title: data => data.nomeTitular || 'Cliente', subtitle: data => textValues([formatarTelefone(data.telefoneTitular || data.telefoneNormalizado), data.numeroProposta, data.status]).join(' · '), telefones: data => textValues([data.telefoneTitular, data.telefoneNormalizado, data.searchTelefone]), open: item => window.editarCliente?.(item.id) },
      { collection: 'leads', type: 'Lead', icon: 'bi-funnel', color: 'info', title: data => data.nome || 'Lead', subtitle: data => textValues([formatarTelefone(data.telefone || data.telefoneNormalizado), data.cidade, data.status]).join(' · '), telefones: data => textValues([data.telefone, data.telefoneNormalizado, data.searchTelefone]), open: item => window.editarLead?.(item.id) }
    ];
    if (mode === 'telefone') {
      // Uma consulta de prefixo por variante (com/sem 55, com/sem 9):
      // searchTelefone guarda o numero como foi digitado.
      const specs = [];
      for (const grupo of base) {
        for (const prefixo of prefixosTelefone(term)) {
          specs.push({ ...grupo, field: 'searchTelefone', mode, term: prefixo });
        }
        // 11 digitos tambem pode ser CPF: consulta o campo, sem exibir.
        if (digits(term).length === 11) {
          specs.push({ ...grupo, field: grupo.collection === 'clients' ? 'cpfTitular' : 'searchCpf', mode: 'cpf', term: digits(term) });
        }
      }
      return specs;
    }
    const field = mode === 'email' ? 'searchEmail' : mode === 'cpf' ? 'searchCpf' : 'searchNome';
    const specs = base.map(grupo => ({
      ...grupo,
      field: mode === 'cpf' && grupo.collection === 'clients' ? 'cpfTitular' : field,
      mode
    }));
    if (mode === 'nome') specs.push({ collection: 'tarefas', field: 'searchTitulo', mode, type: 'Tarefa', icon: 'bi-check2-square', color: 'warning', title: data => data.titulo || 'Tarefa', subtitle: data => textValues([data.leadNome, data.data, data.status]).join(' · '), open: item => window.editarTarefa?.(item.id) });
    return specs;
  }

  async function loadRemotePage(term, sequence) {
    if (!window.currentUser?.uid || !window.db) return;
    // Nao-dono: registros tem userId=organizacao e as regras atuais
    // recusam leitura direta; a busca local ja usa a base escopada
    // carregada pelo servidor (vendedor so ve o que e dele).
    const perfil = window.currentProfile || {};
    const ehDono = perfil.isOwner === true || (perfil.organizationId && perfil.organizationId === window.currentUser.uid);
    if (!ehDono) { state.loading = false; state.remoteFailed = false; sortResults(); render(); return; }
    state.loading = true;
    state.remoteFailed = false;
    render();
    const specs = remoteSpecs(term);
    if (!specs.length) { state.loading = false; sortResults(); render(); return; }
    const outcomes = await Promise.allSettled(specs.map(async spec => {
      const queryTerm = spec.term || normalizedRemoteTerm(term, spec.mode);
      const query = queryFor(spec.collection, spec.field, queryTerm);
      if (!query) return { spec, docs: [] };
      let snapshot;
      try { snapshot = await query.get(); }
      catch (e) {
        if (!/failed-precondition|index/i.test(String(e?.code || e?.message || ''))) throw e;
        snapshot = await window.db.collection(spec.collection).where('userId', '==', window.currentUser.uid).limit(50).get();
      }
      return { spec, docs: snapshot.docs, hasMore: false,
        cursor: snapshot.docs.length ? snapshot.docs[snapshot.docs.length - 1] : null };
    }));
    if (sequence !== state.sequence) return;
    let succeeded = 0;
    outcomes.forEach(outcome => {
      if (outcome.status !== 'fulfilled') {
        state.remoteFailed = true;
        return;
      }
      succeeded++;
      const { spec, docs, hasMore, cursor } = outcome.value;
      const specKey = `${spec.collection}:${spec.field}:${spec.term || ''}`;
      state.hasMore.set(specKey, !!hasMore);
      if (cursor) state.cursors.set(specKey, cursor);
      docs.forEach(doc => {
        const data = doc.data();
        const normalizedTerm = spec.term || normalizedRemoteTerm(term, spec.mode);
        const searchable = String(data[spec.field] || '');
        if (!searchable.startsWith(normalizedTerm)) return;
        // Telefone completo: confirma pela variante normalizada, nao so
        // pelo prefixo (prefixo parcial nao vira falso positivo).
        const pontosTelefone = spec.mode === 'telefone'
          ? pontuarTelefone(consultaTelefone(term), spec.telefones ? spec.telefones(data) : [searchable])
          : 0;
        if (spec.mode === 'telefone' && consultaTelefone(term)?.completo && !pontosTelefone) return;
        const exact = searchable === normalizedTerm;
        const key = `${spec.type}:${doc.id}`;
        const candidate = {
          key, type: spec.type, icon: spec.icon, color: spec.color,
          title: spec.title(data), subtitle: spec.subtitle(data),
          score: pontosTelefone || (exact ? 100 : 82),
          leadId: spec.collection === 'leads' ? doc.id : null,
          open: () => spec.open({ id: doc.id, ...data })
        };
        const existing = state.results.findIndex(result => result.key === key);
        if (existing < 0) state.results.push(candidate);
        else if (candidate.score > state.results[existing].score) state.results[existing] = candidate;
      });
    });
    if (!succeeded && outcomes.length) state.remoteFailed = true;
    state.loading = false;
    sortResults();
    render();
  }

  function sortResults() {
    state.results.sort((a, b) => b.score - a.score || a.title.localeCompare(b.title, 'pt-BR'));
  }

  function hasRemoteMore() {
    return Array.from(state.hasMore.values()).some(Boolean);
  }

  function render() {
    const elements = getElements();
    if (!elements) return;
    const visible = state.results.slice(0, state.visibleLimit);
    if (!visible.length && state.term && !state.loading) {
      const consulta = consultaTelefone(state.term);
      const mensagem = consulta && consulta.completo
        ? `Nenhum lead ou cliente com o telefone ${escapeHtml(formatarTelefone(state.term) || state.term)} na sua base. Confira o DDD ou busque pelo nome.`
        : 'Nenhum resultado. Tente o telefone com DDD ou parte do nome.';
      state.list.innerHTML = `<div class="p-3 text-muted small"><i class="bi bi-telephone-x me-1" aria-hidden="true"></i>${mensagem}</div>`;
    } else state.list.innerHTML = visible.map((result, index) => `<div class="dropdown-item d-flex align-items-center gap-2 py-2 crm-global-search-option" role="option" tabindex="-1" id="crm-global-search-option-${index}" aria-selected="${index === state.activeIndex}" data-index="${index}"><i class="bi ${escapeHtml(result.icon)} text-${escapeHtml(result.color)}" aria-hidden="true"></i><div style="min-width:0"><div class="fw-bold small text-truncate">${escapeHtml(result.title)}</div><div class="text-muted crm-global-search-subtitle">${escapeHtml(result.type)}${result.subtitle ? ` · ${escapeHtml(result.subtitle)}` : ''}</div></div></div>`).join('');
    const moreLocal = state.results.length > visible.length;
    const moreRemote = hasRemoteMore();
    state.moreButton.hidden = !(moreLocal || moreRemote || state.loading);
    state.moreButton.disabled = state.loading;
    state.moreButton.textContent = state.loading ? 'Buscando…' : 'Carregar mais resultados';
    if (state.actions) {
      const ativo = state.activeIndex >= 0 ? visible[state.activeIndex] : visible.find(r => r.leadId);
      if (ativo?.leadId) {
        const statusBotoes = ['Em Atendimento', 'Em Negociação', 'Perfil Inválido', 'Convertido']
          .map(status => `<button type="button" class="btn btn-outline-secondary btn-sm" data-acao-lead="status" data-lead-id="${escapeHtml(ativo.leadId)}" data-status="${escapeHtml(status)}">${escapeHtml(status)}</button>`).join('');
        state.actions.innerHTML = `<div class="small fw-bold mb-1">Ações rápidas — ${escapeHtml(ativo.title)}</div>`
          + `<div class="d-flex flex-wrap gap-1">`
          + `<button type="button" class="btn btn-success btn-sm" data-acao-lead="whatsapp" data-lead-id="${escapeHtml(ativo.leadId)}"><i class="bi bi-whatsapp"></i> WhatsApp (painel)</button>`
          + `<button type="button" class="btn btn-outline-primary btn-sm" data-acao-lead="ficha" data-lead-id="${escapeHtml(ativo.leadId)}">Ver ficha/proposta</button>`
          + statusBotoes + `</div>`;
        state.actions.hidden = false;
      } else {
        state.actions.hidden = true;
        state.actions.innerHTML = '';
      }
    }
    if (state.loading) state.status.textContent = `Buscando resultados para ${state.term}.`;
    else if (state.remoteFailed) state.status.textContent = `${visible.length} resultado(s) carregado(s). A busca remota não respondeu; confira a conexão e as regras do Firebase.`;
    else if (!state.results.length) state.status.textContent = state.term ? 'Nenhum resultado encontrado.' : '';
    else state.status.textContent = `${visible.length} de ${state.results.length} resultado(s) exibido(s)${moreRemote ? ', há mais resultados remotos' : ''}.`;
    elements.input.setAttribute('aria-expanded', String(elements.container.style.display === 'block'));
    if (state.activeIndex >= 0 && visible[state.activeIndex]) elements.input.setAttribute('aria-activedescendant', `crm-global-search-option-${state.activeIndex}`);
    else elements.input.removeAttribute('aria-activedescendant');
  }

  function setActive(index) {
    const max = Math.min(state.results.length, state.visibleLimit) - 1;
    if (index < 0 || index > max) return;
    state.activeIndex = index;
    render();
    state.list.querySelector(`#crm-global-search-option-${index}`)?.scrollIntoView({ block: 'nearest' });
  }

  function selectResult(index) {
    const result = state.results[index];
    if (!result) return;
    close();
    const elements = getElements();
    if (elements) elements.input.value = '';
    try { result.open?.(); } catch (_) { window.showToast?.('Não foi possível abrir esse registro. Atualize a página e tente novamente.', 'warning'); }
  }

  async function loadMore() {
    if (state.loading) return;
    const next = state.visibleLimit + DISPLAY_PAGE_SIZE;
    const localRemaining = state.results.length > state.visibleLimit;
    state.visibleLimit = next;
    if (!localRemaining && hasRemoteMore()) await loadRemotePage(state.term, state.sequence);
    else render();
  }

  function resetResults(term, opcoes) {
    state.sequence++;
    state.term = term;
    state.results = [];
    state.visibleLimit = DISPLAY_PAGE_SIZE;
    state.cursors.clear();
    state.hasMore.clear();
    state.activeIndex = -1;
    state.remoteFailed = false;
    if (term.length < 2) {
      state.loading = false;
      render();
      close();
      return;
    }
    state.results = localCandidates(term);
    sortResults();
    // Colou um telefone completo e so um registro casa: abre a ficha.
    const consulta = consultaTelefone(term);
    if (opcoes?.abrirSeUnico && consulta?.completo) {
      const exatos = state.results.filter(result => result.score >= 95);
      if (exatos.length === 1) {
        selectResult(state.results.indexOf(exatos[0]));
        return;
      }
    }
    setOpen(true);
    render();
    const sequence = state.sequence;
    loadRemotePage(term, sequence).catch(() => {
      if (sequence !== state.sequence) return;
      state.loading = false;
      state.remoteFailed = true;
      render();
    });
  }

  function search() {
    clearTimeout(state.timer);
    const elements = getElements();
    if (!elements) return;
    state.timer = setTimeout(() => resetResults(elements.input.value.trim()), 300);
  }

  function onInputKeydown(event) {
    const count = Math.min(state.results.length, state.visibleLimit);
    if (event.key === '/' && event.target === getElements()?.input) {
      // Slash typed inside the search field remains a literal character.
      event.stopPropagation();
      return;
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (count) setActive(state.activeIndex < 0 ? 0 : Math.min(count - 1, state.activeIndex + 1));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (count) setActive(state.activeIndex < 0 ? count - 1 : Math.max(0, state.activeIndex - 1));
    } else if (event.key === 'PageDown') {
      event.preventDefault();
      if (count) setActive(Math.min(count - 1, Math.max(0, state.activeIndex) + 5));
    } else if (event.key === 'PageUp') {
      event.preventDefault();
      if (count) setActive(Math.max(0, state.activeIndex - 5));
    } else if (event.key === 'Home' && event.altKey) {
      event.preventDefault();
      if (count) setActive(0);
    } else if (event.key === 'End' && event.altKey) {
      event.preventDefault();
      if (count) setActive(count - 1);
    } else if (event.key === 'Enter') {
      if (state.activeIndex >= 0 || count) {
        event.preventDefault();
        selectResult(state.activeIndex >= 0 ? state.activeIndex : 0);
      }
    } else if (event.key === 'Escape') {
      close();
    } else if (event.key === 'Tab') {
      close();
    }
  }

  getElements();
  window.buscaGlobal = search;
  window.executarBuscaGlobal = selectResult;
  window.crmGlobalSearch = {
    search,
    close,
    getResults: () => state.results.map(({ key, type, title, subtitle, score, leadId }) => ({ key, type, title, subtitle, score, leadId: leadId || null })),
    loadMore,
    classifyRemoteTerm: remoteSearchMode,
    normalizeRemoteTerm: normalizedRemoteTerm,
    buildPrefixQuery,
    telefoneCanonico,
    telefoneInternacional,
    variantesTelefone: canonico => [...variantesTelefone(canonico)],
    formatarTelefone,
    consultaTelefone,
    pontuarTelefone,
    prefixosTelefone,
    buscarLocal: term => localCandidates(term)
      .map(({ key, type, title, subtitle, score, leadId }) => ({ key, type, title, subtitle, score, leadId: leadId || null }))
      .sort((a, b) => b.score - a.score)
  };
})(window, document);
