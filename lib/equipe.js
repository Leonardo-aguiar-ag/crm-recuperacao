// Lógica pura da equipe do CRM (gerente/supervisor/vendedor).
// Perfis em usuarios/{uid}; convites server-only em
// equipe_convites/{sha256(token)}; config em equipe_config/{organizationId}.
// organizationId é sempre o uid do dono (CRM_LEAD_OWNER_UID).
// Nada aqui acessa rede: api/equipe.js injeta db/auth e usa estas regras.
import crypto from 'node:crypto';
import { sanitizarMetaConsentimento } from './meta-consentimento.js';
import { sanitizarGoogleConsentimento } from './google-ads.js';

const ROLES = ['gerente', 'supervisor', 'vendedor'];
const STATUSES = ['ativo', 'pendente', 'bloqueado', 'recusado'];

const MENSAGENS = {
  unauthorized: 'Sessão expirada ou inválida. Entre de novo.',
  forbidden: 'Você não tem permissão para esta ação.',
  sem_acesso: 'Sua conta ainda não tem acesso ao CRM. Peça um convite ao gerente ou aguarde aprovação.',
  not_configured: 'Equipe não configurada no servidor.',
  unknown_action: 'Ação desconhecida.',
  invalid_payload: 'Dados inválidos.',
  invalid_json: 'Dados inválidos.',
  payload_too_large: 'Dados grandes demais.',
  method_not_allowed: 'Método não permitido.',
  invalid_role: 'Papel inválido. Use gerente, supervisor ou vendedor.',
  invalid_email: 'E-mail inválido.',
  invalid_uid: 'Usuário inválido.',
  invalid_supervisor: 'Supervisor inválido: precisa ser um supervisor ativo da equipe.',
  invalid_expires_days: 'Validade do convite deve ser sem validade ou de 1 a 30 dias.',
  auto_revogacao: 'Você não pode revogar o próprio acesso.',
  convite_invalido: 'Convite inválido. Peça um novo link ao gerente.',
  convite_expirado: 'Este convite expirou. Peça um novo link ao gerente.',
  convite_utilizado: 'Este convite já foi utilizado. Peça um novo link ao gerente.',
  convite_revogado: 'Este convite foi revogado. Peça um novo link ao gerente.',
  convite_email_divergente: 'Este convite foi emitido para outro e-mail. Entre com o e-mail convidado.',
  convite_nao_encontrado: 'Convite não encontrado.',
  perfil_nao_encontrado: 'Perfil não encontrado.',
  perfil_outra_organizacao: 'Este usuário pertence a outra organização.',
  owner_protegido: 'O dono do CRM não pode ser bloqueado, recusado ou rebaixado.',
  gerente_unico: 'Você é o único gerente ativo: não pode se bloquear ou se rebaixar.',
  responsavel_invalido: 'Responsável inválido: precisa ser um membro ativo da equipe.',
  documento_nao_encontrado: 'Lead/cliente não encontrado.',
  documento_fora_da_organizacao: 'Lead/cliente fora da sua organização.',
  atribuicao_fora_do_escopo: 'Você só pode atribuir leads/clientes da sua equipe, para você ou seus vendedores.',
  membro_invalido: 'Rodízio aceita só vendedores e supervisores ativos da equipe.',
  equipe_failed: 'Não consegui concluir agora. Tente de novo em instantes.',
  cadastro_invalido: 'Confira nome, e-mail e uma senha com pelo menos 8 caracteres.',
  proposta_fora_escopo: 'Esta proposta não está atribuída a você. Peça ao Leonardo para atribuir a proposta ao seu usuário antes de salvar.',
  proposta_sem_acesso: 'Seu acesso ainda não foi liberado para salvar propostas. Aguarde a aprovação do Leonardo.',
  analises_sem_acesso: 'Seu acesso ainda não foi liberado para Análises. Aguarde a aprovação do Leonardo.',
  proposta_invalida: 'Confira os dados da proposta e tente de novo.',
  proposta_nao_encontrada: 'Proposta não encontrada. Atualize a página e tente de novo.',
  registro_invalido: 'Registro inválido. Atualize a página e tente de novo.',
  forbidden: 'Seu papel não permite esta ação. Peça ao gerente.',
  cadastro_recebido: 'Solicitação registrada. Se este e-mail ainda não tinha conta, ela foi criada; entre com e-mail e senha e aguarde a aprovação do Leonardo. Se já tinha conta, entre normalmente.',
};

