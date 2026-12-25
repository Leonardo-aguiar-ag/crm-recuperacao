// Logo adaptável do CRM (25/12/2026): o gerente faz upload e a logo
// aparece na sidebar/login/header pra equipe toda. Guardada como data URL
// enxuta em crm_config/logo (Firestore, só servidor escreve). Validação
// por magic bytes (mesma do upload de foto): SVG/HTML nunca entra.
import { validarUpload } from './upload-security.js';

export const LOGO_MAX_BYTES = 300 * 1024;
export const LOGO_DOC = 'crm_config/logo';
export const LOGO_PADRAO = '/logo-nd-hv.png?v=20261225-logo-limpa';

// data URL -> { dataUrl normalizada, contentType, size } ou lança erro 400/413.
export function validarLogoDataUrl(valor) {
  const texto = String(valor || '');
  const m = texto.match(/^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/);
  if (!m) {
    const e = new Error('Envie uma imagem PNG, JPG ou WebP.');
    e.statusCode = 400;
    throw e;
  }
  const buffer = Buffer.from(m[2], 'base64');
  if (!buffer.length) {
    const e = new Error('Imagem vazia.');
    e.statusCode = 400;
    throw e;
  }
  if (buffer.length > LOGO_MAX_BYTES) {
    const e = new Error('Logo muito grande. Envie uma imagem menor (até 300 KB depois de adaptada).');
    e.statusCode = 413;
    throw e;
  }
  // Tipo real pelos bytes; declarado é ignorado (foto: jpeg/png/webp).
  const validado = validarUpload('foto', buffer, m[1]);
  return {
    dataUrl: `data:${validado.contentType};base64,${buffer.toString('base64')}`,
    contentType: validado.contentType,
    size: buffer.length,
  };
}

// Só gerente/admin (ou dono) troca a logo.
export function podeTrocarLogo(user) {
  if (!user) return false;
  if (user.isOwner) return true;
  return ['gerente', 'admin'].includes(String(user.role || '').toLowerCase());
}

// Documento gravado -> resposta pública (logo é visual, sem dado sensível).
export function logoPublica(doc) {
  const dataUrl = typeof doc?.logoDataUrl === 'string' && doc.logoDataUrl.startsWith('data:image/')
    ? doc.logoDataUrl : '';
  return {
    ok: true,
    personalizada: Boolean(dataUrl),
    logoDataUrl: dataUrl,
    padrao: LOGO_PADRAO,
    updatedAt: typeof doc?.updatedAt === 'string' ? doc.updatedAt : null,
  };
}
