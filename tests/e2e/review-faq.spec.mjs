import fs from 'node:fs';
import { fixture as academicFixture } from './academic-fixture.mjs';
import { member } from './demo-fixture.mjs';
import { expect, memberTest as test } from '../session-fixture.mjs';

test('first course publication waits for the FAQ and sends unchanged content with a fresh key after confirmation', async ({ page }, info) => {
  const { locale } = info.project.metadata;
  const { academic, common } = JSON.parse(fs.readFileSync(`src/locales/${locale}.json`, 'utf8'));
  await page.clock.install({ time: new Date('2026-11-30T12:00:00Z') });
  await academicFixture(page);
  await page.context().addCookies([{ name: 'stuhelper_csrf', value: member.csrf_token, url: info.project.use.baseURL }]);
  await page.route('**/api/v1/verification/me/school-data', route => route.fulfill({ json: { state: 'inactive' } }));

  const paragraphs = Array.from({ length: 24 }, (_, index) => `<p>Paragraph ${index + 1} of the course review FAQ. Take time to read each paragraph and check the terms.</p>`);
  const document = {
    slug: 'review-faq', title: 'Course review FAQ', version: 'SH-REVIEW-FAQ-1',
    effective_date: '2026-11-30', published_at: '2026-11-30T00:00:00Z',
    digest: 'a'.repeat(64), html: paragraphs.join(''), kind: 'help', locale, available_locales: [locale],
  };
  const reading = [];
  let confirmed = false;
  await page.route('**/api/v1/legal/documents/review-faq/reading-confirmation**', route => {
    const req = route.request();
    const method = req.method();
    const language = new URL(req.url()).searchParams.get('locale');
    reading.push({ method, language, body: req.postDataJSON(), csrf: !!req.headers()['x-csrf-token'] });
    if (method === 'GET') return route.fulfill({ json: { required: !confirmed, document } });
    if (method === 'POST') {
      return route.fulfill({ json: { document, available_at: '2026-11-30T12:00:00Z' } });
    }
    confirmed = true;
    return route.fulfill({ json: { slug: document.slug, version: document.version, locale, digest: document.digest, confirmed_at: '2026-11-30T12:01:00Z' } });
  });
  const publications = [];
  await page.route('**/api/v1/reviews', route => {
    const req = route.request();
    if (req.method() !== 'POST') return route.fallback();
    publications.push({ key: req.headers()['idempotency-key'], body: req.postDataJSON() });
    if (!confirmed) return route.fulfill({ status: 409, json: { code: 'conflict', subcode: 'review_faq_confirmation_required' } });
    return route.fulfill({ json: { id: 'first-review', state: 'published', revision: 1 } });
  });

  await page.goto(`/courses/course?lang=${locale}`);
  await page.getByRole('main').getByRole('button', { name: academic.subject.writeCourse, exact: true }).click();
  const editor = page.locator('form.editor');
  const title = editor.getByLabel(academic.editor.title, { exact: true });
  const body = editor.getByLabel(academic.editor.body, { exact: true });
  const publish = editor.getByRole('button', { name: academic.editor.publish, exact: true });
  await editor.locator('label:has(input[value="fall"])').click();
  for (const dimension of ['recommendation', 'quality', 'difficulty', 'workload', 'grading']) {
    await editor.locator(`label:has(input[name="rating-${dimension}"][value="4"])`).click();
  }
  await title.fill('My first review');
  await body.fill('Useful exercises throughout the course.');
  await publish.click();

  const dialog = page.getByRole('dialog', { name: academic.faq.title });
  const confirmation = dialog.getByRole('button', { name: academic.faq.confirm, exact: true });
  await expect(confirmation).toBeDisabled();
  await dialog.getByRole('button', { name: common.cancel, exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(title).toHaveValue('My first review');
  await expect(body).toHaveValue('Useful exercises throughout the course.');
  expect(publications).toHaveLength(1);
  expect(reading.map(({ method }) => method)).toEqual(['GET', 'POST']);

  await publish.click();
  const scroller = dialog.locator('.faq-text');
  await expect(scroller).toHaveAttribute('lang', locale);
  await expect(scroller).toHaveAttribute('dir', locale === 'ar-EG' ? 'rtl' : 'ltr');
  await expect(confirmation).toBeDisabled();
  await page.clock.fastForward(20_000);
  await expect(dialog.getByText(academic.faq.scroll, { exact: true })).toBeVisible();
  await expect(confirmation).toBeDisabled();
  await scroller.evaluate(element => { element.scrollTop = element.scrollHeight; });
  await expect(confirmation).toBeEnabled();
  await confirmation.click();
  await expect(page.getByText(academic.editor.published, { exact: true })).toBeVisible();

  expect(reading.map(({ method }) => method)).toEqual(['GET', 'POST', 'GET', 'POST', 'PUT']);
  expect(reading.slice(0, 4).every(({ language }) => language === locale)).toBe(true);
  expect(reading.filter(({ method }) => method !== 'GET').every(({ csrf }) => csrf)).toBe(true);
  expect(reading.at(-1).body).toEqual({ version: document.version, locale, digest: document.digest, scrolled_to_end: true });
  expect(publications).toHaveLength(3);
  expect(publications.every(({ key }) => !!key)).toBe(true);
  expect(new Set(publications.map(({ key }) => key)).size).toBe(3);
  expect(publications.map(({ body: payload }) => payload)).toEqual(Array(3).fill(publications[0].body));
});

test('on a 320×360 screen the enabled FAQ confirmation stays inside the sheet and takes a real pointer press', async ({ page }, info) => {
  const { locale } = info.project.metadata;
  const { academic } = JSON.parse(fs.readFileSync(`src/locales/${locale}.json`, 'utf8'));
  await page.setViewportSize({ width: 320, height: 360 });
  await page.clock.install({ time: new Date('2026-11-30T12:00:00Z') });
  await academicFixture(page);
  await page.context().addCookies([{ name: 'stuhelper_csrf', value: member.csrf_token, url: info.project.use.baseURL }]);
  await page.route('**/api/v1/verification/me/school-data', route => route.fulfill({ json: { state: 'inactive' } }));
  const html = Array.from({ length: 24 }, (_, index) => `<p>Paragraph ${index + 1} of the course review FAQ.</p>`).join('');
  const document = { slug: 'review-faq', title: 'Course review FAQ', version: 'SH-REVIEW-FAQ-1', effective_date: '2026-11-30', published_at: '2026-11-30T00:00:00Z', digest: 'a'.repeat(64), html, kind: 'help', locale, available_locales: [locale] };
  let confirmed = false;
  await page.route('**/api/v1/legal/documents/review-faq/reading-confirmation**', route => {
    const method = route.request().method();
    if (method === 'GET') return route.fulfill({ json: { required: !confirmed, document } });
    if (method === 'POST') return route.fulfill({ json: { document, available_at: '2026-11-30T12:00:00Z' } });
    confirmed = true;
    return route.fulfill({ json: { slug: document.slug, version: document.version, locale, digest: document.digest, confirmed_at: '2026-11-30T12:01:00Z' } });
  });
  const publications = [];
  await page.route('**/api/v1/reviews', route => {
    if (route.request().method() !== 'POST') return route.fallback();
    publications.push(route.request().headers()['idempotency-key']);
    if (!confirmed) return route.fulfill({ status: 409, json: { code: 'conflict', subcode: 'review_faq_confirmation_required' } });
    return route.fulfill({ json: { id: 'first-review', state: 'published', revision: 1 } });
  });

  await page.goto(`/courses/course?lang=${locale}`);
  await page.getByRole('main').getByRole('button', { name: academic.subject.writeCourse, exact: true }).click();
  const editor = page.locator('form.editor');
  await editor.locator('label:has(input[value="fall"])').click();
  for (const dimension of ['recommendation', 'quality', 'difficulty', 'workload', 'grading']) {
    await editor.locator(`label:has(input[name="rating-${dimension}"][value="4"])`).click();
  }
  await editor.getByLabel(academic.editor.title, { exact: true }).fill('My first review');
  await editor.getByLabel(academic.editor.body, { exact: true }).fill('Useful exercises throughout the course.');
  await editor.getByRole('button', { name: academic.editor.publish, exact: true }).click();

  const dialog = page.getByRole('dialog', { name: academic.faq.title });
  const confirmation = dialog.getByRole('button', { name: academic.faq.confirm, exact: true });
  // Wait for the text before moving the clock, so the 20 seconds count from its arrival.
  await expect(dialog.locator('.faq-text')).toBeVisible();
  await page.clock.fastForward(20_000);
  await dialog.locator('.faq-text').focus();
  await page.keyboard.press('End');
  await expect(confirmation).toBeEnabled();
  // The button lies inside the sheet's visible area and the viewport, and the topmost element
  // under its centre is the button itself, so a real press reaches it without any scrolling.
  const sheet = await dialog.boundingBox(), button = await confirmation.boundingBox();
  expect(button.y).toBeGreaterThanOrEqual(sheet.y - 1);
  expect(button.y + button.height).toBeLessThanOrEqual(Math.min(sheet.y + sheet.height, 360) + 1);
  const x = button.x + button.width / 2, y = button.y + button.height / 2;
  expect(await page.evaluate(([px, py]) => {
    const hit = document.elementFromPoint(px, py);
    return !!hit && hit.closest('button')?.textContent?.trim();
  }, [x, y])).toBe(academic.faq.confirm);
  await page.mouse.click(x, y);
  await expect(page.getByText(academic.editor.published, { exact: true })).toBeVisible();
  expect(publications).toHaveLength(2);
});
