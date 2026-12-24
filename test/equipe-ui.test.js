import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const modulo = fs.readFileSync(new URL('../modules/crm-equipe.js', import.meta.url), 'utf8');
const css = fs.readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
const vercel = JSON.parse(fs.readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'));

test('nav, rota e pane da Equipe (só gerente)', () => {
  assert.match(html, /id="navEquipe"[^>]*style="display:none;"/);
  assert.match(html, /data-tab="equipeTab" data-route="\/equipe" href="\/equipe"/);
  assert.match(html, /equipeTab:\{route:'\/equipe',title:'Equipe'\}/);
  assert.match(html, /id="equipeTab"[\s\S]*?id="equipeContainer"/);
  assert.match(html, /if\(id==='equipeTab'&&_sessaoEquipeResolvida&&!_ehGerenteEquipe\(\)\)id='dashboardTab'/);
  assert.match(html, /id==='equipeTab'&&window\.crmEquipe\)\{if\(window\.crmEquipe\.init\)window\.crmEquipe\.init\(\);if\(window\.crmEquipe\.render\)window\.crmEquipe\.render\(\);\}/);
  assert.match(html, /\/modules\/crm-equipe\.js/);
  assert.ok(vercel.rewrites.some((r) => r.source === '/equipe' && r.destination === '/index.html'));
  assert.match(html, /navEquipe\.style\.display=_ehGerenteEquipe\(\)\?'':'none'/);
});

