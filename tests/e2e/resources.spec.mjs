import process from 'node:process';
import path from 'node:path';
import fs from 'node:fs';
import { Buffer } from 'node:buffer';
import { expect, memberTest as test } from '../session-fixture.mjs';
import { fixture, routes } from './resource-fixture.mjs';
import { member } from './demo-fixture.mjs';

async function setup(page, info, target = '/resources?school_id=school&course_id=course', configure = () => {}) {
  const locale = info.project.metadata.locale;
  const all = JSON.parse(fs.readFileSync(`src/locales/${locale}.json`, 'utf8'));
  const s = fixture(), errors = [];
  configure(s);
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (e) => { if (/\[intlify\].*(Not found|Fall back)/i.test(e.text())) errors.push(e.text()); });
  await routes(page, s);
  await page.goto(`http://127.0.0.1:18787${target}${target.includes('?') ? '&' : '?'}lang=${locale}`);
  return { all, m: all.resources, s, errors, locale };
}
const posts = (s) => s.calls.filter((x) => x.path.endsWith('/requests') && x.method === 'POST');
async function layout(page, errors, locale) {
  await expect(page.locator('html')).toHaveAttribute('dir', locale === 'ar-EG' ? 'rtl' : 'ltr');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(errors).toEqual([]);
  if (process.env.RESOURCE_SCREENSHOTS && ((locale === 'zh-CN' && page.viewportSize().width > 800) || (locale === 'ar-EG' && page.viewportSize().width < 800)) && test.info().title.startsWith('configured')) {
    fs.mkdirSync(process.env.RESOURCE_SCREENSHOTS, { recursive: true });
    await page.screenshot({ path: path.join(process.env.RESOURCE_SCREENSHOTS, `web-${locale}.png`), fullPage: true });
  }
}
// Category names in the fixture exist in Chinese and English; other languages show Chinese.
const fixtureName = (locale, zh, en) => (locale === 'en-US' ? en : zh);
async function describe(page, m, title) {
  await page.getByLabel(m.editor.title, { exact: true }).fill(title);
  await page.getByRole('radio', { name: m.origin.kinds.original, exact: true }).check();
  await page.getByLabel(m.origin.accept, { exact: true }).check();
}

test('configured category field filters and grouping follow server configuration', async ({ page }, info) => {
  const { all, m, s, errors, locale } = await setup(page, info);
  await expect(page.getByRole('link', { name: 'Fixture notes', exact: true })).toBeVisible();
  await page.getByRole('button', { name: all.common.filters, exact: true }).click();
  await page.getByRole('combobox', { name: m.category, exact: true }).click();
  await page.getByRole('option', { name: fixtureName(locale, '自定义', 'Custom') }).click();
  await page.getByLabel(fixtureName(locale, '自定义年份', 'Custom year'), { exact: true }).fill('2025');
  await page.getByRole('dialog').getByRole('button', { name: m.browse.find, exact: true }).click();
  await expect(page.getByRole('heading', { name: new Intl.NumberFormat(locale, { useGrouping: false }).format(2025), exact: true })).toBeVisible();
  expect(s.calls.some((x) => x.query?.attributes === '{"edition":{"number":2025}}')).toBe(true);
  await layout(page, errors, locale);
});

test('a searchable list in the resource filter sheet scrolls with wheel or touch', async ({ page }, info) => {
  const state = fixture();
  await routes(page, state);
  const categories = Array.from({ length: 24 }, (_, i) => ({
    ...state.category, id: `category-${i}`, names: { 'zh-CN': `Category ${i}` },
  }));
  await page.route('**/api/v1/resources/categories*', route => route.fulfill({ json: { items: categories, next_cursor: '' } }));
  const { locale } = info.project.metadata;
  const all = JSON.parse(fs.readFileSync(`src/locales/${locale}.json`, 'utf8'));
  await page.goto(`/resources?lang=${locale}`);
  await page.getByRole('button', { name: all.common.filters, exact: true }).click();
  const sheet = page.getByRole('dialog', { name: all.common.filters, exact: true });
  const field = sheet.getByRole('combobox', { name: all.resources.category, exact: true });
  await field.click();
  const list = page.getByRole('listbox');
  const search = page.getByRole('textbox', { name: all.common.searchOptions });
  await expect(search).toBeFocused();
  const start = list.getByRole('option').nth(2);
  await expect(start).toBeInViewport();
  const box = await start.boundingBox();
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  if (info.project.use.hasTouch) {
    const session = await page.context().newCDPSession(page);
    await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    for (const distance of [10, 20, 30, 40, 50]) {
      await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y - distance }] });
    }
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await session.detach();
  } else {
    await page.mouse.move(x, y);
    await page.mouse.wheel(0, 200);
  }
  await expect.poll(() => list.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
  await expect(search).toBeInViewport();
  await search.fill('Category 23');
  await list.getByRole('option', { name: 'Category 23', exact: true }).click();
  await expect(field).toHaveText('Category 23');
  await sheet.getByRole('button', { name: all.resources.browse.find, exact: true }).click();
  await expect.poll(() => state.calls.some(call => call.query?.category_id === 'category-23')).toBe(true);
});

test('new resource explains why uploads are unavailable when there are no enabled categories', async ({ page }, info) => {
  const target = '/resources/new?school_id=school&course_id=course';
  const { m } = await setup(page, info, target);
  await page.route('**/api/v1/resources/categories*', route => route.fulfill({ json: { items: [], next_cursor: '' } }));
  await page.reload();
  await expect(page.getByText(m.editor.noCategories, { exact: true })).toBeVisible();
  await expect(page.getByLabel(m.editor.title, { exact: true })).toHaveCount(0);
});

test('upload uses current terms and retries the original metadata request', async ({ page }, info) => {
  const { all, m, s, errors, locale } = await setup(page, info);
  await page.getByRole('link', { name: m.upload, exact: true }).click();
  await expect(page.locator('.bound-course')).toContainText('Fixture course');
  await expect(page.getByRole('combobox', { name: all.academic.course, exact: true })).toHaveCount(0);
  await describe(page, m, 'Uploaded lecture');
  s.lose = true;
  await page.getByRole('button', { name: m.editor.create, exact: true }).click();
  await expect(page.getByText(all.common.uncertain, { exact: true })).toBeVisible();
  await expect(page.getByLabel(m.editor.title, { exact: true })).toHaveValue('Uploaded lecture');
  await page.getByRole('button', { name: all.common.retryOriginal, exact: true }).click();
  await expect(page.getByText(m.editor.saved, { exact: true })).toBeVisible();
  const posts = s.calls.filter((x) => x.path === '' && x.method === 'POST');
  expect(posts).toHaveLength(2);
  expect(posts[0].body.metadata.associations.course_id).toBe('course');
  expect(posts[0].key).toBe(posts[1].key);
  expect(posts[0].body).toEqual(posts[1].body);
  expect(posts[0].body.metadata.origin.consent).toEqual({ accepted: true, version: 'v1', digest: 'a'.repeat(64) });
  s.intake = { mode: 'paused', reason: 'storage_replica_space' };
  await page.getByLabel(m.editor.chooseFile, { exact: true }).setInputFiles({ name: 'lecture.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') });
  const paused = page.getByRole('status').filter({ hasText: all.errors.storage_replica_space });
  await expect(paused).toBeVisible();
  await expect(page.getByRole('button', { name: m.editor.send, exact: true })).toBeDisabled();
  expect(s.calls.filter(call => call.path === '/api/v1/media/uploads' && call.method === 'POST')).toHaveLength(0);
  s.intake = { mode: 'cos_only' };
  await paused.getByRole('button', {name: all.common.refresh}).click();
  await expect(paused).toHaveCount(0);
  await page.getByRole('button', { name: m.editor.send, exact: true }).click();
  await expect(page.getByText(m.editor.uploadState.attached, { exact: true })).toBeVisible();
  await page.getByRole('button', { name: m.editor.submit, exact: true }).click();
  await expect(page.getByText(m.versionState.pending, { exact: true })).toBeVisible();
  expect(s.calls.find((x) => x.path === '/api/v1/media/uploads')?.body.purpose).toBe('custom-profile');
  await layout(page, errors, locale);
});

