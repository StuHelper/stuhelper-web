import fs from 'node:fs';
import { fixture as academicFixture } from './academic-fixture.mjs';
import { expect, memberTest as test } from '../session-fixture.mjs';

// Reviews and replies are addressed by 12-character case-sensitive Base62 public IDs. Links
// keep the exact spelling the server returns; older numeric IDs are no longer accepted.
const base = 'http://127.0.0.1:18787';
const catalogue = (info) => JSON.parse(fs.readFileSync(`src/locales/${info.project.metadata.locale}.json`, 'utf8'));
const upper = 'D6mP8Qw3Za7N', lower = 'd6Mp8qW3zA7n', reply = '3rPlyQw8Zk2M';
const legacy = '7340032001234567890';
const entry = (id, extra = {}) => ({
  id, root_id: id, kind: 'course', school_id: 'school', target_id: 'course', term_id: 'fall', title: `Review ${id}`, body: `Body of ${id}`,
  ratings: [3, 3, 3, 3, 3], author: { anonymous: true, handle: 'anonymous' }, revision: 1, published_at: '2026-11-20T00:00:00Z',
  upvotes: 0, downvotes: 0, my_vote: 0, mine: false, state: 'published', can_edit: false, ...extra,
});

/** Reviews server for one course with the short address B120013001. Records every detail read by its exact path segment. */
async function server(page) {
  const reads = [];
  const entries = {
    [upper]: entry(upper),
    [lower]: entry(lower),
    [reply]: entry(reply, { root_id: upper, parent_id: upper, kind: 'reply', title: '', body: 'Linked reply body', ratings: [0, 0, 0, 0, 0] }),
  };
  await academicFixture(page, { course: { address_id: 'B120013001' } });
  await page.route('**/api/v1/reviews?**', (route) => {
    const query = new URL(route.request().url()).searchParams;
    if (query.get('kind') === 'reply') return route.fulfill({ json: { items: query.get('root_id') === upper ? [entries[reply]] : [], next: '' } });
    return route.fulfill({ json: { items: [entries[upper], entries[lower]], next: '' } });
  });
  for (const id of [upper, lower, reply, legacy, upper.toLowerCase()]) {
    await page.route(`**/api/v1/reviews/${id}{,?*}`, (route) => {
      reads.push(new URL(route.request().url()).pathname.split('/').at(-1));
      return entries[id] ? route.fulfill({ json: entries[id] }) : route.fulfill({ status: 404, json: { code: 'not_found' } });
    });
  }
  return reads;
}

test('review links that differ only in case open different reviews on the short course address', async ({ page }, info) => {
  const locale = info.project.metadata.locale;
  const reads = await server(page);
  for (const [id, other] of [[lower, upper], [upper, lower]]) {
    reads.length = 0;
    await page.goto(`${base}/reviews/${id}?lang=${locale}`);
    await expect(page).toHaveURL((url) => url.pathname === '/courses/B120013001' && url.searchParams.get('review') === id && !url.searchParams.has('reply'));
    const pinned = page.locator(`.pinned [id="review-${id}"]`);
    await expect(pinned).toContainText(`Body of ${id}`);
    await expect(page.locator(`.pinned [id="review-${other}"]`)).toHaveCount(0);
    expect(reads).toContain(id);
    expect(reads).not.toContain(other);
  }
});

test('a reply link whose ID starts with a digit pins its root review and focuses the reply', async ({ page }, info) => {
  const locale = info.project.metadata.locale;
  await server(page);
  await page.goto(`${base}/reviews/${reply}?lang=${locale}`);
  await expect(page).toHaveURL((url) => url.pathname === '/courses/B120013001' && url.searchParams.get('review') === upper && url.searchParams.get('reply') === reply);
  const linked = page.locator(`.pinned [id="review-${upper}"] [id="review-${reply}"]`);
  await expect(linked).toContainText('Linked reply body');
  await expect(linked).toHaveClass(/focused/);
});

test('review cards link to the exact public ID, and following a copied link returns to the same review', async ({ page }, info) => {
  const locale = info.project.metadata.locale;
  await server(page);
  await page.goto(`${base}/courses/B120013001?lang=${locale}`);
  for (const id of [upper, lower]) {
    await expect(page.locator(`[id="review-${id}"]`).getByRole('link', { name: `Review ${id}`, exact: true })).toHaveAttribute('href', `/reviews/${id}`);
  }
  // A copied address is the card link opened in a new page.
  const copied = await page.locator(`[id="review-${lower}"]`).getByRole('link', { name: `Review ${lower}`, exact: true }).getAttribute('href');
  await page.goto(`${base}${copied}?lang=${locale}`);
  await expect(page).toHaveURL((url) => url.pathname === '/courses/B120013001' && url.searchParams.get('review') === lower);
});

test('old numeric and case-changed review links show the standard not-found state', async ({ page }, info) => {
  const locale = info.project.metadata.locale, all = catalogue(info);
  const reads = await server(page);
  for (const id of [legacy, upper.toLowerCase()]) {
    reads.length = 0;
    await page.goto(`${base}/reviews/${id}?lang=${locale}`);
    await expect(page.getByText(all.errors.not_found, { exact: true })).toBeVisible();
    await expect(page).toHaveURL((url) => url.pathname === `/reviews/${id}`);
    await expect(page.getByText(`Body of ${upper}`, { exact: true })).toHaveCount(0);
    expect(reads).toEqual([id]);
  }
});

test('a withdrawn draft republishes under the public ID of its review', async ({ page }, info) => {
  const locale = info.project.metadata.locale, all = catalogue(info), writes = [];
  await academicFixture(page);
  const draft = {
    id: upper, root_id: upper, revision: 2, withdrawn: true, expires_at: '2099-01-01T00:00:00Z', reference_ids: ['course'], reference_state: 'verified',
    input: { kind: 'course', target_id: 'course', term_id: 'fall', teacher_ids: ['teacher-a'], title: 'Withdrawn title', body: 'Withdrawn body', ratings: [3, 3, 3, 3, 3], signed: false },
  };
  await page.route('**/api/v1/reviews/me/drafts?**', (route) => route.fulfill({ json: writes.length ? [] : [draft] }));
  await page.route(`**/api/v1/reviews/me/drafts/${upper}`, (route) => route.fulfill({ json: draft }));
  await page.route('**/api/v1/reviews/me/references?**', (route) => route.fulfill({ json: { items: [{ id: 'course', kind: 'course', name: 'Test Course' }], missing_ids: [] } }));
  await page.route(`**/api/v1/reviews/${upper}/actions`, (route) => {
    writes.push({ path: new URL(route.request().url()).pathname, body: route.request().postDataJSON() });
    return route.fulfill({ json: { id: upper, state: 'published', revision: 3 } });
  });
  await page.goto(`${base}/me/reviews?tab=drafts&lang=${locale}`);
  await page.getByRole('button', { name: all.me.continueEditing, exact: true }).click();
  await page.getByRole('button', { name: all.academic.editor.republish, exact: true }).click();
  await expect(page.getByText(all.academic.editor.published, { exact: true })).toBeVisible();
  expect(writes).toEqual([{ path: `/api/v1/reviews/${upper}/actions`, body: expect.objectContaining({ action: 'republish', revision: 2 }) }]);
});
