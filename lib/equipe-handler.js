// POST /api/equipe — backend da equipe do CRM (gerente/supervisor/vendedor).
// JSON {action, ...} com Bearer Firebase ID token em todas as ações.
// organizationId = uid do dono (CRM_LEAD_OWNER_UID). Perfis em
// usuarios/{uid}, convites server-only em equipe_convites/{sha256(token)}
// (o token cru só aparece uma vez, no linkPath da criação), config do
// rodízio em equipe_config/{organizationId}.
// Respostas {ok:true, ...} / {ok:false, error:'codigo', message:'pt-BR'}.
import crypto from 'node:crypto';
import { requireFirebaseUser, sendJson } from './firebase-auth.js';
import { createFirestoreClient, parseServiceAccount, googleToken } from './firestore-rest.js';
import {
  chaveIp, criarLimitador, responderSeLimitado, corpoMuitoGrande, objetoSimples, logSeguranca,
} from './http-security.js';
import {
  mensagemEquipe, validarCadastroEmail, cleanText, cleanEmail, emailValido, uidValido, docIdValido,
  normalizeRole, rolePedidoValido, normalizeStatus, isActive, naOrganizacao,
  canManage, supervisorIdFor, publicProfile,
  hashInviteToken, generateInviteToken, inviteError, publicInvite, validadeConvite, supervisorValido,
  normalizeConfig, validateAssign, appendHistoricoAtribuicao,
  mapAuthUser, mergeMembers, registroDaOrganizacao, podeLerRegistro, consultasEscopadas, sanitizarProposta,
  sanitizarMetasAnalises, sanitizarRegistro,
} from './equipe.js';
import { patchOrigemEstruturada, planejarBackfillOrigem, carimbosTransicao } from './origem.js';
import { patchMetaConsentimento } from './meta-consentimento.js';
import { relatorioDuplicados, planoMescla, gruposDuplicados } from './duplicados.js';

// Equipe é pequena e autenticada: teto folgado por IP, balde apertado
// só para falha de autenticação (mesmo padrão dos outros endpoints).
const limiteGeral = criarLimitador({ limite: 300 });
const limiteFalhaAuth = criarLimitador({ limite: 30 });
// Cadastro publico: balde apertado por IP e por e-mail (hash).
const limiteCadastroIp = criarLimitador({ limite: 8 });
const limiteCadastroEmail = criarLimitador({ limite: 5 });
const MAX_CORPO_BYTES = 16 * 1024;

// Cache de configuracoes/pessoas da org (conserto de quota 22/12/2026):
// status/pracas/etc mudam raramente; sem cache, cada refresh de 30s do
// vendedor relia 8 colecoes de config em dobro. TTL curto, por org, so
// no processo da funcao (nada de dado de lead em cache).
const _cacheConfigOrg = new Map();
const CACHE_CONFIG_TTL_MS = 5 * 60 * 1000;
const CACHE_PESSOAS_TTL_MS = 60 * 1000;

class EquipeError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
    this.code = code;
  }
}
const fail = (status, code) => { throw new EquipeError(status, code); };

// Lista usuários do Firebase Auth via Identity Toolkit Admin REST com a
// service account (escopo identitytoolkit). Retorna só o mínimo seguro
// (mapAuthUser descarta hash/senha/salt). Lança em qualquer falha: quem
// chama degrada para authUnavailable e segue só com os perfis.
async function listAuthUsersPadrao(env) {
  const sa = parseServiceAccount(env.FIREBASE_SERVICE_ACCOUNT_JSON || '');
  if (!sa?.client_email || !sa?.private_key) throw new Error('auth_not_configured');
  const project = sa.project_id || env.FIREBASE_PROJECT_ID || 'crm-recuperacao';
  const token = await googleToken(sa, 'https://www.googleapis.com/auth/identitytoolkit');
  const url = `https://identitytoolkit.googleapis.com/v1/projects/${encodeURIComponent(project)}/accounts:query`;
  const users = [];
  let nextPageToken = '';
  for (let pagina = 0; pagina < 10; pagina += 1) {
    const r = await fetch(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        returnUserInfo: true, maxResults: 500,
        ...(nextPageToken ? { nextPageToken } : {}),
      }),
      signal: AbortSignal.timeout(12000),
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`identitytoolkit_http_${r.status}`);
    for (const raw of (Array.isArray(data.userInfo) ? data.userInfo : [])) {
      const user = mapAuthUser(raw);
      if (user) users.push(user);
    }
    nextPageToken = data.nextPageToken || '';
    if (!nextPageToken) break;
  }
  return users;
}

// Cria usuario no Firebase Auth via Identity Toolkit Admin REST
// (service account). O signup do cliente esta restrito
// (auth/admin-restricted-operation), entao o cadastro publico nasce
// aqui, no servidor. EMAIL_EXISTS vira erro com code proprio para o
// handler responder generico, sem vazar que o e-mail ja tem conta.
async function createAuthUserPadrao(env, { nome, email, senha }) {
  const sa = parseServiceAccount(env.FIREBASE_SERVICE_ACCOUNT_JSON || '');
  if (!sa?.client_email || !sa?.private_key) throw new Error('auth_not_configured');
  const project = sa.project_id || env.FIREBASE_PROJECT_ID || 'crm-recuperacao';
  const token = await googleToken(sa, 'https://www.googleapis.com/auth/identitytoolkit');
  const r = await fetch(
    `https://identitytoolkit.googleapis.com/v1/projects/${encodeURIComponent(project)}/accounts`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password: senha, displayName: nome, emailVerified: false }),
      signal: AbortSignal.timeout(12000),
    },
  );
  const data = await r.json().catch(() => ({}));
  if (!r.ok) {
    const msg = String(data?.error?.message || '');
    const erro = new Error(msg.includes('EMAIL_EXISTS') ? 'EMAIL_EXISTS' : 'auth_create_failed');
    erro.code = erro.message;
    throw erro;
  }
  const uid = data.localId || data.uid || '';
  if (!uid) throw new Error('auth_create_failed');
  return uid;
}

