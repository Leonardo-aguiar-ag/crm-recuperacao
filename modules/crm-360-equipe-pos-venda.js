/* Etapa 4 (equipe e pos-venda) da lista 360 — 23/12/2026.
   34) Metas e ranking: meta mensal por vendedor (gerente configura),
       fechado no mes, projecao e ranking; vendedor ve a sua,
       supervisor/gerente a equipe (recorte vem do servidor).
   35) Comissao automatica: % por vendedor/plano configurado pelo
       gerente; sem % = "sem dado" (nunca inventa), relatorio
       exportavel; valores da equipe so o gerente ve.
   37) Permissoes finas por papel (exportar, excluir, ver valores/
       comissao, ver base toda, transferir, gerenciar equipe),
       padrao seguro, gerente configura, mudanca auditada no servidor.
   38) Scripts/treinamento: biblioteca de scripts e objecoes (base:
       banco de objecoes do Leonardo), busca, copiar, gerente edita.
   47) Indicacao rastreada: quem indicou quem na ficha, codigo/link
       de indicacao, agradecimento pronto ao fechar (copiar) e
       relatorio de indicacoes.
   48) Satisfacao pos-venda: nota/comentario na ficha, link de
       pesquisa por token (sem abrir o CRM), nota baixa alerta na
       fila do dashboard e nas notificacoes.
   49) Aniversario: data na ficha, lembrete na fila do dia e
       mensagem pronta natural (copiar).
   NENHUM envio automatico a cliente. Isolamento: so registros ja
   carregados no escopo do papel + config recortada pelo servidor
   (/api/pos-venda). Nada de Portais, MFA opcional. */
