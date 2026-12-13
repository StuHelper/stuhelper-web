import { inject, readonly, ref, shallowRef, type InjectionKey } from 'vue'
import type { QueryClient } from '@tanstack/vue-query'
import { createSdkClient, type SdkClient } from '@stuhelper/sdk/domains/client'
import { createStorageDomain, type CustodyClient } from '@stuhelper/sdk/domains/storage'
import { resetAccountCache } from '@stuhelper/sdk/query-keys'
import type { components as ProfileComponents } from '@stuhelper/sdk/generated/profiles'
import type { components, operations } from '@stuhelper/sdk/generated/session'
import { ApiError } from './api/errors'
import { createScopedBrowserTransport, Http } from './api/http'
import { clearToasts } from './ui/toast'
import { forgetReturnFilters } from './pageFilters'
import { resetUnread } from '../features/notifications/unread'
import { resetFavorites } from '../features/favorites/state'
import { clearCompare } from '../features/search/compare'
import { forgetTrails } from '../features/resources/browseState'
import { clearRequestDrafts } from '../features/resources/requestDraftStore'
import { forgetPages } from './recent'
import * as v from 'valibot'
import { objectValidator, rfc3339Schema, validatorOf } from './api/schema'
import { sessionFetch, useHostFetch } from './api/transport'
import { mediaFetch } from './api/media'
import { guardKey, type GuardController } from './guard'

// Sign-in providers the login endpoint accepts besides the regular page (session contract 0.5.0).
type LoginProvider = NonNullable<NonNullable<operations['startLogin']['parameters']['query']>['provider']>

/** The full session of an account that accepted the current terms. */
export type Session = Omit<components['schemas']['FullSession'], 'profile'> & { profile: Profile }
type SessionResponse = components['schemas']['Session']
type ProfileSchemas = ProfileComponents['schemas']
export type Profile = ProfileSchemas['Profile']
export type ProfileUpdate = ProfileSchemas['ProfileUpdate']
export type QqAdoption = ProfileSchemas['QQAdoption']
export type AvatarChange = ProfileSchemas['AvatarChange']
/** `consent`: signed in, but the current user agreement or privacy policy still needs acceptance. */
export type SessionState = 'loading' | 'guest' | 'consent' | 'member' | 'error'
export type LegalConsentStatus = components['schemas']['LegalConsentStatus']
export type LegalDocumentId = components['schemas']['LegalConsentRequest']['document_id']
export type LegalConsentDocument = components['schemas']['LegalConsentDocument']

export const parseProfile = objectValidator<Profile>(['id', 'revision'], (p) => typeof p.id === 'string' && typeof p.revision === 'number' && Number.isSafeInteger(p.revision))
const parseSession = objectValidator<SessionResponse>(['authenticated'], (s) => {
  if (!s.authenticated) return false
  if (s.consent_required) return true
  try {
    parseProfile((s as Session).profile)
    return true
  } catch {
    return false
  }
})
const parseConsent = objectValidator<LegalConsentStatus>(['required', 'documents'])
const parseActiveSessions = validatorOf<components['schemas']['ActiveSessionList']>(v.object({
  items: v.array(v.object({
    id: v.pipe(v.string(), v.regex(/^[0-9a-f]{64}$/)),
    current: v.boolean(),
    created_at: rfc3339Schema,
    confirmed_at: rfc3339Schema,
    expires_at: rfc3339Schema,
  })),
}))
export type OwnPhone = components['schemas']['OwnPhone']
const parseOwnPhone = objectValidator<OwnPhone>(['bound'])
export type PhoneCodeChallenge = components['schemas']['PhoneCodeChallenge']
const parsePhoneChallenge = objectValidator<PhoneCodeChallenge>(['expires_at'])
/** Where the server sends the browser to sign in again before a phone change (fixed by the contract). */
export const phoneReauthenticationPath = '/api/v1/auth/phone/reauthenticate'

export interface SessionStoreOptions {
  queryClient?: QueryClient
  guard?: GuardController
  onClear?: () => void
}

/**
 * The signed-in application session. Business pages read login state from here
 * for presentation only; every permission is still decided by the server.
 */
