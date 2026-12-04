import fs from 'node:fs';
import { member } from './demo-fixture.mjs';
import { expect, memberTest as test, test as guestTest } from '../session-fixture.mjs';

const base = 'http://127.0.0.1:18787';
const catalogue = (info) => JSON.parse(fs.readFileSync(`src/locales/${info.project.metadata.locale}.json`, 'utf8'));
const fill = (text, values) => Object.entries(values).reduce((out, [key, value]) => out.replace(`{${key}}`, value), text);

// QQ binding server following the qq-binding contract.
function qq(page, initial = {}, login = 'unbound') {
  const state = { parts: { onebot: { bound: true, revision: 1 }, connect: { bound: false, revision: 0 }, ...initial }, writes: [], codeRequests: 0, codeHeaders: [], login, mode: 'code', verified: true };
  const status = () => ({ complete: Object.values(state.parts).every((part) => part.bound), ...structuredClone(state.parts), qq_number: state.parts.onebot.bound ? state.qqNumber ?? '28******56' : '', connect_login: state.login, number_mode: state.mode, qq_number_verified: state.parts.onebot.bound && state.verified });
  page.route('**/api/v1/qq-binding/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace('/api/v1/qq-binding', '');
    if (request.method() === 'GET' && path === '/me') {
      // The bot reports the code shortly after it was generated.
      if (state.codeRequests && !state.parts.onebot.bound && !state.holdBinding) state.parts.onebot = { bound: true, revision: 1 };
      const current = status();
      return state.respondStatus ? state.respondStatus(route, current) : route.fulfill({ json: current });
    }
    const body = request.postDataJSON();
    state.writes.push({ path, body, key: request.headers()['idempotency-key'] });
    if (path === '/codes') {
      state.codeRequests++;
      state.codeHeaders.push(request.headers());
      const bot = { platform: 'onebot', bot_id: '2118785781', display_name: 'StuHelper QQ', replies: false };
      if (state.holdCode && state.codeRequests === 1) await state.holdCode;
      const code = state.codeRequests > 1 ? 'BCDEFGHIJKLMNOPQ' : 'ABCDEFGHIJKLMNOP';
      return route.fulfill({ json: { code, copy_text: `StuHelper/OB-${code}`, bots: [bot], expires_at: state.expiresAt ?? new Date(Date.now() + 300_000).toISOString(), notice_key: 'qq_binding.only_own_code' } });
    }
    if (path === '/connect/start') return route.fulfill({ json: { url: 'https://qq.example.invalid/authorize', expires_at: new Date(Date.now() + 300_000).toISOString() } });
    if (path === '/connect/confirm') {
      state.parts.connect = { bound: true, revision: 1 };
      state.login = 'linked';
      return route.fulfill({ json: { ...status(), ...(state.offer ? { profile_offer: state.offer } : {}) } });
    }
    if (path === '/connect/profile-offer/avatar') {
      expect(new URL(request.url()).search).toBe('');
      return route.fulfill({ path: 'public/brand.png', contentType: 'image/png' });
    }
    if (path === '/connect/cancel') return route.fulfill({ json: status() });
    if (path === '/number/manual') {
      state.parts.onebot = { bound: true, revision: 1 };
      state.verified = false;
      return route.fulfill({ json: status() });
    }
    return route.fulfill({ status: 404, json: { code: 'qq_binding_not_found' } });
  });
  return state;
}
async function closure(page) {
  const state = { value: undefined };
  await page.route('**/api/v1/profiles/me/closure**', async (route) => {
    const request = route.request();
    if (request.method() === 'GET') return state.value ? route.fulfill({ json: state.value }) : route.fulfill({ status: 404, json: { code: 'closure_not_found' } });
    if (request.url().endsWith('/cancel')) { state.value = { ...state.value, state: 'cancelled', revision: 2 }; return route.fulfill({ json: state.value }); }
    expect(request.postDataJSON()).toEqual({ acknowledge_points_forfeiture: true });
    state.value = { id: '00000000-0000-4000-8000-0000000000c1', state: 'cooling', revision: 1, requested_at: '2026-11-08T00:00:00Z', cooling_ends_at: new Date(Date.now() + 7 * 864e5).toISOString(), completed_steps: [], blocker: '', points_policy: 'forfeit_all_points_and_pending_deductions', profile_id: '00000000-0000-4000-8000-000000000001' };
    return route.fulfill({ json: state.value });
  });
  return state;
}

