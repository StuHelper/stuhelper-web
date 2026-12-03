import fs from 'node:fs';
import { expect, memberTest as test } from '../session-fixture.mjs';

const base = 'http://127.0.0.1:18787';
const catalogue = (info) => JSON.parse(fs.readFileSync(`src/locales/${info.project.metadata.locale}.json`, 'utf8'));
const fill = (text, values) => Object.entries(values).reduce((out, [key, value]) => out.replaceAll(`{${key}}`, value), text);
const group = (id, name, extra = {}) => ({ id, name, school: 'school', number: '****4821', joined: true, state: 'grace', deadline: null, requires_password: false, eligibility: 'eligible', missing_conditions: [], unknown_conditions: [], next_actions: [], ...extra });

// The caller's own groups, with the requested page recorded for assertions.
async function server(page, respond) {
  const seen = [];
  await page.route('**/api/v1/groups/me**', (route) => {
    const url = new URL(route.request().url());
    seen.push(url.search);
    return respond(route, url.searchParams);
  });
  return seen;
}

test('an application missing a QQ binding links to the binding and shows the deadline', async ({ page }, info) => {
  const { groups: g, qq } = catalogue(info);
  const unbound = { bound: false, revision: 0 };
  await page.route('**/api/v1/qq-binding/me', route => route.fulfill({ json: {
    complete: false, onebot: unbound, official: unbound, connect: unbound, qq_number: '', connect_login: 'unbound',
  } }));
  await server(page, (route) => route.fulfill({ json: { items: [group('g1', 'Algorithms Q&A', { joined: false, state: 'awaiting_verification', deadline: '2026-11-12T04:00:00Z', eligibility: 'ineligible', missing_conditions: ['qq_onebot', 'password'], next_actions: ['bind_qq_onebot', 'submit_password'] })], next_cursor: '' } }));
  await page.goto(`${base}/me/groups?lang=${info.project.metadata.locale}`);
  const card = page.getByRole('listitem').filter({ hasText: 'Algorithms Q&A' });
  const conditions = card.getByRole('list');
  await expect(card.getByText(g.eligibility.ineligible, { exact: true })).toBeVisible();
  await expect(conditions.getByText(g.condition.qq_onebot, { exact: true })).toBeVisible();
  await expect(conditions.getByText(g.condition.qq_official, { exact: true })).toHaveCount(0);
  await expect(conditions.getByText(g.condition.qq_connect, { exact: true })).toHaveCount(0);
  await expect(card.getByText(g.hint.submit_password, { exact: true })).toBeVisible();
  await expect(card.locator('time')).toHaveAttribute('datetime', '2026-11-12T04:00:00Z');
  await card.getByRole('link', { name: g.action.bind_qq_onebot, exact: true }).click();
  await expect(page).toHaveURL(/\/me\/account#qq-onebot$/);
  await expect(page.locator('#qq-onebot').getByRole('button', { name: fill(qq.bindPart, { part: qq.parts.onebot.title }), exact: true })).toBeVisible();
});

test('facts that cannot be confirmed are named and the list refreshes on request', async ({ page }, info) => {
  const g = catalogue(info).groups, locale = info.project.metadata.locale;
  const facts = new Intl.ListFormat(locale, { type: 'conjunction' }).format([g.fact.student_stage, g.fact.bot_channel]);
  let eligibility = 'unknown';
  const seen = await server(page, (route) => route.fulfill({ json: { items: [group('g1', 'Physics', { eligibility, unknown_conditions: eligibility === 'unknown' ? ['student_stage', 'bot_channel'] : [], next_actions: eligibility === 'unknown' ? ['refresh'] : [] })], next_cursor: '' } }));
  await page.goto(`${base}/me/groups?lang=${locale}`);
  await expect(page.getByText(fill(g.unknown, { facts }), { exact: true })).toBeVisible();
  eligibility = 'eligible';
  await page.getByRole('button', { name: g.refresh, exact: true }).click();
  await expect(page.getByText(g.eligibility.eligible, { exact: true })).toBeVisible();
  await expect(page.getByText(fill(g.unknown, { facts }), { exact: true })).toHaveCount(0);
  expect(seen).toEqual(['?limit=50', '?limit=50']);
});

test('later pages load on request and the empty list explains itself', async ({ page }, info) => {
  const all = catalogue(info);
  const seen = await server(page, (route, query) => route.fulfill({ json: query.get('cursor') ? { items: [group('g2', 'Second group')], next_cursor: '' } : { items: [group('g1', 'First group')], next_cursor: 'g1' } }));
  await page.goto(`${base}/me/groups?lang=${info.project.metadata.locale}`);
  await expect(page.getByText('First group', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: all.common.loadMore, exact: true }).click();
  await expect(page.getByText('Second group', { exact: true })).toBeVisible();
  expect(seen).toEqual(['?limit=50', '?cursor=g1&limit=50']);
});

test('an empty list and a failed load each say so', async ({ page }, info) => {
  const all = catalogue(info);
  let fail = true;
  await server(page, (route) => (fail ? route.fulfill({ status: 503, json: { code: 'groups_unavailable' } }) : route.fulfill({ json: { items: [], next_cursor: '' } })));
  await page.goto(`${base}/me/groups?lang=${info.project.metadata.locale}`);
  await expect(page.getByText(all.errors.unavailable, { exact: true })).toBeVisible();
  fail = false;
  await page.getByRole('button', { name: all.common.retry, exact: true }).click();
  await expect(page.getByText(all.groups.empty, { exact: true })).toBeVisible();
});

test('group cards show the school and passcode, and offer only enabled QQ binding channels', async ({ page }, info) => {
  const all = catalogue(info), g = all.groups;
  await page.route('**/api/v1/system/capabilities', (route) => route.fulfill({ json: { api_version: 1, capabilities: ['groups.read', 'qq-binding.manage', 'qq-binding.official'] } }));
  await page.route('**/api/v1/verification/schools**', (route) => route.fulfill({ json: [{ id: 'school', name: 'Demo University', enabled: true, methods: ['school_sso'], notice_version: 'v1', opening_date: '2026-09-01', newcomer_days: 30, email_domain: 'demo.edu', material_types: [], revision: 1 }] }));
  await server(page, (route) => route.fulfill({ json: { items: [group('g1', 'Security Lab', { requires_password: true, eligibility: 'ineligible', missing_conditions: ['qq_onebot', 'qq_official', 'qq_connect', 'password'], next_actions: ['bind_qq_onebot', 'bind_qq_official', 'bind_qq_connect', 'verify_student'] })], next_cursor: '' } }));
  await page.goto(`${base}/me/groups?lang=${info.project.metadata.locale}`);
  const card = page.getByRole('listitem').filter({ hasText: 'Security Lab' });
  await expect(card.getByText('Demo University', { exact: true })).toBeVisible();
  await expect(card.getByText(g.passwordRequired, { exact: true })).toBeVisible();
  await expect(card.getByRole('link', { name: g.action.bind_qq_onebot, exact: true })).toHaveCount(0);
  await expect(card.getByRole('link', { name: g.action.bind_qq_connect, exact: true })).toHaveCount(0);
  await expect(card.getByRole('link', { name: g.action.bind_qq_official, exact: true })).toHaveAttribute('href', '/me/account#qq-official');
  await expect(card.getByRole('link', { name: g.action.verify_student, exact: true })).toBeVisible();
});

test('my groups display only the passcode hint provided for each passcode group', async ({ page }, info) => {
  const g = catalogue(info).groups;
  const publicHint = 'Read <b>the pinned QQ announcement</b>';
  await server(page, (route) => route.fulfill({ json: { items: [
    group('hint', 'Group with hint', { requires_password: true, password_hint: publicHint }),
    group('plain', 'Group with no hint', { requires_password: true }),
    group('hidden', 'Group without passcode', { password_hint: 'Unused hint' }),
  ], next_cursor: '' } }));

  await page.goto(`${base}/me/groups?lang=${info.project.metadata.locale}`);
  const withHint = page.getByRole('listitem').filter({ hasText: 'Group with hint' });
  await expect(withHint.getByText(g.passwordRequired, { exact: true })).toBeVisible();
  await expect(withHint.getByText(publicHint, { exact: true })).toBeVisible();
  const withoutHint = page.getByRole('listitem').filter({ hasText: 'Group with no hint' });
  await expect(withoutHint.getByText(g.passwordRequired, { exact: true })).toBeVisible();
  await expect(withoutHint.getByText(publicHint, { exact: true })).toHaveCount(0);
  await expect(page.getByText('Unused hint', { exact: true })).toHaveCount(0);
});
