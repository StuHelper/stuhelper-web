<script setup lang="ts">
import { hue } from '../../shared/hue'
import FavoriteButton from '../favorites/FavoriteButton.vue'
import CompareButton from '../search/CompareButton.vue'
import { ChevronDown, PenLine } from 'lucide-vue-next'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink, useRoute, useRouter } from 'vue-router'
import { useFormat } from '../../app/i18n'
import { withFilters } from '../../shared/pageFilters'
import { ApiError } from '../../shared/api/errors'
import { useAsync, usePaged } from '../../shared/composables/async'
import { rememberPage } from '../../shared/recent'
import AsyncState from '../../shared/ui/AsyncState.vue'
import PageHeader from '../../shared/ui/PageHeader.vue'
import PagedState from '../../shared/ui/PagedState.vue'
import { knownCredits, listSize, useAcademic, type Result } from './api'
import { subjectPath } from './paths'
import ReviewEditor from './ReviewEditor.vue'
import ReviewFeed from './ReviewFeed.vue'
import StatisticsPanel from './StatisticsPanel.vue'
import SubjectNotFound from './SubjectNotFound.vue'
import TeacherHomepagePanel from './TeacherHomepagePanel.vue'
import TeacherNotesPanel from './TeacherNotesPanel.vue'
import { extras } from '../../shared/extras'
import { feature, useCapabilities } from '../../shared/capabilities'
import TabBar from '../../shared/ui/TabBar.vue'

// Course home or teacher home: facts, rating summary, reviews and the related teachers or courses.
const props = defineProps<{ kind: 'course' | 'teacher'; id: string }>()
const { t } = useI18n()
const capabilities = useCapabilities()
const canReadReviews = computed(() => capabilities.has(feature.reviews))
const canWriteReviews = computed(() => capabilities.has(feature.reviewsWrite))
const format = useFormat()
const api = useAcademic()
const route = useRoute()
const router = useRouter()
const composing = ref(false)
const writingReview = computed(() => canWriteReviews.value && composing.value)
const factsOpen = ref(false)
watch(composing, () => { factsOpen.value = false })
// The facts fold only on phones; wide screens keep them open beside nothing else to save.
const narrow = ref(false)
let narrowQuery: MediaQueryList | undefined
const trackNarrow = () => { narrow.value = !!narrowQuery?.matches }
onMounted(() => {
  narrowQuery = typeof window.matchMedia === 'function' ? window.matchMedia('(max-width: 760px)') : undefined
  trackNarrow()
  narrowQuery?.addEventListener('change', trackNarrow)
})
onBeforeUnmount(() => narrowQuery?.removeEventListener('change', trackNarrow))
const foldable = computed(() => writingReview.value && narrow.value)
const folded = computed(() => foldable.value && !factsOpen.value)
const published = ref('')
// Teaching classes, their times and places are not shown to users; a course lists its
// teachers and a teacher lists the courses taught.
type SubjectTab = 'reviews' | 'mentor' | 'related'
const chosenTab = ref<SubjectTab>('reviews')
const tab = computed({
  get: () => canReadReviews.value ? chosenTab.value : 'related',
  set: (value: SubjectTab) => { chosenTab.value = value },
})
const tabs = computed(() => [
  ...(canReadReviews.value ? [{ value: 'reviews' as const, label: t(props.kind === 'course' ? 'academic.subject.courseReviews' : 'academic.subject.teacherCourseReviews') }] : []),
  ...(canReadReviews.value && props.kind === 'teacher' ? [{ value: 'mentor' as const, label: t('academic.subject.mentorReviews') }] : []),
  { value: 'related' as const, label: t(props.kind === 'course' ? 'academic.subject.teachers' : 'academic.subject.courses') },
])
const statistics = ref<InstanceType<typeof StatisticsPanel>>()
const courseFeed = ref<InstanceType<typeof ReviewFeed>>()
const mentorFeed = ref<InstanceType<typeof ReviewFeed>>()

