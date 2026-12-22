// Fixtures 100% fictícias para E2E local. Nenhum dado real, nenhum segredo:
// e-mails example.invalid, telefones 00000-000x, senha de teste pública do repo.
// Modelo espelha lib/equipe.js: organizationId = uid do dono (gerente);
// responsavelId/vendedorId = membro atribuído; supervisorId = supervisor dele.
'use strict';

const ORG = 'teste-gerente'; // dono (Leonardo fictício) = organização
const ORG_OUTRA = 'teste-gerente-outra';
const SENHA = 'Teste!12345';

const USUARIOS = [
  { uid: ORG, email: 'gerente@example.invalid', nome: 'TESTE Gerente Dono', role: 'gerente', status: 'ativo', organizationId: ORG, supervisorId: '' },
  { uid: 'teste-gerente2', email: 'gerente2@example.invalid', nome: 'TESTE Gerente Equipe', role: 'gerente', status: 'ativo', organizationId: ORG, supervisorId: '' },
  { uid: 'teste-supervisor', email: 'supervisor@example.invalid', nome: 'TESTE Supervisor', role: 'supervisor', status: 'ativo', organizationId: ORG, supervisorId: '' },
  { uid: 'teste-vendedor-a', email: 'vendedor-a@example.invalid', nome: 'TESTE Vendedor A', role: 'vendedor', status: 'ativo', organizationId: ORG, supervisorId: 'teste-supervisor' },
  // B fora da equipe do supervisor (supervisorId = dono): supervisor não vê B.
  { uid: 'teste-vendedor-b', email: 'vendedor-b@example.invalid', nome: 'TESTE Vendedor B', role: 'vendedor', status: 'ativo', organizationId: ORG, supervisorId: ORG },
  { uid: 'teste-pendente', email: 'pendente@example.invalid', nome: 'TESTE Pendente', role: 'vendedor', status: 'pendente', organizationId: ORG, supervisorId: 'teste-supervisor' },
  { uid: 'teste-bloqueado', email: 'bloqueado@example.invalid', nome: 'TESTE Bloqueado', role: 'vendedor', status: 'bloqueado', organizationId: ORG, supervisorId: 'teste-supervisor' },
  { uid: 'teste-mfa', email: 'mfa@example.invalid', nome: 'TESTE MFA', role: 'vendedor', status: 'ativo', organizationId: ORG, supervisorId: 'teste-supervisor', mfa: true },
  { uid: ORG_OUTRA, email: 'gerente-outra@example.invalid', nome: 'TESTE Gerente Outra Base', role: 'gerente', status: 'ativo', organizationId: ORG_OUTRA, supervisorId: '' },
];

function lead(id, nome, responsavelId, supervisorId, status, extra) {
  return Object.assign({
    id, nome, telefone: '+5511900000000', email: id + '@example.invalid',
    cidade: 'São Paulo', uf: 'SP', status: status || 'Em Atendimento',
    origem: 'SM1', abertura: '2026-12-20T12:00:00.000Z',
    ultimoContato: '2026-12-21T12:00:00.000Z', updatedAt: '2026-12-21T12:00:00.000Z',
    userId: ORG, organizationId: ORG, responsavelId, vendedorId: responsavelId,
    supervisorId, historicoStatus: [{ de: null, para: status || 'Em Atendimento', em: '2026-12-20T12:00:00.000Z', por: ORG, motivo: '' }],
    historicoAtribuicao: [],
  }, extra || {});
}

