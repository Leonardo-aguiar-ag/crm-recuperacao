// Armazenamento das propostas fora do Firestore: Vercel Blob privado,
// acessado só pelo servidor. Snapshot e metadados base em arquivos
// separados; acesso/leitura/aceite como EVENTOS append-only (arquivo
// novo por evento, nunca sobrescreve): o get do Blob usa cache CDN por
// padrão (useCache:true) e read-modify-write no mesmo pathname fazia
// acesso/aceite sumirem (cache velho + corrida entre beacon e aceite).
// Toda leitura usa useCache:false; lista agrega base + eventos.
import crypto from 'node:crypto';

const PREFIXO_SNAPSHOT = 'propostas/';
const PREFIXO_META = 'propostas-meta/';
const PREFIXO_EVENTOS = 'propostas-eventos/';

function caminhoSnapshot(token) { return `${PREFIXO_SNAPSHOT}${token}.json`; }
function caminhoMeta(token) { return `${PREFIXO_META}${token}.json`; }
function caminhoEvento(token) {
  return `${PREFIXO_EVENTOS}${token}/${Date.now().toString(36)}-${crypto.randomUUID()}.json`;
}
function tokenDoCaminho(pathname) {
  const nome = String(pathname || '').split('/').pop() || '';
  return nome.endsWith('.json') ? nome.slice(0, -5) : '';
}
function tokenDoEvento(pathname) {
  const partes = String(pathname || '').split('/');
  return partes.length >= 3 ? partes[1] : '';
}

async function lerTexto(result) {
  if (!result || result.statusCode === 404 || !result.stream) return null;
  return new Response(result.stream).text();
}

// Agrega eventos (acesso/leitura/aceite) sobre os metadados base.
// Base legada pode ja ter contagens; eventos novos somam por cima.
function agregar(meta, eventos) {
  if (!meta) return null;
  const out = { ...meta };
  const acessos = eventos.filter(e => e.tipo === 'acesso');
  out.aberturas = (meta.aberturas || 0) + acessos.length;
  const datasAcesso = acessos.map(e => e.em).filter(Boolean).sort();
  if (datasAcesso.length) {
    out.primeiroAcessoEm = [meta.primeiroAcessoEm, datasAcesso[0]].filter(Boolean).sort()[0];
    out.ultimoAcessoEm = [meta.ultimoAcessoEm, datasAcesso[datasAcesso.length - 1]].filter(Boolean).sort().pop();
  }
  const sessoes = { ...(meta.sessoesLeitura || {}) };
  let paginaMaxima = meta.paginaMaxima || 0;
  let ultimaLeituraEm = meta.ultimaLeituraEm || null;
  for (const e of eventos.filter(x => x.tipo === 'leitura')) {
    const id = String(e.sessao || 'sessao');
    const ant = sessoes[id] || { segundos: 0, pagina: 0 };
    sessoes[id] = {
      segundos: Math.max(ant.segundos || 0, e.segundos || 0),
      pagina: Math.max(ant.pagina || 0, e.pagina || 0),
      atualizadoEm: e.em || ant.atualizadoEm || null,
    };
    paginaMaxima = Math.max(paginaMaxima, e.pagina || 0);
    if (e.em && (!ultimaLeituraEm || e.em > ultimaLeituraEm)) ultimaLeituraEm = e.em;
  }
  out.sessoesLeitura = sessoes;
  out.tempoLeituraSegundos = Object.values(sessoes).reduce((a, v) => a + (v.segundos || 0), 0);
  out.paginaMaxima = paginaMaxima;
  out.ultimaLeituraEm = ultimaLeituraEm;
  const aceites = eventos.filter(e => e.tipo === 'aceite' && e.aceite)
    .sort((a, b) => String(a.em || '').localeCompare(String(b.em || '')));
  if (aceites.length) {
    const ultimo = aceites[aceites.length - 1];
    out.aceite = { nome: ultimo.aceite.nome, cpf: ultimo.aceite.cpf, aceitoEm: ultimo.em };
    if (!meta.statusAtualizadoEm || String(ultimo.em || '') >= String(meta.statusAtualizadoEm)) {
      out.statusComercial = 'aceitou';
    }
  }
  return out;
}