const mensagemEquipe = codigo => MENSAGENS[codigo] || MENSAGENS.equipe_failed;

// Cadastro publico por e-mail/senha (servidor): nome 2..160, e-mail
// valido, senha 8..128. Papel/organizacao nunca vem do corpo.
function validarCadastroEmail(payload) {
  const nome = cleanText(payload?.nome, 160);
  const email = cleanEmail(payload?.email);
  const senha = typeof payload?.senha === 'string' ? payload.senha : '';
  if (nome.length < 2 || !emailValido(email) || senha.length < 8 || senha.length > 128) {
    return { ok: false };
  }
  return { ok: true, nome, email, senha };
}

const cleanText = (v, max = 160) =>
  (typeof v === 'string' || typeof v === 'number')
    ? String(v).replace(/\s+/g, ' ').trim().slice(0, max)
    : '';
const cleanEmail = v => cleanText(v, 160).toLowerCase();
const emailValido = v => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v || '');
// uid do Firebase Auth é alfanumérico; aceita também . _ - : de ids legados.
const uidValido = v => typeof v === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(v);
const docIdValido = v => typeof v === 'string' && /^[A-Za-z0-9._:-]{1,200}$/.test(v);

// admin legado = gerente; papel ausente = vendedor (menor privilégio);
// papel desconhecido = null (fail closed).
function normalizeRole(role) {
  const r = cleanText(role, 30).toLowerCase();
  if (!r) return 'vendedor';
  if (r === 'admin') return 'gerente';
  return ROLES.includes(r) ? r : null;
}
// Papel pedido em convite/aprovação: só os três atuais (admin não entra).
function rolePedidoValido(role) {
  const r = cleanText(role, 30).toLowerCase();
  return ROLES.includes(r) ? r : null;
}
// status ausente = ativo legado; desconhecido = pendente (fail closed).
function normalizeStatus(status) {
  const s = cleanText(status, 30).toLowerCase();
  if (!s) return 'ativo';
  return STATUSES.includes(s) ? s : 'pendente';
}

const isActive = profile =>
  !!profile && normalizeStatus(profile.status) === 'ativo' && normalizeRole(profile.role) !== null;

const naOrganizacao = (profile, organizationId) =>
  !!profile && !!organizationId && profile.organizationId === organizationId;

// Gerente ativo da organização; o dono é sempre gerente.
function canManage({ uid, profile, ownerUid } = {}) {
  if (!uid || !ownerUid) return false;
  if (uid === ownerUid) return true;
  return naOrganizacao(profile, ownerUid) && isActive(profile) && normalizeRole(profile.role) === 'gerente';
}

// supervisorId que um lead/cliente recebe ao cair para este membro.
function supervisorIdFor(uid, profile, ownerUid) {
  if (uid === ownerUid) return '';
  const role = normalizeRole(profile?.role);
  if (role === 'supervisor') return uid;
  if (role === 'vendedor') return cleanText(profile?.supervisorId, 128);
  return '';
}

function publicProfile(uid, profile, ownerUid) {
  const p = profile || {};
  const isOwner = uid === ownerUid;
  return {
    uid,
    nome: cleanText(p.nome, 160),
    email: cleanEmail(p.email),
    role: isOwner ? 'gerente' : normalizeRole(p.role),
    status: isOwner ? 'ativo' : normalizeStatus(p.status),
    organizationId: isOwner ? ownerUid : (p.organizationId || ''),
    supervisorId: isOwner ? '' : cleanText(p.supervisorId, 128),
    createdAt: p.createdAt || '',
    updatedAt: p.updatedAt || '',
    lastAccessAt: p.lastAccessAt || '',
    isOwner,
  };
}

