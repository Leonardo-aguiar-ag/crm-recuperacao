// GET /api/site-config — config publicada do site Hapvida (público, só leitura).
// Se o documento ainda não existir ou o Firestore falhar, devolve a config
// padrão tudo-null (= comportamento atual embutido no site). Nunca expõe
// segredos nem dados de leads. Rascunho NUNCA aparece aqui: só o documento
// site_config/published é lido.
import { createFirestoreClient } from '../lib/firestore-rest.js';
import {
  SITE_CONFIG_CACHE_CONTROL, applySiteCors, defaultConfig, validateConfig,
} from '../lib/site-config.js';
import { chaveIp, criarLimitador, responderSeLimitado, logSeguranca } from '../lib/http-security.js';
const limiteSiteConfig = criarLimitador({ limite: 600 });

const sendJson = (res, status, body) =>
  res.status(status).setHeader('Content-Type', 'application/json; charset=utf-8').send(JSON.stringify(body));

// Cache de MÓDULO (auditoria 15/12/2026): antes era WeakMap chaveado pelo
// objeto db, mas createFirestoreClient() cria um cliente novo a cada
// request — o cache nunca acertava e o "último dado bom" em 429 nunca
// existia. Agora é uma entrada só do processo, compartilhada entre
// requests da mesma instância quente, com stale-while-error real: vencido
// o TTL, tenta reler; se o Firestore falhar (429/quota), serve o último
// dado bom em vez de voltar para a versão 0 padrão.
// TTL de 60s no módulo: quem protege a quota do tráfego público é a CDN
// (SITE_CONFIG_CACHE_CONTROL: s-maxage=300 + stale-while-revalidate=86400,
// navegador sempre revalida). 60s no módulo basta para absorver rajadas e
// a confirmação pós-publicação do painel, sem segurar config velha por
// 5 min numa instância que não foi a que publicou.
const CACHE_TTL_MS = 60 * 1000;
// Fallback versão 0 NUNCA vai para cache público: se a CDN guardasse o
// padrão por 5 min (+ SWR), uma falha transitória/quota esconderia a
// config real publicada e a recuperação demoraria a aparecer no site.
const FALLBACK_CACHE_CONTROL = 'no-store';
// Último dado bom servido em erro: cache público só curtinho, para a CDN
// revalidar logo e a config nova aparecer assim que o Firestore voltar.
const STALE_CACHE_CONTROL = 'public, max-age=0, must-revalidate, s-maxage=10, stale-while-revalidate=60';

const cacheModulo = { entrada: null }; // { body, exp } | null

// Expira a entrada (força reler na próxima chamada) SEM apagar o último
// dado bom: se a releitura falhar, ele ainda serve de stale.
function expirarCacheSiteConfig(cache = cacheModulo) {
  if (cache.entrada) cache.entrada.exp = 0;
}
function limparCacheSiteConfig() { expirarCacheSiteConfig(cacheModulo); }

// Dependências injetáveis para teste (Firestore/cache/clock falsos);
// produção usa o cache de módulo acima.
function createSiteConfigHandler({
  createDb = createFirestoreClient,
  cache = cacheModulo,
  agora = Date.now,
} = {}) {
  return async function handler(req, res) {
    if (applySiteCors(req, res)) return res.status(204).send('');
    if (responderSeLimitado(res, limiteSiteConfig.consumir(chaveIp(req, 'site-config')), sendJson)) {
      logSeguranca({ evento: 'rate_limit', endpoint: 'site-config', status: 429, motivo: 'ip' });
      return;
    }
    if (req.method !== 'GET') {
      res.setHeader('Cache-Control', FALLBACK_CACHE_CONTROL);
      return sendJson(res, 405, { ok: false, error: 'method_not_allowed' });
    }

    const fallback = { ok: true, version: 0, publishedAt: null, config: defaultConfig() };
    const responderFallback = () => {
      res.setHeader('Cache-Control', FALLBACK_CACHE_CONTROL);
      return sendJson(res, 200, fallback);
    };
    try {
      if (cache.entrada && cache.entrada.exp > agora()) {
        res.setHeader('Cache-Control', SITE_CONFIG_CACHE_CONTROL);
        return sendJson(res, 200, cache.entrada.body);
      }
      const db = createDb();
      if (!db) return responderFallback();
      const doc = await db.getDoc('site_config/published');
      if (!doc) return responderFallback();
      // Fail-safe: config gravada inválida nunca vai para o site.
      const validated = validateConfig(doc.config || {});
      if (validated.error) return responderFallback();
      const body = {
        ok: true,
        version: Number.isInteger(doc.version) ? doc.version : 0,
        publishedAt: typeof doc.publishedAt === 'string' ? doc.publishedAt : null,
        config: validated.config,
      };
      cache.entrada = { body, exp: agora() + CACHE_TTL_MS };
      res.setHeader('Cache-Control', SITE_CONFIG_CACHE_CONTROL);
      return sendJson(res, 200, body);
    } catch (error) {
      console.error('site-config:', error.message);
      // 429/quota: último dado bom (stale), nunca versão 0 se já houve config.
      if (cache.entrada) {
        res.setHeader('Cache-Control', STALE_CACHE_CONTROL);
        return sendJson(res, 200, cache.entrada.body);
      }
      return responderFallback();
    }
  };
}

export { createSiteConfigHandler, limparCacheSiteConfig, expirarCacheSiteConfig };
export default createSiteConfigHandler();