test('QQ binding completes after the OneBot code and QQ Connect', async ({ page }, info) => {
  const all = catalogue(info), q = all.qq, state = qq(page, { onebot: { bound: false, revision: 0 } });
  await closure(page);
  await page.goto(`${base}/me/account?lang=${info.project.metadata.locale}`);
  await expect(page.getByText(fill(q.progress, { done: '0', total: '2' }))).toBeVisible();
  await expect(page.getByText(q.requirement)).toBeVisible();
  await page.getByRole('button', { name: fill(q.bindPart, { part: q.parts.onebot.title }) }).click();
  await expect(page.getByLabel(q.codeLabel, { exact: true })).toHaveText('StuHelper/OB-ABCDEFGHIJKLMNOP');
  await expect(page.getByText(fill(q.sendTo, { bots: 'StuHelper QQ' }))).toBeVisible();
  await expect(page.getByText(q.ownCodeOnly)).toBeVisible();
  await expect(page.getByText(q.waiting)).toBeVisible();
  expect(state.codeHeaders[0]).toHaveProperty('accept-language', info.project.metadata.locale);
  expect(state.codeHeaders[0]).not.toHaveProperty('x-stuhelper-qq-bot-replies');
  await expect(page.getByRole('dialog').getByText(fill(q.partBound, { part: q.parts.onebot.title }))).toBeVisible({ timeout: 10_000 });
  await page.getByRole('dialog').getByRole('button', { name: all.common.close, exact: true }).last().click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(state.writes[0]).toMatchObject({ path: '/codes', body: { kind: 'onebot' } });
  // QQ returns to the registered /me/qq/callback page, which confirms the binding once.
  await expect(page.locator('[aria-labelledby="qq-title"]').getByRole('checkbox')).toHaveCount(0);
  await page.route('https://qq.example.invalid/authorize', route => route.fulfill({
    status: 302, headers: { location: `${base}/me/qq/callback?state=s1&code=c1` },
  }));
  await page.getByRole('button', { name: fill(q.bindPart, { part: q.parts.connect.title }), exact: true }).click();
  await expect(page.getByText(q.callback.bound)).toBeVisible();
  await expect(page).not.toHaveURL(/code=/);
  expect(state.writes.at(-2)).toMatchObject({ path: '/connect/start', body: {} });
  expect(state.writes.at(-1)).toMatchObject({ path: '/connect/confirm', body: { state: 's1', code: 'c1' } });
  await page.getByRole('link', { name: q.callback.back }).last().click();
  await expect(page.getByText(q.complete, { exact: true }).first()).toBeVisible();
});

