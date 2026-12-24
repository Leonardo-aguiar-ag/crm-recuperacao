# CRM Recuperação

## Organização das pastas

Mapa completo e proposta de reorganização futura: [docs/ESTRUTURA.md](docs/ESTRUTURA.md).

| Pasta / arquivo | O que é |
|---|---|
| `index.html`, `styles.css`, `sw.js`, `manifest.json`, `logo.png`, `logo-nd-hv.svg`, `.nojekyll` | App do CRM (PWA). **Ficam na raiz**: são servidos pela Vercel/Firebase Hosting e referenciados por caminho absoluto/relativo no HTML, no service worker e nas propostas. Não mover sem atualizar todas as referências. |
| `proposta.html` | Página pública da proposta (link do cliente). Raiz, pelo mesmo motivo. |
| `botid-client.js`, `vendor/` | Cliente BotID e bibliotecas de terceiros vendorizadas (qrcode). Referenciados pelo `index.html`. |
| `modules/` | Módulos JavaScript do frontend (carregados pelo `index.html`). |
| `assets/data/` | Tabelas de preços por praça (JSON) usadas pelo cotador. |
| `api/` | Endpoints serverless da Vercel (`/api/...`). A Vercel exige esta pasta na raiz. |
| `lib/` | Código compartilhado pelos endpoints `api/` (imports relativos `../lib/...`). |
| `functions/` | Cloud Functions do Firebase (projeto próprio, com `package.json` dele). |
| `firebase/` | Regras do Firestore/Storage e índices. |
| `firebase.json`, `firebase-init.json`, `vercel.json` | Configuração Firebase/Vercel. **Raiz obrigatória** das duas plataformas. |
| `test/` | Testes unitários/estruturais (`npm test`). |
| `e2e/` | Testes Playwright (projeto próprio). |
| `scripts/` | Scripts de teste/emulador. |
| `docs/` | Documentação operacional; `docs/archive/` guarda cópias históricas (`.bak`), sem uso em runtime. |
| `.github/workflows/` | CI. |

## Publicar no Firebase

```bash
cd functions && npm install && cd ..
firebase deploy --only firestore:rules,firestore:indexes,storage
firebase deploy --only functions
firebase deploy --only hosting
```

## Upload de anexos no Vercel Blob

Os anexos de clientes são enviados pelas funções `api/blob-upload.js` e `api/blob-download.js` para um Blob Store privado da Vercel. O login do Firebase é validado no servidor antes do upload e antes da leitura, e o Firestore guarda apenas os metadados (`nome`, `pathname`, tipo e tamanho).

No projeto Vercel, conecte o Blob Store `crm-recuperacao-blob` ao projeto e confirme a variável `BLOB_READ_WRITE_TOKEN` nos ambientes **Production** e **Preview**. Não coloque o valor dessa variável no GitHub ou no `index.html`.

O upload atual aceita PDF, imagens, Word e Excel até **4,5 MB por arquivo**, limite do upload pelo servidor da Vercel. Anexos antigos que ainda tenham apenas `url` continuam sendo abertos normalmente pelo CRM.

## Vercel Web Analytics

O `index.html` inclui o script oficial do Vercel Web Analytics para registrar visitantes e visualizações de página. No painel da Vercel, abra **Analytics** do projeto e clique em **Enable**; depois de um novo deploy, os dados podem levar alguns segundos para aparecer.

## Proteção BotID

Os endpoints Vercel de arquivos (`/api/blob-upload`, `/api/blob-download` e `/api/blob-delete`) exigem token Firebase de dono/membro ativo da equipe e usam o BotID para classificar requisições automatizadas. Membro ativo autenticado não é barrado por falso positivo do BotID (ex.: Brave Shields bloqueia o fingerprint e classificava o dono logado como robô, recusando a foto de perfil); sem prova de membro ativo (sem token, pendente, bloqueado), o bloqueio anti-robô continua valendo. O frontend estático carrega `botid-client.js`, que inicializa o cliente BotID e anexa os headers necessários às chamadas protegidas.

Para ativar a proteção em produção, publique a aplicação em um projeto Vercel com o BotID habilitado. Em desenvolvimento local, o BotID retorna `isBot: false` por padrão, conforme o comportamento documentado pelo pacote. Não remova a inicialização do cliente: sem ela, as chamadas legítimas não terão os headers de classificação.
