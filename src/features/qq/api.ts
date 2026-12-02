import { httpsUrl } from '../../shared/urls'
import { ApiError } from '../../shared/api/errors'
import qqContract from '../../../contracts/qq-binding.openapi.json'
import type { components } from '../../api/qq-binding.gen'
import { segment, type Http } from '../../shared/api/http'
import { schemaOf } from '../../shared/api/schema'
import { useHttp } from '../../shared/session'

type Schemas = components['schemas']
export type QqStatus = Schemas['Status']
export type QqCode = Schemas['CodeWithReplies']
export type QqPart = 'onebot' | 'official' | 'connect'
export type BotPart = Exclude<QqPart, 'connect'>

const schemas = qqContract.components.schemas
const parse = {
  status: schemaOf<QqStatus>(schemas, 'Status'),
  code: schemaOf<QqCode>(schemas, 'CodeWithReplies'),
  authorization: schemaOf<Schemas['Authorization']>(schemas, 'Authorization'),
}

/**
 * QQ binding has three independent parts: the QQ number from the OneBot bot, the QQ Connect
 * openid and unionid, and the openid under the official QQ bot. Binding counts as complete
 * only when all three are bound; the server decides and reports `complete`.
 */
export class QqBindingApi {
  constructor(private readonly http: Http) {}

  status(signal?: AbortSignal) {
    return this.http.json('/api/v1/qq-binding/me', parse.status, { signal })
  }

  /**
   * A one-time code for a bot part. A new key invalidates the previous unused code of that part.
   * The response says for each target bot whether it replies; the server words any reply in
   * `locale`, the language the page is shown in.
   */
  code(kind: BotPart, key: string, locale: string, signal?: AbortSignal) {
    return this.http.json('/api/v1/qq-binding/codes', parse.code, { method: 'POST', body: { kind }, key, signal, headers: { 'X-StuHelper-QQ-Bot-Replies': '1', 'Accept-Language': locale } })
  }

  /** The QQ Connect authorization address. The browser leaves the site to open it. */
  async startConnect(key: string) {
    const result = await this.http.json('/api/v1/qq-binding/connect/start', parse.authorization, { method: 'POST', body: {}, key })
    if (!httpsUrl(result.url)) throw new ApiError('incompatible')
    return result
  }

  /**
   * Confirm the QQ Connect result. While the server is still exchanging the code it answers
   * 202 qq_binding_processing; the identical request (same key) is sent again until the stored
   * result is known. The authorization code itself is never exchanged twice by the server.
   */
  async confirmConnect(body: { state: string; code: string }, key: string, wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms)), signal?: AbortSignal) {
    const processing = Symbol('processing')
    const read = (value: unknown) => (typeof value === 'object' && value !== null && (value as { code?: unknown }).code === 'qq_binding_processing' ? processing : parse.status(value))
    for (let attempt = 0; attempt < 12; attempt++) {
      signal?.throwIfAborted()
      const result = await this.http.json('/api/v1/qq-binding/connect/confirm', read, { method: 'POST', body, key, signal })
      if (result !== processing) return result
      await wait(Math.min(1000 * 2 ** Math.min(attempt, 2), 4000))
    }
    // The outcome is still unknown; the server fails the operation after its deadline.
    throw new ApiError('processing', true)
  }

  cancelConnect(body: { state: string }, key: string, signal?: AbortSignal) {
    return this.http.json('/api/v1/qq-binding/connect/cancel', parse.status, { method: 'POST', body, key, signal })
  }

  unlink(kind: QqPart, revision: number, key: string) {
    return this.http.json(`/api/v1/qq-binding/bindings/${segment(kind)}/unlink`, parse.status, { method: 'POST', body: { revision }, key })
  }
}

export function useQqBindingApi() {
  return new QqBindingApi(useHttp())
}

export function qqErrorCode(code: string) {
  return code.replace(/^qq_binding_/, '')
}

/** Hide the middle digits of the caller's QQ number on screen; the first and last two stay visible. */
export function maskQq(number: string) {
  return number.length > 4 ? `${number.slice(0, 2)}${'*'.repeat(number.length - 4)}${number.slice(-2)}` : number
}

