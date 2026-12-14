import { Buffer } from 'node:buffer';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fixture as academicFixture, reviewId } from './academic-fixture.mjs';
import { member } from './demo-fixture.mjs';
import { fixture as resourceFixture } from './resource-fixture.mjs';
import { expect, memberTest as test } from '../session-fixture.mjs';
const catalogue = (info) => JSON.parse(fs.readFileSync(`src/locales/${info.project.metadata.locale}.json`, 'utf8'));
const pick = (scope, value) => scope.locator(`label:has(input[value="${value}"])`).click();
function watch(page) {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (e) => { if (/\[intlify\].*(Not found|Fall back)/i.test(e.text())) errors.push(e.text()); });
  return errors;
}

test('invisible courses and review links show the standard not-found state', async ({ page }, info) => {
  const locale = info.project.metadata.locale, all = catalogue(info), errors = watch(page);
  await academicFixture(page, { courseMissing: true });
  for (const path of ['/courses/course', `/reviews/${reviewId}`]) {
    await page.goto(`http://127.0.0.1:18787${path}?lang=${locale}`);
    // A missing course is a neutral empty state with the way back to the directory; a missing
    // review link keeps the standard not-found notice.
    if (path === '/courses/course') {
      await expect(page.getByRole('heading', { level: 2, name: all.academic.subject.courseMissing, exact: true })).toBeVisible();
      await expect(page.getByRole('main').getByRole('link', { name: all.academic.subject.browseCourses, exact: true })).toBeVisible();
    } else {
      await expect(page.getByText(all.errors.not_found, { exact: true })).toBeVisible();
    }
    await expect(page.getByRole('heading', { level: 1, name: 'Test Course' })).toHaveCount(0);
    await expect(page.getByText('Useful course content.', { exact: true })).toHaveCount(0);
    await expect(page.getByRole('main').getByRole('button', { name: all.academic.subject.writeCourse, exact: true })).toHaveCount(0);
    await expect(page.locator('.review form')).toHaveCount(0);
  }
  expect(errors).toEqual([]);
});

test('semester choices preserve the server order including summer', async ({ page }, info) => {
  const locale = info.project.metadata.locale, a = catalogue(info).academic;
  await academicFixture(page);
  const terms = [
    ['fall-2026', '2026 Autumn', 20263], ['summer-2026', '2026 Summer', 20262],
    ['spring-2026', '2026 Spring', 20261], ['fall-2025', '2025 Autumn', 20253],
  ];
  // Only the terms in which the course ran are offered, in the order the composer returns.
  await page.route('**/api/v1/reviews/compose*', (route) => route.fulfill({ json: { allowed: false, state: 'choose_term', requirements: [{ key: 'login', state: 'satisfied' }], terms: terms.map(([id, name, term_order_key]) => ({ id, name, term_order_key, enrolled: false })), teachers: [], identity: 'choice', rule_version: 'fixture' } }));
  await page.goto(`http://127.0.0.1:18787/courses/course?lang=${locale}`);
  const main = page.getByRole('main');
  await expect(main.getByRole('link', { name: a.subject.resources, exact: true })).toBeVisible();
  await expect(main.getByRole('link', { name: catalogue(info).resources.upload, exact: true })).toHaveCount(0);
  await page.getByRole('main').getByRole('button', { name: a.subject.writeCourse, exact: true }).click();
  const editor = page.locator('form');
  const choices = editor.getByRole('group', { name: a.editor.term, exact: true });
  await expect(choices.locator('label')).toHaveText(terms.map((term) => term[1]));
});

test('course review lists the semester teachers, highlights own enrollment, takes several teachers and a grade, and publishes once', async ({ page }, info) => {
  const locale = info.project.metadata.locale, all = catalogue(info), a = all.academic, errors = watch(page), posts = [];
  await academicFixture(page);
  // With school data authorization the composer marks the author's own term and teacher.
  await page.route('**/api/v1/reviews/compose*', (route) => {
    const term = new URL(route.request().url()).searchParams.get('term_id');
    return route.fulfill({ json: { allowed: !!term, state: term ? 'ready' : 'choose_term', requirements: [{ key: 'login', state: 'satisfied' }], terms: [{ id: 'spring', name: 'Spring semester', term_order_key: 2, enrolled: true }, { id: 'fall', name: 'Fall semester', term_order_key: 1, enrolled: false }], teachers: term === 'spring' ? [{ id: 'teacher-a', enrolled: false }, { id: 'teacher-b', enrolled: true }] : [], identity: 'choice', rule_version: 'fixture' } });
  });
  await page.route('**/api/v1/reviews', (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    posts.push({ body: route.request().postDataJSON(), key: route.request().headers()['idempotency-key'] });
    return posts.length === 1 ? route.abort() : route.fulfill({ json: { id: 'NewRev000001', state: 'published', revision: 1 } });
  });
  await page.goto(`http://127.0.0.1:18787/courses/course?lang=${locale}`);
  await page.getByRole('main').getByRole('button', { name: a.subject.writeCourse, exact: true }).click();
  const editor = page.locator('form').filter({ has: page.getByRole('heading', { name: a.editor.heading.course, exact: true }) });
  const termGroup = editor.getByRole('group', { name: a.editor.term, exact: true });
  await expect(termGroup.locator('label.marked')).toHaveCount(1);
  await expect(termGroup.locator('label.marked')).toContainText('Spring semester');
  await expect(termGroup.locator('input[value="spring"]')).toBeChecked();
  const teacherGroup = editor.getByRole('group', { name: a.editor.teacher, exact: true });
  await expect(teacherGroup.getByRole('checkbox')).toHaveCount(2);
  await expect(teacherGroup.locator('label.marked')).toContainText('Teacher B');
  await expect(editor.getByText(a.editor.teacherHint)).toContainText(a.editor.enrolledLegend);
  await expect(teacherGroup.locator('input[value="teacher-b"]')).toBeChecked();
  await expect(teacherGroup.locator('input[value="teacher-a"]')).not.toBeChecked();
  await pick(editor, 'teacher-a');
  await expect(teacherGroup.getByRole('checkbox', { checked: true })).toHaveCount(2);
  for (const name of ['recommendation', 'quality', 'difficulty', 'workload', 'grading']) {
    await expect(page.getByRole('button', { name: a.editor.publish, exact: true })).toBeDisabled();
    await editor.getByRole('group', { name: a.ratings[name].label, exact: true }).getByText(a.ratings[name].level4, { exact: true }).click();
  }
  await page.getByLabel(a.editor.title, { exact: true }).fill('Clear lectures');
  await page.getByLabel(a.editor.body, { exact: true }).fill('Weekly exercises helped.');
  // A chosen grade scale without a valid score holds publishing and names the field.
  await editor.getByRole('combobox', { name: a.assessment.title, exact: true }).click();
  await page.getByRole('option', { name: a.assessment.methods.open_book, exact: true }).click();
  const grades = editor.getByRole('group', { name: a.grade.label, exact: true });
  await grades.getByText(a.grade.scales.percent, { exact: true }).click();
  await expect(page.getByRole('button', { name: a.editor.publish, exact: true })).toBeDisabled();
  await editor.getByLabel(a.grade.percentLabel, { exact: true }).fill('101');
  await expect(editor.getByText(a.grade.percentInvalid, { exact: true })).toBeVisible();
  await editor.getByLabel(a.grade.percentLabel, { exact: true }).fill('92');
  await page.getByRole('button', { name: a.editor.publish, exact: true }).click();
  await expect(page.getByText(all.common.uncertain, { exact: true })).toBeVisible();
  await expect(page.getByLabel(a.editor.body, { exact: true })).toBeDisabled();
  await page.getByRole('button', { name: all.common.retryOriginal, exact: true }).click();
  await expect(page.getByText(a.editor.published, { exact: true })).toBeVisible();
  expect(posts).toHaveLength(2);
  expect(posts[1]).toEqual(posts[0]);
  // Teachers keep the listed order, whatever the click order.
  expect(posts[0].body).toMatchObject({ kind: 'course', target_id: 'course', term_id: 'spring', teacher_ids: ['teacher-a', 'teacher-b'], grade: { scale: 'percent', value: 92 }, assessment_method: 'open_book', signed: false, ratings: [4, 4, 4, 4, 4] });
  expect(errors).toEqual([]);
});