// --- convites ---
const hashInviteToken = token =>
  crypto.createHash('sha256').update(String(token || '')).digest('hex');
const generateInviteToken = () => crypto.randomBytes(32).toString('base64url');

// Estado do convite para um e-mail. Retorna código de erro ou null se válido.
function inviteError(invite, { organizationId, email, nowMs } = {}) {
  if (!invite || invite.organizationId !== organizationId) return 'convite_invalido';
  if (invite.revokedAt) return 'convite_revogado';
  if (invite.usedAt) return 'convite_utilizado';
  // expiresAt vazio = sem validade (indefinida): só revogação ou uso
  // encerram o convite. Valor preenchido inválido continua fail-closed.
  if (invite.expiresAt) {
    const expira = Date.parse(invite.expiresAt);
    if (!Number.isFinite(expira) || expira <= nowMs) return 'convite_expirado';
  }
  const emailConvite = cleanEmail(invite.email);
  if (emailConvite && emailConvite !== cleanEmail(email)) return 'convite_email_divergente';
  return null;
}

function publicInvite(id, invite, nowMs = Date.now()) {
  const inv = invite || {};
  const semValidade = !inv.expiresAt;
  const expira = semValidade ? NaN : Date.parse(inv.expiresAt);
  const status = inv.revokedAt ? 'revogado'
    : inv.usedAt ? 'utilizado'
      : (!semValidade && (!Number.isFinite(expira) || expira <= nowMs)) ? 'expirado' : 'pendente';
  return {
    id,
    email: cleanEmail(inv.email),
    role: normalizeRole(inv.role),
    supervisorId: cleanText(inv.supervisorId, 128),
    expiresAt: inv.expiresAt || '',
    semValidade,
    createdAt: inv.createdAt || '',
    createdBy: inv.createdBy || '',
    usedAt: inv.usedAt || '',
    usedBy: inv.usedBy || '',
    revokedAt: inv.revokedAt || '',
    status,
  };
}

// Validade pedida na criação do convite. undefined mantém o padrão de
// 7 dias (compatibilidade); null/0/'indefinida' = sem validade (não
// expira por tempo, continua uso único e revogável); 1..30 = dias.
// Retorna {ok:true, expiresDays:null|numero} ou {ok:false}.
function validadeConvite(valor) {
  if (valor === undefined) return { ok: true, expiresDays: 7 };
  if (valor === null || valor === 0) return { ok: true, expiresDays: null };
  if (typeof valor === 'string') {
    const v = valor.trim().toLowerCase();
    if (['', 'indefinida', 'sem-validade', 'sem_validade', '0'].includes(v)) {
      return { ok: true, expiresDays: null };
    }
    if (!/^\d+$/.test(v)) return { ok: false };
    valor = Number(v);
  }
  if (!Number.isInteger(valor) || valor < 1 || valor > 30) return { ok: false };
  return { ok: true, expiresDays: valor };
}

// Supervisor informado precisa existir, estar ativo, ser supervisor e da org.
function supervisorValido(supervisorId, supervisorProfile, organizationId) {
  if (!supervisorId) return true;
  return naOrganizacao(supervisorProfile, organizationId)
    && isActive(supervisorProfile)
    && normalizeRole(supervisorProfile.role) === 'supervisor';
}

// --- config / rodízio ---
function normalizeConfig(doc) {
  const c = doc || {};
  const memberUids = Array.isArray(c.memberUids)
    ? [...new Set(c.memberUids.filter(uidValido))]
    : [];
  const cursor = Number.isInteger(c.cursor) && c.cursor >= 0 ? c.cursor : 0;
  return {
    autoAssignEnabled: c.autoAssignEnabled === true,
    memberUids,
    cursor,
    updatedAt: c.updatedAt || '',
    updatedBy: c.updatedBy || '',
  };
}

const elegivelRodizio = (uid, profile, organizationId) =>
  naOrganizacao(profile, organizationId)
  && isActive(profile)
  && ['vendedor', 'supervisor'].includes(normalizeRole(profile.role));

