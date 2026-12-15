# Interligações do CRM (15/12/2026)

## WhatsApp de atendimento → CRM
Na Ficha Cliente, aba **Interações**: painel "WhatsApp de atendimento" com mensagem editável, botão **Abrir conversa** (wa.me com telefone da ficha normalizado +55), **Registrar atendimento** (grava no histórico ao salvar a ficha) e data de follow-up que cria tarefa automaticamente. Nada é enviado automaticamente; quem envia é o Leonardo na conversa aberta.

## Portais de venda → CRM
Menu **Portais** (`/portais`): os 6 portais (Planium GNDI, Planium Affix Benefícios, Planium Alter, Affix Parceiro, Alter Parceiro, Hapvida Portal do Corretor) com link direto, última verificação e pendências/boletos editáveis, salvos em `portais/{uid}` (1 documento, leitura só ao abrir a aba, cache de 5 min). Na Ficha Cliente: portal, valor e vencimento do boleto, com alerta de vencimento; a aba Portais lista os boletos das fichas ordenados por vencimento. Nenhuma senha de portal fica no CRM e não há busca automática (scraping) nos portais — a verificação continua manual/agendada e o resultado é registrado aqui.

## Google Agenda
Em **Minhas Tarefas**: botão **Exportar .ics** (tarefas abertas, fuso America/Fortaleza) para importar no Google Agenda. No modal da tarefa e no follow-up da ficha: **Criar no Google Agenda** abre o evento pré-preenchido (30 min). Sem OAuth e sem segredo novo: a sincronização automática de mão dupla exigiria consentimento OAuth do Google com escopo de calendário e um backend com refresh token — fica documentado como próximo passo se o Leonardo quiser, pois envolve credencial nova.

## Quota
Nenhuma leitura nova em polling. Portais lê 1 documento ao abrir a aba (cache 5 min); WhatsApp/Agenda não leem Firestore.


## Funil, meta do mês e aniversários (15/12/2026)
- Dashboard: **Funil de Vendas** lead → proposta → implantação → pagamento, com barras e conversão por etapa, mês atual ou últimos 30 dias, usando status reais já carregados.
- **Meta do Mês**: vendas e valor do mês, meta de vendas/R$ e % de comissão editáveis pelo dono (padrão 0, sem presumir), comissão estimada, quanto falta e progresso. Salva no documento de metas existente.
- **Aniversários**: campo Data de nascimento na ficha; dashboard lista hoje e próximos 30 dias com mensagem WhatsApp editável (wa.me, sem envio automático).
- Economia de quota: nenhuma leitura extra ao Firestore e nenhum polling; só dados já carregados na tela.

## Calculadora, boletos e documentos (15/12/2026)
- Calculadora (`/calculadora`): tabela price-defaults do site + preços publicados no painel, PF/MEI/Demais, SP/RJ, idades, total/parcial, 1ª com 75% OFF só empresarial SP/RJ, copiar p/ WhatsApp e salvar simulação na ficha.
- Boletos (`/boletos`): calendário mensal navegável com vencimento/vigência das fichas, pago/pendente/atrasado, total do mês e alerta próximos 7 dias. Sem leitura extra: usa clientes já carregados.
- Documentos: anexos categorizados por tipo (RG/CNH, CPF, residência, CNPJ/CAEPF, proposta assinada, boleto, outro), filtro e checklist de faltantes; upload segue Blob do dono.
