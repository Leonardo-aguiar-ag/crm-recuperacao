import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

// Etapa 3 (propostas e WhatsApp) da lista 360 — 23/12/2026:
// itens 23 (+imagem), 24, 27, 28, 29, 30, 31 e 32.

const modulo = fs.readFileSync(
  new URL('../modules/crm-360-propostas-whatsapp.js', import.meta.url), 'utf8');
const calcCodigo = fs.readFileSync(
  new URL('../modules/crm-calc-cal-docs.js', import.meta.url), 'utf8');
const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const css = fs.readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
const agendarHtml = fs.readFileSync(new URL('../agendar.html', import.meta.url), 'utf8');
const regras = fs.readFileSync(
  new URL('../firebase/firestore.rules', import.meta.url), 'utf8');
const vercel = JSON.parse(fs.readFileSync(
  new URL('../vercel.json', import.meta.url), 'utf8'));

// Tabelas reais do repo (mesma fonte do cotador).
const prices = {};
for (const arquivo of ['praca-prices', 'notredame-prices', 'fortaleza-prices',
  'goiania-prices', 'filiais-prices', 'regional1-sp-prices']) {
  const dados = JSON.parse(fs.readFileSync(
    new URL(`../assets/data/${arquivo}.json`, import.meta.url), 'utf8'));
  Object.assign(prices, dados.prices);
}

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
  vm.runInNewContext(calcCodigo, { window, document, setInterval: () => 0, setTimeout, console });
  vm.runInNewContext(modulo, { window, document, setInterval: () => 0, setTimeout, console });
  return { whats: window.crm360Whats, calc: window.crmCalcCalDocs };
}

test('item 23: comparador na ordem dele, total/parcial, por pessoa e 1a com 75% OFF empresarial SP', () => {
  const { whats, calc } = carregar();
  const comp = whats.montarComparador(prices, {
    modalidade: 'pj', regiao: 'sp', idades: [34, 32],
    acomodacao: 'enfermaria', hoje: new Date(2026, 11, 23)
  }, calc);
  assert.deepEqual([...comp.colunas.map(c => c.chave)], ['smart', 'nosso', 'ambulatorial']);
  const [smart, nosso, amb] = comp.colunas;
  assert.equal(smart.plano, 'smart-up');
  assert.equal(nosso.plano, 'nosso-medico');
  assert.ok(smart.simulacao.mensalTotal > 0);
  assert.ok(smart.simulacao.mensalParcial > smart.simulacao.mensalTotal);
  assert.equal(smart.simulacao.linhas.length, 2);
  // 75% OFF so empresarial SP/RJ ate 31/12/2026.
  assert.equal(smart.simulacao.desconto75, true);
  assert.equal(smart.simulacao.primeiraTotal,
    Math.round(smart.simulacao.mensalTotal * 0.25 * 100) / 100);
  // Ambulatorial PJ em SP nao tem tabela: aviso, sem preco inventado.
  assert.equal(amb.simulacao, null);
  assert.match(amb.aviso, /Sem tabela|não tem versão ambulatorial/);
  const texto = whats.textoComparador(comp, 'Maria');
  assert.match(texto, /Smart Up/);
  assert.match(texto, /75% OFF/);
  assert.match(texto, /\(11\) 93415-2666/);
});

test('item 23: PF tem ambulatorial; Fortaleza sem Smart Up e sem 75% OFF; fora da campanha sem desconto', () => {
  const { whats, calc } = carregar();
  const pf = whats.montarComparador(prices, {
    modalidade: 'pf', regiao: 'sp', idades: [40], hoje: new Date(2026, 11, 23)
  }, calc);
  assert.equal(pf.colunas[2].plano, 'smart-up-ambulatorial');
  assert.ok(pf.colunas[2].simulacao.mensalParcial > 0);
  assert.equal(pf.colunas[0].simulacao.desconto75, false); // PF nunca
  const fort = whats.montarComparador(prices, {
    modalidade: 'pj', regiao: 'fortaleza', idades: [34, 32],
    hoje: new Date(2026, 11, 23)
  }, calc);
  assert.equal(fort.colunas[0].simulacao, null); // sem Linha Smart em Fortaleza
  assert.match(fort.colunas[0].aviso, /Sem tabela/);
  assert.equal(fort.colunas[1].plano, 'nosso-medico-fortaleza');
  assert.equal(fort.colunas[1].simulacao.desconto75, false); // Fortaleza fora da campanha
  assert.equal(fort.colunas[2].acomodacao, 'ambulatorial');
  const janeiro = whats.montarComparador(prices, {
    modalidade: 'pj', regiao: 'sp', idades: [34], hoje: new Date(2027, 0, 10)
  }, calc);
  assert.equal(janeiro.colunas[0].simulacao.desconto75, false);
});

