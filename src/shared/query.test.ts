// @vitest-environment happy-dom
import { capabilitiesKey } from './capabilities'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h, nextTick } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import { createPinia } from 'pinia'
import { VueQueryPlugin } from '@tanstack/vue-query'
import { delay, http as mswHttp, HttpResponse } from 'msw'
import { createMockState } from '../../tests/mocks/handlers'
import { createMockServer } from '../../tests/mocks/server'
import App from '../App.vue'
import { i18n, prepareLocale } from '../app/i18n'
import NotFoundView from '../features/home/NotFoundView.vue'
import { accessKey, createAccessStore } from '../features/account/access'
import { AcademicApi } from '../features/academic/api'
import { ResourcesApi } from '../features/resources/api'
import { ApiError } from './api/errors'
import { Http } from './api/http'
import { hostFetchKey } from './api/transport'
import { useScopedQuery } from './composables/async'
import { createGuardController, guardKey } from './guard'
import {
  batchersKey,
  clearScopeQueries,
  clearSummaryPreviews,
  createWebBatchers,
  createWebQueryClient,
  peekSummaryPreview,
  queryKeys,
  recordSummaryPreview,
  resetAccountCache,
  staleTimes,
  useBatchers,
  type QueryScope,
} from './query'
import { createSessionStore, createWebSdk, deniedKey, sdkKey, sessionKey } from './session'

const state = createMockState()
const server = createMockServer(state)

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }))
afterEach(() => {
  server.resetHandlers()
  clearSummaryPreviews()
  state.batchCalls.length = 0
  state.guardChallengeActive = false
})
afterAll(() => server.close())

