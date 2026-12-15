// Armazenamento legado das propostas: Vercel Blob privado (estourou o
// limite em 15/12/2026; principal agora e o Firestore, ver abaixo).
// Snapshot e metadados base em arquivos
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
      const snapshot = await ler(caminhoSnapshot(token));
      if (!snapshot) return null;
      const meta = await metaAgregada(token);
      return { ...snapshot, resumo: meta || snapshot.resumo || {} };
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

// --- Firestore (principal desde 15/12/2026; Blob estourou o limite) ---
// 1 documento por proposta em propostas/{token}: resumo com contadores
// agregados + HTML gzip/base64. Regras: read/write false p/ cliente;
// so servidor (service account). Publico entra pela API com o token.
// Leituras economizadas: a lista NAO consulta a colecao inteira.
// Um indice persistente de resumos (1 documento por dono, em
// propostas_migracao/indice_{uid} — colecao ja fechada nas regras,
// so servidor) guarda os resumos da lista; listar = 1 leitura desse
// documento (ou 0, do cache de memoria de 5 min). A consulta cara
// (ate 100 documentos) roda uma unica vez para montar o indice
// (backfill) e depois cada criacao/acesso/aceite/edicao atualiza o
// indice na MESMA escrita atomica da proposta. Sem Blaze: leitura
// da lista cai de ~100 para 1, e com a cota estourada a lista serve
// cache de memoria + resumos conhecidos + cache local do aparelho.
// Abertura = 1 leitura (meta) + 1 escrita; aceite/leitura idem.
import zlib from 'node:zlib';
import { createFirestoreClient } from './firestore-rest.js';

const COLECAO = 'propostas';
const DOC_MIGRACAO = 'propostas_migracao/blob';
const cacheDocs = new Map(); // token -> doc (fallback se cota de leitura estourar)
const cacheMetas = new Map(); // token -> resumo (idem, sem HTML)
let cacheLista = { em: 0, owner: '', rows: null, parcial: false, cota: false, fonte: '' };
let cacheMigracao = { em: 0, valor: null };
const cacheBackfill = new Map(); // owner -> ultima tentativa de montar o indice
const CACHE_LISTA_MS = 5 * 60 * 1000; // auto-refresh servido do cache, sem queimar cota
const LIMITE_INDICE = 100;

function caminhoIndice(owner) {
  return `propostas_migracao/indice_${String(owner || '').replace(/[^A-Za-z0-9_-]/g, '')}`;
}
function erroCota(e) {
  return !!e && (e.status === 429 || /429|quota|resource_exhausted/i.test(String(e.message || e)));
}
// Resumo enxuto do indice: so o que a lista exibe. Fora HTML, sessoes
// de leitura, cotacao e CPF cheio (aceite guarda so o mascarado).
function resumoIndice(meta) {
  if (!meta) return null;
  const campos = ['clienteNome', 'clienteCidade', 'clienteTelefone', 'clienteEmpresa', 'clienteCnpj',
    'plano', 'planoComparado', 'mensalTotalComparado', 'mensalParcialComparado', 'modalidade',
    'regiao', 'acomodacao', 'vidas', 'mensalTotal', 'mensalParcial', 'primeiraTotal',
    'primeiraParcial', 'desconto75', 'criadoEm', 'validadeDias', 'expiraEm', 'renovadoEm',
    'corretora', 'fonte', 'statusComercial', 'statusAtualizadoEm', 'etiquetas', 'observacao',
    'atualizadoEm', 'aberturas', 'primeiroAcessoEm', 'ultimoAcessoEm', 'tempoLeituraSegundos',
    'paginaMaxima', 'ultimaLeituraEm', 'slug', 'userId'];
  const out = {};
  for (const campo of campos) if (meta[campo] !== undefined) out[campo] = meta[campo];
  if (meta.aceite) {
    const digitos = String(meta.aceite.cpf || '').replace(/\D/g, '');
    out.aceite = {
      nome: meta.aceite.nome || '',
      cpfMascarado: meta.aceite.cpfMascarado || (digitos.length === 11 ? `***.${digitos.slice(3, 6)}.${digitos.slice(6, 9)}-**` : ''),
      aceitoEm: meta.aceite.aceitoEm || null,
    };
  } else out.aceite = null;
  return out;
}
function ordenarRows(rows) {
  return rows.sort((a, b) => String(b.data.criadoEm || '').localeCompare(String(a.data.criadoEm || '')));
}
function apagadasDoIndice(indice) {
  return Object.keys((indice && indice.apagadas) || {});
}
function rowsDoIndice(indice) {
  const itens = (indice && indice.itens) || {};
  const apagadas = new Set(apagadasDoIndice(indice));
  return ordenarRows(Object.entries(itens)
    .filter(([id, data]) => data && typeof data === 'object' && !apagadas.has(id))
    .map(([id, data]) => ({ id, data })));
}