test('item 23 complementar: imagem do comparador com logo, cliente, cargo e WhatsApp', () => {
  const { whats, calc } = carregar();
  const comp = whats.montarComparador(prices, {
    modalidade: 'pj', regiao: 'sp', idades: [34, 32, 5],
    hoje: new Date(2026, 11, 23)
  }, calc);
  const textos = [];
  const ctx = {
    fillStyle: '', strokeStyle: '', lineWidth: 1, font: '',
    createLinearGradient: () => ({ addColorStop: () => {} }),
    fillRect: () => {}, beginPath: () => {}, moveTo: () => {},
    arcTo: () => {}, closePath: () => {}, fill: () => {}, stroke: () => {},
    drawImage: () => {},
    measureText: t => ({ width: String(t).length * 14 }),
    fillText: t => textos.push(String(t))
  };
  const canvas = { width: 0, height: 0, getContext: () => ctx };
  whats.desenharComparadorCanvas(canvas, {
    comp, clienteNome: 'Maria Silva', referencia: 'dezembro/2026'
  }, { width: 680, height: 363 });
  assert.equal(canvas.width, 1080);
  assert.ok(canvas.height >= 1350, 'altura dinamica sem cortar');
  const tudo = textos.join('\n');
  assert.match(tudo, /Comparativo de planos/);
  assert.match(tudo, /Maria Silva/);
  assert.match(tudo, /Smart Up/);
  assert.match(tudo, /Nosso Médico/);
  assert.match(tudo, /Leonardo Aguiar · Especialista em Planos de Saúde/);
  assert.match(tudo, /WhatsApp \(11\) 93415-2666/);
  assert.match(modulo, /logo-nd-hv\.svg/); // logo exato do repo
  assert.match(modulo, /navigator\.share/);
  assert.match(modulo, /toBlob/);
});

test('item 24: simulador de coparticipacao total x parcial com tetos reais', () => {
  const { whats, calc } = carregar();
  const comp = whats.montarComparador(prices, {
    modalidade: 'pj', regiao: 'sp', idades: [34], hoje: new Date(2026, 11, 23)
  }, calc);
  const smart = comp.colunas[0].simulacao;
  const cop = calc.coparticipacaoPlano(smart);
  assert.ok(cop);
  // Smart Up grupo menor: consulta 30% ate R$ 20; parcial sem copart.
  const resultado = whats.simularCopart(cop, {
    consulta: { qtd: 2 }, urgencia: { qtd: 1 },
    exameSimples: { qtd: 2 }, demaisTerapias: { qtd: 4 }
  }, { total: smart.mensalTotal, parcial: smart.mensalParcial });
  assert.equal(resultado.usandoTeto, true);
  assert.equal(resultado.copartTotal, 2 * 20 + 55 + 2 * 15 + 4 * 42);
  assert.equal(resultado.copartParcial, 4 * 42); // parcial: so terapias
  assert.equal(resultado.custoMesParcial,
    Math.round((smart.mensalParcial + 168) * 100) / 100);
  // Com valor do procedimento: percentual limitado ao teto.
  const comValor = whats.simularCopart(cop, {
    consulta: { qtd: 1, valor: 100 }
  }, { total: smart.mensalTotal, parcial: smart.mensalParcial });
  assert.equal(comValor.copartTotal, 20); // 30% de 100 = 30, teto 20
  const barato = whats.simularCopart(cop, {
    consulta: { qtd: 1, valor: 50 }
  }, { total: smart.mensalTotal, parcial: smart.mensalParcial });
  assert.equal(barato.copartTotal, 15); // 30% de 50
  // Sem dado real: avisa, nao inventa.
  assert.match(whats.simularCopart(null, {}, {}).erro, /não invento/);
  assert.equal(whats.regraCopart('Sem coparticipação').tipo, 'sem');
  assert.equal(whats.regraCopart('Valor fixo R$ 42,00').valor, 42);
});

