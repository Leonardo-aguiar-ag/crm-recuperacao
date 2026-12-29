import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const js = readFileSync(new URL('../modules/crm-agenda-trello.js', import.meta.url), 'utf8');
const sw = readFileSync(new URL('../sw.js', import.meta.url), 'utf8');

test('agenda Trello: módulo carregado depois das ferramentas WhatsApp', () => {
  const features = html.indexOf('crm-multiwa-features.js');
  const agenda = html.indexOf('crm-agenda-trello.js?v=20261227-agenda-cadencia');
  assert.ok(features > -1 && agenda > features);
  const _swV = sw.match(/crm-recupera-v(\d+)-/); assert.ok(_swV && Number(_swV[1]) >= 127, 'SW bumpado (v127+)'); // cache bumpado pela frente seguinte
});

test('agenda Trello: quadro e linha do tempo na tela de tarefas existente', () => {
  assert.match(js, /agendaQuadroView/);
  assert.match(js, /agendaTimelineView/);
  assert.match(js, /Vencidas/);
  assert.match(js, /Próximos 7 dias/);
  assert.match(js, /Semana de/);
  assert.match(js, /tarefaSubTabs/);
});

test('agenda Trello: mover grava tarefa e follow-up, sem tocar webhook', () => {
  assert.match(js, /collection\('tarefas'\)\.doc\(id\)\.update/);
  assert.match(js, /collection\('leads'\)\.doc\(id\)\.update\(\{ followUpDate/);
  assert.doesNotMatch(js, /meta-whatsapp-webhook|metaWebhook/i);
});

test('agenda Trello: cadência e cancelada entram no quadro (contagem = Lista)', () => {
  assert.doesNotMatch(js, /if \(t\.status === 'cancelada'\) return/);
  assert.match(js, /cadencia: !!t\.cadencia/);
  assert.match(js, /⚡ Cadência/);
  assert.match(js, /🚫 Cancelada/);
  assert.match(html, /tarefas=lista\('tarefas'\);window\.tarefas=tarefas/);
  assert.match(html, /window\.tarefas=tarefas;_atualizarTelasTarefa/);
});

test('agenda Trello: responsivo celular no CSS do módulo', () => {
  assert.match(js, /@media \(max-width:576px\)/);
  assert.match(js, /flex-basis:82vw/);
  assert.match(js, /overflow-x:auto/);
});
