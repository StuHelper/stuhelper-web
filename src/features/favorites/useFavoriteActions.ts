import { useQueryClient, type InfiniteData } from '@tanstack/vue-query'
import { shallowRef } from 'vue'
import { useI18n } from 'vue-i18n'
import { errorCode } from '../../shared/api/errors'
import type { PageResult } from '../../shared/composables/async'
import { formatScopeKey, queryKeys, useQueryScope } from '../../shared/query'
import { toast } from '../../shared/ui/toast'
import { useErrorText } from '../../shared/ui/messages'
import { useFavoritesApi, type Favorite, type Folder as FolderRow } from './api'
import { favoriteOf, favoriteGeneration, rememberFavorite } from './state'

export function useFavoriteActions(
  reloadItems: () => Promise<void>,
  reloadFolders: () => Promise<void>,
  folderName: (row: FolderRow) => string,
) {
  const { t } = useI18n()
  const errorText = useErrorText()
  const api = useFavoritesApi()
  const queryClient = useQueryClient()
  const queryScope = useQueryScope()

  function captureScope() {
    const originScope = { ...queryScope.value }
    const key = formatScopeKey(originScope)
    const generation = favoriteGeneration()
    const stillSameAccount = () => favoriteGeneration() === generation && formatScopeKey(queryScope.value) === key
    return { originScope, stillSameAccount }
  }

  const working = shallowRef(new Set<string>())
  async function update(row: Favorite, stillSameAccount: () => boolean, work: () => Promise<void>) {
    if (working.value.has(row.id)) return
    working.value = new Set([...working.value, row.id])
    try {
      await work()
    } catch (failure) {
      if (stillSameAccount()) {
        toast(errorText(errorCode(failure)))
        void reloadItems()
      }
    } finally {
      working.value = new Set([...working.value].filter((id) => id !== row.id))
      if (stillSameAccount()) void reloadFolders()
    }
  }
  function replaceInCache(targetKey: readonly unknown[], rowId: string, next: Favorite | undefined) {
    queryClient.setQueryData<InfiniteData<PageResult<Favorite>, string>>(targetKey, (current) => {
      if (!current || current.pages.length === 0) return current
      return {
        pages: current.pages.map((p) => ({
          ...p,
          items: next
            ? p.items.map((item) => (item.id === rowId ? next : item))
            : p.items.filter((item) => item.id !== rowId),
        })),
        pageParams: [...current.pageParams],
      }
    })
  }
  async function removeFromScopeCaches(
    originScope: Parameters<typeof queryKeys.scopePrefix>[0],
    rowId: string,
    stillSameAccount: () => boolean,
  ) {
    const prefix = [...queryKeys.scopePrefix(originScope), 'favorites', 'items']
    // Cancel any in-flight pre-delete reads on other filters (e.g. "All Favorites") before updating/invalidating.
    await queryClient.cancelQueries({ queryKey: prefix })
    if (!stillSameAccount()) return false
    queryClient.setQueriesData<InfiniteData<PageResult<Favorite>, string>>({ queryKey: prefix }, (current) => {
      if (!current || current.pages.length === 0) return current
      return {
        pages: current.pages.map((p) => ({
          ...p,
          items: p.items.filter((item) => item.id !== rowId),
        })),
        pageParams: [...current.pageParams],
      }
    })
    void queryClient.invalidateQueries({ queryKey: prefix })
    return true
  }
  function move(row: Favorite, to: FolderRow) {
    const { originScope, stillSameAccount } = captureScope()
    const movedFolder = to.id !== row.folder_id
    void update(row, stillSameAccount, async () => {
      const moved = await api.move(row.id, { folder_id: to.id, revision: row.revision }, crypto.randomUUID())
      if (!stillSameAccount()) return
      const itemsPrefix = [...queryKeys.scopePrefix(originScope), 'favorites', 'items']
      if (movedFolder) {
        await queryClient.cancelQueries({ queryKey: itemsPrefix })
        if (!stillSameAccount()) return
      }
      rememberFavorite(row.kind, row.target_id, moved)
      for (const cached of queryClient.getQueryCache().findAll({ queryKey: itemsPrefix })) {
        const params = cached.queryKey[4] as { folder?: string } | undefined
        const queryFolder = params?.folder
        replaceInCache(
          cached.queryKey,
          row.id,
          queryFolder && queryFolder !== moved.folder_id ? undefined : moved,
        )
      }
      if (movedFolder) {
        void queryClient.invalidateQueries({ queryKey: itemsPrefix })
      }
      toast(t('favorites.movedTo', { p0: folderName(to) }), () => {
        const latest = favoriteOf(moved.kind, moved.target_id)
        if (!stillSameAccount() || latest?.id !== moved.id || latest.revision !== moved.revision) return
        void update(moved, stillSameAccount, async () => {
          const restored = await api.move(moved.id, { folder_id: row.folder_id, revision: moved.revision }, crypto.randomUUID())
          if (!stillSameAccount()) return
          await queryClient.cancelQueries({ queryKey: itemsPrefix })
          if (!stillSameAccount()) return
          rememberFavorite(restored.kind, restored.target_id, restored)
          void queryClient.invalidateQueries({ queryKey: itemsPrefix })
        })
      })
    })
  }
  function remove(row: Favorite) {
    const { originScope, stillSameAccount } = captureScope()
    void update(row, stillSameAccount, async () => {
      await api.remove(row.id, { revision: row.revision }, crypto.randomUUID())
      if (!stillSameAccount()) return
      if (!(await removeFromScopeCaches(originScope, row.id, stillSameAccount))) return
      if (!stillSameAccount()) return
      rememberFavorite(row.kind, row.target_id, null)
      // Undo saves the target again in its previous folder.
      toast(t('favorites.removed'), () => {
        if (!stillSameAccount() || favoriteOf(row.kind, row.target_id) !== null) return
        void update(row, stillSameAccount, async () => {
          const restored = await api.add({ kind: row.kind, target_id: row.target_id, folder_id: row.folder_id }, crypto.randomUUID())
          if (!stillSameAccount()) return
          const itemsPrefix = [...queryKeys.scopePrefix(originScope), 'favorites', 'items']
          await queryClient.cancelQueries({ queryKey: itemsPrefix })
          if (!stillSameAccount()) return
          rememberFavorite(row.kind, row.target_id, restored)
          void queryClient.invalidateQueries({ queryKey: itemsPrefix })
        })
      })
    })
  }

  return { working, move, remove }
}
