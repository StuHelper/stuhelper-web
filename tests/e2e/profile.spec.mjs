import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { member } from './demo-fixture.mjs';
import { expect, memberTest, test } from '../session-fixture.mjs';

const base = 'http://127.0.0.1:18787';
const catalogue = (info) => JSON.parse(fs.readFileSync(`src/locales/${info.project.metadata.locale}.json`, 'utf8'));

function avatarManagement(page) {
  return page.route('**/api/v1/system/capabilities', route => route.fulfill({ json: {
    api_version: 1, capabilities: ['profiles.manage', 'profiles.avatar-management'],
  } }));
}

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

memberTest('the personal profile shows its confirmed avatar without advertising unavailable writes', async ({ page }, info) => {
  const p = catalogue(info).profile;
  const state = profiles(page);
  state.profile.avatar_version_id = 'fixture-avatar';
  const avatar = `/api/v1/profiles/${state.profile.id}/avatar`;
  await page.route(`**${avatar}`, route => route.fulfill({ path: 'public/brand.png' }));
  await page.goto(`${base}/me/profile?lang=${info.project.metadata.locale}`);
  const current = page.locator(`main img[src="${avatar}"]`);
  await expect(current).toBeVisible();
  await expect.poll(() => current.evaluate(img => img.naturalWidth)).toBeGreaterThan(0);
  await expect(page.getByLabel(p.avatar.choose, { exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: p.avatar.remove, exact: true })).toHaveCount(0);
  expect(state.writes).toEqual([]);
});

memberTest('removing an avatar cancels pending review without losing unsaved preferences', async ({ page }, info) => {
  await avatarManagement(page);
  const state = profiles(page);
  state.profile.avatar_version_id = 'current-avatar';
  state.profile.avatar_submission_state = 'pending';
  const p = catalogue(info).profile;
  const requests = [];
  const imagePath = `/api/v1/profiles/${state.profile.id}/avatar`;
  await page.route(`**${imagePath}`, route => route.fulfill({ path: 'public/brand.png' }));
  await page.route('**/api/v1/profiles/me/avatar', route => {
    requests.push(route.request().postDataJSON());
    delete state.profile.avatar_version_id;
    delete state.profile.avatar_submission_state;
    return route.fulfill({ json: { ...state.profile, revision: 2 } });
  });
  await page.goto(`${base}/me/profile?lang=${info.project.metadata.locale}`);
  await expect(page.getByText(p.avatar.pending, { exact: true })).toBeVisible();
  const bio = page.getByRole('textbox', { name: p.bio, exact: true });
  await bio.fill('Unsaved personal note');
  await page.getByRole('button', { name: p.avatar.remove, exact: true }).click();
  await expect(page.getByText(p.avatar.pending, { exact: true })).toHaveCount(0);
  await expect(page.locator(`main img[src="${imagePath}"]`)).toHaveCount(0);
  await expect(bio).toHaveValue('Unsaved personal note');
  expect(requests).toEqual([{ avatar_version_id: '', revision: member.profile.revision }]);
  expect(state.writes).toEqual([]);
});

memberTest('replacing a profile avatar uses the existing media upload and waits for approval', async ({ page }, info) => {
  await avatarManagement(page);
  const p = catalogue(info).profile;
  const state = profiles(page);
  const received = [];
  const next = { id: 'new-avatar', file_id: 'avatar-file', number: 1, revision: 1, upload_id: 'avatar-upload', uploaded_bytes: 0, filename: 'brand.png', content_type: 'image/png', size: fs.statSync('public/brand.png').size, sha256: 'a'.repeat(64), state: 'created', approved: false, upload_expires_at: new Date(Date.now() + 300_000).toISOString(), retain_until: new Date(Date.now() + 300_000).toISOString(), cleanup_complete: false, error_code: '' };
  await page.route('**/api/v1/media/profiles/profile_avatar/intake?**', route => route.fulfill({ json: { mode: 'cos_only' } }));
  await page.route('**/api/v1/media/uploads', route => {
    received.push(route.request().postDataJSON());
    return route.fulfill({ json: next });
  });
  await page.route('**/api/v1/media/uploads/avatar-upload', route => route.fulfill({ json: { ...next, healthy: 0, desired: 1, storage_state: 'pending' } }));
  await page.route('**/api/v1/media/uploads/avatar-upload/content', route => route.fulfill({ json: { ...next, state: 'verifying', uploaded_bytes: next.size } }));
  await page.route('**/api/v1/profiles/me/avatar', route => {
    received.push(route.request().postDataJSON());
    return route.fulfill({ json: { ...state.profile, avatar_submission_state: 'pending', revision: 2 } });
  });
  await page.goto(`${base}/me/profile?lang=${info.project.metadata.locale}`);
  await page.getByLabel(p.avatar.choose, { exact: true }).setInputFiles('public/brand.png');
  await page.getByRole('button', { name: p.avatar.upload, exact: true }).click();
  await expect(page.getByText(p.avatar.pending, { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: p.avatar.cancelPending, exact: true })).toBeVisible();
  await expect(page.locator('main img[src$="/avatar"]')).toHaveCount(0);
  expect(received).toEqual([expect.objectContaining({ purpose: 'profile_avatar', filename: next.filename, content_type: next.content_type, size: next.size, sha256: expect.stringMatching(/^[a-f0-9]{64}$/) }), { avatar_version_id: next.id, revision: member.profile.revision }]);
});

