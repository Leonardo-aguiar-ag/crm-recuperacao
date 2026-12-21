import test from 'node:test';
import assert from 'node:assert/strict';
import { requireActiveMemberHuman, requireHuman } from '../lib/botid.js';

// Foto de perfil recusada em 21/12/2026: dono logado no Brave recebeu
// "Acesso bloqueado pela protecao anti-robo" porque o Shields bloqueia
// o fingerprint do BotID. Membro ativo autenticado nao pode ser barrado
// por falso positivo; quem nao prova ser membro ativo continua barrado.

const req = { url: '/api/blob-upload?kind=foto&filename=foto.png', method: 'POST', headers: {} };
const robo = async () => ({ isBot: true });
const humano = async () => ({ isBot: false });

function coletor() {
  const respostas = [];
  return { respostas, sendJson: (res, status, body) => respostas.push({ status, body }) };
}
const erroAuth = (statusCode, message) => Object.assign(new Error(message), { statusCode });

test('botid: dono ativo classificado robo (Brave) envia foto mesmo assim', async () => {
  const { respostas, sendJson } = coletor();
  const user = await requireActiveMemberHuman(req, {}, sendJson,
    async () => ({ uid: 'dono', ownerUid: 'dono', isOwner: true }), robo);
  assert.equal(user.uid, 'dono');
  assert.deepEqual(respostas, []);
});

test('botid: vendedor ativo classificado robo tambem passa', async () => {
  const { respostas, sendJson } = coletor();
  const user = await requireActiveMemberHuman(req, {}, sendJson,
    async () => ({ uid: 'vend', ownerUid: 'dono', isOwner: false, role: 'vendedor' }), robo);
  assert.equal(user.uid, 'vend');
  assert.deepEqual(respostas, []);
});

test('botid: classificacao indisponivel nao barra membro ativo', async () => {
  const { sendJson } = coletor();
  const user = await requireActiveMemberHuman(req, {}, sendJson,
    async () => ({ uid: 'dono', ownerUid: 'dono', isOwner: true }),
    async () => { throw new Error('servico fora'); });
  assert.equal(user.uid, 'dono');
});

test('botid: pendente classificado robo recebe bloqueio anti-robo', async () => {
  const { respostas, sendJson } = coletor();
  const user = await requireActiveMemberHuman(req, {}, sendJson,
    async () => { throw erroAuth(403, 'Seu acesso ainda não foi liberado para arquivos.'); }, robo);
  assert.equal(user, null);
  assert.equal(respostas.length, 1);
  assert.equal(respostas[0].status, 403);
  assert.match(respostas[0].body.error, /anti-robô/);
});

test('botid: pendente humano recebe o erro de acesso, nao o arquivo', async () => {
  const { respostas, sendJson } = coletor();
  await assert.rejects(
    requireActiveMemberHuman(req, {}, sendJson,
      async () => { throw erroAuth(403, 'Seu acesso ainda não foi liberado para arquivos.'); }, humano),
    /ainda não foi liberado/);
  assert.deepEqual(respostas, []);
});

test('botid: sem token classificado robo e barrado; humano sem token leva 401', async () => {
  const a = coletor();
  assert.equal(await requireActiveMemberHuman(req, {}, a.sendJson,
    async () => { throw erroAuth(401, 'Autenticação obrigatória.'); }, robo), null);
  assert.equal(a.respostas[0].status, 403);
  const b = coletor();
  await assert.rejects(
    requireActiveMemberHuman(req, {}, b.sendJson,
      async () => { throw erroAuth(401, 'Autenticação obrigatória.'); }, humano),
    /Autenticação obrigatória/);
});

test('botid: requireHuman puro segue barrando robo (rota publica)', async () => {
  const { respostas, sendJson } = coletor();
  assert.equal(await requireHuman(req, {}, sendJson, robo), false);
  assert.equal(respostas[0].status, 403);
  assert.equal(await requireHuman(req, {}, sendJson, humano), true);
});
