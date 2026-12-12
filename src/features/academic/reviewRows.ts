import { useQueryClient, type InfiniteData } from '@tanstack/vue-query'
import { computed, onBeforeUnmount, type Ref } from 'vue'
import { useRoute } from 'vue-router'
import { ApiError } from '../../shared/api/errors'
import { useScopedInfiniteQuery, useScopedQuery, type PageResult } from '../../shared/composables/async'
import { queryKeys, staleTimes, type QueryScope } from '../../shared/query'
import { arrayCursor, listSize, type AcademicApi, type Draft, type Reference, type Review, type Task } from './api'

// The author's own reviews, drafts, votes and requests. Names come from own-record references,
// so the page keeps working after content admission lapses.
export type ReviewTab = 'entries' | 'drafts' | 'requests'
type Row = { kind: 'review'; review: Review } | { kind: 'draft'; draft: Draft } | { kind: 'task'; task: Task }
interface ReviewListPage extends PageResult<Row> {
  names: Record<string, Reference>
}

type Pages = InfiniteData<ReviewListPage, string>

// A late deletion must not shrink the pages already loaded by a newer visit.
export function removeDraft(current: Pages, deletedId: string, disposed: boolean): Pages {
  const pages = disposed ? current.pages : current.pages.slice(0, 1)
  return {
    pages: pages.map(page => ({
      ...page,
      items: page.items.filter(row => row.kind !== 'draft' || row.draft.id !== deletedId),
    })),
    pageParams: current.pageParams.slice(0, pages.length),
  }
}

function key(row: Row) {
  switch (row.kind) {
    case 'review': return row.review.id
    case 'draft': return row.draft.id
    case 'task': return row.task.id
  }
}

export function useReviewRows(api: AcademicApi, tab: Readonly<Ref<ReviewTab>>) {
  const route = useRoute()
  const queryClient = useQueryClient()
  let disposed = false
  onBeforeUnmount(() => { disposed = true })

  function applyDraftDeletion(originScope: QueryScope, deletedId: string) {
    const draftsKey = [...queryKeys.reviews.mine(originScope), 'drafts']
    queryClient.setQueryData<Pages>(draftsKey, current => current && removeDraft(current, deletedId, disposed))
    void queryClient.invalidateQueries({ queryKey: draftsKey, exact: true })
  }

  const overview = useScopedQuery(
    (scope) => [scope.principalId ?? 'anon', scope.schoolId ?? 'global', 'reviews', 'own-overview'],
    (signal) => api.overview(signal),
    { staleTime: staleTimes.feed },
  )
  const pendingCourses = computed(() => (overview.data.value?.pending_courses.state === 'available' ? overview.data.value.pending_courses.items : []))

  const rows = useScopedInfiniteQuery<Row, ReviewListPage>(
    (scope) => [...queryKeys.reviews.mine(scope), tab.value],
    async (after, signal) => {
      const query = { after, limit: listSize }
      let items: Row[]
      let next: string
      let ids: (string | undefined)[]
      if (tab.value === 'entries') {
        const page = await api.myEntries({ ...query, sort: 'newest' }, signal)
        items = page.items.map((review) => ({ kind: 'review', review }))
        next = page.next
        ids = page.items.flatMap((row) => [row.target_id, row.term_id, ...(row.teacher_ids ?? [])])
      } else if (tab.value === 'drafts') {
        const list = await api.myDrafts(query, signal)
        items = list.map((draft) => ({ kind: 'draft', draft }))
        next = arrayCursor(list, (row) => row.id)
        ids = list.flatMap((row) => row.reference_ids)
      } else {
        const page = await api.myTasks(query, signal)
        items = page.items.map((task) => ({ kind: 'task', task }))
        next = page.next_cursor
        ids = []
      }
      const found = await api.references(ids, signal).catch(error => {
        if (error instanceof ApiError && error.status === 404) return new Map<string, Reference>()
        throw error
      })
      return { items, next, names: Object.fromEntries(found) }
    },
    { staleTime: staleTimes.feed },
  )
  const names = computed(() => {
    const merged = new Map<string, Reference>()
    for (const p of rows.pages.value) {
      for (const [id, refItem] of Object.entries(p.names)) merged.set(id, refItem)
    }
    return merged
  })

  const requestedTask = computed(() => tab.value === 'requests' && typeof route.query.task === 'string' ? route.query.task : '')
  const selectedTask = useScopedQuery(
    (scope) => [scope.principalId ?? 'anon', scope.schoolId ?? 'global', 'reviews', 'my-task', requestedTask.value],
    (signal) => api.myTask(requestedTask.value, signal),
    { enabled: computed(() => Boolean(requestedTask.value)), staleTime: staleTimes.feed },
  )
  const shownRows = computed<Row[]>(() => {
    const task = selectedTask.data.value
    return task ? [{ kind: 'task', task }, ...rows.items.value.filter((row) => key(row) !== task.id)] : rows.items.value
  })
  // Loaded pages and scroll restoration are preserved in TanStack Vue Query's scope-bound cache
  // (`[principalId, schoolId, 'reviews', 'mine', tab]`), eliminating all window.history.state writes.
  async function reloadRows() {
    if (requestedTask.value) void selectedTask.reload()
    await rows.reload()
  }
  async function more() {
    await rows.loadMore()
  }

  return { overview, pendingCourses, rows, names, requestedTask, selectedTask, shownRows, key, reloadRows, more, applyDraftDeletion }
}
