import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fixture as academicFixture } from './academic-fixture.mjs';
import { expect, memberTest as test } from '../session-fixture.mjs';
import { recordDialogUntilClosed } from './dialog-helpers.mjs';

const base = 'http://127.0.0.1:18787';
const catalogue = (info) => JSON.parse(fs.readFileSync(`src/locales/${info.project.metadata.locale}.json`, 'utf8'));

// Favorites server following the contract: revisions, idempotency keys and a default folder.
function favorites(page) {
  const state = {
    folders: [{ id: 'default', name: '', is_default: true, revision: 1 }, { id: 'exam', name: 'Exam', is_default: false, revision: 1 }],
    items: [
      { id: 'f1', kind: 'course', target_id: 'course', title: 'Test Course', folder_id: 'default', revision: 1, created_at: '2026-11-01T00:00:00Z' },
      { id: 'f2', kind: 'teacher', target_id: 'teacher', title: 'Test Teacher', folder_id: 'exam', revision: 1, created_at: '2026-11-02T00:00:00Z' },
    ],
    writes: [],
  };
  const view = (folder) => {
    const rows = state.items.filter((item) => item.folder_id === folder.id);
    const count = (kind) => rows.filter((item) => item.kind === kind).length;
    return { ...folder, item_count: rows.length, kind_counts: { course: count('course'), teacher: count('teacher'), resource: count('resource') } };
  };
  page.route('**/api/v1/favorites/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace('/api/v1/favorites', '');
    if (request.method() === 'GET' && path === '/folders') return route.fulfill({ json: { items: state.folders.map(view), next: '' } });
    if (request.method() === 'GET' && path === '/items') {
      let rows = state.items;
      if (url.searchParams.get('kind')) rows = rows.filter((row) => row.kind === url.searchParams.get('kind'));
      if (url.searchParams.get('folder_id')) rows = rows.filter((row) => row.folder_id === url.searchParams.get('folder_id'));
      if (url.searchParams.get('target_ids')) rows = rows.filter((row) => url.searchParams.get('target_ids').split(',').includes(row.target_id));
      return route.fulfill({ json: { items: rows, next: '' } });
    }
    const body = request.postDataJSON();
    state.writes.push({ path, body, key: request.headers()['idempotency-key'] });
    const [, kind, id, action] = path.split('/');
    if (kind === 'folders' && action === 'rename') {
      const folder = state.folders.find((row) => row.id === id);
      if (body.revision !== folder.revision) return route.fulfill({ status: 409, json: { code: 'conflict', reason: 'revision_conflict' } });
      Object.assign(folder, { name: body.name, revision: folder.revision + 1 });
      return route.fulfill({ json: view(folder) });
    }
    if (kind === 'folders' && action === 'delete') {
      state.folders = state.folders.filter((row) => row.id !== id);
      for (const item of state.items) if (item.folder_id === id) item.folder_id = 'default';
      return route.fulfill({ json: { id, removed: true } });
    }
    if (kind === 'items' && action === 'move') {
      const item = state.items.find((row) => row.id === id);
      Object.assign(item, { folder_id: body.folder_id, revision: item.revision + 1 });
      return route.fulfill({ json: item });
    }
    if (kind === 'items' && action === 'remove') {
      state.items = state.items.filter((row) => row.id !== id);
      return route.fulfill({ json: { id, removed: true } });
    }
    if (path === '/items') {
      const item = { id: `f${state.items.length + 3}`, ...body, folder_id: body.folder_id ?? 'default', title: 'Test Course', revision: 1, created_at: '2026-11-03T00:00:00Z' };
      state.items.push(item);
      return route.fulfill({ json: item });
    }
    return route.fulfill({ status: 404, json: { code: 'not_found' } });
  });
  return state;
}

