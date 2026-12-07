import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../modules/crm-parcelas.js', import.meta.url), 'utf8');

// Carrega o módulo (script clássico de navegador) num contexto vm, sem executar
// nada do resto do app. Os globais `clients`/`pessoas` são definidos no sandbox,
// como acontece no navegador (o index.html os declara com `let`).
function loadModule({ clients = [], pessoas = [], getValorEfetivo } = {}) {
  const sandbox = { console, setTimeout, clearTimeout };
  sandbox.window = sandbox;
  sandbox.document = {
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: () => ({ style: {}, classList: { add() {} }, setAttribute() {}, appendChild() {}, addEventListener() {} })
  };
  sandbox.clients = clients;
  sandbox.pessoas = pessoas;
  if (getValorEfetivo) sandbox._getValorEfetivo = getValorEfetivo;
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox, { filename: 'crm-parcelas.js' });
  return sandbox.crmParcelas;
}

// Valores vindos do contexto vm têm protótipos de outro realm e falham no
// deepStrictEqual; normaliza via JSON antes de comparar objetos/arrays.
const plain = v => JSON.parse(JSON.stringify(v));

const pago = data => ({ data, valor: 100, forma: 'Boleto', status: 'Pago', obs: '' });
const pendente = data => ({ data, valor: 100, forma: 'Boleto', status: 'Pendente', obs: '' });

function cliente(over = {}) {
  return {
    id: over.id || 'c1',
    nomeTitular: over.nomeTitular || 'Cliente Teste',
    numeroProposta: over.numeroProposta || 'P1',
    data: over.data || '2026-08-15',
    qtdVidas: over.qtdVidas ?? 1,
    status: over.status || 'Implantado',
    valorComDesconto: over.valorComDesconto ?? 100,
    pagamentos: over.pagamentos || [],
    vendedorId: over.vendedorId || 'v1',
    codigo: over.codigo || 'LEO',
    ...over
  };
}

describe('helpers de mês', () => {
  const m = loadModule();

  it('monthKey extrai YYYY-MM de uma data', () => {
    assert.equal(m.monthKey('2026-11-05'), '2026-11');
    assert.equal(m.monthKey('2026-11'), '2026-11');
    assert.equal(m.monthKey(''), '');
    assert.equal(m.monthKey(null), '');
  });

  it('addMonths atravessa a virada do ano', () => {
    assert.equal(m.addMonths('2026-12', 1), '2027-01');
    assert.equal(m.addMonths('2026-01', -1), '2025-12');
    assert.equal(m.addMonths('2026-11', -2), '2026-09');
    assert.equal(m.addMonths('2026-11', 4), '2027-03');
  });

  it('monthLabel formata em pt-BR curto', () => {
    assert.equal(m.monthLabel('2026-11'), 'nov/2026');
    assert.equal(m.monthLabel('2026-01'), 'jan/2026');
    assert.equal(m.monthLabel(''), '—');
  });

  it('monthDiff conta meses entre dois YYYY-MM', () => {
    assert.equal(m.monthDiff('2026-08', '2026-11'), 3);
    assert.equal(m.monthDiff('2026-11', '2026-08'), -3);
    assert.equal(m.monthDiff('2026-11', '2026-11'), 0);
  });
});

