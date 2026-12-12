<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink } from 'vue-router'
import { useScopedQuery } from '../../shared/composables/async'
import { queryKeys, staleTimes } from '../../shared/query'
import type { Metadata } from './api'
import TeacherChoices from './TeacherChoices.vue'
import CatalogPicker from './CatalogPicker.vue'
import DirectoryPicker from './DirectoryPicker.vue'
import { BookOpen } from 'lucide-vue-next'
import { useAcademic } from '../academic/api'
import { latestEnrollment, loadOwnCourses, type OwnCourse } from '../academic/ownCourses'
import { useVerification } from '../verification/api'

const props = defineProps<{ creating: boolean; disabled: boolean }>()
const metadata = defineModel<Metadata>({ required: true })
const { t } = useI18n()
// A new resource opened from a course page arrives bound to that course: the course part
// shows as a summary until the person chooses to change it.
const bound = ref(props.creating && !!metadata.value.associations.course_id)
const academic = useAcademic()
const verification = useVerification()
// Own courses fill in term and teacher. They need school data authorization; when they
// cannot be read the form works as before, with the person choosing by hand.
const own = useScopedQuery(
  (scope) => [...queryKeys.scopePrefix(scope), 'academic', 'own-courses'],
  async (signal) => (await loadOwnCourses(academic, verification, t('academic.launcher.missingCourse'), signal)).groups,
  { staleTime: staleTimes.feed },
)
const ownGroups = computed(() => own.data.value ?? [])
const enrollment = computed(() => latestEnrollment(ownGroups.value, metadata.value.associations.course_id ?? ''))
// A course taught by several teachers in that term offers them as quick choices, since a
// resource names one teacher at most.
const teacherChoices = computed(() => {
  const { course_id, term_id } = metadata.value.associations
  const row = ownGroups.value.find(group => group.termId === term_id)?.rows.find(course => course.courseId === course_id)
  if (!row || row.teacherIds.length < 2) return []
  return row.teacherIds.map((id, index) => ({ id, name: row.teacherNames[index] || t('common.unknown') }))
})
const ownExpanded = ref(false)
const ownShown = computed(() => (ownExpanded.value ? ownGroups.value : ownGroups.value.slice(0, 1)))

// Fill term and teacher from the person's own enrollment of the chosen course. Values
// the person already chose are kept, and a teacher of another course is cleared.
function fillFromEnrollment(row: OwnCourse | undefined, replace: boolean) {
  const associations = metadata.value.associations
  if (!row) {
    if (replace) associations.teacher_id = ''
    return
  }
  if (replace || !associations.term_id) associations.term_id = row.termId
  if (associations.term_id === row.termId && (replace || !associations.teacher_id)) associations.teacher_id = row.teacherIds.length === 1 ? row.teacherIds[0] : ''
}
function chooseOwn(row: OwnCourse) {
  metadata.value.associations.course_id = row.courseId
  fillFromEnrollment(row, true)
}
function changeCourse(id: string | undefined) {
  metadata.value.associations.course_id = id
  fillFromEnrollment(id ? latestEnrollment(ownGroups.value, id) : undefined, true)
}
// The bound course of a new resource is filled once its own enrollment is known.
watch(ownGroups, () => {
  if (props.creating) fillFromEnrollment(enrollment.value, false)
}, { immediate: true })

// Names for the bound summary.
const boundNames = useScopedQuery(
  (scope) => [...queryKeys.scopePrefix(scope), 'resources', 'bound-names', metadata.value.associations.course_id ?? '', metadata.value.associations.term_id ?? '', metadata.value.associations.teacher_id ?? ''],
  async (signal) => {
    const { course_id, term_id, teacher_id } = metadata.value.associations
    const names = await academic.lookup([course_id, term_id, teacher_id], signal)
    const course = names.get(course_id ?? '')
    return {
      course: course?.name ?? t('common.unknown'),
      code: typeof course?.code === 'string' ? course.code : '',
      detail: [term_id && names.get(term_id)?.name, teacher_id && names.get(teacher_id)?.name].filter(Boolean).join(' · '),
    }
  },
  { immediate: false, staleTime: staleTimes.dictionaries },
)
watch(() => [bound.value, metadata.value.associations.course_id, metadata.value.associations.term_id, metadata.value.associations.teacher_id], () => {
  if (bound.value) void boundNames.reload()
}, { immediate: true })
</script>