test('favorites and my reviews share the personal frame and the selected folder keeps its menu', async ({ page }, info) => {
  const locale = info.project.metadata.locale, m = catalogue(info), mobile = info.project.name.startsWith('mobile');
  const rtl = locale === 'ar-EG';
  await academicFixture(page);
  const state = favorites(page);
  for (let i = 1; i <= 5; i++) state.folders.push({ id: `unit-${i}`, name: `Semester ${i}`, is_default: false, revision: 1 });
  async function capture(name) {
    if (!process.env.FAVORITES_SCREENSHOTS || !['zh-CN', 'ar-EG'].includes(locale)) return;
    fs.mkdirSync(process.env.FAVORITES_SCREENSHOTS, { recursive: true });
    await page.screenshot({ path: path.join(process.env.FAVORITES_SCREENSHOTS, `${info.project.name}-${name}.png`), animations: 'disabled' });
  }
  async function frame(route, title) {
    await page.goto(`/me/${route}?lang=${locale}`);
    await expect(page.locator('html')).toHaveAttribute('dir', rtl ? 'rtl' : 'ltr');
    const heading = page.getByRole('heading', { level: 1, name: title });
    await expect(heading).toBeVisible();
    const sidebar = page.locator('.me-nav');
    if (mobile) {
      await expect(sidebar).toBeHidden();
      await expect(page.locator('.page-back')).toBeVisible();
    } else {
      await expect(sidebar).toBeVisible();
      await expect(sidebar.locator(`a[href="/me/${route}"]`)).toHaveAttribute('aria-current', 'page');
    }
    await page.evaluate(() => document.fonts.ready);
    return heading.evaluate(node => {
      const rect = node.getBoundingClientRect(), main = node.closest('.me-content'), nav = document.querySelector('.me-nav').getBoundingClientRect();
      const content = main.getBoundingClientRect(), rtl = document.dir === 'rtl';
      return { start: rtl ? innerWidth - rect.right : rect.left, top: rect.top + scrollY,
        font: getComputedStyle(node).fontSize, contentWidth: content.width, sectionGap: getComputedStyle(main).rowGap,
        navGap: rtl ? nav.left - content.right : content.left - nav.right };
    });
  }
  const reviews = await frame('reviews', m.me.reviews);
  await expect(page.getByRole('tab', { name: m.me.reviewTabs.entries, exact: true })).toBeVisible();
  await capture('reviews');
  const detail = await frame('favorites', m.favorites.title);
  expect(detail).toEqual(reviews);
  if (!mobile) expect(detail.navGap).toBeGreaterThan(0);
  const rail = page.getByRole('navigation', { name: m.favorites.folders });
  await expect(rail).toHaveCSS('flex-direction', mobile ? 'row' : 'column');
  if (mobile) {
    expect(await rail.evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true);
    await rail.getByRole('button', { name: /Semester 5/ }).scrollIntoViewIfNeeded();
    expect(await rail.evaluate(el => Math.abs(el.scrollLeft))).toBeGreaterThan(0);
  }
  const folder = rail.getByRole('button', { name: /Exam/ });
  await folder.click();
  const selected = rail.locator('.folder[aria-pressed="true"]');
  await expect(selected).toContainText('Exam');
  const trigger = rail.getByRole('button', { name: m.favorites.manageFolderItem.replace('{p0}', 'Exam') });
  await trigger.scrollIntoViewIfNeeded();
  const [button, label, menu, viewport] = await Promise.all([selected, selected.locator('.truncate'), trigger, rail].map(part => part.boundingBox()));
  expect(menu.x).toBeGreaterThanOrEqual(Math.max(button.x, viewport.x) - 1);
  expect(menu.x + menu.width).toBeLessThanOrEqual(Math.min(button.x + button.width, viewport.x + viewport.width) + 1);
  expect(Math.abs(menu.y + menu.height / 2 - button.y - button.height / 2)).toBeLessThan(1);
  expect(rtl ? label.x - menu.x - menu.width : menu.x - label.x - label.width).toBeGreaterThanOrEqual(-1);
  if (!mobile) {
    const content = page.locator('section.main.stack');
    const gap = await content.evaluate(section => {
      const title = section.querySelector('.sort').getBoundingClientRect();
      const filters = section.querySelector('.toolbar input').getBoundingClientRect();
      return filters.top - title.bottom - parseFloat(getComputedStyle(section).rowGap);
    });
    expect(gap, 'a long folder rail must not stretch a short list').toBeLessThanOrEqual(4);
  }
  await capture('favorites');
  await trigger.click();
  await expect(page.getByRole('menuitem', { name: m.favorites.rename })).toBeVisible();
  await capture('menu');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  if (!mobile) {
    // The personal sidebar still fits but leaves less than 44rem for folders and items together.
    await page.keyboard.press('Escape');
    await page.setViewportSize({ width: 960, height: 800 });
    await expect(page.locator('.me-nav')).toBeVisible();
    await expect(rail).toHaveCSS('flex-direction', 'row');
  }
});

