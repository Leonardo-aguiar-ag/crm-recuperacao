import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {
  normalizarPermissoes, pode, normalizarMetas, normalizarComissoes,
  normalizarScripts, recortarConfig, validarNotaSatisfacao,
  resumoPublicoSatisfacao, podeAcessarRegistro, PERMISSOES_PADRAO,
} from '../lib/pos-venda.js';

// Etapa 4 (equipe e pos-venda) da lista 360 — 23/12/2026:
// itens 34, 35, 37, 38, 47, 48 e 49.

const modulo = fs.readFileSync(
  new URL('../modules/crm-360-equipe-pos-venda.js', import.meta.url), 'utf8');
const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const css = fs.readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
const regras = fs.readFileSync(
  new URL('../firebase/firestore.rules', import.meta.url), 'utf8');
const vercel = JSON.parse(fs.readFileSync(
  new URL('../vercel.json', import.meta.url), 'utf8'));
const satisfacaoHtml = fs.readFileSync(
  new URL('../satisfacao.html', import.meta.url), 'utf8');

function carregar() {
  const window = { localStorage: { getItem: () => null, setItem: () => {} } };
  const document = {
    body: { classList: { contains: () => false, toggle: () => {} } },
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: () => {},
    readyState: 'complete',
  };
  vm.runInNewContext(modulo, { window, document, setInterval: () => 0, setTimeout, console });
  return window.crm360Equipe;
}

const HOJE = new Date(2026, 11, 23); // 23/12/2026
const MEMBROS = [
  { uid: 'leo', nome: 'Leonardo', role: 'gerente' },
  { uid: 'ana', nome: 'Ana', role: 'vendedor' },
  { uid: 'bia', nome: 'Bia', role: 'vendedor' },
];
const CLIENTES = [
  { id: 'c1', nomeTitular: 'Maria', status: 'Implantado', data: '2026-12-10', responsavelId: 'ana', valorComDescontoNum: 400, qtdVidas: 2, planoEscolhido: 'Smart Up' },
  { id: 'c2', nomeTitular: 'João', status: 'Vendido', data: '2026-12-20', responsavelId: 'ana', valorComDescontoNum: 600, qtdVidas: 1, planoEscolhido: 'Nosso Médico' },
  { id: 'c3', nomeTitular: 'Rui', status: 'Implantado', data: '2026-12-05', responsavelId: 'bia', valorComDescontoNum: 300, qtdVidas: 3, planoEscolhido: 'Smart Up' },
  { id: 'c4', nomeTitular: 'Fora do mês', status: 'Implantado', data: '2026-11-15', responsavelId: 'ana', valorComDescontoNum: 999, planoEscolhido: 'Smart Up' },
  { id: 'c5', nomeTitular: 'Não fechou', status: 'Em negociação', data: '2026-12-21', responsavelId: 'bia', valorComDescontoNum: 888, planoEscolhido: 'Smart Up' },
];

test('item 34: metas, fechado no mês, projeção e ranking', () => {
  const eq = carregar();
  const { mes, linhas } = eq.montarMetasRanking(CLIENTES, MEMBROS, {
    ana: { vendas: 4, valor: 2000 }, bia: { vendas: null, valor: null },
  }, HOJE);
  assert.equal(mes, '2026-12');
  const ana = linhas.find(l => l.uid === 'ana');
  assert.equal(ana.fechadoVendas, 2);
  assert.equal(ana.fechadoValor, 1000);
  assert.equal(ana.progressoValor, 50);
  assert.equal(ana.faltaVendas, 2);
  assert.equal(ana.faltaValor, 1000);
  // Projecao: 1000 em 23 dias -> ritmo p/ 31 dias.
  assert.equal(ana.projecaoValor, Math.round(1000 / 23 * 31 * 100) / 100);
  assert.equal(linhas[0].uid, 'ana'); // ranking por valor fechado
  assert.equal(linhas[0].posicao, 1);
  const bia = linhas.find(l => l.uid === 'bia');
  assert.equal(bia.fechadoVendas, 1); // nao-fechado nao entra
  assert.equal(bia.progressoValor, null); // sem meta definida
});