// The route has already resolved the page address to this internal id (SubjectRoute).
const entry = useAsync(async (signal) => {
  const data = await api.summary(props.id, signal)
  // An id of another kind must not render as this page.
  if (data.object.kind !== props.kind) throw new ApiError('not_found')
  return data
})
const subject = computed(() => entry.data.value?.object)
const credits = computed(() => (subject.value ? knownCredits(subject.value) : undefined))
// One-line summary of the folded facts while writing: the code and the college, when known.
const factsSummary = computed(() => [subject.value?.code, entry.data.value?.department?.name].filter((piece): piece is string => !!piece))
const related = usePaged(async (after, signal) => {
  const page = await api.objects(props.kind === 'course' ? { kind: 'teacher', course_id: props.id, after, limit: listSize } : { kind: 'course', teacher_id: props.id, after, limit: listSize }, signal)
  return { items: page.items, next: page.next }
})


// The review launcher opens a course with `write=1` and, for an own course, its term and teachers.
// The editor opens once; the parameters are then dropped so a reload or a return does
// not open it again.
const launchTerm = ref<string>()
const launchTeachers = ref<string[]>()
watch(composing, (open) => { if (!open) { launchTerm.value = undefined; launchTeachers.value = undefined } })
watch(() => [props.kind, props.id, route.query.write] as const, ([kind, , write]) => {
  if (kind !== 'course' || write !== '1') return
  if (canWriteReviews.value) {
    launchTerm.value = typeof route.query.term === 'string' ? route.query.term : undefined
    launchTeachers.value = typeof route.query.teachers === 'string' && route.query.teachers ? route.query.teachers.split(',') : undefined
    composing.value = true
  }
  const rest = { ...route.query }
  delete rest.write
  delete rest.term
  delete rest.teachers
  void router.replace({ query: rest, hash: route.hash })
}, { immediate: true })

// A review link lands with `review=<root id>` (and `reply=<id>` for a reply in its
// discussion); a teacher's mentor comment also carries `tab=mentor`.
const pinnedReview = computed(() => (typeof route.query.review === 'string' ? route.query.review : undefined))
const focusReply = computed(() => (typeof route.query.reply === 'string' ? route.query.reply : undefined))

watch(() => [props.kind, props.id], () => {
  if (route.query.write !== '1') composing.value = false
  published.value = ''
  tab.value = route.query.tab === 'mentor' && props.kind === 'teacher' ? 'mentor' : 'reviews'
  void entry.reload()
  void related.reload()
}, { immediate: true })

watch(subject, (value) => {
  if (value) rememberPage({ path: subjectPath(props.kind, value), title: value.name, kind: props.kind })
})

function submitted(result: Result) {
  composing.value = false
  published.value = t(result.state === 'pending' ? 'academic.editor.pending' : 'academic.editor.published')
  statistics.value?.refresh()
  courseFeed.value?.refresh()
  mentorFeed.value?.refresh()
}

</script>