test('QQ profile preview is offered separately and starts unchecked', async ({ page }, info) => {
  const { qq: q } = catalogue(info);
  const state = qq(page);
  await closure(page);
  await page.route('**/api/v1/system/capabilities', route => route.fulfill({ json: {
    api_version: 1, capabilities: ['qq-binding.manage', 'qq-binding.connect', 'profiles.qq-profile-adoption'],
  } }));
  await page.goto(`${base}/me/account?lang=${info.project.metadata.locale}`);
  const consent = page.locator('[aria-labelledby="qq-title"]').getByRole('checkbox');
  await expect(consent).toBeVisible();
  await expect(consent).not.toBeChecked();
  await consent.check();
  expect(state.writes).toEqual([]);
  await page.route('https://qq.example.invalid/authorize', route => route.fulfill({ status: 302, headers: {
    location: `${base}/me/qq/callback?state=s1&code=c1`,
  } }));
  await page.getByRole('button', { name: fill(q.bindPart, { part: q.parts.connect.title }), exact: true }).click();
  await expect(page.getByText(q.callback.bound)).toBeVisible();
  expect(state.writes[0]).toMatchObject({ path: '/connect/start', body: { offer_profile: true } });
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('QQ profile offer previews same origin and can be skipped without a profile write', async ({ page }, info) => {
  const { qq: q } = catalogue(info);
  const state = qq(page);
  state.offer = { token: 'fixture_offer', expires_at: new Date(Date.now() + 300_000).toISOString(), avatar_available: true, nickname: 'سارة · QQ' };
  const writes = [];
  page.on('request', request => {
    if (new URL(request.url()).pathname.startsWith('/api/v1/profiles/') && request.method() !== 'GET') writes.push(request.method());
  });
  await page.goto(`${base}/me/qq/callback?state=fixture-state&code=fixture-code&lang=${info.project.metadata.locale}`);
  const dialog = page.getByRole('dialog', { name: q.profileAdoption.title, exact: true });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('checkbox', { name: new RegExp(q.profileAdoption.nickname) })).not.toBeChecked();
  const avatar = dialog.getByRole('checkbox', { name: q.profileAdoption.avatar, exact: true });
  await expect(avatar).toBeEnabled();
  await expect(avatar).not.toBeChecked();
  await expect.poll(() => avatar.evaluate(input => {
    const label = input.closest('label').querySelector('span');
    return input.getBoundingClientRect().x > label.getBoundingClientRect().x;
  })).toBe(info.project.metadata.locale === 'ar-EG');
  expect(state.writes.at(-1)).toMatchObject({ path: '/connect/profile-offer/avatar', body: { token: 'fixture_offer' } });
  await expect(page).toHaveURL(`${base}/me/qq/callback`);
  await expect(page.locator('html')).toHaveAttribute('dir', info.project.metadata.locale === 'ar-EG' ? 'rtl' : 'ltr');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText(q.callback.bound)).toBeVisible();
  expect(writes).toEqual([]);
});

async function expectProfileAdoption(page, info, selection) {
  const { qq: q, profile: p, common } = catalogue(info);
  const state = qq(page);
  const nickname = selection !== 'avatar';
  const avatar = selection !== 'nickname';
  state.offer = { token: 'fixture_offer', expires_at: new Date(Date.now() + 300_000).toISOString(), avatar_available: true, nickname: 'Imported name' };
  await page.route('**/api/v1/profiles/me', route => route.fulfill({ json: member.profile }));
  const incoming = [];
  await page.route('**/api/v1/profiles/me/qq-adoption', route => {
    const request = route.request();
    incoming.push({ body: request.postDataJSON(), key: request.headers()['idempotency-key'] });
    if (selection === 'both' && incoming.length === 1) return route.abort();
    return route.fulfill({ json: {
      ...member.profile, revision: 2,
      nickname: selection === 'both' ? member.profile.nickname : nickname ? 'Imported name' : member.profile.nickname,
      ...(selection === 'both' ? { nickname_submission_state: 'pending' } : {}),
      ...(avatar ? { avatar_submission_state: 'pending' } : {}),
    } });
  });
  await page.goto(`${base}/me/qq/callback?state=fixture-state&code=fixture-code&lang=${info.project.metadata.locale}`);
  const dialog = page.getByRole('dialog', { name: q.profileAdoption.title, exact: true });
  const chooseNickname = dialog.getByRole('checkbox', { name: new RegExp(q.profileAdoption.nickname) });
  const chooseAvatar = dialog.getByRole('checkbox', { name: q.profileAdoption.avatar, exact: true });
  const submit = dialog.getByRole('button', { name: q.profileAdoption.apply, exact: true });
  await expect(submit).toBeDisabled();
  if (nickname) await chooseNickname.check();
  if (avatar) await chooseAvatar.check();
  await submit.click();
  if (selection === 'both') {
    await expect(chooseNickname).toBeDisabled();
    await expect(chooseAvatar).toBeDisabled();
    await expect(dialog.getByRole('button', { name: q.profileAdoption.skip, exact: true })).toBeDisabled();
    await dialog.getByRole('button', { name: common.retryOriginal, exact: true }).click();
  }
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText(q.callback.bound, { exact: true })).toBeVisible();
  if (nickname) await expect(page.getByText(selection === 'both' ? p.nicknameReview.pending : p.nicknameReview.applied, { exact: true })).toBeVisible();
  if (avatar) await expect(page.getByText(p.avatar.pending, { exact: true })).toBeVisible();
  expect(incoming[0].key).toBeTruthy();
  expect(incoming[0].body).toEqual({ offer_token: 'fixture_offer', use_nickname: nickname, use_avatar: avatar, revision: 1 });
  expect(incoming).toEqual(selection === 'both' ? [incoming[0], incoming[0]] : [incoming[0]]);
}

