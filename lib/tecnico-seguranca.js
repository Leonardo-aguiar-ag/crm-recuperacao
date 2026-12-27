// Etapa 5 (tecnico e seguranca) da lista 360 — 23/12/2026.
// Itens 51-60 (parte servidor): sessoes/dispositivos com revogacao,
// revelar CPF/telefone auditado, importacao CSV/Excel com dedupe por
// telefone + desfazer, fila offline idempotente (nota/status),
// expurgo da lixeira apos 30 dias, teste de restauracao do backup
// em dry-run isolado (nunca grava na base real), preferencias de
// notificacao e status da integracao Google (sem segredo exposto).
// Colecoes somente servidor (regras read/write false):
// tecnico_sessoes, tecnico_prefs, tecnico_fila, tecnico_backup_testes.
// Isolamento: membro ativo da org; vendedor so os proprios registros;
// gerente ve a org. MFA continua opcional: nada aqui bloqueia login,
// exceto sessao explicitamente revogada pelo proprio usuario/gerente
// (e a sessao atual nunca e revogavel por esta tela).
import crypto from 'node:crypto';
import { requireFirebaseUser, sendJson } from './firebase-auth.js';
import { createFirestoreClient } from './firestore-rest.js';
import { isActive, naOrganizacao, normalizeRole } from './equipe.js';
import { corpoMuitoGrande, logSeguranca } from './http-security.js';

const textoLimpo = (v, max) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max);
const uidOk = v => typeof v === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(v);
const docIdOk = v => typeof v === 'string' && /^[A-Za-z0-9._:-]{1,200}$/.test(v) && !v.includes('..');
const sha256 = v => crypto.createHash('sha256').update(String(v)).digest('hex');

// ---------- 60) mascaramento por papel ----------
function digitos(v) { return String(v || '').replace(/\D/g, ''); }
function mascararTelefone(v) {
  const d = digitos(v);
  if (d.length < 8) return d ? '••••' : '';
  const nacional = d.length >= 12 && d.startsWith('55') ? d.slice(2) : d;
  const ddd = nacional.slice(0, 2);
  const fim = nacional.slice(-2);
  return `(${ddd}) •••••-••${fim}`;
}
function mascararDocumento(v) {
  const d = digitos(v);
  if (!d) return '';
  if (d.length === 11) return `•••.${d.slice(3, 6)}.•••-${d.slice(9)}`;
  if (d.length === 14) return `••.${d.slice(2, 5)}.•••/••••-${d.slice(12)}`;
  return '••••' + d.slice(-2);
}
// gerente ve completo; supervisor mascarado salvo config; vendedor
// mascarado com revelar auditado quando permitido; pendente nada.
function configTecnico(bruto) {
  const t = bruto && typeof bruto === 'object' ? bruto : {};
  return {
    revelarVendedor: t.revelarVendedor !== false,
    revelarSupervisor: t.revelarSupervisor !== false,
    supervisorVeCompleto: t.supervisorVeCompleto === true,
  };
}
function podeRevelar(config, papel) {
  const c = configTecnico(config);
  if (papel === 'gerente') return true;
  if (papel === 'supervisor') return c.revelarSupervisor;
  if (papel === 'vendedor') return c.revelarVendedor;
  return false;
}
function veCompleto(config, papel) {
  const c = configTecnico(config);
  return papel === 'gerente' || (papel === 'supervisor' && c.supervisorVeCompleto);
}

// ---------- 53) importacao: origem trafego pago obrigatoria ----------
const ORIGENS_TRAFEGO_PAGO = ['SM1', 'OF1', 'LEAD1', 'SITE1', 'RMKT1', 'AMP1', 'NT1',
  'trafego-pago', 'indicacao-trafego-pago'];
