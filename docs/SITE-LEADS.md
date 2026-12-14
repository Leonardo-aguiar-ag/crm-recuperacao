# Leads do site Hapvida na aba Leads

Endpoint server-to-server: `POST /api/site-lead` (nunca chamar do navegador).
Cria documento idempotente em Firestore `leads` com status `Novo`, usando
`request_id` do site para não duplicar. Campos: abertura, nome, telefone,
e-mail (se houver), cidade, UF, status, última atividade e observações com
modalidade, vidas/idades, objetivo, código do anúncio e UTMs.

## Variáveis na Vercel do CRM (Production)
- `CRM_SITE_LEAD_SECRET`: segredo aleatório com 24+ caracteres (mesmo valor no site).
- `CRM_LEAD_OWNER_UID`: UID Firebase do Leonardo (dono/responsável do lead).
- `CRM_LEAD_ORGANIZATION_ID`: opcional; se vazio, usa o UID.
- `FIREBASE_SERVICE_ACCOUNT_JSON`: JSON da conta de serviço do projeto
  `crm-recuperacao` (ou o JSON em base64), com permissão de escrita no Firestore.

Sem essas variáveis o endpoint responde `503` e nenhum lead é criado.
