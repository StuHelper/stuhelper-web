import { guardPassHeader, type GuardChallengeCoordinator } from '@stuhelper/sdk/guard'
import { ApiError, buildApiError, isChallengeRequiredError } from './errors'
import type { Validator } from './schema'
import { sessionFetch } from './transport'

export type QueryValue = string | number | boolean | undefined | null
// A list is sent as one parameter whose items are each percent-encoded and joined with a
// literal comma, so a comma inside an item stays distinguishable from the separator.
export type Query = Record<string, QueryValue | readonly string[]>

export interface RequestOptions {
  method?: string
  query?: Query
  /** JSON request body. */
  body?: unknown
  /** Raw request body, sent as application/octet-stream unless a type is given. */
  bytes?: Blob
  headers?: Record<string, string>
  /** Idempotency key. Retrying an unknown outcome must reuse the same key. */
  key?: string
  signal?: AbortSignal
  /** Milliseconds before the request is abandoned. */
  timeout?: number
  /** Maximum response bytes when a JSON endpoint needs more than the default. */
  jsonMaxBytes?: number
  /** JSON endpoints never redirect; downloads may follow a signed delivery URL. */
  redirect?: RequestRedirect
  /** Upload byte progress callback for binary transfers. */
  onUploadProgress?: (loaded: number, total: number) => void
}

export interface HttpOptions {
  /** Share a single account check after a service outage. Writes are never replayed. */
  onUnavailable?: () => void
  /** Called when the server rejects the current account (401/403, excluding interactive 403 challenge_required). */
  onDenied?: (status: number) => void
  /** Optional Guard coordinator for transparent 403 challenge_required suspension and replay. */
  guard?: GuardChallengeCoordinator
}

const jsonLimit = 4 * 1024 * 1024
const errorLimit = 64 * 1024
const readMethods = new Set(['GET', 'HEAD'])

function queryKind(path: string, query?: Query): string {
  if (query && typeof query.kind === 'string') return query.kind
  const qIndex = path.indexOf('?')
  if (qIndex >= 0) {
    const raw = path.slice(qIndex + 1).split('#')[0] ?? ''
    return new URLSearchParams(raw).get('kind') ?? ''
  }
  return ''
}

/**
 * Resolve the exact backend Guard reading category from route, method, and query/path variants
 * (strictly aligned with backend contractroutes/providers.json).
 * Returns `undefined` for endpoints not subject to Guard reading challenges (auth, notifications,
 * verification, favorites, profiles, system, legal, guard verify, and business writes), so those
 * requests never suspend behind or get cancelled by an unrelated reading challenge.
 */
