import { guardCategoryForRequest } from '@stuhelper/sdk/guard'
import { queryString, segment, type HttpClient, type Query, type QueryValue } from '@stuhelper/sdk/transport'
import {
  BrowserHttp, createBrowserTransport as createScopedBrowserTransport, readLimited, saveBlob,
  type BrowserHttpOptions as HttpOptions, type BrowserRequestOptions as RequestOptions,
} from '@stuhelper/sdk/transport/browser'
import { ApiError } from './errors'
import type { Validator } from './schema'

export { createScopedBrowserTransport, guardCategoryForRequest, queryString, readLimited, saveBlob, segment, type HttpOptions, type Query, type QueryValue, type RequestOptions }

const readMethods = new Set(['GET', 'HEAD'])

export class Http {
  private readonly browser: BrowserHttp

  constructor(
    fetcher: typeof fetch,
    options: HttpOptions = {},
    sdkClient?: HttpClient,
  ) {
    this.browser = new BrowserHttp(fetcher, { ...options, client: 'web', idleDownloadTimeout: true }, sdkClient)
  }

  send(path: string, options?: RequestOptions) {
    return this.browser.send(path, options)
  }

  blob(path: string, limit: number, options?: RequestOptions) {
    return this.browser.blob(path, limit, options)
  }

  async json<T>(path: string, validate: Validator<T>, options: RequestOptions = {}): Promise<T> {
    try {
      return await this.browser.json(path, validate, options)
    } catch (error) {
      if (error instanceof ApiError && error.code === 'capacity_exceeded' && (error.status === undefined || error.status < 400)) {
        const write = error.uncertain || !readMethods.has((options.method ?? 'GET').toUpperCase())
        throw new ApiError(write ? 'write_response_unrecognized' : 'incompatible', write, error.status)
      }
      throw error
    }
  }
}