// blob: { put, get, list, del } injetável para teste; produção @vercel/blob.
function createPropostasStore(blob) {
  async function gravar(pathname, dados) {
    await blob.put(pathname, JSON.stringify(dados), {
      access: 'private', contentType: 'application/json',
      addRandomSuffix: false, allowOverwrite: true, cacheControlMaxAge: 0,
    });
  }
  async function ler(pathname) {
    // useCache:false — sem isso o Blob devolve a versao em cache CDN
    // do pathname sobrescrito (acesso/aceite nao apareciam na lista).
    let resultado;
    try { resultado = await blob.get(pathname, { access: 'private', useCache: false }); }
    catch (e) {
      // SDK lanca (nao devolve 404) p/ blob inexistente/privado sem acesso:
      // tratar como ausente em vez de derrubar lista/proposta com 500.
      if (/not.?found|404|does not exist/i.test(String(e && (e.message || e)))) return null;
      throw e;
    }
    const texto = await lerTexto(resultado);
    if (!texto) return null;
    try { return JSON.parse(texto); } catch { return null; }
  }
  async function listarBlobs(prefix) {
    const todos = [];
    let cursor;
    for (let pagina = 0; pagina < 20; pagina++) {
      const listed = await blob.list({ prefix, limit: 1000, cursor });
      const blobs = listed.blobs || listed || [];
      todos.push(...blobs);
      cursor = listed.cursor;
      if (!listed.hasMore || !cursor) break;
    }
    return todos;
  }
  async function eventosDoToken(token) {
    const blobs = await listarBlobs(`${PREFIXO_EVENTOS}${token}/`);
    const eventos = await Promise.all(blobs.map(b => ler(b.pathname)));
    return eventos.filter(Boolean);
  }
  async function metaAgregada(token) {
    const meta = await ler(caminhoMeta(token));
    if (!meta) return null;
    return agregar(meta, await eventosDoToken(token));
  }
  return {
    async criar(token, { html, resumo, criadoEm, userId }) {
      await gravar(caminhoSnapshot(token), { html, resumo, criadoEm });
      await gravar(caminhoMeta(token), {
        ...resumo, userId, criadoEm,
        aberturas: 0, primeiroAcessoEm: null, ultimoAcessoEm: null,
        tempoLeituraSegundos: 0, paginaMaxima: 0, sessoesLeitura: {}, aceite: null,
      });
    },
    async obter(token) {
      return ler(caminhoSnapshot(token));
    },
    async obterMeta(token) {
      return metaAgregada(token);
    },
    async registrarAcesso(token, agoraIso) {
      const meta = await ler(caminhoMeta(token));
      if (!meta) return null;
      await gravar(caminhoEvento(token), { tipo: 'acesso', em: agoraIso });
      return metaAgregada(token);
    },
    async registrarLeitura(token, { sessao, segundos, pagina } = {}, agoraIso) {
      const meta = await ler(caminhoMeta(token));
      if (!meta) return null;
      await gravar(caminhoEvento(token), {
        tipo: 'leitura', em: agoraIso,
        sessao: String(sessao || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64) || 'sessao',
        segundos: Math.min(7200, Math.max(0, Math.trunc(Number(segundos) || 0))),
        pagina: Math.min(100, Math.max(0, Math.trunc(Number(pagina) || 0))),
      });
      return metaAgregada(token);
    },
    async registrarAceite(token, aceite, agoraIso) {
      const meta = await ler(caminhoMeta(token));
      if (!meta) return null;
      await gravar(caminhoEvento(token), {
        tipo: 'aceite', em: agoraIso,
        aceite: { nome: aceite.nome, cpf: aceite.cpf },
      });
      return metaAgregada(token);
    },
    async renovar(token, validadeDias, agoraIso) {
      const meta = await ler(caminhoMeta(token));
      if (!meta) return null;
      const dias = Math.min(90, Math.max(1, Math.trunc(Number(validadeDias) || 7)));
      const expiraEm = new Date(new Date(agoraIso).getTime() + dias * 86400000).toISOString();
      await gravar(caminhoMeta(token), { ...meta, validadeDias: dias, expiraEm, renovadoEm: agoraIso, atualizadoEm: agoraIso });
      return metaAgregada(token);
    },
    async atualizarMeta(token, patch) {
      const meta = await ler(caminhoMeta(token));
      if (!meta) return null;
      const agoraIso = new Date().toISOString();
      const extra = patch && patch.statusComercial ? { statusAtualizadoEm: agoraIso } : {};
      await gravar(caminhoMeta(token), { ...meta, ...patch, ...extra, atualizadoEm: agoraIso });
      return metaAgregada(token);
    },
    async apagar(token) {
      if (!blob.del) return false;
      const eventos = await listarBlobs(`${PREFIXO_EVENTOS}${token}/`);
      await blob.del([caminhoSnapshot(token), caminhoMeta(token), ...eventos.map(b => b.pathname)]);
      return true;
    },
    async listar(limite = 100) {
      const [metaBlobs, eventoBlobs] = await Promise.all([
        listarBlobs(PREFIXO_META), listarBlobs(PREFIXO_EVENTOS),
      ]);
      const eventosPorToken = new Map();
      await Promise.all(eventoBlobs.map(async b => {
        const token = tokenDoEvento(b.pathname);
        const evento = await ler(b.pathname);
        if (!token || !evento) return;
        if (!eventosPorToken.has(token)) eventosPorToken.set(token, []);
        eventosPorToken.get(token).push(evento);
      }));
      const metas = metaBlobs.filter(b => tokenDoCaminho(b.pathname))
        .sort((a, b) => String(b.uploadedAt || '').localeCompare(String(a.uploadedAt || '')))
        .slice(0, limite);
      const linhas = await Promise.all(metas.map(async b => {
        const id = tokenDoCaminho(b.pathname);
        const data = await ler(b.pathname);
        return data ? { id, data: agregar(data, eventosPorToken.get(id) || []) } : null;
      }));
      return linhas.filter(Boolean)
        .sort((a, b) => String(b.data.criadoEm || '').localeCompare(String(a.data.criadoEm || '')));
    },
  };
}

async function createDefaultPropostasStore() {
  const blob = await import('@vercel/blob');
  return createPropostasStore(blob);
}

export { createPropostasStore, createDefaultPropostasStore, caminhoSnapshot, caminhoMeta, agregar };
