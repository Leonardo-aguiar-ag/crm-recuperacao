# Painel administrativo do site Hapvida (aba Site Hapvida)

Rota `/site-hapvida` no CRM. Só o dono (uid = `CRM_LEAD_OWNER_UID`) usa;
toda escrita passa pelo servidor, que valida de novo.

O seletor **Site / página** (Todos os sites, Site principal e Simule em 1 minuto/LEAD1) vale para funil, gráficos, leads, cidades, horários, lead quente, Campanhas Meta e insights. Site principal exclui eventos/leads da página `simule-em-1-minuto` e código LEAD1; Simule em 1 minuto inclui só essa página/código. Período e código continuam combinando com esse filtro. A separação usa os eventos brutos já lidos/cacheados, sem leitura extra no Firestore e sem inventar histórico.

## Arquitetura

- `GET /api/site-config` — público, CORS só para o site. Lê
  `site_config/published`; sem documento/erro devolve a config padrão
  tudo-null (= padrão embutido atual do site: campanha 75% OFF empresarial
  SP/RJ até 31/12/2026, sem depoimentos, preços NotreOne 14/12/2026).
  Cache `public, max-age=0, must-revalidate, s-maxage=10` (navegador sempre
  revalida; CDN no máximo 10s, sem servir versão velha enquanto revalida).
  Antes era `s-maxage=60, stale-while-revalidate=300` e o navegador recebia
  só `public`: publicar podia demorar minutos para aparecer no site
  (episódio 15/12/2026, campanha até 31/01/2027). `Vary: Origin` vai sempre,
  para a CDN nunca servir ao site uma resposta guardada sem CORS. Rascunho
  nunca aparece aqui — só `site_config/published`.
- `POST /api/site-event` — público, CORS só para o site. Eventos anônimos
  (`pageview`, `simulation`, `whatsapp_click`, `heartbeat`) com código
  SM1/NT1/CALC1/RMKT1/organico, página, referrer (hostname), UTMs, device/
  browser/OS (enums) e `vid`/`sid` UUID anônimos. Grava contador diário em
  `site_events_daily/{data}_{code}` (heartbeat não entra) e evento bruto em
  `site_events_raw` com `vidHash`/`sidHash` (SHA-256; nunca o valor cru),
  país do header `x-vercel-ip-country` e nenhum IP/user-agent. A primeira
  coleta grava `site_meta/events.startedAt`.
- `POST /api/site-admin` — autenticado (ID token Firebase + dono).
  Ações: `getState`, `saveDraft`, `publish` (exige `confirm:true`),
  `restore` (exige `confirm:true`, publica como nova versão) e `funnel`
  (período padrão Todos/30/60/90/120/180/Mês atual/Intervalo personalizado;
  filtro por código opcional; legado `days=1/7` só p/ chamadas antigas). As ações de
  escrita exigem também **App Check** válido (`X-Firebase-AppCheck`,
  verificado no servidor em `lib/app-check.js`; número do projeto público,
  `FIREBASE_PROJECT_NUMBER` sobrescreve). Emergência: `SITE_ADMIN_APP_CHECK=off`
  na Vercel desliga só essa camada — o dono continua obrigatório.
- Estado na tela: faixa "Publicado em DD/MM HH:MM (versão N) — é esta versão
  que está no site", selo "Alterações não publicadas"/"Sem alterações
  pendentes", "Rascunho salvo em DD/MM HH:MM" e botões Salvar/Publicar/
  Descartar desabilitados sem ação possível (regra única `panelState` em
  `lib/site-config.js`, espelhada no módulo). Depois de publicar/restaurar,
  a tela confirma a versão nova na config pública (`GET /api/site-config`)
  antes de dizer "Já está no site".
- Firestore: `site_config/published`, `site_config/draft`,
  `site_config_history/v{n}`, `site_events_daily`, `site_events_raw`,
  `site_meta/events`. Acesso só via service account no servidor
  (`FIREBASE_SERVICE_ACCOUNT_JSON`, mesmo padrão do `site-lead`); regras do
  Firestore e App Check não mudam.

## Trava de preços

`prices: null` = site usa a tabela padrão embutida. Publicar preços exige a
tabela **completa**: o servidor busca
`https://hapvida-saude-nine.vercel.app/assets/data/price-defaults.json`
(cache de 5 min) e confere chave por chave — faltando, sobrando, zero,
negativo ou texto, nada publica. Se não conseguir buscar a tabela, recusa
publicar preços (mas permite publicar o resto sem preços). Rascunho aceita
tabela ainda incompleta; a completude é exigida na publicação. No painel,
publicar exige modal com o resumo das alterações + checkbox de confirmação.

