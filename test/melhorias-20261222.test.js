// Melhorias 22/12/2026 (itens 3,5,6,7,8) — regras puras, sem rede/produção.
// Item 1 (isolamento/papéis) é provado no E2E (e2e/tests). Item 4 não existe.
import test from 'node:test';
import assert from 'node:assert/strict';
import '../modules/crm-melhorias-20261222.js';
import '../modules/crm-push.js';
import { pushAtivado, validarInscricao, montarPayloadPush, enviarPush } from '../lib/push.js';

const m = globalThis.crmMelhorias;
const AGORA = new Date('2026-12-22T12:00:00');

test('6: origem estruturada só com evidência (SM1/OF1/LEAD1/SITE1)', () => {
  assert.equal(m.extrairOrigem({ codigoOrigem: 'SM1' }).codigo, 'SM1');
  assert.equal(m.extrairOrigem({ obs: 'veio pelo OF1 ontem' }).codigo, 'OF1');
  assert.equal(m.extrairOrigem({ etiquetas: ['Cliente Tráfego pago', 'LEAD1'] }).codigo, 'LEAD1');
  assert.equal(m.extrairOrigem({ quiz: { codigo: 'SITE1' } }).codigo, 'SITE1');
  const sem = m.extrairOrigem({ origem: 'Indicação', obs: 'sem código' });
  assert.equal(sem.codigo, null);
  assert.equal(sem.estado, 'sem-evidencia');
  // Código colado em outra palavra não conta como evidência.
  assert.equal(m.extrairOrigem({ obs: 'ASM12' }).codigo, null);
});

test('6: backfill é dry-run e não altera os leads', () => {
  const leads = [
    { id: '1', nome: 'A', obs: 'SM1' },
    { id: '2', nome: 'B', origem: 'Indicação' },
    { id: '3', nome: 'C', origemEstruturada: 'OF1' },
  ];
  const copia = JSON.parse(JSON.stringify(leads));
  const r = m.backfillOrigemDryRun(leads);
  assert.equal(r.dryRun, true);
  assert.equal(r.propostas.length, 1);
  assert.equal(r.propostas[0].patch.origemEstruturada, 'SM1');
  assert.deepEqual(r.semEvidencia, ['2']);
  assert.equal(r.jaEstruturados, 1);
  assert.deepEqual(leads, copia);
});

test('3: fila prioriza vencido > hoje > negociação, com motivos', () => {
  const fila = m.filaFollowUp([
    { id: 'futuro', nome: 'Futuro', status: 'Em Atendimento', dataRetorno: '2027-01-10', ultimoContato: '2026-12-22' },
    { id: 'vencido', nome: 'Vencido', status: 'Em Negociação', dataRetorno: '2026-12-20', ultimoContato: '2026-12-20' },
    { id: 'hoje', nome: 'Hoje', status: 'Em Atendimento', dataRetorno: '2026-12-22', ultimoContato: '2026-12-22' },
    { id: 'final', nome: 'Final', status: 'Convertido', dataRetorno: '2026-12-01' },
  ], AGORA);
  assert.deepEqual(fila.itens.map((i) => i.id), ['vencido', 'hoje', 'futuro']);
  assert.equal(fila.faixas.vencido, 1);
  assert.ok(fila.itens[0].motivos.some((x) => x.includes('vencido')));
});

test('3: chance só com dado registrado; sem dado é null', () => {
  assert.equal(m.chanceLead({}), null);
  assert.equal(m.chanceLead({ probabilidadeFechamento: 70 }), 70);
  assert.equal(m.chanceLead({ chance: 0.5 }), 50);
  const fila = m.filaFollowUp([{ id: 'x', nome: 'X', status: 'Novo' }], AGORA);
  assert.equal(fila.itens[0].chance, null);
});

test('5: qualidade detecta duplicado/inválido/sem evidência/parado (dry-run)', () => {
  const leads = [
    { id: '1', nome: 'A', telefone: '+55 11 90000-0000', email: 'a@example.invalid', codigoOrigem: 'SM1', cidade: 'SP', responsavelId: 'v1', status: 'Em Atendimento', ultimoContato: '2026-12-21' },
    { id: '2', nome: 'A2', telefone: '11900000000', email: 'a@example.invalid', codigoOrigem: 'SM1', cidade: 'SP', responsavelId: 'v1', status: 'Em Atendimento', ultimoContato: '2026-12-21' },
    { id: '3', nome: 'B', telefone: '123', origem: 'Indicação', status: 'Em Atendimento', ultimoContato: '2026-12-01' },
  ];
  const copia = JSON.parse(JSON.stringify(leads));
  const q = m.qualidadeBase(leads, AGORA);
  assert.equal(q.dryRun, true);
  assert.ok(q.duplicados.some((g) => g.tipo === 'telefone'));
  assert.ok(q.duplicados.some((g) => g.tipo === 'email'));
  assert.deepEqual(q.telefoneInvalido, ['3']);
  assert.deepEqual(q.origemSemEvidencia, ['3']);
  assert.deepEqual(q.parados7d, ['3']);
  assert.deepEqual(q.semResponsavel, ['3']);
  assert.deepEqual(leads, copia); // nada apagado/mesclado/alterado
});

