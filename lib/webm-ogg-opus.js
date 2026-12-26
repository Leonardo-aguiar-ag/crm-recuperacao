// Remux WebM/Opus (gravacao do navegador Brave/Chrome) -> Ogg/Opus
// (formato de mensagem de voz do WhatsApp), sem re-encodar: extrai os
// pacotes Opus dos SimpleBlocks do EBML e os reembrulha em paginas Ogg.

const MASTER = new Set([
  0x1a45dfa3, // EBML
  0x18538067, // Segment
  0x114d9b74, // SeekHead
  0x1549a966, // Info
  0x1654ae6b, // Tracks
  0xae,       // TrackEntry
  0xe0,       // Video
  0xe1,       // Audio
  0x1f43b675, // Cluster
  0xa0,       // BlockGroup
  0x1c53bb6b, // Cues
  0x1254c367, // Tags
  0x1043a770, // Chapters
  0x1941a469, // Attachments
]);

function lerVint(buf, pos, manterMarcador) {
  if (pos >= buf.length) return null;
  const primeiro = buf[pos];
  if (!primeiro) return null;
  let len = 1;
  let mascara = 0x80;
  while (len <= 8 && !(primeiro & mascara)) { len++; mascara >>= 1; }
  if (len > 8 || pos + len > buf.length) return null;
  let valor = manterMarcador ? primeiro : (primeiro & (mascara - 1));
  for (let i = 1; i < len; i++) valor = valor * 256 + buf[pos + i];
  const desconhecido = !manterMarcador && valor === Math.pow(2, 7 * len) - 1;
  return { valor, len, desconhecido };
}

function pacotesDoBloco(buf, inicio, fim) {
  // SimpleBlock/Block: track (vint), timecode int16, flags, [lacing], frames
  const track = lerVint(buf, inicio, false);
  if (!track) return [];
  let p = inicio + track.len + 2;
  if (p >= fim) return [];
  const flags = buf[p++];
  const lacing = (flags >> 1) & 0x03;
  if (!lacing) return [buf.subarray(p, fim)];
  if (p >= fim) return [];
  const n = buf[p++] + 1;
  const tamanhos = [];
  if (lacing === 1) { // Xiph
    for (let i = 0; i < n - 1; i++) {
      let t = 0;
      while (p < fim) { const b = buf[p++]; t += b; if (b < 255) break; }
      tamanhos.push(t);
    }
  } else if (lacing === 2) { // fixed
    const t = Math.floor((fim - p) / n);
    for (let i = 0; i < n - 1; i++) tamanhos.push(t);
  } else { // EBML lacing
    const primeiro = lerVint(buf, p, false);
    if (!primeiro) return [];
    p += primeiro.len;
    tamanhos.push(primeiro.valor);
    let anterior = primeiro.valor;
    for (let i = 1; i < n - 1; i++) {
      const v = lerVint(buf, p, false);
      if (!v) return [];
      p += v.len;
      const bias = Math.pow(2, 7 * v.len - 1) - 1;
      anterior = anterior + (v.valor - bias);
      tamanhos.push(anterior);
    }
  }
  const pacotes = [];
  for (const t of tamanhos) {
    pacotes.push(buf.subarray(p, Math.min(p + t, fim)));
    p += t;
  }
  if (p < fim) pacotes.push(buf.subarray(p, fim));
  return pacotes.filter(x => x.length);
}

function coletar(buf, inicio, fim, saida) {
  let p = inicio;
  while (p < fim) {
    const id = lerVint(buf, p, true);
    if (!id) break;
    p += id.len;
    const tamanho = lerVint(buf, p, false);
    if (!tamanho) break;
    p += tamanho.len;
    const dadosFim = tamanho.desconhecido ? fim : Math.min(p + tamanho.valor, fim);
    if (id.valor === 0xa3 || id.valor === 0xa1) { // SimpleBlock / Block
      for (const pkt of pacotesDoBloco(buf, p, dadosFim)) saida.pacotes.push(Buffer.from(pkt));
    } else if (id.valor === 0x63a2) { // CodecPrivate = OpusHead
      saida.opusHead = Buffer.from(buf.subarray(p, dadosFim));
    } else if (id.valor === 0x86) { // CodecID
      saida.codec = buf.subarray(p, dadosFim).toString('ascii');
    } else if (MASTER.has(id.valor)) {
      coletar(buf, p, dadosFim, saida);
    }
    if (tamanho.desconhecido && !MASTER.has(id.valor)) break;
    p = dadosFim;
  }
}

