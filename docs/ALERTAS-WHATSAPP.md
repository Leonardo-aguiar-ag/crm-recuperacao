# Alertas Campanhas Meta no WhatsApp

Os alertas da aba **Campanhas Meta** (gasto sem conversa, custo por conversa
acima do limiar no total e por campanha, campanha sem conversa, quedas de
CTR/conversas, conta desconectada ou com erro) podem chegar ao Leonardo no
WhatsApp pela verificação agendada do Muse. Este endpoint só **avalia e
entrega a mensagem pronta** — quem envia no WhatsApp é o agente agendado.
Somente leitura na Meta; nenhum token Meta sai do servidor.

## Endpoint

```
GET https://crm-recuperacao.vercel.app/api/meta-alerts?days=7
Header: x-crm-secret: <CRM_ALERTS_SECRET>
```

- `days`: legado `1`, `7` (padrão), `30`, `60`, `90`, `120` ou `180`; ou
  `periodo=30|60|90|120|180|mes|intervalo` (+ `startDate`/`endDate` no
  intervalo) — janela comparada com o período anterior equivalente.
  `periodo=todos` é recusado aqui: alerta precisa de anterior equivalente.
- Autenticação: segredo de servidor `CRM_ALERTS_SECRET` (header
  `x-crm-secret` ou `Authorization: Bearer ...`), **fail-closed** sem a
  variável; ou dono logado (token Firebase do dono + App Check). Sem
  credencial válida: `401`.
- Limiares: os salvos no painel em `site_meta/meta_alerts` (editáveis na aba
  Campanhas Meta); sem documento, valem os padrões de `lib/meta-ads.js`.

## Resposta

```json
{
  "ok": true,
  "days": 7,
  "since": "2026-12-09",
  "until": "2026-12-15",
  "date": "2026-12-15",
  "thresholds": { "spendNoConversation": 30, "...": 0 },
  "totalAlerts": 3,
  "newAlerts": [
    { "severity": "alta", "type": "gasto-sem-conversa", "accountSlot": 1,
      "accountName": "Conta 1", "campaignName": null,
      "title": "...", "detail": "...", "suggestion": "...",
      "value": 80, "threshold": 30 }
  ],
  "suppressedToday": 0,
  "message": "⚠️ Alertas Campanhas Meta (últimos 7 dias)\n\n🔴 ..."
}
```

- `message`: texto curto pronto em português para o WhatsApp. Quando não há
  alerta novo, vem `null` — o agente **não envia nada**.
- `newAlerts`: só os alertas ainda não avisados hoje (ver dedupe).

## Dedupe

Mesmo alerta + conta + campanha não repete no mesmo dia (dia civil de
America/Fortaleza). O estado fica em `site_meta/meta_alerts_whatsapp`
(só servidor lê/escreve; entradas com mais de 7 dias são podadas). No dia
seguinte, se o problema continuar, o alerta volta a ser avisado.

## Verificação agendada (Muse)

Frequência sugerida: **2x ao dia** (ex.: manhã e fim de tarde). A cada
execução:

1. `GET /api/meta-alerts?days=7` com o header `x-crm-secret`.
2. Se `message` não for `null`, enviar esse texto ao Leonardo no WhatsApp.
3. Se for `null`, não enviar nada.

O segredo fica só na variável de ambiente da Vercel e no cofre do agente —
nunca em mensagem, log ou código.

## Variáveis de ambiente (Vercel Production)

| Variável | Para quê |
|---|---|
| `CRM_ALERTS_SECRET` | Segredo que a verificação agendada usa neste endpoint (novo; gerar um valor longo e aleatório) |
| `META_ADS_ACCESS_TOKEN` / `META_AD_ACCOUNT_ID` | Conta 1 (já existem) |
| `META_ADS_ACCESS_TOKEN_2` / `META_AD_ACCOUNT_ID_2` | Conta 2 (quando conectar) |
| `FIREBASE_SERVICE_ACCOUNT_JSON` | Ler limiares e gravar o dedupe (já existe) |
| `CRM_LEAD_OWNER_UID` | Caminho alternativo dono + App Check (já existe) |


## Resumo diário das 9h

```
GET https://crm-recuperacao.vercel.app/api/meta-daily-summary
Header: x-crm-secret: <CRM_ALERTS_SECRET>
```

Resume o dia anterior fechado em America/Fortaleza: gasto, conversas,
custo/conversa x meta, melhor campanha, leads/propostas/implantados do
CRM pelo status atual, alertas e sugestão de verba. A resposta traz
`message` pronta e `summary` estruturado. O mesmo dia não repete
(dedupe em `site_meta/meta_daily_summary_whatsapp`);
`?mode=preview` não grava dedupe e é usado pelo botão de prévia do
painel. Nada é enviado automaticamente por este endpoint: o envio no
WhatsApp depende do segredo configurado e do agendamento das 9h ativado.

## Alerta de lead novo (17/12/2026)

`GET /api/meta-alerts?action=lead-alerts` com o mesmo `x-crm-secret`
(ou dono logado). Retorna `newLeads` (nome, origem/codigo, cidade/UF,
progresso, horario — **sem CPF, e-mail ou telefone**) e `message` pronta
para o agente entregar no WhatsApp do Leonardo; `message: null` = nao
enviar nada. Dedupe por id do lead + marca d'agua em
`site_meta/lead_alerts_whatsapp`; a primeira execucao so marca a posicao
(nao despeja historico). Para o alerta chegar sozinho, o agente agendado
precisa chamar esse endpoint a cada poucos minutos — depende de
`CRM_ALERTS_SECRET` criado na Vercel (Production) pelo Leonardo e guardado
no cofre do agente; sem a variavel, o endpoint responde 401 (fail-closed).
Nao ha envio WhatsApp automatico pelo servidor.
