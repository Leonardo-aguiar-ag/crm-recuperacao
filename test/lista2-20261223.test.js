import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

// Segunda lista 23/12/2026: arrastar por toque, aviso de lead novo,
// linha do tempo, filtro de campanha no dashboard, exportar filtrados
// sem CPF/e-mail e retorno no card/filtro.

const modulo = fs.readFileSync(new URL('../modules/crm-visual-20261223.js', import.meta.url), 'utf8');
const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const css = fs.readFileSync(new URL('../styles.css', import.meta.url), 'utf8');

function carregarVisual(extra = {}) {
  const window = { ...extra };
  const document = {
    getElementById: () => null,
    querySelectorAll: () => [],
    addEventListener() {}
  };
  vm.runInNewContext(modulo, { window, document, setTimeout, clearTimeout, CSS: { escape: v => v } });
  return window.crmVisual;
}

test('1: arrastar por toque longo mantendo menu Mover como alternativa', () => {
  assert.match(modulo, /ativarArrastarToque/);
  assert.match(modulo, /pointerType === 'mouse'/); // mouse segue HTML5 drag
  assert.match(modulo, /\}, 350\);/); // toque longo nao briga com a rolagem
  assert.match(html, /crmVisual\.ativarArrastarToque\(cont,\(id,coluna\)=>moverLeadColuna\(id,coluna\)\)/);
  assert.match(html, /Mover para…/); // alternativa acessivel continua
  assert.match(css, /\.lead-card-arrastando\{/);
  assert.match(css, /\.lead-col-alvo\{/);
  // Mover usa a mesma regra: status + historico (etiqueta do WhatsApp e
  // fora do CRM; aqui o status do card e a fonte).
  assert.match(html, /async function moverLeadColuna/);
  assert.match(html, /historicoStatus:hist/);
});

