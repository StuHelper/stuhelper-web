<script setup lang="ts">
import { coursePath } from './paths'
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink } from 'vue-router'
import { useFormat } from '../../app/i18n'
import { errorCode } from '../../shared/api/errors'
import { useAsync } from '../../shared/composables/async'
import AsyncState from '../../shared/ui/AsyncState.vue'
import CollapseSection from '../../shared/ui/CollapseSection.vue'
import ErrorNotice from '../../shared/ui/ErrorNotice.vue'
import { useAcademic, type CatalogObject, type Statistics } from './api'
import RatingBands from './RatingBands.vue'
import { recommendationLevel } from './ratings/levels'
import RatingDistribution from './ratings/RatingDistribution.vue'
import RatingIcon from './RatingIcon.vue'
import { useRatingText } from './presentation'

// Course statistics use every visible review of the course. Teacher statistics
// average course means of reviews attributed to the teacher, one course at a time.
const props = defineProps<{ kind: 'course' | 'teacher'; targetId: string; schoolId: string }>()
const { t } = useI18n()
const format = useFormat()
const api = useAcademic()
const range = ref<'all' | '30' | '365'>('all')
const courses = shallowRef<Statistics['courses']>([])
const names = shallowRef(new Map<string, CatalogObject>())
const next = ref('')
const moreError = ref('')
const loadingMore = ref(false)

function period() {
  if (range.value === 'all') return {}
  const until = new Date()
  return { from: new Date(until.getTime() - Number(range.value) * 86_400_000).toISOString(), until: until.toISOString() }
}

let continuation: AbortController | undefined
onBeforeUnmount(() => continuation?.abort())
const summary = useAsync(async (signal) => {
  continuation?.abort()
  loadingMore.value = false
  const stats = await api.statistics({ kind: props.kind, target_id: props.targetId, ...period() }, signal)
  const found = await api.lookup(stats.courses.map((row) => row.course_id), signal)
  signal.throwIfAborted()
  names.value = found
  courses.value = stats.courses
  next.value = stats.next
  return stats
})

const charts = useAsync(async (signal) => {
  if (range.value !== 'all') return undefined
  return (await api.summaries(props.kind, [props.targetId], true, signal)).items[0]
})

const recommendation = computed(() => recommendationLevel[charts.data.value?.recommendation ?? 'unrated'])
const distribution = computed(() => (charts.data.value?.review_count ? charts.data.value.distribution?.[0] : undefined))
// Terms newest first, each with its recommendation and review count. A term the server
// leaves unrated has too few reviews to summarise and says so instead of a level.
const terms = computed(() => {
  if (!charts.data.value?.review_count) return []
  const list = [...(charts.data.value.terms ?? [])]
  if (list.some((term) => typeof term.term_order_key === 'number')) {
    list.sort((a, b) => (b.term_order_key || 0) - (a.term_order_key || 0) || b.term_id.localeCompare(a.term_id))
  }
  return list.map((term) => ({ id: term.term_id, name: term.term_name, level: recommendationLevel[term.recommendation], samples: term.review_count }))
})
const reviewCount = computed(() => summary.data.value?.dimensions[0]?.samples ?? 0)
const ratingText = useRatingText(() => props.schoolId)
const tones = ['var(--danger)', 'var(--warning)', 'var(--c-gray)', 'var(--success)', 'var(--success)']
const ranges = [['all', 'academic.stats.rangeAll'], ['365', 'academic.stats.rangeYear'], ['30', 'academic.stats.rangeMonth']] as const

function refreshAll() {
  void summary.reload()
  void charts.reload()
}

async function more() {
  if (!next.value || loadingMore.value) return
  const controller = new AbortController()
  continuation = controller
  loadingMore.value = true
  moreError.value = ''
  try {
    const stats = await api.statistics({ kind: props.kind, target_id: props.targetId, after: next.value, ...period() }, controller.signal)
    const found = await api.lookup(stats.courses.map((row) => row.course_id), controller.signal)
    if (controller.signal.aborted) return
    names.value = new Map([...names.value, ...found])
    courses.value = [...courses.value, ...stats.courses]
    next.value = stats.next !== next.value ? stats.next : ''
  } catch (failure) {
    if (!controller.signal.aborted) moreError.value = errorCode(failure)
  } finally {
    if (continuation === controller) loadingMore.value = false
  }
}

watch(range, refreshAll)
watch(() => [props.kind, props.targetId], () => {
  range.value = 'all'
  refreshAll()
})
onMounted(refreshAll)
defineExpose({ refresh: refreshAll })
</script>

