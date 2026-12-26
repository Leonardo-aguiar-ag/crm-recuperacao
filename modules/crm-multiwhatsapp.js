/* MultiWhatsApp web (26/12/2026): vários WhatsApps ao mesmo tempo no CRM.
   Sessões persistentes vivem no gateway (WAHA); aqui é a tela: lista de
   números, status, conectar por QR 1x, caixa única e envio. 2666 oficial
   Meta nunca conecta por QR. */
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
    var porId={}; estado.sessoes.forEach(function(s){porId[s.id]=s;});
    var html = '<div class="alert alert-warning"><strong>Risco:</strong> número conectado por gateway não oficial pode ser restringido/banido, principalmente com disparo. O <strong>2666 oficial</strong> fica fora daqui (coexistência Meta).</div>';
    if(!estado.configurado) html += '<div class="alert alert-info"><strong>Gateway ainda não ligado.</strong> '+esc(estado.passo)+'</div>';
    html += '<div class="row g-3">';
    estado.presets.forEach(function(p){
      var s = porId[p.id]; var st = p.tipo==='oficial'?'conectado':(s?s.status:'desconectado');
      html += '<div class="col-md-4"><div class="card h-100"><div class="card-body">'
        + '<h6>'+esc(p.nome)+' '+badge(st)+'</h6><div class="text-muted small">+'+esc(p.numero)+'</div>'
        + '<p class="small mt-2">'+esc(p.aviso)+'</p><div id="qr-'+esc(p.id)+'"></div>';
      if(p.tipo==='gateway') html += '<button class="btn btn-success btn-sm" onclick="crmMultiWhats.conectar(\''+esc(p.id)+'\',\''+esc(p.numero)+'\',this)">Conectar / QR</button> '
        + '<button class="btn btn-outline-primary btn-sm" onclick="crmMultiWhats.caixa(\''+esc(p.id)+'\')">Caixa única</button> '
        + '<button class="btn btn-outline-secondary btn-sm" onclick="crmMultiWhats.parar(\''+esc(p.id)+'\')">Desconectar</button>';
      html += '</div></div></div>';
    });
    html += '</div><div class="card mt-3"><div class="card-body"><h6>Canais na caixa única</h6>'+(estado.canais||[]).map(function(c){return '<span class="badge bg-secondary me-1">'+esc(c.nome)+': '+esc(c.status)+'</span>';}).join('')+'<div class="small text-muted mt-1">Conversa vira card do cliente; distribuição por rodízio de vendedor; follow-up automático em 2h30 sem resposta.</div></div></div>'
      + '<div class="card mt-3"><div class="card-body"><h6>Adicionar número</h6>'
      + '<div class="row g-2"><div class="col-md-4"><input id="mwNome" class="form-control" placeholder="Nome (ex.: Loja)"></div>'
      + '<div class="col-md-4"><input id="mwNumero" class="form-control" placeholder="DDD + número"></div>'
      + '<div class="col-md-4"><button class="btn btn-primary" onclick="crmMultiWhats.adicionar(this)">Conectar novo</button></div></div><div id="qr-novo"></div></div></div>'
      + '<div id="mwCaixa" class="mt-3"></div>';
    el.innerHTML = html;
  }
  async function conectar(id, numero, btn){
    var alvo=document.getElementById('qr-'+id)||document.getElementById('qr-novo');
    if(btn){ btn.disabled=true; btn.textContent='Iniciando…'; }
    if(alvo) alvo.innerHTML='<div class="alert alert-info py-2">Iniciando sessão e gerando QR…</div>';
    try{
      var ini=await api({action:'start',nome:id,numero:numero});
      if(!ini.ok) throw new Error(ini.erro||'Gateway não iniciou a sessão.');
      for(var i=0;i<45;i++){
        var d=await api({action:'qr',nome:id});
        if(d.qr && alvo) alvo.innerHTML='<img alt="QR WhatsApp" style="max-width:240px;width:100%" src="'+d.qr+'"><div class="small">Escaneie: WhatsApp &gt; Aparelhos conectados &gt; Conectar aparelho.</div>';
        else if(alvo && i>2) alvo.innerHTML='<div class="alert alert-warning py-2">Aguardando QR… '+(d.erro?esc(d.erro):'')+'</div>';
        var st=await api({action:'status'});
        var sess=(st.sessoes||[]).find(function(x){return x.id===id;});
        if(sess&&sess.status==='conectado'){ if(alvo) alvo.innerHTML='<div class="alert alert-success py-2">Conectado!</div>'; setTimeout(render,800); return; }
        if(sess&&sess.status==='falhou') throw new Error('Sessão falhou no gateway. Clique de novo para recriar.');
        await new Promise(function(r){setTimeout(r,2000);});
      }
      throw new Error('QR não apareceu em 90s. Clique de novo.');
    }catch(e){
      if(alvo) alvo.innerHTML='<div class="alert alert-danger py-2">'+esc(e.message)+'</div>';
    }finally{ if(btn){ btn.disabled=false; btn.textContent='Conectar / QR'; } }
  }
  async function caixa(id){
    estado.sessaoAtiva=id;
    var d=await api({action:'chats',nome:id});
    var el=document.getElementById('mwCaixa');
    var chats=d.chats||[];
    el.innerHTML='<div class="card"><div class="card-body"><h6>Caixa única — '+esc(id)+'</h6>'
      +(chats.length?chats.map(function(c){return '<div class="border-bottom py-2"><strong>'+esc(c.nome)+'</strong> '+(c.naoLidas?'<span class="badge bg-success">'+c.naoLidas+'</span>':'')+'<div class="small text-muted">'+esc(c.ultima)+'</div>'
        +(c.insight?'<div class="small mt-1"><strong>IA:</strong> '+esc(c.insight.objecao)+' · <strong>Próximo:</strong> '+esc(c.insight.proximo)+' · <strong>Etapa:</strong> '+esc(c.insight.etapa)+(c.insight.followUpHoras?' · follow-up '+c.insight.followUpHoras+'h':'')+'</div>':'')
        +'<div class="mt-1"><a class="btn btn-sm btn-outline-primary" href="/leads">Abrir card no CRM</a></div></div>';}).join(''):'<p class="text-muted">Sem conversas (sessão desconectada ou vazia).</p>')
      +'<div class="row g-2 mt-2"><div class="col-md-4"><input id="mwTel" class="form-control" placeholder="Telefone destino"></div>'
      +'<div class="col-md-6"><input id="mwTexto" class="form-control" placeholder="Mensagem"></div>'
      +'<div class="col-md-2"><button class="btn btn-success w-100" onclick="crmMultiWhats.enviar()">Enviar</button></div></div></div></div>';
  }
  window.crmMultiWhats = {
    render: render, conectar: conectar, caixa: caixa,
    adicionar: function(btn){ conectar(document.getElementById('mwNome').value, document.getElementById('mwNumero').value, btn); },
    parar: async function(id){ await api({action:'stop',nome:id}); render(); },
    enviar: async function(){
      var d=await api({action:'send',nome:estado.sessaoAtiva,telefone:document.getElementById('mwTel').value,texto:document.getElementById('mwTexto').value});
      alert(d.ok?'Mensagem enviada.':'Não enviou: '+(d.erro||'sessão desconectada'));
    }
  };
})();
