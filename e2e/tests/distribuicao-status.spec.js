// Distribuição/atribuição, status e histórico — gerente distribui,
// supervisor só dentro da equipe, vendedor não transfere nem escreve fora
// do escopo. Transferência reflete no próximo login de quem recebe/perde.
'use strict';
const { test, expect } = require('@playwright/test');
const { instalarMocks, loginAtivo, logout, irParaLeads, SENHA } = require('../helpers/crm');

let state;
test.beforeEach(async ({ page }) => { state = await instalarMocks(page); });

async function atribuirNaFila(page, leadId, uidDestino) {
  await page.click(`#equipeFilaLista [data-equipe-assign-btn="${leadId}"]`);
  await page.click(`.equipe-assign-pop .equipe-assign-opcao[data-uid="${uidDestino}"]`);
}

test('gerente distribui lead da fila; vendedor recebe e o outro não vê', async ({ page }) => {
  await loginAtivo(page, 'gerente@example.invalid');
  await page.click('.sidebar .nav-link[data-tab="equipeTab"]');
  await expect(page.locator('#equipeFilaLista')).toContainText('TESTE Lead Fila');
  await atribuirNaFila(page, 'lead-teste-fila', 'teste-vendedor-a');
  await expect.poll(() => state.collections.leads['lead-teste-fila'].responsavelId).toBe('teste-vendedor-a');
  expect(state.collections.leads['lead-teste-fila'].supervisorId).toBe('teste-supervisor');
  expect(state.collections.leads['lead-teste-fila'].historicoAtribuicao.length).toBe(1);

  await logout(page, state);
  await page.fill('#loginEmail', 'vendedor-a@example.invalid');
  await page.fill('#loginPassword', SENHA);
  await page.click('#btnLoginEmail');
  await expect(page.locator('#loginScreen')).toBeHidden();
  await irParaLeads(page);
  await expect(page.locator('#leadsTab')).toContainText('TESTE Lead Fila');

  await logout(page, state);
  await page.fill('#loginEmail', 'vendedor-b@example.invalid');
  await page.fill('#loginPassword', SENHA);
  await page.click('#btnLoginEmail');
  await expect(page.locator('#loginScreen')).toBeHidden();
  await irParaLeads(page);
  await expect(page.locator('#leadsTab')).not.toContainText('TESTE Lead Fila');
});

test('gerente aprova pendente na aba Equipe e ele passa a entrar (sem leads)', async ({ page }) => {
  await loginAtivo(page, 'gerente@example.invalid');
  await page.click('.sidebar .nav-link[data-tab="equipeTab"]');
  const linha = page.locator('[data-equipe-user="teste-pendente"]');
  await expect(linha).toContainText('TESTE Pendente');
  await linha.locator('[data-equipe-acao="approve"]').click();
  await expect.poll(() => state.collections.usuarios['teste-pendente'].status).toBe('ativo');

  await logout(page, state);
  await page.fill('#loginEmail', 'pendente@example.invalid');
  await page.fill('#loginPassword', SENHA);
  await page.click('#btnLoginEmail');
  await expect(page.locator('#loginScreen')).toBeHidden();
  await irParaLeads(page);
  await expect(page.locator('#leadsTab')).not.toContainText('TESTE Lead A');
});

test('vendedor muda status do próprio lead e o histórico registra', async ({ page }) => {
  await loginAtivo(page, 'vendedor-a@example.invalid');
  await irParaLeads(page);
  const card = page.locator('.lead-card[data-lead-id="lead-teste-a"]');
  await expect(card).toBeVisible();
  await card.locator('select[title="Mover para outra coluna"]').selectOption('Em Negociação');
  await expect.poll(() => state.collections.leads['lead-teste-a'].status).toBe('Em Negociação');
  const hist = state.collections.leads['lead-teste-a'].historicoStatus;
  expect(hist[hist.length - 1]).toMatchObject({ de: 'Em Atendimento', para: 'Em Negociação', por: 'teste-vendedor-a' });
  // Persiste após reload (dados escopados do servidor).
  await page.reload();
  await expect(page.locator('#loginScreen')).toBeHidden();
  await irParaLeads(page);
  await expect(page.locator('.lead-col[data-coluna="Em Negociação"]')).toContainText('TESTE Lead A');
});

test('vendedor não escreve fora do escopo (API nega) nem transfere', async ({ page }) => {
  await loginAtivo(page, 'vendedor-a@example.invalid');
  const resultado = await page.evaluate(async () => {
    const token = await window.auth.currentUser.getIdToken();
    const chamar = async (payload) => {
      const r = await fetch('/api/equipe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
        body: JSON.stringify(payload),
      });
      return r.status;
    };
    return {
      registroAlheio: await chamar({ action: 'registro', colecao: 'leads', op: 'update', id: 'lead-teste-b', data: { status: 'Convertido' } }),
      transferir: await chamar({ action: 'assign', collection: 'leads', id: 'lead-teste-a', responsavelId: 'teste-vendedor-b' }),
      listarEquipe: await chamar({ action: 'list' }),
      aprovar: await chamar({ action: 'approve', uid: 'teste-pendente' }),
    };
  });
  expect(resultado).toEqual({ registroAlheio: 403, transferir: 403, listarEquipe: 403, aprovar: 403 });
  expect(state.collections.leads['lead-teste-b'].status).toBe('Em Negociação');
  expect(state.collections.leads['lead-teste-a'].responsavelId).toBe('teste-vendedor-a');
});

test('supervisor transfere dentro da equipe, mas não para fora nem lead de fora', async ({ page }) => {
  await loginAtivo(page, 'supervisor@example.invalid');
  const resultado = await page.evaluate(async () => {
    const token = await window.auth.currentUser.getIdToken();
    const chamar = async (payload) => {
      const r = await fetch('/api/equipe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
        body: JSON.stringify(payload),
      });
      return r.status;
    };
    return {
      paraSi: await chamar({ action: 'assign', collection: 'leads', id: 'lead-teste-a', responsavelId: 'teste-supervisor' }),
      paraFora: await chamar({ action: 'assign', collection: 'leads', id: 'lead-teste-a', responsavelId: 'teste-vendedor-b' }),
      leadDeFora: await chamar({ action: 'assign', collection: 'leads', id: 'lead-teste-b', responsavelId: 'teste-vendedor-a' }),
    };
  });
  expect(resultado.paraSi).toBe(200);
  expect(resultado.paraFora).toBe(403);
  expect(resultado.leadDeFora).toBe(403);
  expect(state.collections.leads['lead-teste-a'].responsavelId).toBe('teste-supervisor');
});