test('course choices distinguish selection from enrollment in both themes', async ({ page }, info) => {
  const a = catalogue(info).academic, locale = info.project.metadata.locale;
  const teachers = ['李明', 'Méthodologie du deuxième semestre', 'Дополнительный практический курс', 'Camille Moreau', 'Александра Смирнова', 'Thomas Laurent', '王宁'];
  await academicFixture(page, { teacherIds: teachers });
  await page.route('**/api/v1/reviews/compose*', route => {
    const term = new URL(route.request().url()).searchParams.get('term_id');
    return route.fulfill({ json: {
      allowed: !!term, state: term ? 'ready' : 'choose_term', requirements: [],
      terms: [{ id: 'spring', name: 'Spring semester', term_order_key: 2, enrolled: true }, { id: 'fall', name: 'Fall semester', term_order_key: 1, enrolled: false }],
      teachers: term ? teachers.map((id, index) => ({ id, enrolled: index === 0 || index === teachers.length - 1 })) : [],
      identity: 'choice', rule_version: 'fixture',
    } });
  });
  for (const scheme of ['light', 'dark']) {
    // Set the scheme before the first paint so one sample uses a single palette.
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    await page.goto(`/courses/course?lang=${locale}&write=1`);
    const basis = page.locator('form.editor .editor-body');
    await expect(basis.locator('input[value="李明"]')).toBeChecked();
    await pick(basis, 'Camille Moreau');
    await pick(basis, '李明');
    const group = basis.getByRole('group', { name: a.editor.teacher, exact: true });
    const first = await group.locator('label').first().boundingBox();
    const last = await group.locator('label').last().boundingBox();
    expect(last.y).toBeGreaterThan(first.y + first.height);
    await basis.evaluate(node => node.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await page.evaluate(() => document.fonts.ready);
    await expect(page.locator('html')).toHaveAttribute('dir', locale === 'ar-EG' ? 'rtl' : 'ltr');
    for (const [value, checked, marked] of [['spring', true, true], ['fall', false, false], ['Camille Moreau', true, false], ['李明', false, true], ['王宁', true, true]]) {
      const choice = basis.locator(`label:has(input[value="${value}"])`);
      await expect(choice.locator('input')).toBeChecked({ checked });
      await expect(choice.locator('.check-icon')).toHaveCount(Number(checked));
      await expect(choice.getByText(a.editor.enrolledMark, { exact: true })).toHaveCount(Number(marked));
    }
    const geometry = await basis.locator('label.choice').evaluateAll(labels => {
      const problems = [];
      const contrast = [];
      let shortName;
      const canvas = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
      function luminance(color) {
        canvas.fillStyle = color;
        canvas.fillRect(0, 0, 1, 1);
        const [r, g, b] = [...canvas.getImageData(0, 0, 1, 1).data].map(channel => {
          const n = channel / 255;
          return n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4;
        });
        return r * 0.2126 + g * 0.7152 + b * 0.0722;
      }
      function textContrast(node) {
        const style = getComputedStyle(node), fg = luminance(style.color), bg = luminance(style.backgroundColor);
        return (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05);
      }
      for (const label of labels) {
        const box = label.getBoundingClientRect(), group = label.closest('fieldset').getBoundingClientRect();
        if (box.left < Math.max(0, group.left) - 1 || box.right > Math.min(innerWidth, group.right) + 1) problems.push('choice outside group');
        if (label.querySelector('input').checked) contrast.push(textContrast(label));
        const tag = label.querySelector('.mark-tag');
        if (!tag) continue;
        contrast.push(textContrast(tag));
        const badge = tag.getBoundingClientRect(), range = document.createRange();
        range.selectNodeContents(tag);
        if (range.getClientRects().length !== 1 || getComputedStyle(tag).position !== 'absolute') problems.push('badge wraps or takes up space');
        if (badge.top >= box.top || Math.abs(document.dir === 'rtl' ? badge.right - box.right : badge.left - box.left) > 5) problems.push('wrong corner');
        if (badge.left < box.left - 0.01 || badge.right > box.right + 0.01) problems.push('badge wider than its choice');
        if (label.querySelector('input').value === '李明') shortName = { choice: box.width, badge: badge.width };
        const area = label.parentElement.getBoundingClientRect();
        if (badge.top < area.top - 1 || badge.left < Math.max(0, area.left) - 1 || badge.right > Math.min(innerWidth, area.right) + 1) problems.push('badge outside choices');
        for (const name of label.parentElement.querySelectorAll('label > span:not(.mark-tag), .check-icon, .mark-tag')) {
          if (name === tag) continue;
          const rect = name.getBoundingClientRect();
          if (Math.min(rect.bottom, badge.bottom) - Math.max(rect.top, badge.top) > 1 && Math.min(rect.right, badge.right) - Math.max(rect.left, badge.left) > 1) problems.push('badge overlaps name, check or another badge');
        }
      }
      return { problems, shortName, minimumContrast: Math.min(...contrast) };
    });
    expect(geometry.problems).toEqual([]);
    expect(geometry.minimumContrast).toBeGreaterThanOrEqual(4.5);
    if (process.env.CHOICE_SCREENSHOTS) {
      fs.mkdirSync(process.env.CHOICE_SCREENSHOTS, { recursive: true });
      fs.writeFileSync(path.join(process.env.CHOICE_SCREENSHOTS, `${info.project.name}-${scheme}.json`), JSON.stringify(geometry));
      await basis.screenshot({ path: path.join(process.env.CHOICE_SCREENSHOTS, `${info.project.name}-${scheme}.png`), animations: 'disabled' });
    }
  }
});

test('the course summary displays counts only for the assessment methods supplied by the server', async ({ page }, info) => {
  const { academic } = catalogue(info), locale = info.project.metadata.locale;
  await academicFixture(page, { assessmentMethods: [{ method: 'open_book', count: 4 }, { method: 'mixed', count: 2 }] });
  await page.goto(`/courses/course?lang=${locale}`);
  const stats = page.locator('.stats');
  await expect(stats.getByRole('heading', { name: academic.assessment.allTerms, exact: true })).toBeVisible();
  const count = (method) => stats.getByText(academic.assessment.methods[method], { exact: true }).locator('..').getByRole('definition');
  const format = new Intl.NumberFormat(locale);
  await expect(count('open_book')).toHaveText(format.format(4));
  await expect(count('mixed')).toHaveText(format.format(2));
  await expect(count('closed_book')).toHaveCount(0);
});

test('course teachers can publish and remove only their own independent note', async ({ page }, info) => {
  const { academic, common } = catalogue(info), locale = info.project.metadata.locale;
  const messages = academic.teacherNotes;
  await academicFixture(page);
  await page.route('**/api/v1/verification/summary?*', route => {
    expect(new URL(route.request().url()).searchParams.get('school_id')).toBe(member.content_school_id);
    return route.fulfill({ json: {
      campus_eligibility: false, teacher_verified: true, identity_verified: true, evaluated_at: '2026-11-18T12:00:00Z', revision: 1, next_evaluation_at: null,
    } });
  });
  const existing = { teacher_id: 'teacher-b', teacher_name: 'Another Teacher', updated_at: '2026-11-18T12:00:00Z', assessment: 'Project review', references: '', office_hours: '', revision: 4, mine: false };
  let own;
  let canEdit = true;
  const writes = [];
  await page.route('**/api/v1/reviews/courses/course/teacher-notes', route => {
    const request = route.request();
    if (request.method() === 'GET') return route.fulfill({ json: { items: own ? [existing, own] : [existing], can_edit: canEdit, next: '' } });
    writes.push({ method: request.method(), body: request.postDataJSON(), key: request.headers()['idempotency-key'] });
    if (request.method() === 'DELETE') {
      own = undefined;
      return route.fulfill({ status: 204 });
    }
    own = { teacher_id: 'teacher-a', teacher_name: 'Fixture Teacher', updated_at: '2026-11-18T13:00:00Z', ...request.postDataJSON(), revision: Number(own?.revision ?? 0) + 1, mine: true };
    return route.fulfill({ json: own });
  });
  await page.goto(`/courses/course?lang=${locale}`);
  const panel = page.getByRole('region', { name: messages.title, exact: true });
  await expect(panel.getByText(existing.assessment, { exact: true })).toBeVisible();
  await expect(panel.getByRole('button', { name: messages.remove, exact: true })).toHaveCount(0);
  await panel.getByRole('button', { name: messages.edit, exact: true }).click();
  const assessment = panel.getByRole('textbox', { name: messages.fields.assessment, exact: true });
  const save = panel.getByRole('button', { name: common.save, exact: true });
  await expect(save).toBeDisabled();
  await assessment.fill('Open-book exam and paper');
  await save.click();
  await expect(panel.getByText('Open-book exam and paper', { exact: true })).toBeVisible();
  await expect(panel.getByText('Fixture Teacher', { exact: true })).toBeVisible();
  const ownNote = panel.getByRole('article').filter({ hasText: 'Fixture Teacher' });
  await expect(ownNote.getByText(academic.disclosure.labels.teacher, { exact: true })).toBeVisible();
  await panel.getByRole('button', { name: messages.edit, exact: true }).click();
  await expect(assessment).toHaveValue('Open-book exam and paper');
  await assessment.fill('Open-book exam');
  await save.click();
  await expect(panel.getByText('Open-book exam', { exact: true })).toBeVisible();

  await panel.getByRole('button', { name: messages.remove, exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: messages.remove, exact: true }).click();
  await expect(panel.getByText('Open-book exam', { exact: true })).toHaveCount(0);
  await expect(panel.getByText(existing.assessment, { exact: true })).toBeVisible();
  expect(writes.map(({ method, body }) => ({ method, body }))).toEqual([
    { method: 'PUT', body: { revision: 0, assessment: 'Open-book exam and paper', references: '', office_hours: '' } },
    { method: 'PUT', body: { revision: 1, assessment: 'Open-book exam', references: '', office_hours: '' } },
    { method: 'DELETE', body: { revision: 2 } },
  ]);
  expect(writes.every(({ key }) => Boolean(key))).toBe(true);
  canEdit = false;
  await page.reload();
  await expect(panel.getByText(existing.assessment, { exact: true })).toBeVisible();
  await expect(panel.getByRole('button', { name: messages.edit, exact: true })).toHaveCount(0);
});

test('teacher notes follow the server cursor through empty pages and retain rows on retry', async ({ page }, info) => {
  const { academic, common, errors } = catalogue(info), locale = info.project.metadata.locale;
  const messages = academic.teacherNotes;
  const own = { teacher_id: 'teacher-a', teacher_name: 'Own note', updated_at: '2026-11-18T12:00:00Z', assessment: 'Own assessment', references: '', office_hours: '', revision: 4, mine: true };
  const other = { ...own, teacher_id: 'teacher-b', teacher_name: 'Next teacher', assessment: 'Second visible assessment', mine: false };
  const firstCursor = 'first+opaque/=';
  const secondCursor = 'second+opaque/=';
  const reads = [];

  await academicFixture(page);
  await page.route((url) => url.pathname === '/api/v1/reviews/courses/course/teacher-notes', (route) => {
    const after = new URL(route.request().url()).searchParams.get('after');
    reads.push(after);
    if (!after) return route.fulfill({ json: { items: [own], can_edit: true, next: firstCursor } });
    if (after === firstCursor) return route.fulfill({ json: { items: [], can_edit: true, next: secondCursor } });
    if (reads.length === 3) return route.fulfill({ status: 503, json: { code: 'unavailable' } });
    return route.fulfill({ json: { items: [other], can_edit: false, next: '' } });
  });

  await page.goto(`/courses/course?lang=${locale}`);
  const panel = page.getByRole('region', { name: messages.title, exact: true });
  const more = panel.getByRole('button', { name: common.loadMore, exact: true });
  const article = panel.getByRole('article').filter({ hasText: own.teacher_name });
  const edit = panel.getByRole('button', { name: messages.edit, exact: true });
  await expect(article).toBeVisible();
  await edit.click();
  const assessment = panel.getByRole('textbox', { name: messages.fields.assessment, exact: true });
  await expect(assessment).toHaveValue(own.assessment);
  await more.click();
  await expect.poll(() => reads).toEqual([null, firstCursor]);
  await expect(article).toBeVisible();
  await expect(assessment).toHaveValue(own.assessment);
  await more.click();
  await expect(panel.getByRole('alert')).toContainText(errors.unavailable);
  await expect(article).toBeVisible();
  await panel.getByRole('button', { name: common.retry, exact: true }).click();
  await expect(panel.getByText(other.assessment, { exact: true })).toBeVisible();
  await expect(article).toBeVisible();
  await expect(more).toHaveCount(0);
  await expect(assessment).toHaveCount(0);
  await expect(edit).toHaveCount(0);
  expect(reads).toEqual([null, firstCursor, secondCursor, secondCursor]);
  await expect(page.locator('html')).toHaveAttribute('dir', locale === 'ar-EG' ? 'rtl' : 'ltr');
});

test('teacher notes remove previously read content when a later page is denied', async ({ page }, info) => {
  const { academic, common, errors } = catalogue(info), locale = info.project.metadata.locale;
  const note = { teacher_id: 'teacher-b', teacher_name: 'Fixture teacher', updated_at: '2026-11-18T12:00:00Z', assessment: 'Earlier assessment', references: '', office_hours: '', revision: 1, mine: false };
  const reads = [];

  await academicFixture(page);
  await page.route((url) => url.pathname === '/api/v1/reviews/courses/course/teacher-notes', (route) => {
    const after = new URL(route.request().url()).searchParams.get('after');
    reads.push(after);
    if (!after) return route.fulfill({ json: { items: [], can_edit: false, next: 'first-cursor' } });
    if (after === 'first-cursor') return route.fulfill({ json: { items: [note], can_edit: true, next: 'second-cursor' } });
    return route.fulfill({ status: 403, json: { code: 'reading_suspended' } });
  });

  await page.goto(`/courses/course?lang=${locale}`);
  const panel = page.getByRole('region', { name: academic.teacherNotes.title, exact: true });
  const more = panel.getByRole('button', { name: common.loadMore, exact: true });
  await expect(panel.getByRole('article')).toHaveCount(0);
  await more.click();
  await expect(panel.getByText(note.assessment, { exact: true })).toBeVisible();
  await panel.getByRole('button', { name: academic.teacherNotes.edit, exact: true }).click();
  const input = panel.getByRole('textbox', { name: academic.teacherNotes.fields.assessment, exact: true });
  await input.fill('Unpublished assessment');
  await more.click();
  await expect(panel.getByRole('alert')).toContainText(errors.reading_suspended);
  await expect(panel.getByRole('link', { name: errors.readingSuspendedDetails, exact: true })).toBeVisible();
  await expect(panel.getByRole('article')).toHaveCount(0);
  await expect(more).toHaveCount(0);
  await expect(input).toHaveCount(0);
  expect(reads).toEqual([null, 'first-cursor', 'second-cursor']);
});

test('teacher note drafts survive opening and cancelling the course review editor', async ({ page }, info) => {
  const { academic, common, nav } = catalogue(info), locale = info.project.metadata.locale;
  const messages = academic.teacherNotes;
  const otherCourse = { id: 'another', kind: 'course', school_id: 'school', name: 'Another course', credits: null, aliases: [], revision: 1, updated_at: '2026-10-27T00:00:00Z' };
  await academicFixture(page, { additionalCourses: [otherCourse] });
  const reads = [];
  const writes = [];
  let savedNote;
  let releaseSave;
  const savePending = new Promise(resolve => { releaseSave = resolve; });
  const isSave = request => request.method() === 'PUT' && new URL(request.url()).pathname === '/api/v1/reviews/courses/course/teacher-notes';
  await page.route('**/api/v1/reviews/courses/*/teacher-notes', async route => {
    const request = route.request();
    const courseId = new URL(request.url()).pathname.split('/').at(-2);
    if (request.method() === 'GET') {
      reads.push(courseId);
      return route.fulfill({ json: { items: courseId === 'course' && savedNote ? [savedNote] : [], can_edit: true, next: '' } });
    }
    writes.push({ method: request.method(), body: request.postDataJSON() });
    await savePending;
    savedNote = { teacher_id: 'teacher-a', teacher_name: 'Fixture Teacher', updated_at: '2026-10-27T01:00:00Z', ...request.postDataJSON(), revision: 1, mine: true };
    return route.fulfill({ json: savedNote });
  });
  await page.goto(`/courses/course?lang=${locale}&write=1`);
  const main = page.getByRole('main');
  const editor = main.locator('form').filter({ has: page.getByRole('heading', { name: academic.editor.heading.course, exact: true }) });
  const cancelReview = editor.getByRole('button', { name: common.cancel, exact: true });
  const writeReview = main.getByRole('button', { name: academic.subject.writeCourse, exact: true });
  const panel = main.getByRole('region', { name: messages.title, exact: true });
  const leaveCourse = main.getByRole('link', { name: nav.courses, exact: true });
  const leaveDialog = page.getByRole('dialog', { name: common.leaveUnsaved, exact: true });
  const editNotes = panel.getByRole('button', { name: messages.edit, exact: true });
  const assessment = panel.getByRole('textbox', { name: messages.fields.assessment, exact: true });
  const references = panel.getByRole('textbox', { name: messages.fields.references, exact: true });
  const officeHours = panel.getByRole('textbox', { name: messages.fields.office_hours, exact: true });
  await expect(editor).toBeVisible();
  expect(reads).toEqual([]);
  await cancelReview.click();
  await editNotes.click();
  await assessment.fill('Open-book exam');
  await references.fill('See the reading list');
  await officeHours.fill('Tuesday afternoon');

  await writeReview.click();
  await expect(editor).toBeVisible();
  await expect(panel).toBeHidden();
  await cancelReview.click();
  await expect(assessment).toHaveValue('Open-book exam');
  await expect(references).toHaveValue('See the reading list');
  await expect(officeHours).toHaveValue('Tuesday afternoon');
  expect(writes).toEqual([]);

  const requested = page.waitForRequest(isSave);
  const completed = page.waitForResponse(response => isSave(response.request()));
  await panel.getByRole('button', { name: common.save, exact: true }).click();
  await requested;
  await leaveCourse.click();
  await expect(leaveDialog).toBeVisible();
  await leaveDialog.getByRole('button', { name: common.cancel, exact: true }).click();
  await expect(assessment).toBeDisabled();
  await writeReview.click();
  await expect(editor).toBeVisible();
  releaseSave();
  expect((await completed).ok()).toBe(true);
  await cancelReview.click();
  await expect(panel.getByText('Open-book exam', { exact: true })).toBeVisible();
  await expect(assessment).toHaveCount(0);
  await editNotes.click();
  await assessment.fill('Pending amendment');

  await leaveCourse.click();
  await expect(leaveDialog).toBeVisible();
  await leaveDialog.getByRole('button', { name: common.cancel, exact: true }).click();
  await expect(assessment).toHaveValue('Pending amendment');
  await leaveCourse.click();
  await leaveDialog.getByRole('button', { name: common.confirm, exact: true }).click();
  await main.getByRole('link', { name: /Another course/ }).click();
  await expect(main.getByRole('heading', { name: 'Another course', exact: true })).toBeVisible();
  await editNotes.click();
  await expect(assessment).toHaveValue('');
  await leaveCourse.click();
  await expect(page).toHaveURL(url => url.pathname === '/courses');
  await expect(leaveDialog).toBeHidden();
  expect(writes).toEqual([{ method: 'PUT', body: { revision: 0, assessment: 'Open-book exam', references: 'See the reading list', office_hours: 'Tuesday afternoon' } }]);
});

test('declining to leave an uncertain teacher note preserves its original retry', async ({ page }, info) => {
  const { academic, common, nav } = catalogue(info), locale = info.project.metadata.locale;
  const messages = academic.teacherNotes;
  await academicFixture(page);
  let saved;
  const writes = [];
  await page.route('**/api/v1/reviews/courses/course/teacher-notes', route => {
    const request = route.request();
    if (request.method() === 'GET') return route.fulfill({ json: { items: saved ? [saved] : [], can_edit: true, next: '' } });
    const body = request.postDataJSON();
    writes.push({ body, key: request.headers()['idempotency-key'] });
    if (writes.length === 1) return route.abort('failed');
    saved = { ...body, teacher_id: 'teacher-a', teacher_name: 'Fixture Teacher', updated_at: '2026-11-18T13:00:00Z', revision: 1, mine: true };
    return route.fulfill({ json: saved });
  });
  await page.goto(`/courses/course?lang=${locale}`);
  const main = page.getByRole('main');
  const panel = main.getByRole('region', { name: messages.title, exact: true });
  await panel.getByRole('button', { name: messages.edit, exact: true }).click();
  const assessment = panel.getByRole('textbox', { name: messages.fields.assessment, exact: true });
  await assessment.fill('Open-book exam');
  await panel.getByRole('button', { name: common.save, exact: true }).click();
  const retry = panel.getByRole('button', { name: common.retryOriginal, exact: true });
  await expect(retry).toBeVisible();
  const leaveCourse = main.getByRole('link', { name: nav.courses, exact: true });
  await leaveCourse.click();
  const dialog = page.getByRole('dialog', { name: common.leaveUncertain, exact: true });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: common.cancel, exact: true }).click();
  await expect(assessment).toHaveValue('Open-book exam');
  await expect(assessment).toBeDisabled();
  await retry.click();
  await expect(panel.getByText('Open-book exam', { exact: true })).toBeVisible();
  expect(writes[0].key).toBeTruthy();
  expect(writes).toEqual([writes[0], writes[0]]);
  await leaveCourse.click();
  await expect(page).toHaveURL(url => url.pathname === '/courses');
  await expect(dialog).toBeHidden();
});

function moderationTask(id, objectId, reason) {
  return {
    id, school_id: 'school', content_kind: objectId.startsWith('resource:') ? 'resource' : 'review',
    submission: { kind: 'report', object_id: objectId, reason, evidence: [] },
    state: 'rejected', object_revision: 1, revision: 2, can_appeal: true,
    created_at: '2026-11-18T12:00:00Z', updated_at: '2026-11-18T13:00:00Z',
  };
}