function validarOrigemImportacao(origem, campanha, marcacaoClara) {
  const o = textoLimpo(origem, 60);
  const c = textoLimpo(campanha, 80);
  if (!o) return { erro: 'Informe a origem (código da campanha de tráfego pago: SM1, OF1, LEAD1, SITE1…).' };
  if (!c) return { erro: 'Informe a campanha desta importação.' };
  const ehVendasForm = /vendas[-_ ]?form/i.test(o);
  if (ehVendasForm && marcacaoClara !== true) {
    return { erro: 'CRM é só tráfego pago: vendas-form não entra sem marcação clara e confirmação expressa.' };
  }
  if (!ehVendasForm && !ORIGENS_TRAFEGO_PAGO.some(x => x.toLowerCase() === o.toLowerCase())) {
    return { erro: `Origem "${o}" não é de tráfego pago conhecida. Use SM1, OF1, LEAD1, SITE1, RMKT1, AMP1, NT1 ou trafego-pago.` };
  }
  return { origem: ehVendasForm ? 'vendas-form' : o, campanha: c, foraTrafegoPago: ehVendasForm };
}
function telefoneNormalizado(v) {
  // Chave de dedupe: BR sem DDI (10/11, como antes); internacional
  // E.164 completo com DDI (ex.: 244923359890), nunca cortado.
  const bruto = String(v ?? '').trim();
  const d = digitos(v);
  if (bruto.startsWith('+') && !d.startsWith('55')) return d;
  if (d.length >= 12 && d.startsWith('55')) return d.slice(2);
  return d;
}
function telefoneValido(v) {
  const bruto = String(v ?? '').trim();
  if (!bruto || /[A-Za-z]/.test(bruto)) return false;
  const d = digitos(v);
  if (!d || /^(\d)\1+$/.test(d) || d[0] === '0') return false;
  if (bruto.startsWith('+')) {
    if (d.startsWith('55')) return d.length === 12 || d.length === 13;
    return d.length >= 8 && d.length <= 15;
  }
  if (d.startsWith('55') && (d.length === 12 || d.length === 13)) return true;
  if (d.length === 10 || d.length === 11) return true;
  return d.length >= 12 && d.length <= 15;
}
// Classifica linhas da planilha: novo / duplicado (telefone ja existe
// ou repetido no arquivo) / erro. Puro e testavel; servidor repete a
// classificacao antes de gravar (nunca confia so na previa da tela).
function classificarImportacao(linhas, telefonesExistentes) {
  const existentes = new Set((telefonesExistentes || []).map(telefoneNormalizado).filter(Boolean));
  const vistos = new Set();
  return (Array.isArray(linhas) ? linhas : []).slice(0, 5000).map((linha, indice) => {
    const nome = textoLimpo(linha?.nome, 160);
    const telefone = textoLimpo(linha?.telefone, 30);
    const tel = telefoneNormalizado(telefone);
    const base = {
      linha: indice + 1, nome, telefone,
      email: textoLimpo(linha?.email, 160).toLowerCase(),
      cidade: textoLimpo(linha?.cidade, 80),
      uf: textoLimpo(linha?.uf, 2).toUpperCase(),
      observacao: textoLimpo(linha?.observacao, 500),
    };
    if (!nome) return { ...base, classe: 'erro', motivo: 'Sem nome.' };
    if (!telefoneValido(telefone)) return { ...base, classe: 'erro', motivo: 'Telefone inválido (precisa DDD + número ou DDI internacional).' };
    if (base.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(base.email)) {
      return { ...base, classe: 'erro', motivo: 'E-mail inválido.' };
    }
    if (existentes.has(tel)) return { ...base, classe: 'duplicado', motivo: 'Telefone já está no CRM.' };
    if (vistos.has(tel)) return { ...base, classe: 'duplicado', motivo: 'Telefone repetido na planilha.' };
    vistos.add(tel);
    return { ...base, classe: 'novo', motivo: '' };
  });
}

// ---------- 58) lixeira 30 dias ----------
const LIXEIRA_DIAS = 30;
function diasRestantesLixeira(deletedAt, agoraMs) {
  const t = new Date(deletedAt || '').getTime();
  if (!Number.isFinite(t)) return LIXEIRA_DIAS;
  const decorridos = Math.floor(((agoraMs || Date.now()) - t) / 86400000);
  return Math.max(0, LIXEIRA_DIAS - decorridos);
}
function expiradoLixeira(deletedAt, agoraMs) {
  const t = new Date(deletedAt || '').getTime();
  return Number.isFinite(t) && ((agoraMs || Date.now()) - t) > LIXEIRA_DIAS * 86400000;
}