test('item 28: respostas rapidas com variaveis, sem saudacao e carencia sem promessa', () => {
  const { whats } = carregar();
  const categorias = new Set(whats.RESPOSTAS_PADRAO.map(r => r.categoria));
  for (const esperada of ['Objeção', 'Documentos', 'Fechamento', 'Carência']) {
    assert.ok(categorias.has(esperada), esperada);
  }
  for (const resposta of whats.RESPOSTAS_PADRAO) {
    assert.doesNotMatch(resposta.texto, /^(bom dia|boa tarde|boa noite|olá|oi[,!])/i,
      resposta.id);
  }
  const carencia = whats.RESPOSTAS_PADRAO.find(r => r.categoria === 'Carência');
  assert.match(carencia.texto, /não confirmo aproveitamento/);
  const preenchida = whats.preencherVariaveis(
    '{nome}, o {plano} em {cidade} fica {valor}/mês.',
    { nome: 'Maria', cidade: 'Guarulhos/SP', plano: 'Smart Up', valor: 'R$ 375,49' });
  assert.equal(preenchida.texto,
    'Maria, o Smart Up em Guarulhos/SP fica R$ 375,49/mês.');
  assert.deepEqual([...preenchida.faltantes], []);
  const faltando = whats.preencherVariaveis('{nome}, fica {valor}.', { nome: 'Maria' });
  assert.deepEqual([...faltando.faltantes], ['valor']);
  assert.doesNotMatch(faltando.texto, /\{valor\}/);
  const daFicha = whats.dadosVariaveisLead({
    nome: 'Maria Silva', cidade: 'Guarulhos', uf: 'SP',
    carteira: { planoAtual: 'Smart Up', valorMensal: 375.49 }
  });
  assert.equal(daFicha.nome, 'Maria');
  assert.equal(daFicha.cidade, 'Guarulhos/SP');
  assert.match(daFicha.valor, /375,49/);
  assert.match(modulo, /respostas_rapidas/); // biblioteca editavel por usuario
});

test('item 29: link/QR por campanha wa.me 2666 com codigo e historico', () => {
  const { whats } = carregar();
  for (const codigo of ['SM1', 'OF1', 'LEAD1', 'SITE1', 'NT1', 'INDICACAO']) {
    assert.ok(whats.CODIGOS_CAMPANHA.includes(codigo), codigo);
    const link = whats.linkCampanha(codigo);
    assert.ok(link.startsWith('https://wa.me/5511934152666?text='), link);
    assert.match(decodeURIComponent(link), new RegExp('text=' + codigo + ' '));
  }
  assert.equal(whats.codigoCampanhaValido('CALC1'), true);
  assert.equal(whats.codigoCampanhaValido('código com espaço'), false);
  assert.match(modulo, /links_whatsapp/); // historico por usuario
  assert.match(modulo, /window\.qrcode/); // QR local, sem terceiro
  assert.match(modulo, /Baixar QR/);
});

test('itens 30/31: notas internas fixadas e resumo de transferencia', () => {
  const { whats } = carregar();
  const nota = whats.novaNota('  prefere retorno à tarde  ',
    { uid: 'u1', nome: 'Léo' }, '2026-12-23T12:00:00.000Z');
  assert.equal(nota.texto, 'prefere retorno à tarde');
  assert.equal(nota.autorNome, 'Léo');
  assert.equal(whats.novaNota('   ', { uid: 'u1' }), null);
  const ordenadas = whats.ordenarNotas([
    { id: 'a', texto: 'antiga', em: '2026-12-20T00:00:00Z', fixada: false },
    { id: 'b', texto: 'fixada', em: '2026-12-19T00:00:00Z', fixada: true },
    { id: 'c', texto: 'nova', em: '2026-12-23T00:00:00Z', fixada: false }
  ]);
  assert.deepEqual([...ordenadas.map(n => n.id)], ['b', 'c', 'a']);
  const resumo = whats.resumoTransferencia({
    nome: 'Maria Silva', status: 'Em Negociação', cidade: 'Guarulhos', uf: 'SP',
    codigoOrigem: 'SM1', paraQuem: 'Família', idades: '34, 32',
    dataRetorno: '2026-12-26',
    notasInternas: [{ texto: 'quer comparar com o plano atual', fixada: true, autorNome: 'Léo' }]
  }, 'já recebeu o comparativo');
  assert.match(resumo, /Maria Silva/);
  assert.match(resumo, /SM1/);
  assert.match(resumo, /quer comparar/);
  assert.match(resumo, /já recebeu o comparativo/);
  assert.equal(whats.podeTransferir('gerente'), true);
  assert.equal(whats.podeTransferir('supervisor'), true);
  assert.equal(whats.podeTransferir('vendedor'), false);
  assert.match(modulo, /action: 'assign'/); // API da equipe valida o papel
  assert.match(modulo, /pedido-registrado/);
  assert.match(modulo, /notasInternas/);
});