test('QQ profile adoption sends only the selected nickname', ({ page }, info) => expectProfileAdoption(page, info, 'nickname'));
test('QQ profile adoption sends only the selected avatar for review', ({ page }, info) => expectProfileAdoption(page, info, 'avatar'));
test('retrying adoption of both QQ fields reuses only the original request', ({ page }, info) => expectProfileAdoption(page, info, 'both'));

test('an expired QQ profile offer preserves the completed binding and can be dismissed', async ({ page }, info) => {
  const { qq: q } = catalogue(info);
  const state = qq(page);
  state.offer = { token: 'fixture_offer', expires_at: new Date(Date.now() + 300_000).toISOString(), avatar_available: false, nickname: 'Expired preview' };
  await page.route('**/api/v1/profiles/me', route => route.fulfill({ json: member.profile }));
  await page.route('**/api/v1/profiles/me/qq-adoption', route => route.fulfill({ status: 404, json: { code: 'qq_profile_offer_not_found' } }));
  await page.goto(`${base}/me/qq/callback?state=fixture-state&code=fixture-code&lang=${info.project.metadata.locale}`);
  const dialog = page.getByRole('dialog', { name: q.profileAdoption.title, exact: true });
  await dialog.getByRole('checkbox', { name: new RegExp(q.profileAdoption.nickname) }).check();
  await dialog.getByRole('button', { name: q.profileAdoption.apply, exact: true }).click();
  await expect(dialog.getByRole('alert')).toHaveText(q.profileAdoption.expired);
  await dialog.getByRole('button', { name: q.profileAdoption.skip, exact: true }).click();
  await expect(page.getByText(q.callback.bound, { exact: true })).toBeVisible();
});

guestTest('the QQ callback shows the expired session result and a way back', async ({ page }, info) => {
  const { qq: q } = catalogue(info);
  await page.route('**/api/v1/qq-binding/connect/confirm', route => route.fulfill({
    status: 401, json: { code: 'qq_binding_unauthenticated' },
  }));
  await page.goto(`${base}/me/qq/callback?state=fixture-state&code=fixture-code&lang=${info.project.metadata.locale}`);

  const result = page.locator('main').getByRole('status');
  await expect(result.getByText(q.errors.unauthenticated, { exact: true })).toBeVisible();
  await expect(result.getByRole('link', { name: q.callback.back, exact: true })).toHaveAttribute('href', '/me/account');
  await expect(page).toHaveURL(`${base}/me/qq/callback`);
});

test('declining QQ Connect cancels the state and unlinking is directed to support', async ({ page }, info) => {
  const q = catalogue(info).qq, state = qq(page, { connect: { bound: true, revision: 1 } });
  await closure(page);
  await page.goto(`${base}/me/qq/callback?state=s2&error=access_denied&lang=${info.project.metadata.locale}`);
  await expect(page.getByText(q.callback.declined)).toBeVisible();
  expect(state.writes.at(-1)).toMatchObject({ path: '/connect/cancel', body: { state: 's2' } });
  await page.goto(`${base}/me/account?lang=${info.project.metadata.locale}`);
  const section = page.locator('[aria-labelledby="qq-title"]');
  await expect(section.getByText(q.complete, { exact: true })).toBeVisible();
  await expect(section.locator('.group-row')).toHaveCount(2);
  await expect(section.getByRole('button')).toHaveCount(0);
  await expect(section.getByRole('link', { name: q.manualUnlink })).toHaveAttribute('href', 'mailto:feedback@stuhelper.com');
  expect(state.writes).toHaveLength(1);
});

