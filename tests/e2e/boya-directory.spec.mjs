import fs from 'node:fs';
import QRCode from 'qrcode';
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
  const header = page.getByRole('heading', { name: locale === 'zh-CN' ? '博雅课程' : all.community.boya.directoryTitle, exact: true });
  await expect(header).toBeVisible();
  await expect(header.locator('..').locator('p')).toHaveCount(0);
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
    description: 'Plain fallback', description_html: '<p>Legacy description</p>',
    description_blocks: [
      { type: 'rich', html: '<p>First paragraph</p>' },
      { type: 'image', src: 'https://school.invalid/poster.png', alt: 'Course poster' },
      { type: 'rich', html: '<p>Second paragraph</p>' },
    ],
    max_count: 30, material_image_count: 0, post_count: 0, report_count: 0, attendance_tags: [], synced_at: '2026-10-12T00:00:00Z',
  } }));
  const poster = await QRCode.toBuffer('Sample poster');
  await page.route('https://school.invalid/poster.png', route => route.fulfill({ contentType: 'image/png', body: poster }));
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
  const blocks = page.locator('.boya-rich-prose > *');
  await expect(blocks).toHaveCount(3);
  await expect(blocks.nth(0)).toHaveText('First paragraph');
  await expect(blocks.nth(1).getByRole('img', { name: 'Course poster' })).toBeVisible();
  await expect(blocks.nth(2)).toHaveText('Second paragraph');
  await page.getByRole('link', { name: community.boya.addAttendanceBtn }).click();
  await page.locator('[data-method-toggle="qr"]').click();
  for (const stage of ['check_in', 'check_out']) {
    await page.locator(`[data-stage-toggle="qr:${stage}"]`).click();
    await expect(page.locator(`[data-slot="${stage}"]`)).toBeVisible();
  }
  await page.locator('[data-stage-toggle="qr:check_in"]').click();
  await expect(page.locator('[data-slot="check_in"]')).toHaveCount(0);
  await expect(page.locator('[data-slot="check_out"]')).toBeVisible();
  const payload = 'https://example.invalid/attendance/checkout';
  const qr = { name: 'checkout.png', mimeType: 'image/png', buffer: await QRCode.toBuffer(payload) };
  let remoteScans = 0;
  await page.route('**/api/v1/community/boya/qr-decode**', route => {
    remoteScans++;
    return route.fulfill({ json: { matched: false } });
  });
  await page.locator('[data-qr-code-type="miniprogram"]').click();
  const slot = page.locator('[data-slot-input="check_out"]');
  await slot.setInputFiles(qr);
  await expect(page.locator('[data-copy-qr-payload]')).toHaveText(payload);
  await expect(page.locator('[data-qr-code-type="miniprogram"]')).toBeDisabled();
  await page.locator('[data-clear-slot="check_out"]').click();
  await expect(page.locator('[data-qr-code-type="miniprogram"]')).toBeEnabled();
  await slot.setInputFiles(qr);
  await expect(page.locator('[data-copy-qr-payload]')).toHaveText(payload);
  expect(remoteScans).toBe(0);
  const { common } = JSON.parse(fs.readFileSync(`src/locales/${locale}.json`, 'utf8'));
  await page.locator('#boya-attendance-submit-form button[type="submit"]').click();
  await page.getByRole('button', { name: common.retryOriginal }).click();
  await expect(page).toHaveURL(/\/community\/boya\/North(?:\?|$)/);
  expect(writes).toHaveLength(2);
  expect(writes[0][0]).toBeTruthy();
  expect(JSON.parse(writes[0][1])).toMatchObject({ check_out_attachment: { qr_payload: payload } });
  expect(JSON.parse(writes[0][1])).not.toHaveProperty('check_in_attachment');
  expect(writes[1]).toEqual(writes[0]);
  await expect.poll(() => refreshes).toBeGreaterThan(0);
});

