import { ApiError, errorCode } from '../../shared/api/errors'
import type { useBatchers } from '../../shared/query'
import type { useAcademic, CatalogObject, ObjectSummary, Statistics } from '../academic/api'
import type { CompareKind } from './compare'

export type CompareColumn = {
  id: string
  name: string
  stats?: Statistics
  error?: string
  retryable?: boolean
  summary?: ObjectSummary
  teachers: CatalogObject[]
}

export async function readComparisonColumn(
  api: ReturnType<typeof useAcademic>,
  batchers: ReturnType<typeof useBatchers>,
  kind: CompareKind,
  id: string,
  period: { from?: string; until?: string },
  signal: AbortSignal,
  unknownLabel: string,
): Promise<CompareColumn> {
  const [name, stats, summary, teachers] = await Promise.allSettled([
    batchers.catalogObject(id),
    api.statistics({ kind, target_id: id, ...period }, signal),
    api.summary(id, signal),
    kind === 'course' ? api.objects({ kind: 'teacher', course_id: id, limit: 12 }, signal) : undefined,
  ])
  for (const part of [name, stats, summary, teachers]) {
    if (part.status === 'rejected' && part.reason instanceof ApiError && part.reason.status === 401) throw part.reason
  }
  const details = summary.status === 'fulfilled' ? summary.value : undefined
  const object = name.status === 'fulfilled' ? name.value : undefined
  const failure = stats.status === 'rejected' ? stats.reason : undefined
  return {
    id,
    name: details?.object.name ?? object?.name ?? unknownLabel,
    ...(stats.status === 'fulfilled'
      ? { stats: stats.value }
      : { error: errorCode(failure), retryable: !(failure instanceof ApiError && (failure.status === 403 || failure.status === 404)) }),
    summary: details,
    teachers: teachers.status === 'fulfilled' ? teachers.value?.items ?? [] : [],
  }
}
