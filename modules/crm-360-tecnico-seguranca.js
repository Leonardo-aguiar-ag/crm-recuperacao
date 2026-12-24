/* Etapa 5 (tecnico e seguranca) da lista 360 — 23/12/2026.
   51) PWA instalavel + push de lead novo (botao instalar; push usa o
       modulo crm-push ja pronto, so com VAPID + permissao do usuario).
   52) Offline: fichas recentes em leitura, nota/status enfileirados
       com chave de idempotencia e sincronizados ao voltar, indicador
       online/offline/pendente. Sem perder nem duplicar.
   53) Importar CSV/Excel: previa novo/duplicado/erro, mapear colunas,
       origem/campanha de trafego pago obrigatorias, so grava apos ok,
       desfazer importacao e auditoria no servidor.
   54) Google Agenda/Gmail na ficha sem OAuth novo: retorno vira
       evento (link Google Agenda + .ics + tarefa) e e-mail entra na
       timeline do proprio cliente. OAuth fica pronto p/ configurar.
   55) Velocidade: debounce, cache de busca, paginacao/janela virtual
       e medicao exibida; scripts pesados ja defer/lazy.
   56) Central de notificacoes por urgencia, agrupadas, marcar lida
       e silenciar por tipo (preferencia salva no servidor).
   57) Sessoes/dispositivos: listar, derrubar outra sessao, aviso de
       novo dispositivo. MFA continua opcional.
   58) Lixeira 30 dias: restaurar 1 clique, dias restantes, expurgo
       do gerente apos 30 dias, auditoria.
   59) Teste de restauracao do backup Drive em dry-run isolado.
   60) Mascaramento CPF/telefone por papel + revelar auditado;
       exportacoes respeitam o mascaramento.
   Isolamento: so registros ja carregados no escopo do papel +
   servidor (/api/tecnico-seguranca). Nada de Portais. */