test('item 35: comissão por vendedor/plano; sem % é "sem dado", nunca inventado', () => {
  const eq = carregar();
  const rel = eq.montarComissao(CLIENTES, MEMBROS, {
    ana: { padraoPct: 10, planos: { 'Smart Up': 20 } },
    // bia sem configuracao
  }, HOJE);
  const ana = rel.porVendedor.find(v => v.uid === 'ana');
  assert.equal(ana.linhas[0].pct, 20); // % do plano vence
  assert.equal(ana.linhas[0].comissao, 80);
  assert.equal(ana.linhas[1].pct, 10); // padrao
  assert.equal(ana.linhas[1].comissao, 60);
  assert.equal(ana.totalComissao, 140);
  const bia = rel.porVendedor.find(v => v.uid === 'bia');
  assert.equal(bia.configurado, false);
  assert.equal(bia.linhas[0].pct, null);
  assert.equal(bia.linhas[0].comissao, null);
  assert.equal(bia.totalComissao, null);
  assert.equal(bia.vendasSemDado, 1);
  const csv = eq.comissaoCsv(rel);
  assert.match(csv, /vendedor;cliente;plano/);
  assert.match(csv, /sem dado/);
  assert.match(csv, /"Ana";"Maria"/);
});

test('item 37: permissões padrão seguras, gerente nunca se tranca, recorte do servidor', () => {
  const eq = carregar();
  // Espelho tela x servidor.
  assert.deepEqual(
    JSON.parse(JSON.stringify(eq.PERMISSOES_PADRAO)),
    JSON.parse(JSON.stringify(PERMISSOES_PADRAO)));
  const p = normalizarPermissoes({ vendedor: { exportar: true }, gerente: { exportar: false } });
  assert.equal(p.vendedor.exportar, true);
  assert.equal(p.gerente.exportar, true); // gerente forcado
  assert.equal(p.supervisor.verComissao, false); // padrao seguro
  assert.equal(p.vendedor.verBaseToda, false);
  assert.equal(pode(null, 'supervisor', 'transferir'), true);
  assert.equal(pode(null, 'vendedor', 'transferir'), false);
  // Recorte: vendedor so a propria meta/comissao; supervisor metas da
  // equipe mas comissao so a dele; gerente tudo.
  const config = {
    metas: { ana: { vendas: 4, valor: 2000 }, bia: { vendas: 2, valor: 900 }, sup: { vendas: 1, valor: 100 } },
    comissoes: { ana: { padraoPct: 10, planos: {} }, bia: { padraoPct: 12, planos: {} }, sup: { padraoPct: 5, planos: {} } },
    permissoes: null, scripts: null,
  };
  const vend = recortarConfig(config, { uid: 'ana', role: 'vendedor' });
  assert.deepEqual(Object.keys(vend.metas), ['ana']);
  assert.deepEqual(Object.keys(vend.comissoes), ['ana']);
  const sup = recortarConfig(config, { uid: 'sup', role: 'supervisor', membrosEquipe: ['ana'] });
  assert.deepEqual(Object.keys(sup.metas).sort(), ['ana', 'sup']);
  assert.deepEqual(Object.keys(sup.comissoes), ['sup']); // sem valores da equipe
  const ger = recortarConfig(config, { uid: 'leo', role: 'gerente' });
  assert.deepEqual(Object.keys(ger.comissoes).sort(), ['ana', 'bia', 'sup']);
  // Validacoes do servidor.
  assert.equal(normalizarMetas({ ana: { vendas: -1, valor: 10 } }), null);
  assert.equal(normalizarComissoes({ ana: { padraoPct: 150, planos: {} } }), null);
  assert.equal(normalizarComissoes({ ana: { padraoPct: null, planos: {} } }).ana.padraoPct, null);
  assert.equal(normalizarScripts([{ titulo: '', texto: 'x' }]), null);
});

