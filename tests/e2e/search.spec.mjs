import fs from 'node:fs';
import { fixture as academicFixture } from './academic-fixture.mjs';
import { expect, memberTest } from '../session-fixture.mjs';

const base = 'http://127.0.0.1:18787';
const catalogue = (info) => JSON.parse(fs.readFileSync(`src/locales/${info.project.metadata.locale}.json`, 'utf8'));
const fill = (text, values) => Object.entries(values).reduce((out, [key, value]) => out.replaceAll(`{${key}}`, value), text);
const number = (info, value) => new Intl.NumberFormat(info.project.metadata.locale).format(value);
const item = (kind, id, title, source = 'catalog') => ({ target: { source, id, kind }, title, school_id: 'school' });

// Search server following the search contract; every query string is recorded.
async function searchServer(page, pages) {
  const seen = [];
  await page.route('**/api/v1/search**', (route) => {
    const url = new URL(route.request().url());
    seen.push(`${url.pathname}${url.search}`);
    const respond = pages[url.pathname] ?? (() => ({ items: [], next_cursor: '' }));
    return route.fulfill({ json: respond(url.searchParams) });
  });
  return seen;
}

memberTest('the search palette finds a course and opens it with the keyboard', async ({ page }, info) => {
  const s = catalogue(info).search;
  await academicFixture(page);
  const seen = await searchServer(page, { '/api/v1/search': (q) => ({ items: q.get('q') === 'Test' ? [item('course', 'course', 'Test Course'), item('review', 'review', 'A student review', 'reviews')] : [], next_cursor: '' }) });
  await page.goto(`${base}/campus?lang=${info.project.metadata.locale}`);
  // The shortcut is registered when the layout mounts, after the language catalog loads.
  await expect(page.getByRole('button', { name: s.open, exact: true })).toBeVisible();
  await page.keyboard.press('Control+k');
  const input = page.getByRole('combobox', { name: s.title });
  await input.fill('Test');
  await expect(page.getByRole('option', { name: /Test Course/ })).toBeVisible();
  // Typing is debounced into a single request.
  expect(seen.filter((entry) => entry.startsWith('/api/v1/search?'))).toEqual(['/api/v1/search?q=Test&limit=8']);
  await input.press('Enter');
  await expect(page).toHaveURL(/\/courses\/course(\?|$)/);
});

memberTest('the palette drops old hits while loading and links the recovered result list', async ({ page }, info) => {
  const s = catalogue(info).search;
  await academicFixture(page);
  let release;
  const paused = new Promise(resolve => { release = resolve; });
  await page.route('**/api/v1/search?**', async (route) => {
    const q = new URL(route.request().url()).searchParams.get('q');
    if (q === 'failing') {
      await paused;
      return route.fulfill({ status: 503, json: { code: 'unavailable' } });
    }
    return route.fulfill({ json: { items: [item('review', 'review', q, 'reviews')], next_cursor: '' } });
  });
  await page.goto(`${base}/campus?lang=${info.project.metadata.locale}`);
  await page.getByRole('button', { name: s.open, exact: true }).click();
  const input = page.getByRole('combobox', { name: s.title });
  await input.fill('First result');
  await expect(page.getByRole('option', { name: /First result/ })).toBeVisible();
  try {
    await input.fill('failing');
    await expect(page.getByRole('option', { name: /First result/ })).toHaveCount(0, { timeout: 1500 });
  } finally {
    release();
  }
  await expect(page.getByRole('dialog').getByRole('alert')).toBeVisible();
  await input.fill('Recovered result');
  await expect(page.getByRole('option', { name: /Recovered result/ })).toBeVisible();
  await expect(input).toHaveAttribute('aria-controls', 'palette-list');
  await expect(page.getByRole('dialog').getByRole('alert')).toHaveCount(0);
});

