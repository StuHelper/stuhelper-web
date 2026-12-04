import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { member } from './demo-fixture.mjs';
import { expect, memberTest, test } from '../session-fixture.mjs';

const base = 'http://127.0.0.1:18787';
const catalogue = (info) => JSON.parse(fs.readFileSync(`src/locales/${info.project.metadata.locale}.json`, 'utf8'));

function profiles(page, conflictFirst = false) {
  const state = { profile: structuredClone(member.profile), writes: [], conflict: conflictFirst };
  page.route('**/api/v1/profiles/me', async (route) => {
    const request = route.request();
    if (request.method() === 'GET') return route.fulfill({ json: state.profile });
    const body = request.postDataJSON();
    state.writes.push(body);
    if (state.conflict) {
      state.conflict = false;
      state.profile = { ...state.profile, visibility: { ...state.profile.visibility, school: false }, revision: state.profile.revision + 1 };
      return route.fulfill({ status: 409, json: { code: 'conflict' } });
    }
    state.profile = { ...state.profile, ...body, revision: state.profile.revision + 1 };
    return route.fulfill({ json: state.profile });
  });
  return state;
}

memberTest('profile writes use the current browser session and origin', async ({ page }, info) => {
  const sessionId = randomUUID();
  let csrf = randomUUID();
  await page.context().addCookies([
    { url: base, name: 'stuhelper_session', value: sessionId, httpOnly: true },
    { url: base, name: 'stuhelper_csrf', value: csrf },
  ]);
  const writes = [];
  await page.route('**/api/v1/profiles/me', async route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: member.profile });
    const headers = await route.request().allHeaders();
    writes.push({
      session: headers.cookie?.split('; ').includes(`stuhelper_session=${sessionId}`),
      origin: headers.origin,
      csrf: headers['x-csrf-token'] === csrf,
    });
    return route.fulfill({ json: { ...member.profile, ...route.request().postDataJSON(), revision: member.profile.revision + 1 } });
  });
  const labels = catalogue(info).profile;
  await page.goto(`${base}/me/profile?lang=${info.project.metadata.locale}`);
  await page.getByRole('textbox', { name: labels.nickname, exact: true }).fill('Updated name');
  csrf = randomUUID();
  await page.context().addCookies([{ url: base, name: 'stuhelper_csrf', value: csrf }]);
  await page.getByRole('button', { name: labels.save, exact: true }).click();
  await expect.poll(() => writes).toEqual([{ session: true, origin: base, csrf: true }]);
});

memberTest('profile counts code points, saves visibility and keeps input after a conflict', async ({ page }, info) => {
  const all = catalogue(info), p = all.profile, state = profiles(page, true);
  await page.goto(`${base}/me/profile?lang=${info.project.metadata.locale}`);
  const nickname = page.getByRole('textbox', { name: p.nickname, exact: true });
  await nickname.fill('😀'.repeat(21));
  await expect(page.getByText(p.tooLong.replace('{max}', '20')).first()).toBeVisible();
  await expect(page.getByRole('button', { name: p.save, exact: true })).toBeDisabled();
  await nickname.fill('😀'.repeat(20));
  await expect(page.getByText('20/20')).toBeVisible();
  await page.getByRole('region', { name: p.publicShows }).getByRole('checkbox', { name: p.visibility.grade, exact: true }).check();
  await page.getByRole('button', { name: p.save, exact: true }).click();
  await expect(page.getByRole('alert')).toContainText(p.conflict);
  await page.getByRole('button', { name: p.reload, exact: true }).click();
  await expect(nickname).toHaveValue('😀'.repeat(20));
  await page.getByRole('button', { name: p.save, exact: true }).click();
  await expect(page.getByText(p.saved)).toBeVisible();
  expect(state.writes.at(-1)).toMatchObject({ nickname: '😀'.repeat(20), revision: 2, visibility: { grade: true, school: false } });
});

memberTest('group card fields start off and only the allowed ones are saved', async ({ page }, info) => {
  const p = catalogue(info).profile, state = profiles(page);
  await page.goto(`${base}/me/profile?lang=${info.project.metadata.locale}`);
  const card = page.getByRole('region', { name: p.card.title });
  for (const key of ['nickname', 'name', 'school', 'department', 'grade', 'student_id', 'gender']) await expect(card.getByRole('checkbox', { name: p.card.fields[key], exact: true })).not.toBeChecked();
  await card.getByRole('checkbox', { name: p.card.fields.nickname, exact: true }).check();
  await card.getByRole('checkbox', { name: p.card.fields.grade, exact: true }).check();
  await page.getByRole('button', { name: p.save, exact: true }).click();
  await expect(page.getByText(p.saved)).toBeVisible();
  expect(state.writes.at(-1).group_card_consent).toEqual({ school: false, grade: true, department: false, name: false, student_id: false, gender: false, nickname: true });
  // The public profile switches are separate; the same-named grade switch there is unchanged.
  expect(state.writes.at(-1).visibility.grade).toBe(false);
});