test('2: aviso sonoro com silenciar salvo e audio so apos interacao', () => {
  const storage = {};
  const visual = carregarVisual({
    localStorage: {
      getItem: k => storage[k] ?? null,
      setItem: (k, v) => { storage[k] = v; }
    }
  });
  assert.equal(visual.somAtivo(), true);
  assert.equal(visual.tocarAviso(), false); // sem interacao ainda: so visual
  visual.alternarAvisoLeadNovo();
  assert.equal(storage.crmAvisoLeadNovoSom, 'off');
  assert.equal(visual.somAtivo(), false);
  assert.match(html, /id="btnAvisoLeadNovo"/);
  assert.match(html, /crmVisual\.avisarLeadNovo\(novos\)/);
  assert.match(html, /crmVisual\.avisarLeadNovo\(novos,`Lead novo para você/);
  assert.match(css, /\.lead-novo-destaque\{/);
  assert.match(modulo, /usuarioInteragiu/);
});

test('3: linha do tempo com criacao, status, nota, tarefa e proposta', () => {
  const visual = carregarVisual();
  const lead = {
    id: 'l1', nome: 'Maria Exemplo', status: 'Em Negociação',
    abertura: '2026-12-20T10:00:00', obs: 'Pediu retorno à tarde',
    updatedAt: '2026-12-22T11:00:00', dataRetorno: '2026-12-24',
    historicoStatus: [
      { de: null, para: 'Novo', em: '2026-12-20T10:00:00' },
      { de: 'Novo', para: 'Em Atendimento', em: '2026-12-21T09:00:00' },
      { de: 'Em Atendimento', para: 'Em Negociação', em: '2026-12-22T11:00:00', motivo: 'proposta enviada' }
    ]
  };
  const eventos = visual.montarTimelineLead(lead, {
    tarefas: [{ id: 't1', leadId: 'l1', titulo: 'Ligar', tipo: 'Ligação', concluida: false, data: '2026-12-24', createdAt: '2026-12-22T12:00:00' },
      { id: 't2', leadId: 'outro', titulo: 'Não entra', createdAt: '2026-12-22T12:00:00' }],
    clientes: [{ numeroProposta: '123', planoEscolhido: 'Smart Up', status: 'Em análise', data: '2026-12-22', interacoes: [] }]
  });
  const tipos = eventos.map(e => e.tipo);
  for (const tipo of ['criacao', 'status', 'nota', 'tarefa', 'proposta', 'retorno']) {
    assert.ok(tipos.includes(tipo), tipo);
  }
  assert.ok(!eventos.some(e => e.titulo.includes('Não entra')));
  // Ordenado do mais recente para o mais antigo.
  const datas = [...eventos.map(e => e.data)];
  assert.deepEqual(datas, [...datas].sort().reverse());
  assert.match(html, /montarTimelineLead\(l,\{tarefas,clientes:clientesLead\}\)/);
  assert.match(html, /timeline-dia/);
});

test('4: filtro de campanha/origem classifica codigo, Google, site e organico', () => {
  const visual = carregarVisual();
  assert.equal(visual.classificarCampanha({}, 'SM1', ''), 'SM1');
  assert.equal(visual.classificarCampanha({}, 'SITE1', 'Site Hapvida'), 'SITE1');
  assert.equal(visual.classificarCampanha({ origem: 'Google' }, '', 'Google'), 'Google');
  assert.equal(visual.classificarCampanha({ origem: 'Site Hapvida' }, '', ''), 'Site Hapvida');
  assert.equal(visual.classificarCampanha({ origem: 'Indicação' }, '', 'Indicação'), 'Orgânico/sem código');
  assert.match(html, /id="filtroCampanhaDashboard"/);
  for (const opcao of ['SM1', 'OF1', 'LEAD1', 'SITE1', 'Google', 'Orgânico/sem código']) {
    assert.ok(html.includes(`value="${opcao}"`), opcao);
  }
  assert.match(html, /campanhaDash&&window\.crmVisual\)leadsDash=leadsDash\.filter/);
  assert.match(html, /filtroCampanhaDashboard'\)\?\.addEventListener\('change',updateDashboard\)/);
});

test('5: exportar filtrados sem CPF/e-mail, campos exatos reportados', () => {
  const visual = carregarVisual();
  assert.deepEqual([...visual.CAMPOS_EXPORTACAO_LEADS],
    ['nome', 'telefone', 'cidade', 'uf', 'status', 'campanha', 'origem',
      'abertura', 'ultimo_contato', 'data_retorno']);
  const csv = visual.csvLeadsFiltrados([{
    nome: 'Maria "Exemplo"', telefone: '+5511934152666', cidade: 'São Paulo', uf: 'SP',
    status: 'Em Negociação', campanha: 'SM1', origem: 'Tráfego Pago',
    abertura: '2026-12-20', ultimo_contato: '2026-12-22', data_retorno: '2026-12-24',
    cpf: '12345678901', email: 'maria@exemplo.com'
  }]);
  assert.ok(!csv.includes('12345678901'));
  assert.ok(!csv.includes('@exemplo.com'));
  assert.match(csv, /^nome;telefone;cidade;uf;status;campanha;origem;abertura;ultimo_contato;data_retorno/);
  assert.match(csv, /"Maria ""Exemplo"""/);
  assert.match(html, /onclick="exportarLeadsFiltradosCSV\(\)"/);
  assert.match(html, /const filtrados=_leadsFiltrados\(\)/);
});

test('6: retorno hoje/atrasado/futuro, selo no card e filtro do dia', () => {
  const visual = carregarVisual();
  assert.equal(visual.estadoRetorno({ dataRetorno: '2026-12-23' }, '2026-12-23').estado, 'hoje');
  assert.equal(visual.estadoRetorno({ followUpDate: '2026-12-20' }, '2026-12-23').estado, 'atrasado');
  assert.equal(visual.estadoRetorno({ dataRetorno: '2026-12-26' }, '2026-12-23').estado, 'futuro');
  assert.equal(visual.estadoRetorno({}, '2026-12-23'), null);
  assert.match(html, /retorno-selo retorno-\$\{r\.estado\}/);
  assert.match(html, /id="filtroRetornosHoje"/);
  assert.match(html, /Retornos de hoje \(\$\{n\}\)/);
  assert.match(css, /\.retorno-atrasado\{/);
  // Nenhuma mensagem automatica: retorno so marca/destaca/filtra.
  assert.ok(!modulo.includes('contatarWhatsApp'));
});
