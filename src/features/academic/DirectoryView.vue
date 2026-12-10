<script setup lang="ts">
import { teacherPath } from './paths'
import { ChevronsDownUp, ChevronsUpDown, Eye, Scale } from 'lucide-vue-next'
import { computed, onBeforeUnmount, onDeactivated, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink, useRoute } from 'vue-router'
import { useFormat } from '../../app/i18n'
import { useScopedInfiniteQuery, useScopedQuery, type PageResult } from '../../shared/composables/async'
import { hue } from '../../shared/hue'
import { createLimiter } from '../../shared/limit'
import { usePageFilters } from '../../shared/pageFilters'
import { queryKeys, staleTimes, useDetailPrefetch } from '../../shared/query'
import AppSelect from '../../shared/ui/AppSelect.vue'
import ChipScroller from '../../shared/ui/ChipScroller.vue'
import FilterBar from '../../shared/ui/FilterBar.vue'
import PagedState from '../../shared/ui/PagedState.vue'
import PageHeader from '../../shared/ui/PageHeader.vue'
import SearchField from '../../shared/ui/SearchField.vue'
import { toast } from '../../shared/ui/toast'
import { useCampusId } from '../account/access'
import FavoriteButton from '../favorites/FavoriteButton.vue'
import { compareList, maxCompare, toggleCompare } from '../search/compare'
import { knownCredits, useAcademic, type DirectoryFacet, type DirectoryItem, type DirectorySort } from './api'
import DirectoryCourseRows from './DirectoryCourseRows.vue'
import DirectoryGroup from './DirectoryGroup.vue'
import TeacherDirectoryAvatar from './TeacherDirectoryAvatar.vue'
import QuickView from './QuickView.vue'
import RowMore from '../../shared/ui/RowMore.vue'
import { recommendationLevel } from './ratings/levels'
import RatingLevel from './ratings/RatingLevel.vue'

// Course or teacher directory. Rows, counts and facets come from the catalog directory
// endpoint, which only returns visible objects (content state, school, cut-off term,
// teacher marks). Options whose count is zero under the other filters are not shown.
// Filters live in page state, not the address.
const props = defineProps<{ kind: 'course' | 'teacher'; schoolId?: string }>()
const { t } = useI18n()
const format = useFormat()
const api = useAcademic()
const route = useRoute()
const campus = useCampusId()
const school = computed(() => props.schoolId ?? campus.value)
const schoolName = useScopedQuery(
  (scope) => queryKeys.catalog.object(scope, props.schoolId ?? ''),
  async (signal) => (props.schoolId ? (await api.lookup([props.schoolId], signal)).get(props.schoolId)?.name : undefined),
  { enabled: computed(() => Boolean(props.schoolId)), staleTime: staleTimes.dictionaries },
)
const page = usePageFilters(['q', 'category', 'nature', 'department', 'teacher', 'sort', 'view'] as const, {
  defaults: { sort: 'hot', view: 'list' },
})
const prefetch = useDetailPrefetch()
const sorts = computed<DirectorySort[]>(() => (props.kind === 'course' ? ['hot', 'reviews', 'name'] : ['hot', 'recommend', 'name']))
const applied = computed(() => {
  const f = page.values.value
  const course = props.kind === 'course'
  const rawSort = f.sort === 'popular' ? 'hot' : f.sort
  return {
    q: f.q.trim().slice(0, 200),
    category: course ? f.category : '',
    nature: course ? f.nature : '',
    department: f.department,
    teacher: course ? f.teacher : '',
    sort: (sorts.value as string[]).includes(rawSort) ? (rawSort as DirectorySort) : 'hot',
  }
})
const text = ref(applied.value.q)
// The row already knows the name, so the quick view shows its heading before anything loads.
const quick = ref<{ id: string; name: string; note: string }>()

// URL ?view= is authoritative (explicit ?view=list overrides saved browser preference);
// saved preference is used only when ?view= is absent from the URL.
const groupedKey = 'stuhelper.directory.grouped'
const savedGrouped = ref((() => { try { return localStorage.getItem(groupedKey) === '1' } catch { return false } })())
const grouped = computed({
  get: () => {
    if (props.kind !== 'course') return false
    const rawView = typeof route.query.view === 'string' ? route.query.view : ''
    if (rawView === 'dept') return true
    if (rawView === 'list') return false
    return savedGrouped.value
  },
  set: (value: boolean) => {
    savedGrouped.value = value
    try { localStorage.setItem(groupedKey, value ? '1' : '0') } catch { /* private windows keep the default */ }
    page.replace({ view: value ? 'dept' : undefined })
  },
})