memberTest('an interrupted profile update retries the original content and key', async ({ page }, info) => {
  const all = catalogue(info), p = all.profile;
  const state = profiles(page), writes = [];
  await page.route('**/api/v1/profiles/me', route => {
    if (route.request().method() !== 'PUT') return route.fallback();
    writes.push({ body: route.request().postDataJSON(), key: route.request().headers()['idempotency-key'] });
    return writes.length === 1 ? route.abort() : route.fallback();
  });
  await page.goto(`${base}/me/profile?lang=${info.project.metadata.locale}`);
  await page.getByRole('textbox', { name: p.nickname, exact: true }).fill('Example name');
  await page.getByRole('button', { name: p.save, exact: true }).click();
  await page.getByRole('button', { name: all.common.retryOriginal, exact: true }).click();
  await expect(page.getByText(p.saved, { exact: true })).toBeVisible();
  expect(writes).toHaveLength(2);
  expect(writes[0].key).toBeTruthy();
  expect(writes[1]).toEqual(writes[0]);
  expect(state.profile.nickname).toBe('Example name');
});

memberTest('saving a profile locks every submitted field until the server replies', async ({ page }, info) => {
  const p = catalogue(info).profile, state = profiles(page);
  let release;
  const response = new Promise(resolve => { release = resolve; });
  await page.route('**/api/v1/profiles/me', async route => {
    if (route.request().method() === 'PUT') await response;
    return route.fallback();
  });
  await page.goto(`${base}/me/profile?lang=${info.project.metadata.locale}`);
  const name = page.getByRole('textbox', { name: p.nickname, exact: true });
  const visibility = page.getByRole('region', { name: p.publicShows }).getByRole('checkbox', { name: p.visibility.school, exact: true });
  const groupCard = page.getByRole('region', { name: p.card.title }).getByRole('checkbox', { name: p.card.fields.grade, exact: true });
  await name.fill('Example profile');
  await visibility.uncheck();
  await groupCard.check();
  const write = page.waitForRequest(request => request.url().endsWith('/api/v1/profiles/me') && request.method() === 'PUT');
  await page.getByRole('button', { name: p.save, exact: true }).click();
  await write;
  try {
    await expect(name).toBeDisabled();
    await expect(visibility).toBeDisabled();
    await expect(groupCard).toBeDisabled();
  } finally { release(); }
  await expect(page.getByText(p.saved, { exact: true })).toBeVisible();
  await expect(visibility).toBeEnabled();
  await expect(groupCard).toBeEnabled();
  expect(state.writes).toEqual([expect.objectContaining({ visibility: expect.objectContaining({ school: false }), group_card_consent: expect.objectContaining({ grade: true }) })]);
});

test('a guest opens a shared profile using only its published facts and current avatar', async ({ page }, info) => {
  const { id, visibility } = member.profile;
  await page.route('**/api/v1/system/capabilities', route => route.fulfill({ json: { api_version: 1, capabilities: ['profiles.public'] } }));
  const reads = [];
  await page.route('**/api/v1/profiles/**', route => {
    const path = new URL(route.request().url()).pathname;
    reads.push(path);
    if (path.endsWith('/avatar')) return route.fulfill({ path: 'public/brand.png' });
    if (path.endsWith(id)) return route.fulfill({ json: {
      id, nickname: 'Shared profile', bio: 'Published biography', avatar_version_id: id,
      visibility: { ...visibility, grade: false, department: false },
      affiliations: [{ school_id: 'school', school_name: 'Published School', badge: 'student' }], facts_state: 'available',
    } });
    return route.fulfill({ status: 404 });
  });
  await page.goto(`${base}/profiles/${id}?lang=${info.project.metadata.locale}`);
  await expect(page.getByRole('heading', { level: 1, name: 'Shared profile' })).toBeVisible();
  await expect(page.getByText('Published biography')).toBeVisible();
  await expect(page.getByText('Published School', { exact: true })).toBeVisible();
  await expect.poll(() => page.locator(`img[src="/api/v1/profiles/${id}/avatar"]`).evaluate(img => img.naturalWidth)).toBeGreaterThan(0);
  expect(reads).toEqual([`/api/v1/profiles/${id}`, `/api/v1/profiles/${id}/avatar`]);
});
