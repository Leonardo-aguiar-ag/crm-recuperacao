import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const index = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const styles = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');

test('barra lateral fixa em 275px sem controle deslizante nem seta de recolher', () => {
  assert.match(styles, /--sidebar-width:275px/);
  assert.doesNotMatch(index, /sidebarSizeRange|sidebarSizeLabel|sidebar-size-control/);
  assert.doesNotMatch(index, /collapse-toggle|toggleSidebar\(\)/);
  assert.match(index, /id="sidebarUserProfile"/);
  assert.match(index, /onclick="logout\(\)"/);
  assert.match(styles, /@media \(max-width:992px\)\{\.sidebar\{[^}]*width:min\(var\(--sidebar-width\),88vw\)/);
});

test('itens da barra lateral alinhados em uma coluna à esquerda', () => {
  assert.match(styles, /\.sidebar \.nav-items\{padding:\.25rem 10px;text-align:left\}/);
  assert.match(styles, /\.sidebar \.nav-group-title\{padding:\.85rem 10px \.35rem;text-align:left\}/);
  assert.match(styles, /\.sidebar \.nav-items \.nav-link\{display:grid;grid-template-columns:38px minmax\(0,1fr\);align-items:center;justify-content:start;gap:12px;padding:\.55rem 10px/);
  assert.match(styles, /\.sidebar \.nav-items \.nav-link \.link-text\{text-align:left;justify-self:start\}/);
});
