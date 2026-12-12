import { createRequestScope } from './requestScope'
import { computed, isRef, onScopeDispose, readonly, ref, toValue, watch, type MaybeRefOrGetter, type Ref } from 'vue'
import { useQuery, useQueryClient, type QueryClient, type QueryKey } from '@tanstack/vue-query'
import { staleTimes, type QueryScope } from '@stuhelper/sdk/query-keys'
import { ApiError, errorCode } from '../api/errors'
import { UNDEFINED_DATA, useQueryScope } from '../query'
import { claimFetchToken, isCurrentFetchToken, sameScopeKey } from './fetchOwnership'

export { type PageResult, type ScopedInfiniteQueryOptions, useScopedInfiniteQuery } from './infiniteQuery'
export { type ActionState, type ScopedMutationOptions, createRetainedMutation, useMutation, useScopedMutation, useTask } from './scopedMutation'

export type LoadStatus = 'idle' | 'loading' | 'ready' | 'error'

export function useRequestScope() {
  const scope = createRequestScope()
  onScopeDispose(scope.cancel)
  return scope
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
