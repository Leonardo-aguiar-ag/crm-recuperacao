import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
const js = readFileSync(new URL('../modules/crm-animacoes.js', import.meta.url), 'utf8');
const sw = readFileSync(new URL('../sw.js', import.meta.url), 'utf8');

test('animações: módulo carregado, reduced-motion e tilt só com mouse', () => {
  assert.match(html, /crm-animacoes\.js\?v=20261225-animacoes/);
  assert.match(js, /prefers-reduced-motion/);
  assert.match(js, /hover: hover.*pointer: fine/);
  assert.match(js, /MutationObserver/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)/);
  assert.match(sw, /v105-20261225-animacoes/);
});
