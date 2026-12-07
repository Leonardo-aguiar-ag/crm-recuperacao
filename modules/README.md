# Módulos do CRM

A aplicação ainda mantém o código legado em `index.html` para preservar compatibilidade com os handlers existentes. Novas funcionalidades entram aqui e recebem uma ponte explícita por `window` para dados e serviços do Firebase.

## crm-enhancements.js

Centraliza filtros compartilhados da aba Análises, previsão ponderada do pipeline, metas por vendedor, origem e retorno comercial, resumo de pós-venda/financeiro e exportações Excel/PDF. O módulo envolve funções legadas somente depois de elas serem definidas, permitindo migração incremental sem uma reescrita de uma vez.

Os próximos módulos devem seguir a mesma regra: nenhuma escrita de banco deve ignorar as regras do Firestore, e cada módulo deve oferecer uma função de renderização idempotente para poder ser chamado após filtros, carregamentos e atualizações.

## crm-global-search.js

Implementa a busca global por clientes/propostas, leads, tarefas e pagamentos. Combina ranking local com buscas remotas limitadas por prefixo no Firestore: nome sem acentos, telefone somente com dígitos ou e-mail normalizado; tarefas são consultadas por título. Aplica o escopo do vendedor ou da organização, deduplica por tipo e ID e pagina com cursor após o último documento, mantendo o limite superior do prefixo. As Cloud Functions mantêm os campos de busca; `functions/scripts/backfill-search-index.js` migra registros antigos em dry-run por padrão. A caixa usa combobox/listbox ARIA, estado anunciado por leitor de tela e navegação por setas, Enter, Escape e Page Up/Down; `/` continua sendo o atalho global.

## Projeção comercial avançada

`crm-enhancements.js` calcula simultaneamente cenários conservador, provável e otimista. As premissas de cenário e probabilidade por etapa são editáveis, persistidas no navegador por UID e restauráveis. Snapshots de probabilidade no fechamento alimentam uma calibração por faixa (mínimo de oito fechamentos, suavização pela conversão global), aplicada à previsão do pipeline e às projeções. A calibração usa o histórico disponível para vendedor/praça selecionados, independente do período de criação escolhido para o relatório; estados terminais permanecem 100% para sucesso e 0% para perda. O cálculo separa propostas abertas, registros implantados, vidas projetadas, probabilidade ponderada por valor e média mensal comparada às metas existentes.

## crm-parcelas.js

Painéis de confirmação de parcelas e inadimplência na aba própria **Parcelas**
(botão no menu lateral, entre Análises e Importar CSV). Os dois cards ficam no
contêiner `#crmParcelasCards` da aba, após os filtros de praça e vendedor
próprios da aba.

- **Painel 1 — Confirmação de parcelas por competência (em vidas):** a 1ª
  parcela vence no mês seguinte à venda (S+1); 2ª em S+2; 3ª em S+3; 4ª em S+4.
  Confirmada = pagamento com status "Pago" lançado na Ficha do Cliente com data
  dentro do mês da competência. Mostra Vendidas / Confirmadas / Sem confirmar /
  % por parcela, total e Faltam / Meta ✓ sobre o total. Seletor de competência
  (mês atual por padrão) e meta do supervisor editável (padrão: soma das
  `metaVendas` dos vendedores).
- **Painel 2 — Pagamentos por cliente:** classifica cada cliente no mês de
  referência em Inadimplente / Atenção / Em dia / Completo (precedência:
  Completo > Inadimplente > Atenção > Em dia), com entrada, última parcela,
  parcelas faltando, comissão perdida e taxa de inadimplência (inadimplentes ÷
  clientes com entrada até M−2). Parâmetros editáveis: % de comissão por
  parcela (padrão 5%) e horizonte (1ª ou 1ª–3ª parcela). A classificação é só
  exibição e nunca altera o `status` do cliente.
- O pagamento é associado à parcela pelo mês do pagamento (o registro de
  pagamentos não tem número de parcela nem vencimento). Os painéis calculam em
  memória a partir dos clientes já carregados e obedecem aos filtros de praça e
  vendedor da própria aba Parcelas (`parcelasPraca` / `parcelasVendedor`,
  independentes da aba Análises; o filtro de período não é aplicado: as coortes
  são ancoradas na competência/mês de referência). A aba é aberta por
  `switchTab('parcelasTab')`, que popula os filtros e chama
  `window.crmParcelas.renderParcelas()`; `refreshEnhancements()` também
  re-renderiza os painéis para manter os dados atualizados.
- Configurações (meta personalizada, % e horizonte) ficam no `localStorage` por
  usuário, no mesmo padrão das premissas de projeção.
- Funções puras (`calcularConfirmacao`, `calcularClassificacao`,
  `analisarCliente`, helpers de mês) expostas em `window.crmParcelas` e
  cobertas por `test/parcelas.test.js`.