test('choosing an earlier enrollment keeps its term and submits the chosen teacher', async ({ page }, info) => {
  await page.route('**/api/v1/verification/me/school-data', route => route.fulfill({ json: {
    state: 'active', verified_at: '2026-11-26T00:00:00Z', authorized_through: { id: 'spring', year: 2026, season: 'spring' },
  } }));
  const { all, m, s } = await setup(page, info, '/resources');
  await page.route('**/api/v1/catalog/me/enrollments**', route => route.fulfill({ json: [
    { id: 'newer', term_id: 'spring', term_order_key: 20261, teacher_ids: ['new-teacher'] },
    { id: 'older', term_id: 'fall', term_order_key: 20253, teacher_ids: ['first', 'second'] },
  ].map(row => ({ ...row, school_id: 'school', subject: 'synthetic', course_id: 'course', active: true })) }));
  await page.getByRole('link', { name: m.upload, exact: true }).click();
  await page.getByRole('button', { expanded: false }).filter({ hasText: m.editor.ownMore.split('{count}')[0] }).click();
  await page.getByRole('button', { name: /Fixture course.*Course second/ }).click();
  await expect(page.getByRole('combobox', { name: all.academic.course, exact: true })).toHaveValue('Fixture course');
  await expect(page.getByRole('combobox', { name: m.editor.term, exact: true })).toHaveValue('Course fall');
  await page.getByRole('group', { name: m.editor.ownTeachers }).getByRole('button', { name: 'Course second' }).click();
  await describe(page, m, 'Earlier term notes');
  await page.getByRole('button', { name: m.editor.create, exact: true }).click();
  await expect.poll(() => s.calls.find(call => call.method === 'POST' && call.path === '')?.body.metadata.associations)
    .toMatchObject({ course_id: 'course', term_id: 'fall', teacher_id: 'second' });
});

test('tags are added one at a time with Enter, a comma or leaving the field, and can be removed', async ({ page }, info) => {
  const { all, m, s, errors, locale } = await setup(page, info, '/resources/new?school_id=school&course_id=course');
  const tg = all.tags;
  await describe(page, m, 'Tagged notes');
  const field = page.getByRole('textbox', { name: m.editor.tags, exact: true });
  await field.fill('期末');
  await field.press('Enter');
  await field.fill('真题');
  await field.press(',');
  await field.fill('Week 3');
  // Leaving the field also keeps what was typed; a duplicate is not added twice.
  await page.getByLabel(m.editor.title, { exact: true }).click();
  await field.fill('期末');
  await field.press('Enter');
  const chips = page.getByRole('list', { name: m.editor.tags });
  await expect(chips.getByRole('listitem')).toHaveText(['期末', '真题', 'Week 3']);
  await expect(field).toHaveValue('');
  await chips.getByRole('button', { name: tg.remove.replace('{tag}', '真题') }).click();
  // Backspace in an empty field takes the last tag back for editing.
  await field.press('Backspace');
  await expect(field).toHaveValue('Week 3');
  await field.press('Enter');
  await field.fill('x'.repeat(65));
  await field.press('Enter');
  await expect(page.getByText(tg.tooLong.replace('{max}', '64'))).toBeVisible();
  await expect(field).toHaveValue('x'.repeat(65));
  await field.fill('');
  await page.getByRole('button', { name: m.editor.create, exact: true }).click();
  await expect(page.getByText(m.editor.saved, { exact: true })).toBeVisible();
  expect(s.calls.find((x) => x.path === '' && x.method === 'POST').body.metadata.tags).toEqual(['期末', 'Week 3']);
  await layout(page, errors, locale);
});

