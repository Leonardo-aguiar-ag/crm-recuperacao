// Helper E2E: instala mocks (Firebase fake + /api/equipe escopado por papel
// + /api/propostas por token) e bloqueia TODA rede externa. O escopo espelha
// lib/equipe.js (podeLerRegistro / validateAssign / canManage) — se a regra
// real mudar, este mock deve acompanhar (ver e2e/README.md).
'use strict';
const fs = require('fs');
const path = require('path');
const { expect } = require('@playwright/test');
const { ORG, SENHA, criarEstado } = require('../fixtures/seed');

const FAKE_COMPAT = fs.readFileSync(path.join(__dirname, '../fixtures/firebase-fake.js'), 'utf8');
const FAKE_MODULAR = fs.readFileSync(path.join(__dirname, '../fixtures/firebase-modular.js'), 'utf8');

const CSS_EXTERNO_STUB = `
.tab-pane{display:none}.tab-pane.active{display:block}
.modal{display:none}.modal.show{display:block;position:fixed;inset:0;background:rgba(0,0,0,.4);overflow:auto}
.d-none{display:none!important}.fade{opacity:1}
.dropdown-menu{display:none}.dropdown-menu.show{display:block}
.row{display:flex;flex-wrap:wrap;margin:0 -6px}.row>*{padding:0 6px;box-sizing:border-box}
.col-6{width:50%}.col-md-2{width:16.66%}.col-md-3{width:25%}.col-md-4{width:33.33%}.col-md-6{width:50%}.col-md-8{width:66.66%}.col-12{width:100%}
@media(max-width:768px){.col-md-2,.col-md-3,.col-md-4,.col-md-6,.col-md-8{width:100%}}
h5{font-size:1.25rem}h6{font-size:1rem}.fw-bold{font-weight:700}.text-muted{color:#64748b}
.d-flex{display:flex}.justify-content-between{justify-content:space-between}.align-items-center{align-items:center}
.flex-wrap{flex-wrap:wrap}.gap-2{gap:.5rem}.mt-2{margin-top:.5rem}.mt-3{margin-top:1rem}.mb-0{margin-bottom:0}.mb-1{margin-bottom:.25rem}.mb-2{margin-bottom:.5rem}.mb-3{margin-bottom:1rem}.mb-4{margin-bottom:1.5rem}
.btn{display:inline-flex;align-items:center;justify-content:center;gap:.35rem;padding:.45rem .9rem;border-radius:10px;border:1px solid transparent;cursor:pointer;font-weight:600}
.btn-primary{background:#0057b8;color:#fff}.btn-success{background:#067a5f;color:#fff}.btn-danger{background:#b42318;color:#fff}
.btn-outline-primary{background:#fff;color:#0057b8;border-color:#0057b8}.btn-outline-secondary{background:#fff;color:#33475e;border-color:#b8c7d6}
.btn-outline-success{background:#fff;color:#067a5f;border-color:#067a5f}.btn-sm{padding:.3rem .6rem;font-size:.85rem}
.form-control,.form-select{display:block;width:100%;padding:.45rem .7rem;border:1px solid #b8c7d6;border-radius:10px;box-sizing:border-box;background:#fff}
.card{background:#fff;border:1px solid #d7e0ea;border-radius:14px;padding:1rem}
.table{width:100%;border-collapse:collapse}.badge{display:inline-block;border-radius:999px;background:#e3eefb;padding:.15rem .5rem}
.bg-light{background:#eef2f6}.text-dark{color:#22384d}.border{border:1px solid #d7e0ea}
`;
const JS_EXTERNO_STUB = `
window.Chart = window.Chart || class { constructor(){} destroy(){} static getChart(){return null;} };
window.Chart.defaults = window.Chart.defaults || {};
window.L = window.L || { map: () => ({ setView(){return this;}, remove(){} }), tileLayer: () => ({ addTo(){} }), marker: () => ({ addTo(){return this;}, bindPopup(){return this;}, openPopup(){return this;} }), circleMarker: () => ({ addTo(){return this;}, bindPopup(){return this;} }) };
window.XLSX = window.XLSX || { utils: {}, read: () => ({ SheetNames: [], Sheets: {} }) };
window.JSZip = window.JSZip || class { file(){} generateAsync(){return Promise.resolve(new Blob());} };
if (!window.$) { const chain = new Proxy(function(){}, { get: () => chain, apply: () => chain }); window.$ = window.jQuery = chain; }
window.bootstrap = window.bootstrap || (() => {
  const instancias = new WeakMap();
  class Componente {
    constructor(el) { this._el = typeof el === 'string' ? document.querySelector(el) : el; if (this._el) instancias.set(this._el, this); }
    show() { if (this._el) { this._el.classList.add('show'); this._el.style.display = 'block'; this._el.removeAttribute('aria-hidden'); } }
    hide() { if (this._el) { this._el.classList.remove('show'); this._el.style.display = 'none'; } }
    toggle() { if (this._el && this._el.classList.contains('show')) this.hide(); else this.show(); }
    dispose() {}
    static getInstance(el) { return instancias.get(typeof el === 'string' ? document.querySelector(el) : el) || null; }
    static getOrCreateInstance(el) { return Componente.getInstance(el) || new Componente(el); }
  }
  return { Modal: Componente, Toast: Componente, Tooltip: Componente, Popover: Componente, Tab: Componente, Dropdown: Componente, Collapse: Componente, Offcanvas: Componente };
})();
`;