memberTest('the personal profile picks up an approved avatar without a second write', async ({ page }, info) => {
  const p = catalogue(info).profile;
  const state = profiles(page);
  state.profile.avatar_submission_state = 'pending';
  const imagePath = `/api/v1/profiles/${state.profile.id}/avatar`;
  await page.route(`**${imagePath}`, route => route.fulfill({ path: 'public/brand.png' }));
  await page.clock.install();
  await page.goto(`${base}/me/profile?lang=${info.project.metadata.locale}`);
  await expect(page.getByText(p.avatar.pending, { exact: true })).toBeVisible();
  await expect(page.locator(`main img[src="${imagePath}"]`)).toHaveCount(0);
  delete state.profile.avatar_submission_state;
  state.profile.avatar_version_id = 'reviewed-avatar';
  state.profile.revision += 1;
  await page.clock.fastForward(10_500);
  await expect(page.getByText(p.avatar.pending, { exact: true })).toHaveCount(0);
  await expect(page.locator(`main img[src="${imagePath}"]`)).toBeVisible();
  expect(state.writes).toEqual([]);
});

memberTest('a pending first nickname keeps the empty active value and does not block preference edits', async ({ page }, info) => {
  const p = catalogue(info).profile;
  const blank = { ...member.profile, nickname: '', nickname_required: true };
  const writes = [];
  await page.route('**/api/v1/profiles/me', route => {
    const req = route.request();
    if (req.method() === 'GET') return route.fulfill({ json: blank });
    const body = req.postDataJSON();
    writes.push(body);
    return route.fulfill({ json: { ...blank, bio: body.bio, nickname_submission_state: 'pending', revision: 1 + writes.length } });
  });
  await page.goto(`${base}/me/profile?lang=${info.project.metadata.locale}`);
  const nick = page.getByRole('textbox', { name: p.nickname, exact: true });
  const save = page.getByRole('button', { name: p.save, exact: true });
  await nick.fill('First nickname');
  await save.click();
  await expect(page.getByText(p.nicknameReview.pending, { exact: true })).toBeVisible();
  await expect(page.getByText(p.saved, { exact: true })).toHaveCount(0);
  await expect(nick).toHaveValue('');
  await page.getByRole('textbox', { name: p.bio, exact: true }).fill('New personal note');
  await save.click();
  await expect(page.getByText(p.saved, { exact: true })).toBeVisible();
  await expect(page.getByText(p.nicknameReview.pending, { exact: true })).toBeVisible();
  expect(writes).toHaveLength(2);
  expect(writes[1]).toMatchObject({ nickname: '', bio: 'New personal note', revision: 2 });
});

memberTest('a rejected nickname stays editable while the last active name remains in use', async ({ page }, info) => {
  const { profile: p, nav } = catalogue(info);
  await page.route('**/api/v1/profiles/me', route => route.fulfill({ json:
    route.request().method() === 'GET' ? member.profile : { ...member.profile, revision: 2, nickname_submission_state: 'rejected' },
  }));
  await page.goto(`${base}/me/profile?lang=${info.project.metadata.locale}`);
  const nick = page.getByRole('textbox', { name: p.nickname, exact: true });
  await nick.fill('Rejected candidate');
  await page.getByRole('button', { name: p.save, exact: true }).click();
  await expect(page.getByText(p.nicknameReview.rejected, { exact: true })).toBeVisible();
  await expect(nick).toHaveValue('Rejected candidate');
  await expect(nick).toBeEditable();
  await expect(page.getByText(p.saved, { exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: nav.account, exact: true }).click();
  await expect(page.getByText(member.profile.nickname, { exact: true })).toBeVisible();
});

memberTest('the overview acknowledges a first nickname in review and lets the owner edit again', async ({ page }, info) => {
  const { profile: p, me, common } = catalogue(info);
  const blank = { ...member.profile, nickname: '', nickname_required: true };
  const writes = [];
  await page.route('**/api/v1/auth/session', route => route.fulfill({ json: { ...member, profile: blank } }));
  await page.route('**/api/v1/profiles/me', route => {
    const req = route.request();
    if (req.method() === 'GET') return route.fulfill({ json: blank });
    writes.push(req.postDataJSON());
    return route.fulfill({ json: { ...blank, nickname_submission_state: 'pending', revision: 2 } });
  });
  await page.goto(`${base}/me?lang=${info.project.metadata.locale}`);
  const edit = page.getByRole('button', { name: me.profile.edit, exact: true });
  await edit.click();
  await page.getByRole('textbox', { name: me.profile.nickname, exact: true }).fill('First nickname');
  await page.getByRole('button', { name: common.save, exact: true }).click();
  await expect(page.getByText(p.nicknameReview.pending, { exact: true })).toBeVisible();
  await expect(page.getByText(me.profile.saved, { exact: true })).toHaveCount(0);
  await expect(edit).toBeEnabled();
  expect(writes).toEqual([{ nickname: 'First nickname', revision: 1 }]);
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

test('closed profile links show a tombstone and no personal data or content list', async ({ page }, info) => {
  const { id } = member.profile;
  const messages = catalogue(info);
  await page.route('**/api/v1/system/capabilities', route => route.fulfill({ json: { api_version: 1, capabilities: ['profiles.public'] } }));
  await page.route('**/api/v1/profiles/' + id, route => route.fulfill({ json: {
    id, nickname: '已注销用户', bio: 'Should never be shown', visibility: {}, affiliations: [], facts_state: 'hidden',
  } }));
  for (const target of [id, 'closed']) {
    await page.goto(`${base}/profiles/${target}?lang=${info.project.metadata.locale}`);
    await expect(page.locator('main h1')).toHaveText(messages.profile.closedTitle);
    await expect(page.locator('main')).toContainText(messages.profile.closedNotice);
    await expect(page.getByText('Should never be shown')).toHaveCount(0);
    await expect(page.locator('main img')).toHaveCount(0);
  }
});
