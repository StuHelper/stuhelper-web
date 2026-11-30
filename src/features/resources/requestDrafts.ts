import { reactive } from 'vue'
import { useMutation } from '../../shared/composables/async'
import type { ViolationCategory } from '../moderation/categories'
import type { Receipt, RequestInput } from './api'

/**
 * Request forms opened from a receipt panel that can be closed (Escape, the overlay, the close
 * button) keep their state here, keyed by the receipt they belong to. Reopening the same receipt
 * shows what was typed, and a write whose outcome is unknown keeps its original body and
 * idempotency key, so sending the same request again reuses that key instead of making a new one.
 * A record is dropped once its request is received (forgetRequestDraft) and all records go when
 * the signed-in account changes or signs out (clearRequestDrafts, called by the session store).
 * The state lives in memory only and holds no credentials.
 */
export interface RequestDraft {
  fields: { kind: RequestInput['kind']; enteredId: string; reason: string; category: ViolationCategory | ''; contact: string; evidence: string; receipt?: Receipt }
  write: ReturnType<typeof useMutation>
}

const drafts = new Map<string, RequestDraft>()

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

/** The request was received: the form no longer needs to come back. */
export function forgetRequestDraft(key: string) {
  drafts.delete(key)
}

/** Forget every kept form (account change, sign-out, tests). */
export function clearRequestDrafts() {
  drafts.clear()
}