export function guardCategoryForRequest(path: string, method = 'GET', query?: Query): string | undefined {
  const pathname = path.split('?')[0]?.split('#')[0] ?? path
  const upper = method.toUpperCase()
  const isRead = upper === 'GET' || upper === 'HEAD'

  if (upper === 'POST') {
    if (pathname === '/api/v1/media/archives/manifest') return 'resource.meta'
    if (pathname === '/api/v1/media/archives/content') return 'resource.download'
    return undefined
  }
  if (!isRead) return undefined

  // Catalog & Teacher routes
  if (pathname === '/api/v1/catalog/directory' || pathname === '/api/v1/catalog/filter-options' || pathname === '/api/v1/catalog/objects') {
    if (upper === 'GET') {
      return queryKind(path, query) === 'teacher' ? 'teacher.list' : 'catalog.list'
    }
    return undefined
  }
  if (pathname.startsWith('/api/v1/catalog/addresses/')) {
    if (upper !== 'GET') return undefined
    const segments = pathname.slice('/api/v1/catalog/addresses/'.length).split('/').filter(Boolean)
    if (segments.length === 2) {
      return segments[0] === 'teacher' ? 'teacher.detail' : 'catalog.detail'
    }
    return undefined
  }
  if (pathname.startsWith('/api/v1/catalog/objects/')) {
    const rest = pathname.slice('/api/v1/catalog/objects/'.length)
    if (rest === 'lookup') return upper === 'GET' ? 'catalog.detail' : undefined
    const parts = rest.split('/').filter(Boolean)
    if (parts[1] === 'teacher-homepage') {
      if (upper === 'HEAD') {
        return parts.length === 4 && parts[2] === 'images' ? 'teacher.detail' : undefined
      }
      if (
        parts.length === 2
        || (parts.length === 3 && parts[2] === 'media')
        || (parts.length === 4 && (parts[2] === 'images' || parts[2] === 'photos'))
        || (parts.length === 5 && parts[2] === 'photos' && parts[4] === 'thumbnail')
      ) {
        return 'teacher.detail'
      }
      return undefined
    }
    if (upper === 'GET' && (parts.length === 1 || (parts.length === 2 && (parts[1] === 'summary' || parts[1] === 'resolution')))) {
      return 'catalog.detail'
    }
    return undefined
  }

  // Reviews routes
  if (pathname === '/api/v1/reviews' || pathname === '/api/v1/reviews/statistics' || pathname === '/api/v1/reviews/summaries') {
    return 'review.read'
  }
  if (pathname.startsWith('/api/v1/reviews/')) {
    const rest = pathname.slice('/api/v1/reviews/'.length)
    if (rest === 'compose' || rest === 'presentation') return upper === 'GET' ? 'review.read' : undefined
    if (/^courses\/[^/]+\/teacher-notes$/.test(rest)) return upper === 'GET' ? 'review.read' : undefined
    if (!rest.includes('/')) return 'review.read'
    return undefined
  }

  // Resources routes
  if (pathname === '/api/v1/resources' || pathname === '/api/v1/resources/counts' || pathname === '/api/v1/resources/directories' || pathname === '/api/v1/resources/duplicates') {
    return upper === 'GET' ? 'resource.meta' : undefined
  }
  if (pathname.startsWith('/api/v1/resources/')) {
    if (upper !== 'GET') return undefined
    const rest = pathname.slice('/api/v1/resources/'.length)
    if (/^items\/[^/]+$/.test(rest) || /^packages\/[^/]+$/.test(rest)) return 'resource.meta'
    if (/^items\/[^/]+\/(download|preview)$/.test(rest) || /^packages\/[^/]+\/parts\/[^/]+$/.test(rest) || /^review\/[^/]+\/file$/.test(rest)) {
      return 'resource.download'
    }
    return undefined
  }

  // Storage & Media routes
  if (upper === 'GET' && (/^\/api\/v1\/storage\/objects\/[^/]+\/(content|review-content)$/.test(pathname))) {
    return 'resource.download'
  }
  if (/^\/api\/v1\/media\/references\/[^/]+$/.test(pathname)) {
    return upper === 'GET' ? 'resource.meta' : undefined
  }
  if (/^\/api\/v1\/media\/references\/[^/]+\/content$/.test(pathname)) {
    return 'resource.download'
  }
  if (upper === 'GET' && /^\/api\/v1\/media\/versions\/[^/]+\/review-content$/.test(pathname)) {
    return 'resource.download'
  }

  // Search routes
  if (upper === 'GET' && (pathname === '/api/v1/search' || pathname === '/api/v1/search/popular')) {
    return 'search'
  }

  // Open Platform data scopes
  if (upper === 'GET') {
    if (pathname === '/api/v1/open-platform/data/catalog') return 'catalog.list'
    if (pathname === '/api/v1/open-platform/data/public_reviews') return 'review.read'
  }

  return undefined
}

export function queryString(values: Query = {}) {
  const parts = Object.entries(values).flatMap(([key, value]) => {
    if (value === undefined || value === null || value === '') return []
    if (Array.isArray(value)) return value.length ? [`${encodeURIComponent(key)}=${value.map((item: string) => encodeURIComponent(item)).join(',')}`] : []
    return [new URLSearchParams([[key, String(value)]]).toString()]
  })
  return parts.length ? `?${parts.join('&')}` : ''
}