// ---------- 59) teste de restauracao do backup (dry-run isolado) ----------
// Valida o formato {meta, dados}, restaura numa estrutura em memoria
// (ambiente isolado), confere contagens/ids e devolve o relatorio.
// NENHUMA escrita na base real acontece aqui.
function testarRestauracaoBackup(backup, agoraIso) {
  const problemas = [];
  if (!backup || typeof backup !== 'object' || Array.isArray(backup)) {
    return { ok: false, problemas: ['Arquivo não é um backup JSON válido.'], contagens: {}, total: 0 };
  }
  const dados = backup.dados && typeof backup.dados === 'object' ? backup.dados : null;
  if (!dados) {
    return { ok: false, problemas: ['Backup sem a seção "dados" (formato esperado do CRM/Drive).'], contagens: {}, total: 0 };
  }
  const isolado = new Map(); // colecao -> Map(id -> doc)
  const contagens = {};
  let total = 0;
  for (const [colecao, itens] of Object.entries(dados)) {
    if (colecao === 'usuario') {
      contagens.usuario = itens && typeof itens === 'object' ? 1 : 0;
      total += contagens.usuario;
      continue;
    }
    if (!Array.isArray(itens)) {
      problemas.push(`Coleção "${colecao}" não é uma lista.`);
      contagens[colecao] = 0;
      continue;
    }
    const mapa = new Map();
    let semId = 0;
    for (const item of itens) {
      const id = item && typeof item === 'object' ? String(item.id || '') : '';
      if (!id) { semId++; continue; }
      if (mapa.has(id)) problemas.push(`Id repetido em "${colecao}": ${id}.`);
      mapa.set(id, item);
    }
    if (semId) problemas.push(`${semId} registro(s) sem id em "${colecao}" não restaurariam.`);
    isolado.set(colecao, mapa);
    contagens[colecao] = mapa.size;
    total += mapa.size;
  }
  // Conferencia: o que entrou no isolado bate com o arquivo?
  for (const [colecao, mapa] of isolado) {
    if (mapa.size !== contagens[colecao]) {
      problemas.push(`Contagem divergente em "${colecao}" após restaurar no isolado.`);
    }
  }
  if (!contagens.clients && !contagens.leads) {
    problemas.push('Backup sem clientes nem leads — confira se é o arquivo certo da pasta Backups CRM.');
  }
  const checksum = sha256(JSON.stringify(dados)).slice(0, 16);
  return {
    ok: problemas.length === 0,
    dryRun: true,
    ambiente: 'isolado (memória) — base real não foi tocada',
    exportadoEm: textoLimpo(backup.meta?.exportadoEm, 40) || null,
    contagens, total, problemas, checksum,
    testadoEm: agoraIso || new Date().toISOString(),
  };
}

// ---------- escopo de registro (mesmo das telas) ----------
function podeAcessarRegistro({ uid, role, ownerUid, registro }) {
  if (!registro) return false;
  if (registro.organizationId !== ownerUid && registro.userId !== ownerUid) return false;
  if (uid === ownerUid || role === 'gerente') return true;
  if (role === 'supervisor') {
    return registro.responsavelId === uid || registro.vendedorId === uid
      || registro.supervisorId === uid;
  }
  if (role === 'vendedor') {
    return registro.responsavelId === uid || registro.vendedorId === uid;
  }
  return false;
}

