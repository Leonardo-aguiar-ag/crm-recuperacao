(function () {
  var area = document.getElementById('propArea');
  var partes = location.pathname.split('/').filter(Boolean);
  var bruto = decodeURIComponent(partes[partes.length - 1] || '');
  var token = bruto.length > 32 ? bruto.slice(-32) : bruto; // token = ultimos 32 chars (slug--token)
  var inicio = Date.now(), paginaMaxima = 1, sessao = Math.random().toString(36).slice(2) + Date.now().toString(36);
  var carregada = false, ultimoEnvioEm = 0, ultimaPaginaEnviada = 0;
  function estado(titulo, texto) {
    area.innerHTML = '<div class="prop-publica-estado"><h1></h1><p></p></div>';
    area.querySelector('h1').textContent = titulo;
    area.querySelector('p').textContent = texto;
  }
  // Beacon economico: a cada 60s, ao esconder/sair da pagina. Troca de
  // pagina so marca a maxima (vai no proximo envio), sem disparar leitura.
  function enviarLeitura() {
    if (!carregada || !/^[A-Za-z0-9_-]{32,64}$/.test(token)) return;
    var agoraMs = Date.now();
    // visibilitychange + pagehide juntos nao duplicam o mesmo beacon.
    if (agoraMs - ultimoEnvioEm < 5000 && paginaMaxima === ultimaPaginaEnviada) return;
    ultimoEnvioEm = agoraMs; ultimaPaginaEnviada = paginaMaxima;
    var corpo = JSON.stringify({ token: token, sessao: sessao,
      segundos: Math.round((agoraMs - inicio) / 1000), pagina: paginaMaxima });
    try {
      if (navigator.sendBeacon) navigator.sendBeacon('/api/propostas?action=leitura', new Blob([corpo], { type: 'application/json' }));
      else fetch('/api/propostas?action=leitura', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: corpo, keepalive: true });
    } catch (e) {}
  }
  function observarPaginas() {
    var paginas = area.querySelectorAll('.prop-pagina');
    if (!paginas.length || !('IntersectionObserver' in window)) return;
    var obs = new IntersectionObserver(function (entradas) {
      entradas.forEach(function (en) {
        if (en.isIntersecting) {
          var idx = Array.prototype.indexOf.call(paginas, en.target) + 1;
          if (idx > paginaMaxima) paginaMaxima = idx;
        }
      });
    }, { threshold: 0.35 });
    paginas.forEach(function (p) { obs.observe(p); });
  }
  setInterval(enviarLeitura, 60000);
  document.addEventListener('visibilitychange', function () { if (document.hidden) enviarLeitura(); });
  window.addEventListener('pagehide', enviarLeitura);
  var cpfEl = document.getElementById('propAceiteCpf');
  cpfEl.addEventListener('input', function () {
    var d = cpfEl.value.replace(/\D/g, '').slice(0, 11);
    cpfEl.value = d.replace(/(\d{3})(\d)/, '$1.$2').replace(/(\d{3})(\d)/, '$1.$2').replace(/(\d{3})(\d{1,2})$/, '$1-$2');
  });
  document.getElementById('propAceiteBtn').addEventListener('click', function () {
    var nome = document.getElementById('propAceiteNome').value.trim();
    var erro = document.getElementById('propAceiteErro');
    erro.textContent = '';
    var btn = document.getElementById('propAceiteBtn'); btn.disabled = true; btn.textContent = 'Confirmando…';
    fetch('/api/propostas?action=aceite', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: token, nome: nome, cpf: cpfEl.value })
    }).then(function (r) { return r.json().then(function (d) { return { ok: r.ok, d: d }; }); })
      .then(function (res) {
        btn.disabled = false; btn.textContent = 'Confirmar interesse';
        if (!res.ok) { erro.textContent = (res.d && res.d.message) || 'Confira nome e CPF.'; return; }
        var ok = document.getElementById('propAceiteOk');
        ok.hidden = false;
        ok.textContent = 'Interesse confirmado, ' + nome.split(' ')[0] + '! O consultor Leonardo já consegue ver seu aceite. Toque em Quero contratar para falar com ele agora.';
        if (res.d.queroContratar) document.getElementById('propQueroContratar').href = res.d.queroContratar;
      }).catch(function () { btn.disabled = false; btn.textContent = 'Confirmar interesse'; erro.textContent = 'Não consegui confirmar agora. Tente de novo ou fale com o consultor.'; });
  });
  if (!/^[A-Za-z0-9_-]{32,64}$/.test(token)) {
    estado('Proposta não encontrada', 'Confira o link ou peça um novo ao consultor Leonardo Aguiar Nogueira Moreira pelo WhatsApp (11) 93415-2666.');
    return;
  }
  fetch('/api/propostas?token=' + encodeURIComponent(token), { headers: { Accept: 'application/json' }, cache: 'no-store' })
    .then(function (r) { return r.json().then(function (d) { return { ok: r.ok, status: r.status, d: d }; }); })
    .then(function (res) {
      if (!res.ok || !res.d.html) {
        estado(res.status === 410 ? 'Proposta expirada' : 'Proposta não encontrada',
          (res.d && res.d.message) || 'Confira o link ou peça um novo ao consultor.');
        return;
      }
      area.innerHTML = res.d.html;
      var resumo = res.d.resumo || {};
      if (resumo.clienteNome) {
        document.title = 'Proposta Hapvida NotreDame — ' + resumo.clienteNome;
        document.getElementById('propAceiteNome').value = resumo.clienteNome;
      }
      if (res.d.queroContratar) document.getElementById('propQueroContratar').href = res.d.queroContratar;
      if (resumo.expiraEm) {
        var validade = document.getElementById('propValidade');
        validade.hidden = false;
        validade.textContent = 'Proposta válida até ' + new Date(resumo.expiraEm).toLocaleDateString('pt-BR') +
          ' (' + resumo.validadeDias + ' dias). Depois disso, peça uma nova ao consultor.';
      }
      document.getElementById('propAceite').hidden = false;
      if (resumo.aceitou) {
        var ok = document.getElementById('propAceiteOk');
        ok.hidden = false;
        ok.textContent = 'Seu interesse já foi confirmado nesta proposta.';
      }
      carregada = true;
      observarPaginas();
    })
    .catch(function () {
      estado('Não consegui abrir a proposta', 'Verifique sua conexão e tente de novo. Se continuar, fale com o consultor pelo WhatsApp (11) 93415-2666.');
    });
})();
