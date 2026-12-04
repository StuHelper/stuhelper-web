import { sha256 as sha256Hash } from '@noble/hashes/sha2.js'
import { bytesToHex } from '@noble/hashes/utils.js'
import contract from '../../../contracts/media.openapi.json'
import type { components } from '../../api/media.gen'
import { ApiError } from './errors'
import { segment, type Http } from './http'
import { schemaOf } from './schema'

type Media = components['schemas']
export type MediaVersion = Media['Version']

const media = contract.components.schemas
const parse = {
  mediaVersion: schemaOf<MediaVersion>(media, 'Version'),
  mediaView: schemaOf<MediaVersion>(media, 'VersionView'),
  intake: schemaOf<Media['UploadIntake']>(media, 'UploadIntake'),
}

// Nginx limits idle periods to 300 s. Allow a longer total time for large files.
const transferTimeout = 30 * 60_000

export class MediaUploadApi {
  constructor(protected readonly http: Http) {}

  async checkIntake(purpose: string, size: number, signal?: AbortSignal) {
    return this.http.json(`/api/v1/media/profiles/${segment(purpose)}/intake`, parse.intake, { query: { size }, signal })
  }

  createUpload(body: Media['UploadRequest'], key: string) {
    return this.http.json('/api/v1/media/uploads', parse.mediaVersion, { method: 'POST', body, key })
  }

  upload(id: string, signal?: AbortSignal) {
    return this.http.json(`/api/v1/media/uploads/${segment(id)}`, parse.mediaView, { signal })
  }

  sendContent(id: string, file: Blob, key: string, signal?: AbortSignal, onProgress?: (loaded: number, total: number) => void) {
    return this.http.json(`/api/v1/media/uploads/${segment(id)}/content`, parse.mediaVersion, { method: 'PUT', bytes: file, headers: { 'Content-Type': 'application/octet-stream' }, key, signal, timeout: transferTimeout, onUploadProgress: onProgress })
  }

  cancelUpload(id: string, key: string) {
    return this.http.json(`/api/v1/media/uploads/${segment(id)}`, parse.mediaVersion, { method: 'DELETE', key })
  }
}

async function sha256(file: File, signal: AbortSignal) {
  const hash = sha256Hash.create()
  // A fixed-size slice also bounds memory on browsers that buffer an entire Blob stream.
  const chunkSize = 1 << 20
  try {
    for (let offset = 0; offset < file.size; offset += chunkSize) {
      signal.throwIfAborted()
      const chunk = await file.slice(offset, offset + chunkSize).arrayBuffer()
      hash.update(new Uint8Array(chunk))
    }
    signal.throwIfAborted()
    return bytesToHex(hash.digest())
  } finally { hash.destroy() }
}

export const readyStates = ['awaiting_approval', 'approved', 'ready']
export const finishedStates = ['cancelled', 'expired', 'rejected', 'deleting', 'deleted']

/**
 * One file transfer. Each step keeps its own idempotency key so a retry after a
 * lost response resumes the same upload session instead of starting another.
 * When the server already holds identical content owned by the user, no bytes
 * are sent and the new submission still goes through its own review.
 */
export class Upload {
  version?: MediaVersion
  private readonly createKey = crypto.randomUUID()
  private readonly contentKey = crypto.randomUUID()
  private readonly cancelKey = crypto.randomUUID()
  private request?: Media['UploadRequest']
  private creating = false
  private stop?: AbortController
  cancelled = false

  constructor(
    private readonly api: MediaUploadApi,
    readonly file: File,
    readonly purpose: string,
  ) {}

  async run(onProgress?: (loaded: number, total: number) => void): Promise<MediaVersion> {
    this.stop = new AbortController()
    this.request ??= { reuse_existing: true, purpose: this.purpose, filename: this.file.name, content_type: this.file.type || 'application/octet-stream', size: this.file.size, sha256: await sha256(this.file, this.stop.signal) }
    // Keep a pending creation receipt so concurrent cancellation can name the session.
    if (!this.creating && this.cancelled) throw new ApiError('cancelled')
    this.creating = true
    this.version ??= await this.api.createUpload(this.request, this.createKey)
    if (this.cancelled) return this.cancel()
    // Ask for the current state first: a previous attempt may already have stored the bytes.
    this.version = await this.api.upload(this.version.upload_id, this.stop.signal)
    if (readyStates.includes(this.version.state)) return this.version
    if (finishedStates.includes(this.version.state)) return this.version
    if (this.version.reused) throw new ApiError('reuse_pending')
    if (this.version.state === 'verifying') return this.version
    this.version = await this.api.sendContent(this.version.upload_id, this.file, this.contentKey, this.stop.signal, onProgress)
    return this.version
  }

  /** Request cancellation. Only a confirmed server state counts as cancelled. */
  async cancel(): Promise<MediaVersion> {
    this.cancelled = true
    this.stop?.abort(new ApiError('cancelled'))
    if (!this.version) throw new ApiError(this.creating ? 'cancel_pending' : 'cancelled', this.creating)
    try {
      this.version = await this.api.cancelUpload(this.version.upload_id, this.cancelKey)
    } catch (error) {
      // The transfer finished before the cancellation arrived; keep the real result.
      if (error instanceof ApiError && error.code === 'conflict') {
        this.version = await this.api.upload(this.version.upload_id)
        this.cancelled = false
        return this.version
      }
      throw error
    }
    return this.version
  }
}
