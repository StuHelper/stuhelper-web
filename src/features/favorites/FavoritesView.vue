<script setup lang="ts">
import { BookOpen, FileText, Folder, FolderPlus, Layers, MoreHorizontal, Pencil, Trash2, UserRound } from 'lucide-vue-next'
import { DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuPortal, DropdownMenuRoot, DropdownMenuSeparator, DropdownMenuTrigger } from 'reka-ui'
import { useQueryClient, type InfiniteData } from '@tanstack/vue-query'
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink } from 'vue-router'
import { useFormat } from '../../app/i18n'
import { ApiError, errorCode } from '../../shared/api/errors'
import { useScopedInfiniteQuery, useScopedQuery, type PageResult } from '../../shared/composables/async'
import { usePageFilters } from '../../shared/pageFilters'
import { formatScopeKey, queryKeys, staleTimes, useBatchers, useQueryScope } from '../../shared/query'
import AppSelect from '../../shared/ui/AppSelect.vue'
import AsyncState from '../../shared/ui/AsyncState.vue'
import ConfirmDialog from '../../shared/ui/ConfirmDialog.vue'
import PagedState from '../../shared/ui/PagedState.vue'
import SearchField from '../../shared/ui/SearchField.vue'
import EmptyState from '../../shared/ui/EmptyState.vue'
import { useEdgeFade } from '../../shared/composables/edgeFade'
import TabBar from '../../shared/ui/TabBar.vue'
import { toast } from '../../shared/ui/toast'
import { useErrorText } from '../../shared/ui/messages'
import { subjectPath } from '../academic/paths'
import MeLayout from '../account/MeLayout.vue'
import { useFavoritesApi, type Favorite, type FavoriteKind, type FavoriteSort, type Folder as FolderRow } from './api'
import { favoriteOf, favoriteGeneration, forgetFolderFavorites, rememberFavorite } from './state'

// The caller's favorites and folders. Titles are the snapshots the favorites module keeps,
// so the page works without content admission; details stay behind the original pages.
const { t } = useI18n()
const format = useFormat()
const errorText = useErrorText()
const api = useFavoritesApi()
const batchers = useBatchers()
const queryClient = useQueryClient()
const queryScope = useQueryScope()

const page = usePageFilters(['folder', 'kind', 'q', 'sort'] as const)
const validKinds = ['all', 'course', 'teacher', 'resource'] as const
const initialKind = page.values.value.kind
const initialSort = page.values.value.sort
const folder = ref(page.values.value.folder)
const kind = ref<'all' | FavoriteKind>((validKinds as readonly string[]).includes(initialKind) ? (initialKind as 'all' | FavoriteKind) : 'all')
const q = ref(page.values.value.q)
const query = ref(page.values.value.q)
const sort = ref<FavoriteSort>(initialSort === 'name' ? 'name' : 'newest')

const folders = useScopedQuery(
  (scope) => queryKeys.favorites.folders(scope),
  (signal) => api.allFolders(signal),
  { keepData: true, staleTime: staleTimes.feed },
)
const folderRows = computed(() => folders.data.value ?? [])
const total = computed(() => folderRows.value.reduce((sum, row) => sum + row.item_count, 0))
const defaultFolder = computed(() => folderRows.value.find((row) => row.is_default))
const folderName = (row: Pick<FolderRow, 'name' | 'is_default'>) => (row.is_default && !row.name ? t('favorites.defaultFolder') : row.name)
const selected = computed(() => folderRows.value.find((row) => row.id === folder.value))
const heading = computed(() => (selected.value ? folderName(selected.value) : t('favorites.all')))

const rows = useScopedInfiniteQuery<Favorite>(
  (scope) => queryKeys.favorites.items(scope, {
    folder: folder.value || undefined,
    kind: kind.value === 'all' ? undefined : kind.value,
    q: query.value || undefined,
    sort: sort.value,
  }),
  async (after, signal) => {
    const result = await api.items({ after, folder_id: folder.value || undefined, kind: kind.value === 'all' ? undefined : kind.value, q: query.value || undefined, sort: sort.value }, signal)
    return { items: result.items, next: result.next ?? '' }
  },
  { keepRows: true, staleTime: staleTimes.feed },
)
// Only resolve catalog entries without a stored snapshot. A lookup belongs to the
// current school and account, even when another school uses the same target id.
const missingTitles = computed(() => rows.items.value
  .filter(row => row.kind !== 'resource' && !row.title)
  .map(row => row.target_id).sort())
