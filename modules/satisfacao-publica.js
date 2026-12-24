/* Pagina publica da pesquisa de satisfacao (item 48): o cliente da
   nota 1-5 e comentario pelo token do link. Sem login, sem CRM, sem
   dado de outro cliente. Nada e enviado automaticamente. */
(function () {
  'use strict';
  var card = document.getElementById('sfCard');
  var partes = location.pathname.split('/').filter(Boolean);
  var token = partes[partes.length - 1] || '';
  var nota = 0;
  var dados = null;
  var ROTULOS = { 1: 'ruim', 2: 'fraco', 3: 'ok', 4: 'bom', 5: 'ótimo' };

  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }
  function erroHtml(mensagem) {
    card.innerHTML = '<h2>Não consegui abrir este link</h2><p>' + esc(mensagem) + '</p>'
      + '<a class="sf-btn sf-whats" href="https://wa.me/5511934152666" target="_blank" rel="noopener noreferrer">Falar com o consultor no WhatsApp</a>';
  }
  function render() {
    if (!dados) return;
    if (dados.status === 'expirado') {
      erroHtml('Este link expirou. Chame o consultor Leonardo no WhatsApp (11) 93415-2666 se quiser avaliar o atendimento.');
      return;
    }
    var nome = dados.primeiroNome ? esc(dados.primeiroNome) + ', ' : '';
    if (dados.status === 'respondido') {
      card.innerHTML = '<h2>Obrigado pela avaliação!</h2>'
        + '<div class="sf-ok">Sua nota ' + esc(dados.nota) + '/5 foi registrada. '
        + 'Ela ajuda a melhorar o atendimento.</div>'
        + '<p>Se precisar de qualquer coisa do seu plano, é só chamar.</p>'
        + '<a class="sf-btn sf-whats" href="https://wa.me/5511934152666" target="_blank" rel="noopener noreferrer">Falar com o consultor no WhatsApp</a>';
      return;
    }
    var botoes = [1, 2, 3, 4, 5].map(function (n) {
      return '<button type="button" class="sf-nota" data-nota="' + n + '" aria-pressed="'
        + (nota === n ? 'true' : 'false') + '">' + n + '<small>' + ROTULOS[n] + '</small></button>';
    }).join('');
    card.innerHTML =
      '<h2>' + nome + 'como foi o atendimento?</h2>'
      + '<p>Atendimento com ' + esc(dados.consultorNome || 'Leonardo Aguiar')
      + ', Especialista em Planos de Saúde. Toque na nota e, se quiser, conte o motivo.</p>'
      + '<div class="sf-notas" role="group" aria-label="Nota de 1 a 5">' + botoes + '</div>'
      + '<label for="sfComentario"><strong>Comentário (opcional)</strong></label>'
      + '<textarea class="sf-comentario" id="sfComentario" maxlength="1000" '
      + 'placeholder="O que foi bom? O que pode melhorar?"></textarea>'
      + '<label class="sf-honeypot" aria-hidden="true">Não preencha<input id="sfWebsite" tabindex="-1" autocomplete="off"></label>'
      + '<p class="sf-erro" id="sfErro" role="alert"></p>'
      + '<button type="button" class="sf-btn sf-enviar" id="sfEnviar"' + (nota ? '' : ' disabled') + '>Enviar avaliação</button>'
      + '<a class="sf-btn sf-whats" href="https://wa.me/5511934152666" target="_blank" rel="noopener noreferrer">Falar com o consultor no WhatsApp</a>';
    card.querySelectorAll('[data-nota]').forEach(function (botao) {
      botao.addEventListener('click', function () {
        nota = Number(botao.getAttribute('data-nota'));
        var comentario = (document.getElementById('sfComentario') || {}).value || '';
        render();
        var campo = document.getElementById('sfComentario');
        if (campo) campo.value = comentario;
      });
    });
    document.getElementById('sfEnviar').addEventListener('click', enviar);
  }
  function enviar() {
    var erro = document.getElementById('sfErro');
    var enviarBtn = document.getElementById('sfEnviar');
    if (!nota) { if (erro) erro.textContent = 'Escolha uma nota de 1 a 5.'; return; }
    if (enviarBtn) enviarBtn.disabled = true;
    fetch('/api/pos-venda?op=satisfacao-responder', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        token: token,
        nota: nota,
        comentario: (document.getElementById('sfComentario') || {}).value || '',
        website: (document.getElementById('sfWebsite') || {}).value || ''
      })
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) {
        if (!r.ok || !d.ok) throw new Error(d.message || 'Não foi possível enviar agora.');
        dados = d;
        render();
      });
    }).catch(function (e) {
      if (erro) erro.textContent = e.message;
      if (enviarBtn) enviarBtn.disabled = false;
    });
  }
  if (!token || token === 'satisfacao') { erroHtml('Link incompleto. Peça um novo link ao consultor.'); return; }
  fetch('/api/pos-venda?op=satisfacao-publico&token=' + encodeURIComponent(token))
    .then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) {
        if (!r.ok || !d.ok) throw new Error(d.message || 'Link de pesquisa não encontrado.');
        dados = d;
        render();
      });
    })
    .catch(function (e) { erroHtml(e.message); });
})();
