import { reactive, shallowRef } from 'vue'
import { errorCode } from '../../shared/api/errors'
import type { FavoritesClient, Favorite, FavoriteKind } from '@stuhelper/sdk/favorites'

/** Known favorite of a target: the record, null when not saved, undefined while unknown. */
type Entry = Favorite | null | undefined

// A toast may outlive the button that saved this item.
export const moveTarget = shallowRef<{ item: Favorite; profileId: string }>()

const known = reactive(new Map<string, Entry>())
const failed = reactive(new Set<string>())
const pending = new Map<FavoriteKind, Set<string>>()
const lookups = new Map<string, symbol>()
let scheduled = false
let generation = 0

const keyOf = (kind: FavoriteKind, target: string) => `${kind}:${target}`

export function favoriteGeneration() { return generation }

export function favoriteOf(kind: FavoriteKind, target: string): Entry {
  return known.get(keyOf(kind, target))
}

export function favoriteFailed(kind: FavoriteKind, target: string) {
  return failed.has(keyOf(kind, target))
}

export function rememberFavorite(kind: FavoriteKind, target: string, value: Favorite | null) {
  const key = keyOf(kind, target)
  pending.get(kind)?.delete(target)
  lookups.delete(key)
  known.set(key, value)
  failed.delete(key)
}

/**
 * Queue a state lookup. Buttons rendered in the same tick share one request per kind,
 * so a list of 30 courses costs one call instead of 30.
 */
export function requestFavorite(api: FavoritesClient, kind: FavoriteKind, target: string, refresh = false) {
  const key = keyOf(kind, target)
  if (!refresh && (known.has(key) || failed.has(key) || lookups.has(key))) return
  failed.delete(key)
  const set = pending.get(kind) ?? new Set<string>()
  set.add(target)
  pending.set(kind, set)
  if (scheduled) return
  scheduled = true
  const current = generation
  queueMicrotask(() => {
    if (current !== generation) return
    scheduled = false
    const batches = [...pending]
    pending.clear()
    for (const [batchKind, targets] of batches) void load(api, batchKind, [...targets])
  })
}

async function load(api: FavoritesClient, kind: FavoriteKind, targets: string[]) {
  if (!targets.length) return
  // One confirmed write supersedes just that target in a pending batch.
  const batch = Symbol()
  for (const target of targets) lookups.set(keyOf(kind, target), batch)
  let found: Map<string, Favorite> | undefined
  try {
    found = await api.lookup(kind, targets)
  } catch (failure) {
    if (errorCode(failure) === 'unauthenticated') found = new Map()
  }
  for (const target of targets) {
    const key = keyOf(kind, target)
    if (lookups.get(key) !== batch) continue
    if (found) rememberFavorite(kind, target, found.get(target) ?? null)
    else {
      lookups.delete(key)
      failed.add(key)
    }
  }
}

/** Forget every known state, for example after signing out. */
export function resetFavorites() {
  moveTarget.value = undefined
  generation++
  scheduled = false
  pending.clear()
  lookups.clear()
  known.clear()
  failed.clear()
}

export function forgetFolderFavorites(folder: string) {
  for (const [key, item] of known) {
    if (item?.folder_id === folder) known.delete(key)
  }
}
