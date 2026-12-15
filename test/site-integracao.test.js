// Integração painel → site Hapvida ponta a ponta (Firestore/auth falsos):
// rascunho não vaza para a config pública, publicar reflete com versão e
// histórico, restaurar republica, validação bloqueia e só o dono escreve
// (App Check só monitoramento, Brave aceito 15/12/2026). Nasceu do episódio 15/12/2026: campanha publicada com data final
// 31/01/2027 e o site mostrando a data antiga por minutos (cache).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createSiteAdminHandler } from '../api/site-admin.js';
import { createSiteConfigHandler, expirarCacheSiteConfig } from '../api/site-config.js';
import {
  SITE_CONFIG_CACHE_CONTROL, configsEqual, defaultConfig, panelState,
} from '../lib/site-config.js';
import { appCheckEnforced, verifyAppCheckToken } from '../lib/app-check.js';

const DONO = 'uid-leonardo';
const CAMPANHA = {
  banner: null,
  campaign: { discount75Enabled: true, endsAt: '2027-01-31', label: '75% OFF na 1ª mensalidade' },
  texts: {}, testimonials: null, prices: null,
};

function fakeDb() {
  const docs = new Map();
  return {
    docs,
    async getDoc(path) { return docs.has(path) ? structuredClone(docs.get(path)) : null; },
    async setDoc(path, data) { docs.set(path, structuredClone(data)); },
    async commit(writes) {
      for (const w of writes) docs.set(w.path, structuredClone(w.data));
    },
    async query(collection) {
      return [...docs.entries()]
        .filter(([path]) => path.startsWith(collection + '/'))
        .map(([path, data]) => ({ id: path.split('/').pop(), data: structuredClone(data) }))
        .sort((a, b) => b.data.version - a.data.version);
    },
  };
}

function fakeRes() {
  return {
    statusCode: null, headers: {}, body: null,
    status(code) { this.statusCode = code; return this; },
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; return this; },
    send(body) { this.body = body; return this; },
    json() { return JSON.parse(this.body); },
  };
}

function montar({ uid = DONO, defaults = null, db: dbInjetado = null } = {}) {
  const db = dbInjetado || fakeDb();
  // Caches injetados por cenário: em produção são Maps de módulo
  // compartilhados entre requests; aqui cada montar() isola o seu, e o
  // admin expira o MESMO cache público que o handler público lê.
  const cachePublico = { entrada: null };
  const admin = createSiteAdminHandler({
    requireUser: async () => ({ uid, email: 'dono@exemplo.com' }),
    createDb: () => ({ ...db }), // cliente novo por request, como em produção
    fetchDefaults: async () => defaults,
    ownerUid: DONO,
    cacheLeitura: new Map(),
    cacheMeta: new Map(),
    limparCachePublico: () => expirarCacheSiteConfig(cachePublico),
  });
  const publico = createSiteConfigHandler({ createDb: () => ({ ...db }), cache: cachePublico });
  const post = async payload => {
    const res = fakeRes();
    await admin({ method: 'POST', headers: {}, body: payload }, res);
    return { status: res.statusCode, body: res.json() };
  };
  const getPublico = async (headers = {}) => {
    const res = fakeRes();
    await publico({ method: 'GET', headers }, res);
    return { status: res.statusCode, headers: res.headers, body: res.json() };
  };
  return { db, post, getPublico };
}

test('rascunho salvo NÃO vaza para /api/site-config', async () => {
  const { post, getPublico } = montar();
  const salvo = await post({ action: 'saveDraft', config: CAMPANHA });
  assert.equal(salvo.status, 200);
  assert.ok(salvo.body.updatedAt);
  const pub = await getPublico();
  assert.equal(pub.body.version, 0);
  assert.deepEqual(pub.body.config, defaultConfig()); // site segue no padrão
});

