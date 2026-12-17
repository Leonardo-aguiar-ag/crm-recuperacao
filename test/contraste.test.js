import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const css = fs.readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');

function luminancia(hex) {
  const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map(c => c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contraste(a, b) {
  const [x, y] = [luminancia(a), luminancia(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

test('brilho/contraste equilibrados: pares principais em AA e sem branco/preto puros', () => {
  const pares = [
    ['#2b3a4a', '#fbfcfd'], // texto principal claro
    ['#54687c', '#fbfcfd'], // texto secundario claro
    ['#54687c', '#eef2f6'], // secundario sobre fundo claro
    ['#5f7488', '#fbfcfd'], // placeholder claro
    ['#ffffff', '#0b5cad'], // botao primario
    ['#ffffff', '#b84a10'], // item ativo do menu (laranja)
    ['#2b3a4a', '#f2b33d'], // botao aviso amarelo
    ['#e9f1f7', '#213140'], // texto principal escuro
    ['#bdcfde', '#213140'], // texto secundario escuro
    ['#a9bfd2', '#263a4c'], // placeholder escuro
    ['#a8cdf0', '#213140'], // link/valor escuro
    ['#ffffff', '#17507e'], // nome do usuario no rodape da barra lateral (claro)
    ['#cfe2f3', '#17507e'], // e-mail do usuario na barra lateral (claro)
    ['#ffffff', '#007a5e'], // numero grande card verde do dashboard
    ['#ffffff', '#c24e0d'], // numero grande card laranja do dashboard
    ['#ffffff', '#0b6fa4'], // numero grande card azul do dashboard
    ['#ffffff', '#b84a10'], // numero grande card vermelho/laranja do dashboard
    ['#e8f2fb', '#0057b8'], // subtexto do ranking sobre azul
  ];
  for (const [fg, bg] of pares) {
    assert.ok((css.includes(fg)||(fg==='#ffffff'&&css.includes('#fff'))) && css.includes(bg), `cor ausente no CSS: ${fg} / ${bg}`);
    assert.ok(contraste(fg, bg) >= 4.5, `contraste abaixo de AA: ${fg} sobre ${bg} = ${contraste(fg, bg).toFixed(2)}`);
  }
  assert.ok(css.includes('--card:#fbfcfd'));
  assert.ok(css.includes('body.dark-mode.oled{--bg:#101c26')); assert.ok(!css.includes('--bg:#000'));
});

test('filtro de tela so fora do padrao e valores salvos limitados', () => {
  assert.ok(css.includes('html{filter:none}'));
  assert.ok(css.includes('html.tela-filtro-ativo{filter:var(--app-filter)}'));
  assert.ok(html.includes("classList.toggle('tela-filtro-ativo'"));
  assert.ok(html.includes('clamp(savedFilters.b,50,150,100)'));
  assert.ok(html.includes('/styles.css?v=20261217-escuro-confortavel'));
});

test('mobile 360/390: sem rolagem horizontal, alvos 44px, tabelas legiveis', () => {
  assert.ok(css.includes('@media (max-width:480px)'));
  assert.ok(css.includes('html,body{overflow-x:clip}'));
  assert.ok(css.includes('.btn,.btn-sm{min-height:44px}'));
  assert.ok(css.includes('.table-responsive{font-size:.8rem;overflow-x:auto'));
  assert.ok(css.includes('.login-box{padding:1.6rem 1.2rem;max-width:100%}'));
});

test('rodape da barra lateral e cards coloridos com texto claro forcado', () => {
  assert.ok(css.includes('.sidebar .user-profile .info .name{color:#ffffff}'));
  assert.ok(css.includes('.sidebar .user-profile .info .email{color:#cfe2f3}'));
  assert.ok(css.includes('.dashboard-card h2,.dashboard-card h6,.dashboard-card .sub{color:#ffffff}'));
  assert.ok(css.includes('.ranking-card .rank-item .val small'));
});

test('tema escuro confortavel sem preto puro e barra 275px', () => {
  assert.ok(css.includes('--bg:#17242f;--card:#213140;--border:#40576c'));
  assert.ok(css.includes('body.dark-mode .form-control'));
  assert.ok(css.includes('body.dark-mode .table thead th{background:#24507c'));
  assert.ok(css.includes('body.dark-mode .sidebar .nav-items .nav-link.active'));
  assert.ok(css.includes('--sidebar-width:275px'));
  assert.ok(html.includes('Escuro profundo'));
  assert.ok(!html.includes('True Black'));
});
