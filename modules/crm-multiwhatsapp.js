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
  // Fallback quando o microfone nao abre (Brave/politica do site/sistema):
  // enviar um audio ja gravado no aparelho, sem travar o atendimento.
  function fallbackAudioHtml(){
    return '<div style="margin-top:8px"><label class="btn btn-light btn-sm" style="min-height:44px;display:inline-flex;align-items:center;cursor:pointer">🎵 Enviar áudio do aparelho<input type="file" accept="audio/*" style="display:none" onchange="crmMultiWhats.anexarAudio(this)"></label></div>';
  }
  // Diagnostico: permissao concedida no navegador mas getUserMedia negado
  // = bloqueio fora do toggle (politica do site ou do sistema), nao adianta
  // mandar o usuario liberar de novo no cadeado.
  async function diagnosticoMic(e){
    var negado=e&&(e.name==='NotAllowedError'||e.name==='SecurityError');
    if(!negado) return '';
    try{
      if(navigator.permissions&&navigator.permissions.query){
        var r=await navigator.permissions.query({name:'microphone'});
        if(r.state==='granted') return ' O navegador já mostra o microfone permitido pra este site — o bloqueio veio da política da página ou do sistema. Recarregue o CRM (Ctrl+Shift+R) e tente de novo; se persistir, confira o microfone nas configurações de privacidade do Windows/sistema.';
      }
    }catch(err){}
    return '';
  }

  // Player de áudio próprio (bolha e prévia): o player nativo
  // com webm do MediaRecorder (sem duração nos metadados) fica 0:00 e
  // colapsa numa pílula vazia no Brave/Chrome. Aqui: botão play, barra,
  // tempo, e seek forçado pra descobrir a duração real.
  function fmtTempo(seg){
    seg=Math.max(0,Math.round(Number(seg)||0));
    return Math.floor(seg/60)+':'+String(seg%60).padStart(2,'0');
  }
  function playerAudioHtml(src, duracaoConhecida){
    var dur=Number(duracaoConhecida)||0;
    return '<span class="mw-player" style="display:flex;align-items:center;gap:8px;width:260px;max-width:100%;min-width:220px">'
      +'<button type="button" title="Ouvir" onclick="crmMultiWhats.alternarAudio(this)" style="width:40px;height:40px;flex:0 0 auto;border:0;border-radius:50%;background:rgba(255,255,255,.15);color:#e9edef;font-size:16px;cursor:pointer">▶</button>'
      +'<input type="range" min="0" max="1000" value="0" oninput="crmMultiWhats.buscarAudio(this)" style="flex:1;min-width:80px;accent-color:#00a884;cursor:pointer">'
      +'<span class="mw-player-tempo" style="font-size:12px;color:#aebac1;min-width:64px;text-align:right">0:00 / '+(dur?fmtTempo(dur):'--:--')+'</span>'
      +'<audio preload="metadata" src="'+src+'" data-dur="'+dur+'" onloadedmetadata="crmMultiWhats.audioMeta(this)" ontimeupdate="crmMultiWhats.audioTempo(this)" onended="crmMultiWhats.audioFim(this)" style="display:none"></audio></span>';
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
  // Ticks igual WhatsApp: relógio enviando, ✓ enviada, ✓✓ entregue,
  // ✓✓ azul lida (ack do gateway: 1 servidor, 2 aparelho, 3 lida, 4 ouvida).
  function ticksHtml(ack, pendente){
    if(pendente) return '<span title="Enviando" style="color:#ffffff99">🕐</span>';
    if(ack==null) return '<span title="Enviada" style="color:#ffffff99">✓✓</span>';
    if(ack<0) return '<span title="Falhou" style="color:#f2b8b5">⚠</span>';
    if(ack===0) return '<span title="Enviando" style="color:#ffffff99">🕐</span>';
    if(ack===1) return '<span title="Enviada" style="color:#ffffff99">✓</span>';
    if(ack===2) return '<span title="Entregue" style="color:#ffffff99">✓✓</span>';
    return '<span title="Lida" style="color:#53bdeb">✓✓</span>';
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
      +'<span style="display:flex;justify-content:space-between;gap:8px;align-items:center;margin-top:2px"><span style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:#8696a0;font-size:14px">'+(et?'<span style="background:#005c4b;color:#d9fdd3;border-radius:999px;padding:1px 8px;font-size:11px;margin-right:6px">'+esc(et)+'</span>':'')+(c.minhaUltima?ticksHtml(c.ackUltima)+' ':'')+esc(previaLimpa(c.ultima||''))+'</span>'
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
    painelContato: async function(){
      estado.modoContato=true;
      var el=document.getElementById('mwConversa'); if(!el||!estado.chatAtivo) return;
      var chat=estado.chats.find(function(c){return c.id===estado.chatAtivo;})||{nome:estado.chatAtivo,id:estado.chatAtivo};
      var grupo=/@g\.us$/.test(chat.id);
      var msgs=estado.msgsCache[estado.chatAtivo]||[];
      var midias=msgs.filter(function(m){return m.miniatura||miniaturaDe(m.texto)||['image','video'].indexOf(m.tipo)>=0;});
      var links=msgs.filter(function(m){return /https?:\/\//.test(m.texto||'');});
      var docs=msgs.filter(function(m){return m.tipo==='document';});
      var etiqueta=(estado.etiquetas||{})[estado.chatAtivo]||'';
      var numero=String(chat.id||'').replace(/@.*$/,'');
      var fotoGrande=chat.foto?'<img alt="" src="'+esc(chat.foto)+'" style="width:160px;height:160px;border-radius:50%;object-fit:cover">':avatarHtml(chat,160);
      var favs=[]; try{ favs=JSON.parse(localStorage.getItem('mw-favoritas-'+estado.chatAtivo)||'[]'); }catch(e){}
      var silenciado=false, favorita=false;
      try{ silenciado=!!JSON.parse(localStorage.getItem('mw-silenciadas')||'{}')[estado.chatAtivo]; favorita=!!JSON.parse(localStorage.getItem('mw-conversas-favoritas')||'{}')[estado.chatAtivo]; }catch(e){}
      var linha=function(icone,txt,sub,onclick,cor){
        return '<button type="button" onclick="'+onclick+'" style="display:flex;align-items:center;gap:16px;width:100%;text-align:left;border:0;background:transparent;color:'+(cor||'#e9edef')+';padding:14px 4px;cursor:pointer;min-height:56px">'
          +'<span style="font-size:21px;width:28px;text-align:center;flex:0 0 auto">'+icone+'</span>'
          +'<span style="flex:1;min-width:0">'+txt+(sub?'<span style="display:block;color:#8696a0;font-size:13px;margin-top:2px">'+sub+'</span>':'')+'</span></button>';
      };
      var acaoTopo=function(icone,txt,onclick){
        return '<button type="button" onclick="'+onclick+'" style="flex:1;border:0;border-radius:14px;background:#202c33;color:#00a884;padding:14px 4px;cursor:pointer;min-height:72px"><span style="display:block;font-size:22px">'+icone+'</span><span style="font-size:13px;color:#e9edef">'+txt+'</span></button>';
      };
      var secao=function(inner){ return '<div style="background:#202c33;border-radius:14px;padding:8px 16px;margin-top:12px">'+inner+'</div>'; };
      el.innerHTML='<div style="display:flex;align-items:center;gap:12px;background:#202c33;padding:10px 16px">'
        +'<button type="button" title="Voltar (Esc)" onclick="crmMultiWhats.voltarConversa()" style="border:0;background:transparent;color:#aebac1;font-size:22px;cursor:pointer;min-width:44px;min-height:44px">←</button>'
        +'<div style="font-weight:500">'+(grupo?'Dados do grupo':'Dados do contato')+'</div></div>'
        +'<div style="flex:1;overflow:auto;background:#111b21;padding:24px 20px">'
        +'<div style="text-align:center">'+fotoGrande
        +'<div style="font-size:24px;margin-top:14px">'+esc(chat.nome||numero)+'</div>'
        +'<div id="mwInfoSub" style="color:#8696a0;margin-top:4px">'+(grupo?'Grupo':' +'+esc(numero))+'</div></div>'
        +(grupo?'':'<div style="display:flex;gap:10px;margin-top:20px">'
          +acaoTopo('📞','Ligar','crmMultiWhats.ligar(false)')
          +acaoTopo('🎥','Vídeo','crmMultiWhats.ligar(true)')
          +acaoTopo('🔍','Pesquisar','crmMultiWhats.pesquisarConversa()')+'</div>')
        +'<div id="mwInfoExtra"></div>'
        +secao(linha('🖼','Mídia, links e docs',midias.length+' mídia · '+links.length+' links · '+docs.length+' docs','crmMultiWhats.verMidiasContato()')
          +(midias.filter(function(m){return m.miniatura||miniaturaDe(m.texto);}).length?'<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(84px,1fr));gap:6px;padding:4px 0 12px">'
            +midias.filter(function(m){return m.miniatura||miniaturaDe(m.texto);}).slice(-12).map(function(m){var src=m.miniatura||miniaturaDe(m.texto);return '<img alt="Foto da conversa" src="'+src+'" onclick="crmMultiWhats.ampliarFoto(this.src)" style="width:100%;height:84px;object-fit:cover;border-radius:8px;cursor:zoom-in">';}).join('')+'</div>':''))
        +secao(linha('⭐','Mensagens favoritas',favs.length?favs.length+' favoritada(s) nesta conversa':'Nenhuma ainda','crmMultiWhats.verFavoritas()'))
        +secao(linha('🔕','Silenciar notificações',silenciado?'Silenciada neste CRM':'Toque para silenciar','crmMultiWhats.alternarSilenciar(this)')
          +linha('⏱','Mensagens temporárias','<span id="mwTemporarias">Desativadas</span>','crmMultiWhats.infoTemporarias()')
          +linha('❤️','Favoritar conversa',favorita?'Favoritada':'Toque para favoritar','crmMultiWhats.alternarFavorita(this)')
          +linha('🏷','Listas / etiqueta',etiqueta?esc(etiqueta):'Sem etiqueta','crmMultiWhats.voltarConversa().then(function(){crmMultiWhats.painelEtiquetas();})'))
        +secao('<div style="color:#8696a0;font-size:13px;padding-top:10px">CRM</div>'
          +'<div style="margin:6px 0 4px">Etapa sugerida: <strong>'+esc((chat.insight&&chat.insight.etapa)||'Atendimento')+'</strong></div>'
          +linha('🗂','Abrir card no CRM','','crmMultiWhats.abrirCardCRM()'))
        +secao(linha('🧹','Limpar conversa','','crmMultiWhats.limparConversa()','#f2b8b5')
          +(grupo?'':linha('🚫','Bloquear '+esc(chat.nome||numero),'','crmMultiWhats.bloquearContato()','#f2b8b5'))
          +linha('🗑',grupo?'Sair e apagar grupo':'Apagar conversa','','crmMultiWhats.apagarConversa()','#f2b8b5'))
        +'<div id="mwInfoOut"></div></div>';
      // Dados reais do gateway: descrição/sobre, participantes do grupo etc.
      var d=await api({action:'chatInfo',nome:estado.sessaoAtiva,chatId:estado.chatAtivo}).catch(function(){return null;});
      if(!estado.modoContato||!d||!d.ok) return;
      var extra=document.getElementById('mwInfoExtra'); if(!extra) return;
      var html='';
      if(d.descricao||d.sobre) html+=secao('<div style="color:#8696a0;font-size:13px;padding-top:10px">'+(grupo?'Descrição do grupo':'Sobre')+'</div><div style="padding:6px 0 12px;white-space:pre-wrap">'+esc(d.descricao||d.sobre)+'</div>');
      if(grupo){
        var sub=document.getElementById('mwInfoSub');
        if(sub) sub.textContent='Grupo · '+(d.totalParticipantes||d.participantes.length||'?')+' participantes'+(d.criadoEm?' · criado em '+new Date(d.criadoEm).toLocaleDateString('pt-BR'):'');
        html+=secao('<div style="color:#8696a0;font-size:13px;padding-top:10px">'+(d.participantes.length||d.totalParticipantes||0)+' participantes</div>'
          +(d.participantes.length?d.participantes.map(function(p){
              return '<div style="display:flex;align-items:center;gap:13px;padding:10px 0;border-bottom:1px solid #1f2c33">'
                +avatarHtml({nome:p.nome,foto:p.foto},44)
                +'<span style="flex:1;min-width:0"><span style="display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">'+esc(p.nome)+'</span><span style="display:block;color:#8696a0;font-size:13px">+'+esc(p.numero)+'</span></span>'
                +(p.admin?'<span style="color:#00a884;border:1px solid #00a884;border-radius:999px;padding:2px 10px;font-size:12px">Admin</span>':'')+'</div>';
            }).join(''):'<div style="color:#8696a0;padding:10px 0 14px">Gateway não devolveu a lista de participantes agora.</div>'));
      }
      extra.innerHTML=html;
      var temp=document.getElementById('mwTemporarias');
      if(temp&&d.temporarias) temp.textContent='Ativadas ('+Math.round(d.temporarias/86400)+' dias)';
    },
    pesquisarConversa: async function(){
      await window.crmMultiWhats.voltarConversa();
      var termo=prompt('Pesquisar nesta conversa:'); if(!termo) return;
      var hist=document.getElementById('mwHistorico'); if(!hist) return;
      var achou=null;
      hist.querySelectorAll('.mw-bolha').forEach(function(b){
        var ok=b.textContent.toLowerCase().indexOf(termo.toLowerCase())>=0;
        b.style.outline=ok?'2px solid #00a884':'';
        if(ok&&!achou) achou=b;
      });
      if(achou) achou.scrollIntoView({behavior:'smooth',block:'center'});
      else if(window.showToast) window.showToast('Nada encontrado para "'+termo+'".','warning');
    },
    verMidiasContato: function(){
      var msgs=estado.msgsCache[estado.chatAtivo]||[];
      var links=msgs.filter(function(m){return /https?:\/\//.test(m.texto||'');});
      var docs=msgs.filter(function(m){return m.tipo==='document';});
      var out=document.getElementById('mwInfoOut'); if(!out) return;
      out.innerHTML='<div style="background:#202c33;border-radius:14px;padding:16px;margin-top:12px">'
        +'<div style="font-weight:600;margin-bottom:8px">Links ('+links.length+')</div>'
        +(links.length?links.map(function(m){var u=(m.texto.match(/https?:\/\/\S+/)||[])[0];return '<div style="margin:6px 0;word-break:break-all"><a href="'+esc(u)+'" target="_blank" rel="noopener" style="color:#53bdeb">'+esc(u)+'</a></div>';}).join(''):'<div style="color:#8696a0">Nenhum link nas mensagens carregadas.</div>')
        +'<div style="font-weight:600;margin:14px 0 8px">Documentos ('+docs.length+')</div>'
        +(docs.length?docs.map(function(m){return '<div style="margin:6px 0">📄 '+esc(m.midiaNome||m.texto||'Documento')+'</div>';}).join(''):'<div style="color:#8696a0">Nenhum documento nas mensagens carregadas.</div>')
        +'</div>';
      out.scrollIntoView({behavior:'smooth'});
    },
    favoritarMensagem: function(el){
      var txt=el.textContent.replace(/\s+/g,' ').trim().slice(0,500);
      var favs=[]; try{ favs=JSON.parse(localStorage.getItem('mw-favoritas-'+estado.chatAtivo)||'[]'); }catch(e){}
      if(favs.indexOf(txt)<0) favs.push(txt);
      try{ localStorage.setItem('mw-favoritas-'+estado.chatAtivo,JSON.stringify(favs)); }catch(e){}
      if(window.showToast) window.showToast('⭐ Mensagem favoritada.','success');
    },
    verFavoritas: function(){
      var favs=[]; try{ favs=JSON.parse(localStorage.getItem('mw-favoritas-'+estado.chatAtivo)||'[]'); }catch(e){}
      var out=document.getElementById('mwInfoOut'); if(!out) return;
      out.innerHTML='<div style="background:#202c33;border-radius:14px;padding:16px;margin-top:12px"><div style="font-weight:600;margin-bottom:8px">⭐ Mensagens favoritas</div>'
        +(favs.length?favs.map(function(f){return '<div style="margin:8px 0;white-space:pre-wrap">'+esc(f)+'</div>';}).join(''):'<div style="color:#8696a0">Nenhuma ainda. Na conversa, clique com botão direito numa mensagem para favoritar.</div>')+'</div>';
      out.scrollIntoView({behavior:'smooth'});
    },
    alternarSilenciar: async function(){
      var mapa={}; try{ mapa=JSON.parse(localStorage.getItem('mw-silenciadas')||'{}'); }catch(e){}
      var ligar=!mapa[estado.chatAtivo];
      if(ligar) mapa[estado.chatAtivo]=1; else delete mapa[estado.chatAtivo];
      try{ localStorage.setItem('mw-silenciadas',JSON.stringify(mapa)); }catch(e){}
      var d=await api({action:'chatAction',nome:estado.sessaoAtiva,chatId:estado.chatAtivo,op:ligar?'mute':'unmute'}).catch(function(){return null;});
      if(window.showToast) window.showToast(ligar?'Conversa silenciada.':'Silêncio removido.',(d&&d.ok)?'success':'info');
      window.crmMultiWhats.painelContato();
    },
    alternarFavorita: function(){
      var mapa={}; try{ mapa=JSON.parse(localStorage.getItem('mw-conversas-favoritas')||'{}'); }catch(e){}
      if(mapa[estado.chatAtivo]) delete mapa[estado.chatAtivo]; else mapa[estado.chatAtivo]=1;
      try{ localStorage.setItem('mw-conversas-favoritas',JSON.stringify(mapa)); }catch(e){}
      window.crmMultiWhats.painelContato();
    },
    infoTemporarias: function(){
      if(window.showToast) window.showToast('Mensagens temporárias só mudam no WhatsApp do celular (dados do contato > Mensagens temporárias).','info');
    },
    limparConversa: async function(){
      if(!confirm('Limpar as mensagens desta conversa?')) return;
      var d=await api({action:'chatAction',nome:estado.sessaoAtiva,chatId:estado.chatAtivo,op:'clear'}).catch(function(){return null;});
      estado.msgsCache[estado.chatAtivo]=[];
      try{ localStorage.removeItem('mw-cache2-msgs-'+estado.sessaoAtiva+'-'+estado.chatAtivo); }catch(e){}
      if(window.showToast) window.showToast(d&&d.ok?'Conversa limpa.':'Limpo aqui no CRM (gateway não confirmou).','info');
      window.crmMultiWhats.voltarConversa();
    },
    bloquearContato: async function(){
      if(!confirm('Bloquear este contato no WhatsApp?')) return;
      var d=await api({action:'chatAction',nome:estado.sessaoAtiva,chatId:estado.chatAtivo,op:'block'}).catch(function(){return null;});
      if(window.showToast) window.showToast(d&&d.ok?'Contato bloqueado.':'Gateway não bloqueou: '+((d&&d.erro)||'sem resposta')+'. Bloqueie pelo WhatsApp do celular.',d&&d.ok?'success':'warning');
    },
    apagarConversa: async function(){
      if(!confirm('Apagar esta conversa?')) return;
      var d=await api({action:'chatAction',nome:estado.sessaoAtiva,chatId:estado.chatAtivo,op:'delete'}).catch(function(){return null;});
      if(!(d&&d.ok)) await api({action:'archive',nome:estado.sessaoAtiva,chatId:estado.chatAtivo}).catch(function(){});
      estado.chats=estado.chats.filter(function(c){return c.id!==estado.chatAtivo;});
      montarLista();
      if(window.showToast) window.showToast(d&&d.ok?'Conversa apagada.':'Conversa arquivada (gateway não apagou).','info');
      window.crmMultiWhats.fecharConversa();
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
      // Áudio antigo enviado como documento (audio.webm): player inline,
      // não documento. Detecta por nome/mime mesmo com tipo=document.
      var ehAudioArq=/\.(webm|ogg|opus|mp3|m4a|aac|wav|amr)$/i.test(String(m.midiaNome||''))||String(m.midiaMime||'').indexOf('audio/')===0;
      if(ehAudioArq&&(m.tipo==='document'||m.tipo==='midia'||!m.tipo)) m.tipo='audio';
      if(ehMidia&&m.id){
        var rotulo=icones[m.tipo]||(mini?'📷 Foto':'📎 Mídia');
        var dentro=mini?'<img alt="Foto" src="'+mini+'" style="max-width:280px;width:100%;border-radius:8px;display:block"><span style="display:block;font-size:12px;color:#aebac1;margin-top:4px">'+rotulo+' · toque para ampliar</span>'
          :rotulo+(m.midiaNome&&m.tipo!=='audio'?' · '+esc(m.midiaNome):'')+'<span style="display:block;font-size:12px;color:#aebac1;margin-top:3px">'+(m.tipo==='audio'?'Carregando player…':'Toque para abrir')+'</span>';
        corpo='<button type="button" class="mw-midia'+((m.tipo==='image'||m.tipo==='audio'||m.tipo==='ptt'||mini)?' mw-midia-auto':'')+'" data-msg="'+esc(m.id)+'" data-tipo="'+esc(m.tipo||(mini?'image':''))+'" onclick="crmMultiWhats.abrirMidia(this)" style="display:block;width:100%;border:0;background:rgba(255,255,255,.08);color:#e9edef;border-radius:8px;padding:'+(mini?'4px':'14px 12px')+';cursor:pointer;font-size:15px;text-align:left">'+dentro+'</button>';
      } else if(mini){
        corpo='<img alt="Foto" src="'+mini+'" onclick="crmMultiWhats.ampliarFoto(this.src)" style="max-width:280px;width:100%;border-radius:8px;cursor:zoom-in;display:block">';
      }
      if(textoLimpo) corpo+=(corpo?'<div style="margin-top:5px">':'')+esc(textoLimpo)+(corpo?'</div>':'');
      if(!corpo) corpo=esc(icones[m.tipo]||'📎 Mídia');
      var status=m.falhou?' <button type="button" onclick="crmMultiWhats.reenviarTemp(\''+esc(m.id)+'\')" style="border:0;background:transparent;color:#f2b8b5;cursor:pointer;padding:0">falhou — tocar pra reenviar</button>'
        :(m.minha?' '+ticksHtml(m.ack,m.pendente):'');
      return '<div class="mw-bolha" title="Botão direito: favoritar" oncontextmenu="event.preventDefault();crmMultiWhats.favoritarMensagem(this)" id="bolha-'+esc(m.id||'')+'" style="display:flex;justify-content:'+(m.minha?'flex-end':'flex-start')+';margin:3px 0"><div style="max-width:65%;background:'+(m.minha?'#005c4b':'#202c33')+';color:#e9edef;border-radius:8px;padding:7px 10px 5px;white-space:pre-wrap;word-break:break-word;box-shadow:0 1px 1px rgba(0,0,0,.3)">'+corpo+'<span style="float:right;margin:8px 0 0 12px;font-size:11px;color:#ffffff99">'+hora+status+'</span></div></div>';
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
        +'<button type="button" title="Ferramentas: agendar, proposta, Pix, catálogo e mais" onclick="crmMultiWhats.ferramentas()" style="width:44px;height:44px;flex:0 0 auto;border:0;border-radius:50%;background:transparent;color:#aebac1;font-size:20px;cursor:pointer">🧰</button>'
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
      if(cache&&cache.dados&&cache.dados.length){ window.crmMultiWhats.montarConversa(chatId,nome,cache.dados); window.crmMultiWhats.marcarLidaAuto(chatId); }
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
      window.crmMultiWhats.marcarLidaAuto(chatId);
      if(estado.modoContato) return; // não fecha o painel de contato aberto
      window.crmMultiWhats.montarConversa(chatId,nome,msgs);
    },

    audioMeta: function(a){
      // WebM gravado no navegador não traz duração: seek pro fim força o
      // navegador a calcular; volta pro início em seguida.
      if(!isFinite(a.duration)||a.duration===0){
        var conhecido=Number(a.dataset.dur)||0;
        if(conhecido){ window.crmMultiWhats.audioTempo(a); return; }
        a.dataset.buscandoDur='1';
        try{ a.currentTime=1e10; }catch(e){}
        a.ondurationchange=function(){
          if(isFinite(a.duration)&&a.duration>0){
            a.dataset.dur=String(a.duration); a.ondurationchange=null;
            try{ a.currentTime=0; }catch(e){}
            window.crmMultiWhats.audioTempo(a);
          }
        };
      } else { a.dataset.dur=String(a.duration); window.crmMultiWhats.audioTempo(a); }
    },
    audioTempo: function(a){
      var caixa=a.parentNode; if(!caixa) return;
      var dur=Number(a.dataset.dur)||(isFinite(a.duration)?a.duration:0);
      var barra=caixa.querySelector('input[type=range]');
      var rotulo=caixa.querySelector('.mw-player-tempo');
      if(barra&&dur>0&&document.activeElement!==barra) barra.value=String(Math.round((a.currentTime/dur)*1000));
      if(rotulo) rotulo.textContent=fmtTempo(a.currentTime)+' / '+(dur?fmtTempo(dur):'--:--');
    },
    audioFim: function(a){
      var caixa=a.parentNode; if(!caixa) return;
      var b=caixa.querySelector('button'); if(b) b.textContent='▶';
      try{ a.currentTime=0; }catch(e){}
      window.crmMultiWhats.audioTempo(a);
    },
    alternarAudio: function(btn){
      var caixa=btn.parentNode; var a=caixa&&caixa.querySelector('audio'); if(!a) return;
      document.querySelectorAll('.mw-player audio').forEach(function(outro){
        if(outro!==a&&!outro.paused){ outro.pause(); var ob=outro.parentNode.querySelector('button'); if(ob) ob.textContent='▶'; }
      });
      if(a.paused){ a.play().catch(function(){}); btn.textContent='⏸'; }
      else { a.pause(); btn.textContent='▶'; }
    },
    buscarAudio: function(barra){
      var caixa=barra.parentNode; var a=caixa&&caixa.querySelector('audio'); if(!a) return;
      var dur=Number(a.dataset.dur)||(isFinite(a.duration)?a.duration:0);
      if(dur>0){ try{ a.currentTime=(Number(barra.value)/1000)*dur; }catch(e){} window.crmMultiWhats.audioTempo(a); }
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
        } else if(mime.indexOf('audio/')===0||tipo==='audio'||tipo==='ptt'||/\.(webm|ogg|opus|mp3|m4a|aac|wav|amr)$/i.test(String(d.filename||''))){
          // Player inline; autoplay só no clique manual, nunca no auto-load.
          btn.outerHTML=playerAudioHtml(d.dataUrl, d.duracao||0);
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
      // Gravando: o botão verde para e mostra a prévia (não envia texto vazio).
      // Com prévia pronta: o botão verde envia o áudio.
      if(estado.gravador&&estado.gravador.state==='recording'){ window.crmMultiWhats.pararAudio(); return; }
      if(estado.audioGravado){ window.crmMultiWhats.enviarAudioGravado(); return; }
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
        window.crmMultiWhats.marcarLidaAuto(estado.chatAtivo);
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
    anexarAudio: function(input){
      var f=input.files&&input.files[0]; input.value='';
      if(f) window.crmMultiWhats.enviarArquivo(f,'voice');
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
          var previa=ehFoto?'<img alt="Foto enviada" src="data:'+esc(f.type)+';base64,'+dados+'" style="max-width:280px;width:100%;border-radius:8px;display:block">':ehAudio?playerAudioHtml('data:'+esc(f.type)+';base64,'+dados,0):'📎 '+esc(f.name);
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
    pararAudio: function(){
      if(estado.gravador&&estado.gravador.state==='recording') estado.gravador.stop();
    },
    cancelarAudio: function(){
      estado.gravCancelado=true;
      window.crmMultiWhats.pararAudio();
      window.crmMultiWhats.descartarAudio();
    },
    descartarAudio: function(){
      if(estado.audioGravado&&estado.audioGravado.url) URL.revokeObjectURL(estado.audioGravado.url);
      estado.audioGravado=null;
      var out=document.getElementById('mwRespostaOut'); if(out) out.innerHTML='';
    },
    enviarAudioGravado: function(){
      var a=estado.audioGravado; if(!a) return;
      estado.audioGravado=null;
      window.crmMultiWhats.enviarArquivo(a.arquivo,'voice');
    },
    gravarAudio: async function(btn, deviceId){
      var out=document.getElementById('mwRespostaOut');
      // Tocando no microfone de novo enquanto grava: para e mostra a prévia.
      if(estado.gravador&&estado.gravador.state==='recording'){ window.crmMultiWhats.pararAudio(); return; }
      window.crmMultiWhats.descartarAudio();
      try{
        if(!navigator.mediaDevices||!navigator.mediaDevices.getUserMedia) throw new Error('Este navegador não libera microfone aqui. Abra pelo Chrome/Brave atualizado.');
        // Constraints explícitas de voz: sem isso o Brave pode entregar
        // faixa muda/processada demais. Se o aparelho recusar, cai pro simples.
        var audioCons={echoCancellation:true,noiseSuppression:true,autoGainControl:true,channelCount:1,sampleRate:{ideal:48000}};
        var salvo=deviceId||'';
        try{ if(!salvo) salvo=localStorage.getItem('mwMicDevice')||''; }catch(e){}
        if(salvo) audioCons.deviceId={exact:salvo};
        var stream;
        try{ stream=await navigator.mediaDevices.getUserMedia({audio:audioCons}); }
        catch(e1){
          if(salvo){ try{ localStorage.removeItem('mwMicDevice'); }catch(e){} }
          stream=await navigator.mediaDevices.getUserMedia({audio:true});
        }
        var trilha=stream.getAudioTracks()[0];
        if(!trilha||trilha.readyState!=='live') throw new Error('Microfone não entregou áudio. Confira o aparelho selecionado no Windows/Brave.');
        var rotuloMic=trilha.label||'microfone padrão';
        var mime='';
        if(window.MediaRecorder){
          var candidatos=['audio/ogg;codecs=opus','audio/webm;codecs=opus','audio/mp4'];
          for(var i=0;i<candidatos.length;i++) if(MediaRecorder.isTypeSupported(candidatos[i])){ mime=candidatos[i]; break; }
        }
        var opcoes=mime?{mimeType:mime,audioBitsPerSecond:32000}:{audioBitsPerSecond:32000};
        var rec;
        try{ rec=new MediaRecorder(stream,opcoes); }catch(e2){ rec=new MediaRecorder(stream); }
        var partes=[];
        estado.gravCancelado=false;
        rec.ondataavailable=function(e){ if(e.data&&e.data.size) partes.push(e.data); };
        // Medidor de nível: prova na tela se a voz está entrando. Sem isso
        // gravava "0:00 sem voz" e só descobria depois de enviar.
        var pico=0, nivelAtual=0, ctxAudio=null, rafNivel=0;
        try{
          var AC=window.AudioContext||window.webkitAudioContext;
          if(AC){
            ctxAudio=new AC();
            if(ctxAudio.state==='suspended') ctxAudio.resume().catch(function(){});
            var fonte=ctxAudio.createMediaStreamSource(stream);
            var analisador=ctxAudio.createAnalyser(); analisador.fftSize=1024;
            fonte.connect(analisador);
            var dadosNivel=new Float32Array(analisador.fftSize);
            var medir=function(){
              analisador.getFloatTimeDomainData(dadosNivel);
              var soma=0;
              for(var j=0;j<dadosNivel.length;j++) soma+=dadosNivel[j]*dadosNivel[j];
              nivelAtual=Math.sqrt(soma/dadosNivel.length);
              if(nivelAtual>pico) pico=nivelAtual;
              var barra=document.getElementById('mwNivelMic');
              if(barra) barra.style.width=Math.min(100,Math.round(nivelAtual*400))+'%';
              var aviso=document.getElementById('mwNivelAviso');
              if(aviso&&pico>0.015) aviso.textContent='✅ Voz captando';
              rafNivel=requestAnimationFrame(medir);
            };
            medir();
          }
        }catch(e3){}
        var inicio=Date.now();
        rec.onstop=function(){
          cancelAnimationFrame(rafNivel);
          if(ctxAudio) ctxAudio.close().catch(function(){});
          stream.getTracks().forEach(function(t){t.stop();});
          var b=document.getElementById('mwMic');
          if(b){ b.textContent='🎤'; b.style.background='#2a3942'; b.style.color='#aebac1'; }
          clearInterval(estado.gravTimer);
          estado.gravador=null;
          if(estado.gravCancelado){ estado.gravCancelado=false; if(out) out.innerHTML=''; return; }
          var duracao=Math.max(1,Math.round((Date.now()-inicio)/1000));
          var tipo=String(rec.mimeType||mime||'audio/webm').split(';')[0];
          var ext=tipo.indexOf('ogg')>=0?'ogg':tipo.indexOf('mp4')>=0?'m4a':'webm';
          var blob=new Blob(partes,{type:tipo});
          if(!partes.length||blob.size<800){ if(out) out.innerHTML='<div class="alert alert-warning py-2">Áudio vazio ou curto demais, grave de novo.'+fallbackAudioHtml()+'</div>'; return; }
          var arquivo=new File([blob],'audio.'+ext,{type:tipo});
          estado.audioGravado={arquivo:arquivo,url:URL.createObjectURL(blob),duracao:duracao,pico:pico};
          var semVoz=pico>0&&pico<0.008;
          if(out) out.innerHTML='<div class="alert alert-'+(semVoz?'warning':'info')+' py-2" style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">'
            +playerAudioHtml(estado.audioGravado.url,duracao)
            +'<span style="font-size:13px">'+(semVoz?'⚠ Quase não captou voz ('+esc(rotuloMic)+'). Ouça: se estiver mudo, descarte, confira o microfone padrão do Windows/Brave e grave de novo.':'Ouça antes de enviar · '+fmtTempo(duracao))+'</span>'
            +'<button type="button" class="btn btn-danger btn-sm" style="min-height:44px" onclick="crmMultiWhats.descartarAudio()">🗑 Descartar</button>'
            +'<button type="button" class="btn btn-success btn-sm" style="min-height:44px" onclick="crmMultiWhats.enviarAudioGravado()">➤ Enviar áudio</button>'
            +(semVoz?'<span style="flex-basis:100%">'+fallbackAudioHtml()+'</span>':'')
            +'</div>';
        };
        rec.onerror=function(){
          if(out) out.innerHTML='<div class="alert alert-danger py-2">A gravação falhou no navegador. Tente de novo.'+fallbackAudioHtml()+'</div>';
        };
        trilha.onmute=function(){
          var aviso=document.getElementById('mwNivelAviso');
          if(aviso) aviso.textContent='⚠ Microfone silenciado pelo sistema/aparelho';
        };
        estado.gravador=rec; rec.start(250);
        if(btn){ btn.textContent='⏹'; btn.style.background='#f44336'; btn.style.color='#fff'; }
        var mostrarTempo=function(){
          var seg=Math.floor((Date.now()-inicio)/1000);
          var relogio=document.getElementById('mwGravTempo');
          if(relogio&&estado.gravador===rec){ relogio.textContent='🎤 Gravando '+fmtTempo(seg); if(seg>=180) window.crmMultiWhats.pararAudio(); return; }
          if(out&&estado.gravador===rec) out.innerHTML='<div class="alert alert-info py-2" style="display:flex;gap:8px;align-items:center;flex-wrap:wrap"><span id="mwGravTempo">🎤 Gravando '+fmtTempo(seg)+'</span>'
            +'<span style="flex:1;min-width:110px;height:10px;background:#2a3942;border-radius:99px;overflow:hidden;display:inline-block"><span id="mwNivelMic" style="display:block;height:100%;width:0;background:#00a884;transition:width .08s"></span></span>'
            +'<span id="mwNivelAviso" style="font-size:13px">Fale agora… ('+esc(rotuloMic)+')</span>'
            +'<button type="button" class="btn btn-light btn-sm" style="min-height:44px" onclick="crmMultiWhats.cancelarAudio()">✖ Cancelar</button>'
            +'<button type="button" class="btn btn-success btn-sm" style="min-height:44px" onclick="crmMultiWhats.pararAudio()">⏹ Parar e ouvir</button></div>';
          if(seg>=180) window.crmMultiWhats.pararAudio();
        };
        mostrarTempo();
        estado.gravTimer=setInterval(mostrarTempo,500);
      }catch(e){
        if(out){
          var negado=e&&(e.name==='NotAllowedError'||e.name==='SecurityError');
          var semMic=e&&(e.name==='NotFoundError'||e.name==='OverconstrainedError');
          var ocupado=e&&e.name==='NotReadableError';
          diagnosticoMic(e).then(function(extra){
            out.innerHTML='<div class="alert alert-danger py-2">'+(semMic?'Nenhum microfone encontrado neste aparelho.':ocupado?'🎤 Microfone ocupado por outro programa — feche o outro app e tente de novo.':negado?'🎤 Microfone bloqueado para o CRM.':'Microfone não liberado: '+esc(e.message))+(extra?esc(extra):(negado?orientacaoPermissao('Microfone'):''))+fallbackAudioHtml()+'</div>';
          });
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
        if(out){
          var mostrar=function(extra){
            out.innerHTML='<div class="alert alert-danger py-2">'+(negado?'⛔ '+nome+' bloqueado para o CRM.':esc(e.message))+(extra?esc(extra):(negado?orientacaoPermissao(nome):''))+(qual==='microfone'?fallbackAudioHtml():'')+'</div>';
          };
          if(qual==='microfone') diagnosticoMic(e).then(mostrar); else mostrar('');
        }
      }
    },
    marcarLidaAuto: function(chatId){
      // Entrar na conversa / enviar = lida: zera o selo na hora e avisa
      // o gateway (ticks azuis pro outro lado), sem travar a tela.
      var c=estado.chats.find(function(x){return x.id===chatId;});
      var tinha=c&&c.naoLidas;
      if(c) c.naoLidas=0;
      if(tinha) montarLista();
      var agora=Date.now();
      estado.ultimaLeitura=estado.ultimaLeitura||{};
      if(agora-(estado.ultimaLeitura[chatId]||0)<5000) return;
      estado.ultimaLeitura[chatId]=agora;
      api({action:'read',nome:estado.sessaoAtiva,chatId:chatId}).catch(function(){});
    },
    marcarLida: async function(btn){
      var out=document.getElementById('mwRespostaOut');
      var d=await api({action:'read',nome:estado.sessaoAtiva,chatId:estado.chatAtivo}).catch(function(e){return {ok:false,erro:e.message};});
      var c=estado.chats.find(function(x){return x.id===estado.chatAtivo;});
      if(c) c.naoLidas=0;
      montarLista();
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

  window.crmMultiWhats._estado = estado; window.crmMultiWhats._api = api;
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
        if(estado.gravador&&estado.gravador.state==='recording'){ window.crmMultiWhats.cancelarAudio(); return; }
        if(estado.audioGravado){ window.crmMultiWhats.descartarAudio(); return; }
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
