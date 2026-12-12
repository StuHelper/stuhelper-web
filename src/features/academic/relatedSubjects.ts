import { ref, shallowRef, watch, type Ref } from 'vue'
import { errorCode } from '../../shared/api/errors'
import { useRequestScope, useScopedInfiniteQuery } from '../../shared/composables/async'
import { formatScopeKey, queryKeys, staleTimes, useBatchers, useQueryScope } from '../../shared/query'
import { listSize, useAcademic, type ReviewSummary } from './api'

export async function loadReviewSummaries(
  ids: string[], previous: Record<string, ReviewSummary>, lookup: (id: string) => Promise<ReviewSummary | null>,
) {
  const missing = ids.filter(id => !Object.hasOwn(previous, id))
  const results = await Promise.allSettled(missing.map(id => lookup(id)))
  const summaries = { ...previous }
  let error = ''
  for (const [i, outcome] of results.entries()) {
    if (outcome.status === 'fulfilled' && outcome.value) summaries[missing[i]!] = outcome.value
    if (outcome.status === 'rejected' && !error) error = errorCode(outcome.reason)
  }
  return { summaries, error }
}

export function useRelatedSubjects(
  props: { kind: 'course' | 'teacher'; id: string },
  tab: Readonly<Ref<string>>, canReadReviews: Readonly<Ref<boolean>>,
) {
  const api = useAcademic()
  const scope = useQueryScope()
  const batchers = useBatchers()
  // Related teachers (on course page) or related courses (on teacher page).
  const related = useScopedInfiniteQuery(
    (scope) => [...queryKeys.scopePrefix(scope), 'catalog', 'related', props.kind, props.id],
    async (after, signal) => {
      const page = await api.objects(
        props.kind === 'course'
          ? { kind: 'teacher', course_id: props.id, after, limit: listSize }
          : { kind: 'course', teacher_id: props.id, after, limit: listSize },
        signal,
      )
      return { items: page.items, next: page.next }
    },
    { staleTime: staleTimes.directory, refetchOnMount: 'always' },
  )

  // Batched 5-dimension summaries for teacher comparison matrix or teacher's course list (BATCH-LOOKUP-01).
  const relatedSummaries = shallowRef<Record<string, ReviewSummary>>({})
  const relatedSummariesError = ref('')
  const requests = useRequestScope()

  async function loadRelatedSummaries() {
    const signal = requests.start()
    const items = related.items.value
    if (!canReadReviews.value || !items.length || tab.value !== (props.kind === 'course' ? 'teachers' : 'courses')) return
    relatedSummariesError.value = ''
    const lookup = props.kind === 'course' ? batchers.teacherSummary : batchers.courseSummary
    const result = await loadReviewSummaries(items.map(item => item.id), relatedSummaries.value, lookup)
    if (signal.aborted) return
    relatedSummaries.value = result.summaries
    relatedSummariesError.value = result.error
  }

  const context = [() => props.kind, () => props.id, () => formatScopeKey(scope.value), canReadReviews] as const
  watch(context, () => {
    requests.cancel()
    relatedSummaries.value = {}
    relatedSummariesError.value = ''
  })
  watch([related.items, tab, ...context],
    () => { void loadRelatedSummaries() }, { immediate: true })

  return { related, relatedSummaries, relatedSummariesError, loadRelatedSummaries }
}
