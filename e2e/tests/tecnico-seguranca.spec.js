// Etapa 5 (51-60): aba Tecnico e Seguranca abre p/ gerente e vendedor,
// com secoes de PWA/offline/importacao/notificacoes/sessoes/lixeira/
// backup/mascaramento. Dados ficticios do seed; sem rede externa.
'use strict';
const { test, expect } = require('@playwright/test');
const { instalarMocks, loginAtivo } = require('../helpers/crm');

test.beforeEach(async ({ page }) => { await instalarMocks(page); });

test('gerente ve a aba tecnico e seguranca completa', async ({ page }) => {
  await loginAtivo(page, 'gerente@example.invalid');
  await page.click('.sidebar .nav-link[data-tab="tecnico360Tab"]');
  await expect(page.locator('#tecnico360Tab')).toHaveClass(/active/);
  const hub = page.locator('#crm360TecnicoHub');
  await expect(hub).toContainText('Técnico e Segurança');
  await expect(hub).toContainText('App no celular (PWA)');
  await expect(hub).toContainText('Offline com sincronização');
  await expect(hub).toContainText('Importar planilha CSV/Excel');
  await expect(hub).toContainText('Central de notificações por urgência');
  await expect(hub).toContainText('Sessões e dispositivos');
  await expect(hub).toContainText('Celular');
  await expect(hub).toContainText('Lixeira (restauração por 30 dias)');
  await expect(hub).toContainText('Teste de restauração do backup');
  await expect(hub).toContainText('Mascaramento CPF/telefone por papel');
  await expect(page.locator('#crm360e5Conexao')).toContainText('Online');
});

test('vendedor ve mascaramento e nao ve expurgo/backup de gerente', async ({ page }) => {
  await loginAtivo(page, 'vendedor-a@example.invalid');
  await page.click('.sidebar .nav-link[data-tab="tecnico360Tab"]');
  const hub = page.locator('#crm360TecnicoHub');
  await expect(hub).toContainText('mascarados nas listas e exportações');
  await expect(hub).toContainText('Só o gerente testa a restauração do backup');
  await expect(hub.locator('[data-e5-expurgo]')).toHaveCount(0);
});
