// Duplicados por telefone + plano de mescla segura (item 4, 22/12/2026).
// Logica pura: quem grava e o servidor (lib/equipe-handler.js, acao
// 'duplicados'), com dry-run, snapshot antes, commit atomico e os cards
// mesclados indo p/ lixeira com ponteiro (mescladoEmId) — reversivel
// pela restauracao da lixeira. Nunca apaga por chute: grupo so existe
// com telefone normalizado igual (10/11 digitos, com/sem 55) e a mescla
// real exige ids explicitos + confirmacao do gerente.
import { patchOrigemEstruturada } from './origem.js';

const digitos = v => String(v ?? '').replace(/\D/g, '');

function telefoneNormalizado(v) {
  let d = digitos(v);
  if (d.startsWith('55') && d.length >= 12) d = d.slice(2);
  return d;
}
function telefoneValidoGrupo(v) {
  // BR: chave 10/11 sem DDI (como antes). Internacional: E.164
  // completo com DDI (12-15 sem +, 8-15 com +), chave separada.
  const bruto = String(v ?? '').trim();
  if (!bruto || /[A-Za-z]/.test(bruto)) return '';
  const d = digitos(v);
  if (!d || /^(\d)\1+$/.test(d) || d[0] === '0') return '';
  if (bruto.startsWith('+') && !d.startsWith('55')) {
    return d.length >= 8 && d.length <= 15 ? d : '';
  }
  const br = telefoneNormalizado(v);
  if (br.length === 10 || br.length === 11) return br;
  return d.length >= 12 && d.length <= 15 ? d : '';
}

// Grupos de duplicados (leads ou clients). Telefone vem de
// telefoneNormalizado/telefone (lead) ou telefoneTitular (cliente).
function gruposDuplicados(registros) {
  const mapa = new Map();
  for (const r of registros || []) {
    const tel = telefoneValidoGrupo(
      r?.telefoneNormalizado || r?.telefone || r?.telefoneTitular || r?.searchTelefone);
    if (!tel) continue;
    if (!mapa.has(tel)) mapa.set(tel, []);
    mapa.get(tel).push(r);
  }
  return [...mapa.entries()]
    .filter(([, grupo]) => grupo.length > 1)
    .map(([telefone, grupo]) => ({ telefone, registros: grupo }))
    .sort((a, b) => b.registros.length - a.registros.length
      || a.telefone.localeCompare(b.telefone));
}

const semAcento = v => String(v ?? '').toLowerCase()
  .normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();

// Avanco do status: mescla preserva o mais avancado, nunca rebaixa.
// Final negativo (perdido/perfil invalido) nao vence atendimento ativo:
// quem voltou a falar nao pode cair p/ perdido por causa do card velho.
const RANK_STATUS = [
  [/^novo$/, 0],
  [/em atendimento|contato|cadencia/, 1],
  [/aguardando|documentacao|em analise|analise/, 2],
  [/em negociacao|negociacao|proposta/, 3],
  [/aguardando pagamento|processado/, 4],
  [/convertido|implantado|vendido|fechada/, 5],
];
const STATUS_FINAL_NEGATIVO = /perdido|desistiu|perfil invalido|sem retorno|sumiu/;
function rankStatus(status) {
  const s = semAcento(status);
  if (!s) return -1;
  if (STATUS_FINAL_NEGATIVO.test(s)) return -0.5;
  let rank = 0;
  for (const [re, valor] of RANK_STATUS) if (re.test(s)) rank = Math.max(rank, valor);
  return rank;
}
function statusMaisAvancado(registros) {
  let melhor = null;
  for (const r of registros || []) {
    const rank = rankStatus(r?.status);
    if (!melhor || rank > melhor.rank) melhor = { status: r?.status || '', rank };
  }
  return melhor?.status || '';
}

const CAMPOS_COMPLETUDE = [
  'nome', 'nomeTitular', 'email', 'emailTitular', 'cidade', 'uf', 'cpf',
  'cpfTitular', 'cnpj', 'cnpjTitular', 'obs', 'observacoes', 'anotacoes',
  'plano', 'planoEscolhido', 'valorProposta', 'valorComDescontoNum',
];
function completude(r) {
  let pontos = CAMPOS_COMPLETUDE.filter(k => {
    const v = r?.[k];
    return v !== undefined && v !== null && String(v).trim() !== '' && v !== 0;
  }).length;
  pontos += Math.min(10, (r?.historicoStatus || []).length);
  pontos += Math.min(10, (r?.interacoes || []).length);
  pontos += Math.min(5, (r?.etiquetas || []).length);
  pontos += rankStatus(r?.status) * 2;
  return pontos;
}

const lista = v => (Array.isArray(v) ? v : []);
function juntarListas(registros, campo, chave, teto) {
  const vistos = new Set();
  const out = [];
  for (const r of registros) {
    for (const item of lista(r?.[campo])) {
      const k = chave(item);
      if (k && vistos.has(k)) continue;
      if (k) vistos.add(k);
      out.push(item);
    }
  }
  return out.slice(-teto);
}
const chaveHistorico = h => h && typeof h === 'object'
  ? `${h.em || h.data || ''}|${h.de || ''}|${h.para || ''}|${h.motivo || ''}` : '';