test('item 38: biblioteca de scripts/objeções com busca', () => {
  const eq = carregar();
  assert.ok(eq.SCRIPTS_PADRAO.length >= 10);
  const objecoes = eq.buscarScripts(eq.SCRIPTS_PADRAO, '', 'Objeções');
  assert.ok(objecoes.length >= 6);
  assert.ok(eq.buscarScripts(eq.SCRIPTS_PADRAO, 'caro').some(s => s.id === 'obj-preco'));
  assert.ok(eq.buscarScripts(eq.SCRIPTS_PADRAO, 'CAEPF').some(s => s.id === 'obj-cnpj'));
  // Nunca confirma carencia nem inventa preco nos scripts base.
  const carencia = eq.SCRIPTS_PADRAO.find(s => s.id === 'obj-carencia');
  assert.match(carencia.texto, /confirmo pra você antes/);
  for (const s of eq.SCRIPTS_PADRAO) assert.doesNotMatch(s.texto, /R\$\s?\d/);
});

test('item 47: indicação rastreada, código/link, agradecimento e relatório', () => {
  const eq = carregar();
  const registros = [
    { id: 'l1', tipo: 'lead', nome: 'Carlos', status: 'Convertido', indicacao: { indicadoPorNome: 'Maria Silva' } },
    { id: 'l2', tipo: 'lead', nome: 'Paula', status: 'Em Atendimento', indicacao: { indicadoPorNome: 'Maria Silva' } },
    { id: 'c9', tipo: 'cliente', nomeTitular: 'Rui', status: 'Implantado', indicacao: { indicadoPorNome: 'Maria Silva', agradecimentoEnviadoEm: '2026-12-01' } },
    { id: 'l3', tipo: 'lead', nome: 'Sem indicação', status: 'Novo' },
  ];
  const rel = eq.relatorioIndicacoes(registros);
  assert.equal(rel.length, 1);
  assert.equal(rel[0].indicados, 3);
  assert.equal(rel[0].fechados, 2);
  assert.equal(rel[0].aguardandoAgradecimento.length, 1);
  assert.equal(rel[0].aguardandoAgradecimento[0].nome, 'Carlos');
  assert.match(eq.codigoIndicacao('l1'), /^IND-[0-9A-Z]{6}$/);
  assert.equal(eq.codigoIndicacao('l1'), eq.codigoIndicacao('l1'));
  assert.match(eq.linkIndicacao('Maria Silva', 'IND-ABC123'), /wa\.me\/5511934152666/);
  assert.match(eq.mensagemAgradecimentoIndicacao('Maria Silva', 'Carlos'), /Maria, obrigado pela indicação do\(a\) Carlos/);
});

