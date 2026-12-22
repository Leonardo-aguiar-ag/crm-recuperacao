import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  validarUpload, detectarTipo, headersDownload, nomeSeguroComExt,
} from '../lib/upload-security.js';

// Fixtures sintéticas mínimas (sem dado de cliente), montadas por bytes.
function png(largura = 2, altura = 3, extra = Buffer.alloc(0)) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(largura, 0); ihdr.writeUInt32BE(altura, 4);
  ihdr[8] = 8; ihdr[9] = 2;
  const chunk = (tipo, dados) => {
    const c = Buffer.alloc(12 + dados.length);
    c.writeUInt32BE(dados.length, 0);
    c.write(tipo, 4, 'latin1');
    dados.copy(c, 8);
    return c; // CRC zerado: o validador não decodifica pixels
  };
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IEND', Buffer.alloc(0)), extra,
  ]);
}
function jpeg(largura = 4, altura = 5, extra = Buffer.alloc(0)) {
  const sof = Buffer.alloc(11);
  sof[0] = 0xff; sof[1] = 0xc0; sof.writeUInt16BE(9, 2); sof[4] = 8;
  sof.writeUInt16BE(altura, 5); sof.writeUInt16BE(largura, 7); sof[9] = 1; sof[10] = 0x11;
  return Buffer.concat([Buffer.from([0xff, 0xd8]), sof, Buffer.from([0xff, 0xd9]), extra]);
}
const gif = Buffer.concat([
  Buffer.from('GIF89a', 'latin1'),
  Buffer.from([1, 0, 1, 0, 0, 0, 0, 0x3b]),
]);
function webp() {
  const b = Buffer.alloc(30);
  b.write('RIFF', 0, 'latin1'); b.writeUInt32LE(22, 4); b.write('WEBP', 8, 'latin1');
  b.write('VP8X', 12, 'latin1'); b.writeUInt32LE(10, 16);
  b[24] = 9; b[27] = 7; // 10x8
  return b;
}
const pdf = Buffer.from('%PDF-1.7\n1 0 obj<</Type/Catalog>>endobj\n%%EOF\n', 'latin1');
const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
const html = Buffer.from('<!doctype html><script>alert(1)</script>');

function zip(entradas) {
  // entradas: [{nome, original, comprimido}] — só diretório central importa
  const locais = []; const centrais = []; let offset = 0;
  for (const e of entradas) {
    const nome = Buffer.from(e.nome, 'latin1');
    const local = Buffer.alloc(30 + nome.length);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(nome.length, 26);
    nome.copy(local, 30); locais.push(local);
    const central = Buffer.alloc(46 + nome.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt32LE(e.comprimido ?? 10, 20);
    central.writeUInt32LE(e.original ?? 10, 24);
    central.writeUInt16LE(nome.length, 28);
    central.writeUInt32LE(offset, 42);
    nome.copy(central, 46); centrais.push(central);
    offset += local.length;
  }
  const centralBuf = Buffer.concat(centrais);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entradas.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locais, centralBuf, eocd]);
}
const docx = zip([{ nome: '[Content_Types].xml' }, { nome: 'word/document.xml' }]);
const xlsx = zip([{ nome: '[Content_Types].xml' }, { nome: 'xl/workbook.xml' }]);

function ole(stream) {
  const utf16 = s => Buffer.from([...s].map(c => c + '\0').join(''), 'latin1');
  return Buffer.concat([
    Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]),
    Buffer.alloc(64), utf16(stream),
  ]);
}

const recusa = (fn, status) => assert.throws(fn, e => e.statusCode === status);

test('PNG/JPEG/WebP/GIF válidos: tipo e Content-Type definidos pelo servidor', () => {
  assert.equal(validarUpload('foto', png(), 'image/png').contentType, 'image/png');
  assert.equal(validarUpload('foto', jpeg(), 'image/jpeg').ext, 'jpg');
  assert.equal(validarUpload('anexo', webp(), 'image/webp').largura, 10);
  assert.equal(validarUpload('anexo', gif, 'image/gif').tipo, 'gif');
  assert.equal(validarUpload('anexo', pdf, 'application/pdf').tipo, 'pdf');
});

test('Content-Type forjado não manda: bytes vencem, SVG declarado sempre recusa', () => {
  // PNG declarado como PDF entra como PNG (servidor define o tipo)
  assert.equal(validarUpload('anexo', png(), 'application/pdf').contentType, 'image/png');
  // HTML declarado como imagem é recusado pelos bytes
  recusa(() => validarUpload('anexo', html, 'image/png'), 415);
  // SVG declarado recusa mesmo com bytes de PNG
  recusa(() => validarUpload('foto', png(), 'image/svg+xml'), 415);
  // SVG disfarçado de PNG (bytes SVG, declaração PNG) recusa
  recusa(() => validarUpload('foto', svg, 'image/png'), 415);
  recusa(() => validarUpload('anexo', Buffer.from('<?xml version="1.0"?><svg></svg>'), 'image/png'), 415);
});

test('poliglota: script anexado após o fim do formato é recusado', () => {
  recusa(() => validarUpload('anexo', png(2, 3, Buffer.from('<script>alert(1)</script>')), 'image/png'), 415);
  recusa(() => validarUpload('anexo', jpeg(4, 5, Buffer.from('<script>alert(1)</script>')), 'image/jpeg'), 415);
  recusa(() => validarUpload('anexo', Buffer.concat([pdf, html]), 'application/pdf'), 415);
  recusa(() => validarUpload('anexo', Buffer.concat([gif, Buffer.from('x')]), 'image/gif'), 415);
});

