import contract from '../../../contracts/guard.openapi.json'
import type { components } from '../../api/guard.gen'
import { segment } from '../../shared/api/http'
import { schemaOf } from '../../shared/api/schema'
import { useHttp } from '../../shared/session'

const schemas = contract.components.schemas
const parseRestriction = schemaOf<components['schemas']['ReadingRestriction']>(schemas, 'ReadingRestriction')
const parseAppeal = schemaOf<components['schemas']['ReadingAppealReceipt']>(schemas, 'ReadingAppealReceipt')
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
