<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, useId, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useFormat } from '../../app/i18n'
import { useNow } from '../../shared/composables/clock'
import { useScopedMutation, useScopedQuery } from '../../shared/composables/async'
import { queryKeys, staleTimes } from '../../shared/query'
import { useLeaveGuard } from '../../shared/composables/leave'
import { useSession } from '../../shared/session'
import AsyncState from '../../shared/ui/AsyncState.vue'
import MutationNotice from '../../shared/ui/MutationNotice.vue'
import AppSelect from '../../shared/ui/AppSelect.vue'
import StatusTag from '../../shared/ui/StatusTag.vue'
import { useAcademic, type AssessmentMethod, type DisclosureKey, type Draft, type Grade, type Result, type ReviewInput, type ReviewKind } from './api'
import { askConfirm } from '../../shared/ui/confirm'
import { CircleHelp, ShieldCheck } from 'lucide-vue-next'
import FaqReadingDialog from './FaqReadingDialog.vue'
import { reviewFaqSlug, useLegalApi } from '../legal/api'
import { useVerification } from '../verification/api'
import ChoiceGroup from './ChoiceGroup.vue'
import EnrollmentBadge from './EnrollmentBadge.vue'
import GradeInput from './GradeInput.vue'
import RatingInput from './RatingInput.vue'
import { useWritingPresence } from './writing'
import { assessmentMethods } from './assessment'

/**
 * Write a course review, a mentor review or a reply. The server's composer
 * reports the current eligibility, the terms in which the course ran, the public
 * teachers of the chosen term and the discussion identity; the page only presents them.
 * Under an active school data authorization the composer marks the terms and teachers
 * from the author's own enrollment, which the page highlights. Several teachers may be
 * chosen, or none.
 */
const props = withDefaults(defineProps<{ kind: ReviewKind; targetId: string; schoolId: string; parentId?: string; draft?: Draft; initialTermId?: string; initialTeacherIds?: readonly string[]; leaveQuery?: readonly string[]; inline?: boolean; placeholder?: string }>(), { parentId: undefined, draft: undefined, initialTermId: undefined, initialTeacherIds: undefined, leaveQuery: undefined, inline: false, placeholder: undefined })
const emit = defineEmits<{ submitted: [result: Result]; cancel: [] }>()
// A full review form hides the shell's global write entries; an inline reply editor does not.
if (!props.inline && !props.parentId) useWritingPresence()
const { t, locale } = useI18n()
const format = useFormat()
const api = useAcademic()
const session = useSession()
const write = useScopedMutation({
  invalidateKeys: (scope) => [
    queryKeys.reviews.mine(scope),
    [scope.principalId ?? 'anon', scope.schoolId ?? 'global', 'reviews', 'own-overview'],
  ],
})
const now = useNow()

const textOnly = computed(() => !!props.draft && !props.schoolId)
const original = props.draft?.input
const withdrawn = props.draft?.withdrawn === true
const title = ref(original?.title ?? '')
// New course and mentor reviews start from an editable template. Text that is only
// the untouched template does not count as written content.
const template = props.kind === 'mentor' ? t('academic.editor.mentorTemplate') : props.kind === 'course' ? t('academic.editor.courseTemplate') : ''
const body = ref(original?.body ?? template)
const bodyWritten = computed(() => !!body.value.trim() && body.value.trim() !== template.trim())
const term = ref(original?.term_id ?? props.initialTermId ?? '')
// An own enrollment opened from the review launcher brings its term and all of its teachers.
const teachers = ref<string[]>(original?.teacher_ids?.slice() ?? props.initialTeacherIds?.slice() ?? [])
const grade = ref<Grade | undefined>(original?.grade)
const assessmentMethod = ref<AssessmentMethod | ''>(original?.assessment_method ?? '')
const gradeIncomplete = ref(false)
const signed = ref(original?.signed ?? false)
const ratings = ref<number[]>(original?.ratings.slice() ?? [0, 0, 0, 0, 0])
const disclosures = ref<DisclosureKey[]>(original?.disclosures?.slice() ?? [])
const draftId = ref(props.draft?.id ?? '')
const revision = ref(props.draft?.revision ?? 0)
const expires = ref(props.draft?.expires_at)
const success = ref('')
const latest = shallowRef<Draft>()
const latestError = ref('')
let restoring = false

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
const identity = computed(() => (withdrawn ? (signed.value ? 'signed' : 'anonymous') : (composer.value?.identity ?? 'choice')))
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

