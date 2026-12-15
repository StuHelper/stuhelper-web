import { computed, getCurrentScope, hasInjectionContext, inject, readonly, ref, type Ref } from 'vue'
import { useMutation as useTanstackMutation, useQueryClient, VUE_QUERY_CLIENT, type QueryClient, type QueryKey } from '@tanstack/vue-query'
import type { QueryScope } from '@stuhelper/sdk/query-keys'
import { ApiError, errorCode, errorRetryAt } from '../api/errors'
import { Mutation } from '../api/mutation'
import { formatScopeKey, useQueryScope } from '../query'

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

// The SDK owns the original body, send function and key. Keep the corresponding
// success hook with its originating scope even when a different command is rejected.
export function useScopedMutation(options: ScopedMutationOptions = {}) {
  const queryClient = options.queryClient ?? useQueryClient()
  const scope = useQueryScope()
  const owner = getCurrentScope()!
  const mutation = new Mutation()
  const uncertain = ref(false)
  let pending: { scope: QueryScope; onSuccess?: (scope: QueryScope) => void } | undefined

  // Only one write can be pending. Neither variables nor receipts enter MutationCache.
  let execute: (() => Promise<void>) | undefined
  const runner = useTanstackMutation({
    mutationFn: async () => {
      const send = execute
      execute = undefined
      if (!send || !owner.active) throw new ApiError('cancelled')
      await send()
    },
    gcTime: 0,
    networkMode: 'always',
  }, queryClient)
  const error = computed(() => runner.error.value ? errorCode(runner.error.value) : '')
  const retryAt = computed(() => errorRetryAt(runner.error.value) ?? '')

  async function settle<R>(work: () => Promise<R>, onSuccess?: (scope: QueryScope) => void) {
    if (!owner.active || runner.isPending.value) return
    const command = pending ?? { scope: scope.value, onSuccess }
    const current = () => formatScopeKey(scope.value) === formatScopeKey(command.scope)
    let result: R | undefined
    execute = async () => {
      if (!current()) throw new ApiError('cancelled')
      try {
        result = await work()
        command.onSuccess?.(command.scope)
        options.onSuccess?.(command.scope)
        for (const queryKey of options.invalidateKeys?.(command.scope) ?? []) {
          void queryClient.invalidateQueries({ queryKey })
        }
      } finally {
        pending = mutation.uncertain ? command : undefined
        uncertain.value = mutation.uncertain
      }
    }
    try {
      await runner.mutateAsync()
      if (owner.active && current()) return result
    } catch {
      // The observer exposes the failure for the form.
    }
  }

  return {
    busy: runner.isPending,
    error,
    retryAt,
    uncertain: readonly(uncertain),
    run: <B, R>(
      signature: string,
      body: B,
      send: (body: B, key: string) => Promise<R>,
      runOptions?: { onSuccess?: (scope: QueryScope) => void },
    ) => settle(() => mutation.run(signature, body, send), runOptions?.onSuccess),
    retry: async () => {
      if (error.value === 'write_response_unrecognized') return window.location.reload()
      if (mutation.uncertain) return settle(() => mutation.retry())
    },
    dismiss: () => {
      if (!mutation.uncertain && !runner.isPending.value) runner.reset()
    },
  }
}

export function useMutation(options: ScopedMutationOptions = {}) {
  const queryClient = options.queryClient ?? (hasInjectionContext() ? inject<QueryClient | undefined>(VUE_QUERY_CLIENT, undefined) : undefined)
  return queryClient ? useScopedMutation({ ...options, queryClient }) : createRetainedMutation()
}

// Drafts own pending and uncertain writes across component unmounts.
// Do not attach the retry state to a component-owned query observer.
export function createRetainedMutation() {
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
      uncertain.value = mutation.uncertain
      busy.value = false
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
