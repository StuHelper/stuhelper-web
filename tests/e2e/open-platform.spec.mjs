import fs from 'node:fs';
import { expect, memberTest as test } from '../session-fixture.mjs';

const base = 'http://127.0.0.1:18787';
const catalogue = (info) => JSON.parse(fs.readFileSync(`src/locales/${info.project.metadata.locale}.json`, 'utf8'));
const fill = (text, values) => Object.entries(values).reduce((out, [key, value]) => out.replaceAll(`{${key}}`, value), text);
const policy = { grant_seconds: 180 * 86400, token_seconds: 3600, daily_quota: 1000 };
const app = (values) => ({ id: 'app-1', name: 'Timetable widget', purpose: 'Shows the timetable.', redirect_uris: ['https://widget.example.invalid/cb'], requested_scopes: ['profile', 'schedule'], approved_scopes: ['profile', 'schedule'], client_type: 'confidential', state: 'active', note: '', revision: 2, credential_revision: 1, policy, created_at: '2026-10-01T00:00:00Z', ...values });
const authorizeUrl = (locale, scope = 'profile schedule') => `${base}/oauth/authorize?${new URLSearchParams({
  response_type: 'code', client_id: 'app-1', redirect_uri: 'https://widget.example.invalid/cb', scope,
  state: 's1', code_challenge: 'a'.repeat(43), code_challenge_method: 'S256', lang: locale,
})}`;

// Open-platform server following the contract. Writes are recorded with their idempotency keys.
async function platform(page) {
  const state = {
    apps: [app({})],
    grants: [{
      id: 'grant-1', app_id: 'app-1', app_name: 'Timetable widget', subject: 'me',
      scopes: ['profile', 'schedule'], state: 'active', revision: 4,
      granted_at: '2026-11-01T00:00:00Z', updated_at: '2026-11-02T00:00:00Z', expires_at: '2027-01-01T00:00:00Z',
    }],
    notices: [{ id: 'notice-1', app_id: 'app-1', subject: 'user-1', scopes: ['schedule'], reason: 'user_revoked', created_at: '2026-11-01T00:00:00Z', sequence: 1 }],
    writes: [],
    credentialKeys: new Set(),
    lastConsent: 0,
    rejectDecision: false,
  };
  await page.route('**/api/v1/open-platform/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace('/api/v1/open-platform', '');
    if (request.method() === 'GET') {
      if (path === '/apps') return route.fulfill({ json: { items: state.apps } });
      if (path === '/grants') {
        const stateFilter = new URL(request.url()).searchParams.get('state');
        return route.fulfill({ json: { items: state.grants.filter(grant => !stateFilter || grant.state === stateFilter) } });
      }
      if (/^\/apps\/[^/]+\/notices$/.test(path)) {
        const { searchParams } = new URL(request.url());
        const notices = state.notices.filter(notice => notice.app_id === path.split('/')[2]);
        const pending = notices.filter(notice => !notice.acknowledgement || notice.acknowledgement === 'received');
        return route.fulfill({ json: { items: searchParams.get('pending_ack') === 'true' ? pending : notices } });
      }
      return route.fulfill({ status: 404, json: { code: 'not_found' } });
    }
    const body = request.postDataJSON();
    const key = request.headers()['idempotency-key'];
    state.writes.push({ path, body, key });
    if (path === '/grants/grant-1/revoke') {
      const scopes = state.grants[0].scopes.filter((scope) => !body.scopes.includes(scope));
      state.grants = [{
        ...state.grants[0], scopes, revision: 5, updated_at: '2026-11-03T00:00:00Z',
        ...(scopes.length ? { state: 'active' } : { state: 'revoked', termination_reason: 'user_revoked' }),
      }];
      return route.fulfill({ json: state.grants[0] });
    }
    if (path === '/apps') {
      const created = app({ id: 'app-2', name: body.name, purpose: body.purpose, redirect_uris: body.redirect_uris, requested_scopes: body.requested_scopes, approved_scopes: [], client_type: body.client_type, state: 'pending', revision: 1, credential_revision: 0 });
      state.apps = [created, ...state.apps];
      return route.fulfill({ json: created });
    }
    if (path === '/apps/app-1/credential') {
      const first = !state.credentialKeys.has(key);
      state.credentialKeys.add(key);
      return route.fulfill({ json: { app_id: 'app-1', revision: 2, retrievable: first, ...(first ? { client_secret: 'opsecret_fixture' } : {}) } });
    }
    if (path === '/apps/app-1/notices/notice-1/ack') {
      state.notices = [{ ...state.notices[0], acknowledgement: body.status, note: body.note, acknowledged_at: '2026-11-08T00:00:00Z' }];
      return route.fulfill({ json: state.notices[0] });
    }
    if (path === '/consents') {
      const { id, name, purpose, client_type, policy } = state.apps[0];
      const activeGrant = state.grants.find((grant) => grant.app_id === id && grant.state === 'active');
      return route.fulfill({ json: {
        id: `consent-${++state.lastConsent}`, application: { id, name, purpose, client_type, grant_seconds: policy.grant_seconds },
        requested_scopes: body.scope, active_granted_scopes: activeGrant?.scopes ?? [],
        ...(activeGrant ? { active_grant_expires_at: activeGrant.expires_at } : {}),
        redirect_uri: body.redirect_uri, expires_at: '2030-01-01T00:00:00Z', qq_tiers: [],
      } });
    }
    if (path === `/consents/consent-${state.lastConsent}/decision`) {
      if (state.rejectDecision) {
        state.rejectDecision = false;
        return route.fulfill({ status: 409, json: { code: 'conflict', reason: 'consent_grant_changed' } });
      }
      return route.fulfill({ json: { redirect_uri: `https://widget.example.invalid/cb?${body.decision === 'approve' ? 'code=c1' : 'error=access_denied'}&state=s1` } });
    }
    return route.fulfill({ status: 404, json: { code: 'not_found' } });
  });
  return state;
}