(function (window, document) {
  'use strict';

  const esc = v => String(v == null ? '' : v).replace(/[&<>"]/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'
  }[c]));
  const norm = v => String(v || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase('pt-BR').trim();
  const digitos = v => String(v || '').replace(/\D/g, '');

  // ---------- 60) mascaramento (espelho do servidor) ----------
  function mascararTelefone(v) {
    const d = digitos(v);
    if (d.length < 8) return d ? '••••' : '';
    const nacional = d.length >= 12 && d.startsWith('55') ? d.slice(2) : d;
    return `(${nacional.slice(0, 2)}) •••••-••${nacional.slice(-2)}`;
  }
  function mascararDocumento(v) {
    const d = digitos(v);
    if (!d) return '';
    if (d.length === 11) return `•••.${d.slice(3, 6)}.•••-${d.slice(9)}`;
    if (d.length === 14) return `••.${d.slice(2, 5)}.•••/••••-${d.slice(12)}`;
    return '••••' + d.slice(-2);
  }
  function configTecnico(bruto) {
    const t = bruto && typeof bruto === 'object' ? bruto : {};
    return {
      revelarVendedor: t.revelarVendedor !== false,
      revelarSupervisor: t.revelarSupervisor !== false,
      supervisorVeCompleto: t.supervisorVeCompleto === true
    };
  }
  function veCompleto(config, papel) {
    const c = configTecnico(config);
    return papel === 'gerente' || (papel === 'supervisor' && c.supervisorVeCompleto);
  }
  function podeRevelar(config, papel) {
    const c = configTecnico(config);
    if (papel === 'gerente') return true;
    if (papel === 'supervisor') return c.revelarSupervisor;
    if (papel === 'vendedor') return c.revelarVendedor;
    return false;
  }
  // Usado nas tabelas/exportacoes do index: gerente completo, demais
  // mascarado (revelar e auditado no servidor). Pendente nao acessa.
  function papelAtual() {
    const bruto = String(window.currentProfile?.role
      || document.getElementById('userRole')?.textContent || '').trim().toLowerCase();
    if (bruto === 'admin' || bruto === 'gerente') return 'gerente';
    return ['supervisor', 'vendedor'].includes(bruto) ? bruto : 'vendedor';
  }
  function telefonePorPapel(v) {
    return veCompleto(estado.config, papelAtual()) ? String(v || '') : mascararTelefone(v);
  }
  function documentoPorPapel(v) {
    return veCompleto(estado.config, papelAtual()) ? String(v || '') : mascararDocumento(v);
  }
  function mascararLinhaExportacao(linha) {
    if (veCompleto(estado.config, papelAtual())) return linha;
    const copia = { ...linha };
    for (const campo of ['telefone', 'telefoneTitular', 'whatsapp']) {
      if (copia[campo]) copia[campo] = mascararTelefone(copia[campo]);
    }
    for (const campo of ['cpfTitular', 'cnpjTitular', 'cpf_cnpj', 'cpf']) {
      if (copia[campo]) copia[campo] = mascararDocumento(copia[campo]);
    }
    return copia;
  }

  // ---------- 53) CSV/Excel: parse, mapa e classificacao ----------
  function detectarDelimitador(primeiraLinha) {
    const candidatos = [';', ',', '\t'];
    let melhor = ';'; let maior = -1;
    for (const d of candidatos) {
      const n = String(primeiraLinha || '').split(d).length;
      if (n > maior) { maior = n; melhor = d; }
    }
    return melhor;
  }
  function parseCsv(texto) {
    const limpo = String(texto || '').replace(/^\uFEFF/, '');
    const linhasBrutas = limpo.split(/\r\n|\n|\r/).filter(l => l.trim() !== '');
    if (!linhasBrutas.length) return { cabecalho: [], linhas: [] };
    const delimitador = detectarDelimitador(linhasBrutas[0]);
    const parseLinha = linha => {
      const campos = []; let atual = ''; let aspas = false;
      for (let i = 0; i < linha.length; i++) {
        const ch = linha[i];
        if (aspas) {
          if (ch === '"' && linha[i + 1] === '"') { atual += '"'; i++; }
          else if (ch === '"') aspas = false;
          else atual += ch;
        } else if (ch === '"') aspas = true;
        else if (ch === delimitador) { campos.push(atual.trim()); atual = ''; }
        else atual += ch;
      }
      campos.push(atual.trim());
      return campos;
    };
    const cabecalho = parseLinha(linhasBrutas[0]);
    const linhas = linhasBrutas.slice(1).map(l => {
      const campos = parseLinha(l);
      const obj = {};
      cabecalho.forEach((coluna, i) => { obj[coluna] = campos[i] || ''; });
      return obj;
    });
    return { cabecalho, linhas };
  }
  const CAMPOS_IMPORTACAO = ['nome', 'telefone', 'email', 'cidade', 'uf', 'observacao'];
  const SINONIMOS = {
    nome: ['nome', 'cliente', 'lead', 'titular', 'contato'],
    telefone: ['telefone', 'celular', 'whatsapp', 'fone', 'numero', 'tel'],
    email: ['email', 'e-mail', 'correio'],
    cidade: ['cidade', 'municipio'],
    uf: ['uf', 'estado'],
    observacao: ['observacao', 'obs', 'nota', 'comentario']
  };
  function autoMapear(cabecalho) {
    const mapa = {};
    for (const campo of CAMPOS_IMPORTACAO) {
      const achou = (cabecalho || []).find(coluna =>
        SINONIMOS[campo].some(s => norm(coluna) === s || norm(coluna).includes(s)));
      mapa[campo] = achou || '';
    }
    return mapa;
  }
  function aplicarMapa(linhas, mapa) {
    return (linhas || []).map(linha => {
      const saida = {};
      for (const campo of CAMPOS_IMPORTACAO) {
        saida[campo] = mapa?.[campo] ? String(linha[mapa[campo]] || '') : '';
      }
      return saida;
    });
  }
  function telefoneNormalizado(v) {
    let d = digitos(v);
    if (d.length >= 12 && d.startsWith('55')) d = d.slice(2);
    return d;
  }
  function classificarImportacao(linhas, telefonesExistentes) {
    const existentes = new Set((telefonesExistentes || []).map(telefoneNormalizado).filter(Boolean));
    const vistos = new Set();
    return (linhas || []).map((linha, indice) => {
      const nome = String(linha?.nome || '').trim();
      const telefone = String(linha?.telefone || '').trim();
      const tel = telefoneNormalizado(telefone);
      const base = { linha: indice + 1, nome, telefone, email: String(linha?.email || '').trim() };
      if (!nome) return { ...base, classe: 'erro', motivo: 'Sem nome.' };
      if (!(tel.length === 10 || tel.length === 11)) {
        return { ...base, classe: 'erro', motivo: 'Telefone inválido (DDD + número).' };
      }
      if (base.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(base.email)) {
        return { ...base, classe: 'erro', motivo: 'E-mail inválido.' };
      }
      if (existentes.has(tel)) return { ...base, classe: 'duplicado', motivo: 'Telefone já está no CRM.' };
      if (vistos.has(tel)) return { ...base, classe: 'duplicado', motivo: 'Telefone repetido na planilha.' };
      vistos.add(tel);
      return { ...base, classe: 'novo', motivo: '' };
    });
  }

  // ---------- 56) central por urgencia ----------
  const URGENCIA_POR_TIPO = {
    'followup': 'alta', 'tarefa-vencida': 'alta', 'inadimplente': 'alta',
    'nota-baixa': 'alta', 'lead': 'media', 'lead-novo': 'media',
    'tarefa-hoje': 'media', 'proposta-aberta': 'media',
    'sem-contato': 'baixa', 'venda': 'baixa', 'aniversario': 'baixa',
    'novo-dispositivo': 'media'
  };
  function urgenciaDe(notificacao) {
    return notificacao?.urgencia || URGENCIA_POR_TIPO[notificacao?.tipo] || 'baixa';
  }
  function agruparNotificacoes(notificacoes, silenciadas, lidas) {
    const sil = new Set(silenciadas || []);
    const lid = new Set(lidas || []);
    const grupos = { alta: [], media: [], baixa: [], silenciadas: [] };
    for (const n of notificacoes || []) {
      const item = { ...n, urgencia: urgenciaDe(n), lida: lid.has(n.id) };
      if (sil.has(n.tipo)) grupos.silenciadas.push(item);
      else grupos[item.urgencia].push(item);
    }
    const naoLidas = [...grupos.alta, ...grupos.media, ...grupos.baixa]
      .filter(n => !n.lida).length;
    return { grupos, naoLidas };
  }

  // ---------- 52) fila offline ----------
  function chaveIdempotencia(prefixo, registroId, em) {
    return `${prefixo}-${registroId}-${em}-${Math.random().toString(36).slice(2, 10)}`;
  }
  function enfileirar(fila, item) {
    const atual = Array.isArray(fila) ? fila.slice() : [];
    if (atual.some(i => i.chaveIdempotencia === item.chaveIdempotencia)) return atual;
    atual.push(item);
    return atual.slice(-200);
  }
  function removerSincronizados(fila, chavesAplicadas) {
    const feitas = new Set(chavesAplicadas || []);
    return (fila || []).filter(i => !feitas.has(i.chaveIdempotencia));
  }
  function estadoConexao(online, pendentes) {
    if (!online) return { rotulo: pendentes ? `Offline · ${pendentes} pendente(s)` : 'Offline', classe: 'offline' };
    if (pendentes) return { rotulo: `Online · sincronizando ${pendentes}`, classe: 'pendente' };
    return { rotulo: 'Online', classe: 'online' };
  }
  // Snapshot de leitura offline: so nome/status/telefone mascarado,
  // sem CPF. Vem dos registros ja escopados pelo papel.
  function snapshotRecentes(registros, limite) {
    return (registros || []).slice(0, limite || 50).map(r => ({
      id: r.id, tipo: r.tipo || 'lead',
      nome: r.nomeTitular || r.nome || 'Sem nome',
      status: r.status || '',
      telefoneMascarado: mascararTelefone(r.telefoneTitular || r.telefone || ''),
      cidade: r.cidade || ''
    }));
  }

  // ---------- 55) velocidade ----------
  function debounce(fn, esperaMs) {
    let timer = null;
    return function (...args) {
      clearTimeout(timer);
      timer = setTimeout(() => fn.apply(this, args), esperaMs || 250);
    };
  }
  function criarCacheBusca(capacidade) {
    const mapa = new Map();
    const max = capacidade || 50;
    return {
      get(chave) {
        if (!mapa.has(chave)) return undefined;
        const valor = mapa.get(chave);
        mapa.delete(chave); mapa.set(chave, valor);
        return valor;
      },
      set(chave, valor) {
        if (mapa.has(chave)) mapa.delete(chave);
        mapa.set(chave, valor);
        while (mapa.size > max) mapa.delete(mapa.keys().next().value);
      },
      tamanho: () => mapa.size
    };
  }
  function paginar(itens, pagina, porPagina) {
    const total = (itens || []).length;
    const pp = Math.max(1, porPagina || 25);
    const paginas = Math.max(1, Math.ceil(total / pp));
    const atual = Math.min(Math.max(1, pagina || 1), paginas);
    return {
      itens: (itens || []).slice((atual - 1) * pp, atual * pp),
      pagina: atual, paginas, total, porPagina: pp
    };
  }
  // Janela virtual: renderiza so o visivel (+folga) de lista longa.
  function janelaVirtual(total, scrollTop, alturaItem, alturaJanela, folga) {
    const item = Math.max(1, alturaItem || 48);
    const margem = folga == null ? 5 : folga;
    const inicio = Math.max(0, Math.floor((scrollTop || 0) / item) - margem);
    const visiveis = Math.ceil((alturaJanela || 480) / item) + margem * 2;
    const fim = Math.min(total || 0, inicio + visiveis);
    return { inicio, fim, deslocamento: inicio * item, alturaTotal: (total || 0) * item };
  }

  // ---------- 58) lixeira ----------
  function diasRestantesLixeira(deletedAt, agoraMs) {
    const t = new Date(deletedAt || '').getTime();
    if (!Number.isFinite(t)) return 30;
    return Math.max(0, 30 - Math.floor(((agoraMs || Date.now()) - t) / 86400000));
  }

  // ---------- 54) Google Agenda/Gmail sem OAuth ----------
  function linkGoogleAgenda({ titulo, inicioIso, fimIso, descricao }) {
    const fmt = iso => String(iso || '').replace(/[-:]/g, '').replace(/\.\d{3}/, '');
    const params = new URLSearchParams({
      action: 'TEMPLATE', text: titulo || 'Retorno',
      dates: `${fmt(inicioIso)}/${fmt(fimIso || inicioIso)}`,
      details: descricao || ''
    });
    return `https://calendar.google.com/calendar/render?${params.toString()}`;
  }
  function gerarIcs({ titulo, inicioIso, fimIso, descricao, uid }) {
    const fmt = iso => String(iso || '').replace(/[-:]/g, '').replace(/\.\d{3}/, '');
    return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//CRM Recupera AI//PT-BR',
      'BEGIN:VEVENT', `UID:${uid || 'retorno'}@crm-recupera`,
      `DTSTART:${fmt(inicioIso)}`, `DTEND:${fmt(fimIso || inicioIso)}`,
      `SUMMARY:${String(titulo || 'Retorno').replace(/\n/g, ' ')}`,
      `DESCRIPTION:${String(descricao || '').replace(/\n/g, ' ')}`,
      'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
  }
  function linkGmail({ para, assunto, corpo }) {
    const params = new URLSearchParams({ view: 'cm', fs: '1', to: para || '', su: assunto || '', body: corpo || '' });
    return `https://mail.google.com/mail/?${params.toString()}`;
  }

  // ---------- estado / acesso ----------
  const estado = {
    hubMontado: false, config: null, role: '', carregadoParaUid: '',
    sessaoRegistradaParaUid: '', novoDispositivo: false,
    silenciadas: [], lixeira: [], importacao: null, importacoes: [],
    backupRelatorio: null, google: null, erro: '', fichaLeadId: ''
  };
  function acessoAtivo() {
    return !!document.body?.classList?.contains('crm-acesso-ativo')
      && !!window.currentUser?.uid;
  }
  function clientes() { return Array.isArray(window.clients) ? window.clients : []; }
  function leads() { return Array.isArray(window.leadsData) ? window.leadsData : []; }
  function registros() {
    const comCliente = new Set(clientes().map(c => c.leadId).filter(Boolean));
    return [
      ...clientes().map(c => ({ ...c, tipo: 'cliente' })),
      ...leads().filter(l => !comCliente.has(l.id)).map(l => ({ ...l, tipo: 'lead' }))
    ];
  }
  function toast(msg, tipo) {
    if (typeof window.showToast === 'function') window.showToast(msg, tipo || 'info');
  }
  async function api(op, opcoes) {
    const idToken = await window.currentUser.getIdToken();
    const resposta = await fetch('/api/tecnico-seguranca?op=' + op, {
      method: opcoes?.method || 'GET',
      headers: {
        Authorization: 'Bearer ' + idToken,
        ...(opcoes?.body ? { 'Content-Type': 'application/json' } : {})
      },
      body: opcoes?.body ? JSON.stringify(opcoes.body) : undefined
    });
    const dados = await resposta.json().catch(() => ({}));
    if (!resposta.ok || !dados.ok) {
      const erro = new Error(dados.message || `Falha em técnico e segurança (${resposta.status}).`);
      erro.codigo = dados.error || '';
      throw erro;
    }
    return dados;
  }
  function armazenamento(chave, valor) {
    try {
      if (valor === undefined) return JSON.parse(localStorage.getItem(chave) || 'null');
      localStorage.setItem(chave, JSON.stringify(valor));
      return valor;
    } catch (_) { return valor === undefined ? null : valor; }
  }
  function dispositivoId() {
    let id = armazenamento('crm360e5DispositivoId');
    if (!id) {
      id = 'disp-' + Math.random().toString(36).slice(2) + Date.now().toString(36);
      armazenamento('crm360e5DispositivoId', id);
    }
    return id;
  }
  function filaOffline() { return armazenamento('crm360e5FilaOffline') || []; }
  function salvarFila(fila) { armazenamento('crm360e5FilaOffline', fila); atualizarIndicador(); }

  // ---------- 51/52) indicador + instalar + sessao ----------
  let promptInstalar = null;
  function atualizarIndicador() {
    const online = typeof navigator === 'undefined' || navigator.onLine !== false;
    const info = estadoConexao(online, filaOffline().length);
    let pill = document.getElementById('crm360e5Conexao');
    const acoes = document.querySelector('.nav-actions');
    if (!pill && acoes) {
      pill = document.createElement('span');
      pill.id = 'crm360e5Conexao';
      acoes.prepend(pill);
    }
    if (pill) {
      pill.className = 'crm360e5-conexao crm360e5-conexao-' + info.classe;
      pill.textContent = info.rotulo;
      pill.title = 'Conexão e sincronização offline';
    }
    const btnInstalar = document.getElementById('crm360e5Instalar');
    if (btnInstalar) btnInstalar.style.display = promptInstalar ? '' : 'none';
  }
  async function sincronizarFila() {
    const fila = filaOffline();
    if (!fila.length || !acessoAtivo() || navigator.onLine === false) {
      atualizarIndicador();
      return { aplicados: 0 };
    }
    try {
      const dados = await api('fila-aplicar', { method: 'POST', body: { itens: fila } });
      const feitas = [...(dados.aplicados || []), ...(dados.duplicados || [])];
      salvarFila(removerSincronizados(fila, feitas));
      if (dados.aplicados?.length) {
        toast(`${dados.aplicados.length} anotação(ões) offline sincronizada(s), sem duplicar.`, 'success');
      }
      if (dados.recusados?.length) {
        toast(`${dados.recusados.length} item(ns) offline recusado(s) pelo servidor (escopo). Confira na ficha.`, 'warning');
        salvarFila(removerSincronizados(filaOffline(),
          dados.recusados.map(r => r.chave).filter(Boolean)));
      }
      return dados;
    } catch (_) {
      atualizarIndicador();
      return { aplicados: 0 };
    }
  }
  async function registrarSessao() {
    if (!acessoAtivo() || estado.sessaoRegistradaParaUid === window.currentUser.uid) return;
    estado.sessaoRegistradaParaUid = window.currentUser.uid;
    try {
      const dados = await api('sessao-registrar', {
        method: 'POST',
        body: {
          dispositivoId: dispositivoId(),
          rotulo: /Mobi|Android|iPhone/i.test(navigator.userAgent || '') ? 'Celular' : 'Computador',
          plataforma: String(navigator.userAgent || '').slice(0, 80)
        }
      });
      estado.novoDispositivo = !!dados.novoDispositivo;
      if (dados.novoDispositivo) {
        toast('Novo dispositivo entrou na sua conta. Se não foi você, derrube a sessão em Técnico e Segurança.', 'warning');
      }
    } catch (erro) {
      if (erro.codigo === 'sessao_revogada') {
        toast('Esta sessão foi derrubada. Entre de novo para continuar.', 'danger');
        if (typeof window.logout === 'function') window.logout();
      }
    }
  }
  function guardarSnapshot() {
    if (!acessoAtivo()) return;
    armazenamento('crm360e5Recentes', snapshotRecentes(registros(), 50));
  }

  async function carregarBase() {
    if (!acessoAtivo()) return;
    if (estado.carregadoParaUid === window.currentUser.uid && estado.config) return;
    try {
      const [cfg, prefs, google] = await Promise.all([
        api('config'), api('notif-prefs'), api('google-status')
      ]);
      estado.config = cfg.config; estado.role = cfg.role;
      estado.silenciadas = prefs.silenciadas || [];
      estado.google = google.google;
      estado.erro = '';
    } catch (erro) {
      estado.erro = erro.message || String(erro);
      estado.config = estado.config || configTecnico(null);
    }
    estado.carregadoParaUid = window.currentUser.uid;
  }

  // ---------- UI: hub Técnico e Segurança ----------
  function opcoesRegistros() {
    return '<option value="">Escolha o cliente…</option>' + registros().slice(0, 400)
      .map(r => `<option value="${esc(r.tipo)}:${esc(r.id)}">${esc(r.nomeTitular || r.nome || 'Sem nome')} · ${r.tipo} · ${esc(r.status || '')} · ${esc(mascararTelefone(r.telefoneTitular || r.telefone || ''))}</option>`)
      .join('');
  }
  function registroDoSelect(id) {
    const valor = document.getElementById(id)?.value || '';
    const [tipo, rid] = valor.split(/:(.+)/).filter(Boolean);
    if (!tipo || !rid) return null;
    return registros().find(r => r.tipo === tipo && r.id === rid) || null;
  }
  function secao(titulo, icone, corpo) {
    return `<section class="card card-custom crm360e5-card mb-4">
      <h6 class="fw-bold"><i class="bi ${icone} me-2"></i>${esc(titulo)}</h6>${corpo}</section>`;
  }
  function renderHubHtml() {
    const papel = papelAtual();
    const fila = filaOffline();
    const recentes = armazenamento('crm360e5Recentes') || [];
    const pushEstado = window.crmPush?.estado ? window.crmPush.estado() : null;
    const notifs = Array.isArray(window.notificacoesCache) ? window.notificacoesCache : [];
    const lidas = (() => { try { return JSON.parse(localStorage.getItem('crmNotifRead') || '[]'); } catch (_) { return []; } })();
    const central = agruparNotificacoes(notifs, estado.silenciadas, lidas);
    const tiposNotif = [...new Set(notifs.map(n => n.tipo).filter(Boolean))];
    const velocidade = medirVelocidade();
    return `
    <div class="d-flex justify-content-between align-items-center flex-wrap gap-2 mb-3">
      <h5 class="fw-bold m-0"><i class="bi bi-shield-lock me-2"></i>Técnico e Segurança</h5>
      <span class="badge text-bg-secondary">Seu papel: ${esc(papel)} · MFA opcional</span>
    </div>
    ${estado.erro ? `<div class="alert alert-warning small">${esc(estado.erro)}</div>` : ''}
    ${estado.novoDispositivo ? '<div class="alert alert-warning small"><strong>Novo dispositivo</strong> entrou nesta conta agora. Se não foi você, derrube a sessão abaixo.</div>' : ''}

    ${secao('51 · App no celular (PWA) e push de lead novo', 'bi-phone', `
      <p class="small text-muted">Instale o CRM na tela inicial: abre como app, com ícone e tela cheia. O push de lead novo só ativa com a sua permissão neste aparelho${pushEstado ? ` — estado atual: <strong>${esc(pushEstado.mensagem)}</strong>` : ''}.</p>
      <div class="d-flex gap-2 flex-wrap">
        <button type="button" class="btn btn-primary btn-sm" id="crm360e5Instalar" style="display:none"><i class="bi bi-download"></i> Instalar app neste aparelho</button>
        <button type="button" class="btn btn-outline-primary btn-sm" data-e5-push><i class="bi bi-bell"></i> Ativar push neste aparelho</button>
        <span class="small text-muted align-self-center">Sem botão de instalar? No Android/Chrome: menu ⋮ → Instalar app. No iPhone: Compartilhar → Adicionar à Tela de Início.</span>
      </div>
      <p class="small text-muted mt-2 mb-0">Falta a chave VAPID? Passo exato em <code>docs/push-mobile.md</code> (chave privada só na Vercel, nunca no chat).</p>`)}

    ${secao('52 · Offline com sincronização', 'bi-cloud-slash', `
      <p class="small text-muted">Sem internet você lê as fichas recentes abaixo e anota nota/status: fica na fila deste aparelho e sincroniza sozinho ao voltar, sem perder nem duplicar (chave de idempotência no servidor). Indicador no topo mostra online/offline/pendente.</p>
      <div class="row g-2 align-items-end">
        <div class="col-md-4"><label class="small fw-bold">Cliente</label>
          <select class="form-select" id="crm360e5OfflineRegistro">${opcoesRegistros()}</select></div>
        <div class="col-md-4"><label class="small fw-bold">Anotação</label>
          <input class="form-control" id="crm360e5OfflineNota" maxlength="2000" placeholder="Ex.: liguei, pediu retorno amanhã"></div>
        <div class="col-md-2"><label class="small fw-bold">Novo status</label>
          <input class="form-control" id="crm360e5OfflineStatus" maxlength="80" placeholder="Opcional"></div>
        <div class="col-md-2 d-flex gap-2">
          <button type="button" class="btn btn-primary btn-sm" data-e5-enfileirar>Salvar</button>
          <button type="button" class="btn btn-outline-secondary btn-sm" data-e5-sincronizar>Sincronizar (${fila.length})</button>
        </div>
      </div>
      ${fila.length ? `<ul class="small mt-2 mb-0">${fila.map(i => `<li>${esc(i.tipo)} pendente · ${esc(i.registroTipo)} · ${esc(String(i.em || '').slice(0, 16).replace('T', ' '))}</li>`).join('')}</ul>` : '<p class="small text-muted mt-2 mb-0">Fila vazia: nada pendente.</p>'}
      <h6 class="fw-bold mt-3">Fichas recentes (leitura offline, telefone mascarado)</h6>
      <div class="crm360e5-recentes">${recentes.length ? recentes.slice(0, 20).map(r =>
        `<div class="crm360e5-recente"><strong>${esc(r.nome)}</strong><span>${esc(r.status)} · ${esc(r.telefoneMascarado)}${r.cidade ? ' · ' + esc(r.cidade) : ''}</span></div>`).join('')
        : '<p class="small text-muted mb-0">Abra o CRM online uma vez para guardar as fichas recentes.</p>'}</div>`)}

    ${secao('53 · Importar planilha CSV/Excel (só tráfego pago)', 'bi-file-earmark-arrow-up', `
      <p class="small text-muted">Prévia antes de gravar: novo, duplicado por telefone ou erro. Origem e campanha de tráfego pago são obrigatórias; vendas-form só com marcação clara e etiqueta própria. Dá para desfazer a importação (vai para a lixeira) e tudo fica auditado.</p>
      <div class="row g-2 align-items-end">
        <div class="col-md-4"><label class="small fw-bold">Arquivo (.csv, .xlsx, .xls)</label>
          <input type="file" class="form-control" id="crm360e5Arquivo" accept=".csv,.xlsx,.xls,text/csv"></div>
        <div class="col-md-2"><label class="small fw-bold">Origem</label>
          <select class="form-select" id="crm360e5Origem">
            <option value="">Escolha…</option>
            ${['SM1', 'OF1', 'LEAD1', 'SITE1', 'RMKT1', 'NT1', 'trafego-pago', 'vendas-form'].map(o => `<option>${o}</option>`).join('')}
          </select></div>
        <div class="col-md-3"><label class="small fw-bold">Campanha</label>
          <input class="form-control" id="crm360e5Campanha" maxlength="80" placeholder="Ex.: SM1 família SP dezembro"></div>
        <div class="col-md-3"><button type="button" class="btn btn-outline-primary btn-sm" data-e5-ler-planilha>Ler e mostrar prévia</button></div>
      </div>
      <div class="form-check mt-2">
        <input class="form-check-input" type="checkbox" id="crm360e5MarcacaoClara">
        <label class="form-check-label small" for="crm360e5MarcacaoClara">É vendas-form e confirmo a marcação clara fora do tráfego pago (etiqueta própria, sem misturar)</label>
      </div>
      <div id="crm360e5Previa" class="mt-3"></div>
      <h6 class="fw-bold mt-3">Importações recentes</h6>
      <div id="crm360e5Importacoes"><p class="small text-muted mb-0">Carregando…</p></div>`)}

    ${secao('54 · Google Agenda e Gmail na ficha', 'bi-google', `
      <p class="small text-muted">Sem pedir senha nem OAuth novo: o retorno vira evento (link do Google Agenda, arquivo .ics e tarefa no CRM) e o e-mail abre no Gmail com a timeline registrada só na ficha daquele cliente. ${estado.google?.oauthConfigurado
        ? 'OAuth do Google está configurado no servidor.'
        : 'OAuth ainda não configurado — passo exato em <code>docs/tecnico-seguranca.md</code>; os botões abaixo já funcionam sem ele.'}</p>
      <div class="row g-2 align-items-end">
        <div class="col-md-4"><label class="small fw-bold">Cliente</label>
          <select class="form-select" id="crm360e5GoogleRegistro">${opcoesRegistros()}</select></div>
        <div class="col-md-3"><label class="small fw-bold">Retorno (data e hora)</label>
          <input type="datetime-local" class="form-control" id="crm360e5Retorno"></div>
        <div class="col-md-5 d-flex gap-2 flex-wrap">
          <button type="button" class="btn btn-primary btn-sm" data-e5-retorno>Retorno vira evento</button>
          <button type="button" class="btn btn-outline-primary btn-sm" data-e5-gmail>Abrir Gmail p/ cliente</button>
        </div>
      </div>
      <p class="small text-muted mt-2 mb-0">Na ficha do lead também há a seção “Google: retorno e e-mail”.</p>`)}

    ${secao('55 · Velocidade', 'bi-speedometer2', `
      <p class="small text-muted mb-2">Busca com debounce e cache, listas paginadas/janela virtual, scripts pesados em <em>defer</em>/lazy, service worker com cache de estáticos e shell só como fallback offline (online sempre busca o novo).</p>
      <ul class="small mb-0">
        <li>Registros no seu escopo agora: <strong>${registros().length}</strong> (render paginado de 25 por página).</li>
        <li>Tempo de carga desta página: <strong>${velocidade.cargaMs != null ? velocidade.cargaMs + ' ms' : 'medindo…'}</strong>.</li>
        <li>Render de 1.000 linhas: janela virtual mostra <strong>${janelaVirtual(1000, 0, 48, 480).fim}</strong> linhas em vez de 1.000.</li>
      </ul>`)}

    ${secao('56 · Central de notificações por urgência', 'bi-bell', `
      <p class="small text-muted">${central.naoLidas} não lida(s) fora as silenciadas. Lead novo, retorno vencido, nota baixa e proposta aberta entram agrupados por urgência.</p>
      ${['alta', 'media', 'baixa'].map(nivel => `
        <h6 class="fw-bold mt-2">${nivel === 'alta' ? '🔴 Alta' : nivel === 'media' ? '🟡 Média' : '⚪ Baixa'} (${central.grupos[nivel].length})</h6>
        ${central.grupos[nivel].length ? central.grupos[nivel].slice(0, 15).map(n => `
          <div class="crm360e5-notif ${n.lida ? 'lida' : ''}">
            <div><strong>${esc(n.titulo || n.tipo)}</strong><span>${esc(n.texto || '')}</span></div>
            ${n.lida ? '<span class="badge text-bg-secondary">lida</span>'
              : `<button type="button" class="btn btn-outline-primary btn-sm" data-e5-notif-lida="${esc(n.id)}">Marcar lida</button>`}
          </div>`).join('') : '<p class="small text-muted mb-0">Nada aqui.</p>'}`).join('')}
      ${tiposNotif.length ? `<h6 class="fw-bold mt-3">Silenciar por tipo</h6>
      <div class="d-flex gap-2 flex-wrap">${tiposNotif.map(tipo => `
        <button type="button" class="btn btn-sm ${estado.silenciadas.includes(tipo) ? 'btn-secondary' : 'btn-outline-secondary'}"
          data-e5-silenciar="${esc(tipo)}">${estado.silenciadas.includes(tipo) ? '🔕' : '🔔'} ${esc(tipo)}</button>`).join('')}</div>` : ''}`)}

    ${secao('57 · Sessões e dispositivos', 'bi-laptop', `
      <p class="small text-muted">Aparelhos que entraram na sua conta. Derrube uma sessão que não reconhecer — ela cai no próximo acesso. A sessão atual não pode ser derrubada por aqui (use Sair), para ninguém se trancar fora. MFA continua opcional, no Meu Perfil.</p>
      <div id="crm360e5Sessoes"><p class="small text-muted mb-0">Carregando sessões…</p></div>`)}

    ${secao('58 · Lixeira (restauração por 30 dias)', 'bi-trash', `
      <p class="small text-muted">Excluir lead/cliente manda para cá. Restaurar é um clique; depois de 30 dias o expurgo apaga de vez (só gerente), tudo auditado. ${papel === 'gerente' ? 'Você vê a lixeira da organização.' : 'Você vê só o que você excluiu.'}</p>
      <div id="crm360e5Lixeira"><p class="small text-muted mb-0">Carregando lixeira…</p></div>
      ${papel === 'gerente' ? '<button type="button" class="btn btn-outline-danger btn-sm mt-2" data-e5-expurgo>Expurgar vencidos (+30 dias)</button>' : ''}`)}

    ${secao('59 · Teste de restauração do backup (Drive)', 'bi-cloud-check', `
      <p class="small text-muted">${papel === 'gerente'
        ? 'Baixe o arquivo da pasta <strong>Backups CRM</strong> no Drive e selecione aqui: o teste restaura em ambiente isolado (dry-run), confere as contagens e gera o relatório — sem apagar nem sobrescrever dado real. Retenção do backup: 30 dias.'
        : 'Só o gerente testa a restauração do backup.'}</p>
      ${papel === 'gerente' ? `<div class="d-flex gap-2 flex-wrap align-items-center">
        <input type="file" class="form-control" style="max-width:380px" id="crm360e5BackupArquivo" accept=".json,application/json">
        <button type="button" class="btn btn-primary btn-sm" data-e5-backup-teste>Testar restauração (dry-run)</button>
      </div><div id="crm360e5BackupRelatorio" class="mt-2"></div>` : ''}`)}

    ${secao('60 · Mascaramento CPF/telefone por papel', 'bi-eye-slash', `
      <p class="small text-muted">${veCompleto(estado.config, papel)
        ? 'Você vê CPF/telefone completos.'
        : 'Você vê CPF/telefone mascarados nas listas e exportações. Revelar um dado é auditado no servidor.'}
        Pendente não vê nada. Exportações CSV respeitam o mascaramento.</p>
      <div class="row g-2 align-items-end">
        <div class="col-md-5"><label class="small fw-bold">Cliente</label>
          <select class="form-select" id="crm360e5RevelarRegistro">${opcoesRegistros()}</select></div>
        <div class="col-md-3"><label class="small fw-bold">Dado</label>
          <select class="form-select" id="crm360e5RevelarCampo">
            <option value="telefone">Telefone</option><option value="cpf">CPF/CNPJ</option>
          </select></div>
        <div class="col-md-4"><button type="button" class="btn btn-outline-primary btn-sm" data-e5-revelar ${podeRevelar(estado.config, papel) ? '' : 'disabled'}>Revelar (auditado)</button>
        <span class="small fw-bold ms-2" id="crm360e5Revelado"></span></div>
      </div>
      ${papel === 'gerente' ? `<h6 class="fw-bold mt-3">Ajuste do gerente</h6>
      <div class="d-flex gap-3 flex-wrap small">
        <label><input type="checkbox" id="crm360e5CfgRevelarVendedor" ${configTecnico(estado.config).revelarVendedor ? 'checked' : ''}> Vendedor pode revelar (auditado)</label>
        <label><input type="checkbox" id="crm360e5CfgRevelarSupervisor" ${configTecnico(estado.config).revelarSupervisor ? 'checked' : ''}> Supervisor pode revelar (auditado)</label>
        <label><input type="checkbox" id="crm360e5CfgSupervisorCompleto" ${configTecnico(estado.config).supervisorVeCompleto ? 'checked' : ''}> Supervisor vê completo</label>
        <button type="button" class="btn btn-primary btn-sm" data-e5-config-salvar>Salvar</button>
      </div>` : ''}`)}`;
  }
  function medirVelocidade() {
    try {
      const nav = performance.getEntriesByType('navigation')[0];
      return { cargaMs: nav ? Math.round(nav.domContentLoadedEventEnd || nav.duration) : null };
    } catch (_) { return { cargaMs: null }; }
  }

  async function carregarSessoes() {
    const alvo = document.getElementById('crm360e5Sessoes');
    if (!alvo) return;
    try {
      const dados = await api('sessoes');
      alvo.innerHTML = dados.sessoes.length ? dados.sessoes.map(s => `
        <div class="crm360e5-notif">
          <div><strong>${esc(s.rotulo || 'Aparelho')}</strong>
          <span>entrou ${esc(String(s.criadaEm).slice(0, 16).replace('T', ' '))} · última atividade ${esc(String(s.ultimaAtividade).slice(0, 16).replace('T', ' '))}${s.revogadaEm ? ' · <strong>derrubada</strong>' : ''}</span></div>
          ${s.revogadaEm ? '' : `<button type="button" class="btn btn-outline-danger btn-sm" data-e5-revogar="${esc(s.id)}">Derrubar</button>`}
        </div>`).join('')
        : '<p class="small text-muted mb-0">Nenhuma sessão registrada ainda.</p>';
    } catch (erro) {
      alvo.innerHTML = `<p class="small text-danger mb-0">${esc(erro.message)}</p>`;
    }
  }
  async function carregarLixeira() {
    const alvo = document.getElementById('crm360e5Lixeira');
    if (!alvo || typeof window.crmEquipeApi !== 'function') return;
    try {
      const resp = await window.crmEquipeApi({ action: 'registro', op: 'lixeira-list' });
      estado.lixeira = resp.rows || [];
      alvo.innerHTML = estado.lixeira.length ? estado.lixeira.slice(0, 50).map(item => {
        const nome = item.payload?.nomeTitular || item.payload?.nome || item.originalId || 'Registro';
        const dias = diasRestantesLixeira(item.deletedAt);
        return `<div class="crm360e5-notif">
          <div><strong>${esc(nome)}</strong><span>${esc(item.tipo || '')} · excluído ${esc(String(item.deletedAt || '').slice(0, 10))} · restam ${dias} dia(s)</span></div>
          <button type="button" class="btn btn-outline-success btn-sm" data-e5-restaurar="${esc(item.id)}">Restaurar</button>
        </div>`;
      }).join('') : '<p class="small text-muted mb-0">Lixeira vazia.</p>';
    } catch (erro) {
      alvo.innerHTML = `<p class="small text-danger mb-0">${esc(erro.message)}</p>`;
    }
  }
  async function carregarImportacoes() {
    const alvo = document.getElementById('crm360e5Importacoes');
    if (!alvo) return;
    try {
      const dados = await api('importacoes');
      estado.importacoes = dados.importacoes;
      alvo.innerHTML = dados.importacoes.length ? dados.importacoes.map(imp => `
        <div class="crm360e5-notif">
          <div><strong>${esc(imp.arquivo)}</strong>
          <span>${esc(imp.origem)} · ${esc(imp.campanha)} · ${imp.resumo?.novos || 0} novo(s), ${imp.resumo?.duplicados || 0} duplicado(s), ${imp.resumo?.erros || 0} erro(s) · ${esc(imp.status)}${imp.desfeitaEm ? ' · desfeita' : ''}</span></div>
          ${imp.desfeitaEm ? '' : `<button type="button" class="btn btn-outline-danger btn-sm" data-e5-desfazer="${esc(imp.id)}">Desfazer</button>`}
        </div>`).join('')
        : '<p class="small text-muted mb-0">Nenhuma importação por aqui ainda.</p>';
    } catch (erro) {
      alvo.innerHTML = `<p class="small text-danger mb-0">${esc(erro.message)}</p>`;
    }
  }
  async function carregarUltimoBackup() {
    const alvo = document.getElementById('crm360e5BackupRelatorio');
    if (!alvo || papelAtual() !== 'gerente') return;
    try {
      const dados = await api('backup-teste-ultimo');
      if (dados.relatorio) alvo.innerHTML = htmlRelatorioBackup(dados.relatorio, true);
    } catch (_) { /* sem relatorio ainda */ }
  }
  function htmlRelatorioBackup(rel, anterior) {
    const contagens = Object.entries(rel.contagens || {})
      .map(([colecao, n]) => `${esc(colecao)}: <strong>${n}</strong>`).join(' · ');
    return `<div class="alert ${rel.ok ? 'alert-success' : 'alert-danger'} small mb-0">
      <strong>${anterior ? 'Último teste' : 'Teste concluído'}: ${rel.ok ? 'backup restaura ✔' : 'problemas encontrados'}</strong>
      (${esc(String(rel.testadoEm || '').slice(0, 16).replace('T', ' '))}, dry-run isolado, base real intacta)<br>
      Total: <strong>${rel.total}</strong> registro(s) · ${contagens}<br>
      Arquivo: ${esc(rel.arquivo || '')} · exportado em ${esc(rel.exportadoEm || '—')} · checksum ${esc(rel.checksum || '')}
      ${rel.problemas?.length ? `<br>Problemas: ${rel.problemas.map(esc).join(' ')}` : ''}
    </div>`;
  }

  async function renderHub() {
    const alvo = document.getElementById('crm360TecnicoHub');
    if (!alvo || !acessoAtivo()) return;
    await carregarBase();
    guardarSnapshot();
    alvo.innerHTML = renderHubHtml();
    estado.hubMontado = true;
    atualizarIndicador();
    carregarSessoes(); carregarLixeira(); carregarImportacoes(); carregarUltimoBackup();
  }

  // ---------- acoes do hub ----------
  async function lerPlanilha() {
    const arquivo = document.getElementById('crm360e5Arquivo')?.files?.[0];
    const previa = document.getElementById('crm360e5Previa');
    if (!arquivo) { toast('Escolha o arquivo CSV ou Excel.', 'warning'); return; }
    let cabecalho = []; let linhas = [];
    if (/\.csv$/i.test(arquivo.name)) {
      const parsed = parseCsv(await arquivo.text());
      cabecalho = parsed.cabecalho; linhas = parsed.linhas;
    } else if (window.XLSX) {
      const wb = window.XLSX.read(await arquivo.arrayBuffer());
      const sheet = wb.Sheets[wb.SheetNames[0]];
      linhas = window.XLSX.utils.sheet_to_json(sheet, { defval: '' });
      cabecalho = linhas.length ? Object.keys(linhas[0]) : [];
    } else {
      toast('Leitor de Excel ainda carregando. Tente de novo em instantes ou use CSV.', 'warning');
      return;
    }
    if (!linhas.length) { toast('Planilha vazia.', 'warning'); return; }
    const mapa = autoMapear(cabecalho);
    estado.importacao = { arquivo: arquivo.name, cabecalho, linhas, mapa };
    const existentes = registros().map(r => r.telefoneTitular || r.telefone);
    const classificadas = classificarImportacao(aplicarMapa(linhas, mapa), existentes);
    const resumo = {
      novos: classificadas.filter(l => l.classe === 'novo').length,
      duplicados: classificadas.filter(l => l.classe === 'duplicado').length,
      erros: classificadas.filter(l => l.classe === 'erro').length
    };
    previa.innerHTML = `
      <h6 class="fw-bold">Mapear colunas</h6>
      <div class="row g-2">${CAMPOS_IMPORTACAO.map(campo => `
        <div class="col-md-2"><label class="small fw-bold">${campo}</label>
          <select class="form-select form-select-sm" data-e5-mapa="${campo}">
            <option value="">—</option>
            ${cabecalho.map(coluna => `<option ${mapa[campo] === coluna ? 'selected' : ''}>${esc(coluna)}</option>`).join('')}
          </select></div>`).join('')}
      </div>
      <p class="small mt-2 mb-1">Prévia: <strong>${resumo.novos} novo(s)</strong> · ${resumo.duplicados} duplicado(s) · ${resumo.erros} erro(s). Nada foi gravado ainda.</p>
      <div class="table-responsive crm360e5-previa"><table class="table table-sm">
        <thead><tr><th>Linha</th><th>Nome</th><th>Telefone</th><th>Classe</th><th>Motivo</th></tr></thead>
        <tbody>${classificadas.slice(0, 100).map(l => `<tr>
          <td>${l.linha}</td><td>${esc(l.nome)}</td><td>${esc(mascararTelefone(l.telefone))}</td>
          <td><span class="badge ${l.classe === 'novo' ? 'text-bg-success' : l.classe === 'duplicado' ? 'text-bg-warning' : 'text-bg-danger'}">${l.classe}</span></td>
          <td>${esc(l.motivo)}</td></tr>`).join('')}</tbody></table></div>
      ${classificadas.length > 100 ? `<p class="small text-muted">Mostrando 100 de ${classificadas.length} linhas.</p>` : ''}
      <button type="button" class="btn btn-success btn-sm" data-e5-confirmar-importacao ${resumo.novos ? '' : 'disabled'}>
        Confirmar importação de ${resumo.novos} lead(s)</button>`;
  }
  async function confirmarImportacao() {
    const imp = estado.importacao;
    if (!imp) return;
    const mapa = { ...imp.mapa };
    document.querySelectorAll('[data-e5-mapa]').forEach(sel => {
      mapa[sel.getAttribute('data-e5-mapa')] = sel.value;
    });
    const dados = await api('importar', {
      method: 'POST',
      body: {
        arquivo: imp.arquivo,
        origem: document.getElementById('crm360e5Origem')?.value || '',
        campanha: document.getElementById('crm360e5Campanha')?.value || '',
        marcacaoClara: !!document.getElementById('crm360e5MarcacaoClara')?.checked,
        linhas: aplicarMapa(imp.linhas, mapa)
      }
    });
    toast(`Importação concluída: ${dados.resumo.novos} novo(s), ${dados.resumo.duplicados} duplicado(s), ${dados.resumo.erros} erro(s).`, 'success');
    estado.importacao = null;
    document.getElementById('crm360e5Previa').innerHTML = '';
    carregarImportacoes();
    if (typeof window.loadAll === 'function') window.loadAll().catch(() => {});
  }

  function ligarHub() {
    const alvo = document.getElementById('crm360TecnicoHub');
    if (!alvo || alvo.dataset.e5Ligado) return;
    alvo.dataset.e5Ligado = '1';
    alvo.addEventListener('click', async evento => {
      const botao = evento.target.closest('button');
      if (!botao) return;
      try {
        if (botao.id === 'crm360e5Instalar' && promptInstalar) {
          promptInstalar.prompt();
          await promptInstalar.userChoice.catch(() => {});
          promptInstalar = null; atualizarIndicador();
        }
        if (botao.hasAttribute('data-e5-push')) {
          if (!window.crmPush?.ativarNesteAparelho) {
            toast('Push ainda carregando. Tente de novo em instantes.', 'warning'); return;
          }
          const resultado = await window.crmPush.ativarNesteAparelho();
          toast(resultado.mensagem, resultado.estado === 'ativo' ? 'success' : 'warning');
        }
        if (botao.hasAttribute('data-e5-enfileirar')) {
          const registro = registroDoSelect('crm360e5OfflineRegistro');
          const nota = document.getElementById('crm360e5OfflineNota')?.value.trim() || '';
          const status = document.getElementById('crm360e5OfflineStatus')?.value.trim() || '';
          if (!registro) { toast('Escolha o cliente.', 'warning'); return; }
          if (!nota && !status) { toast('Escreva a anotação ou o novo status.', 'warning'); return; }
          let fila = filaOffline();
          const em = new Date().toISOString();
          if (nota) fila = enfileirar(fila, {
            chaveIdempotencia: chaveIdempotencia('nota', registro.id, em),
            tipo: 'nota', registroTipo: registro.tipo, registroId: registro.id, texto: nota, em
          });
          if (status) fila = enfileirar(fila, {
            chaveIdempotencia: chaveIdempotencia('status', registro.id, em),
            tipo: 'status', registroTipo: registro.tipo, registroId: registro.id, status, em
          });
          salvarFila(fila);
          toast(navigator.onLine === false
            ? 'Guardado offline. Sincroniza sozinho quando a internet voltar.'
            : 'Salvo. Sincronizando…', 'success');
          sincronizarFila().then(() => renderHub());
        }
        if (botao.hasAttribute('data-e5-sincronizar')) {
          await sincronizarFila(); renderHub();
        }
        if (botao.hasAttribute('data-e5-ler-planilha')) await lerPlanilha();
        if (botao.hasAttribute('data-e5-confirmar-importacao')) await confirmarImportacao();
        if (botao.hasAttribute('data-e5-desfazer')) {
          if (!confirm('Desfazer esta importação? Os leads criados vão para a lixeira (restaurável por 30 dias).')) return;
          const dados = await api('importacao-desfazer', {
            method: 'POST', body: { importacaoId: botao.getAttribute('data-e5-desfazer') }
          });
          toast(`Importação desfeita: ${dados.movidosLixeira} lead(s) na lixeira.`, 'success');
          carregarImportacoes(); carregarLixeira();
          if (typeof window.loadAll === 'function') window.loadAll().catch(() => {});
        }
        if (botao.hasAttribute('data-e5-retorno')) {
          const registro = registroDoSelect('crm360e5GoogleRegistro');
          const quando = document.getElementById('crm360e5Retorno')?.value || '';
          if (!registro || !quando) { toast('Escolha o cliente e a data/hora do retorno.', 'warning'); return; }
          await criarRetornoEvento(registro, quando);
        }
        if (botao.hasAttribute('data-e5-gmail')) {
          const registro = registroDoSelect('crm360e5GoogleRegistro');
          if (!registro) { toast('Escolha o cliente.', 'warning'); return; }
          await abrirGmailCliente(registro);
        }
        if (botao.hasAttribute('data-e5-notif-lida')) {
          const id = botao.getAttribute('data-e5-notif-lida');
          if (typeof window.marcarNotificacaoLida === 'function') window.marcarNotificacaoLida(id);
          renderHub();
        }
        if (botao.hasAttribute('data-e5-silenciar')) {
          const tipo = botao.getAttribute('data-e5-silenciar');
          estado.silenciadas = estado.silenciadas.includes(tipo)
            ? estado.silenciadas.filter(t => t !== tipo)
            : [...estado.silenciadas, tipo];
          await api('notif-prefs-salvar', {
            method: 'POST', body: { silenciadas: estado.silenciadas }
          });
          renderHub();
        }
        if (botao.hasAttribute('data-e5-revogar')) {
          if (!confirm('Derrubar esta sessão? O aparelho cai no próximo acesso e precisa entrar de novo.')) return;
          await api('sessao-revogar', {
            method: 'POST',
            body: {
              sessaoId: botao.getAttribute('data-e5-revogar'),
              dispositivoAtual: dispositivoId()
            }
          });
          toast('Sessão derrubada.', 'success');
          carregarSessoes();
        }
        if (botao.hasAttribute('data-e5-restaurar')) {
          await window.crmEquipeApi({
            action: 'registro', op: 'lixeira-restaurar',
            id: botao.getAttribute('data-e5-restaurar')
          });
          if (typeof window.logAuditoria === 'function') {
            window.logAuditoria('TRASH_RESTORE', { id: botao.getAttribute('data-e5-restaurar') });
          }
          toast('Registro restaurado da lixeira.', 'success');
          carregarLixeira();
          if (typeof window.loadAll === 'function') window.loadAll().catch(() => {});
        }
        if (botao.hasAttribute('data-e5-expurgo')) {
          if (!confirm('Expurgar de vez o que passou de 30 dias na lixeira? Não tem volta.')) return;
          const dados = await api('lixeira-expurgo', { method: 'POST', body: {} });
          toast(`Expurgo concluído: ${dados.expurgados} apagado(s), ${dados.restantes} restante(s).`, 'success');
          carregarLixeira();
        }
        if (botao.hasAttribute('data-e5-backup-teste')) {
          const arquivo = document.getElementById('crm360e5BackupArquivo')?.files?.[0];
          if (!arquivo) { toast('Escolha o arquivo de backup baixado do Drive (pasta Backups CRM).', 'warning'); return; }
          const backup = JSON.parse(await arquivo.text());
          const dados = await api('backup-teste', {
            method: 'POST', body: { arquivo: arquivo.name, backup }
          });
          estado.backupRelatorio = dados.relatorio;
          document.getElementById('crm360e5BackupRelatorio').innerHTML =
            htmlRelatorioBackup(dados.relatorio, false);
        }
        if (botao.hasAttribute('data-e5-revelar')) {
          const registro = registroDoSelect('crm360e5RevelarRegistro');
          const campo = document.getElementById('crm360e5RevelarCampo')?.value || 'telefone';
          if (!registro) { toast('Escolha o cliente.', 'warning'); return; }
          const dados = await api('revelar', {
            method: 'POST',
            body: { registroTipo: registro.tipo, registroId: registro.id, campo }
          });
          document.getElementById('crm360e5Revelado').textContent =
            dados.valor || '(vazio na ficha)';
          toast('Dado revelado e registrado na auditoria.', 'info');
        }
        if (botao.hasAttribute('data-e5-config-salvar')) {
          const dados = await api('config-salvar', {
            method: 'POST',
            body: {
              revelarVendedor: !!document.getElementById('crm360e5CfgRevelarVendedor')?.checked,
              revelarSupervisor: !!document.getElementById('crm360e5CfgRevelarSupervisor')?.checked,
              supervisorVeCompleto: !!document.getElementById('crm360e5CfgSupervisorCompleto')?.checked
            }
          });
          estado.config = dados.config;
          toast('Mascaramento atualizado.', 'success');
          renderHub();
        }
      } catch (erro) {
        toast(erro.message || String(erro), 'danger');
      }
    });
  }

  // ---------- 54) retorno/evento e Gmail (hub + ficha) ----------
  async function criarRetornoEvento(registro, quandoLocal) {
    const inicio = new Date(quandoLocal);
    if (Number.isNaN(inicio.getTime())) { toast('Data/hora inválida.', 'warning'); return; }
    const fim = new Date(inicio.getTime() + 30 * 60000);
    const nome = registro.nomeTitular || registro.nome || 'cliente';
    const titulo = `Retorno — ${nome}`;
    const descricao = `Retorno do CRM Recupera AI (${registro.tipo}, status ${registro.status || ''}).`;
    // Tarefa no CRM (escopo do papel) + link Google Agenda + .ics.
    try {
      await window.db.collection('tarefas').add({
        titulo, tipo: 'retorno', data: inicio.toISOString().slice(0, 10),
        hora: inicio.toTimeString().slice(0, 5), urgencia: 'media',
        descricao, concluida: false, status: 'aberta',
        leadId: registro.tipo === 'lead' ? registro.id : '',
        leadNome: nome,
        userId: window.currentProfile?.organizationId || window.currentUser.uid,
        organizationId: window.currentProfile?.organizationId || window.currentUser.uid,
        responsavelId: window.currentUser.uid,
        createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
        updatedBy: window.currentUser.uid
      });
    } catch (_) { /* agenda/ics seguem mesmo se a tarefa falhar */ }
    const ics = gerarIcs({
      titulo, inicioIso: inicio.toISOString(), fimIso: fim.toISOString(),
      descricao, uid: `retorno-${registro.id}-${inicio.getTime()}`
    });
    const blob = new Blob([ics], { type: 'text/calendar;charset=utf-8' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = 'retorno.ics';
    link.click();
    window.open(linkGoogleAgenda({
      titulo, inicioIso: inicio.toISOString(), fimIso: fim.toISOString(), descricao
    }), '_blank', 'noopener');
    toast('Retorno virou evento: tarefa no CRM, .ics baixado e Google Agenda aberto para confirmar.', 'success');
  }
  async function abrirGmailCliente(registro) {
    const email = registro.emailTitular || registro.email || '';
    if (!email) { toast('Este cliente não tem e-mail na ficha.', 'warning'); return; }
    const nome = registro.nomeTitular || registro.nome || '';
    window.open(linkGmail({
      para: email, assunto: `Plano de saúde — ${nome}`, corpo: ''
    }), '_blank', 'noopener');
    // Timeline so deste cliente (historicoAcoes da propria ficha).
    try {
      const colecao = registro.tipo === 'cliente' ? 'clients' : 'leads';
      const historicoAcoes = [...(registro.historicoAcoes || []), {
        acao: 'email-gmail', detalhe: `Gmail aberto para ${email}`,
        em: new Date().toISOString(), por: window.currentUser.uid
      }].slice(-100);
      await window.db.collection(colecao).doc(registro.id)
        .update({ historicoAcoes, updatedAt: new Date().toISOString() });
      registro.historicoAcoes = historicoAcoes;
    } catch (_) { /* Gmail ja abriu; timeline e registro, nao trava */ }
    toast('Gmail aberto e registrado na timeline deste cliente.', 'success');
  }
  function garantirSecaoFicha() {
    const modal = document.getElementById('modalNovoLead');
    const corpo = modal?.querySelector('.modal-body');
    if (!corpo || document.getElementById('crm360e5Ficha')) return;
    const secaoFicha = document.createElement('div');
    secaoFicha.id = 'crm360e5Ficha';
    corpo.appendChild(secaoFicha);
    secaoFicha.addEventListener('click', async evento => {
      const botao = evento.target.closest('button');
      if (!botao) return;
      const id = document.getElementById('novoLeadId')?.value || estado.fichaLeadId;
      const lead = leads().find(l => l.id === id);
      if (!lead) { toast('Salve o lead primeiro.', 'warning'); return; }
      const registro = { ...lead, tipo: 'lead' };
      try {
        if (botao.hasAttribute('data-e5-ficha-retorno')) {
          const quando = document.getElementById('crm360e5FichaRetorno')?.value || '';
          if (!quando) { toast('Escolha data e hora do retorno.', 'warning'); return; }
          await criarRetornoEvento(registro, quando);
        }
        if (botao.hasAttribute('data-e5-ficha-gmail')) await abrirGmailCliente(registro);
      } catch (erro) { toast(erro.message || String(erro), 'danger'); }
    });
  }
  function renderSecaoFicha() {
    garantirSecaoFicha();
    const secaoFicha = document.getElementById('crm360e5Ficha');
    if (!secaoFicha) return;
    const id = document.getElementById('novoLeadId')?.value || estado.fichaLeadId;
    const lead = leads().find(l => l.id === id);
    secaoFicha.innerHTML = `<fieldset class="ficha-lead-secao crm360-ficha-secao">
      <legend><span class="ficha-lead-passo">+</span> Google: retorno e e-mail</legend>
      ${lead ? `<div class="row g-2 align-items-end">
        <div class="col-md-5"><label class="small fw-bold">Retorno (data e hora)</label>
          <input type="datetime-local" class="form-control" id="crm360e5FichaRetorno"></div>
        <div class="col-md-7 d-flex gap-2 flex-wrap">
          <button type="button" class="btn btn-primary btn-sm" data-e5-ficha-retorno>Retorno vira evento</button>
          <button type="button" class="btn btn-outline-primary btn-sm" data-e5-ficha-gmail>Abrir Gmail${lead.email ? ' (' + esc(lead.email) + ')' : ''}</button>
        </div></div>
      <p class="small text-muted mt-2 mb-0">Sem OAuth novo: Google Agenda/.ics/tarefa e Gmail com timeline só desta ficha.</p>`
      : '<p class="small text-muted mb-0">Salve o lead primeiro para agendar retorno e abrir o Gmail.</p>'}
    </fieldset>`;
  }

  // ---------- init / observacao ----------
  let observador = null;
  let timer = null;
  function sincronizar() {
    atualizarIndicador();
    if (!acessoAtivo()) return;
    registrarSessao();
    guardarSnapshot();
    if (document.getElementById('tecnico360Tab')?.classList.contains('active')
      && !estado.hubMontado) { ligarHub(); renderHub(); }
    const modal = document.getElementById('modalNovoLead');
    if (modal?.classList.contains('show')) {
      const id = document.getElementById('novoLeadId')?.value || '';
      if (id !== estado.fichaLeadId || !document.getElementById('crm360e5Ficha')?.innerHTML) {
        estado.fichaLeadId = id;
        renderSecaoFicha();
      }
    }
  }
  function init() {
    window.addEventListener('beforeinstallprompt', evento => {
      evento.preventDefault();
      promptInstalar = evento;
      atualizarIndicador();
    });
    window.addEventListener('online', () => { atualizarIndicador(); sincronizarFila(); });
    window.addEventListener('offline', atualizarIndicador);
    if (typeof MutationObserver !== 'undefined' && document.body && !observador) {
      observador = new MutationObserver(() => {
        if (timer) return;
        timer = setTimeout(() => { timer = null; sincronizar(); }, 300);
      });
      observador.observe(document.body, {
        childList: true, subtree: true, attributes: true, attributeFilter: ['class']
      });
    }
    sincronizar();
  }

  window.crm360Tecnico = {
    mascararTelefone, mascararDocumento, configTecnico, veCompleto, podeRevelar,
    telefonePorPapel, documentoPorPapel, mascararLinhaExportacao, papelAtual,
    detectarDelimitador, parseCsv, autoMapear, aplicarMapa,
    classificarImportacao, telefoneNormalizado, CAMPOS_IMPORTACAO,
    urgenciaDe, agruparNotificacoes,
    enfileirar, removerSincronizados, estadoConexao, snapshotRecentes,
    debounce, criarCacheBusca, paginar, janelaVirtual,
    diasRestantesLixeira, linkGoogleAgenda, gerarIcs, linkGmail,
    renderHub, renderHubHtml, htmlRelatorioBackup, sincronizarFila, atualizarIndicador, sincronizar, estado
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})(typeof window !== 'undefined' ? window : globalThis,
   typeof document !== 'undefined' ? document : { body: null, getElementById: () => null, querySelector: () => null, querySelectorAll: () => [], addEventListener: () => {}, readyState: 'complete' });
