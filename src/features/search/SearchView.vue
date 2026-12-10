<script setup lang="ts">
import { Building2, BookOpen, FileText, FolderOpen, GraduationCap, Search, ThumbsDown, ThumbsUp, X } from 'lucide-vue-next'
import { computed, ref, shallowRef, watch, type Component } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink } from 'vue-router'
import { feature, useCapabilities } from '../../shared/capabilities'
import EmptyState from '../../shared/ui/EmptyState.vue'
import { usePageFilters } from '../../shared/pageFilters'
import { useScopedInfiniteQuery } from '../../shared/composables/async'
import { queryKeys, staleTimes } from '../../shared/query'
import AppSelect from '../../shared/ui/AppSelect.vue'
import PageHeader from '../../shared/ui/PageHeader.vue'
import PagedState from '../../shared/ui/PagedState.vue'
import TabBar from '../../shared/ui/TabBar.vue'
import { searchText, targetRoute, useSearchApi, type SearchItem, type SearchKind } from './api'
import { useAcademic } from '../academic/api'
import { cardsByIds, type CourseCard } from '../academic/courseCard'
import CourseCardLine from '../academic/CourseCardLine.vue'
import CatalogPicker from '../resources/CatalogPicker.vue'

// Full search with combined filters. The query lives in page
// state, so the address stays /search while reload and back keep the results.
const { t } = useI18n()
const keys = ['q', 'kind', 'school_id', 'course_id', 'teacher_id', 'sort'] as const
const page = usePageFilters(keys)
const api = useSearchApi()
const capabilities = useCapabilities()
const kinds: readonly SearchKind[] = ['school', 'course', 'teacher', 'review', 'resource']
const icons: Record<SearchKind, Component> = { school: Building2, course: BookOpen, teacher: GraduationCap, review: FileText, resource: FolderOpen }

// Before a query is entered the page lists the reviews the caller voted on that
// are still readable to them; the server applies current permissions per page.
const readableVotes = useScopedInfiniteQuery(
  (scope) => [...queryKeys.scopePrefix(scope), 'search', 'my-votes'],
  (cursor, signal) => api.myVotes(cursor, signal),
  { immediate: false, staleTime: staleTimes.feed },
)

const q = computed(() => searchText(page.values.value.q))
const kind = computed<SearchKind | ''>(() => (kinds as readonly string[]).includes(page.values.value.kind) ? page.values.value.kind as SearchKind : '')
const school = computed({
  get: () => page.values.value.school_id || undefined,
  set: (value) => page.replace({ school_id: value, course_id: undefined, teacher_id: undefined }),
})
const course = computed({
  get: () => page.values.value.course_id || undefined,
  set: (value) => page.replace({ course_id: value }),
})
const teacher = computed({
  get: () => page.values.value.teacher_id || undefined,
  set: (value) => page.replace({ teacher_id: value }),
})
const sort = computed({
  get: () => page.values.value.sort === 'recent' ? 'recent' : 'relevance',
  set: (value) => page.replace({ sort: value === 'recent' ? value : undefined }),
})
const draft = ref(q.value)
const filter = computed({
  get: () => kind.value || 'all',
  set: (value: string) => page.replace({ kind: value === 'all' ? undefined : value }),
})
const tabs = computed(() => [{ value: 'all', label: t('search.all') }, ...kinds.map((value) => ({ value, label: t(`search.kinds.${value}`) }))])
const searching = computed(() => Boolean(q.value || kind.value || school.value || course.value || teacher.value || sort.value === 'recent'))

const list = useScopedInfiniteQuery<SearchItem>(
  (scope) => queryKeys.search.query(scope, { signature: page.signature.value }),
  (cursor, signal) => api.search({
    q: q.value || undefined, kind: kind.value || undefined, school_id: school.value,
    course_id: course.value, teacher_id: teacher.value, sort: sort.value === 'recent' ? 'recent' : undefined,
  }, cursor, signal),
  { immediate: false, staleTime: staleTimes.feed },
)
watch(q, (value) => { draft.value = value })
watch([q, kind, school, course, teacher, sort], () => {
  if (searching.value) {
    readableVotes.clear()
    void list.reload()
  } else {
    list.clear()
    void readableVotes.reload()
  }
}, { immediate: true })

// Course results gain the facts of a course list row; each loaded page is looked up once.
const academic = useAcademic()
const cards = shallowRef(new Map<string, CourseCard>())
watch(() => list.items.value, async (items, _, onCleanup) => {
  const missing = items.filter((item) => item.target.kind === 'course' && !cards.value.has(item.target.id)).map((item) => item.target.id)
  if (!missing.length) return
  const controller = new AbortController()
  onCleanup(() => controller.abort())
  try {
    const found = await cardsByIds(academic, missing, controller.signal)
    if (!controller.signal.aborted) cards.value = new Map([...cards.value, ...found])
  } catch {
    // Titles stay as they are when the lookup fails.
  }
})

function submit() {
  draft.value = searchText(draft.value)
  page.replace({ q: draft.value || undefined })
}
function clear() {
  draft.value = ''
  page.replace({ q: undefined, kind: undefined, school_id: undefined, course_id: undefined, teacher_id: undefined, sort: undefined })
}
</script>

