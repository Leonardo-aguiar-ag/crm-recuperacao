# Consentimento Meta na triagem do WhatsApp — playbook

Sinal qualificado CRM → Meta (triagem, proposta, documentos, venda) só sai
com consentimento específico registrado. Consentimento LGPD genérico do
atendimento **não** autoriza compartilhar com a Meta. Sem SIM registrado,
nada é enviado; NÃO/revogação barra o envio mesmo com cookie aceito antes.

## Quando perguntar

Na triagem do WhatsApp, depois de cidade/idades (não travar a abertura nem
condicionar proposta, preço ou atendimento à resposta). Uma vez por pessoa;
se não responder, segue o atendimento e o campo fica "Não perguntado".

## Aviso pronto p/ copiar (versão `meta-whatsapp-v1-20261228`)

> Pra melhorar os anúncios e não te mostrar propaganda à toa, posso
> compartilhar com a Meta só um sinal de que você avançou nas etapas do
> atendimento (triagem, proposta, documentos e fechamento), junto com seu
> telefone/e-mail de forma codificada e, se fechar, o valor? Não vai plano,
> dado de saúde nem documento. Responde SIM ou NÃO — o atendimento continua
> igual dos dois jeitos, e você pode revogar quando quiser.

Na ficha do lead e do cliente há o botão **Copiar aviso p/ WhatsApp** com
esse texto exato. Se o texto mudar, subir a versão
(`meta-whatsapp-v2-…`) em `lib/meta-consentimento.js` e
`modules/crm-meta-consentimento.js` — versão antiga continua válida p/ quem
já respondeu, versão desconhecida nunca autoriza.

## Como registrar

Ficha do lead (seção 3 · Origem e status) ou ficha do cliente (seção
6 · Privacidade e medição Meta), campo **Consentimento Meta**:

- **Sim, autorizou** — só depois do SIM explícito da pessoa no WhatsApp.
- **Não autorizou / revogou** — NÃO explícito ou pedido de revogação a
  qualquer momento (vale na hora p/ os próximos sinais).
- **Não perguntado** — padrão; não autoriza e não apaga decisão anterior.

Ao salvar, o CRM grava a tupla completa no documento (lead/cliente):

| Campo | Valor |
|---|---|
| `metaConsentimento` | `true` (sim) ou `false` (não/revogou) |
| `metaConsentimentoEm` | data/hora ISO da decisão |
| `metaConsentimentoFonte` | `whatsapp-triagem` (ou `cookie-site` vindo do site) |
| `metaConsentimentoTextoVersao` | `meta-whatsapp-v1-20261228` |
| `metaConsentimentoRevogadoEm` | data/hora da revogação (vazio quando sim) |

Salvar a ficha sem mexer no campo preserva data/fonte/versão originais.
Lead vinculado a uma proposta nova leva a tupla (e a revogação) junto;
clonar proposta **não** clona consentimento.

## Barreiras (servidor decide, não o navegador)

- Envio (`lib/meta-capi.js`): sim só com tupla completa e válida (fonte e
  versão conhecidas, data válida) ou cookie do site aceito sem decisão
  contrária. `metaConsentimento: false` barra sempre.
- Allowlist (`lib/equipe.js` + `lib/equipe-handler.js`): "sim" sem tupla
  completa não grava e não derruba revogação anterior em salvamento
  parcial; omissão preserva o gravado. Cliente manda só id+etapa p/
  `/api/meta-sale`; consentimento vem do documento gravado.
- Site (`lib/site-lead.js`): cookie aceito grava tupla `cookie-site`;
  update progressivo do quiz nunca reescreve consentimento (não desfaz
  revogação).
- Payload do evento: só sinal de etapa, telefone/e-mail com hash,
  código de arte validado e valor no fechamento. Nunca CPF, plano,
  operadora, rede, carência ou dado de saúde.

## Revogação

Pessoa pediu p/ parar (qualquer canal): marcar **Não autorizou / revogou**
na ficha e salvar. Próximos sinais param; evento já enviado não volta
(informar isso se perguntarem). Novo SIM explícito depois reativa, com
data nova.
