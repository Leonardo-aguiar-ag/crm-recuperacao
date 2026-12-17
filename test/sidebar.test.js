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
