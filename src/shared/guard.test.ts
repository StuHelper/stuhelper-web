// @vitest-environment happy-dom
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { http as mswHttp, HttpResponse } from 'msw'
import { createMockState } from '../../tests/mocks/handlers'
import { createMockServer } from '../../tests/mocks/server'
import { ApiError } from './api/errors'
import { guardCategoryForRequest, Http } from './api/http'
import { objectValidator } from './api/schema'
import { createGuardController } from './guard'

const state = createMockState()
const server = createMockServer(state)

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }))
afterEach(() => {
  server.resetHandlers()
  state.guardChallengeActive = false
  state.guardPassToken = ''
  state.guardVerifyCount = 0
  state.batchCalls.length = 0
})
afterAll(() => server.close())

describe('Guard 403 challenge_required suspension and replay (GUARD-REPLAY-01)', () => {
  it('maps Guard categories strictly to provider contract categories and leaves unguarded routes direct', () => {
    expect(guardCategoryForRequest('/api/v1/reviews', 'GET')).toBe('review.read')
    expect(guardCategoryForRequest('/api/v1/reviews/summaries', 'GET')).toBe('review.read')
    expect(guardCategoryForRequest('/api/v1/catalog/directory', 'GET', { kind: 'course' })).toBe('catalog.list')
    expect(guardCategoryForRequest('/api/v1/catalog/directory', 'GET', { kind: 'teacher' })).toBe('teacher.list')
    expect(guardCategoryForRequest('/api/v1/catalog/objects/c1/summary', 'GET')).toBe('catalog.detail')
    expect(guardCategoryForRequest('/api/v1/catalog/objects/t1/teacher-homepage', 'GET')).toBe('teacher.detail')
    expect(guardCategoryForRequest('/api/v1/resources/items/r1', 'GET')).toBe('resource.meta')
    expect(guardCategoryForRequest('/api/v1/resources/items/r1/download', 'GET')).toBe('resource.download')
    expect(guardCategoryForRequest('/api/v1/search', 'GET')).toBe('search')
    // Delegated open-platform data reads and unguarded endpoints bypass the user-session reading coordinator.
    expect(guardCategoryForRequest('/api/v1/open-platform/data/catalog', 'GET')).toBeUndefined()
    expect(guardCategoryForRequest('/api/v1/open-platform/data/public_reviews', 'GET')).toBeUndefined()
    expect(guardCategoryForRequest('/api/v1/catalog/objects/t1/teacher-homepage/requests', 'GET')).toBeUndefined()
    expect(guardCategoryForRequest('/api/v1/auth/logout', 'POST')).toBeUndefined()
    expect(guardCategoryForRequest('/api/v1/notifications/unread-count', 'GET')).toBeUndefined()
    expect(guardCategoryForRequest('/api/v1/verification/summary', 'GET')).toBeUndefined()
  })

  it('opens only one challenge for 4 concurrent 403 challenge_required requests and replays all 4 to 200 after verify', async () => {
    state.guardChallengeActive = true
    const onDenied = vi.fn()
    const guard = createGuardController(fetch)
    const http = new Http(fetch, { guard: guard.coordinator, onDenied })
    const parse = objectValidator<{ items: Array<{ target_id: string }> }>(['items'])

    const pendingRequests = ['c-1', 'c-2', 'c-3', 'c-4'].map((id) =>
      http.json('/api/v1/reviews/summaries', parse, { query: { kind: 'course', ids: id } }),
    )

    await vi.waitFor(() => expect(guard.pending.value).not.toBeNull())
    expect(guard.pending.value?.challenge.level).toBe('L2')
    expect(onDenied).not.toHaveBeenCalled()

    const headers: Headers[] = []
    server.use(
      mswHttp.get('/api/v1/catalog/directory', ({ request }) => {
        headers.push(request.headers)
        return HttpResponse.json({ items: [] })
      }),
      mswHttp.get('/api/v1/resources/items/r1/download', ({ request }) => {
        headers.push(request.headers)
        return HttpResponse.json({ items: [] })
      }),
    )
    // A different read category joins the open review challenge.
    const directory = http.json('/api/v1/catalog/directory', parse)
    guard.submitProof({ ticket: 'tc_valid_ticket', randstr: '@l2' })

    const results = await Promise.all(pendingRequests)
    expect(results.map((r) => r.items[0]?.target_id)).toEqual(['c-1', 'c-2', 'c-3', 'c-4'])
    expect(state.guardVerifyCount).toBe(1)
    expect(guard.pending.value).toBeNull()
    expect(onDenied).not.toHaveBeenCalled()

    expect(guard.coordinator.getPassToken('resource.download')).toBeUndefined()
    await directory
    await http.json('/api/v1/catalog/directory', parse)
    await http.json('/api/v1/resources/items/r1/download', parse)
    expect(headers.map(h => h.get('X-Guard-Pass'))).toEqual([state.guardPassToken, state.guardPassToken, null])
    expect(headers.map(h => h.get('X-StuHelper-Client'))).toEqual(['web', 'web', 'web'])
    expect(state.guardVerifyCount).toBe(1)
  })

  it('keeps the challenge dialog open with an error when verify rejects a ticket and replays after retry', async () => {
    state.guardChallengeActive = true
    let attempts = 0
    server.use(
      mswHttp.post('/api/v1/guard/challenges/verify', async ({ request }) => {
        attempts += 1
        const body = (await request.json()) as { ticket?: string }
        if (body.ticket === 'bad_ticket') {
          return HttpResponse.json({ code: 'forbidden', subcode: 'captcha_failed', status: 403 }, { status: 403 })
        }
        state.guardPassToken = 'gp_retried_ok'
        state.guardChallengeActive = false
        return HttpResponse.json({
          pass_token: 'gp_retried_ok',
          expires_at: new Date(Date.now() + 10 * 60_000).toISOString(),
          remaining_quota: 30,
        })
      }),
    )

    const guard = createGuardController(fetch)
    const http = new Http(fetch, { guard: guard.coordinator })
    const parse = objectValidator<{ items: Array<{ target_id: string }> }>(['items'])

    const pendingRequest = http.json('/api/v1/reviews/summaries', parse, { query: { kind: 'course', ids: 'c-1' } })
    await vi.waitFor(() => expect(guard.pending.value).not.toBeNull())

    // First attempt fails verification; dialog must stay open with lastError populated.
    guard.submitProof({ ticket: 'bad_ticket', randstr: '@bad' })
    await vi.waitFor(() => expect(attempts).toBe(1))
    await vi.waitFor(() => expect(guard.verifying.value).toBe(false))
    expect(guard.pending.value).not.toBeNull()
    expect(guard.lastError.value).toBe('forbidden')

    // Second attempt succeeds and replays the suspended request seamlessly.
    guard.submitProof({ ticket: 'good_ticket', randstr: '@ok' })
    const result = await pendingRequest
    expect(attempts).toBe(2)
    expect(result.items[0]?.target_id).toBe('c-1')
    expect(guard.pending.value).toBeNull()
    expect(guard.lastError.value).toBe('')
  })

  it('releases all 4 suspended requests cleanly with challenge_cancelled when the user closes the verification dialog', async () => {
    state.guardChallengeActive = true
    const onDenied = vi.fn()
    const guard = createGuardController(fetch)
    const http = new Http(fetch, { guard: guard.coordinator, onDenied })
    const parse = objectValidator<{ items: unknown[] }>(['items'])

    const pendingRequests = ['c-1', 'c-2', 'c-3', 'c-4'].map((id) =>
      http.json('/api/v1/reviews/summaries', parse, { query: { kind: 'course', ids: id } }),
    )

    await vi.waitFor(() => expect(guard.pending.value).not.toBeNull())
    guard.cancelChallenge()

    const settled = await Promise.allSettled(pendingRequests)
    expect(settled).toHaveLength(4)
    for (const outcome of settled) {
      expect(outcome.status).toBe('rejected')
      if (outcome.status === 'rejected') {
        expect(outcome.reason).toBeInstanceOf(ApiError)
        expect((outcome.reason as ApiError).code).toBe('challenge_cancelled')
        expect((outcome.reason as ApiError).denied).toBe(false)
      }
    }
    expect(guard.pending.value).toBeNull()
    expect(onDenied).not.toHaveBeenCalled()
  })

  it('never blocks auth/logout or unguarded notification requests behind an active reading challenge', async () => {
    state.guardChallengeActive = true
    let logoutCalls = 0
    let unreadCalls = 0
    server.use(
      mswHttp.post('/api/v1/auth/logout', () => {
        logoutCalls += 1
        return HttpResponse.json({ signed_out: true, upstream_ended: false })
      }),
      mswHttp.get('/api/v1/notifications/unread-count', () => {
        unreadCalls += 1
        return HttpResponse.json({ count: 2 })
      }),
    )

    const guard = createGuardController(fetch)
    const http = new Http(fetch, { guard: guard.coordinator })
    const parseReviews = objectValidator<{ items: unknown[] }>(['items'])
    const parseLogout = objectValidator<{ signed_out: boolean }>(['signed_out'])
    const parseUnread = objectValidator<{ count: number }>(['count'])

    const reviewPromise = http.json('/api/v1/reviews/summaries', parseReviews, { query: { kind: 'course', ids: 'c-1' } })
    await vi.waitFor(() => expect(guard.pending.value).not.toBeNull())

    // Both logout and unguarded notification reads complete immediately even while the review challenge is open.
    const [logoutResult, unreadResult] = await Promise.all([
      http.json('/api/v1/auth/logout', parseLogout, { method: 'POST' }),
      http.json('/api/v1/notifications/unread-count', parseUnread),
    ])
    expect(logoutResult.signed_out).toBe(true)
    expect(unreadResult.count).toBe(2)
    expect(logoutCalls).toBe(1)
    expect(unreadCalls).toBe(1)

    guard.cancelChallenge()
    await expect(reviewPromise).rejects.toMatchObject({ code: 'challenge_cancelled' })
  })

  it('aborts in-flight verify and prevents pass installation or replay when cancelled mid-verification', async () => {
    state.guardChallengeActive = true
    let resolveVerify!: () => void
    let verifyStarted = false
    let verifySignalAborted = false
    let summaryCalls = 0
    server.use(
      mswHttp.get('/api/v1/reviews/summaries', ({ request }) => {
        summaryCalls += 1
        if (request.headers.get('X-Guard-Pass') === 'gp_late_pass') {
          return HttpResponse.json({ items: [{ target_id: 'c-1', kind: 'course', review_count: 1, recommendation: 'recommended', dimensions: [] }], policy: { min_reviews: 1 }, generated_at: '2026-12-09T00:00:00Z' })
        }
        return HttpResponse.json(
          {
            type: 'https://stuhelper.com/problems/challenge-required',
            title: 'Security verification required',
            status: 403,
            code: 'forbidden',
            subcode: 'challenge_required',
            request_id: 'req_inflight_cancel',
            challenge: {
              nonce: 'chg_inflight_cancel',
              provider: 'tencent_captcha',
              level: 'L2',
              captcha_app_id: '1900000001',
              category: 'review.read',
              expires_at: new Date(Date.now() + 5 * 60_000).toISOString(),
            },
          },
          { status: 403, headers: { 'Content-Type': 'application/problem+json', 'Cache-Control': 'no-store' } },
        )
      }),
      mswHttp.post('/api/v1/guard/challenges/verify', async ({ request }) => {
        verifyStarted = true
        request.signal.addEventListener('abort', () => { verifySignalAborted = true })
        await new Promise<void>((resolve) => { resolveVerify = resolve })
        return HttpResponse.json({
          pass_token: 'gp_late_pass',
          expires_at: new Date(Date.now() + 10 * 60_000).toISOString(),
          remaining_quota: 30,
        })
      }),
    )

    const guard = createGuardController(fetch)
    const http = new Http(fetch, { guard: guard.coordinator })
    const parse = objectValidator<{ items: unknown[] }>(['items'])

    const req = http.json('/api/v1/reviews/summaries', parse, { query: { kind: 'course', ids: 'c-1' } })
    await vi.waitFor(() => expect(guard.pending.value).not.toBeNull())

    // Submit proof so POST /guard/challenges/verify is actually in flight, then cancel before it responds.
    guard.submitProof({ ticket: 'tc_delayed', randstr: '@d1' })
    await vi.waitFor(() => expect(verifyStarted).toBe(true))
    guard.cancelChallenge()

    await expect(req).rejects.toMatchObject({ code: 'challenge_cancelled' })
    expect(verifySignalAborted).toBe(true)
    expect(guard.pending.value).toBeNull()
    expect(guard.coordinator.getPassToken('review.read')).toBeUndefined()

    // Even if the delayed server resolves later, no pass is installed and no replay is dispatched.
    resolveVerify?.()
    await new Promise((r) => setTimeout(r, 20))
    expect(guard.coordinator.getPassToken('review.read')).toBeUndefined()
    expect(summaryCalls).toBe(1)
  })
})

it('closes expired Guard verification with the SDK problem identifier', async () => {
  state.guardChallengeActive = true
  let body: unknown
  server.use(mswHttp.post('/api/v1/guard/challenges/verify', async ({ request }) => {
    body = await request.json()
    return HttpResponse.json({
      type: 'https://example.test/problems/forbidden',
      title: 'Expired challenge',
      status: 403,
      code: 'forbidden',
      subcode: 'challenge_expired',
    }, { status: 403, headers: { 'Content-Type': 'application/problem+json', 'X-Request-ID': 'trace-expired' } })
  }))
  const guard = createGuardController(fetch)
  const client = new Http(fetch, { guard: guard.coordinator })
  const request = client.json('/api/v1/reviews/summaries', value => value, { query: { kind: 'course', ids: 'c-1' } })
  await vi.waitFor(() => expect(guard.pending.value).not.toBeNull())
  guard.submitProof({ ticket: 'expired', randstr: '@fixture' })
  await expect(request).rejects.toMatchObject({
    code: 'forbidden', subcode: 'challenge_expired', requestId: 'trace-expired',
  })
  expect(guard.pending.value).toBeNull()
  expect(body).toMatchObject({ client_type: 'web' })
})
