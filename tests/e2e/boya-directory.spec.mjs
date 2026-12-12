import fs from 'node:fs';
import { expect, memberTest as test } from '../session-fixture.mjs';

test('Boya campus filters remain selectable after narrowing and clear an empty deep link', async ({ page }, info) => {
  const locale = info.project.metadata.locale;
  const all = JSON.parse(fs.readFileSync(`src/locales/${locale}.json`, 'utf8'));
  await page.route('**/api/v1/system/capabilities', route => route.fulfill({ json: { api_version: 1, capabilities: ['community.posts.read', 'catalog.read'] } }));
  await page.route('**/api/v1/community/boya/courses?**', route => {
    const selected = new URL(route.request().url()).searchParams.get('campus');
    const items = ['North', 'South'].filter(name => !selected || name === selected).map(name => ({
      id: name, school_id: 'school', external_id: name, course_name: name + ' course', campus_name: name,
      max_count: 30, material_image_count: 0, post_count: 0, report_count: 0, attendance_tags: [], synced_at: '2026-10-12T00:00:00Z',
    }));
    return route.fulfill({ json: { items } });
  });
  const path = '/community?zone=mutual_aid&lang=' + locale;
  await page.goto(path);
  await page.getByRole('button', { name: 'North' }).click();
  await expect(page.getByRole('link', { name: 'South course' })).toHaveCount(0);
  await page.getByRole('button', { name: 'South' }).click({ timeout: 5000 });
  await expect(page.getByRole('link', { name: 'South course' })).toBeVisible();
  await page.goto(path + '&boya_campus=West');
  await expect(page.getByText(all.community.boya.emptyTitle)).toBeVisible();
  await page.getByRole('button', { name: all.common.all, exact: true }).click();
  await expect(page.getByRole('link', { name: 'North course' })).toBeVisible();
  expect(new URL(page.url()).searchParams.has('boya_campus')).toBe(false);
});

test('Boya course details show an empty materials list and separate attendance stages', async ({ page }, info) => {
  const locale = info.project.metadata.locale;
  const { community } = JSON.parse(fs.readFileSync(`src/locales/${locale}.json`, 'utf8'));
  await page.route('**/api/v1/system/capabilities', route => route.fulfill({ json: { api_version: 1, capabilities: ['community.posts.read', 'community.posts.write', 'catalog.read'] } }));
  await page.route('**/api/v1/community/boya/courses/North?**', route => route.fulfill({ json: {
    id: 'North', school_id: 'school', external_id: '01', course_name: 'Sample Seminar', campus_name: 'North',
    max_count: 30, material_image_count: 0, post_count: 0, report_count: 0, attendance_tags: [], synced_at: '2026-10-12T00:00:00Z',
  } }));
  const writes = [];
  let refreshes = 0;
  await page.route('**/api/v1/community/boya/courses/North/materials?**', route => {
    const request = route.request();
    if (request.method() === 'POST') {
      writes.push([request.headers()['idempotency-key'], request.postData()]);
      if (writes.length === 1) return route.abort('failed');
      return route.fulfill({ status: 201, json: { id: 'm-new', revision: 1, state: 'published' } });
    }
    if (writes.length > 1) refreshes++;
    return route.fulfill({ json: { items: [] } });
  });
  await page.goto('/community/boya/North?lang=' + locale);
  await expect(page.getByText('North', { exact: true })).toBeVisible();
  await expect(page.getByText(community.boya.noMaterialsTitle)).toBeVisible();
  await page.getByRole('link', { name: community.boya.addAttendanceBtn }).click();
  await page.locator('[data-method-toggle="qr"]').click();
  for (const stage of ['check_in', 'check_out']) {
    await page.locator(`[data-stage-toggle="qr:${stage}"]`).click();
    await expect(page.locator(`[data-slot="${stage}"]`)).toBeVisible();
  }
  await page.locator('[data-stage-toggle="qr:check_in"]').click();
  await expect(page.locator('[data-slot="check_in"]')).toHaveCount(0);
  await expect(page.locator('[data-slot="check_out"]')).toBeVisible();
  const { common } = JSON.parse(fs.readFileSync(`src/locales/${locale}.json`, 'utf8'));
  await page.locator('#boya-attendance-submit-form button[type="submit"]').click();
  await page.getByRole('button', { name: common.retryOriginal }).click();
  await expect(page).toHaveURL(/\/community\/boya\/North(?:\?|$)/);
  expect(writes).toHaveLength(2);
  expect(writes[0][0]).toBeTruthy();
  expect(writes[1]).toEqual(writes[0]);
  await expect.poll(() => refreshes).toBeGreaterThan(0);
});