test('current denial clears resource data and request receipts survive navigation', async ({ page }, info) => {
  const { all, m, s, errors, locale } = await setup(page, info, '/resources/items/resource');
  await expect(page.getByRole('heading', { name: 'Fixture notes', exact: true })).toBeVisible();
  s.reject = true;
  await page.getByRole('button', { name: m.detail.download, exact: true }).click();
  await expect(page.getByRole('alert')).toContainText(all.errors.forbidden);
  await expect(page.getByRole('heading', { name: 'Fixture notes', exact: true })).toHaveCount(0);
  s.reject = false;
  await page.goto(`http://127.0.0.1:18787/me/requests?lang=${locale}`);
  await expect(page).toHaveURL(/\/me\/requests/);
  // The row button names its receipt; the details open in a side panel (a sheet on phones).
  const checkStatus = page.getByRole('button', { name: new RegExp(`^${all.me.checkStatus.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`) }).first();
  await checkStatus.click();
  await expect(page.getByText('Processed decision')).toBeVisible();
  await page.getByRole('button', { name: all.me.appeal, exact: true }).click();
  const reason = page.getByLabel(m.request.reason, { exact: true });
  await reason.fill('Additional authorization evidence');
  // Closing the panel keeps the typed appeal and returns focus to the row button.
  await page.keyboard.press('Escape');
  await expect(page.getByText('Processed decision')).toHaveCount(0);
  await expect(checkStatus).toBeFocused();
  await checkStatus.click();
  await expect(reason).toHaveValue('Additional authorization evidence');
  // A send whose answer is lost stays pending with this receipt across close and reopen, and
  // is resent with its original idempotency key.
  const posts = () => s.calls.filter((x) => x.path.endsWith('/requests') && x.method === 'POST');
  s.lose = true;
  await page.getByRole('button', { name: all.common.submit, exact: true }).click();
  await expect.poll(() => posts().length).toBe(1);
  await expect(page.getByRole('button', { name: all.common.retryOriginal, exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await checkStatus.click();
  await expect(reason).toHaveValue('Additional authorization evidence');
  await page.getByRole('button', { name: all.common.retryOriginal, exact: true }).click();
  await expect.poll(() => posts().length).toBe(2);
  await expect(page.getByText(m.request.received, { exact: true })).toBeVisible();
  expect(posts()[1].key).toBe(posts()[0].key);
  expect(posts()[1].body).toEqual(posts()[0].body);
  expect(posts()[0].body.previous_task_id).toBe('previous-task');
  await layout(page, errors, locale);
});

test('a kept appeal follows the latest receipt eligibility and only the original lost request may be resent', async ({ page }, info) => {
  const { all, m, s, errors, locale } = await setup(page, info, '/me/requests');
  const checkStatus = page.getByRole('button', { name: new RegExp(`^${all.me.checkStatus.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`) }).first();
  const reason = page.getByLabel(m.request.reason, { exact: true });
  const submit = page.getByRole('button', { name: all.common.submit, exact: true });
  const posts = () => s.calls.filter((x) => x.path.endsWith('/requests') && x.method === 'POST');
  await checkStatus.click();
  await page.getByRole('button', { name: all.me.appeal, exact: true }).click();
  await reason.fill('Typed before eligibility ended');
  await page.keyboard.press('Escape');
  // The receipt is read again and no longer allows an appeal: the unsent draft stays closed and
  // there is no way to send it.
  s.appealClosed = true;
  await checkStatus.click();
  await expect(page.getByText('Processed decision')).toBeVisible();
  await expect(page.getByRole('button', { name: all.me.appeal, exact: true })).toHaveCount(0);
  await expect(reason).toHaveCount(0);
  await expect(submit).toHaveCount(0);
  await page.keyboard.press('Escape');
  // Eligible again: the draft comes back as typed. Its send loses the answer, and then the
  // receipt stops allowing appeals while the outcome is unknown.
  s.appealClosed = false;
  await checkStatus.click();
  await expect(reason).toHaveValue('Typed before eligibility ended');
  s.lose = true;
  await submit.click();
  await expect.poll(() => posts().length).toBe(1);
  await page.keyboard.press('Escape');
  s.appealClosed = true;
  await checkStatus.click();
  // The form returns for the original request only: no new submission, a retry of the same one.
  await expect(reason).toHaveValue('Typed before eligibility ended');
  await expect(page.getByText(m.request.appealClosed, { exact: true })).toBeVisible();
  await expect(submit).toBeDisabled();
  expect(posts()).toHaveLength(1);
  await page.getByRole('button', { name: all.common.retryOriginal, exact: true }).click();
  await expect.poll(() => posts().length).toBe(2);
  await expect(page.getByText(m.request.received, { exact: true })).toBeVisible();
  expect(posts()[1].key).toBe(posts()[0].key);
  expect(posts()[1].body).toEqual(posts()[0].body);
  // Once received, reopening shows the accepted appeal even when the receipt allows appeals
  // again, and offers no new submission.
  await page.keyboard.press('Escape');
  s.appealClosed = false;
  await checkStatus.click();
  await expect(page.getByText('Processed decision')).toBeVisible();
  await expect(page.getByText(m.request.received, { exact: true })).toBeVisible();
  await expect(submit).toHaveCount(0);
  await expect(page.getByRole('button', { name: all.me.appeal, exact: true })).toHaveCount(0);
  expect(posts()).toHaveLength(2);
  await layout(page, errors, locale);
});

test('an accepted appeal is not sent again while the receipt still allows appeals, and a late answer updates the list', async ({ page }, info) => {
  const { all, m, s, errors, locale } = await setup(page, info, '/me/requests');
  const statusButtons = page.getByRole('button', { name: new RegExp(`^${all.me.checkStatus.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`) });
  const checkStatus = statusButtons.first();
  const reason = page.getByLabel(m.request.reason, { exact: true });
  const submit = page.getByRole('button', { name: all.common.submit, exact: true });
  const appeal = page.getByRole('button', { name: all.me.appeal, exact: true });
  const received = page.getByText(m.request.received, { exact: true });
  const posts = () => s.calls.filter((x) => x.path.endsWith('/requests') && x.method === 'POST');
  const lists = () => s.calls.filter((x) => x.path === '/requests' && x.method === 'GET');
  await expect(statusButtons).toHaveCount(1);

  // The answer arrives only after the panel was closed: the list still shows the new receipt.
  let release;
  s.hold = new Promise((resolve) => { release = resolve; });
  await checkStatus.click();
  await appeal.click();
  await reason.fill('Licence attached');
  await submit.click();
  await expect.poll(() => posts().length).toBe(1);
  await page.keyboard.press('Escape');
  await expect(reason).toHaveCount(0);
  const listed = lists().length;
  release();
  await expect.poll(() => lists().length).toBeGreaterThan(listed);
  await expect(statusButtons).toHaveCount(2);

  // The resources service accepts the appeal before moderation picks it up, so the original
  // receipt can still read can_appeal=true. The accepted appeal is shown, and nothing can send
  // the same appeal again with a new key.
  // The accepted form keeps only the receipt: the typed reason is released.
  const settled = lists().length;
  await checkStatus.click();
  await expect(page.getByText('Processed decision')).toBeVisible();
  await expect(received).toBeVisible();
  await expect(reason).toHaveCount(0);
  await expect(appeal).toHaveCount(0);
  await expect(submit).toHaveCount(0);
  await page.keyboard.press('Escape');
  await checkStatus.click();
  await expect(received).toBeVisible();
  await expect(submit).toHaveCount(0);
  expect(posts()).toHaveLength(1);
  // Reopening an already accepted receipt does not read the list again (which would jump back to
  // its first page).
  expect(lists().length).toBe(settled);
  expect(posts()[0].body.previous_task_id).toBe('previous-task');
  await layout(page, errors, locale);
});

test('an account change closes the request panel and leaves nothing the previous account typed', async ({ page }, info) => {
  // The clock lets the bell's unread count go stale, so the next refresh asks the server again.
  await page.clock.install();
  const { all, m, s, errors, locale } = await setup(page, info, '/me/requests');
  const checkStatus = page.getByRole('button', { name: new RegExp(`^${all.me.checkStatus.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`) }).first();
  const values = () => page.evaluate(() => [...document.querySelectorAll('input, textarea')].map((field) => field.value).join('\n'));
  const lists = () => s.calls.filter((x) => x.path === '/requests' && x.method === 'GET');
  await checkStatus.click();
  await page.getByRole('button', { name: all.me.appeal, exact: true }).click();
  await page.getByLabel(m.request.reason, { exact: true }).fill('Account A reason');
  await page.getByLabel(m.request.contact, { exact: true }).fill('Account A contact');
  await page.getByLabel(m.request.evidence, { exact: true }).fill('Account A evidence');
  await page.getByRole('button', { name: all.common.submit, exact: true }).click();
  await expect(page.getByText(m.request.received, { exact: true })).toBeVisible();
  // Once received, the form holds the receipt only, not what was typed.
  expect(await values()).not.toContain('Account A');

  // A second, unsent draft stays in the open panel while the session turns out to be account B.
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: m.detail.complain, exact: true }).click();
  await page.getByLabel(m.request.reason, { exact: true }).first().fill('Account A complaint');
  await checkStatus.click();
  await expect(page.getByText('Processed decision')).toBeVisible();
  const accountB = { ...member, profile: { ...member.profile, id: '00000000-0000-4000-8000-000000000002', nickname: 'Second student' } };
  let sessions = 0;
  await page.route('**/api/v1/auth/session', (route) => { sessions++; return route.fulfill({ json: accountB }); });
  await page.route('**/api/v1/notifications/unread-count', (route) => route.fulfill({ status: 403, json: { code: 'forbidden' } }));
  const listed = lists().length;
  // The bell refreshes when the page becomes visible; its 403 makes the session check again.
  await page.clock.fastForward(61_000);
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect.poll(() => sessions).toBeGreaterThan(0);
  // The panel closes, the old forms are gone, and the list is read again for account B.
  await expect(page.getByText('Processed decision')).toHaveCount(0);
  await expect(page.getByText(m.request.received, { exact: true })).toHaveCount(0);
  await expect.poll(() => lists().length).toBeGreaterThan(listed);
  expect(await values()).not.toContain('Account A');
  // Account B opens the same receipt with a fresh form.
  await page.unroute('**/api/v1/notifications/unread-count');
  await checkStatus.click();
  await expect(page.getByText('Processed decision')).toBeVisible();
  await expect(page.getByText(m.request.received, { exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: all.me.appeal, exact: true })).toBeVisible();
  expect(await values()).not.toContain('Account A');
  await layout(page, errors, locale);
});

test('another account on a resource page closes the withdrawal form the previous account was filling in', async ({ page }, info) => {
  await page.clock.install();
  const { m, s, errors, locale } = await setup(page, info, '/resources/items/resource?action=withdraw');
  const values = () => page.evaluate(() => [...document.querySelectorAll('input, textarea')].map((field) => field.value).join('\n'));
  await page.getByLabel(m.request.reason, { exact: true }).fill('Account A reason');
  await page.getByLabel(m.request.contact, { exact: true }).fill('Account A contact');
  await page.getByLabel(m.request.evidence, { exact: true }).fill('Account A evidence');
  const details = () => s.calls.filter((x) => x.path === '/items/resource' && x.method === 'GET').length;
  const read = details();
  let sessions = 0;
  await page.route('**/api/v1/auth/session', (route) => { sessions++; return route.fulfill({ json: { ...member, profile: { ...member.profile, id: '00000000-0000-4000-8000-000000000002', nickname: 'Second student' } } }); });
  await page.route('**/api/v1/notifications/unread-count', (route) => route.fulfill({ status: 403, json: { code: 'forbidden' } }));
  await page.clock.fastForward(61_000);
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect.poll(() => sessions).toBeGreaterThan(0);
  // The page is read again for account B, with no trace of A's unsent request.
  await expect.poll(details).toBeGreaterThan(read);
  await expect(page.getByRole('heading', { name: 'Fixture notes', exact: true })).toBeVisible();
  await expect.poll(values).not.toContain('Account A');
  expect(posts(s)).toHaveLength(0);
  await layout(page, errors, locale);
});

test('folder packages list every part and allow individual retry', async ({ page }, info) => {
  const { m, s, errors, locale } = await setup(page, info);
  await page.getByRole('button', { name: fixtureName(locale, '资料目录', 'Resource folder'), exact: true }).click();
  await page.getByRole('button', { name: m.browse.downloadFolder, exact: true }).click();
  await expect(page.getByRole('heading', { name: m.package.title, exact: true })).toBeVisible();
  const parts = page.getByRole('listitem').filter({ has: page.getByRole('button', { name: m.package.download, exact: true }) });
  await expect(parts).toHaveCount(2);
  await parts.first().getByRole('button', { name: m.package.download, exact: true }).click();
  await expect.poll(() => s.calls.filter((x) => x.path === '/packages/package/parts/1').length).toBe(1);
  await parts.first().getByRole('button', { name: m.package.download, exact: true }).click();
  await expect.poll(() => s.calls.filter((x) => x.path === '/packages/package/parts/1').length).toBe(2);
  expect(s.calls.find((x) => x.path === '/packages').body).toEqual({ directory_id: 'folder' });
  await layout(page, errors, locale);
});

test('a late folder package stays out of the next directory', async ({ page }, info) => {
  const { all, m, s, locale } = await setup(page, info);
  let release;
  const wait = new Promise(resolve => { release = resolve; });
  await page.route('**/api/v1/resources/packages', async route => {
    await wait;
    return route.fulfill({ json: {
      id: 'late-package',
      parts: [{ number: 1, bytes: 5, files: [s.file] }],
      expires_at: '2035-01-01T00:00:00Z',
    } });
  });
  const folder = page.getByRole('button', { name: fixtureName(locale, '资料目录', 'Resource folder'), exact: true });
  const makePackage = page.getByRole('button', { name: m.browse.downloadFolder, exact: true });
  await folder.click();
  try {
    const request = page.waitForRequest('**/api/v1/resources/packages');
    await makePackage.click();
    expect((await request).postDataJSON()).toEqual({ directory_id: 'folder' });
    await page.getByRole('button', { name: m.browse.root, exact: true }).click();
    await expect(folder).toBeVisible();
    await page.getByRole('button', { name: all.browse.batchDownload, exact: true }).click();
    const checkbox = page.getByRole('checkbox', { name: m.browse.select.replace('{title}', s.metadata.title), exact: true });
    await expect(checkbox).toBeDisabled();
    release();
    await expect(checkbox).toBeEnabled();
    await expect(page.getByRole('heading', { name: m.package.title, exact: true })).toHaveCount(0);
  } finally {
    release();
  }
});

test('reopening an inline preview requests current access and clears denied content', async ({ page }, info) => {
  const { m } = await setup(page, info, '/resources/items/resource');
  let attempts = 0;
  await page.route('**/api/v1/resources/items/resource/preview', route => {
    attempts++;
    return attempts === 3
      ? route.fulfill({ status: 403, json: { code: 'permission_denied' } })
      : route.fulfill({ body: attempts === 1 ? 'first' : 'later', headers: { 'content-type': 'application/octet-stream' } });
  });
  const preview = page.getByRole('button', { name: m.detail.preview, exact: true });
  const hide = page.getByRole('button', { name: m.detail.hidePreview, exact: true }).first();
  const content = page.locator('pre.preview-text');
  for (const text of ['first', 'later']) {
    await preview.click();
    await expect(content).toHaveText(text);
    await hide.click();
    await expect(content).toHaveCount(0);
  }
  await preview.click();
  await expect(preview).toHaveCount(0);
  await expect(content).toHaveCount(0);
  expect(attempts).toBe(3);
});

test('switching attachments discards a late preview and reopening rechecks access', async ({ page }, info) => {
  const { m, s } = await setup(page, info, '/resources/items/resource', (state) => {
    const second = { ...state.file, version_id: 'second-media-version', filename: 'updated-notes.txt' };
    state.resource = { ...state.resource, current: { ...state.version, files: [state.file, second] } };
  });
  const [first, second] = s.resource.current.files;
  const requested = [];
  let releaseFirst;
  const pendingFirst = new Promise(resolve => { releaseFirst = resolve; });
  await page.route('**/api/v1/resources/items/resource/preview**', async route => {
    const version = new URL(route.request().url()).searchParams.get('file_version_id');
    requested.push(version);
    if (version === first.version_id) {
      await pendingFirst;
      return route.fulfill({ body: 'late first attachment', contentType: 'text/plain' }).catch(() => {});
    }
    if (version === second.version_id && requested.filter(id => id === version).length === 1) {
      return route.fulfill({ body: 'second attachment', contentType: 'text/plain' });
    }
    return route.fulfill({ status: 403, json: { code: 'permission_denied' } });
  });
  const row = (file) => page.getByRole('listitem').filter({ hasText: file.filename });
  const content = page.locator('pre.preview-text');
  try {
    await row(first).getByRole('button', { name: m.detail.preview, exact: true }).click();
    await expect.poll(() => requested).toEqual([first.version_id]);
    await row(second).getByRole('button', { name: m.detail.preview, exact: true }).click();
    await expect(content).toHaveText('second attachment');
    releaseFirst();
    await row(second).getByRole('button', { name: m.detail.hidePreview, exact: true }).click();
    await expect(content).toHaveCount(0);
    await row(second).getByRole('button', { name: m.detail.preview, exact: true }).click();
    await expect(row(second)).toHaveCount(0);
    await expect(content).toHaveCount(0);
    expect(requested).toEqual([first.version_id, second.version_id, second.version_id]);
  } finally {
    releaseFirst();
  }
});

test('a sensitive-content rejection names the fields to revise and keeps the saved draft', async ({ page }, info) => {
  const locale = info.project.metadata.locale;
  const messages = JSON.parse(fs.readFileSync(`src/locales/${locale}.json`, 'utf8'));
  const s = fixture();
  s.resource = { ...s.resource, state: 'draft', current: undefined, proposal: { ...s.version, state: 'draft' } };
  await routes(page, s);
  const writes = [];
  await page.route('**/api/v1/resources/items/resource/submit', route => {
    writes.push(route.request().postDataJSON());
    return route.fulfill({ status: 400, json: { code: 'resources_sensitive_content' } });
  });
  await page.goto(`/resources/items/resource/edit?lang=${locale}`);
  await page.getByRole('button', { name: messages.resources.editor.submit, exact: true }).click();
  await expect(page.getByRole('alert')).toContainText(messages.errors.sensitive_content);
  await expect(page.getByText(messages.resources.editor.submitted, { exact: true })).toHaveCount(0);
  await page.locator('.stepper').getByRole('button', { name: messages.resources.editor.step1 }).click();
  await expect(page.getByLabel(messages.resources.editor.title, { exact: true })).toHaveValue(s.metadata.title);
  expect(writes).toEqual([{ revision: s.resource.revision }]);
});

test('a terminal delivery failure is named alongside the proposal without replacing the published file', async ({ page }, info) => {
  const locale = info.project.metadata.locale;
  const messages = JSON.parse(fs.readFileSync(`src/locales/${locale}.json`, 'utf8'));
  const s = fixture();
  s.resource = {
    ...s.resource,
    proposal: { ...s.version, id: 'failed-version', state: 'rejected', metadata: { ...s.metadata, title: 'Undelivered revision' } },
    operation_state: 'failed',
    operation_error_code: 'resources_publication_failed',
  };
  await routes(page, s);
  await page.goto(`/resources/items/resource?lang=${locale}`);
  await expect(page.getByRole('heading', { name: s.metadata.title, exact: true })).toBeVisible();
  const proposal = page.getByRole('region', { name: messages.resources.detail.proposalTitle });
  await expect(proposal.getByText('Undelivered revision', { exact: true })).toBeVisible();
  await expect(proposal.getByRole('status')).toContainText(messages.errors.publication_failed);
  await expect(page.getByRole('button', { name: messages.resources.detail.download, exact: true })).toBeVisible();
});

test('a storage write without a receipt checks the same upload before any retry', async ({ page }, info) => {
  const { all, m, s } = await setup(page, info, '/resources/new?school_id=school&course_id=course');
  await describe(page, m, 'Upload check');
  await page.getByRole('button', { name: m.editor.create, exact: true }).click();
  await expect(page.getByText(m.editor.saved, { exact: true })).toBeVisible();
  let puts = 0;
  await page.route('**/api/v1/media/uploads/*/content', route => {
    puts++;
    s.media.state = 'verifying';
    s.media.error_code = 'media_upload_result_unconfirmed';
    return route.fulfill({ status: 503, json: { code: 'media_upload_result_unconfirmed' } });
  });
  await page.getByLabel(m.editor.chooseFile, { exact: true }).setInputFiles({ name: '课程 讲义.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') });
  await page.getByRole('button', { name: m.editor.send, exact: true }).click();
  await expect(page.getByText(all.errors.upload_result_unconfirmed, { exact: true })).toBeVisible();
  await page.getByRole('button', { name: all.common.retry, exact: true }).click();
  await expect(page.getByText(m.editor.uploadState.verifying, { exact: true })).toBeVisible();
  await expect(page.getByText(all.errors.upload_result_unconfirmed, { exact: true })).toBeVisible();
  expect(puts).toBe(1);
  expect(s.calls.filter(call => call.path === '/api/v1/media/uploads' && call.method === 'POST')).toHaveLength(1);
});