test('tamanho e dimensões: gigante 413, decompression bomb 413', () => {
  const gigante = Buffer.concat([png(), Buffer.alloc(4.5 * 1024 * 1024)]);
  recusa(() => validarUpload('anexo', gigante, 'image/png'), 413);
  recusa(() => validarUpload('foto', png(4096, 4096), 'image/png'), 413); // 16MP+ na foto
  recusa(() => validarUpload('anexo', png(12000, 12000), 'image/png'), 413);
  recusa(() => validarUpload('teste', Buffer.alloc(65 * 1024, 0x61), 'text/plain'), 413);
  recusa(() => validarUpload('foto', Buffer.alloc(0), 'image/png'), 400);
});

test('kind limita o tipo real: foto não aceita PDF/GIF, backup exige JSON do CRM', () => {
  recusa(() => validarUpload('foto', pdf, 'application/pdf'), 415);
  recusa(() => validarUpload('foto', gif, 'image/gif'), 415);
  const backup = Buffer.from(JSON.stringify({ meta: { versao: 1 }, dados: { clients: [] } }));
  assert.equal(validarUpload('backup', backup, 'application/json').tipo, 'json');
  recusa(() => validarUpload('backup', Buffer.from('{"a":1}'), 'application/json'), 415);
  recusa(() => validarUpload('backup', html, 'application/json'), 415);
  assert.equal(validarUpload('teste', Buffer.from('CRM Vercel Blob check'), 'text/plain').tipo, 'texto');
  recusa(() => validarUpload('teste', html, 'text/plain'), 415);
});

test('DOCX/XLSX: contêiner validado, macro/traversal/zip-bomb recusados', () => {
  assert.equal(validarUpload('anexo', docx, 'application/octet-stream').tipo, 'docx');
  assert.equal(validarUpload('anexo', xlsx, 'application/zip').tipo, 'xlsx');
  const comMacro = zip([
    { nome: '[Content_Types].xml' }, { nome: 'word/document.xml' }, { nome: 'word/vbaProject.bin' },
  ]);
  recusa(() => validarUpload('anexo', comMacro, ''), 415);
  const traversal = zip([{ nome: '[Content_Types].xml' }, { nome: 'word/../../evil.xml' }]);
  recusa(() => validarUpload('anexo', traversal, ''), 415);
  const bomba = zip([
    { nome: '[Content_Types].xml' },
    { nome: 'xl/workbook.xml', original: 40 * 1024 * 1024, comprimido: 1000 },
  ]);
  recusa(() => validarUpload('anexo', bomba, ''), 415);
  const zipGenerico = zip([{ nome: 'arquivo.txt' }]);
  recusa(() => validarUpload('anexo', zipGenerico, 'application/zip'), 415);
});

test('DOC/XLS legado por magic OLE; macro legada recusada', () => {
  assert.equal(validarUpload('anexo', ole('WordDocument'), '').tipo, 'doc');
  assert.equal(validarUpload('anexo', ole('Workbook'), '').tipo, 'xls');
  recusa(() => validarUpload('anexo', Buffer.concat([ole('WordDocument'), ole('_VBA_PROJECT')]), ''), 415);
});

test('download: headers por bytes — raster inline, resto attachment+sandbox', () => {
  const hPng = headersDownload(png(), 'usuarios/u/perfil/1-foto.html');
  assert.equal(hPng['Content-Type'], 'image/png');
  assert.match(hPng['Content-Disposition'], /^inline; filename="1-foto\.png"$/);
  const hPdf = headersDownload(pdf, 'clientes/u/1-doc.pdf');
  assert.equal(hPdf['Content-Type'], 'application/pdf');
  assert.match(hPdf['Content-Disposition'], /^attachment;/);
  // legado forjado: SVG/HTML nunca sai executável
  for (const legado of [svg, html]) {
    const h = headersDownload(legado, 'clientes/u/1-x.svg');
    assert.equal(h['Content-Type'], 'application/octet-stream');
    assert.match(h['Content-Disposition'], /^attachment; filename="1-x\.bin"$/);
  }
  for (const h of [hPng, hPdf]) {
    assert.equal(h['X-Content-Type-Options'], 'nosniff');
    assert.equal(h['Content-Security-Policy'], "default-src 'none'; sandbox");
    assert.equal(h['Cache-Control'], 'private, no-store');
  }
});

test('nome seguro força extensão do tipo detectado', () => {
  assert.equal(nomeSeguroComExt('../../evil.html', 'png'), '_.._evil.png');
  assert.equal(nomeSeguroComExt('foto.svg', 'png'), 'foto.png');
  assert.equal(detectarTipo(png()).tipo, 'png');
});

test('cliente: canvas recria imagem (SVG vira PNG) e rotas usam a lib', () => {
  const index = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(index, /recriarImagemRaster\(file,384\)/); // foto enxuta (item 5)
  assert.match(index, /recriarImagemRaster\(file,2560\)/); // anexo imagem
  assert.match(index, /canvas\.toBlob/);
  const upload = readFileSync(new URL('../api/blob-upload.js', import.meta.url), 'utf8');
  assert.match(upload, /validarUpload\(kindNome, buffer/);
  assert.match(upload, /contentLength > kind\.maxBytes/); // teto antes de ler
  const download = readFileSync(new URL('../api/blob-download.js', import.meta.url), 'utf8');
  assert.match(download, /headersDownload\(buffer, pathname\)/);
  assert.doesNotMatch(download, /result\.blob\.contentType/); // nunca o tipo gravado
});
