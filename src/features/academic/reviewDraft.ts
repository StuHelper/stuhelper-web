import { computed, nextTick, ref, shallowRef, watch } from 'vue'
import { useScopedMutation } from '../../shared/composables/async'
import { queryKeys } from '../../shared/query'
import { useDraftExpiry } from './draftExpiry'
import { useReviewComposer } from './reviewComposer'
import { useI18n } from 'vue-i18n'
import { useFormat } from '../../app/i18n'
import { useLeaveGuard } from '../../shared/composables/leave'
import { useAcademic, type AssessmentMethod, type DisclosureKey, type Draft, type Grade, type Result, type ReviewInput, type ReviewKind } from './api'
import { askConfirm } from '../../shared/ui/confirm'

export interface ReviewEditorProps {
  kind: ReviewKind
  targetId: string
  schoolId: string
  parentId?: string
  draft?: Draft
  initialTermId?: string
  initialTeacherIds?: readonly string[]
  leaveQuery?: readonly string[]
  inline?: boolean
  placeholder?: string
}

export function useReviewDraft(props: ReviewEditorProps, submitted: (result: Result) => void, cancelled: () => void) {
  const { t } = useI18n()
  const { now, remaining } = useDraftExpiry()
  const format = useFormat()
  const api = useAcademic()
  const write = useScopedMutation({
    invalidateKeys: (scope) => [
      queryKeys.reviews.mine(scope),
      [scope.principalId ?? 'anon', scope.schoolId ?? 'global', 'reviews', 'own-overview'],
    ],
  })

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
  const options = useReviewComposer(props, api, term, teachers, textOnly, locked)
  const { context, composer, teachersReady } = options
  const identity = computed(() => (withdrawn ? (signed.value ? 'signed' : 'anonymous') : (composer.value?.identity ?? 'choice')))
  // 课程评价发布时五个维度都要评分。草稿可以只填一部分。
  const ratingsMissing = computed(() => props.kind === 'course' && ratings.value.some((level) => !level))
  // Enrollment is no longer a disclosure: every course review carries its status automatically.
  const disclosureOptions = computed(() => composer.value?.disclosures ?? [])
  const missingConsent = computed(() => disclosureOptions.value.some(option => option.required && !disclosures.value.includes(option.key)))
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
  const canPublish = computed(() => !locked.value && !missingConsent.value && !missing.value.length
    && composer.value?.allowed === true && (context.status.value === 'ready' || context.status.value === 'loading')
    && (props.kind !== 'course' || teachersReady.value))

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

  useLeaveGuard(() => (write.uncertain.value ? t('common.leaveUncertain') : dirty.value || write.busy.value ? t('common.leaveUnsaved') : ''), { query: props.leaveQuery })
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
    submitted(result)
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
    cancelled()
  }

  return {
    options,
    write, textOnly, withdrawn, title, body, term, teachers, grade, assessmentMethod, gradeIncomplete,
    signed, ratings, disclosures, draftId, expires, success, latest, latestError, identity, locked,
    disclosureOptions, canPublish, missing, remaining, submit, retry, loadLatest, useLatest, keepMine, cancel,
  }
}
