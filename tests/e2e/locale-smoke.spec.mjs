import { readFileSync } from 'node:fs';
import { expect, test } from '../session-fixture.mjs';

test('the browser locale, portal translation and reading direction match the project', async ({ page }, info) => {
  const { locale } = info.project.metadata;
  const catalogue = JSON.parse(readFileSync(`src/locales/${locale}.json`, 'utf8'));
  const direction = locale === 'ar-EG' ? 'rtl' : 'ltr';

  await page.goto(`/?lang=${locale}`);
  expect(await page.evaluate(() => ({
    language: navigator.language,
    date: new Intl.DateTimeFormat().resolvedOptions().locale,
    number: new Intl.NumberFormat().resolvedOptions().locale,
  }))).toEqual({ language: locale, date: locale, number: locale });

  const root = page.locator('html');
  await expect(root).toHaveAttribute('lang', locale);
  await expect(root).toHaveAttribute('dir', direction);
  await expect(root).toHaveCSS('direction', direction);
  await expect(page.getByRole('heading', { name: catalogue.portal.campus.name, exact: true })).toBeVisible();
});
