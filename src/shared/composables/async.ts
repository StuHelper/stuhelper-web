import { computed, onScopeDispose, type Ref } from 'vue'
import { useQuery, type QueryKey, type UseQueryOptions } from '@tanstack/vue-query'
import type { QueryScope } from '@stuhelper/sdk/query-keys'
import { createRequestScope } from './requestScope'
import { useScopedRead, type ReadOptions } from './scopedRead'

export type { LoadStatus } from './scopedRead'
export { type PageResult, type ScopedInfiniteQueryOptions, useScopedInfiniteQuery } from './infiniteQuery'
export { type ActionState, type ScopedMutationOptions, createRetainedMutation, useMutation, useScopedMutation, useTask } from './scopedMutation'

export function useRequestScope() {
  const scope = createRequestScope()
  onScopeDispose(scope.cancel)
  return scope
}

type PollInterval<T> = number | false | ((query: { state: { data: T | undefined; status: string } }) => number | false | undefined)

export interface ScopedQueryOptions<T = unknown> extends ReadOptions {
  gcTime?: number
  keepData?: boolean
  fallbackPlaceholder?: () => T | undefined
  refetchInterval?: PollInterval<T> | Readonly<Ref<PollInterval<T>>>
  refetchIntervalInBackground?: boolean
}

export function useScopedQuery<T extends NonNullable<unknown> | null>(
  keyFn: (scope: QueryScope) => QueryKey,
  loader: (signal: AbortSignal) => Promise<T>,
  options: ScopedQueryOptions<T> = {},
) {
  const read = useScopedRead(keyFn, options, options.keepData, options.fallbackPlaceholder)
  const query = useQuery<T>(() => ({
    ...read.settings.value,
    queryFn: ({ signal }) => loader(signal),
    ...(options.gcTime !== undefined && { gcTime: options.gcTime }),
    refetchInterval: options.refetchInterval,
    refetchIntervalInBackground: options.refetchIntervalInBackground,
  } as UseQueryOptions<T>), read.client)

  const { status, error, reload, clear } = read.controls(query)
  const data = computed<T | undefined>({
    get: () => read.cleared.value || query.isError.value ? undefined : query.data.value,
    set(next) {
      if (!read.owner.active) return
      if (next === undefined) return clear()
      read.cleared.value = false
      read.client.setQueryData(read.key.value, next)
    },
  })

  return { data, status, error, isFetching: query.isFetching, reload, clear, query }
}
