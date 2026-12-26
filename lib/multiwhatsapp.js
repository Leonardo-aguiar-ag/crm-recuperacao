// MultiWhatsApp web (26/12/2026): lógica pura do gateway de sessões.
// Arquitetura: Vercel (serverless) NÃO segura socket do WhatsApp Web, então
// as sessões vivem num gateway sempre ligado compatível com WAHA
// (MULTIWA_GATEWAY_URL + MULTIWA_GATEWAY_TOKEN nas envs da Vercel, nunca no
// chat/front). O 2666 oficial (coexistência Meta) NUNCA entra no gateway.
export const NUMERO_OFICIAL = '5511934152666';
export const PRESETS = [
  { id: 'oficial-2666', nome: 'Principal tráfego pago', numero: NUMERO_OFICIAL, tipo: 'oficial', aviso: 'Coexistência oficial Meta — não conectar por QR aqui.' },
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
  if (digitos === NUMERO_OFICIAL) return { ok: false, erro: '2666 é oficial Meta (coexistência) — não conectar por QR/gateway.' };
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
export function gatewayConfig(env = process.env) {
  const url = String(env.MULTIWA_GATEWAY_URL || '').replace(/\/+$/, '');
  return { configurado: /^https:\/\//.test(url), url, temToken: !!env.MULTIWA_GATEWAY_TOKEN };
}