test('5: telefone BR válido/inválido', () => {
  assert.equal(m.telefoneValidoBR('+5511900000000'), true);
  assert.equal(m.telefoneValidoBR('1130000000'), true);
  assert.equal(m.telefoneValidoBR('123'), false);
  assert.equal(m.telefoneValidoBR('11800000000'), false); // 11 díg sem 9
  assert.equal(m.telefoneValidoBR(''), false);
});

test('7: financeiro só confirmado; comissão/custo sem dado = null', () => {
  const fin = m.resumoFinanceiro({
    clients: [
      { status: 'Implantado', valorComDesconto: 300, qtdVidas: 2, codigoOrigem: 'SM1' },
      { status: 'Em Análise', valorComDesconto: 999, qtdVidas: 5, codigoOrigem: 'SM1' },
      { status: 'Desistiu', valorComDesconto: 888, qtdVidas: 1 },
    ],
    leads: [{ codigoOrigem: 'SM1' }, { codigoOrigem: 'SM1' }, { origem: 'Indicação' }],
    gastosMeta: {},
    comissaoPct: null,
  });
  assert.equal(fin.vendasConfirmadas, 1);
  assert.equal(fin.receitaConfirmada, 300);
  assert.equal(fin.comissaoEstimada, null);
  const sm1 = fin.porCodigo.find((r) => r.codigo === 'SM1');
  assert.equal(sm1.gastoMeta, null);
  assert.equal(sm1.custoPorLead, null);
});

test('7: com gasto informado e % confirmado, calcula custo e comissão', () => {
  const fin = m.resumoFinanceiro({
    clients: [{ status: 'Implantado', valorComDesconto: 300, qtdVidas: 2, codigoOrigem: 'SM1' }],
    leads: [{ codigoOrigem: 'SM1' }, { codigoOrigem: 'SM1' }],
    gastosMeta: { SM1: 100 },
    comissaoPct: 10,
  });
  assert.equal(fin.comissaoEstimada, 30);
  const sm1 = fin.porCodigo.find((r) => r.codigo === 'SM1');
  assert.equal(sm1.custoPorLead, 50);
  assert.equal(sm1.custoPorVenda, 100);
});

test('8: push desativado por padrão; payload sem dado sensível', async () => {
  assert.equal(pushAtivado({}), false);
  assert.equal(pushAtivado({ PUSH_ENABLED: 'true' }), false);
  const r = await enviarPush({ inscricoes: [], evento: { tipo: 'lead-novo' }, env: {} });
  assert.equal(r.estado, 'nao-ativado');
  assert.equal(r.enviados, 0);
  const payload = montarPayloadPush({ tipo: 'lead-novo', nome: 'TESTE', leadId: '1' });
  assert.equal(payload.url, '/leads');
  assert.ok(!JSON.stringify(payload).match(/\d{10,}/)); // sem telefone/documento
});

test('8: envio com transporte fake conta enviados/falhas/expiradas', async () => {
  const env = { PUSH_ENABLED: 'true', VAPID_PUBLIC_KEY: 'pub-teste', VAPID_PRIVATE_KEY: 'priv-teste', VAPID_SUBJECT: 'mailto:teste@example.invalid' };
  const inscricao = { endpoint: 'https://push.example.invalid/abc', keys: { p256dh: 'x', auth: 'y' } };
  assert.ok(validarInscricao(inscricao));
  assert.equal(validarInscricao({ endpoint: 'http://inseguro.example.invalid', keys: { p256dh: 'x', auth: 'y' } }), null);
  let chamadas = 0;
  const ok = await enviarPush({
    inscricoes: [inscricao], evento: { tipo: 'followup-vencendo', nome: 'TESTE' }, env,
    transporte: async () => { chamadas++; },
  });
  assert.equal(ok.enviados, 1);
  assert.equal(chamadas, 1);
  const expirada = await enviarPush({
    inscricoes: [inscricao], evento: {}, env,
    transporte: async () => { const e = new Error('gone'); e.statusCode = 410; throw e; },
  });
  assert.equal(expirada.falhas, 1);
  assert.equal(expirada.expiradas.length, 1);
});

test('8: cliente push sem chave não pede permissão (estado sem-chave)', () => {
  // Em Node não há navigator/PushManager: estado é nao-suportado, nunca ativo.
  const estado = globalThis.crmPush.estado();
  assert.notEqual(estado.estado, 'ativo');
  assert.equal(globalThis.crmPush.chavePublica(), '');
});
