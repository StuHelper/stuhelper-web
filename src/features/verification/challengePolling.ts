import { computed, onBeforeUnmount, ref, watch, type Ref } from 'vue'
import { ApiError } from '../../shared/api/errors'
import type { Application, EmailChallenge, Schemas, useVerification } from './api'

type Api = ReturnType<typeof useVerification>
const pendingChallenge = ['processing', 'waiting_sms']

export function useEmailPolling(api: Api, active: Ref<Application | undefined>, email: Ref<EmailChallenge | undefined>, signal: AbortSignal) {
  // Outbound mail: show the real sending state. The server queues the message and
  // records the provider receipt, so poll briefly until it leaves "queued".
  const emailSentAt = ref(0)
  let mailTimer: ReturnType<typeof setTimeout> | undefined
  let mailPolls = 0
  function stopMailPolling() {
    if (mailTimer) clearTimeout(mailTimer)
    mailTimer = undefined
  }
  async function pollMail() {
    mailTimer = undefined
    const current = email.value
    if (!current || current.state !== 'queued' || !active.value || signal.aborted || mailPolls >= 30) return
    mailPolls++
    try {
      const updated = await api.get('EmailChallenge', `/api/v1/verification/applications/${encodeURIComponent(active.value.id)}/email`, signal)
      if (!signal.aborted && email.value === current) email.value = updated
    } catch {
      // A failed status read keeps the last known state; the next poll or a resend recovers.
    }
    if (!signal.aborted && email.value?.id === current.id && email.value.state === 'queued' && mailPolls < 30) mailTimer = setTimeout(() => void pollMail(), 2000)
  }
  watch(() => email.value?.id, () => {
    stopMailPolling()
    mailPolls = 0
    if (email.value?.state === 'queued') mailTimer = setTimeout(() => void pollMail(), 1500)
  })

  onBeforeUnmount(stopMailPolling)
  return { emailSentAt, stopMailPolling }
}

export function useSchoolPolling(
  api: Api, active: Ref<Application | undefined>, busy: Ref<boolean>, signal: AbortSignal,
  fail: (failure: unknown, target: 'school') => void, approved: () => Promise<void>,
) {
  const smsCode = ref('')
  const schoolPending = computed(() => !!active.value?.school_challenge && pendingChallenge.includes(active.value.school_challenge.state))
  // School login: the provider may ask for an SMS code; poll until the bound
  // session finishes. Polling stops after 100 attempts or when the page closes.
  let timer: ReturnType<typeof setTimeout> | undefined
  let polls = 0
  let polledChallenge = ''

  function stopPolling() {
    if (timer) clearTimeout(timer)
    timer = undefined
  }

  async function schoolOperation(application: Application, step: 'poll' | 'submit_sms' | 'cancel') {
    const current = application.school_challenge
    if (!current) throw new ApiError('conflict')
    const body: Schemas['SchoolChallengeInput'] = { action: step, challenge_id: current.id, revision: application.revision, code: step === 'submit_sms' ? smsCode.value : '' }
    return api.write('Application', `/api/v1/verification/applications/${encodeURIComponent(application.id)}/school-challenge`, body, 'POST', signal)
  }

  function cancelDetached(application?: Application) {
    const current = application?.school_challenge
    if (!application || !current || !pendingChallenge.includes(current.state)) return
    const body: Schemas['SchoolChallengeInput'] = { action: 'cancel', challenge_id: current.id, revision: application.revision, code: '' }
    void api.write('Application', `/api/v1/verification/applications/${encodeURIComponent(application.id)}/school-challenge`, body).catch(() => {
      // Navigation may interrupt cleanup; the short-lived school session expires on its own.
      if (!signal.aborted) fail(new ApiError('network'), 'school')
    })
  }

  async function poll() {
    timer = undefined
    if (!active.value || !schoolPending.value || signal.aborted || polls >= 100) return
    if (busy.value) {
      schedule()
      return
    }
    const current = active.value
    polls++
    try {
      const updated = await schoolOperation(current, 'poll')
      if (signal.aborted || active.value?.id !== current.id || active.value.school_challenge?.id !== current.school_challenge?.id) return
      if (busy.value || active.value.revision !== current.revision) {
        schedule()
        return
      }
      active.value = updated
      if (updated.state === 'approved') {
        await approved()
      } else schedule()
    } catch (failure) {
      if (!signal.aborted && active.value === current) fail(failure, 'school')
    }
  }

  function schedule() {
    stopPolling()
    if (!signal.aborted && schoolPending.value && polls < 100) timer = setTimeout(() => void poll(), 3000)
  }

  watch(() => active.value?.school_challenge, (current) => {
    if (current?.id !== polledChallenge) {
      polledChallenge = current?.id ?? ''
      polls = 0
    }
    schedule()
  })

  onBeforeUnmount(() => {
    stopPolling()
    cancelDetached(active.value)
  })
  return { schoolPending, smsCode, stopPolling, schoolOperation, cancelDetached }
}