// Próximo membro do rodízio a partir de config.cursor (posição a tentar),
// pulando quem não está mais ativo/elegível. members: array de perfis com
// uid, ou objeto/Map uid->perfil. Retorna {uid, profile, index, nextCursor}.
function chooseRoundRobin(members, config, { organizationId } = {}) {
  const cfg = normalizeConfig(config);
  const ids = cfg.memberUids;
  if (!ids.length) return null;
  const porUid = new Map();
  if (members instanceof Map) {
    for (const [uid, profile] of members) porUid.set(uid, profile);
  } else if (Array.isArray(members)) {
    for (const m of members) if (m?.uid) porUid.set(m.uid, m);
  } else if (members && typeof members === 'object') {
    for (const [uid, profile] of Object.entries(members)) porUid.set(uid, profile);
  }
  const inicio = ((cfg.cursor % ids.length) + ids.length) % ids.length;
  for (let passo = 0; passo < ids.length; passo += 1) {
    const index = (inicio + passo) % ids.length;
    const uid = ids[index];
    const profile = porUid.get(uid) || null;
    if (elegivelRodizio(uid, profile, organizationId)) {
      return { uid, profile, index, nextCursor: index + 1 };
    }
  }
  return null;
}

// Rodízio do lead novo do site: lê equipe_config/{ownerUid}, escolhe o
// próximo membro ativo, persiste cursor+1 e grava a atribuição em built.doc.
// Qualquer falha lança — quem chama cai para o dono (lead nunca se perde).
// Lead já existente (duplicate/update) não é redistribuído nem consome cursor.
async function aplicarRodizioSiteLead(db, built, { ownerUid, iso } = {}) {
  if (!db || !built?.doc || !ownerUid) return null;
  const configDoc = await db.getDoc(`equipe_config/${ownerUid}`);
  const config = normalizeConfig(configDoc);
  if (!config.autoAssignEnabled || !config.memberUids.length) return null;
  const existente = await db.getDoc(`leads/${built.id}`);
  if (existente) return null;
  const perfis = await Promise.all(
    config.memberUids.map(async uid => {
      const profile = await db.getDoc(`usuarios/${uid}`);
      return profile ? { uid, ...profile } : null;
    }),
  );
  const escolha = chooseRoundRobin(perfis.filter(Boolean), config, { organizationId: ownerUid });
  if (!escolha) return null;
  const em = iso || built.iso || new Date().toISOString();
  // Cursor primeiro: se esta escrita falhar, nada foi atribuído e o lead
  // segue para o dono como hoje.
  if (typeof db.patchDoc === 'function') {
    await db.patchDoc(`equipe_config/${ownerUid}`, {
      cursor: escolha.nextCursor, updatedAt: em, updatedBy: 'site-lead-rodizio',
    });
  } else {
    await db.setDoc(`equipe_config/${ownerUid}`, {
      ...(configDoc || {}), cursor: escolha.nextCursor, updatedAt: em, updatedBy: 'site-lead-rodizio',
    });
  }
  built.doc.responsavelId = escolha.uid;
  built.doc.vendedorId = escolha.uid;
  built.doc.supervisorId = supervisorIdFor(escolha.uid, escolha.profile, ownerUid);
  built.doc.historicoAtribuicao = [{
    de: ownerUid, para: escolha.uid, em, por: 'site-lead', via: 'rodizio',
  }];
  return escolha.uid;
}

