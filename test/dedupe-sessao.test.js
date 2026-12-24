import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const _ctx = { window: {}, crypto: globalThis.crypto, console };
vm.createContext(_ctx);
vm.runInContext(fs.readFileSync(new URL('../modules/crm-idempotencia-lead.js', import.meta.url), 'utf8'), _ctx);
const idem = _ctx.window.crmIdempotenciaLead;
const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');

test('double-save com a mesma chave: segundo envio e barrado em andamento e depois de concluido', () => {
  const trava = idem.criarTrava();
  const chave = idem.novaChave();
  assert.equal(trava.iniciar(chave).ok, true);
  // clique duplo enquanto salva
  const segundo = trava.iniciar(chave); assert.equal(segundo.ok, false); assert.equal(segundo.motivo, 'em-andamento');
  trava.concluir(chave, idem.docIdDaChave(chave));
  // replay apos concluir (ex.: fila offline reenviando)
  const replay = trava.iniciar(chave);
  assert.equal(replay.ok, false);
  assert.equal(replay.motivo, 'ja-salvo');
  assert.equal(replay.id, idem.docIdDaChave(chave));
});

test('doc id deterministico: replay grava no mesmo documento, nao cria outro', () => {
  const chave = 'abc-123_XYZ';
  assert.equal(idem.docIdDaChave(chave), 'lead_abc-123_XYZ');
  assert.equal(idem.docIdDaChave(chave), idem.docIdDaChave(chave));
});

test('cadastro legitimo novo (nova chave, mesmo telefone) nao e bloqueado', () => {
  const trava = idem.criarTrava();
  const a = idem.novaChave(), b = idem.novaChave();
  assert.notEqual(a, b);
  assert.equal(trava.iniciar(a).ok, true);
  trava.concluir(a, idem.docIdDaChave(a));
  assert.equal(trava.iniciar(b).ok, true);
  assert.notEqual(idem.docIdDaChave(a), idem.docIdDaChave(b));
});

test('falha libera a trava para tentar de novo com a mesma chave', () => {
  const trava = idem.criarTrava();
  const chave = idem.novaChave();
  assert.equal(trava.iniciar(chave).ok, true);
  trava.falhar(chave);
  assert.equal(trava.iniciar(chave).ok, true);
});

test('salvarNovoLead usa trava + set com id deterministico, sem add() aleatorio', () => {
  assert.match(html, /crm-idempotencia-lead\.js/);
  const trecho = html.slice(html.indexOf('async function salvarNovoLead'), html.indexOf('let _excluirLeadPendente'));
  assert.match(trecho, /_travaSalvarLead\.iniciar\(_chaveCriacaoLead\)/);
  assert.match(trecho, /db\.collection\('leads'\)\.doc\(docId\)\.set\(/);
  assert.doesNotMatch(trecho, /collection\('leads'\)\.add\(/);
  assert.match(html, /_chaveCriacaoLead=window\.crmIdempotenciaLead\?crmIdempotenciaLead\.novaChave\(\)/);
});

test('watchdog da sessao: timeout mostra login sem deslogar, com tentar de novo', () => {
  assert.match(html, /_armarWatchdogSessao/);
  assert.match(html, /_WATCHDOG_SESSAO_MS=10000/);
  const ini = html.indexOf('function _armarWatchdogSessao'); const trecho = html.slice(ini, html.indexOf('auth.onAuthStateChanged', ini));
  assert.match(trecho, /classList\.remove\('sessao-verificando'\)/);
  assert.match(trecho, /btnTentarNovamenteLogin/);
  assert.match(trecho, /A restauração da sessão demorou mais que o normal/);
  assert.doesNotMatch(trecho, /signOut/);
  // watchdog armado na carga inicial e ao entrar em verificacao
  assert.match(html, /_armarWatchdogSessao\(\);\n\nauth\.onAuthStateChanged/);
  assert.match(html, /_telaVerif\.style\.display='flex';_armarWatchdogSessao\(\)/);
});
