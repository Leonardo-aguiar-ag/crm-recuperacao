# Backup automático do CRM

Exportação automática diária dos dados do dono para o **Vercel Blob privado**
(o mesmo dos anexos; sem Firebase Storage/Blaze). Somente o dono; nenhuma
resposta ou log traz dado pessoal — só contagens, tamanho e datas.

## Agendamento

Cron da Vercel em `vercel.json`: todo dia às **06:00 UTC (03:00 em
Fortaleza)** chama `GET /api/backup-crm?action=run`. A Vercel manda
`Authorization: Bearer $CRON_SECRET` automaticamente quando a variável
`CRON_SECRET` existe no projeto.

## Endpoint

```
GET  /api/backup-crm?action=run     executa o backup (cron)
POST /api/backup-crm                executa o backup (manual/agente)
GET  /api/backup-crm?action=status  última execução/sucesso/erro
```

Autenticação: `CRON_SECRET` (Bearer, padrão do cron da Vercel) ou
`CRM_BACKUP_SECRET` (header `x-crm-secret`), **fail-closed** sem variável;
ou dono logado + App Check. Sem credencial válida: `401`.

O status também fica gravado em `site_meta/backup_status` (só servidor):
`lastRunAt`, `lastSuccessAt`, `lastErrorAt`, `lastError` (só o código do
erro), contagens por coleção, tamanho em bytes e retenção aplicada.

## O que entra

Formato compatível com o backup manual do painel (`{meta, dados}`), mais a
seção `painel`:

- `dados`: coleções do dono (`userId` = dono) — `clients`, `leads`,
  `tarefas`, `pessoas`, `statuses`, `leadStatuses`, `pracas`,
  `administradoras`, `acomodacoes`, `coparticipacoes`, `modalidades`,
  `fontesVenda`, `filtrosSalvos`, `configuracoes`, `lixeira`,
  `csv_mappings` — e o perfil `usuarios/{dono}`. Propostas/vendas são os
  registros de `clients`/`leads` com seus status.
- `painel`: `site_config/published`, `site_config/draft`,
  `site_meta/events`, `site_meta/meta_alerts` (limiares dos alertas) e o
  histórico `site_config_history` (últimas 100 versões).

Arquivos no Blob privado: `backups/{uid}/auto/diario-AAAA-MM-DD.json` e, às
segundas-feiras, também `semanal-AAAA-MM-DD.json`.

## Retenção

Últimos **14 diários + 4 semanais** dentro de `backups/{uid}/auto/`; os
excedentes são apagados do Blob a cada execução. Backups manuais do painel
(fora de `auto/`) nunca são tocados.

## Como restaurar

Só com ordem do Leonardo. Dois caminhos:

1. **Dados do dono (clientes/leads/tarefas/...)**: baixar o arquivo do Blob
   (painel do CRM logado como dono, via `/api/blob-download`) e usar
   **Importar Backup** no CRM — o formato é o mesmo do backup manual.
   Sobrescreve registros com os mesmos IDs.
2. **Restauração completa (inclui painel/limiares)**: função
   `restoreBackupData(backup, { db, ownerUid, dryRun })` de
   `lib/backup-crm.js`, executada no servidor com a service account.
   Rodar primeiro com `dryRun: true` (só conta, não grava), conferir as
   contagens e só então gravar. Ela força `userId` do dono, **não** altera
   `role`/`organizationId` do perfil e não restaura `backup_status` nem o
   dedupe de alertas (estado operacional atual prevalece).

A restauração é testada com fakes em `test/alertas-backup.test.js`
(dry-run, gravação por id, preservação de acesso, formato inválido).

## Variáveis de ambiente (Vercel Production)

| Variável | Para quê |
|---|---|
| `CRON_SECRET` | Segredo do cron da Vercel (novo; gerar um valor longo e aleatório) |
| `CRM_BACKUP_SECRET` | Opcional: segredo alternativo p/ disparo manual/agente |
| `CRM_LEAD_OWNER_UID` | Dono cujos dados entram no backup (já existe) |
| `FIREBASE_SERVICE_ACCOUNT_JSON` | Ler o Firestore no servidor (já existe) |
| `BLOB_READ_WRITE_TOKEN` | Blob privado dos anexos/backups (já existe, criado pela integração Vercel Blob) |

## Exportacao para o Google Drive (17/12/2026)

`GET /api/backup-crm?action=export` com `CRON_SECRET`/`CRM_BACKUP_SECRET`
(x-crm-secret) ou dono logado retorna `{fileName: "crm-backup.json",
exportedAt, backup}` com o mesmo conteudo do backup automatico e qualquer
campo que pareca segredo removido. O agente agendado salva esse JSON no
Google Drive privado do dono atualizando **sempre o mesmo arquivo**
(sem duplicar) e avisa so em falha. Depende de `CRON_SECRET` ou
`CRM_BACKUP_SECRET` na Vercel (Production), criado pelo Leonardo e
guardado no cofre do agente — nunca no chat. O backup diario no Blob
privado (cron 03:00 Fortaleza) continua existindo em paralelo.
