// Proposta por token (não abre o CRM), Site Hapvida só do dono e MFA opcional.
'use strict';
const { test, expect } = require('@playwright/test');
const { instalarMocks, login, loginAtivo } = require('../helpers/crm');

test.beforeEach(async ({ page }) => { await instalarMocks(page); });

test('proposta por token válido abre só a proposta, sem login/sidebar/dados do CRM', async ({ page }) => {
  await page.goto('/proposta/teste--TESTEtoken0000000000000000000001');
  await expect(page.locator('#propArea')).toContainText('Proposta TESTE');
  await expect(page.locator('#propArea')).toContainText('TESTE Lead A');
  await expect(page.locator('#loginScreen')).toHaveCount(0);
  await expect(page.locator('#sidebar')).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText('TESTE Lead B');
  await expect(page.locator('#propAceite')).toBeVisible();
});

test('aceite da proposta com CPF fictício confirma interesse', async ({ page }) => {
  await page.goto('/proposta/teste--TESTEtoken0000000000000000000001');
  await expect(page.locator('#propAceite')).toBeVisible();
  await page.fill('#propAceiteNome', 'TESTE Lead A');
  await page.fill('#propAceiteCpf', '00000000000'); // fictício; mock não valida checksum
  await page.click('#propAceiteBtn');
  await expect(page.locator('#propAceiteOk')).toBeVisible();
  await expect(page.locator('#propAceiteOk')).toContainText('Interesse confirmado');
});

test('token inválido e token expirado não mostram proposta', async ({ page }) => {
  await page.goto('/proposta/teste--TESTEtokenInvalido000000000000099');
  await expect(page.locator('#propArea')).toContainText('Proposta não encontrada');
  await expect(page.locator('#propAceite')).toBeHidden();

  await page.goto('/proposta/teste--TESTEtokenExpirado00000000000002');
  await expect(page.locator('#propArea')).toContainText('Proposta expirada');
  await expect(page.locator('#propAceite')).toBeHidden();
});

test('Site Hapvida: dono abre; vendedor nem vê menu e rota direta cai no dashboard', async ({ page }) => {
  await loginAtivo(page, 'gerente@example.invalid');
  await page.click('#navSiteHapvida');
  await expect(page.locator('#siteHapvidaTab')).toHaveClass(/active/);
  await expect(page).toHaveURL(/\/site-hapvida$/);

  await page.evaluate(() => window.logout());
  await expect(page.locator('#loginEmail')).toBeVisible();
  const { SENHA } = require('../helpers/crm');
  await page.fill('#loginEmail', 'vendedor-a@example.invalid');
  await page.fill('#loginPassword', SENHA);
  await page.click('#btnLoginEmail');
  await expect(page.locator('#loginScreen')).toBeHidden();
  await expect(page.locator('#navSiteHapvida')).toBeHidden();

  await page.goto('/site-hapvida');
  await expect(page.locator('#loginScreen')).toBeHidden();
  await expect(page.locator('#siteHapvidaTab')).not.toHaveClass(/active/);
  await expect(page.locator('#dashboardTab')).toHaveClass(/active/);
});

test('MFA opcional: sem MFA entra direto; com MFA pede código e aceita o certo', async ({ page }) => {
  // Sem MFA: nenhum prompt de código.
  let prompts = 0;
  page.on('dialog', async (dialog) => { prompts += 1; await dialog.accept('123456'); });
  await loginAtivo(page, 'vendedor-a@example.invalid');
  expect(prompts).toBe(0);

  await page.evaluate(() => window.logout());
  await expect(page.locator('#loginEmail')).toBeVisible();
  await login(page, 'mfa@example.invalid');
  // Prompt do autenticador (mock aceita 123456) -> reload -> entra.
  await expect(page.locator('#loginScreen')).toBeHidden({ timeout: 15000 });
  await expect(page.locator('#userName')).toHaveText('TESTE MFA');
  expect(prompts).toBe(1);
});

test('MFA com código errado não entra', async ({ page }) => {
  page.on('dialog', async (dialog) => { await dialog.accept('000000'); });
  await login(page, 'mfa@example.invalid');
  await expect(page.locator('#loginError')).toContainText(/código|Código/);
  await expect(page.locator('#sidebar')).toBeHidden();
});
