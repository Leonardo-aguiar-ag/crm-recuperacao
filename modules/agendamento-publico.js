/* Pagina publica de agendamento (item 27): o cliente escolhe,
   cancela ou remarca pelo token do link. Sem login, sem CRM, sem
   dado de outro cliente. Nada e enviado automaticamente. */
(function () {
  'use strict';
  var card = document.getElementById('agCard');
  var partes = location.pathname.split('/').filter(Boolean);
  var token = partes[partes.length - 1] || '';
  var selecionado = '';
  var dados = null;

  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }
  function erroHtml(mensagem) {
    card.innerHTML = '<h2>Não consegui abrir este link</h2><p>' + esc(mensagem) + '</p>'
      + '<a class="ag-btn ag-whats" href="https://wa.me/5511934152666" target="_blank" rel="noopener noreferrer">Falar com o consultor no WhatsApp</a>';
  }
  function render() {
    if (!dados) return;
    if (dados.status === 'expirado') {
      erroHtml('Este link expirou. Chame o consultor Leonardo no WhatsApp (11) 93415-2666 para receber novos horários.');
      return;
    }
    var nome = dados.primeiroNome ? esc(dados.primeiroNome) + ', ' : '';
    var agendado = dados.status === 'agendado';
    var horarios = (dados.horarios || []).map(function (h) {
      var ativo = selecionado === h.id || (!selecionado && dados.escolhidoId === h.id);
      return '<button type="button" class="ag-horario" data-horario="' + esc(h.id)
        + '" aria-pressed="' + (ativo ? 'true' : 'false') + '">' + esc(h.rotulo) + '</button>';
    }).join('');
    card.innerHTML =
      '<h2>' + nome + 'escolha um horário</h2>'
      + '<p>Conversa com ' + esc(dados.consultorNome || 'Leonardo Aguiar')
      + ', Especialista em Planos de Saúde. Toque em um horário e confirme — '
      + 'dá para remarcar ou cancelar por este mesmo link.</p>'
      + (agendado ? '<div class="ag-ok">Horário reservado: ' + esc(dados.escolhidoRotulo)
        + '. Para mudar, escolha outro horário abaixo e confirme.</div>' : '')
      + (dados.status === 'cancelado'
        ? '<div class="ag-ok">Agendamento cancelado. Se quiser, escolha um novo horário abaixo.</div>' : '')
      + (horarios
        ? '<div class="ag-horarios" role="group" aria-label="Horários livres">' + horarios + '</div>'
        : '<p>Nenhum horário livre neste link agora. Chame o consultor no WhatsApp para combinar outro momento.</p>')
      + '<label class="ag-honeypot" aria-hidden="true">Não preencha<input id="agWebsite" tabindex="-1" autocomplete="off"></label>'
      + '<p class="ag-erro" id="agErro" role="alert"></p>'
      + (horarios ? '<button type="button" class="ag-btn ag-confirmar" id="agConfirmar"'
        + (selecionado || dados.escolhidoId ? '' : ' disabled') + '>'
        + (agendado ? 'Confirmar remarcação' : 'Confirmar horário') + '</button>' : '')
      + (agendado ? '<button type="button" class="ag-btn ag-cancelar" id="agCancelar">Cancelar agendamento</button>' : '')
      + '<a class="ag-btn ag-whats" href="https://wa.me/5511934152666" target="_blank" rel="noopener noreferrer">Falar com o consultor no WhatsApp</a>';
    card.querySelectorAll('[data-horario]').forEach(function (botao) {
      botao.addEventListener('click', function () {
        selecionado = botao.getAttribute('data-horario');
        render();
      });
    });
    var confirmar = document.getElementById('agConfirmar');
    if (confirmar) confirmar.addEventListener('click', function () { enviar('escolher'); });
    var cancelar = document.getElementById('agCancelar');
    if (cancelar) cancelar.addEventListener('click', function () { enviar('cancelar'); });
  }
  function enviar(op) {
    var erro = document.getElementById('agErro');
    var confirmar = document.getElementById('agConfirmar');
    if (confirmar) confirmar.disabled = true;
    fetch('/api/agendamento?op=' + op, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        token: token,
        horarioId: selecionado || (dados && dados.escolhidoId) || '',
        website: (document.getElementById('agWebsite') || {}).value || ''
      })
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) {
        if (!r.ok || !d.ok) throw new Error(d.message || 'Não foi possível concluir agora.');
        dados = d;
        selecionado = '';
        render();
      });
    }).catch(function (e) {
      if (erro) erro.textContent = e.message;
      if (confirmar) confirmar.disabled = false;
    });
  }
  if (!token || token === 'agendar') { erroHtml('Link incompleto. Peça um novo link ao consultor.'); return; }
  fetch('/api/agendamento?op=publico&token=' + encodeURIComponent(token))
    .then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) {
        if (!r.ok || !d.ok) throw new Error(d.message || 'Link de agendamento não encontrado.');
        dados = d;
        render();
      });
    })
    .catch(function (e) { erroHtml(e.message); });
})();
