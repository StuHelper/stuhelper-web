import { expect, it } from 'vitest'
import { myCoursesEnabled } from './features'

it('keeps my courses off outside the review prototype', () => {
  expect(myCoursesEnabled).toBe(false)
})
