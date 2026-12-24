import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

// Busca rapida por telefone (23/12/2026): colar/digitar com ou sem DDI 55,
// DDD, mascara, espacos, hifen e 9o digito acha o lead; resultado nao
// expoe CPF/e-mail; a base buscada e a ja escopada pelo papel (local) e a
// remota continua restrita ao dono da organizacao.

const modulo = fs.readFileSync(new URL('../modules/crm-global-search.js', import.meta.url), 'utf8');
const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');

function carregarBusca({ leads = [], clients = [], tarefas = [] } = {}) {
  const window = { leadsData: leads, clients, tarefas };
  const document = { getElementById: () => null };
  vm.runInNewContext(modulo, { window, document, setTimeout: () => 0, clearTimeout() {} });
  return window.crmGlobalSearch;
}

const leadExemplo = {
  id: 'lead1', nome: 'Maria Exemplo', telefone: '+5511934152666',
  telefoneNormalizado: '+5511934152666', email: 'maria@exemplo.com',
  cpf: '12345678901', cidade: 'São Paulo', status: 'Em Negociação'
};
const outroLead = {
  id: 'lead2', nome: 'João Exemplo', telefone: '(21) 3456-7890',
  email: 'joao@exemplo.com', cpf: '98765432100', cidade: 'Rio de Janeiro',
  status: 'Em Atendimento'
};

test('telefone canonico corta DDI 55 mas nao confunde DDD 55', () => {
  const busca = carregarBusca();
  assert.equal(busca.telefoneCanonico('+55 11 93415-2666'), '11934152666');
  assert.equal(busca.telefoneCanonico('5511934152666'), '11934152666');
  assert.equal(busca.telefoneCanonico('(11) 93415-2666'), '11934152666');
  assert.equal(busca.telefoneCanonico('11 3415-2666'), '1134152666');
  assert.equal(busca.telefoneCanonico('(55) 99999-1234'), '55999991234'); // DDD 55
  assert.equal(busca.telefoneCanonico('93415-2666'), ''); // sem DDD nao e canonico
  assert.equal(busca.formatarTelefone('+5511934152666'), '(11) 93415-2666');
  assert.equal(busca.formatarTelefone('2134567890'), '(21) 3456-7890');
});

test('variantes com/sem 9o digito, sem inventar 9 em fixo', () => {
  const busca = carregarBusca();
  assert.deepEqual(new Set([...busca.variantesTelefone('11934152666')]),
    new Set(['11934152666', '1134152666']));
  assert.deepEqual(new Set([...busca.variantesTelefone('1187654321')]),
    new Set(['1187654321', '11987654321']));
  assert.deepEqual([...busca.variantesTelefone('2134567890')], ['2134567890']); // fixo
});

test('busca local acha o lead em todos os formatos colados', () => {
  const busca = carregarBusca({ leads: [leadExemplo, outroLead] });
  const formatos = [
    '+55 11 93415-2666', '5511934152666', '(11) 93415-2666', '11934152666',
    '11 93415 2666', '11 3415-2666', '1134152666', '+55 (11) 3415-2666',
    '93415-2666', '3415-2666' // sem DDD
  ];
  for (const formato of formatos) {
    const resultados = busca.buscarLocal(formato);
    assert.equal(resultados.length, 1, formato);
    assert.equal(resultados[0].leadId, 'lead1', formato);
    assert.ok(resultados[0].score >= 95, formato);
  }
});

test('telefone gravado sem 9 e sem DDI casa com consulta completa', () => {
  const busca = carregarBusca({
    leads: [{ id: 'l9', nome: 'Ana Exemplo', telefone: '11 8765-4321', status: 'Novo' }]
  });
  for (const formato of ['+55 11 98765-4321', '(11) 98765-4321', '11987654321', '98765-4321']) {
    const resultados = busca.buscarLocal(formato);
    assert.equal(resultados.length, 1, formato);
    assert.equal(resultados[0].leadId, 'l9', formato);
  }
});

test('numero completo nao gera falso positivo por substring nem por CPF', () => {
  const busca = carregarBusca({ leads: [leadExemplo, outroLead] });
  // Outro DDD com mesmo assinante nao casa.
  assert.equal(busca.buscarLocal('(21) 93415-2666').length, 0);
  // Digitos do telefone dentro de outro campo nao casam numero completo.
  const busca2 = carregarBusca({
    leads: [{ id: 'lx', nome: 'Obs 11934152666', telefone: '(31) 98888-7777', status: 'Novo' }]
  });
  assert.equal(busca2.buscarLocal('11934152666').length, 0);
  // Fixo nao casa com 9 inventado.
  assert.equal(busca.buscarLocal('(21) 93456-7890').length, 0);
});

test('dois leads com mesmo telefone: lista os dois p/ escolher', () => {
  const busca = carregarBusca({
    leads: [leadExemplo, { ...leadExemplo, id: 'lead3', nome: 'Maria Duplicada' }]
  });
  const resultados = busca.buscarLocal('+55 11 93415-2666');
  assert.equal(resultados.length, 2);
});

