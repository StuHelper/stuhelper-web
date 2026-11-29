import { expect, it } from 'vitest'
import { categoryTone, neutralTone, registerCategories } from './categoryTone'

it('gives listed categories distinct colours in server order and gray to a missing one', () => {
  registerCategories(['exam', 'notes', 'slides', 'answers'])
  const tones = ['exam', 'notes', 'slides', 'answers'].map(categoryTone)
  expect(new Set(tones).size).toBe(4)
  expect(categoryTone('exam')).toBe('var(--c-orange)')
  expect(categoryTone(undefined)).toBe(neutralTone)
  // An unknown category still gets one stable colour.
  expect(categoryTone('other')).toBe(categoryTone('other'))
})
