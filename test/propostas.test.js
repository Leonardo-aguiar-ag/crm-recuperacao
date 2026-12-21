import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import {
  gerarToken, tokenValido, sanitizarHtmlProposta, validarNovaProposta,
  linkWhatsapp, telefoneWhatsapp, slugCliente, cpfValido, cpfMascarado, etiquetasAutomaticas, linkQueroContratar,
} from '../lib/propostas.js';
import { createPropostasHandler, _resetLimitesPropostas } from '../api/propostas.js';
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
  const publica = fs.readFileSync(new URL('../proposta.html', import.meta.url), 'utf8') + fs.readFileSync(new URL('../modules/proposta-publica.js', import.meta.url), 'utf8');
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
  const publica = fs.readFileSync(new URL('../proposta.html', import.meta.url), 'utf8') + fs.readFileSync(new URL('../modules/proposta-publica.js', import.meta.url), 'utf8');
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
  const publica = fs.readFileSync(new URL('../proposta.html', import.meta.url), 'utf8') + fs.readFileSync(new URL('../modules/proposta-publica.js', import.meta.url), 'utf8');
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
  const publica = fs.readFileSync(new URL('../proposta.html', import.meta.url), 'utf8') + fs.readFileSync(new URL('../modules/proposta-publica.js', import.meta.url), 'utf8');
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
        // Precondition pedida pelo patchResumo (firestore-rest real
        // ainda ignora; aqui valida a intencao anti-ressurreicao).
        if (w.currentDocument && w.currentDocument.exists && !docs.has(w.path)) {
          const e = new Error('failed_precondition: document does not exist'); e.status = 400; throw e;
        }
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
    async query(collection, { where = null, orderBy = null, limit = 100, select = null } = {}) {
      const filtrados = [...docs.entries()]
        .filter(([path]) => path.startsWith(collection + '/'))
        .filter(([, doc]) => !where || doc[where.field] === where.value);
      if (orderBy) {
        const sinal = orderBy.direction === 'DESCENDING' ? -1 : 1;
        filtrados.sort((a, b) => sinal * String(a[1][orderBy.field] || '').localeCompare(String(b[1][orderBy.field] || '')));
      }
      return filtrados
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

// --- Auditoria 19:02: custo, poda, backfill, race, limites ---
function contarFirestore(db) {
  const cont = { leituras: [], commits: [] };
  const getOriginal = db.getDoc.bind(db);
  const commitOriginal = db.commit.bind(db);
  db.getDoc = async (path, opts) => { cont.leituras.push(path); return getOriginal(path, opts); };
  db.commit = async (writes) => { cont.commits.push(writes.map(w => w.path)); return commitOriginal(writes); };
  cont.zerar = () => { cont.leituras = []; cont.commits = []; };
  cont.escritas = () => cont.commits.reduce((a, c) => a + c.length, 0);
  return cont;
}
const resumoBase = (extra = {}) => ({
  clienteNome: 'Maria Silva', plano: 'Smart Up', mensalTotal: 336.56, mensalParcial: 448.73,
  validadeDias: 7, expiraEm: '2026-12-22T16:00:00.000Z', slug: 'maria-silva', statusComercial: 'enviada', ...extra,
});

test('auditoria custo: abertura 1 leitura, beacon 1 leitura e sem indice, aceite 1 leitura', async () => {
  _resetCachesPropostas(); _resetLimitesPropostas();
  const db = fakeFirestore();
  const cont = contarFirestore(db);
  const store = createFirestorePropostasStore(db);
  const token = 'R'.repeat(32);
  let instante = '2026-12-15T16:00:00.000Z';
  const handler = createPropostasHandler({
    requireDono: dono, createStore: async () => store,
    agora: () => instante, novoToken: () => token,
  });
  let res = fakeRes();
  await handler({ ...reqBase, method: 'POST', url: '/api/propostas', body: corpo }, res);
  assert.equal(res.statusCode, 201);

  cont.zerar();
  res = fakeRes();
  await handler({ ...reqBase, method: 'GET', url: '/api/propostas?token=' + token }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(cont.leituras.length, 1, 'abertura le so o documento');
  assert.equal(cont.escritas(), 2, 'abertura grava doc+indice atomico');

  // Beacon 1 (primeira leitura): 1 leitura de meta.
  cont.zerar();
  res = fakeRes();
  await handler({ ...reqBase, method: 'POST', url: '/api/propostas?action=leitura',
    body: { token, sessao: 'sessao-1', segundos: 60, pagina: 2 } }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(cont.leituras.length, 1, 'beacon le so a meta');
  // Beacon 2 (so tempo): 1 leitura, 1 escrita (sem indice).
  cont.zerar();
  res = fakeRes();
  await handler({ ...reqBase, method: 'POST', url: '/api/propostas?action=leitura',
    body: { token, sessao: 'sessao-1', segundos: 120, pagina: 2 } }, res);
  assert.equal(cont.leituras.length, 1);
  assert.equal(cont.escritas(), 1, 'beacon comum nao atualiza indice');
  // Beacon repetido sem delta: zero escrita.
  cont.zerar();
  res = fakeRes();
  await handler({ ...reqBase, method: 'POST', url: '/api/propostas?action=leitura',
    body: { token, sessao: 'sessao-1', segundos: 120, pagina: 2 } }, res);
  assert.equal(cont.escritas(), 0);
  // Sessao invalida: 400 barato, sem leitura.
  cont.zerar();
  res = fakeRes();
  await handler({ ...reqBase, method: 'POST', url: '/api/propostas?action=leitura',
    body: { token, sessao: 'sessao com espaco!', segundos: 10, pagina: 1 } }, res);
  assert.equal(res.statusCode, 400);
  assert.equal(cont.leituras.length, 0);

  cont.zerar();
  res = fakeRes();
  await handler({ ...reqBase, method: 'POST', url: '/api/propostas?action=aceite',
    body: { token, nome: 'Maria Silva', cpf: '529.982.247-25' } }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(cont.leituras.length, 1, 'aceite le so a meta');
  assert.equal(cont.escritas(), 2, 'aceite grava doc+indice');
  // CPF puro nao fica gravado em lugar nenhum.
  assert.ok(!JSON.stringify([...db.docs.values()]).includes('52998224725'));
  assert.equal(db.docs.get('propostas/' + token).resumo.aceite.cpf, undefined);
  assert.equal(db.docs.get('propostas/' + token).resumo.aceite.cpfMascarado, '***.982.247-**');
  // Segundo aceite nao sobrescreve o primeiro.
  res = fakeRes();
  await handler({ ...reqBase, method: 'POST', url: '/api/propostas?action=aceite',
    body: { token, nome: 'Outra Pessoa', cpf: '111.444.777-35' } }, res);
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.error, 'aceite_ja_registrado');
  assert.equal(db.docs.get('propostas/' + token).resumo.aceite.nome, 'Maria Silva');

  const publica = fs.readFileSync(new URL('../proposta.html', import.meta.url), 'utf8') + fs.readFileSync(new URL('../modules/proposta-publica.js', import.meta.url), 'utf8');
  assert.ok(publica.includes('setInterval(enviarLeitura, 60000)'));
  assert.ok(!publica.includes('15000'));
  assert.ok(!publica.includes('paginaMaxima = idx; enviarLeitura()'));
  assert.ok(publica.includes('visibilitychange'));
  assert.ok(publica.includes('pagehide'));
});

test('auditoria poda: indice ultimas 100, apagadas 100, sessoes ultimas 20', async () => {
  _resetCachesPropostas(); _resetLimitesPropostas();
  const db = fakeFirestore();
  const store = createFirestorePropostasStore(db);
  // Criar 101: poda na escrita mantem indice em 100, sai a mais antiga.
  for (let i = 0; i < 101; i++) {
    const token = 'T' + String(i).padStart(31, '0');
    await store.criar(token, {
      html: '<article class="prop-folha">poda</article>', resumo: resumoBase(),
      criadoEm: `2026-12-15T16:${String(Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}.000Z`,
      userId: 'dono-poda',
    });
  }
  let indice = db.docs.get('propostas_migracao/indice_dono-poda');
  assert.equal(Object.keys(indice.itens).length, 100);
  assert.equal(indice.itens['T' + '0'.padStart(31, '0')], undefined);
  assert.ok(indice.itens['T' + '100'.padStart(31, '0')]);

  // Indice legado estourado e podado na listagem.
  const itens = {}, apagadas = {};
  for (let i = 0; i < 105; i++) {
    itens['U' + String(i).padStart(31, '0')] = { ...resumoBase(), criadoEm: `2026-12-10T00:00:${String(i % 60).padStart(2, '0')}.000Z`, userId: 'dono-poda2' };
    apagadas['V' + String(i).padStart(31, '0')] = `2026-12-10T01:00:${String(i % 60).padStart(2, '0')}.000Z`;
  }
  db.docs.set('propostas_migracao/indice_dono-poda2', { userId: 'dono-poda2', completa: true, itens, apagadas });
  _resetCachesPropostas();
  const rows = await store.listar(100, 'dono-poda2', { force: true });
  assert.equal(rows.length, 100);
  indice = db.docs.get('propostas_migracao/indice_dono-poda2');
  assert.equal(Object.keys(indice.itens).length, 100);
  assert.equal(Object.keys(indice.apagadas).length, 100);

  // Sessoes de leitura: ultimas 20.
  const token = 'W'.repeat(32);
  await store.criar(token, { html: '<article class="prop-folha">s</article>', resumo: resumoBase(), criadoEm: '2026-12-15T16:00:00.000Z', userId: 'dono-poda' });
  for (let i = 0; i < 25; i++) {
    await store.registrarLeitura(token, { sessao: 'sessao-' + i, segundos: 10 + i, pagina: 1 },
      `2026-12-15T17:00:${String(i).padStart(2, '0')}.000Z`);
  }
  const meta = await store.obterMeta(token);
  assert.equal(Object.keys(meta.sessoesLeitura).length, 20);
  assert.ok(meta.sessoesLeitura['sessao-24']);
  assert.equal(meta.sessoesLeitura['sessao-0'], undefined);
  assert.equal(await store.registrarLeitura(token, { sessao: 'x'.repeat(65), segundos: 1, pagina: 1 }, '2026-12-15T18:00:00.000Z'), null);
});

test('auditoria backfill: orderBy desc, truncou nao completa, mescla indice relido', async () => {
  _resetCachesPropostas(); _resetLimitesPropostas();
  const db = fakeFirestore();
  for (let i = 0; i < 105; i++) {
    const token = 'X' + String(i).padStart(31, '0');
    db.docs.set('propostas/' + token, {
      userId: 'dono-backfill', criadoEm: `2026-12-15T10:${String(Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}.000Z`,
      resumo: resumoBase({ criadoEm: `2026-12-15T10:${String(Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}.000Z`, userId: 'dono-backfill' }),
      htmlGzip: '',
    });
  }
  const store = createFirestorePropostasStore(db);
  const rows = await store.listar(100, 'dono-backfill', { force: true });
  assert.equal(rows.length, 100);
  assert.equal(rows.parcial, true, 'truncou: lista parcial');
  assert.equal(rows[0].id, 'X' + '104'.padStart(31, '0'), 'mais nova primeiro');
  assert.ok(!rows.some(r => r.id === 'X' + '0'.padStart(31, '0')), 'antigas fora do teto');
  const indice = db.docs.get('propostas_migracao/indice_dono-backfill');
  assert.equal(indice.completa, false, 'truncou nao marca completa');
  assert.equal(Object.keys(indice.itens).length, 100);

  // Mutacao durante a consulta grava item no indice: mescla relida nao perde.
  _resetCachesPropostas();
  const db2 = fakeFirestore();
  for (const [token, nome] of [['Y'.repeat(32), 'Um'], ['Z'.repeat(32), 'Dois']]) {
    db2.docs.set('propostas/' + token, {
      userId: 'dono-mescla', criadoEm: '2026-12-15T10:00:00.000Z',
      resumo: resumoBase({ clienteNome: nome, criadoEm: '2026-12-15T10:00:00.000Z', userId: 'dono-mescla' }), htmlGzip: '',
    });
  }
  const queryOriginal = db2.query.bind(db2);
  const nova = 'N' + '9'.repeat(31);
  db2.query = async (...a) => {
    const resultado = await queryOriginal(...a);
    db2.docs.set('propostas_migracao/indice_dono-mescla', {
      userId: 'dono-mescla', completa: false,
      itens: { [nova]: { ...resumoBase({ clienteNome: 'Nova Durante Consulta' }), criadoEm: '2026-12-15T11:00:00.000Z', atualizadoEm: '2026-12-15T11:00:00.000Z', userId: 'dono-mescla' } },
      apagadas: {},
    });
    return resultado;
  };
  const store2 = createFirestorePropostasStore(db2);
  const rows2 = await store2.listar(100, 'dono-mescla', { force: true });
  assert.ok(rows2.some(r => r.id === nova), 'item novo do indice nao se perde no backfill');
  assert.ok(db2.docs.get('propostas_migracao/indice_dono-mescla').itens[nova]);
  assert.equal(db2.docs.get('propostas_migracao/indice_dono-mescla').completa, true);
});

test('auditoria race: patch nao ressuscita apagada, aceite encerrada/expirada, CPF legado', async () => {
  _resetCachesPropostas(); _resetLimitesPropostas();
  const db = fakeFirestore();
  const store = createFirestorePropostasStore(db);
  const token = 'A' + '7'.repeat(31);
  await store.criar(token, { html: '<article class="prop-folha">r</article>', resumo: resumoBase(), criadoEm: '2026-12-15T16:00:00.000Z', userId: 'dono-race' });
  const metaAntiga = await store.obterMeta(token);
  assert.equal(await store.apagar(token, 'dono-race'), true);
  // Beacon atrasado com meta velha nao ressuscita (tombstone mesma instancia).
  assert.equal(await store.registrarLeitura(token, { sessao: 'sessao-1', segundos: 30, pagina: 2 }, '2026-12-15T16:10:00.000Z', metaAntiga), null);
  assert.equal(db.docs.has('propostas/' + token), false);

  // Sem tombstone (outra instancia): precondition barra a ressurreicao.
  const token2 = 'B' + '7'.repeat(31);
  await store.criar(token2, { html: '<article class="prop-folha">r</article>', resumo: resumoBase(), criadoEm: '2026-12-15T16:00:00.000Z', userId: 'dono-race' });
  const meta2 = await store.obterMeta(token2);
  db.docs.delete('propostas/' + token2);
  _resetCachesPropostas();
  assert.equal(await store.registrarAcesso(token2, '2026-12-15T16:10:00.000Z', meta2), null);
  assert.equal(db.docs.has('propostas/' + token2), false, 'doc parcial nao ressuscita');

  // Aceite em fechada/perdida e expirada nao registra.
  const blob = fakeBlob(); blob.del = async (paths) => { paths.forEach(x => blob.arquivos.delete(x)); };
  const storeBlob = createPropostasStore(blob);
  let instante = '2026-12-15T16:00:00.000Z';
  const token3 = 'C' + '7'.repeat(31);
  const handler = createPropostasHandler({
    requireDono: dono, createStore: async () => storeBlob,
    agora: () => instante, novoToken: () => token3,
  });
  let res = fakeRes();
  await handler({ ...reqBase, method: 'POST', url: '/api/propostas', body: corpo }, res);
  assert.equal(res.statusCode, 201);
  res = fakeRes();
  await handler({ ...reqBase, method: 'PATCH', url: '/api/propostas', body: { id: token3, patch: { statusComercial: 'fechada' } } }, res);
  assert.equal(res.statusCode, 200);
  res = fakeRes();
  await handler({ ...reqBase, method: 'POST', url: '/api/propostas?action=aceite',
    body: { token: token3, nome: 'Maria Silva', cpf: '529.982.247-25' } }, res);
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.error, 'proposta_encerrada');
  instante = '2026-12-30T16:00:00.000Z';
  res = fakeRes();
  await handler({ ...reqBase, method: 'POST', url: '/api/propostas?action=aceite',
    body: { token: token3, nome: 'Maria Silva', cpf: '529.982.247-25' } }, res);
  assert.equal(res.statusCode, 410);

  // Legado com CPF puro: leitura tolera e so expoe mascarado.
  const db3 = fakeFirestore();
  const token4 = 'D' + '7'.repeat(31);
  db3.docs.set('propostas/' + token4, {
    userId: 'dono-legado', criadoEm: '2026-12-15T16:00:00.000Z', htmlGzip: '',
    resumo: resumoBase({ aceite: { nome: 'Maria Silva', cpf: '52998224725', aceitoEm: '2026-12-15T17:00:00.000Z' } }),
  });
  const metaLegada = await createFirestorePropostasStore(db3).obterMeta(token4);
  assert.equal(metaLegada.aceite.cpf, undefined);
  assert.equal(metaLegada.aceite.cpfMascarado, '***.982.247-**');
});

test('auditoria limites: rate-limit, token inexistente barato, JSON 400, lote e validade', async () => {
  _resetCachesPropostas(); _resetLimitesPropostas();
  const store = fakeStore();
  let aberturasStore = 0;
  const obterOriginal = store.obter.bind(store);
  store.obter = async (...a) => { aberturasStore++; return obterOriginal(...a); };
  const handler = createPropostasHandler({
    requireDono: dono, createStore: async () => store,
    relogio: () => 1000000,
    limitesPublicos: { aberturaIp: 3, aberturaToken: 10, leituraIp: 10, leituraToken: 10, aceiteIp: 10, aceiteToken: 10 },
  });
  const inexistente = 'Q'.repeat(32);
  let res = fakeRes();
  await handler({ ...reqBase, method: 'GET', url: '/api/propostas?token=' + inexistente }, res);
  assert.equal(res.statusCode, 404);
  assert.equal(aberturasStore, 1);
  res = fakeRes();
  await handler({ ...reqBase, method: 'GET', url: '/api/propostas?token=' + inexistente }, res);
  assert.equal(res.statusCode, 404);
  assert.equal(aberturasStore, 1, 'cache negativo: sem reler token inexistente');
  res = fakeRes();
  await handler({ ...reqBase, method: 'GET', url: '/api/propostas?token=' + inexistente }, res);
  assert.equal(res.statusCode, 404);
  res = fakeRes();
  await handler({ ...reqBase, method: 'GET', url: '/api/propostas?token=' + inexistente }, res);
  assert.equal(res.statusCode, 429);
  assert.equal(res.headers['Retry-After'], '60');

  // JSON invalido e corpo nao-objeto: 400, nao 500.
  _resetLimitesPropostas();
  res = fakeRes();
  await handler({ ...reqBase, method: 'POST', url: '/api/propostas', body: '{quebrado' }, res);
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.error, 'json_invalido');
  res = fakeRes();
  await handler({ ...reqBase, method: 'PATCH', url: '/api/propostas', body: '[1,2]' }, res);
  assert.equal(res.statusCode, 400);

  // Lote: dedupe, resultado por id, >100 erro claro.
  _resetLimitesPropostas();
  const blob = fakeBlob(); blob.del = async (paths) => { paths.forEach(x => blob.arquivos.delete(x)); };
  const store2 = createPropostasStore(blob);
  let n = 0;
  let instante = '2026-12-15T16:00:00.000Z';
  const handler2 = createPropostasHandler({
    requireDono: dono, createStore: async () => store2,
    agora: () => instante, novoToken: () => 'E' + String(++n).padStart(31, '0'),
  });
  for (let i = 0; i < 2; i++) {
    res = fakeRes();
    await handler2({ ...reqBase, method: 'POST', url: '/api/propostas', body: corpo }, res);
    assert.equal(res.statusCode, 201);
  }
  const id1 = 'E' + '1'.padStart(31, '0'), id2 = 'E' + '2'.padStart(31, '0');
  res = fakeRes();
  await handler2({ ...reqBase, method: 'PATCH', url: '/api/propostas',
    body: { ids: [id1, id1, id2, 'invalido', 'F' + '9'.repeat(31)], patch: { statusComercial: 'negociando' } } }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.propostas.length, 2);
  assert.equal(res.body.resultados.length, 4, 'dedupe sem repetir id');
  assert.deepEqual(res.body.resultados.map(r => r.ok), [true, true, false, false]);
  assert.equal(res.body.resultados[2].error, 'id_invalido');
  assert.equal(res.body.resultados[3].error, 'proposta_nao_encontrada');
  res = fakeRes();
  await handler2({ ...reqBase, method: 'PATCH', url: '/api/propostas',
    body: { ids: Array.from({ length: 101 }, (_, i) => 'G' + String(i).padStart(31, '0')), patch: { statusComercial: 'negociando' } } }, res);
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.error, 'lote_muito_grande');
  res = fakeRes();
  await handler2({ ...reqBase, method: 'DELETE', url: '/api/propostas', body: { ids: [id1, id1] } }, res);
  assert.equal(res.body.apagadas, 1);
  assert.equal(res.body.resultados.length, 1);

  // validadeDias PATCH recalcula expiraEm; invalido e erro (renovar idem).
  res = fakeRes();
  await handler2({ ...reqBase, method: 'PATCH', url: '/api/propostas', body: { id: id2, patch: { validadeDias: 10 } } }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.propostas[0].validadeDias, 10);
  assert.equal(res.body.propostas[0].expiraEm, '2026-12-25T16:00:00.000Z');
  res = fakeRes();
  await handler2({ ...reqBase, method: 'PATCH', url: '/api/propostas', body: { id: id2, patch: { validadeDias: 'abc' } } }, res);
  assert.equal(res.statusCode, 400);
  res = fakeRes();
  await handler2({ ...reqBase, method: 'PATCH', url: '/api/propostas', body: { id: id2, action: 'renovar', validadeDias: 0 } }, res);
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.error, 'validade_invalida');
  res = fakeRes();
  await handler2({ ...reqBase, method: 'PATCH', url: '/api/propostas', body: { id: id2, action: 'renovar' } }, res);
  assert.equal(res.statusCode, 400, 'renovar sem dias nao vira 7 silencioso');

  // Rotulo total x parcial no Quero contratar.
  assert.ok(decodeURIComponent(linkQueroContratar({ clienteNome: 'Maria', plano: 'Smart Up', mensalTotal: 100 }))
    .includes('coparticipação total de'));
  assert.ok(decodeURIComponent(linkQueroContratar({ clienteNome: 'Maria', plano: 'Smart Up', mensalTotal: 100, mensalParcial: 130 }))
    .includes('coparticipação parcial de'));
});

