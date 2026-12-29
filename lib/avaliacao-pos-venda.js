// Avaliacao pos-venda (29/12/2026): ao fechar venda/Convertido,
// entra na fila de aprovacao 1 clique (nada e enviado sozinho).
// Pacote: cartao de visitas v3 + Indique & Ganhe + link de avaliacao
// Google. Dedupe por id deterministico da fila + marca no registro
// (avaliacaoPosVenda), p/ nunca duplicar p/ quem ja recebeu.
import crypto from 'node:crypto';

export const LINK_AVALIACAO_GOOGLE = 'https://g.page/r/CRzlQ3dMhc8bECE/review';
export const ASSETS_AVALIACAO = [
  { nome: 'cartao', arquivo: 'cartao-visitas-leonardo-aguiar-tiktok-v3.jpg', rotulo: 'Cartão de visitas v3' },
  { nome: 'indique', arquivo: 'indique-e-ganhe-leonardo.jpg', rotulo: 'Indique & Ganhe' },
];
export const STATUS_VENDA_AVALIACAO = new Set(['convertido', 'implantado', 'vendido']);
export const ehVenda = (r) => STATUS_VENDA_AVALIACAO.has(String(r?.status || '').trim().toLowerCase());

const clean = (v, max = 300) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const digits = (v) => String(v ?? '').replace(/\D/g, '');

export function telefoneWhatsApp(record = {}) {
  let tel = digits(record.telefone || record.telefoneTitular || record.whatsapp).replace(/^0+/, '');
  if ((tel.length === 10 || tel.length === 11) && !tel.startsWith('55')) tel = '55' + tel;
  return tel.length >= 12 && tel.length <= 13 ? tel : '';
}

// Mensagem pronta p/ copiar (sem saudacao, direto ao ponto).
export function mensagemAvaliacao(nome) {
  const primeiro = clean(nome, 80).split(' ')[0] || '';
  const abertura = primeiro ? `${primeiro}, obrigado pela confiança!` : 'Obrigado pela confiança!';
  return `${abertura} Se puder, deixa sua avaliação no Google, ajuda muito meu trabalho: ${LINK_AVALIACAO_GOOGLE}\n`
    + 'Te mando também meu cartão de visitas e o Indique & Ganhe: indicando um amigo que fechar, você ganha conforme as regras da arte.';
}

export function filaAvaliacaoId(organizationId, registroId) {
  return 'aval_' + crypto.createHash('sha256')
    .update(`${organizationId}|${registroId}`).digest('hex').slice(0, 40);
}

// Documento da fila. Sem CPF/plano/saude: nome + telefone (p/ o clique
// abrir o WhatsApp certo) + pacote + mensagem pronta.
export function buildFilaAvaliacao(record = {}, { organizationId = '', registroTipo = 'lead', agoraIso = new Date().toISOString() } = {}) {
  const registroId = clean(record.id || record.recordId, 160);
  if (!registroId) return { error: 'record_id_required' };
  if (!ehVenda(record)) return { error: 'not_sale' };
  if (record.avaliacaoPosVenda?.status === 'enviado') return { error: 'already_sent' };
  const org = clean(organizationId || record.organizationId || record.userId, 160);
  const nome = clean(record.nomeTitular || record.nome, 120);
  return {
    id: filaAvaliacaoId(org, registroId),
    doc: {
      organizationId: org,
      registroTipo: registroTipo === 'cliente' ? 'cliente' : 'lead',
      registroId,
      nome,
      telefone: telefoneWhatsApp(record),
      responsavelId: clean(record.responsavelId || record.vendedorId, 160),
      status: 'aguardando_aprovacao',
      linkAvaliacao: LINK_AVALIACAO_GOOGLE,
      assets: ASSETS_AVALIACAO.map((a) => ({ ...a, url: `/api/avaliacao-asset?name=${a.nome}` })),
      mensagem: mensagemAvaliacao(nome),
      criadoEm: agoraIso, atualizadoEm: agoraIso,
      aprovadoEm: '', aprovadoPor: '', enviadoEm: '', enviadoPor: '',
    },
  };
}

// Marca no registro (lead/cliente) p/ nao duplicar em nenhuma tela.
export function marcaAvaliacaoEnviada(filaId, { uid = '', agoraIso = new Date().toISOString() } = {}) {
  return {
    avaliacaoPosVenda: {
      status: 'enviado', filaId, enviadoEm: agoraIso, enviadoPor: clean(uid, 160),
      linkAvaliacao: LINK_AVALIACAO_GOOGLE,
    },
  };
}