export function createSessionStore(fetcher: typeof fetch, options: SessionStoreOptions = {}) {
  const state = ref<SessionState>('loading')
  const unavailable = ref(false)
  const session = shallowRef<Session | null>(null)
  // Auth/session endpoints (session check, consent, logout) must never suspend behind reading Guard challenges.
  const http = new Http(fetcher)
  let pending: Promise<void> | undefined
  let retryAt = 0
  let failures = 0
  let generation = 0

  async function load() {
    const current = generation
    const wait = retryAt - Date.now()
    if (wait > 0) await new Promise<void>((resolve) => setTimeout(resolve, wait))
    if (current !== generation) return
    try {
      const value = await http.json('/api/v1/auth/session', parseSession, { timeout: 10_000 })
      if (current !== generation) return
      if (!value.authenticated) throw new ApiError('incompatible')
      if (value.consent_required) {
        // The minimal session carries no account data; nothing from a previous account may stay.
        if (session.value) clearAccountData()
        else if (state.value !== 'consent') generation++
        session.value = null
        state.value = 'consent'
      } else {
        if (session.value && session.value.profile.id !== value.profile.id) clearAccountData()
        else if (!session.value || session.value.content_school_id !== value.content_school_id) generation++
        session.value = value as Session
        state.value = 'member'
      }
      unavailable.value = false
      failures = 0
      retryAt = 0
    } catch (error) {
      if (current !== generation) return
      if (error instanceof ApiError && error.code === 'cancelled') return
      if (error instanceof ApiError && error.denied) {
        invalidate()
      } else {
        // Keep mounted forms and their valid input during a temporary outage.
        // Every business action is still authorized independently by the server.
        unavailable.value = true
        if (state.value !== 'consent') state.value = session.value ? 'member' : 'error'
        if (error instanceof ApiError && (error.status === 503 || error.code === 'network' || error.code === 'timeout')) {
          failures = Math.min(failures + 1, 4)
          retryAt = Date.now() + Math.min(1000 * 2 ** (failures - 1), 8000)
        }
      }
    }
  }

  function reload() {
    if (pending) return pending
    const request = load().finally(() => {
      if (pending === request) pending = undefined
    })
    pending = request
    return request
  }

  /** A business API rejected the account; confirm whether the session ended. */
  function revalidate(serviceUnavailable = false) {
    if ((state.value === 'member' || state.value === 'consent') && (!serviceUnavailable || !unavailable.value)) void reload()
  }

  function clearAccountData() {
    generation++
    clearToasts()
    forgetReturnFilters()
    options.guard?.clearPass()
    options.onClear?.()
    if (options.queryClient) void resetAccountCache(options.queryClient)
    resetFavorites()
    resetUnread()
    clearCompare('course')
    clearCompare('teacher')
    forgetPages()
    forgetTrails()
    clearRequestDrafts()
  }

  function invalidate() {
    clearAccountData()
    pending = undefined
    session.value = null
    state.value = 'guest'
    unavailable.value = false
    failures = 0
    retryAt = 0
  }

  function startSignIn(provider?: LoginProvider) {
    const target = window.location.href.split('#')[0] ?? window.location.origin
    // The server maps the allowed provider to the identity provider's direct sign-in page and keeps
    // its own state, nonce and PKCE checks; an older server ignores the parameter.
    window.location.assign(`/api/v1/auth/login?return_to=${encodeURIComponent(target)}${provider ? `&provider=${provider}` : ''}`)
  }
  // Both are used directly as click handlers, so neither takes the event as an argument.
  const signIn = () => startSignIn()
  const signInWithQq = () => startSignIn('qq')

  /** End this application's session on this device or on all devices. */
  async function signOut(all: boolean) {
    let notice: SignOutNotice
    try {
      const upstreamEnded = await http.json(`/api/v1/auth/${all ? 'logout-all' : 'logout'}`, (body) => {
        if (!body || typeof body !== 'object' || !('signed_out' in body) || body.signed_out !== true) throw new ApiError('incompatible')
        return 'upstream_ended' in body && body.upstream_ended === true
      }, { method: 'POST', timeout: 10_000 })
      notice = { scope: all ? 'all' : 'device', upstreamEnded }
    } catch (error) {
      if (!(error instanceof ApiError) || !error.denied) throw error
      if (error.status !== 401) {
        invalidate()
        throw error
      }
      notice = all ? { scope: 'allUnconfirmed' } : { scope: 'device', upstreamEnded: false }
    }
    invalidate()
    rememberSignOut(notice)
    window.location.assign('/')
  }

  /** The signed-in account's phone binding, read live from the identity provider; masked. */
  async function ownPhone(signal?: AbortSignal) {
    return http.json('/api/v1/auth/phone', parseOwnPhone, { signal })
  }

  /** Send a one-time code to the new number; the code itself never leaves the form. */
  async function sendPhoneCode(phone: string) {
    return http.json('/api/v1/auth/phone/code', parsePhoneChallenge, { method: 'POST', body: { phone }, timeout: 15_000 })
  }
  async function changePhone(body: components['schemas']['PhoneChangeRequest'], key: string) {
    return http.json('/api/v1/auth/phone/change', parseOwnPhone, { method: 'POST', body, key, timeout: 20_000 })
  }
  async function activeSessions(signal?: AbortSignal) {
    return http.json('/api/v1/auth/sessions', parseActiveSessions, { signal })
  }

  /** The current user agreement and privacy policy, and which of them this account still has to accept. */
  async function consentStatus(signal?: AbortSignal) {
    return http.json('/api/v1/auth/consent', parseConsent, { signal, timeout: 10_000 })
  }

  /**
   * Record that the person ticked one document. The server keeps the first receipt for the same
   * version and digest, so a repeated submission returns the original receipt. Returns the updated status of both documents.
   */
  async function acceptDocument(document_id: LegalDocumentId, document: Pick<LegalConsentDocument, 'version' | 'digest'>) {
    return http.json('/api/v1/auth/consent', parseConsent, { method: 'POST', body: { document_id, accepted: true, version: document.version, digest: document.digest }, timeout: 15_000 })
  }

  async function currentProfile(signal?: AbortSignal) {
    const current = generation
    const owner = session.value?.profile.id
    const profile = await http.json('/api/v1/profiles/me', parseProfile, { signal })
    const active = session.value
    if (current === generation && active && active.profile.id === owner && owner === profile.id && profile.revision >= active.profile.revision) {
      session.value = { ...active, profile }
    }
    return profile
  }

  async function writeProfile(path: string, method: string, body: ProfileUpdate | QqAdoption | AvatarChange, key: string, timeout = 10_000) {
    const current = generation
    const owner = session.value?.profile.id
    const saved = await http.json(path, parseProfile, { method, body, key, timeout })
    if (current !== generation || !session.value || owner !== session.value.profile.id || owner !== saved.id) return
    session.value = { ...session.value, profile: saved }
    return saved
  }

  function saveProfile(profile: ProfileUpdate, key: string) {
    return writeProfile('/api/v1/profiles/me', 'PUT', profile, key)
  }
  function adoptQqProfile(profile: QqAdoption, key: string) {
    return writeProfile('/api/v1/profiles/me/qq-adoption', 'POST', profile, key, 30_000)
  }
  function changeProfileAvatar(selection: AvatarChange, key: string) {
    return writeProfile('/api/v1/profiles/me/avatar', 'PATCH', selection, key)
  }

  return { unavailable: readonly(unavailable), state: readonly(state), session: readonly(session), epoch: () => generation, reload, revalidate, invalidate, signIn, signInWithQq, signOut, consentStatus, acceptDocument, ownPhone, sendPhoneCode, changePhone, activeSessions, currentProfile, saveProfile, adoptQqProfile, changeProfileAvatar }
}