function seedRow(row: DirectoryItem) {
  return {
    object: row.object,
    school: { ...row.object, id: row.object.school_id, kind: 'school' as const },
    department: row.departments[0] ?? null,
    categories: row.categories,
    natures: [],
    courses: [],
    teachers: [],
    course_count: 0,
    teacher_count: 0,
  }
}

function prefetchTeacher(row: DirectoryItem) {
  prefetch.schedulePrefetch(row.object.id, seedRow(row), (signal) => api.summary(row.object.id, signal), 120)
}
function seedTeacherNow(row: DirectoryItem) {
  prefetch.cancelPrefetch(row.object.id)
  prefetch.seedSummary(row.object.id, seedRow(row))
}

// Empty IDs serialize as no filter and would load the entire directory in one card.
const namedDepartments = (items: DirectoryFacet[]) => items.filter((facet) => facet.id.trim() && facet.name.trim())
interface DirectoryPageData extends PageResult<DirectoryItem> {
  total: number
  facetTotal: number
  categories: DirectoryFacet[]
  departments: DirectoryFacet[]
}
const emptyFacets = { total: 0, facetTotal: 0, categories: [] as DirectoryFacet[], departments: [] as DirectoryFacet[] }
// Scrolling reads the next page well before the end, so larger pages only cut the number of
// requests. The grouped view reads rows per department and needs only the facets here.
const pageSize = computed(() => (props.kind === 'teacher' ? 100 : grouped.value ? 1 : 50))
const query = (after: string, overrides: Record<string, string | number | undefined> = {}) => {
  const f = applied.value
  return { kind: props.kind, school_id: school.value, q: f.q || undefined, category_id: f.category || undefined, nature_id: f.nature || undefined, department_id: f.department || undefined, teacher_id: f.teacher || undefined, sort: f.sort, after: after || undefined, limit: pageSize.value, ...overrides }
}
// Each arrival of a first page replays the list entrance; appended pages do not.
const arrival = ref(0)
// While a search or filter change loads, the previous rows stay on screen dimmed instead of
// flashing a skeleton. A failed reload clears them.
const results = useScopedInfiniteQuery<DirectoryItem, DirectoryPageData>(
  (scope) => queryKeys.catalog.directory(scope, {
    kind: props.kind,
    school: school.value,
    pageSize: pageSize.value,
    ...applied.value,
  }),
  async (after, signal) => {
    const result = await api.directory(query(after), signal)
    return {
      items: result.items,
      next: result.next,
      total: result.total,
      facetTotal: result.facet_total,
      categories: result.category_facets,
      departments: namedDepartments(result.department_facets),
    }
  },
  { resetOnConflict: true, keepRows: true, staleTime: staleTimes.directory },
)
const facets = computed(() => {
  const first = results.pages.value[0]
  if (!first) return emptyFacets
  return {
    total: first.total,
    facetTotal: first.facetTotal,
    categories: first.categories,
    departments: first.departments,
  }
})
watch(() => results.pages.value[0], (first, prev) => {
  if (first && first !== prev) arrival.value += 1
})
// Department facets keep every condition, so with a department chosen the other departments
// would all count zero. A one-row request without the department supplies their counts.
const otherDepartments = useScopedQuery(
  (scope) => [scope.principalId ?? 'anon', scope.schoolId ?? 'global', 'catalog', 'other-departments', props.kind, school.value, applied.value],
  async (signal) => (applied.value.department ? namedDepartments((await api.directory(query('', { department_id: undefined, limit: 1 }), signal)).department_facets) : undefined),
  { staleTime: staleTimes.directory },
)
const teacherName = useScopedQuery(
  (scope) => [scope.principalId ?? 'anon', scope.schoolId ?? 'global', 'catalog', 'teacher-filter-name', applied.value.teacher],
  async (signal) => (applied.value.teacher ? (await api.lookup([applied.value.teacher], signal)).get(applied.value.teacher)?.name ?? '' : ''),
  { staleTime: staleTimes.dictionaries },
)