test('owned file reuse avoids content transfer and keeps separate review', async ({ page }, info) => {
  const { all, m, s, errors, locale } = await setup(page, info, '/resources/new?school_id=school&course_id=course');
  await describe(page, m, 'Reused lecture');
  await page.getByRole('button', { name: m.editor.create, exact: true }).click();
  await expect(page.getByText(m.editor.saved, { exact: true })).toBeVisible();
  s.media.reused = true;
  s.media.state = 'verifying';
  await page.getByLabel(m.editor.chooseFile, { exact: true }).setInputFiles({ name: 'lecture.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') });
  await page.getByRole('button', { name: m.editor.send, exact: true }).click();
  await expect(page.getByText(m.editor.reusePending, { exact: true })).toBeVisible();
  const puts = () => s.calls.filter((x) => x.path?.startsWith('/api/v1/media') && x.method === 'PUT');
  expect(puts()).toHaveLength(0);
  s.media.state = 'ready';
  await page.getByRole('button', { name: all.common.retry, exact: true }).click();
  await expect(page.getByText(m.editor.reused, { exact: true })).toBeVisible();
  await expect(page.getByText(m.editor.uploadState.attached, { exact: true })).toBeVisible();
  expect(s.calls.filter((x) => x.path === '/api/v1/media/uploads')).toHaveLength(1);
  expect(s.calls.find((x) => x.path === '/api/v1/media/uploads').body.reuse_existing).toBe(true);
  expect(puts()).toHaveLength(0);
  await page.getByRole('button', { name: m.editor.submit, exact: true }).click();
  await expect(page.getByText(m.versionState.pending, { exact: true })).toBeVisible();
  await layout(page, errors, locale);
});