test('closure needs the points acknowledgement and the typed phrase, and can be cancelled while cooling', async ({ page }, info) => {
  const all = catalogue(info), c = all.security.closure;
  qq(page);
  const state = await closure(page);
  await page.goto(`${base}/me/account?lang=${info.project.metadata.locale}`);
  await page.getByRole('button', { name: c.request, exact: true }).click();
  const dialog = page.getByRole('dialog');
  const submit = dialog.getByRole('button', { name: c.submit });
  await expect(submit).toBeDisabled();
  await dialog.getByLabel(fill(c.typeToConfirm, { phrase: c.phrase })).fill(c.phrase);
  await expect(submit).toBeDisabled();
  await dialog.getByRole('checkbox', { name: c.points }).check();
  await submit.click();
  await expect(page.getByRole('button', { name: c.cancel, exact: true })).toBeVisible();
  expect(state.value.state).toBe('cooling');
  await page.getByRole('button', { name: c.cancel, exact: true }).click();
  await page.getByRole('alertdialog').or(page.getByRole('dialog')).getByRole('button', { name: c.cancel, exact: true }).click();
  await expect(page.getByRole('button', { name: c.request, exact: true })).toBeVisible();
});

test('a lost QQ confirmation retries the original callback without returning its code to the address', async ({ page }, info) => {
  const all = catalogue(info);
  const state = qq(page), calls = [];
  await page.route('**/api/v1/qq-binding/connect/confirm', route => {
    calls.push({ key: route.request().headers()['idempotency-key'], body: route.request().postDataJSON() });
    return calls.length === 1 ? route.abort() : route.fallback();
  });
  await page.goto(`${base}/me/qq/callback?state=fixture-state&code=fixture-code&lang=${info.project.metadata.locale}`);
  const retry = page.getByRole('button', { name: all.common.retryOriginal, exact: true });
  await expect(retry).toBeVisible();
  expect(new URL(page.url()).searchParams.has('code')).toBe(false);
  await page.getByRole('link', { name: all.qq.callback.back, exact: true }).last().click();
  await page.getByRole('dialog').getByRole('button', { name: all.common.cancel, exact: true }).click();
  await retry.click();
  await expect(page.getByText(all.qq.callback.bound, { exact: true })).toBeVisible();
  expect(state.parts.connect).toEqual({ bound: true, revision: 1 });
  expect(calls).toHaveLength(2);
  expect(calls[0]).toMatchObject({ key: expect.any(String), body: { state: 'fixture-state', code: 'fixture-code' } });
  expect(calls[1]).toEqual(calls[0]);
});

test('an unavailable QQ confirmation can retry the same request', async ({ page }, info) => {
  const all = catalogue(info), state = qq(page), calls = [];
  await page.route('**/api/v1/qq-binding/connect/confirm', route => {
    calls.push({ key: route.request().headers()['idempotency-key'], body: route.request().postDataJSON() });
    return calls.length === 1 ? route.fulfill({ status: 503, json: { code: 'qq_binding_unavailable' } }) : route.fallback();
  });
  await page.goto(`${base}/me/qq/callback?state=fixture-state&code=fixture-code&lang=${info.project.metadata.locale}`);
  await expect(page.getByText(all.qq.errors.unavailable, { exact: true })).toBeVisible();
  expect(new URL(page.url()).searchParams.has('state')).toBe(false);
  expect(new URL(page.url()).searchParams.has('code')).toBe(false);
  const retry = page.getByRole('button', { name: all.common.retryOriginal, exact: true });
  await expect(retry).toBeVisible();
  await retry.click();
  await expect(page.getByText(all.qq.callback.bound, { exact: true })).toBeVisible();
  expect(state.parts.connect).toEqual({ bound: true, revision: 1 });
  expect(calls).toHaveLength(2);
  expect(calls[0]).toMatchObject({ key: expect.any(String), body: { state: 'fixture-state', code: 'fixture-code' } });
  expect(calls[1]).toEqual(calls[0]);
});

