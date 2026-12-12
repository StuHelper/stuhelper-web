import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { expect, memberTest as test } from '../session-fixture.mjs';

async function setup(page, info, items = []) {
  const messages = JSON.parse(fs.readFileSync(`src/locales/${info.project.metadata.locale}.json`, 'utf8'));
  const m = messages.custody, state = { items, posts: [], lose: false, reject: 0, lookups: 0 };
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  page.on('console', e => { if (/\[intlify\].*(Not found|Fall back)/i.test(e.text())) errors.push(e.text()); });
  await page.clock.install({ time: new Date('2029-12-26T00:00:00Z') });
  await page.route('**/api/v1/storage/custody**', async route => {
    const request = route.request(), url = new URL(request.url());
    if (url.pathname.endsWith('/policy')) return route.fulfill({ json: { version: 'custody-v1', digest: 'a'.repeat(64), url: 'https://example.invalid/custody', max_term_seconds: 30 * 86400 } });
    if (state.reject) return route.fulfill({ status: state.reject, json: { code: 'denied' } });
    if (request.method() === 'DELETE') {
      const item = state.items.find(row => url.pathname.endsWith('/' + row.id));
      if (!item?.can_withdraw) return route.fulfill({ status: 409 });
      state.items = state.items.filter(row => row.id !== item.id);
      return route.fulfill({ json: item });
    }
    if (request.method() === 'POST') {
      const body = request.postDataJSON(), key = request.headers()['idempotency-key']; state.posts.push({ body, key });
      if (state.offline) return route.abort();
      const old = state.items[0];
      state.items = [{ id: old?.id ?? key, adapter: 'bhpan', revision: (old?.revision ?? 0) + 1, state: 'ready', authorization_expires_at: body.until ?? old.authorization_expires_at, request_id: key ?? old.request_id, last_error: '' }];
      if (state.lose) { state.lose = false; return route.abort(); }
      return route.fulfill({ status: 202, json: state.items[0] });
    }
    if (url.pathname.includes('/requests/')) { state.lookups++; return state.items.length ? route.fulfill({ json: state.items[0] }) : route.fulfill({ status: 404, json: { code: 'not_found' } }); }
    return route.fulfill({ json: { items: state.items, next_cursor: '' } });
  });
  await page.goto(`http://127.0.0.1:18787/me/storage?tab=accounts&lang=${info.project.metadata.locale}`);
  await expect(page).toHaveURL(/\/me\/storage\?.*tab=accounts/);
  await expect(page.getByRole('heading', { name: items.length ? m.accounts : m.connect, exact: true })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('dir', info.project.metadata.locale === 'ar-EG' ? 'rtl' : 'ltr');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  if (process.env.CUSTODY_SCREENSHOTS) { fs.mkdirSync(process.env.CUSTODY_SCREENSHOTS,{recursive:true}); await page.screenshot({path:path.join(process.env.CUSTODY_SCREENSHOTS,`web-${info.project.name}.png`),fullPage:true}); }
  return { m, state, errors, messages };
}
async function fill(page, m) {
  await page.getByLabel(m.username, { exact: true }).fill('fixture-account');
  await page.getByLabel(m.password, { exact: true }).fill('test-only-password');
  await page.locator('.app-datetime-trigger').click();
  const head = page.locator('.app-calendar-head');
  // 这组测试安装了模拟时钟，弹出层的定位循环会让 Playwright 一直判定元素不稳定，所以直接触发点击。
  while (await head.getAttribute('data-month') !== '2030-01') await head.locator('button').nth(2).dispatchEvent('click');
  await page.locator('.app-calendar-day').nth(1).dispatchEvent('click');
  await page.locator('.app-calendar-time .btn-primary').dispatchEvent('click');
}
test('custody requires consent, clears secrets and preserves the binding on renewal', async ({ page }, info) => {
  const { m, state, errors } = await setup(page, info);
  await expect(page.locator('form select')).toHaveCount(0);
  // Before connecting, the panel names the folder that will appear on the drive, in its literal Chinese form.
  await expect(page.getByText(m.folderNotice.replace('{name}', '【严禁自行删除！StuHelper贡献空间 严禁自行删除！】'), { exact: true }).first()).toBeVisible();
  await fill(page, m); await page.getByRole('button', { name: m.submit, exact: true }).click(); expect(state.posts).toHaveLength(0);
  await page.getByRole('checkbox').check(); await page.getByRole('button', { name: m.submit, exact: true }).focus(); await page.keyboard.press('Enter');
  await expect(page.locator('article')).toContainText(m.states.ready); await expect(page.getByLabel(m.password, { exact: true })).toHaveCount(0);
  expect(state.posts[0].body.credential).not.toHaveProperty('mode');
  expect(state.posts[0].body.consent).toEqual({ accepted: true, version: 'custody-v1', digest: 'a'.repeat(64) });
  expect(state.posts[0].body).not.toHaveProperty('owner_domain'); expect(state.posts[0].body).not.toHaveProperty('root');
  const original = state.items[0].id;
  await page.locator('article').getByRole('button', { name: m.reauthorize, exact: true }).click();
  await fill(page, m); await page.getByRole('checkbox').check(); await page.getByRole('button', { name: m.submit, exact: true }).click();
  await expect(page.getByLabel(m.password, { exact: true })).toHaveCount(0);
  await expect(page.locator('article')).toContainText(m.states.ready); expect(state.posts).toHaveLength(2); expect(state.posts[1].body.revision).toBe(1); expect(state.items[0].id).toBe(original);
  expect(errors).toEqual([]);
});
test('uncertain custody submission recovers by ID without retaining or resending a password', async ({ page }, info) => {
  const { m, state, errors, messages } = await setup(page, info); state.lose = true;
  await fill(page, m); await page.getByRole('checkbox').check(); await page.getByRole('button', { name: m.submit, exact: true }).click();
  await expect(page.getByText(m.uncertain, { exact: true })).toBeVisible(); await expect(page.getByLabel(m.password, { exact: true })).toHaveValue(''); await expect(page.getByRole('button', { name: m.submit, exact: true })).toBeDisabled();
  await page.getByRole('button', { name: m.recover, exact: true }).click();
  await expect(page.locator('article')).toContainText(m.states.ready); expect(state.posts).toHaveLength(1); expect(state.lookups).toBe(1);
  state.reject = 403; await page.getByRole('button', { name: messages.common.refresh, exact: true }).click();
  await expect(page.getByRole('alert').filter({ hasText: messages.errors.forbidden })).toBeVisible(); await expect(page.locator('article')).toHaveCount(0); await expect(page.locator('input[type=password]')).toHaveCount(0); expect(errors).toEqual([]);
});
test('an unconfirmed custody request can still be recovered after switching tabs', async ({ page }, info) => {
  const { m, state, messages } = await setup(page, info); state.lose = true;
  await fill(page, m); await page.getByRole('checkbox').check(); await page.getByRole('button', { name: m.submit, exact: true }).click();
  const recover = page.getByRole('button', { name: m.recover, exact: true });
  await expect(recover).toBeVisible();
  await page.getByRole('tab', { name: messages.contribution.mine, exact: true }).dispatchEvent('click');
  await expect(recover).toBeHidden();
  await page.getByRole('tab').nth(1).dispatchEvent('click');
  await expect(recover).toBeVisible();
  await expect(page.getByLabel(m.password, { exact: true })).toHaveValue('');
  await recover.click();
  await expect.poll(() => state.lookups).toBe(1);
  expect(state.posts).toHaveLength(1);
});

test('an existing blocked custody request resumes without new credentials', async ({ page }, info) => {
  const { m, state, errors, messages } = await setup(page, info);
  const item = { id: '00000000-0000-4000-8000-000000000001', adapter: 'bhpan', revision: 1, state: 'blocked', authorization_expires_at: '2030-01-01T00:00:00Z', request_id: '00000000-0000-4000-8000-000000000002', last_error: 'result_unknown' };
  state.items = [item]; await page.getByRole('button', { name: messages.common.refresh, exact: true }).click();
  await expect(page.locator('article')).toContainText(m.states.blocked);
  await page.getByRole('button', { name: m.resume, exact: true }).click();
  await expect(page.locator('article')).toContainText(m.states.ready);
  expect(state.posts).toHaveLength(1); expect(state.posts[0].body).toEqual({ request_id: item.request_id, revision: 1 }); expect(errors).toEqual([]);
});


test('a missing custody request unlocks re-entry without resending a password', async ({ page }, info) => {
  const { m, state } = await setup(page, info);
  state.offline = true;
  await fill(page, m);
  await page.getByRole('checkbox').check();
  const submit = page.getByRole('button', { name: m.submit, exact: true });
  await submit.click();
  await page.getByRole('button', { name: m.recover, exact: true }).click();
  await expect(page.getByLabel(m.password, { exact: true })).toBeEnabled();
  await expect(page.getByLabel(m.password, { exact: true })).toHaveValue('');
  expect(state.lookups).toBe(1);
  expect(state.items).toEqual([]);
  expect(state.posts).toHaveLength(1);
});

async function mockContributionOptions(page, getOptions) {
  const example = JSON.parse(fs.readFileSync('tests/fixtures/contribution.example.json', 'utf8'));
  await page.route('**/api/v1/storage-contributions**', (route) => {
    const url = new URL(route.request().url());
    const endpoint = url.pathname.split('/').pop();
    if (endpoint === 'policy' || endpoint === 'statistics') return route.fulfill({ json: example[endpoint] });
    if (endpoint === 'options') return route.fulfill({ json: getOptions(url, example.options) });
    return route.fulfill({ json: example.page });
  });
}

test('custody shows maximum term hint, returns to first page after paging, and refreshes contribution options across tabs', async ({ page }, info) => {
  let optionCalls = 0;
  await mockContributionOptions(page, (_url, options) => { optionCalls++; return options; });
  const { m, state, messages } = await setup(page, info);
  const days = new Intl.NumberFormat(info.project.metadata.locale).format(30);
  await expect(page.getByText(m.maxTermHint.replace('{days}', days), { exact: true })).toBeVisible();

  await fill(page, m);
  await page.getByRole('checkbox').check();
  await page.getByRole('button', { name: m.submit, exact: true }).click();
  await expect(page.locator('article')).toContainText(m.states.ready);
  await expect.poll(() => optionCalls).toBeGreaterThanOrEqual(2);

  await page.route('**/api/v1/storage/custody?*', (route) => {
    const after = new URL(route.request().url()).searchParams.get('after');
    return route.fulfill({ json: { items: state.items, next_cursor: after ? '' : 'page-2' } });
  });
  await page.getByRole('button', { name: messages.common.refresh, exact: true }).click();
  await page.getByRole('button', { name: messages.common.next, exact: true }).click();
  const firstBtn = page.getByRole('button', { name: messages.contribution.first, exact: true });
  await expect(firstBtn).toBeVisible();
  await firstBtn.click();
  await expect(firstBtn).toHaveCount(0);
});

test('switching away from custody clears the unfinished account and password', async ({ page }, info) => {
  const { m, state, messages } = await setup(page, info);
  const username = page.getByLabel(m.username, { exact: true });
  const password = page.getByLabel(m.password, { exact: true });
  await username.fill('fixture-account');
  await password.fill('fixture-input');
  await page.getByRole('tab', { name: messages.contribution.mine, exact: true }).click();
  await expect(password).toBeHidden();
  await page.getByRole('tab', { name: m.title, exact: true }).click();
  await expect(username).toHaveValue('');
  await expect(password).toHaveValue('');
  expect(state.posts).toEqual([]);
});

test('an empty options page with a next cursor keeps the contribution picker open', async ({ page }, info) => {
  await mockContributionOptions(page, (url, options) => (
    url.searchParams.get('after') === 'more' ? options : { items: [], next_cursor: 'more' }
  ));
  const { messages } = await setup(page, info);
  const mine = page.getByRole('tab', { name: messages.contribution.mine, exact: true });
  await mine.click();
  await page.getByRole('button', { name: messages.contribution.create, exact: true }).click();
  await page.getByRole('button', { name: messages.contribution.moreOptions, exact: true }).click();
  await expect(mine).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('combobox', { name: messages.contribution.storage, exact: true })).toBeVisible();
});