test('personal review receipts page with the server cursor and resolve owned resource versions', async ({ page }, info) => {
  const { me, common } = catalogue(info), locale = info.project.metadata.locale;
  await academicFixture(page);
  const { resource, metadata } = resourceFixture();
  const denied = moderationTask('resource-task-denied', 'resource:denied', 'Denied reference');
  const allowed = moderationTask('resource-task-allowed', 'resource:allowed', 'Owned reference');
  const queries = [];
  const references = [];
  await page.route('**/api/v1/moderation/tasks/page?*', route => {
    const cursor = new URL(route.request().url()).searchParams.get('after');
    queries.push(cursor);
    return route.fulfill({ json: cursor ? { items: [allowed], next_cursor: '' } : { items: [denied], next_cursor: 'opaque-cursor' } });
  });
  await page.route('**/api/v1/resources/review/*/reference', route => {
    const version = new URL(route.request().url()).pathname.split('/').at(-2);
    references.push(version);
    return version === 'allowed' ? route.fulfill({ json: { resource_id: resource.id } }) : route.fulfill({ status: 404, json: { code: 'not_found' } });
  });
  await page.route(`**/api/v1/resources/items/${resource.id}`, route => route.fulfill({ json: resource }));
  await page.goto(`/me/reviews?tab=requests&lang=${locale}`);
  const wrong = page.getByRole('listitem').filter({ hasText: denied.submission.reason });
  await wrong.getByRole('button', { name: me.viewContent, exact: true }).click();
  await expect(wrong.getByRole('alert')).toBeVisible();
  await expect(wrong.getByRole('button', { name: me.appeal, exact: true })).toBeVisible();
  await expect(page).toHaveURL(/\/me\/reviews\?/);
  await page.getByRole('button', { name: common.loadMore, exact: true }).click();
  const own = page.getByRole('listitem').filter({ hasText: allowed.submission.reason });
  await own.getByRole('button', { name: me.viewContent, exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/resources/items/${resource.id}$`));
  await expect(page.getByRole('heading', { name: metadata.title, exact: true })).toBeVisible();
  expect(queries).toEqual([null, 'opaque-cursor']);
  expect(references).toEqual(['denied', 'allowed']);
});

test('a report link opens the exact owned receipt before the listed pages', async ({ page }, info) => {
  const locale = info.project.metadata.locale;
  await academicFixture(page);
  const selected = moderationTask('report-deep-link', reviewId, 'Direct report receipt');
  const unrelated = moderationTask('report-other', reviewId, 'Unrelated report receipt');
  await page.route('**/api/v1/moderation/tasks/page?*', route => route.fulfill({ json: { items: [unrelated], next_cursor: '' } }));
  await page.route(`**/api/v1/moderation/tasks/${selected.id}`, route => route.fulfill({ json: selected }));
  await page.goto(`/me/reviews?tab=requests&task=${selected.id}&lang=${locale}`);
  const list = page.getByRole('tabpanel').getByRole('list');
  await expect(list.getByRole('listitem').first()).toContainText(selected.submission.reason);
  await expect(list.getByRole('listitem').first()).toBeFocused();
  await expect(list.getByRole('listitem').nth(1)).toContainText(unrelated.submission.reason);
});

test('course review fields follow reading order and additional teachers expand in place', async ({ page }, info) => {
  const locale = info.project.metadata.locale, all = catalogue(info), a = all.academic;
  const teacherIds = Array.from({ length: 13 }, (_, index) => `Instructor ${index + 1}`);
  await academicFixture(page, { teacherIds });
  await page.route('**/api/v1/reviews/compose*', route => {
    if (!new URL(route.request().url()).searchParams.get('term_id')) return route.fallback();
    return route.fulfill({ json: {
      allowed: true, state: 'ready', requirements: [], identity: 'choice', rule_version: 'fixture',
      terms: [{ id: 'spring', name: 'Spring semester', term_order_key: 1, enrolled: false }],
      teachers: teacherIds.map(id => ({ id, enrolled: false })),
    } });
  });
  await page.goto(`/courses/course?lang=${locale}`);
  const panel = page.getByRole('tabpanel');
  const statistics = page.getByRole('heading', { name: a.stats.title, exact: true });
  const facts = page.locator('aside').filter({ has: page.getByRole('heading', { name: a.subject.facts, exact: true }) });
  await expect(panel).toBeVisible();
  await expect(statistics).toBeVisible();
  const mainColumnWidth = (await panel.boundingBox()).width;
  const open = page.getByRole('main').getByRole('button', { name: a.subject.writeCourse, exact: true });
  await open.click();
  const editor = page.locator('form.editor');
  const rows = editor.locator('.editor-body > .form-row');
  await expect(rows.locator('.row-label')).toHaveText([
    a.editor.term, a.editor.teacher, a.editor.sections.ratings, a.editor.title,
    a.editor.body, a.grade.label, a.assessment.title, a.editor.sections.identity,
  ]);
  await expect(panel).toHaveCount(0);
  await expect(statistics).toHaveCount(0);
  await expect(facts.getByText('Test College', { exact: true })).toBeVisible();
  const formBox = await editor.boundingBox(), factsBox = await facts.boundingBox();
  expect(formBox.width).toBeGreaterThanOrEqual(mainColumnWidth - 1);
  expect(factsBox.y + factsBox.height).toBeLessThanOrEqual(formBox.y + 1);
  await expect(page.locator('html')).toHaveAttribute('dir', locale === 'ar-EG' ? 'rtl' : 'ltr');
  const boxes = await rows.evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().toJSON()));
  for (const [index, box] of boxes.entries()) {
    expect(box.width).toBeGreaterThan(0);
    expect(box.left).toBeGreaterThanOrEqual(0);
    expect(box.right).toBeLessThanOrEqual(page.viewportSize().width + 1);
    if (index) expect(box.top).toBeGreaterThanOrEqual(boxes[index - 1].bottom - 1);
  }
  await expect(editor.getByText(a.editor.teachersPending)).toBeVisible();
  await pick(editor, 'spring');
  const teachers = editor.getByRole('group', { name: a.editor.teacher, exact: true });
  await expect(teachers.getByRole('checkbox')).toHaveCount(12);
  await teachers.getByRole('button', { name: a.editor.moreTeachers, exact: true }).click();
  await expect(teachers.getByRole('checkbox')).toHaveCount(13);
  await expect(teachers.getByText(teacherIds[12], { exact: true })).toBeVisible();
  await editor.getByRole('button', { name: all.common.cancel, exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: all.common.confirm, exact: true }).click();
  await expect(editor).toHaveCount(0);
  await expect(statistics).toBeVisible();
  await expect(panel).toBeVisible();
  await expect(facts).toBeVisible();
});

test('a missing phone at publication preserves the review and links to account settings', async ({ page }, info) => {
  const messages = catalogue(info), a = messages.academic;
  await academicFixture(page);
  await page.route('**/api/v1/reviews', route => route.request().method() === 'POST'
    ? route.fulfill({ status: 403, json: { code: 'forbidden', subcode: 'phone_binding_required' } })
    : route.fallback());
  await page.goto(`http://127.0.0.1:18787/courses/course?lang=${info.project.metadata.locale}`);
  await page.getByRole('main').getByRole('button', { name: a.subject.writeCourse, exact: true }).click();
  const editor = page.locator('form').filter({ has: page.getByRole('heading', { name: a.editor.heading.course, exact: true }) });
  await pick(editor, 'fall');
  for (const name of ['recommendation', 'quality', 'difficulty', 'workload', 'grading']) await editor.locator(`label:has(input[name="rating-${name}"][value="4"])`).click();
  await editor.getByLabel(a.editor.title, { exact: true }).fill('Course review');
  const body = editor.getByLabel(a.editor.body, { exact: true });
  await body.fill('Keep this review.');
  await editor.getByRole('button', { name: a.editor.publish, exact: true }).click();
  await expect(editor.getByRole('alert')).toHaveText(messages.errors.phone_binding_required);
  await expect(editor.getByRole('link', { name: messages.phone.bind })).toHaveAttribute('href', '/me/account');
  await expect(body).toHaveValue('Keep this review.');
});

test('withdrawn is a grade choice of its own and needs no value', async ({ page }, info) => {
  const a = catalogue(info).academic, posts = [];
  await academicFixture(page);
  await page.route('**/api/v1/reviews', (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    posts.push(route.request().postDataJSON());
    return route.fulfill({ json: { id: 'NewRev000002', state: 'published', revision: 1 } });
  });
  await page.goto(`http://127.0.0.1:18787/courses/course?lang=${info.project.metadata.locale}`);
  await page.getByRole('main').getByRole('button', { name: a.subject.writeCourse, exact: true }).click();
  const editor = page.locator('form').filter({ has: page.getByRole('heading', { name: a.editor.heading.course, exact: true }) });
  await pick(editor, 'fall');
  for (const name of ['recommendation', 'quality', 'difficulty', 'workload', 'grading']) await editor.locator(`label:has(input[name="rating-${name}"][value="3"])`).click();
  await editor.getByLabel(a.editor.title, { exact: true }).fill('Dropped it');
  await editor.getByLabel(a.editor.body, { exact: true }).fill('Too much for my schedule.');
  const grades = editor.getByRole('group', { name: a.grade.label, exact: true });
  await grades.getByText(a.grade.scales.five_level, { exact: true }).click();
  await expect(editor.getByRole('button', { name: a.editor.publish, exact: true })).toBeDisabled();
  await grades.getByText(a.grade.scales.withdrawn, { exact: true }).click();
  await expect(editor.getByLabel(a.grade.percentLabel, { exact: true })).toHaveCount(0);
  await editor.getByRole('button', { name: a.editor.publish, exact: true }).click();
  await expect(page.getByText(a.editor.published, { exact: true })).toBeVisible();
  expect(posts[0]).toMatchObject({ term_id: 'fall', teacher_ids: [], grade: { scale: 'withdrawn' } });
});

test('ratings use five-level wording without exact averages and the layout fits the viewport', async ({ page }, info) => {
  const locale = info.project.metadata.locale, a = catalogue(info).academic, errors = watch(page);
  await academicFixture(page);
  await page.goto(`http://127.0.0.1:18787/teachers/teacher-a?lang=${locale}`);
  await expect(page.getByRole('heading', { level: 1, name: 'Teacher A' })).toBeVisible();
  await expect(page.getByText(a.ratings.recommendation.level3, { exact: true }).first()).toBeVisible();
  expect(await page.locator('main').innerText()).not.toMatch(/\b3\.0\b/);
  await page.getByRole('tab', { name: a.subject.mentorReviews, exact: true }).click();
  await expect(page.getByText(a.feed.emptyMentor, { exact: true })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('dir', locale === 'ar-EG' ? 'rtl' : 'ltr');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(errors).toEqual([]);
});

test('publish conditions only appear when the author does not meet them', async ({ page }, info) => {
  const locale = info.project.metadata.locale, a = catalogue(info).academic, errors = watch(page);
  await academicFixture(page);
  const conditions = page.getByRole('region', { name: a.editor.eligibility, exact: true });
  await page.goto(`http://127.0.0.1:18787/courses/course?lang=${locale}`);
  await page.getByRole('main').getByRole('button', { name: a.subject.writeCourse, exact: true }).click();
  const editor = page.locator('form').filter({ has: page.getByRole('heading', { name: a.editor.heading.course, exact: true }) });
  await expect(page.getByText(a.editor.teachersPending)).toBeVisible();
  await expect(conditions).toHaveCount(0);
  await pick(editor, 'spring');
  await expect(page.getByText(a.editor.teachersPending)).toHaveCount(0);
  await expect(conditions).toHaveCount(0);
  await page.route('**/api/v1/reviews/compose*', (route) => route.fulfill({ json: { allowed: false, state: 'forbidden', requirements: [{ key: 'login', state: 'satisfied' }, { key: 'phone_bound', state: 'missing' }], terms: [], teachers: [], identity: 'choice', rule_version: 'fixture' } }));
  await pick(editor, 'fall');
  await expect(conditions).toBeVisible();
  await expect(conditions).toContainText(a.composer.forbidden);
  expect(errors).toEqual([]);
});

test('directory filters sync with URL query, survive reload and come back from a detail page without reloading', async ({ page }, info) => {
  await academicFixture(page);
  const listCalls = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.pathname === '/api/v1/catalog/directory' && url.searchParams.get('kind') === 'course' && url.searchParams.get('limit') !== '1') listCalls.push(url.searchParams.get('department_id'));
  });
  const locale = info.project.metadata.locale;
  await page.goto(`http://127.0.0.1:18787/courses?dept=dept&lang=${locale}`);
  await expect(page.getByRole('link', { name: /Test Course/ }).first()).toBeVisible();
  await expect.poll(() => listCalls.at(-1)).toBe('dept');
  // The filter stays in URL ?query and is never hidden inside history.state.
  expect(new URL(page.url()).searchParams.get('dept')).toBe('dept');
  expect(await page.evaluate(() => history.state?.filters)).toBeUndefined();
  await page.reload();
  await expect.poll(() => listCalls.at(-1)).toBe('dept');
  await expect(page.getByRole('link', { name: /Test Course/ }).first()).toBeVisible();
  // The list stays alive behind the detail page: back shows the same rows at the same place.
  await page.evaluate(() => { document.body.style.minHeight = '3000px'; document.querySelector('.list-page').dataset.kept = 'yes'; window.scrollTo(0, 120); });
  const before = await page.evaluate(() => scrollY);
  expect(before).toBeGreaterThan(0);
  listCalls.length = 0;
  await page.getByRole('link', { name: /Test Course/ }).first().evaluate((link) => link.click());
  await expect(page).toHaveURL(/\/courses\/course/);
  await page.goBack();
  await expect(page.getByRole('link', { name: /Test Course/ }).first()).toBeVisible();
  await expect(page.locator('.list-page')).toHaveAttribute('data-kept', 'yes');
  await expect.poll(() => page.evaluate(() => scrollY)).toBe(before);
  expect(listCalls).toEqual([]);
  expect(new URL(page.url()).searchParams.get('dept')).toBe('dept');
  // The back link on the detail page returns to the same kept list, like the browser button.
  await page.getByRole('link', { name: /Test Course/ }).first().evaluate((link) => link.click());
  await expect(page).toHaveURL(/\/courses\/course/);
  await page.locator('.page-back').click();
  await expect(page).toHaveURL(/\/courses(\?|$)/);
  await expect(page.locator('.list-page')).toHaveAttribute('data-kept', 'yes');
  await expect.poll(() => page.evaluate(() => scrollY)).toBe(before);
  expect(listCalls).toEqual([]);
  // Opened directly, the detail page has no previous page and its back link opens the list.
  await page.goto(`http://127.0.0.1:18787/courses/course?lang=${locale}`);
  await page.locator('.page-back').click();
  await expect(page).toHaveURL(/\/courses(\?|$)/);
  await expect.poll(() => listCalls.length).toBeGreaterThan(0);
});

test('the teacher directory is open and lists teachers from the server', async ({ page }, info) => {
  await academicFixture(page);
  const kinds = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.pathname === '/api/v1/catalog/directory') kinds.push(url.searchParams.get('kind'));
  });
  await page.goto(`http://127.0.0.1:18787/teachers?lang=${info.project.metadata.locale}`);
  await expect(page).toHaveURL(/\/teachers(\?|$)/);
  await expect(page.getByRole('link', { name: /Teacher A/ }).first()).toBeVisible();
  expect(kinds).toContain('teacher');
});

const avatar = (id) => `/api/v1/catalog/objects/${id}/teacher-homepage/photos/${'a'.repeat(64)}/thumbnail`;

