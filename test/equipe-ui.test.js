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
  assert.match(html, /if\(id==='equipeTab'&&!_ehGerenteEquipe\(\)\)id='dashboardTab'/);
  assert.match(html, /id==='equipeTab'&&window\.crmEquipe&&window\.crmEquipe\.render\)window\.crmEquipe\.render\(\)/);
  assert.match(html, /\/modules\/crm-equipe\.js/);
  assert.ok(vercel.rewrites.some((r) => r.source === '/equipe' && r.destination === '/index.html'));
  assert.match(html, /navEquipe\.style\.display=_ehGerenteEquipe\(\)\?'':'none'/);
});

test('login com Entrar | Solicitar acesso, cadastro e convite', () => {
  assert.match(html, /id="tabLoginEntrar"[^>]*>Entrar</);
  assert.match(html, /id="tabLoginCadastro"[^>]*>Solicitar acesso</);
  assert.match(html, /id="cadastroNome"/);
  assert.match(html, /auth\.createUserWithEmailAndPassword\(email,senha\)/);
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
  const trechoLogin = html.slice(html.indexOf('auth.onAuthStateChanged'), html.indexOf('function initCaptcha'));
  assert.equal((trechoLogin.match(/loadAll\(\)/g) || []).length, 1);
  assert.ok(trechoLogin.indexOf("sessao.access!=='ativo'") < trechoLogin.indexOf('loadAll()'));
  assert.match(trechoLogin, /auth\.signOut\(\)/);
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
  assert.match(html, /col\.where\('supervisorId','==',uid\),col\.where\('responsavelId','==',uid\)/);
  assert.match(html, /return\[col\.where\('responsavelId','==',uid\)\]/);
  assert.match(html, /_loadPorPapel\('clients'\)/);
  assert.match(html, /_loadPorPapel\('tarefas'\)/);
  // config compartilhada da organização; pessoas só gerente/supervisor
  for (const c of ['statuses', 'leadStatuses', 'pracas', 'administradoras', 'acomodacoes', 'coparticipacoes', 'modalidades', 'fontesVenda']) {
    assert.ok(html.includes(`db.collection('${c}').where('userId','==',_organizationId())`), c);
  }
  assert.match(html, /_papelEquipe\(\)==='vendedor'\)\{pessoas=\[\];return;\}/);
  assert.match(html, /db\.collection\('filtrosSalvos'\)\.where\('userId','==',currentUser\.uid\)/);
  // paginação de clientes por papel
  assert.match(html, /role==='supervisor'\)q=db\.collection\('clients'\)\.where\('supervisorId','==',currentUser\.uid\)/);
  assert.match(html, /else q=db\.collection\('clients'\)\.where\('responsavelId','==',currentUser\.uid\)/);
  // listener de leads com várias queries e unsubscribe de todas
  assert.match(html, /const queries=_queriesPorPapel\('leads'\)/);
  assert.match(html, /function _pararListenerLeads\(\)/);
  assert.match(html, /_leadsUnsubs\.forEach/);
  assert.match(html, /function logout\(\)\{_pararListenerLeads\(\);auth\.signOut\(\);\}/);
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
  assert.match(modulo, /item\.responsavelId = responsavelId \|\| null/);
  assert.match(modulo, /window\.renderLeads\(\)/);
  assert.match(modulo, /window\.renderPipeline\(\)/);
  assert.match(modulo, /\.lead-card\[data-lead-id\]/);
  assert.match(modulo, /equipe-assign-wrap/);
  assert.match(modulo, /MutationObserver/);
  assert.match(modulo, /ehGerente\(\) \|\| ehSupervisor\(\)/);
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