test('multiple attachments reuse completed uploads and replace a pending file without editing metadata', async ({ page }, info) => {
  const { all, m, s, errors, locale } = await setup(page, info, '/resources/items/resource/edit', state => {
    state.capabilities.max_resource_files = 10;
    state.resource = { ...state.resource, state: 'draft', current: undefined, proposal: { ...state.version, state: 'pending' } };
    state.uncertainFile = 'second.txt';
  });
  const content = (name) => ({ name, mimeType: 'text/plain', buffer: Buffer.from(name) });
  const fileWrites = () => s.calls.filter(call => call.path === '/items/resource/files' && call.method === 'PUT');
  const mediaWrites = () => s.calls.filter(call => call.path.endsWith('/content') && call.method === 'PUT');
  const review = page.getByRole('button', { name: m.editor.replaceAndResubmit, exact: true });
  await page.getByLabel(m.editor.chooseFile, { exact: true }).setInputFiles([content('first.txt'), content('second.txt')]);
  await review.click();
  await expect(page.getByText(all.errors.upload_result_unconfirmed, { exact: false })).toBeVisible();
  expect(fileWrites()).toHaveLength(0);
  expect(mediaWrites()).toHaveLength(2);

  s.uploads.get('upload-2').state = 'awaiting_approval';
  const saving = page.waitForRequest(request =>
    request.method() === 'PUT' && new URL(request.url()).pathname === '/api/v1/resources/items/resource/files',
  );
  await review.click();
  expect((await saving).headers()['x-stuhelper-resource-files']).toBe('1');
  await expect(page.getByText(m.editor.submitted, { exact: true })).toBeVisible();
  expect(fileWrites().map(call => call.body)).toEqual([{ revision: 2, submit: true, media_version_ids: ['media-version', 'media-1', 'media-2'] }]);
  expect(mediaWrites()).toHaveLength(2);
  await expect(page.getByText(/first\.txt/)).toBeVisible();
  await expect(page.getByText(/second\.txt/)).toBeVisible();

  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: m.editor.replaceNamedAttachment.replace('{name}', 'original-notes.txt'), exact: true }).click();
  await (await chooser).setFiles(content('replacement.txt'));
  await review.click();
  await expect.poll(() => fileWrites().length).toBe(2);
  expect(fileWrites()[1].body).toEqual({ revision: 3, submit: true, media_version_ids: ['media-3', 'media-1', 'media-2'] });
  expect(s.resource.proposal.metadata).toEqual(s.metadata);
  expect(s.calls.filter(call => call.path === '/items/resource' && call.method === 'PUT')).toHaveLength(0);
  expect(s.calls.filter(call => call.path === '/items/resource/submit')).toHaveLength(0);
  await expect(page.getByText(/replacement\.txt/)).toBeVisible();
  await expect(page.getByText(/first\.txt/)).toBeVisible();
  await expect(page.getByText(/second\.txt/)).toBeVisible();
  await layout(page, errors, locale);
});

test('the side list shows recently visited courses, filters by one and can be cleared', async ({ page }, info) => {
  const locale = info.project.metadata.locale;
  const b = JSON.parse(fs.readFileSync(`src/locales/${locale}.json`, 'utf8')).browse;
  const s = fixture(), deletes = [];
  await routes(page, s);
  await page.route('**/api/v1/catalog/me/recent-courses', (route) => {
    if (route.request().method() === 'DELETE') { deletes.push(1); return route.fulfill({ json: { cleared: true } }); }
    const items = deletes.length ? [] : [{ course: { id: 'course', kind: 'course', school_id: 'school', name: 'Visited course', credits: null, aliases: [], revision: 1, updated_at: '2026-11-15T00:00:00Z' }, visited_at: '2026-11-15T00:00:00Z', resource_count: 3 }];
    return route.fulfill({ json: { items, resources_state: 'available' } });
  });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`http://127.0.0.1:18787/resources?lang=${locale}`);
  const side = page.getByRole('navigation', { name: b.recentCourses });
  await side.getByRole('button', { name: /Visited course/ }).click();
  await expect(side.getByRole('button', { name: /Visited course/ })).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => s.calls.some((call) => call.path === '' && call.query?.course_id === 'course')).toBe(true);
  expect(new URL(page.url()).searchParams.has('course_id')).toBe(false);
  await side.getByRole('button', { name: b.clearRecent, exact: true }).click();
  await expect(side.getByText(b.noRecentCourses, { exact: true })).toBeVisible();
  expect(deletes).toHaveLength(1);
});

test('starting another upload after saving creates two independent drafts', async ({ page }, info) => {
  const { all, m, s } = await setup(page, info, '/resources');
  const drafts = new Map();
  await page.route('**/api/v1/resources', route => {
    if (route.request().method() !== 'POST') return route.fallback();
    const id = 'draft-' + (drafts.size + 1);
    const { metadata } = route.request().postDataJSON();
    drafts.set(id, metadata.title);
    return route.fulfill({ json: {
      ...s.resource, id, revision: 1, state: 'draft', current: undefined,
      proposal: { ...s.version, metadata, file: undefined, state: 'draft' },
    } });
  });
  const start = () => page.evaluate(() => document.querySelector('#app').__vue_app__.config.globalProperties.$router.push('/resources/new'));
  for (const [index, title] of ['First lecture', 'Second lecture'].entries()) {
    await start();
    await expect(page.getByLabel(m.editor.title, { exact: true })).toHaveValue('');
    await page.getByRole('combobox', { name: all.academic.course, exact: true }).click();
    await page.getByRole('option', { name: 'Fixture course' }).click();
    await describe(page, m, title);
    await page.getByRole('button', { name: m.editor.create, exact: true }).click();
    await expect(page).toHaveURL(new RegExp('/resources/items/draft-' + (index + 1) + '/edit$'));
    await expect(page.getByText(m.editor.saved, { exact: true })).toBeVisible();
  }
  expect([...drafts.entries()]).toEqual([['draft-1', 'First lecture'], ['draft-2', 'Second lecture']]);
  expect(s.calls.filter(call => call.method === 'PUT')).toEqual([]);
});