memberTest('the results page filters by type and syncs the filter to URL query', async ({ page }, info) => {
  const s = catalogue(info).search;
  await academicFixture(page);
  const seen = await searchServer(page, { '/api/v1/search': (q) => (q.get('cursor') ? { items: [item('teacher', 'teacher-b', 'Teacher B')], next_cursor: '' } : { items: [item('teacher', 'teacher-a', 'Teacher A')], next_cursor: 'c2' }) });
  await page.goto(`${base}/search?q=Teacher&lang=${info.project.metadata.locale}`);
  await expect(page.getByRole('link', { name: /Teacher A/ })).toBeVisible();
  await page.getByRole('button', { name: catalogue(info).common.loadMore }).click();
  await expect(page.getByRole('link', { name: /Teacher B/ })).toBeVisible();
  await page.getByRole('tab', { name: s.kinds.teacher, exact: true }).click();
  await expect.poll(() => seen.at(-1)).toBe('/api/v1/search?q=Teacher&kind=teacher&limit=20');
  expect(new URL(page.url()).searchParams.get('kind')).toBe('teacher');
});

memberTest('full search sends supplementary code points and clearing restores readable votes', async ({ page }, info) => {
  const s = catalogue(info).search;
  const keyword = '𠀀'.repeat(199) + '😃';
  await academicFixture(page);
  const seen = await searchServer(page, {
    '/api/v1/search': (query) => ({ items: query.get('q') === keyword ? [item('review', 'review', 'Matching result', 'reviews')] : [], next_cursor: '' }),
  });
  await page.goto(`${base}/search?lang=${info.project.metadata.locale}`);
  const input = page.getByRole('searchbox', { name: s.title });
  await input.fill(keyword + 'discard');
  await input.press('Enter');
  await expect(page.getByRole('link', { name: /Matching result/ })).toBeVisible({ timeout: 3000 });
  await input.clear();
  await input.press('Enter');
  await expect(page.getByRole('link', { name: /Matching result/ })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: s.votes.readable, exact: true })).toBeVisible();
  expect(seen.filter(entry => entry.startsWith('/api/v1/search?')).map(entry => new URL(entry, base).searchParams.get('q'))).toEqual([keyword]);
  await page.reload();
  await expect(input).toHaveValue('');
  await expect(page.getByRole('heading', { name: s.votes.readable, exact: true })).toBeVisible();
});

memberTest('full search combines school, course, teacher and newest filters', async ({ page }, info) => {
  const all = catalogue(info);
  await academicFixture(page);
  const seen = await searchServer(page, {});
  await page.goto(`${base}/search?lang=${info.project.metadata.locale}`);
  await page.getByText(all.common.filters, { exact: true }).click();
  const input = page.locator('input[role=combobox]');
  async function selectFilter(name, key, value, urlKey = key) {
    const result = page.waitForResponse(response => {
      const url = new URL(response.url());
      return url.pathname === '/api/v1/search' && url.searchParams.get(key) === value;
    });
    await page.getByRole('option', { name }).click();
    expect((await result).status()).toBe(200);
    await expect(page).toHaveURL(url => url.searchParams.get(urlKey) === value);
  }
  await input.and(page.getByRole('combobox', { name: all.verification.school, exact: true })).click();
  await selectFilter('Test University', 'school_id', 'school');
  await input.and(page.getByRole('combobox', { name: all.search.kinds.course, exact: true })).click();
  await selectFilter(/Test Course/, 'course_id', 'course', 'course');
  await input.and(page.getByRole('combobox', { name: all.search.kinds.teacher, exact: true })).click();
  await selectFilter('Teacher A', 'teacher_id', 'teacher-a');
  await page.getByRole('combobox', { name: all.browse.sort, exact: true }).click();
  await page.getByRole('option', { name: all.search.sort.recent, exact: true }).click();
  const expected = { school_id: 'school', course_id: 'course', teacher_id: 'teacher-a', sort: 'recent', limit: '20' };
  await expect.poll(() => Object.fromEntries(new URL(seen.at(-1), base).searchParams)).toEqual(expected);
  const beforeReload = seen.length;
  await page.reload();
  await expect.poll(() => seen.slice(beforeReload).some(entry => {
    const query = new URL(entry, base).searchParams;
    return Object.entries(expected).every(([key, value]) => query.get(key) === value);
  })).toBe(true);
  expect(Object.fromEntries(new URL(seen.at(-1), base).searchParams)).toEqual(expected);
});

