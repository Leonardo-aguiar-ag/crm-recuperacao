# Push mobile (item 8) — código pronto, desativado

Estado: **não ativado em produção**. Sem os passos abaixo, o botão no CRM
fica desabilitado explicando a falta da chave, `POST /api/push` responde
501 e nenhum push é enviado.

## O que já está no código

- `modules/crm-push.js` — botão “Ativar push neste aparelho” (Análises),
  pede permissão só no clique, inscreve no `PushManager` e manda a
  inscrição autenticada para `POST /api/push`. Se o servidor responder
  não-ativado, desfaz a inscrição no aparelho.
- `lib/push-handler.js` (via rewrite em `api/meta-alerts`) — grava a inscrição em `push_inscricoes/{hash}` (uid do
  token Firebase) **somente** com `PUSH_ENABLED=true` + VAPID no ambiente.
- `lib/push.js` — validação da inscrição, payload mínimo (sem telefone,
  CPF ou valor) e envio via biblioteca `web-push` (transporte injetável
  em teste). Eventos: `lead-novo` e `followup-vencendo`.
- `sw.js` — handler `push` + clique abre `/leads`.

## Passos manuais para ativar (Leonardo, sem segredo no chat)

1. Gerar o par VAPID **fora do chat** (terminal seu):
   `npx web-push generate-vapid-keys`
   A chave **privada** nunca vai para o chat, repo ou print.
2. Na Vercel (projeto do CRM → Settings → Environment Variables), criar:
   - `VAPID_PUBLIC_KEY` = chave pública gerada
   - `VAPID_PRIVATE_KEY` = chave privada gerada (só lá)
   - `VAPID_SUBJECT` = `mailto:<seu e-mail>`
   - `PUSH_ENABLED` = `true` (só quando for ativar de verdade)
3. Instalar a biblioteca no repo (branch aprovada): `npm install web-push`
   e publicar a chave **pública** no HTML: preencher
   `<meta name="crm-push-vapid" content="<chave pública>">` no `index.html`
   (chave pública pode ficar no código; a privada, nunca).
4. Deploy aprovado por você. Depois: abrir o CRM no celular, Análises →
   “Ativar push neste aparelho” e aceitar a permissão.
   - Android/Chrome: funciona no navegador ou app instalado.
   - iPhone: precisa instalar na tela inicial (Compartilhar → Adicionar à
     Tela de Início), iOS 16.4+.
5. Ligar o disparo nos eventos (lead novo / follow-up vencendo) chamando
   `enviarPush` de `lib/push.js` com as inscrições do responsável —
   hoje nenhum caminho de produção chama o envio.

Firebase Console **não** é necessário nesta rota (Web Push padrão com
VAPID próprio). Se um dia trocar para FCM, aí sim precisa criar o par
VAPID em Firebase Console → Project settings → Cloud Messaging →
Web Push certificates e usar o SDK do FCM no cliente.