test('Boya offers individual campuses even when only a shared course is loaded', async ({ page }, info) => {
  const locale = info.project.metadata.locale;
  const labels = JSON.parse(fs.readFileSync(`src/locales/${locale}.json`, 'utf8')).community.boya;
  await page.route('**/api/v1/system/capabilities', route => route.fulfill({ json: { api_version: 1, capabilities: ['community.posts.read', 'catalog.read'] } }));
  await page.route('**/api/v1/community/boya/courses?**', route => {
    const selected = new URL(route.request().url()).searchParams.get('campus');
    const items = ['全部校区', '沙河校区、学院路校区'].filter((_, i) => i === 0 || selected && selected !== '杭州校区').map((campus, i) => ({
      id: 'shared-' + i, school_id: 'school', external_id: String(i), course_name: 'Shared ' + i, campus_name: campus,
      max_count: 10, material_image_count: 0, post_count: 0, report_count: 0, attendance_tags: [], synced_at: '2026-12-13T00:00:00Z',
    }));
    return route.fulfill({ json: { items } });
  });
  await page.goto('/community?zone=mutual_aid&lang=' + locale + '&boya_campus=' + encodeURIComponent('学院路校区、沙河校区'));
  const chip = name => page.getByRole('button', { name, exact: true });
  await expect(page.getByRole('link', { name: 'Shared 0' })).toBeVisible();
  await expect(chip('全部校区')).toHaveCount(0);
  await expect(chip('学院路校区、沙河校区')).toHaveCount(0);
  await chip(labels.xueyuanlu).click();
  await expect(page.getByRole('link', { name: 'Shared 1' })).toBeVisible();
  await expect(chip('沙河校区、学院路校区')).toHaveCount(0);
  expect(new URL(page.url()).searchParams.get('boya_campus')).toBe('学院路校区');
  await chip(labels.shahe).click();
  await expect(chip(labels.shahe)).toHaveAttribute('aria-pressed', 'true');
  await chip(labels.hangzhou).click();
  await expect(page.getByRole('link', { name: 'Shared 1' })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Shared 0' })).toBeVisible();
});

test('Boya keeps a cross-year date unambiguous and labels the entire preselection period', async ({ page }, info) => {
  const locale = info.project.metadata.locale;
  const copy = JSON.parse(fs.readFileSync(`src/locales/${locale}.json`, 'utf8')).community.boya;
  const item = { id: 'spring', school_id: 'school', external_id: '4', course_name: 'Spring talk', campus_name: 'South', max_count: 30, material_image_count: 0, post_count: 0, report_count: 0, attendance_tags: [], synced_at: '2026-12-13T00:00:00Z', start_at: '2027-03-31T19:00:00+08:00', end_at: '2027-03-31T21:00:00+08:00', select_start_at: '2027-03-24T19:00:00+08:00', select_end_at: '2027-03-27T19:00:00+08:00' };
  await page.clock.setFixedTime(new Date('2026-12-13T12:00:00+08:00'));
  await page.route('**/api/v1/system/capabilities', route => route.fulfill({ json: { api_version: 1, capabilities: ['community.posts.read', 'catalog.read'] } }));
  await page.route('**/api/v1/community/boya/courses?**', route => route.fulfill({ json: { items: [item] } }));
  await page.route('**/api/v1/community/boya/courses/spring?**', route => route.fulfill({ json: item }));
  await page.route('**/api/v1/community/boya/courses/spring/materials?**', route => route.fulfill({ json: { items: [] } }));
  const year = new Intl.DateTimeFormat(locale, { timeZone: 'Asia/Shanghai', year: 'numeric', calendar: 'gregory' }).format(new Date(item.start_at));
  await page.goto('/community?zone=mutual_aid&lang=' + locale);
  await expect(page.getByText(year, { exact: false }).first()).toBeVisible();
  await page.getByRole('link', { name: item.course_name }).click();
  const label = locale === 'zh-CN' ? '预选时间' : copy.selectWindow;
  await expect(page.getByText(label, { exact: true })).toBeVisible();
  const period = page.locator('dt').filter({ hasText: label }).locator('..').locator('dd');
  await expect(period).toContainText(year);
  await expect(period).toContainText(' – ');
});

test('community post loads a protected image and marks only replies with the author flag', async ({ page }, info) => {
  const { locale } = info.project.metadata;
  const { community } = JSON.parse(fs.readFileSync(`src/locales/${locale}.json`, 'utf8'));
  const stamp = '2026-12-01T10:00:00Z';
  const author = { anonymous: false, display_name: 'Sample writer', is_viewer: false };
  const common = { author, school_id: 'school', anonymous: false, state: 'published', revision: 1, created_at: stamp };
  await page.route('**/api/v1/system/capabilities', route => route.fulfill({
    json: { api_version: 1, capabilities: ['community.posts.read', 'catalog.read'] },
  }));
  await page.route('**/api/v1/community/posts/p-sample?**', route => route.fulfill({ json: {
    ...common, id: 'p-sample', title: 'Sample picture', body: 'Post body', channel: 'campus',
    zone: 'square', images: ['ref-sample'], updated_at: stamp, comment_count: 2, like_count: 0, collect_count: 0,
  } }));
  await page.route('**/api/v1/community/posts/p-sample/comments?**', route => route.fulfill({ json: { items: [
    { ...common, id: 'c-signed', post_id: 'p-sample', body: 'Named comment', is_post_author: true },
    { ...common, id: 'c-anon', post_id: 'p-sample', body: 'Anonymous comment', anonymous: true,
      author: { ...author, anonymous: true, display_name: 'Hidden name' }, is_post_author: false },
  ] } }));
  const image = await QRCode.toBuffer('sample');
  await page.route('**/api/v1/community/media/ref-sample', route => route.fulfill({ body: image, contentType: 'image/png' }));
  await page.goto('/community/posts/p-sample?lang=' + locale);
  await expect(page.getByText('Anonymous comment', { exact: true })).toBeVisible();
  await expect(page.getByText('Hidden name')).toHaveCount(0);
  await expect(page.locator('.community-op-badge')).toHaveText(community.detail.opBadge);
  await expect(page.locator('.community-thumb img')).toHaveAttribute('src', '/api/v1/community/media/ref-sample');
  await page.locator('.community-thumb').click();
  await expect(page.locator('.community-lightbox img')).toBeVisible();
});