const categories = computed(() => facets.value.categories.filter((f) => f.count > 0 || f.id === applied.value.category))
const departments = computed(() => (otherDepartments.data.value ?? facets.value.departments).filter((f) => f.count > 0 || f.id === applied.value.department))
const departmentName = (id: string) => departments.value.find((f) => f.id === id)?.name ?? facets.value.departments.find((f) => f.id === id)?.name ?? ''
const count = computed(() => facets.value.total)

watch(() => applied.value.q, (value) => {
  text.value = value
})

// Typing waits for a pause so each key press does not start a request.
let typing: ReturnType<typeof setTimeout> | undefined
// A pending search must not write into another page's state after this one is left.
onBeforeUnmount(() => clearTimeout(typing))
// The page stays alive behind a detail page (App.vue). Leaving drops the unsent search and the
// quick view, which must not float over the next page; filters, rows and position stay.
onDeactivated(() => {
  clearTimeout(typing)
  text.value = applied.value.q
  quick.value = undefined
})
watch(text, (value) => {
  clearTimeout(typing)
  if (value.trim() === applied.value.q) return
  typing = setTimeout(() => {
    page.replace({ q: value.trim() || undefined })
  }, 250)
})
const set = (changes: Partial<Record<'q' | 'category' | 'nature' | 'department' | 'teacher' | 'sort', string | undefined>>) => page.replace(changes)
const clear = () => { text.value = ''; set({ q: undefined, category: undefined, nature: undefined, department: undefined, teacher: undefined }) }

const activeFilters = computed(() => [
  ...(applied.value.nature ? [{ key: 'nature', label: t('academic.directory.nature'), clear: () => set({ nature: undefined }) }] : []),
  ...(applied.value.category ? [{ key: 'category', label: facets.value.categories.find((f) => f.id === applied.value.category)?.name ?? t('browse.category'), clear: () => set({ category: undefined }) }] : []),
  ...(applied.value.department ? [{ key: 'department', label: departmentName(applied.value.department) || t('browse.department'), clear: () => set({ department: undefined }) }] : []),
  ...(applied.value.teacher ? [{ key: 'teacher', label: t('academic.directory.taughtBy', { name: teacherName.data.value || t('common.unknown') }), clear: () => set({ teacher: undefined }) }] : []),
  ...(applied.value.q ? [{ key: 'q', label: `“${applied.value.q}”`, clear: () => { text.value = ''; set({ q: undefined }) } }] : []),
])

// The grouped view lists every department of the current result. Each department reads its own
// rows, so the header counts and "show all" always cover the whole department.
const PREVIEW = 5
// One switch for every department card. Each card applies it when it reaches the screen, so
// expanding everything only reads the departments the reader actually scrolls to.
const bulk = ref<{ expanded: boolean; turn: number }>({ expanded: false, turn: 0 })
const setAll = (expanded: boolean) => { bulk.value = { expanded, turn: bulk.value.turn + 1 } }
// At most two department pages are read at once, however many departments are expanded.
const fullReads = createLimiter(2)
const groups = computed(() => facets.value.departments.filter((f) => f.count > 0).map((f) => ({ id: f.id, name: f.name, count: f.count, reviews: f.review_count })))

