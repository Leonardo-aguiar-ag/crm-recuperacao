import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

function carregarModulo() {
  const codigo = fs.readFileSync(new URL('../modules/crm-whatsapp-atendimento.js', import.meta.url), 'utf8');
  const sandbox = { console, setTimeout, crypto: globalThis.crypto };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(codigo, sandbox);
  return sandbox.crmWhatsAppAtendimento;
}

const api = carregarModulo();
const cadastrados = [
  { id: 'principal', nome: 'Principal', numero: '5511934152666' },
  { id: 'vendas', nome: 'Vendas', numero: '5511926923328' },
  { id: 'cnpj', nome: 'CNPJ', numero: '5511942876740' },
];

test('normaliza, valida e formata WhatsApp brasileiro', () => {
  assert.equal(api.normalizarNumero('(11) 93415-2666'), '5511934152666');
  assert.equal(api.normalizarNumero('+55 11 92692-3328'), '5511926923328');
  assert.equal(api.formatarNumero('11934152666'), '+55 (11) 93415-2666');
  assert.equal(api.validarNumero('(11) 4002-8922').ok, true); // fixo empresarial
  for (const invalido of ['', '123', '(00) 93415-2666', '(11) 83415-2666', '(11) 99999-9999', '5511934152666123']) {
    assert.equal(api.validarNumero(invalido).ok, false, invalido);
  }
});

test('cadastro exige apelido e bloqueia número duplicado, liberando a própria edição', () => {
  assert.equal(api.validarCadastro('', '(11) 93415-2666', cadastrados).ok, false);
  assert.equal(api.validarCadastro('Outro', '(11) 93415-2666', cadastrados).ok, false);
  assert.equal(api.validarCadastro('Principal editado', '(11) 93415-2666', cadastrados, 'principal').ok, true);
  assert.deepEqual(
    JSON.parse(JSON.stringify(api.validarCadastro('  Vendas  ', '(11) 90000-1234', cadastrados))),
    { ok: true, nome: 'Vendas', numero: '5511900001234' },
  );
});

test('ranking conta clientes, propostas, interações, implantadas e valor sem inventar', () => {
  const clientes = [
    {
      data: '2026-12-10', praca: 'São Paulo', numeroProposta: '1', status: 'Implantado', valorComDescontoNum: 300,
      whatsappAtendimentoId: 'principal', whatsappAtendimentoNome: 'Principal', whatsappAtendimentoNumero: '5511934152666',
      interacoes: [
        { tipo: 'WhatsApp', desc: 'oi' },
        { tipo: 'WhatsApp', desc: 'outro número', whatsappAtendimentoId: 'vendas', whatsappAtendimentoNome: 'Vendas', whatsappAtendimentoNumero: '5511926923328' },
        { tipo: 'Telefone', desc: 'não conta' },
      ],
    },
    {
      data: '2026-12-11', praca: 'São Paulo', numeroProposta: '2', status: 'Em Análise', valorComDescontoNum: 200,
      whatsappAtendimentoId: 'principal', whatsappAtendimentoNome: 'Principal', whatsappAtendimentoNumero: '5511934152666', interacoes: [],
    },
    {
      data: '2026-12-12', praca: 'Rio de Janeiro', numeroProposta: '3', status: 'Implantado', valorComDescontoNum: 500,
      whatsappAtendimentoId: 'vendas', whatsappAtendimentoNome: 'Vendas', whatsappAtendimentoNumero: '5511926923328', interacoes: [],
    },
    { data: '2026-12-12', praca: 'São Paulo', numeroProposta: '', status: 'Em Análise', valorComDescontoNum: 100, interacoes: [] },
  ];
  const ranking = api.calcularRanking(clientes, cadastrados, {
    janela: { periodo: 'mes', startDate: '2026-12-01', endDate: '2026-12-16' },
    praca: 'São Paulo',
  });
  assert.equal(ranking.totalClientes, 3);
  assert.equal(ranking.totalVinculados, 2);
  const principal = ranking.itens.find(x => x.id === 'principal');
  const vendas = ranking.itens.find(x => x.id === 'vendas');
  const cnpj = ranking.itens.find(x => x.id === 'cnpj');
  const sem = ranking.itens.at(-1);
  assert.equal(ranking.itens[0].id, 'principal');
  assert.deepEqual(
    [principal.clientes, principal.propostas, principal.interacoesWhatsApp, principal.implantadas, principal.valorImplantado, principal.participacao],
    [2, 2, 1, 1, 300, 100],
  );
  assert.equal(vendas.clientes, 0); // cliente do RJ fora da praça
  assert.equal(vendas.interacoesWhatsApp, 1); // interação vinculada ao 3328
  assert.equal(cnpj.clientes, 0); // cadastrado aparece mesmo zerado
  assert.equal(sem.semVinculo, true);
  assert.equal(sem.clientes, 1);
});

