import fs from 'node:fs';
import { test, expect, devices } from 'playwright/test';

const catalogue = (locale) => JSON.parse(fs.readFileSync(`src/locales/${locale}.json`, 'utf8'));

// The reading protection replaces the review body: while developer tools look open the body
// node is removed, and a new one is created when they close. The fold control must follow the
// new node. The detector library is replaced by a stub that the test switches, and the browser's
// own ResizeObserver keeps its timing; the stub turns the protection on right after the first
// body is observed, before that observation is delivered, as the release review reproduced.
async function stubDetector(page) {
  await page.route((url) => url.pathname.includes('/disable-devtool'), (route) => route.fulfill({
    contentType: 'application/javascript',
    body: `
      let open = false;
      export default function detect(config) {
        const completeRound = console.clear;
        window.fixtureShield = {
          ondevtoolopen: () => { open = true; completeRound(); },
          ondevtoolclose: () => { open = false; completeRound(); },
        };
        setInterval(() => { if (!detect.isSuspend) completeRound(); }, config.interval);
        return { success: true, reason: '' };
      }
      detect.DetectorType = {};
      detect.isDevToolOpened = () => open;
    `,
  }));
  await page.addInitScript(() => {
    const Native = window.ResizeObserver;
    window.fixtureObserved = 0;
    window.ResizeObserver = class extends Native {
      observe(target, options) {
        super.observe(target, options);
        if (!target.matches('.review-body')) return;
        window.fixtureObserved++;
        if (window.fixtureArm) {
          window.fixtureArm = false;
          queueMicrotask(() => window.fixtureShield.ondevtoolopen());
        }
      }
    };
  });
}

const phone = { ...devices['Pixel 7'] };
delete phone.defaultBrowserType;
for (const [name, locale, use] of [['desktop', 'zh-CN', { viewport: { width: 1440, height: 900 } }], ['mobile', 'ar-EG', phone]]) {
  test.describe(name, () => {
    test.use(use);
    test(`a long review restored after the reading protection still offers to expand (${locale})`, async ({ page }) => {
      const all = catalogue(locale);
      await stubDetector(page);
      // Detection starts once the first protected card is shown. Leave the page inside the app,
      // arm the stub, and come back: the course page mounts its review cards again.
      await page.goto(`/courses/c3?lang=${locale}`);
      await page.waitForFunction(() => window.fixtureShield);
      await page.getByRole('link', { name: all.nav.courses, exact: true }).first().click();
      await expect(page).toHaveURL(/\/courses(\?|$)/);
      await page.evaluate(() => { window.fixtureArm = true; });
      await page.goBack();
      const card = page.locator('article.review:not(.nested)').filter({ hasText: all.academic.protect.hidden }).first();
      await expect(card).toBeVisible();
      await expect(card.locator(':scope > .review-body')).toHaveCount(0);
      // Let the browser deliver its pending observations, then close the tools.
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      await page.evaluate(() => window.fixtureShield.ondevtoolclose());
      const cards = page.locator('article.review:not(.nested)');
      await expect(cards.locator(':scope > .review-body.clamped').first()).toBeVisible();
      // Pin the long card by its position: once expanded its body is no longer marked clamped.
      const index = await cards.evaluateAll((all) => all.findIndex((element) => {
        const text = element.querySelector(':scope > .review-body.clamped');
        return !!text && text.scrollHeight > text.clientHeight + 1;
      }));
      expect(index).toBeGreaterThanOrEqual(0);
      const restored = cards.nth(index);
      const body = restored.locator(':scope > .review-body');
      await expect(body).toBeVisible();
      // The restored body is cut off, so the control appears and opens the full text.
      expect(await body.evaluate((element) => element.scrollHeight > element.clientHeight + 1)).toBe(true);
      const more = restored.locator(':scope > .review-more');
      await expect(more).toHaveText(all.academic.review.expand);
      await more.click();
      await expect(more).toHaveText(all.academic.review.collapse);
      expect(await body.evaluate((element) => element.scrollHeight <= element.clientHeight + 1)).toBe(true);
    });
  });
}