test('teacher cards read the homepage thumbnail and retain initials on denial', async ({ page }, info) => {
  await academicFixture(page, { avatars: { 'teacher-a': avatar('teacher-a'), 'teacher-b': avatar('teacher-b') } });
  const jpeg = await page.evaluate(() => document.createElement('canvas').toDataURL('image/jpeg').split(',')[1]);
  const fetched = [];
  await page.route('**/teacher-homepage/photos/**', async route => {
    const path = new URL(route.request().url()).pathname;
    fetched.push(path);
    if (path === avatar('teacher-a')) return route.fulfill({ contentType: 'image/jpeg', body: Buffer.from(jpeg, 'base64') });
    return route.fulfill({ status: 403, json: { code: 'forbidden' } });
  });
  await page.goto(`http://127.0.0.1:18787/teachers?lang=${info.project.metadata.locale}`);
  const first = page.locator('.face').first(), second = page.locator('.face').nth(1);
  await first.scrollIntoViewIfNeeded();
  await expect(first.locator('img')).toBeVisible();
  await expect(first.locator('img')).toHaveAttribute('alt', catalogue(info).teacherHomepage.photo.replace('{name}', 'Teacher A'));
  await second.scrollIntoViewIfNeeded();
  await expect.poll(() => fetched.includes(avatar('teacher-b'))).toBe(true);
  await expect(second).toHaveText('T');
  await expect(second.locator('img')).toHaveCount(0);
  // The compact teacher rows draw the avatar at 36×36; it is not a separate control.
  for (const face of [first, second]) {
    const box = await face.boundingBox();
    expect([box.width, box.height]).toEqual([36, 36]);
  }
  expect(fetched.sort()).toEqual([avatar('teacher-a'), avatar('teacher-b')]);
});

test('offscreen teacher photos wait and at most four thumbnails load together', async ({ page }, info) => {
  const ids = Array.from({ length: 40 }, (_, i) => `faculty-${i}`);
  await academicFixture(page, { teacherIds: ids, avatars: Object.fromEntries(ids.map(id => [id, avatar(id)])) });
  const requested = new Set();
  let active = 0, peak = 0, release;
  const paused = new Promise(resolve => { release = resolve; });
  await page.route('**/teacher-homepage/photos/**', async route => {
    requested.add(new URL(route.request().url()).pathname);
    active++;
    peak = Math.max(peak, active);
    await paused;
    active--;
    await route.fulfill({ status: 404, json: { code: 'not_found' } });
  });
  try {
    await page.goto(`http://127.0.0.1:18787/teachers?lang=${info.project.metadata.locale}`);
    const faces = page.locator('.teacher-row .face');
    await expect(faces).toHaveCount(ids.length);
    await faces.first().scrollIntoViewIfNeeded();
    await expect.poll(() => requested.size).toBeGreaterThan(0);
    expect(requested.has(avatar(ids.at(-1)))).toBe(false);
    for (let i = 1; i <= 6; i++) await faces.nth(i).scrollIntoViewIfNeeded();
    await expect.poll(() => active).toBe(4);
    await faces.last().scrollIntoViewIfNeeded();
    expect(requested.has(avatar(ids.at(-1)))).toBe(false);
    release();
    await expect.poll(() => requested.has(avatar(ids.at(-1)))).toBe(true);
    expect(peak).toBe(4);
  } finally {
    release();
  }
});

test('course and teacher directories keep filters independent across navigation', async ({ page }, info) => {
  await academicFixture(page);
  const b = catalogue(info).browse, calls = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    // The one-row request only supplies department counts; it is not the list.
    if (url.pathname === '/api/v1/catalog/directory' && url.searchParams.get('limit') !== '1') {
      calls.push({ kind: url.searchParams.get('kind'), q: url.searchParams.get('q'), department: url.searchParams.get('department_id') });
    }
  });
  const search = page.getByRole('searchbox');
  const navigate = (route) => page.locator(`a[href="${route}"]:visible`).first().click();
  await page.goto(`http://127.0.0.1:18787/courses?q=Course&dept=dept&lang=${info.project.metadata.locale}`);
  await expect.poll(() => calls.at(-1)).toEqual({ kind: 'course', q: 'Course', department: 'dept' });
  await navigate('/teachers');
  await expect(search).toHaveValue('');
  await expect.poll(() => calls.at(-1)).toEqual({ kind: 'teacher', q: null, department: null });
  await search.fill('Teacher');
  await expect.poll(() => calls.at(-1)).toEqual({ kind: 'teacher', q: 'Teacher', department: null });
  await page.getByRole('combobox', { name: b.offeringDepartment }).click();
  await page.getByRole('option', { name: 'Test College', exact: true }).click();
  await expect.poll(() => calls.at(-1)).toEqual({ kind: 'teacher', q: 'Teacher', department: 'dept' });
  await page.getByRole('button', { name: b.clearAll, exact: true }).click();
  await expect(search).toHaveValue('');
  await expect.poll(() => new URL(page.url()).searchParams.get('q')).toBeNull();
  await expect.poll(() => new URL(page.url()).searchParams.get('dept')).toBeNull();
  await search.fill('Teacher retained');
  await expect.poll(() => calls.at(-1)).toEqual({ kind: 'teacher', q: 'Teacher retained', department: null });
  await navigate('/courses');
  await expect(search).toHaveValue('');
  await expect.poll(() => calls.at(-1)).toEqual({ kind: 'course', q: null, department: null });
  await search.fill('Fresh course');
  await expect.poll(() => calls.at(-1)).toEqual({ kind: 'course', q: 'Fresh course', department: null });
  // The teacher list was kept alive with its own search, so back needs no new request.
  const sent = calls.length;
  await page.goBack();
  await expect(search).toHaveValue('Teacher retained');
  expect(calls.length).toBe(sent);
  await page.goBack();
  await expect(search).toHaveValue('Course');
  await expect.poll(() => new URL(page.url()).searchParams.get('q')).toBe('Course');
  await expect.poll(() => new URL(page.url()).searchParams.get('dept')).toBe('dept');
  // TanStack Query restores cached rows AND cached facets/total for the filtered course view without an extra network read.
  await expect(page.getByRole('combobox', { name: b.offeringDepartment })).toContainText('Test College');
  await expect(page.getByRole('link', { name: 'Test Course', exact: true })).toBeVisible();
  const formattedOne = new Intl.NumberFormat(info.project.metadata.locale).format(1);
  await expect(page.locator('.toolbar')).toContainText(formattedOne);
  expect(calls.length).toBe(sent);
  expect(new URL(page.url()).hash).toBe('');
  expect(new URL(page.url()).searchParams.get('q')).toBe('Course');
});