test('resultado nao expoe CPF nem e-mail', () => {
  const busca = carregarBusca({
    leads: [leadExemplo],
    clients: [{
      id: 'c1', nomeTitular: 'Cliente Exemplo', telefoneTitular: '+5511934152666',
      cpfTitular: '12345678901', emailTitular: 'cliente@exemplo.com',
      numeroProposta: 'PROP-1', status: 'Implantado'
    }]
  });
  for (const termo of ['11934152666', 'Maria', 'Cliente']) {
    for (const resultado of busca.buscarLocal(termo)) {
      assert.ok(!resultado.subtitle.includes('12345678901'), termo);
      assert.ok(!resultado.subtitle.includes('@exemplo.com'), termo);
    }
  }
  const lead = busca.buscarLocal('11934152666').find(r => r.leadId === 'lead1');
  assert.match(lead.subtitle, /\(11\) 93415-2666/);
  assert.match(lead.subtitle, /Em Negociação/);
});

test('nome parcial continua funcionando (bonus)', () => {
  const busca = carregarBusca({ leads: [leadExemplo, outroLead] });
  assert.equal(busca.buscarLocal('maria')[0].leadId, 'lead1');
  assert.equal(busca.buscarLocal('joao')[0].leadId, 'lead2'); // sem acento
});

test('classificacao remota: 11 digitos puros e telefone, CPF so formatado', () => {
  const busca = carregarBusca();
  assert.equal(busca.classifyRemoteTerm('11934152666'), 'telefone');
  assert.equal(busca.classifyRemoteTerm('+55 11 93415-2666'), 'telefone');
  assert.equal(busca.classifyRemoteTerm('123.456.789-01'), 'cpf');
  assert.equal(busca.normalizeRemoteTerm('+55 11 93415-2666', 'telefone'), '11934152666');
});

test('prefixos remotos cobrem com/sem 55 e com/sem 9; sem DDD fica local', () => {
  const busca = carregarBusca();
  assert.deepEqual(new Set([...busca.prefixosTelefone('+55 11 93415-2666')]),
    new Set(['11934152666', '5511934152666', '1134152666', '551134152666']));
  assert.equal(busca.prefixosTelefone('93415-2666').length, 0);
});

test('isolamento: busca local so enxerga a base escopada do papel', () => {
  // Vendedor: leadsData ja vem filtrado pelo servidor; lead de outro
  // vendedor simplesmente nao esta na base e nao aparece.
  const buscaVendedor = carregarBusca({ leads: [outroLead] });
  assert.equal(buscaVendedor.buscarLocal('11934152666').length, 0);
  // Pendente/bloqueado: base vazia, nada aparece.
  const buscaPendente = carregarBusca({ leads: [], clients: [] });
  assert.equal(buscaPendente.buscarLocal('11934152666').length, 0);
  // Remota continua restrita ao dono (nao-dono usa so a base escopada).
  assert.match(modulo, /if \(!ehDono\)/);
  assert.match(modulo, /where\('userId', '==', user\.uid\)/);
});

test('colar telefone completo abre a ficha se for unico', () => {
  assert.match(modulo, /addEventListener\('paste'/);
  assert.match(modulo, /abrirSeUnico: true/);
  assert.match(modulo, /exatos\.length === 1/);
});

test('filtro de leads casa telefone normalizado', () => {
  const inicio = html.indexOf('/* LEADS FILTROS INICIO */');
  const fim = html.indexOf('/* LEADS FILTROS FIM */');
  const ctx = {};
  vm.createContext(ctx);
  vm.runInContext(html.slice(inicio, fim) + '\n;this.api={_leadFiltroMatch};', ctx);
  const base = {
    busca: '', codigo: '', status: '', modalidade: '', praca: '', admin: '',
    dataIni: '', dataFim: '', ultimoContatoDias: '', etiqueta: '', meus: false
  };
  const contexto = { cliente: null, origem: { categoria: 'x', texto: '' }, coluna: '', uid: 'u1', hoje: new Date() };
  const lead = { id: 'l1', nome: 'Maria', telefone: '(11) 93415-2666', status: 'Novo' };
  for (const busca of ['+55 11 93415-2666', '5511934152666', '11 3415-2666', '(11) 93415-2666']) {
    assert.equal(ctx.api._leadFiltroMatch(lead, { ...base, busca }, contexto), true, busca);
  }
  assert.equal(ctx.api._leadFiltroMatch(lead, { ...base, busca: '(21) 93415-2666' }, contexto), false);
});

test('campo global anuncia busca por telefone e modulo com cache-bust novo', () => {
  assert.match(html, /placeholder="🔍 Buscar por telefone, nome, lead\.\.\. \(Atalho: \/ ou Ctrl\+K\)"/);
  assert.match(html, /crm-global-search\.js\?v=20261224-telefone-internacional/);
  assert.match(html, /placeholder="Telefone \(com ou sem DDD\), nome, CPF, proposta\.\.\."/);
});
