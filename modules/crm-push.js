/* Push mobile (item 8, 22/12/2026) — código pronto, DESATIVADO por padrão.
   Só ativa com chave pública VAPID configurada (meta[name=crm-push-vapid]
   ou window.CRM_PUSH_VAPID_PUBLIC_KEY) + clique explícito do usuário +
   servidor com PUSH_ENABLED=true. Sem chave: botão explica o passo manual
   e nada é pedido ao navegador. Nenhum push real sai daqui. */
(function (root, factory) {
  var api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.crmPush = api;
})(typeof globalThis !== 'undefined' ? globalThis : null, function () {
  'use strict';

  function chavePublica() {
    if (typeof window !== 'undefined' && window.CRM_PUSH_VAPID_PUBLIC_KEY) {
      return String(window.CRM_PUSH_VAPID_PUBLIC_KEY).trim();
    }
    if (typeof document !== 'undefined') {
      var meta = document.querySelector('meta[name="crm-push-vapid"]');
      if (meta && meta.content) return meta.content.trim();
    }
    return '';
  }
  function suportado() {
    return typeof window !== 'undefined'
      && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  }
  function estado() {
    if (!suportado()) return { estado: 'nao-suportado', mensagem: 'Este navegador não suporta push. No iPhone, instale o CRM na tela inicial (iOS 16.4+).' };
    if (!chavePublica()) return { estado: 'sem-chave', mensagem: 'Push ainda não ativado: falta a chave pública VAPID (passo manual do Leonardo, ver docs/push-mobile.md).' };
    if (Notification.permission === 'denied') return { estado: 'negado', mensagem: 'Notificações bloqueadas neste aparelho. Libere nas configurações do navegador/app.' };
    if (Notification.permission === 'granted') return { estado: 'permitido', mensagem: 'Permissão concedida neste aparelho.' };
    return { estado: 'pronto', mensagem: 'Pronto para ativar neste aparelho.' };
  }
  function urlBase64ParaUint8(base64) {
    var padding = '='.repeat((4 - (base64.length % 4)) % 4);
    var bruto = atob((base64 + padding).replace(/-/g, '+').replace(/_/g, '/'));
    var saida = new Uint8Array(bruto.length);
    for (var i = 0; i < bruto.length; i++) saida[i] = bruto.charCodeAt(i);
    return saida;
  }

  // Ativa SÓ neste aparelho, após clique. Envia a inscrição ao servidor
  // autenticado; se o servidor estiver desligado (501), desfaz a inscrição.
  async function buscarChavePublica() {
    if (chavePublica()) return chavePublica();
    try {
      var r = await fetch('/api/push');
      var dados = await r.json().catch(function () { return {}; });
      if (dados && dados.vapidPublicKey) {
        window.CRM_PUSH_VAPID_PUBLIC_KEY = String(dados.vapidPublicKey).trim();
      }
    } catch (e) { /* sem chave: estado explica o passo manual */ }
    return chavePublica();
  }
  async function ativarNesteAparelho() {
    await buscarChavePublica();
    var atual = estado();
    if (atual.estado === 'nao-suportado' || atual.estado === 'sem-chave' || atual.estado === 'negado') {
      return atual;
    }
    var permissao = await Notification.requestPermission();
    if (permissao !== 'granted') return { estado: 'negado', mensagem: 'Permissão não concedida.' };
    var registro = await navigator.serviceWorker.register('/sw.js');
    await navigator.serviceWorker.ready;
    var inscricao = await registro.pushManager.getSubscription()
      || await registro.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ParaUint8(chavePublica()),
      });
    var usuario = window.currentUser || (window.auth && window.auth.currentUser);
    if (!usuario) return { estado: 'sem-login', mensagem: 'Entre no CRM antes de ativar o push.' };
    var token = await usuario.getIdToken();
    var resposta = await fetch('/api/push', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify({ action: 'subscribe', subscription: inscricao.toJSON() }),
    });
    if (!resposta.ok) {
      try { await inscricao.unsubscribe(); } catch (e) { /* já desfeita */ }
      var dados = await resposta.json().catch(function () { return {}; });
      return { estado: 'servidor-desligado', mensagem: dados.message || 'Servidor de push não ativado.' };
    }
    return { estado: 'ativo', mensagem: 'Push ativado neste aparelho para lead novo e follow-up vencendo.' };
  }

  var api = { chavePublica: chavePublica, buscarChavePublica: buscarChavePublica, suportado: suportado, estado: estado, ativarNesteAparelho: ativarNesteAparelho };

  if (typeof document !== 'undefined') {
    function montarBotao() {
      var analises = document.getElementById('analisesTab');
      if (!analises || document.getElementById('crmPushPainel')) return;
      var atual = estado();
      var painel = document.createElement('section');
      painel.id = 'crmPushPainel';
      painel.className = 'card card-custom mb-4';
      painel.innerHTML = '<h6 class="fw-bold">📲 Push mobile (lead novo e follow-up vencendo)</h6>'
        + '<p class="small text-muted" id="crmPushEstado">' + atual.mensagem + '</p>'
        + '<button type="button" class="btn btn-outline-primary" id="crmPushAtivar"'
        + (atual.estado === 'nao-suportado' ? ' disabled aria-disabled="true"' : '')
        + '>Ativar push neste aparelho</button>';
      analises.appendChild(painel);
      var btn = document.getElementById('crmPushAtivar');
      if (btn) btn.addEventListener('click', async function () {
        btn.disabled = true;
        var resultado = await ativarNesteAparelho().catch(function (e) {
          return { mensagem: 'Não consegui ativar agora: ' + (e && e.message || e) };
        });
        document.getElementById('crmPushEstado').textContent = resultado.mensagem;
        btn.disabled = false;
      });
    }
    api.montarBotao = montarBotao;
    if (document.readyState !== 'loading') montarBotao();
    else document.addEventListener('DOMContentLoaded', montarBotao);
    document.addEventListener('click', function (e) {
      var link = e.target.closest && e.target.closest('.sidebar .nav-link');
      if (link) setTimeout(montarBotao, 350);
    });
  }

  return api;
});
