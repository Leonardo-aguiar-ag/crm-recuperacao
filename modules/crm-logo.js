/* Logo adaptável (25/12/2026): gerente faz upload em Meu Perfil >
   Aparência; a logo salva aparece na sidebar, login e header pra
   equipe toda, sem distorcer (object-fit: contain). Sem logo
   personalizada, vale o padrão Hapvida NotreDame. */
(function () {
  'use strict';
  var PADRAO = '/logo-nd-hv.png?v=20261225-logo-limpa';
  var CACHE_KEY = 'crm-logo-personalizada';
  var MAX_BYTES = 280 * 1024;
  var pendente = ''; // data URL do preview ainda não salvo

  function aplicar(dataUrl) {
    var src = dataUrl || PADRAO;
    document.querySelectorAll('img[data-crm-logo]').forEach(function (img) {
      img.src = src;
      img.style.objectFit = 'contain';
    });
    var preview = document.getElementById('crmLogoPreview');
    if (preview) preview.src = src;
    var estado = document.getElementById('crmLogoEstado');
    if (estado) estado.textContent = dataUrl
      ? 'Logo personalizada em uso na sidebar, login e header.'
      : 'Logo padrão Hapvida NotreDame em uso.';
    try {
      if (dataUrl) localStorage.setItem(CACHE_KEY, dataUrl);
      else localStorage.removeItem(CACHE_KEY);
    } catch (e) {}
  }

  function carregar() {
    try {
      var cache = localStorage.getItem(CACHE_KEY);
      if (cache && cache.indexOf('data:image/') === 0) aplicar(cache);
    } catch (e) {}
    fetch('/api/crm-logo', { headers: { Accept: 'application/json' } })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (d) { if (d && d.ok) aplicar(d.logoDataUrl || ''); })
      .catch(function () {});
  }

  // Reduz mantendo proporção e transparência: máx 800x400, PNG; se
  // passar do teto, tenta WebP/JPEG com qualidade menor.
  function adaptar(file) {
    return new Promise(function (resolve, reject) {
      if (!/^image\//.test(file.type || '')) return reject(new Error('Escolha uma imagem PNG, JPG ou WebP.'));
      if (file.size > 15 * 1024 * 1024) return reject(new Error('Imagem maior que 15 MB. Reduza antes de enviar.'));
      var url = URL.createObjectURL(file);
      var img = new Image();
      img.onload = function () {
        URL.revokeObjectURL(url);
        var escala = Math.min(1, 800 / img.naturalWidth, 400 / img.naturalHeight);
        var canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(img.naturalWidth * escala));
        canvas.height = Math.max(1, Math.round(img.naturalHeight * escala));
        canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
        var tentativas = [
          ['image/png', undefined], ['image/webp', 0.9], ['image/webp', 0.75],
          ['image/jpeg', 0.85], ['image/jpeg', 0.7]
        ];
        var i = 0;
        (function tentar() {
          if (i >= tentativas.length) return reject(new Error('Não foi possível adaptar essa imagem. Envie uma menor.'));
          var t = tentativas[i++];
          var dataUrl = canvas.toDataURL(t[0], t[1]);
          var bytes = Math.round((dataUrl.length - dataUrl.indexOf(',') - 1) * 3 / 4);
          if (bytes <= MAX_BYTES) return resolve(dataUrl);
          tentar();
        })();
      };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error('Não foi possível ler essa imagem. Envie PNG, JPG ou WebP.')); };
      img.src = url;
    });
  }

  function ehGerente() {
    return typeof window._ehGerenteEquipe === 'function' && window._ehGerenteEquipe();
  }

  async function chamarApi(metodo, corpo) {
    if (!window.currentUser) throw new Error('Faça login para trocar a logo.');
    var token = await window.currentUser.getIdToken();
    var r = await fetch('/api/crm-logo', {
      method: metodo,
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: corpo ? JSON.stringify(corpo) : undefined
    });
    var d = {};
    try { d = await r.json(); } catch (e) {}
    if (!r.ok) throw new Error(d.error || ('Falha ao salvar a logo (' + r.status + ').'));
    return d;
  }

  function ligarUi() {
    var input = document.getElementById('crmLogoInput');
    if (!input || input.dataset.ligado) return;
    input.dataset.ligado = '1';
    var btnSalvar = document.getElementById('crmLogoSalvar');
    var btnPadrao = document.getElementById('crmLogoPadrao');
    input.addEventListener('change', async function () {
      var file = input.files && input.files[0];
      input.value = '';
      if (!file) return;
      if (!ehGerente()) return window.showToast && showToast('Trocar a logo é só do gerente.', 'warning');
      try {
        pendente = await adaptar(file);
        var preview = document.getElementById('crmLogoPreview');
        if (preview) preview.src = pendente;
        if (btnSalvar) btnSalvar.disabled = false;
        var estado = document.getElementById('crmLogoEstado');
        if (estado) estado.textContent = 'Pré-visualização pronta. Clique em "Salvar logo" para aplicar pra equipe.';
      } catch (e) {
        window.showToast && showToast(e.message, 'danger', 6000);
      }
    });
    if (btnSalvar) btnSalvar.addEventListener('click', async function () {
      if (!pendente) return;
      if (!ehGerente()) return window.showToast && showToast('Trocar a logo é só do gerente.', 'warning');
      btnSalvar.disabled = true;
      try {
        var d = await chamarApi('POST', { logoDataUrl: pendente });
        pendente = '';
        aplicar(d.logoDataUrl || '');
        window.showToast && showToast('Logo atualizada pra equipe toda!', 'success');
      } catch (e) {
        btnSalvar.disabled = false;
        window.showToast && showToast(e.message, 'danger', 6000);
      }
    });
    if (btnPadrao) btnPadrao.addEventListener('click', async function () {
      if (!ehGerente()) return window.showToast && showToast('Trocar a logo é só do gerente.', 'warning');
      try {
        await chamarApi('DELETE');
        pendente = '';
        if (btnSalvar) btnSalvar.disabled = true;
        aplicar('');
        window.showToast && showToast('Logo padrão Hapvida NotreDame restaurada.', 'success');
      } catch (e) {
        window.showToast && showToast(e.message, 'danger', 6000);
      }
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () { carregar(); ligarUi(); });
  } else { carregar(); ligarUi(); }

  window.crmLogo = { aplicar: aplicar, carregar: carregar, adaptar: adaptar };
})();
