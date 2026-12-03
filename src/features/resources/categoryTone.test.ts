import { expect, it } from 'vitest'
import { categoryTone, neutralTone } from './categoryTone'

it('gives listed categories distinct colours in server order and gray to a missing one', () => {
  const order = ['exam', 'notes', 'slides', 'answers']
  expect(new Set(order.map((id) => categoryTone(id, order))).size).toBe(4)
  expect(categoryTone('exam', order)).toBe('var(--c-orange)')
  expect(categoryTone(undefined, order)).toBe(neutralTone)
})

it('keeps an unlisted category on one colour whatever the current list is, also an empty one', () => {
  const tone = categoryTone('other', ['exam', 'notes'])
  expect(categoryTone('other', ['slides'])).toBe(tone)
  expect(categoryTone('other', [])).toBe(tone)
  // The same list always gives the same mapping, so pages that pass it agree.
  expect(categoryTone('notes', ['exam', 'notes'])).toBe(categoryTone('notes', ['exam', 'notes']))
})