<template>
  <SubjectNotFound
    v-if="entry.status.value === 'error' && entry.error.value === 'not_found'"
    :kind="kind"
  />
  <AsyncState
    v-else
    skeleton="detail"
    :status="entry.status.value"
    :error="entry.error.value"
    @retry="entry.reload"
  >
    <div
      v-if="entry.data.value && subject"
      class="stack-lg appear"
    >
      <PageHeader
        class="subject-head"
        :back="kind === 'course' ? '/courses' : '/teachers'"
        :back-label="t(kind === 'course' ? 'nav.courses' : 'nav.teachers')"
        :title="subject.name"
      >
        <p
          v-if="subject.course_type === 'sports_project'"
          class="muted"
        >
          <span class="tag">{{ t('academic.subject.sportsProject') }}</span>
        </p>
        <p
          v-if="entry.data.value.department"
          class="muted"
        >
          {{ entry.data.value.department.name }}
        </p>
        <p
          v-if="subject.inactive"
          class="notice notice-warning small"
        >
          {{ t('academic.subject.inactiveNotice') }}
        </p>
        <template #actions>
          <component
            :is="action"
            v-for="(action, index) in extras.subjectActions"
            :id="id"
            :key="index"
            :kind="kind"
          />
          <FavoriteButton
            v-if="capabilities.has(feature.favorites)"
            :id="id"
            :kind="kind"
            text
          />
          <CompareButton
            v-if="canReadReviews"
            :id="id"
            :kind="kind"
          />
          <RouterLink
            v-if="kind === 'course' && capabilities.has(feature.resources)"
            class="btn"
            :to="withFilters('/resources', { course_id: subject.id })"
          >
            {{ t('academic.subject.resources') }}
          </RouterLink>
          <!-- The main action closes the row on wide screens. On phones it takes the first line by itself
               and the other actions wrap below it, so none of them is hidden off screen. -->
          <button
            v-if="canWriteReviews && !composing && !subject.inactive"
            class="btn btn-primary write"
            type="button"
            @click="composing = true"
          >
            <PenLine aria-hidden="true" />{{ t(kind === 'course' ? 'academic.subject.writeCourse' : 'academic.subject.writeMentor') }}
          </button>
        </template>
      </PageHeader>

      <p
        v-if="published"
        class="notice notice-success"
        role="status"
      >
        {{ published }}
      </p>

      <!-- The course or teacher facts sit on top as a compact summary, the same while reading
           and while writing; below them the form, or the statistics and reviews, span the page. -->
      <div class="subject-layout">
        <div class="stack-lg">
          <!-- Keep the course note draft and any pending write while the review editor is open. -->
          <TeacherNotesPanel
            v-if="kind === 'course' && canReadReviews"
            :key="`note:${id}`"
            :course-id="id"
            :visible="!writingReview"
          />
          <ReviewEditor
            v-if="writingReview"
            :key="`review:${id}`"
            :kind="kind === 'course' ? 'course' : 'mentor'"
            :target-id="id"
            :school-id="subject.school_id"
            :initial-term-id="launchTerm"
            :initial-teacher-ids="launchTeachers"
            @submitted="submitted"
            @cancel="composing = false"
          />
          <template v-else>
            <StatisticsPanel
              v-if="canReadReviews"
              ref="statistics"
              :kind="kind"
              :target-id="id"
              :school-id="subject.school_id"
            />
            <TeacherHomepagePanel
              v-if="kind === 'teacher'"
              :teacher-id="id"
            />
            <component
              :is="panel"
              v-for="(panel, index) in extras.subjectPanels"
              :id="id"
              :key="index"
              :kind="kind"
            />

            <section class="section">
              <TabBar
                v-model="tab"
                :tabs="tabs"
                :label="t('academic.subject.sections')"
                id-prefix="subject"
              />
              <div
                id="subject-panel"
                role="tabpanel"
                :aria-labelledby="`subject-tab-${tab}`"
              >
                <ReviewFeed
                  v-if="tab === 'reviews'"
                  ref="courseFeed"
                  kind="course"
                  :pinned-id="kind === 'course' ? pinnedReview : undefined"
                  :focus-reply="focusReply"
                  :target-id="kind === 'course' ? id : undefined"
                  :teacher-id="kind === 'teacher' ? id : undefined"
                  :school-id="subject.school_id"
                  filterable
                />
                <ReviewFeed
                  v-else-if="tab === 'mentor'"
                  ref="mentorFeed"
                  kind="mentor"
                  :pinned-id="route.query.tab === 'mentor' ? pinnedReview : undefined"
                  :focus-reply="focusReply"
                  :target-id="id"
                  :school-id="subject.school_id"
                />
                <PagedState
                  v-else
                  :status="related.status.value"
                  :error="related.error.value"
                  :count="related.items.value.length"
                  :next="related.next.value"
                  :appending="related.appending.value"
                  :empty-text="t(kind === 'course' ? 'academic.subject.noTeachers' : 'academic.subject.noCourses')"
                  @retry="related.reload"
                  @more="related.loadMore"
                >
                  <ul class="grid related">
                    <li
                      v-for="item in related.items.value"
                      :key="item.id"
                    >
                      <RouterLink
                        class="card card-link stack-sm"
                        :to="subjectPath(kind === 'course' ? 'teacher' : 'course', item)"
                      >
                        <span class="card-title">{{ item.name }}</span>
                        <span
                          v-if="kind === 'teacher'"
                          class="small muted"
                        >{{ knownCredits(item) === undefined ? t('academic.subject.creditsUnknown') : t('academic.subject.credits', { credits: format.number(knownCredits(item) ?? 0) }) }}</span>
                      </RouterLink>
                    </li>
                  </ul>
                </PagedState>
              </div>
            </section>
          </template>
        </div>

        <aside
          class="card stack facts-card"
          :class="{ folded }"
        >
          <!-- While writing on a phone the facts fold to one line (code · college) beside the heading,
               so the form starts near the top; the toggle opens them in place. Wide screens always
               show them. Folded facts are not rendered, so each fact exists once on the page. -->
          <div class="facts-head">
            <h2 class="facts-title">
              {{ t('academic.subject.facts') }}
            </h2>
            <button
              v-if="foldable"
              class="facts-toggle"
              type="button"
              :aria-expanded="factsOpen"
              :aria-label="t('academic.subject.facts')"
              @click="factsOpen = !factsOpen"
            >
              <span
                v-if="folded"
                class="facts-summary subtle"
              ><span
                v-for="piece in factsSummary"
                :key="piece"
                class="truncate"
              >{{ piece }}</span></span>
              <ChevronDown
                class="facts-chevron"
                aria-hidden="true"
              />
            </button>
          </div>
          <dl
            v-if="!folded"
            id="subject-facts"
            class="facts"
          >
            <div>
              <dt>{{ t(kind === 'course' ? 'academic.directory.college' : 'academic.directory.department') }}</dt>
              <dd>{{ entry.data.value.department?.name || t('common.notProvided') }}</dd>
            </div>
            <template v-if="kind === 'course'">
              <div>
                <dt>{{ t('academic.subject.code') }}</dt>
                <dd class="mono">
                  {{ subject.code || t('common.notProvided') }}
                </dd>
              </div>
              <div>
                <dt>{{ t('academic.subject.creditsLabel') }}</dt>
                <dd>{{ credits === undefined ? t('academic.subject.creditsUnknown') : format.number(credits) }}</dd>
              </div>
              <div>
                <dt>{{ t('academic.directory.category') }}</dt>
                <dd class="row">
                  <RouterLink
                    v-for="category in entry.data.value.categories"
                    :key="category.id"
                    class="tag tag-hue"
                    :style="{ '--hue': hue(category.id) }"
                    :to="withFilters('/courses', { category: category.id })"
                  >
                    {{ category.name }}
                  </RouterLink>
                  <span v-if="!entry.data.value.categories.length">{{ t('common.notProvided') }}</span>
                </dd>
              </div>
              <div>
                <dt>{{ t('academic.directory.nature') }}</dt>
                <dd class="row">
                  <RouterLink
                    v-for="nature in entry.data.value.natures"
                    :key="nature.id"
                    class="tag tag-info"
                    :to="withFilters('/courses', { nature: nature.id })"
                  >
                    {{ nature.name }}
                  </RouterLink>
                  <span v-if="!entry.data.value.natures.length">{{ t('common.notProvided') }}</span>
                </dd>
              </div>
            </template>
            <!-- A course shows its English name, former codes and former names in their own rows;
                 the generic aliases stay for teachers. Each row hides when the value is missing. -->
            <template v-if="kind === 'course'">
              <div v-if="subject.english_name">
                <dt>{{ t('academic.subject.englishName') }}</dt>
                <dd>{{ subject.english_name }}</dd>
              </div>
              <div v-if="subject.former_codes?.length">
                <dt>{{ t('academic.subject.formerCodes') }}</dt>
                <dd class="mono">
                  {{ format.list(subject.former_codes) }}
                </dd>
              </div>
              <div v-if="subject.former_names?.length">
                <dt>{{ t('academic.subject.formerNames') }}</dt>
                <dd>{{ format.list(subject.former_names) }}</dd>
              </div>
              <div v-if="typeof subject.hours === 'number'">
                <dt>{{ t('academic.subject.hours') }}</dt>
                <dd>{{ format.number(subject.hours) }}</dd>
              </div>
            </template>
            <div v-else-if="subject.aliases.length">
              <dt>{{ t('academic.subject.aliases') }}</dt>
              <dd>{{ format.list(subject.aliases) }}</dd>
            </div>
          </dl>
          <div
            v-if="!composing && (kind === 'teacher' || subject.biography)"
            class="stack-sm"
          >
            <h3>{{ t('academic.subject.biography') }}</h3>
            <p class="prewrap small">
              {{ subject.biography || t('common.notProvided') }}
            </p>
          </div>
          <RouterLink
            v-if="kind === 'teacher'"
            class="btn btn-sm find-courses"
            :to="withFilters('/courses', { teacher: subject.id })"
          >
            {{ t('academic.subject.findCourses') }}
          </RouterLink>
        </aside>
      </div>
    </div>
  </AsyncState>
