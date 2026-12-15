import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import {
  gerarToken, tokenValido, sanitizarHtmlProposta, validarNovaProposta,
  linkWhatsapp, telefoneWhatsapp,
} from '../lib/propostas.js';
import { createPropostasHandler } from '../api/propostas.js';
import { createPropostasStore } from '../lib/propostas-store.js';

const folha = '<article class="prop-folha"><img src="logo-nd-hv.svg?v=1" onerror="alert(1)">' +
  '<script>alert(2)</script><p>Leonardo Aguiar Nogueira Moreira · Corretora Amels</p></article>';
const corpo = {
  cliente: { nome: 'Maria Silva', cidade: 'São Paulo/SP', telefone: '(11) 98888-7777' },
  simulacao: {
    plano: 'smart-up', modalidade: 'mei', regiao: 'sp', acomodacao: 'enfermaria',
    vidas: 2, mensalTotal: 336.56, mensalParcial: 448.73,
    primeiraTotal: 84.14, primeiraParcial: 112.18, desconto75: true,
  },
  planoRotulo: 'Smart Up', referencia: '14/12/2026', html: folha,
};

function fakeRes() {
  return {
    statusCode: 0, body: null, headers: {},
    setHeader(k, v) { this.headers[k] = v; return this; },
    status(c) { this.statusCode = c; return this; },
    send(b) { this.body = JSON.parse(b); return this; },
  };
}
function fakeBlob() {
  const arquivos = new Map();
  return {
    arquivos,
    async put(pathname, body) { arquivos.set(pathname, { body: String(body), uploadedAt: new Date().toISOString() }); },
    async get(pathname) {
      const a = arquivos.get(pathname);
      if (!a) return { statusCode: 404, stream: null };
      return { statusCode: 200, stream: new Response(a.body).body };
    },
    async list({ prefix }) {
      return { blobs: [...arquivos.entries()].filter(([p]) => p.startsWith(prefix)).map(([pathname, a]) => ({ pathname, uploadedAt: a.uploadedAt })) };
    },
  };
}
function fakeStore() { return createPropostasStore(fakeBlob()); }
const dono = async () => ({ uid: 'dono-1' });
const reqBase = { headers: { host: 'crm-recuperacao.vercel.app', 'x-forwarded-proto': 'https' } };

test('token imprevisivel e validacao', () => {
  const a = gerarToken(), b = gerarToken();
  assert.equal(a.length, 32);
  assert.notEqual(a, b);
  assert.ok(tokenValido(a));
  assert.ok(!tokenValido('curto'));
  assert.ok(!tokenValido('../../etc'));
});

test('sanitiza script/handler e logo absoluta', () => {
  const h = sanitizarHtmlProposta(folha);
  assert.ok(!h.includes('<script'));
  assert.ok(!h.includes('onerror'));
  assert.ok(h.includes('src="/logo-nd-hv.svg'));
  assert.ok(h.includes('Corretora Amels'));
});

test('valida proposta e whatsapp do cliente', () => {
  const v = validarNovaProposta(corpo);
  assert.ok(!v.erro);
  assert.equal(v.resumo.clienteNome, 'Maria Silva');
  assert.equal(telefoneWhatsapp('(11) 98888-7777'), '5511988887777');
  const wa = linkWhatsapp(v.resumo, 'https://crm-recuperacao.vercel.app/proposta/abc');
  assert.ok(wa.startsWith('https://wa.me/5511988887777?text='));
  assert.ok(decodeURIComponent(wa).includes('corretora Amels'));
  assert.ok(validarNovaProposta({ ...corpo, cliente: { nome: '' } }).erro);
});

