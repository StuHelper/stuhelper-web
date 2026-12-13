import { expect, it } from 'vitest'
import { createFormatters } from '../../shared/format'
import { formatBoyaTime } from './boyaTime'

it('uses the platform year on both sides of midnight and keeps dates in the current year short', () => {
  const format = createFormatters('en-US', 'Asia/Shanghai')
  const now = Date.parse('2026-12-31T16:01:00Z')
  expect(formatBoyaTime(format, '2026-12-31T15:59:00Z', now)).toContain('2026')
  expect(formatBoyaTime(format, '2026-12-31T16:00:00Z', now)).not.toContain('2027')
  expect(formatBoyaTime(format, '2028-01-02T13:00:00Z', now)).toContain('2028')
  expect(formatBoyaTime(format)).toBe('')
})