function input(): ReviewInput {
  return {
    kind: props.kind,
    target_id: props.targetId,
    title: props.kind === 'reply' ? '' : title.value,
    body: body.value,
    ratings: props.kind === 'course' ? ratings.value.slice() : [0, 0, 0, 0, 0],
    signed: signed.value,
    ...(disclosures.value.length ? { disclosures: disclosures.value.slice() } : {}),
    ...(props.kind === 'course' ? {
      term_id: term.value,
      teacher_ids: teachers.value.slice(),
      ...(grade.value ? { grade: grade.value } : {}),
      ...(assessmentMethod.value ? { assessment_method: assessmentMethod.value } : {}),
    } : {}),
  }
}
const baseline = ref(JSON.stringify(input()))
const dirty = computed(() => JSON.stringify(input()) !== baseline.value)
const expired = computed(() => withdrawn && !!expires.value && Date.parse(expires.value) <= now.value)
const locked = computed(() => write.busy.value || write.uncertain.value || expired.value)
// 条件全部满足时不打扰作者。选择学期属于填写步骤，由下方的学期选项提示。
const showEligibility = computed(() => {
  if (!composer.value) return context.status.value === 'error'
  return (!composer.value.allowed && composer.value.state !== 'choose_term') || composer.value.requirements.some((item) => item.state !== 'satisfied')
})
// 课程评价发布时五个维度都要评分。草稿可以只填一部分。
const ratingsMissing = computed(() => props.kind === 'course' && ratings.value.some((level) => !level))
// Enrollment is no longer a disclosure: every course review carries its status automatically.
const disclosureOptions = computed(() => composer.value?.disclosures ?? [])
const missingConsent = computed(() => disclosureOptions.value.some(option => option.required && !disclosures.value.includes(option.key)))
const canPublish = computed(() => (context.status.value === 'ready' || (context.status.value === 'loading' && composer.value?.allowed === true)) && (props.kind !== 'course' || teachersReady.value) && !missingConsent.value && !locked.value && composer.value?.allowed === true && !ratingsMissing.value && !gradeIncomplete.value && (props.kind !== 'course' || !!term.value) && bodyWritten.value && (props.kind === 'reply' || !!title.value.trim()))
// What the author still has to fill in before publishing, named next to the disabled button.
// Eligibility is decided by the server and explained in its own section above.
const missing = computed(() => {
  const items: string[] = []
  if (props.kind === 'course' && !term.value) items.push(t('academic.editor.term'))
  if (ratingsMissing.value) items.push(t('academic.editor.ratingsDone', { done: format.value.number(ratings.value.filter((level) => level > 0).length), total: format.value.number(ratings.value.length) }))
  if (gradeIncomplete.value) items.push(t('academic.grade.label'))
  if (props.kind !== 'reply' && !title.value.trim()) items.push(t('academic.editor.title'))
  if (!bodyWritten.value) items.push(t('academic.editor.body'))
  return items
})
const titleLimit = 200
const bodyLimit = 16000
// The counters sit under the fields and are not part of their labels, so each field keeps its plain name.
const bodyField = ref<HTMLTextAreaElement>()
// An inline reply opens where the reader clicked, ready to type.
onMounted(() => { if (props.inline) bodyField.value?.focus({ preventScroll: true }) })
const titleId = useId()
const bodyId = useId()
const counter = (value: string, limit: number) => `${format.value.number([...value].length)} / ${format.value.number(limit)}`
const remaining = computed(() => {
  if (!expires.value) return ''
  const minutes = Math.max(0, Math.ceil((Date.parse(expires.value) - now.value) / 60_000))
  return t('academic.editor.remaining', { hours: format.value.number(Math.floor(minutes / 60)), minutes: format.value.number(minutes % 60) })
})

// Server defaults are part of the initial form until the author changes it.
function applyDefaults(update: () => void) {
  const pristine = !dirty.value
  update()
  if (pristine) baseline.value = JSON.stringify(input())
}