<template>
  <!-- One card: the overall ratings as thin bars, the recommendation spread beside them,
       then a grid of terms. Every part reads at a glance and the page stays short. -->
  <section class="card stats">
    <header class="stats-head">
      <h2>{{ t('academic.stats.title') }}</h2>
      <span
        v-if="reviewCount"
        class="count"
      >{{ t('academic.stats.reviews', { count: format.number(reviewCount) }) }}</span>
      <div
        class="segmented"
        role="radiogroup"
        :aria-label="t('academic.stats.range')"
      >
        <button
          v-for="[value, label] in ranges"
          :key="value"
          type="button"
          role="radio"
          :aria-checked="range === value"
          @click="range = value"
        >
          {{ t(label) }}
        </button>
      </div>
    </header>
    <p class="subtle scope">
      {{ t(kind === 'teacher' ? 'academic.stats.teacherScope' : 'academic.stats.courseScope') }}
      <template v-if="summary.data.value?.from && summary.data.value?.until">
        {{ t('academic.stats.period', { from: format.date(summary.data.value.from), until: format.date(summary.data.value.until) }) }}
      </template>
    </p>
    <AsyncState
      skeleton="bands"
      :status="summary.status.value"
      :error="summary.error.value"
      @retry="summary.reload"
    >
      <template v-if="summary.data.value">
        <div
          class="stats-overview"
          :class="{ split: range === 'all' && distribution }"
        >
          <RatingBands
            bars
            :bands="summary.data.value.dimensions"
            :school-id="schoolId"
            :samples="kind === 'teacher'"
            :show-courses="kind === 'teacher'"
          />
          <section
            v-if="range === 'all' && distribution"
            class="stats-block"
          >
            <h3>{{ t('browse.recommendationDist') }}</h3>
            <RatingDistribution
              :weights="distribution.weights"
              :samples="distribution.samples"
              :level="recommendation"
            />
          </section>
        </div>

        <section
          v-if="range === 'all' && terms.length"
          class="stats-block"
        >
          <h3>
            {{ t('browse.trendByTerm') }}
            <span class="subtle">{{ t('academic.stats.termsWithData', { count: format.number(terms.length) }) }}</span>
          </h3>
          <ul class="term-grid">
            <li
              v-for="term in terms"
              :key="term.id"
              class="term"
              :class="{ sparse: !term.level }"
            >
              <span class="term-name">{{ term.name }}</span>
              <span class="term-count">{{ format.number(term.samples) }}</span>
              <template v-if="term.level">
                <span class="term-value">
                  <RatingIcon
                    :dimension="0"
                    :level="term.level"
                  />
                  {{ ratingText(0, term.level) }}
                </span>
                <span
                  class="term-meter"
                  :style="{ '--meter': tones[term.level - 1] }"
                  aria-hidden="true"
                >
                  <i :style="{ inlineSize: `${term.level * 20}%` }" />
                </span>
              </template>
              <span
                v-else
                class="term-value muted"
              >{{ t('academic.stats.fewData') }}</span>
            </li>
          </ul>
        </section>

        <CollapseSection
          v-if="kind === 'teacher' && courses.length"
          :label="t('academic.stats.byCourse')"
        >
          <div class="stack">
            <ul class="list">
              <li
                v-for="row in courses"
                :key="row.course_id"
                class="card stack-sm"
              >
                <RouterLink :to="coursePath(row.course_id)">
                  {{ names.get(row.course_id)?.name ?? t('common.unknown') }}
                </RouterLink>
                <RatingBands
                  :bands="row.dimensions"
                  :school-id="schoolId"
                  :samples="false"
                  compact
                />
              </li>
            </ul>
            <ErrorNotice
              v-if="moreError"
              :code="moreError"
              @retry="more"
            />
            <button
              v-else-if="next"
              class="btn"
              type="button"
              :disabled="loadingMore"
              @click="more"
            >
              {{ t('common.loadMore') }}
            </button>
          </div>
        </CollapseSection>
      </template>
    </AsyncState>
  </section>
</template>

<style scoped>
.stats { display: grid; gap: .875rem; container-type: inline-size; }
.stats-head { display: flex; flex-wrap: wrap; align-items: center; gap: .5rem .75rem; }
.stats-head h2 { font-size: 1.125rem; }
.count { padding: .0625rem .5rem; border-radius: var(--pill); background: var(--fill); color: var(--label-2); font-size: .75rem; font-weight: 600; font-variant-numeric: tabular-nums; }
.segmented { display: inline-flex; margin-inline-start: auto; padding: 2px; border-radius: var(--pill); background: var(--fill); }
.segmented button { min-height: 28px; padding: 0 .75rem; border: 0; border-radius: var(--pill); background: none; color: var(--label-2); font: inherit; font-size: .8125rem; cursor: pointer; }
.segmented button[aria-checked="true"] { background: var(--surface); color: var(--label); font-weight: 600; box-shadow: var(--shadow-card); }
.segmented button:focus-visible { outline: 3px solid color-mix(in srgb, var(--accent-fill) 55%, transparent); outline-offset: 1px; }
.scope { margin: -.5rem 0 0; font-size: .75rem; }
.stats-overview { display: grid; gap: 1rem; }
.stats-block { display: grid; gap: .5rem; padding-block-start: .875rem; border-block-start: .5px solid var(--separator); }
.stats-overview > .stats-block { padding-block-start: 0; border: 0; }
.stats-block h3 { display: flex; flex-wrap: wrap; align-items: baseline; gap: .25rem .625rem; font-size: .875rem; font-weight: 600; }
.stats-block h3 .subtle { font-size: .75rem; font-weight: 400; }
/* 学期网格：每格学期名、评价数，下面是推荐度结论和一条细条。 */
.term-grid { display: grid; gap: .375rem; grid-template-columns: repeat(auto-fill, minmax(min(100%, 9.5rem), 1fr)); margin: 0; padding: 0; list-style: none; }
.term { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-content: start; gap: .25rem .5rem; padding: .5rem .625rem; border-radius: var(--radius-sm); background: var(--fill); }
.term-name { font-size: .8125rem; font-weight: 600; }
.term-count { padding: 0 .375rem; border-radius: var(--pill); background: var(--surface); color: var(--label-2); font-size: .6875rem; font-weight: 600; font-variant-numeric: tabular-nums; }
.term-value { grid-column: 1 / -1; display: flex; align-items: center; gap: .25rem; font-size: .75rem; font-weight: 550; }
.term-value :deep(svg) { width: .875rem; height: .875rem; }
.term-meter { grid-column: 1 / -1; height: 4px; border-radius: var(--pill); background: var(--fill-strong); overflow: hidden; }
.term-meter i { display: block; height: 100%; border-radius: inherit; background: var(--meter); }
.term.sparse .term-name { color: var(--label-2); }
@container (min-width: 44rem) {
  .stats-overview.split { grid-template-columns: minmax(0, 3fr) minmax(0, 2fr); align-items: start; }
}
</style>