<template>
  <div class="stack-lg">
    <PageHeader :title="t('search.title')" />
    <form
      class="search-row"
      role="search"
      @submit.prevent="submit"
    >
      <label class="field">
        <Search aria-hidden="true" />
        <input
          v-model="draft"
          type="search"
          :placeholder="t('search.placeholder')"
          :aria-label="t('search.title')"
        >
      </label>
      <button
        class="btn btn-primary"
        type="submit"
        :disabled="!draft.trim() && !q"
      >
        {{ t('search.submit') }}
      </button>
      <button
        v-if="searching || draft"
        class="btn btn-icon btn-quiet"
        type="button"
        :aria-label="t('common.clearSearch')"
        @click="clear"
      >
        <X aria-hidden="true" />
      </button>
    </form>
    <TabBar
      v-model="filter"
      :tabs="tabs"
      :label="t('search.filter')"
      id-prefix="search-kind"
    />
    <details class="search-filters">
      <summary>{{ t('common.filters') }}</summary>
      <div class="filter-options">
        <template v-if="capabilities.has(feature.catalog)">
          <CatalogPicker
            v-model="school"
            kind="school"
            :label="t('verification.school')"
            :empty-label="t('search.all')"
          />
          <CatalogPicker
            v-model="course"
            kind="course"
            :school="school"
            :label="t('search.kinds.course')"
            :empty-label="t('search.all')"
          />
          <CatalogPicker
            v-model="teacher"
            kind="teacher"
            :school="school"
            :label="t('search.kinds.teacher')"
            :empty-label="t('search.all')"
          />
        </template>
        <div class="stack-sm">
          <span
            id="search-sort-label"
            class="field-label"
          >{{ t('browse.sort') }}</span>
          <AppSelect
            v-model="sort"
            aria-labelledby="search-sort-label"
          >
            <option value="relevance">
              {{ t('search.sort.relevance') }}
            </option>
            <option value="recent">
              {{ t('search.sort.recent') }}
            </option>
          </AppSelect>
        </div>
      </div>
    </details>
    <div
      id="search-kind-panel"
      role="tabpanel"
      :aria-labelledby="`search-kind-tab-${filter}`"
    >
      <div
        v-if="!searching"
        class="stack-lg"
      >
        <p class="muted">
          {{ t('search.typeToSearch') }}
        </p>
        <section
          class="stack-sm"
          aria-labelledby="search-votes-title"
        >
          <h2
            id="search-votes-title"
            class="d-title"
          >
            {{ t('search.votes.readable') }}
          </h2>
          <PagedState
            :status="readableVotes.status.value"
            :error="readableVotes.error.value"
            :count="readableVotes.items.value.length"
            :next="readableVotes.next.value"
            :appending="readableVotes.appending.value"
            :empty-text="t('search.votes.empty')"
            @retry="readableVotes.reload"
            @more="readableVotes.loadMore"
          >
            <ul class="group">
              <li
                v-for="vote in readableVotes.items.value"
                :key="vote.target.id"
              >
                <RouterLink
                  class="group-row has-icon"
                  :to="targetRoute(vote.target)"
                >
                  <span
                    class="icon-tile vote-tile"
                    :class="vote.choice"
                  ><component
                    :is="vote.choice === 'up' ? ThumbsUp : ThumbsDown"
                    aria-hidden="true"
                  /></span>
                  <span class="group-body">
                    <span class="group-title">{{ vote.title || t('search.votes.review') }}</span>
                    <span class="subtle">{{ t(vote.choice === 'up' ? 'search.votes.up' : 'search.votes.down') }}</span>
                  </span>
                </RouterLink>
              </li>
            </ul>
          </PagedState>
        </section>
      </div>
      <PagedState
        v-else
        :status="list.status.value"
        :error="list.error.value"
        :count="list.items.value.length"
        :next="list.next.value"
        :appending="list.appending.value"
        :empty-text="t('search.noMatch')"
        filtered
        @retry="list.reload"
        @more="list.loadMore"
      >
        <template #empty>
          <EmptyState
            :text="t('search.noMatch')"
            tone="search"
          >
            <button
              v-if="kind || school || course || teacher"
              class="btn btn-sm"
              type="button"
              @click="page.replace({ kind: undefined, school_id: undefined, course_id: undefined, teacher_id: undefined })"
            >
              {{ t('common.clearFilters') }}
            </button>
          </EmptyState>
        </template>
        <ul
          class="group"
          :aria-label="t('search.results')"
        >
          <li
            v-for="item in list.items.value"
            :key="`${item.target.kind}:${item.target.id}`"
          >
            <RouterLink
              class="group-row has-icon"
              :to="targetRoute(item.target)"
            >
              <span class="icon-tile"><component
                :is="icons[item.target.kind]"
                aria-hidden="true"
              /></span>
              <CourseCardLine
                v-if="cards.get(item.target.id) && item.target.kind === 'course'"
                :card="cards.get(item.target.id)!"
              />
              <span
                v-else
                class="group-body"
              >
                <span class="group-title">{{ item.title }}</span>
                <span class="subtle">{{ t(`search.kinds.${item.target.kind}`) }}</span>
              </span>
            </RouterLink>
          </li>
        </ul>
      </PagedState>
    </div>
  </div>
</template>

<style scoped>
.search-row { display: flex; gap: .5rem; }
.field { display: flex; flex: 1; align-items: center; gap: .5rem; min-width: 0; padding-inline: .75rem; border-radius: var(--radius-sm); background: var(--fill); }
.field svg { flex: none; width: 1.125rem; height: 1.125rem; color: var(--label-3); }
.field input { flex: 1; min-width: 0; height: 40px; border: 0; outline: 0; background: transparent; color: var(--label); font: inherit; }
.field:focus-within { outline: 2px solid var(--accent-fill); outline-offset: 1px; }
.search-filters summary { cursor: pointer; }
.filter-options { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 12rem), 1fr)); gap: .75rem; margin-block-start: .75rem; }
.vote-tile.up { background: var(--c-green); }
.vote-tile.down { background: var(--c-orange); }
</style>