watch(term, () => {
  if (!withdrawn && !restoring) teachers.value = []
})
// Without a chosen term, start from the latest term of the author's own enrollment. The
// teachers of that term then follow from the watcher below.
watch(composer, (value) => {
  if (withdrawn || restoring || props.kind !== 'course' || !value || term.value) return
  const own = value.terms.filter((item) => item.enrolled).sort((a, b) => b.term_order_key - a.term_order_key)[0]
  if (own) applyDefaults(() => { term.value = own.id })
})
// When the composer for the chosen term arrives with no teacher selected, select the
// teachers from the author's own enrollment. The author can still change the choice.
watch(composer, (value) => {
  if (withdrawn || restoring || props.kind !== 'course' || !value || !term.value || teachers.value.length || context.data.value?.term !== term.value) return
  const own = value.teachers.filter((item) => item.enrolled).map((item) => item.id)
  if (own.length) applyDefaults(() => { teachers.value = own })
})
watch(() => props.parentId, () => {
  // Switching the reply target in a card keeps the text and returns to the field.
  if (props.inline) bodyField.value?.focus({ preventScroll: true })
})
watch(() => composer.value?.identity, (mode) => {
  if (!withdrawn && mode && mode !== 'choice') applyDefaults(() => { signed.value = mode === 'signed' })
})
// Required disclosures (for example a teacher replying on an own course) are always selected.
watch(disclosureOptions, (options) => {
  if (!composer.value) return
  const offered = new Set(options.map((option) => option.key))
  applyDefaults(() => {
    const defaults = composer.value?.teacher_reply ? [] : options.filter(option => option.required).map(option => option.key)
    disclosures.value = [...new Set([...disclosures.value.filter(key => offered.has(key)), ...defaults])]
  })
})

// Steps open in a new tab so the text being written stays here; returning rechecks.
const steps: Record<string, string> = {
  campus_eligibility: '/me/verification',
  identity_verified: '/me/account/identity',
  phone_bound: '/me/account',
  content_access: '/me/verification',
}
const stepLabels: Record<string, string> = {
  campus_eligibility: 'academic.requirementStep.campus_eligibility',
  identity_verified: 'academic.requirementStep.identity_verified',
  phone_bound: 'phone.bind',
  content_access: 'academic.requirementStep.campus_eligibility',
}
const missingCondition: Record<string, string> = {
  phone_binding_required: 'phone_bound',
  campus_verification_required: 'campus_eligibility',
  identity_verification_required: 'identity_verified',
  content_admission_required: 'content_access',
}
const writeStep = computed(() => missingCondition[write.error.value])
function recheck() {
  if (textOnly.value || document.visibilityState !== 'visible') return
  if (context.status.value !== 'loading' && !locked.value) void context.reload()
  if (schoolData.status.value !== 'loading') void schoolData.reload()
}
document.addEventListener('visibilitychange', recheck)
onBeforeUnmount(() => document.removeEventListener('visibilitychange', recheck))

useLeaveGuard(() => (write.uncertain.value ? t('common.leaveUncertain') : dirty.value || write.busy.value ? t('common.leaveUnsaved') : ''), { query: props.leaveQuery })
watch(textOnly, only => {
  if (only) context.clear()
})

async function submit(saveDraft: boolean) {
  if (locked.value || (!saveDraft && missingConsent.value)) return
  success.value = ''
  latest.value = undefined
  const payload = input()
  let result: Result | undefined
  if (withdrawn) {
    const action = { action: saveDraft ? 'save_withdrawn' : 'republish', revision: revision.value, input: payload } as const
    result = await write.run(`withdrawn:${draftId.value}:${action.action}`, action, (body, key) => api.act(draftId.value, body, key))
  } else if (saveDraft) {
    result = await write.run('draft:save', { ...(draftId.value ? { id: draftId.value } : {}), revision: revision.value, input: payload }, (body, key) => api.saveDraft(body, key))
  } else if (draftId.value) {
    result = await write.run(`draft:${draftId.value}:publish`, { revision: revision.value, input: payload }, (body, key) => api.publishDraft(draftId.value, body, key))
  } else if (props.kind === 'reply' && props.parentId) {
    const parent = props.parentId
    result = await write.run(`reply:${parent}`, payload, (body, key) => api.reply(parent, body, key))
  } else {
    result = await write.run('publish', payload, (body, key) => api.publish(body, key))
  }
  if (result) settled(result)
}

