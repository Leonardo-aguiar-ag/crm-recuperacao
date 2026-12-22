// Servidor estático local do E2E: serve a worktree em 127.0.0.1, com
// fallback SPA (rotas do CRM) e página pública de proposta. /api/* NÃO é
// executado aqui (mockado via page.route) — nada de produção/Firebase real.
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.E2E_PORT || 4177);
const TIPOS = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
};

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  const pathname = decodeURIComponent(url.pathname);
  if (pathname.startsWith('/api/')) {
    res.writeHead(501, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: false, message: 'API mockada no E2E (page.route)' }));
    return;
  }
  let arquivo = path.normalize(path.join(ROOT, pathname));
  if (!arquivo.startsWith(ROOT)) { res.writeHead(403); res.end(); return; }
  if (!fs.existsSync(arquivo) || fs.statSync(arquivo).isDirectory()) {
    // /proposta/<slug--token> -> proposta.html; demais rotas -> index.html
    arquivo = pathname.startsWith('/proposta/')
      ? path.join(ROOT, 'proposta.html')
      : path.join(ROOT, 'index.html');
  }
  fs.readFile(arquivo, (err, dados) => {
    if (err) { res.writeHead(404); res.end('not found'); return; }
    res.writeHead(200, {
      'Content-Type': TIPOS[path.extname(arquivo)] || 'application/octet-stream',
      'Cache-Control': 'no-store',
    });
    res.end(dados);
  });
});

server.listen(PORT, '127.0.0.1', () => {
  console.log('CRM E2E local em http://127.0.0.1:' + PORT);
});
