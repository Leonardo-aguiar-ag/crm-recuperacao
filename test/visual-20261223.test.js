import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

// Visual limpo 23/12/2026 (itens 1-6): cards claros, funil com cor por
// status, avatar de inicial, escuro completo com preferencia salva,
// acoes >=44px e grafico simples dos dados carregados no escopo do papel.

const modulo = fs.readFileSync(new URL('../modules/crm-visual-20261223.js', import.meta.url), 'utf8');
const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const css = fs.readFileSync(new URL('../styles.css', import.meta.url), 'utf8');

function carregarVisual() {
  const window = {};
  const document = { getElementById: () => null, querySelectorAll: () => [] };
  vm.runInNewContext(modulo, { window, document });
  return window.crmVisual;
}

test('item 1: cards limpos (superficie clara, numero maior, titulo menor)', () => {
  assert.match(css, /Visual limpo 23\/12\/2026/);
  assert.match(css, /\.dashboard-card\{[^}]*background:var\(--card\)!important/);
  assert.match(css, /\.dashboard-card h2\{[^}]*font-size:2\.35rem/);
  assert.match(css, /\.dashboard-card h6\{[^}]*font-size:\.72rem/);
  assert.match(css, /\.dashboard-card\.bg-teal\{--card-accent:#00838f\}/);
  // Total de Leads continua na fileira dos leads sem contato.
  const fileira = html.slice(html.indexOf('sla15'), html.indexOf('graficoLeadsDia'));
  assert.ok(fileira.includes('dashTotalLeads'));
  assert.ok(!html.includes('dashboard-card bg-warning" style="color:#2d3436;"'));
});

test('item 2: funil com cor por status no topo e contagem mantida', () => {
  assert.match(html, /pipeline-column-header" style="--col-cor:\$\{c\.cor\}"/);
  assert.match(css, /\.pipeline-column-header\{[^}]*border-top:4px solid var\(--col-cor/);
  assert.match(css, /\.pipeline-column-header \.count\{background:var\(--col-cor/);
  for (const coluna of ['Disponíveis', 'Em Atendimento', 'Em Negociação', 'Perfil Inválido', 'Convertido']) {
    assert.ok(html.includes(`nome:'${coluna}'`), coluna);
  }
  assert.match(html, /lead\(s\) em \$\{c\.nome\}/); // contagem no cabecalho
});

test('item 3: avatar de inicial com cor estavel por lead, sem foto', () => {
  const visual = carregarVisual();
  assert.equal(visual.inicialNome('Maria Exemplo'), 'M');
  assert.equal(visual.inicialNome('Ágata Exemplo'), 'A');
  assert.equal(visual.inicialNome(''), '?');
  const lead = { id: 'l1', nome: 'Maria Exemplo' };
  assert.equal(visual.corAvatar(lead), visual.corAvatar({ ...lead }));
  assert.notEqual(visual.corAvatar(lead), visual.corAvatar({ id: 'l2', nome: 'João Exemplo' }));
  const avatar = visual.avatarHtml(lead);
  assert.match(avatar, /class="lead-avatar"/);
  assert.match(avatar, />M<\/span>/);
  assert.ok(!avatar.includes('<img'));
  assert.match(html, /crmVisual\.avatarHtml\(l\)/);
  assert.match(html, /crmVisual\.avatarHtml\(l,'lead-avatar-sm'\)/);
  assert.match(css, /\.lead-avatar\{[^}]*border-radius:50%/);
});

test('item 4: escuro completo, botao de alternancia e preferencia salva', () => {
  assert.match(html, /onclick="toggleTheme\(\)" id="btnToggleTheme"/);
  assert.match(html, /localStorage\.setItem\('theme',t\)/);
  assert.match(html, /localStorage\.getItem\('theme'\)/); // aplicado ao abrir
  assert.match(html, /aria-pressed/);
  for (const trecho of [
    'body.dark-mode .input-group-text',
    'body.dark-mode .badge.bg-light',
    'body.dark-mode .prop-cartao',
    'body.dark-mode #calculadoraTab',
    'body.dark-mode .cot-card',
    'body.dark-mode .login-box',
    'body.dark-mode .grafico-barra'
  ]) assert.ok(css.includes(trecho), trecho);
});

test('item 5: acoes do lead >=44px com WhatsApp, ligar e mover', () => {
  assert.match(css, /\.lead-card-acoes \.btn\{min-height:44px;min-width:44px/);
  assert.match(css, /\.lead-card-acoes select\.form-select\{[^}]*min-height:44px/);
  assert.match(css, /@media\(max-width:768px\)\{[^}]*\.lead-card-acoes \.btn[^{]*\{min-height:48px\}/s);
  assert.match(html, /class="lead-card-acoes"/);
  assert.match(html, /btn-whats" onclick="contatarWhatsApp/);
  assert.match(html, /btn-ligar" onclick="ligarLead/);
  assert.match(html, /Mover para…/);
});

test('item 6: leads por dia conta abertura real nos ultimos 7/14 dias', () => {
  const visual = carregarVisual();
  const hoje = new Date(2026, 11, 23, 12, 0, 0);
  const leads = [
    { abertura: '2026-12-23T10:00:00' },
    { abertura: '2026-12-23T18:30:00' },
    { abertura: '2026-12-22T09:00:00' },
    { abertura: '2026-12-10T09:00:00' }, // 14o dia da janela de 14
    { abertura: '2026-12-01T09:00:00' }, // fora da janela
    { nome: 'sem data' }
  ];
  const serie14 = visual.serieLeadsPorDia(leads, 14, hoje);
  assert.equal(serie14.length, 14);
  assert.equal(serie14[13].total, 2);
  assert.equal(serie14[12].total, 1);
  assert.equal(serie14[0].total, 1);
  assert.equal(serie14.reduce((soma, item) => soma + item.total, 0), 4);
  const serie7 = visual.serieLeadsPorDia(leads, 7, hoje);
  assert.equal(serie7.length, 7);
  assert.equal(serie7.reduce((soma, item) => soma + item.total, 0), 3);
  // Pendente/base vazia: zeros, nenhum numero inventado.
  assert.ok(visual.serieLeadsPorDia([], 14, hoje).every(item => item.total === 0));
  const svg = visual.svgBarras(serie14);
  assert.match(svg, /<svg class="grafico-leads-dia"/);
  assert.match(svg, /23\/12: 2 lead\(s\)/);
});

test('item 6: vendas do mes sem desistidas, com valor e vidas', () => {
  const visual = carregarVisual();
  const hoje = new Date(2026, 11, 23, 12, 0, 0);
  const clientes = [
    { data: '2026-12-05', status: 'Implantado', qtdVidas: 3 },
    { data: '2026-12-20', status: 'Em análise', qtdVidas: 2 },
    { data: '2026-12-21', status: 'Desistiu', qtdVidas: 9 },
    { data: '2026-11-30', status: 'Implantado', qtdVidas: 4 }
  ];
  const vendas = visual.vendasDoMes(clientes, hoje, () => 100);
  assert.equal(vendas.vendas, 2);
  assert.equal(vendas.implantadas, 1);
  assert.equal(vendas.vidas, 3);
  assert.equal(vendas.valor, 200);
  assert.equal(visual.vendasDoMes([], hoje, () => 100).vendas, 0);
});

test('item 6: grafico no dashboard ligado aos dados escopados e filtros', () => {
  assert.match(html, /id="graficoLeadsDia"/);
  assert.match(html, /id="graficoVendasMes"/);
  assert.match(html, /data-grafico-dias="7"/);
  assert.match(html, /data-grafico-dias="14"/);
  assert.match(html, /crmVisual\.renderGrafico\(\{leads:leadsDash,clientes:clientesPraca/);
  assert.match(html, /crm-visual-20261223\.js\?v=20261223-visual-limpo/);
  assert.match(html, /styles\.css\?v=20261223-visual-limpo/);
});
