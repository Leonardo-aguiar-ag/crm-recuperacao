import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const upload = readFileSync(new URL('../api/blob-upload.js', import.meta.url), 'utf8');
const index = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const equipe = readFileSync(new URL('../lib/equipe-handler.js', import.meta.url), 'utf8');

test('foto: Blob no limite cai para fotoDataUrl no usuarios pelo servidor', () => {
  assert.match(upload, /salvarFotoNoPerfil/);
  assert.match(upload, /fotoDataUrl: true, storage: 'firestore'/);
  assert.match(upload, /blob_limite/);
  assert.match(upload, /FOTO_FALLBACK_MAX_BYTES = 200 \* 1024/);
  // fallback so depois de autenticar e validar magic bytes
  assert.ok(upload.indexOf('requireActiveMemberHuman') < upload.indexOf('salvarFotoNoPerfil(user'));
  assert.ok(upload.indexOf('validarUpload') < upload.indexOf('salvarFotoNoPerfil(user'));
});

test('foto: cliente comprime p/ 384 JPEG ~180KB, aceita fallback e exibe fotoDataUrl', () => {
  assert.match(index, /comprimirFotoPerfil/);
  assert.match(index, /recriarImagemRaster\(file,384\)/);
  assert.match(index, /migrarFotoDataUrl/);
  assert.match(index, /if\(!result\.fotoDataUrl&&result\.perfilAtualizado!==true\)/);
  assert.match(index, /fotoDataUrl.*startsWith\('data:image\/'\)/);
  assert.match(index, /mostrarFotoPerfil\(fotoDataUrl\)/);
});

test('foto: erro do servidor e especifico, nao generico', () => {
  assert.match(upload, /armazenamento de arquivos atingiu o limite do plano/);
  assert.match(upload, /diag/);
  assert.doesNotMatch(upload, /error: error\.message \|\| 'Falha no upload\.' \}\);/);
});

test('equipe: registro usuarios aceita fotoDataUrl validada e limitada', () => {
  assert.match(equipe, /'fotoDataUrl'/);
  assert.match(equipe, /foto_invalida/);
  assert.match(equipe, /280000/);
});
