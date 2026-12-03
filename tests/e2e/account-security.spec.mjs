import fs from 'node:fs';
import { expect, memberTest as test } from '../session-fixture.mjs';

const base = 'http://127.0.0.1:18787';
const catalogue = (info) => JSON.parse(fs.readFileSync(`src/locales/${info.project.metadata.locale}.json`, 'utf8'));
const fill = (text, values) => Object.entries(values).reduce((out, [key, value]) => out.replace(`{${key}}`, value), text);

// QQ binding server following the qq-binding contract.
function qq(page, initial = {}, login = 'unbound') {
  const state = { parts: { onebot: { bound: true, revision: 1 }, official: { bound: false, revision: 0 }, connect: { bound: false, revision: 0 }, ...initial }, writes: [], codeRequests: 0, codeHeaders: [], login };
  const status = () => ({ complete: Object.values(state.parts).every((part) => part.bound), ...structuredClone(state.parts), qq_number: state.parts.onebot.bound ? state.qqNumber ?? '2840137956' : '', connect_login: state.login });
  page.route('**/api/v1/qq-binding/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace('/api/v1/qq-binding', '');
    if (request.method() === 'GET' && path === '/me') {
      // The bot reports the code shortly after it was generated.
      if (state.codeRequests && !state.parts.official.bound && !state.holdBinding) state.parts.official = { bound: true, revision: 1 };
      const current = status();
      return state.respondStatus ? state.respondStatus(route, current) : route.fulfill({ json: current });
    }
    const body = request.postDataJSON();
    state.writes.push({ path, body, key: request.headers()['idempotency-key'] });
    if (path === '/codes') {
      state.codeRequests++;
      state.codeHeaders.push(request.headers());
      // By default the official bot replies in the chat and the OneBot bot stays silent.
      const bot = body.kind === 'onebot' ? { platform: 'onebot', bot_id: '2118785781', display_name: 'StuHelper QQ', replies: false } : { platform: 'official', bot_id: '3889001', display_name: 'StuHelper', replies: true };
      if (state.holdCode?.kind === body.kind) await state.holdCode.until;
      return route.fulfill({ json: { code: 'ABCDEFGHIJKLMNOP', copy_text: `StuHelper/${body.kind === 'onebot' ? 'OB' : 'QQ'}-ABCDEFGHIJKLMNOP`, bots: [bot], expires_at: state.expiresAt ?? new Date(Date.now() + 300_000).toISOString(), notice_key: 'qq_binding.only_own_code' } });
    }
    if (path === '/connect/start') return route.fulfill({ json: { url: 'https://qq.example.invalid/authorize', expires_at: new Date(Date.now() + 300_000).toISOString() } });
    if (path === '/connect/confirm') { state.parts.connect = { bound: true, revision: 1 }; state.login = 'linked'; return route.fulfill({ json: status() }); }
    if (path === '/connect/cancel') return route.fulfill({ json: status() });
    const unlink = /^\/bindings\/(\w+)\/unlink$/.exec(path);
    if (unlink) {
      if (unlink[1] === 'connect' && state.onlySignIn) return route.fulfill({ status: 409, json: { code: 'qq_binding_last_sign_in_method' } });
      state.parts[unlink[1]] = { bound: false, revision: state.parts[unlink[1]].revision + 1 };
      if (unlink[1] === 'connect') state.login = 'unbound';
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

test('QQ binding shows three parts and completes after the bot code and QQ Connect', async ({ page }, info) => {
  const all = catalogue(info), q = all.qq, state = qq(page);
  await closure(page);
  await page.goto(`${base}/me/account?lang=${info.project.metadata.locale}`);
  await expect(page.getByText(fill(q.progress, { done: '1', total: '3' }))).toBeVisible();
  await expect(page.getByText(q.requirement)).toBeVisible();
  await page.getByRole('button', { name: fill(q.bindPart, { part: q.parts.official.title }) }).click();
  await expect(page.getByLabel(q.codeLabel, { exact: true })).toHaveText('StuHelper/QQ-ABCDEFGHIJKLMNOP');
  await expect(page.getByText(fill(q.sendTo, { bots: 'StuHelper' }))).toBeVisible();
  await expect(page.getByText(q.ownCodeOnly)).toBeVisible();
  // The official bot replies in the chat; the dialog also reports the result once the server sees the code.
  await expect(page.getByText(q.waitingReply)).toBeVisible();
  expect(state.codeHeaders[0]).toHaveProperty('accept-language', info.project.metadata.locale);
  expect(state.codeHeaders[0]).not.toHaveProperty('x-stuhelper-qq-bot-replies');
  await expect(page.getByRole('dialog').getByText(fill(q.partBound, { part: q.parts.official.title }))).toBeVisible({ timeout: 10_000 });
  await page.getByRole('dialog').getByRole('button', { name: all.common.close, exact: true }).last().click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(state.writes[0]).toMatchObject({ path: '/codes', body: { kind: 'official' } });
  // QQ returns to the registered /me/qq/callback page, which confirms the binding once.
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

test('declining QQ Connect cancels the state, and unbinding one part makes binding incomplete', async ({ page }, info) => {
  const all = catalogue(info), q = all.qq, state = qq(page, { official: { bound: true, revision: 1 }, connect: { bound: true, revision: 1 } });
  await closure(page);
  await page.goto(`${base}/me/qq/callback?state=s2&error=access_denied&lang=${info.project.metadata.locale}`);
  await expect(page.getByText(q.callback.declined)).toBeVisible();
  expect(state.writes.at(-1)).toMatchObject({ path: '/connect/cancel', body: { state: 's2' } });
  await page.goto(`${base}/me/account?lang=${info.project.metadata.locale}`);
  await expect(page.getByText(q.complete, { exact: true }).first()).toBeVisible();
  await page.getByRole('button', { name: fill(q.unlinkPart, { part: q.parts.onebot.title }) }).click();
  await expect(page.getByRole('alertdialog').or(page.getByRole('dialog'))).toContainText(q.unlinkWarning);
  await page.getByRole('alertdialog').or(page.getByRole('dialog')).getByRole('button', { name: q.unlink, exact: true }).click();
  await expect(page.getByText(fill(q.progress, { done: '2', total: '3' }))).toBeVisible();
  expect(state.writes.at(-1)).toMatchObject({ path: '/bindings/onebot/unlink', body: { revision: 1 } });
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
  for (const kind of ['onebot', 'official']) {
    const row = section.locator('.group-row').filter({ hasText: q.parts[kind].title });
    await expect(row.getByText(q.notOpen, { exact: true })).toBeVisible();
    await expect(row.getByRole('button')).toHaveCount(0);
  }
  const connect = section.locator('.group-row').filter({ hasText: q.parts.connect.title });
  await expect(connect.getByRole('button', { name: fill(q.bindPart, { part: q.parts.connect.title }), exact: true })).toBeVisible();
  expect(state.writes).toEqual([]);
});

test('an account with only the older QQ login can remove it here, unless QQ is its last way to sign in', async ({ page }, info) => {
  const q = catalogue(info).qq, state = qq(page, {}, 'reauthorize');
  state.onlySignIn = true;
  await closure(page);
  await page.goto(`${base}/me/account?lang=${info.project.metadata.locale}`);
  const connect = page.locator('[aria-labelledby="qq-title"] .group-row').filter({ hasText: q.parts.connect.title });
  const unlink = connect.getByRole('button', { name: fill(q.unlinkPart, { part: q.parts.connect.title }), exact: true });
  await expect(connect.getByRole('button', { name: fill(q.bindPart, { part: q.parts.connect.title }), exact: true })).toBeVisible();
  await unlink.click();
  const dialog = page.getByRole('alertdialog').or(page.getByRole('dialog'));
  await expect(dialog).toContainText(q.unlinkConnectWarning);
  await dialog.getByRole('button', { name: q.unlink, exact: true }).click();
  await expect(page.getByText(q.errors.last_sign_in_method)).toBeVisible();
  expect(state.login).toBe('reauthorize');
  state.onlySignIn = false;
  await dialog.getByRole('button', { name: q.unlink, exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(unlink).toHaveCount(0);
  await expect(connect.getByRole('button', { name: fill(q.bindPart, { part: q.parts.connect.title }), exact: true })).toBeVisible();
  const writes = state.writes.filter((write) => write.path === '/bindings/connect/unlink');
  expect(writes.map((write) => write.body)).toEqual([{ revision: 0 }, { revision: 0 }]);
});

test('a silent bot says so, and a slow code answer from a closed dialog never fills the next one', async ({ page }, info) => {
  const q = catalogue(info).qq, state = qq(page, { onebot: { bound: false, revision: 0 } });
  state.holdBinding = true;
  let release;
  state.holdCode = { kind: 'onebot', until: new Promise((resolve) => { release = resolve; }) };
  await closure(page);
  await page.goto(`${base}/me/account?lang=${info.project.metadata.locale}`);
  await page.getByRole('button', { name: fill(q.bindPart, { part: q.parts.onebot.title }) }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  // Close while the OneBot code is still on its way, then open the official bot instead.
  await page.getByRole('dialog').getByRole('button', { name: catalogue(info).common.close, exact: true }).first().click();
  await page.getByRole('button', { name: fill(q.bindPart, { part: q.parts.official.title }) }).click();
  await expect(page.getByLabel(q.codeLabel, { exact: true })).toHaveText('StuHelper/QQ-ABCDEFGHIJKLMNOP');
  release();
  await page.waitForTimeout(500);
  await expect(page.getByLabel(q.codeLabel, { exact: true })).toHaveText('StuHelper/QQ-ABCDEFGHIJKLMNOP');
  expect(state.writes.filter((write) => write.path === '/codes').map((write) => write.body.kind)).toEqual(['onebot', 'official']);
  // The OneBot bot stays silent and the page says so.
  await page.getByRole('dialog').getByRole('button', { name: catalogue(info).common.close, exact: true }).first().click();
  await page.getByRole('button', { name: fill(q.bindPart, { part: q.parts.onebot.title }) }).click();
  await expect(page.getByLabel(q.codeLabel, { exact: true })).toHaveText('StuHelper/OB-ABCDEFGHIJKLMNOP');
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
    await expect(page.getByRole('button', { name: fill(q.unlinkPart, { part: q.parts.onebot.title }) })).toBeVisible();
  } finally {
    releaseOld();
    releaseFresh();
  }
}

test('a stale QQ binding poll is replaced on focus', ({ page }, info) => freshBotStatus(page, info, 'focus'));
test('a stale QQ binding poll is replaced on expiry', ({ page }, info) => freshBotStatus(page, info, 'expiry'));

test('a slow QQ unlink readback cannot replace a newer binding', async ({ page }, info) => {
  const all = catalogue(info), q = all.qq;
  const state = qq(page, { onebot: { bound: false, revision: 0 }, official: { bound: true, revision: 1 } });
  await closure(page);
  state.holdBinding = true;
  state.qqNumber = '28******56';
  let oldReadStarted = false;
  let releaseOld;
  const oldRead = new Promise((resolve) => { releaseOld = resolve; });
  state.respondStatus = async (route, current) => {
    if (!oldReadStarted && state.writes.some(({ path }) => path === '/bindings/official/unlink')) {
      oldReadStarted = true;
      await oldRead;
      return route.fulfill({ json: current, headers: { 'x-qq-test-snapshot': 'old' } });
    }
    return route.fulfill({ json: current });
  };

  await page.goto(`${base}/me/account?lang=${info.project.metadata.locale}`);
  await page.getByRole('button', { name: fill(q.unlinkPart, { part: q.parts.official.title }) }).click();
  const confirmation = page.getByRole('alertdialog').or(page.getByRole('dialog'));
  await confirmation.getByRole('button', { name: q.unlink, exact: true }).click();
  await expect.poll(() => oldReadStarted).toBe(true);

  try {
    await page.getByRole('button', { name: fill(q.bindPart, { part: q.parts.onebot.title }) }).click();
    await expect(page.getByLabel(q.codeLabel, { exact: true })).toBeVisible();
    state.parts.onebot = { bound: true, revision: 1 };
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByText(fill(q.partBound, { part: q.parts.onebot.title }))).toBeVisible();

    const readback = page.waitForResponse((response) => response.headers()['x-qq-test-snapshot'] === 'old');
    releaseOld();
    await (await readback).finished();
    await dialog.getByRole('button', { name: all.common.close, exact: true }).last().click();
    await expect(page.getByText(/28\*{6}56/)).toBeVisible();
    await expect(page.getByRole('button', { name: fill(q.bindPart, { part: q.parts.official.title }) })).toBeVisible();
  } finally {
    releaseOld();
  }
});
