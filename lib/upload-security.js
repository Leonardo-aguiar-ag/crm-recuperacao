// Validação de upload por CONTEÚDO (magic bytes), nunca pelo Content-Type
// nem pela extensão declarados pelo cliente (pacote upload 20/12/2026).
//
// Modelo: o cliente recria imagens raster a partir dos pixels (canvas,
// ver index.html: recriarImagemRaster) — isso limpa metadados/poliglota e
// converte SVG/GIF em PNG/JPEG antes de enviar. O servidor NÃO confia
// nisso: detecta o tipo real, limita dimensões/pixels (decompression
// bomb), recusa dado anexado após o fim do formato (poliglota), recusa
// SVG/HTML sempre, valida contêiner ZIP de DOCX/XLSX (entradas, tamanho
// descompactado, traversal, macro) e define ele mesmo o Content-Type
// gravado/servido. Sem dependência nova (sharp avaliado e descartado:
// binário nativo pesado no deploy Vercel; canvas+validação bastam para
// um CRM de dono único — limite documentado em docs/SEGURANCA-UPLOAD.md).
//
// Funções puras, sem I/O: testáveis em test/upload-security.test.js.

const MAX_FILE_SIZE = 4.5 * 1024 * 1024; // teto do corpo na Vercel

// Por kind: tipos REAIS aceitos, teto de bytes e de pixels (imagem).
const KINDS = {
  anexo: {
    prefix: uid => `clientes/${uid}/`,
    maxBytes: MAX_FILE_SIZE,
    maxPixels: 50_000_000,
    maxDimensao: 12000,
    tipos: new Set(['pdf', 'jpeg', 'png', 'webp', 'gif', 'doc', 'docx', 'xls', 'xlsx']),
  },
  foto: {
    prefix: uid => `usuarios/${uid}/perfil/`,
    maxBytes: MAX_FILE_SIZE,
    maxPixels: 16_000_000,
    maxDimensao: 4096,
    tipos: new Set(['jpeg', 'png', 'webp']),
  },
  backup: {
    prefix: uid => `backups/${uid}/`,
    maxBytes: MAX_FILE_SIZE,
    tipos: new Set(['json']),
  },
  teste: {
    prefix: uid => `usuarios/${uid}/testes/`,
    maxBytes: 64 * 1024,
    tipos: new Set(['texto']),
  },
};

// Tipo detectado -> Content-Type e extensão que o SERVIDOR grava/serve.
const TIPOS = {
  jpeg: { contentType: 'image/jpeg', ext: 'jpg', imagem: true },
  png: { contentType: 'image/png', ext: 'png', imagem: true },
  webp: { contentType: 'image/webp', ext: 'webp', imagem: true },
  gif: { contentType: 'image/gif', ext: 'gif', imagem: true },
  pdf: { contentType: 'application/pdf', ext: 'pdf' },
  doc: { contentType: 'application/msword', ext: 'doc' },
  xls: { contentType: 'application/vnd.ms-excel', ext: 'xls' },
  docx: { contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', ext: 'docx' },
  xlsx: { contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', ext: 'xlsx' },
  json: { contentType: 'application/json', ext: 'json' },
  texto: { contentType: 'text/plain; charset=utf-8', ext: 'txt' },
};

function erro(statusCode, mensagem) {
  const e = new Error(mensagem);
  e.statusCode = statusCode;
  return e;
}

const comecaCom = (buf, bytes, offset = 0) =>
  buf.length >= offset + bytes.length && bytes.every((b, i) => buf[offset + i] === b);

const ascii = (buf, inicio, fim) => buf.toString('latin1', inicio, fim);

// Texto inicial (sem BOM/espaços) parece SVG/HTML/XML executável?
function pareceMarkup(buf) {
  let i = 0;
  if (comecaCom(buf, [0xef, 0xbb, 0xbf])) i = 3;
  while (i < buf.length && buf[i] <= 0x20) i++;
  if (buf[i] !== 0x3c) return null; // '<'
  const cabeca = ascii(buf, i, Math.min(buf.length, i + 4096)).toLowerCase();
  if (cabeca.includes('<svg')) return 'svg';
  if (/^<(!doctype\s+html|html|head|body|script)/.test(cabeca)) return 'html';
  if (cabeca.startsWith('<?xml')) return cabeca.includes('<svg') ? 'svg' : 'xml';
  return 'markup';
}

// --- dimensões por cabeçalho (sem decodificar pixels) ---
function dimensoesPng(buf) {
  if (buf.length < 24 || ascii(buf, 12, 16) !== 'IHDR') return null;
  return { largura: buf.readUInt32BE(16), altura: buf.readUInt32BE(20) };
}
function dimensoesGif(buf) {
  if (buf.length < 10) return null;
  return { largura: buf.readUInt16LE(6), altura: buf.readUInt16LE(8) };
}
function dimensoesJpeg(buf) {
  let i = 2;
  while (i + 4 <= buf.length) {
    if (buf[i] !== 0xff) return null;
    const marcador = buf[i + 1];
    if (marcador === 0xd9 || marcador === 0xda) return null; // EOI/SOS sem SOF
    const tamanho = buf.readUInt16BE(i + 2);
    if (tamanho < 2 || i + 2 + tamanho > buf.length) return null;
    // SOF0..SOF15 exceto DHT(C4), JPG(C8), DAC(CC)
    if (marcador >= 0xc0 && marcador <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marcador)) {
      if (tamanho < 7) return null;
      return { altura: buf.readUInt16BE(i + 5), largura: buf.readUInt16BE(i + 7) };
    }
    i += 2 + tamanho;
  }
  return null;
}
function dimensoesWebp(buf) {
  if (buf.length < 30) return null;
  const formato = ascii(buf, 12, 16);
  if (formato === 'VP8X') {
    return {
      largura: 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16)),
      altura: 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16)),
    };
  }
  if (formato === 'VP8L') {
    const b = buf.readUInt32LE(21);
    return { largura: 1 + (b & 0x3fff), altura: 1 + ((b >> 14) & 0x3fff) };
  }
  if (formato === 'VP8 ' && buf.length >= 30) {
    return { largura: buf.readUInt16LE(26) & 0x3fff, altura: buf.readUInt16LE(28) & 0x3fff };
  }
  return null;
}

