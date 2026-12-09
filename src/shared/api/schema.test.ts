import * as v from 'valibot'
import { describe, expect, it } from 'vitest'
import {
  calendarDateSchema,
  isPublicReviewId,
  isValidCalendarDate,
  isValidRfc3339,
  objectValidator,
  rfc3339Schema,
  validatorOf,
} from './schema'

const itemSchema = v.strictObject({
  id: v.pipe(v.string(), v.maxLength(3)),
  count: v.pipe(v.number(), v.integer(), v.minValue(0), v.check((n) => Number.isSafeInteger(n))),
  at: v.optional(rfc3339Schema),
  note: v.optional(v.nullable(v.string())),
})

describe('valibot schema validation', () => {
  it('validates published effective dates before they are formatted', () => {
    expect(isValidCalendarDate('2028-02-29')).toBe(true)
    expect(isValidCalendarDate('2026-02-29')).toBe(false)
    expect(isValidCalendarDate('invalid')).toBe(false)
    expect(v.safeParse(calendarDateSchema, '2026-12-09').success).toBe(true)
  })

  it('accepts a matching object and rejects invalid shapes', () => {
    const parseItem = validatorOf(itemSchema)
    expect(parseItem({ id: 'abc', count: 1, at: '2026-10-30T00:00:00+08:00', note: null })).toEqual({
      id: 'abc',
      count: 1,
      at: '2026-10-30T00:00:00+08:00',
      note: null,
    })

    const badCases: unknown[] = [
      { id: 'a' },
      { id: 'a', count: 1, extra: true },
      { id: 'abcd', count: 1 },
      { id: 'a', count: -1 },
      { id: 'a', count: 2 ** 60 },
      { id: 'a', count: 1, at: '2026-10-30T00:00:00' },
      { id: null, count: 1 },
    ]
    for (const bad of badCases) {
      expect(() => parseItem(bad)).toThrow('incompatible')
    }
  })

  it('validates RFC 3339 timestamps and 12-char Base62 public review IDs', () => {
    expect(isValidRfc3339('2026-12-09T12:00:00Z')).toBe(true)
    expect(isValidRfc3339('2026-12-09T12:00:00')).toBe(false)
    expect(isPublicReviewId('D6mP8Qw3Za7N')).toBe(true)
    expect(isPublicReviewId('7340032001234567890')).toBe(false)
    expect(isPublicReviewId('D6mP8Qw3Za7-')).toBe(false)
  })

  it('accepts a teacher summary whose department is null', () => {
    const parseSummary = objectValidator<{ object: { id: string }; department: unknown }>(['object'])
    const teacher = { id: 't', kind: 'teacher', school_id: 's', name: 'Teacher', credits: null, aliases: [], revision: 1, updated_at: '2026-11-15T00:00:00Z' }
    const summary = { object: teacher, school: { ...teacher, id: 's', kind: 'school' }, department: null, categories: [], natures: [], courses: [], teachers: [], course_count: 1, teacher_count: 1 }
    expect(parseSummary(summary).department).toBeNull()
  })
})
