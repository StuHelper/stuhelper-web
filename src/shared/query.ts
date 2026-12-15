import { computed, getCurrentInstance, inject, onBeforeUnmount, onDeactivated, watch, type InjectionKey } from 'vue'
import { defineStore } from 'pinia'
import * as v from 'valibot'
import { hashKey, QueryCache, QueryClient, useQueryClient } from '@tanstack/vue-query'
import {
  clearScopeQueries,
  queryKeys,
  resetAccountCache,
  staleTimes,
  type QueryScope,
} from '@stuhelper/sdk/query-keys'
import {
  createCatalogObjectBatcher,
  createPublicProfileBatcher,
  createReviewSummaryBatcher,
  type CatalogBatchObject,
  type PublicProfileBatchSummary,
  type ReviewBatchSummary,
} from '@stuhelper/sdk/batch'
import type { SdkClient } from '@stuhelper/sdk/domains/client'
import { ApiError } from './api/errors'
import { validatorOf } from './api/schema'
import { sessionKey, useSdk } from './session'
import { accessKey } from '../features/account/access'

export { clearScopeQueries, queryKeys, resetAccountCache, staleTimes, type QueryScope }

export function formatScopeKey(scope: QueryScope): string {
  return `${scope.principalId ?? 'anon'}::${scope.schoolId ?? 'none'}`
}

/**
 * Create the Web application's TanStack QueryClient with StuHelper defaults.
 * Retries stay disabled so 4xx/5xx/Guard errors surface deterministically without duplicate side effects.
 */
export function createWebQueryClient() {
  return new QueryClient({
    queryCache: new QueryCache({
      onError(error, query) {
        // TanStack only reports settled, non-cancelled fetches here. Clear this instance
        // without remounting its observers, losing the error, or triggering another fetch.
        const denied = error instanceof ApiError
          ? error.denied
          : error instanceof Error && 'code' in error && (error.code === 'forbidden' || error.code === 'unauthenticated')
        if (!denied) return
        summaryPreviews.delete(query.queryHash)
        if (query.state.data !== undefined) query.setState({ data: undefined, dataUpdatedAt: 0 })
      },
    }),
    defaultOptions: {
      queries: {
        staleTime: staleTimes.feed,
        gcTime: 10 * 60_000,
        retry: false,
        refetchOnWindowFocus: false,
      },
      mutations: {
        retry: false,
      },
    },
  })
}

/** Reactive (principalId, schoolId) scope used as the top-level tuple of every QueryKey. */
export function useQueryScope() {
  const hasInstance = Boolean(getCurrentInstance())
  const session = hasInstance ? inject(sessionKey, undefined) : undefined
  const access = hasInstance ? inject(accessKey, undefined) : undefined
  return computed<QueryScope>(() => ({
    principalId: session?.session.value?.profile.id ?? null,
    schoolId: access?.campus.value?.id || session?.session.value?.content_school_id || null,
  }))
}

/**
 * Pure local UI state store (Pinia).
 * Strictly holds client-only presentation preferences and ephemeral UI controls — never server responses.
 */
export const useUiStore = defineStore('ui', {
  state: () => ({
    quickViewId: '' as string,
    compactDensity: false,
  }),
  actions: {
    openQuickView(id: string) {
      this.quickViewId = id
    },
    closeQuickView() {
      this.quickViewId = ''
    },
  },
})

export interface WebBatchers {
  catalogObject: (id: string) => Promise<CatalogBatchObject | null>
  courseSummary: (id: string) => Promise<ReviewBatchSummary | null>
  teacherSummary: (id: string) => Promise<ReviewBatchSummary | null>
  publicProfile: (id: string) => Promise<PublicProfileBatchSummary | null>
  /** Abort and evict all queued/in-flight scope batchers (called on sign-out, account switch, or school switch). */
  reset: () => void
}

export const batchersKey: InjectionKey<WebBatchers> = Symbol('batchers')