test('inline preview, directory picker, file-type filter, group order and expired package regeneration work together', async ({ page }, info) => {
  const { all, m, s, errors, locale } = await setup(page, info, '/resources');
  // Course name is resolved via lookup on rows even when recent-courses is empty.
  await expect(page.getByText(/Fixture course/)).toBeVisible();

  // Enter folder and click upload: directory_id travels in history state and preselects the folder.
  await page.getByRole('button', { name: fixtureName(locale, '资料目录', 'Resource folder'), exact: true }).click();
  await page.getByRole('link', { name: m.upload, exact: true }).click();
  await expect(page).toHaveURL(/\/resources\/new/);
  expect(new URL(page.url()).searchParams.has('directory_id')).toBe(false);
  await page.getByRole('combobox', { name: all.academic.course, exact: true }).fill('Fixture');
  await page.getByRole('option', { name: 'Fixture course' }).click();
  await page.getByRole('button', { name: fixtureName(locale, '资料目录', 'Resource folder'), exact: true }).click();
  await describe(page, m, 'Folder lecture');
  await page.getByRole('button', { name: m.editor.create, exact: true }).click();
  await expect(page.getByText(m.editor.saved, { exact: true })).toBeVisible();
  expect(s.calls.find((x) => x.path === '' && x.method === 'POST')?.body.metadata.directory_id).toBe('folder');

  // Inline preview and pending proposal inspection on DetailView.
  s.resource = {
    id: 'resource',
    revision: 3,
    state: 'published',
    current: s.version,
    proposal: { ...s.version, id: 'proposal-v2', metadata: { ...s.metadata, title: 'Updated lecture v2' }, state: 'pending' },
    download_allowed: true,
    access_reason: 'allowed',
    owned: true,
  };
  await page.goto(`http://127.0.0.1:18787/resources/items/resource?lang=${locale}`);
  await expect(page.getByText('Updated lecture v2', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: m.detail.preview, exact: true }).click();
  await expect(page.locator('pre.preview-text')).toHaveText('hello');
  expect(s.calls.some((x) => x.path === '/items/resource/preview')).toBe(true);

  // File-type filter (kept out of URL), deterministic descending group order, and expired package recreate.
  const older = { ...s.resource, id: 'res-2020', current: { ...s.version, id: 'v-2020', metadata: { ...s.metadata, title: 'Paper 2020', attributes: { edition: { number: 2020 } } } } };
  const newer = { ...s.resource, id: 'res-2025', current: { ...s.version, id: 'v-2025', metadata: { ...s.metadata, title: 'Paper 2025', attributes: { edition: { number: 2025 } } } } };
  await page.route('**/api/v1/resources?*', (route) => route.fulfill({ json: { items: [older, newer], next_cursor: '', total: 2 } }));
  const packageBodies = [];
  await page.route('**/api/v1/resources/packages', (route) => {
    packageBodies.push(route.request().postDataJSON());
    return route.fulfill({
      json: {
        id: `pkg-${packageBodies.length}`,
        parts: [{ number: 1, bytes: 5, files: [s.file] }],
        expires_at: packageBodies.length % 2 === 1 ? '2020-01-01T00:00:00Z' : '2035-01-01T00:00:00Z',
      },
    });
  });
  await page.goto(`http://127.0.0.1:18787/resources?lang=${locale}`);
  await page.getByRole('button', { name: fixtureName(locale, '自定义试卷', 'Custom papers'), exact: true }).click();
  const headings = page.locator('main h2.d-title');
  await expect(headings).toHaveCount(2);
  await expect(headings.nth(0)).toHaveText(new Intl.NumberFormat(locale, { useGrouping: false }).format(2025));
  await expect(headings.nth(1)).toHaveText(new Intl.NumberFormat(locale, { useGrouping: false }).format(2020));

  await page.getByRole('button', { name: all.common.filters, exact: true }).click();
  await page.getByRole('dialog').getByRole('combobox', { name: m.browse.fileType, exact: true }).click();
  await page.getByRole('option', { name: 'TXT', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: m.browse.find, exact: true }).click();
  await expect.poll(() => new URL(page.url()).searchParams.get('file_type')).toBe('txt');

  await page.getByRole('button', { name: fixtureName(locale, '资料目录', 'Resource folder'), exact: true }).click();
  await page.getByRole('button', { name: m.browse.downloadFolder, exact: true }).click();
  await expect(page.getByText(m.package.expiredNotice, { exact: true })).toBeVisible();
  await page.getByRole('button', { name: m.package.recreate, exact: true }).click();
  await expect(page.getByText(m.package.expiredNotice, { exact: true })).toHaveCount(0);
  expect(packageBodies).toEqual([{ directory_id: 'folder' }, { directory_id: 'folder' }]);

  await page.getByRole('button', { name: all.browse.batchDownload, exact: true }).click();
  await page.getByRole('checkbox', { name: /Paper 2025/ }).check();
  await page.getByRole('button', { name: all.browse.packDownload, exact: true }).click();
  await expect(page.getByText(m.package.expiredNotice, { exact: true })).toBeVisible();
  await page.getByRole('button', { name: all.browse.cancelSelection, exact: true }).click();
  await page.getByRole('button', { name: m.package.recreate, exact: true }).click();
  await expect(page.getByText(m.package.expiredNotice, { exact: true })).toHaveCount(0);
  expect(packageBodies.slice(2)).toEqual([{ resource_ids: ['res-2025'] }, { resource_ids: ['res-2025'] }]);

  // Own resources course name resolution & receipt resource_title display.
  await page.goto(`http://127.0.0.1:18787/me/resources?lang=${locale}`);
  await expect(page.getByText('Fixture course', { exact: true })).toBeVisible();
  await page.goto(`http://127.0.0.1:18787/me/requests?lang=${locale}`);
  await expect(page.getByText('Fixture notes', { exact: true })).toBeVisible();
  await layout(page, errors, locale);
});

test('transient list download failures toast in place', async ({ page }, info) => {
  const { all, errors, locale } = await setup(page, info);
  await page.route('**/api/v1/resources/items/resource/download', (route) => route.fulfill({ status: 503, json: { code: 'unavailable' } }));
  // Download is a visible row button at every width.
  await page.getByRole('button', { name: all.browse.downloadItem.replace('{p0}', 'Fixture notes'), exact: true }).click();
  await expect(page.getByText(all.errors.unavailable, { exact: true })).toBeVisible();
  await expect(page).toHaveURL(/\/resources(\?|$)/);
  await layout(page, errors, locale);
});

function unpublishedProposal(state) {
  return (s) => {
    s.resource = {
      ...s.resource, current: undefined, state: 'draft', download_allowed: false,
      access_reason: 'not_published', proposal: { ...s.version, state },
    };
  };
}

function resourceMenu(page, all) {
  return page.getByRole('button', { name: all.browse.moreActionsFor.replace('{p0}', 'Fixture notes'), exact: true });
}

async function confirmOwnerAction(page, m, action) {
  const dialog = page.getByRole('dialog', { name: m.owner[`${action}Title`], exact: true });
  await dialog.getByRole('button', { name: m.owner[action], exact: true }).click();
  return dialog;
}

test('own resource rows withdraw pending review and delete the resulting draft', async ({ page }, info) => {
  const { all, m, s, errors, locale } = await setup(page, info, '/me/resources', unpublishedProposal('pending'));
  await resourceMenu(page, all).click();
  await expect(page.getByRole('menuitem', { name: all.me.requestWithdrawal, exact: true })).toHaveCount(0);
  await expect(page.getByRole('menuitem', { name: m.owner.delete, exact: true })).toHaveCount(0);
  await page.getByRole('menuitem', { name: m.owner.withdraw, exact: true }).click();
  const withdraw = page.waitForRequest(request => request.method() === 'POST' && new URL(request.url()).pathname.endsWith('/items/resource/withdraw'));
  await expect(await confirmOwnerAction(page, m, 'withdraw')).toBeHidden();
  expect((await withdraw).headers()['x-stuhelper-resource-files']).toBe('1');
  await resourceMenu(page, all).click();
  await expect(page.getByRole('menuitem', { name: m.owner.withdraw, exact: true })).toHaveCount(0);
  await page.getByRole('menuitem', { name: m.owner.delete, exact: true }).click();
  await expect(await confirmOwnerAction(page, m, 'delete')).toBeHidden();
  await expect(page.getByRole('link', { name: 'Fixture notes', exact: true })).toHaveCount(0);
  await expect(page).toHaveURL(/\/me\/resources(?:\?|$)/);
  const writes = s.calls.filter(({ method }) => method === 'POST' || method === 'DELETE');
  expect(writes).toEqual([
    expect.objectContaining({ method: 'POST', path: '/items/resource/withdraw', body: { revision: 2 }, key: expect.any(String) }),
    expect.objectContaining({ method: 'DELETE', path: '/items/resource', query: { revision: '3' }, key: expect.any(String) }),
  ]);
  await layout(page, errors, locale);
});