test('publicar incrementa versão, grava publishedAt/histórico e reflete na config pública', async () => {
  const { db, post, getPublico } = montar();
  await post({ action: 'saveDraft', config: CAMPANHA });
  const pub1 = await post({ action: 'publish', config: CAMPANHA, confirm: true });
  assert.equal(pub1.status, 200);
  assert.equal(pub1.body.version, 1);
  assert.ok(!Number.isNaN(Date.parse(pub1.body.publishedAt)));
  assert.deepEqual(pub1.body.config, CAMPANHA);

  const pub = await getPublico();
  assert.equal(pub.body.version, 1);
  assert.equal(pub.body.publishedAt, pub1.body.publishedAt);
  assert.equal(pub.body.config.campaign.endsAt, '2027-01-31');

  // Histórico v1 + rascunho sincronizado com o publicado.
  assert.equal(db.docs.get('site_config_history/v1').version, 1);
  assert.deepEqual(db.docs.get('site_config/draft').config, CAMPANHA);

  const outra = { ...CAMPANHA, texts: { heroTitle: 'Novo título' } };
  const pub2 = await post({ action: 'publish', config: outra, confirm: true });
  assert.equal(pub2.body.version, 2);
  assert.equal((await getPublico()).body.config.texts.heroTitle, 'Novo título');
});

test('restaurar republica a config anterior como nova versão', async () => {
  const { post, getPublico } = montar();
  await post({ action: 'publish', config: CAMPANHA, confirm: true });
  await post({
    action: 'publish', confirm: true,
    config: { ...CAMPANHA, campaign: { ...CAMPANHA.campaign, endsAt: '2027-02-28' } },
  });
  const r = await post({ action: 'restore', historyId: 'v1', confirm: true });
  assert.equal(r.status, 200);
  assert.equal(r.body.version, 3);
  assert.equal(r.body.restoredFrom, 1);
  const pub = await getPublico();
  assert.equal(pub.body.version, 3);
  assert.equal(pub.body.config.campaign.endsAt, '2027-01-31');
  // Sem confirmação e id inválido não restauram nada.
  assert.equal((await post({ action: 'restore', historyId: 'v1' })).status, 400);
  assert.equal((await post({ action: 'restore', historyId: 'lixo', confirm: true })).status, 400);
  assert.equal((await getPublico()).body.version, 3);
});

test('validação server-side: preço zero/incompleto e depoimento sem autorização não publicam', async () => {
  const defaults = { keys: ['a.1', 'b.2'], prices: { 'a.1': 100, 'b.2': 200 } };
  const { post, getPublico } = montar({ defaults });

  const zero = await post({
    action: 'publish', confirm: true,
    config: { ...CAMPANHA, prices: { 'a.1': 0, 'b.2': 200 } },
  });
  assert.equal(zero.status, 400);
  assert.match(zero.body.message, /maior que zero/);

  const incompleto = await post({
    action: 'publish', confirm: true,
    config: { ...CAMPANHA, prices: { 'a.1': 100 } },
  });
  assert.equal(incompleto.status, 400);
  assert.deepEqual(incompleto.body.details.missing, ['b.2']);

  const semAutorizacao = await post({
    action: 'publish', confirm: true,
    config: {
      ...CAMPANHA,
      testimonials: [{ name: 'Maria', city: 'SP', text: 'Ótimo', authorized: false }],
    },
  });
  assert.equal(semAutorizacao.status, 400);
  assert.match(semAutorizacao.body.message, /autorização/);

  // Data/rótulo saneados: data inexistente e HTML recusam.
  assert.equal((await post({
    action: 'publish', confirm: true,
    config: { ...CAMPANHA, campaign: { discount75Enabled: true, endsAt: '2027-02-30', label: 'x' } },
  })).status, 400);
  assert.equal((await post({
    action: 'publish', confirm: true,
    config: { ...CAMPANHA, campaign: { discount75Enabled: true, endsAt: '2027-01-31', label: '<b>75%</b>' } },
  })).status, 400);

  // Nada do acima foi ao ar; tabela completa válida publica.
  assert.equal((await getPublico()).body.version, 0);
  const ok = await post({
    action: 'publish', confirm: true,
    config: { ...CAMPANHA, prices: { 'a.1': 110, 'b.2': 200 } },
  });
  assert.equal(ok.status, 200);
  assert.equal((await getPublico()).body.config.prices['a.1'], 110);
});

