import { http, HttpResponse } from 'msw'

export interface MockState {
  principalId: string
  schoolId: string
  guardChallengeActive: boolean
  guardPassToken: string
  guardVerifyCount: number
  batchCalls: Array<{ path: string; ids: string[] }>
}

export function createMockState(): MockState {
  return {
    principalId: '00000000-0000-4000-8000-000000000001',
    schoolId: 'school-1',
    guardChallengeActive: false,
    guardPassToken: '',
    guardVerifyCount: 0,
    batchCalls: [],
  }
}

/**
 * MSW handlers aligned with @stuhelper/sdk OpenAPI contracts.
 * Used in Vitest tests and dev-only offline mode (VITE_MSW=1); never bundled in production.
 */
export function createHandlers(state: MockState = createMockState()) {
  const schoolObj = {
    id: state.schoolId,
    kind: 'school' as const,
    school_id: state.schoolId,
    name: 'Demo University',
    credits: null,
    aliases: [],
    revision: 1,
    updated_at: '2026-12-09T00:00:00Z',
  }
  const deptObj = {
    id: 'dept-cs',
    kind: 'department' as const,
    school_id: state.schoolId,
    name: 'Computer Science',
    credits: null,
    aliases: [],
    revision: 1,
    updated_at: '2026-12-09T00:00:00Z',
  }
  const sampleCourse = {
    id: 'course-1',
    address_id: 'course-1',
    kind: 'course' as const,
    school_id: state.schoolId,
    name: 'Operating Systems',
    code: 'CS301',
    credits: 3,
    aliases: [],
    revision: 1,
    updated_at: '2026-12-09T00:00:00Z',
  }
  const sampleTeacher = {
    id: 't-1',
    address_id: 't-1',
    kind: 'teacher' as const,
    school_id: state.schoolId,
    name: 'Prof. Lin',
    credits: null,
    aliases: [],
    revision: 1,
    updated_at: '2026-12-09T00:00:00Z',
  }

  return [
    http.get('/api/v1/system/capabilities', () =>
      HttpResponse.json({
        api_version: 1,
        capabilities: [
          'catalog.read',
          'guard.read',
          'reviews.read',
          'reviews.write',
          'resources.read',
          'resources.write',
          'favorites.manage',
          'search.query',
          'notifications.inbox',
        ],
      }),
    ),

    http.get('/api/v1/auth/session', () =>
      HttpResponse.json({
        authenticated: true,
        consent_required: false,
        content_school_id: state.schoolId,
        csrf_token: 'a'.repeat(43),
        phone_bound: true,
        administrator: false,
        expires_at: '2030-01-01T00:00:00Z',
        profile: {
          id: state.principalId,
          nickname: 'Student',
          nickname_required: false,
          bio: '',
          visibility: { school: true, badge: true, department: true, grade: false, reviews: true, resources: true },
          group_card_consent: { school: false, grade: false, department: false, name: false, student_id: false, gender: false, nickname: false },
          revision: 1,
        },
      }),
    ),

    http.get('/api/v1/verification/summary', () =>
      HttpResponse.json({
        campus_eligibility: true,
        teacher_verified: false,
        identity_verified: false,
        evaluated_at: '2026-10-28T00:00:00Z',
        revision: 1,
        next_evaluation_at: null,
      }),
    ),

    http.get('/api/v1/notifications/unread-count', () =>
      HttpResponse.json({
        count: 0,
        by_box: { interaction: 0, review: 0, verification: 0, system: 0 },
        by_type: { interaction: 0, business: 0, security: 0, account: 0 },
      }),
    ),

    http.get('/api/v1/favorites', () =>
      HttpResponse.json({ items: [], folders: [], next: '' }),
    ),

    http.get('/api/v1/favorites/items', () =>
      HttpResponse.json({ items: [], next: '' }),
    ),

    http.get('/api/v1/favorites/folders', () =>
      HttpResponse.json({ items: [], next: '' }),
    ),

    http.get('/api/v1/resources/capabilities', () =>
      HttpResponse.json({
        max_package_bytes: 50 * 1024 * 1024,
        max_file_bytes: 10 * 1024 * 1024,
        terms: { version: 'v1', digest: 'a'.repeat(64), url: 'https://example.invalid/terms' },
      }),
    ),

    http.get('/api/v1/resources/directories', () =>
      HttpResponse.json({ items: [], next_cursor: '' }),
    ),

    http.get('/api/v1/resources', () =>
      HttpResponse.json({ items: [], next_cursor: '' }),
    ),

    http.get('/api/v1/catalog/objects', ({ request }) => {
      const url = new URL(request.url)
      const kind = url.searchParams.get('kind')
      if (kind === 'school') return HttpResponse.json({ items: [schoolObj], next: '' })
      if (kind === 'teacher') return HttpResponse.json({ items: [sampleTeacher], next: '' })
      if (kind === 'course') return HttpResponse.json({ items: [sampleCourse], next: '' })
      return HttpResponse.json({ items: [], next: '' })
    }),

    http.get('/api/v1/catalog/directory', ({ request }) => {
      const url = new URL(request.url)
      const kind = url.searchParams.get('kind') === 'teacher' ? 'teacher' : 'course'
      const obj = kind === 'teacher' ? sampleTeacher : sampleCourse
      return HttpResponse.json({
        items: [
          {
            object: obj,
            departments: [deptObj],
            categories: [],
            review_count: 12,
            recommendation: 'recommended',
            dimensions: [
              { level: 4, ratio: 0.8 },
              { level: 4, ratio: 0.75 },
              { level: 3, ratio: 0.5 },
              { level: 3, ratio: 0.5 },
              { level: 4, ratio: 0.8 },
            ],
            heat: 90,
          },
        ],
        next: '',
        total: 1,
        facet_total: 1,
        category_facets: [],
        department_facets: [{ id: deptObj.id, name: deptObj.name, count: 1 }],
        nature_facets: [],
        generated_at: '2026-12-09T00:00:00Z',
      })
    }),

    http.get('/api/v1/catalog/objects/lookup', ({ request }) => {
      const url = new URL(request.url)
      const ids = (url.searchParams.get('ids') ?? '').split(',').filter(Boolean)
      state.batchCalls.push({ path: url.pathname, ids })
      return HttpResponse.json({
        items: ids.map((id) => ({
          id,
          kind: id.startsWith('t-') ? 'teacher' : 'course',
          school_id: state.schoolId,
          name: `Object ${id}`,
          credits: id.startsWith('t-') ? null : 3,
          aliases: [],
          revision: 1,
          updated_at: '2026-12-09T00:00:00Z',
        })),
        missing_ids: [],
      })
    }),

    http.get('/api/v1/catalog/addresses/:kind/:address', ({ params }) => {
      const id = String(params.address)
      const isTeacher = params.kind === 'teacher' || id.startsWith('t-')
      const obj = isTeacher ? { ...sampleTeacher, id, address_id: id } : { ...sampleCourse, id, address_id: id }
      return HttpResponse.json({ object: obj, ids: [id] })
    }),

    http.get('/api/v1/catalog/objects/:id/resolution', ({ params }) => {
      const id = String(params.id)
      const isTeacher = id.startsWith('t-')
      const obj = isTeacher ? { ...sampleTeacher, id, address_id: id } : { ...sampleCourse, id, address_id: id }
      return HttpResponse.json({ object: obj, ids: [id] })
    }),

    http.get('/api/v1/catalog/objects/:id/summary', ({ params }) => {
      const id = String(params.id)
      const isTeacher = id.startsWith('t-')
      const obj = isTeacher ? { ...sampleTeacher, id } : { ...sampleCourse, id }
      return HttpResponse.json({
        object: obj,
        school: schoolObj,
        department: deptObj,
        categories: [],
        natures: [],
        courses: isTeacher ? [{ id: sampleCourse.id, name: sampleCourse.name }] : [],
        teachers: isTeacher ? [] : [{ id: sampleTeacher.id, name: sampleTeacher.name }],
        course_count: 1,
        teacher_count: 1,
      })
    }),

    http.get('/api/v1/reviews/courses/:courseId/teacher-notes', () =>
      HttpResponse.json({ items: [], next: '' }),
    ),

    http.get('/api/v1/reviews/presentation', () =>
      HttpResponse.json({
        effective: { school_id: state.schoolId, revision: 1, rating_texts: {} },
        configured: null,
        source: 'default',
      }),
    ),

    http.get('/api/v1/reviews/statistics', () =>
      HttpResponse.json({
        courses: [],
        next: '',
        dimensions: [
          { level: 4, ratio: 0.8, samples: 12, courses: 1 },
          { level: 4, ratio: 0.75, samples: 12, courses: 1 },
          { level: 3, ratio: 0.5, samples: 12, courses: 1 },
          { level: 3, ratio: 0.5, samples: 12, courses: 1 },
          { level: 4, ratio: 0.8, samples: 12, courses: 1 },
        ],
        from: null,
      }),
    ),

    http.get('/api/v1/reviews', () =>
      HttpResponse.json({
        items: [],
        next: '',
        low_score_fold_threshold: -10,
      }),
    ),

    http.post('/api/v1/guard/challenges/verify', async ({ request }) => {
      const body = (await request.json()) as { nonce?: string; ticket?: string; randstr?: string }
      if (!body.nonce || !body.ticket || !body.randstr) {
        return HttpResponse.json({ code: 'invalid_input', title: 'Invalid challenge payload', status: 400 }, { status: 400 })
      }
      state.guardVerifyCount += 1
      state.guardPassToken = `gp_verified_${state.guardVerifyCount}`
      state.guardChallengeActive = false
      return HttpResponse.json({
        scope: 'read',
        pass_token: state.guardPassToken,
        expires_at: new Date(Date.now() + 10 * 60_000).toISOString(),
        remaining_quota: 30,
      })
    }),

    http.get('/api/v1/reviews/summaries', ({ request }) => {
      const url = new URL(request.url)
      if (state.guardChallengeActive && request.headers.get('X-Guard-Pass') !== state.guardPassToken) {
        return HttpResponse.json(
          {
            type: 'https://stuhelper.com/problems/challenge-required',
            title: 'Security verification required',
            status: 403,
            code: 'forbidden',
            subcode: 'challenge_required',
            request_id: 'req_019msw',
            challenge: {
              nonce: 'chg_019msw_nonce',
              provider: 'tencent_captcha',
              level: 'L2',
              captcha_app_id: '1900000001',
              category: 'review.read',
              expires_at: new Date(Date.now() + 5 * 60_000).toISOString(),
            },
          },
          { status: 403, headers: { 'Content-Type': 'application/problem+json', 'Cache-Control': 'no-store' } },
        )
      }
      const kind = url.searchParams.get('kind') === 'teacher' ? 'teacher' : 'course'
      const ids = (url.searchParams.get('ids') ?? '').split(',').filter(Boolean)
      state.batchCalls.push({ path: url.pathname, ids })
      return HttpResponse.json({
        items: ids.map((target_id) => ({
          target_id,
          kind,
          review_count: 12,
          recommendation: 'recommended',
          dimensions: [
            { level: 4, ratio: 0.78, samples: 12, courses: 1 },
            { level: 4, ratio: 0.75, samples: 12, courses: 1 },
            { level: 3, ratio: 0.55, samples: 12, courses: 1 },
            { level: 3, ratio: 0.5, samples: 12, courses: 1 },
            { level: 4, ratio: 0.8, samples: 12, courses: 1 },
          ],
        })),
        policy: { min_reviews: 3 },
        generated_at: '2026-12-09T00:00:00Z',
      })
    }),
  ]
}