test('course details keep the original category label and link to the grouped filter', async ({ page }, info) => {
  const categoryGroup = { id: 'combined', name: 'Combined category' };
  await academicFixture(page, { categoryGroup });
  await page.goto('/courses/course?lang=' + info.project.metadata.locale);
  const source = page.locator('#subject-facts').getByRole('link', { name: 'Test Seminar', exact: true });
  await expect(source).toHaveAttribute('href', /[?&]category=combined(?:&|$)/);
  await source.click();
  const tabs = page.getByRole('group', { name: catalogue(info).browse.courseCategory });
  await expect(tabs.getByRole('button', { name: /Combined category/ })).toHaveAttribute('aria-pressed', 'true');
  await expect(tabs.getByRole('button', { name: /Test Seminar/ })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Test Course', exact: true }).first()).toBeVisible();
});

test('the course directory shows category tabs, grouping and a quick view with rating charts', async ({ page }, info) => {
  await academicFixture(page);
  const b = catalogue(info).browse;
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`http://127.0.0.1:18787/courses?lang=${info.project.metadata.locale}`);
  const tabs = page.getByRole('group', { name: b.courseCategory });
  await expect(tabs.getByRole('button', { name: /Test Seminar/ })).toBeVisible();
  await tabs.getByRole('button', { name: /Test Seminar/ }).click();
  await expect(tabs.getByRole('button', { name: /Test Seminar/ })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('group', { name: b.listMode }).getByRole('button', { name: b.byDepartment }).click();
  await expect(page.getByRole('heading', { name: 'Test College' })).toBeVisible();
  // The department reads its own rows after its heading appears.
  await expect(page.getByRole('region', { name: 'Test College' }).getByRole('link', { name: 'Test Course' })).toBeVisible();
  const quick = page.getByRole('button', { name: b.quickViewItem.replace('{p0}', 'Test Course') });
  if (await quick.isVisible()) await quick.click();
  else {
    await page.getByRole('button', { name: b.moreActionsFor.replace('{p0}', 'Test Course') }).click();
    await page.getByRole('menuitem', { name: b.quickView }).click();
  }
  const drawer = page.getByRole('dialog');
  await expect(drawer.getByRole('heading', { name: 'Test Course' })).toBeVisible();
  await expect(drawer.getByRole('img').first()).toBeVisible();
  await expect(drawer.getByRole('heading', { name: b.recommendationDist })).toBeVisible();
  await expect(drawer.getByRole('link', { name: b.viewDetails })).toHaveAttribute('href', '/courses/course');
  expect(errors).toEqual([]);
});

test('the teacher quick view reads the most upvoted course review attributed to the teacher', async ({ page }, info) => {
  await academicFixture(page);
  const b = catalogue(info).browse, reviewQueries = [];
  page.on('request', (request) => { const url = new URL(request.url()); if (url.pathname === '/api/v1/reviews' && url.searchParams.get('sort') === 'upvotes') reviewQueries.push(Object.fromEntries(url.searchParams)); });
  await page.goto(`http://127.0.0.1:18787/teachers?lang=${info.project.metadata.locale}`);
  // Wide screens show a named quick-view icon on the row; phones keep it in the row menu.
  if (info.project.name.startsWith('mobile-')) {
    await page.getByRole('button', { name: b.moreActionsFor.replace('{p0}', 'Teacher A'), exact: true }).click();
    await page.getByRole('menuitem', { name: b.quickView, exact: true }).click();
  } else {
    await page.getByRole('button', { name: b.quickViewItem.replace('{p0}', 'Teacher A'), exact: true }).click();
  }
  await expect(page.getByRole('dialog')).toBeVisible();
  await expect.poll(() => reviewQueries.at(-1)?.kind).toBe('course');
  expect(reviewQueries.at(-1)?.teacher_id).toBe('teacher-a');
});

// A two-page course directory in the shape of GET /catalog/directory, for the list states below.
const directoryObject = (id, kind, name) => ({ id, kind, name, school_id: 'school', credits: null, aliases: [], revision: 1, updated_at: '2026-10-27T00:00:00Z' });
const directoryRow = (id, name, recommendation) => ({ object: directoryObject(id, 'course', name), departments: [directoryObject('dept', 'department', 'Test College')], categories: [directoryObject('seminar', 'category', 'Test Seminar')], review_count: 2, recommendation, dimensions: Array.from({ length: 5 }, () => ({ level: 4, samples: 2, courses: 1 })), heat: 1 });
const directoryPage = (rows, next, total) => ({ items: rows, next, total, facet_total: total, nature_facets: [], category_facets: [{ id: 'seminar', name: 'Test Seminar', count: total, review_count: total }], department_facets: [{ id: 'dept', name: 'Test College', count: total, review_count: total }], generated_at: '2026-11-15T00:00:00Z' });

test('course rows show the recommendation in words and the next page arrives without a button', async ({ page }, info) => {
  const all = catalogue(info), b = all.browse, errors = watch(page);
  let release;
  await academicFixture(page);
  await page.route('**/api/v1/catalog/directory**', async (route) => {
    const query = new URL(route.request().url()).searchParams;
    if (query.get('limit') === '1') return route.fallback();
    if (!query.get('after')) return route.fulfill({ json: directoryPage([directoryRow('a', 'Course A', 'strongly_recommended'), directoryRow('b', 'Course B', 'average')], 'page-2', 3) });
    await new Promise((resolve) => { release = resolve; });
    return route.fulfill({ json: directoryPage([directoryRow('c', 'Course C', 'unrated')], '', 3) });
  });
  await page.goto(`http://127.0.0.1:18787/courses?lang=${info.project.metadata.locale}`);
  const rows = page.locator('main li.line');
  await expect(rows).toHaveCount(2);
  // The level is a word, never a score, and exactly one copy of it is visible in either layout.
  await expect(rows.nth(0).locator('.d-level:visible')).toHaveText(b.levelStrongly);
  await expect(rows.nth(1).locator('.d-level:visible')).toHaveText(b.levelAverage);
  await expect(page.getByRole('main')).not.toContainText(/\d[.,]\d/);
  // The end of the list is already in reach, so the next page loads by itself.
  await expect(page.getByRole('main').getByRole('status').filter({ hasText: all.common.loading })).toBeVisible();
  await expect(page.getByRole('button', { name: all.common.loadMore, exact: true })).toHaveCount(0);
  release();
  await expect(rows).toHaveCount(3);
  // On a phone one line under the name carries the department and the review count (the
  // density plan's choice); inside a college group the category or credits take the department's place.
  if (info.project.name.startsWith('mobile-')) {
    await expect(rows.nth(0).locator('.phone')).toContainText('Test College');
    await expect(rows.nth(0).locator('.phone')).toContainText(b.reviewCount.replace('{p0}', new Intl.NumberFormat(info.project.metadata.locale).format(2)));
  }
  // A course without enough reviews shows no level.
  await expect(rows.nth(2).locator('.d-level:visible')).toHaveCount(0);
  await expect(page.getByRole('main').getByRole('status').filter({ hasText: all.common.loading })).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('each department in the grouped view reads its own rows and shows all of them on request', async ({ page }, info) => {
  const all = catalogue(info), b = all.browse, errors = watch(page), seen = [];
  const number = (value) => new Intl.NumberFormat(info.project.metadata.locale).format(value);
  const departments = [{ id: 'dept', name: 'Test College', count: 7, review_count: 7 }, { id: 'dept-2', name: 'Second College', count: 1, review_count: 0 }];
  await page.addInitScript(() => localStorage.setItem('stuhelper.directory.grouped', '1'));
  await academicFixture(page);
  await page.route('**/api/v1/catalog/directory**', (route) => {
    const query = new URL(route.request().url()).searchParams;
    seen.push(Object.fromEntries(query));
    const department = query.get('department_id');
    const assigned = Array.from({ length: 7 }, (_, i) => directoryRow(`dept-${i}`, `dept course ${i}`, 'recommended'));
    const unassigned = directoryRow('unassigned', 'No department course', 'recommended');
    const rows = department === 'dept' ? assigned : department === 'dept-2' ? [assigned[0]] : [...assigned, unassigned];
    const limit = Number(query.get('limit'));
    // One course belongs to both departments. Another has no department: the facet sum
    // equals the total even though one result cannot appear in either section.
    return route.fulfill({ json: { ...directoryPage(rows.slice(0, limit), rows.length > limit ? 'more' : '', 8), department_facets: departments } });
  });
  await page.goto(`http://127.0.0.1:18787/courses?lang=${info.project.metadata.locale}`);
  const first = page.getByRole('region', { name: 'Test College' });
  const second = page.getByRole('region', { name: 'Second College' });
  await expect(first.locator('li.line')).toHaveCount(5);
  await expect(second.locator('li.line')).toHaveCount(1);
  // A department with no more rows than the preview has nothing to expand, and no list-wide button exists.
  await expect(second.locator('button.more')).toHaveCount(0);
  await expect(page.getByRole('button', { name: all.common.loadMore, exact: true })).toHaveCount(0);
  await first.getByRole('button', { name: b.expandAll.replace('{p0}', number(7)), exact: true }).click();
  await expect(first.locator('li.line')).toHaveCount(7);
  expect(seen.some((q) => q.department_id === 'dept' && q.limit === '100')).toBe(true);
  await first.getByRole('button', { name: b.collapse, exact: true }).click();
  await expect(first.locator('li.line')).toHaveCount(5);
  // One switch expands or collapses every department, overriding each card's own choice.
  const bulk = page.getByRole('group', { name: b.groupDisplay });
  await bulk.getByRole('button', { name: b.expandAllGroups, exact: true }).click();
  await expect(first.locator('li.line')).toHaveCount(7);
  await expect(first.getByRole('button', { name: b.collapse, exact: true })).toBeVisible();
  await bulk.getByRole('button', { name: b.collapseAllGroups, exact: true }).click();
  await expect(first.locator('li.line')).toHaveCount(5);
  await expect(bulk).toBeInViewport();
  await page.getByRole('group', { name: b.listMode }).getByRole('button', { name: b.all, exact: true }).click();
  await expect(page.getByText('No department course', { exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Test College' })).toHaveCount(0);
  await expect(bulk).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('department groups omit missing identities and restart expired pagination', async ({ page }, info) => {
  const facets = [
    { id: 'dept', name: 'Named college', count: 100, review_count: 0 },
    { id: '', name: '', count: 86, review_count: 0 },
  ];
  const requests = [];
  let restarted = false;
  await page.addInitScript(() => localStorage.setItem('stuhelper.directory.grouped', '1'));
  await academicFixture(page);
  await page.route('**/api/v1/catalog/directory**', async (route) => {
    const q = new URL(route.request().url()).searchParams;
    const id = q.get('department_id'), after = q.get('after'), limit = Number(q.get('limit'));
    if (id !== 'dept') {
      return route.fulfill({ json: { ...directoryPage([directoryRow('named', 'Assigned', 'average')], '', 102), department_facets: facets } });
    }
    requests.push([after, limit]);
    if (after === 'expired') {
      restarted = true;
      return route.fulfill({ status: 409, json: { code: 'conflict' } });
    }
    const start = after === 'current' ? 100 : 0;
    const size = start ? 2 : limit;
    const rows = Array.from({ length: size }, (_, i) => ({
      ...directoryRow(`unknown-${start+i}`, `Department course ${start + i}`, 'average'), departments: [directoryObject('dept', 'department', 'Named college')],
    }));
    return route.fulfill({ json: { ...directoryPage(rows, start ? '' : restarted ? 'current' : 'expired', restarted ? 102 : 101), department_facets: facets.slice(0, 1) } });
  });
  await page.goto(`http://127.0.0.1:18787/courses?lang=${info.project.metadata.locale}`);
  const group = page.getByRole('region', { name: 'Named college' });
  await expect(group).toBeVisible();
  await expect(page.locator('.masonry section')).toHaveCount(1);
  await expect(group.locator('li.line')).toHaveCount(5);
  await group.locator('button.more').click();
  await expect(group.locator('li.line')).toHaveCount(102);
  expect(requests).toEqual([[null, 5], [null, 100], ['expired', 100], [null, 100], ['current', 100]]);
  await expect(group.getByText('Assigned', { exact: true })).toHaveCount(0);
});

test('expanding every department reads at most two pages at once and stops when collapsed', async ({ page }, info) => {
  const b = catalogue(info).browse, errors = watch(page);
  const departments = Array.from({ length: 4 }, (_, i) => ({ id: `d${i}`, name: `College ${i}`, count: 250, review_count: 0 }));
  let inFlight = 0, peak = 0, fullPages = 0;
  const held = [];
  await page.addInitScript(() => localStorage.setItem('stuhelper.directory.grouped', '1'));
  await academicFixture(page);
  await page.route('**/api/v1/catalog/directory**', async (route) => {
    const query = new URL(route.request().url()).searchParams;
    const department = query.get('department_id'), limit = Number(query.get('limit')), after = Number(query.get('after') || 0);
    const rows = Array.from({ length: Math.min(limit, 250 - after) }, (_, i) => directoryRow(`${department}-${after + i}`, `${department} course ${after + i}`, 'recommended'));
    const body = { ...directoryPage(rows, after + limit < 250 ? String(after + limit) : '', 1000), department_facets: departments };
    if (limit !== 100) return route.fulfill({ json: body });
    fullPages += 1; inFlight += 1; peak = Math.max(peak, inFlight);
    await new Promise((resolve) => held.push(resolve));
    inFlight -= 1;
    return route.fulfill({ json: body }).catch(() => undefined);
  });
  await page.goto(`http://127.0.0.1:18787/courses?lang=${info.project.metadata.locale}`);
  for (const d of departments) await expect(page.getByRole('region', { name: d.name }).locator('li.line')).toHaveCount(5);
  const bulk = page.getByRole('group', { name: b.groupDisplay });
  await bulk.getByRole('button', { name: b.expandAllGroups, exact: true }).click();
  await expect.poll(() => fullPages).toBe(2);
  // Release one page at a time: the queue never lets more than two run together.
  for (let i = 0; i < 4; i++) {
    held.shift()();
    await expect.poll(() => fullPages).toBe(i + 3);
  }
  expect(peak).toBeLessThanOrEqual(2);
  await bulk.getByRole('button', { name: b.collapseAllGroups, exact: true }).click();
  const sent = fullPages;
  while (held.length) held.shift()();
  await expect.poll(() => inFlight).toBe(0);
  await page.waitForLoadState('networkidle');
  expect(fullPages).toBe(sent);
  for (const d of departments) await expect(page.getByRole('region', { name: d.name }).locator('li.line')).toHaveCount(5);
  expect(errors).toEqual([]);
});

test('departments fill the shortest column, and expanding one moves only the cards below it', async ({ page }, info) => {
  const errors = watch(page);
  const counts = [12, 1, 1, 1, 1, 1];
  const departments = counts.map((count, i) => ({ id: `d${i}`, name: `College ${i}`, count, review_count: 0 }));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() => localStorage.setItem('stuhelper.directory.grouped', '1'));
  await academicFixture(page);
  await page.route('**/api/v1/catalog/directory**', async (route) => {
    const query = new URL(route.request().url()).searchParams;
    const department = query.get('department_id'), limit = Number(query.get('limit')), after = Number(query.get('after') || 0);
    const total = department ? counts[Number(department.slice(1))] : 18;
    const rows = Array.from({ length: Math.min(limit, total - after) }, (_, i) => directoryRow(`${department}-${after + i}`, `${department} course ${after + i}`, 'recommended'));
    return route.fulfill({ json: { ...directoryPage(rows, after + limit < total ? String(after + limit) : '', total), department_facets: departments } });
  });
  await page.goto(`http://127.0.0.1:18787/courses?lang=${info.project.metadata.locale}`);
  const columns = page.locator('main .masonry-column');
  await expect(columns).toHaveCount(3);
  // The tall first department fills its column, so the short ones go to the other two columns.
  await expect(columns.nth(0).getByRole('region')).toHaveCount(1);
  await expect(columns.nth(1).getByRole('region')).toHaveCount(3);
  for (const d of departments) await expect(page.getByRole('region', { name: d.name }).locator('li.line')).toHaveCount(Math.min(d.count, 5));
  const below = columns.nth(1).getByRole('region').last();
  const across = columns.nth(2).getByRole('region').first();
  // Positions inside the masonry, so scrolling or the toolbar above does not count as movement.
  const top = (locator) => locator.evaluate((element) => Math.round(element.getBoundingClientRect().top - element.closest('.masonry').getBoundingClientRect().top));
  // Row details such as saved state arrive after the rows; measure once the page has settled.
  await page.waitForLoadState('networkidle');
  await page.locator('main .masonry').evaluate(async (grid) => {
    await document.fonts.ready;
    await Promise.all(grid.getAnimations({ subtree: true }).filter(a => Number.isFinite(a.effect?.getTiming().iterations)).map(a => a.finished.catch(() => {})));
  });
  const [belowBefore, acrossBefore] = [await top(below), await top(across)];
  await page.getByRole('region', { name: 'College 0' }).locator('button.more').click();
  await expect(page.getByRole('region', { name: 'College 0' }).locator('li.line')).toHaveCount(12);
  await page.waitForLoadState('networkidle');
  // The expanded card is alone in its column; cards in the other columns keep their places.
  expect(await top(across)).toBe(acrossBefore);
  expect(await top(below)).toBe(belowBefore);
  // A card under the expanded one in the same column would move down; here the tall card is alone.
  await expect(columns.nth(0).getByRole('region')).toHaveCount(1);
  expect(errors).toEqual([]);
});

test('a long department list opens with a search field, filters as you type and applies the choice', async ({ page }, info) => {
  const all = catalogue(info), errors = watch(page);
  const departments = Array.from({ length: 14 }, (_, i) => ({ id: `d${i}`, name: i === 9 ? 'Aerospace School' : `College ${i}`, count: 1, review_count: 0 }));
  const asked = [];
  await academicFixture(page);
  await page.route('**/api/v1/catalog/directory**', async (route) => {
    const query = new URL(route.request().url()).searchParams;
    asked.push(query.get('department_id'));
    return route.fulfill({ json: { ...directoryPage([directoryRow('a', 'Course A', 'recommended')], '', 1), department_facets: departments } });
  });
  await page.goto(`http://127.0.0.1:18787/courses?lang=${info.project.metadata.locale}`);
  await page.getByRole('combobox', { name: all.browse.offeringDepartment }).click();
  const search = page.getByRole('textbox', { name: all.common.searchOptions });
  await expect(search).toBeFocused();
  await search.fill('aero space');
  const options = page.getByRole('option');
  await expect(options).toHaveText(['Aerospace School']);
  await search.fill('nothing like this');
  await expect(page.getByText(all.common.noOptionMatch)).toBeVisible();
  await search.fill('aero');
  await search.press('ArrowDown');
  await search.press('Enter');
  await expect(page.getByRole('combobox', { name: all.browse.offeringDepartment })).toHaveText('Aerospace School');
  await expect.poll(() => asked.includes('d9')).toBe(true);
  expect(errors).toEqual([]);
});

test('a new search keeps the previous rows until the result arrives and clears them when it fails', async ({ page }, info) => {
  const all = catalogue(info), errors = watch(page);
  let release, outcome = 'ok';
  await academicFixture(page);
  await page.route('**/api/v1/catalog/directory**', async (route) => {
    const query = new URL(route.request().url()).searchParams;
    if (query.get('limit') === '1') return route.fallback();
    if (!query.get('q')) return route.fulfill({ json: directoryPage([directoryRow('a', 'Course A', 'recommended')], '', 1) });
    await new Promise((resolve) => { release = resolve; });
    return outcome === 'ok' ? route.fulfill({ json: directoryPage([directoryRow('b', 'Course B', 'recommended')], '', 1) }) : route.fulfill({ status: 503, json: { code: 'unavailable' } });
  });
  await page.goto(`http://127.0.0.1:18787/courses?lang=${info.project.metadata.locale}`);
  const list = page.locator('main .sections');
  await expect(page.getByRole('main').getByRole('link', { name: 'Course A', exact: true })).toBeVisible();
  await page.getByRole('searchbox').fill('B');
  // While the request is open the old row stays, marked busy; no placeholder replaces the list.
  await expect(list).toHaveAttribute('aria-busy', 'true');
  await expect(page.getByRole('main').getByRole('link', { name: 'Course A', exact: true })).toBeVisible();
  await expect(page.locator('main .skeleton')).toHaveCount(0);
  await expect.poll(() => typeof release).toBe('function');
  release();
  await expect(page.getByRole('main').getByRole('link', { name: 'Course B', exact: true })).toBeVisible();
  await expect(page.getByRole('main').getByRole('link', { name: 'Course A', exact: true })).toHaveCount(0);
  await expect(page.locator('main .sections')).not.toHaveAttribute('aria-busy', 'true');
  // A failed search must not leave rows the server did not confirm.
  outcome = 'fail';
  release = undefined;
  await page.getByRole('searchbox').fill('C');
  await expect.poll(() => typeof release).toBe('function');
  release();
  await expect(page.getByRole('main').getByRole('alert')).toBeVisible();
  await expect(page.locator('main a[href^="/courses/"]')).toHaveCount(0);
  await expect(page.getByRole('button', { name: all.academic.directory.reloadCourses, exact: true })).toBeVisible();
  expect(errors).toEqual([]);
});

test('the quick view names the course at once, gives a verdict in words and retries a failed overview', async ({ page }, info) => {
  const all = catalogue(info), b = all.browse, errors = watch(page);
  let summaries = 0, held, healthy = false;
  await academicFixture(page);
  await page.route('**/api/v1/catalog/objects/course/summary', async (route) => {
    summaries += 1;
    if (healthy) return route.fallback();
    await new Promise((resolve) => { held = resolve; });
    return route.fulfill({ status: 503, json: { code: 'unavailable' } });
  });
  await page.goto(`http://127.0.0.1:18787/courses?lang=${info.project.metadata.locale}`);
  await expect(page.locator('main li.line')).toHaveCount(1);
  // The directory publishes a four-band recommendation; the detailed fixture has level 3.
  await expect(page.locator('main li.line .d-level:visible')).toHaveText(b.levelRecommended);
  const quick = page.getByRole('button', { name: b.quickViewItem.replace('{p0}', 'Test Course') });
  if (await quick.isVisible()) await quick.click();
  else {
    await page.getByRole('button', { name: b.moreActionsFor.replace('{p0}', 'Test Course') }).click();
    await page.getByRole('menuitem', { name: b.quickView }).click();
  }
  const drawer = page.getByRole('dialog');
  // The heading comes from the row, before the overview request has answered.
  await expect(drawer.getByRole('heading', { name: 'Test Course' })).toBeVisible();
  expect(summaries).toBe(1);
  // Ratings load on their own: the verdict names the level in words for every dimension.
  const verdict = drawer.getByRole('region', { name: b.recommendation, exact: true });
  await expect(verdict.locator('.d-level').first()).toHaveText(b.levelAverage);
  await expect(verdict.locator('.d-level')).toHaveCount(5);
  await expect(drawer.locator('.radar').getByRole('img', { name: `${b.recommendation} ${b.levelAverage}` })).toBeVisible();
  const termLevel = b.termLevel.replace('{term}', 'Fall semester').replace('{level}', b.levelAverage);
  await expect(drawer.locator('.trend circle title')).toHaveText(termLevel);
  await expect(verdict).not.toContainText(/\d[.,]\d/);
  held();
  await expect(drawer.getByRole('alert')).toContainText(b.quickViewUnavailable);
  await expect(drawer.getByRole('heading', { name: 'Test Course' })).toBeVisible();
  healthy = true;
  await drawer.getByRole('alert').getByRole('button', { name: all.common.retry, exact: true }).click();
  await expect(drawer.getByRole('alert')).toHaveCount(0);
  await expect(drawer.getByRole('link', { name: b.viewDetails })).toHaveAttribute('href', '/courses/course');
  // On a phone the drawer is a sheet attached to the bottom edge; on a wide screen it is a side panel.
  const box = await drawer.boundingBox(), viewport = page.viewportSize();
  expect(Math.round(box.y + box.height)).toBe(viewport.height);
  if (viewport.width <= 640) expect(box.y).toBeGreaterThan(0);
  else expect(box.y).toBe(0);
  await page.keyboard.press('Escape');
  await expect(drawer).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('the editor names what is still missing and keeps plain field names beside the counters', async ({ page }, info) => {
  const locale = info.project.metadata.locale, a = catalogue(info).academic, errors = watch(page);
  const number = (value) => new Intl.NumberFormat(locale).format(value);
  const list = (items) => new Intl.ListFormat(locale, { style: 'long', type: 'conjunction' }).format(items);
  const ratings = (done) => a.editor.ratingsDone.replace('{done}', number(done)).replace('{total}', number(5));
  const missing = (items) => a.editor.missing.replace('{items}', list(items));
  await academicFixture(page);
  await page.goto(`http://127.0.0.1:18787/courses/course?lang=${locale}`);
  await page.getByRole('main').getByRole('button', { name: a.subject.writeCourse, exact: true }).click();
  const editor = page.locator('form').filter({ has: page.getByRole('heading', { name: a.editor.heading.course, exact: true }) });
  const publish = editor.getByRole('button', { name: a.editor.publish, exact: true });
  await expect(editor.getByText(missing([a.editor.term, ratings(0), a.editor.title, a.editor.body]), { exact: true })).toBeVisible();
  await expect(publish).toBeDisabled();
  // A new course review starts from the editable template, which alone does not count as text.
  await expect(editor.getByLabel(a.editor.body, { exact: true })).toHaveValue(a.editor.courseTemplate);
  await expect(editor.getByLabel(a.editor.title, { exact: true })).toHaveAttribute('placeholder', a.editor.titlePlaceholder);
  await expect(editor.getByText(a.editor.courseTemplateHint)).toContainText(a.editor.courseWritingTip);
  await pick(editor, 'spring');
  for (const name of ['recommendation', 'quality']) await editor.locator(`label:has(input[name="rating-${name}"][value="4"])`).click();
  await expect(editor.getByText(missing([ratings(2), a.editor.title, a.editor.body]), { exact: true })).toBeVisible();
  for (const name of ['difficulty', 'workload', 'grading']) await editor.locator(`label:has(input[name="rating-${name}"][value="3"])`).click();
  // The counters are not part of the labels, so both fields are still found by their plain names.
  await editor.getByLabel(a.editor.title, { exact: true }).fill('Clear title');
  await expect(editor.getByText(missing([a.editor.body]), { exact: true })).toBeVisible();
  await expect(editor.getByText(`${number(11)} / ${number(200)}`, { exact: true })).toBeVisible();
  await editor.getByLabel(a.editor.body, { exact: true }).fill('Useful text.');
  await expect(editor.getByText(a.editor.missing.split('{items}')[0].trim(), { exact: false })).toHaveCount(0);
  await expect(publish).toBeEnabled();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(errors).toEqual([]);
});

test('without school data authorization a course review lists the public teachers, allows none and explains the unknown status', async ({ page }, info) => {
  const a = catalogue(info).academic, errors = watch(page);
  await academicFixture(page);
  await page.route('**/api/v1/verification/me/school-data', (route) => route.fulfill({ json: { state: 'inactive' } }));
  await page.route('**/api/v1/reviews/compose*', (route) => {
    const term = new URL(route.request().url()).searchParams.get('term_id');
    return route.fulfill({ json: { allowed: !!term, state: term ? 'ready' : 'choose_term', requirements: [{ key: 'login', state: 'satisfied' }], terms: [{ id: 'spring', name: 'Spring semester', term_order_key: 2, enrolled: false }, { id: 'fall', name: 'Fall semester', term_order_key: 1, enrolled: false }], teachers: term ? [{ id: 'teacher-a', enrolled: false }, { id: 'teacher-b', enrolled: false }] : [], identity: 'choice', rule_version: 'fixture' } });
  });
  await page.goto(`http://127.0.0.1:18787/courses/course?lang=${info.project.metadata.locale}`);
  await page.getByRole('main').getByRole('button', { name: a.subject.writeCourse, exact: true }).click();
  const editor = page.locator('form').filter({ has: page.getByRole('heading', { name: a.editor.heading.course, exact: true }) });
  await pick(editor, 'spring');
  await expect(editor.getByText('Teacher A', { exact: true })).toBeVisible();
  await expect(editor.getByText('Teacher B', { exact: true })).toBeVisible();
  // Without authorization nothing is marked as the author's own enrollment.
  await expect(editor.locator('label.marked')).toHaveCount(0);
  await expect(editor.getByText(a.editor.enrolledLegend)).toHaveCount(0);
  await expect(editor.getByText(a.editor.enrollmentInactive, { exact: true })).toBeVisible();
  await expect(editor.locator('.enrollment').filter({ hasText: a.enrollmentStatus.label.unknown })).toBeVisible();
  await expect(editor.getByRole('link', { name: a.editor.enrollmentSetup, exact: true })).toHaveAttribute('href', '/me/verification/school-data');
  for (const name of ['recommendation', 'quality', 'difficulty', 'workload', 'grading']) await editor.locator(`label:has(input[name="rating-${name}"][value="4"])`).click();
  await editor.getByLabel(a.editor.title, { exact: true }).fill('Clear title');
  await editor.getByLabel(a.editor.body, { exact: true }).fill('Useful text.');
  // No teacher is required: an unspecified teacher can be published.
  await expect(editor.getByRole('button', { name: a.editor.publish, exact: true })).toBeEnabled();
  expect(errors).toEqual([]);
});

test('the review editor names the authorized term, also after rechecks have stopped', async ({ page }, info) => {
  const all = catalogue(info), a = all.academic, sd = all.verification.schoolData, locale = info.project.metadata.locale;
  const term = sd.term.replace('{year}', new Intl.NumberFormat(locale, { useGrouping: false }).format(2026)).replace('{season}', sd.seasons.autumn);
  await academicFixture(page);
  let authorization = { state: 'active', verified_at: '2026-11-26T00:00:00Z', authorized_through: { id: 'fall', year: 2026, season: 'autumn' } };
  await page.route('**/api/v1/verification/me/school-data', (route) => route.fulfill({ json: authorization }));
  await page.goto(`http://127.0.0.1:18787/courses/course?lang=${locale}`);
  await page.getByRole('main').getByRole('button', { name: a.subject.writeCourse, exact: true }).click();
  const editor = page.locator('form').filter({ has: page.getByRole('heading', { name: a.editor.heading.course, exact: true }) });
  await expect(editor.getByText(a.editor.enrollmentActiveThrough.replace('{term}', term), { exact: true })).toBeVisible();
  await page.getByRole('button', { name: a.editor.cancel ?? all.common.cancel, exact: true }).click().catch(() => undefined);
  authorization = { ...authorization, state: 'historical' };
  await page.reload();
  await page.getByRole('main').getByRole('button', { name: a.subject.writeCourse, exact: true }).click();
  await expect(editor.getByText(a.editor.enrollmentHistorical.replace('{term}', term), { exact: true })).toBeVisible();
  await expect(editor.getByRole('link', { name: a.editor.enrollmentReopen, exact: true })).toHaveAttribute('href', '/me/verification/school-data');
});

test('course review cards show the enrollment status captured at publication', async ({ page }, info) => {
  const a = catalogue(info).academic;
  await academicFixture(page);
  await page.route('**/api/v1/reviews?*', async (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get('kind') !== 'course') return route.fallback();
    const review = (name, status) => ({ id: `Card${name.padEnd(8, '0')}`, root_id: `Card${name.padEnd(8, '0')}`, kind: 'course', school_id: 'school', target_id: 'course', term_id: 'fall', title: `Review ${name}`, body: 'Useful course content.', ratings: [3, 3, 3, 3, 3], author: { anonymous: true, handle: 'anonymous' }, revision: 1, published_at: '2026-10-27T00:00:00Z', upvotes: 0, downvotes: 0, my_vote: 0, mine: false, state: 'published', can_edit: false, enrollment_status: status });
    return route.fulfill({ json: { items: [
      { ...review('one', 'enrolled'), teacher_ids: ['teacher-a', 'teacher-b'], grade: { scale: 'percent', value: 92 } },
      { ...review('two', 'not_enrolled'), teacher_ids: [], grade: { scale: 'withdrawn' } },
      { ...review('three', 'unknown'), teacher_ids: ['teacher-b'], grade: { scale: 'five_level', value: 'good' } },
    ], next: '' } });
  });
  await page.goto(`http://127.0.0.1:18787/courses/course?lang=${info.project.metadata.locale}`);
  // Each card names every chosen teacher and shows the grade as entered.
  const card = (id) => page.locator('article').filter({ has: page.getByRole('link', { name: `Review ${id}`, exact: true }) });
  const format = (value) => new Intl.NumberFormat(info.project.metadata.locale).format(value);
  await expect(card('one')).toContainText(a.grade.display.replace('{value}', format(92)));
  await expect(card('one')).toContainText(new Intl.ListFormat(info.project.metadata.locale, { style: 'long', type: 'conjunction' }).format(['Teacher A', 'Teacher B']));
  await expect(card('two')).toContainText(a.grade.withdrawnDisplay);
  await expect(card('two')).toContainText(a.review.noTeacher);
  await expect(card('three')).toContainText(a.grade.display.replace('{value}', a.grade.five.good));
  const tones = { enrolled: 'tag-success', not_enrolled: 'tag-danger', unknown: 'tag-warning' };
  for (const [status, tone] of Object.entries(tones)) {
    // Labels can contain each other (for example Arabic "enrolled" inside "not enrolled"), so the hint identifies the badge.
    const badge = page.locator(`.enrollment[title="${a.enrollmentStatus.hint[status]}"]`);
    await expect(badge).toHaveCount(1);
    await expect(badge).toHaveClass(new RegExp(tone));
    await expect(badge).toContainText(a.enrollmentStatus.label[status]);
  }
});

test('review cards show replies from the list without asking for replies one by one', async ({ page }, info) => {
  await academicFixture(page);
  const reviewQueries = [];
  await page.route('**/api/v1/reviews?*', async (route) => {
    const url = new URL(route.request().url());
    reviewQueries.push(Object.fromEntries(url.searchParams));
    if (url.searchParams.get('kind') !== 'course') return route.fallback();
    const reply = { id: 'Rp4n8Z0cWq6T', root_id: reviewId, parent_id: reviewId, kind: 'reply', school_id: 'school', target_id: 'course', title: '', body: 'Preview reply body', ratings: [0, 0, 0, 0, 0], author: { anonymous: true, handle: 'anonymous' }, revision: 1, published_at: '2026-10-28T00:00:00Z', upvotes: 0, downvotes: 0, my_vote: 0, mine: false, state: 'published', can_edit: false };
    const review = { id: reviewId, root_id: reviewId, kind: 'course', school_id: 'school', target_id: 'course', term_id: 'fall', title: 'A student review', body: 'Useful course content.', ratings: [3, 3, 3, 3, 3], author: { anonymous: true, handle: 'anonymous' }, revision: 1, published_at: '2026-10-27T00:00:00Z', upvotes: 0, downvotes: 0, my_vote: 0, mine: false, state: 'published', can_edit: false, reply_count: 1, reply_preview: [reply] };
    return route.fulfill({ json: { items: [review], next: '' } });
  });
  await page.goto(`http://127.0.0.1:18787/courses/course?lang=${info.project.metadata.locale}`);
  await expect(page.getByText('Preview reply body')).toBeVisible();
  expect(reviewQueries.some((q) => q.kind === 'course' && q.include_reply_preview === 'true')).toBe(true);
  expect(reviewQueries.filter((q) => q.kind === 'reply')).toEqual([]);
});

test('course and teacher pages show no teaching classes and old class links lead to the directory', async ({ page }, info) => {
  const all = catalogue(info), errors = watch(page), seen = [];
  await academicFixture(page);
  page.on('request', (request) => { const url = new URL(request.url()); if (url.pathname === '/api/v1/catalog/objects') seen.push(url.searchParams.get('kind')); });
  await page.goto(`http://127.0.0.1:18787/courses/course?lang=${info.project.metadata.locale}`);
  const sections = page.getByRole('tablist', { name: all.academic.subject.sections });
  await expect(sections.getByRole('tab', { name: all.academic.subject.teachers, exact: true })).toBeVisible();
  await expect(sections.getByRole('tab', { name: all.academic.offerings.title, exact: true })).toHaveCount(0);
  await sections.getByRole('tab', { name: all.academic.subject.teachers, exact: true }).click();
  await expect(page.getByRole('link', { name: 'Teacher A' })).toBeVisible();
  for (const path of ['/classes/class-one', '/offerings/offering-fall']) {
    await page.goto(`http://127.0.0.1:18787${path}?lang=${info.project.metadata.locale}`);
    await expect(page).toHaveURL(/\/courses(\?|$)/);
  }
  expect(seen.filter((kind) => ['term_course', 'class', 'schedule', 'assignment'].includes(kind ?? ''))).toEqual([]);
  expect(errors).toEqual([]);
});

test('a course shows its English name and former codes, and an old course code opens the current course', async ({ page }, info) => {
  const all = catalogue(info), s = all.academic.subject, errors = watch(page);
  await academicFixture(page, { course: { english_name: 'Synthetic Course', former_codes: ['OLD101'], former_names: ['Old Course'], hours: 32, aliases: ['Synthetic Course'] } });
  await page.goto(`http://127.0.0.1:18787/courses/OLD101?lang=${info.project.metadata.locale}`);
  await expect(page).toHaveURL(/\/courses\/course(\?|$)/);
  await expect(page.getByRole('heading', { name: 'Test Course', level: 1 })).toBeVisible();
  const facts = page.locator('dl.facts');
  await expect(facts.getByText(s.englishName, { exact: true })).toBeVisible();
  await expect(facts.getByText('Synthetic Course', { exact: true })).toBeVisible();
  await expect(facts.getByText('OLD101', { exact: true })).toBeVisible();
  await expect(facts.getByText('Old Course', { exact: true })).toBeVisible();
  // The English name is no longer listed again as an alias of the course.
  await expect(facts.getByText(s.aliases, { exact: true })).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('course page defaults to upvotes, shows term ratings, and my reviews opens pending courses prefilled', async ({ page }, info) => {
  const locale = info.project.metadata.locale, all = catalogue(info), a = all.academic, errors = watch(page), sorts = [];
  await academicFixture(page);
  await page.route('**/api/v1/reviews?*', (route) => {
    const q = new URL(route.request().url()).searchParams;
    if (q.get('kind') === 'course') sorts.push(q.get('sort'));
    return route.fallback();
  });
  await page.route('**/api/v1/reviews/me/overview', (route) => route.fulfill({ json: {
    review_count: 1,
    draft_count: 0,
    pending_courses: {
      state: 'available',
      reason: '',
      count: 2,
      items: [
        { course_id: 'course', course_name: 'Test Course', term_id: 'spring', term_name: 'Spring semester' },
      ],
    },
  } }));
  await page.goto(`http://127.0.0.1:18787/courses/course?lang=${locale}`);
  await expect.poll(() => sorts.at(0)).toBe('upvotes');
  await expect(page.locator('.stats .term-grid')).toContainText('Fall semester');
  await expect(page.locator('.stats .term-grid .band-bar')).toHaveCount(5);
  await page.getByRole('combobox', { name: a.feed.sort }).click();
  await page.getByRole('option', { name: a.feed.newest, exact: true }).click();
  await expect.poll(() => sorts.at(-1)).toBe('newest');

  await page.goto(`http://127.0.0.1:18787/me/reviews?lang=${locale}`);
  const pendingRegion = page.getByRole('region', { name: all.me.pendingCoursesTitle, exact: true });
  await expect(pendingRegion.getByRole('link', { name: 'Test Course', exact: true })).toBeVisible();
  await pendingRegion.getByRole('button', { name: all.me.writePendingReview, exact: true }).click();
  const editor = page.locator('form').filter({ has: page.getByRole('heading', { name: a.editor.heading.course, exact: true }) });
  await expect(editor.locator('input[value="spring"]')).toBeChecked();
  await expect(editor.getByText('Teacher B', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(errors).toEqual([]);
});

test('verified not-found links back to campus and fresh review edit window counts down to request actions', async ({ page }, info) => {
  const all = catalogue(info);
  const r = all.academic.review;
  await page.clock.install({ time: new Date('2026-11-18T09:00:00Z') });
  await page.clock.pauseAt(new Date('2026-11-18T10:00:10Z'));
  await academicFixture(page);
  await page.goto(`http://127.0.0.1:18787/no-such-campus-page?lang=${info.project.metadata.locale}`);
  await expect(page.getByRole('link', { name: all.notFound.home, exact: true })).toHaveAttribute('href', '/campus');

  const freshReview = {
    id: 'Fr3shRev0001',
    root_id: 'Fr3shRev0001',
    kind: 'course',
    school_id: 'school',
    target_id: 'course',
    term_id: 'fall',
    title: 'Fresh review',
    body: 'Published ten seconds ago.',
    ratings: [4, 4, 3, 3, 4],
    author: { anonymous: true, handle: 'author' },
    revision: 1,
    published_at: '2026-11-18T10:00:00Z',
    upvotes: 0,
    downvotes: 0,
    my_vote: 0,
    mine: true,
    state: 'published',
    can_edit: true,
  };
  let permissionReads = 0;
  await page.route('**/api/v1/reviews/me/entries/Fr3shRev0001{,?*}', route => {
    permissionReads++;
    return route.fulfill({ json: { ...freshReview, can_edit: permissionReads === 1 } });
  });
  await page.route('**/api/v1/reviews?**', (route) => route.fulfill({ json: { items: [freshReview], next: '' } }));
  await page.goto(`http://127.0.0.1:18787/courses/course?lang=${info.project.metadata.locale}`);
  await expect(page.getByRole('button', { name: r.withdraw, exact: true })).toBeVisible();
  await expect(page.getByText(r.editWindowRemaining.replace('{time}', '4:50'), { exact: true })).toBeVisible();
  await page.clock.fastForward('05:00');
  await expect.poll(() => permissionReads).toBe(1);
  await expect(page.getByRole('button', { name: r.withdraw, exact: true })).toBeVisible();
  await page.clock.fastForward('00:31');
  await expect.poll(() => permissionReads).toBe(2);
  await expect(page.getByRole('button', { name: r.withdraw, exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: r.requestEdit, exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: r.requestDelete, exact: true })).toBeVisible();
});

test('a nature filter in URL query reaches the directory and keeps history state clean', async ({ page }, info) => {
  const seen = [];
  await academicFixture(page);
  page.on('request', req => {
    const url = new URL(req.url());
    if (url.pathname === '/api/v1/catalog/directory') seen.push(url.searchParams.get('nature_id'));
  });
  await page.goto(`http://127.0.0.1:18787/courses?nature=optional&lang=${info.project.metadata.locale}`);
  await expect.poll(() => seen).toContain('optional');
  expect(new URL(page.url()).searchParams.get('nature')).toBe('optional');
  expect(await page.evaluate(() => history.state?.filters)).toBeUndefined();
  expect(new URL(page.url()).hash).toBe('');
});

test('reporting a review needs a violation type and sends it with the report', async ({ page }, info) => {
  const locale = info.project.metadata.locale, all = catalogue(info), a = all.academic, posts = [];
  await academicFixture(page);
  await page.route('**/api/v1/moderation/tasks', (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    posts.push(route.request().postDataJSON());
    return route.fulfill({ json: { id: 'task', object_id: reviewId, kind: 'report', state: 'waiting', can_appeal: false, created_at: '2026-11-22T00:00:00Z', revision: 1 } });
  });
  await page.goto(`http://127.0.0.1:18787/reviews/${reviewId}?lang=${locale}`);
  await page.getByRole('button', { name: a.review.report, exact: true }).first().click();
  const reason = page.getByLabel(a.review.reason, { exact: true });
  const submit = page.getByRole('button', { name: all.common.submit, exact: true });
  await reason.fill('Contains a phone number');
  await expect(submit).toBeDisabled();
  const field = page.getByRole('button', { name: all.violation.label, exact: true });
  await field.press('Enter');
  const picker = page.getByRole('dialog', { name: all.violation.pick, exact: true });
  await expect(picker).toHaveCSS('direction', locale === 'ar-EG' ? 'rtl' : 'ltr');
  await expect(picker.getByRole('heading', { level: 3 })).toHaveText(Object.values(all.violation.groups));
  await expect(picker.getByRole('listitem')).toHaveCount(24);
  for (const { name, hint } of Object.values(all.violation.categories)) {
    await expect(picker.getByRole('button', { name, exact: true })).toHaveAccessibleDescription(hint);
  }
  await picker.getByRole('button', { name: all.violation.categories.privacy_leak.name, exact: true }).press('Enter');
  await expect(picker).toHaveCount(0);
  await expect(field).toBeFocused();
  const atLimit = '😀'.repeat(2000);
  const overLimit = atLimit + '😀';
  const number = new Intl.NumberFormat(locale);
  await reason.fill(overLimit);
  expect((await reason.inputValue()) === overLimit).toBe(true);
  await expect(reason).toHaveAttribute('aria-invalid', 'true');
  await expect(reason).toHaveAccessibleDescription(`${number.format(2001)} / ${number.format(2000)}`);
  await expect(submit).toBeDisabled();
  await reason.evaluate((field) => field.form.requestSubmit());
  expect(posts).toHaveLength(0);

  await reason.fill(atLimit);
  await expect(reason).toHaveAccessibleDescription(`${number.format(2000)} / ${number.format(2000)}`);
  await expect(submit).toBeEnabled();
  await submit.click();
  await expect.poll(() => posts.length).toBe(1);
  expect(posts[0]).toMatchObject({ object_id: reviewId, kind: 'report', category: 'privacy_leak' });
  expect(posts[0].reason === atLimit).toBe(true);
});

test('a follow-up attempted inside the five-minute window explains when it opens', async ({ page }, info) => {
  const locale = info.project.metadata.locale, all = catalogue(info);
  const retryAt = '2030-01-01T00:05:54Z';
  await academicFixture(page);
  await page.route(`**/api/v1/reviews/${reviewId}/actions`, (route) => route.fulfill({ status: 409, json: { code: 'conflict', subcode: 'append_window_not_open', field: 'action', retry_at: retryAt } }));
  await page.route(`**/api/v1/reviews/me/entries/${reviewId}**`, (route) => route.fulfill({ status: 404, json: { code: 'not_found' } }));
  await page.route(new RegExp(`/api/v1/reviews/${reviewId}(\\?.*)?$`), (route) => route.fulfill({ json: { id: reviewId, root_id: reviewId, kind: 'course', school_id: 'school', target_id: 'course', term_id: 'fall', title: 'Mine', body: 'Body', ratings: [3, 3, 3, 3, 3], author: { anonymous: true, handle: 'author' }, revision: 1, published_at: '2026-10-27T00:00:00Z', upvotes: 0, downvotes: 0, my_vote: 0, mine: true, state: 'published', can_edit: false } }));
  await page.goto(`http://127.0.0.1:18787/reviews/${reviewId}?lang=${locale}`);
  await page.getByLabel(all.academic.followUp).fill('More notes');
  await page.getByRole('button', { name: all.academic.submitFollowUp, exact: true }).click();
  const time = await page.evaluate(({ locale, retryAt }) => new Intl.DateTimeFormat(locale, {
    calendar: 'gregory', timeZone: 'Asia/Shanghai', dateStyle: 'medium', timeStyle: 'medium',
  }).format(new Date(retryAt)), { locale, retryAt });
  const reopening = page.getByText(all.academic.followUpOpensAt.replace('{time}', time), { exact: true });
  await expect(page.getByRole('status').and(reopening)).toBeVisible();
  await expect(page.getByText(all.errors.append_window_not_open, { exact: true })).toHaveCount(0);
  await expect(page.getByLabel(all.academic.followUp)).toHaveValue('More notes');
});

test('a mentor comment does not wait for the course follow-up window', async ({ page }, info) => {
  const locale = info.project.metadata.locale, all = catalogue(info), posts = [];
  await academicFixture(page);
  await page.clock.setFixedTime(new Date('2026-11-22T00:00:30Z'));
  await page.route(`**/api/v1/reviews/me/entries/${reviewId}**`, (route) => route.fulfill({ status: 404, json: { code: 'not_found' } }));
  await page.route(new RegExp(`/api/v1/reviews/${reviewId}(\\?.*)?$`), (route) => route.fulfill({ json: { id: reviewId, root_id: reviewId, kind: 'mentor', school_id: 'school', target_id: 'teacher-a', title: 'Mine', body: 'Body', ratings: [0, 0, 0, 0, 0], author: { anonymous: true, handle: 'author' }, revision: 1, published_at: '2026-11-22T00:00:00Z', upvotes: 0, downvotes: 0, my_vote: 0, mine: true, state: 'published', can_edit: true } }));
  await page.route(`**/api/v1/reviews/${reviewId}/actions`, (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    posts.push(route.request().postDataJSON());
    return route.fulfill({ json: { id: reviewId, state: 'published', revision: 2 } });
  });
  await page.goto(`http://127.0.0.1:18787/reviews/${reviewId}?lang=${locale}`);
  const followUp = page.getByLabel(all.academic.followUp);
  await followUp.fill('More notes');
  const [before] = all.academic.followUpOpensAt.split('{time}');
  await expect(page.getByText(before.trim())).toHaveCount(0);
  await page.getByRole('button', { name: all.academic.submitFollowUp, exact: true }).click();
  await expect(followUp).toHaveValue('');
  expect(posts).toEqual([{ action: 'append', revision: 1, body: 'More notes' }]);
});

test('rating groups keep their dimension names when the school customises the level wording', async ({ page }, info) => {
  const locale = info.project.metadata.locale, a = catalogue(info).academic;
  await academicFixture(page);
  // A school's level 0 text is the "not enough data" wording used in summaries.
  const band = ['Not enough data', 'L1', 'L2', 'Fair', 'L4', 'L5'];
  await page.route('**/api/v1/reviews/presentation**', (route) => route.fulfill({ json: { effective: { school_id: 'school', revision: 1, rating_texts: { [locale]: Array.from({ length: 5 }, () => band) } }, configured: null, source: 'custom' } }));
  await page.goto(`http://127.0.0.1:18787/courses/course?lang=${locale}`);
  await page.getByRole('main').getByRole('button', { name: a.subject.writeCourse, exact: true }).click();
  const editor = page.locator('form').filter({ has: page.getByRole('heading', { name: a.editor.heading.course, exact: true }) });
  await pick(editor, 'spring');
  for (const name of ['recommendation', 'quality', 'difficulty', 'workload', 'grading']) {
    const group = editor.getByRole('group', { name: a.ratings[name].label, exact: true });
    await expect(group).toHaveCount(1);
    await expect(group.getByText('Fair', { exact: true })).toBeVisible();
  }
  await expect(editor.getByRole('group', { name: 'Not enough data', exact: true })).toHaveCount(0);
});

test('category labels use a nine-rem column, one line and the full name on hover', async ({ page }, info) => {
  test.skip(info.project.name.startsWith('mobile'), 'Phones use the separate compact layout');
  await page.setViewportSize({ width: 1440, height: 900 });
  await academicFixture(page);
  const longName = '课程分类标签超长文字'.repeat(7);
  const row = directoryRow('width', 'Width test', 'recommended');
  row.categories[0].name = longName;
  await page.route('**/api/v1/catalog/directory**', route => route.fulfill({ json: directoryPage([row], '', 1) }));
  await page.goto(`http://127.0.0.1:18787/courses?lang=${info.project.metadata.locale}`);
  const label = page.locator('li.line .cell .tag').first();
  await expect(label).toBeVisible();
  for (const width of ['61rem', '45rem']) {
    await page.locator('.flush').first().evaluate((el, size) => {
      el.style.width = size;
      el.style.maxWidth = 'none';
    }, width);
    const metrics = await label.evaluate(el => {
      const css = getComputedStyle(el);
      const rect = el.getBoundingClientRect();
      const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
      return {
        columnRem: el.parentElement.getBoundingClientRect().width / parseFloat(getComputedStyle(document.documentElement).fontSize),
        wrap: css.whiteSpace,
        overflow: css.overflowX,
        ellipsis: css.textOverflow,
        clipped: el.scrollWidth > el.clientWidth,
        hoverTitle: hit?.closest('[title]')?.getAttribute('title'),
        course: hit?.closest('a')?.getAttribute('href'),
        departmentVisible: getComputedStyle(el.closest('.line').querySelector('.dept')).display !== 'none',
      };
    });
    expect(metrics).toEqual({
      columnRem: 9, wrap: 'nowrap', overflow: 'hidden', ellipsis: 'ellipsis', clipped: true,
      hoverTitle: longName, course: '/courses/id/width', departmentVisible: width === '61rem',
    });
  }
});

test('the course page term filter lists only the terms the course was offered in, and long filters are searchable', async ({ page }, info) => {
  const locale = info.project.metadata.locale, a = catalogue(info).academic, errors = watch(page), queries = [];
  await academicFixture(page);
  // The catalog answers a course's term query with its offered terms only; here the course ran in the fall.
  await page.route('**/api/v1/catalog/objects?*', (route) => {
    const q = new URL(route.request().url()).searchParams;
    if (q.get('kind') === 'teacher' && q.get('course_id') === 'course') return route.fulfill({ json: { items: Array.from({ length: 12 }, (_, i) => ({ id: `t${i}`, kind: 'teacher', school_id: 'school', name: `Teacher ${String.fromCharCode(65 + i)}`, credits: null, aliases: [], revision: 1, updated_at: '2026-10-27T00:00:00Z' })), next: '' } });
    if (q.get('kind') !== 'term') return route.fallback();
    queries.push(q.get('course_id'));
    return route.fulfill({ json: { items: q.get('course_id') === 'course' ? [{ id: 'fall', kind: 'term', school_id: 'school', name: 'Fall semester', credits: null, aliases: [], revision: 1, updated_at: '2026-10-27T00:00:00Z' }] : [], next: '' } });
  });
  await page.goto(`http://127.0.0.1:18787/courses/course?lang=${locale}`);
  // Term and teacher filters are dropdowns, so a long list keeps the row short.
  await page.getByRole('combobox', { name: a.feed.term, exact: true }).click();
  await expect(page.getByRole('option', { name: 'Fall semester', exact: true })).toBeVisible();
  await expect(page.getByRole('option', { name: 'Spring semester', exact: true })).toHaveCount(0);
  await page.getByRole('option', { name: 'Fall semester', exact: true }).click();
  await expect(page.getByRole('combobox', { name: a.feed.term, exact: true })).toContainText('Fall semester');
  // Many teachers: the list opens with a search field and typing narrows it.
  await page.getByRole('combobox', { name: a.feed.teacher, exact: true }).click();
  const search = page.getByRole('textbox', { name: catalogue(info).common.searchOptions, exact: true });
  await search.fill('Teacher L');
  await expect(page.getByRole('option', { name: 'Teacher L', exact: true })).toBeVisible();
  await expect(page.getByRole('option', { name: 'Teacher A', exact: true })).toHaveCount(0);
  await page.getByRole('option', { name: 'Teacher L', exact: true }).click();
  await expect(page.getByRole('combobox', { name: a.feed.teacher, exact: true })).toContainText('Teacher L');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(queries).toContain('course');
  expect(queries).not.toContain(null);
  expect(errors).toEqual([]);
});

test('the standing review entry lists own courses only with school data authorization and opens the editor with term and teachers chosen', async ({ page }, info) => {
  const locale = info.project.metadata.locale, all = catalogue(info), a = all.academic, l = a.launcher, errors = watch(page);
  await academicFixture(page, { course: { address_id: 'sport-synthetic' } });
  let authorization = { state: 'inactive' };
  const enrollmentReads = [];
  await page.route('**/api/v1/verification/me/school-data', (route) => route.fulfill({ json: authorization }));
  await page.route('**/api/v1/catalog/me/recent-courses', (route) => route.fulfill({ json: { items: [] } }));
  await page.route('**/api/v1/catalog/me/enrollments**', (route) => {
    enrollmentReads.push(route.request().url());
    const projected = new URL(route.request().url()).searchParams.get('project_sports') === 'true';
    return route.fulfill({ json: [
      { id: 'e-unmapped', subject: 'synthetic', school_id: 'school', course_id: 'unmapped', term_id: 'spring', teacher_ids: [], active: true, term_order_key: 20261 },
      { id: 'e-fall', subject: 'synthetic', school_id: 'school', course_id: 'course', term_id: 'fall', teacher_ids: ['teacher-a'], active: true, term_order_key: 20253 },
      { id: 'e-spring', subject: 'synthetic', school_id: 'school', course_id: projected ? 'course' : 'hidden-sports-source', term_id: 'spring', teacher_ids: ['teacher-a', 'teacher-b'], active: true, term_order_key: 20261 },
    ] });
  });
  await page.route('**/api/v1/catalog/me/references**', route => route.fulfill({ json: { items: [
    { id: 'unmapped', canonical_id: 'unmapped', kind: 'course', name: 'Unmapped course' },
  ], missing_ids: [] } }));
  // The fall course is already reviewed; the spring course, taught by two teachers, is not.
  await page.route('**/api/v1/reviews/me/entries**', (route) => route.fulfill({ json: { items: [{ id: '0wnFall00001', root_id: '0wnFall00001', kind: 'course', school_id: 'school', target_id: 'course', term_id: 'fall', title: 'Mine', body: 'Mine', ratings: [3, 3, 3, 3, 3], author: { anonymous: true, handle: 'me' }, revision: 1, published_at: '2026-10-27T00:00:00Z', upvotes: 0, downvotes: 0, my_vote: 0, mine: true, can_edit: true, state: 'published' }], next: '' } }));
  await page.route('**/api/v1/reviews/compose**', async (route) => {
    const q = new URL(route.request().url()).searchParams;
    if (q.get('term_id') !== 'spring') return route.fallback();
    return route.fulfill({ json: { allowed: true, state: 'ready', requirements: [{ key: 'login', state: 'satisfied' }], terms: [{ id: 'spring', name: 'Spring semester', term_order_key: 2, enrolled: true }, { id: 'fall', name: 'Fall semester', term_order_key: 1, enrolled: true }], teachers: [{ id: 'teacher-a', enrolled: true }, { id: 'teacher-b', enrolled: true }], identity: 'choice', rule_version: 'fixture' } });
  });
  await page.goto(`http://127.0.0.1:18787/courses?lang=${locale}`);
  // The entry sits in the sub-navigation on wide screens and floats above the tab bar on phones.
  const entry = page.locator('header, .launcher-phone').getByRole('button', { name: a.subject.writeCourse, exact: true });

  // Without school data authorization no enrollment is read, and the way to turn it on is offered.
  await entry.click();
  let dialog = page.getByRole('dialog', { name: l.title, exact: true });
  await expect(dialog.getByText(l.needSchoolData, { exact: true })).toBeVisible();
  await expect(dialog.getByRole('link', { name: l.enable, exact: true })).toHaveAttribute('href', '/me/verification/school-data');
  await expect(dialog.getByRole('heading', { name: l.mine, exact: true })).toHaveCount(0);
  expect(enrollmentReads).toEqual([]);
  // Typing goes straight into the search.
  await expect(dialog.getByRole('searchbox', { name: l.search, exact: true })).toBeFocused();
  await page.keyboard.type('Test');
  await expect(dialog.getByRole('button', { name: /Test Course/ })).toBeVisible();
  await page.keyboard.press('Escape');

  authorization = { state: 'active', verified_at: '2026-11-26T00:00:00Z', authorized_through: { id: 'spring', year: 2026, season: 'spring' } };
  await entry.click();
  dialog = page.getByRole('dialog', { name: l.title, exact: true });
  await expect(dialog.getByRole('heading', { name: l.mine, exact: true })).toBeVisible();
  await expect(dialog.getByRole('button', { name: /Unmapped course/ })).toBeDisabled();
  const rows = dialog.locator('.launcher-row:enabled');
  // Newest term first; the reviewed course carries its mark and opens the review.
  await expect(rows.nth(0)).toContainText('Teacher A');
  await expect(rows.nth(0)).toContainText('Teacher B');
  await expect(rows.nth(1)).toContainText(l.reviewed);
  await rows.nth(0).click();
  await expect(page).toHaveURL(/\/courses\/sport-synthetic(\?|$)/);
  const editor = page.locator('form').filter({ has: page.getByRole('heading', { name: a.editor.heading.course, exact: true }) });
  await expect(editor.locator('input[value="spring"]')).toBeChecked();
  await expect(editor.locator('input[value="teacher-a"]')).toBeChecked();
  await expect(editor.locator('input[value="teacher-b"]')).toBeChecked();
  // The launch parameters are dropped once the editor is open.
  await expect(page).not.toHaveURL(/write=/);
  expect(enrollmentReads.length).toBeGreaterThan(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(errors).toEqual([]);
});

test('opaque course and teacher references navigate to their published page addresses', async ({ page }, info) => {
  const locale = info.project.metadata.locale, errors = watch(page), summaries = [];
  const teacherAddress = 'teacher-7f530108751b4431a5e98ae47a388314';
  const courseReference = 'cat-v1:buaa:course:75b60e947182305dfdbb6239131a4130';
  await academicFixture(page, { course: { address_id: 'B240012012' }, teacher: { address_id: teacherAddress } });
  await page.route('**/api/v1/catalog/objects/*/resolution', (route) => {
    const id = decodeURIComponent(new URL(route.request().url()).pathname.split('/').at(-2));
    if (id !== courseReference) return route.fallback();
    const course = { id: 'course', kind: 'course', school_id: 'school', name: 'Test Course', credits: null, aliases: [], revision: 1, updated_at: '2026-10-27T00:00:00Z', address_id: 'B240012012' };
    return route.fulfill({ json: { object: course, ids: ['course', courseReference] } });
  });
  page.on('request', (request) => { const path = new URL(request.url()).pathname; if (path.endsWith('/summary')) summaries.push(path); });

  async function navigate(path, expectedRead, status = 200) {
    const [response] = await Promise.all([
      page.waitForResponse(candidate => decodeURIComponent(new URL(candidate.url()).pathname) === '/api/v1/catalog/' + expectedRead),
      page.goto('http://127.0.0.1:18787' + path),
    ]);
    expect(response.status()).toBe(status);
  }

  await navigate(`/courses/id/${encodeURIComponent(courseReference)}?lang=${locale}&tab=reviews`, `objects/${courseReference}/resolution`);
  await expect(page.getByRole('heading', { name: 'Test Course', level: 1 })).toBeVisible();
  await expect(page).toHaveURL(/\/courses\/B240012012\?lang=[^&]+&tab=reviews$/);
  expect(summaries).toContain('/api/v1/catalog/objects/course/summary');

  // The current address opens the page directly.
  await navigate(`/courses/B240012012?lang=${locale}`, 'addresses/course/B240012012');
  await expect(page.getByRole('heading', { name: 'Test Course', level: 1 })).toBeVisible();
  await expect(page).toHaveURL(/\/courses\/B240012012\?/);

  await navigate(`/teachers/id/teacher-a?lang=${locale}`, 'objects/teacher-a/resolution');
  await expect(page.getByRole('heading', { name: 'Teacher A', level: 1 })).toBeVisible();
  await expect(page).toHaveURL((url) => url.pathname === `/teachers/${teacherAddress}`);

  await navigate(`/teachers/38271?lang=${locale}`, 'addresses/teacher/38271', 404);
  await expect(page.getByRole('heading', { name: catalogue(info).academic.subject.teacherMissing })).toBeVisible();

  // An unknown address shows the not-found state.
  await navigate(`/courses/NOPE?lang=${locale}`, 'addresses/course/NOPE', 404);
  await expect(page.getByRole('heading', { name: catalogue(info).academic.subject.courseMissing })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Test Course', level: 1 })).toHaveCount(0);
  expect(errors.filter((line) => !/404/.test(line))).toEqual([]);
});

test('returning to an old course address through site search resolves it again', async ({ page }, info) => {
  const first = { id: 'course', kind: 'course', school_id: 'school', name: 'Test Course', credits: null, aliases: [], revision: 1, updated_at: '2026-10-27T00:00:00Z', address_id: 'NEW001' };
  const second = { ...first, id: 'second', name: 'Second Course', address_id: 'SECOND002' };
  await academicFixture(page, { course: first, additionalCourses: [second] });
  const reads = [];
  await page.route('**/api/v1/catalog/addresses/course/**', (route) => {
    const address = new URL(route.request().url()).pathname.split('/').at(-1);
    reads.push(address);
    if (address === 'OLD001') return route.fulfill({ json: { object: first, ids: [first.id] } });
    return route.fallback();
  });
  const previousReference = 'previous-course';
  await page.route('**/api/v1/catalog/objects/previous-course/resolution', (route) => {
    reads.push(previousReference);
    return route.fulfill({ json: { object: first, ids: [first.id, previousReference] } });
  });
  await page.route('**/api/v1/search?**', (route) => {
    const title = new URL(route.request().url()).searchParams.get('q');
    const id = title === second.name ? second.id : previousReference;
    return route.fulfill({ json: { items: [{ title, school_id: 'school', target: { source: 'catalog', kind: 'course', id } }], next_cursor: '' } });
  });
  await page.goto(`http://127.0.0.1:18787/courses/OLD001?lang=${info.project.metadata.locale}`);
  const heading = (name) => page.getByRole('main').getByRole('heading', { level: 1, name, exact: true });
  await expect(heading(first.name)).toBeVisible();
  await expect(page).toHaveURL(/\/courses\/NEW001(?:\?|$)/);
  for (const course of [second, first]) {
    await page.keyboard.press('Control+k');
    const input = page.getByRole('dialog').getByRole('combobox');
    await input.fill(course.name);
    await expect(page.getByRole('option').filter({ hasText: course.name })).toBeVisible();
    await input.press('Enter');
    await expect(heading(course.name)).toBeVisible();
    await expect(page).toHaveURL(new RegExp('/courses/' + course.address_id + '(?:\\?|$)'));
  }
  expect(reads).toContain('OLD001');
  expect(reads).toContain(previousReference);
});

test('a course and its teacher can share the same five-digit address', async ({ page }, info) => {
  const address = '38271';
  await academicFixture(page, { course: { address_id: address }, teacher: { address_id: address } });
  const reads = [];
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (path.includes('/catalog/addresses/')) reads.push(path);
  });
  await page.goto(`http://127.0.0.1:18787/courses/${address}?lang=${info.project.metadata.locale}`);
  const main = page.getByRole('main');
  await expect(main.getByRole('heading', { level: 1, name: 'Test Course' })).toBeVisible();
  await main.getByRole('tab', { name: catalogue(info).academic.subject.teachers, exact: true }).click();
  await main.getByRole('link', { name: 'Teacher A', exact: true }).click();
  await expect(page).toHaveURL(/\/teachers\/38271(?:\?|$)/);
  await expect(main.getByRole('heading', { level: 1, name: 'Teacher A' })).toBeVisible();
  expect(reads).toEqual(['/api/v1/catalog/addresses/course/38271', '/api/v1/catalog/addresses/teacher/38271']);
});

test('a course search typed before another account takes over is never sent for that account', async ({ page }, info) => {
  const all = catalogue(info), a = all.academic, l = a.launcher;
  await page.clock.install();
  await academicFixture(page);
  await page.route('**/api/v1/verification/me/school-data', (route) => route.fulfill({ json: { state: 'inactive' } }));
  await page.route('**/api/v1/catalog/me/recent-courses', (route) => route.fulfill({ json: { items: [] } }));
  // No unread count is known yet, so the bell asks again as soon as the page becomes visible.
  await page.route('**/api/v1/notifications/unread-count', (route) => route.fulfill({ status: 500, json: { code: 'internal' } }));
  const leftovers = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.pathname === '/api/v1/catalog/directory' && url.searchParams.get('q') === 'Leftover') leftovers.push(url.href);
  });
  await page.goto(`http://127.0.0.1:18787/courses?lang=${info.project.metadata.locale}`);
  await page.locator('header, .launcher-phone').getByRole('button', { name: a.subject.writeCourse, exact: true }).click();
  const dialog = page.getByRole('dialog', { name: l.title, exact: true });
  const search = dialog.getByRole('searchbox', { name: l.search, exact: true });
  await expect(search).toBeFocused();
  // Freeze the page's timers: the typed search waits in its debounce.
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000));
  await search.fill('Leftover');

  let sessions = 0;
  await page.route('**/api/v1/auth/session', (route) => { sessions++; return route.fulfill({ json: { ...member, profile: { ...member.profile, id: '00000000-0000-4000-8000-000000000002', nickname: 'Second student' } } }); });
  await page.route('**/api/v1/notifications/unread-count', (route) => route.fulfill({ status: 403, json: { code: 'forbidden' } }));
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect.poll(() => sessions).toBeGreaterThan(0);
  await expect(dialog).toHaveCount(0);
  // Let every queued timer run: account B must not send account A's search.
  await page.clock.runFor(2000);
  await page.clock.resume();
  await page.waitForLoadState('networkidle');
  expect(leftovers).toEqual([]);
});

test('academic fixtures defer unregistered operations to the shared detector', async () => {
  let handle;
  await academicFixture({ route: (_, callback) => { handle = callback; } });
  for (const [method, path] of [['GET', 'reviews/me/unknown'], ['GET', 'catalog/objects/x/extra'], ['POST', 'catalog/objects'], ['GET', 'other']]) {
    const result = await handle({
      request: () => ({ url: () => 'https://example.invalid/api/v1/' + path, method: () => method }),
      fulfill: () => 'consumed', fallback: () => 'delegated',
    });
    expect(result, path).toBe('delegated');
  }
});
