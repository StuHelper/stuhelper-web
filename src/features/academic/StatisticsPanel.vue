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

// Course statistics use every visible review of the course. Teacher statistics
// average course means of reviews attributed to the teacher, one course at a time.
const props = defineProps<{ kind: 'course' | 'teacher'; targetId: string; schoolId: string }>()
const { t } = useI18n()
const format = useFormat()
const api = useAcademic()
const range = ref<'all' | '730'>('all')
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
}, { keepData: true })

// The term grid and distribution come from the summary, which always covers every term;
// "last two years" keeps the terms of the last two school years by the catalogue's order key.
const charts = useAsync(async (signal) => {
  return (await api.summaries(props.kind, [props.targetId], true, signal)).items[0]
})

function termCutoff() {
  const now = new Date()
  const month = now.getMonth() + 1
  return (now.getFullYear() - 2) * 10 + (month >= 9 ? 3 : month >= 7 ? 2 : 1)
}
// Terms newest first, each with its review count and all five ratings. A term the server
// leaves unrated has too few reviews to summarise and says so instead.
const terms = computed(() => {
  if (!charts.data.value?.review_count) return []
  const list = [...(charts.data.value.terms ?? [])]
  if (list.some((term) => typeof term.term_order_key === 'number')) {
    list.sort((a, b) => (b.term_order_key || 0) - (a.term_order_key || 0) || b.term_id.localeCompare(a.term_id))
  }
  const recent = range.value === 'all' ? list : list.filter((term) => (term.term_order_key ?? 0) >= termCutoff())
  return recent.map((term) => ({ id: term.term_id, name: term.term_name, rated: recommendationLevel[term.recommendation] > 0, dimensions: term.dimensions, samples: term.review_count }))
})
const reviewCount = computed(() => summary.data.value?.dimensions[0]?.samples ?? 0)
const ranges = [['730', 'academic.stats.rangeTwoYears'], ['all', 'academic.stats.rangeAll']] as const

function refreshAll() {
  void summary.reload()
  void charts.reload()
}
const reviewCountLabel = computed(() => t('academic.stats.reviews', { count: format.value.number(reviewCount.value) }))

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

watch(range, () => void summary.reload())
watch(() => [props.kind, props.targetId], () => {
  summary.clear()
  charts.clear()
  range.value = 'all'
  refreshAll()
})
onMounted(refreshAll)
defineExpose({ refresh: refreshAll })
</script>

<template>
  <!-- One card: the five overall ratings as bars, then a grid of terms
       with the same five bars each. The page stays short. -->
  <section class="card stats">
    <header class="stats-head">
      <h2>{{ t('academic.stats.title') }}</h2>
      <span
        v-if="reviewCount"
        class="count"
        :title="reviewCountLabel"
        :aria-label="reviewCountLabel"
      >{{ format.number(reviewCount) }}</span>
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
      :refreshing="summary.status.value === 'loading' && !!summary.data.value"
      :error="summary.error.value"
      @retry="summary.reload"
    >
      <template v-if="summary.data.value">
        <RatingBands
          bars
          :bands="summary.data.value.dimensions"
          :school-id="schoolId"
          :samples="kind === 'teacher'"
          :show-courses="kind === 'teacher'"
        />

        <section
          v-if="kind === 'course' && charts.data.value?.assessment_methods?.length"
          class="stats-block"
        >
          <h3>{{ t('academic.assessment.allTerms') }}</h3>
          <dl class="facts">
            <div
              v-for="{ method, count } in charts.data.value.assessment_methods"
              :key="method"
            >
              <dt>{{ t(`academic.assessment.methods.${method}`) }}</dt>
              <dd>{{ format.number(count) }}</dd>
            </div>
          </dl>
        </section>

        <section
          v-if="terms.length"
          class="stats-block"
        >
          <h3>
            {{ t('academic.stats.byTerm') }}
            <span class="subtle">{{ t('academic.stats.termsWithData', { count: format.number(terms.length) }) }}</span>
          </h3>
          <ul class="term-grid">
            <li
              v-for="term in terms"
              :key="term.id"
              class="term"
              :class="{ sparse: !term.rated }"
            >
              <span class="term-name">{{ term.name }}</span>
              <span
                class="count"
                :title="t('academic.stats.reviews', { count: format.number(term.samples) })"
                :aria-label="t('academic.stats.reviews', { count: format.number(term.samples) })"
              >{{ format.number(term.samples) }}</span>
              <RatingBands
                v-if="term.rated"
                class="term-bands"
                mini
                :bands="term.dimensions"
                :school-id="schoolId"
                :samples="false"
              />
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
/* 统计里的独立样本数用中性胶囊：12px、等宽数字；列表里的辅助计数（收藏夹、资料目录）只用弱化文字。 */
.count { display: inline-grid; place-items: center; min-width: 1.5rem; padding: 0 .4375rem; border-radius: var(--pill); background: var(--fill); color: var(--label-2); font-size: .75rem; font-weight: 600; line-height: 1.25rem; font-variant-numeric: tabular-nums; }
.segmented { display: inline-flex; margin-inline-start: auto; padding: 2px; border-radius: var(--pill); background: var(--fill); }
.segmented button { min-height: 28px; padding: 0 .75rem; border: 0; border-radius: var(--pill); background: none; color: var(--label-2); font: inherit; font-size: .8125rem; cursor: pointer; }
.segmented button[aria-checked="true"] { background: var(--surface); color: var(--label); font-weight: 600; box-shadow: var(--shadow-card); }
.segmented button:focus-visible { outline: 3px solid color-mix(in srgb, var(--accent-fill) 55%, transparent); outline-offset: 1px; }
.scope { margin: -.5rem 0 0; font-size: .75rem; }
.stats-block { display: grid; gap: .5rem; padding-block-start: .875rem; border-block-start: .5px solid var(--separator); }
.stats-block h3 { display: flex; flex-wrap: wrap; align-items: baseline; gap: .25rem .625rem; font-size: .875rem; font-weight: 600; }
.stats-block h3 .subtle { font-size: .75rem; font-weight: 400; }
/* 学期网格：每格学期名和评价数，下面五项评分各占一行。 */
/* auto-fit 让少量学期铺满一行；四个以内时整体限宽 44rem，免得三张卡在宽屏上拉得过长。
   9rem 下限让 375px 手机仍放两张，窄卡里评分改为名称和等级词一行、条在下一行。 */
.term-grid { display: grid; gap: .375rem; grid-template-columns: repeat(auto-fit, minmax(min(100%, 9rem), 1fr)); max-inline-size: 44rem; margin: 0; padding: 0; list-style: none; }
.term-grid:has(> li:nth-child(5)) { max-inline-size: none; }
.term { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-content: start; align-items: center; gap: .375rem .5rem; padding: .5rem .625rem; border-radius: var(--radius-sm); background: var(--fill); }
.term-name { font-size: .8125rem; font-weight: 600; }
.term .count { background: var(--surface); }
.term-bands, .term-value { grid-column: 1 / -1; }
.term-value { font-size: .75rem; }
.term.sparse .term-name { color: var(--label-2); }
</style>