Depoimentos só salvam/publicam com `authorized: true` (checkbox "tenho
autorização deste cliente" na tela e validação no servidor). Textos sem
HTML, com limites de tamanho.

## Métricas (funil + estilo Vercel Analytics)

- Cards/funil/série/comparativo: contadores diários + leads da coleção
  `leads` (`origin: site-hapvida`, código em `codigoAnuncio`, modalidade no
  texto de `obs`, data em `abertura`), já carregados no CRM.
- Visitors = `vidHash` distintos com pageview; Page Views = pageviews;
  Bounce Rate aproximado = sessões (`sidHash`) com exatamente 1 pageview e
  nenhuma simulação/clique; Online agora = sessões com evento/heartbeat nos
  últimos 5 min. Dimensões Pages/Referrers/UTM/Countries/Devices/Browsers/OS
  contam visitantes distintos e % sobre os visitantes do período.
- Variação vs. período anterior só quando a coleta já existia no período
  anterior inteiro; senão a tela mostra "sem base anterior".
- Observability (CDN Requests, Function Invocations, Error Rate) fica na
  Vercel: o painel mostra card honesto com link, sem token e sem inventar.
- Atualização automática a cada 5 min (quota Firestore Spark) (só métricas/gráficos/leads, preservando
  filtros e rascunho; pausa com a aba oculta).
- **Zerar métricas** (botão na seção Funil e gráficos, confirmação digitando
  `ZERAR`): grava um marcador de corte (`site_meta/events.metricsResetAt` +
  auditoria em `site_metrics_resets/`) e as métricas passam a contar só
  eventos depois do corte, em todos os períodos padrão e códigos.
  Não apaga eventos antigos, leads, clientes, propostas, vendas, conteúdo,
  preços nem histórico. Com corte na janela, o funil usa os eventos brutos
  filtrados (contadores diários contariam o dia do zeramento parcial). O
  cruzamento Meta custo/lead conta só leads abertos depois do corte e rotula
  isso na tela (gasto da Meta segue o período inteiro).

## Limitações conhecidas

- Contadores de evento são públicos (qualquer um pode POSTar); números são
  indicativos, não auditoria. Sem IP/UA por privacidade.
- `funnel` lê até 20.000 eventos brutos do período (+ anterior); volume
  acima disso subconta visitors/dimensões (contadores diários seguem certos).
- Dia dos contadores é UTC; período anterior é a janela equivalente imediatamente anterior (Todos não tem anterior).
- A grade de preços depende do `price-defaults.json` do site estar no ar e
  acessível ao navegador do CRM (CORS); sem ele, edição de preços desativa.

## Campanhas Meta (somente leitura)

Seção **Campanhas Meta** da aba Site Hapvida: gasto, impressões, cliques,
CTR, CPC, CPM, conversas iniciadas
(`onsite_conversion.messaging_conversation_started_7d`) e custo por conversa,
por campanha e por dia no período padrão (Todos = máximo disponível na conta Meta), com gráfico gasto x conversas e
cruzamento por código (SM1/NT1/CALC1/RMKT1 no nome da campanha) com leads do
CRM para custo por lead/proposta/venda. **Somente leitura**: nada pausa, edita
orçamento ou altera campanha. A consulta passa por `POST /api/site-admin`
(ação `metaAds`, mesmo login do dono) e o token nunca chega ao frontend.

### Como conectar (passo do Leonardo) — dois portfólios

A seção suporta **várias contas de anúncios, uma por portfólio empresarial**
(token de usuário do sistema é por portfólio). Conta 1 e conta 2 sempre
aparecem na tela com o estado de cada uma; contas 3 e 4 entram se as
variáveis delas existirem. Na tela há seletor **Todas as contas** (soma
gasto/impressões/cliques/conversas; campanha identificada pela conta;
lead do CRM contado uma única vez no custo por lead) ou cada conta.

Para **cada portfólio**:

1. No **Gerenciador de Negócios** da Meta (business.facebook.com →
   Configurações do negócio → Usuários → Usuários do sistema), crie um
   usuário do sistema, atribua a ele a conta de anúncios daquele
   portfólio e gere um token com a permissão de leitura **`ads_read`**
   (nunca `ads_management`).
2. Na **Vercel**, projeto `crm-recuperacao` → Settings → Environment
   Variables (Production), cadastre o par da conta:
   - **Conta 1** (portfólio Hapvida): `META_ADS_ACCESS_TOKEN` = token;
     `META_AD_ACCOUNT_ID` = número da conta (só números, sem `act_`).
   - **Conta 2** (portfólio Leonardo Aguiar Nogueira):
     `META_ADS_ACCESS_TOKEN_2` = token daquele portfólio;
     `META_AD_ACCOUNT_ID_2` = número da conta dele.
   - Contas futuras seguem o padrão `_3`, `_4`.
3. Faça um **redeploy** do CRM e abra CRM → Site Hapvida → Campanhas Meta.

Nunca cole token em chat, formulário do painel ou código — só na variável
da Vercel. Conta sem variáveis mostra "ainda não conectada" com os nomes
que faltam, sem derrubar as conectadas; erro de uma conta (token
expirado/sem permissão) vira mensagem amigável em português só nela.

### Alertas, funil completo, comparativo e ranking de criativos

- **Alertas automáticos**: avaliados no servidor a cada leitura, por conta:
  gasto no período sem conversa, custo por conversa acima do limiar,
  campanha com gasto relevante sem conversa, queda de CTR e de conversas
  vs. período anterior equivalente, conta desconectada ou com erro.
  Limiares configuráveis na própria aba (salvos em
  `site_meta/meta_alerts`, só o dono; 0 desliga a regra). Padrões:
  R$ 30 gasto sem conversa, meta de R$ 20/conversa, R$ 20/campanha sem conversa,
  queda de 30% de CTR e de conversas. Somente leitura: alerta sugere,
  nunca pausa/edita campanha.
- **Funil completo numa tela só**: gasto/impressões/cliques/conversas da
  Meta → visitas/simulações/cliques no WhatsApp do site →
  leads/propostas/vendas do CRM, por código (SM1/NT1/CALC1/RMKT1),
  Orgânico, Sem código e TOTAL, com conversão entre etapas e custo por
  etapa. Respeita o corte do Zerar métricas nos eventos e leads;
  campanha sem código tem gasto real sem visita/lead atribuível;
  proposta/venda usam o status atual do lead (aproximação rotulada).
  Vale o período e a conta selecionados (Todas soma os portfólios e o
  lead é contado uma única vez).
- **Comparativo de períodos**: atual vs. anterior equivalente
  (janela equivalente anterior; Todos sem base anterior) nos cards e em tabela, variação absoluta e % com cor —
  custo menor é melhor, conversa/clique/CTR maiores são melhores, gasto
  é neutro; anterior zero vira "novo", sem dividir por zero.
- **Ranking de criativos**: anúncios da conta selecionada (ou Todas)
  ordenáveis por menor custo por conversa, mais conversas, maior gasto
  ou maior CTR, com thumbnail do criativo quando a Meta fornece URL
  https (expira: a tela degrada para placeholder sem quebrar). Falha do
  ranking não derruba a aba.
- A consulta Meta tem cache curto no servidor (45s) para a atualização
  automática de 5 min não martelar a Marketing API; salvar limiares limpa
  o cache e os alertas recalculam na leitura seguinte.

### Meta, verba, qualidade, primeira resposta e resumo diário

- **Meta de custo/conversa**: o limiar `costPerConversationMax` é a meta
  editável pelo dono (padrão novo R$ 20; valor já salvo continua valendo).
  Cards, campanhas e criativos mostram verde dentro da meta e vermelho
  acima da meta ou sem conversa.
- **Sugestão automática de verba**: compara a melhor entrega com a pior
  (sem conversa acima do limiar ou custo muito acima da meta) e sugere
  valor/dia proporcional ao período. É só sugestão; nenhuma escrita é
  feita na Meta.
- **Qualidade do lead por código**: leads do site do período por
  SM1/NT1/CALC1/RMKT1/Orgânico — triagem, proposta, implantado e
  sumiu/perdido pelo status atual + histórico. Silêncio não vira perda
  inferida.
- **Tempo de primeira resposta**: abertura do lead até o primeiro registro
  de atendimento no CRM (mudança de status, interação ou último contato),
  com mediana, média, % até 5/30 min e tamanho da amostra. Não é o
  horário real da primeira mensagem no WhatsApp.
- **Resumo diário**: `GET /api/meta-daily-summary` prepara a mensagem de
  ontem para o agendamento das 9h America/Fortaleza, com dedupe diário;
  `?mode=preview` é a prévia do painel e não grava dedupe. Envio no
  WhatsApp só depois de `CRM_ALERTS_SECRET` + agendamento ativados.
