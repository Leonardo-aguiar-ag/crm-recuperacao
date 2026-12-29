/* Etapa 3 (propostas e WhatsApp) da lista 360 — 23/12/2026.
   23) Comparador Smart Up x Nosso Medico x Ambulatorial (nessa
       ordem), total e parcial, por pessoa/total/1a com desconto
       quando aplicavel, so com tabela real do cotador
       (assets/praca-prices etc. via crmCalcCalDocs.carregarPrecos).
       Praca/modalidade sem tabela = aviso, nunca preco inventado.
       Complementar: o comparador vira IMAGEM pronta p/ WhatsApp
       (canvas 1080x1350, logo exato do repo, nome do cliente,
       WhatsApp (11) 93415-2666, cargo Especialista em Planos de
       Saude), baixar/compartilhar com clique dele.
   24) Simulador de coparticipacao total x parcial com tetos/valores
       reais do sistema; sem dado real = aviso. Nunca confirma
       carencia/aproveitamento.
   27) Link de agendamento: horarios livres definidos por ele, link
       publico por token (/agendar/:token, API /api/agendamento),
       cai na ficha/agenda com aviso, cancelar/remarcar, anti-spam.
   28) Respostas rapidas editaveis com {nome} {cidade} {valor}
       {plano}, sem saudacao, copiar pro WhatsApp, preencher da ficha.
   29) Link/QR WhatsApp por campanha (wa.me 2666 + codigo), QR p/
       baixar e historico de links gerados.
   30) Notas internas na ficha: so equipe, autor/data, fixar.
   31) Transferencia com resumo/contexto e historico/auditoria,
       respeitando papeis (assign gerente/supervisor; vendedor
       registra o pedido com o resumo na ficha).
   32) Catalogo de planos (Familia/MEI/Como funciona) com copiar,
       baixar card e abrir WhatsApp com texto pronto.
   NENHUM envio automatico a cliente: tudo e copiar/baixar/abrir
   com clique dele. Isolamento: so leads ja carregados no escopo
   do papel; biblioteca/historico/horarios por usuario em
   configuracoes/{uid}_*. Nada de Portais, MFA opcional. */