describe('TanStack Query scope isolation (CACHE-SCOPE-01)', () => {
  it('clears Account A query cache atomically on sign-out, account switch, and school switch', async () => {
    const queryClient = createWebQueryClient()
    const scopeA = { principalId: 'acct-a', schoolId: 'school-1' }
    const scopeA2 = { principalId: 'acct-a', schoolId: 'school-2' }
    const scopeB = { principalId: 'acct-b', schoolId: 'school-1' }

    queryClient.setQueryData(queryKeys.catalog.summary(scopeA, 'c1'), { secret: 'acct-a-course' })
    queryClient.setQueryData(queryKeys.reviews.mine(scopeA), [{ id: 'draft-a' }])
    queryClient.setQueryData(queryKeys.catalog.summary(scopeA2, 'c2'), { secret: 'school-2-course' })
    recordSummaryPreview(scopeA, 'c1', { title: 'preview-a' })

    // Switching school clears only the previous (principalId, schoolId) scope.
    await clearScopeQueries(queryClient, scopeA)
    clearSummaryPreviews(scopeA)
    expect(queryClient.getQueryData(queryKeys.catalog.summary(scopeA, 'c1'))).toBeUndefined()
    expect(queryClient.getQueryData(queryKeys.reviews.mine(scopeA))).toBeUndefined()
    expect(peekSummaryPreview(scopeA, 'c1')).toBeUndefined()
    expect(queryClient.getQueryData(queryKeys.catalog.summary(scopeA2, 'c2'))).toEqual({ secret: 'school-2-course' })

    // Session invalidation / account switch wipes the entire query cache synchronously.
    let onClearCalled = false
    const session = createSessionStore(fetch, {
      queryClient,
      onClear: () => {
        onClearCalled = true
        clearSummaryPreviews()
      },
    })
    session.invalidate()
    expect(onClearCalled).toBe(true)
    expect(queryClient.getQueryData(queryKeys.catalog.summary(scopeA2, 'c2'))).toBeUndefined()

    // New writes for Account B after reset are preserved cleanly.
    queryClient.setQueryData(queryKeys.catalog.summary(scopeB, 'c1'), { secret: 'acct-b-course' })
    expect(queryClient.getQueryData(queryKeys.catalog.summary(scopeB, 'c1'))).toEqual({ secret: 'acct-b-course' })
    await resetAccountCache(queryClient)
    expect(queryClient.getQueryData(queryKeys.catalog.summary(scopeB, 'c1'))).toBeUndefined()
  })

  it('evicts only the denied detail and its list preview on a failed prefetch', async () => {
    const client = createWebQueryClient()
    const scope = { principalId: 'member', schoolId: 'school' }
    const queryKey = queryKeys.catalog.summary(scope, 'c1')
    client.setQueryData(queryKey, 'private')
    recordSummaryPreview(scope, 'c1', 'preview')
    recordSummaryPreview(scope, 'c2', 'sibling')
    await client.prefetchQuery({
      queryKey,
      staleTime: 0,
      queryFn: async () => { throw new ApiError('forbidden', false, 403) },
    })
    expect(client.getQueryData(queryKey)).toBeUndefined()
    expect(client.getQueryState(queryKey)?.status).toBe('error')
    expect(peekSummaryPreview(scope, 'c1')).toBeUndefined()
    expect(peekSummaryPreview(scope, 'c2')).toBe('sibling')
  })

  it('rejects malformed summary and review responses missing required fields via Valibot instead of crashing render', async () => {
    server.use(
      mswHttp.get('/api/v1/catalog/objects/broken/summary', () =>
        HttpResponse.json({
          object: { id: 'broken', kind: 'course', school_id: 'school-1', name: 'Broken Course' },
        }),
      ),
      mswHttp.get('/api/v1/reviews', () =>
        HttpResponse.json({
          items: [
            {
              id: 'AbCdEf123456',
              root_id: 'AbCdEf123456',
              kind: 'course',
              target_id: 'c1',
              state: 'published',
              // Deliberately omits author, ratings, body, etc.
            },
          ],
          next: '',
        }),
      ),
    )
    const api = new AcademicApi(new Http(fetch))
    await expect(api.summary('broken')).rejects.toSatisfy((err) => err instanceof ApiError && err.code === 'incompatible')
    await expect(api.reviews({ kind: 'course', target_id: 'c1' })).rejects.toSatisfy((err) => err instanceof ApiError && err.code === 'incompatible')

    // Optional fields consumed by cards (such as teacher_ids) must also match expected types when present.
    server.use(
      mswHttp.get('/api/v1/reviews', () =>
        HttpResponse.json({
          items: [
            {
              id: 'AbCdEf123456',
              root_id: 'AbCdEf123456',
              can_edit: false,
              state: 'published',
              kind: 'course',
              school_id: 'school-1',
              target_id: 'c1',
              title: 'Malformed teacher_ids',
              body: 'Body text',
              ratings: [4, 4, 3, 3, 4],
              author: { anonymous: true, handle: 'anonymous' },
              revision: 1,
              published_at: '2026-12-09T00:00:00Z',
              upvotes: 0,
              downvotes: 0,
              my_vote: 0,
              mine: false,
              teacher_ids: 'not-an-array',
            },
          ],
          next: '',
        }),
      ),
    )
    await expect(api.reviews({ kind: 'course', target_id: 'c1' })).rejects.toSatisfy((err) => err instanceof ApiError && err.code === 'incompatible')

    // Non-string author.profile.name and missing max_package_bytes are rejected before render or package POST.
    server.use(
      mswHttp.get('/api/v1/reviews', () =>
        HttpResponse.json({
          items: [
            {
              id: 'AbCdEf123456',
              root_id: 'AbCdEf123456',
              can_edit: false,
              state: 'published',
              kind: 'course',
              school_id: 'school-1',
              target_id: 'c1',
              title: 'Malformed profile name',
              body: 'Body text',
              ratings: [4, 4, 3, 3, 4],
              author: { anonymous: false, handle: 'user1', profile: { name: 42 } },
              revision: 1,
              published_at: '2026-12-09T00:00:00Z',
              upvotes: 0,
              downvotes: 0,
              my_vote: 0,
              mine: false,
            },
          ],
          next: '',
        }),
      ),
      mswHttp.get('/api/v1/resources/capabilities', () =>
        HttpResponse.json({
          terms: { version: 'v1', digest: 'a'.repeat(64), url: 'https://example.invalid/terms' },
        }),
      ),
    )
    await expect(api.reviews({ kind: 'course', target_id: 'c1' })).rejects.toSatisfy((err) => err instanceof ApiError && err.code === 'incompatible')
    const resourcesApi = new ResourcesApi(new Http(fetch))
    await expect(resourcesApi.capabilities()).rejects.toSatisfy((err) => err instanceof ApiError && err.code === 'incompatible')
  })
})

