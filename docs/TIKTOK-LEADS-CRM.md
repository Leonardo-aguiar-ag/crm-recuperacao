# TikTok Leads → CRM

Lead do formulário instantâneo do TikTok Ads (“Cotação Hapvida
MEI/família CNPJ”, criado em rascunho em 26/12/2026) nasce no CRM em
**Em Atendimento**, origem **Tráfego Pago · TikTok**, com cidade/UF,
idades e CNPJ/MEI nas observações/histórico e push de lead novo.
Nenhuma mensagem é enviada ao cliente pelo webhook.

- Endpoint: `POST https://crm-recuperacao.vercel.app/api/tiktok-lead-webhook`
  (rewrite → `api/meta-alerts?action=tiktok-lead-webhook`; código em
  `lib/tiktok-lead-webhook.js`, testes em `test/tiktok-lead-webhook.test.js`).
- Conta de anúncios: `7723701304572919829` · Formulário (page_id):
  `7723686579247612168`. Se o payload trouxer IDs diferentes, o lead é
  ignorado (trava configurável por `TIKTOK_ADVERTISER_ID` /
  `TIKTOK_LEAD_PAGE_ID`).
- Idempotência por `lead_id` (`tiktok_lead_events`) + dedupe por
  telefone: quem já está no CRM só é atualizado, status nunca rebaixa.

## Autenticação (fail-closed)

Sem variável configurada na Vercel o endpoint responde **503** e não
aceita lead. Configure **uma ou as duas** (segredo direto na Vercel,
nunca no chat/repo) e faça redeploy:

| Variável | Uso |
|---|---|
| `TIKTOK_WEBHOOK_SECRET` | Secret do app TikTok for Business; valida o header `TikTok-Signature: t=...,s=...` (HMAC-SHA256 de `t.corpo`, janela anti-replay de 10 min) |
| `TIKTOK_LEAD_WEBHOOK_TOKEN` | Token genérico p/ Zapier/Make/Leads Center (`Authorization: Bearer <token>` ou `x-crm-webhook-token`) |

## Passo manual p/ ligar de verdade

O TikTok não manda lead só com a URL. Escolha um caminho:

1. **Oficial (app de desenvolvedor):** criar app no TikTok for Business
   com permissão de Lead Management, gerar token de acesso da conta de
   anúncios e assinar via `/subscription/subscribe/` com
   `subscribe_entity: LEAD`, `callback_url` = endpoint acima,
   `advertiser_id` + `page_id` acima. Colar o secret do app em
   `TIKTOK_WEBHOOK_SECRET` na Vercel + redeploy.
2. **Zapier/Make:** conectar o Leads Center do TikTok e apontar o POST
   p/ o endpoint com `TIKTOK_LEAD_WEBHOOK_TOKEN`. Payload plano aceito:
   `lead_id, nome, whatsapp, cidade, uf, idades, cnpj` (e variações
   `name/phone/city/ages/mei`).

O formulário em **rascunho** só gera lead real depois de publicado e
vinculado a uma campanha (orçamento aprovado à parte — conferir também
a moeda da conta de anúncios antes de qualquer uso pago). Teste sem
gastar: lead de teste do TikTok ou POST assinado de teste; conferir o
lead em Em Atendimento e os logs `tiktok-lead-webhook` na Vercel
(telefone mascarado).
