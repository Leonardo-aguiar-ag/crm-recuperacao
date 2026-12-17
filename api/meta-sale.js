// POST /api/meta-sale — venda fechada do CRM -> Meta CAPI (Purchase).
// Só o dono logado chama. Sem META_CAPI_ACCESS_TOKEN na Vercel, nada é
// enviado (configured:false). Token nunca sai daqui nem vai ao navegador.
import { requireOwner, sendJson } from '../lib/firebase-auth.js';
import { sendPurchaseToMeta } from '../lib/meta-sale.js';

const ALLOWED = ['id','recordId','numeroProposta','status','nome','nomeTitular','email','emailTitular','telefone','telefoneTitular','whatsapp','cidade','uf','valor','valorComDesconto','valorSemDesconto','valorProposta','planoEscolhido','produto','codigo','codigoAnuncio','dataImplantacao','dataVenda','updatedAt','consentimentoLgpd','consentimento_lgpd','metaConsentimento','cookie_consent','cookieConsent'];

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'method_not_allowed' });
  try {
    await requireOwner(req);
    let body = req.body;
    if (typeof body === 'string') { try { body = JSON.parse(body); } catch { return sendJson(res, 400, { ok: false, error: 'invalid_json' }); } }
    if (!body || typeof body !== 'object') return sendJson(res, 400, { ok: false, error: 'invalid_sale' });
    const record = Object.fromEntries(ALLOWED.filter((k) => k in body).map((k) => [k, body[k]]));
    const result = await sendPurchaseToMeta(record);
    return sendJson(res, 200, { ok: true, ...result });
  } catch (error) {
    return sendJson(res, error.statusCode || 502, { ok: false, error: error.statusCode ? 'unauthorized' : 'meta_sale_failed' });
  }
}