function comprimirHtml(html) {
  return zlib.gzipSync(Buffer.from(String(html || ''), 'utf8')).toString('base64');
}
function descomprimirHtml(b64) {
  if (!b64) return '';
  try { return zlib.gunzipSync(Buffer.from(String(b64), 'base64')).toString('utf8'); }
  catch { return ''; }
}
function metaDoDoc(doc) {
  if (!doc) return null;
  return { ...(doc.resumo || {}), userId: doc.userId || (doc.resumo || {}).userId || null, criadoEm: doc.criadoEm || (doc.resumo || {}).criadoEm || null };
}
function invalidarLista() {
  cacheLista = { em: 0, owner: '', rows: null, parcial: false, cota: false, fonte: '' };
}
// Atualiza o cache de memoria da lista no lugar (sem reler nada):
// mutacao nesta instancia ja reflete na proxima listagem.
function atualizarCacheLista(owner, token, meta) {
  if (!owner || !cacheLista.rows || cacheLista.owner !== owner) return;
  const rows = cacheLista.rows.filter(r => r.id !== token);
  if (meta) rows.push({ id: token, data: resumoIndice(meta) });
  cacheLista = { ...cacheLista, em: Date.now(), rows: ordenarRows(rows).slice(0, LIMITE_INDICE) };
}
function lembrarMeta(token, meta) {
  if (meta) cacheMetas.set(token, meta);
  return meta;
}