// Duracao de um pacote Opus em amostras a 48 kHz, pelo byte TOC.
export function amostrasPacoteOpus(pkt) {
  if (!pkt || !pkt.length) return 960;
  const toc = pkt[0];
  const config = toc >> 3;
  const codigo = toc & 0x03;
  let quadros = 1;
  if (codigo === 1 || codigo === 2) quadros = 2;
  else if (codigo === 3 && pkt.length > 1) quadros = pkt[1] & 0x3f;
  let ms;
  if (config < 12) ms = [10, 20, 40, 60][config % 4];        // SILK
  else if (config < 16) ms = [10, 20][config % 2];           // Hybrid
  else ms = [2.5, 5, 10, 20][config % 4];                    // CELT
  return Math.round(ms * 48) * Math.max(1, quadros);
}

const CRC_TABELA = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let r = i << 24;
    for (let j = 0; j < 8; j++) r = (r & 0x80000000) ? ((r << 1) ^ 0x04c11db7) : (r << 1);
    t[i] = r >>> 0;
  }
  return t;
})();

function crcOgg(buf) {
  let crc = 0;
  for (let i = 0; i < buf.length; i++) {
    crc = (((crc << 8) >>> 0) ^ CRC_TABELA[((crc >>> 24) ^ buf[i]) & 0xff]) >>> 0;
  }
  return crc;
}

function paginaOgg(pacotes, granule, seq, tipo, serial) {
  const segmentos = [];
  let total = 0;
  for (const pkt of pacotes) {
    total += pkt.length;
    let resto = pkt.length;
    while (resto >= 255) { segmentos.push(255); resto -= 255; }
    segmentos.push(resto);
  }
  const cab = Buffer.alloc(27 + segmentos.length);
  cab.write('OggS', 0, 'ascii');
  cab[4] = 0;            // versao
  cab[5] = tipo;         // 2=BOS, 4=EOS
  cab.writeBigInt64LE(BigInt(granule), 6);
  cab.writeUInt32LE(serial, 14);
  cab.writeUInt32LE(seq, 18);
  cab.writeUInt32LE(0, 22); // CRC, preenchido depois
  cab[26] = segmentos.length;
  segmentos.forEach((s, i) => { cab[27 + i] = s; });
  const pagina = Buffer.concat([cab, ...pacotes], cab.length + total);
  pagina.writeUInt32LE(crcOgg(pagina), 22);
  return pagina;
}

export function webmParaOggOpus(entrada) {
  const buf = Buffer.isBuffer(entrada) ? entrada : Buffer.from(entrada);
  const saida = { pacotes: [], opusHead: null, codec: '' };
  coletar(buf, 0, buf.length, saida);
  if (!saida.pacotes.length) throw new Error('WebM sem pacotes de áudio Opus.');
  if (saida.codec && saida.codec !== 'A_OPUS') throw new Error('WebM não é Opus (' + saida.codec + ').');
  let head = saida.opusHead;
  if (!head || head.subarray(0, 8).toString('ascii') !== 'OpusHead') {
    head = Buffer.alloc(19);
    head.write('OpusHead', 0, 'ascii');
    head[8] = 1;       // versao
    head[9] = 1;       // canais
    head.writeUInt16LE(312, 10); // pre-skip
    head.writeUInt32LE(48000, 12);
    head.writeInt16LE(0, 16);
    head[18] = 0;
  }
  // Tags vazias: metadado extra no ogg faz o WhatsApp (Android/iOS)
  // recusar/não carregar a voz; nativo do WhatsApp não traz vendor.
  const tags = Buffer.concat([
    Buffer.from('OpusTags', 'ascii'),
    Buffer.alloc(4), // vendor vazio
    Buffer.alloc(4), // zero comentários
  ]);
  const preSkip = head.length >= 12 ? head.readUInt16LE(10) : 0;
  const serial = 0x4d5741; // 'MWA'
  const paginas = [paginaOgg([head], 0, 0, 2, serial), paginaOgg([tags], 0, 1, 0, serial)];
  let seq = 2;
  let granule = 0;
  let grupo = [];
  let bytesGrupo = 0;
  const fechar = (ultima) => {
    if (!grupo.length) return;
    // Granule = amostras decodificadas menos o pre-skip; é dele que o
    // WhatsApp tira a duração da voz. Sem descontar, duração errada.
    paginas.push(paginaOgg(grupo, Math.max(0, granule - preSkip), seq++, ultima ? 4 : 0, serial));
    grupo = []; bytesGrupo = 0;
  };
  saida.pacotes.forEach((pkt, i) => {
    granule += amostrasPacoteOpus(pkt);
    grupo.push(pkt);
    bytesGrupo += pkt.length;
    const ultima = i === saida.pacotes.length - 1;
    if (ultima || grupo.length >= 50 || bytesGrupo >= 60000) fechar(ultima);
  });
  return Buffer.concat(paginas);
}