test('adding a contribution with no account left goes straight to connecting one', async ({ page }, info) => {
  await mockContributionOptions(page, () => ({ items: [], next_cursor: '' }));
  const { m, state, errors, messages } = await setup(page, info);
  async function openFromContributions() {
    await page.getByRole('button', { name: messages.contribution.create, exact: true }).click();
    await expect(page).toHaveURL(/tab=accounts/);
    await expect(page.getByRole('heading', { name: m.connect, exact: true })).toBeFocused();
    await expect(page.getByLabel(m.username, { exact: true })).toBeVisible();
    await expect(page.getByText(messages.contribution.noOptions, { exact: true })).toHaveCount(0);
  }
  // The empty account panel already has a mounted form when the reader returns.
  await page.getByRole('tab', { name: messages.contribution.mine, exact: true }).click();
  await openFromContributions();

  // Start a new page on contributions. The first account read now contains a binding,
  // so the panel would normally show only the list.
  state.items = [{ id: 'cu-existing', adapter: 'bhpan', revision: 1, state: 'ready', authorization_expires_at: '2030-01-01T00:00:00Z', request_id: 'r1', last_error: '' }];
  await page.goto(`/me/storage?lang=${info.project.metadata.locale}`);
  await openFromContributions();
  await expect(page.locator('article')).toContainText(m.states.ready);
  expect(state.posts).toEqual([]);
  expect(errors).toEqual([]);
});