const resolvedTitles = useScopedQuery(
  scope => [...queryKeys.catalog.all(scope), 'favorite-titles', missingTitles.value],
  async () => {
    const ids = missingTitles.value
    const results = await Promise.allSettled(ids.map(id => batchers.catalogObject(id)))
    const names = new Map<string, string>()
    results.forEach((result, index) => {
      if (result.status === 'fulfilled' && result.value?.name) names.set(ids[index]!, result.value.name)
    })
    return names
  },
  { keepData: true, enabled: computed(() => missingTitles.value.length > 0), staleTime: staleTimes.detail },
)
watch([folder, kind, query, sort], () => {
  page.replace({
    folder: folder.value || undefined,
    kind: kind.value === 'all' ? undefined : kind.value,
    q: query.value || undefined,
    sort: sort.value === 'newest' ? undefined : sort.value,
  })
})
// Searching waits for a short pause in typing so each keystroke does not send a request.
let typing: ReturnType<typeof setTimeout> | undefined
watch(q, (value) => {
  clearTimeout(typing)
  typing = setTimeout(() => { query.value = value.trim() }, 300)
})
onBeforeUnmount(() => clearTimeout(typing))

const tabs = computed(() => ([['all', 'kindAll'], ['course', 'kindCourse'], ['teacher', 'kindTeacher'], ['resource', 'kindResource']] as const).map(([value, label]) => ({ value, label: t(`favorites.${label}`) })))
const icons = { course: BookOpen, teacher: UserRound, resource: FileText }
const tiles: Record<FavoriteKind, string> = { course: 'var(--c-blue)', teacher: 'var(--c-purple)', resource: 'var(--c-orange)' }
const kindLabel = (value: FavoriteKind) => t(`favorites.${value === 'course' ? 'kindCourse' : value === 'teacher' ? 'kindTeacher' : 'kindResource'}`)
const target = (row: Favorite) => row.kind === 'resource'
  ? `/resources/items/${encodeURIComponent(row.target_id)}`
  : subjectPath(row.kind, row.target_id)
const title = (row: Favorite) => row.title || (row.kind !== 'resource' && resolvedTitles.data.value?.get(row.target_id)) || t('favorites.untitled')
const folderOf = (id: string) => folderRows.value.find((row) => row.id === id)