test('só o dono publica; dono sem App Check (Brave) lê e escreve', async () => {
  const outro = montar({ uid: 'uid-de-outra-pessoa' });
  assert.equal((await outro.post({ action: 'publish', config: CAMPANHA, confirm: true })).status, 403);
  assert.equal((await outro.post({ action: 'getState' })).status, 403);
  assert.equal((await outro.post({ action: 'saveDraft', config: CAMPANHA })).status, 403);
  assert.equal((await outro.post({ action: 'resetMetrics', confirmText: 'ZERAR' })).status, 403);

  // Brave reprova o token App Check: dono autenticado não pode ficar fora.
  const dono = montar();
  assert.equal((await dono.post({ action: 'saveDraft', config: CAMPANHA })).status, 200);
  assert.equal((await dono.post({ action: 'publish', config: CAMPANHA, confirm: true })).status, 200);
  assert.equal((await dono.post({ action: 'getState' })).status, 200);
  assert.equal((await dono.getPublico()).body.version, 1);

  // Sem confirm:true também não publica.
  const { post } = montar();
  assert.equal((await post({ action: 'publish', config: CAMPANHA })).status, 400);
});

test('getState degrada por fonte e 502 traz código de diagnóstico', async () => {
  const db = fakeDb();
  db.query = async () => { throw Object.assign(new Error('firestore_http_400'), { status: 400 }); };
  const { post } = montar({ db });
  const estado = await post({ action: 'getState' });
  assert.equal(estado.status, 200);
  assert.deepEqual(estado.body.unavailable, ['history']);
  assert.deepEqual(estado.body.history, []);

  const dbQuebrado = fakeDb();
  dbQuebrado.setDoc = async () => { throw new Error('firestore_http_503'); };
  const quebrado = montar({ db: dbQuebrado });
  const erro = await quebrado.post({ action: 'saveDraft', config: CAMPANHA });
  assert.equal(erro.status, 502);
  assert.match(erro.body.message, /código: saveDraft:firestore_http_503/);
});

test('cache da config pública protege quota Spark e CORS varia por Origin', async () => {
  // 15/12/2026 quota estourada: CDN 5 min + stale em 429; publicar reflete em ate 5 min.
  assert.match(SITE_CONFIG_CACHE_CONTROL, /max-age=0/);
  assert.match(SITE_CONFIG_CACHE_CONTROL, /must-revalidate/);
  assert.match(SITE_CONFIG_CACHE_CONTROL, /stale-while-revalidate/);
  const sMaxAge = Number(SITE_CONFIG_CACHE_CONTROL.match(/s-maxage=(\d+)/)[1]);
  assert.equal(sMaxAge, 300);

  const { post, getPublico } = montar();
  await post({ action: 'publish', config: CAMPANHA, confirm: true });
  const semOrigin = await getPublico();
  assert.equal(semOrigin.headers['cache-control'], SITE_CONFIG_CACHE_CONTROL);
  assert.equal(semOrigin.headers.vary, 'Origin'); // CDN não serve sem-CORS ao site
  assert.equal(semOrigin.headers['access-control-allow-origin'], undefined);
  const doSite = await getPublico({ origin: 'https://hapvida-saude-nine.vercel.app' });
  assert.equal(doSite.headers['access-control-allow-origin'], 'https://hapvida-saude-nine.vercel.app');
  assert.equal(doSite.body.config.campaign.endsAt, '2027-01-31');
});

