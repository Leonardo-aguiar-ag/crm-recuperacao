// Push mobile (item 8) — servidor DESATIVADO por padrão.
// Só funciona com PUSH_ENABLED=true + VAPID_PUBLIC_KEY/VAPID_PRIVATE_KEY/
// VAPID_SUBJECT no ambiente (Vercel) e a biblioteca `web-push` instalada.
// Sem isso, toda chamada responde "não ativado" e nenhum push é enviado.
// Ver docs/push-mobile.md (passos manuais, sem segredo no chat/repo).
import crypto from 'node:crypto';

export function pushAtivado(env = process.env) {
  return env.PUSH_ENABLED === 'true'
    && !!env.VAPID_PUBLIC_KEY && !!env.VAPID_PRIVATE_KEY && !!env.VAPID_SUBJECT;
}

export function validarInscricao(subscription) {
  if (!subscription || typeof subscription !== 'object') return null;
  const endpoint = String(subscription.endpoint || '');
  let url;
  try { url = new URL(endpoint); } catch { return null; }
  if (url.protocol !== 'https:') return null;
  const keys = subscription.keys || {};
  if (!keys.p256dh || !keys.auth) return null;
  return {
    endpoint,
    expirationTime: subscription.expirationTime || null,
    keys: { p256dh: String(keys.p256dh), auth: String(keys.auth) },
  };
}

export function idInscricao(endpoint) {
  return crypto.createHash('sha256').update(String(endpoint)).digest('hex').slice(0, 40);
}

// Payload mínimo e sem dado sensível: nome do lead só se quem chama passar
// (o chamador decide; padrão é genérico, sem telefone/CPF/valor).
export function montarPayloadPush(evento = {}) {
  const tipo = evento.tipo === 'followup-vencendo' ? 'followup-vencendo' : 'lead-novo';
  const nome = String(evento.nome || '').trim().slice(0, 60);
  if (tipo === 'followup-vencendo') {
    return {
      title: 'Follow-up vencendo',
      body: nome ? `Retorno de ${nome} vencendo. Abra o CRM para agir.` : 'Você tem retorno vencendo. Abra o CRM para agir.',
      url: '/leads',
      tag: 'crm-followup-' + String(evento.leadId || 'geral'),
    };
  }
  return {
    title: 'Lead novo no CRM',
    body: nome ? `${nome} entrou agora. Abra o CRM para atender.` : 'Um lead novo entrou. Abra o CRM para atender.',
    url: '/leads',
    tag: 'crm-lead-' + String(evento.leadId || 'geral'),
  };
}

// Envio com transporte injetável (teste usa fake; produção usa web-push).
export async function enviarPush({ inscricoes = [], evento = {}, env = process.env, transporte } = {}) {
  if (!pushAtivado(env)) {
    return { ok: false, estado: 'nao-ativado', enviados: 0, falhas: 0 };
  }
  let enviar = transporte;
  if (!enviar) {
    let webpush;
    try {
      webpush = (await import('web-push')).default;
    } catch {
      return { ok: false, estado: 'biblioteca-ausente', enviados: 0, falhas: 0 };
    }
    webpush.setVapidDetails(env.VAPID_SUBJECT, env.VAPID_PUBLIC_KEY, env.VAPID_PRIVATE_KEY);
    enviar = (inscricao, payload) => webpush.sendNotification(inscricao, payload);
  }
  const payload = JSON.stringify(montarPayloadPush(evento));
  let enviados = 0, falhas = 0;
  const expiradas = [];
  for (const inscricao of inscricoes) {
    const valida = validarInscricao(inscricao);
    if (!valida) { falhas++; continue; }
    try {
      await enviar(valida, payload);
      enviados++;
    } catch (erro) {
      falhas++;
      if (erro && (erro.statusCode === 404 || erro.statusCode === 410)) {
        expiradas.push(idInscricao(valida.endpoint));
      }
    }
  }
  return { ok: true, estado: 'enviado', enviados, falhas, expiradas };
}

// Disparo de lead novo para as inscricoes do responsavel. Nao bloqueia o
// cadastro: qualquer falha vira estado no retorno, nunca excecao.
export async function dispararPushLeadNovo(db, { uid, nome = '', leadId = '', env = process.env, transporte } = {}) {
  if (!pushAtivado(env)) return { ok: false, estado: 'nao-ativado', enviados: 0, falhas: 0 };
  if (!db || !uid) return { ok: false, estado: 'sem-destinatario', enviados: 0, falhas: 0 };
  try {
    const rows = await db.query('push_inscricoes', {
      where: { field: 'uid', op: 'EQUAL', value: uid }, limit: 20,
    });
    const inscricoes = rows.filter(r => r.data && !r.data.removidoEm)
      .map(r => ({ endpoint: r.data.endpoint, keys: r.data.keys, expirationTime: r.data.expirationTime || null }));
    if (!inscricoes.length) return { ok: true, estado: 'sem-inscricao', enviados: 0, falhas: 0 };
    const resultado = await enviarPush({ inscricoes, evento: { tipo: 'lead-novo', nome, leadId }, env, transporte });
    for (const id of resultado.expiradas || []) {
      try { await db.patchDoc(`push_inscricoes/${id}`, { removidoEm: new Date().toISOString() }); } catch { /* limpeza best-effort */ }
    }
    return resultado;
  } catch {
    return { ok: false, estado: 'falha-disparo', enviados: 0, falhas: 1 };
  }
}