const parseCatalogLookup = validatorOf(v.looseObject({
  items: v.array(v.looseObject({
    id: v.string(),
    kind: v.string(),
    name: v.string(),
  })),
  missing_ids: v.optional(v.array(v.string())),
})) as (value: unknown) => { items: CatalogBatchObject[]; missing_ids?: string[] }

const parseReviewSummaries = validatorOf(v.looseObject({
  items: v.array(v.looseObject({
    target_id: v.string(),
    kind: v.picklist(['course', 'teacher']),
    review_count: v.number(),
    recommendation: v.string(),
    dimensions: v.array(v.unknown()),
  })),
})) as (value: unknown) => { items: ReviewBatchSummary[] }

const parseProfileLookup = validatorOf(v.looseObject({
  items: v.array(v.looseObject({
    id: v.string(),
  })),
  missing_ids: v.optional(v.array(v.string())),
})) as (value: unknown) => { items: PublicProfileBatchSummary[]; missing_ids?: string[] }

interface ScopedBatchPool {
  controller: AbortController
  catalog: ReturnType<typeof createCatalogObjectBatcher>
  courseSummary: ReturnType<typeof createReviewSummaryBatcher>
  teacherSummary: ReturnType<typeof createReviewSummaryBatcher>
  publicProfile: ReturnType<typeof createPublicProfileBatcher>
}

function combineSignals(a: AbortSignal, b?: AbortSignal): AbortSignal {
  if (!b) return a
  return AbortSignal.any([a, b])
}

/**
 * Create scope-isolated @yornaath/batshit micro-batchers bound to the HTTP transport.
 * Each (principalId, schoolId) scope owns a dedicated batch pool and AbortController so concurrent
 * account or school switches can never coalesce IDs from two scopes into a single HTTP request (BATCH-LOOKUP-01).
 */
export function createWebBatchers(
  getSdk: () => SdkClient,
  getScope: () => QueryScope = () => ({ principalId: null, schoolId: null }),
): WebBatchers {
  const pools = new Map<string, ScopedBatchPool>()

  function getPool(): ScopedBatchPool {
    const scopeKey = formatScopeKey(getScope())
    const existing = pools.get(scopeKey)
    if (existing && !existing.controller.signal.aborted) return existing

    // Capture the SDK client at scope-pool creation time so switching scopes never mixes transports.
    const sdk = getSdk()
    const controller = new AbortController()
    const pool: ScopedBatchPool = {
      controller,
      catalog: createCatalogObjectBatcher(async (ids, signal) => {
        const data = await sdk.call(sdk.catalog.client.GET('/api/v1/catalog/objects/lookup', {
          params: { query: { ids: ids.join(',') } },
          signal: combineSignals(controller.signal, signal),
        }))
        return parseCatalogLookup(data)
      }),
      courseSummary: createReviewSummaryBatcher(async (ids, signal) => {
        const data = await sdk.call(sdk.reviews.client.GET('/api/v1/reviews/summaries', {
          params: { query: { kind: 'course', ids: ids.join(',') } },
          signal: combineSignals(controller.signal, signal),
        }))
        return parseReviewSummaries(data)
      }),
      teacherSummary: createReviewSummaryBatcher(async (ids, signal) => {
        const data = await sdk.call(sdk.reviews.client.GET('/api/v1/reviews/summaries', {
          params: { query: { kind: 'teacher', ids: ids.join(',') } },
          signal: combineSignals(controller.signal, signal),
        }))
        return parseReviewSummaries(data)
      }),
      publicProfile: createPublicProfileBatcher(async (ids, signal) => {
        const data = await sdk.call(sdk.profiles.client.GET('/api/v1/profiles/lookup', {
          params: { query: { ids: ids.join(',') } },
          signal: combineSignals(controller.signal, signal),
        }))
        return parseProfileLookup(data)
      }),
    }
    pools.set(scopeKey, pool)
    return pool
  }

  function reset() {
    for (const pool of pools.values()) {
      pool.controller.abort()
    }
    pools.clear()
  }

  return {
    catalogObject: (id) => getPool().catalog.fetch(id),
    courseSummary: (id) => getPool().courseSummary.fetch(id),
    teacherSummary: (id) => getPool().teacherSummary.fetch(id),
    publicProfile: (id) => getPool().publicProfile.fetch(id),
    reset,
  }
}

