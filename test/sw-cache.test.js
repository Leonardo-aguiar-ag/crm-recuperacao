import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const sw = fs.readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
const index = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const vercel = JSON.parse(fs.readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'));

test('SW v101: codigo da rede primeiro, cache so offline', () => {
  assert.match(sw, /crm-recupera-v101-20261225-cache-automatico/);
  assert.match(sw, /ehCodigo/);
  assert.match(sw, /fetch\(event\.request, \{ cache: 'no-cache' \}\)/);
  assert.match(sw, /ignoreSearch: true/);
});
test('SW nao intercepta cross-origin (Firebase/CDN sem opaque em cache)', () => {
  assert.match(sw, /if \(url\.origin !== self\.location\.origin\) return;/);
  assert.doesNotMatch(sw, /resposta\.type === 'opaque'/);
});
test('precache ignora HTTP cache e activate apaga caches antigos', () => {
  assert.match(sw, /cache: 'reload'/);
  assert.match(sw, /caches\.delete\(k\)/);
  assert.match(sw, /SKIP_WAITING/);
});
test('registro busca SW novo sem HTTP cache e recarrega 1x por versao', () => {
  assert.match(index, /updateViaCache:'none'/);
  assert.match(index, /crmSwRecarregou-'\+_swVersao/);
  assert.match(index, /visibilitychange/);
});
test('headers: modulos e shell sem cache velho', () => {
  const fontes = vercel.headers.map(h => h.source);
  assert.ok(fontes.includes('/modules/(.*)'));
  assert.ok(fontes.some(f => f.includes('sw.js') && f.includes('index.html')));
  for (const h of vercel.headers.filter(h => h.source.includes('modules') || h.source.includes('sw.js'))) {
    assert.ok(h.headers.some(x => x.key === 'Cache-Control' && /no-cache/.test(x.value)));
  }
});
