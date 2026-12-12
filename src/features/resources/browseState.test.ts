import { expect, it, vi } from 'vitest'
import { lookupCourseNames } from './browseState'

it('keeps successful resource course labels when a sibling lookup fails', async () => {
  const lookup = vi.fn(async (id: string) => {
    if (id === 'offline') throw new Error('offline')
    return id === 'missing' ? null : { name: 'Course ' + id }
  })
  expect(await lookupCourseNames(['one', 'offline', 'missing', 'one', undefined, 'two'], lookup))
    .toEqual({ one: 'Course one', two: 'Course two' })
  expect(lookup).toHaveBeenCalledTimes(4)
})