describe('Painel 1 — calcularConfirmacao', () => {
  const m = loadModule();
  const clientes = [
    cliente({ id: 'c1', nomeTitular: 'A', data: '2026-10-10', qtdVidas: 2, pagamentos: [pago('2026-11-05')] }),
    cliente({ id: 'c2', nomeTitular: 'B', data: '2026-10-12', qtdVidas: 1, pagamentos: [] }),
    cliente({ id: 'c3', nomeTitular: 'C', data: '2026-09-08', qtdVidas: 3, pagamentos: [pago('2026-11-10')] }),
    cliente({ id: 'c4', nomeTitular: 'D', data: '2026-08-20', qtdVidas: 1, pagamentos: [pago('2026-10-20')] }),
    cliente({ id: 'c5', nomeTitular: 'E', data: '2026-07-05', qtdVidas: 2, status: 'Desistiu', pagamentos: [pago('2026-11-01')] }),
    cliente({ id: 'c6', nomeTitular: 'F', data: '2026-07-15', qtdVidas: 1, pagamentos: [pendente('2026-11-03')] }),
    cliente({ id: 'c7', nomeTitular: 'G', data: '2026-06-01', qtdVidas: 5, pagamentos: [pago('2026-11-02')] })
  ];

  it('calcula coortes 1ª–4ª em vidas na competência 2026-11', () => {
    const r = m.calcularConfirmacao(clientes, '2026-11', 10);
    assert.deepEqual(plain(r.linhas[0]), { parcela: 1, coorte: '2026-10', vendidas: 3, confirmadas: 2, semConfirmar: 1, pct: 2 / 3 * 100 });
    assert.deepEqual(plain(r.linhas[1]), { parcela: 2, coorte: '2026-09', vendidas: 3, confirmadas: 3, semConfirmar: 0, pct: 100 });
    assert.deepEqual(plain(r.linhas[2]), { parcela: 3, coorte: '2026-08', vendidas: 1, confirmadas: 0, semConfirmar: 1, pct: 0 });
    assert.deepEqual(plain(r.linhas[3]), { parcela: 4, coorte: '2026-07', vendidas: 1, confirmadas: 0, semConfirmar: 1, pct: 0 });
    assert.equal(r.totalVendidas, 8);
    assert.equal(r.totalConfirmadas, 5);
    assert.equal(r.totalSemConfirmar, 3);
    assert.equal(r.pctTotal, 62.5);
  });

  it('exclui Desistiu/Perdido e vendas fora das coortes 1ª–4ª', () => {
    const r = m.calcularConfirmacao(clientes, '2026-11', 10);
    // c5 (Desistiu, 2 vidas) não entra na 4ª; c7 (venda de jun/2026) não entra em nenhuma linha.
    assert.equal(r.linhas[3].vendidas, 1);
    assert.equal(r.totalVendidas, 8);
  });

  it('pagamento fora do mês da competência não confirma', () => {
    const r = m.calcularConfirmacao(clientes, '2026-11', 10);
    assert.equal(r.linhas[2].confirmadas, 0); // c4 pagou em out/2026, não em nov/2026
  });

  it('pagamento Pendente não confirma', () => {
    const r = m.calcularConfirmacao(clientes, '2026-11', 10);
    assert.equal(r.linhas[3].confirmadas, 0); // c6 só tem Pendente
  });

  it('Faltam e Meta ✓ sobre o total', () => {
    assert.deepEqual(
      (({ faltam, metaBatida }) => ({ faltam, metaBatida }))(m.calcularConfirmacao(clientes, '2026-11', 10)),
      { faltam: 5, metaBatida: false }
    );
    assert.deepEqual(
      (({ faltam, metaBatida }) => ({ faltam, metaBatida }))(m.calcularConfirmacao(clientes, '2026-11', 5)),
      { faltam: 0, metaBatida: true }
    );
    assert.deepEqual(
      (({ faltam, metaBatida }) => ({ faltam, metaBatida }))(m.calcularConfirmacao(clientes, '2026-11', 0)),
      { faltam: null, metaBatida: false }
    );
  });

  it('competência sem vendas retorna zeros e pct null', () => {
    const r = m.calcularConfirmacao(clientes, '2026-01', 10);
    assert.equal(r.totalVendidas, 0);
    assert.equal(r.pctTotal, null);
    assert.ok(r.linhas.every(l => l.pct === null));
  });
});