(function (window, document) {
  'use strict';

  const WHATS_CONSULTOR = '5511934152666';
  const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
  const norm = v => String(v || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase('pt-BR').trim();
  const moeda = v => Number(v || 0).toLocaleString('pt-BR', {
    style: 'currency', currency: 'BRL'
  }).replace(/ /g, ' ');
  const primeiroNome = nome => String(nome || '').trim().split(/\s+/)[0] || '';

  // ---------- 37) permissoes (espelho do servidor lib/pos-venda.js) ----------
  const CHAVES_PERMISSAO = ['exportar', 'excluir', 'verValores', 'verComissao',
    'verBaseToda', 'transferir', 'gerenciarEquipe'];
  const ROTULOS_PERMISSAO = {
    exportar: 'Exportar relatórios/base',
    excluir: 'Excluir registros/scripts',
    verValores: 'Ver valores (metas e vendas)',
    verComissao: 'Ver comissão',
    verBaseToda: 'Ver base toda (além do próprio escopo)',
    transferir: 'Transferir atendimento',
    gerenciarEquipe: 'Gerenciar equipe e configurações'
  };
  const PERMISSOES_PADRAO = {
    gerente: { exportar: true, excluir: true, verValores: true, verComissao: true, verBaseToda: true, transferir: true, gerenciarEquipe: true },
    supervisor: { exportar: false, excluir: false, verValores: true, verComissao: false, verBaseToda: false, transferir: true, gerenciarEquipe: false },
    vendedor: { exportar: false, excluir: false, verValores: true, verComissao: true, verBaseToda: false, transferir: false, gerenciarEquipe: false }
  };
  function normalizarPermissoes(bruto) {
    const fonte = bruto && typeof bruto === 'object' ? bruto : {};
    const saida = {};
    for (const papel of ['gerente', 'supervisor', 'vendedor']) {
      saida[papel] = {};
      for (const chave of CHAVES_PERMISSAO) {
        saida[papel][chave] = papel === 'gerente' ? true
          : (typeof fonte[papel]?.[chave] === 'boolean'
            ? fonte[papel][chave] : PERMISSOES_PADRAO[papel][chave]);
      }
    }
    return saida;
  }
  function podeCom(permissoes, papel, chave) {
    const p = normalizarPermissoes(permissoes);
    return !!(p[papel] && p[papel][chave]);
  }

  // ---------- vendas fechadas / valor ----------
  const STATUS_FECHADO_CLIENTE = ['Implantado', 'Vendido', 'Convertido'];
  function vendaFechada(cliente) {
    return !!cliente && (STATUS_FECHADO_CLIENTE.includes(cliente.status)
      || !!cliente.dataImplantacao);
  }
  function dataFechamento(cliente) {
    return String(cliente?.dataImplantacao || cliente?.data || cliente?.createdAt || '').slice(0, 10);
  }
  function valorVenda(cliente) {
    if (typeof window._getValorEfetivo === 'function') {
      try { return Number(window._getValorEfetivo(cliente)) || 0; } catch (_) { /* segue */ }
    }
    const v = cliente?.valorComDescontoNum != null
      ? cliente.valorComDescontoNum : cliente?.valorComDesconto;
    if (typeof v === 'number') return v;
    return Number(String(v || '').replace(/[^\d,.-]/g, '').replace(/\./g, '').replace(',', '.')) || 0;
  }
  function donoRegistro(registro) {
    return registro?.responsavelId || registro?.vendedorId || '';
  }
  function mesAtualStr(hoje) {
    const h = hoje || new Date();
    return h.getFullYear() + '-' + String(h.getMonth() + 1).padStart(2, '0');
  }
  function vendasDoMes(clientes, mes) {
    return (clientes || []).filter(c => vendaFechada(c)
      && dataFechamento(c).slice(0, 7) === mes);
  }

  // ---------- 34) metas, projecao e ranking ----------
  function projecaoMes(fechado, hoje) {
    const h = hoje || new Date();
    const diasMes = new Date(h.getFullYear(), h.getMonth() + 1, 0).getDate();
    const decorridos = Math.max(1, h.getDate());
    return {
      diasMes, decorridos,
      projecao: Math.round((Number(fechado) || 0) / decorridos * diasMes * 100) / 100
    };
  }
  // membros: [{uid,nome,role}]; metas: {uid:{vendas,valor}}
  function montarMetasRanking(clientes, membros, metas, hoje) {
    const mes = mesAtualStr(hoje);
    const doMes = vendasDoMes(clientes, mes);
    const linhas = (membros || []).map(membro => {
      const minhas = doMes.filter(c => donoRegistro(c) === membro.uid);
      const fechadoValor = minhas.reduce((a, c) => a + valorVenda(c), 0);
      const meta = (metas || {})[membro.uid] || {};
      const metaVendas = meta.vendas == null ? null : Number(meta.vendas);
      const metaValor = meta.valor == null ? null : Number(meta.valor);
      return {
        uid: membro.uid, nome: membro.nome || membro.email || membro.uid,
        papel: membro.role || '',
        fechadoVendas: minhas.length,
        fechadoValor: Math.round(fechadoValor * 100) / 100,
        vidas: minhas.reduce((a, c) => a + (parseInt(c.qtdVidas, 10) || 0), 0),
        metaVendas, metaValor,
        progressoVendas: metaVendas > 0 ? Math.min(100, Math.round(minhas.length / metaVendas * 100)) : null,
        progressoValor: metaValor > 0 ? Math.min(100, Math.round(fechadoValor / metaValor * 100)) : null,
        faltaVendas: metaVendas == null ? null : Math.max(0, metaVendas - minhas.length),
        faltaValor: metaValor == null ? null : Math.max(0, Math.round((metaValor - fechadoValor) * 100) / 100),
        projecaoValor: projecaoMes(fechadoValor, hoje).projecao,
        projecaoVendas: projecaoMes(minhas.length, hoje).projecao
      };
    });
    linhas.sort((a, b) => b.fechadoValor - a.fechadoValor
      || b.fechadoVendas - a.fechadoVendas || a.nome.localeCompare(b.nome));
    linhas.forEach((linha, i) => { linha.posicao = i + 1; });
    return { mes, linhas, totalVendas: doMes.length };
  }

  // ---------- 35) comissao ----------
  // % do plano especifico vence; senao o padrao do vendedor; sem
  // nenhum configurado = null ("sem dado"), nunca um % inventado.
  function percentualComissao(cfgVendedor, plano) {
    if (!cfgVendedor) return null;
    const planos = cfgVendedor.planos || {};
    const alvo = norm(plano);
    for (const [nome, pct] of Object.entries(planos)) {
      if (norm(nome) === alvo && pct != null) return Number(pct);
    }
    return cfgVendedor.padraoPct == null ? null : Number(cfgVendedor.padraoPct);
  }
  function montarComissao(clientes, membros, comissoes, hoje) {
    const mes = mesAtualStr(hoje);
    const doMes = vendasDoMes(clientes, mes);
    const porVendedor = (membros || []).map(membro => {
      const cfg = (comissoes || {})[membro.uid] || null;
      const linhas = doMes.filter(c => donoRegistro(c) === membro.uid).map(c => {
        const valor = valorVenda(c);
        const pct = percentualComissao(cfg, c.planoEscolhido || c.plano || '');
        return {
          clienteId: c.id || '', cliente: c.nomeTitular || c.nome || 'Cliente',
          plano: c.planoEscolhido || c.plano || '', data: dataFechamento(c),
          valor, pct,
          comissao: pct == null ? null : Math.round(valor * pct) / 100
        };
      });
      const comDado = linhas.filter(l => l.comissao != null);
      return {
        uid: membro.uid, nome: membro.nome || membro.email || membro.uid,
        papel: membro.role || '', linhas,
        totalVendas: linhas.length,
        totalValor: Math.round(linhas.reduce((a, l) => a + l.valor, 0) * 100) / 100,
        totalComissao: comDado.length
          ? Math.round(comDado.reduce((a, l) => a + l.comissao, 0) * 100) / 100 : null,
        vendasSemDado: linhas.length - comDado.length,
        configurado: !!cfg && (cfg.padraoPct != null
          || Object.keys(cfg.planos || {}).length > 0)
      };
    });
    return { mes, porVendedor };
  }
  function comissaoCsv(relatorio) {
    const celula = v => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"';
    const linhas = [['vendedor', 'cliente', 'plano', 'data_fechamento', 'valor_mensalidade', 'percentual', 'comissao'].join(';')];
    for (const vendedor of relatorio.porVendedor) {
      for (const l of vendedor.linhas) {
        linhas.push([
          celula(vendedor.nome), celula(l.cliente), celula(l.plano), l.data,
          String(l.valor).replace('.', ','),
          l.pct == null ? 'sem dado' : String(l.pct).replace('.', ','),
          l.comissao == null ? 'sem dado' : String(l.comissao).replace('.', ',')
        ].join(';'));
      }
    }
    return '\uFEFF' + linhas.join('\n');
  }

  // ---------- 38) scripts / objecoes ----------
  // Base: banco de objecoes do Leonardo (estrategia-2027) + scripts de
  // atendimento no tom dele (natural, direto, sem saudacao engessada,
  // sem inventar preco/carencia/rede). Gerente edita na tela.
  const SCRIPTS_PADRAO = [
    { id: 'obj-preco', categoria: 'Objeções', titulo: 'Preço / "tá caro"', texto: 'Entendo. Me fala quanto caberia no seu orçamento por mês que eu monto a opção certa pra você. Tem a coparticipação total e a parcial: na total a mensalidade é menor e você paga uma parte quando usa; na parcial a mensalidade é maior e o uso sai bem mais barato. Qual faz mais sentido pra sua rotina?' },
    { id: 'obj-cnpj', categoria: 'Objeções', titulo: '"Não tenho CNPJ"', texto: 'Sem problema, tem caminho. Se você não recebe auxílio, não é pensionista nem servidor concursado, dá pra fazer o CAEPF, um cadastro gratuito da Receita que substitui o CNPJ e libera o plano empresarial, que sai mais em conta. O titular do CAEPF pode ser um familiar, nem precisa entrar no plano. Quer que eu confira se você se encaixa?' },
    { id: 'obj-carencia', categoria: 'Objeções', titulo: 'Medo de perder carência', texto: 'Isso eu confirmo pra você antes de fechar, sem chute. Depende da sua operadora atual e de quanto tempo você tem de plano. Me manda uma foto da carteirinha ou do último boleto que eu verifico o aproveitamento e te passo a resposta certa.' },
    { id: 'obj-rede', categoria: 'Objeções', titulo: 'Rede / "atende perto de mim?"', texto: 'Me passa seu CEP ou bairro que eu confirmo a rede perto da sua casa e do trabalho antes de você decidir. Não vou te prometer hospital sem conferir.' },
    { id: 'obj-pensar', categoria: 'Objeções', titulo: '"Vou pensar / falar com a família"', texto: 'Claro, decisão de saúde a gente toma com calma. Só me fala o que pesou mais: o valor, a rede ou alguma dúvida que ficou? Aí eu deixo tudo mastigado pra você mostrar em casa e a gente combina um retorno com data.' },
    { id: 'obj-sem-interesse', categoria: 'Objeções', titulo: 'Clicou sem interesse / por erro', texto: 'Sem problema, obrigado pelo retorno. Se um dia precisar cotar plano pra você ou pra família, é só chamar aqui que eu monto na hora.' },
    { id: 'script-triagem', categoria: 'Atendimento', titulo: 'Triagem inicial (cidade e idades)', texto: 'Pra montar a cotação certa eu preciso primeiro da sua cidade e das idades de quem vai entrar no plano. Me passa isso que já te mando os valores.' },
    { id: 'script-triagem-2', categoria: 'Atendimento', titulo: 'Triagem: CNPJ, auxílio e servidor', texto: 'Você tem CNPJ ou MEI? E alguém que vai entrar no plano recebe auxílio, é pensionista ou servidor concursado? Isso muda a modalidade e o valor, por isso pergunto.' },
    { id: 'script-proposta', categoria: 'Atendimento', titulo: 'Apresentar proposta (total x parcial)', texto: 'Montei aqui pra você. Na coparticipação total a mensalidade fica menor e você paga uma parte só quando usa. Na parcial a mensalidade é um pouco maior, mas consulta e exame saem bem mais baratos no uso. Pra criança eu recomendo a parcial. Qual das duas combina mais com vocês?' },
    { id: 'script-followup', categoria: 'Atendimento', titulo: 'Follow-up sem resposta', texto: 'Passando pra saber se conseguiu ver a cotação. Se o valor pesou, me fala quanto caberia que eu vejo outra configuração pra você, sem compromisso.' },
    { id: 'script-fechamento', categoria: 'Atendimento', titulo: 'Fechamento e documentos', texto: 'Fechado então. Vou te transferir pra digitação do contrato. Separa documento com foto e CPF de quem vai entrar e um comprovante de endereço, que já adianta tudo.' },
    { id: 'script-indicacao', categoria: 'Pós-venda', titulo: 'Pedir indicação', texto: 'Se você conhecer alguém da família ou do trabalho procurando plano, pode passar meu contato. Eu monto a cotação do mesmo jeito que fiz pra você, sem compromisso.' }
  ];
  function buscarScripts(scripts, termo, categoria) {
    const t = norm(termo);
    return (scripts || []).filter(s => {
      if (categoria && s.categoria !== categoria) return false;
      if (!t) return true;
      return norm(s.titulo + ' ' + s.categoria + ' ' + s.texto).includes(t);
    });
  }

  // ---------- 47) indicacao ----------
  function codigoIndicacao(id) {
    let hash = 0;
    const texto = String(id || '');
    for (let i = 0; i < texto.length; i++) {
      hash = ((hash << 5) - hash + texto.charCodeAt(i)) | 0;
    }
    return 'IND-' + Math.abs(hash).toString(36).toUpperCase().padStart(6, '0').slice(-6);
  }
  function linkIndicacao(indicadorNome, codigo) {
    const texto = `Oi, fui indicado por ${indicadorNome || 'um cliente'} (${codigo || ''}) e quero cotar um plano de saúde. Pode me passar os valores?`;
    return `https://wa.me/${WHATS_CONSULTOR}?text=${encodeURIComponent(texto)}`;
  }
  function mensagemAgradecimentoIndicacao(indicadorNome, indicadoNome) {
    const quem = primeiroNome(indicadorNome);
    const indicado = primeiroNome(indicadoNome);
    return `${quem ? quem + ', ' : ''}obrigado pela indicação${indicado ? ' do(a) ' + indicado : ''}! Já fechei o plano dele(a) por aqui. Conte comigo pra o que precisar do seu plano também.`;
  }
  function registroFechado(registro) {
    if (!registro) return false;
    if (registro.tipo === 'cliente') return vendaFechada(registro);
    return registro.status === 'Convertido';
  }
  function relatorioIndicacoes(registros) {
    const porIndicador = new Map();
    for (const r of registros || []) {
      const ind = r.indicacao || {};
      const nome = String(ind.indicadoPorNome || '').trim();
      if (!nome) continue;
      const chave = ind.indicadoPorId || norm(nome);
      if (!porIndicador.has(chave)) {
        porIndicador.set(chave, {
          indicadoPorId: ind.indicadoPorId || '', indicador: nome,
          indicados: 0, fechados: 0, aguardandoAgradecimento: []
        });
      }
      const linha = porIndicador.get(chave);
      linha.indicados++;
      if (registroFechado(r)) {
        linha.fechados++;
        if (!ind.agradecimentoEnviadoEm) {
          linha.aguardandoAgradecimento.push({
            registroId: r.id, tipo: r.tipo || 'lead',
            nome: r.nomeTitular || r.nome || 'Cliente'
          });
        }
      }
    }
    return [...porIndicador.values()]
      .sort((a, b) => b.fechados - a.fechados || b.indicados - a.indicados
        || a.indicador.localeCompare(b.indicador));
  }

  // ---------- 48) satisfacao ----------
  function notaSatisfacao(registro) {
    const nota = Number(registro?.satisfacao?.nota);
    return Number.isInteger(nota) && nota >= 1 && nota <= 5 ? nota : null;
  }
  function resumoSatisfacao(registros) {
    const notas = (registros || []).map(notaSatisfacao).filter(n => n != null);
    const distribuicao = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
    notas.forEach(n => { distribuicao[n]++; });
    return {
      total: notas.length,
      media: notas.length
        ? Math.round(notas.reduce((a, n) => a + n, 0) / notas.length * 100) / 100 : null,
      distribuicao,
      notasBaixas: (registros || []).filter(r => {
        const n = notaSatisfacao(r);
        return n != null && n <= 3 && !r.satisfacao?.resolvidoEm;
      }).map(r => ({
        registroId: r.id, tipo: r.tipo || 'lead',
        nome: r.nomeTitular || r.nome || 'Cliente', nota: notaSatisfacao(r),
        comentario: r.satisfacao?.comentario || '', em: r.satisfacao?.em || ''
      }))
    };
  }
  function mensagemPedidoSatisfacao(nome, link) {
    const quem = primeiroNome(nome);
    return `${quem ? quem + ', ' : ''}como foi o atendimento por aqui? Leva menos de um minuto: ${link} Sua nota ajuda a melhorar. Obrigado!`;
  }

  // ---------- 49) aniversario ----------
  function aniversariosDoDia(registros, hoje) {
    const h = hoje || new Date();
    const mesDia = String(h.getMonth() + 1).padStart(2, '0')
      + '-' + String(h.getDate()).padStart(2, '0');
    return (registros || []).filter(r => {
      const nasc = String(r.dataNascimento || r.nascimento || '').slice(0, 10);
      return /^\d{4}-\d{2}-\d{2}$/.test(nasc) && nasc.slice(5) === mesDia;
    }).map(r => ({
      registroId: r.id, tipo: r.tipo || 'lead',
      nome: r.nomeTitular || r.nome || 'Cliente',
      telefone: r.telefoneTitular || r.telefone || '',
      idade: h.getFullYear() - Number(String(r.dataNascimento).slice(0, 4))
    }));
  }
  function proximosAniversarios(registros, hoje, dias) {
    const h = hoje || new Date();
    const base = new Date(h.getFullYear(), h.getMonth(), h.getDate());
    const limite = dias == null ? 30 : dias;
    return (registros || []).map(r => {
      const nasc = String(r.dataNascimento || r.nascimento || '').slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(nasc)) return null;
      let prox = new Date(base.getFullYear(), Number(nasc.slice(5, 7)) - 1, Number(nasc.slice(8, 10)));
      if (prox < base) prox = new Date(base.getFullYear() + 1, prox.getMonth(), prox.getDate());
      const emDias = Math.round((prox - base) / 86400000);
      if (emDias > limite) return null;
      return {
        registroId: r.id, tipo: r.tipo || 'lead',
        nome: r.nomeTitular || r.nome || 'Cliente',
        telefone: r.telefoneTitular || r.telefone || '',
        emDias, idade: prox.getFullYear() - Number(nasc.slice(0, 4))
      };
    }).filter(Boolean).sort((a, b) => a.emDias - b.emDias || a.nome.localeCompare(b.nome));
  }
  // Natural, sem parecer robo e sem saudacao engessada; varia pelo nome.
  function mensagemAniversario(nome) {
    const quem = primeiroNome(nome);
    const variacoes = [
      `${quem ? quem + ', ' : ''}parabéns pelo seu dia! Que venha um ano de muita saúde pra você e pra família. Um abraço!`,
      `Feliz aniversário${quem ? ', ' + quem : ''}! Muita saúde e tudo de bom nesse novo ano. Conte comigo pro que precisar.`,
      `${quem ? quem + ', ' : ''}hoje é seu dia, parabéns! Desejo saúde de sobra e um ano leve pra você. Abraço!`
    ];
    let soma = 0;
    for (const ch of String(nome || '')) soma += ch.charCodeAt(0);
    return variacoes[soma % variacoes.length];
  }

  // Alertas p/ fila do dashboard e notificacoes (nota baixa,
  // aniversario de hoje, indicacao fechada aguardando agradecimento).
  function alertasPosVenda(registros, hoje) {
    const alertas = [];
    for (const a of aniversariosDoDia(registros, hoje)) {
      alertas.push({
        tipo: 'aniversario', registroId: a.registroId, registroTipo: a.tipo,
        titulo: `Aniversário hoje: ${a.nome}`,
        texto: `Faz ${a.idade} anos. Mensagem pronta pra copiar na aba Equipe e Pós-venda.`,
        nome: a.nome
      });
    }
    for (const n of resumoSatisfacao(registros).notasBaixas) {
      alertas.push({
        tipo: 'nota-baixa', registroId: n.registroId, registroTipo: n.tipo,
        titulo: `Nota baixa (${n.nota}/5): ${n.nome}`,
        texto: n.comentario || 'Cliente avaliou mal o atendimento. Vale chamar pra entender e resolver.',
        nome: n.nome
      });
    }
    for (const linha of relatorioIndicacoes(registros)) {
      for (const pendente of linha.aguardandoAgradecimento) {
        alertas.push({
          tipo: 'agradecimento', registroId: pendente.registroId,
          registroTipo: pendente.tipo,
          titulo: `Agradecer indicação: ${linha.indicador}`,
          texto: `${pendente.nome} fechou por indicação. Agradecimento pronto pra copiar.`,
          nome: linha.indicador
        });
      }
    }
    return alertas;
  }
  function notificacoesPosVenda(clientes, leads, hoje) {
    const registros = registrosUnificados(clientes, leads);
    return alertasPosVenda(registros, hoje).map(alerta => ({
      id: 'posvenda-' + alerta.tipo + '-' + alerta.registroId,
      tipo: 'pos-venda',
      icone: alerta.tipo === 'aniversario' ? 'bi-cake2-fill'
        : alerta.tipo === 'nota-baixa' ? 'bi-star-half' : 'bi-heart-fill',
      cor: alerta.tipo === 'nota-baixa' ? 'danger' : 'success',
      titulo: alerta.titulo, texto: alerta.texto,
      data: (hoje || new Date()).toISOString().slice(0, 10),
      acao: () => { if (typeof window.switchTab === 'function') window.switchTab('posVenda360Tab'); }
    }));
  }
  // Leads + clientes sem duplicar quem ja virou cliente (leadId).
  function registrosUnificados(clientes, leads) {
    const leadsComCliente = new Set((clientes || []).map(c => c.leadId).filter(Boolean));
    const deClientes = (clientes || []).map(c => ({ ...c, tipo: 'cliente' }));
    const deLeads = (leads || [])
      .filter(l => !leadsComCliente.has(l.id))
      .map(l => ({ ...l, tipo: 'lead' }));
    return [...deClientes, ...deLeads];
  }

  // ---------- estado / acesso ----------
  const estado = {
    hubMontado: false, carregadoParaUid: '', carregando: false,
    config: null, membros: [], erroConfig: '', fichaLeadId: '',
    scriptEditandoId: '', ultimoLinkSatisfacao: ''
  };
  function acessoAtivo() {
    return !!document.body?.classList?.contains('crm-acesso-ativo')
      && !!window.currentUser?.uid;
  }
  function papelAtual() {
    const bruto = String(window.currentProfile?.role
      || document.getElementById('userRole')?.textContent || '').trim().toLowerCase();
    if (bruto === 'admin' || bruto === 'gerente') return 'gerente';
    return ['supervisor', 'vendedor'].includes(bruto) ? bruto : 'vendedor';
  }
  function pode(chave) {
    return podeCom(estado.config?.permissoes, papelAtual(), chave);
  }
  function toast(msg, tipo) {
    if (typeof window.showToast === 'function') window.showToast(msg, tipo || 'info');
  }
  function clientes() { return Array.isArray(window.clients) ? window.clients : []; }
  function leads() { return Array.isArray(window.leadsData) ? window.leadsData : []; }
  function registros() { return registrosUnificados(clientes(), leads()); }
  function meuNome() {
    const p = window.currentProfile || {};
    return p.nome || window.currentUser?.displayName || window.currentUser?.email || 'Você';
  }
  const agoraIso = () => new Date().toISOString();
  async function copiarTexto(texto, rotulo) {
    try {
      await navigator.clipboard.writeText(texto);
      toast(`${rotulo || 'Texto'} copiado. Cole onde você atende — nada foi enviado.`, 'success');
      return true;
    } catch (_) {
      toast('Não consegui copiar automaticamente. Selecione o texto e copie.', 'warning');
      return false;
    }
  }
  async function apiPosVenda(op, opcoes) {
    const idToken = await window.currentUser.getIdToken();
    const resposta = await fetch('/api/pos-venda?op=' + op, {
      method: opcoes?.method || 'GET',
      headers: {
        Authorization: 'Bearer ' + idToken,
        ...(opcoes?.body ? { 'Content-Type': 'application/json' } : {})
      },
      body: opcoes?.body ? JSON.stringify(opcoes.body) : undefined
    });
    const dados = await resposta.json().catch(() => ({}));
    if (!resposta.ok || !dados.ok) {
      throw new Error(dados.message || `Falha em equipe e pós-venda (${resposta.status}).`);
    }
    return dados;
  }
  async function auditar(acao, detalhes) {
    try {
      if (typeof window.logAuditoria === 'function') await window.logAuditoria(acao, detalhes);
    } catch (_) {}
  }
  async function gravarRegistro(tipo, id, campos) {
    const colecao = tipo === 'cliente' ? 'clients' : 'leads';
    await window.db.collection(colecao).doc(id).update(campos);
    const lista = tipo === 'cliente' ? clientes() : leads();
    const registro = lista.find(r => r.id === id);
    if (registro) Object.assign(registro, campos);
    return registro;
  }
  function historicoCom(registro, acao, detalhe) {
    return [...(registro?.historicoAcoes || []), {
      acao, detalhe, em: agoraIso(),
      por: window.currentUser.uid, porNome: meuNome()
    }].slice(-100);
  }
  async function carregarConfigEMembros() {
    if (!acessoAtivo() || estado.carregando) return;
    if (estado.carregadoParaUid === window.currentUser.uid && estado.config) return;
    estado.carregando = true;
    try {
      const dados = await apiPosVenda('config');
      estado.config = dados.config || {};
      estado.erroConfig = '';
      // Membros: gerente/supervisor listam pela API da equipe;
      // vendedor so ele mesmo (isolamento).
      let membros = [];
      if (papelAtual() !== 'vendedor' && typeof window.crmEquipeApi === 'function') {
        try {
          const resp = await window.crmEquipeApi({ action: 'members' });
          membros = (resp.members || []).map(m => ({
            uid: m.uid, nome: m.nome || m.email || m.uid,
            email: m.email || '', role: m.role || '', supervisorId: m.supervisorId || ''
          }));
        } catch (_) { membros = []; }
      }
      if (!membros.some(m => m.uid === window.currentUser.uid)) {
        membros.push({
          uid: window.currentUser.uid, nome: meuNome(),
          email: window.currentUser.email || '', role: papelAtual(), supervisorId: ''
        });
      }
      // Vendedores que aparecem nas vendas carregadas mas nao na lista
      // (ex.: gerente sem lista ainda) entram pelo responsavelId.
      if (papelAtual() === 'gerente') {
        const conhecidos = new Set(membros.map(m => m.uid));
        for (const c of clientes()) {
          const dono = donoRegistro(c);
          if (dono && !conhecidos.has(dono)) {
            conhecidos.add(dono);
            membros.push({ uid: dono, nome: c.vendedorNome || dono, email: '', role: 'vendedor', supervisorId: '' });
          }
        }
      }
      estado.membros = membros;
      estado.carregadoParaUid = window.currentUser.uid;
    } catch (erro) {
      estado.erroConfig = erro.message || String(erro);
      estado.config = estado.config || { metas: {}, comissoes: {}, permissoes: null, scripts: null };
      if (!estado.membros.length) {
        estado.membros = [{ uid: window.currentUser.uid, nome: meuNome(), email: '', role: papelAtual(), supervisorId: '' }];
      }
    } finally {
      estado.carregando = false;
    }
  }
  function scriptsAtuais() {
    return Array.isArray(estado.config?.scripts) && estado.config.scripts.length
      ? estado.config.scripts : SCRIPTS_PADRAO;
  }

  // ---------- UI: hub Equipe e Pós-venda ----------
  function barraProgresso(pct) {
    if (pct == null) return '<span class="small text-muted">sem meta definida</span>';
    return `<div class="progress crm360e4-progresso" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100"><div class="progress-bar" style="width:${pct}%"></div></div><span class="small">${pct}% da meta</span>`;
  }
  function opcoesRegistros(selecionado) {
    return '<option value="">Escolha o cliente…</option>' + registros().slice(0, 400)
      .map(r => `<option value="${esc(r.tipo)}:${esc(r.id)}" ${`${r.tipo}:${r.id}` === selecionado ? 'selected' : ''}>${esc(r.nomeTitular || r.nome || 'Sem nome')} · ${r.tipo === 'cliente' ? 'cliente' : 'lead'} · ${esc(r.status || '')}</option>`)
      .join('');
  }
  function registroSelecionado(idSelect) {
    const valor = document.getElementById(idSelect)?.value || '';
    const [tipo, id] = valor.split(/:(.+)/).filter(Boolean);
    if (!tipo || !id) return null;
    return registros().find(r => r.tipo === tipo && r.id === id) || null;
  }

  function secaoMetas() {
    const papel = papelAtual();
    const verValores = pode('verValores');
    const { linhas } = montarMetasRanking(clientes(), estado.membros, estado.config?.metas || {});
    const visiveis = papel === 'vendedor'
      ? linhas.filter(l => l.uid === window.currentUser.uid) : linhas;
    const cartoes = visiveis.map(l => `
      <article class="crm360e4-cartao">
        <div class="crm360e4-cartao-topo">
          <strong>${papel === 'vendedor' ? '' : l.posicao + 'º · '}${esc(l.nome)}</strong>
          <span class="badge bg-secondary">${esc(l.papel || 'vendedor')}</span>
        </div>
        <div class="crm360e4-numeros">
          <span>Fechado no mês<strong>${l.fechadoVendas} venda(s)${verValores ? ' · ' + moeda(l.fechadoValor) : ''}</strong></span>
          <span>Meta<strong>${l.metaVendas == null && l.metaValor == null ? 'sem meta definida'
            : `${l.metaVendas == null ? '—' : l.metaVendas + ' venda(s)'}${verValores && l.metaValor != null ? ' · ' + moeda(l.metaValor) : ''}`}</strong></span>
          <span>Projeção do mês<strong>${String(Math.round(l.projecaoVendas * 10) / 10).replace('.', ',')} venda(s)${verValores ? ' · ' + moeda(l.projecaoValor) : ''}</strong></span>
          <span>Falta<strong>${l.faltaVendas == null ? '—' : l.faltaVendas + ' venda(s)'}${verValores && l.faltaValor != null ? ' · ' + moeda(l.faltaValor) : ''}</strong></span>
        </div>
        ${barraProgresso(l.progressoValor != null ? l.progressoValor : l.progressoVendas)}
      </article>`).join('');
    const editor = papel === 'gerente' ? `
      <details class="crm360-detalhes mt-3"><summary><strong>Configurar meta mensal por vendedor (gerente)</strong></summary>
        <div class="crm360e4-grade-form mt-2">
          ${estado.membros.map(m => {
            const meta = (estado.config?.metas || {})[m.uid] || {};
            return `<label class="crm360-campo">${esc(m.nome)} — meta de vendas
              <input type="number" min="0" step="1" class="form-control" data-meta-vendas="${esc(m.uid)}" value="${meta.vendas == null ? '' : esc(meta.vendas)}" placeholder="sem meta"></label>
            <label class="crm360-campo">${esc(m.nome)} — meta em R$
              <input type="number" min="0" step="0.01" class="form-control" data-meta-valor="${esc(m.uid)}" value="${meta.valor == null ? '' : esc(meta.valor)}" placeholder="sem meta"></label>`;
          }).join('')}
        </div>
        <button type="button" class="btn btn-primary btn-sm mt-2" data-salvar-metas><i class="bi bi-save"></i> Salvar metas</button>
      </details>` : '';
    return `<section class="card card-custom crm360-secao" aria-label="Metas e ranking da equipe">
      <h6 class="fw-bold"><i class="bi bi-trophy me-2"></i>34 · Metas e ranking da equipe</h6>
      <p class="small text-muted">${papel === 'vendedor'
        ? 'Sua meta do mês, o que já fechou e a projeção pelo ritmo atual.'
        : 'Ranking do mês por valor fechado, com meta e projeção de cada um.'}
        Venda fechada = proposta implantada/vendida no mês.</p>
      <div class="crm360e4-cartoes">${cartoes || '<p class="small text-muted mb-0">Nenhum vendedor no seu escopo ainda.</p>'}</div>
      ${editor}
    </section>`;
  }

  function secaoComissao() {
    const papel = papelAtual();
    if (!pode('verComissao')) {
      return `<section class="card card-custom crm360-secao" aria-label="Comissão">
        <h6 class="fw-bold"><i class="bi bi-cash-coin me-2"></i>35 · Comissão</h6>
        <p class="small text-muted mb-0">Seu papel não vê comissão. O gerente pode liberar em Permissões.</p>
      </section>`;
    }
    const relatorio = montarComissao(clientes(), estado.membros, estado.config?.comissoes || {});
    const visiveis = papel === 'gerente'
      ? relatorio.porVendedor
      : relatorio.porVendedor.filter(v => v.uid === window.currentUser.uid);
    const blocos = visiveis.map(v => `
      <article class="crm360e4-cartao">
        <div class="crm360e4-cartao-topo"><strong>${esc(v.nome)}</strong>
          <span class="badge ${v.configurado ? 'bg-success' : 'bg-warning text-dark'}">${v.configurado ? '% configurado' : 'sem % configurado'}</span></div>
        <div class="crm360e4-numeros">
          <span>Vendas no mês<strong>${v.totalVendas} · ${moeda(v.totalValor)}</strong></span>
          <span>Comissão do mês<strong>${v.totalComissao == null ? 'sem dado' : moeda(v.totalComissao)}</strong></span>
          ${v.vendasSemDado ? `<span>Sem % (sem dado)<strong>${v.vendasSemDado} venda(s)</strong></span>` : ''}
        </div>
        ${v.linhas.length ? `<div class="table-responsive"><table class="table table-sm crm360e4-tabela">
          <thead><tr><th>Cliente</th><th>Plano</th><th>Valor</th><th>%</th><th>Comissão</th></tr></thead>
          <tbody>${v.linhas.map(l => `<tr><td>${esc(l.cliente)}</td><td>${esc(l.plano || '—')}</td>
            <td>${moeda(l.valor)}</td><td>${l.pct == null ? 'sem dado' : String(l.pct).replace('.', ',') + '%'}</td>
            <td>${l.comissao == null ? 'sem dado' : moeda(l.comissao)}</td></tr>`).join('')}</tbody></table></div>`
          : '<p class="small text-muted mb-0">Nenhuma venda fechada no mês.</p>'}
      </article>`).join('');
    const editor = papel === 'gerente' ? `
      <details class="crm360-detalhes mt-3"><summary><strong>Configurar % de comissão por vendedor/plano (gerente)</strong></summary>
        <p class="small text-muted mt-2">Percentual padrão do vendedor e, se quiser, um % por plano (uma linha por plano, no formato <code>Smart Up=10</code>). Sem % configurado a comissão fica "sem dado" — o sistema não inventa percentual.</p>
        <div class="crm360e4-grade-form">
          ${estado.membros.map(m => {
            const cfg = (estado.config?.comissoes || {})[m.uid] || {};
            const planosTexto = Object.entries(cfg.planos || {})
              .map(([plano, pct]) => `${plano}=${pct}`).join('\n');
            return `<label class="crm360-campo">${esc(m.nome)} — % padrão
              <input type="number" min="0" max="100" step="0.1" class="form-control" data-comissao-padrao="${esc(m.uid)}" value="${cfg.padraoPct == null ? '' : esc(cfg.padraoPct)}" placeholder="sem dado"></label>
            <label class="crm360-campo">${esc(m.nome)} — % por plano
              <textarea class="form-control" rows="2" data-comissao-planos="${esc(m.uid)}" placeholder="Smart Up=10">${esc(planosTexto)}</textarea></label>`;
          }).join('')}
        </div>
        <button type="button" class="btn btn-primary btn-sm mt-2" data-salvar-comissoes><i class="bi bi-save"></i> Salvar percentuais</button>
      </details>` : '';
    return `<section class="card card-custom crm360-secao" aria-label="Comissão por vendedor">
      <h6 class="fw-bold"><i class="bi bi-cash-coin me-2"></i>35 · Comissão por vendedor</h6>
      <p class="small text-muted">Calculada sobre a mensalidade de cada venda fechada no mês. ${papel === 'gerente'
        ? 'Você vê os valores de toda a equipe.' : 'Você vê só a sua comissão.'}</p>
      <div class="crm360e4-cartoes">${blocos}</div>
      <div class="d-flex gap-2 flex-wrap mt-2">
        ${pode('exportar') ? '<button type="button" class="btn btn-outline-success btn-sm" data-exportar-comissao><i class="bi bi-filetype-csv"></i> Exportar relatório (CSV)</button>'
          : '<span class="small text-muted">Exportação desligada para o seu papel (Permissões).</span>'}
      </div>
      ${editor}
    </section>`;
  }

  function secaoPermissoes() {
    const papel = papelAtual();
    const permissoes = normalizarPermissoes(estado.config?.permissoes);
    if (papel !== 'gerente') {
      return `<section class="card card-custom crm360-secao" aria-label="Permissões">
        <h6 class="fw-bold"><i class="bi bi-shield-lock me-2"></i>37 · Suas permissões</h6>
        <ul class="crm360e4-permissoes">${CHAVES_PERMISSAO.map(chave => `
          <li><span class="badge ${permissoes[papel][chave] ? 'bg-success' : 'bg-secondary'}">${permissoes[papel][chave] ? 'pode' : 'não pode'}</span> ${esc(ROTULOS_PERMISSAO[chave])}</li>`).join('')}
        </ul>
        <p class="small text-muted mb-0">Quem configura é o gerente. O isolamento de base continua valendo: vendedor só os seus registros, pendente não vê nada.</p>
      </section>`;
    }
    const linhaPapel = papelAlvo => `
      <fieldset class="crm360e4-perm-grupo"><legend>${papelAlvo === 'supervisor' ? 'Supervisor' : 'Vendedor'}</legend>
        ${CHAVES_PERMISSAO.map(chave => `
        <label class="form-check crm360e4-perm-item">
          <input type="checkbox" class="form-check-input" data-permissao="${papelAlvo}:${chave}" ${permissoes[papelAlvo][chave] ? 'checked' : ''}>
          <span>${esc(ROTULOS_PERMISSAO[chave])}</span>
        </label>`).join('')}
      </fieldset>`;
    return `<section class="card card-custom crm360-secao" aria-label="Permissões por função">
      <h6 class="fw-bold"><i class="bi bi-shield-lock me-2"></i>37 · Permissões finas por função</h6>
      <p class="small text-muted">Padrão seguro já aplicado. Gerente sempre pode tudo (ninguém se tranca fora). Toda mudança fica auditada. "Ver base toda" libera as telas de equipe; o isolamento de registros no banco continua por papel.</p>
      <div class="crm360e4-perm-grade">${linhaPapel('supervisor')}${linhaPapel('vendedor')}</div>
      <button type="button" class="btn btn-primary btn-sm mt-2" data-salvar-permissoes><i class="bi bi-save"></i> Salvar permissões</button>
    </section>`;
  }

  function secaoScripts() {
    const papel = papelAtual();
    const scripts = scriptsAtuais();
    const categorias = [...new Set(scripts.map(s => s.categoria))];
    return `<section class="card card-custom crm360-secao" aria-label="Scripts e treinamento">
      <h6 class="fw-bold"><i class="bi bi-journal-text me-2"></i>38 · Scripts e treinamento</h6>
      <p class="small text-muted">Biblioteca de scripts e objeções pra copiar e colar onde você atende. Nada é enviado automaticamente.${papel === 'gerente' ? ' Como gerente, você edita a biblioteca pra equipe toda.' : ''}</p>
      <div class="crm360e4-grade-form">
        <label class="crm360-campo">Buscar
          <input type="search" class="form-control" id="crm360e4ScriptBusca" placeholder="Ex.: caro, CNPJ, carência"></label>
        <label class="crm360-campo">Categoria
          <select class="form-select" id="crm360e4ScriptCategoria">
            <option value="">Todas</option>
            ${categorias.map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join('')}
          </select></label>
      </div>
      <div id="crm360e4ScriptsLista" class="crm360e4-cartoes mt-2"></div>
      ${papel === 'gerente' ? `
      <details class="crm360-detalhes mt-3" id="crm360e4ScriptEditor"><summary><strong>Adicionar/editar script (gerente)</strong></summary>
        <div class="crm360e4-grade-form mt-2">
          <label class="crm360-campo">Título<input type="text" class="form-control" id="crm360e4ScriptTitulo" maxlength="120"></label>
          <label class="crm360-campo">Categoria<input type="text" class="form-control" id="crm360e4ScriptCat" maxlength="60" placeholder="Objeções"></label>
        </div>
        <label class="crm360-campo mt-2">Texto do script
          <textarea class="form-control" id="crm360e4ScriptTexto" rows="4" maxlength="4000"></textarea></label>
        <div class="d-flex gap-2 flex-wrap mt-2">
          <button type="button" class="btn btn-primary btn-sm" data-salvar-script><i class="bi bi-save"></i> Salvar script</button>
          <button type="button" class="btn btn-outline-secondary btn-sm" data-novo-script>Novo (limpar)</button>
        </div>
      </details>` : ''}
    </section>`;
  }
  function renderScripts() {
    const alvo = document.getElementById('crm360e4ScriptsLista');
    if (!alvo) return;
    const termo = document.getElementById('crm360e4ScriptBusca')?.value || '';
    const categoria = document.getElementById('crm360e4ScriptCategoria')?.value || '';
    const lista = buscarScripts(scriptsAtuais(), termo, categoria);
    const papel = papelAtual();
    alvo.innerHTML = lista.length ? lista.map(s => `
      <article class="crm360e4-cartao">
        <div class="crm360e4-cartao-topo"><strong>${esc(s.titulo)}</strong>
          <span class="badge bg-secondary">${esc(s.categoria)}</span></div>
        <p class="small mb-2">${esc(s.texto)}</p>
        <div class="d-flex gap-2 flex-wrap">
          <button type="button" class="btn btn-success btn-sm" data-script-copiar="${esc(s.id)}"><i class="bi bi-clipboard"></i> Copiar</button>
          ${papel === 'gerente' ? `<button type="button" class="btn btn-outline-primary btn-sm" data-script-editar="${esc(s.id)}">Editar</button>` : ''}
          ${papel === 'gerente' && pode('excluir') ? `<button type="button" class="btn btn-outline-danger btn-sm" data-script-excluir="${esc(s.id)}">Excluir</button>` : ''}
        </div>
      </article>`).join('')
      : '<p class="small text-muted mb-0">Nenhum script encontrado pra essa busca.</p>';
  }

  function secaoIndicacoes() {
    const relatorio = relatorioIndicacoes(registros());
    const linhas = relatorio.map(linha => `
      <tr><td><strong>${esc(linha.indicador)}</strong></td><td>${linha.indicados}</td>
        <td>${linha.fechados}</td>
        <td>${linha.aguardandoAgradecimento.length
          ? linha.aguardandoAgradecimento.map(p => `
            <div class="d-flex gap-2 flex-wrap align-items-center mb-1">
              <span>${esc(p.nome)} fechou</span>
              <button type="button" class="btn btn-outline-success btn-sm" data-agradecer-copiar="${esc(p.tipo)}:${esc(p.registroId)}">Copiar agradecimento</button>
              <button type="button" class="btn btn-outline-secondary btn-sm" data-agradecer-marcar="${esc(p.tipo)}:${esc(p.registroId)}">Marcar agradecido</button>
            </div>`).join('')
          : '<span class="text-muted">em dia</span>'}</td></tr>`).join('');
    return `<section class="card card-custom crm360-secao" aria-label="Indicações rastreadas">
      <h6 class="fw-bold"><i class="bi bi-people me-2"></i>47 · Indicação rastreada</h6>
      <p class="small text-muted">Quem indicou quem fica na ficha (abaixo ou na ficha do lead). Quando o indicado fecha, o agradecimento fica pronto pra copiar — sem envio automático.</p>
      <div class="crm360e4-grade-form">
        <label class="crm360-campo">Cliente/lead indicado
          <select class="form-select" id="crm360e4IndicadoSelect">${opcoesRegistros('')}</select></label>
        <label class="crm360-campo">Indicado por (nome de quem indicou)
          <input type="text" class="form-control" id="crm360e4IndicadorNome" maxlength="120" placeholder="Ex.: Maria Silva"></label>
      </div>
      <div class="d-flex gap-2 flex-wrap mt-2">
        <button type="button" class="btn btn-primary btn-sm" data-salvar-indicacao><i class="bi bi-save"></i> Salvar indicação na ficha</button>
        <button type="button" class="btn btn-outline-success btn-sm" data-copiar-link-indicacao><i class="bi bi-link-45deg"></i> Copiar link/código de indicação</button>
      </div>
      <p class="small text-muted mt-2 mb-0" id="crm360e4IndicacaoInfo"></p>
      <h6 class="fw-bold mt-3">Relatório de indicações</h6>
      ${relatorio.length ? `<div class="table-responsive"><table class="table table-sm crm360e4-tabela">
        <thead><tr><th>Quem indicou</th><th>Indicados</th><th>Fecharam</th><th>Agradecimento</th></tr></thead>
        <tbody>${linhas}</tbody></table></div>`
        : '<p class="small text-muted mb-0">Nenhuma indicação registrada ainda. Salve a primeira acima ou na ficha do lead.</p>'}
    </section>`;
  }

  function secaoSatisfacao() {
    const resumo = resumoSatisfacao(registros());
    const baixas = resumo.notasBaixas.map(n => `
      <article class="crm360e4-cartao crm360e4-alerta">
        <div class="crm360e4-cartao-topo"><strong>${esc(n.nome)} · nota ${n.nota}/5</strong>
          <span class="badge bg-danger">nota baixa</span></div>
        <p class="small mb-2">${esc(n.comentario || 'Sem comentário. Vale chamar pra entender e resolver.')}</p>
        <button type="button" class="btn btn-outline-secondary btn-sm" data-satisfacao-resolver="${esc(n.tipo)}:${esc(n.registroId)}">Marcar como resolvido</button>
      </article>`).join('');
    return `<section class="card card-custom crm360-secao" aria-label="Pesquisa de satisfação pós-venda">
      <h6 class="fw-bold"><i class="bi bi-star me-2"></i>48 · Satisfação pós-venda</h6>
      <p class="small text-muted">Nota e comentário ficam na ficha. O link de pesquisa é por token e não abre o CRM. Nota baixa (1 a 3) alerta na fila do dashboard e nas notificações.</p>
      <div class="crm360e4-numeros">
        <span>Média<strong>${resumo.media == null ? 'sem avaliações' : String(resumo.media).replace('.', ',') + ' / 5'}</strong></span>
        <span>Avaliações<strong>${resumo.total}</strong></span>
        <span>Distribuição<strong>${[5, 4, 3, 2, 1].map(n => n + '★ ' + resumo.distribuicao[n]).join(' · ')}</strong></span>
      </div>
      ${baixas ? `<div class="crm360e4-cartoes mt-2">${baixas}</div>` : ''}
      <div class="crm360e4-grade-form mt-3">
        <label class="crm360-campo">Cliente/lead
          <select class="form-select" id="crm360e4SatisfacaoSelect">${opcoesRegistros('')}</select></label>
        <label class="crm360-campo">Nota manual (1 a 5)
          <select class="form-select" id="crm360e4SatisfacaoNota">
            <option value="">Escolha…</option><option>1</option><option>2</option><option>3</option><option>4</option><option>5</option>
          </select></label>
        <label class="crm360-campo">Comentário
          <input type="text" class="form-control" id="crm360e4SatisfacaoComentario" maxlength="1000" placeholder="O que o cliente falou"></label>
      </div>
      <div class="d-flex gap-2 flex-wrap mt-2">
        <button type="button" class="btn btn-primary btn-sm" data-salvar-satisfacao><i class="bi bi-save"></i> Registrar na ficha</button>
        <button type="button" class="btn btn-outline-success btn-sm" data-gerar-link-satisfacao><i class="bi bi-link-45deg"></i> Gerar link de pesquisa</button>
        <button type="button" class="btn btn-outline-secondary btn-sm" data-copiar-pedido-satisfacao ${estado.ultimoLinkSatisfacao ? '' : 'disabled'}>Copiar mensagem com o link</button>
      </div>
      <p class="small mt-2 mb-0" id="crm360e4SatisfacaoInfo">${estado.ultimoLinkSatisfacao
        ? 'Link gerado: <strong>' + esc(estado.ultimoLinkSatisfacao) + '</strong>' : ''}</p>
    </section>`;
  }

  function secaoAniversarios() {
    const proximos = proximosAniversarios(registros(), null, 30);
    const linhas = proximos.map((a, i) => {
      const msg = mensagemAniversario(a.nome);
      return `<article class="crm360e4-cartao ${a.emDias === 0 ? 'crm360e4-alerta' : ''}">
        <div class="crm360e4-cartao-topo"><strong>${esc(a.nome)}</strong>
          <span class="badge ${a.emDias === 0 ? 'bg-danger' : 'bg-secondary'}">${a.emDias === 0 ? 'hoje' : 'em ' + a.emDias + ' dia(s)'} · faz ${a.idade} anos</span></div>
        <div class="input-group input-group-sm mt-1">
          <input type="text" class="form-control" id="crm360e4AnivMsg${i}" value="${esc(msg)}" aria-label="Mensagem de aniversário editável">
          <button type="button" class="btn btn-success" data-aniversario-copiar="${i}"><i class="bi bi-clipboard"></i> Copiar</button>
        </div>
      </article>`;
    }).join('');
    return `<section class="card card-custom crm360-secao" aria-label="Aniversários de clientes">
      <h6 class="fw-bold"><i class="bi bi-cake2 me-2"></i>49 · Aniversário do cliente</h6>
      <p class="small text-muted">Data de nascimento na ficha, lembrete na fila do dia e mensagem pronta natural pra copiar. Nada é enviado automaticamente.</p>
      <div class="crm360e4-grade-form">
        <label class="crm360-campo">Cliente/lead
          <select class="form-select" id="crm360e4AniversarioSelect">${opcoesRegistros('')}</select></label>
        <label class="crm360-campo">Data de nascimento
          <input type="date" class="form-control" id="crm360e4AniversarioData"></label>
      </div>
      <button type="button" class="btn btn-primary btn-sm mt-2" data-salvar-aniversario><i class="bi bi-save"></i> Salvar na ficha</button>
      <div class="crm360e4-cartoes mt-3">${linhas || '<p class="small text-muted mb-0">Nenhum aniversário hoje ou nos próximos 30 dias. Preencha a data de nascimento na ficha.</p>'}</div>
    </section>`;
  }

  async function renderHub(forcar) {
    const alvo = document.getElementById('crm360EquipeHub');
    if (!alvo || !acessoAtivo()) return;
    if (forcar) estado.carregadoParaUid = '';
    await carregarConfigEMembros();
    const papel = papelAtual();
    alvo.innerHTML = `
    <div class="crm360-hub-topo">
      <div>
        <h5 class="fw-bold mb-1"><i class="bi bi-people me-2"></i>Equipe e Pós-venda</h5>
        <p class="small text-muted mb-0">Metas, comissão, permissões, scripts, indicações, satisfação e aniversários. Você está como <strong>${esc(papel)}</strong> e vê só o recorte do seu papel. Nada é enviado automaticamente ao cliente.</p>
        ${estado.erroConfig ? `<p class="small text-warning-emphasis mb-0 mt-1">Configuração do servidor não carregou (${esc(estado.erroConfig)}). Mostrando padrão seguro e scripts base.</p>` : ''}
      </div>
      <button type="button" class="btn btn-outline-primary btn-sm" data-recarregar-equipe><i class="bi bi-arrow-clockwise"></i> Atualizar</button>
    </div>
    ${secaoMetas()}
    ${secaoComissao()}
    ${secaoPermissoes()}
    ${secaoScripts()}
    ${secaoIndicacoes()}
    ${secaoSatisfacao()}
    ${secaoAniversarios()}`;
    estado.hubMontado = true;
    ligarEventosHub(alvo);
    renderScripts();
    renderFilaPosVenda();
  }

  function numeroCampo(seletor) {
    const valor = document.querySelector(seletor)?.value;
    return valor === '' || valor == null ? null : Number(String(valor).replace(',', '.'));
  }
  async function salvarConfig(campos, rotulo) {
    try {
      const dados = await apiPosVenda('config-salvar', { method: 'POST', body: campos });
      estado.config = dados.config || estado.config;
      toast(rotulo + ' salvo e auditado.', 'success');
      await renderHub();
    } catch (erro) {
      toast('Não consegui salvar: ' + (erro.message || erro), 'danger');
    }
  }
  function ligarEventosHub(alvo) {
    if (alvo.dataset.ligado) return;
    alvo.dataset.ligado = '1';
    alvo.addEventListener('input', evento => {
      if (['crm360e4ScriptBusca', 'crm360e4ScriptCategoria'].includes(evento.target.id)) renderScripts();
    });
    alvo.addEventListener('change', evento => {
      if (evento.target.id === 'crm360e4IndicadoSelect') {
        const registro = registroSelecionado('crm360e4IndicadoSelect');
        const info = document.getElementById('crm360e4IndicacaoInfo');
        const campoNome = document.getElementById('crm360e4IndicadorNome');
        if (registro && campoNome) campoNome.value = registro.indicacao?.indicadoPorNome || '';
        if (info) {
          info.textContent = registro
            ? `Código de indicação deste cliente: ${codigoIndicacao(registro.id)}${registro.indicacao?.indicadoPorNome ? ' · indicado por ' + registro.indicacao.indicadoPorNome : ''}`
            : '';
        }
      }
      if (evento.target.id === 'crm360e4AniversarioSelect') {
        const registro = registroSelecionado('crm360e4AniversarioSelect');
        const campo = document.getElementById('crm360e4AniversarioData');
        if (campo) campo.value = String(registro?.dataNascimento || '').slice(0, 10);
      }
    });
    alvo.addEventListener('click', async evento => {
      const botao = evento.target.closest('button');
      if (!botao) return;
      try {
        if (botao.hasAttribute('data-recarregar-equipe')) { await renderHub(true); return; }
        if (botao.hasAttribute('data-salvar-metas')) {
          const metas = {};
          for (const m of estado.membros) {
            metas[m.uid] = {
              vendas: numeroCampo(`[data-meta-vendas="${CSS.escape(m.uid)}"]`),
              valor: numeroCampo(`[data-meta-valor="${CSS.escape(m.uid)}"]`)
            };
          }
          await salvarConfig({ metas }, 'Metas'); return;
        }
        if (botao.hasAttribute('data-salvar-comissoes')) {
          const comissoes = {};
          for (const m of estado.membros) {
            const planos = {};
            const texto = document.querySelector(`[data-comissao-planos="${CSS.escape(m.uid)}"]`)?.value || '';
            for (const linha of texto.split('\n')) {
              const [plano, pct] = linha.split('=').map(p => (p || '').trim());
              if (plano && pct) planos[plano] = Number(pct.replace(',', '.'));
            }
            comissoes[m.uid] = {
              padraoPct: numeroCampo(`[data-comissao-padrao="${CSS.escape(m.uid)}"]`),
              planos
            };
          }
          await salvarConfig({ comissoes }, 'Percentuais de comissão'); return;
        }
        if (botao.hasAttribute('data-exportar-comissao')) {
          const relatorio = montarComissao(clientes(), estado.membros, estado.config?.comissoes || {});
          const visivel = papelAtual() === 'gerente' ? relatorio
            : { ...relatorio, porVendedor: relatorio.porVendedor.filter(v => v.uid === window.currentUser.uid) };
          const blob = new Blob([comissaoCsv(visivel)], { type: 'text/csv;charset=utf-8' });
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url; a.download = `comissao-${relatorio.mes}.csv`; a.click();
          URL.revokeObjectURL(url);
          await auditar('COMISSAO_EXPORTADA', { mes: relatorio.mes });
          toast('Relatório de comissão exportado.', 'success'); return;
        }
        if (botao.hasAttribute('data-salvar-permissoes')) {
          const permissoes = normalizarPermissoes(estado.config?.permissoes);
          alvo.querySelectorAll('[data-permissao]').forEach(campo => {
            const [papelAlvo, chave] = campo.getAttribute('data-permissao').split(':');
            permissoes[papelAlvo][chave] = campo.checked;
          });
          await salvarConfig({ permissoes }, 'Permissões'); return;
        }
        if (botao.hasAttribute('data-script-copiar')) {
          const script = scriptsAtuais().find(s => s.id === botao.getAttribute('data-script-copiar'));
          if (script) await copiarTexto(script.texto, 'Script'); return;
        }
        if (botao.hasAttribute('data-script-editar')) {
          const script = scriptsAtuais().find(s => s.id === botao.getAttribute('data-script-editar'));
          if (!script) return;
          estado.scriptEditandoId = script.id;
          document.getElementById('crm360e4ScriptTitulo').value = script.titulo;
          document.getElementById('crm360e4ScriptCat').value = script.categoria;
          document.getElementById('crm360e4ScriptTexto').value = script.texto;
          document.getElementById('crm360e4ScriptEditor')?.setAttribute('open', '');
          return;
        }
        if (botao.hasAttribute('data-novo-script')) {
          estado.scriptEditandoId = '';
          ['crm360e4ScriptTitulo', 'crm360e4ScriptCat', 'crm360e4ScriptTexto']
            .forEach(id => { const c = document.getElementById(id); if (c) c.value = ''; });
          return;
        }
        if (botao.hasAttribute('data-salvar-script')) {
          const titulo = document.getElementById('crm360e4ScriptTitulo')?.value.trim();
          const categoria = document.getElementById('crm360e4ScriptCat')?.value.trim() || 'Geral';
          const texto = document.getElementById('crm360e4ScriptTexto')?.value.trim();
          if (!titulo || !texto) { toast('Preencha título e texto do script.', 'warning'); return; }
          const scripts = scriptsAtuais().map(s => ({ ...s }));
          const existente = scripts.find(s => s.id === estado.scriptEditandoId);
          if (existente) Object.assign(existente, { titulo, categoria, texto });
          else scripts.push({ id: 'script-' + Date.now().toString(36), titulo, categoria, texto });
          estado.scriptEditandoId = '';
          await salvarConfig({ scripts }, 'Script'); return;
        }
        if (botao.hasAttribute('data-script-excluir')) {
          if (!window.confirm('Excluir este script da biblioteca da equipe?')) return;
          const scripts = scriptsAtuais()
            .filter(s => s.id !== botao.getAttribute('data-script-excluir'));
          await salvarConfig({ scripts }, 'Script excluído'); return;
        }
        if (botao.hasAttribute('data-salvar-indicacao')) {
          const registro = registroSelecionado('crm360e4IndicadoSelect');
          const indicador = document.getElementById('crm360e4IndicadorNome')?.value.trim();
          if (!registro || !indicador) { toast('Escolha o indicado e escreva quem indicou.', 'warning'); return; }
          const indicadorRegistro = registros().find(r =>
            norm(r.nomeTitular || r.nome) === norm(indicador));
          await gravarRegistro(registro.tipo, registro.id, {
            indicacao: {
              ...(registro.indicacao || {}),
              indicadoPorNome: indicador,
              indicadoPorId: indicadorRegistro?.id || '',
              codigo: codigoIndicacao(registro.id),
              registradoEm: agoraIso(), registradoPor: window.currentUser.uid
            },
            historicoAcoes: historicoCom(registro, 'indicacao', 'Indicado por ' + indicador),
            updatedAt: agoraIso(), updatedBy: window.currentUser.uid
          });
          await auditar('INDICACAO_REGISTRADA', { registroId: registro.id });
          toast('Indicação salva na ficha.', 'success');
          await renderHub(); return;
        }
        if (botao.hasAttribute('data-copiar-link-indicacao')) {
          const registro = registroSelecionado('crm360e4IndicadoSelect');
          const indicador = document.getElementById('crm360e4IndicadorNome')?.value.trim()
            || (registro ? (registro.nomeTitular || registro.nome) : '');
          if (!registro && !indicador) { toast('Escolha um cliente pra gerar o link/código dele.', 'warning'); return; }
          const codigo = codigoIndicacao(registro?.id || indicador);
          await copiarTexto(
            `Link de indicação (${codigo}): ${linkIndicacao(indicador, codigo)}`,
            'Link de indicação'); return;
        }
        if (botao.hasAttribute('data-agradecer-copiar') || botao.hasAttribute('data-agradecer-marcar')) {
          const valor = botao.getAttribute('data-agradecer-copiar')
            || botao.getAttribute('data-agradecer-marcar');
          const [tipo, id] = valor.split(/:(.+)/).filter(Boolean);
          const registro = registros().find(r => r.tipo === tipo && r.id === id);
          if (!registro) return;
          if (botao.hasAttribute('data-agradecer-copiar')) {
            await copiarTexto(
              mensagemAgradecimentoIndicacao(
                registro.indicacao?.indicadoPorNome, registro.nomeTitular || registro.nome),
              'Agradecimento');
          } else {
            await gravarRegistro(tipo, id, {
              indicacao: { ...(registro.indicacao || {}), agradecimentoEnviadoEm: agoraIso() },
              historicoAcoes: historicoCom(registro, 'indicacao-agradecimento', 'Agradecimento marcado'),
              updatedAt: agoraIso(), updatedBy: window.currentUser.uid
            });
            toast('Agradecimento marcado como feito.', 'success');
            await renderHub();
          }
          return;
        }
        if (botao.hasAttribute('data-salvar-satisfacao')) {
          const registro = registroSelecionado('crm360e4SatisfacaoSelect');
          const nota = Number(document.getElementById('crm360e4SatisfacaoNota')?.value);
          const comentario = document.getElementById('crm360e4SatisfacaoComentario')?.value.trim() || '';
          if (!registro || !(nota >= 1 && nota <= 5)) { toast('Escolha o cliente e a nota de 1 a 5.', 'warning'); return; }
          await gravarRegistro(registro.tipo, registro.id, {
            satisfacao: { nota, comentario, em: agoraIso(), via: 'manual' },
            historicoAcoes: historicoCom(registro, 'satisfacao', `Nota ${nota}/5 registrada na ficha`),
            updatedAt: agoraIso(), updatedBy: window.currentUser.uid
          });
          await auditar('SATISFACAO_REGISTRADA', { registroId: registro.id, nota });
          toast(nota <= 3 ? 'Nota baixa registrada — entrou no alerta da fila.' : 'Satisfação registrada na ficha.',
            nota <= 3 ? 'warning' : 'success');
          await renderHub(); return;
        }
        if (botao.hasAttribute('data-gerar-link-satisfacao')) {
          const registro = registroSelecionado('crm360e4SatisfacaoSelect');
          if (!registro) { toast('Escolha o cliente pra gerar o link de pesquisa.', 'warning'); return; }
          const dados = await apiPosVenda('satisfacao-criar', {
            method: 'POST',
            body: { registroTipo: registro.tipo, registroId: registro.id }
          });
          estado.ultimoLinkSatisfacao = dados.satisfacao.link;
          estado.ultimoLinkNome = registro.nomeTitular || registro.nome || '';
          toast('Link de pesquisa gerado. Copie a mensagem e envie você mesmo.', 'success');
          await renderHub(); return;
        }
        if (botao.hasAttribute('data-copiar-pedido-satisfacao')) {
          await copiarTexto(
            mensagemPedidoSatisfacao(estado.ultimoLinkNome, estado.ultimoLinkSatisfacao),
            'Mensagem da pesquisa'); return;
        }
        if (botao.hasAttribute('data-satisfacao-resolver')) {
          const [tipo, id] = botao.getAttribute('data-satisfacao-resolver').split(/:(.+)/).filter(Boolean);
          const registro = registros().find(r => r.tipo === tipo && r.id === id);
          if (!registro) return;
          await gravarRegistro(tipo, id, {
            satisfacao: { ...(registro.satisfacao || {}), resolvidoEm: agoraIso(), resolvidoPor: window.currentUser.uid },
            historicoAcoes: historicoCom(registro, 'satisfacao-resolvida', 'Nota baixa tratada'),
            updatedAt: agoraIso(), updatedBy: window.currentUser.uid
          });
          toast('Nota baixa marcada como resolvida.', 'success');
          await renderHub(); return;
        }
        if (botao.hasAttribute('data-salvar-aniversario')) {
          const registro = registroSelecionado('crm360e4AniversarioSelect');
          const data = document.getElementById('crm360e4AniversarioData')?.value || '';
          if (!registro || !/^\d{4}-\d{2}-\d{2}$/.test(data)) { toast('Escolha o cliente e a data de nascimento.', 'warning'); return; }
          await gravarRegistro(registro.tipo, registro.id, {
            dataNascimento: data,
            historicoAcoes: historicoCom(registro, 'aniversario', 'Data de nascimento registrada'),
            updatedAt: agoraIso(), updatedBy: window.currentUser.uid
          });
          toast('Data de nascimento salva na ficha.', 'success');
          await renderHub(); return;
        }
        if (botao.hasAttribute('data-aniversario-copiar')) {
          const campo = document.getElementById('crm360e4AnivMsg' + botao.getAttribute('data-aniversario-copiar'));
          if (campo) await copiarTexto(campo.value, 'Mensagem de aniversário');
          return;
        }
      } catch (erro) {
        toast('Não consegui concluir: ' + (erro.message || erro), 'danger');
      }
    });
  }

  // ---------- fila do dashboard (pos-venda de hoje) ----------
  function renderFilaPosVenda() {
    if (!acessoAtivo()) return;
    const filaCard = document.getElementById('filaPrecisaVoceCard');
    if (!filaCard) return;
    let card = document.getElementById('crm360e4FilaCard');
    const alertas = alertasPosVenda(registros());
    if (!alertas.length) { if (card) card.remove(); return; }
    if (!card) {
      card = document.createElement('div');
      card.id = 'crm360e4FilaCard';
      card.className = 'card card-custom crm360e4-fila-card mb-4';
      filaCard.insertAdjacentElement('afterend', card);
    }
    const icones = { aniversario: 'bi-cake2-fill', 'nota-baixa': 'bi-star-half', agradecimento: 'bi-heart-fill' };
    card.innerHTML = `
      <div class="d-flex justify-content-between align-items-center flex-wrap gap-2 mb-2">
        <h6 class="fw-bold m-0"><i class="bi bi-heart-pulse me-2"></i>Pós-venda de hoje</h6>
        <button type="button" class="btn btn-outline-primary btn-sm" data-abrir-pos-venda>Abrir Equipe e Pós-venda</button>
      </div>
      ${alertas.slice(0, 10).map(alerta => `
      <div class="crm360e4-fila-item crm360e4-fila-${esc(alerta.tipo)}">
        <i class="bi ${icones[alerta.tipo] || 'bi-bell'}"></i>
        <div><strong>${esc(alerta.titulo)}</strong><span>${esc(alerta.texto)}</span></div>
      </div>`).join('')}
      <p class="small text-muted mb-0 mt-2">Aniversário do dia, nota baixa e agradecimento de indicação entram aqui e nas notificações. Nada é enviado automaticamente.</p>`;
    card.querySelector('[data-abrir-pos-venda]')?.addEventListener('click', () => {
      if (typeof window.switchTab === 'function') window.switchTab('posVenda360Tab');
    });
  }

  // ---------- ficha do lead: indicacao, satisfacao, aniversario ----------
  function leadDaFicha() {
    const id = document.getElementById('novoLeadId')?.value || estado.fichaLeadId;
    return leads().find(l => l.id === id) || null;
  }
  function garantirSecaoFicha() {
    const modal = document.getElementById('modalNovoLead');
    const corpo = modal?.querySelector('.modal-body');
    if (!corpo || document.getElementById('crm360e4Ficha')) return;
    const secao = document.createElement('div');
    secao.id = 'crm360e4Ficha';
    corpo.appendChild(secao);
    secao.addEventListener('click', async evento => {
      const botao = evento.target.closest('button');
      if (!botao) return;
      const lead = leadDaFicha();
      if (!lead) return;
      try {
        if (botao.hasAttribute('data-ficha-salvar-pos-venda')) {
          const indicador = document.getElementById('crm360e4FichaIndicador')?.value.trim() || '';
          const nascimento = document.getElementById('crm360e4FichaNascimento')?.value || '';
          const nota = Number(document.getElementById('crm360e4FichaNota')?.value || 0);
          const comentario = document.getElementById('crm360e4FichaComentario')?.value.trim() || '';
          const campos = { updatedAt: agoraIso(), updatedBy: window.currentUser.uid };
          if (indicador) {
            campos.indicacao = {
              ...(lead.indicacao || {}), indicadoPorNome: indicador,
              codigo: codigoIndicacao(lead.id), registradoEm: agoraIso(),
              registradoPor: window.currentUser.uid
            };
          }
          if (/^\d{4}-\d{2}-\d{2}$/.test(nascimento)) campos.dataNascimento = nascimento;
          if (nota >= 1 && nota <= 5) {
            campos.satisfacao = { nota, comentario, em: agoraIso(), via: 'manual' };
          }
          campos.historicoAcoes = historicoCom(lead, 'pos-venda-ficha',
            'Indicação/aniversário/satisfação atualizados na ficha');
          await gravarRegistro('lead', lead.id, campos);
          toast('Pós-venda salvo na ficha.', 'success');
          renderSecoesFicha();
        }
        if (botao.hasAttribute('data-ficha-link-satisfacao')) {
          const dados = await apiPosVenda('satisfacao-criar', {
            method: 'POST', body: { registroTipo: 'lead', registroId: lead.id }
          });
          await copiarTexto(
            mensagemPedidoSatisfacao(lead.nome, dados.satisfacao.link),
            'Mensagem da pesquisa');
        }
        if (botao.hasAttribute('data-ficha-link-indicacao')) {
          await copiarTexto(
            `Link de indicação (${codigoIndicacao(lead.id)}): ${linkIndicacao(lead.nome, codigoIndicacao(lead.id))}`,
            'Link de indicação');
        }
        if (botao.hasAttribute('data-ficha-aniversario-copiar')) {
          const campo = document.getElementById('crm360e4FichaAnivMsg');
          if (campo) await copiarTexto(campo.value, 'Mensagem de aniversário');
        }
      } catch (erro) {
        toast('Não consegui concluir: ' + (erro.message || erro), 'danger');
      }
    });
  }
  function renderSecoesFicha() {
    garantirSecaoFicha();
    const secao = document.getElementById('crm360e4Ficha');
    if (!secao) return;
    const lead = leadDaFicha();
    if (!lead) {
      secao.innerHTML = `<fieldset class="ficha-lead-secao crm360-ficha-secao">
        <legend><span class="ficha-lead-passo">+</span> Indicação, satisfação e aniversário</legend>
        <p class="small text-muted mb-0">Salve o lead primeiro para registrar quem indicou, a nota de satisfação e a data de nascimento.</p>
      </fieldset>`;
      return;
    }
    const nota = notaSatisfacao(lead);
    secao.innerHTML = `
      <fieldset class="ficha-lead-secao crm360-ficha-secao">
        <legend><span class="ficha-lead-passo">+</span> Indicação, satisfação e aniversário</legend>
        <div class="crm360e4-grade-form">
          <label class="crm360-campo">Indicado por (quem indicou)
            <input type="text" class="form-control" id="crm360e4FichaIndicador" maxlength="120"
              value="${esc(lead.indicacao?.indicadoPorNome || '')}" placeholder="Nome de quem indicou"></label>
          <label class="crm360-campo">Data de nascimento
            <input type="date" class="form-control" id="crm360e4FichaNascimento"
              value="${esc(String(lead.dataNascimento || '').slice(0, 10))}"></label>
          <label class="crm360-campo">Nota de satisfação (1 a 5)
            <select class="form-select" id="crm360e4FichaNota">
              <option value="">Sem nota</option>
              ${[1, 2, 3, 4, 5].map(n => `<option ${nota === n ? 'selected' : ''}>${n}</option>`).join('')}
            </select></label>
          <label class="crm360-campo">Comentário da satisfação
            <input type="text" class="form-control" id="crm360e4FichaComentario" maxlength="1000"
              value="${esc(lead.satisfacao?.comentario || '')}"></label>
        </div>
        <p class="small text-muted mt-2">Código de indicação deste cliente: <strong>${esc(codigoIndicacao(lead.id))}</strong>${nota != null && nota <= 3 ? ' · <span class="text-danger fw-bold">nota baixa no alerta da fila</span>' : ''}</p>
        <div class="input-group input-group-sm mb-2">
          <input type="text" class="form-control" id="crm360e4FichaAnivMsg"
            value="${esc(mensagemAniversario(lead.nome))}" aria-label="Mensagem de aniversário editável">
          <button type="button" class="btn btn-outline-success" data-ficha-aniversario-copiar>Copiar aniversário</button>
        </div>
        <div class="d-flex gap-2 flex-wrap">
          <button type="button" class="btn btn-primary btn-sm" data-ficha-salvar-pos-venda><i class="bi bi-save"></i> Salvar pós-venda</button>
          <button type="button" class="btn btn-outline-success btn-sm" data-ficha-link-satisfacao>Copiar mensagem da pesquisa</button>
          <button type="button" class="btn btn-outline-secondary btn-sm" data-ficha-link-indicacao>Copiar link de indicação</button>
        </div>
      </fieldset>`;
  }

  // ---------- init / observacao ----------
  let observador = null;
  let timer = null;
  function sincronizar() {
    if (!acessoAtivo()) return;
    if (document.getElementById('posVenda360Tab')?.classList.contains('active')
      && !estado.hubMontado) renderHub();
    if (document.getElementById('dashboardTab')?.classList.contains('active')) {
      renderFilaPosVenda();
    }
    const modal = document.getElementById('modalNovoLead');
    if (modal?.classList.contains('show')) {
      const id = document.getElementById('novoLeadId')?.value || '';
      if (id !== estado.fichaLeadId || !document.getElementById('crm360e4Ficha')?.innerHTML) {
        estado.fichaLeadId = id;
        renderSecoesFicha();
      }
    }
  }
  function init() {
    if (typeof MutationObserver !== 'undefined' && document.body && !observador) {
      observador = new MutationObserver(() => {
        if (timer) return;
        timer = setTimeout(() => { timer = null; sincronizar(); }, 300);
      });
      observador.observe(document.body, {
        childList: true, subtree: true, attributes: true, attributeFilter: ['class']
      });
    }
    sincronizar();
  }

  window.crm360Equipe = {
    CHAVES_PERMISSAO, ROTULOS_PERMISSAO, PERMISSOES_PADRAO,
    normalizarPermissoes, podeCom, pode,
    vendaFechada, dataFechamento, valorVenda, vendasDoMes, projecaoMes,
    montarMetasRanking, percentualComissao, montarComissao, comissaoCsv,
    SCRIPTS_PADRAO, buscarScripts,
    codigoIndicacao, linkIndicacao, mensagemAgradecimentoIndicacao,
    relatorioIndicacoes, notaSatisfacao, resumoSatisfacao,
    mensagemPedidoSatisfacao, aniversariosDoDia, proximosAniversarios,
    mensagemAniversario, alertasPosVenda, notificacoesPosVenda,
    registrosUnificados, renderHub, renderFilaPosVenda, renderSecoesFicha,
    sincronizar, moeda
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})(typeof window !== 'undefined' ? window : globalThis,
   typeof document !== 'undefined' ? document : { body: null, getElementById: () => null, querySelector: () => null, querySelectorAll: () => [], addEventListener: () => {}, readyState: 'complete' });