test('favorite links resolve object references before opening published course and teacher addresses', async ({ page }, info) => {
  await academicFixture(page);
  const state = favorites(page);
  state.items[1].target_id = 'teacher-a';
  for (const [title, kind, id] of [['Test Course', 'courses', 'course'], ['Test Teacher', 'teachers', 'teacher-a']]) {
    await page.goto(`${base}/me/favorites?lang=${info.project.metadata.locale}`);
    const link = page.getByRole('link', { name: title, exact: true }).first();
    await expect(link).toHaveAttribute('href', `/${kind}/id/${id}`);
    const lookup = page.waitForResponse(response => new URL(response.url()).pathname === `/api/v1/catalog/objects/${id}/resolution`);
    await link.click();
    expect((await lookup).status()).toBe(200);
    await expect(page).toHaveURL(url => url.pathname === `/${kind}/${id}`);
  }
});

test('favorites list folders, rename a folder in place and move an item', async ({ page }, info) => {
  const all = catalogue(info), f = all.favorites, state = favorites(page);
  await page.goto(`${base}/me/favorites?lang=${info.project.metadata.locale}`);
  await expect(page.getByRole('link', { name: 'Test Course', exact: true }).first()).toBeVisible();
  await expect(page.getByRole('button', { name: new RegExp(f.defaultFolder) })).toBeVisible();
  await page.getByRole('button', { name: /Exam/ }).click();
  await expect(page.getByRole('link', { name: 'Test Course', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: f.manageFolderItem.replace('{p0}', 'Exam') }).click();
  await page.getByRole('menuitem', { name: f.rename }).click();
  const field = page.getByRole('textbox', { name: f.renameFolder.replace('{p0}', 'Exam') });
  await field.fill('Finals');
  await field.press('Enter');
  await expect(page.getByRole('button', { name: /Finals/ }).first()).toBeVisible();
  expect(state.writes.at(-1)).toMatchObject({ path: '/folders/exam/rename', body: { name: 'Finals', revision: 1 } });
  await page.getByRole('button', { name: new RegExp(f.all) }).click();
  await page.getByRole('button', { name: f.manageItem.replace('{p0}', 'Test Course') }).click();
  await page.getByRole('menuitem', { name: 'Finals' }).click();
  await expect(page.getByText(f.movedTo.replace('{p0}', 'Finals'))).toBeVisible();
  expect(state.writes.at(-1)).toMatchObject({ path: '/items/f1/move', body: { folder_id: 'exam', revision: 1 } });
});

test('removing a favorite can be undone into the original folder', async ({ page }, info) => {
  const all = catalogue(info), f = all.favorites, state = favorites(page);
  await page.goto(`${base}/me/favorites?lang=${info.project.metadata.locale}`);
  await page.getByRole('button', { name: f.manageItem.replace('{p0}', 'Test Teacher') }).click();
  await page.getByRole('menuitem', { name: f.remove }).click();
  await expect(page.getByRole('link', { name: 'Test Teacher', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: all.common.undo, exact: true }).click();
  await expect.poll(() => state.writes.at(-1)).toMatchObject({ path: '/items', body: { kind: 'teacher', target_id: 'teacher', folder_id: 'exam' } });
});

test('the course page shows the saved state and removes the favorite', async ({ page }, info) => {
  const all = catalogue(info), f = all.favorites;
  // Routes registered later take precedence, so the favorites server goes after the catalog fixture.
  await academicFixture(page);
  const state = favorites(page);
  await page.goto(`${base}/courses/course?lang=${info.project.metadata.locale}`);
  const button = page.getByRole('button', { name: f.saved, exact: true });
  await expect(button).toHaveAttribute('aria-pressed', 'true');
  await button.click();
  await expect(page.getByRole('button', { name: f.add, exact: true })).toHaveAttribute('aria-pressed', 'false');
  expect(state.writes.at(-1)).toMatchObject({ path: '/items/f1/remove', body: { revision: 1 } });
});

test('saving a favorite offers quick move to folder, persists selected folder on back, and confirms folder deletion', async ({ page }, info) => {
  const all = catalogue(info), f = all.favorites;
  await academicFixture(page);
  const state = favorites(page);
  state.items = state.items.filter((row) => row.id !== 'f1');

  await page.goto(`${base}/courses/course?lang=${info.project.metadata.locale}`);
  await page.getByRole('button', { name: f.add, exact: true }).click();
  await page.getByRole('button', { name: f.moveTo, exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: /Exam/ }).click();
  await expect(page.getByText(f.movedTo.replace('{p0}', 'Exam'))).toBeVisible();
  expect(state.writes.at(-1)).toMatchObject({ path: '/items/f4/move', body: { folder_id: 'exam', revision: 1 } });

  await page.goto(`${base}/me/favorites?lang=${info.project.metadata.locale}`);
  await page.getByRole('button', { name: /Exam/ }).click();
  await expect.poll(() => new URL(page.url()).searchParams.get('folder')).toBe('exam');
  await page.getByRole('link', { name: 'Test Course', exact: true }).first().click();
  await expect(page).toHaveURL(/\/courses\/course/);
  await page.goBack();
  await expect(page.getByRole('button', { name: /Exam/ }).first()).toHaveAttribute('aria-pressed', 'true');

  await page.getByRole('button', { name: f.manageFolderItem.replace('{p0}', 'Exam') }).click();
  await page.getByRole('menuitem', { name: f.deleteFolder }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  const confirmText = await page.getByRole('dialog').innerText();
  const closing = recordDialogUntilClosed(page);
  await page.getByRole('dialog').getByRole('button', { name: all.common.cancel, exact: true }).click();
  // The shared dialog keeps its last content during the closing animation, so the message does not go blank.
  const closingTexts = await closing;
  expect(closingTexts.length).toBeGreaterThan(0);
  for (const text of closingTexts) expect(text).toBe(confirmText);
  expect(state.writes.some((w) => w.path === '/folders/exam/delete')).toBe(false);

  await page.getByRole('button', { name: f.manageFolderItem.replace('{p0}', 'Exam') }).click();
  await page.getByRole('menuitem', { name: f.deleteFolder }).click();
  await page.getByRole('dialog').getByRole('button', { name: f.deleteFolder, exact: true }).click();
  await expect.poll(() => state.writes.at(-1)).toMatchObject({ path: '/folders/exam/delete', body: { revision: 1 } });
});

test('the quick view can move a favorite and recovers the saved revision after a lost move response', async ({ page }, info) => {
  const all = catalogue(info), f = all.favorites, b = all.browse;
  await academicFixture(page);
  const state = favorites(page);
  state.items = state.items.filter(row => row.id !== 'f1');
  await page.goto(`${base}/courses?lang=${info.project.metadata.locale}`);
  await expect(page.locator('main li.line')).toHaveCount(1);
  const quick = page.getByRole('button', { name: b.quickViewItem.replace('{p0}', 'Test Course') });
  if (await quick.isVisible()) await quick.click();
  else {
    await page.getByRole('button', { name: b.moreActionsFor.replace('{p0}', 'Test Course') }).click();
    await page.getByRole('menuitem', { name: b.quickView }).click();
  }
  const drawer = page.getByRole('dialog');
  await drawer.getByRole('button', { name: f.add, exact: true }).click();
  await drawer.getByRole('button', { name: f.moveTo, exact: true }).click();
  const picker = page.getByRole('dialog', { name: f.moveTo, exact: true });
  let moves = 0;
  await page.route('**/api/v1/favorites/items/f4/move', route => {
    moves++;
    const item = state.items.find(row => row.id === 'f4');
    const body = route.request().postDataJSON();
    expect(body.revision).toBe(item.revision);
    Object.assign(item, { folder_id: body.folder_id, revision: item.revision + 1 });
    return moves === 1 ? route.abort('failed') : route.fulfill({ json: item });
  });
  await picker.getByRole('button', { name: /Exam/ }).click();
  await expect(picker.getByRole('button', { name: /Exam/ })).toHaveAttribute('aria-pressed', 'true');
  await picker.getByRole('button', { name: new RegExp(f.defaultFolder) }).click();
  await expect(picker).toHaveCount(0);
  expect(moves).toBe(2);
});

test('a rejected folder name keeps the input but lets focus move without another write', async ({ page }, info) => {
  const f = catalogue(info).favorites;
  const state = favorites(page);
  const attempts = [];
  await page.route('**/api/v1/favorites/folders', route => {
    if (route.request().method() !== 'POST') return route.fallback();
    attempts.push(route.request().postDataJSON());
    return route.fulfill({ status: 409, json: { code: 'conflict', reason: 'folder_name_conflict' } });
  });
  await page.goto(`${base}/me/favorites?lang=${info.project.metadata.locale}`);
  await page.getByRole('button', { name: f.newFolder, exact: true }).click();
  const name = page.getByRole('textbox', { name: f.newFolderName, exact: true });
  const search = page.getByRole('searchbox', { name: f.search, exact: true });
  await name.fill('Already used');
  await search.click();
  await expect(page.getByRole('alert')).toHaveText(f.folderNameTaken);
  await expect(search).toBeFocused();
  await name.focus();
  await search.focus();
  await expect(name).toHaveValue('Already used');
  expect(attempts).toEqual([{ name: 'Already used' }]);
  expect(state.folders.map(folder => folder.id)).toEqual(['default', 'exam']);
});

test('a stale folder rename reads back the current revision while preserving the name typed', async ({ page }, info) => {
  const f = catalogue(info).favorites, state = favorites(page);
  await page.goto(`${base}/me/favorites?lang=${info.project.metadata.locale}`);
  await page.getByRole('button', { name: /Exam/ }).click();
  await page.getByRole('button', { name: f.manageFolderItem.replace('{p0}', 'Exam') }).click();
  await page.getByRole('menuitem', { name: f.rename }).click();
  const field = page.locator('.folder-input');
  await field.fill('My new name');
  Object.assign(state.folders[1], { name: 'Other page name', revision: 2 });
  await field.press('Enter');

  await expect(page.getByRole('alert')).toHaveText(f.folderRevisionChanged);
  await expect(field).toHaveAccessibleName(f.renameFolder.replace('{p0}', 'Other page name'));
  await page.getByRole('button', { name: new RegExp(f.defaultFolder) }).click();
  await expect(field).toHaveAccessibleName(f.renameFolder.replace('{p0}', 'Other page name'));
  await expect(field).toHaveValue('My new name');
  await field.press('Enter');
  await expect(page.getByRole('button', { name: /My new name/ })).toBeVisible();
  await expect(page.getByRole('button', { name: f.defaultFolder, exact: true })).toHaveAttribute('aria-pressed', 'true');
  expect(state.writes.filter(write => write.path === '/folders/exam/rename').map(write => write.body)).toEqual([
    { name: 'My new name', revision: 1 },
    { name: 'My new name', revision: 2 },
  ]);
});

test('the default folder name counts normalized code points and can be cleared', async ({ page }, info) => {
  const f = catalogue(info).favorites, state = favorites(page);
  state.folders[0].name = 'Custom folder name';
  await page.goto(`${base}/me/favorites?lang=${info.project.metadata.locale}`);
  await page.getByRole('button', { name: /Custom folder name/ }).click();
  const edit = async name => {
    const menu = page.getByRole('button', { name: f.manageFolderItem.replace('{p0}', name), exact: true });
    await expect(menu).toBeVisible();
    await menu.click({ timeout: 5000 });
    const rename = page.getByRole('menuitem', { name: f.rename, exact: true });
    await expect(rename).toBeVisible();
    await rename.click({ timeout: 5000 });
    const input = page.getByRole('textbox', { name: f.renameFolder.replace('{p0}', name), exact: true });
    await expect(input).toBeFocused();
    return input;
  };
  const field = await edit('Custom folder name');
  await field.fill('🙂'.repeat(21));
  await field.press('Enter');
  await expect(page.getByRole('alert')).toHaveText(f.folderNameTooLong.replace('{max}', '20'));
  expect(state.writes).toEqual([]);

  const canonical = '🙂'.repeat(19) + 'é';
  await field.fill('🙂'.repeat(19) + 'é');
  await field.press('Enter');
  await expect(page.getByRole('heading', { name: canonical, exact: true })).toBeVisible();

  const clear = await edit(canonical);
  await clear.fill('');
  await clear.press('Enter');
  await expect(page.getByRole('heading', { name: f.defaultFolder, exact: true })).toBeVisible();
  expect(state.writes.map(write => write.body)).toEqual([{ name: canonical, revision: 1 }, { name: '', revision: 2 }]);
});

test('removing a favorite cancels an in-flight pre-delete read on All Favorites so the deleted row cannot reappear', async ({ page }, info) => {
  const f = catalogue(info).favorites;
  const state = favorites(page);
  let releaseDelete;
  let releaseStaleAll;
  let allReads = 0;
  const deleteHeld = new Promise((resolve) => { releaseDelete = resolve; });
  const staleAllHeld = new Promise((resolve) => { releaseStaleAll = resolve; });

  await page.route('**/api/v1/favorites/items**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (req.method() === 'POST' && url.pathname.endsWith('/remove')) {
      await deleteHeld;
      return route.fallback();
    }
    if (req.method() === 'GET' && !url.searchParams.get('folder_id')) {
      allReads += 1;
      if (allReads === 1) {
        // Snapshot taken BEFORE the delete completes; release only after delete settles.
        const staleSnapshot = structuredClone(state.items);
        await staleAllHeld;
        try {
          await route.fulfill({ json: { items: staleSnapshot, next: '' } });
        } catch {
          // Request was already aborted by cancelQueries.
        }
        return;
      }
    }
    return route.fallback();
  });

  // Start directly inside Exam folder so "All Favorites" is NOT cached yet.
  await page.goto(`${base}/me/favorites?folder=exam&lang=${info.project.metadata.locale}`);
  const targetTitle = state.items.find((item) => item.folder_id === 'exam').title;
  const remainingTitle = state.items.find((item) => item.folder_id === 'default').title;
  await expect(page.getByRole('link', { name: targetTitle, exact: true })).toBeVisible();

  // Trigger remove inside Exam (held in flight), then immediately switch to uncached "All Favorites" (triggers stale snapshot read #1).
  await page.getByRole('button', { name: f.manageItem.replace('{p0}', targetTitle) }).click();
  await page.getByRole('menuitem', { name: f.remove }).click();
  await page.getByRole('button', { name: new RegExp(`^${f.all}`) }).click();
  await expect.poll(() => allReads).toBe(1);

  // Finish delete first (must cancel stale All Favorites read #1 and start fresh read #2), then release stale snapshot #1.
  releaseDelete();
  await expect.poll(() => allReads).toBeGreaterThanOrEqual(2);
  releaseStaleAll();

  await expect(page.getByRole('link', { name: remainingTitle, exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: targetTitle, exact: true })).toHaveCount(0);
});

test('moving a placeholder favorite into the selected folder cancels its pre-move read and updates both folders', async ({ page }, info) => {
  const f = catalogue(info).favorites;
  const state = favorites(page);
  let releaseStaleExam;
  let examReads = 0;
  const staleExamHeld = new Promise((resolve) => { releaseStaleExam = resolve; });

  await page.route('**/api/v1/favorites/items**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (req.method() === 'GET' && url.searchParams.get('folder_id') === 'exam') {
      examReads += 1;
      if (examReads === 1) {
        // Snapshot taken BEFORE the move completes; release only after move triggers fresh read #2.
        const staleSnapshot = structuredClone(state.items.filter((item) => item.folder_id === 'exam'));
        await staleExamHeld;
        try {
          await route.fulfill({ json: { items: staleSnapshot, next: '' } });
        } catch {
          // Request was already aborted by cancelQueries.
        }
        return;
      }
    }
    return route.fallback();
  });

  // Start in Default folder so Default is cached (contains "Test Course") and Exam is uncached.
  await page.goto(`${base}/me/favorites?folder=default&lang=${info.project.metadata.locale}`);
  const movedTitle = state.items.find((item) => item.folder_id === 'default').title;
  await expect(page.getByRole('link', { name: movedTitle, exact: true })).toBeVisible();

  // Switch to Exam while Exam's initial read #1 is held in flight: Default's row remains visible as placeholder.
  await page.getByRole('button', { name: /^Exam/ }).click();
  await expect.poll(() => examReads).toBe(1);
  await expect(page.getByRole('link', { name: movedTitle, exact: true })).toBeVisible();

  // Move the placeholder row (from default) into Exam (the currently selected folder).
  await page.getByRole('button', { name: f.manageItem.replace('{p0}', movedTitle) }).click();
  await page.getByRole('menuitem', { name: 'Exam', exact: true }).click();

  // Move must cancel Exam's stale pre-move read #1 and issue fresh post-move read #2.
  await expect.poll(() => examReads).toBeGreaterThanOrEqual(2);
  releaseStaleExam();

  await expect(page.getByRole('link', { name: movedTitle, exact: true })).toBeVisible();
  // Switching back to Default must show Default no longer contains the moved row.
  await page.getByRole('button', { name: new RegExp(`^${f.defaultFolder}`) }).click();
  await expect(page.getByRole('link', { name: movedTitle, exact: true })).toHaveCount(0);
});