export const segment = (value: string) => encodeURIComponent(value)

/** Read at most `limit` bytes so a broken or hostile response cannot exhaust memory. */
export async function readLimited(response: Response, limit: number, signal?: AbortSignal): Promise<Uint8Array<ArrayBuffer>> {
  if (!response.body) return new Uint8Array(0)
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let length = 0
  // A transport may ignore the abort signal once headers arrived, so the wait itself must stop.
  let onAbort = () => {}
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(new DOMException('Aborted', 'AbortError'))
    if (signal?.aborted) onAbort()
    else signal?.addEventListener('abort', onAbort, { once: true })
  })
  aborted.catch(() => {})
  try {
    for (;;) {
      const { done, value } = await Promise.race([reader.read(), aborted])
      if (done) break
      length += value.length
      if (length > limit) {
        await reader.cancel()
        throw new ApiError('capacity_exceeded')
      }
      chunks.push(value)
    }
  } catch (failure) {
    if (signal?.aborted) void reader.cancel().catch(() => {})
    throw failure
  } finally {
    signal?.removeEventListener('abort', onAbort)
    reader.releaseLock()
  }
  const result = new Uint8Array(length)
  let offset = 0
  for (const chunk of chunks) {
    result.set(chunk, offset)
    offset += chunk.length
  }
  return result
}

function parseJson(bytes: Uint8Array): unknown {
  return JSON.parse(new TextDecoder().decode(bytes))
}

export class Http {
  constructor(
    private readonly fetcher: typeof fetch,
    private readonly options: HttpOptions = {},
  ) {}

  /** Send a request and return the successful response. Failures become ApiError. */
  async send(path: string, options: RequestOptions = {}): Promise<Response> {
    const opened = await this.openWithGuard(path, options)
    opened.finish()
    return opened.response
  }

  private async openWithGuard(path: string, options: RequestOptions) {
    const coordinator = this.options.guard
    const category = guardCategoryForRequest(path, options.method, options.query)
    if (!coordinator || !category) {
      return this.open(path, options)
    }
    return coordinator.execute(
      (passToken) => {
        if (!passToken) return this.open(path, options)
        const headers: Record<string, string> = {}
        for (const [k, val] of Object.entries(options.headers ?? {})) {
          if (k.toLowerCase() !== guardPassHeader.toLowerCase()) headers[k] = val
        }
        headers[guardPassHeader] = passToken
        return this.open(path, { ...options, headers })
      },
      { signal: options.signal, category },
    )
  }

  /** Open a request whose deadline keeps running until the caller finishes reading the body. */
  private async open(path: string, options: RequestOptions) {
    if (!path.startsWith('/api/')) throw new ApiError('invalid_input')
    const method = (options.method ?? 'GET').toUpperCase()
    const write = !readMethods.has(method)
    const timer = new AbortController()
    const timeout = setTimeout(() => timer.abort(), options.timeout ?? 20_000)
    const signal = options.signal ? AbortSignal.any([options.signal, timer.signal]) : timer.signal
    const headers: Record<string, string> = { Accept: 'application/json', ...options.headers }
    if (options.key) headers['Idempotency-Key'] = options.key
    let body: BodyInit | undefined
    if (options.bytes) {
      body = options.bytes
      headers['Content-Type'] ??= options.bytes.type || 'application/octet-stream'
    } else if (options.body !== undefined) {
      body = JSON.stringify(options.body)
      headers['Content-Type'] = 'application/json'
    }
    let response: Response
    try {
      // Call the transport as a plain function: native fetch rejects a foreign `this`.
      const fetcher = this.fetcher
      response = await fetcher(path + queryString(options.query), { method, headers, body, signal, credentials: 'same-origin', redirect: options.redirect ?? 'error' })
    } catch {
      clearTimeout(timeout)
      if (options.signal?.aborted) throw new ApiError('cancelled', write)
      throw new ApiError(timer.signal.aborted ? 'timeout' : 'network', write)
    }
    const finish = () => clearTimeout(timeout)
    const failure = () => new ApiError(options.signal?.aborted ? 'cancelled' : timer.signal.aborted ? 'timeout' : 'network', write)
    if (response.ok) return { response, signal, finish, failure }
    let problem: unknown = null
    try {
      problem = parseJson(await readLimited(response, errorLimit, signal))
    } catch {
      // Non-JSON error pages never reach the user; the status decides the code.
    }
    finish()
    const err = buildApiError(response.status, problem, {
      write,
      retryAfterHeader: response.headers.get('Retry-After') ?? undefined,
    })
    if (response.status === 503) this.options.onUnavailable?.()
    if ((response.status === 401 || response.status === 403) && !isChallengeRequiredError(err)) {
      this.options.onDenied?.(response.status)
    }
    throw err
  }

