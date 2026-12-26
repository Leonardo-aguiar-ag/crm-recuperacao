// PWA + offline + atualizacao automatica (sem limpar cache manual).
// Online: navegacao, JS e CSS SEMPRE da rede primeiro (codigo novo na hora,
// inclusive login); cache so como fallback offline.
// Cross-origin (Firebase/CDN): nao intercepta — resposta opaque em cache
// quebrava script na visita seguinte e forcava limpar o cache.
// Imagens/fontes proprias: stale-while-revalidate (rapido, atualiza atras).
const CACHE_NAME = 'crm-recupera-v116-20261226-multiwa-midia-lista-permissoes';
const SHELL_CACHE = 'crm-recupera-shell-v116-20261226-multiwa-midia-lista-permissoes';
const URLS_TO_CACHE = [
  './logo-nd-hv.png',
  './icon-192.png',
  './icon-512.png',
  './manifest.json',
  'https://cdn.jsdelivr.net/npm/bootstrap@5.3.3/dist/css/bootstrap.min.css',
  './modules/crm-icones-svg.js?v=20261224-icones-svg'
];

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    try {
      const cache = await caches.open(CACHE_NAME);
      // cache:'reload' ignora o HTTP cache: precache sempre com arquivo novo.
      await cache.addAll(URLS_TO_CACHE.map(u => new Request(u, { cache: 'reload' })));
    } catch (e) {}
    await self.skipWaiting();
  })());
});

self.addEventListener('message', event => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(
      keys.filter(k => k !== CACHE_NAME && k !== SHELL_CACHE).map(k => caches.delete(k))
    );
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.pathname.startsWith('/api/')) return;
  // Firebase/CDN/fontes externas: direto do navegador, sem cache do SW.
  if (url.origin !== self.location.origin) return;
  const isNavigation = event.request.mode === 'navigate'
    || url.pathname.endsWith('/') || url.pathname.endsWith('.html');
  if (isNavigation) {
    // Rede primeiro; guarda copia p/ fallback offline. Sem rede, shell.
    event.respondWith(
      fetch(event.request).then(resposta => {
        if (resposta && resposta.ok && url.origin === self.location.origin) {
          const copia = resposta.clone();
          caches.open(SHELL_CACHE).then(cache => cache.put('/index.html', copia));
        }
        return resposta;
      }).catch(async () => {
        const shell = await caches.match('/index.html', { cacheName: SHELL_CACHE });
        return shell || new Response(
          '<!doctype html><html lang="pt-BR"><meta charset="utf-8">'
          + '<title>CRM Recupera AI — offline</title>'
          + '<body style="font-family:system-ui;padding:2rem">'
          + '<h1>Você está offline</h1><p>Abra o CRM uma vez com internet '
          + 'para guardar o app e as fichas recentes neste aparelho.</p>',
          { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
      })
    );
    return;
  }
  const destino = event.request.destination;
  const ehCodigo = destino === 'script' || destino === 'style'
    || destino === 'worker' || destino === 'manifest'
    || /\.(?:js|mjs|css|json)$/.test(url.pathname);
  if (ehCodigo) {
    // Codigo: rede primeiro (atualizacao automatica); cache so offline.
    event.respondWith((async () => {
      const cache = await caches.open(CACHE_NAME);
      try {
        const resposta = await fetch(event.request, { cache: 'no-cache' });
        if (resposta && resposta.ok) cache.put(event.request, resposta.clone());
        return resposta;
      } catch (e) {
        const emCache = await cache.match(event.request, { ignoreSearch: true });
        if (emCache) return emCache;
        throw e;
      }
    })());
    return;
  }
  // Imagens/fontes proprias: cache primeiro + revalida atras.
  event.respondWith(
    caches.open(CACHE_NAME).then(async cache => {
      const emCache = await cache.match(event.request);
      const daRede = fetch(event.request).then(resposta => {
        if (resposta && resposta.ok) {
          cache.put(event.request, resposta.clone());
        }
        return resposta;
      }).catch(() => emCache);
      return emCache || daRede;
    })
  );
});

// Background Sync: avisa as abas p/ sincronizar a fila offline.
self.addEventListener('sync', event => {
  if (event.tag === 'sync-leads' || event.tag === 'sync-fila-offline') {
    event.waitUntil((async () => {
      const clients = await self.clients.matchAll();
      clients.forEach(client => client.postMessage({ type: 'SYNC_FILA_OFFLINE' }));
    })());
  }
});

// Push de lead novo (so com VAPID/permissao; ver docs/push-mobile.md).
self.addEventListener('push', event => {
  let d = {}; try { d = event.data ? event.data.json() : {}; } catch (e) {}
  event.waitUntil(self.registration.showNotification(d.title || 'CRM Recupera AI — lead novo',
    { body: d.body || 'Você tem novidade no CRM.', icon: '/logo.png', badge: '/logo.png',
      tag: d.tag || 'crm-lead-novo', renotify: true,
      data: { url: d.url || '/leads' } }));
});
self.addEventListener('notificationclick', event => {
  event.notification.close();
  const destino = (event.notification.data && event.notification.data.url) || '/leads';
  event.waitUntil(clients.matchAll({ type: 'window', includeUncontrolled: true }).then(cs => {
    for (const c of cs) {
      if ('focus' in c) { if ('navigate' in c) c.navigate(destino); return c.focus(); }
    }
    return clients.openWindow(destino);
  }));
});
