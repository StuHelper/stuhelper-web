import { httpsUrl } from '../../shared/urls'
import type { components } from '@stuhelper/sdk/generated/open-platform'
import { segment, type Http } from '../../shared/api/http'
import { objectValidator } from '../../shared/api/schema'
import { useHttp } from '../../shared/session'

type Schemas = components['schemas']
export type Scope = Schemas['Scope']
export type Application = Schemas['Application']
export type ApplicationInput = Schemas['ApplicationInput']
export type Credential = Schemas['Credential']
export type Consent = Schemas['Consent']
export type ConsentInput = Schemas['ConsentInput']
export type Grant = Schemas['Grant']
export type Notice = Schemas['Notice']

const parse = {
  app: objectValidator<Application>(['id', 'state']),
  apps: objectValidator<Schemas['Applications']>(['items']),
  credential: objectValidator<Credential>(['app_id']),
  consent: objectValidator<Consent>(['application', 'requested_scopes']),
  result: objectValidator<Schemas['AuthorizationResult']>(['redirect_uri']),
  grant: objectValidator<Grant>(['id', 'app_id']),
  grants: objectValidator<Schemas['Grants']>(['items']),
  notice: objectValidator<Notice>(['id', 'reason']),
  notices: objectValidator<Schemas['Notices']>(['items']),
}

/** Scopes in the order the contract lists them; each is requested, approved and consented separately. */
export const scopes: Scope[] = ['student_status', 'schools', 'qq_binding_status', 'qq_binding_details', 'profile', 'schedule', 'catalog', 'public_reviews']
export const pageSize = 100
// The contract omits the cursor on the last page.
const page = <T>(result: { items: T[]; next?: string }) => ({ items: result.items, next: result.next ?? '' })

/**
 * The open platform as seen by a signed-in person: applications they develop,
 * consent to an application's request, and the grants they gave.
 */
export class PlatformApi {
  constructor(private readonly http: Http) {}

  async apps(after: string, signal?: AbortSignal) {
    return page(await this.http.json('/api/v1/open-platform/apps', parse.apps, { query: { after, limit: pageSize }, signal }))
  }

  create(body: ApplicationInput, key: string) {
    return this.http.json('/api/v1/open-platform/apps', parse.app, { method: 'POST', body, key })
  }

  /** Resubmit a pending application or one that needs changes. */
  submit(id: string, body: ApplicationInput, key: string) {
    return this.http.json(`/api/v1/open-platform/apps/${segment(id)}/submit`, parse.app, { method: 'POST', body, key })
  }

  /** Rotate the client secret. Only the first response for a key carries the secret. */
  rotate(id: string, revision: number, key: string) {
    return this.http.json(`/api/v1/open-platform/apps/${segment(id)}/credential`, parse.credential, { method: 'POST', body: { revision }, key })
  }

  async notices(id: string, after: string, signal?: AbortSignal) {
    return page(await this.http.json(`/api/v1/open-platform/apps/${segment(id)}/notices`, parse.notices, { query: { after, limit: pageSize }, signal }))
  }

  async hasPendingNotices(id: string, signal: AbortSignal) {
    const result = await this.http.json(`/api/v1/open-platform/apps/${segment(id)}/notices`, parse.notices, { query: { pending_ack: true, limit: 1 }, signal })
    return result.items.length !== 0
  }

  acknowledge(id: string, notice: string, body: { status: NonNullable<Notice['acknowledgement']>; note: string }, key: string) {
    return this.http.json(`/api/v1/open-platform/apps/${segment(id)}/notices/${segment(notice)}/ack`, parse.notice, { method: 'POST', body, key })
  }

  startConsent(body: ConsentInput, key: string) {
    return this.http.json('/api/v1/open-platform/consents', parse.consent, { method: 'POST', body, key })
  }

  decide(id: string, body: { decision: 'approve' | 'deny'; scopes: Scope[] }, key: string) {
    return this.http.json(`/api/v1/open-platform/consents/${segment(id)}/decision`, parse.result, { method: 'POST', body, key })
  }

  async activeGrants(after: string, signal?: AbortSignal) {
    return page(await this.http.json('/api/v1/open-platform/grants', parse.grants, { query: { state: 'active', after, limit: pageSize }, signal }))
  }

  /** Withdraw some or all scopes of a grant; old tokens stop working immediately. */
  revoke(id: string, body: { revision: number; scopes: Scope[] }, key: string) {
    return this.http.json(`/api/v1/open-platform/grants/${segment(id)}/revoke`, parse.grant, { method: 'POST', body, key })
  }
}

export function usePlatformApi() {
  return new PlatformApi(useHttp())
}

/** Redirect URIs must be exact HTTPS addresses without a fragment, as the server requires. */
export function redirectProblem(value: string): 'invalid' | 'https' | 'fragment' | '' {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return 'invalid'
  }
  if (url.protocol !== 'https:') return 'https'
  if (!httpsUrl(value)) return 'invalid'
  if (value.includes('#')) return 'fragment'
  return ''
}

export function validConsentTarget(target: string, registered: string) {
  if (redirectProblem(target) || redirectProblem(registered)) return false
  const destination = new URL(target)
  const expected = new URL(registered)
  if (destination.origin !== expected.origin || destination.pathname !== expected.pathname) return false
  return [...expected.searchParams.keys()].every(key =>
    JSON.stringify(destination.searchParams.getAll(key)) === JSON.stringify(expected.searchParams.getAll(key)))
}

/**
 * Read an OAuth authorization request from the page address. Unknown scopes and
 * a missing PKCE challenge make the request unusable; the page then explains the
 * problem instead of contacting the server.
 */
export function readAuthorization(query: Record<string, unknown>): ConsentInput | undefined {
  const text = (key: string) => (typeof query[key] === 'string' ? query[key] : '')
  const requested = text('scope').split(' ').filter(Boolean)
  if (query.response_type !== 'code' || !text('client_id') || redirectProblem(text('redirect_uri')) || !text('state')) return undefined
  if (!/^[A-Za-z0-9_-]{43}$/.test(text('code_challenge')) || text('code_challenge_method') !== 'S256') return undefined
  if (!requested.length || requested.some((scope) => !scopes.includes(scope as Scope))) return undefined
  return { client_id: text('client_id'), redirect_uri: text('redirect_uri'), state: text('state'), scope: requested as Scope[], code_challenge: text('code_challenge'), code_challenge_method: 'S256' }
}
