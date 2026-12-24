# Estrutura do repositório

Auditoria de 23/12/2026 (pedido do Leonardo: "deixar organizado esses arquivos").
Regra: **não mover arquivo servido/importado só por estética**. Tudo que a
Vercel, o Firebase, o PWA/service worker ou imports relativos referenciam por
caminho fica onde está, salvo mudança com todas as referências atualizadas e
testes provando.

## O que fica na raiz (e por quê)

| Arquivo | Motivo |
|---|---|
| `index.html`, `styles.css`, `sw.js`, `manifest.json`, `logo.png`, `logo-nd-hv.svg`, `.nojekyll` | App/PWA servido na raiz; `index.html` referencia `styles.css`, `logo.png`, `logo-nd-hv.svg`; `manifest.json` e `sw.js` precisam estar na raiz para o escopo do PWA cobrir o site; propostas geradas referenciam `/logo-nd-hv.svg` e `/logo.png`. |
| `proposta.html` | Página pública do link de proposta enviado ao cliente. |
| `botid-client.js` | Carregado pelo `index.html`; importa de `vendor/`. |
| `vercel.json`, `firebase.json`, `firebase-init.json` | Configuração das plataformas; as duas exigem o arquivo na raiz do projeto. `vercel.json` tem rewrites para `/index.html` e `/api/...`. |
| `package.json`, `package-lock.json` | Projeto Node da raiz (testes/lint e dependências dos `api/`). |
| `README.md`, `.gitignore` | Padrão do GitHub. |

## Pastas

| Pasta | Conteúdo | Quem referencia |
|---|---|---|
| `api/` | Endpoints serverless Vercel | URL pública `/api/...`; importa `../lib/...` |
| `lib/` | Lógica compartilhada dos endpoints | `api/` e `test/` por caminho relativo |
| `modules/` | Módulos do frontend | `<script src="modules/...">` no `index.html` |
| `assets/data/` | Tabelas de preços JSON por praça | Cotador no frontend |
| `vendor/` | Bibliotecas de terceiros vendorizadas | `index.html` / `botid-client.js` |
| `functions/` | Cloud Functions (projeto próprio) | `firebase.json` |
| `firebase/` | Regras e índices Firestore/Storage | `firebase.json` |
| `test/` | Testes `npm test` | `package.json` lista cada arquivo |
| `e2e/` | Playwright (projeto próprio) | `e2e/package.json` |
| `scripts/` | `run-tests.sh`, `test-emulator.sh` | `package.json`/CI |
| `docs/` | Documentação operacional | — |
| `docs/archive/` | Cópias históricas `.bak`, sem referência em runtime | — |
| `.github/workflows/` | CI | GitHub |

## Organização feita nesta branch (segura)

- Mapa de pastas completo no `README.md` (o anterior estava desatualizado).
- Este documento (`docs/ESTRUTURA.md`) com o porquê de cada caminho.
- `.gitignore` cobrindo artefatos locais: `.DS_Store`, `*.log`, `coverage/`,
  `preview/`, `test-results/`, `playwright-report/`.
- Nenhum arquivo de runtime foi movido ou renomeado.

## Proposta pendente de aprovação do Leonardo (não executada)

Reorganização maior é possível, mas mexe em caminhos de runtime. Só executar
com aprovação e com testes/E2E provando cada passo:

| De → Para | Impacto |
|---|---|
| `styles.css`, `logo.png`, `logo-nd-hv.svg` → `assets/` | Atualizar `index.html`, `manifest.json`, `sw.js` (cache), `lib/propostas.js` (allowlist `/logo-nd-hv.svg`, `/logo.png`), `modules/crm-calc-cal-docs.js` e propostas já enviadas que apontam para a URL antiga (quebraria logo em proposta antiga, salvo rewrite no `vercel.json`). |
| `botid-client.js` → `modules/` ou `vendor/` | Atualizar `<script>` no `index.html` e o import interno para `vendor/botid-client-core.mjs`; testar BotID em preview antes. |
| `docs/archive/*.bak` → remover | São cópias históricas sem referência (248 KB). Remover limpa, mas perde a cópia fora do histórico do Git (o Git guarda o histórico de qualquer forma). |
| `docs/*.md` → agrupar por tema (`docs/seguranca/`, `docs/operacao/`) | Só links internos de documentação; risco baixo, ganho só estético. |
| `test/*.test.js` → subpastas por área | `package.json` lista cada arquivo explicitamente; atualizar as listas de `test` e `lint` junto. |
| `index.html` monolítico → quebrar em módulos | Maior ganho de manutenção, maior risco: exige E2E completo e conferência visual logado antes de publicar. |