function criarEstado() {
  const usuarios = {};
  const authUsers = USUARIOS.map((u) => {
    usuarios[u.uid] = {
      nome: u.nome, email: u.email, role: u.role, status: u.status,
      organizationId: u.organizationId, supervisorId: u.supervisorId,
    };
    return { uid: u.uid, email: u.email, password: SENHA, displayName: u.nome, mfa: !!u.mfa };
  });

  const leads = {};
  [
    lead('lead-teste-a', 'TESTE Lead A', 'teste-vendedor-a', 'teste-supervisor', 'Em Atendimento',
      { codigoOrigem: 'SM1', dataRetorno: '2026-12-20', followUpDate: '2026-12-20', probabilidadeFechamento: 70 }),
    lead('lead-teste-b', 'TESTE Lead B', 'teste-vendedor-b', ORG, 'Em Negociação',
      { origem: '', obs: 'Chegou pelo OF1 na primeira mensagem', dataRetorno: '2026-12-23' }),
    lead('lead-teste-sup', 'TESTE Lead Supervisor', 'teste-supervisor', 'teste-supervisor', 'Em Atendimento',
      { origem: '', etiquetas: ['Cliente Tráfego pago', 'SITE1'] }),
    lead('lead-teste-fila', 'TESTE Lead Fila', null, null, 'Disponível', { origem: '', cidade: '' }),
    // Duplicado fictício do Lead A (mesmo telefone) + telefone inválido:
    lead('lead-teste-dup', 'TESTE Lead A Duplicado', 'teste-vendedor-a', 'teste-supervisor', 'Em Atendimento',
      { codigoOrigem: 'SM1' }),
    lead('lead-teste-invalido', 'TESTE Lead Telefone Inválido', 'teste-vendedor-a', 'teste-supervisor', 'Em Atendimento',
      { telefone: '123', origem: '', ultimoContato: '2026-12-01T12:00:00.000Z', updatedAt: '2026-12-01T12:00:00.000Z' }),
    lead('lead-teste-gerente', 'TESTE Lead Gerente', ORG, '', 'Em Atendimento'),
    lead('lead-teste-outra', 'TESTE Lead Outra Base', ORG_OUTRA, '', 'Em Atendimento',
      { userId: ORG_OUTRA, organizationId: ORG_OUTRA }),
  ].forEach((l) => { leads[l.id] = l; });

  const clients = {};
  [
    { id: 'cliente-teste-a', nomeTitular: 'TESTE Cliente A', status: 'Implantado', codigoOrigem: 'SM1', data: '2026-12-20', qtdVidas: 2, valorComDesconto: 300, valorSemDesconto: 400, temDesconto: true, praca: 'SP', responsavelId: 'teste-vendedor-a', vendedorId: 'teste-vendedor-a', supervisorId: 'teste-supervisor', historico: [] },
    { id: 'cliente-teste-b', nomeTitular: 'TESTE Cliente B', status: 'Em Análise', data: '2026-12-20', qtdVidas: 1, valorComDesconto: 200, valorSemDesconto: 250, temDesconto: true, praca: 'RJ', responsavelId: 'teste-vendedor-b', vendedorId: 'teste-vendedor-b', supervisorId: ORG, historico: [] },
  ].forEach((c) => { clients[c.id] = Object.assign({ userId: ORG, organizationId: ORG, updatedAt: '2026-12-21T12:00:00.000Z' }, c); });

  const config = (nomes) => Object.fromEntries(nomes.map((n, i) => ['cfg-' + i, { name: n, userId: ORG, organizationId: ORG }]));

  return {
    org: ORG,
    authUsers,
    collections: {
      usuarios,
      leads,
      clients,
      tarefas: {
        'tarefa-teste-a': { titulo: 'TESTE Tarefa A', leadId: 'lead-teste-a', data: '2026-12-23', concluida: false, userId: ORG, organizationId: ORG, responsavelId: 'teste-vendedor-a', vendedorId: 'teste-vendedor-a', supervisorId: 'teste-supervisor' },
      },
      statuses: config(['Em Análise', 'Implantado', 'Desistiu']),
      leadStatuses: config(['Disponível', 'Em Atendimento', 'Em Negociação', 'Perfil Inválido', 'Convertido']),
      pracas: config(['SP', 'RJ']),
      administradoras: config(['TESTE Admin']),
      acomodacoes: config(['Enfermaria']),
      coparticipacoes: config(['Parcial']),
      modalidades: config(['PME']),
      fontesVenda: config(['Tráfego pago']),
      pessoas: {
        'teste-vendedor-a': { nome: 'TESTE Vendedor A', userId: ORG, organizationId: ORG },
        'teste-vendedor-b': { nome: 'TESTE Vendedor B', userId: ORG, organizationId: ORG },
        'teste-supervisor': { nome: 'TESTE Supervisor', userId: ORG, organizationId: ORG },
      },
      filtrosSalvos: {},
      configuracoes: {},
      audit_events: {},
      lixeira: {},
    },
    configEquipe: { autoAssignEnabled: false, memberUids: [] },
    invites: [],
    propostas: {
      // token fictício de 32 chars (formato do link público)
      'TESTEtoken0000000000000000000001': {
        html: '<div class="prop-pagina"><h1>Proposta TESTE</h1><p>TESTE Lead A — valor fictício R$ 100,00</p></div>',
        resumo: { clienteNome: 'TESTE Lead A', expiraEm: '2027-01-31T00:00:00.000Z', validadeDias: 30, aceitou: false },
      },
      'TESTEtokenExpirado00000000000002': { expirada: true },
    },
    chamadasApi: [], // log p/ assertivas (action + uid), sem segredo
  };
}

const porEmail = (email) => USUARIOS.find((u) => u.email === email);

module.exports = { ORG, ORG_OUTRA, SENHA, USUARIOS, criarEstado, porEmail };