export function useBatchers(): WebBatchers {
  const injected = inject(batchersKey, undefined)
  if (injected) return injected
  const sdk = useSdk()
  const scope = useQueryScope()
  return createWebBatchers(() => sdk, () => scope.value)
}

/**
 * Ephemeral scope-bound preview cache for list-to-detail frame-0 placeholder rendering.
 * Never written into TanStack Query's authoritative cache so full `/summary` revalidation is never skipped.
 */
const maxPreviewEntries = 64
const summaryPreviews = new Map<string, { scope: string; data: unknown }>()

function previewKey(scope: QueryScope, id: string): string {
  return hashKey(queryKeys.catalog.summary(scope, id))
}

export function recordSummaryPreview<T>(scope: QueryScope, id: string, preview: T) {
  const key = previewKey(scope, id)
  if (summaryPreviews.has(key)) summaryPreviews.delete(key)
  summaryPreviews.set(key, { scope: formatScopeKey(scope), data: preview })
  if (summaryPreviews.size > maxPreviewEntries) {
    const oldest = summaryPreviews.keys().next().value
    if (oldest !== undefined) summaryPreviews.delete(oldest)
  }
}

export function peekSummaryPreview<T>(scope: QueryScope, id: string): T | undefined {
  return summaryPreviews.get(previewKey(scope, id))?.data as T | undefined
}

export function clearSummaryPreviews(scope?: QueryScope) {
  if (!scope) {
    summaryPreviews.clear()
    return
  }
  const target = formatScopeKey(scope)
  for (const [key, preview] of summaryPreviews) {
    if (preview.scope === target) summaryPreviews.delete(key)
  }
}

/**
 * Record a frame-0 list preview and prefetch full course/teacher `/summary` on hover (>= 120ms).
 * Captures (principalId, schoolId) at schedule time and cancels all pending timers on unmount,
 * KeepAlive deactivation, or scope change so stale rows can never leak into a new account or school.
 */
export function useDetailPrefetch() {
  const queryClient = useQueryClient()
  const scope = useQueryScope()
  const scopeKey = computed(() => formatScopeKey(scope.value))
  const timers = new Map<string, ReturnType<typeof setTimeout>>()

  function seedSummary<T>(id: string, seed: T) {
    recordSummaryPreview(scope.value, id, seed)
  }

  function cancelPrefetch(id: string) {
    const existing = timers.get(id)
    if (existing !== undefined) {
      clearTimeout(existing)
      timers.delete(id)
    }
  }

  function cancelAll() {
    for (const timer of timers.values()) clearTimeout(timer)
    timers.clear()
  }

  function schedulePrefetch<T>(id: string, seed: T, fetchFull: (signal?: AbortSignal) => Promise<T>, delayMs = 120) {
    cancelPrefetch(id)
    const capturedScope = scope.value
    const capturedKey = formatScopeKey(capturedScope)
    const timer = setTimeout(() => {
      timers.delete(id)
      // Abort if the account or school scope changed while waiting for the hover delay.
      if (formatScopeKey(scope.value) !== capturedKey) return
      recordSummaryPreview(capturedScope, id, seed)
      const key = queryKeys.catalog.summary(capturedScope, id)
      void queryClient.prefetchQuery({
        queryKey: key,
        queryFn: ({ signal }) => fetchFull(signal),
        staleTime: staleTimes.detail,
      })
    }, delayMs)
    timers.set(id, timer)
  }

  watch(scopeKey, cancelAll)
  onDeactivated(cancelAll)
  onBeforeUnmount(cancelAll)

  return { seedSummary, schedulePrefetch, cancelPrefetch, cancelAll }
}