describe('DataLoader micro-batching (BATCH-LOOKUP-01)', () => {
  it('coalesces 20 concurrent course summary and catalog lookups into a single batch HTTP request each', async () => {
    const sdk = createWebSdk(fetch)
    const batchers = createWebBatchers(() => sdk, () => ({ principalId: 'acct-a', schoolId: 'school-1' }))

    const courseIds = Array.from({ length: 20 }, (_, i) => `c-${i + 1}`)
    const [objects, summaries] = await Promise.all([
      Promise.all(courseIds.map((id) => batchers.catalogObject(id))),
      Promise.all(courseIds.map((id) => batchers.courseSummary(id))),
    ])

    expect(objects).toHaveLength(20)
    expect(objects.every((obj, idx) => obj?.id === courseIds[idx])).toBe(true)
    expect(summaries).toHaveLength(20)
    expect(summaries.every((sum, idx) => sum?.target_id === courseIds[idx])).toBe(true)

    const catalogCalls = state.batchCalls.filter((call) => call.path === '/api/v1/catalog/objects/lookup')
    const reviewCalls = state.batchCalls.filter((call) => call.path === '/api/v1/reviews/summaries')
    expect(catalogCalls).toHaveLength(1)
    expect(catalogCalls[0]!.ids).toHaveLength(20)
    expect(reviewCalls).toHaveLength(1)
    expect(reviewCalls[0]!.ids).toHaveLength(20)
  })

  it('isolates batch pools per (principalId, schoolId) scope and aborts prior scope batches on reset', async () => {
    let activeScope: QueryScope = { principalId: 'acct-a', schoolId: 'school-1' }
    const sdk = createWebSdk(fetch)
    const batchers = createWebBatchers(() => sdk, () => activeScope)

    // 1. Concurrent lookups across two scopes never coalesce into one HTTP request.
    const reqA = batchers.teacherSummary('teacher-a')
    activeScope = { principalId: 'acct-b', schoolId: 'school-2' }
    const reqB = batchers.teacherSummary('teacher-b')
    const [resA, resB] = await Promise.all([reqA, reqB])
    expect(resA?.target_id).toBe('teacher-a')
    expect(resB?.target_id).toBe('teacher-b')
    const summaryCalls = state.batchCalls.filter((call) => call.path === '/api/v1/reviews/summaries')
    expect(summaryCalls).toHaveLength(2)
    expect(summaryCalls.map((c) => c.ids).sort()).toEqual([['teacher-a'], ['teacher-b']])

    // 2. Calling reset() on account switch aborts pending prior-scope requests cleanly.
    activeScope = { principalId: 'acct-a', schoolId: 'school-1' }
    const abortedReq = batchers.teacherSummary('teacher-stale')
    batchers.reset()
    await expect(abortedReq).rejects.toSatisfy((err) => err instanceof ApiError && err.code === 'cancelled')

    // 3. New scope after reset succeeds normally.
    activeScope = { principalId: 'acct-b', schoolId: 'school-2' }
    const freshRes = await batchers.teacherSummary('teacher-fresh')
    expect(freshRes?.target_id).toBe('teacher-fresh')
  })
})

