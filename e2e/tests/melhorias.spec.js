// Melhorias 22/12/2026 (itens 2,3,5,6,7,8) na UI, com fixtures fictícias.
// Screenshots desktop/mobile em e2e/screenshots/ para conferência visual.
'use strict';
const fs = require('fs');
const path = require('path');
const { test, expect } = require('@playwright/test');
const { instalarMocks, loginAtivo, irParaLeads } = require('../helpers/crm');

const SHOTS = path.join(__dirname, '../screenshots');
test.beforeAll(() => fs.mkdirSync(SHOTS, { recursive: true }));
test.beforeEach(async ({ page }) => { await instalarMocks(page); });

test('3: fila de follow-up prioriza vencido e mostra chance só com dado', async ({ page }) => {
  await loginAtivo(page, 'vendedor-a@example.invalid');
  await irParaLeads(page);
  const fila = page.locator('#crmFilaFollowUp');
  await expect(fila).toBeVisible();
  await expect(fila).toContainText('Fila de follow-up');
  const itens = fila.locator('.crm-fila-item');
  await expect(itens.first()).toContainText('TESTE Lead A');
  await expect(itens.first()).toContainText('vencido');
  await expect(itens.first()).toContainText('chance: 70%');
  // Lead sem chance registrada: "sem dado", nunca percentual inventado.
  await expect(fila).toContainText('chance: sem dado');
  // Escopo: fila do vendedor A não mostra lead do B.
  await expect(fila).not.toContainText('TESTE Lead B');
});

test('5/6/7: qualidade dry-run, origem com evidência e financeiro confirmado', async ({ page }) => {
  await loginAtivo(page, 'gerente@example.invalid');
  await page.click('.sidebar .nav-link[data-tab="analisesTab"]');
  const painel = page.locator('#crmQualidadeFinanceiro');
  await expect(painel).toBeVisible();
  await expect(painel).toContainText('dry-run');
  await expect(painel).toContainText('Grupos duplicados');
  await expect(painel).toContainText('Telefone inválido');
  await expect(painel).toContainText('Origem sem evidência');
  await expect(painel).toContainText('Backfill origem (dry-run)');
  // Financeiro: 1 venda confirmada fictícia; comissão/gasto sem dado.
  await expect(painel).toContainText('Vendas confirmadas');
  await expect(painel).toContainText('sem dado (% não confirmado)');
  await expect(painel).toContainText('SM1');
  // Nada foi apagado/mesclado: leads continuam todos lá.
  await irParaLeads(page);
  await expect(page.locator('#leadsTab')).toContainText('TESTE Lead A Duplicado');
});

test('8: push aparece desativado sem chave, sem pedir permissão', async ({ page }) => {
  await loginAtivo(page, 'gerente@example.invalid');
  await page.click('.sidebar .nav-link[data-tab="analisesTab"]');
  const painel = page.locator('#crmPushPainel');
  await expect(painel).toBeVisible();
  await expect(painel).toContainText('Push mobile');
  await expect(page.locator('#crmPushAtivar')).toBeDisabled();
  await expect(page.locator('#crmPushEstado')).toContainText(/não ativado|não suporta/);
});

test('2: screenshots desktop e mobile (leads + fila) sem dado real', async ({ page }) => {
  await loginAtivo(page, 'gerente@example.invalid');
  await irParaLeads(page);
  await expect(page.locator('#crmFilaFollowUp .crm-fila-item').first()).toBeVisible();
  await page.screenshot({ path: path.join(SHOTS, 'leads-desktop.png'), fullPage: false });

  await page.setViewportSize({ width: 412, height: 915 });
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(SHOTS, 'leads-mobile.png'), fullPage: false });

  // Fonte da busca no mobile >= 16px (sem zoom automático) e alvo >= 40px.
  const busca = await page.evaluate(() => {
    const el = document.getElementById('searchLead');
    const cs = getComputedStyle(el);
    return { fonte: parseFloat(cs.fontSize), altura: el.getBoundingClientRect().height };
  });
  expect(busca.fonte).toBeGreaterThanOrEqual(16);
  expect(busca.altura).toBeGreaterThanOrEqual(40);
  // Sem overflow horizontal no mobile.
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
});
