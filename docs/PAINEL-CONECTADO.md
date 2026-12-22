# CRM + Painel Multi-sessão conectados

Lado CRM do pacote (18/12/2026). Sem envio automático a cliente: o CRM só
abre o painel com conversa/texto pronto; o painel só reporta eventos.

## CRM -> Painel (abrir conversa)

Link já usado pelos botões de WhatsApp, agora com a sessão preferida
quando conhecida (último WhatsApp de atendimento daquele lead):

```
painel-multisessao://conversa?phone=5511964778885&text=<urlencoded>&nome=<urlencoded>&prefer=5511934152666
```

- `phone`: telefone do lead, dígitos com DDI 55.
- `text`: mensagem pronta (saudação ou template por etapa) para revisar.
- `nome`: nome do lead (opcional).
- `prefer`: telefone da sessão de atendimento usada da última vez com
  esse lead (campo `ultimoWhatsAppAtendimento` ou localStorage). O
  seletor do painel deve pré-escolher essa sessão se ela existir.

## Painel -> CRM (eventos)

`POST /api/painel-sync` (rewrite para `/api/meta-alerts?action=painel-sync`;
nenhuma função Vercel nova — limite de 12 do Hobby).

Autenticação: header `x-painel-secret` igual à variável de ambiente
`PAINEL_SYNC_SECRET` da Vercel (comparação em tempo constante, mínimo de
32 caracteres, fail-closed sem a variável). O valor é gerado pelo
Leonardo e colado direto na Vercel e no painel — nunca no chat, nunca no
frontend. Sem a variável configurada, o endpoint responde 401 para tudo.

Corpo JSON (máx. 16 KB):

```json
{
  "type": "message_new | label_status | history | followup_due",
  "phone": "5511964778885",
  "name": "Nome do contato",
  "sessionPhone": "5511934152666",
  "sessionLabel": "Clientes",
  "labels": ["Cliente Tráfego pago", "SM1", "Negociação"],
  "campaign": "SM1",
  "status": "Em Negociação",
  "lastMessagePreview": "trecho da última mensagem (truncado em 280 no servidor)",
  "objection": "achou caro",
  "proposalSent": true,
  "ts": "2026-12-18T22:30:00.000Z"
}
```

Comportamento no servidor (`lib/painel-sync.js`):

- Valida telefone brasileiro (lead e sessão); rejeita tipo desconhecido,
  payload grande e qualquer chamada sem o segredo.
- Upsert do lead por telefone na conta do dono (`CRM_LEAD_OWNER_UID`):
  cria se não existe (origem Tráfego Pago, campanha do código/etiqueta
  SM1/OF1/LEAD1/SITE1, ID determinístico `painel_<telefone>`), atualiza
  sem apagar a ficha.
- Status mapeado das etiquetas: Negociação -> Em Negociação, Perfil
  Inválido/Sem interesse -> Perfil Inválido, Convertido -> Convertido,
  Em Atendimento -> Em Atendimento (terminal ganha de etapa aberta).
- `historico` automático (última mensagem/proposta/objeção, cap 100),
  `ultimoWhatsAppAtendimento = sessionPhone`, `ultimaInteracaoEm = ts`,
  `followupDue` (vencido no evento `followup_due`; `ts + 2h30` em
  `message_new` de lead Em Negociação).
- Resposta: `{ ok, leadId, created, status }`. Segredo e preview nunca
  vão para log.

## No CRM (Visão geral / Operação de vendas)

- Funil do dia: novos hoje, Em Atendimento, Em Negociação, Convertido,
  Perfil Inválido, conversão do dia e geral (rotuladas).
- Fila de follow-up: Em Negociação sem atualização/resposta há 2h30+
  (ou `followupDue` vencido), com WhatsApp via painel e templates.
- Retornos hoje/atrasados (`dataRetorno`, editável na ficha e na lista).
- Templates rápidos por etapa (triagem cidade/idades; proposta Smart Up
  total+parcial com placeholders de valor; objeção de preço; fechamento
  total ou parcial) — abrem no painel para revisar.
- Relatório CSV de leads por status/campanha (contagens + linhas).
- Ctrl+K na busca global: ações diretas por lead (WhatsApp pelo painel,
  mudar status, ver ficha/proposta).

## Base central + aba CRM no painel (22/12/2026)

Banco central único: site/quiz, CRM Web e Painel Multi-WhatsApp usam as
mesmas coleções Firestore (`leads`, `clients`, `tarefas`). O painel não
acessa o banco direto: chama `POST /api/painel-crm` (rewrite para
`meta-alerts?action=painel-crm`) com o mesmo `x-painel-secret`
(`PAINEL_SYNC_SECRET`, fail-closed). Ações: `buscar`, `ficha`, `status`,
`nota`, `tarefa`, `criar` (dedupe por telefone). Resposta sem CPF/e-mail.

Regra de criação automática: evento do painel só cria lead novo com
origem comprovada de tráfego pago (código SM1/OF1/LEAD1/SITE1 ou
etiqueta "Cliente Tráfego pago"); sem isso retorna
`sugestaoCadastro:true` e nada é gravado — cadastro manual na aba CRM
do painel, sem inventar origem.

Conserto de quota (22/12/2026): ação `dados` da equipe consulta escopada
por responsável/supervisor dentro da organização (antes lia
clients/leads/tarefas em dobro até 5.000 e filtrava depois);
configurações da org com cache de 5 min no servidor; refresh do
vendedor/supervisor a cada 60s e nunca com a aba oculta; eventos do
painel buscam lead por `searchTelefone`, não leem 500 leads.

Passo manual (Leonardo, nunca pelo chat): colar o mesmo segredo de 32+
caracteres na Vercel (`PAINEL_SYNC_SECRET`, projeto crm-recuperacao,
Production) e no painel em Configurações → Integração CRM, redeploy do
CRM se a variável for nova, atualizar o painel e testar a aba CRM.
