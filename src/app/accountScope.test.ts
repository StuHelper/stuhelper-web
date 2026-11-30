import { expect, it } from 'vitest'
import { effectScope, ref } from 'vue'
import type { SessionState } from '../shared/session'
import { identityOf, useAccountScope } from './accountScope'

function scope() {
  const state = ref<SessionState>('loading')
  const session = ref<{ profile: { id: string } } | null>(null)
  const run = effectScope()
  const generation = run.run(() => useAccountScope(() => identityOf(state.value, session.value?.profile.id)))!
  const member = (id: string) => { session.value = { profile: { id } }; state.value = 'member' }
  return { state, session, generation, member, stop: () => run.stop() }
}

it('keeps the pages when the session of the same account is loaded or refreshed', () => {
  const { state, generation, member, stop } = scope()
  member('a')
  expect(generation.value).toBe(0)
  // A revalidation returns a new session object for the same profile.
  member('a')
  // An outage keeps the known session and reports it as unavailable.
  state.value = 'error'
  state.value = 'member'
  expect(generation.value).toBe(0)
  stop()
})

it('moves when the shown member changes to another member, a guest or a consent session', () => {
  const { state, session, generation, member, stop } = scope()
  member('a')
  member('b')
  expect(generation.value).toBe(1)
  session.value = null
  state.value = 'guest'
  expect(generation.value).toBe(2)
  member('c')
  state.value = 'consent'
  expect(generation.value).toBe(3)
  stop()
})

it('does not move when a guest or a consent session signs in, so sign-in pages run once', () => {
  const { state, generation, member, stop } = scope()
  state.value = 'guest'
  member('a')
  expect(generation.value).toBe(0)
  state.value = 'consent'
  expect(generation.value).toBe(1)
  member('a')
  expect(generation.value).toBe(1)
  stop()
})