test('criar so dono, listar so dono, abrir com token registra acesso', async () => {
  const store = fakeStore();
  let instante = '2026-12-15T16:00:00.000Z';
  const handler = createPropostasHandler({
    requireDono: dono, createStore: async () => store,
    agora: () => instante, novoToken: () => 'A'.repeat(32),
  });
  let res = fakeRes();
  await handler({ ...reqBase, method: 'POST', url: '/api/propostas', body: corpo }, res);
  assert.equal(res.statusCode, 201);
  assert.equal(res.body.link, 'https://crm-recuperacao.vercel.app/proposta/' + 'A'.repeat(32));
  assert.ok(res.body.whatsapp.includes('wa.me/5511988887777'));

  res = fakeRes();
  await handler({ ...reqBase, method: 'GET', url: '/api/propostas?action=list' }, res);
  assert.equal(res.body.total, 1);
  assert.equal(res.body.naoAcessaram, 1);
  assert.equal(res.body.propostas[0].acessou, false);

  instante = '2026-12-15T16:05:00.000Z';
  res = fakeRes();
  await handler({ ...reqBase, method: 'GET', url: '/api/propostas?token=' + 'A'.repeat(32) }, res);
  assert.equal(res.statusCode, 200);
  assert.ok(res.body.html.includes('prop-folha'));
  assert.ok(!JSON.stringify(res.body).includes('userAgent'));

  instante = '2026-12-15T16:10:00.000Z';
  res = fakeRes();
  await handler({ ...reqBase, method: 'GET', url: '/api/propostas?token=' + 'A'.repeat(32) }, res);
  res = fakeRes();
  await handler({ ...reqBase, method: 'GET', url: '/api/propostas?action=list' }, res);
  assert.equal(res.body.acessaram, 1);
  assert.equal(res.body.propostas[0].aberturas, 2);
  assert.equal(res.body.propostas[0].primeiroAcessoEm, '2026-12-15T16:05:00.000Z');
  assert.equal(res.body.propostas[0].ultimoAcessoEm, '2026-12-15T16:10:00.000Z');

  res = fakeRes();
  await handler({ ...reqBase, method: 'GET', url: '/api/propostas?token=' + 'B'.repeat(32) }, res);
  assert.equal(res.statusCode, 404);
});

test('sem dono nao cria nem lista', async () => {
  const handler = createPropostasHandler({
    requireDono: async () => { const e = new Error('Acesso restrito ao dono do CRM.'); e.statusCode = 403; throw e; },
    createStore: async () => fakeStore(),
  });
  let res = fakeRes();
  await handler({ ...reqBase, method: 'POST', url: '/api/propostas', body: corpo }, res);
  assert.equal(res.statusCode, 403);
  res = fakeRes();
  await handler({ ...reqBase, method: 'GET', url: '/api/propostas?action=list' }, res);
  assert.equal(res.statusCode, 403);
});

