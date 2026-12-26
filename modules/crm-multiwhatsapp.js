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
  function horaChat(ts){
    if(!ts) return '';
    var d=new Date(ts), hoje=new Date(), ontem=new Date(Date.now()-864e5);
    var mesmo=function(a,b){return a.getDate()===b.getDate()&&a.getMonth()===b.getMonth()&&a.getFullYear()===b.getFullYear();};
    if(mesmo(d,hoje)) return d.toLocaleTimeString('pt-BR',{hour:'2-digit',minute:'2-digit'});
    if(mesmo(d,ontem)) return 'Ontem';
    return d.toLocaleDateString('pt-BR');
  }
  function avatarHtml(c, tam){
    tam=tam||49;
    if(c.foto) return '<img alt="" src="'+esc(c.foto)+'" style="width:'+tam+'px;height:'+tam+'px;border-radius:50%;object-fit:cover;flex:0 0 auto">';
    var nome=String(c.nome||'?').replace(/^\+/,'');
    var ini=nome.split(/\s+/).slice(0,2).map(function(p){return p[0]||'';}).join('').toUpperCase()||'?';
    var cores=['#00a884','#7f66ff','#e91e63','#ff9800','#2196f3','#009688','#9c27b0','#f44336'];
    var h=0; for(var i=0;i<nome.length;i++) h=(h*31+nome.charCodeAt(i))>>>0;
    return '<span style="width:'+tam+'px;height:'+tam+'px;border-radius:50%;flex:0 0 auto;display:flex;align-items:center;justify-content:center;background:'+cores[h%cores.length]+';color:#fff;font-weight:600;font-size:'+Math.round(tam*0.36)+'px">'+esc(ini)+'</span>';
  }
  async function caixa(id, btn){
    estado.sessaoAtiva=id; estado.filtro='tudo';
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
    var chip=function(f,txt){return '<button type="button" class="mw-chip" data-filtro="'+f+'" onclick="crmMultiWhats.filtrarTipo(\''+f+'\')" style="border:0;border-radius:999px;padding:6px 14px;background:'+(f==='tudo'?'#00a884':'#202c33')+';color:'+(f==='tudo'?'#111b21':'#aebac1')+';font-size:14px;cursor:pointer">'+txt+'</button>';};
    el.innerHTML='<style>@media(max-width:768px){.mw-wa{flex-direction:column!important;height:auto!important}.mw-wa-lista{width:100%!important;max-height:55vh}.mw-wa-conv{min-height:55vh}}</style>'
      +'<div class="mw-wa" style="display:flex;height:660px;border-radius:10px;overflow:hidden;background:#111b21;color:#e9edef;box-shadow:0 2px 12px rgba(0,0,0,.35)">'
      // lista esquerda, igual WhatsApp Web
      +'<div class="mw-wa-lista" style="width:370px;max-width:100%;flex:0 0 auto;display:flex;flex-direction:column;border-right:1px solid #222d34;background:#111b21">'
      +'<div style="display:flex;align-items:center;justify-content:space-between;padding:14px 16px 8px"><div><div style="font-size:22px;font-weight:700">WhatsApp</div><div style="font-size:12px;color:#8696a0">'+esc(id)+' · '+chats.length+' conversas</div></div>'
      +'<button type="button" title="Nova conversa" onclick="var f=document.getElementById(\'mwNova\');f.style.display=f.style.display===\'none\'?\'block\':\'none\'" style="width:44px;height:44px;border:0;border-radius:50%;background:#00a884;color:#111b21;font-size:22px;cursor:pointer">+</button></div>'
      +'<div id="mwNova" style="display:none;padding:0 12px 10px"><div style="background:#202c33;border-radius:10px;padding:10px">'
      +'<input id="mwTel" class="form-control mb-2" inputmode="tel" placeholder="Telefone destino (DDD + número)">'
      +'<input id="mwTexto" class="form-control mb-2" placeholder="Mensagem">'
      +'<button type="button" class="btn btn-success w-100" style="min-height:44px" onclick="crmMultiWhats.enviar(this)">Enviar</button>'
      +'<div id="mwEnvio" class="mt-2"></div></div></div>'
      +'<div style="padding:4px 12px 8px"><input id="mwBusca" placeholder="Pesquisar ou começar uma nova conversa" oninput="crmMultiWhats.filtrar(this.value)" style="width:100%;border:0;border-radius:999px;background:#202c33;color:#e9edef;padding:11px 18px;outline:none"></div>'
      +'<div style="display:flex;gap:8px;padding:0 12px 10px">'+chip('tudo','Tudo')+chip('naolidas','Não lidas')+chip('grupos','Grupos')+'</div>'
      +'<div id="mwLista" style="flex:1;overflow:auto">'
      +(chats.length?chats.map(function(c,i){
          return '<button type="button" class="mw-chat" data-busca="'+esc((c.nome+' '+c.id).toLowerCase())+'" data-naolidas="'+(c.naoLidas?1:0)+'" data-grupo="'+(c.grupo?1:0)+'" onclick="crmMultiWhats.abrirConversaIdx('+i+')" style="display:flex;gap:13px;align-items:center;width:100%;text-align:left;background:transparent;border:0;border-bottom:1px solid #1f2c33;color:#e9edef;padding:10px 14px;cursor:pointer">'
          +avatarHtml(c)
          +'<span style="flex:1;min-width:0"><span style="display:flex;justify-content:space-between;gap:8px"><strong style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-weight:500;font-size:16px">'+esc(c.nome)+'</strong><span style="font-size:12px;color:'+(c.naoLidas?'#00a884':'#8696a0')+';flex:0 0 auto">'+horaChat(c.quando)+'</span></span>'
          +'<span style="display:flex;justify-content:space-between;gap:8px;align-items:center;margin-top:2px"><span style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:#8696a0;font-size:14px">'+(c.minhaUltima?'<span style="color:#53bdeb">✓✓</span> ':'')+esc(c.ultima||'')+'</span>'
          +(c.naoLidas?'<span style="background:#00a884;color:#111b21;border-radius:999px;min-width:20px;height:20px;display:inline-flex;align-items:center;justify-content:center;font-size:12px;font-weight:700;padding:0 6px;flex:0 0 auto">'+c.naoLidas+'</span>':'')
          +'</span></span></button>';
        }).join(''):'<p style="color:#8696a0;padding:16px">Sem conversas (sessão desconectada ou vazia).</p>')
      +'</div></div>'
      // conversa direita
      +'<div class="mw-wa-conv" id="mwConversa" style="flex:1;min-width:0;display:flex;flex-direction:column;background:#222e35">'
      +'<div style="flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;padding:24px;color:#aebac1"><div style="font-size:44px">💬</div><div style="font-size:24px;color:#e9edef;margin:10px 0 6px">Caixa única do CRM</div><div>Escolha uma conversa à esquerda para ver o histórico<br>e responder sem sair do CRM.</div></div>'
      +'</div></div>';
    el.scrollIntoView({behavior:'smooth',block:'nearest'});
  }
  window.crmMultiWhats = {
    render: render, conectar: conectar, caixa: caixa,
    adicionar: function(btn){ conectar(document.getElementById('mwNome').value, document.getElementById('mwNumero').value, btn); },
    filtrar: function(q){
      estado.busca=String(q||'').toLowerCase();
      document.querySelectorAll('.mw-chat').forEach(function(b){
        var okBusca=!estado.busca||b.dataset.busca.indexOf(estado.busca)>=0;
        var okFiltro=estado.filtro==='tudo'||(estado.filtro==='naolidas'&&b.dataset.naolidas==='1')||(estado.filtro==='grupos'&&b.dataset.grupo==='1');
        b.style.display=(okBusca&&okFiltro)?'flex':'none';
      });
    },
    filtrarTipo: function(f){
      estado.filtro=f;
      document.querySelectorAll('.mw-chip').forEach(function(c){
        var ativo=c.dataset.filtro===f;
        c.style.background=ativo?'#00a884':'#202c33';
        c.style.color=ativo?'#111b21':'#aebac1';
      });
      window.crmMultiWhats.filtrar(estado.busca||'');
    },
    abrirConversaIdx: function(i){
      var c=estado.chats[i]; if(c) window.crmMultiWhats.abrirConversa(c.id,c.nome);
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
      var chat=estado.chats.find(function(c){return c.id===chatId;})||{nome:nome};
      el.innerHTML='<div style="display:flex;align-items:center;gap:12px;background:#202c33;padding:10px 16px">'
        +avatarHtml(chat,40)
        +'<div style="flex:1;min-width:0"><div style="font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">'+esc(nome)+'</div><div style="font-size:12px;color:#8696a0">'+esc(chatId.replace(/@.*$/,''))+'</div></div>'
        +'<button type="button" title="Atualizar" onclick="crmMultiWhats.abrirConversa(\''+esc(chatId)+'\',\''+esc(nome).replace(/'/g,'')+'\')" style="border:0;background:transparent;color:#aebac1;font-size:20px;cursor:pointer;min-width:44px;min-height:44px">↻</button>'
        +'<a href="/leads" style="color:#00a884;text-decoration:none;font-size:14px;padding:10px 6px">Card no CRM</a></div>'
        +'<div id="mwHistorico" style="flex:1;overflow:auto;background:#0b141a;padding:16px 6%">'
        +(msgs.length?msgs.map(function(m){
            var hora=m.quando?new Date(m.quando).toLocaleString('pt-BR',{day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'}):'';
            var texto=m.texto||(m.temMidia?'[mídia]':'['+esc(m.tipo)+']');
            return '<div style="display:flex;justify-content:'+(m.minha?'flex-end':'flex-start')+';margin:3px 0"><div style="max-width:65%;background:'+(m.minha?'#005c4b':'#202c33')+';color:#e9edef;border-radius:8px;padding:7px 10px 5px;white-space:pre-wrap;word-break:break-word;box-shadow:0 1px 1px rgba(0,0,0,.3)">'+esc(texto)+'<span style="float:right;margin:8px 0 0 12px;font-size:11px;color:#ffffff99">'+hora+(m.minha?' <span style="color:#53bdeb">✓✓</span>':'')+'</span></div></div>';
          }).join(''):'<p style="color:#8696a0;text-align:center">Sem mensagens nesta conversa.</p>')
        +'</div>'
        +'<div style="display:flex;gap:10px;align-items:center;background:#202c33;padding:10px 14px">'
        +'<input id="mwResposta" placeholder="Digite uma mensagem" onkeydown="if(event.key===\'Enter\')crmMultiWhats.responderConversa(this)" style="flex:1;border:0;border-radius:999px;background:#2a3942;color:#e9edef;padding:13px 18px;outline:none">'
        +'<button type="button" title="Enviar" onclick="crmMultiWhats.responderConversa(this)" style="width:48px;height:48px;flex:0 0 auto;border:0;border-radius:50%;background:#00a884;color:#111b21;font-size:20px;cursor:pointer">➤</button></div>'
        +'<div id="mwRespostaOut"></div>';
      var hist=document.getElementById('mwHistorico'); if(hist) hist.scrollTop=hist.scrollHeight;
    },
    responderConversa: async function(btn){
      var inp=document.getElementById('mwResposta'), out=document.getElementById('mwRespostaOut');
      if(!inp||!inp.value.trim()){ if(inp) inp.focus(); return; }
      var texto=inp.value;
      if(btn&&btn.tagName==='BUTTON'){ btn.disabled=true; btn.textContent='…'; }
      try{
        var d=await api({action:'send',nome:estado.sessaoAtiva,chatId:estado.chatAtivo,texto:texto});
        if(d.ok){ inp.value=''; var nome=(estado.chats.find(function(c){return c.id===estado.chatAtivo;})||{}).nome||estado.chatAtivo; window.crmMultiWhats.abrirConversa(estado.chatAtivo,nome); }
        else if(out) out.innerHTML='<div class="alert alert-danger py-2">Não enviou: '+esc(d.erro||'sessão desconectada')+'</div>';
      }catch(e){ if(out) out.innerHTML='<div class="alert alert-danger py-2">Não enviou: '+esc(e.message)+'</div>'; }
      finally{ if(btn&&btn.tagName==='BUTTON'){ btn.disabled=false; btn.textContent='➤'; } }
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
