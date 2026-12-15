// Armazenamento das propostas fora do Firestore: Vercel Blob privado,
// acessado só pelo servidor. Snapshot e metadados/acessos em arquivos
// separados para a lista do dono não baixar o HTML de cada proposta.
// Sem leituras do Firestore => sem limite diário de leituras.
const PREFIXO_SNAPSHOT = 'propostas/';
const PREFIXO_META = 'propostas-meta/';

function caminhoSnapshot(token) { return `${PREFIXO_SNAPSHOT}${token}.json`; }
function caminhoMeta(token) { return `${PREFIXO_META}${token}.json`; }
function tokenDoCaminho(pathname) {
  const nome = String(pathname || '').split('/').pop() || '';
  return nome.endsWith('.json') ? nome.slice(0, -5) : '';
}

async function lerTexto(result) {
  if (!result || result.statusCode === 404 || !result.stream) return null;
  return new Response(result.stream).text();
}

// blob: { put(pathname, body, opts), get(pathname, opts), list({prefix, limit}) }
// injetável para teste; produção usa @vercel/blob.
function createPropostasStore(blob) {
  async function gravar(pathname, dados) {
    await blob.put(pathname, JSON.stringify(dados), {
      access: 'private', contentType: 'application/json',
      addRandomSuffix: false, allowOverwrite: true,
    });
  }
  async function ler(pathname) {
    const texto = await lerTexto(await blob.get(pathname, { access: 'private' }));
    if (!texto) return null;
    try { return JSON.parse(texto); } catch { return null; }
  }
  return {
    async criar(token, { html, resumo, criadoEm, userId }) {
      await gravar(caminhoSnapshot(token), { html, resumo, criadoEm });
      await gravar(caminhoMeta(token), {
        ...resumo, userId, criadoEm,
        aberturas: 0, primeiroAcessoEm: null, ultimoAcessoEm: null,
      });
    },
    async obter(token) {
      return ler(caminhoSnapshot(token));
    },
    async registrarAcesso(token, agoraIso) {
      const meta = await ler(caminhoMeta(token));
      if (!meta) return null;
      const atualizada = {
        ...meta,
        aberturas: (meta.aberturas || 0) + 1,
        primeiroAcessoEm: meta.primeiroAcessoEm || agoraIso,
        ultimoAcessoEm: agoraIso,
      };
      await gravar(caminhoMeta(token), atualizada);
      return atualizada;
    },
    async atualizarMeta(token, patch) {
      const meta = await ler(caminhoMeta(token));
      if (!meta) return null;
      const atualizada = { ...meta, ...patch, atualizadoEm: new Date().toISOString() };
      await gravar(caminhoMeta(token), atualizada);
      return atualizada;
    },
    async apagar(token) {
      if (!blob.del) return false;
      await blob.del([caminhoSnapshot(token), caminhoMeta(token)]);
      return true;
    },
    async listar(limite = 100) {
      const listed = await blob.list({ prefix: PREFIXO_META, limit: limite });
      const blobs = (listed.blobs || listed || [])
        .filter(b => tokenDoCaminho(b.pathname))
        .sort((a, b) => String(b.uploadedAt || '').localeCompare(String(a.uploadedAt || '')))
        .slice(0, limite);
      const linhas = await Promise.all(blobs.map(async b => {
        const id = tokenDoCaminho(b.pathname);
        const data = await ler(b.pathname);
        return data ? { id, data } : null;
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

export { createPropostasStore, createDefaultPropostasStore, caminhoSnapshot, caminhoMeta };
