import fs from 'node:fs';
import { fixture as academicFixture } from './academic-fixture.mjs';
import { member } from './demo-fixture.mjs';
import { expect, memberTest as test } from '../session-fixture.mjs';

const time = new Date('2026-11-30T08:00:00Z');
const until = new Date(time.getTime() + 120_000).toISOString();
const caseId = 'fixture-reading-case';
const appealPath = `/api/v1/reviews/me/reading-cases/${caseId}/appeals`;
const message = 'Please review my reading restriction.';

function catalogue(locale) {
  return JSON.parse(fs.readFileSync(`src/locales/${locale}.json`, 'utf8'));
}

function timeMessage(text) {
  return new RegExp(text.split('{time}').map(RegExp.escape).join('.+'));
}

test('a temporary reading restriction offers an appeal and community reading returns after expiry', async ({ page }, info) => {
  const { locale } = info.project.metadata;
  const { academic, common, errors } = catalogue(locale);
  const access = academic.readingAccess;
  await page.clock.install({ time });
  await academicFixture(page);
  await page.context().addCookies([{ name: 'stuhelper_csrf', value: member.csrf_token, url: info.project.use.baseURL }]);

  const paused = { state: 'temporary', case_id: caseId, until, appeal_path: appealPath };
  let restricted = true;
  const writes = [];
  let statusReads = 0;
  await page.route('**/api/v1/reviews?*', route => restricted
    ? route.fulfill({ status: 403, json: { code: 'reading_suspended', ...paused } })
    : route.fallback());
  await page.route('**/api/v1/reviews/me/reading-restriction', route => {
    statusReads++;
    return route.fulfill({ json: restricted ? paused : { state: 'clear' } });
  });
  await page.route(`**${appealPath}`, route => {
    const req = route.request();
    expect(req.method()).toBe('POST');
    writes.push({ key: req.headers()['idempotency-key'], csrf: req.headers()['x-csrf-token'], body: req.postDataJSON() });
    if (writes.length === 1) return route.abort();
    return route.fulfill({ status: 202, json: { appeal_id: 'fixture-appeal', submitted_at: time.toISOString() } });
  });

  const course = `/courses/course?lang=${locale}`;
  await page.goto(course);
  const notice = page.getByRole('alert').filter({ hasText: errors.reading_suspended }).first();
  const details = notice.getByRole('link', { name: errors.readingSuspendedDetails, exact: true });
  await expect(details).toBeVisible();
  await expect(notice.getByRole('button', { name: common.retry, exact: true })).toHaveCount(0);
  await details.focus();
  await details.press('Enter');

  await expect(page).toHaveURL(/\/me\/reading-access(?:\?|$)/);
  await expect(page.getByRole('heading', { name: access.title, exact: true })).toBeVisible();
  await expect(page.getByRole('status').filter({ hasText: timeMessage(access.temporary) })).toBeVisible();
  await expect(page.getByText(access.case.replace('{id}', caseId), { exact: true })).toBeVisible();
  const form = page.getByRole('textbox', { name: access.appealLabel, exact: true });
  const submit = page.getByRole('button', { name: access.appeal, exact: true });
  await expect(form).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', locale);
  await expect(page.locator('html')).toHaveAttribute('dir', locale === 'ar-EG' ? 'rtl' : 'ltr');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await expect(submit).toBeDisabled();
  await form.fill(message);
  await submit.click();
  await expect(page.getByRole('alert').filter({ hasText: common.uncertain })).toBeVisible();
  await expect(form).toHaveValue(message);
  await expect(submit).toBeDisabled();
  await page.getByRole('button', { name: common.retryOriginal, exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: timeMessage(access.appealed) })).toBeVisible();
  expect(writes).toHaveLength(2);
  expect(writes[0].key).toBeTruthy();
  expect(writes[0].csrf).toBe(member.csrf_token);
  expect(writes[0].body).toEqual({ message });
  expect(writes[1]).toEqual(writes[0]);

  expect(statusReads).toBe(1);
  restricted = false;
  await page.clock.fastForward(121_000);
  await expect(page.getByText(access.clear, { exact: true })).toBeVisible();
  expect(statusReads).toBe(2);

  await page.goto(course);
  await expect(page.getByText('A student review', { exact: true })).toBeVisible();
});

test('the same reading appeal stays visible after reload and a resolved case has no form', async ({ page }, info) => {
  const { locale } = info.project.metadata;
  const { academic } = catalogue(locale);
  const access = academic.readingAccess;
  await academicFixture(page);
  const receipt = { appeal_id: 'fixture-appeal', submitted_at: time.toISOString() };
  let stage = 'awaiting_review';
  let writes = 0;
  await page.route('**/api/v1/reviews/me/reading-restriction', route => route.fulfill({ json: {
    state: stage === 'resolved' ? 'clear' : 'permanent',
    case_id: caseId,
    case_stage: stage,
    ...(stage === 'awaiting_review' ? { appeal_path: appealPath } : { appeal: receipt }),
  } }));
  await page.route(`**${appealPath}`, route => {
    expect(route.request().postDataJSON()).toEqual({ message });
    writes++;
    stage = 'appealed';
    return route.fulfill({ status: 202, json: receipt });
  });

  await page.goto(`/me/reading-access?lang=${locale}`);
  const form = page.getByRole('textbox', { name: access.appealLabel, exact: true });
  const accepted = page.getByRole('status').filter({ hasText: timeMessage(access.appealed) });
  await form.fill(message);
  await page.getByRole('button', { name: access.appeal, exact: true }).click();
  await expect(accepted).toBeVisible();
  await page.reload();
  await expect(accepted).toBeVisible();
  await expect(form).toHaveCount(0);

  stage = 'resolved';
  await page.reload();
  await expect(page.getByText(access.clear, { exact: true })).toBeVisible();
  await expect(form).toHaveCount(0);
  expect(writes).toBe(1);
});

test('a script-client rejection shows the browser guidance without offering an account appeal', async ({ page }, info) => {
  const { locale } = info.project.metadata;
  const { common, errors } = catalogue(locale);
  await academicFixture(page);
  await page.route('**/api/v1/reviews?*', route => route.fulfill({
    status: 403, json: { code: 'automation_request_rejected' },
  }));

  await page.goto(`/courses/course?lang=${locale}`);
  const notice = page.getByRole('alert').filter({ hasText: errors.automation_request_rejected }).first();
  await expect(notice).toBeVisible();
  await expect(notice.getByRole('link', { name: errors.readingSuspendedDetails, exact: true })).toHaveCount(0);
  await expect(notice.getByRole('button', { name: common.retry, exact: true })).toHaveCount(0);
});