// Dado após o fim lógico do formato = poliglota (ex.: PNG + <script>).
function temDadoAnexado(tipo, buf) {
  const soEspaco = (inicio) => {
    for (let i = inicio; i < buf.length; i++) if (buf[i] > 0x20 && buf[i] !== 0) return true;
    return false;
  };
  if (tipo === 'png') {
    const iend = buf.lastIndexOf(Buffer.from('IEND'));
    if (iend === -1) return true; // sem IEND: truncado/inválido
    return soEspaco(iend + 8); // 'IEND' + CRC(4)
  }
  if (tipo === 'jpeg') {
    const eoi = buf.lastIndexOf(Buffer.from([0xff, 0xd9]));
    if (eoi === -1) return true;
    return soEspaco(eoi + 2);
  }
  if (tipo === 'gif') return buf[buf.length - 1] !== 0x3b; // trailer ';'
  if (tipo === 'webp') return buf.readUInt32LE(4) + 8 !== buf.length; // RIFF size exato
  if (tipo === 'pdf') {
    const eof = buf.lastIndexOf(Buffer.from('%%EOF'));
    if (eof === -1) return true;
    return soEspaco(eof + 5);
  }
  return false;
}

// --- ZIP (DOCX/XLSX): diretório central, sem extrair nada ---
const ZIP_MAX_ENTRADAS = 2000;
const ZIP_MAX_DESCOMPACTADO = 50 * 1024 * 1024;
const ZIP_MAX_RAZAO = 200; // descompactado/comprimido por entrada grande