// --- atribuição manual ---
// Valida fronteiras de assign. Retorna {ok:true} ou {error, status}.
function validateAssign({
  actorUid, actorProfile, ownerUid, doc, targetUid, targetProfile, currentProfile,
} = {}) {
  if (!doc || (doc.organizationId !== ownerUid && doc.userId !== ownerUid)) {
    return { error: 'documento_fora_da_organizacao', status: 403 };
  }
  // targetUid vazio = remover responsável (fila sem dono).
  const destinoDono = targetUid === ownerUid;
  if (targetUid && !destinoDono
    && !(naOrganizacao(targetProfile, ownerUid) && isActive(targetProfile))) {
    return { error: 'responsavel_invalido', status: 400 };
  }
  if (canManage({ uid: actorUid, profile: actorProfile, ownerUid })) return { ok: true };
  const actorRole = normalizeRole(actorProfile?.role);
  if (!naOrganizacao(actorProfile, ownerUid) || !isActive(actorProfile) || actorRole !== 'supervisor') {
    return { error: 'forbidden', status: 403 };
  }
  // Supervisor: destino ele mesmo, vendedor ativo sob ele ou remover...
  const destinoOk = !targetUid || targetUid === actorUid
    || (normalizeRole(targetProfile?.role) === 'vendedor'
      && cleanText(targetProfile?.supervisorId, 128) === actorUid);
  // ...e documento dele, de vendedor sob ele ou com supervisorId dele.
  const atualUid = cleanText(doc.responsavelId || doc.vendedorId, 128);
  const documentoOk = cleanText(doc.supervisorId, 128) === actorUid
    || atualUid === actorUid
    || (atualUid && normalizeRole(currentProfile?.role) === 'vendedor'
      && cleanText(currentProfile?.supervisorId, 128) === actorUid);
  if (!destinoOk || !documentoOk) {
    return { error: 'atribuicao_fora_do_escopo', status: 403 };
  }
  return { ok: true };
}

function appendHistoricoAtribuicao(existing, entry) {
  const lista = Array.isArray(existing) ? existing.filter(e => e && typeof e === 'object') : [];
  return [...lista, entry].slice(-50);
}

// --- Firebase Auth (Identity Toolkit) ---
// Converte um userInfo cru para o mínimo seguro: nunca hash/senha/salt.
function mapAuthUser(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const uid = raw.localId || raw.uid;
  if (!uidValido(uid)) return null;
  const msParaIso = v => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? new Date(n).toISOString() : '';
  };
  return {
    uid,
    nome: cleanText(raw.displayName || raw.nome, 160),
    email: cleanEmail(raw.email),
    disabled: raw.disabled === true,
    createdAt: typeof raw.createdAt === 'string' && raw.createdAt.includes('T')
      ? raw.createdAt : msParaIso(raw.createdAt),
    lastLoginAt: typeof raw.lastLoginAt === 'string' && raw.lastLoginAt.includes('T')
      ? raw.lastLoginAt : msParaIso(raw.lastLoginAt),
  };
}

// Mescla perfis da org com usuários do Auth por uid. authUsers já
// normalizados por mapAuthUser (ou crus, são normalizados aqui).
function mergeMembers({ profiles = [], authUsers = [], ownerUid } = {}) {
  const porUid = new Map();
  for (const row of profiles) {
    const uid = row?.id || row?.uid;
    const data = row?.data || row;
    if (!uidValido(uid) || !data) continue;
    if (uid !== ownerUid && data.organizationId !== ownerUid) continue;
    porUid.set(uid, { profile: data, auth: null });
  }
  for (const raw of authUsers) {
    const auth = mapAuthUser(raw);
    if (!auth) continue;
    // Isolamento: conta Auth sem perfil nesta organizacao e de outra
    // base/conta — nao entra na lista (nem e-mail/nome vazam p/ gerente).
    // Quem solicitou acesso tem perfil pendente; o dono sempre aparece.
    if (auth.uid !== ownerUid && !porUid.has(auth.uid)) continue;
    const atual = porUid.get(auth.uid) || { profile: null, auth: null };
    atual.auth = auth;
    porUid.set(auth.uid, atual);
  }
  const ordemRole = { gerente: 0, supervisor: 1, vendedor: 2 };
  return [...porUid.entries()]
    .map(([uid, { profile, auth }]) => {
      const isOwner = uid === ownerUid;
      const base = profile ? publicProfile(uid, profile, ownerUid) : null;
      return {
        uid,
        nome: base?.nome || auth?.nome || '',
        email: base?.email || auth?.email || '',
        role: isOwner ? 'gerente' : (base ? base.role : null),
        status: isOwner ? 'ativo' : (base ? base.status : 'sem_acesso'),
        supervisorId: base?.supervisorId || '',
        lastAccessAt: base?.lastAccessAt || auth?.lastLoginAt || '',
        createdAt: base?.createdAt || auth?.createdAt || '',
        authOnly: !profile,
        disabled: auth?.disabled === true,
        isOwner,
      };
    })
    .sort((a, b) =>
      ((ordemRole[a.role] ?? 3) - (ordemRole[b.role] ?? 3))
      || String(a.nome || a.email).localeCompare(String(b.nome || b.email)));
}

