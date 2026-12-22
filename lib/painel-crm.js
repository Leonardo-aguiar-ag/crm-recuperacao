// API do Painel Multi-WhatsApp para a base central do CRM (22/12/2026).
// O painel NAO acessa o Firestore direto nem recebe credencial forte:
// ele chama POST /api/painel-crm (rewrite -> meta-alerts?action=painel-crm)
// com o segredo de sincronizacao existente (x-painel-secret, fail-closed),
// e este modulo monta validacao/resposta enxuta. Sem CPF/e-mail na
// resposta nem em log; telefone so o do proprio lead/cliente buscado.
//
// Banco central unico: site/quiz, CRM Web e painel leem/escrevem as
// mesmas colecoes leads/clients/tarefas do Firestore via API.
import {
  normalizarTelefoneBR, extrairCampanha, STATUS_LEAD,
} from './painel-sync.js';

const ACOES = ['buscar', 'ficha', 'status', 'nota', 'tarefa', 'criar'];
const semAcento = v => String(v == null ? '' : v)
  .normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
const truncar = (v, max) => String(v == null ? '' : v).trim().slice(0, max);
const digitos = v => String(v == null ? '' : v).replace(/\D/g, '');

function validarAcaoPainel(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, error: 'invalid_body' };
  }
  const action = truncar(body.action, 20);
  if (!ACOES.includes(action)) return { ok: false, error: 'invalid_action' };
  const tipo = body.tipo === 'cliente' ? 'cliente' : 'lead';
  const id = truncar(body.id, 120);
  if (id && !/^[A-Za-z0-9_-]{1,120}$/.test(id)) return { ok: false, error: 'invalid_id' };

  if (action === 'buscar') {
    const q = truncar(body.q, 80);
    if (q.length < 2) return { ok: false, error: 'invalid_query' };
    return { ok: true, acao: { action, q } };
  }
  if (action === 'ficha') {
    const phone = body.phone ? normalizarTelefoneBR(body.phone) : '';
    if (body.phone && !phone) return { ok: false, error: 'invalid_phone' };
    if (!phone && !id) return { ok: false, error: 'invalid_ficha' };
    return { ok: true, acao: { action, phone, id, tipo } };
  }
  if (action === 'status') {
    if (!id) return { ok: false, error: 'invalid_id' };
    const status = STATUS_LEAD.includes(body.status) ? body.status : '';
    if (!status) return { ok: false, error: 'invalid_status' };
    return { ok: true, acao: { action, id, tipo, status, motivo: truncar(body.motivo, 200) } };
  }
  if (action === 'nota') {
    if (!id) return { ok: false, error: 'invalid_id' };
    const texto = truncar(body.texto, 600);
    if (!texto) return { ok: false, error: 'invalid_nota' };
    return { ok: true, acao: { action, id, tipo, texto } };
  }
  if (action === 'tarefa') {
    if (!id) return { ok: false, error: 'invalid_id' };
    const titulo = truncar(body.titulo, 160);
    const data = truncar(body.data, 30);
    if (!titulo) return { ok: false, error: 'invalid_tarefa' };
    if (data && Number.isNaN(Date.parse(data))) return { ok: false, error: 'invalid_data' };
    return { ok: true, acao: { action, id, tipo, titulo, data } };
  }
  // criar (cadastro manual rapido no painel; dedupe por telefone)
  const nome = truncar(body.nome, 120);
  const telefone = normalizarTelefoneBR(body.telefone);
  if (!nome) return { ok: false, error: 'invalid_nome' };
  if (!telefone) return { ok: false, error: 'invalid_phone' };
  return {
    ok: true,
    acao: {
      action, nome, telefone,
      cidade: truncar(body.cidade, 80),
      campanha: extrairCampanha(body.campanha),
    },
  };
}