test('pending resource detail explains unavailable download and becomes editable after withdrawal', async ({ page }, info) => {
  const { m, s, errors, locale } = await setup(page, info, '/resources/items/resource', unpublishedProposal('pending'));
  await expect(page.getByText(m.access.not_published, { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: m.detail.download, exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: m.detail.requestOwner, exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: m.owner.withdraw, exact: true }).click();
  await expect(await confirmOwnerAction(page, m, 'withdraw')).toBeHidden();
  await expect(page.getByRole('button', { name: m.owner.delete, exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: m.owner.withdraw, exact: true })).toHaveCount(0);
  await expect(page.getByRole('link', { name: m.edit, exact: true })).toHaveAttribute('href', '/resources/items/resource/edit');
  expect(s.resource.proposal.state).toBe('draft');
  await expect(page).toHaveURL(/\/resources\/items\/resource(?:\?|$)/);
  await layout(page, errors, locale);
});

test('deleting a never-published rejected resource from detail returns to my resources', async ({ page }, info) => {
  const { m, s, errors, locale } = await setup(page, info, '/resources/items/resource', unpublishedProposal('rejected'));
  await page.getByRole('button', { name: m.owner.delete, exact: true }).click();
  await confirmOwnerAction(page, m, 'delete');
  await expect(page).toHaveURL(/\/me\/resources(?:\?|$)/);
  await expect(page.getByRole('link', { name: 'Fixture notes', exact: true })).toHaveCount(0);
  expect(s.calls.find(({ method }) => method === 'DELETE')).toMatchObject({ path: '/items/resource', query: { revision: '2' }, key: expect.any(String) });
  await layout(page, errors, locale);
});

test('refused deletion displays the server conflict and leaves the draft listed', async ({ page }, info) => {
  const { all, m, s, errors, locale } = await setup(page, info, '/me/resources', (state) => {
    unpublishedProposal('draft')(state);
    state.refuseDelete = true;
  });
  await resourceMenu(page, all).click();
  await page.getByRole('menuitem', { name: m.owner.delete, exact: true }).click();
  const dialog = await confirmOwnerAction(page, m, 'delete');
  await expect(dialog.getByRole('alert')).toHaveText(all.errors.conflict);
  await dialog.getByRole('button', { name: all.common.cancel, exact: true }).click();
  await expect(page.getByRole('link', { name: 'Fixture notes', exact: true })).toBeVisible();
  expect(s.calls.filter(({ method }) => method === 'DELETE')).toHaveLength(1);
  await layout(page, errors, locale);
});

test('published resource opens the takedown form with My requests in its actions before and after submission', async ({ page }, info) => {
  const { all, m, s, errors, locale } = await setup(page, info, '/me/resources');
  await resourceMenu(page, all).click();
  await expect(page.getByRole('menuitem', { name: m.owner.withdraw, exact: true })).toHaveCount(0);
  await expect(page.getByRole('menuitem', { name: m.owner.delete, exact: true })).toHaveCount(0);
  await page.getByRole('menuitem', { name: all.me.requestWithdrawal, exact: true }).click();
  const reason = page.getByLabel(m.request.reason, { exact: true });
  const form = page.locator('form').filter({ has: reason });
  const actions = form.locator('.form-actions');
  const submit = actions.getByRole('button', { name: all.common.submit, exact: true });
  const requests = actions.getByRole('link', { name: all.me.requests, exact: true });
  await reason.fill('Fixture takedown request');
  await expect(submit).toBeEnabled();
  await expect(requests).toBeVisible();
  await expect(requests).toHaveClass('btn');
  await expect(requests).toHaveAttribute('href', '/me/requests');
  const submitBox = await submit.boundingBox();
  const requestsBox = await requests.boundingBox();
  expect(Math.abs(submitBox.y - requestsBox.y)).toBeLessThan(2);
  expect(locale === 'ar-EG' ? submitBox.x - requestsBox.x : requestsBox.x - submitBox.x).toBeGreaterThan(0);
  await layout(page, errors, locale);
  const screenshots = process.env.RESOURCE_REQUEST_SCREENSHOTS;
  if (screenshots) {
    await actions.scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(screenshots, `${info.project.name}-before.png`) });
  }

  await submit.click();
  await expect(form.getByText(m.request.received, { exact: true })).toBeVisible();
  await expect(submit).toHaveCount(0);
  await expect(requests).toBeVisible();
  await expect(requests).toHaveClass('btn');
  if (screenshots) {
    await actions.scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(screenshots, `${info.project.name}-after.png`) });
  }
  expect(posts(s)).toEqual([
    expect.objectContaining({ path: '/items/resource/requests', body: { kind: 'withdrawal', reason: 'Fixture takedown request', evidence: [] }, key: expect.any(String) }),
  ]);
  await requests.click();
  await expect(page).toHaveURL(/\/me\/requests(?:\?|$)/);
  await layout(page, errors, locale);
});

test('a signed-in rights holder can file a complaint when resource details are denied', async ({ page }, info) => {
  const state = fixture();
  await routes(page, state);
  await page.route('**/api/v1/resources/items/resource', route => route.fulfill({ status: 403, json: { code: 'resources_permission_denied' } }));
  const { locale } = info.project.metadata;
  const all = JSON.parse(fs.readFileSync(`src/locales/${locale}.json`, 'utf8'));
  await page.goto(`http://127.0.0.1:18787/resources/items/resource?lang=${locale}`);
  await page.getByRole('button', { name: all.resources.detail.complain }).click();
  const reason = page.getByLabel(all.resources.request.reason, { exact: true });
  const submit = page.getByRole('button', { name: all.common.submit, exact: true });
  await reason.fill('Fixture rights claim');
  await page.getByLabel(all.resources.request.contact, { exact: true }).fill('fixture@example.invalid');
  await page.getByLabel(all.resources.request.evidence, { exact: true }).fill('Fixture ownership evidence');
  // A complaint needs a violation type, picked from a sheet that lays out every category.
  await expect(submit).toBeDisabled();
  await page.getByRole('button', { name: all.violation.label, exact: true }).click();
  const picker = page.getByRole('dialog', { name: all.violation.pick, exact: true });
  const copyright = picker.getByRole('button', { name: all.violation.categories.copyright.name, exact: true });
  await expect(copyright).toHaveAccessibleDescription(all.violation.categories.copyright.hint);
  await copyright.click();
  await expect(picker).toHaveCount(0);
  await expect(page.getByText(all.violation.categories.copyright.hint, { exact: true })).toBeVisible();
  const posts = () => state.calls.filter(call => call.path === '/items/resource/requests' && call.method === 'POST');
  const atLimit = '😀'.repeat(2000);
  const overLimit = atLimit + '😀';
  const number = new Intl.NumberFormat(locale);
  await reason.fill(overLimit);
  expect((await reason.inputValue()) === overLimit).toBe(true);
  await expect(reason).toHaveAttribute('aria-invalid', 'true');
  await expect(reason).toHaveAccessibleDescription(`${number.format(2001)} / ${number.format(2000)}`);
  await expect(submit).toBeDisabled();
  await reason.evaluate((field) => field.form.requestSubmit());
  expect(posts()).toHaveLength(0);

  await reason.fill(atLimit);
  await expect(reason).toHaveAccessibleDescription(`${number.format(2000)} / ${number.format(2000)}`);
  await expect(submit).toBeEnabled();
  await submit.click();
  await expect(page.getByText(all.resources.request.received)).toBeVisible();
  expect(posts().map(call => [call.body.kind, call.body.category])).toEqual([['complaint', 'copyright']]);
  expect(posts()[0].body.reason === atLimit).toBe(true);
});