// --- escopo de leitura de dados (isolamento entre bases) ---
// Registro pertence a organizacao quando organizationId == org, ou
// legado sem organizationId com userId == org. Registro com
// organizationId de outra org nunca entra, mesmo se responsavelId/
// supervisorId apontarem para um membro desta org.
function registroDaOrganizacao(data, organizationId) {
  if (!data || !organizationId) return false;
  if (data.organizationId) return data.organizationId === organizationId;
  return data.userId === organizationId;
}

// Quem pode ler um lead/cliente/tarefa da organizacao:
// gerente: toda a base da org; supervisor: equipe dele
// (supervisorId == uid) + atribuidos a ele; vendedor: so atribuidos
// a ele. Tarefa pessoal (userId == uid, org compativel) e do proprio.
function podeLerRegistro({ uid, profile, ownerUid, data } = {}) {
  if (!uid || !ownerUid || !data) return false;
  const pessoal = data.userId === uid
    && (!data.organizationId || data.organizationId === ownerUid);
  if (uid === ownerUid) return registroDaOrganizacao(data, ownerUid) || pessoal;
  if (!naOrganizacao(profile, ownerUid) || !isActive(profile)) return false;
  if (pessoal) return true;
  if (!registroDaOrganizacao(data, ownerUid)) return false;
  const role = normalizeRole(profile.role);
  if (role === 'gerente') return true;
  if (data.responsavelId === uid || data.vendedorId === uid) return true;
  if (role === 'supervisor' && data.supervisorId === uid) return true;
  return false;
}

// Consultas escopadas da acao 'dados' (conserto de quota 22/12/2026):
// antes, cada refresh de 30s do vendedor/supervisor lia clients/leads/
// tarefas em dobro (userId e organizationId, ate 5000 por colecao) e
// filtrava por papel depois — um vendedor com a aba aberta estourava a
// quota gratuita de leituras em poucas horas. Agora a consulta ja nasce
// escopada por responsavel/supervisor dentro da organizacao, e o filtro
// podeLerRegistro continua como defesa. Gerente mantem a leitura ampla
// da org (inclui legado sem organizationId via userId == org).
// Retorna lista de conjuntos de filtros (AND dentro de cada conjunto).
function consultasEscopadas({ role, uid, organizationId, colecao } = {}) {
  const org = { field: 'organizationId', op: 'EQUAL', value: organizationId };
  if (!uid || !organizationId) return [];
  if (role === 'gerente') {
    return [[org], [{ field: 'userId', op: 'EQUAL', value: organizationId }]];
  }
  const consultas = [
    [org, { field: 'responsavelId', op: 'EQUAL', value: uid }],
    [org, { field: 'vendedorId', op: 'EQUAL', value: uid }],
  ];
  if (role === 'supervisor') {
    consultas.push([org, { field: 'supervisorId', op: 'EQUAL', value: uid }]);
  }
  if (colecao === 'tarefas') {
    // Tarefa pessoal do membro (userId == uid, org compativel).
    consultas.push([{ field: 'userId', op: 'EQUAL', value: uid }]);
  }
  return consultas;
}

// Proposta por link (aba Propostas): mesmo escopo da leitura.
// Legada (userId=dono, sem responsavelId) e do dono/gerente da org;
// nova nasce userId/organizationId=org, responsavelId=criador e
// supervisorId do criador. Vendedor so as dele, supervisor a equipe
// dele, gerente/dono a organizacao. Outra org nunca entra.
function podeAcessarPropostaLink({ uid, profile, ownerUid, data } = {}) {
  if (!data) return false;
  const normalizada = {
    ...data,
    organizationId: data.organizationId || ownerUid,
    userId: data.userId || ownerUid,
    responsavelId: data.responsavelId || data.vendedorId || ownerUid,
  };
  // pessoal de podeLerRegistro usa userId==uid: proposta nova tem
  // userId=org, entao nao abre para vendedor por esse caminho.
  return podeLerRegistro({ uid, profile, ownerUid, data: normalizada });
}

