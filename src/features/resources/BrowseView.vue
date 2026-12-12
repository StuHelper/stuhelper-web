<script setup lang="ts">
import { ChevronRight, Download, Folder, Lock, Upload } from 'lucide-vue-next'
import { computed, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink, useRouter } from 'vue-router'
import { useFormat } from '../../app/i18n'
import { feature, useCapabilities } from '../../shared/capabilities'
import { errorCode } from '../../shared/api/errors'
import { useMutation, useRequestScope, useScopedInfiniteQuery, type PageResult } from '../../shared/composables/async'
import { queryKeys, staleTimes } from '../../shared/query'
import MutationNotice from '../../shared/ui/MutationNotice.vue'
import PageHeader from '../../shared/ui/PageHeader.vue'
import PagedState from '../../shared/ui/PagedState.vue'
import { useErrorText } from '../../shared/ui/messages'
import { toast } from '../../shared/ui/toast'
import FavoriteButton from '../favorites/FavoriteButton.vue'
import { attributeText, localName, useResourcesApi, type Package, type Resource, type Schema } from './api'
import FileThumb from './FileThumb.vue'
import { categoryTone } from './categoryTone'
import PackagePanel from './PackagePanel.vue'
import BrowseToolbar from './BrowseToolbar.vue'
import { usePageFilters } from '../../shared/pageFilters'
import { browseFilterKeys, useBrowseFilters } from './browseFilters'
import { lookupCourseNames } from './browseState'

const { t, locale } = useI18n()
const format = useFormat()
const errorText = useErrorText()
const router = useRouter()
const api = useResourcesApi()
const capabilities = useCapabilities()
const canWrite = computed(() => capabilities.has(feature.resourcesWrite))
const page = usePageFilters(browseFilterKeys)
const filters = useBrowseFilters(api, page)
const {
  active, lookupCourse, applied, appliedCategory, categoryOrder, setup, campus, activeFilters,
  enter, leaveTo, directory, trail, navigate, recent, recentRows, clearingRecent, clearRecent,
} = filters
const packing = useMutation()
const packageRequests = useRequestScope()
const selected = ref<string[]>([])
const pack = shallowRef<{ result: Package; request: Schema['PackageRequest'] }>()

interface ResourceListPage extends PageResult<Resource> {
  total: number
  courseNames: Record<string, string>
}
const results = useScopedInfiniteQuery<Resource, ResourceListPage>(
  (scope) => queryKeys.resources.list(scope, { campus: campus.value, signature: page.signature.value }),
  async (after, signal) => {
    const f = applied.value
    const attributes = Object.keys(f.fields).length ? JSON.stringify(f.fields) : undefined
    const page = await api.list({ school_id: campus.value, course_id: f.course, category_id: f.category, query: f.q, attributes, directory_id: f.dir || undefined, file_type: f.fileType || undefined, sort: f.sort, after }, signal)
    const courseNames = await lookupCourseNames(
      page.items.map(item => item.current?.metadata.associations.course_id), lookupCourse,
    )
    return { items: page.items, next: page.next_cursor, total: page.total, courseNames }
  },
  { keepRows: true, staleTime: staleTimes.feed },
)
const total = computed(() => results.pages.value[0]?.total ?? 0)
const lookedUpCourses = computed(() => {
  const merged = new Map<string, string>()
  for (const p of results.pages.value) {
    for (const [id, name] of Object.entries(p.courseNames)) merged.set(id, name)
  }
  return merged
})
const directories = useScopedInfiniteQuery(
  (scope) => queryKeys.resources.directories(scope, { campus: campus.value, course: applied.value.course, dir: applied.value.dir }),
  async (after, signal) => {
    const page = await api.directories({ school_id: campus.value, course_id: applied.value.course, parent_id: applied.value.dir || undefined, after }, signal)
    return { items: page.items, next: page.next_cursor }
  },
  { staleTime: staleTimes.feed },
)