test('an uploader can correct owned metadata using its saved category when category browsing is denied', async ({ page }, info) => {
  const state = fixture();
  const saved = structuredClone(state.metadata);
  await routes(page, state);
  await page.route('**/api/v1/verification/summary{,?*}', route => route.fulfill({ json: {
    campus_eligibility: false, teacher_verified: false, identity_verified: false,
    evaluated_at: '2026-11-01T00:00:00Z', revision: 1, next_evaluation_at: null,
  } }));
  await page.route('**/api/v1/resources/categories?**', route => route.fulfill({ status: 403, json: { code: 'permission_denied' } }));
  const locale = info.project.metadata.locale;
  const m = JSON.parse(fs.readFileSync(`src/locales/${locale}.json`, 'utf8')).resources;
  await page.goto(`http://127.0.0.1:18787/resources/items/resource/edit?lang=${locale}`);
  await page.locator('.stepper').getByRole('button', { name: m.editor.step1 }).click();
  await expect(page.getByLabel(m.editor.title, { exact: true })).toHaveValue(saved.title);
  await page.getByLabel(m.editor.title, { exact: true }).fill('Corrected title');
  await page.getByRole('button', { name: m.editor.saveChanges, exact: true }).click();
  await expect.poll(() => state.resource.proposal?.metadata.title).toBe('Corrected title');
  expect(state.resource.proposal.metadata).toEqual({ ...saved, title: 'Corrected title' });
  expect(state.resource.current.metadata.title).toBe(saved.title);
  expect(state.calls.filter(call => call.method === 'PUT' && call.path === '/items/resource')).toHaveLength(1);
});

test('course suggestions load on opening the picker and closing discards a pending search', async ({ page }, info) => {
  const searches = [];
  page.on('request', request => {
    const url = new URL(request.url());
    if (url.pathname === '/api/v1/catalog/directory' && url.searchParams.get('kind') === 'course') searches.push(url.searchParams.get('q') ?? '');
  });
  await page.clock.install();
  const { all } = await setup(page, info, '/resources/new');
  const picker = page.getByRole('combobox', { name: all.academic.course, exact: true });
  await expect(picker).toBeVisible();
  await page.clock.fastForward(1000);
  expect(searches).toEqual([]);
  await picker.click();
  await expect(page.getByRole('option', { name: /Fixture course.*C101/ })).toBeVisible();
  await picker.fill('discarded');
  await picker.press('Escape');
  await expect(picker).toHaveAttribute('aria-expanded', 'false');
  await page.clock.fastForward(1000);
  expect(searches).toEqual(['']);
  await picker.click();
  await expect(page.getByRole('option', { name: /Fixture course.*C101/ })).toBeVisible();
  expect(searches).not.toContain('discarded');
});

test('the filter sheet does not follow the reader to another page and is closed on return', async ({ page }, info) => {
  const { all, errors } = await setup(page, info);
  await expect(page.getByRole('link', { name: 'Fixture notes', exact: true })).toBeVisible();
  // Visit another page and come back so the list is the kept instance, then leave it with the sheet open.
  await page.locator('a[href="/courses"]:visible').first().click();
  await expect(page).toHaveURL(/\/courses/);
  await page.goBack();
  await expect(page).toHaveURL(/\/resources/);
  await page.getByRole('button', { name: all.common.filters, exact: true }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.goForward();
  await expect(page).toHaveURL(/\/courses/);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(await page.evaluate(() => getComputedStyle(document.body).pointerEvents)).not.toBe('none');
  await page.goBack();
  await expect(page.getByRole('link', { name: 'Fixture notes', exact: true })).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('editing an original resource asks again when its consent was given to older terms', async ({ page }, info) => {
  const locale = info.project.metadata.locale;
  const m = JSON.parse(fs.readFileSync(`src/locales/${locale}.json`, 'utf8')).resources;
  const state = fixture();
  await routes(page, state);
  const open = async (consent) => {
    state.metadata.origin = { kind: 'original', consent };
    await page.goto(`http://127.0.0.1:18787/resources/items/resource/edit?lang=${locale}`);
    await page.locator('.stepper').getByRole('button', { name: m.editor.step1 }).click();
    return page.getByLabel(m.origin.accept, { exact: true });
  };
  // The fixture serves terms v1; a consent to v0 must not stay ticked.
  await expect(await open({ accepted: true, version: 'v0', digest: 'b'.repeat(64) })).not.toBeChecked();
  await expect(await open({ accepted: true, version: 'v1', digest: 'a'.repeat(64) })).toBeChecked();
});

test('on a 320px screen a long request state and its action stay inside the request row', async ({ page }, info) => {
  await page.setViewportSize({ width: 320, height: 640 });
  const { m, s, errors, locale } = await setup(page, info, '/me/resources');
  s.receipt = { ...s.receipt, state: 'decided', resource_title: 'Fixture notes with a long descriptive title for the narrow row' };
  await page.goto(`http://127.0.0.1:18787/me/requests?lang=${locale}`);
  const row = page.locator('.request-row').first();
  await expect(row.getByText(m.request.state.decided, { exact: true })).toBeVisible();
  const box = await row.boundingBox();
  // Every piece (title, time, state tag and the button) lies inside the row and the viewport.
  const pieces = await row.locator('.row-title, .row-meta > *, .tag, .status-button').evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().toJSON()));
  for (const piece of pieces) {
    expect(piece.left).toBeGreaterThanOrEqual(box.x - 1);
    expect(piece.right).toBeLessThanOrEqual(Math.min(box.x + box.width, 320) + 1);
  }
  // The text column and the action do not overlap; the button takes a real press.
  const meta = await row.locator('.row-meta').boundingBox(), button = await row.locator('.status-button').boundingBox();
  expect(button.y).toBeGreaterThanOrEqual(meta.y + meta.height - 1);
  await page.mouse.click(button.x + button.width / 2, button.y + button.height / 2);
  await expect(page.getByText('Processed decision')).toBeVisible();
  await layout(page, errors, locale);
});

test('late enrollment defaults do not count as edits to a bound resource', async ({ page }, info) => {
  await page.route('**/api/v1/verification/me/school-data', route => route.fulfill({ json: { state: 'active' } }));
  const { m } = await setup(page, info);
  let release;
  const blocked = new Promise(resolve => { release = resolve; });
  await page.route('**/api/v1/catalog/me/enrollments**', async route => {
    await blocked;
    await route.fulfill({ json: [{ id: 'own', term_id: 'spring', teacher_ids: ['first'], school_id: 'school', subject: 'synthetic', course_id: 'course', active: true }] });
  });
  await page.getByRole('link', { name: m.upload, exact: true }).click();
  await expect(page.locator('.bound-course')).toContainText('Fixture course');
  release();
  await expect(page.locator('.bound-course')).toContainText('Course spring');
  const guarded = () => page.evaluate(() => !window.dispatchEvent(new Event('beforeunload', { cancelable: true })));
  expect(await guarded()).toBe(false);
  await page.getByLabel(m.editor.title, { exact: true }).fill('Notes');
  expect(await guarded()).toBe(true);
});

test('PDF preview keeps the rendered page when opening and closing fullscreen', async ({ page }, info) => {
  const { m, errors, locale } = await setup(page, info, '/resources/items/resource', (state) => {
    Object.assign(state.file, { filename: 'sample.pdf', content_type: 'application/pdf', size: 1024 });
  });
  const objects = [
    '<</Type/Catalog/Pages 2 0 R>>',
    '<</Type/Pages/Kids[3 0 R 4 0 R]/Count 2/MediaBox[0 0 300 400]>>',
    '<</Type/Page/Parent 2 0 R>>',
    '<</Type/Page/Parent 2 0 R>>',
  ];
  let pdf = '%PDF-1.4\n', xref = 'xref\n0 5\n0000000000 65535 f \n';
  objects.forEach((object, index) => {
    xref += String(pdf.length).padStart(10, '0') + ' 00000 n \n';
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  pdf += xref + `trailer\n<</Root 1 0 R/Size 5>>\nstartxref\n${pdf.length}\n%%EOF`;
  let reads = 0;
  const workers = [];
  page.on('request', request => {
    if (request.url().includes('/assets/pdf.worker.')) workers.push(request.url());
  });
  await page.route('**/api/v1/resources/items/resource/preview', route => {
    reads++;
    return route.fulfill({ body: pdf, contentType: 'application/pdf' });
  });
  await page.getByRole('button', { name: m.detail.preview, exact: true }).click();
  const canvas = page.locator('.pdf-preview canvas');
  await expect(canvas).toBeVisible();
  await page.locator('.pdf-preview button').last().click();
  await expect(canvas).toBeVisible();
  const second = await canvas.elementHandle();
  await page.getByRole('button', { name: m.detail.fullscreenPreview }).click();
  await expect(page.getByRole('dialog').locator('canvas')).toBeVisible();
  await expect(page.getByRole('dialog').locator('.pdf-preview button').last()).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(canvas).toBeVisible();
  expect(await second.evaluate(el => el.isConnected)).toBe(true);
  expect(reads).toBe(1);
  expect(workers).toHaveLength(1);
  await layout(page, errors, locale);
});