// Metas da aba Analises: cada usuario ativo tem as suas
// (configuracoes/{uid}_metas). Numero invalido/negativo vira 0.
function sanitizarMetasAnalises(dados) {
  const num = (v, teto) => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? Math.min(n, teto) : 0;
  };
  return {
    metaValor: num(dados?.metaValor, 1e9),
    metaVendas: Math.floor(num(dados?.metaVendas, 1e6)),
    comissaoPct: num(dados?.comissaoPct, 100),
  };
}

// --- salvar proposta (clients) pelo servidor ---
// Allowlist dos campos do formulario de proposta. userId/organizationId/
// responsavelId/supervisorId/createdBy/updatedBy NUNCA vem do corpo:
// o handler forca pelo perfil/sessao (isolamento entre bases).
const CAMPOS_PROPOSTA_TEXTO = [
  'data','numeroProposta','nomeTitular','razaoSocial','cpfTitular','cnpjTitular','tipoDocEmp',
  'dataVigencia','telefoneTitular','telefoneNormalizado','emailTitular','dataNascimento',
  'tipoCliente','produto','modalidadePlano','coparticipacao','planoEscolhido','acomodacao',
  'status','searchNome','searchTelefone','searchEmail','dataImplantacao','dataPagamento',
  'fonteVenda','praca','administradora','codigo','anotacoes','boletoValor','boletoVencimento',
  'whatsappAtendimentoId','whatsappAtendimentoNome','whatsappAtendimentoNumero','origem','observacoes',
  'campanha','codigoOrigem','origemEvidencia',
  'propostaAceitaId','propostaAceitaEm','leadId','clienteOrigemId',
  // Arte/carimbos de etapa e consentimento Meta (tupla validada abaixo):
  // sem isto salvar a ficha do cliente derrubava o sinal qualificado.
  'arteCodigo','arteId','arteNome','arteEvidencia',
  'triagemCompletaEm','propostaEnviadaEm','documentosRecebidosEm','vendaEm',
  'metaConsentimentoEm','metaConsentimentoFonte',
  'metaConsentimentoTextoVersao','metaConsentimentoRevogadoEm',
  // Google Ads offline (gclid + tupla validada abaixo) e simulacao
  // planos.html: acompanham a pessoa do lead p/ a ficha do cliente.
  'gclid','gclidCapturadoEm','idades',
  'googleConsentimentoEm','googleConsentimentoFonte',
  'googleConsentimentoTextoVersao','googleConsentimentoRevogadoEm',
];
const CAMPOS_PROPOSTA_NUMERO = [
  'qtdVidas','probabilidadeFechamento','valorSemDesconto','valorSemDescontoNum',
  'valorComDesconto','valorComDescontoNum',
];
const CAMPOS_PROPOSTA_LISTA = ['etiquetas','dependentes','pagamentos','interacoes','historico','anexos'];
function sanitizarValorProposta(v, profundidade = 0) {
  if (v === null || typeof v === 'boolean') return v;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string') {
    // Anexo pesado fora do Firestore (item 5): data: longo nao persiste
    // (nem truncado/corrompido); o pathname do Blob e que fica.
    if (v.length > 4000 && v.startsWith('data:')) return '';
    return v.slice(0, 4000);
  }
  if (Array.isArray(v)) {
    if (profundidade >= 3) return [];
    return v.slice(0, 200).map(x => sanitizarValorProposta(x, profundidade + 1));
  }
  if (v && typeof v === 'object' && profundidade < 3) {
    const out = {};
    for (const [k, val] of Object.entries(v).slice(0, 60)) {
      if (!/^[A-Za-z0-9_]{1,60}$/.test(k)) continue;
      out[k] = sanitizarValorProposta(val, profundidade + 1);
    }
    return out;
  }
  return null;
}
function sanitizarProposta(dados) {
  if (!dados || typeof dados !== 'object' || Array.isArray(dados)) return null;
  const out = {};
  for (const campo of CAMPOS_PROPOSTA_TEXTO) {
    if (dados[campo] !== undefined && dados[campo] !== null) {
      out[campo] = String(dados[campo]).slice(0, campo === 'anotacoes' ? 20000 : 1000);
    }
  }
  for (const campo of CAMPOS_PROPOSTA_NUMERO) {
    const n = Number(dados[campo]);
    if (dados[campo] !== undefined && dados[campo] !== null && dados[campo] !== '' && Number.isFinite(n)) out[campo] = n;
  }
  if (typeof dados.temDesconto === 'boolean') out.temDesconto = dados.temDesconto;
  if (typeof dados.metaConsentimento === 'boolean') out.metaConsentimento = dados.metaConsentimento;
  if (typeof dados.googleConsentimento === 'boolean') out.googleConsentimento = dados.googleConsentimento;
  for (const campo of ['simulacao','googleAds','avaliacaoPosVenda','googleAdsConversoes']) {
    if (dados[campo] && typeof dados[campo] === 'object' && !Array.isArray(dados[campo])) {
      out[campo] = sanitizarValorProposta(dados[campo]);
    }
  }
  // "Sim" sem tupla completa (data/fonte/versao) nao grava: escrita
  // parcial preserva a decisao anterior, inclusive revogacao.
  sanitizarMetaConsentimento(out);
  sanitizarGoogleConsentimento(out);
  for (const campo of CAMPOS_PROPOSTA_LISTA) {
    if (Array.isArray(dados[campo])) out[campo] = sanitizarValorProposta(dados[campo]);
  }
  if (Array.isArray(out.dependentes)) {
    out.dependentes = out.dependentes.map(d => {
      if (!d || typeof d !== 'object' || Array.isArray(d)) return d;
      const dep = { ...d };
      dep.dataNascimento = /^\d{4}-\d{2}-\d{2}$/.test(String(dep.dataNascimento || '')) ? String(dep.dataNascimento) : '';
      dep.aproveitamentoCarencia = ['sim', 'nao'].includes(dep.aproveitamentoCarencia) ? dep.aproveitamentoCarencia : '';
      return dep;
    });
  }
  if (!cleanText(out.nomeTitular, 200)) return null;
  return out;
}

