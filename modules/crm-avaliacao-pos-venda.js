/* Fila de avaliacao pos-venda (29/12/2026): venda fechada entra aqui;
   aprovacao 1 clique (marcar enviado) apos abrir WhatsApp/copiar a
   mensagem e anexar cartao v3 + Indique & Ganhe. Nada e enviado
   automaticamente e quem ja recebeu nao duplica (dedupe servidor). */
(() => {
  const LINK = 'https://g.page/r/CRzlQ3dMhc8bECE/review';
  let carregando = false;

  const esc = (v) => String(v ?? '').replace(/[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  async function api(body) {
    const user = window.firebase?.auth?.().currentUser;
    if (!user) throw new Error('Sessão expirada. Entre de novo.');
    const token = await user.getIdToken();
    const r = await fetch('/api/avaliacao-pos-venda', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    });
    const dados = await r.json().catch(() => ({}));
    if (!r.ok || dados.ok === false) throw new Error(dados.error || 'Falha na fila de avaliação.');
    return dados;
  }

  function waLink(item) {
    const tel = String(item.telefone || '').replace(/\D/g, '');
    if (!tel) return '';
    return `https://wa.me/${tel}?text=${encodeURIComponent(item.mensagem || '')}`;
  }

  function cartao(item) {
    const enviado = item.status === 'enviado';
    const wa = waLink(item);
    return `<article class="crm360e4-cartao" data-avaliacao-item="${esc(item.id)}">
      <div class="crm360e4-cartao-topo"><strong>${esc(item.nome || 'Cliente')}</strong>
        <span class="badge ${enviado ? 'bg-success' : 'bg-warning text-dark'}">${enviado ? 'enviado' : 'aguardando aprovação'}</span></div>
      <p class="small text-muted mb-1">${esc(item.telefone || 'sem telefone')} · entrou na fila em ${esc(String(item.criadoEm || '').slice(0, 10))}${enviado ? ` · enviado em ${esc(String(item.enviadoEm || '').slice(0, 10))}` : ''}</p>
      <textarea class="form-control form-control-sm" rows="3" readonly data-avaliacao-msg>${esc(item.mensagem || '')}</textarea>
      <div class="d-flex gap-2 flex-wrap mt-2">
        ${wa && !enviado ? `<a class="btn btn-success btn-sm" target="_blank" rel="noopener" href="${esc(wa)}"><i class="bi bi-whatsapp"></i> Abrir WhatsApp</a>` : ''}
        <button type="button" class="btn btn-outline-secondary btn-sm" data-avaliacao-copiar><i class="bi bi-clipboard"></i> Copiar mensagem</button>
        <a class="btn btn-outline-primary btn-sm" href="/api/avaliacao-asset?name=cartao" download="cartao-visitas-leonardo-aguiar-tiktok-v3.jpg"><i class="bi bi-person"></i> Cartão v3</a>
        <a class="btn btn-outline-primary btn-sm" href="/api/avaliacao-asset?name=indique" download="indique-e-ganhe-leonardo.jpg"><i class="bi bi-heart-fill"></i> Indique &amp; Ganhe</a>
        <a class="btn btn-outline-secondary btn-sm" target="_blank" rel="noopener" href="${LINK}"><i class="bi bi-star"></i> Link de avaliação</a>
        ${enviado ? '' : `<button type="button" class="btn btn-primary btn-sm" data-avaliacao-enviado="${esc(item.id)}"><i class="bi bi-check-lg"></i> Marcar enviado</button>`}
      </div>
      <p class="small text-muted mt-1 mb-0">Fluxo: abrir o WhatsApp, anexar cartão v3 + Indique &amp; Ganhe, enviar e clicar em “Marcar enviado” (não duplica).</p>
    </article>`;
  }

  async function render() {
    const alvo = document.getElementById('crmAvaliacaoPosVenda');
    if (!alvo || carregando) return;
    carregando = true;
    try {
      const { itens } = await api({ op: 'listar' });
      const pendentes = (itens || []).filter((i) => i.status !== 'enviado');
      const enviados = (itens || []).filter((i) => i.status === 'enviado').slice(0, 10);
      alvo.innerHTML = `
        <div class="d-flex justify-content-between align-items-center flex-wrap gap-2">
          <h6 class="fw-bold mb-0"><i class="bi bi-star me-2"></i>Avaliação pós-venda (fila de aprovação)</h6>
          <button type="button" class="btn btn-outline-primary btn-sm" data-avaliacao-recarregar><i class="bi bi-arrow-clockwise"></i> Atualizar</button>
        </div>
        <p class="small text-muted">Ao fechar venda/Convertido o cliente entra aqui com cartão v3, Indique &amp; Ganhe e link de avaliação do Google. Nada é enviado sozinho.</p>
        <div class="crm360e4-cartoes">${pendentes.map(cartao).join('')
          || '<p class="small text-muted mb-0">Nenhuma avaliação aguardando aprovação.</p>'}</div>
        ${enviados.length ? `<details class="mt-3"><summary class="small">Enviados recentes (${enviados.length})</summary>
          <div class="crm360e4-cartoes mt-2">${enviados.map(cartao).join('')}</div></details>` : ''}`;
    } catch (erro) {
      alvo.innerHTML = `<h6 class="fw-bold"><i class="bi bi-star me-2"></i>Avaliação pós-venda</h6>
        <p class="small text-warning-emphasis mb-0">Não carregou a fila (${esc(erro.message || erro)}).</p>`;
    } finally {
      carregando = false;
    }
  }

  function montar() {
    const tab = document.getElementById('posVenda360Tab');
    if (!tab || document.getElementById('crmAvaliacaoPosVenda')) return;
    const secao = document.createElement('section');
    secao.className = 'card card-custom crm360-secao mt-3';
    secao.id = 'crmAvaliacaoPosVenda';
    secao.setAttribute('aria-label', 'Fila de avaliação pós-venda');
    secao.innerHTML = '<p class="small text-muted mb-0">Carregando fila de avaliação pós-venda…</p>';
    tab.appendChild(secao);
    secao.addEventListener('click', async (evento) => {
      const copiar = evento.target.closest('[data-avaliacao-copiar]');
      if (copiar) {
        const msg = copiar.closest('[data-avaliacao-item]')?.querySelector('[data-avaliacao-msg]')?.value || '';
        try { await navigator.clipboard.writeText(msg); window.showToast?.('Mensagem copiada!', 'success'); }
        catch { window.showToast?.('Não consegui copiar. Selecione o texto manualmente.', 'warning'); }
        return;
      }
      if (evento.target.closest('[data-avaliacao-recarregar]')) { render(); return; }
      const btn = evento.target.closest('[data-avaliacao-enviado]');
      if (btn) {
        btn.disabled = true;
        try {
          await api({ op: 'marcar-enviado', filaId: btn.dataset.avaliacaoEnviado });
          window.showToast?.('Avaliação marcada como enviada.', 'success');
          render();
        } catch (erro) {
          btn.disabled = false;
          window.showToast?.('Não consegui marcar: ' + (erro.message || erro), 'danger');
        }
      }
    });
    render();
  }

  window.crmAvaliacaoPosVenda = { render, montar };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', montar);
  else montar();
  // Re-render ao abrir a aba (fila pode ter item novo da venda).
  document.addEventListener('click', (evento) => {
    if (evento.target.closest('[data-tab="posVenda360Tab"]')) setTimeout(render, 300);
  });
})();
