import fs from 'node:fs';
import { expect, memberTest as test } from '../session-fixture.mjs';
import { fixture as academicFixture } from './academic-fixture.mjs';
import { member } from './demo-fixture.mjs';

const base = 'http://127.0.0.1:18787';
const entries = ['/me/wallet', '/me/membership', '/me/groups', '/me/apps', '/me/developer'];
const optional = ['billing.wallet', 'billing.membership', 'groups.read', 'open-platform.data', 'qq-binding.manage'];
const discovery = (page, capabilities) => page.route('**/api/v1/system/capabilities', route => route.fulfill({ json: { api_version: 1, capabilities } }));
const messages = (info) => JSON.parse(fs.readFileSync(`src/locales/${info.project.metadata.locale}.json`, 'utf8'));

test('disabled modules hide personal entries and direct wallet sends no billing request', async ({ page }, info) => {
  await discovery(page, []);
  const requests = [];
  page.on('request', request => { if (request.url().includes('/api/v1/billing/')) requests.push(request.url()); });
  await page.goto(`${base}/me?lang=${info.project.metadata.locale}`);
  await expect(page.locator('a[href="/me/profile"]').first()).toBeAttached();
  for (const path of entries) await expect(page.locator(`a[href="${path}"]`)).toHaveCount(0);
  await page.goto(`${base}/me/wallet?lang=${info.project.metadata.locale}`);
  await expect(page.getByRole('heading', { name: messages(info).notFound.disabled })).toBeVisible();
  await expect(page.locator('.not-found-code')).toHaveCount(0);
  expect(requests).toEqual([]);
});

test('enabled modules show personal entries and discovery failure leaves them available', async ({ page }, info) => {
  await discovery(page, optional);
  await page.goto(`${base}/me?lang=${info.project.metadata.locale}`);
  for (const path of entries) await expect(page.locator(`a[href="${path}"]`).first()).toBeAttached();
  await page.route('**/api/v1/system/capabilities', route => route.fulfill({ status: 503, json: { code: 'unavailable' } }));
  await page.reload();
  for (const path of entries) await expect(page.locator(`a[href="${path}"]`).first()).toBeAttached();
});

test('loading capabilities blocks wallet requests until discovery finishes', async ({ page }, info) => {
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  await page.route('**/api/v1/system/capabilities', async route => { await pending; await route.fulfill({ json: { api_version: 1, capabilities: [] } }); });
  const requests = [];
  page.on('request', request => { if (request.url().includes('/api/v1/billing/')) requests.push(request.url()); });
  await page.goto(`${base}/me/wallet?lang=${info.project.metadata.locale}`);
  await expect(page.locator('.not-found-code')).toHaveCount(0);
  expect(requests).toEqual([]);
  release();
  await expect(page.getByRole('heading', { name: messages(info).notFound.disabled })).toBeVisible();
  expect(requests).toEqual([]);
});

test('disabled custody tab explains its status without calling custody routes', async ({ page }, info) => {
  await discovery(page, ['contributions.manage']);
  const requests = [];
  page.on('request', request => {
    if (request.url().includes('/api/v1/storage/custody')) requests.push(request.url());
  });
  await page.goto(`${base}/me/storage?tab=accounts&lang=${info.project.metadata.locale}`);
  await expect(page.getByText(messages(info).custody.disabled, { exact: true })).toBeVisible();
  await expect(page.locator('input[type=password]')).toHaveCount(0);
  expect(requests).toEqual([]);
});