// Registro generico (leads/tarefas/config/pessoas/filtros): copia
// campos simples/listas/objetos com tetos, nunca campos de escopo.
const CAMPOS_ESCOPO = new Set(['userId','organizationId','responsavelId','vendedorId','supervisorId','createdBy','updatedBy','id']);
function sanitizarRegistro(dados) {
  if (!dados || typeof dados !== 'object' || Array.isArray(dados)) return null;
  const out = {};
  for (const [k, v] of Object.entries(dados).slice(0, 120)) {
    if (CAMPOS_ESCOPO.has(k) || !/^[A-Za-z0-9_]{1,60}$/.test(k) || v === undefined) continue;
    out[k] = sanitizarValorProposta(v);
  }
  // Mesma barreira dos consentimentos Meta/Google no registro generico
  // (leads/clients): sim incompleto sai, nao/revogacao fica.
  return sanitizarGoogleConsentimento(sanitizarMetaConsentimento(out));
}

export {
  ROLES, STATUSES, mensagemEquipe, validarCadastroEmail, sanitizarProposta, sanitizarRegistro,
  registroDaOrganizacao, podeLerRegistro, podeAcessarPropostaLink, sanitizarMetasAnalises,
  consultasEscopadas,
  cleanText, cleanEmail, emailValido, uidValido, docIdValido,
  normalizeRole, rolePedidoValido, normalizeStatus, isActive, naOrganizacao,
  canManage, supervisorIdFor, publicProfile,
  hashInviteToken, generateInviteToken, inviteError, publicInvite, validadeConvite, supervisorValido,
  normalizeConfig, chooseRoundRobin, aplicarRodizioSiteLead,
  validateAssign, appendHistoricoAtribuicao,
  mapAuthUser, mergeMembers,
};
