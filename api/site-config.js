// GET /api/site-config — config publicada do site Hapvida (público, só leitura).
// Se o documento ainda não existir ou o Firestore falhar, devolve a config
// padrão tudo-null (= comportamento atual embutido no site). Nunca expõe
// segredos nem dados de leads. Rascunho NUNCA aparece aqui: só o documento
// site_config/published é lido.
import { createFirestoreClient } from '../lib/firestore-rest.js';
import {
  SITE_CONFIG_CACHE_CONTROL, applySiteCors, defaultConfig, validateConfig,
} from '../lib/site-config.js';

const sendJson = (res, status, body) =>
  res.status(status).setHeader('Content-Type', 'application/json; charset=utf-8').send(JSON.stringify(body));

// Dependências injetáveis para teste (Firestore falso); produção usa o real.
function createSiteConfigHandler({ createDb = createFirestoreClient } = {}) {
  return async function handler(req, res) {
    if (applySiteCors(req, res)) return res.status(204).send('');
    // Navegador revalida sempre; CDN no máximo 10s e sem servir velho
    // enquanto revalida — publicar reflete no site em segundos, não minutos.
    res.setHeader('Cache-Control', SITE_CONFIG_CACHE_CONTROL);
    if (req.method !== 'GET') return sendJson(res, 405, { ok: false, error: 'method_not_allowed' });

    const fallback = { ok: true, version: 0, publishedAt: null, config: defaultConfig() };
    try {
      const db = createDb();
      if (!db) return sendJson(res, 200, fallback);
      const doc = await db.getDoc('site_config/published');
      if (!doc) return sendJson(res, 200, fallback);
      // Fail-safe: config gravada inválida nunca vai para o site.
      const validated = validateConfig(doc.config || {});
      if (validated.error) return sendJson(res, 200, fallback);
      return sendJson(res, 200, {
        ok: true,
        version: Number.isInteger(doc.version) ? doc.version : 0,
        publishedAt: typeof doc.publishedAt === 'string' ? doc.publishedAt : null,
        config: validated.config,
      });
    } catch (error) {
      console.error('site-config:', error.message);
      return sendJson(res, 200, fallback);
    }
  };
}

export { createSiteConfigHandler };
export default createSiteConfigHandler();