test('disabled groups preserve card consent and disabled QQ lists its three parts as not open without requests', async ({ page }, info) => {
  await discovery(page, []);
  const profile = structuredClone(member.profile);
  profile.group_card_consent.nickname = true;
  const writes = [];
  await page.route('**/api/v1/profiles/me', route => {
    const body = route.request().postDataJSON();
    if (body) writes.push(body);
    return route.fulfill({ json: { ...profile, ...body } });
  });
  const messages = JSON.parse(fs.readFileSync(`src/locales/${info.project.metadata.locale}.json`, 'utf8'));
  await page.goto(`${base}/me/profile?lang=${info.project.metadata.locale}`);
  await expect(page.locator('#profile-nickname')).toHaveValue(profile.nickname);
  await expect(page.locator('[aria-labelledby="profile-card"]')).toHaveCount(0);
  await page.locator('#profile-nickname').fill('Updated');
  await page.getByRole('button', { name: messages.profile.save, exact: true }).click();
  await expect.poll(() => writes.length).toBe(1);
  expect(writes[0].group_card_consent).toEqual(profile.group_card_consent);
  const requests = [];
  page.on('request', request => { if (request.url().includes('/api/v1/qq-binding/')) requests.push(request.url()); });
  await page.goto(`${base}/me/account?lang=${info.project.metadata.locale}`);
  await expect(page.locator('[aria-labelledby="security-identity"]')).toBeVisible();
  // The three QQ parts stay listed as not open yet, with no action and no module request.
  const qq = page.locator('[aria-labelledby="qq-title"]');
  await expect(qq.getByRole('heading', { name: messages.qq.title })).toBeVisible();
  await expect(qq.locator('.group-row')).toHaveCount(3);
  for (const kind of ['onebot', 'official', 'connect']) {
    const row = qq.locator('.group-row').filter({ hasText: messages.qq.parts[kind].title });
    await expect(row).toHaveCount(1);
    await expect(row.getByText(messages.qq.notOpen, { exact: true })).toBeVisible();
  }
  await expect(qq.getByRole('button')).toHaveCount(0);
  expect(requests).toEqual([]);
});


test('disabled favorites and search send no list lookups or personal vote requests', async ({ page }, info) => {
  await academicFixture(page);
  await discovery(page, ['catalog.read', 'reviews.read']);
  const sent = [];
  page.on('request', req => {
    if (/\/api\/v1\/(favorites\/items|search\/my-votes)/.test(req.url())) sent.push(req.url());
  });
  await page.goto(`${base}/courses?lang=${info.project.metadata.locale}`);
  await expect(page.getByRole('link', { name: 'Test Course', exact: true }).first()).toBeVisible();
  await page.route('**/api/v1/reviews/me/votes?**', route => route.fulfill({ json: [] }));
  await page.goto(`${base}/me/votes?lang=${info.project.metadata.locale}`);
  await expect(page.locator('main h1')).toBeVisible();
  expect(sent).toEqual([]);
});

test('disabled academic modules block direct course and review link requests', async ({ page }, info) => {
  await discovery(page, []);
  const sent = [];
  page.on('request', req => {
    if (/\/api\/v1\/(catalog|reviews)\//.test(req.url())) sent.push(req.url());
  });
  for (const path of ['/courses', '/reviews/Rv7k2Q9mXa3B']) {
    await page.goto(`${base}${path}?lang=${info.project.metadata.locale}`);
    await expect(page.getByRole('heading', { name: messages(info).notFound.disabled })).toBeVisible();
    await expect(page.locator('nav a[href="/courses"]')).toHaveCount(0);
  }
  expect(sent).toEqual([]);
});

test('a missing course offers search only while the search module runs', async ({ page }, info) => {
  const all = messages(info), locale = info.project.metadata.locale;
  await academicFixture(page, { courseMissing: true });
  for (const [capabilities, searchLinks] of [[['catalog.read', 'reviews.read'], 0], [['catalog.read', 'reviews.read', 'search.query'], 1]]) {
    await discovery(page, capabilities);
    await page.goto(`${base}/courses/course?lang=${locale}`);
    const main = page.getByRole('main');
    await expect(main.getByRole('heading', { name: all.academic.subject.courseMissing, exact: true })).toBeVisible();
    // The directory stays the way back; search appears only when its module is enabled (CAP-01).
    await expect(main.getByRole('link', { name: all.academic.subject.browseCourses, exact: true })).toBeVisible();
    await expect(main.locator('a[href="/search"]')).toHaveCount(searchLinks);
  }
});
