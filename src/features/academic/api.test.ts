import { describe, expect, it, vi } from 'vitest'
import { Http } from '../../shared/api/http'
import { AcademicApi, knownCredits } from './api'
import { encodeReviewResponse, textEncodingHeader } from './text-encoding'

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
const nonce = 'AAECAwQFBgcICQoLDA0ODw'
const reviewFixture = {
  id: 'review', root_id: 'review', kind: 'course', school_id: 'school', target_id: 'course', term_id: 'term',
  title: '编码测试标题', body: '评价正文 العربية 🧪', ratings: [3, 3, 3, 3, 3],
  author: { anonymous: true, handle: 'anonymous' }, revision: 1, published_at: '2026-11-30T00:00:00Z',
  upvotes: 0, downvotes: 0, my_vote: 0, mine: true, state: 'published', can_edit: false,
}

it('negotiates review encoding at all four read endpoints and accepts legacy plaintext', async () => {
  const detail = { ...reviewFixture, appends: [{ id: 'append', body: '追评 👩🏽‍💻', created_at: reviewFixture.published_at, state: 'published' }] }
  const reply = { ...reviewFixture, id: 'reply', kind: 'reply', parent_id: 'review', title: '', body: '回复', ratings: [0, 0, 0, 0, 0] }
  const page = { items: [{ ...reviewFixture, reply_count: 1, reply_preview: [reply] }], next: '' }
  const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(encodeReviewResponse(page, nonce)))
    .mockResolvedValueOnce(json(encodeReviewResponse(detail, nonce)))
    .mockResolvedValueOnce(json(page))
    .mockResolvedValueOnce(json(detail))
    .mockResolvedValueOnce(json({ code: 'forbidden' }, 403))
    .mockResolvedValueOnce(json({ ...detail, text_encoding: 'v2', nonce }))
  const api = new AcademicApi(new Http(fetcher))
  await expect(api.reviews({ include_reply_preview: true })).resolves.toEqual(page)
  await expect(api.review('review')).resolves.toEqual(detail)
  await expect(api.myEntries({})).resolves.toEqual(page)
  await expect(api.myEntry('review')).resolves.toEqual(detail)
  await expect(api.review('review')).rejects.toMatchObject({ code: 'forbidden', status: 403 })
  await expect(api.myEntry('review')).rejects.toMatchObject({ code: 'incompatible', status: 200 })
  expect(fetcher.mock.calls.slice(0, 4).map(([url]) => String(url).split('?')[0])).toEqual([
    '/api/v1/reviews', '/api/v1/reviews/review', '/api/v1/reviews/me/entries', '/api/v1/reviews/me/entries/review',
  ])
  expect(fetcher.mock.calls.every(([, init]) => new Headers(init?.headers).get(textEncodingHeader) === 'v1')).toBe(true)
})

it('reads a full page of long reviews and reply previews with encoding enabled', async () => {
  const body = '🧪'.repeat(16_000)
  const page = { next: '', items: Array.from({ length: 20 }, (_, index) => {
    const id = `review-${index}`
    const reply_preview = Array.from({ length: 2 }, (_, reply) => ({
      ...reviewFixture, id: `${id}-reply-${reply}`, root_id: id, parent_id: id, kind: 'reply', title: '', body, ratings: [0, 0, 0, 0, 0],
    }))
    return { ...reviewFixture, id, root_id: id, body, reply_count: 2, reply_preview }
  }) }
  const encoded = JSON.stringify(encodeReviewResponse(page, nonce))
  const previousLimit = 4 * 1024 * 1024
  expect(new TextEncoder().encode(JSON.stringify(page)).byteLength).toBeLessThan(previousLimit)
  expect(encoded.length).toBeGreaterThan(previousLimit)
  const api = new AcademicApi(new Http(async () => new Response(encoded)))
  await expect(api.reviews({ include_reply_preview: true, limit: 20 })).resolves.toEqual(page)
})