test('auditoria caches/freio: teto LRU de metas, freio Blob de modulo, outro dono nao falha', async () => {
  _resetCachesPropostas(); _resetLimitesPropostas();
  const db = fakeFirestore();
  for (let i = 0; i < 250; i++) {
    const token = 'H' + String(i).padStart(31, '0');
    db.docs.set('propostas/' + token, {
      userId: 'dono-lru', criadoEm: '2026-12-15T16:00:00.000Z', htmlGzip: '',
      resumo: resumoBase({ userId: 'dono-lru' }),
    });
  }
  const store = createFirestorePropostasStore(db);
  for (let i = 0; i < 250; i++) await store.obterMeta('H' + String(i).padStart(31, '0'));
  db.getDoc = async () => { const e = new Error('quota 429'); e.status = 429; throw e; };
  // Mais recente segue no cache (fallback cota); antiga foi expulsa pelo teto.
  assert.ok(await store.obterMeta('H' + '249'.padStart(31, '0')));
  await assert.rejects(() => store.obterMeta('H' + '0'.padStart(31, '0')), /quota/);

  // Freio do Blob sobrevive a recriar o hibrido (timestamp de modulo).
  _resetCachesPropostas();
  const db2 = fakeFirestore();
  let listagensBlob = 0;
  const ruim = 'J' + '8'.repeat(31);
  const blobStore = {
    async listar() { listagensBlob++; return [{ id: ruim, data: { clienteNome: 'Ruim', userId: 'dono-freio', criadoEm: '2026-12-15T15:00:00.000Z' } }]; },
    async obter() { return null; },
    async obterMeta() { return null; },
  };
  const hibrido1 = createHybridPropostasStore(createFirestorePropostasStore(db2), blobStore);
  await hibrido1.listar(100, 'dono-freio', { force: true });
  assert.equal(listagensBlob, 1);
  const hibrido2 = createHybridPropostasStore(createFirestorePropostasStore(db2), blobStore);
  const rows = await hibrido2.listar(100, 'dono-freio');
  assert.equal(listagensBlob, 1, 'freio de modulo: novo store nao lista Blob de novo');
  assert.equal(rows.parcial, true);

  // Legada so de outro dono: migracao completa, sem parcial/falha.
  _resetCachesPropostas();
  const db3 = fakeFirestore();
  const blobOutro = {
    async listar() { return [{ id: 'K' + '8'.repeat(31), data: { clienteNome: 'Outro', userId: 'outro-dono', criadoEm: '2026-12-15T15:00:00.000Z' } }]; },
    async obter() { return null; },
    async obterMeta() { return null; },
  };
  const hibrido3 = createHybridPropostasStore(createFirestorePropostasStore(db3), blobOutro);
  const rows3 = await hibrido3.listar(100, 'dono-sozinho', { force: true });
  assert.equal(rows3.length, 0);
  assert.equal(rows3.parcial, false);
  assert.equal(db3.docs.get('propostas_migracao/blob').completa, true);
});

