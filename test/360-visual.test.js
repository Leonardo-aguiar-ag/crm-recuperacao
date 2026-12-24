import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

// Etapa 1 (visual) da lista 360 — 23/12/2026 + correcao do Leonardo:
// cards e grafico NO TOPO do dashboard; fila e conversao abaixo.

const modulo = fs.readFileSync(new URL('../modules/crm-360-visual.js', import.meta.url), 'utf8');
const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const css = fs.readFileSync(new URL('../styles.css', import.meta.url), 'utf8');

function carregar() {
  const window = { localStorage: { getItem: () => null, setItem: () => {} } };
  const document = {
    body: { classList: { contains: () => false, toggle: () => {} } },
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: () => {},
    readyState: 'complete'
  };
  // init roda no carregamento: sem DOM real ele precisa ser inofensivo.
  window.setInterval = () => 0;
  vm.runInNewContext(modulo, { window, document, setInterval: () => 0, setTimeout });
  return window.crm360Visual;
}

test('dashboard: cards e grafico no topo, fila e conversao abaixo', () => {
  const pos = id => html.indexOf(id);
  assert.ok(pos('dashTotal') > -1 && pos('graficoLeadsDia') > pos('dashTotalLeads'));
  assert.ok(pos('filaPrecisaVoceCard') > pos('graficoVendasMes'), 'fila abaixo do grafico');
  assert.ok(pos('conversaoCampanha') > pos('filaPrecisaVoceCard'), 'conversao abaixo da fila');
  // Nada some: fila, conversao, temperatura e pontuacao continuam.
  assert.match(html, /Precisa de você agora/);
  assert.match(html, /Conversão por campanha\/origem/);
  assert.match(html, /crm-360-visual\.js\?v=20261223-360-visual/);
});

test('item 1: paleta Ctrl/Cmd+K com nome/telefone e acoes, atalhos com guarda', () => {
  const v = carregar();
  assert.match(modulo, /ctrlKey \|\| evento\.metaKey/);
  assert.match(modulo, /buscarLocal/); // nome/telefone na base escopada
  assert.match(modulo, /evento\.key === '\?'/);
  assert.match(modulo, /digitando\(evento\)/);
  assert.match(modulo, /modal\.show/);
  const vendedor = v.acoesPaleta('vendedor', false).map(a => a.id);
  for (const id of ['novo-lead', 'dashboard', 'funil', 'exportar-filtrados', 'atalhos']) {
    assert.ok(vendedor.includes(id), id);
  }
  assert.ok(!vendedor.includes('equipe') && !vendedor.includes('backup') && !vendedor.includes('site-hapvida'));
  const gerente = v.acoesPaleta('gerente', true).map(a => a.id);
  assert.ok(gerente.includes('equipe') && gerente.includes('backup') && gerente.includes('site-hapvida'));
  assert.deepEqual([...v.filtrarAcoes(v.acoesPaleta('vendedor', false), 'exportar').map(a => a.id)],
    ['exportar-filtrados']);
  assert.match(css, /\.crm360-paleta\.show\{display:flex\}/);
});

test('item 2: densidade compacta/confortavel com preferencia salva', () => {
  assert.match(modulo, /crmDensidade/);
  assert.match(modulo, /data-crm360-densidade="compacto"/);
  assert.match(css, /body\.crm-densidade-compacta \.table td/);
  assert.match(css, /body\.crm-densidade-confortavel \.table td/);
  assert.match(modulo, /btnDensidadeTopo/);
});

test('item 3: visoes salvas com nome, por usuario, aplicar/excluir', () => {
  assert.match(modulo, /crmLeadFiltros:\$\{uid\(\)\}/);
  assert.match(modulo, /Salvar visão atual/);
  assert.match(modulo, /aplicarFiltroLeadSalvo/);
  assert.match(modulo, /excluirFiltroLeadSalvo/);
  assert.match(modulo, /retornosHoje/);
  const v = carregar();
  assert.equal(v.resumoVisao({ filtros: { status: 'Em Negociação', codigo: 'SM1', meus: true } }),
    'Em Negociação · SM1 · só meus');
  assert.equal(v.resumoVisao({ filtros: {} }), 'todos os leads');
  assert.match(css, /\.crm360-visao-chip\{/);
});

test('item 4: fonte maior, contraste reforcado salvo, status com icone+texto', () => {
  const v = carregar();
  assert.match(modulo, /crmContrasteReforcado/);
  assert.match(css, /body\.contraste-reforcado\{/);
  assert.match(css, /body\.dark-mode\.contraste-reforcado\{/);
  assert.match(css, /body\.fonte-maior \.table/);
  assert.equal(v.statusIcone('Convertido'), 'bi-check-circle-fill');
  assert.equal(v.statusIcone('Perfil Inválido'), 'bi-x-circle-fill');
  assert.equal(v.statusIcone('Em Negociação'), 'bi-arrow-left-right');
  assert.match(v.statusSeloHtml('Em Atendimento'), /bi-headset.*Em Atendimento/);
});

test('item 5: menu recolhivel com favoritos, estado salvo por usuario', () => {
  assert.match(modulo, /crmMenuRecolhido:\$\{uid\(\)\}/);
  assert.match(modulo, /crmMenuFavoritos:\$\{uid\(\)\}/);
  assert.match(modulo, /Favoritos/);
  assert.match(css, /body\.menu-recolhido \.sidebar\{width:78px\}/);
  assert.match(css, /@media \(min-width:993px\)/); // celular mantem menu cheio
  // Favorito nao revela aba escondida por papel (Equipe/Site Hapvida).
  assert.match(modulo, /link\.style\.display !== 'none'/);
});

test('item 6: tela inicial por papel, pendente nao ve nada', () => {
  const v = carregar();
  assert.match(modulo, /Visão geral e da equipe/);
  assert.match(modulo, /Sua equipe e sua fila/);
  assert.match(modulo, /só os leads atribuídos a você/);
  assert.match(modulo, /crm-acesso-ativo/); // pendente/sem acesso: nada roda
  const resumo = v.resumoHome({
    leads: [
      { status: 'Novo' },
      { status: 'Em Atendimento', dataRetorno: '2026-12-20' },
      { status: 'Convertido', dataRetorno: '2026-12-20' },
      { status: 'Perfil Inválido' }
    ],
    clientes: [{ status: 'Aguardando pagamento' }, { status: 'Implantado' }],
    tarefas: [{ data: '2026-12-23' }, { data: '2026-12-23', concluida: true }, { data: '2026-12-30' }]
  }, '2026-12-23');
  assert.deepEqual({ ...resumo }, {
    leadsAbertos: 2, retornos: 1, novos: 1, propostasAguardando: 1, tarefasHoje: 1
  });
});
