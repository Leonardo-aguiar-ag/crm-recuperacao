const CACHE_NAME = 'crm-recupera-v95-20261221-operacao';
// Nunca cachear index.html/navegação: HTML velho prende login/App Check velhos.
const URLS_TO_CACHE = [
  './logo.png',
  'https://cdn.jsdelivr.net/npm/bootstrap@5.3.3/dist/css/bootstrap.min.css',
  'https://cdn.jsdelivr.net/npm/bootstrap-icons@1.11.3/font/bootstrap-icons.min.css'
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(cache => cache.addAll(URLS_TO_CACHE))
  );
  self.skipWaiting();
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys => Promise.all(
      keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k))
    ))
  );
  self.clients.claim();
});

self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  const isNavigation = event.request.mode === 'navigate' || url.pathname.endsWith('/') || url.pathname.endsWith('.html');
  if (isNavigation || event.request.method !== 'GET') {
    // Navegação sempre da rede, sem fallback para HTML velho em cache.
    event.respondWith(fetch(event.request));
    return;
  }
  event.respondWith(
    fetch(event.request).catch(() => caches.match(event.request))
  );
});

// Background Sync para quando a internet voltar
self.addEventListener('sync', event => {
  if (event.tag === 'sync-leads') {
    event.waitUntil(syncLeadsOffline());
  }
});

async function syncLeadsOffline() {
  // O Firestore já gerencia a fila offline internamente (enablePersistence).
  // Este evento pode ser usado para notificar o usuário ou disparar lógicas adicionais.
  const clients = await self.clients.matchAll();
  clients.forEach(client => client.postMessage({ type: 'SYNC_COMPLETE' }));
}

// Push (quando houver servidor de push) e clique na notificação local.
self.addEventListener('push', event => {
  let d = {}; try { d = event.data ? event.data.json() : {}; } catch (e) {}
  event.waitUntil(self.registration.showNotification(d.title || 'CRM Recupera AI',
    { body: d.body || 'Você tem novidade no CRM.', icon: '/logo.png', tag: d.tag || 'crm',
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