test('menores auditoria: sanitizador allowlist barra payloads do regex antigo', () => {
  const payloads = [
    '<div class="prop-folha"><img src="x"onerror="alert(1)"></div>',
    '<div class="prop-folha" /onclick=alert(1)>oi</div>',
    '<div class="prop-folha"><svg><animate/onbegin=alert(1)></svg></div>',
    '<div class="prop-folha"><script>alert(1)</div>',
    '<div class="prop-folha"><area href="&#106;avascript:alert(1)"><map><area href="https://evil.example"></map></div>',
    '<div class="prop-folha"><img srcset="https://evil.example/a.png 1x" src="https://evil.example/p.png"></div>',
    '<div class="prop-folha"><p style=background:url(https://evil.example/x)>oi</p><div style="position:fixed;inset:0;z-index:99999">x</div></div>',
    '<div class="prop-folha" id="propAceiteBtn" name="propAceiteNome">oi</div>',
    '<div class="prop-folha"><isindex formaction="javascript:alert(1)"></div>',
  ];
  for (const payload of payloads) {
    const h = sanitizarHtmlProposta(payload);
    assert.doesNotMatch(h, /onerror|onclick|onbegin|javascript:|evil\.example|srcset|position:fixed|propAceite|<script|<svg|<area|<isindex/i, payload + ' -> ' + h);
  }
  const ok = sanitizarHtmlProposta(folha);
  assert.ok(ok.includes('prop-folha')); assert.ok(ok.includes('src="/logo-nd-hv.svg')); assert.ok(ok.includes('Corretora Amels'));
  const t0 = Date.now();
  sanitizarHtmlProposta('<div class="prop-folha">' + '<script'.repeat(20000) + '</div>');
  assert.ok(Date.now() - t0 < 2000, 'sem ReDoS');
});