test('menu Propostas em Vendas, rota publica e Amels na folha', () => {
  const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const vercel = JSON.parse(fs.readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'));
  const calc = fs.readFileSync(new URL('../modules/crm-calc-cal-docs.js', import.meta.url), 'utf8');
  const publica = fs.readFileSync(new URL('../proposta.html', import.meta.url), 'utf8');
  const rules = fs.readFileSync(new URL('../firebase/firestore.rules', import.meta.url), 'utf8');
  assert.ok(html.includes('data-tab="propostasTab"'));
  assert.ok(html.includes('id="propostasConteudo"'));
  assert.ok(vercel.rewrites.some(r => r.source === '/propostas' && r.destination === '/index.html'));
  assert.ok(vercel.rewrites.some(r => r.source === '/proposta/:token' && r.destination === '/proposta.html'));
  assert.ok(calc.includes('Enviar link no WhatsApp do cliente'));
  assert.ok(calc.includes('Corretora: Amels'));
  assert.ok(calc.includes("['Corretora', 'Amels']"));
  assert.ok(publica.includes('/api/propostas?token='));
  assert.ok(publica.includes('noindex'));
  assert.ok(rules.includes('match /propostas_publicas/{id}'));
});

test('seguranca: folha sem link p/ CRM, publico sem dados extras, headers', async () => {
  const suja = '<article class="prop-folha"><a href="/dashboard">entrar</a>' +
    '<a href="https://exemplo.com">fora</a><svg onload="alert(1)"></svg>' +
    '<p style="background:url(javascript:alert(1))">ok</p></article>';
  const h = sanitizarHtmlProposta(suja);
  assert.ok(!h.includes('<a '));
  assert.ok(!h.includes('/dashboard'));
  assert.ok(!h.includes('<svg'));
  assert.ok(!h.includes('url('));
  assert.ok(h.includes('entrar'));

  const store = fakeStore();
  const handler = createPropostasHandler({
    requireDono: dono, createStore: async () => store, novoToken: () => 'C'.repeat(32),
  });
  let res = fakeRes();
  await handler({ ...reqBase, method: 'POST', url: '/api/propostas', body: corpo }, res);
  assert.equal(res.statusCode, 201);
  res = fakeRes();
  await handler({ ...reqBase, method: 'GET', url: '/api/propostas?token=' + 'C'.repeat(32) }, res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(Object.keys(res.body.resumo), ['clienteNome']);
  assert.ok(!JSON.stringify(res.body).includes('98888-7777'));
  assert.equal(res.headers['X-Robots-Tag'], 'noindex, nofollow');
  assert.equal(res.headers['Referrer-Policy'], 'no-referrer');
  assert.equal(res.headers['Cache-Control'], 'no-store');

  const vercel = JSON.parse(fs.readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'));
  const pub = vercel.headers.find(x => x.source.includes('proposta'));
  assert.ok(pub.headers.some(x => x.key === 'X-Robots-Tag'));
  assert.ok(pub.headers.some(x => x.key === 'Referrer-Policy' && x.value === 'no-referrer'));
  const publica = fs.readFileSync(new URL('../proposta.html', import.meta.url), 'utf8');
  assert.ok(!publica.includes('data-tab'));
  assert.ok(!publica.includes('/dashboard'));
  assert.ok(publica.includes('noreferrer'));
});

test('CRM cotacoes: editar/apagar/lote dono, link apagado 404, filtros', async () => {
  const blob = fakeBlob();
  blob.del = async (paths) => { paths.forEach(x => blob.arquivos.delete(x)); };
  const store = createPropostasStore(blob);
  let n = 0;
  const handler = createPropostasHandler({
    requireDono: dono, createStore: async () => store,
    novoToken: () => String(++n).repeat(32),
  });
  for (let i = 0; i < 2; i++) {
    const r = fakeRes();
    await handler({ ...reqBase, method: 'POST', url: '/api/propostas', body: corpo }, r);
    assert.equal(r.statusCode, 201);
    assert.equal(r.body.proposta.corretora, 'Amels');
    assert.equal(r.body.proposta.statusComercial, 'enviada');
    assert.ok(r.body.proposta.codigo);
  }
  let res = fakeRes();
  await handler({ ...reqBase, method: 'PATCH', url: '/api/propostas',
    body: { id: '1'.repeat(32), patch: { clienteNome: 'Maria Editada', statusComercial: 'negociando', etiquetas: 'quente, retorno', observacao: 'pediu retorno' } } }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.propostas[0].clienteNome, 'Maria Editada');
  assert.deepEqual(res.body.propostas[0].etiquetas, ['quente', 'retorno']);
  res = fakeRes();
  await handler({ ...reqBase, method: 'PATCH', url: '/api/propostas',
    body: { ids: ['1'.repeat(32), '2'.repeat(32)], patch: { statusComercial: 'fechada' } } }, res);
  assert.equal(res.body.propostas.length, 2);
  res = fakeRes();
  await handler({ ...reqBase, method: 'PATCH', url: '/api/propostas',
    body: { id: '1'.repeat(32), patch: { statusComercial: 'invalido' } } }, res);
  assert.equal(res.statusCode, 400);
  const negado = createPropostasHandler({
    requireDono: async () => { const e = new Error('negado'); e.statusCode = 403; throw e; },
    createStore: async () => store,
  });
  res = fakeRes();
  await negado({ ...reqBase, method: 'DELETE', url: '/api/propostas', body: { id: '1'.repeat(32) } }, res);
  assert.equal(res.statusCode, 403);
  res = fakeRes();
  await handler({ ...reqBase, method: 'DELETE', url: '/api/propostas', body: { ids: ['1'.repeat(32)] } }, res);
  assert.equal(res.body.apagadas, 1);
  res = fakeRes();
  await handler({ ...reqBase, method: 'GET', url: '/api/propostas?token=' + '1'.repeat(32) }, res);
  assert.equal(res.statusCode, 404);

  const calc = fs.readFileSync(new URL('../modules/crm-calc-cal-docs.js', import.meta.url), 'utf8');
  for (const trecho of ['Busca Geral','Salvar Filtro','Ações em Lote','Pipeline','crmPropEditar','crmPropApagar','crmPropNovaVersao','Acessou ','Último:']) {
    assert.ok(calc.includes(trecho), trecho);
  }
  // tabela compacta: colgroup proporcional + cards no mobile
  assert.ok(calc.includes('prop-crm-scroll'));
  assert.ok(calc.includes('col class="pc-titular"'));
  assert.ok(calc.includes('data-label="Ações"'));
  const css = fs.readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
  assert.match(css, /\.prop-crm-tabela\{table-layout:fixed/);
  assert.match(css, /\.prop-crm-tabela col\.pc-acoes\{width:12%\}/);
  assert.match(css, /@media\(max-width:768px\)\{[\s\S]*\.prop-crm-tabela tbody tr\{display:grid/);
});
