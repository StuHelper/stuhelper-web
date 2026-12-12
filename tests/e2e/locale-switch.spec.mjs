import { expect, memberTest as test } from '../session-fixture.mjs';

test('switching language on a page opened with ?lang= keeps the new language and anchor after reload', async ({ page }, info) => {
  const from = info.project.metadata.locale, to = from === 'en-US' ? 'zh-CN' : 'en-US';
  await page.goto(`http://127.0.0.1:18787/me/privacy?lang=${from}&ref=shared#security-closure`);
  await expect(page.locator('html')).toHaveAttribute('lang', from);
  const select = page.locator('.locale-select:visible').first();
  await select.click();
  await page.locator(`[role="option"][lang="${to}"]`).click();
  await expect(page.locator('html')).toHaveAttribute('lang', to);
  await expect.poll(() => new URL(page.url()).searchParams.get('lang')).toBe(to);
  expect(new URL(page.url()).searchParams.get('ref')).toBe('shared');
  expect(new URL(page.url()).hash).toBe('#security-closure');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('lang', to);
  await expect(page.locator('html')).toHaveAttribute('dir', 'ltr');
});

test('a slower catalogue cannot replace the latest language or direction', async ({ page }) => {
  let unblock;
  let started;
  const gate = new Promise(resolve => { unblock = resolve; });
  const oldCatalogue = new Promise(resolve => { started = resolve; });
  const oldAsset = /\/assets\/ja-JP-[^/]+\.js$/;
  await page.route(oldAsset, async route => {
    started();
    await gate;
    await route.continue();
  });
  await page.goto('http://127.0.0.1:18787/me/privacy?lang=zh-CN#security-closure');
  const select = page.locator('.locale-select:visible').first();
  try {
    await select.click();
    await page.locator('[role="option"][lang="ja-JP"]').click();
    await oldCatalogue;
    await select.click();
    await page.locator('[role="option"][lang="ar-EG"]').click();
    await expect(page.locator('html')).toHaveAttribute('lang', 'ar-EG');
  } finally { unblock(); }
  await page.waitForFunction(() => performance.getEntriesByType('resource').some(entry => /\/assets\/ja-JP-[^/]+\.js$/.test(entry.name)));
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));

  await expect(page.locator('html')).toHaveAttribute('lang', 'ar-EG');
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  expect(new URL(page.url()).searchParams.get('lang')).toBe('ar-EG');
  expect(new URL(page.url()).hash).toBe('#security-closure');
  expect(await page.evaluate(() => localStorage.getItem('stuhelper.locale'))).toBe('ar-EG');
});

test('a saved language restores the catalogue and text direction without a lang parameter', async ({ page }, info) => {
  const target = info.project.metadata.locale;
  const initial = target === 'en-US' ? 'zh-CN' : 'en-US';
  await page.goto('/me/privacy?lang=' + initial);
  await expect(page.locator('html')).toHaveAttribute('lang', initial);
  await page.locator('.locale-select:visible').first().click();
  await page.locator(`[role="option"][lang="${target}"]`).click();
  await expect.poll(() => new URL(page.url()).searchParams.get('lang')).toBe(target);
  await page.goto('/me/privacy?ref=shared#security-closure');
  await expect(page.locator('main h1')).toBeVisible();
  await page.reload();
  await expect(page.locator('main h1')).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', target);
  await expect(page.locator('html')).toHaveAttribute('dir', target === 'ar-EG' ? 'rtl' : 'ltr');
  expect(await page.evaluate(() => localStorage.getItem('stuhelper.locale'))).toBe(target);
  expect(new URL(page.url()).searchParams.has('lang')).toBe(false);
});
