import test from 'node:test';
import assert from 'node:assert/strict';
import { selectNewLeadAlerts, leadAlertsMessage } from '../lib/lead-alerts.js';
import { sanitizeBackup, backupExportPayload } from '../lib/backup-export.js';
import { buildLeadDocument, buildUpdateFields } from '../lib/site-lead.js';

const base = {
  nome: 'Maria Teste', whatsapp: '11999990000', email: 'maria@example.com',
  cpf: '52998224725', consentimento_lgpd: 'sim', request_id: 'req-teste-1234',
  cidade: 'Osasco/SP', progresso_status: 'parcial',
};

test('ficha: operadora/vigencia/fonte mapeadas sem inventar', () => {
  const { doc } = buildLeadDocument({ ...base, operadora_atual: 'Amil', vigencia_atual: '2026-01-15', fonte_verificada: 'carteirinha' }, { ownerUid: 'dono' });
  assert.equal(doc.operadoraAtual, 'Amil');
  assert.equal(doc.vigenciaAtual, '2026-01-15');
  assert.equal(doc.fonteVerificada, 'carteirinha');
  const sem = buildLeadDocument({ ...base, plano_atual: 'Amil' }, { ownerUid: 'dono' }).doc;
  assert.equal(sem.operadoraAtual, '');
  assert.equal(sem.fonteVerificada, '');
  const invalida = buildLeadDocument({ ...base, vigencia_atual: '15/01/2026', fonte_verificada: 'chute' }, { ownerUid: 'dono' }).doc;
  assert.equal(invalida.vigenciaAtual, '');
  assert.equal(invalida.fonteVerificada, '');
});

test('update progressivo vazio nao apaga operadora/vigencia/fonte', () => {
  const { doc, iso } = buildLeadDocument(base, { ownerUid: 'dono' });
  const fields = buildUpdateFields(doc, iso);
  assert.equal(fields.operadoraAtual, undefined);
  assert.equal(fields.vigenciaAtual, undefined);
  assert.equal(fields.fonteVerificada, undefined);
});

test('alerta lead novo: dedupe, primeira vez sem despejar historico, sem CPF', () => {
  const rows = [
    { id: 'a', data: { nome: 'Ana', cidade: 'Santos', uf: 'SP', codigoAnuncio: 'SM1', abertura: '2026-12-17T12:00:00Z', cpf: '52998224725' } },
    { id: 'b', data: { nome: 'Beto', cidade: 'Osasco', uf: 'SP', quiz: { progresso: 'parcial' }, abertura: '2026-12-17T13:00:00Z' } },
  ];
  const first = selectNewLeadAlerts(rows, null, new Date('2026-12-17T14:00:00Z'));
  assert.equal(first.firstRun, true);
  assert.equal(first.alerts.length, 0);
  const second = selectNewLeadAlerts(
    [...rows, { id: 'c', data: { nome: 'Cida', cidade: 'Mauá', uf: 'SP', codigoAnuncio: 'LEAD1', abertura: '2026-12-17T15:00:00Z', cpf: '52998224725' } }],
    first.state, new Date('2026-12-17T16:00:00Z'));
  assert.equal(second.alerts.length, 1);
  assert.equal(second.alerts[0].nome, 'Cida');
  const msg = leadAlertsMessage(second.alerts);
  assert.match(msg, /Cida/);
  assert.doesNotMatch(msg, /529/);
  const third = selectNewLeadAlerts(rows, second.state, new Date('2026-12-17T17:00:00Z'));
  assert.equal(third.alerts.length, 0);
  assert.equal(leadAlertsMessage([]), null);
});

test('backup export: remove segredos, mantem dados, leitura/restauracao parse', () => {
  const payload = backupExportPayload({
    meta: { geradoEm: '2026-12-17' },
    dados: { leads: [{ id: '1', nome: 'Ana', cpf: '52998224725', token: 'x', senha: 'y', nested: { apiKey: 'z', ok: 1 } }] },
  }, new Date('2026-12-17T10:00:00Z'));
  const text = JSON.stringify(payload);
  assert.doesNotMatch(text, /"token"|"senha"|"apiKey"/);
  const parsed = JSON.parse(text);
  assert.equal(parsed.fileName, 'crm-backup.json');
  assert.equal(parsed.backup.dados.leads[0].nome, 'Ana');
  assert.equal(parsed.backup.dados.leads[0].nested.ok, 1);
  assert.deepEqual(sanitizeBackup({ a: [{ password: 'p', b: 2 }] }), { a: [{ b: 2 }] });
});
