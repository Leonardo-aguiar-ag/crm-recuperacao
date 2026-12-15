import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import {
  gerarToken, tokenValido, sanitizarHtmlProposta, validarNovaProposta,
  linkWhatsapp, telefoneWhatsapp, slugCliente, cpfValido, cpfMascarado, etiquetasAutomaticas, linkQueroContratar,
} from '../lib/propostas.js';
import { createPropostasHandler } from '../api/propostas.js';
import { createPropostasStore, createFirestorePropostasStore, createHybridPropostasStore, _resetCachesPropostas } from '../lib/propostas-store.js';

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
  assert.equal(res.body.link, 'https://crm-recuperacao.vercel.app/proposta/maria-silva--' + 'A'.repeat(32));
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
  assert.deepEqual(Object.keys(res.body.resumo), ['clienteNome','plano','planoComparado','mensalTotal','mensalParcial','validadeDias','expiraEm','aceitou']);
  assert.ok(res.body.queroContratar.startsWith('https://wa.me/5511934152666?text='));
  assert.ok(decodeURIComponent(res.body.queroContratar).includes('Quero contratar'));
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
  // redesign largo em cards: sem tabela espremida/sobreposta
  for (const trecho of ['prop-cards','prop-card-cliente','prop-card-plano','prop-card-status','prop-card-valores','prop-card-acoes','prop-selecionar-todas','Coparticipação total','Coparticipação parcial']) {
    assert.ok(calc.includes(trecho), trecho);
  }
  assert.ok(!calc.includes('prop-crm-tabela'));
  const css = fs.readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
  assert.match(css, /#propostasTab \.calc-shell\{max-width:1680px/);
  assert.match(css, /\.prop-card\{display:grid;grid-template-columns:minmax\(230px/);
  assert.match(css, /@media\(max-width:640px\)\{[\s\S]*\.prop-card\{grid-template-columns:1fr/);
  // CRM Propostas estilo NotreOne: abas de status, busca, avatar, olho
  for (const trecho of ['prop-abas-status','crmPropAbaStatus','prop-busca-barra','Mais filtros','prop-avatar','prop-olho','rotuloPraca(k)']) {
    assert.ok(calc.includes(trecho), trecho);
  }
  assert.match(css, /\.prop-abas-status button\.ativo\{/);
  assert.match(css, /\.prop-busca-campo\{/);
});


test('melhorias: slug, CPF, etiquetas automaticas e quero contratar', () => {
  assert.equal(slugCliente('Maria da Silva Ávila'), 'maria-da-silva-avila');
  assert.ok(cpfValido('529.982.247-25'));
  assert.ok(!cpfValido('111.111.111-11'));
  assert.equal(cpfMascarado('52998224725'), '***.982.247-**');
  assert.deepEqual(etiquetasAutomaticas({ aberturas: 3, criadoEm: '2026-12-15T00:00:00Z' }, '2026-12-15T01:00:00Z'), ['quente']);
  assert.deepEqual(etiquetasAutomaticas({ aberturas: 0, criadoEm: '2026-12-14T00:00:00Z' }, '2026-12-15T01:00:00Z'), ['frio']);
  const wa = linkQueroContratar({ clienteNome: 'Maria', plano: 'Smart Up', mensalParcial: 448.73 });
  assert.ok(wa.startsWith('https://wa.me/5511934152666?text='));
  assert.ok(decodeURIComponent(wa).includes('Smart Up'));
});

test('melhorias: validade, leitura, aceite, renovar e resumo', async () => {
  const blob = fakeBlob();
  blob.del = async (paths) => { paths.forEach(x => blob.arquivos.delete(x)); };
  const store = createPropostasStore(blob);
  let instante = '2026-12-15T16:00:00.000Z';
  const handler = createPropostasHandler({
    requireDono: dono, createStore: async () => store,
    agora: () => instante, novoToken: () => 'D'.repeat(32),
  });
  const corpo2 = { ...corpo, validadeDias: 7,
    comparativo: { rotulo: 'Nosso Medico', simulacao: { plano: 'nosso-medico', mensalTotal: 210.05, mensalParcial: 280.07 } } };
  let res = fakeRes();
  await handler({ ...reqBase, method: 'POST', url: '/api/propostas', body: corpo2 }, res);
  assert.equal(res.statusCode, 201);
  assert.ok(res.body.link.includes('/proposta/maria-silva--'));
  assert.equal(res.body.proposta.validadeDias, 7);
  assert.equal(res.body.proposta.expiraEm, '2026-12-22T16:00:00.000Z');
  assert.equal(res.body.proposta.planoComparado, 'Nosso Medico');

  // leitura: mesma sessao nao duplica, pagina maxima sobe
  for (const leitura of [{ sessao: 's1', segundos: 40, pagina: 3 }, { sessao: 's1', segundos: 75, pagina: 5 }, { sessao: 's2', segundos: 20, pagina: 2 }]) {
    res = fakeRes();
    await handler({ ...reqBase, method: 'POST', url: '/api/propostas?action=leitura', body: { token: 'D'.repeat(32), ...leitura } }, res);
    assert.equal(res.statusCode, 200);
  }
  // aceite invalido e valido
  res = fakeRes();
  await handler({ ...reqBase, method: 'POST', url: '/api/propostas?action=aceite', body: { token: 'D'.repeat(32), nome: 'Maria Silva', cpf: '111.111.111-11' } }, res);
  assert.equal(res.statusCode, 400);
  res = fakeRes();
  await handler({ ...reqBase, method: 'POST', url: '/api/propostas?action=aceite', body: { token: 'D'.repeat(32), nome: 'Maria Silva', cpf: '529.982.247-25' } }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.aceite.cpfMascarado, '***.982.247-**');
  assert.ok(!JSON.stringify(res.body).includes('52998224725'));

  res = fakeRes();
  await handler({ ...reqBase, method: 'GET', url: '/api/propostas?action=list' }, res);
  const p = res.body.propostas[0];
  assert.equal(p.tempoLeituraSegundos, 95);
  assert.equal(p.paginaMaxima, 5);
  assert.equal(p.statusComercial, 'aceitou');
  assert.equal(p.aceite.cpfMascarado, '***.982.247-**');
  assert.ok(!JSON.stringify(res.body).includes('52998224725'));
  assert.equal(res.body.aceitaram, 1);
  assert.equal(res.body.valorAberto, 448.73);

  // expirada: publico 410, renovar reabre
  instante = '2026-12-23T16:00:00.000Z';
  res = fakeRes();
  await handler({ ...reqBase, method: 'GET', url: '/api/propostas?token=' + 'D'.repeat(32) }, res);
  assert.equal(res.statusCode, 410);
  assert.equal(res.body.error, 'proposta_expirada');
  res = fakeRes();
  await handler({ ...reqBase, method: 'PATCH', url: '/api/propostas', body: { id: 'D'.repeat(32), action: 'renovar', validadeDias: 3 } }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.propostas[0].expirada, false);
  assert.equal(res.body.propostas[0].expiraEm, '2026-12-26T16:00:00.000Z');
  res = fakeRes();
  await handler({ ...reqBase, method: 'GET', url: '/api/propostas?token=' + 'D'.repeat(32) }, res);
  assert.equal(res.statusCode, 200);
});

test('melhorias na UI: comparar, validade, aceite, leitura, resumo', () => {
  const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const calc = fs.readFileSync(new URL('../modules/crm-calc-cal-docs.js', import.meta.url), 'utf8');
  const publica = fs.readFileSync(new URL('../proposta.html', import.meta.url), 'utf8');
  for (const trecho of ['calcPlano2', 'calcValidadeDias', 'Calcular cotação']) assert.ok(html.includes(trecho), trecho);
  for (const trecho of ['Comparativo de planos', 'crmPropRenovar', 'tempoLeituraTxt', 'valor em aberto', '🔥 quente', '❄️ frio', 'ultimaComparacao']) {
    assert.ok(calc.includes(trecho), trecho);
  }
  for (const trecho of ['Quero contratar', 'Confirmar interesse', 'propAceiteCpf', 'action=leitura', 'action=aceite', 'IntersectionObserver', 'Proposta expirada']) {
    assert.ok(publica.includes(trecho), trecho);
  }
});

test('regressao 15/12: cache CDN do Blob + corrida acesso/leitura/aceite nao somem', async () => {
  // Blob falso com cache CDN: get com useCache (padrao) devolve a
  // primeira versao gravada do pathname; useCache:false le a atual.
  const arquivos = new Map(); const cacheCdn = new Map();
  const blob = {
    arquivos,
    async put(pathname, body) {
      arquivos.set(pathname, { body: String(body), uploadedAt: new Date().toISOString() });
      if (!cacheCdn.has(pathname)) cacheCdn.set(pathname, String(body));
    },
    async get(pathname, opts = {}) {
      const body = opts.useCache === false
        ? (arquivos.get(pathname) || {}).body
        : cacheCdn.get(pathname);
      if (body == null) return { statusCode: 404, stream: null };
      return { statusCode: 200, stream: new Response(body).body };
    },
    async list({ prefix }) {
      return { blobs: [...arquivos.entries()].filter(([p]) => p.startsWith(prefix))
        .map(([pathname, a]) => ({ pathname, uploadedAt: a.uploadedAt })) };
    },
    async del(paths) { paths.forEach(x => { arquivos.delete(x); cacheCdn.delete(x); }); },
  };
  const store = createPropostasStore(blob);
  let instante = '2026-12-15T16:48:00.000Z';
  const handler = createPropostasHandler({
    requireDono: dono, createStore: async () => store,
    agora: () => instante, novoToken: () => 'E'.repeat(32),
  });
  let res = fakeRes();
  await handler({ ...reqBase, method: 'POST', url: '/api/propostas', body: corpo }, res);
  assert.equal(res.statusCode, 201);
  // cliente abre 2x + beacon de leitura + aceite, tudo em paralelo
  const abrir = () => { const r = fakeRes(); return handler({ ...reqBase, method: 'GET', url: '/api/propostas?token=' + 'E'.repeat(32) }, r).then(() => r); };
  const leitura = () => { const r = fakeRes(); return handler({ ...reqBase, method: 'POST', url: '/api/propostas?action=leitura', body: { token: 'E'.repeat(32), sessao: 's1', segundos: 30, pagina: 4 } }, r).then(() => r); };
  const aceite = () => { const r = fakeRes(); return handler({ ...reqBase, method: 'POST', url: '/api/propostas?action=aceite', body: { token: 'E'.repeat(32), nome: 'Maria Silva', cpf: '529.982.247-25' } }, r).then(() => r); };
  const resultados = await Promise.all([abrir(), abrir(), leitura(), aceite()]);
  assert.deepEqual(resultados.map(r => r.statusCode), [200, 200, 200, 200]);
  res = fakeRes();
  await handler({ ...reqBase, method: 'GET', url: '/api/propostas?action=list' }, res);
  const p = res.body.propostas[0];
  assert.equal(p.aberturas, 2);
  assert.equal(p.acessou, true);
  assert.equal(p.tempoLeituraSegundos, 30);
  assert.equal(p.paginaMaxima, 4);
  assert.equal(p.statusComercial, 'aceitou');
  assert.equal(p.aceite.cpfMascarado, '***.982.247-**');
  // lista do CRM sem cache de 60s e token pelos ultimos 32 chars
  const calc = fs.readFileSync(new URL('../modules/crm-calc-cal-docs.js', import.meta.url), 'utf8');
  assert.ok(!calc.includes('Date.now() - propostasListaCache.em < 60000'));
  assert.ok(calc.includes('↻ Atualizar'));
  const publica = fs.readFileSync(new URL('../proposta.html', import.meta.url), 'utf8');
  assert.ok(publica.includes('bruto.slice(-32)'));
});

test('resumo guarda empresa/CNPJ e slug bonito do nome', () => {
  const v = validarNovaProposta({ ...corpo, cliente: { nome: 'Maria Silva', telefone: '(11) 99999-0000', cidade: 'Guarulhos/SP', empresa: 'Padaria do Zé LTDA', cnpj: '12.345.678/0001-90' } });
  assert.ok(!v.erro);
  assert.equal(v.resumo.clienteEmpresa, 'Padaria do Zé LTDA');
  assert.equal(v.resumo.clienteCnpj, '12.345.678/0001-90');
  assert.equal(v.resumo.slug, 'maria-silva');
});


// Firestore falso em memoria com a mesma interface do cliente REST.
function fakeFirestore() {
  const docs = new Map();
  const clone = v => JSON.parse(JSON.stringify(v));
  return {
    docs,
    async getDoc(path, { fields = null } = {}) {
      const doc = docs.get(path);
      if (!doc) return null;
      if (!fields) return clone(doc);
      return Object.fromEntries(fields.filter(f => f in doc).map(f => [f, clone(doc[f])]));
    },
    async setDoc(path, data) { docs.set(path, clone(data)); },
    async commit(writes) {
      const partes = path => [...String(path).matchAll(/`([^`]+)`|([^.]+)/g)].map(m => m[1] || m[2]);
      const lerCaminho = (obj, path) => partes(path).reduce((o, k) => (o && typeof o === 'object' ? o[k] : undefined), obj);
      const gravarCaminho = (obj, path, valor) => {
        const ks = partes(path); let o = obj;
        for (const k of ks.slice(0, -1)) { o[k] = o[k] && typeof o[k] === 'object' ? o[k] : {}; o = o[k]; }
        if (valor === undefined) delete o[ks[ks.length - 1]];
        else o[ks[ks.length - 1]] = clone(valor);
      };
      for (const w of writes) {
        if (w.delete) { docs.delete(w.path); continue; }
        if (!w.updateMask) { docs.set(w.path, clone(w.data || {})); continue; }
        const doc = docs.get(w.path) || {};
        for (const path of w.updateMask) gravarCaminho(doc, path, lerCaminho(w.data || {}, path));
        for (const [path, by] of Object.entries(w.increments || {})) {
          gravarCaminho(doc, path, (lerCaminho(doc, path) || 0) + by);
        }
        docs.set(w.path, doc);
      }
    },
    async query(collection, { where = null, limit = 100, select = null } = {}) {
      return [...docs.entries()]
        .filter(([path]) => path.startsWith(collection + '/'))
        .filter(([, doc]) => !where || doc[where.field] === where.value)
        .slice(0, limit)
        .map(([path, doc]) => ({
          id: path.split('/').pop(),
          data: select ? Object.fromEntries(select.filter(f => f in doc).map(f => [f, clone(doc[f])])) : clone(doc),
        }));
    },
  };
}

test('firestore: criar/abrir/contar/aceitar/listar dono, html comprimido', async () => {
  const db = fakeFirestore();
  const store = createFirestorePropostasStore(db);
  let instante = '2026-12-15T20:00:00.000Z';
  const handler = createPropostasHandler({
    requireDono: dono, createStore: async () => store,
    agora: () => instante, novoToken: () => 'F'.repeat(32),
  });
  let res = fakeRes();
  await handler({ ...reqBase, method: 'POST', url: '/api/propostas', body: corpo }, res);
  assert.equal(res.statusCode, 201);
  const doc = db.docs.get('propostas/' + 'F'.repeat(32));
  assert.ok(doc.htmlGzip && !doc.htmlGzip.includes('prop-folha'));
  assert.equal(doc.userId, 'dono-1');

  instante = '2026-12-15T20:05:00.000Z';
  for (let i = 0; i < 2; i++) {
    res = fakeRes();
    await handler({ ...reqBase, method: 'GET', url: '/api/propostas?token=' + 'F'.repeat(32) }, res);
    assert.equal(res.statusCode, 200);
    assert.ok(res.body.html.includes('prop-folha'));
  }
  res = fakeRes();
  await handler({ ...reqBase, method: 'POST', url: '/api/propostas?action=aceite', body: { token: 'F'.repeat(32), nome: 'Maria Silva', cpf: '529.982.247-25' } }, res);
  assert.equal(res.statusCode, 200);
  res = fakeRes();
  await handler({ ...reqBase, method: 'GET', url: '/api/propostas?action=list' }, res);
  assert.equal(res.body.total, 1);
  assert.equal(res.body.propostas[0].aberturas, 2);
  assert.equal(res.body.propostas[0].statusComercial, 'aceitou');
  // outro dono nao lista nem apaga
  assert.equal((await store.listar(100, 'outro')).length, 0);
  assert.equal(await store.apagar('F'.repeat(32), 'outro'), false);
  assert.equal(await store.apagar('F'.repeat(32), 'dono-1'), true);
  res = fakeRes();
  await handler({ ...reqBase, method: 'GET', url: '/api/propostas?token=' + 'F'.repeat(32) }, res);
  assert.equal(res.statusCode, 404);
});

test('hibrido: link legado do Blob migra p/ Firestore mesmo token', async () => {
  const blob = fakeBlob();
  blob.del = async (paths) => { paths.forEach(x => blob.arquivos.delete(x)); };
  const legado = createPropostasStore(blob);
  const token = 'G'.repeat(32);
  await legado.criar(token, {
    html: '<article class="prop-folha">legada</article>',
    resumo: { clienteNome: 'Maria Silva', plano: 'Smart Up', mensalTotal: 336.56, mensalParcial: 448.73, validadeDias: 7, expiraEm: '2026-12-22T16:00:00.000Z', slug: 'maria-silva', statusComercial: 'enviada' },
    criadoEm: '2026-12-15T16:00:00.000Z', userId: 'dono-1',
  });
  await legado.registrarAcesso(token, '2026-12-15T16:05:00.000Z');
  const db = fakeFirestore();
  const store = createHybridPropostasStore(createFirestorePropostasStore(db), legado);
  const doc = await store.obter(token);
  assert.ok(doc.html.includes('legada'));
  assert.equal(doc.resumo.aberturas, 1);
  assert.ok(db.docs.has('propostas/' + token));
  assert.equal(db.docs.get('propostas/' + token).origem, 'blob-migrada');
  const rows = await store.listar(100, 'dono-1');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, token);
  assert.ok(db.docs.has('propostas_migracao/blob'));
  // Blob fora do ar nao derruba lista nem abertura ja migrada
  const quebrado = createHybridPropostasStore(createFirestorePropostasStore(db), {
    async listar() { throw new Error('blob limits exceeded'); },
    async obter() { throw new Error('blob limits exceeded'); },
    async obterMeta() { throw new Error('blob limits exceeded'); },
  });
  assert.equal((await quebrado.listar(100, 'dono-1')).length, 1);
  assert.ok((await quebrado.obter(token)).html.includes('legada'));
});

test('lista: cache 5min sem reler, force rele, cota serve ultima lista', async () => {
  const db = fakeFirestore();
  let queries = 0; let estourar = false;
  const queryOriginal = db.query.bind(db);
  db.query = async (...a) => { queries++; if (estourar) { const e = new Error('quota 429'); e.status = 429; throw e; } return queryOriginal(...a); };
  const store = createFirestorePropostasStore(db);
  await store.criar('H'.repeat(32), {
    html: '<article class="prop-folha">cache</article>',
    resumo: { clienteNome: 'Cache', plano: 'Smart Up', mensalTotal: 100, mensalParcial: 130, validadeDias: 7, expiraEm: '2026-12-22T16:00:00.000Z', statusComercial: 'enviada' },
    criadoEm: '2026-12-15T16:00:00.000Z', userId: 'dono-cache',
  });
  assert.equal((await store.listar(100, 'dono-cache')).length, 1);
  assert.equal(queries, 1);
  // auto-refresh de 30s: servido do cache de 5 min, sem leitura nova
  assert.equal((await store.listar(100, 'dono-cache')).length, 1);
  assert.equal(queries, 1);
  // botao Atualizar (force=1) le so o indice persistente (1 documento),
  // sem consultar a colecao de novo
  assert.equal((await store.listar(100, 'dono-cache', { force: true })).length, 1);
  assert.equal(queries, 1);
  assert.equal(db.docs.get('propostas_migracao/indice_dono-cache').completa, true);
  // cota estourada: nao zera, serve a ultima lista boa
  estourar = true;
  assert.equal((await store.listar(100, 'dono-cache', { force: true })).length, 1);
  const calc = fs.readFileSync(new URL('../modules/crm-calc-cal-docs.js', import.meta.url), 'utf8');
  for (const trecho of ['crmPropostasUltimaLista', 'lerUltimaListaPropostas', 'salvarUltimaListaPropostas', 'Tentar de novo', 'force=1', 'última lista carregada']) {
    assert.ok(calc.includes(trecho), trecho);
  }
  // cota com lista exibida: sem toast de erro, so aviso amigavel inline
  assert.ok(calc.includes("e.diag==='firestore_quota'"));
  assert.ok(calc.includes('Mostrando as propostas guardadas neste aparelho. A lista completa volta sozinha quando o limite diário liberar'));
  assert.ok(!calc.includes("toastCalc(e.message+' Mostrando a última lista carregada.', 'warning'); }"));
  const apiSrc = fs.readFileSync(new URL('../api/propostas.js', import.meta.url), 'utf8');
  assert.ok(apiSrc.includes('Mostrando as propostas guardadas. A lista completa volta sozinha'));
  assert.ok(!apiSrc.includes('Limite diário de leituras atingido. Tente de novo em instantes.'));
  const storeSrc = fs.readFileSync(new URL('../lib/propostas-store.js', import.meta.url), 'utf8');
  assert.ok(storeSrc.includes('CACHE_LISTA_MS = 5 * 60 * 1000'));
});

test('recuperar antigas: migracao parcial nao marca concluida e mescla legadas', async () => {
  _resetCachesPropostas();
  const db = fakeFirestore();
  // Marcador antigo sem completa: deve ser ignorado e tentar de novo.
  db.docs.set('propostas_migracao/blob', { concluidaEm: '2026-12-15T19:00:00.000Z', total: 2 });
  const boa = 'I'.repeat(32), ruim = 'J'.repeat(32);
  const blobStore = {
    async listar() {
      return [
        { id: boa, data: { clienteNome: 'Antiga Boa', userId: 'dono-rec', criadoEm: '2026-12-15T15:00:00.000Z' } },
        { id: ruim, data: { clienteNome: 'Antiga Ruim', userId: 'dono-rec', criadoEm: '2026-12-15T14:00:00.000Z' } },
        { id: 'K'.repeat(32), data: { clienteNome: 'De Outro', userId: 'outro', criadoEm: '2026-12-15T13:00:00.000Z' } },
      ];
    },
    async obter(token) {
      return token === boa ? { html: '<article class="prop-folha">boa</article>', resumo: { clienteNome: 'Antiga Boa', userId: 'dono-rec' }, criadoEm: '2026-12-15T15:00:00.000Z' } : null;
    },
    async obterMeta() { return null; },
  };
  const store = createHybridPropostasStore(createFirestorePropostasStore(db), blobStore);
  const rows = await store.listar(100, 'dono-rec', { force: true });
  // Antigas aparecem mescladas mesmo a que falhou migrar; a de outro dono nao.
  assert.deepEqual(rows.map(r => r.id).sort(), [boa, ruim].sort());
  assert.equal(rows.parcial, true);
  const marcador = db.docs.get('propostas_migracao/blob');
  assert.equal(marcador.completa, false);
  assert.equal(marcador.versao, 2);
  assert.ok(db.docs.has('propostas/' + boa));
});

test('recuperar antigas: legadas exibidas com Firestore em cota', async () => {
  _resetCachesPropostas();
  const db = fakeFirestore();
  db.query = async () => { const e = new Error('quota 429'); e.status = 429; throw e; };
  const token = 'L'.repeat(32);
  const blobStore = {
    async listar() { return [{ id: token, data: { clienteNome: 'Antiga Cota', userId: 'dono-cota2', criadoEm: '2026-12-15T15:00:00.000Z' } }]; },
    async obter() { return null; },
    async obterMeta() { return null; },
  };
  const store = createHybridPropostasStore(createFirestorePropostasStore(db), blobStore);
  const rows = await store.listar(100, 'dono-cota2', { force: true });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].data.clienteNome, 'Antiga Cota');
  assert.equal(rows.parcial, true);
  assert.equal(db.docs.get('propostas_migracao/blob').completa, false);
  const calc = fs.readFileSync(new URL('../modules/crm-calc-cal-docs.js', import.meta.url), 'utf8');
  for (const trecho of ['unirListasPropostas', 'd.parcial', 'Lista parcial']) {
    assert.ok(calc.includes(trecho), trecho);
  }
});


test('indice persistente: backfill uma vez, lista le 1 documento, mutacao atualiza indice', async () => {
  _resetCachesPropostas();
  const db = fakeFirestore();
  let queries = 0; let leiturasIndice = 0;
  const queryOriginal = db.query.bind(db);
  const getOriginal = db.getDoc.bind(db);
  db.query = async (...a) => { queries++; return queryOriginal(...a); };
  db.getDoc = async (path, opts) => {
    if (String(path).startsWith('propostas_migracao/indice_')) leiturasIndice++;
    return getOriginal(path, opts);
  };
  const store = createFirestorePropostasStore(db);
  for (const [token, nome] of [['M'.repeat(32), 'Indice Um'], ['N'.repeat(32), 'Indice Dois']]) {
    await store.criar(token, {
      html: '<article class="prop-folha">indice</article>',
      resumo: { clienteNome: nome, plano: 'Smart Up', mensalTotal: 100, mensalParcial: 130, validadeDias: 7, expiraEm: '2026-12-22T16:00:00.000Z', statusComercial: 'enviada', sessoesLeitura: { a: { segundos: 9 } } },
      criadoEm: '2026-12-15T16:00:00.000Z', userId: 'dono-indice',
    });
  }
  // Primeira lista monta o indice (consulta unica); as seguintes leem
  // so o documento do indice, mesmo forcando e mesmo apos "reiniciar"
  // a instancia (caches de memoria limpos).
  assert.equal((await store.listar(100, 'dono-indice')).length, 2);
  assert.equal(queries, 1);
  const indice = db.docs.get('propostas_migracao/indice_dono-indice');
  assert.equal(indice.completa, true);
  assert.equal(indice.total, 2);
  assert.equal(indice.itens['M'.repeat(32)].sessoesLeitura, undefined);
  _resetCachesPropostas();
  const rows = await store.listar(100, 'dono-indice', { force: true });
  assert.equal(rows.length, 2);
  assert.equal(rows.fonte, 'indice');
  assert.equal(queries, 1);
  assert.ok(leiturasIndice >= 2);
  // Acesso atualiza o indice na mesma escrita; apagar remove o item.
  await store.registrarAcesso('M'.repeat(32), '2026-12-15T17:00:00.000Z');
  assert.equal(db.docs.get('propostas_migracao/indice_dono-indice').itens['M'.repeat(32)].aberturas, 1);
  assert.equal(await store.apagar('N'.repeat(32), 'dono-indice'), true);
  assert.equal(db.docs.get('propostas_migracao/indice_dono-indice').itens['N'.repeat(32)], undefined);
  _resetCachesPropostas();
  assert.equal((await store.listar(100, 'dono-indice', { force: true })).length, 1);
  assert.equal(queries, 1);
});

test('cota sem indice: lista parcial sem consultar a colecao nem zerar', async () => {
  _resetCachesPropostas();
  const db = fakeFirestore();
  let queries = 0;
  db.query = async () => { queries++; throw new Error('nao deveria consultar'); };
  db.getDoc = async () => { const e = new Error('quota 429'); e.status = 429; throw e; };
  const store = createFirestorePropostasStore(db);
  const rows = await store.listar(100, 'dono-cota-indice', { force: true });
  assert.equal(rows.length, 0);
  assert.equal(rows.parcial, true);
  assert.equal(rows.cota, true);
  assert.equal(queries, 0);
  const calc = fs.readFileSync(new URL('../modules/crm-calc-cal-docs.js', import.meta.url), 'utf8');
  for (const trecho of ['registrarPropostaLocal', 'd.parcial||d.cota', 'auto 5min']) {
    assert.ok(calc.includes(trecho), trecho);
  }
});

test('apagar com cota de leitura: sem ler, remove doc/indice com tombstone', async () => {
  _resetCachesPropostas();
  const db = fakeFirestore();
  const store = createFirestorePropostasStore(db);
  const token = 'P'.repeat(32);
  await store.criar(token, {
    html: '<article class="prop-folha">cota</article>',
    resumo: { clienteNome: 'Apagar Cota', plano: 'Smart Up', mensalTotal: 100, mensalParcial: 130, validadeDias: 7, expiraEm: '2026-12-22T16:00:00.000Z', statusComercial: 'enviada' },
    criadoEm: '2026-12-15T16:00:00.000Z', userId: 'dono-apagar-cota',
  });
  assert.ok(db.docs.has('propostas/' + token));
  // Cota diaria de LEITURA estourada: apagar nao pode depender de ler.
  db.getDoc = async () => { const e = new Error('quota 429'); e.status = 429; throw e; };
  assert.equal(await store.apagar(token, 'dono-apagar-cota'), true);
  assert.equal(db.docs.has('propostas/' + token), false);
  const indice = db.docs.get('propostas_migracao/indice_dono-apagar-cota');
  assert.equal(indice.itens[token], undefined);
  assert.ok(indice.apagadas[token], 'tombstone no indice');
  // Legada do Blob que nao apagou nao ressuscita na lista.
  const blobStore = {
    async listar() { return [{ id: token, data: { clienteNome: 'Apagar Cota', userId: 'dono-apagar-cota', criadoEm: '2026-12-15T16:00:00.000Z' } }]; },
    async obter() { return { html: '<article>legada</article>', resumo: { clienteNome: 'Apagar Cota', userId: 'dono-apagar-cota' } }; },
    async obterMeta() { return { clienteNome: 'Apagar Cota', userId: 'dono-apagar-cota' }; },
    async apagar() { throw new Error('blob limits exceeded'); },
  };
  const db2 = fakeFirestore();
  db2.docs.set('propostas_migracao/indice_dono-apagar-cota', indice);
  const hibrido = createHybridPropostasStore(createFirestorePropostasStore(db2), blobStore);
  assert.equal((await hibrido.listar(100, 'dono-apagar-cota', { force: true })).length, 0);
  // Cliente: fila local de exclusoes + remocao imediata da lista.
  const calc = fs.readFileSync(new URL('../modules/crm-calc-cal-docs.js', import.meta.url), 'utf8');
  for (const trecho of ['crmPropostasApagarFila', 'enfileirarApagar', 'processarFilaApagar', 'semFilaApagar', 'apagarLocalEnfileirar', 'exclusão definitiva ficou na fila']) {
    assert.ok(calc.includes(trecho), trecho);
  }
});