// Creating and renaming use the same inline field in the folder list.
const folderNav = ref<HTMLElement>()
const folderFade = useEdgeFade(folderNav)
const allButton = ref<HTMLButtonElement>()
const editing = ref<'new' | { folderId: string }>()
const editedFolder = computed(() => typeof editing.value === 'object' ? folderOf(editing.value.folderId) : undefined)
const name = ref('')
const saving = ref(false)
const nameError = ref('')
const normalizedName = computed(() => name.value.trim().normalize('NFC'))
const nameLength = computed(() => [...normalizedName.value].length)
const nameIssue = computed(() => {
  if (nameLength.value > 20) return t('favorites.folderNameTooLong', { max: 20 })
  if (normalizedName.value && folderRows.value.some((row) =>
    row.name === normalizedName.value && row.id !== editedFolder.value?.id)) return t('favorites.folderNameTaken')
  return ''
})
watch(name, () => { nameError.value = '' })
const nameValid = computed(() => !nameIssue.value && (nameLength.value > 0 || editedFolder.value?.is_default))
function focusInput() {
  void nextTick(() => {
    const field = folderNav.value?.querySelector<HTMLInputElement>('.folder-input')
    field?.focus()
    field?.select()
  })
}
function startEdit(target?: FolderRow) {
  editing.value = target ? { folderId: target.id } : 'new'
  nameError.value = ''
  name.value = target?.name ?? ''
  focusInput()
}
async function saveEdit() {
  if (!nameValid.value || saving.value || folders.status.value !== 'ready') return
  const current = editedFolder.value
  if (editing.value !== 'new' && !current) return
  if (current?.name === normalizedName.value) {
    editing.value = undefined
    return
  }
  saving.value = true
  try {
    const saved = current
      ? await api.renameFolder(current.id, { name: normalizedName.value, revision: current.revision }, crypto.randomUUID())
      : await api.createFolder({ name: normalizedName.value }, crypto.randomUUID())
    toast(t(current ? 'favorites.folderRenamed' : 'favorites.folderCreated'))
    editing.value = undefined
    await folders.reload()
    if (!current) folder.value = saved.id
  } catch (failure) {
    const reason = failure instanceof ApiError ? failure.details?.reason : undefined
    if (reason === 'revision_conflict') {
      await folders.reload()
      nameError.value = t('favorites.folderRevisionChanged')
    } else {
      nameError.value = reason === 'folder_name_conflict' ? t('favorites.folderNameTaken') : errorText(errorCode(failure))
    }
  } finally {
    saving.value = false
  }
}
// After the keyboard ends editing, focus returns to the row. A click elsewhere keeps its new focus.
function restoreFocus() {
  void nextTick(() => { (folderNav.value?.querySelector<HTMLElement>('.folder[aria-pressed="true"]') ?? allButton.value)?.focus() })
}
async function editKeydown(event: KeyboardEvent) {
  // While an input method is composing, Enter confirms a candidate and Escape cancels it.
  if (event.isComposing) return
  if (event.key === 'Enter') {
    event.preventDefault()
    await saveEdit()
    if (!editing.value) restoreFocus()
  } else if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    editing.value = undefined
    restoreFocus()
  }
}
function editBlur() {
  if (!editing.value || saving.value || nameError.value) return
  if (nameValid.value) void saveEdit()
  else editing.value = undefined
}
const deletingFolder = ref<FolderRow>()
const deletingBusy = ref(false)
function requestRemoveFolder() {
  const current = selected.value
  if (!current || current.is_default) return
  deletingFolder.value = current
}
async function confirmRemoveFolder() {
  const current = deletingFolder.value
  if (!current || current.is_default || deletingBusy.value) return
  const originScope = { ...queryScope.value }
  const originScopeStr = formatScopeKey(originScope)
  const originGen = favoriteGeneration()
  const stillSameAccount = () => favoriteGeneration() === originGen && formatScopeKey(queryScope.value) === originScopeStr
  deletingBusy.value = true
  try {
    await api.deleteFolder(current.id, { revision: current.revision }, crypto.randomUUID())
    if (!stillSameAccount()) return
    const itemsPrefix = [...queryKeys.scopePrefix(originScope), 'favorites', 'items']
    await queryClient.cancelQueries({ queryKey: itemsPrefix })
    if (!stillSameAccount()) return
    forgetFolderFavorites(current.id)
    if (folder.value === current.id) folder.value = ''
    deletingFolder.value = undefined
    void queryClient.invalidateQueries({ queryKey: itemsPrefix })
    toast(t('favorites.folderDeleted', { p0: folderName(current), p1: defaultFolder.value ? folderName(defaultFolder.value) : t('favorites.defaultFolder') }))
    await folders.reload()
  } catch (failure) {
    if (stillSameAccount()) toast(errorText(errorCode(failure)))
  } finally {
    deletingBusy.value = false
  }
}
// On phones the folder list scrolls sideways; keep the selected folder's menu button in view.
watch(folder, () => { folderNav.value?.querySelector('.folder-more')?.closest('.folder-row')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }) }, { flush: 'post' })
// Menu items either hide the trigger or move focus into the rename field, so focus is placed here.
function menuClosed(event: Event) {
  if (editing.value) {
    event.preventDefault()
    focusInput()
  } else if (!folder.value) {
    event.preventDefault()
    allButton.value?.focus()
  }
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
      void rows.reload()
    }
  } finally {
    working.value = new Set([...working.value].filter((id) => id !== row.id))
    if (stillSameAccount()) void folders.reload()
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
  const originScope = { ...queryScope.value }
  const originScopeStr = formatScopeKey(originScope)
  const originGen = favoriteGeneration()
  const movedFolder = to.id !== row.folder_id
  const stillSameAccount = () => favoriteGeneration() === originGen && formatScopeKey(queryScope.value) === originScopeStr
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
  const originScope = { ...queryScope.value }
  const originScopeStr = formatScopeKey(originScope)
  const originGen = favoriteGeneration()
  const stillSameAccount = () => favoriteGeneration() === originGen && formatScopeKey(queryScope.value) === originScopeStr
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
</script>

<template>
  <MeLayout
    :title="t('favorites.title')"
    :description="folders.data.value ? t('favorites.summary', { p0: format.number(total), p1: format.number(folderRows.length) }) : ''"
  >
    <AsyncState
      :status="folders.status.value"
      :refreshing="folders.status.value === 'loading' && !!folders.data.value"
      :error="folders.error.value"
      @retry="folders.reload()"
    >
      <div class="favorites">
        <div class="layout">
          <aside class="side">
            <!-- On narrow screens the folders scroll sideways; the hidden edge fades out. -->
            <nav
              ref="folderNav"
              class="folders"
              :class="{ 'fade-start': folderFade.start.value, 'fade-end': folderFade.end.value }"
              :aria-label="t('favorites.folders')"
              @scroll.passive="folderFade.measure"
            >
              <button
                ref="allButton"
                class="folder"
                type="button"
                :aria-pressed="!folder"
                @click="folder = ''"
              >
                <Layers aria-hidden="true" /><span class="truncate">{{ t('favorites.all') }}</span><small>{{ format.number(total) }}</small>
              </button>
              <div
                v-for="x in folderRows"
                :key="x.id"
                class="folder-row"
              >
                <div
                  v-if="editedFolder?.id === x.id"
                  class="folder folder-editing"
                >
                  <Folder aria-hidden="true" />
                  <input
                    v-model="name"
                    class="folder-input"
                    :aria-label="t('favorites.renameFolder', { p0: folderName(x) })"
                    :aria-invalid="!!nameIssue || !!nameError"
                    :aria-describedby="nameIssue || nameError ? 'folder-name-error' : undefined"
                    :disabled="saving"
                    @keydown="editKeydown"
                    @blur="editBlur"
                  >
                </div>
                <button
                  v-else
                  class="folder"
                  type="button"
                  :aria-pressed="folder === x.id"
                  @click="folder = x.id"
                >
                  <Folder aria-hidden="true" /><span class="truncate">{{ folderName(x) }}</span><small>{{ format.number(x.item_count) }}</small>
                </button>
                <DropdownMenuRoot
                  v-if="folder === x.id && editedFolder?.id !== x.id"
                  :modal="false"
                >
                  <DropdownMenuTrigger
                    class="btn btn-sm btn-icon plain folder-more"
                    :aria-label="t('favorites.manageFolderItem', { p0: folderName(x) })"
                    :title="t('favorites.manageFolder')"
                    :disabled="saving"
                  >
                    <MoreHorizontal aria-hidden="true" />
                  </DropdownMenuTrigger>
                  <DropdownMenuPortal>
                    <DropdownMenuContent
                      class="menu"
                      align="start"
                      :side-offset="6"
                      @close-auto-focus="menuClosed"
                    >
                      <DropdownMenuItem
                        class="menu-item"
                        @select="startEdit(x)"
                      >
                        <Pencil aria-hidden="true" />{{ t('favorites.rename') }}
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        v-if="!x.is_default"
                        class="menu-item"
                        @select="requestRemoveFolder"
                      >
                        <Trash2 aria-hidden="true" />{{ t('favorites.deleteFolder') }}
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenuPortal>
                </DropdownMenuRoot>
              </div>
              <div
                v-if="editing === 'new'"
                class="folder-row"
              >
                <div class="folder folder-editing">
                  <FolderPlus aria-hidden="true" />
                  <input
                    v-model="name"
                    class="folder-input"
                    :aria-label="t('favorites.newFolderName')"
                    :aria-invalid="!!nameIssue || !!nameError"
                    :aria-describedby="nameIssue || nameError ? 'folder-name-error' : undefined"
                    :placeholder="t('favorites.folderName')"
                    :disabled="saving"
                    @keydown="editKeydown"
                    @blur="editBlur"
                  >
                </div>
              </div>
              <button
                v-else
                class="folder add"
                type="button"
                :disabled="saving"
                @click="startEdit()"
              >
                <FolderPlus aria-hidden="true" /><span>{{ t('favorites.newFolder') }}</span>
              </button>
            </nav>
            <p
              v-if="editing && (nameIssue || nameError)"
              id="folder-name-error"
              class="error small"
              role="alert"
            >
              {{ nameIssue || nameError }}
            </p>
          </aside>

          <section
            class="main stack"
            :aria-label="heading"
          >
            <div class="row-between">
              <h2 class="d-title">
                {{ heading }}
              </h2>
              <AppSelect
                v-model="sort"
                class="select sort"
                :aria-label="t('favorites.sort')"
              >
                <option value="newest">
                  {{ t('favorites.newest') }}
                </option>
                <option value="name">
                  {{ t('favorites.byName') }}
                </option>
              </AppSelect>
            </div>
            <div class="toolbar">
              <TabBar
                v-model="kind"
                :tabs="tabs"
                :label="t('favorites.kind')"
                id-prefix="favorite"
              />
              <SearchField
                v-model="q"
                maxlength="100"
                :aria-label="t('favorites.search')"
                :placeholder="t('favorites.search')"
              />
            </div>

            <div
              id="favorite-panel"
              role="tabpanel"
              :aria-labelledby="`favorite-tab-${kind}`"
            >
              <PagedState
                :status="rows.status.value"
                :error="rows.error.value"
                :count="rows.items.value.length"
                :next="rows.next.value"
                :appending="rows.appending.value"
                @retry="rows.reload()"
                @more="rows.loadMore()"
              >
                <template #empty>
                  <EmptyState
                    v-if="query"
                    class="card"
                    tone="search"
                    :text="t('favorites.noMatch', { p0: query })"
                  >
                    <button
                      class="btn btn-sm"
                      type="button"
                      @click="q = ''; query = ''"
                    >
                      {{ t('favorites.clearSearch') }}
                    </button>
                  </EmptyState>
                  <EmptyState
                    v-else
                    class="card"
                    :icon="Folder"
                    :text="selected ? t('favorites.folderEmpty', { p0: heading }) : t('favorites.empty')"
                    :hint="t('favorites.emptyHint')"
                  >
                    <RouterLink
                      class="btn btn-sm btn-primary"
                      to="/courses"
                    >
                      {{ t('favorites.browseCourses') }}
                    </RouterLink>
                  </EmptyState>
                </template>
                <!-- One saved item per row: the title opens it directly, the second line says what it is,
                     which folder holds it and when it was saved. Moving and removing are in the row menu. -->
                <TransitionGroup
                  tag="ul"
                  name="fav"
                  class="rows"
                >
                  <li
                    v-for="f in rows.items.value"
                    :key="f.id"
                  >
                    <div class="row-item fav">
                      <span
                        class="icon-tile"
                        :style="{ '--tile': tiles[f.kind] }"
                      ><component
                        :is="icons[f.kind]"
                        aria-hidden="true"
                      /></span>
                      <div class="row-main">
                        <RouterLink
                          class="row-title ugc"
                          dir="auto"
                          :to="target(f)"
                        >
                          {{ title(f) }}
                        </RouterLink>
                        <p class="row-meta">
                          <span>{{ kindLabel(f.kind) }}</span>
                          <bdi
                            v-if="!folder && folderOf(f.folder_id)"
                            class="wrap"
                          >{{ folderName(folderOf(f.folder_id)!) }}</bdi>
                          <span class="optional">{{ t('favorites.savedAt', { p0: format.ago(f.created_at) }) }}</span>
                        </p>
                      </div>
                      <div class="row-end">
                        <DropdownMenuRoot :modal="false">
                          <DropdownMenuTrigger
                            class="btn btn-sm btn-icon plain row-menu"
                            :aria-label="t('favorites.manageItem', { p0: title(f) })"
                            :disabled="working.has(f.id)"
                          >
                            <MoreHorizontal aria-hidden="true" />
                          </DropdownMenuTrigger>
                          <DropdownMenuPortal>
                            <DropdownMenuContent
                              class="menu"
                              align="end"
                              :side-offset="6"
                            >
                              <DropdownMenuLabel class="menu-label">
                                {{ t('favorites.moveTo') }}
                              </DropdownMenuLabel>
                              <DropdownMenuItem
                                v-for="x in folderRows.filter((y) => y.id !== f.folder_id)"
                                :key="x.id"
                                class="menu-item"
                                @select="move(f, x)"
                              >
                                <Folder aria-hidden="true" />{{ folderName(x) }}
                              </DropdownMenuItem>
                              <DropdownMenuSeparator class="menu-sep" />
                              <DropdownMenuItem
                                class="menu-item"
                                @select="remove(f)"
                              >
                                <Trash2 aria-hidden="true" />{{ t('favorites.remove') }}
                              </DropdownMenuItem>
                            </DropdownMenuContent>
                          </DropdownMenuPortal>
                        </DropdownMenuRoot>
                      </div>
                    </div>
                  </li>
                </TransitionGroup>
              </PagedState>
            </div>
          </section>
        </div>
      </div>
    </AsyncState>
    <ConfirmDialog
      :open="!!deletingFolder"
      :title="t('favorites.deleteFolder')"
      :message="deletingFolder ? t('favorites.deleteFolderConfirm', { p0: folderName(deletingFolder), p1: defaultFolder ? folderName(defaultFolder) : t('favorites.defaultFolder') }) : ''"
      :confirm-label="t('favorites.deleteFolder')"
      danger
      :busy="deletingBusy"
      @confirm="void confirmRemoveFolder()"
      @cancel="deletingFolder = undefined"
    />
  </MeLayout>
</template>

<style scoped>
/* 收藏页放在个人中心框架里，文件夹栏按内容区宽度而不是窗口宽度切换成竖排。 */
.favorites { container-type: inline-size; }
.layout { display: grid; gap: 1rem; }
.side { display: grid; grid-template-columns: minmax(0, 1fr); gap: .5rem; min-width: 0; align-content: start; }
.folders { display: flex; gap: .375rem; overflow-x: auto; scrollbar-width: none; }
.folder { display: inline-flex; flex: none; align-items: center; gap: .5rem; min-height: 38px; padding: .25rem .75rem; border: 0; border-radius: var(--pill); background: var(--fill); color: var(--label); font: inherit; font-size: .875rem; text-align: start; cursor: pointer; transition: background-color .15s, color .15s; }
.folder svg { flex: none; width: 1rem; height: 1rem; color: var(--label-3); }
.folder small { color: var(--label-3); font-size: .75rem; font-variant-numeric: tabular-nums; }
.folder:hover { background: var(--fill-strong); }
.folder-row { position: relative; display: inline-flex; flex: none; min-width: 0; }
/* The selected folder shows its menu button where the count was. */
.folder[aria-pressed="true"]:has(+ .folder-more) { padding-inline-end: 2.25rem; }
.folder[aria-pressed="true"]:has(+ .folder-more) small { display: none; }
.folder-editing { width: 11rem; background: var(--surface); box-shadow: inset 0 0 0 1.5px var(--accent); cursor: text; }
.folder-editing:hover { background: var(--surface); }
.folder-editing svg { color: var(--accent); }
.folder-editing:has([aria-invalid="true"]) { box-shadow: inset 0 0 0 1.5px var(--danger); }
.folder-input { flex: 1; width: 100%; min-width: 0; padding: 0; border: 0; outline: 0; background: transparent; color: var(--label); font: inherit; }
.btn.folder-more { position: absolute; inset-block-start: 50%; inset-inline-end: .25rem; width: 30px; min-height: 30px; margin-block-start: -15px; color: var(--accent); }
.folder[aria-pressed="true"] { background: var(--accent-soft); color: var(--accent); font-weight: 550; }
.folder[aria-pressed="true"] svg, .folder[aria-pressed="true"] small { color: var(--accent); }
.add { color: var(--label-2); }
.error { flex-basis: 100%; color: var(--danger); }
.main { min-width: 0; align-self: start; }
.plain { flex: none; background: transparent; color: var(--label-2); }
.plain:hover { background: var(--fill); }
.sort { width: auto; }
.toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: .625rem; }
.toolbar .d-search { flex: 1 1 12rem; }
.toolbar .d-search :deep(input) { height: 38px; font-size: .9375rem; }
.rows { position: relative; }
.fav .icon-tile { width: 28px; height: 28px; }
.fav .icon-tile svg { width: 16px; height: 16px; }
@media (pointer: coarse) { .row-menu { width: 40px; min-height: 40px; } }
.folders { --fade-start: right; --fade-end: left; }
.folders:dir(rtl) { --fade-start: left; --fade-end: right; }
.folders.fade-end { mask-image: linear-gradient(to var(--fade-end), transparent, #000 24px); }
.folders.fade-start { mask-image: linear-gradient(to var(--fade-start), transparent, #000 24px); }
.folders.fade-start.fade-end { mask-image: linear-gradient(to var(--fade-end), transparent, #000 24px, #000 calc(100% - 24px), transparent); }
.fav-move { transition: transform .35s var(--ease-out); }
.fav-enter-active { transition: opacity .25s, transform .25s; }
.fav-leave-active { position: absolute; opacity: 0; transition: opacity .15s; }
.fav-enter-from { opacity: 0; transform: scale(.97); }
@media (prefers-reduced-motion: reduce) { .fav-move, .fav-enter-active, .fav-leave-active { transition: none; } }
@container (min-width: 44rem) {
  .layout { grid-template-columns: 12rem minmax(0, 1fr); gap: 1.5rem; }
  .side { position: sticky; inset-block-start: calc(var(--nav-height) + 1rem); align-self: start; }
  .folders { flex-direction: column; overflow: visible; mask-image: none; }
  .folder-row { display: flex; width: 100%; }
  .folder { width: 100%; background: transparent; border-radius: var(--radius-sm); }
  .folder span { flex: 1; }
}
</style>
