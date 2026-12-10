import fs from 'node:fs';
import { fixture as academicFixture, reviewId } from './academic-fixture.mjs';
import { expect, memberTest as test } from '../session-fixture.mjs';

const catalogue = (locale) => JSON.parse(fs.readFileSync(`src/locales/${locale}.json`, 'utf8'));

test('a review switches and cancels votes and dims at a net score of minus ten', async ({ page }, info) => {
  const { locale } = info.project.metadata;
  const { academic } = catalogue(locale);
  const number = new Intl.NumberFormat(locale);
  await academicFixture(page);
  const review = {
    id: reviewId, root_id: reviewId, kind: 'course', school_id: 'school', target_id: 'course', term_id: 'fall',
    title: 'Course feedback', body: 'Accessible course feedback.', ratings: [3, 3, 3, 3, 3],
    author: { anonymous: true, handle: 'reviewer' }, revision: 1, published_at: '2026-10-27T00:00:00Z',
    upvotes: 2, downvotes: 12, my_vote: 0, mine: false, state: 'published', can_edit: false,
    reply_count: 0, reply_preview: [],
  };
  const writes = [];
  await page.route('**/api/v1/reviews?**', (route) => route.fulfill({ json: { items: [review], next: '' } }));
  await page.route(`**/api/v1/reviews/${reviewId}{,?*}`, (route) => route.fulfill({ json: review }));
  await page.route(`**/api/v1/reviews/${reviewId}/actions`, (route) => {
    const action = route.request().postDataJSON();
    writes.push(action);
    review.upvotes += Number(action.vote === 1) - Number(review.my_vote === 1);
    review.downvotes += Number(action.vote === -1) - Number(review.my_vote === -1);
    review.my_vote = action.vote;
    review.revision += 1;
    return route.fulfill({ json: action.vote === 0 ? { id: review.id } : { id: review.id, state: 'published', revision: review.revision } });
  });

  await page.goto(`/courses/course?lang=${locale}`);
  const card = page.locator(`#review-${reviewId}`);
  const votes = card.getByRole('group', { name: academic.review.votes, exact: true });
  const up = votes.locator('button.up');
  const down = votes.locator('button.down');
  const score = votes.locator('.vote-score');
  const warning = card.getByRole('note').filter({ hasText: academic.review.lowScoreWarning });
  await expect(card).toHaveCSS('opacity', '0.62');
  await expect(warning).toBeVisible();
  await expect(card.getByText(review.body, { exact: true })).toBeVisible();
  await expect(score).toHaveText(number.format(-10));

  await up.click();
  await expect(up).toHaveAttribute('aria-pressed', 'true');
  await expect(up).toHaveAccessibleName(academic.review.upvote.replace('{count}', number.format(3)));
  await expect(down).toHaveAttribute('aria-pressed', 'false');
  await expect(score).toHaveText(number.format(-9));
  await expect(warning).toHaveCount(0);

  await down.click();
  await expect(up).toHaveAttribute('aria-pressed', 'false');
  await expect(down).toHaveAttribute('aria-pressed', 'true');
  await expect(score).toHaveText(number.format(-11));
  await expect(warning).toBeVisible();

  await down.click();
  await expect(down).toHaveAttribute('aria-pressed', 'false');
  await expect(score).toHaveText(number.format(-10));
  expect(writes).toEqual([1, -1, 0].map((vote, index) => ({ action: 'vote', vote, revision: index + 1 })));
});

const discussionReview = {
  id: reviewId, root_id: reviewId, kind: 'course', school_id: 'school', target_id: 'course', term_id: 'fall',
  title: 'Course discussion', body: 'An evaluation with a discussion.', ratings: [3, 3, 3, 3, 3],
  author: { anonymous: true, handle: 'reviewer' }, revision: 1, published_at: '2026-10-27T00:00:00Z',
  upvotes: 0, downvotes: 0, my_vote: 0, mine: false, state: 'published', can_edit: false,
};
function reply(id, body) {
  return { ...discussionReview, id, kind: 'reply', parent_id: reviewId, title: '', body };
}

