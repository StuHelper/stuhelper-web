import { shallowReactive } from 'vue'
import type { createRetainedMutation } from '../../shared/composables/async'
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
  write: ReturnType<typeof createRetainedMutation>
}

// shallowReactive: templates that ask for a record before it exists update once it is created.
export const drafts = shallowReactive(new Map<string, RequestDraft>())

/** Forget every kept form (account change, sign-out, tests). */
export function clearRequestDrafts() {
  drafts.clear()
}
