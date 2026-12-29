import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const src = fs.readFileSync(new URL('../modules/crm-operacao.js', import.meta.url), 'utf8');
const sandbox = { console, setInterval: () => 0, module: { exports: {} } };
sandbox.globalThis = sandbox; vm.runInNewContext(src, sandbox);
const op = sandbox.module.exports;
const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const sw = fs.readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
const ci = fs.readFileSync(new URL('../scripts/run-tests.sh', import.meta.url), 'utf8') + fs.readFileSync(new URL('../scripts/test-emulator.sh', import.meta.url), 'utf8');

test('4 duplicados por telefone com/sem 55 e plano de mescla', () => {
  const leads = [{id:'1',nome:'Maria',telefone:'+55 11 99999-0001',obs:'a',historicoStatus:[{para:'Novo'}]},
    {id:'2',nome:'Maria S',telefone:'11999990001',email:'m@x.com',cidade:'SP',obs:'b',historicoStatus:[{para:'Em Atendimento'}]},
    {id:'3',nome:'João',telefone:'11988880002'}];
  const g = op.gruposDuplicados(leads); assert.equal(g.length, 1); assert.equal(g[0].leads.length, 2);
  const p = op.planoMescla(g[0].leads); assert.equal(p.principal.id, '2'); assert.equal(p.historicoStatus.length, 2); assert.match(p.obs, /a|b/);
});
test('5 respostas rápidas preenchidas sem saudação', () => {
  assert.ok(op.RESPOSTAS.length >= 6);
  const t = op.preencherResposta(op.RESPOSTAS[0].texto, { nome: 'Lucia Silva' });
  assert.match(t, /^Lucia,/); assert.doesNotMatch(t, /bom dia|boa noite/i);
});
test('6 SLA alerta sem primeira resposta e negociação parada', () => {
  const agora = new Date('2026-12-21T12:00:00Z');
  assert.equal(op.slaLead({status:'Novo',abertura:'2026-12-21T11:00:00Z'}, agora).alerta, true);
  assert.equal(op.slaLead({status:'Em Negociação',abertura:'2026-12-18T12:00:00Z',ultimoContato:'2026-12-18T12:00:00Z',primeiroContatoEm:'2026-12-18T12:10:00Z'}, agora).alerta, true);
  assert.equal(op.slaLead({status:'Perfil Inválido',abertura:'2026-12-01T12:00:00Z'}, agora).alerta, false);
});
test('7 custo por código só com gasto informado', () => {
  const leads = [{codigo:'SM1',cidade:'SP',idades:'30',status:'Em Negociação'},{codigo:'SM1',status:'Novo'},{obs:'OF1',cidade:'SP',status:'Convertido'}];
  const r = op.custoPorCodigo(leads, op.parseGastoCsv('SM1 220,00\nOF1;165'));
  const sm1 = r.find(x => x.codigo === 'SM1');
  assert.equal(sm1.triagens, 1); assert.equal(sm1.custoTriagem, 220); assert.equal(sm1.custoProposta, 220);
  assert.equal(op.custoPorCodigo(leads, {})[0].gasto, null);
});
test('9 score prioriza CNPJ+triagem+negociação', () => {
  const agora = new Date('2026-12-21T12:00:00Z');
  const alto = op.scoreLead({obs:'MEI idades 30',cidade:'SP',status:'Em Negociação',valorProposta:600,ultimoContato:'2026-12-21T11:00:00Z'}, agora);
  const baixo = op.scoreLead({status:'Novo',ultimoContato:'2026-12-01T12:00:00Z'}, agora);
  assert.ok(alto.score >= 80); assert.ok(baixo.score < alto.score);
});
test('10/11/12 PWA push, defer pesado, alerta CI, módulo ligado', () => {
  assert.match(sw, /addEventListener\('push'/); assert.match(sw, /notificationclick/);
  assert.match(html, /defer src="https:\/\/cdn\.jsdelivr\.net\/npm\/chart\.js"/);
  assert.match(html, /crm-operacao\.js/);
  assert.match(ci, /Alertar falha do CI/);
  const manifest = JSON.parse(fs.readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'));
  assert.equal(manifest.display, 'standalone'); assert.ok(manifest.shortcuts.length >= 2);
});
test('14 próxima ação faltando/vencida/ok/final', () => {
  const agora = new Date('2026-12-21T12:00:00');
  assert.equal(op.proximaAcaoStatus({status:'Em Atendimento'}, agora).estado, 'faltando');
  assert.equal(op.proximaAcaoStatus({status:'Em Atendimento',proximaAcao:'ligar',proximaAcaoData:'2026-12-20'}, agora).estado, 'vencida');
  assert.equal(op.proximaAcaoStatus({status:'Em Atendimento',proximaAcao:'ligar',proximaAcaoData:'2026-12-22'}, agora).estado, 'ok');
  assert.equal(op.proximaAcaoStatus({status:'Convertido'}, agora).estado, 'final');
});
test('15 histórico só estruturado e importação colada', () => {
  const h = op.registrarHistorico({}, { texto: 'oi', origem: 'crm' });
  assert.equal(h.length, 1); assert.equal(h[0].origem, 'crm');
  assert.equal(op.registrarHistorico({}, { texto: '  ' }).length, 0);
  const imp = op.parseImportacaoWhatsApp('[21/12/2026, 10:00] Lucia: Quero sim\n[21/12/2026, 10:01] Leonardo: Perfeito');
  assert.equal(imp.length, 2); assert.equal(imp[0].autor, 'Lucia');
});
test('21-27 quente/resumo/sugestão/comparador/docs/agenda/rede', () => {
  const agora = new Date('2026-12-21T12:00:00Z');
  const l = {nome:'Lucia',cidade:'São Bernardo',uf:'SP',obs:'MEI idades 76',status:'Em Negociação',valorProposta:594.83,ultimoContato:'2026-12-21T11:00:00Z',historicoWhatsApp:[{texto:'vou falar com minha neta'}],proximaAcao:'ligar',proximaAcaoData:'2026-12-22'};
  assert.equal(op.leadQuente(l, agora).quente, true);
  assert.match(op.resumoConversa(l), /neta/);
  assert.ok(op.sugestaoMensagem(l).texto.length > 10);
  assert.equal(op.comparadorPropostas([l], [{nomeTitular:'A',valorComDescontoNum:100}])[0].valor, 100);
  assert.equal(op.documentosStatus({documentos:{'RG/CPF titular':true}}).faltam.length, 3);
  assert.equal(op.agendaRetornos([l], agora)[0].data, '2026-12-22');
  assert.equal(op.redePorCepOuCidade([{name:'H',city:'São Paulo - SP',cep:'01310-100',address:'Av Paulista'}], '01310').length, 1);
  assert.equal(op.redePorCepOuCidade([{name:'H',city:'Rio - RJ',cep:'20000-000'}], '01310').length, 0);
});

test('correções live: código em observacoes/etiquetas e linhas SM1/OF1/LEAD1/AMP1 sem gasto', () => {
  assert.equal(op.codigoLead({ observacoes: 'Campanha: SM1' }), 'SM1');
  assert.equal(op.codigoLead({ etiquetas: ['Cliente Tráfego pago', 'OF1'] }), 'OF1');
  const r = op.custoPorCodigo([{ observacoes: 'LEAD1' }], {});
  assert.equal(r.map(x => x.codigo).sort().join(','), 'AMP1,LEAD1,OF1,SM1');
  assert.ok(r.every(x => x.gasto === null));
});
test('correções live: origem/meta/pivot no enhancements', () => {
  const enh = fs.readFileSync(new URL('../modules/crm-enhancements.js', import.meta.url), 'utf8');
  assert.match(enh, /origemDe\(l\)/); assert.match(enh, /observacoes/);
  assert.match(enh, /metaSuspeita/); assert.match(enh, /parseValorBR\(value\)/);
  assert.match(enh, /Vendedor: nomeVendedor\(c\)/);
});