memberTest('school results open distinct directories and keep server school authorization', async ({ page }, info) => {
  const all = catalogue(info);
  await academicFixture(page);
  await searchServer(page, {
    '/api/v1/search': () => ({ items: [item('school', 'school', 'Test University'), item('school', 'other', 'Another University')], next_cursor: '' }),
  });
  const schools = [];
  await page.route('**/api/v1/catalog/directory?**', route => {
    const school = new URL(route.request().url()).searchParams.get('school_id');
    schools.push(school);
    return school === 'other' ? route.fulfill({ status: 403, json: { code: 'forbidden' } }) : route.fallback();
  });
  async function openResults() {
    const [response] = await Promise.all([
      page.waitForResponse(candidate => {
        const url = new URL(candidate.url());
        return url.pathname === '/api/v1/search' && url.searchParams.get('q') === 'university';
      }),
      page.goto(`${base}/search?q=university&lang=${info.project.metadata.locale}`),
    ]);
    expect(response.status()).toBe(200);
  }
  await openResults();
  const first = page.getByRole('link', { name: /Test University/ });
  const second = page.getByRole('link', { name: /Another University/ });
  await expect(first).toHaveAttribute('href', '/schools/school/courses');
  await expect(second).toHaveAttribute('href', '/schools/other/courses');
  await first.click();
  await expect(page.locator('.page-eyebrow')).toHaveText('Test University');
  await expect(page.getByRole('link', { name: 'Test Course', exact: true }).first()).toBeVisible();
  await openResults();
  await second.click();
  await expect(page.getByRole('main').getByRole('alert')).toContainText(all.errors.forbidden);
  await expect(page.getByRole('link', { name: 'Test Course', exact: true })).toHaveCount(0);
  expect(schools).toEqual(['school', 'other']);
});

memberTest('popular lists switch between courses and teachers', async ({ page }, info) => {
  const s = catalogue(info).search;
  await academicFixture(page);
  const seen = await searchServer(page, { '/api/v1/search/popular': (q) => ({ items: q.get('kind') === 'teacher' ? [item('teacher', 'teacher-a', 'Teacher A')] : [item('course', 'course', 'Test Course')], next_cursor: '' }) });
  await page.goto(`${base}/popular?lang=${info.project.metadata.locale}`);
  await expect(page.getByRole('link', { name: /Test Course/ })).toBeVisible();
  await page.getByRole('tab', { name: s.popular.teachers, exact: true }).click();
  const teacher = page.getByRole('link', { name: /Teacher A/ });
  await expect(teacher).toHaveAttribute('href', '/teachers/id/teacher-a');
  await teacher.click();
  await expect(page).toHaveURL((url) => url.pathname === '/teachers/teacher-a');
  expect(seen).toEqual(['/api/v1/search/popular?kind=course&limit=20', '/api/v1/search/popular?kind=teacher&limit=20']);
});

memberTest('search shows readable voted content and links to each review', async ({ page }, info) => {
  await academicFixture(page);
  const s = catalogue(info).search;
  // Two public IDs that differ only in case are different reviews and keep their spelling in links.
  await searchServer(page, { '/api/v1/search/my-votes': () => ({ items: [{ target: { source: 'reviews', id: 'D6mP8Qw3Za7N', kind: 'review' }, choice: 'up', title: 'Great lab course' }, { target: { source: 'reviews', id: 'd6Mp8qW3zA7n', kind: 'review' }, choice: 'down' }], next_cursor: '' }) });
  await page.goto(`${base}/search?lang=${info.project.metadata.locale}`);
  await expect(page.getByRole('heading', { name: s.votes.readable, exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: new RegExp(`Great lab course.*${s.votes.up}`) })).toHaveAttribute('href', '/reviews/D6mP8Qw3Za7N');
  await expect(page.getByRole('link', { name: new RegExp(`${s.votes.review}.*${s.votes.down}`) })).toHaveAttribute('href', '/reviews/d6Mp8qW3zA7n');
});

