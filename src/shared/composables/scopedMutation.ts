import { onScopeDispose, readonly, ref, type Ref } from 'vue'
import { useMutation as useTanstackMutation, useQueryClient, type QueryClient, type QueryKey } from '@tanstack/vue-query'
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
  return createRetainedMutation()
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
