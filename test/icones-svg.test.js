import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
const raiz = path.resolve(import.meta.dirname, '..');
const ler = (p) => fs.readFileSync(path.join(raiz, p), 'utf8');

test('icones: sem fonte/CDN de icones no index e no sw', () => {
  assert.ok(!ler('index.html').includes('bootstrap-icons'), 'index sem bootstrap-icons CDN');
  assert.ok(!ler('sw.js').includes('bootstrap-icons'), 'sw sem bootstrap-icons CDN');
  assert.ok(ler('index.html').includes('/modules/crm-icones-svg.js'), 'modulo de icones carregado');
});

test('icones: todo bi-* usado na interface existe no modulo SVG local', () => {
  const modulo = ler('modules/crm-icones-svg.js');
  const usados = new Set();
  for (const arq of ['index.html', ...fs.readdirSync(path.join(raiz, 'modules')).filter(f => f.endsWith('.js') && f !== 'crm-icones-svg.js').map(f => 'modules/' + f)]) {
    for (const m of ler(arq).matchAll(/bi-([a-z0-9-]+)/g)) if (m[1] && !m[1].endsWith('-')) usados.add(m[1]);
  }
  const faltando = [...usados].filter(n => !modulo.includes(`"${n}":`));
  assert.deepEqual(faltando, [], 'icones sem SVG local: ' + faltando.join(','));
});

test('icones: modulo injeta SVG currentColor e observa conteudo dinamico', () => {
  const modulo = ler('modules/crm-icones-svg.js');
  assert.match(modulo, /fill="currentColor"/);
  assert.match(modulo, /MutationObserver/);
  assert.match(modulo, /aria-hidden/);
  assert.ok(ler('styles.css').includes('svg.bi-svg'));
});