describe('Painel 2 — calcularClassificacao', () => {
  const pessoas = [
    { id: 'v1', codigo: 'LEO', nome: 'Leonardo', metaVendas: 10 },
    { id: 'v2', codigo: 'FEL', nome: 'Felipe', metaVendas: 4 }
  ];
  const clientes = [
    cliente({ id: 'a', nomeTitular: 'Ana', data: '2026-08-10', qtdVidas: 2, valorComDesconto: 200, pagamentos: [pago('2026-09-05'), pago('2026-10-05'), pago('2026-11-05')] }),
    cliente({ id: 'b', nomeTitular: 'Bruno', data: '2026-08-12', qtdVidas: 1, valorComDesconto: 100, pagamentos: [pago('2026-09-06'), pago('2026-10-06')] }),
    cliente({ id: 'c', nomeTitular: 'Carlos', data: '2026-09-15', qtdVidas: 1, valorComDesconto: 300, pagamentos: [pago('2026-10-07')] }),
    cliente({ id: 'd', nomeTitular: 'Diego', data: '2026-09-20', qtdVidas: 1, valorComDesconto: 400, pagamentos: [] }),
    cliente({ id: 'e', nomeTitular: 'Elisa', data: '2026-06-10', qtdVidas: 1, valorComDesconto: 500, pagamentos: [pago('2026-07-05'), pago('2026-08-05'), pago('2026-09-05')] }),
    cliente({ id: 'f', nomeTitular: 'Fernanda', data: '2026-10-05', qtdVidas: 1, valorComDesconto: 100, pagamentos: [] }),
    cliente({ id: 'g', nomeTitular: 'Gustavo', data: '2026-11-02', qtdVidas: 1, valorComDesconto: 100, pagamentos: [] }),
    cliente({ id: 'h', nomeTitular: 'Helena', data: '2026-08-10', qtdVidas: 1, status: 'Desistiu', pagamentos: [] })
  ];

  it('classifica cada cliente no mês 2026-11', () => {
    const m = loadModule();
    const r = m.calcularClassificacao(clientes, pessoas, '2026-11', { comissaoPct: 5, horizonte: 3 });
    const porId = Object.fromEntries(r.linhas.map(l => [l.id, l]));
    assert.equal(r.linhas.length, 6); // Gustavo (venda no mês) e Helena (Desistiu) ficam fora
    assert.equal(porId.a.classificacao, 'Completo');
    assert.equal(porId.b.classificacao, 'Atenção');
    assert.equal(porId.c.classificacao, 'Atenção');
    assert.equal(porId.d.classificacao, 'Inadimplente');
    assert.equal(porId.e.classificacao, 'Completo'); // precedência: 1ª–3ª pagas, mesmo devendo 4ª e 5ª
    assert.equal(porId.f.classificacao, 'Atenção');
    assert.deepEqual(plain(r.contagem), { Inadimplente: 1, 'Atenção': 3, 'Em dia': 0, Completo: 2 });
  });

  it('ordena por prioridade (Inadimplente, Atenção, Em dia, Completo) e nome', () => {
    const m = loadModule();
    const r = m.calcularClassificacao(clientes, pessoas, '2026-11', { comissaoPct: 5, horizonte: 3 });
    assert.deepEqual(plain(r.linhas.map(l => l.id)), ['d', 'b', 'c', 'f', 'a', 'e']);
  });

  it('calcula última parcela e faltando', () => {
    const m = loadModule();
    const r = m.calcularClassificacao(clientes, pessoas, '2026-11', { comissaoPct: 5, horizonte: 3 });
    const porId = Object.fromEntries(r.linhas.map(l => [l.id, l]));
    assert.deepEqual(plain(porId.a.ultimaParcela), { parcela: 3, mes: '2026-11' });
    assert.deepEqual(plain(porId.a.faltando), []);
    assert.deepEqual(plain(porId.b.ultimaParcela), { parcela: 2, mes: '2026-10' });
    assert.deepEqual(plain(porId.b.faltando), [{ parcela: 3, mes: '2026-11' }]);
    assert.deepEqual(plain(porId.d.ultimaParcela), null);
    assert.deepEqual(plain(porId.d.faltando), [{ parcela: 1, mes: '2026-10' }, { parcela: 2, mes: '2026-11' }]);
    assert.deepEqual(plain(porId.e.faltando), [{ parcela: 4, mes: '2026-10' }, { parcela: 5, mes: '2026-11' }]);
  });

  it('calcula comissão perdida (horizonte 3, 5%)', () => {
    const m = loadModule();
    const r = m.calcularClassificacao(clientes, pessoas, '2026-11', { comissaoPct: 5, horizonte: 3 });
    const porId = Object.fromEntries(r.linhas.map(l => [l.id, l]));
    assert.equal(porId.a.comissaoPerdida, 0);
    assert.equal(porId.b.comissaoPerdida, 5); // só a 3ª faltando: 1 × 100 × 5%
    assert.equal(porId.c.comissaoPerdida, 15); // só a 2ª faltando: 1 × 300 × 5%
    assert.equal(porId.d.comissaoPerdida, 40); // 1ª e 2ª faltando: 2 × 400 × 5%
    assert.equal(porId.e.comissaoPerdida, 0); // 1ª–3ª pagas
    assert.equal(porId.f.comissaoPerdida, 5); // 1ª faltando: 1 × 100 × 5%
  });

  it('horizonte 1: só a 1ª parcela conta na comissão perdida', () => {
    const m = loadModule();
    const r = m.calcularClassificacao(clientes, pessoas, '2026-11', { comissaoPct: 5, horizonte: 1 });
    const porId = Object.fromEntries(r.linhas.map(l => [l.id, l]));
    assert.equal(porId.b.comissaoPerdida, 0); // 1ª paga
    assert.equal(porId.d.comissaoPerdida, 20); // só a 1ª: 1 × 400 × 5%
  });

  it('taxa de inadimplência usa denominador de entradas até M−2', () => {
    const m = loadModule();
    const r = m.calcularClassificacao(clientes, pessoas, '2026-11', { comissaoPct: 5, horizonte: 3 });
    assert.equal(r.denominador, 5); // Ana, Bruno, Carlos, Diego, Elisa (entrada até set/2026)
    assert.equal(r.inadimplentesDenominador, 1); // só Diego
    assert.equal(r.taxaInadimplencia, 20);
  });

  it('analisarCliente retorna null sem data de venda ou sem parcela vencida', () => {
    const m = loadModule();
    assert.equal(m.analisarCliente(cliente({ data: '' }), '2026-11', {}), null);
    assert.equal(m.analisarCliente(cliente({ data: '2026-11-02' }), '2026-11', {}), null);
    assert.equal(m.analisarCliente(cliente({ data: '2026-12-01' }), '2026-11', {}), null);
  });

  it('defaultMetaVidas soma metaVendas dos vendedores', () => {
    const m = loadModule();
    assert.equal(m.defaultMetaVidas(pessoas), 14);
    assert.equal(m.defaultMetaVidas([]), 0);
  });

  it('expõe renderParcelas para a aba Parcelas', () => {
    const m = loadModule();
    assert.equal(typeof m.renderParcelas, 'function');
    assert.equal(typeof m.renderPainelConfirmacao, 'function');
    assert.equal(typeof m.renderPainelClassificacao, 'function');
  });

  it('comissão usa _getValorEfetivo quando disponível', () => {
    const m = loadModule({ getValorEfetivo: c => 1000 });
    const r = m.calcularClassificacao(
      [cliente({ id: 'd', nomeTitular: 'Diego', data: '2026-09-20', valorComDesconto: 400, pagamentos: [] })],
      pessoas, '2026-11', { comissaoPct: 5, horizonte: 1 }
    );
    assert.equal(r.linhas[0].comissaoPerdida, 50); // 1 × 1000 × 5%
  });
});
