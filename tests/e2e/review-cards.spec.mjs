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
    return route.fulfill({ json: { id: review.id, state: 'published', revision: review.revision } });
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
  expect(queries[2]).not.toHaveProperty('from');
});
