import { computed, onBeforeUnmount, shallowRef, watch, type Ref } from 'vue'
import { useScopedQuery } from '../../shared/composables/async'
import { staleTimes } from '../../shared/query'
import type { AcademicApi } from './api'
import type { ReviewEditorProps } from './reviewDraft'
import { useI18n } from 'vue-i18n'
import { useFormat } from '../../app/i18n'
import { useSession } from '../../shared/session'
import { useVerification } from '../verification/api'

export function useReviewComposer(
  props: ReviewEditorProps, api: AcademicApi, term: Ref<string>, teachers: Ref<string[]>,
  textOnly: Readonly<Ref<boolean>>, locked: Readonly<Ref<boolean>>,
) {
  const { t } = useI18n()
  const withdrawn = props.draft?.withdrawn === true
  const format = useFormat()
  const session = useSession()
  // Whether this author's course reviews will carry a checked enrollment status. Only a course
  // review needs it; a failed read just leaves the explanation out.
  const verification = useVerification()
  const schoolData = useScopedQuery(
    (scope) => [scope.principalId ?? 'anon', scope.schoolId ?? 'global', 'verification', 'school-data-editor', props.kind, textOnly.value],
    (signal) => (props.kind === 'course' && !textOnly.value && session.state.value === 'member' ? verification.schoolData(signal) : Promise.resolve(undefined)),
    { staleTime: staleTimes.detail },
  )
  // Enrollment is checked only for terms up to the authorized term; later terms are labeled unknown.
  const enrollmentNote = computed(() => {
    const value = schoolData.data.value
    if (!value || value.state === 'inactive') return t('academic.editor.enrollmentInactive')
    const term = value.authorized_through ? t('verification.schoolData.term', { year: format.value.number(value.authorized_through.year, { useGrouping: false }), season: t(`verification.schoolData.seasons.${value.authorized_through.season}`) }) : ''
    if (value.state === 'historical') return term ? t('academic.editor.enrollmentHistorical', { term }) : t('academic.editor.enrollmentInactive')
    return term ? t('academic.editor.enrollmentActiveThrough', { term }) : t('academic.editor.enrollmentActive')
  })
  // The composer is checked again whenever the page becomes visible, because the author may
  // have completed a verification elsewhere. Term and parentId are part of the query key so
  // switching terms cancels/isolates superseded responses while keeping offeredTerms visible.
  const context = useScopedQuery(
    (scope) => [
      scope.principalId ?? 'anon',
      scope.schoolId ?? 'global',
      'reviews',
      'composer',
      props.kind,
      props.targetId,
      props.kind === 'course' ? term.value : '',
      props.kind === 'reply' ? (props.parentId ?? '') : '',
    ],
    async (signal) => {
      const loadedTerm = props.kind === 'course' ? term.value : ''
      const composer = await api.composer({ kind: props.kind, target_id: props.targetId, term_id: props.kind === 'course' ? loadedTerm : undefined, parent_id: props.kind === 'reply' ? props.parentId : undefined }, signal)
      const names = await api.lookup([...composer.teachers.map((item) => item.id), ...teachers.value, ...(loadedTerm && !composer.terms.some(item => item.id === loadedTerm) ? [loadedTerm] : [])], signal)
      return { composer, names, term: loadedTerm }
    },
    { keepData: true, enabled: computed(() => !textOnly.value), staleTime: 0, gcTime: 0 },
  )
  const composer = computed(() => context.data.value?.composer)
  // The term list is the same for every term of the course. Keep the last one while the
  // composer reloads for a newly chosen term, so the choices do not blink.
  const offeredTerms = shallowRef<NonNullable<typeof composer.value>['terms']>([])
  watch(composer, (value) => { if (value) offeredTerms.value = value.terms })
  const termChoices = computed(() => {
    const rows = offeredTerms.value.map((item) => ({ value: item.id, label: item.name, marked: item.enrolled }))
    // A withdrawn review keeps its saved term even if it is no longer listed.
    return term.value && !rows.some((row) => row.value === term.value) ? [...rows, { value: term.value, label: context.data.value?.names.get(term.value)?.name ?? t('common.unknown'), marked: false }] : rows
  })
  // While the composer for a newly chosen term loads, the kept answer still lists the
  // teachers of the previous term; those are not offered.
  const teacherChoices = computed(() => {
    const current = context.data.value?.term === (props.kind === 'course' ? term.value : '')
    const rows = (current ? composer.value?.teachers ?? [] : []).map((item) => ({ value: item.id, label: context.data.value?.names.get(item.id)?.name ?? t('common.unknown'), marked: item.enrolled }))
    const missing = withdrawn ? teachers.value.filter((id) => !rows.some((row) => row.value === id)) : []
    return [...rows, ...missing.map((id) => ({ value: id, label: context.data.value?.names.get(id)?.name ?? t('common.unknown'), marked: false }))]
  })
  // The teacher list belongs to the composer answer for the chosen term.
  const teachersReady = computed(() => context.data.value?.term === term.value)
  const teacherPlaceholder = computed(() => {
    if (!term.value) return 'academic.editor.teachersPending'
    if (context.status.value === 'error') return 'academic.editor.teachersUnavailable'
    return teachersReady.value ? 'academic.editor.noTeachers' : 'academic.editor.teachersLoading'
  })
  const marksShown = computed(() => termChoices.value.some((item) => item.marked) || teacherChoices.value.some((item) => item.marked))

  // 条件全部满足时不打扰作者。选择学期属于填写步骤，由下方的学期选项提示。
  const showEligibility = computed(() => {
    if (!composer.value) return context.status.value === 'error'
    return (!composer.value.allowed && composer.value.state !== 'choose_term') || composer.value.requirements.some((item) => item.state !== 'satisfied')
  })
  function recheck() {
    if (textOnly.value || document.visibilityState !== 'visible') return
    if (context.status.value !== 'loading' && !locked.value) void context.reload()
    if (schoolData.status.value !== 'loading') void schoolData.reload()
  }
  document.addEventListener('visibilitychange', recheck)
  onBeforeUnmount(() => document.removeEventListener('visibilitychange', recheck))

  watch(textOnly, only => {
    if (only) context.clear()
  })

  return {
    schoolData, enrollmentNote, context, composer, showEligibility, termChoices,
    teacherChoices, teachersReady, teacherPlaceholder, marksShown,
  }
}
