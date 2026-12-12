import { expect, it, vi } from 'vitest'
import { resolveSubjectAddress } from './subjectAddress'

it('resolves an opaque subject once and never redirects a superseded navigation', async () => {
  const course = { kind: 'course' as const, address: 'reference', reference: true }
  const result = { object: { kind: 'course', id: 'earlier', canonical_id: 'current', address_id: 'CS/2' } }
  const api = { resolution: vi.fn(async () => result), address: vi.fn(async () => result) }
  const signal = new AbortController()
  const next = await resolveSubjectAddress(course, api, signal.signal)
  expect(next).toEqual({ id: 'current', path: '/courses/CS%2F2' })
  expect(api.address).not.toHaveBeenCalled()
  const direct = await resolveSubjectAddress({ kind: 'course', address: 'CS/2' }, api, signal.signal)
  expect(direct.path).toBeUndefined()
  const pending = resolveSubjectAddress(course, api, signal.signal)
  signal.abort()
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
  await expect(resolveSubjectAddress({ ...course, kind: 'teacher' }, api, new AbortController().signal))
    .rejects.toMatchObject({ code: 'not_found' })
})
