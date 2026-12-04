import fs from 'node:fs';
import { expect, memberTest as test } from '../session-fixture.mjs';
import { fixture as academicFixture } from './academic-fixture.mjs';
import { member } from './demo-fixture.mjs';

const base = 'http://127.0.0.1:18787';
const catalogue = (info) => JSON.parse(fs.readFileSync(`src/locales/${info.project.metadata.locale}.json`, 'utf8'));
const fill = (text, values) => Object.entries(values).reduce((out, [key, value]) => out.replaceAll(`{${key}}`, value), text);

test('my-reviews covers own entries, withdrawn countdown, uncertain draft delete retry and moderation appeals', async ({ page }, info) => {
  const all = catalogue(info);
  const locale = info.project.metadata.locale;
  await page.clock.setFixedTime(new Date('2026-11-18T12:00:00Z'));
  await academicFixture(page);

  const pendingEntry = {
    id: 'OwnPending01',
    root_id: 'OwnPending01',
    kind: 'course',
    school_id: 'school',
    target_id: 'course',
    term_id: 'fall',
    title: 'Pending own review',
    body: 'Waiting for moderation.',
    ratings: [4, 4, 3, 3, 4],
    author: { anonymous: true, handle: 'author' },
    revision: 1,
    published_at: '2026-11-18T11:00:00Z',
    upvotes: 0,
    downvotes: 0,
    my_vote: 0,
    mine: true,
    state: 'pending',
    can_edit: false,
  };
  let drafts = [
    {
      // A withdrawn draft keeps the public ID of the review it came from.
      id: 'Withdrawn001',
      root_id: 'Withdrawn001',
      revision: 2,
      input: { kind: 'course', target_id: 'course', term_id: 'fall', teacher_ids: ['teacher-a'], title: 'Withdrawn draft', body: 'Rewriting within 24h', ratings: [4, 4, 3, 3, 4], signed: false },
      expires_at: '2026-11-18T14:30:00Z',
      withdrawn: true,
      reference_ids: ['course'],
      reference_state: 'verified',
    },
    {
      id: 'draft-normal',
      revision: 1,
      input: { kind: 'course', target_id: 'course', term_id: 'fall', teacher_ids: ['teacher-a'], title: 'Normal draft', body: 'Scratch notes', ratings: [3, 3, 3, 3, 3], signed: false },
      withdrawn: false,
      reference_ids: ['course'],
      reference_state: 'verified',
    },
  ];
  const task = {
    id: 'task-1',
    school_id: 'school',
    content_kind: 'review',
    submission: { object_id: 'OwnPending01', kind: 'edit_request', reason: 'Fix typo', evidence: [] },
    object_revision: 1,
    revision: 2,
    state: 'rejected',
    can_appeal: true,
    decision: { id: 'dec-1', object_id: 'OwnPending01', revision: 1, action: 'dismiss', reason: 'Need clearer reason' },
    created_at: '2026-11-18T09:00:00Z',
    updated_at: '2026-11-18T10:00:00Z',
  };
  const writes = [];
  let dropDeleteOnce = true;

  await page.route('**/api/v1/reviews/me/references**', (route) => route.fulfill({ json: { items: [{ id: 'course', kind: 'course', name: 'Test Course' }, { id: 'fall', kind: 'term', name: 'Fall semester' }], missing_ids: [] } }));
  await page.route('**/api/v1/reviews/me/entries**', (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/OwnPending01')) return route.fulfill({ json: pendingEntry });
    return route.fulfill({ json: { items: [pendingEntry], next: '' } });
  });
  await page.route('**/api/v1/reviews/me/drafts**', (route) => {
    if (route.request().method() === 'DELETE') {
      writes.push({ method: 'DELETE', key: route.request().headers()['idempotency-key'], body: route.request().postDataJSON() });
      if (dropDeleteOnce) {
        dropDeleteOnce = false;
        return route.abort('failed');
      }
      drafts = drafts.filter((d) => d.id !== 'draft-normal');
      return route.fulfill({ json: { id: 'draft-normal', state: 'deleted', revision: 2 } });
    }
    return route.fulfill({ json: drafts });
  });
  await page.route('**/api/v1/moderation/tasks**', (route) => {
    if (route.request().method() === 'POST') {
      writes.push({ method: 'POST', key: route.request().headers()['idempotency-key'], body: route.request().postDataJSON() });
      return route.fulfill({ json: { ...task, id: 'task-appeal', state: 'waiting', can_appeal: false } });
    }
    return route.fulfill({ json: { items: [task], next_cursor: '' } });
  });

  await page.goto(`${base}/me/reviews?lang=${locale}`);
  await expect(page.getByText('Pending own review', { exact: true })).toBeVisible();
  // The list row carries the title and facts only; the review text stays on the protected entry page.
  await expect(page.getByText('Waiting for moderation.')).toHaveCount(0);
  await page.getByRole('link', { name: 'Pending own review', exact: true }).click();
  await expect(page).toHaveURL(/\/me\/reviews\/entries\/OwnPending01/);
  await expect(page.getByRole('heading', { name: all.me.ownEntry, exact: true })).toBeVisible();
  await page.getByRole('link', { name: all.me.backToReviews, exact: true }).click();

  await page.getByRole('tab', { name: all.me.reviewTabs.drafts, exact: true }).click();
  const fmt = new Intl.NumberFormat(locale);
  await expect(page.getByText(fill(all.academic.editor.remaining, { hours: fmt.format(2), minutes: fmt.format(30) }), { exact: true })).toBeVisible();
  // Deleting a draft sits in the draft row's menu at every width; it still asks for confirmation.
  await page.getByRole('button', { name: fill(all.browse.moreActionsFor, { p0: 'Normal draft' }), exact: true }).click();
  await page.getByRole('menuitem', { name: all.me.deleteDraft, exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: all.common.confirm, exact: true }).click();
  const confirmation = page.getByRole('dialog');
  await expect(confirmation.getByRole('alert')).toContainText(all.common.uncertain);
  await expect(confirmation.getByRole('button', { name: all.common.cancel, exact: true })).toBeDisabled();
  await confirmation.getByRole('button', { name: all.common.retryOriginal, exact: true }).click();
  await expect(confirmation).toHaveCount(0);
  await expect(page.getByText('Normal draft', { exact: true })).toHaveCount(0);
  const deletes = writes.filter((w) => w.method === 'DELETE');
  expect(deletes).toHaveLength(2);
  expect(deletes[0].key).toBe(deletes[1].key);

  await page.getByRole('tab', { name: all.me.reviewTabs.requests, exact: true }).click();
  await expect(page.getByText(fill(all.me.decisionReason, { reason: 'Need clearer reason' }), { exact: true })).toBeVisible();
  await page.getByRole('button', { name: all.me.appeal, exact: true }).click();
  await page.getByRole('dialog').getByLabel(all.academic.review.reason, { exact: true }).fill('Clarified semester details');
  await page.getByRole('dialog').getByRole('button', { name: all.common.submit, exact: true }).click();
  await expect(page.getByText(all.academic.review.requestSent, { exact: true })).toBeVisible();
  expect(writes.find((w) => w.method === 'POST')?.body).toEqual({
    object_id: 'OwnPending01',
    previous_task_id: 'task-1',
    kind: 'appeal',
    reason: 'Clarified semester details',
    evidence: [],
  });
});