memberTest('two teachers added from their pages are compared over one time range', async ({ page }, info) => {
  const all = catalogue(info); const c = all.search.compare;
  await academicFixture(page);
  const stats = [];
  page.on('request', (request) => { if (request.url().includes('/api/v1/reviews/statistics')) stats.push(new URL(request.url()).searchParams); });
  await page.goto(`${base}/teachers/teacher-a?lang=${info.project.metadata.locale}`);
  await page.getByRole('button', { name: c.add, exact: true }).click();
  await expect(page.getByRole('region', { name: c.tray })).toContainText(c.pickMore);
  await page.goto(`${base}/teachers/teacher-b?lang=${info.project.metadata.locale}`);
  await page.getByRole('button', { name: c.add, exact: true }).click();
  await expect(page.getByRole('button', { name: c.added, exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('region', { name: c.tray }).getByRole('link', { name: c.start, exact: true }).click();
  await expect(page).toHaveURL(/\/compare\?kind=teacher/);
  await expect(page.locator('nav a[href="/teachers"][aria-current="page"]:visible')).toHaveCount(1);
  await expect(page.getByRole('columnheader', { name: /Teacher A/ })).toBeVisible();
  await expect(page.getByRole('columnheader', { name: /Teacher B/ })).toBeVisible();
  const radar = page.getByRole('region', { name: c.radar });
  await expect(radar.getByRole('img')).toHaveAccessibleName(/Teacher A.*Teacher B/);
  await expect(radar.locator('figcaption')).toHaveText(/Teacher A.*Teacher B/);
  await expect.poll(() => stats.filter((query) => query.get('kind') === 'teacher').map((query) => query.get('target_id')).slice(-2).sort()).toEqual(['teacher-a', 'teacher-b']);
  await expect(page.getByRole('cell', { name: fill(all.academic.ratings.samplesOnly, { samples: number(info, 2) }) })).toHaveCount(2);

  await page.getByRole('button', { name: fill(c.remove, { name: 'Teacher A' }) }).click();
  await expect(page.getByRole('columnheader', { name: /Teacher A/ })).toHaveCount(0);
  await expect(page.getByRole('tab', { name: fill(c.teachers, { count: number(info, 1) }), exact: true })).toBeVisible();
});

memberTest('comparison page adds courses from in-page search, shows summary facts without class queries, and clears in one click', async ({ page }, info) => {
  const all = catalogue(info), c = all.search.compare, seenKinds = [];
  await academicFixture(page, { course: { credits: 3 } });
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.pathname === '/api/v1/catalog/objects') seenKinds.push(url.searchParams.get('kind'));
  });
  await page.goto(`${base}/compare?lang=${info.project.metadata.locale}`);
  await expect(page.locator('nav a[href="/courses"][aria-current="page"]:visible')).toHaveCount(1);
  const picker = page.getByRole('region', { name: c.addCourse, exact: true });
  await picker.getByRole('searchbox').fill('Test');
  await picker.getByRole('button', { name: c.add, exact: true }).click();

  await expect(page.getByRole('columnheader', { name: /Test Course/ })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'Test College', exact: true })).toBeVisible();
  await expect(page.getByRole('cell', { name: number(info, 3), exact: true })).toBeVisible();
  await expect(page.getByRole('cell', { name: /Test Seminar/ })).toBeVisible();
  await expect(page.getByRole('cell').getByRole('link', { name: 'Teacher A', exact: true })).toBeVisible();
  expect(seenKinds.filter((k) => ['term_course', 'class', 'schedule', 'assignment'].includes(k ?? ''))).toEqual([]);

  await page.getByRole('button', { name: c.clear, exact: true }).click();
  await expect(page.getByRole('heading', { name: c.emptyTitle, exact: true })).toBeVisible();
});

memberTest('a member without campus access withdraws a selected review vote on the personal votes page', async ({ page }, info) => {
  const all = catalogue(info);
  await academicFixture(page);
  await page.route('**/api/v1/verification/summary{,?*}', route => route.fulfill({ json: {
    campus_eligibility: false, teacher_verified: false, identity_verified: false,
    evaluated_at: '2026-11-01T00:00:00Z', revision: 1, next_evaluation_at: null,
  } }));
  const ids = { keep: 'Keep00000001', withdraw: 'Withdraw0001' };
  let votes = ['keep', 'withdraw'].map(name => ({ id: ids[name], root_id: ids[name], school_id: 'school', kind: 'course', target_id: name, term_id: 'term', my_vote: 1 }));
  const writes = [];
  await page.route('**/api/v1/reviews/me/votes?**', route => route.fulfill({ json: votes }));
  await page.route('**/api/v1/reviews/me/references?**', route => route.fulfill({ json: {
    items: votes.map(({ target_id }) => ({ id: target_id, kind: 'course', name: target_id })), missing_ids: [],
  } }));
  await page.route(`**/api/v1/reviews/${ids.withdraw}/actions`, route => {
    const req = route.request();
    writes.push({ key: req.headers()['idempotency-key'], body: req.postDataJSON() });
    if (writes.length === 1) {
      votes = votes.filter(vote => vote.id !== ids.withdraw);
      return route.abort();
    }
    return route.fulfill({ json: { id: ids.withdraw } });
  });
  await page.goto(`${base}/me/votes?lang=${info.project.metadata.locale}`);
  const row = page.getByRole('listitem').filter({ has: page.getByRole('link', { name: /withdraw/ }) });
  await row.getByRole('button', { name: all.search.votes.cancel }).click();
  await page.getByRole('button', { name: all.common.retryOriginal }).click();
  await expect(row).toHaveCount(0);
  await expect(page.getByRole('link', { name: /keep/ })).toHaveAttribute('href', `/reviews/${ids.keep}`);
  expect(votes.map(vote => vote.id)).toEqual([ids.keep]);
  expect(writes).toHaveLength(2);
  expect(writes[1]).toEqual(writes[0]);
  expect(writes[0]).toMatchObject({ key: expect.any(String), body: { action: 'vote', vote: 0 } });
});

