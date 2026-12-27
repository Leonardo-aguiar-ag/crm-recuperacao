# Integração Meta WhatsApp → CRM (lead automático do anúncio)

Quando o cliente clica no anúncio (Click to WhatsApp) e manda a primeira
mensagem, a Meta chama o webhook do CRM e o lead nasce sozinho em
**Em Atendimento**, com nome, telefone e campanha (SM1/OF1/LEAD1/SITE1/
RMKT1/AMP1 quando o código aparece no anúncio ou na primeira mensagem).
Nenhuma mensagem automática é enviada ao cliente por esta integração.

- Callback URL: `https://crm-recuperacao.vercel.app/api/meta-whatsapp-webhook`
- Código: `lib/meta-whatsapp-webhook.js`, consolidado em
  `api/meta-alerts.js` (limite de 12 funções do plano Hobby da Vercel).
- Idempotência: cada `message.id` é gravado em `meta_whatsapp_events`
  no mesmo commit do lead; reentrega da Meta não duplica. Telefone que
  já está no CRM (lead ou cliente) só é atualizado — status existente
  nunca é reaberto pelo webhook.
- **Nenhum lead se perde** (27/12/2026): QUALQUER primeira mensagem
  inbound de número desconhecido cria lead em Em Atendimento — texto,
  emoji, áudio, foto, em `messages` ou `standby`. Com referral de
  anúncio ou código de campanha (SM1/OF1/LEAD1/SITE1/RMKT1/AMP1,
  ex.: "(SM1-15)") a origem é Tráfego Pago com a campanha (o
  `referral.source_id` de anúncio conhecido também mapeia a campanha,
  ex.: sm1-15 → SM1). Sem nenhum sinal — cliente apaga a mensagem
  pré-preenchida e manda só emoji, e a coexistência não anexa referral
  — o lead nasce marcado origem **A confirmar**
  (`origemEvidencia: meta-sem-referral-sem-codigo`, campanha vazia)
  para confirmar na triagem; nunca inventa campanha. Echo/status
  nunca criam lead.
- Diagnóstico: todo POST loga resumo JSON nos logs da Vercel (campos
  recebidos, referral/código, resultado, telefone mascarado) e cada
  mensagem/echo vira doc em `meta_whatsapp_events` com `resultado`
  (`criado`, `criado-codigo`, `criado-origem-a-confirmar`,
  `atualizado`, `echo`). Se um lead não cair: sem log = Meta não
  chamou (app/WABA/roteamento); log 401 `assinatura_invalida` = a
  Meta chamou mas o App Secret da Vercel não bate com o do app (foi o
  caso de 27/12 14:22: 14 POSTs rejeitados — alinhar o segredo, passo
  manual abaixo); só `echo` = inbound não está sendo entregue, só as
  respostas do app.
- O número **2666 não é migrado** por este código. Enquanto o passo
  manual abaixo não for feito, nada muda no atendimento atual.

## Variáveis na Vercel (Production) — sem segredo no chat/repo

Em Vercel → projeto do CRM → Settings → Environment Variables:

| Variável | Valor |
| --- | --- |
| `META_WHATSAPP_VERIFY_TOKEN` | texto longo inventado por você (o mesmo colado na Meta) |
| `META_APP_SECRET` | App Secret do app da Meta (Configurações → Básico) |
| `META_WHATSAPP_APP_SECRET` | opcional: segundo nome aceito p/ o mesmo App Secret — a assinatura tenta os dois valores configurados antes de rejeitar 401 |
| `META_WHATSAPP_PHONE_NUMBER_ID` | opcional: ID do número na plataforma Meta (trava p/ só aceitar esse número) |

`CRM_LEAD_OWNER_UID` e `FIREBASE_SERVICE_ACCOUNT_JSON` já existem
(usadas pelo lead do site). Depois de criar as variáveis, redeploy.

## Passo manual na Meta (uma vez)

1. Em developers.facebook.com, abrir/criar o app da empresa e adicionar
   o produto **WhatsApp**.
2. Conectar o número **+55 11 93415-2666** pela opção de
   **coexistência** com o WhatsApp Business do celular (Embedded
   Signup), se a Meta oferecer para a conta. **Não excluir** a conta do
   app nem migrar o número sem confirmar que o atendimento no celular
   continua — se a tela só oferecer migração definitiva, parar e
   decidir antes.
3. Em WhatsApp → Configuração → Webhook: colar a Callback URL acima e
   o mesmo `META_WHATSAPP_VERIFY_TOKEN`; clicar em verificar (o CRM
   responde o challenge).
4. Assinar os campos **`messages`**, **`smb_message_echoes`** e
   **`standby`** do webhook (echoes são diagnóstico; quem cria lead é
   `messages`/`standby` com referral ou código). Atenção ao shape:
   em `standby` as mensagens vêm em `value.standby.messages` (não
   `value.messages`) — o parser lê os dois desde 27/12/2026.
   Se a saudação automática/Meta Business Agent for o primary da
   conversa, este app só recebe cópia em `standby` se o negócio
   conceder **visibilidade standby** ao app em Meta Business Suite →
   Configurações → Roteamento de conversas (o app não se concede
   sozinho). Conferir também `GET /{WABA_ID}/subscribed_apps`:
   o app precisa estar assinado na WABA, não só com o campo marcado
   no painel; e `GET /{PHONE_NUMBER_ID}?fields=webhook_configuration`
   p/ garantir que nenhum override aponta p/ outra URL.
5. Copiar o **App Secret** para a Vercel (`META_APP_SECRET`) e redeploy.
   **Alinhamento do segredo (manual, sem passar pelo chat):** se os
   logs mostrarem 401 `assinatura_invalida`, o valor na Vercel divergiu
   do app. Em developers.facebook.com → app CRM Recupera Leitura →
   Configurações → Básico → Chave Secreta do Aplicativo → Mostrar e
   copiar; colar direto em Vercel → crm-recuperacao → Settings →
   Environment Variables → `META_APP_SECRET` (Production) → Save →
   Deployments → Redeploy. Se o segredo já vazou em algum lugar,
   gerar um novo na Meta ("Redefinir") e colar o novo do mesmo jeito.
   Nunca colar o valor em chat, código ou documento.
6. Teste: clicar num anúncio ativo (ou mandar mensagem de outro número
   pelo link do anúncio) e conferir o lead novo no CRM em
   Em Atendimento, com a campanha. Mandar a mesma mensagem de novo não
   pode duplicar o card.

Sem as variáveis, o endpoint responde `503 not_configured` (fail-closed)
e nenhum lead é criado.
