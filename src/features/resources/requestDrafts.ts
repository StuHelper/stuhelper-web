import { reactive } from 'vue'
import { createRetainedMutation } from '../../shared/composables/async'
import type { Receipt, RequestInput } from './api'
import { drafts, type RequestDraft } from './requestDraftStore'

export function requestDraft(key: string, kind: RequestInput['kind']): RequestDraft {
  let draft = drafts.get(key)
  if (!draft) {
    draft = { fields: reactive({ kind, enteredId: '', reason: '', category: '', contact: '', evidence: '', receipt: undefined }), write: createRetainedMutation() }
    drafts.set(key, draft)
  }
  return draft
}

/** Whether a receipt has an open request form worth showing again: typed text, a write in flight or of unknown outcome. */
export function hasRequestDraft(key: string): boolean {
  const draft = drafts.get(key)
  if (!draft) return false
  const { fields, write } = draft
  return !fields.receipt && (write.busy.value || write.uncertain.value || !!(fields.reason.trim() || fields.contact.trim() || fields.evidence.trim() || fields.category))
}

/** Whether the kept form has a write in flight or of unknown outcome, which only the original request may settle. */
export function requestDraftPending(key: string): boolean {
  const write = drafts.get(key)?.write
  return !!write && (write.busy.value || write.uncertain.value)
}

/**
 * The service received the request: keep its receipt as the accepted mark and release what was
 * typed (reason, contact, evidence, category), which the form no longer needs.
 */
export function markAccepted(draft: RequestDraft, receipt: Receipt) {
  Object.assign(draft.fields, { receipt, enteredId: '', reason: '', category: '', contact: '', evidence: '' })
}

/** The receipt of a request this form already sent and the service received, if any. */
export function acceptedRequest(key: string): Receipt | undefined {
  return drafts.get(key)?.fields.receipt
}