</template>

<style scoped>
/* 手机上发布按钮独占第一行，收藏、对比和课程资料在下一行换行排开，不再横滑藏起末尾的入口。 */
@media (max-width: 760px) {
  .subject-head, .subject-head :deep(.page-header-main) { min-width: 0; max-width: 100%; }
  .subject-head :deep(.page-actions) { flex-wrap: wrap; width: 100%; min-width: 0; gap: .5rem; }
  .subject-head :deep(.page-actions .btn) { flex: 1 1 auto; min-height: 40px; padding-block: .25rem; padding-inline: .875rem; font-size: .875rem; }
  .subject-head :deep(.page-actions .write) { order: -1; flex-basis: 100%; min-height: 44px; font-size: .9375rem; }
}
.related { list-style: none; }
.subject-layout { display: grid; gap: 1rem; }
/* 课程信息放在顶部作为一张紧凑摘要，字段横向排列。每项按内容宽度排开，
   学院名等长值不被等宽列截断换行；放不下时整项换到下一行。 */
.facts-card { order: -1; padding-block: 1rem; }
.facts-card h2 { font-size: .9375rem; color: var(--label-2); }
.facts-card .facts { display: flex; flex-wrap: wrap; gap: .75rem 2.5rem; }
.facts-card .facts > div { flex: 0 1 auto; min-width: 0; }
@media (max-width: 600px) {
  .facts-card { padding-block: .875rem; }
  .facts-card .facts { gap: .5rem 1.5rem; }
}
.find-courses { justify-self: start; }
.facts-head { display: flex; align-items: center; gap: .75rem; min-width: 0; }
.facts-toggle { display: flex; flex: 1; align-items: center; justify-content: flex-end; gap: .5rem; min-width: 0; min-block-size: 44px; padding: 0; border: 0; background: none; color: var(--label); font: inherit; text-align: start; cursor: pointer; }
.facts-summary { display: flex; flex: 1; gap: .375rem; min-width: 0; }
.facts-summary > :not(:last-child)::after { content: " ·"; }
.facts-chevron { flex: none; width: 1.125rem; height: 1.125rem; color: var(--label-3); transition: transform .2s; }
.facts-toggle[aria-expanded="true"] .facts-chevron { transform: rotate(180deg); }
@media (max-width: 760px) {
  .subject-layout { gap: .75rem; }
  .facts-card.folded { padding-block: .25rem; }
}
</style>