// ---------- regras de escopo (espelho de lib/equipe.js) ----------
const perfilDe = (state, uid) => state.collections.usuarios[uid] || null;
const ehDono = (state, uid) => uid === state.org;
const ativo = (p) => !!p && String(p.status || 'ativo').toLowerCase() === 'ativo';
const podeGerenciar = (state, uid) => ehDono(state, uid)
  || (ativo(perfilDe(state, uid)) && perfilDe(state, uid).organizationId === state.org
    && ['gerente', 'admin'].includes(String(perfilDe(state, uid).role || '').toLowerCase()));

function podeLerRegistro(state, uid, data) {
  if (!uid || !data) return false;
  const pessoal = data.userId === uid && (!data.organizationId || data.organizationId === state.org);
  if (ehDono(state, uid)) {
    return pessoal || data.organizationId === state.org || data.userId === state.org;
  }
  const p = perfilDe(state, uid);
  if (!p || p.organizationId !== state.org || !ativo(p)) return false;
  if (pessoal) return true;
  const daOrg = data.organizationId ? data.organizationId === state.org : data.userId === state.org;
  if (!daOrg) return false;
  const role = String(p.role || '').toLowerCase();
  if (role === 'gerente' || role === 'admin') return true;
  if (data.responsavelId === uid || data.vendedorId === uid) return true;
  if (role === 'supervisor' && data.supervisorId === uid) return true;
  return false;
}

function perfilPublico(state, uid) {
  const p = perfilDe(state, uid) || {};
  const dono = ehDono(state, uid);
  return {
    uid, nome: p.nome || '', email: p.email || '',
    role: dono ? 'gerente' : (p.role || 'vendedor'),
    status: dono ? 'ativo' : (p.status || 'pendente'),
    organizationId: dono ? state.org : (p.organizationId || ''),
    supervisorId: dono ? '' : (p.supervisorId || ''),
    isOwner: dono,
  };
}
function acessoDe(state, uid) {
  if (ehDono(state, uid)) return 'ativo';
  const p = perfilDe(state, uid);
  if (!p) return 'sem_acesso';
  const s = String(p.status || 'pendente').toLowerCase();
  return ['ativo', 'pendente', 'bloqueado', 'recusado'].includes(s) ? s : 'pendente';
}
const lista = (obj) => Object.entries(obj || {}).map(([id, d]) => ({ id, ...JSON.parse(JSON.stringify(d)) }));