test('a reply link pins the review and opens the linked reply inside its card', async ({ page }, info) => {
  const all = catalogue(info);
  const locale = info.project.metadata.locale;
  await academicFixture(page);

  await page.route('**/api/v1/catalog/objects/merged-course/resolution', (route) => route.fulfill({ json: {
    object: { id: 'course', kind: 'course', school_id: 'school', name: 'Test Course', credits: null, aliases: [], revision: 1, updated_at: '2026-11-10T00:00:00Z', address_id: 'course' },
    ids: ['merged-course', 'course'],
  } }));
  const rootId = 'R00tReview01', replyId = '1rPlyAb2Cd3E', newReplyId = 'zY9xW8vU7tS6';
  const rootReview = {
    id: rootId,
    root_id: rootId,
    kind: 'course',
    school_id: 'school',
    target_id: 'merged-course',
    term_id: 'fall',
    title: 'Root discussion review',
    body: 'Detailed course walkthrough.',
    ratings: [5, 4, 3, 3, 4],
    author: { anonymous: true, handle: 'author' },
    revision: 1,
    published_at: '2026-11-10T00:00:00Z',
    upvotes: 2,
    downvotes: 0,
    my_vote: 0,
    mine: false,
    state: 'published',
    can_edit: false,
  };
  const replies = [
    {
      id: replyId,
      root_id: rootId,
      parent_id: rootId,
      kind: 'reply',
      school_id: 'school',
      target_id: 'merged-course',
      title: '',
      body: 'First student reply.',
      ratings: [0, 0, 0, 0, 0],
      author: { anonymous: true, handle: 'peer123456' },
      revision: 1,
      published_at: '2026-11-11T00:00:00Z',
      upvotes: 0,
      downvotes: 0,
      my_vote: 0,
      mine: false,
      state: 'published',
      can_edit: false,
    },
  ];
  const posted = [];
  let publishedReply;

  await page.route(`**/api/v1/reviews/${replyId}{,?*}`, (route) => route.fulfill({ json: replies[0] }));
  await page.route(`**/api/v1/reviews/${rootId}{,?*}`, (route) => route.fulfill({ json: rootReview }));
  await page.route('**/api/v1/reviews/compose?**', (route) => route.fulfill({ json: {
    allowed: true, state: 'ready', requirements: [], terms: [], teachers: [], identity: 'anonymous', rule_version: 'fixture',
  } }));
  await page.route('**/api/v1/reviews?**', (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get('kind') === 'reply') return route.fulfill({ json: { items: publishedReply ? [publishedReply] : [], next: 'later-page' } });
    return route.fulfill({ json: { items: [], next: '' } });
  });
  await page.route(`**/api/v1/reviews/${newReplyId}{,?*}`, (route) => route.fulfill({ json: publishedReply }));
  await page.route('**/api/v1/reviews/*/replies', (route) => {
    const parentId = new URL(route.request().url()).pathname.split('/').at(-2);
    const body = route.request().postDataJSON();
    posted.push({ parentId, body, key: route.request().headers()['idempotency-key'] });
    publishedReply = { ...replies[0], id: newReplyId, parent_id: parentId, body: body.body };
    return route.fulfill({ json: { id: newReplyId, state: 'published', revision: 1 } });
  });

  await page.goto(`${base}/reviews/${replyId}?lang=${locale}`);
  await expect(page).toHaveURL(url => url.pathname === '/courses/course' && url.searchParams.get('review') === rootId && url.searchParams.get('reply') === replyId);
  const card = page.locator(`.pinned #review-${rootId}`);
  // The reply's ID starts with a digit, which a CSS ID selector cannot take unescaped.
  const linked = card.locator(`[id="review-${replyId}"]`);
  await expect(linked).toContainText('First student reply.');
  await expect(linked).toHaveClass(/focused/);
  await expect(page.locator('.pinned-label')).toHaveText(all.academic.replies.pinned);

  await card.locator(':scope > .review-foot .reply-action').click();
  const editor = card.locator('form.editor');
  await expect(editor.getByText(all.academic.editor.identityAnonymous, { exact: true })).toBeVisible();
  await expect(editor.getByRole('checkbox')).toHaveCount(0);
  await editor.getByLabel(all.academic.editor.body, { exact: true }).fill('Follow-up to first reply.');
  await linked.getByRole('button', { name: all.academic.review.reply, exact: true }).click();
  await expect(editor.getByRole('textbox')).toHaveValue('Follow-up to first reply.');
  await expect(card.getByRole('button', { name: all.academic.replies.cancelTarget, exact: true })).toBeVisible();
  await editor.getByRole('button', { name: all.academic.editor.publish, exact: true }).click();
  await expect(card.locator(`#review-${newReplyId}`)).toContainText('Follow-up to first reply.');
  expect(posted[0]).toMatchObject({ parentId: replyId, body: { kind: 'reply', target_id: 'merged-course', body: 'Follow-up to first reply.' } });
});