  /** Send a request and validate the JSON response against the contract. */
  async json<T>(path: string, validate: Validator<T>, options: RequestOptions = {}): Promise<T> {
    if (options.bytes && options.onUploadProgress && this.fetcher === sessionFetch && typeof XMLHttpRequest !== 'undefined') {
      return this.xhrJson(path, validate, options)
    }
    const write = !readMethods.has((options.method ?? 'GET').toUpperCase())
    if (options.bytes && options.onUploadProgress) options.onUploadProgress(0, options.bytes.size)
    const opened = await this.openWithGuard(path, options)
    const { response } = opened
    let bytes: Uint8Array<ArrayBuffer>
    try {
      bytes = await readLimited(response, options.jsonMaxBytes ?? jsonLimit, opened.signal)
    } catch (failure) {
      if (failure instanceof ApiError) throw new ApiError(write ? 'write_response_unrecognized' : 'incompatible', write, response.status)
      // The body stopped arriving: a write may already have taken effect.
      throw opened.failure()
    } finally {
      opened.finish()
    }
    if (options.bytes && options.onUploadProgress) options.onUploadProgress(options.bytes.size, options.bytes.size)
    let value: unknown
    try {
      value = parseJson(bytes)
    } catch {
      throw new ApiError(write ? 'write_response_unrecognized' : 'incompatible', write, response.status)
    }
    try {
      return validate(value)
    } catch {
      throw new ApiError(write ? 'write_response_unrecognized' : 'incompatible', write, response.status)
    }
  }

