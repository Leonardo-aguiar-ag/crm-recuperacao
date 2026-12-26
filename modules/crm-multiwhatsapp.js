/* MultiWhatsApp web (26/12/2026): vários WhatsApps ao mesmo tempo no CRM.
   Sessões persistentes vivem no gateway (WAHA); aqui é a tela: lista de
   números, status, conectar por QR 1x, caixa única e envio. 2666 oficial
   Meta também conecta por QR, com aviso de risco de coexistência. */
(function () {
  'use strict';
  var estado = { configurado: false, presets: [], sessoes: [], chats: [], sessaoAtiva: '', midiaCache: {}, pendentes: {}, msgsCache: {} };
  function esc(v){return String(v==null?'':v).replace(/[&<>"']/g,function(c){return{'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];});}
  async function api(payload){
    var user = (window.auth && auth.currentUser) || window.currentUser;
    var token = user ? await user.getIdToken() : '';
    var r = await fetch('/api/multiwhatsapp',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:JSON.stringify(payload)});
    var d=await r.json().catch(function(){return {};}); if(!r.ok && !d.erro) d.erro='Erro '+r.status; return d;
  }

  // Cache local (lista + histórico): reabrir mostra na hora e atualiza em
  // segundo plano — o gateway WEBJS é lento pra listar/abrir do zero.
  function lerCache(chave){
    try{ var v=JSON.parse(localStorage.getItem(chave)||'null'); return v&&v.dados?v:null; }catch(e){ return null; }
  }
  function gravarCache(chave, dados){
    try{ localStorage.setItem(chave, JSON.stringify({quando:Date.now(), dados:dados})); }
    catch(e){ try{ localStorage.removeItem(chave); }catch(_){} }
  }

  // Cache antigo guardou base64 de foto como texto/prévia: limpa na tela
  // mesmo antes da lista nova chegar do servidor.
  function pareceBase64(t){
    t=String(t||'').trim(); if(t.length<80) return false;
    if(/^data:[^;,]+;base64,/i.test(t)) return true;
    return /^[A-Za-z0-9+/=_-]+$/.test(t.replace(/\s+/g,''));
  }
  function miniaturaDe(t){
    t=String(t||'').trim().replace(/\s+/g,'');
    var du=t.match(/^data:(image\/[a-z0-9.+-]+);base64,(.+)$/i);
    if(du) return du[2].length<=900000?'data:'+du[1]+';base64,'+du[2]:'';
    if(!t||t.length>900000) return '';
    var p=[['/9j/','image/jpeg'],['iVBOR','image/png'],['R0lGOD','image/gif'],['UklGR','image/webp']];
    for(var i=0;i<p.length;i++) if(t.indexOf(p[i][0])===0) return 'data:'+p[i][1]+';base64,'+t;
    return '';
  }
  function previaLimpa(t){
    if(pareceBase64(t)) return miniaturaDe(t)?'📷 Foto':'📎 Mídia';
    return String(t||'');
  }
  function orientacaoPermissao(qual){
    return '<div style="margin-top:6px">Pra liberar: toque no <strong>cadeado/ícone ao lado do endereço</strong> (no app instalado: segure o ícone do CRM &gt; Informações do app &gt; Permissões) &gt; <strong>'+qual+'</strong> &gt; <strong>Permitir</strong>. Depois feche e abra o CRM e tente de novo. Se não aparecer, abra o CRM pelo Chrome, permita lá e reinstale o app.</div>';
  }
  function badge(st){
    var cor = st==='conectado'?'success':st==='aguardando_qr'?'warning':st==='falhou'?'danger':'secondary';
    var txt = {conectado:'Conectado',aguardando_qr:'Aguardando QR',falhou:'Falhou',desconectado:'Desconectado'}[st]||st;
    return '<span class="badge bg-'+cor+'">'+txt+'</span>';
  }

  // Troca fácil entre WhatsApps (igual painel multi): abas com avatar no
  // topo, 1 clique troca, bolinha de status e número curto.
  function contas(){
    var lista=[], usadas={};
    (estado.presets||[]).forEach(function(p){
      var s=(estado.sessoes||[]).find(function(x){return x.id===p.id;})
        ||(estado.sessoes||[]).find(function(x){return x.presetId===p.id;})
        ||(estado.sessoes||[]).find(function(x){return x.numero&&x.numero===p.numero;})||null;
      if(s) usadas[s.id]=true;
      lista.push({id:s?s.id:p.id,nome:p.nome,numero:p.numero,status:s?s.status:'desconectado'});
    });
    (estado.sessoes||[]).filter(function(x){return !usadas[x.id];}).forEach(function(x){
      lista.push({id:x.id,nome:x.id,numero:x.numero||'',status:x.status});
    });
    return lista;
  }
  function abasHtml(){
    var cor={conectado:'#00a884',aguardando_qr:'#f0b90b',falhou:'#ea0038',desconectado:'#8696a0'};
    var rot={conectado:'Conectado',aguardando_qr:'Aguardando QR',falhou:'Falhou',desconectado:'Desconectado'};
    return '<div class="mw-abas" style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;background:#202c33;border-radius:12px;padding:10px 12px;margin-bottom:10px">'
      + contas().map(function(c,i){
          var ativo=estado.sessaoAtiva===c.id;
          var curto=c.numero?String(c.numero).slice(-4):'';
          var ini=String(c.nome||'?').trim().split(/\s+/).slice(0,2).map(function(x){return x[0]||'';}).join('').toUpperCase();
          return '<button type="button" title="'+esc(c.nome)+' +'+esc(c.numero)+' — '+rot[c.status]+' (Alt+'+(i+1)+')" onclick="crmMultiWhats.trocar(\''+esc(c.id)+'\',\''+esc(c.numero)+'\',\''+esc(c.status)+'\')" style="display:flex;align-items:center;gap:9px;border:2px solid '+(ativo?'#00a884':'transparent')+';background:'+(ativo?'#005c4b':'#111b21')+';color:#e9edef;border-radius:999px;padding:6px 16px 6px 6px;cursor:pointer;min-height:52px">'
            + '<span style="position:relative;width:40px;height:40px;border-radius:50%;background:#00a884;color:#111b21;display:flex;align-items:center;justify-content:center;font-weight:700;font-size:15px;flex:0 0 auto">'+esc(ini)
            + '<span style="position:absolute;right:-1px;bottom:-1px;width:13px;height:13px;border-radius:50%;background:'+cor[c.status]+';border:2px solid #202c33"></span></span>'
            + '<span style="text-align:left;line-height:1.15"><strong style="font-size:14px;display:block">'+esc(c.nome)+'</strong><span style="font-size:12px;color:#aebac1">…'+esc(curto)+' · '+rot[c.status]+'</span></span></button>';
        }).join('')
      + '</div>';
  }
  function atualizarAbas(){
    document.querySelectorAll('.mw-abas-wrap').forEach(function(el){ el.innerHTML=abasHtml(); });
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
    var html = '<div class="mw-abas-wrap">'+abasHtml()+'</div><div class="alert alert-warning"><strong>Risco:</strong> número conectado por gateway não oficial pode ser restringido/banido, principalmente com disparo. O <strong>2666 oficial</strong> está em coexistência Meta: conectar por QR aqui também é possível, mas pode afetar a coexistência — sem disparo nele.</div>';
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
      var recriacoes=0, semQr=0, qrMostrado=false, falhasSeguidas=0;
      for(var i=0;i<90;i++){
        var d=await api({action:'qr',nome:id});
        if(d.qr){ semQr=0; qrMostrado=true; falhasSeguidas=0; if(alvo) alvo.innerHTML='<img alt="QR WhatsApp" style="max-width:240px;width:100%" src="'+d.qr+'"><div class="small">Escaneie: WhatsApp &gt; Aparelhos conectados &gt; Conectar aparelho.</div>'; }
        else { semQr++; if(alvo && i>2) alvo.innerHTML='<div class="alert alert-warning py-2">Aguardando QR… '+(d.erro?esc(d.erro):'')+'</div>'; }
        var st=await api({action:'status'});
        var sess=(st.sessoes||[]).find(function(x){return x.id===id;});
        if(sess&&sess.status==='conectado'){ if(alvo) alvo.innerHTML='<div class="alert alert-success py-2">Conectado! Abrindo conversas…</div>'; estado.sessaoAtiva=''; setTimeout(function(){ render(); },800); return; }
        // QR estável: depois que o QR apareceu, NUNCA recriar (apagaria a
        // sessão e trocaria o QR antes de escanear — loop do 6740).
        // Falha transitória: reinicia a mesma sessão; recriar é último
        // recurso, 1x, e só se nenhum QR chegou a aparecer.
        if(sess&&sess.status==='falhou') falhasSeguidas++; else if(sess) falhasSeguidas=0;
        if(falhasSeguidas>=3 && recriacoes<2){
          recriacoes++; falhasSeguidas=0; semQr=0;
          var ultimoRecurso=!qrMostrado && recriacoes>=2;
          if(alvo) alvo.innerHTML='<div class="alert alert-info py-2">'+(ultimoRecurso?'Recriando a sessão uma vez…':'Reiniciando a sessão, sem trocar o QR…')+'</div>';
          var re=await api({action:'start',nome:id,numero:numero,recriar:ultimoRecurso});
          if(!re.ok) throw new Error(re.erro||'Gateway não reiniciou a sessão.');
          id=re.id||id;
        } else if(semQr>=30 && !qrMostrado && recriacoes<1){
          recriacoes++; semQr=0;
          if(alvo) alvo.innerHTML='<div class="alert alert-info py-2">QR demorou — reiniciando a sessão…</div>';
          var re2=await api({action:'start',nome:id,numero:numero});
          if(!re2.ok) throw new Error(re2.erro||'Gateway não reiniciou a sessão.');
          id=re2.id||id;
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
  function linhaChat(c,i){
    var et=(estado.etiquetas||{})[c.id]||'';
    return '<button type="button" class="mw-chat" data-idx="'+i+'" data-busca="'+esc((c.nome+' '+c.id+' '+et).toLowerCase())+'" data-naolidas="'+(c.naoLidas?1:0)+'" data-grupo="'+(c.grupo?1:0)+'" data-etiqueta="'+(et?1:0)+'" onclick="crmMultiWhats.abrirConversaIdx('+i+')" style="display:flex;gap:13px;align-items:center;width:100%;text-align:left;background:transparent;border:0;border-bottom:1px solid #1f2c33;color:#e9edef;padding:10px 14px;cursor:pointer">'
      +avatarHtml(c)
      +'<span style="flex:1;min-width:0"><span style="display:flex;justify-content:space-between;gap:8px"><strong style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-weight:500;font-size:16px">'+esc(c.nome)+'</strong><span style="font-size:12px;color:'+(c.naoLidas?'#00a884':'#8696a0')+';flex:0 0 auto">'+horaChat(c.quando)+'</span></span>'
      +'<span style="display:flex;justify-content:space-between;gap:8px;align-items:center;margin-top:2px"><span style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:#8696a0;font-size:14px">'+(et?'<span style="background:#005c4b;color:#d9fdd3;border-radius:999px;padding:1px 8px;font-size:11px;margin-right:6px">'+esc(et)+'</span>':'')+(c.minhaUltima?'<span style="color:#53bdeb">✓✓</span> ':'')+esc(previaLimpa(c.ultima||''))+'</span>'
      +(c.naoLidas?'<span style="background:#00a884;color:#111b21;border-radius:999px;min-width:20px;height:20px;display:inline-flex;align-items:center;justify-content:center;font-size:12px;font-weight:700;padding:0 6px;flex:0 0 auto">'+c.naoLidas+'</span>':'')
      +'</span></span></button>';
  }
  function montarLista(){
    var lista=document.getElementById('mwLista'); if(!lista) return;
    var chats=estado.chats;
    lista.innerHTML=(chats.length?chats.map(linhaChat).join(''):'<p style="color:#8696a0;padding:16px">Sem conversas (sessão desconectada ou vazia).</p>')
      +(chats.length>=100?'<button type="button" id="mwMais" onclick="crmMultiWhats.carregarMais(this)" style="width:100%;border:0;background:#202c33;color:#00a884;padding:14px;cursor:pointer;font-size:15px">Carregar mais conversas</button>':'');
    var cont=document.getElementById('mwContagem');
    if(cont) cont.textContent=estado.sessaoAtiva+' · '+chats.length+' conversas'+(estado.atualizando?' · atualizando…':'');
    if(window.crmMultiWhats) window.crmMultiWhats.filtrar(estado.busca||'');
  }
  function montarCaixa(id){
    var el=document.getElementById('mwCaixa'); if(!el) return;
    var chats=estado.chats;
    var totalNaoLidas=chats.reduce(function(a,c){return a+(c.naoLidas||0);},0);
    var chip=function(f,txt){return '<button type="button" class="mw-chip" data-filtro="'+f+'" onclick="crmMultiWhats.filtrarTipo(\''+f+'\')" style="border:0;border-radius:999px;padding:6px 14px;background:'+(f==='tudo'?'#00a884':'#202c33')+';color:'+(f==='tudo'?'#111b21':'#aebac1')+';font-size:14px;cursor:pointer">'+txt+'</button>';};
    el.innerHTML='<div class="mw-abas-wrap">'+abasHtml()+'</div><style>@media(max-width:768px){.mw-wa{flex-direction:column!important;height:auto!important}.mw-wa-lista{width:100%!important;max-height:55vh}.mw-wa-conv{min-height:55vh}}</style>'
      +'<div class="mw-wa" style="display:flex;height:660px;border-radius:10px;overflow:hidden;background:#111b21;color:#e9edef;box-shadow:0 2px 12px rgba(0,0,0,.35)">'
      +'<div class="mw-wa-lista" style="width:370px;max-width:100%;flex:0 0 auto;display:flex;flex-direction:column;border-right:1px solid #222d34;background:#111b21">'
      +'<div style="display:flex;align-items:center;justify-content:space-between;padding:14px 16px 8px"><div><div style="font-size:22px;font-weight:700">WhatsApp'+(totalNaoLidas?' <span style="background:#00a884;color:#111b21;border-radius:999px;font-size:13px;padding:2px 9px;vertical-align:middle">'+totalNaoLidas+'</span>':'')+'</div><div id="mwContagem" style="font-size:12px;color:#8696a0">'+esc(id)+' · '+chats.length+' conversas</div></div>'
      +'<span><button type="button" title="Permissões: microfone, câmera e notificações" onclick="crmMultiWhats.painelPermissoes()" style="width:44px;height:44px;border:0;border-radius:50%;background:transparent;color:#aebac1;font-size:19px;cursor:pointer">🔔</button><button type="button" title="Atualizar conversas" onclick="crmMultiWhats.caixa(\''+esc(id)+'\')" style="width:44px;height:44px;border:0;border-radius:50%;background:transparent;color:#aebac1;font-size:22px;cursor:pointer">↻</button>'
      +'<button type="button" title="Nova conversa" onclick="var f=document.getElementById(\'mwNova\');f.style.display=f.style.display===\'none\'?\'block\':\'none\'" style="width:44px;height:44px;border:0;border-radius:50%;background:#00a884;color:#111b21;font-size:22px;cursor:pointer">+</button></span></div>'
      +'<div id="mwNova" style="display:none;padding:0 12px 10px"><div style="background:#202c33;border-radius:10px;padding:10px">'
      +'<input id="mwTel" class="form-control mb-2" inputmode="tel" placeholder="Telefone destino (DDD + número)">'
      +'<input id="mwTexto" class="form-control mb-2" placeholder="Mensagem">'
      +'<button type="button" class="btn btn-success w-100" style="min-height:44px" onclick="crmMultiWhats.enviar(this)">Enviar</button>'
      +'<div id="mwEnvio" class="mt-2"></div></div></div>'
      +'<div style="padding:4px 12px 8px"><input id="mwBusca" placeholder="Pesquisar ou começar uma nova conversa (Ctrl+K)" oninput="crmMultiWhats.filtrar(this.value)" style="width:100%;border:0;border-radius:999px;background:#202c33;color:#e9edef;padding:11px 18px;outline:none"></div>'
      +'<div style="display:flex;gap:8px;padding:0 12px 10px;flex-wrap:wrap">'+chip('tudo','Tudo')+chip('naolidas','Não lidas')+chip('grupos','Grupos')+chip('etiquetadas','Etiquetas')+'</div>'
      +'<div id="mwPermOut" style="padding:0 12px"></div><div id="mwLista" style="flex:1;overflow:auto"></div></div>'
      +'<div class="mw-wa-conv" id="mwConversa" style="flex:1;min-width:0;display:flex;flex-direction:column;background:#222e35">'
      +'<div style="flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;padding:24px;color:#aebac1"><div style="font-size:44px">💬</div><div style="font-size:24px;color:#e9edef;margin:10px 0 6px">Caixa única do CRM</div><div>Escolha uma conversa à esquerda para ver o histórico<br>e responder sem sair do CRM.</div></div>'
      +'</div></div>';
    montarLista();
  }
  async function caixa(id, btn){
    var trocou=estado.sessaoAtiva!==id;
    estado.sessaoAtiva=id; atualizarAbas(); estado.filtro='tudo'; estado.busca='';
    try{ estado.etiquetas=JSON.parse(localStorage.getItem('mw-etiquetas')||'{}'); }catch(e){ estado.etiquetas={}; }
    var el=document.getElementById('mwCaixa');
    var cache=lerCache('mw-cache2-chats-'+id);
    if(cache&&cache.dados&&cache.dados.length){
      // Mostra o cache na hora; busca a lista nova em segundo plano.
      estado.chats=cache.dados; estado.atualizando=true;
      if(trocou||!document.getElementById('mwLista')) montarCaixa(id); else montarLista();
    } else if(el){
      el.innerHTML='<div class="alert alert-info py-2">Carregando conversas de '+esc(id)+'…</div>';
    }
    if(btn){ btn.disabled=true; btn.textContent='Abrindo…'; }
    var d;
    try{ d=await api({action:'chats',nome:id,limit:100}); }
    catch(e){ d={ok:false,erro:e.message}; }
    finally{ if(btn){ btn.disabled=false; btn.textContent='Caixa única'; } estado.atualizando=false; }
    if(!el) return;
    if(d.ok===false){
      if(cache&&cache.dados&&cache.dados.length){ montarLista(); return; } // fica no cache
      el.innerHTML='<div class="alert alert-danger py-2">Caixa única de '+esc(id)+' não abriu: '+esc(d.erro||'sessão desconectada')+' Conecte pelo QR primeiro.</div>'; return;
    }
    estado.chats=d.chats||[];
    gravarCache('mw-cache2-chats-'+id, estado.chats.slice(0,150));
    if(!document.getElementById('mwLista')){ montarCaixa(id); el.scrollIntoView({behavior:'smooth',block:'nearest'}); }
    else montarLista(); // atualiza só a lista, sem fechar a conversa aberta
  }
  window.crmMultiWhats = {
    render: render, conectar: conectar, caixa: caixa,
    trocar: function(id, numero, status){
      if(estado.sessaoAtiva===id && document.getElementById('mwLista')) return;
      if(status==='conectado'){ caixa(id); var el=document.getElementById('mwCaixa'); if(el) el.scrollIntoView({behavior:'smooth',block:'nearest'}); }
      else { var qr=document.getElementById('qr-'+id); if(qr) qr.scrollIntoView({behavior:'smooth',block:'center'}); conectar(id, numero); }
    },
    adicionar: function(btn){ conectar(document.getElementById('mwNome').value, document.getElementById('mwNumero').value, btn); },
    filtrar: function(q){
      estado.busca=String(q||'').toLowerCase();
      document.querySelectorAll('.mw-chat').forEach(function(b){
        var okBusca=!estado.busca||b.dataset.busca.indexOf(estado.busca)>=0;
        var okFiltro=estado.filtro==='tudo'||(estado.filtro==='naolidas'&&b.dataset.naolidas==='1')||(estado.filtro==='grupos'&&b.dataset.grupo==='1')||(estado.filtro==='etiquetadas'&&b.dataset.etiqueta==='1');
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
    painelContato: function(){
      estado.modoContato=true;
      var el=document.getElementById('mwConversa'); if(!el||!estado.chatAtivo) return;
      var chat=estado.chats.find(function(c){return c.id===estado.chatAtivo;})||{nome:estado.chatAtivo,id:estado.chatAtivo};
      var msgs=estado.msgsCache[estado.chatAtivo]||[];
      var midias=msgs.filter(function(m){return m.miniatura||miniaturaDe(m.texto);});
      var etiqueta=(estado.etiquetas||{})[estado.chatAtivo]||'';
      var numero=String(chat.id||'').replace(/@.*$/,'');
      var fotoGrande=chat.foto?'<img alt="" src="'+esc(chat.foto)+'" style="width:160px;height:160px;border-radius:50%;object-fit:cover">':avatarHtml(chat,160);
      el.innerHTML='<div style="display:flex;align-items:center;gap:12px;background:#202c33;padding:10px 16px">'
        +'<button type="button" title="Voltar (Esc)" onclick="crmMultiWhats.abrirConversa(\''+esc(chat.id)+'\',\''+esc(chat.nome).replace(/'/g,'')+'\')" style="border:0;background:transparent;color:#aebac1;font-size:22px;cursor:pointer;min-width:44px;min-height:44px">←</button>'
        +'<div style="font-weight:500">Informações do contato</div></div>'
        +'<div style="flex:1;overflow:auto;background:#111b21;padding:24px 20px">'
        +'<div style="text-align:center">'+fotoGrande
        +'<div style="font-size:24px;margin-top:14px">'+esc(chat.nome||numero)+'</div>'
        +'<div style="color:#8696a0;margin-top:4px">'+(chat.grupo?'Grupo':'+'+esc(numero))+'</div></div>'
        +'<div style="background:#202c33;border-radius:10px;padding:16px;margin-top:22px">'
        +'<div style="color:#8696a0;font-size:13px">Sobre</div><div style="margin-top:5px">'+esc(chat.sobre||'—')+'</div>'
        +'<div style="color:#8696a0;font-size:13px;margin-top:14px">Número</div><div style="margin-top:5px">+'+esc(numero)+'</div>'
        +(chat.naoLidas?'<div style="color:#8696a0;font-size:13px;margin-top:14px">Não lidas</div><div style="margin-top:5px">'+chat.naoLidas+'</div>':'')
        +'</div>'
        +'<div style="background:#202c33;border-radius:10px;padding:16px;margin-top:12px">'
        +'<div style="display:flex;justify-content:space-between;align-items:center"><span>Mídia da conversa</span><span style="color:#8696a0;font-size:13px">'+midias.length+'</span></div>'
        +(midias.length?'<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(84px,1fr));gap:6px;margin-top:12px">'
          +midias.slice(-30).map(function(m){var src=m.miniatura||miniaturaDe(m.texto);return '<img alt="Foto da conversa" src="'+src+'" onclick="crmMultiWhats.ampliarFoto(this.src)" style="width:100%;height:84px;object-fit:cover;border-radius:8px;cursor:zoom-in">';}).join('')+'</div>'
          :'<div style="color:#8696a0;margin-top:8px;font-size:14px">Nenhuma foto carregada nesta conversa ainda.</div>')
        +'</div>'
        +'<div style="background:#202c33;border-radius:10px;padding:16px;margin-top:12px">'
        +'<div style="color:#8696a0;font-size:13px">Etiqueta</div>'
        +'<div style="margin-top:6px">'+(etiqueta?'<span style="background:#005c4b;color:#d9fdd3;border-radius:999px;padding:4px 12px">'+esc(etiqueta)+'</span>':'<span style="color:#8696a0">Sem etiqueta</span>')+'</div>'
        +'<button type="button" onclick="crmMultiWhats.abrirConversa(\''+esc(chat.id)+'\',\''+esc(chat.nome).replace(/'/g,'')+'\').then(function(){crmMultiWhats.painelEtiquetas();})" style="border:0;border-radius:999px;background:#00a884;color:#111b21;padding:11px 18px;margin-top:14px;cursor:pointer;font-weight:600;min-height:44px">🏷 Etiquetar</button>'
        +'</div>'
        +'<div style="background:#202c33;border-radius:10px;padding:16px;margin-top:12px">'
        +'<div style="color:#8696a0;font-size:13px">CRM</div>'
        +'<div style="margin-top:6px">Etapa sugerida: <strong>'+esc((chat.insight&&chat.insight.etapa)||'Atendimento')+'</strong></div>'
        +'<button type="button" onclick="crmMultiWhats.abrirCardCRM()" style="border:0;background:#00a884;color:#111b21;border-radius:999px;padding:11px 18px;margin-top:14px;font-weight:600;cursor:pointer;min-height:44px">Abrir card no CRM</button>'
        +'</div></div>';
    },
    ligar: function(video){
      // Gateway WAHA/WEBJS não faz ligação: abre a conversa no WhatsApp
      // (app/celular ou WhatsApp Web), onde o botão de ligar funciona.
      var tel=String(estado.chatAtivo||'').replace(/@.*$/,'').replace(/\D/g,'');
      if(!tel){ if(window.showToast) window.showToast('Sem número para ligar nesta conversa.','warning'); return; }
      if(window.showToast) window.showToast('Abrindo no WhatsApp pra '+(video?'vídeo-chamada':'ligação')+'…','info');
      window.open('https://wa.me/'+tel,'_blank','noopener');
    },
    voltarConversa: async function(){
      estado.modoContato=false;
      var chat=estado.chats.find(function(c){return c.id===estado.chatAtivo;})||{};
      var msgs=estado.msgsCache[estado.chatAtivo];
      if(msgs&&msgs.length){ window.crmMultiWhats.montarConversa(estado.chatAtivo,chat.nome||estado.chatAtivo,msgs); return; }
      await window.crmMultiWhats.abrirConversa(estado.chatAtivo,chat.nome||estado.chatAtivo);
    },
    abrirCardCRM: function(){
      // Abre direto a ficha do lead/cliente pelo telefone da conversa.
      var tel=String(estado.chatAtivo||'').replace(/@.*$/,'').replace(/\D/g,'');
      var fim=tel.slice(-11);
      var casa=function(l){ var t=String((l&&(l.telefoneNormalizado||l.telefone||l.whatsapp))||'').replace(/\D/g,''); return t&&fim&&t.slice(-11)===fim; };
      var lead=(window.leadsData||[]).find(casa);
      if(lead&&window.editarLead){ window.editarLead(lead.id); return; }
      var cli=(window.clients||[]).find(casa);
      if(cli&&window.editarCliente){ window.editarCliente(cli.id); return; }
      if(window.showToast) window.showToast('Nenhum card no CRM com esse telefone ainda.','warning');
      else alert('Nenhum card no CRM com esse telefone ainda.');
    },
    fecharConversa: function(){
      estado.chatAtivo=''; estado.modoContato=false;
      var p=document.getElementById('mwPainel'); if(p) p.style.display='none';
      var el=document.getElementById('mwConversa');
      if(el) el.innerHTML='<div style="flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;padding:24px;color:#aebac1"><div style="font-size:44px">💬</div><div style="font-size:24px;color:#e9edef;margin:10px 0 6px">Caixa única do CRM</div><div>Escolha uma conversa à esquerda (↑↓ navega, Enter abre).<br>Ctrl+K busca · Esc sai da conversa.</div></div>';
      document.querySelectorAll('.mw-chat').forEach(function(b){ b.style.background='transparent'; });
      var busca=document.getElementById('mwBusca'); if(busca) busca.focus();
    },
    navegar: function(delta){
      var visiveis=Array.prototype.filter.call(document.querySelectorAll('.mw-chat'),function(b){return b.style.display!=='none';});
      if(!visiveis.length) return;
      var atual=visiveis.findIndex(function(b){ return estado.chats[+b.dataset.idx] && estado.chats[+b.dataset.idx].id===estado.chatAtivo; });
      var prox=atual<0?(delta>0?0:visiveis.length-1):Math.min(visiveis.length-1,Math.max(0,atual+delta));
      var alvo=visiveis[prox];
      document.querySelectorAll('.mw-chat').forEach(function(b){ b.style.background=b===alvo?'#202c33':'transparent'; });
      alvo.scrollIntoView({block:'nearest'});
      window.crmMultiWhats.abrirConversaIdx(+alvo.dataset.idx);
    },
    abrirConversaIdx: function(i){
      estado.modoContato=false;
      var c=estado.chats[i]; if(c) window.crmMultiWhats.abrirConversa(c.id,c.nome);
    },
    carregarMais: async function(btn){
      if(btn){ btn.disabled=true; btn.textContent='Carregando…'; }
      var d=await api({action:'chats',nome:estado.sessaoAtiva,limit:100,offset:estado.chats.length}).catch(function(e){return {ok:false,erro:e.message};});
      if(d.ok&&d.chats&&d.chats.length){
        var vistos={}; estado.chats.forEach(function(c){vistos[c.id]=1;});
        estado.chats=estado.chats.concat(d.chats.filter(function(c){return !vistos[c.id];}));
        gravarCache('mw-cache2-chats-'+estado.sessaoAtiva, estado.chats.slice(0,150));
      }
      montarLista();
    },
    bolhaHtml: function(m){
      var hora=m.quando?new Date(m.quando).toLocaleString('pt-BR',{day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'}):'';
      var icones={midia:'📎 Mídia',image:'📷 Foto',video:'🎥 Vídeo',audio:'🎤 Áudio',ptt:'🎤 Áudio',document:'📄 Documento',sticker:'🏷 Figurinha',location:'📍 Localização',vcard:'👤 Contato'};
      var corpo='';
      var mini=m.miniatura||miniaturaDe(m.texto);
      var textoLimpo=(pareceBase64(m.texto)||['📎 Mídia','📷 Foto','🎥 Vídeo','🎤 Áudio','📄 Documento','🏷 Figurinha'].indexOf(String(m.texto||'').trim())>=0)?'':String(m.texto||'');
      var rotuloAntigo=['📎 Mídia','📷 Foto','🎥 Vídeo','🎤 Áudio','📄 Documento','🏷 Figurinha'].indexOf(String(m.texto||'').trim())>=0;
      var ehMidia=m.temMidia||icones[m.tipo]||mini||pareceBase64(m.texto)||rotuloAntigo;
      if(rotuloAntigo&&!m.tipo) m.tipo=m.texto.indexOf('Foto')>=0?'image':'midia';
      if(ehMidia&&m.id){
        var rotulo=icones[m.tipo]||(mini?'📷 Foto':'📎 Mídia');
        var dentro=mini?'<img alt="Foto" src="'+mini+'" style="max-width:280px;width:100%;border-radius:8px;display:block"><span style="display:block;font-size:12px;color:#aebac1;margin-top:4px">'+rotulo+' · toque para ampliar</span>'
          :rotulo+(m.midiaNome?' · '+esc(m.midiaNome):'')+'<span style="display:block;font-size:12px;color:#aebac1;margin-top:3px">Toque para abrir</span>';
        corpo='<button type="button" class="mw-midia'+((m.tipo==='image'||mini)?' mw-midia-auto':'')+'" data-msg="'+esc(m.id)+'" data-tipo="'+esc(m.tipo||(mini?'image':''))+'" onclick="crmMultiWhats.abrirMidia(this)" style="display:block;width:100%;border:0;background:rgba(255,255,255,.08);color:#e9edef;border-radius:8px;padding:'+(mini?'4px':'14px 12px')+';cursor:pointer;font-size:15px;text-align:left">'+dentro+'</button>';
      } else if(mini){
        corpo='<img alt="Foto" src="'+mini+'" onclick="crmMultiWhats.ampliarFoto(this.src)" style="max-width:280px;width:100%;border-radius:8px;cursor:zoom-in;display:block">';
      }
      if(textoLimpo) corpo+=(corpo?'<div style="margin-top:5px">':'')+esc(textoLimpo)+(corpo?'</div>':'');
      if(!corpo) corpo=esc(icones[m.tipo]||'📎 Mídia');
      var status=m.pendente?' <span class="mw-status" style="color:#ffffff99">enviando…</span>'
        :m.falhou?' <button type="button" onclick="crmMultiWhats.reenviarTemp(\''+esc(m.id)+'\')" style="border:0;background:transparent;color:#f2b8b5;cursor:pointer;padding:0">falhou — tocar pra reenviar</button>'
        :(m.minha?' <span style="color:#53bdeb">✓✓</span>':'');
      return '<div class="mw-bolha" id="bolha-'+esc(m.id||'')+'" style="display:flex;justify-content:'+(m.minha?'flex-end':'flex-start')+';margin:3px 0"><div style="max-width:65%;background:'+(m.minha?'#005c4b':'#202c33')+';color:#e9edef;border-radius:8px;padding:7px 10px 5px;white-space:pre-wrap;word-break:break-word;box-shadow:0 1px 1px rgba(0,0,0,.3)">'+corpo+'<span style="float:right;margin:8px 0 0 12px;font-size:11px;color:#ffffff99">'+hora+status+'</span></div></div>';
    },
    montarConversa: function(chatId, nome, msgs){
      estado.modoContato=false;
      var el=document.getElementById('mwConversa'); if(!el) return;
      var rascunho=(document.getElementById('mwResposta')||{}).value||'';
      var chat=estado.chats.find(function(c){return c.id===chatId;})||{nome:nome};
      el.innerHTML='<div style="display:flex;align-items:center;gap:12px;background:#202c33;padding:10px 16px">'
        +'<button type="button" title="Informações do contato" onclick="crmMultiWhats.painelContato()" style="display:flex;align-items:center;gap:12px;flex:1;min-width:0;border:0;background:transparent;color:#e9edef;cursor:pointer;text-align:left;padding:0">'
        +avatarHtml(chat,40)
        +'<span style="flex:1;min-width:0"><span style="display:block;font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">'+esc(nome)+'</span><span style="display:block;font-size:12px;color:#8696a0">'+esc(chatId.replace(/@.*$/,''))+' · toque para informações</span></span></button>'
        +'<button type="button" title="Atualizar" onclick="crmMultiWhats.abrirConversa(\''+esc(chatId)+'\',\''+esc(nome).replace(/'/g,'')+'\')" style="border:0;background:transparent;color:#aebac1;font-size:20px;cursor:pointer;min-width:44px;min-height:44px">↻</button>'
        +'<button type="button" title="Marcar como lida" onclick="crmMultiWhats.marcarLida(this)" style="border:0;background:transparent;color:#aebac1;font-size:17px;cursor:pointer;min-width:44px;min-height:44px">✓✓</button>'
        +'<button type="button" title="Arquivar conversa" onclick="crmMultiWhats.arquivar(this)" style="border:0;background:transparent;color:#aebac1;font-size:18px;cursor:pointer;min-width:44px;min-height:44px">🗄</button>'
        +'<button type="button" onclick="crmMultiWhats.abrirCardCRM()" style="border:0;background:transparent;color:#00a884;font-size:14px;padding:10px 6px;cursor:pointer;min-height:44px">Card no CRM</button></div>'
        +'<div id="mwHistorico" style="flex:1;overflow:auto;background:#0b141a;padding:16px 6%">'
        +(msgs.length?msgs.map(function(m){return window.crmMultiWhats.bolhaHtml(m);}).join(''):'<p style="color:#8696a0;text-align:center">Sem mensagens nesta conversa.</p>')
        +'</div>'
        +'<div id="mwPainel" style="display:none;background:#111b21;border-top:1px solid #222d34;padding:12px 16px;max-height:220px;overflow:auto"></div>'
        +'<div style="display:flex;gap:6px;align-items:center;background:#202c33;padding:10px 12px">'
        +'<button type="button" title="Respostas rápidas" onclick="crmMultiWhats.painelRapidas()" style="width:44px;height:44px;flex:0 0 auto;border:0;border-radius:50%;background:transparent;color:#aebac1;font-size:20px;cursor:pointer">⚡</button>'
        +'<button type="button" title="Etiquetas" onclick="crmMultiWhats.painelEtiquetas()" style="width:44px;height:44px;flex:0 0 auto;border:0;border-radius:50%;background:transparent;color:#aebac1;font-size:19px;cursor:pointer">🏷</button>'
        +'<label title="Tirar foto ou gravar vídeo" style="width:44px;height:44px;flex:0 0 auto;display:flex;align-items:center;justify-content:center;color:#aebac1;font-size:20px;cursor:pointer">📷<input type="file" accept="image/*,video/*" capture="environment" style="display:none" onchange="crmMultiWhats.anexar(this)"></label>'
        +'<label title="Anexar foto, vídeo, áudio ou documento" style="width:44px;height:44px;flex:0 0 auto;display:flex;align-items:center;justify-content:center;color:#aebac1;font-size:21px;cursor:pointer">📎<input type="file" style="display:none" onchange="crmMultiWhats.anexar(this)"></label>'
        +'<input id="mwResposta" placeholder="Digite uma mensagem (Enter envia)" onkeydown="if(event.key===\'Enter\')crmMultiWhats.responderConversa(this)" style="flex:1;min-width:0;border:0;border-radius:999px;background:#2a3942;color:#e9edef;padding:13px 18px;outline:none">'
        +'<button type="button" id="mwMic" title="Gravar áudio" onclick="crmMultiWhats.gravarAudio(this)" style="width:48px;height:48px;flex:0 0 auto;border:0;border-radius:50%;background:#2a3942;color:#aebac1;font-size:20px;cursor:pointer">🎤</button>'
        +'<button type="button" title="Enviar" onclick="crmMultiWhats.responderConversa(this)" style="width:48px;height:48px;flex:0 0 auto;border:0;border-radius:50%;background:#00a884;color:#111b21;font-size:20px;cursor:pointer">➤</button></div>'
        +'<div id="mwRespostaOut"></div>';
      var inp=document.getElementById('mwResposta'); if(inp&&rascunho) inp.value=rascunho;
      var hist=document.getElementById('mwHistorico'); if(hist) hist.scrollTop=hist.scrollHeight;
      // Fotos carregam sozinhas quando entram na tela (lazy), sem travar a abertura.
      if(window.IntersectionObserver){
        var obs=new IntersectionObserver(function(entradas){
          entradas.forEach(function(en){ if(en.isIntersecting){ obs.unobserve(en.target); window.crmMultiWhats.abrirMidia(en.target,true); } });
        },{root:hist});
        el.querySelectorAll('.mw-midia-auto').forEach(function(b){ obs.observe(b); });
      }
    },
    abrirConversa: async function(chatId, nome){
      estado.chatAtivo=chatId;
      document.querySelectorAll('.mw-chat').forEach(function(b){
        var c=estado.chats[+b.dataset.idx];
        b.style.background=(c&&c.id===chatId)?'#202c33':'transparent';
      });
      var el=document.getElementById('mwConversa'); if(!el) return;
      var chave='mw-cache2-msgs-'+estado.sessaoAtiva+'-'+chatId;
      var cache=lerCache(chave);
      if(cache&&cache.dados&&cache.dados.length) window.crmMultiWhats.montarConversa(chatId,nome,cache.dados);
      else el.innerHTML='<div class="alert alert-info py-2">Abrindo conversa com '+esc(nome)+'…</div>';
      var d;
      try{ d=await api({action:'messages',nome:estado.sessaoAtiva,chatId:chatId,limit:100}); }
      catch(e){ d={ok:false,erro:e.message}; }
      if(estado.chatAtivo!==chatId) return; // já trocou de conversa
      if(d.ok===false){
        if(cache&&cache.dados&&cache.dados.length) return; // fica no cache
        el.innerHTML='<div class="alert alert-danger py-2">Não abriu: '+esc(d.erro||'erro')+'</div>'; return;
      }
      var msgs=d.mensagens||[];
      estado.msgsCache[chatId]=msgs;
      gravarCache(chave, msgs.slice(-100));
      if(estado.modoContato) return; // não fecha o painel de contato aberto
      window.crmMultiWhats.montarConversa(chatId,nome,msgs);
    },
    abrirMidia: async function(btn, automatico){
      var msgId=btn.dataset.msg, tipo=btn.dataset.tipo;
      if(btn.dataset.abrindo) return;
      var original=btn.innerHTML;
      var tinhaFoto=!!btn.querySelector('img');
      var mostrar=function(d){
        if(!d||!d.ok){
          btn.dataset.abrindo='';
          if(tinhaFoto){ btn.innerHTML=original+(automatico?'':'<span style="display:block;font-size:12px;color:#f2b8b5;margin-top:4px">⚠ Foto em tamanho maior não baixou. Toque para tentar de novo.</span>'); }
          else btn.innerHTML='⚠ '+esc((d&&d.erro)||'Não abriu a mídia.')+'<span style="display:block;font-size:12px;color:#aebac1">Toque para tentar de novo</span>';
          return;
        }
        var mime=d.mimetype||'';
        if(mime.indexOf('image/')===0||tipo==='image'||tipo==='sticker'){
          btn.outerHTML='<img alt="Foto" src="'+d.dataUrl+'" onclick="crmMultiWhats.ampliarFoto(this.src)" style="max-width:280px;width:100%;border-radius:8px;cursor:zoom-in;display:block">';
        } else if(mime.indexOf('audio/')===0||tipo==='audio'||tipo==='ptt'){
          btn.outerHTML='<audio controls autoplay src="'+d.dataUrl+'" style="max-width:280px;width:100%"></audio>';
        } else if(mime.indexOf('video/')===0||tipo==='video'){
          btn.outerHTML='<video controls src="'+d.dataUrl+'" style="max-width:320px;width:100%;border-radius:8px"></video>';
        } else {
          btn.outerHTML='<a href="'+d.dataUrl+'" download="'+esc(d.filename||'arquivo')+'" style="color:#00a884">📄 Baixar '+esc(d.filename||'documento')+'</a>';
        }
      };
      if(estado.midiaCache[msgId]){ mostrar(estado.midiaCache[msgId]); return; }
      btn.dataset.abrindo='1';
      if(!tinhaFoto) btn.innerHTML='⏳ Abrindo mídia…';
      var d=await api({action:'media',nome:estado.sessaoAtiva,chatId:estado.chatAtivo,messageId:msgId}).catch(function(e){return {ok:false,erro:e.message};});
      if(d.ok) estado.midiaCache[msgId]=d;
      mostrar(d);
    },
    ampliarFoto: function(src){
      var antigo=document.getElementById('mwFotoAmpliada'); if(antigo) antigo.remove();
      var ov=document.createElement('div'); ov.id='mwFotoAmpliada';
      ov.style.cssText='position:fixed;inset:0;background:rgba(0,0,0,.92);z-index:9999;display:flex;align-items:center;justify-content:center;cursor:zoom-out;padding:16px';
      ov.innerHTML='<img alt="Foto ampliada" src="'+src+'" style="max-width:100%;max-height:100%;border-radius:8px"><button type="button" title="Fechar (Esc)" style="position:absolute;top:16px;right:16px;width:48px;height:48px;border:0;border-radius:50%;background:rgba(255,255,255,.15);color:#fff;font-size:24px;cursor:pointer">×</button>';
      ov.onclick=function(){ ov.remove(); };
      document.body.appendChild(ov);
    },
    responderConversa: async function(btn){
      var inp=document.getElementById('mwResposta');
      if(!inp||!inp.value.trim()){ if(inp) inp.focus(); return; }
      var texto=inp.value; inp.value=''; inp.focus();
      window.crmMultiWhats.enviarOtimista(texto);
    },
    enviarOtimista: async function(texto, tempId){
      // Bolha aparece na hora; confirma sem recarregar o histórico inteiro.
      var hist=document.getElementById('mwHistorico');
      var id=tempId||('temp-'+Date.now());
      var m={id:id,texto:texto,minha:true,quando:Date.now(),tipo:'chat',pendente:true};
      estado.pendentes[id]={texto:texto,chatId:estado.chatAtivo};
      var antiga=document.getElementById('bolha-'+id);
      if(antiga) antiga.outerHTML=window.crmMultiWhats.bolhaHtml(m);
      else if(hist){ hist.insertAdjacentHTML('beforeend',window.crmMultiWhats.bolhaHtml(m)); hist.scrollTop=hist.scrollHeight; }
      var d=await api({action:'send',nome:estado.sessaoAtiva,chatId:estado.chatAtivo,texto:texto}).catch(function(e){return {ok:false,erro:e.message};});
      m.pendente=false; m.falhou=!d.ok;
      if(d.ok) delete estado.pendentes[id];
      var bolha=document.getElementById('bolha-'+id);
      if(bolha) bolha.outerHTML=window.crmMultiWhats.bolhaHtml(m);
      if(d.ok){
        var c=estado.chats.find(function(x){return x.id===estado.chatAtivo;});
        if(c){ c.ultima=texto; c.minhaUltima=true; c.quando=Date.now(); }
        var msgs=estado.msgsCache[estado.chatAtivo]||[];
        msgs.push({id:id,texto:texto,minha:true,quando:m.quando,tipo:'chat'});
        estado.msgsCache[estado.chatAtivo]=msgs;
        gravarCache('mw-cache2-msgs-'+estado.sessaoAtiva+'-'+estado.chatAtivo, msgs.slice(-100));
        gravarCache('mw-cache2-chats-'+estado.sessaoAtiva, estado.chats.slice(0,150));
        montarLista();
      }
    },
    reenviarTemp: function(id){
      var p=estado.pendentes[id]; if(p) window.crmMultiWhats.enviarOtimista(p.texto,id);
    },
    painelRapidas: function(){
      var p=document.getElementById('mwPainel'); if(!p) return;
      if(p.style.display!=='none'&&p.dataset.tipo==='rapidas'){ p.style.display='none'; return; }
      var rapidas=[
        ['Triagem','Me passa sua cidade e as idades de quem vai entrar no plano?'],
        ['CNPJ','Você tem CNPJ ou MEI? Se tiver, me manda o número que eu verifico.'],
        ['Catálogo','Te mando o catálogo com os planos e valores. Qual cidade você mora?'],
        ['Família','Pra família com CNPJ o valor sai bem melhor. Quantas pessoas e quais idades?'],
        ['MEI','Como MEI você entra no empresarial, com desconto na primeira mensalidade. Me passa cidade e idades?'],
        ['Documentos','Pra fechar preciso de RG ou CNH, comprovante de endereço e o CNPJ. Consegue me mandar foto?'],
        ['Proposta','Preparei sua proposta com total e parcial. Qual dos dois cabe melhor no seu orçamento?'],
        ['Encerramento','Se não quiser seguir, me fala que eu encerro aqui e passo a proposta pra outro cliente.'],
      ];
      try{ (JSON.parse(localStorage.getItem('mw-rapidas')||'[]')).forEach(function(r){ rapidas.push(r); }); }catch(e){}
      estado.rapidas=rapidas; p.dataset.tipo='rapidas'; p.style.display='block';
      p.innerHTML='<div style="color:#8696a0;font-size:13px;margin-bottom:8px">Respostas rápidas — clique pra colocar na caixa, edite e envie</div>'
        +rapidas.map(function(r,i){return '<button type="button" onclick="crmMultiWhats.usarRapida('+i+')" style="display:block;width:100%;text-align:left;background:#202c33;border:0;border-radius:8px;color:#e9edef;padding:10px 12px;margin-bottom:6px;cursor:pointer"><strong style="color:#00a884">'+esc(r[0])+'</strong> · '+esc(r[1])+'</button>';}).join('')
        +'<div style="display:flex;gap:8px;margin-top:8px"><input id="mwRapidaNova" placeholder="Nova resposta rápida sua…" style="flex:1;border:0;border-radius:999px;background:#202c33;color:#e9edef;padding:11px 16px;outline:none"><button type="button" onclick="crmMultiWhats.salvarRapida()" style="border:0;border-radius:999px;background:#00a884;color:#111b21;padding:0 18px;cursor:pointer;font-weight:600">Salvar</button></div>';
    },
    usarRapida: function(i){
      var inp=document.getElementById('mwResposta'); if(!inp||!estado.rapidas[i]) return;
      inp.value=estado.rapidas[i][1]; inp.focus();
      var p=document.getElementById('mwPainel'); if(p) p.style.display='none';
    },
    salvarRapida: function(){
      var inp=document.getElementById('mwRapidaNova'); if(!inp||!inp.value.trim()) return;
      var lista=[]; try{ lista=JSON.parse(localStorage.getItem('mw-rapidas')||'[]'); }catch(e){}
      lista.push(['Minha',inp.value.trim()]); localStorage.setItem('mw-rapidas',JSON.stringify(lista));
      window.crmMultiWhats.painelRapidas(); window.crmMultiWhats.painelRapidas();
    },
    painelEtiquetas: async function(){
      var p=document.getElementById('mwPainel'); if(!p) return;
      if(p.style.display!=='none'&&p.dataset.tipo==='etiquetas'){ p.style.display='none'; return; }
      p.dataset.tipo='etiquetas'; p.style.display='block';
      var atuais=['Cliente Tráfego pago','Atendimento','Em Negociação','Convertido','Perfil Inválido','Aguardando documentos','Retornar depois'];
      var minha=(estado.etiquetas||{})[estado.chatAtivo]||'';
      p.innerHTML='<div style="color:#8696a0;font-size:13px;margin-bottom:8px">Etiqueta desta conversa'+(minha?' — atual: <strong style="color:#00a884">'+esc(minha)+'</strong>':'')+'</div>'
        +atuais.map(function(e){return '<button type="button" onclick="crmMultiWhats.etiquetar(\''+esc(e)+'\')" style="border:0;border-radius:999px;background:'+(e===minha?'#00a884':'#202c33')+';color:'+(e===minha?'#111b21':'#e9edef')+';padding:9px 16px;margin:0 6px 8px 0;cursor:pointer">'+esc(e)+'</button>';}).join('')
        +(minha?'<button type="button" onclick="crmMultiWhats.etiquetar(\'\')" style="border:0;border-radius:999px;background:#3b1d1d;color:#f2b8b5;padding:9px 16px;cursor:pointer">Remover etiqueta</button>':'')
        +'<div id="mwEtiquetasWa" style="color:#8696a0;font-size:13px;margin-top:6px">Buscando etiquetas do WhatsApp…</div>';
      var d=await api({action:'labels',nome:estado.sessaoAtiva}).catch(function(){return {ok:false};});
      var alvo=document.getElementById('mwEtiquetasWa'); if(!alvo) return;
      if(d.ok&&d.labels&&d.labels.length){
        estado.labelsWa=d.labels;
        alvo.innerHTML='Etiquetas do WhatsApp: '+d.labels.map(function(l,i){return '<button type="button" onclick="crmMultiWhats.etiquetarWa('+i+')" style="border:0;border-radius:999px;background:#202c33;color:#e9edef;padding:7px 14px;margin:0 6px 6px 0;cursor:pointer">🏷 '+esc(l.nome)+'</button>';}).join('');
      } else alvo.textContent='Etiquetas do WhatsApp não disponíveis neste gateway — a etiqueta do CRM acima fica salva e aparece na lista.';
    },
    etiquetar: function(nome){
      estado.etiquetas=estado.etiquetas||{};
      if(nome) estado.etiquetas[estado.chatAtivo]=nome; else delete estado.etiquetas[estado.chatAtivo];
      localStorage.setItem('mw-etiquetas',JSON.stringify(estado.etiquetas));
      var p=document.getElementById('mwPainel'); if(p) p.style.display='none';
      caixa(estado.sessaoAtiva).then(function(){
        var c=estado.chats.find(function(x){return x.id===estado.chatAtivo;});
        if(c) window.crmMultiWhats.abrirConversa(c.id,c.nome);
      });
    },
    etiquetarWa: async function(i){
      var l=(estado.labelsWa||[])[i]; if(!l) return;
      var out=document.getElementById('mwRespostaOut');
      var d=await api({action:'labelChat',nome:estado.sessaoAtiva,chatId:estado.chatAtivo,labelId:l.id}).catch(function(e){return {ok:false,erro:e.message};});
      if(out) out.innerHTML='<div class="alert alert-'+(d.ok?'success':'warning')+' py-2">'+(d.ok?'Etiqueta "'+esc(l.nome)+'" aplicada no WhatsApp.':'WhatsApp não aceitou a etiqueta: '+esc(d.erro||''))+'</div>';
      if(d.ok) window.crmMultiWhats.etiquetar(l.nome);
    },
    anexar: function(input){
      var f=input.files&&input.files[0]; input.value='';
      if(f) window.crmMultiWhats.enviarArquivo(f);
    },
    enviarArquivo: async function(f, tipoForcado){
      var out=document.getElementById('mwRespostaOut');
      if(f.size>3*1024*1024){ if(out) out.innerHTML='<div class="alert alert-warning py-2">Arquivo grande demais (máx. ~3 MB aqui).</div>'; return; }
      if(out) out.innerHTML='<div class="alert alert-info py-2">Enviando '+esc(f.name)+'…</div>';
      try{
        var dados=await new Promise(function(resolve,reject){
          var r=new FileReader();
          r.onload=function(){ resolve(String(r.result).split(',')[1]||''); };
          r.onerror=reject; r.readAsDataURL(f);
        });
        var legenda=(document.getElementById('mwResposta')||{}).value||'';
        var hist=document.getElementById('mwHistorico');
        if(hist){
          var ehFoto=(f.type||'').indexOf('image/')===0;
          var ehAudio=(f.type||'').indexOf('audio/')===0;
          var previa=ehFoto?'<img alt="Foto enviada" src="data:'+esc(f.type)+';base64,'+dados+'" style="max-width:280px;width:100%;border-radius:8px;display:block">':ehAudio?'<audio controls src="data:'+esc(f.type)+';base64,'+dados+'" style="max-width:280px;width:100%"></audio>':'📎 '+esc(f.name);
          hist.insertAdjacentHTML('beforeend','<div style="display:flex;justify-content:flex-end;margin:3px 0"><div style="max-width:65%;background:#005c4b;color:#e9edef;border-radius:8px;padding:7px 10px 5px">'+previa+(legenda?'<div style="margin-top:5px">'+esc(legenda)+'</div>':'')+'</div></div>');
          hist.scrollTop=hist.scrollHeight;
        }
        var mimeLimpo=String(f.type||'application/octet-stream').split(';')[0];
        var d=await api({action:'sendMedia',nome:estado.sessaoAtiva,chatId:estado.chatAtivo,dados:dados,mimetype:mimeLimpo,filename:f.name,caption:tipoForcado==='voice'?'':legenda,tipo:tipoForcado||''});
        if(!d.ok) throw new Error(d.erro||'Gateway não enviou.');
        var inp=document.getElementById('mwResposta'); if(inp) inp.value='';
        if(out) out.innerHTML='';
      }catch(e){ estado.ultimoArquivo={f:f,tipo:tipoForcado}; if(out) out.innerHTML='<div class="alert alert-danger py-2">Não enviou: '+esc(e.message)+' <button type="button" class="btn btn-light btn-sm" onclick="crmMultiWhats.reenviarArquivo()">Tentar de novo</button></div>'; }
    },
    reenviarArquivo: function(){ if(estado.ultimoArquivo) window.crmMultiWhats.enviarArquivo(estado.ultimoArquivo.f,estado.ultimoArquivo.tipo); },
    gravarAudio: async function(btn){
      var out=document.getElementById('mwRespostaOut');
      if(estado.gravador&&estado.gravador.state==='recording'){ estado.gravador.stop(); return; }
      try{
        var stream=await navigator.mediaDevices.getUserMedia({audio:true});
        var mime='';
        if(window.MediaRecorder){
          var candidatos=['audio/ogg;codecs=opus','audio/webm;codecs=opus','audio/mp4'];
          for(var i=0;i<candidatos.length;i++) if(MediaRecorder.isTypeSupported(candidatos[i])){ mime=candidatos[i]; break; }
        }
        var rec=new MediaRecorder(stream,mime?{mimeType:mime}:undefined);
        var partes=[];
        rec.ondataavailable=function(e){ if(e.data.size) partes.push(e.data); };
        rec.onstop=function(){
          stream.getTracks().forEach(function(t){t.stop();});
          btn.textContent='🎤'; btn.style.background='#2a3942'; btn.style.color='#aebac1';
          clearInterval(estado.gravTimer);
          var tipo=String(rec.mimeType||mime||'audio/webm').split(';')[0];
          var ext=tipo.indexOf('ogg')>=0?'ogg':tipo.indexOf('mp4')>=0?'m4a':'webm';
          if(!partes.length){ if(out) out.innerHTML='<div class="alert alert-warning py-2">Áudio vazio, grave de novo.</div>'; return; }
          window.crmMultiWhats.enviarArquivo(new File([new Blob(partes,{type:tipo})],'audio.'+ext,{type:tipo}),'voice');
        };
        estado.gravador=rec; rec.start(250);
        btn.textContent='⏹'; btn.style.background='#f44336'; btn.style.color='#fff';
        var seg=0;
        var mostrarTempo=function(){ if(out) out.innerHTML='<div class="alert alert-info py-2">🎤 Gravando áudio '+Math.floor(seg/60)+':'+String(seg%60).padStart(2,'0')+' — clique no ⏹ pra enviar.</div>'; };
        mostrarTempo();
        estado.gravTimer=setInterval(function(){ seg++; mostrarTempo(); if(seg>=180) rec.stop(); },1000);
      }catch(e){
        if(out){
          var negado=e&&(e.name==='NotAllowedError'||e.name==='SecurityError');
          var semMic=e&&e.name==='NotFoundError';
          out.innerHTML='<div class="alert alert-danger py-2">'+(semMic?'Nenhum microfone encontrado neste aparelho.':negado?'🎤 Microfone bloqueado para o CRM.':'Microfone não liberado: '+esc(e.message))+(negado?orientacaoPermissao('Microfone'):'')+'</div>';
        }
      }
    },

    painelPermissoes: async function(){
      var out=document.getElementById('mwPermOut')||document.getElementById('mwRespostaOut');
      if(!out) return;
      var estadoPerm=async function(nome){
        try{ if(navigator.permissions&&navigator.permissions.query){ var r=await navigator.permissions.query({name:nome}); return r.state; } }catch(e){}
        return 'desconhecido';
      };
      var mic=await estadoPerm('microphone');
      var cam=await estadoPerm('camera');
      var notif=('Notification' in window)?Notification.permission:'não suportado';
      var rotulo=function(v){ return v==='granted'?'✅ permitido':v==='denied'?'⛔ bloqueado':v==='prompt'||v==='default'?'⏳ ainda não perguntado':'ℹ️ '+esc(v); };
      var negados=[];
      if(mic==='denied') negados.push('Microfone');
      if(cam==='denied') negados.push('Câmera');
      if(notif==='denied') negados.push('Notificações');
      out.innerHTML='<div class="alert alert-info py-2" style="font-size:14px"><strong>Permissões do CRM neste aparelho</strong>'
        +'<div style="margin-top:6px">🎤 Microfone (áudio): '+rotulo(mic)+'<br>📷 Câmera (foto/vídeo): '+rotulo(cam)+'<br>🔔 Notificações: '+rotulo(notif)+'</div>'
        +(!window.isSecureContext?'<div style="margin-top:6px">⚠ Página sem HTTPS: microfone/câmera não funcionam. Abra pelo endereço oficial do CRM.</div>':'')
        +(negados.length?orientacaoPermissao(negados.join(' e ')):'<div style="margin-top:6px">Toque num botão abaixo pra liberar agora:</div>')
        +'<div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:8px">'
        +'<button type="button" class="btn btn-success btn-sm" style="min-height:44px" onclick="crmMultiWhats.pedirPermissao(\'microfone\')">🎤 Permitir microfone</button>'
        +'<button type="button" class="btn btn-success btn-sm" style="min-height:44px" onclick="crmMultiWhats.pedirPermissao(\'camera\')">📷 Permitir câmera</button>'
        +'<button type="button" class="btn btn-success btn-sm" style="min-height:44px" onclick="crmMultiWhats.pedirPermissao(\'notificacao\')">🔔 Ativar notificações</button>'
        +'</div></div>';
    },
    pedirPermissao: async function(qual){
      var out=document.getElementById('mwPermOut')||document.getElementById('mwRespostaOut');
      try{
        if(qual==='notificacao'){
          if(!('Notification' in window)) throw new Error('Notificações não suportadas neste navegador.');
          var p=await Notification.requestPermission();
          if(p!=='granted'){ if(out) out.innerHTML='<div class="alert alert-warning py-2">🔔 Notificações bloqueadas.'+orientacaoPermissao('Notificações')+'</div>'; return; }
          try{ localStorage.setItem('notifOptIn','granted'); }catch(e){}
          new Notification('CRM Recupera AI',{body:'Notificações ativadas! 🔔',icon:'/icon-192.png'});
        } else {
          if(!navigator.mediaDevices||!navigator.mediaDevices.getUserMedia) throw new Error('Este navegador não libera '+(qual==='camera'?'câmera':'microfone')+' aqui. Abra pelo Chrome atualizado.');
          var stream=await navigator.mediaDevices.getUserMedia(qual==='camera'?{video:true}:{audio:true});
          stream.getTracks().forEach(function(t){t.stop();});
        }
        window.crmMultiWhats.painelPermissoes();
      }catch(e){
        var negado=e&&(e.name==='NotAllowedError'||e.name==='SecurityError');
        var nome=qual==='camera'?'Câmera':qual==='microfone'?'Microfone':'Notificações';
        if(out) out.innerHTML='<div class="alert alert-danger py-2">'+(negado?'⛔ '+nome+' bloqueado para o CRM.':esc(e.message))+(negado?orientacaoPermissao(nome):'')+'</div>';
      }
    },
    marcarLida: async function(btn){
      var out=document.getElementById('mwRespostaOut');
      var d=await api({action:'read',nome:estado.sessaoAtiva,chatId:estado.chatAtivo}).catch(function(e){return {ok:false,erro:e.message};});
      var c=estado.chats.find(function(x){return x.id===estado.chatAtivo;});
      if(c) c.naoLidas=0;
      if(out) out.innerHTML='<div class="alert alert-'+(d.ok?'success':'warning')+' py-2">'+(d.ok?'Conversa marcada como lida.':'Gateway não confirmou a leitura: '+esc(d.erro||''))+'</div>';
    },
    arquivar: async function(btn){
      var out=document.getElementById('mwRespostaOut');
      var d=await api({action:'archive',nome:estado.sessaoAtiva,chatId:estado.chatAtivo}).catch(function(e){return {ok:false,erro:e.message};});
      if(d.ok){ caixa(estado.sessaoAtiva); }
      else if(out) out.innerHTML='<div class="alert alert-warning py-2">Não arquivou: '+esc(d.erro||'gateway não aceitou')+'</div>';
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

  // Atalhos estilo WhatsApp Web: Enter envia (na caixa de resposta),
  // Esc sai da conversa/fecha painel/limpa busca, Ctrl+K foca a busca,
  // ↑↓ navega nas conversas, Ctrl+U filtra não lidas, Alt+N nova conversa.
  if(!window.__mwAtalhos){
    window.__mwAtalhos=true;
    document.addEventListener('keydown',function(e){
      if(!document.getElementById('mwLista')) return; // caixa única fechada
      var alvo=e.target, id=alvo&&alvo.id;
      var digitando=alvo&&(/INPUT|TEXTAREA|SELECT/.test(alvo.tagName)||alvo.isContentEditable);
      if((e.ctrlKey||e.metaKey)&&String(e.key).toLowerCase()==='k'){
        e.preventDefault(); var b=document.getElementById('mwBusca'); if(b){ b.focus(); b.select(); } return;
      }
      if((e.ctrlKey||e.metaKey)&&String(e.key).toLowerCase()==='u'){
        e.preventDefault(); window.crmMultiWhats.filtrarTipo('naolidas'); return;
      }
      if(e.altKey&&/^[1-9]$/.test(e.key)){
        var c=contas()[+e.key-1];
        if(c){ e.preventDefault(); window.crmMultiWhats.trocar(c.id,c.numero,c.status); }
        return;
      }
      if(e.altKey&&String(e.key).toLowerCase()==='n'){
        e.preventDefault(); var f=document.getElementById('mwNova');
        if(f){ f.style.display='block'; var t=document.getElementById('mwTel'); if(t) t.focus(); } return;
      }
      if(e.key==='Escape'){
        var foto=document.getElementById('mwFotoAmpliada');
        if(foto){ foto.remove(); return; }
        if(estado.modoContato){ window.crmMultiWhats.voltarConversa(); return; }
        var painel=document.getElementById('mwPainel');
        if(painel&&painel.style.display!=='none'){ painel.style.display='none'; return; }
        var busca=document.getElementById('mwBusca');
        if(id==='mwBusca'&&busca.value){ busca.value=''; window.crmMultiWhats.filtrar(''); return; }
        if(estado.chatAtivo){ window.crmMultiWhats.fecharConversa(); return; }
        if(alvo&&alvo.blur) alvo.blur();
        return;
      }
      if(e.key==='ArrowDown'||e.key==='ArrowUp'){
        if(digitando&&id!=='mwBusca') return; // setas editam texto na resposta
        e.preventDefault();
        window.crmMultiWhats.navegar(e.key==='ArrowDown'?1:-1);
        return;
      }
      if(e.key==='Enter'&&id==='mwBusca'){
        var primeira=document.querySelector('.mw-chat:not([style*="display: none"])')||document.querySelector('.mw-chat');
        if(primeira){ e.preventDefault(); window.crmMultiWhats.abrirConversaIdx(+primeira.dataset.idx); }
      }
    });
  }
})();