test('withdrawing one scope keeps the rest of the grant', async ({ page }, info) => {
  const all = catalogue(info), p = all.platform, state = await platform(page);
  await page.goto(`${base}/me/apps?lang=${info.project.metadata.locale}`);
  await expect(page.getByText('Timetable widget', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: p.grants.revoke, exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText(p.grants.revokeAllNotice, { exact: true })).toBeVisible();
  await dialog.getByRole('checkbox', { name: new RegExp(p.scopes.profile.title) }).uncheck();
  await expect(dialog.getByText(p.grants.revokeAllNotice, { exact: true })).toHaveCount(0);
  await dialog.getByRole('button', { name: p.grants.revokeSubmit, exact: true }).click();
  await expect(page.getByText(fill(p.grants.revokedSome, { name: 'Timetable widget' }), { exact: true })).toBeVisible();
  expect(state.writes).toEqual([{ path: '/grants/grant-1/revoke', body: { revision: 4, scopes: ['schedule'] }, key: expect.any(String) }]);
  await expect(page.getByRole('list', { name: p.grants.scopes }).getByText(p.scopes.schedule.title, { exact: true })).toHaveCount(0);
  await expect(page.getByRole('list', { name: p.grants.scopes }).getByText(p.scopes.profile.title, { exact: true })).toBeVisible();
});

test('the active grants page never pages through revoked history', async ({ page }, info) => {
  const all = catalogue(info), state = await platform(page);
  const queries = [];
  await page.route('**/api/v1/open-platform/grants?**', route => {
    const query = new URL(route.request().url()).searchParams;
    queries.push(query.get('state'));
    if (query.get('state') === 'active') return route.fallback();
    return route.fulfill({ json: { items: state.grants, next: 'history-page' } });
  });
  state.grants[0] = { ...state.grants[0], scopes: [], state: 'revoked', termination_reason: 'user_revoked' };
  await page.goto(`${base}/me/apps?lang=${info.project.metadata.locale}`);
  await expect(page.getByText(all.platform.grants.empty, { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: all.common.loadMore, exact: true })).toHaveCount(0);
  expect(queries).toEqual(['active']);
});

test('a new application checks redirect addresses and is submitted for review', async ({ page }, info) => {
  const all = catalogue(info), d = all.platform.developer, state = await platform(page);
  await page.goto(`${base}/me/developer?lang=${info.project.metadata.locale}`);
  await page.getByRole('button', { name: d.create, exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel(d.name, { exact: true }).fill('Review exporter');
  await dialog.getByLabel(d.purpose, { exact: true }).fill('Exports public reviews to a table.');
  await dialog.getByLabel(d.redirects, { exact: true }).fill('http://export.example.invalid/cb');
  await expect(dialog.getByText(d.redirectProblem.https, { exact: true })).toBeVisible();
  await dialog.getByLabel(d.redirects, { exact: true }).fill('https://export.example.invalid/cb\nhttps://export.example.invalid/cb');
  await expect(dialog.getByText(d.redirectProblem.duplicate, { exact: true })).toBeVisible();
  await dialog.getByLabel(d.redirects, { exact: true }).fill('https://export.example.invalid/cb');
  await dialog.getByRole('radio', { name: new RegExp(d.clientTypes.public.title) }).check();
  await dialog.getByRole('checkbox', { name: new RegExp(all.platform.scopes.public_reviews.title) }).check();
  await dialog.getByRole('button', { name: d.submit, exact: true }).click();
  await expect(page.getByText(fill(d.submitted, { name: 'Review exporter' }), { exact: true })).toBeVisible();
  expect(state.writes.at(-1)).toMatchObject({ path: '/apps', body: { name: 'Review exporter', redirect_uris: ['https://export.example.invalid/cb'], requested_scopes: ['public_reviews'], client_type: 'public' } });
  expect(state.writes.at(-1).body).not.toHaveProperty('revision');
  await expect(page.getByText(d.state.pending, { exact: true })).toBeVisible();
});

test('the pending badge requests only an outstanding notice', async ({ page }, info) => {
  const d = catalogue(info).platform.developer;
  const state = await platform(page);
  const queries = [];
  await page.route('**/api/v1/open-platform/apps/app-1/notices?**', route => {
    const query = new URL(route.request().url()).searchParams;
    queries.push({ pending: query.get('pending_ack'), limit: query.get('limit'), after: query.get('after') });
    if (query.get('pending_ack') === 'true') return route.fallback();
    return route.fulfill({ json: { items: [{ ...state.notices[0], id: 'acknowledged', acknowledgement: 'deleted' }], next: '2' } });
  });
  await page.goto(`${base}/me/developer?lang=${info.project.metadata.locale}`);
  const badge = page.getByText(d.notices.pendingBadge, { exact: true });
  await expect.poll(() => queries[0]).toMatchObject({ pending: 'true', limit: '1' });
  await expect(badge).toBeVisible();
  await page.getByRole('button', { name: d.notices.open, exact: true }).click();
  await expect(page.getByRole('dialog').getByText(d.notices.status.deleted, { exact: true })).toBeVisible();
  await expect(badge).toHaveCount(1);
  await expect.poll(() => queries.length).toBe(3);
  expect(queries.filter(query => query.pending === 'true')).toHaveLength(2);
  expect(queries.filter(query => !query.pending)).toEqual([{ pending: null, limit: '100', after: null }]);
});

test('a rotated secret is shown once and a withdrawal notice records the reported result', async ({ page }, info) => {
  const all = catalogue(info), d = all.platform.developer, state = await platform(page);
  await page.goto(`${base}/me/developer?lang=${info.project.metadata.locale}`);
  await expect(page.getByText(d.notices.pendingBadge, { exact: true })).toBeVisible();
  await page.getByRole('button', { name: d.rotate, exact: true }).click();
  await page.getByRole('alertdialog').or(page.getByRole('dialog')).getByRole('button', { name: d.rotate, exact: true }).click();
  await expect(page.getByText('opsecret_fixture', { exact: true })).toBeVisible();
  expect(state.writes.at(-1)).toMatchObject({ path: '/apps/app-1/credential', body: { revision: 1 } });
  await page.keyboard.press('Escape');
  await expect(page.getByText(d.secretCloseConfirm, { exact: true })).toBeVisible();
  await expect(page.getByText('opsecret_fixture', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: d.secretSaved, exact: true }).click();
  await expect(page.getByText('opsecret_fixture', { exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: d.notices.open, exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText(d.notices.reason.user_revoked, { exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: d.notices.answer, exact: true }).click();
  await dialog.getByRole('radio', { name: d.notices.status.retention_exception, exact: true }).check();
  await expect(dialog.getByRole('button', { name: d.notices.send, exact: true })).toBeDisabled();
  await dialog.getByLabel(d.notices.retentionReason, { exact: true }).fill('Tax records kept for five years.');
  await dialog.getByRole('button', { name: d.notices.send, exact: true }).click();
  await expect(dialog.getByText(d.notices.status.retention_exception, { exact: true })).toBeVisible();
  await expect(page.getByText(d.notices.pendingBadge, { exact: true })).toHaveCount(0);
  expect(state.writes.at(-1)).toMatchObject({ path: '/apps/app-1/notices/notice-1/ack', body: { status: 'retention_exception', note: 'Tax records kept for five years.' } });
});

test('consent requires an explicit choice and returns to the application with the selected scopes', async ({ page }, info) => {
  const all = catalogue(info), c = all.platform.consent, state = await platform(page);
  await page.route('https://widget.example.invalid/cb**', (route) => route.fulfill({ contentType: 'text/html', body: '<p>landing</p>' }));
  await page.goto(authorizeUrl(info.project.metadata.locale));
  await expect(page.getByRole('heading', { name: fill(c.heading, { name: 'Timetable widget' }) })).toBeVisible();
  const approve = page.getByRole('button', { name: new RegExp(c.approve.split('{')[0].trim().replace(/[()（]/g, '')) });
  await expect(approve).toBeDisabled();
  await page.getByRole('checkbox', { name: new RegExp(all.platform.scopes.schedule.title) }).check();
  await approve.click();
  await expect(page).toHaveURL('https://widget.example.invalid/cb?code=c1&state=s1');
  expect(state.writes[0]).toMatchObject({ path: '/consents', body: { client_id: 'app-1', scope: ['profile', 'schedule'], state: 's1', code_challenge_method: 'S256' } });
  expect(state.writes[1]).toMatchObject({ path: '/consents/consent-1/decision', body: { decision: 'approve', scopes: ['schedule'] } });
});

test('consent discloses sensitive existing scopes and refreshes a changed grant before approval', async ({ page }, info) => {
  const { locale } = info.project.metadata;
  const { platform: { consent: c, scopes } } = catalogue(info), state = await platform(page);
  state.apps[0].approved_scopes = ['profile', 'qq_binding_details', 'schedule'];
  state.grants[0].scopes = ['qq_binding_details'];
  state.rejectDecision = true;
  await page.goto(authorizeUrl(locale, 'profile'));

  const current = page.getByRole('region', { name: c.currentScopes });
  const final = page.getByRole('region', { name: c.finalScopes });
  const profile = page.getByRole('checkbox', { name: new RegExp(scopes.profile.title) });
  const approve = page.getByRole('button', { name: new RegExp(c.approve.split('{')[0].trim().replace(/[()（]/g, '')) });
  await expect(current.getByText(scopes.qq_binding_details.title, { exact: true })).toBeVisible();
  const formatter = new Intl.DateTimeFormat(locale, { calendar: 'gregory', timeZone: 'Asia/Shanghai', dateStyle: 'medium', timeStyle: 'short' });
  await expect(current).toContainText(fill(c.currentExpiry, { time: formatter.format(new Date(state.grants[0].expires_at)) }));
  await expect(approve).toBeDisabled();
  await profile.check();
  await expect(final).toContainText(scopes.qq_binding_details.title);
  await expect(final).toContainText(scopes.profile.title);
  const duration = new Intl.NumberFormat(locale, { style: 'unit', unit: 'day', unitDisplay: 'long' }).format(180);
  await expect(final).toContainText(fill(c.renewal, { duration }));
  await approve.click();
  await expect(page.getByRole('alert')).toContainText(c.restartRequired);
  await expect(approve).toBeDisabled();
  expect(state.writes[1]).toMatchObject({ path: '/consents/consent-1/decision', body: { decision: 'approve', scopes: ['profile'] } });

  state.grants[0].scopes = ['schedule'];
  await page.getByRole('button', { name: c.restart, exact: true }).click();
  await expect(current.getByText(scopes.schedule.title, { exact: true })).toBeVisible();
  await expect(current.getByText(scopes.qq_binding_details.title, { exact: true })).toHaveCount(0);
  await expect(profile).not.toBeChecked();
  await expect(final).toHaveCount(0);
  expect(state.writes.at(-1)).toMatchObject({ path: '/consents', body: { scope: ['profile'] } });
  expect(state.writes.at(-1).key).not.toBe(state.writes[0].key);
});

test('a developer can finish a received withdrawal notice and later report deletion after retention', async ({ page }, info) => {
  const { platform: { developer: d } } = catalogue(info), state = await platform(page);
  await page.goto(`${base}/me/developer?lang=${info.project.metadata.locale}`);
  const badge = page.getByText(d.notices.pendingBadge, { exact: true });
  await expect(badge).toBeVisible();
  await page.getByRole('button', { name: d.notices.open, exact: true }).click();
  const dialog = page.getByRole('dialog');
  const reply = dialog.getByRole('button', { name: d.notices.answer, exact: true });
  const status = (name) => dialog.getByRole('radio', { name: d.notices.status[name], exact: true });
  const send = () => dialog.getByRole('button', { name: d.notices.send, exact: true }).click();

  await reply.click();
  await status('received').check();
  await send();
  await expect(dialog.getByText(d.notices.status.received, { exact: true })).toBeVisible();
  await expect(badge).toBeVisible();
  await expect(reply).toBeVisible();
  await reply.click();
  await expect(status('received')).toHaveCount(0);
  await status('retention_exception').check();
  await dialog.getByLabel(d.notices.retentionReason, { exact: true }).fill('Statutory retention');
  await send();
  await expect(badge).toHaveCount(0);
  await reply.click();
  await expect(dialog.getByRole('radio')).toHaveCount(1);
  await expect(status('deleted')).toBeChecked();
  await send();
  await expect(dialog.getByText(d.notices.status.deleted, { exact: true })).toBeVisible();
  await expect(reply).toHaveCount(0);
  expect(state.writes.map(({ body }) => body.status)).toEqual(['received', 'retention_exception', 'deleted']);
});

test('only pending applications and those needing changes can be resubmitted', async ({ page }, info) => {
  const { platform: { developer: d } } = catalogue(info), state = await platform(page);
  state.apps = [
    app({ id: 'app-1', name: 'Suspended app', state: 'suspended' }),
    app({ id: 'app-2', name: 'Archived app', state: 'suspended', archived_at: '2026-11-01T00:00:00Z' }),
    app({ id: 'app-3', name: 'Pending app', state: 'pending' }),
    app({ id: 'app-4', name: 'Changes needed', state: 'changes_requested' }),
  ];
  await page.goto(`${base}/me/developer?lang=${info.project.metadata.locale}`);
  const card = name => page.getByRole('listitem').filter({ has: page.getByRole('heading', { name, exact: true }) });
  const submit = name => card(name).getByRole('button', { name: d.resubmit, exact: true });
  await expect(card('Suspended app')).toBeVisible();
  await expect(submit('Suspended app')).toHaveCount(0);
  await expect(card('Suspended app')).toContainText(d.suspendedRecovery);
  await expect(submit('Archived app')).toHaveCount(0);
  await expect(card('Archived app').getByText(d.state.archived, { exact: true })).toBeVisible();
  await expect(submit('Pending app')).toBeVisible();
  await expect(submit('Changes needed')).toBeVisible();
});

test('an incomplete authorization link is rejected without contacting the server', async ({ page }, info) => {
  const c = catalogue(info).platform.consent, state = await platform(page);
  await page.goto(`${base}/oauth/authorize?response_type=code&client_id=app-1&scope=profile&state=s1&lang=${info.project.metadata.locale}`);
  await expect(page.getByRole('alert')).toContainText(c.invalid);
  expect(state.writes).toEqual([]);
});
