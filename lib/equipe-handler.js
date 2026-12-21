// POST /api/equipe — backend da equipe do CRM (gerente/supervisor/vendedor).
// JSON {action, ...} com Bearer Firebase ID token em todas as ações.
// organizationId = uid do dono (CRM_LEAD_OWNER_UID). Perfis em
// usuarios/{uid}, convites server-only em equipe_convites/{sha256(token)}
// (o token cru só aparece uma vez, no linkPath da criação), config do
// rodízio em equipe_config/{organizationId}.
// Respostas {ok:true, ...} / {ok:false, error:'codigo', message:'pt-BR'}.
import { requireFirebaseUser, sendJson } from './firebase-auth.js';
import { createFirestoreClient, parseServiceAccount, googleToken } from './firestore-rest.js';
import {
  chaveIp, criarLimitador, responderSeLimitado, corpoMuitoGrande, objetoSimples, logSeguranca,
} from './http-security.js';
import {
  mensagemEquipe, cleanText, cleanEmail, emailValido, uidValido, docIdValido,
  normalizeRole, rolePedidoValido, normalizeStatus, isActive, naOrganizacao,
  canManage, supervisorIdFor, publicProfile,
  hashInviteToken, generateInviteToken, inviteError, publicInvite, validadeConvite, supervisorValido,
  normalizeConfig, validateAssign, appendHistoricoAtribuicao,
  mapAuthUser, mergeMembers,
} from './equipe.js';

// Equipe é pequena e autenticada: teto folgado por IP, balde apertado
// só para falha de autenticação (mesmo padrão dos outros endpoints).
const limiteGeral = criarLimitador({ limite: 300 });
const limiteFalhaAuth = criarLimitador({ limite: 30 });
const MAX_CORPO_BYTES = 16 * 1024;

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

// Dependências injetáveis para teste (mesmo padrão de api/backup-crm.js).
function createEquipeHandler({
  env = process.env,
  createDb = createFirestoreClient,
  requireUser = requireFirebaseUser,
  now = () => new Date(),
  listAuthUsers = null,
  randomToken = generateInviteToken,
} = {}) {
  const listarAuth = listAuthUsers || (() => listAuthUsersPadrao(env));

  return async function handler(req, res) {
    res.setHeader('Cache-Control', 'no-store');
    const responderErro = (status, code, extra = {}) =>
      sendJson(res, status, { ok: false, error: code, message: mensagemEquipe(code), ...extra });
    if (req.method !== 'POST') return responderErro(405, 'method_not_allowed');
    if (responderSeLimitado(res, limiteGeral.consumir(chaveIp(req, 'equipe')), sendJson)) {
      logSeguranca({ evento: 'rate_limit', endpoint: 'equipe', status: 429, motivo: 'geral' });
      return undefined;
    }
    if (corpoMuitoGrande(req.body, MAX_CORPO_BYTES)) {
      logSeguranca({ evento: 'payload_rejeitado', endpoint: 'equipe', status: 413, motivo: 'corpo_grande' });
      return responderErro(413, 'payload_too_large');
    }
    let payload = req.body;
    if (typeof payload === 'string') {
      try { payload = JSON.parse(payload); } catch { return responderErro(400, 'invalid_json'); }
    }
    if (!objetoSimples(payload)) return responderErro(400, 'invalid_payload');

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
          responsavelId, vendedorId: responsavelId, supervisorId,
          historicoAtribuicao: appendHistoricoAtribuicao(doc.historicoAtribuicao, {
            de: atualUid || '', para: responsavelId, em: iso, por: actorUid, via: 'manual',
          }),
          updatedAt: iso, updatedBy: actorUid,
        };
        await writeFields(`${collection}/${id}`, fields, doc);
        return sendJson(res, 200, {
          ok: true,
          assignment: { collection, id, responsavelId, vendedorId: responsavelId, supervisorId, updatedAt: iso },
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
        const atual = normalizeConfig(await db.getDoc(`equipe_config/${orgId}`));
        const config = {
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

export { createEquipeHandler };
export default createEquipeHandler();