function inspecionarZip(buf) {
  // EOCD: assinatura PK\x05\x06 nos últimos 64KB+22
  let eocd = -1;
  const inicioBusca = Math.max(0, buf.length - (65536 + 22));
  for (let i = buf.length - 22; i >= inicioBusca; i--) {
    if (comecaCom(buf, [0x50, 0x4b, 0x05, 0x06], i)) { eocd = i; break; }
  }
  if (eocd === -1) return { erro: 'Arquivo Office inválido (sem diretório ZIP).' };
  const totalEntradas = buf.readUInt16LE(eocd + 10);
  const tamanhoCentral = buf.readUInt32LE(eocd + 12);
  const inicioCentral = buf.readUInt32LE(eocd + 16);
  if (totalEntradas > ZIP_MAX_ENTRADAS) return { erro: 'Arquivo Office com entradas demais.' };
  if (inicioCentral + tamanhoCentral > eocd) return { erro: 'Arquivo Office inválido (diretório fora do arquivo).' };

  const nomes = [];
  let descompactado = 0;
  let p = inicioCentral;
  for (let n = 0; n < totalEntradas; n++) {
    if (!comecaCom(buf, [0x50, 0x4b, 0x01, 0x02], p) || p + 46 > buf.length) {
      return { erro: 'Arquivo Office inválido (entrada corrompida).' };
    }
    const flags = buf.readUInt16LE(p + 8);
    const comprimido = buf.readUInt32LE(p + 20);
    const original = buf.readUInt32LE(p + 24);
    const tamNome = buf.readUInt16LE(p + 28);
    const tamExtra = buf.readUInt16LE(p + 30);
    const tamComentario = buf.readUInt16LE(p + 32);
    const nome = ascii(buf, p + 46, p + 46 + tamNome);
    if (flags & 0x1) return { erro: 'Arquivo Office criptografado não é aceito.' };
    // traversal/absoluto: nunca extraímos, mas nome assim é sinal de abuso
    if (nome.includes('..') || nome.startsWith('/') || /^[a-zA-Z]:/.test(nome) || nome.includes('\\')) {
      return { erro: 'Arquivo Office com caminho de entrada inválido.' };
    }
    descompactado += original;
    if (descompactado > ZIP_MAX_DESCOMPACTADO) return { erro: 'Arquivo Office descompactado grande demais.' };
    if (original > 1024 * 1024 && comprimido > 0 && original / comprimido > ZIP_MAX_RAZAO) {
      return { erro: 'Arquivo Office com compressão suspeita (possível zip bomb).' };
    }
    nomes.push(nome.toLowerCase());
    p += 46 + tamNome + tamExtra + tamComentario;
  }
  if (!nomes.includes('[content_types].xml')) return { erro: 'Arquivo Office inválido (sem [Content_Types].xml).' };
  if (nomes.some(n => n.endsWith('vbaproject.bin') || n.includes('/macros/'))) {
    return { erro: 'Arquivo Office com macro não é aceito.' };
  }
  const texto = buf.toString('latin1').toLowerCase();
  if (texto.includes('macroenabled')) return { erro: 'Arquivo Office com macro não é aceito.' };
  if (nomes.some(n => n.startsWith('word/'))) return { tipo: 'docx', entradas: nomes.length, descompactado };
  if (nomes.some(n => n.startsWith('xl/'))) return { tipo: 'xlsx', entradas: nomes.length, descompactado };
  return { erro: 'Arquivo Office não reconhecido (esperado Word ou Excel).' };
}

const OLE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]; // DOC/XLS legado

