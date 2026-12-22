// Leitura economica de leads p/ relatorios (item 3, 22/12/2026).
// Antes: site-admin (metaAds) e meta-daily-summary liam ate 5.000 leads
// inteiros (todos os campos, qualquer data) por chamada fria.
// Agora: consulta por periodo (userId + abertura, indice composto em
// firebase/firestore.indexes.json) com projecao so dos campos que os
// relatorios usam e teto menor, detectando truncamento (limite+1).
// Os relatorios (crmCountsByCode/leadQuality/firstResponse) so contam
// lead do site, cuja abertura e sempre ISO — o recorte por periodo e
// exato p/ eles. Sem indice publicado, cai p/ recorte so por abertura
// (filtro de dono na memoria), nunca p/ a leitura de 5.000.
// Medicao (docs lidos por chamada fria, teto):
//   meta-daily-summary: 5.002 -> leads do dia (teto 1.001) + 2 docs
//   site-admin metaAds: 25.000 (raw 20k + leads 5k) -> raw 5.001 +
//     leads do periodo (teto 2.001); com cache TTL, polling = 1 doc
const CAMPOS_RESUMO_LEAD = [
  'userId', 'abertura', 'createdAt', 'updatedAt', 'status', 'codigoAnuncio',
  'codigoOrigem', 'campanha', 'origem', 'fonte', 'fonteVenda', 'origin',
  'createdBy', 'quiz', 'obs', 'historicoStatus', 'interacoes', 'ultimoContato',
];
const LIMITE_LEADS_PERIODO = 2000;
const LIMITE_LEADS_DIA = 1000;

// Retorna { rows, truncou, docsLidos } — rows no formato {id, data}.
async function lerLeadsPeriodo(db, {
  ownerUid, since = null, until = null, limite = LIMITE_LEADS_PERIODO,
} = {}) {
  if (!db || !ownerUid) return { rows: [], truncou: false, docsLidos: 0 };
  const teto = Math.max(1, Math.min(limite, 5000));
  const filtrosPeriodo = [];
  if (since) filtrosPeriodo.push({ field: 'abertura', op: 'GREATER_THAN_OR_EQUAL', value: `${since}T00:00:00.000Z` });
  if (until) filtrosPeriodo.push({ field: 'abertura', op: 'LESS_THAN_OR_EQUAL', value: `${until}T23:59:59.999Z` });

  const consultar = where => db.query('leads', {
    where, limit: teto + 1, select: CAMPOS_RESUMO_LEAD,
    orderBy: { field: 'abertura', direction: 'DESCENDING' },
  });

  let rows;
  try {
    rows = await consultar([
      { field: 'userId', op: 'EQUAL', value: ownerUid }, ...filtrosPeriodo,
    ]);
  } catch (erro) {
    // Indice composto ainda nao publicado (FAILED_PRECONDITION): recorte
    // so por abertura (indice de campo unico) + dono filtrado aqui.
    // Periodo 'todos' sem recorte: ordena por abertura e limita — os
    // mais recentes, com truncou sinalizado, em vez de 5.000 arbitrarios.
    if (!filtrosPeriodo.length) {
      rows = await db.query('leads', {
        where: { field: 'userId', op: 'EQUAL', value: ownerUid },
        limit: teto + 1, select: CAMPOS_RESUMO_LEAD,
      }).catch(() => { throw erro; });
      const truncou = rows.length > teto;
      return { rows: rows.slice(0, teto), truncou, docsLidos: rows.length };
    }
    const brutas = await consultar(filtrosPeriodo);
    rows = brutas.filter(r => !r.data?.userId || r.data.userId === ownerUid);
    const truncou = brutas.length > teto;
    return { rows: rows.slice(0, teto), truncou, docsLidos: brutas.length };
  }
  const truncou = rows.length > teto;
  return { rows: rows.slice(0, teto), truncou, docsLidos: rows.length };
}

export { CAMPOS_RESUMO_LEAD, LIMITE_LEADS_PERIODO, LIMITE_LEADS_DIA, lerLeadsPeriodo };