memberTest('an unavailable comparison target can be removed without losing the other target', async ({ page }, info) => {
  const c = catalogue(info).search.compare;
  await academicFixture(page);
  await page.addInitScript(() => localStorage.setItem('stuhelper.compare', JSON.stringify({ course: [], teacher: ['teacher-a', 'teacher-b'] })));
  await page.route('**/api/v1/reviews/statistics?**', route => new URL(route.request().url()).searchParams.get('target_id') === 'teacher-b'
    ? route.fulfill({ status: 404, json: { code: 'not_found' } }) : route.fallback());
  await page.goto(`${base}/compare?kind=teacher&lang=${info.project.metadata.locale}`);
  await expect(page.getByRole('columnheader', { name: /Teacher A/ })).toBeVisible();
  await page.getByRole('button', { name: fill(c.remove, { name: 'Teacher B' }) }).click();
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('stuhelper.compare')).teacher)).toEqual(['teacher-a']);
});

memberTest('a course outside the visible catalog can be removed from comparison while the visible course remains', async ({ page }, info) => {
  const all = catalogue(info);
  await academicFixture(page);
  await page.addInitScript(() => localStorage.setItem('stuhelper.compare', JSON.stringify({ course: ['archived', 'course'], teacher: [] })));
  await page.route('**/api/v1/reviews/statistics?**', route => new URL(route.request().url()).searchParams.get('target_id') === 'archived'
    ? route.fulfill({ status: 404, json: { code: 'not_found' } }) : route.fallback());
  await page.goto(`${base}/compare?lang=${info.project.metadata.locale}`);
  await expect(page.getByRole('columnheader', { name: /Test Course/ })).toBeVisible();
  const hidden = page.getByRole('columnheader').filter({ hasText: all.errors.not_found });
  await hidden.getByRole('button', { name: fill(all.search.compare.remove, { name: all.common.unknown }) }).click();
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('stuhelper.compare')).course)).toEqual(['course']);
  await expect(page.getByRole('columnheader', { name: /Test Course/ })).toBeVisible();
});

memberTest('expired popular ranking stays on screen until the reader refreshes', async ({ page }, info) => {
  const messages = catalogue(info);
  await academicFixture(page);
  let starts = 0;
  await page.route('**/api/v1/search/popular**', route => {
    if (new URL(route.request().url()).searchParams.has('cursor')) {
      return route.fulfill({ status: 410, json: { code: 'snapshot_expired' } });
    }
    starts++;
    return route.fulfill({ json: { items: [item('course', 'course', starts === 1 ? 'First ranking' : 'New ranking')], next_cursor: starts === 1 ? 'old' : '', window_days: 7 } });
  });
  await page.goto(`${base}/popular?lang=${info.project.metadata.locale}`);
  // The description names the window the server actually used (Beijing dates, including today).
  await expect(page.getByText(fill(messages.search.popular.descriptionDays, { days: number(info, 7) }))).toBeVisible();
  await page.getByRole('button', { name: messages.common.loadMore }).click();
  await expect(page.getByRole('alert')).toContainText(messages.errors.snapshot_expired);
  await expect(page.getByText('First ranking')).toBeVisible();
  expect(starts).toBe(1);
  await page.getByRole('button', { name: messages.common.refresh }).click();
  await expect(page.getByText('New ranking')).toBeVisible();
});