test('a nested reply can be voted on using its own public identifier', async ({ page }, info) => {
  const { locale } = info.project.metadata;
  const { academic } = catalogue(locale);
  await academicFixture(page);
  const nested = reply('NestedReply1', 'A discussable reply.');
  const writes = [];
  await page.route('**/api/v1/reviews?*', route => route.fulfill({ json: {
    items: [{ ...discussionReview, reply_count: 1, reply_preview: [nested] }], next: '',
  } }));
  await page.route(`**/api/v1/reviews/${nested.id}{,?*}`, route => route.fulfill({ json: nested }));
  await page.route(`**/api/v1/reviews/${nested.id}/actions`, route => {
    const action = route.request().postDataJSON();
    writes.push(action);
    nested.my_vote = action.vote;
    nested.upvotes = Number(action.vote === 1);
    nested.revision++;
    return route.fulfill({ json: { id: nested.id, state: 'published', revision: nested.revision } });
  });
  await page.goto(`/courses/course?lang=${locale}`);
  const card = page.locator(`#review-${nested.id}`);
  await expect(card).toContainText(nested.body);
  const vote = card.getByRole('group', { name: academic.review.votes, exact: true }).locator('button.up');
  await vote.press('Enter');
  await expect(vote).toHaveAttribute('aria-pressed', 'true');
  expect(writes).toEqual([{ action: 'vote', revision: 1, vote: 1 }]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('publishing a reply locates it and keeps pages already open', async ({ page }, info) => {
  const { locale } = info.project.metadata;
  const { academic } = catalogue(locale);
  await academicFixture(page);
  const earlier = Array.from({ length: 21 }, (_, index) => reply('PriorReply' + String(index).padStart(2, '0'), `Reply ${index + 1} from an earlier reader.`));
  const published = reply('CurrentPost1', 'The newly published reply.');
  const received = [];
  const reads = [];
  await page.route('**/api/v1/reviews?*', route => {
    const query = new URL(route.request().url()).searchParams;
    if (query.get('kind') !== 'reply')
      return route.fulfill({ json: { items: [{ ...discussionReview, reply_count: 21, reply_preview: earlier.slice(0, 2) }], next: '' } });
    const cursor = query.get('after') ?? '';
    reads.push(cursor);
    return route.fulfill({ json: { items: cursor ? earlier.slice(20) : earlier.slice(0, 20), next: cursor ? '' : 'page-two' } });
  });
  await page.route(`**/api/v1/reviews/${reviewId}/replies`, route => {
    received.push(route.request().postDataJSON().body);
    return route.fulfill({ json: { id: published.id, state: 'published', revision: 1 } });
  });
  await page.route(`**/api/v1/reviews/${published.id}{,?*}`, route => route.fulfill({ json: published }));
  await page.goto(`/courses/course?lang=${locale}`);
  const card = page.locator(`#review-${reviewId}`);
  await card.locator('.thread-more button').click();
  await card.getByRole('button', { name: academic.replies.loadMore }).click();
  await expect(card.locator(`#review-${earlier[20].id}`)).toBeVisible();
  await card.locator(':scope > .review-foot .reply-action').click();
  const editor = card.locator('form.editor');
  await editor.getByLabel(academic.editor.body, { exact: true }).fill(published.body);
  await editor.getByRole('button', { name: academic.editor.publish, exact: true }).click();
  await expect(card.locator(`#review-${published.id}`)).toContainText(published.body);
  await expect(card.locator(`#review-${earlier[20].id}`)).toBeVisible();
  expect(received).toEqual([published.body]);
  expect(reads).toEqual(['', 'page-two']);
});

test('rating range switches keep the current bars in place and use the server ratio', async ({ page }, info) => {
  const { locale } = info.project.metadata;
  const { academic } = catalogue(locale);
  await page.clock.setFixedTime(new Date('2026-11-30T12:00:00Z'));
  await academicFixture(page);
  const band = (level, ratio) => ({ level, ratio, samples: level ? 3 : 0, courses: level ? 1 : 0 });
  const all = [band(1, 0), band(3, 0.42), band(5, 1), band(0), band(3, 0.5)];
  const recent = [band(4, 0.75), ...all.slice(1)];
  let finishRequest;
  const delayed = new Promise((resolve) => { finishRequest = resolve; });
  const queries = [];
  await page.route('**/api/v1/reviews/statistics?**', async (route) => {
    const query = Object.fromEntries(new URL(route.request().url()).searchParams);
    queries.push(query);
    if (query.from) await delayed;
    return route.fulfill({ json: { dimensions: query.from ? recent : all, courses: [], next: '', from: query.from ?? null, until: query.until ?? null } });
  });
  await page.route('**/api/v1/reviews/summaries?**', (route) => route.fulfill({ json: {
    items: [{ target_id: 'course', kind: 'course', review_count: 6, dimensions: all, recommendation: 'average', terms: [
      { term_id: 'fall', term_name: 'Current semester', term_order_key: 20263, review_count: 3, dimensions: recent, recommendation: 'recommended' },
      { term_id: 'past', term_name: 'Older semester', term_order_key: 20233, review_count: 3, dimensions: all, recommendation: 'average' },
    ] }],
    policy: { status: 'Accepted', minimum_samples: 3, strongly_recommended_at: 4.5, recommended_at: 3.5, average_at: 2.5 },
    generated_at: '2026-11-30T12:00:00Z',
  } }));

  await page.goto(`/courses/course?lang=${locale}`);
  const stats = page.locator('.stats');
  const bars = stats.locator('.bands.bars .band');
  const fill = (index) => bars.nth(index).locator('.band-bar i');
  await expect(fill(0)).toHaveAttribute('style', /inline-size: 6%/);
  await expect(fill(1)).toHaveAttribute('style', /inline-size: 45\.48%/);
  await expect(fill(2)).toHaveAttribute('style', /inline-size: 100%/);
  await expect(fill(3)).toHaveAttribute('style', /inline-size: 6%/);
  await expect(bars.nth(3)).toContainText(academic.ratings.insufficient);
  await expect(bars.first()).toHaveAttribute('title', academic.ratings.recommendation.level1);
  await expect(stats.getByText('Older semester', { exact: true })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('dir', locale === 'ar-EG' ? 'rtl' : 'ltr');

  const lastTwoYears = stats.getByRole('radio', { name: academic.stats.rangeTwoYears, exact: true });
  await lastTwoYears.click();
  await expect(lastTwoYears).toHaveAttribute('aria-checked', 'true');
  await expect.poll(() => queries.length).toBe(2);
  expect(queries[1]).toMatchObject({ target_id: 'course', from: '2024-11-30T12:00:00.000Z', until: '2026-11-30T12:00:00.000Z' });
  await expect(fill(0)).toHaveAttribute('style', /inline-size: 6%/);
  finishRequest();
  await expect(fill(0)).toHaveAttribute('style', /inline-size: 76\.5%/);
  await expect(stats.getByText('Current semester', { exact: true })).toBeVisible();
  await expect(stats.getByText('Older semester', { exact: true })).toHaveCount(0);

  await stats.getByRole('radio', { name: academic.stats.rangeAll, exact: true }).click();
  await expect(fill(0)).toHaveAttribute('style', /inline-size: 6%/);
  await expect(stats.getByText('Older semester', { exact: true })).toBeVisible();
  // Returning to the all-time range within staleTime serves the cached all-time statistics without a redundant read.
  expect(queries).toHaveLength(2);
  expect(queries[0]).not.toHaveProperty('from');
});

test('teacher statistics range switches restore cached per-course rows and pagination cursor', async ({ page }, info) => {
  const { locale } = info.project.metadata;
  const { academic, common } = catalogue(locale);
  await page.clock.setFixedTime(new Date('2026-11-30T12:00:00Z'));
  await academicFixture(page);
  const band = (level, ratio) => ({ level, ratio, samples: 4, courses: 2 });
  const allBands = [band(5, 0.9), band(4, 0.8), band(3, 0.5), band(3, 0.5), band(4, 0.8)];
  const recentBands = [band(2, 0.3), band(3, 0.5), band(4, 0.7), band(4, 0.7), band(3, 0.5)];
  const queries = [];
  await page.route('**/api/v1/catalog/objects/lookup**', (route) => route.fulfill({
    json: {
      items: [
        { id: 'c-all-1', kind: 'course', school_id: 'school', name: 'All-Time Course 1', address_id: 'c-all-1' },
        { id: 'c-all-2', kind: 'course', school_id: 'school', name: 'All-Time Course 2', address_id: 'c-all-2' },
        { id: 'c-recent-1', kind: 'course', school_id: 'school', name: 'Recent Course 1', address_id: 'c-recent-1' },
      ],
      missing_ids: [],
    },
  }));
  await page.route('**/api/v1/reviews/statistics?**', (route) => {
    const query = Object.fromEntries(new URL(route.request().url()).searchParams);
    queries.push(query);
    if (query.from) {
      return route.fulfill({
        json: {
          dimensions: recentBands,
          courses: [{ course_id: 'c-recent-1', dimensions: recentBands }],
          next: '',
          from: query.from,
          until: query.until,
        },
      });
    }
    if (query.after === 'all-cursor-2') {
      return route.fulfill({
        json: {
          dimensions: allBands,
          courses: [{ course_id: 'c-all-2', dimensions: allBands }],
          next: '',
          from: null,
          until: null,
        },
      });
    }
    return route.fulfill({
      json: {
        dimensions: allBands,
        courses: [{ course_id: 'c-all-1', dimensions: allBands }],
        next: 'all-cursor-2',
        from: null,
        until: null,
      },
    });
  });

  await page.goto(`/teachers/teacher-a?lang=${locale}`);
  const stats = page.locator('.stats');
  await stats.getByRole('button', { name: academic.stats.byCourse, exact: true }).click();
  await expect(stats.getByRole('link', { name: 'All-Time Course 1', exact: true })).toBeVisible();
  const moreBtn = stats.getByRole('button', { name: common.loadMore, exact: true });
  await expect(moreBtn).toBeVisible();

  // Switch to last 2 years: shows only recent course and hides pagination button.
  await stats.getByRole('radio', { name: academic.stats.rangeTwoYears, exact: true }).click();
  await expect(stats.getByRole('link', { name: 'Recent Course 1', exact: true })).toBeVisible();
  await expect(stats.getByRole('link', { name: 'All-Time Course 1', exact: true })).toHaveCount(0);
  await expect(moreBtn).toHaveCount(0);

  // Switch back to all time: restores cached All-Time Course 1 AND its `all-cursor-2` Load More button without refetching page 1.
  await stats.getByRole('radio', { name: academic.stats.rangeAll, exact: true }).click();
  await expect(stats.getByRole('link', { name: 'All-Time Course 1', exact: true })).toBeVisible();
  await expect(stats.getByRole('link', { name: 'Recent Course 1', exact: true })).toHaveCount(0);
  await expect(moreBtn).toBeVisible();
  expect(queries).toHaveLength(2);

  // Clicking Load More uses the restored `all-cursor-2` cursor cleanly.
  await moreBtn.click();
  await expect(stats.getByRole('link', { name: 'All-Time Course 2', exact: true })).toBeVisible();
  expect(queries[2]).toMatchObject({ after: 'all-cursor-2' });
});
