// Login e papéis: gerente (dono), gerente de equipe, supervisor, vendedor,
// pendente e bloqueado — tudo com fixtures fictícias e rede externa bloqueada.
'use strict';
const { test, expect } = require('@playwright/test');
const { instalarMocks, login, loginAtivo, logout, irParaLeads } = require('../helpers/crm');

test.beforeEach(async ({ page }) => { await instalarMocks(page); });

test('gerente dono entra, vê a base da organização e os menus de gerente/dono', async ({ page }) => {
  await loginAtivo(page, 'gerente@example.invalid');
  await expect(page.locator('#userName')).toHaveText('TESTE Gerente Dono');
  await expect(page.locator('#navEquipe')).toBeVisible();
  await expect(page.locator('#navSiteHapvida')).toBeVisible();
  await irParaLeads(page);
  for (const nome of ['TESTE Lead A', 'TESTE Lead B', 'TESTE Lead Supervisor', 'TESTE Lead Fila', 'TESTE Lead Gerente']) {
    await expect(page.locator('#leadsTab')).toContainText(nome);
  }
  // Isolamento entre bases: lead de outra organização nunca aparece.
  await expect(page.locator('#leadsTab')).not.toContainText('TESTE Lead Outra Base');
});

test('gerente de equipe (não-dono) vê Equipe, mas não Site Hapvida', async ({ page }) => {
  await loginAtivo(page, 'gerente2@example.invalid');
  await expect(page.locator('#navEquipe')).toBeVisible();
  await expect(page.locator('#navSiteHapvida')).toBeHidden();
  await irParaLeads(page);
  await expect(page.locator('#leadsTab')).toContainText('TESTE Lead A');
  await expect(page.locator('#leadsTab')).toContainText('TESTE Lead B');
  await expect(page.locator('#leadsTab')).not.toContainText('TESTE Lead Outra Base');
});

test('supervisor vê a equipe dele e o próprio lead, não o vendedor de fora', async ({ page }) => {
  await loginAtivo(page, 'supervisor@example.invalid');
  await expect(page.locator('#navEquipe')).toBeHidden();
  await expect(page.locator('#navSiteHapvida')).toBeHidden();
  await irParaLeads(page);
  await expect(page.locator('#leadsTab')).toContainText('TESTE Lead A');
  await expect(page.locator('#leadsTab')).toContainText('TESTE Lead Supervisor');
  await expect(page.locator('#leadsTab')).not.toContainText('TESTE Lead B');
  await expect(page.locator('#leadsTab')).not.toContainText('TESTE Lead Fila');
});

test('vendedor vê só os atribuídos a ele; busca não encontra lead alheio', async ({ page }) => {
  await loginAtivo(page, 'vendedor-a@example.invalid');
  await expect(page.locator('#navEquipe')).toBeHidden();
  await expect(page.locator('#navSiteHapvida')).toBeHidden();
  await irParaLeads(page);
  await expect(page.locator('#leadsTab')).toContainText('TESTE Lead A');
  for (const nome of ['TESTE Lead B', 'TESTE Lead Supervisor', 'TESTE Lead Fila', 'TESTE Lead Gerente', 'TESTE Lead Outra Base']) {
    await expect(page.locator('#leadsTab')).not.toContainText(nome);
  }
  await page.fill('#searchLead', 'TESTE Lead B');
  await expect(page.locator('#leadsTab')).not.toContainText('TESTE Lead B');
  await page.fill('#searchLead', 'TESTE Lead A');
  await expect(page.locator('#leadsTab')).toContainText('TESTE Lead A');
  // Busca global também não vaza.
  await page.fill('#buscaGlobal', 'TESTE Lead B');
  await page.waitForTimeout(600);
  await expect(page.locator('#resultadosBuscaGlobal')).not.toContainText('TESTE Lead B');
});

test('pendente fica na tela de espera, sem shell nem dados, rota direta negada', async ({ page }) => {
  await page.goto('/leads');
  await expect(page.locator('#loginEmail')).toBeVisible();
  await page.fill('#loginEmail', 'pendente@example.invalid');
  const { SENHA } = require('../helpers/crm');
  await page.fill('#loginPassword', SENHA);
  await page.click('#btnLoginEmail');
  await expect(page.locator('#equipeAcessoBox')).toBeVisible();
  await expect(page.locator('#equipeAcessoTitulo')).toHaveText('Aguardando aprovação');
  await expect(page.locator('#sidebar')).toBeHidden();
  await expect(page.locator('#mainContent')).toBeHidden();
  await expect(page.locator('body')).not.toContainText('TESTE Lead A');
  await expect(page.locator('#btnAtualizarAcessoEquipe')).toBeVisible();
});

test('bloqueado fica na tela de acesso revogado, sem dados', async ({ page }) => {
  await login(page, 'bloqueado@example.invalid');
  await expect(page.locator('#equipeAcessoBox')).toBeVisible();
  await expect(page.locator('#equipeAcessoTitulo')).toHaveText('Acesso não liberado');
  await expect(page.locator('#equipeAcessoMensagem')).toContainText('revogado');
  await expect(page.locator('#sidebar')).toBeHidden();
  await expect(page.locator('body')).not.toContainText('TESTE Lead A');
});

test('senha errada mostra erro genérico e não entra', async ({ page }) => {
  await login(page, 'vendedor-a@example.invalid', 'senha-errada-teste');
  await expect(page.locator('#loginError')).toContainText('não conferem');
  await expect(page.locator('#sidebar')).toBeHidden();
});

test('troca de conta no mesmo navegador não vaza a base anterior', async ({ page }) => {
  await loginAtivo(page, 'gerente@example.invalid');
  await irParaLeads(page);
  await expect(page.locator('#leadsTab')).toContainText('TESTE Lead B');
  await logout(page);
  await page.fill('#loginEmail', 'vendedor-a@example.invalid');
  const { SENHA } = require('../helpers/crm');
  await page.fill('#loginPassword', SENHA);
  await page.click('#btnLoginEmail');
  await expect(page.locator('#loginScreen')).toBeHidden();
  await irParaLeads(page);
  await expect(page.locator('#leadsTab')).toContainText('TESTE Lead A');
  await expect(page.locator('#leadsTab')).not.toContainText('TESTE Lead B');
  await expect(page.locator('#userName')).toHaveText('TESTE Vendedor A');
});

test('solicitar acesso cria pendente sem liberar dados', async ({ page }) => {
  await page.goto('/dashboard');
  await expect(page.locator('#loginEmail')).toBeVisible();
  await page.click('#tabLoginCadastro');
  await page.fill('#cadastroNome', 'TESTE Novo Solicitante');
  await page.fill('#loginEmail', 'novo-solicitante@example.invalid');
  const { SENHA } = require('../helpers/crm');
  await page.fill('#loginPassword', SENHA);
  await page.click('#btnLoginEmail');
  await expect(page.locator('#equipeAcessoBox')).toBeVisible();
  await expect(page.locator('#equipeAcessoTitulo')).toHaveText('Aguardando aprovação');
  await expect(page.locator('body')).not.toContainText('TESTE Lead A');
});
