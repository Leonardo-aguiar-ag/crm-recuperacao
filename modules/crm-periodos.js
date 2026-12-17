/* Períodos padrão do CRM (pedido de Leonardo, 16/12/2026).
   Todos os campos "Período" usam exatamente estas opções, nesta ordem.
   Datas são dias de calendário locais (AAAA-MM-DD), inclusivos:
   "Últimos 30 dias" = hoje e os 29 dias anteriores. Sem leitura ao
   Firestore: só resolve a janela para filtrar dados já carregados ou
   montar o payload das APIs do painel Site Hapvida/Meta. */
(function (global) {
  'use strict';
  var OPCOES = [
    { value: 'todos', label: 'Todos' },
    { value: '30', label: 'Últimos 30 dias' },
    { value: '60', label: 'Últimos 60 dias' },
    { value: '90', label: 'Últimos 90 dias' },
    { value: '120', label: 'Últimos 120 dias' },
    { value: '180', label: 'Últimos 180 dias' },
    { value: 'mes', label: 'Mês atual' },
    { value: 'intervalo', label: 'Intervalo personalizado' }
  ];
  function dois(n) { return String(n).padStart(2, '0'); }
  function formatar(d) { return d.getFullYear() + '-' + dois(d.getMonth() + 1) + '-' + dois(d.getDate()); } function dataNegocio(d) { /* dia do negocio: America/Fortaleza, igual ao Node */ var partes = {}; new Intl.DateTimeFormat('en-US', { timeZone: 'America/Fortaleza', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(d).forEach(function (p) { partes[p.type] = p.value; }); return partes.year + '-' + partes.month + '-' + partes.day; }
  function dataValida(valor) {
    if (typeof valor !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(valor)) return false;
    var p = valor.split('-').map(Number);
    var d = new Date(p[0], p[1] - 1, p[2]);
    return formatar(d) === valor;
  }
  function somarDias(data, dias) {
    var p = data.split('-').map(Number);
    return formatar(new Date(p[0], p[1] - 1, p[2] + dias));
  }
  function diferencaDias(inicio, fim) {
    return Math.round((Date.parse(fim + 'T12:00:00') - Date.parse(inicio + 'T12:00:00')) / 86400000);
  }
  // entrada: { periodo, startDate, endDate } (aceita legado ''=Todos e
  // 'custom'=intervalo). hoje opcional p/ teste. Retorna janela atual +
  // anterior equivalente, ou { error, mensagem } se intervalo inválido.
  function resolver(entrada, hoje) {
    entrada = entrada || {};
    var h = hoje && typeof hoje.getTime === 'function' && !isNaN(hoje.getTime()) ? hoje : new Date(); /* duck-type: instanceof falha p/ Date de outro realm (node:vm) */
    var hojeStr = dataNegocio(h);
    var periodo = entrada.periodo == null ? 'todos' : String(entrada.periodo);
    if (periodo === '') periodo = 'todos';
    if (periodo === 'custom') periodo = 'intervalo';
    if (!OPCOES.some(function (o) { return o.value === periodo; })) {
      return { error: 'invalid_period', mensagem: 'Período inválido.' };
    }
    var startDate = null;
    var endDate = hojeStr;
    if (periodo === 'mes') {
      startDate = hojeStr.slice(0, 7) + '-01';
    } else if (periodo === 'intervalo') {
      startDate = String(entrada.startDate || entrada.inicio || '');
      endDate = String(entrada.endDate || entrada.fim || '');
      if (!startDate || !endDate) {
        return { error: 'invalid_period', periodo: periodo, mensagem: 'Informe a data inicial e a data final para aplicar o intervalo personalizado.' };
      }
      if (!dataValida(startDate) || !dataValida(endDate)) {
        return { error: 'invalid_period', periodo: periodo, mensagem: 'Data inválida no intervalo personalizado.' };
      }
      if (startDate > endDate) {
        return { error: 'invalid_period', periodo: periodo, mensagem: 'A data inicial não pode ser maior que a data final.' };
      }
      if (endDate > hojeStr) {
        return { error: 'invalid_period', periodo: periodo, mensagem: 'A data final não pode ser maior que hoje.' };
      }
    } else if (periodo !== 'todos') {
      startDate = somarDias(hojeStr, -(Number(periodo) - 1));
    }
    var days = startDate ? diferencaDias(startDate, endDate) + 1 : null;
    var previousEndDate = startDate ? somarDias(startDate, -1) : null;
    var previousStartDate = startDate ? somarDias(previousEndDate, -(days - 1)) : null;
    return {
      periodo: periodo,
      label: OPCOES.find(function (o) { return o.value === periodo; }).label,
      days: days,
      startDate: startDate,
      endDate: endDate,
      previousStartDate: previousStartDate,
      previousEndDate: previousEndDate,
      chave: periodo + ':' + (startDate || '') + ':' + endDate
    };
  }
  // Data (AAAA-MM-DD ou ISO) dentro da janela? "Todos" aceita inclusive
  // registro sem data (não some do dashboard/análises).
  function contem(janela, data) {
    if (!janela || janela.error) return false;
    if (janela.periodo === 'todos') return true;
    var dia = String(data || '').slice(0, 10);
    return !!dia && dia >= janela.startDate && dia <= janela.endDate;
  }
  global.crmPeriodos = {
    OPCOES: OPCOES, resolver: resolver, contem: contem,
    dataValida: dataValida, somarDias: somarDias, formatar: formatar
  };
})(typeof window !== 'undefined' ? window : globalThis);
