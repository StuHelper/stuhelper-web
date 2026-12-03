import fs from 'node:fs';
import { test, expect } from 'playwright/test';

const catalogue = (locale) => JSON.parse(fs.readFileSync(`src/locales/${locale}.json`, 'utf8'));
const persona = (page, value) => page.addInitScript((who) => localStorage.setItem('stuhelper-demo-persona', who), value);
const overflow = (page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

test('switching language keeps an unsaved review', async ({ page }) => {
  const z = catalogue('zh-CN');
  await page.goto('/courses/c3?lang=zh-CN');
  await page.getByRole('main').getByRole('button', { name: z.academic.subject.writeCourse, exact: true }).first().click();
  const body = page.getByLabel(z.academic.editor.body, { exact: true });
  await body.fill('Unsaved review text');
  await page.evaluate(async () => {
    const { i18n } = await import('/src/app/i18n.ts');
    i18n.global.locale.value = 'en-US';
  });
  await expect(page.locator('textarea').first()).toHaveValue('Unsaved review text');
});

test('switching the draft tab asks before destroying unsaved input', async ({ page }) => {
  const z = catalogue('zh-CN');
  await page.goto('/me/reviews?tab=drafts&lang=zh-CN');
  await page.getByRole('button', { name: z.me.continueEditing, exact: true }).first().click();
  const faq = page.getByRole('dialog', { name: z.academic.faq.titleWrite, exact: true });
  await faq.getByRole('button', { name: z.common.close, exact: true }).click();
  await expect(faq).toHaveCount(0);

  const body = page.getByLabel(z.academic.editor.body, { exact: true });
  await body.fill('Unsaved draft text');
  const entries = page.getByRole('tab', { name: z.me.reviewTabs.entries, exact: true });
  const leave = page.getByRole('dialog', { name: z.common.leaveUnsaved, exact: true });
  await entries.click();
  await leave.getByRole('button', { name: z.common.cancel, exact: true }).click();
  await expect(body).toHaveValue('Unsaved draft text');
  await expect(page).toHaveURL(/tab=drafts/);
  await entries.click();
  await leave.getByRole('button', { name: z.common.confirm, exact: true }).click();
  await expect(entries).toHaveAttribute('aria-selected', 'true');
  await expect(body).toHaveCount(0);
});

test('the course directory takes an old department link and keeps the address clean', async ({ page }) => {
  await page.goto('/courses?department=d-cs&lang=zh-CN');
  await expect(page.getByRole('combobox').filter({ hasText: '计算机' }).first()).toBeVisible();
  await expect.poll(() => new URL(page.url()).searchParams.has('department')).toBe(false);
  await page.reload();
  await expect(page.getByRole('combobox').filter({ hasText: '计算机' }).first()).toBeVisible();
});

test('finding courses from a teacher shows only that teacher\'s courses', async ({ page }) => {
  await page.goto('/courses?teacher=p3&lang=zh-CN');
  const links = page.locator('main a[href^="/courses/B"]');
  await expect(links.first()).toBeVisible();
  const shown = [...new Set(await links.evaluateAll((rows) => rows.map((row) => new URL(row.href).pathname)))].sort();
  // Links use course codes as addresses.
  expect(shown).toEqual(['/courses/B3I06201', '/courses/B3I06302']);
});

test('guests do not see personal notifications', async ({ page }) => {
  const z = catalogue('zh-CN');
  await persona(page, 'guest');
  await page.goto('/notifications?lang=zh-CN');
  await expect(page.getByRole('main')).toBeVisible();
  await expect(page.getByRole('heading', { name: z.demo.notifications, exact: true })).toHaveCount(0);
  await expect(page.locator('.note')).toHaveCount(0);
});

test('signing out from the account menu clears recent pages', async ({ page }) => {
  await page.goto('/courses/c3?lang=zh-CN');
  await expect(page.locator('main h1')).toBeVisible();
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('stuhelper.recent') || '[]').length)).toBe(1);
  await page.locator('.avatar').first().click();
  await page.getByRole('menuitem').filter({ hasText: /退出|登出/ }).click();
  await page.waitForURL(/\/$/);
  expect(await page.evaluate(() => localStorage.getItem('stuhelper.recent'))).toBeNull();
});

for (const locale of ['en-US', 'fr-FR', 'ru-RU', 'es-ES', 'ar-EG']) {
  test(`course details fit a phone in ${locale}`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/courses/c3?lang=${locale}`);
    await expect(page.locator('main h1')).toBeVisible();
    expect(await overflow(page)).toBeLessThanOrEqual(0);
  });
}