test('ranking respeita período e preserva histórico de número removido', () => {
  const clientes = [
    {
      data: '2026-11-20', numeroProposta: 'old', status: 'Implantado', valorComDescontoNum: 900,
      whatsappAtendimentoId: 'removido', whatsappAtendimentoNome: 'Antigo', whatsappAtendimentoNumero: '5511988887777',
    },
    {
      data: '2026-12-05', numeroProposta: 'new', status: 'Implantado', valorComDescontoNum: 100,
      whatsappAtendimentoId: 'removido', whatsappAtendimentoNome: 'Antigo', whatsappAtendimentoNumero: '5511988887777',
    },
  ];
  const dezembro = api.calcularRanking(clientes, cadastrados, {
    janela: { periodo: 'mes', startDate: '2026-12-01', endDate: '2026-12-16' },
  });
  const historico = dezembro.itens.find(x => x.nome === 'Antigo');
  assert.equal(historico.clientes, 1);
  assert.equal(historico.cadastrado, false);
  assert.equal(historico.numeroFormatado, '+55 (11) 98888-7777');
  const todos = api.calcularRanking(clientes, cadastrados, { janela: { periodo: 'todos' } });
  assert.equal(todos.itens.find(x => x.nome === 'Antigo').clientes, 2);
});

test('filtro da lista reconhece id, número histórico e sem vínculo', () => {
  const cliente = { whatsappAtendimentoNumero: '5511934152666' };
  // Sem cadastro carregado no módulo puro, id histórico ainda casa pelo snapshot.
  assert.equal(api.matchesFilter({ whatsappAtendimentoId: 'principal' }, 'principal'), true);
  assert.equal(api.matchesFilter(cliente, 'SEM_VINCULO'), false);
  assert.equal(api.matchesFilter({}, 'SEM_VINCULO'), true);
  assert.equal(api.matchesFilter(cliente, 'ALL'), true);
});

test('HTML liga perfil, ficha, interações, lista, filtro e dashboard', () => {
  const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  for (const id of [
    'novoWhatsAppAtendimentoNome', 'novoWhatsAppAtendimentoNumero', 'crmWhatsAppsAtendimentoList',
    'btnSalvarWhatsAppAtendimento', 'btnCancelarWhatsAppAtendimento',
    'cWhatsAppAtendimento', 'interacaoWhatsAppAtendimento', 'filterWhatsAppAtendimento',
    'rankingWhatsAppAtendimento', 'rankingWhatsAppPeriodo',
  ]) assert.ok(html.includes(`id="${id}"`), id);
  assert.match(html, /Meus WhatsApps de atendimento/);
  assert.match(html, /WhatsApp usado no atendimento/);
  assert.match(html, /Ranking por WhatsApp de atendimento/);
  assert.match(html, /whatsappAtendimentoId:window\._crmWhatsAppSaveHook/);
  assert.match(html, /whatsappAtendimentoNome:window\._crmWhatsAppSaveHook/);
  assert.match(html, /whatsappAtendimentoNumero:window\._crmWhatsAppSaveHook/);
  assert.match(html, /crmRenderWhatsAppAtendimento\?\.\(c\)/);
  assert.match(html, /crmResetWhatsAppAtendimento/);
  assert.match(html, /crmWhatsAppBadge/);
  assert.match(html, /crmMatchesWhatsAppAtendimento/);
  assert.match(html, /crm-whatsapp-atendimento\.js\?v=20261218-seletor/);
});