(function (window, document) {
  'use strict';

  const WHATS_CONSULTOR = '5511934152666';
  const WHATS_ROTULO = '(11) 93415-2666';
  const CONSULTOR = 'Leonardo Aguiar';
  const CARGO = 'Especialista em Planos de Saúde';

  const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
  const norm = v => String(v || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase('pt-BR').trim();
  const moeda = v => Number(v || 0).toLocaleString('pt-BR', {
    style: 'currency', currency: 'BRL'
  }).replace(/ /g, ' ');
  const moedaOuNao = v => (v == null || !(Number(v) > 0) ? 'não ofertada' : moeda(v));

  function acessoAtivo() {
    return !!document.body?.classList?.contains('crm-acesso-ativo')
      && !!window.currentUser?.uid;
  }
  function papelAtual() {
    const bruto = String(window.currentProfile?.role
      || document.getElementById('userRole')?.textContent || '').trim().toLowerCase();
    if (bruto === 'admin') return 'gerente';
    return ['gerente', 'supervisor', 'vendedor'].includes(bruto) ? bruto : 'vendedor';
  }
  function toast(msg, tipo) {
    if (typeof window.showToast === 'function') window.showToast(msg, tipo || 'info');
  }
  function leads() { return Array.isArray(window.leadsData) ? window.leadsData : []; }
  function leadPorId(id) { return leads().find(l => l && l.id === id) || null; }
  function meuNome() {
    const p = window.currentProfile || {};
    return p.nome || window.currentUser?.displayName || window.currentUser?.email || 'Você';
  }
  const agoraIso = () => new Date().toISOString();
  function dataHoraCurta(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    return isNaN(d.getTime()) ? '' : d.toLocaleString('pt-BR', {
      day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit'
    });
  }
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
  function telefoneWa(telefone) {
    let d = String(telefone || '').replace(/\D/g, '');
    if (d.startsWith('55') && d.length >= 12) d = d.slice(2);
    if (d.length !== 10 && d.length !== 11) return '';
    return '55' + d;
  }
  function linkWaCliente(lead, texto) {
    const tel = lead ? telefoneWa(lead.telefoneNormalizado || lead.telefone) : '';
    if (!tel) return '';
    return `https://wa.me/${tel}?text=${encodeURIComponent(texto)}`;
  }

  // ================= 23) Comparador =================
  // Ordem dele: Smart Up primeiro, depois Nosso Medico, por ultimo
  // Ambulatorial. Candidatos por praca (RJ = Smart Rio; regionais =
  // variantes locais). Sem candidato na tabela = coluna com aviso.
  const COLUNAS_COMPARADOR = [
    {
      chave: 'smart', titulo: 'Smart Up', selo: '1ª opção',
      candidatos: ['smart-up', 'smart-rio', 'smart-200-rio']
    },
    {
      chave: 'nosso', titulo: 'Nosso Médico', selo: '2ª opção',
      candidatos: ['nosso-medico', 'nosso-medico-fortaleza', 'nosso-medico-goiania',
        'nosso-medico-anapolis', 'nosso-medico-juazeiro', 'nosso-medico-vale-do-paraiba']
    },
    {
      chave: 'ambulatorial', titulo: 'Ambulatorial', selo: '3ª opção',
      candidatos: ['smart-up-ambulatorial', 'smart-rio-ambulatorial',
        'nosso-plano-fortaleza', 'nosso-plano-goiania', 'nosso-plano-anapolis',
        'nosso-plano-juazeiro', 'nosso-plano-vale-do-paraiba', 'nosso-plano',
        'integrado', 'pleno']
    }
  ];

  // prices: tabela real mesclada do cotador. opts: {modalidade,
  // regiao, idades, acomodacao (preferida), campanha, hoje}
  function montarComparador(prices, opts, calc) {
    const modalidade = calc.modalidadeEfetiva
      ? calc.modalidadeEfetiva(opts.modalidade, opts.regiao) : opts.modalidade;
    const disponiveis = calc.planosDisponiveis(prices, modalidade, opts.regiao, 'hapvida');
    const colunas = COLUNAS_COMPARADOR.map(coluna => {
      const plano = coluna.candidatos.find(p => disponiveis[p]);
      if (!plano) {
        return {
          chave: coluna.chave, titulo: coluna.titulo, selo: coluna.selo,
          plano: '', rotulo: coluna.titulo, acomodacao: '', simulacao: null,
          aviso: `Sem tabela de ${coluna.titulo} para ${calc.rotuloPraca(opts.regiao)} nesta modalidade — não invento preço. Confirme no NotreOne.`
        };
      }
      const acoms = Object.keys(disponiveis[plano] || {});
      let acomodacao;
      if (coluna.chave === 'ambulatorial') {
        acomodacao = acoms.includes('ambulatorial') ? 'ambulatorial' : '';
        if (!acomodacao) {
          return {
            chave: coluna.chave, titulo: coluna.titulo, selo: coluna.selo,
            plano, rotulo: calc.rotuloPlano(plano), acomodacao: '', simulacao: null,
            aviso: `${calc.rotuloPlano(plano)} não tem versão ambulatorial nesta tabela/modalidade — sem preço presumido.`
          };
        }
      } else {
        const preferida = opts.acomodacao || 'enfermaria';
        acomodacao = acoms.includes(preferida) ? preferida
          : (calc.ordenarAcomodacoes ? calc.ordenarAcomodacoes(acoms)[0] : acoms[0]);
      }
      const simulacao = calc.simular(prices, {
        modalidade, regiao: opts.regiao, plano, acomodacao,
        idades: opts.idades, campanha: opts.campanha || null, hoje: opts.hoje
      });
      if (simulacao.erro) {
        return {
          chave: coluna.chave, titulo: coluna.titulo, selo: coluna.selo,
          plano, rotulo: calc.rotuloPlano(plano), acomodacao, simulacao: null,
          aviso: simulacao.erro
        };
      }
      return {
        chave: coluna.chave, titulo: coluna.titulo, selo: coluna.selo,
        plano, rotulo: calc.rotuloPlano(plano), acomodacao,
        acomodacaoRotulo: calc.rotuloAcomodacao
          ? calc.rotuloAcomodacao(acomodacao) : acomodacao,
        simulacao, aviso: ''
      };
    });
    return {
      modalidade, modalidadePedida: opts.modalidade, regiao: opts.regiao,
      pracaRotulo: calc.rotuloPraca(opts.regiao),
      modalidadeRotulo: calc.rotuloModalidade
        ? calc.rotuloModalidade(modalidade, opts.regiao) : modalidade.toUpperCase(),
      idades: (opts.idades || []).map(Number).filter(Number.isFinite),
      colunas
    };
  }

  function textoComparador(comp, clienteNome) {
    const linhas = [];
    linhas.push(`Comparativo Hapvida${clienteNome ? ' para ' + clienteNome : ''} — ${comp.pracaRotulo} · ${comp.modalidadeRotulo} · ${comp.idades.length} vida(s) (${comp.idades.join(', ')} anos)`);
    comp.colunas.forEach(coluna => {
      if (!coluna.simulacao) {
        linhas.push(`\n${coluna.titulo}: ${coluna.aviso}`);
        return;
      }
      const s = coluna.simulacao;
      linhas.push(`\n${coluna.rotulo} (${coluna.acomodacaoRotulo})`);
      s.linhas.forEach(l => {
        linhas.push(`${l.idade} anos: total ${moedaOuNao(l.total)} | parcial ${moedaOuNao(l.parcial)}`);
      });
      linhas.push(`Coparticipação total: ${moedaOuNao(s.totalOfertada ? s.mensalTotal : null)}${s.totalOfertada ? '/mês' : ''}`);
      linhas.push(`Coparticipação parcial: ${moedaOuNao(s.parcialOfertada ? s.mensalParcial : null)}${s.parcialOfertada ? '/mês' : ''}`);
      if (s.desconto75) {
        linhas.push(`1ª mensalidade com 75% OFF (empresarial SP/RJ até 31/12/2026): total ${moedaOuNao(s.totalOfertada ? s.primeiraTotal : null)} | parcial ${moedaOuNao(s.parcialOfertada ? s.primeiraParcial : null)}`);
      }
      if (s.descontoFamiliaPct) {
        linhas.push(`Valores já com desconto família de ${s.descontoFamiliaPct}% (PF 2+ vidas).`);
      }
    });
    linhas.push(`\n${CONSULTOR} · ${CARGO} · WhatsApp ${WHATS_ROTULO}`);
    linhas.push('Valores da tabela vigente, confirmados na contratação. Carências confirmadas no fechamento.');
    return linhas.join('\n');
  }

  // ================= 24) Simulador de coparticipacao =================
  const ITENS_COPART = [
    { chave: 'consulta', rotulo: 'Consultas eletivas', indice: 0 },
    { chave: 'urgencia', rotulo: 'Pronto-socorro / urgência', indice: 1 },
    { chave: 'exameSimples', rotulo: 'Exames simples', indice: 2 },
    { chave: 'exameComplexo', rotulo: 'Exames complexos', indice: 3 },
    { chave: 'terapiaEspecial', rotulo: 'Terapias especiais', indice: 4 },
    { chave: 'demaisTerapias', rotulo: 'Demais terapias', indice: 5 }
  ];
  function numeroBr(texto) {
    const v = Number(String(texto || '').replace(/\./g, '').replace(',', '.'));
    return Number.isFinite(v) ? v : null;
  }
  // Le a regra real da tabela ("30% limitado a R$ 20,00", "Valor fixo
  // R$ 42,00", "Sem coparticipação"). Texto desconhecido = sem dado.
  function regraCopart(texto) {
    const t = String(texto || '');
    if (/sem coparticipa/i.test(t)) return { tipo: 'sem', rotulo: t };
    if (/não se aplica|nao se aplica/i.test(t)) return { tipo: 'na', rotulo: t };
    const fixo = t.match(/valor fixo\s*R\$\s*([\d.,]+)/i);
    if (fixo) return { tipo: 'fixo', valor: numeroBr(fixo[1]), rotulo: t };
    const pct = t.match(/(\d+(?:[.,]\d+)?)%\s*limitado a\s*R\$\s*([\d.,]+)/i);
    if (pct) {
      return { tipo: 'pct', percentual: numeroBr(pct[1]), teto: numeroBr(pct[2]), rotulo: t };
    }
    return { tipo: 'sem-dado', rotulo: t };
  }
  function custoProcedimento(regra, valorProcedimento) {
    if (!regra || regra.tipo === 'sem' || regra.tipo === 'na') return 0;
    if (regra.tipo === 'fixo') return regra.valor;
    if (regra.tipo === 'pct') {
      const valor = Number(valorProcedimento);
      if (Number.isFinite(valor) && valor > 0) {
        return Math.min(Math.round(valor * regra.percentual) / 100, regra.teto);
      }
      return regra.teto; // sem valor do procedimento: teto maximo
    }
    return null;
  }
  // cop: retorno de crmCalcCalDocs.coparticipacaoPlano(simulacao).
  // uso: {consulta:{qtd,valor}, urgencia:{...}, ...}
  // mensal: {total, parcial} (null = nao ofertada).
  function simularCopart(cop, uso, mensal) {
    if (!cop || !Array.isArray(cop.total) || !Array.isArray(cop.parcial)) {
      return { erro: 'Sem tabela de coparticipação deste plano no sistema — não invento valores. Confirme os tetos no fechamento.' };
    }
    const linhas = [];
    let totalCop = 0;
    let parcialCop = 0;
    let usandoTeto = false;
    let semDado = false;
    ITENS_COPART.forEach(item => {
      const entrada = (uso && uso[item.chave]) || {};
      const qtd = Math.max(0, Math.min(200, Math.trunc(Number(entrada.qtd) || 0)));
      const regraTotal = regraCopart(cop.total[item.indice]?.[1]);
      const regraParcial = regraCopart(cop.parcial[item.indice]?.[1]);
      const unitTotal = custoProcedimento(regraTotal, entrada.valor);
      const unitParcial = custoProcedimento(regraParcial, entrada.valor);
      if (qtd > 0 && (unitTotal == null || unitParcial == null)) semDado = true;
      if (qtd > 0 && !(Number(entrada.valor) > 0)
        && (regraTotal.tipo === 'pct' || regraParcial.tipo === 'pct')) usandoTeto = true;
      const linha = {
        chave: item.chave, rotulo: item.rotulo, qtd,
        regraTotal: regraTotal.rotulo, regraParcial: regraParcial.rotulo,
        unitTotal, unitParcial,
        total: unitTotal == null ? null : Math.round(unitTotal * qtd * 100) / 100,
        parcial: unitParcial == null ? null : Math.round(unitParcial * qtd * 100) / 100
      };
      if (linha.total != null) totalCop += linha.total;
      if (linha.parcial != null) parcialCop += linha.parcial;
      linhas.push(linha);
    });
    const r2 = v => Math.round(v * 100) / 100;
    return {
      linhas, usandoTeto, semDado,
      copartTotal: r2(totalCop), copartParcial: r2(parcialCop),
      custoMesTotal: mensal && mensal.total > 0 ? r2(mensal.total + totalCop) : null,
      custoMesParcial: mensal && mensal.parcial > 0 ? r2(mensal.parcial + parcialCop) : null
    };
  }

  // ================= 28) Respostas rapidas =================
  const RESPOSTAS_PADRAO = [
    { id: 'triagem-cidade-idades', categoria: 'Triagem', titulo: 'Pedir cidade e idades',
      texto: '{nome}, para montar a simulação certinha eu preciso só da cidade onde você mora e da idade de cada pessoa que entra no plano. Me passa essas duas informações que eu já te mando os valores.' },
    { id: 'triagem-nome', categoria: 'Triagem', titulo: 'Pedir o nome',
      texto: 'Para eu te atender pelo nome e deixar a simulação organizada, como você se chama?' },
    { id: 'objecao-preco', categoria: 'Objeção', titulo: 'Achou caro',
      texto: '{nome}, entendo. Na coparticipação total o {plano} fica {valor}/mês — a mensalidade é menor e você só paga um valor limitado quando usa consulta, exame ou urgência. Quer que eu te mostre a conta dos dois jeitos, total e parcial, para comparar?' },
    { id: 'objecao-pensar', categoria: 'Objeção', titulo: 'Vai pensar',
      texto: '{nome}, sem problema. Só te deixo o ponto principal: o {plano} em {cidade} fica {valor}/mês na opção que te passei. Se surgir qualquer dúvida na comparação, me chama aqui que eu te explico sem compromisso.' },
    { id: 'objecao-ja-tem-plano', categoria: 'Objeção', titulo: 'Já tem plano',
      texto: '{nome}, faz sentido comparar antes de trocar. Se você me passar qual plano tem hoje e quanto paga, eu monto a comparação lado a lado com o {plano} ({valor}/mês) e você decide com os números na frente.' },
    { id: 'documentos-pf', categoria: 'Documentos', titulo: 'Documentos PF/família',
      texto: '{nome}, para iniciar o cadastro eu preciso de documento com foto (RG ou CNH), CPF de cada pessoa do plano e um comprovante de endereço. Pode mandar foto legível por aqui mesmo que eu confiro e te aviso se faltar algo.' },
    { id: 'documentos-pj', categoria: 'Documentos', titulo: 'Documentos empresa/MEI',
      texto: '{nome}, para iniciar o cadastro da empresa eu preciso do cartão CNPJ, documento com foto e CPF de cada pessoa do plano e comprovante de endereço. Pode mandar foto legível por aqui mesmo que eu confiro tudo antes de digitar.' },
    { id: 'fechamento-proximo-passo', categoria: 'Fechamento', titulo: 'Próximo passo',
      texto: '{nome}, fechando no {plano} por {valor}/mês, o próximo passo é eu transferir para a digitação do contrato com os documentos que você mandar. Quer que eu já deixe tudo pronto para você só conferir e assinar?' },
    { id: 'fechamento-prazo', categoria: 'Fechamento', titulo: 'Prazo da condição',
      texto: '{nome}, a condição que te passei do {plano} ({valor}/mês) vale dentro do prazo da campanha vigente. Se fizer sentido para você, eu já inicio o cadastro para não perder a condição.' },
    { id: 'carencia-explicar', categoria: 'Carência', titulo: 'Explicar carência sem prometer',
      texto: '{nome}, sobre carência: os prazos dependem do tipo de contratação e são confirmados na análise da proposta — eu não confirmo aproveitamento antes dessa análise para não te passar informação errada. Assim que você me mandar os dados do plano atual, eu verifico o seu caso e te retorno com a resposta confirmada.' },
    { id: 'followup-sem-resposta', categoria: 'Follow-up', titulo: 'Sem resposta',
      texto: '{nome}, passando para saber se você conseguiu ver a simulação do {plano} ({valor}/mês) para {cidade}. Se o valor não couber agora, me fala o orçamento que eu vejo outra opção para você.' },
    { id: 'encerramento-respeitoso', categoria: 'Follow-up', titulo: 'Encerrar sem insistir',
      texto: '{nome}, se não for o momento, sem problema nenhum — encerro por aqui sem insistir. Quando quiser retomar a simulação do plano em {cidade}, é só me chamar neste número.' }
  ];
  // Preenche {nome} {cidade} {valor} {plano}; variavel sem dado sai
  // limpa (sem placeholder cru) e volta na lista de faltantes.
  function preencherVariaveis(texto, dados) {
    const faltantes = [];
    const saida = String(texto || '').replace(/\{(nome|cidade|valor|plano)\}/g, (trecho, chave) => {
      const valor = dados && dados[chave] ? String(dados[chave]).trim() : '';
      if (!valor) { faltantes.push(chave); return ''; }
      return valor;
    }).replace(/[ \t]{2,}/g, ' ').replace(/ ,/g, ',').replace(/^\s+/, '');
    return { texto: saida, faltantes: [...new Set(faltantes)] };
  }
  function dadosVariaveisLead(lead, extra) {
    const base = {
      nome: lead ? String(lead.nome || '').trim().split(' ')[0] : '',
      cidade: lead ? [lead.cidade, lead.uf].filter(Boolean).join('/') : '',
      valor: lead && lead.carteira && lead.carteira.valorMensal > 0
        ? moeda(lead.carteira.valorMensal) : '',
      plano: lead ? (lead.carteira?.planoAtual || lead.planoEscolhido || '') : ''
    };
    return { ...base, ...(extra || {}) };
  }

  // ================= 29) Link/QR por campanha =================
  const CODIGOS_CAMPANHA = ['SM1', 'OF1', 'LEAD1', 'SITE1', 'NT1', 'RMKT1', 'INDICACAO'];
  const MENSAGENS_CAMPANHA = {
    SM1: 'Quero uma simulação do plano Smart Up para mim/minha família.',
    OF1: 'Quero aproveitar a oferta do mês e receber uma simulação de plano de saúde.',
    LEAD1: 'Quero uma simulação de plano de saúde Hapvida NotreDame.',
    SITE1: 'Vim pelo site e quero uma simulação de plano de saúde.',
    NT1: 'Quero uma simulação de plano de saúde para começar o ano coberto.',
    RMKT1: 'Voltei para retomar a simulação do plano de saúde.',
    INDICACAO: 'Fui indicado(a) e quero uma simulação de plano de saúde.'
  };
  function codigoCampanhaValido(codigo) {
    return /^[A-Z0-9]{2,16}$/.test(String(codigo || '').toUpperCase().trim());
  }
  function mensagemCampanha(codigo, mensagem) {
    const cod = String(codigo || '').toUpperCase().trim();
    const texto = String(mensagem || MENSAGENS_CAMPANHA[cod] || MENSAGENS_CAMPANHA.LEAD1).trim();
    return cod ? `${cod} ${texto}` : texto;
  }
  function linkCampanha(codigo, mensagem) {
    return `https://wa.me/${WHATS_CONSULTOR}?text=${encodeURIComponent(mensagemCampanha(codigo, mensagem))}`;
  }

  // ================= 32) Catalogo de planos =================
  const CATALOGO = [
    {
      id: 'familia', titulo: 'Plano para a família', selo: 'Família',
      resumo: 'Cobertura completa para você e quem você ama, com rede própria Hapvida NotreDame.',
      itens: ['Consultas, exames, urgência e internação conforme o plano contratado',
        'Coparticipação total (mensalidade menor) ou parcial (só terapias)',
        'Clube de benefícios e TotalPass a partir de R$ 69,90/mês à parte, em qualquer plano'],
      texto: 'Plano de saúde para a família Hapvida NotreDame: cobertura completa conforme o plano contratado, coparticipação total ou parcial e clube de benefícios. Me passa a cidade e a idade de cada pessoa que eu monto a simulação com os valores certinhos.'
    },
    {
      id: 'mei', titulo: 'Plano MEI / empresa', selo: 'MEI e PME',
      resumo: 'Para MEI e empresas: condição empresarial costuma sair bem mais em conta que a individual.',
      itens: ['A partir de 1 vida no MEI/CNPJ, conforme a praça',
        'Empresarial SP/RJ com 75% OFF na 1ª mensalidade até 31/12/2026',
        'Sem CNPJ? O CAEPF gratuito da Receita pode substituir, conforme o perfil'],
      texto: 'Plano empresarial Hapvida NotreDame para MEI e empresas, a partir de 1 vida conforme a praça. Empresarial SP/RJ com 75% OFF na 1ª mensalidade até 31/12/2026. Me passa a cidade e as idades que eu monto a simulação.'
    },
    {
      id: 'como-funciona', titulo: 'Como funciona', selo: 'Passo a passo',
      resumo: 'Simulação rápida, sem compromisso, e acompanhamento até a carteirinha.',
      itens: ['1) Você me passa cidade e idades', '2) Eu mando a simulação com total e parcial explicadas',
        '3) Fechando, transfiro para a digitação do contrato e acompanho a implantação'],
      texto: 'Como funciona: você me passa a cidade e a idade de cada pessoa, eu mando a simulação com coparticipação total e parcial explicadas e, fechando, transfiro para a digitação do contrato acompanhando até a implantação. Sem compromisso para simular.'
    }
  ];
  function textoCatalogo(card, lead) {
    const nome = lead ? String(lead.nome || '').trim().split(' ')[0] : '';
    return `${nome ? nome + ', ' : ''}${card.texto}\n${CONSULTOR} · ${CARGO} · WhatsApp ${WHATS_ROTULO}`;
  }

  // ================= 30) Notas internas =================
  function ordenarNotas(notas) {
    return (Array.isArray(notas) ? notas.filter(n => n && n.texto) : [])
      .slice()
      .sort((a, b) => (b.fixada === true) - (a.fixada === true)
        || String(b.em || '').localeCompare(String(a.em || '')));
  }
  function novaNota(texto, autor, agora) {
    const limpo = String(texto || '').trim().replace(/\s+/g, ' ').slice(0, 2000);
    if (!limpo) return null;
    return {
      id: 'nota-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8),
      texto: limpo,
      autorId: autor?.uid || '', autorNome: autor?.nome || 'Equipe',
      em: agora || agoraIso(), fixada: false
    };
  }

  // ================= 31) Transferencia com resumo =================
  function resumoTransferencia(lead, contexto) {
    if (!lead) return '';
    const linhas = [];
    linhas.push(`Transferência de atendimento — ${lead.nome || 'Lead sem nome'}`);
    linhas.push(`Status: ${lead.status || 'Novo'}${lead.cidade ? ' · ' + [lead.cidade, lead.uf].filter(Boolean).join('/') : ''}`);
    const origem = lead.codigoOrigem || lead.campanha || lead.origem || '';
    if (origem) linhas.push(`Origem/campanha: ${origem}`);
    if (lead.paraQuem || lead.idades || lead.qtdVidas) {
      linhas.push(`Triagem: ${[lead.paraQuem, lead.idades ? 'idades ' + lead.idades : '',
        lead.qtdVidas ? lead.qtdVidas + ' vida(s)' : ''].filter(Boolean).join(' · ')}`);
    }
    if (lead.carteira?.planoAtual || lead.operadoraAtual) {
      linhas.push(`Plano atual: ${[lead.carteira?.operadora || lead.operadoraAtual,
        lead.carteira?.planoAtual].filter(Boolean).join(' · ')}`);
    }
    if (lead.dataRetorno || lead.followUpDate) {
      linhas.push(`Retorno combinado: ${lead.dataRetorno || lead.followUpDate}`);
    }
    if (lead.agendamento?.status === 'agendado') {
      linhas.push(`Agendamento: ${lead.agendamento.rotulo || lead.agendamento.inicioIso}`);
    }
    const fixadas = ordenarNotas(lead.notasInternas).filter(n => n.fixada).slice(0, 3);
    fixadas.forEach(n => linhas.push(`Nota fixada (${n.autorNome || 'equipe'}): ${n.texto}`));
    if (lead.obs) linhas.push(`Observação: ${String(lead.obs).slice(0, 400)}`);
    if (contexto) linhas.push(`Contexto de quem transfere: ${String(contexto).trim().slice(0, 800)}`);
    return linhas.join('\n');
  }
  function podeTransferir(papel) {
    // Item 37 (Etapa 4): permissao fina configurada pelo gerente
    // manda quando carregada; sem ela, vale o padrao por papel.
    if (window.crm360Equipe && typeof window.crm360Equipe.pode === 'function') {
      try { return window.crm360Equipe.pode('transferir'); } catch (_) { /* padrao */ }
    }
    return papel === 'gerente' || papel === 'supervisor';
  }

  // ================= Imagem do comparador / catalogo =================
  function quebrarTexto(ctx, texto, larguraMax) {
    const palavras = String(texto || '').split(/\s+/).filter(Boolean);
    const linhas = [];
    let atual = '';
    palavras.forEach(palavra => {
      const tentativa = atual ? atual + ' ' + palavra : palavra;
      if (ctx.measureText(tentativa).width <= larguraMax || !atual) atual = tentativa;
      else { linhas.push(atual); atual = palavra; }
    });
    if (atual) linhas.push(atual);
    return linhas;
  }
  function retanguloArredondado(ctx, x, y, largura, altura, raio) {
    ctx.beginPath();
    ctx.moveTo(x + raio, y);
    ctx.arcTo(x + largura, y, x + largura, y + altura, raio);
    ctx.arcTo(x + largura, y + altura, x, y + altura, raio);
    ctx.arcTo(x, y + altura, x, y, raio);
    ctx.arcTo(x, y, x + largura, y, raio);
    ctx.closePath();
  }
  // dados: {comp, clienteNome, referencia, validadeTexto}
  // logo: HTMLImageElement ja carregado (logo exato do repo) ou null.
  // Altura dinamica: uma linha por pessoa, nada cortado/sobreposto.
  function fonteQueCabe(ctx, texto, larguraMax, tamanho, peso) {
    let atual = tamanho;
    ctx.font = `${peso || 'bold'} ${atual}px sans-serif`;
    while (ctx.measureText(texto).width > larguraMax && atual > 20) {
      atual -= 2;
      ctx.font = `${peso || 'bold'} ${atual}px sans-serif`;
    }
    return atual;
  }
  function desenharComparadorCanvas(canvas, dados, logo) {
    const comp = dados.comp;
    // Pre-calcula a altura de cada card (pessoas/aviso/1a mensalidade).
    const medidas = comp.colunas.map(coluna => {
      if (!coluna.simulacao) return { altura: 232, linhasAviso: 2 };
      const pessoas = coluna.simulacao.linhas.length;
      const pessoasBottom = 134 + Math.max(0, pessoas - 1) * 36;
      const primeiraY = coluna.simulacao.desconto75 ? pessoasBottom + 44 : 0;
      const totaisY = (primeiraY || pessoasBottom) + 52;
      return { altura: totaisY + 34, pessoasBottom, primeiraY, totaisY };
    });
    const alturaCards = medidas.reduce((a, m) => a + m.altura, 0) + 24 * (medidas.length - 1);
    canvas.width = 1080;
    canvas.height = 344 + alturaCards + 176;
    const ctx = canvas.getContext('2d');
    const gradiente = ctx.createLinearGradient(0, 0, 1080, 320);
    gradiente.addColorStop(0, '#0f3355');
    gradiente.addColorStop(0.6, '#0b5cad');
    gradiente.addColorStop(1, '#067a5f');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = gradiente;
    ctx.fillRect(0, 0, 1080, 320);
    // Logo exato numa placa branca (nunca redesenhado).
    ctx.fillStyle = '#ffffff';
    retanguloArredondado(ctx, 56, 40, 430, 142, 24);
    ctx.fill();
    if (logo && logo.width) {
      const escala = Math.min(390 / logo.width, 116 / logo.height);
      const largura = logo.width * escala;
      const altura = logo.height * escala;
      ctx.drawImage(logo, 56 + (430 - largura) / 2, 40 + (142 - altura) / 2, largura, altura);
    } else {
      ctx.fillStyle = '#0f3355';
      ctx.font = 'bold 40px sans-serif';
      ctx.fillText('Hapvida NotreDame', 84, 126);
    }
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 54px sans-serif';
    ctx.fillText('Comparativo de planos', 56, 252);
    const subtitulo = [
      dados.clienteNome ? `Para ${dados.clienteNome}` : '',
      comp.pracaRotulo, comp.modalidadeRotulo,
      `${comp.idades.length} vida(s): ${comp.idades.join(', ')} anos`
    ].filter(Boolean).join(' · ');
    fonteQueCabe(ctx, subtitulo, 968, 30, 'normal');
    ctx.fillText(subtitulo, 56, 296);
    // Cards na ordem dele: Smart Up, Nosso Medico, Ambulatorial.
    let y = 344;
    comp.colunas.forEach((coluna, indice) => {
      const medida = medidas[indice];
      ctx.fillStyle = indice === 0 ? '#eaf3fd' : '#f4f7fa';
      ctx.strokeStyle = indice === 0 ? '#0b5cad' : '#c9d6e3';
      ctx.lineWidth = indice === 0 ? 4 : 2;
      retanguloArredondado(ctx, 56, y, 968, medida.altura, 28);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#0b5cad';
      ctx.font = 'bold 26px sans-serif';
      ctx.fillText(coluna.selo.toUpperCase(), 92, y + 46);
      ctx.fillStyle = '#0f3355';
      const titulo = coluna.simulacao
        ? `${coluna.rotulo} · ${coluna.acomodacaoRotulo}` : coluna.titulo;
      fonteQueCabe(ctx, titulo, coluna.simulacao?.desconto75 ? 560 : 896, 46, 'bold');
      ctx.fillText(titulo, 92, y + 100);
      if (!coluna.simulacao) {
        ctx.fillStyle = '#7c2d12';
        ctx.font = '30px sans-serif';
        quebrarTexto(ctx, coluna.aviso, 896).slice(0, 3)
          .forEach((linha, i) => ctx.fillText(linha, 92, y + 152 + i * 40));
      } else {
        const s = coluna.simulacao;
        if (s.desconto75) {
          ctx.fillStyle = '#e85d04';
          retanguloArredondado(ctx, 640, y + 22, 348, 52, 26);
          ctx.fill();
          ctx.fillStyle = '#ffffff';
          ctx.font = 'bold 27px sans-serif';
          const selo = '1ª mensalidade 75% OFF';
          ctx.fillText(selo, 640 + (348 - ctx.measureText(selo).width) / 2, y + 57);
        }
        ctx.font = '30px sans-serif';
        ctx.fillStyle = '#22384d';
        s.linhas.forEach((l, i) => {
          const linha = `${l.idade} anos: total ${moedaOuNao(l.total)} · parcial ${moedaOuNao(l.parcial)}`;
          fonteQueCabe(ctx, linha, 896, 30, 'normal');
          ctx.fillText(linha, 92, y + 142 + i * 36);
        });
        if (s.desconto75) {
          ctx.fillStyle = '#b84a10';
          const primeira = `1ª mensalidade: total ${moedaOuNao(s.totalOfertada ? s.primeiraTotal : null)} · parcial ${moedaOuNao(s.parcialOfertada ? s.primeiraParcial : null)}`;
          fonteQueCabe(ctx, primeira, 896, 29, 'bold');
          ctx.fillText(primeira, 92, y + medida.primeiraY + 8);
        }
        const totalTxt = `Total ${moedaOuNao(s.totalOfertada ? s.mensalTotal : null)}${s.totalOfertada ? '/mês' : ''}`;
        const parcialTxt = `Parcial ${moedaOuNao(s.parcialOfertada ? s.mensalParcial : null)}${s.parcialOfertada ? '/mês' : ''}`;
        ctx.fillStyle = '#0f3355';
        fonteQueCabe(ctx, totalTxt, 440, 38, 'bold');
        ctx.fillText(totalTxt, 92, y + medida.totaisY);
        ctx.fillStyle = '#067a5f';
        fonteQueCabe(ctx, parcialTxt, 440, 38, 'bold');
        ctx.fillText(parcialTxt, 1080 - 92 - ctx.measureText(parcialTxt).width, y + medida.totaisY);
      }
      y += medida.altura + 24;
    });
    // Rodape: consultor, cargo, WhatsApp e ressalvas.
    const rodapeY = y - 24 + 64;
    ctx.fillStyle = '#0f3355';
    const consultorTxt = `${CONSULTOR} · ${CARGO}`;
    fonteQueCabe(ctx, consultorTxt, 968, 38, 'bold');
    ctx.fillText(consultorTxt, 56, rodapeY);
    ctx.fillStyle = '#067a5f';
    ctx.font = 'bold 42px sans-serif';
    ctx.fillText(`WhatsApp ${WHATS_ROTULO}`, 56, rodapeY + 56);
    ctx.fillStyle = '#54687c';
    const refCurta = String(dados.referencia || 'vigente').split('(')[0].trim();
    const rodape = `Tabela ${refCurta} · valores e carências confirmados no fechamento`;
    fonteQueCabe(ctx, rodape, 968, 24, 'normal');
    ctx.fillText(rodape, 56, rodapeY + 98);
    return canvas;
  }
  function desenharCatalogoCanvas(canvas, card, logo) {
    canvas.width = 1080;
    canvas.height = 1080;
    const ctx = canvas.getContext('2d');
    const gradiente = ctx.createLinearGradient(0, 0, 1080, 1080);
    gradiente.addColorStop(0, '#0f3355');
    gradiente.addColorStop(0.65, '#0b5cad');
    gradiente.addColorStop(1, '#067a5f');
    ctx.fillStyle = gradiente;
    ctx.fillRect(0, 0, 1080, 1080);
    ctx.fillStyle = '#ffffff';
    retanguloArredondado(ctx, 64, 56, 460, 160, 24);
    ctx.fill();
    if (logo && logo.width) {
      const escala = Math.min(420 / logo.width, 132 / logo.height);
      const largura = logo.width * escala;
      const altura = logo.height * escala;
      ctx.drawImage(logo, 64 + (460 - largura) / 2, 56 + (160 - altura) / 2, largura, altura);
    }
    ctx.fillStyle = '#ffd9b8';
    ctx.font = 'bold 32px sans-serif';
    ctx.fillText(card.selo.toUpperCase(), 64, 300);
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 68px sans-serif';
    quebrarTexto(ctx, card.titulo, 940).slice(0, 2)
      .forEach((linha, i) => ctx.fillText(linha, 64, 376 + i * 76));
    ctx.font = '36px sans-serif';
    let y = 540;
    quebrarTexto(ctx, card.resumo, 940).slice(0, 3)
      .forEach(linha => { ctx.fillText(linha, 64, y); y += 48; });
    y += 26;
    ctx.font = '34px sans-serif';
    card.itens.forEach(item => {
      quebrarTexto(ctx, '• ' + item, 940).slice(0, 2)
        .forEach(linha => { ctx.fillText(linha, 64, y); y += 46; });
      y += 12;
    });
    ctx.font = 'bold 38px sans-serif';
    ctx.fillText(`${CONSULTOR} · ${CARGO}`, 64, 962);
    ctx.font = 'bold 44px sans-serif';
    ctx.fillText(`WhatsApp ${WHATS_ROTULO}`, 64, 1022);
    return canvas;
  }

  // ================= UI =================
  const estado = {
    hubMontado: false,
    leadId: '',
    comparador: null,
    referencia: '',
    imagemBlob: null,
    imagemUrl: '',
    respostas: null,
    linksHistorico: null,
    horariosPadrao: null,
    agendamentos: null,
    fichaLeadId: null,
    logoPromise: null
  };

  function calc() { return window.crmCalcCalDocs || null; }
  function carregarLogo() {
    if (!estado.logoPromise) {
      estado.logoPromise = new Promise(resolve => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => resolve(null);
        img.src = '/logo-nd-hv.svg';
      });
    }
    return estado.logoPromise;
  }
  async function gravarLead(id, campos) {
    const antes = leadPorId(id) ? { ...leadPorId(id) } : null;
    await window.db.collection('leads').doc(id).update(campos);
    const lead = leadPorId(id);
    if (lead) Object.assign(lead, campos);
    // Sinal qualificado CRM->Meta na transicao de etapa (consentimento
    // e payload minimo tratados em crm-meta-venda.js/servidor).
    if (antes) window.crmNotificarVendaMeta?.(antes, { ...antes, ...campos, id });
  }
  async function auditar(acao, detalhes) {
    try {
      if (typeof window.logAuditoria === 'function') await window.logAuditoria(acao, detalhes);
    } catch (_) {}
  }
  // Biblioteca/historico/horarios por usuario: configuracoes/{uid}_*
  // (regra existente), com copia local p/ nao travar sem rede.
  function configRef(sufixo) {
    if (!window.db || !window.currentUser?.uid) return null;
    return window.db.collection('configuracoes').doc(window.currentUser.uid + '_' + sufixo);
  }
  async function lerConfig(sufixo, campo, padrao) {
    try {
      const local = window.localStorage?.getItem('crm360-' + sufixo);
      const ref = configRef(sufixo);
      if (ref) {
        const snap = await ref.get();
        const dados = snap.exists ? snap.data() : null;
        if (dados && dados[campo] != null) return dados[campo];
      }
      if (local) return JSON.parse(local);
    } catch (_) {}
    return padrao;
  }
  async function gravarConfig(sufixo, campo, valor) {
    try { window.localStorage?.setItem('crm360-' + sufixo, JSON.stringify(valor)); } catch (_) {}
    const ref = configRef(sufixo);
    if (ref) {
      await ref.set({
        [campo]: valor, userId: window.currentUser.uid,
        updatedAt: agoraIso()
      }, { merge: true });
    }
  }
  async function apiAgendamento(op, opcoes) {
    const idToken = await window.currentUser.getIdToken();
    const resposta = await fetch('/api/agendamento?op=' + op, {
      method: opcoes?.method || 'GET',
      headers: {
        Authorization: 'Bearer ' + idToken,
        ...(opcoes?.body ? { 'Content-Type': 'application/json' } : {})
      },
      body: opcoes?.body ? JSON.stringify(opcoes.body) : undefined
    });
    const dados = await resposta.json().catch(() => ({}));
    if (!resposta.ok || !dados.ok) {
      throw new Error(dados.message || `Falha no agendamento (${resposta.status}).`);
    }
    return dados;
  }
  function opcoesLeads(selecionado) {
    return '<option value="">Sem lead (preencher na mão)</option>'
      + leads().slice(0, 300).map(l =>
        `<option value="${esc(l.id)}" ${l.id === selecionado ? 'selected' : ''}>${esc(l.nome || 'Sem nome')}${l.cidade ? ' · ' + esc(l.cidade) : ''} · ${esc(l.status || 'Novo')}</option>`).join('');
  }
  function leadSelecionadoHub() {
    return leadPorId(document.getElementById('crm360Lead')?.value || estado.leadId);
  }

  function montarHub() {
    const alvo = document.getElementById('crm360WhatsHub');
    if (!alvo || estado.hubMontado) return;
    estado.hubMontado = true;
    const pracas = calc()?.PRACAS || { sp: 'São Paulo/SP' };
    alvo.innerHTML = `
    <div class="crm360-hub-topo">
      <div>
        <h5 class="fw-bold mb-1"><i class="bi bi-whatsapp me-2"></i>Comparador e WhatsApp</h5>
        <p class="small text-muted mb-0">Comparador com imagem pronta, simulador de coparticipação, agendamento, respostas rápidas, links por campanha e catálogo. Nada é enviado automaticamente: você copia, baixa ou abre o WhatsApp e envia.</p>
      </div>
      <label class="crm360-campo">Lead da ficha (preenche nome/cidade/idades)
        <select class="form-select" id="crm360Lead">${opcoesLeads(estado.leadId)}</select></label>
    </div>

    <section class="card card-custom crm360-secao" aria-label="Comparador de planos">
      <h6 class="fw-bold"><i class="bi bi-columns-gap me-2"></i>23 · Comparador Smart Up × Nosso Médico × Ambulatorial</h6>
      <p class="small text-muted">Nessa ordem, total e parcial, por pessoa e total do mês. Só tabela real do cotador: praça/modalidade sem tabela mostra aviso, sem preço inventado. 75% OFF só empresarial SP/RJ até 31/12/2026.</p>
      <div class="crm360-grade-form">
        <label class="crm360-campo">Nome do cliente (sai na imagem)
          <input type="text" class="form-control" id="crm360ClienteNome" maxlength="80" placeholder="Ex.: Maria Silva"></label>
        <label class="crm360-campo">Modalidade
          <select class="form-select" id="crm360Modalidade">
            <option value="pf">Individual/Familiar (PF)</option>
            <option value="mei">Empresarial MEI</option>
            <option value="pj" selected>Demais empresas</option>
          </select></label>
        <label class="crm360-campo">Praça (tabela)
          <select class="form-select" id="crm360Regiao">
            ${Object.entries(pracas).map(([v, r]) => `<option value="${esc(v)}">${esc(r)}</option>`).join('')}
          </select></label>
        <label class="crm360-campo">Idades (separadas por vírgula)
          <input type="text" class="form-control" id="crm360Idades" inputmode="numeric" placeholder="Ex.: 34, 32, 5" value="34, 32"></label>
        <label class="crm360-campo">Acomodação preferida
          <select class="form-select" id="crm360Acomodacao">
            <option value="enfermaria" selected>Enfermaria</option>
            <option value="apartamento">Apartamento</option>
          </select></label>
      </div>
      <div class="d-flex gap-2 flex-wrap mt-3">
        <button type="button" class="btn btn-primary" data-acao="comparar"><i class="bi bi-calculator"></i> Comparar com a tabela real</button>
        <button type="button" class="btn btn-outline-secondary" data-acao="usar-cotador">Puxar da Calculadora</button>
      </div>
      <div id="crm360ComparadorResultado" class="mt-3" aria-live="polite"></div>
      <div id="crm360ComparadorImagem" class="mt-3"></div>
    </section>

    <section class="card card-custom crm360-secao" aria-label="Simulador de coparticipação">
      <h6 class="fw-bold"><i class="bi bi-receipt me-2"></i>24 · Simulador de coparticipação total × parcial</h6>
      <p class="small text-muted">Informe quantos procedimentos no mês. Sem o valor do procedimento, a conta usa o <strong>teto máximo</strong> da tabela. Carência/aproveitamento nunca é confirmado aqui.</p>
      <div class="crm360-grade-form">
        <label class="crm360-campo">Plano (do comparador)
          <select class="form-select" id="crm360CopartPlano">
            <option value="smart">Smart Up</option>
            <option value="nosso">Nosso Médico</option>
            <option value="ambulatorial">Ambulatorial</option>
          </select></label>
        ${ITENS_COPART.map(item => `
        <label class="crm360-campo">${esc(item.rotulo)} — qtd/mês
          <span class="crm360-dupla">
            <input type="number" class="form-control" min="0" max="200" value="0" inputmode="numeric"
              data-copart-qtd="${item.chave}" aria-label="Quantidade de ${esc(item.rotulo)}">
            <input type="number" class="form-control" min="0" step="0.01" placeholder="valor R$ (opcional)" inputmode="decimal"
              data-copart-valor="${item.chave}" aria-label="Valor do procedimento ${esc(item.rotulo)}">
          </span></label>`).join('')}
      </div>
      <button type="button" class="btn btn-primary mt-3" data-acao="simular-copart"><i class="bi bi-receipt"></i> Simular coparticipação</button>
      <div id="crm360CopartResultado" class="mt-3" aria-live="polite"></div>
    </section>

    <section class="card card-custom crm360-secao" aria-label="Link de agendamento">
      <h6 class="fw-bold"><i class="bi bi-calendar-check me-2"></i>27 · Link de agendamento</h6>
      <p class="small text-muted">Defina seus horários livres, escolha o lead acima e gere o link. O cliente escolhe/cancela/remarca pelo link (sem abrir o CRM) e o agendamento cai na ficha e na agenda com aviso.</p>
      <div class="crm360-grade-form">
        <label class="crm360-campo">Adicionar horário livre
          <span class="crm360-dupla">
            <input type="datetime-local" class="form-control" id="crm360HorarioNovo">
            <button type="button" class="btn btn-outline-primary" data-acao="horario-adicionar">Adicionar</button>
          </span></label>
        <div class="crm360-campo"><span>Horários definidos</span>
          <div id="crm360HorariosLista" class="crm360-chips"></div></div>
      </div>
      <div class="d-flex gap-2 flex-wrap mt-3">
        <button type="button" class="btn btn-outline-secondary" data-acao="horarios-salvar">Salvar como meus horários padrão</button>
        <button type="button" class="btn btn-primary" data-acao="agendamento-gerar"><i class="bi bi-link-45deg"></i> Gerar link para o lead escolhido</button>
        <button type="button" class="btn btn-outline-secondary" data-acao="agendamento-listar">Ver links gerados</button>
      </div>
      <div id="crm360AgendamentoResultado" class="mt-3" aria-live="polite"></div>
    </section>

    <section class="card card-custom crm360-secao" aria-label="Respostas rápidas">
      <h6 class="fw-bold"><i class="bi bi-chat-text me-2"></i>28 · Respostas rápidas</h6>
      <p class="small text-muted">Biblioteca editável, textos naturais sem saudação. Variáveis <code>{nome}</code> <code>{cidade}</code> <code>{valor}</code> <code>{plano}</code> preenchem da ficha do lead escolhido. Copiar e colar onde você atende.</p>
      <div class="crm360-grade-form">
        <label class="crm360-campo">Categoria
          <select class="form-select" id="crm360RespostaCategoria"><option value="">Todas</option></select></label>
        <label class="crm360-campo">Valor p/ {valor} (opcional, senão usa a ficha/comparador)
          <input type="text" class="form-control" id="crm360RespostaValor" placeholder="Ex.: R$ 375,49"></label>
        <label class="crm360-campo">Plano p/ {plano} (opcional)
          <input type="text" class="form-control" id="crm360RespostaPlano" placeholder="Ex.: Smart Up"></label>
      </div>
      <div id="crm360RespostasLista" class="mt-3"></div>
      <details class="crm360-detalhes mt-3">
        <summary><strong>Editar biblioteca</strong> <span class="small text-muted">(vale só para o seu usuário)</span></summary>
        <div class="crm360-grade-form mt-2">
          <label class="crm360-campo">Título<input type="text" class="form-control" id="crm360RespostaTitulo" maxlength="80"></label>
          <label class="crm360-campo">Categoria<input type="text" class="form-control" id="crm360RespostaCatNova" maxlength="40" placeholder="Objeção, Documentos…"></label>
        </div>
        <label class="crm360-campo mt-2">Texto (use {nome} {cidade} {valor} {plano}, sem saudação)
          <textarea class="form-control" id="crm360RespostaTexto" rows="3" maxlength="1200"></textarea></label>
        <input type="hidden" id="crm360RespostaId">
        <div class="d-flex gap-2 flex-wrap mt-2">
          <button type="button" class="btn btn-primary btn-sm" data-acao="resposta-salvar">Salvar resposta</button>
          <button type="button" class="btn btn-outline-secondary btn-sm" data-acao="resposta-limpar">Limpar</button>
          <button type="button" class="btn btn-outline-warning btn-sm" data-acao="resposta-restaurar">Restaurar padrões</button>
        </div>
      </details>
    </section>

    <section class="card card-custom crm360-secao" aria-label="Link e QR por campanha">
      <h6 class="fw-bold"><i class="bi bi-qr-code me-2"></i>29 · Link/QR WhatsApp por campanha</h6>
      <p class="small text-muted">Link wa.me do ${WHATS_ROTULO} com mensagem pronta e o código no início, para a origem cair certa na triagem.</p>
      <div class="crm360-grade-form">
        <label class="crm360-campo">Campanha
          <select class="form-select" id="crm360CampanhaCodigo">
            ${CODIGOS_CAMPANHA.map(c => `<option value="${c}">${c}</option>`).join('')}
            <option value="__outro">Outro código…</option>
          </select></label>
        <label class="crm360-campo" id="crm360CampanhaOutroWrap" hidden>Código personalizado
          <input type="text" class="form-control" id="crm360CampanhaOutro" maxlength="16" placeholder="Ex.: CALC1"></label>
        <label class="crm360-campo crm360-campo-largo">Mensagem pronta (o código entra no início)
          <input type="text" class="form-control" id="crm360CampanhaMensagem" maxlength="240"></label>
      </div>
      <div class="d-flex gap-2 flex-wrap mt-3">
        <button type="button" class="btn btn-primary" data-acao="campanha-gerar"><i class="bi bi-qr-code"></i> Gerar link e QR</button>
      </div>
      <div id="crm360CampanhaResultado" class="mt-3" aria-live="polite"></div>
      <h6 class="fw-bold mt-4">Histórico de links gerados</h6>
      <div id="crm360CampanhaHistorico"></div>
    </section>

    <section class="card card-custom crm360-secao" aria-label="Catálogo de planos">
      <h6 class="fw-bold"><i class="bi bi-collection me-2"></i>32 · Catálogo de planos</h6>
      <p class="small text-muted">Cards Família, MEI e Como funciona. Copie o texto, baixe o card ou abra o WhatsApp do lead com o texto pronto — o envio é sempre seu clique.</p>
      <div class="crm360-catalogo-grade">
        ${CATALOGO.map(card => `
        <article class="crm360-catalogo-card">
          <span class="badge bg-primary">${esc(card.selo)}</span>
          <h6 class="fw-bold mt-2">${esc(card.titulo)}</h6>
          <p class="small">${esc(card.resumo)}</p>
          <ul class="small">${card.itens.map(i => `<li>${esc(i)}</li>`).join('')}</ul>
          <div class="d-flex gap-2 flex-wrap">
            <button type="button" class="btn btn-outline-primary btn-sm" data-catalogo-copiar="${card.id}"><i class="bi bi-clipboard"></i> Copiar texto</button>
            <button type="button" class="btn btn-outline-secondary btn-sm" data-catalogo-baixar="${card.id}"><i class="bi bi-image"></i> Baixar card</button>
            <button type="button" class="btn btn-success btn-sm" data-catalogo-whats="${card.id}"><i class="bi bi-whatsapp"></i> Abrir WhatsApp do lead</button>
          </div>
        </article>`).join('')}
      </div>
    </section>`;
    alvo.addEventListener('click', evento => {
      const botao = evento.target.closest('[data-acao],[data-catalogo-copiar],[data-catalogo-baixar],[data-catalogo-whats]');
      if (!botao) return;
      const acao = botao.getAttribute('data-acao');
      if (acao) { acoesHub(acao, botao); return; }
      const cardId = botao.getAttribute('data-catalogo-copiar')
        || botao.getAttribute('data-catalogo-baixar')
        || botao.getAttribute('data-catalogo-whats');
      const card = CATALOGO.find(c => c.id === cardId);
      if (!card) return;
      if (botao.hasAttribute('data-catalogo-copiar')) {
        copiarTexto(textoCatalogo(card, leadSelecionadoHub()), 'Texto do card');
      } else if (botao.hasAttribute('data-catalogo-baixar')) {
        baixarCardCatalogo(card);
      } else {
        const lead = leadSelecionadoHub();
        const link = linkWaCliente(lead, textoCatalogo(card, lead));
        if (!link) { toast('Escolha um lead com WhatsApp válido na ficha para abrir a conversa.', 'warning'); return; }
        window.open(link, '_blank', 'noopener');
      }
    });
    alvo.addEventListener('change', evento => {
      if (evento.target.id === 'crm360Lead') {
        estado.leadId = evento.target.value;
        preencherDoLead(leadPorId(estado.leadId));
        renderRespostas();
      }
      if (evento.target.id === 'crm360RespostaCategoria') renderRespostas();
      if (evento.target.id === 'crm360CampanhaCodigo') {
        const codigo = evento.target.value;
        document.getElementById('crm360CampanhaOutroWrap').hidden = codigo !== '__outro';
        if (codigo !== '__outro') {
          document.getElementById('crm360CampanhaMensagem').value = MENSAGENS_CAMPANHA[codigo] || '';
        }
      }
    });
    document.getElementById('crm360CampanhaMensagem').value = MENSAGENS_CAMPANHA.SM1;
    if (estado.leadId) preencherDoLead(leadPorId(estado.leadId));
    carregarBiblioteca();
    carregarHistoricoLinks();
    carregarHorariosPadrao();
  }

  function preencherDoLead(lead) {
    if (!lead) return;
    const nome = document.getElementById('crm360ClienteNome');
    if (nome && lead.nome) nome.value = lead.nome;
    const idades = document.getElementById('crm360Idades');
    const idadesLead = String(lead.idades || '').match(/\d{1,3}/g);
    if (idades && idadesLead?.length) idades.value = idadesLead.join(', ');
    const modalidade = document.getElementById('crm360Modalidade');
    if (modalidade && lead.paraQuem) {
      modalidade.value = /empresa/i.test(lead.paraQuem) ? 'pj' : 'pf';
    }
    const regiao = document.getElementById('crm360Regiao');
    const mapa = calc()?.mapearCidadeComercializacao?.(lead.cidade || '');
    if (regiao && mapa?.praca && [...regiao.options].some(o => o.value === mapa.praca)) {
      regiao.value = mapa.praca;
    }
  }
  function puxarDaCalculadora() {
    const regiao = document.getElementById('calcRegiao')?.value;
    const modalidade = document.getElementById('calcModalidade')?.value;
    const idades = document.getElementById('calcIdades')?.value;
    const nome = document.getElementById('calcClienteNome')?.value;
    if (regiao) document.getElementById('crm360Regiao').value = regiao;
    if (modalidade) document.getElementById('crm360Modalidade').value = modalidade;
    if (idades) document.getElementById('crm360Idades').value = idades.split(',').join(', ');
    if (nome) document.getElementById('crm360ClienteNome').value = nome;
    toast('Dados da Calculadora puxados para o comparador.', 'success');
  }

  async function comparar() {
    const resultado = document.getElementById('crm360ComparadorResultado');
    const imagemArea = document.getElementById('crm360ComparadorImagem');
    if (!calc()?.carregarPrecos) {
      resultado.innerHTML = '<div class="alert alert-warning">Cotador ainda carregando. Tente de novo em instantes.</div>';
      return;
    }
    const idades = document.getElementById('crm360Idades').value
      .split(/[,;\s]+/).filter(Boolean).map(Number).filter(Number.isFinite);
    if (!idades.length) {
      resultado.innerHTML = '<div class="alert alert-warning">Informe ao menos uma idade para comparar.</div>';
      return;
    }
    resultado.innerHTML = '<p class="small text-muted">Consultando a tabela real…</p>';
    try {
      const tabela = await calc().carregarPrecos();
      estado.referencia = tabela.referenceDate || '';
      const comp = montarComparador(tabela.prices, {
        modalidade: document.getElementById('crm360Modalidade').value,
        regiao: document.getElementById('crm360Regiao').value,
        idades,
        acomodacao: document.getElementById('crm360Acomodacao').value,
        campanha: tabela.campanha
      }, calc());
      estado.comparador = comp;
      resultado.innerHTML = `
        <div class="crm360-comparador-grade">
          ${comp.colunas.map((coluna, indice) => `
          <article class="crm360-comparador-card ${indice === 0 ? 'destaque' : ''}">
            <span class="badge ${indice === 0 ? 'bg-primary' : 'bg-secondary'}">${esc(coluna.selo)}</span>
            <h6 class="fw-bold mt-2">${esc(coluna.simulacao ? coluna.rotulo + ' · ' + coluna.acomodacaoRotulo : coluna.titulo)}</h6>
            ${coluna.simulacao ? `
              ${coluna.simulacao.desconto75 ? '<span class="badge bg-warning text-dark">1ª mensalidade 75% OFF</span>' : ''}
              <ul class="small crm360-pessoas">
                ${coluna.simulacao.linhas.map(l => `<li>${l.idade} anos: total <strong>${moedaOuNao(l.total)}</strong> · parcial <strong>${moedaOuNao(l.parcial)}</strong></li>`).join('')}
              </ul>
              <p class="mb-1">Coparticipação total<br><strong class="crm360-valor">${moedaOuNao(coluna.simulacao.totalOfertada ? coluna.simulacao.mensalTotal : null)}${coluna.simulacao.totalOfertada ? '/mês' : ''}</strong></p>
              <p class="mb-1">Coparticipação parcial<br><strong class="crm360-valor parcial">${moedaOuNao(coluna.simulacao.parcialOfertada ? coluna.simulacao.mensalParcial : null)}${coluna.simulacao.parcialOfertada ? '/mês' : ''}</strong></p>
              ${coluna.simulacao.desconto75 ? `<p class="small fw-bold text-warning-emphasis">1ª com 75% OFF: total ${moedaOuNao(coluna.simulacao.totalOfertada ? coluna.simulacao.primeiraTotal : null)} · parcial ${moedaOuNao(coluna.simulacao.parcialOfertada ? coluna.simulacao.primeiraParcial : null)}</p>` : ''}
              ${coluna.simulacao.descontoFamiliaPct ? `<p class="small text-muted">Já com desconto família de ${coluna.simulacao.descontoFamiliaPct}% (PF 2+ vidas).</p>` : ''}
            ` : `<p class="small text-warning-emphasis"><i class="bi bi-exclamation-triangle-fill"></i> ${esc(coluna.aviso)}</p>`}
          </article>`).join('')}
        </div>
        <p class="small text-muted mt-2">Tabela ref. ${esc(estado.referencia || 'vigente')} · ${esc(comp.pracaRotulo)} · ${esc(comp.modalidadeRotulo)}. Valores confirmados na contratação.</p>
        <div class="d-flex gap-2 flex-wrap">
          <button type="button" class="btn btn-success" data-acao="comparador-imagem"><i class="bi bi-image"></i> Gerar imagem p/ WhatsApp</button>
          <button type="button" class="btn btn-outline-primary" data-acao="comparador-copiar"><i class="bi bi-clipboard"></i> Copiar texto do comparativo</button>
        </div>`;
      imagemArea.innerHTML = '';
      estado.imagemBlob = null;
      renderRespostas();
    } catch (erro) {
      resultado.innerHTML = `<div class="alert alert-warning">Não consegui carregar a tabela de preços (${esc(erro.message || erro)}). Sem tabela, não mostro preço.</div>`;
    }
  }

  async function gerarImagemComparador() {
    if (!estado.comparador) { toast('Compare primeiro para gerar a imagem.', 'warning'); return; }
    const area = document.getElementById('crm360ComparadorImagem');
    const logo = await carregarLogo();
    const canvas = document.createElement('canvas');
    desenharComparadorCanvas(canvas, {
      comp: estado.comparador,
      clienteNome: document.getElementById('crm360ClienteNome').value.trim(),
      referencia: estado.referencia
    }, logo);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
    if (!blob) { toast('Não consegui gerar a imagem neste aparelho.', 'danger'); return; }
    estado.imagemBlob = blob;
    if (estado.imagemUrl) URL.revokeObjectURL(estado.imagemUrl);
    estado.imagemUrl = URL.createObjectURL(blob);
    area.innerHTML = `
      <h6 class="fw-bold">Imagem pronta para WhatsApp</h6>
      <img src="${estado.imagemUrl}" alt="Comparativo de planos pronto para enviar no WhatsApp" class="crm360-imagem-preview">
      <div class="d-flex gap-2 flex-wrap mt-2">
        <button type="button" class="btn btn-primary" data-acao="imagem-baixar"><i class="bi bi-download"></i> Baixar imagem</button>
        <button type="button" class="btn btn-success" data-acao="imagem-compartilhar"><i class="bi bi-share"></i> Compartilhar imagem</button>
      </div>
      <p class="small text-muted mt-1">Confira os valores na imagem antes de enviar. Nada é enviado automaticamente.</p>`;
    area.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }
  function nomeArquivoImagem() {
    const nome = norm(document.getElementById('crm360ClienteNome')?.value || '')
      .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    return `comparativo-hapvida${nome ? '-' + nome : ''}.png`;
  }
  async function compartilharImagem() {
    if (!estado.imagemBlob) return;
    const arquivo = new File([estado.imagemBlob], nomeArquivoImagem(), { type: 'image/png' });
    if (navigator.canShare && navigator.canShare({ files: [arquivo] })) {
      try {
        await navigator.share({ files: [arquivo], title: 'Comparativo Hapvida NotreDame' });
        return;
      } catch (_) { /* cancelou: cai p/ baixar */ }
    }
    baixarBlob(estado.imagemBlob, nomeArquivoImagem());
    toast('Compartilhamento direto não disponível aqui: imagem baixada para você anexar no WhatsApp.', 'info');
  }
  function baixarBlob(blob, nome) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = nome;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }
  async function baixarCardCatalogo(card) {
    const logo = await carregarLogo();
    const canvas = document.createElement('canvas');
    desenharCatalogoCanvas(canvas, card, logo);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
    if (blob) baixarBlob(blob, `catalogo-${card.id}-hapvida.png`);
  }

  function simularCopartUI() {
    const area = document.getElementById('crm360CopartResultado');
    const chave = document.getElementById('crm360CopartPlano').value;
    const coluna = estado.comparador?.colunas.find(c => c.chave === chave);
    if (!coluna?.simulacao) {
      area.innerHTML = '<div class="alert alert-warning">Compare primeiro (item 23) e escolha um plano com tabela para simular a coparticipação.</div>';
      return;
    }
    const cop = calc().coparticipacaoPlano(coluna.simulacao);
    const uso = {};
    ITENS_COPART.forEach(item => {
      uso[item.chave] = {
        qtd: document.querySelector(`[data-copart-qtd="${item.chave}"]`)?.value,
        valor: document.querySelector(`[data-copart-valor="${item.chave}"]`)?.value
      };
    });
    const resultado = simularCopart(cop, uso, {
      total: coluna.simulacao.totalOfertada ? coluna.simulacao.mensalTotal : null,
      parcial: coluna.simulacao.parcialOfertada ? coluna.simulacao.mensalParcial : null
    });
    if (resultado.erro) {
      area.innerHTML = `<div class="alert alert-warning">${esc(resultado.erro)}</div>`;
      return;
    }
    area.innerHTML = `
      <p class="small text-muted">${esc(coluna.rotulo)} · ${esc(coluna.acomodacaoRotulo)}${resultado.usandoTeto ? ' · conta pelo <strong>teto máximo</strong> onde o valor do procedimento não foi informado' : ''}${resultado.semDado ? ' · algum item sem regra na tabela ficou fora da conta' : ''}</p>
      <div class="table-responsive"><table class="table table-sm align-middle">
        <thead><tr><th>Procedimento</th><th>Qtd</th><th>Regra total</th><th>Copart. total</th><th>Regra parcial</th><th>Copart. parcial</th></tr></thead>
        <tbody>${resultado.linhas.filter(l => l.qtd > 0).map(l => `
          <tr><td>${esc(l.rotulo)}</td><td>${l.qtd}</td>
          <td class="small">${esc(l.regraTotal)}</td><td>${l.total == null ? 'sem dado' : moeda(l.total)}</td>
          <td class="small">${esc(l.regraParcial)}</td><td>${l.parcial == null ? 'sem dado' : moeda(l.parcial)}</td></tr>`).join('')
          || '<tr><td colspan="6" class="text-muted">Informe ao menos um procedimento.</td></tr>'}
        </tbody></table></div>
      <div class="crm360-comparador-grade">
        <article class="crm360-comparador-card"><h6 class="fw-bold">Coparticipação total</h6>
          <p class="mb-1">Copart. do mês: <strong>${moeda(resultado.copartTotal)}</strong></p>
          <p class="mb-0">Mensalidade + copart.: <strong class="crm360-valor">${moedaOuNao(resultado.custoMesTotal)}</strong></p></article>
        <article class="crm360-comparador-card destaque"><h6 class="fw-bold">Coparticipação parcial</h6>
          <p class="mb-1">Copart. do mês: <strong>${moeda(resultado.copartParcial)}</strong></p>
          <p class="mb-0">Mensalidade + copart.: <strong class="crm360-valor parcial">${moedaOuNao(resultado.custoMesParcial)}</strong></p></article>
      </div>
      <p class="small text-muted mt-2">Estimativa com os tetos da tabela deste plano. Cobrança só quando usa. Carência/aproveitamento: confirmar no fechamento, nunca presumido aqui.</p>`;
  }

  // ----- 27 agendamento (hub) -----
  function horariosDaTela() {
    return [...document.querySelectorAll('#crm360HorariosLista [data-horario-iso]')]
      .map(el => el.getAttribute('data-horario-iso'));
  }
  function renderHorarios(horarios) {
    const lista = document.getElementById('crm360HorariosLista');
    if (!lista) return;
    const ordenados = [...new Set(horarios || [])].sort();
    lista.innerHTML = ordenados.length ? ordenados.map(iso => {
      const rotulo = new Date(iso).toLocaleString('pt-BR', {
        weekday: 'short', day: '2-digit', month: '2-digit',
        hour: '2-digit', minute: '2-digit'
      });
      return `<span class="crm360-chip" data-horario-iso="${esc(iso)}">${esc(rotulo)}
        <button type="button" data-horario-remover="${esc(iso)}" aria-label="Remover horário ${esc(rotulo)}">×</button></span>`;
    }).join('') : '<span class="small text-muted">Nenhum horário definido ainda.</span>';
    lista.querySelectorAll('[data-horario-remover]').forEach(botao => {
      botao.addEventListener('click', () => {
        renderHorarios(horariosDaTela().filter(iso => iso !== botao.getAttribute('data-horario-remover')));
      });
    });
  }
  async function carregarHorariosPadrao() {
    estado.horariosPadrao = await lerConfig('agendamento_horarios', 'horarios', []);
    const futuros = (estado.horariosPadrao || []).filter(iso => new Date(iso).getTime() > Date.now());
    renderHorarios(futuros);
  }
  async function gerarLinkAgendamento() {
    const area = document.getElementById('crm360AgendamentoResultado');
    const lead = leadSelecionadoHub();
    if (!lead) {
      area.innerHTML = '<div class="alert alert-warning">Escolha o lead no topo da página para gerar o link dele.</div>';
      return;
    }
    const horarios = horariosDaTela();
    if (!horarios.length) {
      area.innerHTML = '<div class="alert alert-warning">Defina ao menos um horário livre.</div>';
      return;
    }
    area.innerHTML = '<p class="small text-muted">Gerando link…</p>';
    try {
      const dados = await apiAgendamento('criar', {
        method: 'POST', body: { leadId: lead.id, horarios }
      });
      const ag = dados.agendamento;
      const texto = `${String(lead.nome || '').trim().split(' ')[0]}, escolhe o melhor horário para a gente conversar sobre o plano: ${ag.link}`;
      const wa = linkWaCliente(lead, texto);
      area.innerHTML = `
        <div class="alert alert-success">Link gerado para <strong>${esc(lead.nome || 'lead')}</strong> com ${ag.horarios.length} horário(s). Quando o cliente escolher, cai na ficha e na agenda.</div>
        <p class="crm360-link-quebra"><a href="${esc(ag.link)}" target="_blank" rel="noopener">${esc(ag.link)}</a></p>
        <div class="d-flex gap-2 flex-wrap">
          <button type="button" class="btn btn-outline-primary btn-sm" data-ag-copiar="${esc(ag.link)}"><i class="bi bi-clipboard"></i> Copiar link</button>
          <button type="button" class="btn btn-outline-primary btn-sm" data-ag-copiar="${esc(texto)}"><i class="bi bi-chat-text"></i> Copiar texto pronto</button>
          ${wa ? `<a class="btn btn-success btn-sm" href="${esc(wa)}" target="_blank" rel="noopener"><i class="bi bi-whatsapp"></i> Abrir WhatsApp do lead</a>` : ''}
        </div>`;
      ligarCopiasAgendamento(area);
      await auditar('AGENDAMENTO_LINK_CRIADO', { leadId: lead.id, horarios: ag.horarios.length });
    } catch (erro) {
      area.innerHTML = `<div class="alert alert-warning">${esc(erro.message || erro)}</div>`;
    }
  }
  function ligarCopiasAgendamento(area) {
    area.querySelectorAll('[data-ag-copiar]').forEach(botao => {
      botao.addEventListener('click', () => copiarTexto(botao.getAttribute('data-ag-copiar'), 'Link/texto'));
    });
  }
  async function listarAgendamentos() {
    const area = document.getElementById('crm360AgendamentoResultado');
    area.innerHTML = '<p class="small text-muted">Buscando links gerados…</p>';
    try {
      const dados = await apiAgendamento('listar');
      estado.agendamentos = dados.agendamentos;
      area.innerHTML = dados.agendamentos.length ? `
        <div class="table-responsive"><table class="table table-sm align-middle">
          <thead><tr><th>Cliente</th><th>Status</th><th>Horário escolhido</th><th>Criado</th><th>Link</th></tr></thead>
          <tbody>${dados.agendamentos.map(ag => `
            <tr><td>${esc(ag.primeiroNome || '—')}</td>
            <td><span class="badge ${ag.status === 'agendado' ? 'bg-success' : ag.status === 'cancelado' ? 'bg-danger' : 'bg-secondary'}">${esc(ag.status)}</span></td>
            <td>${esc(ag.escolhidoRotulo || '—')}</td>
            <td class="small">${esc(dataHoraCurta(ag.criadoEm))}</td>
            <td><button type="button" class="btn btn-outline-primary btn-sm" data-ag-copiar="${esc(ag.link)}">Copiar</button></td></tr>`).join('')}
          </tbody></table></div>`
        : '<p class="small text-muted">Nenhum link de agendamento gerado ainda no seu escopo.</p>';
      ligarCopiasAgendamento(area);
    } catch (erro) {
      area.innerHTML = `<div class="alert alert-warning">${esc(erro.message || erro)}</div>`;
    }
  }

  // ----- 28 respostas (hub) -----
  async function carregarBiblioteca() {
    estado.respostas = await lerConfig('respostas_rapidas', 'respostas', null)
      || RESPOSTAS_PADRAO.map(r => ({ ...r }));
    renderRespostas();
  }
  function variaveisAtuais() {
    const lead = leadSelecionadoHub();
    const colunaSmart = estado.comparador?.colunas.find(c => c.simulacao);
    const valorManual = document.getElementById('crm360RespostaValor')?.value.trim();
    const planoManual = document.getElementById('crm360RespostaPlano')?.value.trim();
    return dadosVariaveisLead(lead, {
      ...(valorManual ? { valor: valorManual }
        : colunaSmart ? { valor: moeda(colunaSmart.simulacao.totalOfertada
          ? colunaSmart.simulacao.mensalTotal : colunaSmart.simulacao.mensalParcial) } : {}),
      ...(planoManual ? { plano: planoManual }
        : colunaSmart ? { plano: colunaSmart.rotulo } : {})
    });
  }
  function renderRespostas() {
    const lista = document.getElementById('crm360RespostasLista');
    if (!lista || !estado.respostas) return;
    const selectCat = document.getElementById('crm360RespostaCategoria');
    const categorias = [...new Set(estado.respostas.map(r => r.categoria))];
    const categoriaAtual = selectCat.value;
    selectCat.innerHTML = '<option value="">Todas</option>'
      + categorias.map(c => `<option value="${esc(c)}" ${c === categoriaAtual ? 'selected' : ''}>${esc(c)}</option>`).join('');
    const variaveis = variaveisAtuais();
    const lead = leadSelecionadoHub();
    const filtradas = estado.respostas
      .filter(r => !categoriaAtual || r.categoria === categoriaAtual);
    lista.innerHTML = filtradas.length ? filtradas.map(resposta => {
      const preenchida = preencherVariaveis(resposta.texto, variaveis);
      const wa = linkWaCliente(lead, preenchida.texto);
      return `<article class="crm360-resposta">
        <div class="crm360-resposta-topo">
          <strong>${esc(resposta.titulo)}</strong>
          <span class="badge bg-secondary">${esc(resposta.categoria)}</span>
        </div>
        <p class="crm360-resposta-texto">${esc(preenchida.texto)}</p>
        ${preenchida.faltantes.length ? `<p class="small text-warning-emphasis">Falta preencher: ${preenchida.faltantes.map(f => '{' + f + '}').join(' ')} — escolha o lead ou informe valor/plano acima.</p>` : ''}
        <div class="d-flex gap-2 flex-wrap">
          <button type="button" class="btn btn-outline-primary btn-sm" data-resposta-copiar="${esc(resposta.id)}"><i class="bi bi-clipboard"></i> Copiar p/ WhatsApp</button>
          ${wa ? `<a class="btn btn-success btn-sm" href="${esc(wa)}" target="_blank" rel="noopener"><i class="bi bi-whatsapp"></i> Abrir no WhatsApp do lead</a>` : ''}
          <button type="button" class="btn btn-outline-secondary btn-sm" data-resposta-editar="${esc(resposta.id)}">Editar</button>
          <button type="button" class="btn btn-outline-danger btn-sm" data-resposta-excluir="${esc(resposta.id)}">Excluir</button>
        </div>
      </article>`;
    }).join('') : '<p class="small text-muted">Nenhuma resposta nesta categoria.</p>';
    lista.querySelectorAll('[data-resposta-copiar]').forEach(botao => {
      botao.addEventListener('click', () => {
        const resposta = estado.respostas.find(r => r.id === botao.getAttribute('data-resposta-copiar'));
        if (resposta) copiarTexto(preencherVariaveis(resposta.texto, variaveisAtuais()).texto, 'Resposta');
      });
    });
    lista.querySelectorAll('[data-resposta-editar]').forEach(botao => {
      botao.addEventListener('click', () => {
        const resposta = estado.respostas.find(r => r.id === botao.getAttribute('data-resposta-editar'));
        if (!resposta) return;
        document.getElementById('crm360RespostaId').value = resposta.id;
        document.getElementById('crm360RespostaTitulo').value = resposta.titulo;
        document.getElementById('crm360RespostaCatNova').value = resposta.categoria;
        document.getElementById('crm360RespostaTexto').value = resposta.texto;
        document.getElementById('crm360RespostaTitulo').focus();
      });
    });
    lista.querySelectorAll('[data-resposta-excluir]').forEach(botao => {
      botao.addEventListener('click', async () => {
        estado.respostas = estado.respostas
          .filter(r => r.id !== botao.getAttribute('data-resposta-excluir'));
        await gravarConfig('respostas_rapidas', 'respostas', estado.respostas);
        renderRespostas();
        toast('Resposta excluída da sua biblioteca.', 'success');
      });
    });
  }
  async function salvarResposta() {
    const titulo = document.getElementById('crm360RespostaTitulo').value.trim();
    const categoria = document.getElementById('crm360RespostaCatNova').value.trim() || 'Geral';
    const texto = document.getElementById('crm360RespostaTexto').value.trim();
    const id = document.getElementById('crm360RespostaId').value;
    if (!titulo || !texto) { toast('Preencha título e texto da resposta.', 'warning'); return; }
    if (id) {
      estado.respostas = estado.respostas.map(r =>
        r.id === id ? { ...r, titulo, categoria, texto } : r);
    } else {
      estado.respostas = [...estado.respostas, {
        id: 'resp-' + Date.now().toString(36), titulo, categoria, texto
      }];
    }
    await gravarConfig('respostas_rapidas', 'respostas', estado.respostas);
    limparEditorResposta();
    renderRespostas();
    toast('Resposta salva na sua biblioteca.', 'success');
  }
  function limparEditorResposta() {
    ['crm360RespostaId', 'crm360RespostaTitulo', 'crm360RespostaCatNova', 'crm360RespostaTexto']
      .forEach(id => { const el = document.getElementById(id); if (el) el.value = ''; });
  }

  // ----- 29 campanha (hub) -----
  async function carregarHistoricoLinks() {
    estado.linksHistorico = await lerConfig('links_whatsapp', 'links', []);
    renderHistoricoLinks();
  }
  function renderHistoricoLinks() {
    const area = document.getElementById('crm360CampanhaHistorico');
    if (!area) return;
    const lista = estado.linksHistorico || [];
    area.innerHTML = lista.length ? `
      <div class="table-responsive"><table class="table table-sm align-middle">
        <thead><tr><th>Código</th><th>Mensagem</th><th>Gerado</th><th></th></tr></thead>
        <tbody>${lista.slice(0, 30).map(item => `
          <tr><td><span class="badge bg-primary">${esc(item.codigo)}</span></td>
          <td class="small">${esc(item.mensagem)}</td>
          <td class="small">${esc(dataHoraCurta(item.em))}</td>
          <td><button type="button" class="btn btn-outline-primary btn-sm" data-link-copiar="${esc(item.link)}">Copiar link</button></td></tr>`).join('')}
        </tbody></table></div>`
      : '<p class="small text-muted">Nenhum link gerado ainda.</p>';
    area.querySelectorAll('[data-link-copiar]').forEach(botao => {
      botao.addEventListener('click', () => copiarTexto(botao.getAttribute('data-link-copiar'), 'Link'));
    });
  }
  function qrSvg(link) {
    try {
      const qr = window.qrcode(0, 'M');
      qr.addData(link);
      qr.make();
      return { svg: qr.createSvgTag({ cellSize: 6, margin: 12, scalable: true }), qr };
    } catch (_) { return { svg: '', qr: null }; }
  }
  async function gerarCampanha() {
    const area = document.getElementById('crm360CampanhaResultado');
    const select = document.getElementById('crm360CampanhaCodigo').value;
    const codigo = select === '__outro'
      ? document.getElementById('crm360CampanhaOutro').value.toUpperCase().trim()
      : select;
    if (!codigoCampanhaValido(codigo)) {
      area.innerHTML = '<div class="alert alert-warning">Código inválido: use letras/números, de 2 a 16 caracteres (ex.: CALC1).</div>';
      return;
    }
    const mensagem = document.getElementById('crm360CampanhaMensagem').value.trim()
      || MENSAGENS_CAMPANHA[codigo] || MENSAGENS_CAMPANHA.LEAD1;
    const link = linkCampanha(codigo, mensagem);
    const { svg } = qrSvg(link);
    area.innerHTML = `
      <div class="crm360-qr-grade">
        <div class="crm360-qr">${svg || '<p class="small text-muted">QR indisponível neste aparelho; use o link.</p>'}</div>
        <div>
          <p class="mb-1"><span class="badge bg-primary">${esc(codigo)}</span>
          <strong>${esc(mensagemCampanha(codigo, mensagem))}</strong></p>
          <p class="crm360-link-quebra small"><a href="${esc(link)}" target="_blank" rel="noopener">${esc(link)}</a></p>
          <div class="d-flex gap-2 flex-wrap">
            <button type="button" class="btn btn-outline-primary btn-sm" data-campanha-copiar><i class="bi bi-clipboard"></i> Copiar link</button>
            <button type="button" class="btn btn-outline-secondary btn-sm" data-campanha-qr><i class="bi bi-download"></i> Baixar QR (PNG)</button>
          </div>
        </div>
      </div>`;
    area.querySelector('[data-campanha-copiar]')
      .addEventListener('click', () => copiarTexto(link, 'Link da campanha'));
    area.querySelector('[data-campanha-qr]')
      .addEventListener('click', () => baixarQr(link, codigo));
    estado.linksHistorico = [{
      codigo, mensagem: mensagemCampanha(codigo, mensagem), link, em: agoraIso()
    }, ...(estado.linksHistorico || [])].slice(0, 100);
    await gravarConfig('links_whatsapp', 'links', estado.linksHistorico);
    renderHistoricoLinks();
  }
  function baixarQr(link, codigo) {
    try {
      const qr = window.qrcode(0, 'M');
      qr.addData(link);
      qr.make();
      const n = qr.getModuleCount();
      const celula = Math.floor(720 / n);
      const margem = 48;
      const canvas = document.createElement('canvas');
      canvas.width = celula * n + margem * 2;
      canvas.height = celula * n + margem * 2 + 90;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = '#000000';
      for (let r = 0; r < n; r++) {
        for (let c = 0; c < n; c++) {
          if (qr.isDark(r, c)) ctx.fillRect(margem + c * celula, margem + r * celula, celula, celula);
        }
      }
      ctx.fillStyle = '#0f3355';
      ctx.font = 'bold 40px sans-serif';
      const rotulo = `${codigo} · WhatsApp ${WHATS_ROTULO}`;
      ctx.fillText(rotulo, (canvas.width - ctx.measureText(rotulo).width) / 2, canvas.height - 32);
      canvas.toBlob(blob => { if (blob) baixarBlob(blob, `qr-whatsapp-${codigo.toLowerCase()}.png`); }, 'image/png');
    } catch (_) {
      toast('Não consegui gerar o QR neste aparelho. Use o link copiado.', 'warning');
    }
  }

  function acoesHub(acao) {
    if (acao === 'comparar') comparar();
    else if (acao === 'usar-cotador') puxarDaCalculadora();
    else if (acao === 'comparador-imagem') gerarImagemComparador();
    else if (acao === 'comparador-copiar') {
      if (estado.comparador) {
        copiarTexto(textoComparador(estado.comparador,
          document.getElementById('crm360ClienteNome').value.trim()), 'Comparativo');
      }
    } else if (acao === 'imagem-baixar') {
      if (estado.imagemBlob) baixarBlob(estado.imagemBlob, nomeArquivoImagem());
    } else if (acao === 'imagem-compartilhar') compartilharImagem();
    else if (acao === 'simular-copart') simularCopartUI();
    else if (acao === 'horario-adicionar') {
      const campo = document.getElementById('crm360HorarioNovo');
      if (!campo.value) { toast('Escolha data e hora do horário livre.', 'warning'); return; }
      const iso = new Date(campo.value).toISOString();
      if (new Date(iso).getTime() <= Date.now()) {
        toast('O horário precisa estar no futuro.', 'warning');
        return;
      }
      renderHorarios([...horariosDaTela(), iso]);
      campo.value = '';
    } else if (acao === 'horarios-salvar') {
      gravarConfig('agendamento_horarios', 'horarios', horariosDaTela())
        .then(() => toast('Horários padrão salvos para o seu usuário.', 'success'))
        .catch(erro => toast('Não consegui salvar: ' + (erro.message || erro), 'danger'));
    } else if (acao === 'agendamento-gerar') gerarLinkAgendamento();
    else if (acao === 'agendamento-listar') listarAgendamentos();
    else if (acao === 'resposta-salvar') salvarResposta();
    else if (acao === 'resposta-limpar') limparEditorResposta();
    else if (acao === 'resposta-restaurar') {
      estado.respostas = RESPOSTAS_PADRAO.map(r => ({ ...r }));
      gravarConfig('respostas_rapidas', 'respostas', estado.respostas)
        .then(() => { renderRespostas(); toast('Biblioteca restaurada para os padrões.', 'success'); });
    } else if (acao === 'campanha-gerar') gerarCampanha();
  }

  function renderHub() {
    if (!acessoAtivo()) return;
    montarHub();
    const select = document.getElementById('crm360Lead');
    if (select) {
      const atual = estado.leadId || select.value;
      select.innerHTML = opcoesLeads(atual);
      select.value = atual;
    }
    if (estado.respostas) renderRespostas();
    renderHistoricoLinks();
  }
  function abrirHubComLead(leadId) {
    estado.leadId = leadId || '';
    if (typeof window.switchTab === 'function') window.switchTab('whatsapp360Tab');
    renderHub();
    preencherDoLead(leadPorId(estado.leadId));
  }

  // ----- ficha: notas, transferencia, atalhos -----
  function leadDaFicha() {
    const id = document.getElementById('novoLeadId')?.value || '';
    return id ? leadPorId(id) : null;
  }
  function montarSecoesFicha() {
    const corpo = document.querySelector('#modalNovoLead .modal-body');
    if (!corpo || document.getElementById('crm360WhatsFicha')) return;
    const secao = document.createElement('div');
    secao.id = 'crm360WhatsFicha';
    corpo.appendChild(secao);
    secao.addEventListener('click', evento => {
      const notaFixar = evento.target.closest('[data-nota-fixar]');
      if (notaFixar) { alternarFixarNota(notaFixar.getAttribute('data-nota-fixar')); return; }
      const notaExcluir = evento.target.closest('[data-nota-excluir]');
      if (notaExcluir) { excluirNota(notaExcluir.getAttribute('data-nota-excluir')); return; }
      if (evento.target.closest('[data-nota-adicionar]')) { adicionarNota(); return; }
      if (evento.target.closest('[data-transferir]')) { transferirLead(); return; }
      if (evento.target.closest('[data-ficha-hub]')) {
        const lead = leadDaFicha();
        window.bootstrap?.Modal?.getInstance(document.getElementById('modalNovoLead'))?.hide();
        abrirHubComLead(lead?.id || '');
        return;
      }
      const catalogo = evento.target.closest('[data-ficha-catalogo]');
      if (catalogo) {
        const card = CATALOGO.find(c => c.id === catalogo.getAttribute('data-ficha-catalogo'));
        const lead = leadDaFicha();
        if (card) copiarTexto(textoCatalogo(card, lead), 'Texto do card');
      }
    });
  }
  function renderSecoesFicha() {
    montarSecoesFicha();
    const secao = document.getElementById('crm360WhatsFicha');
    if (!secao) return;
    const lead = leadDaFicha();
    if (!lead) {
      secao.innerHTML = `<fieldset class="ficha-lead-secao crm360-ficha-secao">
        <legend><span class="ficha-lead-passo">+</span> Notas, transferência e WhatsApp</legend>
        <p class="small text-muted mb-0">Salve o lead primeiro para usar notas internas, transferência com resumo, comparador, respostas rápidas, catálogo e link de agendamento.</p>
      </fieldset>`;
      return;
    }
    const notas = ordenarNotas(lead.notasInternas);
    const membros = (typeof window.crmEquipeMembrosAtribuiveis === 'function'
      ? window.crmEquipeMembrosAtribuiveis() : [])
      .filter(m => m.uid !== (lead.responsavelId || lead.vendedorId));
    const papel = papelAtual();
    const transferencias = Array.isArray(lead.transferencias) ? lead.transferencias : [];
    secao.innerHTML = `
      <fieldset class="ficha-lead-secao crm360-ficha-secao">
        <legend><span class="ficha-lead-passo">+</span> Notas internas
          <span class="badge bg-secondary">${notas.length}</span></legend>
        <p class="small text-muted">Só a equipe vê — nunca vai para o cliente, proposta ou link público. Fixe o que o próximo atendente precisa saber.</p>
        <div class="crm360-notas">
          ${notas.length ? notas.map(nota => `
          <article class="crm360-nota ${nota.fixada ? 'fixada' : ''}">
            <div class="crm360-nota-topo">
              <strong>${nota.fixada ? '<i class="bi bi-pin-angle-fill"></i> ' : ''}${esc(nota.autorNome || 'Equipe')}</strong>
              <span class="small text-muted">${esc(dataHoraCurta(nota.em))}</span>
            </div>
            <p class="mb-1">${esc(nota.texto)}</p>
            <div class="d-flex gap-2 flex-wrap">
              <button type="button" class="btn btn-outline-secondary btn-sm" data-nota-fixar="${esc(nota.id)}">${nota.fixada ? 'Desfixar' : 'Fixar'}</button>
              <button type="button" class="btn btn-outline-danger btn-sm" data-nota-excluir="${esc(nota.id)}">Excluir</button>
            </div>
          </article>`).join('') : '<p class="small text-muted">Nenhuma nota interna ainda.</p>'}
        </div>
        <label class="ficha-lead-rotulo mt-2" for="crm360NotaNova">Nova nota interna</label>
        <textarea class="form-control" id="crm360NotaNova" rows="2" maxlength="2000"
          placeholder="Ex.: prefere retorno à tarde; já tem plano e quer comparar"></textarea>
        <button type="button" class="btn btn-primary btn-sm mt-2" data-nota-adicionar>
          <i class="bi bi-sticky"></i> Adicionar nota</button>
      </fieldset>
      <fieldset class="ficha-lead-secao crm360-ficha-secao">
        <legend><span class="ficha-lead-passo">+</span> Transferir atendimento</legend>
        <p class="small text-muted">O resumo/contexto vai junto na ficha (nota fixada + histórico). ${podeTransferir(papel)
          ? 'Como ' + papel + ', você transfere direto pela API da equipe.'
          : 'Como vendedor, você registra o pedido com o resumo e o gerente/supervisor conclui a transferência — papel respeitado.'}</p>
        <label class="ficha-lead-rotulo" for="crm360TransferirPara">Passar para</label>
        <select class="form-select" id="crm360TransferirPara">
          <option value="">Escolha o vendedor…</option>
          ${membros.map(m => `<option value="${esc(m.uid)}">${esc(m.nome || m.email || m.uid)} (${esc(m.role || '')})</option>`).join('')}
        </select>
        ${membros.length ? '' : '<p class="small text-warning-emphasis mt-1">Nenhum outro membro ativo carregado. Abra a aba Equipe uma vez para carregar a lista.</p>'}
        <label class="ficha-lead-rotulo mt-2" for="crm360TransferirContexto">Contexto para quem recebe</label>
        <textarea class="form-control" id="crm360TransferirContexto" rows="3" maxlength="800"
          placeholder="O que já foi conversado, o que falta, próximo passo combinado"></textarea>
        <details class="crm360-detalhes mt-2"><summary><strong>Ver resumo que vai junto</strong></summary>
          <pre class="crm360-resumo">${esc(resumoTransferencia(lead, ''))}</pre></details>
        <button type="button" class="btn btn-warning btn-sm mt-2" data-transferir>
          <i class="bi bi-arrow-left-right"></i> ${podeTransferir(papel) ? 'Transferir com resumo' : 'Registrar pedido de transferência'}</button>
        ${transferencias.length ? `<p class="small text-muted mt-2">Última transferência/pedido: ${esc(transferencias[transferencias.length - 1].paraNome || '')} · ${esc(dataHoraCurta(transferencias[transferencias.length - 1].em))} · ${esc(transferencias[transferencias.length - 1].status || '')}</p>` : ''}
      </fieldset>
      <fieldset class="ficha-lead-secao crm360-ficha-secao">
        <legend><span class="ficha-lead-passo">+</span> Propostas e WhatsApp deste lead</legend>
        ${lead.agendamento?.status === 'agendado'
          ? `<p class="small"><span class="badge bg-success">Agendado</span> ${esc(lead.agendamento.rotulo || lead.agendamento.inicioIso)}</p>` : ''}
        <div class="d-flex gap-2 flex-wrap">
          <button type="button" class="btn btn-primary btn-sm" data-ficha-hub>
            <i class="bi bi-whatsapp"></i> Comparador, respostas, agendamento e catálogo</button>
          ${CATALOGO.map(card => `<button type="button" class="btn btn-outline-secondary btn-sm" data-ficha-catalogo="${card.id}">Copiar card ${esc(card.selo)}</button>`).join('')}
        </div>
      </fieldset>`;
  }
  async function gravarNotas(lead, notas, detalhe) {
    await gravarLead(lead.id, {
      notasInternas: notas.slice(-100),
      updatedAt: agoraIso(), updatedBy: window.currentUser.uid,
      historicoAcoes: [...(lead.historicoAcoes || []), {
        acao: 'nota-interna', detalhe, em: agoraIso(),
        por: window.currentUser.uid, porNome: meuNome()
      }].slice(-100)
    });
  }
  async function adicionarNota() {
    const lead = leadDaFicha();
    if (!lead || !acessoAtivo()) return;
    const nota = novaNota(document.getElementById('crm360NotaNova')?.value, {
      uid: window.currentUser.uid, nome: meuNome()
    });
    if (!nota) { toast('Escreva a nota antes de adicionar.', 'warning'); return; }
    try {
      await gravarNotas(lead, [...(lead.notasInternas || []), nota], 'adicionada');
      await auditar('NOTA_INTERNA', { leadId: lead.id });
      toast('Nota interna salva (só a equipe vê).', 'success');
      renderSecoesFicha();
    } catch (erro) {
      toast('Não consegui salvar a nota: ' + (erro.message || erro), 'danger');
    }
  }
  async function alternarFixarNota(id) {
    const lead = leadDaFicha();
    if (!lead || !acessoAtivo()) return;
    const notas = (lead.notasInternas || []).map(n =>
      n.id === id ? { ...n, fixada: !n.fixada } : n);
    try {
      await gravarNotas(lead, notas, 'fixar-alternado');
      renderSecoesFicha();
    } catch (erro) {
      toast('Não consegui atualizar a nota: ' + (erro.message || erro), 'danger');
    }
  }
  async function excluirNota(id) {
    const lead = leadDaFicha();
    if (!lead || !acessoAtivo()) return;
    if (!window.confirm('Excluir esta nota interna? Não dá para desfazer.')) return;
    try {
      await gravarNotas(lead, (lead.notasInternas || []).filter(n => n.id !== id), 'excluida');
      await auditar('NOTA_INTERNA_EXCLUIDA', { leadId: lead.id });
      renderSecoesFicha();
    } catch (erro) {
      toast('Não consegui excluir a nota: ' + (erro.message || erro), 'danger');
    }
  }
  async function transferirLead() {
    const lead = leadDaFicha();
    if (!lead || !acessoAtivo()) return;
    const paraId = document.getElementById('crm360TransferirPara')?.value || '';
    const contexto = document.getElementById('crm360TransferirContexto')?.value || '';
    if (!paraId) { toast('Escolha para quem passar o atendimento.', 'warning'); return; }
    const membros = typeof window.crmEquipeMembrosAtribuiveis === 'function'
      ? window.crmEquipeMembrosAtribuiveis() : [];
    const destino = membros.find(m => m.uid === paraId);
    const paraNome = destino?.nome || destino?.email || 'outro vendedor';
    const resumo = resumoTransferencia(lead, contexto);
    const papel = papelAtual();
    const registro = {
      de: lead.responsavelId || lead.vendedorId || '', deNome: meuNome(),
      para: paraId, paraNome, resumo, em: agoraIso(),
      por: window.currentUser.uid, porNome: meuNome(),
      status: podeTransferir(papel) ? 'transferido' : 'pedido-registrado'
    };
    const notaResumo = {
      ...novaNota(resumo, { uid: window.currentUser.uid, nome: meuNome() }),
      fixada: true
    };
    try {
      if (podeTransferir(papel)) {
        // Mesma API da equipe: valida papel/escopo no servidor,
        // grava historicoAtribuicao e confirma relendo.
        await window.crmEquipeApi({
          action: 'assign', collection: 'leads', id: lead.id, responsavelId: paraId
        });
        lead.responsavelId = paraId;
        lead.vendedorId = paraId;
      }
      await gravarLead(lead.id, {
        transferencias: [...(lead.transferencias || []), registro].slice(-50),
        notasInternas: [...(lead.notasInternas || []), notaResumo].slice(-100),
        updatedAt: agoraIso(), updatedBy: window.currentUser.uid,
        historicoAcoes: [...(lead.historicoAcoes || []), {
          acao: podeTransferir(papel) ? 'transferencia' : 'pedido-transferencia',
          detalhe: paraNome, em: agoraIso(),
          por: window.currentUser.uid, porNome: meuNome()
        }].slice(-100)
      });
      await auditar(podeTransferir(papel) ? 'TRANSFERENCIA_LEAD' : 'PEDIDO_TRANSFERENCIA',
        { leadId: lead.id, para: paraId });
      toast(podeTransferir(papel)
        ? `Atendimento transferido para ${paraNome} com o resumo na ficha.`
        : `Pedido registrado com o resumo. O gerente/supervisor conclui a passagem para ${paraNome}.`,
      'success');
      if (typeof window.renderPipeline === 'function') window.renderPipeline();
      if (typeof window.renderLeads === 'function') window.renderLeads();
      renderSecoesFicha();
    } catch (erro) {
      toast('Não consegui transferir: ' + (erro.message || erro), 'danger');
    }
  }

  // ----- init / observacao -----
  let observador = null;
  let timer = null;
  function sincronizar() {
    if (!acessoAtivo()) return;
    if (document.getElementById('whatsapp360Tab')?.classList.contains('active')) renderHub();
    const modal = document.getElementById('modalNovoLead');
    if (modal?.classList.contains('show')) {
      const id = document.getElementById('novoLeadId')?.value || '';
      if (id !== estado.fichaLeadId || !document.getElementById('crm360WhatsFicha')?.innerHTML) {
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

  window.crm360Whats = {
    WHATS_CONSULTOR, WHATS_ROTULO, CONSULTOR, CARGO,
    COLUNAS_COMPARADOR, montarComparador, textoComparador,
    ITENS_COPART, regraCopart, simularCopart,
    RESPOSTAS_PADRAO, preencherVariaveis, dadosVariaveisLead,
    CODIGOS_CAMPANHA, MENSAGENS_CAMPANHA, codigoCampanhaValido,
    mensagemCampanha, linkCampanha,
    CATALOGO, textoCatalogo,
    ordenarNotas, novaNota, resumoTransferencia, podeTransferir,
    desenharComparadorCanvas, desenharCatalogoCanvas,
    moeda, moedaOuNao, telefoneWa, linkWaCliente,
    renderHub, abrirHubComLead, renderSecoesFicha, sincronizar
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})(typeof window !== 'undefined' ? window : globalThis,
   typeof document !== 'undefined' ? document : { body: null, getElementById: () => null, querySelector: () => null, querySelectorAll: () => [], addEventListener: () => {}, readyState: 'complete' });
