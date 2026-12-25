import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const root = new URL('../', import.meta.url);
const read = (name) => readFile(new URL(name, root), 'utf8');

const pages = [
  ['privacidade.html', '/privacidade', 'Política de Privacidade'],
  ['termos.html', '/termos', 'Termos de Serviço'],
  ['exclusao-de-dados.html', '/exclusao-de-dados', 'Exclusão de Dados'],
];

test('páginas legais públicas existem, têm contato e interligação', async () => {
  for (const [file, route, title] of pages) {
    const html = await read(file);
    assert.match(html, new RegExp(`<title>${title}`));
    assert.match(html, /leonardo\.moreira\.hapvida@gmail\.com/);
    assert.match(html, /\(11\) 93415-2666/);
    assert.match(html, /href="\/privacidade"/);
    assert.match(html, /href="\/termos"/);
    assert.match(html, /href="\/exclusao-de-dados"/);
    assert.doesNotMatch(html, /Lorem ipsum|TODO|placeholder/i);
    assert.ok(route.startsWith('/'));
  }
});

test('vercel expõe rotas limpas das páginas legais', async () => {
  const config = JSON.parse(await read('vercel.json'));
  const rewrites = new Map(config.rewrites.map((item) => [item.source, item.destination]));
  assert.equal(rewrites.get('/privacidade'), '/privacidade.html');
  assert.equal(rewrites.get('/termos'), '/termos.html');
  assert.equal(rewrites.get('/exclusao-de-dados'), '/exclusao-de-dados.html');
});

test('privacidade e exclusão cobrem Meta WhatsApp e LGPD', async () => {
  const privacidade = await read('privacidade.html');
  const exclusao = await read('exclusao-de-dados.html');
  assert.match(privacidade, /Meta\/WhatsApp/);
  assert.match(privacidade, /LGPD/);
  assert.match(privacidade, /não são vendidos/i);
  assert.match(exclusao, /Solicitação de exclusão de dados/);
  assert.match(exclusao, /Meta\/WhatsApp/);
  assert.match(exclusao, /obrigação legal/);
});