// Grouping applies to the rows loaded so far, sorted deterministically in descending order with unknown values last.
const groups = computed(() => {
  const key = appliedCategory.value?.group_by
  const rows = new Map<string, Resource[]>()
  const unknown = t('resources.browse.unknownGroup')
  for (const item of results.items.value) {
    const version = item.current
    if (!version) continue
    const label = key ? attributeText(version.category.fields.find((field) => field.key === key), version.metadata.attributes[key], locale.value) || unknown : ''
    rows.set(label, [...(rows.get(label) ?? []), item])
  }
  if (!key) return [...rows]
  return [...rows].sort(([a], [b]) => {
    if (a === unknown && b !== unknown) return 1
    if (b === unknown && a !== unknown) return -1
    return format.value.compare(b, a)
  })
})

async function createPackage(request: Schema['PackageRequest']) {
  const signal = packageRequests.start()
  if (!setup.data.value) {
    await setup.reload()
  }
  if (signal.aborted || !setup.data.value) return
  await packing.run('package:' + JSON.stringify(request), request, async (body, key) => {
    try {
      const result = await api.createPackage(body, key)
      if (!signal.aborted) pack.value = { result, request: body }
      return result
    } catch (failure) {
      const code = errorCode(failure)
      if (!signal.aborted && (code === 'forbidden' || code === 'unauthenticated')) {
        results.clear()
        selected.value = []
      }
      throw failure
    }
  })
  if (signal.aborted) packing.dismiss()
}
function reload() {
  void results.reload()
  void directories.reload()
  if (setup.status.value === 'error') void setup.reload()
}

watch([page.signature, campus], () => {
  packageRequests.cancel()
  selected.value = []
  pack.value = undefined
}, { immediate: true })

// Batch download starts with an explicit selection mode, as in the list design.
const selecting = ref(false)
function toggleSelecting() {
  packageRequests.cancel()
  selecting.value = !selecting.value
  selected.value = []
}
function rowCourseName(courseId: string | undefined) {
  if (!courseId || courseId === applied.value.course) return ''
  return recentRows.value.find((row) => row.course.id === courseId)?.course.name ?? lookedUpCourses.value.get(courseId) ?? ''
}
// Second line of a file row. The age is the first detail to fold away on a narrow screen.
const metaPieces = (item: Resource) => {
  const file = item.current?.file
  const files = item.current?.files
  const extension = file?.filename.includes('.') ? file.filename.split('.').at(-1)?.toUpperCase() ?? '' : ''
  return [
    { key: 'course', text: rowCourseName(item.current?.metadata.associations.course_id) ?? '', class: 'wrap' },
    { key: 'category', text: localName(item.current?.category.names ?? {}, locale.value), class: '' },
    { key: 'type', text: files ? '' : extension, class: '' },
    { key: 'size', text: files ? t('resources.detail.attachmentCount', { count: format.value.number(files.length) }) : file ? format.value.bytes(file.size) : '', class: '' },
    { key: 'age', text: format.value.ago(item.current?.created_at), class: 'optional' },
  ].filter((piece) => piece.text)
}
const downloading = ref('')
async function download(item: Resource) {
  const file = item.current?.file
  if (!file || downloading.value) return
  if (!item.download_allowed || item.current?.files) {
    void router.push(`/resources/items/${encodeURIComponent(item.id)}`)
    return
  }
  downloading.value = item.id
  try {
    await api.download(item.id, file.filename, file.size)
  } catch (failure) {
    if (!active.value) return
    const code = errorCode(failure)
    if (code === 'network' || code === 'timeout' || code === 'unavailable') {
      toast(errorText(code))
    } else {
      // Permission or state changes are explained on the detail page.
      void router.push(`/resources/items/${encodeURIComponent(item.id)}`)
    }
  } finally {
    downloading.value = ''
  }
}
</script>