// Departments are laid out as a masonry: as many columns as fit, each card placed in the
// column that is shortest so far by its expected collapsed height. Columns stay fixed after
// placement, so expanding a card only moves the cards below it in the same column.
const masonry = ref<HTMLElement>()
const columnCount = ref(1)
const columnWidth = 26 * 16
let widths: ResizeObserver | undefined
watch(masonry, (element) => {
  widths?.disconnect()
  if (!element || typeof ResizeObserver === 'undefined') return
  const measure = () => { columnCount.value = Math.max(1, Math.floor((element.clientWidth + 14) / (columnWidth + 14))) }
  measure()
  widths = new ResizeObserver(measure)
  widths.observe(element)
})
onBeforeUnmount(() => widths?.disconnect())
const columns = computed(() => {
  const out = Array.from({ length: columnCount.value }, () => ({ height: 0, items: [] as typeof groups.value }))
  for (const group of groups.value) {
    const rows = Math.min(group.count, PREVIEW)
    const height = 3 + rows * 3.5 + (group.count > PREVIEW ? 2.5 : 0)
    const target = out.reduce((low, column) => (column.height < low.height ? column : low))
    target.items.push(group)
    target.height += height
  }
  return out.map((column) => column.items)
})
// Department facets can overlap. Keep a route to every result without inferring an
// unassigned count from those non-exclusive totals.
async function loadDepartment(id: string, after: string, limit: number, signal: AbortSignal) {
  const result = await api.directory(query(after, { department_id: id, limit }), signal)
  return { items: result.items, next: result.next, total: result.total }
}
const reviewText = (n: number) => (n ? t('browse.reviewCount', { p0: format.value.number(n) }) : t('browse.noReviews'))
const sub = (row: DirectoryItem) => {
  const credits = knownCredits(row.object)
  return [row.object.code, credits === undefined ? '' : t('academic.subject.credits', { credits: format.value.number(credits) })].filter(Boolean).join(' · ')
}
const listKey = computed(() => `${arrival.value}|${grouped.value}`)
const level = (row: DirectoryItem) => recommendationLevel[row.recommendation]
const open = (row: DirectoryItem) => { quick.value = { id: row.object.id, name: row.object.name, note: props.kind === 'course' ? [sub(row), row.departments[0]?.name].filter(Boolean).join(' · ') : row.departments[0]?.name ?? '' } }
const loadAvatar = createLimiter(4)
function compare(id: string) {
  if (!toggleCompare(props.kind, id)) toast(t('browse.compareLimit', { p0: format.value.number(maxCompare) }))
}
const inCompare = (id: string) => compareList[props.kind].includes(id)
</script>