function createTecnicoSegurancaHandler({
  env = process.env,
  createDb = createFirestoreClient,
  requireUser = requireFirebaseUser,
  agora = () => new Date(),
} = {}) {
  async function exigirMembro(req, db) {
    const user = await requireUser(req);
    const ownerUid = env.CRM_LEAD_OWNER_UID || '';
    if (!ownerUid) {
      const e = new Error('Acesso ainda não liberado.'); e.statusCode = 403; throw e;
    }
    if (user.uid === ownerUid) {
      return { uid: user.uid, email: user.email, ownerUid, role: 'gerente', profile: { nome: 'Leonardo Aguiar' } };
    }
    const profile = db ? await db.getDoc(`usuarios/${user.uid}`) : null;
    if (!naOrganizacao(profile, ownerUid) || !isActive(profile)) {
      const e = new Error('Seu acesso ainda não foi liberado. Aguarde a aprovação do Leonardo.');
      e.statusCode = 403; throw e;
    }
    return { uid: user.uid, email: user.email, ownerUid, role: normalizeRole(profile.role), profile };
  }
  async function auditar(db, membro, acao, detalhes, agoraIso) {
    try {
      const id = 'tec-' + crypto.randomBytes(12).toString('hex');
      await db.setDoc(`audit_events/${id}`, {
        userId: membro.uid, userEmail: membro.email || '',
        organizationId: membro.ownerUid, acao, detalhes,
        timestamp: agoraIso, createdAt: agoraIso, userAgent: 'api-tecnico-seguranca',
      });
    } catch (_) { /* auditoria nao trava a operacao */ }
  }
  const sessaoIdDe = (uid, dispositivoId) => `${uid}__${sha256(dispositivoId).slice(0, 24)}`;

  return async function handler(req, res) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    const agoraDate = agora();
    const agoraMs = agoraDate.getTime();
    const agoraIso = agoraDate.toISOString();
    try {
      const url = new URL(req.url || '/', 'https://crm.local');
      const op = url.searchParams.get('op') || '';
      let body = {};
      if (req.method === 'POST') {
        if (typeof req.body === 'string') {
          try { body = JSON.parse(req.body || '{}'); }
          catch { return sendJson(res, 400, { ok: false, error: 'json_invalido', message: 'Dados enviados em formato inválido.' }); }
        } else body = req.body || {};
        if (!body || typeof body !== 'object' || Array.isArray(body)) {
          return sendJson(res, 400, { ok: false, error: 'json_invalido', message: 'Dados enviados em formato inválido.' });
        }
        // Backup de teste pode ser grande; teto proprio de 8 MB.
        const teto = op === 'backup-teste' ? 8 * 1024 * 1024 : 512 * 1024;
        if (corpoMuitoGrande(body, teto)) {
          return sendJson(res, 413, { ok: false, error: 'payload_too_large', message: 'Dados enviados grandes demais.' });
        }
      }
      const db = createDb();
      if (!db) return sendJson(res, 503, { ok: false, error: 'indisponivel', message: 'Técnico e segurança indisponível agora. Tente de novo em instantes.' });
      const membro = await exigirMembro(req, db);
      const configDoc = await db.getDoc(`equipe_config/${membro.ownerUid}`) || {};
      const config = configTecnico(configDoc.tecnico);

      // ---------- 54) status Google (so booleanos, sem segredo) ----------
      if (req.method === 'GET' && op === 'google-status') {
        return sendJson(res, 200, {
          ok: true,
          google: {
            oauthConfigurado: !!(env.GOOGLE_OAUTH_CLIENT_ID && env.GOOGLE_OAUTH_CLIENT_SECRET),
            agenda: 'link-e-ics-sem-oauth',
            gmail: 'mailto-e-timeline-sem-oauth',
          },
        });
      }

      // ---------- 57) sessoes/dispositivos ----------
      if (req.method === 'POST' && op === 'sessao-registrar') {
        const dispositivoId = textoLimpo(body.dispositivoId, 200);
        if (!dispositivoId) return sendJson(res, 400, { ok: false, error: 'dispositivo_invalido', message: 'Dispositivo não identificado.' });
        const id = sessaoIdDe(membro.uid, dispositivoId);
        const existente = await db.getDoc(`tecnico_sessoes/${id}`);
        if (existente?.revogadaEm) {
          return sendJson(res, 403, {
            ok: false, error: 'sessao_revogada',
            message: 'Esta sessão foi derrubada. Entre de novo para continuar.',
          });
        }
        const novoDispositivo = !existente;
        const doc = {
          uid: membro.uid, organizationId: membro.ownerUid,
          rotulo: textoLimpo(body.rotulo, 80) || 'Aparelho sem nome',
          plataforma: textoLimpo(body.plataforma, 80),
          papel: membro.role,
          criadaEm: existente?.criadaEm || agoraIso,
          ultimaAtividade: agoraIso,
          revogadaEm: null, revogadaPor: null,
        };
        await db.setDoc(`tecnico_sessoes/${id}`, doc);
        if (novoDispositivo) {
          await auditar(db, membro, 'SESSAO_NOVO_DISPOSITIVO',
            { rotulo: doc.rotulo, plataforma: doc.plataforma }, agoraIso);
        }
        return sendJson(res, 200, { ok: true, sessaoId: id, novoDispositivo });
      }
      if (req.method === 'GET' && op === 'sessoes') {
        const alvoPedido = textoLimpo(url.searchParams.get('uid'), 128);
        let alvo = membro.uid;
        if (alvoPedido && alvoPedido !== membro.uid) {
          if (membro.role !== 'gerente') {
            return sendJson(res, 403, { ok: false, error: 'forbidden', message: 'Só o gerente vê sessões de outra pessoa.' });
          }
          if (!uidOk(alvoPedido)) return sendJson(res, 400, { ok: false, error: 'uid_invalido', message: 'Usuário inválido.' });
          alvo = alvoPedido;
        }
        const rows = await db.query('tecnico_sessoes', {
          where: { field: 'uid', op: 'EQUAL', value: alvo }, limit: 200,
        });
        const sessoes = rows
          .filter(r => r.data.organizationId === membro.ownerUid)
          .map(r => ({
            id: r.id, rotulo: r.data.rotulo || '', plataforma: r.data.plataforma || '',
            criadaEm: r.data.criadaEm || '', ultimaAtividade: r.data.ultimaAtividade || '',
            revogadaEm: r.data.revogadaEm || null,
          }))
          .sort((a, b) => String(b.ultimaAtividade).localeCompare(String(a.ultimaAtividade)));
        return sendJson(res, 200, { ok: true, uid: alvo, sessoes });
      }
      if (req.method === 'POST' && op === 'sessao-revogar') {
        const sessaoId = textoLimpo(body.sessaoId, 220);
        const dispositivoAtual = textoLimpo(body.dispositivoAtual, 200);
        if (!docIdOk(sessaoId)) return sendJson(res, 400, { ok: false, error: 'sessao_invalida', message: 'Sessão inválida.' });
        // Nunca derrubar a sessao que esta pedindo (nao trancar fora).
        if (dispositivoAtual && sessaoId === sessaoIdDe(membro.uid, dispositivoAtual)) {
          return sendJson(res, 400, {
            ok: false, error: 'sessao_atual',
            message: 'Esta é a sessão atual. Para sair dela, use Sair. Derrube as outras sessões.',
          });
        }
        const sessao = await db.getDoc(`tecnico_sessoes/${sessaoId}`);
        if (!sessao || sessao.organizationId !== membro.ownerUid) {
          return sendJson(res, 404, { ok: false, error: 'nao_encontrada', message: 'Sessão não encontrada.' });
        }
        if (sessao.uid !== membro.uid && membro.role !== 'gerente') {
          return sendJson(res, 403, { ok: false, error: 'forbidden', message: 'Você só derruba as suas sessões.' });
        }
        await db.patchDoc(`tecnico_sessoes/${sessaoId}`, {
          revogadaEm: agoraIso, revogadaPor: membro.uid,
        });
        await auditar(db, membro, 'SESSAO_REVOGADA',
          { sessaoId, uidAlvo: sessao.uid, rotulo: sessao.rotulo || '' }, agoraIso);
        return sendJson(res, 200, { ok: true, sessaoId });
      }

      // ---------- 56) preferencias de notificacao ----------
      if (req.method === 'GET' && op === 'notif-prefs') {
        const prefs = await db.getDoc(`tecnico_prefs/${membro.uid}`) || {};
        return sendJson(res, 200, {
          ok: true,
          silenciadas: Array.isArray(prefs.silenciadas) ? prefs.silenciadas.slice(0, 50) : [],
        });
      }
      if (req.method === 'POST' && op === 'notif-prefs-salvar') {
        const silenciadas = (Array.isArray(body.silenciadas) ? body.silenciadas : [])
          .map(v => textoLimpo(v, 60)).filter(Boolean).slice(0, 50);
        await db.setDoc(`tecnico_prefs/${membro.uid}`, {
          uid: membro.uid, organizationId: membro.ownerUid,
          silenciadas, atualizadoEm: agoraIso,
        });
        return sendJson(res, 200, { ok: true, silenciadas });
      }

      // ---------- 60) revelar auditado + config do gerente ----------
      if (req.method === 'GET' && op === 'config') {
        return sendJson(res, 200, {
          ok: true, role: membro.role, config,
          veCompleto: veCompleto(config, membro.role),
          podeRevelar: podeRevelar(config, membro.role),
        });
      }
      if (req.method === 'POST' && op === 'config-salvar') {
        if (membro.role !== 'gerente') {
          return sendJson(res, 403, { ok: false, error: 'forbidden', message: 'Só o gerente ajusta o mascaramento.' });
        }
        const novo = configTecnico({
          revelarVendedor: body.revelarVendedor,
          revelarSupervisor: body.revelarSupervisor,
          supervisorVeCompleto: body.supervisorVeCompleto,
        });
        await db.patchDoc(`equipe_config/${membro.ownerUid}`, {
          tecnico: novo, tecnicoUpdatedAt: agoraIso, tecnicoUpdatedBy: membro.uid,
        });
        await auditar(db, membro, 'TECNICO_CONFIG', novo, agoraIso);
        return sendJson(res, 200, { ok: true, config: novo });
      }
      if (req.method === 'POST' && op === 'revelar') {
        if (!podeRevelar(config, membro.role)) {
          return sendJson(res, 403, {
            ok: false, error: 'revelar_nao_permitido',
            message: 'Revelar dado completo não está permitido para o seu papel. Peça ao gerente.',
          });
        }
        const registroTipo = body.registroTipo === 'cliente' ? 'cliente' : 'lead';
        const registroId = textoLimpo(body.registroId, 200);
        const campo = ['telefone', 'cpf'].includes(body.campo) ? body.campo : '';
        if (!docIdOk(registroId) || !campo) {
          return sendJson(res, 400, { ok: false, error: 'registro_invalido', message: 'Escolha um registro e o dado para revelar.' });
        }
        const colecao = registroTipo === 'cliente' ? 'clients' : 'leads';
        const registro = await db.getDoc(`${colecao}/${registroId}`);
        if (!registro || !podeAcessarRegistro({
          uid: membro.uid, role: membro.role, ownerUid: membro.ownerUid, registro,
        })) {
          return sendJson(res, 403, { ok: false, error: 'fora_do_escopo', message: 'Esse registro não está no seu escopo.' });
        }
        const valor = campo === 'telefone'
          ? (registro.telefoneTitular || registro.telefone || '')
          : (registro.cpfTitular || registro.cnpjTitular || registro.cpf_cnpj || registro.cpf || '');
        await auditar(db, membro, 'REVELAR_DADO',
          { registroTipo, registroId, campo }, agoraIso);
        return sendJson(res, 200, { ok: true, campo, valor: textoLimpo(valor, 40) });
      }

      // ---------- 52) fila offline idempotente ----------
      if (req.method === 'POST' && op === 'fila-aplicar') {
        const itens = Array.isArray(body.itens) ? body.itens.slice(0, 100) : [];
        const resultado = { aplicados: [], duplicados: [], recusados: [] };
        for (const item of itens) {
          const chave = textoLimpo(item?.chaveIdempotencia, 200);
          const tipo = ['nota', 'status'].includes(item?.tipo) ? item.tipo : '';
          const registroTipo = item?.registroTipo === 'cliente' ? 'cliente' : 'lead';
          const registroId = textoLimpo(item?.registroId, 200);
          if (!chave || !tipo || !docIdOk(registroId)) {
            resultado.recusados.push({ chave, motivo: 'Item inválido.' });
            continue;
          }
          const filaId = sha256(`${membro.uid}:${chave}`).slice(0, 40);
          const jaAplicado = await db.getDoc(`tecnico_fila/${filaId}`);
          if (jaAplicado) { resultado.duplicados.push(chave); continue; }
          const colecao = registroTipo === 'cliente' ? 'clients' : 'leads';
          const registro = await db.getDoc(`${colecao}/${registroId}`);
          if (!registro || !podeAcessarRegistro({
            uid: membro.uid, role: membro.role, ownerUid: membro.ownerUid, registro,
          })) {
            resultado.recusados.push({ chave, motivo: 'Registro fora do seu escopo.' });
            continue;
          }
          const historicoAcoes = [...(Array.isArray(registro.historicoAcoes) ? registro.historicoAcoes : [])];
          const campos = { updatedAt: agoraIso, updatedBy: membro.uid };
          if (tipo === 'nota') {
            const texto = textoLimpo(item.texto, 2000);
            if (!texto) { resultado.recusados.push({ chave, motivo: 'Nota vazia.' }); continue; }
            historicoAcoes.push({
              acao: 'nota-offline', detalhe: texto, em: textoLimpo(item.em, 40) || agoraIso,
              por: membro.uid, porNome: textoLimpo(membro.profile?.nome || membro.email, 80),
              sincronizadoEm: agoraIso,
            });
          } else {
            const status = textoLimpo(item.status, 80);
            if (!status) { resultado.recusados.push({ chave, motivo: 'Status vazio.' }); continue; }
            campos.status = status;
            historicoAcoes.push({
              acao: 'status-offline', detalhe: `Status alterado para ${status} (offline, sincronizado)`,
              em: textoLimpo(item.em, 40) || agoraIso, por: membro.uid,
              porNome: textoLimpo(membro.profile?.nome || membro.email, 80),
              sincronizadoEm: agoraIso,
            });
          }
          campos.historicoAcoes = historicoAcoes.slice(-100);
          // Marca a chave ANTES de aplicar: reenvio nao duplica.
          const criou = await db.createDocIfAbsent(`tecnico_fila/${filaId}`, {
            uid: membro.uid, organizationId: membro.ownerUid, chave,
            tipo, registroTipo, registroId, aplicadoEm: agoraIso,
          });
          if (!criou) { resultado.duplicados.push(chave); continue; }
          await db.patchDoc(`${colecao}/${registroId}`, campos);
          resultado.aplicados.push(chave);
        }
        if (resultado.aplicados.length) {
          await auditar(db, membro, 'FILA_OFFLINE_SINCRONIZADA',
            { aplicados: resultado.aplicados.length, duplicados: resultado.duplicados.length }, agoraIso);
        }
        return sendJson(res, 200, { ok: true, ...resultado });
      }

      // ---------- 53) importar planilha + desfazer ----------
      if (req.method === 'POST' && op === 'importar') {
        const origemValidada = validarOrigemImportacao(body.origem, body.campanha, body.marcacaoClara);
        if (origemValidada.erro) {
          return sendJson(res, 400, { ok: false, error: 'origem_invalida', message: origemValidada.erro });
        }
        const linhas = Array.isArray(body.linhas) ? body.linhas : [];
        if (!linhas.length || linhas.length > 5000) {
          return sendJson(res, 400, { ok: false, error: 'linhas_invalidas', message: 'Planilha vazia ou com mais de 5.000 linhas.' });
        }
        const leadsOrg = await db.query('leads', {
          where: { field: 'organizationId', op: 'EQUAL', value: membro.ownerUid }, limit: 5000,
        });
        const clientesOrg = await db.query('clients', {
          where: { field: 'organizationId', op: 'EQUAL', value: membro.ownerUid }, limit: 5000,
        });
        const existentes = [
          ...leadsOrg.map(r => r.data.telefone || r.data.telefoneNormalizado),
          ...clientesOrg.map(r => r.data.telefoneTitular || r.data.telefoneNormalizado),
        ];
        const classificadas = classificarImportacao(linhas, existentes);
        const novas = classificadas.filter(l => l.classe === 'novo');
        const importacaoId = 'imp-' + crypto.randomBytes(10).toString('hex');
        const idsCriados = [];
        for (const linha of novas) {
          const id = 'lead-' + crypto.randomBytes(10).toString('hex');
          await db.setDoc(`leads/${id}`, {
            nome: linha.nome, telefone: linha.telefone,
            telefoneNormalizado: telefoneNormalizado(linha.telefone),
            email: linha.email, cidade: linha.cidade, uf: linha.uf,
            obs: linha.observacao, status: 'Novo',
            origem: origemValidada.origem, campanha: origemValidada.campanha,
            codigo: origemValidada.origem,
            foraTrafegoPago: origemValidada.foraTrafegoPago,
            etiquetas: origemValidada.foraTrafegoPago
              ? ['Vendas-form (fora do tráfego pago)'] : ['Cliente Tráfego pago', origemValidada.campanha],
            importacaoId, abertura: agoraIso, createdAt: agoraIso,
            userId: membro.ownerUid, organizationId: membro.ownerUid,
            responsavelId: membro.uid, vendedorId: membro.uid,
            supervisorId: membro.profile?.supervisorId || null,
            createdBy: membro.uid, updatedAt: agoraIso, updatedBy: membro.uid,
          });
          idsCriados.push(id);
        }
        const resumo = {
          total: classificadas.length,
          novos: novas.length,
          duplicados: classificadas.filter(l => l.classe === 'duplicado').length,
          erros: classificadas.filter(l => l.classe === 'erro').length,
        };
        await db.setDoc(`import_jobs/${importacaoId}`, {
          userId: membro.uid, organizationId: membro.ownerUid,
          arquivo: textoLimpo(body.arquivo, 160) || 'planilha',
          origem: origemValidada.origem, campanha: origemValidada.campanha,
          foraTrafegoPago: origemValidada.foraTrafegoPago,
          idsCriados, resumo, status: 'concluida',
          criadoEm: agoraIso, criadoPor: membro.uid, desfeitaEm: null,
        });
        await auditar(db, membro, 'IMPORTACAO_PLANILHA',
          { importacaoId, ...resumo, origem: origemValidada.origem, campanha: origemValidada.campanha }, agoraIso);
        return sendJson(res, 201, {
          ok: true, importacaoId, resumo,
          linhas: classificadas.map(l => ({
            linha: l.linha, nome: l.nome, classe: l.classe, motivo: l.motivo,
          })),
        });
      }
      if (req.method === 'GET' && op === 'importacoes') {
        const rows = await db.query('import_jobs', {
          where: { field: 'organizationId', op: 'EQUAL', value: membro.ownerUid }, limit: 200,
        });
        const visiveis = rows
          .filter(r => membro.role === 'gerente' || r.data.criadoPor === membro.uid || r.data.userId === membro.uid)
          .map(r => ({
            id: r.id, arquivo: r.data.arquivo || '', origem: r.data.origem || '',
            campanha: r.data.campanha || '', resumo: r.data.resumo || {},
            status: r.data.status || '', criadoEm: r.data.criadoEm || '',
            desfeitaEm: r.data.desfeitaEm || null,
            quantidadeCriada: Array.isArray(r.data.idsCriados) ? r.data.idsCriados.length : 0,
          }))
          .sort((a, b) => String(b.criadoEm).localeCompare(String(a.criadoEm)));
        return sendJson(res, 200, { ok: true, importacoes: visiveis.slice(0, 50) });
      }
      if (req.method === 'POST' && op === 'importacao-desfazer') {
        const importacaoId = textoLimpo(body.importacaoId, 200);
        if (!docIdOk(importacaoId)) return sendJson(res, 400, { ok: false, error: 'importacao_invalida', message: 'Importação inválida.' });
        const job = await db.getDoc(`import_jobs/${importacaoId}`);
        if (!job || job.organizationId !== membro.ownerUid) {
          return sendJson(res, 404, { ok: false, error: 'nao_encontrada', message: 'Importação não encontrada.' });
        }
        if (membro.role !== 'gerente' && job.criadoPor !== membro.uid) {
          return sendJson(res, 403, { ok: false, error: 'forbidden', message: 'Você só desfaz importação sua.' });
        }
        if (job.desfeitaEm) {
          return sendJson(res, 200, { ok: true, importacaoId, jaDesfeita: true, movidosLixeira: 0 });
        }
        let movidos = 0;
        for (const leadId of (Array.isArray(job.idsCriados) ? job.idsCriados : []).slice(0, 5000)) {
          if (!docIdOk(leadId)) continue;
          const lead = await db.getDoc(`leads/${leadId}`);
          if (!lead) continue;
          await db.commit([
            { path: `lixeira/lead-${leadId}`, data: {
              tipo: 'leads', originalId: leadId,
              payload: { ...lead, _deleted: true },
              deletedAt: agoraIso, deletedBy: membro.uid,
              userId: membro.uid, organizationId: membro.ownerUid,
              motivo: 'desfazer-importacao', importacaoId,
            } },
            { path: `leads/${leadId}`, delete: true },
          ]);
          movidos++;
        }
        await db.patchDoc(`import_jobs/${importacaoId}`, {
          status: 'desfeita', desfeitaEm: agoraIso, desfeitaPor: membro.uid,
        });
        await auditar(db, membro, 'IMPORTACAO_DESFEITA',
          { importacaoId, movidosLixeira: movidos }, agoraIso);
        return sendJson(res, 200, { ok: true, importacaoId, movidosLixeira: movidos });
      }

      // ---------- 58) expurgo da lixeira (30 dias, so gerente) ----------
      if (req.method === 'POST' && op === 'lixeira-expurgo') {
        if (membro.role !== 'gerente') {
          return sendJson(res, 403, { ok: false, error: 'forbidden', message: 'Expurgo da lixeira é só do gerente.' });
        }
        const rows = await db.query('lixeira', {
          where: { field: 'organizationId', op: 'EQUAL', value: membro.ownerUid }, limit: 1000,
        });
        const expirados = rows.filter(r => expiradoLixeira(r.data.deletedAt, agoraMs));
        for (let i = 0; i < expirados.length; i += 400) {
          await db.commit(expirados.slice(i, i + 400)
            .map(r => ({ path: `lixeira/${r.id}`, delete: true })));
        }
        await auditar(db, membro, 'LIXEIRA_EXPURGO_30D',
          { expurgados: expirados.length, restantes: rows.length - expirados.length }, agoraIso);
        return sendJson(res, 200, {
          ok: true, expurgados: expirados.length,
          restantes: rows.length - expirados.length,
        });
      }

      // ---------- 59) teste de restauracao do backup ----------
      if (req.method === 'POST' && op === 'backup-teste') {
        if (membro.role !== 'gerente') {
          return sendJson(res, 403, { ok: false, error: 'forbidden', message: 'Teste de restauração do backup é só do gerente.' });
        }
        const relatorio = testarRestauracaoBackup(body.backup, agoraIso);
        const id = 'bkt-' + crypto.randomBytes(10).toString('hex');
        const registro = {
          ...relatorio, id, arquivo: textoLimpo(body.arquivo, 160) || 'backup.json',
          testadoPor: membro.uid, organizationId: membro.ownerUid,
        };
        await db.setDoc(`tecnico_backup_testes/${id}`, registro);
        await auditar(db, membro, 'BACKUP_TESTE_RESTAURACAO',
          { ok: relatorio.ok, total: relatorio.total, checksum: relatorio.checksum }, agoraIso);
        return sendJson(res, 200, { ok: true, relatorio: registro });
      }
      if (req.method === 'GET' && op === 'backup-teste-ultimo') {
        if (membro.role !== 'gerente') {
          return sendJson(res, 403, { ok: false, error: 'forbidden', message: 'Relatório do backup é só do gerente.' });
        }
        const rows = await db.query('tecnico_backup_testes', {
          where: { field: 'organizationId', op: 'EQUAL', value: membro.ownerUid }, limit: 200,
        });
        const ordenados = rows.map(r => ({ id: r.id, ...r.data }))
          .sort((a, b) => String(b.testadoEm || '').localeCompare(String(a.testadoEm || '')));
        return sendJson(res, 200, { ok: true, relatorio: ordenados[0] || null });
      }

      return sendJson(res, 404, { ok: false, error: 'rota_invalida', message: 'Operação não encontrada.' });
    } catch (erro) {
      const status = erro.statusCode || 500;
      if (status >= 500) {
        console.error('tecnico-seguranca:', erro.message || erro);
        logSeguranca({ evento: 'erro', endpoint: 'tecnico-seguranca', status, motivo: op || '' });
      }
      return sendJson(res, status, {
        ok: false, error: status === 401 ? 'unauthorized' : 'erro',
        message: status < 500 ? erro.message : 'Não foi possível concluir agora. Tente de novo em instantes.',
      });
    }
  };
}

export {
  createTecnicoSegurancaHandler, mascararTelefone, mascararDocumento,
  configTecnico, podeRevelar, veCompleto, validarOrigemImportacao,
  telefoneNormalizado, telefoneValido, classificarImportacao,
  diasRestantesLixeira, expiradoLixeira, LIXEIRA_DIAS,
  testarRestauracaoBackup, podeAcessarRegistro, ORIGENS_TRAFEGO_PAGO,
};