memberTest('campus todo heading aligns with other sections and stays outside the content card', async ({ page }, info) => {
  const messages = catalogue(info);
  await academicFixture(page);
  await page.goto('/campus?lang=' + info.project.metadata.locale);
  const todo = page.getByRole('region', { name: messages.browse.todo, exact: true });
  await expect(todo.getByText(messages.browse.noTodos, { exact: true })).toBeVisible();
  const checkHeading = async () => {
    const heading = todo.getByRole('heading', { level: 2, name: messages.browse.todo, exact: true });
    await expect(heading).toBeVisible();
    const styles = await page.locator('#h-hot, #h-todo, #h-new').evaluateAll(nodes => nodes.map(node => {
      const style = getComputedStyle(node);
      const box = node.getBoundingClientRect();
      const section = node.closest('section').getBoundingClientRect();
      const inset = style.direction === 'rtl' ? section.right - box.right : box.left - section.left;
      return { font: style.fontSize, weight: style.fontWeight, inset: Math.round(inset), insideCard: !!node.closest('.card, .group') };
    }));
    expect(styles).toHaveLength(3);
    expect(styles[1]).toEqual({ ...styles[0], inset: 0, insideCard: false });
    expect(styles[1]).toEqual(styles[2]);
  };
  await checkHeading();
  await page.route('**/api/v1/reviews/me/overview', route => route.fulfill({ json: {
    review_count: 0, draft_count: 1, pending_courses: { state: 'available', count: 1, items: [] },
  } }));
  await page.reload();
  await expect(todo.getByRole('link')).toHaveCount(2);
  await expect(todo.getByRole('link').first()).toHaveAttribute('href', '/me/reviews');
  await expect(todo.getByRole('link').last()).toHaveAttribute('href', '/me/reviews?tab=drafts');
  await checkHeading();
});

memberTest('campus shortcuts complement the visible navigation and the palette is the only site search', async ({ page }, info) => {
  const messages = catalogue(info);
  await academicFixture(page);
  await page.route('**/api/v1/system/capabilities', route => route.fulfill({ json: {
    api_version: 1,
    capabilities: ['community.posts.read', 'catalog.read', 'reviews.read', 'resources.read', 'favorites.manage', 'search.query'],
  } }));
  await page.goto('/campus?lang=' + info.project.metadata.locale);
  await expect(page.getByRole('button', { name: messages.search.open, exact: true })).toBeVisible();
  const row = page.getByRole('navigation', { name: messages.browse.shortcuts });
  await expect(row).toBeVisible();
  await expect(page.getByRole('search')).toHaveCount(0);
  const nav = page.getByRole('navigation', { name: messages.nav.campusSections, exact: true });
  const paths = async region => region.locator('a:visible').evaluateAll(links => links.map(link => link.pathname));
  const main = await paths(nav);
  const extra = await paths(row);
  expect(extra.filter(href => main.includes(href))).toEqual([]);
  expect([...main, ...extra]).toEqual(expect.arrayContaining(['/community', '/courses', '/teachers', '/resources', '/popular', '/me/favorites']));
  await expect(page.locator('nav a[href="/compare"]')).toHaveCount(0);
});

memberTest('a temporary statistics failure keeps the other comparison column readable', async ({ page }, info) => {
  const all = catalogue(info);
  await academicFixture(page);
  await page.addInitScript(() => localStorage.setItem('stuhelper.compare', JSON.stringify({ course: [], teacher: ['teacher-a', 'teacher-b'] })));
  let fail = true;
  await page.route('**/api/v1/reviews/statistics?**', route => {
    if (fail && new URL(route.request().url()).searchParams.get('target_id') === 'teacher-b') {
      fail = false;
      return route.fulfill({ status: 503, json: { code: 'unavailable' } });
    }
    return route.fallback();
  });
  await page.goto('/compare?kind=teacher&lang=' + info.project.metadata.locale);
  await expect(page.getByRole('columnheader', { name: /Teacher A/ })).toBeVisible();
  const second = page.getByRole('columnheader', { name: /Teacher B/ });
  await expect(second).toContainText(all.errors.unavailable);
  await second.getByRole('button', { name: all.common.retry, exact: true }).click();
  await expect(second).toBeVisible();
  await expect(second).not.toContainText(all.errors.unavailable);
});