export type SessionStore = ReturnType<typeof createSessionStore>
export const sessionKey: InjectionKey<SessionStore> = Symbol('session')
/** Runs after a business API refuses the account, so a lost qualification closes content pages. */
export const deniedKey: InjectionKey<() => void> = Symbol('denied')
export const sdkKey: InjectionKey<SdkClient> = Symbol('sdk')

export function useSession(): SessionStore {
  const store = inject(sessionKey)
  if (!store) throw new Error('Session store is not installed')
  return store
}

export function createWebSdk(
  fetcher: typeof fetch,
  options: {
    guard?: GuardController['coordinator']
    onUnavailable?: () => void
    onDenied?: (status: number) => void
    getScopeKey?: () => string
  } = {},
): SdkClient {
  return createSdkClient({
    transport: createScopedBrowserTransport(fetcher, options.getScopeKey),
    client: 'web',
    guard: options.guard,
    onUnavailable: options.onUnavailable,
    onDenied: options.onDenied,
  })
}

/** Typed @stuhelper/sdk runtime client bound to the host transport, session hooks, and Guard coordinator. */
export function useSdk(media = false): SdkClient {
  if (!media) {
    const provided = inject(sdkKey, undefined)
    if (provided) return provided
  }
  const host = useHostFetch()
  const fetcher = media && host === sessionFetch ? mediaFetch : host
  const session = inject(sessionKey, undefined)
  const recheck = inject(deniedKey, undefined)
  const guard = inject(guardKey, undefined)
  return createWebSdk(fetcher, {
    guard: guard?.coordinator,
    getScopeKey: session ? () => String(session.epoch()) : undefined,
    onUnavailable: () => session?.revalidate(true),
    onDenied: (status) => {
      if (status === 401) session?.invalidate()
      else session?.revalidate()
      recheck?.()
    },
  })
}