<template>
  <fieldset
    class="stack-sm"
  >
    <legend>{{ t('resources.editor.associations') }}</legend>
    <div
      v-if="bound && metadata.associations.course_id"
      class="bound-course"
    >
      <BookOpen
        class="bound-icon"
        aria-hidden="true"
      />
      <div class="bound-main">
        <strong>{{ boundNames.data.value?.course ?? '…' }}<span
          v-if="boundNames.data.value?.code"
          class="subtle bound-code"
        >{{ boundNames.data.value.code }}</span></strong>
        <span class="subtle small">{{ boundNames.data.value?.detail || t('resources.editor.boundNoTerm') }}</span>
        <TeacherChoices
          v-if="teacherChoices.length"
          v-model="metadata.associations.teacher_id"
          :choices="teacherChoices"
        />
      </div>
      <button
        class="btn btn-sm btn-ghost"
        type="button"
        @click="bound = false"
      >
        {{ t('resources.editor.changeCourse') }}
      </button>
    </div>
    <template v-else>
      <p class="field-hint">
        {{ t('resources.editor.associationsHint') }}
      </p>
      <div
        v-if="!metadata.associations.course_id && ownGroups.length"
        class="own-courses stack-sm"
      >
        <div
          v-for="group in ownShown"
          :key="group.termId"
          class="stack-sm"
        >
          <span class="field-label">{{ t('resources.editor.ownCourses', { term: group.name }) }}</span>
          <div class="own-list">
            <button
              v-for="row in group.rows"
              :key="`${row.courseId}:${row.termId}`"
              class="own-course"
              type="button"
              @click="chooseOwn(row)"
            >
              <strong class="truncate">{{ row.name }}</strong>
              <span class="subtle small truncate">{{ row.teacherNames.filter(Boolean).join('、') || row.code }}</span>
            </button>
          </div>
        </div>
        <button
          v-if="ownGroups.length > 1"
          class="btn btn-sm btn-ghost own-more"
          type="button"
          :aria-expanded="ownExpanded"
          @click="ownExpanded = !ownExpanded"
        >
          {{ ownExpanded ? t('resources.editor.ownFewer') : t('resources.editor.ownMore', { count: ownGroups.length - 1 }) }}
        </button>
      </div>
      <p
        v-else-if="!metadata.associations.course_id && own.data.value !== undefined && !ownGroups.length"
        class="field-hint"
      >
        {{ t('resources.editor.ownHint') }}
        <RouterLink to="/me/verification/school-data">
          {{ t('resources.editor.ownEnable') }}
        </RouterLink>
      </p>
      <div class="form-grid">
        <CatalogPicker
          :model-value="metadata.associations.course_id"
          class="picker-wide"
          kind="course"
          :label="t('academic.course')"
          :empty-label="t('resources.editor.chooseCourse')"
          :school="metadata.associations.school_id || undefined"
          @update:model-value="changeCourse"
        />
        <CatalogPicker
          v-model="metadata.associations.term_id"
          kind="term"
          :label="t('resources.editor.term')"
          :school="metadata.associations.school_id || undefined"
        />
        <div class="stack-sm">
          <CatalogPicker
            v-model="metadata.associations.teacher_id"
            kind="teacher"
            :label="t('academic.teacher')"
            :school="metadata.associations.school_id || undefined"
            :course="metadata.associations.course_id || undefined"
          />
          <TeacherChoices
            v-if="teacherChoices.length"
            v-model="metadata.associations.teacher_id"
            :choices="teacherChoices"
          />
        </div>
      </div>
    </template>
    <DirectoryPicker
      v-model="metadata.directory_id"
      :school="metadata.associations.school_id || undefined"
      :course="metadata.associations.course_id || undefined"
      :disabled="disabled"
    />
  </fieldset>
</template>

<style scoped>
.bound-course { display: flex; align-items: center; gap: .75rem; padding: .75rem 1rem; border-radius: var(--radius-lg); background: var(--fill); }
.bound-icon { flex: none; width: 1.25rem; height: 1.25rem; color: var(--accent); }
.bound-main { display: grid; flex: 1; min-width: 0; gap: .125rem; }
.bound-code { margin-inline-start: .5rem; font-weight: 400; }
.bound-main .teacher-choices { margin-top: .375rem; }
.own-list { display: grid; grid-template-columns: repeat(auto-fill, minmax(12rem, 1fr)); gap: .5rem; }
.own-course { display: grid; gap: .125rem; min-width: 0; min-height: 44px; padding: .5rem .75rem; border: 1px solid var(--separator); border-radius: var(--radius-lg); background: var(--surface); color: var(--label); font: inherit; text-align: start; cursor: pointer; }
.own-course:hover, .own-course:focus-visible { border-color: var(--accent); }
.own-more { justify-self: start; }
/* The course field takes the whole row: course names are long and the choices show their facts. */
.picker-wide { grid-column: 1 / -1; }
</style>
