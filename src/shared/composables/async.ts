import { computed, isRef, onScopeDispose, readonly, ref, toValue, watch, type MaybeRefOrGetter, type Ref } from 'vue'
import {
  useInfiniteQuery,
  useMutation as useTanstackMutation,
  useQuery,
  useQueryClient,
  type InfiniteData,
  type QueryClient,
  type QueryKey,
} from '@tanstack/vue-query'
import { staleTimes, type QueryScope } from '@stuhelper/sdk/query-keys'
import { ApiError, errorCode, errorRetryAt } from '../api/errors'
import { Mutation } from '../api/mutation'
import { formatScopeKey, useQueryScope } from '../query'

export type LoadStatus = 'idle' | 'loading' | 'ready' | 'error'

/** Internal sentinel allowing `useScopedQuery` loaders to resolve to `undefined` or wipe denied data without TanStack Query v5 ignoring `undefined`. */
export const UNDEFINED_DATA = Symbol('scoped_query_undefined')

// Bind per-fetch ownership tokens directly to live Query instances via WeakMap so GC, sign-out,
// and school switches automatically reclaim entries without retaining query key strings.
const fetchTokensByQuery = new WeakMap<object, number>()
let globalFetchSeq = 0

function claimFetchToken(queryInstance: object | undefined): number {
  const token = ++globalFetchSeq
  if (queryInstance) fetchTokensByQuery.set(queryInstance, token)
  return token
}

function isCurrentFetchToken(queryClient: QueryClient, queryKey: QueryKey, originQuery: object | undefined, token: number): boolean {
  if (!originQuery) return false
  const liveQuery = queryClient.getQueryCache().find({ queryKey, exact: true })
  return liveQuery === originQuery && fetchTokensByQuery.get(originQuery) === token
}

