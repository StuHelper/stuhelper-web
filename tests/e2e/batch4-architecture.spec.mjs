import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import process from 'node:process';
import { fixture as academicFixture } from './academic-fixture.mjs';
import { expect, memberTest as test } from '../session-fixture.mjs';

const origin = 'http://127.0.0.1:18787';
const catalogue = (info) => JSON.parse(fs.readFileSync(`src/locales/${info.project.metadata.locale}.json`, 'utf8'));

const mimeTypes = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

/**
 * Start a real local HTTP server serving built `dist/` plus `/api/*` handlers so Chromium's
 * native HTTP cache is active (Playwright `page.route` disables the browser HTTP cache).
 */
async function startRealHttpFixture() {
  const distDir = path.resolve(process.cwd(), 'dist');
  const summaryTrace = [];
  const reviewTrace = [];
  let revoked = false;
  const school = { id: 'school', kind: 'school', school_id: 'school', name: 'Test University', credits: null, inactive: false };
  const dept = { id: 'dept', kind: 'department', school_id: 'school', name: 'Computing', credits: null, inactive: false };
  const course = { id: 'course', address_id: 'course', kind: 'course', school_id: 'school', name: 'Test Course', code: 'CS101', credits: 3, inactive: false };

  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const p = url.pathname;
    if (p.startsWith('/api/')) {
      const json = (data, status = 200, extraHeaders = {}) => {
        res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...extraHeaders });
        res.end(JSON.stringify(data));
      };
      if (p === '/api/v1/system/capabilities') {
        return json({ api_version: 1, capabilities: ['catalog.read', 'guard.read', 'reviews.read', 'resources.read', 'favorites.manage', 'notifications.inbox'] });
      }
      if (p === '/api/v1/auth/session') {
        return json({
          authenticated: true,
          consent_required: false,
          content_school_id: 'school',
          csrf_token: 'a'.repeat(43),
          phone_bound: true,
          administrator: false,
          expires_at: '2030-01-01T00:00:00Z',
          profile: {
            id: '00000000-0000-4000-8000-000000000001',
            nickname: 'Member',
            nickname_required: false,
            bio: '',
            visibility: { school: true, badge: true, department: true, grade: false, reviews: true, resources: true },
            group_card_consent: { school: false, grade: false, department: false, name: false, student_id: false, gender: false, nickname: false },
            revision: 1,
          },
        });
      }
      if (p === '/api/v1/verification/summary') {
        return json({ campus_eligibility: true, teacher_verified: false, identity_verified: false, evaluated_at: '2026-10-28T00:00:00Z', revision: 1, next_evaluation_at: null });
      }
      if (p === '/api/v1/notifications/unread-count') {
        return json({ count: 0, by_box: { interaction: 0, review: 0, verification: 0, system: 0 }, by_type: { interaction: 0, business: 0, security: 0, account: 0 } });
      }
      if (p === '/api/v1/favorites') return json({ items: [], folders: [], next: '' });
      if (p === '/api/v1/catalog/objects') {
        const kind = url.searchParams.get('kind');
        return json({ items: kind === 'school' ? [school] : [], next: '' });
      }
      if (p === '/api/v1/catalog/directory') {
        return json({
          items: [{ object: course, departments: [dept], categories: [], review_count: 1, recommendation: 'recommended', dimensions: [], heat: 10 }],
          next: '',
          total: 1,
          facet_total: 1,
          category_facets: [],
          department_facets: [{ id: dept.id, name: dept.name, count: 1 }],
          nature_facets: [],
          generated_at: '2026-12-09T00:00:00Z',
        });
      }
      if (p === '/api/v1/catalog/addresses/course/course') {
        return json({ object: course, ids: ['course'] });
      }
      if (p === '/api/v1/catalog/objects/course/resolution') {
        return json({ object: course, ids: ['course'] });
      }
      if (p === '/api/v1/catalog/objects/course/summary') {
        const ifNoneMatch = req.headers['if-none-match'] ?? null;
        if (revoked) {
          summaryTrace.push({ status: 403, ifNoneMatch });
          return json({ code: 'forbidden' }, 403, { 'Cache-Control': 'no-store' });
        }
        if (ifNoneMatch === '"course-rev-1"') {
          summaryTrace.push({ status: 304, ifNoneMatch });
          res.writeHead(304, { 'Cache-Control': 'private, no-cache', ETag: '"course-rev-1"' });
          res.end();
          return;
        }
        summaryTrace.push({ status: 200, ifNoneMatch });
        return json(
          { object: course, school, department: dept, categories: [], natures: [], courses: [], teachers: [], course_count: 1, teacher_count: 0 },
          200,
          { 'Cache-Control': 'private, no-cache', ETag: '"course-rev-1"' },
        );
      }
      if (p === '/api/v1/reviews/presentation') return json({ effective: { school_id: 'school', revision: 1, rating_texts: {} }, configured: null, source: 'default' });
      if (p === '/api/v1/reviews/statistics') return json({ courses: [], next: '', dimensions: [], from: null });
      if (p === '/api/v1/reviews') {
        const headers = { 'Cache-Control': 'private, no-cache', ETag: '"reviews-1"' };
        const status = req.headers['if-none-match'] === headers.ETag ? 304 : 200;
        reviewTrace.push(status);
        return json({ items: [], next: '', low_score_fold_threshold: -10 }, status, headers);
      }
      return json({ code: 'not_found' }, 404);
    }

    const rel = p === '/' ? '/index.html' : p;
    let filePath = path.join(distDir, rel);
    if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      filePath = path.join(distDir, 'index.html');
    }
    const ext = path.extname(filePath);
    res.writeHead(200, { 'Content-Type': mimeTypes[ext] || 'application/octet-stream' });
    fs.createReadStream(filePath).pipe(res);
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    summaryTrace,
    reviewTrace,
    setRevoked: (value) => { revoked = value; },
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