// Consultas de busca por prefixo nos campos de busca ja gravados
// (searchTelefone/searchNome), sem ler a colecao inteira.
function consultasBusca(q) {
  const d = digitos(q);
  if (d.length >= 4) {
    const prefixo = d.startsWith('55') ? d : `55${d}`;
    return [
      { field: 'searchTelefone', op: 'GREATER_THAN_OR_EQUAL', value: prefixo },
      { field: 'searchTelefone', op: 'LESS_THAN', value: `${prefixo}￿` },
    ];
  }
  const nome = semAcento(q);
  return [
    { field: 'searchNome', op: 'GREATER_THAN_OR_EQUAL', value: nome },
    { field: 'searchNome', op: 'LESS_THAN', value: `${nome}￿` },
  ];
}

function telefoneDoRegistro(data) {
  return data.telefone || data.telefoneTitular || data.telefoneNormalizado || '';
}

// Resumo seguro para o painel: sem CPF, sem e-mail, historico limitado.
function resumirRegistro(row, tipo) {
  const data = (row && row.data) || {};
  const historico = (Array.isArray(data.historico) ? data.historico : [])
    .slice(-20)
    .map(h => ({
      em: truncar(h && h.em, 40),
      tipo: truncar(h && h.tipo, 40),
      texto: truncar(h && h.texto, 300),
    }));
  return {
    id: row.id,
    tipo,
    nome: truncar(data.nome || data.nomeTitular, 120),
    telefone: truncar(telefoneDoRegistro(data), 24),
    cidade: truncar(data.cidade || data.praca, 80),
    uf: truncar(data.uf, 2),
    status: truncar(data.status, 40),
    codigo: truncar(data.codigo, 20),
    origem: truncar(data.origem || data.fonte || data.fonteVenda, 60),
    obs: truncar(data.obs || data.anotacoes, 400),
    ultimoContato: truncar(data.ultimoContato || data.ultimaInteracaoEm || data.updatedAt, 40),
    dataRetorno: truncar(data.dataRetorno, 40),
    proximaAcao: truncar(data.proximaAcao, 160),
    plano: truncar(data.planoEscolhido || data.produto, 80),
    valor: data.valorComDesconto ?? data.valor ?? '',
    historico,
  };
}

function montarLeadManual(acao, ownerUid, agora = new Date()) {
  const tsIso = agora.toISOString();
  return {
    nome: acao.nome,
    searchNome: semAcento(acao.nome),
    telefone: `+${acao.telefone}`,
    telefoneNormalizado: `+${acao.telefone}`,
    searchTelefone: acao.telefone,
    email: '', searchEmail: '', cpf: '', searchCpf: '',
    cidade: acao.cidade || '', uf: '',
    status: 'Em Atendimento',
    // Cadastro manual no painel nao inventa origem: so vira Trafego
    // Pago quando o codigo de campanha foi informado.
    origem: acao.campanha ? 'Tráfego Pago' : 'Painel WhatsApp',
    fonte: acao.campanha ? `Tráfego Pago · ${acao.campanha}` : 'Painel WhatsApp (manual)',
    fonteVenda: acao.campanha ? 'Tráfego Pago' : 'Painel WhatsApp',
    codigo: acao.campanha || '',
    obs: 'Cadastro manual pelo Painel Multi-WhatsApp.',
    abertura: tsIso,
    ultimoContato: tsIso,
    ultimaInteracaoEm: tsIso,
    dataRetorno: '',
    followupDue: '',
    historico: [{ em: tsIso, tipo: 'painel:criar', texto: 'Lead cadastrado manualmente no painel.', sessao: '' }],
    historicoStatus: [{ de: null, para: 'Em Atendimento', em: tsIso, por: 'painel-multisessao', motivo: '' }],
    userId: ownerUid,
    organizationId: ownerUid,
    responsavelId: ownerUid,
    vendedorId: ownerUid,
    createdBy: 'painel-multisessao',
    updatedAt: tsIso,
  };
}

export {
  ACOES, validarAcaoPainel, consultasBusca, resumirRegistro, montarLeadManual,
};
