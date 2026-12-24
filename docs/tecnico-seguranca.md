# Técnico e Segurança (Etapa 5, itens 51–60) — 23/12/2026

Aba **Técnico e Segurança** (`/tecnico-seguranca`), módulo
`modules/crm-360-tecnico-seguranca.js`, servidor
`lib/tecnico-seguranca.js` via `/api/tecnico-seguranca`
(rewrite para `api/meta-alerts`, limite de funções do Hobby).
Coleções somente servidor: `tecnico_sessoes`, `tecnico_prefs`,
`tecnico_fila`, `tecnico_backup_testes` (regras `read/write: false`
— publicar `firebase/firestore.rules` junto, como nas etapas
anteriores). Isolamento por papel em tudo; vendedor só os seus;
pendente nada; MFA continua opcional; nada de Portais.

## 51. PWA + push de lead novo
- `manifest.json` completo (ícones any/maskable, atalhos Dashboard/
  Leads/Técnico, `start_url /dashboard`), meta Apple/mobile no HTML,
  botão **Instalar app neste aparelho** (`beforeinstallprompt`) e
  instruções Android/iPhone na tela.
- Push reaproveita `modules/crm-push.js` + `lib/push.js` (já prontos,
  desativados sem VAPID). **Passo manual exato do Leonardo** em
  `docs/push-mobile.md`: gerar VAPID fora do chat, variáveis na
  Vercel (`VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` só lá,
  `VAPID_SUBJECT`, `PUSH_ENABLED=true`), `npm install web-push`,
  chave pública na meta `crm-push-vapid`, deploy aprovado e ativar
  no aparelho. Sem isso, o botão explica e nenhum push sai.

## 52. Offline com sincronização
- Service worker: navegação rede-primeiro online (HTML novo sempre),
  shell em cache só como fallback offline; estáticos
  stale-while-revalidate. Firestore já tinha persistência.
- Fichas recentes (nome/status/telefone mascarado, sem CPF) guardadas
  no aparelho para leitura offline.
- Nota/status offline entram em fila local com chave de
  idempotência; ao voltar a internet (evento `online`/botão) vão
  para `POST /api/tecnico-seguranca?op=fila-aplicar`, que marca a
  chave antes de aplicar — reenvio não duplica. Indicador no topo:
  Online / Offline / pendente(s).

## 53. Importar CSV/Excel
- Arquivo `.csv`, `.xlsx` ou `.xls` (SheetJS já carregado), mapear
  colunas (auto-mapeamento + ajuste), prévia novo/duplicado por
  telefone/erro **antes** de gravar, telefones mascarados na prévia.
- Origem (SM1/OF1/LEAD1/SITE1/RMKT1/NT1/trafego-pago) e campanha
  obrigatórias — CRM só tráfego pago. `vendas-form` só com
  confirmação expressa de marcação clara, etiqueta
  “Vendas-form (fora do tráfego pago)” e `foraTrafegoPago: true`.
- Servidor reclassifica (não confia na prévia), grava leads do
  responsável que importou, registra `import_jobs` + auditoria.
  **Desfazer** manda os criados para a lixeira (restaurável 30 dias).

## 54. Google Agenda/Gmail na ficha
- Sem OAuth novo e sem senha: retorno vira tarefa no CRM + link do
  Google Agenda + arquivo `.ics`; Gmail abre com o e-mail do cliente
  e o registro vai para a timeline (`historicoAcoes`) só daquela
  ficha. Seção também na ficha do lead.
- **Para OAuth completo (opcional, passo do Leonardo):** Google Cloud
  Console → projeto do CRM → APIs e serviços → Credenciais → Criar
  ID do cliente OAuth (aplicativo da Web) com origem
  `https://crm-recuperacao.vercel.app` e redirect
  `https://crm-recuperacao.vercel.app/api/google-callback`; ativar
  Google Calendar API e Gmail API; na Vercel criar
  `GOOGLE_OAUTH_CLIENT_ID` e `GOOGLE_OAUTH_CLIENT_SECRET` (segredo
  só lá, nunca no chat). O servidor já expõe `google-status` (só
  booleanos) e a tela mostra o estado. A troca de token/leitura de
  e-mails só deve ser ligada depois disso, com consentimento dele.

## 55. Velocidade
- Debounce (busca já tinha; utilitário testado), cache LRU de busca,
  paginação (25/página já existia) e janela virtual para listas
  longas (1.000 linhas → ~20 renderizadas), `preconnect` para CDN/
  gstatic, scripts pesados em `defer`, SW com cache de estáticos.
- A tela mostra tempo de carga medido e registros no escopo.
  Medição local (Node, render de linhas): ver relatório da etapa.

## 56. Central de notificações por urgência
- Agrupa alta/média/baixa (retorno vencido, tarefa vencida, nota
  baixa e inadimplência = alta; lead novo/proposta aberta/novo
  dispositivo = média), marcar lida (reaproveita o sino existente) e
  silenciar por tipo com preferência salva no servidor
  (`tecnico_prefs/{uid}`).

## 57. Sessões/dispositivos
- Cada aparelho registra sessão (`tecnico_sessoes`, só servidor);
  novo dispositivo gera aviso na tela + auditoria
  `SESSAO_NOVO_DISPOSITIVO`. Listar e **derrubar** outra sessão
  (cai no próximo acesso com `sessao_revogada`). A sessão atual não
  pode ser derrubada por esta tela — ninguém se tranca fora. Gerente
  pode listar/derrubar sessões de outra pessoa via API (`?uid=`).
  MFA opcional, sem mudança.

## 58. Lixeira 30 dias
- Excluir já mandava para a lixeira (servidor). Agora a aba lista
  com dias restantes e restaurar em um clique; expurgo do gerente
  apaga só o que passou de 30 dias (`lixeira-expurgo`), auditado.
  Vendedor vê só o que excluiu; gerente vê a organização.

## 59. Teste de restauração do backup Drive
- Gerente baixa o JSON da pasta **Backups CRM** no Drive e seleciona
  na tela: `backup-teste` restaura em ambiente isolado em memória
  (dry-run), confere contagens/ids/checksum e grava só o relatório
  em `tecnico_backup_testes` + auditoria. Base real não é tocada.
  Retenção do backup: 30 dias (Drive) / Blob conforme
  `docs/BACKUP-CRM.md`.

## 60. Mascaramento CPF/telefone por papel
- Gerente vê completo; supervisor mascarado (gerente pode liberar
  completo); vendedor mascarado com **revelar auditado** quando
  permitido (gerente liga/desliga); pendente nada.
- Aplicado nas tabelas de clientes (CPF) e leads (telefone), na
  prévia de importação, nas fichas offline e nas exportações CSV.
  Revelar passa pelo servidor com escopo do registro + auditoria
  `REVELAR_DADO` (sem gravar o valor revelado na auditoria).
