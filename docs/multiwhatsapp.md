# MultiWhatsApp web — gateway de sessões

Vercel serverless não segura socket do WhatsApp Web. As sessões persistentes
vivem num gateway sempre ligado compatível com WAHA (ex.: WAHA em VPS/Render/
Railway com volume persistente para `/app/.sessions`).

## Ligar (1x)
1. Subir WAHA com `WAHA_API_KEY` forte e volume persistente.
2. Na Vercel (projeto crm-recuperacao), cadastrar envs — nunca no chat:
   - `MULTIWA_GATEWAY_URL=https://<gateway>`
   - `MULTIWA_GATEWAY_TOKEN=<mesma WAHA_API_KEY>`
3. Redeploy. No CRM > MultiWhatsApp, conectar cada número 1x por QR.
   A sessão fica salva no gateway; não gera QR toda hora.

## Regras
- 2666 oficial (coexistência Meta) pode conectar por QR a pedido do dono,
  com aviso de risco na tela: gateway não oficial pode restringir/banir o
  número e afetar a coexistência. Sem disparo neste número.
- Sessão que falha aguardando QR é recriada automaticamente pela tela
  (até 3x); o servidor apaga, espera sumir e recria.
- 3328 banido: não reconectar. 9676 restringiu: não forçar.
- Gateway não oficial = risco de restrição/banimento, pior com disparo.
