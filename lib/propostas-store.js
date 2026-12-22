// Armazenamento legado das propostas: Vercel Blob privado (estourou o
// limite em 15/12/2026; principal agora e o Firestore, ver abaixo).
// Snapshot e metadados base em arquivos
// separados; acesso/leitura/aceite como EVENTOS append-only (arquivo
// novo por evento, nunca sobrescreve): o get do Blob usa cache CDN por
// padrão (useCache:true) e read-modify-write no mesmo pathname fazia
// acesso/aceite sumirem (cache velho + corrida entre beacon e aceite).
// Toda leitura usa useCache:false; lista agrega base + eventos.
import crypto from 'node:crypto';
import { aceiteSeguro, validadeDiasEstrita, sessaoLeituraValida } from './propostas.js';

// Estado de modulo (nao closure por request: createDefault cria store
// novo a cada requisicao e freio/lock/tombstone precisam sobreviver).
const apagadasMemoria = new Map(); // token -> ms (anti-ressurreicao mesma instancia)
const locksPropostas = new Map(); // token -> fila de mutacoes
const ultimoIndiceLeitura = new Map(); // token -> ms do ultimo indice por leitura
let ultimaTentativaBlob = 0; // freio da migracao/listagem do Blob legado
const STATUS_ENCERRADO = ['fechada', 'perdida'];
const MAX_SESSOES_LEITURA = 20;