<template>
  <div class="stack-lg">
    <!-- The title and "upload" share the first line; "my resources" is a light link beside it. -->
    <PageHeader
      class="resources-head"
      :title="t('nav.resources')"
      :description="t('browse.resourcesDescription')"
    >
      <template #actions>
        <RouterLink
          class="btn btn-sm btn-ghost mine-link"
          to="/me/resources"
        >
          {{ t('me.resources') }}
        </RouterLink>
        <RouterLink
          v-if="canWrite"
          class="btn btn-sm btn-primary"
          :to="{ path: '/resources/new', query: { course: applied.course || undefined, dir: applied.dir || undefined } }"
        >
          <Upload aria-hidden="true" />{{ t('resources.upload') }}
        </RouterLink>
      </template>
    </PageHeader>

    <BrowseToolbar
      :filters="filters"
      :can-write="canWrite"
      :selecting="selecting"
      :selected-count="selected.length"
      :total="total"
      :status="results.status.value"
      @toggle-selecting="toggleSelecting"
    />

    <div class="layout">
      <nav
        class="tree card"
        :aria-label="t('browse.recentCourses')"
      >
        <button
          class="node"
          type="button"
          :aria-pressed="!applied.course"
          @click="navigate({ course_id: undefined, dir: undefined })"
        >
          <span>{{ t('browse.allResources') }}</span>
        </button>
        <p class="tree-label subtle">
          {{ t('browse.recentCourses') }}
        </p>
        <button
          v-for="row in recentRows"
          :key="row.course.id"
          class="node"
          type="button"
          :aria-pressed="applied.course === row.course.id"
          @click="navigate({ course_id: row.course.id, dir: undefined })"
        >
          <span class="truncate">{{ row.course.name }}</span>
          <span
            v-if="recent.data.value?.resources_state === 'available' && row.resource_count !== null"
            class="subtle"
          >{{ format.number(row.resource_count ?? 0) }}</span>
        </button>
        <p
          v-if="recent.status.value === 'ready' && !recentRows.length"
          class="subtle tree-empty"
        >
          {{ t('browse.noRecentCourses') }}
        </p>
        <p
          v-else-if="recent.status.value === 'error'"
          class="subtle tree-empty"
        >
          {{ t('browse.recentUnavailable') }}
        </p>
        <button
          v-if="recentRows.length"
          class="btn btn-sm btn-ghost clear-recent"
          type="button"
          :disabled="clearingRecent"
          @click="clearRecent"
        >
          {{ t('browse.clearRecent') }}
        </button>
      </nav>

      <div class="results stack">
        <section
          v-if="results.status.value !== 'error' && (directory || directories.items.value.length || directories.next.value)"
          class="folders"
          :aria-label="t('resources.browse.folders')"
        >
          <nav
            v-if="directory"
            class="crumbs small"
            :aria-label="t('resources.browse.folderPath')"
          >
            <button
              class="btn btn-sm btn-ghost"
              type="button"
              @click="leaveTo(0)"
            >
              {{ t('resources.browse.root') }}
            </button>
            <template
              v-for="(item, index) in trail"
              :key="item.id"
            >
              <span aria-hidden="true">/</span>
              <button
                v-if="index < trail.length - 1"
                class="btn btn-sm btn-ghost"
                type="button"
                @click="leaveTo(index + 1)"
              >
                {{ localName(item.names, locale) }}
              </button>
              <span
                v-else
                aria-current="location"
              >{{ localName(item.names, locale) || t('resources.browse.currentFolder') }}</span>
            </template>
          </nav>
          <!-- Folders use the same rows as files: a folder mark, the name, and a chevron to enter. -->
          <ul
            v-if="directories.items.value.length"
            class="rows"
          >
            <li
              v-for="item in directories.items.value"
              :key="item.id"
            >
              <button
                class="row-item folder-row"
                type="button"
                @click="enter(item)"
              >
                <span
                  class="folder-mark"
                  aria-hidden="true"
                ><Folder /></span>
                <span class="row-main"><span class="row-title">{{ localName(item.names, locale) }}</span></span>
                <ChevronRight
                  class="chevron"
                  aria-hidden="true"
                />
              </button>
            </li>
          </ul>
          <button
            v-if="directories.next.value"
            class="btn btn-sm btn-ghost"
            type="button"
            @click="directories.loadMore"
          >
            {{ t('common.loadMore') }}
          </button>
          <div
            v-if="directory && canWrite"
            class="row"
          >
            <button
              class="btn btn-sm btn-primary"
              type="button"
              :disabled="packing.busy.value || packing.uncertain.value"
              @click="createPackage({ directory_id: applied.dir })"
            >
              {{ t('resources.browse.downloadFolder') }}
            </button>
            <span class="subtle">{{ t('resources.browse.downloadFolderHint') }}</span>
          </div>
        </section>

        <MutationNotice
          :busy="packing.busy.value"
          :error="packing.error.value"
          :uncertain="packing.uncertain.value"
          @retry="packing.retry()"
        />
        <PackagePanel
          v-if="pack && setup.data.value"
          :key="pack.result.id"
          :pack="pack.result"
          :limit="setup.data.value.capabilities.max_package_bytes"
          :busy="packing.busy.value || packing.uncertain.value"
          @recreate="createPackage(pack.request)"
        />
        <p
          v-if="appliedCategory?.group_by && results.items.value.length"
          class="small muted"
        >
          {{ t('resources.browse.groupScope') }}
        </p>
        <PagedState
          :status="results.status.value"
          :error="results.error.value"
          :count="results.items.value.length"
          :next="results.next.value"
          :appending="results.appending.value"
          :empty-text="t(activeFilters.length ? 'browse.noMatchResources' : 'resources.browse.empty')"
          :filtered="activeFilters.length > 0"
          :total="total"
          :retry-label="t('resources.browse.reload')"
          @retry="reload"
          @more="results.loadMore"
        >
          <div
            :key="`${applied.category}|${applied.course}`"
            class="stack d-list-in"
          >
            <section
              v-for="[label, rows] in groups"
              :key="label"
              class="stack-sm"
            >
              <h2
                v-if="label"
                class="d-title"
              >
                {{ label }}
              </h2>
              <!-- One resource per row: title first, then course · category · file info · age. The
                   description stays on the detail page. Download (or the way to unlock) is at the
                   row's end; in batch mode a labelled checkbox replaces the actions. -->
              <ul class="rows files">
                <li
                  v-for="item in rows"
                  :key="item.id"
                >
                  <div class="row-item file">
                    <label
                      v-if="selecting && item.download_allowed"
                      class="pick-wrap row-start"
                    ><input
                      v-model="selected"
                      class="pick"
                      type="checkbox"
                      :value="item.id"
                      :aria-label="t('resources.browse.select', { title: item.current?.metadata.title ?? '' })"
                      :disabled="packing.busy.value || packing.uncertain.value"
                    ></label>
                    <FileThumb
                      :filename="item.current?.file?.filename"
                      :tone="categoryTone(item.current?.category.id, categoryOrder)"
                    />
                    <div class="row-main">
                      <RouterLink
                        class="row-title ugc"
                        dir="auto"
                        :to="`/resources/items/${encodeURIComponent(item.id)}`"
                      >
                        {{ item.current?.metadata.title }}
                      </RouterLink>
                      <p class="row-meta">
                        <bdi
                          v-for="piece in metaPieces(item)"
                          :key="piece.key"
                          :class="piece.class"
                        >{{ piece.text }}</bdi>
                      </p>
                    </div>
                    <div
                      v-if="!selecting"
                      class="row-end"
                    >
                      <button
                        v-if="item.download_allowed && item.current?.file"
                        class="btn btn-sm btn-icon btn-quiet"
                        type="button"
                        :disabled="downloading === item.id"
                        :aria-busy="downloading === item.id"
                        :aria-label="item.current.files ? t('resources.detail.attachmentCount', { count: format.number(item.current.files.length) }) : t('browse.downloadItem', { p0: item.current.metadata.title })"
                        @click="download(item)"
                      >
                        <Download aria-hidden="true" />
                      </button>
                      <RouterLink
                        v-else
                        class="btn btn-sm btn-icon btn-quiet"
                        :to="`/resources/items/${encodeURIComponent(item.id)}`"
                        :aria-label="t('browse.unlockItem', { p0: item.current?.metadata.title ?? '' })"
                      >
                        <Lock aria-hidden="true" />
                      </RouterLink>
                      <FavoriteButton
                        :id="item.id"
                        kind="resource"
                        quiet
                      />
                    </div>
                  </div>
                </li>
              </ul>
            </section>
          </div>
        </PagedState>
      </div>
    </div>

    <Transition name="page">
      <div
        v-if="selecting && selected.length"
        class="selection-bar row-between"
      >
        <span>{{ t('resources.browse.selected', { count: format.number(selected.length) }) }}</span>
        <button
          class="btn btn-sm btn-primary"
          type="button"
          :disabled="packing.busy.value || packing.uncertain.value"
          @click="createPackage({ resource_ids: selected.slice() })"
        >
          {{ t('browse.packDownload') }}
        </button>
      </div>
    </Transition>
  </div>
