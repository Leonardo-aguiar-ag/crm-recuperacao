// Períodos padrão do CRM (pedido de Leonardo, 16/12/2026).
// Todos os campos "Período" usam exatamente estas opções, nesta ordem.
// Datas são dias de calendário (AAAA-MM-DD), inclusivos nos dois extremos:
// "Últimos 30 dias" = hoje e os 29 dias anteriores.

const PERIODO_OPCOES = [
  { value: 'todos', label: 'Todos' },
  { value: '30', label: 'Últimos 30 dias' },
  { value: '60', label: 'Últimos 60 dias' },
  { value: '90', label: 'Últimos 90 dias' },
  { value: '120', label: 'Últimos 120 dias' },
  { value: '180', label: 'Últimos 180 dias' },
  { value: 'mes', label: 'Mês atual' },
  { value: 'intervalo', label: 'Intervalo personalizado' },
];
const PERIODO_VALORES = PERIODO_OPCOES.map(o => o.value);
const PERIODO_DIAS = [30, 60, 90, 120, 180];
// Teto de segurança para intervalo personalizado nas APIs (Site/Meta):
// evita consulta acidental de décadas no Firestore/Meta. "Todos" é a
// opção própria para histórico completo.
const PERIODO_MAX_DIAS_INTERVALO = 366 * 5;

function dataValida(valor) {
  if (typeof valor !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(valor)) return false;
  const d = new Date(`${valor}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === valor;
}
function somarDias(data, dias) {
  const d = new Date(`${data}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + dias);
  return d.toISOString().slice(0, 10);
}
function diferencaDias(inicio, fim) {
  return Math.round((Date.parse(`${fim}T00:00:00Z`) - Date.parse(`${inicio}T00:00:00Z`)) / 86400000);
}
function hojeNegocio(agora = new Date()) { /* dia do negocio: America/Fortaleza, igual ao navegador */
  const d = agora && typeof agora.getTime === 'function' ? agora : new Date(agora);
  const valido = Number.isNaN(d.getTime()) ? new Date() : d; const partes = {}; new Intl.DateTimeFormat('en-US', { timeZone: 'America/Fortaleza', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(valido).forEach((p) => { partes[p.type] = p.value; }); return partes.year + '-' + partes.month + '-' + partes.day;
}

// Resolve { periodo, startDate, endDate } (ou legado { days }) para a
// janela atual + janela anterior equivalente. Retorna { error } se inválido.
// - todos: startDate null (histórico completo), sem período anterior.
// - mes: dia 1 do mês atual até hoje; anterior = mesma quantidade de dias
//   terminando no último dia do mês anterior.
// - intervalo: exige início/fim válidos, início <= fim, fim <= hoje e
//   duração dentro do teto de segurança.
// - legado days=1/7/30/60/90/120/180 (chamadas antigas/alertas): aceito
//   para compatibilidade, mas não aparece mais em nenhum seletor.
function resolverPeriodo(entrada = {}, agora = new Date()) {
  const hoje = hojeNegocio(agora);
  let periodo = entrada.periodo != null ? String(entrada.periodo) : null;
  let legado = false;
  if (periodo === '' || periodo === 'custom') periodo = periodo === '' ? 'todos' : 'intervalo';
  if (periodo == null && entrada.days != null) {
    const days = Number(entrada.days);
    if (![1, 7, ...PERIODO_DIAS].includes(days)) return { error: 'invalid_period' };
    periodo = String(days);
    legado = days === 1 || days === 7;
  }
  if (periodo == null) periodo = '30';
  if (!legado && !PERIODO_VALORES.includes(periodo)) return { error: 'invalid_period' };

  let startDate = null;
  let endDate = hoje;
  if (periodo === 'todos') {
    startDate = null;
  } else if (periodo === 'mes') {
    startDate = `${hoje.slice(0, 7)}-01`;
  } else if (periodo === 'intervalo') {
    startDate = String(entrada.startDate || entrada.inicio || '');
    endDate = String(entrada.endDate || entrada.fim || '');
    if (!dataValida(startDate) || !dataValida(endDate) || startDate > endDate || endDate > hoje) {
      return { error: 'invalid_period' };
    }
    if (diferencaDias(startDate, endDate) + 1 > PERIODO_MAX_DIAS_INTERVALO) {
      return { error: 'invalid_period' };
    }
  } else {
    const days = Number(periodo);
    startDate = somarDias(hoje, -(days - 1));
  }

  const days = startDate ? diferencaDias(startDate, endDate) + 1 : null;
  const previousEndDate = startDate ? somarDias(startDate, -1) : null;
  const previousStartDate = startDate ? somarDias(previousEndDate, -(days - 1)) : null;
  return {
    periodo,
    label: (PERIODO_OPCOES.find(o => o.value === periodo) || {}).label || `Últimos ${periodo} dias`,
    days,
    startDate,
    endDate,
    previousStartDate,
    previousEndDate,
    // Chave estável p/ cache/comparação de filtro (sem dado pessoal).
    chave: `${periodo}:${startDate || ''}:${endDate}`,
  };
}

export {
  PERIODO_OPCOES, PERIODO_VALORES, PERIODO_DIAS, PERIODO_MAX_DIAS_INTERVALO,
  dataValida, somarDias, diferencaDias, resolverPeriodo,
};