test('persistência é owner-only, uma leitura cacheada e sem polling', () => {
  const modulo = fs.readFileSync(new URL('../modules/crm-whatsapp-atendimento.js', import.meta.url), 'utf8');
  assert.match(modulo, /configuracoes'\)\.doc\(uid\(\) \+ '_whatsapps_atendimento'\)/);
  assert.match(modulo, /state\.loadedFor === uid\(\)/);
  assert.match(modulo, /userId: uid\(\)/);
  assert.match(modulo, /organizationId: organizationId/);
  assert.doesNotMatch(modulo, /setInterval|onSnapshot/);
  assert.match(modulo, /NÃO serão apagados nem alterados/);
  const rules = fs.readFileSync(new URL('../firebase/firestore.rules', import.meta.url), 'utf8');
  assert.match(rules, /match \/\{collection\}\/\{id\}[\s\S]*allow read: if genericCollection\(collection\)\s*&& canReadGeneric\(resource\.data\)/);
  assert.match(rules, /function canReadGeneric\(data\) \{\s*return isActiveMember\(\)/);
});


test('seletor de abertura: cadastrados primeiro, padrões 2666/6740 sem duplicar, pessoal só se cadastrado', () => {
  const semCadastro = api.opcoesAbertura([]);
  assert.deepEqual(JSON.parse(JSON.stringify(semCadastro.map(x => x.numero))), ['5511934152666', '5511942876740']);
  const comPessoal = api.opcoesAbertura([
    { id: 'pessoal', nome: 'Pessoal', numero: '558591833692' },
    { id: 'principal', nome: 'Principal', numero: '5511934152666' },
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(comPessoal.map(x => x.numero))), ['558591833692', '5511934152666', '5511942876740']);
  assert.equal(comPessoal.filter(x => x.numero === '5511934152666').length, 1);
  assert.equal(comPessoal[1].nome, 'Principal');
});

test('saudação sem nome não vira Olá Sem', () => {
  for (const nome of ['', ' ', 'Sem nome', 'sem nome', 'Sem Nome', 'Sem', null, undefined]) {
    assert.equal(api.saudacao(nome), 'Olá, tudo bem?', String(nome));
  }
  assert.equal(api.saudacao('Maria Silva'), 'Olá Maria, tudo bem?');
});

test('link abre WhatsApp Web direto e janela é nomeada por remetente', () => {
  assert.equal(
    api.linkConversa('(11) 96477-8885', api.saudacao('Sem nome')),
    'painel-multisessao://conversa?phone=5511964778885&text=Ol%C3%A1%2C%20tudo%20bem%3F',
  );
  assert.equal(api.linkConversa('123', 'oi'), '');
  assert.equal(api.nomeJanela({ numero: '5511934152666' }), 'crm-whatsapp-5511934152666');
  assert.notEqual(api.nomeJanela({ numero: '5511934152666' }), api.nomeJanela({ numero: '5511942876740' }));
});

test('link do CRM abre o Painel Multi-sessão com phone/text/nome', () => {
  assert.equal(
    api.linkPainel({ telefone: '+55 11 96477-8885', nome: 'Sem nome' }),
    'painel-multisessao://conversa?phone=5511964778885&text=Ol%C3%A1%2C%20tudo%20bem%3F',
  );
  assert.match(api.linkPainel({ telefone: '11964778885', nome: 'Maria Silva' }), /nome=Maria%20Silva/);
  assert.equal(api.linkPainel({ telefone: '123' }), '');
});

test('HTML e ficha abrem o painel em vez de api.whatsapp/wa.me', () => {
  const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const integracoes = fs.readFileSync(new URL('../modules/crm-integracoes.js', import.meta.url), 'utf8');
  assert.match(html, /crmAbrirSeletorWhatsApp\(\{telefone:l\.telefone,nome:l\.nome/);
  assert.match(integracoes, /crmAbrirSeletorWhatsApp/);
  assert.doesNotMatch(html, /api\.whatsapp\.com|https:\/\/wa\.me/);
  assert.doesNotMatch(integracoes, /api\.whatsapp\.com|https:\/\/wa\.me/);
});