<template>
  <div class="stack list-page">
    <PageHeader
      :title="t(kind === 'course' ? 'nav.courses' : 'nav.teachers')"
      :eyebrow="schoolName.data.value"
      :description="results.status.value === 'ready' || results.items.value.length ? t(kind === 'course' ? 'browse.totalCourses' : 'browse.totalTeachers', { p0: format.number(count) }) : ''"
    />
    <div class="stack-sm toolbar">
      <ChipScroller
        v-if="kind === 'course' && categories.length"
        :label="t('browse.courseCategory')"
        :active="applied.category"
      >
        <button
          class="d-chip"
          type="button"
          :aria-pressed="!applied.category"
          @click="set({ category: undefined })"
        >
          {{ t('browse.all') }} <span class="num">{{ format.number(facets.facetTotal) }}</span>
        </button>
        <button
          v-for="tab in categories"
          :key="tab.id"
          class="d-chip"
          type="button"
          :aria-pressed="applied.category === tab.id"
          @click="set({ category: tab.id })"
        >
          <span
            class="d-chip-dot"
            :style="{ '--hue': hue(tab.id) }"
            aria-hidden="true"
          />{{ tab.name }} <span class="num">{{ format.number(tab.count) }}</span>
        </button>
      </ChipScroller>
      <div class="row filters">
        <SearchField
          v-model="text"
          :aria-label="t(kind === 'course' ? 'browse.searchCourses' : 'browse.searchTeachers')"
          :placeholder="t(kind === 'course' ? 'browse.searchCourseHint' : 'browse.searchTeacherName')"
        />
        <AppSelect
          :model-value="applied.department"
          class="select mini"
          :aria-label="t('browse.offeringDepartment')"
          @update:model-value="(value: string) => set({ department: value || undefined })"
        >
          <option value="">
            {{ t('browse.allDepartments') }}
          </option>
          <option
            v-for="d in departments"
            :key="d.id"
            :value="d.id"
          >
            {{ d.name }}
          </option>
        </AppSelect>
        <AppSelect
          :model-value="applied.sort"
          class="select mini"
          :aria-label="t('browse.sort')"
          @update:model-value="(value: string) => set({ sort: value === 'hot' ? undefined : value })"
        >
          <option value="hot">
            {{ t('browse.hottest') }}
          </option>
          <option
            v-if="kind === 'teacher'"
            value="recommend"
          >
            {{ t('browse.mostRecommended') }}
          </option>
          <option
            v-if="kind === 'course'"
            value="reviews"
          >
            {{ t('browse.mostReviews') }}
          </option>
          <option value="name">
            {{ t('browse.byName') }}
          </option>
        </AppSelect>
        <div
          v-if="kind === 'course'"
          class="d-seg view"
          role="group"
          :aria-label="t('browse.listMode')"
        >
          <button
            class="btn"
            type="button"
            :aria-pressed="!grouped"
            @click="grouped = false"
          >
            {{ t('browse.all') }}
          </button>
          <button
            class="btn"
            type="button"
            :aria-pressed="grouped"
            @click="grouped = true"
          >
            {{ t('browse.byDepartment') }}
          </button>
        </div>
      </div>
      <FilterBar
        :items="activeFilters"
        @clear-all="clear"
      />
      <div
        v-if="kind === 'course' && grouped && groups.length"
        class="bulk"
        role="group"
        :aria-label="t('browse.groupDisplay')"
      >
        <button
          class="btn btn-sm"
          type="button"
          @click="setAll(true)"
        >
          <ChevronsUpDown aria-hidden="true" />{{ t('browse.expandAllGroups') }}
        </button>
        <button
          class="btn btn-sm"
          type="button"
          @click="setAll(false)"
        >
          <ChevronsDownUp aria-hidden="true" />{{ t('browse.collapseAllGroups') }}
        </button>
      </div>
      <span
        class="visually-hidden"
        aria-live="polite"
      >{{ results.status.value === 'ready' ? t(kind === 'course' ? 'browse.totalCourses' : 'browse.totalTeachers', { p0: format.number(count) }) : '' }}</span>
    </div>

    <PagedState
      :status="results.status.value"
      :error="results.error.value"
      :count="results.items.value.length"
      :next="grouped && kind === 'course' ? '' : results.next.value"
      auto
      :appending="results.appending.value"
      :retry-label="t(kind === 'course' ? 'academic.directory.reloadCourses' : 'academic.directory.reloadTeachers')"
      :empty-text="t(activeFilters.length ? (kind === 'course' ? 'browse.noMatchCourses' : 'browse.noMatchTeachers') : 'academic.directory.empty')"
      :total="count"
      :filtered="activeFilters.length > 0"
      @retry="results.reload"
      @more="results.loadMore"
    >
      <!-- One teacher per row, like the course rows: avatar, name, then college · review count; the
           verdict, favorite and the quick view and compare actions at the end. The biography
           moves to the quick view and the teacher page. -->
      <ul
        v-if="kind === 'teacher'"
        :key="listKey"
        class="rows d-list-in"
        :class="{ stale: results.refreshing.value }"
        :aria-busy="results.refreshing.value || undefined"
      >
        <li
          v-for="row in results.items.value"
          :key="row.object.id"
        >
          <div class="row-item teacher-row">
            <TeacherDirectoryAvatar
              :id="row.object.id"
              class="teacher-face"
              :name="row.object.name"
              :url="row.avatar_url"
              :limit="loadAvatar"
            />
            <div class="row-main">
              <RouterLink
                class="row-title"
                :to="teacherPath(row.object)"
                @mouseenter="prefetchTeacher(row)"
                @mouseleave="prefetch.cancelPrefetch(row.object.id)"
                @click="seedTeacherNow(row)"
              >
                {{ row.object.name }}
              </RouterLink>
              <p class="row-meta">
                <span
                  v-if="row.departments[0]"
                  class="wrap"
                >{{ row.departments[0].name }}</span>
                <span>{{ row.review_count ? t('browse.reviewCount', { p0: format.number(row.review_count) }) : t('browse.noReviews') }}</span>
              </p>
            </div>
            <div class="row-end">
              <RatingLevel
                v-if="level(row)"
                class="teacher-level"
                :level="level(row)"
              />
              <button
                class="btn btn-sm btn-icon btn-quiet desk"
                type="button"
                :aria-label="t('browse.quickViewItem', { p0: row.object.name })"
                @click="open(row)"
              >
                <Eye aria-hidden="true" />
              </button>
              <button
                class="btn btn-sm btn-icon btn-quiet desk"
                type="button"
                :aria-label="inCompare(row.object.id) ? t('browse.removeItemFromCompare', { p0: row.object.name }) : t('browse.compareItem', { p0: row.object.name })"
                :aria-pressed="inCompare(row.object.id)"
                @click="compare(row.object.id)"
              >
                <Scale aria-hidden="true" />
              </button>
              <FavoriteButton
                :id="row.object.id"
                kind="teacher"
                quiet
              />
              <RowMore
                phone-only
                :label="t('browse.moreActionsFor', { p0: row.object.name })"
                :items="[{ label: t('browse.quickView'), icon: Eye, action: () => open(row) }, { label: inCompare(row.object.id) ? t('browse.removeFromCompare') : t('browse.addToCompare'), icon: Scale, action: () => compare(row.object.id) }]"
              />
            </div>
          </div>
        </li>
      </ul>
      <div
        v-else-if="grouped"
        :key="listKey"
        ref="masonry"
        class="masonry d-list-in"
        :class="{ stale: results.refreshing.value }"
        :aria-busy="results.refreshing.value || undefined"
      >
        <div
          v-for="(column, index) in columns"
          :key="index"
          class="masonry-column"
        >
          <DirectoryGroup
            v-for="group in column"
            :key="group.id"
            v-slot="{ rows }"
            :name="group.name"
            :hue="hue(group.id)"
            :count="group.count"
            :summary="t('browse.groupCourses', { p0: format.number(group.count), p1: reviewText(group.reviews) })"
            :preview="PREVIEW"
            :bulk="bulk"
            :queue="fullReads"
            :load="(after, limit, signal) => loadDepartment(group.id, after, limit, signal)"
          >
            <DirectoryCourseRows
              :rows="rows"
              compact
              @open="open"
              @compare="compare"
            />
          </DirectoryGroup>
        </div>
      </div>
      <div
        v-else
        :key="listKey"
        class="sections d-list-in"
        :class="{ stale: results.refreshing.value }"
        :aria-busy="results.refreshing.value || undefined"
      >
        <section class="card flush">
          <DirectoryCourseRows
            :rows="results.items.value"
            @open="open"
            @compare="compare"
          />
        </section>
      </div>
    </PagedState>
    <QuickView
      :id="quick?.id"
      :kind="kind"
      :name="quick?.name"
      :note="quick?.note"
      @close="quick = undefined"
    />
  </div>