describe('academic boundary', () => {
  it('loads nonzero options for the requested directory without selected filters', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => json({ kind: 'teacher', total: 2, departments: [{ id: 'd', name: 'College', count: 2 }], categories: [], natures: [] }))
    const options = await new AcademicApi(new Http(fetcher)).filterOptions('teacher', 'school')
    expect(options.departments[0]?.count).toBe(2)
    const url = new URL(String(fetcher.mock.calls[0]?.[0]), 'https://example.test')
    expect(url.pathname).toBe('/api/v1/catalog/filter-options')
    expect(url.searchParams.get('kind')).toBe('teacher')
    expect(url.searchParams.get('school_id')).toBe('school')
    expect(url.searchParams.has('department_id')).toBe(false)
  })

  it('rejects zero-count or unexpected private fields in selector responses', async () => {
    for (const option of [{ id: 'd', name: 'Empty', count: 0 }, { id: 'd', name: 'College', count: 2, staff_number: 'synthetic' }]) {
      const api = new AcademicApi(new Http(async () => json({ kind: 'course', total: 2, departments: [option], categories: [], natures: [] })))
      await expect(api.filterOptions('course')).rejects.toMatchObject({ code: 'incompatible' })
    }
  })

  it('rejects unexpected identity fields in catalog responses', async () => {
    const api = new AcademicApi(new Http(async () => json({ items: [], next: '', subject: 'secret' })))
    await expect(api.objects({})).rejects.toMatchObject({ code: 'incompatible' })
  })

  it('keeps an eligibility rejection distinct from an unavailable service', async () => {
    const api = new AcademicApi(new Http(async () => json({ code: 'enrollment_required' }, 403)))
    await expect(api.publish({ kind: 'course', target_id: 'c', title: 't', body: 'b', ratings: [0, 0, 0, 0, 0], signed: false }, 'key')).rejects.toMatchObject({ code: 'enrollment_required', uncertain: false })
  })

  it('loads selection lists past the first page without losing the filter', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json({ items: [], next: 'page-two' })).mockResolvedValueOnce(json({ items: [], next: '' }))
    await new AcademicApi(new Http(fetcher)).options({ kind: 'teacher', course_id: 'course' })
    expect(fetcher).toHaveBeenCalledTimes(2)
    const second = new URL(String(fetcher.mock.calls[1]?.[0]), 'https://example.test')
    expect(second.searchParams.get('after')).toBe('page-two')
    expect(second.searchParams.get('course_id')).toBe('course')
  })

  it('rejects a repeated selection cursor instead of looping', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => json({ items: [], next: 'same' }))
    await expect(new AcademicApi(new Http(fetcher)).options({ kind: 'category' })).rejects.toMatchObject({ code: 'incompatible' })
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it('loads every enrollment page, continuing after the last row of a full page', async () => {
    const row = (index: number) => ({ id: `enrollment-${String(index).padStart(3, '0')}`, subject: 'synthetic', school_id: 'school', course_id: `course-${index}`, term_id: 'term', teacher_ids: [], active: true })
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(json(Array.from({ length: 100 }, (_, index) => row(index))))
      .mockResolvedValueOnce(json([row(100), row(101)]))
    const rows = await new AcademicApi(new Http(fetcher)).myEnrollments()
    expect(rows).toHaveLength(102)
    const first = new URL(String(fetcher.mock.calls[0]?.[0]), 'https://example.test')
    expect(first.searchParams.get('limit')).toBe('100')
    const second = new URL(String(fetcher.mock.calls[1]?.[0]), 'https://example.test')
    expect(second.searchParams.get('after')).toBe('enrollment-099')
  })

  it('rejects an enrollment page that does not advance instead of looping', async () => {
    const page = Array.from({ length: 100 }, (_, index) => ({ id: `enrollment-${index}`, subject: 'synthetic', school_id: 'school', course_id: 'course', term_id: 'term', teacher_ids: [], active: true }))
    const fetcher = vi.fn<typeof fetch>(async () => json(page))
    await expect(new AcademicApi(new Http(fetcher)).myEnrollments()).rejects.toMatchObject({ code: 'incompatible' })
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it('looks up names in batches of at most 100 identifiers', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => json({ items: [], missing_ids: [] }))
    await new AcademicApi(new Http(fetcher)).lookup([...Array.from({ length: 150 }, (_, index) => `id-${index}`), 'id-1', undefined])
    expect(fetcher).toHaveBeenCalledTimes(2)
    const first = new URL(String(fetcher.mock.calls[0]?.[0]), 'https://example.test')
    expect(first.searchParams.get('ids')?.split(',')).toHaveLength(100)
  })

  it('reads missing enrollment names through the owner-scoped Catalog endpoint in batches', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => json({ items: [{ id: 'owned', kind: 'course', name: 'Owned course' }], missing_ids: [] }))
    const ids = ['owned', ...Array.from({ length: 100 }, (_, i) => 'course-' + i), 'owned']
    const names = await new AcademicApi(new Http(fetcher)).enrollmentReferences(ids)
    expect(names.get('owned')?.name).toBe('Owned course')
    const requests = fetcher.mock.calls.map(([url]) => new URL(String(url), 'https://example.test'))
    expect(requests.map(url => url.pathname)).toEqual(Array(2).fill('/api/v1/catalog/me/references'))
    expect(requests.flatMap(url => url.searchParams.get('ids')?.split(',') ?? [])).toEqual(ids.slice(0, -1))
    expect(requests[0]?.searchParams.get('ids')?.split(',')).toHaveLength(100)
  })

  it('treats missing credits as unknown and zero credits as a value', () => {
    expect(knownCredits({ credits: null as unknown as number })).toBeUndefined()
    expect(knownCredits({ credits: 0 })).toBe(0)
  })
})

it('reads caller-owned vote receipts without requesting another author’s review', async () => {
  const vote = { id: 'reply', root_id: 'discussion', school_id: 'school', kind: 'reply', target_id: 'course', term_id: 'term', my_vote: -1 }
  const fetcher = vi.fn<typeof fetch>(async () => json([vote]))
  const votes = await new AcademicApi(new Http(fetcher)).myVotes({ limit: 20 })
  expect(votes).toEqual([vote])
  expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual(['/api/v1/reviews/me/votes?limit=20'])
})

it('reuses the current school rating text across reads and keeps transports separate', async () => {
  const view = { effective: { school_id: 'school', revision: 0, rating_texts: {} }, configured: null, source: 'default' }
  const first = vi.fn<typeof fetch>(async () => json(view))
  const second = vi.fn<typeof fetch>(async () => json(view))
  const api = new AcademicApi(new Http(first))
  await api.presentation('school')
  await new Promise(resolve => setTimeout(resolve, 0))
  await api.presentation('school')
  await new AcademicApi(new Http(second)).presentation('school')
  expect(first).toHaveBeenCalledTimes(1)
  expect(second).toHaveBeenCalledTimes(1)
})