test('a binding conflict gives the person a copyable case reference', async ({ page, context }, info) => {
  const { qq: q } = catalogue(info);
  const connectRef = 'QQC-ABCDEFGHIJKLMNOP';
  const botRef = 'QQC-QRSUVWXYZABCDEFG';
  const state = qq(page, { onebot: { bound: false, revision: 0, conflict_ref: botRef } });
  await closure(page);
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.route('**/api/v1/qq-binding/connect/confirm', route => {
    state.parts.connect.conflict_ref = connectRef;
    return route.fulfill({ status: 409, json: { code: 'qq_binding_ownership_conflict', conflict_ref: connectRef } });
  });
  await page.goto(`${base}/me/qq/callback?state=fixture-state&code=fixture-code&lang=${info.project.metadata.locale}`);
  const copy = (reference) => page.getByRole('button', { name: fill(q.conflict.copy, { reference }), exact: true });
  await expect(page.getByText(q.errors.ownership_conflict, { exact: true })).toBeVisible();
  await expect(page.getByText(connectRef, { exact: true })).toBeVisible();
  await expect(page.getByText(connectRef, { exact: true })).toHaveAttribute('dir', 'ltr');
  await copy(connectRef).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(connectRef);
  await page.getByRole('link', { name: q.callback.back, exact: true }).last().click();
  await expect(page.getByText(connectRef, { exact: true })).toBeVisible();
  await expect(page.getByText(botRef, { exact: true })).toBeVisible();
  await copy(botRef).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(botRef);
  expect(state.parts.connect.bound).toBe(false);
  expect(state.parts.onebot.bound).toBe(false);
});

test('only the QQ Connect part opens when it alone is switched on, and QQ errors are explained', async ({ page }, info) => {
  const q = catalogue(info).qq, state = qq(page, { onebot: { bound: false, revision: 0 } }, 'reauthorize');
  await closure(page);
  await page.route('**/api/v1/system/capabilities', route => route.fulfill({ json: { api_version: 1, capabilities: ['qq-binding.manage', 'qq-binding.connect'] } }));
  // QQ reports 100048 when the app lacks UnionID access: the attempt is closed and named.
  await page.goto(`${base}/me/qq/callback?state=s3&error=100048&lang=${info.project.metadata.locale}`);
  await expect(page.getByText(q.errors.unionid_permission_required)).toBeVisible();
  expect(state.writes.at(-1)).toMatchObject({ path: '/connect/cancel', body: { state: 's3' } });
  // A repeated state is an invalid callback and is never sent.
  const sent = state.writes.length;
  await page.goto(`${base}/me/qq/callback?state=a&state=b&code=c&lang=${info.project.metadata.locale}`);
  await expect(page.getByText(q.errors.invalid_state)).toBeVisible();
  expect(state.writes.length).toBe(sent);
  state.writes.length = 0;
  await page.goto(`${base}/me/account?lang=${info.project.metadata.locale}`);
  const section = page.locator('[aria-labelledby="qq-title"]');
  // Someone who already signs in with QQ is told that one more authorization completes the binding.
  await expect(section.getByText(q.login.reauthorize)).toBeVisible();
  for (const kind of ['onebot']) {
    const row = section.locator('.group-row').filter({ hasText: q.parts[kind].title });
    await expect(row.getByText(q.notOpen, { exact: true })).toBeVisible();
    await expect(row.getByRole('button')).toHaveCount(0);
  }
  const connect = section.locator('.group-row').filter({ hasText: q.parts.connect.title });
  await expect(connect.getByRole('button', { name: fill(q.bindPart, { part: q.parts.connect.title }), exact: true })).toBeVisible();
  expect(state.writes).toEqual([]);
});

test('a legacy QQ login shows the contact for manual unlinking', async ({ page }, info) => {
  const q = catalogue(info).qq, state = qq(page, {}, 'reauthorize');
  await closure(page);
  await page.goto(`${base}/me/account?lang=${info.project.metadata.locale}`);
  const section = page.locator('[aria-labelledby="qq-title"]');
  await expect(section.getByRole('button', { name: fill(q.bindPart, { part: q.parts.connect.title }), exact: true })).toBeVisible();
  await expect(section.getByRole('link', { name: q.manualUnlink })).toBeVisible();
  expect(state.writes).toEqual([]);
});