test('the owner can update an adopted drive and withdraw a separate incomplete application', async ({ page }, info) => {
  const adopted = { id: 'adopted.disk-1', adapter: 'bhpan', state: 'ready', revision: 3, authorization_expires_at: '2030-01-02T00:00:00Z', request_id: '', last_error: '' };
  const failed = { ...adopted, id: '10000000-0000-4000-8000-000000000002', request_id: '10000000-0000-4000-8000-000000000002', state: 'credentials_required', last_error: 'credentials_required', can_withdraw: true };
  const { m, state } = await setup(page, info, [adopted, failed]);
  const cards = page.locator('article');
  await expect(cards).toHaveCount(2);
  await cards.nth(1).getByRole('button', { name: m.withdrawApplication }).click();
  await expect(cards).toHaveCount(1);
  await cards.first().getByRole('button', { name: m.reauthorize }).click();
  await fill(page, m);
  await page.getByRole('checkbox').check();
  await page.getByRole('button', { name: m.submit, exact: true }).click();
  await expect(page.getByLabel(m.password, { exact: true })).toHaveCount(0);
  await expect(cards).toContainText(m.states.ready);
  expect(state.items[0].id).toBe(adopted.id);
  expect(state.posts[0].body.revision).toBe(3);
  expect(Object.keys(state.posts[0].body.credential).sort()).toEqual(['password','username']);
});

