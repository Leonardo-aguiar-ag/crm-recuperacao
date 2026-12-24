/* Interligações: WhatsApp atendimento e Google Agenda. Sem envio automático. */
(function (global) {
  'use strict';
  function normalizarTelefoneWhats(tel) {
    var d = String(tel || '').replace(/\D/g, '');
    if (!d) return '';
    if (d.indexOf('55') === 0 && (d.length === 12 || d.length === 13)) return d;
    if (d.length === 10 || d.length === 11) return '55' + d;
    return d.length >= 12 && d.length <= 15 && d[0] !== '0' ? d : '';
  }
  function waLink(tel, mensagem) {
    var n = normalizarTelefoneWhats(tel);
    if (!n) return '';
    return 'painel-multisessao://conversa?phone=' + n + (mensagem ? '&text=' + encodeURIComponent(mensagem) : '');
  }
  function fmtDataHoraGoogle(data, hora) {
    var d = String(data || '').replace(/-/g, '');
    var h = String(hora || '09:00').replace(':', '') + '00';
    return d + 'T' + h;
  }
  function googleCalendarLink(t) {
    if (!t || !t.data) return '';
    var ini = fmtDataHoraGoogle(t.data, t.hora);
    var fimDate = new Date(t.data + 'T' + (t.hora || '09:00') + ':00');
    fimDate.setMinutes(fimDate.getMinutes() + 30);
    var pad = function (n) { return String(n).padStart(2, '0'); };
    var fim = fimDate.getFullYear() + pad(fimDate.getMonth() + 1) + pad(fimDate.getDate()) + 'T' + pad(fimDate.getHours()) + pad(fimDate.getMinutes()) + '00';
    var p = new URLSearchParams({ action: 'TEMPLATE', text: t.titulo || 'Retorno', dates: ini + '/' + fim, details: t.descricao || '', ctz: 'America/Fortaleza' });
    return 'https://calendar.google.com/calendar/render?' + p.toString();
  }
  function escIcs(s) { return String(s || '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\n/g, '\\n'); }
  function gerarIcs(tarefas, agora) {
    var stamp = (agora || new Date()).toISOString().replace(/[-:]/g, '').split('.')[0] + 'Z';
    var linhas = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//CRM Recupera AI//Tarefas//PT-BR', 'CALSCALE:GREGORIAN'];
    (tarefas || []).filter(function (t) { return t && t.data && !t.concluida; }).forEach(function (t) {
      linhas.push('BEGIN:VEVENT', 'UID:' + escIcs(t.id || (t.titulo + t.data)) + '@crm-recuperacao',
        'DTSTAMP:' + stamp, 'DTSTART;TZID=America/Fortaleza:' + fmtDataHoraGoogle(t.data, t.hora),
        'SUMMARY:' + escIcs(t.titulo || 'Retorno'), 'DESCRIPTION:' + escIcs(t.descricao || ''), 'END:VEVENT');
    });
    linhas.push('END:VCALENDAR');
    return linhas.join('\r\n');
  }
  function alertaVencimento(vencimento, hoje) {
    if (!vencimento) return null;
    var h = hoje || new Date(); h = new Date(h.getFullYear(), h.getMonth(), h.getDate());
    var v = new Date(vencimento + 'T12:00:00'); v = new Date(v.getFullYear(), v.getMonth(), v.getDate());
    var dias = Math.round((v - h) / 86400000);
    if (dias < 0) return { nivel: 'danger', texto: 'Boleto vencido há ' + (-dias) + ' dia(s)' };
    if (dias === 0) return { nivel: 'danger', texto: 'Boleto vence hoje' };
    if (dias <= 3) return { nivel: 'warning', texto: 'Boleto vence em ' + dias + ' dia(s)' };
    return { nivel: 'success', texto: 'Boleto vence em ' + dias + ' dia(s)' };
  }
  var api = { normalizarTelefoneWhats: normalizarTelefoneWhats, waLink: waLink, googleCalendarLink: googleCalendarLink, gerarIcs: gerarIcs, alertaVencimento: alertaVencimento };
  if (typeof module !== 'undefined' && module.exports) { module.exports = api; return; }
  global.crmIntegracoes = api;

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function toast(m, t) { if (global.showToast) global.showToast(m, t || 'info'); }
  function val(id) { var e = document.getElementById(id); return e ? e.value.trim() : ''; }

  /* ---------- WhatsApp na ficha ---------- */
  global.abrirWhatsAppFicha = function () {
    var telefone = val('cTelefoneTitular');
    if (!normalizarTelefoneWhats(telefone)) return toast('Preencha um telefone válido na ficha.', 'warning');
    if (typeof global.crmAbrirSeletorWhatsApp === 'function') {
      return global.crmAbrirSeletorWhatsApp({
        telefone: telefone,
        nome: val('cNomeTitular'),
        mensagem: val('waMensagemFicha')
      });
    }
    global.location.href = waLink(telefone, val('waMensagemFicha'));
  };
  global.registrarAtendimentoWhats = async function () {
    var desc = val('waMensagemFicha') || 'Atendimento WhatsApp';
    var follow = val('waFollowUpData');
    if (typeof global.adicionarInteracao === 'function') {
      var tipo = document.getElementById('interacaoTipo'), d = document.getElementById('interacaoDesc');
      if (tipo) tipo.value = 'WhatsApp'; if (d) d.value = desc.slice(0, 300);
      global.adicionarInteracao();
    }
    if (follow && global.db && global.currentUser) {
      try {
        var nome = val('cNomeTitular') || 'Cliente';
        var tarefa = { titulo: 'Follow-up WhatsApp — ' + nome, tipo: 'Follow-up', data: follow, hora: '09:00', urgencia: 'Normal', descricao: desc.slice(0, 500), concluida: false, status: 'aberta', clientId: val('clientId') || '', clientNome: nome, userId: global.currentUser.uid, organizationId: (global.currentProfile && global.currentProfile.organizationId) || global.currentUser.uid, createdAt: new Date().toISOString() };
        var ref = await global.db.collection('tarefas').add(tarefa);
        if (Array.isArray(global.tarefas)) global.tarefas.push(Object.assign({ id: ref.id }, tarefa));
        toast('Atendimento registrado e follow-up criado. Salve a ficha para gravar o histórico.', 'success', 5000);
      } catch (e) { toast('Atendimento registrado na ficha; follow-up não criado: ' + (e.message || e), 'warning', 6000); }
    } else {
      toast('Atendimento registrado na ficha. Salve para gravar o histórico.', 'success', 5000);
    }
  };

  global.atualizarAlertaBoletoFicha = function () {
    var el = document.getElementById('boletoAlerta'); if (!el) return;
    var a = alertaVencimento(val('cBoletoVencimento'));
    el.innerHTML = a ? '<span class="badge bg-' + a.nivel + '">' + esc(a.texto) + '</span>' : '';
  };

  /* ---------- Google Agenda ---------- */
  global.exportarTarefasIcs = function () {
    var ics = gerarIcs(global.tarefas || []);
    var blob = new Blob([ics], { type: 'text/calendar;charset=utf-8' });
    var a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'crm-tarefas.ics'; a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 5000);
    toast('Arquivo .ics gerado. Importe no Google Agenda.', 'success');
  };
  global.abrirGoogleAgendaTarefa = function () {
    var link = googleCalendarLink({ titulo: val('tarefaTitulo') || 'Retorno', data: val('tarefaData'), hora: val('tarefaHora'), descricao: val('tarefaDesc') });
    if (!link) return toast('Preencha a data da tarefa.', 'warning');
    global.open(link, '_blank', 'noopener');
  };
  global.abrirGoogleAgendaFollowUp = function () {
    var nome = val('cNomeTitular') || 'Cliente';
    var link = googleCalendarLink({ titulo: 'Follow-up WhatsApp — ' + nome, data: val('waFollowUpData'), hora: '09:00', descricao: val('waMensagemFicha') });
    if (!link) return toast('Escolha a data do follow-up.', 'warning');
    global.open(link, '_blank', 'noopener');
  };

  function injetar() {
    var inter = document.getElementById('interacoesTab');
    if (inter && !document.getElementById('waPainelFicha')) {
      var div = document.createElement('div');
      div.id = 'waPainelFicha'; div.className = 'card card-custom mb-3';
      div.innerHTML = '<h6 class="fw-bold"><i class="bi bi-whatsapp me-2"></i>WhatsApp de atendimento</h6>' +
        '<label class="small">Mensagem (editável, nada é enviado automaticamente)</label>' +
        '<textarea id="waMensagemFicha" class="form-control mb-2" rows="2" placeholder="Olá! Tudo bem? Passando para falar do seu plano…"></textarea>' +
        '<div class="row g-2 align-items-end"><div class="col-md-4"><label class="small">Follow-up (próxima ação)</label><input type="date" id="waFollowUpData" class="form-control"></div>' +
        '<div class="col-md-8 d-flex gap-2 flex-wrap"><button class="btn btn-success btn-sm" onclick="abrirWhatsAppFicha()"><i class="bi bi-whatsapp"></i> Abrir conversa</button>' +
        '<button class="btn btn-outline-primary btn-sm" onclick="registrarAtendimentoWhats()">Registrar atendimento</button>' +
        '<button class="btn btn-outline-secondary btn-sm" onclick="abrirGoogleAgendaFollowUp()"><i class="bi bi-calendar-plus"></i> Google Agenda</button></div></div>' +
        '<div class="form-text">Abre a conversa com o telefone da ficha. Registrar grava no histórico ao salvar e cria a tarefa de follow-up.</div>';
      inter.insertBefore(div, inter.firstChild);
    }
    var tarefasHead = document.querySelector('#tarefasTab .d-flex.justify-content-between');
    if (tarefasHead && !document.getElementById('btnExportarIcs')) {
      var b = document.createElement('button');
      b.id = 'btnExportarIcs'; b.className = 'btn btn-outline-secondary ms-2';
      b.innerHTML = '<i class="bi bi-calendar-plus"></i> Exportar .ics';
      b.onclick = global.exportarTarefasIcs;
      tarefasHead.appendChild(b);
    }
    var modalBody = document.querySelector('#modalTarefa .modal-body');
    if (modalBody && !document.getElementById('btnGoogleAgendaTarefa')) {
      var gb = document.createElement('button');
      gb.id = 'btnGoogleAgendaTarefa'; gb.type = 'button'; gb.className = 'btn btn-outline-secondary btn-sm mt-2';
      gb.innerHTML = '<i class="bi bi-calendar-plus"></i> Criar no Google Agenda';
      gb.onclick = global.abrirGoogleAgendaTarefa;
      modalBody.appendChild(gb);
    }
  }
  if (typeof document !== 'undefined') { if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', injetar); else injetar(); }
})(typeof window !== 'undefined' ? window : globalThis);