test('item 48: satisfação, nota baixa alerta, token público sem abrir o CRM', () => {
  const eq = carregar();
  const registros = [
    { id: 'c1', tipo: 'cliente', nomeTitular: 'Maria', satisfacao: { nota: 5, comentario: 'ótimo' } },
    { id: 'c2', tipo: 'cliente', nomeTitular: 'João', satisfacao: { nota: 2, comentario: 'demorou' } },
    { id: 'c3', tipo: 'cliente', nomeTitular: 'Rui', satisfacao: { nota: 1, resolvidoEm: '2026-12-20' } },
  ];
  const resumo = eq.resumoSatisfacao(registros);
  assert.equal(resumo.total, 3);
  assert.equal(resumo.media, 2.67);
  assert.equal(resumo.notasBaixas.length, 1); // resolvida sai do alerta
  assert.equal(resumo.notasBaixas[0].nome, 'João');
  const alertas = eq.alertasPosVenda(registros, HOJE);
  assert.ok(alertas.some(a => a.tipo === 'nota-baixa'));
  const notifs = eq.notificacoesPosVenda(
    registros.map(r => ({ ...r })), [], HOJE);
  assert.ok(notifs.some(n => n.titulo.includes('Nota baixa')));
  assert.deepEqual(validarNotaSatisfacao(5), { nota: 5 });
  assert.ok(validarNotaSatisfacao(6).erro);
  assert.ok(validarNotaSatisfacao(0).erro);
  const publico = resumoPublicoSatisfacao({
    primeiroNome: 'Maria', responsavelNome: 'Leonardo Aguiar',
    status: 'aberto', registroId: 'segredo', nota: 5,
  }, Date.now());
  assert.equal(publico.nota, null); // nota so depois de responder
  assert.equal(JSON.stringify(publico).includes('segredo'), false);
  // Escopo do registro p/ gerar link.
  assert.equal(podeAcessarRegistro({
    uid: 'ana', role: 'vendedor', ownerUid: 'leo',
    registro: { organizationId: 'leo', responsavelId: 'bia' },
  }), false);
  assert.equal(podeAcessarRegistro({
    uid: 'ana', role: 'vendedor', ownerUid: 'leo',
    registro: { organizationId: 'leo', responsavelId: 'ana' },
  }), true);
});

test('item 49: aniversário do dia, próximos e mensagem natural', () => {
  const eq = carregar();
  const registros = [
    { id: 'c1', tipo: 'cliente', nomeTitular: 'Maria Silva', dataNascimento: '1990-12-23' },
    { id: 'l1', tipo: 'lead', nome: 'João', dataNascimento: '1985-12-25' },
    { id: 'l2', tipo: 'lead', nome: 'Longe', dataNascimento: '1985-03-10' },
  ];
  const hoje = eq.aniversariosDoDia(registros, HOJE);
  assert.equal(hoje.length, 1);
  assert.equal(hoje[0].idade, 36);
  const proximos = eq.proximosAniversarios(registros, HOJE, 30);
  assert.deepEqual([...proximos.map(a => a.nome)], ['Maria Silva', 'João']);
  const msg = eq.mensagemAniversario('Maria Silva');
  assert.match(msg, /Maria/);
  assert.doesNotMatch(msg, /^(Olá|Bom dia|Boa noite)/);
  const alertas = eq.alertasPosVenda(registros, HOJE);
  assert.ok(alertas.some(a => a.tipo === 'aniversario'));
});

test('integração: aba, rota, notificações, regras, rewrites e sem envio automático', () => {
  assert.match(html, /data-tab="posVenda360Tab"/);
  assert.match(html, /id="posVenda360Tab"/);
  assert.match(html, /id="crm360EquipeHub"/);
  assert.match(html, /posVenda360Tab:\{route:'\/equipe-pos-venda'/);
  assert.match(html, /crm360Equipe\.notificacoesPosVenda\(clients,leadsData\)/);
  assert.match(html, /crm-360-equipe-pos-venda\.js/);
  assert.match(regras, /match \/satisfacao_links\/\{id\} \{\s*allow read, write: if false;/);
  assert.ok(vercel.rewrites.some(r => r.source === '/api/pos-venda'));
  assert.ok(vercel.rewrites.some(r => r.source === '/satisfacao/:token'
    && r.destination === '/satisfacao.html'));
  assert.ok(vercel.rewrites.some(r => r.source === '/equipe-pos-venda'));
  assert.match(satisfacaoHtml, /Pesquisa de satisfação/);
  assert.match(satisfacaoHtml, /\(11\) 93415-2666/);
  assert.match(css, /\.crm360e4-cartao\{[^}]*var\(--bg\)/);
  assert.match(css, /@media\(max-width:640px\)\{\.crm360e4-cartoes/);
  // Nenhum envio automatico: so copiar/exportar/abrir com clique.
  assert.doesNotMatch(modulo, /sendMessage|enviarMensagem|fetch\([^)]*whatsapp/i);
  assert.match(modulo, /Nada é enviado automaticamente/);
});
