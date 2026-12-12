<script setup lang="ts">
import ChipScroller from '../../shared/ui/ChipScroller.vue'
import AppSelect from '../../shared/ui/AppSelect.vue'
import { SlidersHorizontal } from 'lucide-vue-next'
import { useI18n } from 'vue-i18n'
import { useFormat } from '../../app/i18n'
import FilterBar from '../../shared/ui/FilterBar.vue'
import SearchField from '../../shared/ui/SearchField.vue'
import SheetDialog from '../../shared/ui/SheetDialog.vue'
import { localName } from './api'
import type { useBrowseFilters } from './browseFilters'
import CatalogPicker from './CatalogPicker.vue'
import FieldInput from './FieldInput.vue'
import { categoryTone } from './categoryTone'

const props = defineProps<{
  filters: ReturnType<typeof useBrowseFilters>
  canWrite: boolean
  selecting: boolean
  selectedCount: number
  total: number
  status: string
}>()
const emit = defineEmits<{ toggleSelecting: [] }>()
const {
  text, applied, recentRows, courseLabel, navigate, search, setup, openFilters, categoryOrder,
  activeFilters, clearAll, filtering, draft, draftFields, draftCategory, campus, fileTypes, applyFilters,
} = props.filters
const { t, locale } = useI18n()
const format = useFormat()
</script>

