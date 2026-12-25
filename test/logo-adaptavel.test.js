import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { validarLogoDataUrl, podeTrocarLogo, logoPublica, LOGO_MAX_BYTES } from '../lib/crm-logo.js';
import { createCrmLogoHandler } from '../lib/crm-logo-handler.js';

const index = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const modulo = fs.readFileSync(new URL('../modules/crm-logo.js', import.meta.url), 'utf8');
// PNG 1x1 válido
const PNG_1X1 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=';

test('logo: valida data URL por magic bytes e recusa SVG/lixo', () => {
  const ok = validarLogoDataUrl(PNG_1X1);
  assert.equal(ok.contentType, 'image/png');
  assert.ok(ok.dataUrl.startsWith('data:image/png;base64,'));
  assert.throws(() => validarLogoDataUrl('data:image/svg+xml;base64,PHN2Zz48L3N2Zz4='), /PNG, JPG ou WebP/);
  assert.throws(() => validarLogoDataUrl('data:image/png;base64,' + Buffer.from('<script>alert(1)</script>').toString('base64')));
  assert.throws(() => validarLogoDataUrl('https://exemplo.com/logo.png'), /PNG, JPG ou WebP/);
});

test('logo: teto de tamanho', () => {
  const grande = 'data:image/png;base64,' + Buffer.alloc(LOGO_MAX_BYTES + 1, 1).toString('base64');
  assert.throws(() => validarLogoDataUrl(grande), /muito grande/);
});

test('logo: só gerente/admin/dono troca', () => {
  assert.equal(podeTrocarLogo({ isOwner: true, role: 'vendedor' }), true);
  assert.equal(podeTrocarLogo({ role: 'gerente' }), true);
  assert.equal(podeTrocarLogo({ role: 'admin' }), true);
  assert.equal(podeTrocarLogo({ role: 'supervisor' }), false);
  assert.equal(podeTrocarLogo({ role: 'vendedor' }), false);
  assert.equal(podeTrocarLogo(null), false);
});

function fakeRes() {
  return {
    statusCode: 0, body: null,
    status(c) { this.statusCode = c; return this; },
    setHeader() { return this; },
    send(b) { this.body = JSON.parse(b); return this; },
  };
}

test('logo: GET público, POST gerente persiste, vendedor 403, DELETE restaura', async () => {
  let doc = null;
  const db = {
    getDoc: async () => doc,
    patchDoc: async (path, data) => { assert.equal(path, 'crm_config/logo'); doc = { ...(doc || {}), ...data }; },
  };
  const comoGerente = createCrmLogoHandler({ createDb: () => db, requireUser: async () => ({ uid: 'g1', role: 'gerente' }) });
  const comoVendedor = createCrmLogoHandler({ createDb: () => db, requireUser: async () => ({ uid: 'v1', role: 'vendedor' }) });

  let res = fakeRes();
  await comoGerente({ method: 'GET', headers: {} }, res);
  assert.equal(res.body.personalizada, false);
  assert.match(res.body.padrao, /logo-nd-hv/);

  res = fakeRes();
  await comoVendedor({ method: 'POST', headers: {}, body: { logoDataUrl: PNG_1X1 } }, res);
  assert.equal(res.statusCode, 403);
  assert.equal(doc, null);

  res = fakeRes();
  await comoGerente({ method: 'POST', headers: {}, body: { logoDataUrl: PNG_1X1 } }, res);
  assert.equal(res.body.personalizada, true);
  assert.equal(doc.updatedBy, 'g1');

  res = fakeRes();
  await comoGerente({ method: 'GET', headers: {} }, res);
  assert.equal(res.body.logoDataUrl, PNG_1X1);

  res = fakeRes();
  await comoGerente({ method: 'DELETE', headers: {} }, res);
  assert.equal(res.body.personalizada, false);
  assert.equal(logoPublica(doc).logoDataUrl, '');
});

test('logo: UI upload/preview/restaurar e aplicação sem distorcer', () => {
  assert.match(index, /id="crmLogoInput"/);
  assert.match(index, /id="crmLogoPreview"/);
  assert.match(index, /id="crmLogoSalvar"/);
  assert.match(index, /Restaurar padrão Hapvida NotreDame/);
  assert.match(index, /crm-logo\.js\?v=20261225-logo-adaptavel/);
  assert.ok((index.match(/data-crm-logo/g) || []).length >= 4); // login, acesso, sidebar, preview
  assert.match(modulo, /objectFit = 'contain'/);
  assert.match(modulo, /800 \/ img\.naturalWidth/);
  assert.match(modulo, /\/api\/crm-logo/);
});
