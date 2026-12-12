import type { QueryClient, QueryKey } from '@tanstack/vue-query'

// Bind per-fetch ownership tokens directly to live Query instances via WeakMap so GC, sign-out,
// and school switches automatically reclaim entries without retaining query key strings.
const fetchTokensByQuery = new WeakMap<object, number>()
let globalFetchSeq = 0

export function claimFetchToken(queryInstance: object | undefined): number {
  const token = ++globalFetchSeq
  if (queryInstance) fetchTokensByQuery.set(queryInstance, token)
  return token
}

export function isCurrentFetchToken(queryClient: QueryClient, queryKey: QueryKey, originQuery: object | undefined, token: number): boolean {
  if (!originQuery) return false
  const liveQuery = queryClient.getQueryCache().find({ queryKey, exact: true })
  return liveQuery === originQuery && fetchTokensByQuery.get(originQuery) === token
}

export function sameScopeKey(a: QueryKey, b: QueryKey): boolean {
  return a.length >= 2 && b.length >= 2 && a[0] === b[0] && a[1] === b[1]
}
