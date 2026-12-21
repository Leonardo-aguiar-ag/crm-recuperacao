# Segurança de upload — CRM Recupera AI

Revisão de 20/12/2026. Regra central: **o tipo real vem dos bytes**
(magic bytes em `lib/upload-security.js`), nunca do `Content-Type` nem
da extensão declarados pelo cliente. O servidor define o Content-Type
gravado/servido e força a extensão do nome. SVG de usuário nunca é
guardado nem servido como SVG.

## Auditoria: onde há upload de verdade

| Fluxo | Onde | Antes | Agora |
|---|---|---|---|
| Foto de perfil/avatar | `index.html` → `POST /api/blob-upload?kind=foto` | `accept="image/*"`, tipo declarado conferido no cliente; servidor confiava no Content-Type | Canvas recria a imagem (máx. 1024px; SVG/GIF viram PNG/JPEG) antes de enviar; servidor valida magic bytes, dimensões (≤4096, ≤16MP) e dado anexado |
| Anexo de cliente (documento) | `index.html` → `kind=anexo` | Extensão no cliente; servidor confiava no Content-Type | Imagem recriada via canvas (máx. 2560px); PDF/Office validados por magic bytes no servidor; DOCX/XLSX com contêiner ZIP inspecionado |
| Backup manual p/ Blob | `salvarBackupStorage` → `kind=backup` | JSON gerado pelo próprio CRM | Servidor exige JSON válido com `meta`+`dados` |
| Teste de Storage | `modules/crm-tags.js` → `kind=teste` | `text/plain` declarado | Texto puro validado, teto 64KB, HTML/SVG recusado |
| Importação CSV de leads | `index.html` (só cliente → Firestore) | 10MB, 50 mil linhas, MIME/extensão | Sem mudança de fluxo; exportações já neutralizam fórmula (`_csvCelula`/`_csvSafe`). Não há importação XLSX — XLSX é só exportação gerada |
| Restaurar backup (JSON) | `importBackup` (só cliente → Firestore) | Sem teto de tamanho | Teto 25MB e 100 mil registros; allowlist de coleções e `userId` forçado já existiam |
| Logo/site-config/proposta | — | Sem upload: logo é arquivo do repo (`logo-nd-hv.svg`, não mexer), site-config é só texto/banner, proposta é HTML gerado e sanitizado no servidor | Não aplicável |

## Servidor (`api/blob-upload.js` + `lib/upload-security.js`)

- Autenticação de dono/membro ativo + BotID; Blob privado. Membro ativo
  não é barrado por falso positivo do BotID (Brave Shields); sem prova
  de membro ativo, o anti-robô barra antes de qualquer arquivo.
- Teto de tamanho no `Content-Length` **antes de ler**, durante a
  leitura (streaming com cap) e timeout de 30s; corpo truncado recusa.
  Tetos: 4,5MB (anexo/foto/backup — limite da Vercel), 64KB (teste).
- `image/svg+xml` declarado **sempre** 415; bytes SVG/XML/HTML sempre
  415, mesmo disfarçados de PNG.
- Imagens PNG/JPEG/WebP/GIF: magic bytes + dimensões pelo cabeçalho
  (anexo ≤12000px/50MP; foto ≤4096px/16MP — decompression bomb) +
  recusa de dado após o fim do formato (IEND/EOI/trailer GIF/RIFF
  exato/%%EOF) — poliglota com script anexado não entra.
- DOCX/XLSX: ZIP inspecionado sem extrair — máx. 2.000 entradas, 50MB
  descompactado, razão de compressão ≤200 (zip bomb), nome com
  traversal/absoluto recusa, criptografado recusa, exige
  `[Content_Types].xml` + `word/` ou `xl/`, macro (`vbaProject.bin`,
  `macroEnabled`) recusa. ZIP genérico não entra.
- DOC/XLS legado: magic OLE + stream `WordDocument`/`Workbook`;
  `_VBA_PROJECT`/`Macros` recusa.
- PDF: magic + `%%EOF` sem dado anexado. Conteúdo ativo interno
  (JavaScript de formulário) não é removido — a proteção é servir
  como attachment com CSP sandbox (abaixo); documento assinado não quebra.

## Cliente (`index.html`: `recriarImagemRaster`)

Toda imagem (foto e anexo) é decodificada e **recriada a partir dos
pixels** via canvas, com limite de entrada (15MB, ≤12000px/50MP) e de
saída (4,5MB). Isso limpa metadados (EXIF) e qualquer poliglota, e
converte SVG/GIF em PNG (JPEG quando a origem é JPEG/WebP ou o PNG
estoura o teto). SVG carregado via `<img>` não executa script nem
busca recurso externo. **Sem dependência nova**: `sharp` foi avaliado
e descartado (binário nativo pesado, risco no deploy Vercel); o limite
assumido é que um cliente adulterado pode enviar imagem raster válida
sem passar pelo canvas — por isso o servidor valida tudo de novo e o
download nunca serve tipo executável.

## Download (`api/blob-download.js`)

- Só dono, prefixo do próprio uid (inalterado), teto 16MB.
- Content-Type **redetectado dos bytes** — o gravado é ignorado, então
  arquivo legado com tipo forjado não vaza; SVG/HTML legado sai como
  `application/octet-stream`.
- Inline só para imagem raster; PDF/Office/JSON/texto vão como
  `attachment` com nome sanitizado e extensão forçada.
- `X-Content-Type-Options: nosniff`,
  `Content-Security-Policy: default-src 'none'; sandbox`,
  `Cache-Control: private, no-store`,
  `Cross-Origin-Resource-Policy: same-origin`.

## Domínio separado

Não separado agora, de propósito: o Blob é **privado** e só é servido
pela rota autenticada do CRM (o cliente busca com Bearer e abre via
`blob:` URL), então não há URL pública de arquivo de usuário na origem
do CRM para isolar. Separar exigiria domínio/subdomínio novo + cookie/
assinatura própria e quebraria o fluxo atual sem ganho enquanto o
acesso for dono-único autenticado. Reavaliar se um dia anexo for
compartilhado com cliente final por link.

## Dependências de parsing

Servidor: nenhuma lib de parsing de arquivo (`@vercel/blob`, `botid`,
`jose` — versões no `package-lock.json`). `npm audit` não rodou neste
ambiente (registry bloqueado por policy, 403) — rodar local/CI.
Cliente (CDN, só exportação): `xlsx@0.18.5` e `jszip@3.10.1` geram
arquivo, não parseiam upload; ainda assim vale atualizar o SheetJS
quando houver janela (versão antiga), sem urgência de upload.
