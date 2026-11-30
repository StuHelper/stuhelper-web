import { readonly, ref, watch, type InjectionKey, type Ref } from 'vue'
import type { SessionState } from '../shared/session'

/**
 * Who the pages are showing data for: a member's profile ID, '' for a guest or an account that
 * still has to accept the terms, and undefined while that is not known yet (first load, outage).
 */
export type Identity = string | undefined

export function identityOf(state: SessionState, profileId: string | undefined): Identity {
  if (state === 'loading' || state === 'error') return undefined
  return state === 'member' ? profileId ?? '' : ''
}

/**
 * A counter that moves when the member a page was showing is no longer the current account:
 * another member, a sign-out, or a session that now needs consent. The app shell keys the routed
 * page, the review launcher and similar holders of personal input with it, so a change unmounts
 * them with their dialogs, forms, kept records and in-flight requests, and the next account
 * starts from a fresh page.
 *
 * It does not move for a refresh of the same account, while the session is still loading, or
 * when a guest signs in: the sign-in and callback pages finish their own flow and must not run
 * twice.
 */
export function useAccountScope(identity: () => Identity): Readonly<Ref<number>> {
  const generation = ref(0)
  let last: Identity
  watch(identity, (value) => {
    if (value === undefined) return
    if (last && value !== last) generation.value++
    last = value
  }, { immediate: true, flush: 'sync' })
  return readonly(generation)
}

export const accountScopeKey: InjectionKey<Readonly<Ref<number>>> = Symbol('account scope')
