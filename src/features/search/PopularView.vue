<script setup lang="ts">
import { ChevronRight } from 'lucide-vue-next'
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink } from 'vue-router'
import { useFormat } from '../../app/i18n'
import { useScopedInfiniteQuery } from '../../shared/composables/async'
import { queryKeys, staleTimes } from '../../shared/query'
import PageHeader from '../../shared/ui/PageHeader.vue'
import PagedState from '../../shared/ui/PagedState.vue'
import TabBar from '../../shared/ui/TabBar.vue'
import { targetRoute, useSearchApi, type SearchItem } from './api'
import { useAcademic } from '../academic/api'
import { cardsByIds, type CourseCard } from '../academic/courseCard'
import { hue } from '../../shared/hue'

// Popular courses and teachers ranked by recent views, reviews, favorites and
// interactions. Popularity is shown separately from ratings and never implies one.
const { t } = useI18n()
const format = useFormat()
const api = useSearchApi()
const kind = ref<'course' | 'teacher'>('course')
const tabs = computed(() => [{ value: 'course' as const, label: t('search.popular.courses') }, { value: 'teacher' as const, label: t('search.popular.teachers') }])
// The ranking window in days, from the first page; later pages keep the same window.
const windowDays = ref<number>()
const list = useScopedInfiniteQuery<SearchItem>(
  (scope) => queryKeys.search.popular(scope, { kind: kind.value }),
  async (cursor, signal) => {
    const page = await api.popular(kind.value, cursor, signal)
    if (!cursor) windowDays.value = page.windowDays
    return page
  },
  { keepRows: true, staleTime: staleTimes.feed },
)
// Course rows gain their college and category from the shared course lookup (courses, then their
// colleges and categories: two batched reads). Each id is looked up at most once, even when the
// read fails, so paging never re-sends older ids. Review counts and
// verdicts are not part of that lookup and are not shown rather than shown as zero.
const academic = useAcademic()
const cards = shallowRef(new Map<string, CourseCard>())
const attempted = new Set<string>()
watch(kind, () => { attempted.clear() })
// A new page does not cancel the previous page's lookup; leaving the page cancels all of them.
const lookups = new AbortController()
onBeforeUnmount(() => lookups.abort())
watch(() => list.items.value, async (items) => {
  const missing = items.filter((item) => item.target.kind === 'course' && !attempted.has(item.target.id)).map((item) => item.target.id)
  if (!missing.length) return
  for (const id of missing) attempted.add(id)
  try {
    const found = await cardsByIds(academic, missing, lookups.signal)
    if (!lookups.signal.aborted) cards.value = new Map([...cards.value, ...found])
  } catch {
    // The row keeps its own code and English name.
  }
})
// One view row per item, built once: the item's own code and English name stay, the college follows.
const rows = computed(() => list.items.value.map((item) => {
  const card = cards.value.get(item.target.id)
  return { item, category: card?.category, facts: [item.code || card?.code, item.english_name, card?.department].filter(Boolean).join(' · ') }
}))
</script>

<template>
  <div class="stack-lg">
    <PageHeader
      :title="t('search.popular.title')"
      :description="windowDays ? t('search.popular.descriptionDays', { days: format.number(windowDays) }) : t('search.popular.description')"
    />
    <TabBar
      v-model="kind"
      :tabs="tabs"
      :label="t('search.popular.kind')"
      id-prefix="popular"
    />
    <div
      id="popular-panel"
      role="tabpanel"
      :aria-labelledby="`popular-tab-${kind}`"
    >
      <PagedState
        :status="list.status.value"
        :error="list.error.value"
        :retry-label="list.error.value === 'snapshot_expired' ? t('common.refresh') : ''"
        :count="list.items.value.length"
        :next="list.next.value"
        :appending="list.appending.value"
        :empty-text="t('search.popular.empty')"
        @retry="list.reload"
        @more="list.error.value === 'snapshot_expired' ? list.reload() : list.loadMore()"
      >
        <ol class="group">
          <li
            v-for="({ item, category, facts }, index) in rows"
            :key="item.target.id"
          >
            <RouterLink
              class="group-row has-icon"
              :to="targetRoute(item.target)"
            >
              <span
                class="rank"
                aria-hidden="true"
              >{{ format.number(index + 1) }}</span>
              <span class="group-body">
                <span class="group-title">{{ item.title }}<span
                  v-if="category"
                  class="tag tag-hue rank-tag"
                  :style="{ '--hue': hue(category.id) }"
                >{{ category.name }}</span></span>
                <span
                  v-if="facts"
                  class="subtle"
                >{{ facts }}</span>
              </span>
              <ChevronRight
                class="chevron flip-rtl"
                aria-hidden="true"
              />
            </RouterLink>
          </li>
        </ol>
      </PagedState>
    </div>
  </div>
</template>

<style scoped>
/* A fixed-width rank column; the first three get gold, silver and bronze discs with dark text. */
.rank { flex: none; display: grid; place-items: center; inline-size: 1.75rem; block-size: 1.75rem; border-radius: 50%; color: var(--label-3); font-size: .875rem; font-weight: 700; font-variant-numeric: tabular-nums; }
li:nth-child(1) .rank { background: light-dark(#f6d365, #8a6d1a); color: light-dark(#5c4300, #fff6d6); }
li:nth-child(2) .rank { background: light-dark(#d9dde3, #5a6068); color: light-dark(#30353c, #f1f3f5); }
li:nth-child(3) .rank { background: light-dark(#ecc19c, #7a4a26); color: light-dark(#5a2f0d, #ffe9d6); }
.rank-tag { margin-inline-start: .5rem; vertical-align: 1px; }
.group-row { min-height: 56px; padding-block: .5rem; }
</style>
