import { computed, inject, readonly, ref, shallowRef, watch, type ComputedRef, type InjectionKey } from 'vue'
import type { GuardChallengeCoordinator } from '@stuhelper/sdk/guard'
import { ApiError } from '../../shared/api/errors'
import { createCapabilities } from '../../shared/capabilities'
import { Http } from '../../shared/api/http'
import type { SessionStore } from '../../shared/session'
import { AcademicApi, type CatalogObject } from '../academic/api'
import { VerificationApi, verificationPages, type Application, type Credential, type Summary } from '../verification/api'

/** Whether the current account may enter content pages. Specific actions keep their own rules. */
export type AccessState = 'loading' | 'guest' | 'consent' | 'unverified' | 'processing' | 'verified' | 'expired' | 'unavailable'

const open = new Set<Application['state']>(['in_progress', 'pending_review', 'supplement_required'])

export function deriveAccess(summary: Summary, applications: Application[], credentials: Credential[]): AccessState {
  if (summary.campus_eligibility || summary.teacher_verified) return 'verified'
  if (applications.some((row) => row.kind !== 'teacher' && open.has(row.state))) return 'processing'
  if (credentials.some((row) => row.state === 'expired' || row.state === 'revoked')) return 'expired'
  return 'unverified'
}

/** The backend session names the community school; clients never guess a deployment value. */
export function chooseCampus(schools: CatalogObject[], configured: string | undefined) {
  const chosen = schools.find((row) => row.id === configured)
  if (!chosen) throw new ApiError('incompatible')
  return chosen
}

/** Accept only a path inside this site, so a crafted link cannot redirect elsewhere. */
export function safeNext(value: unknown) {
  return typeof value === 'string' && /^\/(?![/\\])/.test(value) ? value : ''
}

export function createAccessStore(fetcher: typeof fetch, session: SessionStore, guard?: GuardChallengeCoordinator) {
  const http = new Http(fetcher, { guard })
  const capabilities = createCapabilities(http)
  const verification = new VerificationApi(http)
  const academic = new AcademicApi(http)
  const result = ref<AccessState>('loading')
  const summary = shallowRef<Summary>()
  const campus = shallowRef<CatalogObject>()
  let generation = 0

  async function evaluate(signalLoading: boolean) {
    if (session.state.value !== 'member') return
    const current = ++generation
    // A background recheck must not unmount the page the user is working in.
    if (signalLoading) result.value = 'loading'
    try {
      const latest = await verification.summary(session.session.value?.content_school_id)
      if (current !== generation) return
      summary.value = latest
      let next = deriveAccess(latest, [], [])
      if (next !== 'verified') {
        const [applications, credentials] = await Promise.all([
          verificationPages(after => verification.list('Application', '/api/v1/verification/applications', { after, limit: 100 })),
          verificationPages(after => verification.list('Credential', '/api/v1/verification/credentials', { after, limit: 100 })),
        ])
        next = deriveAccess(latest, applications.items, credentials.items)
      }
      if (next === 'verified' && campus.value?.id !== session.session.value?.content_school_id && await capabilities.hasCatalog()) {
        if (current !== generation) return
        const schools = await academic.options({ kind: 'school' })
        if (current !== generation) return
        campus.value = chooseCampus(schools, session.session.value?.content_school_id)
      }
      if (current === generation) result.value = next
    } catch (failure) {
      if (current !== generation) return
      if (failure instanceof ApiError && failure.denied) summary.value = undefined
      if (failure instanceof ApiError && failure.code === 'unauthenticated') session.revalidate()
      result.value = 'unavailable'
    }
  }

  const state: ComputedRef<AccessState> = computed(() => {
    if (session.state.value === 'loading') return 'loading'
    if (session.state.value === 'guest') return 'guest'
    // Signed in, but the current terms are not accepted yet: no business data is read.
    if (session.state.value === 'consent') return 'consent'
    if (session.state.value === 'error') return 'unavailable'
    return result.value
  })

  watch([() => session.state.value, () => session.session.value?.profile.id, () => session.session.value?.content_school_id], ([state]) => {
    campus.value = undefined
    summary.value = undefined
    if (state === 'member') void evaluate(true)
    else {
      generation++
      result.value = 'loading'
    }
  }, { immediate: true })

  async function retry() {
    if (session.state.value !== 'member') await session.reload()
    if (session.state.value === 'member') await evaluate(true)
  }

  return { state, capabilities, summary: readonly(summary), campus: readonly(campus), retry, refresh: () => evaluate(false) }
}

export type AccessStore = ReturnType<typeof createAccessStore>
export const accessKey: InjectionKey<AccessStore> = Symbol('access')

export function useAccess(): AccessStore {
  const store = inject(accessKey)
  if (!store) throw new Error('Access store is not installed')
  return store
}

/** The served university. Pages behind the content gate may rely on it being known. */
export function useCampusId() {
  const access = useAccess()
  return computed(() => access.campus.value?.id ?? '')
}
