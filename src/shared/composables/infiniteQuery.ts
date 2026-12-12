import { computed, onScopeDispose, readonly, ref, toValue, watch, type MaybeRefOrGetter } from 'vue'
import { useInfiniteQuery, useQueryClient, type InfiniteData, type QueryClient, type QueryKey } from '@tanstack/vue-query'
import { staleTimes, type QueryScope } from '@stuhelper/sdk/query-keys'
import { ApiError, errorCode } from '../api/errors'
import { useQueryScope } from '../query'
import type { LoadStatus } from './async'
import { claimFetchToken, isCurrentFetchToken, sameScopeKey } from './fetchOwnership'

export interface PageResult<T> {
  items: T[]
  next: string
}

function updatePagesPreservingCursors<T, P extends PageResult<T>>(
  current: InfiniteData<P, string> | undefined,
  nextItems: T[],
): InfiniteData<P, string> {
  if (!current || current.pages.length === 0) {
    return {
      pages: [{ items: nextItems, next: '' } as P],
      pageParams: [''],
    }
  }
  if (current.pages.length === 1) {
    const first = current.pages[0]!
    return {
      pages: [{ ...first, items: nextItems }],
      pageParams: [...current.pageParams],
    }
  }
  const flatOld = current.pages.flatMap((page) => page.items)
  // In-place map / replacement of identical length: preserve every page's exact boundaries and metadata.
  if (nextItems.length === flatOld.length) {
    let offset = 0
    const pages = current.pages.map((page) => {
      const slice = nextItems.slice(offset, offset + page.items.length)
      offset += page.items.length
      return { ...page, items: slice }
    })
    return { pages, pageParams: [...current.pageParams] }
  }
  // Removal / filtering (subset by identity): filter each page in place without dropping pageParams.
  if (nextItems.length < flatOld.length) {
    const keep = new Set(nextItems)
    const filtered = current.pages.map((page) => ({
      ...page,
      items: page.items.filter((item) => keep.has(item)),
    }))
    if (filtered.reduce((sum, page) => sum + page.items.length, 0) === nextItems.length) {
      return { pages: filtered, pageParams: [...current.pageParams] }
    }
  }
  // Insertion (e.g. prepend new item to page 0 or append to last page): preserve pageParams and metadata.
  const extraCount = nextItems.length - flatOld.length
  if (extraCount > 0) {
    const tailMatches = flatOld.every((item, index) => nextItems[index + extraCount] === item)
    if (tailMatches) {
      const first = current.pages[0]!
      const pages = [
        { ...first, items: [...nextItems.slice(0, extraCount), ...first.items] },
        ...current.pages.slice(1),
      ]
      return { pages, pageParams: [...current.pageParams] }
    }
    const headMatches = flatOld.every((item, index) => nextItems[index] === item)
    if (headMatches) {
      const last = current.pages.at(-1)!
      const pages = [
        ...current.pages.slice(0, -1),
        { ...last, items: [...last.items, ...nextItems.slice(flatOld.length)] },
      ]
      return { pages, pageParams: [...current.pageParams] }
    }
  }
  // Fallback when item order/shape changed arbitrarily: distribute across existing page slots preserving pageParams.
  let offset = 0
  const pages = current.pages.map((page, index) => {
    const slice = index === current.pages.length - 1
      ? nextItems.slice(offset)
      : nextItems.slice(offset, offset + page.items.length)
    offset += slice.length
    return { ...page, items: slice }
  })
  return { pages, pageParams: [...current.pageParams] }
}

export interface ScopedInfiniteQueryOptions {
  /** Cache freshness tier (defaults to staleTimes.feed = 30s). */
  staleTime?: number
  /** Restart from page 1 once when a version-bound next-page cursor returns HTTP 409. */
  resetOnConflict?: boolean
  /** Keep previous rows visible during reload within the same scope, clearing them if reload fails. */
  keepRows?: boolean
  /** Automatically fetch page 1 when enabled (default true). Set false for imperative loads. */
  immediate?: boolean
  /** Reactive enable gate (default true). */
  enabled?: MaybeRefOrGetter<boolean>
  /** Refetch policy on component mount (default true). */
  refetchOnMount?: boolean | 'always'
  /** Optional QueryClient override (primarily for isolated unit tests). */
  queryClient?: QueryClient
}

/**
 * Scope-bound TanStack Vue Query wrapper for cursor-paginated lists.
 * - Shares cached pages (plus any page-level metadata `P`) across route navigation with zero flash.
 * - Preserves already-shown rows on recoverable `loadMore` errors while immediately evicting
 *   private rows on 401/403 denial or failed `keepRows` reload on the originating queryKey only.
 */