function sameScopeKey(a: QueryKey, b: QueryKey): boolean {
  return a.length >= 2 && b.length >= 2 && a[0] === b[0] && a[1] === b[1]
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

/** Each new request invalidates the preceding signal, even if the caller cannot abort the underlying work. */
export function createRequestScope() {
  let current: AbortController | undefined
  function cancel() {
    current?.abort()
    current = undefined
  }
  function start() {
    cancel()
    current = new AbortController()
    return current.signal
  }
  return { start, cancel }
}

export function useRequestScope() {
  const scope = createRequestScope()
  onScopeDispose(scope.cancel)
  return scope
}

export interface PageResult<T> {
  items: T[]
  next: string
}

export interface ScopedQueryOptions<T = unknown> {
  /** Cache freshness tier (defaults to staleTimes.feed = 30s). */
  staleTime?: number
  /** Garbage-collection time for inactive entries (defaults to QueryClient default). */
  gcTime?: number
  /** Keep previous data visible while refreshing within the same (principalId, schoolId) scope (default false). */
  keepData?: boolean
  /** Optional frame-0 preview supplier used only as placeholderData when no cached entry exists yet. */
  fallbackPlaceholder?: () => T | undefined
  /** Automatically fetch when enabled (default true). Set false for imperative/dialog loads via reload(). */
  immediate?: boolean
  /** Reactive enable gate (default true). */
  enabled?: MaybeRefOrGetter<boolean>
  /** Refetch policy on component mount (default true). */
  refetchOnMount?: boolean | 'always'
  /** Optional polling interval (or callback, or reactive Ref of one) managed natively by TanStack Vue Query. */
  refetchInterval?:
    | number
    | false
    | ((query: { state: { data: T | undefined; status: string } }) => number | false | undefined)
    | Readonly<Ref<number | false | ((query: { state: { data: T | undefined; status: string } }) => number | false | undefined)>>
  /** Whether refetchInterval continues when the tab is hidden (default false). */
  refetchIntervalInBackground?: boolean
  /** Optional QueryClient override (primarily for isolated unit tests). */
  queryClient?: QueryClient
}

/**
 * Scope-bound TanStack Vue Query wrapper for single-value reads.
 * - Top-level QueryKey is bound to `(principalId, schoolId)` via `useQueryScope()`.
 * - Supports SWR caching across route navigation (`staleTime`) and scope-safe placeholder retention.
 * - Immediately overwrites cached data with `UNDEFINED_DATA` on live 401/403 denial without
 *   allowing aborted/superseded requests to clobber newer data or resurrect cleared keys.
 */
export function useScopedQuery<T>(
  keyFn: (scope: QueryScope) => QueryKey,
  loader: (signal: AbortSignal) => Promise<T>,
  options: ScopedQueryOptions<T> = {},
) {
  const queryClient = options.queryClient ?? useQueryClient()
  const scope = useQueryScope()
  const resolvedKey = computed<QueryKey>(() => keyFn(scope.value))
  const activeKeyScope = computed(() => `${String(resolvedKey.value[0] ?? '')}::${String(resolvedKey.value[1] ?? '')}`)
  const imperative = options.immediate === false
  const hasLoaded = ref(!imperative)
  const cleared = ref(false)
  const refreshingExplicit = ref(false)
  const lastError = ref('')
  const manualError = ref(false)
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
    if (!imperative) cleared.value = false
  })

  // Rebuild placeholderData closure whenever (principalId, schoolId) changes so TanStack Query v5
  // never reuses a prior scope's placeholder across consecutive transitions.
  const placeholderDataFn = computed(() => {
    const targetKey = resolvedKey.value
    if (!options.keepData && !options.fallbackPlaceholder) return undefined
    return (previousData: T | undefined, previousQuery: { queryKey: QueryKey; state: { status: string } } | undefined) => {
      if (options.keepData) {
        if (
          previousData !== undefined
          && previousData !== (UNDEFINED_DATA as unknown as T)
          && previousQuery
          && previousQuery.state.status !== 'error'
          && sameScopeKey(previousQuery.queryKey, targetKey)
        ) {
          return previousData
        }
      }
      return options.fallbackPlaceholder?.()
    }
  })

  const query = useQuery<T>(
    computed(() => ({
      queryKey: resolvedKey.value,
      queryFn: async ({ queryKey, signal }) => {
        const reqSig = JSON.stringify(queryKey)
        const originQuery = queryClient.getQueryCache().find({ queryKey, exact: true })
        const token = claimFetchToken(originQuery)
        try {
          const result = await loader(signal)
          if (!disposed && !signal.aborted && reqSig === keySignature.value) {
            manualError.value = false
            lastError.value = ''
          }
          return result === undefined ? (UNDEFINED_DATA as unknown as T) : result
        } catch (failure) {
          if (failure instanceof ApiError && failure.denied) {
            // Only wipe cache for the live owning fetch on the exact Query instance; never let an aborted/superseded request clobber newer data or resurrect a cleared key.
            if (!signal.aborted && isCurrentFetchToken(queryClient, queryKey, originQuery, token)) {
              queryClient.setQueryData(queryKey, UNDEFINED_DATA as unknown as T)
            }
            if (!disposed && !signal.aborted && reqSig === keySignature.value) {
              lastError.value = errorCode(failure)
              manualError.value = true
            }
          }
          throw failure
        }
      },
      staleTime: options.staleTime ?? staleTimes.feed,
      ...(options.gcTime !== undefined ? { gcTime: options.gcTime } : {}),
      enabled: enabled.value,
      refetchOnMount: options.refetchOnMount ?? true,
      ...(options.refetchInterval !== undefined
        ? { refetchInterval: (isRef(options.refetchInterval) ? options.refetchInterval.value : options.refetchInterval) as never }
        : {}),
      ...(options.refetchIntervalInBackground !== undefined ? { refetchIntervalInBackground: options.refetchIntervalInBackground } : {}),
      placeholderData: placeholderDataFn.value as never,
      retry: false,
    })),
    queryClient,
  )

  watch([query.data, query.isPlaceholderData, activeKeyScope], ([val, isPlaceholder, currentScope]) => {
    if (!isPlaceholder && val !== undefined && val !== (UNDEFINED_DATA as unknown as T)) {
      lastRealScope.value = currentScope
    }
  }, { immediate: true })

  const data = computed<T | undefined>({
    get() {
      if (cleared.value || manualError.value || query.isError.value) return undefined
      if (!options.keepData && refreshingExplicit.value) return undefined
      if (query.isPlaceholderData.value && options.keepData && !options.fallbackPlaceholder && lastRealScope.value !== activeKeyScope.value) {
        return undefined
      }
      const raw = query.data.value
      return raw === (UNDEFINED_DATA as unknown as T) ? undefined : raw
    },
    set(next) {
      if (disposed) return
      const key = resolvedKey.value
      if (next === undefined) {
        queryClient.setQueryData(key, UNDEFINED_DATA as unknown as T)
        return
      }
      cleared.value = false
      hasLoaded.value = true
      manualError.value = false
      lastError.value = ''
      lastRealScope.value = activeKeyScope.value
      queryClient.setQueryData(key, next)
    },
  })

  const status = computed<LoadStatus>(() => {
    if (cleared.value || !hasLoaded.value) return 'idle'
    if (options.enabled !== undefined && !toValue(options.enabled)) return 'idle'
    if (manualError.value || query.isError.value) return 'error'
    if (refreshingExplicit.value || query.isPending.value) return 'loading'
    if (query.fetchStatus.value === 'fetching' && (query.data.value === undefined || query.data.value === (UNDEFINED_DATA as unknown as T))) return 'loading'
    return 'ready'
  })

  const error = computed(() => {
    if (cleared.value) return ''
    if (manualError.value && lastError.value) return lastError.value
    if (query.isError.value && query.error.value) return errorCode(query.error.value)
    return ''
  })

  async function reload(): Promise<void> {
    if (disposed) return
    const seq = ++reloadSeq
    const key = resolvedKey.value
    const reqSig = JSON.stringify(key)
    const existingQuery = queryClient.getQueryCache().find({ queryKey: key, exact: true })
    claimFetchToken(existingQuery)
    cleared.value = false
    hasLoaded.value = true
    manualError.value = false
    lastError.value = ''
    refreshingExplicit.value = true
    // Cancel any in-flight request synchronously before refetch so even initial `keepData` reloads abort superseded fetches.
    void existingQuery?.cancel({ silent: true })
    if (!options.keepData) {
      queryClient.setQueryData(key, UNDEFINED_DATA as unknown as T)
    }
    try {
      const result = await query.refetch({ cancelRefetch: true })
      if (disposed || seq !== reloadSeq || reqSig !== keySignature.value) return
      if (result.isError) {
        lastError.value = errorCode(result.error)
        manualError.value = true
        if ((options.keepData || (result.error instanceof ApiError && result.error.denied)) && queryClient.getQueryCache().find({ queryKey: key, exact: true })) {
          queryClient.setQueryData(key, UNDEFINED_DATA as unknown as T)
        }
      }
    } finally {
      if (!disposed && seq === reloadSeq) {
        refreshingExplicit.value = false
      }
    }
  }

  function clear() {
    reloadSeq++
    cleared.value = true
    if (imperative) hasLoaded.value = false
    manualError.value = false
    lastError.value = ''
    refreshingExplicit.value = false
    const key = resolvedKey.value
    const existingQuery = queryClient.getQueryCache().find({ queryKey: key, exact: true })
    claimFetchToken(existingQuery)
    void queryClient.cancelQueries({ queryKey: key, exact: true })
    if (existingQuery) {
      queryClient.setQueryData(key, UNDEFINED_DATA as unknown as T)
    }
  }

  return {
    data,
    status: readonly(status),
    error: readonly(error),
    isFetching: query.isFetching,
    reload,
    clear,
    query,
  }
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
  const reloadingFirstPage = ref(false)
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
      getNextPageParam: (lastPage, allPages) => {
        if (!lastPage.next) return undefined
        const seen = new Set(allPages.slice(0, -1).map((p) => p.next))
        if (seen.has(lastPage.next)) return undefined
        return lastPage.next
      },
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
    if (!options.keepRows && reloadingFirstPage.value) return []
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
    if (cleared.value || deniedCleared.value || reloadingFirstPage.value || query.isPlaceholderData.value) return ''
    const list = query.data.value?.pages
    if (!list || list.length === 0) return ''
    const last = list.at(-1)?.next ?? ''
    if (!last) return ''
    const prev = list.length >= 2 ? list.at(-2)?.next : ''
    return last === prev ? '' : last
  })

  const appending = computed(() => query.isFetchingNextPage.value)
  const refreshing = computed(() => {
    if (reloadingFirstPage.value && keptDuringReload.value) return true
    return Boolean(options.keepRows && query.isPlaceholderData.value && lastRealScope.value === activeKeyScope.value && query.isFetching.value && !query.isFetchingNextPage.value)
  })

  const status = computed<LoadStatus>(() => {
    if (cleared.value || !hasLoaded.value) return 'idle'
    if (options.enabled !== undefined && !toValue(options.enabled)) return 'idle'
    if (reloadingFirstPage.value || query.isFetchingNextPage.value) return 'loading'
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

  async function reload(): Promise<void> {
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
    reloadingFirstPage.value = true
    keptDuringReload.value = Boolean(options.keepRows && hadRows)

    void existingQuery?.cancel({ silent: true })

    // Reset multi-page cache back to page 1 in place without removing the Query entry (keeping sibling observers synced).
    const existing = queryClient.getQueryData<InfiniteData<P, string>>(key)
    if (existing && existing.pages.length > 1) {
      queryClient.setQueryData<InfiniteData<P, string>>(key, {
        pages: [existing.pages[0]!],
        pageParams: [existing.pageParams[0] ?? ''],
      })
    } else if (!options.keepRows && existing && existing.pages.length > 0) {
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
        reloadingFirstPage.value = false
        keptDuringReload.value = false
      }
    }
  }

  async function loadMore(): Promise<void> {
    if (disposed || !next.value || reloadingFirstPage.value || query.isFetchingNextPage.value) return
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
        await reload()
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
    reloadingFirstPage.value = false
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
    reload,
    loadMore,
    clear,
    query,
  }
}