describe('Full-app Vue Query cache reuse & atomic scope teardown (WEB-FULL-QUERY-01)', () => {
  it('ignores a delayed 401 from a previous account write without signing out the newly active account', async () => {
    let activeAccount: 'acct-a' | 'acct-b' = 'acct-a'
    let releaseOldDelete: (() => void) | undefined
    const queryClient = createWebQueryClient()
    const guard = createGuardController(fetch)
    const session = createSessionStore(fetch, { queryClient, guard })
    const sdk = createWebSdk(fetch, {
      guard: guard.coordinator,
      getScopeKey: () => String(session.epoch()),
      onUnavailable: () => session.revalidate(true),
      onDenied: (status) => {
        if (status === 401) session.invalidate()
        else session.revalidate()
      },
    })

    server.use(
      mswHttp.get('/api/v1/auth/session', () =>
        HttpResponse.json({
          authenticated: true,
          consent_required: false,
          content_school_id: 'school-1',
          csrf_token: 'a'.repeat(43),
          phone_bound: true,
          administrator: false,
          expires_at: '2030-01-01T00:00:00Z',
          profile: {
            id: activeAccount,
            nickname: activeAccount,
            nickname_required: false,
            bio: '',
            visibility: { school: true, badge: true, department: true, grade: false, reviews: true, resources: true },
            group_card_consent: { school: false, grade: false, department: false, name: false, student_id: false, gender: false, nickname: false },
            revision: 1,
          },
        }),
      ),
      mswHttp.delete('/api/v1/reviews/me/drafts/draft-old', async () => {
        await new Promise<void>((resolve) => { releaseOldDelete = resolve })
        return HttpResponse.json({ code: 'unauthenticated' }, { status: 401 })
      }),
    )

    await session.reload()
    expect(session.session.value?.profile.id).toBe('acct-a')

    // Start an uncancelled write under acct-a, switch session to acct-b, then deliver acct-a's 401.
    const oldWrite = sdk.http.json('/api/v1/reviews/me/drafts/draft-old', (v) => v, { method: 'DELETE', body: { revision: 1 } })
    await vi.waitFor(() => expect(releaseOldDelete).toBeDefined())

    activeAccount = 'acct-b'
    await session.reload()
    expect(session.state.value).toBe('member')
    expect(session.session.value?.profile.id).toBe('acct-b')

    releaseOldDelete?.()
    await expect(oldWrite).rejects.toSatisfy((err) => err instanceof ApiError && err.code === 'cancelled')
    expect(session.state.value).toBe('member')
    expect(session.session.value?.profile.id).toBe('acct-b')

    // Same account switching schools (school-1 -> school-2) also advances session epoch so a delayed 401 from school-1 never signs out school-2.
    let activeSchool = 'school-1'
    let releaseSchoolDelete: (() => void) | undefined
    server.use(
      mswHttp.get('/api/v1/auth/session', () =>
        HttpResponse.json({
          authenticated: true,
          consent_required: false,
          content_school_id: activeSchool,
          csrf_token: 'a'.repeat(43),
          phone_bound: true,
          administrator: false,
          expires_at: '2030-01-01T00:00:00Z',
          profile: {
            id: 'acct-b',
            nickname: 'acct-b',
            nickname_required: false,
            bio: '',
            visibility: { school: true, badge: true, department: true, grade: false, reviews: true, resources: true },
            group_card_consent: { school: false, grade: false, department: false, name: false, student_id: false, gender: false, nickname: false },
            revision: 1,
          },
        }),
      ),
      mswHttp.delete('/api/v1/reviews/me/drafts/draft-school-1', async () => {
        await new Promise<void>((resolve) => { releaseSchoolDelete = resolve })
        return HttpResponse.json({ code: 'unauthenticated' }, { status: 401 })
      }),
    )
    const epochBeforeSchoolSwitch = session.epoch()
    const schoolWrite = sdk.http.json('/api/v1/reviews/me/drafts/draft-school-1', (v) => v, { method: 'DELETE', body: { revision: 1 } })
    await vi.waitFor(() => expect(releaseSchoolDelete).toBeDefined())

    activeSchool = 'school-2'
    await session.reload()
    expect(session.epoch()).toBeGreaterThan(epochBeforeSchoolSwitch)
    expect(session.session.value?.content_school_id).toBe('school-2')

    releaseSchoolDelete?.()
    await expect(schoolWrite).rejects.toSatisfy((err) => err instanceof ApiError && err.code === 'cancelled')
    expect(session.state.value).toBe('member')
    expect(session.session.value?.profile.id).toBe('acct-b')
    expect(session.session.value?.content_school_id).toBe('school-2')
  })

  it('mounts real App.vue and clears cached queries, in-flight requests, and batchers on school switch, revocation, account switch, and sign-out', async () => {
    let activeAccount: 'acct-a' | 'acct-b' | null = 'acct-a'
    let activeSchool = 'school-1'
    let accessAllowed = true
    let scopeFetches = 0
    const seenSchools: string[] = []
    const abortedSignals: AbortSignal[] = []
    let holdNextFetch = false
    let inFlightEntered: (() => void) | undefined
    let probeReload: (() => Promise<void>) | undefined

    server.use(
      mswHttp.get('/api/v1/auth/session', () => {
        if (!activeAccount) return new HttpResponse(null, { status: 401 })
        return HttpResponse.json({
          authenticated: true,
          consent_required: false,
          content_school_id: activeSchool,
          csrf_token: 'a'.repeat(43),
          phone_bound: true,
          administrator: false,
          expires_at: '2030-01-01T00:00:00Z',
          profile: {
            id: activeAccount,
            nickname: activeAccount === 'acct-a' ? 'Member A' : 'Member B',
            nickname_required: false,
            bio: '',
            visibility: { school: true, badge: true, department: true, grade: false, reviews: true, resources: true },
            group_card_consent: { school: false, grade: false, department: false, name: false, student_id: false, gender: false, nickname: false },
            revision: 1,
          },
        })
      }),
      mswHttp.get('/api/v1/verification/summary', () => {
        if (!activeAccount) return new HttpResponse(null, { status: 401 })
        return HttpResponse.json({
          campus_eligibility: accessAllowed,
          teacher_verified: false,
          identity_verified: false,
          evaluated_at: '2026-10-28T00:00:00Z',
          revision: 1,
          next_evaluation_at: null,
        })
      }),
      mswHttp.get('/api/v1/verification/applications', () => HttpResponse.json({ items: [], next_cursor: '' })),
      mswHttp.get('/api/v1/verification/credentials', () => HttpResponse.json({ items: [], next_cursor: '' })),
      mswHttp.get('/api/v1/catalog/objects', () =>
        HttpResponse.json({
          items: [
            { id: 'school-1', kind: 'school', school_id: 'school-1', name: 'Campus 1', credits: null, aliases: [], revision: 1, updated_at: '2026-10-27T00:00:00Z' },
            { id: 'school-2', kind: 'school', school_id: 'school-2', name: 'Campus 2', credits: null, aliases: [], revision: 1, updated_at: '2026-10-27T00:00:00Z' },
            { id: 'school-3', kind: 'school', school_id: 'school-3', name: 'Campus 3', credits: null, aliases: [], revision: 1, updated_at: '2026-10-27T00:00:00Z' },
          ],
          next: '',
        }),
      ),
      mswHttp.get('/api/v1/system/capabilities', () =>
        HttpResponse.json({ api_version: 1, capabilities: ['catalog.read', 'reviews.read', 'resources.read', 'notifications.inbox', 'favorites.manage'] }),
      ),
      mswHttp.get('/api/v1/notifications/unread-count', () =>
        HttpResponse.json({
          count: 0,
          by_box: { interaction: 0, review: 0, verification: 0, system: 0 },
          by_type: { interaction: 0, business: 0, security: 0, account: 0 },
        }),
      ),
      mswHttp.get('/api/v1/catalog/objects/lookup', async () => {
        await delay(500)
        return HttpResponse.json({ items: [], missing_ids: [] })
      }),
    )

    const queryClient = createWebQueryClient()
    const guard = createGuardController(fetch)
    const resetCallbacks: Array<() => void> = []
    const session = createSessionStore(fetch, {
      queryClient,
      guard,
      onClear: () => {
        for (const fn of resetCallbacks) fn()
        clearSummaryPreviews()
      },
    })
    const access = createAccessStore(fetch, session, guard.coordinator)
    const sdk = createWebSdk(fetch, {
      guard: guard.coordinator,
      getScopeKey: () => String(session.epoch()),
    })
    const batchers = createWebBatchers(
      () => sdk,
      () => ({
        principalId: session.session.value?.profile.id ?? null,
        schoolId: access.campus.value?.id || session.session.value?.content_school_id || null,
      }),
    )
    resetCallbacks.push(() => batchers.reset())

    const ProbePage = defineComponent({
      name: 'ProbePage',
      setup() {
        const b = useBatchers()
        const data = useScopedQuery(
          (scope) => queryKeys.resources.categories(scope),
          async (signal) => {
            scopeFetches += 1
            const currentSchool = activeSchool
            seenSchools.push(currentSchool)
            signal.addEventListener('abort', () => abortedSignals.push(signal), { once: true })
            if (holdNextFetch) {
              holdNextFetch = false
              inFlightEntered?.()
              await new Promise<void>((_resolve, reject) => {
                signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true })
              })
            }
            return { items: [{ id: `cat-${currentSchool}`, name: `Data:${activeAccount}:${currentSchool}` }] }
          },
          { staleTime: staleTimes.dictionaries },
        )
        probeReload = data.reload
        return () => h('div', { 'data-testid': 'probe', 'data-status': data.status.value, 'data-has-batcher': String(Boolean(b)) }, data.data.value?.items[0]?.name ?? 'empty')
      },
    })

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/', component: ProbePage, meta: { access: 'verified' } },
        { path: '/other', component: NotFoundView },
      ],
    })
    await router.push('/')
    await router.isReady()

    const host = document.createElement('div')
    const app = createApp(App)
      .use(createPinia())
      .use(VueQueryPlugin, { queryClient })
      .provide(hostFetchKey, fetch)
      .provide(guardKey, guard)
      .provide(sessionKey, session)
      .provide(sdkKey, sdk)
      .provide(accessKey, access)
      .provide(capabilitiesKey, access.capabilities)
      .provide(deniedKey, () => void access.refresh())
      .provide(batchersKey, batchers)
      .use(i18n)
      .use(router)

    await prepareLocale()
    await session.reload()
    await access.refresh()
    app.mount(host)

    const startInFlightOldQuery = async () => {
      holdNextFetch = true
      const entered = new Promise<void>((resolve) => { inFlightEntered = resolve })
      const done = probeReload?.()
      await entered
      return { done }
    }

    try {
      // 1. Initial load populates acct-a / school-1 cache.
      await vi.waitFor(() => expect(host.querySelector('[data-testid="probe"]')?.textContent).toBe('Data:acct-a:school-1'))
      const keyA1 = queryKeys.resources.categories({ principalId: 'acct-a', schoolId: 'school-1' })
      expect(queryClient.getQueryData(keyA1)).toBeDefined()
      const fetchesAfterMount = scopeFetches

      // 2. Navigating away and back within staleTime renders cached data immediately with 0 extra fetches.
      await router.push('/other')
      await nextTick()
      await router.push('/')
      await nextTick()
      expect(host.querySelector('[data-testid="probe"]')?.textContent).toBe('Data:acct-a:school-1')
      expect(scopeFetches).toBe(fetchesAfterMount)

      // 3. School switch driven through real App.vue watch(cacheScopeTuple):
      // confirm BOTH an in-flight old-school query AND batcher are aborted, old cache evicted, and school-2 fetched.
      const abortsBeforeSchool = abortedSignals.length
      const school1InFlight = await startInFlightOldQuery()
      const pendingBatchSchool1 = batchers.catalogObject('c-school-1')
      activeSchool = 'school-2'
      await session.reload()
      await access.refresh()
      await nextTick()
      await school1InFlight.done
      expect(abortedSignals.length).toBeGreaterThan(abortsBeforeSchool)
      await expect(pendingBatchSchool1).rejects.toSatisfy((err) => err instanceof ApiError && err.code === 'cancelled')
      await vi.waitFor(() => expect(queryClient.getQueryData(keyA1)).toBeUndefined())
      await vi.waitFor(() => expect(host.querySelector('[data-testid="probe"]')?.textContent).toBe('Data:acct-a:school-2'))
      expect(seenSchools).toContain('school-2')

      // 4. Qualification revocation aborts in-flight query + batcher, clears acct-a cache, and blocks probe route.
      const keyA2 = queryKeys.resources.categories({ principalId: 'acct-a', schoolId: 'school-2' })
      expect(queryClient.getQueryData(keyA2)).toBeDefined()
      const abortsBeforeRevoke = abortedSignals.length
      const revokeInFlight = await startInFlightOldQuery()
      const pendingBatchRevoke = batchers.catalogObject('c-revoke')
      accessAllowed = false
      await access.refresh()
      await nextTick()
      await revokeInFlight.done
      expect(abortedSignals.length).toBeGreaterThan(abortsBeforeRevoke)
      await expect(pendingBatchRevoke).rejects.toSatisfy((err) => err instanceof ApiError && err.code === 'cancelled')
      await vi.waitFor(() => expect(queryClient.getQueryData(keyA2)).toBeUndefined())
      expect(host.querySelector('[data-testid="probe"]')).toBeNull()

      // 5. Account switch (acct-a -> acct-b) aborts in-flight query + batcher, clears old cache, and loads acct-b.
      accessAllowed = true
      await access.refresh()
      await vi.waitFor(() => expect(host.querySelector('[data-testid="probe"]')?.textContent).toBe('Data:acct-a:school-2'))
      const abortsBeforeSwitch = abortedSignals.length
      const switchInFlight = await startInFlightOldQuery()
      const pendingBatchSwitch = batchers.catalogObject('c-switch')
      activeAccount = 'acct-b'
      activeSchool = 'school-3'
      await session.reload()
      await access.refresh()
      await nextTick()
      await switchInFlight.done
      expect(abortedSignals.length).toBeGreaterThan(abortsBeforeSwitch)
      await expect(pendingBatchSwitch).rejects.toSatisfy((err) => err instanceof ApiError && err.code === 'cancelled')
      await vi.waitFor(() => expect(queryClient.getQueryData(keyA2)).toBeUndefined())
      await vi.waitFor(() => expect(host.querySelector('[data-testid="probe"]')?.textContent).toBe('Data:acct-b:school-3'))

      // 6. Sign-out aborts in-flight query + batcher and clears acct-b cache.
      const abortsBeforeSignOut = abortedSignals.length
      const signOutInFlight = await startInFlightOldQuery()
      const pendingBatchSignOut = batchers.catalogObject('c-signout')
      session.invalidate()
      await nextTick()
      await signOutInFlight.done
      expect(abortedSignals.length).toBeGreaterThan(abortsBeforeSignOut)
      await expect(pendingBatchSignOut).rejects.toSatisfy((err) => err instanceof ApiError && err.code === 'cancelled')
      await vi.waitFor(() => expect(queryClient.getQueryData(queryKeys.resources.categories({ principalId: 'acct-b', schoolId: 'school-3' }))).toBeUndefined())
    } finally {
      app.unmount()
    }
  })
})
