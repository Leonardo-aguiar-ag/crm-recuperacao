/* MultiWhatsApp web (26/12/2026): vários WhatsApps ao mesmo tempo no CRM.
   Sessões persistentes vivem no gateway (WAHA); aqui é a tela: lista de
   números, status, conectar por QR 1x, caixa única e envio. 2666 oficial
   Meta também conecta por QR, com aviso de risco de coexistência. */
(function () {
  'use strict';
  var estado = { configurado: false, presets: [], sessoes: [], chats: [], sessaoAtiva: '' };
  function esc(v){return String(v==null?'':v).replace(/[&<>"']/g,function(c){return{'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];});}
  async function api(payload){
    var user = (window.auth && auth.currentUser) || window.currentUser;
    var token = user ? await user.getIdToken() : '';
    var r = await fetch('/api/multiwhatsapp',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:JSON.stringify(payload)});
    var d=await r.json().catch(function(){return {};}); if(!r.ok && !d.erro) d.erro='Erro '+r.status; return d;
  }
  function badge(st){
    var cor = st==='conectado'?'success':st==='aguardando_qr'?'warning':st==='falhou'?'danger':'secondary';
    var txt = {conectado:'Conectado',aguardando_qr:'Aguardando QR',falhou:'Falhou',desconectado:'Desconectado'}[st]||st;
    return '<span class="badge bg-'+cor+'">'+txt+'</span>';
  }
  async function render(){
    var el = document.getElementById('multiWhatsAppConteudo'); if(!el) return;
    el.innerHTML = '<p class="text-muted">Carregando números…</p>';
    try { var d = await api({action:'status'}); estado.configurado=!!d.configurado; estado.presets=d.presets||[]; estado.canais=d.canais||[]; estado.sessoes=d.sessoes||[]; estado.passo=d.passoManual||''; }
    catch(e){ el.innerHTML='<div class="alert alert-danger">Erro ao carregar: '+esc(e.message)+'</div>'; return; }
    // Sessão pode ter id diferente do preset (criada pelo "Adicionar
    // número"): casa pelo presetId/número que o servidor devolve.
    function sessaoDoPreset(p){
      return estado.sessoes.find(function(s){return s.id===p.id;})
        || estado.sessoes.find(function(s){return s.presetId===p.id;})
        || estado.sessoes.find(function(s){return s.numero&&s.numero===p.numero;})
        || null;
    }
    var html = '<div class="alert alert-warning"><strong>Risco:</strong> número conectado por gateway não oficial pode ser restringido/banido, principalmente com disparo. O <strong>2666 oficial</strong> está em coexistência Meta: conectar por QR aqui também é possível, mas pode afetar a coexistência — sem disparo nele.</div>';
    if(!estado.configurado) html += '<div class="alert alert-info"><strong>Gateway ainda não ligado.</strong> '+esc(estado.passo)+'</div>';
    html += '<div class="row g-3">';
    var usadas={};
    estado.presets.forEach(function(p){
      var s = sessaoDoPreset(p); if(s) usadas[s.id]=true;
      var st = s?s.status:'desconectado';
      var sid = s?s.id:p.id; // caixa/desconectar usam a sessão real
      var numeroErrado = st==='conectado' && s.numero && s.numero!==p.numero;
      html += '<div class="col-md-4"><div class="card h-100"><div class="card-body d-flex flex-column">'
        + '<h6>'+esc(p.nome)+' '+badge(st)+'</h6><div class="text-muted small">+'+esc(p.numero)+'</div>'
        + '<p class="small mt-2">'+esc(p.aviso)+'</p>'
        + (numeroErrado?'<div class="alert alert-danger py-2 small">Conectado com outro número (+'+esc(s.numero)+'). Desconecte e escaneie com o número certo.</div>':'')
        + '<div id="qr-'+esc(sid)+'"></div><div class="mt-auto d-flex flex-wrap gap-1 pt-2">';
      if(p.tipo==='gateway') html += '<button type="button" class="btn btn-success btn-sm" style="min-height:44px" onclick="crmMultiWhats.conectar(\''+esc(sid)+'\',\''+esc(p.numero)+'\',this)">Conectar / QR</button> '
        + '<button type="button" class="btn btn-outline-primary btn-sm" style="min-height:44px" onclick="crmMultiWhats.caixa(\''+esc(sid)+'\',this)">Caixa única</button> '
        + '<button type="button" class="btn btn-outline-secondary btn-sm" style="min-height:44px" onclick="crmMultiWhats.parar(\''+esc(sid)+'\',this)">Desconectar</button>';
      html += '</div>';
      html += '</div></div></div>';
    });
    // Sessões fora dos presets (número adicionado manualmente) também
    // aparecem após recarregar, com caixa única e desconectar.
    estado.sessoes.filter(function(s){return !usadas[s.id];}).forEach(function(s){
      html += '<div class="col-md-4"><div class="card h-100"><div class="card-body d-flex flex-column">'
        + '<h6>'+esc(s.id)+' '+badge(s.status)+'</h6><div class="text-muted small">'+(s.numero?'+'+esc(s.numero):'número não identificado')+'</div>'
        + '<p class="small mt-2">Sessão adicionada manualmente.</p>'
        + '<div id="qr-'+esc(s.id)+'"></div><div class="mt-auto d-flex flex-wrap gap-1 pt-2">'
        + '<button type="button" class="btn btn-success btn-sm" style="min-height:44px" onclick="crmMultiWhats.conectar(\''+esc(s.id)+'\',\''+esc(s.numero||'')+'\',this)">Conectar / QR</button> '
        + '<button type="button" class="btn btn-outline-primary btn-sm" style="min-height:44px" onclick="crmMultiWhats.caixa(\''+esc(s.id)+'\',this)">Caixa única</button> '
        + '<button type="button" class="btn btn-outline-secondary btn-sm" style="min-height:44px" onclick="crmMultiWhats.parar(\''+esc(s.id)+'\',this)">Desconectar</button>'
        + '</div></div></div></div>';
    });
    html += '</div><div class="card mt-3"><div class="card-body"><h6>Canais na caixa única</h6>'+(estado.canais||[]).map(function(c){return '<span class="badge bg-secondary me-1">'+esc(c.nome)+': '+esc(c.status)+'</span>';}).join('')+'<div class="small text-muted mt-1">Conversa vira card do cliente; distribuição por rodízio de vendedor; follow-up automático em 2h30 sem resposta.</div></div></div>'
      + '<div class="card mt-3"><div class="card-body"><h6>Adicionar número</h6>'
      + '<div class="row g-2"><div class="col-md-4"><input id="mwNome" class="form-control" placeholder="Nome (ex.: Loja)"></div>'
      + '<div class="col-md-4"><input id="mwNumero" class="form-control" placeholder="DDD + número"></div>'
      + '<div class="col-md-4"><button type="button" class="btn btn-primary w-100" style="min-height:44px" onclick="crmMultiWhats.adicionar(this)">Conectar novo</button></div></div><div id="qr-novo" class="mt-2"></div></div></div>'
      + '<div id="mwCaixa" class="mt-3"></div>';
    el.innerHTML = html;
    // Ao (re)abrir a aba, já abre as conversas do primeiro número
    // conectado: sessão persiste no gateway, sem escanear de novo.
    var conectada = estado.sessoes.find(function(s){return s.status==='conectado';});
    if(conectada && estado.sessaoAtiva!==conectada.id) caixa(conectada.id);
  }
  async function conectar(id, numero, btn){
    var alvo=document.getElementById('qr-'+id)||document.getElementById('qr-novo');
    if(btn){ btn.disabled=true; btn.textContent='Iniciando…'; }
    if(alvo) alvo.innerHTML='<div class="alert alert-info py-2">Iniciando sessão e gerando QR…</div>';
    try{
      if(!String(id||'').trim()) throw new Error('Informe o nome da sessão.');
      if(!String(numero||'').replace(/\D/g,'')) throw new Error('Informe o número (DDD + número).');
      var ini=await api({action:'start',nome:id,numero:numero});
      if(!ini.ok) throw new Error(ini.erro||'Gateway não iniciou a sessão.');
      id=ini.id||id; // id real (slug) devolvido pelo servidor
      var recriacoes=0, semQr=0;
      for(var i=0;i<90;i++){
        var d=await api({action:'qr',nome:id});
        if(d.qr){ semQr=0; if(alvo) alvo.innerHTML='<img alt="QR WhatsApp" style="max-width:240px;width:100%" src="'+d.qr+'"><div class="small">Escaneie: WhatsApp &gt; Aparelhos conectados &gt; Conectar aparelho.</div>'; }
        else { semQr++; if(alvo && i>2) alvo.innerHTML='<div class="alert alert-warning py-2">Aguardando QR… '+(d.erro?esc(d.erro):'')+'</div>'; }
        var st=await api({action:'status'});
        var sess=(st.sessoes||[]).find(function(x){return x.id===id;});
        if(sess&&sess.status==='conectado'){ if(alvo) alvo.innerHTML='<div class="alert alert-success py-2">Conectado! Abrindo conversas…</div>'; estado.sessaoAtiva=''; setTimeout(function(){ render(); },800); return; }
        // Sessão falhou aguardando QR (caso 6740) ou QR não veio em ~30s:
        // recria automaticamente, sem precisar clicar de novo.
        if(((sess&&sess.status==='falhou')||semQr>=15) && recriacoes<3){
          recriacoes++; semQr=0;
          if(alvo) alvo.innerHTML='<div class="alert alert-info py-2">Sessão falhou no gateway — recriando automaticamente ('+recriacoes+'/3)…</div>';
          var re=await api({action:'start',nome:id,numero:numero,recriar:true});
          if(!re.ok) throw new Error(re.erro||'Gateway não recriou a sessão.');
          id=re.id||id;
        }
        await new Promise(function(r){setTimeout(r,2000);});
      }
      throw new Error('QR não apareceu. Clique de novo para tentar outra vez.');
    }catch(e){
      if(alvo) alvo.innerHTML='<div class="alert alert-danger py-2">'+esc(e.message)+'</div>';
    }finally{ if(btn){ btn.disabled=false; btn.textContent='Conectar / QR'; } }
  }
  async function caixa(id, btn){
    estado.sessaoAtiva=id;
    if(btn){ btn.disabled=true; btn.textContent='Abrindo…'; }
    var el=document.getElementById('mwCaixa');
    if(el) el.innerHTML='<div class="alert alert-info py-2">Carregando conversas de '+esc(id)+'…</div>';
    var d;
    try{ d=await api({action:'chats',nome:id}); }
    catch(e){ d={ok:false,erro:e.message}; }
    finally{ if(btn){ btn.disabled=false; btn.textContent='Caixa única'; } }
    if(!el) return;
    if(d.ok===false){ el.innerHTML='<div class="alert alert-danger py-2">Caixa única de '+esc(id)+' não abriu: '+esc(d.erro||'sessão desconectada')+' Conecte pelo QR primeiro.</div>'; return; }
    var chats=d.chats||[]; estado.chats=chats;
    el.innerHTML='<div class="card"><div class="card-body"><h6>Caixa única — '+esc(id)+' ('+chats.length+' conversas)</h6>'
      +'<input id="mwBusca" class="form-control mb-2" placeholder="Buscar conversa por nome ou número" oninput="crmMultiWhats.filtrar(this.value)">'
      +'<div id="mwLista" style="max-height:480px;overflow:auto">'
      +(chats.length?chats.map(function(c){return '<button type="button" class="btn btn-light w-100 text-start border-bottom py-2 mw-chat" data-busca="'+esc((c.nome+' '+c.id).toLowerCase())+'" onclick="crmMultiWhats.abrirConversa(\''+esc(c.id)+'\',\''+esc(c.nome).replace(/'/g,'')+'\')"><strong>'+esc(c.nome)+'</strong> '+(c.naoLidas?'<span class="badge bg-success">'+c.naoLidas+'</span>':'')+'<div class="small text-muted text-truncate">'+esc(c.ultima)+'</div></button>';}).join(''):'<p class="text-muted">Sem conversas (sessão desconectada ou vazia).</p>')
      +'</div><div id="mwConversa" class="mt-2"></div>'
      +'<div class="row g-2 mt-2"><div class="col-md-4"><input id="mwTel" class="form-control" inputmode="tel" placeholder="Telefone destino (DDD + número)"></div>'
      +'<div class="col-md-6"><input id="mwTexto" class="form-control" placeholder="Mensagem"></div>'
      +'<div class="col-md-2"><button type="button" class="btn btn-success w-100" style="min-height:44px" onclick="crmMultiWhats.enviar(this)">Enviar</button></div></div>'
      +'<div id="mwEnvio" class="mt-2"></div></div></div>';
    el.scrollIntoView({behavior:'smooth',block:'nearest'});
  }
  window.crmMultiWhats = {
    render: render, conectar: conectar, caixa: caixa,
    adicionar: function(btn){ conectar(document.getElementById('mwNome').value, document.getElementById('mwNumero').value, btn); },
    filtrar: function(q){
      q=String(q||'').toLowerCase();
      document.querySelectorAll('.mw-chat').forEach(function(b){ b.style.display=(!q||b.dataset.busca.indexOf(q)>=0)?'':'none'; });
    },
    abrirConversa: async function(chatId, nome){
      estado.chatAtivo=chatId;
      var el=document.getElementById('mwConversa'); if(!el) return;
      el.innerHTML='<div class="alert alert-info py-2">Abrindo conversa com '+esc(nome)+'…</div>';
      var d;
      try{ d=await api({action:'messages',nome:estado.sessaoAtiva,chatId:chatId,limit:100}); }
      catch(e){ d={ok:false,erro:e.message}; }
      if(d.ok===false){ el.innerHTML='<div class="alert alert-danger py-2">Não abriu: '+esc(d.erro||'erro')+'</div>'; return; }
      var msgs=d.mensagens||[];
      el.innerHTML='<div class="border rounded p-2"><div class="d-flex justify-content-between align-items-center"><strong>'+esc(nome)+'</strong>'
        +'<span><button type="button" class="btn btn-sm btn-outline-secondary" onclick="crmMultiWhats.abrirConversa(\''+esc(chatId)+'\',\''+esc(nome).replace(/'/g,'')+'\')">Atualizar</button> '
        +'<a class="btn btn-sm btn-outline-primary" href="/leads">Card no CRM</a></span></div>'
        +'<div id="mwHistorico" style="max-height:420px;overflow:auto;background:#ece5dd;border-radius:8px;padding:10px;margin-top:8px">'
        +(msgs.length?msgs.map(function(m){
            var hora=m.quando?new Date(m.quando).toLocaleString('pt-BR',{day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'}):'';
            var texto=m.texto||(m.temMidia?'[mídia]':'['+esc(m.tipo)+']');
            return '<div style="display:flex;justify-content:'+(m.minha?'flex-end':'flex-start')+';margin:4px 0"><div style="max-width:78%;background:'+(m.minha?'#dcf8c6':'#fff')+';border-radius:8px;padding:6px 10px;white-space:pre-wrap;word-break:break-word">'+esc(texto)+'<div class="text-muted" style="font-size:11px;text-align:right">'+hora+'</div></div></div>';
          }).join(''):'<p class="text-muted">Sem mensagens nesta conversa.</p>')
        +'</div>'
        +'<div class="row g-2 mt-2"><div class="col-md-10"><input id="mwResposta" class="form-control" placeholder="Responder nesta conversa" onkeydown="if(event.key===\'Enter\')crmMultiWhats.responderConversa(this)"></div>'
        +'<div class="col-md-2"><button type="button" class="btn btn-success w-100" style="min-height:44px" onclick="crmMultiWhats.responderConversa(this)">Enviar</button></div></div>'
        +'<div id="mwRespostaOut" class="mt-2"></div></div>';
      var hist=document.getElementById('mwHistorico'); if(hist) hist.scrollTop=hist.scrollHeight;
      el.scrollIntoView({behavior:'smooth',block:'nearest'});
    },
    responderConversa: async function(btn){
      var inp=document.getElementById('mwResposta'), out=document.getElementById('mwRespostaOut');
      if(!inp||!inp.value.trim()){ if(inp) inp.focus(); return; }
      var texto=inp.value;
      if(btn&&btn.tagName==='BUTTON'){ btn.disabled=true; btn.textContent='Enviando…'; }
      try{
        var d=await api({action:'send',nome:estado.sessaoAtiva,chatId:estado.chatAtivo,texto:texto});
        if(d.ok){ inp.value=''; var nome=(estado.chats.find(function(c){return c.id===estado.chatAtivo;})||{}).nome||estado.chatAtivo; window.crmMultiWhats.abrirConversa(estado.chatAtivo,nome); }
        else if(out) out.innerHTML='<div class="alert alert-danger py-2">Não enviou: '+esc(d.erro||'sessão desconectada')+'</div>';
      }catch(e){ if(out) out.innerHTML='<div class="alert alert-danger py-2">Não enviou: '+esc(e.message)+'</div>'; }
      finally{ if(btn&&btn.tagName==='BUTTON'){ btn.disabled=false; btn.textContent='Enviar'; } }
    },
    parar: async function(id, btn){
      if(btn){ btn.disabled=true; btn.textContent='Desconectando…'; }
      var alvo=document.getElementById('qr-'+id);
      try{
        var d=await api({action:'stop',nome:id});
        if(!d.ok) throw new Error(d.erro||'Gateway não desconectou.');
        if(alvo) alvo.innerHTML='<div class="alert alert-success py-2">Desconectado.</div>';
        setTimeout(render,800);
      }catch(e){
        if(alvo) alvo.innerHTML='<div class="alert alert-danger py-2">'+esc(e.message)+'</div>';
        if(btn){ btn.disabled=false; btn.textContent='Desconectar'; }
      }
    },
    enviar: async function(btn){
      var tel=document.getElementById('mwTel'), txt=document.getElementById('mwTexto'), out=document.getElementById('mwEnvio');
      if(!tel.value.replace(/\D/g,'')){ out.innerHTML='<div class="alert alert-warning py-2">Informe o telefone destino.</div>'; tel.focus(); return; }
      if(!txt.value.trim()){ out.innerHTML='<div class="alert alert-warning py-2">Escreva a mensagem.</div>'; txt.focus(); return; }
      if(btn){ btn.disabled=true; btn.textContent='Enviando…'; }
      try{
        var d=await api({action:'send',nome:estado.sessaoAtiva,telefone:tel.value,texto:txt.value});
        if(d.ok){ out.innerHTML='<div class="alert alert-success py-2">Mensagem enviada.</div>'; txt.value=''; }
        else out.innerHTML='<div class="alert alert-danger py-2">Não enviou: '+esc(d.erro||'sessão desconectada')+'</div>';
      }catch(e){ out.innerHTML='<div class="alert alert-danger py-2">Não enviou: '+esc(e.message)+'</div>'; }
      finally{ if(btn){ btn.disabled=false; btn.textContent='Enviar'; } }
    }
  };
})();