function createFirestorePropostasStore(db) {
  if (!db) throw new Error('firestore_indisponivel');
  const caminho = token => `${COLECAO}/${token}`;
  async function lerDoc(token, soMeta = false) {
    try {
      const doc = soMeta
        ? await db.getDoc(caminho(token), { fields: ['resumo', 'userId', 'criadoEm'] })
        : await db.getDoc(caminho(token));
      if (doc && !soMeta) cacheDocs.set(token, doc);
      if (doc) lembrarMeta(token, metaDoDoc(doc));
      return doc;
    } catch (e) {
      if (erroCota(e)) {
        const cache = cacheDocs.get(token);
        if (cache) return cache;
        const meta = cacheMetas.get(token);
        if (meta && soMeta) return { resumo: meta, userId: meta.userId || null, criadoEm: meta.criadoEm || null };
      }
      throw e;
    }
  }
  // Escrita do indice junto da proposta (mesmo commit atomico): o
  // item do indice nunca fica dessincronizado da proposta.
  function writeIndice(owner, token, meta, agoraIso) {
    if (!owner) return null;
    return {
      path: caminhoIndice(owner),
      data: {
        userId: owner, versao: 1, atualizadoEm: agoraIso || new Date().toISOString(),
        itens: { [token]: resumoIndice(meta) },
      },
      // Token pode comecar com digito/hifen: caminho entre crases.
      updateMask: ['userId', 'versao', 'atualizadoEm', `itens.\`${token}\``, `apagadas.\`${token}\``],
    };
  }
  function writeIndiceRemover(owner, token) {
    if (!owner) return null;
    const agoraIso = new Date().toISOString();
    return {
      path: caminhoIndice(owner),
      // Tombstone em apagadas: legada do Blob que nao apagou (limite)
      // nao ressuscita na lista/migracao depois.
      data: { userId: owner, versao: 1, atualizadoEm: agoraIso, apagadas: { [token]: agoraIso } },
      // Campo no updateMask e ausente no documento = apagado.
      updateMask: ['userId', 'versao', 'atualizadoEm', `itens.\`${token}\``, `apagadas.\`${token}\``],
    };
  }
  async function gravarDoc(token, doc) {
    const meta = metaDoDoc(doc);
    const owner = doc.userId || meta.userId || null;
    const indice = writeIndice(owner, token, meta, doc.atualizadoEm || doc.criadoEm);
    await db.commit([{ path: caminho(token), data: doc }, ...(indice ? [indice] : [])]);
    cacheDocs.set(token, doc);
    lembrarMeta(token, meta);
    atualizarCacheLista(owner, token, meta);
  }
  // metaAtualizada: resumo completo pos-mudanca, p/ gravar no indice.
  async function patchResumo(token, parcial, increments = null, metaAtualizada = null) {
    const paths = Object.keys(parcial).map(k => `resumo.${k}`);
    const write = { path: caminho(token), data: { resumo: parcial }, updateMask: paths };
    if (increments) write.increments = Object.fromEntries(
      Object.entries(increments).map(([k, v]) => [`resumo.${k}`, v]));
    const writes = [write];
    const owner = metaAtualizada && (metaAtualizada.userId || process.env.CRM_LEAD_OWNER_UID || null);
    const indice = metaAtualizada ? writeIndice(owner, token, metaAtualizada, parcial.atualizadoEm) : null;
    if (indice) writes.push(indice);
    await db.commit(writes);
    if (metaAtualizada) {
      lembrarMeta(token, metaAtualizada);
      const cache = cacheDocs.get(token);
      if (cache) cache.resumo = { ...(cache.resumo || {}), ...parcial };
      atualizarCacheLista(owner, token, metaAtualizada);
    } else invalidarLista();
  }
  const store = {
    async criar(token, { html, resumo, criadoEm, userId }) {
      await gravarDoc(token, {
        userId, criadoEm, atualizadoEm: criadoEm, origem: 'firestore',
        resumo: { ...resumo, userId, criadoEm, sessoesLeitura: resumo.sessoesLeitura || {} },
        htmlGzip: comprimirHtml(html),
      });
    },
    async obter(token) {
      const doc = await lerDoc(token);
      if (!doc) return null;
      return { html: descomprimirHtml(doc.htmlGzip), resumo: metaDoDoc(doc), criadoEm: doc.criadoEm || null, userId: doc.userId || null };
    },
    async obterMeta(token) {
      return metaDoDoc(await lerDoc(token, true));
    },
    async registrarAcesso(token, agoraIso) {
      const meta = await store.obterMeta(token);
      if (!meta) return null;
      const parcial = { ultimoAcessoEm: agoraIso, atualizadoEm: agoraIso };
      if (!meta.primeiroAcessoEm) parcial.primeiroAcessoEm = agoraIso;
      const atualizada = { ...meta, ...parcial, aberturas: (meta.aberturas || 0) + 1 };
      await patchResumo(token, parcial, { aberturas: 1 }, atualizada);
      return atualizada;
    },
    async registrarLeitura(token, { sessao, segundos, pagina } = {}, agoraIso) {
      const meta = await store.obterMeta(token);
      if (!meta) return null;
      const id = String(sessao || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64) || 'sessao';
      const sessoes = { ...(meta.sessoesLeitura || {}) };
      const ant = sessoes[id] || { segundos: 0, pagina: 0 };
      sessoes[id] = {
        segundos: Math.max(ant.segundos || 0, Math.min(7200, Math.max(0, Math.trunc(Number(segundos) || 0)))),
        pagina: Math.max(ant.pagina || 0, Math.min(100, Math.max(0, Math.trunc(Number(pagina) || 0)))),
        atualizadoEm: agoraIso,
      };
      const parcial = {
        sessoesLeitura: sessoes,
        tempoLeituraSegundos: Object.values(sessoes).reduce((a, v) => a + (v.segundos || 0), 0),
        paginaMaxima: Math.max(meta.paginaMaxima || 0, sessoes[id].pagina),
        ultimaLeituraEm: agoraIso, atualizadoEm: agoraIso,
      };
      const atualizada = { ...meta, ...parcial };
      await patchResumo(token, parcial, null, atualizada);
      return atualizada;
    },
    async registrarAceite(token, aceite, agoraIso) {
      const meta = await store.obterMeta(token);
      if (!meta) return null;
      const parcial = {
        aceite: { nome: aceite.nome, cpf: aceite.cpf, aceitoEm: agoraIso },
        statusComercial: 'aceitou', statusAtualizadoEm: agoraIso, atualizadoEm: agoraIso,
      };
      const atualizada = { ...meta, ...parcial };
      await patchResumo(token, parcial, null, atualizada);
      return atualizada;
    },
    async renovar(token, validadeDias, agoraIso, ownerUid = null) {
      const meta = await store.obterMeta(token);
      if (!meta || (ownerUid && meta.userId && meta.userId !== ownerUid)) return null;
      const dias = Math.min(90, Math.max(1, Math.trunc(Number(validadeDias) || 7)));
      const parcial = {
        validadeDias: dias,
        expiraEm: new Date(new Date(agoraIso).getTime() + dias * 86400000).toISOString(),
        renovadoEm: agoraIso, atualizadoEm: agoraIso,
      };
      const atualizada = { ...meta, ...parcial };
      await patchResumo(token, parcial, null, atualizada);
      return atualizada;
    },
    async atualizarMeta(token, patch, ownerUid = null) {
      const meta = await store.obterMeta(token);
      if (!meta || (ownerUid && meta.userId && meta.userId !== ownerUid)) return null;
      const agoraIso = new Date().toISOString();
      const parcial = { ...patch, atualizadoEm: agoraIso };
      if (patch && patch.statusComercial) parcial.statusAtualizadoEm = agoraIso;
      const atualizada = { ...meta, ...parcial };
      await patchResumo(token, parcial, null, atualizada);
      return atualizada;
    },
    async apagar(token, ownerUid = null) {
      // Apagar nao pode depender de leitura: com a cota diaria de
      // leituras estourada, obterMeta lancava 429 e o dono nao
      // conseguia apagar nada. Escrita tem cota separada, entao na
      // cota apaga direto (a API ja exige o dono do CRM e o token
      // veio da lista dele), removendo do indice com tombstone.
      let meta = null;
      try { meta = await store.obterMeta(token); }
      catch (e) {
        if (!erroCota(e) || !ownerUid) throw e;
        meta = { userId: ownerUid };
      }
      if (!meta || (ownerUid && meta.userId && meta.userId !== ownerUid)) return false;
      const owner = meta.userId || ownerUid || process.env.CRM_LEAD_OWNER_UID || null;
      const indice = writeIndiceRemover(owner, token);
      await db.commit([{ path: caminho(token), delete: true }, ...(indice ? [indice] : [])]);
      cacheDocs.delete(token);
      cacheMetas.delete(token);
      atualizarCacheLista(owner, token, null);
      return true;
    },
    async listar(limite = 100, ownerUid = null, opcoes = {}) {
      const owner = ownerUid || process.env.CRM_LEAD_OWNER_UID || '';
      const teto = Math.min(LIMITE_INDICE, limite);
      const saida = (rows, extra = {}) => {
        const out = ordenarRows([...rows]).slice(0, teto);
        out.parcial = !!extra.parcial;
        out.cota = !!extra.cota;
        out.fonte = extra.fonte || '';
        out.apagadas = extra.apagadas || [];
        return out;
      };
      const guardarCache = (rows, extra = {}) => {
        cacheLista = {
          em: Date.now(), owner, rows: ordenarRows([...rows]).slice(0, LIMITE_INDICE),
          parcial: !!extra.parcial, cota: !!extra.cota, fonte: extra.fonte || '',
          apagadas: extra.apagadas || [],
        };
        return saida(cacheLista.rows, extra);
      };
      // 0 leituras: cache de memoria da instancia (5 min).
      if (!opcoes.force && cacheLista.rows && cacheLista.owner === owner
        && Date.now() - cacheLista.em < CACHE_LISTA_MS) {
        return saida(cacheLista.rows, cacheLista);
      }
      const conhecidos = () => {
        const porId = new Map();
        for (const [id, doc] of cacheDocs.entries()) {
          if (!owner || doc.userId === owner) porId.set(id, { id, data: resumoIndice(metaDoDoc(doc)) });
        }
        for (const [id, meta] of cacheMetas.entries()) {
          if (!owner || meta.userId === owner) porId.set(id, { id, data: resumoIndice(meta) });
        }
        return [...porId.values()];
      };
      const fallbackCota = (rowsIndice = []) => {
        // Cota estourada nunca zera a lista: cache velho da instancia,
        // itens do indice ja lidos e resumos conhecidos, nessa ordem.
        if (cacheLista.rows && cacheLista.owner === owner && cacheLista.rows.length) {
          return saida(cacheLista.rows, { parcial: true, cota: true, fonte: 'memoria' });
        }
        const porId = new Map(rowsIndice.map(r => [r.id, r]));
        for (const r of conhecidos()) if (!porId.has(r.id)) porId.set(r.id, r);
        return guardarCache([...porId.values()], { parcial: true, cota: true, fonte: 'parcial-cota' });
      };
      // 1 leitura: indice persistente de resumos do dono.
      let indice = null;
      if (owner) {
        try { indice = await db.getDoc(caminhoIndice(owner)); }
        catch (e) {
          if (erroCota(e)) return fallbackCota();
          throw e;
        }
      }
      if (indice && indice.completa === true && indice.itens && typeof indice.itens === 'object') {
        return guardarCache(rowsDoIndice(indice), { fonte: 'indice', apagadas: apagadasDoIndice(indice) });
      }
      // Indice ausente/incompleto: backfill unico com a consulta cara
      // (ate 100 documentos), com freio p/ nao repetir a cada refresh.
      const ultimaTentativa = cacheBackfill.get(owner) || 0;
      if (!opcoes.force && Date.now() - ultimaTentativa < CACHE_LISTA_MS) {
        const rowsIndice = rowsDoIndice(indice);
        return rowsIndice.length
          ? guardarCache(rowsIndice, { parcial: true, fonte: 'indice-parcial', apagadas: apagadasDoIndice(indice) })
          : fallbackCota(rowsIndice);
      }
      cacheBackfill.set(owner, Date.now());
      let rows;
      try {
        const docs = await db.query(COLECAO, {
          where: owner ? { field: 'userId', op: 'EQUAL', value: owner } : null,
          limit: LIMITE_INDICE, select: ['resumo', 'userId', 'criadoEm'],
        });
        rows = docs.map(d => ({ id: d.id, data: metaDoDoc(d.data) })).filter(r => r.data);
      } catch (e) {
        if (erroCota(e)) return fallbackCota(rowsDoIndice(indice));
        throw e;
      }
      // Mescla itens que mutacoes recentes ja gravaram no indice
      // parcial (podem ser mais novos que a consulta).
      const apagadas = new Set(apagadasDoIndice(indice));
      const porId = new Map(rows.filter(r => !apagadas.has(r.id)).map(r => [r.id, { id: r.id, data: resumoIndice(r.data) }]));
      for (const r of rowsDoIndice(indice)) if (!porId.has(r.id)) porId.set(r.id, r);
      rows = ordenarRows([...porId.values()]).slice(0, LIMITE_INDICE);
      if (owner) {
        try {
          const agoraIso = new Date().toISOString();
          await db.setDoc(caminhoIndice(owner), {
            userId: owner, versao: 1, completa: true, total: rows.length,
            atualizadoEm: agoraIso, reconciliadoEm: agoraIso,
            itens: Object.fromEntries(rows.map(r => [r.id, r.data])),
            apagadas: (indice && indice.apagadas) || {},
          });
        } catch { /* indice e otimizacao; a lista ja veio da consulta */ }
      }
      return guardarCache(rows, { fonte: 'backfill', apagadas: [...apagadas] });
    },
    // Migracao de link legado do Blob preservando token/resumo/contadores.
    async importarLegado(token, snapshot, meta) {
      const resumo = { ...(meta || (snapshot && snapshot.resumo) || {}) };
      const criadoEm = resumo.criadoEm || (snapshot && snapshot.criadoEm) || null;
      const userId = resumo.userId || process.env.CRM_LEAD_OWNER_UID || null;
      await gravarDoc(token, {
        userId, criadoEm, atualizadoEm: new Date().toISOString(), origem: 'blob-migrada',
        resumo: { ...resumo, userId, criadoEm, sessoesLeitura: resumo.sessoesLeitura || {} },
        htmlGzip: comprimirHtml(snapshot && snapshot.html),
      });
      return metaDoDoc(cacheDocs.get(token));
    },
    async migracaoBlobConcluida() {
      // Sem reler o marcador a cada listagem (auto-refresh queimava cota).
      // Marcador antigo (sem completa:true) NAO vale: ele era gravado
      // mesmo com migracao parcial e escondia as propostas antigas.
      if (cacheMigracao.valor === true) return true;
      if (cacheMigracao.valor !== null && Date.now() - cacheMigracao.em < CACHE_LISTA_MS) return cacheMigracao.valor;
      try {
        const doc = await db.getDoc(DOC_MIGRACAO, { fields: ['completa', 'concluidaEm'] });
        const valor = !!(doc && doc.completa === true);
        cacheMigracao = { em: Date.now(), valor };
        return valor;
      } catch { return false; }
    },
    async marcarMigracaoBlob(total, completa = false) {
      // So marca concluida se TODAS as legadas migraram ou ja existiam;
      // parcial grava a tentativa e a proxima listagem tenta de novo.
      try {
        const agoraIso = new Date().toISOString();
        await db.setDoc(DOC_MIGRACAO, {
          versao: 2, completa: !!completa, total,
          concluidaEm: completa ? agoraIso : null, tentativaEm: agoraIso,
          userId: process.env.CRM_LEAD_OWNER_UID || null,
        });
        cacheMigracao = { em: Date.now(), valor: !!completa };
      } catch { /* marcador e otimizacao; nao bloqueia */ }
    },
  };
  return store;
}

