import { computed, toRaw } from 'vue'
import { useInfiniteQuery, type InfiniteData, type QueryKey } from '@tanstack/vue-query'
import type { QueryScope } from '@stuhelper/sdk/query-keys'
import { ApiError } from '../api/errors'
import { useScopedRead, type ReadOptions } from './scopedRead'

export interface PageResult<T> {
  items: T[]
  next: string
}

function updatePagesPreservingCursors<T, P extends PageResult<T>>(
  current: InfiniteData<P, string> | undefined,
  nextItems: T[],
): InfiniteData<P, string> {
  if (!current?.pages.length) return { pages: [{ items: nextItems, next: '' } as P], pageParams: [''] }
  const previous = current.pages.flatMap(page => page.items)
  const extra = nextItems.length - previous.length
  // Vue exposes readonly proxies to callers, while the cache holds the raw rows.
  if (extra < 0) {
    const keep = new Set(nextItems.map(toRaw))
    const pages = current.pages.map(page => ({ ...page, items: page.items.filter(row => keep.has(toRaw(row))) }))
    if (pages.reduce((count, page) => count + page.items.length, 0) === nextItems.length) {
      return { ...current, pages }
    }
  }

  // Preserve page sizes for replacements, adding new rows to the first or last page.
  const prepended = extra > 0 && previous.every((row, i) => toRaw(row) === toRaw(nextItems[i + extra]))
  let offset = 0
  const pages = current.pages.map((page, i) => {
    const start = offset
    offset += page.items.length + (i === 0 && prepended ? extra : 0)
    return { ...page, items: nextItems.slice(start, i === current.pages.length - 1 ? undefined : offset) }
  })
  return { ...current, pages }
}

export interface ScopedInfiniteQueryOptions extends ReadOptions {
  resetOnConflict?: boolean
  keepRows?: boolean
}

export function useScopedInfiniteQuery<T, P extends PageResult<T> = PageResult<T>>(
  keyFn: (scope: QueryScope) => QueryKey,
  loader: (cursor: string, signal: AbortSignal) => Promise<P & { items: T[] }>,
  options: ScopedInfiniteQueryOptions = {},
) {
  const read = useScopedRead<InfiniteData<P, string>>(keyFn, options, options.keepRows)
  const query = useInfiniteQuery<P, unknown, InfiniteData<P, string>, QueryKey, string>(() => ({
    ...read.settings.value,
    initialPageParam: '',
    queryFn: ({ pageParam, signal }) => loader(pageParam, signal),
    getNextPageParam: (last, _pages, _param, params) =>
      last.next && !params.includes(last.next) ? last.next : undefined,
  }), read.client)

  const { status, error, clear, reload, restart } = read.controls(query)
  const pages = computed<readonly P[]>(() => read.cleared.value ? [] : query.data.value?.pages ?? [])
  const items = computed<T[]>({
    get: () => pages.value.flatMap(page => page.items),
    set(nextItems) {
      if (!read.owner.active || query.isPlaceholderData.value) return
      read.cleared.value = false
      read.client.setQueryData<InfiniteData<P, string>>(read.key.value, current =>
        updatePagesPreservingCursors(current, nextItems))
    },
  })
  const next = computed(() => {
    if (query.isPlaceholderData.value || query.isRefetching.value || !query.hasNextPage.value) return ''
    return pages.value.at(-1)?.next ?? ''
  })
  const refreshing = computed(() => Boolean(options.keepRows && items.value.length && query.isFetching.value && !query.isFetchingNextPage.value))

  async function loadMore() {
    if (!read.owner.active || !next.value || query.isFetching.value) return
    const key = read.key.value
    const result = await query.fetchNextPage({ cancelRefetch: false })
    if (options.resetOnConflict && key === read.key.value && result.isFetchNextPageError
      && result.error instanceof ApiError && result.error.status === 409) await restart()
  }

  return { items, pages, next, status, error, appending: query.isFetchingNextPage, refreshing, reload, loadMore, clear, query }
}