async function sincronizarBrowser(page, colecao, id, data) {
  try {
    await page.evaluate(([col, docId, doc]) => {
      const bruto = localStorage.getItem('e2eFakeDb');
      if (!bruto) return;
      const db = JSON.parse(bruto);
      if (!db.collections[col]) db.collections[col] = {};
      if (doc === null) delete db.collections[col][docId];
      else db.collections[col][docId] = doc;
      localStorage.setItem('e2eFakeDb', JSON.stringify(db));
    }, [colecao, id, data]);
  } catch (e) { /* página trocando: próximo login relê do mock da API */ }
}

async function tratarEquipe(page, state, uid, payload) {
  const action = payload.action;
  state.chamadasApi.push({ action, uid });
  const perfil = perfilDe(state, uid);
  const acesso = acessoDe(state, uid);

  if (action === 'cadastro-email') {
    const email = String(payload.email || '').trim().toLowerCase();
    if (!state.authUsers.some((u) => u.email === email)) {
      const novoUid = 'teste-cadastro-' + Math.random().toString(36).slice(2, 8);
      state.authUsers.push({ uid: novoUid, email, password: payload.senha, displayName: payload.nome || '', mfa: false });
      state.collections.usuarios[novoUid] = {
        nome: payload.nome || '', email, role: 'vendedor', status: 'pendente',
        organizationId: state.org, supervisorId: '',
      };
      try {
        await page.evaluate(([authUser, perfilNovo]) => {
          const db = JSON.parse(localStorage.getItem('e2eFakeDb') || '{"authUsers":[],"collections":{}}');
          db.authUsers.push(authUser);
          if (!db.collections) db.collections = {};
          if (!db.collections.usuarios) db.collections.usuarios = {};
          db.collections.usuarios[authUser.uid] = perfilNovo;
          localStorage.setItem('e2eFakeDb', JSON.stringify(db));
        }, [state.authUsers[state.authUsers.length - 1], state.collections.usuarios[novoUid]]);
      } catch (e) { console.warn('[e2e mock] sync cadastro falhou:', e.message); }
    }
    return [200, { ok: true, message: 'Solicitação registrada.' }];
  }

  if (!uid) return [401, { ok: false, message: 'Sessão não autenticada.' }];

  if (action === 'session') {
    if (acesso === 'sem_acesso' && payload.intent === 'cadastro') {
      const authUser = state.authUsers.find((u) => u.uid === uid) || {};
      state.collections.usuarios[uid] = {
        nome: payload.nome || authUser.displayName || '', email: authUser.email || '',
        role: 'vendedor', status: 'pendente', organizationId: state.org, supervisorId: '',
      };
      await sincronizarBrowser(page, 'usuarios', uid, state.collections.usuarios[uid]);
      return [200, { ok: true, access: 'pendente', profile: perfilPublico(state, uid) }];
    }
    return [200, { ok: true, access: acesso, profile: perfilPublico(state, uid) }];
  }

  // Daqui em diante: só membro ativo (pendente/bloqueado não recebe dado).
  if (acesso !== 'ativo') {
    return [403, { ok: false, access: acesso, profile: perfilPublico(state, uid), message: 'Acesso não liberado.' }];
  }

  if (action === 'dados') {
    const escopada = (col) => lista(state.collections[col]).filter((d) => podeLerRegistro(state, uid, d));
    const config = (col) => lista(state.collections[col]).filter((d) => d.organizationId === state.org || d.userId === state.org);
    const role = String(perfilPublico(state, uid).role || '').toLowerCase();
    return [200, {
      ok: true, uid, organizationId: state.org,
      dados: {
        leads: escopada('leads'), clients: escopada('clients'), tarefas: escopada('tarefas'),
        pessoas: role === 'vendedor' ? [] : config('pessoas'),
        filtrosSalvos: lista(state.collections.filtrosSalvos).filter((d) => d.userId === uid),
        statuses: config('statuses'), leadStatuses: config('leadStatuses'), pracas: config('pracas'),
        administradoras: config('administradoras'), acomodacoes: config('acomodacoes'),
        coparticipacoes: config('coparticipacoes'), modalidades: config('modalidades'),
        fontesVenda: config('fontesVenda'),
      },
    }];
  }

  if (action === 'list' || action === 'members') {
    if (action === 'list' && !podeGerenciar(state, uid)) return [403, { ok: false, message: 'Só gerente.' }];
    const users = lista(state.collections.usuarios)
      .filter((u) => u.organizationId === state.org || u.id === state.org)
      .map((u) => ({ ...perfilPublico(state, u.id), uid: u.id }));
    if (action === 'members') {
      const role = String(perfilPublico(state, uid).role || '').toLowerCase();
      if (!podeGerenciar(state, uid) && role !== 'supervisor') return [403, { ok: false, message: 'Sem permissão.' }];
      return [200, { ok: true, members: users.filter((u) => u.status === 'ativo') }];
    }
    return [200, { ok: true, users, invites: state.invites, config: state.configEquipe, authUnavailable: false }];
  }

  if (action === 'assign') {
    const col = payload.collection === 'clients' ? 'clients' : 'leads';
    const doc = state.collections[col][payload.id];
    if (!doc || (doc.organizationId !== state.org && doc.userId !== state.org)) {
      return [403, { ok: false, message: 'Documento fora da organização.' }];
    }
    const destino = payload.responsavelId || null;
    const destinoPerfil = destino ? perfilDe(state, destino) : null;
    if (destino && destino !== state.org && !(destinoPerfil && destinoPerfil.organizationId === state.org && ativo(destinoPerfil))) {
      return [400, { ok: false, message: 'Responsável inválido.' }];
    }
    if (!podeGerenciar(state, uid)) {
      const role = String((perfil || {}).role || '').toLowerCase();
      if (role !== 'supervisor') return [403, { ok: false, message: 'Sem permissão para transferir.' }];
      const destinoOk = !destino || destino === uid
        || (String((destinoPerfil || {}).role || '').toLowerCase() === 'vendedor' && destinoPerfil.supervisorId === uid);
      const atualUid = doc.responsavelId || doc.vendedorId;
      const atualPerfil = atualUid ? perfilDe(state, atualUid) : null;
      const documentoOk = doc.supervisorId === uid || atualUid === uid
        || (atualPerfil && String(atualPerfil.role || '').toLowerCase() === 'vendedor' && atualPerfil.supervisorId === uid);
      if (!destinoOk || !documentoOk) return [403, { ok: false, message: 'Atribuição fora do seu escopo.' }];
    }
    const supervisorId = !destino ? null
      : destino === state.org ? ''
        : String(destinoPerfil.role).toLowerCase() === 'supervisor' ? destino : (destinoPerfil.supervisorId || '');
    doc.responsavelId = destino;
    doc.vendedorId = destino;
    doc.supervisorId = supervisorId;
    doc.organizationId = state.org;
    doc.historicoAtribuicao = [...(doc.historicoAtribuicao || []),
      { para: destino, por: uid, em: new Date().toISOString() }].slice(-50);
    await sincronizarBrowser(page, col, payload.id, doc);
    return [200, { ok: true, assignment: { responsavelId: destino, vendedorId: destino, supervisorId, organizationId: state.org } }];
  }

  if (action === 'registro') {
    const { colecao, op, id } = payload;
    const col = state.collections[colecao] || (state.collections[colecao] = {});
    if (op === 'lixeira-list') return [200, { ok: true, rows: lista(state.collections.lixeira) }];
    if (op === 'lixeira-mover') {
      const doc = col[id];
      if (!doc || !podeLerRegistro(state, uid, doc)) return [403, { ok: false, message: 'Sem permissão.' }];
      state.collections.lixeira[id] = { ...doc, colecaoOrigem: colecao };
      delete col[id];
      await sincronizarBrowser(page, colecao, id, null);
      return [200, { ok: true, id }];
    }
    if (String(op || '').startsWith('lixeira-')) return [200, { ok: true, id }];
    if (colecao === 'audit_events' && op === 'add') {
      const novoId = 'audit-' + Math.random().toString(36).slice(2, 9);
      col[novoId] = payload.data || {};
      return [200, { ok: true, id: novoId }];
    }
    if (colecao === 'usuarios') {
      if (id !== uid && !podeGerenciar(state, uid)) return [403, { ok: false, message: 'Sem permissão.' }];
      col[id] = { ...(col[id] || {}), ...(payload.data || {}) };
      await sincronizarBrowser(page, colecao, id, col[id]);
      return [200, { ok: true, id }];
    }
    const existente = id ? col[id] : null;
    if (existente && ['leads', 'clients', 'tarefas'].includes(colecao) && !podeLerRegistro(state, uid, existente)) {
      return [403, { ok: false, message: 'Registro fora do seu escopo.' }];
    }
    if (op === 'delete') {
      delete col[id];
      await sincronizarBrowser(page, colecao, id, null);
      return [200, { ok: true, id }];
    }
    const docId = id || ('e2e-' + Math.random().toString(36).slice(2, 10));
    col[docId] = op === 'set' && !payload.merge
      ? { ...(payload.data || {}) }
      : { ...(col[docId] || {}), ...(payload.data || {}) };
    await sincronizarBrowser(page, colecao, docId, col[docId]);
    return [200, { ok: true, id: docId }];
  }

  if (['approve', 'set-role', 'reject', 'block'].includes(action)) {
    if (!podeGerenciar(state, uid)) return [403, { ok: false, message: 'Só gerente.' }];
    const alvo = state.collections.usuarios[payload.uid];
    if (!alvo) return [404, { ok: false, message: 'Usuário não encontrado.' }];
    if (action === 'approve') {
      alvo.status = 'ativo';
      if (payload.role) alvo.role = payload.role;
      if (payload.supervisorId !== undefined) alvo.supervisorId = payload.supervisorId || '';
    } else if (action === 'set-role') {
      if (payload.role) alvo.role = payload.role;
      if (payload.supervisorId !== undefined) alvo.supervisorId = payload.supervisorId || '';
    } else if (action === 'reject') alvo.status = 'recusado';
    else if (action === 'block') alvo.status = payload.blocked ? 'bloqueado' : 'ativo';
    await sincronizarBrowser(page, 'usuarios', payload.uid, alvo);
    return [200, { ok: true }];
  }

  if (action === 'invite-create') {
    if (!podeGerenciar(state, uid)) return [403, { ok: false, message: 'Só gerente.' }];
    const invite = { id: 'convite-teste-' + state.invites.length, email: payload.email || '', role: payload.role || 'vendedor', supervisorId: payload.supervisorId || '', status: 'pendente' };
    state.invites.push(invite);
    return [200, { ok: true, linkPath: '/?convite=TESTEconvite000000000000000000001', invite }];
  }
  if (action === 'invite-revoke') {
    state.invites = state.invites.filter((i) => i.id !== payload.inviteId);
    return [200, { ok: true }];
  }
  if (action === 'config-set') {
    if (!podeGerenciar(state, uid)) return [403, { ok: false, message: 'Só gerente.' }];
    state.configEquipe = { autoAssignEnabled: !!payload.autoAssignEnabled, memberUids: payload.memberUids || [] };
    return [200, { ok: true, config: state.configEquipe }];
  }
  if (action === 'metas-analises') {
    if (payload.modo === 'salvar') state.metas = payload.metas || {};
    return [200, { ok: true, metas: state.metas || {} }];
  }
  if (action === 'salvar-cliente') {
    const id = payload.id || ('cliente-e2e-' + Math.random().toString(36).slice(2, 9));
    const existente = state.collections.clients[id];
    if (existente && !podeLerRegistro(state, uid, existente)) return [403, { ok: false, message: 'Fora do escopo.' }];
    state.collections.clients[id] = { ...(existente || {}), ...(payload.data || {}), userId: state.org, organizationId: state.org };
    await sincronizarBrowser(page, 'clients', id, state.collections.clients[id]);
    return [200, { ok: true, id }];
  }
  if (action === 'duplicados') return [200, { ok: true, rows: [], grupos: [] }];
  return [200, { ok: true }];
}

