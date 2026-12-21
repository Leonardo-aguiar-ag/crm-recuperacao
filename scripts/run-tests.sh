#!/bin/sh
set +e
node --test test/security.test.js test/parcelas.test.js test/site-lead.test.js test/site-config.test.js test/site-integracao.test.js test/meta-ads.test.js test/pages.test.js test/login.test.js test/login-seguranca.test.js test/contraste.test.js test/erros.test.js test/meta-melhorias.test.js test/alertas-backup.test.js test/quota.test.js test/integracoes.test.js test/funil-meta-aniv.test.js test/calc-cal-docs.test.js test/propostas.test.js test/periodos.test.js test/whatsapp-atendimento.test.js test/site-insights.test.js test/meta-operacoes.test.js test/site-pagina-filtro.test.js test/meta-venda.test.js test/itens-789.test.js test/mfa-reauth.test.js test/firestore-cargas.test.js test/sidebar.test.js test/melhorias-6.test.js test/painel-conectado.test.js test/http-security.test.js test/upload-security.test.js test/equipe.test.js test/equipe-ui.test.js test/leads-filtros.test.js test/botoes.test.js test/foto-perfil.test.js test/botid.test.js test/operacao.test.js > /tmp/tests-ci.log 2>&1
code=$?
cat /tmp/tests-ci.log
if [ "$code" -ne 0 ]; then
  echo "::error::Alertar falha do CI"
  grep -a -m 8 -E "not ok|evaluation error" /tmp/tests-ci.log | while IFS= read -r line; do echo "::error::$line"; done
fi
exit $code
