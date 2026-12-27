# Segurança de login do CRM (checklist @devvithor × Firebase Auth)

| Item do vídeo | Como fica no CRM |
|---|---|
| Hash de senha (bcrypt etc.) | Quem guarda a senha é o **Firebase Auth** (hash no servidor do Google). O CRM nunca armazena, recebe no backend nem loga senha. A API de tentativas recusa payload com campo de senha. |
| Mensagem de erro genérica | "E-mail ou senha não conferem" igual para e-mail inexistente, senha errada, credencial inválida e conta desativada. Sem código técnico na tela (o código enumerava usuário). Recuperação de senha também responde igual exista ou não a conta. |
| Limite de tentativas | Três camadas: (1) Firebase Auth `auth/too-many-requests`; (2) servidor `api/login-seguranca`: atraso progressivo por **conta+IP** (3ª falha 30s, 4ª 1min, 5ª 2min, 6ª 5min, teto 10min, janela 15min) — por IP para um terceiro não travar o dono; (3) atraso local igual no navegador. Bloqueio sempre temporário. |
| Token expira / HTTPS | ID token Firebase expira em ~1h e é conferido no servidor (`lib/firebase-auth.js`, assinatura/issuer/audiência/exp). Site só HTTPS na Vercel com HSTS (`vercel.json`). Sessão do navegador é do Firebase Auth (refresh token revogável no console). |
| Log de tentativas | Documento agregado `login_tentativas/{hashConta_hashIP}`: contadores, últimas 20 tentativas (hora/resultado/método/categoria), **sem senha, sem e-mail e sem IP crus** (HMAC/SHA-256). Retenção 30 dias (`expiraEmMs`, apagado oportunisticamente). Leitura só do dono pelas regras; escrita só servidor. Custo: 1 leitura para verificar, 1 leitura + 1 escrita por falha/sucesso. |
| 2FA | Fluxo TOTP pronto no CRM (Meu Perfil → MFA): reautenticação, e-mail verificado, QR gerado **localmente** (a chave secreta nunca vai para serviço externo), login pede o código quando o fator está cadastrado. Falta ativar no Firebase (abaixo). |

## Pendências manuais (só o dono, no console)

1. **Ativar MFA/TOTP no Firebase** — exige upgrade para *Firebase
   Authentication with Identity Platform* (Spark: limite 3.000 usuários
   ativos/dia, folgado para 1 usuário; Blaze: grátis até 50 mil MAU):
   Firebase Console → projeto `crm-recuperacao` → Authentication →
   Settings → upgrade Identity Platform. Depois habilitar TOTP via
   Admin SDK/REST (`multiFactorConfig.providerConfigs` com
   `state: ENABLED`, `totpProviderConfig.adjacentIntervals: 1` —
   o padrão 5 aceita janela larga demais). Sem isso, o botão de MFA
   mostra erro amigável e o login segue normal (não trava o dono).
2. **Publicar as regras do Firestore** atualizadas
   (`firebase/firestore.rules`, coleção `login_tentativas`):
   `firebase deploy --only firestore:rules` logado na conta dona do
   projeto, ou colar no console. Até publicar, o log funciona (escrita
   é do servidor), mas a leitura pelo dono fica negada pela regra
   genérica — nada quebra.
3. Opcional: variável `CRM_LOGIN_HASH_SECRET` (32+ caracteres) na
   Vercel para HMAC dos hashes; sem ela usa `PROPOSTAS_CPF_HMAC_SECRET`
   ou SHA-256 com domínio fixo.
4. Depois de ativar o MFA: Meu Perfil → Configurar aplicativo
   autenticador → escanear QR → confirmar código → sair e entrar de
   novo para validar. Guardar a chave manual em local seguro.

## v2 (27/12/2026, vídeos @ayres.sec + @edusites)

- **Spraying/distribuído:** contadores `login_contadores/{conta,faixa}_*`
  (HMAC, sem e-mail/IP crus): conta com teto baixo de 60s (ninguém trava
  o dono de propósito), faixa de IP /24·/64 até 10min, espera sempre
  temporária e combinada com o v1 conta+IP. Sem `CRM_LOGIN_HASH_SECRET`
  (ou `PROPOSTAS_CPF_HMAC_SECRET`) os contadores v2 não gravam, por
  desenho, e vale só o v1. Sucesso autenticado zera conta+faixa.
  Contador pela senha tentada NÃO foi implementado: exige a senha passar
  pelo servidor (hoje login é direto no Firebase e a API recusa senha);
  só com aprovação específica do dono da mudança de arquitetura.
- **Senha vazada (stuffing):** k-anonymity HIBP no navegador
  (`modules/crm-senha-vazada.js`, só prefixo SHA-1 sai): bloqueia no
  cadastro e na troca de senha; no login é sinal — avisa e sugere troca,
  sem bloquear o dono. Falha de rede não trava login.
- **Troca de e-mail/senha:** exige senha atual (reauth); e-mail novo via
  `verifyBeforeUpdateEmail` (só muda após confirmar no novo e-mail).
- **Código de confirmação:** biblioteca pronta (6 dígitos/10min/uso
  único/invalida após 5 erros, contador único `login_codigos`) — nenhuma
  rota própria usa código hoje além do TOTP do Firebase; regras já
  fecham a coleção para o cliente.
- **Regras:** publicar `firebase/firestore.rules` atualizado
  (`login_contadores` leitura só dono, `login_codigos` fechada).
- Passkey: não nativo neste fluxo Firebase; evolução à parte, TOTP cobre.
- Exclusão de conta no app apagando dados pessoais: não implementada
  (página `exclusao-de-dados.html` segue o caminho); ação destrutiva
  precisa de desenho/aprovação próprios.
