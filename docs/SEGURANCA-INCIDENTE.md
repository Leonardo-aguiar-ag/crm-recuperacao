# Segurança do CRM — sessão, limites, incidente e backup

Pacote de 20/12/2026. Princípios que não mudam (decisões do Leonardo):
**não trancar o dono fora**, MFA é escolha dele (nunca exigido), login no
Brave tem que funcionar, e o fallback quando o Firestore direto recusa
(`permission-denied` → leitura pelo servidor, dono-only) continua como está.

## Como a sessão funciona hoje (auditoria)

- **Não há cookie de sessão próprio** nem sessão no servidor. A sessão é
  só do **Firebase Auth no navegador**: `browserLocalPersistence`
  (IndexedDB do SDK) guarda o refresh token; o ID token dura ~1h e é
  conferido no servidor (`lib/firebase-auth.js`: assinatura JWKS,
  issuer, audiência e expiração). Por isso não existe cookie para
  endurecer com `__Host-`/`HttpOnly` — criar uma sessão própria agora
  seria um passo novo de login com risco de trancar o dono, sem ganho
  sobre o Firebase.
- Nenhum token é gravado em `localStorage` pelo código do CRM (o
  `localStorage` guarda tema, filtros, rascunho e caches de tela — sem
  credencial). Quem persiste a sessão é o SDK do Firebase.
- **Logout** (`auth.signOut()`) apaga a sessão daquele navegador.
- **Invalidar todas as sessões** (suspeita de acesso indevido): no
  Firebase Console → Authentication → usuário do dono → desativar a
  conta ou redefinir a senha invalida os refresh tokens existentes
  (equivalente a revogar tudo); depois reativar e entrar de novo.
  Trocar a senha pelo "esqueci minha senha" também derruba as outras
  sessões. Não há botão no CRM para isso de propósito: é ação rara e
  manual, e um endpoint de revogação seria superfície nova.
- **Regras do Firestore** (`firebase/firestore.rules`, conferidas neste
  pacote): dono-only de verdade — login + perfil pré-existente em
  `usuarios/{uid}` + `userId == uid`; cadastro fechado
  (`usuarios` create `false`); coleções de servidor
  (`propostas*`, `site_*`, `config`, `globalTags`) com
  `read, write: if false` para o cliente; `login_tentativas` só leitura
  do dono. App Check segue em monitoramento e MFA opcional, por decisão
  do dono (ver `docs/SEGURANCA-BANCO.md` e `docs/login-seguranca.md`).

## Limites de tentativas / rate-limit por endpoint

Todos em memória por instância (janela de 1 min, `429` + `Retry-After`),
chave por hash do IP (IP cru nunca é guardado). Tetos folgados para o
uso real; o balde apertado é sempre o de **falha de autenticação**, que
o cliente legítimo não alimenta.

| Endpoint | Quem chama | Limite |
|---|---|---|
| `POST /api/site-lead` | servidor do site (segredo) | 600/min por IP; 30 falhas de segredo/min por IP |
| `POST /api/painel-sync` | Painel Multi-sessão (segredo) | 300/min por IP; 30 falhas/min |
| `POST /api/meta-sale`, `/api/meta-alerts` | dono/cron (token ou segredo) | 30 falhas de auth/min por IP |
| `POST /api/login-seguranca` | tela de login | 40/min por IP + atraso progressivo conta+IP (fail-open, teto 10 min) |
| `GET /api/propostas?token=` e leitura/aceite | cliente com link | por IP e por token (já existia); token de 192 bits, validade 1–90 dias conferida em toda abertura/leitura/aceite |
| `POST /api/site-event` | site público | 60/min por IP+visitante, 240/min por IP (já existia) |
| `GET /api/site-config` | site público (CDN cacheia) | 600/min por IP na origem |

Login de verdade é o Firebase Auth: ele já limita tentativas
(`auth/too-many-requests`) e guarda o hash da senha. O CRM nunca recebe
senha no backend (a API de tentativas recusa payload com campo de
senha) e nenhum bloqueio novo foi criado que possa trancar o dono.

## Validação no servidor (endpoints públicos)

- Corpo com teto de tamanho: site-lead 32 KB, site-event 16 KB,
  proposta pública (leitura/aceite) 8 KB, login-seguranca 4 KB,
  painel-sync 16 KB (já existia). Acima disso: `413`.
- Corpo precisa ser objeto JSON (array/texto solto: `400`).
- site-lead: tipos conferidos (objeto/array em nome/e-mail/CPF/
  WhatsApp é recusado), CPF com dígitos verificadores, e-mail com
  formato, WhatsApp brasileiro (DDD 11–99; 11 dígitos começando com 9),
  consentimento LGPD e honeypot obrigatórios como antes.
- Proposta pública: token só no formato gerado (32–64 chars
  base64url), expiração conferida, aceite com nome completo + CPF
  válido guardado só mascarado + HMAC (nunca CPF puro).

## Headers / CSP

`vercel.json` já tinha CSP, HSTS (2 anos), `X-Frame-Options: DENY`,
`nosniff`, `Referrer-Policy` e `Permissions-Policy`. Este pacote soma:
`Cross-Origin-Opener-Policy: same-origin-allow-popups` (o
`same-origin` puro quebraria a comunicação do popup do Google),
`X-Permitted-Cross-Domain-Policies: none`, CSP com `form-action`,
`manifest-src` e `upgrade-insecure-requests`, e `Permissions-Policy`
negando também payment/usb/serial/bluetooth. Script/frame/connect do
Firebase/Google não foram tocados (o login depende deles; ver teste em
`test/login.test.js`). A página pública da proposta segue com CSP
fechada própria, `noindex`, `no-referrer` e `no-store`.