// A course review author reads the review FAQ before writing: opening the editor checks
// whether this account still has to, and shows the FAQ at once. Closing it unread keeps the
// editor usable; publishing is then refused by the server and the FAQ opens again, and once
// confirmed there the same text is sent as a new request (the refused one had no effect).
const legal = useLegalApi()
const faqOpen = ref(false)
const faqForPublish = ref(false)
const faqCheck = new AbortController()
watch(() => write.error.value, (code) => {
  if (code !== 'review_faq_confirmation_required') return
  faqCheck.abort()
  faqForPublish.value = true
  faqOpen.value = true
})
async function checkFaqOnOpen() {
  if (props.kind !== 'course' || props.inline || textOnly.value || session.state.value !== 'member') return
  try {
    const status = await legal.readingStatus(reviewFaqSlug, locale.value, faqCheck.signal)
    if (status.required && !faqCheck.signal.aborted) {
      faqForPublish.value = false
      faqOpen.value = true
    }
  } catch {
    // The check is a courtesy before writing; the server still checks on publish.
  }
}
onMounted(() => void checkFaqOnOpen())
onBeforeUnmount(() => faqCheck.abort())
// Where focus goes when the FAQ closes. The FAQ that opens with the editor was not opened from
// anything in the form: its opener is the "write" button the editor replaced, or the page's main
// region that took focus after a route change (?write=1). Focus goes straight to the first field
// of the form, so the next Tab continues in the editor. The FAQ that a refused publication
// opened returns focus to the publish button itself; only when that has left the page does
// focus go to the first field. The dialog restores focus in a timeout after it leaves the page,
// so this runs after that one.
const form = ref<HTMLFormElement>()
function focusFormAfterFaq(forPublish: boolean) {
  void nextTick(() => setTimeout(() => {
    const active = document.activeElement
    if (forPublish && active instanceof HTMLElement && active !== document.body && active.isConnected) return
    form.value?.querySelector<HTMLElement>('input:not([disabled]), select:not([disabled]), textarea:not([disabled]), button:not([disabled])')?.focus()
  }))
}

async function faqConfirmed() {
  faqOpen.value = false
  focusFormAfterFaq(faqForPublish.value)
  if (!faqForPublish.value) return
  faqForPublish.value = false
  write.dismiss()
  await submit(false)
}

function closeFaq() {
  faqOpen.value = false
  focusFormAfterFaq(faqForPublish.value)
  faqForPublish.value = false
  write.dismiss()
}

async function retry() {
  const result = await write.retry()
  // The retried request returns the same contract Result as the original.
  if (result) settled(result as Result)
}

function settled(result: Result) {
  baseline.value = JSON.stringify(input())
  if (result.state === 'draft' || result.state === 'withdrawn') {
    draftId.value = result.id
    revision.value = result.revision
    expires.value = result.expires_at ?? expires.value
    success.value = t('academic.editor.draftSaved')
    return
  }
  emit('submitted', result)
}

async function loadLatest() {
  latestError.value = ''
  try {
    latest.value = await api.draft(draftId.value)
  } catch {
    latestError.value = 'unavailable'
  }
}

async function useLatest() {
  const data = latest.value
  if (!data) return
  restoring = true
  title.value = data.input.title
  body.value = data.input.body
  term.value = data.input.term_id ?? ''
  teachers.value = data.input.teacher_ids?.slice() ?? []
  grade.value = data.input.grade
  assessmentMethod.value = data.input.assessment_method ?? ''
  signed.value = data.input.signed
  ratings.value = data.input.ratings.slice()
  disclosures.value = data.input.disclosures?.slice() ?? []
  revision.value = data.revision
  expires.value = data.expires_at
  baseline.value = JSON.stringify(input())
  latest.value = undefined
  write.dismiss()
  await nextTick()
  restoring = false
}

/** Keep the text on screen and overwrite the saved copy on the next save. */
function keepMine() {
  if (!latest.value) return
  revision.value = latest.value.revision
  expires.value = latest.value.expires_at
  latest.value = undefined
  write.dismiss()
}

async function cancel() {
  if (dirty.value && !(await askConfirm(t('common.leaveUnsaved')))) return
  emit('cancel')
}
</script>

