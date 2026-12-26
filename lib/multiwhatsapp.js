// MultiWhatsApp web (26/12/2026): lógica pura do gateway de sessões.
// Arquitetura: Vercel (serverless) NÃO segura socket do WhatsApp Web, então
// as sessões vivem num gateway sempre ligado compatível com WAHA
// (MULTIWA_GATEWAY_URL + MULTIWA_GATEWAY_TOKEN nas envs da Vercel, nunca no
// chat/front). O 2666 oficial (coexistência Meta) também pode conectar por
// QR a pedido do dono, com aviso de risco visível na tela.
export const NUMERO_OFICIAL = '5511934152666';
export const PRESETS = [
  { id: 'oficial-2666', nome: 'Principal tráfego pago', numero: NUMERO_OFICIAL, tipo: 'gateway', aviso: 'Oficial Meta em coexistência: conectar por QR aqui é possível, mas gateway não oficial pode restringir/banir o número e afetar a coexistência. Sem disparo neste número.' },
  { id: 'disparos-6740', nome: 'Disparos / vendas-form', numero: '5511942876740', tipo: 'gateway', aviso: 'Risco de restrição em disparo em massa.' },
  { id: 'pessoal-3692', nome: 'Pessoal', numero: '558591833692', tipo: 'gateway', aviso: 'Número pessoal — conectar só se quiser.' },
  { id: 'restrito-9676', nome: 'Restrito 16/12', numero: '5511934319676', tipo: 'gateway', aviso: 'Restringiu em 16/12 — não forçar.' },
  { id: 'banido-3328', nome: 'Banido 16/12', numero: '5511926923328', tipo: 'bloqueado', aviso: 'Banido em 16/12 — não reconectar.' },
];
export function slugSessao(v) {
  return String(v || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
}
export function validarSessao(nome, numero) {
  const id = slugSessao(nome);
  let digitos = String(numero || '').replace(/\D/g, '');
  if (digitos.length === 10 || digitos.length === 11) digitos = '55' + digitos;
  if (!id) return { ok: false, erro: 'Nome da sessão obrigatório.' };
  if (digitos && !/^55\d{10,11}$/.test(digitos)) return { ok: false, erro: 'Número inválido (DDD + número).' };
  return { ok: true, id, numero: digitos };
}
export function statusCanonico(s) {
  const v = String(s || '').toUpperCase();
  if (v === 'WORKING' || v === 'CONNECTED') return 'conectado';
  if (v === 'SCAN_QR_CODE' || v === 'STARTING') return 'aguardando_qr';
  if (v === 'FAILED') return 'falhou';
  return 'desconectado';
}
export function chatIdDeTelefone(tel) {
  const d = String(tel || '').replace(/\D/g, '');
  const full = d.length === 10 || d.length === 11 ? '55' + d : d;
  return /^55\d{10,11}$/.test(full) ? full + '@c.us' : '';
}
// Sessão criada pelo "Adicionar número" ganha id do nome digitado (ex.:
// "numero-principal"), diferente do id do preset ("oficial-2666"). Sem
// casar pelo número conectado, ao recarregar a página o card mostrava
// Desconectado e a caixa única abria a sessão errada (vazia).
export function presetDaSessao(sessao) {
  if (!sessao) return null;
  const numero = String(sessao.numero || '').replace(/\D/g, '');
  return PRESETS.find(p => p.id === sessao.id)
    || (numero ? PRESETS.find(p => p.numero === numero) : null)
    || null;
}
export function gatewayConfig(env = process.env) {
  const url = String(env.MULTIWA_GATEWAY_URL || '').replace(/\/+$/, '');
  return { configurado: /^https:\/\//.test(url), url, temToken: !!env.MULTIWA_GATEWAY_TOKEN };
}
