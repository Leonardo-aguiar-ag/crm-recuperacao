# Melhorias 22/12/2026 (itens 1, 2, 3, 5, 6, 7, 8)

Item 4 (proposta 1 clique) **não** foi implementado, por decisão do Leonardo.
Nada aqui foi mergeado/publicado; branch local `test/e2e-crm-papeis-20261222`.

| Item | O que entrou | Onde |
|---|---|---|
| 1 Isolamento/papéis provados | Suíte E2E Playwright com mocks/fixtures fictícias: gerente dono, gerente de equipe, supervisor, vendedor A/B, pendente, bloqueado, troca de conta, outra base, proposta por token, Site Hapvida só dono, MFA opcional | `e2e/` |
| 2 Tela menos densa | Fonte base 15px (16px mobile), metadado ≥ ~13px, ação 14px+, alvos ≥40px, busca 16px no mobile, cards com mais respiro | fim de `styles.css` |
| 3 Fila de follow-up | Painel no topo de Leads: vencido/hoje/até 7d/sem data, pontos e motivos por regra transparente; chance só se registrada no lead (senão “sem dado”) | `modules/crm-melhorias-20261222.js` |
| 5 Qualidade da base | Painel em Análises (dry-run): duplicados por telefone/e-mail/documento, telefone inválido, origem sem evidência, parados 7d+, sem responsável/cidade. **Nada apaga/mescla/grava** | idem |
| 6 Origem estruturada | SM1/OF1/LEAD1/SITE1 extraídos só com evidência (campo + trecho); backfill apenas proposto em dry-run | idem |
| 7 Financeiro confirmado | Receita/comissão só de Implantado/Convertido com valor; comissão só com % confirmado; custo Meta só com gasto informado/importado (senão “sem dado”) | idem |
| 8 Push mobile | Cliente + endpoint + envio prontos e **desativados**; ativação é passo manual | `modules/crm-push.js`, `lib/push-handler.js` (via rewrite em `api/meta-alerts`), `lib/push.js`, `docs/push-mobile.md` |

Observação (não alterado): a tabela de comissões antiga
(`renderComissoes` no `index.html`) soma propostas não-desistidas do mês;
o painel novo conta só confirmado. Decidir qual vale antes do merge.

Testes: `node --test test/melhorias-20261222.test.js` (regras puras) e
`cd e2e && npm test` (E2E completo, rede externa bloqueada).
