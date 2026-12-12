// @vitest-environment happy-dom
import { VueQueryPlugin } from '@tanstack/vue-query'
import { createApp, h, nextTick, ref } from 'vue'
import { batchersKey, createWebQueryClient, type WebBatchers } from '../../shared/query'
import { sessionKey, type SessionStore } from '../../shared/session'
import type { ReviewSummary } from './api'
import { expect, it, vi } from 'vitest'
import { ApiError } from '../../shared/api/errors'
import { loadReviewSummaries, useRelatedSubjects } from './relatedSubjects'

const exampleScore: ReviewSummary = { target_id: 'one', kind: 'teacher', review_count: 1, dimensions: [], recommendation: 'unrated' }
const objects = vi.hoisted(() => vi.fn(async () => ({ items: [{ id: 'one' }], next: '' })))
vi.mock('./api', () => ({ listSize: 20, useAcademic: () => ({ objects }) }))

it('retains successful comparison scores and retries only missing summaries', async () => {
  const lookup = vi.fn(async (id: string) => {
    if (id === 'two') throw new ApiError('unavailable')
    return exampleScore
  })
  const ids = ['one', 'two']
  const first = await loadReviewSummaries(ids, {}, lookup)
  expect(first).toEqual({ summaries: { one: exampleScore }, error: 'unavailable' })
  const retry = vi.fn(async () => exampleScore)
  const last = await loadReviewSummaries(ids, first.summaries, retry)
  expect(retry).toHaveBeenCalledExactlyOnceWith('two')
  expect(last).toEqual({ summaries: { one: exampleScore, two: exampleScore }, error: '' })
})

function mountComparison(teacherSummary: WebBatchers['teacherSummary']) {
  objects.mockClear()
  const session = ref({ profile: { id: 'viewer' }, content_school_id: 'first' })
  let comparison!: ReturnType<typeof useRelatedSubjects>
  const app = createApp({
    setup() {
      comparison = useRelatedSubjects({ id: 'course', kind: 'course' }, ref('teachers'), ref(true))
      return () => h('div')
    },
  }).use(VueQueryPlugin, { queryClient: createWebQueryClient() })
  app.provide(sessionKey, { session } as unknown as SessionStore)
  app.provide(batchersKey, { teacherSummary, courseSummary: async () => null, publicProfile: async () => null, catalogObject: async () => null, reset: () => {} })
  app.mount(document.createElement('div'))
  return { app, comparison, session }
}

it('queries related subjects once and discards comparison results after leaving', async () => {
  let finish!: (value: ReviewSummary) => void
  const teacherSummary = vi.fn(() => new Promise<ReviewSummary>(resolve => { finish = resolve }))
  const { app, comparison } = mountComparison(teacherSummary)
  try {
    await vi.waitFor(() => expect(teacherSummary).toHaveBeenCalledOnce())
  } finally {
    app.unmount()
  }
  finish(exampleScore)
  await new Promise(resolve => setTimeout(resolve, 0))
  await nextTick()
  expect(comparison.relatedSummaries.value).toEqual({})
  expect(objects).toHaveBeenCalledOnce()
})

it('clears comparison scores when switching schools with the same teacher', async () => {
  let finish!: (value: ReviewSummary) => void
  const teacherSummary = vi.fn()
    .mockResolvedValueOnce(exampleScore)
    .mockImplementationOnce(() => new Promise<ReviewSummary>(resolve => { finish = resolve }))
  const { app, comparison, session } = mountComparison(teacherSummary)
  try {
    await vi.waitFor(() => expect(comparison.relatedSummaries.value.one).toEqual(exampleScore))
    session.value.content_school_id = 'second'
    await vi.waitFor(() => expect(teacherSummary).toHaveBeenCalledTimes(2))
    expect(comparison.relatedSummaries.value).toEqual({})
    finish({ ...exampleScore, review_count: 2 })
    await vi.waitFor(() => expect(comparison.relatedSummaries.value.one?.review_count).toBe(2))
  } finally {
    app.unmount()
  }
})
