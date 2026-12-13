import type { createFormatters } from '../../shared/format'

export function formatBoyaTime(format: ReturnType<typeof createFormatters>, iso?: string, now = Date.now()) {
  if (!iso) return ''
  const year = { year: 'numeric' } as const
  const sameYear = format.date(iso, year) === format.date(now, year)
  return format.dateTime(iso, {
    ...(sameYear ? {} : year),
    month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
  })
}
