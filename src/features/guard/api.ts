import type { components } from '@stuhelper/sdk/generated/guard'
import { segment } from '../../shared/api/http'
import { objectValidator } from '../../shared/api/schema'
import { useHttp } from '../../shared/session'

const parseRestriction = objectValidator<components['schemas']['ReadingRestriction']>(['state'])
const parseAppeal = objectValidator<components['schemas']['ReadingAppealReceipt']>(['appeal_id', 'submitted_at'])
const endpoint = '/api/v1/guard/me'

export function useAccessGuard() {
  const http = useHttp()
  return {
    readingRestriction: (signal?: AbortSignal) => http.json(`${endpoint}/reading-restriction`, parseRestriction, { signal }),
    appealReading: (caseId: string, message: string, key: string) => http.json(
      `${endpoint}/reading-cases/${segment(caseId)}/appeals`, parseAppeal, { method: 'POST', body: { message }, key },
    ),
  }
}