<template>
  <!-- An inline editor sits inside a review card (a reply under it): no card of its own,
       no heading, the text field first and the actions on one line. -->
  <form
    ref="form"
    class="editor stack"
    :class="inline ? 'inline' : 'card'"
    novalidate
    @submit.prevent="submit(false)"
  >
    <header
      v-if="!inline"
      class="editor-head"
    >
      <h2>{{ t(`academic.editor.heading.${kind}`) }}</h2>
      <a
        v-if="kind === 'course'"
        class="faq-link"
        href="/legal/review-faq"
        target="_blank"
        rel="noopener"
      ><CircleHelp aria-hidden="true" />{{ t('academic.faq.link') }}</a>
    </header>

    <section
      v-if="showEligibility"
      class="eligibility"
      :aria-label="t('academic.editor.eligibility')"
    >
      <AsyncState
        :status="composer ? 'ready' : context.status.value"
        :error="context.error.value"
        @retry="context.reload"
      >
        <template v-if="composer">
          <ul class="row eligibility-list">
            <li
              v-for="requirement in composer.requirements"
              :key="requirement.key"
            >
              <StatusTag :tone="requirement.state === 'satisfied' ? 'success' : requirement.state === 'missing' ? 'warning' : 'neutral'">
                {{ t(`academic.requirement.${requirement.key}`) }} · {{ t(`academic.requirementState.${requirement.state}`) }}
              </StatusTag>
              <a
                v-if="requirement.state === 'missing' && steps[requirement.key]"
                class="eligibility-step"
                :href="steps[requirement.key]"
                target="_blank"
              >{{ t(stepLabels[requirement.key]!) }}</a>
            </li>
          </ul>
          <p
            class="small"
            :class="composer.allowed ? 'muted' : ''"
          >
            {{ t(`academic.composer.${composer.state}`) }}
          </p>
          <div class="row">
            <button
              v-if="session.state.value !== 'member'"
              class="btn btn-sm btn-primary"
              type="button"
              @click="session.signIn"
            >
              {{ t('account.signIn') }}
            </button>
            <button
              class="btn btn-sm btn-ghost"
              type="button"
              :disabled="context.status.value === 'loading'"
              @click="context.reload"
            >
              {{ t('academic.editor.refreshEligibility') }}
            </button>
          </div>
        </template>
      </AsyncState>
    </section>

    <p
      v-if="expires && withdrawn"
      class="notice notice-warning small"
    >
      {{ remaining }}
    </p>

    <p
      v-if="kind === 'course' && !textOnly && schoolData.data.value"
      class="enrollment-note"
      :class="schoolData.data.value.state === 'inactive' ? 'is-inactive' : 'is-active'"
    >
      <EnrollmentBadge
        v-if="schoolData.data.value.state === 'inactive'"
        status="unknown"
      />
      <ShieldCheck
        v-else
        class="enrollment-icon"
        aria-hidden="true"
      />
      <span>{{ enrollmentNote }}</span>
      <a
        v-if="schoolData.data.value.state !== 'active'"
        href="/me/verification/school-data"
        target="_blank"
      >{{ t(schoolData.data.value.state === 'historical' ? 'academic.editor.enrollmentReopen' : 'academic.editor.enrollmentSetup') }}</a>
    </p>

    <!-- One row per field: the name in a fixed column on the start side and the control
         beside it, in a fixed order. Rows keep their place while data loads, so nothing jumps.
         Narrow forms stack the name above the control. -->
    <fieldset
      class="editor-body"
      :disabled="locked"
    >
      <template v-if="kind === 'course' && !textOnly">
        <div class="form-row">
          <span
            class="row-label"
            aria-hidden="true"
          >{{ t('academic.editor.term') }}</span>
          <div class="row-control">
            <ChoiceGroup
              v-if="termChoices.length"
              v-model="term"
              hide-legend
              :label="t('academic.editor.term')"
              :options="termChoices"
              :disabled="withdrawn"
              :limit="6"
              :more-label="t('academic.editor.moreTerms')"
              :mark-label="t('academic.editor.enrolledMark')"
            />
            <p
              v-else
              class="choice-placeholder"
              aria-live="polite"
            >
              <span class="visually-hidden">{{ t('academic.editor.term') }}</span>
              {{ t(context.status.value === 'ready' ? 'academic.editor.noTerms' : context.status.value === 'error' ? 'academic.editor.termsUnavailable' : 'academic.editor.termsLoading') }}
            </p>
          </div>
        </div>

        <div class="form-row">
          <span
            class="row-label"
            aria-hidden="true"
          >{{ t('academic.editor.teacher') }}</span>
          <div class="row-control">
            <ChoiceGroup
              v-if="term && teachersReady && teacherChoices.length"
              v-model="teachers"
              multiple
              hide-legend
              :label="t('academic.editor.teacher')"
              :options="teacherChoices"
              :disabled="withdrawn"
              :limit="12"
              :more-label="t('academic.editor.moreTeachers')"
              :mark-label="t('academic.editor.enrolledMark')"
            />
            <p
              v-else
              class="choice-placeholder"
              aria-live="polite"
            >
              <span class="visually-hidden">{{ t('academic.editor.teacher') }}</span>
              {{ t(teacherPlaceholder) }}
            </p>
            <p class="field-hint">
              {{ t('academic.editor.teacherHint') }}<template v-if="marksShown">
                {{ t('academic.editor.enrolledLegend') }}
              </template>
            </p>
          </div>
        </div>

        <div class="form-row">
          <span
            class="row-label"
            aria-hidden="true"
          >{{ t('academic.editor.sections.ratings') }}</span>
          <div class="row-control">
            <RatingInput
              v-model="ratings"
              :school-id="schoolId"
              :disabled="locked"
            />
          </div>
        </div>
      </template>

      <div
        v-if="kind !== 'reply'"
        class="form-row"
      >
        <label
          class="row-label"
          :for="titleId"
        >{{ t('academic.editor.title') }}</label>
        <div class="row-control">
          <input
            :id="titleId"
            v-model="title"
            class="input"
            :maxlength="titleLimit"
            :placeholder="kind === 'course' ? t('academic.editor.titlePlaceholder') : undefined"
            required
          >
          <span
            class="counter"
            aria-hidden="true"
          >{{ counter(title, titleLimit) }}</span>
        </div>
      </div>

      <div class="form-row">
        <label
          class="row-label"
          :for="bodyId"
        >{{ t('academic.editor.body') }}</label>
        <div class="row-control">
          <textarea
            :id="bodyId"
            ref="bodyField"
            v-model="body"
            class="textarea"
            :placeholder="placeholder"
            :rows="kind === 'reply' ? (inline ? 3 : 4) : 10"
            :maxlength="bodyLimit"
            required
          />
          <div class="field-foot">
            <p
              v-if="kind === 'mentor'"
              class="field-hint"
            >
              {{ t('academic.editor.templateHint') }}
            </p>
            <p
              v-else-if="kind === 'course'"
              class="field-hint"
            >
              {{ t('academic.editor.courseTemplateHint') }} {{ t('academic.editor.courseWritingTip') }}
            </p>
            <span
              class="counter"
              aria-hidden="true"
            >{{ counter(body, bodyLimit) }}</span>
          </div>
        </div>
      </div>

      <div
        v-if="kind === 'course' && !textOnly"
        class="form-row"
      >
        <span
          class="row-label"
          aria-hidden="true"
        >{{ t('academic.grade.label') }}</span>
        <div class="row-control">
          <GradeInput
            v-model="grade"
            v-model:incomplete="gradeIncomplete"
            hide-label
            :disabled="locked"
          />
        </div>
      </div>

      <label
        v-if="kind === 'course' && !textOnly"
        class="form-row"
      >
        <span class="row-label">{{ t('academic.assessment.title') }}</span>
        <AppSelect
          :model-value="assessmentMethod"
          :disabled="locked"
          :aria-label="t('academic.assessment.title')"
          @update:model-value="assessmentMethod = assessmentMethods.find((method) => method === $event) ?? ''"
        >
          <option value="">
            {{ t('common.notSpecified') }}
          </option>
          <option
            v-for="method in assessmentMethods"
            :key="method"
            :value="method"
          >
            {{ t(`academic.assessment.methods.${method}`) }}
          </option>
        </AppSelect>
      </label>

      <!-- Inline, the signed switch moves to the action line; this row stays only for
           disclosures a reply must choose. -->
      <div
        v-if="!inline || disclosureOptions.length"
        class="form-row"
      >
        <span
          class="row-label"
          aria-hidden="true"
        >{{ t('academic.editor.sections.identity') }}</span>
        <div class="row-control">
          <label
            v-if="identity === 'choice' && !inline"
            class="check switch"
          >
            <input
              v-model="signed"
              type="checkbox"
            >
            <span>{{ t('academic.editor.signed') }}</span>
          </label>
          <p
            v-if="identity === 'choice' && !inline"
            class="field-hint"
          >
            {{ t('academic.editor.signedHint') }}
          </p>
          <p
            v-else-if="identity !== 'choice'"
            class="small muted identity-fixed"
          >
            {{ t(identity === 'signed' ? 'academic.editor.identitySigned' : 'academic.editor.identityAnonymous') }}
          </p>

          <fieldset
            v-if="disclosureOptions.length"
            class="stack-sm"
          >
            <legend class="field-label">
              {{ t('academic.disclosure.title') }}
            </legend>
            <p class="field-hint">
              {{ t(composer?.teacher_reply ? 'academic.disclosure.teacherRequired' : 'academic.disclosure.hint') }}
            </p>
            <label
              v-for="option in disclosureOptions"
              :key="option.key"
              class="check"
            >
              <input
                v-model="disclosures"
                type="checkbox"
                :value="option.key"
                :disabled="option.required && !composer?.teacher_reply"
              >
              <span>{{ t(`academic.disclosure.labels.${option.key}`) }}<template v-if="option.key !== 'teacher'"> · {{ option.value }}</template></span>
            </label>
          </fieldset>
        </div>
      </div>
    </fieldset>

    <!-- The first-review FAQ requirement is explained by its own dialog, so the form does not
         repeat it as a red error; every other failure still shows here. -->
    <MutationNotice
      :busy="write.busy.value"
      :error="write.error.value === 'review_faq_confirmation_required' ? '' : write.error.value"
      :uncertain="write.uncertain.value"
      :success="success"
      @retry="retry"
    />

    <a
      v-if="writeStep"
      :href="steps[writeStep]"
      target="_blank"
    >{{ t(stepLabels[writeStep]!) }}</a>

    <section
      v-if="write.error.value === 'conflict' && draftId"
      class="notice notice-warning stack"
    >
      <p>{{ t('academic.editor.conflict') }}</p>
      <div class="row">
        <button
          class="btn btn-sm"
          type="button"
          @click="loadLatest"
        >
          {{ t('academic.editor.loadLatest') }}
        </button>
      </div>
      <p
        v-if="latestError"
        role="alert"
      >
        {{ t('academic.editor.latestUnavailable') }}
      </p>
      <div
        v-if="latest"
        class="stack-sm"
      >
        <h3>{{ latest.input.title || t('academic.editor.untitled') }}</h3>
        <p class="prewrap small">
          {{ latest.input.body }}
        </p>
        <div class="row">
          <button
            class="btn btn-sm"
            type="button"
            @click="useLatest"
          >
            {{ t('academic.editor.useLatest') }}
          </button>
          <button
            class="btn btn-sm"
            type="button"
            @click="keepMine"
          >
            {{ t('academic.editor.keepMine') }}
          </button>
        </div>
      </div>
    </section>

    <p
      v-if="missing.length && !locked"
      class="field-hint missing"
      aria-live="polite"
    >
      {{ t('academic.editor.missing', { items: format.list(missing) }) }}
    </p>
    <div class="form-actions">
      <label
        v-if="inline && identity === 'choice'"
        class="check switch inline-identity"
        :title="t('academic.editor.signedHint')"
      >
        <input
          v-model="signed"
          type="checkbox"
        >
        <span>{{ t('academic.editor.signed') }}</span>
      </label>
      <p
        v-else-if="inline && !disclosureOptions.length"
        class="small muted identity-fixed"
      >
        {{ t(identity === 'signed' ? 'academic.editor.identitySigned' : 'academic.editor.identityAnonymous') }}
      </p>
      <button
        class="btn btn-primary"
        type="submit"
        :disabled="!canPublish"
        :aria-busy="write.busy.value || undefined"
      >
        {{ t(withdrawn ? 'academic.editor.republish' : 'academic.editor.publish') }}
      </button>
      <button
        v-if="kind !== 'reply' || withdrawn"
        class="btn"
        type="button"
        :disabled="locked"
        @click="submit(true)"
      >
        {{ t('academic.editor.saveDraft') }}
      </button>
      <button
        class="btn btn-ghost"
        type="button"
        :disabled="write.busy.value"
        @click="cancel"
      >
        {{ t('common.cancel') }}
      </button>
    </div>
    <!-- Mounted only when needed: most authors confirmed long ago. -->
    <FaqReadingDialog
      v-if="faqOpen"
      :open="faqOpen"
      :publish="faqForPublish"
      @confirmed="faqConfirmed"
      @close="closeFaq"
    />
  </form>