test('lapsed campus eligibility keeps personal center pages accessible while gating public content', async ({ page }, info) => {
  const all = catalogue(info);
  const locale = info.project.metadata.locale;

  await page.route('**/api/v1/verification/summary{,?*}', (route) => route.fulfill({ json: { campus_eligibility: false, teacher_verified: false, identity_verified: true, evaluated_at: '2026-11-18T00:00:00Z', revision: 1, next_evaluation_at: null } }));
  await page.route('**/api/v1/verification/applications*', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/v1/verification/credentials*', (route) => route.fulfill({ json: [{ id: 'c1', school_id: 'school', method: 'manual_material_review', stage: 'bachelor', kind: 'student', state: 'expired', student_display: '2022****01', revision: 1, verified_at: '2025-09-01T00:00:00Z', expires_at: '2026-09-01T00:00:00Z' }] }));
  await page.route('**/api/v1/reviews/me/overview', (route) => route.fulfill({ json: { review_count: 1, draft_count: 0, pending_courses: { state: 'unavailable', count: 0, items: [] } } }));
  await page.route('**/api/v1/resources/me/summary', (route) => route.fulfill({ json: { resource_count: 1 } }));
  await page.route('**/api/v1/resources/me**', (route) => {
    if (new URL(route.request().url()).pathname.endsWith('/summary')) return route.fallback();
    return route.fulfill({ json: { items: [], next_cursor: '' } });
  });
  await page.route('**/api/v1/favorites/folders**', (route) => route.fulfill({ json: { items: [{ id: 'default', name: '', is_default: true, item_count: 0, kind_counts: { course: 0, teacher: 0, resource: 0 }, revision: 1 }], next: '' } }));
  await page.route('**/api/v1/favorites/items**', (route) => route.fulfill({ json: { items: [], next: '' } }));
  await page.route('**/api/v1/search/my-votes**', (route) => route.fulfill({ json: { items: [], next_cursor: '' } }));
  await page.route('**/api/v1/billing/wallet', (route) => route.fulfill({ json: { points: 0, permanent_points: 0, expiring_points: 0, expiring_soon_points: 0, ivory_minor: 0, frozen_ivory_minor: 0, debt_points: 0, frozen: false } }));
  await page.route('**/api/v1/notifications**', (route) => route.fulfill({ json: { items: [], next_cursor: '', unread_count: 0 } }));
  await page.route('**/api/v1/auth/sessions', (route) => route.fulfill({ json: { items: [] } }));

  await page.goto(`${base}/courses?lang=${locale}`);
  await expect(page.getByRole('heading', { level: 1, name: all.gate.expired.title })).toBeVisible();

  for (const [path, heading] of [
    ['/me/resources', all.me.resources],
    ['/me/favorites', all.favorites.title],
    ['/me/votes', all.search.votes.title],
  ]) {
    await page.goto(`${base}${path}?lang=${locale}`);
    await expect(page.getByRole('heading', { level: 1, name: heading, exact: true })).toBeVisible();
  }
});

test('compare view handles missing catalog names and wallet orders render non-succeeded states', async ({ page }, info) => {
  const all = catalogue(info);
  const locale = info.project.metadata.locale;
  await academicFixture(page);

  await page.addInitScript(() => {
    localStorage.setItem('stuhelper.compare', JSON.stringify({ course: ['course', 'removed-course'], teacher: [] }));
  });
  await page.goto(`${base}/compare?lang=${locale}`);
  await expect(page.getByRole('link', { name: 'Test Course', exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: all.common.unknown, exact: true })).toBeVisible();

  await page.route('**/api/v1/billing/**', (route) => {
    const path = new URL(route.request().url()).pathname.replace('/api/v1/billing', '');
    if (path === '/wallet') return route.fulfill({ json: { points: 50, permanent_points: 50, expiring_points: 0, expiring_soon_points: 0, ivory_minor: 0, frozen_ivory_minor: 0, debt_points: 0, frozen: false } });
    if (path === '/lots' || path === '/ledger') return route.fulfill({ json: { items: [], next: '' } });
    if (path === '/channels' || path === '/offers') return route.fulfill({ json: { items: [] } });
    if (path === '/orders') {
      return route.fulfill({
        json: {
          items: [
            { id: 'ord-fail', kind: 'membership', state: 'failed', amount_minor: 0, points: 300, reference: '', channel: '', reason: '', created_at: '2026-11-10T00:00:00Z', allocations: [], original_points: 300, original_amount_minor: 0, receipt_reference: '', failure_code: 'expired', account: 'points', plan_id: 'semester' },
            { id: 'ord-ref', kind: 'resource_unlock', state: 'refunded', amount_minor: 0, points: 80, reference: '', channel: '', reason: '', created_at: '2026-11-09T00:00:00Z', allocations: [], original_points: 80, original_amount_minor: 0, receipt_reference: '', failure_code: '', account: 'points', resource_id: 'res-1' },
          ],
          next: '',
        },
      });
    }
    return route.fallback();
  });
  await page.goto(`${base}/me/wallet?lang=${locale}`);
  await page.getByRole('tab', { name: all.wallet.tabs.orders, exact: true }).click();
  await expect(page.getByText(all.wallet.state.failed, { exact: true })).toBeVisible();
  await expect(page.getByText(all.wallet.state.refunded, { exact: true })).toBeVisible();
});

test('a pending appeal receipt appends evidence to its original request after a lost response', async ({page}, info)=>{
  const all=catalogue(info);
  const task={
    id:'pending-appeal',school_id:'school',content_kind:'course',can_appeal:false,
    submission:{object_id:'Rv7k2Q9mXa3B',kind:'appeal',previous_task_id:'original-decision',reason:'Original grounds',evidence:['First submission']},
    previous_task_id:'original-decision', object_revision:1,revision:1,state:'waiting',
    created_at:'2026-11-19T01:00:00Z',updated_at:'2026-11-19T01:00:00Z',
  };
  const writes=[];
  await page.route('**/api/v1/moderation/tasks**',route=>{
    if (route.request().method()==='GET') return route.fulfill({json:{items:[task],next_cursor:''}});
    const request=route.request(),body=request.postDataJSON();
    writes.push({body,key:request.headers()['idempotency-key']});
    if(writes.length===1){
      task.submission.evidence.push(...body.evidence);
      task.revision++;
      return route.abort();
    }
    return route.fulfill({json:task});
  });
  await page.goto(`${base}/me/reviews?tab=requests&lang=${info.project.metadata.locale}`);
  await page.getByRole('button',{name:all.me.addEvidence,exact:true}).click();
  const dialog=page.getByRole('dialog');
  await dialog.getByLabel(all.me.evidenceText,{exact:true}).fill('New witness statement');
  await dialog.getByRole('button',{name:all.common.submit,exact:true}).click();
  await expect(dialog.getByLabel(all.me.evidenceText,{exact:true})).toHaveValue('New witness statement');
  await dialog.getByRole('button',{name:all.common.retryOriginal,exact:true}).click();
  await expect(page.getByText(all.me.evidenceAdded,{exact:true})).toBeVisible();
  await expect(page.getByRole('list',{name:all.me.evidenceText})).toContainText('New witness statement');
  expect(writes).toHaveLength(2);
  expect(writes[1]).toEqual(writes[0]);
  expect(writes[0].body).toEqual({kind:'appeal',object_id:'Rv7k2Q9mXa3B',previous_task_id:'original-decision',reason:'Original grounds',evidence:['New witness statement']});
  expect(task.submission.evidence).toEqual(['First submission','New witness statement']);
});

test('a request whose entry is past retention keeps its record and state without a content link or appeal', async ({ page }, info) => {
  const all = catalogue(info), locale = info.project.metadata.locale;
  await academicFixture(page);
  const task = (id, object_id, extra) => ({
    id, school_id: 'school', content_kind: 'review', object_revision: 1, revision: 2, created_at: '2026-11-18T09:00:00Z', updated_at: '2026-11-18T10:00:00Z', ...extra,
    submission: { object_id, kind: 'edit_request', reason: `Reason ${id}`, evidence: [], ...extra.submission },
  });
  const tasks = [
    task('expired-decided', '', { state: 'rejected', can_appeal: true, decision: { id: 'dec-1', object_id: '', revision: 1, action: 'dismiss', reason: 'Expired decision' } }),
    task('expired-appeal', '', { state: 'waiting', can_appeal: false, previous_task_id: 'expired-decided', submission: { kind: 'appeal', previous_task_id: 'expired-decided', evidence: ['Earlier evidence'] } }),
    task('current', 'Rv7k2Q9mXa3B', { state: 'rejected', can_appeal: true, decision: { id: 'dec-2', object_id: 'Rv7k2Q9mXa3B', revision: 1, action: 'dismiss', reason: 'Current decision' } }),
  ];
  const cursors = [];
  const nextCursor = 't1.updated-receipts';
  await page.route('**/api/v1/moderation/tasks**', (route) => {
    const url = new URL(route.request().url());
    expect(url.pathname).toBe('/api/v1/moderation/tasks/page');
    const after = url.searchParams.get('after') ?? '';
    cursors.push(after);
    if (!after) return route.fulfill({ json: { items: tasks.slice(0, 2), next_cursor: nextCursor } });
    return route.fulfill({ json: { items: tasks.slice(2), next_cursor: '' } });
  });
  await page.goto(`${base}/me/reviews?tab=requests&lang=${locale}`);
  // Evidence entries are list items too, so rows are found by their task row container.
  const row = (text) => page.locator('.task-row').filter({ hasText: text });
  const expired = row(fill(all.me.decisionReason, { reason: 'Expired decision' }));
  const waiting = row('Earlier evidence');
  const current = row(fill(all.me.decisionReason, { reason: 'Current decision' }));
  await expect(expired).toContainText(all.academic.taskKind.edit_request);
  await expect(waiting).toContainText(all.academic.taskState.waiting);
  for (const item of [expired, waiting]) {
    await expect(item.getByRole('link', { name: all.me.viewContent, exact: true })).toHaveCount(0);
    await expect(item.getByRole('button')).toHaveCount(0);
  }
  await expect(current).toHaveCount(0);
  await page.getByRole('button', { name: all.common.loadMore, exact: true }).click();
  expect(cursors).toEqual(['', nextCursor]);
  await expect(current.getByRole('link', { name: all.me.viewContent, exact: true })).toHaveAttribute('href', '/me/reviews/entries/Rv7k2Q9mXa3B');
  await expect(current.getByRole('button', { name: all.me.appeal, exact: true })).toBeVisible();
});

test('going back from an own entry restores the second page of my reviews, and a fresh visit starts over', async ({ page }, info) => {
  const all = catalogue(info), locale = info.project.metadata.locale;
  await academicFixture(page);
  const entry = (n) => ({ id: `OwnReview00${n}`, root_id: `OwnReview00${n}`, kind: 'course', school_id: 'school', target_id: 'course', term_id: 'fall', title: `Own review ${n}`, body: `Body ${n}`, ratings: [4, 4, 3, 3, 4], author: { anonymous: true, handle: 'author' }, revision: 1, published_at: '2026-11-18T11:00:00Z', upvotes: 0, downvotes: 0, my_vote: 0, mine: true, state: 'published', can_edit: false });
  const pages = [];
  await page.route('**/api/v1/reviews/me/references**', (route) => route.fulfill({ json: { items: [{ id: 'course', kind: 'course', name: 'Test Course' }, { id: 'fall', kind: 'term', name: 'Fall semester' }], missing_ids: [] } }));
  await page.route('**/api/v1/reviews/me/entries**', (route) => {
    const url = new URL(route.request().url());
    const id = url.pathname.split('/').at(-1);
    if (id?.startsWith('OwnReview')) return route.fulfill({ json: entry(Number(id.slice(9))) });
    const after = url.searchParams.get('after') ?? '';
    pages.push(after);
    return route.fulfill({ json: after ? { items: [entry(3)], next: '' } : { items: [entry(1), entry(2)], next: 'page-2' } });
  });
  await page.goto(`${base}/me/reviews?lang=${locale}`);
  await page.getByRole('button', { name: all.common.loadMore, exact: true }).click();
  await page.getByRole('link', { name: 'Own review 3', exact: true }).click();
  await expect(page).toHaveURL(/\/me\/reviews\/entries\/OwnReview003/);
  await page.goBack();
  // Both pages come back without another click.
  await expect(page.getByRole('link', { name: 'Own review 3', exact: true })).toBeVisible();
  await expect.poll(() => pages).toEqual(['', 'page-2', '', 'page-2']);
  // A new visit (a new history entry, not a return or a reload) shows the first page only.
  await page.goto(`${base}/me?lang=${locale}`);
  await page.goto(`${base}/me/reviews?lang=${locale}`);
  await expect(page.getByRole('link', { name: 'Own review 1', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: all.common.loadMore, exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Own review 3', exact: true })).toHaveCount(0);

  // The progress belongs to the history entry, not to its position number. Personal center →
  // my reviews (second page) → entry, then two steps back at once to the personal center, then
  // the link again: the new entry reuses the old one's position number, but the list starts on
  // the first page.
  pages.length = 0;
  await page.goto(`${base}/me?lang=${locale}`);
  await page.locator('main a[href="/me/reviews"]:visible').first().click();
  await expect(page.getByRole('link', { name: 'Own review 1', exact: true })).toBeVisible();
  await page.getByRole('button', { name: all.common.loadMore, exact: true }).click();
  await page.getByRole('link', { name: 'Own review 3', exact: true }).click();
  await expect(page).toHaveURL(/\/me\/reviews\/entries\/OwnReview003/);
  await page.evaluate(() => history.go(-2));
  await expect(page).toHaveURL(/\/me\?/);
  pages.length = 0;
  await page.locator('main a[href="/me/reviews"]:visible').first().click();
  await expect(page.getByRole('link', { name: 'Own review 1', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: all.common.loadMore, exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Own review 3', exact: true })).toHaveCount(0);
  expect(pages).toEqual(['']);
});

test('deleting a draft on the second page returns the list to the first page, and a reload keeps it there', async ({ page }, info) => {
  const all = catalogue(info), locale = info.project.metadata.locale;
  await academicFixture(page);
  const draft = (n) => ({ id: `d${n}`, revision: 1, input: { kind: 'course', target_id: 'course', term_id: 'fall', teacher_ids: [], title: `Draft ${n}`, body: 'Notes', ratings: [3, 3, 3, 3, 3], signed: false }, withdrawn: false, reference_ids: ['course'], reference_state: 'verified' });
  let drafts = Array.from({ length: 22 }, (_, index) => draft(index + 1));
  const cursors = [];
  await page.route('**/api/v1/reviews/me/references**', (route) => route.fulfill({ json: { items: [{ id: 'course', kind: 'course', name: 'Test Course' }], missing_ids: [] } }));
  await page.route('**/api/v1/reviews/me/drafts**', (route) => {
    const url = new URL(route.request().url());
    if (route.request().method() === 'DELETE') {
      const id = url.pathname.split('/').at(-1);
      drafts = drafts.filter((row) => row.id !== id);
      return route.fulfill({ json: { id, state: 'deleted', revision: 2 } });
    }
    const after = url.searchParams.get('after') ?? '';
    cursors.push(after);
    const start = after ? drafts.findIndex((row) => row.id === after) + 1 : 0;
    return route.fulfill({ json: drafts.slice(start, start + 20) });
  });
  await page.goto(`${base}/me/reviews?tab=drafts&lang=${locale}`);
  const loadMore = page.getByRole('button', { name: all.common.loadMore, exact: true });
  await expect(page.getByText('Draft 1', { exact: true })).toBeVisible();
  await loadMore.click();
  await expect(page.getByText('Draft 22', { exact: true })).toBeVisible();
  expect(cursors).toEqual(['', 'd20']);

  // Deleting reads the list again from the first page: the other second-page draft is not shown.
  await page.getByRole('button', { name: fill(all.browse.moreActionsFor, { p0: 'Draft 21' }), exact: true }).click();
  await page.getByRole('menuitem', { name: all.me.deleteDraft, exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: all.common.confirm, exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByText('Draft 22', { exact: true })).toHaveCount(0);
  await expect(loadMore).toBeVisible();
  await expect.poll(() => cursors).toEqual(['', 'd20', '']);

  // A reload of the same history entry restores the one page that is open now.
  await page.reload();
  await expect(page.getByText('Draft 1', { exact: true })).toBeVisible();
  await expect(loadMore).toBeVisible();
  await expect(page.getByText('Draft 22', { exact: true })).toHaveCount(0);
  expect(cursors).toEqual(['', 'd20', '', '']);
});

test('a delete answered after leaving my reviews does not change the page count of a newer visit', async ({ page }, info) => {
  const all = catalogue(info), locale = info.project.metadata.locale;
  await academicFixture(page);
  const draft = (n) => ({ id: `d${n}`, revision: 1, input: { kind: 'course', target_id: 'course', term_id: 'fall', teacher_ids: [], title: `Draft ${n}`, body: 'Notes', ratings: [3, 3, 3, 3, 3], signed: false }, withdrawn: false, reference_ids: ['course'], reference_state: 'verified' });
  let drafts = Array.from({ length: 22 }, (_, index) => draft(index + 1));
  const cursors = [];
  let release, deleting = 0;
  const held = new Promise((resolve) => { release = resolve; });
  await page.route('**/api/v1/reviews/me/references**', (route) => route.fulfill({ json: { items: [{ id: 'course', kind: 'course', name: 'Test Course' }], missing_ids: [] } }));
  await page.route('**/api/v1/reviews/me/drafts**', async (route) => {
    const url = new URL(route.request().url());
    if (route.request().method() === 'DELETE') {
      deleting++;
      await held;
      const id = url.pathname.split('/').at(-1);
      drafts = drafts.filter((row) => row.id !== id);
      return route.fulfill({ json: { id, state: 'deleted', revision: 2 } });
    }
    const after = url.searchParams.get('after') ?? '';
    cursors.push(after);
    const start = after ? drafts.findIndex((row) => row.id === after) + 1 : 0;
    return route.fulfill({ json: drafts.slice(start, start + 20) });
  });
  const loadMore = page.getByRole('button', { name: all.common.loadMore, exact: true });
  // Both visits open from the personal center inside the app, so the first page instance is still
  // running when its delete is answered.
  const enter = async () => {
    await page.locator('main a[href="/me/reviews"]:visible').first().click();
    await page.getByRole('tab', { name: all.me.reviewTabs.drafts, exact: true }).click();
    await expect(page.getByText('Draft 1', { exact: true })).toBeVisible();
    await loadMore.click();
    await expect(page.getByText('Draft 22', { exact: true })).toBeVisible();
  };
  await page.goto(`${base}/me?lang=${locale}`);
  await enter();
  await page.getByRole('button', { name: fill(all.browse.moreActionsFor, { p0: 'Draft 21' }), exact: true }).click();
  await page.getByRole('menuitem', { name: all.me.deleteDraft, exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: all.common.confirm, exact: true }).click();
  await expect.poll(() => deleting).toBe(1);
  // Leave while the delete is still out, then open my reviews again as a new visit with two pages.
  await page.goBack();
  await expect(page).toHaveURL(/\/me\?/);
  await enter();
  // The old page's delete answer arrives now. Its own list read may still run, but it must not
  // reset this visit's saved pages.
  const reads = cursors.length;
  release();
  await expect.poll(() => drafts.length).toBe(21);
  await expect.poll(() => cursors.length).toBeGreaterThan(reads);
  await expect.poll(() => page.evaluate(() => history.state?.myReviews?.pages)).toBe(2);
  cursors.length = 0;
  await page.reload();
  await expect(page.getByText('Draft 1', { exact: true })).toBeVisible();
  // Two pages come back on reload.
  await expect.poll(() => cursors).toEqual(['', 'd20']);
  await expect(page.getByText('Draft 22', { exact: true })).toBeVisible();
});

test('another account on the same page replaces my reviews and closes an open appeal with its typed reason', async ({ page }, info) => {
  const all = catalogue(info), locale = info.project.metadata.locale;
  // The clock lets the bell's unread count go stale, so the next refresh asks the server again.
  await page.clock.install();
  await academicFixture(page);
  let account = 'A';
  const entry = (who) => ({ id: `OwnAccount0${who}`, root_id: `OwnAccount0${who}`, kind: 'course', school_id: 'school', target_id: 'course', term_id: 'fall', title: `Account ${who} review`, body: 'Body', ratings: [4, 4, 3, 3, 4], author: { anonymous: true, handle: 'author' }, revision: 1, published_at: '2026-11-18T11:00:00Z', upvotes: 0, downvotes: 0, my_vote: 0, mine: true, state: 'published', can_edit: false });
  const task = (who) => ({ id: `task-${who}`, school_id: 'school', content_kind: 'review', submission: { object_id: `OwnAccount0${who}`, kind: 'edit_request', reason: 'Fix typo', evidence: [] }, object_revision: 1, revision: 2, state: 'rejected', can_appeal: true, decision: { id: `dec-${who}`, object_id: `OwnAccount0${who}`, revision: 1, action: 'dismiss', reason: `Decision for account ${who}` }, created_at: '2026-11-18T09:00:00Z', updated_at: '2026-11-18T10:00:00Z' });
  const reads = { A: 0, B: 0 };
  await page.route('**/api/v1/reviews/me/references**', (route) => route.fulfill({ json: { items: [{ id: 'course', kind: 'course', name: 'Test Course' }], missing_ids: [] } }));
  await page.route('**/api/v1/reviews/me/entries**', (route) => { reads[account]++; return route.fulfill({ json: { items: [entry(account)], next: '' } }); });
  await page.route('**/api/v1/moderation/tasks/page**', (route) => route.fulfill({ json: { items: [task(account)], next_cursor: '' } }));

  await page.goto(`${base}/me/reviews?lang=${locale}`);
  await expect(page.getByText('Account A review', { exact: true })).toBeVisible();
  await page.getByRole('tab', { name: all.me.reviewTabs.requests, exact: true }).click();
  await expect(page.getByText(fill(all.me.decisionReason, { reason: 'Decision for account A' }), { exact: true })).toBeVisible();
  await page.getByRole('button', { name: all.me.appeal, exact: true }).click();
  await page.getByRole('dialog').getByLabel(all.academic.review.reason, { exact: true }).fill('Account A unsent appeal');

  // The session turns out to be account B: the bell's 403 makes the session check again.
  account = 'B';
  let sessions = 0;
  await page.route('**/api/v1/auth/session', (route) => { sessions++; return route.fulfill({ json: { ...member, profile: { ...member.profile, id: '00000000-0000-4000-8000-000000000002', nickname: 'Second student' } } }); });
  await page.route('**/api/v1/notifications/unread-count', (route) => route.fulfill({ status: 403, json: { code: 'forbidden' } }));
  await page.clock.fastForward(61_000);
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect.poll(() => sessions).toBeGreaterThan(0);

  // The appeal dialog and A's records are gone; the page reads B's records.
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByText('Account A unsent appeal')).toHaveCount(0);
  await expect(page.getByText(fill(all.me.decisionReason, { reason: 'Decision for account A' }), { exact: true })).toHaveCount(0);
  await expect(page.getByText(fill(all.me.decisionReason, { reason: 'Decision for account B' }), { exact: true })).toBeVisible();
  expect(await page.evaluate(() => [...document.querySelectorAll('input, textarea')].map((field) => field.value).join('\n'))).not.toContain('Account A');
  await page.getByRole('tab', { name: all.me.reviewTabs.entries, exact: true }).click();
  await expect(page.getByText('Account B review', { exact: true })).toBeVisible();
  await expect(page.getByText('Account A review', { exact: true })).toHaveCount(0);
  expect(reads.B).toBeGreaterThan(0);
});

test('another account starts my reviews on the first page instead of the pages the previous account had open', async ({ page }, info) => {
  const all = catalogue(info), locale = info.project.metadata.locale;
  await page.clock.install();
  await academicFixture(page);
  let account = 'A';
  const entry = (who, n) => ({ id: `OwnAcct${who}000${n}`, root_id: `OwnAcct${who}000${n}`, kind: 'course', school_id: 'school', target_id: 'course', term_id: 'fall', title: `Account ${who} review ${n}`, body: 'Body', ratings: [4, 4, 3, 3, 4], author: { anonymous: true, handle: 'author' }, revision: 1, published_at: '2026-11-18T11:00:00Z', upvotes: 0, downvotes: 0, my_vote: 0, mine: true, state: 'published', can_edit: false });
  const reads = [];
  await page.route('**/api/v1/reviews/me/references**', (route) => route.fulfill({ json: { items: [{ id: 'course', kind: 'course', name: 'Test Course' }], missing_ids: [] } }));
  await page.route('**/api/v1/reviews/me/entries**', (route) => {
    const after = new URL(route.request().url()).searchParams.get('after') ?? '';
    reads.push(`${account}:${after}`);
    return route.fulfill({ json: after ? { items: [entry(account, 2)], next: '' } : { items: [entry(account, 1)], next: 'page-2' } });
  });
  await page.goto(`${base}/me/reviews?lang=${locale}`);
  const loadMore = page.getByRole('button', { name: all.common.loadMore, exact: true });
  await loadMore.click();
  await expect(page.getByText('Account A review 2', { exact: true })).toBeVisible();
  expect(reads).toEqual(['A:', 'A:page-2']);

  account = 'B';
  let sessions = 0;
  await page.route('**/api/v1/auth/session', (route) => { sessions++; return route.fulfill({ json: { ...member, profile: { ...member.profile, id: '00000000-0000-4000-8000-000000000002', nickname: 'Second student' } } }); });
  await page.route('**/api/v1/notifications/unread-count', (route) => route.fulfill({ status: 403, json: { code: 'forbidden' } }));
  await page.clock.fastForward(61_000);
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect.poll(() => sessions).toBeGreaterThan(0);
  // B sees its first page only, with "load more" offered.
  await expect(page.getByText('Account B review 1', { exact: true })).toBeVisible();
  await expect(loadMore).toBeVisible();
  await expect(page.getByText('Account B review 2', { exact: true })).toHaveCount(0);
  expect(reads.filter((read) => read.startsWith('B:'))).toEqual(['B:']);
});