test('course and teacher homepages render three localized tabs with URL query sync and batched teacher comparison', async ({ page }, info) => {
  const locale = info.project.metadata.locale;
  const all = catalogue(info);
  const summaryBatches = [];
  const reviewQueries = [];
  await academicFixture(page);
  await page.route('**/api/v1/reviews/summaries**', (route) => {
    const url = new URL(route.request().url());
    const ids = (url.searchParams.get('ids') ?? '').split(',').filter(Boolean);
    summaryBatches.push({ kind: url.searchParams.get('kind'), ids });
    return route.fulfill({
      json: {
        items: ids.map((target_id) => ({
          target_id,
          kind: url.searchParams.get('kind') || 'teacher',
          review_count: 8,
          recommendation: 'recommended',
          dimensions: [
            { level: 4, ratio: 0.78, samples: 8, courses: 1 },
            { level: 4, ratio: 0.75, samples: 8, courses: 1 },
            { level: 3, ratio: 0.52, samples: 8, courses: 1 },
            { level: 3, ratio: 0.5, samples: 8, courses: 1 },
            { level: 4, ratio: 0.8, samples: 8, courses: 1 },
          ],
        })),
        policy: { min_reviews: 3 },
        generated_at: '2026-12-09T00:00:00Z',
      },
    });
  });
  await page.route('**/api/v1/resources/capabilities', (route) => route.fulfill({
    json: { max_package_bytes: 50 * 1024 * 1024, max_file_bytes: 10 * 1024 * 1024, terms: { version: 'v1', digest: 'a'.repeat(64), url: 'https://example.invalid/terms' } },
  }));
  await page.route('**/api/v1/resources/directories**', (route) => {
    const url = new URL(route.request().url());
    const courseId = url.searchParams.get('course_id') ?? '';
    const parent = url.searchParams.get('parent_id') ?? '';
    const after = url.searchParams.get('after') ?? '';
    const tree = url.searchParams.get('tree') === 'true';
    if (tree) {
      return route.fulfill({
        json: {
          items: [
            { id: 'dir-exams', revision: 1, school_id: 'school', course_id: 'course', parent_id: '', names: { 'zh-CN': 'Past Exams', 'en-US': 'Past Exams' }, enabled: true },
            { id: 'dir-sub', revision: 1, school_id: 'school', course_id: 'course', parent_id: 'dir-exams', names: { 'zh-CN': '2026 Final', 'en-US': '2026 Final' }, enabled: true },
            { id: 'dir-handouts', revision: 1, school_id: 'school', course_id: 'course', parent_id: 'shared-l2', names: { 'zh-CN': 'Course Handouts', 'en-US': 'Course Handouts' }, enabled: true },
            { id: 'dir-slides', revision: 1, school_id: 'school', course_id: 'course', parent_id: 'dir-handouts', names: { 'zh-CN': 'Slides', 'en-US': 'Slides' }, enabled: true },
          ],
          next_cursor: '',
        },
      });
    }
    if (!courseId && !parent) {
      return route.fulfill({
        json: {
          items: [
            { id: 'shared-l1', revision: 1, school_id: 'school', course_id: '', parent_id: '', names: { 'zh-CN': 'Shared Level 1', 'en-US': 'Shared Level 1' }, enabled: true },
          ],
          next_cursor: '',
        },
      });
    }
    if (!courseId && parent === 'shared-l1') {
      return route.fulfill({
        json: {
          items: [
            { id: 'shared-l2', revision: 1, school_id: 'school', course_id: '', parent_id: 'shared-l1', names: { 'zh-CN': 'Shared Level 2', 'en-US': 'Shared Level 2' }, enabled: true },
          ],
          next_cursor: '',
        },
      });
    }
    if (courseId && parent === 'shared-l2') {
      return route.fulfill({
        json: {
          items: [
            { id: 'dir-handouts', revision: 1, school_id: 'school', course_id: 'course', parent_id: 'shared-l2', names: { 'zh-CN': 'Course Handouts', 'en-US': 'Course Handouts' }, enabled: true },
          ],
          next_cursor: '',
        },
      });
    }
    if (!parent && !after) {
      return route.fulfill({
        json: {
          items: [{ id: 'dir-exams', revision: 1, school_id: 'school', course_id: 'course', parent_id: '', names: { 'zh-CN': 'Past Exams', 'en-US': 'Past Exams' }, enabled: true }],
          next_cursor: 'dir-page-2',
        },
      });
    }
    if (!parent && after === 'dir-page-2') {
      return route.fulfill({
        json: {
          items: [{ id: 'dir-labs', revision: 1, school_id: 'school', course_id: 'course', parent_id: '', names: { 'zh-CN': 'Lab Guides', 'en-US': 'Lab Guides' }, enabled: true }],
          next_cursor: '',
        },
      });
    }
    return route.fulfill({ json: { items: [], next_cursor: '' } });
  });
  await page.route('**/api/v1/resources**', (route) => {
    if (route.request().url().includes('/directories') || route.request().url().includes('/capabilities')) return route.fallback();
    return route.fulfill({
      json: {
        items: [
          {
            id: 'res-1',
            revision: 1,
            state: 'published',
            owned: false,
            download_allowed: true,
            current: {
              id: 'ver-1',
              number: 1,
              metadata: { title: 'Midterm Notes', description: 'Condensed course notes', tags: [], category_id: 'notes', course_id: 'course' },
              files: [],
            },
          },
        ],
        next_cursor: '',
      },
    });
  });
  await page.route('**/api/v1/reviews?*', (route) => {
    reviewQueries.push(new URL(route.request().url()).searchParams.toString());
    return route.fallback();
  });

  await page.goto(`${origin}/courses/course?lang=${locale}`);
  const sections = page.getByRole('tablist', { name: all.academic.subject.sections });
  const reviewsTab = sections.getByRole('tab', { name: all.academic.subject.courseReviews, exact: true });
  await expect(reviewsTab).toBeVisible();
  await expect(sections.getByRole('tab', { name: all.academic.subject.teachers, exact: true })).toBeVisible();
  await expect(sections.getByRole('tab', { name: all.academic.subject.courseResources, exact: true })).toBeVisible();
  // Verify native reka-ui TabsTrigger <-> TabsContent ARIA linkage.
  const panelId = await reviewsTab.getAttribute('aria-controls');
  expect(panelId).toBeTruthy();
  await expect(page.locator(`[id="${panelId}"]`)).toHaveAttribute('role', 'tabpanel');
  if (locale === 'ar-EG') {
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  }
  // Verify translated vue-sonner notification region aria-label (no untranslated English default).
  const toastRegion = page.locator('section[aria-live="polite"]');
  await expect(toastRegion).toHaveAttribute('aria-label', new RegExp(all.common.notificationsRegion));

  // Switching to Teacher Comparison updates ?tab=teachers and coalesces teacher summaries into 1 batch call.
  await sections.getByRole('tab', { name: all.academic.subject.teachers, exact: true }).click();
  await expect.poll(() => new URL(page.url()).searchParams.get('tab')).toBe('teachers');
  await expect(page.getByRole('link', { name: 'Teacher A', exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Teacher B', exact: true })).toBeVisible();
  await expect.poll(() => summaryBatches.filter((b) => b.kind === 'teacher').length).toBe(1);
  expect(summaryBatches.find((b) => b.kind === 'teacher')?.ids.sort()).toEqual(['teacher-a', 'teacher-b']);

  // Reload preserves ?tab=teachers cleanly.
  await page.reload();
  await expect(sections.getByRole('tab', { name: all.academic.subject.teachers, exact: true })).toHaveAttribute('aria-selected', 'true');

  // Switching to Course Resources supports directory pagination, drilldown (?dir=), back history, reload breadcrumb, and upload params.
  await sections.getByRole('tab', { name: all.academic.subject.courseResources, exact: true }).click();
  await expect.poll(() => new URL(page.url()).searchParams.get('tab')).toBe('resources');
  await expect(page.getByRole('link', { name: /Midterm Notes/ })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Past Exams' })).toBeVisible();
  // Load second page of directories via next_cursor.
  await page.getByRole('button', { name: all.common.loadMore, exact: true }).click();
  await expect(page.getByRole('button', { name: 'Lab Guides' })).toBeVisible();
  // Drill into directory and verify upload link + reload breadcrumb + Back navigation.
  await page.getByRole('button', { name: 'Past Exams' }).click();
  await expect.poll(() => new URL(page.url()).searchParams.get('dir')).toBe('dir-exams');
  const uploadLink = page.getByRole('link', { name: all.resources.upload, exact: true });
  await expect(uploadLink).toHaveAttribute('href', /course_id=course/);
  await expect(uploadLink).toHaveAttribute('href', /directory_id=dir-exams/);
  await page.reload();
  const trailNav = page.getByRole('navigation', { name: all.resources.browse.folderPath });
  await expect(trailNav.getByRole('button', { name: 'Past Exams' })).toBeVisible();
  await page.goBack();
  await expect.poll(() => new URL(page.url()).searchParams.get('dir')).toBeNull();
  await expect(trailNav).toHaveCount(0);
  // Cold deep-link to a nested directory without sessionStorage recovers the full parent trail via tree=true.
  await page.evaluate(() => sessionStorage.clear());
  await page.goto(`${origin}/courses/course?tab=resources&dir=dir-sub&lang=${locale}`);
  await expect(trailNav.getByRole('button', { name: 'Past Exams' })).toBeVisible();
  await expect(trailNav.getByRole('button', { name: '2026 Final' })).toBeVisible();
  // Multi-level school-shared ancestors resolve completely, allow drilling back down through shared levels, and stay reachable from root.
  await page.evaluate(() => sessionStorage.clear());
  await page.goto(`${origin}/courses/course?tab=resources&dir=dir-slides&lang=${locale}`);
  await expect(trailNav.getByRole('button', { name: 'Shared Level 1' })).toBeVisible();
  await expect(trailNav.getByRole('button', { name: 'Shared Level 2' })).toBeVisible();
  await expect(trailNav.getByRole('button', { name: 'Course Handouts' })).toBeVisible();
  await expect(trailNav.getByRole('button', { name: 'Slides' })).toBeVisible();
  await trailNav.getByRole('button', { name: 'Shared Level 1' }).click();
  await expect(page.getByRole('button', { name: 'Shared Level 2' })).toBeVisible();
  // Reloading directly on a cached school-shared ancestor must still restore child shared links down to the course branch.
  await page.reload();
  await expect(page.getByRole('button', { name: 'Shared Level 2' })).toBeVisible();
  await page.getByRole('button', { name: 'Shared Level 2' }).click();
  await expect(page.getByRole('button', { name: 'Course Handouts' })).toBeVisible();
  await trailNav.getByRole('button', { name: all.resources.browse.root, exact: true }).click();
  await expect(page.getByRole('button', { name: 'Course Handouts' })).toBeVisible();

  // Explicit ?view=list overrides saved grouped directory preference.
  await page.evaluate(() => localStorage.setItem('stuhelper.directory.grouped', '1'));
  await page.goto(`${origin}/courses?view=list&lang=${locale}`);
  await expect(page.getByRole('link', { name: 'Test Course', exact: true })).toBeVisible();

  // Teacher homepage renders all three tabs and passes ?course= filter through to /api/v1/reviews?target_id=.
  await page.goto(`${origin}/teachers/teacher-a?course=course&lang=${locale}`);
  const teacherSections = page.getByRole('tablist', { name: all.academic.subject.sections });
  await expect(teacherSections.getByRole('tab', { name: all.academic.subject.teacherCourseReviews, exact: true })).toBeVisible();
  await expect(teacherSections.getByRole('tab', { name: all.academic.subject.mentorReviews, exact: true })).toBeVisible();
  await expect(teacherSections.getByRole('tab', { name: all.academic.subject.courses, exact: true })).toBeVisible();
  await expect.poll(() => reviewQueries.some((q) => q.includes('target_id=course') && q.includes('teacher_id=teacher-a'))).toBe(true);
  await teacherSections.getByRole('tab', { name: all.academic.subject.courses, exact: true }).click();
  await expect.poll(() => new URL(page.url()).searchParams.get('tab')).toBe('courses');
  await expect(page.getByRole('link', { name: /Test Course/ })).toBeVisible();
});

test('guard 403 challenge_required suspends concurrent requests, opens one verification dialog, and replays on verify', async ({ page }, info) => {
  const locale = info.project.metadata.locale;
  let passed = false;
  let verifyCalls = 0;

  // Intercept the real dynamic classic `<script src="https://turing.captcha.qcloud.com/TCaptcha.js">`
  // so the test exercises the actual production script-loading path, verify failure recovery, and retry.
  await page.route('https://turing.captcha.qcloud.com/TCaptcha.js', (route) => route.fulfill({
    status: 200,
    contentType: 'application/javascript; charset=utf-8',
    body: `
      window.__captchaCalls = window.__captchaCalls || [];
      window.TencentCaptcha = class {
        constructor(appId, callback, options) {
          this.appId = appId;
          this.callback = callback;
          this.options = options;
        }
        show() {
          window.__captchaCalls.push({ appId: this.appId, options: this.options });
          const attempt = window.__captchaCalls.length;
          if (attempt === 1) {
            this.callback({ ret: 0, ticket: 't03_rejected_first', randstr: '@bad' });
          } else {
            this.callback({ ret: 0, ticket: 't03_real_widget_ticket', randstr: '@x9k' });
          }
        }
      };
    `,
  }));

  await academicFixture(page);
  await page.route('**/api/v1/guard/challenges/verify', async (route) => {
    verifyCalls += 1;
    const body = route.request().postDataJSON();
    if (body?.ticket !== 't03_real_widget_ticket' || body?.randstr !== '@x9k') {
      return route.fulfill({ status: 403, json: { code: 'forbidden', subcode: 'captcha_failed' } });
    }
    passed = true;
    return route.fulfill({
      json: {
        scope: 'read',
        pass_token: 'gp_browser_verified',
        expires_at: new Date(Date.now() + 10 * 60_000).toISOString(),
        remaining_quota: 30,
      },
    });
  });
  await page.route('**/api/v1/reviews**', (route) => {
    if (!passed && route.request().headers()['x-guard-pass'] !== 'gp_browser_verified') {
      return route.fulfill({
        status: 403,
        contentType: 'application/problem+json',
        headers: { 'Cache-Control': 'no-store' },
        body: JSON.stringify({
          type: 'https://stuhelper.com/problems/challenge-required',
          title: 'Security verification required',
          status: 403,
          code: 'forbidden',
          subcode: 'challenge_required',
          request_id: 'req_019browser',
          challenge: {
            nonce: 'chg_019browser',
            provider: 'tencent_captcha',
            level: 'L2',
            captcha_app_id: '1900000001',
            category: 'review.read',
            expires_at: new Date(Date.now() + 5 * 60_000).toISOString(),
          },
        }),
      });
    }
    return route.fallback();
  });

  await page.goto(`${origin}/courses/course?lang=${locale}`);
  const dialog = page.getByTestId('guard-challenge-dialog');
  await expect(dialog).toBeVisible();

  // First click returns a rejected ticket: dialog must stay open showing translated error and retry button.
  await page.getByTestId('guard-challenge-confirm').click();
  await expect.poll(() => verifyCalls).toBe(1);
  await expect(page.getByTestId('guard-challenge-error')).toBeVisible();
  await expect(page.getByTestId('guard-challenge-confirm')).toBeEnabled();

  // Second click submits a valid ticket: dialog closes and suspended review request replays to 200.
  await page.getByTestId('guard-challenge-confirm').click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => verifyCalls).toBe(2);
  const calls = await page.evaluate(() => window.__captchaCalls);
  expect(calls).toHaveLength(2);
  expect(calls[0].appId).toBe('1900000001');
  expect(calls[0].options?.userLanguage).toBeTruthy();
  await expect(page.getByText('A student review')).toBeVisible();
});

test('conditional ETag 200 -> 304 -> 403 and hover preview always revalidate full summary on detail entry', async ({ browser }, info) => {
  const locale = info.project.metadata.locale;
  const { viewport, hasTouch, isMobile, userAgent, deviceScaleFactor } = info.project.use;
  const fixture = await startRealHttpFixture();
  const context = await browser.newContext({ viewport, hasTouch, isMobile, userAgent, deviceScaleFactor });
  const page = await context.newPage();
  try {
    await page.goto(`${fixture.baseUrl}/courses?lang=${locale}`);
    const courseLink = page.getByRole('link', { name: 'Test Course', exact: true });
    await expect(courseLink).toBeVisible();

    if (hasTouch) {
      // Mobile touch device: tap enters detail (200 with ETag), back + tap re-enters detail and revalidates (If-None-Match -> 304).
      await courseLink.tap();
      await expect(page).toHaveURL(/\/courses\/(?:id\/)?course/);
      await expect.poll(() => fixture.summaryTrace.length).toBeGreaterThanOrEqual(1);
      expect(fixture.summaryTrace[0]).toEqual({ status: 200, ifNoneMatch: null });
      await expect(page.getByRole('heading', { level: 1, name: 'Test Course' })).toBeVisible();

      await page.goBack();
      await expect(courseLink).toBeVisible();
      await courseLink.tap();
      await expect(page).toHaveURL(/\/courses\/(?:id\/)?course/);
      await expect.poll(() => fixture.summaryTrace.length).toBeGreaterThanOrEqual(2);
      expect(fixture.summaryTrace[1]).toEqual({ status: 304, ifNoneMatch: '"course-rev-1"' });
      await expect(page.getByRole('heading', { level: 1, name: 'Test Course' })).toBeVisible();
    } else {
      // Desktop pointer device: hover (> 120ms) prefetches `/summary` (200 with ETag), click revalidates on mount (If-None-Match -> 304).
      await courseLink.hover();
      await expect.poll(() => fixture.summaryTrace.length).toBeGreaterThanOrEqual(1);
      expect(fixture.summaryTrace[0]).toEqual({ status: 200, ifNoneMatch: null });

      await courseLink.click();
      await expect(page).toHaveURL(/\/courses\/(?:id\/)?course/);
      await expect.poll(() => fixture.summaryTrace.length).toBeGreaterThanOrEqual(2);
      expect(fixture.summaryTrace[1]).toEqual({ status: 304, ifNoneMatch: '"course-rev-1"' });
      await expect(page.getByRole('heading', { level: 1, name: 'Test Course' })).toBeVisible();
    }

    await expect.poll(() => fixture.reviewTrace[0]).toBe(200);
    await page.reload();
    await expect.poll(() => fixture.reviewTrace.includes(304)).toBe(true);

    // Once server revokes access (403 no-store), reloading immediately clears stale cached detail.
    fixture.setRevoked(true);
    await page.reload();
    await expect.poll(() => fixture.summaryTrace.some((t) => t.status === 403)).toBe(true);
    await expect(page.getByRole('heading', { level: 1, name: 'Test Course' })).toHaveCount(0);
  } finally {
    await context.close();
    await fixture.close();
  }
});

test('full app navigation reuses cached views, syncs compare range URL, and batch-refreshes recent home titles', async ({ page }, info) => {
  const all = catalogue(info);
  const locale = info.project.metadata.locale;
  await academicFixture(page);

  let directoryCalls = 0;
  const lookupCalls = [];
  await page.route('**/api/v1/catalog/directory**', (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get('limit') !== '1') directoryCalls += 1;
    return route.fallback();
  });
  await page.route('**/api/v1/catalog/objects/lookup**', (route) => {
    const ids = (new URL(route.request().url()).searchParams.get('ids') ?? '').split(',').filter(Boolean);
    lookupCalls.push(ids);
    return route.fulfill({
      json: {
        items: ids.map((id) => ({
          id,
          kind: id === 'teacher' ? 'teacher' : 'course',
          school_id: 'school',
          name: id === 'course' ? 'Renamed Test Course' : `Object ${id}`,
          address_id: id,
        })),
        missing_ids: [],
      },
    });
  });

  // 1. Visit course directory -> course detail (records recent page with stable ID) -> back to directory (cached, 0 extra requests).
  await page.goto(`${origin}/courses?lang=${locale}`);
  await expect(page.getByRole('link', { name: 'Test Course', exact: true })).toBeVisible();
  const callsAfterDirectory = directoryCalls;
  await page.getByRole('link', { name: 'Test Course', exact: true }).click();
  await expect(page).toHaveURL(/\/courses\/(?:id\/)?course/);
  await expect(page.getByRole('heading', { level: 1, name: 'Test Course' })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole('link', { name: 'Test Course', exact: true })).toBeVisible();
  expect(directoryCalls).toBe(callsAfterDirectory);

  // 2. Navigate to campus HomeView: recent course entry triggers micro-batched catalog lookup with stable object ID `course` and refreshes title.
  lookupCalls.length = 0;
  await page.goto(`${origin}/campus?lang=${locale}`);
  await expect.poll(() => lookupCalls.some((ids) => ids.includes('course'))).toBe(true);
  await expect(page.getByText('Renamed Test Course', { exact: true })).toBeVisible();

  // 3. CompareView syncs ?range=30 to the URL and preserves it across full reload.
  await page.goto(`${origin}/compare?lang=${locale}`);
  const rangeSelect = page.locator('main').getByRole('combobox').first();
  await expect(rangeSelect).toBeVisible();
  await rangeSelect.click();
  await page.getByRole('option', { name: all.academic.stats.rangeMonth, exact: true }).click();
  await expect.poll(() => new URL(page.url()).searchParams.get('range')).toBe('30');
  await page.reload();
  await expect(page.locator('main').getByRole('combobox').first()).toContainText(all.academic.stats.rangeMonth);
});