</template>

<style scoped>
.editor-head { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: .25rem 1rem; }
.faq-link { display: inline-flex; align-items: center; gap: .25rem; font-size: .8125rem; }
.faq-link svg { width: 1em; height: 1em; }
.enrollment-note { display: flex; flex-wrap: wrap; align-items: center; gap: .375rem .5rem; margin: 0; padding: .625rem .75rem; border-radius: var(--radius); background: var(--fill); color: var(--label-2); font-size: .875rem; }
.enrollment-note.is-active { background: var(--success-soft); color: var(--label); }
.enrollment-icon { flex: none; width: 18px; height: 18px; color: var(--success); }
.enrollment-note a { font-weight: 550; }
.editor { container-type: inline-size; animation: reveal .45s var(--ease-out); }
.editor.card { box-shadow: var(--shadow-lift); }
.editor.inline { gap: .5rem; }
.editor.inline .form-row { grid-template-columns: minmax(0, 1fr); gap: .375rem; padding-block: .375rem; border: 0; }
.editor.inline .row-label { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
.editor.inline .textarea { min-height: 4.5rem; background: var(--surface); }
.editor.inline .form-actions { align-items: center; justify-content: flex-end; }
.inline-identity { margin-inline-end: auto; font-size: .875rem; }
/* In a card the long hints stay out; the full editor keeps them. */
.editor.inline .missing, .editor.inline .row-control > .field-hint { display: none; }
.editor-body { display: grid; gap: 0; min-width: 0; margin: 0; padding: 0; border: 0; }
.form-row { display: grid; grid-template-columns: 6.5rem minmax(0, 1fr); align-items: start; gap: .5rem 1.25rem; padding-block: .875rem; }
.form-row + .form-row { border-block-start: .5px solid var(--separator); }
.form-row:first-child { padding-block-start: .25rem; }
.row-label { padding-block-start: .5rem; color: var(--label-2); font-size: .875rem; font-weight: 550; text-align: end; }
.row-control { display: grid; gap: .5rem; min-width: 0; }
.row-control > .counter { justify-self: end; margin-block-start: -.25rem; }
.field-foot { display: flex; align-items: flex-start; justify-content: space-between; gap: 1rem; }
.field-foot .counter { flex: none; padding-block-start: .125rem; }
.identity-fixed { padding-block-start: .5rem; }
/* The switch sits right after its text in a row, not at the far end of a wide form. */
.row-control > .check.switch { justify-self: start; min-height: 36px; }
/* Holds the height of one row of choices, so the list appearing does not move the form. */
.choice-placeholder { display: flex; align-items: center; min-height: 36px; margin: 0; color: var(--label-3); font-size: .875rem; }
@container (max-width: 36rem) {
  .form-row { grid-template-columns: minmax(0, 1fr); gap: .5rem; }
  .row-label { padding-block-start: 0; text-align: start; }
}
/* The full form keeps one reading column (label column + 46rem) instead of spanning a wide card,
   and its fields sit on the card's surface with a hairline edge rather than a heavy grey block. */
.editor:not(.inline) .editor-body { max-inline-size: calc(6.5rem + 1.25rem + var(--reading)); }
.editor:not(.inline) :is(.input, .textarea) { background: var(--surface); box-shadow: inset 0 0 0 1px var(--separator); }
.editor:not(.inline) :is(.input, .textarea):hover:not(:disabled) { background: var(--surface); box-shadow: inset 0 0 0 1px var(--fill-strong), inset 0 0 0 1px var(--separator); }
.editor:not(.inline) :is(.input, .textarea):focus { box-shadow: 0 0 0 1.5px var(--accent-fill), 0 0 0 5px var(--accent-soft); }
.editor:not(.inline) .input[aria-invalid="true"] { box-shadow: 0 0 0 1.5px var(--danger); }
/* Narrow: the count stays in the flow on its own short line at the end, and the hint takes the full width below. */
@container (max-width: 36rem) {
  .field-foot { flex-direction: column-reverse; gap: .25rem; }
  .field-foot .counter { align-self: flex-end; padding-block-start: 0; }
}
.field-head { display: flex; align-items: baseline; justify-content: space-between; gap: .75rem; }
.counter { color: var(--label-3); font-size: .75rem; font-variant-numeric: tabular-nums; font-weight: 400; }
.missing { margin-block-end: -.375rem; }
.eligibility { display: grid; gap: .5rem; padding: .875rem 1rem; border-radius: var(--radius); background: var(--fill); }
</style>