test('permissoes abas: propostas por papel/escopo, pendente sem acesso', async () => {
  const store = fakeStore();
  const DONO_UID = 'uid-dono-prop';
  const perfis = {
    'uid-vend-a': { role: 'vendedor', status: 'ativo', organizationId: DONO_UID, supervisorId: 'uid-sup' },
    'uid-vend-b': { role: 'vendedor', status: 'ativo', organizationId: DONO_UID, supervisorId: 'uid-sup' },
    'uid-sup': { role: 'supervisor', status: 'ativo', organizationId: DONO_UID },
    'uid-gerente': { role: 'gerente', status: 'ativo', organizationId: DONO_UID },
    'uid-pend': { role: 'vendedor', status: 'pendente', organizationId: DONO_UID },
  };
  let atual = DONO_UID;
  let seq = 0;
  // requireMembro simulando o padrao (perfil ativo da org).
  const { podeAcessarPropostaLink } = await import('../lib/equipe.js');
  const membroDe = uid => uid === DONO_UID
    ? { uid, ownerUid: DONO_UID, organizationId: DONO_UID, role: 'gerente', isOwner: true,
        profile: { role: 'gerente', status: 'ativo', organizationId: DONO_UID } }
    : { uid, ownerUid: DONO_UID, organizationId: DONO_UID,
        role: perfis[uid].role, isOwner: false, profile: perfis[uid] };
  const h = createPropostasHandler({
    requireMembro: async () => {
      const p = perfis[atual];
      if (atual !== DONO_UID && (!p || p.status !== 'ativo')) {
        const e = new Error('Seu acesso ainda não foi liberado para propostas. Aguarde a aprovação do Leonardo.');
        e.statusCode = 403; throw e;
      }
      return membroDe(atual);
    },
    createStore: async () => store,
    novoToken: () => String(++seq).padStart(32, 'P'),
  });
  const criarComo = async uid => {
    atual = uid;
    const res = fakeRes();
    await h({ ...reqBase, method: 'POST', url: '/api/propostas', body: corpo }, res);
    assert.equal(res.statusCode, 201, uid);
    return res.body.id;
  };
  const idDono = await criarComo(DONO_UID);
  const idA = await criarComo('uid-vend-a');
  const idB = await criarComo('uid-vend-b');
  const listarComo = async uid => {
    atual = uid;
    const res = fakeRes();
    await h({ ...reqBase, method: 'GET', url: '/api/propostas?action=list' }, res);
    return res;
  };
  assert.deepEqual((await listarComo('uid-vend-a')).body.propostas.map(p => p.id), [idA]);
  assert.deepEqual((await listarComo('uid-vend-b')).body.propostas.map(p => p.id), [idB]);
  assert.deepEqual((await listarComo('uid-sup')).body.propostas.map(p => p.id).sort(), [idA, idB].sort());
  for (const uid of ['uid-gerente', DONO_UID]) {
    assert.equal((await listarComo(uid)).body.total, 3, uid);
  }
  const pend = await listarComo('uid-pend');
  assert.equal(pend.statusCode, 403);
  assert.equal(JSON.stringify(pend.body).includes('Maria Silva'), false);
  // Status/editar/excluir fora do escopo = nao encontrada, nada muda.
  atual = 'uid-vend-a';
  let res = fakeRes();
  await h({ ...reqBase, method: 'PATCH', url: '/api/propostas',
    body: { id: idB, patch: { statusComercial: 'fechada' } } }, res);
  assert.equal(res.statusCode, 404);
  res = fakeRes();
  await h({ ...reqBase, method: 'DELETE', url: '/api/propostas', body: { id: idDono } }, res);
  assert.equal(res.body.apagadas, 0);
  // Dentro do escopo funciona.
  res = fakeRes();
  await h({ ...reqBase, method: 'PATCH', url: '/api/propostas',
    body: { id: idA, patch: { statusComercial: 'negociando' } } }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.propostas[0].statusComercial, 'negociando');
  // Legada do dono nao vaza p/ vendedor/supervisor.
  const legada = { userId: DONO_UID, clienteNome: 'Legada' };
  assert.equal(podeAcessarPropostaLink({ uid: 'uid-vend-a', profile: perfis['uid-vend-a'], ownerUid: DONO_UID, data: legada }), false);
  assert.equal(podeAcessarPropostaLink({ uid: 'uid-sup', profile: perfis['uid-sup'], ownerUid: DONO_UID, data: legada }), false);
  assert.equal(podeAcessarPropostaLink({ uid: 'uid-gerente', profile: perfis['uid-gerente'], ownerUid: DONO_UID, data: legada }), true);
});