// Hibrido: Firestore principal; Blob antigo so leitura p/ migrar links
// existentes (mesmo token). Blob no limite/erro nunca derruba o fluxo
// quando o Firestore responde; lista mescla e migra o que achar.
function createHybridPropostasStore(firestoreStore, blobStore) {
  let ultimaTentativaBlob = 0; // freio: nao listar o Blob a cada auto-refresh de 30s
  async function migrarToken(token) {
    if (!blobStore) return null;
    let snapshot = null, meta = null;
    try { snapshot = await blobStore.obter(token); } catch { return null; }
    try { meta = await blobStore.obterMeta(token); } catch { meta = null; }
    if (!snapshot && !meta) return null;
    await firestoreStore.importarLegado(token, snapshot, meta);
    return true;
  }
  async function garantir(token) {
    const meta = await firestoreStore.obterMeta(token);
    if (meta) return meta;
    return (await migrarToken(token)) ? firestoreStore.obterMeta(token) : null;
  }
  return {
    criar: (...a) => firestoreStore.criar(...a),
    async obter(token) {
      const doc = await firestoreStore.obter(token);
      if (doc && doc.html) return doc;
      if (await migrarToken(token)) return firestoreStore.obter(token);
      return doc;
    },
    obterMeta: token => garantir(token),
    async registrarAcesso(token, agoraIso) {
      if (!(await garantir(token))) return null;
      return firestoreStore.registrarAcesso(token, agoraIso);
    },
    async registrarLeitura(token, dados, agoraIso) {
      if (!(await garantir(token))) return null;
      return firestoreStore.registrarLeitura(token, dados, agoraIso);
    },
    async registrarAceite(token, aceite, agoraIso) {
      if (!(await garantir(token))) return null;
      return firestoreStore.registrarAceite(token, aceite, agoraIso);
    },
    async renovar(token, dias, agoraIso, ownerUid) {
      if (!(await garantir(token))) return null;
      return firestoreStore.renovar(token, dias, agoraIso, ownerUid);
    },
    async atualizarMeta(token, patch, ownerUid) {
      if (!(await garantir(token))) return null;
      return firestoreStore.atualizarMeta(token, patch, ownerUid);
    },
    async apagar(token, ownerUid) {
      const apagouFirestore = await firestoreStore.apagar(token, ownerUid);
      let apagouBlob = false;
      if (blobStore && blobStore.apagar) {
        try { apagouBlob = await blobStore.apagar(token); } catch { apagouBlob = false; }
      }
      return apagouFirestore || apagouBlob;
    },
    async listar(limite = 100, ownerUid = null, opcoes = {}) {
      let rows = [];
      let erroFirestore = null;
      let parcial = false;
      let cota = false;
      let fonte = '';
      let apagadas = new Set();
      try {
        rows = await firestoreStore.listar(limite, ownerUid, opcoes);
        parcial = !!rows.parcial; cota = !!rows.cota; fonte = rows.fonte || '';
        apagadas = new Set(rows.apagadas || []);
      } catch (e) { erroFirestore = e; parcial = true; cota = erroCota(e); }
      // Migra legadas do Blob ate completar (marcador versionado). Mesmo
      // parcial ou com Firestore em cota, as legadas entram mescladas na
      // exibicao (dedupe por token, filtro do dono) antes de migrar.
      const podeTentarBlob = blobStore && (opcoes.force || Date.now() - ultimaTentativaBlob >= CACHE_LISTA_MS);
      // Na cota, nao gastar outra leitura no marcador: assume pendente
      // e tenta o Blob (com freio) para mesclar as legadas.
      const migracaoConcluida = cota ? false : await firestoreStore.migracaoBlobConcluida();
      if (podeTentarBlob && !migracaoConcluida) {
        ultimaTentativaBlob = Date.now();
        try {
          const legadas = await blobStore.listar(limite);
          const existentes = new Set(rows.map(r => r.id));
          let migradas = 0, falhas = 0;
          for (const legada of legadas) {
            if (apagadas.has(legada.id)) continue; // tombstone: apagada nao ressuscita
            if (ownerUid && legada.data && legada.data.userId && legada.data.userId !== ownerUid) { falhas++; continue; }
            if (!existentes.has(legada.id)) {
              if (await migrarToken(legada.id)) migradas++;
              else falhas++;
              // Mescla na exibicao mesmo se a migracao deste token falhar.
              rows.push({ id: legada.id, data: resumoIndice(legada.data) || legada.data });
              existentes.add(legada.id);
            }
          }
          if (falhas) parcial = true;
          await firestoreStore.marcarMigracaoBlob(legadas.length, falhas === 0);
          if (migradas && !erroFirestore) {
            try {
              const relidas = await firestoreStore.listar(limite, ownerUid, { force: true });
              const ids = new Set(relidas.map(r => r.id));
              rows = [...relidas, ...rows.filter(r => !ids.has(r.id))];
            } catch { parcial = true; /* mantem a lista mesclada */ }
          }
        } catch { parcial = true; /* Blob indisponivel: lista atual continua */ }
      } else if (blobStore && !migracaoConcluida) {
        parcial = true; // migracao pendente, aguardando o freio de 5 min
      }
      // Cota estourada nao e erro da lista: devolve parcial (mesmo
      // vazia) para o aparelho unir com o cache local, sem zerar.
      if (erroFirestore && !cota && !rows.length) throw erroFirestore;
      rows.sort((a, b) => String(b.data.criadoEm || '').localeCompare(String(a.data.criadoEm || '')));
      const saida = rows.slice(0, limite);
      saida.parcial = parcial;
      saida.cota = cota;
      saida.fonte = fonte;
      return saida;
    },
  };
}

async function createDefaultPropostasStore() {
  const db = createFirestoreClient();
  if (!db) throw new Error('firestore_indisponivel');
  let blobStore = null;
  try { blobStore = createPropostasStore(await import('@vercel/blob')); }
  catch { blobStore = null; }
  return createHybridPropostasStore(createFirestorePropostasStore(db), blobStore);
}

function _resetCachesPropostas() {
  cacheDocs.clear();
  cacheMetas.clear();
  cacheBackfill.clear();
  invalidarLista();
  cacheMigracao = { em: 0, valor: null };
}

export {
  createPropostasStore, createFirestorePropostasStore, createHybridPropostasStore,
  createDefaultPropostasStore, caminhoSnapshot, caminhoMeta, caminhoIndice, resumoIndice, agregar, _resetCachesPropostas,
};
