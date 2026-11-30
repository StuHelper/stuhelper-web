import fs from 'node:fs';
import { fixture as academicFixture } from './academic-fixture.mjs';
import { member } from './demo-fixture.mjs';
import { expect, memberTest as test } from '../session-fixture.mjs';

// Same shape as the published FAQ: title and version lines, groups as h2, questions as h3,
// paragraphs, a list whose items open with a bold lead, a numbered list and a link.
const faqGroups = [['How to write a review', 4], ['Principles', 4], ['Other', 2]];
let question = 0;
const faqHtml = ['<h1>Course review FAQ</h1><p>Version SH-REVIEW-FAQ-1<br>\nUpdated 2026-11-30</p>', ...faqGroups.flatMap(([group, count]) => [
  `<h2>${group}</h2>`,
  ...Array.from({ length: count }, () => {
    question += 1;
    return `<h3>Question ${question}</h3>`
      + `<p>Answer ${question}, first paragraph. Take time to read each paragraph and check the terms.</p>`
      + `<ul><li><strong>Point A.</strong> “A quoted example sentence for question ${question}.”</li><li><strong>Point B.</strong> More detail.</li></ul>`
      + `<p>Answer ${question}, closing paragraph with the <a href="/legal/privacy">privacy policy</a>.</p>`;
  }),
]), '<ol><li>Last numbered item.</li></ol><p>The last line of the FAQ.</p>'].join('');

async function mockFaq(page, info, requiredOnOpen = false) {
  const { locale } = info.project.metadata;
  const { academic, common } = JSON.parse(fs.readFileSync(`src/locales/${locale}.json`, 'utf8'));
  await page.clock.install({ time: new Date('2026-11-30T12:00:00Z') });
  await academicFixture(page);
  await page.context().addCookies([{ name: 'stuhelper_csrf', value: member.csrf_token, url: info.project.use.baseURL }]);
  await page.route('**/api/v1/verification/me/school-data', route => route.fulfill({ json: { state: 'inactive' } }));

  const document = {
    slug: 'review-faq', title: 'Course review FAQ', version: 'SH-REVIEW-FAQ-1',
    effective_date: '2026-11-30', published_at: '2026-11-30T00:00:00Z',
    digest: 'a'.repeat(64), html: faqHtml, kind: 'help', locale, available_locales: [locale],
  };
  const reading = [];
  const publications = [];
  let confirmed = false;
  let required = requiredOnOpen;
  await page.route('**/api/v1/legal/documents/review-faq/reading-confirmation**', route => {
    const req = route.request();
    const method = req.method();
    const language = new URL(req.url()).searchParams.get('locale');
    reading.push({ method, language, body: req.postDataJSON(), csrf: !!req.headers()['x-csrf-token'] });
    if (method === 'GET') return route.fulfill({ json: { required: required && !confirmed, document } });
    if (method === 'POST') {
      return route.fulfill({ json: { document, available_at: '2026-11-30T12:00:00Z' } });
    }
    confirmed = true;
    return route.fulfill({ json: { slug: document.slug, version: document.version, locale, digest: document.digest, confirmed_at: '2026-11-30T12:01:00Z' } });
  });
  await page.route('**/api/v1/reviews', route => {
    const req = route.request();
    if (req.method() !== 'POST') return route.fallback();
    publications.push({ key: req.headers()['idempotency-key'], body: req.postDataJSON() });
    if (!confirmed) {
      required = true;
      return route.fulfill({ status: 409, json: { code: 'conflict', subcode: 'review_faq_confirmation_required' } });
    }
    return route.fulfill({ json: { id: 'first-review', state: 'published', revision: 1 } });
  });

  function requireNewVersion() {
    document.version = 'SH-REVIEW-FAQ-2';
    document.digest = 'b'.repeat(64);
    required = true;
    confirmed = false;
  }

  return { academic, common, document, locale, publications, reading, requireNewVersion };
}

async function fillReview(page, academic) {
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
  return { title, body, publish };
}