const chaveInteracao = i => i && typeof i === 'object'
  ? `${i.criadoEm || i.data || i.createdAt || ''}|${String(i.texto || i.descricao || '').slice(0, 80)}` : '';
const chaveAnexo = a => a && typeof a === 'object'
  ? String(a.pathname || a.url || a.nome || '') : '';

// Plano de mescla de UM grupo (2+ registros do mesmo telefone).
// Principal = mais completo (desempate: status mais avancado, depois o
// mais antigo — abertura/createdAt menor, id estavel). O patch preserva:
// historico/interacoes/anexos/etiquetas de todos, obs concatenadas sem
// truncar no meio (teto alto), status mais avancado, campos vazios do
// principal preenchidos pelos outros, origem estruturada com evidencia.
// Campos de escopo (userId/organizationId/responsavelId...) nunca entram
// no patch: o servidor mantem os do principal.
function planoMescla(registros) {
  const grupo = (registros || []).filter(r => r && r.id);
  if (grupo.length < 2) return null;
  const ordenado = [...grupo].sort((a, b) =>
    completude(b) - completude(a)
    || String(a.abertura || a.createdAt || '').localeCompare(String(b.abertura || b.createdAt || ''))
    || String(a.id).localeCompare(String(b.id)));
  const principal = ordenado[0];
  const outros = ordenado.slice(1);
  const todos = [principal, ...outros];

  const patch = {};
  // Campos vazios do principal: completa com o primeiro valor dos outros.
  for (const campo of CAMPOS_COMPLETUDE) {
    const atual = principal[campo];
    if (atual !== undefined && atual !== null && String(atual).trim() !== '' && atual !== 0) continue;
    const doador = outros.find(r => {
      const v = r[campo];
      return v !== undefined && v !== null && String(v).trim() !== '' && v !== 0;
    });
    if (doador) patch[campo] = doador[campo];
  }
  const status = statusMaisAvancado(todos);
  if (status && status !== principal.status) patch.status = status;

  const historicoStatus = juntarListas(todos, 'historicoStatus', chaveHistorico, 100)
    .sort((a, b) => String(a?.em || a?.data || '').localeCompare(String(b?.em || b?.data || '')));
  if (historicoStatus.length) patch.historicoStatus = historicoStatus;
  const interacoes = juntarListas(todos, 'interacoes', chaveInteracao, 200);
  if (interacoes.length) patch.interacoes = interacoes;
  const anexos = juntarListas(todos, 'anexos', chaveAnexo, 100);
  if (anexos.length) patch.anexos = anexos;
  const historicoWhatsApp = juntarListas(todos, 'historicoWhatsApp', chaveInteracao, 100);
  if (historicoWhatsApp.length) patch.historicoWhatsApp = historicoWhatsApp;

  const etiquetas = [...new Set(todos.flatMap(r => [...lista(r.etiquetas), ...lista(r.labels)]))];
  if (etiquetas.length) patch.etiquetas = etiquetas;

  for (const campoObs of ['obs', 'observacoes', 'anotacoes']) {
    const partes = [...new Set(todos.map(r => String(r[campoObs] || '').trim()).filter(Boolean))];
    if (partes.length > 1) patch[campoObs] = partes.join(' | ').slice(0, 20000);
    else if (partes.length === 1 && !principal[campoObs]) patch[campoObs] = partes[0];
  }

  // Origem estruturada a partir de qualquer card do grupo (evidencia).
  const mescladoParaOrigem = { ...principal, ...patch, etiquetas };
  Object.assign(patch, patchOrigemEstruturada(mescladoParaOrigem));

  patch.mesclaDuplicados = {
    em: null, // servidor carimba a data
    idsMesclados: outros.map(r => r.id),
    telefone: telefoneValidoGrupo(
      principal.telefoneNormalizado || principal.telefone || principal.telefoneTitular),
  };
  return { principal, outros, patch };
}

// Relatorio dry-run: so contagens + ids/nomes p/ o gerente decidir.
// Telefone sai mascarado (ultimos 4) — relatorio nao precisa do numero.
function relatorioDuplicados(registros, { limiteGrupos = 50 } = {}) {
  const grupos = gruposDuplicados(registros);
  return {
    totalRegistros: (registros || []).length,
    totalGrupos: grupos.length,
    totalDuplicados: grupos.reduce((acc, g) => acc + g.registros.length - 1, 0),
    grupos: grupos.slice(0, limiteGrupos).map(g => {
      const plano = planoMescla(g.registros);
      return {
        telefoneMascarado: `•••${g.telefone.slice(-4)}`,
        quantidade: g.registros.length,
        principalId: plano?.principal.id || null,
        ids: g.registros.map(r => r.id),
        nomes: g.registros.map(r => String(r.nome || r.nomeTitular || '(sem nome)').slice(0, 80)),
        status: g.registros.map(r => r.status || ''),
        statusResultante: plano?.patch.status || plano?.principal.status || '',
      };
    }),
  };
}

export {
  telefoneNormalizado, telefoneValidoGrupo, gruposDuplicados,
  rankStatus, statusMaisAvancado, planoMescla, relatorioDuplicados,
};
