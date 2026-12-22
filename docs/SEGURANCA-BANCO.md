# Segurança do banco (Firestore) — CRM Recupera AI

Revisão de 22/12/2026 (pacote 1–11, item 1; modelo de equipe de
21/12/2026). Princípios que não mudam:

- **Equipe com isolamento**: `organizationId` = uid do Leonardo
  (gerente). Papéis gerente/supervisor/vendedor ativos leem só o escopo
  deles (gerente: a org; supervisor: equipe dele + próprios; vendedor:
  atribuídos a ele). Pendente/bloqueado/recusado/sem perfil só enxergam
  o próprio perfil. Registro de outra organização nunca vaza, mesmo com
  `responsavelId` igual.
- **Cadastro fechado**: `usuarios` não pode ser criado pelo cliente
  (`allow create: if false`); conta Google/e-mail sem perfil prévio não lê
  nem escreve nada.
- **App Check em monitoramento** (decisão 15/12/2026): as regras não exigem
  token, para não trancar o dono no Brave/celular. A proteção é o
  isolamento por papel acima.
- **Código do autenticador opcional** (decisão 17/12/2026): nenhuma regra
  exige segundo fator.
- **Listagem sempre com `where('userId','==',uid)`**: regras não são
  filtro — a consulta precisa provar a regra. Regra de leitura depende só
  de `userId` (+ perfil); exigir também `organizationId` negava a consulta
  inteira e derrubava as cargas do dashboard (causa corrigida em
  17/12/2026, ver `test/firestore-cargas.test.js` e
  `test/emulator-security.test.js`).

## Coleção → quem lê/escreve

| Coleção | Cliente (dono logado) | Servidor (`/api/*`, service account) |
|---|---|---|
| `clients`, `leads`, `tarefas` | Escopo por papel (gerente org; supervisor equipe; vendedor atribuídos); não-gerente não reatribui nem muda `userId`/`organizationId` | API de equipe valida o mesmo escopo; duplicados/origem só gerente |
| `statuses`, `leadStatuses`, `pracas`, `administradoras`, `acomodacoes`, `coparticipacoes`, `modalidades`, `fontesVenda` | Membro ativo lê (`userId == org`); só gerente escreve | — |
| `pessoas` | Gerente e supervisor leem; só gerente escreve | — |
| `filtrosSalvos`, `notificacoes` | Só os próprios (`userId == uid`) | — |
| `lixeira`, `csv_mappings` | Próprio ou gerente da org (allowlist do match genérico) | Lixeira/mescla pela API de equipe |
| `configuracoes` (`{uid}_metas`, `{uid}_etiquetas`, `{uid}_whatsapps_atendimento`) | Idem; `get` de documento ainda inexistente do próprio prefixo responde "não existe" | Backup lê com `where userId` |
| `usuarios` | Lê/edita só o próprio perfil (gerente lista membros da org); `role`/`status`/`organizationId`/`supervisorId` imutáveis pelo cliente; `fotoDataUrl` só imagem base64 até ~200 KB; criar/apagar proibido | Backup lê o perfil do dono; restauração mescla sem tocar `role`/`organizationId` |
| `audit_events` | Cria o próprio evento (campos limitados); lê os próprios; nunca altera/apaga | — |
| `import_jobs` | Dono lê/cria/atualiza; registros antigos só com `user_id` continuam legíveis pelo dono | — |
| `login_tentativas` | Lê só os próprios (`ownerUid == uid`); nunca escreve | `api/login-seguranca` escreve (hashes, sem senha/e-mail/IP crus) |
| `propostas`, `propostas_publicas`, `propostas_migracao` | **Nada** (`read, write: if false`) | `api/propostas` (dono lista; cliente público só com token) |
| `site_config`, `site_meta`, `site_events_raw`, `site_events_daily`, `site_config_history` | **Nada** (`read, write: if false`) | `api/site-admin`, `api/site-config`, `api/site-event`, backup |
| `config`, `globalTags` (legado) | **Nada** (`read, write: if false`) | — |
| `equipe_convites`, `equipe_config`, `duplicados_snapshots` | **Nada** (`read, write: if false`) | API de equipe (convites, rodízio, snapshot pré-mescla) |
| Qualquer outra coleção | **Negada**: o match genérico é allowlist (`lixeira`, `csv_mappings`); coleção nova nasce fechada | — |

## Backup e restauração

- **Automático (servidor)**: `lib/backup-crm.js` coleta as coleções do dono
  (`where userId == dono`) + documentos do painel, grava no Vercel Blob
  privado (`backups/{uid}/auto/`, retenção 14 diários + 4 semanais) e
  registra status em `site_meta/backup_status` (só contagens/tamanho).
- **Exportação para o Drive do dono**: `GET /api/backup-crm?action=export`
  (autenticação de dono/segredo de servidor; campos que parecem segredo são
  removidos por `lib/backup-export.js`).
- **Manual pelo painel**: Exportar backup baixa JSON `{meta, dados}` com as
  mesmas coleções do dono (inclui `csv_mappings`); backup automático do
  navegador a cada 6h para o Blob privado.
- **Restauração**: `restoreBackupData` (servidor) e Importar backup
  (painel) só escrevem coleções do dono (allowlist), forçam
  `userId == dono` e não restauram `role`/`organizationId` nem estado
  operacional (`backup_status`, dedupe de alertas). `dryRun` valida o JSON
  e conta sem gravar — coberto por `test/alertas-backup.test.js`
  (dry-run + restauração real contra banco fake). Restauração em produção
  só com ordem do Leonardo.

## Publicar as regras

O arquivo `firebase/firestore.rules` no repositório **não** se publica
sozinho com o deploy da Vercel. Em 22/12/2026 ele provavelmente difere
do Console: a publicação das regras de equipe seguia pendente e este
pacote ainda ajustou allowlist genérica, `fotoDataUrl` e
`duplicados_snapshots`. Publicar é passo manual do Leonardo. Depois de alterar, publicar no Firebase
(console → Firestore → Regras → colar o arquivo → Publicar, ou
`firebase deploy --only firestore:rules` logado na conta do projeto
`crm-recuperacao`) e só então testar o painel logado: dashboard deve
carregar sem o aviso de cargas falhando, no Brave e no celular.