</template>

<style scoped>
.list-page { gap: 1rem; }
/* The filter area stays visible on desktop. On phones it would cover too much of the list. */
@media (min-width: 761px) { .toolbar { position: sticky; inset-block-start: var(--nav-height); z-index: 30; margin-inline: -.5rem; padding: .5rem; background: var(--bg); } }
.filters { gap: .5rem; }
.mini { width: auto; min-height: 42px; padding-block: .375rem; border-radius: var(--pill); background-color: var(--surface); box-shadow: var(--shadow-card); font-size: .9375rem; flex: 1 1 8rem; }
@media (min-width: 761px) { .mini { flex: 0 1 11rem; } }
.num { margin-inline-start: .125rem; opacity: .6; font-size: .8125rem; font-variant-numeric: tabular-nums; }
.view { flex: none; margin-inline-start: auto; }
.view .btn { width: auto; padding-inline: .75rem; font-size: .8125rem; }
.teacher-face { width: 36px; height: 36px; font-size: .875rem; }
.teacher-level { margin-inline-end: .375rem; font-size: .8125rem; }
/* Desktop shows quick view and compare as icons; phones keep favorite and put both in the phone-only row menu. */
@media (max-width: 760px) {
  .teacher-row .desk { display: none; }
}
/* Rows of the previous result stay while the next one loads, dimmed so they read as not current. */
.stale { opacity: .5; pointer-events: none; transition: opacity .2s .15s; }
.sections { display: grid; gap: .875rem; }
.bulk { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: .375rem; }
/* On phones the toolbar scrolls away, so the switch floats above the list instead. */
@media (max-width: 760px) {
  .bulk { position: fixed; inset-block-end: calc(var(--tab-height, 0px) + var(--safe-bottom) + .75rem); inset-inline: 0; z-index: 30; justify-content: center; pointer-events: none; }
  .bulk .btn { pointer-events: auto; background: var(--glass-strong); box-shadow: var(--shadow-float); backdrop-filter: var(--glass-filter); -webkit-backdrop-filter: var(--glass-filter); }
}
.masonry { display: flex; align-items: flex-start; gap: .875rem; }
.masonry-column { display: grid; flex: 1 1 0; gap: .875rem; min-width: 0; }
.flush { min-width: 0; padding: 0; overflow: hidden; container-type: inline-size; }
</style>
