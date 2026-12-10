<script setup lang="ts">
import AppSelect from '../../shared/ui/AppSelect.vue'
import { computed, shallowRef } from 'vue'
import { useI18n } from 'vue-i18n'
import { Archive, Pencil, Trash2, Undo2 } from 'lucide-vue-next'
import { RouterLink, useRouter } from 'vue-router'
import RowMore from '../../shared/ui/RowMore.vue'
import { useFormat } from '../../app/i18n'
import { feature, useCapabilities } from '../../shared/capabilities'
import { useScopedInfiniteQuery, useScopedQuery } from '../../shared/composables/async'
import { queryKeys, staleTimes } from '../../shared/query'
import { usePageFilters } from '../../shared/pageFilters'
import PagedState from '../../shared/ui/PagedState.vue'
import StatusTag from '../../shared/ui/StatusTag.vue'
import MeLayout from '../account/MeLayout.vue'
import { localName, typeExtension, useResourcesApi, type Reference, type Resource, type Version } from './api'
import OwnerActionDialog from './OwnerActionDialog.vue'
import { canRequestTakedown, ownerActions, type OwnerAction } from './ownerActions'

// The uploader's resources. A pending submission can be withdrawn and a never-published one
// deleted directly; a published resource is corrected, or taken down by request.
const { t, locale } = useI18n()
const format = useFormat()
const api = useResourcesApi()
const deployment = useCapabilities()
const canWrite = computed(() => deployment.has(feature.resourcesWrite))
const router = useRouter()
const acting = shallowRef<{ resource: Resource; action: OwnerAction }>()
const actionIcons = { withdraw: Undo2, delete: Trash2 }
const rowActions = (item: Resource) => [
  ...ownerActions(item).map((action) => ({ label: t(`resources.owner.${action}`), icon: actionIcons[action], action: () => { acting.value = { resource: item, action } } })),
  ...(canRequestTakedown(item) ? [{ label: t('me.requestWithdrawal'), icon: Archive, action: () => void router.push({ path: `/resources/items/${encodeURIComponent(item.id)}`, query: { action: 'withdraw' } }) }] : []),
]
function acted() {
  acting.value = undefined
  void mine.reload()
}
const page = usePageFilters(['file_type', 'sort'] as const)
const fileType = computed(() => (/^[a-z0-9]{1,12}$/.test(page.values.value.file_type) ? page.values.value.file_type : ''))
const sort = computed<'newest' | 'id'>(() => (page.values.value.sort === 'id' ? 'id' : 'newest'))

const capabilities = useScopedQuery(
  (scope) => [...queryKeys.scopePrefix(scope), 'resources', 'capabilities'],
  (signal) => api.capabilities(signal),
  { staleTime: staleTimes.dictionaries },
)
const defaultTypes = ['pdf', 'zip', 'docx', 'pptx', 'txt', 'png', 'jpg']
const fileTypes = computed(() => {
  const configured = (capabilities.data.value?.allowed_types ?? []).map(typeExtension).filter((ext): ext is string => !!ext)
  return [...new Set(configured.length ? configured : defaultTypes)]
})

const courses = shallowRef(new Map<string, Reference>())
const mine = useScopedInfiniteQuery(
  (scope) => queryKeys.resources.mine(scope, { signature: page.signature.value }),
  async (after, signal) => {
    const result = await api.mine({ after, sort: sort.value, file_type: fileType.value || undefined }, signal)
    const ids = result.items.map((item) => (item.proposal ?? item.current)?.metadata.associations.course_id).filter((id): id is string => !!id && !courses.value.has(id))
    if (ids.length) {
      try {
        const found = await api.myReferences(ids, signal)
        courses.value = new Map([...courses.value, ...found])
      } catch {
        // Course labels are supplementary; the list still renders without them.
      }
    }
    return { items: result.items, next: result.next_cursor }
  },
  { keepRows: true, staleTime: staleTimes.feed },
)

// A linked course whose name could not be resolved says so; a resource without a course omits the piece.
function courseLabel(item: { proposal?: Version; current?: Version }) {
  const id = (item.proposal ?? item.current)?.metadata.associations.course_id
  if (!id) return ''
  return courses.value.get(id)?.name ?? t('academic.launcher.missingCourse')
}
function extension(item: { proposal?: Version; current?: Version }) {
  const name = (item.proposal ?? item.current)?.file?.filename ?? ''
  return name.includes('.') ? name.split('.').at(-1)?.toUpperCase() ?? '' : ''
}

function tone(state: Version['state']) {
  if (state === 'published' || state === 'approved') return 'success'
  if (state === 'rejected' || state === 'blocked') return 'danger'
  if (state === 'draft' || state === 'superseded') return 'neutral'
  return 'warning'
}
</script>