/** Dedicated storage custody client allowing 105s synchronous provider verification writes while reads keep their own 10s deadline. */
export const custodyWriteTimeoutCeilingMs = 110_000

export function createWebCustodyClient(
  fetcher: typeof fetch,
  options: {
    guard?: GuardController['coordinator']
    onUnavailable?: () => void
    onDenied?: (status: number) => void
    getScopeKey?: () => string
  } = {},
): CustodyClient {
  return createStorageDomain({
    transport: createScopedBrowserTransport(fetcher, options.getScopeKey),
    client: 'web',
    timeoutMs: custodyWriteTimeoutCeilingMs,
    guard: options.guard,
    onUnavailable: options.onUnavailable,
    onDenied: options.onDenied,
  }).custody
}

export function useCustodyClient(): CustodyClient {
  const host = useHostFetch()
  const session = inject(sessionKey, undefined)
  const recheck = inject(deniedKey, undefined)
  const guard = inject(guardKey, undefined)
  return createWebCustodyClient(host, {
    guard: guard?.coordinator,
    getScopeKey: session ? () => String(session.epoch()) : undefined,
    onUnavailable: () => session?.revalidate(true),
    onDenied: (status) => {
      if (status === 401) session?.invalidate()
      else session?.revalidate()
      recheck?.()
    },
  })
}

/** An HTTP client on the host transport backed by @stuhelper/sdk HttpClient for JSON calls and streaming/progress helpers for binaries. */
export function useHttp(media = false) {
  const host = useHostFetch()
  // Image reads may follow the signed redirect to the media host; a native host transport handles that itself.
  const fetcher = media && host === sessionFetch ? mediaFetch : host
  const session = inject(sessionKey, undefined)
  const recheck = inject(deniedKey, undefined)
  const guard = inject(guardKey, undefined)
  const sharedSdkHttp = !media ? inject(sdkKey, undefined)?.http : undefined
  return new Http(fetcher, {
    guard: guard?.coordinator,
    getScopeKey: session ? () => String(session.epoch()) : undefined,
    onUnavailable: () => session?.revalidate(true),
    onDenied: (status) => {
      if (status === 401) session?.invalidate()
      else session?.revalidate()
      recheck?.()
    },
  }, sharedSdkHttp)
}

/** The result shown once on the portal after clearing the current session. */
export type SignOutNotice = { scope: 'device' | 'all'; upstreamEnded: boolean } | { scope: 'allUnconfirmed' }
const signOutKey = 'stuhelper.signedOut'
function rememberSignOut(notice: SignOutNotice) {
  try { sessionStorage.setItem(signOutKey, JSON.stringify(notice)) } catch { /* Storage is optional. */ }
}
/** Reads and forgets the notice, so it appears only once. Anything unexpected is ignored. */
export function takeSignOutNotice(): SignOutNotice | undefined {
  try {
    const raw = sessionStorage.getItem(signOutKey)
    sessionStorage.removeItem(signOutKey)
    const value: unknown = raw ? JSON.parse(raw) : undefined
    if (!value || typeof value !== 'object') return undefined
    const scope = 'scope' in value ? value.scope : undefined
    if (scope === 'allUnconfirmed') return { scope }
    const upstreamEnded = 'upstreamEnded' in value ? value.upstreamEnded : undefined
    if ((scope !== 'device' && scope !== 'all') || typeof upstreamEnded !== 'boolean') return undefined
    return { scope, upstreamEnded }
  } catch { return undefined }
}