test('item 32: catalogo Familia/MEI/Como funciona com copiar/baixar/abrir', () => {
  const { whats } = carregar();
  assert.deepEqual([...whats.CATALOGO.map(c => c.id)],
    ['familia', 'mei', 'como-funciona']);
  const mei = whats.CATALOGO.find(c => c.id === 'mei');
  assert.match(mei.texto, /75% OFF na 1ª mensalidade até 31\/12\/2026/);
  const texto = whats.textoCatalogo(mei, { nome: 'Maria Silva' });
  assert.match(texto, /^Maria, /);
  assert.match(texto, /WhatsApp \(11\) 93415-2666/);
  assert.match(modulo, /data-catalogo-copiar/);
  assert.match(modulo, /data-catalogo-baixar/);
  assert.match(modulo, /data-catalogo-whats/);
  assert.match(modulo, /data-ficha-catalogo/); // tambem da ficha
});

test('item 27: pagina publica, rota, regras e nenhum envio automatico', () => {
  assert.match(agendarHtml, /Agendar conversa/);
  assert.match(agendarHtml, /agendamento-publico\.js/);
  assert.match(agendarHtml, /noindex/);
  const fontes = vercel.rewrites.map(r => r.source);
  assert.ok(fontes.includes('/agendar/:token'));
  assert.ok(fontes.includes('/api/agendamento'));
  assert.ok(fontes.includes('/comparador-whatsapp'));
  assert.match(regras, /match \/agendamentos_links\/\{id\} \{\s+allow read, write: if false;/);
  // Hub alcancavel pelo menu e pela rota; script carregado.
  assert.match(html, /data-tab="whatsapp360Tab"/);
  assert.match(html, /id="crm360WhatsHub"/);
  assert.match(html, /crm-360-propostas-whatsapp\.js/);
  // Nenhum envio automatico: so copiar/baixar/abrir com clique.
  assert.doesNotMatch(modulo, /fetch\([^)]*wa\.me/);
  assert.match(css, /\.crm360-comparador-grade/);
  assert.match(css, /@media \(max-width:576px\)/);
});

// ---------- API de agendamento (item 27) ----------
import { createAgendamentoHandler, validarHorarios, podeAgendarLead }
  from '../lib/agendamento.js';

function fakeDb() {
  const docs = new Map();
  return {
    docs,
    async getDoc(path) { return docs.has(path) ? structuredClone(docs.get(path)) : null; },
    async setDoc(path, data) { docs.set(path, structuredClone(data)); },
    async patchDoc(path, data) {
      docs.set(path, { ...(docs.get(path) || {}), ...structuredClone(data) });
    },
    async createDocIfAbsent(path, data) {
      if (docs.has(path)) return false;
      docs.set(path, structuredClone(data));
      return true;
    },
    async query(collection, { where } = {}) {
      return [...docs.entries()]
        .filter(([path, data]) => path.startsWith(collection + '/')
          && (!where || data[where.field] === where.value))
        .map(([path, data]) => ({ id: path.split('/')[1], data: structuredClone(data) }));
    }
  };
}
function fakeRes() {
  return {
    statusCode: 0, body: null, headers: {},
    setHeader(k, v) { this.headers[k] = v; return this; },
    status(code) { this.statusCode = code; return this; },
    send(texto) { this.body = JSON.parse(texto); return this; }
  };
}
const DONO = 'uid-dono';
function handlerTeste(db, uid) {
  return createAgendamentoHandler({
    env: { CRM_LEAD_OWNER_UID: DONO },
    createDb: () => db,
    requireUser: async () => ({ uid, email: uid + '@exemplo.com' }),
    agora: () => new Date('2026-12-23T12:00:00.000Z'),
    novoToken: () => 'token-de-teste-1234567890abcd'
  });
}
const HORARIOS = ['2026-12-24T13:00:00.000Z', '2026-12-24T15:00:00.000Z'];

test('item 27 API: criar link, cliente escolhe, cai na ficha/agenda, remarca e cancela', async () => {
  const db = fakeDb();
  db.docs.set('leads/lead-1', {
    nome: 'Maria Silva', telefone: '11999998888', status: 'Em Atendimento',
    organizationId: DONO, userId: DONO, responsavelId: DONO, historicoAcoes: []
  });
  const handler = handlerTeste(db, DONO);
  let res = fakeRes();
  await handler({
    method: 'POST', url: '/api/agendamento?op=criar', headers: { host: 'crm.exemplo' },
    body: { leadId: 'lead-1', horarios: HORARIOS }
  }, res);
  assert.equal(res.statusCode, 201);
  const token = 'token-de-teste-1234567890abcd';
  assert.match(res.body.agendamento.link, new RegExp('/agendar/' + token + '$'));

  // Publico: sem leadId/telefone/notas no payload.
  res = fakeRes();
  await handler({ method: 'GET', url: `/api/agendamento?op=publico&token=${token}`, headers: {} }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.primeiroNome, 'Maria');
  assert.equal(res.body.horarios.length, 2);
  assert.equal(res.body.leadId, undefined);
  assert.doesNotMatch(JSON.stringify(res.body), /999998888/);

  const horarioId = res.body.horarios[0].id;
  res = fakeRes();
  await handler({
    method: 'POST', url: '/api/agendamento?op=escolher', headers: {},
    body: { token, horarioId, website: '' }
  }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.status, 'agendado');
  const lead = db.docs.get('leads/lead-1');
  assert.equal(lead.agendamento.status, 'agendado');
  assert.equal(lead.dataRetorno, '2026-12-24');
  assert.ok(lead.historicoAcoes.some(h => h.acao === 'agendamento'));
  const tarefa = [...db.docs.entries()].find(([p]) => p.startsWith('tarefas/agend-'));
  assert.ok(tarefa, 'tarefa na agenda');
  assert.equal(tarefa[1].status, 'aberta');
  assert.equal(tarefa[1].leadId, 'lead-1');
  assert.doesNotMatch(tarefa[0], new RegExp(token)); // token nao vaza no id

  // Remarcar p/ o segundo horario e depois cancelar.
  res = fakeRes();
  await handler({ method: 'GET', url: `/api/agendamento?op=publico&token=${token}`, headers: {} }, res);
  const segundo = res.body.horarios[1].id;
  res = fakeRes();
  await handler({
    method: 'POST', url: '/api/agendamento?op=escolher', headers: {},
    body: { token, horarioId: segundo }
  }, res);
  assert.equal(res.body.status, 'agendado');
  assert.equal(db.docs.get('leads/lead-1').agendamento.inicioIso, HORARIOS[1]);
  res = fakeRes();
  await handler({
    method: 'POST', url: '/api/agendamento?op=cancelar', headers: {}, body: { token }
  }, res);
  assert.equal(res.body.status, 'cancelado');
  assert.equal(db.docs.get('leads/lead-1').agendamento.status, 'cancelado');
  assert.equal([...db.docs.values()].find(d => d.agendamentoLink).status, 'cancelada');
});

test('item 27 API: escopo por papel, honeypot, horario passado e token invalido', async () => {
  const db = fakeDb();
  db.docs.set('usuarios/uid-vend', {
    role: 'vendedor', status: 'ativo', organizationId: DONO, nome: 'Vendedor'
  });
  db.docs.set('leads/lead-alheio', {
    nome: 'Outro', organizationId: DONO, userId: DONO, responsavelId: 'uid-outro'
  });
  db.docs.set('leads/lead-meu', {
    nome: 'Meu Lead', organizationId: DONO, userId: DONO, responsavelId: 'uid-vend'
  });
  const handler = handlerTeste(db, 'uid-vend');
  let res = fakeRes();
  await handler({
    method: 'POST', url: '/api/agendamento?op=criar', headers: { host: 'crm.exemplo' },
    body: { leadId: 'lead-alheio', horarios: HORARIOS }
  }, res);
  assert.equal(res.statusCode, 403); // vendedor so os dele
  res = fakeRes();
  await handler({
    method: 'POST', url: '/api/agendamento?op=criar', headers: { host: 'crm.exemplo' },
    body: { leadId: 'lead-meu', horarios: ['2026-12-20T13:00:00.000Z'] }
  }, res);
  assert.equal(res.statusCode, 400); // horario no passado
  res = fakeRes();
  await handler({
    method: 'POST', url: '/api/agendamento?op=criar', headers: { host: 'crm.exemplo' },
    body: { leadId: 'lead-meu', horarios: HORARIOS }
  }, res);
  assert.equal(res.statusCode, 201);
  const token = 'token-de-teste-1234567890abcd';
  // Honeypot preenchido = robo.
  res = fakeRes();
  await handler({
    method: 'POST', url: '/api/agendamento?op=escolher', headers: {},
    body: { token, horarioId: 'x', website: 'http://spam' }
  }, res);
  assert.equal(res.statusCode, 400);
  // Token invalido/inexistente nao vaza nada.
  res = fakeRes();
  await handler({ method: 'GET', url: '/api/agendamento?op=publico&token=curto', headers: {} }, res);
  assert.equal(res.statusCode, 404);
  assert.equal(podeAgendarLead({
    uid: 'uid-vend', role: 'vendedor', ownerUid: DONO,
    lead: { organizationId: DONO, responsavelId: 'uid-outro' }
  }), false);
  assert.match(validarHorarios([], Date.now()).erro, /ao menos um/);
});