<template>
  <MeLayout
    :title="t('me.resources')"
    :description="t('me.resourcesIntro')"
  >
    <template #actions>
      <RouterLink
        v-if="canWrite"
        class="btn btn-primary"
        to="/resources/new"
      >
        {{ t('resources.upload') }}
      </RouterLink>
    </template>
    <div class="row toolbar">
      <label class="row small">
        <span>{{ t('resources.browse.fileType') }}</span>
        <AppSelect
          :model-value="fileType"
          class="select compact-select"
          @update:model-value="(value: string) => page.replace({ file_type: value || undefined })"
        >
          <option value="">{{ t('common.all') }}</option>
          <option
            v-for="ext in fileTypes"
            :key="ext"
            :value="ext"
          >{{ ext.toUpperCase() }}</option>
        </AppSelect>
      </label>
      <label class="row small">
        <span>{{ t('resources.browse.sort') }}</span>
        <AppSelect
          :model-value="sort"
          class="select compact-select"
          @update:model-value="(value: string) => page.replace({ sort: value === 'id' ? 'id' : undefined })"
        >
          <option value="newest">{{ t('resources.browse.sortNewest') }}</option>
          <option value="id">{{ t('resources.browse.sortDefault') }}</option>
        </AppSelect>
      </label>
    </div>
    <PagedState
      :status="mine.status.value"
      :error="mine.error.value"
      :count="mine.items.value.length"
      :next="mine.next.value"
      :appending="mine.appending.value"
      :empty-text="t('me.resourcesEmpty')"
      @retry="mine.reload"
      @more="mine.loadMore"
    >
      <!-- One resource per row: title and its state, then course · category · type · date, and the
           pending version as its own word. Correcting stays at the row's end; the row menu holds
           withdrawing or deleting an unpublished resource and the takedown request. -->
      <ul class="rows">
        <li
          v-for="item in mine.items.value"
          :key="item.id"
        >
          <div class="row-item">
            <div class="row-main">
              <div class="title-line">
                <RouterLink
                  class="row-title ugc"
                  dir="auto"
                  :to="`/resources/items/${encodeURIComponent(item.id)}`"
                >
                  {{ (item.proposal ?? item.current)?.metadata.title }}
                </RouterLink>
                <StatusTag :tone="item.state === 'published' ? 'success' : item.state === 'blocked' ? 'danger' : 'neutral'">
                  {{ t(`resources.state.${item.state}`) }}
                </StatusTag>
              </div>
              <p class="row-meta">
                <bdi
                  v-if="courseLabel(item)"
                  class="wrap"
                >{{ courseLabel(item) }}</bdi>
                <span>{{ localName((item.proposal ?? item.current)?.category.names ?? {}, locale) }}</span>
                <span v-if="extension(item)">{{ extension(item) }}</span>
                <span v-if="(item.proposal ?? item.current)?.created_at">{{ format.date((item.proposal ?? item.current)?.created_at ?? '') }}</span>
                <span
                  v-if="item.proposal"
                  class="proposal"
                  :class="`tone-${tone(item.proposal.state)}`"
                >{{ t('me.proposal') }}{{ t(`resources.versionState.${item.proposal.state}`) }}</span>
                <!-- Only the server's current permission says the published copy is still downloadable. -->
                <span v-if="item.proposal?.state === 'pending' && item.download_allowed && item.current?.file">{{ t('me.currentStillAvailable') }}</span>
              </p>
            </div>
            <div
              v-if="canWrite"
              class="row-end"
            >
              <!-- On a phone the action keeps its place at the row's end as an icon with the same name. -->
              <RouterLink
                class="btn btn-sm correct"
                :to="`/resources/items/${encodeURIComponent(item.id)}/edit`"
                :aria-label="t('me.correct')"
                :title="t('me.correct')"
              >
                <Pencil aria-hidden="true" /><span class="correct-text">{{ t('me.correct') }}</span>
              </RouterLink>
              <RowMore
                v-if="rowActions(item).length"
                :label="t('browse.moreActionsFor', { p0: (item.proposal ?? item.current)?.metadata.title ?? '' })"
                :items="rowActions(item)"
              />
            </div>
          </div>
        </li>
      </ul>
    </PagedState>
    <OwnerActionDialog
      :resource="acting?.resource"
      :action="acting?.action"
      @close="acting = undefined"
      @done="acted"
    />
  </MeLayout>
</template>

<style scoped>
.toolbar { gap: .5rem 1.25rem; }
.compact-select { width: auto; min-height: 34px; }
@media (pointer: coarse) { .compact-select { min-height: 40px; } }
.title-line { display: flex; flex-wrap: wrap; align-items: center; gap: .25rem .5rem; min-width: 0; }
.title-line .row-title { flex: 0 1 auto; min-width: 0; }
/* The title link covers the row; the state tag sits above that layer only to stay readable. */
.title-line :deep(.tag) { position: relative; z-index: 1; flex: none; }
.proposal { font-weight: 550; }
@media (max-width: 600px) {
  .correct { width: 40px; padding: 0; }
  .correct-text { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
}
.proposal.tone-warning { color: var(--warning); }
.proposal.tone-danger { color: var(--danger); }
.proposal.tone-success { color: var(--success); }
</style>
