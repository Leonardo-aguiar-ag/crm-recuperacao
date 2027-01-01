// Financeiro do leo — somente dono (requireOwner), fonte: planilha Google.
// Nunca expõe dados sem login: sem token Firebase do dono = 401/403.
// A planilha precisa estar compartilhada com o e-mail da service account
// (FIREBASE_SERVICE_ACCOUNT_JSON); se não estiver, retorna 503 com o e-mail
// para o dono compartilhar (visível só para o dono autenticado).
import { requireOwner, sendJson } from '../lib/firebase-auth.js';
import crypto from 'node:crypto';

const SHEET_ID = process.env.FINANCEIRO_SHEET_ID || '1dB6mkKOE2Dr_sGyqgc-JRDRHFWU-5ICqcG5dgD8awpE';
const TABS = {
  receitas: 'Receitas', comissoes: 'Comissões a Receber', despesas: 'Despesas',
  trafego: 'Tráfego e Marketing', cartao: 'Cartão e Parcelas',
  recorrentes: 'Recorrentes e Assinaturas', impostos: 'Impostos e MEI', metas: 'Metas e Reserva',
};
const b64url = (s) => Buffer.from(s).toString('base64url');

async function googleToken(sa) {
  const now = Math.floor(Date.now() / 1000);
  const unsigned = `${b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))}.${b64url(JSON.stringify({
    iss: sa.client_email, scope: 'https://www.googleapis.com/auth/spreadsheets',
    aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 }))}`;
  const signer = crypto.createSign('RSA-SHA256'); signer.update(unsigned);
  const assertion = `${unsigned}.${signer.sign(sa.private_key, 'base64url')}`;
  const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok || !d.access_token) throw new Error('Falha ao autenticar no Google Sheets.');
  return d.access_token;
}
const num = (v) => { const n = parseFloat(String(v ?? '').replace(/\./g, '').replace(',', '.')); return Number.isFinite(n) ? n : 0; };
const truthy = (v) => /^(true|sim|1)$/i.test(String(v ?? '').trim());
const isExample = (s) => /\(exemplo\)/i.test(String(s || ''));
function isoDate(v) { const m = String(v || '').match(/(\d{2})\/(\d{2})\/(\d{4})/); return m ? `${m[3]}-${m[2]}-${m[1]}` : ''; }

function normalize(key, rows) {
  const out = [];
  for (const r of rows.slice(6)) {
    if (!r || !r.some((c) => String(c || '').trim())) continue;
    let it = null;
    if (key === 'receitas') it = { data: isoDate(r[1]), desc: r[2], categoria: r[3] || 'Receita', valor: num(r[4]), pago: truthy(r[5]), tipo: 'receita', area: 'pessoal' };
    else if (key === 'comissoes') it = { data: isoDate(r[1]), desc: `Comissão — ${r[2] || ''} ${r[4] || ''}`.trim(), categoria: 'Comissões', valor: num(r[5]), pago: truthy(r[6]), tipo: 'receita', area: 'comissoes' };
    else if (key === 'despesas') it = { data: isoDate(r[1]), desc: r[2], categoria: r[3] || 'Despesa', valor: num(r[5]), pago: truthy(r[6]), tipo: /movimenta/i.test(r[2] || '') ? 'movimentacao' : 'despesa', area: 'pessoal' };
    else if (key === 'trafego') it = { data: isoDate(r[1]), desc: r[4] || r[2], categoria: r[2] || 'Tráfego', valor: num(r[5]), pago: truthy(r[6]), tipo: 'despesa', area: 'trafego' };
    else if (key === 'cartao') it = { data: isoDate(r[1]), desc: r[2], categoria: r[3] || 'Cartão', valor: num(r[6]), pago: truthy(r[7]), tipo: 'despesa', area: 'pessoal' };
    else if (key === 'impostos') it = { data: isoDate(r[1]), desc: r[2], categoria: 'Impostos e MEI', valor: num(r[3]), pago: truthy(r[4]), tipo: 'despesa', area: 'negocio' };
    if (it && it.desc && !isExample(it.desc) && it.valor > 0) out.push({ ...it, fonte: TABS[key] });
  }
  return out;
}

export default async function handler(req, res) {
  try {
    await requireOwner(req);
    let sa; try { sa = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON || ''); } catch { sa = null; }
    if (!sa?.client_email || !sa?.private_key) return sendJson(res, 503, { error: 'Service account não configurada no servidor.' });
    const token = await googleToken(sa);
    const auth = { Authorization: `Bearer ${token}` };

    if (req.method === 'POST') {
      const b = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
      const tab = { receita: 'receitas', despesa: 'despesas', trafego: 'trafego', comissao: 'comissoes' }[b.tipo];
      if (!tab || !b.desc || !(+b.valor > 0) || !/^\d{4}-\d{2}-\d{2}$/.test(b.data || ''))
        return sendJson(res, 400, { error: 'Lançamento inválido.' });
      const [y, m, d] = b.data.split('-');
      const mes = `${['jan.','fev.','mar.','abr.','mai.','jun.','jul.','ago.','set.','out.','nov.','dez.'][+m - 1]}/${y.slice(2)}`;
      const dataBR = `${d}/${m}/${y}`, pago = b.pago ? 'TRUE' : 'FALSE';
      const row = tab === 'receitas' ? [mes, dataBR, b.desc, b.categoria || 'Outros', +b.valor, pago]
        : tab === 'despesas' ? [mes, dataBR, b.desc, b.categoria || 'Outros', 'Variável', +b.valor, pago]
        : tab === 'trafego' ? [mes, dataBR, b.categoria || 'Meta (Facebook/Instagram)', '', b.desc, +b.valor, pago]
        : [mes, dataBR, b.desc, '', '', +b.valor, pago];
      const r = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${SHEET_ID}/values/${encodeURIComponent(TABS[tab])}!A1:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`,
        { method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ values: [row] }) });
      if (!r.ok) return sendJson(res, 502, { error: 'Não consegui gravar na planilha.', shareWith: sa.client_email });
      return sendJson(res, 200, { ok: true });
    }

    const ranges = Object.values(TABS).map((t) => `ranges=${encodeURIComponent(`${t}!A1:Q200`)}`).join('&');
    const r = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${SHEET_ID}/values:batchGet?${ranges}`, { headers: auth });
    if (!r.ok) return sendJson(res, 503, { error: 'Planilha ainda não compartilhada com o servidor do CRM.', shareWith: sa.client_email });
    const data = await r.json();
    const byTab = {}; Object.keys(TABS).forEach((k, i) => { byTab[k] = data.valueRanges?.[i]?.values || []; });
    const items = ['receitas','comissoes','despesas','trafego','cartao','impostos'].flatMap((k) => normalize(k, byTab[k]));
    const recorrentes = byTab.recorrentes.slice(6).filter((r2) => r2?.[0] && !isExample(r2[0]))
      .map((r2) => ({ desc: r2[0], categoria: r2[1] || '', valor: num(r2[2]), dia: r2[3] || '', ativa: truthy(r2[5]), anual: num(r2[8]) || num(r2[2]) * 12 }));
    const metas = byTab.metas.slice(6).filter((r2) => r2?.[0] && !isExample(r2[0]))
      .map((r2) => ({ nome: r2[0], objetivo: num(r2[1]), guardado: num(r2[2]), meses: num(r2[5]), porMes: num(r2[6]) }));
    return sendJson(res, 200, { items, recorrentes, metas, fonte: 'Planilha Financeira — leo (Google Sheets)' });
  } catch (e) { return sendJson(res, e.statusCode || 500, { error: e.message || 'Erro no financeiro.' }); }
}