<template>
  <div class="stack">
    <div class="row filters">
      <SearchField
        v-model="text"
        :aria-label="t('browse.searchResourcesLabel')"
        :placeholder="t('browse.searchResourcesHint')"
        @keydown.enter="(e: KeyboardEvent) => { if (!e.isComposing && e.keyCode !== 229) search() }"
      />
      <AppSelect
        v-if="recentRows.length"
        :model-value="applied.course"
        class="select mini narrow-only"
        :aria-label="t('browse.recentCourses')"
        @update:model-value="(value: string) => navigate({ course_id: value || undefined, dir: undefined })"
      >
        <option value="">
          {{ t('browse.allResources') }}
        </option>
        <option
          v-if="applied.course && !recentRows.some((row) => row.course.id === applied.course)"
          :value="applied.course"
        >
          {{ courseLabel || t('academic.course') }}
        </option>
        <option
          v-for="row in recentRows"
          :key="row.course.id"
          :value="row.course.id"
        >
          {{ row.course.name }}
        </option>
      </AppSelect>
      <AppSelect
        :model-value="applied.sort"
        class="select mini"
        :aria-label="t('resources.browse.sort')"
        @update:model-value="(value: string) => navigate({ sort: value === 'id' ? 'id' : undefined })"
      >
        <option value="newest">
          {{ t('resources.browse.sortNewest') }}
        </option>
        <option value="id">
          {{ t('resources.browse.sortDefault') }}
        </option>
      </AppSelect>
      <button
        class="btn btn-sm filter-open"
        type="button"
        :disabled="!setup.data.value"
        :aria-label="t('common.filters')"
        @click="openFilters"
      >
        <SlidersHorizontal aria-hidden="true" /><span class="filter-text">{{ t('common.filters') }}</span>
      </button>
    </div>
    <div class="row-between">
      <ChipScroller
        :label="t('browse.resourceCategory')"
        :active="applied.category"
      >
        <button
          class="d-chip"
          type="button"
          :aria-pressed="!applied.category"
          @click="navigate({ category: undefined, attrs: undefined })"
        >
          {{ t('browse.all') }}
        </button>
        <button
          v-for="c in setup.data.value?.categories"
          :key="c.id"
          class="d-chip"
          type="button"
          :aria-pressed="applied.category === c.id"
          @click="navigate({ category: c.id, attrs: undefined })"
        >
          <span
            class="d-chip-dot"
            :style="{ '--hue': categoryTone(c.id, categoryOrder) }"
            aria-hidden="true"
          />{{ localName(c.names, locale) }}
        </button>
      </ChipScroller>
    </div>
    <!-- List toolbar: applied filters and the total, with batch download (and the selected count) at the end. -->
    <div class="list-tools">
      <FilterBar
        class="list-tools-filters"
        :items="activeFilters"
        :total="status === 'ready' ? t('browse.totalFiles', { p0: format.number(total) }) : undefined"
        @clear-all="clearAll"
      />
      <div class="list-tools-end">
        <span
          v-if="selecting"
          class="subtle"
          aria-live="polite"
        >{{ t('resources.browse.selected', { count: format.number(selectedCount) }) }}</span>
        <button
          v-if="canWrite"
          class="btn btn-sm"
          type="button"
          :aria-pressed="selecting"
          @click="emit('toggleSelecting')"
        >
          {{ selecting ? t('browse.cancelSelection') : t('browse.batchDownload') }}
        </button>
      </div>
    </div>
    <p
      v-if="setup.status.value === 'error' && status !== 'error'"
      class="field-error row"
      role="alert"
    >
      <span>{{ t('resources.browse.filtersFailed') }}</span>
      <button
        class="btn btn-sm btn-ghost"
        type="button"
        @click="setup.reload"
      >
        {{ t('resources.browse.filtersRetry') }}
      </button>
    </p>
  </div>

  <SheetDialog
    :open="filtering"
    :title="t('common.filters')"
    @close="filtering = false"
  >
    <form
      class="stack"
      @submit.prevent="applyFilters"
    >
      <label class="field">
        <span class="field-label">{{ t('resources.category') }}</span>
        <AppSelect
          v-model="draft.category"
          class="select"
        >
          <option value="">{{ t('common.all') }}</option>
          <option
            v-for="item in setup.data.value?.categories"
            :key="item.id"
            :value="item.id"
          >{{ localName(item.names, locale) }}</option>
        </AppSelect>
      </label>
      <CatalogPicker
        v-model="draft.course"
        kind="course"
        :label="t('academic.course')"
        :school="campus"
        :empty-label="t('common.all')"
      />
      <label class="field">
        <span class="field-label">{{ t('resources.browse.fileType') }}</span>
        <AppSelect
          v-model="draft.fileType"
          class="select"
        >
          <option value="">{{ t('common.all') }}</option>
          <option
            v-for="ext in fileTypes"
            :key="ext"
            :value="ext"
          >{{ ext.toUpperCase() }}</option>
        </AppSelect>
      </label>
      <FieldInput
        v-for="field in draftCategory?.fields.filter((item) => item.filterable)"
        :key="field.key"
        v-model="draftFields[field.key]"
        :field="field"
        filter
      />
      <div class="form-actions">
        <button
          class="btn btn-primary"
          type="submit"
        >
          {{ t('resources.browse.find') }}
        </button>
        <button
          class="btn"
          type="button"
          @click="filtering = false"
        >
          {{ t('common.cancel') }}
        </button>
      </div>
    </form>
  </SheetDialog>
</template>

<style scoped>
.filters { gap: .5rem; }
.mini { width: auto; min-height: 42px; padding-block: .375rem; border-radius: var(--pill); background-color: var(--surface); box-shadow: var(--shadow-card); font-size: .9375rem; flex: 0 1 13rem; }
.list-tools { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: .5rem; }
.list-tools-filters { flex: 1 1 16rem; min-width: 0; }
.list-tools-end { display: flex; align-items: center; gap: .5rem; margin-inline-start: auto; }
@media (max-width: 640px) {
  .filters { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) 44px; gap: 8px; }
  .filters > :first-child { grid-column: 1 / -1; }
  .filters .mini { min-height: 44px; }
  .filters:not(:has(.narrow-only)) { grid-template-columns: minmax(0, 1fr) 44px; }
  .filter-open { width: 44px; min-height: 44px; padding: 0; }
  .filter-text { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
}
@media (min-width: 1000px) { .narrow-only { display: none; } }
</style>
