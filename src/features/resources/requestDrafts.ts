import { reactive, shallowReactive } from 'vue'
import { useMutation } from '../../shared/composables/async'
import type { ViolationCategory } from '../moderation/categories'
import type { Receipt, RequestInput } from './api'

/**
 * Request forms opened from a receipt panel that can be closed (Escape, the overlay, the close
 * button) keep their state here, keyed by the receipt they belong to. Reopening the same receipt
 * shows what was typed, and a write whose outcome is unknown keeps its original body and
 * idempotency key, so sending the same request again reuses that key instead of making a new one.
 * Once the request is received the record keeps that receipt as an "accepted" mark. The resources
 * service answers before moderation picks the request up, so the original receipt may still read
 * can_appeal=true for a while; the mark keeps the same appeal from being sent again with a new key.
 * A new decision has a new task ID and therefore a new record. All records go when the signed-in
 * account changes or signs out (clearRequestDrafts, called by the session store). The state lives
 * in memory only and holds no credentials.
 */
export interface RequestDraft {
  fields: { kind: RequestInput['kind']; enteredId: string; reason: string; category: ViolationCategory | ''; contact: string; evidence: string; receipt?: Receipt }
  write: ReturnType<typeof useMutation>
}

// shallowReactive: templates that ask for a record before it exists update once it is created.
const drafts = shallowReactive(new Map<string, RequestDraft>())

export function requestDraft(key: string, kind: RequestInput['kind']): RequestDraft {
  let draft = drafts.get(key)
  if (!draft) {
    draft = { fields: reactive({ kind, enteredId: '', reason: '', category: '', contact: '', evidence: '', receipt: undefined }), write: useMutation() }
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

/** Forget every kept form (account change, sign-out, tests). */
export function clearRequestDrafts() {
  drafts.clear()
}
