// The static app has no framework runtime, so initialize BotID directly.
// These paths must stay aligned with the Vercel API handlers.
// O core vendorizado lê process.env.NODE_ENV (coisa de bundler); sem o shim
// ele quebra com "process is not defined" em toda carga e nunca inicializa.
globalThis.process = globalThis.process || { env: { NODE_ENV: 'production' } };
import('./vendor/botid-client-core.mjs')
  .then(({ initBotId }) => initBotId({
    protect: [
      { path: '/api/blob-upload', method: 'POST' },
      { path: '/api/blob-download', method: 'GET' },
      { path: '/api/blob-delete', method: 'POST' },
    ],
  }))
  .catch(() => { /* BotID indisponível não pode travar o CRM */ });
