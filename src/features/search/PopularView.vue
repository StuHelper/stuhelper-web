<script setup lang="ts">
import { teacherDirectoryEnabled } from '../../app/features'
import { ChevronRight } from 'lucide-vue-next'
import { computed, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink } from 'vue-router'
import { useFormat } from '../../app/i18n'
import { usePaged } from '../../shared/composables/async'
import PageHeader from '../../shared/ui/PageHeader.vue'
import PagedState from '../../shared/ui/PagedState.vue'
import TabBar from '../../shared/ui/TabBar.vue'
import { targetRoute, useSearchApi, type SearchItem } from './api'
import { useAcademic } from '../academic/api'
import { cardsByIds, type CourseCard } from '../academic/courseCard'
import { hue } from '../../shared/hue'
import RatingLevel from '../academic/ratings/RatingLevel.vue'

// Popular courses and teachers ranked by recent views, reviews, favorites and
// interactions. Popularity is shown separately from ratings and never implies one.
const { t } = useI18n()
const format = useFormat()
const api = useSearchApi()
const kind = ref<'course' | 'teacher'>('course')
const tabs = computed(() => [{ value: 'course' as const, label: t('search.popular.courses') }, ...(teacherDirectoryEnabled ? [{ value: 'teacher' as const, label: t('search.popular.teachers') }] : [])])
// The ranking window in days, from the first page; later pages keep the same window.
const windowDays = ref<number>()
const list = usePaged<SearchItem>(async (cursor, signal) => {
  const page = await api.popular(kind.value, cursor, signal)
  if (!cursor) windowDays.value = page.windowDays
  return page
})
watch(kind, () => void list.reload(), { immediate: true })
// Course rows carry the current code and English name; teacher rows have neither.
const detail = (item: SearchItem) => [item.code, item.english_name].filter(Boolean).join(' · ')

// Course rows gain college, review count and the verdict from the shared course cards, one lookup
// per loaded page. A failed lookup leaves the code and English name; the order never changes.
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
    // The row keeps its own facts.
  }
})
const cardFacts = (item: SearchItem) => {
  const card = cards.value.get(item.target.id)
  if (!card) return detail(item)
  return [item.code || card.code, card.department, card.reviews === undefined ? '' : card.reviews ? t('browse.reviewCount', { p0: format.value.number(card.reviews) }) : t('browse.noReviews')].filter(Boolean).join(' · ')
}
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
            v-for="(item, index) in list.items.value"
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
                  v-if="cards.get(item.target.id)?.category"
                  class="tag tag-hue rank-tag"
                  :style="{ '--hue': hue(cards.get(item.target.id)!.category!.id) }"
                >{{ cards.get(item.target.id)!.category!.name }}</span></span>
                <span
                  v-if="cardFacts(item)"
                  class="subtle"
                >{{ cardFacts(item) }}</span>
              </span>
              <RatingLevel
                v-if="cards.get(item.target.id)?.level"
                :level="cards.get(item.target.id)!.level"
              />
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
