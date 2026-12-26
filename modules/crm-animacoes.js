/* Animações leves do CRM (25/12/2026): contador, tilt e revelação.
   Só transform/opacity; mobile/touch e prefers-reduced-motion sem efeito. */
(function () {
  'use strict';
  var reduzido = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var fino = window.matchMedia && window.matchMedia('(hover: hover) and (pointer: fine)').matches;
  if (reduzido) return;

  /* Contador: anima do valor anterior até o novo, terminando no texto exato. */
  var alvos = document.querySelectorAll('.dashboard-card h2, .stat-item .num');
  function parse(txt) {
    var m = String(txt).match(/^(.*?)(\d[\d.]*)(?:,(\d+))?(.*)$/);
    if (!m) return null;
    var inteiro = m[2].replace(/\./g, '');
    var dec = m[3] || '';
    return { pre: m[1], pos: m[4], valor: parseFloat(inteiro + (dec ? '.' + dec : '')), casas: dec.length };
  }
  function formatar(p, v) {
    var s = v.toFixed(p.casas);
    var partes = s.split('.');
    partes[0] = partes[0].replace(/\B(?=(\d{3})+(?!\d))/g, '.');
    return p.pre + partes.join(',') + p.pos;
  }
  alvos.forEach(function (el) {
    var atual = el.textContent;
    var obs = new MutationObserver(function () {
      if (el.dataset.animando === '1') return;
      var novo = el.textContent;
      if (novo === atual) return;
      var de = parse(atual), para = parse(novo);
      atual = novo;
      if (!de || !para || de.valor === para.valor) return;
      el.dataset.animando = '1';
      var inicio = null, dur = 700;
      function passo(t) {
        if (!inicio) inicio = t;
        var k = Math.min(1, (t - inicio) / dur);
        var e = 1 - Math.pow(1 - k, 3);
        el.textContent = k === 1 ? novo : formatar(para, de.valor + (para.valor - de.valor) * e);
        if (k < 1) requestAnimationFrame(passo);
        else { el.dataset.animando = ''; atual = novo; }
      }
      requestAnimationFrame(passo);
    });
    obs.observe(el, { childList: true, characterData: true, subtree: true });
  });

  /* Revelação suave dos cards ao entrar na tela. */
  if ('IntersectionObserver' in window) {
    var io = new IntersectionObserver(function (ents) {
      ents.forEach(function (en) {
        if (en.isIntersecting) { en.target.classList.add('crm-revelado'); io.unobserve(en.target); }
      });
    }, { threshold: 0.08 });
    document.querySelectorAll('.dashboard-card, .card-custom, .ranking-card').forEach(function (c) {
      c.classList.add('crm-revelar'); io.observe(c);
    });
  }

  /* Tilt 3D sutil só nos cards do dashboard, só com mouse. */
  if (fino) {
    document.querySelectorAll('.dashboard-card').forEach(function (card) {
      card.classList.add('crm-tilt');
      card.addEventListener('mousemove', function (ev) {
        var r = card.getBoundingClientRect();
        var x = (ev.clientX - r.left) / r.width - 0.5;
        var y = (ev.clientY - r.top) / r.height - 0.5;
        card.style.transform = 'perspective(700px) rotateX(' + (-y * 5).toFixed(2) + 'deg) rotateY(' + (x * 5).toFixed(2) + 'deg) translateY(-2px)';
      });
      card.addEventListener('mouseleave', function () { card.style.transform = ''; });
    });
  }
})();