  /** Binary upload with byte progress on the default same-origin browser transport. */
  private xhrJson<T>(path: string, validate: Validator<T>, options: RequestOptions): Promise<T> {
    if (!path.startsWith('/api/')) return Promise.reject(new ApiError('invalid_input'))
    const method = (options.method ?? 'PUT').toUpperCase()
    const write = !readMethods.has(method)
    const body = options.bytes!
    return new Promise<T>((resolve, reject) => {
      if (options.signal?.aborted) {
        reject(new ApiError('cancelled', write))
        return
      }
      const xhr = new XMLHttpRequest()
      const url = path + queryString(options.query)
      if (typeof window !== 'undefined' && new URL(url, window.location.href).origin !== window.location.origin) {
        reject(new ApiError('network', write))
        return
      }
      xhr.open(method, url, true)
      xhr.withCredentials = true
      xhr.responseType = 'arraybuffer'
      xhr.timeout = options.timeout ?? 20_000
      const headers: Record<string, string> = { Accept: 'application/json', 'Content-Type': body.type || 'application/octet-stream', ...options.headers }
      if (options.key) headers['Idempotency-Key'] = options.key
      if (write && typeof document !== 'undefined') {
        const csrf = document.cookie.split(';').map((part) => part.trim()).find((part) => part.startsWith('stuhelper_csrf='))?.slice('stuhelper_csrf='.length)
        if (csrf) headers['X-CSRF-Token'] = csrf
      }
      for (const [name, value] of Object.entries(headers)) xhr.setRequestHeader(name, value)
      options.onUploadProgress?.(0, body.size)
      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable) options.onUploadProgress?.(event.loaded, event.total)
      }
      const onAbort = () => xhr.abort()
      options.signal?.addEventListener('abort', onAbort, { once: true })
      const cleanup = () => options.signal?.removeEventListener('abort', onAbort)
      xhr.onabort = () => {
        cleanup()
        reject(new ApiError('cancelled', write))
      }
      xhr.ontimeout = () => {
        cleanup()
        reject(new ApiError('timeout', write))
      }
      xhr.onerror = () => {
        cleanup()
        reject(new ApiError('network', write))
      }
      xhr.onload = () => {
        cleanup()
        if (xhr.responseURL && typeof window !== 'undefined' && new URL(xhr.responseURL, window.location.href).origin !== window.location.origin) {
          reject(new ApiError('network', write))
          return
        }
        const raw = xhr.response instanceof ArrayBuffer ? new Uint8Array(xhr.response) : new Uint8Array(0)
        if (xhr.status >= 200 && xhr.status < 300) {
          options.onUploadProgress?.(body.size, body.size)
          if (raw.byteLength > jsonLimit) {
            reject(new ApiError(write ? 'write_response_unrecognized' : 'incompatible', write, xhr.status))
            return
          }
          let value: unknown
          try {
            value = parseJson(raw)
          } catch {
            reject(new ApiError(write ? 'write_response_unrecognized' : 'incompatible', write, xhr.status))
            return
          }
          try {
            resolve(validate(value))
          } catch {
            reject(new ApiError(write ? 'write_response_unrecognized' : 'incompatible', write, xhr.status))
          }
          return
        }
        let problem: unknown = null
        if (raw.byteLength <= errorLimit) {
          try {
            problem = parseJson(raw)
          } catch {
            // Non-JSON error bodies fall back to HTTP status mapping.
          }
        }
        const err = buildApiError(xhr.status, problem, {
          write,
          retryAfterHeader: xhr.getResponseHeader('Retry-After') ?? undefined,
        })
        if (xhr.status === 503) this.options.onUnavailable?.()
        if ((xhr.status === 401 || xhr.status === 403) && !isChallengeRequiredError(err)) {
          this.options.onDenied?.(xhr.status)
        }
        reject(err)
      }
      xhr.send(body)
    })
  }

  /** Download a bounded binary response. */
  async blob(path: string, limit: number, options: RequestOptions = {}): Promise<Blob> {
    const timeout = options.timeout ?? 120_000
    const idle = new AbortController()
    const signal = options.signal ? AbortSignal.any([options.signal, idle.signal]) : idle.signal
    const opened = await this.openWithGuard(path, { redirect: 'follow', ...options, timeout, signal, headers: { Accept: '*/*', ...options.headers } })
    // After headers the budget applies to inactivity between chunks, not the size of the download.
    opened.finish()
    let timer: ReturnType<typeof setTimeout>
    const progress = () => {
      clearTimeout(timer)
      timer = setTimeout(() => idle.abort(), timeout)
    }
    progress()
    try {
      const { body, headers } = opened.response
      const type = headers.get('Content-Type') ?? 'application/octet-stream'
      if (!body) return new Blob([], { type })
      let size = 0
      const bounded = body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          size += chunk.byteLength
          if (size > limit) throw new ApiError('capacity_exceeded')
          progress()
          controller.enqueue(chunk)
        },
      }), { signal })
      return await new Response(bounded, { headers: { 'Content-Type': type } }).blob()
    } catch (failure) {
      if (failure instanceof ApiError) throw failure
      throw new ApiError(options.signal?.aborted ? 'cancelled' : idle.signal.aborted ? 'timeout' : 'network')
    } finally {
      clearTimeout(timer!)
    }
  }
}

/** Offer a downloaded file to the browser while keeping the original file name. */
export function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.rel = 'noopener'
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 30_000)
}