test('login com Entrar | Solicitar acesso, cadastro e convite', () => {
  assert.match(html, /id="tabLoginEntrar"[^>]*>Entrar</);
  assert.match(html, /id="tabLoginCadastro"[^>]*>Solicitar acesso</);
  assert.match(html, /id="cadastroNome"/);
  assert.doesNotMatch(html, /createUserWithEmailAndPassword/);
  assert.match(html, /action:'cadastro-email'/);
  assert.match(html, /function alternarModoLogin\(/);
  // Convite: lê ?convite=, guarda, avisa e limpa após sucesso
  assert.match(html, /URLSearchParams\(location\.search\)\.get\('convite'\)/);
  assert.match(html, /sessionStorage\.setItem\('crmEquipeConviteToken',t\)/);
  assert.match(html, /Você foi convidado para a equipe/);
  assert.match(html, /function _limparConviteEquipe\(\)/);
  assert.match(html, /sessionStorage\.removeItem\('crmEquipeConviteToken'\)/);
  // Google também conclui cadastro/convite (intent preparado no clique)
  assert.match(html, /_prepararIntentEquipe\(\);\s*\n\s*const btn=document\.getElementById\('btnLoginGoogle'\)/);
});

test('sessão via /api/equipe; pendente/bloqueado/recusado sem loadAll; sem acesso pode solicitar', () => {
  assert.match(html, /fetch\('\/api\/equipe'/);
  assert.match(html, /\{action:'session',intent,nome:/);
  assert.match(html, /sessao\.access&&sessao\.access!=='ativo'/);
  assert.match(html, /aguardando a aprovação do Leonardo/);
  assert.match(html, /id="btnSolicitarAcessoEquipe"[^>]*onclick="solicitarAcessoEquipe\(\)"/);
  assert.match(html, /intent:_tokenConviteEquipe\(\)\?'convite':'cadastro'/);
  // loadAll só depois do perfil ativo (uma única chamada no fluxo de login)
  const trechoLogin = html.slice(html.indexOf('auth.onAuthStateChanged(async'), html.indexOf('function initCaptcha'));
  assert.ok((trechoLogin.match(/loadAll\(\)/g) || []).length >= 1);
  // loadAll no login so com acesso ativo: dedupe do mesmo uid ativo ou
  // depois do gate de pendente/recusado
  assert.ok(trechoLogin.indexOf('_uidSessaoAtiva===user.uid&&_acessoEquipeAtivo()') < trechoLogin.indexOf('loadAll()'));
  assert.doesNotMatch(trechoLogin, /auth\.signOut\(\)/); // gate mantem sessao p/ Atualizar status
  // Fallback Firestore para não trancar o gerente se a API falhar
  assert.match(trechoLogin, /db\.collection\('usuarios'\)\.doc\(user\.uid\)\.get/);
  assert.match(trechoLogin, /organizationId:perfilEquipe\.organizationId/);
  assert.match(trechoLogin, /supervisorId:perfilEquipe\.supervisorId/);
});

test('MFA continua opcional (não imposto no login/cadastro)', () => {
  assert.match(html, /MFA é opcional/);
  assert.match(html, /só é pedido se você tiver ativado o MFA/);
  assert.doesNotMatch(html, /enrollMfa|mfaObrigatorio|exigirMfa/);
});

test('consultas por papel: gerente org, vendedor responsável, supervisor equipe', () => {
  assert.match(html, /function _queriesPorPapel\(colecao\)/);
  assert.match(html, /role==='gerente'\|\|role==='admin'\)return\[col\.where\('userId','==',org\)\]/);
  assert.match(html, /col\.where\('organizationId','==',org\)\.where\('supervisorId','==',uid\)/);
  assert.match(html, /return\[col\.where\('organizationId','==',org\)\.where\('responsavelId','==',uid\)\]/);
  assert.match(html, /_loadPorPapel\('clients'\)/);
  assert.match(html, /_loadPorPapel\('tarefas'\)/);
  // config compartilhada da organização; pessoas só gerente/supervisor
  for (const c of ['statuses', 'leadStatuses', 'pracas', 'administradoras', 'acomodacoes', 'coparticipacoes', 'modalidades', 'fontesVenda']) {
    assert.ok(html.includes(`db.collection('${c}').where('userId','==',_organizationId())`), c);
  }
  assert.match(html, /_papelEquipe\(\)==='vendedor'\)\{pessoas=\[\];return;\}/);
  assert.match(html, /db\.collection\('filtrosSalvos'\)\.where\('userId','==',currentUser\.uid\)/);
  // paginação de clientes por papel
  assert.match(html, /role==='supervisor'\)q=db\.collection\('clients'\)\.where\('organizationId','==',_organizationId\(\)\)\.where\('supervisorId','==',currentUser\.uid\)/);
  assert.match(html, /else q=db\.collection\('clients'\)\.where\('organizationId','==',_organizationId\(\)\)\.where\('responsavelId','==',currentUser\.uid\)/);
  // listener de leads com várias queries e unsubscribe de todas
  assert.match(html, /const queries=_queriesPorPapel\('leads'\)/);
  assert.match(html, /function _pararListenerLeads\(\)/);
  assert.match(html, /_leadsUnsubs\.forEach/);
  assert.match(html, /function logout\(\)\{_limparEstadoConta\(\);/);
});

test('criação grava userId=organização e responsável padrão de quem cria', () => {
  assert.match(html, /responsavelId:currentUser\.uid,vendedorId:currentUser\.uid,supervisorId:currentProfile\?\.supervisorId\|\|null,organizationId:_organizationId\(\),userId:_organizationId\(\)/);
  assert.match(html, /userId:_organizationId\(\),organizationId:_organizationId\(\),responsavelId:document\.getElementById\('cVendedor'\)\.value\|\|existenteAntes\?\.responsavelId\|\|currentUser\.uid/);
  assert.match(html, /userId:_organizationId\(\),organizationId:_organizationId\(\),responsavelId:old\?\.responsavelId\|\|currentUser\.uid/);
});

test('CSV exporta o carregado; backup/importar/esvaziar só gerente', () => {
  assert.match(html, /const leads=\(leadsData\|\|\[\]\)\.slice\(\);const clientes=\(clients\|\|\[\]\)\.slice\(\);/);
  assert.doesNotMatch(html, /const meu=r=>r&&\(r\.userId===uid/);
  assert.match(html, /async function exportBackup\(\)\{[^}]*!_ehGerenteEquipe\(\)/);
  assert.match(html, /async function importBackup\(ev\)\{[^}]*!_ehGerenteEquipe\(\)/);
  assert.match(html, /async function esvaziarLixeira\(\)\{if\(!_ehGerenteEquipe\(\)\)/);
  assert.match(html, /id="btnBackupTopo"[^>]*equipe-so-gerente|equipe-so-gerente"[^>]*id="btnBackupTopo"/);
  assert.match(html, /querySelectorAll\('\.equipe-so-gerente'\)/);
});

test('módulo da equipe: usuários, convites, rodízio, painel e fila', () => {
  for (const acao of ['list', 'members', 'invite-create', 'invite-revoke', 'approve', 'reject', 'block', 'set-role', 'assign', 'config-set']) {
    assert.ok(modulo.includes(`action: '${acao}'`) || modulo.includes(`'${acao}'`), acao);
  }
  assert.match(modulo, /Ativos/);
  assert.match(modulo, /Pendentes/);
  assert.match(modulo, /Bloqueados/);
  assert.match(modulo, /Último acesso/);
  assert.match(modulo, /Copiar link/);
  assert.match(modulo, /Distribuir leads novos automaticamente \(rodízio\)/);
  assert.match(modulo, /Painel por vendedor/);
  assert.match(modulo, /Em atendimento/);
  assert.match(modulo, /Em negociação/);
  assert.match(modulo, /Vendas implantadas/);
  assert.match(modulo, /Conversão/);
  assert.match(modulo, /Fila de distribuição de leads/);
  assert.match(modulo, /slice\(0, 100\)/);
  assert.match(modulo, /window\.crmEquipe = \{/);
  // escape de HTML em tudo que vem do servidor/usuário
  assert.match(modulo, /function esc\(v\)/);
  assert.match(modulo, /esc\(u\.nome/);
  assert.match(modulo, /esc\(l\.nome/);
});

test('assign atualiza local e re-renderiza; select nos cards sem duplicar', () => {
  assert.match(modulo, /item\.responsavelId = atribuicao\.responsavelId \|\| responsavelId \|\| null/);
  assert.match(modulo, /window\.renderLeads\(\)/);
  assert.match(modulo, /window\.renderPipeline\(\)/);
  assert.match(modulo, /\.lead-card\[data-lead-id\]/);
  assert.match(modulo, /equipe-assign-wrap/);
  assert.match(modulo, /MutationObserver/);
  assert.match(modulo, /ehGerente\(\) \|\| ehSupervisor\(\)/);
  assert.match(modulo, /item\.vendedorId = atribuicao\.vendedorId/);
  assert.match(modulo, /item\.organizationId = atribuicao\.organizationId/);
  // Nao-dono le pelo servidor com refresh; listener direto nao apaga lista
  assert.match(html, /if\(!_ehDonoEquipe\(\)\)\{_pararListenerLeads\(\);return Promise\.resolve\(\);\}/);
  assert.match(html, /function _aplicarDadosServidor\(resp,uidCarga\)/);
  assert.match(html, /_agendarRefreshDadosServidor\(\);return;/);
  assert.match(html, /Lead novo para você:/);
  // Regressao pipeline vendedor zerado: dados do servidor renderizam
  // Lista E Pipeline (antes so Lista; pipeline ficava no HTML inicial 0)
  assert.match(html, /renderDashboardTarefas\(\);renderLeads\(\);renderPipeline\(\);renderFiltrosSalvos\(\);/);
  assert.match(html, /if\(id==='leadsTab'\)\{renderLeads\(\);renderPipeline\(\);/);
  // Refresh nao-dono ao entrar em Leads/foco e retry rapido em falha
  assert.match(html, /_ultimoDadosServidorEm>15000/);
  assert.match(html, /_agendarRefreshDadosServidor\(5000\)/);
  assert.match(html, /function _refreshDadosSeVelho\(\)/);
  // Org do servidor autoritativa; aba antiga recarrega com SW novo
  assert.match(html, /currentProfile\.organizationId=resp\.organizationId/);
  assert.match(html, /controllerchange/);
  // Select travado durante transferencia, observer nao reverte valor
  assert.match(modulo, /data-atribuindo/);
  assert.match(modulo, /Lead transferido para /);
  assert.match(css, /\.equipe-assign-wrap/);
  assert.match(css, /\.equipe-resumo/);
  assert.match(css, /@media \(max-width:640px\)/);
});


test('Equipe carrega automaticamente sem mostrar zero/vazio antes da resposta', async () => {
  let resolverLista;
  const container = { innerHTML: '', querySelectorAll: () => [], querySelector: () => null };
  const sandbox = {
    console,
    setInterval: () => 1,
    clearInterval: () => {},
    setTimeout: () => 1,
    document: {
      readyState: 'complete',
      body: {},
      getElementById: (id) => (id === 'equipeContainer' ? container : null),
      querySelectorAll: () => [],
      addEventListener: () => {},
    },
  };
  sandbox.window = sandbox;
  sandbox.currentUser = { uid: 'gerente-1', email: 'gerente@example.com' };
  sandbox.currentProfile = { role: 'gerente', nome: 'Leonardo' };
  sandbox.location = { origin: 'https://crm-recuperacao.vercel.app' };
  sandbox.crmEquipeApi = (payload) => {
    if (payload.action === 'members') return Promise.resolve({ members: [{ uid: 'gerente-1', nome: 'Leonardo', role: 'gerente', status: 'ativo' }] });
    if (payload.action === 'list') return new Promise((resolve) => { resolverLista = resolve; });
    return Promise.reject(new Error('ação inesperada'));
  };

  vm.runInNewContext(modulo, sandbox);
  sandbox.crmEquipe.render();

  assert.match(container.innerHTML, /Carregando usuários, convites e distribuição/);
  assert.match(container.innerHTML, /<span>Ativos<\/span><strong>—<\/strong>/);
  assert.doesNotMatch(container.innerHTML, /<span>Ativos<\/span><strong>0<\/strong>/);
  assert.doesNotMatch(container.innerHTML, /Nenhum usuário encontrado/);
  assert.match(container.innerHTML, /Atualizando…/);

  resolverLista({
    users: [{ uid: 'gerente-1', nome: 'Leonardo', email: 'gerente@example.com', role: 'gerente', status: 'ativo' }],
    invites: [],
    config: { autoAssignEnabled: false, memberUids: [] },
  });
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));

  assert.match(container.innerHTML, /Leonardo/);
  assert.match(container.innerHTML, /<span>Ativos<\/span><strong>1<\/strong>/);
  assert.doesNotMatch(container.innerHTML, /Carregando usuários/);
});


test('corrida de auth: _apiEquipe aguarda sessão e usa o usuário do listener', () => {
  // auth.currentUser pode ser null restaurando a sessão; currentUser (do
  // listener) é fonte válida e, sem usuário, aguarda a emissão do Auth.
  assert.match(html, /let user=currentUser\|\|auth\.currentUser;/);
  assert.match(html, /if\(!user\)user=await _aguardarAuthEquipe\(\);/);
  assert.match(html, /function _aguardarAuthEquipe\(timeoutMs\)/);
  assert.match(html, /_resolverEsperasAuthEquipe\(user\|\|null\)/);
  // token vencido: renova uma vez (401 -> getIdToken(true)) e repete
  assert.match(html, /if\(r\.status===401\)\{const retry=await chamar\(true\)/);
  assert.match(html, /_comTimeout\(user\.getIdToken\(true\),8000/);
  // nunca chama a API sem token: erro só depois de aguardar
  const trechoApi = html.slice(html.indexOf('async function _apiEquipe'), html.indexOf('window.crmEquipeApi=_apiEquipe'));
  assert.ok(trechoApi.indexOf('_aguardarAuthEquipe') < trechoApi.indexOf("throw new Error('Sessão não autenticada.')"));
  assert.ok(trechoApi.indexOf("throw new Error('Sessão não autenticada.')") < trechoApi.indexOf("fetch('/api/equipe'"));
});

test('rota direta /equipe no reload aguarda a sessão e abre Equipe', () => {
  // Guard só rebaixa para Dashboard depois da sessão resolvida: no reload
  // o papel ainda é o padrão e a aba não pode cair no Dashboard.
  assert.match(html, /let _sessaoEquipeResolvida=false;/);
  assert.match(html, /if\(id==='equipeTab'&&_sessaoEquipeResolvida&&!_ehGerenteEquipe\(\)\)id='dashboardTab'/);
  const trechoLogin = html.slice(html.indexOf('auth.onAuthStateChanged(async'), html.indexOf('function initCaptcha'));
  // rota aplicada ao resolver o perfil, antes do loadAll (e com catch)
  assert.match(trechoLogin, /_sessaoEquipeResolvida=true;switchTab\(crmTabFromLocation\(\),\{fromRoute:true\}\);/);
  assert.ok(trechoLogin.indexOf('_sessaoEquipeResolvida=true;switchTab') < trechoLogin.lastIndexOf('loadAll()'));
  assert.match(trechoLogin, /loadAll\(\)\.then\(\(\)=>switchTab\(crmTabFromLocation\(\),\{fromRoute:true\}\)\)\.catch\(/);
});

test('Equipe com auth pendente carrega quando a sessão autentica', async () => {
  const container = { innerHTML: '', querySelectorAll: () => [], querySelector: () => null };
  let listenerAuth = null;
  let chamadasFetch = 0;
  const usuario = {
    uid: 'gerente-1',
    email: 'gerente@example.com',
    getIdToken: async () => 'token-de-teste',
  };
  const sandbox = {
    console,
    setInterval: () => 1,
    clearInterval: () => {},
    setTimeout: () => 1,
    document: {
      readyState: 'complete',
      body: {},
      getElementById: (id) => (id === 'equipeContainer' ? container : null),
      querySelectorAll: () => [],
      addEventListener: () => {},
    },
    fetch: async (url, opts) => {
      chamadasFetch += 1;
      assert.equal(url, '/api/equipe');
      assert.match(opts.headers.Authorization, /^Bearer token-de-teste$/);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          users: [{ uid: 'gerente-1', nome: 'Leonardo', email: 'gerente@example.com', role: 'gerente', status: 'ativo' }],
          invites: [],
          config: { autoAssignEnabled: false, memberUids: [] },
        }),
      };
    },
  };
  sandbox.window = sandbox;
  // Perfil já na tela (GERENTE), mas o Auth ainda restaurando a sessão.
  sandbox.currentUser = null;
  sandbox.currentProfile = { role: 'gerente', nome: 'Leonardo' };
  sandbox.location = { origin: 'https://crm-recuperacao.vercel.app' };
  sandbox.auth = {
    currentUser: null,
    onAuthStateChanged: (cb) => { listenerAuth = cb; return () => {}; },
  };

  vm.runInNewContext(modulo, sandbox);
  sandbox.crmEquipe.render();
  await new Promise((resolve) => setImmediate(resolve));

  // Aguardando: carregando, sem erro de sessão e sem chamar a API sem token.
  assert.match(container.innerHTML, /Carregando usuários, convites e distribuição/);
  assert.doesNotMatch(container.innerHTML, /Sessão não autenticada/);
  assert.equal(chamadasFetch, 0);
  assert.equal(typeof listenerAuth, 'function');

  // Emissão null (restauração em curso) não desiste; depois autentica.
  listenerAuth(null);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(chamadasFetch, 0);
  sandbox.auth.currentUser = usuario;
  sandbox.currentUser = usuario;
  listenerAuth(usuario);
  for (let i = 0; i < 6; i += 1) await new Promise((resolve) => setImmediate(resolve));

  assert.equal(chamadasFetch, 1);
  assert.match(container.innerHTML, /Leonardo/);
  assert.match(container.innerHTML, /<span>Ativos<\/span><strong>1<\/strong>/);
  assert.doesNotMatch(container.innerHTML, /Sessão não autenticada/);
});

test('convite sem validade e revogações com rótulos claros', () => {
  assert.match(modulo, /<option value="" selected>Sem validade \(indefinida\)<\/option>/);
  assert.match(modulo, /<option value="7">7 dias<\/option>/);
  assert.match(modulo, /expiresDays = validadeValor === '' \|\| validadeValor == null \? null/);
  assert.match(modulo, /Sem validade \(não expira\)/);
  assert.match(modulo, />Revogar convite<\/button>/);
  assert.match(modulo, /Confirmar revogação do convite\?/);
  assert.match(modulo, />Revogar acesso<\/button>/);
  assert.match(modulo, />Reativar acesso<\/button>/);
  assert.match(modulo, /Confirmar revogação\? Leads ficam salvos/);
  assert.match(html, /crm-equipe\.js\?v=20261221-foto-perfil/);
});


test('isolamento: troca de conta limpa estado/cache e recarrega; logout limpa; carga recusada não mantém base antiga', () => {
  assert.match(html, /function _limparEstadoConta\(\)/);
  assert.match(html, /clients=\[\];tarefas=\[\];leadsData=\[\]/);
  assert.match(html, /_CHAVES_LOCAIS_SENSIVEIS/);
  assert.match(html, /crmUltimoUid/);
  assert.match(html, /await db\.terminate\(\);await db\.clearPersistence\(\);/);
  assert.match(html, /if\(await _trocaDeContaSeNecessario\(user\.uid\)\)return;/);
  assert.match(html, /function logout\(\)\{_limparEstadoConta\(\);/);
  // Falha de carga limpa a colecao (nunca exibe lista da conta anterior)
  assert.match(html, /limparColecao\(n\);return \[n,fn,e\]/);
  // Snapshot de leads de outra conta nunca entra
  assert.match(html, /_leadsListenerUid!==currentUser\.uid\)return;/);
  // Fallback de perfil sem API: sem default gerente/ativo
  assert.doesNotMatch(html, /role:docData\.role\|\|'gerente',status:docData\.status\|\|'ativo'/);
  assert.match(html, /status:docData\.status\|\|'pendente'/);
  // Fallback de dados escopado pelo servidor, conferindo uid/org
  assert.match(html, /_apiEquipe\(\{action:'dados'\}\)/);
  assert.match(html, /resp\.uid!==uidCarga\|\|!resp\.organizationId/);
  // Rascunho local so da mesma conta
  assert.match(html, /data\.uid!==currentUser\.uid/);
});

test('gate: pendente/recusado/bloqueado/sem perfil sem shell, rota nem atalho', () => {
  // Tela dedicada com identidade e acoes por status
  assert.match(html, /id="equipeAcessoTitulo"[^>]*>Aguardando aprovação</);
  assert.match(html, /id="equipeAcessoIdentidade"/);
  assert.match(html, /id="btnAtualizarAcessoEquipe"[^>]*onclick="atualizarStatusAcessoEquipe\(\)"[^>]*>Atualizar status</);
  assert.match(html, /pendente:'Aguardando aprovação'/);
  assert.match(html, /recusado:'Acesso não liberado'/);
  assert.match(html, /bloqueado:'Acesso não liberado'/);
  assert.match(html, /sem_acesso:'Acesso não liberado'/);
  assert.match(html, /btnAtualizar\.style\.display=access==='pendente'\?'block':'none'/);
  assert.match(html, /btnSolicitar\.style\.display=access==='sem_acesso'\?'block':'none'/);
  // Shell oculto ate acesso ativo confirmado (rota direta/reload/troca de conta)
  assert.match(css, /body:not\(\.crm-acesso-ativo\) #sidebar,body:not\(\.crm-acesso-ativo\) #mainContent/);
  assert.match(css, /\.login-screen\.gate-ativo \.login-box>\*\{display:none!important\}/);
  assert.match(html, /function switchTab\(id,opts=\{\}\)\{\n  if\(!_acessoEquipeAtivo\(\)\)return false;/);
  assert.match(html, /async function loadAll\(\)\{\n  if\(!_acessoEquipeAtivo\(\)\)\{_loadAllPendente=true;return;\}/);
  assert.match(html, /document\.addEventListener\('keydown',\(e\)=>\{\n  if\(!_acessoEquipeAtivo\(\)\)return;/);
  assert.match(html, /_acessoEquipeAtual='ativo';/);
  assert.match(html, /document\.body\.classList\.add\('crm-acesso-ativo'\);\n      userRole=currentProfile\.role/);
  // Nao desloga pendente/recusado: Atualizar status revalida na API
  const trechoLogin = html.slice(html.indexOf('auth.onAuthStateChanged(async'), html.indexOf('function initCaptcha'));
  assert.doesNotMatch(trechoLogin, /auth\.signOut\(\)/);
  assert.match(html, /async function atualizarStatusAcessoEquipe\(\)/);
  assert.match(html, /action:'session',intent:_tokenConviteEquipe\(\)\?'convite':'login'/);
  // Revogacao com a aba aberta fecha o shell ao voltar o foco
  assert.match(html, /async function _revalidarAcessoEquipe\(\)/);
  assert.match(html, /visibilitychange/);
});

test('permission-denied vira mensagem amigavel, sem codigo tecnico na tela', () => {
  assert.doesNotMatch(html, /Acesso recusado pelo Firebase \(permission-denied\)/);
  assert.match(html, /Seu acesso não está liberado para ver estes dados/);
  assert.doesNotMatch(html, /Firestore: \$\{fails\.length\} carga/);
  // Vendedor ativo pagina o escopo do servidor, sem query direta recusada
  assert.match(html, /if\(!_ehGerenteEquipe\(\)\)\{\n      \/\/ Regras diretas da equipe/);
  assert.match(html, /const ordenados=\[\.\.\.clients\]/);
});


test('regressao gate: dono reload /equipe nao perde shell, rota, menu nem dados', () => {
  // Reemissao do mesmo usuario ativo nao limpa estado (restauracao +
  // login explicito nao derrubam dashboard/equipe)
  assert.match(html, /if\(_uidSessaoAtiva===user\.uid&&_acessoEquipeAtivo\(\)\)\{/);
  assert.match(html, /_acessoEquipeAtual='ativo';_uidSessaoAtiva=user\.uid;/);
  // Emissao antiga nao sobrescreve a mais nova
  assert.match(html, /const _seqAuth=\+\+_authEmissaoSeq; const _staleAuth=\(\)=>_seqAuth!==_authEmissaoSeq;/);
  assert.ok((html.match(/if\(_staleAuth\(\)\)return;/g) || []).length >= 3);
  // Papel do perfil vence o default 'vendedor' (menu Equipe do gerente)
  assert.match(html, /function _ehGerenteEquipe\(\)\{return \['gerente','admin'\]\.includes\(String\(currentProfile\?\.role\|\|userRole\|\|''\)/);
  assert.match(html, /_aplicarPermissoesAbas\(\)/);
  // Restaurando sessao sem formulario (sem login duplicado) e com teto
  assert.match(html, /class="login-screen" id="loginScreen"/); // form visivel, sem bloqueio
  assert.match(html, /id="sessaoVerificandoBox"/);
  assert.match(css, /\.login-screen\.sessao-verificando \.login-box>#sessaoVerificandoBox\{display:block!important\}/);
  assert.match(html, /AbortSignal\.timeout\(payload&&payload\.action==='salvar-cliente'\?30000:15000\)/);
  // loadAll chamado cedo demais fica pendente e roda ao ativar; aba
  // dashboard/equipe/leads sem dados dispara carga (com freio anti-loop)
  assert.match(html, /if\(!_acessoEquipeAtivo\(\)\)\{_loadAllPendente=true;return;\}/);
  assert.match(html, /_dadosUidCarregado!==currentUser\?\.uid&&!isLoading&&Date\.now\(\)-_ultimaTentativaLoadAll>30000/);
  assert.match(html, /if\(sessaoVale\(\)&&!fails\.length\)_dadosUidCarregado=uidCarga;/);
  // Equipe: init (reset por uid) + render; erro anterior nao trava a lista
  assert.match(modulo, /if \(forcar \|\| !estado\.carregado \|\| estado\.erro\) carregar\(\);/);
});

test('salvar proposta vai pelo servidor escopado, sem gravacao direta em clients', () => {
  assert.match(html, /_apiEquipe\(\{action:'salvar-cliente',id:id\|\|undefined,data:cleanData\}\)/);
  assert.match(html, /anexosOnly:true/);
  const trecho = html.slice(html.indexOf('async function saveClient()'), html.indexOf('function editarCliente'));
  assert.doesNotMatch(trecho, /db\.collection\('clients'\)\.(doc|add)/);
  assert.doesNotMatch(trecho, /criarPosVendaCliente\(/);
});

test('permissoes de abas: Analises/Propostas p/ todos, Site Hapvida so dono', () => {
  const siteModulo = fs.readFileSync(new URL('../modules/crm-site-hapvida.js', import.meta.url), 'utf8');
  const calcModulo = fs.readFileSync(new URL('../modules/crm-calc-cal-docs.js', import.meta.url), 'utf8');
  // Menu Site Hapvida nasce oculto e so o dono ve.
  assert.match(html, /id="navSiteHapvida" style="display:none;"/);
  assert.match(html, /function _ehDonoEquipe\(\)/);
  assert.match(html, /navSite\.style\.display=_ehDonoEquipe\(\)\?'':'none'/);
  // Rota direta/atalho: switchTab barra nao-dono com mensagem amigavel.
  assert.match(html, /id==='siteHapvidaTab'&&_sessaoEquipeResolvida&&!_ehDonoEquipe\(\)/);
  assert.match(html, /A aba Site Hapvida é só do Leonardo\./);
  // Modulo do site nem inicializa p/ nao-dono.
  assert.match(siteModulo, /if \(!ehDono\) return;/);
  // Analises: metas pelo servidor escopado, sem Firestore direto.
  assert.match(html, /action:'metas-analises',modo:'ler'/);
  assert.match(html, /action:'metas-analises',modo:'salvar'/);
  assert.doesNotMatch(html, /collection\('configuracoes'\)\.doc\(currentUser\.uid\+'_metas'\)/);
  // Vendedor ve so os dados dele em Analises.
  assert.match(html, /Meus dados/);
  // Propostas: cache local por uid e aceite ligado pelo servidor.
  assert.match(calcModulo, /salvo\.uid===uidAtual/);
  assert.match(calcModulo, /action: 'salvar-cliente'/);
});
