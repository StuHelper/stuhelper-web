// @vitest-environment happy-dom
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { http as mswHttp, HttpResponse } from 'msw'
import { createMockState } from '../../tests/mocks/handlers'
import { createMockServer } from '../../tests/mocks/server'
import { AcademicApi } from '../features/academic/api'
import { ResourcesApi } from '../features/resources/api'
import { ApiError } from './api/errors'
import { Http } from './api/http'
import {
  clearScopeQueries,
  clearSummaryPreviews,
  createWebBatchers,
  createWebQueryClient,
  peekSummaryPreview,
  queryKeys,
  recordSummaryPreview,
  resetAccountCache,
  type QueryScope,
} from './query'
import { createSessionStore } from './session'

const state = createMockState()
const server = createMockServer(state)

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }))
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
    const http = new Http(fetch)
    const batchers = createWebBatchers(() => http, () => ({ principalId: 'acct-a', schoolId: 'school-1' }))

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
    const http = new Http(fetch)
    const batchers = createWebBatchers(() => http, () => activeScope)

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
