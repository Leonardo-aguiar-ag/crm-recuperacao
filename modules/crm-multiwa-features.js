/* Ferramentas WhatsApp CRM (26/12/2026): agendar, follow-up, proposta,
   transcrever, resumo, alertas, catalogo, Pix, documentos, aniversario,
   reativacao, relatorio, busca global e modo claro/escuro.
   Fila local: dispara com o CRM aberto (avisa na tela). Sem preco inventado. */
(function () {
  'use strict';
  function mw() { return window.crmMultiWhats; }
  function est() { return (mw() && mw()._estado) || {}; }
  function esc(v) { return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function ler(k, pad) { try { var v = JSON.parse(localStorage.getItem(k) || 'null'); return v == null ? pad : v; } catch (e) { return pad; } }
  function gravar(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
  function toast(t, tipo) { if (window.showToast) window.showToast(t, tipo || 'info'); }
  function chatAtual() { var e = est(); return (e.chats || []).find(function (c) { return c.id === e.chatAtivo; }) || null; }
  function painel(html) {
    var p = document.getElementById('mwPainel');
    if (!p) { toast('Abra uma conversa primeiro.', 'warning'); return null; }
    p.dataset.tipo = 'ferramentas'; p.style.display = 'block'; p.style.maxHeight = '340px';
    p.innerHTML = html; return p;
  }
  function btn(txt, onclick) { return '<button type="button" onclick="' + onclick + '" style="border:0;border-radius:999px;background:#202c33;color:#e9edef;padding:10px 16px;margin:0 6px 8px 0;cursor:pointer;min-height:44px">' + txt + '</button>'; }
  function campo(id, ph, tipo) { return '<input id="' + id + '" type="' + (tipo || 'text') + '" placeholder="' + esc(ph) + '" style="width:100%;border:0;border-radius:10px;background:#202c33;color:#e9edef;padding:12px 14px;margin-bottom:8px;outline:none">'; }
  function area(id, ph) { return '<textarea id="' + id + '" rows="3" placeholder="' + esc(ph) + '" style="width:100%;border:0;border-radius:10px;background:#202c33;color:#e9edef;padding:12px 14px;margin-bottom:8px;outline:none"></textarea>'; }
  function colocar(texto) { var i = document.getElementById('mwResposta'); if (i) { i.value = texto; i.focus(); } }
  async function enviarTexto(chatId, texto, sessao) {
    var e = est();
    return mw()._api({ action: 'send', nome: sessao || e.sessaoAtiva, chatId: chatId, texto: texto });
  }

  // ---------- Fila: agendar + follow-up + lembrete documentos ----------
  function fila() { return ler('mw-fila', []); }
  function agendarItem(item) {
    var f = fila(); item.id = 'f' + Date.now() + Math.floor(Math.random() * 999);
    item.sessao = est().sessaoAtiva; item.criado = Date.now(); f.push(item); gravar('mw-fila', f);
    return item;
  }
  var processando = false;
  async function processarFila() {
    if (processando || !mw() || !mw()._api) return; processando = true;
    try {
      var f = fila(), mudou = false;
      for (var i = 0; i < f.length; i++) {
        var it = f[i];
        if (it.enviado || it.quando > Date.now()) continue;
        if (it.tipo === 'followup') {
          // So cobra se o cliente nao respondeu depois do agendamento:
          // confere a ultima mensagem conhecida da conversa.
          var c = (est().chats || []).find(function (x) { return x.id === it.chatId; });
          if (c && !c.minhaUltima && c.quando > it.baseQuando) { it.enviado = 'cancelado-respondeu'; mudou = true; continue; }
        }
        var d = await enviarTexto(it.chatId, it.texto, it.sessao).catch(function (e) { return { ok: false, erro: e.message }; });
        it.enviado = d && d.ok ? Date.now() : '';
        it.erro = d && d.ok ? '' : ((d && d.erro) || 'falhou');
        if (!it.enviado) it.quando = Date.now() + 10 * 60000; // tenta de novo em 10min
        mudou = true;
        if (it.enviado) toast('✅ Mensagem agendada enviada para ' + (it.nome || it.chatId) + '.', 'success');
      }
      if (mudou) gravar('mw-fila', f.filter(function (x) { return !x.enviado || x.enviado === 'cancelado-respondeu' ? Date.now() - x.criado < 864e5 : true; }));
    } finally { processando = false; }
  }
  setInterval(processarFila, 30000); setTimeout(processarFila, 4000);

  function telaAgendar(tipo) {
    var c = chatAtual(); if (!c) return toast('Abra uma conversa primeiro.', 'warning');
    var modelos = {
      agendar: '', followup: 'Conseguiu ver a proposta? Se quiser, eu ajusto o valor ou a rede pra caber melhor. Me fala o que pesou mais.',
      documentos: 'Pra fechar preciso de RG ou CNH, comprovante de endereço e o CNPJ. Consegue me mandar foto por aqui?'
    };
    var titulos = { agendar: '🕐 Agendar mensagem', followup: '🔁 Follow-up automático (só se não responder)', documentos: '📄 Lembrete de documentos' };
    painel('<div style="color:#8696a0;font-size:13px;margin-bottom:8px">' + titulos[tipo] + ' para <strong style="color:#e9edef">' + esc(c.nome) + '</strong> — dispara com o CRM aberto</div>'
      + campo('mwFQuando', '', 'datetime-local') + area('mwFTexto', 'Mensagem')
      + btn('Agendar', "crmMultiWhats.confirmarAgendar('" + tipo + "')") + btn('Enviar agora', "crmMultiWhats.enviarAgoraFila()")
      + '<div id="mwFOut"></div>' + listaFilaHtml());
    var q = document.getElementById('mwFQuando');
    var base = new Date(Date.now() + (tipo === 'followup' ? 2.5 : 24) * 3600000);
    q.value = new Date(base.getTime() - base.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
    document.getElementById('mwFTexto').value = modelos[tipo] || (document.getElementById('mwResposta') || {}).value || '';
  }
  function listaFilaHtml() {
    var f = fila().filter(function (x) { return !x.enviado; });
    if (!f.length) return '';
    return '<div style="color:#8696a0;font-size:13px;margin-top:10px">Na fila (' + f.length + '):</div>' + f.map(function (x) {
      return '<div style="background:#202c33;border-radius:8px;padding:8px 12px;margin-top:6px;font-size:13px">' + esc(x.tipo) + ' · ' + esc(x.nome || x.chatId) + ' · ' + new Date(x.quando).toLocaleString('pt-BR')
        + ' <button type="button" onclick="crmMultiWhats.cancelarFila(\'' + x.id + '\')" style="border:0;background:transparent;color:#f2b8b5;cursor:pointer">cancelar</button><br>' + esc(x.texto.slice(0, 120)) + '</div>';
    }).join('');
  }

  // ---------- Resumo automatico da conversa ----------
  function resumoConversa() {
    var e = est(), msgs = (e.msgsCache || {})[e.chatAtivo] || [];
    if (!msgs.length) return toast('Abra a conversa e aguarde o histórico carregar.', 'warning');
    var textos = msgs.filter(function (m) { return m.texto && m.texto.length > 2; });
    var dele = textos.filter(function (m) { return !m.minha; });
    var achar = function (re) { var m = dele.slice().reverse().find(function (x) { return re.test(x.texto); }); return m ? m.texto.slice(0, 160) : ''; };
    var cidade = achar(/\b(são paulo|sp|rio|rj|guarulhos|campinas|santos|osasco|mauá|são bernardo|goiânia|fortaleza)\b/i);
    var idades = achar(/\b\d{1,2}\s*(anos|ano)\b/i);
    var cnpj = achar(/cnpj|mei/i);
    var preco = achar(/caro|valor|preço|orcamento|orçamento|cabe/i);
    var doc = achar(/documento|rg|cnh|comprovante/i);
    var ultimaDele = dele.length ? dele[dele.length - 1].texto.slice(0, 200) : '—';
    var pend = [];
    if (!cidade) pend.push('cidade'); if (!idades) pend.push('idades'); if (!cnpj) pend.push('CNPJ/MEI');
    painel('<div style="color:#8696a0;font-size:13px;margin-bottom:8px">🤖 Resumo da conversa (' + msgs.length + ' mensagens carregadas)</div>'
      + '<div style="line-height:1.55">'
      + '<div><strong>Última dele:</strong> ' + esc(ultimaDele) + '</div>'
      + (cidade ? '<div><strong>Cidade citada:</strong> ' + esc(cidade) + '</div>' : '')
      + (idades ? '<div><strong>Idades citadas:</strong> ' + esc(idades) + '</div>' : '')
      + (cnpj ? '<div><strong>CNPJ/MEI:</strong> ' + esc(cnpj) + '</div>' : '')
      + (preco ? '<div><strong>Objeção/valor:</strong> ' + esc(preco) + '</div>' : '')
      + (doc ? '<div><strong>Documentos:</strong> ' + esc(doc) + '</div>' : '')
      + '<div><strong>Falta perguntar:</strong> ' + (pend.length ? esc(pend.join(', ')) : 'nada da triagem básica') + '</div></div>'
      + (pend.length ? btn('Perguntar o que falta', "crmMultiWhats.perguntarFalta('" + pend.join(', ') + "')") : ''));
  }

  // ---------- Lead parado / reativacao ----------
  function parados(diasMin) {
    var e = est(), limite = Date.now() - diasMin * 864e5;
    return (e.chats || []).filter(function (c) {
      var et = (e.etiquetas || {})[c.id] || '';
      return !c.grupo && c.quando && c.quando < limite && et !== 'Perfil Inválido' && et !== 'Convertido';
    }).sort(function (a, b) { return a.quando - b.quando; });
  }
  function telaParados() {
    var lista = parados(0.1); // 2h24+
    painel('<div style="color:#8696a0;font-size:13px;margin-bottom:8px">⏰ Leads parados há mais de 2h30 sem movimento (' + lista.length + ' na lista carregada)</div>'
      + (lista.length ? lista.slice(0, 30).map(function (c) {
        var horas = Math.round((Date.now() - c.quando) / 3600000);
        return '<button type="button" onclick="crmMultiWhats.abrirConversa(\'' + esc(c.id) + '\',\'' + esc(String(c.nome).replace(/'/g, '')) + '\')" style="display:block;width:100%;text-align:left;background:#202c33;border:0;border-radius:8px;color:#e9edef;padding:10px 12px;margin-bottom:6px;cursor:pointer"><strong>' + esc(c.nome) + '</strong> · parado há ' + (horas >= 48 ? Math.round(horas / 24) + ' dias' : horas + 'h') + '<br><span style="color:#8696a0;font-size:13px">' + esc(String(c.ultima || '').slice(0, 90)) + '</span></button>';
      }).join('') : '<div>Nenhum lead parado na lista carregada. 🎉</div>'));
  }
  function telaReativacao() {
    var lista = parados(7);
    painel('<div style="color:#8696a0;font-size:13px;margin-bottom:8px">♻️ Reativação — sem movimento há 7+ dias (' + lista.length + '), fora Perfil Inválido/Convertido</div>'
      + area('mwReatTexto', 'Mensagem de reativação')
      + (lista.length ? lista.slice(0, 30).map(function (c, i) {
        return '<label style="display:flex;gap:10px;align-items:center;background:#202c33;border-radius:8px;padding:10px 12px;margin-bottom:6px;cursor:pointer"><input type="checkbox" class="mw-reat" value="' + esc(c.id) + '" data-nome="' + esc(c.nome) + '" style="width:20px;height:20px"><span><strong>' + esc(c.nome) + '</strong> · ' + Math.round((Date.now() - c.quando) / 864e5) + ' dias parado</span></label>';
      }).join('') + btn('Agendar reativação (1 a cada 2 min)', 'crmMultiWhats.confirmarReativacao()') : '<div>Ninguém pra reativar na lista carregada.</div>'));
    document.getElementById('mwReatTexto').value = 'Oi, aqui é o Leonardo da Hapvida. A gente conversou sobre plano de saúde um tempo atrás e eu queria saber: ainda faz sentido pra você? Se fizer, me passa cidade e idades que eu monto a proposta atualizada, sem compromisso.';
  }

  // ---------- Catalogo / Pix / Proposta ----------
  var PLANOS = ['Smart Up', 'Nosso Médico', 'Ambulatorial', 'Smart Flex', 'Smart Prime', 'Plano 50+', 'Smart Rio 200', 'Smart Rio 300', 'Smart Rio 500', 'Advance 600', 'Advance 700', 'Premium 900', 'Infinity 1000', 'Prata', 'Ouro', 'Diamante', 'Odonto Premium'];
  function telaCatalogo() {
    painel('<div style="color:#8696a0;font-size:13px;margin-bottom:8px">📚 Catálogo — toque num plano pra montar a mensagem (valor só com cidade e idades, sem inventar preço)</div>'
      + PLANOS.map(function (p) { return btn(p, "crmMultiWhats.enviarCatalogo('" + p + "')"); }).join(''));
  }
  function telaPix() {
    var chave = ler('mw-pix-chave', ''), nome = ler('mw-pix-nome', 'Leonardo Aguiar');
    painel('<div style="color:#8696a0;font-size:13px;margin-bottom:8px">💸 Pagamento Pix — cadastre sua chave uma vez</div>'
      + campo('mwPixChave', 'Sua chave Pix') + campo('mwPixNome', 'Nome do recebedor') + campo('mwPixValor', 'Valor (ex.: 75,28)')
      + btn('Colocar na caixa de mensagem', 'crmMultiWhats.montarPix()') + btn('Copiar', 'crmMultiWhats.copiarPix()'));
    document.getElementById('mwPixChave').value = chave;
    document.getElementById('mwPixNome').value = nome;
  }
  function textoPix() {
    var chave = document.getElementById('mwPixChave').value.trim();
    var nome = document.getElementById('mwPixNome').value.trim();
    var valor = document.getElementById('mwPixValor').value.trim();
    if (!chave) { toast('Cadastre sua chave Pix primeiro.', 'warning'); return ''; }
    gravar('mw-pix-chave', chave); gravar('mw-pix-nome', nome);
    return 'Pra fechar, o pagamento é via Pix' + (valor ? ' de R$ ' + valor : '') + '.\nChave Pix: ' + chave + (nome ? '\nRecebedor: ' + nome : '') + '\nDepois me manda o comprovante por aqui que eu confirmo na hora.';
  }
  function telaProposta() {
    var c = chatAtual();
    painel('<div style="color:#8696a0;font-size:13px;margin-bottom:8px">⚡ Proposta em 1 clique' + (c ? ' para <strong style="color:#e9edef">' + esc(c.nome) + '</strong>' : '') + ' — valores do NotreOne, você confere antes de enviar</div>'
      + campo('mwPPlano', 'Plano (ex.: Smart Up Empresarial)') + campo('mwPCidade', 'Cidade/UF') + campo('mwPIdades', 'Idades (ex.: 43)')
      + campo('mwPTotal', 'Coparticipação total R$/mês') + campo('mwPParcial', 'Coparticipação parcial R$/mês') + campo('mwPPrimeira', '1ª mensalidade com desconto R$ (se tiver)')
      + btn('Montar proposta', 'crmMultiWhats.montarProposta()'));
  }

  // ---------- Aniversario / Relatorio / Busca global ----------
  function registros() {
    var out = [];
    (window.leadsData || []).forEach(function (l) { out.push(Object.assign({ _tipo: 'Lead' }, l)); });
    (window.clients || []).forEach(function (l) { out.push(Object.assign({ _tipo: 'Cliente' }, l)); });
    return out;
  }
  function telaAniversario() {
    var hoje = new Date(), d = hoje.getDate(), m = hoje.getMonth() + 1;
    var lista = registros().filter(function (r) {
      var nasc = String(r.dataNascimento || r.nascimento || r.aniversario || '');
      var p = nasc.match(/(\d{4})-(\d{2})-(\d{2})/) || nasc.match(/(\d{2})\/(\d{2})\/(\d{4})/);
      if (!p) return false;
      var dia = p[1].length === 4 ? +p[3] : +p[1], mes = +p[2];
      return dia === d && mes === m;
    });
    painel('<div style="color:#8696a0;font-size:13px;margin-bottom:8px">🎂 Aniversariantes de hoje no CRM (' + lista.length + ')</div>'
      + (lista.length ? lista.map(function (r) {
        var nome = String(r.nome || r.name || 'Cliente');
        return '<div style="background:#202c33;border-radius:8px;padding:10px 12px;margin-bottom:6px"><strong>' + esc(nome) + '</strong> · ' + r._tipo
          + ' <button type="button" onclick="crmMultiWhats.parabens(\'' + esc(nome.replace(/'/g, '')) + '\')" style="border:0;background:transparent;color:#00a884;cursor:pointer">montar parabéns</button></div>';
      }).join('') : '<div>Nenhum aniversariante hoje (ou sem data de nascimento cadastrada).</div>'));
  }
  function telaRelatorio() {
    var e = est(), chats = e.chats || [];
    var naoLidas = chats.reduce(function (a, c) { return a + (c.naoLidas || 0); }, 0);
    var hoje = new Date().toDateString();
    var movimentoHoje = chats.filter(function (c) { return c.quando && new Date(c.quando).toDateString() === hoje; }).length;
    var grupos = chats.filter(function (c) { return c.grupo; }).length;
    var ets = {}; Object.keys(e.etiquetas || {}).forEach(function (k) { ets[e.etiquetas[k]] = (ets[e.etiquetas[k]] || 0) + 1; });
    var filaPend = fila().filter(function (x) { return !x.enviado; }).length;
    painel('<div style="color:#8696a0;font-size:13px;margin-bottom:8px">📊 Relatório do atendimento — ' + esc(e.sessaoAtiva || '') + '</div>'
      + '<div style="line-height:1.7">Conversas carregadas: <strong>' + chats.length + '</strong> (' + grupos + ' grupos)<br>'
      + 'Não lidas: <strong>' + naoLidas + '</strong><br>Com movimento hoje: <strong>' + movimentoHoje + '</strong><br>'
      + 'Parados há 2h30+: <strong>' + parados(0.1).length + '</strong><br>Na fila agendada: <strong>' + filaPend + '</strong><br>'
      + 'Etiquetas: ' + (Object.keys(ets).length ? Object.keys(ets).map(function (k) { return esc(k) + ' (' + ets[k] + ')'; }).join(' · ') : 'nenhuma') + '</div>'
      + btn('Baixar CSV das conversas', 'crmMultiWhats.baixarRelatorio()'));
  }
  function telaBuscaGlobal() {
    painel('<div style="color:#8696a0;font-size:13px;margin-bottom:8px">🔎 Busca global — conversas desta caixa + leads/clientes do CRM</div>'
      + campo('mwBuscaGlobal', 'Nome, telefone, cidade…') + '<div id="mwBuscaGlobalOut"></div>');
    var inp = document.getElementById('mwBuscaGlobal'); inp.focus();
    inp.oninput = function () {
      var q = inp.value.trim().toLowerCase(), out = document.getElementById('mwBuscaGlobalOut');
      if (q.length < 2) { out.innerHTML = ''; return; }
      var e = est();
      var conv = (e.chats || []).filter(function (c) { return (c.nome + ' ' + c.id).toLowerCase().indexOf(q) >= 0; }).slice(0, 10);
      var regs = registros().filter(function (r) {
        return JSON.stringify([r.nome, r.telefone, r.whatsapp, r.cidade, r.email]).toLowerCase().indexOf(q) >= 0;
      }).slice(0, 10);
      out.innerHTML = conv.map(function (c) {
        return '<button type="button" onclick="crmMultiWhats.abrirConversa(\'' + esc(c.id) + '\',\'' + esc(String(c.nome).replace(/'/g, '')) + '\')" style="display:block;width:100%;text-align:left;background:#202c33;border:0;border-radius:8px;color:#e9edef;padding:10px 12px;margin-bottom:6px;cursor:pointer">💬 <strong>' + esc(c.nome) + '</strong> <span style="color:#8696a0">' + esc(c.id.replace(/@.*$/, '')) + '</span></button>';
      }).join('') + regs.map(function (r) {
        return '<div style="background:#202c33;border-radius:8px;padding:10px 12px;margin-bottom:6px">🗂 <strong>' + esc(r.nome || '') + '</strong> · ' + r._tipo + ' · ' + esc(r.telefone || r.whatsapp || '') + (r.cidade ? ' · ' + esc(r.cidade) : '') + '</div>';
      }).join('') || '<div style="color:#8696a0">Nada encontrado.</div>';
    };
  }

  // ---------- Transcrever (ditado do navegador) ----------
  function telaTranscrever() {
    var SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    painel('<div style="color:#8696a0;font-size:13px;margin-bottom:8px">🎙 Transcrever áudio — ouça o áudio e dite, ou fale a resposta: vira texto na caixa</div>'
      + (SR ? btn('🎙 Começar a ditar', 'crmMultiWhats.ditar()') + '<div id="mwDitadoOut" style="line-height:1.5"></div>'
        : '<div>Este navegador não tem reconhecimento de voz. Use o Chrome/Brave atualizado.</div>'));
  }

  function aplicarTema() {
    var claro = ler('mw-tema', 'escuro') === 'claro';
    document.querySelectorAll('.mw-wa').forEach(function (el) {
      el.style.filter = claro ? 'invert(1) hue-rotate(180deg)' : '';
      el.querySelectorAll('img,video').forEach(function (m) { m.style.filter = claro ? 'invert(1) hue-rotate(180deg)' : ''; });
    });
  }
  new MutationObserver(function () { aplicarTema(); }).observe(document.body, { childList: true, subtree: false });

  function ferramentas() {
    painel('<div style="color:#8696a0;font-size:13px;margin-bottom:8px">🧰 Ferramentas do WhatsApp no CRM</div>'
      + btn('🕐 Agendar mensagem', "crmMultiWhats.telaAgendar('agendar')")
      + btn('🔁 Follow-up automático', "crmMultiWhats.telaAgendar('followup')")
      + btn('📄 Lembrete documentos', "crmMultiWhats.telaAgendar('documentos')")
      + btn('⚡ Proposta 1 clique', 'crmMultiWhats.telaProposta()')
      + btn('🎙 Transcrever áudio', 'crmMultiWhats.telaTranscrever()')
      + btn('🤖 Resumo da conversa', 'crmMultiWhats.resumoConversa()')
      + btn('⏰ Lead parado', 'crmMultiWhats.telaParados()')
      + btn('📚 Catálogo', 'crmMultiWhats.telaCatalogo()')
      + btn('💸 Pix', 'crmMultiWhats.telaPix()')
      + btn('🎂 Aniversário', 'crmMultiWhats.telaAniversario()')
      + btn('♻️ Reativação', 'crmMultiWhats.telaReativacao()')
      + btn('📊 Relatório', 'crmMultiWhats.telaRelatorio()')
      + btn('🔎 Busca global', 'crmMultiWhats.telaBuscaGlobal()')
      + btn('🌗 Claro/escuro', 'crmMultiWhats.alternarTema()'));
  }

  function ligar() {
    if (!mw() || mw().ferramentas) return;
    Object.assign(mw(), {
      ferramentas: ferramentas, telaAgendar: telaAgendar, telaProposta: telaProposta,
      telaTranscrever: telaTranscrever, resumoConversa: resumoConversa, telaParados: telaParados,
      telaCatalogo: telaCatalogo, telaPix: telaPix, telaAniversario: telaAniversario,
      telaReativacao: telaReativacao, telaRelatorio: telaRelatorio, telaBuscaGlobal: telaBuscaGlobal,
      confirmarAgendar: function (tipo) {
        var c = chatAtual(); if (!c) return;
        var quando = new Date(document.getElementById('mwFQuando').value).getTime();
        var texto = document.getElementById('mwFTexto').value.trim();
        if (!quando || quando < Date.now() - 60000) return toast('Escolha data/hora futura.', 'warning');
        if (!texto) return toast('Escreva a mensagem.', 'warning');
        agendarItem({ tipo: tipo, chatId: c.id, nome: c.nome, texto: texto, quando: quando, baseQuando: c.quando || Date.now() });
        toast('🕐 Agendado para ' + new Date(quando).toLocaleString('pt-BR') + ' (dispara com o CRM aberto).', 'success');
        telaAgendar(tipo);
      },
      enviarAgoraFila: async function () {
        var c = chatAtual(); if (!c) return;
        var texto = document.getElementById('mwFTexto').value.trim(); if (!texto) return;
        var d = await enviarTexto(c.id, texto).catch(function (e) { return { ok: false, erro: e.message }; });
        toast(d && d.ok ? '✅ Enviado.' : 'Não enviou: ' + ((d && d.erro) || ''), d && d.ok ? 'success' : 'warning');
      },
      cancelarFila: function (id) { gravar('mw-fila', fila().filter(function (x) { return x.id !== id; })); ferramentas(); },
      perguntarFalta: function (falta) {
        colocar('Pra eu montar sua proposta certinha, me passa ' + falta + '?');
        var p = document.getElementById('mwPainel'); if (p) p.style.display = 'none';
      },
      enviarCatalogo: function (plano) {
        colocar('O ' + plano + ' é uma das opções que eu trabalho. O valor depende da cidade e das idades de quem vai entrar — me passa que eu te mando o valor exato, total e parcial, sem compromisso.');
        var p = document.getElementById('mwPainel'); if (p) p.style.display = 'none';
      },
      montarPix: function () { var t = textoPix(); if (t) { colocar(t); var p = document.getElementById('mwPainel'); if (p) p.style.display = 'none'; } },
      copiarPix: function () { var t = textoPix(); if (t && navigator.clipboard) navigator.clipboard.writeText(t).then(function () { toast('💸 Pix copiado.', 'success'); }); },
      montarProposta: function () {
        var v = function (id) { return document.getElementById(id).value.trim(); };
        if (!v('mwPPlano') || (!v('mwPTotal') && !v('mwPParcial'))) return toast('Preencha plano e pelo menos um valor (do NotreOne).', 'warning');
        var linhas = ['Preparei sua proposta' + (v('mwPCidade') ? ' pra ' + v('mwPCidade') : '') + (v('mwPIdades') ? ' (idades: ' + v('mwPIdades') + ')' : '') + ':', '', 'Plano: ' + v('mwPPlano')];
        if (v('mwPTotal')) linhas.push('Coparticipação total: R$ ' + v('mwPTotal') + '/mês');
        if (v('mwPParcial')) linhas.push('Coparticipação parcial: R$ ' + v('mwPParcial') + '/mês');
        if (v('mwPPrimeira')) linhas.push('Primeira mensalidade: R$ ' + v('mwPPrimeira'));
        linhas.push('', 'Qual dos dois cabe melhor no seu orçamento? Se quiser, te mando a rede de atendimento da sua região.');
        colocar(linhas.join('\n'));
        var p = document.getElementById('mwPainel'); if (p) p.style.display = 'none';
        toast('⚡ Proposta montada na caixa — confere e envia.', 'success');
      },
      parabens: function (nome) {
        var primeiro = String(nome).split(' ')[0];
        colocar('Feliz aniversário, ' + primeiro + '! Muita saúde e tudo de bom nesse novo ano. Conte comigo pro que precisar. 🎂');
        var p = document.getElementById('mwPainel'); if (p) p.style.display = 'none';
      },
      confirmarReativacao: function () {
        var texto = document.getElementById('mwReatTexto').value.trim();
        var marcados = Array.prototype.slice.call(document.querySelectorAll('.mw-reat:checked'));
        if (!texto || !marcados.length) return toast('Escreva a mensagem e marque pelo menos um contato.', 'warning');
        marcados.forEach(function (cb, i) {
          agendarItem({ tipo: 'reativacao', chatId: cb.value, nome: cb.dataset.nome, texto: texto, quando: Date.now() + (i + 1) * 2 * 60000, baseQuando: Date.now() });
        });
        toast('♻️ ' + marcados.length + ' reativação(ões) agendada(s), 1 a cada 2 min, com o CRM aberto.', 'success');
        ferramentas();
      },
      baixarRelatorio: function () {
        var e = est();
        var linhas = [['nome', 'telefone', 'grupo', 'nao_lidas', 'ultima_mensagem', 'quando', 'etiqueta']];
        (e.chats || []).forEach(function (c) {
          linhas.push([c.nome, c.id.replace(/@.*$/, ''), c.grupo ? 'sim' : 'nao', c.naoLidas || 0, String(c.ultima || '').replace(/"/g, '""'), c.quando ? new Date(c.quando).toISOString() : '', (e.etiquetas || {})[c.id] || '']);
        });
        var csv = linhas.map(function (l) { return l.map(function (x) { return '"' + String(x) + '"'; }).join(';'); }).join('\n');
        var a = document.createElement('a');
        a.href = URL.createObjectURL(new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8' }));
        a.download = 'relatorio-whatsapp-crm.csv'; a.click(); URL.revokeObjectURL(a.href);
      },
      ditar: function () {
        var SR = window.SpeechRecognition || window.webkitSpeechRecognition;
        if (!SR) return;
        var rec = new SR(); rec.lang = 'pt-BR'; rec.interimResults = true; rec.continuous = true;
        var out = document.getElementById('mwDitadoOut'), final = '';
        out.textContent = '🎙 Ouvindo… fale agora.';
        rec.onresult = function (ev) {
          var parcial = '';
          for (var i = ev.resultIndex; i < ev.results.length; i++) {
            if (ev.results[i].isFinal) final += ev.results[i][0].transcript + ' ';
            else parcial += ev.results[i][0].transcript;
          }
          out.textContent = final + parcial;
          colocar((final + parcial).trim());
        };
        rec.onerror = function (e) { out.textContent = 'Não captou: ' + e.error + '. Confira o microfone e tente de novo.'; };
        rec.onend = function () { if (final) toast('🎙 Transcrição na caixa de mensagem.', 'success'); };
        rec.start();
        setTimeout(function () { try { rec.stop(); } catch (e) {} }, 60000);
      },
      alternarTema: function () {
        gravar('mw-tema', ler('mw-tema', 'escuro') === 'claro' ? 'escuro' : 'claro');
        aplicarTema();
        toast('🌗 Tema ' + ler('mw-tema', 'escuro') + ' aplicado na caixa WhatsApp.', 'success');
      }
    });
    // Filtro Etiquetas com opcoes (antes deixava a lista vazia sem escolher)
    var filtrarTipoOriginal = mw().filtrarTipo;
    mw().filtrarTipo = function (f) {
      if (f !== 'etiquetadas') return filtrarTipoOriginal(f);
      filtrarTipoOriginal(f);
      var ets = {};
      Object.keys(est().etiquetas || {}).forEach(function (k) { ets[est().etiquetas[k]] = (ets[est().etiquetas[k]] || 0) + 1; });
      var nomes = Object.keys(ets);
      var lista = document.getElementById('mwLista'); if (!lista) return;
      var barra = document.createElement('div');
      barra.style.cssText = 'padding:10px 12px;background:#202c33';
      barra.innerHTML = nomes.length
        ? '<span style="color:#8696a0;font-size:13px">Etiqueta: </span>' + nomes.map(function (n) {
            return '<button type="button" onclick="crmMultiWhats.filtrarEtiqueta(\'' + esc(n) + '\')" style="border:0;border-radius:999px;background:#005c4b;color:#d9fdd3;padding:7px 14px;margin:0 6px 6px 0;cursor:pointer">' + esc(n) + ' (' + ets[n] + ')</button>';
          }).join('')
        : '<span style="color:#8696a0;font-size:13px">Nenhuma conversa etiquetada ainda. Abra uma conversa e toque em 🏷.</span>';
      lista.insertBefore(barra, lista.firstChild);
    };
    mw().filtrarEtiqueta = function (nome) {
      var busca = document.getElementById('mwBusca'); if (busca) busca.value = nome;
      mw().filtrar(nome);
    };
  }
  var tentativas = 0;
  var timer = setInterval(function () { ligar(); if ((mw() && mw().ferramentas) || ++tentativas > 40) clearInterval(timer); }, 500);
})();