test('estado do painel: publicado x alterações pendentes e botões', () => {
  const publicado = CAMPANHA;
  // Tela igual ao publicado: nada pendente, nenhum botão de escrita.
  assert.deepEqual(panelState({ publishedConfig: publicado, currentConfig: CAMPANHA }), {
    telaDiferePublicado: false, rascunhoSalvoDifere: false, telaIgualRascunhoSalvo: false,
    alteracoesNaoPublicadas: false, podePublicar: false, podeSalvarRascunho: false,
    podeDescartar: false,
  });
  // Editou e ainda não salvou: pode salvar, publicar e descartar.
  const editado = { ...CAMPANHA, texts: { heroTitle: 'Outro' } };
  let e = panelState({ publishedConfig: publicado, currentConfig: editado });
  assert.equal(e.alteracoesNaoPublicadas, true);
  assert.deepEqual([e.podeSalvarRascunho, e.podePublicar, e.podeDescartar], [true, true, true]);
  // Salvou o rascunho: Salvar desabilita (sem mudança), Publicar/Descartar seguem.
  e = panelState({ publishedConfig: publicado, draftConfig: editado, currentConfig: editado });
  assert.equal(e.telaIgualRascunhoSalvo, true);
  assert.deepEqual([e.podeSalvarRascunho, e.podePublicar, e.podeDescartar], [false, true, true]);
  // Desfez as edições na mão: tela = publicado, mas o rascunho salvo difere
  // — continua "alterações não publicadas" e dá para descartar o rascunho.
  e = panelState({ publishedConfig: publicado, draftConfig: editado, currentConfig: CAMPANHA });
  assert.equal(e.alteracoesNaoPublicadas, true);
  assert.deepEqual([e.podeSalvarRascunho, e.podePublicar, e.podeDescartar], [false, false, true]);
  // Ordem de chaves diferente não é alteração.
  assert.equal(configsEqual(
    { ...CAMPANHA, prices: { 'b.2': 200, 'a.1': 100 } },
    { texts: {}, testimonials: null, prices: { 'a.1': 100, 'b.2': 200 },
      campaign: { label: '75% OFF na 1ª mensalidade', endsAt: '2027-01-31', discount75Enabled: true },
      banner: null },
  ), true);
});

test('tela do painel: rótulos de estado, confirmação no site e token App Check', () => {
  const modulo = readFileSync(new URL('../modules/crm-site-hapvida.js', import.meta.url), 'utf8');
  assert.match(modulo, /Publicado em <strong>/);
  assert.match(modulo, /\(versão ' \+/);
  assert.match(modulo, /Alterações não publicadas/);
  assert.match(modulo, /Sem alterações pendentes/);
  assert.match(modulo, /Rascunho salvo em ' \+ dataHoraCurta/);
  assert.match(modulo, /ainda não está no site\. Clique em Publicar/);
  assert.match(modulo, /podeSalvarRascunho/);
  assert.match(modulo, /podeDescartar/);
  // Pós-publicar/restaurar confirma na config pública antes de dizer que foi.
  assert.match(modulo, /confirmarVersaoNoSite/);
  assert.match(modulo, /fetch\('\/api\/site-config\?confirmar='/);
  assert.match(modulo, /confirmada na configuração pública/);
  // Escritas mandam o token do App Check.
  assert.match(modulo, /X-Firebase-AppCheck/);
  assert.match(modulo, /firebase\.appCheck\(\)\.getToken\(!!forcarRenovar\)/);
  // Primeira publicação pós-App Check: espera o token, renova e repete uma
  // vez se o servidor recusar, com mensagem amigável no fim.
  assert.match(modulo, /ACOES_ESCRITA/);
  assert.match(modulo, /app_check_required' && !jaTentouAppCheck/);
  assert.match(modulo, /return apiAdmin\(payload, true\)/);
  assert.match(modulo, /verificação de segurança não foi concluída/);
});

test('App Check: token válido do projeto passa; ausente/errado não', async () => {
  assert.equal(appCheckEnforced({}), true);
  assert.equal(appCheckEnforced({ SITE_ADMIN_APP_CHECK: 'off' }), false);
  const verify = async (token, { issuer, audience }) => {
    assert.equal(issuer, 'https://firebaseappcheck.googleapis.com/347011763386');
    assert.equal(audience, 'projects/347011763386');
    if (token !== 'token-bom') throw new Error('invalido');
  };
  assert.equal(await verifyAppCheckToken('token-bom', { verify }), true);
  assert.equal(await verifyAppCheckToken('token-ruim', { verify }), false);
  assert.equal(await verifyAppCheckToken('', { verify }), false);
  assert.equal(await verifyAppCheckToken(null, { verify }), false);
});