export interface ActionState {
  busy: Readonly<Ref<boolean>>
  error: Readonly<Ref<string>>
  uncertain: Readonly<Ref<boolean>>
}

export interface ScopedMutationOptions {
  /** Query key prefixes to invalidate via TanStack QueryClient after a write succeeds. */
  invalidateKeys?: (scope: QueryScope) => readonly QueryKey[]
  /** Optional scope-bound cache hook run on success (receives only the originating scope, never sensitive response payloads). */
  onSuccess?: (scope: QueryScope) => void
  queryClient?: QueryClient
}

/**
 * Run user-initiated idempotent writes via TanStack Vue Query `useMutation` + `@stuhelper/sdk/mutation`.
 * - After an uncertain write outcome, only `@stuhelper/sdk/mutation` locally retains the original Idempotency-Key and body for retry.
 * - Sensitive inputs, closures, and response payloads are never stored in TanStack Query's global MutationCache.
 * - Responses arriving after unmount or after switching `(principalId, schoolId)` return `undefined` so stale account receipts never leak into the active scope.
 */
export function useScopedMutation(options: ScopedMutationOptions = {}) {
  const queryClient = options.queryClient ?? useQueryClient()
  const scope = useQueryScope()
  const mutation = new Mutation()
  const busy = ref(false)
  const error = ref('')
  const retryAt = ref('')
  const uncertain = ref(false)
  let disposed = false
  let callSeq = 0
  interface PendingCall {
    signature?: string
    work?: () => Promise<unknown>
    onSuccess?: (scope: QueryScope) => void
    originScope: QueryScope
    hadUncertainBefore: boolean
    result?: unknown
  }
  const calls = new Map<number, PendingCall>()
  let uncertainHook: { signature?: string; onSuccess?: (scope: QueryScope) => void; originScope: QueryScope } | undefined

  const runner = useTanstackMutation<void, unknown, { callId: number; originScope: QueryScope }>(
    {
      mutationFn: async ({ callId }) => {
        const call = calls.get(callId)
        const fn = call?.work
        if (call) call.work = undefined
        if (!fn) throw new ApiError('cancelled')
        call.result = await fn()
      },
      retry: false,
      gcTime: 0,
      networkMode: 'always',
      onSuccess: (_data, { callId, originScope }) => {
        const call = calls.get(callId)
        const effectiveScope = call?.originScope ?? originScope
        const callHook = call?.onSuccess
        if (call) call.onSuccess = undefined
        uncertainHook = undefined
        if (!disposed) {
          uncertain.value = mutation.uncertain
        }
        callHook?.(effectiveScope)
        options.onSuccess?.(effectiveScope)
        const keys = options.invalidateKeys?.(effectiveScope) ?? []
        for (const queryKey of keys) {
          void queryClient.invalidateQueries({ queryKey })
        }
      },
      onError: (failure, { callId }) => {
        const call = calls.get(callId)
        if (mutation.uncertain) {
          // Only bind uncertainHook when THIS call created the uncertain command (never overwrite with a rejected new call).
          if (call && !call.hadUncertainBefore) {
            uncertainHook = { signature: call.signature, onSuccess: call.onSuccess, originScope: call.originScope }
          }
        } else {
          uncertainHook = undefined
        }
        if (!disposed) {
          error.value = errorCode(failure)
          retryAt.value = errorRetryAt(failure) ?? ''
          uncertain.value = mutation.uncertain
        }
      },
    },
    queryClient,
  )

  onScopeDispose(() => {
    disposed = true
    // Drop any unstarted work closures and cached results immediately while preserving
    // in-flight originScope/onSuccess metadata until settle's finally deletes the entry.
    for (const call of calls.values()) {
      call.work = undefined
      call.result = undefined
    }
    uncertainHook = undefined
    runner.reset()
  })

  async function settle<R>(
    work: () => Promise<R>,
    callOnSuccess?: (scope: QueryScope) => void,
    replaySignature?: string,
    isExplicitRetry = false,
  ): Promise<R | undefined> {
    if (disposed || busy.value) return undefined
    busy.value = true
    error.value = ''
    retryAt.value = ''
    const hadUncertainBefore = mutation.uncertain
    const isReplay =
      hadUncertainBefore &&
      uncertainHook !== undefined &&
      (isExplicitRetry || (replaySignature !== undefined && uncertainHook.signature === replaySignature))
    const originScope: QueryScope = isReplay && uncertainHook ? { ...uncertainHook.originScope } : { ...scope.value }
    const originKey = formatScopeKey(originScope)
    const effectiveHook = isReplay ? uncertainHook?.onSuccess : callOnSuccess
    const callId = ++callSeq
    calls.set(callId, {
      signature: replaySignature,
      work,
      onSuccess: effectiveHook,
      originScope,
      hadUncertainBefore,
    })
    let output: R | undefined
    try {
      await runner.mutateAsync({ callId, originScope })
      const finished = calls.get(callId)
      if (!disposed && formatScopeKey(scope.value) === originKey) {
        output = finished?.result as R | undefined
      }
    } catch (failure) {
      if (!disposed && formatScopeKey(scope.value) === originKey) {
        error.value = errorCode(failure)
        retryAt.value = errorRetryAt(failure) ?? ''
      }
      output = undefined
    } finally {
      calls.delete(callId)
      if (!disposed) {
        uncertain.value = mutation.uncertain
        // Release busy only after this call has finished reading its result and cleaning up,
        // so synchronous watch(busy) chains never interleave callbacks or return values.
        busy.value = false
      }
    }
    return output
  }

  return {
    busy: readonly(busy),
    error: readonly(error),
    retryAt: readonly(retryAt),
    uncertain: readonly(uncertain),
    run: <B, R>(
      signature: string,
      body: B,
      send: (body: B, key: string) => Promise<R>,
      runOptions?: { onSuccess?: (scope: QueryScope) => void },
    ) => settle(() => mutation.run(signature, body, send), runOptions?.onSuccess, signature, false),
    retry: () => {
      if (error.value === 'write_response_unrecognized') {
        window.location.reload()
        return Promise.resolve(undefined)
      }
      return settle(() => mutation.retry(), undefined, undefined, true)
    },
    dismiss: () => {
      if (!mutation.uncertain) error.value = ''
    },
  }
}