// Detecta o tipo real. Retorna { tipo, largura?, altura? } ou lança erro
// com statusCode (415 tipo / 400 inválido). declaredContentType só serve
// para recusar SVG declarado; nunca para aceitar.
function detectarTipo(buf, declaredContentType = '') {
  if (!Buffer.isBuffer(buf) || buf.length === 0) throw erro(400, 'Arquivo vazio.');
  const declarado = String(declaredContentType || '').split(';')[0].trim().toLowerCase();
  if (declarado === 'image/svg+xml') {
    throw erro(415, 'SVG não é aceito como arquivo. Envie a imagem em PNG ou JPG (a foto de perfil converte automaticamente).');
  }
  const markup = pareceMarkup(buf);
  if (markup === 'svg' || markup === 'xml') {
    throw erro(415, 'SVG/XML não é aceito como arquivo. Envie a imagem em PNG ou JPG.');
  }
  if (markup) throw erro(415, 'Arquivo HTML/XML não é aceito.');

  if (comecaCom(buf, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return { tipo: 'png', ...dimensoesPng(buf) };
  }
  if (comecaCom(buf, [0xff, 0xd8, 0xff])) return { tipo: 'jpeg', ...dimensoesJpeg(buf) };
  if (ascii(buf, 0, 4) === 'RIFF' && ascii(buf, 8, 12) === 'WEBP') {
    return { tipo: 'webp', ...dimensoesWebp(buf) };
  }
  if (ascii(buf, 0, 6) === 'GIF87a' || ascii(buf, 0, 6) === 'GIF89a') {
    return { tipo: 'gif', ...dimensoesGif(buf) };
  }
  if (ascii(buf, 0, 5) === '%PDF-') return { tipo: 'pdf' };
  if (comecaCom(buf, [0x50, 0x4b, 0x03, 0x04])) {
    const zip = inspecionarZip(buf);
    if (zip.erro) throw erro(415, zip.erro);
    return { tipo: zip.tipo, entradas: zip.entradas, descompactado: zip.descompactado };
  }
  if (comecaCom(buf, OLE)) {
    // DOC ou XLS legado: distingue pelo nome do stream principal no OLE.
    const texto = buf.toString('latin1');
    const utf16 = s => [...s].map(c => c + '\0').join('');
    if (texto.includes(utf16('_VBA_PROJECT')) || texto.includes(utf16('Macros'))) {
      throw erro(415, 'Arquivo Office legado com macro não é aceito.');
    }
    if (texto.includes(utf16('WordDocument'))) return { tipo: 'doc' };
    if (texto.includes(utf16('Workbook')) || texto.includes(utf16('Book'))) return { tipo: 'xls' };
    throw erro(415, 'Arquivo Office legado não reconhecido (esperado Word ou Excel).');
  }
  // JSON (backup gerado pelo CRM) ou texto puro (teste): sem '<' inicial
  // (já barrado acima) e sem bytes de controle além de \t\r\n.
  const texto = buf.toString('utf8');
  const aparado = texto.replace(/^﻿/, '').trimStart();
  if (aparado.startsWith('{') || aparado.startsWith('[')) {
    try {
      const parsed = JSON.parse(texto);
      if (parsed && typeof parsed === 'object') return { tipo: 'json' };
    } catch { /* cai para texto/inválido abaixo */ }
    throw erro(415, 'JSON inválido.');
  }
  // eslint-disable-next-line no-control-regex
  if (!/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(texto)) return { tipo: 'texto' };
  throw erro(415, 'Tipo de arquivo não permitido.');
}

// Valida o buffer para um kind. Retorna metadados com o Content-Type e a
// extensão DEFINIDOS PELO SERVIDOR. Lança erro com statusCode.
function validarUpload(kindNome, buf, declaredContentType = '') {
  const kind = KINDS[kindNome];
  if (!kind) throw erro(400, 'Tipo de envio inválido.');
  if (!Buffer.isBuffer(buf) || buf.length === 0) throw erro(400, 'Arquivo vazio.');
  if (buf.length > kind.maxBytes) {
    throw erro(413, kindNome === 'teste'
      ? 'Arquivo de teste grande demais.'
      : 'O arquivo excede o limite de 4,5 MB do upload da Vercel.');
  }
  const detectado = detectarTipo(buf, declaredContentType);
  if (!kind.tipos.has(detectado.tipo)) {
    throw erro(415, 'Tipo de arquivo não permitido para este envio.');
  }
  if (temDadoAnexado(detectado.tipo, buf)) {
    throw erro(415, 'Arquivo com conteúdo anexado após o fim do formato não é aceito. Reexporte o arquivo e tente de novo.');
  }
  if (TIPOS[detectado.tipo].imagem) {
    const { largura, altura } = detectado;
    if (!largura || !altura) throw erro(415, 'Imagem inválida ou truncada.');
    if (largura > kind.maxDimensao || altura > kind.maxDimensao || largura * altura > kind.maxPixels) {
      throw erro(413, 'Imagem grande demais (dimensões acima do limite). Reduza a imagem e tente de novo.');
    }
  }
  if (detectado.tipo === 'json' && kindNome === 'backup') {
    const parsed = JSON.parse(buf.toString('utf8'));
    if (!parsed.meta || !parsed.dados || typeof parsed.dados !== 'object') {
      throw erro(415, 'Backup inválido (esperado JSON do CRM com meta e dados).');
    }
  }
  return {
    tipo: detectado.tipo,
    contentType: TIPOS[detectado.tipo].contentType,
    ext: TIPOS[detectado.tipo].ext,
    imagem: !!TIPOS[detectado.tipo].imagem,
    largura: detectado.largura || null,
    altura: detectado.altura || null,
    size: buf.length,
  };
}

// Nome seguro com extensão FORÇADA pelo tipo detectado (a do cliente some).
function nomeSeguroComExt(filename, ext) {
  const base = String(filename || 'arquivo')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .replace(/\.[a-zA-Z0-9]{1,10}$/, '')
    .replace(/^\.+/, '')
    .slice(-100) || 'arquivo';
  return `${base}.${ext}`;
}

// Headers de download: tipo detectado nos bytes (legado forjado não vaza),
// inline só para imagem raster; resto attachment + CSP sandbox + nosniff.
function headersDownload(buf, pathname) {
  let detectado = null;
  try { detectado = detectarTipo(buf); } catch { detectado = null; }
  const info = detectado ? TIPOS[detectado.tipo] : null;
  const nome = nomeSeguroComExt(String(pathname || 'arquivo').split('/').pop(), info ? info.ext : 'bin');
  const inline = !!(info && info.imagem);
  return {
    'Content-Type': info ? info.contentType : 'application/octet-stream',
    'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="${nome}"`,
    'Content-Length': String(buf.length),
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'Cross-Origin-Resource-Policy': 'same-origin',
  };
}

export {
  MAX_FILE_SIZE, KINDS, TIPOS,
  detectarTipo, validarUpload, nomeSeguroComExt, headersDownload, inspecionarZip,
};
