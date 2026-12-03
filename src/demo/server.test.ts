// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import { installDemoFetch, setPersona } from './server'
import { teacherLevels } from './store'
import { entryIds, replies, reviews } from './data'
import { Http } from '../shared/api/http'
import { AcademicApi } from '../features/academic/api'
import { decodeReviewResponse, textEncodingHeader } from '../features/academic/text-encoding'
import { LegalApi } from '../features/legal/api'
import { boxes, NotificationsApi } from '../features/notifications/api'
import { ResourcesApi } from '../features/resources/api'
import { createSessionStore } from '../shared/session'

it('negotiates demo review encoding from Request headers on all four read endpoints', async () => {
  installDemoFetch()
  for (const path of ['/reviews?kind=course&target_id=c3', `/reviews/${entryIds.r1}`, '/reviews/me/entries', `/reviews/me/entries/${entryIds.r16}`]) {
    const url = '/api/v1' + path
    const plain = await (await window.fetch(url)).json()
    const response = await window.fetch(new Request(new URL(url, window.location.href), { headers: { [textEncodingHeader]: 'v1' } }))
    expect(response.headers.get('Content-Type')).toBe('application/vnd.stuhelper.review-text.v1+json')
    const encoded = await response.json()
    expect(encoded).toMatchObject({ text_encoding: 'v1', nonce: expect.stringMatching(/^[A-Za-z0-9_-]{22}$/) })
    expect(decodeReviewResponse(encoded)).toEqual(plain)
  }
  const draft = await window.fetch('/api/v1/reviews/me/drafts', { headers: { [textEncodingHeader]: 'v1' } })
  expect(await draft.json()).toEqual(expect.any(Array))
})

const publicEntryId = /^[0-9A-Za-z]{12}$/

it('serves reviews and replies by case-sensitive public IDs and rejects legacy IDs', async () => {
  installDemoFetch()
  for (const row of reviews) expect([row.id, row.root_id]).toEqual([expect.stringMatching(publicEntryId), row.id])
  for (const row of replies) for (const id of [row.id, row.root_id, row.parent_id]) expect(id).toMatch(publicEntryId)
  const api = new AcademicApi(new Http(window.fetch.bind(window)))
  await expect(api.review(entryIds.reply1)).resolves.toMatchObject({ id: entryIds.reply1, root_id: entryIds.r1 })
  // A spelling that differs only in case and an old 64-bit entry ID are different, unknown IDs.
  for (const id of [entryIds.r1.toLowerCase(), '7340032001234567890']) await expect(api.review(id)).rejects.toMatchObject({ code: 'not_found' })
  const posted = await window.fetch(`/api/v1/reviews/${entryIds.r1}/replies`, { method: 'POST', body: JSON.stringify({ kind: 'reply', target_id: 'c3', body: 'demo' }) })
  const reply = await posted.json() as { id: string }
  expect(reply.id).toMatch(publicEntryId)
  await expect(api.review(reply.id)).resolves.toMatchObject({ root_id: entryIds.r1, parent_id: entryIds.r1 })
})

it('keeps directory bands separate from review ratings in demo mode', async () => {
  installDemoFetch()
  const api = new AcademicApi(new Http(window.fetch.bind(window)))
  for (const kind of ['course', 'teacher'] as const) {
    const directory = await api.directory({ kind })
    expect(directory.items.length).toBeGreaterThan(0)
    expect(directory.items.flatMap(item => item.dimensions).some(band => 'ratio' in band)).toBe(false)
  }
  const statistics = await api.statistics({ target_id: 'p3' })
  expect(statistics.dimensions.map((band) => band.level)).toEqual(teacherLevels('p3'))
  expect(statistics.dimensions[0]?.ratio).toEqual(expect.any(Number))
  const summaries = await api.summaries('teacher', ['p3'], true)
  expect(summaries.items[0]?.dimensions[0]?.ratio).toEqual(expect.any(Number))
  expect(summaries.items[0]?.terms?.[0]?.dimensions[0]?.ratio).toEqual(expect.any(Number))
})