/**
 * Run user-initiated writes. Delegates to `useScopedMutation` whenever a TanStack QueryClient is installed,
 * falling back to standalone `Mutation` only in isolated non-VueQuery unit tests.
 */
export function useMutation(options: ScopedMutationOptions = {}) {
  let queryClient: QueryClient | undefined = options.queryClient
  if (!queryClient) {
    try {
      queryClient = useQueryClient()
    } catch {
      queryClient = undefined
    }
  }
  if (queryClient) {
    return useScopedMutation({ ...options, queryClient })
  }
  const mutation = new Mutation()
  const busy = ref(false)
  const error = ref('')
  const retryAt = ref('')
  const uncertain = ref(false)

  async function settle<R>(work: () => Promise<R>): Promise<R | undefined> {
    if (busy.value) return undefined
    busy.value = true
    error.value = ''
    retryAt.value = ''
    try {
      return await work()
    } catch (failure) {
      error.value = errorCode(failure)
      retryAt.value = errorRetryAt(failure) ?? ''
      return undefined
    } finally {
      busy.value = false
      uncertain.value = mutation.uncertain
    }
  }

  return {
    busy: readonly(busy),
    error: readonly(error),
    /** The server's reopening time for the last rejection, or '' when it gave none. */
    retryAt: readonly(retryAt),
    uncertain: readonly(uncertain),
    /** Resolves to the result, or undefined when the write failed (see `error`). */
    run: <B, R>(signature: string, body: B, send: (body: B, key: string) => Promise<R>) => settle(() => mutation.run(signature, body, send)),
    retry: () => {
      if (error.value === 'write_response_unrecognized') {
        window.location.reload()
        return Promise.resolve(undefined)
      }
      return settle(() => mutation.retry())
    },
    dismiss: () => {
      if (!mutation.uncertain) error.value = ''
    },
  }
}

/** Track a non-idempotent read-only task such as a download. */
export function useTask() {
  const busy = ref(false)
  const error = ref('')
  async function run<R>(work: () => Promise<R>): Promise<R | undefined> {
    if (busy.value) return undefined
    busy.value = true
    error.value = ''
    try {
      return await work()
    } catch (failure) {
      error.value = errorCode(failure)
      return undefined
    } finally {
      busy.value = false
    }
  }
  return { busy: readonly(busy), error: readonly(error), run }
}
