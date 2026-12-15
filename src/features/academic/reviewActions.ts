import { computed, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { useAcademic, type Review, type ReviewAction, type ReviewActionResult, type Submission } from './api'
import type { ViolationCategory } from '../moderation/categories'
import { useModerationReason } from '../moderation/reason'
import { useI18n } from 'vue-i18n'
import { useMutation } from '../../shared/composables/async'

export function useReviewActions(
  props: { review: Review }, updated: (review: Review) => void, removed: (id: string) => void,
) {
  const { t } = useI18n()
  const router = useRouter()
  const api = useAcademic()
  const write = useMutation()
  const voting = useMutation()
  type Panel = '' | 'report' | 'edit_request' | 'delete_request'
  const panel = ref<Panel>('')
  const confirming = ref<'' | 'withdraw' | 'delete'>('')
  const { reason, reasonText, reasonTooLong, reasonCounter, reasonCounterId } = useModerationReason()
  const category = ref<ViolationCategory | ''>('')
  const proposed = ref('')
  const appendBody = ref('')
  const success = ref('')

  const locked = computed(() => write.busy.value || write.uncertain.value)
  const editWindowMs = 5 * 60_000
  const remainingSeconds = ref(0)
  // Only course reviews wait out the first-publication window before a follow-up; mentor comments do not.
  const appendWaiting = computed(() => props.review.kind === 'course' && remainingSeconds.value > 0)
  // When the server still refuses a follow-up, its own reopening time wins over the device clock.
  const appendRetryAt = computed(() => (write.error.value === 'append_window_not_open' && write.retryAt.value ? Date.parse(write.retryAt.value) : NaN))
  const editCountdownText = computed(() => {
    if (!remainingSeconds.value) return ''
    const mins = Math.floor(remainingSeconds.value / 60)
    const secs = String(remainingSeconds.value % 60).padStart(2, '0')
    return t('academic.review.editWindowRemaining', { time: `${mins}:${secs}` })
  })
  watch([() => props.review.id, () => props.review.can_edit, () => props.review.published_at], ([id, canEdit, publishedAt], _before, onCleanup) => {
    remainingSeconds.value = 0
    if (!canEdit || !props.review.mine || !publishedAt) return
    const end = Math.min(Date.parse(publishedAt) + editWindowMs, Date.now() + editWindowMs)
    if (!Number.isFinite(end)) return
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    onCleanup(() => { controller.abort(); clearTimeout(timer) })
    // A fast device clock can reach zero before the server closes the edit window.
    // Only the author's server record can change the available actions.
    const retryUntil = Date.now() + editWindowMs + 30_000
    async function refresh() {
      try {
        const current = await api.myEntry(id, controller.signal)
        if (controller.signal.aborted) return
        if (current.revision >= props.review.revision) updated(current)
        if (!current.can_edit) return
      } catch {
        // Preserve the last server decision during a failed background refresh.
      }
      if (!controller.signal.aborted && Date.now() < retryUntil) timer = setTimeout(refresh, 30_000)
    }
    function tick() {
      remainingSeconds.value = Math.max(0, Math.ceil((end - Date.now()) / 1000))
      if (remainingSeconds.value) timer = setTimeout(tick, 1000)
      else void refresh()
    }
    tick()
  }, { immediate: true })
  // What the pending write does once it succeeds, so a retry of the original request finishes it too.
  let finish: (result: unknown) => void | Promise<void> = () => {}

  async function act(action: ReviewAction) {
    success.value = ''
    finish = (result) => acted(action, result as ReviewActionResult)
    const result = await write.run(`act:${props.review.id}:${action.action}`, action, (body, key) => api.act(props.review.id, body, key))
    if (result) await acted(action, result)
  }

  async function acted(action: ReviewAction, result: { id: string; state?: string }) {
    if (action.action === 'append') appendBody.value = ''
    if (result.state === 'withdrawn') {
      await router.push({ path: '/me/reviews', query: { tab: 'drafts' } })
      return
    }
    if (action.action === 'delete') {
      removed(props.review.id)
      return
    }
    await refreshReview()
  }

  async function vote(value?: -1 | 0 | 1) {
    const { id, revision } = props.review
    const result = value === undefined
      ? await voting.retry()
      : await voting.run(`vote:${id}`, { action: 'vote' as const, vote: value, revision }, (body, key) => api.act(id, body, key))
    if (result && props.review.id === id) await refreshReview()
  }

  async function refreshReview() {
    try {
      updated(props.review.mine ? await api.myEntry(props.review.id) : await api.review(props.review.id))
    } catch {
      // The write succeeded; the list refresh will show the current state.
    }
  }

  async function confirm() {
    const action = confirming.value
    if (!action) return
    await act({ action, revision: props.review.revision })
    if (!write.error.value) confirming.value = ''
  }

  function openPanel(next: Panel) {
    panel.value = panel.value === next ? '' : next
    reason.value = ''
    category.value = ''
    proposed.value = next === 'edit_request' ? props.review.body : ''
    success.value = ''
  }

  async function submitTask() {
    const kind = panel.value
    if (!kind || !reasonText.value || reasonTooLong.value) return
    if (kind === 'report' && !category.value) return
    const submission: Submission = { object_id: props.review.id, kind, reason: reasonText.value, evidence: [], ...(kind === 'report' && category.value ? { category: category.value } : {}), ...(kind === 'edit_request' ? { proposed_body: proposed.value } : {}) }
    finish = () => submitted(kind)
    const task = await write.run(`task:${props.review.id}:${kind}`, submission, (body, key) => api.submitTask(body, key))
    if (task) submitted(kind)
  }

  function submitted(kind: Panel) {
    success.value = t(kind === 'report' ? 'academic.review.reportSent' : 'academic.review.requestSent')
    panel.value = ''
  }

  async function retry() {
    const result = await write.retry()
    if (!write.error.value) {
      panel.value = ''
      confirming.value = ''
      if (result) await finish(result)
    }
  }

  return {
    write, voting, vote, panel, confirming, reason, reasonText, reasonTooLong, reasonCounter, reasonCounterId,
    category, proposed, appendBody, success, locked, appendWaiting, appendRetryAt, editCountdownText,
    editWindowMs, act, confirm, openPanel, submitTask, retry,
  }
}