</template>

<style scoped>
/* Downloading is the reason to be here, so the actions are always visible; they only get stronger on hover. */
@media (hover: hover) and (min-width: 761px) {
  .row-end .btn { opacity: .7; transition: opacity .15s, background-color .2s, color .2s; }
  .file:hover .row-end .btn, .file:focus-within .row-end .btn, .row-end .btn[aria-pressed="true"] { opacity: 1; }
}
.folder-row { width: 100%; min-height: 48px; border: 0; background: transparent; color: inherit; font: inherit; text-align: start; cursor: pointer; }
.folder-row:hover { background: var(--fill); }
.folder-mark { display: grid; place-items: center; flex: none; width: 30px; height: 30px; border-radius: 8px; background: var(--fill); color: var(--label-2); }
.folder-mark svg { width: 17px; height: 17px; }
.crumbs { display: flex; align-items: center; gap: .125rem; overflow-x: auto; white-space: nowrap; scrollbar-width: none; }
.crumbs > * { flex: none; }
/* Narrow: no description; the title keeps its own width and the actions join its line only when they fit.
   Then search alone, then course, sort and an icon-only filter button. */
@media (max-width: 640px) {
  .resources-head :deep(.page-header-main) { align-items: center; gap: .5rem; }
  .resources-head :deep(.page-header-copy) { flex: 1 0 auto; }
  .resources-head :deep(.page-description) { display: none; }
  .resources-head :deep(.page-actions) { flex-wrap: nowrap; width: auto; }
  .resources-head :deep(.page-actions > :first-child) { flex: none; }
  .resources-head :deep(.page-actions .btn) { white-space: nowrap; }
  .mine-link { padding-inline: .5rem; }
}
.layout { display: grid; gap: 1rem; }
.results { min-width: 0; }
.folders { display: grid; gap: .5rem; }
.tree { display: none; padding: .5rem; align-self: start; position: sticky; inset-block-start: calc(var(--nav-height) + 1rem); max-height: calc(100dvh - var(--nav-height) - 2rem); overflow-y: auto; }
.tree-label { padding: .5rem .625rem .25rem; font-size: .75rem; }
.tree-empty { padding: .25rem .625rem .5rem; font-size: .8125rem; }
.clear-recent { width: 100%; justify-content: flex-start; margin-block-start: .25rem; }
.node { display: flex; align-items: center; justify-content: space-between; gap: .5rem; width: 100%; min-height: 34px; padding: .25rem .625rem; border: 0; border-radius: var(--radius-sm); background: transparent; color: var(--label); font: inherit; font-size: .875rem; text-align: start; cursor: pointer; }
.node:hover { background: var(--fill); }
.node[aria-pressed="true"] { background: var(--accent-soft); color: var(--accent); font-weight: 550; }
@media (min-width: 1000px) { .layout { grid-template-columns: 14rem minmax(0, 1fr); } .tree { display: block; } }
.pick-wrap { display: flex; align-self: center; }
.selection-bar { position: sticky; inset-block-end: calc(1rem + var(--safe-bottom)); z-index: 30; padding: .625rem .75rem .625rem 1.25rem; border-radius: var(--pill); background: var(--glass); box-shadow: var(--glass-edge), var(--shadow-float); backdrop-filter: var(--glass-filter); -webkit-backdrop-filter: var(--glass-filter); }
@media (max-width: 760px) { .selection-bar { inset-block-end: calc(var(--tab-height) + var(--safe-bottom) + .75rem); border-radius: var(--radius-lg); } }
</style>