// Dependências injetáveis para teste (mesmo padrão de api/backup-crm.js).
function createEquipeHandler({
  env = process.env,
  createDb = createFirestoreClient,
  requireUser = requireFirebaseUser,
  now = () => new Date(),
  listAuthUsers = null,
  createAuthUser = null,
  randomToken = generateInviteToken,
} = {}) {
  const listarAuth = listAuthUsers || (() => listAuthUsersPadrao(env));
  const criarAuth = createAuthUser || (dados => createAuthUserPadrao(env, dados));

  return async function handler(req, res) {
    res.setHeader('Cache-Control', 'no-store');
    const responderErro = (status, code, extra = {}) =>
      sendJson(res, status, { ok: false, error: code, message: mensagemEquipe(code), ...extra });
    if (req.method !== 'POST') return responderErro(405, 'method_not_allowed');
    if (responderSeLimitado(res, limiteGeral.consumir(chaveIp(req, 'equipe')), sendJson)) {
      logSeguranca({ evento: 'rate_limit', endpoint: 'equipe', status: 429, motivo: 'geral' });
      return undefined;
    }
    let payload = req.body;
    if (typeof payload === 'string') {
      try { payload = JSON.parse(payload); } catch { return responderErro(400, 'invalid_json'); }
    }
    if (!objetoSimples(payload)) return responderErro(400, 'invalid_payload');
    // Salvar proposta carrega historico/dependentes/pagamentos: teto maior,
    // ainda limitado. Demais acoes seguem no teto apertado.
    const limiteCorpo = ['salvar-cliente', 'registro'].includes(cleanText(payload.action, 40))
      ? 512 * 1024 : MAX_CORPO_BYTES;
    if (corpoMuitoGrande(req.body, limiteCorpo)) {
      logSeguranca({ evento: 'payload_rejeitado', endpoint: 'equipe', status: 413, motivo: 'corpo_grande' });
      return responderErro(413, 'payload_too_large');
    }

    // ---- cadastro-email (publico, sem token) ----
    // Signup do cliente e restrito no Firebase; o servidor cria a
    // conta Auth + perfil pendente (vendedor, org do dono) sem acesso
    // a dado nenhum ate o Leonardo aprovar na aba Equipe. Resposta e
    // sempre a mesma generica, exista ou nao conta com o e-mail.
    if (cleanText(payload.action, 40) === 'cadastro-email') {
      const validacao = validarCadastroEmail(payload);
      if (!validacao.ok) return responderErro(400, 'cadastro_invalido');
      const chaveEmail = crypto.createHash('sha256')
        .update(`cadastro|${validacao.email}`).digest('hex');
      if (responderSeLimitado(res, limiteCadastroIp.consumir(chaveIp(req, 'equipe-cadastro')), sendJson)
        || responderSeLimitado(res, limiteCadastroEmail.consumir(chaveEmail), sendJson)) {
        logSeguranca({ evento: 'rate_limit', endpoint: 'equipe', status: 429, motivo: 'cadastro' });
        return undefined;
      }
      const ownerUidCadastro = env.CRM_LEAD_OWNER_UID || '';
      const dbCadastro = createDb();
      if (!ownerUidCadastro || !dbCadastro) return responderErro(503, 'not_configured');
      const respostaGenerica = () => sendJson(res, 200, {
        ok: true, access: 'pendente', message: mensagemEquipe('cadastro_recebido'),
      });
      let novoUid = '';
      try {
        novoUid = await criarAuth(validacao);
      } catch (e) {
        if (e && e.code === 'EMAIL_EXISTS') return respostaGenerica();
        logSeguranca({ evento: 'cadastro_falha', endpoint: 'equipe', status: 502, motivo: 'auth_create' });
        return responderErro(502, 'equipe_failed');
      }
      const isoCadastro = now().toISOString();
      const fields = {
        nome: validacao.nome, email: validacao.email, role: 'vendedor',
        status: 'pendente', organizationId: ownerUidCadastro, supervisorId: '',
        createdAt: isoCadastro, updatedAt: isoCadastro, lastAccessAt: '',
      };
      try {
        if (typeof dbCadastro.createDocIfAbsent === 'function') {
          await dbCadastro.createDocIfAbsent(`usuarios/${novoUid}`, fields);
        } else {
          await dbCadastro.setDoc(`usuarios/${novoUid}`, fields);
        }
      } catch {
        // Conta Auth criada sem perfil: sessao intent=cadastro cria o
        // perfil pendente no primeiro login; nada fica acessivel.
        logSeguranca({ evento: 'cadastro_falha', endpoint: 'equipe', status: 502, motivo: 'perfil' });
      }
      return respostaGenerica();
    }

    let user;
    try {
      user = await requireUser(req);
    } catch {
      logSeguranca({ evento: 'auth_falha', endpoint: 'equipe', status: 401, motivo: 'token_invalido' });
      if (responderSeLimitado(res, limiteFalhaAuth.consumir(chaveIp(req, 'equipe-auth')), sendJson)) return undefined;
      return responderErro(401, 'unauthorized');
    }
    const ownerUid = env.CRM_LEAD_OWNER_UID || '';
    if (!ownerUid) return responderErro(503, 'not_configured');
    const orgId = ownerUid;
    const db = createDb();
    if (!db) return responderErro(503, 'not_configured');

    const iso = now().toISOString();
    const nowMs = Date.parse(iso);
    const actorUid = user.uid;
    const actorEmail = cleanEmail(user.email);
    const action = cleanText(payload.action, 40);

    // Escrita parcial preservando o resto do documento.
    const writeFields = async (path, fields, existing = null) => {
      if (typeof db.patchDoc === 'function') return db.patchDoc(path, fields);
      return db.setDoc(path, { ...(existing || {}), ...fields });
    };
    const getProfile = uid => db.getDoc(`usuarios/${uid}`);
    let actorProfileCache;
    const actorProfile = async () => {
      if (actorProfileCache === undefined) actorProfileCache = await getProfile(actorUid);
      return actorProfileCache;
    };
    const requireGerente = async () => {
      const profile = await actorProfile();
      if (!canManage({ uid: actorUid, profile, ownerUid })) fail(403, 'forbidden');
      return profile;
    };
    const requireActiveMember = async () => {
      const profile = await actorProfile();
      if (actorUid === ownerUid) return profile;
      if (!naOrganizacao(profile, orgId) || !isActive(profile)) fail(403, 'forbidden');
      return profile;
    };
    // Perfis da org + dono garantido na lista mesmo com perfil legado
    // (sem organizationId) ou ainda sem bootstrap.
    const profilesDaOrg = async () => {
      const rows = await db.query('usuarios', {
        where: { field: 'organizationId', op: 'EQUAL', value: orgId }, limit: 500,
      });
      if (!rows.some(r => r.id === ownerUid)) {
        const dono = await getProfile(ownerUid);
        if (dono) rows.push({ id: ownerUid, data: dono });
      }
      return rows;
    };
    // Supervisor informado (não vazio) precisa ser supervisor ativo da org.
    const validarSupervisorInformado = async supervisorId => {
      if (!supervisorId) return '';
      if (!uidValido(supervisorId)) fail(400, 'invalid_supervisor');
      const sup = await getProfile(supervisorId);
      if (!supervisorValido(supervisorId, sup, orgId)) fail(400, 'invalid_supervisor');
      return supervisorId;
    };
    // supervisorId final conforme papel: só vendedor tem supervisor.
    // undefined preserva o atual; '' limpa; valor é validado.
    const resolverSupervisorId = async (role, informado, atual) => {
      if (role !== 'vendedor') return '';
      if (informado === undefined) return cleanText(atual, 128);
      return validarSupervisorInformado(cleanText(informado, 128));
    };

    try {
      // ---------------- session ----------------
      if (action === 'session') {
        const intent = cleanText(payload.intent || 'login', 20).toLowerCase();
        if (!['login', 'cadastro', 'convite'].includes(intent)) fail(400, 'invalid_payload');
        const nome = cleanText(payload.nome, 160);
        const inviteToken = typeof payload.inviteToken === 'string'
          ? payload.inviteToken.trim().slice(0, 200) : '';

        if (actorUid === ownerUid) {
          // Bootstrap do dono: merge gerente/ativo/org sem apagar campos.
          const existing = await getProfile(ownerUid);
          const fields = {
            nome: existing?.nome || nome || '',
            email: actorEmail || existing?.email || '',
            role: 'gerente', status: 'ativo', organizationId: orgId, supervisorId: '',
            createdAt: existing?.createdAt || iso, updatedAt: iso, lastAccessAt: iso,
          };
          await writeFields(`usuarios/${ownerUid}`, fields, existing);
          return sendJson(res, 200, {
            ok: true, access: 'ativo',
            profile: publicProfile(ownerUid, { ...(existing || {}), ...fields }, ownerUid),
          });
        }

        const profile = await getProfile(actorUid);
        const profileNaOrg = naOrganizacao(profile, orgId) ? profile : null;

        if (profileNaOrg && isActive(profileNaOrg)) {
          const fields = { lastAccessAt: iso };
          if (!profileNaOrg.email && actorEmail) fields.email = actorEmail;
          if (!profileNaOrg.nome && nome) fields.nome = nome;
          await writeFields(`usuarios/${actorUid}`, fields, profileNaOrg);
          return sendJson(res, 200, {
            ok: true, access: 'ativo',
            profile: publicProfile(actorUid, { ...profileNaOrg, ...fields }, ownerUid),
          });
        }

        if (inviteToken || intent === 'convite') {
          if (!inviteToken) fail(400, 'convite_invalido');
          if (profile && !profileNaOrg) fail(403, 'perfil_outra_organizacao');
          const inviteId = hashInviteToken(inviteToken);
          const invite = await db.getDoc(`equipe_convites/${inviteId}`);
          const erro = inviteError(invite, { organizationId: orgId, email: actorEmail, nowMs });
          if (erro) fail(erro === 'convite_invalido' || erro === 'convite_expirado' ? 400 : 403, erro);
          const role = normalizeRole(invite.role) || 'vendedor';
          const fields = {
            nome: nome || profileNaOrg?.nome || '',
            email: actorEmail || profileNaOrg?.email || cleanEmail(invite.email),
            role, status: 'ativo', organizationId: orgId,
            supervisorId: role === 'vendedor' ? cleanText(invite.supervisorId, 128) : '',
            createdAt: profileNaOrg?.createdAt || iso, updatedAt: iso, lastAccessAt: iso,
          };
          // Convite marcado usado no mesmo commit da ativação, com
          // precondition exists e usedAt vazio conferido na leitura acima
          // (limite do REST sem transação de leitura).
          await db.commit([
            { path: `usuarios/${actorUid}`, data: { ...(profileNaOrg || {}), ...fields } },
            {
              path: `equipe_convites/${inviteId}`,
              data: { usedAt: iso, usedBy: actorUid },
              updateMask: ['usedAt', 'usedBy'],
              currentDocument: { exists: true },
            },
          ]);
          return sendJson(res, 200, {
            ok: true, access: 'ativo',
            profile: publicProfile(actorUid, { ...(profileNaOrg || {}), ...fields }, ownerUid),
          });
        }

        if (profileNaOrg) {
          // Status ativo com papel inválido não é acesso: cai p/ pendente.
          const status = normalizeStatus(profileNaOrg.status);
          return sendJson(res, 200, {
            ok: true, access: status === 'ativo' ? 'pendente' : status,
            profile: publicProfile(actorUid, profileNaOrg, ownerUid),
          });
        }
        if (profile) fail(403, 'perfil_outra_organizacao');

        if (intent === 'cadastro') {
          // Cadastro público nasce pendente como vendedor: papel pedido
          // no corpo é ignorado, aprovação é do gerente.
          const fields = {
            nome, email: actorEmail, role: 'vendedor', status: 'pendente',
            organizationId: orgId, supervisorId: '',
            createdAt: iso, updatedAt: iso, lastAccessAt: iso,
          };
          const criou = typeof db.createDocIfAbsent === 'function'
            ? await db.createDocIfAbsent(`usuarios/${actorUid}`, fields)
            : (await db.setDoc(`usuarios/${actorUid}`, fields), true);
          if (!criou) {
            const atual = await getProfile(actorUid);
            if (naOrganizacao(atual, orgId)) {
              const status = isActive(atual) ? 'ativo' : normalizeStatus(atual.status);
              return sendJson(res, 200, {
                ok: true, access: status, profile: publicProfile(actorUid, atual, ownerUid),
              });
            }
            fail(403, 'perfil_outra_organizacao');
          }
          return sendJson(res, 200, {
            ok: true, access: 'pendente',
            profile: publicProfile(actorUid, fields, ownerUid),
          });
        }
        return responderErro(403, 'sem_acesso', { access: 'sem_acesso' });
      }

      // ---------------- dados (membro ativo, escopo por papel) ----------------
      // Leitura escopada pelo servidor: enquanto as regras Firestore de
      // equipe nao forem publicadas, o cliente direto do vendedor/
      // supervisor/gerente nao-dono e recusado (regras antigas sao
      // dono-only) — esta acao entrega so o que o papel pode ver, sem
      // abrir a base. Pendente/bloqueado/sem perfil/outra org: 403.
      if (action === 'dados') {
        const profile = await requireActiveMember();
        const role = actorUid === ownerUid ? 'gerente' : normalizeRole(profile.role);
        const COLECOES_EQUIPE = ['clients', 'leads', 'tarefas'];
        const COLECOES_CONFIG = [
          'statuses', 'leadStatuses', 'pracas', 'administradoras',
          'acomodacoes', 'coparticipacoes', 'modalidades', 'fontesVenda',
        ];
        // Quota (item 3): config/pessoas nascem com userId=org (canonico);
        // uma consulta so, teto 1.000 — antes duas consultas de 5.000 por
        // colecao (9 colecoes) a cada cache frio.
        const buscarOrg = async colecao => {
          const rows = await db.query(colecao, {
            where: { field: 'userId', op: 'EQUAL', value: orgId }, limit: 1000,
          });
          return rows.filter(r => registroDaOrganizacao(r.data, orgId));
        };
        // Leitura escopada por papel (conserto de quota 22/12/2026):
        // vendedor/supervisor consultam so o que e deles/da equipe,
        // ja filtrado na origem; gerente mantem a base da org.
        let dadosParciais = false;
        const buscarEscopado = async colecao => {
          let consultas = consultasEscopadas({
            role, uid: actorUid, organizationId: orgId, colecao,
          });
          // Quota (item 3): gerente lia org+userId (a mesma base em dobro,
          // ate 30.000 docs nas 3 colecoes). Lead/cliente da equipe nasce
          // userId=org (registro/salvar-cliente/site/painel), entao uma
          // consulta basta; tarefas mantem as duas (tarefa pessoal de
          // membro tem userId dele). Vendedor/supervisor: teto 2.000 por
          // consulta escopada, com parcial sinalizado se estourar.
          if (role === 'gerente' && colecao !== 'tarefas') {
            consultas = [[{ field: 'userId', op: 'EQUAL', value: orgId }]];
          }
          const limite = role === 'gerente' ? 5000 : 2000;
          const lotes = await Promise.all(consultas.map(where =>
            db.query(colecao, { where, limit: limite })));
          if (lotes.some(l => l.length >= limite)) dadosParciais = true;
          const porId = new Map();
          for (const r of lotes.flat()) if (!porId.has(r.id)) porId.set(r.id, r);
          return [...porId.values()];
        };
        const buscarComCache = async (colecao, ttlMs) => {
          const chave = `${orgId}|${colecao}`;
          const hit = _cacheConfigOrg.get(chave);
          if (hit && hit.exp > Date.now()) return hit.rows;
          const rows = await buscarOrg(colecao);
          _cacheConfigOrg.set(chave, { rows, exp: Date.now() + ttlMs });
          return rows;
        };
        const dados = {};
        for (const colecao of COLECOES_EQUIPE) {
          const rows = await buscarEscopado(colecao);
          dados[colecao] = rows
            .filter(r => podeLerRegistro({ uid: actorUid, profile, ownerUid, data: r.data }))
            .map(r => ({ id: r.id, ...r.data }));
        }
        for (const colecao of COLECOES_CONFIG) {
          const rows = await buscarComCache(colecao, CACHE_CONFIG_TTL_MS);
          dados[colecao] = rows.map(r => ({ id: r.id, ...r.data }));
        }
        // pessoas (metas/vendedores): so gerente e supervisor.
        dados.pessoas = ['gerente', 'supervisor'].includes(role)
          ? (await buscarComCache('pessoas', CACHE_PESSOAS_TTL_MS)).map(r => ({ id: r.id, ...r.data }))
          : [];
        const filtros = await db.query('filtrosSalvos', {
          where: { field: 'userId', op: 'EQUAL', value: actorUid }, limit: 500,
        });
        dados.filtrosSalvos = filtros.map(r => ({ id: r.id, ...r.data }));
        return sendJson(res, 200, {
          ok: true, uid: actorUid, organizationId: orgId, role, dados,
          ...(dadosParciais ? { parcial: true } : {}),
        });
      }


      // ---------------- metas-analises (membro ativo) ----------------
      // Aba Analises para todo mundo: os numeros vem de 'dados'
      // (ja escopado por papel) e as metas sao de cada usuario.
      // Gravacao direta em configuracoes era recusada p/ nao-dono
      // (regras dono-only nao publicadas); aqui o servidor le/grava
      // so configuracoes/{uid}_metas do proprio membro ativo.
      if (action === 'metas-analises') {
        const profile = await actorProfile();
        if (actorUid !== ownerUid
          && (!naOrganizacao(profile, orgId) || !isActive(profile))) {
          fail(403, 'analises_sem_acesso');
        }
        const path = `configuracoes/${actorUid}_metas`;
        if (cleanText(payload.modo, 20) === 'salvar') {
          const metas = sanitizarMetasAnalises(payload.metas);
          const existente = await db.getDoc(path);
          await writeFields(path, {
            ...metas, userId: actorUid, organizationId: orgId, updatedAt: iso,
          }, existente);
          return sendJson(res, 200, { ok: true, metas });
        }
        const doc = await db.getDoc(path);
        return sendJson(res, 200, { ok: true, metas: sanitizarMetasAnalises(doc || {}) });
      }

      // ---------------- salvar-cliente (membro ativo, escopo) ----------------
      // Proposta (clients) salva pelo servidor: as regras Firestore de
      // equipe nao publicadas sao dono-only e recusavam o vendedor ativo
      // com permission-denied. Aqui o escopo e o mesmo da leitura:
      // vendedor so proposta atribuida a ele (nova nasce dele),
      // supervisor equipe dele, gerente/dono organizacao. Fora do
      // escopo: mensagem especifica, sem abrir base de outro.
      if (action === 'salvar-cliente') {
        const profile = await actorProfile();
        const ehDono = actorUid === ownerUid;
        if (!ehDono && (!naOrganizacao(profile, orgId) || !isActive(profile))) {
          fail(403, 'proposta_sem_acesso');
        }
        const role = ehDono ? 'gerente' : normalizeRole(profile.role);
        const idPedido = cleanText(payload.id, 200);
        if (idPedido && !docIdValido(idPedido)) fail(400, 'proposta_invalida');
        const existente = idPedido ? await db.getDoc(`clients/${idPedido}`) : null;
        if (idPedido && !existente) fail(404, 'proposta_nao_encontrada');
        if (existente && !podeLerRegistro({ uid: actorUid, profile, ownerUid, data: existente })) {
          // Supervisor tambem alcanca proposta de vendedor da equipe
          // dele mesmo sem supervisorId gravado no documento legado.
          let equipeDoSupervisor = false;
          if (role === 'supervisor' && registroDaOrganizacao(existente, orgId)) {
            const respUid = cleanText(existente.responsavelId || existente.vendedorId, 128);
            const respPerfil = respUid && respUid !== ownerUid ? await getProfile(respUid) : null;
            equipeDoSupervisor = !!respPerfil && naOrganizacao(respPerfil, orgId)
              && isActive(respPerfil) && normalizeRole(respPerfil.role) === 'vendedor'
              && cleanText(respPerfil.supervisorId, 128) === actorUid;
          }
          if (!equipeDoSupervisor) fail(403, 'proposta_fora_escopo');
        }
        // Patch so de anexos (segunda gravacao apos upload).
        if (payload.anexosOnly === true) {
          if (!existente) fail(400, 'proposta_invalida');
          const anexos = Array.isArray(payload.anexos)
            ? sanitizarProposta({ nomeTitular: 'x', anexos: payload.anexos })?.anexos || []
            : [];
          await writeFields(`clients/${idPedido}`, {
            anexos, updatedAt: iso, updatedBy: actorUid,
          }, existente);
          return sendJson(res, 200, { ok: true, id: idPedido });
        }
        const limpos = sanitizarProposta(payload.data);
        if (!limpos) fail(400, 'proposta_invalida');
        const id = idPedido || crypto.randomBytes(10).toString('hex');
        // Atribuicao final por papel (corpo nunca manda em escopo).
        let responsavelId; let vendedorId; let supervisorId;
        const pedidoResp = cleanText(payload.data?.responsavelId, 128);
        const pedidoVend = cleanText(payload.data?.vendedorId, 200);
        if (role === 'gerente') {
          responsavelId = pedidoResp || existente?.responsavelId || actorUid;
          vendedorId = pedidoVend || existente?.vendedorId || '';
          supervisorId = existente?.supervisorId ?? null;
          if (responsavelId !== actorUid && responsavelId !== ownerUid
            && uidValido(responsavelId)) {
            const alvo = await getProfile(responsavelId);
            if (alvo && naOrganizacao(alvo, orgId) && isActive(alvo)) {
              supervisorId = supervisorIdFor(responsavelId, alvo, ownerUid) || null;
            }
          }
        } else if (existente) {
          // Nao-gerente nao reatribui: preserva a atribuicao atual.
          responsavelId = existente.responsavelId || actorUid;
          vendedorId = existente.vendedorId || '';
          supervisorId = existente.supervisorId ?? null;
        } else if (role === 'supervisor') {
          const alvoUid = pedidoResp && pedidoResp !== actorUid ? pedidoResp : actorUid;
          if (alvoUid === actorUid) {
            responsavelId = actorUid; vendedorId = actorUid; supervisorId = actorUid;
          } else {
            const alvo = uidValido(alvoUid) ? await getProfile(alvoUid) : null;
            if (!alvo || !naOrganizacao(alvo, orgId) || !isActive(alvo)
              || normalizeRole(alvo.role) !== 'vendedor'
              || cleanText(alvo.supervisorId, 128) !== actorUid) {
              fail(403, 'proposta_fora_escopo');
            }
            responsavelId = alvoUid; vendedorId = alvoUid; supervisorId = actorUid;
          }
        } else { // vendedor: proposta nova nasce atribuida a ele
          responsavelId = actorUid; vendedorId = actorUid;
          supervisorId = cleanText(profile.supervisorId, 128) || null;
        }
        const fields = {
          ...limpos,
          // Consentimento Meta: decisao do payload validada contra o
          // documento existente; omissao/sim incompleto preserva o
          // gravado (revogacao nunca cai em salvamento parcial).
          ...patchMetaConsentimento(payload.data, existente || {}, iso),
          // Origem estruturada (item 11): deriva com evidencia, sem inventar.
          ...patchOrigemEstruturada({ ...(existente || {}), ...limpos }),
          // Carimbos de etapa na transicao (uma vez so), tambem quando a
          // ficha do cliente muda de status sem passar pelo funil.
          ...carimbosTransicao(existente || {}, { ...(existente || {}), ...limpos }, iso),
          userId: orgId, organizationId: orgId,
          responsavelId, vendedorId, supervisorId,
          createdBy: existente?.createdBy || actorUid,
          createdAt: existente?.createdAt || iso,
          updatedBy: actorUid, updatedAt: iso, updatedAtTs: iso,
        };
        await writeFields(`clients/${id}`, fields, existente);
        // Pos-venda na implantacao (antes era batch direto, tambem
        // recusado p/ nao-dono): servidor cria as 3 tarefas no escopo.
        if (fields.status === 'Implantado' && existente?.status !== 'Implantado') {
          const modelos = [
            { dias: 3, titulo: `Confirmar implantação — ${fields.nomeTitular}`, tipo: 'Pós-venda', desc: 'Confirmar se a implantação ocorreu corretamente.' },
            { dias: 15, titulo: `Pesquisa de satisfação — ${fields.nomeTitular}`, tipo: 'Pós-venda', desc: 'Registrar satisfação e possíveis reclamações.' },
            { dias: 90, titulo: `Acompanhamento e indicação — ${fields.nomeTitular}`, tipo: 'Indicação', desc: 'Solicitar indicação e avaliar oportunidade de renovação.' },
          ];
          try {
            await db.commit(modelos.map(m => {
              const d = new Date(nowMs + m.dias * 86400000);
              return {
                path: `tarefas/${crypto.randomBytes(10).toString('hex')}`,
                data: {
                  titulo: m.titulo, tipo: m.tipo, data: d.toISOString().slice(0, 10),
                  hora: '09:00', descricao: m.desc, concluida: false, status: 'aberta',
                  clientId: id, clientNome: fields.nomeTitular,
                  userId: orgId, organizationId: orgId, createdAt: iso, createdAtTs: iso,
                  posVenda: true, responsavelId, supervisorId,
                },
              };
            }));
          } catch { /* proposta ja salva; pos-venda nao derruba o salvamento */ }
        }
        try {
          await db.setDoc(`audit_events/${crypto.randomBytes(10).toString('hex')}`, {
            userId: actorUid, userEmail: actorEmail, organizationId: orgId,
            acao: 'SAVE_CLIENT', detalhes: { id }, timestamp: iso, createdAt: iso,
          });
        } catch { /* auditoria nao derruba o salvamento */ }
        return sendJson(res, 200, {
          ok: true, id, responsavelId, vendedorId, supervisorId,
        });
      }


      // ---------------- registro (escrita escopada generica) ----------------
      // Botões que gravavam direto no Firestore falhavam p/ nao-dono
      // (regras de equipe nao publicadas = dono-only): leads, tarefas,
      // config, pessoas, filtros, lixeira, importacao, auditoria e
      // perfil proprio passam por aqui com o mesmo escopo da leitura.
      if (action === 'registro') {
        const profile = await requireActiveMember();
        const role = actorUid === ownerUid ? 'gerente' : normalizeRole(profile.role);
        const CONFIG = ['statuses', 'leadStatuses', 'pracas', 'administradoras',
          'acomodacoes', 'coparticipacoes', 'modalidades', 'fontesVenda'];
        const ESCOPO = ['leads', 'tarefas', 'clients'];
        const PROPRIO = ['filtrosSalvos', 'configuracoes', 'csv_mappings', 'audit_events', 'import_jobs'];
        const op = cleanText(payload.op, 30);
        const colecao = cleanText(payload.colecao, 60);
        const idPedido = cleanText(payload.id, 200);
        if (idPedido && !docIdValido(idPedido)) fail(400, 'registro_invalido');

        // Lixeira: listar (gerente ve a org; demais so o que excluiram),
        // mover (atomico), restaurar (preserva escopo), apagar, esvaziar.
        if (op.startsWith('lixeira')) {
          if (op === 'lixeira-list') {
            const rows = await db.query('lixeira', {
              where: { field: 'organizationId', op: 'EQUAL', value: orgId }, limit: 1000,
            });
            const visiveis = rows.filter(r => role === 'gerente'
              || r.data.deletedBy === actorUid || r.data.userId === actorUid);
            return sendJson(res, 200, {
              ok: true,
              rows: visiveis.map(r => ({ id: r.id, ...r.data }))
                .sort((a, b) => String(b.deletedAt || '').localeCompare(String(a.deletedAt || ''))),
            });
          }
          if (op === 'lixeira-mover') {
            if (!ESCOPO.includes(colecao) || !idPedido) fail(400, 'registro_invalido');
            const existente = await db.getDoc(`${colecao}/${idPedido}`);
            if (!existente) fail(404, 'documento_nao_encontrado');
            if (!podeLerRegistro({ uid: actorUid, profile, ownerUid, data: existente })) fail(403, 'documento_fora_da_organizacao');
            const trashId = `${colecao === 'clients' ? 'client' : 'lead'}-${idPedido}`;
            await db.commit([
              { path: `lixeira/${trashId}`, data: {
                tipo: colecao, originalId: idPedido,
                payload: { ...existente, _deleted: true },
                deletedAt: iso, deletedBy: actorUid,
                userId: actorUid, organizationId: orgId,
              } },
              { path: `${colecao}/${idPedido}`, delete: true },
            ]);
            return sendJson(res, 200, { ok: true, id: trashId });
          }
          const item = idPedido ? await db.getDoc(`lixeira/${idPedido}`) : null;
          if (op !== 'lixeira-esvaziar' && !item) fail(404, 'documento_nao_encontrado');
          if (item && item.organizationId !== orgId && item.userId !== actorUid) fail(403, 'documento_fora_da_organizacao');
          if (item && role !== 'gerente' && item.deletedBy !== actorUid && item.userId !== actorUid) fail(403, 'documento_fora_da_organizacao');
          if (op === 'lixeira-restaurar') {
            const tipo = ESCOPO.includes(item.tipo) ? item.tipo : 'clients';
            const payloadRestaurar = { ...(item.payload || {}) };
            delete payloadRestaurar._deleted; delete payloadRestaurar.id;
            // Preserva dono/organizacao/responsavel originais.
            payloadRestaurar.userId = payloadRestaurar.userId || orgId;
            payloadRestaurar.organizationId = orgId;
            const destino = item.originalId && docIdValido(item.originalId)
              ? item.originalId : crypto.randomBytes(10).toString('hex');
            await db.commit([
              { path: `${tipo}/${destino}`, data: payloadRestaurar },
              { path: `lixeira/${idPedido}`, delete: true },
            ]);
            return sendJson(res, 200, { ok: true, id: destino });
          }
          if (op === 'lixeira-apagar') {
            await db.commit([{ path: `lixeira/${idPedido}`, delete: true }]);
            return sendJson(res, 200, { ok: true, id: idPedido });
          }
          if (op === 'lixeira-esvaziar') {
            if (role !== 'gerente') fail(403, 'forbidden');
            const rows = await db.query('lixeira', {
              where: { field: 'organizationId', op: 'EQUAL', value: orgId }, limit: 1000,
            });
            for (let i = 0; i < rows.length; i += 400) {
              await db.commit(rows.slice(i, i + 400).map(r => ({ path: `lixeira/${r.id}`, delete: true })));
            }
            return sendJson(res, 200, { ok: true, quantidade: rows.length });
          }
          fail(400, 'registro_invalido');
        }

        if (![...CONFIG, ...ESCOPO, ...PROPRIO, 'pessoas', 'usuarios'].includes(colecao)) {
          fail(400, 'registro_invalido');
        }
        const dados = sanitizarRegistro(payload.data) || {};
        // fotoDataUrl nao passa pelo truncamento generico (4.000 chars
        // corromperia a imagem): extrai crua e valida no bloco usuarios.
        if (colecao === 'usuarios' && payload.data && 'fotoDataUrl' in payload.data) {
          dados.fotoDataUrl = payload.data.fotoDataUrl;
        }
        const existente = idPedido ? await db.getDoc(`${colecao}/${idPedido}`) : null;
        if (op === 'update' && !existente) fail(404, 'documento_nao_encontrado');

        // Permissao por colecao/papel.
        if (CONFIG.includes(colecao) && role !== 'gerente') fail(403, 'forbidden');
        if (colecao === 'pessoas' && !['gerente', 'supervisor'].includes(role)) fail(403, 'forbidden');
        if (colecao === 'usuarios' && idPedido !== actorUid) fail(403, 'forbidden');
        if (PROPRIO.includes(colecao) && existente
          && existente.userId && existente.userId !== actorUid && role !== 'gerente') fail(403, 'forbidden');
        if (ESCOPO.includes(colecao) && existente
          && !podeLerRegistro({ uid: actorUid, profile, ownerUid, data: existente })) {
          fail(403, 'documento_fora_da_organizacao');
        }
        if (op === 'delete') {
          if (!existente) return sendJson(res, 200, { ok: true, id: idPedido });
          await db.commit([{ path: `${colecao}/${idPedido}`, delete: true }]);
          return sendJson(res, 200, { ok: true, id: idPedido });
        }
        if (!['add', 'set', 'update'].includes(op)) fail(400, 'registro_invalido');

        // Escopo forcado pelo servidor (corpo nunca manda).
        let fields = { ...dados };
        if (colecao === 'usuarios') {
          // Perfil proprio: papel/status/org nunca vem do corpo.
          const limpo = {};
          for (const campo of ['nome', 'email', 'foto', 'fotoPathname', 'fotoURL', 'fotoDataUrl', 'photoURL', 'telefone', 'cargo', 'whatsapp', 'cidade', 'instagram', 'servico']) {
            if (dados[campo] !== undefined) limpo[campo] = dados[campo];
          }
          if (limpo.fotoDataUrl !== undefined && limpo.fotoDataUrl !== ''
            && !(/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(String(limpo.fotoDataUrl))
              && String(limpo.fotoDataUrl).length <= 280000)) fail(400, 'foto_invalida');
          fields = { ...limpo, updatedAt: iso };
          if (!existente) {
            Object.assign(fields, {
              role: 'vendedor', status: 'pendente', organizationId: orgId,
              supervisorId: '', createdAt: iso,
            });
          }
        } else if (CONFIG.includes(colecao) || colecao === 'pessoas') {
          fields = { ...dados, userId: orgId, organizationId: orgId, updatedAt: iso, updatedBy: actorUid };
          if (!existente) fields.createdAt = dados.createdAt || iso;
        } else if (PROPRIO.includes(colecao)) {
          fields = { ...dados, userId: actorUid, organizationId: orgId, updatedAt: iso };
          if (!existente && !fields.createdAt) fields.createdAt = iso;
        } else { // ESCOPO: leads/tarefas/clients
          let responsavelId = existente?.responsavelId || null;
          let vendedorId = existente?.vendedorId || null;
          let supervisorId = existente?.supervisorId ?? null;
          if (!existente) {
            const pedido = payload.data && 'responsavelId' in payload.data
              ? cleanText(payload.data.responsavelId, 128) : actorUid;
            if (role === 'gerente') {
              responsavelId = pedido || null;
            } else if (role === 'supervisor') {
              if (!pedido || pedido === actorUid) responsavelId = actorUid;
              else {
                const alvo = uidValido(pedido) ? await getProfile(pedido) : null;
                if (!alvo || !naOrganizacao(alvo, orgId) || !isActive(alvo)
                  || cleanText(alvo.supervisorId, 128) !== actorUid) fail(403, 'atribuicao_fora_do_escopo');
                responsavelId = pedido;
              }
            } else responsavelId = actorUid;
            vendedorId = responsavelId;
            if (responsavelId && responsavelId !== ownerUid && uidValido(responsavelId)) {
              const alvo = await getProfile(responsavelId);
              if (alvo && naOrganizacao(alvo, orgId)) supervisorId = supervisorIdFor(responsavelId, alvo, ownerUid) || null;
            }
            if (role === 'supervisor' && responsavelId !== actorUid) supervisorId = actorUid;
          }
          fields = {
            ...dados,
            ...(colecao === 'leads' || colecao === 'clients'
              ? patchMetaConsentimento(payload.data, existente || {}, iso) : {}),
            ...(colecao === 'leads' || colecao === 'clients'
              ? patchOrigemEstruturada({ ...(existente || {}), ...dados }) : {}),
            ...(colecao === 'leads' || colecao === 'clients'
              ? carimbosTransicao(existente || {}, { ...(existente || {}), ...dados }, iso) : {}),
            userId: orgId, organizationId: orgId,
            responsavelId, vendedorId, supervisorId,
            createdBy: existente?.createdBy || actorUid,
            createdAt: existente?.createdAt || dados.createdAt || iso,
            updatedBy: actorUid, updatedAt: dados.updatedAt || iso,
          };
        }
        const id = idPedido || crypto.randomBytes(10).toString('hex');
        if (op === 'update') await writeFields(`${colecao}/${id}`, fields, existente);
        else if (op === 'set' && payload.merge === true) await writeFields(`${colecao}/${id}`, fields, existente);
        else await db.setDoc(`${colecao}/${id}`, { ...(existente && op === 'set' ? {} : {}), ...fields });
        return sendJson(res, 200, { ok: true, id });
      }

      // ---------------- duplicados (gerente, item 4) ----------------
      // Dry-run por padrao: relatorio de grupos por telefone normalizado
      // (telefone mascarado), sem escrever nada. Mescla real so com
      // {confirmar:true, colecao, ids:[...]} de UM grupo: snapshot dos
      // registros em duplicados_snapshots (server-only), commit atomico
      // (principal atualizado + duplicados na lixeira com ponteiro
      // mescladoEmId/snapshotId, restauraveis) + auditoria. Nunca apaga
      // por chute: ids precisam ser do mesmo telefone normalizado.
      if (action === 'duplicados') {
        await requireGerente();
        const colecao = cleanText(payload.colecao || 'leads', 20);
        if (!['leads', 'clients'].includes(colecao)) fail(400, 'registro_invalido');
        if (payload.confirmar !== true) {
          const rows = await db.query(colecao, {
            where: { field: 'userId', op: 'EQUAL', value: orgId }, limit: 5000,
          });
          const relatorio = relatorioDuplicados(
            rows.map(r => ({ id: r.id, ...r.data })));
          return sendJson(res, 200, {
            ok: true, dryRun: true, colecao, ...relatorio,
            parcial: rows.length >= 5000,
          });
        }
        const ids = Array.isArray(payload.ids)
          ? [...new Set(payload.ids.map(id => cleanText(id, 200)).filter(docIdValido))]
          : [];
        if (ids.length < 2 || ids.length > 20) fail(400, 'duplicados_ids_invalidos');
        const registros = [];
        for (const id of ids) {
          const data = await db.getDoc(`${colecao}/${id}`);
          if (!data || !registroDaOrganizacao(data, orgId)) fail(404, 'documento_nao_encontrado');
          registros.push({ id, ...data });
        }
        const grupos = gruposDuplicados(registros);
        if (grupos.length !== 1 || grupos[0].registros.length !== registros.length) {
          fail(400, 'duplicados_telefones_diferentes');
        }
        const plano = planoMescla(registros);
        if (!plano) fail(400, 'duplicados_ids_invalidos');
        const snapshotId = crypto.randomBytes(10).toString('hex');
        const patch = {
          ...plano.patch,
          mesclaDuplicados: { ...plano.patch.mesclaDuplicados, em: iso, snapshotId },
          updatedAt: iso, updatedBy: actorUid,
        };
        const writes = [
          { path: `duplicados_snapshots/${snapshotId}`, data: {
            organizationId: orgId, colecao, criadoEm: iso, criadoPor: actorUid,
            principalId: plano.principal.id,
            registros: registros.map(({ id, ...data }) => ({ id, data })),
          } },
          { path: `${colecao}/${plano.principal.id}`,
            data: { ...plano.principal, ...patch } },
        ];
        delete writes[1].data.id;
        for (const outro of plano.outros) {
          const { id: outroId, ...dadosOutro } = outro;
          writes.push({
            path: `lixeira/${colecao === 'clients' ? 'client' : 'lead'}-${outroId}`,
            data: {
              tipo: colecao, originalId: outroId,
              payload: { ...dadosOutro, _deleted: true },
              deletedAt: iso, deletedBy: actorUid,
              userId: actorUid, organizationId: orgId,
              mescladoEmId: plano.principal.id, snapshotId,
              motivo: 'mescla-duplicados',
            },
          });
          writes.push({ path: `${colecao}/${outroId}`, delete: true });
        }
        writes.push({
          path: `audit_events/${crypto.randomBytes(10).toString('hex')}`,
          data: {
            userId: actorUid, userEmail: actorEmail, organizationId: orgId,
            acao: 'MERGE_DUPLICADOS',
            detalhes: { colecao, principalId: plano.principal.id,
              idsMesclados: plano.outros.map(r => r.id), snapshotId },
            timestamp: iso, createdAt: iso,
          },
        });
        await db.commit(writes);
        return sendJson(res, 200, {
          ok: true, dryRun: false, colecao,
          principalId: plano.principal.id,
          idsMesclados: plano.outros.map(r => r.id), snapshotId,
        });
      }

      // ---------------- origem-backfill (gerente, item 11) ----------------
      // Dry-run por padrao (contagens, sem escrever). Execucao so com
      // {confirmar:true}: grava origem/campanha/codigoOrigem apenas onde
      // ha evidencia (codigo/etiqueta/observacao); sem evidencia, intocado.
      if (action === 'origem-backfill') {
        await requireGerente();
        const colecao = cleanText(payload.colecao || 'leads', 20);
        if (!['leads', 'clients'].includes(colecao)) fail(400, 'registro_invalido');
        const limite = Math.max(1, Math.min(Number(payload.limite) || 2000, 5000));
        const rows = await db.query(colecao, {
          where: { field: 'userId', op: 'EQUAL', value: orgId }, limit: limite,
        });
        const plano = planejarBackfillOrigem(rows.map(r => ({ id: r.id, ...r.data })));
        const { patches, ...resumo } = plano;
        if (payload.confirmar !== true) {
          return sendJson(res, 200, {
            ok: true, dryRun: true, colecao, ...resumo,
            parcial: rows.length >= limite,
          });
        }
        for (let i = 0; i < patches.length; i += 400) {
          await db.commit(patches.slice(i, i + 400).map(({ id, patch }) => {
            const atual = rows.find(r => r.id === id)?.data || {};
            return { path: `${colecao}/${id}`, data: { ...atual, ...patch, updatedAt: iso } };
          }));
        }
        return sendJson(res, 200, {
          ok: true, dryRun: false, colecao, ...resumo,
          atualizados: patches.length, parcial: rows.length >= limite,
        });
      }

      // ---------------- list (gerente) ----------------
      if (action === 'list') {
        await requireGerente();
        const [profiles, inviteRows, configDoc] = await Promise.all([
          profilesDaOrg(),
          db.query('equipe_convites', {
            where: { field: 'organizationId', op: 'EQUAL', value: orgId }, limit: 500,
          }),
          db.getDoc(`equipe_config/${orgId}`),
        ]);
        let authUsers = [];
        let authUnavailable = false;
        try {
          authUsers = await listarAuth();
        } catch {
          authUnavailable = true;
        }
        const members = mergeMembers({ profiles, authUsers, ownerUid });
        return sendJson(res, 200, {
          ok: true,
          members,
          users: members, // alias consumido pela aba Equipe
          invites: inviteRows.map(r => publicInvite(r.id, r.data, nowMs)),
          config: normalizeConfig(configDoc),
          authUnavailable,
        });
      }

      // ---------------- members (gerente/supervisor) ----------------
      if (action === 'members') {
        const profile = await requireActiveMember();
        const role = actorUid === ownerUid ? 'gerente' : normalizeRole(profile.role);
        if (!['gerente', 'supervisor'].includes(role)) fail(403, 'forbidden');
        const rows = await profilesDaOrg();
        let members = rows
          .filter(r => r.id === ownerUid || (naOrganizacao(r.data, orgId) && isActive(r.data)))
          .map(r => {
            const p = publicProfile(r.id, r.data, ownerUid);
            return { uid: p.uid, nome: p.nome, email: p.email, role: p.role, supervisorId: p.supervisorId };
          });
        if (!members.some(m => m.uid === ownerUid)) {
          members.push({ uid: ownerUid, nome: '', email: '', role: 'gerente', supervisorId: '' });
        }
        if (role === 'supervisor') {
          members = members.filter(m => m.uid === actorUid
            || (m.role === 'vendedor' && m.supervisorId === actorUid));
        }
        return sendJson(res, 200, { ok: true, members });
      }

      // ---------------- invite-create / invite-revoke (gerente) ----------------
      if (action === 'invite-create') {
        await requireGerente();
        const role = rolePedidoValido(payload.role);
        if (!role) fail(400, 'invalid_role');
        const email = cleanEmail(payload.email);
        if (email && !emailValido(email)) fail(400, 'invalid_email');
        const validade = validadeConvite(payload.expiresDays);
        if (!validade.ok) fail(400, 'invalid_expires_days');
        const expiresDays = validade.expiresDays; // null = sem validade
        const supervisorId = role === 'vendedor'
          ? await validarSupervisorInformado(cleanText(payload.supervisorId, 128))
          : '';
        const expiresAt = expiresDays === null ? ''
          : new Date(nowMs + expiresDays * 24 * 3600 * 1000).toISOString();
        let token = '';
        let inviteId = '';
        for (let tentativa = 0; tentativa < 3 && !token; tentativa += 1) {
          const candidato = randomToken();
          const id = hashInviteToken(candidato);
          const doc = {
            email, role, supervisorId, organizationId: orgId,
            expiresAt, createdAt: iso, createdBy: actorUid,
            usedAt: '', usedBy: '', revokedAt: '',
          };
          const criou = typeof db.createDocIfAbsent === 'function'
            ? await db.createDocIfAbsent(`equipe_convites/${id}`, doc)
            : (await db.setDoc(`equipe_convites/${id}`, doc), true);
          if (criou) { token = candidato; inviteId = id; }
        }
        if (!token) fail(502, 'equipe_failed');
        return sendJson(res, 200, {
          ok: true,
          invite: { id: inviteId, email, role, supervisorId, expiresAt, semValidade: expiresDays === null, createdAt: iso },
          linkPath: `/?convite=${encodeURIComponent(token)}`,
        });
      }

      if (action === 'invite-revoke') {
        await requireGerente();
        const inviteId = cleanText(payload.inviteId, 128);
        if (!/^[a-f0-9]{64}$/.test(inviteId)) fail(400, 'convite_invalido');
        const invite = await db.getDoc(`equipe_convites/${inviteId}`);
        if (!invite || invite.organizationId !== orgId) fail(404, 'convite_nao_encontrado');
        if (invite.usedAt) fail(400, 'convite_utilizado');
        if (!invite.revokedAt) {
          await writeFields(`equipe_convites/${inviteId}`, { revokedAt: iso }, invite);
          invite.revokedAt = iso;
        }
        return sendJson(res, 200, { ok: true, invite: publicInvite(inviteId, invite, nowMs) });
      }

      // ---------------- approve / reject / block / set-role (gerente) ----------------
      if (['approve', 'reject', 'block', 'set-role'].includes(action)) {
        await requireGerente();
        const uid = cleanText(payload.uid, 128);
        if (!uidValido(uid)) fail(400, 'invalid_uid');
        const existing = await getProfile(uid);
        if (existing && uid !== ownerUid && !naOrganizacao(existing, orgId)) {
          fail(403, 'perfil_outra_organizacao');
        }
        const nomeCorpo = cleanText(payload.nome, 160);
        const emailCorpo = cleanEmail(payload.email);
        if (emailCorpo && !emailValido(emailCorpo)) fail(400, 'invalid_email');

        // Nome/e-mail para uid só no Auth: corpo validado ou busca no Auth.
        let nome = nomeCorpo || existing?.nome || '';
        let email = emailCorpo || existing?.email || '';
        if (!existing && (!nome || !email)) {
          try {
            const auth = (await listarAuth()).find(u => u.uid === uid);
            if (auth) { nome = nome || auth.nome || ''; email = email || auth.email || ''; }
          } catch { /* sem Auth: segue com o que veio no corpo */ }
        }

        const gerentesAtivos = async () => {
          const rows = await profilesDaOrg();
          const uids = new Set([ownerUid]);
          for (const r of rows) {
            if (naOrganizacao(r.data, orgId) && isActive(r.data)
              && normalizeRole(r.data.role) === 'gerente') uids.add(r.id);
          }
          return uids;
        };
        const protegerDonoESi = async () => {
          if (uid === ownerUid) fail(403, 'owner_protegido');
          if (uid === actorUid && (await gerentesAtivos()).size <= 1) fail(403, 'gerente_unico');
        };

        let fields;
        if (action === 'approve' || action === 'set-role') {
          const role = rolePedidoValido(payload.role);
          if (!role) fail(400, 'invalid_role');
          if (uid === ownerUid && role !== 'gerente') fail(403, 'owner_protegido');
          if (uid === actorUid && role !== 'gerente' && (await gerentesAtivos()).size <= 1) {
            fail(403, 'gerente_unico');
          }
          const supervisorId = await resolverSupervisorId(role, payload.supervisorId, existing?.supervisorId);
          fields = {
            nome, email, role, supervisorId, organizationId: orgId,
            status: action === 'approve' || !existing
              ? 'ativo' : normalizeStatus(existing.status),
            createdAt: existing?.createdAt || iso, updatedAt: iso,
            lastAccessAt: existing?.lastAccessAt || '',
          };
        } else if (action === 'reject') {
          await protegerDonoESi();
          fields = {
            nome, email, organizationId: orgId, status: 'recusado',
            role: normalizeRole(existing?.role) || 'vendedor',
            supervisorId: cleanText(existing?.supervisorId, 128),
            createdAt: existing?.createdAt || iso, updatedAt: iso,
            lastAccessAt: existing?.lastAccessAt || '',
          };
        } else { // block
          if (typeof payload.blocked !== 'boolean') fail(400, 'invalid_payload');
          if (payload.blocked) {
            // Revogar acesso nunca apaga leads/histórico: só o status do
            // perfil muda. Ninguém revoga a si mesmo; dono é protegido.
            if (uid === ownerUid) fail(403, 'owner_protegido');
            if (uid === actorUid) fail(403, 'auto_revogacao');
            await protegerDonoESi();
          }
          else if (!existing) fail(404, 'perfil_nao_encontrado');
          const statusAtual = normalizeStatus(existing?.status);
          fields = {
            nome, email, organizationId: orgId,
            status: payload.blocked ? 'bloqueado'
              : (statusAtual === 'bloqueado' ? 'ativo' : statusAtual),
            role: uid === ownerUid ? 'gerente' : (normalizeRole(existing?.role) || 'vendedor'),
            supervisorId: cleanText(existing?.supervisorId, 128),
            createdAt: existing?.createdAt || iso, updatedAt: iso,
            lastAccessAt: existing?.lastAccessAt || '',
          };
        }
        await writeFields(`usuarios/${uid}`, fields, existing);
        return sendJson(res, 200, {
          ok: true,
          profile: publicProfile(uid, { ...(existing || {}), ...fields }, ownerUid),
        });
      }

      // ---------------- assign (gerente/supervisor) ----------------
      if (action === 'assign') {
        const profile = await requireActiveMember();
        const collection = cleanText(payload.collection, 20);
        const id = cleanText(payload.id, 200);
        // responsavelId null/'' remove o responsável (volta p/ fila).
        const responsavelId = cleanText(payload.responsavelId, 128);
        if (!['leads', 'clients'].includes(collection) || !docIdValido(id)) {
          fail(400, 'invalid_payload');
        }
        if (responsavelId && !uidValido(responsavelId)) fail(400, 'responsavel_invalido');
        const doc = await db.getDoc(`${collection}/${id}`);
        if (!doc) fail(404, 'documento_nao_encontrado');
        const targetProfile = responsavelId && responsavelId !== ownerUid
          ? await getProfile(responsavelId) : null;
        const atualUid = cleanText(doc.responsavelId || doc.vendedorId, 128);
        const currentProfile = atualUid && atualUid !== ownerUid && atualUid !== actorUid
          ? await getProfile(atualUid) : null;
        const validacao = validateAssign({
          actorUid, actorProfile: profile, ownerUid, doc,
          targetUid: responsavelId, targetProfile, currentProfile,
        });
        if (!validacao.ok) fail(validacao.status, validacao.error);
        const supervisorId = supervisorIdFor(responsavelId, targetProfile, ownerUid);
        const fields = {
          // Normaliza legado sem organizationId: sem isso a consulta
          // direta do vendedor (organizationId+responsavelId) nao
          // encontrava o lead transferido. userId existente preserva.
          organizationId: orgId, userId: doc.userId || orgId,
          responsavelId, vendedorId: responsavelId, supervisorId,
          historicoAtribuicao: appendHistoricoAtribuicao(doc.historicoAtribuicao, {
            de: atualUid || '', para: responsavelId, em: iso, por: actorUid, via: 'manual',
          }),
          updatedAt: iso, updatedBy: actorUid,
        };
        await writeFields(`${collection}/${id}`, fields, doc);
        // Confirma a gravacao relendo: sucesso so com responsavel novo
        // persistido (sem isso o gerente via 'transferido' e o vendedor
        // continuava sem o lead).
        const confirmado = await db.getDoc(`${collection}/${id}`);
        if (!confirmado
          || cleanText(confirmado.responsavelId, 128) !== responsavelId
          || cleanText(confirmado.vendedorId, 128) !== responsavelId
          || confirmado.organizationId !== orgId) {
          fail(502, 'equipe_failed');
        }
        return sendJson(res, 200, {
          ok: true,
          assignment: { collection, id, organizationId: orgId, responsavelId, vendedorId: responsavelId, supervisorId, updatedAt: iso, verified: true },
        });
      }

      // ---------------- config-set (gerente) ----------------
      if (action === 'config-set') {
        await requireGerente();
        if (!Array.isArray(payload.memberUids) || payload.memberUids.length > 200) {
          fail(400, 'invalid_payload');
        }
        const memberUids = [...new Set(payload.memberUids.map(v => cleanText(v, 128)))];
        if (memberUids.some(uid => !uidValido(uid))) fail(400, 'membro_invalido');
        for (const uid of memberUids) {
          const membro = await getProfile(uid);
          if (!naOrganizacao(membro, orgId) || !isActive(membro)
            || !['vendedor', 'supervisor'].includes(normalizeRole(membro.role))) {
            fail(400, 'membro_invalido');
          }
        }
        const bruto = await db.getDoc(`equipe_config/${orgId}`) || {};
        const atual = normalizeConfig(bruto);
        const config = {
          // Preserva metas/comissoes/permissoes/scripts (Etapa 4).
          ...bruto,
          autoAssignEnabled: payload.autoAssignEnabled === undefined
            ? atual.autoAssignEnabled : payload.autoAssignEnabled === true,
          memberUids,
          cursor: atual.cursor,
          updatedAt: iso, updatedBy: actorUid,
        };
        await db.setDoc(`equipe_config/${orgId}`, config);
        return sendJson(res, 200, { ok: true, config });
      }

      return responderErro(400, 'unknown_action');
    } catch (error) {
      if (error instanceof EquipeError) return responderErro(error.status, error.code);
      logSeguranca({ evento: 'erro_interno', endpoint: 'equipe', status: 502, motivo: action || 'sem_acao' });
      return responderErro(502, 'equipe_failed');
    }
  };
}

// So para teste/operacao: limpa o cache de config da org.
function limparCacheConfigOrg() { _cacheConfigOrg.clear(); }

export { createEquipeHandler, limparCacheConfigOrg };
export default createEquipeHandler();