function tratarPropostas(state, method, url, payload) {
  const action = url.searchParams.get('action');
  if (method === 'POST' && action === 'leitura') return [200, { ok: true }];
  if (method === 'POST' && action === 'aceite') {
    const prop = state.propostas[payload.token];
    if (!prop || prop.expirada) return [404, { ok: false, message: 'Proposta não encontrada.' }];
    if (!String(payload.nome || '').trim() || String(payload.cpf || '').replace(/\D/g, '').length !== 11) {
      return [400, { ok: false, message: 'Confira nome e CPF.' }];
    }
    prop.resumo.aceitou = true;
    return [200, { ok: true }];
  }
  const token = url.searchParams.get('token') || '';
  const prop = state.propostas[token];
  if (!prop) return [404, { ok: false, message: 'Proposta não encontrada.' }];
  if (prop.expirada) return [410, { ok: false, message: 'Proposta expirada.' }];
  return [200, { ok: true, html: prop.html, resumo: prop.resumo }];
}

async function instalarMocks(page) {
  const state = criarEstado();
  await page.addInitScript((seed) => {
    window.__E2E_SEED__ = seed;
    try {
      if (!localStorage.getItem('e2eFakeDb')) {
        localStorage.setItem('e2eFakeDb', JSON.stringify(seed));
      }
    } catch (e) { /* fake semeia no primeiro uso */ }
  }, { authUsers: state.authUsers, collections: state.collections });

  await page.route('**/*', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const local = ['127.0.0.1', 'localhost'].includes(url.hostname);

    if (local && url.pathname.startsWith('/api/')) {
      let payload = {};
      try { payload = JSON.parse(req.postData() || '{}'); } catch (e) { payload = {}; }
      let status; let corpo;
      if (url.pathname === '/api/equipe') {
        const authz = req.headers()['authorization'] || '';
        const uid = authz.startsWith('Bearer e2e-token-') ? authz.slice('Bearer e2e-token-'.length) : null;
        [status, corpo] = await tratarEquipe(page, state, uid, payload);
      } else if (url.pathname === '/api/propostas') {
        [status, corpo] = tratarPropostas(state, req.method(), url, payload);
      } else if (url.pathname === '/api/tecnico-seguranca') {
        // Etapa 5: respostas ficticias por op (sem dado real).
        const op = url.searchParams.get('op') || '';
        const respostas = {
          'config': { ok: true, role: 'gerente', config: { revelarVendedor: true, revelarSupervisor: true, supervisorVeCompleto: false }, veCompleto: true, podeRevelar: true },
          'notif-prefs': { ok: true, silenciadas: [] },
          'google-status': { ok: true, google: { oauthConfigurado: false, agenda: 'link-e-ics-sem-oauth', gmail: 'mailto-e-timeline-sem-oauth' } },
          'sessao-registrar': { ok: true, sessaoId: 'e2e-sessao', novoDispositivo: false },
          'sessoes': { ok: true, uid: 'e2e', sessoes: [
            { id: 'e2e-celular', rotulo: 'Celular', plataforma: 'Android', criadaEm: '2026-12-20T10:00:00Z', ultimaAtividade: '2026-12-23T09:00:00Z', revogadaEm: null },
            { id: 'e2e-pc', rotulo: 'Computador', plataforma: 'Windows', criadaEm: '2026-12-18T10:00:00Z', ultimaAtividade: '2026-12-22T18:00:00Z', revogadaEm: null },
          ] },
          'importacoes': { ok: true, importacoes: [
            { id: 'imp-e2e', arquivo: 'leads-sm1.xlsx', origem: 'SM1', campanha: 'SM1 família SP', resumo: { novos: 12, duplicados: 3, erros: 1 }, status: 'concluida', criadoEm: '2026-12-22T10:00:00Z', desfeitaEm: null, quantidadeCriada: 12 },
          ] },
          'backup-teste-ultimo': { ok: true, relatorio: { ok: true, total: 128, contagens: { clients: 40, leads: 80, tarefas: 8 }, arquivo: 'crm-backup.json', exportadoEm: '2026-12-23T03:00:00Z', checksum: 'e2e123', problemas: [], testadoEm: '2026-12-23T09:30:00Z' } },
        };
        [status, corpo] = [200, respostas[op] || { ok: true }];
      } else if (url.pathname === '/api/login-seguranca') {
        [status, corpo] = [200, { ok: true, permitido: true }];
      } else {
        // site-admin/site-config/meta/blob/backup: vazio e inofensivo no E2E.
        [status, corpo] = [200, { ok: true, dados: {}, items: [], leads: [], campanhas: [], config: {}, versao: 1 }];
      }
      await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(corpo) });
      return;
    }
    if (local && url.pathname === '/sw.js') {
      // Sem service worker no E2E: cache não pode vazar entre contas/testes.
      await route.fulfill({ contentType: 'text/javascript', body: '/* sw desativado no E2E */' });
      return;
    }
    if (local) { await route.continue(); return; }

    // Rede externa: nada sai. Firebase vira fake; CDN vira stub.
    if (url.hostname === 'www.gstatic.com' && url.pathname.includes('firebasejs')) {
      if (url.pathname.endsWith('firebase-app-compat.js')) {
        await route.fulfill({ contentType: 'text/javascript', body: FAKE_COMPAT });
      } else if (url.pathname.endsWith('firebase-app.js') || url.pathname.endsWith('firebase-auth.js')) {
        await route.fulfill({ contentType: 'text/javascript', body: FAKE_MODULAR });
      } else {
        await route.fulfill({ contentType: 'text/javascript', body: '/* fake: ver firebase-fake.js */' });
      }
      return;
    }
    if (req.resourceType() === 'stylesheet') {
      await route.fulfill({ contentType: 'text/css', body: CSS_EXTERNO_STUB });
      return;
    }
    if (req.resourceType() === 'script') {
      await route.fulfill({ contentType: 'text/javascript', body: JS_EXTERNO_STUB });
      return;
    }
    await route.abort();
  });

  return state;
}