it('returns a contract-valid personal resource page in demo mode', async () => {
  installDemoFetch()
  const api = new ResourcesApi(new Http(window.fetch.bind(window)))
  const page = await api.mine({})
  expect(page.total).toBe(page.items.length)
  // The page's course names resolve through the own-record references, so the list shows them.
  const courseIds = page.items.map((item) => (item.proposal ?? item.current)?.metadata.associations.course_id).filter((id): id is string => !!id)
  expect(courseIds.length).toBeGreaterThan(0)
  const names = await api.myReferences(courseIds)
  for (const id of courseIds) expect(names.get(id)?.name).toEqual(expect.any(String))
})

it('serves current, fixed and paged public legal documents to a guest', async () => {
  installDemoFetch()
  setPersona('guest')
  try {
    const api = new LegalApi(new Http(window.fetch.bind(window)))
    const current = await api.current('terms')
    expect(current).toMatchObject({ title: 'StuHelper 用户服务协议', version: 'SH-TOS-2026.11.01' })
    const older = await api.version('terms', 'SH-TOS-2026.10.01')
    const fragment = await window.fetch('/api/v1/legal/documents/terms/versions/SH-TOS-2026.10.01/html')
    expect(fragment.headers.get('content-type')).toBe('text/html; charset=utf-8')
    expect(await fragment.text()).toBe(older.html)
    expect(older.digest).not.toBe(current.digest)
    const first = await api.versions('terms', '')
    expect(first.items).toHaveLength(50)
    expect(first.items[0]).toMatchObject({ version: current.version, digest: current.digest })
    expect(first.items[0]).not.toHaveProperty('html')
    expect(first.next).toBe('50')
    const last = await api.versions('terms', first.next)
    expect(last.items.map(({ version }) => version)).toEqual(['SH-TOS-2022.09.01'])
    expect(last.next).toBe('')
    await expect(api.version('terms', 'missing')).rejects.toMatchObject({ code: 'not_found' })
    await expect(api.versions('missing', '')).resolves.toEqual({ items: [], next: '' })
  } finally {
    localStorage.removeItem('stuhelper-demo-persona')
  }
})

it('links the demo consent status and upload terms to their published snapshots', async () => {
  installDemoFetch()
  const fetcher = window.fetch.bind(window)
  const api = new LegalApi(new Http(fetcher))
  const { documents } = await createSessionStore(fetcher).consentStatus()
  const resources = new ResourcesApi(new Http(fetcher))
  try {
    vi.stubEnv('VITE_DEMO', '')
    await expect(resources.capabilities()).rejects.toMatchObject({ code: 'incompatible' })
    vi.stubEnv('VITE_DEMO', '1')
    const capabilities = await resources.capabilities()
    const otherOrigin = new ResourcesApi(new Http(async () => Response.json({
      ...capabilities, terms: { ...capabilities.terms, url: 'http://127.0.0.1:18874/legal/upload-license/versions/SH-UL-2026.11.01' },
    })))
    await expect(otherOrigin.capabilities()).rejects.toMatchObject({ code: 'incompatible' })
    for (const [slug, reference] of Object.entries({ ...documents, 'upload-license': capabilities.terms })) {
      const fixed = await api.version(slug, reference.version)
      const url = new URL(reference.url)
      expect(url.origin).toBe(window.location.origin)
      expect(url.pathname).toBe(`/legal/${slug}/versions/${fixed.version}`)
      expect(reference.digest).toBe(fixed.digest)
    }
  } finally {
    vi.unstubAllEnvs()
  }
})

it.each([undefined, ...boxes])('returns a contract-valid demo notifications page for box %s', async (box) => {
  installDemoFetch()
  const api = new NotificationsApi(new Http(window.fetch.bind(window)))
  const page = await api.list(box, '')

  const ids = { interaction: ['n3', 'n6'], review: ['n1'], verification: ['n2'], system: ['n5', 'n4'] }
  expect(page.items.map((item) => item.id)).toEqual(box ? ids[box] : ['n3', 'n2', 'n1', 'n6', 'n5', 'n4'])
})
