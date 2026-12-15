import { computed, getCurrentScope, ref, toValue, watch, type MaybeRefOrGetter, type Ref } from 'vue'
import { hashKey, useQueryClient, type QueryClient, type QueryKey } from '@tanstack/vue-query'
import { staleTimes, type QueryScope } from '@stuhelper/sdk/query-keys'
import { errorCode } from '../api/errors'
import { useQueryScope } from '../query'

export type LoadStatus = 'idle' | 'loading' | 'ready' | 'error'

export interface ReadOptions {
  staleTime?: number
  immediate?: boolean
  enabled?: MaybeRefOrGetter<boolean>
  refetchOnMount?: boolean | 'always'
  queryClient?: QueryClient
}

export function useScopedRead<T>(
  keyFn: (scope: QueryScope) => QueryKey,
  options: ReadOptions,
  keep = false,
  fallback?: () => T | undefined,
) {
  const client = options.queryClient ?? useQueryClient()
  const owner = getCurrentScope()!
  const scope = useQueryScope()
  const key = computed(() => keyFn(scope.value))
  const automatic = options.immediate !== false
  const cleared = ref(!automatic)
  const allowed = computed(() => toValue(options.enabled) ?? true)
  if (automatic) watch(() => hashKey(key.value), () => { cleared.value = false })

  const settings = computed(() => {
    const queryKey = key.value
    // A new function per key prevents reuse of a memoized placeholder across scopes.
    function placeholderData(data: T | undefined, previous?: { queryKey: QueryKey; state: { status: string } }) {
      if (keep && previous?.state.status === 'success'
        && previous.queryKey[0] === queryKey[0] && previous.queryKey[1] === queryKey[1]) return data
      return fallback?.()
    }
    return {
      queryKey,
      staleTime: options.staleTime ?? staleTimes.feed,
      enabled: automatic && !cleared.value && allowed.value,
      refetchOnMount: options.refetchOnMount ?? true,
      placeholderData: keep || fallback ? placeholderData : undefined,
    }
  })

  const current = () => client.getQueryCache().find({ queryKey: key.value, exact: true })

  function clear() {
    if (!owner.active) return
    cleared.value = true
    current()?.reset()
  }

  function controls(query: {
    isPending: Ref<boolean>
    isFetching: Ref<boolean>
    isFetchingNextPage?: Ref<boolean>
    isError: Ref<boolean>
    error: Ref<unknown>
    refetch: (options: { throwOnError: boolean }) => Promise<unknown>
  }) {
    const status = computed<LoadStatus>(() => {
      if (cleared.value || !allowed.value) return 'idle'
      if (query.isPending.value || query.isFetchingNextPage?.value || (keep && query.isFetching.value)) return 'loading'
      return query.isError.value ? 'error' : 'ready'
    })
    const error = computed(() => status.value === 'error' ? errorCode(query.error.value) : '')

    async function reload(restart = false) {
      if (!owner.active) return
      cleared.value = false
      // refetch alone deduplicates an in-flight first load even when cancelRefetch is true.
      const target = current()
      if (keep && !restart) void target?.cancel({ silent: true })
      else target?.reset()
      try {
        await query.refetch({ throwOnError: true })
      } catch (failure) {
        // Only an explicit failed reload drops retained data on a transient error.
        if (keep && target && target.state.error === failure && target.state.data !== undefined) {
          target.setState({ data: undefined, dataUpdatedAt: 0 })
        }
      }
    }
    return { status, error, clear, reload: () => reload(), restart: () => reload(true) }
  }

  return { client, owner, key, cleared, settings, controls }
}