function estaApagadaMemoria(token) {
  const em = apagadasMemoria.get(token);
  if (!em) return false;
  if (Date.now() - em > 60 * 60 * 1000) { apagadasMemoria.delete(token); return false; }
  return true;
}
function marcarApagadaMemoria(token) {
  apagadasMemoria.delete(token);
  apagadasMemoria.set(token, Date.now());
  while (apagadasMemoria.size > 500) apagadasMemoria.delete(apagadasMemoria.keys().next().value);
}
// Serializa mutacoes do mesmo token nesta instancia (aceite x aceite,
// apagar x beacon). Entre instancias, ver nota de precondition abaixo.
async function comLockToken(token, fn) {
  const anterior = locksPropostas.get(token) || Promise.resolve();
  let liberar;
  const atual = new Promise(r => { liberar = r; });
  const fila = anterior.then(() => atual);
  locksPropostas.set(token, fila);
  await anterior.catch(() => {});
  try { return await fn(); }
  finally {
    liberar();
    if (locksPropostas.get(token) === fila) locksPropostas.delete(token);
  }
}
// Sessoes validadas e podadas p/ ultimas 20 (documento tem teto de 1MiB;
// sessao arbitraria/sem poda estourava o doc e quebrava a proposta).
function podarSessoes(sessoes) {
  const entradas = Object.entries(sessoes || {})
    .filter(([id, v]) => sessaoLeituraValida(id) && v && typeof v === 'object')
    .map(([id, v]) => [id, {
      segundos: Math.min(7200, Math.max(0, Math.trunc(Number(v.segundos) || 0))),
      pagina: Math.min(100, Math.max(0, Math.trunc(Number(v.pagina) || 0))),
      atualizadoEm: v.atualizadoEm || null,
    }])
    .sort((a, b) => String(b[1].atualizadoEm || '').localeCompare(String(a[1].atualizadoEm || '')))
    .slice(0, MAX_SESSOES_LEITURA);
  return Object.fromEntries(entradas);
}
function aplicarLeituraMeta(meta, { sessao, segundos, pagina }, agoraIso) {
  const sessoes = { ...podarSessoes(meta.sessoesLeitura) };
  const ant = sessoes[sessao] || { segundos: 0, pagina: 0 };
  const novo = {
    segundos: Math.max(ant.segundos || 0, Math.min(7200, Math.max(0, Math.trunc(Number(segundos) || 0)))),
    pagina: Math.max(ant.pagina || 0, Math.min(100, Math.max(0, Math.trunc(Number(pagina) || 0)))),
    atualizadoEm: agoraIso,
  };
  const semDelta = ant.segundos >= novo.segundos && ant.pagina >= novo.pagina && !!sessoes[sessao];
  sessoes[sessao] = novo;
  const podadas = podarSessoes(sessoes);
  const soma = Object.values(podadas).reduce((a, v) => a + (v.segundos || 0), 0);
  return {
    semDelta,
    parcial: {
      sessoesLeitura: podadas,
      // Nao anda p/ tras quando sessoes antigas sao podadas.
      tempoLeituraSegundos: Math.max(meta.tempoLeituraSegundos || 0, soma),
      paginaMaxima: Math.max(meta.paginaMaxima || 0, novo.pagina),
      ultimaLeituraEm: agoraIso, atualizadoEm: agoraIso,
    },
  };
}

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
  const sessoes = { ...podarSessoes(meta.sessoesLeitura) };
  let paginaMaxima = meta.paginaMaxima || 0;
  let ultimaLeituraEm = meta.ultimaLeituraEm || null;
  for (const e of eventos.filter(x => x.tipo === 'leitura')) {
    const id = String(e.sessao || '');
    if (!sessaoLeituraValida(id)) continue;
    const ant = sessoes[id] || { segundos: 0, pagina: 0 };
    sessoes[id] = {
      segundos: Math.max(ant.segundos || 0, e.segundos || 0),
      pagina: Math.max(ant.pagina || 0, e.pagina || 0),
      atualizadoEm: e.em || ant.atualizadoEm || null,
    };
    paginaMaxima = Math.max(paginaMaxima, e.pagina || 0);
    if (e.em && (!ultimaLeituraEm || e.em > ultimaLeituraEm)) ultimaLeituraEm = e.em;
  }
  out.sessoesLeitura = podarSessoes(sessoes);
  out.tempoLeituraSegundos = Math.max(meta.tempoLeituraSegundos || 0,
    Object.values(out.sessoesLeitura).reduce((a, v) => a + (v.segundos || 0), 0));
  out.paginaMaxima = paginaMaxima;
  out.ultimaLeituraEm = ultimaLeituraEm;
  // Primeiro aceite vence (eventos legados podem ter varios); CPF puro
  // legado vira mascarado aqui e nunca e propagado.
  const candidatos = [
    ...(meta.aceite ? [{ aceite: meta.aceite, em: meta.aceite.aceitoEm || '' }] : []),
    ...eventos.filter(e => e.tipo === 'aceite' && e.aceite),
  ].sort((a, b) => String(a.em || '').localeCompare(String(b.em || '')));
  if (candidatos.length) {
    const primeiro = candidatos[0];
    out.aceite = aceiteSeguro({ ...primeiro.aceite, aceitoEm: primeiro.em || primeiro.aceite.aceitoEm || null });
    if (!STATUS_ENCERRADO.includes(out.statusComercial)
      && (!meta.statusAtualizadoEm || String(primeiro.em || '') >= String(meta.statusAtualizadoEm))) {
      out.statusComercial = 'aceitou';
    }
  } else out.aceite = null;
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
      apagadasMemoria.delete(token);
      const limpo = { ...resumo, aceite: aceiteSeguro(resumo && resumo.aceite), sessoesLeitura: podarSessoes(resumo && resumo.sessoesLeitura) };
      await gravar(caminhoSnapshot(token), { html, resumo: limpo, criadoEm });
      await gravar(caminhoMeta(token), {
        ...limpo, userId, criadoEm,
        aberturas: 0, primeiroAcessoEm: null, ultimoAcessoEm: null,
        tempoLeituraSegundos: 0, paginaMaxima: 0, sessoesLeitura: {}, aceite: null,
      });
    },
    async obter(token) {
      const snapshot = await ler(caminhoSnapshot(token));
      if (!snapshot) return null;
      const meta = await metaAgregada(token);
      const reserva = snapshot.resumo ? { ...snapshot.resumo, aceite: aceiteSeguro(snapshot.resumo.aceite) } : {};
      return { ...snapshot, resumo: meta || reserva };
    },
    async obterMeta(token) {
      return metaAgregada(token);
    },
    // metaPre: meta ja lida pelo chamador (validarERegistrar) — nao reler.
    async registrarAcesso(token, agoraIso, metaPre = null) {
      const meta = metaPre || await metaAgregada(token);
      if (!meta || estaApagadaMemoria(token)) return null;
      await gravar(caminhoEvento(token), { tipo: 'acesso', em: agoraIso });
      if (metaPre) return { ...meta, aberturas: (meta.aberturas || 0) + 1,
        primeiroAcessoEm: meta.primeiroAcessoEm || agoraIso, ultimoAcessoEm: agoraIso };
      return metaAgregada(token);
    },
    async registrarLeitura(token, { sessao, segundos, pagina } = {}, agoraIso, metaPre = null) {
      if (!sessaoLeituraValida(sessao)) return null;
      const meta = metaPre || await metaAgregada(token);
      if (!meta || estaApagadaMemoria(token)) return null;
      const { semDelta, parcial } = aplicarLeituraMeta(meta, { sessao, segundos, pagina }, agoraIso);
      if (semDelta) return meta;
      await gravar(caminhoEvento(token), {
        tipo: 'leitura', em: agoraIso, sessao,
        segundos: parcial.sessoesLeitura[sessao] ? parcial.sessoesLeitura[sessao].segundos : 0,
        pagina: parcial.sessoesLeitura[sessao] ? parcial.sessoesLeitura[sessao].pagina : 0,
      });
      return metaPre ? { ...meta, ...parcial } : metaAgregada(token);
    },
    async registrarAceite(token, aceite, agoraIso, metaPre = null) {
      const meta = metaPre || await metaAgregada(token);
      if (!meta || estaApagadaMemoria(token)) return null;
      if (meta.aceite) return { ...meta, aceite: aceiteSeguro(meta.aceite), _aceiteResultado: 'ja_existia' };
      if (STATUS_ENCERRADO.includes(meta.statusComercial)) return { ...meta, _aceiteResultado: 'encerrada' };
      const seguro = aceiteSeguro(aceite);
      await gravar(caminhoEvento(token), { tipo: 'aceite', em: agoraIso, aceite: seguro });
      const atualizada = metaPre
        ? { ...meta, aceite: { ...seguro, aceitoEm: agoraIso }, statusComercial: 'aceitou' }
        : await metaAgregada(token);
      return { ...atualizada, _aceiteResultado: 'registrado' };
    },
    // Le a meta uma vez, valida (expirada/encerrada) e registra reusando-a.
    async validarERegistrar(token, tipo, dados, agoraIso, validar) {
      const meta = await metaAgregada(token);
      if (!meta) return { meta: null };
      const erro = validar ? validar(meta) : null;
      if (erro) return { meta, erro };
      const atualizada = tipo === 'leitura' ? await this.registrarLeitura(token, dados, agoraIso, meta)
        : tipo === 'aceite' ? await this.registrarAceite(token, dados, agoraIso, meta)
        : await this.registrarAcesso(token, agoraIso, meta);
      return { meta: atualizada };
    },
    async renovar(token, validadeDias, agoraIso, ownerUid = null) {
      const meta = await ler(caminhoMeta(token));
      if (!meta || (ownerUid && meta.userId && meta.userId !== ownerUid)) return null;
      const dias = validadeDiasEstrita(validadeDias);
      if (dias == null) return null;
      const expiraEm = new Date(new Date(agoraIso).getTime() + dias * 86400000).toISOString();
      await gravar(caminhoMeta(token), { ...meta, validadeDias: dias, expiraEm, renovadoEm: agoraIso, atualizadoEm: agoraIso });
      return metaAgregada(token);
    },
    async atualizarMeta(token, patch, ownerUid = null, agoraIso = null) {
      const meta = await ler(caminhoMeta(token));
      if (!meta || (ownerUid && meta.userId && meta.userId !== ownerUid)) return null;
      const agora = agoraIso || new Date().toISOString();
      const extra = patch && patch.statusComercial ? { statusAtualizadoEm: agora } : {};
      // validadeDias editada recalcula expiraEm a partir de agora.
      if (patch && patch.validadeDias != null) {
        const dias = validadeDiasEstrita(patch.validadeDias);
        if (dias == null) return null;
        extra.validadeDias = dias;
        extra.expiraEm = new Date(new Date(agora).getTime() + dias * 86400000).toISOString();
      }
      await gravar(caminhoMeta(token), { ...meta, ...patch, ...extra, atualizadoEm: agora });
      return metaAgregada(token);
    },
    async apagar(token) {
      if (!blob.del) return false;
      marcarApagadaMemoria(token);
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
// Caches com TTL + teto LRU: sem isso cresciam p/ sempre na instancia
// (docs guardam HTML comprimido) e serviam meta velha sem prazo.
const cacheDocs = new Map(); // token -> {valor: doc, em} (fallback cota)
const cacheMetas = new Map(); // token -> {valor: resumo, em} (idem, sem HTML)
const CACHE_DOC_TTL_MS = 30 * 60 * 1000, CACHE_DOC_TETO = 20;
const CACHE_META_TTL_MS = 30 * 60 * 1000, CACHE_META_TETO = 200;
function cacheGet(map, token, ttlMs) {
  const entrada = map.get(token);
  if (!entrada) return undefined;
  if (Date.now() - entrada.em > ttlMs) { map.delete(token); return undefined; }
  map.delete(token); map.set(token, entrada); // LRU: uso recente vai p/ fim
  return entrada.valor;
}
function cacheSet(map, token, valor, ttlMs, teto) {
  map.delete(token);
  map.set(token, { valor, em: Date.now() });
  for (const [k, v] of map) if (Date.now() - v.em > ttlMs) map.delete(k);
  while (map.size > teto) map.delete(map.keys().next().value);
}
function cacheEntradas(map, ttlMs) {
  const out = [];
  for (const [k, v] of map) {
    if (Date.now() - v.em > ttlMs) { map.delete(k); continue; }
    out.push([k, v.valor]);
  }
  return out;
}
// Indice conhecido nesta instancia p/ podar o persistente na escrita
// sem reler o documento do indice a cada mutacao.
const indiceConhecido = new Map(); // owner -> {itens: Map, apagadas: Map}
function conhecidoDoDono(owner) {
  if (!indiceConhecido.has(owner)) {
    if (indiceConhecido.size >= 20) indiceConhecido.delete(indiceConhecido.keys().next().value);
    indiceConhecido.set(owner, { itens: new Map(), apagadas: new Map() });
  }
  return indiceConhecido.get(owner);
}
function sincronizarConhecido(owner, indice) {
  if (!owner || !indice) return;
  const conhecido = conhecidoDoDono(owner);
  conhecido.itens = new Map(Object.entries(indice.itens || {})
    .filter(([, v]) => v && typeof v === 'object')
    .map(([id, v]) => [id, v.criadoEm || '']));
  conhecido.apagadas = new Map(Object.entries(indice.apagadas || {}));
}
// Excedentes alem das ultimas 100 (por criadoEm/timestamp): sem poda o
// documento do indice passa de 1MiB e TODA escrita atomica falha.
function excedentes(mapa, teto) {
  if (mapa.size <= teto) return [];
  return [...mapa.entries()]
    .sort((a, b) => String(b[1] || '').localeCompare(String(a[1] || '')))
    .slice(teto).map(([id]) => id);
}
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
    'paginaMaxima', 'ultimaLeituraEm', 'slug', 'userId',
    'organizationId', 'responsavelId', 'supervisorId', 'criadoPor'];
  const out = {};
  for (const campo of campos) if (meta[campo] !== undefined) out[campo] = meta[campo];
  out.aceite = aceiteSeguro(meta.aceite);
  if (out.aceite) delete out.aceite.cpfHash; // indice nao precisa do hash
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
  const resumo = doc.resumo || {};
  return {
    ...resumo,
    // Legado com CPF puro: tolera na leitura, so mascarado p/ frente.
    aceite: aceiteSeguro(resumo.aceite),
    sessoesLeitura: podarSessoes(resumo.sessoesLeitura),
    userId: doc.userId || resumo.userId || null,
    criadoEm: doc.criadoEm || resumo.criadoEm || null,
  };
}
function invalidarLista() {
  cacheLista = { em: 0, owner: '', rows: null, parcial: false, cota: false, fonte: '' };
}
// Atualiza o cache de memoria da lista no lugar (sem reler nada):
// mutacao nesta instancia ja reflete na proxima listagem.
function atualizarCacheLista(owner, token, meta, { manterEm = false } = {}) {
  if (!owner || !cacheLista.rows || cacheLista.owner !== owner) return;
  const rows = cacheLista.rows.filter(r => r.id !== token);
  if (meta) rows.push({ id: token, data: resumoIndice(meta) });
  cacheLista = {
    ...cacheLista,
    // Leitura sem escrita no indice nao estende o cache da lista.
    em: manterEm ? cacheLista.em : Date.now(),
    rows: ordenarRows(rows).slice(0, LIMITE_INDICE),
  };
}
function lembrarMeta(token, meta) {
  if (meta) cacheSet(cacheMetas, token, meta, CACHE_META_TTL_MS, CACHE_META_TETO);
  return meta;
}
// Meta pre-lida pode estar velha se outra mutacao do mesmo token acabou
// de gravar nesta instancia: a do cache (mais nova) vence.
function metaMaisRecente(token, metaPre) {
  if (!metaPre) return null;
  const cache = cacheGet(cacheMetas, token, CACHE_META_TTL_MS);
  if (cache && String(cache.atualizadoEm || '') > String(metaPre.atualizadoEm || '')) return cache;
  return metaPre;
}