test('first course publication waits for the FAQ and sends unchanged content with a fresh key after confirmation', async ({ page }, info) => {
  const { academic, common, document, locale, publications, reading } = await mockFaq(page, info);
  await page.goto(`/courses/course?lang=${locale}`);
  await page.getByRole('main').getByRole('button', { name: academic.subject.writeCourse, exact: true }).click();
  const { title, body, publish } = await fillReview(page, academic);
  await publish.click();

  const dialog = page.getByRole('dialog', { name: academic.faq.title });
  const confirmation = dialog.getByRole('button', { name: academic.faq.confirm, exact: true });
  await expect(confirmation).toBeDisabled();
  await dialog.getByRole('button', { name: common.cancel, exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(title).toHaveValue('My first review');
  await expect(body).toHaveValue('Useful exercises throughout the course.');
  expect(publications).toHaveLength(1);
  expect(reading.map(({ method }) => method)).toEqual(['GET', 'GET', 'POST']);

  await publish.click();
  const scroller = dialog.locator('.faq-text');
  await expect(scroller).toBeVisible();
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

  expect(reading.map(({ method }) => method)).toEqual(['GET', 'GET', 'POST', 'GET', 'POST', 'PUT']);
  expect(reading.slice(0, -1).every(({ language }) => language === locale)).toBe(true);
  expect(reading.filter(({ method }) => method !== 'GET').every(({ csrf }) => csrf)).toBe(true);
  expect(reading.at(-1).body).toEqual({ version: document.version, locale, digest: document.digest, scrolled_to_end: true });
  expect(publications).toHaveLength(3);
  expect(publications.every(({ key }) => !!key)).toBe(true);
  expect(new Set(publications.map(({ key }) => key)).size).toBe(3);
  expect(publications.map(({ body: payload }) => payload)).toEqual(Array(3).fill(publications[0].body));
});

test('on a 320×360 screen the enabled FAQ confirmation stays inside the sheet and takes a real pointer press', async ({ page }, info) => {
  await page.setViewportSize({ width: 320, height: 360 });
  const { academic, locale, publications } = await mockFaq(page, info);

  await page.goto(`/courses/course?lang=${locale}`);
  await page.getByRole('main').getByRole('button', { name: academic.subject.writeCourse, exact: true }).click();
  const { publish } = await fillReview(page, academic);
  await publish.click();

  const dialog = page.getByRole('dialog', { name: academic.faq.title });
  const confirmation = dialog.getByRole('button', { name: academic.faq.confirm, exact: true });
  // Wait for the text before moving the clock, so the 20 seconds count from its arrival.
  await expect(dialog.locator('.faq-text')).toBeVisible();
  await page.clock.fastForward(20_000);
  await dialog.locator('.faq-text').focus();
  await page.keyboard.press('End');
  await expect(confirmation).toBeEnabled();
  // The last line of the text is really visible: inside the text region and the viewport, above
  // the actions, and the topmost element at its centre belongs to it.
  const last = await dialog.getByText('The last line of the FAQ.', { exact: true }).boundingBox();
  const region = await dialog.locator('.faq-text').boundingBox();
  const actions = await dialog.locator('.faq-actions').boundingBox();
  // The text region ends above the actions, so no line of it can slip under them.
  expect(region.y + region.height).toBeLessThanOrEqual(actions.y + 1);
  expect(last.y + last.height).toBeLessThanOrEqual(Math.min(region.y + region.height, actions.y, 360) + 1);
  expect(last.y).toBeGreaterThanOrEqual(region.y - 1);
  expect(await page.evaluate(([px, py]) => document.elementFromPoint(px, py)?.textContent, [last.x + last.width / 2, last.y + last.height / 2])).toBe('The last line of the FAQ.');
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

test('opening the course editor asks for FAQ confirmation without publishing', async ({ page }, info) => {
  const { academic, common, locale, publications, reading, requireNewVersion } = await mockFaq(page, info, true);
  const editorUrl = `/courses/course?write=1&lang=${locale}`;
  const writeDialog = page.getByRole('dialog', { name: academic.faq.titleWrite });
  const scroller = writeDialog.locator('.faq-text');
  const confirmReading = writeDialog.getByRole('button', { name: academic.faq.confirmRead, exact: true });

  await page.goto(editorUrl);
  await expect(scroller).toBeVisible();
  await expect(scroller).toHaveAttribute('dir', locale === 'ar-EG' ? 'rtl' : 'ltr');
  await expect(confirmReading).toBeDisabled();
  expect(publications).toHaveLength(0);
  await page.clock.fastForward(20_000);
  await scroller.evaluate(element => { element.scrollTop = element.scrollHeight; });
  await expect(writeDialog.getByText(academic.faq.readyWrite, { exact: true })).toBeVisible();
  await confirmReading.click();
  await expect(writeDialog).toHaveCount(0);
  await expect(page.locator('form.editor')).toBeVisible();
  expect(reading.map(({ method }) => method)).toEqual(['GET', 'GET', 'POST', 'PUT']);
  expect(publications).toHaveLength(0);

  requireNewVersion();
  await page.goto(editorUrl);
  await writeDialog.getByRole('button', { name: common.cancel, exact: true }).click();
  await expect(writeDialog).toHaveCount(0);
  const { title, body, publish } = await fillReview(page, academic);
  const rejected = page.waitForResponse(response => new URL(response.url()).pathname === '/api/v1/reviews' && response.request().method() === 'POST' && response.status() === 409);
  await publish.click();
  expect(await (await rejected).json()).toEqual({ code: 'conflict', subcode: 'review_faq_confirmation_required' });
  const publishDialog = page.getByRole('dialog', { name: academic.faq.title, exact: true });
  await expect(publishDialog.getByRole('button', { name: academic.faq.confirm, exact: true })).toBeDisabled();
  await expect(title).toHaveValue('My first review');
  await expect(body).toHaveValue('Useful exercises throughout the course.');
  expect(publications).toHaveLength(1);
});

test('the FAQ contents take keyboard focus to the chosen question with a visible focus ring', async ({ page }, info) => {
  // The contents rail shows beside the text from 960 pixels; both projects open it at that width.
  await page.setViewportSize({ width: 1280, height: 800 });
  // Without smooth scrolling the jump lands at once (and that path is the one checked here).
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const { academic, locale } = await mockFaq(page, info, true);
  await page.goto(`/courses/course?write=1&lang=${locale}`);
  const dialog = page.getByRole('dialog', { name: academic.faq.titleWrite });
  const scroller = dialog.locator('.faq-text');
  await expect(scroller).toBeVisible();
  const contents = dialog.getByRole('navigation', { name: academic.faq.contents });
  await expect(contents).toHaveAttribute('dir', locale === 'ar-EG' ? 'rtl' : 'ltr');
  await expect(contents.getByRole('button')).toHaveCount(13);
  await expect(contents.getByRole('button', { name: 'Principles' })).toBeVisible();

  const item = contents.getByRole('button', { name: 'Question 7', exact: true });
  await item.focus();
  await page.keyboard.press('Enter');
  const heading = scroller.getByRole('heading', { name: 'Question 7', exact: true });
  await expect(heading).toBeFocused();
  await expect(item).toHaveAttribute('aria-current', 'location');
  await expect(contents.locator('[aria-current]')).toHaveCount(1);
  expect(await heading.evaluate(element => getComputedStyle(element).outlineStyle)).toBe('solid');
  // The heading is in view near the top of the text region.
  const top = await heading.boundingBox(), region = await scroller.boundingBox();
  expect(top.y).toBeGreaterThanOrEqual(region.y);
  expect(top.y).toBeLessThan(region.y + region.height / 3);
  // A jump is not reading: the end and the time are still needed.
  await expect(dialog.getByRole('button', { name: academic.faq.confirmRead, exact: true })).toBeDisabled();
});

test('closing the FAQ that opened with the editor returns focus to the review form', async ({ page }, info) => {
  const { academic, locale } = await mockFaq(page, info, true);
  await page.goto(`/courses/course?lang=${locale}`);
  await page.getByRole('main').getByRole('button', { name: academic.subject.writeCourse, exact: true }).click();
  const dialog = page.getByRole('dialog', { name: academic.faq.titleWrite });
  await expect(dialog.locator('.faq-text')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => !!document.activeElement?.closest('form.editor'))).toBe(true);
});

// The FAQ that opens with the editor (?write=1) was not opened from anything in the form. Its
// opener is the standing review entry, or, on a direct link, the page's main region, which takes
// focus when the page loads. After Escape or confirmation focus goes to the first editor field.
async function openWithEditor(page, info, entry) {
  const faq = await mockFaq(page, info, true);
  if (entry === 'link') {
    await page.goto(`/courses/course?write=1&lang=${faq.locale}`);
  } else {
    const all = JSON.parse(fs.readFileSync(`src/locales/${faq.locale}.json`, 'utf8'));
    await page.route('**/api/v1/verification/me/school-data', route => route.fulfill({ json: { state: 'active', verified_at: '2026-11-26T00:00:00Z', authorized_through: { id: 'spring', year: 2026, season: 'spring' } } }));
    await page.route('**/api/v1/catalog/me/recent-courses', route => route.fulfill({ json: { items: [] } }));
    await page.goto(`/courses?lang=${faq.locale}`);
    await page.locator('header, .launcher-phone').getByRole('button', { name: faq.academic.subject.writeCourse, exact: true }).click();
    const launcher = page.getByRole('dialog', { name: all.academic.launcher.title, exact: true });
    await launcher.locator('.launcher-row:enabled').first().click();
  }
  const dialog = page.getByRole('dialog', { name: faq.academic.faq.titleWrite });
  await expect(dialog.locator('.faq-text')).toBeVisible();
  return { ...faq, dialog };
}

const focusInEditor = page => page.evaluate(() => {
  const active = document.activeElement;
  return !!active?.closest('form.editor') && active.matches('input, select, textarea, button');
});

async function closeWithEscape(page, info, entry) {
  const { dialog } = await openWithEditor(page, info, entry);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => focusInEditor(page)).toBe(true);
}

async function closeWithConfirmation(page, info, entry) {
  const { academic, dialog, publications } = await openWithEditor(page, info, entry);
  await page.clock.fastForward(20_000);
  await dialog.locator('.faq-text').evaluate(element => { element.scrollTop = element.scrollHeight; });
  await dialog.getByRole('button', { name: academic.faq.confirmRead, exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => focusInEditor(page)).toBe(true);
  expect(publications).toHaveLength(0);
}

test('the FAQ that opens with the editor from the review entry leaves focus on the first editor field after Escape', ({ page }, info) => closeWithEscape(page, info, 'launcher'));
test('the FAQ that opens with the editor from the review entry leaves focus on the first editor field after confirmation', ({ page }, info) => closeWithConfirmation(page, info, 'launcher'));
test('the FAQ that opens with the editor from a direct ?write=1 link leaves focus on the first editor field after Escape', ({ page }, info) => closeWithEscape(page, info, 'link'));
test('the FAQ that opens with the editor from a direct ?write=1 link leaves focus on the first editor field after confirmation', ({ page }, info) => closeWithConfirmation(page, info, 'link'));