export function useScopedInfiniteQuery<T, P extends PageResult<T> = PageResult<T>>(
  keyFn: (scope: QueryScope) => QueryKey,
  loader: (cursor: string, signal: AbortSignal) => Promise<P & { items: T[] }>,
  options: ScopedInfiniteQueryOptions = {},
) {
  const queryClient = options.queryClient ?? useQueryClient()
  const scope = useQueryScope()
  const resolvedKey = computed<QueryKey>(() => keyFn(scope.value))
  const activeKeyScope = computed(() => `${String(resolvedKey.value[0] ?? '')}::${String(resolvedKey.value[1] ?? '')}`)
  const imperative = options.immediate === false
  const hasLoaded = ref(!imperative)
  const cleared = ref(false)
  const reloading = ref(false)
  const keptDuringReload = ref(false)
  const lastError = ref('')
  const manualError = ref(false)
  const deniedCleared = ref(false)
  const lastRealScope = ref('')
  let disposed = false
  let reloadSeq = 0
  onScopeDispose(() => { disposed = true })

  const enabled = computed(() => {
    if (imperative || cleared.value) return false
    return options.enabled !== undefined ? Boolean(toValue(options.enabled)) : true
  })

  const keySignature = computed(() => JSON.stringify(resolvedKey.value))

  watch(keySignature, () => {
    manualError.value = false
    lastError.value = ''
    deniedCleared.value = false
    if (!imperative) cleared.value = false
  })

  const placeholderDataFn = computed(() => {
    const targetKey = resolvedKey.value
    if (!options.keepRows) return undefined
    return (
      previousData: InfiniteData<P, string> | undefined,
      previousQuery: { queryKey: QueryKey; state: { status: string } } | undefined,
    ) => {
      if (!previousData || previousData.pages.length === 0) return undefined
      if (!previousQuery || previousQuery.state.status === 'error') return undefined
      if (!sameScopeKey(previousQuery.queryKey, targetKey)) return undefined
      return previousData
    }
  })

  const query = useInfiniteQuery<
    P,
    unknown,
    InfiniteData<P, string>,
    QueryKey,
    string
  >(
    computed(() => ({
      queryKey: resolvedKey.value,
      initialPageParam: '',
      queryFn: async ({ queryKey, pageParam, signal }) => {
        const reqSig = JSON.stringify(queryKey)
        const originQuery = queryClient.getQueryCache().find({ queryKey, exact: true })
        const token = claimFetchToken(originQuery)
        try {
          const page = await loader(pageParam, signal)
          if (!disposed && !signal.aborted && reqSig === keySignature.value) {
            manualError.value = false
            lastError.value = ''
            deniedCleared.value = false
          }
          return page
        } catch (failure) {
          if (failure instanceof ApiError && failure.denied) {
            // Wipe previously loaded private pages only for the live owning fetch on the exact Query instance.
            if (!signal.aborted && isCurrentFetchToken(queryClient, queryKey, originQuery, token)) {
              queryClient.setQueryData<InfiniteData<P, string>>(queryKey, {
                pages: [],
                pageParams: [],
              })
            }
            if (!disposed && !signal.aborted && reqSig === keySignature.value) {
              deniedCleared.value = true
              manualError.value = true
              lastError.value = errorCode(failure)
            }
          }
          throw failure
        }
      },
      getNextPageParam: (lastPage, _pages, _param, pageParams) =>
        lastPage.next && !pageParams.includes(lastPage.next) ? lastPage.next : undefined,
      staleTime: options.staleTime ?? staleTimes.feed,
      enabled: enabled.value,
      refetchOnMount: options.refetchOnMount ?? true,
      placeholderData: placeholderDataFn.value as never,
      retry: false,
    })),
    queryClient,
  )

  watch([query.data, query.isPlaceholderData, activeKeyScope], ([val, isPlaceholder, currentScope]) => {
    if (!isPlaceholder && val && val.pages.length > 0) {
      lastRealScope.value = currentScope
    }
  }, { immediate: true })

  const pages = computed<readonly P[]>(() => {
    if (cleared.value || deniedCleared.value) return []
    if (!options.keepRows && reloading.value) return []
    if (query.isPlaceholderData.value && lastRealScope.value !== activeKeyScope.value) return []
    return query.data.value?.pages ?? []
  })

  const items = computed<T[]>({
    get() {
      return pages.value.flatMap((page) => page.items)
    },
    set(nextItems) {
      // Never allow an unmounted observer or a placeholder-showing observer to write stale rows into the active key's cache.
      if (disposed || query.isPlaceholderData.value) return
      const key = resolvedKey.value
      const current = queryClient.getQueryData<InfiniteData<P, string>>(key)
      cleared.value = false
      hasLoaded.value = true
      deniedCleared.value = false
      lastRealScope.value = activeKeyScope.value
      queryClient.setQueryData<InfiniteData<P, string>>(key, updatePagesPreservingCursors(current, nextItems))
    },
  })

  const next = computed<string>(() => {
    if (cleared.value || deniedCleared.value || reloading.value || query.isPlaceholderData.value) return ''
    return query.hasNextPage.value ? query.data.value?.pages.at(-1)?.next ?? '' : ''
  })

  const appending = computed(() => query.isFetchingNextPage.value)
  const refreshing = computed(() => {
    if (reloading.value && keptDuringReload.value) return true
    return Boolean(options.keepRows && query.isPlaceholderData.value && lastRealScope.value === activeKeyScope.value && query.isFetching.value && !query.isFetchingNextPage.value)
  })

  const status = computed<LoadStatus>(() => {
    if (cleared.value || !hasLoaded.value) return 'idle'
    if (options.enabled !== undefined && !toValue(options.enabled)) return 'idle'
    if (reloading.value || query.isFetchingNextPage.value) return 'loading'
    if (manualError.value || query.isError.value) return 'error'
    if (query.isPending.value) return 'loading'
    if (query.fetchStatus.value === 'fetching' && (!query.data.value || (query.isPlaceholderData.value && lastRealScope.value !== activeKeyScope.value))) return 'loading'
    return 'ready'
  })

  const error = computed(() => {
    if (cleared.value) return ''
    if (manualError.value && lastError.value) return lastError.value
    if (query.isError.value && query.error.value) return errorCode(query.error.value)
    return ''
  })

  async function refresh(restart: boolean): Promise<void> {
    if (disposed) return
    const seq = ++reloadSeq
    const key = resolvedKey.value
    const reqSig = JSON.stringify(key)
    const existingQuery = queryClient.getQueryCache().find({ queryKey: key, exact: true })
    claimFetchToken(existingQuery)
    const hadRows = items.value.length > 0
    cleared.value = false
    hasLoaded.value = true
    deniedCleared.value = false
    manualError.value = false
    lastError.value = ''
    reloading.value = true
    keptDuringReload.value = Boolean(options.keepRows && hadRows)

    void existingQuery?.cancel({ silent: true })

    // keepRows lets TanStack refetch the loaded pages with fresh cursors and swap
    // the full result atomically. Truncating first would collapse the scroll area.
    const existing = queryClient.getQueryData<InfiniteData<P, string>>(key)
    if ((restart || !options.keepRows) && existing?.pages.length) {
      queryClient.setQueryData<InfiniteData<P, string>>(key, {
        pages: [],
        pageParams: [],
      })
    }

    try {
      const result = await query.refetch({ cancelRefetch: true })
      if (disposed || seq !== reloadSeq || reqSig !== keySignature.value) return
      if (result.isError) {
        lastError.value = errorCode(result.error)
        manualError.value = true
        if (options.keepRows || (result.error instanceof ApiError && result.error.denied)) {
          deniedCleared.value = true
          if (queryClient.getQueryCache().find({ queryKey: key, exact: true })) {
            queryClient.setQueryData<InfiniteData<P, string>>(key, {
              pages: [],
              pageParams: [],
            })
          }
        }
      }
    } finally {
      if (!disposed && seq === reloadSeq) {
        reloading.value = false
        keptDuringReload.value = false
      }
    }
  }

  async function loadMore(): Promise<void> {
    if (disposed || !next.value || reloading.value || query.isFetchingNextPage.value) return
    const seq = reloadSeq
    const key = resolvedKey.value
    const reqSig = JSON.stringify(key)
    manualError.value = false
    lastError.value = ''
    const result = await query.fetchNextPage({ cancelRefetch: false })
    if (disposed || seq !== reloadSeq || reqSig !== keySignature.value) return
    if (result.isError) {
      const failure = result.error
      if (options.resetOnConflict && failure instanceof ApiError && failure.status === 409) {
        await refresh(true)
        return
      }
      lastError.value = errorCode(failure)
      manualError.value = true
      if (failure instanceof ApiError && failure.denied) {
        deniedCleared.value = true
        if (queryClient.getQueryCache().find({ queryKey: key, exact: true })) {
          queryClient.setQueryData<InfiniteData<P, string>>(key, {
            pages: [],
            pageParams: [],
          })
        }
      }
    }
  }

  function clear() {
    reloadSeq++
    cleared.value = true
    if (imperative) hasLoaded.value = false
    deniedCleared.value = false
    manualError.value = false
    lastError.value = ''
    reloading.value = false
    keptDuringReload.value = false
    const key = resolvedKey.value
    const existingQuery = queryClient.getQueryCache().find({ queryKey: key, exact: true })
    claimFetchToken(existingQuery)
    void queryClient.cancelQueries({ queryKey: key, exact: true })
    if (existingQuery) {
      queryClient.setQueryData<InfiniteData<P, string>>(key, {
        pages: [],
        pageParams: [],
      })
    }
  }

  return {
    items,
    pages: readonly(pages),
    next: readonly(next),
    status: readonly(status),
    error: readonly(error),
    appending: readonly(appending),
    refreshing: readonly(refreshing),
    reload: () => refresh(false),
    loadMore,
    clear,
    query,
  }
}