test('owner grants scoped custody and withdraws it without granting administrative trust', async ({ page }, info) => {
  const until = '2030-01-01T00:00:00Z';
  const account = { id: 'cu-storageplan', adapter: 'bhpan', revision: 1, state: 'ready',
    authorization_expires_at: until, request_id: 'r1', last_error: '' };
  await mockContributionOptions(page, (_url, options) => options);
  const { m, errors } = await setup(page, info, [account]);
  let decision = { revision: 7, trusted: false, available_scopes: ['school'], maximum_until: until };
  const writes = [];
  await page.route('**/api/v1/storage/instances/cu-storageplan/trust-consent', async route => {
    const request = route.request();
    if (request.method() === 'PUT') {
      const body = request.postDataJSON();
      writes.push({ body, key: request.headers()['idempotency-key'] });
      expect(body.revision).toBe(decision.revision);
      decision = { revision: decision.revision + 1, trusted: false, available_scopes: ['school'], maximum_until: until,
        ...(body.classes.length ? { consent: { classes: body.classes, scope: body.scope, until: body.until,
          recorded_at: '2029-12-26T00:00:00Z', source: 'owner_session' } } : {}) };
    }
    await route.fulfill({ json: decision });
  });
  await page.getByRole('button', { name: m.trust.title }).click();
  const save = page.getByRole('button', { name: m.trust.save });
  await expect(save).toBeDisabled();
  await page.getByRole('checkbox', { name: m.trust.quarantine }).check();
  await page.getByRole('checkbox', { name: m.trust.restricted }).check();
  await expect(save).toBeDisabled();
  await page.getByRole('checkbox', { name: m.trust.agree }).check();
  await save.click();
  const withdraw = page.getByRole('button', { name: m.trust.withdraw });
  await expect(withdraw).toBeVisible();
  await expect(page.getByText(m.trust.inactive, { exact: true })).toBeVisible();
  await withdraw.click();
  await expect(withdraw).toHaveCount(0);
  expect(writes).toHaveLength(2);
  expect(writes[0].body).toMatchObject({ scope: 'school', classes: ['quarantine', 'restricted'], revision: 7 });
  expect(writes[1].body).toMatchObject({ scope: 'school', classes: [], revision: 8 });
  expect(writes[0].key).toBeTruthy();
  expect(writes[0].key).not.toBe(writes[1].key);
  expect(errors).toEqual([]);
});
