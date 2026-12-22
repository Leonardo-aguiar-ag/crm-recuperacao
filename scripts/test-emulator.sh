#!/bin/sh
# Testes de regras no emulador (Firestore + Storage), projeto demo.
# Requer Java (CI instala Java 21). Sem Java local, rode npm test
# (testes unitarios/estaticos de papel e regras em test/pacote111.test.js).
set -eu
cd "$(dirname "$0")/.."
exec npx firebase emulators:exec --only firestore,storage \
  --project demo-crm-recuperacao \
  "node --test test/emulator-security.test.js"
