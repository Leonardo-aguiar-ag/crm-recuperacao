# E2E do CRM Recupera AI (Playwright, 100% local)

Prova automatizada de isolamento/papéis e das melhorias 22/12/2026 sem
tocar produção, Firebase real, WhatsApp/Meta ou dado de cliente.

## Como rodar

```bash
cd e2e
npm install
npx playwright install chromium   # uma vez
npm test
```

O `playwright.config.js` sobe `server.js` em `127.0.0.1:4177` servindo a
worktree (fallback SPA + `/proposta/<token>`). `/api/*` **não** executa no
servidor local: é mockado via `page.route`.

## Como funciona o mock

- `fixtures/seed.js` — usuários/leads/clientes fictícios (`example.invalid`,
  telefones `90000-0000`, senha de teste pública). Organização = uid do
  gerente dono; há outra base para provar isolamento entre organizações.
- `fixtures/firebase-fake.js` — substitui os scripts compat do gstatic
  (Auth/Firestore/App Check em `localStorage`). Rede externa é bloqueada:
  CDN vira stub, o resto é abortado. Service worker desativado no teste.
- `fixtures/firebase-modular.js` — SDK modular fake (login Google/MFA;
  código TOTP fictício aceito: `123456`, só neste mock).
- `helpers/crm.js` — mock de `POST /api/equipe` espelhando o escopo de
  `lib/equipe.js` (`podeLerRegistro`/`validateAssign`/`canManage`) e de
  `/api/propostas` por token. **Se a regra real mudar, atualize o mock** —
  ele prova o comportamento do front + contrato, não as regras Firestore
  (essas têm `test/emulator-security.test.js`, que exige Java/emulador).

## Cobertura

- `tests/login-papeis.spec.js` — gerente dono, gerente de equipe,
  supervisor, vendedor (só atribuídos; busca não vaza), pendente,
  bloqueado, senha errada, troca de conta sem vazar base, solicitar acesso.
- `tests/distribuicao-status.spec.js` — gerente distribui da fila e aprova
  pendente; status + histórico persistem; vendedor não escreve/transfere
  fora do escopo (403); supervisor só dentro da equipe.
- `tests/proposta-site-mfa.spec.js` — proposta por token válido/inválido/
  expirado sem abrir o CRM; Site Hapvida só do dono (menu + rota direta);
  MFA opcional (sem código entra; com código certo entra; errado não).
- `tests/melhorias.spec.js` — fila de follow-up, qualidade/origem/
  financeiro dry-run, push desativado, screenshots desktop/mobile em
  `screenshots/` (ícones Bootstrap não carregam no mock de CDN; layout e
  fontes são os reais de `styles.css`).

## Não coberto aqui

Login Google real, regras Firestore no emulador, upload de foto/anexo,
push real, qualquer coisa em produção.