test('a slow OneBot code response never replaces a reopened dialog', async ({ page }, info) => {
  const q = catalogue(info).qq, state = qq(page, { onebot: { bound: false, revision: 0 } });
  state.holdBinding = true;
  let release;
  state.holdCode = new Promise((resolve) => { release = resolve; });
  await closure(page);
  await page.goto(`${base}/me/account?lang=${info.project.metadata.locale}`);
  await page.getByRole('button', { name: fill(q.bindPart, { part: q.parts.onebot.title }) }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await expect.poll(() => state.codeRequests).toBe(1);
  await page.getByRole('dialog').getByRole('button', { name: catalogue(info).common.close, exact: true }).first().click();
  await page.getByRole('button', { name: fill(q.bindPart, { part: q.parts.onebot.title }) }).click();
  await expect(page.getByLabel(q.codeLabel, { exact: true })).toHaveText('StuHelper/OB-BCDEFGHIJKLMNOPQ');
  release();
  await expect(page.getByLabel(q.codeLabel, { exact: true })).toHaveText('StuHelper/OB-BCDEFGHIJKLMNOPQ');
  expect(state.writes.filter((write) => write.path === '/codes').map((write) => write.body.kind)).toEqual(['onebot', 'onebot']);
  await expect(page.getByText(q.waiting)).toBeVisible();
  await expect(page.getByText(q.waitingReply)).toHaveCount(0);
});

async function freshBotStatus(page, info, trigger) {
  const all = catalogue(info), q = all.qq;
  const state = qq(page, { onebot: { bound: false, revision: 0 } });
  const now = Date.now();
  await page.clock.install({ time: now });
  await page.clock.pauseAt(now + 500);
  await closure(page);
  state.holdBinding = true;
  if (trigger === 'expiry') state.expiresAt = new Date(now + 3_200).toISOString();

  let reads = 0;
  let releaseOld;
  let releaseFresh;
  const oldPoll = new Promise((resolve) => { releaseOld = resolve; });
  const freshPoll = new Promise((resolve) => { releaseFresh = resolve; });
  state.respondStatus = async (route, current) => {
    if (state.codeRequests) {
      reads++;
      if (reads === 1) await oldPoll;
      else if (reads === 2 && trigger === 'focus') await freshPoll;
    }
    return route.fulfill({ json: current });
  };

  await page.goto(`${base}/me/account?lang=${info.project.metadata.locale}`);
  await page.getByRole('button', { name: fill(q.bindPart, { part: q.parts.onebot.title }) }).click();
  await expect(page.getByLabel(q.codeLabel, { exact: true })).toBeVisible();
  await page.clock.runFor(2_050);
  await expect.poll(() => reads).toBe(1);
  state.parts.onebot = { bound: true, revision: 1 };

  try {
    if (trigger === 'focus') {
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      await expect.poll(() => reads).toBe(2);
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      releaseFresh();
    } else {
      await page.clock.runFor(1_000);
    }
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByText(fill(q.partBound, { part: q.parts.onebot.title }))).toBeVisible();
    expect(reads).toBe(2);
    releaseOld();
    await dialog.getByRole('button', { name: all.common.close, exact: true }).last().click();
    await expect(page.getByRole('link', { name: q.manualUnlink })).toBeVisible();
  } finally {
    releaseOld();
    releaseFresh();
  }
}

test('a stale QQ binding poll is replaced on focus', ({ page }, info) => freshBotStatus(page, info, 'focus'));
test('a stale QQ binding poll is replaced on expiry', ({ page }, info) => freshBotStatus(page, info, 'expiry'));

test('manual QQ number binding requires two matching entries', async ({ page }, info) => {
  const q = catalogue(info).qq;
  const state = qq(page, { onebot: { bound: false, revision: 0 }, connect: { bound: true, revision: 1 } });
  state.mode = 'manual';
  await closure(page);
  await page.goto(`${base}/me/account?lang=${info.project.metadata.locale}`);
  await page.getByRole('button', { name: fill(q.bindPart, { part: q.parts.onebot.title }) }).click();
  const dialog = page.getByRole('dialog');
  const confirm = dialog.getByRole('button', { name: q.bind, exact: true });
  await dialog.getByLabel(q.enterNumber, { exact: true }).fill('2840137956');
  await dialog.getByLabel(q.confirmNumber, { exact: true }).fill('2840137957');
  await expect(dialog.getByText(q.numberMismatch)).toBeVisible();
  await expect(confirm).toBeDisabled();
  expect(state.writes).toEqual([]);
  await dialog.getByLabel(q.confirmNumber, { exact: true }).fill('2840137956');
  await confirm.click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText(/28\*{6}56/)).toBeVisible();
  expect(state.writes).toEqual([{ path: '/number/manual', body: { qq_number: '2840137956', confirm_qq_number: '2840137956' }, key: expect.any(String) }]);
  await expect(page.getByRole('link', { name: q.manualUnlink })).toBeVisible();
});