function createFirestorePropostasStore(db) {
  if (!db) throw new Error('firestore_indisponivel');
  const caminho = token => `${COLECAO}/${token}`;
  async function lerDoc(token, soMeta = false) {
    try {
      const doc = soMeta
        ? await db.getDoc(caminho(token), { fields: ['resumo', 'userId', 'criadoEm'] })
        : await db.getDoc(caminho(token));
      if (doc && !soMeta) cacheSet(cacheDocs, token, doc, CACHE_DOC_TTL_MS, CACHE_DOC_TETO);
      if (doc) lembrarMeta(token, metaDoDoc(doc));
      return doc;
    } catch (e) {
      if (erroCota(e)) {
        const cache = cacheGet(cacheDocs, token, CACHE_DOC_TTL_MS);
        if (cache) return cache;
        const meta = cacheGet(cacheMetas, token, CACHE_META_TTL_MS);
        if (meta && soMeta) return { resumo: meta, userId: meta.userId || null, criadoEm: meta.criadoEm || null };
      }
      throw e;
    }
  }
  // Escrita do indice junto da proposta (mesmo commit atomico): o
  // item do indice nunca fica dessincronizado da proposta.
  function writeIndice(owner, token, meta, agoraIso) {
    if (!owner) return null;
    const conhecido = conhecidoDoDono(owner);
    conhecido.itens.set(token, (meta && meta.criadoEm) || '');
    conhecido.apagadas.delete(token);
    // Poda na escrita: ultimas 100 por criadoEm (conhecidas nesta
    // instancia; indice frio e podado na listagem/backfill).
    const fora = excedentes(conhecido.itens, LIMITE_INDICE);
    for (const id of fora) conhecido.itens.delete(id);
    const atualEntra = !fora.includes(token);
    return {
      path: caminhoIndice(owner),
      data: {
        userId: owner, versao: 1, atualizadoEm: agoraIso || new Date().toISOString(),
        ...(atualEntra ? { itens: { [token]: resumoIndice(meta) } } : {}),
      },
      // Token pode comecar com digito/hifen: caminho entre crases.
      // Campo no updateMask e ausente nos dados = apagado (poda/tombstone).
      updateMask: ['userId', 'versao', 'atualizadoEm', `itens.\`${token}\``, `apagadas.\`${token}\``,
        ...fora.filter(id => id !== token).map(id => `itens.\`${id}\``)],
    };
  }
  function writeIndiceRemover(owner, token) {
    if (!owner) return null;
    const agoraIso = new Date().toISOString();
    const conhecido = conhecidoDoDono(owner);
    conhecido.itens.delete(token);
    conhecido.apagadas.set(token, agoraIso);
    const fora = excedentes(conhecido.apagadas, LIMITE_INDICE);
    for (const id of fora) conhecido.apagadas.delete(id);
    return {
      path: caminhoIndice(owner),
      // Tombstone em apagadas: legada do Blob que nao apagou (limite)
      // nao ressuscita na lista/migracao depois.
      data: { userId: owner, versao: 1, atualizadoEm: agoraIso, apagadas: { [token]: agoraIso } },
      updateMask: ['userId', 'versao', 'atualizadoEm', `itens.\`${token}\``, `apagadas.\`${token}\``,
        ...fora.filter(id => id !== token).map(id => `apagadas.\`${id}\``)],
    };
  }
  async function gravarDoc(token, doc) {
    const meta = metaDoDoc(doc);
    const owner = doc.userId || meta.userId || null;
    const indice = writeIndice(owner, token, meta, doc.atualizadoEm || doc.criadoEm);
    await db.commit([{ path: caminho(token), data: doc }, ...(indice ? [indice] : [])]);
    apagadasMemoria.delete(token);
    cacheSet(cacheDocs, token, doc, CACHE_DOC_TTL_MS, CACHE_DOC_TETO);
    lembrarMeta(token, meta);
    atualizarCacheLista(owner, token, meta);
  }
  // metaAtualizada: resumo completo pos-mudanca, p/ gravar no indice.
  // atualizarIndice=false (beacon de leitura): so o documento, 1 escrita.
  // Retorna false se a proposta foi apagada (nao ressuscita parcial).
  async function patchResumo(token, parcial, increments = null, metaAtualizada = null, { atualizarIndice = true } = {}) {
    if (estaApagadaMemoria(token)) return false;
    const paths = Object.keys(parcial).map(k => `resumo.${k}`);
    // currentDocument.exists=true: precondition no commit (firestore-rest
    // repassa) — patch concorrente ao apagar falha em vez de ressuscitar
    // doc parcial, tambem entre instancias.
    const write = { path: caminho(token), data: { resumo: parcial }, updateMask: paths, currentDocument: { exists: true } };
    if (increments) write.increments = Object.fromEntries(
      Object.entries(increments).map(([k, v]) => [`resumo.${k}`, v]));
    const writes = [write];
    const owner = metaAtualizada && (metaAtualizada.userId || process.env.CRM_LEAD_OWNER_UID || null);
    const indice = metaAtualizada && atualizarIndice
      ? writeIndice(owner, token, metaAtualizada, parcial.atualizadoEm) : null;
    if (indice) writes.push(indice);
    try { await db.commit(writes); }
    catch (e) {
      if (/precondition|failed_precondition/i.test(String(e && (e.message || e)))) return false;
      throw e;
    }
    if (metaAtualizada) {
      lembrarMeta(token, metaAtualizada);
      const cache = cacheGet(cacheDocs, token, CACHE_DOC_TTL_MS);
      if (cache) cache.resumo = { ...(cache.resumo || {}), ...parcial };
      atualizarCacheLista(owner, token, metaAtualizada, { manterEm: !atualizarIndice });
    } else invalidarLista();
    return true;
  }
  // Internos sem lock (validarERegistrar ja segura o lock do token).
  // metaPre reusada: abertura/beacon/aceite nao releem a meta.
  async function registrarAcessoInterno(token, agoraIso, metaPre = null) {
    const meta = metaMaisRecente(token, metaPre) || await store.obterMeta(token);
    if (!meta || estaApagadaMemoria(token)) return null;
    const parcial = { ultimoAcessoEm: agoraIso, atualizadoEm: agoraIso };
    if (!meta.primeiroAcessoEm) parcial.primeiroAcessoEm = agoraIso;
    const atualizada = { ...meta, ...parcial, aberturas: (meta.aberturas || 0) + 1 };
    if (!await patchResumo(token, parcial, { aberturas: 1 }, atualizada)) return null;
    return atualizada;
  }
  async function registrarLeituraInterno(token, { sessao, segundos, pagina } = {}, agoraIso, metaPre = null) {
    if (!sessaoLeituraValida(sessao)) return null;
    const meta = metaMaisRecente(token, metaPre) || await store.obterMeta(token);
    if (!meta || estaApagadaMemoria(token)) return null;
    const { semDelta, parcial } = aplicarLeituraMeta(meta, { sessao, segundos, pagina }, agoraIso);
    if (semDelta) return meta; // beacon repetido: zero escrita
    const atualizada = { ...meta, ...parcial };
    // Indice so em delta relevante (pagina nova/primeira leitura) ou
    // throttle de 5 min; tempo/pagina comuns gravam so o documento.
    const paginaNova = parcial.paginaMaxima > (meta.paginaMaxima || 0);
    const ultimoIndice = ultimoIndiceLeitura.get(token) || 0;
    const atualizarIndice = paginaNova || !(meta.tempoLeituraSegundos > 0)
      || Date.now() - ultimoIndice >= CACHE_LISTA_MS;
    if (!await patchResumo(token, parcial, null, atualizada, { atualizarIndice })) return null;
    if (atualizarIndice) {
      ultimoIndiceLeitura.delete(token);
      ultimoIndiceLeitura.set(token, Date.now());
      while (ultimoIndiceLeitura.size > 500) ultimoIndiceLeitura.delete(ultimoIndiceLeitura.keys().next().value);
    }
    return atualizada;
  }
  async function registrarAceiteInterno(token, aceite, agoraIso, metaPre = null) {
    const meta = metaMaisRecente(token, metaPre) || await store.obterMeta(token);
    if (!meta || estaApagadaMemoria(token)) return null;
    // Primeiro vence: nao sobrescreve; encerrada nao aceita.
    if (meta.aceite) return { ...meta, _aceiteResultado: 'ja_existia' };
    if (STATUS_ENCERRADO.includes(meta.statusComercial)) return { ...meta, _aceiteResultado: 'encerrada' };
    const parcial = {
      aceite: { ...aceiteSeguro(aceite), aceitoEm: agoraIso },
      statusComercial: 'aceitou', statusAtualizadoEm: agoraIso, atualizadoEm: agoraIso,
    };
    const atualizada = { ...meta, ...parcial };
    if (!await patchResumo(token, parcial, null, atualizada)) return null;
    return { ...atualizada, _aceiteResultado: 'registrado' };
  }
  const store = {
    async criar(token, { html, resumo, criadoEm, userId }) {
      return comLockToken(token, async () => {
        await gravarDoc(token, {
          userId, criadoEm, atualizadoEm: criadoEm, origem: 'firestore',
          resumo: { ...resumo, userId, criadoEm, aceite: aceiteSeguro(resumo && resumo.aceite), sessoesLeitura: podarSessoes(resumo && resumo.sessoesLeitura) },
          htmlGzip: comprimirHtml(html),
        });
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
    registrarAcesso: (token, agoraIso, metaPre = null) =>
      comLockToken(token, () => registrarAcessoInterno(token, agoraIso, metaPre)),
    registrarLeitura: (token, dados, agoraIso, metaPre = null) =>
      comLockToken(token, () => registrarLeituraInterno(token, dados, agoraIso, metaPre)),
    registrarAceite: (token, aceite, agoraIso, metaPre = null) =>
      comLockToken(token, () => registrarAceiteInterno(token, aceite, agoraIso, metaPre)),
    // Metodo unico publico: 1 leitura de meta, valida nela e registra
    // reusando-a (antes: API lia + hibrido relia + registro relia = 3).
    async validarERegistrar(token, tipo, dados, agoraIso, validar) {
      return comLockToken(token, async () => {
        const meta = await store.obterMeta(token);
        if (!meta) return { meta: null };
        const erro = validar ? validar(meta) : null;
        if (erro) return { meta, erro };
        const atualizada = tipo === 'leitura' ? await registrarLeituraInterno(token, dados, agoraIso, meta)
          : tipo === 'aceite' ? await registrarAceiteInterno(token, dados, agoraIso, meta)
          : await registrarAcessoInterno(token, agoraIso, meta);
        return { meta: atualizada };
      });
    },
    async renovar(token, validadeDias, agoraIso, ownerUid = null) {
      const dias = validadeDiasEstrita(validadeDias);
      if (dias == null) return null;
      return comLockToken(token, async () => {
        const meta = await store.obterMeta(token);
        if (!meta || (ownerUid && meta.userId && meta.userId !== ownerUid)) return null;
        const parcial = {
          validadeDias: dias,
          expiraEm: new Date(new Date(agoraIso).getTime() + dias * 86400000).toISOString(),
          renovadoEm: agoraIso, atualizadoEm: agoraIso,
        };
        const atualizada = { ...meta, ...parcial };
        return await patchResumo(token, parcial, null, atualizada) ? atualizada : null;
      });
    },
    async atualizarMeta(token, patch, ownerUid = null, agoraIso = null) {
      return comLockToken(token, async () => {
        const meta = await store.obterMeta(token);
        if (!meta || (ownerUid && meta.userId && meta.userId !== ownerUid)) return null;
        const agora = agoraIso || new Date().toISOString();
        const parcial = { ...patch, atualizadoEm: agora };
        if (patch && patch.statusComercial) parcial.statusAtualizadoEm = agora;
        if (patch && patch.validadeDias != null) {
          const dias = validadeDiasEstrita(patch.validadeDias);
          if (dias == null) return null;
          parcial.validadeDias = dias;
          parcial.expiraEm = new Date(new Date(agora).getTime() + dias * 86400000).toISOString();
        }
        const atualizada = { ...meta, ...parcial };
        return await patchResumo(token, parcial, null, atualizada) ? atualizada : null;
      });
    },
    async apagar(token, ownerUid = null) {
      return comLockToken(token, async () => {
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
        marcarApagadaMemoria(token);
        cacheDocs.delete(token);
        cacheMetas.delete(token);
        ultimoIndiceLeitura.delete(token);
        atualizarCacheLista(owner, token, null);
        return true;
      });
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
        for (const [id, doc] of cacheEntradas(cacheDocs, CACHE_DOC_TTL_MS)) {
          if (!owner || doc.userId === owner) porId.set(id, { id, data: resumoIndice(metaDoDoc(doc)) });
        }
        for (const [id, meta] of cacheEntradas(cacheMetas, CACHE_META_TTL_MS)) {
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
      if (owner && indice) sincronizarConhecido(owner, indice);
      if (indice && indice.completa === true && indice.itens && typeof indice.itens === 'object') {
        // Indice legado sem poda pode passar de 100/1MiB: poda agora
        // (1 escrita rara) p/ escritas atomicas voltarem a caber.
        const conhecido = conhecidoDoDono(owner);
        const foraItens = excedentes(conhecido.itens, LIMITE_INDICE);
        const foraApagadas = excedentes(conhecido.apagadas, LIMITE_INDICE);
        if (foraItens.length || foraApagadas.length) {
          for (const id of foraItens) conhecido.itens.delete(id);
          for (const id of foraApagadas) conhecido.apagadas.delete(id);
          try {
            await db.commit([{
              path: caminhoIndice(owner),
              data: { atualizadoEm: new Date().toISOString() },
              updateMask: ['atualizadoEm',
                ...foraItens.map(id => `itens.\`${id}\``),
                ...foraApagadas.map(id => `apagadas.\`${id}\``)],
            }]);
          } catch { /* poda tenta de novo na proxima listagem */ }
        }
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
      let truncou = false;
      const consulta = orderBy => db.query(COLECAO, {
        where: owner ? { field: 'userId', op: 'EQUAL', value: owner } : null,
        // Mais novas primeiro + 1 p/ detectar truncamento. Sem orderBy
        // o limit pegava arbitrarias e o backfill perdia as novas.
        ...(orderBy ? { orderBy: { field: 'criadoEm', direction: 'DESCENDING' } } : {}),
        limit: LIMITE_INDICE + 1, select: ['resumo', 'userId', 'criadoEm'],
      });
      try {
        let docs;
        try { docs = await consulta(true); }
        catch (e) {
          // orderBy pode exigir indice composto inexistente: cai p/
          // consulta simples (truncamento continua detectado).
          if (erroCota(e)) throw e;
          docs = await consulta(false);
        }
        truncou = docs.length > LIMITE_INDICE;
        rows = docs.slice(0, LIMITE_INDICE)
          .map(d => ({ id: d.id, data: metaDoDoc(d.data) })).filter(r => r.data);
      } catch (e) {
        if (erroCota(e)) return fallbackCota(rowsDoIndice(indice));
        throw e;
      }
      // Rele o indice antes de gravar: mutacao durante a consulta ja
      // gravou item novo no indice parcial e o setDoc nao pode perde-lo.
      let indiceAtual = indice;
      if (owner) {
        try { indiceAtual = await db.getDoc(caminhoIndice(owner)) || indice; }
        catch (e) { if (!erroCota(e)) throw e; }
      }
      const apagadasMapa = new Map([
        ...Object.entries((indice && indice.apagadas) || {}),
        ...Object.entries((indiceAtual && indiceAtual.apagadas) || {}),
      ]);
      const apagadas = new Set(apagadasMapa.keys());
      const porId = new Map(rows.filter(r => !apagadas.has(r.id))
        .map(r => [r.id, { id: r.id, data: resumoIndice(r.data) }]));
      for (const fonte of [indice, indiceAtual]) {
        for (const r of rowsDoIndice(fonte)) {
          if (apagadas.has(r.id)) continue;
          const atual = porId.get(r.id);
          // Item do indice mais novo (mutacao recente) vence a consulta.
          if (!atual || String(r.data.atualizadoEm || '') > String(atual.data.atualizadoEm || '')) {
            porId.set(r.id, r);
          }
        }
      }
      rows = ordenarRows([...porId.values()]).slice(0, LIMITE_INDICE);
      if (owner) {
        try {
          const agoraIso = new Date().toISOString();
          const apagadasPodadas = Object.fromEntries(
            [...apagadasMapa.entries()]
              .sort((a, b) => String(b[1] || '').localeCompare(String(a[1] || '')))
              .slice(0, LIMITE_INDICE));
          await db.setDoc(caminhoIndice(owner), {
            userId: owner, versao: 1,
            // Truncou (>100 na colecao): nao marca completa; lista
            // parcial com freio de 5 min em vez de esconder as demais.
            completa: !truncou, total: rows.length,
            atualizadoEm: agoraIso, reconciliadoEm: agoraIso,
            itens: Object.fromEntries(rows.map(r => [r.id, r.data])),
            apagadas: apagadasPodadas,
          });
          sincronizarConhecido(owner, { itens: Object.fromEntries(rows.map(r => [r.id, r.data])), apagadas: apagadasPodadas });
        } catch { /* indice e otimizacao; a lista ja veio da consulta */ }
      }
      return guardarCache(rows, { fonte: 'backfill', parcial: truncou, apagadas: [...apagadas] });
    },
    // Migracao de link legado do Blob preservando token/resumo/contadores.
    async importarLegado(token, snapshot, meta) {
      if (estaApagadaMemoria(token)) return null; // apagada nao ressuscita via legado
      // Idempotente e nao-destrutivo (item 6): ja existe no Firestore =
      // nao sobrescreve (aceite/contadores novos vencem o legado);
      // snapshot ausente/sem HTML = falha, nunca sucesso com HTML vazio.
      const existente = await lerDoc(token, true).catch(() => null);
      if (existente) return metaDoDoc(existente);
      if (!snapshot || !snapshot.html) return null;
      const resumo = { ...(meta || (snapshot && snapshot.resumo) || {}) };
      resumo.aceite = aceiteSeguro(resumo.aceite);
      resumo.sessoesLeitura = podarSessoes(resumo.sessoesLeitura);
      const criadoEm = resumo.criadoEm || (snapshot && snapshot.criadoEm) || null;
      const userId = resumo.userId || process.env.CRM_LEAD_OWNER_UID || null;
      await gravarDoc(token, {
        userId, criadoEm, atualizadoEm: new Date().toISOString(), origem: 'blob-migrada',
        resumo: { ...resumo, userId, criadoEm, sessoesLeitura: resumo.sessoesLeitura || {} },
        htmlGzip: comprimirHtml(snapshot && snapshot.html),
      });
      return metaDoDoc(cacheGet(cacheDocs, token, CACHE_DOC_TTL_MS));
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
  // Freio ultimaTentativaBlob e de modulo (store recriado por request).
  async function migrarToken(token) {
    if (!blobStore || estaApagadaMemoria(token)) return null;
    let snapshot = null, meta = null;
    try { snapshot = await blobStore.obter(token); } catch { return null; }
    try { meta = await blobStore.obterMeta(token); } catch { meta = null; }
    if (!snapshot && !meta) return null;
    const importada = await firestoreStore.importarLegado(token, snapshot, meta);
    return importada ? true : null;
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
    // metaPre (ja lida na abertura/validacao) dispensa garantir/reler.
    async registrarAcesso(token, agoraIso, metaPre = null) {
      const meta = metaPre || await garantir(token);
      if (!meta) return null;
      return firestoreStore.registrarAcesso(token, agoraIso, meta);
    },
    async registrarLeitura(token, dados, agoraIso, metaPre = null) {
      const meta = metaPre || await garantir(token);
      if (!meta) return null;
      return firestoreStore.registrarLeitura(token, dados, agoraIso, meta);
    },
    async registrarAceite(token, aceite, agoraIso, metaPre = null) {
      const meta = metaPre || await garantir(token);
      if (!meta) return null;
      return firestoreStore.registrarAceite(token, aceite, agoraIso, meta);
    },
    // 1 leitura de meta (garantir/migrar legado) + validar + registrar
    // reusando a mesma meta: beacon/aceite = 1 leitura no Firestore.
    async validarERegistrar(token, tipo, dados, agoraIso, validar) {
      const meta = await garantir(token);
      if (!meta) return { meta: null };
      const erro = validar ? validar(meta) : null;
      if (erro) return { meta, erro };
      const atualizada = tipo === 'leitura' ? await firestoreStore.registrarLeitura(token, dados, agoraIso, meta)
        : tipo === 'aceite' ? await firestoreStore.registrarAceite(token, dados, agoraIso, meta)
        : await firestoreStore.registrarAcesso(token, agoraIso, meta);
      return { meta: atualizada };
    },
    async renovar(token, dias, agoraIso, ownerUid) {
      if (!(await garantir(token))) return null;
      return firestoreStore.renovar(token, dias, agoraIso, ownerUid);
    },
    async atualizarMeta(token, patch, ownerUid, agoraIso = null) {
      if (!(await garantir(token))) return null;
      return firestoreStore.atualizarMeta(token, patch, ownerUid, agoraIso);
    },
    async apagar(token, ownerUid) {
      const apagouFirestore = await firestoreStore.apagar(token, ownerUid);
      let apagouBlob = false;
      if (blobStore && blobStore.apagar) {
        try { apagouBlob = await blobStore.apagar(token); } catch { apagouBlob = false; }
      }
      return apagouFirestore || apagouBlob;
    },
    // Migracao explicita das propostas antigas do Blob (item 6),
    // pronta p/ rodar quando o limite liberar (14/01/2027) com ordem
    // do Leonardo. Dry-run por padrao: so contagens (token e link de
    // acesso, nunca sai no relatorio), nenhuma escrita e nada e
    // apagado do Blob. Execucao importa so pendentes, mantendo o
    // mesmo token/link; marcador completa so sem falha e sem truncar.
    async migrarLegadasBlob({ ownerUid = null, dryRun = true, limite = 1000 } = {}) {
      const relatorio = {
        dryRun: !!dryRun, total: 0, jaMigradas: 0, pendentes: 0,
        migradas: 0, falhas: 0, outroDono: 0, apagadas: 0, truncou: false,
      };
      if (!blobStore) return { ...relatorio, indisponivel: true };
      const teto = Math.max(1, Math.min(Number(limite) || 1000, 5000));
      const legadasBrutas = await blobStore.listar(teto + 1);
      relatorio.truncou = legadasBrutas.length > teto;
      const legadas = legadasBrutas.slice(0, teto);
      relatorio.total = legadas.length;
      let tombstones = new Set();
      try {
        const atuais = await firestoreStore.listar(100, ownerUid, {});
        tombstones = new Set(atuais.apagadas || []);
      } catch { /* sem indice: tombstone de memoria ainda protege */ }
      for (const legada of legadas) {
        if (tombstones.has(legada.id) || estaApagadaMemoria(legada.id)) {
          relatorio.apagadas++; continue;
        }
        if (ownerUid && legada.data && legada.data.userId
          && legada.data.userId !== ownerUid) { relatorio.outroDono++; continue; }
        const existente = await firestoreStore.obterMeta(legada.id).catch(() => null);
        if (existente) { relatorio.jaMigradas++; continue; }
        relatorio.pendentes++;
        if (dryRun) continue;
        if (await migrarToken(legada.id)) relatorio.migradas++;
        else relatorio.falhas++;
      }
      if (!dryRun) {
        await firestoreStore.marcarMigracaoBlob(
          relatorio.total, relatorio.falhas === 0 && !relatorio.truncou);
      }
      return relatorio;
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
          // limite+1 p/ detectar truncamento: marcador completa so com
          // varredura integral (antes >100 legadas marcava completa).
          const legadasBrutas = await blobStore.listar(limite + 1);
          const truncouLegadas = legadasBrutas.length > limite;
          const legadas = legadasBrutas.slice(0, limite);
          const existentes = new Set(rows.map(r => r.id));
          let migradas = 0, falhas = 0;
          for (const legada of legadas) {
            if (apagadas.has(legada.id) || estaApagadaMemoria(legada.id)) continue; // tombstone: apagada nao ressuscita
            // Legada de outro dono nao e falha desta migracao.
            if (ownerUid && legada.data && legada.data.userId && legada.data.userId !== ownerUid) continue;
            if (!existentes.has(legada.id)) {
              if (await migrarToken(legada.id)) migradas++;
              else falhas++;
              // Mescla na exibicao mesmo se a migracao deste token falhar.
              rows.push({ id: legada.id, data: resumoIndice(legada.data) || legada.data });
              existentes.add(legada.id);
            }
          }
          if (falhas || truncouLegadas) parcial = true;
          await firestoreStore.marcarMigracaoBlob(legadas.length, falhas === 0 && !truncouLegadas);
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
  indiceConhecido.clear();
  apagadasMemoria.clear();
  locksPropostas.clear();
  ultimoIndiceLeitura.clear();
  ultimaTentativaBlob = 0;
  invalidarLista();
  cacheMigracao = { em: 0, valor: null };
}

export {
  createPropostasStore, createFirestorePropostasStore, createHybridPropostasStore,
  createDefaultPropostasStore, caminhoSnapshot, caminhoMeta, caminhoIndice, resumoIndice, agregar, _resetCachesPropostas,
};