## Logs e monitoramento

- Rejeições e falhas de auth dos endpoints acima emitem **uma linha
  JSON** nos logs da Vercel via `logSeguranca` (`lib/http-security.js`):
  só `ts`, `evento`, `endpoint`, `status` e `motivo` categórico.
  **Sem dado pessoal**: nada de nome, e-mail, CPF, telefone, token ou
  IP (a allowlist de campos descarta qualquer extra).
- Como olhar: Vercel → projeto `crm-recuperacao` → Logs → filtrar por
  `"tipo":"seguranca"`. Rajada de `auth_falha`/`rate_limit` no mesmo
  endpoint = tentativa de abuso; `payload_rejeitado` repetido em
  site-lead pode ser o site mandando formato novo (conferir antes de
  mexer no limite).
- Tentativas de login também ficam no Firestore
  (`login_tentativas`, hashes, 30 dias) e ações do dono em
  `audit_events` (append-only pelas regras).

## Plano de incidente (suspeita de vazamento/acesso indevido)

1. **Conter**: desativar a conta do dono no Firebase Console
   (Authentication) ou trocar a senha — derruba todas as sessões.
   Se o vazamento for de um segredo de endpoint, girar a variável na
   Vercel (lista abaixo) e redeployar; o valor antigo para de valer
   na hora.
2. **Preservar evidência**: exportar os logs da Vercel do período,
   anotar horários, e não apagar `audit_events`/`login_tentativas`.
3. **Avaliar**: quais dados pessoais podem ter sido acessados
   (clientes/leads têm nome, telefone, e-mail, CPF), quantos titulares,
   e se há risco relevante.
4. **Comunicar**: havendo incidente de segurança com dados pessoais e
   risco relevante, comunicar a **ANPD e os titulares em até 3 dias
   úteis** da ciência (Resolução CD/ANPD nº 15/2024), pelo canal
   oficial da ANPD, com natureza dos dados, titulares afetados,
   medidas tomadas e contato do encarregado/controlador (Leonardo).
   Na dúvida sobre o prazo/risco, registrar a decisão e o porquê.
5. **Recuperar**: reativar a conta, senha nova, conferir MFA (opcional,
   escolha do dono), girar os segredos abaixo, validar login no Brave
   e no celular, e restaurar backup só se houve alteração/apagamento
   de dados (procedimento abaixo).

## Variáveis/segredos para girar manualmente (só nomes)

Gerar valores novos longos (32+ caracteres) e colar direto na Vercel
(Production) e no consumidor correspondente — nunca pelo chat:

- `FIREBASE_SERVICE_ACCOUNT_JSON` (chave da service account; gerar
  nova no Google Cloud e apagar a antiga)
- `CRM_SITE_LEAD_SECRET` (também no servidor do site Hapvida; hoje o
  código aceita 24+, girar já para 32+)
- `PAINEL_SYNC_SECRET` (também no Painel Multi-sessão)
- `CRM_ALERTS_SECRET`, `CRM_BACKUP_SECRET`, `CRON_SECRET`
- `PROPOSTAS_CPF_HMAC_SECRET`, `CRM_LOGIN_HASH_SECRET` (girar muda os
  hashes futuros; aceites/tentativas antigos não são reidentificados)
- `META_ADS_ACCESS_TOKEN`, `META_ADS_ACCESS_TOKEN_2`,
  `META_CAPI_ACCESS_TOKEN` (gerar novos no Meta; o token que um dia
  foi colado no chat precisa estar anulado — confirmar)
- `BLOB_READ_WRITE_TOKEN` (integração Vercel Blob)
- Variáveis antigas de painel administrativo: conferido em 22/12/2026
  que nenhum código as lê (referências removidas). Se ainda existirem
  na Vercel, a remoção é manual do Leonardo — não tocar variáveis vivas.

Não são segredos (não precisa girar): `CRM_LEAD_OWNER_UID`,
`CRM_LEAD_ORGANIZATION_ID`, `FIREBASE_PROJECT_ID`,
`FIREBASE_PROJECT_NUMBER`, `META_AD_ACCOUNT_ID(_2)`, `META_PIXEL_ID`,
`SITE_ADMIN_APP_CHECK`.

## Backup existente e como testar/restaurar

- **Automático diário** no Vercel Blob privado (cron 03:00 Fortaleza,
  retenção 14 diários + 4 semanais) e **exportação para o Google Drive
  privado do dono** pelo agente agendado (mesmo arquivo atualizado).
  Detalhe em `docs/BACKUP-CRM.md`.
- **Testar sem gravar**: `restoreBackupData(..., { dryRun: true })`
  conta os registros e valida o formato (coberto por
  `test/alertas-backup.test.js`); no painel, conferir a data do último
  backup e baixar uma cópia de vez em quando.
- **Restaurar de verdade**: só com ordem do Leonardo — Importar Backup
  no painel (dados do dono) ou `restoreBackupData` no servidor
  (completo, força `userId` do dono, não mexe em `role`/
  `organizationId`). Rodar o dry-run e conferir contagens antes.