// Escritas diretas do dono no fake Firestore voltam p/ o estado do mock
// antes de trocar de conta (senão o próximo login leria estado velho).
async function sincronizarBrowserParaEstado(page, state) {
  try {
    const db = await page.evaluate(() => JSON.parse(localStorage.getItem('e2eFakeDb') || 'null'));
    if (db && db.collections) {
      for (const col of ['leads', 'clients', 'tarefas', 'usuarios']) {
        if (db.collections[col]) state.collections[col] = db.collections[col];
      }
    }
  } catch (e) { /* sem página: ignora */ }
}

async function login(page, email, senha) {
  await page.goto('/dashboard');
  await expect(page.locator('#loginEmail')).toBeVisible();
  await page.fill('#loginEmail', email);
  await page.fill('#loginPassword', senha || SENHA);
  await page.click('#btnLoginEmail');
}

async function loginAtivo(page, email) {
  await login(page, email);
  await expect(page.locator('#loginScreen')).toBeHidden();
  await expect(page.locator('body')).toHaveClass(/crm-acesso-ativo/);
}

async function logout(page, state) {
  if (state) await sincronizarBrowserParaEstado(page, state);
  await page.evaluate(() => window.logout());
  await expect(page.locator('#loginEmail')).toBeVisible();
}

async function irParaLeads(page) {
  await page.click('.sidebar .nav-link[data-tab="leadsTab"]');
  await expect(page.locator('#leadsTab')).toHaveClass(/active/);
}

module.exports = { instalarMocks, login, loginAtivo, logout, irParaLeads, sincronizarBrowserParaEstado, ORG, SENHA };
