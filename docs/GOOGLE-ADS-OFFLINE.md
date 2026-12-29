# Google Ads offline + avaliação pós-venda + planos.html (29/12/2026)

Conta Google Ads `678-971-4813`, GTM `GTM-WBPWZJH8`, tag `AW-18661034297`,
conversão `ctId 7965783792`. Nenhuma campanha/orçamento foi mexido.

## 1) CRM → Google Ads (conversão offline por etapa)

Caminho: **gclid + consentimento específico**. Remarketing de visitantes é
proibido pela política de saúde do Google — por isso toda conversão vai com
`consent.adPersonalization = DENIED` e nunca com CPF, plano, operadora,
rede, carência, e-mail ou telefone.

- Captura: `POST /api/site-lead` aceita `gclid` + `google_consent=accepted`
  (planos.html/quiz). Sem consentimento específico o gclid é **descartado**;
  `google_consent=rejected` grava revogação e barra envio. Tupla gravada:
  `googleConsentimento/Em/Fonte/TextoVersao/RevogadoEm`
  (versões `google-*-v1-20261229`).
- Etapas: triagem completa, proposta enviada e venda (carimbos existentes).
  Na transição, o CRM chama `POST /api/google-ads-stage` (só `id+stage`;
  servidor relê o documento, confere escopo/organização e consentimento).
- Fila/dedupe: `fila_google_ads/{orderId}` determinístico por
  registro+etapa; marca `googleAdsConversoes` na ficha. Status:
  `pendente_config` → `enviado`/`erro`.
- Envio real (`uploadClickConversions`) só com env completa na Vercel
  (fail-closed; sem ela nada sai e a fila acumula):
  - `GOOGLE_ADS_OFFLINE_ENABLED=true`
  - `GOOGLE_ADS_DEVELOPER_TOKEN`
  - `GOOGLE_ADS_CLIENT_ID` + `GOOGLE_ADS_CLIENT_SECRET` +
    `GOOGLE_ADS_REFRESH_TOKEN` (ou `GOOGLE_ADS_ACCESS_TOKEN`)
  - Opcionais: `GOOGLE_ADS_LOGIN_CUSTOMER_ID` (MCC),
    `GOOGLE_ADS_CUSTOMER_ID`, `GOOGLE_ADS_CONVERSION_ACTION_ID`,
    `GOOGLE_ADS_API_VERSION` (padrão `v21` — conferir a vigente),
    `GOOGLE_ADS_VALIDATE_ONLY=true` (teste sem gravar),
    `GOOGLE_ADS_CONVERSION_NAME` (nome p/ exportação CSV).
- Fallback manual: `POST /api/google-ads-stage {"op":"exportar-csv"}`
  (gerente) baixa CSV de importação offline dos pendentes. Exige o nome da
  conversão em `GOOGLE_ADS_CONVERSION_NAME`.

### Bloqueios p/ ativar o envio (exigem a mão do Leonardo)

1. **Developer token** da Google Ads API (conta MCC/gerente; aprovação do
   Google pode levar dias) — cadastrar direto na Vercel, nunca pelo chat.
2. **OAuth**: client ID/secret + refresh token da conta com acesso à
   `678-971-4813` — gerar e cadastrar direto na Vercel.
3. **Conversion action de importação**: confirmar que `7965783792` é ação
   do tipo importação/offline (upload de cliques). Se for ação de site
   (tag), criar ação "Importar → cliques" e pôr o id novo em
   `GOOGLE_ADS_CONVERSION_ACTION_ID` + nome em `GOOGLE_ADS_CONVERSION_NAME`.
4. **Site (planos.html/quiz)**: enviar `gclid` (da URL, persistido na
   sessão) + `google_consent` conforme o banner, e `codigo=GOOGLE1`.
   O endpoint já aceita; a página do site é outro repositório.
5. Depois de configurar: ligar `GOOGLE_ADS_VALIDATE_ONLY=true`, avançar um
   lead Google de teste, conferir `sent` no retorno/log, desligar o
   validate-only e só então considerar ativo.

## 2) Calculadora planos.html → lead sem duplicar

`POST /api/site-lead` (mesmo segredo do site) aceita
`nome, whatsapp, email, cpf, cidade, idades, plano, valor, codigo=GOOGLE1,
pagina=/planos.html, gclid, google_consent, consentimento_lgpd=sim,
request_id`. Grava `cidade/uf, idades, planoEscolhido,
simulacao{cidade,idades,plano,valor,codigo,pagina}`, origem `Google`,
campanha `GOOGLE1`. CPF só fica no CRM.

Dedupe: busca por `searchTelefone`, depois `searchEmail`, na organização
(leads e clients). Existente atualiza a ficha (atribuição/identidade
preservadas, obs/quiz mesclados) e responde
`{duplicate:true, updated:true, dedupePor, leadId}`. Envio simultâneo da
calculadora cai no mesmo id determinístico por telefone (`planos_…`).

## 3) Avaliação pós-venda (fila de aprovação 1 clique)

Ao fechar venda/Convertido/Implantado, o cliente entra em
`fila_avaliacao_pos_venda` (id determinístico; quem já recebeu não
duplica). Na aba **Equipe e Pós-venda**, seção "Avaliação pós-venda":
mensagem pronta com link `https://g.page/r/CRzlQ3dMhc8bECE/review`, botão
WhatsApp, download do cartão v3 e do Indique & Ganhe
(`/api/avaliacao-asset?name=cartao|indique`) e **Marcar enviado** — que
grava `avaliacaoPosVenda{status:enviado}` na ficha. Nada é enviado
automaticamente.
